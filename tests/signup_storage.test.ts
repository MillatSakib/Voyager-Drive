import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { collections, UserDoc } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { hashPassword } from "../src/lib/auth/password";
import { initUpload, writeChunk, completeUpload } from "../src/lib/storage/pipeline";
import { POST as signupRoute } from "../src/app/api/auth/signup/route";
import { POST as signupResendRoute } from "../src/app/api/auth/signup/resend/route";
import { POST as signupVerifyRoute } from "../src/app/api/auth/signup/verify/route";
import { GET as listBucketsRoute, POST as addBucketRoute } from "../src/app/api/admin/buckets/route";
import { GET as sectorMapRoute } from "../src/app/api/admin/sector-map/route";
import { POST as scanRoute } from "../src/app/api/maintenance/scan/route";
import { POST as healRoute } from "../src/app/api/maintenance/heal/route";

describe("Public Signup, Email OTP Verification & Per-User Storage", () => {
  const memoryStore = new MemoryChunkStore();

  beforeEach(async () => {
    setChunkStore(memoryStore);
    const [usersCol, sessionsCol, otpsCol, outboxCol, rateLimitsCol, bucketsCol, nodesCol, chunksCol, uploadsCol] =
      await Promise.all([
        collections.users(),
        collections.sessions(),
        collections.otps(),
        collections.emailOutbox(),
        collections.rateLimits(),
        collections.buckets(),
        collections.nodes(),
        collections.chunks(),
        collections.uploads(),
      ]);

    await Promise.all([
      usersCol.deleteMany({}),
      sessionsCol.deleteMany({}),
      otpsCol.deleteMany({}),
      outboxCol.deleteMany({}),
      rateLimitsCol.deleteMany({}),
      bucketsCol.deleteMany({}),
      nodesCol.deleteMany({}),
      chunksCol.deleteMany({}),
      uploadsCol.deleteMany({}),
    ]);
  });

  it("removes legacy /setup route and /api/auth/setup endpoint", () => {
    expect(fs.existsSync(path.resolve(process.cwd(), "src/app/(auth)/setup/page.tsx"))).toBe(false);
    expect(fs.existsSync(path.resolve(process.cwd(), "src/app/api/auth/setup/route.ts"))).toBe(false);
  });

  it("enforces email OTP verification, attempt limits, resend cooldown, and creates active member session", async () => {
    // Seed an already registered user to test duplicate email check
    const usersCol = await collections.users();
    await usersCol.insertOne({
      _id: new ObjectId(),
      email: "existing@example.com",
      name: "Existing",
      passwordHash: await hashPassword("ExistingStrongPass_2026!"),
      role: "member",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    } as UserDoc);

    // 1. Weak/too-short password (<8 chars) rejected
    const weakRes = await signupRoute(
      new NextRequest("http://localhost:3000/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Alice", email: "alice@example.com", password: "seven77" }),
      })
    );
    expect(weakRes.status).toBe(400);

    // 8-character password is accepted by signup policy
    const eightCharRes = await signupRoute(
      new NextRequest("http://localhost:3000/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "EightChar", email: "eightchar@example.com", password: "Pass8Chr" }),
      })
    );
    expect(eightCharRes.status).toBe(200);

    // 2. Duplicate email rejected with 409
    const dupRes = await signupRoute(
      new NextRequest("http://localhost:3000/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Duplicate",
          email: "existing@example.com",
          password: "BrandNewStrongPassword_2026!",
        }),
      })
    );
    expect(dupRes.status).toBe(409);

    // 3. Valid signup request issues challenge + queued OTP without creating user yet
    const startRes = await signupRoute(
      new NextRequest("http://localhost:3000/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Alice SignUp",
          email: "Alice@Example.com",
          password: "AliceStrongPassword_2026!",
        }),
      })
    );
    expect(startRes.status).toBe(200);
    const startData = await startRes.json();
    expect(startData.verificationRequired).toBe(true);
    expect(startData.email).toBe("alice@example.com");
    expect(typeof startData.verificationToken).toBe("string");

    // User is NOT in users collection until verified
    expect(await usersCol.findOne({ email: "alice@example.com" })).toBeNull();

    // OTP stored hashed in otps, plaintext sent via outbox
    const otpsCol = await collections.otps();
    const outboxCol = await collections.emailOutbox();
    const firstMail = await outboxCol.findOne({ to: "alice@example.com", template: "otp" });
    const firstCode = String(firstMail?.payload?.code || "");
    expect(firstCode).toMatch(/^\d{6}$/);

    const otpDocBefore = await otpsCol.findOne({ email: "alice@example.com", purpose: "signup_verify" });
    expect(otpDocBefore).not.toBeNull();
    expect(otpDocBefore?.codeHash).not.toBe(firstCode);

    // 4. Exhaust 5 invalid code attempts -> invalidates OTP
    const wrongCode = firstCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      const badVerify = await signupVerifyRoute(
        new NextRequest("http://localhost:3000/api/auth/signup/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ verificationToken: startData.verificationToken, code: wrongCode }),
        })
      );
      expect(badVerify.status).toBe(401);
    }
    expect(await otpsCol.findOne({ email: "alice@example.com", purpose: "signup_verify" })).toBeNull();

    // Even the previously valid code is now rejected
    const expiredAttempt = await signupVerifyRoute(
      new NextRequest("http://localhost:3000/api/auth/signup/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verificationToken: startData.verificationToken, code: firstCode }),
      })
    );
    expect(expiredAttempt.status).toBe(401);

    // 5. Resend issues a fresh code and respects 30s cooldown on immediate second call
    const resendOk = await signupResendRoute(
      new NextRequest("http://localhost:3000/api/auth/signup/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verificationToken: startData.verificationToken }),
      })
    );
    expect(resendOk.status).toBe(200);

    const resendTooFast = await signupResendRoute(
      new NextRequest("http://localhost:3000/api/auth/signup/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verificationToken: startData.verificationToken }),
      })
    );
    expect(resendTooFast.status).toBe(429);

    const mails = await outboxCol
      .find({ to: "alice@example.com", template: "otp" })
      .sort({ createdAt: -1 })
      .toArray();
    const freshCode = String(mails[0]?.payload?.code || "");
    expect(freshCode).toMatch(/^\d{6}$/);

    // 6. Verify fresh code -> creates active member + sets session cookie
    const verifyOk = await signupVerifyRoute(
      new NextRequest("http://localhost:3000/api/auth/signup/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verificationToken: startData.verificationToken, code: freshCode }),
      })
    );
    expect(verifyOk.status).toBe(200);
    const verifyData = await verifyOk.json();
    expect(verifyData.user.role).toBe("member");
    expect(verifyData.user.email).toBe("alice@example.com");
    expect(verifyOk.cookies.get(SESSION_COOKIE_NAME)?.value).toBeTruthy();

    const createdUser = await usersCol.findOne({ email: "alice@example.com" });
    expect(createdUser?.status).toBe("active");
    expect(createdUser?.role).toBe("member");
    expect(await otpsCol.findOne({ email: "alice@example.com", purpose: "signup_verify" })).toBeNull();
  });

  it("allows any signed-up member to connect their own storage, upload isolated files, and scan/heal their own buckets", async () => {
    const signupAndVerify = async (name: string, email: string, password: string) => {
      const sRes = await signupRoute(
        new NextRequest("http://localhost:3000/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, email, password }),
        })
      );
      const sData = await sRes.json();
      const mail = await (await collections.emailOutbox()).findOne({ to: email.toLowerCase(), template: "otp" });
      const vRes = await signupVerifyRoute(
        new NextRequest("http://localhost:3000/api/auth/signup/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            verificationToken: sData.verificationToken,
            code: String(mail?.payload?.code),
          }),
        })
      );
      const vData = await vRes.json();
      const sessionToken = vRes.cookies.get(SESSION_COOKIE_NAME)!.value;
      return { userId: vData.user.id as string, sessionToken };
    };

    const alice = await signupAndVerify("Alice", "alice-drive@example.com", "AliceStoragePass_2026!");
    const bob = await signupAndVerify("Bob", "bob-drive@example.com", "BobStoragePass_2026!");

    // 1. Alice adds her own R2 bucket
    const aliceBucketRes = await addBucketRoute(
      new NextRequest("http://localhost:3000/api/admin/buckets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${alice.sessionToken}`,
        },
        body: JSON.stringify({
          label: "Alice Personal R2",
          cloudAccountId: "aliceacct01",
          cloudAccountAlias: "Alice CF",
          bucketName: "alice-personal-bucket",
          accessKeyId: "alice-key",
          secretAccessKey: "alice-secret",
          capacityBytes: 50 * 1024 * 1024,
        }),
      })
    );
    expect(aliceBucketRes.status).toBe(200);
    const aliceBucketData = await aliceBucketRes.json();
    const aliceBucketId = aliceBucketData.bucket.id as string;

    // 2. Bob sees 0 buckets before adding his own
    const bobListEmpty = await listBucketsRoute(
      new NextRequest("http://localhost:3000/api/admin/buckets", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${bob.sessionToken}` },
      })
    );
    expect((await bobListEmpty.json()).buckets).toHaveLength(0);

    // 3. Bob adds his own R2 bucket
    const bobBucketRes = await addBucketRoute(
      new NextRequest("http://localhost:3000/api/admin/buckets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${bob.sessionToken}`,
        },
        body: JSON.stringify({
          label: "Bob Personal R2",
          cloudAccountId: "bobacct02",
          cloudAccountAlias: "Bob CF",
          bucketName: "bob-personal-bucket",
          accessKeyId: "bob-key",
          secretAccessKey: "bob-secret",
          capacityBytes: 50 * 1024 * 1024,
        }),
      })
    );
    expect(bobBucketRes.status).toBe(200);

    // 4. Bob uploads a file -> stored strictly in Bob's bucket
    const bobBuf = Buffer.from("Bob private encrypted payload");
    const upload = await initUpload({
      ownerId: new ObjectId(bob.userId),
      name: "bob-notes.txt",
      size: bobBuf.length,
      mime: "text/plain",
    });
    await writeChunk(upload.uploadId, 0, bobBuf, new ObjectId(bob.userId));
    await completeUpload(upload.uploadId, new ObjectId(bob.userId));

    const bobMapRes = await sectorMapRoute(
      new NextRequest("http://localhost:3000/api/admin/sector-map", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${bob.sessionToken}` },
      })
    );
    const bobMapData = await bobMapRes.json();
    expect(bobMapData.buckets).toHaveLength(1);
    expect(bobMapData.buckets[0].label).toBe("Bob Personal R2");
    expect(bobMapData.buckets[0].occupied.length).toBeGreaterThan(0);

    // 5. Bob can scan & heal his own files, but cannot scan Alice's bucketId
    const bobScanSelf = await scanRoute(
      new NextRequest("http://localhost:3000/api/maintenance/scan", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${bob.sessionToken}`,
        },
        body: JSON.stringify({}),
      })
    );
    expect(bobScanSelf.status).toBe(200);
    expect((await bobScanSelf.json()).healthy).toBeGreaterThanOrEqual(1);

    const bobHealSelf = await healRoute(
      new NextRequest("http://localhost:3000/api/maintenance/heal", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${bob.sessionToken}`,
        },
        body: JSON.stringify({}),
      })
    );
    expect(bobHealSelf.status).toBe(200);

    const bobScanAliceBucket = await scanRoute(
      new NextRequest("http://localhost:3000/api/maintenance/scan", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${bob.sessionToken}`,
        },
        body: JSON.stringify({ bucketId: aliceBucketId }),
      })
    );
    expect(bobScanAliceBucket.status).toBe(404);
  });
});
