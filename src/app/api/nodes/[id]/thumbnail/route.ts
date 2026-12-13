import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById } from "@/lib/nodes/repo";
import { collections } from "@/lib/db";
import { getThumbnailMediaKind } from "@/lib/thumbnailShared";
import { sanitizeAndOptimizeThumbnailDataUrl } from "@/lib/storage/thumbnail";
import {
  okResponse,
  errorResponse,
  UnauthorizedError,
  NotFoundError,
  BadRequestError,
} from "@/lib/http";

export const maxDuration = 30;
export const dynamic = "force-dynamic";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req, { touchMinIntervalMs: 30_000 });
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new NotFoundError("Item not found");

    const node = await getNodeById(id);
    if (!node || node.type !== "file" || node.status !== "ready") {
      throw new NotFoundError("Item not found");
    }

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "rename",
      node
    );

    if (getThumbnailMediaKind(node.name, node.mime, node.category) === null) {
      throw new BadRequestError("Thumbnails are only supported for image, video, and PDF files");
    }

    const body = (await req.json().catch(() => null)) as { thumbnail?: unknown } | null;
    const sanitized = await sanitizeAndOptimizeThumbnailDataUrl(body?.thumbnail);
    if (!sanitized) {
      throw new BadRequestError("Invalid or oversized raster thumbnail payload");
    }

    const nodesCol = await collections.nodes();
    const updated = await nodesCol.findOneAndUpdate(
      { _id: node._id, status: "ready" },
      { $set: { thumbnail: sanitized } },
      { returnDocument: "after", projection: { thumbnail: 1 } }
    );
    if (!updated) {
      throw new NotFoundError("Item not found");
    }

    return okResponse({ thumbnail: updated.thumbnail });
  } catch (err) {
    return errorResponse(err);
  }
}
