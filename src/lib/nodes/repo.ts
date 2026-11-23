import { ObjectId } from "mongodb";
import { collections, NodeDoc, StarDoc } from "../db";
import { sanitizeNodeName, generateUniqueSuffix } from "./names";
import { NotFoundError, BadRequestError, ConflictError } from "../http";
import { getFileCategory } from "../utils";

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
    query.category = filter.category;
  }

  // Sort
  let sortDoc: any = { type: 1, nameLower: 1 }; // Folders first, then alphabetical by default
  if (filter.sort === "name_desc") sortDoc = { type: 1, nameLower: -1 };
  if (filter.sort === "date_desc") sortDoc = { type: 1, updatedAt: -1 };
  if (filter.sort === "date_asc") sortDoc = { type: 1, updatedAt: 1 };
  if (filter.sort === "size_desc") sortDoc = { type: 1, size: -1 };
  if (filter.sort === "size_asc") sortDoc = { type: 1, size: 1 };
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
    const descendants = await nodesCol.find({ ancestors: nodeId }).toArray();
    for (const desc of descendants) {
      // Replace prefix of ancestors
      const relativeAncestors = desc.ancestors.slice(oldAncestors.length + 1);
      const updatedDescAncestors = [...newAncestors, nodeId, ...relativeAncestors];
      await nodesCol.updateOne({ _id: desc._id }, { $set: { ancestors: updatedDescAncestors } });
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
    { _id: nodeId },
    { $set: { status: "trashed", trashedAt: now, trashRootId: nodeId } }
  );

  // If folder, mark all descendants as trashed
  if (node.type === "folder") {
    await nodesCol.updateMany(
      { ancestors: nodeId, status: "ready" },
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
    const parentNode = await nodesCol.findOne({ _id: targetParentId, status: "ready" });
    if (!parentNode) {
      targetParentId = null;
      targetAncestors = [];
    } else {
      targetAncestors = [...parentNode.ancestors, targetParentId];
    }
  }

  await nodesCol.updateOne(
    { _id: nodeId },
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
      { trashRootId: nodeId },
      { $set: { status: "ready", trashedAt: null, trashRootId: null } }
    );
  }
}
