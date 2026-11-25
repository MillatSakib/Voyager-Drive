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
import { ContextMenu } from "@/components/ContextMenu";
import { RenameModal } from "@/components/RenameModal";
import { MoveCopyModal } from "@/components/MoveCopyModal";
import { CloudFile, StorageStats, UploadProgressItem } from "@/lib/types";
import { formatBytes, downloadFile } from "@/lib/utils";
import { syncMediaPreferenceFromProfile } from "@/lib/mediaPreference";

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
  const [sessionRemainingSeconds, setSessionRemainingSeconds] = useState<number | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Drive state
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
  const [renameTarget, setRenameTarget] = useState<CloudFile | null>(null);
  const [moveCopyTarget, setMoveCopyTarget] = useState<{ file: CloudFile; mode: "move" | "copy" } | null>(null);
  const [isAddBucketOpen, setIsAddBucketOpen] = useState(false);

  // Upload input refs & edit permissions
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [currentFolderCanEdit, setCurrentFolderCanEdit] = useState<boolean>(true);

  // Upload Queue
  const [uploadQueue, setUploadQueue] = useState<UploadProgressItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  // Check auth on boot
  const checkAuth = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me");
      const data = await res.json();
      if (res.ok && data.ok) {
        setIsAuthenticated(true);
        setUserProfile(data.user);
        if (data.user.preferences) {
          syncMediaPreferenceFromProfile(data.user.preferences);
        }
        setSessionRemainingSeconds(data.remainingSessionSeconds);
      } else {
        setIsAuthenticated(false);
      }
    } catch {
      setIsAuthenticated(false);
    }
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  // Session timer countdown
  useEffect(() => {
    if (!isAuthenticated) return;
    const interval = setInterval(() => {
      setSessionRemainingSeconds((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          setIsAuthenticated(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [isAuthenticated]);

  // Load cluster stats
  const loadStats = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/buckets");
      const data = await res.json();
      if (data.ok && data.buckets) {
        const total = data.buckets.reduce((acc: number, b: any) => acc + b.capacityBytes, 0);
        const used = data.buckets.reduce((acc: number, b: any) => acc + b.usedBytes + b.reservedBytes, 0);
        const pct = total > 0 ? Math.round((used / total) * 100) : 0;
        setStats({
          usedBytes: used,
          totalBytes: total,
          usedFormatted: formatBytes(used),
          totalFormatted: formatBytes(total),
          percentUsed: pct,
          totalFiles: files.length,
          isR2Configured: data.buckets.length > 0,
          bucketName:
            data.buckets.length > 0
              ? `${data.buckets.length} Active Bucket${data.buckets.length > 1 ? "s" : ""}`
              : "0 Active Buckets",
          bucketsCount: data.buckets.length,
        });
      }
    } catch {}
  }, [files.length]);

  // Load files
  const loadFiles = useCallback(async () => {
    if (!isAuthenticated) return;
    setIsLoading(true);
    setError(null);

    try {
      const params = new URLSearchParams();
      if (currentFolderId) params.set("parentId", currentFolderId);
      if (currentCategory === "starred") params.set("view", "starred");
      else if (currentCategory === "trash") params.set("view", "trash");
      else if (currentCategory === "recent") params.set("view", "recent");
      else if (currentCategory === "shared") params.set("view", "shared");
      else if (currentCategory !== "all") params.set("category", currentCategory);
      if (searchQuery) params.set("q", searchQuery);

      const res = await fetch(`/api/nodes?${params.toString()}`);
      const data = await res.json();
      if (data.ok) {
        if (data.counts) {
          setGlobalCategoryCounts(data.counts);
        }
        const mapped: CloudFile[] = data.nodes.map((n: any) => {
          const isOwner = !n.isSharedWithMe;
          const isRestricted = Boolean(n.downloadRestricted);
          const canDownload =
            !isRestricted && (isOwner || n.allowDownload !== false) && n.type !== "folder";
          const previewUrl =
            n.type !== "folder"
              ? `/api/nodes/${n.id}/content?disposition=inline`
              : undefined;
          return {
            id: n.id,
            key: n.id,
            name: n.name,
            size: n.size,
            sizeFormatted: n.sizeFormatted,
            lastModified: n.updatedAt,
            downloadUrl: canDownload ? `/api/nodes/${n.id}/content?disposition=attachment` : undefined,
            previewUrl,
            contentType: n.mime,
            category: n.category,
            isFolder: n.type === "folder",
            isStarred: n.isStarred,
            status: n.status,
            health: n.health,
            protection: n.protection,
            parentId: n.parentId,
            sharedAt: n.sharedAt,
            sharedAtFormatted: n.sharedAtFormatted,
            sharedBy: n.sharedBy,
            sharedRole: n.sharedRole,
            allowDownload: n.allowDownload,
            downloadRestricted: isRestricted,
            ownDownloadRestricted:
              typeof n.ownDownloadRestricted === "boolean" ? n.ownDownloadRestricted : null,
            downloadRestrictedInherited: Boolean(n.downloadRestrictedInherited),
            isSharedWithMe: Boolean(n.isSharedWithMe),
          };
        });
        setFiles(mapped);
      } else {
        setError(data.error || "Failed to load files");
      }
    } catch {
      setError("Failed to fetch files from server.");
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated, currentFolderId, currentCategory, searchQuery]);

  useEffect(() => {
    if (isAuthenticated) {
      loadFiles();
      loadStats();
    }
  }, [isAuthenticated, loadFiles, loadStats]);

  // Handle logout
  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {}
    setIsAuthenticated(false);
  };

  // Resumable Chunked Upload
  const uploadFile = async (
    file: File,
    targetParentId?: string | null,
    skipRefetch = false
  ) => {
    const uploadItem: UploadProgressItem = {
      id: `${file.name}-${Date.now()}`,
      name: file.name,
      size: file.size,
      sizeFormatted: formatBytes(file.size),
      progress: 0,
      status: "uploading",
    };

    setUploadQueue((prev) => [uploadItem, ...prev]);

    try {
      // 1. Initialize upload session
      const initRes = await fetch("/api/uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: file.name,
          size: file.size,
          mime: file.type || "application/octet-stream",
          parentId: targetParentId !== undefined ? targetParentId : currentFolderId,
        }),
      });
      const initData = await initRes.json();
      if (!initData.ok) {
        throw new Error(initData.error || "Failed to initialize upload");
      }

      const { uploadId, chunkSize, totalChunks } = initData;

      // 2. Upload chunks with up to 3 concurrent requests
      const chunkIndexes = Array.from({ length: totalChunks }, (_, i) => i);
      let completedChunks = 0;

      const uploadSingleChunk = async (idx: number) => {
        const start = idx * chunkSize;
        const end = Math.min(start + chunkSize, file.size);
        const blobSlice = file.slice(start, end);
        const buffer = await blobSlice.arrayBuffer();

        const putRes = await fetch(`/api/uploads/${uploadId}/chunks/${idx}`, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: buffer,
        });

        const putData = await putRes.json();
        if (!putData.ok) {
          throw new Error(putData.error || `Chunk ${idx} upload failed`);
        }

        completedChunks++;
        const pct = Math.round((completedChunks / totalChunks) * 100);
        setUploadQueue((prev) =>
          prev.map((i) => (i.id === uploadItem.id ? { ...i, progress: pct } : i))
        );
      };

      // Upload chunks with up to 3 concurrent workers
      const queue = [...chunkIndexes];
      const concurrency = Math.min(3, queue.length);
      const workers = Array.from({ length: concurrency }, async () => {
        while (queue.length > 0) {
          const idx = queue.shift();
          if (idx !== undefined) {
            await uploadSingleChunk(idx);
          }
        }
      });
      await Promise.all(workers);

      // 3. Complete upload
      const completeRes = await fetch(`/api/uploads/${uploadId}/complete`, {
        method: "POST",
      });
      const completeData = await completeRes.json();
      if (!completeData.ok) {
        throw new Error(completeData.error || "Failed to finalize upload");
      }

      setUploadQueue((prev) =>
        prev.map((i) =>
          i.id === uploadItem.id ? { ...i, progress: 100, status: "completed" } : i
        )
      );

      if (!skipRefetch) {
        loadFiles();
        loadStats();
      }
    } catch (err: any) {
      setUploadQueue((prev) =>
        prev.map((i) =>
          i.id === uploadItem.id
            ? { ...i, status: "error", error: err.message || "Upload failed" }
            : i
        )
      );
    }
  };

  const handleFilesSelected = async (selectedFiles: FileList | File[]) => {
    const fileList = Array.from(selectedFiles);
    if (fileList.length === 0) return;
    if (fileList.length === 1) {
      await uploadFile(fileList[0]);
    } else {
      for (const f of fileList) {
        await uploadFile(f, currentFolderId, true);
      }
      loadFiles();
      loadStats();
    }
  };

  // Folder Upload: Creates nested folder structure and uploads files inside
  const handleFolderUpload = async (selectedFiles: FileList | File[]) => {
    const filesArray = Array.from(selectedFiles);
    if (filesArray.length === 0) return;

    const folderMap = new Map<string, string>();

    for (const file of filesArray) {
      const relPath = (file as any).webkitRelativePath || file.name;
      const segments = relPath.split("/").filter(Boolean);

      let effectiveParentId: string | null = currentFolderId;

      if (segments.length > 1) {
        let currentPath = "";
        for (let i = 0; i < segments.length - 1; i++) {
          const segName = segments[i];
          currentPath = currentPath ? `${currentPath}/${segName}` : segName;

          if (folderMap.has(currentPath)) {
            effectiveParentId = folderMap.get(currentPath)!;
          } else {
            try {
              const res = await fetch("/api/nodes/folder", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: segName, parentId: effectiveParentId }),
              });
              const data = await res.json();
              if (res.ok && data.ok && data.folder) {
                effectiveParentId = data.folder.id;
                folderMap.set(currentPath, data.folder.id);
              }
            } catch (err) {
              console.error("Folder creation failed during folder upload", err);
            }
          }
        }
      }

      // Upload with skipRefetch=true so each individual file does not trigger a refetch
      await uploadFile(file, effectiveParentId, true);
    }

    // Refetch once after ALL files in the folder have finished uploading
    loadFiles();
    loadStats();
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

      // Check if folder is already present in existing breadcrumbs
      setBreadcrumbs((prev) => {
        const existingIdx = prev.findIndex((b) => b.id === targetFolderId);
        if (existingIdx !== -1) {
          return prev.slice(0, existingIdx + 1);
        }
        return prev;
      });

      // Fetch folder info to ensure accurate breadcrumb trail on direct reload/jump
      try {
        const res = await fetch(`/api/nodes/${targetFolderId}`);
        const data = await res.json();
        if (data.ok && data.node) {
          setCurrentFolderCanEdit(Boolean(data.node.canEdit !== false));
          if (data.node.breadcrumbs && data.node.breadcrumbs.length > 0) {
            setBreadcrumbs(data.node.breadcrumbs);
          } else {
            setBreadcrumbs((prev) => {
              if (prev.some((b) => b.id === targetFolderId)) return prev;
              return [...prev, { id: data.node.id, name: data.node.name }];
            });
          }
        }
      } catch {}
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
    };

    window.addEventListener("hashchange", handleHash);
    window.addEventListener("popstate", handleHash);

    return () => {
      window.removeEventListener("hashchange", handleHash);
      window.removeEventListener("popstate", handleHash);
    };
  }, [isAuthenticated, applyRouteFromHash]);

  // Folder navigation (updates hash so browser back/forward history is preserved)
  const handleOpenFolder = useCallback((folderId: string) => {
    if (typeof window !== "undefined") {
      window.location.hash = `folders/${folderId}`;
    }
  }, []);

  const handleBreadcrumbClick = useCallback((targetId: string | null) => {
    if (typeof window !== "undefined") {
      if (targetId) {
        window.location.hash = `folders/${targetId}`;
      } else {
        window.location.hash = "my-drive";
      }
    }
  }, []);

  const handleSelectCategory = useCallback((cat: string) => {
    if (typeof window !== "undefined") {
      if (cat === "all") {
        window.location.hash = "my-drive";
      } else {
        window.location.hash = `category/${cat}`;
      }
    }
  }, []);

  // Create folder
  const handleCreateFolder = async (folderName: string) => {
    try {
      const targetParentId = currentCategory === "all" ? currentFolderId : null;
      const res = await fetch("/api/nodes/folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: folderName, parentId: targetParentId }),
      });
      const data = await res.json();
      if (data.ok) {
        setIsCreateFolderOpen(false);
        if (currentCategory !== "all") {
          handleSelectCategory("all");
        } else {
          loadFiles();
        }
      }
    } catch {}
  };

  // Delete / Trash
  const handleDeleteConfirm = async () => {
    if (!deleteTargetKey) return;
    try {
      if (currentCategory === "trash") {
        await fetch(`/api/nodes/${deleteTargetKey}`, { method: "DELETE" });
      } else {
        await fetch(`/api/nodes/${deleteTargetKey}/trash`, { method: "POST" });
      }
      setIsDeleteModalOpen(false);
      setDeleteTargetKey(null);
      loadFiles();
      loadStats();
    } catch {}
  };

  // Empty entire trash
  const handleEmptyTrash = async () => {
    try {
      const res = await fetch("/api/trash", { method: "DELETE" });
      const data = await res.json();
      if (res.ok && data.ok) {
        setIsEmptyTrashModalOpen(false);
        loadFiles();
        loadStats();
      } else {
        alert(data.error || "Failed to empty trash");
      }
    } catch {
      alert("Network error emptying trash");
    }
  };

  // Toggle star
  const handleToggleStar = async (fileKey: string) => {
    const file = files.find((f) => f.id === fileKey);
    if (!file) return;
    try {
      await fetch(`/api/nodes/${fileKey}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isStarred: !file.isStarred }),
      });
      setFiles((prev) =>
        prev.map((f) => (f.id === fileKey ? { ...f, isStarred: !f.isStarred } : f))
      );
    } catch {}
  };

  const handleToggleDownloadRestricted = async (file: CloudFile) => {
    if (!file.id) return;
    try {
      const res = await fetch(`/api/nodes/${file.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ downloadRestricted: !file.downloadRestricted }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        loadFiles();
      } else {
        alert(data.error || "Failed to update download restriction");
      }
    } catch {
      alert("Failed to update download restriction");
    }
  };

  // Context Menu & Move/Copy/Rename Handlers
  const handleContextMenu = useCallback((e: React.MouseEvent, file: CloudFile) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, file });
  }, []);

  const handleDuplicate = async (file: CloudFile) => {
    try {
      const res = await fetch(`/api/nodes/${file.id}/copy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetParentId: file.parentId || null }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        loadFiles();
        loadStats();
      } else {
        alert(data.error || "Failed to make a copy");
      }
    } catch {
      alert("Failed to make a copy");
    }
  };

  const handleCopyLink = async (file: CloudFile) => {
    try {
      const res = await fetch(`/api/nodes/${file.id}/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "public", role: "viewer", allowDownload: true }),
      });
      const data = await res.json();
      if (res.ok && data.share?.shareUrl) {
        await navigator.clipboard.writeText(data.share.shareUrl);
      }
    } catch {}
    setShareNode({ id: file.id!, name: file.name });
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
    try {
      const action = currentCategory === "trash" ? "delete" : "trash";
      const res = await fetch("/api/nodes/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ids }),
      });
      const data = await res.json();
      if (data.ok) {
        setSelectedIds(new Set());
        setIsBatchDeleteModalOpen(false);
        loadFiles();
        loadStats();
      } else {
        alert(data.error || "Batch action failed");
      }
    } catch {
      alert("Network error during batch deletion");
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
      if (f.isStarred) counts["starred"] = (counts["starred"] || 0) + 1;
    });
    return counts;
  }, [files, globalCategoryCounts]);

  const previewModalFile = useMemo(() => {
    if (!previewFile) return null;
    return {
      id: previewFile.id!,
      name: previewFile.name,
      sizeFormatted: previewFile.sizeFormatted,
      category: previewFile.category as any,
      mime: previewFile.contentType,
      updatedAt: previewFile.lastModified,
      allowDownload: previewFile.isSharedWithMe
        ? previewFile.allowDownload !== false && !previewFile.downloadRestricted
        : !previewFile.downloadRestricted,
      downloadRestricted: Boolean(previewFile.downloadRestricted),
    };
  }, [previewFile]);

  const previewModalItemsList = useMemo(() => {
    return files.map((f) => ({
      id: f.id!,
      name: f.name,
      sizeFormatted: f.sizeFormatted,
      category: f.category as any,
      mime: f.contentType,
      updatedAt: f.lastModified,
      allowDownload: f.isSharedWithMe
        ? f.allowDownload !== false && !f.downloadRestricted
        : !f.downloadRestricted,
      downloadRestricted: Boolean(f.downloadRestricted),
    }));
  }, [files]);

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
        sessionRemainingSeconds={sessionRemainingSeconds}
        onLogout={handleLogout}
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
            e.preventDefault();
            setIsDragging(true);
          }}
          className="flex-1 min-w-0 overflow-y-auto p-3 sm:p-5 md:p-6 lg:p-8 space-y-4 sm:space-y-6"
        >
          {currentCategory === "sector-map" ? (
            <SectorMap onBucketAdded={loadStats} />
          ) : (
            <>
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
      <UploadDrawer queue={uploadQueue} onClear={() => setUploadQueue([])} />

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
      />

      {/* Share Dialog */}
      {shareNode && (
        <ShareDialog
          nodeId={shareNode.id}
          nodeName={shareNode.name}
          isOpen={Boolean(shareNode)}
          onClose={() => setShareNode(null)}
          onPolicyUpdated={loadFiles}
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
          loadStats();
          loadFiles();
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
            if (f.downloadUrl) downloadFile(f.downloadUrl, f.name);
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

      {/* Rename Modal */}
      <RenameModal
        isOpen={Boolean(renameTarget)}
        file={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSuccess={() => {
          setRenameTarget(null);
          loadFiles();
        }}
      />

      {/* Move & Copy Modal */}
      <MoveCopyModal
        isOpen={Boolean(moveCopyTarget)}
        mode={moveCopyTarget?.mode || "move"}
        file={moveCopyTarget?.file || null}
        onClose={() => setMoveCopyTarget(null)}
        onSuccess={() => {
          setMoveCopyTarget(null);
          loadFiles();
          loadStats();
        }}
      />
    </div>
  );
}
