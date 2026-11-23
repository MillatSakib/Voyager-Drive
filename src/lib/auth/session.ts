import crypto from "crypto";
import { cookies } from "next/headers";
import { NextRequest } from "next/server";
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

export function extractClientIp(req: NextRequest | Headers): string {
  const headers = req instanceof NextRequest ? req.headers : req;
  const xForwardedFor = headers.get("x-forwarded-for");
  if (xForwardedFor) {
    const ips = xForwardedFor.split(",").map((ip) => ip.trim());
    const hops = Math.min(env.TRUSTED_PROXY_HOPS, ips.length);
    return ips[ips.length - hops] || ips[0];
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

export async function setSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: env.SESSION_ABSOLUTE_HOURS * 3600,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export async function getSessionTokenFromRequest(req?: NextRequest): Promise<string | null> {
  if (req) {
    const cookie = req.cookies.get(SESSION_COOKIE_NAME)?.value;
    if (cookie) return cookie;
    const header = req.headers.get("x-session-token");
    if (header) return header;
  }
  try {
    const cookieStore = await cookies();
    return cookieStore.get(SESSION_COOKIE_NAME)?.value || null;
  } catch {
    return null;
  }
}

export async function validateSession(req?: NextRequest): Promise<SessionContext | null> {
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

  // Check absolute lifetime
  const absoluteExpiry = new Date(session.createdAt.getTime() + env.SESSION_ABSOLUTE_HOURS * 3600 * 1000);
  if (now > absoluteExpiry) {
    await sessionsCol.deleteOne({ _id: hashedId });
    return null;
  }

  const usersCol = await collections.users();
  const user = await usersCol.findOne({ _id: session.userId });
  if (!user || user.status === "disabled") {
    return null;
  }

  // Slide idle timeout
  const nextIdle = new Date(Math.min(now.getTime() + env.SESSION_IDLE_MINUTES * 60 * 1000, absoluteExpiry.getTime()));
  await sessionsCol.updateOne(
    { _id: hashedId },
    { $set: { lastSeenAt: now, expiresAt: nextIdle } }
  );
  session.expiresAt = nextIdle;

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
