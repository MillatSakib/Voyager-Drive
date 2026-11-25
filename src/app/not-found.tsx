"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Cloud, FileQuestion, Home, ArrowLeft, Sun, Moon } from "lucide-react";
import { AnimatedBackground } from "@/components/AnimatedBackground";

export default function NotFoundPage() {
  const router = useRouter();
  const [isDark, setIsDark] = useState(true);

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

  const handleToggleTheme = () => {
    const nextDark = !document.documentElement.classList.contains("dark");
    if (nextDark) {
      document.documentElement.classList.add("dark");
      localStorage.setItem("custom_drive_theme", "dark");
      localStorage.setItem("seyam_drive_theme", "dark");
    } else {
      document.documentElement.classList.remove("dark");
      localStorage.setItem("custom_drive_theme", "light");
      localStorage.setItem("seyam_drive_theme", "light");
    }
    setIsDark(nextDark);
  };

  return (
    <div className="relative min-h-screen w-full flex flex-col bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 font-sans overflow-hidden select-none">
      <AnimatedBackground />

      {/* Top Header */}
      <header className="relative z-20 h-16 border-b border-black/[0.08] dark:border-white/[0.08] px-4 sm:px-6 flex items-center justify-between bg-white/80 dark:bg-black/80 backdrop-blur-xl">
        <Link href="/" className="flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-red-600 via-rose-600 to-red-700 text-white flex items-center justify-center shadow-lg shadow-red-600/30 border border-red-500/30">
            <Cloud className="w-4 h-4 fill-white/10" />
          </div>
          <div className="flex items-baseline gap-1">
            <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-white">
              Voyager
            </span>
            <span className="text-sm font-semibold text-red-600 dark:text-red-500">
              Drive
            </span>
          </div>
        </Link>

        <button
          type="button"
          onClick={handleToggleTheme}
          aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          className="p-2 text-slate-600 dark:text-slate-300 hover:text-red-500 dark:hover:text-red-400 rounded-xl hover:bg-red-500/10 border border-black/[0.06] dark:border-white/[0.12] bg-white/80 dark:bg-black/60 transition-all duration-300 hover:scale-105 active:scale-90 cursor-pointer shadow-sm"
          title={isDark ? "Switch to light mode" : "Switch to dark mode"}
        >
          <div className="relative w-4 h-4 flex items-center justify-center">
            <Sun
              className={`w-4 h-4 text-amber-400 absolute inset-0 transition-all duration-500 ${
                isDark ? "rotate-0 scale-100 opacity-100" : "-rotate-90 scale-50 opacity-0 pointer-events-none"
              }`}
            />
            <Moon
              className={`w-4 h-4 text-slate-700 dark:text-slate-200 absolute inset-0 transition-all duration-500 ${
                !isDark ? "rotate-0 scale-100 opacity-100" : "rotate-90 scale-50 opacity-0 pointer-events-none"
              }`}
            />
          </div>
        </button>
      </header>

      {/* Center 404 Card */}
      <main className="relative z-10 flex-1 flex items-center justify-center p-4">
        <div className="relative w-full max-w-md p-8 sm:p-10 rounded-3xl bg-white/95 dark:bg-zinc-950/90 backdrop-blur-2xl border border-slate-200 dark:border-white/[0.12] text-center space-y-6 shadow-[0_10px_40px_rgba(0,0,0,0.06)] dark:shadow-[0_0_60px_rgba(225,29,72,0.14)] animate-in fade-in zoom-in-95 duration-300">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-red-600/20 to-rose-600/10 border border-red-500/30 text-red-500 flex items-center justify-center shadow-lg shadow-red-600/10">
              <FileQuestion className="w-7 h-7" />
            </div>
            <span className="px-3 py-1 rounded-full text-[11px] font-mono font-bold tracking-widest uppercase bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20">
              Error 404
            </span>
          </div>

          <div className="space-y-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Page Not Found
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 leading-relaxed">
              The page or route you requested does not exist or may have been moved.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => router.back()}
              className="w-full sm:w-auto flex-1 py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-slate-200 dark:border-white/10 text-slate-700 dark:text-zinc-200 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Go Back</span>
            </button>
            <Link
              href="/"
              className="w-full sm:w-auto flex-1 py-2.5 px-4 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-xs font-semibold shadow-lg shadow-red-600/30 inline-flex items-center justify-center gap-2 transition-all hover:scale-[1.02] active:scale-[0.98]"
            >
              <Home className="w-4 h-4" />
              <span>Back to Drive</span>
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
