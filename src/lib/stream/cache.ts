import { env } from "../env";

interface CacheEntry {
  buffer: Buffer;
  size: number;
  lastAccessed: number;
}

class ChunkLruCache {
  private cache = new Map<string, CacheEntry>();
  private currentSizeBytes = 0;
  private readonly maxSizeBytes: number;

  constructor(maxMb: number = env.STREAM_CACHE_MB) {
    this.maxSizeBytes = maxMb * 1024 * 1024;
  }

  get(key: string): Buffer | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    entry.lastAccessed = Date.now();
    return entry.buffer;
  }

  set(key: string, buffer: Buffer): void {
    const existing = this.cache.get(key);
    if (existing) {
      this.currentSizeBytes = Math.max(0, this.currentSizeBytes - existing.size);
      this.cache.delete(key);
    }

    const size = buffer.length;
    if (size > this.maxSizeBytes) return; // Chunk larger than entire cache

    // Evict until space is available
    while (this.currentSizeBytes + size > this.maxSizeBytes && this.cache.size > 0) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;

      for (const [k, v] of this.cache.entries()) {
        if (v.lastAccessed < oldestTime) {
          oldestTime = v.lastAccessed;
          oldestKey = k;
        }
      }

      if (oldestKey) {
        const removed = this.cache.get(oldestKey);
        if (removed) {
          this.currentSizeBytes -= removed.size;
        }
        this.cache.delete(oldestKey);
      }
    }

    this.cache.set(key, {
      buffer,
      size,
      lastAccessed: Date.now(),
    });
    this.currentSizeBytes += size;
  }

  deleteByFileId(fileId: string): void {
    const prefix = `${fileId}:`;
    for (const [key, entry] of this.cache.entries()) {
      if (key.startsWith(prefix)) {
        this.currentSizeBytes = Math.max(0, this.currentSizeBytes - entry.size);
        this.cache.delete(key);
      }
    }
  }

  clear(): void {
    this.cache.clear();
    this.currentSizeBytes = 0;
  }
}

export const chunkCache = new ChunkLruCache();
