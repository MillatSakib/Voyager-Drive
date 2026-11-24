import crypto from "crypto";
import { ObjectId } from "mongodb";
import { fileTypeFromBuffer } from "file-type";
import { collections, NodeDoc, UploadDoc, ChunkDoc, ChunkCopy } from "../db";
import { env } from "../env";
import { generateDek, wrapDek, unwrapDek } from "../crypto/dek";
import { encryptChunk } from "../crypto/chunkcrypt";
import {
  reserveChunkStorage,
  commitChunkStorage,
  releaseChunkStorage,
  freeCommittedChunkStorage,
  ReservedAllocation,
} from "./allocator";
import { getChunkStore } from "./index";
import { sanitizeNodeName, generateUniqueSuffix } from "../nodes/names";
import { getFileCategory, getMimeTypeFromFilename } from "../utils";
import {
  BadRequestError,
  NotFoundError,
  PayloadTooLargeError,
  InsufficientCapacityError,
} from "../http";

export interface InitUploadParams {
  ownerId: ObjectId;
  name: string;
  size: number;
  mime?: string;
  parentId?: ObjectId | null;
  protection?: "standard" | "replicated";
}

export interface InitUploadResult {
  uploadId: string;
  nodeId: string;
  chunkSize: number;
  totalChunks: number;
}

export async function initUpload(params: InitUploadParams): Promise<InitUploadResult> {
  if (params.size > env.MAX_FILE_BYTES) {
    throw new PayloadTooLargeError(`File size exceeds maximum allowed (${env.MAX_FILE_BYTES} bytes)`);
  }

  const nodesCol = await collections.nodes();
  const bucketsCol = await collections.buckets();

  const copiesNeeded = params.protection === "replicated" ? 2 : env.DEFAULT_REPLICATION;
  const totalRequiredBytes = params.size * copiesNeeded;

  // Pre-check capacity across active buckets for this owner
  const usersCol = await collections.users();
  const user = await usersCol.findOne({ _id: params.ownerId });
  const isSystemAdmin = user && (user.role === "owner" || user.role === "admin");

  const bucketQuery: any = {
    status: "active",
    ...(isSystemAdmin
      ? {
          $or: [
            { ownerId: params.ownerId },
            { ownerId: { $exists: false } },
            { ownerId: null },
          ],
        }
      : { ownerId: params.ownerId }),
  };

  let activeBuckets = await bucketsCol.find(bucketQuery).toArray();
  if (activeBuckets.length === 0 && !isSystemAdmin) {
    activeBuckets = await bucketsCol
      .find({ status: "active", $or: [{ ownerId: { $exists: false } }, { ownerId: null }] })
      .toArray();
  }

  if (activeBuckets.length === 0) {
    throw new InsufficientCapacityError(
      "No active Cloudflare R2 storage buckets connected to your account. Please add a bucket first."
    );
  }

  const totalFreeSpace = activeBuckets.reduce(
    (acc, b) => acc + Math.max(0, b.capacityBytes - (b.usedBytes + b.reservedBytes)),
    0
  );
  if (totalFreeSpace < totalRequiredBytes) {
    throw new InsufficientCapacityError(
      `Insufficient active storage capacity for ${params.size} bytes (${copiesNeeded} copies)`
    );
  }

  const safeName = sanitizeNodeName(params.name);
  const parentId = params.parentId ? new ObjectId(params.parentId) : null;

  let ancestors: ObjectId[] = [];
  if (parentId) {
    const parent = await nodesCol.findOne({ _id: parentId, ownerId: params.ownerId, status: "ready" });
    if (!parent || parent.type !== "folder") {
      throw new NotFoundError("Target folder not found");
    }
    ancestors = [...parent.ancestors, parentId];
  }

  // Ensure unique name
  const siblings = await nodesCol
    .find({ ownerId: params.ownerId, parentId, status: { $in: ["uploading", "ready"] } })
    .project({ nameLower: 1 })
    .toArray();
  const existingNames = new Set(siblings.map((s) => s.nameLower));
  const uniqueName = generateUniqueSuffix(safeName, existingNames);

  const nodeId = new ObjectId();
  const chunkSize = env.CHUNK_SIZE_BYTES;
  const totalChunks = params.size === 0 ? 1 : Math.ceil(params.size / chunkSize);

  // Generate DEK & wrap with KEK
  const dek = generateDek();
  const wrappedDek = wrapDek(dek, nodeId.toString());

  const nodeDoc: NodeDoc = {
    _id: nodeId,
    ownerId: params.ownerId,
    type: "file",
    name: uniqueName,
    nameLower: uniqueName.toLowerCase(),
    parentId,
    ancestors,
    status: "uploading",
    size: params.size,
    mime: params.mime && params.mime !== "application/octet-stream"
      ? params.mime
      : getMimeTypeFromFilename(uniqueName, params.mime),
    category: getFileCategory(uniqueName, params.mime && params.mime !== "application/octet-stream" ? params.mime : getMimeTypeFromFilename(uniqueName, params.mime)),
    crypto: {
      alg: "AES-256-GCM-CHUNKED-v1",
      kekVersion: wrappedDek.kekVersion,
      wrappedDek: {
        iv: wrappedDek.iv,
        ct: wrappedDek.ct,
        tag: wrappedDek.tag,
      },
      chunkSize,
    },
    chunkCount: totalChunks,
    protection: params.protection || (env.DEFAULT_REPLICATION === 2 ? "replicated" : "standard"),
    health: "ok",
    createdAt: new Date(),
    updatedAt: new Date(),
    lastAccessedAt: new Date(),
  };

  await nodesCol.insertOne(nodeDoc);

  const uploadId = new ObjectId();
  const uploadDoc: UploadDoc = {
    _id: uploadId,
    nodeId,
    userId: params.ownerId,
    totalChunks,
    receivedIndexes: [],
    expiresAt: new Date(Date.now() + 24 * 3600 * 1000), // 24 hours TTL
    createdAt: new Date(),
  };

  const uploadsCol = await collections.uploads();
  await uploadsCol.insertOne(uploadDoc);

  return {
    uploadId: uploadId.toString(),
    nodeId: nodeId.toString(),
    chunkSize,
    totalChunks,
  };
}

export async function writeChunk(
  uploadIdStr: string,
  index: number,
  chunkBuffer: Buffer,
  userId: ObjectId
): Promise<{ index: number; received: number; total: number }> {
  const uploadsCol = await collections.uploads();
  const upload = await uploadsCol.findOne({ _id: new ObjectId(uploadIdStr), userId });
  if (!upload) {
    throw new NotFoundError("Upload session not found or expired");
  }

  if (index < 0 || index >= upload.totalChunks) {
    throw new BadRequestError(`Chunk index ${index} out of bounds (total: ${upload.totalChunks})`);
  }

  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: upload.nodeId });
  if (!node || !node.crypto) {
    throw new NotFoundError("Associated file node not found");
  }

  // Validate exact chunk length
  const expectedChunkSize =
    index === upload.totalChunks - 1
      ? node.size - index * node.crypto.chunkSize
      : node.crypto.chunkSize;

  // Handle 0-byte file edge-case
  const expectedLength = node.size === 0 && index === 0 ? 0 : expectedChunkSize;
  if (chunkBuffer.length !== expectedLength) {
    throw new BadRequestError(
      `Invalid chunk size: received ${chunkBuffer.length} bytes, expected ${expectedLength} bytes`
    );
  }

  // Magic byte MIME sniffing on chunk 0
  if (index === 0 && chunkBuffer.length > 0) {
    try {
      const detected = await fileTypeFromBuffer(chunkBuffer);
      if (detected) {
        await nodesCol.updateOne(
          { _id: node._id },
          {
            $set: {
              mime: detected.mime,
              category: getFileCategory(node.name, detected.mime),
            },
          }
        );
      } else if (!node.mime || node.mime === "application/octet-stream") {
        const inferred = getMimeTypeFromFilename(node.name);
        if (inferred !== "application/octet-stream") {
          await nodesCol.updateOne(
            { _id: node._id },
            {
              $set: {
                mime: inferred,
                category: getFileCategory(node.name, inferred),
              },
            }
          );
        }
      }
    } catch {}
  }

  // Unwrap DEK
  const dek = unwrapDek(
    {
      iv: node.crypto.wrappedDek.iv,
      ct: node.crypto.wrappedDek.ct,
      tag: node.crypto.wrappedDek.tag,
      kekVersion: node.crypto.kekVersion,
    },
    node._id.toString()
  );

  // Encrypt chunk
  const { storedBuffer, nonce, sha256Hex } = encryptChunk(
    dek,
    node._id.toString(),
    index,
    upload.totalChunks,
    chunkBuffer
  );

  const cipherSize = storedBuffer.length;

  // Reserve space in an active bucket with automatic cross-bucket fallback
  const excludedBucketIds: string[] = [];
  let reservation: ReservedAllocation | null = null;
  let objectKey = "";
  const store = getChunkStore();
  const sha256B64 = Buffer.from(sha256Hex, "hex").toString("base64");
  let putSuccess = false;
  let lastError: any = null;

  while (!putSuccess) {
    try {
      reservation = await reserveChunkStorage(cipherSize, {
        ownerId: upload.userId,
        fileId: node._id.toString(),
        chunkIndex: index,
        totalChunks: upload.totalChunks,
        role: "primary",
        excludeBucketIds: excludedBucketIds,
      });
    } catch (allocErr) {
      throw lastError || allocErr;
    }

    objectKey = `v1/${crypto.randomBytes(16).toString("hex")}`;

    try {
      await store.put(
        {
          _id: reservation.bucket._id.toString(),
          cloudAccountId: reservation.bucket.cloudAccountId,
          bucketName: reservation.bucket.bucketName,
          endpoint: reservation.bucket.endpoint,
          credsEnc: reservation.bucket.credsEnc,
        },
        objectKey,
        storedBuffer,
        sha256B64
      );
      putSuccess = true;
    } catch (err) {
      lastError = err;
      // Release reservation on failure
      await releaseChunkStorage(reservation.bucket._id, cipherSize, reservation.slot);
      // Exclude this failed bucket and fallback to other available buckets
      excludedBucketIds.push(reservation.bucket._id.toString());
    }
  }

  if (!reservation) {
    throw lastError || new Error("Failed to store chunk across all available buckets");
  }

  // Commit space accounting
  await commitChunkStorage(reservation.bucket._id, cipherSize);

  const copy: ChunkCopy = {
    bucketId: reservation.bucket._id,
    objectKey,
    slot: reservation.slot,
    role: "primary",
    sha256: sha256Hex,
    state: "ok",
    verifiedAt: new Date(),
  };

  const chunksCol = await collections.chunks();
  const chunkId = new ObjectId();

  // Upsert chunk document without modifying immutable _id if already exists
  await chunksCol.updateOne(
    { fileId: node._id, kind: "data", index },
    {
      $set: {
        fileId: node._id,
        kind: "data",
        index,
        plainSize: chunkBuffer.length,
        cipherSize,
        nonce,
        copies: [copy],
      },
      $setOnInsert: {
        _id: chunkId,
        createdAt: new Date(),
      },
    },
    { upsert: true }
  );

  // Add to received indexes in upload session
  const updatedUpload = await uploadsCol.findOneAndUpdate(
    { _id: upload._id },
    { $addToSet: { receivedIndexes: index } },
    { returnDocument: "after" }
  );

  const receivedCount = updatedUpload?.receivedIndexes?.length || 1;

  return {
    index,
    received: receivedCount,
    total: upload.totalChunks,
  };
}

export async function completeUpload(uploadIdStr: string, userId: ObjectId): Promise<NodeDoc> {
  const uploadsCol = await collections.uploads();
  const upload = await uploadsCol.findOne({ _id: new ObjectId(uploadIdStr), userId });
  if (!upload) {
    throw new NotFoundError("Upload session not found or expired");
  }

  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: upload.nodeId });
  if (!node) {
    throw new NotFoundError("Associated file node not found");
  }

  // Verify all chunk indexes 0..totalChunks-1 are stored
  const chunksCol = await collections.chunks();
  const storedChunks = await chunksCol
    .find({ fileId: node._id, kind: "data" })
    .sort({ index: 1 })
    .toArray();

  if (storedChunks.length !== upload.totalChunks) {
    throw new BadRequestError(
      `Cannot complete upload: missing chunks (${storedChunks.length}/${upload.totalChunks} stored)`
    );
  }

  // Verify total plainSize
  const totalPlainStored = storedChunks.reduce((acc, c) => acc + c.plainSize, 0);
  if (totalPlainStored !== node.size) {
    throw new BadRequestError(
      `Cannot complete upload: size mismatch (stored ${totalPlainStored} bytes, declared ${node.size} bytes)`
    );
  }

  // Compute overall file digest = SHA256(concat of chunk primary sha256s)
  const concatHashes = storedChunks.map((c) => c.copies[0]?.sha256 || "").join("");
  const digest = crypto.createHash("sha256").update(concatHashes).digest("hex");

  await nodesCol.updateOne(
    { _id: node._id },
    {
      $set: {
        status: "ready",
        digest,
        updatedAt: new Date(),
      },
    }
  );

  // Cleanup upload session
  await uploadsCol.deleteOne({ _id: upload._id });

  node.status = "ready";
  node.digest = digest;
  return node;
}

export async function abortUpload(uploadIdStr: string, userId: ObjectId): Promise<void> {
  const uploadsCol = await collections.uploads();
  const upload = await uploadsCol.findOne({ _id: new ObjectId(uploadIdStr), userId });
  if (!upload) return;

  const chunksCol = await collections.chunks();
  const chunks = await chunksCol.find({ fileId: upload.nodeId }).toArray();
  const store = getChunkStore();
  const bucketsCol = await collections.buckets();

  for (const chunk of chunks) {
    for (const copy of chunk.copies) {
      const bucket = await bucketsCol.findOne({ _id: copy.bucketId });
      if (bucket) {
        try {
          await store.delete(
            {
              _id: bucket._id.toString(),
              cloudAccountId: bucket.cloudAccountId,
              bucketName: bucket.bucketName,
              endpoint: bucket.endpoint,
              credsEnc: bucket.credsEnc,
            },
            copy.objectKey
          );
        } catch {}
        await freeCommittedChunkStorage(bucket._id, chunk.cipherSize, copy.slot);
      }
    }
  }

  await chunksCol.deleteMany({ fileId: upload.nodeId });
  const nodesCol = await collections.nodes();
  await nodesCol.deleteOne({ _id: upload.nodeId });
  await uploadsCol.deleteOne({ _id: upload._id });
}
