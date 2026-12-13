"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import { useProtectedStreamUrl } from "@/lib/useProtectedStreamUrl";
import { downloadFile } from "@/lib/utils";
import { captureThumbnailFromImageElement } from "@/lib/thumbnailClient";
import {
  ZoomIn,
  ZoomOut,
  RotateCw,
  RotateCcw,
  Maximize2,
  Minimize2,
  FlipHorizontal,
  FlipVertical,
  RotateCcw as ResetIcon,
  Move,
  Loader2,
  AlertCircle,
  Download,
  RefreshCw,
  Grid,
} from "lucide-react";

interface ImageViewerProps {
  src: string;
  filename: string;
  fileSize?: number;
  downloadUrl?: string;
  allowDownload?: boolean;
  streamTicketUrl?: string;
  fitParent?: boolean;
  posterThumbnail?: string;
  onThumbnailCaptured?: (dataUrl: string) => void;
}

function sanitizeSvgToBlobUrl(rawText: string): string | null {
  if (!rawText.includes("<svg")) return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawText, "image/svg+xml");
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) {
      return null;
    }

    if (!root.getAttribute("xmlns")) {
      root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    }

    const blockedTags = new Set([
      "script",
      "foreignobject",
      "iframe",
      "object",
      "embed",
      "link",
      "meta",
      "base",
    ]);

    const walk = (el: Element) => {
      for (const child of Array.from(el.children)) {
        if (blockedTags.has(child.tagName.toLowerCase())) {
          child.remove();
        } else {
          walk(child);
        }
      }

      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim();
        if (name.startsWith("on")) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (
          name === "href" ||
          name === "xlink:href" ||
          name === "src" ||
          name === "action" ||
          name === "formaction"
        ) {
          const compact = val.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
          if (
            compact.startsWith("javascript:") ||
            compact.startsWith("vbscript:") ||
            (compact.startsWith("data:") && !compact.startsWith("data:image/"))
          ) {
            el.removeAttribute(attr.name);
            continue;
          }
        }
        if (name === "style" && /(javascript:|expression\s*\(|@import)/i.test(val)) {
          el.removeAttribute(attr.name);
        }
      }
    };

    walk(root);
    const serialized = new XMLSerializer().serializeToString(root);
    const blob = new Blob([serialized], { type: "image/svg+xml" });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export const ImageViewer: React.FC<ImageViewerProps> = ({
  src,
  filename,
  fileSize,
  downloadUrl,
  allowDownload,
  streamTicketUrl,
  fitParent = false,
  posterThumbnail,
  onThumbnailCaptured,
}) => {
  const canDownload = allowDownload ?? Boolean(downloadUrl);
  const [retryKey, setRetryKey] = useState(0);
  const { resolvedSrc, isResolving, error: ticketError } = useProtectedStreamUrl({
    src,
    allowDownload: canDownload,
    streamTicketUrl,
    retryKey,
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [svgBlobUrl, setSvgBlobUrl] = useState<string | null>(null);
  const [bgMode, setBgMode] = useState<"dark" | "checker" | "light">("dark");
  const mountedRef = useRef(true);
  const svgFetchAbortRef = useRef<AbortController | null>(null);
  const activeSrcRef = useRef(src);
  const capturedThumbSrcRef = useRef<string | null>(null);
  const onThumbCapturedRef = useRef(onThumbnailCaptured);
  useEffect(() => {
    onThumbCapturedRef.current = onThumbnailCaptured;
  });

  const isSvg = filename.toLowerCase().endsWith(".svg") || filename.includes(".svg?");

  // Reset transforms on src change
  const handleReset = useCallback(() => {
    setZoom(1);
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
    setPan({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      svgFetchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    activeSrcRef.current = src;
    svgFetchAbortRef.current?.abort();
    svgFetchAbortRef.current = null;
    setIsLoading(true);
    setHasError(false);
    setSvgBlobUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    handleReset();
  }, [src, handleReset]);

  useEffect(() => {
    if (ticketError) {
      setIsLoading(false);
      setHasError(true);
    }
  }, [ticketError]);

  useEffect(() => {
    return () => {
      if (svgBlobUrl) URL.revokeObjectURL(svgBlobUrl);
    };
  }, [svgBlobUrl]);

  const handleZoom = (delta: number) => {
    setZoom((prev) => {
      const next = Math.max(0.25, Math.min(6, prev + delta));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  // Mouse wheel zoom
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    handleZoom(delta);
  };

  // Mouse pan handlers
  const handleMouseDown = (e: React.MouseEvent) => {
    if (zoom <= 1) return;
    setIsDragging(true);
    setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging || zoom <= 1) return;
    setPan({
      x: e.clientX - dragStart.x,
      y: e.clientY - dragStart.y,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      const fsEl = document.fullscreenElement || (document as any).webkitFullscreenElement;
      setIsFullscreen(Boolean(fsEl));
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    const fsEl = document.fullscreenElement || (document as any).webkitFullscreenElement;
    if (!fsEl && !isFullscreen) {
      if (containerRef.current.requestFullscreen) {
        containerRef.current.requestFullscreen().catch(() => setIsFullscreen(true));
      } else if ((containerRef.current as any).webkitRequestFullscreen) {
        (containerRef.current as any).webkitRequestFullscreen();
      } else {
        setIsFullscreen(true);
      }
    } else {
      if (fsEl && document.exitFullscreen) {
        document.exitFullscreen().catch(() => setIsFullscreen(false));
      } else if (fsEl && (document as any).webkitExitFullscreen) {
        (document as any).webkitExitFullscreen();
      } else {
        setIsFullscreen(false);
      }
    }
  }, [isFullscreen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isFullscreen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isFullscreen, toggleFullscreen]);

  // Image load error fallback handler
  const handleImageError = async () => {
    if (isSvg && !svgBlobUrl && resolvedSrc) {
      const targetSrc = src;
      svgFetchAbortRef.current?.abort();
      const abortController = new AbortController();
      svgFetchAbortRef.current = abortController;
      try {
        const res = await fetch(resolvedSrc, { signal: abortController.signal });
        if (res.ok) {
          const text = await res.text();
          if (
            !mountedRef.current ||
            abortController.signal.aborted ||
            activeSrcRef.current !== targetSrc
          ) {
            return;
          }
          const safeBlobUrl = sanitizeSvgToBlobUrl(text);
          if (safeBlobUrl) {
            if (
              !mountedRef.current ||
              abortController.signal.aborted ||
              activeSrcRef.current !== targetSrc
            ) {
              URL.revokeObjectURL(safeBlobUrl);
              return;
            }
            setSvgBlobUrl((prev) => {
              if (prev) URL.revokeObjectURL(prev);
              return safeBlobUrl;
            });
            setHasError(false);
            return;
          }
        }
      } catch (err: any) {
        if (err?.name === "AbortError" || abortController.signal.aborted) {
          return;
        }
      }
    }
    if (mountedRef.current) {
      setIsLoading(false);
      setHasError(true);
    }
  };

  // Background style based on bgMode
  const getBackgroundClass = () => {
    if (bgMode === "checker") {
      return "bg-[#141517] [background-image:linear-gradient(45deg,#232529_25%,transparent_25%),linear-gradient(-45deg,#232529_25%,transparent_25%),linear-gradient(45deg,transparent_75%,#232529_75%),linear-gradient(-45deg,transparent_75%,#232529_75%)] [background-size:20px_20px] [background-position:0_0,0_10px,10px_-10px,-10px_0px]";
    }
    if (bgMode === "light") {
      return "bg-slate-100";
    }
    return "bg-slate-950";
  };

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onContextMenu={(e) => e.preventDefault()}
      className={`flex items-center justify-center overflow-hidden select-none transition-colors duration-200 ${getBackgroundClass()} ${
        isFullscreen
          ? "fixed inset-0 z-[99999] w-full h-[100dvh] rounded-none p-2 sm:p-4"
          : fitParent
          ? "relative w-full h-full flex-1 min-h-0 p-2 sm:p-4"
          : "relative w-full h-[65dvh] md:h-[72dvh] min-h-[300px] p-3 sm:p-4"
      } ${
        zoom > 1 ? (isDragging ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
      }`}
    >
      {/* Top Floating Pro Toolbar */}
      <div className="absolute top-2.5 sm:top-4 inset-x-0 px-2 z-30 flex items-center justify-center pointer-events-none">
        <div className="max-w-full flex flex-wrap items-center justify-center gap-0.5 sm:gap-1.5 p-1 sm:p-1.5 rounded-2xl bg-black/80 backdrop-blur-xl border border-white/15 text-white shadow-2xl pointer-events-auto">
          <button
            onClick={() => handleZoom(0.25)}
            className="p-1.5 hover:bg-white/15 rounded-xl transition-all cursor-pointer"
            title="Zoom In"
          >
            <ZoomIn className="w-4 h-4" />
          </button>

          <button
            onClick={() => handleZoom(-0.25)}
            className="p-1.5 hover:bg-white/15 rounded-xl transition-all cursor-pointer"
            title="Zoom Out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>

          <span className="px-2 text-xs font-mono text-zinc-300 font-semibold select-none">
            {Math.round(zoom * 100)}%
          </span>

          <div className="w-[1px] h-4 bg-white/20 mx-0.5" />

          <button
            onClick={() => setRotation((r) => (r - 90 + 360) % 360)}
            className="p-1.5 hover:bg-white/15 rounded-xl transition-all cursor-pointer"
            title="Rotate Left 90°"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            onClick={() => setRotation((r) => (r + 90) % 360)}
            className="p-1.5 hover:bg-white/15 rounded-xl transition-all cursor-pointer"
            title="Rotate Right 90°"
          >
            <RotateCw className="w-4 h-4" />
          </button>

          <button
            onClick={() => setFlipH(!flipH)}
            className={`p-1.5 rounded-xl transition-all cursor-pointer ${
              flipH ? "bg-red-600 text-white" : "hover:bg-white/15"
            }`}
            title="Flip Horizontal"
          >
            <FlipHorizontal className="w-4 h-4" />
          </button>

          <button
            onClick={() => setFlipV(!flipV)}
            className={`p-1.5 rounded-xl transition-all cursor-pointer ${
              flipV ? "bg-red-600 text-white" : "hover:bg-white/15"
            }`}
            title="Flip Vertical"
          >
            <FlipVertical className="w-4 h-4" />
          </button>

          <div className="w-[1px] h-4 bg-white/20 mx-0.5" />

          <button
            onClick={() =>
              setBgMode((m) => (m === "dark" ? "checker" : m === "checker" ? "light" : "dark"))
            }
            className={`p-1.5 rounded-xl transition-all cursor-pointer ${
              bgMode !== "dark" ? "bg-white/20 text-red-400" : "hover:bg-white/15 text-zinc-300"
            }`}
            title={`Background mode: ${
              bgMode === "dark"
                ? "Dark (click for Transparency Checkerboard)"
                : bgMode === "checker"
                ? "Checkerboard (click for Light)"
                : "Light (click for Dark)"
            }`}
          >
            <Grid className="w-4 h-4" />
          </button>

          <button
            onClick={handleReset}
            className="p-1.5 hover:bg-white/15 rounded-xl transition-all cursor-pointer text-xs font-medium"
            title="Reset Transforms"
          >
            <ResetIcon className="w-4 h-4 text-amber-400" />
          </button>

          <button
            onClick={toggleFullscreen}
            className="p-1.5 hover:bg-white/15 rounded-xl transition-all cursor-pointer"
            title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Loading state indicator with optional instant DB thumbnail preview */}
      {(isLoading || isResolving) && !hasError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pointer-events-none z-10 p-4">
          {posterThumbnail && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={posterThumbnail}
              alt=""
              aria-hidden="true"
              className="max-h-full max-w-full rounded-2xl object-contain blur-sm opacity-45 scale-[1.01]"
            />
          )}
          <div className="absolute flex flex-col items-center justify-center gap-2 bg-black/45 px-4 py-2.5 rounded-2xl backdrop-blur-md border border-white/10">
            <Loader2 className="w-7 h-7 text-red-500 animate-spin" />
            <span className="text-xs text-zinc-200 font-medium">Loading image...</span>
          </div>
        </div>
      )}

      {/* Error state */}
      {hasError && !isLoading && !isResolving && (
        <div className="flex flex-col items-center justify-center p-6 text-center max-w-sm rounded-2xl bg-black/60 border border-white/10 backdrop-blur-md z-20">
          <AlertCircle className="w-10 h-10 text-rose-500 mb-3" />
          <h4 className="text-white font-semibold text-sm mb-1">Preview not available</h4>
          <p className="text-zinc-400 text-xs mb-4">
            This image format cannot be rendered directly in the browser preview.
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setIsLoading(true);
                setHasError(false);
                setRetryKey((k) => k + 1);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
            {canDownload && downloadUrl && (
              <button
                type="button"
                onClick={() => downloadFile(downloadUrl, filename, fileSize)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors shadow-lg shadow-red-600/30 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download File</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Image canvas wrapper */}
      {!hasError && resolvedSrc && (
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg) scaleX(${
              flipH ? -1 : 1
            }) scaleY(${flipV ? -1 : 1})`,
            transition: isDragging ? "none" : "transform 0.15s ease-out",
          }}
          className="w-full h-full flex items-center justify-center will-change-transform"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={svgBlobUrl || resolvedSrc}
            src={svgBlobUrl || resolvedSrc}
            alt={filename}
            draggable={false}
            onDragStart={(e) => {
              if (!canDownload) e.preventDefault();
            }}
            onContextMenu={(e) => e.preventDefault()}
            onLoad={(e) => {
              setIsLoading(false);
              if (onThumbCapturedRef.current && capturedThumbSrcRef.current !== src) {
                capturedThumbSrcRef.current = src;
                const dataUrl = captureThumbnailFromImageElement(e.currentTarget);
                if (dataUrl) {
                  onThumbCapturedRef.current(dataUrl);
                }
              }
            }}
            onError={handleImageError}
            className={`max-h-full max-w-full rounded-2xl object-contain shadow-2xl pointer-events-auto transition-opacity duration-200 ${
              isLoading ? "opacity-0" : "opacity-100"
            }`}
          />
        </div>
      )}

      {/* Pan hint when zoomed in */}
      {zoom > 1 && !hasError && (
        <div className="absolute bottom-4 left-4 z-20 pointer-events-none bg-black/60 backdrop-blur-md px-3 py-1 rounded-xl border border-white/10 text-white text-[11px] flex items-center gap-1.5">
          <Move className="w-3.5 h-3.5 text-red-500" />
          <span>Click & Drag to pan</span>
        </div>
      )}
    </div>
  );
};
