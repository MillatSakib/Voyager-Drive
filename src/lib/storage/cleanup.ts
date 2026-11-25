import { ObjectId } from "mongodb";
import { BucketDoc, ChunkDoc, collections } from "../db";
import { getChunkStore } from "./index";
import { BucketRef } from "./ChunkStore";
import { freeCommittedChunkStorage } from "./allocator";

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

    let bucketDeletes = 0;
    for (const obj of listed) {
      scanned++;
      if (bucketDeletes >= maxDelete) break;
      if (obj.key.startsWith("_probe_")) continue;
      if (knownKeys.has(obj.key)) continue;
      if (obj.lastModified.getTime() > cutoff) continue;

      try {
        await store.delete(toBucketRef(bucket), obj.key);
        deleted++;
        bucketDeletes++;
      } catch {}
    }
  }

  return { scanned, deleted };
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
