"use client";

import { useState, useEffect } from "react";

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

  const [resolvedSrc, setResolvedSrc] = useState<string | null>(
    enabled && allowDownload && src ? src : null
  );
  const [error, setError] = useState<string | null>(null);
  const [isResolving, setIsResolving] = useState<boolean>(
    Boolean(enabled && !allowDownload && src)
  );

  useEffect(() => {
    if (!enabled || !src) {
      setResolvedSrc(null);
      setError(null);
      setIsResolving(false);
      return;
    }

    if (allowDownload) {
      setResolvedSrc(src);
      setError(null);
      setIsResolving(false);
      return;
    }

    let active = true;
    const controller = new AbortController();
    setResolvedSrc(null);
    setError(null);
    setIsResolving(true);

    fetchProtectedStreamUrl(src, false, streamTicketUrl, controller.signal)
      .then((url) => {
        if (!active) return;
        setResolvedSrc(url);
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

  return { resolvedSrc, error, isResolving };
}
