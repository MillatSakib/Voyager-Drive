import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { encryptVault, decryptVault } from "@/lib/crypto/vault";
import {
  generateTotp,
  encryptTotpSecret,
  verifyTotpToken,
} from "@/lib/auth/totp";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";
import { logAudit } from "@/lib/audit";

// GET: Start enrollment, returns QR uri, secret, and server-bound enrollmentToken
export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const totpData = generateTotp(auth.user.email);
    const pendingPayload = JSON.stringify({
      userId: auth.user._id.toString(),
      secretBase32: totpData.secretBase32,
      recoveryCodeHashes: totpData.recoveryCodeHashes,
      exp: Date.now() + 15 * 60 * 1000,
    });
    const enc = encryptVault(pendingPayload, "totp_enroll", auth.user._id.toString());
    const enrollmentToken = Buffer.from(JSON.stringify(enc)).toString("base64url");

    return okResponse({
      enrollmentToken,
      secret: totpData.secretBase32,
      uri: totpData.uri,
      recoveryCodes: totpData.recoveryCodes,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

// POST: Confirm enrollment by verifying server-issued enrollmentToken + first 6-digit code
const confirmSchema = z.object({
  enrollmentToken: z.string().min(1),
  code: z.string().length(6),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const body = await req.json();
    const { enrollmentToken, code } = confirmSchema.parse(body);

    let pending: {
      userId: string;
      secretBase32: string;
      recoveryCodeHashes: string[];
      exp: number;
    };
    try {
      const rawEnc = JSON.parse(Buffer.from(enrollmentToken, "base64url").toString("utf8"));
      const buf = decryptVault(rawEnc, "totp_enroll", auth.user._id.toString());
      pending = JSON.parse(buf.toString("utf8"));
    } catch {
      throw new BadRequestError("Invalid or expired 2FA enrollment session. Please restart enrollment.");
    }

    if (
      !pending ||
      pending.userId !== auth.user._id.toString() ||
      Date.now() > pending.exp
    ) {
      throw new BadRequestError("2FA enrollment session expired. Please restart enrollment.");
    }

    const verification = verifyTotpToken(pending.secretBase32, code, 0);
    if (!verification.valid) {
      throw new BadRequestError("Invalid verification code");
    }

    const secretEnc = encryptTotpSecret(pending.secretBase32, auth.user._id.toString());
    const usersCol = await collections.users();

    await usersCol.updateOne(
      { _id: auth.user._id },
      {
        $set: {
          totp: {
            secretEnc,
            enabledAt: new Date(),
            lastUsedStep: verification.step,
          },
          recoveryCodeHashes: pending.recoveryCodeHashes,
        },
      }
    );

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "totp_enrolled",
      outcome: "ok",
    });

    return okResponse({ message: "Two-factor authentication successfully enabled" });
  } catch (err) {
    return errorResponse(err);
  }
}
