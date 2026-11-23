import { NextRequest } from "next/server";
import {
  validateSession,
  clearSessionCookie,
  revokeSession,
  revokeAllUserSessions,
} from "@/lib/auth/session";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse } from "@/lib/http";

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (auth) {
      await revokeSession(auth.session._id);
      await logAudit({
        actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
        action: "logout",
        outcome: "ok",
      });
    }
    await clearSessionCookie();
    return okResponse({ message: "Logged out successfully" });
  } catch (err) {
    return errorResponse(err);
  }
}
