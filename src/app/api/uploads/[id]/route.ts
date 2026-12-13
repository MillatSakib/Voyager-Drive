import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { abortUpload, getUploadResumeState } from "@/lib/storage/pipeline";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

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
    const state = await getUploadResumeState(id, auth.user._id);
    return okResponse(state);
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
    const nodeIdStr = req.nextUrl.searchParams.get("nodeId") || undefined;
    const aborted = await abortUpload(id, auth.user._id, { nodeIdStr });

    return okResponse({ aborted, message: "Upload aborted and space reclaimed" });
  } catch (err) {
    return errorResponse(err);
  }
}
