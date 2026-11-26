import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { ChunkStore, BucketRef, StoredObjectSummary, BatchDeleteResult } from "./ChunkStore";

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
    } catch (err: unknown) {
      if ((err as { code?: string } | null)?.code === "ENOENT") {
        return;
      }
      throw err;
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
    const dir = path.join(this.baseDir, bucket._id);
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const items: StoredObjectSummary[] = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
        if (!stat) continue;
        const restoredKey = entry.name.startsWith("v1_") ? `v1/${entry.name.slice(3)}` : entry.name;
        items.push({
          key: restoredKey,
          size: stat.size,
          lastModified: stat.mtime,
        });
      }
      return items;
    } catch (err: unknown) {
      if ((err as { code?: string } | null)?.code === "ENOENT") {
        return [];
      }
      throw err;
    }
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
