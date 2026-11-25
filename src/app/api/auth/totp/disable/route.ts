import { NextRequest } from "next/server";
import { z } from "zod";
import { collections } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { verifyPassword } from "@/lib/auth/password";
import {
  okResponse,
  errorResponse,
  UnauthorizedError,
  ForbiddenError,
  BadRequestError,
} from "@/lib/http";
import { logAudit } from "@/lib/audit";

const disableSchema = z.object({
  password: z.string().min(1, "Current password is required to disable 2FA"),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    if (auth.user.role === "owner" || auth.user.role === "admin") {
      throw new ForbiddenError(
        "Two-Factor Authentication is mandatory for owner and administrator accounts"
      );
    }

    const body = await req.json().catch(() => ({}));
    const { password } = disableSchema.parse(body);

    const passwordMatches = await verifyPassword(auth.user.passwordHash, password);
    if (!passwordMatches) {
      throw new BadRequestError("Incorrect password");
    }

    const usersCol = await collections.users();
    await usersCol.updateOne(
      { _id: auth.user._id },
      {
        $unset: { totp: "" },
        $set: { recoveryCodeHashes: [], updatedAt: new Date() },
      }
    );

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "totp_disabled",
      outcome: "ok",
    });

    return okResponse({ message: "Two-Factor Authentication disabled successfully" });
  } catch (err) {
    return errorResponse(err);
  }
}
