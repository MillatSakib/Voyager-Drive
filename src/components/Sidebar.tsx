"use client";

import React, { useRef } from "react";
import {
  Image as ImageIcon,
  FileText,
  Film,
  Archive,
  Code2,
  Star,
  Plus,
  HardDrive,
  X,
  Layers,
  FolderPlus,
  Trash2,
  Cpu,
} from "lucide-react";
import { StorageStats } from "@/lib/types";

interface SidebarProps {
  currentCategory: string;
  onSelectCategory: (category: string) => void;
  onFilesSelected: (files: FileList) => void;
  onNewFolderClick?: () => void;
  stats: StorageStats | null;
  fileCounts: Record<string, number>;
  isMobileOpen: boolean;
  onCloseMobile: () => void;
  isDesktopOpen?: boolean;
  onToggleDesktop?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentCategory,
  onSelectCategory,
  onFilesSelected,
  onNewFolderClick,
  stats,
  fileCounts,
  isMobileOpen,
  onCloseMobile,
  isDesktopOpen = true,
  onToggleDesktop,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const navItems = [
    { id: "all", label: "All Files", icon: Layers, count: fileCounts["all"] || 0 },
    { id: "image", label: "Photos & Images", icon: ImageIcon, count: fileCounts["image"] || 0 },
    { id: "document", label: "Documents & PDFs", icon: FileText, count: fileCounts["document"] || 0 },
    { id: "media", label: "Videos & Audio", icon: Film, count: (fileCounts["video"] || 0) + (fileCounts["audio"] || 0) },
    { id: "archive", label: "Zip Archives", icon: Archive, count: fileCounts["archive"] || 0 },
    { id: "code", label: "Source Code & Config", icon: Code2, count: fileCounts["code"] || 0 },
    { id: "starred", label: "Starred Files", icon: Star, count: fileCounts["starred"] || 0 },
    { id: "trash", label: "Trash", icon: Trash2, count: fileCounts["trash"] || 0 },
    { id: "sector-map", label: "Sector Map", icon: Cpu, count: 0 },
  ];

  const content = (
    <div className="flex flex-col justify-between h-full p-4 select-none">
      <div className="space-y-6">
        {/* Mobile-only close button */}
        <div className="flex items-center justify-end md:hidden pb-1">
          <button
            onClick={onCloseMobile}
            className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-red-500 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:scale-90 transition-all cursor-pointer"
            title="Close menu"
          >
            <X className="w-5 h-5 transition-transform duration-200 hover:rotate-90" />
          </button>
        </div>

        {/* Primary Action Buttons: Upload Files + New Folder */}
        <div className="space-y-2">
          <input
            type="file"
            multiple
            ref={fileInputRef}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onFilesSelected(e.target.files);
                e.target.value = "";
                if (isMobileOpen) onCloseMobile();
              }
            }}
            className="hidden"
          />
          <button
            onClick={handleUploadClick}
            className="w-full relative group overflow-hidden rounded-2xl p-[1px] font-semibold text-xs sm:text-sm shadow-xl shadow-red-600/25 active:scale-[0.97] hover:-translate-y-0.5 transition-all duration-300 cursor-pointer"
          >
            {/* Shimmer Light Streak */}
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/20 to-transparent animate-shimmer pointer-events-none z-10" />
            
            <div className="relative flex items-center justify-center gap-2.5 py-3 px-4 rounded-[15px] bg-gradient-to-r from-red-600 via-rose-600 to-red-700 group-hover:from-red-500 group-hover:via-rose-500 group-hover:to-red-600 text-white transition-all shadow-md">
              <div className="p-1 rounded-lg bg-white/20 text-white transition-transform duration-300 group-hover:rotate-90 group-hover:scale-110">
                <Plus className="w-4 h-4 stroke-[2.5]" />
              </div>
              <span className="font-semibold tracking-wide">
                Upload Files
              </span>
            </div>
          </button>

          <button
            onClick={() => {
              onNewFolderClick?.();
              if (isMobileOpen) onCloseMobile();
            }}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-black dark:hover:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.12] text-slate-800 dark:text-slate-200 text-xs font-semibold transition-all hover:border-red-500/30 active:scale-[0.98] cursor-pointer"
          >
            <FolderPlus className="w-4 h-4 text-red-500" />
            <span>New Folder</span>
          </button>
        </div>

        {/* Category Navigation with Smooth Interactive Hover */}
        <div className="space-y-1">
          <p className="px-3 text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest mb-2.5">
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
                className={`group w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all duration-200 cursor-pointer ${
                  isActive
                    ? "bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/30 shadow-sm shadow-red-500/10 font-semibold translate-x-1"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/80 dark:hover:bg-white/[0.04] border border-transparent hover:translate-x-1"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Icon
                    className={`w-4 h-4 transition-transform duration-200 group-hover:scale-110 ${
                      isActive ? "text-red-600 dark:text-red-400" : "text-slate-400 dark:text-slate-500 group-hover:text-red-500"
                    }`}
                  />
                  <span>{item.label}</span>
                </div>
                {item.count > 0 && (
                  <span
                    className={`text-[11px] font-mono px-2 py-0.5 rounded-full transition-all duration-200 group-hover:scale-105 ${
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
      </div>

      {/* Storage Information Widget */}
      <div className="mt-auto pt-4 border-t border-black/[0.06] dark:border-white/[0.06]">
        <div className="p-3.5 rounded-2xl bg-slate-100/80 dark:bg-black/90 border border-black/[0.06] dark:border-white/[0.12] shadow-sm space-y-3 hover:border-red-500/30 transition-all duration-300 group">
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
              style={{ width: `${Math.max(stats?.percentUsed || 1, 3)}%` }}
            />
          </div>

          <div className="flex justify-between items-center text-[11px] text-slate-500 dark:text-slate-400 font-mono">
            <span>{stats?.usedFormatted || "0 B"} used</span>
            <span className="text-slate-700 dark:text-slate-300">10 GB total</span>
          </div>

          {/* R2 Cloud Status */}
          <div className="pt-2 border-t border-black/[0.04] dark:border-white/[0.06] flex items-center justify-between text-[10px]">
            <span className="text-slate-500 dark:text-slate-400">R2 Storage:</span>
            {stats?.isR2Configured ? (
              <span className="inline-flex items-center gap-1 font-semibold text-emerald-500">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Connected ({stats.bucketName})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-semibold text-amber-500" title="Missing R2_ACCESS_KEY_ID in .env.local">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                Demo Mode (Keys missing)
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar with Smooth Slide Collapse/Expand Animation */}
      <aside
        className={`hidden md:flex flex-col h-[calc(100vh-4rem)] bg-white/40 dark:bg-black/60 backdrop-blur-md shrink-0 border-r border-black/[0.06] dark:border-white/[0.06] will-change-[width,opacity] transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] overflow-hidden ${
          isDesktopOpen !== false
            ? "w-64 lg:w-72 opacity-100"
            : "w-0 border-r-0 opacity-0 pointer-events-none"
        }`}
      >
        <div
          className={`w-64 lg:w-72 h-full flex flex-col shrink-0 will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isDesktopOpen !== false ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          {content}
        </div>
      </aside>

      {/* Mobile Drawer with 100% Smooth GPU Slide & Fade Animations (Both Open & Close) */}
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
        {/* Drawer panel: smooth GPU transform from offscreen (-100%) to 0% */}
        <div
          className={`relative w-72 max-w-[82vw] h-full bg-white dark:bg-black border-r border-black/[0.08] dark:border-white/[0.12] z-10 shadow-2xl flex flex-col will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isMobileOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          {content}
        </div>
      </div>
    </>
  );
};
