import { NextRequest } from "next/server";
import { collections, requireObjectId } from "@/lib/db";
import { getValidShareByToken, validateShareSession } from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { resolveShareChildrenDownloadMap } from "@/lib/nodes/repo";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";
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
    const session = await validateShareSession(share._id, req);
    const isPublicNoAuth = !share.passwordHash && !share.requireOtp;

    if (!isOwner && !isInvitedUser && !session && !isPublicNoAuth) {
      throw new UnauthorizedError("Access is locked. Please unlock first.");
    }

    const url = new URL(req.url);
    const parentIdParam = url.searchParams.get("parentId");

    // Default target folder is the root shared node
    let currentFolderId = share.nodeId;
    if (parentIdParam && parentIdParam !== "root" && parentIdParam !== share.nodeId.toString()) {
      currentFolderId = requireObjectId(
        parentIdParam,
        () => new BadRequestError("Invalid folder ID")
      );
    }

    const nodesCol = await collections.nodes();
    const targetFolder = await nodesCol.findOne({ _id: currentFolderId, status: "ready" });
    if (!targetFolder) {
      return okResponse({ nodes: [] });
    }

    // STRICT Security check: targetFolder must be share.nodeId or have share.nodeId in ancestors!
    const isAllowedFolder =
      targetFolder._id.equals(share.nodeId) ||
      targetFolder.ancestors.some((a) =>
        a.equals ? a.equals(share.nodeId) : a.toString() === share.nodeId.toString()
      );

    if (!isAllowedFolder) {
      return okResponse({ nodes: [] }); // Prevent traversing to parents or siblings!
    }

    // List children
    const children = await nodesCol
      .find({
        $or: [
          { parentId: targetFolder._id },
          { parentId: targetFolder._id.toString() as any },
        ],
        status: "ready",
      })
      .sort({ type: 1, nameLower: 1 })
      .toArray();

    const downloadMap = await resolveShareChildrenDownloadMap(children, share);

    const formatted = children.map((c) => {
      const dlState = downloadMap.get(c._id.toString());
      return {
        id: c._id.toString(),
        name: c.name,
        type: c.type,
        size: c.size,
        sizeFormatted: c.type === "folder" ? "" : formatBytes(c.size),
        mime: c.mime,
        category: c.category,
        downloadRestricted: dlState ? dlState.effectiveRestricted : Boolean(c.downloadRestricted),
        canDownload: dlState ? dlState.allowed : Boolean(share.allowDownload && !c.downloadRestricted),
        ownDownloadRestricted: typeof c.downloadRestricted === "boolean" ? c.downloadRestricted : null,
        parentId: c.parentId ? c.parentId.toString() : null,
        updatedAt: c.updatedAt,
      };
    });

    return okResponse({ nodes: formatted });
  } catch (err) {
    return errorResponse(err);
  }
}
