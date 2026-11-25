import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { validateSession, extractClientIp } from "@/lib/auth/session";
import {
  verifyPassword,
  hashPassword,
  validatePasswordPolicy,
  MIN_PASSWORD_LENGTH,
} from "@/lib/auth/password";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { enqueueEmail } from "@/lib/mail/outbox";
import { logAudit } from "@/lib/audit";
import {
  okResponse,
  errorResponse,
  BadRequestError,
  UnauthorizedError,
  TooManyRequestsError,
} from "@/lib/http";

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(MIN_PASSWORD_LENGTH),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const ip = extractClientIp(req);
    const rateCheck = await checkRateLimit(`change_pw:${auth.user._id.toString()}`, 10, 600);
    if (!rateCheck.allowed) {
      throw new TooManyRequestsError("Too many password change attempts. Please wait.");
    }

    const body = await req.json();
    const { currentPassword, newPassword } = changePasswordSchema.parse(body);

    const isCurrentValid = await verifyPassword(auth.user.passwordHash, currentPassword);
    if (!isCurrentValid) {
      throw new UnauthorizedError("Current password is incorrect");
    }

    if (newPassword === currentPassword) {
      throw new BadRequestError("New password must be different from your current password");
    }

    const policy = validatePasswordPolicy(newPassword, auth.user.email);
    if (!policy.valid) {
      throw new BadRequestError(policy.error || "Password does not meet requirements");
    }

    const passwordHash = await hashPassword(newPassword);
    const usersCol = await collections.users();
    await usersCol.updateOne(
      { _id: auth.user._id },
      { $set: { passwordHash, updatedAt: new Date() } }
    );

    // Revoke all other sessions while keeping the user's current active session
    const sessionsCol = await collections.sessions();
    await sessionsCol.deleteMany({
      userId: auth.user._id,
      _id: { $ne: auth.session._id },
    });

    await enqueueEmail(auth.user.email, "security_alert", {
      title: "Password Changed",
      message:
        "Your VoyagerDrive account password was updated from Account Settings. If you did not make this change, reset your password immediately.",
      ip,
      time: new Date().toUTCString(),
    }).catch(() => {});

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "password_change",
      ip,
      outcome: "ok",
    });

    return okResponse({ message: "Password updated successfully" });
  } catch (err) {
    return errorResponse(err);
  }
}
