import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { abortUpload } from "@/lib/storage/pipeline";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const nodeIdStr = req.nextUrl.searchParams.get("nodeId") || undefined;
    const aborted = await abortUpload(id, auth.user._id, { nodeIdStr });

    return okResponse({
      aborted,
      message: aborted
        ? "Upload aborted and space reclaimed"
        : "Upload already completed or removed",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
