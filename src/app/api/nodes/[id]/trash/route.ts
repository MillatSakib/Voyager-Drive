import { NextRequest } from "next/server";
import { requireObjectId } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById, trashNode } from "@/lib/nodes/repo";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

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
    const nodeId = requireObjectId(id, () => new NotFoundError("Item not found"));
    const node = await getNodeById(nodeId);
    if (!node) throw new NotFoundError("Item not found");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "trash",
      node
    );

    await trashNode(nodeId, auth.user._id);

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "node_trash",
      nodeId,
      outcome: "ok",
    });

    return okResponse({ message: "Item moved to trash" });
  } catch (err) {
    return errorResponse(err);
  }
}
