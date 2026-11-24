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
  freeCommittedChunkStorage,
} from "../storage/allocator";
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

  // Ensure unique name within parent folder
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

  await nodesCol.insertOne(folder);
  return folder;
}

export async function renameNode(nodeId: ObjectId, ownerId: ObjectId, newName: string): Promise<NodeDoc> {
  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: nodeId, ownerId });
  if (!node) throw new NotFoundError("Item not found");

  const safeName = sanitizeNodeName(newName);
  if (safeName.toLowerCase() === node.nameLower) {
    if (safeName !== node.name) {
      await nodesCol.updateOne({ _id: nodeId }, { $set: { name: safeName, updatedAt: new Date() } });
      node.name = safeName;
    }
    return node;
  }

  // Ensure unique name in parent folder
  const siblings = await nodesCol
    .find({ _id: { $ne: nodeId }, ownerId, parentId: node.parentId, status: { $in: ["uploading", "ready"] } })
    .project({ nameLower: 1 })
    .toArray();
  const existingNames = new Set(siblings.map((s) => s.nameLower));
  const uniqueName = generateUniqueSuffix(safeName, existingNames);

  await nodesCol.updateOne(
    { _id: nodeId },
    { $set: { name: uniqueName, nameLower: uniqueName.toLowerCase(), updatedAt: new Date() } }
  );

  node.name = uniqueName;
  node.nameLower = uniqueName.toLowerCase();
  return node;
}

export async function moveNode(
  nodeId: ObjectId,
  ownerId: ObjectId,
  newParentId: ObjectId | null
): Promise<NodeDoc> {
  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: nodeId, ownerId });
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

  // Update target node
  await nodesCol.updateOne(
    { _id: nodeId },
    { $set: { parentId: newParentId, ancestors: newAncestors, updatedAt: new Date() } }
  );

  // If node is a folder, update ancestors for all descendants atomically
  if (node.type === "folder") {
    const descendants = await nodesCol.find({ ancestors: nodeId, ownerId }).toArray();
    for (const desc of descendants) {
      // Replace prefix of ancestors
      const relativeAncestors = desc.ancestors.slice(oldAncestors.length + 1);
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
  const node = await nodesCol.findOne({ _id: nodeId, ownerId });
  if (!node) throw new NotFoundError("Item not found");

  const now = new Date();
  await nodesCol.updateOne(
    { _id: nodeId, ownerId },
    { $set: { status: "trashed", trashedAt: now, trashRootId: nodeId } }
  );

  // If folder, mark all descendants as trashed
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

  await nodesCol.updateOne(
    { _id: nodeId, ownerId },
    {
      $set: {
        status: "ready",
        trashedAt: null,
        trashRootId: null,
        parentId: targetParentId,
        ancestors: targetAncestors,
      },
    }
  );

  // Restore descendants
  if (node.type === "folder") {
    await nodesCol.updateMany(
      { trashRootId: nodeId, ownerId },
      { $set: { status: "ready", trashedAt: null, trashRootId: null } }
    );
  }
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

  const allNodeIds: ObjectId[] = [node._id];
  if (node.type === "folder") {
    const descQuery: any = { ancestors: nodeId };
    if (ownerId) descQuery.ownerId = ownerId;
    const descendants = await nodesCol.find(descQuery).project({ _id: 1 }).toArray();
    for (const d of descendants) {
      allNodeIds.push(d._id);
    }
  }

  // 1. Permanently delete all shares & share sessions
  const sharesCol = await collections.shares();
  const shareSessionsCol = await collections.shareSessions();
  const shares = await sharesCol.find({ nodeId: { $in: allNodeIds } }).project({ _id: 1 }).toArray();
  const shareIds = shares.map((s) => s._id);
  if (shareIds.length > 0) {
    await shareSessionsCol.deleteMany({ shareId: { $in: shareIds } });
    await sharesCol.deleteMany({ _id: { $in: shareIds } });
  }

  // 2. Delete all stars
  const starsCol = await collections.stars();
  await starsCol.deleteMany({ nodeId: { $in: allNodeIds } });

  // 3. Delete physical chunk objects and release bucket capacity
  const chunksCol = await collections.chunks();
  const bucketsCol = await collections.buckets();
  const chunks = await chunksCol.find({ fileId: { $in: allNodeIds } }).toArray();

  const store = getChunkStore();
  for (const chunk of chunks) {
    for (const copy of chunk.copies) {
      try {
        const bucket = await bucketsCol.findOne({ _id: copy.bucketId });
        if (bucket) {
          await store.delete(
            {
              _id: bucket._id.toString(),
              cloudAccountId: bucket.cloudAccountId,
              bucketName: bucket.bucketName,
              endpoint: bucket.endpoint,
              credsEnc: bucket.credsEnc,
            },
            copy.objectKey
          ).catch(() => {});
        }
        await freeCommittedChunkStorage(copy.bucketId, chunk.cipherSize, copy.slot).catch(() => {});
      } catch {}
    }
  }
  await chunksCol.deleteMany({ fileId: { $in: allNodeIds } });

  // 4. Delete pending upload sessions
  const uploadsCol = await collections.uploads();
  await uploadsCol.deleteMany({ nodeId: { $in: allNodeIds } });

  // 5. Delete nodes from database completely
  const delRes = await nodesCol.deleteMany({ _id: { $in: allNodeIds } });

  return { deletedCount: delRes.deletedCount };
}

export async function emptyTrash(ownerId: ObjectId): Promise<{ deletedCount: number }> {
  const nodesCol = await collections.nodes();
  const trashedNodes = await nodesCol
    .find({ ownerId, status: "trashed" })
    .project({ _id: 1 })
    .toArray();

  if (trashedNodes.length === 0) {
    return { deletedCount: 0 };
  }

  const allNodeIds = trashedNodes.map((n) => n._id);

  // 1. Permanently delete all shares & share sessions
  const sharesCol = await collections.shares();
  const shareSessionsCol = await collections.shareSessions();
  const shares = await sharesCol.find({ nodeId: { $in: allNodeIds } }).project({ _id: 1 }).toArray();
  const shareIds = shares.map((s) => s._id);
  if (shareIds.length > 0) {
    await shareSessionsCol.deleteMany({ shareId: { $in: shareIds } });
    await sharesCol.deleteMany({ _id: { $in: shareIds } });
  }

  // 2. Delete all stars
  const starsCol = await collections.stars();
  await starsCol.deleteMany({ nodeId: { $in: allNodeIds } });

  // 3. Delete physical chunk objects and release bucket capacity
  const chunksCol = await collections.chunks();
  const bucketsCol = await collections.buckets();
  const chunks = await chunksCol.find({ fileId: { $in: allNodeIds } }).toArray();

  const store = getChunkStore();
  for (const chunk of chunks) {
    for (const copy of chunk.copies) {
      try {
        const bucket = await bucketsCol.findOne({ _id: copy.bucketId });
        if (bucket) {
          await store.delete(
            {
              _id: bucket._id.toString(),
              cloudAccountId: bucket.cloudAccountId,
              bucketName: bucket.bucketName,
              endpoint: bucket.endpoint,
              credsEnc: bucket.credsEnc,
            },
            copy.objectKey
          ).catch(() => {});
        }
        await freeCommittedChunkStorage(copy.bucketId, chunk.cipherSize, copy.slot).catch(() => {});
      } catch {}
    }
  }
  await chunksCol.deleteMany({ fileId: { $in: allNodeIds } });

  // 4. Delete pending upload sessions
  const uploadsCol = await collections.uploads();
  await uploadsCol.deleteMany({ nodeId: { $in: allNodeIds } });

  // 5. Delete nodes from database completely
  const delRes = await nodesCol.deleteMany({ _id: { $in: allNodeIds } });

  return { deletedCount: delRes.deletedCount };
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
  const shareQuery: any = {
    revokedAt: null,
    $or: [
      { email: emailLower },
      { email: { $regex: new RegExp(`^${escapeRegex(emailLower)}$`, "i") } },
      ...(userId ? [{ accessedUserIds: userId }] : []),
    ],
  };

  const shares = await sharesCol.find(shareQuery).sort({ createdAt: -1 }).toArray();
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

    const committedObjects: Array<{ bucket: any; objectKey: string; cipherSize: number; slot: number }> = [];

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
            sourceCipher = await store.get(
              {
                _id: bucket._id.toString(),
                cloudAccountId: bucket.cloudAccountId,
                bucketName: bucket.bucketName,
                endpoint: bucket.endpoint,
                credsEnc: bucket.credsEnc,
              },
              copy.objectKey
            );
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

        const toBucketRef = (b: any) => ({
          _id: b._id.toString(),
          cloudAccountId: b.cloudAccountId,
          bucketName: b.bucketName,
          endpoint: b.endpoint,
          credsEnc: b.credsEnc,
        });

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
              committedObjects.push({
                bucket: resv.bucket,
                objectKey: newObjectKey,
                cipherSize: storedBuffer.length,
                slot: resv.slot,
              });
              newCopies.push({
                bucketId: resv.bucket._id,
                objectKey: newObjectKey,
                slot: resv.slot,
                role,
                sha256: sha256Hex,
                state: "ok",
                verifiedAt: new Date(),
              });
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

        await chunksCol.insertOne({
          _id: new ObjectId(),
          fileId: newFileId,
          kind: "data",
          index: chunk.index,
          plainSize: chunk.plainSize,
          cipherSize: storedBuffer.length,
          nonce,
          copies: newCopies,
          createdAt: new Date(),
        });
      }
    } catch (err) {
      // Clean up any partial chunks/objects created before failure
      for (const obj of committedObjects) {
        await store
          .delete(
            {
              _id: obj.bucket._id.toString(),
              cloudAccountId: obj.bucket.cloudAccountId,
              bucketName: obj.bucket.bucketName,
              endpoint: obj.bucket.endpoint,
              credsEnc: obj.bucket.credsEnc,
            },
            obj.objectKey
          )
          .catch(() => {});
        await freeCommittedChunkStorage(obj.bucket._id, obj.cipherSize, obj.slot).catch(() => {});
      }
      await chunksCol.deleteMany({ fileId: newFileId }).catch(() => {});
      throw err;
    }

    const newNode: NodeDoc = {
      _id: newFileId,
      ownerId,
      type: "file",
      name: finalName,
      nameLower: finalName.toLowerCase(),
      parentId: newParent,
      ancestors: newAncs,
      status: "ready",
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
      digest: fileNode.digest,
    };
    await nodesCol.insertOne(newNode);
    return newNode;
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

  const folderIdMap = new Map<string, ObjectId>();
  folderIdMap.set(sourceNode._id.toString(), newFolderId);

  const descendants = await nodesCol
    .find({ ancestors: sourceNode._id, ownerId: sourceNode.ownerId, status: "ready" })
    .sort({ ancestors: 1 })
    .toArray();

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
    } else {
      await copySingleFile(desc, parentNewId, newDescAncestors, desc.name);
    }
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
