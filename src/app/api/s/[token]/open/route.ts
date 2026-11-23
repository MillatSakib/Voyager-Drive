import { NextRequest } from "next/server";
import { getValidShareByToken, validateShareSession } from "@/lib/shares/repo";
import { validateSession } from "@/lib/auth/session";
import { okResponse, errorResponse } from "@/lib/http";
import { formatBytes } from "@/lib/utils";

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

    // Check existing share session
    const shareSession = await validateShareSession(share._id);
    const isUnlocked = Boolean(isOwner || isInvitedUser || shareSession);

    const requiresPassword = Boolean(share.passwordHash && !isUnlocked);
    const requiresOtp = Boolean(share.requireOtp && !isUnlocked && !isInvitedUser);

    return okResponse({
      share: {
        id: share._id.toString(),
        kind: share.kind,
        role: share.role,
        allowDownload: share.allowDownload,
        requiresPassword,
        requiresOtp,
        invitedEmail: share.email ? `${share.email.slice(0, 3)}***@${share.email.split("@")[1]}` : undefined,
        isUnlocked,
      },
      node: {
        id: node._id.toString(),
        name: node.name,
        type: node.type,
        size: node.size,
        sizeFormatted: node.type === "folder" ? "" : formatBytes(node.size),
        mime: node.mime,
        category: node.category,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
