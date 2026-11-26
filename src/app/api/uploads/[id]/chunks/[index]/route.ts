import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { writeChunk } from "@/lib/storage/pipeline";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; index: string }> }
) {
  try {
    const auth = await validateSession(req, { touchMinIntervalMs: 30_000 });
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id, index: indexStr } = await params;
    if (!/^\d+$/.test(indexStr)) {
      throw new BadRequestError("Invalid chunk index parameter");
    }
    const index = Number(indexStr);
    if (!Number.isSafeInteger(index)) {
      throw new BadRequestError("Invalid chunk index parameter");
    }

    const arrayBuf = await req.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);

    const result = await writeChunk(id, index, buffer, auth.user._id, {
      ownerRole: auth.user.role,
    });
    return okResponse(result);
  } catch (err) {
    return errorResponse(err);
  }
}
