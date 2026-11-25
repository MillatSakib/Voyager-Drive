import { NextRequest } from "next/server";
import { z } from "zod";
import crypto from "crypto";
import { ObjectId } from "mongodb";
import { collections, UserDoc, OtpDoc } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { hashToken } from "@/lib/crypto/kek";
import { enqueueEmail } from "@/lib/mail/outbox";
import { env } from "@/lib/env";
import { logAudit } from "@/lib/audit";
import { okResponse, errorResponse, UnauthorizedError, ConflictError } from "@/lib/http";

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "admin"
    );

    const usersCol = await collections.users();
    const allUsers = await usersCol
      .find({})
      .project({ passwordHash: 0, "totp.secretEnc": 0, recoveryCodeHashes: 0 })
      .sort({ createdAt: -1 })
      .toArray();

    const formatted = allUsers.map((u) => ({
      id: u._id.toString(),
      email: u.email,
      name: u.name,
      role: u.role,
      status: u.status,
      totpEnabled: Boolean(u.totp),
      failedLogins: u.failedLogins,
      lockedUntil: u.lockedUntil,
      createdAt: u.createdAt,
    }));

    return okResponse({ users: formatted });
  } catch (err) {
    return errorResponse(err);
  }
}

const inviteSchema = z.object({
  email: z.string().email().toLowerCase(),
  name: z.string().min(1).max(100),
  role: z.enum(["admin", "member"]).default("member"),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "admin"
    );

    const body = await req.json();
    const { email, name, role } = inviteSchema.parse(body);

    const usersCol = await collections.users();
    const otpsCol = await collections.otps();
    const existing = await usersCol.findOne({ email });
    if (existing) {
      if (existing.status === "invited") {
        const activeInvite = await otpsCol.findOne({
          email,
          purpose: "invite",
          expiresAt: { $gt: new Date() },
        });
        if (!activeInvite) {
          await usersCol.deleteOne({ _id: existing._id, status: "invited" });
        } else {
          throw new ConflictError("An active invitation is already pending for this email");
        }
      } else {
        throw new ConflictError("User with this email already exists");
      }
    }

    const userId = new ObjectId();
    const newUser: UserDoc = {
      _id: userId,
      email,
      name,
      passwordHash: "", // Will be set upon accepting invite
      role,
      status: "invited",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertOne(newUser);

    // Create 48-hour invite token
    const inviteToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = hashToken(inviteToken);
    const expiresAt = new Date(Date.now() + 48 * 3600 * 1000);

    const otpDoc: OtpDoc = {
      _id: new ObjectId(),
      purpose: "invite",
      email,
      codeHash: tokenHash,
      attempts: 0,
      expiresAt,
    };
    await otpsCol.insertOne(otpDoc);

    const inviteUrl = `${env.APP_URL}/invite/${inviteToken}`;
    await enqueueEmail(email, "user_invite", { name, inviteUrl });

    await logAudit({
      actor: { type: "user", id: auth.user._id.toString(), email: auth.user.email },
      action: "user_invited",
      outcome: "ok",
      meta: { invitedEmail: email, role },
    });

    return okResponse({
      user: {
        id: userId.toString(),
        email,
        name,
        role,
        status: "invited",
      },
      inviteUrl, // also return in API for convenience
    });
  } catch (err) {
    return errorResponse(err);
  }
}
