import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { collections, BucketDoc, NodeDoc } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { initUpload, writeChunk, completeUpload } from "../src/lib/storage/pipeline";
import { replicateNode, scanStorage, healStorage } from "../src/lib/storage/heal";

describe("Phase 6: Sector Map, Scan, Self-Heal & Replication Tests", () => {
  const memoryStore = new MemoryChunkStore();
  const ownerId = new ObjectId();
  const bucketId1 = new ObjectId();
  const bucketId2 = new ObjectId();

  beforeEach(async () => {
    setChunkStore(memoryStore);
    const bucketsCol = await collections.buckets();
    await bucketsCol.deleteMany({});
    const nodesCol = await collections.nodes();
    await nodesCol.deleteMany({});
    const chunksCol = await collections.chunks();
    await chunksCol.deleteMany({});

    // Seed 2 active buckets across 2 different Cloudflare accounts
    const b1: BucketDoc = {
      _id: bucketId1,
      label: "Account 1 Bucket",
      cloudAccountId: "cf_account_alpha",
      cloudAccountAlias: "Account Alpha",
      bucketName: "bucket-alpha",
      endpoint: "http://localhost",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 50 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    const b2: BucketDoc = {
      _id: bucketId2,
      label: "Account 2 Bucket",
      cloudAccountId: "cf_account_beta",
      cloudAccountAlias: "Account Beta",
      bucketName: "bucket-beta",
      endpoint: "http://localhost",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 50 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };

    await bucketsCol.insertMany([b1, b2]);
  });

  it("replicates file across buckets and self-heals corrupted chunks from replica", async () => {
    const payload = Buffer.from("Critical replicated document payload content!");

    // 1. Upload file
    const init = await initUpload({
      ownerId,
      name: "financial-report.docx",
      size: payload.length,
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });

    await writeChunk(init.uploadId, 0, payload, ownerId);
    const completedNode = await completeUpload(init.uploadId, ownerId);
    expect(completedNode.status).toBe("ready");

    // 2. Replicate file
    await replicateNode(completedNode._id, ownerId);

    const chunksCol = await collections.chunks();
    const chunkDoc = await chunksCol.findOne({ fileId: completedNode._id, kind: "data", index: 0 });
    expect(chunkDoc).not.toBeNull();
    expect(chunkDoc!.copies.length).toBe(2);

    const primaryCopy = chunkDoc!.copies.find((c) => c.role === "primary")!;
    const replicaCopy = chunkDoc!.copies.find((c) => c.role === "replica")!;

    expect(primaryCopy.bucketId.toString()).not.toBe(replicaCopy.bucketId.toString());

    // 3. Manually corrupt primary copy stored in memory
    const bucketsCol = await collections.buckets();
    const primaryBucket = await bucketsCol.findOne({ _id: primaryCopy.bucketId });

    // Put corrupted data
    await memoryStore.put(
      {
        _id: primaryBucket!._id.toString(),
        cloudAccountId: primaryBucket!.cloudAccountId,
        bucketName: primaryBucket!.bucketName,
        endpoint: primaryBucket!.endpoint,
        credsEnc: primaryBucket!.credsEnc,
      },
      primaryCopy.objectKey,
      Buffer.from("corrupted bit-flip data")
    );

    // 4. Scan storage: flags corrupted chunk
    const scanRes = await scanStorage({ fileId: completedNode._id });
    expect(scanRes.corrupt).toBe(1);

    const scannedChunk = await chunksCol.findOne({ _id: chunkDoc!._id });
    const damagedPrimary = scannedChunk!.copies.find((c) => c.role === "primary")!;
    expect(damagedPrimary.state).toBe("corrupt");

    // 5. Heal cluster: copies good data from replica to a new location
    const healRes = await healStorage({ fileId: completedNode._id });
    expect(healRes.healed).toBe(1);

    // Verify chunk is restored to healthy state
    const healedChunk = await chunksCol.findOne({ _id: chunkDoc!._id });
    const healthyCopies = healedChunk!.copies.filter((c) => c.state === "ok");
    expect(healthyCopies.length).toBeGreaterThanOrEqual(1);
  });
});
