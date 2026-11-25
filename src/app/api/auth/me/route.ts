import { NextRequest } from "next/server";
import { z } from "zod";
import { validateSession, getSessionTokenFromRequest, attachSessionCookie } from "@/lib/auth/session";
import { collections } from "@/lib/db";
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
    const remainingSessionSeconds = Math.max(0, Math.round((session.expiresAt.getTime() - now) / 1000));

    const res = okResponse(
      {
        user: {
          id: user._id.toString(),
          email: user.email,
          name: user.name,
          role: user.role,
          totpEnabled: Boolean(user.totp),
          preferences: user.preferences || { volume: 1, isMuted: false, textWrap: true },
        },
        remainingSessionSeconds,
        sessionIdleMinutes: env.SESSION_IDLE_MINUTES,
      },
      200,
      { "Cache-Control": "no-store" }
    );

    const token = await getSessionTokenFromRequest(req);
    if (token) {
      attachSessionCookie(res, token);
    }

    return res;
  } catch (err) {
    return errorResponse(err);
  }
}

const updateMeSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  preferences: z
    .object({
      volume: z.number().min(0).max(1).optional(),
      isMuted: z.boolean().optional(),
      textWrap: z.boolean().optional(),
    })
    .optional(),
});

export async function PATCH(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) {
      throw new UnauthorizedError("Not authenticated");
    }

    const body = await req.json();
    const { name, preferences } = updateMeSchema.parse(body);

    const update: Record<string, unknown> = { updatedAt: new Date() };
    if (name) update.name = name.trim();
    if (preferences) {
      if (preferences.volume !== undefined) {
        update["preferences.volume"] = preferences.volume;
      }
      if (preferences.isMuted !== undefined) {
        update["preferences.isMuted"] = preferences.isMuted;
      }
      if (preferences.textWrap !== undefined) {
        update["preferences.textWrap"] = preferences.textWrap;
      }
    }

    const usersCol = await collections.users();
    await usersCol.updateOne({ _id: auth.user._id }, { $set: update });

    const updatedUser = await usersCol.findOne({ _id: auth.user._id });
    if (!updatedUser) throw new UnauthorizedError("User not found");

    return okResponse({
      user: {
        id: updatedUser._id.toString(),
        email: updatedUser.email,
        name: updatedUser.name,
        role: updatedUser.role,
        totpEnabled: Boolean(updatedUser.totp),
        preferences: updatedUser.preferences || { volume: 1, isMuted: false },
      },
      message: "Profile updated successfully",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
