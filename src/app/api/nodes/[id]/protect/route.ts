import { NextRequest } from "next/server";
import { requireObjectId } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { replicateNode } from "@/lib/storage/heal";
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
    const nodeId = requireObjectId(id, () => new NotFoundError("File not found"));

    await replicateNode(nodeId, auth.user._id);

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "node_protect_replicate",
      nodeId,
      outcome: "ok",
    });

    return okResponse({ message: "File replication completed", protection: "replicated" });
  } catch (err) {
    return errorResponse(err);
  }
}
