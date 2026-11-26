import crypto from "crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { hashToken } from "@/lib/crypto/kek";
import { env } from "@/lib/env";
import { validateSession } from "@/lib/auth/session";
import { getNodeById } from "@/lib/nodes/repo";
import { createShare } from "@/lib/shares/repo";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      throw new NotFoundError("Item not found");
    }
    const nodeId = new ObjectId(id);
    const node = await getNodeById(nodeId);
    if (!node || !node.ownerId.equals(auth.user._id)) {
      throw new NotFoundError("Item not found");
    }

    const sharesCol = await collections.shares();
    const shares = await sharesCol
      .find({ nodeId, revokedAt: null })
      .project({ passwordHash: 0 })
      .toArray();

    // Auto-repair any shares that don't have plaintext token stored yet
    for (const s of shares) {
      if (!s.token) {
        s.token = crypto.randomBytes(32).toString("base64url");
        s.tokenHash = hashToken(s.token);
        await sharesCol.updateOne(
          { _id: s._id },
          { $set: { token: s.token, tokenHash: s.tokenHash } }
        );
      }
    }

    const formatted = shares.map((s) => ({
      id: s._id.toString(),
      kind: s.kind,
      token: s.token,
      shareUrl: s.token ? `${env.APP_URL}/s/${s.token}` : undefined,
      email: s.email,
      role: s.role,
      allowDownload: s.allowDownload,
      hasPassword: Boolean(s.passwordHash),
      expiresAt: s.expiresAt,
      maxViews: s.maxViews,
      maxDownloads: s.maxDownloads,
      viewCount: s.viewCount,
      downloadCount: s.downloadCount,
      createdAt: s.createdAt,
    }));

    return okResponse({ shares: formatted });
  } catch (err) {
    return errorResponse(err);
  }
}

const createShareSchema = z.object({
  kind: z.enum(["public", "email"]),
  email: z.string().email().optional(),
  role: z.enum(["viewer", "editor"]).default("viewer"),
  allowDownload: z.boolean().default(true),
  password: z.string().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  maxViews: z.number().int().positive().nullable().optional(),
  maxDownloads: z.number().int().positive().nullable().optional(),
  message: z.string().max(500).optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      throw new NotFoundError("Item not found");
    }
    const nodeId = new ObjectId(id);
    const node = await getNodeById(nodeId);
    if (!node || !node.ownerId.equals(auth.user._id) || node.status !== "ready") {
      throw new NotFoundError("Item not found");
    }

    const body = await req.json();
    const parsed = createShareSchema.parse(body);

    const expiresAt = parsed.expiresAt ? new Date(parsed.expiresAt) : null;

    const { share, plainToken, shareUrl } = await createShare({
      nodeId,
      ownerId: auth.user._id,
      kind: parsed.kind,
      email: parsed.email,
      role: parsed.role,
      allowDownload: parsed.allowDownload,
      password: parsed.password,
      expiresAt,
      maxViews: parsed.maxViews,
      maxDownloads: parsed.maxDownloads,
      inviterName: auth.user.name,
      nodeName: node.name,
      message: parsed.message,
    });

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "share_create",
      nodeId,
      shareId: share._id,
      outcome: "ok",
      meta: { kind: parsed.kind, recipient: parsed.email },
    });

    return okResponse({
      share: {
        id: share._id.toString(),
        kind: share.kind,
        role: share.role,
        shareUrl,
        plainToken,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
