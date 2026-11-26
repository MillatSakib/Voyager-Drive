import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById, copyNode, resolveEffectiveDownloadRestrictedMap } from "@/lib/nodes/repo";
import { collections, requireObjectId } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError, BadRequestError } from "@/lib/http";
import { formatBytes, formatDate } from "@/lib/utils";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const copySchema = z.object({
  targetParentId: z.string().nullable().optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const nodeId = requireObjectId(id, () => new NotFoundError("Item not found"));
    const node = await getNodeById(nodeId);
    if (!node) throw new NotFoundError("Item not found");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "view",
      node
    );

    let targetParentId: ObjectId | null | undefined = undefined;
    const rawBody = await req.text().catch(() => "");
    if (rawBody.trim().length > 0) {
      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawBody);
      } catch {
        throw new BadRequestError("Invalid JSON request body");
      }
      const parsed = copySchema.parse(jsonBody);
      if (parsed.targetParentId !== undefined) {
        targetParentId =
          parsed.targetParentId &&
          parsed.targetParentId !== "null" &&
          parsed.targetParentId !== "root"
            ? requireObjectId(
                parsed.targetParentId,
                () => new BadRequestError("Invalid target folder ID")
              )
            : null;
      }
    }

    const copiedNode = await copyNode(nodeId, auth.user._id, targetParentId);

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "node_copy",
      nodeId: copiedNode._id,
      outcome: "ok",
      meta: {
        sourceNodeId: nodeId.toString(),
        targetParentId: targetParentId ? targetParentId.toString() : null,
      },
    });

    const createdDocs = [copiedNode];
    if (copiedNode.type === "folder") {
      const nodesCol = await collections.nodes();
      const descendants = await nodesCol
        .find({ ancestors: copiedNode._id, ownerId: auth.user._id, status: "ready" })
        .toArray();
      createdDocs.push(...descendants);
    }
    const restrictionMap = await resolveEffectiveDownloadRestrictedMap(createdDocs);
    const copiedNodes = createdDocs.map((n) => {
      const restriction = restrictionMap.get(n._id.toString());
      return {
        id: n._id.toString(),
        name: n.name,
        type: n.type,
        size: n.size,
        sizeFormatted: n.type === "folder" ? "" : formatBytes(n.size),
        mime: n.mime,
        category: n.category,
        parentId: n.parentId ? n.parentId.toString() : null,
        ancestors: n.ancestors.map((a) => a.toString()),
        status: n.status,
        health: n.health,
        protection: n.protection,
        isStarred: false,
        downloadRestricted: Boolean(restriction?.effective),
        downloadRestrictedInherited: Boolean(restriction?.inherited),
        ownDownloadRestricted: null,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        updatedAtFormatted: formatDate(n.updatedAt),
        lastAccessedAt: n.lastAccessedAt,
      };
    });

    return okResponse({
      node: copiedNodes[0],
      copiedNodes,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
