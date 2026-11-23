import { ChunkStore, BucketRef } from "./ChunkStore";

export class MemoryChunkStore implements ChunkStore {
  // Map<bucketId, Map<key, Buffer>>
  private storage = new Map<string, Map<string, Buffer>>();

  private getBucketMap(bucketId: string): Map<string, Buffer> {
    let b = this.storage.get(bucketId);
    if (!b) {
      b = new Map();
      this.storage.set(bucketId, b);
    }
    return b;
  }

  async put(bucket: BucketRef, key: string, body: Buffer): Promise<void> {
    const b = this.getBucketMap(bucket._id);
    b.set(key, Buffer.from(body));
  }

  async get(bucket: BucketRef, key: string): Promise<Buffer> {
    const b = this.getBucketMap(bucket._id);
    const buf = b.get(key);
    if (!buf) {
      throw new Error(`Object not found in memory store: ${key}`);
    }
    return Buffer.from(buf);
  }

  async head(bucket: BucketRef, key: string): Promise<{ size: number } | null> {
    const b = this.getBucketMap(bucket._id);
    const buf = b.get(key);
    if (!buf) return null;
    return { size: buf.length };
  }

  async delete(bucket: BucketRef, key: string): Promise<void> {
    const b = this.getBucketMap(bucket._id);
    b.delete(key);
  }

  async probe(bucket: BucketRef): Promise<{ ok: boolean; ms: number }> {
    const start = Date.now();
    const testKey = `probe_${Date.now()}`;
    const testBuf = Buffer.from("probe");
    await this.put(bucket, testKey, testBuf);
    await this.get(bucket, testKey);
    await this.delete(bucket, testKey);
    return { ok: true, ms: Date.now() - start };
  }
}
