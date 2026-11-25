declare global {
  var __voyagerIntervalsStarted: boolean | undefined;
}

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { ensureIndexes } = await import("./lib/db");
      await ensureIndexes();
    } catch (err) {
      console.error("Failed to run startup migrations:", err);
    }

    if (globalThis.__voyagerIntervalsStarted) {
      return;
    }
    globalThis.__voyagerIntervalsStarted = true;

    try {
      const { runBucketProbeJob } = await import("./lib/jobs/probe");
      const { processOutbox } = await import("./lib/mail/outbox");
      const { runStaleUploadSweepIfDue } = await import("./lib/jobs/cleanup");

      // Periodic bucket probing and stale upload cleanup every 10 min
      const clusterTimer = setInterval(() => {
        runBucketProbeJob().catch((e) => console.error("Bucket probe job error:", e));
        runStaleUploadSweepIfDue().catch((e) => console.error("Stale upload cleanup error:", e));
      }, 10 * 60 * 1000);
      clusterTimer.unref();

      // Periodic email outbox processing every 30s
      const outboxTimer = setInterval(() => {
        processOutbox().catch((e) => console.error("Email outbox error:", e));
      }, 30 * 1000);
      outboxTimer.unref();
    } catch (err) {
      console.error("Failed to start background instrumentation:", err);
    }
  }
}
