import { NextRequest } from "next/server";
import { getValidShareByToken, validateShareSession, createShareSession } from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { isNodeDownloadRestrictedEffective } from "@/lib/nodes/repo";
import { collections } from "@/lib/db";
import { okResponse, errorResponse } from "@/lib/http";
import {
  formatBytes,
  resolveEffectiveMime,
  resolveEffectiveCategory,
} from "@/lib/utils";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    const { share, node } = await getValidShareByToken(token);

    // Check if user is logged in as the invited email
    const loggedInAuth = await validateSession(req);
    const isOwner = loggedInAuth && loggedInAuth.user._id.equals(share.ownerId);
    const isInvitedUser =
      loggedInAuth &&
      share.email &&
      loggedInAuth.user.email.toLowerCase() === share.email.toLowerCase();

    // Check existing share session without bloating DB on cookieless public hits
    const shareSession = await validateShareSession(share._id, req);
    const isPublicNoAuth = !share.passwordHash && !share.requireOtp;
    const isUnlocked = Boolean(isPublicNoAuth || isOwner || isInvitedUser || shareSession);

    if (loggedInAuth && !isOwner) {
      const sharesCol = await collections.shares();
      await sharesCol.updateOne(
        { _id: share._id },
        { $addToSet: { accessedUserIds: loggedInAuth.user._id } }
      ).catch(() => {});
    }

    const requiresPassword = Boolean(share.passwordHash && !isUnlocked);
    const requiresOtp = Boolean(share.requireOtp && !isUnlocked && !isInvitedUser);

    const nodeRestricted = await isNodeDownloadRestrictedEffective(node);
    const effectiveShareAllowDownload =
      node.type === "file"
        ? Boolean(share.allowDownload) && !nodeRestricted
        : Boolean(share.allowDownload) && !nodeRestricted;

    const effectiveMime =
      node.type === "folder" ? node.mime : resolveEffectiveMime(node.name, node.mime);
    const effectiveCategory =
      node.type === "folder"
        ? "folder"
        : resolveEffectiveCategory(node.name, effectiveMime, node.category);

    return okResponse({
      share: {
        id: share._id.toString(),
        kind: share.kind,
        role: share.role,
        allowDownload: effectiveShareAllowDownload,
        requiresPassword,
        requiresOtp,
        invitedEmail: share.email && isUnlocked ? share.email : undefined,
        isUnlocked,
      },
      node: {
        id: node._id.toString(),
        name: node.name,
        type: node.type,
        size: node.size,
        sizeFormatted: node.type === "folder" ? "" : formatBytes(node.size),
        mime: effectiveMime,
        category: effectiveCategory,
        downloadRestricted: nodeRestricted,
        thumbnail: isUnlocked && node.type === "file" ? node.thumbnail : undefined,
        viewCount: node.type === "file" ? (node.viewCount ?? 0) : undefined,
        downloadCount: node.type === "file" ? (node.downloadCount ?? 0) : undefined,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
