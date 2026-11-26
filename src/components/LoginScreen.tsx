"use client";

import React, { useState, useEffect } from "react";
import {
  Lock,
  Eye,
  EyeOff,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  Loader2,
  KeyRound,
  Mail,
  RefreshCw,
  CheckCircle2,
  Sun,
  Moon,
  User,
  UserPlus,
} from "lucide-react";
import { AnimatedBackground } from "@/components/AnimatedBackground";

interface LoginScreenProps {
  onLoginSuccess: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLoginSuccess }) => {
  const [authMode, setAuthMode] = useState<"login" | "signup" | "forgot">("login");

  // Login state
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(false);

  // Forgot password state
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotSuccess, setForgotSuccess] = useState<string | null>(null);

  // Sign up state
  const [signupName, setSignupName] = useState("");
  const [signupEmail, setSignupEmail] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [signupConfirmPassword, setSignupConfirmPassword] = useState("");
  const [showSignupPassword, setShowSignupPassword] = useState(false);
  const [signupVerificationToken, setSignupVerificationToken] = useState<string | null>(null);
  const [signupCode, setSignupCode] = useState("");

  // 2FA state
  const [mfaRequired, setMfaRequired] = useState(false);
  const [challengeToken, setChallengeToken] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [userEmail, setUserEmail] = useState("");
  const [resending, setResending] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendSuccess, setResendSuccess] = useState<string | null>(null);

  // Support deep linking via ?mode=signup
  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("mode") === "signup") {
        setAuthMode("signup");
      }
    }
  }, []);

  // Theme state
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

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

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
          setUserEmail(data.email || email.trim());
          setResendSuccess(null);
          setResendCooldown(30);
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

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || resending) return;
    setResending(true);
    setResendSuccess(null);
    setError(null);

    try {
      const res = await fetch("/api/auth/login/resend-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeToken }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setResendSuccess("A new 6-digit code has been sent to your email!");
        setResendCooldown(30);
      } else {
        setError(data.error || "Failed to resend code");
        triggerShake();
      }
    } catch {
      setError("Failed to connect to authentication server.");
      triggerShake();
    } finally {
      setResending(false);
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

  const switchAuthMode = (nextMode: "login" | "signup" | "forgot") => {
    setAuthMode(nextMode);
    setError(null);
    setResendSuccess(null);
    setForgotSuccess(null);
    setMfaRequired(false);
    setSignupVerificationToken(null);
    setSignupCode("");
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedEmail = forgotEmail.trim();
    if (!cleanedEmail) {
      setError("Please enter your email address");
      triggerShake();
      return;
    }

    setLoading(true);
    setError(null);
    setForgotSuccess(null);

    try {
      const res = await fetch("/api/auth/password/forgot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanedEmail }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setForgotSuccess(
          data.message ||
            "If an account exists with this email, a password reset link has been sent."
        );
      } else {
        setError(data.error || "Could not process password reset request");
        triggerShake();
      }
    } catch {
      setError("Failed to connect to authentication server.");
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const handleSignupRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signupName.trim() || !signupEmail.trim() || !signupPassword) {
      setError("Please fill in your name, email, and password");
      triggerShake();
      return;
    }
    if (signupPassword.length < 8) {
      setError("Password must be at least 8 characters long");
      triggerShake();
      return;
    }
    if (signupPassword !== signupConfirmPassword) {
      setError("Passwords do not match");
      triggerShake();
      return;
    }

    setLoading(true);
    setError(null);
    setResendSuccess(null);

    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: signupName.trim(),
          email: signupEmail.trim(),
          password: signupPassword,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setSignupVerificationToken(data.verificationToken);
        setSignupEmail(data.email || signupEmail.trim());
        setSignupCode("");
        setResendCooldown(30);
      } else {
        setError(data.error || "Could not start registration");
        triggerShake();
      }
    } catch {
      setError("Failed to connect to authentication server.");
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const handleSignupResend = async () => {
    if (!signupVerificationToken || resendCooldown > 0 || resending) return;
    setResending(true);
    setResendSuccess(null);
    setError(null);

    try {
      const res = await fetch("/api/auth/signup/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verificationToken: signupVerificationToken }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setResendSuccess("A new 6-digit verification code has been sent to your email!");
        setResendCooldown(30);
      } else {
        setError(data.error || "Failed to resend verification code");
        triggerShake();
      }
    } catch {
      setError("Failed to connect to authentication server.");
      triggerShake();
    } finally {
      setResending(false);
    }
  };

  const handleSignupVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signupVerificationToken) return;
    const cleaned = signupCode.trim();
    if (!/^\d{6}$/.test(cleaned)) {
      setError("Please enter the 6-digit verification code sent to your email");
      triggerShake();
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/signup/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          verificationToken: signupVerificationToken,
          code: cleaned,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        onLoginSuccess();
      } else {
        setError(data.error || "Invalid or expired verification code");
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
    <div className="relative min-h-screen w-full flex items-center justify-center p-4 overflow-hidden bg-slate-50 dark:bg-black text-slate-900 dark:text-white select-none">
      <AnimatedBackground />

      {/* Top right Theme Toggle */}
      <div className="absolute top-4 right-4 sm:top-6 sm:right-6 z-20">
        <button
          onClick={handleToggleTheme}
          aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          className="p-2.5 rounded-2xl bg-white/80 dark:bg-black/80 hover:bg-white dark:hover:bg-zinc-900 border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:text-red-500 dark:hover:text-red-400 shadow-md backdrop-blur-md transition-all duration-300 hover:scale-105 active:scale-95 cursor-pointer"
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
      </div>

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
        className={`relative z-10 w-full max-w-md rounded-3xl bg-white/95 dark:bg-black/90 backdrop-blur-2xl border border-slate-200 dark:border-white/[0.12] p-8 sm:p-9 shadow-[0_10px_40px_rgba(0,0,0,0.06)] dark:shadow-[0_0_60px_rgba(225,29,72,0.14)] transition-all duration-300 animate-in fade-in zoom-in-95 duration-300 ${
          shake ? "animate-shake" : ""
        }`}
      >
        {/* Glow orb */}
        <div className="absolute -top-16 -right-16 w-32 h-32 rounded-full bg-red-600/20 blur-3xl pointer-events-none" />

        {authMode === "signup" && signupVerificationToken ? (
          // Sign Up Email OTP Verification Screen
          <form onSubmit={handleSignupVerify} className="space-y-6">
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="p-3.5 rounded-2xl bg-gradient-to-tr from-red-600/20 to-rose-500/10 text-red-500 border border-red-500/30">
                <ShieldCheck className="w-6 h-6 stroke-[2.5]" />
              </div>
              <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white mt-2">
                Verify Your Email
              </h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Enter the 6-digit verification code we sent to
              </p>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs font-mono text-slate-800 dark:text-zinc-200">
                <Mail className="w-3.5 h-3.5 text-red-500" />
                <span>{signupEmail}</span>
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs text-center font-medium">
                {error}
              </div>
            )}

            {resendSuccess && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs text-center font-medium flex items-center justify-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                <span>{resendSuccess}</span>
              </div>
            )}

            <div>
              <input
                type="text"
                inputMode="numeric"
                autoFocus
                placeholder="000000"
                maxLength={6}
                value={signupCode}
                onChange={(e) => setSignupCode(e.target.value.replace(/\D/g, ""))}
                className="w-full py-3 px-4 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-center text-xl font-mono tracking-widest text-slate-900 dark:text-white focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
              />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400 px-1">
              <span>Didn&apos;t get the email?</span>
              <button
                type="button"
                onClick={handleSignupResend}
                disabled={resending || resendCooldown > 0}
                className="text-red-600 dark:text-red-400 hover:text-red-500 dark:hover:text-red-300 font-medium disabled:opacity-50 disabled:hover:text-slate-400 dark:disabled:hover:text-zinc-500 cursor-pointer transition-colors"
              >
                {resending ? (
                  <span className="inline-flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" /> Sending...
                  </span>
                ) : resendCooldown > 0 ? (
                  `Resend in ${resendCooldown}s`
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <RefreshCw className="w-3 h-3" /> Resend Code
                  </span>
                )}
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={loading || resending}
                onClick={() => {
                  setSignupVerificationToken(null);
                  setSignupCode("");
                  setError(null);
                  setResendSuccess(null);
                }}
                className="w-1/3 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:text-zinc-300 border border-slate-200 dark:border-transparent rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={loading || signupCode.length !== 6}
                className="flex-1 py-2.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Verifying...</span>
                  </>
                ) : (
                  <span>Verify &amp; Create Account</span>
                )}
              </button>
            </div>
          </form>
        ) : authMode === "signup" ? (
          // Public Sign Up Screen
          <form onSubmit={handleSignupRequest} className="space-y-5">
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="relative p-3.5 rounded-2xl bg-gradient-to-tr from-red-600 to-rose-600 text-white shadow-xl shadow-red-600/30">
                <UserPlus className="w-6 h-6 stroke-[2.2]" />
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-2">
                Create Your Account
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400">
                Sign up and connect your own Cloudflare R2 storage
              </p>
            </div>

            {/* Mode Switcher */}
            <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-white/10">
              <button
                type="button"
                onClick={() => switchAuthMode("login")}
                className="py-1.5 text-xs font-semibold rounded-lg text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
              >
                Sign In
              </button>
              <button
                type="button"
                className="py-1.5 text-xs font-semibold rounded-lg bg-white dark:bg-zinc-950 text-red-600 dark:text-red-400 shadow-sm border border-slate-200 dark:border-white/10 cursor-default"
              >
                Sign Up
              </button>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs text-center font-medium">
                {error}
              </div>
            )}

            <div className="space-y-3.5">
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1.5">
                  Full Name
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-slate-400 dark:text-zinc-500 pointer-events-none">
                    <User className="w-4 h-4" />
                  </div>
                  <input
                    type="text"
                    required
                    value={signupName}
                    onChange={(e) => setSignupName(e.target.value)}
                    placeholder="Your name"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1.5">
                  Email Address
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-slate-400 dark:text-zinc-500 pointer-events-none">
                    <Mail className="w-4 h-4" />
                  </div>
                  <input
                    type="email"
                    required
                    value={signupEmail}
                    onChange={(e) => setSignupEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1.5">
                  Password (&ge;8 chars)
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-slate-400 dark:text-zinc-500 pointer-events-none">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <input
                    type={showSignupPassword ? "text" : "password"}
                    required
                    value={signupPassword}
                    onChange={(e) => setSignupPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full pl-10 pr-10 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSignupPassword(!showSignupPassword)}
                    className="absolute right-3 text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-300 cursor-pointer"
                  >
                    {showSignupPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1.5">
                  Confirm Password
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-slate-400 dark:text-zinc-500 pointer-events-none">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <input
                    type={showSignupPassword ? "text" : "password"}
                    required
                    value={signupConfirmPassword}
                    onChange={(e) => setSignupConfirmPassword(e.target.value)}
                    placeholder="Re-enter your password"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 bg-gradient-to-r from-red-600 via-rose-600 to-red-600 hover:from-red-500 hover:to-rose-500 text-white font-semibold text-sm rounded-xl shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Creating Account...</span>
                </>
              ) : (
                <>
                  <span>Send Verification Code</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>

            <p className="text-center text-xs text-slate-500 dark:text-zinc-400">
              Already have an account?{" "}
              <button
                type="button"
                onClick={() => switchAuthMode("login")}
                className="text-red-600 dark:text-red-400 font-semibold hover:underline cursor-pointer"
              >
                Sign In
              </button>
            </p>
          </form>
        ) : authMode === "forgot" ? (
          // Forgot Password Screen
          <form onSubmit={handleForgotPassword} className="space-y-5">
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="relative p-3.5 rounded-2xl bg-gradient-to-tr from-red-600 to-rose-600 text-white shadow-xl shadow-red-600/30">
                <KeyRound className="w-6 h-6 stroke-[2.3]" />
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-2">
                Forgot Password
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400">
                Enter your account email and we&apos;ll send a reset link
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs text-center font-medium">
                {error}
              </div>
            )}

            {forgotSuccess ? (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs text-center font-medium space-y-1.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-500 mx-auto" />
                  <p>{forgotSuccess}</p>
                </div>
                <button
                  type="button"
                  onClick={() => switchAuthMode("login")}
                  className="w-full py-3 px-4 bg-gradient-to-r from-red-600 via-rose-600 to-red-600 hover:from-red-500 hover:to-rose-500 text-white font-semibold text-sm rounded-xl shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] active:scale-[0.98] inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Sign In</span>
                </button>
              </div>
            ) : (
              <>
                <div>
                  <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1.5">
                    Email Address
                  </label>
                  <div className="relative flex items-center">
                    <div className="absolute left-3.5 text-slate-400 dark:text-zinc-500 pointer-events-none">
                      <Mail className="w-4 h-4" />
                    </div>
                    <input
                      type="email"
                      required
                      autoFocus
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      placeholder="user@example.com"
                      className="w-full pl-10 pr-4 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 px-4 bg-gradient-to-r from-red-600 via-rose-600 to-red-600 hover:from-red-500 hover:to-rose-500 text-white font-semibold text-sm rounded-xl shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Sending Reset Link...</span>
                    </>
                  ) : (
                    <>
                      <span>Send Reset Link</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => switchAuthMode("login")}
                  className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:text-zinc-300 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Sign In</span>
                </button>
              </>
            )}
          </form>
        ) : !mfaRequired ? (
          // Email + Password Screen
          <form onSubmit={handleInitialLogin} className="space-y-5">
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="relative p-3.5 rounded-2xl bg-gradient-to-tr from-red-600 to-rose-600 text-white shadow-xl shadow-red-600/30">
                <Lock className="w-6 h-6 stroke-[2.5]" />
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-2">
                VoyagerDrive
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400">
                Encrypted multi-bucket storage system
              </p>
            </div>

            {/* Mode Switcher */}
            <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-white/10">
              <button
                type="button"
                className="py-1.5 text-xs font-semibold rounded-lg bg-white dark:bg-zinc-950 text-red-600 dark:text-red-400 shadow-sm border border-slate-200 dark:border-white/10 cursor-default"
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => switchAuthMode("signup")}
                className="py-1.5 text-xs font-semibold rounded-lg text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
              >
                Sign Up
              </button>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs text-center font-medium">
                {error}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1.5">
                  Email Address
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-slate-400 dark:text-zinc-500 pointer-events-none">
                    <Mail className="w-4 h-4" />
                  </div>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="user@example.com"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotEmail(email.trim());
                      switchAuthMode("forgot");
                    }}
                    className="text-xs font-semibold text-red-600 dark:text-red-400 hover:text-red-500 hover:underline cursor-pointer"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-slate-400 dark:text-zinc-500 pointer-events-none">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full pl-10 pr-10 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-300 cursor-pointer"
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
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Signing In...</span>
                </>
              ) : (
                <>
                  <span>Sign In</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>

            <p className="text-center text-xs text-slate-500 dark:text-zinc-400">
              Don&apos;t have an account?{" "}
              <button
                type="button"
                onClick={() => switchAuthMode("signup")}
                className="text-red-600 dark:text-red-400 font-semibold hover:underline cursor-pointer"
              >
                Create Account
              </button>
            </p>
          </form>
        ) : (
          // 2FA Verification Screen
          <form onSubmit={handleMfaVerify} className="space-y-6">
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="p-3.5 rounded-2xl bg-gradient-to-tr from-amber-500/20 to-orange-500/10 text-amber-500 border border-amber-500/30">
                <ShieldCheck className="w-6 h-6 stroke-[2.5]" />
              </div>
              <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white mt-2">
                Two-Factor Authentication
              </h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                We sent a 6-digit verification code to
              </p>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs font-mono text-slate-800 dark:text-zinc-200">
                <Mail className="w-3.5 h-3.5 text-red-500" />
                <span>{userEmail || email}</span>
              </div>
              <p className="text-[11px] text-slate-400 dark:text-zinc-500">
                (Google Authenticator and recovery codes also work)
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs text-center font-medium">
                {error}
              </div>
            )}

            {resendSuccess && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs text-center font-medium flex items-center justify-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                <span>{resendSuccess}</span>
              </div>
            )}

            <div>
              <input
                type="text"
                autoFocus
                placeholder="000000"
                maxLength={20}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                className="w-full py-3 px-4 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-xl text-center text-xl font-mono tracking-widest text-slate-900 dark:text-white focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500/20 shadow-inner"
              />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400 px-1">
              <span>Didn&apos;t get the email?</span>
              <button
                type="button"
                onClick={handleResendOtp}
                disabled={resending || resendCooldown > 0}
                className="text-red-600 dark:text-red-400 hover:text-red-500 dark:hover:text-red-300 font-medium disabled:opacity-50 disabled:hover:text-slate-400 dark:disabled:hover:text-zinc-500 cursor-pointer transition-colors"
              >
                {resending ? (
                  <span className="inline-flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" /> Sending...
                  </span>
                ) : resendCooldown > 0 ? (
                  `Resend in ${resendCooldown}s`
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <RefreshCw className="w-3 h-3" /> Resend Code
                  </span>
                )}
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={loading || resending}
                onClick={() => {
                  setMfaRequired(false);
                  setTotpCode("");
                  setError(null);
                  setResendSuccess(null);
                }}
                className="w-1/3 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:text-zinc-300 border border-slate-200 dark:border-transparent rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={loading || !totpCode.trim()}
                className="flex-1 py-2.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Verifying...</span>
                  </>
                ) : (
                  <span>Verify &amp; Continue</span>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
