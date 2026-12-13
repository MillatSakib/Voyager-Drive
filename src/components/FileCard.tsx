"use client";

import React, { useState } from "react";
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
  Share2,
  Star,
  Folder,
  Check,
  Play,
  ShieldAlert,
  Eye,
  ChevronRight,
  Loader2,
} from "lucide-react";
import { CloudFile } from "@/lib/types";
import { formatDate, downloadFile, resolveEffectiveCategory } from "@/lib/utils";
import { isPdfFile } from "@/lib/pdfjs";
import { isSafeRasterThumbnailDataUrl } from "@/lib/thumbnailShared";

interface FileCardProps {
  file: CloudFile;
  onPreview: (file: CloudFile) => void;
  onOpenFolder?: (key: string) => void;
  onDelete?: (key: string) => void;
  onToggleStar?: (key: string) => void;
  onCopyLink?: (file: CloudFile) => void;
  isSelected?: boolean;
  isStarring?: boolean;
  onToggleSelect?: (key: string) => void;
  onContextMenu?: (e: React.MouseEvent, file: CloudFile) => void;
  readOnly?: boolean;
}

export const FileCard: React.FC<FileCardProps> = ({
  file,
  onPreview,
  onOpenFolder,
  onDelete,
  onToggleStar,
  onCopyLink,
  isSelected = false,
  isStarring = false,
  onToggleSelect,
  onContextMenu,
  readOnly = false,
}) => {
  const [failedThumbSrc, setFailedThumbSrc] = useState<string | null>(null);
  const isRestricted = Boolean(file.downloadRestricted || file.allowDownload === false);
  const isPdf = isPdfFile(file.name, file.contentType);
  const dbThumbnail =
    !file.isFolder && isSafeRasterThumbnailDataUrl(file.thumbnail) ? file.thumbnail : null;
  const canShowDbThumbnail = Boolean(dbThumbnail && failedThumbSrc !== dbThumbnail);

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

  const effectiveCategory = file.isFolder
    ? "folder"
    : resolveEffectiveCategory(file.name, file.contentType, file.category);
  const cat = getCategoryDetails(effectiveCategory);
  const Icon = cat.icon;

  const handleDownload = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (file.downloadUrl) {
      downloadFile(file.downloadUrl, file.name, file.size);
    }
  };

  const handleCardClick = () => {
    if (file.isFolder) {
      onOpenFolder?.(file.key);
    } else {
      onPreview(file);
    }
  };

  // Google Drive Style Folder Card (full-width title row + compact footer bar)
  if (file.isFolder) {
    return (
      <div
        onClick={handleCardClick}
        onContextMenu={
          onContextMenu && !readOnly
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                onContextMenu(e, file);
              }
            : undefined
        }
        className={`group relative flex flex-col justify-between rounded-2xl px-3.5 py-3 transition-colors duration-150 cursor-pointer overflow-hidden shadow-sm select-none ${
          isSelected
            ? "bg-red-500/10 dark:bg-red-500/20 border-2 border-red-500 shadow-md shadow-red-500/10"
            : "bg-[#f0f4f9] hover:bg-[#e2e7ef] dark:bg-[#1e1f20] dark:hover:bg-[#282a2d] border border-slate-200/80 hover:border-slate-300 dark:border-white/[0.08] dark:hover:border-white/20"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-1.5 rounded-lg bg-red-500/10 text-red-500 shrink-0">
            <Folder className="w-5 h-5 fill-red-500/20" />
          </div>
          <span
            className="flex-1 min-w-0 text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 truncate"
            title={file.name}
          >
            {file.name}
          </span>
          {readOnly && (
            <div className="flex items-center gap-1 shrink-0">
              {file.downloadRestricted && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[10px] font-semibold"
                  title="Download restricted for folder and contents"
                >
                  <ShieldAlert className="w-3 h-3" />
                </span>
              )}
              <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-red-500 group-hover:translate-x-0.5 transition-all" />
            </div>
          )}
        </div>

        {!readOnly && (
          <div className="mt-2.5 pt-2 border-t border-black/[0.06] dark:border-white/[0.06] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSelect?.(file.key);
                }}
                className={`w-4 h-4 rounded-md border flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                  isSelected
                    ? "bg-red-600 border-red-600 text-white shadow-sm"
                    : "border-slate-400 dark:border-white/30 bg-white/90 dark:bg-black/60 hover:border-red-500 opacity-60 group-hover:opacity-100"
                }`}
                title={isSelected ? "Deselect folder" : "Select folder"}
              >
                {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
              </button>
              {file.downloadRestricted ? (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[10px] font-semibold"
                  title="Download restricted for folder and contents"
                >
                  <ShieldAlert className="w-3 h-3" />
                </span>
              ) : (
                <span className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium truncate">
                  Folder
                </span>
              )}
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                disabled={isStarring}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleStar?.(file.key);
                }}
                className={`p-1.5 rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors disabled:opacity-60 cursor-pointer ${
                  file.isStarred
                    ? "text-amber-500 dark:text-amber-400"
                    : "text-slate-400 hover:text-amber-500"
                }`}
                title={isStarring ? "Updating star..." : "Star folder"}
              >
                {isStarring ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" />
                ) : (
                  <Star
                    className={`w-3.5 h-3.5 ${
                      file.isStarred ? "fill-amber-400" : ""
                    }`}
                  />
                )}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCopyLink?.(file);
                }}
                className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                title="Share folder"
              >
                <Share2 className="w-3.5 h-3.5 text-red-500 dark:text-red-400" />
              </button>
              {!file.isSharedWithMe && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete?.(file.key);
                  }}
                  className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-lg hover:bg-red-500/10 transition-colors cursor-pointer"
                  title="Delete folder"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Google Drive Style File Card
  return (
    <div
      onClick={handleCardClick}
      onContextMenu={
        onContextMenu && !readOnly
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              onContextMenu(e, file);
            }
          : undefined
      }
      className={`group relative flex flex-col justify-between rounded-2xl p-3.5 transition-colors duration-150 cursor-pointer overflow-hidden shadow-sm select-none ${
        isSelected
          ? "bg-red-500/10 dark:bg-red-500/20 border-2 border-red-500 shadow-md shadow-red-500/10"
          : "bg-[#f8fafd] hover:bg-[#e2e7ef] dark:bg-[#161719] dark:hover:bg-[#282a2d] border border-slate-200/80 hover:border-slate-300 dark:border-white/[0.08] dark:hover:border-white/20"
      }`}
    >
      {/* Top row: Checkbox, Category badge and Star toggle */}
      <div className="flex items-center justify-between mb-2.5 relative z-10">
        <div className="flex items-center gap-2 min-w-0">
          {/* Checkbox for selection */}
          {!readOnly && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleSelect?.(file.key);
              }}
              className={`w-4 h-4 rounded-md border flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                isSelected
                  ? "bg-red-600 border-red-600 text-white shadow-sm"
                  : "border-slate-400 dark:border-white/30 bg-white/90 dark:bg-black/60 hover:border-red-500 opacity-0 group-hover:opacity-100"
              }`}
              title={isSelected ? "Deselect file" : "Select file"}
            >
              {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
            </button>
          )}

          <div
            className={`flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-medium border ${cat.bgColor} ${cat.color} ${cat.borderColor}`}
          >
            <Icon className="w-3 h-3" />
            <span className="capitalize font-semibold tracking-wide">
              {effectiveCategory}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {file.downloadRestricted ? (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[10px] font-semibold"
              title={
                file.downloadRestrictedInherited
                  ? "Download restricted (inherited from folder)"
                  : "Download restricted"
              }
            >
              <ShieldAlert className="w-3 h-3" />
            </span>
          ) : file.ownDownloadRestricted === false ? (
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 text-[10px] font-semibold"
              title="Can download (allowed explicitly)"
            >
              <Download className="w-2.5 h-2.5" />
            </span>
          ) : null}
          {!readOnly && (
            <button
              type="button"
              disabled={isStarring}
              onClick={(e) => {
                e.stopPropagation();
                onToggleStar?.(file.key);
              }}
              className={`p-1.5 rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors disabled:opacity-60 cursor-pointer ${
                file.isStarred
                  ? "text-amber-500 dark:text-amber-400"
                  : "text-slate-400 hover:text-amber-500"
              }`}
              title={isStarring ? "Updating star..." : "Star file"}
            >
              {isStarring ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" />
              ) : (
                <Star
                  className={`w-3.5 h-3.5 ${
                    file.isStarred ? "fill-amber-400" : ""
                  }`}
                />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Middle row: Thumbnail preview from DB base64 (zero R2 fetch on folder load) or clean icon */}
      <div className="relative w-full h-32 rounded-xl bg-slate-100 dark:bg-black/40 border border-black/[0.05] dark:border-white/[0.06] flex items-center justify-center overflow-hidden mb-2.5">
        {effectiveCategory === "image" && canShowDbThumbnail ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={dbThumbnail!}
            alt={file.name}
            draggable={!isRestricted}
            onContextMenu={isRestricted ? (e) => e.preventDefault() : undefined}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
            loading="lazy"
            decoding="async"
            onError={() => setFailedThumbSrc(dbThumbnail)}
          />
        ) : effectiveCategory === "video" ? (
          canShowDbThumbnail ? (
            <div className="relative w-full h-full bg-black overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={dbThumbnail!}
                alt={file.name}
                draggable={!isRestricted}
                onContextMenu={isRestricted ? (e) => e.preventDefault() : undefined}
                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                loading="lazy"
                decoding="async"
                onError={() => setFailedThumbSrc(dbThumbnail)}
              />
              <div className="absolute inset-0 bg-black/25 group-hover:bg-black/35 transition-colors flex items-center justify-center">
                <div className="w-10 h-10 rounded-full bg-black/65 border border-white/25 flex items-center justify-center text-white shadow-lg group-hover:scale-110 group-hover:bg-red-600 transition-all">
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                </div>
              </div>
              <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/70 text-zinc-200 text-[9px] font-mono uppercase tracking-wider pointer-events-none">
                {file.name.split(".").pop()}
              </span>
            </div>
          ) : (
            <div className="relative w-full h-full flex flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-slate-900 to-black">
              <div className="w-10 h-10 rounded-full bg-red-600/20 border border-red-500/30 flex items-center justify-center text-red-500 shadow-inner group-hover:scale-110 group-hover:bg-red-600 group-hover:text-white transition-all">
                <Play className="w-4 h-4 fill-current ml-0.5" />
              </div>
              <span className="text-[10px] text-zinc-400 uppercase tracking-widest font-mono font-medium">
                {file.name.split(".").pop()}
              </span>
            </div>
          )
        ) : isPdf && canShowDbThumbnail ? (
          <div className="relative w-full h-full bg-white overflow-hidden">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={dbThumbnail!}
              alt={file.name}
              draggable={!isRestricted}
              onContextMenu={isRestricted ? (e) => e.preventDefault() : undefined}
              className="w-full h-full object-cover object-top bg-white transition-transform duration-300 group-hover:scale-105"
              loading="lazy"
              decoding="async"
              onError={() => setFailedThumbSrc(dbThumbnail)}
            />
            <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-red-600/90 text-white text-[9px] font-bold tracking-wider uppercase shadow-sm pointer-events-none">
              PDF
            </span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div className={`p-3 rounded-2xl ${cat.bgColor} ${cat.color} border ${cat.borderColor}`}>
              <Icon className="w-7 h-7" />
            </div>
            <span className="text-[10px] text-slate-500 dark:text-slate-400 uppercase tracking-widest font-mono font-medium">
              {file.name.split(".").pop()}
            </span>
          </div>
        )}
      </div>

      {/* Bottom info: File name, Size, and Date */}
      <div className="relative z-10">
        <h3
          className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate"
          title={file.name}
        >
          {file.name}
        </h3>
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-1">
          <span className="font-mono whitespace-nowrap shrink-0">{file.sizeFormatted}</span>
          <span className="truncate text-right" title={formatDate(file.lastModified)}>
            {formatDate(file.lastModified)}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-zinc-400 mt-1 tabular-nums">
          <span
            className="inline-flex items-center gap-1"
            title={`${file.viewCount ?? 0} ${file.viewCount === 1 ? "view" : "views"}`}
          >
            <Eye className="w-3 h-3 shrink-0" />
            <span>{(file.viewCount ?? 0).toLocaleString()}</span>
          </span>
          <span
            className="inline-flex items-center gap-1"
            title={`${file.downloadCount ?? 0} ${file.downloadCount === 1 ? "download" : "downloads"}`}
          >
            <Download className="w-3 h-3 shrink-0" />
            <span>{(file.downloadCount ?? 0).toLocaleString()}</span>
          </span>
        </div>
        {file.isSharedWithMe && (
          <div className="mt-1.5 flex items-center justify-between text-[10px] bg-red-500/10 dark:bg-red-500/15 border border-red-500/20 px-2 py-0.5 rounded-lg">
            <span className="text-red-600 dark:text-red-400 font-semibold truncate">
              Shared by {file.sharedBy || "User"}
            </span>
            {file.sharedAtFormatted && (
              <span className="text-slate-500 dark:text-zinc-400 font-mono text-[9px] shrink-0 ml-1">
                {file.sharedAtFormatted}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Action footer bar: Share/Preview, Delete, Download */}
      <div className="mt-2.5 pt-2 border-t border-black/[0.06] dark:border-white/[0.06] flex items-center justify-between relative z-10">
        {!readOnly ? (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onCopyLink?.(file);
            }}
            className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors py-0.5 cursor-pointer"
            title="Share file"
          >
            <Share2 className="w-3.5 h-3.5 text-red-500 dark:text-red-400" />
            <span className="font-medium">Share</span>
          </button>
        ) : (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onPreview(file);
            }}
            className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors py-0.5 cursor-pointer"
            title="Preview file"
          >
            <Eye className="w-3.5 h-3.5 text-red-500 dark:text-red-400" />
            <span className="font-medium">Preview</span>
          </button>
        )}

        <div className="flex items-center gap-1">
          {file.downloadUrl && !file.downloadRestricted ? (
            <button
              onClick={handleDownload}
              className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
              title="Download file"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          ) : file.downloadRestricted ? (
            <span
              className="px-1.5 py-0.5 text-[10px] font-medium text-rose-500/80 dark:text-rose-400/80 flex items-center gap-1"
              title="Download restricted"
            >
              <ShieldAlert className="w-3 h-3" />
              {readOnly && <span>Restricted</span>}
            </span>
          ) : null}

          {!readOnly && !file.isSharedWithMe && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDelete?.(file.key);
              }}
              className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-lg hover:bg-red-500/10 transition-colors cursor-pointer"
              title="Delete file"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
