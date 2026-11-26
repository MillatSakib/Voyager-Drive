import { NextRequest } from "next/server";
import { collections, requireObjectId } from "@/lib/db";
import {
  getValidShareByToken,
  validateShareSession,
  createShareSession,
  SHARE_SESSION_COOKIE,
} from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { issueStreamTicket } from "@/lib/stream/protect";
import { hashToken } from "@/lib/crypto/kek";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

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
    const shareSession = await validateShareSession(share._id, req);
    const isPublicNoAuth = !share.passwordHash && !share.requireOtp;

    if (!isOwner && !isInvitedUser && !shareSession && !isPublicNoAuth) {
      throw new UnauthorizedError("Access is locked");
    }

    const targetNodeId = requireObjectId(nodeId, () => new NotFoundError("File not found"));
    const nodesCol = await collections.nodes();
    const node = await nodesCol.findOne({ _id: targetNodeId, status: "ready" });
    if (!node || node.type !== "file") {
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

    let principalKey: string;
    let newShareToken: string | null = null;
    if (loggedIn) {
      principalKey = `u:${loggedIn.user._id.toString()}`;
    } else if (shareSession) {
      principalKey = `s:${shareSession._id}`;
    } else {
      newShareToken = await createShareSession(share._id);
      principalKey = `s:${hashToken(newShareToken)}`;
    }

    const ticket = issueStreamTicket({
      nodeId: node._id.toString(),
      principalKey,
      ua: req.headers.get("user-agent"),
    });

    const res = okResponse({ ticket });
    if (newShareToken) {
      res.cookies.set(SHARE_SESSION_COOKIE, newShareToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 2 * 3600,
      });
    }
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
