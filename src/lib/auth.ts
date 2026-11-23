import crypto from "crypto";
import { NextRequest } from "next/server";

// 10 minutes in seconds and milliseconds
export const SESSION_DURATION_SECONDS = 10 * 60; // 600s
export const SESSION_DURATION_MS = SESSION_DURATION_SECONDS * 1000; // 600,000ms

function getSecretKey(): string {
  return process.env.APP_ACCESS_PASSWORD || "seyam_drive_secret_key_session_2026";
}

/**
 * Creates a signed time-bound session token that expires in 10 minutes.
 * Format: payloadBase64.hmacSignature
 */
export function createSessionToken(): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + SESSION_DURATION_MS;
  const payload = {
    exp: expiresAt,
    iat: Date.now(),
  };

  const payloadStr = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto
    .createHmac("sha256", getSecretKey())
    .update(payloadStr)
    .digest("base64url");

  return {
    token: `${payloadStr}.${signature}`,
    expiresAt,
  };
}

/**
 * Validates a session token.
 * Returns true only if the token signature is valid and current time < expiration time.
 */
export function verifySessionToken(token: string | null | undefined): boolean {
  if (!token || typeof token !== "string") return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [payloadStr, signature] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getSecretKey())
    .update(payloadStr)
    .digest("base64url");

  // Constant-time compare signature to avoid timing attacks
  if (signature.length !== expectedSig.length) return false;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
      return false;
    }
  } catch {
    return false;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadStr, "base64url").toString());
    if (typeof payload.exp !== "number") return false;
    // Check if 10-minute session has expired
    return Date.now() < payload.exp;
  } catch {
    return false;
  }
}

/**
 * Checks request authentication against password, cookie, and header token.
 */
export function checkAuth(request: NextRequest): {
  isAuthenticated: boolean;
  isAuthRequired: boolean;
} {
  const configuredPassword = process.env.APP_ACCESS_PASSWORD;
  const isAuthRequired = Boolean(configuredPassword && configuredPassword.trim().length > 0);

  if (!isAuthRequired) {
    return { isAuthenticated: true, isAuthRequired: false };
  }

  const cookieToken = request.cookies.get("drive_auth")?.value;
  const headerToken = request.headers.get("x-drive-token");
  const authHeader = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  const tokenToTest = cookieToken || headerToken || authHeader;
  const isAuthenticated = verifySessionToken(tokenToTest);

  return { isAuthenticated, isAuthRequired: true };
}
