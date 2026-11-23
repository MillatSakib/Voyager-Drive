import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { hashToken } from "@/lib/crypto/kek";
import { hashPassword, validatePasswordPolicy } from "@/lib/auth/password";
import { generateTotp, encryptTotpSecret, verifyTotpToken } from "@/lib/auth/totp";
import { createSession, setSessionCookie, extractClientIp } from "@/lib/auth/session";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, BadRequestError, UnauthorizedError } from "@/lib/http";

const acceptInviteSchema = z.object({
  token: z.string().min(1),
  name: z.string().min(1).max(100),
  password: z.string().min(12),
  totpCode: z.string().optional(),
  totpSecret: z.string().optional(),
  recoveryCodeHashes: z.array(z.string()).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const ua = req.headers.get("user-agent");
    const body = await req.json();
    const parsed = acceptInviteSchema.parse(body);

    const tokenHash = hashToken(parsed.token);
    const otpsCol = await collections.otps();
    const otpDoc = await otpsCol.findOne({
      codeHash: tokenHash,
      purpose: "invite",
      expiresAt: { $gt: new Date() },
    });

    if (!otpDoc) {
      throw new UnauthorizedError("Invitation link is invalid or has expired");
    }

    const usersCol = await collections.users();
    const user = await usersCol.findOne({ email: otpDoc.email, status: "invited" });
    if (!user) {
      throw new UnauthorizedError("User invitation not found");
    }

    const policy = validatePasswordPolicy(parsed.password, user.email);
    if (!policy.valid) {
      throw new BadRequestError(policy.error || "Password does not meet requirements");
    }

    const passwordHash = await hashPassword(parsed.password);

    // Optional or Admin/Owner required TOTP
    let totpPayload: any = undefined;
    if (parsed.totpSecret && parsed.totpCode) {
      const v = verifyTotpToken(parsed.totpSecret, parsed.totpCode, 0);
      if (!v.valid) {
        throw new BadRequestError("Invalid 2FA verification code");
      }
      totpPayload = {
        secretEnc: encryptTotpSecret(parsed.totpSecret, user._id.toString()),
        enabledAt: new Date(),
        lastUsedStep: v.step,
      };
    }

    await usersCol.updateOne(
      { _id: user._id },
      {
        $set: {
          name: parsed.name,
          passwordHash,
          status: "active",
          totp: totpPayload,
          recoveryCodeHashes: parsed.recoveryCodeHashes || [],
          updatedAt: new Date(),
        },
      }
    );

    await otpsCol.deleteOne({ _id: otpDoc._id });

    // Login user
    const { token } = await createSession(user, ip, ua, Boolean(totpPayload));
    await setSessionCookie(token);

    await logAudit({
      actor: { type: "user", id: user._id.toString(), email: user.email },
      action: "invite_accepted",
      ip,
      outcome: "ok",
    });

    return okResponse({
      user: {
        id: user._id.toString(),
        email: user.email,
        name: parsed.name,
        role: user.role,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
