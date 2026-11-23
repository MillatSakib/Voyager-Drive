import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import {
  generateTotp,
  encryptTotpSecret,
  verifyTotpToken,
} from "@/lib/auth/totp";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";
import { logAudit } from "@/lib/audit";

// GET: Start enrollment, returns QR uri and secret
export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const totpData = generateTotp(auth.user.email);
    return okResponse({
      secret: totpData.secretBase32,
      uri: totpData.uri,
      recoveryCodes: totpData.recoveryCodes,
      recoveryCodeHashes: totpData.recoveryCodeHashes,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

// POST: Confirm enrollment by verifying first 6-digit code
const confirmSchema = z.object({
  secret: z.string().min(1),
  code: z.string().length(6),
  recoveryCodeHashes: z.array(z.string()).min(1),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const body = await req.json();
    const { secret, code, recoveryCodeHashes } = confirmSchema.parse(body);

    const verification = verifyTotpToken(secret, code, 0);
    if (!verification.valid) {
      throw new BadRequestError("Invalid verification code");
    }

    const secretEnc = encryptTotpSecret(secret, auth.user._id.toString());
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
          recoveryCodeHashes,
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
