"use client";

import React, { useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";
import { getCachedPdfThumbnail, getPdfFirstPageThumbnail } from "@/lib/pdfjs";

interface PdfThumbnailProps {
  src: string;
  alt: string;
  compact?: boolean;
  onError?: () => void;
}

/**
 * Lazily renders and caches the first page of a PDF document as a crisp thumbnail.
 */
export const PdfThumbnail: React.FC<PdfThumbnailProps> = ({
  src,
  alt,
  compact = false,
  onError,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(() => getCachedPdfThumbnail(src) ?? null);
  const [isVisible, setIsVisible] = useState<boolean>(() => Boolean(getCachedPdfThumbnail(src)));
  const [failed, setFailed] = useState(false);

  // Sync if src changes
  useEffect(() => {
    const cached = getCachedPdfThumbnail(src) ?? null;
    setThumbUrl(cached);
    setFailed(false);
    if (cached) setIsVisible(true);
  }, [src]);

  // Trigger rendering once card approaches viewport
  useEffect(() => {
    if (isVisible || thumbUrl || failed) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "250px" }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [isVisible, thumbUrl, failed]);

  // Generate page-1 thumbnail when visible
  useEffect(() => {
    if (!isVisible || thumbUrl || failed) return;
    let active = true;

    getPdfFirstPageThumbnail(src)
      .then((url) => {
        if (!active) return;
        if (url) {
          setThumbUrl(url);
        } else {
          setFailed(true);
          onError?.();
        }
      })
      .catch(() => {
        if (!active) return;
        setFailed(true);
        onError?.();
      });

    return () => {
      active = false;
    };
  }, [isVisible, src, thumbUrl, failed, onError]);

  if (failed) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-blue-500 dark:text-blue-400">
        <FileText className={compact ? "w-4 h-4" : "w-7 h-7"} />
        {!compact && (
          <span className="text-[10px] text-slate-500 dark:text-slate-400 uppercase tracking-widest font-mono font-medium">
            PDF
          </span>
        )}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative w-full h-full bg-white overflow-hidden">
      {thumbUrl ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={thumbUrl}
            alt={alt}
            loading="lazy"
            className={`w-full h-full object-cover object-top bg-white ${
              compact ? "" : "transition-transform duration-300 group-hover:scale-105"
            }`}
            onError={() => {
              setFailed(true);
              onError?.();
            }}
          />
          {!compact && (
            <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-red-600/90 text-white text-[9px] font-bold tracking-wider uppercase shadow-sm pointer-events-none">
              PDF
            </span>
          )}
        </>
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-slate-100 dark:bg-zinc-900/80 animate-pulse">
          <FileText className={compact ? "w-4 h-4 text-blue-500/70" : "w-7 h-7 text-blue-500/70"} />
          {!compact && (
            <span className="text-[10px] text-slate-400 uppercase tracking-widest font-mono">
              PDF
            </span>
          )}
        </div>
      )}
    </div>
  );
};
