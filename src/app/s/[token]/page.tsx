"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ShieldAlert,
  Lock,
  Trash2,
  Home,
  Mail,
  KeyRound,
  Download,
  File,
  Folder,
  FolderOpen,
  ChevronRight,
  FileText,
  Loader2,
  Sun,
  Moon,
  LayoutGrid,
  List,
  ArrowLeft,
  Cloud,
  Eye,
  Search,
  X,
} from "lucide-react";
import {
  downloadFile,
  formatBytes,
  isPreviewableCodeOrTextFile,
  resolveEffectiveCategory,
  resolveEffectiveMime,
} from "@/lib/utils";
import { CloudFile } from "@/lib/types";
import { AnimatedBackground } from "@/components/AnimatedBackground";
import { FileCard } from "@/components/FileCard";
import { FileTableRow } from "@/components/FileTableRow";
import { VideoPlayer } from "@/components/media/VideoPlayer";
import { AudioPlayer } from "@/components/media/AudioPlayer";
import { ImageViewer } from "@/components/media/ImageViewer";
import { PdfViewer } from "@/components/media/PdfViewer";
import { CodePreviewViewer } from "@/components/media/CodePreviewViewer";
import { isPdfFile } from "@/lib/pdfjs";
import { FilePreviewModal, PreviewItem } from "@/components/FilePreviewModal";

function ShareBrandBadge() {
  return (
    <div className="flex items-center gap-2.5 shrink-0 select-none">
      <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-red-600 via-rose-600 to-red-700 text-white flex items-center justify-center shadow-lg shadow-red-600/30 border border-red-500/30">
        <Cloud className="w-4 h-4 fill-white/10" />
      </div>
      <div className="hidden sm:flex items-baseline gap-1">
        <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-white">
          Voyager
        </span>
        <span className="text-sm font-semibold text-red-600 dark:text-red-500">
          Drive
        </span>
      </div>
    </div>
  );
}

function ShareThemeToggle({ isDark, onToggle }: { isDark: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      data-theme-toggle="true"
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      className="p-2 text-slate-600 dark:text-slate-300 hover:text-red-500 dark:hover:text-red-400 rounded-xl hover:bg-red-500/10 border border-black/[0.06] dark:border-white/[0.12] bg-white/80 dark:bg-black/60 transition-all duration-300 hover:scale-105 active:scale-90 cursor-pointer overflow-hidden relative shadow-sm"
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
  );
}

export default function ShareViewerPage() {
  const params = useParams();
  const token = params?.token as string;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [shareData, setShareData] = useState<any>(null);
  const [isUnlocked, setIsUnlocked] = useState(false);

  // Theme & view state (read-only UI preferences)
  const [isDark, setIsDark] = useState(true);
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [searchQuery, setSearchQuery] = useState("");

  // Password state
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [isUnlockingPassword, setIsUnlockingPassword] = useState(false);

  // OTP state
  const [emailInput, setEmailInput] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [otpError, setOtpError] = useState("");
  const [otpMsg, setOtpMsg] = useState("");
  const [isRequestingOtp, setIsRequestingOtp] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);

  // Folder browse state
  const [folderNodes, setFolderNodes] = useState<any[]>([]);
  const [folderLoading, setFolderLoading] = useState(false);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<{ id: string; name: string }[]>([]);

  // Preview file inside folder modal state
  const [previewFile, setPreviewFile] = useState<PreviewItem | null>(null);
  const [unsupportedSingleSniffId, setUnsupportedSingleSniffId] = useState<string | null>(null);
  const recordedSingleViewKeyRef = useRef<string | null>(null);

  // Sync Light/Dark theme with document.documentElement
  useEffect(() => {
    const isCurrentlyDark = document.documentElement.classList.contains("dark");
    setIsDark(isCurrentlyDark);

    const savedView = localStorage.getItem("custom_drive_share_view");
    if (savedView === "grid" || savedView === "list") {
      setViewMode(savedView);
    }

    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains("dark"));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  const handleToggleTheme = useCallback(() => {
    const isCurrentlyDark = document.documentElement.classList.contains("dark");
    const nextDark = !isCurrentlyDark;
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
  }, []);

  const handleSetViewMode = useCallback((mode: "grid" | "list") => {
    setViewMode(mode);
    localStorage.setItem("custom_drive_share_view", mode);
  }, []);

  const folderAbortRef = useRef<AbortController | null>(null);

  const loadFolderContents = async (folderId: string) => {
    folderAbortRef.current?.abort();
    const controller = new AbortController();
    folderAbortRef.current = controller;

    try {
      setFolderLoading(true);
      setSearchQuery("");
      const res = await fetch(`/api/s/${token}/nodes?parentId=${folderId}`, {
        signal: controller.signal,
      });
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (data.ok) {
        setFolderNodes(data.nodes || []);
        setCurrentFolderId(folderId);
      } else {
        if (data.code === "SHARED_ITEM_DELETED") {
          setErrorCode(data.code);
          setError(data.error || "This shared file has been deleted by the owner.");
        }
        setFolderNodes([]);
      }
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        setFolderNodes([]);
      }
    } finally {
      if (folderAbortRef.current === controller) {
        setFolderLoading(false);
      }
    }
  };

  const fetchShareInfo = async (signal?: AbortSignal) => {
    try {
      setLoading(true);
      setError(null);
      setErrorCode(null);
      const res = await fetch(`/api/s/${token}/open`, { method: "POST", signal });
      const data = await res.json();
      if (signal?.aborted) return;
      if (!data.ok) {
        setErrorCode(data.code || null);
        setError(data.error || "Share link not found or expired");
        return;
      }
      setShareData(data);
      const unlocked = Boolean(data.share?.isUnlocked);
      setIsUnlocked(unlocked);

      if (data.node.type === "folder") {
        setBreadcrumbs([{ id: data.node.id, name: data.node.name }]);
        if (unlocked) {
          await loadFolderContents(data.node.id);
        }
      }
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        setError("Failed to open share link");
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    setShareData(null);
    setIsUnlocked(false);
    setFolderNodes([]);
    setBreadcrumbs([]);
    setCurrentFolderId(null);
    setPreviewFile(null);
    setUnsupportedSingleSniffId(null);
    recordedSingleViewKeyRef.current = null;
    setPassword("");
    setOtpSent(false);
    setOtpCode("");
    setPasswordError("");
    setOtpError("");
    fetchShareInfo(controller.signal);
    return () => {
      controller.abort();
      folderAbortRef.current?.abort();
    };
  }, [token]);

  // If unlocked becomes true after initial render, load folder only if not already loaded by fetchShareInfo
  useEffect(() => {
    if (isUnlocked && shareData?.node?.type === "folder" && folderNodes.length === 0 && !folderLoading) {
      loadFolderContents(currentFolderId || shareData.node.id);
    }
  }, [isUnlocked, shareData?.node?.id]);

  // Count 1 file view only when a single-file share is unlocked and opened (never for folders)
  const unlockedSingleNodeId =
    isUnlocked && shareData?.node?.type === "file" ? (shareData.node.id as string) : null;

  useEffect(() => {
    if (!token || !unlockedSingleNodeId) return;
    const viewKey = `${token}:${unlockedSingleNodeId}`;
    if (recordedSingleViewKeyRef.current === viewKey) return;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      recordedSingleViewKeyRef.current = viewKey;
      fetch(`/api/s/${token}/nodes/${unlockedSingleNodeId}/view`, {
        method: "POST",
        credentials: "same-origin",
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (controller.signal.aborted || !data?.ok || !data.counted) return;
          setShareData((prev: any) => {
            if (!prev?.node || prev.node.id !== unlockedSingleNodeId) return prev;
            return {
              ...prev,
              node: {
                ...prev.node,
                viewCount:
                  typeof data.viewCount === "number"
                    ? data.viewCount
                    : (prev.node.viewCount ?? 0) + 1,
                downloadCount:
                  typeof data.downloadCount === "number"
                    ? data.downloadCount
                    : prev.node.downloadCount ?? 0,
              },
            };
          });
        })
        .catch(() => {
          recordedSingleViewKeyRef.current = null;
        });
    }, 50);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, unlockedSingleNodeId]);

  // Keep shared view's downloadCount updated immediately on download completion
  useEffect(() => {
    if (!token || typeof window === "undefined") return;
    const handleDownloaded = (e: Event) => {
      const detail = (e as CustomEvent<{ url?: string; downloadCount?: number }>).detail;
      if (!detail?.url) return;
      const match = detail.url.match(/\/api\/s\/[^/]+\/nodes\/([^/?]+)\/content/);
      const targetNodeId = match?.[1];
      if (!targetNodeId) return;

      setShareData((prev: any) => {
        if (!prev?.node || prev.node.id !== targetNodeId || prev.node.type !== "file") return prev;
        const nextCount =
          typeof detail.downloadCount === "number"
            ? detail.downloadCount
            : (prev.node.downloadCount ?? 0) + 1;
        return {
          ...prev,
          node: { ...prev.node, downloadCount: nextCount },
        };
      });

      setFolderNodes((prev) =>
        prev.map((c) => {
          if (c.id !== targetNodeId || c.type !== "file") return c;
          const nextCount =
            typeof detail.downloadCount === "number"
              ? detail.downloadCount
              : (c.downloadCount ?? 0) + 1;
          return { ...c, downloadCount: nextCount };
        })
      );

      setPreviewFile((prev) => {
        if (!prev || prev.id !== targetNodeId) return prev;
        const nextCount =
          typeof detail.downloadCount === "number"
            ? detail.downloadCount
            : (prev.downloadCount ?? 0) + 1;
        return { ...prev, downloadCount: nextCount };
      });
    };
    window.addEventListener("voyager:file-downloaded", handleDownloaded);
    return () => window.removeEventListener("voyager:file-downloaded", handleDownloaded);
  }, [token]);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUnlockingPassword) return;
    setPasswordError("");
    setIsUnlockingPassword(true);
    try {
      const res = await fetch(`/api/s/${token}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (data.ok) {
        await fetchShareInfo();
      } else {
        setPasswordError(data.error || "Incorrect password");
      }
    } catch {
      setPasswordError("Verification failed");
    } finally {
      setIsUnlockingPassword(false);
    }
  };

  const handleOtpRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isRequestingOtp) return;
    setOtpError("");
    setIsRequestingOtp(true);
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
    } finally {
      setIsRequestingOtp(false);
    }
  };

  const handleOtpVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isVerifyingOtp) return;
    setOtpError("");
    setIsVerifyingOtp(true);
    try {
      const res = await fetch(`/api/s/${token}/otp/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: emailInput, code: otpCode }),
      });
      const data = await res.json();
      if (data.ok) {
        await fetchShareInfo();
      } else {
        setOtpError(data.error || "Invalid verification code");
      }
    } catch {
      setOtpError("Verification failed");
    } finally {
      setIsVerifyingOtp(false);
    }
  };

  const handleOpenFolder = useCallback(
    (folderId: string) => {
      const target = folderNodes.find((n) => n.id === folderId);
      const folderName = target?.name || "Folder";
      loadFolderContents(folderId);
      setBreadcrumbs((prev) =>
        prev.some((b) => b.id === folderId) ? prev : [...prev, { id: folderId, name: folderName }]
      );
    },
    [folderNodes]
  );

  const handleNavigateBreadcrumb = (index: number) => {
    const target = breadcrumbs[index];
    if (target) {
      loadFolderContents(target.id);
      setBreadcrumbs((prev) => prev.slice(0, index + 1));
    }
  };

  const filteredRawNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return folderNodes;
    return folderNodes.filter((n) => (n.name || "").toLowerCase().includes(q));
  }, [folderNodes, searchQuery]);

  const mappedNodes: CloudFile[] = useMemo(() => {
    const shareAllowDownload = Boolean(shareData?.share?.allowDownload);
    return filteredRawNodes.map((child) => {
      const isFolder = child.type === "folder";
      const canDl = Boolean(child.canDownload ?? (shareAllowDownload && !child.downloadRestricted));
      const effectiveRestricted = isFolder
        ? Boolean(child.downloadRestricted || !shareAllowDownload)
        : Boolean(child.downloadRestricted || !canDl);

      const effectiveMime = isFolder
        ? child.mime || "application/x-directory"
        : resolveEffectiveMime(child.name, child.mime);
      const effectiveCategory = isFolder
        ? "folder"
        : resolveEffectiveCategory(child.name, effectiveMime, child.category);

      return {
        id: child.id,
        key: child.id,
        name: child.name,
        size: child.size ?? 0,
        sizeFormatted: child.sizeFormatted || formatBytes(child.size ?? 0),
        lastModified: child.updatedAt || new Date().toISOString(),
        contentType: effectiveMime,
        category: effectiveCategory,
        isFolder,
        parentId: child.parentId ?? currentFolderId,
        previewUrl: !isFolder ? `/api/s/${token}/nodes/${child.id}/content?disposition=inline` : undefined,
        downloadUrl: !isFolder && canDl ? `/api/s/${token}/nodes/${child.id}/content?disposition=attachment` : undefined,
        downloadRestricted: effectiveRestricted,
        ownDownloadRestricted: canDl ? child.ownDownloadRestricted : undefined,
        allowDownload: canDl,
        thumbnail: !isFolder ? child.thumbnail : undefined,
        viewCount: !isFolder ? (child.viewCount ?? 0) : undefined,
        downloadCount: !isFolder ? (child.downloadCount ?? 0) : undefined,
      };
    });
  }, [filteredRawNodes, shareData?.share?.allowDownload, currentFolderId, token]);

  const folderItems = useMemo(() => mappedNodes.filter((f) => f.isFolder), [mappedNodes]);
  const fileItems = useMemo(() => mappedNodes.filter((f) => !f.isFolder), [mappedNodes]);

  const openPreviewFromCard = useCallback(
    (file: CloudFile) => {
      const raw = folderNodes.find((c) => c.id === file.id);
      const canDl = Boolean(
        raw ? raw.canDownload ?? (shareData?.share?.allowDownload && !raw.downloadRestricted) : file.allowDownload
      );
      setPreviewFile({
        id: file.id!,
        name: file.name,
        category: file.category,
        mime: file.contentType,
        size: file.size,
        sizeFormatted: file.sizeFormatted,
        updatedAt: file.lastModified,
        contentUrl: `/api/s/${token}/nodes/${file.id}/content?disposition=inline`,
        downloadUrl: canDl ? `/api/s/${token}/nodes/${file.id}/content?disposition=attachment` : undefined,
        viewTrackUrl: `/api/s/${token}/nodes/${file.id}/view`,
        streamTicketUrl: `/api/s/${token}/nodes/${file.id}/stream-ticket`,
        allowDownload: canDl,
        downloadRestricted: Boolean(file.downloadRestricted || !canDl),
        thumbnail: raw?.thumbnail ?? file.thumbnail,
        viewCount: raw?.viewCount ?? file.viewCount ?? 0,
        downloadCount: raw?.downloadCount ?? file.downloadCount ?? 0,
      });
    },
    [folderNodes, shareData?.share?.allowDownload, token]
  );

  const previewItemsList = useMemo(() => {
    const shareAllowDownload = Boolean(shareData?.share?.allowDownload);
    return folderNodes
      .filter((c) => c.type === "file")
      .map((c) => {
        const canDl = Boolean(c.canDownload ?? (shareAllowDownload && !c.downloadRestricted));
        const effectiveMime = resolveEffectiveMime(c.name, c.mime);
        const effectiveCategory = resolveEffectiveCategory(c.name, effectiveMime, c.category);
        return {
          id: c.id,
          name: c.name,
          category: effectiveCategory,
          mime: effectiveMime,
          size: c.size,
          sizeFormatted: c.sizeFormatted,
          updatedAt: c.updatedAt,
          contentUrl: `/api/s/${token}/nodes/${c.id}/content?disposition=inline`,
          downloadUrl: canDl ? `/api/s/${token}/nodes/${c.id}/content?disposition=attachment` : undefined,
          viewTrackUrl: `/api/s/${token}/nodes/${c.id}/view`,
          streamTicketUrl: `/api/s/${token}/nodes/${c.id}/stream-ticket`,
          allowDownload: canDl,
          downloadRestricted: Boolean(c.downloadRestricted || !canDl),
          thumbnail: c.thumbnail,
          viewCount: c.viewCount ?? 0,
          downloadCount: c.downloadCount ?? 0,
        };
      });
  }, [folderNodes, shareData?.share?.allowDownload, token]);

  if (loading) {
    return (
      <div className="relative min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 font-sans flex flex-col overflow-x-hidden">
        <AnimatedBackground />
        <header className="sticky top-0 z-30 h-16 border-b border-black/[0.08] dark:border-white/[0.08] px-4 sm:px-6 flex items-center justify-between bg-white/80 dark:bg-black/80 backdrop-blur-xl">
          <ShareBrandBadge />
          <ShareThemeToggle isDark={isDark} onToggle={handleToggleTheme} />
        </header>
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="flex flex-col items-center gap-4">
            <div className="w-10 h-10 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
            <p className="text-xs text-slate-500 dark:text-zinc-400">Loading shared item...</p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !shareData) {
    const isDeletedItem =
      errorCode === "SHARED_ITEM_DELETED" ||
      Boolean(error && error.toLowerCase().includes("deleted"));

    return (
      <div className="relative min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 font-sans flex flex-col overflow-x-hidden">
        <AnimatedBackground />
        <header className="sticky top-0 z-30 h-16 border-b border-black/[0.08] dark:border-white/[0.08] px-4 sm:px-6 flex items-center justify-between bg-white/80 dark:bg-black/80 backdrop-blur-xl">
          <ShareBrandBadge />
          <ShareThemeToggle isDark={isDark} onToggle={handleToggleTheme} />
        </header>
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="max-w-md w-full p-8 sm:p-9 rounded-3xl bg-white/95 dark:bg-zinc-950/90 backdrop-blur-xl border border-slate-200 dark:border-white/[0.12] text-center space-y-5 shadow-[0_10px_40px_rgba(0,0,0,0.06)] dark:shadow-[0_0_60px_rgba(225,29,72,0.12)] animate-in fade-in zoom-in-95 duration-300">
            {isDeletedItem ? (
              <>
                <div className="flex flex-col items-center space-y-3">
                  <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-tr from-rose-500/20 to-amber-500/10 text-rose-500 flex items-center justify-center border border-rose-500/30 shadow-lg shadow-rose-500/10">
                    <Trash2 className="w-7 h-7" />
                  </div>
                  <span className="px-3 py-1 rounded-full text-[11px] font-mono font-bold tracking-wider uppercase bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                    File Removed
                  </span>
                </div>
                <div className="space-y-2">
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                    This shared file was deleted
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 leading-relaxed">
                    {error ||
                      "The owner has deleted this shared file or folder, so it is no longer available to view or download."}
                  </p>
                </div>
              </>
            ) : (
              <>
                <div className="w-14 h-14 mx-auto rounded-2xl bg-red-500/10 text-red-500 flex items-center justify-center border border-red-500/20">
                  <Lock className="w-7 h-7" />
                </div>
                <div className="space-y-2">
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">Link Unavailable</h2>
                  <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 leading-relaxed">
                    {error || "This share link is invalid, has expired, or was revoked."}
                  </p>
                </div>
              </>
            )}

            <div className="pt-1">
              <Link
                href="/"
                className="inline-flex items-center justify-center gap-2 w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-xs font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-[1.02] active:scale-[0.98]"
              >
                <Home className="w-4 h-4" />
                <span>Go to VoyagerDrive</span>
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const { share, node } = shareData;

  // 1. Password Gate
  if (share.requiresPassword && !isUnlocked) {
    return (
      <div className="relative min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 font-sans flex flex-col overflow-x-hidden">
        <AnimatedBackground />
        <header className="sticky top-0 z-30 h-16 border-b border-black/[0.08] dark:border-white/[0.08] px-4 sm:px-6 flex items-center justify-between bg-white/80 dark:bg-black/80 backdrop-blur-xl">
          <ShareBrandBadge />
          <ShareThemeToggle isDark={isDark} onToggle={handleToggleTheme} />
        </header>
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="max-w-md w-full p-8 rounded-3xl bg-white/90 dark:bg-zinc-950/90 backdrop-blur-md border border-slate-200 dark:border-white/10 text-center space-y-6 shadow-xl">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-slate-700 dark:text-zinc-200 flex items-center justify-center">
              <KeyRound className="w-6 h-6 text-red-500" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Password Protected</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                Enter the password to access &ldquo;{node.name}&rdquo;
              </p>
            </div>
            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              <input
                type="password"
                placeholder="Enter password"
                value={password}
                disabled={isUnlockingPassword}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-4 py-2.5 bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 shadow-inner disabled:opacity-60"
                required
              />
              {passwordError && <p className="text-xs text-red-500">{passwordError}</p>}
              <button
                type="submit"
                disabled={isUnlockingPassword || !password}
                className="w-full py-2.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-sm font-semibold transition-colors cursor-pointer shadow-md shadow-red-600/30 disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                {isUnlockingPassword ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Unlocking...</span>
                  </>
                ) : (
                  <span>Unlock</span>
                )}
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // 2. Email OTP Gate
  if (share.requiresOtp && !isUnlocked) {
    return (
      <div className="relative min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 font-sans flex flex-col overflow-x-hidden">
        <AnimatedBackground />
        <header className="sticky top-0 z-30 h-16 border-b border-black/[0.08] dark:border-white/[0.08] px-4 sm:px-6 flex items-center justify-between bg-white/80 dark:bg-black/80 backdrop-blur-xl">
          <ShareBrandBadge />
          <ShareThemeToggle isDark={isDark} onToggle={handleToggleTheme} />
        </header>
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="max-w-md w-full p-8 rounded-3xl bg-white/90 dark:bg-zinc-950/90 backdrop-blur-md border border-slate-200 dark:border-white/10 text-center space-y-6 shadow-xl">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-slate-700 dark:text-zinc-200 flex items-center justify-center">
              <Mail className="w-6 h-6 text-red-500" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Verify Your Identity</h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                This item was shared with {share.invitedEmail || "a specific email address"}.
              </p>
            </div>

            {!otpSent ? (
              <form onSubmit={handleOtpRequest} className="space-y-4">
                <input
                  type="email"
                  placeholder="Enter your email"
                  value={emailInput}
                  disabled={isRequestingOtp}
                  onChange={(e) => setEmailInput(e.target.value)}
                  className="w-full px-4 py-2.5 bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 shadow-inner disabled:opacity-60"
                  required
                />
                {otpError && <p className="text-xs text-red-500">{otpError}</p>}
                <button
                  type="submit"
                  disabled={isRequestingOtp || !emailInput.trim()}
                  className="w-full py-2.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-sm font-semibold transition-colors cursor-pointer shadow-md shadow-red-600/30 disabled:opacity-60 inline-flex items-center justify-center gap-2"
                >
                  {isRequestingOtp ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Sending Code...</span>
                    </>
                  ) : (
                    <span>Send Verification Code</span>
                  )}
                </button>
              </form>
            ) : (
              <form onSubmit={handleOtpVerify} className="space-y-4">
                <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">{otpMsg}</p>
                <input
                  type="text"
                  maxLength={6}
                  placeholder="6-digit code"
                  value={otpCode}
                  disabled={isVerifyingOtp}
                  onChange={(e) => setOtpCode(e.target.value)}
                  className="w-full px-4 py-2.5 bg-slate-50 dark:bg-black border border-slate-200 dark:border-white/10 rounded-xl text-center text-lg font-mono tracking-widest text-slate-900 dark:text-white focus:outline-none focus:border-red-500 shadow-inner disabled:opacity-60"
                  required
                />
                {otpError && <p className="text-xs text-red-500">{otpError}</p>}
                <button
                  type="submit"
                  disabled={isVerifyingOtp || !otpCode.trim()}
                  className="w-full py-2.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-sm font-semibold transition-colors cursor-pointer shadow-md shadow-red-600/30 disabled:opacity-60 inline-flex items-center justify-center gap-2"
                >
                  {isVerifyingOtp ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Verifying...</span>
                    </>
                  ) : (
                    <span>Verify &amp; Open</span>
                  )}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 3. Unlocked Content View (File or Folder)
  const contentUrl = `/api/s/${token}/nodes/${node.id}/content?disposition=inline`;
  const downloadUrl = `/api/s/${token}/nodes/${node.id}/content?disposition=attachment`;
  const canDownloadRoot = Boolean(share.allowDownload && !node.downloadRestricted);
  const rootEffectiveMime =
    node.type === "folder" ? node.mime : resolveEffectiveMime(node.name, node.mime);
  const rootEffectiveCategory =
    node.type === "folder"
      ? "folder"
      : resolveEffectiveCategory(node.name, rootEffectiveMime, node.category);
  const rootCodeCheck =
    node.type === "file"
      ? isPreviewableCodeOrTextFile(node.name, rootEffectiveMime, rootEffectiveCategory, node.size)
      : { previewable: false, sniffRequired: false };
  const rootIsCodePreview =
    node.type === "file" &&
    rootCodeCheck.previewable &&
    unsupportedSingleSniffId !== node.id;

  return (
    <div
      onContextMenu={(e) => {
        if (!canDownloadRoot) e.preventDefault();
      }}
      onKeyDownCapture={(e) => {
        if (!canDownloadRoot && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
        }
      }}
      className="relative min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 font-sans flex flex-col overflow-x-hidden"
    >
      <AnimatedBackground />

      {/* Top Glassmorphic Bar matching VoyagerDrive Navbar */}
      <header className="sticky top-0 z-30 h-16 border-b border-black/[0.08] dark:border-white/[0.08] px-4 sm:px-6 flex items-center justify-between gap-3 bg-white/80 dark:bg-black/80 backdrop-blur-xl shadow-sm">
        <div className="flex items-center gap-3 min-w-0">
          <ShareBrandBadge />
          <div className="h-5 w-px bg-black/[0.08] dark:bg-white/[0.12] shrink-0" />
          <span className="text-[11px] px-2.5 py-0.5 rounded-md uppercase tracking-wider font-semibold bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20 shrink-0">
            {node.type === "folder" ? "Folder" : rootEffectiveCategory}
          </span>
          <h1 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white truncate max-w-[140px] sm:max-w-xs md:max-w-md" title={node.name}>
            {node.name}
          </h1>
          {node.type === "file" && node.sizeFormatted && (
            <span className="hidden lg:inline-block text-[11px] font-mono text-slate-500 dark:text-zinc-400 shrink-0">
              {node.sizeFormatted}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          {node.type === "file" && (
            <div className="inline-flex items-center gap-2.5 px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-black/[0.06] dark:border-white/[0.1] text-[11px] font-medium text-slate-600 dark:text-zinc-300 tabular-nums">
              <span
                className="inline-flex items-center gap-1"
                title={`${node.viewCount ?? 0} ${node.viewCount === 1 ? "view" : "views"}`}
              >
                <Eye className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
                <span>{(node.viewCount ?? 0).toLocaleString()}</span>
                <span className="hidden xl:inline">{node.viewCount === 1 ? "view" : "views"}</span>
              </span>
              <span className="h-3 w-px bg-black/10 dark:bg-white/15" />
              <span
                className="inline-flex items-center gap-1"
                title={`${node.downloadCount ?? 0} ${node.downloadCount === 1 ? "download" : "downloads"}`}
              >
                <Download className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
                <span>{(node.downloadCount ?? 0).toLocaleString()}</span>
                <span className="hidden xl:inline">{node.downloadCount === 1 ? "download" : "downloads"}</span>
              </span>
            </div>
          )}

          {!canDownloadRoot && (
            <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-black/[0.06] dark:border-white/[0.1] text-[11px] font-medium text-slate-600 dark:text-zinc-300">
              <Eye className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
              <span>View Only</span>
            </span>
          )}

          {canDownloadRoot ? (
            node.type === "file" ? (
              <button
                onClick={() => downloadFile(downloadUrl, node.name, node.size)}
                className="inline-flex items-center gap-2 px-3 sm:px-4 py-2 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-xs font-semibold shadow-lg shadow-red-600/30 transition-all hover:scale-105 active:scale-95 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span className="hidden sm:inline">Download ({node.sizeFormatted})</span>
                <span className="sm:hidden">Download</span>
              </button>
            ) : null
          ) : (
            <div
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-xs font-semibold"
              title="Download restricted by owner"
            >
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">Download Restricted</span>
            </div>
          )}

          <ShareThemeToggle isDark={isDark} onToggle={handleToggleTheme} />
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 w-full max-w-7xl mx-auto p-4 sm:p-6 lg:p-8 flex flex-col">
        {node.type === "folder" ? (
          <div className="w-full space-y-5">
            {/* Toolbar: Breadcrumbs + Filter + Count + Grid/List Switcher */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-black/[0.06] dark:border-white/[0.06]">
              {/* Left: Back button & Breadcrumbs */}
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400 flex-wrap min-w-0">
                {breadcrumbs.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleNavigateBreadcrumb(breadcrumbs.length - 2)}
                    className="p-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:text-red-500 dark:hover:text-red-400 shadow-sm transition-colors cursor-pointer"
                    title="Back to parent folder"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </button>
                )}

                <div className="flex items-center gap-1 flex-wrap min-w-0">
                  {breadcrumbs.map((b, idx) => (
                    <React.Fragment key={`${idx}-${b.id}`}>
                      {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-600 shrink-0" />}
                      <button
                        type="button"
                        onClick={() => handleNavigateBreadcrumb(idx)}
                        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg transition-colors cursor-pointer truncate max-w-[180px] sm:max-w-xs ${
                          idx === breadcrumbs.length - 1
                            ? "font-semibold text-slate-900 dark:text-white bg-black/[0.04] dark:bg-white/[0.06]"
                            : "hover:text-red-500 dark:hover:text-red-400 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                        }`}
                      >
                        {idx === 0 && <Folder className="w-3.5 h-3.5 text-red-500 fill-red-500/20 shrink-0" />}
                        <span className="truncate">{b.name}</span>
                      </button>
                    </React.Fragment>
                  ))}
                </div>
              </div>

              {/* Right: Local Search + Item count + View Mode Toggle */}
              <div className="flex items-center gap-2 sm:gap-3 self-end sm:self-auto">
                {/* Read-only local folder filter */}
                <div className="relative w-44 sm:w-56">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter in folder..."
                    className="w-full pl-8 pr-7 py-1.5 rounded-xl bg-white/90 dark:bg-zinc-900/90 border border-slate-200 dark:border-white/10 text-xs text-slate-800 dark:text-slate-100 placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-red-500 shadow-sm"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-red-500 cursor-pointer"
                      title="Clear filter"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <span className="hidden md:inline-block text-xs text-slate-500 dark:text-zinc-400 font-medium whitespace-nowrap">
                  {mappedNodes.length} {mappedNodes.length === 1 ? "item" : "items"}
                </span>

                {/* Grid / List View Switcher */}
                <div className="flex items-center bg-slate-200/80 dark:bg-zinc-900 p-0.5 rounded-xl border border-slate-200 dark:border-white/10 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleSetViewMode("grid")}
                    className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                      viewMode === "grid"
                        ? "bg-white dark:bg-white/10 text-slate-900 dark:text-white shadow-sm"
                        : "text-slate-500 dark:text-zinc-500 hover:text-slate-900 dark:hover:text-white"
                    }`}
                    title="Grid View"
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetViewMode("list")}
                    className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                      viewMode === "list"
                        ? "bg-white dark:bg-white/10 text-slate-900 dark:text-white shadow-sm"
                        : "text-slate-500 dark:text-zinc-500 hover:text-slate-900 dark:hover:text-white"
                    }`}
                    title="List View"
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Folder Contents Area */}
            {folderLoading ? (
              <div className="py-24 flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-zinc-400">
                <Loader2 className="w-7 h-7 text-red-500 animate-spin" />
                <span className="text-xs">Loading folder contents...</span>
              </div>
            ) : mappedNodes.length === 0 ? (
              <div className="py-24 flex flex-col items-center justify-center text-center gap-4 text-slate-500 dark:text-zinc-500 border border-dashed border-slate-300 dark:border-white/10 rounded-3xl bg-white/50 dark:bg-zinc-950/30">
                <FolderOpen className="w-12 h-12 text-slate-400 dark:text-zinc-600" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-700 dark:text-zinc-300">
                    {searchQuery ? "No matching items" : "Folder is empty"}
                  </h3>
                  <p className="text-xs mt-1">
                    {searchQuery
                      ? "Try clearing your search filter to view all shared files."
                      : "This shared folder does not contain any items yet."}
                  </p>
                </div>
              </div>
            ) : viewMode === "grid" ? (
              <div className="space-y-6">
                {folderItems.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                      <Folder className="w-4 h-4 text-red-500 fill-red-500/20" />
                      <span>Folders ({folderItems.length})</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3 sm:gap-4">
                      {folderItems.map((file) => (
                        <FileCard
                          key={file.id}
                          file={file}
                          readOnly
                          onPreview={openPreviewFromCard}
                          onOpenFolder={handleOpenFolder}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {fileItems.length > 0 && (
                  <div className="space-y-3">
                    {folderItems.length > 0 && (
                      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 pt-3 border-t border-slate-200 dark:border-white/5">
                        <FileText className="w-4 h-4 text-blue-500" />
                        <span>Files ({fileItems.length})</span>
                      </div>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3 sm:gap-4">
                      {fileItems.map((file) => (
                        <FileCard
                          key={file.id}
                          file={file}
                          readOnly
                          onPreview={openPreviewFromCard}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white/85 dark:bg-zinc-950/70 overflow-x-auto shadow-sm backdrop-blur-md">
                <table className="w-full text-left border-collapse min-w-[500px]">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-white/10 text-[11px] font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider bg-slate-50/70 dark:bg-white/[0.02]">
                      <th className="py-2.5 px-3 sm:px-4">Name</th>
                      <th className="py-2.5 px-4 hidden sm:table-cell">Category</th>
                      <th className="py-2.5 px-3 sm:px-4">Size</th>
                      <th className="py-2.5 px-3 hidden sm:table-cell">Stats</th>
                      <th className="py-2.5 px-4 hidden md:table-cell">Modified</th>
                      <th className="py-2.5 px-3 sm:px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {folderItems.map((file) => (
                      <FileTableRow
                        key={file.id}
                        file={file}
                        readOnly
                        onPreview={openPreviewFromCard}
                        onOpenFolder={handleOpenFolder}
                      />
                    ))}
                    {fileItems.map((file) => (
                      <FileTableRow
                        key={file.id}
                        file={file}
                        readOnly
                        onPreview={openPreviewFromCard}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="w-full max-w-5xl flex items-center justify-center">
              {rootEffectiveCategory === "image" ||
              rootEffectiveMime?.startsWith("image/") ||
              /\.(png|jpe?g|gif|webp|svg|bmp|ico|cur|tiff?|avif|apng|heic|heif)$/i.test(node.name) ? (
                <div className="w-full rounded-3xl border border-slate-200 dark:border-white/10 bg-white/95 dark:bg-zinc-950/95 overflow-hidden shadow-lg p-2">
                  <ImageViewer
                    src={contentUrl}
                    filename={node.name}
                    fileSize={node.size}
                    allowDownload={canDownloadRoot}
                    streamTicketUrl={`/api/s/${token}/nodes/${node.id}/stream-ticket`}
                    downloadUrl={canDownloadRoot ? downloadUrl : undefined}
                    posterThumbnail={node.thumbnail}
                  />
                </div>
              ) : rootEffectiveCategory === "video" ? (
                <div className="w-full flex items-center justify-center">
                  <VideoPlayer
                    src={contentUrl}
                    filename={node.name}
                    allowDownload={canDownloadRoot}
                    streamTicketUrl={`/api/s/${token}/nodes/${node.id}/stream-ticket`}
                    poster={node.thumbnail}
                  />
                </div>
              ) : rootEffectiveCategory === "audio" ? (
                <div className="w-full flex items-center justify-center py-6">
                  <AudioPlayer
                    src={contentUrl}
                    filename={node.name}
                    sizeFormatted={node.sizeFormatted}
                    allowDownload={canDownloadRoot}
                    streamTicketUrl={`/api/s/${token}/nodes/${node.id}/stream-ticket`}
                  />
                </div>
              ) : isPdfFile(node.name, rootEffectiveMime) ? (
                <PdfViewer
                  src={contentUrl}
                  filename={node.name}
                  fileSize={node.size}
                  allowDownload={canDownloadRoot}
                  streamTicketUrl={`/api/s/${token}/nodes/${node.id}/stream-ticket`}
                  downloadUrl={canDownloadRoot ? downloadUrl : undefined}
                />
              ) : rootIsCodePreview ? (
                <div className="w-full">
                  <CodePreviewViewer
                    src={contentUrl}
                    filename={node.name}
                    mime={rootEffectiveMime}
                    fileSize={node.size}
                    allowDownload={canDownloadRoot}
                    downloadUrl={canDownloadRoot ? downloadUrl : undefined}
                    streamTicketUrl={`/api/s/${token}/nodes/${node.id}/stream-ticket`}
                    persistWrapPreference={false}
                    sniffBinary={rootCodeCheck.sniffRequired}
                    onUnsupportedBinary={() => setUnsupportedSingleSniffId(node.id)}
                  />
                </div>
              ) : (
                <div className="w-full max-w-md p-10 text-center rounded-3xl border border-slate-200 dark:border-white/10 bg-white/90 dark:bg-zinc-950/90 backdrop-blur-md shadow-xl space-y-4">
                  <div className="w-16 h-16 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto text-red-500">
                    <File className="w-8 h-8" />
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-slate-800 dark:text-white">{node.name}</h3>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1 font-mono">
                      {node.sizeFormatted} • Preview not available for this format
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-2 tabular-nums">
                      {(node.viewCount ?? 0).toLocaleString()} {node.viewCount === 1 ? "view" : "views"} ·{" "}
                      {(node.downloadCount ?? 0).toLocaleString()} {node.downloadCount === 1 ? "download" : "downloads"}
                    </p>
                  </div>
                  {canDownloadRoot ? (
                    <button
                      onClick={() => downloadFile(downloadUrl, node.name, node.size)}
                      className="mt-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-xs font-semibold shadow-lg shadow-red-500/25 transition-transform hover:scale-105 active:scale-95 cursor-pointer inline-flex items-center gap-2"
                    >
                      <Download className="w-4 h-4" />
                      Download File
                    </button>
                  ) : (
                    <p className="text-xs font-medium text-rose-500 flex items-center justify-center gap-1.5 pt-2">
                      <ShieldAlert className="w-4 h-4" />
                      Download restricted by file owner
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Preview Modal for files inside folder */}
      {previewFile && (
        <FilePreviewModal
          file={previewFile}
          itemsList={previewItemsList}
          onClose={() => setPreviewFile(null)}
          onNavigate={(item) => setPreviewFile(item)}
          onStatsUpdate={(nodeId, statsPatch) => {
            setFolderNodes((prev) =>
              prev.map((c) =>
                c.id === nodeId
                  ? {
                      ...c,
                      viewCount:
                        typeof statsPatch.viewCount === "number"
                          ? statsPatch.viewCount
                          : c.viewCount,
                      downloadCount:
                        typeof statsPatch.downloadCount === "number"
                          ? statsPatch.downloadCount
                          : c.downloadCount,
                    }
                  : c
              )
            );
          }}
        />
      )}
    </div>
  );
}
