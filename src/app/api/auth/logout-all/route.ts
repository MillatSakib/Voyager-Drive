import { NextRequest } from "next/server";
import {
  validateSession,
  clearSessionCookie,
  revokeAllUserSessions,
} from "@/lib/auth/session";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    await revokeAllUserSessions(auth.user._id);
    await clearSessionCookie();

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "logout_all",
      outcome: "ok",
    });

    return okResponse({ message: "All sessions have been revoked" });
  } catch (err) {
    return errorResponse(err);
  }
}
