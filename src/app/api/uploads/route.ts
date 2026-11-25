import { NextRequest } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import { initUpload } from "@/lib/storage/pipeline";
import { scheduleStaleUploadSweep } from "@/lib/jobs/cleanup";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const initUploadSchema = z.object({
  name: z.string().min(1).max(255),
  size: z.coerce.number().int().nonnegative(),
  mime: z.string().optional(),
  parentId: z.string().nullable().optional(),
  protection: z.enum(["standard", "replicated"]).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const body = await req.json();
    const parsed = initUploadSchema.parse(body);

    let targetParentId: ObjectId | null = null;
    if (parsed.parentId && parsed.parentId !== "null" && parsed.parentId !== "root") {
      if (!ObjectId.isValid(parsed.parentId)) {
        throw new BadRequestError("Invalid parent folder");
      }
      targetParentId = new ObjectId(parsed.parentId);
    }

    const res = await initUpload({
      ownerId: auth.user._id,
      name: parsed.name,
      size: parsed.size,
      mime: parsed.mime,
      parentId: targetParentId,
      protection: parsed.protection,
    });

    scheduleStaleUploadSweep();

    return okResponse(res);
  } catch (err) {
    return errorResponse(err);
  }
}
