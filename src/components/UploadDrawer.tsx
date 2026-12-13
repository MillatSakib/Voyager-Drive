"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  UploadCloud,
  RotateCcw,
} from "lucide-react";
import { UploadProgressItem } from "@/lib/types";
import { formatBytes, formatSpeed } from "@/lib/utils";

interface UploadDrawerProps {
  queue: UploadProgressItem[];
  onClear: () => void;
  onCancelItem?: (id: string) => void;
  onRetryItem?: (id: string) => void;
  onRetryAll?: () => void;
  onDismissItem?: (id: string) => void;
}

export const UploadDrawer: React.FC<UploadDrawerProps> = ({
  queue,
  onClear,
  onCancelItem,
  onRetryItem,
  onRetryAll,
  onDismissItem,
}) => {
  const [isMinimized, setIsMinimized] = useState(false);
  const drawerRef = useRef<HTMLDivElement | null>(null);

  // Publish drawer height so DownloadDrawer stacks above it without overlapping
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (queue.length === 0) {
      document.documentElement.style.setProperty("--upload-drawer-height", "0px");
      return;
    }
    const el = drawerRef.current;
    if (!el) return;
    const syncOffset = () => {
      document.documentElement.style.setProperty("--upload-drawer-height", `${el.offsetHeight + 12}px`);
    };
    syncOffset();
    if (typeof ResizeObserver === "undefined") {
      return () => {
        document.documentElement.style.setProperty("--upload-drawer-height", "0px");
      };
    }
    const observer = new ResizeObserver(syncOffset);
    observer.observe(el);
    return () => {
      observer.disconnect();
      document.documentElement.style.setProperty("--upload-drawer-height", "0px");
    };
  }, [queue.length]);

  if (queue.length === 0) return null;

  const active = queue.some((i) => i.status === "uploading" || i.status === "pending");
  const completedCount = queue.filter((i) => i.status === "completed").length;
  const failedItems = queue.filter((i) => i.status === "error");
  const failedCount = failedItems.length;
  const retryableErrorCount = failedItems.filter(
    (i) => i.canRetry !== false && i.error !== "Cancelled"
  ).length;

  const headerLabel = active
    ? `Uploading (${completedCount}/${queue.length})`
    : failedCount > 0 && completedCount === 0
    ? failedCount === 1 && queue[0]?.error === "Cancelled"
      ? "Upload cancelled"
      : `${failedCount} upload${failedCount !== 1 ? "s" : ""} failed`
    : failedCount > 0
    ? `${completedCount} completed, ${failedCount} failed`
    : `${completedCount} file${completedCount !== 1 ? "s" : ""} completed`;

  return (
    <div
      ref={drawerRef}
      className="fixed bottom-4 sm:bottom-6 right-4 sm:right-6 z-40 w-[calc(100vw-2rem)] sm:w-96 rounded-2xl bg-white/95 dark:bg-black/95 backdrop-blur-xl border border-black/[0.08] dark:border-white/[0.12] shadow-2xl overflow-hidden transition-all duration-300 animate-in slide-in-from-bottom-6 duration-300"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 bg-slate-50 dark:bg-black border-b border-black/[0.06] dark:border-white/[0.06]">
        <div className="flex items-center gap-2 min-w-0">
          {active ? (
            <UploadCloud className="w-4 h-4 text-red-500 animate-pulse shrink-0" />
          ) : failedCount > 0 && completedCount === 0 ? (
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
          )}
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
            {headerLabel}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onRetryAll && retryableErrorCount > 1 && (
            <button
              type="button"
              onClick={onRetryAll}
              title="Retry all failed uploads"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 active:scale-95 transition-all cursor-pointer mr-0.5"
            >
              <RotateCcw className="w-3 h-3" />
              Retry all
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsMinimized(!isMinimized)}
            className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:scale-90 transition-transform cursor-pointer"
          >
            {isMinimized ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>
          <button
            type="button"
            disabled={active}
            onClick={() => {
              if (!active) onClear();
            }}
            title={active ? "Cannot close while uploading" : "Close"}
            className={`p-1 rounded-lg transition-transform ${
              active
                ? "text-slate-300 dark:text-slate-700 cursor-not-allowed opacity-45"
                : "text-slate-500 dark:text-slate-400 hover:text-red-500 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:scale-90 cursor-pointer"
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body Items */}
      {!isMinimized && (
        <div className="max-h-64 overflow-y-auto divide-y divide-black/[0.06] dark:divide-white/[0.06] p-2 space-y-1">
          {queue.map((item) => {
            const pct = item.status === "completed" ? 100 : Math.min(100, Math.max(0, item.progress));
            const uploadedBytes =
              item.status === "completed"
                ? item.size
                : Math.min(item.size, Math.max(0, item.uploadedBytes ?? 0));
            const sizeRatio = `${formatBytes(uploadedBytes)} / ${item.sizeFormatted}`;

            return (
              <div key={item.id} className="p-2 space-y-1.5 text-xs animate-in fade-in duration-200">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="font-medium text-slate-800 dark:text-slate-200 truncate min-w-0 flex-1"
                    title={item.name}
                  >
                    {item.name}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.status === "uploading" && (
                      <span className="text-red-600 dark:text-red-400 flex items-center gap-1 font-mono font-medium">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        {pct}%
                      </span>
                    )}
                    {item.status === "completed" && (
                      <span className="text-emerald-500 flex items-center gap-1 font-medium animate-in zoom-in-75 duration-200">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Complete
                      </span>
                    )}
                    {item.status === "error" && (
                      <>
                        <span
                          className="text-rose-500 flex items-center gap-1 font-medium"
                          title={item.error || "Error"}
                        >
                          <AlertCircle className="w-3.5 h-3.5" />
                          {item.error === "Cancelled" ? "Cancelled" : "Error"}
                        </span>
                        {onRetryItem && item.canRetry !== false && (
                          <button
                            type="button"
                            onClick={() => onRetryItem(item.id)}
                            title={
                              pct > 0 && item.error !== "Cancelled"
                                ? "Resume upload (or restart if session expired)"
                                : "Retry upload"
                            }
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 font-medium active:scale-95 transition-all cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Retry
                          </button>
                        )}
                        {onDismissItem && (
                          <button
                            type="button"
                            onClick={() => onDismissItem(item.id)}
                            title="Dismiss and discard partial upload"
                            className="p-0.5 rounded text-slate-400 hover:text-rose-500 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </>
                    )}
                    {item.status === "pending" && (
                      <span className="text-slate-400 font-medium">Pending...</span>
                    )}
                  </div>
                </div>

                {/* Progress bar */}
                <div className="w-full bg-slate-200 dark:bg-white/[0.1] h-1.5 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 rounded-full ${
                      item.status === "completed"
                        ? "bg-emerald-500"
                        : item.status === "error"
                        ? "bg-rose-500"
                        : "bg-gradient-to-r from-red-600 to-rose-500"
                    }`}
                    style={{ width: `${item.status === "error" && pct === 0 ? 100 : pct}%` }}
                  />
                </div>

                <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                  <span className="font-mono tabular-nums shrink-0">{sizeRatio}</span>
                  {(item.status === "uploading" || item.status === "pending") && (
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {item.status === "pending"
                          ? "Queued"
                          : item.phase === "resuming"
                          ? "Resuming..."
                          : item.phase === "cleaning"
                          ? "Cleaning old chunks..."
                          : item.phase === "finalizing"
                          ? "Finalizing..."
                          : item.speed > 0
                          ? formatSpeed(item.speed)
                          : uploadedBytes > 0 || pct > 0
                          ? "Syncing..."
                          : "Starting..."}
                      </span>
                      {onCancelItem && (
                        <button
                          type="button"
                          onClick={() => onCancelItem(item.id)}
                          className="text-slate-500 hover:text-red-500 cursor-pointer font-medium transition-colors"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  )}
                  {item.status === "completed" && (
                    <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 shrink-0">
                      100%{item.speed > 0 ? ` • ${formatSpeed(item.speed)}` : ""}
                    </span>
                  )}
                  {item.status === "error" && item.error && item.error !== "Cancelled" && (
                    <span className="text-rose-500 truncate min-w-0 text-right" title={item.error}>
                      {item.error}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
