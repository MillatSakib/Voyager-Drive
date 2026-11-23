import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { replicateNode } from "@/lib/storage/heal";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const nodeId = new ObjectId(id);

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
