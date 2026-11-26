import crypto from "crypto";
import { ObjectId } from "mongodb";
import { after } from "next/server";
import { collections } from "../db";
import { cleanupStaleUploads, StaleUploadCleanupResult } from "../storage/pipeline";
import { cleanupExpiredTrash } from "../nodes/repo";
import { cleanupExpiredShares } from "../shares/repo";
import { reconcilePhysicalStorage } from "../storage/cleanup";
import { reconcileClusterStorage } from "../storage/allocator";
import { processOutbox } from "../mail/outbox";

const CLEANUP_LOCK_ID = "stale_upload_cleanup";
const SWEEP_COOLDOWN_MS = 10 * 60 * 1000;
const PROCESS_SWEEP_CHECK_MS = 60 * 1000;
let lastProcessSweepCheckAt = 0;

/**
 * Removes expired unaccepted user invitations (> 7 days old) so stale "invited" accounts
 * do not permanently block future invites or signups for those emails.
 */
export async function cleanupExpiredInvites(maxAgeDays = 7): Promise<number> {
  const usersCol = await collections.users();
  const otpsCol = await collections.otps();
  const cutoff = new Date(Date.now() - maxAgeDays * 86400_000);

  const staleInvited = await usersCol
    .find({ status: "invited", createdAt: { $lte: cutoff } })
    .project<{ _id: ObjectId; email: string }>({ _id: 1, email: 1 })
    .limit(50)
    .toArray();

  if (staleInvited.length === 0) return 0;

  let removed = 0;
  for (const u of staleInvited) {
    const activeInvite = await otpsCol.findOne({
      email: u.email,
      purpose: "invite",
      expiresAt: { $gt: new Date() },
    });
    if (!activeInvite) {
      const res = await usersCol.deleteOne({ _id: u._id, status: "invited" });
      removed += res.deletedCount;
    }
  }
  return removed;
}

/**
 * Acquires the distributed MongoDB lease and cleans expired/orphaned incomplete uploads,
 * expired trash, expired shares/invites, stray physical objects, and pending outbox items.
 */
export async function runStaleUploadSweepIfDue(
  force: boolean = false
): Promise<StaleUploadCleanupResult | null> {
  const nowMs = Date.now();
  if (!force && process.env.NODE_ENV !== "test" && nowMs - lastProcessSweepCheckAt < PROCESS_SWEEP_CHECK_MS) {
    return null;
  }
  if (!force) {
    lastProcessSweepCheckAt = nowMs;
  }

  const jobLocksCol = await collections.jobLocks();
  const now = new Date(nowMs);
  const owner = crypto.randomBytes(8).toString("hex");

  if (!force) {
    const leaseUntil = new Date(nowMs + SWEEP_COOLDOWN_MS);
    const acquired = await jobLocksCol
      .findOneAndUpdate(
        {
          _id: CLEANUP_LOCK_ID,
          $or: [{ leaseUntil: { $lte: now } }, { leaseUntil: { $exists: false } }],
        },
        { $set: { owner, leaseUntil } },
        { upsert: true, returnDocument: "after" }
      )
      .catch(() => null);

    if (!acquired) {
      return null;
    }
  }

  try {
    const [uploadRes] = await Promise.all([
      cleanupStaleUploads({ limit: 20 }),
      cleanupExpiredTrash({ limit: 25 }).catch(() => ({ scanned: 0, deletedCount: 0 })),
      cleanupExpiredShares(7).catch(() => 0),
      cleanupExpiredInvites(7).catch(() => 0),
      reconcilePhysicalStorage({ limitPerBucket: 50 }).catch(() => ({ scanned: 0, deleted: 0 })),
      reconcileClusterStorage().catch(() => {}),
      processOutbox().catch(() => ({ processed: 0, sent: 0, failed: 0 })),
    ]);
    return uploadRes;
  } catch (err) {
    if (!force) {
      // Allow prompt retry within 30s if the sweep crashed unexpectedly
      await jobLocksCol
        .updateOne(
          { _id: CLEANUP_LOCK_ID, owner },
          { $set: { leaseUntil: new Date(Date.now() + 30_000) } }
        )
        .catch(() => {});
    }
    throw err;
  }
}

/**
 * Schedules a non-blocking stale-upload sweep compatible with both Vercel serverless (`after`)
 * and long-lived Node/Docker servers.
 */
export function scheduleStaleUploadSweep(): void {
  if (process.env.NODE_ENV === "test") return;
  try {
    after(async () => {
      await runStaleUploadSweepIfDue().catch((err) => {
        console.error("Scheduled stale upload cleanup failed:", err);
      });
    });
  } catch {
    // Fallback outside Next.js request context
    void runStaleUploadSweepIfDue().catch(() => {});
  }
}
