import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { hashPassword, validatePasswordPolicy, MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { extractClientIp } from "@/lib/auth/session";
import { sealSignupChallenge, issueSignupEmailOtp } from "@/lib/auth/otp";
import { logAudit } from "@/lib/audit";
import {
  okResponse,
  errorResponse,
  BadRequestError,
  ConflictError,
  TooManyRequestsError,
} from "@/lib/http";

const signupSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100),
  email: z.string().trim().email().toLowerCase().max(254),
  password: z.string().min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`).max(200),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const maxIpAttempts = process.env.NODE_ENV === "development" ? 50 : 10;
    const ipRate = await checkRateLimit(`signup_ip:${ip}`, maxIpAttempts, 600);
    if (!ipRate.allowed) {
      throw new TooManyRequestsError("Too many sign-up attempts. Please try again later.");
    }

    const body = await req.json();
    const parsed = signupSchema.parse(body);

    const emailRate = await checkRateLimit(`signup_email:${parsed.email}`, 5, 600);
    if (!emailRate.allowed) {
      throw new TooManyRequestsError("Too many sign-up requests for this email. Please wait.");
    }

    const policyCheck = validatePasswordPolicy(parsed.password, parsed.email);
    if (!policyCheck.valid) {
      throw new BadRequestError(policyCheck.error || "Password does not meet requirements");
    }

    const usersCol = await collections.users();
    const existing = await usersCol.findOne({ email: parsed.email });
    if (existing) {
      if (existing.status === "invited") {
        const otpsCol = await collections.otps();
        const activeInvite = await otpsCol.findOne({
          email: parsed.email,
          purpose: "invite",
          expiresAt: { $gt: new Date() },
        });
        if (!activeInvite) {
          await usersCol.deleteOne({ _id: existing._id, status: "invited" });
        } else {
          throw new ConflictError("An account with this email already exists. Please sign in.");
        }
      } else {
        throw new ConflictError("An account with this email already exists. Please sign in.");
      }
    }

    const passwordHash = await hashPassword(parsed.password);
    const verificationToken = sealSignupChallenge({
      name: parsed.name,
      email: parsed.email,
      passwordHash,
    });

    await issueSignupEmailOtp(parsed.email);

    await logAudit({
      actor: { type: "user", email: parsed.email },
      action: "signup_requested",
      ip,
      outcome: "ok",
    });

    return okResponse({
      verificationRequired: true,
      verificationToken,
      email: parsed.email,
      message: "A 6-digit verification code has been sent to your email.",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
