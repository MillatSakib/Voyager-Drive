import crypto from "crypto";
import { ObjectId } from "mongodb";
import { collections, ChunkDoc, ChunkCopy, NodeDoc, BucketDoc } from "../db";
import { getChunkStore } from "./index";
import { reserveChunkStorage, commitChunkStorage } from "./allocator";
import { unwrapDek } from "../crypto/dek";
import { decryptChunk } from "../crypto/chunkcrypt";
import { clusterBus } from "../events/bus";
import { enqueueEmail } from "../mail/outbox";
import { NotFoundError, BadRequestError } from "../http";

export interface ScanResult {
  scanned: number;
  healthy: number;
  corrupt: number;
  missing: number;
}

export interface HealResult {
  attempted: number;
  healed: number;
  failed: number;
}

export async function scanStorage(options: {
  bucketId?: ObjectId;
  fileId?: ObjectId;
  ownerId?: ObjectId;
  limit?: number;
} = {}): Promise<ScanResult> {
  const chunksCol = await collections.chunks();
  const bucketsCol = await collections.buckets();
  const nodesCol = await collections.nodes();
  const store = getChunkStore();

  const query: any = { kind: "data" };
  if (options.ownerId) {
    const ownedNodes = await nodesCol
      .find({
        ownerId: options.ownerId,
        ...(options.fileId ? { _id: options.fileId } : {}),
      })
      .project({ _id: 1 })
      .toArray();
    if (ownedNodes.length === 0) {
      return { scanned: 0, healthy: 0, corrupt: 0, missing: 0 };
    }
    query.fileId = options.fileId ?? { $in: ownedNodes.map((n) => n._id) };
  } else if (options.fileId) {
    query.fileId = options.fileId;
  }
  if (options.bucketId) query["copies.bucketId"] = options.bucketId;

  const chunks = await chunksCol
    .find(query)
    .limit(options.limit || 500)
    .toArray();

  let scanned = 0;
  let healthy = 0;
  let corrupt = 0;
  let missing = 0;

  for (const chunk of chunks) {
    const node = await nodesCol.findOne({ _id: chunk.fileId });
    if (!node || !node.crypto) continue;
    if (options.ownerId && !node.ownerId.equals(options.ownerId)) continue;

    let dek: Buffer | null = null;
    try {
      dek = unwrapDek(
        {
          iv: node.crypto.wrappedDek.iv,
          ct: node.crypto.wrappedDek.ct,
          tag: node.crypto.wrappedDek.tag,
          kekVersion: node.crypto.kekVersion,
        },
        node._id.toString()
      );
    } catch {
      continue;
    }

    let modifiedCopies = false;

    for (let i = 0; i < chunk.copies.length; i++) {
      const copy = chunk.copies[i];
      if (options.bucketId && !copy.bucketId.equals(options.bucketId)) {
        continue;
      }

      scanned++;
      const bucket = await bucketsCol.findOne({ _id: copy.bucketId });
      if (!bucket) {
        copy.state = "missing";
        missing++;
        modifiedCopies = true;
        continue;
      }

      let storedBuffer: Buffer;
      try {
        storedBuffer = await store.get(
          {
            _id: bucket._id.toString(),
            cloudAccountId: bucket.cloudAccountId,
            bucketName: bucket.bucketName,
            endpoint: bucket.endpoint,
            credsEnc: bucket.credsEnc,
          },
          copy.objectKey
        );
      } catch (err: any) {
        const isNotFound =
          err?.name === "NoSuchKey" ||
          err?.$metadata?.httpStatusCode === 404 ||
          err?.code === "ENOENT";
        if (isNotFound) {
          copy.state = "missing";
          missing++;
          modifiedCopies = true;
          clusterBus.emitClusterEvent({
            type: "chunk.corrupt",
            data: {
              fileId: chunk.fileId.toString(),
              ownerId: node.ownerId.toString(),
              index: chunk.index,
              slot: copy.slot,
            },
          });
        } else {
          // Transient network or connection issue: do not mark chunk permanently corrupt!
          console.warn(`[scanStorage] Transient error accessing chunk ${chunk.index} on bucket ${bucket.bucketName}:`, err?.message || err);
        }
        continue;
      }

      const sha256Hex = crypto.createHash("sha256").update(storedBuffer).digest("hex");
      if (sha256Hex !== copy.sha256) {
        copy.state = "corrupt";
        corrupt++;
        modifiedCopies = true;
        clusterBus.emitClusterEvent({
          type: "chunk.corrupt",
          data: {
            fileId: chunk.fileId.toString(),
            ownerId: node.ownerId.toString(),
            index: chunk.index,
            slot: copy.slot,
          },
        });
        continue;
      }

      try {
        // Verify GCM tag
        decryptChunk(dek, node._id.toString(), chunk.index, node.chunkCount, storedBuffer);
        const wasDamaged = copy.state !== "ok";
        copy.state = "ok";
        copy.verifiedAt = new Date();
        healthy++;
        modifiedCopies = true; // Crucial: Always persist healthy verification to database
        if (wasDamaged) {
          clusterBus.emitClusterEvent({
            type: "chunk.healed",
            data: {
              fileId: chunk.fileId.toString(),
              ownerId: node.ownerId.toString(),
              index: chunk.index,
              slot: copy.slot,
            },
          });
        }
      } catch (err) {
        copy.state = "corrupt";
        corrupt++;
        modifiedCopies = true;
        clusterBus.emitClusterEvent({
          type: "chunk.corrupt",
          data: {
            fileId: chunk.fileId.toString(),
            ownerId: node.ownerId.toString(),
            index: chunk.index,
            slot: copy.slot,
          },
        });
      }
    }

    if (modifiedCopies) {
      await chunksCol.updateOne({ _id: chunk._id }, { $set: { copies: chunk.copies } });

      // Synchronize file node overall health
      const allFileChunks = await chunksCol.find({ fileId: chunk.fileId, kind: "data" }).toArray();
      let hasDegraded = false;
      let hasLost = false;
      for (const fc of allFileChunks) {
        const okCopies = fc.copies.filter((c) => c.state === "ok").length;
        if (okCopies === 0) hasLost = true;
        else if (okCopies < fc.copies.length) hasDegraded = true;
      }
      const targetHealth = hasLost ? "lost" : hasDegraded ? "degraded" : "ok";
      if (node.health !== targetHealth) {
        await nodesCol.updateOne({ _id: node._id }, { $set: { health: targetHealth, updatedAt: new Date() } });
      }
    }
  }

  return { scanned, healthy, corrupt, missing };
}

export async function healStorage(options: {
  fileId?: ObjectId;
  ownerId?: ObjectId;
} = {}): Promise<HealResult> {
  const chunksCol = await collections.chunks();
  const bucketsCol = await collections.buckets();
  const nodesCol = await collections.nodes();
  const store = getChunkStore();

  const query: any = {
    kind: "data",
    "copies.state": { $in: ["corrupt", "missing"] },
  };
  if (options.ownerId) {
    const ownedNodes = await nodesCol
      .find({
        ownerId: options.ownerId,
        ...(options.fileId ? { _id: options.fileId } : {}),
      })
      .project({ _id: 1 })
      .toArray();
    if (ownedNodes.length === 0) {
      return { attempted: 0, healed: 0, failed: 0 };
    }
    query.fileId = options.fileId ?? { $in: ownedNodes.map((n) => n._id) };
  } else if (options.fileId) {
    query.fileId = options.fileId;
  }

  const damagedChunks = await chunksCol.find(query).toArray();

  let attempted = 0;
  let healed = 0;
  let failed = 0;

  for (const chunk of damagedChunks) {
    if (options.ownerId) {
      const ownerCheck = await nodesCol.findOne(
        { _id: chunk.fileId, ownerId: options.ownerId },
        { projection: { _id: 1 } }
      );
      if (!ownerCheck) continue;
    }
    attempted++;
    // Look for a healthy replica copy
    const healthyCopy = chunk.copies.find((c) => c.state === "ok");
    if (!healthyCopy) {
      // No good copy available! Mark file degraded/lost
      failed++;
      await nodesCol.updateOne(
        { _id: chunk.fileId },
        { $set: { health: "lost", updatedAt: new Date() } }
      );

      // Email owner
      const node = await nodesCol.findOne({ _id: chunk.fileId });
      if (node) {
        const usersCol = await collections.users();
        const owner = await usersCol.findOne({ _id: node.ownerId });
        if (owner) {
          await enqueueEmail(owner.email, "security_alert", {
            title: "File Health Alert: Permanent Data Degradation",
            message: `File "${node.name}" suffered unrecoverable chunk corruption across available storage locations.`,
            ip: "Storage Cluster",
            time: new Date().toUTCString(),
          });
        }
      }
      continue;
    }

    const healthyBucket = await bucketsCol.findOne({ _id: healthyCopy.bucketId });
    if (!healthyBucket) {
      failed++;
      continue;
    }

    try {
      const goodBuffer = await store.get({
        _id: healthyBucket._id.toString(),
        cloudAccountId: healthyBucket.cloudAccountId,
        bucketName: healthyBucket.bucketName,
        endpoint: healthyBucket.endpoint,
        credsEnc: healthyBucket.credsEnc,
      }, healthyCopy.objectKey);

      // Reserve new location on a different bucket / account
      const node = await nodesCol.findOne({ _id: chunk.fileId });
      const reservation = await reserveChunkStorage(chunk.cipherSize, {
        ownerId: node?.ownerId,
        fileId: chunk.fileId.toString(),
        chunkIndex: chunk.index,
        excludeBucketIds: [healthyBucket._id.toString()],
        excludeAccountIds: [healthyBucket.cloudAccountId],
      });

      const newObjectKey = `v1/${crypto.randomBytes(16).toString("hex")}`;
      await store.put(
        {
          _id: reservation.bucket._id.toString(),
          cloudAccountId: reservation.bucket.cloudAccountId,
          bucketName: reservation.bucket.bucketName,
          endpoint: reservation.bucket.endpoint,
          credsEnc: reservation.bucket.credsEnc,
        },
        newObjectKey,
        goodBuffer
      );
      await commitChunkStorage(reservation.bucket._id, chunk.cipherSize);

      const newCopy: ChunkCopy = {
        bucketId: reservation.bucket._id,
        objectKey: newObjectKey,
        slot: reservation.slot,
        role: "primary",
        sha256: healthyCopy.sha256,
        state: "ok",
        verifiedAt: new Date(),
      };

      // Replace damaged copies
      const validCopies = chunk.copies.filter((c) => c.state === "ok");
      validCopies.push(newCopy);

      await chunksCol.updateOne({ _id: chunk._id }, { $set: { copies: validCopies } });

      clusterBus.emitClusterEvent({
        type: "chunk.healed",
        data: {
          fileId: chunk.fileId.toString(),
          ownerId: node?.ownerId?.toString(),
          index: chunk.index,
          newSlot: reservation.slot,
        },
      });

      healed++;
    } catch {
      failed++;
    }
  }

  return { attempted, healed, failed };
}

export async function replicateNode(nodeId: ObjectId, ownerId: ObjectId): Promise<void> {
  const nodesCol = await collections.nodes();
  const node = await nodesCol.findOne({ _id: nodeId, ownerId, status: "ready" });
  if (!node || !node.crypto) {
    throw new NotFoundError("File not found");
  }

  if (node.protection === "replicated") {
    return; // Already replicated
  }

  const chunksCol = await collections.chunks();
  const chunks = await chunksCol.find({ fileId: nodeId, kind: "data" }).sort({ index: 1 }).toArray();

  const store = getChunkStore();
  const bucketsCol = await collections.buckets();

  for (const chunk of chunks) {
    const primary = chunk.copies.find((c) => c.role === "primary") || chunk.copies[0];
    if (!primary) continue;

    const primaryBucket = await bucketsCol.findOne({ _id: primary.bucketId });
    if (!primaryBucket) continue;

    // Read stored cipher buffer
    const cipherBuffer = await store.get({
      _id: primaryBucket._id.toString(),
      cloudAccountId: primaryBucket.cloudAccountId,
      bucketName: primaryBucket.bucketName,
      endpoint: primaryBucket.endpoint,
      credsEnc: primaryBucket.credsEnc,
    }, primary.objectKey);

    // Reserve replica in a DIFFERENT account
    const reservation = await reserveChunkStorage(chunk.cipherSize, {
      ownerId,
      fileId: nodeId.toString(),
      chunkIndex: chunk.index,
      totalChunks: node.chunkCount,
      role: "replica",
      excludeBucketIds: [primaryBucket._id.toString()],
      excludeAccountIds: [primaryBucket.cloudAccountId],
    });

    const replicaKey = `v1/${crypto.randomBytes(16).toString("hex")}`;
    await store.put(
      {
        _id: reservation.bucket._id.toString(),
        cloudAccountId: reservation.bucket.cloudAccountId,
        bucketName: reservation.bucket.bucketName,
        endpoint: reservation.bucket.endpoint,
        credsEnc: reservation.bucket.credsEnc,
      },
      replicaKey,
      cipherBuffer
    );
    await commitChunkStorage(reservation.bucket._id, chunk.cipherSize);

    const replicaCopy: ChunkCopy = {
      bucketId: reservation.bucket._id,
      objectKey: replicaKey,
      slot: reservation.slot,
      role: "replica",
      sha256: primary.sha256,
      state: "ok",
      verifiedAt: new Date(),
    };

    await chunksCol.updateOne(
      { _id: chunk._id },
      { $push: { copies: replicaCopy } }
    );
  }

  await nodesCol.updateOne(
    { _id: nodeId },
    { $set: { protection: "replicated", updatedAt: new Date() } }
  );
}
