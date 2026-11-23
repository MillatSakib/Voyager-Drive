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
} from "lucide-react";

interface ShareItem {
  id: string;
  kind: "public" | "email";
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
}

export const ShareDialog: React.FC<ShareDialogProps> = ({
  nodeId,
  nodeName,
  isOpen,
  onClose,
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
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const loadShares = async () => {
    try {
      const res = await fetch(`/api/nodes/${nodeId}/shares`);
      const data = await res.json();
      if (data.ok) {
        setShares(data.shares || []);
        const pub = data.shares.find((s: ShareItem) => s.kind === "public");
        if (pub) {
          // public share exists
        }
      }
    } catch {}
  };

  const loadActivity = async () => {
    try {
      const res = await fetch(`/api/nodes/${nodeId}/activity`);
      const data = await res.json();
      if (data.ok) {
        setActivities(data.activity || []);
      }
    } catch {}
  };

  useEffect(() => {
    if (isOpen) {
      loadShares();
      loadActivity();
      setErrorMsg("");
    }
  }, [isOpen, nodeId]);

  if (!isOpen) return null;

  const handleCreateEmailShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailInput.trim()) return;

    setIsSubmitting(true);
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
        loadShares();
      } else {
        setErrorMsg(data.error || "Failed to add email share");
      }
    } catch {
      setErrorMsg("Failed to add share");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCreatePublicShare = async () => {
    setIsSubmitting(true);
    setErrorMsg("");
    try {
      const res = await fetch(`/api/nodes/${nodeId}/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "public",
          role: "viewer",
          allowDownload: allowDownloadInput,
          password: publicPassword.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setPublicShareUrl(data.share.shareUrl);
        loadShares();
      } else {
        setErrorMsg(data.error || "Failed to create public link");
      }
    } catch {
      setErrorMsg("Failed to create public link");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    try {
      await fetch(`/api/shares/${shareId}`, { method: "DELETE" });
      loadShares();
    } catch {}
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const publicShare = shares.find((s) => s.kind === "public");

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="w-full max-w-xl bg-zinc-950 border border-white/10 rounded-3xl shadow-2xl overflow-hidden flex flex-col text-slate-200">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div>
            <h3 className="text-base font-semibold text-white">Share &ldquo;{nodeName}&rdquo;</h3>
            <p className="text-xs text-zinc-400 mt-0.5">Manage permissions and access links</p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-zinc-400 hover:text-white rounded-xl hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab switcher */}
        <div className="flex border-b border-white/10 bg-black/30 px-6 pt-2 gap-6 text-xs font-medium">
          <button
            onClick={() => setActiveTab("share")}
            className={`pb-2.5 border-b-2 flex items-center gap-1.5 transition-colors ${
              activeTab === "share"
                ? "border-red-500 text-white"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Share & Access
          </button>
          <button
            onClick={() => setActiveTab("activity")}
            className={`pb-2.5 border-b-2 flex items-center gap-1.5 transition-colors ${
              activeTab === "activity"
                ? "border-red-500 text-white"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Activity & Audit
          </button>
        </div>

        {errorMsg && (
          <div className="mx-6 mt-4 p-3 bg-red-500/10 border border-red-500/20 text-red-400 rounded-xl text-xs">
            {errorMsg}
          </div>
        )}

        {/* Tab 1: Share */}
        {activeTab === "share" && (
          <div className="p-6 space-y-6 overflow-y-auto max-h-[60vh]">
            {/* Invite People form */}
            <form onSubmit={handleCreateEmailShare} className="space-y-3">
              <label className="text-xs font-semibold text-zinc-300 block">Add people by email</label>
              <div className="flex gap-2">
                <input
                  type="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="recipient@example.com"
                  className="flex-1 px-3.5 py-2 bg-black/50 border border-white/10 rounded-xl text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-red-500"
                />
                <select
                  value={roleInput}
                  onChange={(e) => setRoleInput(e.target.value as any)}
                  className="px-3 py-2 bg-black/50 border border-white/10 rounded-xl text-xs text-white focus:outline-none"
                >
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                </select>
                <button
                  type="submit"
                  disabled={isSubmitting || !emailInput}
                  className="px-4 py-2 bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Send className="w-3 h-3" />
                  Invite
                </button>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="allowDl"
                  checked={allowDownloadInput}
                  onChange={(e) => setAllowDownloadInput(e.target.checked)}
                  className="rounded border-zinc-700 text-red-600 focus:ring-0"
                />
                <label htmlFor="allowDl" className="text-xs text-zinc-400">
                  Allow downloading file
                </label>
              </div>
            </form>

            {/* People with Access */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">People with access</h4>
              <div className="divide-y divide-white/5 rounded-2xl border border-white/10 bg-black/40 overflow-hidden">
                <div className="flex items-center justify-between p-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-7 h-7 rounded-full bg-red-500/20 text-red-400 flex items-center justify-center text-xs font-bold">
                      O
                    </div>
                    <div>
                      <p className="text-xs font-medium text-white">Owner</p>
                      <p className="text-[11px] text-zinc-500">Full control</p>
                    </div>
                  </div>
                  <span className="text-xs text-zinc-500">Owner</span>
                </div>

                {shares
                  .filter((s) => s.kind === "email")
                  .map((s) => (
                    <div key={s.id} className="flex items-center justify-between p-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center text-xs font-bold">
                          {s.email?.[0].toUpperCase()}
                        </div>
                        <div>
                          <p className="text-xs font-medium text-white">{s.email}</p>
                          <p className="text-[11px] text-zinc-500">
                            {s.role} • {s.allowDownload ? "Can download" : "Download restricted"}
                          </p>
                        </div>
                      </div>
                      <button
                        onClick={() => handleRevokeShare(s.id)}
                        className="p-1.5 text-zinc-500 hover:text-red-400 rounded-lg hover:bg-white/5 transition-colors"
                        title="Remove access"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
              </div>
            </div>

            {/* General Access / Public Link */}
            <div className="space-y-2 pt-2 border-t border-white/10">
              <h4 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">General access</h4>
              <div className="p-4 rounded-2xl border border-white/10 bg-black/40 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-white/5 text-zinc-400">
                      <Link2 className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-xs font-medium text-white">
                        {publicShare ? "Anyone with the link" : "Restricted"}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        {publicShare
                          ? "Anyone on the internet with this link can view"
                          : "Only people with access can open"}
                      </p>
                    </div>
                  </div>

                  {!publicShare ? (
                    <button
                      onClick={handleCreatePublicShare}
                      disabled={isSubmitting}
                      className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl text-xs font-medium transition-colors"
                    >
                      Create Link
                    </button>
                  ) : (
                    <button
                      onClick={() => handleRevokeShare(publicShare.id)}
                      className="text-xs text-red-400 hover:underline"
                    >
                      Disable Link
                    </button>
                  )}
                </div>

                {publicShare && (
                  <div className="pt-2 flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={publicShareUrl || `${window.location.origin}/s/[link-token]`}
                      className="flex-1 px-3 py-1.5 bg-zinc-900 border border-white/10 rounded-xl text-xs text-zinc-300 font-mono"
                    />
                    <button
                      onClick={() =>
                        copyToClipboard(publicShareUrl || `${window.location.origin}/s/${publicShare.id}`)
                      }
                      className="px-3 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                    >
                      {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedLink ? "Copied" : "Copy"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Activity */}
        {activeTab === "activity" && (
          <div className="p-6 overflow-y-auto max-h-[60vh] space-y-3">
            {activities.length === 0 ? (
              <p className="text-xs text-zinc-500 text-center py-8">No recent activity recorded.</p>
            ) : (
              <div className="divide-y divide-white/5 border border-white/10 rounded-2xl bg-black/40 overflow-hidden">
                {activities.map((a) => (
                  <div key={a.id} className="p-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium text-white">{a.action.replace("_", " ")}</p>
                      <p className="text-[11px] text-zinc-500">by {a.actor}</p>
                    </div>
                    <span className="text-[11px] text-zinc-500">{a.formattedTime}</span>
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
