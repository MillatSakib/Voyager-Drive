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

interface FileTableRowProps {
  file: CloudFile;
  onPreview: (file: CloudFile) => void;
  onOpenFolder?: (key: string) => void;
  onDelete: (key: string) => void;
  onToggleStar: (key: string) => void;
  onCopyLink: (file: CloudFile) => void;
}

export const FileTableRow: React.FC<FileTableRowProps> = ({
  file,
  onPreview,
  onOpenFolder,
  onDelete,
  onToggleStar,
  onCopyLink,
}) => {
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
        return <File className="w-4 h-4 text-slate-400" />;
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
      className="group hover:bg-red-500/[0.04] dark:hover:bg-white/[0.04] border-b border-black/[0.06] dark:border-white/[0.06] transition-all duration-200 cursor-pointer text-xs sm:text-sm"
    >
      {/* File Name & Icon */}
      <td className="py-3 px-3 sm:px-4">
        <div className="flex items-center gap-3">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleStar(file.key);
            }}
            className={`transition-transform duration-200 active:scale-75 cursor-pointer ${
              file.isStarred
                ? "text-amber-500 dark:text-amber-400"
                : "text-slate-400 hover:text-amber-500"
            }`}
          >
            <Star
              className={`w-4 h-4 transition-transform hover:scale-120 ${file.isStarred ? "fill-amber-400" : ""}`}
            />
          </button>
          <div className="p-2 rounded-xl bg-slate-100 dark:bg-black border border-black/[0.06] dark:border-white/[0.12] group-hover:border-red-500/30 group-hover:scale-105 transition-all duration-200">
            {getIcon(file.category)}
          </div>
          <span
            className="font-medium text-slate-800 dark:text-slate-200 group-hover:text-red-600 dark:group-hover:text-red-400 truncate max-w-xs md:max-w-md transition-colors"
            title={file.name}
          >
            {file.name}
          </span>
        </div>
      </td>

      {/* Category */}
      <td className="py-3 px-4 hidden sm:table-cell text-slate-500 dark:text-slate-400 capitalize text-xs">
        <span className={`px-2 py-0.5 rounded-md border transition-colors ${
          file.isFolder
            ? "bg-red-500/10 dark:bg-red-500/15 border-red-500/25 text-red-600 dark:text-red-400 font-semibold"
            : "bg-slate-100 dark:bg-black/90 border-black/[0.06] dark:border-white/[0.08]"
        }`}>
          {file.isFolder ? "Folder" : file.category}
        </span>
      </td>

      {/* File Size */}
      <td className="py-3 px-3 sm:px-4 text-slate-500 dark:text-slate-400 text-xs font-mono">
        {file.sizeFormatted}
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
              className="p-1.5 sm:p-2 rounded-xl text-red-600 dark:text-red-400 hover:bg-red-500/15 transition-transform duration-200 hover:scale-115 active:scale-90"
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
                className="p-1.5 sm:p-2 rounded-xl text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-transform duration-200 hover:scale-115 active:scale-90"
                title="Preview"
              >
                <Eye className="w-4 h-4" />
              </button>
              {file.downloadUrl && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    downloadFile(file.downloadUrl, file.name);
                  }}
                  className="p-1.5 sm:p-2 rounded-xl text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-transform duration-200 hover:scale-115 active:scale-90 cursor-pointer"
                  title="Download"
                >
                  <Download className="w-4 h-4" />
                </button>
              )}
            </>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onCopyLink(file);
            }}
            className="p-1.5 sm:p-2 rounded-xl text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 hidden sm:inline-flex transition-transform duration-200 hover:scale-115 active:scale-90"
            title="Copy link"
          >
            <Copy className="w-4 h-4" />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDelete(file.key);
            }}
            className="p-1.5 sm:p-2 rounded-xl text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-transform duration-200 hover:scale-115 active:scale-90"
            title={file.isFolder ? "Delete folder" : "Delete file"}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </td>
    </tr>
  );
};
