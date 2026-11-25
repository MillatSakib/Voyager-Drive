import crypto from "crypto";
import { ObjectId } from "mongodb";
import { collections, ChunkDoc, ChunkCopy, NodeDoc, BucketDoc } from "../db";
import { getChunkStore } from "./index";
import {
  reserveChunkStorage,
  commitChunkStorage,
  releaseChunkStorage,
  ReservedAllocation,
} from "./allocator";
import {
  deleteStoredCopyOrQueueOrphan,
  isMissingObjectError,
  toBucketRef,
} from "./cleanup";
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
    if (!node || !node.crypto || node.status !== "ready") continue;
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

    const updatedStates: Array<{
      objectKey: string;
      state: ChunkCopy["state"];
      verifiedAt?: Date;
    }> = [];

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
        updatedStates.push({ objectKey: copy.objectKey, state: "missing" });
        continue;
      }

      let storedBuffer: Buffer;
      try {
        storedBuffer = await store.get(toBucketRef(bucket), copy.objectKey);
      } catch (err: unknown) {
        if (isMissingObjectError(err)) {
          copy.state = "missing";
          missing++;
          updatedStates.push({ objectKey: copy.objectKey, state: "missing" });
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
          console.warn(
            `[scanStorage] Transient error accessing chunk ${chunk.index} on bucket ${bucket.bucketName}:`,
            (err as Error)?.message || err
          );
        }
        continue;
      }

      const sha256Hex = crypto.createHash("sha256").update(storedBuffer).digest("hex");
      if (sha256Hex !== copy.sha256) {
        copy.state = "corrupt";
        corrupt++;
        updatedStates.push({ objectKey: copy.objectKey, state: "corrupt" });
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
        updatedStates.push({
          objectKey: copy.objectKey,
          state: "ok",
          verifiedAt: copy.verifiedAt,
        });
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
      } catch {
        copy.state = "corrupt";
        corrupt++;
        updatedStates.push({ objectKey: copy.objectKey, state: "corrupt" });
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

    if (updatedStates.length > 0) {
      // Update each copy positionally by objectKey so concurrent replicateNode $push is preserved
      for (const st of updatedStates) {
        await chunksCol.updateOne(
          { _id: chunk._id, "copies.objectKey": st.objectKey },
          {
            $set: {
              "copies.$.state": st.state,
              ...(st.verifiedAt ? { "copies.$.verifiedAt": st.verifiedAt } : {}),
            },
          }
        );
      }

      // Synchronize file node overall health if node is still ready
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
        await nodesCol.updateOne(
          { _id: node._id, status: "ready" },
          { $set: { health: targetHealth, updatedAt: new Date() } }
        );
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

  const healedFileIds = new Set<string>();

  for (const chunk of damagedChunks) {
    const node = await nodesCol.findOne({ _id: chunk.fileId, status: "ready" });
    if (!node || !node.crypto) continue;
    if (options.ownerId && !node.ownerId.equals(options.ownerId)) continue;

    attempted++;
    // Look for a healthy replica copy
    const healthyCopy = chunk.copies.find((c) => c.state === "ok");
    if (!healthyCopy) {
      failed++;
      const hadAlertLoss = node.health !== "lost";
      await nodesCol.updateOne(
        { _id: chunk.fileId, status: "ready" },
        { $set: { health: "lost", updatedAt: new Date() } }
      );

      if (hadAlertLoss) {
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

    let reservation: ReservedAllocation | null = null;
    let committed = false;
    let newObjectKey = "";
    try {
      const goodBuffer = await store.get(toBucketRef(healthyBucket), healthyCopy.objectKey);
      const actualSha = crypto.createHash("sha256").update(goodBuffer).digest("hex");
      if (actualSha !== healthyCopy.sha256) {
        throw new Error("Source copy integrity check failed");
      }

      // Reserve new location on a different bucket / account
      reservation = await reserveChunkStorage(chunk.cipherSize, {
        ownerId: node.ownerId,
        fileId: chunk.fileId.toString(),
        chunkIndex: chunk.index,
        excludeBucketIds: [healthyBucket._id.toString()],
        excludeAccountIds: [healthyBucket.cloudAccountId],
      });

      newObjectKey = `v1/${crypto.randomBytes(16).toString("hex")}`;
      await store.put(toBucketRef(reservation.bucket), newObjectKey, goodBuffer);
      await commitChunkStorage(reservation.bucket._id, chunk.cipherSize);
      committed = true;

      // Guard against file being purged while heal I/O was running
      const stillReadyNode = await nodesCol.findOne(
        { _id: chunk.fileId, status: "ready" },
        { projection: { _id: 1 } }
      );
      if (!stillReadyNode) {
        throw new Error("Target file deleted during heal");
      }

      const damagedCopies = chunk.copies.filter((c) => c.state !== "ok");
      const validCopies = chunk.copies.filter((c) => c.state === "ok");
      const newRole: ChunkCopy["role"] =
        damagedCopies.some((c) => c.role === "primary") && healthyCopy.role !== "primary"
          ? "primary"
          : damagedCopies.every((c) => c.role === "replica")
            ? "replica"
            : "primary";

      const newCopy: ChunkCopy = {
        bucketId: reservation.bucket._id,
        objectKey: newObjectKey,
        slot: reservation.slot,
        role: newRole,
        sha256: healthyCopy.sha256,
        state: "ok",
        verifiedAt: new Date(),
      };

      const validWithNew = [...validCopies, newCopy];
      const upd = await chunksCol.updateOne(
        { _id: chunk._id },
        { $set: { copies: validWithNew } }
      );
      if (upd.matchedCount === 0) {
        throw new Error("Chunk document deleted during heal");
      }

      for (const badCopy of damagedCopies) {
        await deleteStoredCopyOrQueueOrphan({
          bucketId: badCopy.bucketId,
          objectKey: badCopy.objectKey,
          cipherSize: chunk.cipherSize,
          slot: badCopy.slot,
        });
      }

      clusterBus.emitClusterEvent({
        type: "chunk.healed",
        data: {
          fileId: chunk.fileId.toString(),
          ownerId: node.ownerId.toString(),
          index: chunk.index,
          newSlot: reservation.slot,
        },
      });

      healedFileIds.add(chunk.fileId.toString());
      healed++;
    } catch {
      if (reservation && committed && newObjectKey) {
        await deleteStoredCopyOrQueueOrphan({
          bucketId: reservation.bucket._id,
          objectKey: newObjectKey,
          cipherSize: chunk.cipherSize,
          slot: reservation.slot,
        });
      } else if (reservation && !committed) {
        await releaseChunkStorage(reservation.bucket._id, chunk.cipherSize, reservation.slot).catch(
          () => {}
        );
      }
      failed++;
    }
  }

  // Restore node.health back to "ok" (or "degraded") for files whose damaged chunks were healed
  for (const fId of healedFileIds) {
    const fileObjectId = new ObjectId(fId);
    const fileChunks = await chunksCol.find({ fileId: fileObjectId, kind: "data" }).toArray();
    let hasDegraded = false;
    let hasLost = false;
    for (const fc of fileChunks) {
      const okCopies = fc.copies.filter((c) => c.state === "ok").length;
      if (okCopies === 0) hasLost = true;
      else if (okCopies < fc.copies.length) hasDegraded = true;
    }
    const nextHealth = hasLost ? "lost" : hasDegraded ? "degraded" : "ok";
    await nodesCol.updateOne(
      { _id: fileObjectId, status: "ready" },
      { $set: { health: nextHealth, updatedAt: new Date() } }
    );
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

  const createdReplicas: Array<{ chunkId: ObjectId; copy: ChunkCopy; cipherSize: number }> = [];

  try {
    for (const chunk of chunks) {
      if (chunk.copies.length >= 2) continue;

      const primary = chunk.copies.find((c) => c.role === "primary" && c.state === "ok") || chunk.copies[0];
      if (!primary) {
        throw new Error(`Chunk ${chunk.index} has no primary copy to replicate`);
      }

      const primaryBucket = await bucketsCol.findOne({ _id: primary.bucketId });
      if (!primaryBucket) {
        throw new Error(`Primary bucket for chunk ${chunk.index} missing`);
      }

      const cipherBuffer = await store.get(toBucketRef(primaryBucket), primary.objectKey);

      let reservation: ReservedAllocation | null = null;
      let committed = false;
      let replicaKey = "";
      try {
        reservation = await reserveChunkStorage(chunk.cipherSize, {
          ownerId,
          fileId: nodeId.toString(),
          chunkIndex: chunk.index,
          totalChunks: node.chunkCount,
          role: "replica",
          excludeBucketIds: [primaryBucket._id.toString()],
          excludeAccountIds: [primaryBucket.cloudAccountId],
        });

        replicaKey = `v1/${crypto.randomBytes(16).toString("hex")}`;
        await store.put(toBucketRef(reservation.bucket), replicaKey, cipherBuffer);
        await commitChunkStorage(reservation.bucket._id, chunk.cipherSize);
        committed = true;

        const stillReady = await nodesCol.findOne(
          { _id: nodeId, ownerId, status: "ready" },
          { projection: { _id: 1 } }
        );
        if (!stillReady) {
          throw new NotFoundError("File deleted during replication");
        }

        const replicaCopy: ChunkCopy = {
          bucketId: reservation.bucket._id,
          objectKey: replicaKey,
          slot: reservation.slot,
          role: "replica",
          sha256: primary.sha256,
          state: "ok",
          verifiedAt: new Date(),
        };

        const updRes = await chunksCol.updateOne(
          { _id: chunk._id, "copies.1": { $exists: false } },
          { $push: { copies: replicaCopy } }
        );
        if (updRes.matchedCount === 0) {
          // Either concurrently replicated by another request or chunk was deleted during purge
          await deleteStoredCopyOrQueueOrphan({
            bucketId: reservation.bucket._id,
            objectKey: replicaKey,
            cipherSize: chunk.cipherSize,
            slot: reservation.slot,
          });
          const existingNow = await chunksCol.findOne({ _id: chunk._id }, { projection: { _id: 1 } });
          if (!existingNow) {
            throw new NotFoundError("Chunk deleted during replication");
          }
          continue;
        }

        createdReplicas.push({ chunkId: chunk._id, copy: replicaCopy, cipherSize: chunk.cipherSize });
      } catch (chunkErr) {
        if (reservation && committed && replicaKey) {
          await deleteStoredCopyOrQueueOrphan({
            bucketId: reservation.bucket._id,
            objectKey: replicaKey,
            cipherSize: chunk.cipherSize,
            slot: reservation.slot,
          });
        } else if (reservation && !committed) {
          await releaseChunkStorage(reservation.bucket._id, chunk.cipherSize, reservation.slot).catch(
            () => {}
          );
        }
        throw chunkErr;
      }
    }

    const finRes = await nodesCol.updateOne(
      { _id: nodeId, ownerId, status: "ready" },
      { $set: { protection: "replicated", updatedAt: new Date() } }
    );
    if (finRes.matchedCount === 0) {
      throw new NotFoundError("File deleted before replication finalized");
    }
  } catch (err) {
    // Roll back any partial replica objects created before failure
    for (const rep of createdReplicas.reverse()) {
      await chunksCol
        .updateOne({ _id: rep.chunkId }, { $pull: { copies: { objectKey: rep.copy.objectKey } } })
        .catch(() => {});
      await deleteStoredCopyOrQueueOrphan({
        bucketId: rep.copy.bucketId,
        objectKey: rep.copy.objectKey,
        cipherSize: rep.cipherSize,
        slot: rep.copy.slot,
      });
    }
    throw err;
  }
}
