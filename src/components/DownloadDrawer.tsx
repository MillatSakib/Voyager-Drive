"use client";

import React, { useEffect, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronUp, X, CheckCircle2, AlertCircle, Loader2, Download, Info } from "lucide-react";
import { downloadManager, formatBytes } from "@/lib/utils";

const empty = { items: [], toast: null };

export const DownloadDrawer: React.FC = () => {
  const { items, toast } = useSyncExternalStore(
    downloadManager.subscribe,
    downloadManager.getSnapshot,
    () => empty,
  );
  const [isMinimized, setIsMinimized] = useState(false);
  const active = items.some((i) => i.status === "downloading");

  // Browser default warning on refresh/close while downloading
  useEffect(() => {
    if (!active) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [active]);

  const completed = items.filter((i) => i.status === "completed").length;
  const allDone = items.length > 0 && !active;

  return (
    <>
      {toast && (
        <div
          key={toast.id}
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-black text-xs font-medium px-4 py-2.5 shadow-2xl animate-in fade-in slide-in-from-top-4 duration-200"
        >
          <Info className="w-4 h-4" />
          {toast.message}
        </div>
      )}
      {items.length > 0 && (
        <div className="fixed bottom-4 sm:bottom-6 left-4 sm:left-6 z-40 w-[calc(100vw-2rem)] sm:w-96 rounded-2xl bg-white/95 dark:bg-black/95 backdrop-blur-xl border border-black/[0.08] dark:border-white/[0.12] shadow-2xl overflow-hidden animate-in slide-in-from-bottom-6 duration-300">
          <div className="flex items-center justify-between px-4 py-3 bg-slate-50 dark:bg-black border-b border-black/[0.06] dark:border-white/[0.06]">
            <div className="flex items-center gap-2">
              <Download className={`w-4 h-4 text-red-500 ${active ? "animate-pulse" : ""}`} />
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                {allDone
                  ? `${completed} file${completed !== 1 ? "s" : ""} downloaded`
                  : `Downloading (${completed}/${items.length})`}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setIsMinimized(!isMinimized)}
                className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] cursor-pointer"
              >
                {isMinimized ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              <button
                onClick={() => downloadManager.clear()}
                className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-red-500 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          {!isMinimized && (
            <div className="max-h-64 overflow-y-auto divide-y divide-black/[0.06] dark:divide-white/[0.06] p-2 space-y-1">
              {items.map((item) => {
                const pct = item.total > 0 ? Math.min(100, Math.round((item.received / item.total) * 100)) : null;
                const width = item.status === "downloading" ? (pct ?? 100) : item.status === "completed" ? 100 : 100;
                return (
                  <div key={item.id} className="p-2 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate max-w-[200px]" title={item.name}>
                        {item.name}
                      </span>
                      {item.status === "downloading" && (
                        <span className="text-red-600 dark:text-red-400 flex items-center gap-1 font-mono font-medium">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          {pct !== null ? `${pct}%` : formatBytes(item.received, 1)}
                        </span>
                      )}
                      {item.status === "completed" && (
                        <span className="text-emerald-500 flex items-center gap-1 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Downloaded
                        </span>
                      )}
                      {item.status === "error" && (
                        <span className="text-rose-500 flex items-center gap-1 font-medium">
                          <AlertCircle className="w-3.5 h-3.5" /> {item.error || "Error"}
                        </span>
                      )}
                    </div>
                    <div className="w-full bg-slate-200 dark:bg-white/[0.1] h-1.5 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 rounded-full ${
                          item.status === "completed"
                            ? "bg-emerald-500"
                            : item.status === "error"
                            ? "bg-rose-500"
                            : `bg-gradient-to-r from-red-600 to-rose-500 ${pct === null ? "animate-pulse" : ""}`
                        }`}
                        style={{ width: `${width}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[10px] text-slate-500 dark:text-slate-400">
                      <span>
                        {item.total > 0 ? `${formatBytes(item.received, 1)} / ${formatBytes(item.total, 1)}` : formatBytes(item.received, 1)}
                      </span>
                      {item.status === "downloading" && (
                        <button onClick={() => downloadManager.cancel(item.id)} className="text-slate-500 hover:text-red-500 cursor-pointer">
                          Cancel
                        </button>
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
