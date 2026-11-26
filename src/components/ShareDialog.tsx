"use client";

import React, { useState, useEffect } from "react";
import {
  X,
  Link2,
  Users,
  Shield,
  Clock,
  Trash2,
  Copy,
  Check,
  Send,
  Eye,
  Edit3,
  Lock,
  History,
  Download,
  ShieldAlert,
  Loader2,
} from "lucide-react";

interface ShareItem {
  id: string;
  kind: "public" | "email";
  token?: string;
  shareUrl?: string;
  email?: string;
  role: "viewer" | "editor";
  allowDownload: boolean;
  hasPassword: boolean;
  expiresAt?: string;
  viewCount: number;
  downloadCount: number;
  createdAt: string;
}

interface ShareDialogProps {
  nodeId: string;
  nodeName: string;
  isOpen: boolean;
  onClose: () => void;
  onPolicyUpdated?: () => void;
}

export const ShareDialog: React.FC<ShareDialogProps> = ({
  nodeId,
  nodeName,
  isOpen,
  onClose,
  onPolicyUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<"share" | "activity">("share");
  const [shares, setShares] = useState<ShareItem[]>([]);
  const [activities, setActivities] = useState<any[]>([]);
  const [emailInput, setEmailInput] = useState("");
  const [roleInput, setRoleInput] = useState<"viewer" | "editor">("viewer");
  const [allowDownloadInput, setAllowDownloadInput] = useState(true);
  const [messageInput, setMessageInput] = useState("");
  const [publicPassword, setPublicPassword] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [publicShareUrl, setPublicShareUrl] = useState("");
  const [publicAllowDownload, setPublicAllowDownload] = useState(true);
  const [nodeIsFolder, setNodeIsFolder] = useState(false);
  const [nodeDownloadRestricted, setNodeDownloadRestricted] = useState(false);
  const [ownNodeDownloadRestricted, setOwnNodeDownloadRestricted] = useState<boolean | null>(null);
  const [isTogglingPolicy, setIsTogglingPolicy] = useState(false);
  const [isLoadingShares, setIsLoadingShares] = useState(false);
  const [isLoadingActivity, setIsLoadingActivity] = useState(false);
  const [isCreatingEmailShare, setIsCreatingEmailShare] = useState(false);
  const [isCreatingPublicShare, setIsCreatingPublicShare] = useState(false);
  const [revokingShareIds, setRevokingShareIds] = useState<string[]>([]);
  const [togglingShareIds, setTogglingShareIds] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState("");

  const loadNodePolicy = async (signal?: AbortSignal) => {
    try {
      const res = await fetch(`/api/nodes/${nodeId}`, { signal });
      const data = await res.json();
      if (!signal?.aborted && res.ok && data.ok && data.node) {
        setNodeIsFolder(data.node.type === "folder");
        setNodeDownloadRestricted(Boolean(data.node.downloadRestricted));
        setOwnNodeDownloadRestricted(
          typeof data.node.ownDownloadRestricted === "boolean"
            ? data.node.ownDownloadRestricted
            : null
        );
      }
    } catch {}
  };

  const handleToggleNodePolicy = async () => {
    setIsTogglingPolicy(true);
    setErrorMsg("");
    try {
      const nextVal = !nodeDownloadRestricted;
      const res = await fetch(`/api/nodes/${nodeId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ downloadRestricted: nextVal }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.node) {
        setNodeDownloadRestricted(Boolean(data.node.downloadRestricted));
        setOwnNodeDownloadRestricted(
          typeof data.node.ownDownloadRestricted === "boolean"
            ? data.node.ownDownloadRestricted
            : null
        );
        onPolicyUpdated?.();
      } else {
        setErrorMsg(data.error || "Failed to update download restriction");
      }
    } catch {
      setErrorMsg("Failed to update download restriction");
    } finally {
      setIsTogglingPolicy(false);
    }
  };

  const loadShares = async (signal?: AbortSignal) => {
    setIsLoadingShares(true);
    try {
      const res = await fetch(`/api/nodes/${nodeId}/shares`, { signal });
      const data = await res.json();
      if (!signal?.aborted && data.ok) {
        setShares(data.shares || []);
        const pub = data.shares.find((s: ShareItem) => s.kind === "public");
        if (pub) {
          setPublicAllowDownload(pub.allowDownload);
        }
        if (pub && pub.token) {
          const origin = typeof window !== "undefined" ? window.location.origin : "";
          setPublicShareUrl(pub.shareUrl || `${origin}/s/${pub.token}`);
        } else if (!pub) {
          setPublicShareUrl("");
        }
      }
    } catch {} finally {
      if (!signal?.aborted) {
        setIsLoadingShares(false);
      }
    }
  };

  const loadActivity = async (signal?: AbortSignal) => {
    setIsLoadingActivity(true);
    try {
      const res = await fetch(`/api/nodes/${nodeId}/activity`, { signal });
      const data = await res.json();
      if (!signal?.aborted && data.ok) {
        setActivities(data.activity || []);
      }
    } catch {} finally {
      if (!signal?.aborted) {
        setIsLoadingActivity(false);
      }
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    setErrorMsg("");
    loadShares(controller.signal);
    loadNodePolicy(controller.signal);
    loadActivity(controller.signal);
    return () => controller.abort();
  }, [isOpen, nodeId]);

  if (!isOpen) return null;

  const handleCreateEmailShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailInput.trim() || isCreatingEmailShare) return;

    setIsCreatingEmailShare(true);
    setErrorMsg("");
    try {
      const res = await fetch(`/api/nodes/${nodeId}/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "email",
          email: emailInput.trim(),
          role: roleInput,
          allowDownload: allowDownloadInput,
          message: messageInput.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setEmailInput("");
        setMessageInput("");
        await loadShares();
      } else {
        setErrorMsg(data.error || "Failed to add email share");
      }
    } catch {
      setErrorMsg("Failed to add share");
    } finally {
      setIsCreatingEmailShare(false);
    }
  };

  const handleCreatePublicShare = async () => {
    if (isCreatingPublicShare) return;
    setIsCreatingPublicShare(true);
    setErrorMsg("");
    try {
      const res = await fetch(`/api/nodes/${nodeId}/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "public",
          role: "viewer",
          allowDownload: publicAllowDownload,
          password: publicPassword.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setPublicShareUrl(data.share.shareUrl);
        await loadShares();
      } else {
        setErrorMsg(data.error || "Failed to create public link");
      }
    } catch {
      setErrorMsg("Failed to create public link");
    } finally {
      setIsCreatingPublicShare(false);
    }
  };

  const handleToggleShareDownload = async (shareId: string, currentVal: boolean) => {
    if (togglingShareIds.includes(shareId)) return;
    setTogglingShareIds((prev) => [...prev, shareId]);
    setErrorMsg("");
    try {
      const nextVal = !currentVal;
      const res = await fetch(`/api/shares/${shareId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowDownload: nextVal }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setShares((prev) =>
          prev.map((s) => (s.id === shareId ? { ...s, allowDownload: nextVal } : s))
        );
      } else {
        setErrorMsg(data.error || "Failed to update download permission");
      }
    } catch {
      setErrorMsg("Failed to update download permission");
    } finally {
      setTogglingShareIds((prev) => prev.filter((id) => id !== shareId));
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    if (revokingShareIds.includes(shareId)) return;
    setRevokingShareIds((prev) => [...prev, shareId]);
    setErrorMsg("");
    try {
      const res = await fetch(`/api/shares/${shareId}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setErrorMsg(data?.error || "Failed to revoke access");
        return;
      }
      await loadShares();
    } catch {
      setErrorMsg("Failed to revoke access");
    } finally {
      setRevokingShareIds((prev) => prev.filter((id) => id !== shareId));
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const publicShare = shares.find((s) => s.kind === "public");

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="w-full max-w-xl max-h-[92vh] bg-white dark:bg-zinc-950 border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl overflow-hidden flex flex-col text-slate-800 dark:text-slate-200">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-white/10">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">Share &ldquo;{nodeName}&rdquo;</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">Manage permissions and access links</p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab switcher */}
        <div className="flex border-b border-slate-200 dark:border-white/10 bg-slate-50/80 dark:bg-black/30 px-6 pt-2 gap-6 text-xs font-medium">
          <button
            onClick={() => setActiveTab("share")}
            className={`pb-2.5 border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
              activeTab === "share"
                ? "border-red-500 text-slate-900 dark:text-white font-semibold"
                : "border-transparent text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200"
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Share & Access
          </button>
          <button
            onClick={() => setActiveTab("activity")}
            className={`pb-2.5 border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
              activeTab === "activity"
                ? "border-red-500 text-slate-900 dark:text-white font-semibold"
                : "border-transparent text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Activity & Audit
          </button>
        </div>

        {errorMsg && (
          <div className="mx-6 mt-4 p-3 bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 rounded-xl text-xs font-medium">
            {errorMsg}
          </div>
        )}

        {/* Tab 1: Share */}
        {activeTab === "share" && (
          <div className="p-6 space-y-6 overflow-y-auto max-h-[60vh]">
            {/* Node-Level Download Policy (Folder Inheritance & Per-File Exception) */}
            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/90 dark:bg-black/40 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-800 dark:text-white flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-red-500 shrink-0" />
                  <span>{nodeIsFolder ? "Folder Download Policy" : "File Download Policy"}</span>
                </p>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5 leading-snug">
                  {nodeIsFolder
                    ? nodeDownloadRestricted
                      ? "All files & subfolders inside are download restricted by default."
                      : "Files & subfolders inside can be downloaded by default."
                    : nodeDownloadRestricted && ownNodeDownloadRestricted === null
                    ? "Inherited download restriction from parent folder."
                    : ownNodeDownloadRestricted === false
                    ? "Explicitly allowed to download (overrides folder restriction)."
                    : nodeDownloadRestricted
                    ? "Downloads blocked for this file."
                    : "Downloads allowed for this file."}
                </p>
              </div>
              <button
                type="button"
                disabled={isTogglingPolicy}
                onClick={handleToggleNodePolicy}
                className={`shrink-0 inline-flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1.5 rounded-xl border transition-colors cursor-pointer disabled:opacity-50 ${
                  nodeDownloadRestricted
                    ? "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20 hover:bg-red-500/20"
                    : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20"
                }`}
                title={
                  nodeDownloadRestricted
                    ? "Click to allow downloading"
                    : "Click to restrict downloading"
                }
              >
                {isTogglingPolicy ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Updating...</span>
                  </>
                ) : nodeDownloadRestricted ? (
                  <>
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>Download restricted</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    <span>Can download</span>
                  </>
                )}
              </button>
            </div>

            {/* Invite People form */}
            <form onSubmit={handleCreateEmailShare} className="space-y-3">
              <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300 block">Add people by email</label>
              <div className="flex gap-2">
                <input
                  type="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  disabled={isCreatingEmailShare}
                  placeholder="recipient@example.com"
                  className="flex-1 px-3.5 py-2 bg-slate-50 dark:bg-black/50 border border-slate-200 dark:border-white/10 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 shadow-inner disabled:opacity-60"
                />
                <select
                  value={roleInput}
                  onChange={(e) => setRoleInput(e.target.value as any)}
                  disabled={isCreatingEmailShare}
                  className="px-3 py-2 bg-slate-50 dark:bg-black/50 border border-slate-200 dark:border-white/10 rounded-xl text-xs text-slate-800 dark:text-white focus:outline-none shadow-inner disabled:opacity-60"
                >
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                </select>
                <button
                  type="submit"
                  disabled={isCreatingEmailShare || !emailInput.trim()}
                  className="px-4 py-2 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 disabled:opacity-50 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-md shadow-red-600/25 shrink-0"
                >
                  {isCreatingEmailShare ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>Sending...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3 h-3" />
                      <span>Invite</span>
                    </>
                  )}
                </button>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="allowDl"
                  checked={allowDownloadInput}
                  onChange={(e) => setAllowDownloadInput(e.target.checked)}
                  className="rounded border-slate-300 dark:border-zinc-700 text-red-600 focus:ring-0 cursor-pointer"
                />
                <label htmlFor="allowDl" className="text-xs text-slate-600 dark:text-zinc-400 cursor-pointer">
                  Allow downloading file
                </label>
              </div>
            </form>

            {/* People with Access */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider">People with access</h4>
              <div className="divide-y divide-slate-100 dark:divide-white/5 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-black/40 overflow-hidden shadow-inner">
                <div className="flex items-center justify-between p-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-7 h-7 rounded-full bg-red-500/20 text-red-500 dark:text-red-400 flex items-center justify-center text-xs font-bold">
                      O
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-slate-800 dark:text-white">Owner</p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-500">Full control</p>
                    </div>
                  </div>
                  <span className="text-xs text-slate-500 dark:text-zinc-500 font-medium">Owner</span>
                </div>

                {shares
                  .filter((s) => s.kind === "email")
                  .map((s) => (
                    <div key={s.id} className="flex items-center justify-between p-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-full bg-blue-500/20 text-blue-600 dark:text-blue-400 flex items-center justify-center text-xs font-bold">
                          {s.email?.[0].toUpperCase()}
                        </div>
                        <div>
                          <p className="text-xs font-medium text-slate-800 dark:text-white">{s.email}</p>
                          <p className="text-[11px] text-slate-500 dark:text-zinc-500 capitalize">
                            {s.role}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={togglingShareIds.includes(s.id) || revokingShareIds.includes(s.id)}
                          onClick={() => handleToggleShareDownload(s.id, s.allowDownload)}
                          className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
                            s.allowDownload
                              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20"
                              : "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20 hover:bg-red-500/20"
                          }`}
                          title={s.allowDownload ? "Click to restrict download" : "Click to allow download"}
                        >
                          {togglingShareIds.includes(s.id) ? (
                            <>
                              <Loader2 className="w-3 h-3 animate-spin" />
                              <span>Updating...</span>
                            </>
                          ) : s.allowDownload ? (
                            <>
                              <Download className="w-3 h-3" />
                              <span>Can download</span>
                            </>
                          ) : (
                            <>
                              <ShieldAlert className="w-3 h-3" />
                              <span>Download restricted</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={revokingShareIds.includes(s.id)}
                          onClick={() => handleRevokeShare(s.id)}
                          className="p-1.5 text-slate-400 hover:text-red-500 rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 transition-colors cursor-pointer disabled:opacity-50"
                          title="Remove access"
                        >
                          {revokingShareIds.includes(s.id) ? (
                            <Loader2 className="w-4 h-4 animate-spin text-red-500" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>

            {/* General Access / Public Link */}
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-white/10">
              <h4 className="text-xs font-semibold text-slate-600 dark:text-zinc-400 uppercase tracking-wider">General access</h4>
              <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-black/40 space-y-3 shadow-inner">
                {isLoadingShares && shares.length === 0 ? (
                  <div className="py-4 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
                    <Loader2 className="w-4 h-4 animate-spin text-red-500" />
                    <span>Loading share settings...</span>
                  </div>
                ) : (
                  <>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-slate-200/80 dark:bg-white/5 text-slate-600 dark:text-zinc-400">
                      <Link2 className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-slate-800 dark:text-white">
                        {publicShare ? "Anyone with the link" : "Restricted"}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-500">
                        {publicShare
                          ? "Anyone on the internet with this link can view"
                          : "Only people with access can open"}
                      </p>
                    </div>
                  </div>

                  {!publicShare ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleCreatePublicShare}
                        disabled={isCreatingPublicShare}
                        className="px-3.5 py-1.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold transition-colors cursor-pointer shadow-md shadow-red-600/20 inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {isCreatingPublicShare ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Creating...</span>
                          </>
                        ) : (
                          <span>Create Link</span>
                        )}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={revokingShareIds.includes(publicShare.id)}
                      onClick={() => handleRevokeShare(publicShare.id)}
                      className="text-xs text-red-600 dark:text-red-400 hover:underline font-semibold cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                    >
                      {revokingShareIds.includes(publicShare.id) ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Disabling...</span>
                        </>
                      ) : (
                        <span>Disable Link</span>
                      )}
                    </button>
                  )}
                </div>

                {!publicShare && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="checkbox"
                      id="pubAllowDl"
                      checked={publicAllowDownload}
                      disabled={isCreatingPublicShare}
                      onChange={(e) => setPublicAllowDownload(e.target.checked)}
                      className="rounded border-slate-300 dark:border-zinc-700 text-red-600 focus:ring-0 cursor-pointer disabled:opacity-50"
                    />
                    <label htmlFor="pubAllowDl" className="text-xs text-slate-600 dark:text-zinc-400 cursor-pointer">
                      Allow downloading file via public link
                    </label>
                  </div>
                )}

                {publicShare && (
                  <>
                    <div className="pt-2 flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={
                          publicShareUrl ||
                          (publicShare.token
                            ? `${typeof window !== "undefined" ? window.location.origin : ""}/s/${publicShare.token}`
                            : "")
                        }
                        className="flex-1 px-3 py-1.5 bg-white dark:bg-zinc-900 border border-slate-200 dark:border-white/10 rounded-xl text-xs text-slate-800 dark:text-zinc-300 font-mono shadow-inner select-all"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const urlToCopy =
                            publicShareUrl ||
                            (publicShare.token
                              ? `${window.location.origin}/s/${publicShare.token}`
                              : "");
                          if (urlToCopy) {
                            copyToClipboard(urlToCopy);
                          }
                        }}
                        className="px-3.5 py-1.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
                      >
                        {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedLink ? "Copied" : "Copy"}
                      </button>
                    </div>

                    <div className="pt-2 flex items-center justify-between text-xs border-t border-slate-200/80 dark:border-white/5">
                      <span className="text-slate-600 dark:text-zinc-400 font-medium">Link download access:</span>
                      <button
                        type="button"
                        disabled={
                          togglingShareIds.includes(publicShare.id) ||
                          revokingShareIds.includes(publicShare.id)
                        }
                        onClick={() => handleToggleShareDownload(publicShare.id, publicShare.allowDownload)}
                        className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
                          publicShare.allowDownload
                            ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20"
                            : "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20 hover:bg-red-500/20"
                        }`}
                        title={publicShare.allowDownload ? "Click to restrict download" : "Click to allow download"}
                      >
                        {togglingShareIds.includes(publicShare.id) ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>Updating...</span>
                          </>
                        ) : publicShare.allowDownload ? (
                          <>
                            <Download className="w-3 h-3" />
                            <span>Can download</span>
                          </>
                        ) : (
                          <>
                            <ShieldAlert className="w-3 h-3" />
                            <span>Download restricted</span>
                          </>
                        )}
                      </button>
                    </div>
                  </>
                )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Activity */}
        {activeTab === "activity" && (
          <div className="p-6 overflow-y-auto max-h-[60vh] space-y-3">
            {isLoadingActivity && activities.length === 0 ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
                <Loader2 className="w-4 h-4 animate-spin text-red-500" />
                <span>Loading activity...</span>
              </div>
            ) : activities.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-zinc-500 text-center py-8">No recent activity recorded.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-white/5 border border-slate-200 dark:border-white/10 rounded-2xl bg-slate-50 dark:bg-black/40 overflow-hidden shadow-inner">
                {activities.map((a) => (
                  <div key={a.id} className="p-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-semibold text-slate-800 dark:text-white">{a.action.replace("_", " ")}</p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-500">by {a.actor}</p>
                    </div>
                    <span className="text-[11px] text-slate-500 dark:text-zinc-500">{a.formattedTime}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
