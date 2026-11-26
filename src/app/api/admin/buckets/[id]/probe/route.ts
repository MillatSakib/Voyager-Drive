import { NextRequest } from "next/server";
import { collections, requireObjectId } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getChunkStore } from "@/lib/storage";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const bucketId = requireObjectId(id, () => new NotFoundError("Bucket not found"));

    const bucketsCol = await collections.buckets();
    const bucket = await bucketsCol.findOne({ _id: bucketId });
    if (!bucket) {
      throw new NotFoundError("Bucket not found");
    }

    const isSystemAdmin = auth.user.role === "admin" || auth.user.role === "owner";
    const isOwner = bucket.ownerId ? bucket.ownerId.equals(auth.user._id) : isSystemAdmin;
    if (!isOwner && !isSystemAdmin) {
      throw new UnauthorizedError("Not authorized to probe this bucket");
    }

    const store = getChunkStore();
    const probeRes = await store.probe({
      _id: bucket._id.toString(),
      cloudAccountId: bucket.cloudAccountId,
      bucketName: bucket.bucketName,
      endpoint: bucket.endpoint,
      credsEnc: bucket.credsEnc,
    });

    await bucketsCol.updateOne(
      { _id: bucketId },
      {
        $set: {
          lastProbeAt: new Date(),
          lastProbeOk: probeRes.ok,
          lastProbeMs: probeRes.ms,
          ...(probeRes.ok && bucket.status === "offline" ? { status: "active" } : {}),
        },
      }
    );

    return okResponse({
      ok: probeRes.ok,
      ms: probeRes.ms,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
