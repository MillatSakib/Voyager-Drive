import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections, UserDoc } from "@/lib/db";
import { env } from "@/lib/env";
import { hashPassword, validatePasswordPolicy } from "@/lib/auth/password";
import { generateTotp, encryptTotpSecret } from "@/lib/auth/totp";
import { createSession, setSessionCookie, extractClientIp } from "@/lib/auth/session";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, BadRequestError, ForbiddenError } from "@/lib/http";

const setupSchema = z.object({
  setupToken: z.string().min(1),
  name: z.string().min(1).max(100),
  email: z.string().email().toLowerCase(),
  password: z.string().min(12),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = setupSchema.parse(body);

    // Verify setup token
    if (parsed.setupToken !== env.SETUP_TOKEN) {
      throw new ForbiddenError("Invalid setup token");
    }

    const usersCol = await collections.users();
    const existingCount = await usersCol.countDocuments();
    if (existingCount > 0) {
      throw new ForbiddenError("Setup has already been completed. Account creation is disabled.");
    }

    const policyCheck = validatePasswordPolicy(parsed.password, parsed.email);
    if (!policyCheck.valid) {
      throw new BadRequestError(policyCheck.error || "Password does not meet requirements");
    }

    const passwordHash = await hashPassword(parsed.password);
    const userId = new ObjectId();

    // Mandatory TOTP for Owner
    const totpData = generateTotp(parsed.email);
    const secretEnc = encryptTotpSecret(totpData.secretBase32, userId.toString());

    const newUser: UserDoc = {
      _id: userId,
      email: parsed.email,
      name: parsed.name,
      passwordHash,
      role: "owner",
      status: "active",
      totp: {
        secretEnc,
        enabledAt: new Date(),
        lastUsedStep: 0,
      },
      recoveryCodeHashes: totpData.recoveryCodeHashes,
      failedLogins: 0,
      createdAt: new Date(),
    };

    await usersCol.insertOne(newUser);

    const ip = extractClientIp(req);
    const ua = req.headers.get("user-agent");
    const { token } = await createSession(newUser, ip, ua, true);
    await setSessionCookie(token);

    await logAudit({
      actor: { type: "user", id: userId.toString(), email: parsed.email },
      action: "owner_setup",
      ip,
      outcome: "ok",
    });

    return okResponse({
      user: {
        id: userId.toString(),
        email: newUser.email,
        name: newUser.name,
        role: newUser.role,
      },
      totp: {
        uri: totpData.uri,
        secret: totpData.secretBase32,
        recoveryCodes: totpData.recoveryCodes,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
