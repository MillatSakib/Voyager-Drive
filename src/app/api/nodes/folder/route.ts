import { NextRequest } from "next/server";
import { z } from "zod";
import { requireObjectId } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { createFolderNode, isNodeDownloadRestrictedEffective } from "@/lib/nodes/repo";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";
import { formatDate } from "@/lib/utils";

const createFolderSchema = z.object({
  name: z.string().min(1).max(255),
  parentId: z.string().nullable().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const body = await req.json();
    const { name, parentId } = createFolderSchema.parse(body);

    const parentObjectId = parentId && parentId !== "null" && parentId !== "root"
      ? requireObjectId(parentId, () => new BadRequestError("Invalid parent folder ID"))
      : null;

    const folder = await createFolderNode(auth.user._id, name, parentObjectId);

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "folder_create",
      nodeId: folder._id,
      outcome: "ok",
      meta: { name: folder.name },
    });

    const downloadRestricted = await isNodeDownloadRestrictedEffective(folder);

    return okResponse({
      folder: {
        id: folder._id.toString(),
        name: folder.name,
        type: folder.type,
        size: 0,
        sizeFormatted: "",
        mime: folder.mime,
        category: folder.category,
        parentId: folder.parentId ? folder.parentId.toString() : null,
        ancestors: folder.ancestors.map((a) => a.toString()),
        status: folder.status,
        health: folder.health,
        protection: folder.protection,
        isStarred: false,
        downloadRestricted,
        downloadRestrictedInherited: downloadRestricted,
        ownDownloadRestricted: null,
        createdAt: folder.createdAt,
        updatedAt: folder.updatedAt,
        updatedAtFormatted: formatDate(folder.updatedAt),
        lastAccessedAt: folder.lastAccessedAt,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
