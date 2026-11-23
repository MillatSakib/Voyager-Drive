"use client";

import React, { useEffect } from "react";
import {
  X,
  Download,
  Copy,
  Calendar,
  HardDrive,
  Music,
  File,
} from "lucide-react";
import { CloudFile } from "@/lib/types";
import { formatDate, downloadFile } from "@/lib/utils";

interface FilePreviewModalProps {
  file: CloudFile | null;
  onClose: () => void;
  onCopyLink: (file: CloudFile) => void;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  file,
  onClose,
  onCopyLink,
}) => {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  if (!file) return null;

  const renderContent = () => {
    if (file.category === "image" && file.previewUrl) {
      return (
        <div className="relative max-h-[65vh] flex items-center justify-center p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={file.previewUrl}
            alt={file.name}
            className="max-h-[60vh] max-w-full rounded-xl object-contain shadow-2xl ring-1 ring-black/10 dark:ring-white/10"
          />
        </div>
      );
    }

    if (file.category === "video" && file.previewUrl) {
      return (
        <div className="w-full max-h-[65vh] flex items-center justify-center p-4">
          <video
            src={file.previewUrl}
            controls
            autoPlay
            className="max-h-[55vh] max-w-full rounded-xl shadow-2xl ring-1 ring-black/10 dark:ring-white/10"
          >
            Your browser does not support video playback.
          </video>
        </div>
      );
    }

    if (file.category === "audio" && file.previewUrl) {
      return (
        <div className="w-full py-16 px-8 flex flex-col items-center justify-center gap-6">
          <div className="p-6 rounded-3xl bg-amber-500/10 text-amber-500 border border-amber-500/20 shadow-xl">
            <Music className="w-16 h-16 animate-pulse" />
          </div>
          <div className="text-center">
            <h4 className="text-base font-semibold text-slate-900 dark:text-white">{file.name}</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{file.sizeFormatted}</p>
          </div>
          <audio src={file.previewUrl} controls className="w-full max-w-md" />
        </div>
      );
    }

    if (file.category === "document" && file.name.endsWith(".pdf") && file.previewUrl) {
      return (
        <div className="w-full h-[65vh] p-2">
          <iframe
            src={`${file.previewUrl}#toolbar=0`}
            title={file.name}
            className="w-full h-full rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-white"
          />
        </div>
      );
    }

    // Default file card info
    return (
      <div className="py-16 px-6 flex flex-col items-center justify-center text-center gap-4">
        <div className="p-6 rounded-3xl bg-red-500/10 text-red-500 border border-red-500/20 shadow-xl">
          <File className="w-16 h-16" />
        </div>
        <div>
          <h4 className="text-base font-semibold text-slate-900 dark:text-white">{file.name}</h4>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm">
            Browser preview is unavailable for this file format. Please download to view.
          </p>
        </div>
        {file.downloadUrl && (
          <button
            onClick={() => downloadFile(file.downloadUrl, file.name)}
            className="mt-2 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-sm font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-105 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Download File ({file.sizeFormatted})
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-4xl bg-white dark:bg-black border border-black/[0.08] dark:border-white/[0.12] rounded-3xl shadow-2xl overflow-hidden flex flex-col">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-black/[0.06] dark:border-white/[0.08] bg-slate-50/80 dark:bg-black">
          <div className="flex items-center gap-3 truncate pr-4">
            <span className="text-xs px-2.5 py-1 rounded-lg uppercase tracking-wider font-semibold bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20">
              {file.category}
            </span>
            <h3
              className="text-sm md:text-base font-semibold text-slate-900 dark:text-white truncate"
              title={file.name}
            >
              {file.name}
            </h3>
          </div>

          <div className="flex items-center gap-2">
            {file.downloadUrl && (
              <button
                onClick={() => downloadFile(file.downloadUrl, file.name)}
                className="p-2 text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.05] transition-colors cursor-pointer"
                title="Download"
              >
                <Download className="w-5 h-5" />
              </button>
            )}
            <button
              onClick={() => onCopyLink(file)}
              className="p-2 text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.05] transition-colors"
              title="Copy share link"
            >
              <Copy className="w-5 h-5" />
            </button>
            <button
              onClick={onClose}
              className="p-2 text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-xl hover:bg-red-500/10 transition-colors"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body / Media View */}
        <div className="bg-slate-100/50 dark:bg-black flex-1 overflow-auto">
          {renderContent()}
        </div>

        {/* Modal Footer / Metadata details */}
        <div className="px-6 py-3.5 bg-slate-50/90 dark:bg-black border-t border-black/[0.06] dark:border-white/[0.08] flex flex-wrap items-center justify-between text-xs text-slate-500 dark:text-slate-400 gap-4">
          <div className="flex items-center gap-5">
            <span className="flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-red-500" />
              {file.sizeFormatted}
            </span>
            <span className="flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-red-500" />
              {formatDate(file.lastModified)}
            </span>
            <span className="text-[11px] font-mono hidden sm:inline">
              Key: {file.key}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => onCopyLink(file)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-white/[0.06] hover:bg-slate-300 dark:hover:bg-white/[0.1] text-slate-800 dark:text-slate-200 transition-colors"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy Link
            </button>
            {file.downloadUrl && (
              <button
                onClick={() => downloadFile(file.downloadUrl, file.name)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white font-medium shadow-md shadow-red-600/25 transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
