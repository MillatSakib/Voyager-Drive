import crypto from "crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { validateSession } from "@/lib/auth/session";
import { cleanupStaleUploads } from "@/lib/storage/pipeline";
import { cleanupExpiredTrash } from "@/lib/nodes/repo";
import { cleanupExpiredShares } from "@/lib/shares/repo";
import { reconcilePhysicalStorage } from "@/lib/storage/cleanup";
import { cleanupExpiredInvites } from "@/lib/jobs/cleanup";
import { processOutbox } from "@/lib/mail/outbox";
import { env } from "@/lib/env";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const cleanupSchema = z.object({
  minIdleMinutes: z.number().int().min(5).max(10080).optional(),
});

function isCronAuthorized(req: NextRequest): boolean {
  if (!env.CRON_SECRET) return false;
  const authHeader = req.headers.get("authorization") || "";
  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) return false;
  const provided = Buffer.from(authHeader.slice(prefix.length));
  const expected = Buffer.from(env.CRON_SECRET);
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

async function handleCleanup(req: NextRequest, minIdleMinutes?: number) {
  const cronOk = isCronAuthorized(req);
  if (cronOk) {
    const [result, trashResult, sharesDeleted, physicalRes, invitesDeleted] = await Promise.all([
      cleanupStaleUploads({
        maxAgeMinutes: minIdleMinutes ?? env.UPLOAD_IDLE_MINUTES,
        limit: 50,
      }),
      cleanupExpiredTrash({ limit: 50 }),
      cleanupExpiredShares(7).catch(() => 0),
      reconcilePhysicalStorage({
        graceMinutes: minIdleMinutes !== undefined ? Math.max(120, minIdleMinutes) : undefined,
        limitPerBucket: 100,
      }).catch(() => ({ scanned: 0, deleted: 0 })),
      cleanupExpiredInvites(7).catch(() => 0),
      processOutbox().catch(() => ({ processed: 0, sent: 0, failed: 0 })),
    ]);
    const summary = {
      ...result,
      expiredTrashDeleted: trashResult.deletedCount,
      expiredSharesDeleted: sharesDeleted,
      expiredInvitesDeleted: invitesDeleted,
      physicalOrphansDeleted: physicalRes.deleted,
    };
    await logAudit({
      actor: { type: "system" },
      action: "maintenance_cleanup_uploads",
      outcome: "ok",
      meta: summary as unknown as Record<string, unknown>,
    });
    return okResponse(summary);
  }

  const auth = await validateSession(req);
  if (!auth) throw new UnauthorizedError("Not authenticated");

  const isSystemAdmin = auth.user.role === "owner" || auth.user.role === "admin";
  const scopeOwnerId = isSystemAdmin ? undefined : auth.user._id;
  const [result, trashResult, physicalRes] = await Promise.all([
    cleanupStaleUploads({
      ownerId: scopeOwnerId,
      maxAgeMinutes: minIdleMinutes ?? env.UPLOAD_IDLE_MINUTES,
      limit: 50,
    }),
    cleanupExpiredTrash({ ownerId: scopeOwnerId, limit: 50 }),
    reconcilePhysicalStorage({
      ownerId: scopeOwnerId,
      graceMinutes: minIdleMinutes !== undefined ? Math.max(120, minIdleMinutes) : undefined,
      limitPerBucket: 100,
    }).catch(() => ({ scanned: 0, deleted: 0 })),
  ]);
  const summary = {
    ...result,
    expiredTrashDeleted: trashResult.deletedCount,
    physicalOrphansDeleted: physicalRes.deleted,
  };

  await logAudit({
    actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
    action: "maintenance_cleanup_uploads",
    outcome: "ok",
    meta: summary as unknown as Record<string, unknown>,
  });

  return okResponse(summary);
}

export async function GET(req: NextRequest) {
  try {
    return await handleCleanup(req);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const parsed = cleanupSchema.parse(body);
    return await handleCleanup(req, parsed.minIdleMinutes);
  } catch (err) {
    return errorResponse(err);
  }
}
