"use client";

import React, { useEffect, useRef } from "react";
import {
  FolderOpen,
  Eye,
  Download,
  Copy,
  FolderInput,
  Files,
  Edit3,
  Share2,
  Link2,
  Star,
  Trash2,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { CloudFile } from "@/lib/types";

export interface ContextMenuProps {
  x: number;
  y: number;
  file: CloudFile;
  onClose: () => void;
  onPreview?: (file: CloudFile) => void;
  onOpenFolder?: (key: string) => void;
  onDownload?: (file: CloudFile) => void;
  onDuplicate?: (file: CloudFile) => void;
  onMove?: (file: CloudFile) => void;
  onCopyTo?: (file: CloudFile) => void;
  onRename?: (file: CloudFile) => void;
  onShare?: (file: CloudFile) => void;
  onCopyLink?: (file: CloudFile) => void;
  onToggleStar?: (key: string) => void;
  onToggleDownloadRestricted?: (file: CloudFile) => void;
  onDelete?: (file: CloudFile) => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  x,
  y,
  file,
  onClose,
  onPreview,
  onOpenFolder,
  onDownload,
  onDuplicate,
  onMove,
  onCopyTo,
  onRename,
  onShare,
  onCopyLink,
  onToggleStar,
  onToggleDownloadRestricted,
  onDelete,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on outside click, escape key, scroll or window resize
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };

    const handleScroll = () => {
      onClose();
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleScroll);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleScroll);
    };
  }, [onClose]);

  // Viewport boundary clamping
  const menuWidth = 230;
  const menuHeight = 440;
  const clampedX = Math.max(10, Math.min(x, (typeof window !== "undefined" ? window.innerWidth : 1000) - menuWidth - 16));
  const clampedY = Math.max(10, Math.min(y, (typeof window !== "undefined" ? window.innerHeight : 1000) - menuHeight - 16));

  return (
    <div
      ref={menuRef}
      style={{ left: `${clampedX}px`, top: `${clampedY}px` }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[9999] w-56 rounded-2xl bg-white/95 dark:bg-[#18191c]/95 backdrop-blur-xl border border-slate-200/80 dark:border-white/10 shadow-2xl p-1.5 text-xs select-none animate-in fade-in zoom-in-95 duration-100"
    >
      {/* File/Folder Title Header */}
      <div className="px-3 py-2 border-b border-slate-100 dark:border-white/5 mb-1 flex items-center justify-between">
        <span className="font-semibold text-slate-800 dark:text-zinc-200 truncate max-w-[170px]" title={file.name}>
          {file.name}
        </span>
        <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-white/10 text-slate-500 dark:text-zinc-400">
          {file.isFolder ? "Folder" : file.category}
        </span>
      </div>

      <div className="space-y-0.5">
        {/* Open / Preview */}
        {file.isFolder ? (
          <button
            onClick={() => {
              onClose();
              onOpenFolder?.(file.key);
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
          >
            <FolderOpen className="w-4 h-4 text-amber-500" />
            <span className="font-medium">Open Folder</span>
          </button>
        ) : (
          <button
            onClick={() => {
              onClose();
              onPreview?.(file);
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
          >
            <Eye className="w-4 h-4 text-blue-500" />
            <span className="font-medium">Preview</span>
          </button>
        )}

        {/* Download (if file) */}
        {!file.isFolder && (
          file.downloadRestricted || !file.downloadUrl ? (
            <div
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-rose-500/80 dark:text-rose-400/80 opacity-80 cursor-not-allowed text-left"
              title="Download is restricted for this file"
            >
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span className="font-medium">Download Restricted</span>
            </div>
          ) : (
            <button
              onClick={() => {
                onClose();
                onDownload?.(file);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
            >
              <Download className="w-4 h-4 text-emerald-500" />
              <span className="font-medium">Download</span>
            </button>
          )
        )}

        {/* Download Policy Toggle (owner only) */}
        {!file.isSharedWithMe && onToggleDownloadRestricted && (
          <button
            onClick={() => {
              onClose();
              onToggleDownloadRestricted(file);
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
          >
            {file.downloadRestricted ? (
              <>
                <ShieldCheck className="w-4 h-4 text-emerald-500" />
                <span className="font-medium">Can Download</span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-4 h-4 text-rose-500" />
                <span className="font-medium">Restrict Download</span>
              </>
            )}
          </button>
        )}

        <div className="my-1 border-t border-slate-100 dark:border-white/5" />

        {/* Duplicate / Make a Copy */}
        <button
          onClick={() => {
            onClose();
            onDuplicate?.(file);
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
        >
          <Copy className="w-4 h-4 text-purple-500" />
          <span className="font-medium">Make a Copy</span>
        </button>

        {/* Copy to... */}
        <button
          onClick={() => {
            onClose();
            onCopyTo?.(file);
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
        >
          <Files className="w-4 h-4 text-indigo-500" />
          <span className="font-medium">Copy to...</span>
        </button>

        {/* Move to... */}
        <button
          onClick={() => {
            onClose();
            onMove?.(file);
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
        >
          <FolderInput className="w-4 h-4 text-amber-500" />
          <span className="font-medium">Move to...</span>
        </button>

        {/* Rename */}
        <button
          onClick={() => {
            onClose();
            onRename?.(file);
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
        >
          <Edit3 className="w-4 h-4 text-teal-500" />
          <span className="font-medium">Rename</span>
        </button>

        <div className="my-1 border-t border-slate-100 dark:border-white/5" />

        {/* Share */}
        <button
          onClick={() => {
            onClose();
            onShare?.(file);
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
        >
          <Share2 className="w-4 h-4 text-rose-500" />
          <span className="font-medium">Share</span>
        </button>

        {/* Copy Link */}
        <button
          onClick={() => {
            onClose();
            onCopyLink?.(file);
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
        >
          <Link2 className="w-4 h-4 text-slate-400" />
          <span className="font-medium">Copy Link</span>
        </button>

        {/* Star / Unstar */}
        <button
          onClick={() => {
            onClose();
            onToggleStar?.(file.key);
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-slate-700 dark:text-zinc-200 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer text-left"
        >
          <Star
            className={`w-4 h-4 ${
              file.isStarred ? "text-amber-500 fill-amber-400" : "text-amber-500"
            }`}
          />
          <span className="font-medium">
            {file.isStarred ? "Remove from Starred" : "Add to Starred"}
          </span>
        </button>

        <div className="my-1 border-t border-slate-100 dark:border-white/5" />

        {/* Move to Trash / Delete */}
        <button
          onClick={() => {
            onClose();
            onDelete?.(file);
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 dark:hover:bg-rose-500/20 transition-colors cursor-pointer text-left"
        >
          <Trash2 className="w-4 h-4 text-rose-500" />
          <span className="font-medium">Move to Trash</span>
        </button>
      </div>
    </div>
  );
};
