"use client";

import React, { useEffect, useState } from "react";
import { Trash2, X, AlertTriangle, Loader2, Folder, File } from "lucide-react";

interface DeleteConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void> | void;
  itemName: string;
  isFolder: boolean;
  itemCount?: number;
  itemSizeFormatted?: string;
  isEmptyTrash?: boolean;
  isBatch?: boolean;
  isTrashAction?: boolean;
}

export const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  itemName,
  isFolder,
  itemCount,
  itemSizeFormatted,
  isEmptyTrash = false,
  isBatch = false,
  isTrashAction = false,
}) => {
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setLoading(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) {
        onClose();
      } else if (e.key === "Enter" && !loading) {
        e.preventDefault();
        setLoading(true);
        Promise.resolve(onConfirm())
          .then(() => onClose())
          .catch(() => {})
          .finally(() => setLoading(false));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, loading, onConfirm, onClose]);

  if (!isOpen) return null;

  const handleDelete = async () => {
    setLoading(true);
    try {
      await onConfirm();
      onClose();
    } catch {
      // Handled in caller
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/80 backdrop-blur-md animate-in fade-in duration-200"
        onClick={() => {
          if (!loading) onClose();
        }}
      />

      {/* Modal Dialog Card */}
      <div className="relative w-full max-w-md rounded-3xl bg-white dark:bg-black border border-black/[0.08] dark:border-white/[0.14] shadow-2xl overflow-hidden z-10 animate-in fade-in zoom-in-95 duration-200">
        {/* Top subtle glow accent */}
        <div className="h-1.5 w-full bg-gradient-to-r from-red-600 via-rose-500 to-red-600" />

        <div className="p-6 sm:p-7 space-y-5">
          {/* Header with Danger Icon & Close Button */}
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-3.5">
              <div className="p-3 rounded-2xl bg-red-500/10 text-red-500 border border-red-500/25 ring-4 ring-red-500/5 shadow-md shadow-red-500/10 animate-crimson-pulse">
                <Trash2 className="w-6 h-6 stroke-[2.2]" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                  {isEmptyTrash
                    ? "Empty Trash?"
                    : isBatch
                    ? isTrashAction
                      ? `Move ${itemCount ?? 0} item${itemCount === 1 ? "" : "s"} to Trash?`
                      : `Permanently Delete ${itemCount ?? 0} item${itemCount === 1 ? "" : "s"}?`
                    : `Delete ${isFolder ? "Folder" : "File"}?`}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isEmptyTrash
                    ? "All items in trash will be permanently erased"
                    : isTrashAction
                    ? "Selected items will be moved to trash and can be restored anytime"
                    : "This action is permanent and cannot be undone"}
                </p>
              </div>
            </div>

            <button
              onClick={onClose}
              disabled={loading}
              className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors disabled:opacity-50 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Item Preview Card */}
          <div className="p-3.5 rounded-2xl bg-slate-100/80 dark:bg-black/90 border border-black/[0.06] dark:border-white/[0.1] flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2 rounded-xl bg-red-500/10 text-red-500 border border-red-500/20 shrink-0">
                {isEmptyTrash ? (
                  <Trash2 className="w-4 h-4" />
                ) : isFolder ? (
                  <Folder className="w-4 h-4 fill-red-500/20" />
                ) : (
                  <File className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 truncate">
                  {itemName}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                  {isEmptyTrash
                    ? `${itemCount ?? 0} item${itemCount === 1 ? "" : "s"} in trash`
                    : isBatch
                    ? `${itemCount ?? 0} item${itemCount === 1 ? "" : "s"} selected`
                    : isFolder
                    ? `${itemCount ?? 0} item${itemCount === 1 ? "" : "s"}`
                    : itemSizeFormatted || "File"}
                </p>
              </div>
            </div>

            <span className="shrink-0 text-[10px] font-mono font-semibold px-2.5 py-1 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20">
              {isEmptyTrash ? "Trash" : isBatch ? "Batch" : isFolder ? "Folder" : "File"}
            </span>
          </div>

          {/* Folder Warning Note */}
          {isFolder && !isEmptyTrash && !isTrashAction && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500 mt-0.5" />
              <span>
                All nested files and subfolders inside this folder will also be deleted from Cloudflare R2 storage.
              </span>
            </div>
          )}

          {/* Empty Trash Warning Note */}
          {isEmptyTrash && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-400 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-500 mt-0.5" />
              <span>
                All items in trash will be permanently wiped from Cloudflare R2 cluster storage. This action cannot be reversed.
              </span>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.12] transition-colors disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={handleDelete}
              disabled={loading}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-white bg-gradient-to-r from-red-600 via-rose-600 to-red-700 hover:from-red-500 hover:to-rose-500 active:scale-95 transition-all shadow-lg shadow-red-600/30 disabled:opacity-70 cursor-pointer"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isEmptyTrash ? "Emptying Trash..." : isTrashAction ? "Moving to Trash..." : "Deleting..."}</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-4 h-4" />
                  <span>{isEmptyTrash ? "Empty Trash" : isTrashAction ? "Move to Trash" : "Delete Permanently"}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
