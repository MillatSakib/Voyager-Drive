import { NextRequest } from "next/server";
import { z } from "zod";
import { collections, requireObjectId } from "@/lib/db";
import { validateSession, revokeAllUserSessions } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { abortUpload } from "@/lib/storage/pipeline";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError, ForbiddenError } from "@/lib/http";

const patchSchema = z.object({
  role: z.enum(["admin", "member"]).optional(),
  status: z.enum(["active", "disabled"]).optional(),
});

export async function PATCH(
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
    const targetId = requireObjectId(id, () => new NotFoundError("User not found"));

    const usersCol = await collections.users();
    const targetUser = await usersCol.findOne({ _id: targetId });
    if (!targetUser) {
      throw new NotFoundError("User not found");
    }

    if (targetUser.role === "owner") {
      throw new ForbiddenError("Cannot modify the owner account");
    }

    const body = await req.json();
    const { role, status } = patchSchema.parse(body);

    const updateFields: any = { updatedAt: new Date() };
    if (role) updateFields.role = role;
    if (status) {
      updateFields.status = status;
      if (status === "disabled") {
        // Revoke all active sessions & shares and abort any in-progress uploads
        await revokeAllUserSessions(targetUser._id);
        const sharesCol = await collections.shares();
        await sharesCol.updateMany(
          { ownerId: targetUser._id, revokedAt: null },
          { $set: { revokedAt: new Date() } }
        );
        const uploadsCol = await collections.uploads();
        const activeUploads = await uploadsCol
          .find({ userId: targetUser._id })
          .project({ _id: 1 })
          .toArray();
        for (const u of activeUploads) {
          await abortUpload(u._id.toString(), targetUser._id).catch(() => {});
        }
      }
    }

    await usersCol.updateOne({ _id: targetId }, { $set: updateFields });

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "user_updated",
      outcome: "ok",
      meta: { targetUserId: id, changes: updateFields },
    });

    return okResponse({ message: "User updated successfully" });
  } catch (err) {
    return errorResponse(err);
  }
}
