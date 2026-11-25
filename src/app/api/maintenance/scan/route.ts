import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { collections } from "@/lib/db";
import { scanStorage } from "@/lib/storage/heal";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const scanSchema = z.object({
  bucketId: z.string().optional(),
  fileId: z.string().optional(),
  limit: z.number().int().positive().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const isSystemAdmin = auth.user.role === "owner" || auth.user.role === "admin";

    const body = await req.json().catch(() => ({}));
    const parsed = scanSchema.parse(body);

    const bucketId = parsed.bucketId ? new ObjectId(parsed.bucketId) : undefined;
    if (bucketId && !isSystemAdmin) {
      const bucketsCol = await collections.buckets();
      const bucket = await bucketsCol.findOne({ _id: bucketId, ownerId: auth.user._id });
      if (!bucket) {
        throw new NotFoundError("Not found");
      }
    }

    const result = await scanStorage({
      bucketId,
      fileId: parsed.fileId ? new ObjectId(parsed.fileId) : undefined,
      ownerId: isSystemAdmin ? undefined : auth.user._id,
      limit: parsed.limit,
    });

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "maintenance_scan",
      outcome: "ok",
      meta: result as any,
    });

    return okResponse(result);
  } catch (err) {
    return errorResponse(err);
  }
}
