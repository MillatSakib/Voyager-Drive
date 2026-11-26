import { NextRequest, after } from "next/server";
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
    try {
      after(() => reconcileClusterStorage().catch(() => {}));
    } catch {
      void reconcileClusterStorage().catch(() => {});
    }

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "trash_empty",
      outcome: result.failedCount > 0 ? "error" : "ok",
      meta: { deletedCount: result.deletedCount, failedCount: result.failedCount },
    });

    if (result.failedCount > 0) {
      return okResponse({
        message: `Partially emptied trash (${result.deletedCount} deleted, ${result.failedCount} could not be removed from storage and will retry).`,
        deletedCount: result.deletedCount,
        failedCount: result.failedCount,
        partial: true,
      });
    }

    return okResponse({
      message: `Trash emptied successfully. ${result.deletedCount} item(s) permanently deleted.`,
      deletedCount: result.deletedCount,
      failedCount: 0,
      partial: false,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  return DELETE(req);
}
