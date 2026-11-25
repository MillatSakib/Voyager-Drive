import crypto from "crypto";
import { ObjectId } from "mongodb";
import { cookies } from "next/headers";
import { collections, ShareDoc, ShareSessionDoc, OtpDoc, NodeDoc } from "../db";
import { hashToken } from "../crypto/kek";
import { hashPassword, verifyPassword } from "../auth/password";
import { enqueueEmail } from "../mail/outbox";
import { env } from "../env";
import { logAudit } from "../audit";
import { NotFoundError, BadRequestError, UnauthorizedError, TooManyRequestsError } from "../http";
import { checkRateLimit } from "../auth/ratelimit";

export const SHARE_SESSION_COOKIE = "share_sid";

export function isShareCurrentlyActive(
  share: Pick<
    ShareDoc,
    "revokedAt" | "expiresAt" | "maxViews" | "maxDownloads" | "viewCount" | "downloadCount"
  >,
  now = new Date()
): boolean {
  if (share.revokedAt) return false;
  if (share.expiresAt && new Date(share.expiresAt) <= now) return false;
  if (share.maxViews && share.viewCount >= share.maxViews) return false;
  if (share.maxDownloads && share.downloadCount >= share.maxDownloads) return false;
  return true;
}

export function buildActiveShareMongoFilter(now = new Date()): Record<string, unknown> {
  return {
    revokedAt: null,
    $and: [
      { $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }] },
    ],
  };
}

export async function cleanupExpiredShares(retentionDays = 7): Promise<number> {
  const sharesCol = await collections.shares();
  const shareSessionsCol = await collections.shareSessions();
  const otpsCol = await collections.otps();
  const cutoff = new Date(Date.now() - retentionDays * 86400_000);

  const stale = await sharesCol
    .find({
      $or: [
        { revokedAt: { $lte: cutoff } },
        { expiresAt: { $lte: cutoff } },
      ],
    })
    .project<{ _id: ObjectId }>({ _id: 1 })
    .limit(100)
    .toArray();

  if (stale.length === 0) return 0;
  const ids = stale.map((s) => s._id);
  await Promise.all([
    shareSessionsCol.deleteMany({ shareId: { $in: ids } }),
    otpsCol.deleteMany({ shareId: { $in: ids } }),
  ]);
  const res = await sharesCol.deleteMany({ _id: { $in: ids } });
  return res.deletedCount;
}

export interface CreateShareParams {
  nodeId: ObjectId;
  ownerId: ObjectId;
  kind: "public" | "email";
  email?: string;
  role?: "viewer" | "editor";
  allowDownload?: boolean;
  password?: string;
  requireOtp?: boolean;
  expiresAt?: Date | null;
  maxViews?: number | null;
  maxDownloads?: number | null;
  inviterName?: string;
  nodeName?: string;
  message?: string;
}

export async function createShare(params: CreateShareParams): Promise<{ share: ShareDoc; plainToken: string; shareUrl: string }> {
  const plainToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(plainToken);

  let passwordHash: string | undefined = undefined;
  if (params.password) {
    passwordHash = await hashPassword(params.password);
  }

  const shareDoc: ShareDoc = {
    _id: new ObjectId(),
    nodeId: params.nodeId,
    ownerId: params.ownerId,
    kind: params.kind,
    tokenHash,
    token: plainToken,
    email: params.email ? params.email.toLowerCase() : undefined,
    role: params.role || "viewer",
    allowDownload: params.allowDownload !== undefined ? params.allowDownload : true,
    passwordHash,
    requireOtp: params.kind === "email" ? true : Boolean(params.requireOtp),
    expiresAt: params.expiresAt || null,
    maxViews: params.maxViews || null,
    maxDownloads: params.maxDownloads || null,
    viewCount: 0,
    downloadCount: 0,
    revokedAt: null,
    createdAt: new Date(),
  };

  const sharesCol = await collections.shares();
  await sharesCol.insertOne(shareDoc);

  const shareUrl = `${env.APP_URL}/s/${plainToken}`;

  // If email share, queue invitation email
  if (params.kind === "email" && params.email) {
    await enqueueEmail(params.email, "share_invite", {
      inviterName: params.inviterName || "A user",
      nodeName: params.nodeName || "a file",
      shareUrl,
      message: params.message,
    });
  }

  return { share: shareDoc, plainToken, shareUrl };
}

export async function getValidShareByToken(plainToken: string): Promise<{ share: ShareDoc; node: NodeDoc }> {
  const tokenHash = hashToken(plainToken);
  const sharesCol = await collections.shares();
  const share = await sharesCol.findOne({ tokenHash });

  if (!share) {
    const deletedSharesCol = await collections.deletedShares();
    const deletedRecord = await deletedSharesCol.findOne({ tokenHash });
    if (deletedRecord) {
      const label = deletedRecord.itemType === "folder" ? "folder" : "file";
      throw new NotFoundError(
        `This shared ${label} has been deleted by the owner.`,
        "SHARED_ITEM_DELETED"
      );
    }
    throw new NotFoundError("Share link not found or revoked", "SHARE_NOT_FOUND");
  }

  if (share.revokedAt) {
    throw new NotFoundError("Share link not found or revoked", "SHARE_REVOKED");
  }

  const now = new Date();
  if (share.expiresAt && new Date(share.expiresAt) < now) {
    throw new NotFoundError("Share link has expired", "SHARE_EXPIRED");
  }

  if (share.maxViews && share.viewCount >= share.maxViews) {
    throw new NotFoundError("Share link view limit exceeded", "SHARE_LIMIT_EXCEEDED");
  }

  if (share.maxDownloads && share.downloadCount >= share.maxDownloads) {
    throw new NotFoundError("Share link download limit exceeded", "SHARE_LIMIT_EXCEEDED");
  }

  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: share.nodeId });
  if (!node || node.status === "trashed" || node.status === "deleting") {
    const label = node?.type === "folder" ? "folder" : "file";
    throw new NotFoundError(
      `This shared ${label} has been deleted by the owner.`,
      "SHARED_ITEM_DELETED"
    );
  }
  if (node.status !== "ready") {
    throw new NotFoundError("Shared item is not available yet", "SHARED_ITEM_UNAVAILABLE");
  }

  return { share, node };
}

export async function requestShareOtp(share: ShareDoc, inputEmail: string, ip: string): Promise<void> {
  const rateKey = `share_otp_req:${share._id.toString()}:${ip}`;
  const rate = await checkRateLimit(rateKey, 3, 600); // 3 per 10 min
  if (!rate.allowed) {
    throw new TooManyRequestsError("Too many OTP requests. Please wait.");
  }

  // MUST: only send OTP if inputEmail matches share.email
  const cleanInput = inputEmail.trim().toLowerCase();
  const targetEmail = share.email?.toLowerCase();

  if (targetEmail && cleanInput === targetEmail) {
    // Generate cryptographically random 6-digit code
    const code = crypto.randomInt(100000, 1000000).toString();
    const codeHash = hashToken(code);

    const otpsCol = await collections.otps();
    // Delete existing OTPs for this share
    await otpsCol.deleteMany({ shareId: share._id, email: targetEmail });

    const otpDoc: OtpDoc = {
      _id: new ObjectId(),
      purpose: "share_access",
      shareId: share._id,
      email: targetEmail,
      codeHash,
      attempts: 0,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 min TTL
    };
    await otpsCol.insertOne(otpDoc);

    await enqueueEmail(targetEmail, "otp", { code, purpose: "accessing a shared item" });
  }
}

export async function verifyShareOtp(
  share: ShareDoc,
  inputEmail: string,
  code: string,
  ip: string
): Promise<string> {
  const rateKey = `share_otp_verify:${share._id.toString()}:${ip}`;
  const rate = await checkRateLimit(rateKey, 5, 600); // 5 attempts per 10 min
  if (!rate.allowed) {
    throw new TooManyRequestsError("Too many invalid verification attempts.");
  }

  const cleanInput = inputEmail.trim().toLowerCase();
  const cleanCode = code.trim();
  const inputHash = hashToken(cleanCode);

  const otpsCol = await collections.otps();
  const now = new Date();
  const consumed = await otpsCol.findOneAndDelete({
    shareId: share._id,
    email: cleanInput,
    codeHash: inputHash,
    expiresAt: { $gt: now },
    attempts: { $lt: 5 },
  });
  if (!consumed) {
    const bumped = await otpsCol.findOneAndUpdate(
      {
        shareId: share._id,
        email: cleanInput,
        expiresAt: { $gt: now },
        attempts: { $lt: 5 },
      },
      { $inc: { attempts: 1 } },
      { returnDocument: "after" }
    );
    if (bumped && bumped.attempts >= 5) {
      await otpsCol.deleteOne({ _id: bumped._id }).catch(() => {});
    }
    throw new UnauthorizedError("Verification code is invalid or has expired");
  }

  // Create shareSession
  return await createShareSession(share._id, cleanInput);
}

export async function createShareSession(shareId: ObjectId, email?: string): Promise<string> {
  const sessionToken = crypto.randomBytes(32).toString("base64url");
  const hashedId = hashToken(sessionToken);
  const expiresAt = new Date(Date.now() + 2 * 3600 * 1000); // 2 hours

  const shareSessionsCol = await collections.shareSessions();
  const session: ShareSessionDoc = {
    _id: hashedId,
    shareId,
    email,
    createdAt: new Date(),
    expiresAt,
  };
  await shareSessionsCol.insertOne(session);

  try {
    const cookieStore = await cookies();
    cookieStore.set(SHARE_SESSION_COOKIE, sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 2 * 3600,
    });
  } catch {
    // Allow callers outside Next request cookie store (e.g. direct route invocation in tests)
  }

  return sessionToken;
}

export async function validateShareSession(
  shareId: ObjectId,
  req?: { cookies?: { get: (name: string) => { value: string } | undefined } }
): Promise<ShareSessionDoc | null> {
  let token = req?.cookies?.get?.(SHARE_SESSION_COOKIE)?.value;
  if (!token) {
    try {
      const cookieStore = await cookies();
      token = cookieStore.get(SHARE_SESSION_COOKIE)?.value;
    } catch {
      return null;
    }
  }
  if (!token) return null;

  const hashedId = hashToken(token);
  const shareSessionsCol = await collections.shareSessions();
  const session = await shareSessionsCol.findOne({ _id: hashedId, shareId });

  if (!session) {
    return null;
  }
  if (new Date() > session.expiresAt) {
    await shareSessionsCol.deleteOne({ _id: hashedId }).catch(() => {});
    return null;
  }

  return session;
}
