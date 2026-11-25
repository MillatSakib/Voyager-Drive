import { describe, it, expect, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { collections, UserDoc } from "../src/lib/db";
import { hashPassword, verifyPassword } from "../src/lib/auth/password";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { POST as changePasswordRoute } from "../src/app/api/auth/password/change/route";
import { POST as forgotPasswordRoute } from "../src/app/api/auth/password/forgot/route";
import { POST as resetPasswordRoute } from "../src/app/api/auth/password/reset/route";

describe("Password Management: Profile Change & Forgot/Reset Flow", () => {
  beforeEach(async () => {
    const [usersCol, sessionsCol, otpsCol, outboxCol, rateLimitsCol] = await Promise.all([
      collections.users(),
      collections.sessions(),
      collections.otps(),
      collections.emailOutbox(),
      collections.rateLimits(),
    ]);

    await Promise.all([
      usersCol.deleteMany({}),
      sessionsCol.deleteMany({}),
      otpsCol.deleteMany({}),
      outboxCol.deleteMany({}),
      rateLimitsCol.deleteMany({}),
    ]);
  });

  async function seedUser(email = "member@example.com", plain = "InitialPass#123"): Promise<UserDoc> {
    const usersCol = await collections.users();
    const user: UserDoc = {
      _id: new ObjectId(),
      email,
      name: "Test Member",
      passwordHash: await hashPassword(plain),
      role: "member",
      status: "active",
      failedLogins: 0,
      lockedUntil: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await usersCol.insertOne(user);
    return user;
  }

  it("changes password from profile settings, revokes other sessions, and preserves current session", async () => {
    const user = await seedUser();
    const { token: currentToken, session: currentSession } = await createSession(
      user,
      "127.0.0.1",
      "BrowserA",
      true
    );
    const { session: otherSession } = await createSession(
      user,
      "127.0.0.2",
      "BrowserB",
      true
    );

    // 1. Rejects wrong current password
    const wrongReq = new NextRequest("http://localhost:3000/api/auth/password/change", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${currentToken}`,
      },
      body: JSON.stringify({
        currentPassword: "WrongPassword#1",
        newPassword: "NewSecurePass#456",
      }),
    });
    const wrongRes = await changePasswordRoute(wrongReq);
    expect(wrongRes.status).toBe(401);

    // 2. Rejects same password
    const sameReq = new NextRequest("http://localhost:3000/api/auth/password/change", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${currentToken}`,
      },
      body: JSON.stringify({
        currentPassword: "InitialPass#123",
        newPassword: "InitialPass#123",
      }),
    });
    const sameRes = await changePasswordRoute(sameReq);
    expect(sameRes.status).toBe(400);

    // 3. Succeeds with valid current and new passwords
    const okReq = new NextRequest("http://localhost:3000/api/auth/password/change", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${currentToken}`,
      },
      body: JSON.stringify({
        currentPassword: "InitialPass#123",
        newPassword: "NewSecurePass#456",
      }),
    });
    const okRes = await changePasswordRoute(okReq);
    const okData = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(okData.ok).toBe(true);

    // Verify password hash updated
    const usersCol = await collections.users();
    const updatedUser = await usersCol.findOne({ _id: user._id });
    expect(await verifyPassword(updatedUser!.passwordHash, "NewSecurePass#456")).toBe(true);
    expect(await verifyPassword(updatedUser!.passwordHash, "InitialPass#123")).toBe(false);

    // Verify current session preserved and other session revoked
    const sessionsCol = await collections.sessions();
    expect(await sessionsCol.findOne({ _id: currentSession._id })).not.toBeNull();
    expect(await sessionsCol.findOne({ _id: otherSession._id })).toBeNull();
  });

  it("supports forgot password email reset flow end-to-end", async () => {
    const user = await seedUser("forgot@example.com", "OldPass#123");
    await createSession(user, "127.0.0.1", "BrowserA", true);

    const forgotReq = new NextRequest("http://localhost:3000/api/auth/password/forgot", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "forgot@example.com" }),
    });
    const forgotRes = await forgotPasswordRoute(forgotReq);
    const forgotData = await forgotRes.json();
    expect(forgotRes.status).toBe(200);
    expect(forgotData.ok).toBe(true);

    // Extract reset token from enqueued email payload
    const outboxCol = await collections.emailOutbox();
    const emailDoc = await outboxCol.findOne({ to: "forgot@example.com", template: "password_reset" });
    expect(emailDoc).not.toBeNull();
    const resetUrl = (emailDoc!.payload as any).resetUrl as string;
    const token = resetUrl.split("/reset/")[1];
    expect(token).toBeTruthy();

    const resetReq = new NextRequest("http://localhost:3000/api/auth/password/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, password: "RecoveredPass#789" }),
    });
    const resetRes = await resetPasswordRoute(resetReq);
    expect(resetRes.status).toBe(200);

    const usersCol = await collections.users();
    const updatedUser = await usersCol.findOne({ _id: user._id });
    expect(await verifyPassword(updatedUser!.passwordHash, "RecoveredPass#789")).toBe(true);

    // All prior sessions revoked after reset
    const sessionsCol = await collections.sessions();
    expect(await sessionsCol.countDocuments({ userId: user._id })).toBe(0);
  });
});
