"use client";

import React, { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import {
  Shield,
  Lock,
  Mail,
  KeyRound,
  Download,
  File,
  Folder,
  ChevronRight,
  ArrowLeft,
} from "lucide-react";
import { downloadFile, formatBytes, formatDate } from "@/lib/utils";

export default function ShareViewerPage() {
  const params = useParams();
  const token = params?.token as string;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shareData, setShareData] = useState<any>(null);
  const [isUnlocked, setIsUnlocked] = useState(false);

  // Password state
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");

  // OTP state
  const [emailInput, setEmailInput] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [otpMsg, setOtpMsg] = useState("");
  const [otpError, setOtpError] = useState("");

  // Folder browse state
  const [folderNodes, setFolderNodes] = useState<any[]>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);

  const fetchShareInfo = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch(`/api/s/${token}/open`, { method: "POST" });
      const data = await res.json();
      if (!data.ok) {
        setError(data.error || "Share link not found or expired");
        return;
      }
      setShareData(data);
      setIsUnlocked(data.share.isUnlocked);
      if (data.node.type === "folder" && data.share.isUnlocked) {
        loadFolderContents(data.node.id);
      }
    } catch {
      setError("Failed to open share link");
    } finally {
      setLoading(false);
    }
  };

  const loadFolderContents = async (folderId: string) => {
    try {
      const res = await fetch(`/api/s/${token}/nodes?parentId=${folderId}`);
      const data = await res.json();
      if (data.ok) {
        setFolderNodes(data.nodes || []);
        setCurrentFolderId(folderId);
      }
    } catch {}
  };

  useEffect(() => {
    if (token) fetchShareInfo();
  }, [token]);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError("");
    try {
      const res = await fetch(`/api/s/${token}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (data.ok) {
        setIsUnlocked(true);
        fetchShareInfo();
      } else {
        setPasswordError(data.error || "Incorrect password");
      }
    } catch {
      setPasswordError("Verification failed");
    }
  };

  const handleOtpRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError("");
    try {
      const res = await fetch(`/api/s/${token}/otp/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: emailInput }),
      });
      const data = await res.json();
      if (data.ok) {
        setOtpSent(true);
        setOtpMsg(data.message);
      } else {
        setOtpError(data.error || "Failed to send code");
      }
    } catch {
      setOtpError("Request failed");
    }
  };

  const handleOtpVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError("");
    try {
      const res = await fetch(`/api/s/${token}/otp/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: emailInput, code: otpCode }),
      });
      const data = await res.json();
      if (data.ok) {
        setIsUnlocked(true);
        fetchShareInfo();
      } else {
        setOtpError(data.error || "Invalid verification code");
      }
    } catch {
      setOtpError("Verification failed");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center font-sans">
        <div className="flex flex-col items-center gap-4">
          <div className="w-10 h-10 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs text-zinc-400">Loading shared item...</p>
        </div>
      </div>
    );
  }

  if (error || !shareData) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center p-4 font-sans">
        <div className="max-w-md w-full p-8 rounded-3xl bg-zinc-950 border border-white/10 text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-full bg-red-500/10 text-red-500 flex items-center justify-center">
            <Lock className="w-6 h-6" />
          </div>
          <h2 className="text-lg font-semibold">Access Denied</h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            {error || "This share link is invalid, has expired, or was revoked."}
          </p>
        </div>
      </div>
    );
  }

  const { share, node } = shareData;

  // 1. Password Gate
  if (share.requiresPassword && !isUnlocked) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center p-4 font-sans">
        <div className="max-w-md w-full p-8 rounded-3xl bg-zinc-950 border border-white/10 text-center space-y-6">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-zinc-900 border border-white/10 text-zinc-200 flex items-center justify-center">
            <KeyRound className="w-6 h-6 text-red-500" />
          </div>
          <div>
            <h2 className="text-lg font-semibold">Password Protected</h2>
            <p className="text-xs text-zinc-400 mt-1">
              Enter the password to access &ldquo;{node.name}&rdquo;
            </p>
          </div>
          <form onSubmit={handlePasswordSubmit} className="space-y-4">
            <input
              type="password"
              placeholder="Enter password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-4 py-2.5 bg-black border border-white/10 rounded-xl text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500"
              required
            />
            {passwordError && <p className="text-xs text-red-400">{passwordError}</p>}
            <button
              type="submit"
              className="w-full py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-sm font-semibold transition-colors"
            >
              Unlock
            </button>
          </form>
        </div>
      </div>
    );
  }

  // 2. Email OTP Gate
  if (share.requiresOtp && !isUnlocked) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center p-4 font-sans">
        <div className="max-w-md w-full p-8 rounded-3xl bg-zinc-950 border border-white/10 text-center space-y-6">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-zinc-900 border border-white/10 text-zinc-200 flex items-center justify-center">
            <Mail className="w-6 h-6 text-red-500" />
          </div>
          <div>
            <h2 className="text-lg font-semibold">Verify Your Identity</h2>
            <p className="text-xs text-zinc-400 mt-1">
              This item was shared with {share.invitedEmail || "a specific email address"}.
            </p>
          </div>

          {!otpSent ? (
            <form onSubmit={handleOtpRequest} className="space-y-4">
              <input
                type="email"
                placeholder="Enter your email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                className="w-full px-4 py-2.5 bg-black border border-white/10 rounded-xl text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500"
                required
              />
              {otpError && <p className="text-xs text-red-400">{otpError}</p>}
              <button
                type="submit"
                className="w-full py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-sm font-semibold transition-colors"
              >
                Send Verification Code
              </button>
            </form>
          ) : (
            <form onSubmit={handleOtpVerify} className="space-y-4">
              <p className="text-xs text-emerald-400">{otpMsg}</p>
              <input
                type="text"
                maxLength={6}
                placeholder="6-digit code"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
                className="w-full px-4 py-2.5 bg-black border border-white/10 rounded-xl text-center text-lg font-mono tracking-widest text-white focus:outline-none focus:border-red-500"
                required
              />
              {otpError && <p className="text-xs text-red-400">{otpError}</p>}
              <button
                type="submit"
                className="w-full py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-sm font-semibold transition-colors"
              >
                Verify & Open
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // 3. Unlocked Content View (File or Folder)
  const contentUrl = `/api/s/${token}/nodes/${node.id}/content?disposition=inline`;
  const downloadUrl = `/api/s/${token}/nodes/${node.id}/content?disposition=attachment`;

  return (
    <div className="min-h-screen bg-black text-white font-sans flex flex-col">
      {/* Top Bar */}
      <header className="h-16 border-b border-white/10 px-6 flex items-center justify-between bg-zinc-950/80 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <span className="text-xs px-2.5 py-1 rounded-lg uppercase tracking-wider font-semibold bg-red-500/10 text-red-400 border border-red-500/20">
            {node.category}
          </span>
          <h1 className="text-sm md:text-base font-semibold truncate max-w-md">{node.name}</h1>
        </div>

        {share.allowDownload && (
          <button
            onClick={() => downloadFile(downloadUrl, node.name)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-xs font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-105"
          >
            <Download className="w-4 h-4" />
            Download ({node.sizeFormatted})
          </button>
        )}
      </header>

      {/* Main Content Area */}
      <main className="flex-1 p-6 flex flex-col items-center justify-center overflow-auto">
        {node.type === "folder" ? (
          <div className="w-full max-w-4xl space-y-4">
            <h2 className="text-sm font-semibold text-zinc-400">Folder contents</h2>
            <div className="divide-y divide-white/5 rounded-2xl border border-white/10 bg-zinc-950 overflow-hidden">
              {folderNodes.length === 0 ? (
                <p className="p-8 text-center text-xs text-zinc-500">Folder is empty.</p>
              ) : (
                folderNodes.map((child) => (
                  <div
                    key={child.id}
                    className="p-4 flex items-center justify-between hover:bg-white/[0.03] transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      {child.type === "folder" ? (
                        <Folder className="w-5 h-5 text-amber-500" />
                      ) : (
                        <File className="w-5 h-5 text-red-500" />
                      )}
                      <div>
                        <p className="text-xs font-medium text-white">{child.name}</p>
                        <p className="text-[11px] text-zinc-500">{child.sizeFormatted}</p>
                      </div>
                    </div>
                    {share.allowDownload && child.type === "file" && (
                      <button
                        onClick={() =>
                          downloadFile(
                            `/api/s/${token}/nodes/${child.id}/content?disposition=attachment`,
                            child.name
                          )
                        }
                        className="p-2 text-zinc-400 hover:text-white"
                        title="Download"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          <div className="w-full max-w-4xl h-[70vh] flex items-center justify-center rounded-3xl border border-white/10 bg-zinc-950 overflow-hidden relative p-4">
            {node.category === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={contentUrl} alt={node.name} className="max-h-full max-w-full object-contain rounded-xl" />
            ) : node.category === "video" ? (
              <video src={contentUrl} controls className="max-h-full max-w-full rounded-xl" />
            ) : node.name.toLowerCase().endsWith(".pdf") ? (
              <iframe src={`${contentUrl}#toolbar=0`} className="w-full h-full rounded-xl bg-white" title={node.name} />
            ) : (
              <div className="text-center space-y-3">
                <File className="w-16 h-16 mx-auto text-red-500" />
                <p className="text-xs text-zinc-400">Preview not available for this format</p>
                {share.allowDownload && (
                  <button
                    onClick={() => downloadFile(downloadUrl, node.name)}
                    className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold"
                  >
                    Download File
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
