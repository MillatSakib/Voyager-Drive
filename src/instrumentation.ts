declare global {
  var __voyagerIntervalsStarted: boolean | undefined;
}

const isServerlessRuntime = Boolean(
  process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.NETLIFY ||
    process.env.FUNCTION_TARGET
);

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Non-blocking schema index check so cold serverless/VPS containers never stall first requests
    import("./lib/db")
      .then(({ ensureIndexesIfNeeded }) => ensureIndexesIfNeeded())
      .catch((err) => console.error("Failed to run startup index check:", err));

    // Never spawn unawaited setInterval loops inside serverless microVMs: pausing mid-I/O causes
    // half-open R2 socket errors that falsely increment probe failures and mark healthy buckets offline.
    if (isServerlessRuntime || globalThis.__voyagerIntervalsStarted) {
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
