"use client";

import { ensurePdfJsLoaded } from "@/lib/pdfjs";
import {
  THUMBNAIL_MAX_DIMENSION,
  THUMBNAIL_TARGET_DATA_URL_CHARS,
  getThumbnailMediaKind,
  isSafeRasterThumbnailDataUrl,
} from "@/lib/thumbnailShared";

const MAX_CONCURRENT_THUMB_GEN = 2;
let activeThumbGen = 0;
const thumbGenQueue: Array<() => void> = [];

function runWithThumbnailSlot<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    return Promise.resolve(null as T);
  }
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      if (signal?.aborted) {
        activeThumbGen = Math.max(0, activeThumbGen);
        const next = thumbGenQueue.shift();
        if (next) next();
        resolve(null as T);
        return;
      }
      activeThumbGen++;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeThumbGen = Math.max(0, activeThumbGen - 1);
          const next = thumbGenQueue.shift();
          if (next) next();
        });
    };

    if (activeThumbGen < MAX_CONCURRENT_THUMB_GEN) {
      start();
    } else {
      thumbGenQueue.push(start);
    }
  });
}

function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDim: number = THUMBNAIL_MAX_DIMENSION
): { width: number; height: number } | null {
  if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth <= 0 || srcHeight <= 0) {
    return null;
  }
  const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function drawScaledToCanvas(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxDim: number = THUMBNAIL_MAX_DIMENSION,
  fillWhiteBg: boolean = false
): HTMLCanvasElement | null {
  const dims = computeTargetDimensions(srcWidth, srcHeight, maxDim);
  if (!dims) return null;
  const canvas = document.createElement("canvas");
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext("2d", { alpha: !fillWhiteBg });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (fillWhiteBg) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, dims.width, dims.height);
  }
  ctx.drawImage(source, 0, 0, dims.width, dims.height);
  return canvas;
}

/**
 * Encodes a canvas into the smallest safe raster base64 data URL (WebP preferred, JPEG fallback).
 */
export function canvasToCompactThumbnailDataUrl(canvas: HTMLCanvasElement): string | null {
  if (typeof document === "undefined" || canvas.width <= 0 || canvas.height <= 0) return null;

  const tryEncode = (target: HTMLCanvasElement, mime: "image/webp" | "image/jpeg", quality: number): string | null => {
    try {
      const url = target.toDataURL(mime, quality);
      if (!url.startsWith(`data:${mime};base64,`)) return null;
      return isSafeRasterThumbnailDataUrl(url) ? url : null;
    } catch {
      return null;
    }
  };

  const webpNormal = tryEncode(canvas, "image/webp", 0.62);
  if (webpNormal && webpNormal.length <= THUMBNAIL_TARGET_DATA_URL_CHARS) return webpNormal;

  const webpCompact = tryEncode(canvas, "image/webp", 0.46);
  if (webpCompact && webpCompact.length <= THUMBNAIL_TARGET_DATA_URL_CHARS) return webpCompact;

  // Downscale slightly if still larger than budget (e.g. high-frequency noise)
  if (Math.max(canvas.width, canvas.height) > 144) {
    const smaller = drawScaledToCanvas(canvas, canvas.width, canvas.height, 144, false);
    if (smaller) {
      const tinyWebp = tryEncode(smaller, "image/webp", 0.44);
      if (tinyWebp) return tinyWebp;
    }
  }

  if (webpCompact) return webpCompact;
  if (webpNormal) return webpNormal;

  // Fallback for environments without WebP canvas encoder support
  const jpgNormal = tryEncode(canvas, "image/jpeg", 0.64);
  if (jpgNormal && jpgNormal.length <= THUMBNAIL_TARGET_DATA_URL_CHARS) return jpgNormal;
  return tryEncode(canvas, "image/jpeg", 0.46) || jpgNormal;
}

/**
 * Captures a compact base64 thumbnail directly from an already-rendered canvas (zero extra network calls).
 */
export function captureThumbnailFromCanvas(
  sourceCanvas: HTMLCanvasElement,
  fillWhiteBg: boolean = false
): string | null {
  try {
    const scaled = drawScaledToCanvas(
      sourceCanvas,
      sourceCanvas.width,
      sourceCanvas.height,
      THUMBNAIL_MAX_DIMENSION,
      fillWhiteBg
    );
    if (!scaled) return null;
    return canvasToCompactThumbnailDataUrl(scaled);
  } catch {
    return null;
  }
}

/**
 * Captures a compact base64 thumbnail directly from a loaded <img> element.
 */
export function captureThumbnailFromImageElement(img: HTMLImageElement): string | null {
  try {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const scaled = drawScaledToCanvas(img, w, h, THUMBNAIL_MAX_DIMENSION, false);
    if (!scaled) return null;
    return canvasToCompactThumbnailDataUrl(scaled);
  } catch {
    return null;
  }
}

/**
 * Captures a compact base64 thumbnail from the active frame of a <video> element.
 */
export function captureThumbnailFromVideoElement(video: HTMLVideoElement): string | null {
  try {
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return null;
    }
    const scaled = drawScaledToCanvas(
      video,
      video.videoWidth,
      video.videoHeight,
      THUMBNAIL_MAX_DIMENSION,
      false
    );
    if (!scaled) return null;
    return canvasToCompactThumbnailDataUrl(scaled);
  } catch {
    return null;
  }
}

async function generateImageFileThumbnail(file: File, signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted) return null;

  // Try createImageBitmap first (handles EXIF orientation cleanly and avoids DOM layout)
  if (typeof createImageBitmap === "function") {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      if (signal?.aborted) return null;
      const canvas = drawScaledToCanvas(
        bitmap,
        bitmap.width,
        bitmap.height,
        THUMBNAIL_MAX_DIMENSION,
        false
      );
      if (canvas) {
        const result = canvasToCompactThumbnailDataUrl(canvas);
        if (result) return result;
      }
    } catch {
      // Fallback to <img> element (e.g. SVGs or formats unsupported by createImageBitmap)
    } finally {
      try {
        bitmap?.close();
      } catch {}
    }
  }

  if (signal?.aborted || typeof URL === "undefined") return null;
  const objUrl = URL.createObjectURL(file);
  try {
    return await new Promise<string | null>((resolve) => {
      const img = new Image();
      let settled = false;
      const finish = (val: string | null) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve(val);
      };
      const onAbort = () => finish(null);
      signal?.addEventListener("abort", onAbort, { once: true });

      img.onload = () => {
        if (signal?.aborted) {
          finish(null);
          return;
        }
        finish(captureThumbnailFromImageElement(img));
      };
      img.onerror = () => finish(null);
      img.src = objUrl;
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

interface PdfViewport {
  width: number;
  height: number;
}

interface PdfPageHandle {
  getViewport: (opts: { scale: number }) => PdfViewport;
  render: (opts: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => {
    promise: Promise<void>;
  };
  cleanup?: () => void;
}

interface PdfDocumentHandle {
  getPage: (pageNum: number) => Promise<PdfPageHandle>;
  destroy?: () => void;
}

interface PdfLoadingTaskHandle {
  promise: Promise<PdfDocumentHandle>;
  destroy?: () => void;
}

async function generatePdfFileThumbnail(file: File, signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted || typeof URL === "undefined") return null;

  const objUrl = URL.createObjectURL(file);
  let loadingTask: PdfLoadingTaskHandle | null = null;
  let doc: PdfDocumentHandle | null = null;
  let page: PdfPageHandle | null = null;

  try {
    const pdfjs = await ensurePdfJsLoaded();
    if (signal?.aborted) return null;

    loadingTask = pdfjs.getDocument({
      url: objUrl,
      disableAutoFetch: true,
      disableStream: true,
      isEvalSupported: false,
    }) as PdfLoadingTaskHandle;

    const onAbort = () => {
      try {
        loadingTask?.destroy?.();
      } catch {}
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      doc = await loadingTask.promise;
      if (signal?.aborted || !doc) return null;

      page = await doc.getPage(1);
      if (signal?.aborted || !page) return null;

      const baseVp = page.getViewport({ scale: 1 });
      const baseMax = Math.max(baseVp.width || 1, baseVp.height || 1);
      const scale = Math.min(1.5, THUMBNAIL_MAX_DIMENSION / baseMax);
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) return null;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport }).promise;
      if (signal?.aborted) return null;

      return canvasToCompactThumbnailDataUrl(canvas);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  } catch {
    return null;
  } finally {
    try {
      page?.cleanup?.();
    } catch {}
    try {
      doc?.destroy?.();
    } catch {}
    try {
      loadingTask?.destroy?.();
    } catch {}
    URL.revokeObjectURL(objUrl);
  }
}

async function generateVideoFileThumbnail(file: File, signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted || typeof URL === "undefined" || typeof document === "undefined") {
    return null;
  }

  const objUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";

  try {
    return await new Promise<string | null>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let hasSeeked = false;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        signal?.removeEventListener("abort", onAbort);
        video.onloadedmetadata = null;
        video.onloadeddata = null;
        video.onseeked = null;
        video.onerror = null;
        try {
          video.pause();
          video.removeAttribute("src");
          video.load();
        } catch {}
      };

      const finish = (val: string | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const onAbort = () => finish(null);
      signal?.addEventListener("abort", onAbort, { once: true });

      timer = setTimeout(() => {
        finish(captureThumbnailFromVideoElement(video));
      }, 4500);

      const captureAndFinish = () => {
        if (settled || signal?.aborted) {
          finish(null);
          return;
        }
        const dataUrl = captureThumbnailFromVideoElement(video);
        finish(dataUrl);
      };

      video.onloadedmetadata = () => {
        if (settled || signal?.aborted) return;
        const dur = video.duration;
        if (Number.isFinite(dur) && dur > 0.25) {
          const seekTarget = Math.min(1.5, Math.max(0.15, dur * 0.1));
          try {
            hasSeeked = true;
            video.currentTime = seekTarget;
            return;
          } catch {
            hasSeeked = false;
          }
        }
      };

      video.onseeked = () => {
        captureAndFinish();
      };

      video.onloadeddata = () => {
        if (!hasSeeked) {
          captureAndFinish();
        }
      };

      video.onerror = () => finish(null);
      video.src = objUrl;
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * Generates a small (<=180px WebP/JPEG) base64 thumbnail directly from a local File
 * during upload — zero server or R2 read operations needed.
 */
export async function generateUploadThumbnail(
  file: File,
  signal?: AbortSignal
): Promise<string | null> {
  if (typeof window === "undefined" || signal?.aborted) return null;
  const mediaKind = getThumbnailMediaKind(file.name, file.type);
  if (!mediaKind) return null;

  return runWithThumbnailSlot(async () => {
    if (signal?.aborted) return null;
    if (mediaKind === "image") return generateImageFileThumbnail(file, signal);
    if (mediaKind === "pdf") return generatePdfFileThumbnail(file, signal);
    return generateVideoFileThumbnail(file, signal);
  }, signal);
}
