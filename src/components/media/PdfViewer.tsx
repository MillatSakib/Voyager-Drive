"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  FileText,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
  RotateCw,
  ExternalLink,
  Download,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  AlertCircle,
  Eye,
  ArrowLeftRight,
} from "lucide-react";
import { downloadFile } from "@/lib/utils";
import { ensurePdfJsLoaded } from "@/lib/pdfjs";
import { useProtectedStreamUrl } from "@/lib/useProtectedStreamUrl";
import { captureThumbnailFromCanvas } from "@/lib/thumbnailClient";

interface PdfViewerProps {
  src: string;
  filename: string;
  fileSize?: number;
  downloadUrl?: string;
  allowDownload?: boolean;
  streamTicketUrl?: string;
  fitParent?: boolean;
  onThumbnailCaptured?: (dataUrl: string) => void;
}

interface PageSize {
  width: number;
  height: number;
}

interface PdfPageCanvasProps {
  pdfDoc: any;
  pageNumber: number;
  zoom: number;
  rotation: number;
  defaultSize: PageSize;
  scrollRoot: HTMLElement | null;
  registerPageRef: (pageNum: number, el: HTMLDivElement | null) => void;
  onFirstPageRendered?: (canvas: HTMLCanvasElement) => void;
}

// Logical CSS multiplier so 100% displays standard PDF points cleanly (~793px for A4)
const PDF_CSS_SCALE = 96 / 72;

/**
 * Individual lazily-rendered PDF page inside the continuous Google Drive-style vertical scroll stream.
 */
const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  zoom,
  rotation,
  defaultSize,
  scrollRoot,
  registerPageRef,
  onFirstPageRendered,
}) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderPromiseRef = useRef<Promise<void> | null>(null);
  const cancelCurrentRenderRef = useRef<(() => void) | null>(null);
  const firstPageReportedRef = useRef(false);
  const onFirstPageRenderedRef = useRef(onFirstPageRendered);
  useEffect(() => {
    onFirstPageRenderedRef.current = onFirstPageRendered;
  });
  useEffect(() => {
    firstPageReportedRef.current = false;
  }, [pdfDoc]);

  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 2);
  const [pageSize, setPageSize] = useState<PageSize>(defaultSize);
  const [rendered, setRendered] = useState(false);

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      wrapperRef.current = el;
      registerPageRef(pageNumber, el);
    },
    [pageNumber, registerPageRef]
  );

  useEffect(() => {
    setPageSize(defaultSize);
  }, [defaultSize]);

  // Observe proximity to scroll viewport so Page 1 renders immediately and long PDFs stay smooth
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setIsNearViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsNearViewport(entry.isIntersecting);
        }
      },
      {
        root: scrollRoot,
        rootMargin: "900px 0px",
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  // Compute CSS display box dimensions synchronously from base page dimensions, zoom & rotation
  const isRotatedSideways = rotation === 90 || rotation === 270;
  const baseW = isRotatedSideways ? pageSize.height : pageSize.width;
  const baseH = isRotatedSideways ? pageSize.width : pageSize.height;
  const cssScale = (zoom / 100) * PDF_CSS_SCALE;
  const displayWidth = Math.max(120, Math.round(baseW * cssScale));
  const displayHeight = Math.max(120, Math.round(baseH * cssScale));

  useEffect(() => {
    if (!isNearViewport) {
      setRendered(false);
    }
  }, [isNearViewport]);

  useEffect(() => {
    if (!pdfDoc || !isNearViewport) return;

    let cancelled = false;
    let activeTask: any = null;
    let loadedPageObj: any = null;

    cancelCurrentRenderRef.current = () => {
      cancelled = true;
      try {
        activeTask?.cancel?.();
      } catch {}
    };

    const runRender = async () => {
      // Wait for any previous render task on this canvas to finish cancelling before starting a new one
      if (renderPromiseRef.current) {
        await renderPromiseRef.current.catch(() => {});
      }
      if (cancelled) return;

      try {
        const pageObj = await pdfDoc.getPage(pageNumber);
        if (cancelled) {
          pageObj?.cleanup?.();
          return;
        }
        loadedPageObj = pageObj;

        // Capture accurate unrotated size if this page differs from page 1 (e.g. landscape vs portrait)
        const rawViewport = pageObj.getViewport({ scale: 1, rotation: 0 });
        setPageSize((prev) =>
          Math.abs(prev.width - rawViewport.width) > 1 || Math.abs(prev.height - rawViewport.height) > 1
            ? { width: rawViewport.width, height: rawViewport.height }
            : prev
        );

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) return;

        const pixelRatio = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2.5) : 1;
        const renderScale = (zoom / 100) * PDF_CSS_SCALE * pixelRatio;
        const viewport = pageObj.getViewport({ scale: renderScale, rotation });

        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        canvas.style.width = `${Math.round(viewport.width / pixelRatio)}px`;
        canvas.style.height = `${Math.round(viewport.height / pixelRatio)}px`;

        // Paint crisp white page surface prior to rendering
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        activeTask = pageObj.render({
          canvasContext: ctx,
          viewport,
        });
        await activeTask.promise;

        if (!cancelled) {
          setRendered(true);
          if (pageNumber === 1 && !firstPageReportedRef.current && canvasRef.current) {
            firstPageReportedRef.current = true;
            onFirstPageRenderedRef.current?.(canvasRef.current);
          }
        }
      } catch (err: any) {
        if (err?.name !== "RenderingCancelledException" && !cancelled) {
          console.error(`Error rendering PDF page ${pageNumber}:`, err);
        }
      }
    };

    const p = runRender();
    renderPromiseRef.current = p;

    return () => {
      cancelCurrentRenderRef.current?.();
      try {
        loadedPageObj?.cleanup?.();
      } catch {}
    };
  }, [pdfDoc, pageNumber, zoom, rotation, isNearViewport]);

  return (
    <div
      ref={setRefs}
      data-page-number={pageNumber}
      style={{ width: `${displayWidth}px`, height: `${displayHeight}px` }}
      className="relative shrink-0 bg-white shadow-[0_8px_30px_rgba(0,0,0,0.45)] rounded-[2px] overflow-hidden ring-1 ring-black/15"
    >
      {isNearViewport ? (
        <canvas ref={canvasRef} className="block bg-white" />
      ) : null}

      {(!rendered || !isNearViewport) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-white text-slate-400 pointer-events-none">
          <span className="text-xs font-mono font-medium text-slate-400">Page {pageNumber}</span>
        </div>
      )}
    </div>
  );
};

export const PdfViewer: React.FC<PdfViewerProps> = ({
  src,
  filename,
  fileSize,
  downloadUrl,
  allowDownload,
  streamTicketUrl,
  fitParent = false,
  onThumbnailCaptured,
}) => {
  const canDownload = allowDownload ?? Boolean(downloadUrl);
  const safeDownloadUrl = canDownload ? downloadUrl : undefined;
  const { resolvedSrc, error: ticketError } = useProtectedStreamUrl({
    src,
    allowDownload: canDownload,
    streamTicketUrl,
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const programmaticScrollUntilRef = useRef<number>(0);
  const autoFittedForSrcRef = useRef<string | null>(null);
  const hasManualZoomRef = useRef<boolean>(false);

  const [scrollRootEl, setScrollRootEl] = useState<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [numPages, setNumPages] = useState<number>(1);
  const [defaultPageSize, setDefaultPageSize] = useState<PageSize>({ width: 612, height: 792 });
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [useIframeFallback, setUseIframeFallback] = useState(false);

  const setScrollRef = useCallback((el: HTMLDivElement | null) => {
    scrollContainerRef.current = el;
    setScrollRootEl(el);
  }, []);

  const registerPageRef = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) {
      pageRefs.current.set(pageNum, el);
    } else {
      pageRefs.current.delete(pageNum);
    }
  }, []);

  // Sync fullscreen state when native browser fullscreen changes
  useEffect(() => {
    const handleFullscreenChange = () => {
      const fsEl = document.fullscreenElement || (document as any).webkitFullscreenElement;
      if (containerRef.current) {
        setIsFullscreen(fsEl === containerRef.current);
      } else {
        setIsFullscreen(Boolean(fsEl));
      }
    };
    const handleFullscreenError = () => {
      setIsFullscreen(true);
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    document.addEventListener("fullscreenerror", handleFullscreenError);
    document.addEventListener("webkitfullscreenerror", handleFullscreenError);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
      document.removeEventListener("fullscreenerror", handleFullscreenError);
      document.removeEventListener("webkitfullscreenerror", handleFullscreenError);
    };
  }, []);

  // Keep page input synced when currentPage updates from scrolling
  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  // Load PDF document and compute Page 1 dimensions immediately
  useEffect(() => {
    let active = true;
    let loadedDoc: any = null;
    let activeLoadingTask: any = null;

    setIsLoading(true);
    setLoadError(null);
    setPdfDoc(null);
    setCurrentPage(1);
    setPageInput("1");
    setRotation(0);
    setUseIframeFallback(false);
    autoFittedForSrcRef.current = null;
    hasManualZoomRef.current = false;
    pageRefs.current.clear();

    if (ticketError) {
      setLoadError(ticketError);
      setIsLoading(false);
      return;
    }

    if (!resolvedSrc) {
      return;
    }

    ensurePdfJsLoaded()
      .then((pdfjs) => {
        if (!active) return null;
        const loadingTask = pdfjs.getDocument({
          url: resolvedSrc,
          withCredentials: true,
          isEvalSupported: false,
          rangeChunkSize: 524288,
        });
        activeLoadingTask = loadingTask;
        return loadingTask.promise;
      })
      .then(async (doc) => {
        if (!active || !doc) {
          doc?.destroy?.();
          return;
        }
        loadedDoc = doc;

        // Read page 1 dimensions immediately so page 1 & page stack proportions are exact from frame 1
        try {
          const page1 = await doc.getPage(1);
          if (!active) return;
          const vp = page1.getViewport({ scale: 1 });
          const size = { width: vp.width || 612, height: vp.height || 792 };
          setDefaultPageSize(size);

          // Fit width nicely if container is narrower than standard page width (e.g. mobile/tablet)
          const scrollEl = scrollContainerRef.current;
          if (scrollEl && autoFittedForSrcRef.current !== src) {
            const horizPad = scrollEl.clientWidth < 640 ? 24 : 48;
            const availWidth = scrollEl.clientWidth - horizPad;
            const naturalWidth = size.width * PDF_CSS_SCALE;
            if (availWidth > 120 && naturalWidth > availWidth) {
              const fitPct = Math.max(25, Math.min(100, Math.floor((availWidth / naturalWidth) * 100)));
              setZoom(fitPct);
            } else {
              setZoom(100);
            }
            autoFittedForSrcRef.current = src;
          }
        } catch {}

        if (!active) return;
        setNumPages(doc.numPages || 1);
        setPdfDoc(doc);
        setIsLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        console.warn("PDF.js loading issue, fallback available:", err);
        setLoadError(err?.message || "Failed to load document");
        setIsLoading(false);
      });

    return () => {
      active = false;
      try {
        activeLoadingTask?.destroy?.();
      } catch {}
      try {
        loadedDoc?.destroy?.();
      } catch {}
    };
  }, [src, resolvedSrc, ticketError]);

  // Smoothly scroll to a specific page (like Google Drive page jump / Prev / Next)
  const scrollToPage = useCallback(
    (target: number) => {
      const clamped = Math.max(1, Math.min(target, numPages));
      setCurrentPage(clamped);
      const pageEl = pageRefs.current.get(clamped);
      if (pageEl) {
        programmaticScrollUntilRef.current = Date.now() + 450;
        pageEl.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    [numPages]
  );

  // Track active page accurately during continuous scrolling
  useEffect(() => {
    const scrollEl = scrollContainerRef.current;
    if (!scrollEl || !pdfDoc || useIframeFallback) return;

    let rafId = 0;

    const updateVisiblePage = () => {
      if (Date.now() < programmaticScrollUntilRef.current) return;

      const { scrollTop, clientHeight, scrollHeight } = scrollEl;

      if (scrollTop + clientHeight >= scrollHeight - 24 && numPages > 1) {
        setCurrentPage(numPages);
        return;
      }

      const containerRect = scrollEl.getBoundingClientRect();
      const focalY = containerRect.top + containerRect.height * 0.35;

      let bestPage = 1;
      let bestDist = Infinity;

      pageRefs.current.forEach((el, pNum) => {
        const rect = el.getBoundingClientRect();
        if (rect.top <= focalY && rect.bottom >= focalY) {
          bestPage = pNum;
          bestDist = 0;
        } else if (bestDist > 0) {
          const dist = Math.min(Math.abs(rect.top - focalY), Math.abs(rect.bottom - focalY));
          if (dist < bestDist) {
            bestDist = dist;
            bestPage = pNum;
          }
        }
      });

      setCurrentPage((prev) => (prev !== bestPage ? bestPage : prev));
    };

    const handleScroll = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(updateVisiblePage);
    };

    scrollEl.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      scrollEl.removeEventListener("scroll", handleScroll);
    };
  }, [pdfDoc, numPages, useIframeFallback, zoom, rotation]);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;

    const fsEl = document.fullscreenElement || (document as any).webkitFullscreenElement;
    if (!fsEl && !isFullscreen) {
      const canUseNative =
        typeof document.fullscreenEnabled === "boolean" ? document.fullscreenEnabled : true;
      if (canUseNative && el.requestFullscreen) {
        try {
          el.requestFullscreen().catch(() => setIsFullscreen(true));
        } catch {
          setIsFullscreen(true);
        }
      } else if ((el as any).webkitRequestFullscreen) {
        try {
          const maybePromise = (el as any).webkitRequestFullscreen();
          if (maybePromise && typeof maybePromise.catch === "function") {
            maybePromise.catch(() => setIsFullscreen(true));
          }
        } catch {
          setIsFullscreen(true);
        }
      } else {
        setIsFullscreen(true);
      }
    } else {
      if (fsEl && document.exitFullscreen) {
        try {
          document.exitFullscreen().catch(() => setIsFullscreen(false));
        } catch {
          setIsFullscreen(false);
        }
      } else if (fsEl && (document as any).webkitExitFullscreen) {
        try {
          (document as any).webkitExitFullscreen();
        } catch {
          setIsFullscreen(false);
        }
      } else {
        setIsFullscreen(false);
      }
    }
  }, [isFullscreen]);

  // Keep PDF width fitted across screen resizes, orientation changes, and fullscreen transitions unless user manually zoomed
  useEffect(() => {
    const scrollEl = scrollRootEl;
    if (!scrollEl || !pdfDoc || useIframeFallback || typeof ResizeObserver === "undefined") return;

    const updateResponsiveFit = () => {
      if (hasManualZoomRef.current) return;
      const isSideways = rotation === 90 || rotation === 270;
      const pageW = isSideways ? defaultPageSize.height : defaultPageSize.width;
      const horizPad = scrollEl.clientWidth < 640 ? 24 : 48;
      const availWidth = scrollEl.clientWidth - horizPad;
      const naturalWidth = pageW * PDF_CSS_SCALE;
      if (availWidth > 120 && naturalWidth > 0) {
        const nextZoom =
          naturalWidth > availWidth
            ? Math.max(25, Math.min(100, Math.floor((availWidth / naturalWidth) * 100)))
            : 100;
        setZoom((prev) => (prev !== nextZoom ? nextZoom : prev));
      }
    };

    const observer = new ResizeObserver(updateResponsiveFit);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollRootEl, pdfDoc, useIframeFallback, defaultPageSize, rotation]);

  const handleZoomIn = () => {
    hasManualZoomRef.current = true;
    setZoom((prev) => Math.min(prev + 25, 300));
  };
  const handleZoomOut = () => {
    hasManualZoomRef.current = true;
    setZoom((prev) => Math.max(prev - 25, 25));
  };
  const handleFitWidth = () => {
    hasManualZoomRef.current = false;
    const scrollEl = scrollContainerRef.current;
    if (!scrollEl) return;
    const isSideways = rotation === 90 || rotation === 270;
    const pageW = isSideways ? defaultPageSize.height : defaultPageSize.width;
    const horizPad = scrollEl.clientWidth < 640 ? 24 : 48;
    const availWidth = scrollEl.clientWidth - horizPad;
    const naturalWidth = pageW * PDF_CSS_SCALE;
    if (availWidth > 120 && naturalWidth > 0) {
      const fitPct = Math.max(25, Math.min(250, Math.floor((availWidth / naturalWidth) * 100)));
      setZoom(fitPct);
    }
  };
  const handleRotate = () => setRotation((prev) => (prev + 90) % 360);
  const handlePrevPage = () => scrollToPage(currentPage - 1);
  const handleNextPage = () => scrollToPage(currentPage + 1);

  const commitPageInput = () => {
    const parsed = parseInt(pageInput, 10);
    if (!Number.isNaN(parsed)) {
      scrollToPage(parsed);
    } else {
      setPageInput(String(currentPage));
    }
  };

  // Capture-phase keyboard shortcuts so fullscreen Escape doesn't accidentally close FilePreviewModal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

      if (e.key === "Escape" && isFullscreen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleFullscreen();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === "-") {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        handleRotate();
      } else if (e.key === "PageUp") {
        e.preventDefault();
        scrollToPage(currentPage - 1);
      } else if (e.key === "PageDown") {
        e.preventDefault();
        scrollToPage(currentPage + 1);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isFullscreen, toggleFullscreen, scrollToPage, currentPage]);

  const pageNumbers = Array.from({ length: numPages }, (_, i) => i + 1);

  return (
    <div
      ref={containerRef}
      onContextMenu={(e) => {
        if (!downloadUrl) e.preventDefault();
      }}
      className={`flex flex-col bg-[#222326] select-none transition-colors duration-200 overflow-hidden ${
        isFullscreen
          ? "fixed inset-0 z-[99999] w-screen h-[100dvh] rounded-none border-0"
          : fitParent
          ? "relative w-full h-full flex-1 min-h-0 rounded-none border-0"
          : "relative w-full h-[70dvh] md:h-[76dvh] min-h-[320px] rounded-2xl border border-black/10 dark:border-white/10 shadow-2xl"
      }`}
    >
      {/* Google Drive-style PDF Controls Header Bar */}
      <div className="shrink-0 min-h-12 bg-[#191a1d] border-b border-black/30 dark:border-white/10 px-2.5 sm:px-4 py-1.5 sm:py-0 flex flex-wrap sm:flex-nowrap items-center justify-between gap-1.5 sm:gap-2 text-slate-200 z-10 shadow-sm">
        {/* Left: File Title & Page Navigation */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <div className="p-1.5 rounded-lg bg-red-500/15 text-red-400 border border-red-500/25 shrink-0">
            <FileText className="w-4 h-4" />
          </div>
          <span
            className="text-xs sm:text-sm font-medium text-slate-200 truncate min-w-0 max-w-[120px] sm:max-w-[200px] md:max-w-sm"
            title={filename}
          >
            {filename}
          </span>

          <div className="h-4 w-px bg-white/10 hidden md:block shrink-0" />

          {/* Interactive Page Counter / Scroller */}
          {!useIframeFallback && (
            <div className="shrink-0 flex items-center gap-0.5 sm:gap-1 bg-black/40 rounded-xl p-0.5 border border-white/5">
              <button
                onClick={handlePrevPage}
                disabled={currentPage <= 1}
                className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer"
                title="Previous Page (PageUp)"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <div className="flex items-center gap-1 px-1 text-[11px] font-mono text-slate-300 whitespace-nowrap">
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Current page"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ""))}
                  onBlur={commitPageInput}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitPageInput();
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  className="w-8 bg-white/10 hover:bg-white/15 focus:bg-white/20 text-center text-white rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-red-500 select-text"
                />
                <span className="text-slate-400">/ {numPages}</span>
              </div>
              <button
                onClick={handleNextPage}
                disabled={currentPage >= numPages}
                className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer"
                title="Next Page (PageDown)"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Right: Zoom, Fit Width, Rotate, Download, Fullscreen */}
        <div className="flex items-center gap-1 sm:gap-1.5 flex-wrap sm:flex-nowrap justify-end shrink-0 ml-auto">
          {!useIframeFallback && (
            <div className="flex items-center bg-black/40 rounded-xl p-0.5 border border-white/5">
              <button
                onClick={handleZoomOut}
                disabled={zoom <= 25}
                className="p-1 sm:p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer"
                title="Zoom Out (-)"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono font-medium px-1.5 sm:px-2 text-slate-300 min-w-[38px] sm:min-w-[44px] text-center">
                {zoom}%
              </span>
              <button
                onClick={handleZoomIn}
                disabled={zoom >= 300}
                className="p-1 sm:p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer"
                title="Zoom In (+)"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleFitWidth}
                className="px-1.5 sm:px-2 py-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer inline-flex items-center gap-1"
                title="Fit to Width"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span className="text-[10px] font-medium hidden md:inline">Fit</span>
              </button>
            </div>
          )}

          {!useIframeFallback && (
            <button
              onClick={handleRotate}
              className="p-1.5 sm:p-2 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer border border-transparent hover:border-white/10"
              title="Rotate Clockwise (R)"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          )}

          {safeDownloadUrl && (
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 sm:p-2 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer border border-transparent hover:border-white/10"
              title="Open in New Tab"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}

          {safeDownloadUrl && (
            <button
              onClick={() => downloadFile(safeDownloadUrl, filename, fileSize)}
              className="p-1.5 sm:p-2 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer border border-transparent hover:border-white/10"
              title="Download PDF"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          )}

          <div className="h-4 w-px bg-white/10 mx-0.5" />

          <button
            onClick={toggleFullscreen}
            className={`p-1.5 sm:p-2 rounded-xl font-medium transition-all duration-200 cursor-pointer flex items-center gap-1.5 ${
              isFullscreen
                ? "bg-red-500/20 text-red-400 border border-red-500/30 hover:bg-red-500/30"
                : "bg-white/10 hover:bg-white/20 text-white border border-white/10 hover:border-white/20 shadow-sm"
            }`}
            title={isFullscreen ? "Exit Fullscreen (Esc or F)" : "Enter Fullscreen (F)"}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5" />
                <span className="text-xs hidden sm:inline">Exit Fullscreen</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                <span className="text-xs hidden sm:inline">Full Screen</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Continuous Google Drive-style Vertical Scroll Document Surface */}
      <div
        ref={setScrollRef}
        tabIndex={0}
        onContextMenu={(e) => {
          if (!canDownload) e.preventDefault();
        }}
        className="relative flex-1 min-h-0 w-full bg-[#2b2d31] overflow-auto focus:outline-none"
      >
        {isLoading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#26282b] text-slate-400 z-10 pointer-events-none">
            <RefreshCw className="w-8 h-8 text-red-500 animate-spin" />
            <p className="text-xs font-medium tracking-wide">Loading document...</p>
          </div>
        )}

        {loadError && !useIframeFallback ? (
          <div className="w-full h-full flex items-center justify-center p-4">
            <div className="flex flex-col items-center justify-center gap-3 p-6 text-center max-w-md bg-[#222428] rounded-2xl border border-white/10 shadow-lg text-slate-300">
              <AlertCircle className="w-10 h-10 text-amber-500" />
              <h4 className="text-sm font-semibold text-white">Preview unavailable in canvas mode</h4>
              <p className="text-xs text-slate-400">
                {safeDownloadUrl
                  ? "The PDF could not be rendered inline. You can open it in a new tab, download it, or use the native browser viewer."
                  : "The PDF could not be rendered inline. Downloading and external opening are restricted for this file."}
              </p>
              {safeDownloadUrl && (
                <div className="flex items-center gap-2 mt-2">
                  <button
                    onClick={() => setUseIframeFallback(true)}
                    className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Try Browser Viewer
                  </button>
                  <a
                    href={src}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-medium flex items-center gap-1.5 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Tab
                  </a>
                  <button
                    onClick={() => downloadFile(safeDownloadUrl, filename, fileSize)}
                    className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : useIframeFallback && safeDownloadUrl ? (
          <iframe
            src={src}
            title={filename}
            className="w-full h-full border-0 bg-white"
            allow="fullscreen"
          />
        ) : pdfDoc ? (
          <div className="min-w-full w-fit flex flex-col items-center gap-4 sm:gap-5 py-4 sm:py-6 px-3 sm:px-8">
            {pageNumbers.map((pageNum) => (
              <PdfPageCanvas
                key={pageNum}
                pdfDoc={pdfDoc}
                pageNumber={pageNum}
                zoom={zoom}
                rotation={rotation}
                defaultSize={defaultPageSize}
                scrollRoot={scrollRootEl}
                registerPageRef={registerPageRef}
                onFirstPageRendered={
                  pageNum === 1 && onThumbnailCaptured
                    ? (canvas) => {
                        const dataUrl = captureThumbnailFromCanvas(canvas, true);
                        if (dataUrl) {
                          onThumbnailCaptured(dataUrl);
                        }
                      }
                    : undefined
                }
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
};
