import { NextRequest } from "next/server";
import { collections, requireObjectId } from "@/lib/db";
import { getValidShareByToken, validateShareSession } from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { incrementFileTransferStat } from "@/lib/nodes/repo";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string; nodeId: string }> }
) {
  try {
    const { token, nodeId } = await params;
    const { share } = await getValidShareByToken(token);

    const loggedIn = await validateSession(req);
    const isOwner = loggedIn && loggedIn.user._id.equals(share.ownerId);
    const isInvitedUser =
      loggedIn && share.email && loggedIn.user.email.toLowerCase() === share.email.toLowerCase();
    const session = await validateShareSession(share._id, req);
    const isPublicNoAuth = !share.passwordHash && !share.requireOtp;

    if (!isOwner && !isInvitedUser && !session && !isPublicNoAuth) {
      throw new UnauthorizedError("Access is locked");
    }

    const targetNodeId = requireObjectId(nodeId, () => new NotFoundError("File not found"));
    const nodesCol = await collections.nodes();
    const node = await nodesCol.findOne({ _id: targetNodeId, status: "ready" });
    if (!node) {
      throw new NotFoundError("File not found");
    }

    authorize(
      {
        type: "share",
        shareId: share._id,
        email: share.email,
        role: share.role,
        allowDownload: share.allowDownload,
        nodeId: share.nodeId,
      },
      "view",
      node
    );

    // Folders are never counted as file views
    if (node.type !== "file") {
      return okResponse({ counted: false });
    }

    const sharesCol = await collections.shares();
    const [nodeStats] = await Promise.all([
      incrementFileTransferStat(node._id, "view"),
      sharesCol.updateOne(
        { _id: share._id },
        { $inc: { viewCount: 1 }, $set: { lastAccessAt: new Date() } }
      ),
    ]);

    await logAudit({
      actor: { type: "share", id: share._id.toString(), email: session?.email || share.email },
      action: "share_view",
      nodeId: node._id,
      shareId: share._id,
      outcome: "ok",
    });

    return okResponse({
      counted: true,
      viewCount: nodeStats?.viewCount ?? (node.viewCount ?? 0) + 1,
      downloadCount: nodeStats?.downloadCount ?? (node.downloadCount ?? 0),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
