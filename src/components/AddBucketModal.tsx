"use client";

import React, { useState, useEffect } from "react";
import { HardDrive, X, Loader2, KeyRound, ShieldAlert, CheckCircle2, HelpCircle } from "lucide-react";

interface AddBucketModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const AddBucketModal: React.FC<AddBucketModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const [label, setLabel] = useState("");
  const [cloudAccountId, setCloudAccountId] = useState("");
  const [cloudAccountAlias, setCloudAccountAlias] = useState("Account 1");
  const [bucketName, setBucketName] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [capacityGb, setCapacityGb] = useState("10");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setLabel("");
      setCloudAccountId("");
      setCloudAccountAlias("Account 1");
      setBucketName("");
      setAccessKeyId("");
      setSecretAccessKey("");
      setCapacityGb("10");
      setError(null);
      setLoading(false);
    }
  }, [isOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!label.trim()) {
      setError("Please provide a friendly label for this bucket");
      return;
    }
    if (!cloudAccountId.trim()) {
      setError("Please enter your Cloudflare Account ID");
      return;
    }
    if (!bucketName.trim()) {
      setError("Please enter the R2 Bucket Name");
      return;
    }
    if (!accessKeyId.trim()) {
      setError("Please enter the R2 Access Key ID");
      return;
    }
    if (!secretAccessKey.trim()) {
      setError("Please enter the R2 Secret Access Key");
      return;
    }

    const capNum = parseFloat(capacityGb);
    if (isNaN(capNum) || capNum <= 0) {
      setError("Please specify a valid storage capacity in GB");
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/admin/buckets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: label.trim(),
          cloudAccountId: cloudAccountId.trim(),
          cloudAccountAlias: cloudAccountAlias.trim() || "Account 1",
          bucketName: bucketName.trim(),
          accessKeyId: accessKeyId.trim(),
          secretAccessKey: secretAccessKey.trim(),
          capacityBytes: Math.round(capNum * 1024 * 1024 * 1024),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to add bucket");
      }

      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-lg p-6 sm:p-7 rounded-3xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 shadow-2xl space-y-5 text-slate-900 dark:text-white font-sans max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-white/10">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-gradient-to-tr from-red-600 to-rose-600 text-white shadow-lg shadow-red-600/30">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Storage Bucket</h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">Connect a Cloudflare R2 bucket token</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Cloudflare Guide Accordion */}
        <div className="rounded-2xl bg-slate-50 dark:bg-zinc-900/60 border border-slate-200 dark:border-white/5 p-3.5 text-xs text-slate-700 dark:text-zinc-300 space-y-2">
          <div
            className="flex items-center justify-between cursor-pointer select-none text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 font-medium"
            onClick={() => setShowHelp(!showHelp)}
          >
            <span className="flex items-center gap-1.5">
              <HelpCircle className="w-4 h-4" />
              Where do I get these tokens from Cloudflare?
            </span>
            <span className="text-[10px] font-semibold">{showHelp ? "Hide" : "Show Guide"}</span>
          </div>
          {showHelp && (
            <ol className="list-decimal list-inside space-y-1 text-slate-600 dark:text-zinc-400 pt-1 border-t border-slate-200 dark:border-white/5">
              <li>Open <strong>Cloudflare Dashboard</strong> &rarr; <strong>R2 Object Storage</strong>.</li>
              <li>Create a new bucket (e.g. <code className="text-red-600 dark:text-red-300">my-drive-bucket-1</code>).</li>
              <li>Copy your <strong>Account ID</strong> from the R2 dashboard right sidebar.</li>
              <li>Click <strong>Manage R2 API Tokens</strong> &rarr; <strong>Create API Token</strong>.</li>
              <li>Select <strong>Object Read & Write</strong> permissions and create.</li>
              <li>Copy the generated <strong>Access Key ID</strong> &amp; <strong>Secret Access Key</strong>.</li>
            </ol>
          )}
        </div>

        {/* Error alert */}
        {error && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-300 text-xs flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider mb-1">
                Bucket Label
              </label>
              <input
                type="text"
                placeholder="e.g. Primary Storage"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 transition-colors shadow-inner"
                disabled={loading}
                required
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider mb-1">
                Account Alias
              </label>
              <input
                type="text"
                placeholder="e.g. Account 1"
                value={cloudAccountAlias}
                onChange={(e) => setCloudAccountAlias(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 transition-colors shadow-inner"
                disabled={loading}
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider mb-1">
              Cloudflare Account ID
            </label>
            <input
              type="text"
              placeholder="e.g. 7f8a9b2c3d4e5f6a7b8c9d0e1f2a3b4c"
              value={cloudAccountId}
              onChange={(e) => setCloudAccountId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white font-mono placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 transition-colors shadow-inner"
              disabled={loading}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider mb-1">
                R2 Bucket Name
              </label>
              <input
                type="text"
                placeholder="e.g. voyagerdrive-alpha"
                value={bucketName}
                onChange={(e) => setBucketName(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white font-mono placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 transition-colors shadow-inner"
                disabled={loading}
                required
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider mb-1">
                Capacity (GB)
              </label>
              <input
                type="number"
                min="1"
                step="1"
                value={capacityGb}
                onChange={(e) => setCapacityGb(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white font-mono placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 transition-colors shadow-inner"
                disabled={loading}
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider mb-1">
              R2 Access Key ID
            </label>
            <input
              type="text"
              placeholder="e.g. 1a2b3c4d5e6f7a8b9c0d1e2f"
              value={accessKeyId}
              onChange={(e) => setAccessKeyId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white font-mono placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 transition-colors shadow-inner"
              disabled={loading}
              required
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider mb-1">
              R2 Secret Access Key
            </label>
            <input
              type="password"
              placeholder="••••••••••••••••••••••••••••••••"
              value={secretAccessKey}
              onChange={(e) => setSecretAccessKey(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white font-mono placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 transition-colors shadow-inner"
              disabled={loading}
              required
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-xs font-semibold text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-transparent transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-xs font-semibold text-white shadow-lg shadow-red-600/30 flex items-center gap-2 transition-all hover:scale-[1.02] cursor-pointer disabled:opacity-50"
            >
              {loading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Testing &amp; Connecting...
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Connect Bucket
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
