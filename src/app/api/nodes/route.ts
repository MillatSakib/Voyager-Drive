import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { listNodes } from "@/lib/nodes/repo";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";
import { formatBytes, formatDate } from "@/lib/utils";
import { collections } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const url = new URL(req.url);
    const parentIdParam = url.searchParams.get("parentId");
    const view = (url.searchParams.get("view") || "drive") as any;
    const q = url.searchParams.get("q") || undefined;
    const sort = (url.searchParams.get("sort") || "name_asc") as any;
    const category = url.searchParams.get("category") || undefined;

    let parentId: ObjectId | null = null;
    if (parentIdParam && parentIdParam !== "null" && parentIdParam !== "root") {
      parentId = new ObjectId(parentIdParam);
    }

    const nodes = await listNodes({
      ownerId: auth.user._id,
      parentId,
      view,
      q,
      sort,
      category,
    });

    // Fetch user stars to set isStarred flag
    const starsCol = await collections.stars();
    const userStars = await starsCol.find({ userId: auth.user._id }).toArray();
    const starSet = new Set(userStars.map((s) => s.nodeId.toString()));

    const formatted = nodes.map((n) => ({
      id: n._id.toString(),
      name: n.name,
      type: n.type,
      size: n.size,
      sizeFormatted: n.type === "folder" ? "" : formatBytes(n.size),
      mime: n.mime,
      category: n.category,
      parentId: n.parentId ? n.parentId.toString() : null,
      ancestors: n.ancestors.map((a) => a.toString()),
      status: n.status,
      health: n.health,
      protection: n.protection,
      isStarred: starSet.has(n._id.toString()),
      updatedAt: n.updatedAt,
      updatedAtFormatted: formatDate(n.updatedAt),
      createdAt: n.createdAt,
    }));

    return okResponse({ nodes: formatted });
  } catch (err) {
    return errorResponse(err);
  }
}
