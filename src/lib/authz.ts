import { ObjectId } from "mongodb";
import { NodeDoc, ShareDoc, UserDoc } from "./db";
import { NotFoundError } from "./http";

export type Principal =
  | { type: "user"; id: ObjectId; role: "owner" | "admin" | "member"; email: string }
  | { type: "share"; shareId: ObjectId; email?: string; role: "viewer" | "editor"; allowDownload: boolean; nodeId: ObjectId }
  | { type: "system" }
  | { type: "anonymous" };

export type AuthzAction =
  | "list"
  | "view"
  | "stream"
  | "download"
  | "upload"
  | "create_folder"
  | "rename"
  | "move"
  | "copy"
  | "trash"
  | "restore"
  | "delete"
  | "manage_shares"
  | "admin";

/**
 * Single Choke Point Authorization (lib/authz.ts)
 * Unauthorised access returns 404 (NotFoundError) to prevent enumeration.
 */
export function authorize(
  principal: Principal,
  action: AuthzAction,
  node?: NodeDoc | null
): boolean {
  if (principal.type === "system") {
    return true;
  }

  // System-level administrative actions
  if (action === "admin") {
    if (principal.type === "user" && (principal.role === "owner" || principal.role === "admin")) {
      return true;
    }
    throw new NotFoundError("Not found");
  }

  // Node-specific checks require a valid node
  if (!node) {
    throw new NotFoundError("Not found");
  }

  // User principal
  if (principal.type === "user") {
    const isOwner = node.ownerId.equals(principal.id);

    // Node owner has full permissions (can view, stream, download, edit, etc.)
    if (isOwner) {
      return true;
    }

    // Admins manage infrastructure; they do NOT have file access to other users' files!
    // Non-owners cannot trash, permanently delete, or manage shares of others' nodes
    if (["trash", "restore", "delete", "manage_shares"].includes(action)) {
      throw new NotFoundError("Not found");
    }

    // Check if the node is in trash; non-owners can never access trashed nodes
    if (node.status === "trashed" || node.status === "deleting") {
      throw new NotFoundError("Not found");
    }

    // Otherwise, access depends on sharing grants (checked in node route via share grants)
    throw new NotFoundError("Not found");
  }

  // Share principal
  if (principal.type === "share") {
    // Verify target node is the shared node or a descendant
    const isTargetSharedNode = node._id.equals(principal.nodeId);
    const isDescendant = node.ancestors.some((a) => a.equals(principal.nodeId));

    if (!isTargetSharedNode && !isDescendant) {
      throw new NotFoundError("Not found");
    }

    // View / stream
    if (["list", "view", "stream"].includes(action)) {
      return true;
    }

    // Download check
    if (action === "download") {
      if (principal.allowDownload) return true;
      throw new NotFoundError("Not found");
    }

    // Folder edits by editor
    if (["upload", "create_folder", "rename", "move", "copy"].includes(action)) {
      if (principal.role === "editor") return true;
      throw new NotFoundError("Not found");
    }

    // Shares cannot trash or delete
    throw new NotFoundError("Not found");
  }

  throw new NotFoundError("Not found");
}
