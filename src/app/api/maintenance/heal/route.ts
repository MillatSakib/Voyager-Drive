import { NextRequest } from "next/server";
import { z } from "zod";
import { validateSession } from "@/lib/auth/session";
import { requireObjectId } from "@/lib/db";
import { healStorage } from "@/lib/storage/heal";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const healSchema = z.object({
  fileId: z.string().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const isSystemAdmin = auth.user.role === "owner" || auth.user.role === "admin";

    const body = await req.json().catch(() => ({}));
    const parsed = healSchema.parse(body);

    const result = await healStorage({
      fileId: parsed.fileId
        ? requireObjectId(parsed.fileId, () => new BadRequestError("Invalid file ID"))
        : undefined,
      ownerId: isSystemAdmin ? undefined : auth.user._id,
    });

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "maintenance_heal",
      outcome: "ok",
      meta: result as any,
    });

    return okResponse(result);
  } catch (err) {
    return errorResponse(err);
  }
}
