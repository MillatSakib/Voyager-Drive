export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { ensureIndexes } = await import("./lib/db");
      await ensureIndexes();
    } catch (err) {
      console.error("Failed to run startup migrations:", err);
    }

    try {
      const { runBucketProbeJob } = await import("./lib/jobs/probe");
      const { processOutbox } = await import("./lib/mail/outbox");

      // Periodic bucket probing every 10 min
      setInterval(() => {
        runBucketProbeJob().catch((e) => console.error("Bucket probe job error:", e));
      }, 10 * 60 * 1000);

      // Periodic email outbox processing every 30s
      setInterval(() => {
        processOutbox().catch((e) => console.error("Email outbox error:", e));
      }, 30 * 1000);
    } catch (err) {
      console.error("Failed to start background instrumentation:", err);
    }
  }
}
