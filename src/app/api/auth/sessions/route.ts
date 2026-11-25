import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { validateSession, revokeSession } from "@/lib/auth/session";
import { okResponse, errorResponse, UnauthorizedError, NotFoundError } from "@/lib/http";

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const sessionsCol = await collections.sessions();
    const now = new Date();
    await sessionsCol
      .deleteMany({
        userId: auth.user._id,
        expiresAt: { $lte: now },
      })
      .catch(() => {});

    const activeSessions = await sessionsCol
      .find({
        userId: auth.user._id,
        expiresAt: { $gt: now },
      })
      .sort({ lastSeenAt: -1 })
      .toArray();

    const formatted = activeSessions.map((s) => ({
      id: s._id,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      uaHash: s.uaHash,
      isCurrent: s._id === auth.session._id,
    }));

    return okResponse({ sessions: formatted });
  } catch (err) {
    return errorResponse(err);
  }
}

const deleteSchema = z.object({
  sessionId: z.string().min(1),
});

export async function DELETE(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const body = await req.json();
    const { sessionId } = deleteSchema.parse(body);

    const sessionsCol = await collections.sessions();
    const targetSession = await sessionsCol.findOne({ _id: sessionId, userId: auth.user._id });
    if (!targetSession) {
      throw new NotFoundError("Session not found");
    }

    await revokeSession(sessionId);
    return okResponse({ message: "Session revoked" });
  } catch (err) {
    return errorResponse(err);
  }
}
