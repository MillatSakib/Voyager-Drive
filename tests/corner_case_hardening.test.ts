import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import crypto from "crypto";
import { collections } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { BucketRef, ChunkStore } from "../src/lib/storage/ChunkStore";
import {
  abortUpload,
  initUpload,
  writeChunk,
  completeUpload,
  cleanupStaleUploads,
  resolveUploadChunkSize,
} from "../src/lib/storage/pipeline";
import { reserveChunkStorage } from "../src/lib/storage/allocator";
import { deleteChunkCopiesAndDoc, reconcilePhysicalStorage } from "../src/lib/storage/cleanup";
import { createFolderNode, restoreNode, trashNode } from "../src/lib/nodes/repo";
import { createShare, createShareSession, validateShareSession } from "../src/lib/shares/repo";
import { createZipStream } from "../src/lib/stream/archive";
import { processOutbox } from "../src/lib/mail/outbox";
import { createSession, validateSession } from "../src/lib/auth/session";
import { createSpeedTracker } from "../src/lib/utils";
import { hashToken } from "../src/lib/crypto/kek";
import { NextRequest } from "next/server";

describe("Universe Corner-Case Zombie/Garbage Hardening", () => {
  const ownerId = new ObjectId();
  const bucketId = new ObjectId();
  let store: MemoryChunkStore;

  beforeEach(async () => {
    store = new MemoryChunkStore();
    setChunkStore(store);

    const [
      bucketsCol,
      nodesCol,
      chunksCol,
      uploadsCol,
      usersCol,
      sharesCol,
      shareSessionsCol,
      starsCol,
      orphanCol,
      outboxCol,
    ] = await Promise.all([
      collections.buckets(),
      collections.nodes(),
      collections.chunks(),
      collections.uploads(),
      collections.users(),
      collections.shares(),
      collections.shareSessions(),
      collections.stars(),
      collections.orphanObjects(),
      collections.emailOutbox(),
    ]);

    await Promise.all([
      bucketsCol.deleteMany({}),
      nodesCol.deleteMany({}),
      chunksCol.deleteMany({}),
      uploadsCol.deleteMany({}),
      usersCol.deleteMany({}),
      sharesCol.deleteMany({}),
      shareSessionsCol.deleteMany({}),
      starsCol.deleteMany({}),
      orphanCol.deleteMany({}),
      outboxCol.deleteMany({}),
    ]);

    await usersCol.insertOne({
      _id: ownerId,
      email: "corner@example.com",
      name: "Corner Tester",
      role: "owner",
      status: "active",
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    });

    await bucketsCol.insertOne({
      _id: bucketId,
      ownerId,
      label: "Primary Bucket",
      cloudAccountId: "cf_acc_corner",
      cloudAccountAlias: "Corner Acc",
      bucketName: "corner-bucket",
      endpoint: "https://cf_acc_corner.r2.cloudflarestorage.com",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 100 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    });
  });

  it("resolveUploadChunkSize caps chunk size at 3 MiB on Vercel runtime", () => {
    const prevVercel = process.env.VERCEL;
    try {
      process.env.VERCEL = "1";
      expect(resolveUploadChunkSize(10 * 1024 * 1024)).toBe(3 * 1024 * 1024);
      delete process.env.VERCEL;
      expect(resolveUploadChunkSize(10 * 1024 * 1024)).toBe(10 * 1024 * 1024);
    } finally {
      if (prevVercel !== undefined) process.env.VERCEL = prevVercel;
      else delete process.env.VERCEL;
    }
  });

  it("concurrent writeChunk vs abortUpload leaves zero orphan ChunkDocs or cloud objects", async () => {
    const init = await initUpload({ ownerId, name: "race.bin", size: 2048 });
    const [writeRes, abortRes] = await Promise.allSettled([
      writeChunk(init.uploadId, 0, Buffer.alloc(2048, 7), ownerId),
      abortUpload(init.uploadId, ownerId),
    ]);

    expect(writeRes.status === "fulfilled" || writeRes.status === "rejected").toBe(true);
    expect(abortRes.status === "fulfilled" || abortRes.status === "rejected").toBe(true);

    // Ensure final sweep leaves completely clean state regardless of interleaving
    await abortUpload(init.uploadId, ownerId).catch(() => {});

    const [nodesCol, chunksCol, uploadsCol, bucketsCol] = await Promise.all([
      collections.nodes(),
      collections.chunks(),
      collections.uploads(),
      collections.buckets(),
    ]);

    expect(await nodesCol.countDocuments({ _id: new ObjectId(init.nodeId) })).toBe(0);
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(init.nodeId) })).toBe(0);
    expect(await uploadsCol.countDocuments({ _id: new ObjectId(init.uploadId) })).toBe(0);

    const b = await bucketsCol.findOne({ _id: bucketId });
    expect(b!.usedBytes).toBe(0);
    expect(b!.reservedBytes).toBe(0);
    expect(await store.list({ _id: bucketId.toString() } as BucketRef)).toHaveLength(0);
  });

  it("concurrent deleteChunkCopiesAndDoc never double-frees usedBytes or duplicates freeSlots", async () => {
    const init = await initUpload({ ownerId, name: "double-free.bin", size: 1024 });
    await writeChunk(init.uploadId, 0, Buffer.alloc(1024, 3), ownerId);
    await completeUpload(init.uploadId, ownerId);

    const chunksCol = await collections.chunks();
    const bucketsCol = await collections.buckets();
    const chunkDoc = await chunksCol.findOne({ fileId: new ObjectId(init.nodeId), index: 0 });
    expect(chunkDoc).not.toBeNull();

    // Force a race where two cleaners try to delete the exact same ChunkDoc snapshot
    const [r1, r2] = await Promise.all([
      deleteChunkCopiesAndDoc(chunkDoc!),
      deleteChunkCopiesAndDoc(chunkDoc!),
    ]);

    expect(r1.freedBytes + r2.freedBytes).toBe(chunkDoc!.cipherSize);
    expect(await chunksCol.countDocuments({ _id: chunkDoc!._id })).toBe(0);

    const b = await bucketsCol.findOne({ _id: bucketId });
    expect(b!.usedBytes).toBe(0);
    expect(b!.freeSlots).toEqual([0]);
  });

  it("concurrent reserveChunkStorage with 1 freeSlot allocates distinct slots instead of duplicate keys", async () => {
    const bucketsCol = await collections.buckets();
    await bucketsCol.updateOne(
      { _id: bucketId },
      { $set: { freeSlots: [0], nextSlot: 5 } }
    );

    const [a1, a2] = await Promise.all([
      reserveChunkStorage(1024, { ownerId }),
      reserveChunkStorage(1024, { ownerId }),
    ]);

    expect(a1.slot).not.toBe(a2.slot);
    expect([a1.slot, a2.slot].sort((x, y) => x - y)).toEqual([0, 5]);

    const b = await bucketsCol.findOne({ _id: bucketId });
    expect(b!.freeSlots).toEqual([]);
    expect(b!.nextSlot).toBe(6);
    expect(b!.reservedBytes).toBe(2048);
  });

  it("cleanupStaleUploads prioritizes retryCount=0 so a permanently failing node never starves fresh cleanups", async () => {
    const nodesCol = await collections.nodes();
    const chunksCol = await collections.chunks();

    const failingNodeId = new ObjectId();
    const healthyNodeId = new ObjectId();
    const failKey = "v1/permanent-fail-key";
    const okKey = "v1/healthy-stale-key";

    await store.put({ _id: bucketId.toString() } as BucketRef, failKey, Buffer.from("fail"));
    await store.put({ _id: bucketId.toString() } as BucketRef, okKey, Buffer.from("ok"));

    const oldDate = new Date(Date.now() - 180 * 60_000);
    await nodesCol.insertMany([
      {
        _id: failingNodeId,
        ownerId,
        type: "file",
        name: "stuck-failing.bin",
        nameLower: "stuck-failing.bin",
        parentId: null,
        ancestors: [],
        size: 4,
        mime: "application/octet-stream",
        category: "other",
        chunkCount: 1,
        protection: "standard",
        health: "ok",
        status: "deleting",
        cleanupRetryCount: 0,
        createdAt: oldDate,
        updatedAt: new Date(oldDate.getTime() - 60_000),
        lastAccessedAt: oldDate,
      },
      {
        _id: healthyNodeId,
        ownerId,
        type: "file",
        name: "fresh-stale.bin",
        nameLower: "fresh-stale.bin",
        parentId: null,
        ancestors: [],
        size: 2,
        mime: "application/octet-stream",
        category: "other",
        chunkCount: 1,
        protection: "standard",
        health: "ok",
        status: "uploading",
        cleanupRetryCount: 0,
        createdAt: oldDate,
        updatedAt: oldDate,
        lastAccessedAt: oldDate,
      },
    ]);

    await chunksCol.insertMany([
      {
        _id: new ObjectId(),
        fileId: failingNodeId,
        kind: "data",
        index: 0,
        plainSize: 4,
        cipherSize: 32,
        nonce: "0123456789abcdef01234567",
        copies: [{ bucketId, objectKey: failKey, slot: 0, role: "primary", sha256: "a", state: "ok" }],
        createdAt: oldDate,
      },
      {
        _id: new ObjectId(),
        fileId: healthyNodeId,
        kind: "data",
        index: 0,
        plainSize: 2,
        cipherSize: 30,
        nonce: "0123456789abcdef01234567",
        copies: [{ bucketId, objectKey: okKey, slot: 1, role: "primary", sha256: "b", state: "ok" }],
        createdAt: oldDate,
      },
    ]);

    // Fail deletes only for failKey
    const flakyStore: ChunkStore = {
      put: (b, k, buf) => store.put(b, k, buf),
      get: (b, k) => store.get(b, k),
      head: (b, k) => store.head(b, k),
      probe: (b) => store.probe(b),
      list: (b) => store.list(b),
      delete: async (b, k) => {
        if (k === failKey) throw new Error("Simulated persistent R2 failure");
        return store.delete(b, k);
      },
    };
    setChunkStore(flakyStore);

    // Run #1 with limit=1 picks failingNode first (older updatedAt) and increments its cleanupRetryCount
    await cleanupStaleUploads({ maxAgeMinutes: 10, limit: 1 });
    const failingAfter1 = await nodesCol.findOne({ _id: failingNodeId });
    expect(failingAfter1?.cleanupRetryCount).toBe(1);

    // Run #2 with limit=1 must skip ahead to healthyNode (cleanupRetryCount=0) instead of starving on failingNode
    await cleanupStaleUploads({ maxAgeMinutes: 10, limit: 1 });
    expect(await nodesCol.findOne({ _id: healthyNodeId })).toBeNull();
    expect(await store.head({ _id: bucketId.toString() } as BucketRef, okKey)).toBeNull();
  });

  it("reconcilePhysicalStorage sweeps unreferenced aged physical objects", async () => {
    const agedTime = new Date(Date.now() - 3 * 3600 * 1000);
    const orphanKey = "v1/crash_orphan_obj";
    await store.put({ _id: bucketId.toString() } as BucketRef, orphanKey, Buffer.from("garbage"));

    // Simulate list() returning old lastModified
    const agedListStore: ChunkStore = {
      put: (b, k, buf) => store.put(b, k, buf),
      get: (b, k) => store.get(b, k),
      head: (b, k) => store.head(b, k),
      delete: (b, k) => store.delete(b, k),
      probe: (b) => store.probe(b),
      list: async (b) => {
        const items = await store.list(b);
        return items.map((item) =>
          item.key === orphanKey ? { ...item, lastModified: agedTime } : item
        );
      },
    };
    setChunkStore(agedListStore);

    const res = await reconcilePhysicalStorage({ bucketId, graceMinutes: 120 });
    expect(res.deleted).toBe(1);
    expect(await store.head({ _id: bucketId.toString() } as BucketRef, orphanKey)).toBeNull();
  });

  it("restoreNode restores nested subfolders and rewrites descendants ancestors when old parent was deleted", async () => {
    const folderA = await createFolderNode(ownerId, "FolderA", null);
    const folderB = await createFolderNode(ownerId, "FolderB", folderA._id);
    const folderC = await createFolderNode(ownerId, "FolderC", folderB._id);

    const init = await initUpload({
      ownerId,
      name: "deep.txt",
      size: 16,
      parentId: folderC._id,
    });
    await writeChunk(init.uploadId, 0, Buffer.alloc(16, 5), ownerId);
    const fileX = await completeUpload(init.uploadId, ownerId);

    // Trash FolderB (trashes FolderB, FolderC, and fileX), then remove FolderA directly to simulate purged parent
    await trashNode(folderB._id, ownerId);
    const nodesCol = await collections.nodes();
    await nodesCol.deleteOne({ _id: folderA._id });

    await restoreNode(folderB._id, ownerId);

    const [bDoc, cDoc, xDoc] = await Promise.all([
      nodesCol.findOne({ _id: folderB._id }),
      nodesCol.findOne({ _id: folderC._id }),
      nodesCol.findOne({ _id: fileX._id }),
    ]);

    expect(bDoc?.status).toBe("ready");
    expect(bDoc?.parentId).toBeNull();
    expect(bDoc?.ancestors).toEqual([]);

    expect(cDoc?.status).toBe("ready");
    expect(cDoc?.parentId?.equals(folderB._id)).toBe(true);
    expect(cDoc?.ancestors?.map((id) => id.toString())).toEqual([folderB._id.toString()]);

    expect(xDoc?.status).toBe("ready");
    expect(xDoc?.ancestors?.map((id) => id.toString())).toEqual([
      folderB._id.toString(),
      folderC._id.toString(),
    ]);
  });

  it("validateShareSession purges expired share session and processOutbox reclaims stuck sending items", async () => {
    const folder = await createFolderNode(ownerId, "SharedDir", null);
    const { share } = await createShare({
      nodeId: folder._id,
      ownerId,
      kind: "public",
      role: "viewer",
      password: "secret",
    });

    const token = await createShareSession(share._id);
    const shareSessionsCol = await collections.shareSessions();
    const hashed = hashToken(token);
    await shareSessionsCol.updateOne(
      { _id: hashed },
      { $set: { expiresAt: new Date(Date.now() - 10_000) } }
    );

    const session = await validateShareSession(share._id, {
      cookies: { get: () => ({ value: token }) },
    });
    expect(session).toBeNull();
    expect(await shareSessionsCol.countDocuments({ _id: hashed })).toBe(0);

    // Seed a crashed/stuck email outbox doc older than 2 minutes
    const outboxCol = await collections.emailOutbox();
    const stuckId = new ObjectId();
    await outboxCol.insertOne({
      _id: stuckId,
      to: "user@example.com",
      template: "security_alert",
      payload: { name: "Test", title: "Stuck Alert", message: "Recovered" },
      status: "sending",
      attempts: 1,
      sendingAt: new Date(Date.now() - 5 * 60_000),
      nextAttemptAt: new Date(Date.now() - 5 * 60_000),
      createdAt: new Date(Date.now() - 5 * 60_000),
    });

    const outRes = await processOutbox();
    expect(outRes.sent).toBeGreaterThanOrEqual(1);
    const updatedOutbox = await outboxCol.findOne({ _id: stuckId });
    expect(updatedOutbox?.status).toBe("sent");
  });

  it("createZipStream abort destroys active underlying stream cleanly without hanging", async () => {
    const folder = await createFolderNode(ownerId, "ZipDir", null);
    const init = await initUpload({
      ownerId,
      name: "payload.bin",
      size: 64 * 1024,
      parentId: folder._id,
    });
    await writeChunk(init.uploadId, 0, crypto.randomBytes(64 * 1024), ownerId);
    await completeUpload(init.uploadId, ownerId);

    const abortController = new AbortController();
    const zipStream = await createZipStream(folder, abortController.signal);

    // Abort mid-stream and confirm the readable ends/closes instead of hanging
    abortController.abort();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => resolve(), 2000);
      zipStream.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      zipStream.once("error", () => {
        clearTimeout(timer);
        resolve();
      });
      zipStream.resume();
    });

    expect(zipStream.destroyed || zipStream.closed || zipStream.readableEnded).toBe(true);
  });

  it("allocates 6 parallel chunk slots uniquely via single-op path, debounces session touches, and holds display speed across R2 commit windows", async () => {
    const usersCol = await collections.users();
    const sessionsCol = await collections.sessions();
    const bucketsCol = await collections.buckets();
    await sessionsCol.deleteMany({});

    const user = (await usersCol.findOne({ _id: ownerId }))!;
    const { token, session } = await createSession(user, "127.0.0.1", "TestUA");
    const backdated = new Date(Date.now() - 5000);
    await sessionsCol.updateOne({ _id: session._id }, { $set: { lastSeenAt: backdated } });

    const req = new NextRequest("http://localhost:3000/api/uploads/1/chunks/0", {
      headers: { "x-session-token": token },
    });

    // Sub-30s chunk hit skips redundant DB write
    const debouncedCtx = await validateSession(req, { touchMinIntervalMs: 30_000 });
    expect(debouncedCtx).not.toBeNull();
    const afterDebounce = await sessionsCol.findOne({ _id: session._id });
    expect(afterDebounce!.lastSeenAt.getTime()).toBe(backdated.getTime());

    // 6 concurrent fast-path reservations get distinct slots 0..5 atomically
    const allocs = await Promise.all(
      Array.from({ length: 6 }, () =>
        reserveChunkStorage(1024, { ownerId, ownerRole: "owner" })
      )
    );
    expect(allocs.map((a) => a.slot).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    const b = await bucketsCol.findOne({ _id: bucketId });
    expect(b!.nextSlot).toBe(6);
    expect(b!.reservedBytes).toBe(6 * 1024);

    // Sliding-window speed tracker stays steady across TCP buffer drains without cliff drops
    const start = performance.now();
    const tracker = createSpeedTracker({
      stallTimeoutMs: 20_000,
      graceHoldMs: 8000,
      windowMs: 6000,
      emaAlpha: 0.06,
      sampleIntervalMs: 500,
      stabilityBlend: 0.2,
    });
    const s1 = tracker.record(1_000_000, start + 500);
    const s2 = tracker.record(2_000_000, start + 1000);
    expect(s1).toBeGreaterThan(0);
    expect(s2).toBeGreaterThan(1_500_000);
    expect(tracker.checkStall(start + 7500)).toBe(false);
    expect(tracker.getDisplaySpeed(start + 7500)).toBeGreaterThan(1_800_000);
    expect(tracker.getDisplaySpeed(start + 12_000)).toBeGreaterThan(1_600_000);
    expect(tracker.checkStall(start + 21_500)).toBe(true);
    expect(tracker.getDisplaySpeed(start + 21_500)).toBe(0);
  });

  it("keeps session alive beyond 12h when refreshed while open, and expires after 10m idle when closed", async () => {
    const usersCol = await collections.users();
    const sessionsCol = await collections.sessions();
    await sessionsCol.deleteMany({});

    const user = (await usersCol.findOne({ _id: ownerId }))!;
    const { token, session } = await createSession(user, "127.0.0.1", "TestUA");

    // Simulate a tab kept open for 18 hours (> 12h old createdAt) while still refreshed recently
    await sessionsCol.updateOne(
      { _id: session._id },
      {
        $set: {
          createdAt: new Date(Date.now() - 18 * 3600 * 1000),
          lastSeenAt: new Date(Date.now() - 60_000),
          expiresAt: new Date(Date.now() + 9 * 60_000),
        },
      }
    );

    const req = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: { "x-session-token": token },
    });
    const stillAlive = await validateSession(req);
    expect(stillAlive).not.toBeNull();
    expect(stillAlive!.session.expiresAt.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);

    // Simulate closing the site for > 10 minutes (expiresAt in the past)
    await sessionsCol.updateOne(
      { _id: session._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );
    const afterClose = await validateSession(req);
    expect(afterClose).toBeNull();
  });
});
