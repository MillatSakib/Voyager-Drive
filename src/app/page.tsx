"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  LayoutGrid,
  List,
  ArrowUpDown,
  RefreshCw,
  FolderOpen,
  Sparkles,
  Plus,
  ChevronDown,
  Check,
  FolderPlus,
  Folder,
  FileText,
  ChevronRight,
  ArrowLeft,
  Home,
  AlertTriangle,
  Cpu,
  Trash2,
  Upload,
  FolderUp,
  HardDrive,
  Loader2,
} from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { Sidebar } from "@/components/Sidebar";
import { FileCard } from "@/components/FileCard";
import { FileTableRow } from "@/components/FileTableRow";
import { FilePreviewModal } from "@/components/FilePreviewModal";
import { CreateFolderModal } from "@/components/CreateFolderModal";
import { DeleteConfirmModal } from "@/components/DeleteConfirmModal";
import { UploadDrawer } from "@/components/UploadDrawer";
import { DragDropOverlay } from "@/components/DragDropOverlay";
import { LoginScreen } from "@/components/LoginScreen";
import { AnimatedBackground } from "@/components/AnimatedBackground";
import { ShareDialog } from "@/components/ShareDialog";
import { SectorMap } from "@/components/SectorMap";
import { AddBucketModal } from "@/components/AddBucketModal";
import { UserSettingsModal } from "@/components/UserSettingsModal";
import { ContextMenu, WorkspaceContextMenu } from "@/components/ContextMenu";
import { RenameModal } from "@/components/RenameModal";
import { MoveCopyModal } from "@/components/MoveCopyModal";
import { CloudFile, StorageStats, UploadProgressItem } from "@/lib/types";
import {
  formatBytes,
  downloadFile,
  downloadManager,
  createSpeedTracker,
  HttpRequestError,
  parseApiJsonResponse,
  fetchApiJson,
  retryTransientAsync,
} from "@/lib/utils";
import { clearPdfThumbCache } from "@/lib/pdfjs";
import { generateUploadThumbnail } from "@/lib/thumbnailClient";
import {
  computeUploadedBytesFromChunkIndexes,
  deleteServerUploadSession,
  resolveOrStartUploadSession,
} from "@/lib/uploadResume";
import {
  syncMediaPreferenceFromProfile,
  clearClientMediaSessionState,
} from "@/lib/mediaPreference";
import {
  CachedDriveNode,
  DriveSnapshot,
  normalizeApiNode,
  queryDriveSnapshot,
  resolveFolderBreadcrumbsFromCache,
  upsertNodesInSnapshot,
  updateNodeStatsInSnapshot,
  updateNodeThumbnailInSnapshot,
  renameNodeInSnapshot,
  toggleStarInSnapshot,
  setDownloadRestrictedInSnapshot,
  moveNodeInSnapshot,
  trashNodesInSnapshot,
  deleteNodesInSnapshot,
  emptyTrashInSnapshot,
} from "@/lib/driveCache";

interface BreadcrumbItem {
  id: string | null;
  name: string;
}

export default function DrivePage() {
  const [isDark, setIsDark] = useState(true);

  // Sync theme with document.documentElement
  useEffect(() => {
    const isCurrentlyDark = document.documentElement.classList.contains("dark");
    setIsDark(isCurrentlyDark);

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

  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [userProfile, setUserProfile] = useState<any>(null);
  const isAdmin = userProfile?.role === "owner" || userProfile?.role === "admin";
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const lastSessionRefreshAtRef = useRef<number>(0);
  const isRefreshingSessionRef = useRef<boolean>(false);
  const hasActiveUploadRef = useRef<boolean>(false);
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const uploadServerIdsRef = useRef<Map<string, { uploadId: string; nodeId?: string }>>(new Map());
  const uploadRetryMetaRef = useRef<
    Map<
      string,
      {
        file: File;
        targetParentId?: string | null;
        skipRefetch: boolean;
        maxChunkConcurrency: number;
        serverUploadId?: string;
        nodeId?: string;
        folderPath?: string[];
        baseFolderId?: string | null;
      }
    >
  >(new Map());
  const cancelledUploadIdsRef = useRef<Set<string>>(new Set());
  const workerFailedUploadIdsRef = useRef<Set<string>>(new Set());
  const authEpochRef = useRef<number>(0);
  const snapshotAbortRef = useRef<AbortController | null>(null);

  // Drive state (backed by in-memory JSON snapshot)
  const [driveSnapshot, setDriveSnapshot] = useState<DriveSnapshot | null>(null);
  const driveSnapshotRef = useRef<DriveSnapshot | null>(null);
  const isSnapshotLoadingRef = useRef<boolean>(false);
  const [files, setFiles] = useState<CloudFile[]>([]);
  const [globalCategoryCounts, setGlobalCategoryCounts] = useState<Record<string, number>>({});
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>([
    { id: null, name: "Home" },
  ]);
  const [currentCategory, setCurrentCategory] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Storage Stats
  const [stats, setStats] = useState<StorageStats | null>(null);

  const updateDriveSnapshot = useCallback(
    (updater: DriveSnapshot | null | ((prev: DriveSnapshot | null) => DriveSnapshot | null)) => {
      const next =
        typeof updater === "function" ? updater(driveSnapshotRef.current) : updater;
      driveSnapshotRef.current = next;
      setDriveSnapshot(next);
    },
    []
  );

  // Modals & Drawers
  const [previewFile, setPreviewFile] = useState<CloudFile | null>(null);
  const [shareNode, setShareNode] = useState<{ id: string; name: string } | null>(null);
  const [isCreateFolderOpen, setIsCreateFolderOpen] = useState(false);
  const [deleteTargetKey, setDeleteTargetKey] = useState<string | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isEmptyTrashModalOpen, setIsEmptyTrashModalOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBatchDeleteModalOpen, setIsBatchDeleteModalOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; file: CloudFile } | null>(null);
  const [workspaceContextMenu, setWorkspaceContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [renameTarget, setRenameTarget] = useState<CloudFile | null>(null);
  const [moveCopyTarget, setMoveCopyTarget] = useState<{ file: CloudFile; mode: "move" | "copy" } | null>(null);
  const [isAddBucketOpen, setIsAddBucketOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [starringIds, setStarringIds] = useState<string[]>([]);
  const [backgroundTasks, setBackgroundTasks] = useState<Array<{ id: string; label: string }>>([]);
  const pendingNodeActionKeysRef = useRef<Set<string>>(new Set());

  const runWithBackgroundIndicator = useCallback(
    async <T,>(label: string, task: () => Promise<T>, lockKey?: string): Promise<T | undefined> => {
      if (lockKey && pendingNodeActionKeysRef.current.has(lockKey)) {
        return undefined;
      }
      if (lockKey) {
        pendingNodeActionKeysRef.current.add(lockKey);
      }
      const taskId = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setBackgroundTasks((prev) => [...prev, { id: taskId, label }]);
      try {
        return await task();
      } finally {
        setBackgroundTasks((prev) => prev.filter((t) => t.id !== taskId));
        if (lockKey) {
          pendingNodeActionKeysRef.current.delete(lockKey);
        }
      }
    },
    []
  );

  // Upload input refs & edit permissions
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [currentFolderCanEdit, setCurrentFolderCanEdit] = useState<boolean>(true);

  // Upload Queue
  const [uploadQueue, setUploadQueue] = useState<UploadProgressItem[]>([]);
  const uploadQueueRef = useRef<UploadProgressItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    uploadQueueRef.current = uploadQueue;
    hasActiveUploadRef.current = uploadQueue.some(
      (u) => u.status === "uploading" || u.status === "pending"
    );
  }, [uploadQueue]);

  // Browser default warning on refresh/close while uploading + best-effort beacon abort of unfinalized sessions on unload
  const uploadActive = uploadQueue.some((u) => u.status === "uploading" || u.status === "pending");
  const hasServerUploadSessions = uploadQueue.some(
    (u) =>
      u.status === "uploading" ||
      u.status === "pending" ||
      (u.status === "error" && u.canRetry !== false && u.error !== "Cancelled")
  );
  useEffect(() => {
    if (!uploadActive && !hasServerUploadSessions) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!uploadActive) return;
      e.preventDefault();
      e.returnValue = "";
    };
    const handlePageHide = () => {
      const seenIds = new Set<string>();
      const targets: Array<{ uploadId: string; nodeId?: string }> = [];
      for (const entry of uploadServerIdsRef.current.values()) {
        if (!seenIds.has(entry.uploadId)) {
          seenIds.add(entry.uploadId);
          targets.push(entry);
        }
      }
      for (const meta of uploadRetryMetaRef.current.values()) {
        if (meta.serverUploadId && !seenIds.has(meta.serverUploadId)) {
          seenIds.add(meta.serverUploadId);
          targets.push({ uploadId: meta.serverUploadId, nodeId: meta.nodeId });
        }
      }
      for (const { uploadId, nodeId } of targets) {
        const query = nodeId ? `?nodeId=${encodeURIComponent(nodeId)}` : "";
        const url = `/api/uploads/${encodeURIComponent(uploadId)}/abort${query}`;
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
          navigator.sendBeacon(url);
        } else {
          fetch(url, { method: "POST", keepalive: true }).catch(() => {});
        }
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [uploadActive, hasServerUploadSessions]);

  const resetSessionState = useCallback(
    (opts?: { expired?: boolean; clearHash?: boolean }) => {
      authEpochRef.current += 1;
      snapshotAbortRef.current?.abort();
      snapshotAbortRef.current = null;
      isSnapshotLoadingRef.current = false;

      for (const controller of uploadControllersRef.current.values()) {
        controller.abort();
      }
      uploadControllersRef.current.clear();
      uploadServerIdsRef.current.clear();
      uploadRetryMetaRef.current.clear();
      cancelledUploadIdsRef.current.clear();
      workerFailedUploadIdsRef.current.clear();
      setUploadQueue([]);

      downloadManager.cancelAll();
      clearPdfThumbCache();
      clearClientMediaSessionState();

      if (typeof navigator !== "undefined" && navigator.serviceWorker?.controller) {
        try {
          navigator.serviceWorker.controller.postMessage({ type: "LOGOUT" });
        } catch {}
      }

      setUserProfile(null);
      updateDriveSnapshot(null);
      setFiles([]);
      setStats(null);
      setGlobalCategoryCounts({});
      setPreviewFile(null);
      setShareNode(null);
      setIsCreateFolderOpen(false);
      setDeleteTargetKey(null);
      setIsDeleteModalOpen(false);
      setIsEmptyTrashModalOpen(false);
      setSelectedIds(new Set());
      setIsBatchDeleteModalOpen(false);
      setContextMenu(null);
      setWorkspaceContextMenu(null);
      setRenameTarget(null);
      setMoveCopyTarget(null);
      setIsAddBucketOpen(false);
      setIsSettingsOpen(false);
      setCurrentFolderId(null);
      setCurrentCategory("all");
      setSearchQuery("");
      setBreadcrumbs([{ id: null, name: "Home" }]);

      if (opts?.clearHash !== false && typeof window !== "undefined" && window.location.hash) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }

      setIsAuthenticated(false);
    },
    [updateDriveSnapshot]
  );

  const buildStatsFromBuckets = useCallback(
    (
      buckets: Array<{
        capacityBytes: number;
        usedBytes: number;
        reservedBytes: number;
        status?: string;
      }>,
      totalFilesCount: number
    ): StorageStats => {
      const total = buckets.reduce((acc, b) => acc + b.capacityBytes, 0);
      const used = buckets.reduce((acc, b) => acc + b.usedBytes + b.reservedBytes, 0);
      const pct = total > 0 ? Math.round((used / total) * 100) : 0;
      const activeCount = buckets.filter((b) => !b.status || b.status === "active").length;
      const offlineCount = buckets.filter((b) => b.status === "offline").length;
      const readonlyCount = buckets.filter((b) => b.status === "readonly").length;

      let bucketLabel = "0 Active Buckets";
      if (buckets.length > 0) {
        if (activeCount === buckets.length) {
          bucketLabel = `${activeCount} Active Bucket${activeCount > 1 ? "s" : ""}`;
        } else if (activeCount > 0) {
          bucketLabel = `${activeCount}/${buckets.length} Active (${
            offlineCount > 0 ? `${offlineCount} Offline` : `${readonlyCount} Read-Only`
          })`;
        } else if (offlineCount > 0) {
          bucketLabel = `${offlineCount} Offline Bucket${offlineCount > 1 ? "s" : ""}`;
        } else {
          bucketLabel = `${readonlyCount || buckets.length} Read-Only Bucket${buckets.length > 1 ? "s" : ""}`;
        }
      }

      return {
        usedBytes: used,
        totalBytes: total,
        usedFormatted: formatBytes(used),
        totalFormatted: formatBytes(total),
        percentUsed: pct,
        totalFiles: totalFilesCount,
        isR2Configured: activeCount > 0,
        bucketName: bucketLabel,
        bucketsCount: buckets.length,
        activeBucketsCount: activeCount,
        offlineBucketsCount: offlineCount,
        readonlyBucketsCount: readonlyCount,
      };
    },
    []
  );

  // Single-roundtrip boot: validates session AND fetches full snapshot + buckets together
  const checkAuth = useCallback(async () => {
    const requestEpoch = authEpochRef.current;
    try {
      const res = await fetch("/api/nodes?snapshot=1&bootstrap=1", { cache: "no-store" });
      if (res.status === 401) {
        resetSessionState({ clearHash: false });
        return;
      }
      const data = await res.json();
      if (authEpochRef.current !== requestEpoch) return;

      if (res.ok && data.ok && data.user) {
        lastSessionRefreshAtRef.current = Date.now();
        const ownedNodes: CachedDriveNode[] = Array.isArray(data.nodes)
          ? data.nodes.map(normalizeApiNode)
          : [];
        const sharedNodes: CachedDriveNode[] = Array.isArray(data.sharedNodes)
          ? data.sharedNodes.map(normalizeApiNode)
          : [];
        const readyFileCount = ownedNodes.filter((n) => n.status === "ready" && n.type === "file").length;
        const computedStats = Array.isArray(data.buckets)
          ? buildStatsFromBuckets(data.buckets, readyFileCount)
          : driveSnapshotRef.current?.stats || null;

        const newSnapshot: DriveSnapshot = {
          userId: data.user.id,
          loadedAt: Date.now(),
          nodes: ownedNodes,
          sharedNodes,
          sharedSubfolders: {},
          stats: computedStats,
        };
        updateDriveSnapshot(newSnapshot);
        if (computedStats) {
          setStats(computedStats);
        }

        setUserProfile((prev: any) => {
          if (prev?.id && prev.id !== data.user?.id) {
            authEpochRef.current += 1;
          }
          return data.user;
        });
        setIsAuthenticated(true);
        if (data.user.preferences) {
          syncMediaPreferenceFromProfile(data.user.preferences);
        }
      } else {
        resetSessionState({ clearHash: false });
      }
    } catch {
      resetSessionState({ clearHash: false });
    }
  }, [buildStatsFromBuckets, resetSessionState, updateDriveSnapshot]);

  // Slide backend session silently while site is open or user interacts
  const refreshSession = useCallback(
    async (opts?: { force?: boolean; minIntervalMs?: number }) => {
      if (isRefreshingSessionRef.current) return;
      const now = Date.now();
      const minInterval = opts?.minIntervalMs ?? 5000;
      if (!opts?.force && now - lastSessionRefreshAtRef.current < minInterval) {
        return;
      }

      isRefreshingSessionRef.current = true;
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (res.status === 401) {
          resetSessionState({ expired: true, clearHash: true });
          return;
        }
        if (res.ok) {
          const data = await res.json();
          if (data.ok) {
            lastSessionRefreshAtRef.current = Date.now();
          }
        }
      } catch {
        // Ignore transient network errors during background session refresh
      } finally {
        isRefreshingSessionRef.current = false;
      }
    },
    [resetSessionState]
  );

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  // Keep backend session alive continuously while the site stays open; expires 10m after closing site
  useEffect(() => {
    if (!isAuthenticated) return;
    const heartbeat = setInterval(() => {
      refreshSession({ force: true });
    }, 2 * 60_000);
    return () => clearInterval(heartbeat);
  }, [isAuthenticated, refreshSession]);

  // Also refresh token on user interaction or returning to the tab
  useEffect(() => {
    if (!isAuthenticated) return;

    const handleActivity = () => {
      const now = Date.now();
      if (now - lastSessionRefreshAtRef.current >= 45_000) {
        refreshSession({ minIntervalMs: 45_000 });
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        refreshSession({ minIntervalMs: 15_000 });
      }
    };

    window.addEventListener("pointerdown", handleActivity, { passive: true });
    window.addEventListener("keydown", handleActivity, { passive: true });
    window.addEventListener("touchstart", handleActivity, { passive: true });
    window.addEventListener("scroll", handleActivity, { passive: true, capture: true });
    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);

    return () => {
      window.removeEventListener("pointerdown", handleActivity);
      window.removeEventListener("keydown", handleActivity);
      window.removeEventListener("touchstart", handleActivity);
      window.removeEventListener("scroll", handleActivity, { capture: true });
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
    };
  }, [isAuthenticated, refreshSession]);

  // Load cluster stats (used when bucket configuration or physical utilization changes)
  const loadStats = useCallback(async (force = false) => {
    if (!force && driveSnapshotRef.current?.stats) {
      setStats(driveSnapshotRef.current.stats);
      return driveSnapshotRef.current.stats;
    }
    try {
      const res = await fetch("/api/admin/buckets");
      const data = await res.json();
      if (data.ok && data.buckets) {
        const totalFilesCount =
          driveSnapshotRef.current?.nodes.filter((n) => n.status === "ready" && n.type === "file")
            .length || 0;
        const computedStats = buildStatsFromBuckets(data.buckets, totalFilesCount);
        setStats(computedStats);
        updateDriveSnapshot((prev) => (prev ? { ...prev, stats: computedStats } : prev));
        return computedStats;
      }
    } catch {}
    return null;
  }, [buildStatsFromBuckets, updateDriveSnapshot]);

  // Fetch complete drive JSON snapshot once per session or on explicit refresh (single request)
  const loadDriveSnapshot = useCallback(
    async (force = false) => {
      if (!isAuthenticated || !userProfile?.id) return;
      if (!force && driveSnapshotRef.current?.userId === userProfile.id) {
        return;
      }
      if (isSnapshotLoadingRef.current && !force) return;

      if (force) {
        snapshotAbortRef.current?.abort();
      }
      const abortController = new AbortController();
      snapshotAbortRef.current = abortController;
      const requestEpoch = authEpochRef.current;

      isSnapshotLoadingRef.current = true;
      setIsLoading(true);
      setError(null);

      try {
        const snapshotRes = await fetch("/api/nodes?snapshot=1&bootstrap=1", {
          cache: "no-store",
          signal: abortController.signal,
        });

        if (abortController.signal.aborted || authEpochRef.current !== requestEpoch) return;

        if (snapshotRes.status === 401) {
          resetSessionState({ expired: true, clearHash: true });
          return;
        }

        const snapshotData = await snapshotRes.json();
        if (abortController.signal.aborted || authEpochRef.current !== requestEpoch) return;
        if (!snapshotRes.ok || !snapshotData.ok) {
          setError(snapshotData.error || "Failed to load files");
          return;
        }

        const ownedNodes: CachedDriveNode[] = Array.isArray(snapshotData.nodes)
          ? snapshotData.nodes.map(normalizeApiNode)
          : [];
        const sharedNodes: CachedDriveNode[] = Array.isArray(snapshotData.sharedNodes)
          ? snapshotData.sharedNodes.map(normalizeApiNode)
          : [];

        const totalFilesCount = ownedNodes.filter((n) => n.status === "ready" && n.type === "file").length;
        const computedStats = Array.isArray(snapshotData.buckets)
          ? buildStatsFromBuckets(snapshotData.buckets, totalFilesCount)
          : driveSnapshotRef.current?.stats || null;

        if (abortController.signal.aborted || authEpochRef.current !== requestEpoch) return;

        const newSnapshot: DriveSnapshot = {
          userId: userProfile.id,
          loadedAt: Date.now(),
          nodes: ownedNodes,
          sharedNodes,
          sharedSubfolders: {},
          stats: computedStats,
        };

        updateDriveSnapshot(newSnapshot);
      } catch (err: any) {
        if (
          err?.name === "AbortError" ||
          abortController.signal.aborted ||
          authEpochRef.current !== requestEpoch
        ) {
          return;
        }
        setError("Failed to fetch files from server.");
      } finally {
        if (snapshotAbortRef.current === abortController) {
          snapshotAbortRef.current = null;
          isSnapshotLoadingRef.current = false;
          setIsLoading(false);
        }
      }
    },
    [isAuthenticated, userProfile?.id, buildStatsFromBuckets, updateDriveSnapshot, resetSessionState]
  );

  useEffect(() => {
    if (isAuthenticated && userProfile?.id) {
      loadDriveSnapshot(false);
    }
  }, [isAuthenticated, userProfile?.id, loadDriveSnapshot]);

  // Serve every navigation, category switch, folder jump, and search directly from in-memory JSON
  useEffect(() => {
    if (!isAuthenticated || !driveSnapshot) return;

    const { files: nextFiles, counts, cacheMissSharedFolder } = queryDriveSnapshot(driveSnapshot, {
      category: currentCategory,
      folderId: currentFolderId,
      searchQuery,
    });

    setGlobalCategoryCounts(counts);
    if (driveSnapshot.stats) {
      setStats({ ...driveSnapshot.stats, totalFiles: counts.all || 0 });
    }

    if (currentCategory === "all" && currentFolderId) {
      const resolved = resolveFolderBreadcrumbsFromCache(driveSnapshot, currentFolderId);
      if (resolved) {
        setBreadcrumbs(resolved.breadcrumbs);
        setCurrentFolderCanEdit(resolved.canEdit);
      }
    }

    if (!cacheMissSharedFolder || !currentFolderId) {
      setFiles(nextFiles);
      setError(null);
      return;
    }

    // Fallback only when opening an uncached subfolder inside a folder shared with the user
    const targetFolderId = currentFolderId;
    const requestEpoch = authEpochRef.current;
    const abortController = new AbortController();
    let cancelled = false;
    setFiles([]);
    setIsLoading(true);
    Promise.all([
      fetch(`/api/nodes/${targetFolderId}`, { cache: "no-store", signal: abortController.signal }),
      fetch(`/api/nodes?parentId=${targetFolderId}`, {
        cache: "no-store",
        signal: abortController.signal,
      }),
    ])
      .then(async ([infoRes, listRes]) => {
        if (cancelled || authEpochRef.current !== requestEpoch) return;
        if (infoRes.status === 401 || listRes.status === 401) {
          resetSessionState({ expired: true, clearHash: true });
          return;
        }
        const [infoData, listData] = await Promise.all([infoRes.json(), listRes.json()]);
        if (cancelled || authEpochRef.current !== requestEpoch) return;

        if (listData.ok && Array.isArray(listData.nodes)) {
          const cachedChildren = listData.nodes.map(normalizeApiNode);
          const crumbs =
            infoData.ok && infoData.node?.breadcrumbs?.length > 0
              ? infoData.node.breadcrumbs
              : [{ id: null, name: "Home" }, { id: targetFolderId, name: infoData.node?.name || "Folder" }];
          const canEdit = Boolean(infoData.node?.canEdit !== false);

          updateDriveSnapshot((prev) =>
            prev
              ? {
                  ...prev,
                  sharedSubfolders: {
                    ...prev.sharedSubfolders,
                    [targetFolderId]: {
                      nodes: cachedChildren,
                      breadcrumbs: crumbs,
                      canEdit,
                    },
                  },
                }
              : prev
          );
          setBreadcrumbs(crumbs);
          setCurrentFolderCanEdit(canEdit);
        } else {
          setError(listData.error || "Failed to load shared folder");
        }
      })
      .catch((err: any) => {
        if (err?.name === "AbortError" || abortController.signal.aborted) return;
        if (!cancelled && authEpochRef.current === requestEpoch) {
          setError("Failed to fetch folder contents.");
        }
      })
      .finally(() => {
        if (!cancelled && authEpochRef.current === requestEpoch) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [
    driveSnapshot,
    isAuthenticated,
    currentCategory,
    currentFolderId,
    searchQuery,
    updateDriveSnapshot,
    resetSessionState,
  ]);

  // Handle logout
  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      const seenIds = new Set<string>();
      const pendingDeletes: Array<{ uploadId: string; nodeId?: string }> = [];
      for (const entry of uploadServerIdsRef.current.values()) {
        if (!seenIds.has(entry.uploadId)) {
          seenIds.add(entry.uploadId);
          pendingDeletes.push(entry);
        }
      }
      for (const meta of uploadRetryMetaRef.current.values()) {
        if (meta.serverUploadId && !seenIds.has(meta.serverUploadId)) {
          seenIds.add(meta.serverUploadId);
          pendingDeletes.push({ uploadId: meta.serverUploadId, nodeId: meta.nodeId });
        }
      }
      for (const controller of uploadControllersRef.current.values()) {
        controller.abort();
      }
      if (pendingDeletes.length > 0) {
        await Promise.race([
          Promise.allSettled(
            pendingDeletes.map(({ uploadId, nodeId }) =>
              deleteServerUploadSession(uploadId, nodeId, { keepalive: true })
            )
          ),
          new Promise((resolve) => setTimeout(resolve, 800)),
        ]);
      }
      try {
        await fetch("/api/auth/logout", { method: "POST" });
      } catch {}
      resetSessionState({ clearHash: true });
    } finally {
      setIsLoggingOut(false);
    }
  };

  const uploadChunkWithProgress = (
    url: string,
    body: Blob | ArrayBuffer,
    signal: AbortSignal,
    onProgress: (loadedBytes: number) => void
  ): Promise<void> => {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException("Cancelled", "AbortError"));
        return;
      }

      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url);
      xhr.timeout = 55_000;
      xhr.setRequestHeader("Content-Type", "application/octet-stream");

      const handleAbort = () => xhr.abort();
      signal.addEventListener("abort", handleAbort, { once: true });

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          onProgress(e.loaded);
        }
      };

      xhr.onload = () => {
        signal.removeEventListener("abort", handleAbort);
        try {
          parseApiJsonResponse(xhr.responseText, xhr.status, "Chunk upload failed");
          resolve();
        } catch (err) {
          reject(err);
        }
      };

      xhr.onerror = () => {
        signal.removeEventListener("abort", handleAbort);
        reject(new HttpRequestError("Network error while uploading chunk", 0, true));
      };

      xhr.ontimeout = () => {
        signal.removeEventListener("abort", handleAbort);
        reject(new HttpRequestError("Chunk upload timed out", 408, true));
      };

      xhr.onabort = () => {
        signal.removeEventListener("abort", handleAbort);
        reject(new DOMException("Cancelled", "AbortError"));
      };

      xhr.send(body);
    });
  };

  const handleCancelUpload = useCallback((itemId: string) => {
    cancelledUploadIdsRef.current.add(itemId);
    const controller = uploadControllersRef.current.get(itemId);
    if (controller) {
      controller.abort();
      uploadControllersRef.current.delete(itemId);
    }
    const activeEntry = uploadServerIdsRef.current.get(itemId);
    const retryMeta = uploadRetryMetaRef.current.get(itemId);
    const serverUploadId = activeEntry?.uploadId || retryMeta?.serverUploadId;
    const nodeId = activeEntry?.nodeId || retryMeta?.nodeId;
    if (activeEntry) {
      uploadServerIdsRef.current.delete(itemId);
    }
    if (retryMeta) {
      retryMeta.serverUploadId = undefined;
      retryMeta.nodeId = undefined;
    }
    if (serverUploadId) {
      deleteServerUploadSession(serverUploadId, nodeId).catch(() => {});
    }
    setUploadQueue((prev) =>
      prev.map((i) =>
        i.id === itemId && (i.status === "uploading" || i.status === "pending")
          ? {
              ...i,
              status: "error",
              speed: 0,
              phase: undefined,
              error: "Cancelled",
              canRetry: Boolean(uploadRetryMetaRef.current.get(itemId)),
            }
          : i
      )
    );
  }, []);

  const ensureUploadFolderChain = useCallback(
    async (
      segments: string[],
      baseParentId: string | null
    ): Promise<{ id?: string | null; error?: string }> => {
      let currentParentId: string | null = baseParentId;
      for (const segName of segments) {
        try {
          const res = await fetch("/api/nodes/folder", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: segName, parentId: currentParentId }),
          });
          const data = await res.json();
          if (res.ok && data.ok && data.folder) {
            currentParentId = data.folder.id;
            const folderNode = normalizeApiNode(data.folder);
            updateDriveSnapshot((prev) =>
              prev ? upsertNodesInSnapshot(prev, [folderNode]) : prev
            );
          } else {
            return { error: data?.error || "Failed to create folder" };
          }
        } catch {
          return { error: "Failed to create folder" };
        }
      }
      return { id: currentParentId };
    },
    [updateDriveSnapshot]
  );

  const createPendingUploadItem = (file: File, suffix: string): UploadProgressItem => ({
    id: `${file.name}-${Date.now()}-${suffix}`,
    name: file.name,
    size: file.size,
    sizeFormatted: formatBytes(file.size),
    uploadedBytes: 0,
    speed: 0,
    progress: 0,
    status: "pending",
    canRetry: true,
  });

  // Resumable Chunked Upload (resumes existing session when possible, otherwise cleans old chunks & restarts)
  const uploadFile = async (
    file: File,
    targetParentId?: string | null,
    skipRefetch = false,
    existingId?: string,
    maxChunkConcurrency = 8,
    options?: {
      resumeCandidate?: { uploadId: string; nodeId?: string } | null;
      folderPath?: string[];
      baseFolderId?: string | null;
      allowFallbackRestart?: boolean;
    }
  ): Promise<boolean> => {
    if (existingId && cancelledUploadIdsRef.current.has(existingId)) {
      cancelledUploadIdsRef.current.delete(existingId);
      return false;
    }

    const startEpoch = authEpochRef.current;
    const itemId =
      existingId || `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const resolvedInitialParentId =
      targetParentId !== undefined ? targetParentId : currentFolderId;
    const prevMeta = uploadRetryMetaRef.current.get(itemId);
    const effectiveResumeCandidate =
      options && "resumeCandidate" in options
        ? options.resumeCandidate
        : prevMeta?.serverUploadId
        ? { uploadId: prevMeta.serverUploadId, nodeId: prevMeta.nodeId }
        : null;
    const effectiveFolderPath = options?.folderPath ?? prevMeta?.folderPath;
    const effectiveBaseFolderId =
      options?.baseFolderId !== undefined ? options.baseFolderId : prevMeta?.baseFolderId ?? null;

    uploadRetryMetaRef.current.set(itemId, {
      file,
      targetParentId: resolvedInitialParentId,
      skipRefetch,
      maxChunkConcurrency,
      serverUploadId: effectiveResumeCandidate?.uploadId,
      nodeId: effectiveResumeCandidate?.nodeId,
      folderPath: effectiveFolderPath,
      baseFolderId: effectiveBaseFolderId,
    });

    const initialPhase = effectiveResumeCandidate?.uploadId ? "resuming" : "starting";

    if (existingId) {
      setUploadQueue((prev) =>
        prev.map((i) =>
          i.id === itemId
            ? {
                ...i,
                status: "uploading",
                phase: initialPhase,
                error: undefined,
                speed: 0,
                canRetry: true,
              }
            : i
        )
      );
    } else {
      const uploadItem: UploadProgressItem = {
        id: itemId,
        name: file.name,
        size: file.size,
        sizeFormatted: formatBytes(file.size),
        uploadedBytes: 0,
        speed: 0,
        progress: 0,
        status: "uploading",
        phase: initialPhase,
        canRetry: true,
      };
      setUploadQueue((prev) => [uploadItem, ...prev]);
    }

    const controller = new AbortController();
    uploadControllersRef.current.set(itemId, controller);
    let stallTimer: ReturnType<typeof setInterval> | null = null;
    let resolvedMode: "resumed" | "restarted" | "fresh" | "already_completed" | null = null;
    let activeSessionUploadId: string | null = effectiveResumeCandidate?.uploadId ?? null;
    let activeSessionNodeId: string | undefined = effectiveResumeCandidate?.nodeId;
    let effectiveParentForUpload: string | null = resolvedInitialParentId;

    const finalizeSuccessUi = (
      nodePayload: Record<string, unknown> | undefined,
      finalSpeed: number,
      lateThumb?: { settled: boolean; promise: Promise<string | null> }
    ) => {
      uploadRetryMetaRef.current.delete(itemId);
      uploadServerIdsRef.current.delete(itemId);
      if (authEpochRef.current !== startEpoch) return false;

      setUploadQueue((prev) =>
        prev.map((i) =>
          i.id === itemId
            ? {
                ...i,
                uploadedBytes: file.size,
                progress: 100,
                speed: finalSpeed,
                status: "completed",
                phase: undefined,
                error: undefined,
                canRetry: false,
              }
            : i
        )
      );

      if (nodePayload) {
        const uploadedNode = normalizeApiNode(nodePayload);
        updateDriveSnapshot((prev) =>
          prev ? upsertNodesInSnapshot(prev, [uploadedNode]) : prev
        );
        if (lateThumb && !lateThumb.settled && uploadedNode.id) {
          lateThumb.promise.then((thumbData) => {
            if (!thumbData || controller.signal.aborted || authEpochRef.current !== startEpoch) {
              return;
            }
            fetch(`/api/nodes/${uploadedNode.id}/thumbnail`, {
              method: "PATCH",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ thumbnail: thumbData }),
            })
              .then((res) => (res.ok ? res.json() : null))
              .then((data) => {
                if (data?.ok && typeof data.thumbnail === "string" && authEpochRef.current === startEpoch) {
                  updateDriveSnapshot((prev) =>
                    prev ? updateNodeThumbnailInSnapshot(prev, uploadedNode.id, data.thumbnail) : prev
                  );
                }
              })
              .catch(() => {});
          });
        }
      } else if (!skipRefetch) {
        loadDriveSnapshot(true);
      }
      return true;
    };

    try {
      const startSession = async (candidate: { uploadId: string; nodeId?: string } | null) =>
        resolveOrStartUploadSession({
          file,
          parentId: effectiveParentForUpload,
          resumeCandidate: candidate,
          signal: controller.signal,
          onPhaseChange: (phase) => {
            setUploadQueue((prev) =>
              prev.map((i) =>
                i.id === itemId && i.status === "uploading" ? { ...i, phase } : i
              )
            );
          },
          onBeforeRestart: () => {
            activeSessionUploadId = null;
            activeSessionNodeId = undefined;
            const meta = uploadRetryMetaRef.current.get(itemId);
            if (meta) {
              meta.serverUploadId = undefined;
              meta.nodeId = undefined;
            }
            setUploadQueue((prev) =>
              prev.map((i) =>
                i.id === itemId && i.status === "uploading"
                  ? { ...i, uploadedBytes: 0, progress: 0, speed: 0, phase: "cleaning" }
                  : i
              )
            );
          },
        });

      let sessionResolution;
      try {
        sessionResolution = await startSession(effectiveResumeCandidate ?? null);
      } catch (initErr: unknown) {
        if (
          initErr instanceof HttpRequestError &&
          initErr.status === 404 &&
          effectiveFolderPath &&
          effectiveFolderPath.length > 0 &&
          !controller.signal.aborted
        ) {
          const rebuilt = await ensureUploadFolderChain(effectiveFolderPath, effectiveBaseFolderId);
          if (rebuilt.id !== undefined) {
            effectiveParentForUpload = rebuilt.id;
            const meta = uploadRetryMetaRef.current.get(itemId);
            if (meta) {
              meta.targetParentId = rebuilt.id;
            }
            sessionResolution = await startSession(null);
          } else {
            throw initErr;
          }
        } else {
          throw initErr;
        }
      }

      if (sessionResolution.mode === "already_completed") {
        resolvedMode = "already_completed";
        return finalizeSuccessUi(sessionResolution.node, 0);
      }

      resolvedMode = sessionResolution.mode;
      const { uploadId, nodeId, chunkSize, totalChunks } = sessionResolution;
      activeSessionUploadId = uploadId;
      activeSessionNodeId = nodeId;

      if (
        controller.signal.aborted ||
        cancelledUploadIdsRef.current.has(itemId) ||
        authEpochRef.current !== startEpoch
      ) {
        deleteServerUploadSession(uploadId, nodeId, { keepalive: true }).catch(() => {});
        const meta = uploadRetryMetaRef.current.get(itemId);
        if (meta) {
          meta.serverUploadId = undefined;
          meta.nodeId = undefined;
        }
        throw new DOMException("Cancelled", "AbortError");
      }

      uploadServerIdsRef.current.set(itemId, { uploadId, nodeId });
      const activeMeta = uploadRetryMetaRef.current.get(itemId);
      if (activeMeta) {
        activeMeta.serverUploadId = uploadId;
        activeMeta.nodeId = nodeId;
      }

      // Start compact base64 thumbnail generation from local File concurrently (zero R2 reads)
      const thumbPromise = generateUploadThumbnail(file, controller.signal).catch(() => null);

      const receivedSet = new Set<number>(
        sessionResolution.mode === "resumed" ? sessionResolution.receivedIndexes : []
      );
      const chunkIndexes = Array.from({ length: totalChunks }, (_, i) => i).filter(
        (i) => !receivedSet.has(i)
      );
      const chunkDisplayBytes = new Array<number>(totalChunks).fill(0);
      for (const doneIdx of receivedSet) {
        const expectedLen =
          doneIdx === totalChunks - 1
            ? Math.max(0, file.size - doneIdx * chunkSize)
            : chunkSize;
        chunkDisplayBytes[doneIdx] = expectedLen;
      }

      let totalRawBytes = 0;
      let totalDisplayBytes =
        sessionResolution.mode === "resumed"
          ? sessionResolution.initialUploadedBytes
          : computeUploadedBytesFromChunkIndexes(receivedSet, file.size, chunkSize, totalChunks);
      let completedChunks = receivedSet.size;
      let latestSpeed = 0;
      let lastEmitTime = 0;
      let currentPhase: "starting" | "resuming" | "cleaning" | "uploading" | "finalizing" =
        chunkIndexes.length === 0 ? "finalizing" : "uploading";
      const speedTracker = createSpeedTracker({
        stallTimeoutMs: 20_000,
        graceHoldMs: 8000,
        windowMs: 6000,
        emaAlpha: 0.06,
        sampleIntervalMs: 500,
        stabilityBlend: 0.2,
      });

      const emitProgress = (
        force = false,
        phaseOverride?: "starting" | "resuming" | "cleaning" | "uploading" | "finalizing"
      ) => {
        if (phaseOverride) currentPhase = phaseOverride;
        const now = performance.now();
        if (!force && now - lastEmitTime < 200) return;
        lastEmitTime = now;
        const pct =
          file.size > 0
            ? Math.min(99, Math.round((totalDisplayBytes / file.size) * 100))
            : Math.min(99, Math.round((completedChunks / Math.max(1, totalChunks)) * 100));
        setUploadQueue((prev) =>
          prev.map((i) =>
            i.id === itemId && i.status === "uploading"
              ? {
                  ...i,
                  uploadedBytes: totalDisplayBytes,
                  progress: pct,
                  speed: latestSpeed,
                  phase: currentPhase,
                }
              : i
          )
        );
      };

      emitProgress(true, currentPhase);

      if (chunkIndexes.length > 0) {
        stallTimer = setInterval(() => {
          const now = performance.now();
          if (speedTracker.checkStall(now)) {
            latestSpeed = 0;
            emitProgress(true);
            return;
          }
          const heldSpeed = speedTracker.getDisplaySpeed(now);
          if (heldSpeed !== latestSpeed) {
            latestSpeed = heldSpeed;
            emitProgress(true);
          }
        }, 600);

        const uploadStartTime = performance.now();
        const maxWorkers = Math.min(Math.max(1, maxChunkConcurrency), chunkIndexes.length);
        let activeWorkerLimit =
          file.size > 10 * 1024 * 1024 && maxWorkers <= 4 ? 1 : Math.min(2, maxWorkers);
        let uploadedInThisRun = 0;

        const maybeScaleConcurrency = (hadSlowOrTransientIssue = false) => {
          if (hadSlowOrTransientIssue) {
            activeWorkerLimit = 1;
            return;
          }
          if (uploadedInThisRun < 2 || activeWorkerLimit >= maxWorkers) return;
          const avgChunkMs = (performance.now() - uploadStartTime) / uploadedInThisRun;
          if (avgChunkMs > 12_000) {
            activeWorkerLimit = 1;
          } else if (avgChunkMs < 1800 && activeWorkerLimit < Math.min(8, maxWorkers)) {
            activeWorkerLimit = Math.min(8, maxWorkers);
          } else if (avgChunkMs < 3500 && activeWorkerLimit < Math.min(6, maxWorkers)) {
            activeWorkerLimit = Math.min(6, maxWorkers);
          }
        };

        const uploadSingleChunk = async (idx: number) => {
          if (controller.signal.aborted) {
            throw new DOMException("Cancelled", "AbortError");
          }
          const start = idx * chunkSize;
          const end = Math.min(start + chunkSize, file.size);
          const expectedChunkBytes = Math.max(0, end - start);
          const blobSlice = file.slice(start, end);

          await retryTransientAsync(
            async () => {
              let attemptLoaded = 0;
              try {
                await uploadChunkWithProgress(
                  `/api/uploads/${uploadId}/chunks/${idx}`,
                  blobSlice,
                  controller.signal,
                  (loaded) => {
                    const clampedRaw = Math.min(loaded, expectedChunkBytes);
                    const deltaRaw = clampedRaw - attemptLoaded;
                    if (deltaRaw > 0) {
                      attemptLoaded = clampedRaw;
                      totalRawBytes += deltaRaw;
                    }
                    const cappedDisplay = Math.min(
                      clampedRaw,
                      Math.floor(expectedChunkBytes * 0.96)
                    );
                    const deltaDisplay = cappedDisplay - chunkDisplayBytes[idx];
                    if (deltaDisplay > 0) {
                      chunkDisplayBytes[idx] = cappedDisplay;
                      totalDisplayBytes += deltaDisplay;
                    }
                    latestSpeed = speedTracker.record(totalRawBytes);
                    emitProgress(false, "uploading");
                  }
                );
              } catch (attemptErr) {
                maybeScaleConcurrency(true);
                throw attemptErr;
              }
              const remainingRaw = expectedChunkBytes - attemptLoaded;
              if (remainingRaw > 0) {
                totalRawBytes += remainingRaw;
              }
            },
            { maxAttempts: 4, baseDelayMs: 450, signal: controller.signal }
          );

          const deltaDisplay = expectedChunkBytes - chunkDisplayBytes[idx];
          if (deltaDisplay > 0) {
            chunkDisplayBytes[idx] = expectedChunkBytes;
            totalDisplayBytes += deltaDisplay;
          }
          latestSpeed = speedTracker.record(totalRawBytes);
          completedChunks++;
          uploadedInThisRun++;
          maybeScaleConcurrency(false);
          emitProgress(true, completedChunks >= totalChunks ? "finalizing" : "uploading");
        };

        const sleepWithAbort = (ms: number) =>
          new Promise<void>((resolve, reject) => {
            if (ms <= 0) {
              resolve();
              return;
            }
            if (controller.signal.aborted) {
              reject(new DOMException("Cancelled", "AbortError"));
              return;
            }
            const onAbort = () => {
              clearTimeout(timer);
              reject(new DOMException("Cancelled", "AbortError"));
            };
            const timer = setTimeout(() => {
              controller.signal.removeEventListener("abort", onAbort);
              resolve();
            }, ms);
            controller.signal.addEventListener("abort", onAbort, { once: true });
          });

        // Adaptive staggered workers prevent bufferbloat waves while scaling up smoothly on fast uplinks
        const queue = [...chunkIndexes];
        let primaryWorkerError: unknown = null;
        const workers = Array.from({ length: maxWorkers }, async (_, workerIdx) => {
          if (workerIdx > 0 && workerIdx < activeWorkerLimit && queue.length > activeWorkerLimit) {
            await sleepWithAbort(workerIdx * 120);
          }
          while (queue.length > 0) {
            if (controller.signal.aborted) {
              throw new DOMException("Cancelled", "AbortError");
            }
            if (workerIdx >= activeWorkerLimit) {
              await sleepWithAbort(300);
              continue;
            }
            const idx = queue.shift();
            if (idx !== undefined) {
              try {
                await uploadSingleChunk(idx);
              } catch (workerErr: unknown) {
                const isAbortErr =
                  workerErr instanceof Error && workerErr.name === "AbortError";
                if (
                  !isAbortErr &&
                  !cancelledUploadIdsRef.current.has(itemId) &&
                  authEpochRef.current === startEpoch
                ) {
                  if (!primaryWorkerError) {
                    primaryWorkerError = workerErr;
                  }
                  workerFailedUploadIdsRef.current.add(itemId);
                  controller.abort();
                }
                throw workerErr;
              }
            }
          }
        });
        try {
          await Promise.all(workers);
        } catch (poolErr) {
          throw primaryWorkerError || poolErr;
        }
      }

      if (controller.signal.aborted || authEpochRef.current !== startEpoch) {
        throw new DOMException("Cancelled", "AbortError");
      }

      emitProgress(true, "finalizing");

      // Wait briefly (up to 2s) for thumbnail generation so /complete saves it in a single request
      const thumbRace = await Promise.race([
        thumbPromise.then((val) => ({ settled: true as const, val })),
        new Promise<{ settled: false; val: null }>((res) =>
          setTimeout(() => res({ settled: false, val: null }), 2000)
        ),
      ]);
      if (controller.signal.aborted || authEpochRef.current !== startEpoch) {
        throw new DOMException("Cancelled", "AbortError");
      }
      const readyThumbnail = thumbRace.settled ? thumbRace.val : null;

      // 3. Complete upload (retry once on transient gateway timeout/5xx)
      let completeData: { ok: true; node?: Record<string, unknown> };
      try {
        completeData = await retryTransientAsync(
          () =>
            fetchApiJson<{ ok: true; node?: Record<string, unknown> }>(
              `/api/uploads/${uploadId}/complete`,
              {
                method: "POST",
                signal: controller.signal,
                ...(readyThumbnail
                  ? {
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ thumbnail: readyThumbnail }),
                    }
                  : {}),
              },
              "Failed to finalize upload"
            ),
          { maxAttempts: 2, baseDelayMs: 600, signal: controller.signal }
        );
      } catch (completeErr: unknown) {
        if (completeErr instanceof HttpRequestError && completeErr.status === 404 && nodeId) {
          const nodeRes = await fetch(`/api/nodes/${nodeId}`, {
            cache: "no-store",
            signal: controller.signal,
          }).catch(() => null);
          const nodeJson = nodeRes ? await nodeRes.json().catch(() => null) : null;
          if (nodeRes?.ok && nodeJson?.ok && nodeJson.node?.status === "ready") {
            completeData = { ok: true, node: nodeJson.node };
          } else {
            throw completeErr;
          }
        } else {
          throw completeErr;
        }
      }

      const finalSpeed = latestSpeed > 0 ? latestSpeed : speedTracker.finalSpeed(file.size);
      return finalizeSuccessUi(completeData.node, finalSpeed, {
        settled: thumbRace.settled,
        promise: thumbPromise,
      });
    } catch (err: unknown) {
      if (stallTimer) {
        clearInterval(stallTimer);
        stallTimer = null;
      }
      if (authEpochRef.current !== startEpoch) {
        return false;
      }

      const isWorkerFailure = workerFailedUploadIdsRef.current.has(itemId);
      const isCancelled =
        !isWorkerFailure &&
        ((err instanceof Error && err.name === "AbortError") ||
          cancelledUploadIdsRef.current.has(itemId));

      if (
        !isCancelled &&
        resolvedMode === "resumed" &&
        options?.allowFallbackRestart !== false &&
        activeSessionUploadId &&
        err instanceof HttpRequestError &&
        (err.status === 400 || err.status === 404)
      ) {
        // Resumed session became invalid/expired or lost a chunk -> delete previous chunks, then restart cleanly
        if (uploadControllersRef.current.get(itemId) === controller) {
          uploadControllersRef.current.delete(itemId);
        }
        if (uploadServerIdsRef.current.get(itemId)?.uploadId === activeSessionUploadId) {
          uploadServerIdsRef.current.delete(itemId);
        }
        workerFailedUploadIdsRef.current.delete(itemId);
        setUploadQueue((prev) =>
          prev.map((i) =>
            i.id === itemId
              ? { ...i, uploadedBytes: 0, progress: 0, speed: 0, phase: "cleaning" }
              : i
          )
        );
        await deleteServerUploadSession(activeSessionUploadId, activeSessionNodeId);
        const meta = uploadRetryMetaRef.current.get(itemId);
        if (meta) {
          meta.serverUploadId = undefined;
          meta.nodeId = undefined;
        }
        return uploadFile(file, effectiveParentForUpload, skipRefetch, itemId, maxChunkConcurrency, {
          resumeCandidate: null,
          folderPath: effectiveFolderPath,
          baseFolderId: effectiveBaseFolderId,
          allowFallbackRestart: false,
        });
      }

      if (isCancelled) {
        const activeEntry = uploadServerIdsRef.current.get(itemId);
        const cancelUploadId = activeEntry?.uploadId || activeSessionUploadId;
        const cancelNodeId = activeEntry?.nodeId || activeSessionNodeId;
        if (cancelUploadId) {
          deleteServerUploadSession(cancelUploadId, cancelNodeId, { keepalive: true }).catch(
            () => {}
          );
        }
        const meta = uploadRetryMetaRef.current.get(itemId);
        if (meta) {
          meta.serverUploadId = undefined;
          meta.nodeId = undefined;
        }
        setUploadQueue((prev) =>
          prev.map((i) =>
            i.id === itemId
              ? {
                  ...i,
                  status: "error",
                  speed: 0,
                  phase: undefined,
                  error: "Cancelled",
                  canRetry: Boolean(uploadRetryMetaRef.current.get(itemId)),
                }
              : i
          )
        );
      } else {
        // Preserve serverUploadId & nodeId + uploadedBytes on non-cancelled failure so Retry can resume!
        const errorMessage =
          err instanceof Error && err.message ? err.message : "Upload failed";
        setUploadQueue((prev) =>
          prev.map((i) =>
            i.id === itemId
              ? {
                  ...i,
                  status: "error",
                  speed: 0,
                  phase: undefined,
                  error: errorMessage,
                  canRetry: Boolean(uploadRetryMetaRef.current.get(itemId)),
                }
              : i
          )
        );
      }
      return false;
    } finally {
      if (stallTimer) clearInterval(stallTimer);
      if (uploadControllersRef.current.get(itemId) === controller) {
        uploadControllersRef.current.delete(itemId);
      }
      if (
        activeSessionUploadId &&
        uploadServerIdsRef.current.get(itemId)?.uploadId === activeSessionUploadId
      ) {
        uploadServerIdsRef.current.delete(itemId);
      } else if (!activeSessionUploadId && uploadControllersRef.current.get(itemId) === undefined) {
        uploadServerIdsRef.current.delete(itemId);
      }
      cancelledUploadIdsRef.current.delete(itemId);
      workerFailedUploadIdsRef.current.delete(itemId);
    }
  };

  const handleRetryUpload = useCallback(
    async (itemId: string) => {
      const currentItem = uploadQueueRef.current.find((i) => i.id === itemId);
      if (currentItem && (currentItem.status === "uploading" || currentItem.status === "pending")) {
        return;
      }
      const meta = uploadRetryMetaRef.current.get(itemId);
      if (!meta) return;

      cancelledUploadIdsRef.current.delete(itemId);
      workerFailedUploadIdsRef.current.delete(itemId);

      let parentToUse = meta.targetParentId;
      if (!meta.serverUploadId && meta.folderPath && meta.folderPath.length > 0 && !parentToUse) {
        const ensured = await ensureUploadFolderChain(
          meta.folderPath,
          meta.baseFolderId ?? null
        );
        if (ensured.error || ensured.id === undefined) {
          setUploadQueue((prev) =>
            prev.map((i) =>
              i.id === itemId
                ? {
                    ...i,
                    status: "error",
                    speed: 0,
                    phase: undefined,
                    error: ensured.error || "Failed to create folder",
                    canRetry: true,
                  }
                : i
            )
          );
          return;
        }
        parentToUse = ensured.id;
        meta.targetParentId = ensured.id;
      }

      await uploadFile(meta.file, parentToUse, meta.skipRefetch, itemId, meta.maxChunkConcurrency, {
        resumeCandidate: meta.serverUploadId
          ? { uploadId: meta.serverUploadId, nodeId: meta.nodeId }
          : null,
        folderPath: meta.folderPath,
        baseFolderId: meta.baseFolderId,
        allowFallbackRestart: true,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ensureUploadFolderChain]
  );

  const handleRetryAllUploads = useCallback(async () => {
    const startEpoch = authEpochRef.current;
    const failedToRetry = uploadQueueRef.current.filter(
      (i) =>
        i.status === "error" &&
        i.error !== "Cancelled" &&
        i.canRetry !== false &&
        uploadRetryMetaRef.current.has(i.id)
    );
    if (failedToRetry.length === 0) return;

    const retryIds = new Set(failedToRetry.map((i) => i.id));
    setUploadQueue((prev) =>
      prev.map((i) =>
        retryIds.has(i.id)
          ? { ...i, status: "pending", phase: undefined, speed: 0, error: undefined }
          : i
      )
    );

    const hasLargeFiles = failedToRetry.some((i) => i.size > 10 * 1024 * 1024);
    const fileConcurrency = hasLargeFiles
      ? Math.min(2, failedToRetry.length)
      : Math.min(4, failedToRetry.length);

    let cursor = 0;
    const runWorker = async () => {
      while (cursor < failedToRetry.length) {
        if (authEpochRef.current !== startEpoch) break;
        const entry = failedToRetry[cursor++];
        if (!entry) break;
        if (cancelledUploadIdsRef.current.has(entry.id)) {
          cancelledUploadIdsRef.current.delete(entry.id);
          continue;
        }
        await handleRetryUpload(entry.id);
      }
    };

    await Promise.all(Array.from({ length: fileConcurrency }, () => runWorker()));
  }, [handleRetryUpload]);

  const handleDismissUploadItem = useCallback((itemId: string) => {
    const meta = uploadRetryMetaRef.current.get(itemId);
    if (meta?.serverUploadId) {
      deleteServerUploadSession(meta.serverUploadId, meta.nodeId).catch(() => {});
    }
    uploadRetryMetaRef.current.delete(itemId);
    setUploadQueue((prev) => prev.filter((i) => i.id !== itemId));
  }, []);

  const handleClearUploadQueue = useCallback(() => {
    const remaining: UploadProgressItem[] = [];
    for (const item of uploadQueueRef.current) {
      if (item.status === "uploading" || item.status === "pending") {
        remaining.push(item);
      } else {
        const meta = uploadRetryMetaRef.current.get(item.id);
        if (meta?.serverUploadId) {
          deleteServerUploadSession(meta.serverUploadId, meta.nodeId).catch(() => {});
        }
        uploadRetryMetaRef.current.delete(item.id);
      }
    }
    setUploadQueue(remaining);
  }, []);

  const handleFilesSelected = async (selectedFiles: FileList | File[]) => {
    const fileList = Array.from(selectedFiles);
    if (fileList.length === 0) return;
    const startEpoch = authEpochRef.current;
    const entries = fileList.map((file, idx) => ({
      file,
      item: createPendingUploadItem(file, `${idx}-${Math.random().toString(36).slice(2, 6)}`),
    }));

    const hasLargeFiles = entries.some((e) => e.file.size > 10 * 1024 * 1024);
    const fileConcurrency = hasLargeFiles
      ? Math.min(2, entries.length)
      : Math.min(4, entries.length);
    const chunkConcurrency = fileConcurrency === 1 ? 8 : hasLargeFiles ? 4 : 3;

    for (const { file, item } of entries) {
      uploadRetryMetaRef.current.set(item.id, {
        file,
        targetParentId: currentFolderId,
        skipRefetch: entries.length > 1,
        maxChunkConcurrency: chunkConcurrency,
      });
    }
    setUploadQueue((prev) => [...entries.map((e) => e.item), ...prev]);

    let cursor = 0;
    const runFileWorker = async () => {
      while (cursor < entries.length) {
        if (authEpochRef.current !== startEpoch) break;
        const entry = entries[cursor++];
        if (!entry) break;
        const { file, item } = entry;
        if (cancelledUploadIdsRef.current.has(item.id)) {
          cancelledUploadIdsRef.current.delete(item.id);
          continue;
        }
        await uploadFile(file, currentFolderId, entries.length > 1, item.id, chunkConcurrency);
      }
    };

    await Promise.all(Array.from({ length: fileConcurrency }, () => runFileWorker()));
  };

  // Folder Upload: Creates nested folder structure and uploads files inside concurrently
  const handleFolderUpload = async (selectedFiles: FileList | File[]) => {
    const filesArray = Array.from(selectedFiles);
    if (filesArray.length === 0) return;

    const startEpoch = authEpochRef.current;
    const baseFolderId = currentFolderId;
    const entries = filesArray.map((file, idx) => ({
      file,
      item: createPendingUploadItem(file, `${idx}-${Math.random().toString(36).slice(2, 6)}`),
    }));

    const hasLargeFiles = entries.some((e) => e.file.size > 10 * 1024 * 1024);
    const fileConcurrency = hasLargeFiles
      ? Math.min(2, entries.length)
      : Math.min(4, entries.length);
    const chunkConcurrency = fileConcurrency === 1 ? 8 : hasLargeFiles ? 4 : 3;

    for (const { file, item } of entries) {
      const relPath =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const segments = relPath.split("/").filter(Boolean);
      const folderPath = segments.length > 1 ? segments.slice(0, -1) : undefined;
      uploadRetryMetaRef.current.set(item.id, {
        file,
        targetParentId: baseFolderId,
        skipRefetch: true,
        maxChunkConcurrency: chunkConcurrency,
        folderPath,
        baseFolderId,
      });
    }

    setUploadQueue((prev) => [...entries.map((e) => e.item), ...prev]);

    const folderPromiseMap = new Map<string, Promise<{ id?: string; error?: string }>>();
    const createdFolders = new Map<string, { path: string; id: string; depth: number }>();
    const foldersWithSuccess = new Set<string>();
    const foldersWithRetryable = new Set<string>();

    const ensureFolderCreated = (
      currentPath: string,
      segName: string,
      parentId: string | null,
      depth: number
    ): Promise<{ id?: string; error?: string }> => {
      const existing = folderPromiseMap.get(currentPath);
      if (existing) return existing;

      const task = (async (): Promise<{ id?: string; error?: string }> => {
        try {
          const res = await fetch("/api/nodes/folder", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: segName, parentId }),
          });
          const data = await res.json();
          if (res.ok && data.ok && data.folder) {
            createdFolders.set(currentPath, { path: currentPath, id: data.folder.id, depth });
            const folderNode = normalizeApiNode(data.folder);
            updateDriveSnapshot((prev) =>
              prev ? upsertNodesInSnapshot(prev, [folderNode]) : prev
            );
            return { id: data.folder.id };
          }
          return { error: data?.error || "Failed to create folder" };
        } catch (err) {
          console.error("Folder creation failed during folder upload", err);
          return { error: "Failed to create folder" };
        }
      })();

      folderPromiseMap.set(currentPath, task);
      return task;
    };

    let cursor = 0;
    const runFolderFileWorker = async () => {
      while (cursor < entries.length) {
        if (authEpochRef.current !== startEpoch) break;
        const entry = entries[cursor++];
        if (!entry) break;
        const { file, item } = entry;

        if (cancelledUploadIdsRef.current.has(item.id)) {
          cancelledUploadIdsRef.current.delete(item.id);
          continue;
        }

        const relPath =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        const segments = relPath.split("/").filter(Boolean);
        const folderPath = segments.length > 1 ? segments.slice(0, -1) : undefined;

        let effectiveParentId: string | null = baseFolderId;
        let folderFailedReason: string | null = null;
        const ancestorPaths: string[] = [];

        if (segments.length > 1) {
          let currentPath = "";
          for (let i = 0; i < segments.length - 1; i++) {
            if (authEpochRef.current !== startEpoch) {
              folderFailedReason = "Session changed";
              break;
            }
            const segName = segments[i];
            currentPath = currentPath ? `${currentPath}/${segName}` : segName;
            ancestorPaths.push(currentPath);

            const res = await ensureFolderCreated(currentPath, segName, effectiveParentId, i + 1);
            if (res.id) {
              effectiveParentId = res.id;
            } else {
              folderFailedReason = res.error || "Failed to create folder";
              break;
            }
          }
        }

        const retryMeta = uploadRetryMetaRef.current.get(item.id);
        if (retryMeta) {
          retryMeta.targetParentId = folderFailedReason ? null : effectiveParentId;
          retryMeta.folderPath = folderPath;
          retryMeta.baseFolderId = baseFolderId;
        }

        if (folderFailedReason) {
          setUploadQueue((prev) =>
            prev.map((i) =>
              i.id === item.id
                ? {
                    ...i,
                    status: "error",
                    speed: 0,
                    phase: undefined,
                    error: folderFailedReason,
                    canRetry: true,
                  }
                : i
            )
          );
          continue;
        }

        if (cancelledUploadIdsRef.current.has(item.id)) {
          cancelledUploadIdsRef.current.delete(item.id);
          continue;
        }

        const ok = await uploadFile(file, effectiveParentId, true, item.id, chunkConcurrency, {
          folderPath,
          baseFolderId,
          allowFallbackRestart: true,
        });
        if (ok) {
          for (const p of ancestorPaths) {
            foldersWithSuccess.add(p);
          }
        } else if (uploadRetryMetaRef.current.get(item.id)?.serverUploadId) {
          for (const p of ancestorPaths) {
            foldersWithRetryable.add(p);
          }
        }
      }
    };

    await Promise.all(Array.from({ length: fileConcurrency }, () => runFolderFileWorker()));

    if (authEpochRef.current === startEpoch && createdFolders.size > 0) {
      const emptyFolders = Array.from(createdFolders.values())
        .filter((f) => !foldersWithSuccess.has(f.path) && !foldersWithRetryable.has(f.path))
        .sort((a, b) => b.depth - a.depth);
      if (emptyFolders.length > 0) {
        const deletedIds: string[] = [];
        for (const f of emptyFolders) {
          try {
            const delRes = await fetch(`/api/nodes/${f.id}`, { method: "DELETE" });
            if (delRes.ok) deletedIds.push(f.id);
          } catch {}
        }
        if (deletedIds.length > 0) {
          updateDriveSnapshot((prev) => (prev ? deleteNodesInSnapshot(prev, deletedIds) : prev));
        }
      }
    }
  };

  // Hash-based routing synchronization (Google Drive style #folders/<id> & #category/<cat>)
  const applyRouteFromHash = useCallback(async () => {
    if (typeof window === "undefined") return;
    const rawHash = window.location.hash.replace(/^#\/?/, "");

    // 1. Folders: e.g. "folders/6b050...", "folder/6b050..."
    const folderMatch = rawHash.match(/^(?:folders?\/|folders?=)([a-f0-9]{24})/i);
    if (folderMatch) {
      const targetFolderId = folderMatch[1];
      setCurrentCategory("all");
      setCurrentFolderId(targetFolderId);

      // Resolve breadcrumbs directly from in-memory JSON snapshot first (no MongoDB request)
      if (driveSnapshotRef.current) {
        const resolved = resolveFolderBreadcrumbsFromCache(
          driveSnapshotRef.current,
          targetFolderId
        );
        if (resolved) {
          setBreadcrumbs(resolved.breadcrumbs);
          setCurrentFolderCanEdit(resolved.canEdit);
          return;
        }
      }

      // Fallback breadcrumb trim while waiting for snapshot or shared subfolder
      setBreadcrumbs((prev) => {
        const existingIdx = prev.findIndex((b) => b.id === targetFolderId);
        if (existingIdx !== -1) {
          return prev.slice(0, existingIdx + 1);
        }
        return prev;
      });
      return;
    }

    // 2. Categories
    const catMatch = rawHash.match(/^(?:category\/)?([a-z0-9_-]+)/i);
    const cat = catMatch ? catMatch[1].toLowerCase() : "";

    const categoryList = [
      "shared", "starred", "trash", "recent",
      "sector-map", "image", "document", "video", "media", "archive", "code"
    ];

    const categoryLabels: Record<string, string> = {
      shared: "Shared with Me",
      starred: "Starred Files",
      trash: "Trash",
      recent: "Recent",
      image: "Photos & Images",
      document: "Documents & PDFs",
      video: "Videos & Audio",
      media: "Videos & Audio",
      archive: "Zip Archives",
      code: "Source Code & Config",
      "sector-map": "Sector Map",
    };

    if (cat === "my-drive" || cat === "home" || !cat || cat === "all") {
      setCurrentCategory("all");
      setCurrentFolderId(null);
      setCurrentFolderCanEdit(true);
      setBreadcrumbs([{ id: null, name: "Home" }]);
    } else if (categoryList.includes(cat)) {
      setCurrentCategory(cat);
      setCurrentFolderId(null);
      setCurrentFolderCanEdit(false);
      setBreadcrumbs([{ id: null, name: categoryLabels[cat] || (cat.charAt(0).toUpperCase() + cat.slice(1)) }]);
    }
  }, []);

  // Listen to browser Back, Forward, and URL hash changes
  useEffect(() => {
    if (!isAuthenticated) return;

    applyRouteFromHash();

    const handleHash = () => {
      applyRouteFromHash();
      refreshSession({ minIntervalMs: 1500 });
    };

    window.addEventListener("hashchange", handleHash);
    window.addEventListener("popstate", handleHash);

    return () => {
      window.removeEventListener("hashchange", handleHash);
      window.removeEventListener("popstate", handleHash);
    };
  }, [isAuthenticated, applyRouteFromHash, refreshSession]);

  // Folder navigation (updates hash so browser back/forward history is preserved)
  const handleOpenFolder = useCallback(
    (folderId: string) => {
      refreshSession({ minIntervalMs: 1500 });
      if (typeof window !== "undefined") {
        window.location.hash = `folders/${folderId}`;
      }
    },
    [refreshSession]
  );

  const handleBreadcrumbClick = useCallback(
    (targetId: string | null) => {
      refreshSession({ minIntervalMs: 1500 });
      if (typeof window !== "undefined") {
        if (targetId) {
          window.location.hash = `folders/${targetId}`;
        } else {
          window.location.hash = "my-drive";
        }
      }
    },
    [refreshSession]
  );

  const handleSelectCategory = useCallback(
    (cat: string) => {
      refreshSession({ minIntervalMs: 1500 });
      if (typeof window !== "undefined") {
        if (cat === "all") {
          window.location.hash = "my-drive";
        } else {
          window.location.hash = `category/${cat}`;
        }
      }
    },
    [refreshSession]
  );

  // Create folder
  const handleCreateFolder = async (folderName: string) => {
    const targetParentId = currentCategory === "all" ? currentFolderId : null;
    const res = await fetch("/api/nodes/folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: folderName, parentId: targetParentId }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data?.error || "Failed to create folder");
    }
    setIsCreateFolderOpen(false);
    if (data.folder) {
      const folderNode = normalizeApiNode(data.folder);
      updateDriveSnapshot((prev) =>
        prev ? upsertNodesInSnapshot(prev, [folderNode]) : prev
      );
    }
    if (currentCategory !== "all") {
      handleSelectCategory("all");
    }
  };

  // Delete / Trash
  const handleDeleteConfirm = async () => {
    if (!deleteTargetKey) return;
    const targetId = deleteTargetKey;
    const isPermanent = currentCategory === "trash";
    try {
      await fetchApiJson(
        isPermanent ? `/api/nodes/${targetId}` : `/api/nodes/${targetId}/trash`,
        { method: isPermanent ? "DELETE" : "POST" },
        isPermanent ? "Failed to permanently delete item" : "Failed to move item to trash"
      );
      setIsDeleteModalOpen(false);
      setDeleteTargetKey(null);
      updateDriveSnapshot((prev) => {
        if (!prev) return prev;
        return isPermanent
          ? deleteNodesInSnapshot(prev, [targetId])
          : trashNodesInSnapshot(prev, [targetId]);
      });
      if (isPermanent) {
        loadStats(true);
      }
    } catch (err) {
      alert(
        err instanceof Error
          ? err.message
          : isPermanent
          ? "Failed to permanently delete item"
          : "Failed to move item to trash"
      );
      await Promise.all([loadDriveSnapshot(true), loadStats(true)]);
    }
  };

  // Empty entire trash
  const handleEmptyTrash = async () => {
    try {
      const data = await fetchApiJson<{
        ok: boolean;
        deletedCount?: number;
        failedCount?: number;
        partial?: boolean;
        message?: string;
      }>("/api/trash", { method: "DELETE" }, "Failed to empty trash");

      setIsEmptyTrashModalOpen(false);
      if (data.partial) {
        alert(
          data.message ||
            "Some items could not be deleted from storage and remain queued for retry."
        );
        await Promise.all([loadDriveSnapshot(true), loadStats(true)]);
      } else {
        updateDriveSnapshot((prev) => (prev ? emptyTrashInSnapshot(prev) : prev));
        loadStats(true);
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : "Network error emptying trash");
      await Promise.all([loadDriveSnapshot(true), loadStats(true)]);
    }
  };

  // Toggle star
  const handleToggleStar = async (fileKey: string) => {
    const file = files.find((f) => f.id === fileKey);
    if (!file || starringIds.includes(fileKey)) return;
    const nextStarred = !file.isStarred;
    setStarringIds((prev) => [...prev, fileKey]);
    try {
      const res = await fetch(`/api/nodes/${fileKey}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isStarred: nextStarred }),
      });
      if (res.ok) {
        updateDriveSnapshot((prev) =>
          prev ? toggleStarInSnapshot(prev, fileKey, nextStarred) : prev
        );
      }
    } catch {} finally {
      setStarringIds((prev) => prev.filter((id) => id !== fileKey));
    }
  };

  const handleToggleDownloadRestricted = async (file: CloudFile) => {
    if (!file.id) return;
    const nextOwn = !file.downloadRestricted;
    await runWithBackgroundIndicator(
      nextOwn ? `Restricting downloads for "${file.name}"...` : `Allowing downloads for "${file.name}"...`,
      async () => {
        try {
          const res = await fetch(`/api/nodes/${file.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ downloadRestricted: nextOwn }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            const ownVal =
              data.node && typeof data.node.ownDownloadRestricted === "boolean"
                ? data.node.ownDownloadRestricted
                : nextOwn;
            updateDriveSnapshot((prev) =>
              prev ? setDownloadRestrictedInSnapshot(prev, file.id!, ownVal) : prev
            );
          } else {
            alert(data.error || "Failed to update download restriction");
          }
        } catch {
          alert("Failed to update download restriction");
        }
      },
      `policy:${file.id}`
    );
  };

  // Context Menu & Move/Copy/Rename Handlers
  const handleContextMenu = useCallback((e: React.MouseEvent, file: CloudFile) => {
    e.preventDefault();
    e.stopPropagation();
    setWorkspaceContextMenu(null);
    setContextMenu({ x: e.clientX, y: e.clientY, file });
  }, []);

  const handleWorkspaceContextMenu = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (currentCategory === "sector-map") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      e.preventDefault();
      setContextMenu(null);
      setWorkspaceContextMenu({ x: e.clientX, y: e.clientY });
    },
    [currentCategory]
  );

  const handleDuplicate = async (file: CloudFile) => {
    if (!file.id) return;
    await runWithBackgroundIndicator(
      `Copying "${file.name}"...`,
      async () => {
        try {
          const res = await fetch(`/api/nodes/${file.id}/copy`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetParentId: file.parentId || null }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            const rawCopied = Array.isArray(data.copiedNodes)
              ? data.copiedNodes
              : data.node
              ? [data.node]
              : [];
            if (rawCopied.length > 0) {
              const normalized = rawCopied.map(normalizeApiNode);
              updateDriveSnapshot((prev) =>
                prev ? upsertNodesInSnapshot(prev, normalized) : prev
              );
            }
          } else {
            alert(data.error || "Failed to make a copy");
          }
        } catch {
          alert("Failed to make a copy");
        }
      },
      `copy:${file.id}`
    );
  };

  const handleCopyLink = async (file: CloudFile) => {
    if (!file.id) return;
    await runWithBackgroundIndicator(
      `Creating share link for "${file.name}"...`,
      async () => {
        try {
          const res = await fetch(`/api/nodes/${file.id}/shares`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "public", role: "viewer", allowDownload: true }),
          });
          const data = await res.json();
          if (res.ok && data.share?.shareUrl) {
            await navigator.clipboard.writeText(data.share.shareUrl).catch(() => {});
          }
        } catch {}
      },
      `link:${file.id}`
    );
    setShareNode({ id: file.id, name: file.name });
  };

  // Filtered files
  const filteredFiles = useMemo(() => {
    if (currentCategory === "sector-map") return [];
    if (
      currentCategory === "all" ||
      currentCategory === "starred" ||
      currentCategory === "trash" ||
      currentCategory === "recent" ||
      currentCategory === "shared"
    ) {
      return files;
    }
    return files.filter((f) => {
      if (currentCategory === "media" || currentCategory === "video") {
        return f.category === "video" || f.category === "audio";
      }
      return f.category === currentCategory;
    });
  }, [files, currentCategory]);

  const canUploadOrEdit = useMemo(() => {
    if (currentCategory === "all") {
      return currentFolderId ? currentFolderCanEdit : true;
    }
    return false;
  }, [currentCategory, currentFolderId, currentFolderCanEdit]);

  // Multi-selection state and handlers
  useEffect(() => {
    setSelectedIds(new Set());
  }, [currentCategory, currentFolderId]);

  const allSelectableIds = useMemo(
    () => filteredFiles.map((f) => f.id!).filter(Boolean),
    [filteredFiles]
  );
  const isAllSelected =
    filteredFiles.length > 0 &&
    allSelectableIds.length > 0 &&
    allSelectableIds.every((id) => selectedIds.has(id));
  const isSomeSelected = selectedIds.size > 0 && !isAllSelected;

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    if (isAllSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(allSelectableIds));
    }
  }, [isAllSelected, allSelectableIds]);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Keyboard shortcut for Select All (Ctrl+A / Cmd+A) and Escape to Deselect
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (isEditing) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        if (allSelectableIds.length > 0) {
          e.preventDefault();
          setSelectedIds(new Set(allSelectableIds));
        }
      } else if (e.key === "Escape" && selectedIds.size > 0) {
        setSelectedIds(new Set());
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [allSelectableIds, selectedIds.size]);

  // Batch delete confirm
  const handleBatchDeleteConfirm = async () => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const action = currentCategory === "trash" ? "delete" : "trash";
    try {
      const data = await fetchApiJson<{ ok: boolean; count?: number }>(
        "/api/nodes/batch",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ids }),
        },
        "Batch action failed"
      );
      setSelectedIds(new Set());
      setIsBatchDeleteModalOpen(false);
      const processedCount = typeof data.count === "number" ? data.count : ids.length;
      if (processedCount < ids.length) {
        await Promise.all([loadDriveSnapshot(true), loadStats(true)]);
      } else {
        updateDriveSnapshot((prev) => {
          if (!prev) return prev;
          return action === "delete"
            ? deleteNodesInSnapshot(prev, ids)
            : trashNodesInSnapshot(prev, ids);
        });
        if (action === "delete") {
          loadStats(true);
        }
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : "Network error during batch deletion");
      await Promise.all([loadDriveSnapshot(true), loadStats(true)]);
    }
  };

  // Separate Folders and Files so Folders ALWAYS appear first
  const { folderItems, fileItems } = useMemo(() => {
    const folders: CloudFile[] = [];
    const regularFiles: CloudFile[] = [];

    filteredFiles.forEach((item) => {
      if (item.isFolder) {
        folders.push(item);
      } else {
        regularFiles.push(item);
      }
    });

    return { folderItems: folders, fileItems: regularFiles };
  }, [filteredFiles]);

  const fileCounts = useMemo(() => {
    const counts: Record<string, number> = { ...globalCategoryCounts };
    if (counts.all === undefined) counts.all = files.length;
    files.forEach((f) => {
      if (counts[f.category] === undefined) counts[f.category] = 0;
    });
    return counts;
  }, [files, globalCategoryCounts]);

  const previewModalFile = useMemo(() => {
    if (!previewFile) return null;
    const liveFile = files.find((f) => f.id === previewFile.id) || previewFile;
    return {
      id: liveFile.id!,
      name: liveFile.name,
      size: liveFile.size,
      sizeFormatted: liveFile.sizeFormatted,
      category: liveFile.category as any,
      mime: liveFile.contentType,
      updatedAt: liveFile.lastModified,
      thumbnail: liveFile.thumbnail,
      viewCount: liveFile.viewCount ?? 0,
      downloadCount: liveFile.downloadCount ?? 0,
      viewTrackUrl: `/api/nodes/${liveFile.id}/view`,
      streamTicketUrl: `/api/nodes/${liveFile.id}/stream-ticket`,
      allowDownload: liveFile.isSharedWithMe
        ? liveFile.allowDownload !== false && !liveFile.downloadRestricted
        : !liveFile.downloadRestricted,
      downloadRestricted: Boolean(liveFile.downloadRestricted),
    };
  }, [previewFile, files]);

  const previewModalItemsList = useMemo(() => {
    return files
      .filter((f) => !f.isFolder && Boolean(f.id))
      .map((f) => ({
        id: f.id!,
        name: f.name,
        size: f.size,
        sizeFormatted: f.sizeFormatted,
        category: f.category as any,
        mime: f.contentType,
        updatedAt: f.lastModified,
        thumbnail: f.thumbnail,
        viewCount: f.viewCount ?? 0,
        downloadCount: f.downloadCount ?? 0,
        viewTrackUrl: `/api/nodes/${f.id}/view`,
        streamTicketUrl: `/api/nodes/${f.id}/stream-ticket`,
        allowDownload: f.isSharedWithMe
          ? f.allowDownload !== false && !f.downloadRestricted
          : !f.downloadRestricted,
        downloadRestricted: Boolean(f.downloadRestricted),
      }));
  }, [files]);

  // Keep in-memory snapshot downloadCount in sync when a file download completes
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleDownloaded = (e: Event) => {
      const detail = (e as CustomEvent<{ url?: string; downloadCount?: number }>).detail;
      if (!detail?.url) return;
      const match = detail.url.match(/\/api\/nodes\/([^/?]+)\/content/);
      const targetId = match?.[1];
      if (!targetId) return;
      updateDriveSnapshot((prev) =>
        prev
          ? updateNodeStatsInSnapshot(prev, targetId, {
              downloadCount:
                typeof detail.downloadCount === "number" ? detail.downloadCount : undefined,
              downloadDelta: typeof detail.downloadCount === "number" ? 0 : 1,
            })
          : prev
      );
    };
    window.addEventListener("voyager:file-downloaded", handleDownloaded);
    return () => window.removeEventListener("voyager:file-downloaded", handleDownloaded);
  }, [updateDriveSnapshot]);

  if (isAuthenticated === null) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-white flex items-center justify-center font-sans">
        <div className="w-10 h-10 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (isAuthenticated === false) {
    return <LoginScreen onLoginSuccess={checkAuth} />;
  }

  return (
    <div className="relative min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 font-sans overflow-x-hidden select-none">
      <AnimatedBackground />

      {/* Navbar */}
      <Navbar
        stats={stats}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={() => {
          if (typeof window !== "undefined" && window.innerWidth < 768) {
            setIsMobileSidebarOpen((prev) => !prev);
          } else {
            setIsSidebarOpen((prev) => !prev);
          }
        }}
        onToggleMobileSidebar={() => setIsMobileSidebarOpen((prev) => !prev)}
        onLogout={handleLogout}
        isLoggingOut={isLoggingOut}
        isDark={isDark}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setIsSettingsOpen(true)}
        userProfile={userProfile}
      />

      <div className="flex h-[calc(100vh-4rem)] overflow-hidden">
        {/* Sidebar */}
        <Sidebar
          currentCategory={currentCategory}
          onSelectCategory={handleSelectCategory}
          stats={stats}
          fileCounts={fileCounts}
          isMobileOpen={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          isDesktopOpen={isSidebarOpen}
          onAddBucket={() => setIsAddBucketOpen(true)}
        />

        {/* Main Content Area */}
        <main
          onDragOver={(e) => {
            if (!e.dataTransfer?.types?.includes("Files")) return;
            e.preventDefault();
            setIsDragging(true);
          }}
          onContextMenu={handleWorkspaceContextMenu}
          className="flex-1 min-w-0 overflow-y-auto p-3 sm:p-5 md:p-6 lg:p-8 space-y-4 sm:space-y-6"
        >
          {currentCategory === "sector-map" ? (
            <SectorMap onBucketAdded={() => loadStats(true)} />
          ) : (
            <>
              {stats !== null && (stats.bucketsCount ?? 0) > 0 && (stats.activeBucketsCount ?? stats.bucketsCount ?? 0) === 0 && (
                <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-amber-500/10 via-red-500/10 to-transparent border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start sm:items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-amber-500/15 text-amber-500 border border-amber-500/20 shrink-0">
                      <HardDrive className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                        Connected Storage Buckets Are Unavailable ({stats.bucketName})
                      </h3>
                      <p className="text-[11px] sm:text-xs text-slate-600 dark:text-zinc-400 mt-0.5">
                        All configured Cloudflare R2 buckets are currently offline or read-only. Open Sector Map to test &amp; reconnect your buckets before uploading.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectCategory("sector-map")}
                    className="px-4 py-2 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-xs font-semibold shadow-md shadow-red-600/25 inline-flex items-center justify-center gap-1.5 transition-all hover:scale-[1.02] cursor-pointer shrink-0"
                  >
                    <span>Open Sector Map</span>
                  </button>
                </div>
              )}

              {stats !== null && (stats.bucketsCount ?? 0) === 0 && (
                <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-red-500/10 via-rose-500/10 to-transparent border border-red-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start sm:items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-red-600/15 text-red-500 border border-red-500/20 shrink-0">
                      <HardDrive className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                        Connect Your Cloudflare R2 Storage
                      </h3>
                      <p className="text-[11px] sm:text-xs text-slate-600 dark:text-zinc-400 mt-0.5">
                        Add your own R2 storage bucket credentials to upload, encrypt, and manage files in your personal drive.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsAddBucketOpen(true)}
                    className="px-4 py-2 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white text-xs font-semibold shadow-md shadow-red-600/25 inline-flex items-center justify-center gap-1.5 transition-all hover:scale-[1.02] cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Storage Bucket</span>
                  </button>
                </div>
              )}

              {/* Header: Breadcrumbs & Controls */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
                {/* Breadcrumbs with horizontal scroll on small devices */}
                <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400 overflow-x-auto py-1 scrollbar-none max-w-full">
                  {breadcrumbs.length > 1 && (
                    <button
                      onClick={() => window.history.back()}
                      className="p-1.5 rounded-lg hover:bg-slate-200 dark:hover:bg-white/10 text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer mr-0.5 shrink-0"
                      title="Back (Browser History)"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                  )}
                  {breadcrumbs.map((b, idx) => (
                    <React.Fragment key={idx}>
                      {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-600 shrink-0" />}
                      <button
                        onClick={() => handleBreadcrumbClick(b.id)}
                        className={`hover:text-slate-900 dark:hover:text-white transition-colors truncate max-w-[150px] sm:max-w-xs shrink-0 cursor-pointer ${
                          idx === breadcrumbs.length - 1 ? "text-slate-900 dark:text-white font-semibold" : ""
                        }`}
                      >
                        {b.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>

                {/* Action buttons & View toggles */}
                <div className="flex items-center flex-wrap sm:flex-nowrap justify-between sm:justify-end gap-1.5 sm:gap-2 shrink-0">
                  {/* Hidden file & folder inputs */}
                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        handleFilesSelected(e.target.files);
                        e.target.value = "";
                      }
                    }}
                    multiple
                    className="hidden"
                  />
                  <input
                    type="file"
                    ref={folderInputRef}
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        handleFolderUpload(e.target.files);
                        e.target.value = "";
                      }
                    }}
                    {...({ webkitdirectory: "", directory: "" } as any)}
                    multiple
                    className="hidden"
                  />

                  {/* Empty Trash Button (when in Trash category) */}
                  {currentCategory === "trash" && (
                    <button
                      onClick={() => setIsEmptyTrashModalOpen(true)}
                      disabled={filteredFiles.length === 0}
                      className="px-3 sm:px-3.5 py-1.5 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all shadow-md shadow-red-600/25 active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:from-red-600 disabled:hover:to-rose-600 disabled:active:scale-100"
                      title="Permanently delete all files in trash"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Empty Trash</span>
                    </button>
                  )}

                  {/* Action buttons: Upload Files, Upload Folder, New Folder */}
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!canUploadOrEdit}
                    className="px-2.5 sm:px-3 py-1.5 bg-white hover:bg-slate-100 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-medium text-slate-800 dark:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white dark:disabled:hover:bg-zinc-900"
                    title={canUploadOrEdit ? "Upload files" : "Upload not allowed in this view"}
                  >
                    <Upload className="w-3.5 h-3.5 text-red-500" />
                    <span>Upload Files</span>
                  </button>

                  <button
                    onClick={() => folderInputRef.current?.click()}
                    disabled={!canUploadOrEdit}
                    className="px-2.5 sm:px-3 py-1.5 bg-white hover:bg-slate-100 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-medium text-slate-800 dark:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white dark:disabled:hover:bg-zinc-900"
                    title={canUploadOrEdit ? "Upload a folder" : "Upload not allowed in this view"}
                  >
                    <FolderUp className="w-3.5 h-3.5 text-red-500" />
                    <span>Upload Folder</span>
                  </button>

                  <button
                    onClick={() => setIsCreateFolderOpen(true)}
                    disabled={!canUploadOrEdit}
                    className="px-2.5 sm:px-3 py-1.5 bg-white hover:bg-slate-100 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-medium text-slate-800 dark:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white dark:disabled:hover:bg-zinc-900"
                    title={canUploadOrEdit ? "Create new folder" : "Folder creation not allowed in this view"}
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-red-500" />
                    <span>New Folder</span>
                  </button>

                  {/* Select All Toggle Button */}
                  {filteredFiles.length > 0 && (
                    <button
                      onClick={handleSelectAll}
                      className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer border ${
                        isAllSelected
                          ? "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30 font-semibold"
                          : "bg-white hover:bg-slate-100 dark:bg-zinc-900 dark:hover:bg-zinc-800 border-slate-200 dark:border-white/10 text-slate-800 dark:text-white shadow-sm"
                      }`}
                      title={isAllSelected ? "Deselect all items" : "Select all items"}
                    >
                      <div
                        className={`w-3.5 h-3.5 rounded border flex items-center justify-center transition-colors ${
                          isAllSelected
                            ? "bg-red-600 border-red-600 text-white"
                            : isSomeSelected
                            ? "bg-red-500/20 border-red-500 text-red-600 dark:text-red-400"
                            : "border-slate-400 dark:border-zinc-500"
                        }`}
                      >
                        {isAllSelected ? (
                          <Check className="w-2.5 h-2.5 stroke-[3]" />
                        ) : isSomeSelected ? (
                          <div className="w-1.5 h-0.5 bg-red-600 dark:bg-red-400 rounded-sm" />
                        ) : null}
                      </div>
                      <span>{isAllSelected ? "Deselect All" : "Select All"}</span>
                    </button>
                  )}

                  {/* Batch Delete Button: Appears next to New Folder when items are selected */}
                  {selectedIds.size > 0 && (
                    <button
                      onClick={() => setIsBatchDeleteModalOpen(true)}
                      className="px-2.5 sm:px-3.5 py-1.5 bg-gradient-to-r from-red-600 via-rose-600 to-red-600 hover:from-red-500 hover:to-rose-500 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all shadow-md shadow-red-600/30 active:scale-95 cursor-pointer animate-in fade-in zoom-in-95 duration-150"
                      title={currentCategory === "trash" ? "Permanently delete selected items" : "Move selected items to trash"}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete ({selectedIds.size})</span>
                    </button>
                  )}

                  <div className="flex items-center bg-slate-200/80 dark:bg-zinc-900 p-0.5 rounded-xl border border-slate-200 dark:border-white/10">
                    <button
                      onClick={() => loadDriveSnapshot(true)}
                      disabled={isLoading}
                      className="p-1.5 rounded-lg cursor-pointer transition-colors text-slate-500 dark:text-zinc-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-40"
                      title="Sync from server"
                    >
                      <RefreshCw className={`w-4 h-4 ${isLoading ? "animate-spin" : ""}`} />
                    </button>
                    <button
                      onClick={() => setViewMode("grid")}
                      className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                        viewMode === "grid" ? "bg-white dark:bg-white/10 text-slate-900 dark:text-white shadow-sm" : "text-slate-500 dark:text-zinc-500 hover:text-slate-900 dark:hover:text-white"
                      }`}
                      title="Grid View"
                    >
                      <LayoutGrid className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => setViewMode("list")}
                      className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                        viewMode === "list" ? "bg-white dark:bg-white/10 text-slate-900 dark:text-white shadow-sm" : "text-slate-500 dark:text-zinc-500 hover:text-slate-900 dark:hover:text-white"
                      }`}
                      title="List View"
                    >
                      <List className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Trash info banner */}
              {currentCategory === "trash" && filteredFiles.length > 0 && (
                <div className="flex items-center justify-between p-3 sm:p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-400 text-xs">
                  <div className="flex items-center gap-2.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />
                    <span>Items in trash will remain until you empty your trash.</span>
                  </div>
                  <button
                    onClick={() => setIsEmptyTrashModalOpen(true)}
                    className="text-xs font-bold text-red-600 dark:text-red-400 hover:underline cursor-pointer ml-3 shrink-0"
                  >
                    Empty trash now
                  </button>
                </div>
              )}

              {/* Error banner */}
              {error && (
                <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs flex items-center gap-3">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* Files Grid or List */}
              {isLoading ? (
                <div className="py-24 flex flex-col items-center justify-center gap-4 text-slate-500 dark:text-zinc-500">
                  <RefreshCw className="w-6 h-6 animate-spin text-red-500" />
                  <p className="text-xs">Fetching items...</p>
                </div>
              ) : filteredFiles.length === 0 ? (
                <div className="py-24 flex flex-col items-center justify-center text-center gap-4 text-slate-500 dark:text-zinc-500 border border-dashed border-slate-300 dark:border-white/10 rounded-3xl bg-white/40 dark:bg-transparent">
                  <FolderOpen className="w-12 h-12 text-slate-400 dark:text-zinc-600" />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-700 dark:text-zinc-300">No items found</h3>
                    <p className="text-xs mt-1">Upload files or drag and drop items here to get started</p>
                  </div>
                </div>
              ) : viewMode === "grid" ? (
                <div className="space-y-6">
                  {/* Folders Section if any exist */}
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
                            isSelected={selectedIds.has(file.id!)}
                            isStarring={Boolean(file.id && starringIds.includes(file.id))}
                            onToggleSelect={() => handleToggleSelect(file.id!)}
                            onPreview={(f) => setPreviewFile(f)}
                            onOpenFolder={(k) => handleOpenFolder(k)}
                            onDelete={(k) => {
                              setDeleteTargetKey(k);
                              setIsDeleteModalOpen(true);
                            }}
                            onToggleStar={(k) => handleToggleStar(k)}
                            onCopyLink={(f) => setShareNode({ id: f.id!, name: f.name })}
                            onContextMenu={handleContextMenu}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Files Section if any exist */}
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
                            isSelected={selectedIds.has(file.id!)}
                            isStarring={Boolean(file.id && starringIds.includes(file.id))}
                            onToggleSelect={() => handleToggleSelect(file.id!)}
                            onPreview={(f) => setPreviewFile(f)}
                            onOpenFolder={(k) => handleOpenFolder(k)}
                            onDelete={(k) => {
                              setDeleteTargetKey(k);
                              setIsDeleteModalOpen(true);
                            }}
                            onToggleStar={(k) => handleToggleStar(k)}
                            onCopyLink={(f) => setShareNode({ id: f.id!, name: f.name })}
                            onContextMenu={handleContextMenu}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white/80 dark:bg-zinc-950/60 overflow-x-auto shadow-sm backdrop-blur-sm">
                  <table className="w-full text-left border-collapse min-w-[500px]">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-white/10 text-[11px] font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider bg-slate-50/50 dark:bg-white/[0.02]">
                        <th className="py-2.5 pl-3 sm:pl-4 pr-1 w-9 text-center">
                          <button
                            type="button"
                            onClick={handleSelectAll}
                            className={`w-4 h-4 rounded border inline-flex items-center justify-center transition-all cursor-pointer ${
                              isAllSelected
                                ? "bg-red-600 border-red-600 text-white shadow-sm"
                                : isSomeSelected
                                ? "bg-red-500/20 border-red-500 text-red-600 dark:text-red-400"
                                : "border-slate-400 dark:border-white/30 hover:border-red-500"
                            }`}
                            title={isAllSelected ? "Deselect all" : "Select all"}
                          >
                            {isAllSelected ? (
                              <Check className="w-3 h-3 stroke-[3]" />
                            ) : isSomeSelected ? (
                              <div className="w-2 h-0.5 bg-red-600 dark:bg-red-400 rounded-sm" />
                            ) : null}
                          </button>
                        </th>
                        <th className="py-2.5 px-2 sm:px-3">Name</th>
                        <th className="py-2.5 px-4 hidden sm:table-cell">Category</th>
                        <th className="py-2.5 px-3 sm:px-4">Size</th>
                        <th className="py-2.5 px-3 hidden sm:table-cell">Stats</th>
                        <th className="py-2.5 px-4 hidden md:table-cell">Modified</th>
                        <th className="py-2.5 px-3 sm:px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                      {/* Render All Folders First */}
                      {folderItems.map((file) => (
                        <FileTableRow
                          key={file.id}
                          file={file}
                          isSelected={selectedIds.has(file.id!)}
                          isStarring={Boolean(file.id && starringIds.includes(file.id))}
                          onToggleSelect={() => handleToggleSelect(file.id!)}
                          onPreview={(f) => setPreviewFile(f)}
                          onOpenFolder={(k) => handleOpenFolder(k)}
                          onDelete={(k) => {
                            setDeleteTargetKey(k);
                            setIsDeleteModalOpen(true);
                          }}
                          onToggleStar={(k) => handleToggleStar(k)}
                          onCopyLink={(f) => setShareNode({ id: f.id!, name: f.name })}
                          onContextMenu={handleContextMenu}
                        />
                      ))}
                      {/* Render All Files Second */}
                      {fileItems.map((file) => (
                        <FileTableRow
                          key={file.id}
                          file={file}
                          isSelected={selectedIds.has(file.id!)}
                          isStarring={Boolean(file.id && starringIds.includes(file.id))}
                          onToggleSelect={() => handleToggleSelect(file.id!)}
                          onPreview={(f) => setPreviewFile(f)}
                          onOpenFolder={(k) => handleOpenFolder(k)}
                          onDelete={(k) => {
                            setDeleteTargetKey(k);
                            setIsDeleteModalOpen(true);
                          }}
                          onToggleStar={(k) => handleToggleStar(k)}
                          onCopyLink={(f) => setShareNode({ id: f.id!, name: f.name })}
                          onContextMenu={handleContextMenu}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Drag & Drop Overlay */}
      {isDragging && (
        <DragDropOverlay
          onFilesDropped={(droppedFiles: File[]) => {
            setIsDragging(false);
            const hasFolders = droppedFiles.some((f) =>
              Boolean((f as any).webkitRelativePath && (f as any).webkitRelativePath.includes("/"))
            );
            if (hasFolders) {
              handleFolderUpload(droppedFiles);
            } else {
              handleFilesSelected(droppedFiles);
            }
          }}
          onDragLeave={() => setIsDragging(false)}
        />
      )}

      {/* Upload Drawer */}
      <UploadDrawer
        queue={uploadQueue}
        onClear={handleClearUploadQueue}
        onCancelItem={handleCancelUpload}
        onRetryItem={handleRetryUpload}
        onRetryAll={handleRetryAllUploads}
        onDismissItem={handleDismissUploadItem}
      />

      {/* Preview Modal */}
      <FilePreviewModal
        file={previewModalFile}
        itemsList={previewModalItemsList}
        onClose={() => setPreviewFile(null)}
        onShare={(f) => setShareNode({ id: f.id, name: f.name })}
        onNavigate={(item) => {
          const next = files.find((f) => f.id === item.id);
          if (next) setPreviewFile(next);
        }}
        onStatsUpdate={(nodeId, statsPatch) => {
          updateDriveSnapshot((prev) =>
            prev ? updateNodeStatsInSnapshot(prev, nodeId, statsPatch) : prev
          );
        }}
        onThumbnailSaved={(nodeId, thumbnail) => {
          updateDriveSnapshot((prev) =>
            prev ? updateNodeThumbnailInSnapshot(prev, nodeId, thumbnail) : prev
          );
        }}
      />

      {/* Share Dialog */}
      {shareNode && (
        <ShareDialog
          nodeId={shareNode.id}
          nodeName={shareNode.name}
          isOpen={Boolean(shareNode)}
          onClose={() => setShareNode(null)}
          onPolicyUpdated={() => loadDriveSnapshot(true)}
        />
      )}

      {/* Create Folder Modal */}
      <CreateFolderModal
        isOpen={isCreateFolderOpen}
        onClose={() => setIsCreateFolderOpen(false)}
        onCreateFolder={handleCreateFolder}
      />

      {/* Delete / Trash Confirm Modal */}
      <DeleteConfirmModal
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={handleDeleteConfirm}
        itemName={files.find((f) => f.id === deleteTargetKey)?.name || "item"}
        isFolder={Boolean(files.find((f) => f.id === deleteTargetKey)?.isFolder)}
      />

      {/* Empty Trash Confirm Modal */}
      <DeleteConfirmModal
        isOpen={isEmptyTrashModalOpen}
        onClose={() => setIsEmptyTrashModalOpen(false)}
        onConfirm={handleEmptyTrash}
        itemName="All items in trash"
        isFolder={false}
        itemCount={filteredFiles.length}
        isEmptyTrash={true}
      />

      {/* Batch Delete Confirm Modal */}
      <DeleteConfirmModal
        isOpen={isBatchDeleteModalOpen}
        onClose={() => setIsBatchDeleteModalOpen(false)}
        onConfirm={handleBatchDeleteConfirm}
        itemName={`${selectedIds.size} selected items`}
        isFolder={false}
        itemCount={selectedIds.size}
        isBatch={true}
        isTrashAction={currentCategory !== "trash"}
        isEmptyTrash={currentCategory === "trash"}
      />

      {/* User Settings & 2FA Modal */}
      {isSettingsOpen && (
        <UserSettingsModal
          user={userProfile}
          stats={stats}
          onClose={() => setIsSettingsOpen(false)}
          onProfileUpdated={(updated) => {
            setUserProfile((prev: any) => ({ ...prev, ...updated }));
          }}
          onOpenSectorMap={() => handleSelectCategory("sector-map")}
          onAddBucket={() => setIsAddBucketOpen(true)}
        />
      )}

      {/* Add Storage Bucket Modal */}
      <AddBucketModal
        isOpen={isAddBucketOpen}
        onClose={() => setIsAddBucketOpen(false)}
        onSuccess={() => {
          loadStats(true);
        }}
      />

      {/* Right Click Context Menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          file={contextMenu.file}
          onClose={() => setContextMenu(null)}
          onPreview={(f) => {
            if (f.isFolder) handleOpenFolder(f.key);
            else setPreviewFile(f);
          }}
          onOpenFolder={(k) => handleOpenFolder(k)}
          onDownload={(f) => {
            if (f.downloadUrl) downloadFile(f.downloadUrl, f.name, f.size);
          }}
          onDuplicate={handleDuplicate}
          onMove={(f) => setMoveCopyTarget({ file: f, mode: "move" })}
          onCopyTo={(f) => setMoveCopyTarget({ file: f, mode: "copy" })}
          onRename={(f) => setRenameTarget(f)}
          onShare={(f) => setShareNode({ id: f.id!, name: f.name })}
          onCopyLink={handleCopyLink}
          onToggleStar={(k) => handleToggleStar(k)}
          onToggleDownloadRestricted={handleToggleDownloadRestricted}
          onDelete={(f) => {
            setDeleteTargetKey(f.key);
            setIsDeleteModalOpen(true);
          }}
        />
      )}

      {/* Empty Space Workspace Context Menu */}
      {workspaceContextMenu && (
        <WorkspaceContextMenu
          x={workspaceContextMenu.x}
          y={workspaceContextMenu.y}
          locationLabel={breadcrumbs[breadcrumbs.length - 1]?.name || "Home"}
          canUploadOrEdit={canUploadOrEdit}
          isTrashView={currentCategory === "trash"}
          hasItems={filteredFiles.length > 0}
          isAllSelected={isAllSelected}
          viewMode={viewMode}
          onClose={() => setWorkspaceContextMenu(null)}
          onNewFolder={() => setIsCreateFolderOpen(true)}
          onUploadFiles={() => fileInputRef.current?.click()}
          onUploadFolder={() => folderInputRef.current?.click()}
          onToggleSelectAll={handleSelectAll}
          onToggleViewMode={(nextMode) => setViewMode(nextMode)}
          onRefresh={() => loadDriveSnapshot(true)}
          onEmptyTrash={() => setIsEmptyTrashModalOpen(true)}
        />
      )}

      {/* Rename Modal */}
      <RenameModal
        isOpen={Boolean(renameTarget)}
        file={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSuccess={(newName, updatedNode) => {
          const targetId = renameTarget?.id;
          setRenameTarget(null);
          if (targetId) {
            updateDriveSnapshot((prev) =>
              prev
                ? renameNodeInSnapshot(
                    prev,
                    targetId,
                    updatedNode?.name || newName,
                    updatedNode?.updatedAt
                  )
                : prev
            );
          }
        }}
      />

      {/* Move & Copy Modal */}
      <MoveCopyModal
        isOpen={Boolean(moveCopyTarget)}
        mode={moveCopyTarget?.mode || "move"}
        file={moveCopyTarget?.file || null}
        cachedNodes={driveSnapshot?.nodes}
        onFolderCreated={(folder) => {
          updateDriveSnapshot((prev) =>
            prev ? upsertNodesInSnapshot(prev, [folder]) : prev
          );
        }}
        onClose={() => setMoveCopyTarget(null)}
        onSuccess={(result) => {
          setMoveCopyTarget(null);
          if (!result) return;
          if (result.mode === "move" && result.node) {
            updateDriveSnapshot((prev) =>
              prev
                ? moveNodeInSnapshot(
                    prev,
                    result.node.id,
                    result.node.parentId ?? null,
                    result.node.ancestors || [],
                    result.node.updatedAt
                  )
                : prev
            );
          } else if (result.mode === "copy") {
            const rawCopied = Array.isArray(result.copiedNodes)
              ? result.copiedNodes
              : result.node
              ? [result.node]
              : [];
            if (rawCopied.length > 0) {
              const normalized = rawCopied.map(normalizeApiNode);
              updateDriveSnapshot((prev) =>
                prev ? upsertNodesInSnapshot(prev, normalized) : prev
              );
            }
          }
        }}
      />

      {/* Global Background Action Indicator (for async copy/policy/link tasks) */}
      {(backgroundTasks.length > 0 || isLoggingOut) && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[10000] px-4 py-2.5 rounded-2xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl border border-slate-200 dark:border-white/15 shadow-2xl flex items-center gap-2.5 text-xs font-semibold text-slate-800 dark:text-zinc-100 pointer-events-none animate-in fade-in slide-in-from-bottom-2 duration-150"
        >
          <Loader2 className="w-4 h-4 animate-spin text-red-500 shrink-0" />
          <span className="truncate max-w-[280px] sm:max-w-sm">
            {isLoggingOut
              ? "Signing out..."
              : backgroundTasks[backgroundTasks.length - 1]?.label}
          </span>
        </div>
      )}
    </div>
  );
}
