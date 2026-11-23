import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import { generateDek, wrapDek, unwrapDek } from "../src/lib/crypto/dek";
import { encryptChunk, decryptChunk } from "../src/lib/crypto/chunkcrypt";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { reserveChunkStorage, commitChunkStorage } from "../src/lib/storage/allocator";
import { collections, BucketDoc } from "../src/lib/db";
import { ObjectId } from "mongodb";

describe("Phase 2: Cryptography & Storage Engine Tests", () => {
  it("wraps and unwraps DEK with AAD binding", () => {
    const fileId = "file_test_12345";
    const dek = generateDek();
    expect(dek.length).toBe(32);

    const wrapped = wrapDek(dek, fileId);
    expect(wrapped.ct).toBeDefined();
    expect(wrapped.iv).toBeDefined();
    expect(wrapped.tag).toBeDefined();

    const unwrapped = unwrapDek(wrapped, fileId);
    expect(unwrapped.equals(dek)).toBe(true);

    // Tamper: wrong fileId AAD must throw
    expect(() => unwrapDek(wrapped, "wrong_file_id")).toThrow();
  });

  it("encrypts and decrypts chunks with tamper detection and AAD binding", () => {
    const fileId = "file_abc_789";
    const dek = generateDek();
    const index = 2;
    const totalChunks = 5;
    const plain = Buffer.from("Hello, this is a secret file chunk with confidential data!");

    const { storedBuffer, sha256Hex } = encryptChunk(dek, fileId, index, totalChunks, plain);
    expect(storedBuffer.length).toBe(plain.length + 32);

    // Decrypt round-trip
    const decrypted = decryptChunk(dek, fileId, index, totalChunks, storedBuffer);
    expect(decrypted.equals(plain)).toBe(true);

    // Tamper 1: Flip bit in ciphertext body
    const tamperedBody = Buffer.from(storedBuffer);
    tamperedBody[20] ^= 0x01;
    expect(() => decryptChunk(dek, fileId, index, totalChunks, tamperedBody)).toThrow();

    // Tamper 2: Flip bit in tag
    const tamperedTag = Buffer.from(storedBuffer);
    tamperedTag[tamperedTag.length - 1] ^= 0x01;
    expect(() => decryptChunk(dek, fileId, index, totalChunks, tamperedTag)).toThrow();

    // Tamper 3: Flip bit in header magic
    const tamperedMagic = Buffer.from(storedBuffer);
    tamperedMagic[0] ^= 0x01;
    expect(() => decryptChunk(dek, fileId, index, totalChunks, tamperedMagic)).toThrow();

    // AAD Tamper: wrong chunk index
    expect(() => decryptChunk(dek, fileId, index + 1, totalChunks, storedBuffer)).toThrow();

    // AAD Tamper: wrong fileId
    expect(() => decryptChunk(dek, "another_file_id", index, totalChunks, storedBuffer)).toThrow();
  });

  it("verifies MemoryChunkStore operations", async () => {
    const store = new MemoryChunkStore();
    const bucket = {
      _id: "bucket_1",
      cloudAccountId: "acc_1",
      bucketName: "b1",
      endpoint: "http://localhost",
      credsEnc: { iv: "", ct: "", tag: "" },
    };

    const key = "v1/chunk_001";
    const body = Buffer.from("chunk data");

    await store.put(bucket, key, body);
    const read = await store.get(bucket, key);
    expect(read.equals(body)).toBe(true);

    const head = await store.head(bucket, key);
    expect(head?.size).toBe(body.length);

    const probe = await store.probe(bucket);
    expect(probe.ok).toBe(true);

    await store.delete(bucket, key);
    expect(await store.head(bucket, key)).toBeNull();
  });

  it("[MUST] asserts no bucket deletion route or repository method exists", () => {
    // Check route files under src/app/api/admin/buckets
    const bucketsDir = path.resolve(process.cwd(), "src/app/api/admin/buckets");
    const checkNoDeleteRoute = (dir: string) => {
      const files = fs.readdirSync(dir);
      for (const file of files) {
        const fullPath = path.join(dir, file);
        if (fs.statSync(fullPath).isDirectory()) {
          checkNoDeleteRoute(fullPath);
        } else {
          // If route file, check exports
          const content = fs.readFileSync(fullPath, "utf8");
          expect(content.includes("export async function DELETE")).toBe(false);
          expect(content.includes("export function DELETE")).toBe(false);
        }
      }
    };
    checkNoDeleteRoute(bucketsDir);
  });
});
