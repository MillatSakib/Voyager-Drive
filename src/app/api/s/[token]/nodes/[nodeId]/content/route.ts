import { NextRequest, NextResponse } from "next/server";
import { collections, requireObjectId } from "@/lib/db";
import { getValidShareByToken, validateShareSession } from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { resolveShareNodeDownloadAllowed, incrementFileTransferStat } from "@/lib/nodes/repo";
import { parseRange } from "@/lib/stream/range";
import { createContentStream } from "@/lib/stream/engine";
import { enforceRestrictedInlineMediaGuard } from "@/lib/stream/protect";
import { resolveContentServingPolicy } from "@/lib/stream/contentPolicy";
import { logAudit } from "@/lib/audit";
import { errorResponse, UnauthorizedError, NotFoundError, ForbiddenError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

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

    const { effectiveMime, effectiveDisposition, csp } = resolveContentServingPolicy({
      filename: node.name,
      storedMime: node.mime,
      dispositionParam: disposition,
      isSourcePreviewRequest: req.headers.get("x-voyager-preview") === "text",
      secFetchMode: req.headers.get("sec-fetch-mode"),
      secFetchDest: req.headers.get("sec-fetch-dest"),
    });

    const isDownloadRestricted = !effectiveAllowDownload;

    if ((disposition === "attachment" || effectiveDisposition === "attachment") && isDownloadRestricted) {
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
    headers.set("Content-Security-Policy", csp);

    const parsedRange = parseRange(rangeHeader, node.size);
    const shouldCountDownload =
      disposition === "attachment" && (!parsedRange || parsedRange.start === 0);

    const recordDownloadCount = async () => {
      if (!shouldCountDownload) return;
      const sharesCol = await collections.shares();
      const [nodeStats] = await Promise.all([
        incrementFileTransferStat(node._id, "download"),
        sharesCol.updateOne(
          { _id: share._id },
          { $inc: { downloadCount: 1 }, $set: { lastAccessAt: new Date() } }
        ),
      ]);
      if (nodeStats) {
        headers.set("X-Download-Count", String(nodeStats.downloadCount));
      }
      await logAudit({
        actor: { type: "share", id: share._id.toString(), email: session?.email || share.email },
        action: "share_download",
        nodeId: node._id,
        shareId: share._id,
        outcome: "ok",
      });
    };

    if (node.size === 0) {
      headers.set("Content-Length", "0");
      await recordDownloadCount();
      return new NextResponse(new Uint8Array(0), { status: 200, headers });
    }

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

      await recordDownloadCount();

      return new NextResponse(stream, { status: 206, headers });
    }

    headers.set("Content-Length", node.size.toString());
    const stream = await createContentStream({
      node,
      start: 0,
      end: node.size - 1,
      signal: req.signal,
    });

    await recordDownloadCount();

    return new NextResponse(stream, { status: 200, headers });
  } catch (err) {
    return errorResponse(err);
  }
}
