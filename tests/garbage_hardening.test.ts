import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import sharp from "sharp";
import { NextRequest } from "next/server";
import { collections, ensureIndexes, getDb } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { BucketRef } from "../src/lib/storage/ChunkStore";
import {
  abortUpload,
  initUpload,
  writeChunk,
  completeUpload,
  cleanupStaleUploads,
} from "../src/lib/storage/pipeline";
import {
  freeCommittedChunkStorage,
  reserveChunkStorage,
  reconcileClusterStorage,
} from "../src/lib/storage/allocator";
import { healStorage, replicateNode, scanStorage } from "../src/lib/storage/heal";
import {
  cleanupExpiredTrash,
  copyNode,
  createFolderNode,
  hardDeleteNode,
  trashNode,
} from "../src/lib/nodes/repo";
import { createShare } from "../src/lib/shares/repo";
import { chunkCache } from "../src/lib/stream/cache";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { GET as thumbGetRoute } from "../src/app/api/nodes/[id]/thumb/route";
import { PATCH as userPatchRoute } from "../src/app/api/admin/users/[id]/route";

describe("Storage & Database Zombie/Garbage Hardening", () => {
  const ownerId = new ObjectId();
  const bucketId1 = new ObjectId();
  const bucketId2 = new ObjectId();
  let store: MemoryChunkStore;

  beforeEach(async () => {
    store = new MemoryChunkStore();
    setChunkStore(store);

    const [bucketsCol, nodesCol, chunksCol, uploadsCol, usersCol, sessionsCol, sharesCol, starsCol] =
      await Promise.all([
        collections.buckets(),
        collections.nodes(),
        collections.chunks(),
        collections.uploads(),
        collections.users(),
        collections.sessions(),
        collections.shares(),
        collections.stars(),
      ]);

    await Promise.all([
      bucketsCol.deleteMany({}),
      nodesCol.deleteMany({}),
      chunksCol.deleteMany({}),
      uploadsCol.deleteMany({}),
      usersCol.deleteMany({}),
      sessionsCol.deleteMany({}),
      sharesCol.deleteMany({}),
      starsCol.deleteMany({}),
    ]);

    await usersCol.insertOne({
      _id: ownerId,
      email: "owner@example.com",
      name: "Owner",
      role: "owner",
      status: "active",
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    });

    await bucketsCol.insertMany([
      {
        _id: bucketId1,
        ownerId,
        label: "Bucket 1",
        cloudAccountId: "cf_acc_1",
        cloudAccountAlias: "Acc 1",
        bucketName: "bucket-1",
        endpoint: "https://cf_acc_1.r2.cloudflarestorage.com",
        credsEnc: { iv: "", ct: "", tag: "" },
        capacityBytes: 50 * 1024 * 1024,
        usedBytes: 0,
        reservedBytes: 0,
        nextSlot: 0,
        freeSlots: [],
        status: "active",
        createdAt: new Date(),
      },
      {
        _id: bucketId2,
        ownerId,
        label: "Bucket 2",
        cloudAccountId: "cf_acc_2",
        cloudAccountAlias: "Acc 2",
        bucketName: "bucket-2",
        endpoint: "https://cf_acc_2.r2.cloudflarestorage.com",
        credsEnc: { iv: "", ct: "", tag: "" },
        capacityBytes: 50 * 1024 * 1024,
        usedBytes: 0,
        reservedBytes: 0,
        nextSlot: 0,
        freeSlots: [],
        status: "active",
        createdAt: new Date(),
      },
    ]);
  });

  it("reconcileClusterStorage preserves thumb usage and clears only stale >5m reservations", async () => {
    const chunksCol = await collections.chunks();
    const bucketsCol = await collections.buckets();

    // Seed a thumb chunk and a stale reservation on bucket 1, plus a fresh reservation on bucket 2
    await chunksCol.insertOne({
      _id: new ObjectId(),
      fileId: new ObjectId(),
      kind: "thumb",
      index: 0,
      plainSize: 100,
      cipherSize: 128,
      nonce: "0123456789abcdef01234567",
      copies: [
        {
          bucketId: bucketId1,
          objectKey: "v1/thumb_test",
          slot: 0,
          role: "primary",
          sha256: "abc",
          state: "ok",
        },
      ],
      createdAt: new Date(),
    });

    await bucketsCol.updateOne(
      { _id: bucketId1 },
      { $set: { usedBytes: 0, reservedBytes: 4096, lastReservedAt: new Date(Date.now() - 6 * 60_000) } }
    );
    await bucketsCol.updateOne(
      { _id: bucketId2 },
      { $set: { reservedBytes: 2048, lastReservedAt: new Date() } }
    );

    await reconcileClusterStorage();

    const b1 = await bucketsCol.findOne({ _id: bucketId1 });
    const b2 = await bucketsCol.findOne({ _id: bucketId2 });
    expect(b1!.usedBytes).toBe(128);
    expect(b1!.reservedBytes).toBe(0);
    expect(b2!.reservedBytes).toBe(2048);
  });

  it("writeChunk deletes previous overwritten cloud object when same chunk index is retried", async () => {
    const init = await initUpload({ ownerId, name: "retry-chunk.bin", size: 512 });
    const chunksCol = await collections.chunks();

    await writeChunk(init.uploadId, 0, Buffer.alloc(512, 1), ownerId);
    const firstChunk = await chunksCol.findOne({ fileId: new ObjectId(init.nodeId), index: 0 });
    const firstCopy = firstChunk!.copies[0];
    expect(await store.head({ _id: firstCopy.bucketId.toString() } as BucketRef, firstCopy.objectKey)).not.toBeNull();

    // Retry writing the exact same chunk index 0
    await writeChunk(init.uploadId, 0, Buffer.alloc(512, 2), ownerId);
    const secondChunk = await chunksCol.findOne({ fileId: new ObjectId(init.nodeId), index: 0 });
    const secondCopy = secondChunk!.copies[0];

    expect(secondCopy.objectKey).not.toBe(firstCopy.objectKey);
    expect(await store.head({ _id: firstCopy.bucketId.toString() } as BucketRef, firstCopy.objectKey)).toBeNull();
    expect(await store.head({ _id: secondCopy.bucketId.toString() } as BucketRef, secondCopy.objectKey)).not.toBeNull();

    const bucketsCol = await collections.buckets();
    const totalUsed = (await bucketsCol.find({}).toArray()).reduce((acc, b) => acc + b.usedBytes, 0);
    expect(totalUsed).toBe(secondChunk!.cipherSize);
  });

  it("handles concurrent thumbnail generation without orphan objects and cleans reservation on put failure", async () => {
    const pngBuf = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 200, g: 50, b: 50 } },
    })
      .png()
      .toBuffer();

    const init = await initUpload({
      ownerId,
      name: "photo.png",
      size: pngBuf.length,
      mime: "image/png",
    });
    await writeChunk(init.uploadId, 0, pngBuf, ownerId);
    const node = await completeUpload(init.uploadId, ownerId);

    const ownerDoc = (await (await collections.users()).findOne({ _id: ownerId }))!;
    const { token } = await createSession(ownerDoc, "127.0.0.1", "vitest-thumb", true);

    const req = () =>
      new NextRequest(`http://localhost:3000/api/nodes/${node._id.toString()}/thumb`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
          "user-agent": "vitest-thumb",
        },
      });

    // Fire two concurrent thumbnail requests
    const [r1, r2] = await Promise.all([
      thumbGetRoute(req(), { params: Promise.resolve({ id: node._id.toString() }) }),
      thumbGetRoute(req(), { params: Promise.resolve({ id: node._id.toString() }) }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const chunksCol = await collections.chunks();
    const thumbDocs = await chunksCol.find({ fileId: node._id, kind: "thumb" }).toArray();
    expect(thumbDocs).toHaveLength(1);

    // Total bucket usedBytes must equal data chunk + 1 thumb chunk (no duplicate leak)
    const dataDoc = await chunksCol.findOne({ fileId: node._id, kind: "data" });
    const bucketsCol = await collections.buckets();
    const totalUsed = (await bucketsCol.find({}).toArray()).reduce((acc, b) => acc + b.usedBytes, 0);
    expect(totalUsed).toBe(dataDoc!.cipherSize + thumbDocs[0].cipherSize);

    // Also verify failed put releases reservation on another image without thumb
    const init2 = await initUpload({ ownerId, name: "failthumb.png", size: pngBuf.length, mime: "image/png" });
    await writeChunk(init2.uploadId, 0, pngBuf, ownerId);
    const node2 = await completeUpload(init2.uploadId, ownerId);

    const underlying = store;
    setChunkStore({
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      delete: (b, k) => underlying.delete(b, k),
      probe: (b) => underlying.probe(b),
      async put() {
        throw new Error("Simulated thumb put failure");
      },
    });

    const errRes = await thumbGetRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${node2._id.toString()}/thumb`, {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, "user-agent": "vitest-thumb" },
      }),
      { params: Promise.resolve({ id: node2._id.toString() }) }
    );
    expect(errRes.status).toBe(500);
    const allBuckets = await bucketsCol.find({}).toArray();
    expect(allBuckets.every((b) => b.reservedBytes === 0)).toBe(true);
  });

  it("healStorage deletes old corrupt cloud object and frees space, and replicateNode rolls back on failure", async () => {
    const payload = Buffer.from("Replicated & healable data payload!");
    const init = await initUpload({ ownerId, name: "doc.bin", size: payload.length });
    await writeChunk(init.uploadId, 0, payload, ownerId);
    const node = await completeUpload(init.uploadId, ownerId);

    await replicateNode(node._id, ownerId);

    const chunksCol = await collections.chunks();
    const chunkDoc = (await chunksCol.findOne({ fileId: node._id, kind: "data" }))!;
    const primaryCopy = chunkDoc.copies.find((c) => c.role === "primary")!;

    // Corrupt primary copy
    await store.put(
      { _id: primaryCopy.bucketId.toString() } as BucketRef,
      primaryCopy.objectKey,
      Buffer.from("corrupt!")
    );
    await scanStorage({ fileId: node._id });
    const healRes = await healStorage({ fileId: node._id });
    expect(healRes.healed).toBe(1);

    // Corrupt copy object must be deleted from storage and only healthy copies remain in DB + usedBytes
    expect(
      await store.head({ _id: primaryCopy.bucketId.toString() } as BucketRef, primaryCopy.objectKey)
    ).toBeNull();
    const bucketsCol = await collections.buckets();
    const totalUsed = (await bucketsCol.find({}).toArray()).reduce((acc, b) => acc + b.usedBytes, 0);
    expect(totalUsed).toBe(chunkDoc.cipherSize * 2);

    // Test replicateNode rollback when put fails on 2nd chunk
    const multiPayload = Buffer.alloc(10_485_760 + 100, 9); // > 10 MiB => 2 chunks
    const initMulti = await initUpload({ ownerId, name: "multi.bin", size: multiPayload.length });
    await writeChunk(initMulti.uploadId, 0, multiPayload.subarray(0, 10_485_760), ownerId);
    await writeChunk(initMulti.uploadId, 1, multiPayload.subarray(10_485_760), ownerId);
    const multiNode = await completeUpload(initMulti.uploadId, ownerId);

    let putCalls = 0;
    const underlying = store;
    setChunkStore({
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      delete: (b, k) => underlying.delete(b, k),
      probe: (b) => underlying.probe(b),
      async put(b, k, body) {
        putCalls++;
        if (putCalls === 2) throw new Error("Simulated replica chunk 2 failure");
        return underlying.put(b, k, body);
      },
    });

    await expect(replicateNode(multiNode._id, ownerId)).rejects.toThrow(/Simulated replica/);

    // Verify chunk 0 replica copy was rolled back cleanly (only 1 primary copy per chunk, 0 reservedBytes)
    const multiChunks = await chunksCol.find({ fileId: multiNode._id }).toArray();
    expect(multiChunks.every((c) => c.copies.length === 1)).toBe(true);
    const allBuckets = await bucketsCol.find({}).toArray();
    expect(allBuckets.every((b) => b.reservedBytes === 0)).toBe(true);
  });

  it("hardDeleteNode retries failed cloud deletes via deleting status, and copyNode rolls back partial folders", async () => {
    // 1. Folder copy rollback when child file copy fails
    const folder = await createFolderNode(ownerId, "SourceFolder", null);
    const init = await initUpload({
      ownerId,
      name: "child.bin",
      size: 256,
      parentId: folder._id,
    });
    await writeChunk(init.uploadId, 0, Buffer.alloc(256, 4), ownerId);
    await completeUpload(init.uploadId, ownerId);

    const underlying = store;
    setChunkStore({
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      delete: (b, k) => underlying.delete(b, k),
      probe: (b) => underlying.probe(b),
      async put() {
        throw new Error("Simulated copy put failure");
      },
    });

    await expect(copyNode(folder._id, ownerId, null)).rejects.toThrow();
    const nodesCol = await collections.nodes();
    // Only the original folder & child should exist (half-copied folder rolled back)
    expect(await nodesCol.countDocuments({ ownerId })).toBe(2);

    // 2. Permanent delete preserves failed chunk in "deleting" until cloud delete recovers
    let blockDelete = true;
    setChunkStore({
      put: (b, k, body) => underlying.put(b, k, body),
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      probe: (b) => underlying.probe(b),
      async delete(b, k) {
        if (blockDelete) throw new Error("Transient R2 outage");
        return underlying.delete(b, k);
      },
    });

    await hardDeleteNode(folder._id, ownerId);
    const chunksCol = await collections.chunks();
    expect(await chunksCol.countDocuments({})).toBe(1);
    const deletingFile = await nodesCol.findOne({ type: "file" });
    expect(deletingFile?.status).toBe("deleting");

    // Once storage recovers, cleanupStaleUploads finishes purging the "deleting" node
    blockDelete = false;
    const sweepRes = await cleanupStaleUploads();
    expect(sweepRes.cleaned).toBe(1);
    expect(await chunksCol.countDocuments({})).toBe(0);
    expect(await nodesCol.countDocuments({})).toBe(0);
  });

  it("purges trashed items older than TRASH_RETENTION_DAYS and configures emailOutbox TTL index", async () => {
    const oldInit = await initUpload({ ownerId, name: "old-trash.bin", size: 128 });
    await writeChunk(oldInit.uploadId, 0, Buffer.alloc(128, 3), ownerId);
    const oldNode = await completeUpload(oldInit.uploadId, ownerId);
    await trashNode(oldNode._id, ownerId);

    const recentInit = await initUpload({ ownerId, name: "recent-trash.bin", size: 128 });
    await writeChunk(recentInit.uploadId, 0, Buffer.alloc(128, 5), ownerId);
    const recentNode = await completeUpload(recentInit.uploadId, ownerId);
    await trashNode(recentNode._id, ownerId);

    const nodesCol = await collections.nodes();
    await nodesCol.updateOne(
      { _id: oldNode._id },
      { $set: { trashedAt: new Date(Date.now() - 31 * 86400_000) } }
    );

    const trashRes = await cleanupExpiredTrash();
    expect(trashRes.deletedCount).toBe(1);
    expect(await nodesCol.findOne({ _id: oldNode._id })).toBeNull();
    expect(await nodesCol.findOne({ _id: recentNode._id })).not.toBeNull();

    // Ensure emailOutbox TTL index is registered
    await ensureIndexes();
    const db = await getDb();
    const outboxIndexes = await db.collection("emailOutbox").indexes();
    const ttlIdx = outboxIndexes.find(
      (i) => i.name === "createdAt_1" && i.expireAfterSeconds === 14 * 86400
    );
    expect(ttlIdx).toBeDefined();

    // Verify reserveChunkStorage records lastReservedAt and fresh reservation survives reconcile
    const r = await reserveChunkStorage(64, { ownerId });
    expect(r.bucket.lastReservedAt).toBeInstanceOf(Date);
    await reconcileClusterStorage();
    const afterReconcile = await (await collections.buckets()).findOne({ _id: r.bucket._id });
    expect(afterReconcile!.reservedBytes).toBe(64);
  });

  it("handles parent folder deletion/trashing mid-upload and concurrent abort vs completeUpload race", async () => {
    const nodesCol = await collections.nodes();

    // 1. Parent permanently deleted while upload is in progress -> file relocates to root
    const folderA = await createFolderNode(ownerId, "TempFolderA", null);
    const up1 = await initUpload({ ownerId, name: "ghost-check.bin", size: 128, parentId: folderA._id });
    await writeChunk(up1.uploadId, 0, Buffer.alloc(128, 1), ownerId);
    await nodesCol.deleteOne({ _id: folderA._id });

    const done1 = await completeUpload(up1.uploadId, ownerId);
    expect(done1.status).toBe("ready");
    expect(done1.parentId).toBeNull();
    expect(done1.ancestors).toHaveLength(0);

    // 2. Parent moved to trash while upload is in progress -> completed file stays trashed with parent
    const folderB = await createFolderNode(ownerId, "TempFolderB", null);
    const up2 = await initUpload({ ownerId, name: "trashed-parent.bin", size: 128, parentId: folderB._id });
    await writeChunk(up2.uploadId, 0, Buffer.alloc(128, 2), ownerId);
    await trashNode(folderB._id, ownerId);

    const done2 = await completeUpload(up2.uploadId, ownerId);
    expect(done2.status).toBe("trashed");
    expect(done2.trashRootId?.toString()).toBe(folderB._id.toString());

    // 3. Concurrent abortUpload before completeUpload -> completeUpload rejects cleanly
    const up3 = await initUpload({ ownerId, name: "abort-race.bin", size: 128 });
    await writeChunk(up3.uploadId, 0, Buffer.alloc(128, 3), ownerId);
    await abortUpload(up3.uploadId, ownerId);
    await expect(completeUpload(up3.uploadId, ownerId)).rejects.toThrow();
    expect(await nodesCol.findOne({ _id: new ObjectId(up3.nodeId) })).toBeNull();
  });

  it("avoids double-free on copySingleFile partial rollback, deduplicates freeSlots, and expands expired trash folders", async () => {
    // 1. Deduplicated freeSlots via $addToSet
    await freeCommittedChunkStorage(bucketId1, 0, 7);
    await freeCommittedChunkStorage(bucketId1, 0, 7);
    const bucketsCol = await collections.buckets();
    const b1After = await bucketsCol.findOne({ _id: bucketId1 });
    expect(b1After!.freeSlots.filter((s) => s === 7)).toHaveLength(1);

    // 2. copySingleFile partial rollback: 2-chunk file where chunk 2 fails & chunk 1 delete fails once
    const multiSize = 10_485_760 + 128;
    const multiInit = await initUpload({ ownerId, name: "copy-rollback.bin", size: multiSize });
    await writeChunk(multiInit.uploadId, 0, Buffer.alloc(10_485_760, 1), ownerId);
    await writeChunk(multiInit.uploadId, 1, Buffer.alloc(128, 2), ownerId);
    const srcNode = await completeUpload(multiInit.uploadId, ownerId);

    const expectedSrcUsed = (await bucketsCol.find({}).toArray()).reduce((acc, b) => acc + b.usedBytes, 0);

    const underlying = store;
    let putCount = 0;
    let blockFirstDelete = true;
    setChunkStore({
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      probe: (b) => underlying.probe(b),
      async put(b, k, body) {
        putCount++;
        if (putCount >= 2) throw new Error("Copy chunk 2 put failure");
        return underlying.put(b, k, body);
      },
      async delete(b, k) {
        if (blockFirstDelete) {
          blockFirstDelete = false;
          throw new Error("Transient delete failure on chunk 0");
        }
        return underlying.delete(b, k);
      },
    });

    await expect(copyNode(srcNode._id, ownerId, null)).rejects.toThrow();

    // Now let sweep retry the failed chunk copy; total usedBytes must return strictly to source file's usedBytes (no double-free)
    const sweep = await cleanupStaleUploads();
    expect(sweep.cleaned).toBe(1);
    const finalUsed = (await bucketsCol.find({}).toArray()).reduce((acc, b) => acc + b.usedBytes, 0);
    expect(finalUsed).toBe(expectedSrcUsed);

    // 3. cleanupExpiredTrash expands folder descendants even if child trashedAt wasn't aged manually
    setChunkStore(underlying);
    const trashFolder = await createFolderNode(ownerId, "OldTrashFolder", null);
    const childInit = await initUpload({ ownerId, name: "inside.bin", size: 64, parentId: trashFolder._id });
    await writeChunk(childInit.uploadId, 0, Buffer.alloc(64, 8), ownerId);
    const childNode = await completeUpload(childInit.uploadId, ownerId);
    await trashNode(trashFolder._id, ownerId);

    const nodesCol = await collections.nodes();
    await nodesCol.updateOne(
      { _id: trashFolder._id },
      { $set: { trashedAt: new Date(Date.now() - 31 * 86400_000) } }
    );
    const trashRes = await cleanupExpiredTrash();
    expect(trashRes.deletedCount).toBe(2);
    expect(await nodesCol.findOne({ _id: childNode._id })).toBeNull();
  });

  it("cleans probe key on failure, tracks ChunkLruCache overwrites, and revokes shares/uploads when disabling a user", async () => {
    // 1. probe() cleans _probe_healthcheck even if get() throws
    const mem = new MemoryChunkStore();
    const probeCheckStore = {
      put: (b: BucketRef, k: string, body: Buffer) => mem.put(b, k, body),
      head: (b: BucketRef, k: string) => mem.head(b, k),
      delete: (b: BucketRef, k: string) => mem.delete(b, k),
      async get() {
        throw new Error("Simulated probe read failure");
      },
      async probe(b: BucketRef) {
        try {
          await this.put(b, "_probe_healthcheck", Buffer.from("probe"));
          await this.get();
          return { ok: true, ms: 1 };
        } catch {
          return { ok: false, ms: 1 };
        } finally {
          await this.delete(b, "_probe_healthcheck").catch(() => {});
        }
      },
    };
    const bRef = { _id: bucketId1.toString() } as BucketRef;
    const pRes = await probeCheckStore.probe(bRef);
    expect(pRes.ok).toBe(false);
    expect(await mem.head(bRef, "_probe_healthcheck")).toBeNull();

    // Verify MemoryChunkStore.probe uses fixed key and cleans up
    const memProbe = await store.probe(bRef);
    expect(memProbe.ok).toBe(true);
    expect(await store.head(bRef, "_probe_healthcheck")).toBeNull();

    // 2. ChunkLruCache overwrite subtracts old entry size accurately
    chunkCache.clear();
    chunkCache.set("k1", Buffer.alloc(1024));
    chunkCache.set("k1", Buffer.alloc(256));
    expect((chunkCache as unknown as { currentSizeBytes: number }).currentSizeBytes).toBe(256);
    chunkCache.clear();

    // 3. Disabling a member revokes their active shares and aborts active uploads
    const usersCol = await collections.users();
    const memberId = new ObjectId();
    await usersCol.insertOne({
      _id: memberId,
      email: "member-disable@example.com",
      name: "Member",
      role: "member",
      status: "active",
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    });
    await (await collections.buckets()).insertOne({
      _id: new ObjectId(),
      ownerId: memberId,
      label: "Member Bucket",
      cloudAccountId: "cf_acc_m",
      cloudAccountAlias: "M",
      bucketName: "m-bucket",
      endpoint: "https://cf_acc_m.r2.cloudflarestorage.com",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 10 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    });

    const mUp = await initUpload({ ownerId: memberId, name: "in-flight.bin", size: 128 });
    await writeChunk(mUp.uploadId, 0, Buffer.alloc(128, 4), memberId);

    const readyUp = await initUpload({ ownerId: memberId, name: "shared.bin", size: 64 });
    await writeChunk(readyUp.uploadId, 0, Buffer.alloc(64, 5), memberId);
    const sharedNode = await completeUpload(readyUp.uploadId, memberId);
    await createShare({ nodeId: sharedNode._id, ownerId: memberId, kind: "public" });

    const ownerDoc = (await usersCol.findOne({ _id: ownerId }))!;
    const { token } = await createSession(ownerDoc, "127.0.0.1", "vitest-disable", true);

    const disableRes = await userPatchRoute(
      new NextRequest(`http://localhost:3000/api/admin/users/${memberId.toString()}`, {
        method: "PATCH",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
          "user-agent": "vitest-disable",
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: "disabled" }),
      }),
      { params: Promise.resolve({ id: memberId.toString() }) }
    );
    expect(disableRes.status).toBe(200);

    const uploadsCol = await collections.uploads();
    const sharesCol = await collections.shares();
    expect(await uploadsCol.countDocuments({ userId: memberId })).toBe(0);
    const activeShares = await sharesCol.countDocuments({ ownerId: memberId, revokedAt: null });
    expect(activeShares).toBe(0);
  });
});
