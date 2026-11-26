import { NextRequest } from "next/server";
import { collections } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { env } from "@/lib/env";
import { reconcileClusterStorage } from "@/lib/storage/allocator";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req, { touchMinIntervalMs: 30_000 });
    if (!auth) throw new UnauthorizedError("Not authenticated");

    const url = new URL(req.url);
    if (url.searchParams.get("reconcile") === "1") {
      await reconcileClusterStorage();
    }

    const bucketsCol = await collections.buckets();
    const isSystemAdmin = auth.user.role === "admin" || auth.user.role === "owner";

    const nodesCol = await collections.nodes();
    const userNodes = await nodesCol
      .find({ ownerId: auth.user._id })
      .project({ _id: 1, name: 1 })
      .toArray();

    const userNodeMap = new Map<string, string>();
    const userNodeIds: any[] = [];
    for (const un of userNodes) {
      userNodeMap.set(un._id.toString(), un.name);
      userNodeIds.push(un._id);
    }

    const chunksCol = await collections.chunks();
    const allChunks = isSystemAdmin
      ? await chunksCol.find({ kind: "data" }).toArray()
      : userNodeIds.length > 0
      ? await chunksCol.find({ kind: "data", fileId: { $in: userNodeIds } }).toArray()
      : [];

    const userUsedBucketIds = new Set<string>();
    if (!isSystemAdmin) {
      for (const chunk of allChunks) {
        for (const copy of chunk.copies) {
          userUsedBucketIds.add(copy.bucketId.toString());
        }
      }
    }

    const query: any = isSystemAdmin
      ? {}
      : {
          $or: [
            { ownerId: auth.user._id },
            ...(userUsedBucketIds.size > 0
              ? [{
                  ownerId: { $in: [null, undefined] as any },
                }]
              : []),
          ],
        };

    const rawBuckets = await bucketsCol.find(query).sort({ createdAt: 1 }).toArray();
    const buckets = isSystemAdmin
      ? rawBuckets
      : rawBuckets.filter(
          (b) =>
            (b.ownerId && b.ownerId.equals(auth.user._id)) ||
            userUsedBucketIds.has(b._id.toString())
        );

    const chunkSize = env.CHUNK_SIZE_BYTES;

    const formattedBuckets = buckets.map((bucket) => {
      const totalSlots = Math.floor(bucket.capacityBytes / chunkSize);
      const isOwnedByCaller = Boolean(bucket.ownerId && bucket.ownerId.equals(auth.user._id));
      const occupied: Array<{
        slot: number;
        state: string;
        role: string;
        mine?: { fileId: string; name: string; index: number };
      }> = [];

      for (const chunk of allChunks) {
        for (const copy of chunk.copies) {
          if (copy.bucketId.equals(bucket._id)) {
            const isMine = userNodeMap.has(chunk.fileId.toString());
            occupied.push({
              slot: copy.slot,
              state: copy.state,
              role: copy.role,
              mine: isMine
                ? {
                    fileId: chunk.fileId.toString(),
                    name: userNodeMap.get(chunk.fileId.toString())!,
                    index: chunk.index,
                  }
                : undefined,
            });
          }
        }
      }

      return {
        id: bucket._id.toString(),
        label: isSystemAdmin || isOwnedByCaller ? bucket.label : "Shared Cluster",
        cloudAccountId: isSystemAdmin || isOwnedByCaller ? bucket.cloudAccountId : "Cluster",
        cloudAccountAlias: isSystemAdmin || isOwnedByCaller ? bucket.cloudAccountAlias : "Shared Storage",
        capacityBytes: bucket.capacityBytes,
        usedBytes: isSystemAdmin || isOwnedByCaller ? bucket.usedBytes : 0,
        reservedBytes: isSystemAdmin || isOwnedByCaller ? bucket.reservedBytes : 0,
        status: bucket.status,
        totalSlots,
        occupied,
      };
    });

    return okResponse({ buckets: formattedBuckets });
  } catch (err) {
    return errorResponse(err);
  }
}
