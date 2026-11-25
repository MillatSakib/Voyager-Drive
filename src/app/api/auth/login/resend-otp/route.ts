import { NextRequest } from "next/server";
import crypto from "crypto";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { decryptVault } from "@/lib/crypto/vault";
import { hashToken } from "@/lib/crypto/kek";
import { enqueueEmail } from "@/lib/mail/outbox";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { extractClientIp } from "@/lib/auth/session";
import {
  okResponse,
  errorResponse,
  UnauthorizedError,
  TooManyRequestsError,
  BadRequestError,
} from "@/lib/http";

const resendSchema = z.object({
  challengeToken: z.string().min(1),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const body = await req.json();
    const { challengeToken } = resendSchema.parse(body);

    let challengeData: { userId: string; exp: number };
    try {
      const rawEnc = JSON.parse(Buffer.from(challengeToken, "base64url").toString("utf8"));
      const aad = typeof rawEnc.aad === "string" ? rawEnc.aad : "";
      const buf = decryptVault(rawEnc, "mfa_challenge", aad);
      challengeData = JSON.parse(buf.toString("utf8"));
    } catch {
      throw new UnauthorizedError("Invalid or expired 2FA session. Please sign in again.");
    }

    if (!challengeData || Date.now() > challengeData.exp) {
      throw new UnauthorizedError("2FA session has expired. Please sign in again.");
    }

    // Rate limit: 1 resend per 30 seconds per user and max 10 per 10 min per IP
    const ipRate = await checkRateLimit(`resend_otp_ip:${ip}`, 10, 600);
    if (!ipRate.allowed) {
      throw new TooManyRequestsError("Too many code requests. Please wait.");
    }
    const rateCheck = await checkRateLimit(`resend_otp:${challengeData.userId}`, 1, 30);
    if (!rateCheck.allowed) {
      throw new TooManyRequestsError("Please wait 30 seconds before requesting another code.");
    }

    const usersCol = await collections.users();
    const user = await usersCol.findOne({ _id: new ObjectId(challengeData.userId) });
    if (!user || user.status === "disabled") {
      throw new UnauthorizedError("Account is unavailable or disabled");
    }

    const emailOtp = crypto.randomInt(100000, 1000000).toString();
    const codeHash = hashToken(emailOtp);

    const otpsCol = await collections.otps();
    await otpsCol.deleteMany({ userId: user._id, purpose: "login_mfa" });
    await otpsCol.insertOne({
      _id: new ObjectId(),
      purpose: "login_mfa",
      userId: user._id,
      email: user.email,
      codeHash,
      attempts: 0,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      createdAt: new Date(),
    });

    await enqueueEmail(user.email, "otp", {
      code: emailOtp,
      purpose: "logging in to your VoyagerDrive account",
    });

    return okResponse({ message: "A new verification code has been sent to your email." });
  } catch (err) {
    return errorResponse(err);
  }
}
