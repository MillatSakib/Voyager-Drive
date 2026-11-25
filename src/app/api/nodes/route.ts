import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import { validateSession } from "@/lib/auth/session";
import {
  listNodes,
  listSharedWithMe,
  resolveEffectiveDownloadRestrictedMap,
  resolveShareChildrenDownloadMap,
} from "@/lib/nodes/repo";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";
import { formatBytes, formatDate } from "@/lib/utils";
import { collections, NodeDoc } from "@/lib/db";
import { scheduleStaleUploadSweep } from "@/lib/jobs/cleanup";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

async function formatSharedNodes(
  sharedItems: Awaited<ReturnType<typeof listSharedWithMe>>,
  starSet: Set<string>
) {
  const effectiveRestrictedMap = await resolveEffectiveDownloadRestrictedMap(
    sharedItems.map((s) => s.node)
  );

  return Promise.all(
    sharedItems.map(
      async ({ node: n, shareId, sharedAt, sharedBy, sharedRole, allowDownload }) => {
        const effInfo = effectiveRestrictedMap.get(n._id.toString());
        const shareAllowedMap = await resolveShareChildrenDownloadMap([n], {
          nodeId: n._id,
          allowDownload,
        });
        const shareState = shareAllowedMap.get(n._id.toString());
        const finalAllowDownload = shareState ? shareState.allowed : allowDownload;
        const finalRestricted = (effInfo?.effective ?? false) || !finalAllowDownload;

        return {
          id: n._id.toString(),
          name: n.name,
          type: n.type,
          size: n.size,
          sizeFormatted: n.type === "folder" ? "" : formatBytes(n.size),
          mime: n.mime,
          category: n.category,
          parentId: n.parentId ? n.parentId.toString() : null,
          ancestors: n.ancestors.map((a) => a.toString()),
          status: n.status,
          health: n.health,
          protection: n.protection,
          isStarred: starSet.has(n._id.toString()),
          updatedAt: n.updatedAt,
          updatedAtFormatted: formatDate(n.updatedAt),
          createdAt: n.createdAt,
          lastAccessedAt: n.lastAccessedAt,
          sharedAt: sharedAt.toISOString(),
          sharedAtFormatted: formatDate(sharedAt),
          sharedBy,
          sharedRole,
          allowDownload: finalAllowDownload,
          downloadRestricted: finalRestricted,
          downloadRestrictedInherited: Boolean(effInfo?.inherited),
          ownDownloadRestricted:
            typeof n.downloadRestricted === "boolean" ? n.downloadRestricted : null,
          shareId,
          isSharedWithMe: true,
        };
      }
    )
  );
}

function formatOwnedNode(
  n: NodeDoc,
  starSet: Set<string>,
  restrictionMap: Map<string, { effective: boolean; inherited: boolean }>
) {
  const restriction = restrictionMap.get(n._id.toString());
  return {
    id: n._id.toString(),
    name: n.name,
    type: n.type,
    size: n.size,
    sizeFormatted: n.type === "folder" ? "" : formatBytes(n.size),
    mime: n.mime,
    category: n.category,
    parentId: n.parentId ? n.parentId.toString() : null,
    ancestors: n.ancestors.map((a) => a.toString()),
    status: n.status,
    trashRootId: n.trashRootId ? n.trashRootId.toString() : null,
    trashedAt: n.trashedAt || null,
    health: n.health,
    protection: n.protection,
    isStarred: starSet.has(n._id.toString()),
    downloadRestricted: Boolean(restriction?.effective),
    downloadRestrictedInherited: Boolean(restriction?.inherited),
    ownDownloadRestricted:
      typeof n.downloadRestricted === "boolean" ? n.downloadRestricted : null,
    updatedAt: n.updatedAt,
    updatedAtFormatted: formatDate(n.updatedAt),
    createdAt: n.createdAt,
    lastAccessedAt: n.lastAccessedAt,
  };
}

export async function GET(req: NextRequest) {
  try {
    const auth = await validateSession(req);
    if (!auth) throw new UnauthorizedError("Not authenticated");

    scheduleStaleUploadSweep();

    const url = new URL(req.url);
    const snapshot = url.searchParams.get("snapshot") === "1";
    const parentIdParam = url.searchParams.get("parentId");
    const view = (url.searchParams.get("view") || "drive") as any;
    const q = url.searchParams.get("q") || undefined;
    const sort = (url.searchParams.get("sort") || "name_asc") as any;
    const category = url.searchParams.get("category") || undefined;

    // Single-request full drive JSON snapshot for client-side in-memory navigation cache
    if (snapshot) {
      const nodesCol = await collections.nodes();
      const starsCol = await collections.stars();

      const [allUserNodes, userStars, sharedItems] = await Promise.all([
        nodesCol
          .find({ ownerId: auth.user._id, status: { $in: ["ready", "trashed"] } })
          .sort({ type: -1, nameLower: 1 })
          .toArray(),
        starsCol.find({ userId: auth.user._id }).toArray(),
        listSharedWithMe(auth.user.email, auth.user._id),
      ]);

      const starSet = new Set(userStars.map((s) => s.nodeId.toString()));
      const restrictionMap = await resolveEffectiveDownloadRestrictedMap(allUserNodes);

      const formattedNodes = allUserNodes.map((n) =>
        formatOwnedNode(n, starSet, restrictionMap)
      );
      const formattedSharedNodes = await formatSharedNodes(sharedItems, starSet);

      const counts: Record<string, number> = {};
      let allCount = 0;
      let trashCount = 0;
      let readyStarCount = 0;
      for (const n of allUserNodes) {
        if (n.status === "trashed") {
          trashCount++;
        } else if (n.status === "ready") {
          if (starSet.has(n._id.toString())) readyStarCount++;
          if (n.type === "file") {
            counts[n.category] = (counts[n.category] || 0) + 1;
            allCount++;
          }
        }
      }
      counts["all"] = allCount;
      counts["media"] = (counts["video"] || 0) + (counts["audio"] || 0);
      counts["starred"] = readyStarCount;
      counts["trash"] = trashCount;
      counts["shared"] = sharedItems.length;

      return okResponse({
        nodes: formattedNodes,
        sharedNodes: formattedSharedNodes,
        counts,
      });
    }

    let parentId: ObjectId | null = null;
    if (parentIdParam && parentIdParam !== "null" && parentIdParam !== "root") {
      if (!ObjectId.isValid(parentIdParam)) {
        throw new BadRequestError("Invalid parent folder ID");
      }
      parentId = new ObjectId(parentIdParam);
    }

    const computeReadyStarCount = async (
      starIdSet: Set<string>,
      sharedItemsList: Awaited<ReturnType<typeof listSharedWithMe>>
    ) => {
      const nodesColRef = await collections.nodes();
      const starredOwnedIds = Array.from(starIdSet).map((s) => new ObjectId(s));
      const readyOwnedStars =
        starredOwnedIds.length > 0
          ? await nodesColRef.countDocuments({
              _id: { $in: starredOwnedIds },
              ownerId: auth.user._id,
              status: "ready",
            })
          : 0;
      const readySharedStars = sharedItemsList.filter((s) => starIdSet.has(s.node._id.toString())).length;
      return readyOwnedStars + readySharedStars;
    };

    if (view === "shared" || category === "shared") {
      const sharedItems = await listSharedWithMe(auth.user.email, auth.user._id);
      const starsCol = await collections.stars();
      const userStars = await starsCol.find({ userId: auth.user._id }).toArray();
      const starSet = new Set(userStars.map((s) => s.nodeId.toString()));
      const formatted = await formatSharedNodes(sharedItems, starSet);

      // Aggregate category counts for the user across all ready files
      const nodesCol = await collections.nodes();
      const countAgg = await nodesCol
        .aggregate([
          { $match: { ownerId: auth.user._id, status: "ready", type: "file" } },
          { $group: { _id: "$category", count: { $sum: 1 } } },
        ])
        .toArray();

      const counts: Record<string, number> = {};
      let allCount = 0;
      countAgg.forEach((c: any) => {
        counts[c._id] = c.count;
        allCount += c.count;
      });
      counts["all"] = allCount;
      counts["media"] = (counts["video"] || 0) + (counts["audio"] || 0);
      counts["starred"] = await computeReadyStarCount(starSet, sharedItems);
      counts["trash"] = await nodesCol.countDocuments({ ownerId: auth.user._id, status: "trashed" });
      counts["shared"] = sharedItems.length;

      return okResponse({ nodes: formatted, counts });
    }

    const nodes = await listNodes({
      ownerId: auth.user._id,
      parentId,
      view,
      q,
      sort,
      category,
    });

    // Fetch user stars to set isStarred flag
    const starsCol = await collections.stars();
    const userStars = await starsCol.find({ userId: auth.user._id }).toArray();
    const starSet = new Set(userStars.map((s) => s.nodeId.toString()));

    const restrictionMap = await resolveEffectiveDownloadRestrictedMap(nodes);

    const formatted = nodes.map((n) => formatOwnedNode(n, starSet, restrictionMap));

    // Aggregate category counts for the user across all ready files
    const nodesCol = await collections.nodes();
    const countAgg = await nodesCol
      .aggregate([
        { $match: { ownerId: auth.user._id, status: "ready", type: "file" } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
      ])
      .toArray();

    const sharedItems = await listSharedWithMe(auth.user.email, auth.user._id);
    const counts: Record<string, number> = {};
    let allCount = 0;
    countAgg.forEach((c: any) => {
      counts[c._id] = c.count;
      allCount += c.count;
    });
    counts["all"] = allCount;
    counts["media"] = (counts["video"] || 0) + (counts["audio"] || 0);
    counts["starred"] = await computeReadyStarCount(starSet, sharedItems);
    counts["trash"] = await nodesCol.countDocuments({ ownerId: auth.user._id, status: "trashed" });
    counts["shared"] = sharedItems.length;

    return okResponse({ nodes: formatted, counts });
  } catch (err) {
    return errorResponse(err);
  }
}
