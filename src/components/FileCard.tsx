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
} from "lucide-react";
import { CloudFile } from "@/lib/types";
import { formatDate, downloadFile } from "@/lib/utils";
import { isPdfFile } from "@/lib/pdfjs";
import { PdfThumbnail } from "./media/PdfThumbnail";
import { useProtectedStreamUrl } from "@/lib/useProtectedStreamUrl";

interface FileCardProps {
  file: CloudFile;
  onPreview: (file: CloudFile) => void;
  onOpenFolder?: (key: string) => void;
  onDelete?: (key: string) => void;
  onToggleStar?: (key: string) => void;
  onCopyLink?: (file: CloudFile) => void;
  isSelected?: boolean;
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
  onToggleSelect,
  onContextMenu,
  readOnly = false,
}) => {
  const [imgError, setImgError] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const [pdfThumbError, setPdfThumbError] = useState(false);
  const previewSrc = file.previewUrl || (file.id ? `/api/nodes/${file.id}/content?disposition=inline` : undefined);
  const isImage = file.category === "image" || /\.(png|jpe?g|gif|webp|svg|bmp|ico|cur|tiff?|avif|apng|heic|heif)$/i.test(file.name);
  const isPdf = isPdfFile(file.name, file.contentType);
  const isRestricted = Boolean(file.downloadRestricted || file.allowDownload === false);
  const { resolvedSrc: resolvedImgSrc } = useProtectedStreamUrl({
    src: previewSrc || "",
    allowDownload: !isRestricted,
    enabled: Boolean(previewSrc && isImage && !imgError),
  });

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

  // Google Drive Style Folder Horizontal Pill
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
        className={`group relative flex items-center justify-between rounded-2xl px-3.5 py-3 transition-colors duration-150 cursor-pointer overflow-hidden shadow-sm select-none ${
          isSelected
            ? "bg-red-500/10 dark:bg-red-500/20 border-2 border-red-500 shadow-md shadow-red-500/10"
            : "bg-[#f0f4f9] hover:bg-[#e2e7ef] dark:bg-[#1e1f20] dark:hover:bg-[#282a2d] border border-slate-200/80 hover:border-slate-300 dark:border-white/[0.08] dark:hover:border-white/20"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0 pr-2">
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
              title={isSelected ? "Deselect folder" : "Select folder"}
            >
              {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
            </button>
          )}

          <div className="p-1.5 rounded-lg bg-red-500/10 text-red-500 shrink-0">
            <Folder className="w-5 h-5 fill-red-500/20" />
          </div>
          <span
            className="text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200 truncate"
            title={file.name}
          >
            {file.name}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {file.downloadRestricted && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[10px] font-semibold"
              title="Download restricted for folder and contents"
            >
              <ShieldAlert className="w-3 h-3" />
            </span>
          )}
          {!readOnly ? (
            <>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleStar?.(file.key);
                }}
                className={`p-1.5 rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer ${
                  file.isStarred
                    ? "text-amber-500 dark:text-amber-400"
                    : "text-slate-400 hover:text-amber-500"
                }`}
                title="Star folder"
              >
                <Star
                  className={`w-3.5 h-3.5 ${
                    file.isStarred ? "fill-amber-400" : ""
                  }`}
                />
              </button>
              <button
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
            </>
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-red-500 group-hover:translate-x-0.5 transition-all" />
          )}
        </div>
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
              {file.category}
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
              onClick={(e) => {
                e.stopPropagation();
                onToggleStar?.(file.key);
              }}
              className={`p-1.5 rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer ${
                file.isStarred
                  ? "text-amber-500 dark:text-amber-400"
                  : "text-slate-400 hover:text-amber-500"
              }`}
              title="Star file"
            >
              <Star
                className={`w-3.5 h-3.5 ${
                  file.isStarred ? "fill-amber-400" : ""
                }`}
              />
            </button>
          )}
        </div>
      </div>

      {/* Middle row: Thumbnail preview or clean icon */}
      <div className="relative w-full h-32 rounded-xl bg-slate-100 dark:bg-black/40 border border-black/[0.05] dark:border-white/[0.06] flex items-center justify-center overflow-hidden mb-2.5">
        {isImage && resolvedImgSrc && !imgError ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={resolvedImgSrc}
            alt={file.name}
            draggable={!isRestricted}
            onContextMenu={isRestricted ? (e) => e.preventDefault() : undefined}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
            loading="lazy"
            onError={() => setImgError(true)}
          />
        ) : file.category === "video" && previewSrc && !videoError && !isRestricted ? (
          <div className="relative w-full h-full flex items-center justify-center overflow-hidden bg-black">
            <video
              src={`${previewSrc}#t=0.5`}
              preload="metadata"
              muted
              playsInline
              className="w-full h-full object-cover pointer-events-none transition-transform duration-300 group-hover:scale-105"
              onError={() => setVideoError(true)}
            />
            <div className="absolute inset-0 flex items-center justify-center bg-black/25 pointer-events-none">
              <div className="w-8 h-8 rounded-full bg-black/60 backdrop-blur-md flex items-center justify-center text-white border border-white/20 shadow-md group-hover:scale-110 group-hover:bg-red-600 transition-all">
                <Play className="w-3.5 h-3.5 fill-white ml-0.5" />
              </div>
            </div>
          </div>
        ) : file.category === "video" ? (
          <div className="relative w-full h-full flex flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-slate-900 to-black">
            <div className="w-10 h-10 rounded-full bg-red-600/20 border border-red-500/30 flex items-center justify-center text-red-500 shadow-inner group-hover:scale-110 group-hover:bg-red-600 group-hover:text-white transition-all">
              <Play className="w-4 h-4 fill-current ml-0.5" />
            </div>
            <span className="text-[10px] text-zinc-400 uppercase tracking-widest font-mono font-medium">
              {file.name.split(".").pop()}
            </span>
          </div>
        ) : isPdf && previewSrc && !pdfThumbError ? (
          <PdfThumbnail
            src={previewSrc}
            alt={file.name}
            allowDownload={!isRestricted}
            onError={() => setPdfThumbError(true)}
          />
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
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-1">
          <span className="font-mono">{file.sizeFormatted}</span>
          <span>{formatDate(file.lastModified)}</span>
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
