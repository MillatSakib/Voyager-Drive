import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { validateSession } from "@/lib/auth/session";
import {
  getNodeById,
  isNodeDownloadRestrictedEffective,
  authorizeNodeViewOrShareAccess,
} from "@/lib/nodes/repo";
import { collections, ChunkCopy, BucketDoc } from "@/lib/db";
import { unwrapDek } from "@/lib/crypto/dek";
import { decryptChunk, encryptChunk } from "@/lib/crypto/chunkcrypt";
import { getChunkStore } from "@/lib/storage";
import { reserveChunkStorage, commitChunkStorage, releaseChunkStorage } from "@/lib/storage/allocator";
import { deleteChunkCopiesAndDoc, deleteStoredCopyOrQueueOrphan, isMissingObjectError, toBucketRef } from "@/lib/storage/cleanup";
import { chunkCache } from "@/lib/stream/cache";
import { errorResponse, UnauthorizedError, NotFoundError, ForbiddenError } from "@/lib/http";
import crypto from "crypto";
import { ObjectId } from "mongodb";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req, { touchMinIntervalMs: 30_000 });
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      throw new NotFoundError("File not found");
    }
    const node = await getNodeById(id);
    if (!node || node.type !== "file" || node.status !== "ready") {
      throw new NotFoundError("File not found");
    }

    const { isAuthorizedViaShare, shareAllowDownload } = await authorizeNodeViewOrShareAccess(
      auth.user,
      node,
      "view"
    );

    const isRestricted = isAuthorizedViaShare
      ? !shareAllowDownload
      : await isNodeDownloadRestrictedEffective(node);
    if (isRestricted) {
      const mode = req.headers.get("sec-fetch-mode");
      const dest = req.headers.get("sec-fetch-dest");
      const site = req.headers.get("sec-fetch-site");
      if (mode === "navigate" || dest === "document") {
        throw new ForbiddenError("Direct navigation is blocked for restricted items");
      }
      if (site && site !== "same-origin") {
        throw new ForbiddenError("Cross-origin access is blocked for restricted items");
      }
      if (dest && dest !== "image") {
        throw new ForbiddenError("Direct fetch is blocked for restricted thumbnails");
      }
    }

    // Fast zero-R2-op path: serve pre-generated DB base64 thumbnail when stored
    if (typeof node.thumbnail === "string") {
      const m = /^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(node.thumbnail);
      if (m) {
        const inlineBuf = Buffer.from(m[2], "base64");
        return new NextResponse(new Uint8Array(inlineBuf), {
          status: 200,
          headers: {
            "Content-Type": m[1],
            "Cache-Control": isRestricted
              ? "private, no-store, no-cache, must-revalidate, max-age=0"
              : "private, max-age=86400",
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
    }

    const isImage =
      node.category === "image" ||
      node.mime?.startsWith("image/") ||
      /\.(png|jpe?g|gif|webp|svg|bmp|ico|cur|tiff?|avif|apng)$/i.test(node.name);

    if (!isImage || !node.crypto) {
      throw new NotFoundError("Thumbnail not available for non-image file");
    }

    const thumbCacheHeaders = {
      "Content-Type": "image/webp",
      "Cache-Control": isRestricted
        ? "private, no-store, no-cache, must-revalidate, max-age=0"
        : "private, max-age=86400",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    };

    const thumbCacheKey = `${node._id.toString()}:thumb`;
    const cachedThumb = chunkCache.get(thumbCacheKey);
    if (cachedThumb) {
      return new NextResponse(new Uint8Array(cachedThumb), {
        status: 200,
        headers: thumbCacheHeaders,
      });
    }

    const chunksCol = await collections.chunks();
    const store = getChunkStore();
    const bucketsCol = await collections.buckets();
    const bucketCache = new Map<string, BucketDoc | null>();
    const getBucketCached = async (bucketId: ObjectId): Promise<BucketDoc | null> => {
      const key = bucketId.toString();
      if (bucketCache.has(key)) return bucketCache.get(key) || null;
      const b = await bucketsCol.findOne({ _id: bucketId });
      bucketCache.set(key, b);
      return b;
    };

    // Check if thumbnail chunk already exists across any readable copy
    const existingThumbChunk = await chunksCol.findOne({ fileId: node._id, kind: "thumb" });
    const dek = unwrapDek(
      {
        iv: node.crypto.wrappedDek.iv,
        ct: node.crypto.wrappedDek.ct,
        tag: node.crypto.wrappedDek.tag,
        kekVersion: node.crypto.kekVersion,
      },
      node._id.toString()
    );

    if (existingThumbChunk && existingThumbChunk.copies.length > 0) {
      let staleMissing = true;
      for (const copy of existingThumbChunk.copies) {
        const bucket = await getBucketCached(copy.bucketId);
        if (!bucket) continue;
        try {
          const storedCipher = await store.get(toBucketRef(bucket), copy.objectKey);
          const plainThumb = decryptChunk(dek, node._id.toString(), 0, 1, storedCipher);
          chunkCache.set(thumbCacheKey, plainThumb);
          return new NextResponse(new Uint8Array(plainThumb), {
            status: 200,
            headers: thumbCacheHeaders,
          });
        } catch (thumbReadErr) {
          if (!isMissingObjectError(thumbReadErr)) {
            staleMissing = false;
          }
        }
      }
      if (staleMissing) {
        await deleteChunkCopiesAndDoc(existingThumbChunk).catch(() => {});
      }
    }

    // Generate thumbnail on-demand: read chunk 0 (prefer non-offline, fallback to any readable bucket)
    const dataChunk0 = await chunksCol.findOne({ fileId: node._id, kind: "data", index: 0 });
    if (!dataChunk0 || dataChunk0.copies.length === 0) {
      throw new NotFoundError("Original image chunk not found");
    }

    let cipher0: Buffer | null = null;
    let lastErr: unknown = null;
    const attemptedThumbSources = new Set<string>();

    for (const c of dataChunk0.copies) {
      if (c.state === "corrupt" || c.state === "missing") continue;
      const b = await getBucketCached(c.bucketId);
      if (!b || b.status === "offline") continue;
      attemptedThumbSources.add(`${b._id.toString()}:${c.objectKey}`);
      try {
        cipher0 = await store.get(toBucketRef(b), c.objectKey);
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!cipher0) {
      for (const c of dataChunk0.copies) {
        const b = await getBucketCached(c.bucketId);
        if (!b) continue;
        const attemptKey = `${b._id.toString()}:${c.objectKey}`;
        if (attemptedThumbSources.has(attemptKey)) continue;
        attemptedThumbSources.add(attemptKey);
        try {
          cipher0 = await store.get(toBucketRef(b), c.objectKey);
          break;
        } catch (err) {
          lastErr = err;
        }
      }
    }

    if (!cipher0) {
      if (lastErr) throw lastErr;
      throw new NotFoundError("Bucket not found");
    }

    const plain0 = decryptChunk(dek, node._id.toString(), 0, node.chunkCount, cipher0);

    // Resize with sharp to max 320x320 WebP
    let thumbBuffer: Buffer;
    try {
      thumbBuffer = await sharp(plain0)
        .resize(320, 320, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
    } catch {
      throw new NotFoundError("Thumbnail generation not supported for this image format");
    }

    // Encrypt and store thumbnail
    const { storedBuffer, nonce, sha256Hex } = encryptChunk(
      dek,
      node._id.toString(),
      0,
      1,
      thumbBuffer
    );

    const resv = await reserveChunkStorage(storedBuffer.length, {
      ownerId: node.ownerId,
      fileId: node._id.toString(),
      chunkIndex: 0,
      totalChunks: 1,
      role: "primary",
    });

    const thumbKey = `v1/thumb_${crypto.randomBytes(16).toString("hex")}`;
    try {
      await store.put(toBucketRef(resv.bucket), thumbKey, storedBuffer);
    } catch (putErr) {
      await releaseChunkStorage(resv.bucket._id, storedBuffer.length, resv.slot).catch(() => {});
      throw putErr;
    }

    // Re-verify node is still active before persisting DB thumb doc
    const nodesCol = await collections.nodes();
    const stillReadyNode = await nodesCol.findOne(
      { _id: node._id, status: "ready" },
      { projection: { _id: 1 } }
    );
    if (!stillReadyNode) {
      await store.delete(toBucketRef(resv.bucket), thumbKey).catch(() => {});
      await releaseChunkStorage(resv.bucket._id, storedBuffer.length, resv.slot).catch(() => {});
      throw new NotFoundError("File not found");
    }

    await commitChunkStorage(resv.bucket._id, storedBuffer.length);

    const thumbCopy: ChunkCopy = {
      bucketId: resv.bucket._id,
      objectKey: thumbKey,
      slot: resv.slot,
      role: "primary",
      sha256: sha256Hex,
      state: "ok",
      verifiedAt: new Date(),
    };

    // Insert only if no concurrent request beat us; otherwise delete/queue the duplicate object
    let existingWinner: unknown = null;
    try {
      existingWinner = await chunksCol.findOneAndUpdate(
        { fileId: node._id, kind: "thumb" },
        {
          $setOnInsert: {
            _id: new ObjectId(),
            fileId: node._id,
            kind: "thumb",
            index: 0,
            plainSize: thumbBuffer.length,
            cipherSize: storedBuffer.length,
            nonce,
            copies: [thumbCopy],
            createdAt: new Date(),
          },
        },
        { upsert: true, returnDocument: "before" }
      );
    } catch (dbErr: unknown) {
      await deleteStoredCopyOrQueueOrphan({
        bucketId: resv.bucket._id,
        objectKey: thumbKey,
        cipherSize: storedBuffer.length,
        slot: resv.slot,
      });
      if ((dbErr as { code?: number } | null)?.code === 11000) {
        // Concurrent request won the unique insert — still safe to return rendered thumbnail
        existingWinner = null;
      } else {
        throw dbErr;
      }
    }

    if (existingWinner) {
      await deleteStoredCopyOrQueueOrphan({
        bucketId: resv.bucket._id,
        objectKey: thumbKey,
        cipherSize: storedBuffer.length,
        slot: resv.slot,
      });
    } else {
      // Final check: if node was purged concurrently with our upsert, remove zombie thumb doc & R2 object
      const confirmedReady = await nodesCol.findOne(
        { _id: node._id, status: "ready" },
        { projection: { _id: 1 } }
      );
      if (!confirmedReady) {
        const orphanThumb = await chunksCol.findOneAndDelete({
          fileId: node._id,
          kind: "thumb",
          "copies.objectKey": thumbKey,
        });
        if (orphanThumb) {
          await deleteStoredCopyOrQueueOrphan({
            bucketId: resv.bucket._id,
            objectKey: thumbKey,
            cipherSize: storedBuffer.length,
            slot: resv.slot,
          });
        }
        throw new NotFoundError("File not found");
      }
    }

    chunkCache.set(thumbCacheKey, thumbBuffer);

    return new NextResponse(new Uint8Array(thumbBuffer), {
      status: 200,
      headers: thumbCacheHeaders,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
