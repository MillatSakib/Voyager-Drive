import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections, UserDoc } from "@/lib/db";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { createSession, attachSessionCookie, extractClientIp } from "@/lib/auth/session";
import { openSignupChallenge, verifySignupEmailOtp } from "@/lib/auth/otp";
import { logAudit } from "@/lib/audit";
import {
  okResponse,
  errorResponse,
  UnauthorizedError,
  ConflictError,
  TooManyRequestsError,
} from "@/lib/http";

const verifySchema = z.object({
  verificationToken: z.string().min(1),
  code: z.string().trim().min(6).max(20),
});

export async function POST(req: NextRequest) {
  try {
    const ip = extractClientIp(req);
    const ua = req.headers.get("user-agent");

    const maxIpAttempts = process.env.NODE_ENV === "development" ? 100 : 15;
    const ipRate = await checkRateLimit(`signup_verify_ip:${ip}`, maxIpAttempts, 600);
    if (!ipRate.allowed) {
      throw new TooManyRequestsError("Too many verification attempts. Please wait.");
    }

    const body = await req.json();
    const { verificationToken, code } = verifySchema.parse(body);

    const challenge = openSignupChallenge(verificationToken);
    if (!challenge) {
      throw new UnauthorizedError("Sign-up session has expired. Please start again.");
    }

    const maxEmailAttempts = process.env.NODE_ENV === "development" ? 30 : 10;
    const emailRate = await checkRateLimit(`signup_verify:${challenge.email}`, maxEmailAttempts, 600);
    if (!emailRate.allowed) {
      throw new TooManyRequestsError("Too many verification attempts. Please sign up again later.");
    }

    const isValidCode = await verifySignupEmailOtp(challenge.email, code);
    if (!isValidCode) {
      await logAudit({
        actor: { type: "user", email: challenge.email },
        action: "signup_verify_failed",
        ip,
        outcome: "denied",
      });
      throw new UnauthorizedError("Invalid or expired verification code");
    }

    const usersCol = await collections.users();
    const existing = await usersCol.findOne({ email: challenge.email });
    if (existing) {
      throw new ConflictError("An account with this email already exists. Please sign in.");
    }

    const userId = new ObjectId();
    const newUser: UserDoc = {
      _id: userId,
      email: challenge.email,
      name: challenge.name,
      passwordHash: challenge.passwordHash,
      role: "member",
      status: "active",
      recoveryCodeHashes: [],
      failedLogins: 0,
      createdAt: new Date(),
    };

    try {
      await usersCol.insertOne(newUser);
    } catch (err: any) {
      if (err?.code === 11000) {
        throw new ConflictError("An account with this email already exists. Please sign in.");
      }
      throw err;
    }

    const { token } = await createSession(newUser, ip, ua, false);

    await logAudit({
      actor: { type: "user", id: userId.toString(), email: newUser.email },
      action: "user_signup",
      ip,
      outcome: "ok",
    });

    const res = okResponse({
      user: {
        id: userId.toString(),
        email: newUser.email,
        name: newUser.name,
        role: newUser.role,
      },
    });
    return attachSessionCookie(res, token);
  } catch (err) {
    return errorResponse(err);
  }
}
