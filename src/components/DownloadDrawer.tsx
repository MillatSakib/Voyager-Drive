"use client";

import React, { useEffect, useState, useSyncExternalStore } from "react";
import {
  ChevronDown,
  ChevronUp,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Download,
  Info,
} from "lucide-react";
import { DownloadItem, downloadManager, formatBytes, formatSpeed } from "@/lib/utils";

const empty: { items: DownloadItem[]; toast: { id: number; message: string } | null } = {
  items: [],
  toast: null,
};

export const DownloadDrawer: React.FC = () => {
  const { items, toast } = useSyncExternalStore(
    downloadManager.subscribe,
    downloadManager.getSnapshot,
    () => empty
  );
  const [isMinimized, setIsMinimized] = useState(false);
  const active = items.some((i) => i.status === "downloading");

  // Browser default warning on refresh/close while downloading
  useEffect(() => {
    if (!active) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [active]);

  const completed = items.filter((i) => i.status === "completed").length;
  const failed = items.filter((i) => i.status === "error").length;

  const headerLabel = active
    ? `Downloading (${completed}/${items.length})`
    : failed > 0 && completed === 0
    ? failed === 1 && items[0]?.error === "Cancelled"
      ? "Download cancelled"
      : `${failed} download${failed !== 1 ? "s" : ""} failed`
    : failed > 0
    ? `${completed} completed, ${failed} failed`
    : `${completed} file${completed !== 1 ? "s" : ""} completed`;

  return (
    <>
      {toast && (
        <div
          key={toast.id}
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-black text-xs font-medium px-4 py-2.5 shadow-2xl animate-in fade-in slide-in-from-top-4 duration-200"
        >
          <Info className="w-4 h-4 shrink-0" />
          <span>{toast.message}</span>
        </div>
      )}
      {items.length > 0 && (
        <div
          style={{ marginBottom: "var(--upload-drawer-height, 0px)" }}
          className="fixed bottom-4 sm:bottom-6 right-4 sm:right-6 z-[55] w-[calc(100vw-2rem)] sm:w-96 rounded-2xl bg-white/95 dark:bg-black/95 backdrop-blur-xl border border-black/[0.08] dark:border-white/[0.12] shadow-2xl overflow-hidden transition-[margin] animate-in slide-in-from-bottom-6 duration-200"
        >
          <div className="flex items-center justify-between px-4 py-3 bg-slate-50 dark:bg-black border-b border-black/[0.06] dark:border-white/[0.06]">
            <div className="flex items-center gap-2">
              {active ? (
                <Download className="w-4 h-4 text-red-500 animate-pulse" />
              ) : failed > 0 && completed === 0 ? (
                <AlertCircle className="w-4 h-4 text-rose-500" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              )}
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                {headerLabel}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setIsMinimized(!isMinimized)}
                className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:scale-90 transition-transform cursor-pointer"
              >
                {isMinimized ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              <button
                type="button"
                disabled={active}
                onClick={() => {
                  if (!active) downloadManager.clear();
                }}
                title={active ? "Cannot close while downloading" : "Close"}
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

          {!isMinimized && (
            <div className="max-h-64 overflow-y-auto divide-y divide-black/[0.06] dark:divide-white/[0.06] p-2 space-y-1">
              {items.map((item) => {
                const pct =
                  item.status === "completed"
                    ? 100
                    : item.total > 0
                    ? Math.min(100, Math.round((item.received / item.total) * 100))
                    : null;
                const width = pct !== null ? pct : 100;
                const downloadedLabel =
                  item.total > 0
                    ? `${formatBytes(item.status === "completed" ? item.total : item.received)} / ${formatBytes(item.total)}`
                    : item.status === "completed"
                    ? `${formatBytes(item.received)} / ${formatBytes(item.received)}`
                    : `${formatBytes(item.received)} / ...`;

                return (
                  <div key={item.id} className="p-2 space-y-1.5 text-xs animate-in fade-in duration-200">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="font-medium text-slate-800 dark:text-slate-200 truncate max-w-[195px]"
                        title={item.name}
                      >
                        {item.name}
                      </span>
                      {item.status === "downloading" && (
                        <span className="text-red-600 dark:text-red-400 flex items-center gap-1 font-mono font-medium shrink-0">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          {pct !== null ? `${pct}%` : formatBytes(item.received)}
                        </span>
                      )}
                      {item.status === "completed" && (
                        <span className="text-emerald-500 flex items-center gap-1 font-medium shrink-0 animate-in zoom-in-75 duration-200">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Complete
                        </span>
                      )}
                      {item.status === "error" && (
                        <span className="text-rose-500 flex items-center gap-1 font-medium shrink-0">
                          <AlertCircle className="w-3.5 h-3.5" />
                          {item.error || "Error"}
                        </span>
                      )}
                    </div>

                    <div className="w-full bg-slate-200 dark:bg-white/[0.1] h-1.5 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all duration-150 rounded-full ${
                          item.status === "completed"
                            ? "bg-emerald-500"
                            : item.status === "error"
                            ? "bg-rose-500"
                            : `bg-gradient-to-r from-red-600 to-rose-500 ${pct === null ? "animate-pulse" : ""}`
                        }`}
                        style={{ width: `${width}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums">{downloadedLabel}</span>
                      {item.status === "downloading" && (
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {item.speed > 0 ? formatSpeed(item.speed) : "Starting..."}
                          </span>
                          <button
                            type="button"
                            onClick={() => downloadManager.cancel(item.id)}
                            className="text-slate-500 hover:text-red-500 cursor-pointer font-medium transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                      {item.status === "completed" && (
                        <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 shrink-0">
                          100%{item.speed > 0 ? ` • ${formatSpeed(item.speed)}` : ""}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
};
