import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { completeUpload } from "@/lib/storage/pipeline";
import { isNodeDownloadRestrictedEffective } from "@/lib/nodes/repo";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";
import { formatBytes, formatDate } from "@/lib/utils";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const body = (await req.json().catch(() => null)) as { thumbnail?: unknown } | null;
    const node = await completeUpload(id, auth.user._id, {
      thumbnail: body && typeof body === "object" ? body.thumbnail : undefined,
    });

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "upload_complete",
      nodeId: node._id,
      outcome: "ok",
      meta: { name: node.name, size: node.size, digest: node.digest },
    });

    const downloadRestricted = await isNodeDownloadRestrictedEffective(node);

    return okResponse({
      node: {
        id: node._id.toString(),
        name: node.name,
        type: node.type,
        size: node.size,
        sizeFormatted: formatBytes(node.size),
        mime: node.mime,
        category: node.category,
        parentId: node.parentId ? node.parentId.toString() : null,
        ancestors: node.ancestors.map((a) => a.toString()),
        digest: node.digest,
        status: node.status,
        health: node.health,
        protection: node.protection,
        isStarred: false,
        thumbnail: node.thumbnail,
        viewCount: node.viewCount ?? 0,
        downloadCount: node.downloadCount ?? 0,
        downloadRestricted,
        downloadRestrictedInherited: downloadRestricted,
        ownDownloadRestricted: null,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
        updatedAtFormatted: formatDate(node.updatedAt),
        lastAccessedAt: node.lastAccessedAt,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
