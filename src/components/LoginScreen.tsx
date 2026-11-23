"use client";

import React, { useState } from "react";
import {
  Lock,
  Eye,
  EyeOff,
  ShieldCheck,
  ArrowRight,
  Loader2,
  KeyRound,
  Sparkles,
} from "lucide-react";
import { AnimatedBackground } from "@/components/AnimatedBackground";

interface LoginScreenProps {
  onLoginSuccess: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLoginSuccess }) => {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError("Please enter your password");
      triggerShake();
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        if (data.token) {
          localStorage.setItem("drive_token", data.token);
        }
        if (data.expiresAt) {
          localStorage.setItem("drive_token_expires_at", String(data.expiresAt));
        }
        onLoginSuccess();
      } else {
        setError(data.error || "Incorrect password! Please try again.");
        triggerShake();
      }
    } catch {
      setError("Failed to connect to server.");
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const triggerShake = () => {
    setShake(true);
    setTimeout(() => setShake(false), 500);
  };

  return (
    <div className="relative min-h-screen w-full flex items-center justify-center p-4 overflow-hidden bg-black select-none">
      {/* Live Interactive Animated Canvas Background */}
      <AnimatedBackground />

      {/* 3. Reference Image Graphic Accents (Red dot clusters & diagonal geometry) */}
      <div className="absolute top-12 left-12 hidden lg:flex flex-col gap-1.5 opacity-80 pointer-events-none animate-float-slow">
        <div className="grid grid-cols-5 gap-1.5">
          {Array.from({ length: 15 }).map((_, i) => (
            <div key={i} className="w-1.5 h-1.5 rounded-full bg-red-500/70" />
          ))}
        </div>
      </div>
      <div className="absolute bottom-12 right-12 hidden lg:flex flex-col gap-1.5 opacity-80 pointer-events-none animate-float-slow delay-1000">
        <div className="grid grid-cols-5 gap-1.5">
          {Array.from({ length: 15 }).map((_, i) => (
            <div key={i} className="w-1.5 h-1.5 rounded-full bg-red-500/70" />
          ))}
        </div>
      </div>
      {/* Subtle diagonal streak line */}
      <div className="absolute top-1/3 right-1/4 w-32 h-[1px] bg-gradient-to-r from-transparent via-red-500/40 to-transparent -rotate-45 pointer-events-none" />
      <div className="absolute bottom-1/3 left-1/4 w-24 h-[1px] bg-gradient-to-r from-transparent via-red-500/30 to-transparent -rotate-45 pointer-events-none" />

      {/* Main Glassmorphic Login Card */}
      <div
        className={`relative z-10 w-full max-w-md rounded-3xl bg-black/90 backdrop-blur-2xl border border-white/[0.12] p-8 sm:p-9 shadow-[0_0_60px_rgba(225,29,72,0.14)] transition-all duration-300 animate-in fade-in zoom-in-95 duration-300 ${
          shake ? "animate-shake" : ""
        }`}
      >
        {/* Top subtle sheen */}
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-500/40 to-transparent pointer-events-none" />

        {/* Glowing Top Pill Badge */}
        <div className="flex justify-center mb-6">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-red-500/10 border border-red-500/25 text-red-400 text-xs font-semibold shadow-inner tracking-wide transition-transform hover:scale-105">
            <ShieldCheck className="w-3.5 h-3.5 text-red-500 animate-pulse" />
            <span>Private Storage Vault</span>
          </div>
        </div>

        {/* Brand Header */}
        <div className="text-center space-y-2 mb-8">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-gradient-to-tr from-red-600 via-rose-600 to-red-500 flex items-center justify-center shadow-xl shadow-red-600/35 ring-1 ring-white/20 mb-4 transition-transform duration-300 hover:scale-110 active:scale-95 animate-glow-halo cursor-pointer">
            <Lock className="w-8 h-8 text-white transition-transform duration-300 hover:rotate-6" />
          </div>
          <h1 className="text-2xl font-black tracking-tight text-white flex items-center justify-center gap-2">
            <span>Seyam</span>
            <span className="bg-gradient-to-r from-red-500 via-rose-500 to-red-600 bg-clip-text text-transparent font-extrabold animate-pulse">
              Drive
            </span>
          </h1>
          <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed">
            Enter your vault password to access your cloud files
          </p>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} autoComplete="off" className="space-y-5">
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider">
              Vault Access Password
            </label>
            <div className="relative group">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500 group-focus-within:text-red-500 group-focus-within:scale-110 transition-all">
                <KeyRound className="w-4 h-4" />
              </div>
              <input
                type={showPassword ? "text" : "password"}
                name="vault_access_code"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Enter password..."
                autoFocus
                className="w-full pl-10 pr-11 py-3 text-sm bg-black hover:bg-black/90 text-white placeholder-slate-500 rounded-xl border border-white/[0.12] focus:border-red-500 focus:ring-4 focus:ring-red-500/20 outline-none transition-all duration-200 shadow-inner group-hover:border-white/20"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-white transition-transform active:scale-90"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
            {error && (
              <p className="text-xs font-medium text-red-400 animate-in fade-in duration-200">
                {error}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="relative overflow-hidden w-full py-3.5 px-4 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-red-600 via-rose-600 to-red-700 hover:from-red-500 hover:to-rose-600 active:scale-[0.98] transition-all duration-200 shadow-lg shadow-red-600/35 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ring-1 ring-white/10 group"
          >
            {/* Shimmer sweep */}
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/25 to-transparent animate-shimmer pointer-events-none" />

            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Authenticating...</span>
              </>
            ) : (
              <>
                <span>Unlock Vault</span>
                <ArrowRight className="w-4 h-4 stroke-[2.5] transition-transform duration-200 group-hover:translate-x-1" />
              </>
            )}
          </button>
        </form>

        {/* Security badge footer */}
        <div className="mt-6 pt-5 border-t border-white/[0.06] flex items-center justify-center gap-2 text-[11px] text-slate-500">
          <Sparkles className="w-3.5 h-3.5 text-red-500/70 animate-pulse" />
          <span>Encrypted Cloud Storage</span>
        </div>
      </div>
    </div>
  );
};
