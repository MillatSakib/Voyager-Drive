import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections, BucketDoc } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { encryptVault } from "@/lib/crypto/vault";
import { getChunkStore } from "@/lib/storage";
import { reconcileClusterStorage } from "@/lib/storage/allocator";
import { scheduleStaleUploadSweep } from "@/lib/jobs/cleanup";
import { env } from "@/lib/env";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, ConflictError, BadRequestError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const url = new URL(req.url);
    const isSystemAdmin = auth.user.role === "admin" || auth.user.role === "owner";
    const showAll = url.searchParams.get("all") === "true" && isSystemAdmin;

    await reconcileClusterStorage();
    scheduleStaleUploadSweep();

    const bucketsCol = await collections.buckets();
    const query: any = (showAll && isSystemAdmin)
      ? {}
      : {
          $or: [
            { ownerId: auth.user._id },
            ...(isSystemAdmin ? [{ ownerId: { $exists: false } }, { ownerId: null }] : []),
          ],
        };

    const buckets = await bucketsCol.find(query).sort({ createdAt: 1 }).toArray();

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
  cloudAccountId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{4,64}$/, "Invalid Cloudflare Account ID format"),
  cloudAccountAlias: z.string().min(1).max(100).default("Account 1"),
  bucketName: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "Invalid R2 bucket name format"),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  endpoint: z.string().trim().optional(),
  capacityBytes: z.coerce.number().positive().default(env.DEFAULT_BUCKET_CAPACITY_BYTES),
});

function validateR2Endpoint(rawEndpoint: string | undefined, accountId: string): string {
  const defaultEndpoint = `https://${accountId.toLowerCase()}.r2.cloudflarestorage.com`;
  if (!rawEndpoint) {
    return defaultEndpoint;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawEndpoint);
  } catch {
    throw new BadRequestError("Invalid R2 endpoint URL");
  }

  if (parsedUrl.protocol !== "https:") {
    throw new BadRequestError("R2 endpoint must use HTTPS");
  }
  if (parsedUrl.username || parsedUrl.password || parsedUrl.port) {
    throw new BadRequestError("R2 endpoint must not contain credentials or custom ports");
  }
  if ((parsedUrl.pathname && parsedUrl.pathname !== "/") || parsedUrl.search || parsedUrl.hash) {
    throw new BadRequestError("R2 endpoint must be a clean origin URL");
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.r2\.cloudflarestorage\.com$/.test(host)) {
    throw new BadRequestError(
      "Endpoint must be a valid *.r2.cloudflarestorage.com domain"
    );
  }

  return `https://${host}`;
}

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const body = await req.json();
    const parsed = addBucketSchema.parse(body);

    const endpoint = validateR2Endpoint(parsed.endpoint, parsed.cloudAccountId);

    const bucketsCol = await collections.buckets();
    const existing = await bucketsCol.findOne({
      ownerId: auth.user._id,
      cloudAccountId: parsed.cloudAccountId,
      bucketName: parsed.bucketName,
    });
    if (existing) {
      throw new ConflictError("A bucket with this Account ID and Bucket Name already exists in your account");
    }

    const bucketId = new ObjectId();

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
      store.dispose?.(bucketRef._id);
      throw new BadRequestError("Bucket probe failed: Unable to connect, upload, and read from bucket");
    }

    const newBucket: BucketDoc = {
      _id: bucketId,
      ownerId: auth.user._id,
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

    try {
      await bucketsCol.insertOne(newBucket);
    } catch (err: any) {
      if (err?.code === 11000) {
        throw new ConflictError("A bucket with this Account ID and Bucket Name already exists in your account");
      }
      throw err;
    }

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
