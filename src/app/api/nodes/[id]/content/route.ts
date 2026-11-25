import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import {
  getNodeById,
  isNodeDownloadRestrictedEffective,
  resolveShareNodeDownloadAllowed,
} from "@/lib/nodes/repo";
import { parseRange } from "@/lib/stream/range";
import { createContentStream } from "@/lib/stream/engine";
import { enforceRestrictedInlineMediaGuard } from "@/lib/stream/protect";
import { buildActiveShareMongoFilter, isShareCurrentlyActive } from "@/lib/shares/repo";
import { logAudit } from "@/lib/audit";
import { errorResponse, UnauthorizedError, NotFoundError, ForbiddenError } from "@/lib/http";
import { getMimeTypeFromFilename, escapeRegex } from "@/lib/utils";

const INLINE_ALLOWED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/svg+xml",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/ico",
  "image/tiff",
  "image/apng",
  "image/heic",
  "image/heif",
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

    let isAuthorizedViaShare = false;
    let shareAllowDownload = true;

    try {
      authorize(
        { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
        dispositionParam === "attachment" ? "download" : "view",
        node
      );
    } catch (e) {
      // Check if user has an active, non-expired share on this file or an ancestor
      const sharesCol = await collections.shares();
      const emailLower = auth.user.email.toLowerCase();
      const nodeIdsToCheck = [node._id, ...node.ancestors];
      const candidateShares = await sharesCol
        .find({
          nodeId: { $in: nodeIdsToCheck },
          ...buildActiveShareMongoFilter(),
          $or: [
            { email: emailLower },
            { email: { $regex: new RegExp(`^${escapeRegex(emailLower)}$`, "i") } },
            { accessedUserIds: auth.user._id },
          ],
        })
        .toArray();
      const validShare = candidateShares.find((s) => isShareCurrentlyActive(s));
      if (validShare) {
        isAuthorizedViaShare = true;
        const { allowed } = await resolveShareNodeDownloadAllowed(node, validShare);
        shareAllowDownload = allowed;
      } else {
        throw e;
      }
    }

    // MIME safety check
    let effectiveMime = node.mime;
    if (!effectiveMime || effectiveMime === "application/octet-stream") {
      effectiveMime = getMimeTypeFromFilename(node.name, node.mime);
    }
    let effectiveDisposition: "inline" | "attachment" = "inline";
    const isAllowedInline = INLINE_ALLOWED_MIMES.has(effectiveMime) || effectiveMime.startsWith("image/");

    if (dispositionParam === "attachment" || !isAllowedInline) {
      effectiveDisposition = "attachment";
      if (!isAllowedInline) {
        effectiveMime = "application/octet-stream";
      }
    }

    // Never render HTML or executable web scripts inline in app origin to prevent XSS
    if (
      node.name.toLowerCase().endsWith(".html") ||
      node.name.toLowerCase().endsWith(".htm") ||
      node.name.toLowerCase().endsWith(".xhtml") ||
      effectiveMime === "text/html" ||
      effectiveMime === "application/xhtml+xml"
    ) {
      effectiveDisposition = "attachment";
      effectiveMime = "application/octet-stream";
    }

    const isDownloadRestricted = isAuthorizedViaShare
      ? !shareAllowDownload
      : await isNodeDownloadRestrictedEffective(node);

    if (dispositionParam === "attachment" || effectiveDisposition === "attachment") {
      if (isDownloadRestricted) {
        throw new ForbiddenError(
          isAuthorizedViaShare
            ? "Download not permitted for this shared file"
            : "Download is restricted for this item"
        );
      }
    }

    const rangeHeader = req.headers.get("range");
    const streamGuard = isDownloadRestricted
      ? await enforceRestrictedInlineMediaGuard({
          req,
          nodeId: node._id.toString(),
          principalKey: `u:${auth.user._id.toString()}`,
          effectiveMime,
          fileSize: node.size,
          rangeHeader,
        })
      : {};

    const headers = new Headers();
    headers.set("Content-Type", effectiveMime);
    headers.set("Content-Disposition", formatContentDisposition(node.name, effectiveDisposition));
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set(
      "Cache-Control",
      isDownloadRestricted
        ? "private, no-store, no-cache, must-revalidate, max-age=0"
        : "private, no-store"
    );
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    headers.set("Accept-Ranges", "bytes");
    headers.set("X-File-Size", node.size.toString());

    // Safe sandbox CSP (SVG and other media sandboxed; PDF viewer requires frame-ancestors 'self')
    if (effectiveMime === "image/svg+xml") {
      headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; sandbox");
    } else if (effectiveMime === "application/pdf") {
      headers.set(
        "Content-Security-Policy",
        "default-src 'self' blob: data:; object-src 'self' blob: data:; frame-src 'self' blob: data:; frame-ancestors 'self';"
      );
    } else {
      headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
    }

    // 0-byte file edge-case
    if (node.size === 0) {
      headers.set("Content-Length", "0");
      return new NextResponse(isHead ? null : new Uint8Array(0), { status: 200, headers });
    }

    const parsedRange = parseRange(rangeHeader, node.size);

    if (parsedRange) {
      const start = parsedRange.start;
      const end = streamGuard.maxSliceEnd
        ? streamGuard.maxSliceEnd(start, parsedRange.end)
        : parsedRange.end;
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
