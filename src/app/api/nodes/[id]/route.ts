import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import {
  getNodeById,
  renameNode,
  moveNode,
  hardDeleteNode,
  isNodeDownloadRestrictedEffective,
  setNodeDownloadRestricted,
} from "@/lib/nodes/repo";
import { collections } from "@/lib/db";
import { buildActiveShareMongoFilter } from "@/lib/shares/repo";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";
import {
  formatBytes,
  formatDate,
  resolveEffectiveMime,
  resolveEffectiveCategory,
} from "@/lib/utils";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new NotFoundError("Item not found");
    const node = await getNodeById(id);
    if (!node) throw new NotFoundError("Item not found");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "view",
      node
    );

    const isOwner = node.ownerId.equals(auth.user._id);
    let canEdit = isOwner;
    if (!isOwner) {
      const sharesCol = await collections.shares();
      const userEmail = auth.user.email.toLowerCase();
      const editShare = await sharesCol.findOne({
        nodeId: { $in: [node._id, ...(node.ancestors || [])] },
        ...buildActiveShareMongoFilter(),
        role: "editor",
        $or: [
          { email: userEmail },
          { accessedUserIds: auth.user._id },
        ],
      });
      if (editShare) canEdit = true;
    }

    const starsCol = await collections.stars();
    const star = await starsCol.findOne({ userId: auth.user._id, nodeId: node._id });

    const nodesCol = await collections.nodes();
    const breadcrumbs: Array<{ id: string | null; name: string }> = [{ id: null, name: "Home" }];
    if (node.ancestors && node.ancestors.length > 0) {
      const ancestorDocs = await nodesCol
        .find({ _id: { $in: node.ancestors } })
        .project({ _id: 1, name: 1 })
        .toArray();
      const ancestorMap = new Map(ancestorDocs.map((a) => [a._id.toString(), a.name]));
      for (const aId of node.ancestors) {
        breadcrumbs.push({
          id: aId.toString(),
          name: ancestorMap.get(aId.toString()) || "Folder",
        });
      }
    }
    if (node.type === "folder") {
      breadcrumbs.push({ id: node._id.toString(), name: node.name });
    }

    const effectiveMime =
      node.type === "folder" ? node.mime : resolveEffectiveMime(node.name, node.mime);
    const effectiveCategory =
      node.type === "folder"
        ? "folder"
        : resolveEffectiveCategory(node.name, effectiveMime, node.category);

    return okResponse({
      node: {
        id: node._id.toString(),
        name: node.name,
        type: node.type,
        size: node.size,
        sizeFormatted: node.type === "folder" ? "" : formatBytes(node.size),
        mime: effectiveMime,
        category: effectiveCategory,
        thumbnail: node.type === "file" ? node.thumbnail : undefined,
        viewCount: node.type === "file" ? (node.viewCount ?? 0) : undefined,
        downloadCount: node.type === "file" ? (node.downloadCount ?? 0) : undefined,
        parentId: node.parentId ? node.parentId.toString() : null,
        ancestors: node.ancestors.map((a) => a.toString()),
        breadcrumbs,
        status: node.status,
        health: node.health,
        protection: node.protection,
        chunkCount: node.chunkCount,
        digest: node.digest,
        isStarred: Boolean(star),
        canEdit: Boolean(canEdit),
        isOwner: Boolean(isOwner),
        downloadRestricted: await isNodeDownloadRestrictedEffective(node),
        ownDownloadRestricted:
          typeof node.downloadRestricted === "boolean" ? node.downloadRestricted : null,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
        updatedAtFormatted: formatDate(node.updatedAt),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

const patchSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  parentId: z.string().nullable().optional(),
  isStarred: z.boolean().optional(),
  downloadRestricted: z.boolean().nullable().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new NotFoundError("Item not found");
    const nodeId = new ObjectId(id);
    const node = await getNodeById(nodeId);
    if (!node) throw new NotFoundError("Item not found");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "rename",
      node
    );

    const body = await req.json();
    const { name, parentId, isStarred, downloadRestricted } = patchSchema.parse(body);

    let updatedNode = node;

    if (downloadRestricted !== undefined) {
      const isSystemAdmin = auth.user.role === "admin" || auth.user.role === "owner";
      const isOwner = node.ownerId.equals(auth.user._id);
      if (!isSystemAdmin && !isOwner) {
        throw new UnauthorizedError("Only administrators or file owner can toggle download restrictions");
      }

      updatedNode = await setNodeDownloadRestricted(nodeId, downloadRestricted);

      await logAudit({
        actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
        action: downloadRestricted ? "node_download_restricted" : "node_download_unrestricted",
        nodeId,
        outcome: "ok",
      });
    }

    if (parentId !== undefined) {
      const targetParentId =
        parentId && parentId !== "null" && parentId !== "root"
          ? (() => {
              if (!ObjectId.isValid(parentId)) throw new NotFoundError("Target folder not found");
              return new ObjectId(parentId);
            })()
          : null;
      updatedNode = await moveNode(nodeId, auth.user._id, targetParentId);
      await logAudit({
        actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
        action: "node_move",
        nodeId,
        outcome: "ok",
        meta: { newParentId: targetParentId?.toString() || null },
      });
    }

    if (name !== undefined) {
      updatedNode = await renameNode(nodeId, auth.user._id, name);
      await logAudit({
        actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
        action: "node_rename",
        nodeId,
        outcome: "ok",
        meta: { newName: updatedNode.name },
      });
    }

    if (isStarred !== undefined) {
      const starsCol = await collections.stars();
      if (isStarred) {
        await starsCol.updateOne(
          { userId: auth.user._id, nodeId },
          { $set: { userId: auth.user._id, nodeId, createdAt: new Date() } },
          { upsert: true }
        );
      } else {
        await starsCol.deleteOne({ userId: auth.user._id, nodeId });
      }
    }

    return okResponse({
      node: {
        id: updatedNode._id.toString(),
        name: updatedNode.name,
        parentId: updatedNode.parentId ? updatedNode.parentId.toString() : null,
        ancestors: updatedNode.ancestors.map((a) => a.toString()),
        downloadRestricted: await isNodeDownloadRestrictedEffective(updatedNode),
        ownDownloadRestricted:
          typeof updatedNode.downloadRestricted === "boolean"
            ? updatedNode.downloadRestricted
            : null,
        updatedAt: updatedNode.updatedAt,
        updatedAtFormatted: formatDate(updatedNode.updatedAt),
        ...(isStarred !== undefined ? { isStarred } : {}),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new NotFoundError("Item not found");
    const nodeId = new ObjectId(id);
    const node = await getNodeById(nodeId);
    if (!node) throw new NotFoundError("Item not found");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "delete",
      node
    );

    const isSystemAdmin = auth.user.role === "admin" || auth.user.role === "owner";
    await hardDeleteNode(nodeId, isSystemAdmin ? undefined : auth.user._id);

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "node_permanent_delete",
      nodeId,
      outcome: "ok",
    });

    return okResponse({ message: "Item permanently deleted from database and storage" });
  } catch (err) {
    return errorResponse(err);
  }
}
