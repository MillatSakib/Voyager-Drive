import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { decryptVault } from "@/lib/crypto/vault";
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
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";

const totpVerifySchema = z.object({
  challengeToken: z.string().min(1),
  code: z.string().min(6).max(20),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const ua = req.headers.get("user-agent");

    const body = await req.json();
    const { challengeToken, code } = totpVerifySchema.parse(body);

    let challengeData: { userId: string; exp: number };
    try {
      const rawEnc = JSON.parse(Buffer.from(challengeToken, "base64url").toString("utf8"));
      // We first parse userId from raw payload decrypting
      // Notice AAD was userId, decryptVault needs userId. We can decrypt using the userId passed inside challenge envelope:
      const buf = decryptVault(rawEnc, "mfa_challenge", rawEnc.aad || "");
      challengeData = JSON.parse(buf.toString("utf8"));
    } catch {
      // Fallback: challengeToken could be parsed without AAD or with standard envelope
      try {
        const rawEnc = JSON.parse(Buffer.from(challengeToken, "base64url").toString("utf8"));
        const buf = decryptVault(rawEnc, "mfa_challenge");
        challengeData = JSON.parse(buf.toString("utf8"));
      } catch {
        throw new UnauthorizedError("Invalid or expired 2FA challenge");
      }
    }

    if (!challengeData || Date.now() > challengeData.exp) {
      throw new UnauthorizedError("2FA challenge has expired. Please log in again.");
    }

    const usersCol = await collections.users();
    const user = await usersCol.findOne({ _id: new ObjectId(challengeData.userId) });
    if (!user || user.status === "disabled") {
      throw new UnauthorizedError("User not found or disabled");
    }

    if (!user.totp) {
      throw new BadRequestError("2FA is not enrolled for this user");
    }

    const cleanCode = code.trim().replace(/\s+/g, "");
    let isCodeValid = false;
    let nextStep = user.totp.lastUsedStep;

    // 1. Try 6-digit TOTP
    if (/^\d{6}$/.test(cleanCode)) {
      const secretBase32 = decryptTotpSecret(user.totp.secretEnc, user._id.toString());
      const verification = verifyTotpToken(secretBase32, cleanCode, user.totp.lastUsedStep);
      if (verification.valid) {
        isCodeValid = true;
        nextStep = verification.step;
      }
    }

    // 2. Try single-use Recovery Code
    if (!isCodeValid && user.recoveryCodeHashes && user.recoveryCodeHashes.length > 0) {
      const recRes = verifyRecoveryCode(cleanCode, user.recoveryCodeHashes);
      if (recRes.valid) {
        isCodeValid = true;
        await usersCol.updateOne(
          { _id: user._id },
          { $set: { recoveryCodeHashes: recRes.remainingHashes } }
        );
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

    // Update lastUsedStep for anti-replay
    await usersCol.updateOne(
      { _id: user._id },
      { $set: { "totp.lastUsedStep": nextStep } }
    );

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
