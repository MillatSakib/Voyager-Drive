import fs from "fs/promises";
import path from "path";
import { ChunkStore, BucketRef } from "./ChunkStore";

export class FsChunkStore implements ChunkStore {
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || path.resolve(process.cwd(), ".storage_fs");
  }

  private getObjectPath(bucketId: string, key: string): string {
    const safeKey = key.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(this.baseDir, bucketId, safeKey);
  }

  async put(bucket: BucketRef, key: string, body: Buffer): Promise<void> {
    const p = this.getObjectPath(bucket._id, key);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, body);
  }

  async get(bucket: BucketRef, key: string): Promise<Buffer> {
    const p = this.getObjectPath(bucket._id, key);
    return await fs.readFile(p);
  }

  async head(bucket: BucketRef, key: string): Promise<{ size: number } | null> {
    const p = this.getObjectPath(bucket._id, key);
    try {
      const stat = await fs.stat(p);
      return { size: stat.size };
    } catch {
      return null;
    }
  }

  async delete(bucket: BucketRef, key: string): Promise<void> {
    const p = this.getObjectPath(bucket._id, key);
    try {
      await fs.unlink(p);
    } catch {}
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
