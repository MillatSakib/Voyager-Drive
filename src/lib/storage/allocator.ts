import { ObjectId } from "mongodb";
import { collections, BucketDoc } from "../db";
import { env } from "../env";
import { InsufficientCapacityError } from "../http";

export interface AllocationContext {
  ownerId?: ObjectId;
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

  if (ctx.ownerId) {
    const usersCol = await collections.users();
    const user = await usersCol.findOne({ _id: ctx.ownerId });
    const isSystemAdmin = user && (user.role === "owner" || user.role === "admin");

    if (isSystemAdmin) {
      query.$or = [
        { ownerId: ctx.ownerId },
        { ownerId: { $exists: false } },
        { ownerId: null },
      ];
    } else {
      const userBuckets = await bucketsCol.find({ ...query, ownerId: ctx.ownerId }).toArray();
      if (userBuckets.length > 0) {
        query.ownerId = ctx.ownerId;
      } else {
        query.$or = [{ ownerId: { $exists: false } }, { ownerId: null }];
      }
    }
  }

  const activeBuckets = await bucketsCol.find(query).toArray();
  if (!activeBuckets || activeBuckets.length === 0) {
    throw new InsufficientCapacityError(
      "No active storage buckets connected to your account. Please add a Cloudflare R2 bucket first."
    );
  }

  // Filter candidates having sufficient space
  let candidates = activeBuckets.filter(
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
      },
      { returnDocument: "after" }
    );

    if (updated) {
      // Allocate stable slot for sector map
      let slot = 0;
      if (updated.freeSlots && updated.freeSlots.length > 0) {
        // Pop from freeSlots
        const popped = await bucketsCol.findOneAndUpdate(
          { _id: candidate._id, "freeSlots.0": { $exists: true } },
          { $pop: { freeSlots: -1 } },
          { returnDocument: "before" }
        );
        slot = popped?.freeSlots?.[0] ?? updated.nextSlot;
      } else {
        // Increment nextSlot
        const slotUpdate = await bucketsCol.findOneAndUpdate(
          { _id: candidate._id },
          { $inc: { nextSlot: 1 } },
          { returnDocument: "before" }
        );
        slot = slotUpdate?.nextSlot ?? 0;
      }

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
  await bucketsCol.updateOne(
    { _id: bucketId },
    {
      $inc: {
        reservedBytes: -cipherSize,
        usedBytes: cipherSize,
      },
    }
  );
  // Guarantee reservedBytes never stays negative
  await bucketsCol.updateOne(
    { _id: bucketId, reservedBytes: { $lt: 0 } },
    { $set: { reservedBytes: 0 } }
  );
}

export async function releaseChunkStorage(
  bucketId: ObjectId,
  cipherSize: number,
  slot?: number
): Promise<void> {
  const bucketsCol = await collections.buckets();
  const update: any = {
    $inc: { reservedBytes: -cipherSize },
  };
  if (slot !== undefined) {
    update.$push = { freeSlots: slot };
  }
  await bucketsCol.updateOne({ _id: bucketId }, update);
  // Guarantee reservedBytes never stays negative
  await bucketsCol.updateOne(
    { _id: bucketId, reservedBytes: { $lt: 0 } },
    { $set: { reservedBytes: 0 } }
  );
}

export async function freeCommittedChunkStorage(
  bucketId: ObjectId,
  cipherSize: number,
  slot?: number
): Promise<void> {
  const bucketsCol = await collections.buckets();
  const update: any = {
    $inc: { usedBytes: -cipherSize },
  };
  if (slot !== undefined) {
    update.$push = { freeSlots: slot };
  }
  await bucketsCol.updateOne({ _id: bucketId }, update);
  // Guarantee usedBytes never stays negative
  await bucketsCol.updateOne(
    { _id: bucketId, usedBytes: { $lt: 0 } },
    { $set: { usedBytes: 0 } }
  );
}

export async function reconcileClusterStorage(): Promise<void> {
  try {
    const chunksCol = await collections.chunks();
    const bucketsCol = await collections.buckets();

    const allChunks = await chunksCol.find({ kind: "data" }).toArray();
    const bucketUsage = new Map<string, number>();

    for (const chunk of allChunks) {
      for (const copy of chunk.copies) {
        if (copy.state === "ok") {
          const bId = copy.bucketId.toString();
          bucketUsage.set(bId, (bucketUsage.get(bId) || 0) + (chunk.cipherSize || 0));
        }
      }
    }

    const buckets = await bucketsCol.find({}).toArray();
    for (const b of buckets) {
      const actualUsed = bucketUsage.get(b._id.toString()) || 0;
      const cleanReserved = Math.max(0, b.reservedBytes || 0);
      if (b.usedBytes !== actualUsed || b.reservedBytes !== cleanReserved) {
        await bucketsCol.updateOne(
          { _id: b._id },
          { $set: { usedBytes: actualUsed, reservedBytes: cleanReserved } }
        );
      }
    }
  } catch {}
}
