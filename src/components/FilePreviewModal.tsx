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
} from "lucide-react";
import { formatDate, downloadFile } from "@/lib/utils";

export interface PreviewItem {
  id: string;
  name: string;
  sizeFormatted: string;
  category: "image" | "video" | "audio" | "document" | "archive" | "code" | "other" | "folder";
  mime?: string;
  updatedAt?: string;
  contentUrl?: string;
  isStarred?: boolean;
}

interface FilePreviewModalProps {
  file: PreviewItem | null;
  itemsList?: PreviewItem[];
  watermarkEmail?: string;
  onClose: () => void;
  onShare?: (file: PreviewItem) => void;
  onNavigate?: (file: PreviewItem) => void;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  file,
  itemsList = [],
  watermarkEmail,
  onClose,
  onShare,
  onNavigate,
}) => {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [isLoadingText, setIsLoadingText] = useState(false);
  const [copied, setCopied] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  const contentUrl = file?.contentUrl || (file ? `/api/nodes/${file.id}/content?disposition=inline` : "");
  const downloadUrl = file ? `/api/nodes/${file.id}/content?disposition=attachment` : "";

  // Reset transforms when file changes
  useEffect(() => {
    setZoom(1);
    setRotation(0);
    setTextContent(null);

    // Text / Code loading
    if (file && (file.category === "code" || file.mime?.startsWith("text/") || file.name.endsWith(".txt") || file.name.endsWith(".md") || file.name.endsWith(".json") || file.name.endsWith(".csv"))) {
      setIsLoadingText(true);
      fetch(contentUrl)
        .then((r) => r.text())
        .then((t) => {
          setTextContent(t);
          setIsLoadingText(false);
        })
        .catch(() => {
          setTextContent("Failed to load text preview.");
          setIsLoadingText(false);
        });
    }

    // Restore video position from local storage
    if (file && file.category === "video") {
      const savedPos = localStorage.getItem(`pos_${file.id}`);
      if (savedPos && videoRef.current) {
        videoRef.current.currentTime = parseFloat(savedPos);
      }
    }
  }, [file?.id, contentUrl, file]);

  // Save video playback position on pause / unmount
  const handleVideoTimeUpdate = () => {
    if (file && videoRef.current) {
      localStorage.setItem(`pos_${file.id}`, videoRef.current.currentTime.toString());
    }
  };

  // Keyboard navigation & escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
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
  }, [file, itemsList, onClose, onNavigate]);

  if (!file) return null;

  const currentIdx = itemsList.findIndex((i) => i.id === file.id);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < itemsList.length - 1;

  const renderContent = () => {
    // 1. Image Viewer with Zoom, Rotation & Pan
    if (file.category === "image") {
      return (
        <div className="relative w-full h-[65vh] flex items-center justify-center p-4 overflow-hidden select-none">
          <div className="absolute top-4 right-4 z-20 flex items-center gap-1.5 bg-black/60 backdrop-blur-md px-2 py-1.5 rounded-xl border border-white/10 text-white">
            <button
              onClick={() => setZoom((z) => Math.min(z + 0.25, 4))}
              className="p-1 hover:bg-white/20 rounded-lg transition-colors"
              title="Zoom In"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              onClick={() => setZoom((z) => Math.max(z - 0.25, 0.5))}
              className="p-1 hover:bg-white/20 rounded-lg transition-colors"
              title="Zoom Out"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              onClick={() => setRotation((r) => (r + 90) % 360)}
              className="p-1 hover:bg-white/20 rounded-lg transition-colors"
              title="Rotate"
            >
              <RotateCw className="w-4 h-4" />
            </button>
            <button
              onClick={() => {
                setZoom(1);
                setRotation(0);
              }}
              className="p-1 hover:bg-white/20 rounded-lg transition-colors text-xs font-mono"
              title="Reset"
            >
              {Math.round(zoom * 100)}%
            </button>
          </div>

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={contentUrl}
            alt={file.name}
            style={{
              transform: `scale(${zoom}) rotate(${rotation}deg)`,
              transition: "transform 0.15s ease-out",
            }}
            className="max-h-[60vh] max-w-full rounded-xl object-contain shadow-2xl pointer-events-auto"
          />

          {watermarkEmail && (
            <div className="absolute inset-0 pointer-events-none flex items-center justify-center select-none overflow-hidden opacity-25">
              <span className="text-2xl md:text-3xl font-mono text-white/50 -rotate-12 uppercase tracking-widest">
                {watermarkEmail} • CONFIDENTIAL
              </span>
            </div>
          )}
        </div>
      );
    }

    // 2. Video Player with Native Seeking via Range
    if (file.category === "video") {
      return (
        <div className="relative w-full max-h-[65vh] flex items-center justify-center p-4">
          <video
            ref={videoRef}
            src={contentUrl}
            controls
            autoPlay
            onTimeUpdate={handleVideoTimeUpdate}
            className="max-h-[58vh] max-w-full rounded-2xl shadow-2xl ring-1 ring-white/10 bg-black"
          >
            Your browser does not support HTML5 video playback.
          </video>
          {watermarkEmail && (
            <div className="absolute top-8 left-8 pointer-events-none select-none opacity-30 text-xs text-white/60 font-mono">
              {watermarkEmail}
            </div>
          )}
        </div>
      );
    }

    // 3. Audio Player with custom playback
    if (file.category === "audio") {
      return (
        <div className="w-full py-16 px-8 flex flex-col items-center justify-center gap-6">
          <div className="p-8 rounded-full bg-gradient-to-tr from-amber-500/20 to-orange-500/10 text-amber-500 border border-amber-500/30 shadow-2xl shadow-amber-500/20">
            <Music className="w-16 h-16 animate-pulse" />
          </div>
          <div className="text-center">
            <h4 className="text-lg font-semibold text-slate-900 dark:text-white">{file.name}</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{file.sizeFormatted}</p>
          </div>
          <audio src={contentUrl} controls className="w-full max-w-md mt-2" autoPlay />
        </div>
      );
    }

    // 4. PDF Embedded Viewer
    if (file.name.toLowerCase().endsWith(".pdf") || file.mime === "application/pdf") {
      return (
        <div className="relative w-full h-[68vh] p-2">
          <iframe
            src={`${contentUrl}#toolbar=0`}
            title={file.name}
            className="w-full h-full rounded-2xl border border-white/10 bg-white"
          />
          {watermarkEmail && (
            <div className="absolute bottom-6 right-6 pointer-events-none select-none opacity-40 text-xs text-black/60 font-mono bg-white/80 px-2 py-1 rounded">
              {watermarkEmail}
            </div>
          )}
        </div>
      );
    }

    // 5. Text / Code / Markdown / CSV Preview
    if (file.category === "code" || textContent !== null || isLoadingText) {
      return (
        <div className="relative w-full h-[65vh] p-4 flex flex-col">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10 text-xs text-slate-400">
            <span>Text Preview</span>
            <button
              onClick={() => {
                if (textContent) {
                  navigator.clipboard.writeText(textContent);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }
              }}
              className="inline-flex items-center gap-1 hover:text-white"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? "Copied" : "Copy Content"}
            </button>
          </div>
          <pre className="flex-1 w-full p-4 overflow-auto rounded-xl bg-slate-950 font-mono text-xs text-slate-200 border border-white/10 whitespace-pre leading-relaxed select-text">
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
            Browser inline preview is not supported for this file format. Download to open on your device.
          </p>
        </div>
        <button
          onClick={() => downloadFile(downloadUrl, file.name)}
          className="mt-3 inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-sm font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-105 cursor-pointer"
        >
          <Download className="w-4 h-4" />
          Download File ({file.sizeFormatted})
        </button>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 md:p-6 bg-black/85 backdrop-blur-xl animate-in fade-in duration-200">
      <div className="relative w-full max-w-5xl bg-zinc-950 border border-white/[0.12] rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] bg-black/40">
          <div className="flex items-center gap-3 truncate pr-4">
            <span className="text-xs px-2.5 py-1 rounded-lg uppercase tracking-wider font-semibold bg-red-500/10 text-red-400 border border-red-500/20">
              {file.category}
            </span>
            <h3 className="text-sm md:text-base font-semibold text-white truncate" title={file.name}>
              {file.name}
            </h3>
          </div>

          <div className="flex items-center gap-2">
            {onShare && (
              <button
                onClick={() => onShare(file)}
                className="p-2 text-zinc-400 hover:text-white rounded-xl hover:bg-white/[0.08] transition-colors"
                title="Share"
              >
                <Share2 className="w-5 h-5" />
              </button>
            )}
            <button
              onClick={() => downloadFile(downloadUrl, file.name)}
              className="p-2 text-zinc-400 hover:text-white rounded-xl hover:bg-white/[0.08] transition-colors"
              title="Download"
            >
              <Download className="w-5 h-5" />
            </button>
            <button
              onClick={onClose}
              className="p-2 text-zinc-400 hover:text-red-400 rounded-xl hover:bg-red-500/10 transition-colors"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="relative bg-black flex-1 overflow-auto flex items-center justify-center">
          {renderContent()}

          {/* Next / Previous arrows */}
          {hasPrev && onNavigate && (
            <button
              onClick={() => onNavigate(itemsList[currentIdx - 1])}
              className="absolute left-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/60 hover:bg-black/90 text-white border border-white/10 backdrop-blur-md shadow-xl transition-all hover:scale-110"
              title="Previous item"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}
          {hasNext && onNavigate && (
            <button
              onClick={() => onNavigate(itemsList[currentIdx + 1])}
              className="absolute right-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/60 hover:bg-black/90 text-white border border-white/10 backdrop-blur-md shadow-xl transition-all hover:scale-110"
              title="Next item"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3.5 bg-zinc-950 border-t border-white/[0.08] flex flex-wrap items-center justify-between text-xs text-zinc-400 gap-4">
          <div className="flex items-center gap-5">
            <span className="flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-red-500" />
              {file.sizeFormatted}
            </span>
            {file.updatedAt && (
              <span className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-red-500" />
                {formatDate(file.updatedAt)}
              </span>
            )}
            {file.mime && (
              <span className="text-[11px] font-mono text-zinc-500 hidden sm:inline">
                {file.mime}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => downloadFile(downloadUrl, file.name)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white font-medium shadow-md shadow-red-600/25 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
