import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { completeUpload } from "@/lib/storage/pipeline";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const node = await completeUpload(id, auth.user._id);

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "upload_complete",
      nodeId: node._id,
      outcome: "ok",
      meta: { name: node.name, size: node.size, digest: node.digest },
    });

    return okResponse({
      node: {
        id: node._id.toString(),
        name: node.name,
        size: node.size,
        mime: node.mime,
        category: node.category,
        digest: node.digest,
        status: node.status,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
