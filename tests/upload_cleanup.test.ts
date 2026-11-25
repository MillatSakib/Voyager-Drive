import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { NextRequest } from "next/server";
import { collections, ensureIndexes, getDb } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { BucketRef } from "../src/lib/storage/ChunkStore";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { env } from "../src/lib/env";
import {
  abortUpload,
  cleanupStaleUploads,
  completeUpload,
  initUpload,
  resolveUploadChunkSize,
  VERCEL_SAFE_CHUNK_SIZE_BYTES,
  writeChunk,
} from "../src/lib/storage/pipeline";
import {
  HttpRequestError,
  parseApiJsonResponse,
  retryTransientAsync,
} from "../src/lib/utils";
import { runStaleUploadSweepIfDue } from "../src/lib/jobs/cleanup";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { POST as abortPostRoute } from "../src/app/api/uploads/[id]/abort/route";
import {
  GET as cleanupGetRoute,
  POST as cleanupPostRoute,
} from "../src/app/api/maintenance/cleanup-uploads/route";

describe("Stale & Interrupted Upload Garbage Collection", () => {
  const ownerId = new ObjectId();
  const memberId = new ObjectId();
  const bucketId = new ObjectId();
  let store: MemoryChunkStore;

  beforeEach(async () => {
    store = new MemoryChunkStore();
    setChunkStore(store);

    const [bucketsCol, nodesCol, chunksCol, uploadsCol, usersCol, jobLocksCol, sessionsCol] =
      await Promise.all([
        collections.buckets(),
        collections.nodes(),
        collections.chunks(),
        collections.uploads(),
        collections.users(),
        collections.jobLocks(),
        collections.sessions(),
      ]);

    await Promise.all([
      bucketsCol.deleteMany({}),
      nodesCol.deleteMany({}),
      chunksCol.deleteMany({}),
      uploadsCol.deleteMany({}),
      usersCol.deleteMany({}),
      jobLocksCol.deleteMany({}),
      sessionsCol.deleteMany({}),
    ]);

    await usersCol.insertMany([
      {
        _id: ownerId,
        email: "owner@example.com",
        name: "Owner",
        role: "owner",
        status: "active",
        passwordHash: "hash",
        failedLogins: 0,
        createdAt: new Date(),
      },
      {
        _id: memberId,
        email: "member@example.com",
        name: "Member",
        role: "member",
        status: "active",
        passwordHash: "hash",
        failedLogins: 0,
        createdAt: new Date(),
      },
    ]);

    await bucketsCol.insertMany([
      {
        _id: bucketId,
        ownerId,
        label: "Primary Bucket",
        cloudAccountId: "acc_1",
        cloudAccountAlias: "Primary",
        bucketName: "primary-bucket",
        endpoint: "https://acc_1.r2.cloudflarestorage.com",
        credsEnc: { iv: "", ct: "", tag: "" },
        capacityBytes: 1024 * 1024 * 1024,
        usedBytes: 0,
        reservedBytes: 0,
        nextSlot: 0,
        freeSlots: [],
        status: "active",
        createdAt: new Date(),
      },
      {
        _id: new ObjectId(),
        ownerId: memberId,
        label: "Member Bucket",
        cloudAccountId: "acc_2",
        cloudAccountAlias: "Member",
        bucketName: "member-bucket",
        endpoint: "https://acc_2.r2.cloudflarestorage.com",
        credsEnc: { iv: "", ct: "", tag: "" },
        capacityBytes: 1024 * 1024 * 1024,
        usedBytes: 0,
        reservedBytes: 0,
        nextSlot: 0,
        freeSlots: [],
        status: "active",
        createdAt: new Date(),
      },
    ]);
  });

  it("sets 2-hour idle expiry on initUpload and refreshes it on writeChunk", async () => {
    const beforeInit = Date.now();
    const init = await initUpload({
      ownerId,
      name: "partial.bin",
      size: 2048,
    });

    const uploadsCol = await collections.uploads();
    const doc1 = await uploadsCol.findOne({ _id: new ObjectId(init.uploadId) });
    expect(doc1).toBeTruthy();
    const expectedMin = beforeInit + env.UPLOAD_IDLE_MINUTES * 60_000 - 2000;
    expect(doc1!.expiresAt.getTime()).toBeGreaterThanOrEqual(expectedMin);

    // Backdate expiry and verify writeChunk extends the 2-hour idle window
    await uploadsCol.updateOne(
      { _id: doc1!._id },
      { $set: { expiresAt: new Date(Date.now() + 60_000) } }
    );
    await writeChunk(init.uploadId, 0, Buffer.alloc(2048, 1), ownerId);

    const doc2 = await uploadsCol.findOne({ _id: doc1!._id });
    expect(doc2!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 100 * 60_000);
  });

  it("cleans up partial 90% upload after 2 hours idle, deleting cloud objects and reclaiming bucket bytes", async () => {
    const init = await initUpload({
      ownerId,
      name: "interrupted.zip",
      size: 1024,
    });
    await writeChunk(init.uploadId, 0, Buffer.alloc(1024, 7), ownerId);

    const bucketsCol = await collections.buckets();
    const chunksCol = await collections.chunks();
    const nodesCol = await collections.nodes();
    const uploadsCol = await collections.uploads();

    const chunkDoc = await chunksCol.findOne({ fileId: new ObjectId(init.nodeId) });
    expect(chunkDoc).toBeTruthy();
    const objectKey = chunkDoc!.copies[0].objectKey;
    const bucketRef = { _id: bucketId.toString() } as BucketRef;
    expect(await store.head(bucketRef, objectKey)).not.toBeNull();

    const bucketBefore = await bucketsCol.findOne({ _id: bucketId });
    expect(bucketBefore!.usedBytes).toBeGreaterThan(0);

    // Active upload within 2h window must NOT be touched
    const earlyRes = await cleanupStaleUploads();
    expect(earlyRes.cleaned).toBe(0);
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(init.nodeId) })).toBe(1);

    // Simulate >2 hours idle
    const staleDate = new Date(Date.now() - 125 * 60_000);
    await uploadsCol.updateOne({ _id: new ObjectId(init.uploadId) }, { $set: { expiresAt: staleDate } });
    await nodesCol.updateOne({ _id: new ObjectId(init.nodeId) }, { $set: { updatedAt: staleDate } });

    const res = await cleanupStaleUploads();
    expect(res.cleaned).toBe(1);
    expect(res.failed).toBe(0);
    expect(res.freedBytes).toBe(chunkDoc!.cipherSize);

    // Cloud object, DB records, and bucket usedBytes must all be cleaned
    expect(await store.head(bucketRef, objectKey)).toBeNull();
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(init.nodeId) })).toBe(0);
    expect(await nodesCol.countDocuments({ _id: new ObjectId(init.nodeId) })).toBe(0);
    expect(await uploadsCol.countDocuments({ _id: new ObjectId(init.uploadId) })).toBe(0);

    const bucketAfter = await bucketsCol.findOne({ _id: bucketId });
    expect(bucketAfter!.usedBytes).toBe(0);
  });

  it("cleans up orphaned uploading nodes whose UploadDoc is missing and preserves ready files", async () => {
    const staleInit = await initUpload({ ownerId, name: "orphan.zip", size: 512 });
    await writeChunk(staleInit.uploadId, 0, Buffer.alloc(512, 3), ownerId);

    const readyInit = await initUpload({ ownerId, name: "finished.zip", size: 512 });
    await writeChunk(readyInit.uploadId, 0, Buffer.alloc(512, 9), ownerId);
    await completeUpload(readyInit.uploadId, ownerId);

    const uploadsCol = await collections.uploads();
    const nodesCol = await collections.nodes();
    const chunksCol = await collections.chunks();

    // Remove UploadDoc (simulating legacy TTL expiry) and age node > 2 hours
    await uploadsCol.deleteOne({ _id: new ObjectId(staleInit.uploadId) });
    await nodesCol.updateOne(
      { _id: new ObjectId(staleInit.nodeId) },
      { $set: { updatedAt: new Date(Date.now() - 130 * 60_000) } }
    );

    const res = await cleanupStaleUploads();
    expect(res.cleaned).toBe(1);

    // Orphan deleted, completed file untouched
    expect(await nodesCol.findOne({ _id: new ObjectId(staleInit.nodeId) })).toBeNull();
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(staleInit.nodeId) })).toBe(0);
    expect(await nodesCol.findOne({ _id: new ObjectId(readyInit.nodeId) })).not.toBeNull();
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(readyInit.nodeId) })).toBe(1);
  });

  it("retains failed chunks for retry when cloud delete transiently fails, then cleans on recovery", async () => {
    let failDelete = true;
    const underlying = new MemoryChunkStore();
    setChunkStore({
      put: (b, k, body) => underlying.put(b, k, body),
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      probe: (b) => underlying.probe(b),
      async delete(b, k) {
        if (failDelete) throw new Error("Simulated transient R2 503");
        return underlying.delete(b, k);
      },
    });

    const init = await initUpload({ ownerId, name: "retry.zip", size: 256 });
    await writeChunk(init.uploadId, 0, Buffer.alloc(256, 2), ownerId);

    const uploadsCol = await collections.uploads();
    const nodesCol = await collections.nodes();
    const chunksCol = await collections.chunks();
    const staleDate = new Date(Date.now() - 130 * 60_000);
    await uploadsCol.updateOne({ _id: new ObjectId(init.uploadId) }, { $set: { expiresAt: staleDate } });
    await nodesCol.updateOne({ _id: new ObjectId(init.nodeId) }, { $set: { updatedAt: staleDate } });

    // First sweep fails transiently -> keeps chunk + marks node "deleting" for retry
    const first = await cleanupStaleUploads();
    expect(first.failed).toBe(1);
    expect(first.cleaned).toBe(0);
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(init.nodeId) })).toBe(1);

    // Storage recovers -> second sweep succeeds
    failDelete = false;
    const second = await cleanupStaleUploads();
    expect(second.cleaned).toBe(1);
    expect(second.failed).toBe(0);
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(init.nodeId) })).toBe(0);
    expect(await nodesCol.countDocuments({ _id: new ObjectId(init.nodeId) })).toBe(0);
  });

  it("cleans up a chunk if abortUpload runs concurrently while store.put is in flight", async () => {
    let uploadIdToAbort = "";
    const underlying = new MemoryChunkStore();
    setChunkStore({
      async put(b, k, body) {
        await underlying.put(b, k, body);
        // Simulate beacon/cancel arriving right as R2 put finishes
        await abortUpload(uploadIdToAbort, ownerId);
      },
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      delete: (b, k) => underlying.delete(b, k),
      probe: (b) => underlying.probe(b),
    });

    const init = await initUpload({ ownerId, name: "race.zip", size: 128 });
    uploadIdToAbort = init.uploadId;

    await expect(writeChunk(init.uploadId, 0, Buffer.alloc(128, 4), ownerId)).rejects.toThrow(
      /aborted/i
    );

    const bucketsCol = await collections.buckets();
    const chunksCol = await collections.chunks();
    const nodesCol = await collections.nodes();
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(init.nodeId) })).toBe(0);
    expect(await nodesCol.countDocuments({ _id: new ObjectId(init.nodeId) })).toBe(0);
    const bucket = await bucketsCol.findOne({ _id: bucketId });
    expect(bucket!.usedBytes).toBe(0);
    expect(bucket!.reservedBytes).toBe(0);
  });

  it("drops legacy TTL index on uploads during ensureIndexes", async () => {
    const db = await getDb();
    await db.collection("uploads").dropIndex("expiresAt_1").catch(() => {});
    await db.collection("uploads").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

    await ensureIndexes();

    const indexes = await db.collection("uploads").indexes();
    const expiresIdx = indexes.find((idx) => idx.name === "expiresAt_1") as
      | { name?: string; expireAfterSeconds?: number }
      | undefined;
    expect(expiresIdx).toBeDefined();
    expect(expiresIdx!.expireAfterSeconds).toBeUndefined();
  });

  it("acquires distributed jobLock once within cooldown in runStaleUploadSweepIfDue", async () => {
    const first = await runStaleUploadSweepIfDue();
    expect(first).not.toBeNull();

    // Second invocation within 10m lease should skip
    const second = await runStaleUploadSweepIfDue();
    expect(second).toBeNull();

    // Forced sweep bypasses cooldown
    const forced = await runStaleUploadSweepIfDue(true);
    expect(forced).not.toBeNull();
  });

  it("supports POST /api/uploads/[id]/abort beacon and CRON_SECRET / user-scoped cleanup-uploads API", async () => {
    const usersCol = await collections.users();
    const memberDoc = (await usersCol.findOne({ _id: memberId }))!;
    const { token } = await createSession(memberDoc, "127.0.0.1", "vitest", true);

    // Member starts an upload
    const init = await initUpload({ ownerId: memberId, name: "beacon.bin", size: 256 });
    await writeChunk(init.uploadId, 0, Buffer.alloc(256, 5), memberId);

    // POST /api/uploads/[id]/abort cleans it immediately
    const abortReq = new NextRequest(`http://localhost:3000/api/uploads/${init.uploadId}/abort`, {
      method: "POST",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
        "user-agent": "vitest",
      },
    });
    const abortRes = await abortPostRoute(abortReq, {
      params: Promise.resolve({ id: init.uploadId }),
    });
    const abortData = await abortRes.json();
    expect(abortRes.status).toBe(200);
    expect(abortData.aborted).toBe(true);

    // Seed two stale uploads: one owned by ownerId, one owned by memberId
    const ownerStale = await initUpload({ ownerId, name: "owner-stale.bin", size: 128 });
    await writeChunk(ownerStale.uploadId, 0, Buffer.alloc(128, 1), ownerId);
    const memberStale = await initUpload({ ownerId: memberId, name: "member-stale.bin", size: 128 });
    await writeChunk(memberStale.uploadId, 0, Buffer.alloc(128, 2), memberId);

    const staleTime = new Date(Date.now() - 10 * 60_000); // 10 min idle
    const nodesCol = await collections.nodes();
    await nodesCol.updateMany({}, { $set: { updatedAt: staleTime } });

    // Unauthenticated request rejected
    const unauthRes = await cleanupGetRoute(
      new NextRequest("http://localhost:3000/api/maintenance/cleanup-uploads")
    );
    expect(unauthRes.status).toBe(401);

    // Member POST cleanup with minIdleMinutes=5 only cleans memberStale, not ownerStale
    const memberRes = await cleanupPostRoute(
      new NextRequest("http://localhost:3000/api/maintenance/cleanup-uploads", {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
          "user-agent": "vitest",
          "content-type": "application/json",
        },
        body: JSON.stringify({ minIdleMinutes: 5 }),
      })
    );
    const memberData = await memberRes.json();
    expect(memberRes.status).toBe(200);
    expect(memberData.cleaned).toBe(1);
    expect(await nodesCol.findOne({ _id: new ObjectId(memberStale.nodeId) })).toBeNull();
    expect(await nodesCol.findOne({ _id: new ObjectId(ownerStale.nodeId) })).not.toBeNull();

    // CRON_SECRET GET cleans remaining expired uploads globally
    const uploadsCol = await collections.uploads();
    await uploadsCol.updateOne(
      { _id: new ObjectId(ownerStale.uploadId) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );
    const mutableEnv = env as { CRON_SECRET: string };
    mutableEnv.CRON_SECRET = "test-cron-secret-123";
    try {
      const cronRes = await cleanupGetRoute(
        new NextRequest("http://localhost:3000/api/maintenance/cleanup-uploads", {
          headers: { authorization: "Bearer test-cron-secret-123" },
        })
      );
      const cronData = await cronRes.json();
      expect(cronRes.status).toBe(200);
      expect(cronData.cleaned).toBe(1);
      expect(await nodesCol.findOne({ _id: new ObjectId(ownerStale.nodeId) })).toBeNull();
    } finally {
      mutableEnv.CRON_SECRET = "";
    }
  });

  it("caps upload chunkSize to 3 MiB on Vercel serverless while preserving smaller/local sizes", async () => {
    const prevVercel = process.env.VERCEL;
    try {
      delete process.env.VERCEL;
      expect(resolveUploadChunkSize(10 * 1024 * 1024)).toBe(10 * 1024 * 1024);

      process.env.VERCEL = "1";
      expect(resolveUploadChunkSize(10 * 1024 * 1024)).toBe(VERCEL_SAFE_CHUNK_SIZE_BYTES);
      expect(resolveUploadChunkSize(1024 * 1024)).toBe(1024 * 1024);

      const init = await initUpload({
        ownerId,
        name: "vercel-large.zip",
        size: 8 * 1024 * 1024,
      });
      expect(init.chunkSize).toBe(VERCEL_SAFE_CHUNK_SIZE_BYTES);
      expect(init.totalChunks).toBe(3);
    } finally {
      if (prevVercel === undefined) {
        delete process.env.VERCEL;
      } else {
        process.env.VERCEL = prevVercel;
      }
    }
  });

  it("handles plain-text Vercel error bodies safely and retries only transient failures", async () => {
    expect(() =>
      parseApiJsonResponse("A server error has occurred\n", 500, "Chunk upload failed")
    ).toThrowError(HttpRequestError);

    try {
      parseApiJsonResponse("A server error has occurred\n", 500, "Chunk upload failed");
    } catch (err) {
      expect(err).toBeInstanceOf(HttpRequestError);
      const httpErr = err as HttpRequestError;
      expect(httpErr.status).toBe(500);
      expect(httpErr.transient).toBe(true);
      expect(httpErr.message).toContain("Server error (500): A server error has occurred");
      expect(httpErr.message).not.toContain("Unexpected token");
    }

    // Transient 502 retried until success
    let transientCalls = 0;
    const recovered = await retryTransientAsync(
      async () => {
        transientCalls++;
        if (transientCalls < 3) {
          throw new HttpRequestError("Server error (502): Bad Gateway", 502, true);
        }
        return "ok";
      },
      { maxAttempts: 4, baseDelayMs: 5 }
    );
    expect(recovered).toBe("ok");
    expect(transientCalls).toBe(3);

    // Non-transient 400 fails immediately without retry
    let badRequestCalls = 0;
    await expect(
      retryTransientAsync(
        async () => {
          badRequestCalls++;
          parseApiJsonResponse('{"ok":false,"error":"Invalid file size"}', 400, "Upload failed");
        },
        { maxAttempts: 4, baseDelayMs: 5 }
      )
    ).rejects.toThrow("Invalid file size");
    expect(badRequestCalls).toBe(1);
  });
});
