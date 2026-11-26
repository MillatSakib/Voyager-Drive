import crypto from "crypto";
import { ChunkStore, BucketRef, StoredObjectSummary, BatchDeleteResult } from "./ChunkStore";

interface MemoryObjectEntry {
  data: Buffer;
  lastModified: Date;
}

export class MemoryChunkStore implements ChunkStore {
  // Map<bucketId, Map<key, MemoryObjectEntry>>
  private storage = new Map<string, Map<string, MemoryObjectEntry>>();

  private getBucketMap(bucketId: string): Map<string, MemoryObjectEntry> {
    let b = this.storage.get(bucketId);
    if (!b) {
      b = new Map();
      this.storage.set(bucketId, b);
    }
    return b;
  }

  async put(bucket: BucketRef, key: string, body: Buffer): Promise<void> {
    const b = this.getBucketMap(bucket._id);
    b.set(key, { data: Buffer.from(body), lastModified: new Date() });
  }

  async get(bucket: BucketRef, key: string): Promise<Buffer> {
    const b = this.storage.get(bucket._id);
    const entry = b?.get(key);
    if (!entry) {
      const err = new Error(`Object not found in memory store: ${key}`) as Error & { code?: string };
      err.code = "ENOENT";
      throw err;
    }
    return Buffer.from(entry.data);
  }

  async head(bucket: BucketRef, key: string): Promise<{ size: number } | null> {
    const entry = this.storage.get(bucket._id)?.get(key);
    if (!entry) return null;
    return { size: entry.data.length };
  }

  async delete(bucket: BucketRef, key: string): Promise<void> {
    const b = this.storage.get(bucket._id);
    if (!b) return;
    b.delete(key);
    if (b.size === 0) {
      this.storage.delete(bucket._id);
    }
  }

  async deleteMany(bucket: BucketRef, keys: string[]): Promise<BatchDeleteResult> {
    const deleted: string[] = [];
    const errors: string[] = [];
    for (const key of Array.from(new Set(keys))) {
      try {
        await this.delete(bucket, key);
        deleted.push(key);
      } catch {
        errors.push(key);
      }
    }
    return { deleted, errors };
  }

  async list(bucket: BucketRef): Promise<StoredObjectSummary[]> {
    const b = this.storage.get(bucket._id);
    if (!b) return [];
    return Array.from(b.entries()).map(([key, entry]) => ({
      key,
      size: entry.data.length,
      lastModified: entry.lastModified,
    }));
  }

  async probe(bucket: BucketRef): Promise<{ ok: boolean; ms: number }> {
    const start = Date.now();
    const testKey = `_probe_${crypto.randomBytes(8).toString("hex")}`;
    const testBuf = Buffer.from("probe");
    try {
      await this.put(bucket, testKey, testBuf);
      await this.get(bucket, testKey);
      return { ok: true, ms: Date.now() - start };
    } catch {
      return { ok: false, ms: Date.now() - start };
    } finally {
      await this.delete(bucket, testKey).catch(() => {});
    }
  }
}
