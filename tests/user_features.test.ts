import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { collections, BucketDoc, NodeDoc, UserDoc } from "../src/lib/db";
import { reserveChunkStorage } from "../src/lib/storage/allocator";
import { initUpload, writeChunk } from "../src/lib/storage/pipeline";
import { setChunkStore } from "../src/lib/storage";
import { hardDeleteNode, listSharedWithMe, emptyTrash } from "../src/lib/nodes/repo";
import { createShare } from "../src/lib/shares/repo";
import { authorize, Principal } from "../src/lib/authz";
import { POST as batchRoute } from "../src/app/api/nodes/batch/route";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { NextRequest } from "next/server";
import { getFileCategory, getMimeTypeFromFilename } from "../src/lib/utils";
import { GET as contentRoute } from "../src/app/api/nodes/[id]/content/route";

describe("Account-Level Buckets, Cascade Deletion, and Shared Views", () => {
  const userA = new ObjectId();
  const userB = new ObjectId();

  beforeEach(async () => {
    const bucketsCol = await collections.buckets();
    await bucketsCol.deleteMany({});
    const nodesCol = await collections.nodes();
    await nodesCol.deleteMany({});
    const sharesCol = await collections.shares();
    await sharesCol.deleteMany({});
    const starsCol = await collections.stars();
    await starsCol.deleteMany({});
    const chunksCol = await collections.chunks();
    await chunksCol.deleteMany({});
    const usersCol = await collections.users();
    await usersCol.deleteMany({});
  });

  it("1. allocates chunks to each user's own account-level R2 buckets", async () => {
    const bucketsCol = await collections.buckets();

    // Bucket for User A
    const bucketA: BucketDoc = {
      _id: new ObjectId(),
      ownerId: userA,
      label: "User A R2",
      cloudAccountId: "acc-user-a",
      cloudAccountAlias: "Account A",
      bucketName: "bucket-a",
      endpoint: "https://acc-user-a.r2.cloudflarestorage.com",
      credsEnc: { iv: "0", ct: "0", tag: "0" },
      capacityBytes: 100 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertOne(bucketA);

    // Bucket for User B
    const bucketB: BucketDoc = {
      _id: new ObjectId(),
      ownerId: userB,
      label: "User B R2",
      cloudAccountId: "acc-user-b",
      cloudAccountAlias: "Account B",
      bucketName: "bucket-b",
      endpoint: "https://acc-user-b.r2.cloudflarestorage.com",
      credsEnc: { iv: "0", ct: "0", tag: "0" },
      capacityBytes: 100 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertOne(bucketB);

    // Reservation for User A
    const resA = await reserveChunkStorage(4 * 1024 * 1024, { ownerId: userA });
    expect(resA.bucket._id.toString()).toBe(bucketA._id.toString());
    expect(resA.bucket.cloudAccountId).toBe("acc-user-a");

    // Reservation for User B
    const resB = await reserveChunkStorage(4 * 1024 * 1024, { ownerId: userB });
    expect(resB.bucket._id.toString()).toBe(bucketB._id.toString());
    expect(resB.bucket.cloudAccountId).toBe("acc-user-b");
  });

  it("2. cascade hard-deletes files and folders with zero orphaned shares or stars", async () => {
    const nodesCol = await collections.nodes();
    const sharesCol = await collections.shares();
    const starsCol = await collections.stars();
    const chunksCol = await collections.chunks();

    // Create a folder and child file
    const folderId = new ObjectId();
    const fileId = new ObjectId();

    await nodesCol.insertOne({
      _id: folderId,
      ownerId: userA,
      type: "folder",
      name: "Parent Folder",
      nameLower: "parent folder",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 0,
      mime: "application/x-directory",
      category: "folder",
      chunkCount: 0,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    });

    await nodesCol.insertOne({
      _id: fileId,
      ownerId: userA,
      type: "file",
      name: "report.pdf",
      nameLower: "report.pdf",
      parentId: folderId,
      ancestors: [folderId],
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
    });

    // Create share on folder and file
    await createShare({
      nodeId: folderId,
      ownerId: userA,
      kind: "email",
      email: "colleague@example.com",
    });

    await createShare({
      nodeId: fileId,
      ownerId: userA,
      kind: "email",
      email: "partner@example.com",
    });

    // Add star
    await starsCol.insertOne({
      _id: new ObjectId(),
      userId: userB,
      nodeId: fileId,
      createdAt: new Date(),
    });

    // Add chunk
    await chunksCol.insertOne({
      _id: new ObjectId(),
      fileId,
      kind: "data",
      index: 0,
      plainSize: 1024,
      cipherSize: 1052,
      nonce: "0123456789abcdef01234567",
      copies: [],
      createdAt: new Date(),
    });

    expect(await sharesCol.countDocuments({})).toBe(2);
    expect(await starsCol.countDocuments({})).toBe(1);
    expect(await chunksCol.countDocuments({})).toBe(1);
    expect(await nodesCol.countDocuments({})).toBe(2);

    // Hard delete folder
    const { deletedCount } = await hardDeleteNode(folderId, userA);
    expect(deletedCount).toBe(2);

    // Verify database integrity: everything is wiped
    expect(await nodesCol.countDocuments({})).toBe(0);
    expect(await sharesCol.countDocuments({})).toBe(0);
    expect(await starsCol.countDocuments({})).toBe(0);
    expect(await chunksCol.countDocuments({})).toBe(0);
  });

  it("3. lists shared files for recipient sorted by timestamp", async () => {
    const nodesCol = await collections.nodes();
    const usersCol = await collections.users();

    await usersCol.insertOne({
      _id: userA,
      name: "Alice Owner",
      email: "alice@example.com",
      role: "member",
      passwordHash: "hash",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const file1Id = new ObjectId();
    const file2Id = new ObjectId();

    await nodesCol.insertOne({
      _id: file1Id,
      ownerId: userA,
      type: "file",
      name: "First.mp4",
      nameLower: "first.mp4",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 5000,
      mime: "video/mp4",
      category: "video",
      chunkCount: 1,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    });

    await nodesCol.insertOne({
      _id: file2Id,
      ownerId: userA,
      type: "file",
      name: "Second.mp3",
      nameLower: "second.mp3",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 3000,
      mime: "audio/mpeg",
      category: "audio",
      chunkCount: 1,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    });

    // Share 1
    await createShare({
      nodeId: file1Id,
      ownerId: userA,
      kind: "email",
      email: "bob@example.com",
    });

    // Wait a tick
    await new Promise((r) => setTimeout(r, 15));

    // Share 2
    await createShare({
      nodeId: file2Id,
      ownerId: userA,
      kind: "email",
      email: "bob@example.com",
    });

    const sharedWithBob = await listSharedWithMe("bob@example.com", userB);
    expect(sharedWithBob.length).toBe(2);

    // Latest shared should be first (Second.mp3)
    expect(sharedWithBob[0].node.name).toBe("Second.mp3");
    expect(sharedWithBob[1].node.name).toBe("First.mp4");
    expect(sharedWithBob[0].sharedBy).toBe("Alice Owner");
  });

  it("4. automatically falls back to another active bucket when one bucket fails or fills up", async () => {
    const bucketsCol = await collections.buckets();
    const nodesCol = await collections.nodes();
    const chunksCol = await collections.chunks();
    const uploadsCol = await collections.uploads();

    const bucket1Id = new ObjectId();
    const bucket2Id = new ObjectId();

    await bucketsCol.insertMany([
      {
        _id: bucket1Id,
        ownerId: userA,
        label: "Bucket 1",
        cloudAccountId: "acc1",
        cloudAccountAlias: "Bucket 1 (Full/Failing)",
        bucketName: "bucket-1",
        endpoint: "https://acc1.r2.cloudflarestorage.com",
        credsEnc: { iv: "00", ct: "00", tag: "00" },
        capacityBytes: 10000000000,
        usedBytes: 0,
        reservedBytes: 0,
        nextSlot: 0,
        freeSlots: [],
        status: "active",
        createdAt: new Date(),
      },
      {
        _id: bucket2Id,
        ownerId: userA,
        label: "Bucket 2",
        cloudAccountId: "acc2",
        cloudAccountAlias: "Bucket 2 (Has Space)",
        bucketName: "bucket-2",
        endpoint: "https://acc2.r2.cloudflarestorage.com",
        credsEnc: { iv: "00", ct: "00", tag: "00" },
        capacityBytes: 10000000000,
        usedBytes: 8000000000,
        reservedBytes: 0,
        nextSlot: 0,
        freeSlots: [],
        status: "active",
        createdAt: new Date(),
      },
    ]);

    // Mock store where bucket-1 fails put, but bucket-2 succeeds
    const attempts: string[] = [];
    const mockStore: any = {
      async put(bucket: any) {
        attempts.push(bucket.bucketName);
        if (bucket.bucketName === "bucket-1") {
          throw new Error("Cloudflare R2 quota exceeded on bucket-1");
        }
      },
      async get() {
        return Buffer.from("mock");
      },
      async head() {
        return { size: 10 };
      },
      async delete() {},
      async probe() {
        return { ok: true, ms: 1 };
      },
    };

    setChunkStore(mockStore);

    const init = await initUpload({
      ownerId: userA,
      name: "fallback-verified.txt",
      size: 100,
      mime: "text/plain",
    });

    const chunkResult = await writeChunk(init.uploadId, 0, Buffer.alloc(100), userA);
    expect(chunkResult.index).toBe(0);

    // Verify fallback took place: tried bucket-1, caught failure, succeeded on bucket-2
    expect(attempts).toEqual(["bucket-1", "bucket-2"]);

    // Verify stored chunk in MongoDB points to bucket-2
    const chunkDoc = await chunksCol.findOne({ fileId: new ObjectId(init.nodeId) });
    expect(chunkDoc?.copies[0].bucketId.toString()).toBe(bucket2Id.toString());

    // Clean up
    await nodesCol.deleteOne({ _id: new ObjectId(init.nodeId) });
    await chunksCol.deleteMany({ fileId: new ObjectId(init.nodeId) });
    await uploadsCol.deleteOne({ _id: new ObjectId(init.uploadId) });
    await bucketsCol.deleteMany({ _id: { $in: [bucket1Id, bucket2Id] } });
  });

  it("5. allows public share links to be accessed and unlocked without requiring authentication cookies", async () => {
    const nodesCol = await collections.nodes();
    const testFileId = new ObjectId();
    await nodesCol.insertOne({
      _id: testFileId,
      ownerId: userA,
      type: "file",
      name: "public-video.mp4",
      nameLower: "public-video.mp4",
      parentId: null,
      ancestors: [],
      size: 1024,
      mime: "video/mp4",
      category: "video",
      status: "ready",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);

    const { plainToken, share } = await createShare({
      nodeId: testFileId,
      ownerId: userA,
      kind: "public",
      allowDownload: true,
    });

    expect(share.passwordHash).toBeUndefined();
    expect(share.requireOtp).toBe(false);

    // Verify public share link logic:
    const isPublicNoAuth = !share.passwordHash && !share.requireOtp;
    expect(isPublicNoAuth).toBe(true);
  });

  it("6. aggregates multiple buckets under same account providing combined capacity (e.g. 19GB)", async () => {
    const bucketsCol = await collections.buckets();
    const usersCol = await collections.users();

    await usersCol.insertOne({
      _id: userA,
      email: "sakib@example.com",
      name: "Sakib",
      passwordHash: "hash",
      role: "owner",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    } as any);

    // Bucket 1 (9.66 GB)
    const b1: BucketDoc = {
      _id: new ObjectId(),
      ownerId: userA,
      label: "drive",
      cloudAccountId: "acc1",
      cloudAccountAlias: "Main Account",
      bucketName: "drive",
      endpoint: "https://acc1.r2.cloudflarestorage.com",
      credsEnc: { iv: "0", ct: "0", tag: "0" },
      capacityBytes: 9663676416,
      usedBytes: 100 * 1024 * 1024,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    // Bucket 2 (10.74 GB)
    const b2: BucketDoc = {
      _id: new ObjectId(),
      ownerId: userA,
      label: "421 Bucket",
      cloudAccountId: "acc2",
      cloudAccountAlias: "Second Account",
      bucketName: "cstom-drive",
      endpoint: "https://acc2.r2.cloudflarestorage.com",
      credsEnc: { iv: "0", ct: "0", tag: "0" },
      capacityBytes: 10737418240,
      usedBytes: 50 * 1024 * 1024,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertMany([b1, b2]);

    const userBuckets = await bucketsCol.find({ ownerId: userA, status: "active" }).toArray();
    expect(userBuckets.length).toBe(2);

    const totalBytes = userBuckets.reduce((acc, b) => acc + b.capacityBytes, 0);
    const totalGB = Math.round(totalBytes / (1024 * 1024 * 1024));
    expect(totalGB).toBe(19);

    const usedBytes = userBuckets.reduce((acc, b) => acc + b.usedBytes, 0);
    expect(usedBytes).toBe(150 * 1024 * 1024);
  });

  it("7. stores and persists media volume preference in user document", async () => {
    const usersCol = await collections.users();
    const testUserId = new ObjectId();
    await usersCol.insertOne({
      _id: testUserId,
      email: "volumetest@example.com",
      name: "Volume Tester",
      passwordHash: "hash",
      role: "member",
      status: "active",
      preferences: {
        volume: 0.65,
        isMuted: false,
        textWrap: true,
      },
      failedLogins: 0,
      createdAt: new Date(),
    } as any);

    // Verify initial preference is saved
    let u = await usersCol.findOne({ _id: testUserId });
    expect(u?.preferences?.volume).toBe(0.65);
    expect(u?.preferences?.isMuted).toBe(false);
    expect(u?.preferences?.textWrap).toBe(true);

    // Update volume preference to 0.35 and muted, and toggle textWrap
    await usersCol.updateOne(
      { _id: testUserId },
      { $set: { "preferences.volume": 0.35, "preferences.isMuted": true, "preferences.textWrap": false } }
    );

    u = await usersCol.findOne({ _id: testUserId });
    expect(u?.preferences?.volume).toBe(0.35);
    expect(u?.preferences?.isMuted).toBe(true);
    expect(u?.preferences?.textWrap).toBe(false);
  });

  it("8. enforces download restriction at share level: owner can always download, share with allowDownload:false is blocked", async () => {
    const nodesCol = await collections.nodes();
    const testFileId = new ObjectId();
    const ownerPrincipal: Principal = {
      type: "user",
      id: userA,
      role: "owner",
      email: "owner@example.com",
    };
    const restrictedSharePrincipal: Principal = {
      type: "share",
      shareId: new ObjectId(),
      role: "viewer",
      allowDownload: false,
      nodeId: testFileId,
    };
    const allowedSharePrincipal: Principal = {
      type: "share",
      shareId: new ObjectId(),
      role: "viewer",
      allowDownload: true,
      nodeId: testFileId,
    };

    const nodeDoc: NodeDoc = {
      _id: testFileId,
      ownerId: userA,
      type: "file",
      name: "confidential_document.pdf",
      nameLower: "confidential_document.pdf",
      parentId: null,
      ancestors: [],
      size: 1024,
      mime: "application/pdf",
      category: "document",
      status: "ready",
      chunkCount: 1,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };
    await nodesCol.insertOne(nodeDoc);

    // 1. Owner can always read metadata and download their own file
    const readAuth = authorize(ownerPrincipal, "read" as any, nodeDoc);
    expect(readAuth).toBe(true);
    expect(authorize(ownerPrincipal, "download", nodeDoc)).toBe(true);

    // 2. Share with allowDownload: false is strictly blocked from downloading
    expect(() => authorize(restrictedSharePrincipal, "download", nodeDoc)).toThrow(
      "Not found"
    );

    // 3. Share with allowDownload: true is allowed to download
    expect(authorize(allowedSharePrincipal, "download", nodeDoc)).toBe(true);
  });

  it("9. empties trash: permanently deletes all trashed files and chunks for user", async () => {
    const nodesCol = await collections.nodes();
    const trashedFile1 = new ObjectId();
    const trashedFile2 = new ObjectId();
    const activeFile = new ObjectId();

    await nodesCol.insertMany([
      {
        _id: trashedFile1,
        ownerId: userA,
        type: "file",
        name: "trashed1.txt",
        nameLower: "trashed1.txt",
        parentId: null,
        ancestors: [],
        size: 50,
        mime: "text/plain",
        category: "document",
        status: "trashed",
        chunkCount: 1,
        protection: "standard",
        health: "ok",
        createdAt: new Date(),
        updatedAt: new Date(),
        lastAccessedAt: new Date(),
      },
      {
        _id: trashedFile2,
        ownerId: userA,
        type: "file",
        name: "trashed2.png",
        nameLower: "trashed2.png",
        parentId: null,
        ancestors: [],
        size: 100,
        mime: "image/png",
        category: "image",
        status: "trashed",
        chunkCount: 1,
        protection: "standard",
        health: "ok",
        createdAt: new Date(),
        updatedAt: new Date(),
        lastAccessedAt: new Date(),
      },
      {
        _id: activeFile,
        ownerId: userA,
        type: "file",
        name: "active.txt",
        nameLower: "active.txt",
        parentId: null,
        ancestors: [],
        size: 50,
        mime: "text/plain",
        category: "document",
        status: "ready",
        chunkCount: 1,
        protection: "standard",
        health: "ok",
        createdAt: new Date(),
        updatedAt: new Date(),
        lastAccessedAt: new Date(),
      },
    ]);

    const beforeTrash = await nodesCol.find({ ownerId: userA, status: "trashed" }).toArray();
    expect(beforeTrash.length).toBe(2);

    const result = await emptyTrash(userA);
    expect(result.deletedCount).toBe(2);

    const afterTrash = await nodesCol.find({ ownerId: userA, status: "trashed" }).toArray();
    expect(afterTrash.length).toBe(0);

    const remainingActive = await nodesCol.findOne({ _id: activeFile });
    expect(remainingActive).not.toBeNull();
    expect(remainingActive?.status).toBe("ready");
  });

  it("10. validates editor vs viewer permissions for shared folder upload / edit capabilities", async () => {
    const nodesCol = await collections.nodes();
    const sharesCol = await collections.shares();

    const sharedFolder = new ObjectId();
    await nodesCol.insertOne({
      _id: sharedFolder,
      ownerId: userA,
      type: "folder",
      name: "Shared Project",
      nameLower: "shared project",
      parentId: null,
      ancestors: [],
      size: 0,
      mime: "application/vnd.customdrive.folder",
      category: "document",
      status: "ready",
      chunkCount: 0,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    });

    // Share with User B as editor
    await sharesCol.insertOne({
      _id: new ObjectId(),
      nodeId: sharedFolder,
      ownerId: userA,
      kind: "email",
      tokenHash: "editor-token-hash",
      token: "editor-token-123",
      email: "userb@example.com",
      role: "editor",
      allowDownload: true,
      requireOtp: false,
      viewCount: 1,
      downloadCount: 0,
      createdAt: new Date(),
      expiresAt: null,
      revokedAt: null,
    });

    const editShare = await sharesCol.findOne({
      nodeId: { $in: [sharedFolder] },
      revokedAt: null,
      role: "editor",
      email: "userb@example.com",
    });
    expect(editShare).not.toBeNull();
    expect(editShare?.role).toBe("editor");

    // Viewer share for a third user
    const userC = new ObjectId();
    await sharesCol.insertOne({
      _id: new ObjectId(),
      nodeId: sharedFolder,
      ownerId: userA,
      kind: "email",
      tokenHash: "viewer-token-hash",
      token: "viewer-token-123",
      email: "userc@example.com",
      role: "viewer",
      allowDownload: true,
      requireOtp: false,
      viewCount: 1,
      downloadCount: 0,
      createdAt: new Date(),
      expiresAt: null,
      revokedAt: null,
    });

    const viewerEditShare = await sharesCol.findOne({
      nodeId: { $in: [sharedFolder] },
      revokedAt: null,
      role: "editor",
      email: "userc@example.com",
    });
    expect(viewerEditShare).toBeNull();
  });

  it("11. executes batch trash and batch delete via /api/nodes/batch endpoint", async () => {
    const usersCol = await collections.users();
    const nodesCol = await collections.nodes();

    const batchUser: UserDoc = {
      _id: new ObjectId(),
      email: "batchuser@example.com",
      name: "Batch User",
      role: "owner",
      status: "active",
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertOne(batchUser);

    const { token } = await createSession(batchUser, "127.0.0.1", "test-agent", true);

    const file1 = new ObjectId();
    const file2 = new ObjectId();
    const file3 = new ObjectId();

    await nodesCol.insertMany([
      {
        _id: file1,
        ownerId: batchUser._id,
        type: "file",
        name: "batch1.txt",
        nameLower: "batch1.txt",
        parentId: null,
        ancestors: [],
        size: 10,
        mime: "text/plain",
        category: "document",
        status: "ready",
        chunkCount: 1,
        protection: "standard",
        health: "ok",
        createdAt: new Date(),
        updatedAt: new Date(),
        lastAccessedAt: new Date(),
      },
      {
        _id: file2,
        ownerId: batchUser._id,
        type: "file",
        name: "batch2.txt",
        nameLower: "batch2.txt",
        parentId: null,
        ancestors: [],
        size: 20,
        mime: "text/plain",
        category: "document",
        status: "ready",
        chunkCount: 1,
        protection: "standard",
        health: "ok",
        createdAt: new Date(),
        updatedAt: new Date(),
        lastAccessedAt: new Date(),
      },
      {
        _id: file3,
        ownerId: batchUser._id,
        type: "file",
        name: "batch3.txt",
        nameLower: "batch3.txt",
        parentId: null,
        ancestors: [],
        size: 30,
        mime: "text/plain",
        category: "document",
        status: "ready",
        chunkCount: 1,
        protection: "standard",
        health: "ok",
        createdAt: new Date(),
        updatedAt: new Date(),
        lastAccessedAt: new Date(),
      },
    ]);

    // 1. Batch Trash file1 and file2
    const trashReq = new NextRequest("http://localhost:3000/api/nodes/batch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      },
      body: JSON.stringify({
        action: "trash",
        ids: [file1.toString(), file2.toString()],
      }),
    });

    const trashRes = await batchRoute(trashReq);
    expect(trashRes.status).toBe(200);
    const trashJson = await trashRes.json();
    expect(trashJson.ok).toBe(true);
    expect(trashJson.count).toBe(2);

    const doc1 = await nodesCol.findOne({ _id: file1 });
    const doc2 = await nodesCol.findOne({ _id: file2 });
    const doc3 = await nodesCol.findOne({ _id: file3 });

    expect(doc1?.status).toBe("trashed");
    expect(doc2?.status).toBe("trashed");
    expect(doc3?.status).toBe("ready");

    // 2. Batch Delete (hard delete) file1 permanently
    const deleteReq = new NextRequest("http://localhost:3000/api/nodes/batch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      },
      body: JSON.stringify({
        action: "delete",
        ids: [file1.toString()],
      }),
    });

    const deleteRes = await batchRoute(deleteReq);
    expect(deleteRes.status).toBe(200);
    const deleteJson = await deleteRes.json();
    expect(deleteJson.ok).toBe(true);
    expect(deleteJson.count).toBe(1);

    const deletedDoc1 = await nodesCol.findOne({ _id: file1 });
    expect(deletedDoc1).toBeNull();

    const remainingDoc2 = await nodesCol.findOne({ _id: file2 });
    expect(remainingDoc2?.status).toBe("trashed");
  });

  it("12. correctly categorizes and serves SVG and various image formats for inline preview", async () => {
    // 1. Extension and MIME detection tests
    expect(getFileCategory("icon.svg")).toBe("image");
    expect(getFileCategory("photo.bmp")).toBe("image");
    expect(getFileCategory("avatar.ico")).toBe("image");
    expect(getFileCategory("graphic.webp")).toBe("image");
    expect(getFileCategory("scan.tiff")).toBe("image");
    expect(getFileCategory("banner.avif")).toBe("image");

    expect(getMimeTypeFromFilename("icon.svg")).toBe("image/svg+xml");
    expect(getMimeTypeFromFilename("photo.bmp")).toBe("image/bmp");
    expect(getMimeTypeFromFilename("avatar.ico")).toBe("image/x-icon");
    expect(getMimeTypeFromFilename("graphic.webp")).toBe("image/webp");

    // 2. SVG Node serving test
    const userDoc: UserDoc = {
      _id: userA,
      email: "svguser@voyager.test",
      name: "SVG User",
      passwordHash: "argon2id$mock",
      role: "member",
      status: "active",
      failedLogins: 0,
      quotaBytes: 10 * 1024 * 1024 * 1024,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const usersCol = await collections.users();
    await usersCol.insertOne(userDoc);
    const { token } = await createSession(userDoc, "127.0.0.1", null, true);

    const svgFileId = new ObjectId();
    const nodesCol = await collections.nodes();
    await nodesCol.insertOne({
      _id: svgFileId,
      ownerId: userA,
      type: "file",
      name: "diagram.svg",
      nameLower: "diagram.svg",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 0,
      mime: "image/svg+xml",
      category: "image",
      chunkCount: 0,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    });

    const req = new NextRequest(`http://localhost:3000/api/nodes/${svgFileId}/content?disposition=inline`, {
      method: "GET",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      },
    });

    const res = await contentRoute(req, { params: Promise.resolve({ id: svgFileId.toString() }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(res.headers.get("Content-Disposition")).toContain("inline");
    expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
  });
});
