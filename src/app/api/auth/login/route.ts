import { NextRequest } from "next/server";
import { z } from "zod";
import crypto from "crypto";
import { collections } from "@/lib/db";
import { verifyPassword, verifyDummyPassword } from "@/lib/auth/password";
import {
  createSession,
  setSessionCookie,
  extractClientIp,
} from "@/lib/auth/session";
import {
  recordFailedLogin,
  resetFailedLogins,
  isAccountLocked,
  checkRateLimit,
} from "@/lib/auth/ratelimit";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, TooManyRequestsError } from "@/lib/http";
import { encryptVault } from "@/lib/crypto/vault";

const loginSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(1),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const ua = req.headers.get("user-agent");

    // IP rate limit check (10 requests per 10 minutes)
    const rateCheck = await checkRateLimit(`login_ip:${ip}`, 10, 600);
    if (!rateCheck.allowed) {
      throw new TooManyRequestsError("Too many login attempts. Please try again later.");
    }

    const body = await req.json();
    const { email, password } = loginSchema.parse(body);

    const usersCol = await collections.users();
    const user = await usersCol.findOne({ email });

    if (!user) {
      await verifyDummyPassword();
      await recordFailedLogin(null, ip);
      throw new UnauthorizedError("Invalid email or password");
    }

    if (user.status === "disabled") {
      throw new UnauthorizedError("Account is disabled. Contact your administrator.");
    }

    if (isAccountLocked(user)) {
      throw new TooManyRequestsError("Account is temporarily locked due to multiple failed attempts. Try again later.");
    }

    const isValid = await verifyPassword(user.passwordHash, password);
    if (!isValid) {
      const lockRes = await recordFailedLogin(user, ip);
      await logAudit({
        actor: { type: "user", id: user._id.toString(), email },
        action: "login_failed",
        ip,
        outcome: "denied",
        meta: { locked: lockRes.locked },
      });
      throw new UnauthorizedError("Invalid email or password");
    }

    // Reset failed logins on success
    await resetFailedLogins(user._id);

    // Check if 2FA is required (Mandatory for owner/admin, or if user enrolled TOTP)
    const isMfaRequired = Boolean(user.role === "owner" || user.role === "admin" || user.totp);

    if (isMfaRequired) {
      // Create a short-lived 5-minute encrypted challenge token
      const challengePayload = JSON.stringify({
        userId: user._id.toString(),
        exp: Date.now() + 5 * 60 * 1000,
      });
      const enc = encryptVault(challengePayload, "mfa_challenge", user._id.toString());
      const challengeToken = Buffer.from(JSON.stringify(enc)).toString("base64url");

      return okResponse({
        mfaRequired: true,
        challengeToken,
      });
    }

    // Non-MFA Member login
    const { token } = await createSession(user, ip, ua, false);
    await setSessionCookie(token);

    await logAudit({
      actor: { type: "user", id: user._id.toString(), email },
      action: "login_success",
      ip,
      outcome: "ok",
    });

    return okResponse({
      mfaRequired: false,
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
