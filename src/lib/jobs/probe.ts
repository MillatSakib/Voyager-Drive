import { collections } from "../db";
import { getChunkStore } from "../storage";
import { logAudit } from "../audit";

export async function runBucketProbeJob(): Promise<{ total: number; healthy: number; offline: number }> {
  const bucketsCol = await collections.buckets();
  const buckets = await bucketsCol.find({}).toArray();
  const store = getChunkStore();

  let healthy = 0;
  let offline = 0;

  for (const bucket of buckets) {
    const probeRes = await store.probe({
      _id: bucket._id.toString(),
      cloudAccountId: bucket.cloudAccountId,
      cloudAccountAlias: bucket.cloudAccountAlias,
      bucketName: bucket.bucketName,
      endpoint: bucket.endpoint,
      credsEnc: bucket.credsEnc,
    });

    const update: any = {
      lastProbeAt: new Date(),
      lastProbeOk: probeRes.ok,
      lastProbeMs: probeRes.ms,
    };

    if (probeRes.ok) {
      healthy++;
      // If was offline, restore to active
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
      offline++;
      // Mark offline if active
      if (bucket.status === "active") {
        update.status = "offline";
        await logAudit({
          actor: { type: "system" },
          action: "bucket_marked_offline",
          outcome: "error",
          meta: { bucketId: bucket._id.toString(), bucketName: bucket.bucketName },
        });
      }
    }

    await bucketsCol.updateOne({ _id: bucket._id }, { $set: update });
  }

  return { total: buckets.length, healthy, offline };
}
