import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById, renameNode, moveNode } from "@/lib/nodes/repo";
import { collections } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";
import { formatBytes, formatDate } from "@/lib/utils";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const node = await getNodeById(id);
    if (!node) throw new NotFoundError("Item not found");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "view",
      node
    );

    const starsCol = await collections.stars();
    const star = await starsCol.findOne({ userId: auth.user._id, nodeId: node._id });

    return okResponse({
      node: {
        id: node._id.toString(),
        name: node.name,
        type: node.type,
        size: node.size,
        sizeFormatted: node.type === "folder" ? "" : formatBytes(node.size),
        mime: node.mime,
        category: node.category,
        parentId: node.parentId ? node.parentId.toString() : null,
        ancestors: node.ancestors.map((a) => a.toString()),
        status: node.status,
        health: node.health,
        protection: node.protection,
        chunkCount: node.chunkCount,
        digest: node.digest,
        isStarred: Boolean(star),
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
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const nodeId = new ObjectId(id);
    const node = await getNodeById(nodeId);
    if (!node) throw new NotFoundError("Item not found");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "rename",
      node
    );

    const body = await req.json();
    const { name, parentId, isStarred } = patchSchema.parse(body);

    let updatedNode = node;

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

    if (parentId !== undefined) {
      const targetParentId = parentId && parentId !== "null" && parentId !== "root"
        ? new ObjectId(parentId)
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
    const nodeId = new ObjectId(id);
    const node = await getNodeById(nodeId);
    if (!node) throw new NotFoundError("Item not found");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "delete",
      node
    );

    const nodesCol = await collections.nodes();
    // Set status deleting so GC worker frees chunks and objects
    await nodesCol.updateOne(
      { _id: nodeId },
      { $set: { status: "deleting", updatedAt: new Date() } }
    );

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "node_permanent_delete",
      nodeId,
      outcome: "ok",
    });

    return okResponse({ message: "Item queued for permanent deletion" });
  } catch (err) {
    return errorResponse(err);
  }
}
