import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { collections } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { abortUpload } from "@/lib/storage/pipeline";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      throw new NotFoundError("Upload session not found or expired");
    }
    const uploadsCol = await collections.uploads();
    const upload = await uploadsCol.findOne({ _id: new ObjectId(id), userId: auth.user._id });
    if (!upload || (upload.expiresAt && new Date(upload.expiresAt) <= new Date())) {
      throw new NotFoundError("Upload session not found or expired");
    }

    return okResponse({
      uploadId: upload._id.toString(),
      nodeId: upload.nodeId.toString(),
      totalChunks: upload.totalChunks,
      receivedIndexes: upload.receivedIndexes || [],
      expiresAt: upload.expiresAt,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    await abortUpload(id, auth.user._id);

    return okResponse({ message: "Upload aborted and space reclaimed" });
  } catch (err) {
    return errorResponse(err);
  }
}
