import crypto from "crypto";
import { ObjectId } from "mongodb";
import { fileTypeFromBuffer } from "file-type";
import { collections, BucketDoc, NodeDoc, UploadDoc, ChunkDoc, ChunkCopy } from "../db";
import { env } from "../env";
import { generateDek, wrapDek, unwrapDek } from "../crypto/dek";
import { encryptChunk } from "../crypto/chunkcrypt";
import {
  reserveChunkStorage,
  commitChunkStorage,
  releaseChunkStorage,
  ReservedAllocation,
} from "./allocator";
import { getChunkStore } from "./index";
import {
  deleteChunksBatch,
  deleteStoredCopyOrQueueOrphan,
  sweepOrphanObjects,
  toBucketRef,
} from "./cleanup";
import { replicateNode } from "./heal";
import { chunkCache } from "../stream/cache";
import { sanitizeNodeName, generateUniqueSuffix } from "../nodes/names";
import { getThumbnailMediaKind } from "../thumbnailShared";
import { sanitizeAndOptimizeThumbnailDataUrl } from "./thumbnail";
import {
  getFileCategory,
  getMimeTypeFromFilename,
  isKnownBinaryFilename,
  looksLikeUtf8TextBytes,
} from "../utils";
import {
  AppError,
  BadRequestError,
  NotFoundError,
  PayloadTooLargeError,
  InsufficientCapacityError,
} from "../http";

export const VERCEL_SAFE_CHUNK_SIZE_BYTES = 3 * 1024 * 1024;

/**
 * Cap chunk payloads at 3 MiB on Vercel Serverless (4.5 MiB hard request limit)
 * while preserving CHUNK_SIZE_BYTES on standalone Node hosts.
 */
export function resolveUploadChunkSize(configuredBytes = env.CHUNK_SIZE_BYTES): number {
  return process.env.VERCEL
    ? Math.min(configuredBytes, VERCEL_SAFE_CHUNK_SIZE_BYTES)
    : configuredBytes;
}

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

export interface UploadResumeState {
  uploadId: string;
  nodeId: string;
  name: string;
  size: number;
  chunkSize: number;
  totalChunks: number;
  receivedIndexes: number[];
  verifiedBytes: number;
  expiresAt: Date;
}

async function probeAndRecoverOfflineBuckets(
  bucketsCol: Awaited<ReturnType<typeof collections.buckets>>,
  offlineBuckets: BucketDoc[]
): Promise<BucketDoc[]> {
  if (offlineBuckets.length === 0) return [];
  const store = getChunkStore();
  const recovered: BucketDoc[] = [];

  await Promise.all(
    offlineBuckets.map(async (bucket) => {
      try {
        const probeRes = await store.probe(toBucketRef(bucket), { timeoutMs: 8_000 });
        const now = new Date();
        if (probeRes.ok) {
          await bucketsCol.updateOne(
            { _id: bucket._id, status: "offline" },
            {
              $set: {
                status: "active",
                consecutiveProbeFailures: 0,
                lastProbeOk: true,
                lastProbeAt: now,
                lastProbeMs: probeRes.ms,
              },
            }
          );
          recovered.push({ ...bucket, status: "active", consecutiveProbeFailures: 0 });
        } else {
          await bucketsCol
            .updateOne(
              { _id: bucket._id },
              { $set: { lastProbeOk: false, lastProbeAt: now, lastProbeMs: probeRes.ms } }
            )
            .catch(() => {});
        }
      } catch {
        // Ignore single-bucket recovery probe failure
      }
    })
  );

  return recovered;
}

export async function initUpload(params: InitUploadParams): Promise<InitUploadResult> {
  if (params.size > env.MAX_FILE_BYTES) {
    throw new PayloadTooLargeError(`File size exceeds maximum allowed (${env.MAX_FILE_BYTES} bytes)`);
  }

  const nodesCol = await collections.nodes();
  const bucketsCol = await collections.buckets();

  const copiesNeeded = params.protection === "replicated" ? 2 : env.DEFAULT_REPLICATION;
  const totalRequiredBytes = params.size * copiesNeeded;

  // Pre-check quota and capacity across active buckets for this owner
  const usersCol = await collections.users();
  const user = await usersCol.findOne({ _id: params.ownerId });
  if (user?.quotaBytes && user.quotaBytes > 0) {
    const usageAgg = await nodesCol
      .aggregate<{ total: number }>([
        {
          $match: {
            ownerId: params.ownerId,
            type: "file",
            status: { $in: ["ready", "uploading"] },
          },
        },
        { $group: { _id: null, total: { $sum: "$size" } } },
      ])
      .toArray();
    const usedQuota = usageAgg[0]?.total || 0;
    if (usedQuota + params.size > user.quotaBytes) {
      throw new InsufficientCapacityError("Storage quota exceeded for your account");
    }
  }
  const isSystemAdmin = Boolean(user && (user.role === "owner" || user.role === "admin"));

  const allMatching = await bucketsCol
    .find({
      $or: [
        { ownerId: params.ownerId },
        { ownerId: { $exists: false } },
        { ownerId: null },
      ],
    })
    .toArray();

  const personalBuckets = allMatching.filter((b) => b.ownerId?.equals(params.ownerId));
  const sharedBuckets = allMatching.filter((b) => !b.ownerId);

  const tryActivateFromPool = async (pool: BucketDoc[]) => {
    const active = pool.filter((b) => b.status === "active");
    const offline = pool.filter((b) => b.status === "offline");
    const freeSpace = active.reduce(
      (acc, b) => acc + Math.max(0, b.capacityBytes - (b.usedBytes + b.reservedBytes)),
      0
    );
    if (offline.length > 0 && (active.length === 0 || freeSpace < totalRequiredBytes)) {
      const recovered = await probeAndRecoverOfflineBuckets(bucketsCol, offline);
      if (recovered.length > 0) {
        const activeIds = new Set(active.map((b) => b._id.toString()));
        for (const b of recovered) {
          if (!activeIds.has(b._id.toString())) {
            active.push(b);
          }
        }
      }
    }
    return { active, offline };
  };

  let visibleBuckets = isSystemAdmin ? allMatching : personalBuckets;
  let { active: activeBuckets, offline: offlineBuckets } = await tryActivateFromPool(visibleBuckets);

  if (!isSystemAdmin && activeBuckets.length === 0 && sharedBuckets.length > 0) {
    const sharedRes = await tryActivateFromPool(sharedBuckets);
    if (sharedRes.active.length > 0) {
      visibleBuckets = sharedBuckets;
      activeBuckets = sharedRes.active;
      offlineBuckets = sharedRes.offline;
    } else if (visibleBuckets.length === 0) {
      visibleBuckets = sharedBuckets;
      offlineBuckets = sharedRes.offline;
    }
  }

  if (activeBuckets.length === 0) {
    if (visibleBuckets.length === 0) {
      throw new InsufficientCapacityError(
        "No active Cloudflare R2 storage buckets connected to your account. Please add a bucket first."
      );
    }
    if (offlineBuckets.length > 0) {
      throw new InsufficientCapacityError(
        `Your ${offlineBuckets.length} connected Cloudflare R2 bucket${offlineBuckets.length > 1 ? "s are" : " is"} currently offline and unreachable. Check bucket credentials or test connection in Sector Map.`
      );
    }
    throw new InsufficientCapacityError(
      "Your connected Cloudflare R2 bucket(s) are set to read-only. Enable an active bucket in Sector Map or add a new bucket to upload."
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

  // Insert node with retry on millisecond-level duplicate name collision, then insert upload session with rollback
  const nodeId = new ObjectId();
  const chunkSize = resolveUploadChunkSize();
  const totalChunks = params.size === 0 ? 1 : Math.ceil(params.size / chunkSize);
  const dek = generateDek();
  const wrappedDek = wrapDek(dek, nodeId.toString());

  for (let attempt = 0; attempt < 3; attempt++) {
    const siblings = await nodesCol
      .find({ ownerId: params.ownerId, parentId, status: { $in: ["uploading", "ready"] } })
      .project({ nameLower: 1 })
      .toArray();
    const existingNames = new Set(siblings.map((s) => s.nameLower));
    const uniqueName = generateUniqueSuffix(safeName, existingNames);

    const detectedMime =
      params.mime && params.mime !== "application/octet-stream"
        ? params.mime
        : getMimeTypeFromFilename(uniqueName, params.mime);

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
      mime: detectedMime,
      category: getFileCategory(uniqueName, detectedMime),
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
      viewCount: 0,
      downloadCount: 0,
      protection: params.protection || (env.DEFAULT_REPLICATION === 2 ? "replicated" : "standard"),
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };

    try {
      await nodesCol.insertOne(nodeDoc);
      break;
    } catch (insertErr: unknown) {
      const code = (insertErr as { code?: number } | null)?.code;
      if (code === 11000 && attempt < 2) {
        continue;
      }
      throw insertErr;
    }
  }

  const uploadId = new ObjectId();
  const idleMs = env.UPLOAD_IDLE_MINUTES * 60_000;
  const uploadDoc: UploadDoc = {
    _id: uploadId,
    nodeId,
    userId: params.ownerId,
    totalChunks,
    receivedIndexes: [],
    expiresAt: new Date(Date.now() + idleMs),
    createdAt: new Date(),
  };

  const uploadsCol = await collections.uploads();
  try {
    await uploadsCol.insertOne(uploadDoc);
  } catch (uploadErr) {
    await nodesCol.deleteOne({ _id: nodeId }).catch(() => {});
    throw uploadErr;
  }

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
  userId: ObjectId,
  options?: { ownerRole?: "owner" | "admin" | "member" }
): Promise<{ index: number; received: number; total: number }> {
  if (!ObjectId.isValid(uploadIdStr)) {
    throw new NotFoundError("Upload session not found or expired");
  }
  const uploadsCol = await collections.uploads();
  const upload = await uploadsCol.findOne(
    { _id: new ObjectId(uploadIdStr), userId },
    { projection: { _id: 1, nodeId: 1, userId: 1, totalChunks: 1, expiresAt: 1 } }
  );
  if (!upload) {
    throw new NotFoundError("Upload session not found or expired");
  }

  if (upload.expiresAt && new Date(upload.expiresAt) <= new Date()) {
    await purgeUploadingNodeAndChunks(upload.nodeId, upload._id).catch(() => {});
    throw new NotFoundError("Upload session expired");
  }

  if (index < 0 || index >= upload.totalChunks) {
    throw new BadRequestError(`Chunk index ${index} out of bounds (total: ${upload.totalChunks})`);
  }

  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne(
    { _id: upload.nodeId },
    { projection: { _id: 1, name: 1, size: 1, mime: 1, status: 1, crypto: 1 } }
  );
  if (!node || !node.crypto || node.status !== "uploading") {
    throw new NotFoundError("Associated file node not found or no longer active");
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

  // Start magic byte MIME sniffing on chunk 0 concurrently with crypto + storage reservation
  let mimeUpdatePromise: Promise<unknown> | null = null;
  if (index === 0 && chunkBuffer.length > 0) {
    mimeUpdatePromise = (async () => {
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
          } else if (!isKnownBinaryFilename(node.name) && looksLikeUtf8TextBytes(chunkBuffer)) {
            await nodesCol.updateOne(
              { _id: node._id },
              {
                $set: {
                  mime: "text/plain",
                  category: "code",
                },
              }
            );
          }
        }
      } catch {}
    })();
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
        ownerRole: options?.ownerRole,
        fileId: node._id.toString(),
        chunkIndex: index,
        totalChunks: upload.totalChunks,
        role: "primary",
        excludeBucketIds: excludedBucketIds,
      });
    } catch (allocErr) {
      if (lastError) {
        if (lastError instanceof AppError) {
          throw lastError;
        }
        throw new AppError(
          "Failed to write encrypted chunk to Cloudflare R2 storage. Verify bucket credentials and R2 availability.",
          502,
          "STORAGE_UPLOAD_FAILED"
        );
      }
      throw allocErr;
    }

    objectKey = `v1/${crypto.randomBytes(16).toString("hex")}`;

    try {
      await store.put(
        toBucketRef(reservation.bucket),
        objectKey,
        storedBuffer,
        sha256B64
      );
      putSuccess = true;
    } catch (err) {
      lastError = err;
      const errDetail = err instanceof Error ? err.message : String(err);
      console.error(
        `[writeChunk] R2 put failed for bucket ${reservation.bucket.bucketName} (${reservation.bucket.label}):`,
        errDetail
      );
      // Release reservation on failure
      await releaseChunkStorage(reservation.bucket._id, cipherSize, reservation.slot);
      // Exclude this failed bucket and fallback to other available buckets
      excludedBucketIds.push(reservation.bucket._id.toString());
    }
  }

  if (mimeUpdatePromise) {
    await mimeUpdatePromise;
  }

  if (!reservation) {
    if (lastError instanceof AppError) {
      throw lastError;
    }
    throw new AppError(
      "Failed to write encrypted chunk to Cloudflare R2 storage. Verify bucket credentials and R2 availability.",
      502,
      "STORAGE_UPLOAD_FAILED"
    );
  }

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
  let previousChunk: ChunkDoc | null = null;

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        previousChunk = await chunksCol.findOneAndUpdate(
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
          { upsert: true, returnDocument: "before" }
        );
        break;
      } catch (upsertErr: unknown) {
        if ((upsertErr as { code?: number } | null)?.code === 11000 && attempt === 0) {
          continue;
        }
        throw upsertErr;
      }
    }
  } catch (dbErr) {
    await store.delete(toBucketRef(reservation.bucket), objectKey).catch(() => {});
    await releaseChunkStorage(reservation.bucket._id, cipherSize, reservation.slot).catch(() => {});
    throw dbErr;
  }

  // Re-confirm node is still uploading AFTER chunk upsert to close abort/complete race window
  const now = new Date();
  const nextExpiry = new Date(now.getTime() + env.UPLOAD_IDLE_MINUTES * 60_000);
  const [updatedNode, updatedUpload] = await Promise.all([
    nodesCol.findOneAndUpdate(
      { _id: node._id, status: "uploading" },
      { $set: { updatedAt: now } },
      { returnDocument: "after", projection: { _id: 1 } }
    ),
    uploadsCol.findOneAndUpdate(
      { _id: upload._id },
      { $addToSet: { receivedIndexes: index }, $set: { expiresAt: nextExpiry } },
      { returnDocument: "after", projection: { receivedIndexes: 1 } }
    ),
  ]);

  if (!updatedNode || !updatedUpload) {
    // Upload was aborted or finalized while chunk DB update happened -> undo this copy cleanly
    if (previousChunk) {
      const stillReady = await nodesCol.findOne(
        { _id: node._id, status: "ready" },
        { projection: { _id: 1 } }
      );
      if (stillReady) {
        await chunksCol
          .updateOne(
            { fileId: node._id, kind: "data", index },
            {
              $set: {
                plainSize: previousChunk.plainSize,
                cipherSize: previousChunk.cipherSize,
                nonce: previousChunk.nonce,
                copies: previousChunk.copies,
              },
            }
          )
          .catch(() => {});
      } else {
        await chunksCol.findOneAndUpdate(
          { fileId: node._id, kind: "data", index, "copies.objectKey": objectKey },
          { $pull: { copies: { objectKey } } }
        ).catch(() => {});
        await chunksCol.deleteMany({ fileId: node._id, kind: "data", index, copies: { $size: 0 } }).catch(() => {});
      }
    } else {
      await chunksCol
        .deleteOne({ fileId: node._id, kind: "data", index, "copies.objectKey": objectKey })
        .catch(() => {});
    }
    await store.delete(toBucketRef(reservation.bucket), objectKey).catch(() => {});
    await releaseChunkStorage(reservation.bucket._id, cipherSize, reservation.slot).catch(() => {});
    throw new NotFoundError("Upload session aborted");
  }

  // Commit space accounting only after ChunkDoc + uploading state are confirmed
  await commitChunkStorage(reservation.bucket._id, cipherSize);

  if (previousChunk && previousChunk.copies.length > 0) {
    for (const oldCopy of previousChunk.copies) {
      if (oldCopy.objectKey !== objectKey) {
        await deleteStoredCopyOrQueueOrphan({
          bucketId: oldCopy.bucketId,
          objectKey: oldCopy.objectKey,
          cipherSize: previousChunk.cipherSize,
          slot: oldCopy.slot,
        });
      }
    }
  }

  const receivedCount = updatedUpload.receivedIndexes?.length || 1;

  return {
    index,
    received: receivedCount,
    total: upload.totalChunks,
  };
}

export async function completeUpload(
  uploadIdStr: string,
  userId: ObjectId,
  options?: { thumbnail?: unknown }
): Promise<NodeDoc> {
  if (!ObjectId.isValid(uploadIdStr)) {
    throw new NotFoundError("Upload session not found or expired");
  }
  const uploadsCol = await collections.uploads();
  const upload = await uploadsCol.findOne({ _id: new ObjectId(uploadIdStr), userId });
  if (!upload) {
    throw new NotFoundError("Upload session not found or expired");
  }

  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: upload.nodeId });
  if (!node || node.status !== "uploading") {
    throw new NotFoundError("Associated file node not found or no longer active");
  }

  // Verify all chunk indexes 0..totalChunks-1 are stored with at least one usable copy
  const chunksCol = await collections.chunks();
  const storedChunks = await chunksCol
    .find(
      { fileId: node._id, kind: "data" },
      { projection: { index: 1, plainSize: 1, "copies.sha256": 1, "copies.state": 1, "copies.objectKey": 1 } }
    )
    .sort({ index: 1 })
    .toArray();

  const hasAllContiguous =
    storedChunks.length === upload.totalChunks &&
    storedChunks.every(
      (c, idx) =>
        c.index === idx &&
        Array.isArray(c.copies) &&
        c.copies.some((cp) => Boolean(cp.objectKey) && cp.state !== "missing" && cp.state !== "corrupt")
    );
  if (!hasAllContiguous) {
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

  const resolveUniqueNameInParent = async (
    baseName: string,
    targetParentId: ObjectId | null
  ): Promise<string> => {
    const siblings = await nodesCol
      .find({
        ownerId: node.ownerId,
        parentId: targetParentId,
        _id: { $ne: node._id },
        status: { $in: ["uploading", "ready"] },
      })
      .project({ nameLower: 1 })
      .toArray();
    const existingNames = new Set(siblings.map((s) => s.nameLower));
    return generateUniqueSuffix(baseName, existingNames);
  };

  // Re-validate parent folder so files never become invisible ghosts if parent was deleted/trashed/moved mid-upload
  let finalParentId: ObjectId | null = node.parentId;
  let finalAncestors: ObjectId[] = node.ancestors;
  let finalName = node.name;
  let finalStatus: "ready" | "trashed" = "ready";
  let trashMeta: { trashedAt?: Date; trashRootId?: ObjectId } = {};

  if (node.parentId) {
    const parent = await nodesCol.findOne({ _id: node.parentId, ownerId: node.ownerId });
    if (!parent || parent.type !== "folder" || parent.status === "deleting") {
      finalParentId = null;
      finalAncestors = [];
      finalName = await resolveUniqueNameInParent(node.name, null);
    } else if (parent.status === "trashed") {
      finalStatus = "trashed";
      finalAncestors = [...parent.ancestors, parent._id];
      trashMeta = {
        trashedAt: parent.trashedAt || new Date(),
        trashRootId: parent.trashRootId || parent._id,
      };
    } else {
      finalAncestors = [...parent.ancestors, parent._id];
    }
  }

  const targetProtection: "standard" | "replicated" =
    finalStatus === "ready" &&
    node.protection === "replicated" &&
    storedChunks.some((c) => c.copies.length < 2)
      ? "standard"
      : node.protection;

  let sanitizedThumb: string | null = null;
  if (
    options?.thumbnail !== undefined &&
    getThumbnailMediaKind(finalName, node.mime, node.category) !== null
  ) {
    sanitizedThumb = await sanitizeAndOptimizeThumbnailDataUrl(options.thumbnail);
  }

  // Atomically transition uploading -> ready/trashed with E11000 name collision retry
  let finalized: NodeDoc | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      finalized = await nodesCol.findOneAndUpdate(
        { _id: node._id, status: "uploading" },
        {
          $set: {
            status: finalStatus,
            parentId: finalParentId,
            ancestors: finalAncestors,
            name: finalName,
            nameLower: finalName.toLowerCase(),
            protection: targetProtection,
            ...trashMeta,
            ...(sanitizedThumb ? { thumbnail: sanitizedThumb } : {}),
            digest,
            updatedAt: new Date(),
          },
        },
        { returnDocument: "after" }
      );
      break;
    } catch (finErr: unknown) {
      if ((finErr as { code?: number } | null)?.code === 11000 && attempt < 2) {
        finalName = await resolveUniqueNameInParent(node.name, finalParentId);
        continue;
      }
      throw finErr;
    }
  }

  if (!finalized) {
    throw new NotFoundError("Upload session was aborted before completion");
  }

  // Post-transition check in case parent folder was trashed/deleted in the instant before status="ready"
  if (finalParentId && finalized.status === "ready") {
    const postParent = await nodesCol.findOne({ _id: finalParentId, ownerId: node.ownerId });
    if (!postParent || postParent.type !== "folder" || postParent.status === "deleting") {
      const safeRootName = await resolveUniqueNameInParent(finalized.name, null);
      const relocated = await nodesCol.findOneAndUpdate(
        { _id: finalized._id, status: "ready" },
        {
          $set: {
            parentId: null,
            ancestors: [],
            name: safeRootName,
            nameLower: safeRootName.toLowerCase(),
            updatedAt: new Date(),
          },
        },
        { returnDocument: "after" }
      );
      if (relocated) finalized = relocated;
    } else if (postParent.status === "trashed") {
      const aligned = await nodesCol.findOneAndUpdate(
        { _id: finalized._id, status: "ready" },
        {
          $set: {
            status: "trashed",
            ancestors: [...postParent.ancestors, postParent._id],
            trashedAt: postParent.trashedAt || new Date(),
            trashRootId: postParent.trashRootId || postParent._id,
            updatedAt: new Date(),
          },
        },
        { returnDocument: "after" }
      );
      if (aligned) finalized = aligned;
    }
  }

  // Cleanup upload session
  await uploadsCol.deleteOne({ _id: upload._id });

  // Attempt actual replication if requested and 2nd distinct bucket is available
  if (node.protection === "replicated" && finalized.status === "ready") {
    try {
      await replicateNode(finalized._id, finalized.ownerId);
      const replicated = await nodesCol.findOne({ _id: finalized._id });
      if (replicated) finalized = replicated;
    } catch {
      // Single-bucket clusters stay honestly marked as "standard"
    }
  }

  return finalized;
}

/**
 * Deletes all physical chunks, bucket allocations, chunk docs, upload docs, and the incomplete node.
 * Preserves any chunk whose cloud delete transiently failed so a later sweep can retry it.
 */
async function purgeUploadingNodeAndChunks(
  nodeId: ObjectId,
  uploadId?: ObjectId
): Promise<{ cleaned: boolean; failedChunks: number; freedBytes: number }> {
  const nodesCol = await collections.nodes();
  const uploadsCol = await collections.uploads();
  const chunksCol = await collections.chunks();

  const existingNode = await nodesCol.findOne({ _id: nodeId }, { projection: { status: 1 } });
  if (existingNode && existingNode.status !== "uploading" && existingNode.status !== "deleting") {
    // Node already finalized or trashed; only remove stale upload session record if any
    if (uploadId) {
      await uploadsCol.deleteOne({ _id: uploadId });
    }
    return { cleaned: false, failedChunks: 0, freedBytes: 0 };
  }

  const now = new Date();
  if (existingNode) {
    const claimed = await nodesCol.findOneAndUpdate(
      {
        _id: nodeId,
        status: { $in: ["uploading", "deleting"] },
        $or: [{ cleanupLeaseUntil: { $lte: now } }, { cleanupLeaseUntil: { $exists: false } }],
      },
      {
        $set: {
          status: "deleting",
          cleanupLeaseUntil: new Date(now.getTime() + 60_000),
        },
      },
      { returnDocument: "after" }
    );
    if (!claimed) {
      return { cleaned: false, failedChunks: 0, freedBytes: 0 };
    }
  }

  if (uploadId) {
    await uploadsCol.deleteOne({ _id: uploadId });
  }
  await uploadsCol.deleteMany({ nodeId });

  chunkCache.deleteByFileId(nodeId.toString());

  // Clean any shares/stars that may have been created on this node before purge
  const [starsCol, sharesCol, shareSessionsCol] = await Promise.all([
    collections.stars(),
    collections.shares(),
    collections.shareSessions(),
  ]);
  await starsCol.deleteMany({ nodeId }).catch(() => {});
  const attachedShares = await sharesCol
    .find({ nodeId })
    .project({ _id: 1 })
    .toArray()
    .catch(() => []);
  if (attachedShares.length > 0) {
    const shareIds = attachedShares.map((s) => s._id);
    await shareSessionsCol.deleteMany({ shareId: { $in: shareIds } }).catch(() => {});
    await sharesCol.deleteMany({ _id: { $in: shareIds } }).catch(() => {});
  }

  const chunks = await chunksCol.find({ fileId: nodeId }).toArray();
  const batchRes = await deleteChunksBatch(chunks);
  const failedChunks = batchRes.failedChunkCount;
  const freedBytes = batchRes.freedBytes;

  if (failedChunks === 0) {
    await nodesCol.deleteOne({ _id: nodeId });
    return { cleaned: true, failedChunks: 0, freedBytes };
  }

  // Increment retry count so failing/offline-bucket nodes never starve fresh uploads, while allowing immediate retry
  if (existingNode) {
    await nodesCol
      .updateOne(
        { _id: nodeId },
        { $unset: { cleanupLeaseUntil: "" }, $inc: { cleanupRetryCount: 1 } }
      )
      .catch(() => {});
  }
  return { cleaned: false, failedChunks, freedBytes };
}

/**
 * Inspects an active upload session and returns only chunk indexes whose ChunkDoc and usable
 * storage copy are genuinely present and sized as expected. Purges expired sessions immediately.
 */
export async function getUploadResumeState(
  uploadIdStr: string,
  userId: ObjectId
): Promise<UploadResumeState> {
  if (!ObjectId.isValid(uploadIdStr)) {
    throw new NotFoundError("Upload session not found or expired");
  }

  const uploadsCol = await collections.uploads();
  const upload = await uploadsCol.findOne({ _id: new ObjectId(uploadIdStr), userId });
  if (!upload) {
    throw new NotFoundError("Upload session not found or expired");
  }

  const now = new Date();
  if (upload.expiresAt && new Date(upload.expiresAt) <= now) {
    await purgeUploadingNodeAndChunks(upload.nodeId, upload._id).catch(() => {});
    throw new NotFoundError("Upload session not found or expired");
  }

  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: upload.nodeId, ownerId: userId });
  if (!node || node.status !== "uploading" || !node.crypto) {
    if (!node || node.status === "deleting") {
      await purgeUploadingNodeAndChunks(upload.nodeId, upload._id).catch(() => {});
    }
    throw new NotFoundError("Associated file node not found or no longer active");
  }

  const chunksCol = await collections.chunks();
  const storedChunks = await chunksCol
    .find(
      { fileId: node._id, kind: "data" },
      { projection: { index: 1, plainSize: 1, "copies.objectKey": 1, "copies.state": 1 } }
    )
    .sort({ index: 1 })
    .toArray();

  const chunkSize = node.crypto.chunkSize;
  const verifiedSet = new Set<number>();
  let verifiedBytes = 0;

  for (const chunk of storedChunks) {
    if (!Number.isInteger(chunk.index) || chunk.index < 0 || chunk.index >= upload.totalChunks) {
      continue;
    }
    if (verifiedSet.has(chunk.index)) continue;

    const expectedLen =
      node.size === 0 && chunk.index === 0
        ? 0
        : chunk.index === upload.totalChunks - 1
        ? node.size - chunk.index * chunkSize
        : chunkSize;

    const hasUsableCopy =
      Array.isArray(chunk.copies) &&
      chunk.copies.some((cp) => Boolean(cp.objectKey) && cp.state !== "missing" && cp.state !== "corrupt");

    if (chunk.plainSize === expectedLen && hasUsableCopy) {
      verifiedSet.add(chunk.index);
      verifiedBytes += chunk.plainSize;
    }
  }

  const receivedIndexes = Array.from(verifiedSet).sort((a, b) => a - b);
  const nextExpiry = new Date(Date.now() + env.UPLOAD_IDLE_MINUTES * 60_000);

  await Promise.all([
    uploadsCol.updateOne(
      { _id: upload._id },
      { $set: { receivedIndexes, expiresAt: nextExpiry } }
    ),
    nodesCol.updateOne(
      { _id: node._id, status: "uploading" },
      { $set: { updatedAt: now } }
    ),
  ]);

  return {
    uploadId: upload._id.toString(),
    nodeId: node._id.toString(),
    name: node.name,
    size: node.size,
    chunkSize,
    totalChunks: upload.totalChunks,
    receivedIndexes,
    verifiedBytes,
    expiresAt: nextExpiry,
  };
}

export async function abortUpload(
  uploadIdStr: string,
  userId: ObjectId,
  options?: { nodeIdStr?: string }
): Promise<boolean> {
  const uploadsCol = await collections.uploads();
  if (ObjectId.isValid(uploadIdStr)) {
    const upload = await uploadsCol.findOne({ _id: new ObjectId(uploadIdStr), userId });
    if (upload) {
      await purgeUploadingNodeAndChunks(upload.nodeId, upload._id);
      return true;
    }
  }

  if (options?.nodeIdStr && ObjectId.isValid(options.nodeIdStr)) {
    const nodesCol = await collections.nodes();
    const uploadingNode = await nodesCol.findOne(
      {
        _id: new ObjectId(options.nodeIdStr),
        ownerId: userId,
        status: { $in: ["uploading", "deleting"] },
      },
      { projection: { _id: 1 } }
    );
    if (uploadingNode) {
      await purgeUploadingNodeAndChunks(
        uploadingNode._id,
        ObjectId.isValid(uploadIdStr) ? new ObjectId(uploadIdStr) : undefined
      );
      return true;
    }
  }

  return false;
}

export interface StaleUploadCleanupResult {
  scanned: number;
  cleaned: number;
  failed: number;
  freedBytes: number;
}

export async function cleanupStaleUploads(options: {
  ownerId?: ObjectId;
  maxAgeMinutes?: number;
  limit?: number;
} = {}): Promise<StaleUploadCleanupResult> {
  const uploadsCol = await collections.uploads();
  const nodesCol = await collections.nodes();

  const now = new Date();
  const maxAgeMinutes = options.maxAgeMinutes ?? env.UPLOAD_IDLE_MINUTES;
  const cutoff = new Date(now.getTime() - maxAgeMinutes * 60_000);
  const limit = Math.max(1, Math.min(options.limit ?? 20, 100));

  const candidateMap = new Map<string, { nodeId: ObjectId; uploadId?: ObjectId }>();

  // 1. Expired upload sessions (respecting custom maxAgeMinutes if shorter than default TTL)
  const expiredUploads = await uploadsCol
    .find({
      ...(options.ownerId ? { userId: options.ownerId } : {}),
      ...(options.maxAgeMinutes !== undefined
        ? { $or: [{ expiresAt: { $lte: now } }, { createdAt: { $lte: cutoff } }] }
        : { expiresAt: { $lte: now } }),
    })
    .limit(limit)
    .toArray();

  for (const u of expiredUploads) {
    const node = await nodesCol.findOne({ _id: u.nodeId }, { projection: { updatedAt: 1, status: 1 } });
    // Skip if chunks are still actively arriving within the cutoff window
    if (
      node &&
      node.status === "uploading" &&
      node.updatedAt > cutoff &&
      (!u.expiresAt || new Date(u.expiresAt) > now)
    ) {
      continue;
    }
    candidateMap.set(u.nodeId.toString(), { nodeId: u.nodeId, uploadId: u._id });
  }

  // 2. Orphaned uploading nodes or previously failed "deleting" nodes waiting for retry (prioritize fresh items first)
  if (candidateMap.size < limit) {
    const staleNodes = await nodesCol
      .find({
        ...(options.ownerId ? { ownerId: options.ownerId } : {}),
        $and: [
          {
            $or: [
              { status: "deleting" },
              { status: "uploading", updatedAt: { $lte: cutoff } },
            ],
          },
          {
            $or: [{ cleanupLeaseUntil: { $lte: now } }, { cleanupLeaseUntil: { $exists: false } }],
          },
        ],
      })
      .sort({ cleanupRetryCount: 1, updatedAt: 1 })
      .limit(limit - candidateMap.size)
      .toArray();

    for (const node of staleNodes) {
      const key = node._id.toString();
      if (candidateMap.has(key)) continue;
      const activeUpload = await uploadsCol.findOne({ nodeId: node._id });
      if (
        activeUpload &&
        options.maxAgeMinutes === undefined &&
        activeUpload.expiresAt &&
        new Date(activeUpload.expiresAt) > now
      ) {
        continue;
      }
      candidateMap.set(key, { nodeId: node._id, uploadId: activeUpload?._id });
    }
  }

  let cleaned = 0;
  let failed = 0;
  let freedBytes = 0;

  for (const candidate of candidateMap.values()) {
    const res = await purgeUploadingNodeAndChunks(candidate.nodeId, candidate.uploadId);
    freedBytes += res.freedBytes;
    if (res.failedChunks > 0) {
      failed++;
    } else if (res.cleaned) {
      cleaned++;
    }
  }

  // 3. Sweep queued stray physical objects & aged orphan ChunkDocs whose parent NodeDoc no longer exists
  const orphanSweep = await sweepOrphanObjects(50).catch(() => ({ cleaned: 0, failed: 0 }));
  cleaned += orphanSweep.cleaned;
  failed += orphanSweep.failed;

  if (!options.ownerId) {
    const chunksCol = await collections.chunks();
    const agedChunks = await chunksCol
      .find({ createdAt: { $lte: cutoff } })
      .limit(50)
      .toArray();
    if (agedChunks.length > 0) {
      const fileIds = Array.from(new Set(agedChunks.map((c) => c.fileId.toString()))).map(
        (id) => new ObjectId(id)
      );
      const existingNodes = await nodesCol
        .find({ _id: { $in: fileIds } })
        .project({ _id: 1 })
        .toArray();
      const existingSet = new Set(existingNodes.map((n) => n._id.toString()));
      const orphanChunks = agedChunks.filter((c) => !existingSet.has(c.fileId.toString()));
      if (orphanChunks.length > 0) {
        const res = await deleteChunksBatch(orphanChunks);
        freedBytes += res.freedBytes;
      }
    }
  }

  return {
    scanned: candidateMap.size,
    cleaned,
    failed,
    freedBytes,
  };
}
