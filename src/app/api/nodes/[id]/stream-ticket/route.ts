import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { getNodeById, authorizeNodeViewOrShareAccess } from "@/lib/nodes/repo";
import { issueStreamTicket } from "@/lib/stream/protect";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req, { touchMinIntervalMs: 30_000 });
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const node = await getNodeById(id);
    if (!node || node.type !== "file" || node.status !== "ready") {
      throw new NotFoundError("File not found");
    }

    await authorizeNodeViewOrShareAccess(auth.user, node, "view");

    const ticket = issueStreamTicket({
      nodeId: node._id.toString(),
      principalKey: `u:${auth.user._id.toString()}`,
      ua: req.headers.get("user-agent"),
    });

    return okResponse({ ticket });
  } catch (err) {
    return errorResponse(err);
  }
}
