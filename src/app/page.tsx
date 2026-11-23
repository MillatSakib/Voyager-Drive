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
  ChevronRight,
  ArrowLeft,
  Home,
  AlertTriangle,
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
import { CloudFile, StorageStats, UploadProgressItem } from "@/lib/types";
import { formatBytes } from "@/lib/utils";

export default function DrivePage() {
  // Theme state: dark / light
  const [isDark, setIsDark] = useState(true);

  // Theme animation & fallback state identical to redesign-two-eta.vercel.app
  const [isThemeTransitioning, setIsThemeTransitioning] = useState(false);
  const [fallbackTheme, setFallbackTheme] = useState<"dark" | "light" | null>(null);
  const [fallbackRipple, setFallbackRipple] = useState<{ x: number; y: number; radius: number } | null>(null);
  const themeTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Initialize theme from localStorage or document
  useEffect(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("seyam_drive_theme");
      if (saved === "light") {
        setIsDark(false);
        document.documentElement.classList.remove("dark");
        document.documentElement.setAttribute("data-theme", "light");
        document.documentElement.style.colorScheme = "light";
      } else {
        setIsDark(true);
        document.documentElement.classList.add("dark");
        document.documentElement.setAttribute("data-theme", "dark");
        document.documentElement.style.colorScheme = "dark";
      }
    }
  }, []);

  const toggleTheme = (e?: React.MouseEvent) => {
    if (typeof window === "undefined") return;
    if (themeTimeoutRef.current) clearTimeout(themeTimeoutRef.current);

    const docEl = document.documentElement;
    let clickX = window.innerWidth - 80;
    let clickY = 40;

    if (e && e.clientX && e.clientY) {
      clickX = e.clientX;
      clickY = e.clientY;
    } else {
      const toggleBtn = document.querySelector("[data-theme-toggle]");
      if (toggleBtn) {
        const rect = toggleBtn.getBoundingClientRect();
        clickX = rect.left + rect.width / 2;
        clickY = rect.top + rect.height / 2;
      }
    }

    const maxRadius = Math.hypot(
      Math.max(clickX, window.innerWidth - clickX),
      Math.max(clickY, window.innerHeight - clickY)
    );

    docEl.style.setProperty("--theme-x", `${clickX}px`);
    docEl.style.setProperty("--theme-y", `${clickY}px`);
    docEl.style.setProperty("--theme-r", `${maxRadius}px`);

    const targetDark = !isDark;
    const targetTheme: "dark" | "light" = targetDark ? "dark" : "light";

    const updateDOM = (nextDark: boolean) => {
      if (nextDark) {
        docEl.classList.add("dark");
        docEl.setAttribute("data-theme", "dark");
        docEl.style.colorScheme = "dark";
        localStorage.setItem("seyam_drive_theme", "dark");
      } else {
        docEl.classList.remove("dark");
        docEl.setAttribute("data-theme", "light");
        docEl.style.colorScheme = "light";
        localStorage.setItem("seyam_drive_theme", "light");
      }
      setIsDark(nextDark);
    };

    const doc = document as unknown as {
      startViewTransition?: (callback: () => void) => { finished: Promise<void> };
    };

    if (
      typeof doc.startViewTransition === "function" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      setIsThemeTransitioning(true);
      const transition = doc.startViewTransition(() => {
        updateDOM(targetDark);
      });
      transition.finished.finally(() => {
        setIsThemeTransitioning(false);
      });
      themeTimeoutRef.current = setTimeout(() => {
        setIsThemeTransitioning(false);
      }, 550);
    } else {
      setIsThemeTransitioning(true);
      setFallbackTheme(targetTheme);
      setFallbackRipple({ x: clickX, y: clickY, radius: maxRadius });
      docEl.classList.add("theme-fallback-transitioning");

      setTimeout(() => {
        updateDOM(targetDark);
      }, 200);

      themeTimeoutRef.current = setTimeout(() => {
        docEl.classList.remove("theme-fallback-transitioning");
        setIsThemeTransitioning(false);
        setFallbackTheme(null);
        setFallbackRipple(null);
      }, 550);
    }
  };

  // Authentication states
  const [authChecking, setAuthChecking] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  // Files & Drive states
  const [files, setFiles] = useState<CloudFile[]>([]);
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [currentCategory, setCurrentCategory] = useState("all");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [sortBy, setSortBy] = useState<"date" | "name" | "size">("date");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");

  // Folder navigation and creation states
  const [currentFolder, setCurrentFolder] = useState<string>("");
  const [newFolderModalOpen, setNewFolderModalOpen] = useState(false);

  // Custom Delete confirmation modal state
  const [deleteModalState, setDeleteModalState] = useState<{
    isOpen: boolean;
    key: string;
    itemName: string;
    isFolder: boolean;
    itemCount?: number;
    itemSizeFormatted?: string;
  }>({
    isOpen: false,
    key: "",
    itemName: "",
    isFolder: false,
  });

  // Compute breadcrumbs for current folder navigation
  const breadcrumbs = useMemo(() => {
    if (!currentFolder) return [];
    const parts = currentFolder.replace(/\/+$/, "").split("/");
    const crumbs: { name: string; path: string }[] = [];
    let accumulated = "";
    for (const part of parts) {
      accumulated += part + "/";
      crumbs.push({ name: part, path: accumulated });
    }
    return crumbs;
  }, [currentFolder]);

  // UI state
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [isMobile, setIsMobile] = useState(false);
  const [previewFile, setPreviewFile] = useState<CloudFile | null>(null);

  // Track viewport size for mobile drawer vs desktop sidebar
  useEffect(() => {
    const updateSize = () => setIsMobile(window.innerWidth < 768);
    updateSize();
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadProgressItem[]>([]);
  const [starredKeys, setStarredKeys] = useState<string[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [sortDropdownOpen, setSortDropdownOpen] = useState(false);
  const sortDropdownRef = useRef<HTMLDivElement | null>(null);

  const mobileFileInputRef = useRef<HTMLInputElement | null>(null);

  // Toggle sidebar for current viewport size
  const handleToggleSidebar = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setMobileSidebarOpen((prev) => !prev);
    } else {
      setDesktopSidebarOpen((prev) => !prev);
    }
  }, []);

  // Keyboard shortcut Ctrl+B / Cmd+B to toggle sidebar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        handleToggleSidebar();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleToggleSidebar]);

  // Close sort dropdown when clicked outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (sortDropdownRef.current && !sortDropdownRef.current.contains(event.target as Node)) {
        setSortDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Show temporary toast message
  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  }, []);

  // Logout handler for all devices (supports optional session expiry reason)
  const handleLogout = useCallback(async (reason?: string) => {
    try {
      if (typeof window !== "undefined") {
        localStorage.removeItem("drive_token");
        localStorage.removeItem("drive_token_expires_at");
      }
      await fetch("/api/auth", { method: "DELETE" });
    } catch {
      // ignore
    } finally {
      setIsAuthenticated(false);
      setFiles([]);
      if (reason) {
        showToast(reason);
      } else {
        showToast("Logged out successfully");
      }
    }
  }, [showToast]);

  // Session remaining seconds state (for 10-minute countdown across all devices)
  const [sessionRemainingSeconds, setSessionRemainingSeconds] = useState<number | null>(null);

  // Check authentication status
  const checkAuth = useCallback(async () => {
    try {
      setAuthChecking(true);
      const token = typeof window !== "undefined" ? localStorage.getItem("drive_token") || "" : "";
      const res = await fetch("/api/auth", {
        headers: token ? { "x-drive-token": token } : {},
      });
      const data = await res.json();
      if (!data.isAuthRequired || data.isAuthenticated) {
        setIsAuthenticated(true);
      } else {
        setIsAuthenticated(false);
        if (typeof window !== "undefined") {
          localStorage.removeItem("drive_token");
          localStorage.removeItem("drive_token_expires_at");
        }
      }
    } catch {
      setIsAuthenticated(false);
    } finally {
      setAuthChecking(false);
    }
  }, []);

  // 10-Minute Auto-Logout Timer: Enforces automatic logout after 10 minutes on all devices
  useEffect(() => {
    if (!isAuthenticated) {
      setSessionRemainingSeconds(null);
      return;
    }

    const checkSession = () => {
      if (typeof window === "undefined") return;
      const rawExp = localStorage.getItem("drive_token_expires_at");
      if (!rawExp) {
        // Fallback: initialize 10 minutes from now if timestamp wasn't set yet
        const newExp = Date.now() + 10 * 60 * 1000;
        localStorage.setItem("drive_token_expires_at", String(newExp));
        setSessionRemainingSeconds(600);
        return;
      }

      const expiresAt = parseInt(rawExp, 10);
      const now = Date.now();
      const remaining = Math.max(0, Math.floor((expiresAt - now) / 1000));
      setSessionRemainingSeconds(remaining);

      // When 10 minutes expire, auto logout immediately
      if (remaining <= 0) {
        handleLogout("Session expired after 10 minutes. Automatically logged out.");
      }
    };

    checkSession();
    const interval = setInterval(checkSession, 1000);
    return () => clearInterval(interval);
  }, [isAuthenticated, handleLogout]);

  // Fetch files list from backend
  const fetchFiles = useCallback(async () => {
    try {
      setLoading(true);
      const token = typeof window !== "undefined" ? localStorage.getItem("drive_token") || "" : "";
      const res = await fetch("/api/files", {
        headers: token ? { "x-drive-token": token } : {},
      });
      const data = await res.json();

      if (res.status === 401 || data.requiresAuth) {
        handleLogout("Session expired after 10 minutes. Please log in again.");
        return;
      }

      if (data.success) {
        setFiles(data.files || []);
        if (data.stats) {
          setStats(data.stats);
        }
      } else {
        showToast("Failed to load files: " + (data.error || ""));
      }
    } catch {
      showToast("Could not connect to server");
    } finally {
      setLoading(false);
    }
  }, [showToast, handleLogout]);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (isAuthenticated) {
      fetchFiles();
      const saved = localStorage.getItem("seyam_drive_starred");
      if (saved) {
        try {
          setStarredKeys(JSON.parse(saved));
        } catch {
          // ignore
        }
      }
    }
  }, [isAuthenticated, fetchFiles]);

  // Star / Favorite toggle
  const handleToggleStar = (key: string) => {
    setStarredKeys((prev) => {
      const updated = prev.includes(key)
        ? prev.filter((k) => k !== key)
        : [...prev, key];
      localStorage.setItem("seyam_drive_starred", JSON.stringify(updated));
      return updated;
    });
  };

  // Open Custom Delete Confirmation Modal
  const handleDelete = (key: string) => {
    const isFolder = key.endsWith("/");
    const target = files.find((f) => f.key === key);
    const displayName = target?.name || (isFolder
      ? key.replace(/\/+$/, "").split("/").pop() || "Folder"
      : key.split("/").pop() || key);

    setDeleteModalState({
      isOpen: true,
      key,
      itemName: displayName,
      isFolder,
      itemCount: target?.itemCount,
      itemSizeFormatted: target?.sizeFormatted,
    });
  };

  // Perform actual delete request from custom modal
  const handleConfirmDelete = async () => {
    const { key, isFolder, itemName } = deleteModalState;
    if (!key) return;

    try {
      const token = typeof window !== "undefined" ? localStorage.getItem("drive_token") || "" : "";
      const endpoint = isFolder
        ? `/api/folders?key=${encodeURIComponent(key)}`
        : `/api/files?key=${encodeURIComponent(key)}`;
      const res = await fetch(endpoint, {
        method: "DELETE",
        headers: token ? { "x-drive-token": token } : {},
      });
      const data = await res.json();
      if (res.status === 401 || data.requiresAuth) {
        handleLogout("Session expired after 10 minutes. Please log in again.");
        return;
      }
      if (data.success) {
        showToast(`${isFolder ? "Folder" : "File"} "${itemName}" deleted successfully`);
        await fetchFiles();
      } else {
        showToast("Failed to delete: " + (data.error || "Unknown error"));
      }
    } catch {
      showToast("Error during delete request");
    }
  };

  // Create new folder handler
  const handleCreateFolder = async (folderName: string) => {
    const token = typeof window !== "undefined" ? localStorage.getItem("drive_token") || "" : "";
    const res = await fetch("/api/folders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "x-drive-token": token } : {}),
      },
      body: JSON.stringify({
        name: folderName,
        parentPrefix: currentFolder,
      }),
    });

    const data = await res.json();
    if (res.status === 401 || data.requiresAuth) {
      handleLogout("Session expired after 10 minutes. Please log in again.");
      return;
    }
    if (!res.ok || !data.success) {
      throw new Error(data.error || "Failed to create folder");
    }

    showToast(`Folder "${folderName}" created!`);
    await fetchFiles();
  };

  // Open folder handler
  const handleOpenFolder = (folderKey: string) => {
    setCurrentFolder(folderKey);
    if (currentCategory !== "all") {
      setCurrentCategory("all");
    }
  };

  // Navigate back up one folder level
  const handleGoBackFolder = () => {
    if (!currentFolder) return;
    const trimmed = currentFolder.replace(/\/+$/, "");
    const parts = trimmed.split("/");
    if (parts.length <= 1) {
      setCurrentFolder("");
    } else {
      parts.pop();
      setCurrentFolder(parts.join("/") + "/");
    }
  };

  // Copy share / download link
  const handleCopyLink = (file: CloudFile) => {
    const url = file.downloadUrl || `${window.location.origin}/#${file.key}`;
    navigator.clipboard.writeText(url);
    showToast(`${file.isFolder ? "Folder path" : "File link"} copied to clipboard!`);
  };

  // File upload logic with XMLHttpRequest to report real upload progress
  const uploadSingleFile = async (file: File) => {
    const uploadId = `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const newItem: UploadProgressItem = {
      id: uploadId,
      name: file.name,
      size: file.size,
      sizeFormatted: formatBytes(file.size),
      progress: 0,
      status: "uploading",
    };

    setUploadQueue((prev) => [newItem, ...prev]);

    try {
      const token = typeof window !== "undefined" ? localStorage.getItem("drive_token") || "" : "";
      const presignRes = await fetch("/api/files/upload-url", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "x-drive-token": token } : {}),
        },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type || "application/octet-stream",
          size: file.size,
          folderPrefix: currentFolder,
        }),
      });

      const presignData = await presignRes.json();
      if (presignRes.status === 401 || presignData.requiresAuth) {
        handleLogout("Session expired after 10 minutes. Please log in again.");
        return;
      }
      if (!presignRes.ok || !presignData.success) {
        throw new Error(presignData.error || "Failed to generate upload URL");
      }

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", presignData.uploadUrl, true);
        xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");

        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) {
            const percent = Math.round((e.loaded / e.total) * 100);
            setUploadQueue((prev) =>
              prev.map((item) =>
                item.id === uploadId ? { ...item, progress: percent } : item
              )
            );
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            setUploadQueue((prev) =>
              prev.map((item) =>
                item.id === uploadId
                  ? { ...item, progress: 100, status: "completed" }
                  : item
              )
            );
            resolve();
          } else {
            reject(new Error(`Storage upload failed (HTTP ${xhr.status})`));
          }
        };

        xhr.onerror = () => {
          reject(new Error("Network error"));
        };

        xhr.send(file);
      });

      fetchFiles();
      showToast(`"${file.name}" uploaded successfully!`);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Upload failed";
      setUploadQueue((prev) =>
        prev.map((item) =>
          item.id === uploadId
            ? { ...item, status: "error", error: message }
            : item
        )
      );
      showToast(`Upload error: ${file.name}`);
    }
  };

  const handleFilesSelected = (selectedFiles: FileList | File[]) => {
    const fileArray = Array.from(selectedFiles);
    if (fileArray.length === 0) return;

    fileArray.forEach((file) => {
      uploadSingleFile(file);
    });
  };

  // Global Drag and Drop handlers
  useEffect(() => {
    let dragCounter = 0;

    const handleDragEnter = (e: DragEvent) => {
      e.preventDefault();
      dragCounter++;
      if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
        setIsDragging(true);
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter === 0) {
        setIsDragging(false);
      }
    };

    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
    };

    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      dragCounter = 0;
      setIsDragging(false);
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        handleFilesSelected(e.dataTransfer.files);
      }
    };

    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("drop", handleDrop);

    return () => {
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("drop", handleDrop);
    };
  }, []);

  // Category counts
  const fileCounts = useMemo(() => {
    const counts: Record<string, number> = { all: files.length };
    let starredCount = 0;

    files.forEach((file) => {
      counts[file.category] = (counts[file.category] || 0) + 1;
      if (starredKeys.includes(file.key)) starredCount++;
    });

    counts["starred"] = starredCount;
    return counts;
  }, [files, starredKeys]);

  // Filtered & Sorted files with Folder Hierarchy Support
  const displayFiles = useMemo(() => {
    return files
      .map((f) => ({
        ...f,
        isStarred: starredKeys.includes(f.key),
      }))
      .filter((file) => {
        // 1. Search filter (searches across all folders)
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          return file.name.toLowerCase().includes(q) || file.key.toLowerCase().includes(q);
        }

        // 2. Specific Category filter (Photos, Documents, Starred, etc.)
        if (currentCategory !== "all") {
          if (currentCategory === "starred") return file.isStarred;
          if (currentCategory === "media") return file.category === "video" || file.category === "audio";
          return file.category === currentCategory;
        }

        // 3. "All Files" folder hierarchy navigation (like Google Drive)
        if (!currentFolder) {
          // Root level: only files without "/" or folders with only 1 level
          if (file.isFolder) {
            const trimmed = file.key.replace(/\/+$/, "");
            return !trimmed.includes("/");
          }
          return !file.key.includes("/");
        } else {
          // Inside currentFolder:
          if (!file.key.startsWith(currentFolder)) return false;
          if (file.key === currentFolder) return false;

          const relativeKey = file.key.slice(currentFolder.length);
          if (file.isFolder) {
            const trimmed = relativeKey.replace(/\/+$/, "");
            return !trimmed.includes("/");
          }
          return !relativeKey.includes("/");
        }
      })
      .sort((a, b) => {
        // Folders always pinned to top like Google Drive / File Explorer
        if (a.isFolder && !b.isFolder) return -1;
        if (!a.isFolder && b.isFolder) return 1;

        let compare = 0;
        if (sortBy === "name") {
          compare = a.name.localeCompare(b.name);
        } else if (sortBy === "size") {
          compare = a.size - b.size;
        } else {
          compare = new Date(a.lastModified).getTime() - new Date(b.lastModified).getTime();
        }
        return sortOrder === "asc" ? compare : -compare;
      });
  }, [files, searchQuery, currentCategory, currentFolder, sortBy, sortOrder, starredKeys]);

  // If checking authentication
  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-black flex flex-col items-center justify-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-500 flex items-center justify-center animate-pulse">
          <RefreshCw className="w-5 h-5 animate-spin" />
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Verifying security...</p>
      </div>
    );
  }

  // If password lock is active and user is not authenticated
  if (!isAuthenticated) {
    return <LoginScreen onLoginSuccess={() => setIsAuthenticated(true)} />;
  }

  return (
    <div className="relative min-h-screen bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 flex flex-col font-sans selection:bg-red-600 selection:text-white overflow-x-hidden transition-colors duration-200">
      {/* Live Interactive Animated Canvas Background (Lasers, Grid, Comets & Proximity Ripple) */}
      <AnimatedBackground />

      {/* Toast Notification Banner */}
      {toastMessage && (
        <div className="fixed top-20 right-4 sm:right-6 z-50 flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-white/95 dark:bg-black/95 backdrop-blur-2xl border border-red-500/30 text-slate-900 dark:text-slate-100 shadow-2xl text-xs animate-in slide-in-from-top-4 duration-200">
          <Sparkles className="w-4 h-4 text-red-500 shrink-0" />
          <span className="font-medium">{toastMessage}</span>
        </div>
      )}

      {/* Top Navbar */}
      <Navbar
        stats={stats}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        onToggleSidebar={handleToggleSidebar}
        onToggleMobileSidebar={handleToggleSidebar}
        isSidebarOpen={isMobile ? mobileSidebarOpen : desktopSidebarOpen}
        sessionRemainingSeconds={sessionRemainingSeconds}
        onLogout={handleLogout}
        isDark={isDark}
        onToggleTheme={toggleTheme}
      />

      <div className="flex-1 flex overflow-hidden relative z-10">
        {/* Sidebar (Desktop + Mobile Drawer) with Animated Transitions */}
        <Sidebar
          currentCategory={currentCategory}
          onSelectCategory={(cat) => {
            setCurrentCategory(cat);
            if (cat !== "all") {
              setCurrentFolder("");
            }
          }}
          onFilesSelected={handleFilesSelected}
          onNewFolderClick={() => setNewFolderModalOpen(true)}
          stats={stats}
          fileCounts={fileCounts}
          isMobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          isDesktopOpen={desktopSidebarOpen}
          onToggleDesktop={() => setDesktopSidebarOpen((prev) => !prev)}
        />

        {/* Floating Expand Sidebar Button when desktop sidebar is collapsed */}
        {!desktopSidebarOpen && (
          <button
            onClick={() => setDesktopSidebarOpen(true)}
            className="hidden md:flex fixed left-0 top-24 z-30 items-center justify-center w-6 h-12 bg-white/95 dark:bg-black/95 hover:bg-white dark:hover:bg-black text-slate-400 hover:text-red-500 border border-l-0 border-black/[0.08] dark:border-white/[0.12] rounded-r-xl shadow-lg hover:w-8 transition-all duration-200 cursor-pointer group"
            title="Expand sidebar (Ctrl+B)"
          >
            <ChevronRight className="w-4 h-4 group-hover:scale-125 transition-transform" />
          </button>
        )}

        {/* Main Content Area */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 space-y-6 transition-all duration-300">
          {/* Cloudflare R2 Connection Notice Banner if credentials not configured */}
          {stats && !stats.isR2Configured && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-400 text-xs shadow-sm animate-in fade-in duration-300">
              <div className="flex items-start sm:items-center gap-3">
                <AlertTriangle className="w-5 h-5 shrink-0 text-amber-500 mt-0.5 sm:mt-0 animate-pulse" />
                <div>
                  <p className="font-bold text-slate-800 dark:text-slate-100">
                    Cloudflare R2 Bucket Not Connected (Running in Local Demo Mode)
                  </p>
                  <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                    Your bucket <span className="font-mono font-bold text-amber-600 dark:text-amber-400">{stats.bucketName || "seyam"}</span> contains your folder, but the app needs <span className="font-mono font-bold">R2_ACCESS_KEY_ID</span> and <span className="font-mono font-bold">R2_SECRET_ACCESS_KEY</span> in <span className="font-mono">.env.local</span> to load live folders and files.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Top Filter & Toolbar Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-black/[0.06] dark:border-white/[0.06]">
            <div>
              {/* Breadcrumb Navigation for Folders */}
              {currentCategory === "all" ? (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {currentFolder && (
                    <button
                      onClick={handleGoBackFolder}
                      className="p-1.5 rounded-xl text-slate-500 dark:text-slate-400 hover:text-red-500 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors mr-1 cursor-pointer"
                      title="Go back up one level"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    onClick={() => setCurrentFolder("")}
                    className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-xl transition-all cursor-pointer ${
                      !currentFolder
                        ? "text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20"
                        : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                    }`}
                  >
                    <Home className="w-3.5 h-3.5" />
                    <span>Drive</span>
                  </button>

                  {breadcrumbs.map((crumb, idx) => {
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <React.Fragment key={crumb.path}>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-600 shrink-0" />
                        <button
                          onClick={() => setCurrentFolder(crumb.path)}
                          className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-xl transition-all cursor-pointer ${
                            isLast
                              ? "text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20"
                              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                          }`}
                        >
                          <Folder className="w-3.5 h-3.5 text-red-500/80 fill-red-500/20" />
                          <span>{crumb.name}</span>
                        </button>
                      </React.Fragment>
                    );
                  })}

                  <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 font-semibold border border-red-500/20 ml-1">
                    {displayFiles.length}
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-2.5">
                  <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                    {currentCategory === "image"
                      ? "Photos & Images"
                      : currentCategory === "document"
                      ? "Documents & PDFs"
                      : currentCategory === "media"
                      ? "Videos & Audio"
                      : currentCategory === "archive"
                      ? "Zip Archives"
                      : currentCategory === "code"
                      ? "Source Code & Config"
                      : "Starred Files"}
                  </h2>
                  <span className="text-xs font-mono px-2.5 py-0.5 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 font-semibold border border-red-500/20">
                    {displayFiles.length}
                  </span>
                </div>
              )}
            </div>

            {/* View Mode & Sort Controls */}
            <div className="flex items-center justify-between sm:justify-end gap-2">
              {/* New Folder Button */}
              <button
                onClick={() => setNewFolderModalOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 sm:py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-red-600 dark:hover:text-red-400 bg-white dark:bg-black border border-black/[0.06] dark:border-white/[0.12] hover:border-red-500/30 transition-all shadow-sm cursor-pointer"
                title="Create new folder"
              >
                <FolderPlus className="w-4 h-4 text-red-500 shrink-0" />
                <span className="hidden sm:inline">New Folder</span>
              </button>

              <button
                onClick={fetchFiles}
                className="p-2 sm:p-2.5 rounded-xl text-slate-500 dark:text-slate-400 hover:text-red-500 dark:hover:text-red-400 bg-white dark:bg-black border border-black/[0.06] dark:border-white/[0.12] hover:border-red-500/30 transition-colors shadow-sm"
                title="Refresh files"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-red-500" : ""}`} />
              </button>

              {/* Custom Sort Dropdown */}
              <div className="relative" ref={sortDropdownRef}>
                <div className="flex items-center rounded-xl bg-white dark:bg-black border border-black/[0.08] dark:border-white/[0.12] text-xs shadow-sm hover:border-red-500/30 transition-all">
                  <button
                    type="button"
                    onClick={() => setSortDropdownOpen(!sortDropdownOpen)}
                    className="flex items-center gap-1.5 px-3 py-1.5 sm:py-2 text-slate-700 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                    title="Sort files"
                  >
                    <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {sortBy === "date" ? "Date" : sortBy === "name" ? "Name" : "Size"}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${
                        sortDropdownOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  <div className="h-4 w-px bg-black/[0.08] dark:bg-white/[0.08]" />

                  <button
                    type="button"
                    onClick={() => setSortOrder(sortOrder === "asc" ? "desc" : "asc")}
                    className="px-2.5 py-1.5 sm:py-2 text-[11px] font-mono font-bold text-red-600 dark:text-red-400 hover:bg-red-500/10 rounded-r-xl transition-colors cursor-pointer"
                    title={sortOrder === "asc" ? "Sort ascending" : "Sort descending"}
                  >
                    {sortOrder === "asc" ? "↑" : "↓"}
                  </button>
                </div>

                {/* Floating Dropdown Menu Popover */}
                {sortDropdownOpen && (
                  <div className="absolute right-0 mt-1.5 w-36 rounded-xl bg-white dark:bg-black border border-black/[0.08] dark:border-white/[0.15] shadow-xl dark:shadow-2xl z-50 py-1 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
                    {[
                      { value: "date", label: "Date" },
                      { value: "name", label: "Name" },
                      { value: "size", label: "Size" },
                    ].map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setSortBy(opt.value as "date" | "name" | "size");
                          setSortDropdownOpen(false);
                        }}
                        className={`w-full flex items-center justify-between px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                          sortBy === opt.value
                            ? "bg-red-50 dark:bg-red-500/20 text-red-600 dark:text-red-400 font-semibold"
                            : "text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.06]"
                        }`}
                      >
                        <span>{opt.label}</span>
                        {sortBy === opt.value && (
                          <Check className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* View switch (Grid vs List) */}
              <div className="flex items-center p-1 rounded-xl bg-white dark:bg-black border border-black/[0.06] dark:border-white/[0.12] shadow-sm">
                <button
                  onClick={() => setViewMode("grid")}
                  className={`p-1.5 sm:p-2 rounded-lg transition-all ${
                    viewMode === "grid"
                      ? "bg-gradient-to-r from-red-600 to-rose-600 text-white shadow-md shadow-red-600/30"
                      : "text-slate-400 hover:text-slate-700 dark:hover:text-white"
                  }`}
                  title="Grid view"
                >
                  <LayoutGrid className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setViewMode("list")}
                  className={`p-1.5 sm:p-2 rounded-lg transition-all ${
                    viewMode === "list"
                      ? "bg-gradient-to-r from-red-600 to-rose-600 text-white shadow-md shadow-red-600/30"
                      : "text-slate-400 hover:text-slate-700 dark:hover:text-white"
                  }`}
                  title="List view"
                >
                  <List className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          {/* Main Files Display */}
          {loading && files.length === 0 ? (
            <div className="py-24 flex flex-col items-center justify-center text-center gap-3">
              <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-500 animate-pulse">
                <RefreshCw className="w-8 h-8 animate-spin" />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Loading files...</p>
            </div>
          ) : displayFiles.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center text-center gap-4 rounded-3xl border border-dashed border-black/[0.08] dark:border-white/[0.08] bg-white/40 dark:bg-black/40 p-8 backdrop-blur-sm animate-in fade-in duration-300">
              <div className="p-5 rounded-3xl bg-red-500/10 dark:bg-black/90 border border-red-500/25 text-red-500 ring-4 ring-red-500/5 shadow-lg shadow-red-500/10 animate-float-slow">
                <FolderOpen className="w-12 h-12 text-red-500" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-slate-800 dark:text-slate-200">
                  No Files Found
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm">
                  {searchQuery
                    ? `No files found matching "${searchQuery}".`
                    : "Your drive is empty. Drag and drop files anywhere or click upload to get started."}
                </p>
              </div>
            </div>
          ) : viewMode === "grid" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3.5 sm:gap-4">
              {displayFiles.map((file) => (
                <FileCard
                  key={file.key}
                  file={file}
                  onPreview={setPreviewFile}
                  onOpenFolder={handleOpenFolder}
                  onDelete={handleDelete}
                  onToggleStar={handleToggleStar}
                  onCopyLink={handleCopyLink}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-black/[0.08] dark:border-white/[0.1] bg-white dark:bg-black/90 overflow-hidden shadow-lg backdrop-blur-xl">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-black/[0.06] dark:border-white/[0.08] bg-slate-100/80 dark:bg-black text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                      <th className="py-3 px-3 sm:px-4">File Name</th>
                      <th className="py-3 px-4 hidden sm:table-cell">Category</th>
                      <th className="py-3 px-3 sm:px-4">Size</th>
                      <th className="py-3 px-4 hidden md:table-cell">Date Modified</th>
                      <th className="py-3 px-3 sm:px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayFiles.map((file) => (
                      <FileTableRow
                        key={file.key}
                        file={file}
                        onPreview={setPreviewFile}
                        onOpenFolder={handleOpenFolder}
                        onDelete={handleDelete}
                        onToggleStar={handleToggleStar}
                        onCopyLink={handleCopyLink}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Floating Action Buttons (FAB) */}
      <div className="fixed bottom-6 right-6 md:hidden z-30 flex flex-col items-center gap-3">
        <button
          onClick={() => setNewFolderModalOpen(true)}
          className="w-11 h-11 rounded-2xl bg-white dark:bg-black text-slate-700 dark:text-slate-200 border border-black/[0.1] dark:border-white/[0.15] shadow-lg flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer"
          title="Create new folder"
        >
          <FolderPlus className="w-5 h-5 text-red-500" />
        </button>
        <input
          type="file"
          multiple
          ref={mobileFileInputRef}
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              handleFilesSelected(e.target.files);
              e.target.value = "";
            }
          }}
          className="hidden"
        />
        <button
          onClick={() => mobileFileInputRef.current?.click()}
          className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-red-600 via-rose-600 to-red-700 text-white shadow-xl shadow-red-600/40 flex items-center justify-center hover:scale-110 active:scale-90 transition-all duration-300 ring-2 ring-white/20 animate-glow-halo cursor-pointer"
          title="Upload files"
        >
          <Plus className="w-6 h-6 stroke-[2.5] transition-transform duration-300 hover:rotate-90" />
        </button>
      </div>

      {/* Drag & Drop Full-screen Overlay */}
      <DragDropOverlay isDragging={isDragging} />

      {/* Upload Progress Drawer */}
      <UploadDrawer
        queue={uploadQueue}
        onClear={() => setUploadQueue([])}
      />

      {/* Create Folder Modal */}
      <CreateFolderModal
        isOpen={newFolderModalOpen}
        onClose={() => setNewFolderModalOpen(false)}
        onCreateFolder={handleCreateFolder}
        currentFolderPath={currentFolder}
      />

      {/* Custom Delete Confirmation Modal */}
      <DeleteConfirmModal
        isOpen={deleteModalState.isOpen}
        onClose={() => setDeleteModalState((prev) => ({ ...prev, isOpen: false }))}
        onConfirm={handleConfirmDelete}
        itemName={deleteModalState.itemName}
        isFolder={deleteModalState.isFolder}
        itemCount={deleteModalState.itemCount}
        itemSizeFormatted={deleteModalState.itemSizeFormatted}
      />

      {/* File Preview Modal */}
      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
        onCopyLink={handleCopyLink}
      />

      {/* Theme transition fallback ripple identical to redesign-two-eta.vercel.app */}
      {isThemeTransitioning && fallbackTheme && fallbackRipple && (
        <div aria-hidden="true" className="fixed inset-0 pointer-events-none z-[999999] overflow-hidden">
          <div
            style={{
              left: `${fallbackRipple.x}px`,
              top: `${fallbackRipple.y}px`,
              width: `${2 * fallbackRipple.radius}px`,
              height: `${2 * fallbackRipple.radius}px`,
            }}
            className={`theme-fallback-ripple absolute -translate-x-1/2 -translate-y-1/2 rounded-full ${
              fallbackTheme === "dark" ? "bg-black" : "bg-[#f8fafc]"
            }`}
          />
        </div>
      )}
    </div>
  );
}
