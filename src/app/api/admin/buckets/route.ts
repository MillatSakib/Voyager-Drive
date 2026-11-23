import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections, BucketDoc } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { encryptVault } from "@/lib/crypto/vault";
import { getChunkStore } from "@/lib/storage";
import { env } from "@/lib/env";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, ConflictError, BadRequestError } from "@/lib/http";

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "admin"
    );

    const bucketsCol = await collections.buckets();
    const buckets = await bucketsCol.find({}).sort({ createdAt: 1 }).toArray();

    const formatted = buckets.map((b) => ({
      id: b._id.toString(),
      label: b.label,
      cloudAccountId: b.cloudAccountId,
      cloudAccountAlias: b.cloudAccountAlias,
      bucketName: b.bucketName,
      endpoint: b.endpoint,
      capacityBytes: b.capacityBytes,
      usedBytes: b.usedBytes,
      reservedBytes: b.reservedBytes,
      status: b.status,
      nextSlot: b.nextSlot,
      lastProbeAt: b.lastProbeAt,
      lastProbeOk: b.lastProbeOk,
      lastProbeMs: b.lastProbeMs,
      createdAt: b.createdAt,
    }));

    return okResponse({ buckets: formatted });
  } catch (err) {
    return errorResponse(err);
  }
}

const addBucketSchema = z.object({
  label: z.string().min(1).max(100),
  cloudAccountId: z.string().min(1),
  cloudAccountAlias: z.string().min(1).default("Account 1"),
  bucketName: z.string().min(1),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  endpoint: z.string().optional(),
  capacityBytes: z.coerce.number().positive().default(env.DEFAULT_BUCKET_CAPACITY_BYTES),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "admin"
    );

    const body = await req.json();
    const parsed = addBucketSchema.parse(body);

    const bucketsCol = await collections.buckets();
    const existing = await bucketsCol.findOne({
      cloudAccountId: parsed.cloudAccountId,
      bucketName: parsed.bucketName,
    });
    if (existing) {
      throw new ConflictError("A bucket with this Account ID and Bucket Name already exists");
    }

    const bucketId = new ObjectId();
    const endpoint =
      parsed.endpoint || `https://${parsed.cloudAccountId}.r2.cloudflarestorage.com`;

    // Encrypt credentials
    const credsJson = JSON.stringify({
      accessKeyId: parsed.accessKeyId,
      secretAccessKey: parsed.secretAccessKey,
    });
    const credsEnc = encryptVault(credsJson, "bucket-creds", bucketId.toString());

    const bucketRef = {
      _id: bucketId.toString(),
      cloudAccountId: parsed.cloudAccountId,
      cloudAccountAlias: parsed.cloudAccountAlias,
      bucketName: parsed.bucketName,
      endpoint,
      credsEnc,
    };

    // Probe bucket before storing
    const store = getChunkStore();
    const probeRes = await store.probe(bucketRef);
    if (!probeRes.ok) {
      throw new BadRequestError("Bucket probe failed: Unable to connect, upload, and read from bucket");
    }

    const newBucket: BucketDoc = {
      _id: bucketId,
      label: parsed.label,
      cloudAccountId: parsed.cloudAccountId,
      cloudAccountAlias: parsed.cloudAccountAlias,
      bucketName: parsed.bucketName,
      endpoint,
      credsEnc,
      capacityBytes: parsed.capacityBytes,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      lastProbeAt: new Date(),
      lastProbeOk: true,
      lastProbeMs: probeRes.ms,
      createdAt: new Date(),
    };

    await bucketsCol.insertOne(newBucket);

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "bucket_added",
      outcome: "ok",
      meta: { bucketId: bucketId.toString(), label: parsed.label, bucketName: parsed.bucketName },
    });

    return okResponse({
      bucket: {
        id: bucketId.toString(),
        label: newBucket.label,
        cloudAccountId: newBucket.cloudAccountId,
        cloudAccountAlias: newBucket.cloudAccountAlias,
        bucketName: newBucket.bucketName,
        capacityBytes: newBucket.capacityBytes,
        usedBytes: 0,
        reservedBytes: 0,
        status: newBucket.status,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

// NOTE: [MUST] NO DELETE METHOD EXISTS FOR BUCKETS
