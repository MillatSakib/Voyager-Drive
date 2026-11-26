import { ObjectId } from "mongodb";
import { BucketDoc, ChunkDoc, collections } from "../db";
import { getChunkStore } from "./index";
import { BucketRef } from "./ChunkStore";
import { freeCommittedChunkStorage, freeCommittedChunkStorageBatch } from "./allocator";

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        await worker(items[idx]);
      }
    })
  );
}

export function toBucketRef(bucket: BucketDoc): BucketRef {
  return {
    _id: bucket._id.toString(),
    cloudAccountId: bucket.cloudAccountId,
    bucketName: bucket.bucketName,
    endpoint: bucket.endpoint,
    credsEnc: bucket.credsEnc,
  };
}

export function isMissingObjectError(err: unknown): boolean {
  const e = err as {
    name?: string;
    code?: string;
    message?: string;
    $metadata?: { httpStatusCode?: number };
  } | null;
  return (
    e?.name === "NoSuchKey" ||
    e?.name === "NotFound" ||
    e?.$metadata?.httpStatusCode === 404 ||
    e?.code === "ENOENT" ||
    Boolean(e?.message?.includes("Object not found in memory store"))
  );
}

/**
 * Deletes only the physical object from cloud/local storage without altering bucket counters.
 */
async function deletePhysicalObjectOnly(
  bucketId: ObjectId,
  objectKey: string
): Promise<{ deleted: boolean; bucketExists: boolean }> {
  const bucketsCol = await collections.buckets();
  const bucket = await bucketsCol.findOne({ _id: bucketId });
  if (!bucket) {
    return { deleted: true, bucketExists: false };
  }

  const store = getChunkStore();
  try {
    await store.delete(toBucketRef(bucket), objectKey);
    return { deleted: true, bucketExists: true };
  } catch (err) {
    if (isMissingObjectError(err)) {
      return { deleted: true, bucketExists: true };
    }
    return { deleted: false, bucketExists: true };
  }
}

/**
 * Deletes a single physical copy from cloud storage and frees its committed bucket accounting.
 * Returns true if the copy was deleted (or already absent / bucket removed), false on transient failure.
 */
export async function deleteStoredChunkCopy(
  bucketId: ObjectId,
  objectKey: string,
  cipherSize: number,
  slot?: number
): Promise<boolean> {
  const { deleted, bucketExists } = await deletePhysicalObjectOnly(bucketId, objectKey);
  if (!deleted) {
    return false;
  }
  if (bucketExists) {
    await freeCommittedChunkStorage(bucketId, cipherSize, slot).catch(() => {});
  }
  return true;
}

/**
 * Queues a stray physical object whose DB chunk reference had to be replaced/removed
 * after a transient delete failure so background sweeps delete it later without leaks.
 */
export async function recordOrphanCopy(params: {
  bucketId: ObjectId;
  objectKey: string;
  cipherSize: number;
  slot?: number;
}): Promise<void> {
  const orphanCol = await collections.orphanObjects();
  await orphanCol
    .insertOne({
      _id: new ObjectId(),
      bucketId: params.bucketId,
      objectKey: params.objectKey,
      cipherSize: params.cipherSize,
      slot: params.slot,
      createdAt: new Date(),
    })
    .catch(() => {});
}

export async function deleteStoredCopyOrQueueOrphan(params: {
  bucketId: ObjectId;
  objectKey: string;
  cipherSize: number;
  slot?: number;
}): Promise<boolean> {
  const deleted = await deleteStoredChunkCopy(
    params.bucketId,
    params.objectKey,
    params.cipherSize,
    params.slot
  ).catch(() => false);
  if (!deleted) {
    await recordOrphanCopy(params);
  }
  return deleted;
}

export async function sweepOrphanObjects(limit: number = 50): Promise<{ cleaned: number; failed: number }> {
  const orphanCol = await collections.orphanObjects();
  const docs = await orphanCol.find({}).sort({ createdAt: 1 }).limit(limit).toArray();
  let cleaned = 0;
  let failed = 0;

  for (const doc of docs) {
    const ok = await deleteStoredChunkCopy(
      doc.bucketId,
      doc.objectKey,
      doc.cipherSize,
      doc.slot
    ).catch(() => false);
    if (ok) {
      await orphanCol.deleteOne({ _id: doc._id }).catch(() => {});
      cleaned++;
    } else {
      failed++;
    }
  }

  return { cleaned, failed };
}

/**
 * Lists physical objects inside active/readonly buckets via store.list() and deletes any
 * aged object (> graceMinutes) that has no referencing ChunkDoc in MongoDB (e.g. crash mid-PUT).
 */
export async function reconcilePhysicalStorage(options: {
  ownerId?: ObjectId;
  bucketId?: ObjectId;
  graceMinutes?: number;
  limitPerBucket?: number;
} = {}): Promise<{ scanned: number; deleted: number }> {
  const store = getChunkStore();
  if (!store.list) {
    return { scanned: 0, deleted: 0 };
  }

  const bucketsCol = await collections.buckets();
  const chunksCol = await collections.chunks();
  const bucketQuery: Record<string, unknown> = { status: { $in: ["active", "readonly"] } };
  if (options.bucketId) bucketQuery._id = options.bucketId;
  if (options.ownerId) bucketQuery.ownerId = options.ownerId;

  const graceMs = Math.max(120, options.graceMinutes ?? 120) * 60_000;
  const cutoff = Date.now() - graceMs;
  const maxDelete = options.limitPerBucket ?? 100;

  const buckets = await bucketsCol.find(bucketQuery).toArray();
  let scanned = 0;
  let deleted = 0;

  for (const bucket of buckets) {
    let listed;
    try {
      listed = await store.list(toBucketRef(bucket));
    } catch {
      continue;
    }

    const chunkDocs = await chunksCol
      .find({ "copies.bucketId": bucket._id })
      .project<Pick<ChunkDoc, "copies">>({ copies: 1 })
      .toArray();
    const knownKeys = new Set<string>();
    for (const c of chunkDocs) {
      for (const copy of c.copies) {
        if (copy.bucketId.equals(bucket._id)) {
          knownKeys.add(copy.objectKey);
        }
      }
    }

    const keysToDelete: string[] = [];
    for (const obj of listed) {
      scanned++;
      if (keysToDelete.length >= maxDelete) break;
      if (obj.key.startsWith("_probe_")) continue;
      if (knownKeys.has(obj.key)) continue;
      if (obj.lastModified.getTime() > cutoff) continue;
      keysToDelete.push(obj.key);
    }

    if (keysToDelete.length > 0) {
      const bucketRef = toBucketRef(bucket);
      if (typeof store.deleteMany === "function") {
        try {
          const res = await store.deleteMany(bucketRef, keysToDelete);
          deleted += res.deleted.length;
        } catch {}
      } else {
        await runWithConcurrency(keysToDelete, 16, async (key) => {
          try {
            await store.delete(bucketRef, key);
            deleted++;
          } catch {}
        });
      }
    }
  }

  return { scanned, deleted };
}

/**
 * Deletes physical objects and MongoDB chunk docs across many chunks in bulk/parallel
 * using R2 batch delete (DeleteObjects) and aggregated bucket capacity accounting.
 * Safe against concurrent sweepers/uploads via exact objectKey matching in findOneAndDelete.
 */
export async function deleteChunksBatch(
  chunks: ChunkDoc[]
): Promise<{ failedFileIds: Set<string>; failedChunkCount: number; freedBytes: number }> {
  const failedFileIds = new Set<string>();
  if (chunks.length === 0) {
    return { failedFileIds, failedChunkCount: 0, freedBytes: 0 };
  }

  const bucketsCol = await collections.buckets();
  const chunksCol = await collections.chunks();
  const store = getChunkStore();

  // 1. Prefetch all referenced buckets in one DB query
  const uniqueBucketIdsMap = new Map<string, ObjectId>();
  for (const chunk of chunks) {
    for (const copy of chunk.copies) {
      const bStr = copy.bucketId.toString();
      if (!uniqueBucketIdsMap.has(bStr)) {
        uniqueBucketIdsMap.set(bStr, copy.bucketId);
      }
    }
  }

  const bucketMap = new Map<string, BucketDoc>();
  if (uniqueBucketIdsMap.size > 0) {
    const bucketDocs = await bucketsCol
      .find({ _id: { $in: Array.from(uniqueBucketIdsMap.values()) } })
      .toArray();
    for (const b of bucketDocs) {
      bucketMap.set(b._id.toString(), b);
    }
  }

  // 2. Group physical object keys by bucketId and execute batch deletes per bucket in parallel
  const keysByBucket = new Map<string, Set<string>>();
  for (const chunk of chunks) {
    for (const copy of chunk.copies) {
      const bStr = copy.bucketId.toString();
      if (!bucketMap.has(bStr)) continue;
      let set = keysByBucket.get(bStr);
      if (!set) {
        set = new Set<string>();
        keysByBucket.set(bStr, set);
      }
      set.add(copy.objectKey);
    }
  }

  const deletedKeysByBucket = new Map<string, Set<string>>();
  await runWithConcurrency(Array.from(keysByBucket.entries()), 4, async ([bStr, keySet]) => {
    const bucket = bucketMap.get(bStr);
    if (!bucket) return;
    const bucketRef = toBucketRef(bucket);
    const keys = Array.from(keySet);
    const clearedSet = new Set<string>();

    if (typeof store.deleteMany === "function") {
      try {
        const res = await store.deleteMany(bucketRef, keys);
        for (const k of res.deleted) {
          clearedSet.add(k);
        }
      } catch {
        // Leave clearedSet empty on batch transport exception so fallback handles safely
      }
    } else {
      await runWithConcurrency(keys, 20, async (key) => {
        try {
          await store.delete(bucketRef, key);
          clearedSet.add(key);
        } catch (err) {
          if (isMissingObjectError(err)) {
            clearedSet.add(key);
          }
        }
      });
    }

    deletedKeysByBucket.set(bStr, clearedSet);
  });

  // 3. Partition chunks into fully physically cleared vs partial/failed
  const fullyClearedChunks: ChunkDoc[] = [];
  const partialOrFailedChunks: ChunkDoc[] = [];

  for (const chunk of chunks) {
    const allCopiesCleared = chunk.copies.every((copy) => {
      const bStr = copy.bucketId.toString();
      if (!bucketMap.has(bStr)) return true; // Bucket removed from DB
      return Boolean(deletedKeysByBucket.get(bStr)?.has(copy.objectKey));
    });
    if (allCopiesCleared) {
      fullyClearedChunks.push(chunk);
    } else {
      partialOrFailedChunks.push(chunk);
    }
  }

  // 4. Atomically claim and remove fully cleared ChunkDocs with exact objectKey matching
  let freedBytes = 0;
  let failedChunkCount = 0;
  const freedPerBucket = new Map<string, { bytes: number; slots: number[] }>();
  const racedChunks: ChunkDoc[] = [];

  await runWithConcurrency(fullyClearedChunks, 24, async (chunk) => {
    const expectedKeys = chunk.copies.map((c) => c.objectKey);
    const distinctKeys = Array.from(new Set(expectedKeys));
    const filter =
      expectedKeys.length > 0 && distinctKeys.length === expectedKeys.length
        ? {
            _id: chunk._id,
            copies: { $size: expectedKeys.length },
            "copies.objectKey": { $all: distinctKeys },
          }
        : expectedKeys.length === 0
        ? { _id: chunk._id, copies: { $size: 0 } }
        : null;

    const deletedDoc = filter ? await chunksCol.findOneAndDelete(filter) : null;
    if (deletedDoc) {
      freedBytes += deletedDoc.cipherSize;
      for (const c of deletedDoc.copies) {
        const bStr = c.bucketId.toString();
        if (!bucketMap.has(bStr)) continue;
        let agg = freedPerBucket.get(bStr);
        if (!agg) {
          agg = { bytes: 0, slots: [] };
          freedPerBucket.set(bStr, agg);
        }
        agg.bytes += deletedDoc.cipherSize;
        agg.slots.push(c.slot);
      }
      return;
    }

    // Either already deleted by another cleaner, or copies array changed mid-flight
    const remaining = await chunksCol.findOne({ _id: chunk._id });
    if (remaining) {
      racedChunks.push(remaining);
    }
  });

  // 5. Flush freed bucket bytes and slots in one update per bucket
  // Wait until after partial copies are pulled too so all credits flush together cleanly.

  // 6. For partial/failed chunks (at least one copy failed physical delete in step 2):
  // Pull only the copies that DID clear physically in step 2 (without re-calling store.delete
  // on already-failed copies) so remaining copies stay queued for the next cleanup sweep.
  await runWithConcurrency(partialOrFailedChunks, 12, async (chunk) => {
    let anyCopyStillPresent = false;
    for (const copy of chunk.copies) {
      const bStr = copy.bucketId.toString();
      const bucketExists = bucketMap.has(bStr);
      const cleared = !bucketExists || Boolean(deletedKeysByBucket.get(bStr)?.has(copy.objectKey));
      if (!cleared) {
        anyCopyStillPresent = true;
        continue;
      }

      const prev = await chunksCol.findOneAndUpdate(
        { _id: chunk._id, "copies.objectKey": copy.objectKey },
        { $pull: { copies: { objectKey: copy.objectKey } } },
        { returnDocument: "before" }
      );
      if (prev) {
        freedBytes += chunk.cipherSize;
        if (bucketExists) {
          let agg = freedPerBucket.get(bStr);
          if (!agg) {
            agg = { bytes: 0, slots: [] };
            freedPerBucket.set(bStr, agg);
          }
          agg.bytes += chunk.cipherSize;
          agg.slots.push(copy.slot);
        }
      }
    }

    if (!anyCopyStillPresent) {
      await chunksCol.findOneAndDelete({ _id: chunk._id, copies: { $size: 0 } });
      const stillThere = await chunksCol.findOne({ _id: chunk._id }, { projection: { _id: 1 } });
      if (!stillThere) {
        return;
      }
    }

    failedChunkCount++;
    failedFileIds.add(chunk.fileId.toString());
  });

  await Promise.all(
    Array.from(freedPerBucket.entries()).map(([bStr, agg]) => {
      const bucket = bucketMap.get(bStr);
      if (!bucket) return Promise.resolve();
      return freeCommittedChunkStorageBatch(bucket._id, agg.bytes, agg.slots).catch(() => {});
    })
  );

  // 7. Handle any rare raced chunks whose copies array changed mid-flight
  await runWithConcurrency(racedChunks, 12, async (chunk) => {
    const res = await deleteChunkCopiesAndDoc(chunk);
    freedBytes += res.freedBytes;
    if (!res.deleted) {
      failedChunkCount++;
      failedFileIds.add(chunk.fileId.toString());
    }
  });

  return { failedFileIds, failedChunkCount, freedBytes };
}

/**
 * Deletes every physical copy of a ChunkDoc and removes the ChunkDoc atomically when empty.
 * Uses per-copy atomic $pull so overlapping sweeps never double-free bucket usedBytes or freeSlots.
 */
export async function deleteChunkCopiesAndDoc(
  chunk: ChunkDoc
): Promise<{ deleted: boolean; freedBytes: number }> {
  const chunksCol = await collections.chunks();
  let freedBytes = 0;
  let allDeleted = true;

  for (const copy of chunk.copies) {
    const { deleted, bucketExists } = await deletePhysicalObjectOnly(copy.bucketId, copy.objectKey);
    if (!deleted) {
      allDeleted = false;
      continue;
    }

    // Atomically pull this exact copy so only ONE concurrent cleaner ever frees its accounting
    const prev = await chunksCol.findOneAndUpdate(
      { _id: chunk._id, "copies.objectKey": copy.objectKey },
      { $pull: { copies: { objectKey: copy.objectKey } } },
      { returnDocument: "before" }
    );
    if (prev) {
      if (bucketExists) {
        await freeCommittedChunkStorage(copy.bucketId, chunk.cipherSize, copy.slot).catch(() => {});
      }
      freedBytes += chunk.cipherSize;
    }
  }

  const deletedDoc = await chunksCol.findOneAndDelete({
    _id: chunk._id,
    copies: { $size: 0 },
  });

  if (deletedDoc || allDeleted) {
    const remaining = await chunksCol.findOne({ _id: chunk._id }, { projection: { _id: 1 } });
    if (!remaining) {
      return { deleted: true, freedBytes };
    }
  }

  return { deleted: false, freedBytes };
}
