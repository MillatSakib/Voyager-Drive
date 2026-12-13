import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ObjectId } from "mongodb";
import { NextRequest } from "next/server";
import { collections } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { BucketRef } from "../src/lib/storage/ChunkStore";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { env } from "../src/lib/env";
import {
  abortUpload,
  completeUpload,
  getUploadResumeState,
  initUpload,
  writeChunk,
} from "../src/lib/storage/pipeline";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import {
  GET as uploadGetRoute,
  DELETE as uploadDeleteRoute,
} from "../src/app/api/uploads/[id]/route";
import { PUT as chunkPutRoute } from "../src/app/api/uploads/[id]/chunks/[index]/route";
import { POST as completePostRoute } from "../src/app/api/uploads/[id]/complete/route";
import {
  computeUploadedBytesFromChunkIndexes,
  resolveOrStartUploadSession,
} from "../src/lib/uploadResume";
import { HttpRequestError } from "../src/lib/utils";

describe("Upload Retry: Resume or Restart with Old Chunk Cleanup", () => {
  const ownerId = new ObjectId();
  const otherUserId = new ObjectId();
  const ownerBucketId = new ObjectId();
  const otherBucketId = new ObjectId();
  let store: MemoryChunkStore;
  let originalChunkSizeBytes: number;
  let ownerCookie: string;
  let otherCookie: string;

  const authHeaders = (token: string) => ({
    cookie: `${SESSION_COOKIE_NAME}=${token}`,
    "user-agent": "vitest",
  });

  const ownerBucketRef: BucketRef = {
    _id: ownerBucketId.toString(),
    cloudAccountId: "acc_1",
    cloudAccountAlias: "Owner",
    bucketName: "owner-bucket",
    endpoint: "https://acc_1.r2.cloudflarestorage.com",
    credsEnc: { iv: "", ct: "", tag: "" },
  };

  beforeEach(async () => {
    originalChunkSizeBytes = env.CHUNK_SIZE_BYTES;
    (env as { CHUNK_SIZE_BYTES: number }).CHUNK_SIZE_BYTES = 1024;

    store = new MemoryChunkStore();
    setChunkStore(store);

    const [bucketsCol, nodesCol, chunksCol, uploadsCol, usersCol, sessionsCol] = await Promise.all([
      collections.buckets(),
      collections.nodes(),
      collections.chunks(),
      collections.uploads(),
      collections.users(),
      collections.sessions(),
    ]);

    await Promise.all([
      bucketsCol.deleteMany({}),
      nodesCol.deleteMany({}),
      chunksCol.deleteMany({}),
      uploadsCol.deleteMany({}),
      usersCol.deleteMany({}),
      sessionsCol.deleteMany({}),
    ]);

    const ownerDoc = {
      _id: ownerId,
      email: "owner-resume@example.com",
      name: "Owner",
      role: "owner" as const,
      status: "active" as const,
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    };
    const otherDoc = {
      _id: otherUserId,
      email: "other-resume@example.com",
      name: "Member",
      role: "member" as const,
      status: "active" as const,
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertMany([ownerDoc, otherDoc]);

    await bucketsCol.insertMany([
      {
        _id: ownerBucketId,
        ownerId,
        label: "Owner Bucket",
        cloudAccountId: "acc_1",
        cloudAccountAlias: "Owner",
        bucketName: "owner-bucket",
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
        _id: otherBucketId,
        ownerId: otherUserId,
        label: "Other Bucket",
        cloudAccountId: "acc_2",
        cloudAccountAlias: "Other",
        bucketName: "other-bucket",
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

    const s1 = await createSession(ownerDoc, "127.0.0.1", "vitest", true);
    const s2 = await createSession(otherDoc, "127.0.0.1", "vitest", true);
    ownerCookie = s1.token;
    otherCookie = s2.token;
  });

  afterEach(() => {
    (env as { CHUNK_SIZE_BYTES: number }).CHUNK_SIZE_BYTES = originalChunkSizeBytes;
  });

  it("resumes a failed multi-chunk upload from server-verified receivedIndexes and completes with only missing chunks", async () => {
    const fileSize = 2500; // 3 chunks: 1024, 1024, 452
    const init = await initUpload({ ownerId, name: "video.mp4", size: fileSize });
    expect(init.totalChunks).toBe(3);
    expect(init.chunkSize).toBe(1024);

    // Simulate partial upload before timeout: chunks 0 and 2 succeeded, chunk 1 timed out
    await writeChunk(init.uploadId, 0, Buffer.alloc(1024, 11), ownerId);
    await writeChunk(init.uploadId, 2, Buffer.alloc(452, 33), ownerId);

    // Inspect resume endpoint via GET /api/uploads/[id]
    const statusRes = await uploadGetRoute(
      new NextRequest(`http://localhost:3000/api/uploads/${init.uploadId}`, {
        headers: authHeaders(ownerCookie),
      }),
      { params: Promise.resolve({ id: init.uploadId }) }
    );
    const statusJson = await statusRes.json();
    expect(statusRes.status).toBe(200);
    expect(statusJson.ok).toBe(true);
    expect(statusJson.uploadId).toBe(init.uploadId);
    expect(statusJson.nodeId).toBe(init.nodeId);
    expect(statusJson.size).toBe(fileSize);
    expect(statusJson.chunkSize).toBe(1024);
    expect(statusJson.totalChunks).toBe(3);
    expect(statusJson.receivedIndexes).toEqual([0, 2]);
    expect(statusJson.verifiedBytes).toBe(1024 + 452);

    // Upload ONLY missing chunk 1 via PUT /api/uploads/[id]/chunks/1
    const chunk1Res = await chunkPutRoute(
      new NextRequest(`http://localhost:3000/api/uploads/${init.uploadId}/chunks/1`, {
        method: "PUT",
        headers: {
          ...authHeaders(ownerCookie),
          "content-type": "application/octet-stream",
        },
        body: new Uint8Array(1024).fill(22),
      }),
      { params: Promise.resolve({ id: init.uploadId, index: "1" }) }
    );
    expect(chunk1Res.status).toBe(200);

    // Complete upload
    const completeRes = await completePostRoute(
      new NextRequest(`http://localhost:3000/api/uploads/${init.uploadId}/complete`, {
        method: "POST",
        headers: authHeaders(ownerCookie),
      }),
      { params: Promise.resolve({ id: init.uploadId }) }
    );
    const completeJson = await completeRes.json();
    expect(completeRes.status).toBe(200);
    expect(completeJson.node.status).toBe("ready");
    expect(completeJson.node.size).toBe(fileSize);

    const storedKeys = await store.list(ownerBucketRef);
    expect(storedKeys.length).toBe(3);
  });

  it("filters out phantom or corrupt chunk entries in getUploadResumeState and syncs receivedIndexes", async () => {
    const init = await initUpload({ ownerId, name: "partial-corrupt.mp4", size: 2500 });
    await writeChunk(init.uploadId, 0, Buffer.alloc(1024, 1), ownerId);
    await writeChunk(init.uploadId, 1, Buffer.alloc(1024, 2), ownerId);

    const chunksCol = await collections.chunks();
    const uploadsCol = await collections.uploads();

    // Corrupt chunk 1 metadata and inject a phantom chunk index 2 into receivedIndexes
    await chunksCol.updateOne(
      { fileId: new ObjectId(init.nodeId), kind: "data", index: 1 },
      { $set: { "copies.0.state": "corrupt" } }
    );
    await uploadsCol.updateOne(
      { _id: new ObjectId(init.uploadId) },
      { $addToSet: { receivedIndexes: 2 } }
    );

    const state = await getUploadResumeState(init.uploadId, ownerId);
    expect(state.receivedIndexes).toEqual([0]);
    expect(state.verifiedBytes).toBe(1024);

    const syncedUpload = await uploadsCol.findOne({ _id: new ObjectId(init.uploadId) });
    expect(syncedUpload!.receivedIndexes).toEqual([0]);
  });

  it("purges expired upload chunks immediately on GET /api/uploads/[id] and returns 404", async () => {
    const init = await initUpload({ ownerId, name: "expired.mp4", size: 2048 });
    await writeChunk(init.uploadId, 0, Buffer.alloc(1024, 5), ownerId);

    expect((await store.list(ownerBucketRef)).length).toBe(1);

    const uploadsCol = await collections.uploads();
    await uploadsCol.updateOne(
      { _id: new ObjectId(init.uploadId) },
      { $set: { expiresAt: new Date(Date.now() - 5000) } }
    );

    const res = await uploadGetRoute(
      new NextRequest(`http://localhost:3000/api/uploads/${init.uploadId}`, {
        headers: authHeaders(ownerCookie),
      }),
      { params: Promise.resolve({ id: init.uploadId }) }
    );
    expect(res.status).toBe(404);

    // All partial chunks, R2 objects, node, upload doc, and bucket bytes must be gone
    const chunksCol = await collections.chunks();
    const nodesCol = await collections.nodes();
    const bucketsCol = await collections.buckets();
    expect((await store.list(ownerBucketRef)).length).toBe(0);
    expect(await chunksCol.countDocuments({ fileId: new ObjectId(init.nodeId) })).toBe(0);
    expect(await nodesCol.findOne({ _id: new ObjectId(init.nodeId) })).toBeNull();
    expect(await uploadsCol.findOne({ _id: new ObjectId(init.uploadId) })).toBeNull();
    const bucket = await bucketsCol.findOne({ _id: ownerBucketId });
    expect(bucket!.usedBytes).toBe(0);
    expect(bucket!.reservedBytes).toBe(0);
  });

  it("deletes all previous chunks via DELETE /api/uploads/[id]?nodeId=... even when UploadDoc was already gone, without affecting other users or ready files", async () => {
    const init = await initUpload({ ownerId, name: "orphan-restart.mp4", size: 2048 });
    await writeChunk(init.uploadId, 0, Buffer.alloc(1024, 9), ownerId);

    const readyInit = await initUpload({ ownerId: otherUserId, name: "final.txt", size: 64 });
    await writeChunk(readyInit.uploadId, 0, Buffer.alloc(64, 3), otherUserId);
    const finalizedOther = await completeUpload(readyInit.uploadId, otherUserId);

    // Delete UploadDoc directly so only uploading NodeDoc + ChunkDoc + R2 object remain
    const uploadsCol = await collections.uploads();
    await uploadsCol.deleteOne({ _id: new ObjectId(init.uploadId) });

    // Other user cannot inspect or delete owner upload
    const forbiddenDelete = await uploadDeleteRoute(
      new NextRequest(
        `http://localhost:3000/api/uploads/${init.uploadId}?nodeId=${init.nodeId}`,
        { method: "DELETE", headers: authHeaders(otherCookie) }
      ),
      { params: Promise.resolve({ id: init.uploadId }) }
    );
    const forbiddenJson = await forbiddenDelete.json();
    expect(forbiddenJson.aborted).toBe(false);

    // Owner cannot accidentally delete a finalized "ready" file via ?nodeId fallback
    const ownerCannotDeleteOther = await abortUpload(
      new ObjectId().toString(),
      otherUserId,
      { nodeIdStr: finalizedOther._id.toString() }
    );
    expect(ownerCannotDeleteOther).toBe(false);

    // Owner deletes their own orphan chunks via DELETE /api/uploads/[id]?nodeId=...
    const delRes = await uploadDeleteRoute(
      new NextRequest(
        `http://localhost:3000/api/uploads/${init.uploadId}?nodeId=${init.nodeId}`,
        { method: "DELETE", headers: authHeaders(ownerCookie) }
      ),
      { params: Promise.resolve({ id: init.uploadId }) }
    );
    const delJson = await delRes.json();
    expect(delRes.status).toBe(200);
    expect(delJson.aborted).toBe(true);

    expect((await store.list(ownerBucketRef)).length).toBe(0);
    const bucketsCol = await collections.buckets();
    const bucket = await bucketsCol.findOne({ _id: ownerBucketId });
    expect(bucket!.usedBytes).toBe(0);
    expect(bucket!.reservedBytes).toBe(0);
  });

  it("client resolver resumes matching server session, restarts after deleting old chunks when unresumable, and preserves session on 503", async () => {
    expect(computeUploadedBytesFromChunkIndexes([0, 2, 0, -1, 99], 2500, 1024, 3)).toBe(
      1024 + 452
    );

    const fakeFile = { name: "movie.mp4", size: 2500, type: "video/mp4" };

    // 1. Resumable session returns mode: "resumed" with exact receivedIndexes and bytes
    const resumeCalls: string[] = [];
    const resumed = await resolveOrStartUploadSession({
      file: fakeFile,
      parentId: null,
      resumeCandidate: { uploadId: "U1", nodeId: "N1" },
      signal: new AbortController().signal,
      fetcher: async (input, init) => {
        const url = String(input);
        resumeCalls.push(`${init?.method || "GET"} ${url}`);
        return new Response(
          JSON.stringify({
            ok: true,
            uploadId: "U1",
            nodeId: "N1",
            size: 2500,
            chunkSize: 1024,
            totalChunks: 3,
            receivedIndexes: [0, 2],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      },
    });
    expect(resumed.mode).toBe("resumed");
    if (resumed.mode === "resumed") {
      expect(resumed.receivedIndexes).toEqual([0, 2]);
      expect(resumed.initialUploadedBytes).toBe(1476);
    }
    expect(resumeCalls).toEqual(["GET /api/uploads/U1"]);

    // 2. Expired / 404 session (where node is NOT finalized) deletes old chunks strictly BEFORE POST /api/uploads
    const restartCalls: string[] = [];
    let resetUiCalled = false;
    const restarted = await resolveOrStartUploadSession({
      file: fakeFile,
      parentId: null,
      resumeCandidate: { uploadId: "U1", nodeId: "N1" },
      signal: new AbortController().signal,
      onBeforeRestart: () => {
        resetUiCalled = true;
      },
      fetcher: async (input, init) => {
        const method = init?.method || "GET";
        const url = String(input);
        restartCalls.push(`${method} ${url}`);
        if (method === "GET" && url === "/api/uploads/U1") {
          return new Response(JSON.stringify({ ok: false, error: "Expired" }), { status: 404 });
        }
        if (method === "GET" && url === "/api/nodes/N1") {
          return new Response(JSON.stringify({ ok: false, error: "Not found" }), { status: 404 });
        }
        if (method === "DELETE" && url === "/api/uploads/U1?nodeId=N1") {
          return new Response(JSON.stringify({ ok: true, aborted: true }), { status: 200 });
        }
        if (method === "POST" && url === "/api/uploads") {
          return new Response(
            JSON.stringify({ ok: true, uploadId: "U2", nodeId: "N2", chunkSize: 1024, totalChunks: 3 }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      },
    });
    expect(resetUiCalled).toBe(true);
    expect(restarted.mode).toBe("restarted");
    if (restarted.mode === "restarted") {
      expect(restarted.uploadId).toBe("U2");
    }
    expect(restartCalls).toEqual([
      "GET /api/uploads/U1",
      "GET /api/nodes/N1",
      "DELETE /api/uploads/U1?nodeId=N1",
      "POST /api/uploads",
    ]);

    // 3. Size mismatch triggers DELETE old chunks BEFORE restarting
    const mismatchCalls: string[] = [];
    const mismatched = await resolveOrStartUploadSession({
      file: fakeFile,
      parentId: null,
      resumeCandidate: { uploadId: "U1", nodeId: "N1" },
      signal: new AbortController().signal,
      fetcher: async (input, init) => {
        const method = init?.method || "GET";
        const url = String(input);
        mismatchCalls.push(`${method} ${url}`);
        if (method === "GET") {
          return new Response(
            JSON.stringify({
              ok: true,
              uploadId: "U1",
              nodeId: "N1",
              size: 9999,
              chunkSize: 1024,
              totalChunks: 10,
              receivedIndexes: [0],
            }),
            { status: 200 }
          );
        }
        if (method === "DELETE") {
          return new Response(JSON.stringify({ ok: true, aborted: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ ok: true, uploadId: "U3", nodeId: "N3", chunkSize: 1024, totalChunks: 3 }),
          { status: 200 }
        );
      },
    });
    expect(mismatched.mode).toBe("restarted");
    expect(mismatchCalls).toEqual([
      "GET /api/uploads/U1",
      "DELETE /api/uploads/U1?nodeId=N1",
      "POST /api/uploads",
    ]);

    // 4. Node already finalized returns mode: "already_completed" with ZERO deletes or duplicates
    const completedCalls: string[] = [];
    const alreadyDone = await resolveOrStartUploadSession({
      file: fakeFile,
      parentId: null,
      resumeCandidate: { uploadId: "U1", nodeId: "N1" },
      signal: new AbortController().signal,
      fetcher: async (input, init) => {
        const method = init?.method || "GET";
        const url = String(input);
        completedCalls.push(`${method} ${url}`);
        if (url === "/api/uploads/U1") {
          return new Response(JSON.stringify({ ok: false, error: "Not found" }), { status: 404 });
        }
        if (url === "/api/nodes/N1") {
          return new Response(
            JSON.stringify({ ok: true, node: { id: "N1", status: "ready", name: "movie.mp4" } }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      },
    });
    expect(alreadyDone.mode).toBe("already_completed");
    expect(completedCalls).toEqual(["GET /api/uploads/U1", "GET /api/nodes/N1"]);

    // 5. Transient 503 preserves partial chunks (no DELETE called) so user can retry later
    const transientCalls: string[] = [];
    await expect(
      resolveOrStartUploadSession({
        file: fakeFile,
        parentId: null,
        resumeCandidate: { uploadId: "U1", nodeId: "N1" },
        signal: new AbortController().signal,
        fetcher: async (input, init) => {
          const method = init?.method || "GET";
          const url = String(input);
          transientCalls.push(`${method} ${url}`);
          return new Response(JSON.stringify({ ok: false, error: "Service unavailable" }), {
            status: 503,
          });
        },
      })
    ).rejects.toThrowError(HttpRequestError);
    expect(transientCalls.some((c) => c.startsWith("DELETE"))).toBe(false);
  });
});
