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
  Cpu,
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
import { CloudFile, StorageStats, UploadProgressItem } from "@/lib/types";
import { formatBytes } from "@/lib/utils";

interface BreadcrumbItem {
  id: string | null;
  name: string;
}

export default function DrivePage() {
  const [isDark, setIsDark] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [userProfile, setUserProfile] = useState<any>(null);
  const [sessionRemainingSeconds, setSessionRemainingSeconds] = useState<number | null>(null);

  // Drive state
  const [files, setFiles] = useState<CloudFile[]>([]);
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
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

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
          isR2Configured: true,
          bucketName: `${data.buckets.length} Active Buckets`,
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
      if (searchQuery) params.set("q", searchQuery);

      const res = await fetch(`/api/nodes?${params.toString()}`);
      const data = await res.json();
      if (data.ok) {
        const mapped: CloudFile[] = data.nodes.map((n: any) => ({
          id: n.id,
          key: n.id,
          name: n.name,
          size: n.size,
          sizeFormatted: n.sizeFormatted,
          lastModified: n.updatedAt,
          contentType: n.mime,
          category: n.category,
          isFolder: n.type === "folder",
          isStarred: n.isStarred,
          status: n.status,
          health: n.health,
          protection: n.protection,
          parentId: n.parentId,
        }));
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
  const uploadFile = async (file: File) => {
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
          parentId: currentFolderId,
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

      // Worker pool of 3 concurrent chunks
      const pool = [];
      for (const idx of chunkIndexes) {
        const task = uploadSingleChunk(idx);
        pool.push(task);
        if (pool.length >= 3) {
          await Promise.race(pool);
        }
      }
      await Promise.all(chunkIndexes.map((idx) => uploadSingleChunk(idx)));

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

      loadFiles();
      loadStats();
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

  const handleFilesSelected = (selectedFiles: FileList | File[]) => {
    Array.from(selectedFiles).forEach((f) => uploadFile(f));
  };

  // Folder navigation
  const handleOpenFolder = (folderId: string) => {
    const folder = files.find((f) => f.id === folderId);
    if (folder) {
      setCurrentFolderId(folder.id!);
      setBreadcrumbs((prev) => [...prev, { id: folder.id!, name: folder.name }]);
    }
  };

  const handleBreadcrumbClick = (targetId: string | null, index: number) => {
    setCurrentFolderId(targetId);
    setBreadcrumbs((prev) => prev.slice(0, index + 1));
  };

  // Create folder
  const handleCreateFolder = async (folderName: string) => {
    try {
      const res = await fetch("/api/nodes/folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: folderName, parentId: currentFolderId }),
      });
      const data = await res.json();
      if (data.ok) {
        setIsCreateFolderOpen(false);
        loadFiles();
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

  // Filtered files
  const filteredFiles = useMemo(() => {
    if (currentCategory === "sector-map") return [];
    if (currentCategory === "all" || currentCategory === "starred" || currentCategory === "trash" || currentCategory === "recent") {
      return files;
    }
    return files.filter((f) => f.category === currentCategory || (f.isFolder && !currentFolderId));
  }, [files, currentCategory, currentFolderId]);

  const fileCounts = useMemo(() => {
    const counts: Record<string, number> = { all: files.length };
    files.forEach((f) => {
      counts[f.category] = (counts[f.category] || 0) + 1;
      if (f.isStarred) counts["starred"] = (counts["starred"] || 0) + 1;
    });
    return counts;
  }, [files]);

  if (isAuthenticated === null) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center font-sans">
        <div className="w-10 h-10 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (isAuthenticated === false) {
    return <LoginScreen onLoginSuccess={checkAuth} />;
  }

  return (
    <div className="relative min-h-screen bg-black text-white font-sans overflow-x-hidden select-none">
      <AnimatedBackground />

      {/* Navbar */}
      <Navbar
        stats={stats}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
        onToggleMobileSidebar={() => setIsMobileSidebarOpen(true)}
        sessionRemainingSeconds={sessionRemainingSeconds}
        onLogout={handleLogout}
        isDark={isDark}
        onToggleTheme={() => setIsDark(!isDark)}
      />

      <div className="flex h-[calc(100vh-4rem)] overflow-hidden">
        {/* Sidebar */}
        <Sidebar
          currentCategory={currentCategory}
          onSelectCategory={(cat) => setCurrentCategory(cat)}
          onFilesSelected={handleFilesSelected}
          onNewFolderClick={() => setIsCreateFolderOpen(true)}
          stats={stats}
          fileCounts={fileCounts}
          isMobileOpen={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          isDesktopOpen={isSidebarOpen}
        />

        {/* Main Content Area */}
        <main
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 space-y-6"
        >
          {currentCategory === "sector-map" ? (
            <SectorMap />
          ) : (
            <>
              {/* Header: Breadcrumbs & Controls */}
              <div className="flex flex-wrap items-center justify-between gap-4">
                {/* Breadcrumbs */}
                <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                  {breadcrumbs.map((b, idx) => (
                    <React.Fragment key={idx}>
                      {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-zinc-600" />}
                      <button
                        onClick={() => handleBreadcrumbClick(b.id, idx)}
                        className={`hover:text-white transition-colors ${
                          idx === breadcrumbs.length - 1 ? "text-white font-semibold" : ""
                        }`}
                      >
                        {b.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>

                {/* View toggles & New folder */}
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setIsCreateFolderOpen(true)}
                    className="px-3.5 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-white/10 rounded-xl text-xs font-medium text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-red-500" />
                    New Folder
                  </button>

                  <div className="flex items-center bg-zinc-900 p-0.5 rounded-xl border border-white/10">
                    <button
                      onClick={() => setViewMode("grid")}
                      className={`p-1.5 rounded-lg ${
                        viewMode === "grid" ? "bg-white/10 text-white" : "text-zinc-500 hover:text-white"
                      }`}
                      title="Grid View"
                    >
                      <LayoutGrid className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => setViewMode("list")}
                      className={`p-1.5 rounded-lg ${
                        viewMode === "list" ? "bg-white/10 text-white" : "text-zinc-500 hover:text-white"
                      }`}
                      title="List View"
                    >
                      <List className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Error banner */}
              {error && (
                <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs flex items-center gap-3">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* Files Grid or List */}
              {isLoading ? (
                <div className="py-24 flex flex-col items-center justify-center gap-4 text-zinc-500">
                  <RefreshCw className="w-6 h-6 animate-spin text-red-500" />
                  <p className="text-xs">Fetching items...</p>
                </div>
              ) : filteredFiles.length === 0 ? (
                <div className="py-24 flex flex-col items-center justify-center text-center gap-4 text-zinc-500 border border-dashed border-white/10 rounded-3xl">
                  <FolderOpen className="w-12 h-12 text-zinc-600" />
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-300">No items found</h3>
                    <p className="text-xs mt-1">Upload files or drag and drop items here to get started</p>
                  </div>
                </div>
              ) : viewMode === "grid" ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                  {filteredFiles.map((file) => (
                    <FileCard
                      key={file.id}
                      file={file}
                      onPreview={(f) => setPreviewFile(f)}
                      onOpenFolder={(k) => handleOpenFolder(k)}
                      onDelete={(k) => {
                        setDeleteTargetKey(k);
                        setIsDeleteModalOpen(true);
                      }}
                      onToggleStar={(k) => handleToggleStar(k)}
                      onCopyLink={(f) => setShareNode({ id: f.id!, name: f.name })}
                    />
                  ))}
                </div>
              ) : (
                <div className="rounded-2xl border border-white/10 bg-zinc-950/60 overflow-hidden divide-y divide-white/5">
                  {filteredFiles.map((file) => (
                    <FileTableRow
                      key={file.id}
                      file={file}
                      onPreview={(f) => setPreviewFile(f)}
                      onOpenFolder={(k) => handleOpenFolder(k)}
                      onDelete={(k) => {
                        setDeleteTargetKey(k);
                        setIsDeleteModalOpen(true);
                      }}
                      onToggleStar={(k) => handleToggleStar(k)}
                      onCopyLink={(f) => setShareNode({ id: f.id!, name: f.name })}
                    />
                  ))}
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
            handleFilesSelected(droppedFiles);
          }}
          onDragLeave={() => setIsDragging(false)}
        />
      )}

      {/* Upload Drawer */}
      <UploadDrawer queue={uploadQueue} onClear={() => setUploadQueue([])} />

      {/* Preview Modal */}
      <FilePreviewModal
        file={
          previewFile
            ? {
                id: previewFile.id!,
                name: previewFile.name,
                sizeFormatted: previewFile.sizeFormatted,
                category: previewFile.category as any,
                mime: previewFile.contentType,
                updatedAt: previewFile.lastModified,
              }
            : null
        }
        itemsList={files.map((f) => ({
          id: f.id!,
          name: f.name,
          sizeFormatted: f.sizeFormatted,
          category: f.category as any,
          mime: f.contentType,
          updatedAt: f.lastModified,
        }))}
        watermarkEmail={userProfile?.email}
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
    </div>
  );
}
