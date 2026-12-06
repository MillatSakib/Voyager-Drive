import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import {
  getNodeById,
  isNodeDownloadRestrictedEffective,
  authorizeNodeViewOrShareAccess,
  incrementFileTransferStat,
} from "@/lib/nodes/repo";
import { parseRange } from "@/lib/stream/range";
import { createContentStream } from "@/lib/stream/engine";
import { enforceRestrictedInlineMediaGuard } from "@/lib/stream/protect";
import { resolveContentServingPolicy } from "@/lib/stream/contentPolicy";
import { logAudit } from "@/lib/audit";
import { errorResponse, UnauthorizedError, NotFoundError, ForbiddenError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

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
    const auth = await validateSession(req, { touchMinIntervalMs: 30_000 });
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await paramsPromise;
    if (!ObjectId.isValid(id)) {
      throw new NotFoundError("File not found or not ready");
    }
    const node = await getNodeById(id);
    if (!node || node.type !== "file" || node.status !== "ready") {
      throw new NotFoundError("File not found or not ready");
    }

    const url = new URL(req.url);
    const dispositionParam = url.searchParams.get("disposition") || "inline";

    const { isAuthorizedViaShare, shareAllowDownload } = await authorizeNodeViewOrShareAccess(
      auth.user,
      node,
      dispositionParam === "attachment" ? "download" : "view"
    );

    const { effectiveMime, effectiveDisposition, csp } = resolveContentServingPolicy({
      filename: node.name,
      storedMime: node.mime,
      dispositionParam,
      isSourcePreviewRequest: req.headers.get("x-voyager-preview") === "text",
      secFetchMode: req.headers.get("sec-fetch-mode"),
      secFetchDest: req.headers.get("sec-fetch-dest"),
    });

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
    headers.set("Content-Security-Policy", csp);

    const parsedRange = parseRange(rangeHeader, node.size);
    const shouldRecordDownload =
      !isHead && dispositionParam === "attachment" && (!parsedRange || parsedRange.start === 0);

    const recordDownload = async () => {
      if (!shouldRecordDownload) return;
      const stats = await incrementFileTransferStat(node._id, "download");
      if (stats) {
        headers.set("X-Download-Count", String(stats.downloadCount));
      }
      await logAudit({
        actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
        action: "download",
        nodeId: node._id,
        outcome: "ok",
        meta: { name: node.name, size: node.size },
      });
    };

    // 0-byte file edge-case
    if (node.size === 0) {
      headers.set("Content-Length", "0");
      if (!isHead) {
        await recordDownload();
      }
      return new NextResponse(isHead ? null : new Uint8Array(0), { status: 200, headers });
    }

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

      await recordDownload();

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

    await recordDownload();

    return new NextResponse(stream, { status: 200, headers });
  } catch (err) {
    return errorResponse(err);
  }
}
