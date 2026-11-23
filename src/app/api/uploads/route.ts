import { NextRequest } from "next/server";
import { z } from "zod";
import { validateSession } from "@/lib/auth/session";
import { initUpload } from "@/lib/storage/pipeline";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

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

    const res = await initUpload({
      ownerId: auth.user._id,
      name: parsed.name,
      size: parsed.size,
      mime: parsed.mime,
      parentId: parsed.parentId ? (parsed.parentId as any) : null,
      protection: parsed.protection,
    });

    return okResponse(res);
  } catch (err) {
    return errorResponse(err);
  }
}
