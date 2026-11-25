"use client";

declare global {
  interface Window {
    pdfjsLib?: any;
  }
}

let pdfJsLoadPromise: Promise<any> | null = null;

// Bounded in-memory cache of rendered page-1 data URLs keyed by source URL
const MAX_THUMB_CACHE = 120;
const thumbCache = new Map<string, string>();
const inFlightThumbs = new Map<string, Promise<string | null>>();

// Concurrency limiter so many PDF cards don't stampede main thread / backend at once
const MAX_CONCURRENT_THUMB_JOBS = 2;
let activeThumbJobs = 0;
const thumbQueue: Array<() => void> = [];

function runWithThumbSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeThumbJobs++;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeThumbJobs--;
          const next = thumbQueue.shift();
          if (next) next();
        });
    };

    if (activeThumbJobs < MAX_CONCURRENT_THUMB_JOBS) {
      start();
    } else {
      thumbQueue.push(start);
    }
  });
}

function setThumbCache(key: string, value: string) {
  if (thumbCache.has(key)) {
    thumbCache.delete(key);
  } else if (thumbCache.size >= MAX_THUMB_CACHE) {
    const oldestKey = thumbCache.keys().next().value;
    if (oldestKey !== undefined) {
      thumbCache.delete(oldestKey);
    }
  }
  thumbCache.set(key, value);
}

/**
 * Returns true if the file is a PDF by MIME type or extension.
 */
export function isPdfFile(name: string, mime?: string): boolean {
  return mime === "application/pdf" || name.toLowerCase().endsWith(".pdf");
}

/**
 * Single-flight loader for local /pdfjs/pdf.min.js and worker setup.
 */
export function ensurePdfJsLoaded(): Promise<any> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("PDF.js requires a browser environment"));
  }
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.js";
    return Promise.resolve(window.pdfjsLib);
  }
  if (pdfJsLoadPromise) {
    return pdfJsLoadPromise;
  }

  pdfJsLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-pdfjs="true"]');
    const onReady = () => {
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.js";
        resolve(window.pdfjsLib);
      } else {
        pdfJsLoadPromise = null;
        reject(new Error("pdfjsLib not found on window"));
      }
    };
    const onFail = () => {
      pdfJsLoadPromise = null;
      existing?.remove();
      script?.remove();
      reject(new Error("Failed to load /pdfjs/pdf.min.js"));
    };

    let script: HTMLScriptElement | null = null;
    if (existing) {
      existing.addEventListener("load", onReady, { once: true });
      existing.addEventListener("error", onFail, { once: true });
      return;
    }

    script = document.createElement("script");
    script.src = "/pdfjs/pdf.min.js";
    script.setAttribute("data-pdfjs", "true");
    script.async = true;
    script.onload = onReady;
    script.onerror = onFail;
    document.head.appendChild(script);
  });

  return pdfJsLoadPromise;
}

export function getCachedPdfThumbnail(src: string): string | undefined {
  return thumbCache.get(src);
}

export function clearPdfThumbCache(): void {
  thumbCache.clear();
}

/**
 * Renders the first page of a PDF URL to a cached data URL for card/row thumbnails.
 */
export function getPdfFirstPageThumbnail(
  src: string,
  targetWidth = 380,
  cacheKey: string = src,
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) {
    return Promise.resolve(null);
  }
  const cached = thumbCache.get(cacheKey);
  if (cached) {
    return Promise.resolve(cached);
  }

  const pending = inFlightThumbs.get(cacheKey);
  if (pending && !signal) {
    return pending;
  }

  let jobPromise: Promise<string | null> | null = null;
  jobPromise = runWithThumbSlot(async (): Promise<string | null> => {
    if (signal?.aborted) return null;
    let doc: any = null;
    let page: any = null;
    let loadingTask: any = null;
    const canvas = document.createElement("canvas");

    const onAbort = () => {
      try {
        loadingTask?.destroy?.();
      } catch {}
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const pdfjs = await ensurePdfJsLoaded();
      if (signal?.aborted) return null;
      loadingTask = pdfjs.getDocument({
        url: src,
        withCredentials: true,
        disableAutoFetch: true,
        isEvalSupported: false,
      });

      doc = await loadingTask.promise;
      if (signal?.aborted) return null;
      page = await doc.getPage(1);
      if (signal?.aborted) return null;

      const baseViewport = page.getViewport({ scale: 1 });
      if (!baseViewport.width || !baseViewport.height) {
        return null;
      }

      const scale = Math.min(2, Math.max(0.25, targetWidth / baseViewport.width));
      const viewport = page.getViewport({ scale });

      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));

      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) return null;

      // Paint crisp white paper base so transparent PDFs stay legible
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        viewport,
      }).promise;

      if (signal?.aborted) return null;

      let dataUrl = canvas.toDataURL("image/webp", 0.85);
      if (!dataUrl || !dataUrl.startsWith("data:image/")) {
        dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      }
      if (dataUrl && !signal?.aborted) {
        setThumbCache(cacheKey, dataUrl);
      }
      return dataUrl || null;
    } catch {
      return null;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      try {
        page?.cleanup?.();
      } catch {}
      try {
        await doc?.destroy?.();
      } catch {}
      try {
        loadingTask?.destroy?.();
      } catch {}
      canvas.width = 0;
      canvas.height = 0;
      if (jobPromise && inFlightThumbs.get(cacheKey) === jobPromise) {
        inFlightThumbs.delete(cacheKey);
      }
    }
  });

  if (!pending && !signal) {
    inFlightThumbs.set(cacheKey, jobPromise);
  }
  return jobPromise;
}
