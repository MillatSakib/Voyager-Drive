import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { extractClientIp } from "@/lib/auth/session";
import { openSignupChallenge, issueSignupEmailOtp } from "@/lib/auth/otp";
import {
  okResponse,
  errorResponse,
  UnauthorizedError,
  ConflictError,
  TooManyRequestsError,
} from "@/lib/http";

const resendSchema = z.object({
  verificationToken: z.string().min(1),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const body = await req.json();
    const { verificationToken } = resendSchema.parse(body);

    const challenge = openSignupChallenge(verificationToken);
    if (!challenge) {
      throw new UnauthorizedError("Sign-up session has expired. Please start again.");
    }

    const maxIpAttempts = process.env.NODE_ENV === "development" ? 50 : 10;
    const ipRate = await checkRateLimit(`signup_resend_ip:${ip}`, maxIpAttempts, 600);
    if (!ipRate.allowed) {
      throw new TooManyRequestsError("Too many code requests. Please wait.");
    }

    const cooldown = await checkRateLimit(`signup_resend:${challenge.email}`, 1, 30);
    if (!cooldown.allowed) {
      throw new TooManyRequestsError("Please wait 30 seconds before requesting another code.");
    }

    const usersCol = await collections.users();
    const existing = await usersCol.findOne({ email: challenge.email });
    if (existing) {
      throw new ConflictError("An account with this email already exists. Please sign in.");
    }

    await issueSignupEmailOtp(challenge.email);

    return okResponse({
      message: "A new 6-digit verification code has been sent to your email.",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
