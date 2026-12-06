import {
  resolveEffectiveMime,
  isCodeFilename,
  isKnownBinaryFilename,
  isHtmlOrExecutableMarkup,
} from "@/lib/utils";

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
  "text/tab-separated-values",
  "text/css",
  "text/x-scss",
  "text/x-sass",
  "text/x-less",
  "text/jsx",
  "text/tsx",
  "text/x-python",
  "text/x-java-source",
  "text/x-c",
  "text/x-c++src",
  "text/x-c++hdr",
  "text/x-csharp",
  "text/x-go",
  "text/x-rustsrc",
  "text/x-ruby",
  "text/x-swift",
  "text/x-kotlin",
  "text/x-scala",
  "text/x-r",
  "text/x-diff",
  "application/json",
  "application/x-ipynb+json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/sql",
  "application/toml",
  "application/x-yaml",
  "application/x-sh",
  "application/x-httpd-php",
  "application/dart",
  "application/graphql",
  "application/x-tex",
]);

export function resolveContentServingPolicy(params: {
  filename: string;
  storedMime?: string;
  dispositionParam: string;
  isSourcePreviewRequest: boolean;
  secFetchMode: string | null;
  secFetchDest: string | null;
}): {
  effectiveMime: string;
  effectiveDisposition: "inline" | "attachment";
  csp: string;
} {
  const {
    filename,
    storedMime,
    dispositionParam,
    isSourcePreviewRequest,
    secFetchMode,
    secFetchDest,
  } = params;

  let effectiveMime = resolveEffectiveMime(filename, storedMime);
  let effectiveDisposition: "inline" | "attachment" =
    dispositionParam === "attachment" ? "attachment" : "inline";

  const isNavigation = secFetchMode === "navigate" || secFetchDest === "document";

  // Never render HTML or executable web markup inline in browser documents (prevent stored XSS).
  // Allow sandboxed plain-text source preview only when explicitly fetched as text by the UI viewer.
  if (isHtmlOrExecutableMarkup(filename, effectiveMime)) {
    if (effectiveDisposition === "inline" && isSourcePreviewRequest && !isNavigation) {
      effectiveMime = "text/plain; charset=utf-8";
    } else {
      effectiveDisposition = "attachment";
      effectiveMime = "application/octet-stream";
    }
  } else {
    const isCodeOrText =
      INLINE_ALLOWED_MIMES.has(effectiveMime) ||
      effectiveMime.startsWith("image/") ||
      effectiveMime.startsWith("text/") ||
      effectiveMime.endsWith("+json") ||
      effectiveMime.endsWith("+xml") ||
      isCodeFilename(filename);

    const canSniffAsSource =
      effectiveDisposition === "inline" &&
      isSourcePreviewRequest &&
      !isNavigation &&
      !isKnownBinaryFilename(filename);

    if (effectiveDisposition === "attachment" || (!isCodeOrText && !canSniffAsSource)) {
      effectiveDisposition = "attachment";
      if (!isCodeOrText && !canSniffAsSource) {
        effectiveMime = "application/octet-stream";
      }
    } else if (
      effectiveDisposition === "inline" &&
      effectiveMime === "application/octet-stream"
    ) {
      effectiveMime = "text/plain; charset=utf-8";
    }
  }

  let csp = "sandbox; default-src 'none'";
  if (effectiveMime === "image/svg+xml") {
    csp = "default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; sandbox";
  } else if (effectiveMime === "application/pdf") {
    csp =
      "default-src 'self' blob: data:; object-src 'self' blob: data:; frame-src 'self' blob: data:; frame-ancestors 'self';";
  }

  return { effectiveMime, effectiveDisposition, csp };
}
