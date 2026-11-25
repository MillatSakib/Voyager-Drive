import crypto from "crypto";
import { NextRequest } from "next/server";
import { encryptVault, decryptVault } from "@/lib/crypto/vault";
import { hashUa } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/auth/ratelimit";
import { ForbiddenError, TooManyRequestsError } from "@/lib/http";

export interface StreamTicketPayload {
  nodeId: string;
  principalKey: string;
  uaHash: string;
  exp: number;
  jti: string;
}

const STREAM_TICKET_TTL_MS = 15 * 60 * 1000; // 15 minutes

export function issueStreamTicket(params: {
  nodeId: string;
  principalKey: string;
  ua: string | null;
  ttlMs?: number;
}): string {
  const payload: StreamTicketPayload = {
    nodeId: params.nodeId,
    principalKey: params.principalKey,
    uaHash: hashUa(params.ua),
    exp: Date.now() + (params.ttlMs ?? STREAM_TICKET_TTL_MS),
    jti: crypto.randomBytes(12).toString("hex"),
  };

  const enc = encryptVault(JSON.stringify(payload), "stream-ticket", params.nodeId);
  return Buffer.from(JSON.stringify(enc)).toString("base64url");
}

export function verifyStreamTicket(
  token: string | null | undefined,
  expected: { nodeId: string; principalKey: string; ua: string | null }
): boolean {
  if (!token || typeof token !== "string") return false;
  try {
    const rawEnc = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
    const buf = decryptVault(rawEnc, "stream-ticket", expected.nodeId);
    const payload = JSON.parse(buf.toString("utf8")) as StreamTicketPayload;

    if (!payload || payload.nodeId !== expected.nodeId) return false;
    if (payload.principalKey !== expected.principalKey) return false;
    if (payload.uaHash !== hashUa(expected.ua)) return false;
    if (typeof payload.exp !== "number" || Date.now() > payload.exp) return false;

    return true;
  } catch {
    return false;
  }
}

export function computeRestrictedMediaSliceLimit(totalSize: number): number {
  if (totalSize <= 0) return 0;
  if (totalSize <= 192 * 1024) {
    return Math.max(16 * 1024, Math.floor(totalSize / 2));
  }
  return Math.max(64 * 1024, Math.min(512 * 1024, Math.floor(totalSize / 3)));
}

export async function enforceRestrictedInlineMediaGuard(params: {
  req: NextRequest;
  nodeId: string;
  principalKey: string;
  effectiveMime: string;
  fileSize: number;
  rangeHeader: string | null;
}): Promise<{ maxSliceEnd?: (start: number, requestedEnd: number) => number }> {
  const { req, nodeId, principalKey, effectiveMime, fileSize, rangeHeader } = params;
  const headers = req.headers;

  const secFetchMode = headers.get("sec-fetch-mode");
  const secFetchDest = headers.get("sec-fetch-dest");
  const secFetchSite = headers.get("sec-fetch-site");

  // 1. Block "Open in new tab", address-bar URL paste, and <a href> navigation downloads
  if (secFetchMode === "navigate" || secFetchDest === "document") {
    throw new ForbiddenError("Direct tab navigation is disabled for download-restricted items");
  }
  if (secFetchSite && secFetchSite !== "same-origin") {
    throw new ForbiddenError("Direct URL access and cross-origin embedding are disabled for restricted items");
  }

  const isVideo = effectiveMime.startsWith("video/");
  const isAudio = effectiveMime.startsWith("audio/");
  const isRasterImage =
    effectiveMime.startsWith("image/") && effectiveMime !== "image/svg+xml";

  // 2. Block JS fetch() / script downloads via Sec-Fetch-Dest (browsers forbid scripts from spoofing Sec-Fetch-*)
  if (isVideo && secFetchDest && secFetchDest !== "video") {
    throw new ForbiddenError("Direct script or network fetch is disabled for restricted videos");
  }
  if (isAudio && secFetchDest && secFetchDest !== "audio") {
    throw new ForbiddenError("Direct script or network fetch is disabled for restricted audio");
  }
  if (isRasterImage && secFetchDest && secFetchDest !== "image") {
    throw new ForbiddenError("Direct script or network fetch is disabled for restricted images");
  }

  // 3. Require ephemeral stream ticket on ALL download-restricted inline content
  const url = new URL(req.url);
  const streamTicket = url.searchParams.get("st");
  const ua = headers.get("user-agent");

  if (!verifyStreamTicket(streamTicket, { nodeId, principalKey, ua })) {
    throw new ForbiddenError("Valid stream ticket required for download-restricted items");
  }

  // 4. For restricted Video & Audio: enforce strict Range-only slicing, slice cap, and rate limit
  if (isVideo || isAudio) {
    if (!rangeHeader && fileSize > 0) {
      throw new ForbiddenError("Full-file download requests are blocked for restricted media");
    }

    const rate = await checkRateLimit(`stream_slice:${principalKey}:${nodeId}`, 120, 60);
    if (!rate.allowed) {
      throw new TooManyRequestsError("Stream rate limit exceeded. Please wait before buffering further.");
    }

    const maxSlice = computeRestrictedMediaSliceLimit(fileSize);
    if (maxSlice > 0) {
      return {
        maxSliceEnd: (start: number, requestedEnd: number) =>
          Math.min(requestedEnd, start + maxSlice - 1, fileSize - 1),
      };
    }
  }

  return {};
}
