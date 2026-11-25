import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { emptyTrash } from "@/lib/nodes/repo";
import { reconcileClusterStorage } from "@/lib/storage/allocator";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function DELETE(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const result = await emptyTrash(auth.user._id);
    await reconcileClusterStorage().catch(() => {});

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "trash_empty",
      outcome: "ok",
      meta: { deletedCount: result.deletedCount },
    });

    return okResponse({
      message: `Trash emptied successfully. ${result.deletedCount} item(s) permanently deleted.`,
      deletedCount: result.deletedCount,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  return DELETE(req);
}
