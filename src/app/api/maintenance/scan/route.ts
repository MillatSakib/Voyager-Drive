import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { scanStorage } from "@/lib/storage/heal";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

const scanSchema = z.object({
  bucketId: z.string().optional(),
  fileId: z.string().optional(),
  limit: z.number().int().positive().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "admin"
    );

    const body = await req.json().catch(() => ({}));
    const parsed = scanSchema.parse(body);

    const result = await scanStorage({
      bucketId: parsed.bucketId ? new ObjectId(parsed.bucketId) : undefined,
      fileId: parsed.fileId ? new ObjectId(parsed.fileId) : undefined,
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
