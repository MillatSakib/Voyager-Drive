import { NextRequest } from "next/server";
import { z } from "zod";
import { collections, requireObjectId } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError, BadRequestError } from "@/lib/http";

const patchBucketSchema = z.object({
  label: z.string().min(1).max(100).optional(),
  capacityBytes: z.coerce.number().positive().optional(),
  status: z.enum(["active", "readonly", "offline"]).optional(),
});

export async function PATCH(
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

    // Check ownership or admin
    const isSystemAdmin = auth.user.role === "admin" || auth.user.role === "owner";
    const isOwner = bucket.ownerId ? bucket.ownerId.equals(auth.user._id) : isSystemAdmin;
    if (!isOwner && !isSystemAdmin) {
      throw new UnauthorizedError("Not authorized to modify this bucket");
    }

    const body = await req.json();
    const { label, capacityBytes, status } = patchBucketSchema.parse(body);

    const update: any = {};
    if (label) update.label = label;
    if (status) update.status = status;
    if (capacityBytes !== undefined) {
      const minCapacity = (bucket.usedBytes || 0) + (bucket.reservedBytes || 0);
      if (capacityBytes < minCapacity) {
        throw new BadRequestError(
          `Capacity cannot be reduced below current utilization (${minCapacity} bytes)`
        );
      }
      update.capacityBytes = capacityBytes;
    }

    if (Object.keys(update).length > 0) {
      await bucketsCol.updateOne({ _id: bucketId }, { $set: update });
    }

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "bucket_updated",
      outcome: "ok",
      meta: { bucketId: id, changes: update },
    });

    return okResponse({ message: "Bucket updated successfully" });
  } catch (err) {
    return errorResponse(err);
  }
}

// NOTE: [MUST] NO DELETE METHOD EXISTS FOR BUCKETS
