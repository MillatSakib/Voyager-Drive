import crypto from "crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { collections, SessionDoc, UserDoc } from "../db";
import { env } from "../env";
import { hashToken } from "../crypto/kek";

export const SESSION_COOKIE_NAME =
  process.env.NODE_ENV === "production" ? "__Host-sid" : "drive_sid";

export interface SessionContext {
  session: SessionDoc;
  user: UserDoc;
}

export function extractClientIp(req?: NextRequest | Request | Headers | null): string {
  if (!req) return "127.0.0.1";
  const headers =
    "headers" in req && req.headers && typeof (req.headers as Headers).get === "function"
      ? (req.headers as Headers)
      : typeof (req as Headers).get === "function"
      ? (req as Headers)
      : null;

  const xForwardedFor = headers?.get("x-forwarded-for");
  if (xForwardedFor && env.TRUSTED_PROXY_HOPS > 0) {
    const ips = xForwardedFor
      .split(",")
      .map((ip) => ip.trim())
      .filter((ip) => /^[a-fA-F0-9.:]{3,45}$/.test(ip));
    if (ips.length > 0) {
      const hops = Math.min(env.TRUSTED_PROXY_HOPS, ips.length);
      return ips[ips.length - hops] || ips[0];
    }
  }
  return "127.0.0.1";
}

export function hashUa(ua: string | null): string {
  return crypto.createHash("sha256").update(ua || "unknown").digest("hex").slice(0, 16);
}

export async function createSession(
  user: UserDoc,
  ip: string,
  ua: string | null,
  isMfaVerified: boolean = false
): Promise<{ token: string; session: SessionDoc }> {
  const token = crypto.randomBytes(32).toString("base64url");
  const hashedId = hashToken(token);
  const now = new Date();

  const idleMs = env.SESSION_IDLE_MINUTES * 60 * 1000;
  const expiresAt = new Date(now.getTime() + idleMs);

  const session: SessionDoc = {
    _id: hashedId,
    userId: user._id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt,
    ipHash: hashToken(ip),
    uaHash: hashUa(ua),
    mfaVerifiedAt: isMfaVerified ? now : null,
  };

  const sessionsCol = await collections.sessions();
  await sessionsCol.insertOne(session);

  return { token, session };
}

const SESSION_COOKIE_MAX_AGE_SECONDS = Math.max(env.SESSION_ABSOLUTE_HOURS, 24 * 30) * 3600;

const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
};

export function attachSessionCookie(res: NextResponse, token: string): NextResponse {
  res.cookies.set(SESSION_COOKIE_NAME, token, SESSION_COOKIE_OPTIONS);
  return res;
}

export async function setSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, SESSION_COOKIE_OPTIONS);
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, "", {
    ...SESSION_COOKIE_OPTIONS,
    maxAge: 0,
  });
}

export async function getSessionTokenFromRequest(req?: NextRequest | Request): Promise<string | null> {
  if (req) {
    if ("cookies" in req && req.cookies && typeof (req.cookies as any).get === "function") {
      const cookie = (req.cookies as any).get(SESSION_COOKIE_NAME)?.value;
      if (cookie) return cookie;
    }
    const headers = "headers" in req && req.headers ? req.headers : (req as any);
    if (typeof headers?.get === "function") {
      const header = headers.get("x-session-token");
      if (header) return header;
    }
  }
  try {
    const cookieStore = await cookies();
    return cookieStore.get(SESSION_COOKIE_NAME)?.value || null;
  } catch {
    return null;
  }
}

export async function validateSession(
  req?: NextRequest,
  options?: { touchMinIntervalMs?: number }
): Promise<SessionContext | null> {
  const token = await getSessionTokenFromRequest(req);
  if (!token) return null;

  const hashedId = hashToken(token);
  const sessionsCol = await collections.sessions();
  const session = await sessionsCol.findOne({ _id: hashedId });

  if (!session) return null;

  const now = new Date();
  if (now > session.expiresAt) {
    await sessionsCol.deleteOne({ _id: hashedId });
    return null;
  }

  const usersCol = await collections.users();
  const user = await usersCol.findOne({ _id: session.userId });
  if (!user || user.status === "disabled") {
    await sessionsCol.deleteOne({ _id: hashedId }).catch(() => {});
    return null;
  }

  // Slide idle timeout (expires after SESSION_IDLE_MINUTES when site is closed/unrefreshed;
  // kept alive indefinitely while site remains open via heartbeat or activity)
  const touchMinIntervalMs = options?.touchMinIntervalMs ?? 0;
  const elapsedSinceLastSeen = now.getTime() - session.lastSeenAt.getTime();
  if (touchMinIntervalMs <= 0 || elapsedSinceLastSeen >= touchMinIntervalMs) {
    const nextIdle = new Date(now.getTime() + env.SESSION_IDLE_MINUTES * 60 * 1000);
    await sessionsCol.updateOne(
      { _id: hashedId },
      { $set: { lastSeenAt: now, expiresAt: nextIdle } }
    );
    session.expiresAt = nextIdle;
    session.lastSeenAt = now;
  }

  return { session, user };
}

export async function revokeSession(sessionId: string): Promise<boolean> {
  const sessionsCol = await collections.sessions();
  const res = await sessionsCol.deleteOne({ _id: sessionId });
  return res.deletedCount > 0;
}

export async function revokeAllUserSessions(userId: ObjectId): Promise<number> {
  const sessionsCol = await collections.sessions();
  const res = await sessionsCol.deleteMany({ userId });
  return res.deletedCount;
}
