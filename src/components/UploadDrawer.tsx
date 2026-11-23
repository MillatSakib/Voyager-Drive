"use client";

import React, { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  UploadCloud,
} from "lucide-react";
import { UploadProgressItem } from "@/lib/types";

interface UploadDrawerProps {
  queue: UploadProgressItem[];
  onClear: () => void;
  onCancelItem?: (id: string) => void;
}

export const UploadDrawer: React.FC<UploadDrawerProps> = ({
  queue,
  onClear,
}) => {
  const [isMinimized, setIsMinimized] = useState(false);

  if (queue.length === 0) return null;

  const completedCount = queue.filter((i) => i.status === "completed").length;
  const isAllDone = completedCount === queue.length;

  return (
    <div className="fixed bottom-4 sm:bottom-6 right-4 sm:right-6 z-40 w-[calc(100vw-2rem)] sm:w-96 rounded-2xl bg-white/95 dark:bg-black/95 backdrop-blur-xl border border-black/[0.08] dark:border-white/[0.12] shadow-2xl overflow-hidden transition-all duration-300 animate-in slide-in-from-bottom-6 duration-300">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-slate-50 dark:bg-black border-b border-black/[0.06] dark:border-white/[0.06]">
        <div className="flex items-center gap-2">
          <UploadCloud className="w-4 h-4 text-red-500 animate-pulse" />
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            {isAllDone
              ? `${completedCount} file${completedCount > 1 ? "s" : ""} uploaded`
              : `Uploading (${completedCount}/${queue.length})`}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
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
            onClick={onClear}
            className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-red-500 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:scale-90 transition-transform cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body Items */}
      {!isMinimized && (
        <div className="max-h-64 overflow-y-auto divide-y divide-black/[0.06] dark:divide-white/[0.06] p-2 space-y-1">
          {queue.map((item) => (
            <div key={item.id} className="p-2 space-y-1.5 text-xs animate-in fade-in duration-200">
              <div className="flex items-center justify-between">
                <span
                  className="font-medium text-slate-800 dark:text-slate-200 truncate max-w-[200px]"
                  title={item.name}
                >
                  {item.name}
                </span>
                <div className="flex items-center gap-1.5">
                  {item.status === "uploading" && (
                    <span className="text-red-600 dark:text-red-400 flex items-center gap-1 font-mono font-medium">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {item.progress}%
                    </span>
                  )}
                  {item.status === "completed" && (
                    <span className="text-emerald-500 flex items-center gap-1 font-medium animate-in zoom-in-75 duration-200">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Done
                    </span>
                  )}
                  {item.status === "error" && (
                    <span className="text-rose-500 flex items-center gap-1 font-medium">
                      <AlertCircle className="w-3.5 h-3.5 animate-bounce" />
                      Error
                    </span>
                  )}
                  {item.status === "pending" && (
                    <span className="text-slate-400">Pending...</span>
                  )}
                </div>
              </div>

              {/* Progress bar */}
              <div className="w-full bg-slate-200 dark:bg-white/[0.1] h-1.5 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 rounded-full ${
                    item.status === "completed"
                      ? "bg-emerald-500"
                      : item.status === "error"
                      ? "bg-rose-500"
                      : "bg-gradient-to-r from-red-600 to-rose-500"
                  }`}
                  style={{ width: `${item.progress}%` }}
                />
              </div>

              <div className="flex justify-between text-[10px] text-slate-500 dark:text-slate-400">
                <span>{item.sizeFormatted}</span>
                {item.error && (
                  <span className="text-rose-500 truncate max-w-[150px]">
                    {item.error}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
