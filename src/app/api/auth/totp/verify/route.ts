import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { decryptVault } from "@/lib/crypto/vault";
import { hashToken } from "@/lib/crypto/kek";
import {
  decryptTotpSecret,
  verifyTotpToken,
  verifyRecoveryCode,
} from "@/lib/auth/totp";
import {
  createSession,
  setSessionCookie,
  extractClientIp,
} from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { logAudit } from "@/lib/audit";
import {
  okResponse,
  errorResponse,
  UnauthorizedError,
  BadRequestError,
  TooManyRequestsError,
} from "@/lib/http";

const totpVerifySchema = z.object({
  challengeToken: z.string().min(1),
  code: z.string().min(6).max(20),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const ua = req.headers.get("user-agent");

    const maxIpAttempts = process.env.NODE_ENV === "development" ? 100 : 15;
    const ipRate = await checkRateLimit(`mfa_ip:${ip}`, maxIpAttempts, 600);
    if (!ipRate.allowed) {
      throw new TooManyRequestsError("Too many verification attempts. Please wait.");
    }

    const body = await req.json();
    const { challengeToken, code } = totpVerifySchema.parse(body);

    let challengeData: { userId: string; exp: number };
    try {
      const rawEnc = JSON.parse(Buffer.from(challengeToken, "base64url").toString("utf8"));
      const aad = typeof rawEnc.aad === "string" ? rawEnc.aad : "";
      const buf = decryptVault(rawEnc, "mfa_challenge", aad);
      challengeData = JSON.parse(buf.toString("utf8"));
    } catch {
      throw new UnauthorizedError("Invalid or expired 2FA challenge. Please log in again.");
    }

    if (!challengeData || Date.now() > challengeData.exp) {
      throw new UnauthorizedError("2FA challenge has expired. Please log in again.");
    }

    const maxUserAttempts = process.env.NODE_ENV === "development" ? 30 : 10;
    const userRate = await checkRateLimit(`mfa_user:${challengeData.userId}`, maxUserAttempts, 600);
    if (!userRate.allowed) {
      throw new TooManyRequestsError("Too many verification attempts. Please sign in again later.");
    }

    const usersCol = await collections.users();
    const user = await usersCol.findOne({ _id: new ObjectId(challengeData.userId) });
    if (!user || user.status === "disabled") {
      throw new UnauthorizedError("User not found or disabled");
    }

    const isMfaRequired = Boolean(user.role === "owner" || user.role === "admin" || user.totp);
    if (!isMfaRequired) {
      throw new BadRequestError("2FA is not required for this user");
    }

    const cleanCode = code.trim().replace(/\s+/g, "");
    let isCodeValid = false;
    let nextStep = user.totp ? user.totp.lastUsedStep : 0;

    // 1. Try 6-digit TOTP (Google Authenticator)
    if (/^\d{6}$/.test(cleanCode) && user.totp) {
      try {
        const secretBase32 = decryptTotpSecret(user.totp.secretEnc, user._id.toString());
        const verification = verifyTotpToken(secretBase32, cleanCode, user.totp.lastUsedStep);
        if (verification.valid) {
          isCodeValid = true;
          nextStep = verification.step;
        }
      } catch {}
    }

    // 2. Try 6-digit Email OTP atomically
    const otpsCol = await collections.otps();
    if (!isCodeValid && /^\d{6}$/.test(cleanCode)) {
      const codeHash = hashToken(cleanCode);
      const now = new Date();
      const consumedOtp = await otpsCol.findOneAndDelete({
        userId: user._id,
        purpose: "login_mfa",
        codeHash,
        expiresAt: { $gt: now },
        attempts: { $lt: 5 },
      });
      if (consumedOtp) {
        isCodeValid = true;
      } else {
        const incremented = await otpsCol.findOneAndUpdate(
          {
            userId: user._id,
            purpose: "login_mfa",
            expiresAt: { $gt: now },
            attempts: { $lt: 5 },
          },
          { $inc: { attempts: 1 } },
          { returnDocument: "after" }
        );
        if (incremented && (incremented.attempts || 0) >= 5) {
          await otpsCol.deleteOne({ _id: incremented._id }).catch(() => {});
        }
      }
    }

    // 3. Try single-use Recovery Code with optimistic concurrency check
    if (!isCodeValid && user.recoveryCodeHashes && user.recoveryCodeHashes.length > 0) {
      const recRes = verifyRecoveryCode(cleanCode, user.recoveryCodeHashes);
      if (recRes.valid) {
        const updRes = await usersCol.updateOne(
          { _id: user._id, recoveryCodeHashes: user.recoveryCodeHashes },
          { $set: { recoveryCodeHashes: recRes.remainingHashes } }
        );
        if (updRes.modifiedCount === 1) {
          isCodeValid = true;
        }
      }
    }

    if (!isCodeValid) {
      await logAudit({
        actor: { type: "user", id: user._id.toString(), email: user.email },
        action: "totp_verify_failed",
        ip,
        outcome: "denied",
      });
      throw new UnauthorizedError("Invalid verification code");
    }

    // Update lastUsedStep for anti-replay if TOTP is configured
    if (user.totp && nextStep !== undefined) {
      await usersCol.updateOne(
        { _id: user._id },
        { $set: { "totp.lastUsedStep": nextStep } }
      );
    }

    // Create authenticated session with MFA verified
    const { token } = await createSession(user, ip, ua, true);
    await setSessionCookie(token);

    await logAudit({
      actor: { type: "user", id: user._id.toString(), email: user.email },
      action: "login_success_mfa",
      ip,
      outcome: "ok",
    });

    return okResponse({
      user: {
        id: user._id.toString(),
        email: user.email,
        name: user.name,
        role: user.role,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
