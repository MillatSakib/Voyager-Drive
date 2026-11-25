import { collections, NodeDoc, ChunkDoc } from "../db";
import { unwrapDek } from "../crypto/dek";
import { decryptChunk } from "../crypto/chunkcrypt";
import { getChunkStore } from "../storage";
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

    // Try healthy primary / replica copies first
    let storedBuffer: Buffer | null = null;
    let successfulCopy: any = null;
    let lastErr: any = null;

    for (const copy of chunkDoc.copies) {
      if (effectiveSignal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (copy.state === "corrupt" || copy.state === "missing") continue;
      const bucket = await bucketsCol.findOne({ _id: copy.bucketId });
      if (!bucket || bucket.status === "offline") continue;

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

    // Resilient Fallback: If no "ok" copy was found, attempt any available copy
    if (!storedBuffer) {
      for (const copy of chunkDoc.copies) {
        if (effectiveSignal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const bucket = await bucketsCol.findOne({ _id: copy.bucketId });
        if (!bucket || bucket.status === "offline") continue;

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
      throw lastErr || new NotFoundError(`Unable to retrieve chunk ${chunkIndex} from available copies`);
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

  let currentChunkIdx = startChunkIdx;
  let streamCancelled = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (streamCancelled || effectiveSignal.aborted || currentChunkIdx > endChunkIdx) {
        signal?.removeEventListener("abort", forwardAbort);
        try {
          controller.close();
        } catch {}
        return;
      }

      try {
        const plainChunk = await getDecryptedChunk(currentChunkIdx);
        if (streamCancelled || effectiveSignal.aborted) {
          return;
        }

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
          signal?.removeEventListener("abort", forwardAbort);
          controller.close();
        }
      } catch (err) {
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
      signal?.removeEventListener("abort", forwardAbort);
      streamAbort.abort();
    },
  });
}
