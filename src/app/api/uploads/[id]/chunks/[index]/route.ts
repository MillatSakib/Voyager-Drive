import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { writeChunk } from "@/lib/storage/pipeline";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; index: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id, index: indexStr } = await params;
    const index = parseInt(indexStr, 10);
    if (isNaN(index)) {
      throw new BadRequestError("Invalid chunk index parameter");
    }

    const arrayBuf = await req.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);

    const result = await writeChunk(id, index, buffer, auth.user._id);
    return okResponse(result);
  } catch (err) {
    return errorResponse(err);
  }
}
