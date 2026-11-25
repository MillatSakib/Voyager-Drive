import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById, trashNode, hardDeleteNode } from "@/lib/nodes/repo";
import { reconcileClusterStorage } from "@/lib/storage/allocator";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const batchSchema = z.object({
  action: z.enum(["trash", "delete"]).default("trash"),
  ids: z.array(z.string().min(1)).min(1),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const body = await req.json();
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse(new Error("Invalid request payload"), 400);
    }

    const { action, ids } = parsed.data;
    let processedCount = 0;

    for (const rawId of ids) {
      if (!ObjectId.isValid(rawId)) continue;
      const nodeId = new ObjectId(rawId);
      const node = await getNodeById(nodeId);
      if (!node) continue;

      try {
        if (action === "trash") {
          authorize(
            { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
            "trash",
            node
          );
          await trashNode(nodeId, auth.user._id);
          await logAudit({
            actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
            action: "node_trash",
            nodeId,
            outcome: "ok",
          });
          processedCount++;
        } else {
          authorize(
            { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
            "delete",
            node
          );
          await hardDeleteNode(nodeId, auth.user._id);
          await logAudit({
            actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
            action: "node_delete",
            nodeId,
            outcome: "ok",
          });
          processedCount++;
        }
      } catch {
        // Skip unauthorized or individual failures to let remaining items proceed
      }
    }

    if (action === "delete") {
      await reconcileClusterStorage().catch(() => {});
    }

    return okResponse({ success: true, count: processedCount });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    let body: any = {};
    try {
      body = await req.json();
    } catch {}

    const parsed = batchSchema.safeParse({ action: "delete", ids: body.ids || [] });
    if (!parsed.success) {
      return errorResponse(new Error("Invalid request payload"), 400);
    }

    const { ids } = parsed.data;
    let processedCount = 0;

    for (const rawId of ids) {
      if (!ObjectId.isValid(rawId)) continue;
      const nodeId = new ObjectId(rawId);
      const node = await getNodeById(nodeId);
      if (!node) continue;

      try {
        authorize(
          { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
          "delete",
          node
        );
        await hardDeleteNode(nodeId, auth.user._id);
        await logAudit({
          actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
          action: "node_delete",
          nodeId,
          outcome: "ok",
        });
        processedCount++;
      } catch {}
    }

    await reconcileClusterStorage().catch(() => {});

    return okResponse({ success: true, count: processedCount });
  } catch (err) {
    return errorResponse(err);
  }
}
