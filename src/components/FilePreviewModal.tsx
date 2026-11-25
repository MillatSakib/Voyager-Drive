"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  X,
  Download,
  Share2,
  Calendar,
  HardDrive,
  Music,
  File,
  RotateCw,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Copy,
  Check,
  WrapText,
  ShieldAlert,
} from "lucide-react";
import { formatDate, downloadFile } from "@/lib/utils";
import { getInitialTextWrapPreference, saveTextWrapPreference } from "@/lib/mediaPreference";
import { fetchProtectedStreamUrl } from "@/lib/useProtectedStreamUrl";
import { VideoPlayer } from "./media/VideoPlayer";
import { AudioPlayer } from "./media/AudioPlayer";
import { ImageViewer } from "./media/ImageViewer";
import { PdfViewer } from "./media/PdfViewer";
import { isPdfFile } from "@/lib/pdfjs";

export interface PreviewItem {
  id: string;
  name: string;
  sizeFormatted: string;
  category: "image" | "video" | "audio" | "document" | "archive" | "code" | "other" | "folder";
  mime?: string;
  updatedAt?: string;
  contentUrl?: string;
  isStarred?: boolean;
  allowDownload?: boolean;
  downloadRestricted?: boolean;
}

interface FilePreviewModalProps {
  file: PreviewItem | null;
  itemsList?: PreviewItem[];
  onClose: () => void;
  onShare?: (file: PreviewItem) => void;
  onNavigate?: (file: PreviewItem) => void;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  file,
  itemsList = [],
  onClose,
  onShare,
  onNavigate,
}) => {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [isLoadingText, setIsLoadingText] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isWrapped, setIsWrapped] = useState<boolean>(() => getInitialTextWrapPreference());
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    setIsWrapped(getInitialTextWrapPreference());
    const handleWrapChange = (e: any) => {
      if (e.detail && typeof e.detail.isWrapped === "boolean") {
        setIsWrapped(e.detail.isWrapped);
      }
    };
    window.addEventListener("text-wrap-preference-change", handleWrapChange);
    return () => window.removeEventListener("text-wrap-preference-change", handleWrapChange);
  }, []);

  const handleToggleWrap = () => {
    const nextVal = !isWrapped;
    setIsWrapped(nextVal);
    saveTextWrapPreference(nextVal);
  };

  const contentUrl = file?.contentUrl || (file ? `/api/nodes/${file.id}/content?disposition=inline` : "");
  const canDownload = file ? !file.downloadRestricted && file.allowDownload !== false : false;
  const downloadUrl = file && canDownload ? `/api/nodes/${file.id}/content?disposition=attachment` : "";

  // Reset transforms when file changes
  useEffect(() => {
    setZoom(1);
    setRotation(0);
    setTextContent(null);

    if (!file?.id) return;

    // Text / Code loading
    const isTextFile =
      file.category === "code" ||
      file.mime?.startsWith("text/") ||
      file.name.endsWith(".txt") ||
      file.name.endsWith(".md") ||
      file.name.endsWith(".json") ||
      file.name.endsWith(".csv") ||
      file.name.endsWith(".log") ||
      file.name.endsWith(".env") ||
      file.name.endsWith(".yaml") ||
      file.name.endsWith(".yml") ||
      file.name.endsWith(".ts") ||
      file.name.endsWith(".tsx") ||
      file.name.endsWith(".js") ||
      file.name.endsWith(".jsx");

    if (isTextFile) {
      const controller = new AbortController();
      setIsLoadingText(true);
      fetchProtectedStreamUrl(contentUrl, canDownload, undefined, controller.signal)
        .then((finalUrl) => fetch(finalUrl, { signal: controller.signal }))
        .then((r) => {
          if (!r.ok) throw new Error("Failed to load text preview.");
          return r.text();
        })
        .then((t) => {
          setTextContent(t);
          setIsLoadingText(false);
        })
        .catch((err) => {
          if (err.name !== "AbortError") {
            setTextContent("Failed to load text preview.");
            setIsLoadingText(false);
          }
        });

      return () => {
        controller.abort();
      };
    }

    // Restore video position from local storage
    if (file.category === "video") {
      const savedPos = localStorage.getItem(`pos_${file.id}`);
      if (savedPos && videoRef.current) {
        videoRef.current.currentTime = parseFloat(savedPos);
      }
    }
  }, [file?.id, contentUrl, canDownload]);

  // Save video playback position on pause / unmount
  const handleVideoTimeUpdate = () => {
    if (file && videoRef.current) {
      localStorage.setItem(`pos_${file.id}`, videoRef.current.currentTime.toString());
    }
  };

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

  const currentIdx = itemsList.findIndex((i) => i.id === file.id);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < itemsList.length - 1;

  const renderContent = () => {
    // 1. Professional Image Viewer
    const isImage =
      file.category === "image" ||
      file.mime?.startsWith("image/") ||
      /\.(png|jpe?g|gif|webp|svg|bmp|ico|cur|tiff?|avif|apng|heic|heif)$/i.test(file.name);

    if (isImage) {
      return (
        <ImageViewer
          src={contentUrl}
          filename={file.name}
          allowDownload={canDownload}
          downloadUrl={canDownload ? downloadUrl : undefined}
        />
      );
    }

    // 2. Custom Video Player with Full Control Suite
    if (file.category === "video") {
      return (
        <VideoPlayer
          src={contentUrl}
          filename={file.name}
          allowDownload={canDownload}
        />
      );
    }

    // 3. Custom Audio Player with Animated Sound Wave Visualizer
    if (file.category === "audio") {
      return (
        <AudioPlayer
          src={contentUrl}
          filename={file.name}
          sizeFormatted={file.sizeFormatted}
          allowDownload={canDownload}
        />
      );
    }

    // 4. Dedicated PDF Viewer with Fullscreen, Zoom, Rotate, and Page Controls
    if (isPdfFile(file.name, file.mime)) {
      return (
        <PdfViewer
          src={contentUrl}
          filename={file.name}
          allowDownload={canDownload}
          downloadUrl={canDownload ? downloadUrl : undefined}
        />
      );
    }

    // 5. Text / Code / Markdown / CSV Preview
    if (file.category === "code" || textContent !== null || isLoadingText) {
      return (
        <div className="relative w-full h-[65vh] p-4 flex flex-col">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-200 dark:border-white/10 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-semibold text-slate-700 dark:text-zinc-300">Text Preview</span>
            <div className="flex items-center gap-2">
              <button
                onClick={handleToggleWrap}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                  isWrapped
                    ? "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30 hover:bg-red-500/25 hover:border-red-500/50"
                    : "bg-slate-100 dark:bg-white/5 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-white/10 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 hover:border-red-500/25"
                }`}
                title={isWrapped ? "Disable word wrap" : "Enable word wrap"}
              >
                <WrapText className="w-3.5 h-3.5" />
                <span>Wrap: {isWrapped ? "On" : "Off"}</span>
              </button>
              {canDownload && (
                <button
                  onClick={() => {
                    if (textContent) {
                      navigator.clipboard.writeText(textContent);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-medium border border-slate-200 dark:border-white/10 bg-slate-100 hover:bg-red-500/10 hover:text-red-600 dark:bg-white/5 dark:hover:bg-red-500/10 dark:hover:text-red-400 hover:border-red-500/25 text-slate-600 dark:text-slate-400 transition-colors cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? "Copied" : "Copy Content"}
                </button>
              )}
            </div>
          </div>
          <pre
            onCopy={(e) => {
              if (!canDownload) e.preventDefault();
            }}
            onContextMenu={(e) => {
              if (!canDownload) e.preventDefault();
            }}
            className={`flex-1 w-full p-4 rounded-xl bg-white dark:bg-slate-950 font-mono text-xs text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-white/10 leading-relaxed ${
              canDownload ? "select-text" : "select-none"
            } shadow-inner ${
              isWrapped
                ? "whitespace-pre-wrap break-words [overflow-wrap:anywhere] overflow-x-hidden overflow-y-auto"
                : "whitespace-pre overflow-x-auto overflow-y-auto"
            }`}
          >
            {isLoadingText ? "Loading file content..." : textContent}
          </pre>
        </div>
      );
    }

    // Default File Info for unsupported formats
    return (
      <div className="py-20 px-6 flex flex-col items-center justify-center text-center gap-4">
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
            onClick={() => downloadFile(downloadUrl, file.name)}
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
      className="fixed inset-0 z-50 flex items-center justify-center p-3 md:p-6 bg-black/85 backdrop-blur-xl animate-in fade-in duration-200"
    >
      <div className="relative w-full max-w-5xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/[0.12] rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-white/[0.08] bg-slate-50 dark:bg-black/40">
          <div className="flex items-center gap-3 truncate pr-4">
            <span className="text-xs px-2.5 py-1 rounded-lg uppercase tracking-wider font-semibold bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20">
              {file.category}
            </span>
            <h3 className="text-sm md:text-base font-semibold text-slate-900 dark:text-white truncate" title={file.name}>
              {file.name}
            </h3>
          </div>

          <div className="flex items-center gap-2">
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
                onClick={() => downloadFile(downloadUrl, file.name)}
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
        <div className="relative bg-slate-100 dark:bg-black flex-1 overflow-auto flex items-center justify-center">
          {renderContent()}

          {/* Next / Previous arrows */}
          {hasPrev && onNavigate && (
            <button
              onClick={() => onNavigate(itemsList[currentIdx - 1])}
              className="absolute left-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-white/80 dark:bg-black/60 hover:bg-white dark:hover:bg-black/90 text-slate-800 dark:text-white border border-slate-200 dark:border-white/10 backdrop-blur-md shadow-xl transition-all hover:scale-110 cursor-pointer"
              title="Previous item"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}
          {hasNext && onNavigate && (
            <button
              onClick={() => onNavigate(itemsList[currentIdx + 1])}
              className="absolute right-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-white/80 dark:bg-black/60 hover:bg-white dark:hover:bg-black/90 text-slate-800 dark:text-white border border-slate-200 dark:border-white/10 backdrop-blur-md shadow-xl transition-all hover:scale-110 cursor-pointer"
              title="Next item"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3.5 bg-slate-50 dark:bg-zinc-950 border-t border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between text-xs text-slate-600 dark:text-zinc-400 gap-4">
          <div className="flex items-center gap-5">
            <span className="flex items-center gap-1.5 font-medium">
              <HardDrive className="w-3.5 h-3.5 text-red-500" />
              {file.sizeFormatted}
            </span>
            {file.updatedAt && (
              <span className="flex items-center gap-1.5 font-medium">
                <Calendar className="w-3.5 h-3.5 text-red-500" />
                {formatDate(file.updatedAt)}
              </span>
            )}
            {file.mime && (
              <span className="text-[11px] font-mono text-slate-400 dark:text-zinc-500 hidden sm:inline">
                {file.mime}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {canDownload ? (
              <button
                onClick={() => downloadFile(downloadUrl, file.name)}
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
