import { collections, NodeDoc, ChunkDoc, BucketDoc } from "../db";
import { ObjectId } from "mongodb";
import { unwrapDek } from "../crypto/dek";
import { decryptChunk } from "../crypto/chunkcrypt";
import { getChunkStore } from "../storage";
import { isMissingObjectError } from "../storage/cleanup";
import { chunkCache } from "./cache";
import { NotFoundError } from "../http";

export interface StreamChunkEngineOptions {
  node: NodeDoc;
  start: number;
  end: number; // inclusive
  signal?: AbortSignal;
}

export async function createContentStream(options: StreamChunkEngineOptions): Promise<ReadableStream<Uint8Array>> {
  const { node, start, end, signal } = options;

  if (!node.crypto) {
    throw new Error("Node is not encrypted or missing crypto metadata");
  }

  const chunkSize = node.crypto.chunkSize;
  const startChunkIdx = Math.floor(start / chunkSize);
  const endChunkIdx = Math.floor(end / chunkSize);

  const chunksCol = await collections.chunks();
  const chunkDocs = await chunksCol
    .find({
      fileId: node._id,
      kind: "data",
      index: { $gte: startChunkIdx, $lte: endChunkIdx },
    })
    .sort({ index: 1 })
    .toArray();

  const chunkMap = new Map<number, ChunkDoc>();
  for (const c of chunkDocs) {
    chunkMap.set(c.index, c);
  }

  // Unwrap DEK once
  const dek = unwrapDek(
    {
      iv: node.crypto.wrappedDek.iv,
      ct: node.crypto.wrappedDek.ct,
      tag: node.crypto.wrappedDek.tag,
      kekVersion: node.crypto.kekVersion,
    },
    node._id.toString()
  );

  const store = getChunkStore();
  const bucketsCol = await collections.buckets();
  const bucketCache = new Map<string, BucketDoc | null>();

  const getBucketCached = async (bucketId: ObjectId): Promise<BucketDoc | null> => {
    const key = bucketId.toString();
    if (bucketCache.has(key)) {
      return bucketCache.get(key) || null;
    }
    const doc = await bucketsCol.findOne({ _id: bucketId });
    bucketCache.set(key, doc);
    return doc;
  };

  const streamAbort = new AbortController();
  const forwardAbort = () => streamAbort.abort();
  if (signal?.aborted) {
    streamAbort.abort();
  } else {
    signal?.addEventListener("abort", forwardAbort, { once: true });
  }
  const effectiveSignal = streamAbort.signal;

  // Helper to fetch and decrypt a single chunk
  const getDecryptedChunk = async (chunkIndex: number): Promise<Buffer> => {
    if (effectiveSignal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const cacheKey = `${node._id.toString()}:${chunkIndex}`;
    const cached = chunkCache.get(cacheKey);
    if (cached) return cached;

    const chunkDoc = chunkMap.get(chunkIndex);
    if (!chunkDoc) {
      throw new NotFoundError(`Missing chunk index ${chunkIndex}`);
    }

    // Pass 1: Try healthy copies on non-offline buckets
    let storedBuffer: Buffer | null = null;
    let successfulCopy: any = null;
    let lastErr: any = null;
    const attemptedKeys = new Set<string>();

    for (const copy of chunkDoc.copies) {
      if (effectiveSignal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (copy.state === "corrupt" || copy.state === "missing") continue;
      const bucket = await getBucketCached(copy.bucketId);
      if (!bucket || bucket.status === "offline") continue;

      attemptedKeys.add(`${bucket._id.toString()}:${copy.objectKey}`);
      try {
        storedBuffer = await store.get(
          {
            _id: bucket._id.toString(),
            cloudAccountId: bucket.cloudAccountId,
            bucketName: bucket.bucketName,
            endpoint: bucket.endpoint,
            credsEnc: bucket.credsEnc,
          },
          copy.objectKey,
          effectiveSignal
        );
        successfulCopy = copy;
        break;
      } catch (err) {
        if (effectiveSignal.aborted) throw err;
        lastErr = err;
      }
    }

    // Pass 2 (Resilient Fallback): Try any unattempted copy (including offline/flagged buckets)
    // because GCM authentication in decryptChunk still guarantees bit-exact integrity.
    if (!storedBuffer) {
      for (const copy of chunkDoc.copies) {
        if (effectiveSignal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const bucket = await getBucketCached(copy.bucketId);
        if (!bucket) continue;

        const attemptKey = `${bucket._id.toString()}:${copy.objectKey}`;
        if (attemptedKeys.has(attemptKey)) continue;
        attemptedKeys.add(attemptKey);

        try {
          storedBuffer = await store.get(
            {
              _id: bucket._id.toString(),
              cloudAccountId: bucket.cloudAccountId,
              bucketName: bucket.bucketName,
              endpoint: bucket.endpoint,
              credsEnc: bucket.credsEnc,
            },
            copy.objectKey,
            effectiveSignal
          );
          if (storedBuffer) {
            successfulCopy = copy;
            break;
          }
        } catch (err) {
          if (effectiveSignal.aborted) throw err;
          lastErr = err;
        }
      }
    }

    if (!storedBuffer) {
      if (!lastErr || isMissingObjectError(lastErr)) {
        throw new NotFoundError(`Unable to retrieve chunk ${chunkIndex} from available copies`);
      }
      throw lastErr;
    }

    // Decrypt and authenticate GCM tag
    const plainChunk = decryptChunk(
      dek,
      node._id.toString(),
      chunkIndex,
      node.chunkCount,
      storedBuffer
    );

    // If a previously flagged copy successfully decrypts, heal its state in DB
    if (successfulCopy && successfulCopy.state !== "ok") {
      successfulCopy.state = "ok";
      successfulCopy.verifiedAt = new Date();
      chunksCol.updateOne({ _id: chunkDoc._id }, { $set: { copies: chunkDoc.copies } }).catch(() => {});
    }

    chunkCache.set(cacheKey, plainChunk);
    return plainChunk;
  };

  // Eagerly prefetch & verify the first chunk BEFORE returning ReadableStream so missing chunks/buckets
  // return proper HTTP 404/500 error responses instead of HTTP 200 + "failed to pipe response".
  let prefetchedFirstChunk: Buffer | null = null;
  if (startChunkIdx <= endChunkIdx) {
    try {
      prefetchedFirstChunk = await getDecryptedChunk(startChunkIdx);
    } catch (err) {
      signal?.removeEventListener("abort", forwardAbort);
      throw err;
    }
  }

  let currentChunkIdx = startChunkIdx;
  let streamCancelled = false;
  let prefetchState: { index: number; promise: Promise<Buffer> } | null = null;

  const scheduleNextPrefetch = (nextIdx: number) => {
    if (
      streamCancelled ||
      effectiveSignal.aborted ||
      nextIdx > endChunkIdx ||
      prefetchState?.index === nextIdx
    ) {
      return;
    }
    const promise = getDecryptedChunk(nextIdx);
    // Attach no-op handler so an early cancel/abort never emits an UnhandledPromiseRejection
    promise.catch(() => {});
    prefetchState = { index: nextIdx, promise };
  };

  if (startChunkIdx + 1 <= endChunkIdx) {
    scheduleNextPrefetch(startChunkIdx + 1);
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (streamCancelled || effectiveSignal.aborted || currentChunkIdx > endChunkIdx) {
        prefetchedFirstChunk = null;
        prefetchState = null;
        signal?.removeEventListener("abort", forwardAbort);
        try {
          controller.close();
        } catch {}
        return;
      }

      try {
        let plainChunk: Buffer;
        if (currentChunkIdx === startChunkIdx && prefetchedFirstChunk) {
          plainChunk = prefetchedFirstChunk;
          prefetchedFirstChunk = null;
        } else if (prefetchState && prefetchState.index === currentChunkIdx) {
          const p = prefetchState.promise;
          prefetchState = null;
          plainChunk = await p;
        } else {
          plainChunk = await getDecryptedChunk(currentChunkIdx);
        }
        if (streamCancelled || effectiveSignal.aborted) {
          return;
        }

        // Start 1-chunk read-ahead for smooth pipelined streaming across R2 & network hops
        scheduleNextPrefetch(currentChunkIdx + 1);

        // Byte offsets within this chunk
        const chunkStartByte = currentChunkIdx * chunkSize;
        const sliceStart = Math.max(0, start - chunkStartByte);
        const sliceEnd = Math.min(plainChunk.length, end - chunkStartByte + 1);

        if (sliceStart < sliceEnd) {
          const slice = plainChunk.subarray(sliceStart, sliceEnd);
          controller.enqueue(new Uint8Array(slice));
        }

        currentChunkIdx++;
        if (currentChunkIdx > endChunkIdx) {
          prefetchState = null;
          signal?.removeEventListener("abort", forwardAbort);
          controller.close();
        }
      } catch (err) {
        prefetchState = null;
        signal?.removeEventListener("abort", forwardAbort);
        if (!streamCancelled && !effectiveSignal.aborted) {
          try {
            controller.error(err);
          } catch {}
        }
      }
    },
    cancel() {
      streamCancelled = true;
      prefetchedFirstChunk = null;
      prefetchState = null;
      signal?.removeEventListener("abort", forwardAbort);
      streamAbort.abort();
    },
  });
}
