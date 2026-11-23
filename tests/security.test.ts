import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { collections, NodeDoc } from "../src/lib/db";
import { authorize } from "../src/lib/authz";
import { proxy } from "../src/proxy";
import { NextRequest } from "next/server";
import { checkRateLimit } from "../src/lib/auth/ratelimit";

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
});
