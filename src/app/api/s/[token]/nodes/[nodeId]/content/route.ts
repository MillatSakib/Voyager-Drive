import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { getValidShareByToken, validateShareSession } from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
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
    const session = await validateShareSession(share._id);

    if (!isOwner && !isInvitedUser && !session) {
      throw new UnauthorizedError("Access is locked");
    }

    const targetNodeId = new ObjectId(nodeId);
    const nodesCol = await collections.nodes();
    const node = await nodesCol.findOne({ _id: targetNodeId, status: "ready" });
    if (!node || node.type !== "file") {
      throw new NotFoundError("File not found");
    }

    const url = new URL(req.url);
    const disposition = url.searchParams.get("disposition") || "inline";

    // Authorize share principal
    authorize(
      {
        type: "share",
        shareId: share._id,
        email: share.email,
        role: share.role,
        allowDownload: share.allowDownload,
        nodeId: share.nodeId,
      },
      disposition === "attachment" ? "download" : "view",
      node
    );

    // Increment share view / download count
    const sharesCol = await collections.shares();
    if (disposition === "attachment") {
      await sharesCol.updateOne({ _id: share._id }, { $inc: { downloadCount: 1 } });
    } else {
      await sharesCol.updateOne({ _id: share._id }, { $inc: { viewCount: 1 } });
    }

    let effectiveMime = node.mime || "application/octet-stream";
    let effectiveDisposition: "inline" | "attachment" = "inline";

    if (disposition === "attachment" || !INLINE_ALLOWED_MIMES.has(effectiveMime)) {
      effectiveDisposition = "attachment";
      if (!INLINE_ALLOWED_MIMES.has(effectiveMime)) effectiveMime = "application/octet-stream";
    }

    if (
      node.name.toLowerCase().endsWith(".svg") ||
      node.name.toLowerCase().endsWith(".html") ||
      effectiveMime === "image/svg+xml" ||
      effectiveMime === "text/html"
    ) {
      effectiveDisposition = "attachment";
      effectiveMime = "application/octet-stream";
    }

    const headers = new Headers();
    headers.set("Content-Type", effectiveMime);
    const safeAscii = node.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const encoded = encodeURIComponent(node.name);
    headers.set(
      "Content-Disposition",
      `${effectiveDisposition}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`
    );
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "private, no-store");
    headers.set("Accept-Ranges", "bytes");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Robots-Tag", "noindex, nofollow");

    if (effectiveMime !== "application/pdf") {
      headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
    }

    if (node.size === 0) {
      headers.set("Content-Length", "0");
      return new NextResponse(new Uint8Array(0), { status: 200, headers });
    }

    const rangeHeader = req.headers.get("range");
    const parsedRange = parseRange(rangeHeader, node.size);

    if (parsedRange) {
      const { start, end } = parsedRange;
      headers.set("Content-Range", `bytes ${start}-${end}/${node.size}`);
      headers.set("Content-Length", (end - start + 1).toString());

      const stream = await createContentStream({
        node,
        start,
        end,
        signal: req.signal,
      });

      return new NextResponse(stream, { status: 206, headers });
    }

    headers.set("Content-Length", node.size.toString());
    const stream = await createContentStream({
      node,
      start: 0,
      end: node.size - 1,
      signal: req.signal,
    });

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
