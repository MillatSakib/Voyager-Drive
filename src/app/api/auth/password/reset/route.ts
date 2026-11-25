import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { hashToken } from "@/lib/crypto/kek";
import { hashPassword, validatePasswordPolicy, MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { revokeAllUserSessions, extractClientIp } from "@/lib/auth/session";
import { enqueueEmail } from "@/lib/mail/outbox";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, BadRequestError, UnauthorizedError } from "@/lib/http";

const resetSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(MIN_PASSWORD_LENGTH),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const body = await req.json();
    const { token, password } = resetSchema.parse(body);

    const tokenHash = hashToken(token);
    const otpsCol = await collections.otps();
    const otpDoc = await otpsCol.findOne({
      codeHash: tokenHash,
      purpose: "password_reset",
      expiresAt: { $gt: new Date() },
    });

    if (!otpDoc) {
      throw new UnauthorizedError("Password reset link is invalid or has expired");
    }

    const usersCol = await collections.users();
    const user = await usersCol.findOne({ email: otpDoc.email });
    if (!user) {
      throw new UnauthorizedError("User not found");
    }

    const policy = validatePasswordPolicy(password, user.email);
    if (!policy.valid) {
      throw new BadRequestError(policy.error || "Password does not meet requirements");
    }

    // Atomically consume reset token before updating password to prevent concurrent replay
    const consumedOtp = await otpsCol.findOneAndDelete({
      _id: otpDoc._id,
      codeHash: tokenHash,
      purpose: "password_reset",
      expiresAt: { $gt: new Date() },
    });
    if (!consumedOtp) {
      throw new UnauthorizedError("Password reset link is invalid or has expired");
    }

    const passwordHash = await hashPassword(password);
    await usersCol.updateOne(
      { _id: user._id },
      { $set: { passwordHash, failedLogins: 0, lockedUntil: null } }
    );

    // Revoke all sessions on password reset
    await revokeAllUserSessions(user._id);

    // Send security alert email
    await enqueueEmail(user.email, "security_alert", {
      title: "Password Changed",
      message: "Your VoyagerDrive password was recently changed. If you did not make this change, contact your administrator immediately.",
      ip,
      time: new Date().toUTCString(),
    });

    await logAudit({
      actor: { type: "user", id: user._id.toString(), email: user.email },
      action: "password_reset",
      ip,
      outcome: "ok",
    });

    return okResponse({ message: "Password has been successfully reset. Please log in with your new password." });
  } catch (err) {
    return errorResponse(err);
  }
}
