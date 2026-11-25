import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { getNodeById, isNodeDownloadRestrictedEffective } from "@/lib/nodes/repo";
import { collections, ChunkDoc, ChunkCopy } from "@/lib/db";
import { unwrapDek } from "@/lib/crypto/dek";
import { decryptChunk, encryptChunk } from "@/lib/crypto/chunkcrypt";
import { getChunkStore } from "@/lib/storage";
import { reserveChunkStorage, commitChunkStorage } from "@/lib/storage/allocator";
import { errorResponse, UnauthorizedError, NotFoundError, ForbiddenError } from "@/lib/http";
import crypto from "crypto";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const { id } = await params;
    const node = await getNodeById(id);
    if (!node || node.type !== "file" || node.status !== "ready") {
      throw new NotFoundError("File not found");
    }

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "view",
      node
    );

    const isRestricted = await isNodeDownloadRestrictedEffective(node);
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

    const isImage =
      node.category === "image" ||
      node.mime?.startsWith("image/") ||
      /\.(png|jpe?g|gif|webp|svg|bmp|ico|cur|tiff?|avif|apng)$/i.test(node.name);

    if (!isImage || !node.crypto) {
      throw new NotFoundError("Thumbnail not available for non-image file");
    }

    const chunksCol = await collections.chunks();
    const store = getChunkStore();
    const bucketsCol = await collections.buckets();

    // Check if thumbnail chunk already exists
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
      const copy = existingThumbChunk.copies[0];
      const bucket = await bucketsCol.findOne({ _id: copy.bucketId });
      if (bucket) {
        const storedCipher = await store.get(
          {
            _id: bucket._id.toString(),
            cloudAccountId: bucket.cloudAccountId,
            bucketName: bucket.bucketName,
            endpoint: bucket.endpoint,
            credsEnc: bucket.credsEnc,
          },
          copy.objectKey
        );
        const plainThumb = decryptChunk(
          dek,
          node._id.toString(),
          0,
          1,
          storedCipher
        );

        return new NextResponse(new Uint8Array(plainThumb), {
          status: 200,
          headers: {
            "Content-Type": "image/webp",
            "Cache-Control": isRestricted
              ? "private, no-store, no-cache, must-revalidate, max-age=0"
              : "private, max-age=86400",
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
    }

    // Generate thumbnail on-demand: read chunk 0 of original image
    const dataChunk0 = await chunksCol.findOne({ fileId: node._id, kind: "data", index: 0 });
    if (!dataChunk0 || dataChunk0.copies.length === 0) {
      throw new NotFoundError("Original image chunk not found");
    }

    const copy0 = dataChunk0.copies[0];
    const bucket0 = await bucketsCol.findOne({ _id: copy0.bucketId });
    if (!bucket0) throw new NotFoundError("Bucket not found");

    const cipher0 = await store.get(
      {
        _id: bucket0._id.toString(),
        cloudAccountId: bucket0.cloudAccountId,
        bucketName: bucket0.bucketName,
        endpoint: bucket0.endpoint,
        credsEnc: bucket0.credsEnc,
      },
      copy0.objectKey
    );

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
      fileId: node._id.toString(),
      chunkIndex: 0,
      totalChunks: 1,
      role: "primary",
    });

    const thumbKey = `v1/thumb_${crypto.randomBytes(16).toString("hex")}`;
    await store.put(
      {
        _id: resv.bucket._id.toString(),
        cloudAccountId: resv.bucket.cloudAccountId,
        bucketName: resv.bucket.bucketName,
        endpoint: resv.bucket.endpoint,
        credsEnc: resv.bucket.credsEnc,
      },
      thumbKey,
      storedBuffer
    );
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

    await chunksCol.updateOne(
      { fileId: node._id, kind: "thumb" },
      {
        $set: {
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
      { upsert: true }
    );

    return new NextResponse(new Uint8Array(thumbBuffer), {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": isRestricted
          ? "private, no-store, no-cache, must-revalidate, max-age=0"
          : "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
        ...(isRestricted ? { "Cross-Origin-Resource-Policy": "same-origin" } : {}),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
