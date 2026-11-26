"use client";

import React from "react";
import {
  Image as ImageIcon,
  FileText,
  Film,
  Archive,
  Code2,
  Star,
  HardDrive,
  X,
  Layers,
  Trash2,
  Cpu,
  Share2,
  Plus,
} from "lucide-react";
import { StorageStats } from "@/lib/types";

interface SidebarProps {
  currentCategory: string;
  onSelectCategory: (category: string) => void;
  stats: StorageStats | null;
  fileCounts: Record<string, number>;
  isMobileOpen: boolean;
  onCloseMobile: () => void;
  isDesktopOpen?: boolean;
  onToggleDesktop?: () => void;
  onAddBucket?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentCategory,
  onSelectCategory,
  stats,
  fileCounts,
  isMobileOpen,
  onCloseMobile,
  isDesktopOpen = true,
  onAddBucket,
}) => {

  const navItems = [
    { id: "all", label: "All Files", icon: Layers, count: fileCounts["all"] || 0 },
    { id: "shared", label: "Shared with Me", icon: Share2, count: fileCounts["shared"] || 0 },
    { id: "image", label: "Photos & Images", icon: ImageIcon, count: fileCounts["image"] || 0 },
    { id: "document", label: "Documents & PDFs", icon: FileText, count: fileCounts["document"] || 0 },
    { id: "media", label: "Videos & Audio", icon: Film, count: fileCounts["media"] !== undefined ? fileCounts["media"] : ((fileCounts["video"] || 0) + (fileCounts["audio"] || 0)) },
    { id: "archive", label: "Zip Archives", icon: Archive, count: fileCounts["archive"] || 0 },
    { id: "code", label: "Source Code & Config", icon: Code2, count: fileCounts["code"] || 0 },
    { id: "starred", label: "Starred Files", icon: Star, count: fileCounts["starred"] || 0 },
    { id: "trash", label: "Trash", icon: Trash2, count: fileCounts["trash"] || 0 },
    { id: "sector-map", label: "Sector Map", icon: Cpu, count: 0 },
  ];

  const content = (
    <div className="flex flex-col h-full select-none overflow-hidden bg-white/60 dark:bg-black/90">
      {/* 1. Mobile Drawer Header (Only visible on mobile screens) */}
      <div className="p-3.5 sm:p-4 pb-2.5 shrink-0 md:hidden border-b border-black/[0.06] dark:border-white/[0.08]">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-red-500 uppercase tracking-wider">Navigation</span>
          <button
            onClick={onCloseMobile}
            className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-red-500 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:scale-90 transition-all cursor-pointer"
            title="Close menu"
          >
            <X className="w-5 h-5 transition-transform duration-200 hover:rotate-90" />
          </button>
        </div>
      </div>

      {/* 2. MIDDLE SCROLLABLE SECTION: Categories */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 sm:px-4 py-2 space-y-1">
        <p className="px-3 text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest mb-1.5 sticky top-0 bg-white/90 dark:bg-black/95 backdrop-blur-md py-1 z-10">
          Categories
        </p>
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = currentCategory === item.id;
          return (
            <button
              key={item.id}
              onClick={() => {
                onSelectCategory(item.id);
                if (isMobileOpen) onCloseMobile();
              }}
              className={`group w-full flex items-center justify-between px-3.5 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all duration-200 cursor-pointer ${
                isActive
                  ? "bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/30 shadow-sm shadow-red-500/10 font-semibold translate-x-1"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/80 dark:hover:bg-white/[0.04] border border-transparent hover:translate-x-1"
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 transition-transform duration-200 group-hover:scale-110 ${
                    isActive ? "text-red-600 dark:text-red-400" : "text-slate-400 dark:text-slate-500 group-hover:text-red-500"
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </div>
              {item.count > 0 && (
                <span
                  className={`text-[11px] font-mono px-2 py-0.5 rounded-full shrink-0 transition-all duration-200 group-hover:scale-105 ${
                    isActive
                      ? "bg-red-500/20 text-red-600 dark:text-red-300 font-semibold shadow-sm"
                      : "bg-slate-200/70 dark:bg-white/[0.06] text-slate-600 dark:text-slate-400"
                  }`}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 3. BOTTOM FIXED SECTION: Storage Information Widget */}
      <div className="p-3.5 sm:p-4 pt-3 shrink-0 border-t border-black/[0.06] dark:border-white/[0.08] bg-white/80 dark:bg-black/95 backdrop-blur-md">
        <div className="p-3 sm:p-3.5 rounded-2xl bg-slate-100/90 dark:bg-zinc-950/90 border border-black/[0.06] dark:border-white/[0.12] shadow-sm space-y-2.5 sm:space-y-3 hover:border-red-500/30 transition-all duration-300 group">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-red-500/10 text-red-500 border border-red-500/20 group-hover:scale-110 transition-transform">
                <HardDrive className="w-3.5 h-3.5" />
              </div>
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Storage
              </span>
            </div>
            <span className="text-xs font-mono font-bold text-red-600 dark:text-red-400">
              {stats ? `${stats.percentUsed}%` : "0%"}
            </span>
          </div>

          {/* Animated Gradient Progress bar */}
          <div className="w-full bg-slate-200 dark:bg-white/[0.1] h-1.5 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-red-600 via-rose-500 to-red-400 rounded-full transition-all duration-1000 ease-out shadow-sm shadow-red-500/40"
              style={{
                width: `${stats && stats.totalBytes > 0 && stats.percentUsed > 0 ? Math.max(stats.percentUsed, 2) : 0}%`,
              }}
            />
          </div>

          <div className="flex justify-between items-center text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 font-mono">
            <span>{stats?.usedFormatted || "0 B"} used</span>
            <span className="text-slate-700 dark:text-slate-300">
              {stats?.totalFormatted || "0 B"} total
            </span>
          </div>

          {/* R2 Cloud Status */}
          <div className="pt-2 border-t border-black/[0.04] dark:border-white/[0.06] flex items-center justify-between text-[10px]">
            <span className="text-slate-500 dark:text-slate-400">R2 Storage:</span>
            {!stats ? (
              <span className="inline-flex items-center gap-1 font-semibold text-zinc-400">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
                Loading...
              </span>
            ) : (stats.activeBucketsCount ?? stats.bucketsCount ?? 0) > 0 ? (
              (stats.offlineBucketsCount ?? 0) > 0 || (stats.readonlyBucketsCount ?? 0) > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    onSelectCategory("sector-map");
                    if (isMobileOpen) onCloseMobile();
                  }}
                  title="Some buckets are offline or read-only — click to open Sector Map"
                  className="inline-flex items-center gap-1 font-semibold text-amber-500 hover:underline truncate ml-1 cursor-pointer"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
                  <span className="truncate">{stats.bucketName}</span>
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-500 truncate ml-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                  <span className="truncate">Connected ({stats.bucketName})</span>
                </span>
              )
            ) : (stats.bucketsCount ?? 0) > 0 ? (
              <button
                type="button"
                onClick={() => {
                  onSelectCategory("sector-map");
                  if (isMobileOpen) onCloseMobile();
                }}
                title="Buckets are offline or read-only — click to test connection in Sector Map"
                className="inline-flex items-center gap-1 font-semibold text-red-500 hover:underline truncate ml-1 cursor-pointer"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                <span className="truncate">{stats.bucketName}</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 font-semibold text-zinc-400" title="No storage buckets connected yet">
                <span className="w-1.5 h-1.5 rounded-full bg-zinc-500 shrink-0" />
                No Buckets Connected
              </span>
            )}
          </div>

          {onAddBucket && (
            <button
              type="button"
              onClick={() => {
                onAddBucket();
                if (isMobileOpen) onCloseMobile();
              }}
              className={`w-full py-1.5 px-2.5 rounded-xl text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                stats && (stats.bucketsCount ?? 0) === 0
                  ? "bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white shadow-md shadow-red-600/25"
                  : "bg-white dark:bg-white/5 hover:bg-red-500/10 text-slate-700 dark:text-zinc-300 hover:text-red-600 dark:hover:text-red-400 border border-black/[0.06] dark:border-white/10"
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{stats && (stats.bucketsCount ?? 0) === 0 ? "Add R2 Storage" : "Add Storage Bucket"}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop & Laptop Sidebar with Smooth Slide Collapse/Expand Animation */}
      <aside
        className={`hidden md:flex flex-col h-[calc(100vh-4rem)] bg-white/40 dark:bg-black/60 backdrop-blur-md shrink-0 border-r border-black/[0.06] dark:border-white/[0.06] will-change-[width,opacity] transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] overflow-hidden ${
          isDesktopOpen !== false
            ? "w-60 lg:w-64 xl:w-72 opacity-100"
            : "w-0 border-r-0 opacity-0 pointer-events-none"
        }`}
      >
        <div
          className={`w-60 lg:w-64 xl:w-72 h-full flex flex-col shrink-0 will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isDesktopOpen !== false ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          {content}
        </div>
      </aside>

      {/* Mobile & Small Tablet Drawer with Smooth GPU Slide & Fade Animations */}
      <div
        className={`fixed inset-0 z-50 md:hidden ${
          isMobileOpen ? "pointer-events-auto" : "pointer-events-none"
        }`}
        aria-hidden={!isMobileOpen}
      >
        {/* Backdrop: smooth fade in on open, fade out on close */}
        <div
          className={`fixed inset-0 bg-black/80 backdrop-blur-md will-change-[opacity] transition-opacity duration-300 ease-in-out ${
            isMobileOpen ? "opacity-100" : "opacity-0"
          }`}
          onClick={onCloseMobile}
        />
        {/* Drawer panel */}
        <div
          className={`relative w-72 sm:w-80 max-w-[85vw] h-full bg-white dark:bg-black border-r border-black/[0.08] dark:border-white/[0.12] z-10 shadow-2xl flex flex-col will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isMobileOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          {content}
        </div>
      </div>
    </>
  );
};
