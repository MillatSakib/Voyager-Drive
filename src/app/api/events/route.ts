import { NextRequest } from "next/server";
import { clusterBus, ClusterEvent } from "@/lib/events/bus";
import { validateSession } from "@/lib/auth/session";
import { UnauthorizedError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await validateSession(req);
  if (!auth) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const responseStream = new TransformStream();
  const writer = responseStream.writable.getWriter();
  const encoder = new TextEncoder();

  const isSystemAdmin = auth.user.role === "owner" || auth.user.role === "admin";
  const callerUserId = auth.user._id.toString();

  const sendEvent = async (event: ClusterEvent) => {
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
    } catch {}
  };

  clusterBus.on("cluster_event", sendEvent);

  req.signal.addEventListener("abort", () => {
    clusterBus.off("cluster_event", sendEvent);
    writer.close().catch(() => {});
  });

  // Initial keepalive ping
  writer.write(encoder.encode(": keepalive\n\n")).catch(() => {});

  return new Response(responseStream.readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
