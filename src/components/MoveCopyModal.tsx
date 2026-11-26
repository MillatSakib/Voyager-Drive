"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  X,
  Folder,
  FolderPlus,
  ChevronRight,
  Loader2,
  FolderInput,
  Files,
  Home,
  Check,
} from "lucide-react";
import { CloudFile } from "@/lib/types";
import { CachedDriveNode, normalizeApiNode } from "@/lib/driveCache";

interface FolderItem {
  id: string;
  name: string;
  parentId: string | null;
  ancestors: string[];
}

interface MoveCopyModalProps {
  isOpen: boolean;
  mode: "move" | "copy";
  file: CloudFile | null;
  cachedNodes?: CachedDriveNode[];
  onFolderCreated?: (folder: CachedDriveNode) => void;
  onClose: () => void;
  onSuccess: (result?: { mode: "move" | "copy"; node?: any; copiedNodes?: any[] }) => void;
}

export const MoveCopyModal: React.FC<MoveCopyModalProps> = ({
  isOpen,
  mode,
  file,
  cachedNodes,
  onFolderCreated,
  onClose,
  onSuccess,
}) => {
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<{ id: string | null; name: string }[]>([
    { id: null, name: "Home" },
  ]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New folder inline creation state
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [createLoading, setCreateLoading] = useState(false);

  const folderFetchAbortRef = useRef<AbortController | null>(null);

  // Fetch folders in current directory (preferring in-memory JSON cache when available)
  const fetchFolders = async (folderId: string | null) => {
    if (cachedNodes) {
      const folderList: FolderItem[] = cachedNodes
        .filter(
          (n) =>
            n.type === "folder" &&
            n.status === "ready" &&
            (n.parentId || null) === (folderId || null)
        )
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
        .map((n) => ({
          id: n.id,
          name: n.name,
          parentId: n.parentId,
          ancestors: n.ancestors || [],
        }));
      setFolders(folderList);
      setLoading(false);
      setError(null);
      return;
    }

    folderFetchAbortRef.current?.abort();
    const controller = new AbortController();
    folderFetchAbortRef.current = controller;

    try {
      setLoading(true);
      setError(null);
      const url = folderId
        ? `/api/nodes?parentId=${folderId}`
        : `/api/nodes?parentId=root`;
      const res = await fetch(url, { signal: controller.signal });
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (data.ok && Array.isArray(data.nodes)) {
        const folderList: FolderItem[] = data.nodes
          .filter((n: any) => n.type === "folder")
          .map((n: any) => ({
            id: n.id,
            name: n.name,
            parentId: n.parentId,
            ancestors: n.ancestors || [],
          }));
        setFolders(folderList);
      } else {
        setFolders([]);
      }
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        setError("Failed to load folders");
      }
    } finally {
      if (folderFetchAbortRef.current === controller) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (isOpen) {
      setCurrentFolderId(null);
      setBreadcrumbs([{ id: null, name: "Home" }]);
      setCreatingFolder(false);
      setNewFolderName("");
      setError(null);
      fetchFolders(null);
    }
    return () => {
      folderFetchAbortRef.current?.abort();
    };
  }, [isOpen, file?.id]);

  if (!isOpen || !file) return null;

  const handleNavigateDown = (folder: FolderItem) => {
    // If moving a folder, forbid entering itself
    if (file.isFolder && folder.id === file.id) return;
    setCurrentFolderId(folder.id);
    setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
    setCreatingFolder(false);
    fetchFolders(folder.id);
  };

  const handleNavigateBreadcrumb = (index: number) => {
    const target = breadcrumbs[index];
    if (target) {
      setCurrentFolderId(target.id);
      setBreadcrumbs((prev) => prev.slice(0, index + 1));
      setCreatingFolder(false);
      fetchFolders(target.id);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;

    try {
      setCreateLoading(true);
      const res = await fetch("/api/nodes/folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmed,
          parentId: currentFolderId,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setNewFolderName("");
        setCreatingFolder(false);
        if (data.folder) {
          const created = normalizeApiNode(data.folder);
          onFolderCreated?.(created);
          setFolders((prev) =>
            [...prev, { id: created.id, name: created.name, parentId: created.parentId, ancestors: created.ancestors }].sort(
              (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())
            )
          );
        } else {
          fetchFolders(currentFolderId);
        }
      } else {
        setError(data.error || "Failed to create folder");
      }
    } catch {
      setError("Network error while creating folder");
    } finally {
      setCreateLoading(false);
    }
  };

  const handleConfirmAction = async () => {
    // Prevent moving a folder into its current location
    if (mode === "move" && (file.parentId || null) === currentFolderId) {
      setError("Item is already in this folder");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);

      if (mode === "move") {
        const res = await fetch(`/api/nodes/${file.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ parentId: currentFolderId }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          setError(data.error || "Failed to move item");
          return;
        }
        onSuccess({ mode: "move", node: data.node });
      } else {
        const res = await fetch(`/api/nodes/${file.id}/copy`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetParentId: currentFolderId }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          setError(data.error || "Failed to copy item");
          return;
        }
        onSuccess({ mode: "copy", node: data.node, copiedNodes: data.copiedNodes });
      }

      onClose();
    } catch {
      setError(`Network error while ${mode === "move" ? "moving" : "copying"} item`);
    } finally {
      setSubmitting(false);
    }
  };

  const currentDestinationName = breadcrumbs[breadcrumbs.length - 1]?.name || "Home";

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="w-full max-w-lg bg-white dark:bg-[#18191c] rounded-2xl border border-slate-200 dark:border-white/10 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-white/5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div
              className={`p-2 rounded-xl ${
                mode === "move"
                  ? "bg-amber-500/10 text-amber-500"
                  : "bg-indigo-500/10 text-indigo-500"
              }`}
            >
              {mode === "move" ? (
                <FolderInput className="w-5 h-5" />
              ) : (
                <Files className="w-5 h-5" />
              )}
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-800 dark:text-white capitalize">
                {mode === "move" ? "Move Item" : "Copy Item"}
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400 truncate max-w-xs" title={file.name}>
                Select destination for &ldquo;{file.name}&rdquo;
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={submitting}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Breadcrumb Path Bar */}
        <div className="px-5 py-2.5 bg-slate-50 dark:bg-black/30 border-b border-slate-100 dark:border-white/5 flex items-center justify-between gap-2 overflow-x-auto text-xs">
          <div className="flex items-center gap-1 min-w-0">
            {breadcrumbs.map((b, idx) => (
              <React.Fragment key={idx}>
                {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                <button
                  onClick={() => handleNavigateBreadcrumb(idx)}
                  className={`hover:text-red-500 transition-colors cursor-pointer truncate max-w-[120px] ${
                    idx === breadcrumbs.length - 1
                      ? "font-semibold text-slate-800 dark:text-white"
                      : "text-slate-500 dark:text-zinc-400"
                  }`}
                >
                  {idx === 0 ? <span className="flex items-center gap-1"><Home className="w-3.5 h-3.5" /> Home</span> : b.name}
                </button>
              </React.Fragment>
            ))}
          </div>

          <button
            onClick={() => setCreatingFolder(!creatingFolder)}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-slate-200 dark:border-white/10 bg-white dark:bg-white/5 hover:border-red-500/30 hover:text-red-500 transition-colors cursor-pointer text-slate-700 dark:text-zinc-300"
            title="Create new subfolder here"
          >
            <FolderPlus className="w-3.5 h-3.5 text-red-500" />
            <span>New Folder</span>
          </button>
        </div>

        {/* Inline New Folder Form */}
        {creatingFolder && (
          <form
            onSubmit={handleCreateFolder}
            className="p-3 bg-red-500/5 border-b border-red-500/10 flex items-center gap-2"
          >
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="Folder name"
              disabled={createLoading}
              autoFocus
              className="flex-1 px-3 py-1.5 text-xs bg-white dark:bg-black border border-slate-200 dark:border-white/10 rounded-lg focus:outline-none focus:border-red-500 text-slate-800 dark:text-white disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={createLoading || !newFolderName.trim()}
              className="px-3 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-lg text-xs font-semibold disabled:opacity-50 transition-colors cursor-pointer flex items-center gap-1"
            >
              {createLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
              <span>{createLoading ? "Creating..." : "Create"}</span>
            </button>
            <button
              type="button"
              disabled={createLoading}
              onClick={() => setCreatingFolder(false)}
              className="px-2 py-1.5 text-xs text-slate-500 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-white disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
          </form>
        )}

        {/* Folder List Content */}
        <div className="flex-1 overflow-y-auto p-3 space-y-1 min-h-[220px]">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-red-500" />
              <span className="text-xs">Loading folders...</span>
            </div>
          ) : folders.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500 dark:text-zinc-500">
              No subfolders here.
            </div>
          ) : (
            folders.map((f) => {
              const isSelf = file.isFolder && Boolean(file.id && f.id === file.id);
              const isDescendant = file.isFolder && Boolean(file.id && f.ancestors.includes(file.id));
              const isDisabled = isSelf || isDescendant;

              return (
                <div
                  key={f.id}
                  onClick={() => !isDisabled && handleNavigateDown(f)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors ${
                    isDisabled
                      ? "opacity-35 cursor-not-allowed bg-slate-100/50 dark:bg-white/[0.02]"
                      : "hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer text-slate-700 dark:text-zinc-200"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 pr-2">
                    <Folder className={`w-4 h-4 shrink-0 ${isDisabled ? "text-slate-400" : "text-amber-500 fill-amber-500/20"}`} />
                    <span className="font-medium truncate">{f.name}</span>
                    {isDisabled && (
                      <span className="text-[10px] text-slate-400 dark:text-zinc-500 font-mono italic">
                        (Cannot select {isSelf ? "self" : "descendant"})
                      </span>
                    )}
                  </div>
                  {!isDisabled && <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
                </div>
              );
            })
          )}
        </div>

        {/* Error message */}
        {error && (
          <div className="px-5 py-2 bg-rose-500/10 border-t border-rose-500/20 text-rose-500 text-xs font-medium">
            {error}
          </div>
        )}

        {/* Footer */}
        <div className="p-4 bg-slate-50 dark:bg-black/30 border-t border-slate-100 dark:border-white/5 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-zinc-400 truncate max-w-[200px]">
            Target: <span className="font-semibold text-slate-800 dark:text-zinc-200">{currentDestinationName}</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 rounded-xl text-xs font-medium border border-slate-200 dark:border-white/10 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmAction}
              disabled={submitting || (mode === "move" && (file.parentId || null) === currentFolderId)}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors shadow-lg shadow-red-600/25 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{mode === "move" ? "Moving..." : "Copying..."}</span>
                </>
              ) : (
                <span>{mode === "move" ? `Move here` : `Copy here`}</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
