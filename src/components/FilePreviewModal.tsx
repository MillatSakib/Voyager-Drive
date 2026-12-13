"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  X,
  Download,
  Share2,
  Calendar,
  HardDrive,
  File,
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
  Eye,
} from "lucide-react";
import {
  formatDate,
  downloadFile,
  isPreviewableCodeOrTextFile,
  resolveEffectiveCategory,
  resolveEffectiveMime,
} from "@/lib/utils";
import { VideoPlayer } from "./media/VideoPlayer";
import { AudioPlayer } from "./media/AudioPlayer";
import { ImageViewer } from "./media/ImageViewer";
import { PdfViewer } from "./media/PdfViewer";
import { CodePreviewViewer } from "./media/CodePreviewViewer";
import { isPdfFile } from "@/lib/pdfjs";

export interface PreviewItem {
  id: string;
  name: string;
  size?: number;
  sizeFormatted: string;
  category: "image" | "video" | "audio" | "document" | "archive" | "code" | "other" | "folder";
  mime?: string;
  updatedAt?: string;
  contentUrl?: string;
  downloadUrl?: string;
  viewTrackUrl?: string;
  streamTicketUrl?: string;
  isStarred?: boolean;
  allowDownload?: boolean;
  downloadRestricted?: boolean;
  thumbnail?: string;
  viewCount?: number;
  downloadCount?: number;
}

interface FilePreviewModalProps {
  file: PreviewItem | null;
  itemsList?: PreviewItem[];
  onClose: () => void;
  onShare?: (file: PreviewItem) => void;
  onNavigate?: (file: PreviewItem) => void;
  onStatsUpdate?: (
    nodeId: string,
    stats: { viewCount?: number; downloadCount?: number }
  ) => void;
  onThumbnailSaved?: (nodeId: string, thumbnail: string) => void;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  file,
  itemsList = [],
  onClose,
  onShare,
  onNavigate,
  onStatsUpdate,
  onThumbnailSaved,
}) => {
  const [unsupportedSniffedId, setUnsupportedSniffedId] = useState<string | null>(null);
  const [liveStats, setLiveStats] = useState<{
    forId: string;
    viewCount: number;
    downloadCount: number;
  } | null>(null);

  const fileId = file?.id;
  const contentUrl = file
    ? file.contentUrl || `/api/nodes/${file.id}/content?disposition=inline`
    : "";
  const canDownload = file ? !file.downloadRestricted && file.allowDownload !== false : false;
  const downloadUrl =
    file && canDownload
      ? file.downloadUrl || `/api/nodes/${file.id}/content?disposition=attachment`
      : "";
  const viewTrackUrl = file ? file.viewTrackUrl || `/api/nodes/${file.id}/view` : "";
  const isFolderItem = file?.category === "folder";

  const onStatsUpdateRef = useRef(onStatsUpdate);
  const onThumbnailSavedRef = useRef(onThumbnailSaved);
  const savedThumbIdsRef = useRef<Set<string>>(new Set());
  const initialStatsRef = useRef({
    views: file?.viewCount ?? 0,
    downloads: file?.downloadCount ?? 0,
  });
  useEffect(() => {
    onStatsUpdateRef.current = onStatsUpdate;
    onThumbnailSavedRef.current = onThumbnailSaved;
    initialStatsRef.current = {
      views: file?.viewCount ?? 0,
      downloads: file?.downloadCount ?? 0,
    };
  });

  const handleCapturedThumbnail = useCallback((targetId: string, dataUrl: string) => {
    if (!targetId || !dataUrl || savedThumbIdsRef.current.has(targetId)) return;
    savedThumbIdsRef.current.add(targetId);
    fetch(`/api/nodes/${targetId}/thumbnail`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thumbnail: dataUrl }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.ok && typeof data.thumbnail === "string") {
          onThumbnailSavedRef.current?.(targetId, data.thumbnail);
        }
      })
      .catch(() => {});
  }, []);

  // Record 1 view strictly when a file is opened in preview (debounced past StrictMode mount cycle)
  useEffect(() => {
    if (!fileId || !viewTrackUrl || isFolderItem) return;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(viewTrackUrl, {
        method: "POST",
        credentials: "same-origin",
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (controller.signal.aborted || !data?.ok || !data.counted) return;
          const nextViews =
            typeof data.viewCount === "number" ? data.viewCount : undefined;
          const nextDownloads =
            typeof data.downloadCount === "number" ? data.downloadCount : undefined;
          setLiveStats({
            forId: fileId,
            viewCount: nextViews ?? initialStatsRef.current.views + 1,
            downloadCount: nextDownloads ?? initialStatsRef.current.downloads,
          });
          onStatsUpdateRef.current?.(fileId, {
            viewCount: nextViews,
            downloadCount: nextDownloads,
          });
        })
        .catch(() => {});
    }, 50);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fileId, viewTrackUrl, isFolderItem]);

  // Listen for completed downloads targeting this file
  useEffect(() => {
    if (!fileId || typeof window === "undefined") return;
    const handleDownloaded = (e: Event) => {
      const detail = (e as CustomEvent<{ url?: string; downloadCount?: number }>).detail;
      if (!detail?.url || !downloadUrl) return;
      if (detail.url === downloadUrl) {
        const nextCount =
          typeof detail.downloadCount === "number"
            ? detail.downloadCount
            : (liveStats?.forId === fileId ? liveStats.downloadCount : (file?.downloadCount ?? 0)) + 1;
        setLiveStats((prev) => ({
          forId: fileId,
          viewCount: prev?.forId === fileId ? prev.viewCount : (file?.viewCount ?? 0),
          downloadCount: nextCount,
        }));
      }
    };
    window.addEventListener("voyager:file-downloaded", handleDownloaded);
    return () => window.removeEventListener("voyager:file-downloaded", handleDownloaded);
  }, [fileId, downloadUrl, file?.viewCount, file?.downloadCount, liveStats]);

  // Keyboard navigation, Ctrl+S block when restricted, and escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!canDownload && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        return;
      }
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && onNavigate && itemsList.length > 1 && file) {
        const idx = itemsList.findIndex((i) => i.id === file.id);
        if (idx > 0) onNavigate(itemsList[idx - 1]);
      }
      if (e.key === "ArrowRight" && onNavigate && itemsList.length > 1 && file) {
        const idx = itemsList.findIndex((i) => i.id === file.id);
        if (idx < itemsList.length - 1) onNavigate(itemsList[idx + 1]);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [file, itemsList, onClose, onNavigate, canDownload]);

  if (!file) return null;

  const effectiveMime = resolveEffectiveMime(file.name, file.mime);
  const effectiveCategory = resolveEffectiveCategory(file.name, effectiveMime, file.category);
  const currentIdx = itemsList.findIndex((i) => i.id === file.id);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < itemsList.length - 1;

  const isImage =
    effectiveCategory === "image" ||
    effectiveMime.startsWith("image/") ||
    /\.(png|jpe?g|gif|webp|svg|bmp|ico|cur|tiff?|avif|apng|heic|heif)$/i.test(file.name);
  const isPdf = isPdfFile(file.name, effectiveMime);
  const codeCheck = isPreviewableCodeOrTextFile(
    file.name,
    effectiveMime,
    effectiveCategory,
    file.size
  );
  const isCodeOrText =
    !isImage &&
    !isPdf &&
    effectiveCategory !== "video" &&
    effectiveCategory !== "audio" &&
    codeCheck.previewable &&
    unsupportedSniffedId !== file.id;

  const isFullHeightPreview = Boolean(
    isImage || effectiveCategory === "video" || isPdf || isCodeOrText
  );

  const displayViews =
    liveStats?.forId === file.id ? liveStats.viewCount : (file.viewCount ?? 0);
  const displayDownloads =
    liveStats?.forId === file.id ? liveStats.downloadCount : (file.downloadCount ?? 0);

  const canSaveBackfillThumbnail = Boolean(
    onThumbnailSaved && file && !file.thumbnail && !isFolderItem
  );

  const renderContent = () => {
    // 1. Professional Image Viewer
    if (isImage) {
      return (
        <ImageViewer
          key={file.id}
          src={contentUrl}
          filename={file.name}
          fileSize={file.size}
          allowDownload={canDownload}
          streamTicketUrl={file.streamTicketUrl}
          downloadUrl={canDownload ? downloadUrl : undefined}
          posterThumbnail={file.thumbnail}
          onThumbnailCaptured={
            canSaveBackfillThumbnail
              ? (dataUrl) => handleCapturedThumbnail(file.id, dataUrl)
              : undefined
          }
          fitParent
        />
      );
    }

    // 2. Custom Video Player with Full Control Suite
    if (effectiveCategory === "video") {
      return (
        <VideoPlayer
          key={file.id}
          src={contentUrl}
          filename={file.name}
          allowDownload={canDownload}
          streamTicketUrl={file.streamTicketUrl}
          poster={file.thumbnail}
          onThumbnailCaptured={
            canSaveBackfillThumbnail
              ? (dataUrl) => handleCapturedThumbnail(file.id, dataUrl)
              : undefined
          }
          fitParent
        />
      );
    }

    // 3. Custom Audio Player with Animated Sound Wave Visualizer
    if (effectiveCategory === "audio") {
      return (
        <div className="m-auto w-full flex items-center justify-center">
          <AudioPlayer
            key={file.id}
            src={contentUrl}
            filename={file.name}
            sizeFormatted={file.sizeFormatted}
            allowDownload={canDownload}
            streamTicketUrl={file.streamTicketUrl}
          />
        </div>
      );
    }

    // 4. Dedicated PDF Viewer with Fullscreen, Zoom, Rotate, and Page Controls
    if (isPdf) {
      return (
        <PdfViewer
          key={file.id}
          src={contentUrl}
          filename={file.name}
          fileSize={file.size}
          allowDownload={canDownload}
          streamTicketUrl={file.streamTicketUrl}
          downloadUrl={canDownload ? downloadUrl : undefined}
          onThumbnailCaptured={
            canSaveBackfillThumbnail
              ? (dataUrl) => handleCapturedThumbnail(file.id, dataUrl)
              : undefined
          }
          fitParent
        />
      );
    }

    // 5. Jupyter Notebook (.ipynb), Code, Config, Markdown, CSV, and Text Preview
    if (isCodeOrText) {
      return (
        <CodePreviewViewer
          key={file.id}
          src={contentUrl}
          filename={file.name}
          mime={effectiveMime}
          fileSize={file.size}
          allowDownload={canDownload}
          downloadUrl={canDownload ? downloadUrl : undefined}
          streamTicketUrl={file.streamTicketUrl}
          persistWrapPreference={!file.viewTrackUrl?.startsWith("/api/s/")}
          fitParent
          sniffBinary={codeCheck.sniffRequired}
          onUnsupportedBinary={() => setUnsupportedSniffedId(file.id)}
        />
      );
    }

    // Default File Info for binary / unsupported formats
    return (
      <div className="m-auto py-12 sm:py-20 px-6 flex flex-col items-center justify-center text-center gap-4">
        <div className="p-8 rounded-3xl bg-red-500/10 text-red-500 border border-red-500/20 shadow-2xl">
          <File className="w-16 h-16" />
        </div>
        <div>
          <h4 className="text-base font-semibold text-slate-900 dark:text-white">{file.name}</h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm">
            {canDownload
              ? "Browser inline preview is not supported for this file format. Download to open on your device."
              : "Browser inline preview is not supported and downloading is restricted for this item."}
          </p>
        </div>
        {canDownload ? (
          <button
            onClick={() => downloadFile(downloadUrl, file.name, file.size)}
            className="mt-3 inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-sm font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-105 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Download File ({file.sizeFormatted})
          </button>
        ) : (
          <span className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-500/10 text-rose-500 border border-rose-500/20 text-xs font-semibold">
            <ShieldAlert className="w-4 h-4" />
            Download Restricted
          </span>
        )}
      </div>
    );
  };

  return (
    <div
      onContextMenu={(e) => {
        if (!canDownload) e.preventDefault();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 md:p-6"
    >
      <div className="absolute inset-0 bg-black/85 backdrop-blur-xl" />
      <div
        className={`relative z-10 w-full max-w-5xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/[0.12] rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[94dvh] sm:max-h-[92dvh] ${
          isFullHeightPreview ? "h-[94dvh] sm:h-[92dvh]" : ""
        }`}
      >
        {/* Modal Header */}
        <div className="shrink-0 flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 border-b border-slate-200 dark:border-white/[0.08] bg-slate-50 dark:bg-black/40">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 pr-3">
            <span className="shrink-0 text-[11px] sm:text-xs px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg uppercase tracking-wider font-semibold bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20">
              {effectiveCategory}
            </span>
            <h3 className="text-sm md:text-base font-semibold text-slate-900 dark:text-white truncate" title={file.name}>
              {file.name}
            </h3>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {onShare && (
              <button
                onClick={() => onShare(file)}
                className="p-2 text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white rounded-xl hover:bg-slate-200/60 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                title="Share"
              >
                <Share2 className="w-5 h-5" />
              </button>
            )}
            {canDownload ? (
              <button
                onClick={() => downloadFile(downloadUrl, file.name, file.size)}
                className="p-2 text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white rounded-xl hover:bg-slate-200/60 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                title="Download"
              >
                <Download className="w-5 h-5" />
              </button>
            ) : (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-rose-500/10 text-rose-500 border border-rose-500/20 text-xs font-semibold"
                title="Download restricted"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Restricted</span>
              </span>
            )}
            <button
              onClick={onClose}
              className="p-2 text-slate-500 hover:text-red-500 dark:text-zinc-400 dark:hover:text-red-400 rounded-xl hover:bg-red-500/10 transition-colors cursor-pointer"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div
          className={`relative bg-slate-100 dark:bg-black flex-1 min-h-0 flex flex-col ${
            isFullHeightPreview ? "overflow-hidden" : "overflow-auto"
          }`}
        >
          {renderContent()}

          {/* Next / Previous arrows */}
          {hasPrev && onNavigate && (
            <button
              onClick={() => onNavigate(itemsList[currentIdx - 1])}
              className="absolute z-20 left-3 sm:left-4 top-1/2 -translate-y-1/2 p-2 sm:p-2.5 rounded-full bg-white/80 dark:bg-black/60 hover:bg-white dark:hover:bg-black/90 text-slate-800 dark:text-white border border-slate-200 dark:border-white/10 backdrop-blur-md shadow-xl transition-all hover:scale-110 cursor-pointer"
              title="Previous item"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}
          {hasNext && onNavigate && (
            <button
              onClick={() => onNavigate(itemsList[currentIdx + 1])}
              className="absolute z-20 right-3 sm:right-4 top-1/2 -translate-y-1/2 p-2 sm:p-2.5 rounded-full bg-white/80 dark:bg-black/60 hover:bg-white dark:hover:bg-black/90 text-slate-800 dark:text-white border border-slate-200 dark:border-white/10 backdrop-blur-md shadow-xl transition-all hover:scale-110 cursor-pointer"
              title="Next item"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Modal Footer */}
        <div className="shrink-0 px-4 sm:px-6 py-2.5 sm:py-3.5 bg-slate-50 dark:bg-zinc-950 border-t border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between text-xs text-slate-600 dark:text-zinc-400 gap-2 sm:gap-4">
          <div className="flex flex-wrap items-center gap-3 sm:gap-5">
            <span className="flex items-center gap-1.5 font-medium">
              <HardDrive className="w-3.5 h-3.5 text-red-500" />
              {file.sizeFormatted}
            </span>
            <span
              className="inline-flex items-center gap-1.5 font-medium tabular-nums"
              title="Total file views"
            >
              <Eye className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
              <span>
                {displayViews.toLocaleString()} {displayViews === 1 ? "view" : "views"}
              </span>
            </span>
            <span
              className="inline-flex items-center gap-1.5 font-medium tabular-nums"
              title="Total file downloads"
            >
              <Download className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
              <span>
                {displayDownloads.toLocaleString()}{" "}
                {displayDownloads === 1 ? "download" : "downloads"}
              </span>
            </span>
            {file.updatedAt && (
              <span className="hidden md:flex items-center gap-1.5 font-medium">
                <Calendar className="w-3.5 h-3.5 text-red-500" />
                {formatDate(file.updatedAt)}
              </span>
            )}
            {effectiveMime && (
              <span className="text-[11px] font-mono text-slate-400 dark:text-zinc-500 hidden lg:inline">
                {effectiveMime}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {canDownload ? (
              <button
                onClick={() => downloadFile(downloadUrl, file.name, file.size)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white font-medium shadow-md shadow-red-600/25 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/10 text-rose-500 border border-rose-500/20 font-semibold">
                <ShieldAlert className="w-3.5 h-3.5" />
                Download Restricted
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
