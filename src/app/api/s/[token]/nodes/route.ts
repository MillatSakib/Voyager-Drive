import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { getValidShareByToken, validateShareSession } from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";
import { formatBytes } from "@/lib/utils";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    const { share, node } = await getValidShareByToken(token);

    // Verify access
    const loggedIn = await validateSession(req);
    const isOwner = loggedIn && loggedIn.user._id.equals(share.ownerId);
    const isInvitedUser =
      loggedIn && share.email && loggedIn.user.email.toLowerCase() === share.email.toLowerCase();
    const session = await validateShareSession(share._id);

    if (!isOwner && !isInvitedUser && !session) {
      throw new UnauthorizedError("Access is locked. Please unlock first.");
    }

    const url = new URL(req.url);
    const parentIdParam = url.searchParams.get("parentId");

    // Default target folder is the root shared node
    let currentFolderId = share.nodeId;
    if (parentIdParam && parentIdParam !== "root" && parentIdParam !== share.nodeId.toString()) {
      currentFolderId = new ObjectId(parentIdParam);
    }

    const nodesCol = await collections.nodes();
    const targetFolder = await nodesCol.findOne({ _id: currentFolderId, status: "ready" });
    if (!targetFolder) {
      return okResponse({ nodes: [] });
    }

    // STRICT Security check: targetFolder must be share.nodeId or have share.nodeId in ancestors!
    const isAllowedFolder =
      targetFolder._id.equals(share.nodeId) ||
      targetFolder.ancestors.some((a) => a.equals(share.nodeId));

    if (!isAllowedFolder) {
      return okResponse({ nodes: [] }); // Prevent traversing to parents or siblings!
    }

    // List children
    const children = await nodesCol
      .find({ parentId: targetFolder._id, status: "ready" })
      .sort({ type: 1, nameLower: 1 })
      .toArray();

    const formatted = children.map((c) => ({
      id: c._id.toString(),
      name: c.name,
      type: c.type,
      size: c.size,
      sizeFormatted: c.type === "folder" ? "" : formatBytes(c.size),
      mime: c.mime,
      category: c.category,
      parentId: c.parentId ? c.parentId.toString() : null,
      updatedAt: c.updatedAt,
    }));

    return okResponse({ nodes: formatted });
  } catch (err) {
    return errorResponse(err);
  }
}
