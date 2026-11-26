import { NextRequest } from "next/server";
import { z } from "zod";
import { collections, requireObjectId } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

const patchShareSchema = z.object({
  role: z.enum(["viewer", "editor"]).optional(),
  allowDownload: z.boolean().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const shareId = requireObjectId(id, () => new NotFoundError("Share not found"));

    const sharesCol = await collections.shares();
    const share = await sharesCol.findOne({ _id: shareId, ownerId: auth.user._id });
    if (!share) throw new NotFoundError("Share not found");

    const body = await req.json();
    const { role, allowDownload, expiresAt } = patchShareSchema.parse(body);

    const update: any = {};
    if (role !== undefined) update.role = role;
    if (allowDownload !== undefined) update.allowDownload = allowDownload;
    if (expiresAt !== undefined) update.expiresAt = expiresAt ? new Date(expiresAt) : null;

    if (Object.keys(update).length > 0) {
      await sharesCol.updateOne({ _id: shareId }, { $set: update });
    }

    return okResponse({ message: "Share updated successfully" });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const shareId = requireObjectId(id, () => new NotFoundError("Share not found"));

    const sharesCol = await collections.shares();
    const share = await sharesCol.findOne({ _id: shareId, ownerId: auth.user._id });
    if (!share) throw new NotFoundError("Share not found");

    await sharesCol.updateOne({ _id: shareId }, { $set: { revokedAt: new Date() } });
    const [shareSessionsCol, otpsCol] = await Promise.all([
      collections.shareSessions(),
      collections.otps(),
    ]);
    await Promise.all([
      shareSessionsCol.deleteMany({ shareId }),
      otpsCol.deleteMany({ shareId }),
    ]).catch(() => {});

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "share_revoke",
      nodeId: share.nodeId,
      shareId,
      outcome: "ok",
    });

    return okResponse({ message: "Share revoked successfully" });
  } catch (err) {
    return errorResponse(err);
  }
}
