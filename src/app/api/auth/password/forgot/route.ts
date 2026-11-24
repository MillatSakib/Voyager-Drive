import { NextRequest } from "next/server";
import { z } from "zod";
import crypto from "crypto";
import { ObjectId } from "mongodb";
import { collections, OtpDoc } from "@/lib/db";
import { env } from "@/lib/env";
import { enqueueEmail } from "@/lib/mail/outbox";
import { hashToken } from "@/lib/crypto/kek";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { extractClientIp } from "@/lib/auth/session";
import { okResponse, errorResponse, TooManyRequestsError } from "@/lib/http";

const forgotSchema = z.object({
  email: z.string().email().toLowerCase(),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const body = await req.json();
    const { email } = forgotSchema.parse(body);

    // Rate limit: per-IP and per-email limits
    const maxIpForgot = process.env.NODE_ENV === "development" ? 50 : 10;
    const ipRate = await checkRateLimit(`forgot_pw_ip:${ip}`, maxIpForgot, 600);
    if (!ipRate.allowed) {
      throw new TooManyRequestsError("Too many password reset requests. Please wait.");
    }

    const rateCheck = await checkRateLimit(`forgot_pw:${email}`, 3, 600);
    if (!rateCheck.allowed) {
      throw new TooManyRequestsError("Too many password reset requests. Please wait.");
    }

    const usersCol = await collections.users();
    const user = await usersCol.findOne({ email });

    // Always respond with success to prevent user enumeration
    if (user && user.status === "active") {
      const resetToken = crypto.randomBytes(32).toString("base64url");
      const tokenHash = hashToken(resetToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 min

      const otpsCol = await collections.otps();
      // Invalidate existing reset tokens for this email
      await otpsCol.deleteMany({ email, purpose: "password_reset" });

      const doc: OtpDoc = {
        _id: new ObjectId(),
        purpose: "password_reset",
        email,
        codeHash: tokenHash,
        attempts: 0,
        expiresAt,
      };
      await otpsCol.insertOne(doc);

      const resetUrl = `${env.APP_URL}/reset/${resetToken}`;
      await enqueueEmail(email, "password_reset", { resetUrl });
    }

    return okResponse({
      message: "If an account exists with this email, a password reset link has been sent.",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
