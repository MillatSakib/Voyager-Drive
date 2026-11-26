import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { collections, ensureIndexesIfNeeded } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { initUpload, writeChunk, completeUpload } from "../src/lib/storage/pipeline";
import { trashNode } from "../src/lib/nodes/repo";
import { runBucketProbeJob } from "../src/lib/jobs/probe";
import { createShare } from "../src/lib/shares/repo";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { chunkCache } from "../src/lib/stream/cache";
import { GET as contentGetRoute } from "../src/app/api/nodes/[id]/content/route";
import { GET as shareContentGetRoute } from "../src/app/api/s/[token]/nodes/[nodeId]/content/route";
import { POST as trashPostRoute } from "../src/app/api/nodes/[id]/trash/route";
import { POST as restorePostRoute } from "../src/app/api/nodes/[id]/restore/route";
import { POST as protectPostRoute } from "../src/app/api/nodes/[id]/protect/route";
import { POST as copyPostRoute } from "../src/app/api/nodes/[id]/copy/route";
import { PUT as chunkPutRoute } from "../src/app/api/uploads/[id]/chunks/[index]/route";
import { GET as nodesGetRoute } from "../src/app/api/nodes/route";
import { DELETE as trashDeleteRoute } from "../src/app/api/trash/route";
import { GET as eventsGetRoute } from "../src/app/api/events/route";
import { GET as thumbGetRoute } from "../src/app/api/nodes/[id]/thumb/route";

describe("Production Audit Fixes Verification", () => {
  const ownerId = new ObjectId();
  const secondUserId = new ObjectId();
  const bucketId = new ObjectId();
  let store: MemoryChunkStore;
  let ownerToken = "";

  beforeEach(async () => {
    chunkCache.clear();
    store = new MemoryChunkStore();
    setChunkStore(store);

    const [
      bucketsCol,
      nodesCol,
      chunksCol,
      uploadsCol,
      usersCol,
      sessionsCol,
      sharesCol,
      starsCol,
      auditCol,
      jobLocksCol,
      deletedSharesCol,
    ] = await Promise.all([
      collections.buckets(),
      collections.nodes(),
      collections.chunks(),
      collections.uploads(),
      collections.users(),
      collections.sessions(),
      collections.shares(),
      collections.stars(),
      collections.auditLogs(),
      collections.jobLocks(),
      collections.deletedShares(),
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
      auditCol.deleteMany({}),
      jobLocksCol.deleteMany({}),
      deletedSharesCol.deleteMany({}),
    ]);

    const ownerDoc = {
      _id: ownerId,
      email: "audit-owner@example.com",
      name: "Audit Owner",
      role: "owner" as const,
      status: "active" as const,
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    };
    const secondDoc = {
      _id: secondUserId,
      email: "audit-other@example.com",
      name: "Other User",
      role: "member" as const,
      status: "active" as const,
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertMany([ownerDoc, secondDoc]);

    await bucketsCol.insertOne({
      _id: bucketId,
      ownerId,
      label: "Primary R2",
      cloudAccountId: "cf_acc_audit",
      cloudAccountAlias: "Audit Acc",
      bucketName: "audit-bucket",
      endpoint: "https://cf_acc_audit.r2.cloudflarestorage.com",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 200 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    });

    const sess = await createSession(ownerDoc, "127.0.0.1", "vitest-audit", true);
    ownerToken = sess.token;
  });

  function authedReq(
    url: string,
    init: { method?: string; headers?: HeadersInit; body?: BodyInit | null; signal?: AbortSignal } = {}
  ) {
    const headers = new Headers(init.headers);
    headers.set("cookie", `${SESSION_COOKIE_NAME}=${ownerToken}`);
    headers.set("user-agent", "vitest-audit");
    return new NextRequest(url, { ...init, headers });
  }

  it("probe job requires 3 consecutive failures before marking bucket offline and restores on recovery", async () => {
    const underlying = store;
    setChunkStore({
      put: (b, k, body) => underlying.put(b, k, body),
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      delete: (b, k) => underlying.delete(b, k),
      probe: async () => ({ ok: false, ms: 25 }),
    });

    const bucketsCol = await collections.buckets();

    // Failure 1 -> stays active
    await runBucketProbeJob();
    let bucket = await bucketsCol.findOne({ _id: bucketId });
    expect(bucket!.status).toBe("active");
    expect(bucket!.consecutiveProbeFailures).toBe(1);

    // Failure 2 -> stays active
    await runBucketProbeJob();
    bucket = await bucketsCol.findOne({ _id: bucketId });
    expect(bucket!.status).toBe("active");
    expect(bucket!.consecutiveProbeFailures).toBe(2);

    // Failure 3 -> transitions to offline
    await runBucketProbeJob();
    bucket = await bucketsCol.findOne({ _id: bucketId });
    expect(bucket!.status).toBe("offline");
    expect(bucket!.consecutiveProbeFailures).toBe(3);

    // Recovery probe -> resets failures to 0 and marks active
    setChunkStore(underlying);
    await runBucketProbeJob();
    bucket = await bucketsCol.findOne({ _id: bucketId });
    expect(bucket!.status).toBe("active");
    expect(bucket!.consecutiveProbeFailures).toBe(0);
  });

  it("reads existing chunks even when bucket is offline, and fails cleanly before HTTP 200 if copies are missing", async () => {
    const payload = Buffer.from("Important user file bytes!");
    const init = await initUpload({ ownerId, name: "hello.txt", size: payload.length });
    await writeChunk(init.uploadId, 0, payload, ownerId);
    const node = await completeUpload(init.uploadId, ownerId);

    // Simulate bucket temporarily marked offline
    const bucketsCol = await collections.buckets();
    await bucketsCol.updateOne({ _id: bucketId }, { $set: { status: "offline" } });

    const okRes = await contentGetRoute(
      authedReq(`http://localhost:3000/api/nodes/${node._id.toString()}/content?disposition=attachment`),
      { params: Promise.resolve({ id: node._id.toString() }) }
    );
    expect(okRes.status).toBe(200);
    const downloaded = Buffer.from(await okRes.arrayBuffer());
    expect(downloaded.equals(payload)).toBe(true);

    // Now test truly broken chunk (empty copies / missing storage) -> MUST fail with 404 BEFORE 200 or audit log ok
    const chunksCol = await collections.chunks();
    const auditCol = await collections.auditLogs();
    await auditCol.deleteMany({});
    chunkCache.clear();
    await chunksCol.updateOne({ fileId: node._id, index: 0 }, { $set: { copies: [] } });

    const { plainToken, share } = await createShare({
      nodeId: node._id,
      ownerId,
      kind: "public",
      allowDownload: true,
    });

    const brokenRes = await contentGetRoute(
      authedReq(`http://localhost:3000/api/nodes/${node._id.toString()}/content?disposition=attachment`),
      { params: Promise.resolve({ id: node._id.toString() }) }
    );
    expect(brokenRes.status).toBe(404);
    const brokenJson = await brokenRes.json();
    expect(brokenJson.ok).toBe(false);
    expect(await auditCol.countDocuments({ nodeId: node._id, outcome: "ok" })).toBe(0);

    // Same for share content endpoint: returns 404 and does NOT increment downloadCount
    const shareRes = await shareContentGetRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${plainToken}/nodes/${node._id.toString()}/content?disposition=attachment`
      ),
      { params: Promise.resolve({ token: plainToken, nodeId: node._id.toString() }) }
    );
    expect(shareRes.status).toBe(404);
    const refreshedShare = await (await collections.shares()).findOne({ _id: share._id });
    expect(refreshedShare!.downloadCount).toBe(0);
  });

  it("completeUpload rejects chunk records without valid readable copies", async () => {
    const init = await initUpload({ ownerId, name: "empty-copy.bin", size: 64 });
    await writeChunk(init.uploadId, 0, Buffer.alloc(64, 1), ownerId);

    const chunksCol = await collections.chunks();
    await chunksCol.updateOne({ fileId: new ObjectId(init.nodeId), index: 0 }, { $set: { copies: [] } });

    await expect(completeUpload(init.uploadId, ownerId)).rejects.toThrow(/missing chunks/i);
  });

  it("batch-deletes trash cleanly including stuck expired-lease deleting nodes", async () => {
    const chunkSize = 10_485_760;
    const totalSize = chunkSize + 512;
    const init1 = await initUpload({ ownerId, name: "multi-1.bin", size: totalSize });
    await writeChunk(init1.uploadId, 0, Buffer.alloc(chunkSize, 3), ownerId);
    await writeChunk(init1.uploadId, 1, Buffer.alloc(512, 4), ownerId);
    const node1 = await completeUpload(init1.uploadId, ownerId);
    await trashNode(node1._id, ownerId);

    const init2 = await initUpload({ ownerId, name: "stuck-2.bin", size: 256 });
    await writeChunk(init2.uploadId, 0, Buffer.alloc(256, 7), ownerId);
    const node2 = await completeUpload(init2.uploadId, ownerId);
    await trashNode(node2._id, ownerId);

    // Simulate a previous interrupted /api/trash run that left node2 in expired-lease "deleting"
    const nodesCol = await collections.nodes();
    await nodesCol.updateOne(
      { _id: node2._id },
      { $set: { status: "deleting", cleanupLeaseUntil: new Date(Date.now() - 10_000) } }
    );

    const res = await trashDeleteRoute(authedReq("http://localhost:3000/api/trash", { method: "DELETE" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.deletedCount).toBe(2);
    expect(json.partial).toBe(false);

    expect(await nodesCol.countDocuments({ ownerId })).toBe(0);
    expect(await (await collections.chunks()).countDocuments({})).toBe(0);
    const bucket = await (await collections.buckets()).findOne({ _id: bucketId });
    expect(bucket!.usedBytes).toBe(0);
    expect(bucket!.freeSlots).toEqual(expect.arrayContaining([0, 1, 2]));
  });

  it("validates ObjectIds and chunk index params cleanly instead of throwing 500 BSONError", async () => {
    const trashRes = await trashPostRoute(
      authedReq("http://localhost:3000/api/nodes/not-an-id/trash", { method: "POST" }),
      { params: Promise.resolve({ id: "not-an-id" }) }
    );
    expect(trashRes.status).toBe(404);

    const restoreRes = await restorePostRoute(
      authedReq("http://localhost:3000/api/nodes/not-an-id/restore", { method: "POST" }),
      { params: Promise.resolve({ id: "not-an-id" }) }
    );
    expect(restoreRes.status).toBe(404);

    const protectRes = await protectPostRoute(
      authedReq("http://localhost:3000/api/nodes/not-an-id/protect", { method: "POST" }),
      { params: Promise.resolve({ id: "not-an-id" }) }
    );
    expect(protectRes.status).toBe(404);

    const copyRes = await copyPostRoute(
      authedReq("http://localhost:3000/api/nodes/not-an-id/copy", { method: "POST" }),
      { params: Promise.resolve({ id: "not-an-id" }) }
    );
    expect(copyRes.status).toBe(404);

    // Malformed chunk index "0abc" must reject with 400
    const badChunkRes = await chunkPutRoute(
      authedReq(`http://localhost:3000/api/uploads/${new ObjectId().toString()}/chunks/0abc`, {
        method: "PUT",
        body: Buffer.from("x"),
      }),
      { params: Promise.resolve({ id: new ObjectId().toString(), index: "0abc" }) }
    );
    expect(badChunkRes.status).toBe(400);
  });

  it("snapshot=1 starred count includes starred shared files consistently", async () => {
    const bucketsCol = await collections.buckets();
    await bucketsCol.insertOne({
      _id: new ObjectId(),
      ownerId: secondUserId,
      label: "Second User R2",
      cloudAccountId: "cf_acc_second",
      cloudAccountAlias: "Second Acc",
      bucketName: "second-bucket",
      endpoint: "https://cf_acc_second.r2.cloudflarestorage.com",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 20 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    });

    const ownedInit = await initUpload({ ownerId, name: "owned-star.txt", size: 12 });
    await writeChunk(ownedInit.uploadId, 0, Buffer.from("owned-star!!"), ownerId);
    const ownedNode = await completeUpload(ownedInit.uploadId, ownerId);

    const sharedInit = await initUpload({ ownerId: secondUserId, name: "shared-star.txt", size: 13 });
    await writeChunk(sharedInit.uploadId, 0, Buffer.from("shared-star!!"), secondUserId);
    const sharedNode = await completeUpload(sharedInit.uploadId, secondUserId);

    await createShare({
      nodeId: sharedNode._id,
      ownerId: secondUserId,
      kind: "email",
      email: "audit-owner@example.com",
      role: "viewer",
    });

    const starsCol = await collections.stars();
    await starsCol.insertMany([
      { _id: new ObjectId(), userId: ownerId, nodeId: ownedNode._id, createdAt: new Date() },
      { _id: new ObjectId(), userId: ownerId, nodeId: sharedNode._id, createdAt: new Date() },
    ]);

    const res = await nodesGetRoute(authedReq("http://localhost:3000/api/nodes?snapshot=1"));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.counts.starred).toBe(2);
    expect(data.counts.shared).toBe(1);
    expect(data.counts.all).toBe(1);
  });

  it("events endpoint sends retry directive and keepalive cleanly", async () => {
    const controller = new AbortController();
    const res = await eventsGetRoute(
      authedReq("http://localhost:3000/api/events", { signal: controller.signal })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const firstChunk = await reader.read();
    const text = new TextDecoder().decode(firstChunk.value);
    expect(text).toContain("retry: 5000");
    expect(text).toContain(": keepalive");
    controller.abort();
    await reader.cancel().catch(() => {});
  });

  it("single-request bootstrap returns user, nodes, sharedNodes, counts, and buckets without losing security", async () => {
    const pngBuf = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 220, g: 38, b: 38 } },
    })
      .png()
      .toBuffer();

    const bucketsCol = await collections.buckets();
    await bucketsCol.insertOne({
      _id: new ObjectId(),
      ownerId: secondUserId,
      label: "Second Bucket",
      cloudAccountId: "cf_acc_sec_thumb",
      cloudAccountAlias: "Sec Thumb",
      bucketName: "sec-thumb-bucket",
      endpoint: "https://cf_acc_sec_thumb.r2.cloudflarestorage.com",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 20 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    });

    const ownedUp = await initUpload({ ownerId, name: "thumb-owned.png", size: pngBuf.length, mime: "image/png" });
    await writeChunk(ownedUp.uploadId, 0, pngBuf, ownerId);
    const ownedFile = await completeUpload(ownedUp.uploadId, ownerId);

    const sharedUp = await initUpload({
      ownerId: secondUserId,
      name: "shared-photo.png",
      size: pngBuf.length,
      mime: "image/png",
    });
    await writeChunk(sharedUp.uploadId, 0, pngBuf, secondUserId);
    const sharedFile = await completeUpload(sharedUp.uploadId, secondUserId);

    await createShare({
      nodeId: sharedFile._id,
      ownerId: secondUserId,
      kind: "email",
      email: "audit-owner@example.com",
      role: "viewer",
      allowDownload: false,
    });

    // Unauthenticated bootstrap MUST return 401
    const unauthRes = await nodesGetRoute(
      new NextRequest("http://localhost:3000/api/nodes?snapshot=1&bootstrap=1")
    );
    expect(unauthRes.status).toBe(401);

    // Authenticated bootstrap returns user, owned/shared nodes, counts, and buckets in 1 request
    const bootRes = await nodesGetRoute(
      authedReq("http://localhost:3000/api/nodes?snapshot=1&bootstrap=1")
    );
    expect(bootRes.status).toBe(200);
    const bootData = await bootRes.json();
    expect(bootData.user.email).toBe("audit-owner@example.com");
    expect(bootData.nodes.some((n: { id: string }) => n.id === ownedFile._id.toString())).toBe(true);
    expect(bootData.sharedNodes.some((n: { id: string }) => n.id === sharedFile._id.toString())).toBe(true);
    expect(bootData.buckets).toHaveLength(1);
    expect(bootData.counts.all).toBe(1);
    expect(bootData.counts.shared).toBe(1);

    // Shared recipient can fetch WebP thumbnail via <img>, while restricted direct fetch stays blocked
    const thumbBlocked = await thumbGetRoute(
      authedReq(`http://localhost:3000/api/nodes/${sharedFile._id.toString()}/thumb`, {
        headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty" },
      }),
      { params: Promise.resolve({ id: sharedFile._id.toString() }) }
    );
    expect(thumbBlocked.status).toBe(403);

    const thumbAllowed = await thumbGetRoute(
      authedReq(`http://localhost:3000/api/nodes/${sharedFile._id.toString()}/thumb`, {
        headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" },
      }),
      { params: Promise.resolve({ id: sharedFile._id.toString() }) }
    );
    expect(thumbAllowed.status).toBe(200);
    expect(thumbAllowed.headers.get("cache-control")).toContain("no-store");

    // Non-restricted owner thumbnail is privately cacheable for instant repeat views
    const ownerThumb = await thumbGetRoute(
      authedReq(`http://localhost:3000/api/nodes/${ownedFile._id.toString()}/thumb`, {
        headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" },
      }),
      { params: Promise.resolve({ id: ownedFile._id.toString() }) }
    );
    expect(ownerThumb.status).toBe(200);
    expect(ownerThumb.headers.get("cache-control")).toContain("max-age=86400");

    // ensureIndexesIfNeeded persists schema marker and avoids redundant re-runs
    global._voyagerIndexesPromise = undefined;
    await ensureIndexesIfNeeded();
    const marker = await (await collections.jobLocks()).findOne({ _id: "schema_indexes_v2" });
    expect(marker).not.toBeNull();
  });

  it("auto-recovers reachable offline buckets on initUpload and surfaces clear diagnostics otherwise", async () => {
    const bucketsCol = await collections.buckets();
    await bucketsCol.updateOne({ _id: bucketId }, { $set: { status: "offline", consecutiveProbeFailures: 3 } });

    // Reachable offline bucket should auto-recover to active during initUpload
    const recoveredInit = await initUpload({
      ownerId,
      name: "recovered.bin",
      size: 1024,
    });
    expect(recoveredInit.uploadId).toBeTruthy();

    const restoredBucket = await bucketsCol.findOne({ _id: bucketId });
    expect(restoredBucket!.status).toBe("active");
    expect(restoredBucket!.consecutiveProbeFailures).toBe(0);

    // Unreachable offline bucket gives actionable offline diagnostic instead of "No active buckets connected"
    await bucketsCol.updateOne({ _id: bucketId }, { $set: { status: "offline" } });
    const underlying = store;
    setChunkStore({
      put: (b, k, body) => underlying.put(b, k, body),
      get: (b, k) => underlying.get(b, k),
      head: (b, k) => underlying.head(b, k),
      delete: (b, k) => underlying.delete(b, k),
      probe: async () => ({ ok: false, ms: 15 }),
    });
    await expect(
      initUpload({ ownerId, name: "offline-fail.bin", size: 1024 })
    ).rejects.toThrow(/offline and unreachable/i);

    // Read-only bucket gives explicit read-only diagnostic (never silently promoted to active)
    await bucketsCol.updateOne({ _id: bucketId }, { $set: { status: "readonly" } });
    setChunkStore(underlying);
    await expect(
      initUpload({ ownerId, name: "readonly-fail.bin", size: 1024 })
    ).rejects.toThrow(/read-only/i);
  });

  it("returns structured 502 error from chunk upload endpoint if all active buckets fail storage write", async () => {
    const init = await initUpload({ ownerId, name: "put-fail.txt", size: 64 });
    const prevStore = store;

    setChunkStore({
      put: async () => {
        throw new Error("Simulated R2 AccessDenied");
      },
      get: (b, k) => prevStore.get(b, k),
      head: (b, k) => prevStore.head(b, k),
      delete: (b, k) => prevStore.delete(b, k),
      probe: (b) => prevStore.probe(b),
    });

    const failRes = await chunkPutRoute(
      authedReq(`http://localhost:3000/api/uploads/${init.uploadId}/chunks/0`, {
        method: "PUT",
        body: Buffer.alloc(64, "x"),
      }),
      { params: Promise.resolve({ id: init.uploadId, index: "0" }) }
    );
    expect(failRes.status).toBe(502);
    const failJson = await failRes.json();
    expect(failJson.code).toBe("STORAGE_UPLOAD_FAILED");
  });
});
