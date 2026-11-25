import crypto from "crypto";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { encryptVault, decryptVault } from "@/lib/crypto/vault";
import { hashToken } from "@/lib/crypto/kek";
import { enqueueEmail } from "@/lib/mail/outbox";

const SIGNUP_CHALLENGE_TTL_MS = 15 * 60 * 1000;
const EMAIL_OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

export interface SignupChallengePayload {
  name: string;
  email: string;
  passwordHash: string;
  exp: number;
}

/**
 * Seals pending signup registration data (never containing plaintext password)
 * into an authenticated AES-256-GCM token.
 */
export function sealSignupChallenge(params: {
  name: string;
  email: string;
  passwordHash: string;
}): string {
  const payload: SignupChallengePayload = {
    name: params.name,
    email: params.email,
    passwordHash: params.passwordHash,
    exp: Date.now() + SIGNUP_CHALLENGE_TTL_MS,
  };
  const enc = encryptVault(JSON.stringify(payload), "signup_challenge");
  return Buffer.from(JSON.stringify({ ...enc, aad: "" })).toString("base64url");
}

/**
 * Decrypts and validates expiration of a pending signup challenge token.
 */
export function openSignupChallenge(token: string): SignupChallengePayload | null {
  try {
    const rawEnc = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
    const aad = typeof rawEnc.aad === "string" ? rawEnc.aad : "";
    const buf = decryptVault(rawEnc, "signup_challenge", aad);
    const payload = JSON.parse(buf.toString("utf8")) as SignupChallengePayload;
    if (!payload || !payload.email || !payload.passwordHash || typeof payload.exp !== "number") {
      return null;
    }
    if (Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Issues a cryptographically random 6-digit verification code and queues delivery via email.
 */
export async function issueSignupEmailOtp(email: string): Promise<void> {
  const code = crypto.randomInt(100000, 1000000).toString();
  const codeHash = hashToken(code);

  const otpsCol = await collections.otps();
  await otpsCol.deleteMany({ email, purpose: "signup_verify" });
  await otpsCol.insertOne({
    _id: new ObjectId(),
    purpose: "signup_verify",
    email,
    codeHash,
    attempts: 0,
    expiresAt: new Date(Date.now() + EMAIL_OTP_TTL_MS),
    createdAt: new Date(),
  });

  await enqueueEmail(email, "otp", {
    code,
    purpose: "verifying your VoyagerDrive account registration",
  });
}

/**
 * Verifies a 6-digit signup OTP code with constant-time comparison and attempt limits.
 */
export async function verifySignupEmailOtp(email: string, rawCode: string): Promise<boolean> {
  const cleanCode = rawCode.trim().replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleanCode)) {
    return false;
  }

  const otpsCol = await collections.otps();
  const submittedHash = hashToken(cleanCode);
  const now = new Date();

  // Atomically consume matching unexpired OTP so concurrent requests cannot reuse the same code
  const consumed = await otpsCol.findOneAndDelete({
    email,
    purpose: "signup_verify",
    codeHash: submittedHash,
    expiresAt: { $gt: now },
    attempts: { $lt: MAX_OTP_ATTEMPTS },
  });
  if (consumed) {
    return true;
  }

  const incremented = await otpsCol.findOneAndUpdate(
    {
      email,
      purpose: "signup_verify",
      expiresAt: { $gt: now },
      attempts: { $lt: MAX_OTP_ATTEMPTS },
    },
    { $inc: { attempts: 1 } },
    { returnDocument: "after" }
  );
  if (incremented && (incremented.attempts || 0) >= MAX_OTP_ATTEMPTS) {
    await otpsCol.deleteOne({ _id: incremented._id }).catch(() => {});
  }
  return false;
}
