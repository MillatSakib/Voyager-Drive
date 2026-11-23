import { NextRequest } from "next/server";
import { collections } from "@/lib/db";
import { validateSession } from "@/lib/auth/session";
import { authorize } from "@/lib/authz";
import { env } from "@/lib/env";
import { okResponse, errorResponse, UnauthorizedError } from "@/lib/http";

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    authorize(
      { type: "user", id: auth.user._id, role: auth.user.role, email: auth.user.email },
      "admin"
    );

    const bucketsCol = await collections.buckets();
    const buckets = await bucketsCol.find({}).sort({ createdAt: 1 }).toArray();

    const chunksCol = await collections.chunks();
    const allChunks = await chunksCol.find({ kind: "data" }).toArray();

    const nodesCol = await collections.nodes();
    const userNodes = await nodesCol
      .find({ ownerId: auth.user._id })
      .project({ _id: 1, name: 1 })
      .toArray();

    const userNodeMap = new Map<string, string>();
    for (const un of userNodes) {
      userNodeMap.set(un._id.toString(), un.name);
    }

    const chunkSize = env.CHUNK_SIZE_BYTES;

    const formattedBuckets = buckets.map((bucket) => {
      const totalSlots = Math.floor(bucket.capacityBytes / chunkSize);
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
        label: bucket.label,
        cloudAccountId: bucket.cloudAccountId,
        cloudAccountAlias: bucket.cloudAccountAlias,
        capacityBytes: bucket.capacityBytes,
        usedBytes: bucket.usedBytes,
        reservedBytes: bucket.reservedBytes,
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
