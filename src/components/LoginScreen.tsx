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
  Mail,
  Sparkles,
} from "lucide-react";
import { AnimatedBackground } from "@/components/AnimatedBackground";

interface LoginScreenProps {
  onLoginSuccess: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLoginSuccess }) => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(false);

  // 2FA state
  const [mfaRequired, setMfaRequired] = useState(false);
  const [challengeToken, setChallengeToken] = useState("");
  const [totpCode, setTotpCode] = useState("");

  const triggerShake = () => {
    setShake(true);
    setTimeout(() => setShake(false), 500);
  };

  const handleInitialLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setError("Please enter your email and password");
      triggerShake();
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      const data = await res.json();
      if (res.ok && data.ok) {
        if (data.mfaRequired) {
          setMfaRequired(true);
          setChallengeToken(data.challengeToken);
        } else {
          onLoginSuccess();
        }
      } else {
        setError(data.error || "Invalid email or password");
        triggerShake();
      }
    } catch {
      setError("Failed to connect to authentication server.");
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!totpCode || totpCode.trim().length < 6) {
      setError("Please enter your 6-digit code or recovery code");
      triggerShake();
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/totp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeToken,
          code: totpCode.trim(),
        }),
      });

      const data = await res.json();
      if (res.ok && data.ok) {
        onLoginSuccess();
      } else {
        setError(data.error || "Invalid verification code");
        triggerShake();
      }
    } catch {
      setError("Verification request failed.");
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full flex items-center justify-center p-4 overflow-hidden bg-black select-none">
      <AnimatedBackground />

      {/* Accents */}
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

      <div
        className={`relative z-10 w-full max-w-md rounded-3xl bg-black/90 backdrop-blur-2xl border border-white/[0.12] p-8 sm:p-9 shadow-[0_0_60px_rgba(225,29,72,0.14)] transition-all duration-300 animate-in fade-in zoom-in-95 duration-300 ${
          shake ? "animate-shake" : ""
        }`}
      >
        {/* Glow orb */}
        <div className="absolute -top-16 -right-16 w-32 h-32 rounded-full bg-red-600/30 blur-3xl pointer-events-none" />

        {!mfaRequired ? (
          // Email + Password Screen
          <form onSubmit={handleInitialLogin} className="space-y-6">
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="relative p-3.5 rounded-2xl bg-gradient-to-tr from-red-600 to-rose-600 text-white shadow-xl shadow-red-600/30">
                <Lock className="w-6 h-6 stroke-[2.5]" />
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white mt-2">
                Custom Drive
              </h2>
              <p className="text-xs sm:text-sm text-zinc-400">
                Encrypted multi-bucket storage system
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs text-center font-medium">
                {error}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-zinc-400 block mb-1.5">
                  Email Address
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-zinc-500 pointer-events-none">
                    <Mail className="w-4 h-4" />
                  </div>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="user@example.com"
                    className="w-full pl-10 pr-4 py-2.5 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-zinc-400 block mb-1.5">
                  Password
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-zinc-500 pointer-events-none">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full pl-10 pr-10 py-2.5 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 text-zinc-500 hover:text-zinc-300"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 bg-gradient-to-r from-red-600 via-rose-600 to-red-600 hover:from-red-500 hover:to-rose-500 text-white font-semibold text-sm rounded-xl shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <span>Sign In</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>
        ) : (
          // 2FA Verification Screen
          <form onSubmit={handleMfaVerify} className="space-y-6">
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="p-3.5 rounded-2xl bg-gradient-to-tr from-amber-500/20 to-orange-500/10 text-amber-500 border border-amber-500/30">
                <ShieldCheck className="w-6 h-6 stroke-[2.5]" />
              </div>
              <h2 className="text-xl font-bold tracking-tight text-white mt-2">
                Two-Factor Authentication
              </h2>
              <p className="text-xs text-zinc-400">
                Enter the 6-digit authenticator code or recovery code
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs text-center font-medium">
                {error}
              </div>
            )}

            <div>
              <input
                type="text"
                autoFocus
                placeholder="000000"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                className="w-full py-3 px-4 bg-zinc-950 border border-white/10 rounded-xl text-center text-xl font-mono tracking-widest text-white focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setMfaRequired(false);
                  setTotpCode("");
                }}
                className="w-1/3 py-2.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 rounded-xl text-xs font-semibold transition-colors"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={loading}
                className="flex-1 py-2.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Verify & Continue"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
