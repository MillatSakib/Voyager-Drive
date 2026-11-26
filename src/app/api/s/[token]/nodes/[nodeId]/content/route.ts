import { NextRequest, NextResponse } from "next/server";
import { collections, requireObjectId } from "@/lib/db";
import { getValidShareByToken, validateShareSession } from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { resolveShareNodeDownloadAllowed } from "@/lib/nodes/repo";
import { parseRange } from "@/lib/stream/range";
import { createContentStream } from "@/lib/stream/engine";
import { enforceRestrictedInlineMediaGuard } from "@/lib/stream/protect";
import { logAudit } from "@/lib/audit";
import { errorResponse, UnauthorizedError, NotFoundError, ForbiddenError } from "@/lib/http";
import { getMimeTypeFromFilename } from "@/lib/utils";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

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

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string; nodeId: string }> }
) {
  try {
    const { token, nodeId } = await params;
    const { share } = await getValidShareByToken(token);

    // Verify unlocked
    const loggedIn = await validateSession(req);
    const isOwner = loggedIn && loggedIn.user._id.equals(share.ownerId);
    const isInvitedUser =
      loggedIn && share.email && loggedIn.user.email.toLowerCase() === share.email.toLowerCase();
    const session = await validateShareSession(share._id, req);
    const isPublicNoAuth = !share.passwordHash && !share.requireOtp;

    if (!isOwner && !isInvitedUser && !session && !isPublicNoAuth) {
      throw new UnauthorizedError("Access is locked");
    }

    const targetNodeId = requireObjectId(nodeId, () => new NotFoundError("File not found"));
    const nodesCol = await collections.nodes();
    const node = await nodesCol.findOne({ _id: targetNodeId, status: "ready" });
    if (!node || node.type !== "file") {
      throw new NotFoundError("File not found");
    }

    const url = new URL(req.url);
    const disposition = url.searchParams.get("disposition") || "inline";

    const { allowed: effectiveAllowDownload } = await resolveShareNodeDownloadAllowed(node, share);

    // Authorize share principal
    authorize(
      {
        type: "share",
        shareId: share._id,
        email: share.email,
        role: share.role,
        allowDownload: effectiveAllowDownload,
        nodeId: share.nodeId,
      },
      disposition === "attachment" ? "download" : "view",
      node
    );

    let effectiveMime = node.mime;
    if (!effectiveMime || effectiveMime === "application/octet-stream") {
      effectiveMime = getMimeTypeFromFilename(node.name, node.mime);
    }
    let effectiveDisposition: "inline" | "attachment" = "inline";
    const isAllowedInline = INLINE_ALLOWED_MIMES.has(effectiveMime) || effectiveMime.startsWith("image/");

    if (disposition === "attachment" || !isAllowedInline) {
      effectiveDisposition = "attachment";
      if (!isAllowedInline) effectiveMime = "application/octet-stream";
    }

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

    const isDownloadRestricted = !effectiveAllowDownload;

    if (effectiveDisposition === "attachment" && isDownloadRestricted) {
      throw new ForbiddenError("Download is restricted for this item");
    }

    const rangeHeader = req.headers.get("range");
    const principalKey = loggedIn
      ? `u:${loggedIn.user._id.toString()}`
      : session
      ? `s:${session._id}`
      : `p:${share._id.toString()}`;

    const streamGuard = isDownloadRestricted
      ? await enforceRestrictedInlineMediaGuard({
          req,
          nodeId: node._id.toString(),
          principalKey,
          effectiveMime,
          fileSize: node.size,
          rangeHeader,
        })
      : {};

    const headers = new Headers();
    headers.set("Content-Type", effectiveMime);
    const safeAscii = node.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const encoded = encodeURIComponent(node.name);
    headers.set(
      "Content-Disposition",
      `${effectiveDisposition}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`
    );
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
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Robots-Tag", "noindex, nofollow");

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

    if (node.size === 0) {
      headers.set("Content-Length", "0");
      return new NextResponse(new Uint8Array(0), { status: 200, headers });
    }

    const parsedRange = parseRange(rangeHeader, node.size);

    const shouldCountTransfer = !parsedRange || parsedRange.start === 0;
    const recordTransferCount = async () => {
      if (!shouldCountTransfer) return;
      const sharesCol = await collections.shares();
      if (effectiveDisposition === "attachment") {
        await sharesCol.updateOne({ _id: share._id }, { $inc: { downloadCount: 1 } });
      } else {
        await sharesCol.updateOne({ _id: share._id }, { $inc: { viewCount: 1 } });
      }
    };

    if (parsedRange) {
      const start = parsedRange.start;
      const end = streamGuard.maxSliceEnd
        ? streamGuard.maxSliceEnd(start, parsedRange.end)
        : parsedRange.end;
      headers.set("Content-Range", `bytes ${start}-${end}/${node.size}`);
      headers.set("Content-Length", (end - start + 1).toString());

      const stream = await createContentStream({
        node,
        start,
        end,
        signal: req.signal,
      });

      await recordTransferCount();

      return new NextResponse(stream, { status: 206, headers });
    }

    headers.set("Content-Length", node.size.toString());
    const stream = await createContentStream({
      node,
      start: 0,
      end: node.size - 1,
      signal: req.signal,
    });

    await recordTransferCount();

    await logAudit({
      actor: { type: "share", id: share._id.toString(), email: session?.email || share.email },
      action: effectiveDisposition === "attachment" ? "share_download" : "share_view",
      nodeId: node._id,
      shareId: share._id,
      outcome: "ok",
    });

    return new NextResponse(stream, { status: 200, headers });
  } catch (err) {
    return errorResponse(err);
  }
}
