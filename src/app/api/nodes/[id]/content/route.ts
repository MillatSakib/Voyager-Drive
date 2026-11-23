import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById } from "@/lib/nodes/repo";
import { parseRange } from "@/lib/stream/range";
import { createContentStream } from "@/lib/stream/engine";
import { logAudit } from "@/lib/audit";
import { errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

const INLINE_ALLOWED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/opus",
  "audio/wav",
  "audio/flac",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);

function formatContentDisposition(filename: string, disposition: "inline" | "attachment"): string {
  const safeAscii = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const encoded = encodeURIComponent(filename);
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return handleFileServing(req, params, false);
}

export async function HEAD(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return handleFileServing(req, params, true);
}

async function handleFileServing(
  req: NextRequest,
  paramsPromise: Promise<{ id: string }>,
  isHead: boolean
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await paramsPromise;
    const node = await getNodeById(id);
    if (!node || node.type !== "file" || node.status !== "ready") {
      throw new NotFoundError("File not found or not ready");
    }

    const url = new URL(req.url);
    const dispositionParam = url.searchParams.get("disposition") || "inline";

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      dispositionParam === "attachment" ? "download" : "view",
      node
    );

    // MIME safety check
    let effectiveMime = node.mime || "application/octet-stream";
    let effectiveDisposition: "inline" | "attachment" = "inline";

    if (dispositionParam === "attachment" || !INLINE_ALLOWED_MIMES.has(effectiveMime)) {
      effectiveDisposition = "attachment";
      if (!INLINE_ALLOWED_MIMES.has(effectiveMime)) {
        effectiveMime = "application/octet-stream";
      }
    }

    // Never render SVG or HTML inline in app origin
    if (node.name.toLowerCase().endsWith(".svg") || node.name.toLowerCase().endsWith(".html") || effectiveMime === "image/svg+xml" || effectiveMime === "text/html") {
      effectiveDisposition = "attachment";
      effectiveMime = "application/octet-stream";
    }

    const headers = new Headers();
    headers.set("Content-Type", effectiveMime);
    headers.set("Content-Disposition", formatContentDisposition(node.name, effectiveDisposition));
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "private, no-store");
    headers.set("Accept-Ranges", "bytes");

    // Safe sandbox CSP (PDF viewer in Chrome requires disabling sandbox)
    if (effectiveMime !== "application/pdf") {
      headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
    }

    // 0-byte file edge-case
    if (node.size === 0) {
      headers.set("Content-Length", "0");
      return new NextResponse(isHead ? null : new Uint8Array(0), { status: 200, headers });
    }

    const rangeHeader = req.headers.get("range");
    const parsedRange = parseRange(rangeHeader, node.size);

    if (parsedRange) {
      const { start, end } = parsedRange;
      const contentLength = end - start + 1;

      headers.set("Content-Range", `bytes ${start}-${end}/${node.size}`);
      headers.set("Content-Length", contentLength.toString());

      if (isHead) {
        return new NextResponse(null, { status: 206, headers });
      }

      const stream = await createContentStream({
        node,
        start,
        end,
        signal: req.signal,
      });

      return new NextResponse(stream, { status: 206, headers });
    }

    // Full 200 response
    headers.set("Content-Length", node.size.toString());

    if (isHead) {
      return new NextResponse(null, { status: 200, headers });
    }

    const stream = await createContentStream({
      node,
      start: 0,
      end: node.size - 1,
      signal: req.signal,
    });

    // Audit log
    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: effectiveDisposition === "attachment" ? "download" : "view",
      nodeId: node._id,
      outcome: "ok",
      meta: { name: node.name, size: node.size },
    });

    return new NextResponse(stream, { status: 200, headers });
  } catch (err) {
    return errorResponse(err);
  }
}
