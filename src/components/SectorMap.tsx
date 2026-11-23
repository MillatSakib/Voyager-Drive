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
} from "lucide-react";
import { formatBytes } from "@/lib/utils";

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

export const SectorMap: React.FC = () => {
  const [buckets, setBuckets] = useState<BucketSector[]>([]);
  const [loading, setLoading] = useState(true);
  const [isScanning, setIsScanning] = useState(false);
  const [isHealing, setIsHealing] = useState(false);
  const [hoveredCell, setHoveredCell] = useState<{
    bucketLabel: string;
    slot: number;
    cell?: SectorCell;
    x: number;
    y: number;
  } | null>(null);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);

  const canvasRefs = useRef<Map<string, HTMLCanvasElement>>(new Map());

  const loadSectorMap = async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/admin/sector-map");
      const data = await res.json();
      if (data.ok) {
        setBuckets(data.buckets || []);
      }
    } catch {} finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSectorMap();

    // Listen to live SSE events
    const eventSource = new EventSource("/api/events");
    eventSource.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (["chunk.stored", "chunk.corrupt", "chunk.healed"].includes(payload.type)) {
          loadSectorMap();
        }
      } catch {}
    };

    return () => {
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
          ctx.fillStyle = "#27272a"; // Zinc 800
        } else if (!cell) {
          ctx.fillStyle = "#18181b"; // Zinc 900 (Free)
        } else if (cell.state === "corrupt" || cell.state === "missing") {
          ctx.fillStyle = "#ef4444"; // Red 500 (Corrupt)
        } else if (selectedFileId && cell.mine?.fileId === selectedFileId) {
          ctx.fillStyle = "#f59e0b"; // Amber 500 (Highlighted File)
        } else if (cell.role === "replica") {
          ctx.fillStyle = "#06b6d4"; // Cyan 500 (Replica)
        } else if (cell.mine) {
          ctx.fillStyle = "#e11d48"; // Rose 600 (Own file)
        } else {
          ctx.fillStyle = "#52525b"; // Zinc 600 (Used)
        }

        ctx.fillRect(x, y, cellSize, cellSize);

        // Highlight border for own selected chunk
        if (cell && selectedFileId && cell.mine?.fileId === selectedFileId) {
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x, y, cellSize, cellSize);
        }
      }
    });
  }, [buckets, selectedFileId]);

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
    <div className="space-y-6 text-white font-sans">
      {/* Top Controls & Summary Bar */}
      <div className="p-6 rounded-3xl bg-zinc-950 border border-white/10 flex flex-wrap items-center justify-between gap-6 shadow-2xl">
        <div className="flex items-center gap-4">
          <div className="p-3.5 rounded-2xl bg-gradient-to-tr from-red-600/20 to-rose-600/10 border border-red-500/20 text-red-500 shadow-xl shadow-red-500/10">
            <Cpu className="w-6 h-6 animate-pulse" />
          </div>
          <div>
            <h2 className="text-base font-semibold">Sector Map & Cluster Integrity</h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Live physical chunk distribution across Cloudflare R2 buckets
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={handleScan}
            disabled={isScanning}
            className="px-4 py-2 bg-zinc-900 hover:bg-zinc-800 border border-white/10 rounded-xl text-xs font-semibold text-zinc-200 inline-flex items-center gap-2 transition-all hover:scale-105 cursor-pointer disabled:opacity-50"
          >
            <Activity className={`w-3.5 h-3.5 text-blue-400 ${isScanning ? "animate-spin" : ""}`} />
            {isScanning ? "Scanning..." : "Integrity Scan"}
          </button>
          <button
            onClick={handleHeal}
            disabled={isHealing}
            className="px-4 py-2 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-2 shadow-lg shadow-red-600/30 transition-all hover:scale-105 cursor-pointer disabled:opacity-50"
          >
            <Wrench className={`w-3.5 h-3.5 ${isHealing ? "animate-spin" : ""}`} />
            {isHealing ? "Healing..." : "Self-Heal Cluster"}
          </button>
        </div>
      </div>

      {/* Cluster Stats Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-zinc-950 border border-white/10 flex items-center justify-between">
          <div>
            <p className="text-[11px] text-zinc-500 uppercase tracking-wider font-semibold">Total Capacity</p>
            <p className="text-base font-bold text-white mt-1">{formatBytes(totalCapacity)}</p>
          </div>
          <HardDrive className="w-5 h-5 text-zinc-600" />
        </div>
        <div className="p-4 rounded-2xl bg-zinc-950 border border-white/10 flex items-center justify-between">
          <div>
            <p className="text-[11px] text-zinc-500 uppercase tracking-wider font-semibold">Cluster Space Used</p>
            <p className="text-base font-bold text-white mt-1">{formatBytes(totalUsed + totalReserved)}</p>
          </div>
          <Layers className="w-5 h-5 text-zinc-600" />
        </div>
        <div className="p-4 rounded-2xl bg-zinc-950 border border-white/10 flex items-center justify-between">
          <div>
            <p className="text-[11px] text-zinc-500 uppercase tracking-wider font-semibold">Active Chunks</p>
            <p className="text-base font-bold text-white mt-1">{totalOccupiedChunks}</p>
          </div>
          <ShieldCheck className="w-5 h-5 text-emerald-500" />
        </div>
        <div className="p-4 rounded-2xl bg-zinc-950 border border-white/10 flex items-center justify-between">
          <div>
            <p className="text-[11px] text-zinc-500 uppercase tracking-wider font-semibold">Corrupt / Damaged</p>
            <p className={`text-base font-bold mt-1 ${corruptChunksCount > 0 ? "text-red-400" : "text-zinc-400"}`}>
              {corruptChunksCount}
            </p>
          </div>
          {corruptChunksCount > 0 ? (
            <AlertTriangle className="w-5 h-5 text-red-500 animate-bounce" />
          ) : (
            <ShieldCheck className="w-5 h-5 text-zinc-600" />
          )}
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-5 px-4 text-xs text-zinc-400">
        <span className="flex items-center gap-2">
          <span className="w-3 h-3 rounded bg-zinc-900 border border-white/10" /> Free Sector
        </span>
        <span className="flex items-center gap-2">
          <span className="w-3 h-3 rounded bg-zinc-600" /> Used Sector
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
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {buckets.map((bucket) => {
          const usedPct = Math.round(((bucket.usedBytes + bucket.reservedBytes) / bucket.capacityBytes) * 100);
          return (
            <div
              key={bucket.id}
              className="p-5 rounded-3xl bg-zinc-950 border border-white/10 shadow-xl flex flex-col space-y-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-semibold text-white">{bucket.label}</h4>
                  <p className="text-[11px] text-zinc-400 font-mono mt-0.5">
                    {bucket.cloudAccountAlias} • {bucket.bucketName}
                  </p>
                </div>
                <span
                  className={`text-[10px] uppercase tracking-wider font-bold px-2 py-0.5 rounded-full ${
                    bucket.status === "active"
                      ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                      : "bg-red-500/10 text-red-400 border border-red-500/20"
                  }`}
                >
                  {bucket.status}
                </span>
              </div>

              {/* Progress bar */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>{formatBytes(bucket.usedBytes + bucket.reservedBytes)} used</span>
                  <span>{usedPct}% full</span>
                </div>
                <div className="w-full h-1.5 bg-zinc-900 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-red-600 to-rose-600 transition-all duration-500"
                    style={{ width: `${Math.min(usedPct, 100)}%` }}
                  />
                </div>
              </div>

              {/* Canvas Disk Sectors Grid */}
              <div className="relative p-2 rounded-2xl bg-black/60 border border-white/5 flex items-center justify-center overflow-hidden">
                <canvas
                  ref={(el) => {
                    if (el) canvasRefs.current.set(bucket.id, el);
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

      {/* Floating Tooltip */}
      {hoveredCell && (
        <div
          style={{
            position: "fixed",
            left: hoveredCell.x + 12,
            top: hoveredCell.y + 12,
            pointerEvents: "none",
          }}
          className="z-50 p-3 rounded-xl bg-zinc-900 border border-white/20 text-white shadow-2xl text-xs space-y-1"
        >
          <p className="font-semibold text-red-400">{hoveredCell.bucketLabel}</p>
          <p className="text-zinc-400 font-mono text-[11px]">Sector Slot #{hoveredCell.slot}</p>
          {hoveredCell.cell ? (
            <>
              <p className="text-zinc-200">
                State: <span className="font-semibold text-emerald-400">{hoveredCell.cell.state}</span> (
                {hoveredCell.cell.role})
              </p>
              {hoveredCell.cell.mine && (
                <p className="text-zinc-300">
                  File: <span className="text-white font-medium">{hoveredCell.cell.mine.name}</span> (chunk #
                  {hoveredCell.cell.mine.index})
                </p>
              )}
            </>
          ) : (
            <p className="text-zinc-500">Free unallocated sector</p>
          )}
        </div>
      )}
    </div>
  );
};
