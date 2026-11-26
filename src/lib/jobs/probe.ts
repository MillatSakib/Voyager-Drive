import crypto from "crypto";
import { collections } from "../db";
import { getChunkStore } from "../storage";
import { logAudit } from "../audit";

const PROBE_LOCK_ID = "bucket_probe_job";
const PROBE_LOCK_MS = 90_000;
const OFFLINE_FAILURE_THRESHOLD = 3;

export async function runBucketProbeJob(): Promise<{ total: number; healthy: number; offline: number }> {
  const jobLocksCol = await collections.jobLocks();
  const now = new Date();
  const owner = crypto.randomBytes(8).toString("hex");

  const acquired = await jobLocksCol
    .findOneAndUpdate(
      {
        _id: PROBE_LOCK_ID,
        $or: [{ leaseUntil: { $lte: now } }, { leaseUntil: { $exists: false } }],
      },
      { $set: { owner, leaseUntil: new Date(now.getTime() + PROBE_LOCK_MS) } },
      { upsert: true, returnDocument: "after" }
    )
    .catch(() => null);

  if (!acquired) {
    return { total: 0, healthy: 0, offline: 0 };
  }

  try {
    const bucketsCol = await collections.buckets();
    const buckets = await bucketsCol.find({}).toArray();
    const store = getChunkStore();

    let healthy = 0;
    let offline = 0;

    for (const bucket of buckets) {
      const probeRes = await store.probe(
        {
          _id: bucket._id.toString(),
          cloudAccountId: bucket.cloudAccountId,
          cloudAccountAlias: bucket.cloudAccountAlias,
          bucketName: bucket.bucketName,
          endpoint: bucket.endpoint,
          credsEnc: bucket.credsEnc,
        },
        { timeoutMs: 8_000 }
      );

      const update: Record<string, unknown> = {
        lastProbeAt: new Date(),
        lastProbeOk: probeRes.ok,
        lastProbeMs: probeRes.ms,
      };

      if (probeRes.ok) {
        healthy++;
        update.consecutiveProbeFailures = 0;
        if (bucket.status === "offline") {
          update.status = "active";
          await logAudit({
            actor: { type: "system" },
            action: "bucket_restored_online",
            outcome: "ok",
            meta: { bucketId: bucket._id.toString(), bucketName: bucket.bucketName },
          });
        }
      } else {
        const failures = (bucket.consecutiveProbeFailures || 0) + 1;
        update.consecutiveProbeFailures = failures;
        if (bucket.status === "offline") {
          offline++;
        } else if (bucket.status === "active" && failures >= OFFLINE_FAILURE_THRESHOLD) {
          offline++;
          update.status = "offline";
          await logAudit({
            actor: { type: "system" },
            action: "bucket_marked_offline",
            outcome: "error",
            meta: {
              bucketId: bucket._id.toString(),
              bucketName: bucket.bucketName,
              consecutiveFailures: failures,
            },
          });
        }
      }

      await bucketsCol.updateOne({ _id: bucket._id }, { $set: update });
    }

    return { total: buckets.length, healthy, offline };
  } finally {
    await jobLocksCol
      .updateOne({ _id: PROBE_LOCK_ID, owner }, { $set: { leaseUntil: new Date(0) } })
      .catch(() => {});
  }
}
