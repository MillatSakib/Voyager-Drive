import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { validateSession, revokeAllUserSessions } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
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
    const targetId = new ObjectId(id);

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
        // Revoke all active sessions immediately
        await revokeAllUserSessions(targetUser._id);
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
