import { NextRequest } from "next/server";
import { collections } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById } from "@/lib/nodes/repo";
import { escapeRegex } from "@/lib/utils";
import { issueStreamTicket } from "@/lib/stream/protect";
import { buildActiveShareMongoFilter, isShareCurrentlyActive } from "@/lib/shares/repo";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const node = await getNodeById(id);
    if (!node || node.type !== "file" || node.status !== "ready") {
      throw new NotFoundError("File not found");
    }

    try {
      authorize(
        { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
        "view",
        node
      );
    } catch (e) {
      const sharesCol = await collections.shares();
      const emailLower = auth.user.email.toLowerCase();
      const candidates = await sharesCol
        .find({
          nodeId: { $in: [node._id, ...node.ancestors] },
          ...buildActiveShareMongoFilter(),
          $or: [
            { email: emailLower },
            { email: { $regex: new RegExp(`^${escapeRegex(emailLower)}$`, "i") } },
            { accessedUserIds: auth.user._id },
          ],
        })
        .toArray();
      const validShare = candidates.find((s) => isShareCurrentlyActive(s));
      if (!validShare) {
        throw e;
      }
    }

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
