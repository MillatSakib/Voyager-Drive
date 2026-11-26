"use client";

import { useState, useEffect } from "react";
import { CloudFile } from "./types";

const RASTER_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|ico|cur|tiff?|avif|apng|heic|heif)$/i;
const ALL_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|cur|tiff?|avif|apng|heic|heif)$/i;

export function getCardPreviewConfig(file: Pick<CloudFile, "id" | "name" | "category" | "contentType" | "previewUrl" | "downloadRestricted" | "allowDownload">) {
  const previewSrc =
    file.previewUrl || (file.id ? `/api/nodes/${file.id}/content?disposition=inline` : undefined);
  const isImage = file.category === "image" || ALL_IMAGE_EXT_RE.test(file.name);
  const isSvg = file.contentType === "image/svg+xml" || /\.svg$/i.test(file.name);
  const isRasterImage =
    isImage && !isSvg && (file.category === "image" || file.contentType?.startsWith("image/") || RASTER_IMAGE_EXT_RE.test(file.name));
  const isRestricted = Boolean(file.downloadRestricted || file.allowDownload === false);
  const isSharePreview = Boolean(file.previewUrl?.startsWith("/api/s/"));
  const directThumbSrc =
    !isSharePreview && isRasterImage && file.id ? `/api/nodes/${file.id}/thumb` : null;

  return {
    previewSrc,
    isImage,
    isSvg,
    isRestricted,
    directThumbSrc,
    requiresStreamTicketForCardImg: Boolean(previewSrc && isImage && !directThumbSrc),
  };
}

export function deriveStreamTicketUrl(src: string, explicitTicketUrl?: string): string {
  if (explicitTicketUrl) return explicitTicketUrl;
  return src.replace(/\/content(\?.*)?$/, "/stream-ticket");
}

export async function fetchProtectedStreamUrl(
  src: string,
  allowDownload: boolean,
  explicitTicketUrl?: string,
  signal?: AbortSignal
): Promise<string> {
  if (allowDownload) return src;
  const ticketEndpoint = deriveStreamTicketUrl(src, explicitTicketUrl);
  const res = await fetch(ticketEndpoint, {
    method: "POST",
    credentials: "same-origin",
    signal,
  });
  const data = await res.json();
  if (!res.ok || !data?.ok || !data.ticket) {
    throw new Error(data?.error || "Unable to authorize protected stream");
  }
  const sep = src.includes("?") ? "&" : "?";
  return `${src}${sep}st=${encodeURIComponent(data.ticket)}`;
}

export function useProtectedStreamUrl(options: {
  src: string;
  allowDownload?: boolean;
  streamTicketUrl?: string;
  enabled?: boolean;
  retryKey?: number;
}): {
  resolvedSrc: string | null;
  error: string | null;
  isResolving: boolean;
} {
  const {
    src,
    allowDownload = true,
    streamTicketUrl,
    enabled = true,
    retryKey = 0,
  } = options;

  const [state, setState] = useState<{
    url: string | null;
    forSrc: string;
    forAllowDownload: boolean;
  }>({
    url: enabled && allowDownload && src ? src : null,
    forSrc: src,
    forAllowDownload: allowDownload,
  });
  const [error, setError] = useState<string | null>(null);
  const [isResolving, setIsResolving] = useState<boolean>(
    Boolean(enabled && !allowDownload && src)
  );

  useEffect(() => {
    if (!enabled || !src) {
      setState({ url: null, forSrc: src, forAllowDownload: allowDownload });
      setError(null);
      setIsResolving(false);
      return;
    }

    if (allowDownload) {
      setState({ url: src, forSrc: src, forAllowDownload: true });
      setError(null);
      setIsResolving(false);
      return;
    }

    let active = true;
    const controller = new AbortController();
    setState({ url: null, forSrc: src, forAllowDownload: false });
    setError(null);
    setIsResolving(true);

    fetchProtectedStreamUrl(src, false, streamTicketUrl, controller.signal)
      .then((url) => {
        if (!active) return;
        setState({ url, forSrc: src, forAllowDownload: false });
        setIsResolving(false);
      })
      .catch((err) => {
        if (!active || err?.name === "AbortError") return;
        setError(err?.message || "Unable to establish protected stream.");
        setIsResolving(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [src, allowDownload, streamTicketUrl, enabled, retryKey]);

  const synchronizedSrc =
    !enabled || !src
      ? null
      : allowDownload
        ? src
        : state.forSrc === src && !state.forAllowDownload
          ? state.url
          : null;

  return { resolvedSrc: synchronizedSrc, error, isResolving };
}
