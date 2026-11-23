"use client";

import React from "react";
import {
  FileText,
  Image as ImageIcon,
  Film,
  Music,
  Archive,
  Code2,
  File,
  Download,
  Trash2,
  Eye,
  Copy,
  Star,
  Folder,
  FolderOpen,
} from "lucide-react";
import { CloudFile } from "@/lib/types";
import { formatDate, downloadFile } from "@/lib/utils";

interface FileCardProps {
  file: CloudFile;
  onPreview: (file: CloudFile) => void;
  onOpenFolder?: (key: string) => void;
  onDelete: (key: string) => void;
  onToggleStar: (key: string) => void;
  onCopyLink: (file: CloudFile) => void;
}

export const FileCard: React.FC<FileCardProps> = ({
  file,
  onPreview,
  onOpenFolder,
  onDelete,
  onToggleStar,
  onCopyLink,
}) => {
  const getCategoryDetails = (category: string) => {
    switch (category) {
      case "folder":
        return {
          icon: Folder,
          color: "text-red-500 dark:text-red-400",
          bgColor: "bg-red-500/15",
          borderColor: "border-red-500/30",
        };
      case "image":
        return {
          icon: ImageIcon,
          color: "text-rose-500 dark:text-rose-400",
          bgColor: "bg-rose-500/10",
          borderColor: "border-rose-500/20",
        };
      case "video":
        return {
          icon: Film,
          color: "text-red-500 dark:text-red-400",
          bgColor: "bg-red-500/10",
          borderColor: "border-red-500/20",
        };
      case "audio":
        return {
          icon: Music,
          color: "text-amber-600 dark:text-amber-400",
          bgColor: "bg-amber-500/10",
          borderColor: "border-amber-500/20",
        };
      case "document":
        return {
          icon: FileText,
          color: "text-blue-500 dark:text-blue-400",
          bgColor: "bg-blue-500/10",
          borderColor: "border-blue-500/20",
        };
      case "archive":
        return {
          icon: Archive,
          color: "text-orange-500 dark:text-orange-400",
          bgColor: "bg-orange-500/10",
          borderColor: "border-orange-500/20",
        };
      case "code":
        return {
          icon: Code2,
          color: "text-emerald-500 dark:text-emerald-400",
          bgColor: "bg-emerald-500/10",
          borderColor: "border-emerald-500/20",
        };
      default:
        return {
          icon: File,
          color: "text-slate-500 dark:text-slate-400",
          bgColor: "bg-slate-500/10",
          borderColor: "border-slate-500/20",
        };
    }
  };

  const cat = getCategoryDetails(file.category);
  const Icon = cat.icon;

  const handleDownload = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (file.downloadUrl) {
      downloadFile(file.downloadUrl, file.name);
    }
  };

  const handleCardClick = () => {
    if (file.isFolder) {
      onOpenFolder?.(file.key);
    } else {
      onPreview(file);
    }
  };

  return (
    <div
      onClick={handleCardClick}
      className={`group relative flex flex-col justify-between rounded-2xl bg-white/90 dark:bg-black/90 hover:bg-white dark:hover:bg-black border ${
        file.isFolder
          ? "border-red-500/20 dark:border-red-500/25 hover:border-red-500/60 shadow-red-500/5"
          : "border-black/[0.07] dark:border-white/[0.12] hover:border-red-500/50"
      } p-3.5 transition-all duration-300 hover:shadow-xl hover:shadow-red-500/15 hover:-translate-y-1.5 active:scale-[0.985] cursor-pointer overflow-hidden backdrop-blur-md animate-card-enter`}
    >
      {/* Top subtle sheen highlight */}
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-500/30 dark:via-red-400/30 to-transparent pointer-events-none group-hover:via-red-500/70 transition-all duration-500" />

      {/* Top row: Category badge, Star toggle */}
      <div className="flex items-center justify-between mb-3 relative z-10">
        <div
          className={`flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-medium border ${cat.bgColor} ${cat.color} ${cat.borderColor} transition-transform duration-200 group-hover:scale-105`}
        >
          <Icon className="w-3 h-3" />
          <span className="capitalize font-semibold tracking-wide">
            {file.isFolder ? "Folder" : file.category}
          </span>
        </div>

        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleStar(file.key);
          }}
          className={`p-1.5 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-transform duration-200 active:scale-75 cursor-pointer ${
            file.isStarred
              ? "text-amber-500 dark:text-amber-400"
              : "text-slate-400 hover:text-amber-500"
          }`}
          title="Star file"
        >
          <Star
            className={`w-3.5 h-3.5 transition-transform duration-200 hover:scale-120 ${
              file.isStarred ? "fill-amber-400 scale-110" : ""
            }`}
          />
        </button>
      </div>

      {/* Middle row: Thumbnail preview or large icon */}
      <div className="relative w-full h-32 rounded-xl bg-slate-100/80 dark:bg-black border border-black/[0.04] dark:border-white/[0.08] flex items-center justify-center overflow-hidden mb-3 group-hover:border-red-500/30 transition-colors">
        {file.isFolder ? (
          <div className="flex flex-col items-center gap-2 transition-transform duration-300 group-hover:scale-110">
            <div className="p-3.5 rounded-2xl bg-red-500/15 text-red-500 border border-red-500/30 ring-4 ring-red-500/5 transition-transform duration-300 group-hover:rotate-6">
              <Folder className="w-8 h-8 fill-red-500/20" />
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono font-medium">
              {file.sizeFormatted}
            </span>
          </div>
        ) : file.category === "image" && file.previewUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={file.previewUrl}
            alt={file.name}
            className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-110"
            loading="lazy"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 transition-transform duration-300 group-hover:scale-110">
            <div className={`p-3 rounded-2xl ${cat.bgColor} ${cat.color} border ${cat.borderColor} transition-transform duration-300 group-hover:rotate-6`}>
              <Icon className="w-7 h-7" />
            </div>
            <span className="text-[10px] text-slate-500 dark:text-slate-400 uppercase tracking-widest font-mono font-medium">
              {file.name.split(".").pop()}
            </span>
          </div>
        )}

        {/* Hover preview overlay action buttons with staggered entrance */}
        <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity duration-250 flex items-center justify-center gap-2.5">
          {file.isFolder ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onOpenFolder?.(file.key);
              }}
              className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white font-semibold text-xs shadow-lg shadow-red-600/40 flex items-center gap-1.5 transition-transform duration-200 hover:scale-105 active:scale-95 cursor-pointer"
              title="Open folder"
            >
              <FolderOpen className="w-4 h-4" />
              <span>Open</span>
            </button>
          ) : (
            <>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onPreview(file);
                }}
                className="p-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white shadow-lg shadow-red-600/40 transition-transform duration-200 hover:scale-115 active:scale-90 cursor-pointer"
                title="Preview file"
              >
                <Eye className="w-4 h-4" />
              </button>
              {file.downloadUrl && (
                <button
                  onClick={handleDownload}
                  className="p-2.5 rounded-xl bg-black/90 hover:bg-black border border-white/20 text-white shadow-lg transition-transform duration-200 hover:scale-115 active:scale-90 cursor-pointer"
                  title="Download file"
                >
                  <Download className="w-4 h-4" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Bottom info: File name, Size, and Date */}
      <div className="relative z-10">
        <h3
          className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate group-hover:text-red-600 dark:group-hover:text-red-400 transition-colors duration-200"
          title={file.name}
        >
          {file.name}
        </h3>
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-1">
          <span className="font-mono">{file.sizeFormatted}</span>
          <span>{formatDate(file.lastModified)}</span>
        </div>
      </div>

      {/* Hover action footer bar */}
      <div className="mt-3 pt-2.5 border-t border-black/[0.06] dark:border-white/[0.06] flex items-center justify-between opacity-80 group-hover:opacity-100 transition-opacity relative z-10">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onCopyLink(file);
          }}
          className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors py-0.5 group/btn cursor-pointer"
          title="Copy share link"
        >
          <Copy className="w-3 h-3 transition-transform duration-200 group-hover/btn:scale-115" />
          <span>Copy link</span>
        </button>

        <button
          onClick={(e) => {
            e.stopPropagation();
            onDelete(file.key);
          }}
          className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-lg hover:bg-red-500/10 transition-all duration-200 hover:scale-115 active:scale-90 cursor-pointer"
          title="Delete file"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
