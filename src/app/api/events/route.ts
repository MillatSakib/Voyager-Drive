import { NextRequest } from "next/server";
import { clusterBus, ClusterEvent } from "@/lib/events/bus";
import { validateSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Close cleanly before Vercel's 60s maxDuration so EventSource reconnects without Lambda timeout errors
const STREAM_MAX_LIFETIME_MS = 50_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const SSE_RETRY_MS = 5_000;

export async function GET(req: NextRequest) {
  const auth = await validateSession(req);
  if (!auth) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (req.signal.aborted) {
    return new Response(null, { status: 499 });
  }

  const responseStream = new TransformStream();
  const writer = responseStream.writable.getWriter();
  const encoder = new TextEncoder();

  const isSystemAdmin = auth.user.role === "owner" || auth.user.role === "admin";
  const callerUserId = auth.user._id.toString();
  let cleaned = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let lifetimeTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (lifetimeTimer) {
      clearTimeout(lifetimeTimer);
      lifetimeTimer = null;
    }
    clusterBus.off("cluster_event", sendEvent);
    req.signal.removeEventListener("abort", cleanup);
    writer.close().catch(() => {});
  };

  const sendEvent = async (event: ClusterEvent) => {
    if (cleaned || req.signal.aborted) {
      cleanup();
      return;
    }
    if (!isSystemAdmin) {
      if (!event.data?.ownerId || event.data.ownerId !== callerUserId) {
        return;
      }
    }
    try {
      const payload = isSystemAdmin
        ? event
        : { type: event.type, data: { fileId: event.data.fileId }, ts: event.ts };
      const data = `data: ${JSON.stringify(payload)}\n\n`;
      await writer.write(encoder.encode(data));
    } catch {
      cleanup();
    }
  };

  clusterBus.on("cluster_event", sendEvent);
  req.signal.addEventListener("abort", cleanup, { once: true });

  // Initial retry directive + keepalive ping & periodic heartbeat to reap half-open dead sockets
  writer.write(encoder.encode(`retry: ${SSE_RETRY_MS}\n: keepalive\n\n`)).catch(() => cleanup());
  heartbeat = setInterval(() => {
    if (cleaned || req.signal.aborted) {
      cleanup();
      return;
    }
    writer.write(encoder.encode(": ping\n\n")).catch(() => cleanup());
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeat.unref === "function") {
    heartbeat.unref();
  }

  lifetimeTimer = setTimeout(() => {
    cleanup();
  }, STREAM_MAX_LIFETIME_MS);
  if (typeof lifetimeTimer.unref === "function") {
    lifetimeTimer.unref();
  }

  return new Response(responseStream.readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
