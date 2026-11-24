"use client";

import React, { useState } from "react";
import {
  Cloud,
  Search,
  HardDrive,
  X,
  Menu,
  LogOut,
  Command,
  Sun,
  Moon,
  Timer,
  User,
} from "lucide-react";
import { StorageStats } from "@/lib/types";

interface NavbarProps {
  stats: StorageStats | null;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  onToggleSidebar?: () => void;
  onToggleMobileSidebar?: () => void;
  isSidebarOpen?: boolean;
  sessionRemainingSeconds?: number | null;
  onLogout: () => void;
  isDark: boolean;
  onToggleTheme: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onOpenSettings?: () => void;
  userProfile?: { name?: string; email?: string; role?: string } | null;
}

export const Navbar: React.FC<NavbarProps> = ({
  stats,
  searchQuery,
  setSearchQuery,
  onToggleSidebar,
  onToggleMobileSidebar,
  isSidebarOpen = true,
  sessionRemainingSeconds,
  onLogout,
  isDark,
  onToggleTheme,
  onOpenSettings,
  userProfile,
}) => {
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  const handleToggle = () => {
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      if (onToggleMobileSidebar) onToggleMobileSidebar();
      else if (onToggleSidebar) onToggleSidebar();
    } else {
      if (onToggleSidebar) onToggleSidebar();
      else if (onToggleMobileSidebar) onToggleMobileSidebar();
    }
  };

  return (
    <header className="sticky top-0 z-40 h-16 border-b border-black/[0.08] dark:border-white/[0.08] bg-white/80 dark:bg-black/90 backdrop-blur-2xl px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 sm:gap-6 transition-all duration-300">
      {/* Brand & Animated Hamburger Toggle */}
      <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-fit">
        <button
          onClick={handleToggle}
          className="p-2 -ml-1.5 text-slate-500 dark:text-slate-400 hover:text-red-500 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.05] transition-all duration-200 active:scale-90 cursor-pointer"
          title={isSidebarOpen ? "Close navigation (Ctrl+B)" : "Open navigation (Ctrl+B)"}
        >
          <Menu className={`w-5 h-5 transition-transform duration-300 ease-out ${isSidebarOpen ? "rotate-90 text-red-500" : "hover:text-red-500"}`} />
        </button>

        {/* Crimson Brand Icon matching Black Friday style */}
        <div className="relative group cursor-pointer flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-red-600 via-rose-600 to-red-500 shadow-lg shadow-red-500/25 ring-1 ring-white/20 transition-transform duration-300 hover:scale-105 active:scale-95">
          <Cloud className="w-5 h-5 text-white transition-transform duration-300 group-hover:rotate-12 group-hover:scale-110" />
          <div className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-red-400 ring-2 ring-white dark:ring-black shadow-sm shadow-red-500/50 animate-ping opacity-75" />
          <div className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-red-400 ring-2 ring-white dark:ring-black" />
        </div>

        <div>
          <h1 className="text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-1.5 select-none">
            <span className="transition-colors duration-200">Voyager</span>
            <span className="bg-gradient-to-r from-red-500 via-rose-500 to-red-600 bg-clip-text text-transparent font-extrabold animate-pulse">
              Drive
            </span>
          </h1>
        </div>
      </div>

      {/* Global Search Bar (Desktop) */}
      <div className="hidden md:flex flex-1 max-w-xl mx-auto">
        <div className="relative w-full group">
          <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400 dark:text-slate-500 group-focus-within:text-red-500 group-focus-within:scale-110 transition-all duration-200">
            <Search className="w-4 h-4" />
          </div>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search files, folders..."
            className="w-full pl-10 pr-20 py-2 text-xs sm:text-sm bg-slate-100/80 dark:bg-black/90 hover:bg-slate-100 dark:hover:bg-black text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 rounded-xl border border-black/[0.06] dark:border-white/[0.12] focus:border-red-500/70 focus:ring-4 focus:ring-red-500/15 outline-none transition-all duration-200 shadow-inner group-hover:border-red-500/20"
          />
          <div className="absolute inset-y-0 right-0 pr-3 flex items-center gap-1.5 pointer-events-none">
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="pointer-events-auto text-slate-400 hover:text-red-500 transition-colors p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/5 active:scale-90"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <span className="hidden lg:inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200 dark:bg-white/[0.06] border border-slate-300 dark:border-white/[0.1] text-[10px] font-mono text-slate-500 dark:text-slate-400">
                <Command className="w-2.5 h-2.5" /> K
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Search Overlay */}
      {mobileSearchOpen && (
        <div className="absolute inset-x-0 top-0 h-16 bg-white dark:bg-black px-4 flex items-center gap-2 z-50 md:hidden border-b border-black/[0.08] dark:border-white/[0.08] animate-in fade-in slide-in-from-top-2 duration-200">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search files..."
            autoFocus
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none"
          />
          <button
            onClick={() => {
              setSearchQuery("");
              setMobileSearchOpen(false);
            }}
            className="p-1.5 text-slate-400 hover:text-red-500 active:scale-90 transition-transform"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* Right Actions: Theme Toggle, Storage Quota Pill, Logout */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-fit">
        {/* Mobile Search Trigger */}
        <button
          onClick={() => setMobileSearchOpen(true)}
          className="p-2 text-slate-500 dark:text-slate-400 hover:text-red-500 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.05] md:hidden active:scale-90 transition-transform"
          title="Search"
        >
          <Search className="w-4 h-4" />
        </button>

        {/* Quick Storage Quota Pill (Large Screens) */}
        {stats && (
          <div className="hidden xl:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-black/90 border border-black/[0.06] dark:border-white/[0.12] text-xs text-slate-700 dark:text-slate-300 hover:border-red-500/20 transition-colors">
            <HardDrive className="w-3.5 h-3.5 text-red-500 animate-pulse" />
            <span className="font-mono text-[11px] font-medium">
              {stats.usedFormatted} / {stats.totalFormatted}
            </span>
            <div className="w-14 h-1.5 bg-slate-300 dark:bg-white/[0.1] rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-red-600 to-rose-500 rounded-full transition-all duration-700 ease-out"
                style={{
                  width: `${stats.totalBytes > 0 && stats.percentUsed > 0 ? Math.max(stats.percentUsed, 3) : 0}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* 10-Minute Auto-Logout Session Timer Pill */}
        {sessionRemainingSeconds !== null && sessionRemainingSeconds !== undefined && (
          <div
            className={`flex items-center gap-1 sm:gap-1.5 px-2 py-1 sm:px-2.5 sm:py-1.5 rounded-xl border text-[10px] sm:text-[11px] font-mono transition-all duration-300 ${
              sessionRemainingSeconds < 120
                ? "bg-red-500/15 border-red-500/40 text-red-500 animate-pulse"
                : "bg-slate-100/90 dark:bg-black/90 border-black/[0.06] dark:border-white/[0.12] text-slate-700 dark:text-slate-300"
            }`}
            title="Auto logout: Session securely expires after 10 minutes on all devices"
          >
            <Timer className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${sessionRemainingSeconds < 120 ? "text-red-500 animate-bounce" : "text-red-500"}`} />
            <span className="font-semibold">
              {`${String(Math.floor(sessionRemainingSeconds / 60)).padStart(2, "0")}:${String(
                sessionRemainingSeconds % 60
              ).padStart(2, "0")}`}
            </span>
          </div>
        )}

        {/* Dark / Light Theme Toggle Button with Circular Wave Transition */}
        <button
          onClick={onToggleTheme}
          data-theme-toggle="true"
          aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          className="p-2 text-slate-600 dark:text-slate-300 hover:text-red-500 dark:hover:text-red-400 rounded-xl hover:bg-red-500/10 border border-black/[0.06] dark:border-white/[0.12] dark:bg-black/60 transition-all duration-300 hover:scale-105 active:scale-90 cursor-pointer overflow-hidden relative shadow-sm"
          title={isDark ? "Switch to light mode" : "Switch to dark mode"}
        >
          <div className="relative w-4 h-4 flex items-center justify-center">
            <Sun
              className={`w-4 h-4 text-amber-400 absolute inset-0 transition-all duration-500 ease-[cubic-bezier(0.4,0,0.2,1)] ${
                isDark ? "rotate-0 scale-100 opacity-100" : "-rotate-90 scale-50 opacity-0 pointer-events-none"
              }`}
            />
            <Moon
              className={`w-4 h-4 text-slate-700 dark:text-slate-200 absolute inset-0 transition-all duration-500 ease-[cubic-bezier(0.4,0,0.2,1)] ${
                !isDark ? "rotate-0 scale-100 opacity-100" : "rotate-90 scale-50 opacity-0 pointer-events-none"
              }`}
            />
          </div>
        </button>

        {/* User Profile / Settings button */}
        {onOpenSettings && (
          <button
            onClick={onOpenSettings}
            className="p-2 text-slate-600 dark:text-slate-300 hover:text-red-500 dark:hover:text-red-400 rounded-xl hover:bg-red-500/10 border border-black/[0.06] dark:border-white/[0.12] dark:bg-black/60 transition-all duration-300 hover:scale-105 active:scale-90 cursor-pointer flex items-center gap-1.5"
            title={`Account Settings: ${userProfile?.name || userProfile?.email || "User"}`}
          >
            <User className="w-4 h-4" />
            {userProfile?.name && (
              <span className="hidden xl:inline text-xs font-semibold max-w-[100px] truncate">
                {userProfile.name}
              </span>
            )}
          </button>
        )}

        {/* Logout button */}
        <button
          onClick={onLogout}
          className="p-2 text-slate-500 dark:text-slate-400 hover:text-red-500 dark:hover:text-red-400 rounded-xl hover:bg-red-500/10 border border-transparent hover:border-red-500/20 transition-all duration-200 hover:scale-105 active:scale-90 cursor-pointer"
          title="Sign out"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
