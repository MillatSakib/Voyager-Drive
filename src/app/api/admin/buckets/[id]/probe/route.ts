import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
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

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "admin"
    );

    const { id } = await params;
    const bucketId = new ObjectId(id);

    const bucketsCol = await collections.buckets();
    const bucket = await bucketsCol.findOne({ _id: bucketId });
    if (!bucket) {
      throw new NotFoundError("Bucket not found");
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
