"use client";

import React, { useState } from "react";
import { Lock, KeyRound, Mail, User, ShieldCheck, Check, Copy, ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";

export default function SetupPage() {
  const router = useRouter();
  const [setupToken, setSetupToken] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Success state with TOTP & recovery codes
  const [setupResult, setSetupResult] = useState<any>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          setupToken: setupToken.trim(),
          name: name.trim(),
          email: email.trim(),
          password,
        }),
      });

      const data = await res.json();
      if (res.ok && data.ok) {
        setSetupResult(data);
      } else {
        setError(data.error || "Setup failed. Check your setup token.");
      }
    } catch {
      setError("Failed to connect to setup server.");
    } finally {
      setLoading(false);
    }
  };

  const copyCodes = () => {
    if (setupResult?.totp?.recoveryCodes) {
      navigator.clipboard.writeText(setupResult.totp.recoveryCodes.join("\n"));
      setCopiedCodes(true);
      setTimeout(() => setCopiedCodes(false), 2000);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-white flex items-center justify-center p-4 font-sans select-none">
      <div className="w-full max-w-lg p-8 sm:p-9 rounded-3xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 shadow-xl space-y-6">
        {!setupResult ? (
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="text-center space-y-2">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-gradient-to-tr from-red-600 to-rose-600 flex items-center justify-center text-white shadow-lg shadow-red-600/30">
                <Lock className="w-6 h-6" />
              </div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">VoyagerDrive Initial Setup</h1>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Create the system owner account using your one-time setup token
              </p>
            </div>

            {error && (
              <div className="p-3 bg-red-500/10 border border-red-500/20 text-red-500 text-xs rounded-xl text-center font-medium">
                {error}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                  SETUP_TOKEN
                </label>
                <input
                  type="password"
                  required
                  value={setupToken}
                  onChange={(e) => setSetupToken(e.target.value)}
                  placeholder="Paste your SETUP_TOKEN from env"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">Your Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Admin Name"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                  Owner Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@example.com"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                  Owner Password (&ge;12 chars)
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Choose a strong password"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] disabled:opacity-50 cursor-pointer"
            >
              {loading ? "Configuring Owner Account..." : "Complete Setup"}
            </button>
          </form>
        ) : (
          // Setup success: TOTP & Recovery Codes
          <div className="space-y-6 text-center">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex items-center justify-center">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">Owner Account Created</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                Save your 2FA authenticator secret and backup recovery codes safely!
              </p>
            </div>

            {/* TOTP Secret */}
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 text-left space-y-2 shadow-inner">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400 block">
                Authenticator Secret (Base32)
              </span>
              <div className="flex items-center justify-between">
                <code className="text-xs font-mono text-amber-600 dark:text-amber-400 break-all font-semibold">
                  {setupResult.totp?.secret}
                </code>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(setupResult.totp?.secret || "");
                    setCopiedSecret(true);
                    setTimeout(() => setCopiedSecret(false), 2000);
                  }}
                  className="ml-2 p-1.5 hover:bg-slate-200 dark:hover:bg-white/10 rounded-lg text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  {copiedSecret ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Recovery Codes */}
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 text-left space-y-2 shadow-inner">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">
                  Single-Use Recovery Codes
                </span>
                <button
                  onClick={copyCodes}
                  className="text-xs text-red-600 dark:text-red-400 hover:underline inline-flex items-center gap-1 font-semibold cursor-pointer"
                >
                  {copiedCodes ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                  {copiedCodes ? "Copied" : "Copy All"}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-xs text-slate-700 dark:text-zinc-300">
                {setupResult.totp?.recoveryCodes?.map((code: string, i: number) => (
                  <div key={i} className="bg-white dark:bg-zinc-900 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-white/5 font-semibold">
                    {code}
                  </div>
                ))}
              </div>
            </div>

            <button
              onClick={() => router.push("/")}
              className="w-full py-3 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold shadow-lg shadow-red-600/30 inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>Go to Drive Dashboard</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
