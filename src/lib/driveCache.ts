import { CloudFile, StorageStats } from "./types";
import { formatBytes, resolveEffectiveMime, resolveEffectiveCategory } from "./utils";
import { isSafeRasterThumbnailDataUrl } from "./thumbnailShared";

export interface CachedDriveNode {
  id: string;
  name: string;
  type: "file" | "folder";
  size: number;
  sizeFormatted: string;
  mime: string;
  category: CloudFile["category"];
  parentId: string | null;
  ancestors: string[];
  status: string;
  trashRootId?: string | null;
  trashedAt?: string | null;
  health?: string;
  protection?: string;
  isStarred?: boolean;
  downloadRestricted?: boolean;
  downloadRestrictedInherited?: boolean;
  ownDownloadRestricted?: boolean | null;
  updatedAt: string;
  updatedAtFormatted?: string;
  createdAt?: string;
  lastAccessedAt?: string;
  sharedAt?: string;
  sharedAtFormatted?: string;
  sharedBy?: string;
  sharedRole?: string;
  allowDownload?: boolean;
  shareId?: string;
  isSharedWithMe?: boolean;
  thumbnail?: string;
  viewCount?: number;
  downloadCount?: number;
}

export interface SharedSubfolderCacheEntry {
  nodes: CachedDriveNode[];
  breadcrumbs: Array<{ id: string | null; name: string }>;
  canEdit: boolean;
}

export interface DriveSnapshot {
  userId: string;
  loadedAt: number;
  nodes: CachedDriveNode[];
  sharedNodes: CachedDriveNode[];
  sharedSubfolders: Record<string, SharedSubfolderCacheEntry>;
  stats: StorageStats | null;
}

/**
 * Normalizes a raw API node payload into a CachedDriveNode JSON entry.
 */
export function normalizeApiNode(raw: any): CachedDriveNode {
  const isFolder = raw.type === "folder" || raw.category === "folder";
  const size = typeof raw.size === "number" ? raw.size : 0;
  const effectiveMime = isFolder
    ? "application/x-directory"
    : resolveEffectiveMime(raw.name || "", raw.mime);
  const effectiveCategory = isFolder
    ? "folder"
    : resolveEffectiveCategory(raw.name || "", effectiveMime, raw.category);
  return {
    id: raw.id,
    name: raw.name,
    type: isFolder ? "folder" : "file",
    size,
    sizeFormatted: isFolder ? "" : raw.sizeFormatted ?? formatBytes(size),
    mime: effectiveMime,
    category: effectiveCategory,
    parentId: raw.parentId ? String(raw.parentId) : null,
    ancestors: Array.isArray(raw.ancestors) ? raw.ancestors.map(String) : [],
    status: raw.status || "ready",
    trashRootId: raw.trashRootId ? String(raw.trashRootId) : null,
    trashedAt: raw.trashedAt ? String(raw.trashedAt) : null,
    health: raw.health,
    protection: raw.protection,
    isStarred: Boolean(raw.isStarred),
    downloadRestricted: Boolean(raw.downloadRestricted),
    downloadRestrictedInherited: Boolean(raw.downloadRestrictedInherited),
    ownDownloadRestricted:
      typeof raw.ownDownloadRestricted === "boolean" ? raw.ownDownloadRestricted : null,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : new Date().toISOString(),
    updatedAtFormatted: raw.updatedAtFormatted,
    createdAt: raw.createdAt ? String(raw.createdAt) : undefined,
    lastAccessedAt: raw.lastAccessedAt ? String(raw.lastAccessedAt) : undefined,
    sharedAt: raw.sharedAt,
    sharedAtFormatted: raw.sharedAtFormatted,
    sharedBy: raw.sharedBy,
    sharedRole: raw.sharedRole,
    allowDownload: raw.allowDownload,
    shareId: raw.shareId,
    isSharedWithMe: Boolean(raw.isSharedWithMe),
    thumbnail:
      !isFolder && isSafeRasterThumbnailDataUrl(raw.thumbnail) ? raw.thumbnail : undefined,
    viewCount: !isFolder && typeof raw.viewCount === "number" ? raw.viewCount : 0,
    downloadCount: !isFolder && typeof raw.downloadCount === "number" ? raw.downloadCount : 0,
  };
}

/**
 * Maps a CachedDriveNode JSON entry to the UI CloudFile shape.
 */
export function toCloudFile(n: CachedDriveNode): CloudFile {
  const isOwner = !n.isSharedWithMe;
  const isRestricted = Boolean(n.downloadRestricted);
  const canDownload =
    !isRestricted && (isOwner || n.allowDownload !== false) && n.type !== "folder";
  const previewUrl =
    n.type !== "folder" ? `/api/nodes/${n.id}/content?disposition=inline` : undefined;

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
    isStarred: Boolean(n.isStarred),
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
    thumbnail: n.type === "file" ? n.thumbnail : undefined,
    viewCount: n.type === "file" ? (n.viewCount ?? 0) : undefined,
    downloadCount: n.type === "file" ? (n.downloadCount ?? 0) : undefined,
  };
}

function sortNodesDefault(nodes: CachedDriveNode[]): CachedDriveNode[] {
  return [...nodes].sort((a, b) => {
    if (a.type !== b.type) {
      return a.type === "folder" ? -1 : 1;
    }
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
}

/**
 * Computes global sidebar category counts directly from the in-memory JSON snapshot.
 */
export function computeCountsFromSnapshot(snapshot: DriveSnapshot): Record<string, number> {
  const counts: Record<string, number> = {};
  let allCount = 0;
  let trashCount = 0;
  let starredCount = 0;

  for (const n of snapshot.nodes) {
    if (n.status === "ready" && n.isStarred) starredCount++;
    if (n.status === "trashed") {
      trashCount++;
    } else if (n.status === "ready" && n.type === "file") {
      counts[n.category] = (counts[n.category] || 0) + 1;
      allCount++;
    }
  }

  for (const s of snapshot.sharedNodes) {
    if (s.isStarred && !snapshot.nodes.some((n) => n.id === s.id)) {
      starredCount++;
    }
  }

  counts["all"] = allCount;
  counts["media"] = (counts["video"] || 0) + (counts["audio"] || 0);
  counts["starred"] = starredCount;
  counts["trash"] = trashCount;
  counts["shared"] = snapshot.sharedNodes.length;
  return counts;
}

/**
 * Queries files and counts from the in-memory JSON snapshot without hitting MongoDB.
 */
export function queryDriveSnapshot(
  snapshot: DriveSnapshot,
  opts: {
    category: string;
    folderId: string | null;
    searchQuery: string;
  }
): { files: CloudFile[]; counts: Record<string, number>; cacheMissSharedFolder: boolean } {
  const { category, folderId, searchQuery } = opts;
  const q = searchQuery.trim().toLowerCase();
  const counts = computeCountsFromSnapshot(snapshot);

  if (category === "shared") {
    const filtered = q
      ? snapshot.sharedNodes.filter((n) => n.name.toLowerCase().includes(q))
      : snapshot.sharedNodes;
    return {
      files: sortNodesDefault(filtered).map(toCloudFile),
      counts,
      cacheMissSharedFolder: false,
    };
  }

  if (category === "trash") {
    const trashed = snapshot.nodes.filter(
      (n) => n.status === "trashed" && (!q || n.name.toLowerCase().includes(q))
    );
    return {
      files: sortNodesDefault(trashed).map(toCloudFile),
      counts,
      cacheMissSharedFolder: false,
    };
  }

  if (category === "starred") {
    const starred = snapshot.nodes.filter(
      (n) => n.status === "ready" && Boolean(n.isStarred) && (!q || n.name.toLowerCase().includes(q))
    );
    return {
      files: sortNodesDefault(starred).map(toCloudFile),
      counts,
      cacheMissSharedFolder: false,
    };
  }

  if (category === "recent") {
    const recent = snapshot.nodes
      .filter(
        (n) => n.status === "ready" && n.type === "file" && (!q || n.name.toLowerCase().includes(q))
      )
      .sort((a, b) => {
        const ta = new Date(a.lastAccessedAt || a.updatedAt).getTime();
        const tb = new Date(b.lastAccessedAt || b.updatedAt).getTime();
        return tb - ta;
      });
    return {
      files: recent.map(toCloudFile),
      counts,
      cacheMissSharedFolder: false,
    };
  }

  if (category !== "all") {
    const catFiltered = snapshot.nodes.filter((n) => {
      if (n.status !== "ready") return false;
      if (q && !n.name.toLowerCase().includes(q)) return false;
      if (category === "media" || category === "video") {
        return n.category === "video" || n.category === "audio";
      }
      return n.category === category;
    });
    return {
      files: sortNodesDefault(catFiltered).map(toCloudFile),
      counts,
      cacheMissSharedFolder: false,
    };
  }

  // Global search across Drive when in "all"
  if (q) {
    const searched = snapshot.nodes.filter(
      (n) => n.status === "ready" && n.name.toLowerCase().includes(q)
    );
    return {
      files: sortNodesDefault(searched).map(toCloudFile),
      counts,
      cacheMissSharedFolder: false,
    };
  }

  // Normal folder view: check if folderId belongs to user's own snapshot or is root
  if (!folderId || snapshot.nodes.some((n) => n.id === folderId && n.status === "ready")) {
    const inFolder = snapshot.nodes.filter(
      (n) => n.status === "ready" && (n.parentId || null) === (folderId || null)
    );
    return {
      files: sortNodesDefault(inFolder).map(toCloudFile),
      counts,
      cacheMissSharedFolder: false,
    };
  }

  // Shared subfolder cached separately if previously opened
  const cachedSharedFolder = snapshot.sharedSubfolders[folderId];
  if (cachedSharedFolder) {
    return {
      files: sortNodesDefault(cachedSharedFolder.nodes).map(toCloudFile),
      counts,
      cacheMissSharedFolder: false,
    };
  }

  return {
    files: [],
    counts,
    cacheMissSharedFolder: true,
  };
}

/**
 * Resolves breadcrumbs and edit permissions for a folder ID directly from in-memory JSON.
 */
export function resolveFolderBreadcrumbsFromCache(
  snapshot: DriveSnapshot,
  folderId: string
): { breadcrumbs: Array<{ id: string | null; name: string }>; canEdit: boolean } | null {
  const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const folder = byId.get(folderId);
  if (folder && folder.type === "folder" && folder.status === "ready") {
    const breadcrumbs: Array<{ id: string | null; name: string }> = [{ id: null, name: "Home" }];
    for (const ancId of folder.ancestors) {
      const anc = byId.get(ancId);
      breadcrumbs.push({ id: ancId, name: anc?.name || "Folder" });
    }
    breadcrumbs.push({ id: folder.id, name: folder.name });
    return { breadcrumbs, canEdit: true };
  }

  const sharedEntry = snapshot.sharedSubfolders[folderId];
  if (sharedEntry) {
    return {
      breadcrumbs: sharedEntry.breadcrumbs,
      canEdit: sharedEntry.canEdit,
    };
  }

  return null;
}

function recomputeEffectiveRestrictions(nodes: CachedDriveNode[]): CachedDriveNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return nodes.map((n) => {
    if (typeof n.ownDownloadRestricted === "boolean") {
      return {
        ...n,
        downloadRestricted: n.ownDownloadRestricted,
        downloadRestrictedInherited: false,
      };
    }

    let inheritedEffective = false;
    let foundExplicitAncestor = false;
    for (let i = n.ancestors.length - 1; i >= 0; i--) {
      const anc = byId.get(n.ancestors[i]);
      if (anc && typeof anc.ownDownloadRestricted === "boolean") {
        inheritedEffective = anc.ownDownloadRestricted;
        foundExplicitAncestor = true;
        break;
      }
    }

    return {
      ...n,
      downloadRestricted: inheritedEffective,
      downloadRestrictedInherited: foundExplicitAncestor && inheritedEffective,
    };
  });
}

function adjustStatsByBytes(stats: StorageStats | null, deltaBytes: number): StorageStats | null {
  if (!stats || deltaBytes === 0) return stats;
  const usedBytes = Math.max(0, stats.usedBytes + deltaBytes);
  const percentUsed =
    stats.totalBytes > 0 ? Math.round((usedBytes / stats.totalBytes) * 100) : 0;
  return {
    ...stats,
    usedBytes,
    usedFormatted: formatBytes(usedBytes),
    percentUsed,
  };
}

function mapSharedSubfolders(
  subfolders: Record<string, SharedSubfolderCacheEntry>,
  transform: (nodes: CachedDriveNode[], folderId: string) => CachedDriveNode[]
): Record<string, SharedSubfolderCacheEntry> {
  const keys = Object.keys(subfolders);
  if (keys.length === 0) return subfolders;
  const next: Record<string, SharedSubfolderCacheEntry> = {};
  for (const k of keys) {
    next[k] = {
      ...subfolders[k],
      nodes: transform(subfolders[k].nodes, k),
    };
  }
  return next;
}

export function upsertNodesInSnapshot(
  snapshot: DriveSnapshot,
  incomingNodes: CachedDriveNode[]
): DriveSnapshot {
  if (incomingNodes.length === 0) return snapshot;
  const existingMap = new Map(snapshot.nodes.map((n) => [n.id, n]));
  let addedBytes = 0;
  let nextSubfolders = snapshot.sharedSubfolders;

  for (const node of incomingNodes) {
    const targetSharedFolder =
      node.parentId && nextSubfolders[node.parentId] ? nextSubfolders[node.parentId] : null;
    if (targetSharedFolder && !existingMap.has(node.id)) {
      const withoutDup = targetSharedFolder.nodes.filter((c) => c.id !== node.id);
      nextSubfolders = {
        ...nextSubfolders,
        [node.parentId!]: {
          ...targetSharedFolder,
          nodes: [...withoutDup, node],
        },
      };
      continue;
    }

    const prev = existingMap.get(node.id);
    if (!prev && node.type === "file") {
      addedBytes += node.size;
    }
    existingMap.set(node.id, node);
  }

  return {
    ...snapshot,
    nodes: recomputeEffectiveRestrictions(Array.from(existingMap.values())),
    sharedSubfolders: nextSubfolders,
    stats: adjustStatsByBytes(snapshot.stats, addedBytes),
  };
}

export function updateNodeThumbnailInSnapshot(
  snapshot: DriveSnapshot,
  nodeId: string,
  thumbnail: string
): DriveSnapshot {
  if (!isSafeRasterThumbnailDataUrl(thumbnail)) return snapshot;
  const apply = (list: CachedDriveNode[]) =>
    list.map((n) => (n.id === nodeId && n.type === "file" ? { ...n, thumbnail } : n));
  return {
    ...snapshot,
    nodes: apply(snapshot.nodes),
    sharedNodes: apply(snapshot.sharedNodes),
    sharedSubfolders: mapSharedSubfolders(snapshot.sharedSubfolders, (list) => apply(list)),
  };
}

export function updateNodeStatsInSnapshot(
  snapshot: DriveSnapshot,
  nodeId: string,
  patch: {
    viewCount?: number;
    downloadCount?: number;
    viewDelta?: number;
    downloadDelta?: number;
  }
): DriveSnapshot {
  const apply = (list: CachedDriveNode[]) =>
    list.map((n) => {
      if (n.id !== nodeId || n.type !== "file") return n;
      const nextViews =
        typeof patch.viewCount === "number"
          ? Math.max(0, patch.viewCount)
          : Math.max(0, (n.viewCount ?? 0) + (patch.viewDelta ?? 0));
      const nextDownloads =
        typeof patch.downloadCount === "number"
          ? Math.max(0, patch.downloadCount)
          : Math.max(0, (n.downloadCount ?? 0) + (patch.downloadDelta ?? 0));
      return {
        ...n,
        viewCount: nextViews,
        downloadCount: nextDownloads,
      };
    });

  return {
    ...snapshot,
    nodes: apply(snapshot.nodes),
    sharedNodes: apply(snapshot.sharedNodes),
    sharedSubfolders: mapSharedSubfolders(snapshot.sharedSubfolders, (list) => apply(list)),
  };
}

export function renameNodeInSnapshot(
  snapshot: DriveSnapshot,
  nodeId: string,
  newName: string,
  updatedAt?: string
): DriveSnapshot {
  const ts = updatedAt || new Date().toISOString();
  const renameList = (list: CachedDriveNode[]) =>
    list.map((n) => (n.id === nodeId ? { ...n, name: newName, updatedAt: ts } : n));
  return {
    ...snapshot,
    nodes: renameList(snapshot.nodes),
    sharedNodes: renameList(snapshot.sharedNodes),
    sharedSubfolders: mapSharedSubfolders(snapshot.sharedSubfolders, (list) => renameList(list)),
  };
}

export function toggleStarInSnapshot(
  snapshot: DriveSnapshot,
  nodeId: string,
  isStarred: boolean
): DriveSnapshot {
  const starList = (list: CachedDriveNode[]) =>
    list.map((n) => (n.id === nodeId ? { ...n, isStarred } : n));
  return {
    ...snapshot,
    nodes: starList(snapshot.nodes),
    sharedNodes: starList(snapshot.sharedNodes),
    sharedSubfolders: mapSharedSubfolders(snapshot.sharedSubfolders, (list) => starList(list)),
  };
}

export function setDownloadRestrictedInSnapshot(
  snapshot: DriveSnapshot,
  nodeId: string,
  ownDownloadRestricted: boolean | null
): DriveSnapshot {
  const updated = snapshot.nodes.map((n) =>
    n.id === nodeId ? { ...n, ownDownloadRestricted } : n
  );
  return {
    ...snapshot,
    nodes: recomputeEffectiveRestrictions(updated),
  };
}

export function moveNodeInSnapshot(
  snapshot: DriveSnapshot,
  nodeId: string,
  newParentId: string | null,
  newAncestors: string[],
  updatedAt?: string
): DriveSnapshot {
  const ts = updatedAt || new Date().toISOString();
  const updated = snapshot.nodes.map((n) => {
    if (n.id === nodeId) {
      return {
        ...n,
        parentId: newParentId,
        ancestors: newAncestors,
        updatedAt: ts,
      };
    }
    const idx = n.ancestors.indexOf(nodeId);
    if (idx !== -1) {
      const relative = n.ancestors.slice(idx + 1);
      return {
        ...n,
        ancestors: [...newAncestors, nodeId, ...relative],
      };
    }
    return n;
  });

  return {
    ...snapshot,
    nodes: recomputeEffectiveRestrictions(updated),
  };
}

export function trashNodesInSnapshot(snapshot: DriveSnapshot, ids: string[]): DriveSnapshot {
  const idSet = new Set(ids);
  const nowIso = new Date().toISOString();
  const updated = snapshot.nodes.map((n) => {
    if (idSet.has(n.id)) {
      return { ...n, status: "trashed", trashedAt: nowIso, trashRootId: n.id };
    }
    if (n.status === "ready") {
      const rootMatch = n.ancestors.find((anc) => idSet.has(anc));
      if (rootMatch) {
        return { ...n, status: "trashed", trashedAt: nowIso, trashRootId: rootMatch };
      }
    }
    return n;
  });

  return {
    ...snapshot,
    nodes: updated,
    sharedSubfolders: mapSharedSubfolders(snapshot.sharedSubfolders, (list) =>
      list.filter((n) => !idSet.has(n.id) && !n.ancestors.some((anc) => idSet.has(anc)))
    ),
  };
}

export function restoreNodesInSnapshot(snapshot: DriveSnapshot, ids: string[]): DriveSnapshot {
  const idSet = new Set(ids);
  const readyIds = new Set(
    snapshot.nodes.filter((n) => n.status === "ready").map((n) => n.id)
  );

  const updated = snapshot.nodes.map((n) => {
    if (idSet.has(n.id)) {
      const parentAlive = n.parentId ? readyIds.has(n.parentId) : true;
      return {
        ...n,
        status: "ready",
        trashedAt: null,
        trashRootId: null,
        parentId: parentAlive ? n.parentId : null,
        ancestors: parentAlive ? n.ancestors : [],
      };
    }
    if (n.trashRootId && idSet.has(n.trashRootId)) {
      return {
        ...n,
        status: "ready",
        trashedAt: null,
        trashRootId: null,
      };
    }
    return n;
  });

  return {
    ...snapshot,
    nodes: recomputeEffectiveRestrictions(updated),
  };
}

export function deleteNodesInSnapshot(snapshot: DriveSnapshot, ids: string[]): DriveSnapshot {
  const idSet = new Set(ids);
  let freedBytes = 0;

  const remaining = snapshot.nodes.filter((n) => {
    const shouldDelete = idSet.has(n.id) || n.ancestors.some((anc) => idSet.has(anc));
    if (shouldDelete && n.type === "file") {
      freedBytes += n.size;
    }
    return !shouldDelete;
  });

  return {
    ...snapshot,
    nodes: remaining,
    sharedSubfolders: mapSharedSubfolders(snapshot.sharedSubfolders, (list) =>
      list.filter((n) => !idSet.has(n.id) && !n.ancestors.some((anc) => idSet.has(anc)))
    ),
    stats: adjustStatsByBytes(snapshot.stats, -freedBytes),
  };
}

export function emptyTrashInSnapshot(snapshot: DriveSnapshot): DriveSnapshot {
  let freedBytes = 0;
  const trashedIds = new Set<string>();
  const remaining = snapshot.nodes.filter((n) => {
    if (n.status === "trashed") {
      trashedIds.add(n.id);
      if (n.type === "file") freedBytes += n.size;
      return false;
    }
    return true;
  });

  return {
    ...snapshot,
    nodes: remaining,
    sharedSubfolders: mapSharedSubfolders(snapshot.sharedSubfolders, (list) =>
      list.filter(
        (n) =>
          n.status !== "trashed" &&
          !trashedIds.has(n.id) &&
          !n.ancestors.some((anc) => trashedIds.has(anc))
      )
    ),
    stats: adjustStatsByBytes(snapshot.stats, -freedBytes),
  };
}
