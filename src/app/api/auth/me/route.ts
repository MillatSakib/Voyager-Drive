import { NextRequest } from "next/server";
import { validateSession } from "@/lib/auth/session";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";
import { env } from "@/lib/env";

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const { user, session } = auth;
    const now = Date.now();
    const remainingSessionSeconds = Math.max(0, Math.floor((session.expiresAt.getTime() - now) / 1000));

    return okResponse({
      user: {
        id: user._id.toString(),
        email: user.email,
        name: user.name,
        role: user.role,
        totpEnabled: Boolean(user.totp),
      },
      remainingSessionSeconds,
      sessionIdleMinutes: env.SESSION_IDLE_MINUTES,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
