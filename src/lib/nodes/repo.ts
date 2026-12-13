import crypto from "crypto";
import { ObjectId } from "mongodb";
import { collections, NodeDoc, StarDoc, ChunkCopy } from "../db";
import { sanitizeNodeName, generateUniqueSuffix } from "./names";
import { NotFoundError, BadRequestError, ConflictError } from "../http";
import { getFileCategory, escapeRegex } from "../utils";
import { getChunkStore } from "../storage";
import {
  reserveChunkStorage,
  commitChunkStorage,
  releaseChunkStorage,
} from "../storage/allocator";
import {
  deleteChunksBatch,
  deleteStoredCopyOrQueueOrphan,
  toBucketRef,
} from "../storage/cleanup";
import { buildActiveShareMongoFilter, isShareCurrentlyActive } from "../shares/repo";
import { authorize } from "../authz";
import { chunkCache } from "../stream/cache";
import { env } from "../env";
import { generateDek, wrapDek, unwrapDek } from "../crypto/dek";
import { encryptChunk, decryptChunk } from "../crypto/chunkcrypt";

export interface ListNodesFilter {
  ownerId: ObjectId;
  parentId?: ObjectId | null;
  view?: "drive" | "recent" | "starred" | "trash" | "shared";
  q?: string;
  sort?: "name_asc" | "name_desc" | "date_asc" | "date_desc" | "size_asc" | "size_desc";
  category?: string;
}

export async function listNodes(filter: ListNodesFilter): Promise<NodeDoc[]> {
  const nodesCol = await collections.nodes();
  const query: any = { ownerId: filter.ownerId };

  if (filter.view === "trash") {
    query.status = "trashed";
  } else if (filter.view === "starred") {
    query.status = "ready";
    const starsCol = await collections.stars();
    const stars = await starsCol.find({ userId: filter.ownerId }).toArray();
    const starredNodeIds = stars.map((s) => s.nodeId);
    query._id = { $in: starredNodeIds };
  } else if (filter.view === "recent") {
    query.status = "ready";
    query.type = "file";
  } else {
    // Normal Drive view
    query.status = "ready";
    if (filter.parentId !== undefined) {
      query.parentId = filter.parentId;
    } else {
      query.parentId = null; // Root by default
    }
  }

  // Name search query
  if (filter.q && filter.q.trim()) {
    delete query.parentId; // Global search across drive
    const escaped = filter.q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    query.nameLower = { $regex: escaped.toLowerCase() };
  }

  if (filter.category) {
    delete query.parentId; // Categories filter globally across the entire drive
    if (filter.category === "media" || filter.category === "video") {
      query.category = { $in: ["video", "audio"] };
    } else {
      query.category = filter.category;
    }
  }

  // Sort: Folders always come first (type: -1 puts 'folder' before 'file')
  let sortDoc: any = { type: -1, nameLower: 1 };
  if (filter.sort === "name_desc") sortDoc = { type: -1, nameLower: -1 };
  if (filter.sort === "date_desc") sortDoc = { type: -1, updatedAt: -1 };
  if (filter.sort === "date_asc") sortDoc = { type: -1, updatedAt: 1 };
  if (filter.sort === "size_desc") sortDoc = { type: -1, size: -1 };
  if (filter.sort === "size_asc") sortDoc = { type: -1, size: 1 };
  if (filter.view === "recent") sortDoc = { lastAccessedAt: -1 };

  return await nodesCol.find(query).sort(sortDoc).toArray();
}

export async function getNodeById(nodeId: ObjectId | string): Promise<NodeDoc | null> {
  if (typeof nodeId === "string" && !ObjectId.isValid(nodeId)) {
    return null;
  }
  const _id = typeof nodeId === "string" ? new ObjectId(nodeId) : nodeId;
  const nodesCol = await collections.nodes();
  return await nodesCol.findOne({ _id });
}

export async function createFolderNode(
  ownerId: ObjectId,
  name: string,
  parentId: ObjectId | null = null
): Promise<NodeDoc> {
  const nodesCol = await collections.nodes();
  const safeName = sanitizeNodeName(name);

  // Determine ancestors
  let ancestors: ObjectId[] = [];
  if (parentId) {
    const parentNode = await nodesCol.findOne({ _id: parentId, ownerId, status: "ready" });
    if (!parentNode || parentNode.type !== "folder") {
      throw new NotFoundError("Parent folder not found");
    }
    ancestors = [...parentNode.ancestors, parentId];
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const siblings = await nodesCol
      .find({ ownerId, parentId, status: { $in: ["uploading", "ready"] } })
      .project({ nameLower: 1 })
      .toArray();
    const existingNames = new Set(siblings.map((s) => s.nameLower));
    const uniqueName = generateUniqueSuffix(safeName, existingNames);

    const folder: NodeDoc = {
      _id: new ObjectId(),
      ownerId,
      type: "folder",
      name: uniqueName,
      nameLower: uniqueName.toLowerCase(),
      parentId,
      ancestors,
      status: "ready",
      size: 0,
      mime: "application/x-directory",
      category: "folder",
      chunkCount: 0,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };

    try {
      await nodesCol.insertOne(folder);
      return folder;
    } catch (err: unknown) {
      if ((err as { code?: number } | null)?.code === 11000 && attempt < 2) {
        continue;
      }
      throw err;
    }
  }

  throw new ConflictError("Failed to create folder due to concurrent naming conflict");
}

export async function renameNode(nodeId: ObjectId, ownerId: ObjectId, newName: string): Promise<NodeDoc> {
  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: nodeId, ownerId, status: "ready" });
  if (!node) throw new NotFoundError("Item not found");

  const safeName = sanitizeNodeName(newName);
  if (safeName.toLowerCase() === node.nameLower) {
    if (safeName !== node.name) {
      await nodesCol.updateOne({ _id: nodeId }, { $set: { name: safeName, updatedAt: new Date() } });
      node.name = safeName;
    }
    return node;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const siblings = await nodesCol
      .find({ _id: { $ne: nodeId }, ownerId, parentId: node.parentId, status: { $in: ["uploading", "ready"] } })
      .project({ nameLower: 1 })
      .toArray();
    const existingNames = new Set(siblings.map((s) => s.nameLower));
    const uniqueName = generateUniqueSuffix(safeName, existingNames);

    try {
      await nodesCol.updateOne(
        { _id: nodeId, status: "ready" },
        { $set: { name: uniqueName, nameLower: uniqueName.toLowerCase(), updatedAt: new Date() } }
      );
      node.name = uniqueName;
      node.nameLower = uniqueName.toLowerCase();
      return node;
    } catch (err: unknown) {
      if ((err as { code?: number } | null)?.code === 11000 && attempt < 2) {
        continue;
      }
      throw new ConflictError("An item with this name already exists in the folder");
    }
  }

  throw new ConflictError("An item with this name already exists in the folder");
}

export async function moveNode(
  nodeId: ObjectId,
  ownerId: ObjectId,
  newParentId: ObjectId | null
): Promise<NodeDoc> {
  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: nodeId, ownerId, status: "ready" });
  if (!node) throw new NotFoundError("Item not found");

  // Cannot move into itself
  if (newParentId && nodeId.equals(newParentId)) {
    throw new BadRequestError("Cannot move a folder into itself");
  }

  let newAncestors: ObjectId[] = [];
  if (newParentId) {
    const parentNode = await nodesCol.findOne({ _id: newParentId, ownerId, status: "ready" });
    if (!parentNode || parentNode.type !== "folder") {
      throw new NotFoundError("Target folder not found");
    }

    // Forbid moving a folder into its own descendant!
    if (parentNode.ancestors.some((a) => a.equals(nodeId))) {
      throw new BadRequestError("Cannot move a folder into its own descendant");
    }

    newAncestors = [...parentNode.ancestors, newParentId];
  }

  const oldAncestors = node.ancestors;

  // Update target node atomically handling duplicate names cleanly
  try {
    await nodesCol.updateOne(
      { _id: nodeId, ownerId, status: "ready" },
      { $set: { parentId: newParentId, ancestors: newAncestors, updatedAt: new Date() } }
    );
  } catch (err: unknown) {
    if ((err as { code?: number } | null)?.code === 11000) {
      throw new ConflictError("An item with this name already exists in the destination folder");
    }
    throw err;
  }

  // If node is a folder, update ancestors for all descendants in shallow-to-deep order
  if (node.type === "folder") {
    const descendants = await nodesCol.find({ ancestors: nodeId, ownerId }).toArray();
    descendants.sort((a, b) => a.ancestors.length - b.ancestors.length);
    for (const desc of descendants) {
      const idx = desc.ancestors.findIndex((a) => a.equals(nodeId));
      const relativeAncestors =
        idx !== -1 ? desc.ancestors.slice(idx + 1) : desc.ancestors.slice(oldAncestors.length + 1);
      const updatedDescAncestors = [...newAncestors, nodeId, ...relativeAncestors];
      await nodesCol.updateOne({ _id: desc._id, ownerId }, { $set: { ancestors: updatedDescAncestors } });
    }
  }

  node.parentId = newParentId;
  node.ancestors = newAncestors;
  return node;
}

export async function trashNode(nodeId: ObjectId, ownerId: ObjectId): Promise<void> {
  const nodesCol = await collections.nodes();
  const now = new Date();
  const node = await nodesCol.findOneAndUpdate(
    { _id: nodeId, ownerId, status: "ready" },
    { $set: { status: "trashed", trashedAt: now, trashRootId: nodeId } },
    { returnDocument: "before" }
  );

  if (!node) {
    const existing = await nodesCol.findOne({ _id: nodeId, ownerId });
    if (!existing || existing.status === "deleting" || existing.status === "uploading") {
      throw new NotFoundError("Item not found");
    }
    return; // Already trashed
  }

  // If folder, mark all currently ready descendants as trashed (preserving previously trashed children's roots)
  if (node.type === "folder") {
    await nodesCol.updateMany(
      { ancestors: nodeId, ownerId, status: "ready" },
      { $set: { status: "trashed", trashedAt: now, trashRootId: nodeId } }
    );
  }
}

export async function restoreNode(nodeId: ObjectId, ownerId: ObjectId): Promise<void> {
  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: nodeId, ownerId, status: "trashed" });
  if (!node) throw new NotFoundError("Item not found in trash");

  // If parent folder was also trashed or no longer exists, restore to root
  let targetParentId = node.parentId;
  let targetAncestors = node.ancestors;
  if (targetParentId) {
    const parentNode = await nodesCol.findOne({ _id: targetParentId, ownerId, status: "ready" });
    if (!parentNode) {
      targetParentId = null;
      targetAncestors = [];
    } else {
      targetAncestors = [...parentNode.ancestors, targetParentId];
    }
  }

  let restoredName = node.name;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await nodesCol.updateOne(
        { _id: nodeId, ownerId, status: "trashed" },
        {
          $set: {
            status: "ready",
            trashedAt: null,
            trashRootId: null,
            parentId: targetParentId,
            ancestors: targetAncestors,
            name: restoredName,
            nameLower: restoredName.toLowerCase(),
            updatedAt: new Date(),
          },
        }
      );
      break;
    } catch (err: unknown) {
      if ((err as { code?: number } | null)?.code === 11000 && attempt < 2) {
        const siblings = await nodesCol
          .find({
            _id: { $ne: nodeId },
            ownerId,
            parentId: targetParentId,
            status: { $in: ["uploading", "ready"] },
          })
          .project({ nameLower: 1 })
          .toArray();
        const existingNames = new Set(siblings.map((s) => s.nameLower));
        restoredName = generateUniqueSuffix(node.name, existingNames);
        continue;
      }
      throw err;
    }
  }

  // Restore ALL trashed descendants inside this folder and rewrite their ancestors chain cleanly
  if (node.type === "folder") {
    const descendants = await nodesCol
      .find({ ancestors: nodeId, ownerId, status: "trashed" })
      .toArray();
    for (const desc of descendants) {
      const idx = desc.ancestors.findIndex((a) => a.equals(nodeId));
      const relative = idx !== -1 ? desc.ancestors.slice(idx + 1) : [];
      const updatedAncestors = [...targetAncestors, nodeId, ...relative];
      await nodesCol.updateOne(
        { _id: desc._id, ownerId, status: "trashed" },
        {
          $set: {
            status: "ready",
            trashedAt: null,
            trashRootId: null,
            ancestors: updatedAncestors,
          },
        }
      );
    }
  }
}

const DELETED_SHARE_TOMBSTONE_MS = 90 * 86400 * 1000;

async function purgeNodesPermanently(
  targetNodes: Array<{ _id: ObjectId; type: "file" | "folder" }>
): Promise<{ deletedCount: number; failedNodeCount: number }> {
  if (targetNodes.length === 0) return { deletedCount: 0, failedNodeCount: 0 };

  // Claim all target nodes atomically in bulk using a unique cleanupClaimId + cleanupLeaseUntil
  const nodesCol = await collections.nodes();
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + 60_000);
  const claimId = crypto.randomBytes(12).toString("hex");
  const targetIds = targetNodes.map((n) => n._id);

  await nodesCol.updateMany(
    {
      _id: { $in: targetIds },
      $or: [
        { status: { $ne: "deleting" } },
        { cleanupLeaseUntil: { $lte: now } },
        { cleanupLeaseUntil: { $exists: false } },
      ],
    },
    {
      $set: {
        status: "deleting",
        cleanupLeaseUntil: leaseUntil,
        cleanupClaimId: claimId,
        updatedAt: now,
      },
    }
  );

  const claimedNodes = await nodesCol
    .find({ _id: { $in: targetIds }, cleanupClaimId: claimId })
    .project<Pick<NodeDoc, "_id" | "type">>({ _id: 1, type: 1 })
    .toArray();

  if (claimedNodes.length === 0) return { deletedCount: 0, failedNodeCount: 0 };

  const allNodeIds = claimedNodes.map((n) => n._id);
  const nodeTypeMap = new Map(claimedNodes.map((n) => [n._id.toString(), n.type]));

  // Evict decrypted plaintext chunks for deleted files
  for (const id of allNodeIds) {
    chunkCache.deleteByFileId(id.toString());
  }

  // 1. Record minimal tombstones for active links, then permanently delete shares & share sessions
  const sharesCol = await collections.shares();
  const deletedSharesCol = await collections.deletedShares();
  const shareSessionsCol = await collections.shareSessions();
  const shares = await sharesCol
    .find({ nodeId: { $in: allNodeIds } })
    .project({ _id: 1, tokenHash: 1, nodeId: 1, revokedAt: 1 })
    .toArray();
  const shareIds = shares.map((s) => s._id);

  const activeShares = shares.filter((s) => !s.revokedAt && s.tokenHash);
  if (activeShares.length > 0) {
    const tombNow = new Date();
    const expiresAt = new Date(tombNow.getTime() + DELETED_SHARE_TOMBSTONE_MS);
    await deletedSharesCol.insertMany(
      activeShares.map((s) => ({
        _id: new ObjectId(),
        tokenHash: s.tokenHash,
        itemType: nodeTypeMap.get(s.nodeId.toString()) || "file",
        deletedAt: tombNow,
        expiresAt,
      }))
    );
  }

  // 2. Clean shares, shareSessions, stars, and upload sessions in parallel
  const [starsCol, uploadsCol, chunksCol] = await Promise.all([
    collections.stars(),
    collections.uploads(),
    collections.chunks(),
  ]);

  await Promise.all([
    shareIds.length > 0 ? shareSessionsCol.deleteMany({ shareId: { $in: shareIds } }) : Promise.resolve(),
    shareIds.length > 0 ? sharesCol.deleteMany({ _id: { $in: shareIds } }) : Promise.resolve(),
    starsCol.deleteMany({ nodeId: { $in: allNodeIds } }),
    uploadsCol.deleteMany({ nodeId: { $in: allNodeIds } }),
  ]);

  // 3. Batch-delete physical chunk objects and ChunkDocs across buckets & release capacity safely
  const chunks = await chunksCol.find({ fileId: { $in: allNodeIds } }).toArray();
  const { failedFileIds } = await deleteChunksBatch(chunks);

  // Release lease on any failed nodes so next sweep retries cleanly without starvation
  if (failedFileIds.size > 0) {
    const failedObjIds = Array.from(failedFileIds).map((id) => new ObjectId(id));
    await nodesCol
      .updateMany(
        { _id: { $in: failedObjIds } },
        {
          $unset: { cleanupLeaseUntil: "", cleanupClaimId: "" },
          $inc: { cleanupRetryCount: 1 },
        }
      )
      .catch(() => {});
  }

  // 4. Delete nodes whose chunks were all removed
  const completedNodeIds = allNodeIds.filter((id) => !failedFileIds.has(id.toString()));
  if (completedNodeIds.length === 0) {
    return { deletedCount: 0, failedNodeCount: failedFileIds.size };
  }
  const delRes = await nodesCol.deleteMany({ _id: { $in: completedNodeIds } });
  return { deletedCount: delRes.deletedCount, failedNodeCount: failedFileIds.size };
}

export async function cleanupExpiredTrash(options: {
  ownerId?: ObjectId;
  maxAgeDays?: number;
  limit?: number;
} = {}): Promise<{ scanned: number; deletedCount: number }> {
  const nodesCol = await collections.nodes();
  const retentionDays = options.maxAgeDays ?? env.TRASH_RETENTION_DAYS;
  const cutoff = new Date(Date.now() - retentionDays * 86400_000);
  const limit = Math.max(1, Math.min(options.limit ?? 25, 100));

  const expiredNodes = await nodesCol
    .find({
      ...(options.ownerId ? { ownerId: options.ownerId } : {}),
      status: "trashed",
      trashedAt: { $lte: cutoff },
    })
    .project<Pick<NodeDoc, "_id" | "type">>({ _id: 1, type: 1 })
    .sort({ type: 1, trashedAt: 1 })
    .limit(limit)
    .toArray();

  if (expiredNodes.length === 0) {
    return { scanned: 0, deletedCount: 0 };
  }

  // Expand any expired folders to purge all descendants (including any orphaned ready/uploading children)
  const expandedMap = new Map<string, { _id: ObjectId; type: "file" | "folder" }>();
  const expiredFolderIds: ObjectId[] = [];
  for (const n of expiredNodes) {
    expandedMap.set(n._id.toString(), { _id: n._id, type: n.type });
    if (n.type === "folder") expiredFolderIds.push(n._id);
  }
  if (expiredFolderIds.length > 0) {
    const descendants = await nodesCol
      .find({
        ...(options.ownerId ? { ownerId: options.ownerId } : {}),
        ancestors: { $in: expiredFolderIds },
        status: { $in: ["trashed", "ready", "uploading"] },
      })
      .project<Pick<NodeDoc, "_id" | "type">>({ _id: 1, type: 1 })
      .toArray();
    for (const d of descendants) {
      expandedMap.set(d._id.toString(), { _id: d._id, type: d.type });
    }
  }

  const purgeRes = await purgeNodesPermanently(Array.from(expandedMap.values()));
  return { scanned: expandedMap.size, deletedCount: purgeRes.deletedCount };
}

export async function hardDeleteNode(
  nodeId: ObjectId,
  ownerId?: ObjectId
): Promise<{ deletedCount: number }> {
  const nodesCol = await collections.nodes();
  const query: any = { _id: nodeId };
  if (ownerId) query.ownerId = ownerId;

  const node = await nodesCol.findOne(query);
  if (!node) throw new NotFoundError("Item not found");

  const targetNodes: Array<{ _id: ObjectId; type: "file" | "folder" }> = [
    { _id: node._id, type: node.type },
  ];
  if (node.type === "folder") {
    const descQuery: any = { ancestors: nodeId };
    if (ownerId) descQuery.ownerId = ownerId;
    const descendants = await nodesCol.find(descQuery).project({ _id: 1, type: 1 }).toArray();
    for (const d of descendants) {
      targetNodes.push({ _id: d._id, type: d.type });
    }
  }

  const purgeRes = await purgeNodesPermanently(targetNodes);
  return { deletedCount: purgeRes.deletedCount };
}

export async function emptyTrash(ownerId: ObjectId): Promise<{ deletedCount: number; failedCount: number }> {
  const nodesCol = await collections.nodes();
  const uploadsCol = await collections.uploads();
  const now = new Date();

  const [trashedNodes, stuckDeletingNodes] = await Promise.all([
    nodesCol
      .find({ ownerId, status: "trashed" })
      .project<Pick<NodeDoc, "_id" | "type">>({ _id: 1, type: 1 })
      .toArray(),
    // Also recover expired-lease "deleting" nodes left over from previous interrupted deletes
    nodesCol
      .find({
        ownerId,
        status: "deleting",
        $or: [{ cleanupLeaseUntil: { $lte: now } }, { cleanupLeaseUntil: { $exists: false } }],
      })
      .project<Pick<NodeDoc, "_id" | "type">>({ _id: 1, type: 1 })
      .toArray(),
  ]);

  const activeUploadNodeIds = new Set<string>();
  if (stuckDeletingNodes.length > 0) {
    const stuckIds = stuckDeletingNodes.map((n) => n._id);
    const activeUploads = await uploadsCol
      .find({ nodeId: { $in: stuckIds }, expiresAt: { $gt: now } })
      .project({ nodeId: 1 })
      .toArray();
    for (const u of activeUploads) {
      activeUploadNodeIds.add(u.nodeId.toString());
    }
  }

  const initialNodes = [
    ...trashedNodes,
    ...stuckDeletingNodes.filter((n) => !activeUploadNodeIds.has(n._id.toString())),
  ];

  if (initialNodes.length === 0) {
    return { deletedCount: 0, failedCount: 0 };
  }

  const expandedMap = new Map<string, { _id: ObjectId; type: "file" | "folder" }>();
  const folderIds: ObjectId[] = [];
  for (const n of initialNodes) {
    expandedMap.set(n._id.toString(), { _id: n._id, type: n.type });
    if (n.type === "folder") folderIds.push(n._id);
  }
  if (folderIds.length > 0) {
    const orphanChildren = await nodesCol
      .find({ ownerId, ancestors: { $in: folderIds }, status: { $in: ["ready", "uploading"] } })
      .project<Pick<NodeDoc, "_id" | "type">>({ _id: 1, type: 1 })
      .toArray();
    for (const child of orphanChildren) {
      expandedMap.set(child._id.toString(), { _id: child._id, type: child.type });
    }
  }

  const purgeRes = await purgeNodesPermanently(Array.from(expandedMap.values()));
  return { deletedCount: purgeRes.deletedCount, failedCount: purgeRes.failedNodeCount };
}

export interface SharedNodeItem {
  node: NodeDoc;
  shareId: string;
  sharedAt: Date;
  sharedBy: string;
  sharedRole: "viewer" | "editor";
  allowDownload: boolean;
}

export async function listSharedWithMe(userEmail: string, userId?: ObjectId): Promise<SharedNodeItem[]> {
  const sharesCol = await collections.shares();
  const nodesCol = await collections.nodes();
  const usersCol = await collections.users();

  const emailLower = userEmail.toLowerCase();
  const now = new Date();
  const shareQuery: any = {
    ...buildActiveShareMongoFilter(now),
    $or: [
      { email: emailLower },
      { email: { $regex: new RegExp(`^${escapeRegex(emailLower)}$`, "i") } },
      ...(userId ? [{ accessedUserIds: userId }] : []),
    ],
  };

  const shares = (await sharesCol.find(shareQuery).sort({ createdAt: -1 }).toArray()).filter((s) =>
    isShareCurrentlyActive(s, now)
  );
  if (shares.length === 0) return [];

  const nodeIds = shares.map((s) => s.nodeId);
  const nodes = await nodesCol.find({ _id: { $in: nodeIds }, status: "ready" }).toArray();
  const nodeMap = new Map(nodes.map((n) => [n._id.toString(), n]));

  // Find owners
  const ownerIds = Array.from(new Set(nodes.map((n) => n.ownerId)));
  const owners = await usersCol.find({ _id: { $in: ownerIds } }).project({ _id: 1, name: 1, email: 1 }).toArray();
  const ownerMap = new Map(owners.map((o) => [o._id.toString(), o.name || o.email]));

  const result: SharedNodeItem[] = [];
  for (const share of shares) {
    const node = nodeMap.get(share.nodeId.toString());
    if (node) {
      result.push({
        node,
        shareId: share._id.toString(),
        sharedAt: share.createdAt,
        sharedBy: ownerMap.get(node.ownerId.toString()) || "A user",
        sharedRole: share.role,
        allowDownload: share.allowDownload,
      });
    }
  }

  return result;
}

export async function copyNode(
  nodeId: ObjectId,
  ownerId: ObjectId,
  targetParentId?: ObjectId | null
): Promise<NodeDoc> {
  const nodesCol = await collections.nodes();
  const sourceNode = await nodesCol.findOne({ _id: nodeId, status: "ready" });
  if (!sourceNode) throw new NotFoundError("Item not found");

  const destParentId = targetParentId !== undefined ? targetParentId : sourceNode.parentId;

  let destAncestors: ObjectId[] = [];
  if (destParentId) {
    const parentFolder = await nodesCol.findOne({ _id: destParentId, ownerId, status: "ready" });
    if (!parentFolder || parentFolder.type !== "folder") {
      throw new NotFoundError("Target folder not found");
    }
    if (sourceNode.type === "folder") {
      if (sourceNode._id.equals(destParentId)) {
        throw new BadRequestError("Cannot copy a folder into itself");
      }
      if (parentFolder.ancestors.some((a) => a.equals(sourceNode._id))) {
        throw new BadRequestError("Cannot copy a folder into its own descendant");
      }
    }
    destAncestors = [...parentFolder.ancestors, destParentId];
  }

  const copySingleFile = async (
    fileNode: NodeDoc,
    newParent: ObjectId | null,
    newAncs: ObjectId[],
    customName?: string
  ): Promise<NodeDoc> => {
    const newFileId = new ObjectId();
    const siblings = await nodesCol
      .find({ ownerId, parentId: newParent, status: "ready" })
      .project({ nameLower: 1 })
      .toArray();
    const existingNames = new Set(siblings.map((s) => s.nameLower));
    const finalName = customName || generateUniqueSuffix(fileNode.name, existingNames);

    const chunksCol = await collections.chunks();
    const bucketsCol = await collections.buckets();
    const store = getChunkStore();

    let newCrypto = fileNode.crypto;
    let sourceDek: Buffer | null = null;
    let newDek: Buffer | null = null;

    if (fileNode.crypto) {
      sourceDek = unwrapDek(
        {
          iv: fileNode.crypto.wrappedDek.iv,
          ct: fileNode.crypto.wrappedDek.ct,
          tag: fileNode.crypto.wrappedDek.tag,
          kekVersion: fileNode.crypto.kekVersion,
        },
        fileNode._id.toString()
      );
      newDek = generateDek();
      newCrypto = {
        ...fileNode.crypto,
        wrappedDek: wrapDek(newDek, newFileId.toString(), fileNode.crypto.kekVersion),
      };
    }

    const originalChunks = await chunksCol
      .find({ fileId: fileNode._id, kind: "data" })
      .sort({ index: 1 })
      .toArray();

    const insertedChunkIds: ObjectId[] = [];
    let currentChunkPending: Array<{
      copy: ChunkCopy;
      cipherSize: number;
      nonce: string;
      index: number;
      plainSize: number;
    }> = [];

    let allChunksReplicated = originalChunks.length > 0;

    try {
      for (const chunk of originalChunks) {
        if (!sourceDek || !newDek) {
          throw new Error("Missing encryption metadata for file copy");
        }

        // Download from the first readable healthy copy of the source chunk
        let sourceCipher: Buffer | null = null;
        let lastErr: any = null;
        for (const copy of chunk.copies) {
          const bucket = await bucketsCol.findOne({ _id: copy.bucketId });
          if (!bucket || bucket.status === "offline") continue;
          try {
            sourceCipher = await store.get(toBucketRef(bucket), copy.objectKey);
            if (sourceCipher) break;
          } catch (err) {
            lastErr = err;
          }
        }

        if (!sourceCipher) {
          throw lastErr || new NotFoundError(`Source chunk ${chunk.index} unavailable for copy`);
        }

        // Decrypt under source fileId, then re-encrypt under newFileId & newDek
        const plainBuf = decryptChunk(
          sourceDek,
          fileNode._id.toString(),
          chunk.index,
          fileNode.chunkCount,
          sourceCipher
        );
        const { storedBuffer, nonce, sha256Hex } = encryptChunk(
          newDek,
          newFileId.toString(),
          chunk.index,
          fileNode.chunkCount,
          plainBuf
        );
        const sha256B64 = Buffer.from(sha256Hex, "hex").toString("base64");

        const newCopies: ChunkCopy[] = [];
        const excludedBucketIds: string[] = [];

        const storeCopyWithFallback = async (role: "primary" | "replica") => {
          while (true) {
            const resv = await reserveChunkStorage(storedBuffer.length, {
              ownerId,
              fileId: newFileId.toString(),
              chunkIndex: chunk.index,
              totalChunks: fileNode.chunkCount,
              role,
              excludeBucketIds: excludedBucketIds,
            });
            const newObjectKey = `v1/${crypto.randomBytes(16).toString("hex")}`;
            try {
              await store.put(toBucketRef(resv.bucket), newObjectKey, storedBuffer, sha256B64);
              await commitChunkStorage(resv.bucket._id, storedBuffer.length);
              const createdCopy: ChunkCopy = {
                bucketId: resv.bucket._id,
                objectKey: newObjectKey,
                slot: resv.slot,
                role,
                sha256: sha256Hex,
                state: "ok",
                verifiedAt: new Date(),
              };
              currentChunkPending.push({
                copy: createdCopy,
                cipherSize: storedBuffer.length,
                nonce,
                index: chunk.index,
                plainSize: chunk.plainSize,
              });
              newCopies.push(createdCopy);
              excludedBucketIds.push(resv.bucket._id.toString());
              return;
            } catch (putErr) {
              await releaseChunkStorage(resv.bucket._id, storedBuffer.length, resv.slot).catch(() => {});
              excludedBucketIds.push(resv.bucket._id.toString());
              lastErr = putErr;
              if (role === "replica") return;
            }
          }
        };

        await storeCopyWithFallback("primary");

        // Preserve replication if source was replicated and another bucket is available
        if (chunk.copies.length > 1) {
          await storeCopyWithFallback("replica").catch(() => {});
        }
        if (newCopies.length < 2) {
          allChunksReplicated = false;
        }

        const insertedChunkId = new ObjectId();
        await chunksCol.insertOne({
          _id: insertedChunkId,
          fileId: newFileId,
          kind: "data",
          index: chunk.index,
          plainSize: chunk.plainSize,
          cipherSize: storedBuffer.length,
          nonce,
          copies: newCopies,
          createdAt: new Date(),
        });
        insertedChunkIds.push(insertedChunkId);
        currentChunkPending = [];
      }

      // Re-verify destination folder still exists before finalizing copied NodeDoc
      let verifiedParent = newParent;
      let verifiedAncs = newAncs;
      if (newParent) {
        const destCheck = await nodesCol.findOne(
          { _id: newParent, ownerId, status: "ready" },
          { projection: { _id: 1, ancestors: 1 } }
        );
        if (!destCheck) {
          verifiedParent = null;
          verifiedAncs = [];
        } else {
          verifiedAncs = [...destCheck.ancestors, destCheck._id];
        }
      }

      let committedName = finalName;
      for (let attempt = 0; attempt < 3; attempt++) {
        const newNode: NodeDoc = {
          _id: newFileId,
          ownerId,
          type: "file",
          name: committedName,
          nameLower: committedName.toLowerCase(),
          parentId: verifiedParent,
          ancestors: verifiedAncs,
          status: "ready",
          size: fileNode.size,
          mime: fileNode.mime,
          category: fileNode.category,
          crypto: newCrypto,
          chunkCount: fileNode.chunkCount,
          protection:
            fileNode.protection === "replicated" && allChunksReplicated ? "replicated" : "standard",
          health: fileNode.health,
          ...(fileNode.thumbnail ? { thumbnail: fileNode.thumbnail } : {}),
          viewCount: 0,
          downloadCount: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          lastAccessedAt: new Date(),
          digest: fileNode.digest,
        };
        try {
          await nodesCol.insertOne(newNode);
          return newNode;
        } catch (insErr: unknown) {
          if ((insErr as { code?: number } | null)?.code === 11000 && attempt < 2) {
            const sibs = await nodesCol
              .find({ ownerId, parentId: verifiedParent, status: { $in: ["uploading", "ready"] } })
              .project({ nameLower: 1 })
              .toArray();
            committedName = generateUniqueSuffix(finalName, new Set(sibs.map((s) => s.nameLower)));
            continue;
          }
          throw insErr;
        }
      }
      throw new ConflictError("Copy naming conflict");
    } catch (err) {
      // Roll back per chunk in batch without ever leaving an already-deleted chunk doc to be double-freed
      let hasFailedDeletes = false;
      if (insertedChunkIds.length > 0) {
        const insertedDocs = await chunksCol.find({ _id: { $in: insertedChunkIds } }).toArray();
        const batchRes = await deleteChunksBatch(insertedDocs);
        if (batchRes.failedChunkCount > 0) hasFailedDeletes = true;
      }
      if (currentChunkPending.length > 0) {
        const failedCopies: ChunkCopy[] = [];
        for (const pending of currentChunkPending) {
          const ok = await deleteStoredCopyOrQueueOrphan({
            bucketId: pending.copy.bucketId,
            objectKey: pending.copy.objectKey,
            cipherSize: pending.cipherSize,
            slot: pending.copy.slot,
          });
          if (!ok) failedCopies.push(pending.copy);
        }
        if (failedCopies.length > 0) {
          hasFailedDeletes = true;
        }
      }
      if (hasFailedDeletes) {
        await nodesCol
          .insertOne({
            _id: newFileId,
            ownerId,
            type: "file",
            name: finalName,
            nameLower: finalName.toLowerCase(),
            parentId: newParent,
            ancestors: newAncs,
            status: "deleting",
            size: fileNode.size,
            mime: fileNode.mime,
            category: fileNode.category,
            crypto: newCrypto,
            chunkCount: fileNode.chunkCount,
            protection: fileNode.protection,
            health: fileNode.health,
            createdAt: new Date(),
            updatedAt: new Date(),
            lastAccessedAt: new Date(),
          })
          .catch(() => {});
      }
      throw err;
    }
  };

  if (sourceNode.type === "file") {
    return await copySingleFile(sourceNode, destParentId, destAncestors);
  }

  // Copying a Folder:
  const siblings = await nodesCol
    .find({ ownerId, parentId: destParentId, status: "ready" })
    .project({ nameLower: 1 })
    .toArray();
  const existingNames = new Set(siblings.map((s) => s.nameLower));
  const newFolderName = generateUniqueSuffix(sourceNode.name, existingNames);
  const newFolderId = new ObjectId();

  const newRootFolder: NodeDoc = {
    _id: newFolderId,
    ownerId,
    type: "folder",
    name: newFolderName,
    nameLower: newFolderName.toLowerCase(),
    parentId: destParentId,
    ancestors: destAncestors,
    status: "ready",
    size: 0,
    mime: "application/x-directory",
    category: "folder",
    chunkCount: 0,
    protection: sourceNode.protection,
    health: "ok",
    createdAt: new Date(),
    updatedAt: new Date(),
    lastAccessedAt: new Date(),
  };
  await nodesCol.insertOne(newRootFolder);

  const createdNodes: Array<{ _id: ObjectId; type: "file" | "folder" }> = [
    { _id: newFolderId, type: "folder" },
  ];

  const folderIdMap = new Map<string, ObjectId>();
  folderIdMap.set(sourceNode._id.toString(), newFolderId);

  // Topological depth sort guarantees every subfolder maps before its descendants
  const descendants = await nodesCol
    .find({ ancestors: sourceNode._id, ownerId: sourceNode.ownerId, status: "ready" })
    .toArray();
  descendants.sort((a, b) => a.ancestors.length - b.ancestors.length);

  try {
    for (const desc of descendants) {
      const parentOldIdStr = desc.parentId ? desc.parentId.toString() : "";
      const parentNewId = folderIdMap.get(parentOldIdStr) || newFolderId;

      const relativeAncestors = desc.ancestors.slice(sourceNode.ancestors.length + 1);
      const mappedRelative = relativeAncestors.map((a) => folderIdMap.get(a.toString()) || a);
      const newDescAncestors = [...destAncestors, newFolderId, ...mappedRelative];

      if (desc.type === "folder") {
        const childFolderId = new ObjectId();
        folderIdMap.set(desc._id.toString(), childFolderId);
        await nodesCol.insertOne({
          _id: childFolderId,
          ownerId,
          type: "folder",
          name: desc.name,
          nameLower: desc.nameLower,
          parentId: parentNewId,
          ancestors: newDescAncestors,
          status: "ready",
          size: 0,
          mime: "application/x-directory",
          category: "folder",
          chunkCount: 0,
          protection: desc.protection,
          health: "ok",
          createdAt: new Date(),
          updatedAt: new Date(),
          lastAccessedAt: new Date(),
        });
        createdNodes.push({ _id: childFolderId, type: "folder" });
      } else {
        const copiedFile = await copySingleFile(desc, parentNewId, newDescAncestors, desc.name);
        createdNodes.push({ _id: copiedFile._id, type: "file" });
      }
    }
  } catch (err) {
    // Roll back partially copied folder & children so failed copies do not leave half-copied trees
    await purgeNodesPermanently(createdNodes).catch(() => {});
    throw err;
  }

  return newRootFolder;
}

export interface EffectiveDownloadInfo {
  effective: boolean;
  inherited: boolean;
}

/**
 * Resolves effective download restriction for a batch of nodes in a single ancestor lookup query.
 * Nearest explicit boolean (`node.downloadRestricted` or nearest ancestor) wins; unset inherits.
 */
export async function resolveEffectiveDownloadRestrictedMap(
  nodes: NodeDoc[]
): Promise<Map<string, EffectiveDownloadInfo>> {
  const result = new Map<string, EffectiveDownloadInfo>();
  if (nodes.length === 0) return result;

  const nodeMap = new Map<string, NodeDoc>();
  const missingAncestorIds = new Map<string, ObjectId>();

  for (const n of nodes) {
    nodeMap.set(n._id.toString(), n);
  }

  for (const n of nodes) {
    if (typeof n.downloadRestricted === "boolean") continue;
    for (const ancId of n.ancestors || []) {
      const idStr = ancId.toString();
      if (!nodeMap.has(idStr) && !missingAncestorIds.has(idStr)) {
        missingAncestorIds.set(idStr, ancId);
      }
    }
  }

  if (missingAncestorIds.size > 0) {
    const nodesCol = await collections.nodes();
    const ancDocs = await nodesCol
      .find({ _id: { $in: Array.from(missingAncestorIds.values()) } })
      .project<Pick<NodeDoc, "_id" | "downloadRestricted">>({ _id: 1, downloadRestricted: 1 })
      .toArray();
    for (const a of ancDocs) {
      nodeMap.set(a._id.toString(), a as NodeDoc);
    }
  }

  for (const n of nodes) {
    if (typeof n.downloadRestricted === "boolean") {
      result.set(n._id.toString(), {
        effective: n.downloadRestricted,
        inherited: false,
      });
      continue;
    }

    let inheritedEffective = false;
    let foundExplicitAncestor = false;
    const ancs = n.ancestors || [];
    for (let i = ancs.length - 1; i >= 0; i--) {
      const anc = nodeMap.get(ancs[i].toString());
      if (anc && typeof anc.downloadRestricted === "boolean") {
        inheritedEffective = anc.downloadRestricted;
        foundExplicitAncestor = true;
        break;
      }
    }

    result.set(n._id.toString(), {
      effective: inheritedEffective,
      inherited: foundExplicitAncestor && inheritedEffective,
    });
  }

  return result;
}

export async function isNodeDownloadRestrictedEffective(node: NodeDoc): Promise<boolean> {
  if (typeof node.downloadRestricted === "boolean") {
    return node.downloadRestricted;
  }
  const map = await resolveEffectiveDownloadRestrictedMap([node]);
  return Boolean(map.get(node._id.toString())?.effective);
}

/**
 * Resolves per-item download permission inside a share context:
 * - Share's root node obeys share.allowDownload && !effectiveNodeRestricted
 * - Descendants inside a shared folder inherit restriction from folder/share,
 *   unless explicitly overridden to `downloadRestricted: false` (Can Download).
 */
export async function resolveShareChildrenDownloadMap(
  nodes: NodeDoc[],
  share: { nodeId: ObjectId; allowDownload: boolean }
): Promise<Map<string, { allowed: boolean; effectiveRestricted: boolean }>> {
  const result = new Map<string, { allowed: boolean; effectiveRestricted: boolean }>();
  if (nodes.length === 0) return result;

  const nodeMap = new Map<string, NodeDoc>();
  const missingIds = new Map<string, ObjectId>();
  const shareRootStr = share.nodeId.toString();

  for (const n of nodes) {
    nodeMap.set(n._id.toString(), n);
  }
  if (!nodeMap.has(shareRootStr)) {
    missingIds.set(shareRootStr, share.nodeId);
  }
  for (const n of nodes) {
    for (const ancId of n.ancestors || []) {
      const idStr = ancId.toString();
      if (!nodeMap.has(idStr) && !missingIds.has(idStr)) {
        missingIds.set(idStr, ancId);
      }
    }
  }

  if (missingIds.size > 0) {
    const nodesCol = await collections.nodes();
    const ancDocs = await nodesCol
      .find({ _id: { $in: Array.from(missingIds.values()) } })
      .project<Pick<NodeDoc, "_id" | "downloadRestricted">>({ _id: 1, downloadRestricted: 1 })
      .toArray();
    for (const a of ancDocs) {
      nodeMap.set(a._id.toString(), a as NodeDoc);
    }
  }

  for (const n of nodes) {
    const isRoot = n._id.toString() === shareRootStr;

    if (isRoot) {
      // Single-file or root-folder share: explicit restriction or share restriction blocks download
      let nodeEffective: boolean | undefined =
        typeof n.downloadRestricted === "boolean" ? n.downloadRestricted : undefined;
      if (nodeEffective === undefined) {
        const ancs = n.ancestors || [];
        for (let i = ancs.length - 1; i >= 0; i--) {
          const anc = nodeMap.get(ancs[i].toString());
          if (anc && typeof anc.downloadRestricted === "boolean") {
            nodeEffective = anc.downloadRestricted;
            break;
          }
        }
      }
      const blocked = share.allowDownload === false || nodeEffective === true;
      result.set(n._id.toString(), { allowed: !blocked, effectiveRestricted: blocked });
      continue;
    }

    // Descendant of a shared folder: explicit value on node wins first
    if (typeof n.downloadRestricted === "boolean") {
      result.set(n._id.toString(), {
        allowed: !n.downloadRestricted,
        effectiveRestricted: n.downloadRestricted,
      });
      continue;
    }

    // Walk up ancestors from nearest to furthest
    let decided = false;
    let reachedShareRoot = false;
    const ancs = n.ancestors || [];
    for (let i = ancs.length - 1; i >= 0; i--) {
      const ancIdStr = ancs[i].toString();
      const anc = nodeMap.get(ancIdStr);

      if (ancIdStr === shareRootStr) {
        reachedShareRoot = true;
        if (share.allowDownload === false) {
          result.set(n._id.toString(), { allowed: false, effectiveRestricted: true });
          decided = true;
          break;
        }
        if (anc && typeof anc.downloadRestricted === "boolean") {
          result.set(n._id.toString(), {
            allowed: !anc.downloadRestricted,
            effectiveRestricted: anc.downloadRestricted,
          });
          decided = true;
          break;
        }
      } else if (!reachedShareRoot) {
        if (anc && typeof anc.downloadRestricted === "boolean") {
          result.set(n._id.toString(), {
            allowed: !anc.downloadRestricted,
            effectiveRestricted: anc.downloadRestricted,
          });
          decided = true;
          break;
        }
      } else if (anc && typeof anc.downloadRestricted === "boolean") {
        result.set(n._id.toString(), {
          allowed: !anc.downloadRestricted,
          effectiveRestricted: anc.downloadRestricted,
        });
        decided = true;
        break;
      }
    }

    if (!decided) {
      const blocked = share.allowDownload === false;
      result.set(n._id.toString(), { allowed: !blocked, effectiveRestricted: blocked });
    }
  }

  return result;
}

export async function resolveShareNodeDownloadAllowed(
  node: NodeDoc,
  share: { nodeId: ObjectId; allowDownload: boolean }
): Promise<{ allowed: boolean; effectiveRestricted: boolean }> {
  const map = await resolveShareChildrenDownloadMap([node], share);
  return map.get(node._id.toString()) || {
    allowed: share.allowDownload !== false,
    effectiveRestricted: share.allowDownload === false,
  };
}

/**
 * Sets download restriction on a node. When applied to a folder, resets descendant
 * explicit overrides so all contents inside default to the folder's policy.
 */
export async function setNodeDownloadRestricted(
  nodeId: ObjectId,
  downloadRestricted: boolean | null
): Promise<NodeDoc> {
  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: nodeId });
  if (!node) throw new NotFoundError("Item not found");

  const now = new Date();
  if (downloadRestricted === null) {
    await nodesCol.updateOne(
      { _id: nodeId },
      { $unset: { downloadRestricted: "" }, $set: { updatedAt: now } }
    );
  } else {
    await nodesCol.updateOne(
      { _id: nodeId },
      { $set: { downloadRestricted, updatedAt: now } }
    );
  }

  if (node.type === "folder") {
    await nodesCol.updateMany(
      { ancestors: nodeId },
      { $unset: { downloadRestricted: "" }, $set: { updatedAt: now } }
    );
  }

  const updated = await nodesCol.findOne({ _id: nodeId });
  return updated!;
}

/**
 * Authorizes user access to a node via ownership or active share link.
 */
export async function authorizeNodeViewOrShareAccess(
  user: { _id: ObjectId; role: "owner" | "admin" | "member"; email: string },
  node: NodeDoc,
  action: "view" | "download"
): Promise<{ isAuthorizedViaShare: boolean; shareAllowDownload: boolean }> {
  try {
    authorize(
      { type: "user", id: user._id, role: user.role, email: user.email },
      action,
      node
    );
    return { isAuthorizedViaShare: false, shareAllowDownload: true };
  } catch (e) {
    const sharesCol = await collections.shares();
    const emailLower = user.email.toLowerCase();
    const nodeIdsToCheck = [node._id, ...(node.ancestors || [])];
    const candidateShares = await sharesCol
      .find({
        nodeId: { $in: nodeIdsToCheck },
        ...buildActiveShareMongoFilter(),
        $or: [
          { email: emailLower },
          { email: { $regex: new RegExp(`^${escapeRegex(emailLower)}$`, "i") } },
          { accessedUserIds: user._id },
        ],
      })
      .toArray();

    const validShare = candidateShares.find((s) => isShareCurrentlyActive(s));
    if (!validShare) {
      throw e;
    }

    const { allowed } = await resolveShareNodeDownloadAllowed(node, validShare);
    return { isAuthorizedViaShare: true, shareAllowDownload: allowed };
  }
}

export async function listUserBucketsFormatted(
  userId: ObjectId,
  role: string,
  showAll: boolean = false
) {
  const bucketsCol = await collections.buckets();
  const isSystemAdmin = role === "admin" || role === "owner";
  const query: Record<string, unknown> =
    showAll && isSystemAdmin
      ? {}
      : {
          $or: [
            { ownerId: userId },
            ...(isSystemAdmin ? [{ ownerId: { $exists: false } }, { ownerId: null }] : []),
          ],
        };

  const buckets = await bucketsCol.find(query).sort({ createdAt: 1 }).toArray();
  return buckets.map((b) => ({
    id: b._id.toString(),
    label: b.label,
    cloudAccountId: b.cloudAccountId,
    cloudAccountAlias: b.cloudAccountAlias,
    bucketName: b.bucketName,
    endpoint: b.endpoint,
    capacityBytes: b.capacityBytes,
    usedBytes: b.usedBytes,
    reservedBytes: b.reservedBytes,
    status: b.status,
    nextSlot: b.nextSlot,
    lastProbeAt: b.lastProbeAt,
    lastProbeOk: b.lastProbeOk,
    lastProbeMs: b.lastProbeMs,
    createdAt: b.createdAt,
  }));
}

/**
 * Atomically increments viewCount or downloadCount on a ready file node only (never folders).
 */
export async function incrementFileTransferStat(
  nodeId: ObjectId,
  kind: "view" | "download"
): Promise<{ viewCount: number; downloadCount: number } | null> {
  const nodesCol = await collections.nodes();
  const incDoc = kind === "download" ? { downloadCount: 1 } : { viewCount: 1 };
  const updated = await nodesCol.findOneAndUpdate(
    { _id: nodeId, type: "file", status: "ready" },
    {
      $inc: incDoc,
      $set: { lastAccessedAt: new Date() },
    },
    {
      returnDocument: "after",
      projection: { viewCount: 1, downloadCount: 1 },
    }
  );
  if (!updated) return null;
  return {
    viewCount: updated.viewCount ?? 0,
    downloadCount: updated.downloadCount ?? 0,
  };
}
