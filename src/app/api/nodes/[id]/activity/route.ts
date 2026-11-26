import { NextRequest } from "next/server";
import { collections, requireObjectId } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { getNodeById } from "@/lib/nodes/repo";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";
import { formatDate } from "@/lib/utils";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const nodeId = requireObjectId(id, () => new NotFoundError("Item not found"));
    const node = await getNodeById(nodeId);
    if (!node || !node.ownerId.equals(auth.user._id)) {
      throw new NotFoundError("Item not found");
    }

    const auditCol = await collections.auditLogs();
    const logs = await auditCol
      .find({ nodeId })
      .sort({ ts: -1 })
      .limit(50)
      .toArray();

    const formatted = logs.map((l) => ({
      id: l._id.toString(),
      ts: l.ts,
      formattedTime: formatDate(l.ts),
      action: l.action,
      actor: l.actor.email || l.actor.type,
      outcome: l.outcome,
    }));

    return okResponse({ activity: formatted });
  } catch (err) {
    return errorResponse(err);
  }
}
