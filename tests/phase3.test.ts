import { describe, it, expect, beforeEach } from "vitest";
import { sanitizeNodeName, generateUniqueSuffix } from "../src/lib/nodes/names";
import { parseRange } from "../src/lib/stream/range";
import { initUpload, writeChunk, completeUpload } from "../src/lib/storage/pipeline";
import { createContentStream } from "../src/lib/stream/engine";
import { setChunkStore } from "../src/lib/storage";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { collections, BucketDoc } from "../src/lib/db";
import { ObjectId } from "mongodb";

describe("Phase 3: Files, Chunked Upload and Streaming Engine", () => {
  const memoryStore = new MemoryChunkStore();

  beforeEach(async () => {
    setChunkStore(memoryStore);
  });

  it("sanitizes node names and generates unique suffixes", () => {
    // Valid names
    expect(sanitizeNodeName("my-document.pdf")).toBe("my-document.pdf");
    expect(sanitizeNodeName("  trimmed name.txt  ")).toBe("trimmed name.txt");

    // Trailing dots and spaces stripped
    expect(sanitizeNodeName("filename....")).toBe("filename");

    // Path separators rejected
    expect(() => sanitizeNodeName("folder/file.txt")).toThrow();
    expect(() => sanitizeNodeName("folder\\file.txt")).toThrow();

    // Empty rejected
    expect(() => sanitizeNodeName("   ")).toThrow();

    // Bidi override rejected
    expect(() => sanitizeNodeName("report\u202Eexe.pdf")).toThrow();

    // Unique suffixing
    const existing = new Set(["photo.png", "photo (1).png"]);
    expect(generateUniqueSuffix("photo.png", existing)).toBe("photo (2).png");
    expect(generateUniqueSuffix("unique.png", existing)).toBe("unique.png");
  });

  it("parses Range headers correctly for all edge cases", () => {
    const totalSize = 1000;

    // Standard range
    expect(parseRange("bytes=0-499", totalSize)).toEqual({ start: 0, end: 499 });

    // Prefix range (from byte 500 to end)
    expect(parseRange("bytes=500-", totalSize)).toEqual({ start: 500, end: 999 });

    // Suffix range (last 100 bytes)
    expect(parseRange("bytes=-100", totalSize)).toEqual({ start: 900, end: 999 });

    // Exactly last byte
    expect(parseRange("bytes=-1", totalSize)).toEqual({ start: 999, end: 999 });
    expect(parseRange("bytes=999-999", totalSize)).toEqual({ start: 999, end: 999 });

    // Exceeding range beyond totalSize throws 416
    expect(() => parseRange("bytes=1000-", totalSize)).toThrow();
    expect(() => parseRange("bytes=500-400", totalSize)).toThrow();
    expect(() => parseRange("bytes=malformed", totalSize)).toThrow();
  });

  it("executes full chunked upload and streaming download with byte-exact match", async () => {
    const ownerId = new ObjectId();
    const bucketsCol = await collections.buckets();

    // Seed test bucket
    const bucketId = new ObjectId();
    const testBucket: BucketDoc = {
      _id: bucketId,
      label: "Test Bucket",
      cloudAccountId: "acc_test",
      cloudAccountAlias: "Account 1",
      bucketName: "test-bucket",
      endpoint: "http://localhost",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 100 * 1024 * 1024, // 100 MB
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertOne(testBucket);

    // Create a 1500 byte payload
    const plainPayload = Buffer.alloc(1500);
    for (let i = 0; i < plainPayload.length; i++) {
      plainPayload[i] = i % 256;
    }

    // Initialize upload
    const initRes = await initUpload({
      ownerId,
      name: "test-data.bin",
      size: plainPayload.length,
      mime: "application/octet-stream",
    });

    expect(initRes.totalChunks).toBe(1);

    // Write chunk 0
    const chunkRes = await writeChunk(initRes.uploadId, 0, plainPayload, ownerId);
    expect(chunkRes.index).toBe(0);
    expect(chunkRes.received).toBe(1);

    // Complete upload
    const completedNode = await completeUpload(initRes.uploadId, ownerId);
    expect(completedNode.status).toBe("ready");
    expect(completedNode.digest).toBeDefined();

    // Stream download full payload
    const stream = await createContentStream({
      node: completedNode,
      start: 0,
      end: plainPayload.length - 1,
    });

    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }

    const downloadedBuffer = Buffer.concat(chunks);
    expect(downloadedBuffer.equals(plainPayload)).toBe(true);

    // Partial Range stream (e.g. bytes 100-299)
    const partialStream = await createContentStream({
      node: completedNode,
      start: 100,
      end: 299,
    });
    const partialReader = partialStream.getReader();
    const partialChunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await partialReader.read();
      if (done) break;
      partialChunks.push(value);
    }
    const downloadedPartial = Buffer.concat(partialChunks);
    expect(downloadedPartial.equals(plainPayload.subarray(100, 300))).toBe(true);
  });
});
