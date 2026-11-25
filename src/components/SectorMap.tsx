"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  Activity,
  ShieldAlert,
  ShieldCheck,
  RefreshCw,
  HardDrive,
  Cpu,
  Layers,
  Wrench,
  AlertTriangle,
  Plus,
  Trash2,
} from "lucide-react";
import { formatBytes } from "@/lib/utils";
import { AddBucketModal } from "./AddBucketModal";

interface SectorCell {
  slot: number;
  state: string;
  role: string;
  mine?: { fileId: string; name: string; index: number };
}

interface BucketSector {
  id: string;
  label: string;
  cloudAccountId: string;
  cloudAccountAlias: string;
  capacityBytes: number;
  usedBytes: number;
  reservedBytes: number;
  status: "active" | "readonly" | "offline";
  totalSlots: number;
  occupied: SectorCell[];
}

interface SectorMapProps {
  onBucketAdded?: () => void;
}

export const SectorMap: React.FC<SectorMapProps> = ({ onBucketAdded }) => {
  const [buckets, setBuckets] = useState<BucketSector[]>([]);
  const [loading, setLoading] = useState(true);
  const [isScanning, setIsScanning] = useState(false);
  const [isHealing, setIsHealing] = useState(false);
  const [isCleaningUploads, setIsCleaningUploads] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [isAddBucketOpen, setIsAddBucketOpen] = useState(false);
  const [hoveredCell, setHoveredCell] = useState<{
    bucketLabel: string;
    slot: number;
    cell?: SectorCell;
    x: number;
    y: number;
  } | null>(null);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [isDark, setIsDark] = useState(true);

  const canvasRefs = useRef<Map<string, HTMLCanvasElement>>(new Map());

  // Detect dark / light mode changes
  useEffect(() => {
    setIsDark(document.documentElement.classList.contains("dark"));
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains("dark"));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  const sectorAbortRef = useRef<AbortController | null>(null);
  const sseRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const loadSectorMap = async () => {
    sectorAbortRef.current?.abort();
    const controller = new AbortController();
    sectorAbortRef.current = controller;

    try {
      setLoading(true);
      const res = await fetch("/api/admin/sector-map", { signal: controller.signal });
      const data = await res.json();
      if (!controller.signal.aborted && mountedRef.current && data.ok) {
        setBuckets(data.buckets || []);
      }
    } catch {} finally {
      if (sectorAbortRef.current === controller && mountedRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    loadSectorMap();

    // Listen to live SSE events with 250ms debounce to avoid overlapping sector-map floods
    const eventSource = new EventSource("/api/events");
    eventSource.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (["chunk.stored", "chunk.corrupt", "chunk.healed"].includes(payload.type)) {
          if (sseRefreshTimerRef.current) clearTimeout(sseRefreshTimerRef.current);
          sseRefreshTimerRef.current = setTimeout(() => {
            loadSectorMap();
          }, 250);
        }
      } catch {}
    };
    eventSource.onerror = () => {
      // Allow clean reconnect handling or close if tab hides; EventSource auto-retries gently
    };

    return () => {
      mountedRef.current = false;
      sectorAbortRef.current?.abort();
      if (sseRefreshTimerRef.current) {
        clearTimeout(sseRefreshTimerRef.current);
        sseRefreshTimerRef.current = null;
      }
      eventSource.close();
    };
  }, []);

  // Draw grids on canvases
  useEffect(() => {
    buckets.forEach((bucket) => {
      const canvas = canvasRefs.current.get(bucket.id);
      if (!canvas) return;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const totalSlots = bucket.totalSlots || 1024;
      const cols = 32;
      const rows = Math.ceil(totalSlots / cols);
      const cellSize = 10;
      const gap = 2;

      canvas.width = cols * (cellSize + gap);
      canvas.height = rows * (cellSize + gap);

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const cellMap = new Map<number, SectorCell>();
      bucket.occupied.forEach((o) => cellMap.set(o.slot, o));

      for (let slot = 0; slot < totalSlots; slot++) {
        const col = slot % cols;
        const row = Math.floor(slot / cols);
        const x = col * (cellSize + gap);
        const y = row * (cellSize + gap);

        const cell = cellMap.get(slot);

        if (bucket.status === "offline") {
          ctx.fillStyle = isDark ? "#27272a" : "#cbd5e1"; // Zinc 800 vs Slate 300
        } else if (!cell) {
          ctx.fillStyle = isDark ? "#18181b" : "#e2e8f0"; // Zinc 900 vs Slate 200 (Free)
        } else if (cell.state === "corrupt" || cell.state === "missing") {
          ctx.fillStyle = "#ef4444"; // Red 500 (Corrupt)
        } else if (selectedFileId && cell.mine?.fileId === selectedFileId) {
          ctx.fillStyle = "#f59e0b"; // Amber 500 (Highlighted File)
        } else if (cell.role === "replica") {
          ctx.fillStyle = "#06b6d4"; // Cyan 500 (Replica)
        } else if (cell.mine) {
          ctx.fillStyle = "#e11d48"; // Rose 600 (Own file)
        } else {
          ctx.fillStyle = isDark ? "#52525b" : "#94a3b8"; // Zinc 600 vs Slate 400 (Used)
        }

        ctx.fillRect(x, y, cellSize, cellSize);

        // Highlight border for own selected chunk
        if (cell && selectedFileId && cell.mine?.fileId === selectedFileId) {
          ctx.strokeStyle = isDark ? "#ffffff" : "#0f172a";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x, y, cellSize, cellSize);
        }
      }
    });
  }, [buckets, selectedFileId, isDark]);

  const handleScan = async () => {
    setIsScanning(true);
    try {
      await fetch("/api/maintenance/scan", { method: "POST" });
      await loadSectorMap();
    } catch {} finally {
      setIsScanning(false);
    }
  };

  const handleHeal = async () => {
    setIsHealing(true);
    try {
      await fetch("/api/maintenance/heal", { method: "POST" });
      await loadSectorMap();
    } catch {} finally {
      setIsHealing(false);
    }
  };

  const handleCleanupUploads = async () => {
    setIsCleaningUploads(true);
    setCleanupNotice(null);
    try {
      const res = await fetch("/api/maintenance/cleanup-uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ minIdleMinutes: 5 }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        const cleanedUploads = Number(data.cleaned || 0);
        const expiredTrash = Number(data.expiredTrashDeleted || 0);
        if (cleanedUploads > 0 || expiredTrash > 0) {
          const parts: string[] = [];
          if (cleanedUploads > 0) {
            parts.push(`${cleanedUploads} stale upload${cleanedUploads !== 1 ? "s" : ""} (${formatBytes(data.freedBytes || 0)} freed)`);
          }
          if (expiredTrash > 0) {
            parts.push(`${expiredTrash} expired trash item${expiredTrash !== 1 ? "s" : ""}`);
          }
          setCleanupNotice(`Cleaned ${parts.join(" and ")}`);
          await loadSectorMap();
          onBucketAdded?.();
        } else {
          setCleanupNotice("No stale uploads or expired trash found");
          await loadSectorMap();
        }
      }
    } catch {} finally {
      setIsCleaningUploads(false);
    }
  };

  // Compute stats
  const totalCapacity = buckets.reduce((acc, b) => acc + b.capacityBytes, 0);
  const totalUsed = buckets.reduce((acc, b) => acc + b.usedBytes, 0);
  const totalReserved = buckets.reduce((acc, b) => acc + b.reservedBytes, 0);
  const totalOccupiedChunks = buckets.reduce((acc, b) => acc + b.occupied.length, 0);
  const corruptChunksCount = buckets.reduce(
    (acc, b) => acc + b.occupied.filter((o) => o.state === "corrupt" || o.state === "missing").length,
    0
  );

  return (
    <div className="space-y-6 text-slate-900 dark:text-white font-sans">
      {/* Top Controls & Summary Bar */}
      <div className="p-4 sm:p-6 rounded-3xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 flex flex-col md:flex-row md:items-center justify-between gap-4 sm:gap-6 shadow-md dark:shadow-2xl">
        <div className="flex items-center gap-3.5 sm:gap-4">
          <div className="p-3 sm:p-3.5 rounded-2xl bg-gradient-to-tr from-red-600/20 to-rose-600/10 border border-red-500/20 text-red-500 shadow-xl shadow-red-500/10 shrink-0">
            <Cpu className="w-5 h-5 sm:w-6 sm:h-6 animate-pulse" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white">Sector Map & Cluster Integrity</h2>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              Live physical chunk distribution across Cloudflare R2 buckets
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <button
            onClick={() => setIsAddBucketOpen(true)}
            className="px-3.5 sm:px-4 py-2 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 sm:gap-2 shadow-lg shadow-red-600/30 transition-all hover:scale-105 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Bucket
          </button>
          <button
            onClick={handleScan}
            disabled={isScanning}
            className="px-3.5 sm:px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 sm:gap-2 transition-all hover:scale-105 cursor-pointer disabled:opacity-50"
          >
            <Activity className={`w-3.5 h-3.5 text-blue-500 dark:text-blue-400 ${isScanning ? "animate-spin" : ""}`} />
            {isScanning ? "Scanning..." : "Integrity Scan"}
          </button>
          <button
            onClick={handleHeal}
            disabled={isHealing}
            className="px-3.5 sm:px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 sm:gap-2 transition-all hover:scale-105 cursor-pointer disabled:opacity-50"
          >
            <Wrench className={`w-3.5 h-3.5 ${isHealing ? "animate-spin" : ""}`} />
            {isHealing ? "Healing..." : "Self-Heal Cluster"}
          </button>
          <button
            onClick={handleCleanupUploads}
            disabled={isCleaningUploads}
            title="Remove abandoned incomplete uploads idle for 5+ minutes (automatic sweep runs after 2 hours)"
            className="px-3.5 sm:px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 sm:gap-2 transition-all hover:scale-105 cursor-pointer disabled:opacity-50"
          >
            <Trash2 className={`w-3.5 h-3.5 text-rose-500 ${isCleaningUploads ? "animate-pulse" : ""}`} />
            {isCleaningUploads ? "Cleaning..." : "Clean Stale Uploads"}
          </button>
        </div>
      </div>

      {cleanupNotice && (
        <div className="px-4 py-2.5 rounded-2xl bg-slate-100 dark:bg-zinc-900/80 border border-slate-200 dark:border-white/10 text-xs text-slate-700 dark:text-zinc-300 flex items-center justify-between">
          <span>{cleanupNotice}</span>
          <button
            type="button"
            onClick={() => setCleanupNotice(null)}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-white text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Cluster Stats Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 flex items-center justify-between shadow-sm">
          <div>
            <p className="text-[11px] text-slate-500 dark:text-zinc-500 uppercase tracking-wider font-semibold">Total Capacity</p>
            <p className="text-base font-bold text-slate-900 dark:text-white mt-1">{formatBytes(totalCapacity)}</p>
          </div>
          <HardDrive className="w-5 h-5 text-slate-400 dark:text-zinc-600" />
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 flex items-center justify-between shadow-sm">
          <div>
            <p className="text-[11px] text-slate-500 dark:text-zinc-500 uppercase tracking-wider font-semibold">Cluster Space Used</p>
            <p className="text-base font-bold text-slate-900 dark:text-white mt-1">{formatBytes(totalUsed + totalReserved)}</p>
          </div>
          <Layers className="w-5 h-5 text-slate-400 dark:text-zinc-600" />
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 flex items-center justify-between shadow-sm">
          <div>
            <p className="text-[11px] text-slate-500 dark:text-zinc-500 uppercase tracking-wider font-semibold">Active Chunks</p>
            <p className="text-base font-bold text-slate-900 dark:text-white mt-1">{totalOccupiedChunks}</p>
          </div>
          <ShieldCheck className="w-5 h-5 text-emerald-500" />
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 flex items-center justify-between shadow-sm">
          <div>
            <p className="text-[11px] text-slate-500 dark:text-zinc-500 uppercase tracking-wider font-semibold">Corrupt / Damaged</p>
            <p className={`text-base font-bold mt-1 ${corruptChunksCount > 0 ? "text-red-500" : "text-slate-400 dark:text-zinc-400"}`}>
              {corruptChunksCount}
            </p>
          </div>
          {corruptChunksCount > 0 ? (
            <AlertTriangle className="w-5 h-5 text-red-500 animate-bounce" />
          ) : (
            <ShieldCheck className="w-5 h-5 text-slate-400 dark:text-zinc-600" />
          )}
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-5 px-4 text-xs text-slate-600 dark:text-zinc-400 font-medium">
        <span className="flex items-center gap-2">
          <span className="w-3 h-3 rounded bg-slate-200 dark:bg-zinc-900 border border-slate-300 dark:border-white/10" /> Free Sector
        </span>
        <span className="flex items-center gap-2">
          <span className="w-3 h-3 rounded bg-slate-400 dark:bg-zinc-600" /> Used Sector
        </span>
        <span className="flex items-center gap-2">
          <span className="w-3 h-3 rounded bg-rose-600" /> My File Chunk
        </span>
        <span className="flex items-center gap-2">
          <span className="w-3 h-3 rounded bg-cyan-500" /> Replicated Sector
        </span>
        <span className="flex items-center gap-2">
          <span className="w-3 h-3 rounded bg-amber-500" /> Selected File
        </span>
        <span className="flex items-center gap-2">
          <span className="w-3 h-3 rounded bg-red-500" /> Corrupt / Missing
        </span>
      </div>

      {/* Bucket Grid Panels */}
      {buckets.length === 0 ? (
        <div className="p-12 rounded-3xl bg-white dark:bg-zinc-950 border border-dashed border-slate-300 dark:border-white/10 text-center flex flex-col items-center justify-center space-y-4 shadow-sm">
          <div className="p-4 rounded-3xl bg-red-600/10 border border-red-500/20 text-red-500">
            <HardDrive className="w-8 h-8" />
          </div>
          <div className="max-w-md space-y-1">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">No Storage Buckets Connected</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Connect your Cloudflare R2 bucket tokens to start storing, encrypting, and scattering file chunks across your multi-bucket cluster.
            </p>
          </div>
          <button
            onClick={() => setIsAddBucketOpen(true)}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-xs font-semibold text-white shadow-lg shadow-red-600/30 flex items-center gap-2 transition-all hover:scale-105 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add Your First Bucket
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {buckets.map((bucket) => {
          const usedPct = Math.round(((bucket.usedBytes + bucket.reservedBytes) / bucket.capacityBytes) * 100);
          return (
            <div
              key={bucket.id}
              className="p-5 rounded-3xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 shadow-md dark:shadow-xl flex flex-col space-y-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">{bucket.label}</h4>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono mt-0.5">
                    {bucket.cloudAccountAlias} • {bucket.label}
                  </p>
                </div>
                <span
                  className={`text-[10px] uppercase tracking-wider font-bold px-2 py-0.5 rounded-full ${
                    bucket.status === "active"
                      ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                      : "bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20"
                  }`}
                >
                  {bucket.status}
                </span>
              </div>

              {/* Progress bar */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] text-slate-600 dark:text-zinc-400 font-medium">
                  <span>{formatBytes(bucket.usedBytes + bucket.reservedBytes)} used</span>
                  <span>{usedPct}% full</span>
                </div>
                <div className="w-full h-1.5 bg-slate-200 dark:bg-zinc-900 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-red-600 to-rose-600 transition-all duration-500"
                    style={{ width: `${Math.min(usedPct, 100)}%` }}
                  />
                </div>
              </div>

              {/* Canvas Disk Sectors Grid */}
              <div className="relative p-2.5 rounded-2xl bg-slate-100/90 dark:bg-black/60 border border-slate-200 dark:border-white/5 flex items-center justify-center overflow-x-auto max-w-full shadow-inner">
                <canvas
                  ref={(el) => {
                    if (el) canvasRefs.current.set(bucket.id, el);
                    else canvasRefs.current.delete(bucket.id);
                  }}
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const x = e.clientX - rect.left;
                    const y = e.clientY - rect.top;
                    const cols = 32;
                    const cellSize = 10;
                    const gap = 2;
                    const col = Math.floor(x / (cellSize + gap));
                    const row = Math.floor(y / (cellSize + gap));
                    const slot = row * cols + col;
                    if (slot >= 0 && slot < bucket.totalSlots) {
                      const cell = bucket.occupied.find((o) => o.slot === slot);
                      setHoveredCell({
                        bucketLabel: bucket.label,
                        slot,
                        cell,
                        x: e.clientX,
                        y: e.clientY,
                      });
                    }
                  }}
                  onMouseLeave={() => setHoveredCell(null)}
                  onClick={() => {
                    if (hoveredCell?.cell?.mine) {
                      setSelectedFileId(hoveredCell.cell.mine.fileId);
                    } else {
                      setSelectedFileId(null);
                    }
                  }}
                  className="cursor-pointer max-w-full"
                />
              </div>
            </div>
          );
        })}
      </div>
      )}

      {/* Floating Tooltip */}
      {hoveredCell && (
        <div
          style={{
            position: "fixed",
            left: hoveredCell.x + 12,
            top: hoveredCell.y + 12,
            pointerEvents: "none",
          }}
          className="z-50 p-3 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-white/20 text-slate-900 dark:text-white shadow-2xl text-xs space-y-1"
        >
          <p className="font-semibold text-red-600 dark:text-red-400">{hoveredCell.bucketLabel}</p>
          <p className="text-slate-500 dark:text-zinc-400 font-mono text-[11px]">Sector Slot #{hoveredCell.slot}</p>
          {hoveredCell.cell ? (
            <>
              <p className="text-slate-700 dark:text-zinc-200">
                State: <span className="font-semibold text-emerald-600 dark:text-emerald-400">{hoveredCell.cell.state}</span> (
                {hoveredCell.cell.role})
              </p>
              {hoveredCell.cell.mine && (
                <p className="text-slate-800 dark:text-zinc-300">
                  File: <span className="text-slate-900 dark:text-white font-medium">{hoveredCell.cell.mine.name}</span> (chunk #
                  {hoveredCell.cell.mine.index})
                </p>
              )}
            </>
          ) : (
            <p className="text-slate-500 dark:text-zinc-500">Free unallocated sector</p>
          )}
        </div>
      )}

      {/* Add Bucket Modal */}
      <AddBucketModal
        isOpen={isAddBucketOpen}
        onClose={() => setIsAddBucketOpen(false)}
        onSuccess={() => {
          loadSectorMap();
          onBucketAdded?.();
        }}
      />
    </div>
  );
};
