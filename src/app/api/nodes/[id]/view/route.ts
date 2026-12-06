import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import {
  getNodeById,
  authorizeNodeViewOrShareAccess,
  incrementFileTransferStat,
} from "@/lib/nodes/repo";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req, { touchMinIntervalMs: 30_000 });
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      throw new NotFoundError("Item not found");
    }

    const node = await getNodeById(id);
    if (!node || node.status !== "ready") {
      throw new NotFoundError("Item not found");
    }

    await authorizeNodeViewOrShareAccess(auth.user, node, "view");

    // Folders are never counted as file views
    if (node.type !== "file") {
      return okResponse({ counted: false });
    }

    const stats = await incrementFileTransferStat(node._id, "view");

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "view",
      nodeId: node._id,
      outcome: "ok",
      meta: { name: node.name, size: node.size },
    });

    return okResponse({
      counted: true,
      viewCount: stats?.viewCount ?? (node.viewCount ?? 0) + 1,
      downloadCount: stats?.downloadCount ?? (node.downloadCount ?? 0),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
