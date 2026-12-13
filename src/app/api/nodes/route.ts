import { NextRequest } from "next/server";
import { ObjectId } from "mongodb";
import {
  validateSession,
  getSessionTokenFromRequest,
  attachSessionCookie,
} from "@/lib/auth/session";
import {
  listNodes,
  listSharedWithMe,
  listUserBucketsFormatted,
  resolveEffectiveDownloadRestrictedMap,
} from "@/lib/nodes/repo";
import { okResponse, errorResponse, UnauthorizedError, BadRequestError } from "@/lib/http";
import {
  formatBytes,
  formatDate,
  resolveEffectiveMime,
  resolveEffectiveCategory,
} from "@/lib/utils";
import { collections, NodeDoc } from "@/lib/db";
import { scheduleStaleUploadSweep } from "@/lib/jobs/cleanup";
import { env } from "@/lib/env";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

async function formatSharedNodes(
  sharedItems: Awaited<ReturnType<typeof listSharedWithMe>>,
  starSet: Set<string>
) {
  const effectiveRestrictedMap = await resolveEffectiveDownloadRestrictedMap(
    sharedItems.map((s) => s.node)
  );

  return sharedItems.map(
    ({ node: n, shareId, sharedAt, sharedBy, sharedRole, allowDownload }) => {
      const effInfo = effectiveRestrictedMap.get(n._id.toString());
      const finalAllowDownload = !effInfo?.effective && allowDownload !== false;
      const finalRestricted = !finalAllowDownload;
      const effectiveMime =
        n.type === "folder" ? n.mime : resolveEffectiveMime(n.name, n.mime);
      const effectiveCategory =
        n.type === "folder"
          ? "folder"
          : resolveEffectiveCategory(n.name, effectiveMime, n.category);

      return {
        id: n._id.toString(),
        name: n.name,
        type: n.type,
        size: n.size,
        sizeFormatted: n.type === "folder" ? "" : formatBytes(n.size),
        mime: effectiveMime,
        category: effectiveCategory,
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
        thumbnail: n.type === "file" ? n.thumbnail : undefined,
        viewCount: n.type === "file" ? (n.viewCount ?? 0) : undefined,
        downloadCount: n.type === "file" ? (n.downloadCount ?? 0) : undefined,
      };
    }
  );
}

function formatOwnedNode(
  n: NodeDoc,
  starSet: Set<string>,
  restrictionMap: Map<string, { effective: boolean; inherited: boolean }>
) {
  const restriction = restrictionMap.get(n._id.toString());
  const effectiveMime =
    n.type === "folder" ? n.mime : resolveEffectiveMime(n.name, n.mime);
  const effectiveCategory =
    n.type === "folder"
      ? "folder"
      : resolveEffectiveCategory(n.name, effectiveMime, n.category);
  return {
    id: n._id.toString(),
    name: n.name,
    type: n.type,
    size: n.size,
    sizeFormatted: n.type === "folder" ? "" : formatBytes(n.size),
    mime: effectiveMime,
    category: effectiveCategory,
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
    thumbnail: n.type === "file" ? n.thumbnail : undefined,
    viewCount: n.type === "file" ? (n.viewCount ?? 0) : undefined,
    downloadCount: n.type === "file" ? (n.downloadCount ?? 0) : undefined,
  };
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const snapshot = url.searchParams.get("snapshot") === "1";
    const bootstrap = snapshot && url.searchParams.get("bootstrap") === "1";

    // Single-roundtrip bootstrap keeps session alive immediately; normal reads debounce session DB writes
    const auth = await validateSession(req, bootstrap ? undefined : { touchMinIntervalMs: 30_000 });
    if (!auth) throw new UnauthorizedError("Not authenticated");

    scheduleStaleUploadSweep();

    const parentIdParam = url.searchParams.get("parentId");
    const view = (url.searchParams.get("view") || "drive") as any;
    const q = url.searchParams.get("q") || undefined;
    const sort = (url.searchParams.get("sort") || "name_asc") as any;
    const category = url.searchParams.get("category") || undefined;

    // Single-request full drive JSON snapshot for client-side in-memory navigation cache
    if (snapshot) {
      const nodesCol = await collections.nodes();
      const starsCol = await collections.stars();

      const [allUserNodes, userStars, sharedItems, buckets] = await Promise.all([
        nodesCol
          .find({ ownerId: auth.user._id, status: { $in: ["ready", "trashed"] } })
          .sort({ type: -1, nameLower: 1 })
          .project<NodeDoc>({
            crypto: 0,
            digest: 0,
            cleanupClaimId: 0,
            cleanupLeaseUntil: 0,
            cleanupRetryCount: 0,
            nameLower: 0,
          })
          .toArray(),
        starsCol.find({ userId: auth.user._id }).project<{ nodeId: ObjectId }>({ nodeId: 1 }).toArray(),
        listSharedWithMe(auth.user.email, auth.user._id),
        bootstrap ? listUserBucketsFormatted(auth.user._id, auth.user.role, false) : Promise.resolve(undefined),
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
      const ownedIdSet = new Set<string>();
      for (const n of allUserNodes) {
        ownedIdSet.add(n._id.toString());
        if (n.status === "trashed") {
          trashCount++;
        } else if (n.status === "ready") {
          if (starSet.has(n._id.toString())) readyStarCount++;
          if (n.type === "file") {
            const effCat = resolveEffectiveCategory(n.name, resolveEffectiveMime(n.name, n.mime), n.category);
            counts[effCat] = (counts[effCat] || 0) + 1;
            allCount++;
          }
        }
      }
      for (const s of sharedItems) {
        const sId = s.node._id.toString();
        if (starSet.has(sId) && !ownedIdSet.has(sId)) {
          readyStarCount++;
        }
      }
      counts["all"] = allCount;
      counts["media"] = (counts["video"] || 0) + (counts["audio"] || 0);
      counts["starred"] = readyStarCount;
      counts["trash"] = trashCount;
      counts["shared"] = sharedItems.length;

      if (bootstrap) {
        const remainingSessionSeconds = Math.max(
          0,
          Math.round((auth.session.expiresAt.getTime() - Date.now()) / 1000)
        );
        const res = okResponse(
          {
            user: {
              id: auth.user._id.toString(),
              email: auth.user.email,
              name: auth.user.name,
              role: auth.user.role,
              totpEnabled: Boolean(auth.user.totp),
              preferences: auth.user.preferences || { volume: 1, isMuted: false, textWrap: true },
            },
            remainingSessionSeconds,
            sessionIdleMinutes: env.SESSION_IDLE_MINUTES,
            nodes: formattedNodes,
            sharedNodes: formattedSharedNodes,
            counts,
            buckets: buckets || [],
          },
          200,
          { "Cache-Control": "no-store" }
        );
        const token = await getSessionTokenFromRequest(req);
        if (token) {
          attachSessionCookie(res, token);
        }
        return res;
      }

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
      const starredOwnedIds = Array.from(starIdSet)
        .filter((s) => ObjectId.isValid(s))
        .map((s) => new ObjectId(s));
      const readyOwnedDocs =
        starredOwnedIds.length > 0
          ? await nodesColRef
              .find({
                _id: { $in: starredOwnedIds },
                ownerId: auth.user._id,
                status: "ready",
              })
              .project({ _id: 1 })
              .toArray()
          : [];
      const readyOwnedSet = new Set(readyOwnedDocs.map((d) => d._id.toString()));
      const readySharedStars = sharedItemsList.filter((s) => {
        const sid = s.node._id.toString();
        return starIdSet.has(sid) && !readyOwnedSet.has(sid);
      }).length;
      return readyOwnedSet.size + readySharedStars;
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
