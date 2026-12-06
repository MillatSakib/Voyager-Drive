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
  Eye,
  Share2,
  Star,
  Folder,
  FolderOpen,
  Check,
  ShieldAlert,
  Loader2,
} from "lucide-react";
import { CloudFile } from "@/lib/types";
import { formatDate, downloadFile, resolveEffectiveCategory } from "@/lib/utils";
import { isPdfFile } from "@/lib/pdfjs";
import { PdfThumbnail } from "./media/PdfThumbnail";
import { getCardPreviewConfig, useProtectedStreamUrl } from "@/lib/useProtectedStreamUrl";

interface FileTableRowProps {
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

export const FileTableRow: React.FC<FileTableRowProps> = ({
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
  const [imgError, setImgError] = useState(false);
  const [pdfThumbError, setPdfThumbError] = useState(false);
  const {
    previewSrc,
    isImage,
    isRestricted,
    directThumbSrc,
    requiresStreamTicketForCardImg,
  } = getCardPreviewConfig(file);
  const isPdf = isPdfFile(file.name, file.contentType);
  const { resolvedSrc: resolvedFallbackImgSrc } = useProtectedStreamUrl({
    src: previewSrc || "",
    allowDownload: !isRestricted,
    enabled: Boolean(requiresStreamTicketForCardImg && !imgError),
  });
  const rowImgSrc = directThumbSrc || resolvedFallbackImgSrc;

  const effectiveCategory = file.isFolder
    ? "folder"
    : resolveEffectiveCategory(file.name, file.contentType, file.category);

  const getIcon = (category: string) => {
    switch (category) {
      case "folder":
        return <Folder className="w-4 h-4 text-red-500 fill-red-500/20" />;
      case "image":
        return <ImageIcon className="w-4 h-4 text-rose-500 dark:text-rose-400" />;
      case "video":
        return <Film className="w-4 h-4 text-red-500 dark:text-red-400" />;
      case "audio":
        return <Music className="w-4 h-4 text-amber-500 dark:text-amber-400" />;
      case "document":
        return <FileText className="w-4 h-4 text-blue-500 dark:text-blue-400" />;
      case "archive":
        return <Archive className="w-4 h-4 text-orange-500 dark:text-orange-400" />;
      case "code":
        return <Code2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400" />;
      default:
        return <File className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
    }
  };

  const handleRowClick = () => {
    if (file.isFolder) {
      onOpenFolder?.(file.key);
    } else {
      onPreview(file);
    }
  };

  return (
    <tr
      onClick={handleRowClick}
      onContextMenu={
        onContextMenu && !readOnly
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              onContextMenu(e, file);
            }
          : undefined
      }
      className={`group border-b border-black/[0.06] dark:border-white/[0.06] transition-colors duration-150 cursor-pointer text-xs sm:text-sm select-none ${
        isSelected
          ? "bg-red-500/10 dark:bg-red-500/15 hover:bg-red-500/15 dark:hover:bg-red-500/20"
          : "hover:bg-[#e2e7ef] dark:hover:bg-[#282a2d]"
      }`}
    >
      {/* Checkbox Column */}
      {!readOnly && (
        <td className="py-3 pl-3 sm:pl-4 pr-1 w-9 text-center">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect?.(file.key);
            }}
            className={`w-4 h-4 rounded border inline-flex items-center justify-center transition-all cursor-pointer ${
              isSelected
                ? "bg-red-600 border-red-600 text-white shadow-sm"
                : "border-slate-400 dark:border-white/30 bg-white/80 dark:bg-black/50 hover:border-red-500 opacity-60 group-hover:opacity-100"
            }`}
            title={isSelected ? "Deselect" : "Select"}
          >
            {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
          </button>
        </td>
      )}

      {/* File Name & Icon */}
      <td className="py-3 px-2 sm:px-3">
        <div className="flex items-center gap-3">
          {!readOnly && (
            <button
              type="button"
              disabled={isStarring}
              onClick={(e) => {
                e.stopPropagation();
                onToggleStar?.(file.key);
              }}
              className={`transition-colors disabled:opacity-60 cursor-pointer ${
                file.isStarred
                  ? "text-amber-500 dark:text-amber-400"
                  : "text-slate-400 hover:text-amber-500"
              }`}
              title={isStarring ? "Updating star..." : "Toggle star"}
            >
              {isStarring ? (
                <Loader2 className="w-4 h-4 animate-spin text-amber-500" />
              ) : (
                <Star
                  className={`w-4 h-4 ${file.isStarred ? "fill-amber-400" : ""}`}
                />
              )}
            </button>
          )}
          {isImage && rowImgSrc && !imgError ? (
            <div className="w-8 h-8 rounded-lg overflow-hidden shrink-0 border border-black/10 dark:border-white/10 bg-slate-100 dark:bg-black/60 flex items-center justify-center shadow-sm">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={rowImgSrc}
                alt={file.name}
                draggable={!isRestricted}
                onContextMenu={isRestricted ? (e) => e.preventDefault() : undefined}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover"
                onError={() => setImgError(true)}
              />
            </div>
          ) : isPdf && previewSrc && !pdfThumbError ? (
            <div className="w-8 h-8 rounded-lg overflow-hidden shrink-0 border border-black/10 dark:border-white/10 bg-white flex items-center justify-center shadow-sm">
              <PdfThumbnail
                src={previewSrc}
                alt={file.name}
                compact
                allowDownload={!isRestricted}
                onError={() => setPdfThumbError(true)}
              />
            </div>
          ) : (
            <div className="p-2 rounded-xl bg-slate-100 dark:bg-black border border-black/[0.06] dark:border-white/[0.12] transition-colors shrink-0">
              {getIcon(effectiveCategory)}
            </div>
          )}
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="font-medium text-slate-800 dark:text-slate-200 truncate max-w-xs md:max-w-md transition-colors"
                title={file.name}
              >
                {file.name}
              </span>
              {file.downloadRestricted ? (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[10px] font-semibold shrink-0"
                  title={
                    file.downloadRestrictedInherited
                      ? "Download restricted (inherited from folder)"
                      : "Download restricted"
                  }
                >
                  <ShieldAlert className="w-2.5 h-2.5" />
                  <span className="hidden lg:inline">Restricted</span>
                </span>
              ) : file.ownDownloadRestricted === false ? (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 text-[10px] font-semibold shrink-0"
                  title="Explicitly allowed to download"
                >
                  <Download className="w-2.5 h-2.5" />
                  <span className="hidden lg:inline">Can download</span>
                </span>
              ) : null}
            </div>
            {!file.isFolder && (
              <div className="flex sm:hidden items-center gap-3 text-[10px] text-slate-500 dark:text-zinc-400 mt-0.5 tabular-nums">
                <span className="inline-flex items-center gap-1">
                  <Eye className="w-3 h-3" />
                  <span>{(file.viewCount ?? 0).toLocaleString()}</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <Download className="w-3 h-3" />
                  <span>{(file.downloadCount ?? 0).toLocaleString()}</span>
                </span>
              </div>
            )}
            {file.isSharedWithMe && (
              <span className="text-[10px] text-red-600 dark:text-red-400 font-semibold truncate">
                Shared by {file.sharedBy || "User"} {file.sharedAtFormatted ? `• ${file.sharedAtFormatted}` : ""}
              </span>
            )}
          </div>
        </div>
      </td>

      {/* Category */}
      <td className="py-3 px-4 hidden sm:table-cell text-slate-500 dark:text-slate-400 capitalize text-xs">
        <span className={`px-2 py-0.5 rounded-md border transition-colors ${
          file.isFolder
            ? "bg-red-500/10 dark:bg-red-500/15 border-red-500/25 text-red-600 dark:text-red-400 font-semibold"
            : "bg-slate-100 dark:bg-black/90 border-black/[0.06] dark:border-white/[0.08]"
        }`}>
          {file.isFolder ? "Folder" : effectiveCategory}
        </span>
      </td>

      {/* File Size */}
      <td className="py-3 px-3 sm:px-4 text-slate-500 dark:text-slate-400 text-xs font-mono">
        {file.isFolder ? "—" : file.sizeFormatted}
      </td>

      {/* Views & Downloads */}
      <td className="py-3 px-3 hidden sm:table-cell text-slate-500 dark:text-zinc-400 text-xs tabular-nums whitespace-nowrap">
        {file.isFolder ? (
          "—"
        ) : (
          <div className="inline-flex items-center gap-3">
            <span
              className="inline-flex items-center gap-1"
              title={`${file.viewCount ?? 0} ${file.viewCount === 1 ? "view" : "views"}`}
            >
              <Eye className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
              <span>{(file.viewCount ?? 0).toLocaleString()}</span>
            </span>
            <span
              className="inline-flex items-center gap-1"
              title={`${file.downloadCount ?? 0} ${file.downloadCount === 1 ? "download" : "downloads"}`}
            >
              <Download className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500" />
              <span>{(file.downloadCount ?? 0).toLocaleString()}</span>
            </span>
          </div>
        )}
      </td>

      {/* Last Modified */}
      <td className="py-3 px-4 hidden md:table-cell text-slate-500 dark:text-slate-400 text-xs">
        {formatDate(file.lastModified)}
      </td>

      {/* Actions */}
      <td className="py-3 px-3 sm:px-4 text-right">
        <div className="flex items-center justify-end gap-1 opacity-80 sm:opacity-70 group-hover:opacity-100 transition-opacity">
          {file.isFolder ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onOpenFolder?.(file.key);
              }}
              className="p-1.5 sm:p-2 rounded-xl text-red-600 dark:text-red-400 hover:bg-red-500/15 transition-colors"
              title="Open Folder"
            >
              <FolderOpen className="w-4 h-4" />
            </button>
          ) : (
            <>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onPreview(file);
                }}
                className="p-1.5 sm:p-2 rounded-xl text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                title="Preview"
              >
                <Eye className="w-4 h-4" />
              </button>
              {file.downloadUrl && !file.downloadRestricted && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    downloadFile(file.downloadUrl, file.name, file.size);
                  }}
                  className="p-1.5 sm:p-2 rounded-xl text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  title="Download"
                >
                  <Download className="w-4 h-4" />
                </button>
              )}
              {readOnly && file.downloadRestricted && (
                <span
                  className="p-1.5 sm:p-2 text-rose-500/75 dark:text-rose-400/75 inline-flex items-center"
                  title="Download restricted"
                >
                  <ShieldAlert className="w-4 h-4" />
                </span>
              )}
            </>
          )}
          {!readOnly && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onCopyLink?.(file);
              }}
              className="p-1.5 sm:p-2 rounded-xl text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] hidden sm:inline-flex transition-colors"
              title="Share"
            >
              <Share2 className="w-4 h-4 text-red-500 dark:text-red-400" />
            </button>
          )}
          {!readOnly && !file.isSharedWithMe && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDelete?.(file.key);
              }}
              className="p-1.5 sm:p-2 rounded-xl text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors"
              title={file.isFolder ? "Delete folder" : "Delete file"}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </td>
    </tr>
  );
};
