import { NextRequest, NextResponse } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById, isNodeDownloadRestrictedEffective } from "@/lib/nodes/repo";
import { createZipStream } from "@/lib/stream/archive";
import { Readable } from "stream";
import { logAudit } from "@/lib/audit";
import { errorResponse, UnauthorizedError, NotFoundError, ForbiddenError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const node = await getNodeById(id);
    if (!node || node.status !== "ready") {
      throw new NotFoundError("Item not found");
    }

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "download",
      node
    );

    if (await isNodeDownloadRestrictedEffective(node)) {
      throw new ForbiddenError("Download is restricted for this item");
    }

    const zipNodeStream = await createZipStream(node, req.signal);
    const webStream = Readable.toWeb(zipNodeStream) as ReadableStream<Uint8Array>;

    const safeAscii = node.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const encoded = encodeURIComponent(node.name);

    const headers = new Headers();
    headers.set("Content-Type", "application/zip");
    headers.set(
      "Content-Disposition",
      `attachment; filename="${safeAscii}.zip"; filename*=UTF-8''${encoded}.zip`
    );
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "private, no-store");

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "archive_download",
      nodeId: node._id,
      outcome: "ok",
      meta: { name: node.name },
    });

    return new NextResponse(webStream, { status: 200, headers });
  } catch (err) {
    return errorResponse(err);
  }
}
