import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { collections, NodeDoc, UserDoc } from "../src/lib/db";
import { authorize } from "../src/lib/authz";
import { proxy } from "../src/proxy";
import { NextRequest } from "next/server";
import { checkRateLimit } from "../src/lib/auth/ratelimit";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { hashPassword } from "../src/lib/auth/password";
import { listSharedWithMe, copyNode, createFolderNode } from "../src/lib/nodes/repo";
import { createShare } from "../src/lib/shares/repo";
import { POST as addBucketRoute } from "../src/app/api/admin/buckets/route";
import { POST as disableTotpRoute } from "../src/app/api/auth/totp/disable/route";

describe("Phase 7: Security & Pen-Test Validation Suite", () => {
  const userAId = new ObjectId();
  const userBId = new ObjectId();
  const nodeAId = new ObjectId();

  beforeEach(async () => {
    const nodesCol = await collections.nodes();
    await nodesCol.deleteMany({});

    const sampleNode: NodeDoc = {
      _id: nodeAId,
      ownerId: userAId,
      type: "file",
      name: "confidential_financials.xlsx",
      nameLower: "confidential_financials.xlsx",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 4096,
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      category: "document",
      chunkCount: 1,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };
    await nodesCol.insertOne(sampleNode);
  });

  it("IDOR & Enumeration: Unauthorized user gets 404 identical to nonexistent item", async () => {
    const nodesCol = await collections.nodes();
    const nodeA = await nodesCol.findOne({ _id: nodeAId });

    // User B tries to access User A's file
    expect(() =>
      authorize(
        { type: "user", id: userBId, role: "member", email: "userb@example.com" },
        "view",
        nodeA
      )
    ).toThrowError("Not found");

    // Nonexistent node also throws "Not found" (404 parity)
    expect(() =>
      authorize(
        { type: "user", id: userBId, role: "member", email: "userb@example.com" },
        "view",
        null
      )
    ).toThrowError("Not found");
  });

  it("Admin File Isolation: Admin cannot access non-owned file content", async () => {
    const nodesCol = await collections.nodes();
    const nodeA = await nodesCol.findOne({ _id: nodeAId });

    // Admin tries to view User A's file
    expect(() =>
      authorize(
        { type: "user", id: userBId, role: "admin", email: "admin@example.com" },
        "view",
        nodeA
      )
    ).toThrowError("Not found");
  });

  it("CSRF: Mutating requests from foreign origins are blocked with 403", () => {
    const foreignReq = new NextRequest("http://localhost:3000/api/nodes/folder", {
      method: "POST",
      headers: {
        origin: "https://evil-cross-origin.com",
      },
    });

    const res = proxy(foreignReq);
    expect(res.status).toBe(403);
  });

  it("Brute Force Rate Limiting: Blocks after exceeding threshold", async () => {
    const key = `test_limit_${Date.now()}`;
    const maxAttempts = 3;

    for (let i = 0; i < maxAttempts; i++) {
      const res = await checkRateLimit(key, maxAttempts, 60);
      expect(res.allowed).toBe(true);
    }

    // 4th attempt must be rejected
    const blockedRes = await checkRateLimit(key, maxAttempts, 60);
    expect(blockedRes.allowed).toBe(false);
  });

  it("Legacy unauthenticated endpoints and hardcoded fallback auth are removed", () => {
    const legacyPaths = [
      "src/app/api/files/route.ts",
      "src/app/api/folders/route.ts",
      "src/app/api/auth/route.ts",
      "src/lib/auth.ts",
    ];
    for (const rel of legacyPaths) {
      expect(fs.existsSync(path.resolve(process.cwd(), rel))).toBe(false);
    }
  });

  it("SSRF: Bucket endpoint rejects internal, loopback, HTTP, and non-R2 hosts", async () => {
    const usersCol = await collections.users();
    const userDoc: UserDoc = {
      _id: userAId,
      email: "ssrf-tester@example.com",
      name: "Tester",
      passwordHash: "hash",
      role: "member",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.deleteMany({ _id: userAId });
    await usersCol.insertOne(userDoc);
    const { token } = await createSession(userDoc, "127.0.0.1", null, true);

    for (const badEndpoint of [
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:27017/",
      "https://evil-attacker.example.com",
      "https://user:pass@acc1.r2.cloudflarestorage.com",
    ]) {
      const req = new NextRequest("http://localhost:3000/api/admin/buckets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({
          label: "Bad Bucket",
          cloudAccountId: "acc12345",
          bucketName: "valid-bucket-name",
          accessKeyId: "key123",
          secretAccessKey: "sec123",
          endpoint: badEndpoint,
        }),
      });
      const res = await addBucketRoute(req);
      expect(res.status).toBe(400);
    }
  });

  it("Regex escaping & cross-tenant folder ownership: prevents dotted email match & foreign parent copy", async () => {
    const usersCol = await collections.users();
    const sharesCol = await collections.shares();
    await usersCol.deleteMany({});
    await sharesCol.deleteMany({});

    await usersCol.insertMany([
      {
        _id: userAId,
        email: "owner@example.com",
        name: "Owner",
        passwordHash: "hash",
        role: "owner",
        status: "active",
        failedLogins: 0,
        createdAt: new Date(),
      },
      {
        _id: userBId,
        email: "u.er1@example.com",
        name: "Lookalike",
        passwordHash: "hash",
        role: "member",
        status: "active",
        failedLogins: 0,
        createdAt: new Date(),
      },
    ]);

    await createShare({
      nodeId: nodeAId,
      ownerId: userAId,
      kind: "email",
      email: "user1@example.com",
    });

    const sharedWithDot = await listSharedWithMe("u.er1@example.com", userBId);
    expect(sharedWithDot.length).toBe(0);

    const folderA = await createFolderNode(userAId, "Owner Folder", null);
    const folderB = await createFolderNode(userBId, "Member Folder", null);

    await expect(copyNode(folderB._id, userBId, folderA._id)).rejects.toThrowError(
      "Target folder not found"
    );
  });

  it("2FA disable enforces mandatory MFA for owner/admin and password check for members", async () => {
    const usersCol = await collections.users();
    await usersCol.deleteMany({});

    const passHash = await hashPassword("MemberSecurePass_2026!");
    const ownerDoc: UserDoc = {
      _id: userAId,
      email: "owner2@example.com",
      name: "Owner",
      passwordHash: passHash,
      role: "owner",
      status: "active",
      totp: { secretEnc: { iv: "00", ct: "00", tag: "00" }, enabledAt: new Date(), lastUsedStep: 0 },
      failedLogins: 0,
      createdAt: new Date(),
    };
    const memberDoc: UserDoc = {
      _id: userBId,
      email: "member2@example.com",
      name: "Member",
      passwordHash: passHash,
      role: "member",
      status: "active",
      totp: { secretEnc: { iv: "00", ct: "00", tag: "00" }, enabledAt: new Date(), lastUsedStep: 0 },
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertMany([ownerDoc, memberDoc]);

    const ownerSess = await createSession(ownerDoc, "127.0.0.1", null, true);
    const ownerRes = await disableTotpRoute(
      new NextRequest("http://localhost:3000/api/auth/totp/disable", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${ownerSess.token}`,
        },
        body: JSON.stringify({ password: "MemberSecurePass_2026!" }),
      })
    );
    expect(ownerRes.status).toBe(403);

    const memberSess = await createSession(memberDoc, "127.0.0.1", null, true);
    const wrongPwRes = await disableTotpRoute(
      new NextRequest("http://localhost:3000/api/auth/totp/disable", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${memberSess.token}`,
        },
        body: JSON.stringify({ password: "WrongPassword!" }),
      })
    );
    expect(wrongPwRes.status).toBe(400);

    const okRes = await disableTotpRoute(
      new NextRequest("http://localhost:3000/api/auth/totp/disable", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${memberSess.token}`,
        },
        body: JSON.stringify({ password: "MemberSecurePass_2026!" }),
      })
    );
    expect(okRes.status).toBe(200);
  });
});
