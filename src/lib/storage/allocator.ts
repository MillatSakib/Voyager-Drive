import { ObjectId } from "mongodb";
import { collections, BucketDoc, UserDoc } from "../db";
import { env } from "../env";
import { InsufficientCapacityError } from "../http";

export interface AllocationContext {
  ownerId?: ObjectId;
  ownerRole?: UserDoc["role"];
  fileId?: string;
  chunkIndex?: number;
  totalChunks?: number;
  role?: "primary" | "replica";
  excludeBucketIds?: string[];
  excludeAccountIds?: string[];
}

export interface ReservedAllocation {
  bucket: BucketDoc;
  slot: number;
}

async function incrementNextSlot(
  bucketsCol: Awaited<ReturnType<typeof collections.buckets>>,
  bucketId: ObjectId
): Promise<number> {
  const slotUpdate = await bucketsCol.findOneAndUpdate(
    { _id: bucketId },
    { $inc: { nextSlot: 1 } },
    { returnDocument: "before" }
  );
  return slotUpdate?.nextSlot ?? 0;
}

export async function reserveChunkStorage(
  cipherSize: number,
  ctx: AllocationContext = {}
): Promise<ReservedAllocation> {
  const bucketsCol = await collections.buckets();

  // Find active buckets (isolated to owner if ownerId is provided)
  const query: any = { status: "active" };
  if (ctx.excludeBucketIds && ctx.excludeBucketIds.length > 0) {
    query._id = { $nin: ctx.excludeBucketIds.map((id) => new ObjectId(id)) };
  }

  let activeBuckets: BucketDoc[];
  if (ctx.ownerId) {
    let isSystemAdmin = false;
    if (ctx.ownerRole) {
      isSystemAdmin = ctx.ownerRole === "owner" || ctx.ownerRole === "admin";
    } else {
      const usersCol = await collections.users();
      const user = await usersCol.findOne({ _id: ctx.ownerId }, { projection: { role: 1 } });
      isSystemAdmin = Boolean(user && (user.role === "owner" || user.role === "admin"));
    }

    query.$or = [
      { ownerId: ctx.ownerId },
      { ownerId: { $exists: false } },
      { ownerId: null },
    ];
    const allMatching = await bucketsCol.find(query).toArray();
    if (isSystemAdmin) {
      activeBuckets = allMatching;
    } else {
      const userBuckets = allMatching.filter((b) => b.ownerId?.equals(ctx.ownerId!));
      activeBuckets = userBuckets.length > 0 ? userBuckets : allMatching.filter((b) => !b.ownerId);
    }
  } else {
    activeBuckets = await bucketsCol.find(query).toArray();
  }

  if (!activeBuckets || activeBuckets.length === 0) {
    throw new InsufficientCapacityError(
      "No active storage buckets connected to your account. Please add a Cloudflare R2 bucket first."
    );
  }

  // Filter candidates having sufficient space
  const candidates = activeBuckets.filter(
    (b) => b.usedBytes + b.reservedBytes + cipherSize <= b.capacityBytes
  );

  if (candidates.length === 0) {
    throw new InsufficientCapacityError("Insufficient capacity across all active storage buckets");
  }

  // Strategy ordering
  if (env.ALLOCATION_STRATEGY === "scatter") {
    // Sort preferring different cloudAccountId if provided
    candidates.sort((a, b) => {
      const aExcludedAccount = ctx.excludeAccountIds?.includes(a.cloudAccountId) ? 1 : 0;
      const bExcludedAccount = ctx.excludeAccountIds?.includes(b.cloudAccountId) ? 1 : 0;
      if (aExcludedAccount !== bExcludedAccount) {
        return aExcludedAccount - bExcludedAccount; // 0 (not excluded) comes first
      }

      // Weight by free space ratio
      const aRatio = (a.capacityBytes - (a.usedBytes + a.reservedBytes)) / a.capacityBytes;
      const bRatio = (b.capacityBytes - (b.usedBytes + b.reservedBytes)) / b.capacityBytes;
      // Small random jitter for tiebreak
      return bRatio - aRatio + (Math.random() - 0.5) * 0.1;
    });
  }

  // Attempt atomic reservation sequentially through ordered candidates
  for (const candidate of candidates) {
    // Fast single-round-trip path when freeSlots is empty (common case during uploads)
    if (!candidate.freeSlots || candidate.freeSlots.length === 0) {
      const reservedAt = new Date();
      const before = await bucketsCol.findOneAndUpdate(
        {
          _id: candidate._id,
          status: "active",
          $expr: {
            $lte: [{ $add: ["$usedBytes", "$reservedBytes", cipherSize] }, "$capacityBytes"],
          },
        },
        {
          $inc: { reservedBytes: cipherSize, nextSlot: 1 },
          $set: { lastReservedAt: reservedAt },
        },
        { returnDocument: "before" }
      );

      if (before) {
        return {
          bucket: {
            ...before,
            reservedBytes: before.reservedBytes + cipherSize,
            nextSlot: (before.nextSlot ?? 0) + 1,
            lastReservedAt: reservedAt,
          },
          slot: before.nextSlot ?? 0,
        };
      }
      continue;
    }

    const updated = await bucketsCol.findOneAndUpdate(
      {
        _id: candidate._id,
        status: "active",
        $expr: {
          $lte: [{ $add: ["$usedBytes", "$reservedBytes", cipherSize] }, "$capacityBytes"],
        },
      },
      {
        $inc: { reservedBytes: cipherSize },
        $set: { lastReservedAt: new Date() },
      },
      { returnDocument: "after" }
    );

    if (updated) {
      // Allocate stable slot atomically: prefer popping freeSlots, fall back to atomic $inc nextSlot
      const popped = await bucketsCol.findOneAndUpdate(
        { _id: candidate._id, "freeSlots.0": { $exists: true } },
        { $pop: { freeSlots: -1 } },
        { returnDocument: "before" }
      );
      const slot =
        popped?.freeSlots && popped.freeSlots.length > 0
          ? popped.freeSlots[0]
          : await incrementNextSlot(bucketsCol, candidate._id);

      return {
        bucket: updated,
        slot,
      };
    }
  }

  throw new InsufficientCapacityError("Failed to reserve storage space in active buckets");
}

export async function commitChunkStorage(bucketId: ObjectId, cipherSize: number): Promise<void> {
  const bucketsCol = await collections.buckets();
  await bucketsCol.updateOne({ _id: bucketId }, [
    {
      $set: {
        reservedBytes: {
          $max: [0, { $subtract: [{ $ifNull: ["$reservedBytes", 0] }, cipherSize] }],
        },
        usedBytes: {
          $max: [0, { $add: [{ $ifNull: ["$usedBytes", 0] }, cipherSize] }],
        },
      },
    },
  ]);
}

export async function releaseChunkStorage(
  bucketId: ObjectId,
  cipherSize: number,
  slot?: number
): Promise<void> {
  const bucketsCol = await collections.buckets();
  const setStage: Record<string, unknown> = {
    reservedBytes: {
      $max: [0, { $subtract: [{ $ifNull: ["$reservedBytes", 0] }, cipherSize] }],
    },
  };
  if (slot !== undefined) {
    setStage.freeSlots = { $setUnion: [{ $ifNull: ["$freeSlots", []] }, [slot]] };
  }
  await bucketsCol.updateOne({ _id: bucketId }, [{ $set: setStage }]);
}

export async function freeCommittedChunkStorageBatch(
  bucketId: ObjectId,
  totalCipherSize: number,
  slots: number[]
): Promise<void> {
  if (totalCipherSize <= 0 && slots.length === 0) return;
  const bucketsCol = await collections.buckets();
  const uniqueSlots = slots.length > 0 ? Array.from(new Set(slots)) : [];
  const setStage: Record<string, unknown> = {};
  if (totalCipherSize > 0) {
    setStage.usedBytes = {
      $max: [0, { $subtract: [{ $ifNull: ["$usedBytes", 0] }, totalCipherSize] }],
    };
  }
  if (uniqueSlots.length > 0) {
    setStage.freeSlots = { $setUnion: [{ $ifNull: ["$freeSlots", []] }, uniqueSlots] };
  }
  if (Object.keys(setStage).length > 0) {
    await bucketsCol.updateOne({ _id: bucketId }, [{ $set: setStage }]);
  }
}

export async function freeCommittedChunkStorage(
  bucketId: ObjectId,
  cipherSize: number,
  slot?: number
): Promise<void> {
  await freeCommittedChunkStorageBatch(bucketId, cipherSize, slot !== undefined ? [slot] : []);
}

export async function reconcileClusterStorage(): Promise<void> {
  try {
    const chunksCol = await collections.chunks();
    const bucketsCol = await collections.buckets();

    // Aggregate physical non-missing copies (data + thumb) inside MongoDB without loading all chunks
    const usageAgg = await chunksCol
      .aggregate<{ _id: ObjectId; totalUsed: number }>([
        { $match: { kind: { $in: ["data", "thumb"] } } },
        { $unwind: "$copies" },
        { $match: { "copies.state": { $ne: "missing" } } },
        {
          $group: {
            _id: "$copies.bucketId",
            totalUsed: { $sum: { $ifNull: ["$cipherSize", 0] } },
          },
        },
      ])
      .toArray();

    const bucketUsage = new Map<string, number>();
    for (const row of usageAgg) {
      if (row._id) {
        bucketUsage.set(row._id.toString(), row.totalUsed || 0);
      }
    }

    const staleReserveCutoff = Date.now() - 5 * 60_000;
    const buckets = await bucketsCol.find({}).toArray();
    for (const b of buckets) {
      const actualUsed = bucketUsage.get(b._id.toString()) || 0;
      const lastReservedMs = b.lastReservedAt ? new Date(b.lastReservedAt).getTime() : 0;
      const isStaleReservation = (b.reservedBytes || 0) > 0 && lastReservedMs <= staleReserveCutoff;
      const cleanReserved = isStaleReservation ? 0 : Math.max(0, b.reservedBytes || 0);
      if (b.usedBytes !== actualUsed || b.reservedBytes !== cleanReserved) {
        // Optimistic guard prevents overwriting concurrent chunk commits/reservations
        await bucketsCol.updateOne(
          { _id: b._id, usedBytes: b.usedBytes, reservedBytes: b.reservedBytes },
          { $set: { usedBytes: actualUsed, reservedBytes: cleanReserved } }
        );
      }
    }
  } catch (err) {
    console.warn("reconcileClusterStorage failed:", err);
  }
}
