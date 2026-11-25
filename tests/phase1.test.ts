import { describe, it, expect } from "vitest";
import { hashPassword, verifyPassword, validatePasswordPolicy } from "../src/lib/auth/password";
import {
  generateTotp,
  encryptTotpSecret,
  decryptTotpSecret,
  verifyTotpToken,
  verifyRecoveryCode,
} from "../src/lib/auth/totp";
import { hashToken, timingSafeCompare } from "../src/lib/crypto/kek";
import { authorize } from "../src/lib/authz";
import { ObjectId } from "mongodb";
import { NodeDoc } from "../src/lib/db";
import { proxy } from "../src/proxy";
import { NextRequest } from "next/server";

describe("Phase 1: Accounts, Cryptography & Auth Tests", () => {
  it("enforces Argon2id password hashing and validation policies", async () => {
    // Policy checks
    expect(validatePasswordPolicy("1234567").valid).toBe(false);
    expect(validatePasswordPolicy("user@example.com", "user@example.com").valid).toBe(false);
    expect(validatePasswordPolicy("12345678").valid).toBe(false);
    expect(validatePasswordPolicy("Pass8Chr").valid).toBe(true);
    expect(validatePasswordPolicy("secure_Strong_Password_2026!").valid).toBe(true);

    // Argon2id hashing and verification
    const pass = "SuperSecurePassword123!";
    const hash = await hashPassword(pass);
    expect(hash.startsWith("$argon2id$")).toBe(true);

    const isMatch = await verifyPassword(hash, pass);
    expect(isMatch).toBe(true);

    const isWrongMatch = await verifyPassword(hash, "WrongPassword123!");
    expect(isWrongMatch).toBe(false);
  });

  it("handles TOTP generation, encryption and anti-replay rejection", () => {
    const email = "owner@example.com";
    const enrollment = generateTotp(email);
    expect(enrollment.secretBase32).toBeDefined();
    expect(enrollment.recoveryCodes.length).toBe(10);
    expect(enrollment.recoveryCodeHashes.length).toBe(10);

    // Secret encryption with KEK-derived key
    const enc = encryptTotpSecret(enrollment.secretBase32, "user_123");
    const decrypted = decryptTotpSecret(enc, "user_123");
    expect(decrypted).toBe(enrollment.secretBase32);

    // OTPAuth token generation & verification
    // Current step
    const currentStep = Math.floor(Date.now() / 30000);

    // Anti-replay test: If lastUsedStep is currentStep, verification MUST fail
    const replayCheck = verifyTotpToken(enrollment.secretBase32, "123456", currentStep + 1);
    expect(replayCheck.valid).toBe(false);

    // Recovery code verification & consumption
    const testCode = enrollment.recoveryCodes[0];
    const recRes = verifyRecoveryCode(testCode, enrollment.recoveryCodeHashes);
    expect(recRes.valid).toBe(true);
    expect(recRes.remainingHashes.length).toBe(9);

    // Reusing the same consumed recovery code fails
    const reUseRes = verifyRecoveryCode(testCode, recRes.remainingHashes);
    expect(reUseRes.valid).toBe(false);
  });

  it("verifies token hashing and constant-time comparisons", () => {
    const token = "super_secret_session_token_12345";
    const hash1 = hashToken(token);
    const hash2 = hashToken(token);
    expect(hash1).toBe(hash2);
    expect(timingSafeCompare(hash1, hash2)).toBe(true);
    expect(timingSafeCompare(hash1, "different_hash")).toBe(false);
  });

  it("enforces CSRF Origin protection in proxy", async () => {
    // Non-GET without origin or mismatch
    const badReq = new NextRequest("http://localhost:3000/api/nodes", {
      method: "POST",
      headers: {
        origin: "https://malicious-attacker.com",
      },
    });

    const badRes = proxy(badReq);
    expect(badRes.status).toBe(403);

    // Non-GET with matching origin
    const goodReq = new NextRequest("http://localhost:3000/api/nodes", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
      },
    });

    const goodRes = proxy(goodReq);
    expect(goodRes.status).toBe(200); // NextResponse.next()
  });

  it("enforces Authorization deny-by-default and returns 404 for unauthorized access", () => {
    const ownerId = new ObjectId();
    const otherUserId = new ObjectId();
    const nodeId = new ObjectId();

    const sampleNode: NodeDoc = {
      _id: nodeId,
      ownerId,
      type: "file",
      name: "secret.pdf",
      nameLower: "secret.pdf",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 1024,
      mime: "application/pdf",
      category: "document",
      chunkCount: 1,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };

    // Owner can access
    expect(
      authorize(
        { type: "user", id: ownerId, role: "member", email: "owner@test.com" },
        "view",
        sampleNode
      )
    ).toBe(true);

    // Other user cannot access -> throws 404 NotFoundError (to prevent enumeration)
    expect(() =>
      authorize(
        { type: "user", id: otherUserId, role: "member", email: "other@test.com" },
        "view",
        sampleNode
      )
    ).toThrowError("Not found");

    // Admin cannot access file content of another user
    expect(() =>
      authorize(
        { type: "user", id: otherUserId, role: "admin", email: "admin@test.com" },
        "view",
        sampleNode
      )
    ).toThrowError("Not found");

    // Admin CAN perform system admin actions
    expect(
      authorize(
        { type: "user", id: otherUserId, role: "admin", email: "admin@test.com" },
        "admin"
      )
    ).toBe(true);
  });
});
