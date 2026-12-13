import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { collections, BucketDoc, UserDoc } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { initUpload, writeChunk, completeUpload } from "../src/lib/storage/pipeline";
import { sanitizeAndOptimizeThumbnailDataUrl } from "../src/lib/storage/thumbnail";
import {
  THUMBNAIL_MAX_DATA_URL_CHARS,
  THUMBNAIL_MAX_DIMENSION,
  isSafeRasterThumbnailDataUrl,
  getThumbnailMediaKind,
} from "../src/lib/thumbnailShared";
import {
  normalizeApiNode,
  toCloudFile,
  updateNodeThumbnailInSnapshot,
  DriveSnapshot,
} from "../src/lib/driveCache";
import { createFolderNode, copyNode } from "../src/lib/nodes/repo";
import { createShare } from "../src/lib/shares/repo";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { GET as nodesGetRoute } from "../src/app/api/nodes/route";
import { GET as nodeByIdRoute } from "../src/app/api/nodes/[id]/route";
import { PATCH as nodeThumbnailPatchRoute } from "../src/app/api/nodes/[id]/thumbnail/route";
import { GET as nodeThumbGetRoute } from "../src/app/api/nodes/[id]/thumb/route";
import { POST as shareOpenRoute } from "../src/app/api/s/[token]/open/route";
import { GET as shareNodesRoute } from "../src/app/api/s/[token]/nodes/route";

describe("DB Base64 Thumbnails (Upload-Time, Compact Size, Security, Zero R2 Folder Reads)", () => {
  const ownerId = new ObjectId();
  const otherId = new ObjectId();
  const bucketId = new ObjectId();
  let ownerToken = "";
  let otherToken = "";
  let store: MemoryChunkStore;
  let r2GetCalls = 0;

  beforeEach(async () => {
    r2GetCalls = 0;
    store = new MemoryChunkStore();
    setChunkStore({
      put: (b, k, buf) => store.put(b, k, buf),
      get: (b, k) => {
        r2GetCalls++;
        return store.get(b, k);
      },
      head: (b, k) => store.head(b, k),
      delete: (b, k) => store.delete(b, k),
      probe: (b) => store.probe(b),
    });

    const [
      bucketsCol,
      nodesCol,
      chunksCol,
      uploadsCol,
      usersCol,
      sessionsCol,
      sharesCol,
      shareSessionsCol,
      auditCol,
      starsCol,
    ] = await Promise.all([
      collections.buckets(),
      collections.nodes(),
      collections.chunks(),
      collections.uploads(),
      collections.users(),
      collections.sessions(),
      collections.shares(),
      collections.shareSessions(),
      collections.auditLogs(),
      collections.stars(),
    ]);

    await Promise.all([
      bucketsCol.deleteMany({}),
      nodesCol.deleteMany({}),
      chunksCol.deleteMany({}),
      uploadsCol.deleteMany({}),
      usersCol.deleteMany({}),
      sessionsCol.deleteMany({}),
      sharesCol.deleteMany({}),
      shareSessionsCol.deleteMany({}),
      auditCol.deleteMany({}),
      starsCol.deleteMany({}),
    ]);

    const ownerDoc: UserDoc = {
      _id: ownerId,
      email: "thumbowner@example.com",
      name: "Thumb Owner",
      passwordHash: "hash",
      role: "owner",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    const otherDoc: UserDoc = {
      _id: otherId,
      email: "thumbother@example.com",
      name: "Other User",
      passwordHash: "hash",
      role: "member",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertMany([ownerDoc, otherDoc]);

    const bucketDoc: BucketDoc = {
      _id: bucketId,
      ownerId,
      label: "Primary R2",
      cloudAccountId: "acc_thumb",
      cloudAccountAlias: "acc",
      bucketName: "bucket-thumb",
      endpoint: "https://acc_thumb.r2.cloudflarestorage.com",
      credsEnc: { iv: "iv", ct: "ct", tag: "tag" },
      capacityBytes: 100 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertOne(bucketDoc);

    ownerToken = (await createSession(ownerDoc, "127.0.0.1", "vitest-agent", true)).token;
    otherToken = (await createSession(otherDoc, "127.0.0.1", "vitest-agent", true)).token;
  });

  function ownerReq(
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string }
  ) {
    return new NextRequest(url, {
      method: init?.method,
      body: init?.body,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${ownerToken}`,
        "user-agent": "vitest-agent",
        ...(init?.headers || {}),
      },
    });
  }

  it("downscales and stores ultra-compact WebP base64 thumbnails on upload for image, video, and PDF", async () => {
    const largePng = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: { r: 30, g: 120, b: 220 } },
    })
      .png()
      .toBuffer();
    const rawDataUrl = `data:image/png;base64,${largePng.toString("base64")}`;

    const sanitized = await sanitizeAndOptimizeThumbnailDataUrl(rawDataUrl);
    expect(sanitized).toBeTruthy();
    expect(sanitized!.startsWith("data:image/webp;base64,")).toBe(true);
    expect(sanitized!.length).toBeLessThanOrEqual(THUMBNAIL_MAX_DATA_URL_CHARS);

    const decodedBuf = Buffer.from(sanitized!.split(",")[1], "base64");
    const meta = await sharp(decodedBuf).metadata();
    expect(meta.format).toBe("webp");
    expect(Math.max(meta.width || 0, meta.height || 0)).toBeLessThanOrEqual(THUMBNAIL_MAX_DIMENSION);

    const folder = await createFolderNode(ownerId, "MediaFolder", null);

    // Upload image, PDF, and video with upload-time generated thumbnails
    const imgBytes = largePng.subarray(0, 128);
    const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n");
    const vidBytes = Buffer.from("fake-mp4-binary-payload-content");

    const upImg = await initUpload({
      ownerId,
      parentId: folder._id,
      name: "photo.png",
      size: imgBytes.length,
      mime: "image/png",
    });
    await writeChunk(upImg.uploadId, 0, imgBytes, ownerId);
    const imgNode = await completeUpload(upImg.uploadId, ownerId, { thumbnail: rawDataUrl });

    const upPdf = await initUpload({
      ownerId,
      parentId: folder._id,
      name: "slides.pdf",
      size: pdfBytes.length,
      mime: "application/pdf",
    });
    await writeChunk(upPdf.uploadId, 0, pdfBytes, ownerId);
    const pdfNode = await completeUpload(upPdf.uploadId, ownerId, { thumbnail: rawDataUrl });

    const upVid = await initUpload({
      ownerId,
      parentId: folder._id,
      name: "clip.mp4",
      size: vidBytes.length,
      mime: "video/mp4",
    });
    await writeChunk(upVid.uploadId, 0, vidBytes, ownerId);
    const vidNode = await completeUpload(upVid.uploadId, ownerId, { thumbnail: rawDataUrl });

    expect(imgNode.thumbnail).toBe(sanitized);
    expect(pdfNode.thumbnail).toBe(sanitized);
    expect(vidNode.thumbnail).toBe(sanitized);

    // Reset R2 read counter and simulate browsing folder snapshot, single node fetch, /thumb, and shared folder
    r2GetCalls = 0;

    const snapRes = await nodesGetRoute(ownerReq("http://localhost:3000/api/nodes?snapshot=1&bootstrap=1"));
    expect(snapRes.status).toBe(200);
    const snapJson = await snapRes.json();
    const snapPdf = snapJson.nodes.find((n: { id: string }) => n.id === pdfNode._id.toString());
    const snapVid = snapJson.nodes.find((n: { id: string }) => n.id === vidNode._id.toString());
    const snapImg = snapJson.nodes.find((n: { id: string }) => n.id === imgNode._id.toString());
    expect(snapPdf.thumbnail).toBe(sanitized);
    expect(snapVid.thumbnail).toBe(sanitized);
    expect(snapImg.thumbnail).toBe(sanitized);

    const getPdfRes = await nodeByIdRoute(
      ownerReq(`http://localhost:3000/api/nodes/${pdfNode._id.toString()}`),
      { params: Promise.resolve({ id: pdfNode._id.toString() }) }
    );
    expect((await getPdfRes.json()).node.thumbnail).toBe(sanitized);

    const thumbPdfRes = await nodeThumbGetRoute(
      ownerReq(`http://localhost:3000/api/nodes/${pdfNode._id.toString()}/thumb`),
      { params: Promise.resolve({ id: pdfNode._id.toString() }) }
    );
    expect(thumbPdfRes.status).toBe(200);
    expect(thumbPdfRes.headers.get("content-type")).toBe("image/webp");

    const { plainToken } = await createShare({
      nodeId: folder._id,
      ownerId,
      kind: "public",
      role: "viewer",
      allowDownload: true,
    });
    const shareFolderRes = await shareNodesRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/nodes`),
      { params: Promise.resolve({ token: plainToken }) }
    );
    expect(shareFolderRes.status).toBe(200);
    const shareFolderJson = await shareFolderRes.json();
    expect(shareFolderJson.nodes.find((n: { id: string }) => n.id === pdfNode._id.toString()).thumbnail).toBe(
      sanitized
    );

    // Strictly ZERO R2 chunk reads occurred during any folder or thumbnail operation!
    expect(r2GetCalls).toBe(0);

    // Copying a file preserves DB thumbnail without R2 thumbnail duplication
    const copied = await copyNode(pdfNode._id, ownerId, folder._id);
    expect(copied.thumbnail).toBe(sanitized);
  });

  it("blocks XSS SVG/HTML thumbnail payloads, enforces ownership on PATCH, and hides thumbnails on locked shares", async () => {
    const svgPayload = `data:image/svg+xml;base64,${Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64")}`;
    const htmlPayload = `data:text/html;base64,${Buffer.from("<script>alert(1)</script>").toString("base64")}`;

    expect(isSafeRasterThumbnailDataUrl(svgPayload)).toBe(false);
    expect(isSafeRasterThumbnailDataUrl(htmlPayload)).toBe(false);
    expect(await sanitizeAndOptimizeThumbnailDataUrl(svgPayload)).toBeNull();
    expect(await sanitizeAndOptimizeThumbnailDataUrl(htmlPayload)).toBeNull();
    expect(getThumbnailMediaKind("notes.txt", "text/plain", "document")).toBeNull();
    expect(getThumbnailMediaKind("deck.pdf", "application/pdf", "document")).toBe("pdf");
    expect(getThumbnailMediaKind("movie.mp4", "video/mp4", "video")).toBe("video");
    expect(getThumbnailMediaKind("avatar.png", "image/png", "image")).toBe("image");

    const validThumbRaw = `data:image/png;base64,${(
      await sharp({
        create: { width: 64, height: 64, channels: 3, background: { r: 220, g: 38, b: 38 } },
      })
        .png()
        .toBuffer()
    ).toString("base64")}`;

    const pdfPayload = Buffer.from("%PDF-1.4\n%legacy-pdf");
    const up = await initUpload({
      ownerId,
      name: "secret-doc.pdf",
      size: pdfPayload.length,
      mime: "application/pdf",
    });
    await writeChunk(up.uploadId, 0, pdfPayload, ownerId);
    // Malicious SVG passed during upload is ignored safely without storing it
    const node = await completeUpload(up.uploadId, ownerId, { thumbnail: svgPayload });
    expect(node.thumbnail).toBeUndefined();

    // Another user cannot PATCH thumbnail (IDOR protection)
    const idorRes = await nodeThumbnailPatchRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${node._id.toString()}/thumbnail`, {
        method: "PATCH",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${otherToken}`,
          "user-agent": "vitest-agent",
          "content-type": "application/json",
        },
        body: JSON.stringify({ thumbnail: validThumbRaw }),
      }),
      { params: Promise.resolve({ id: node._id.toString() }) }
    );
    expect(idorRes.status).toBe(404);

    // Owner cannot save malicious SVG payload
    const badPatch = await nodeThumbnailPatchRoute(
      ownerReq(`http://localhost:3000/api/nodes/${node._id.toString()}/thumbnail`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thumbnail: svgPayload }),
      }),
      { params: Promise.resolve({ id: node._id.toString() }) }
    );
    expect(badPatch.status).toBe(400);

    // Owner successfully saves compact WebP thumbnail on first preview backfill
    const okPatch = await nodeThumbnailPatchRoute(
      ownerReq(`http://localhost:3000/api/nodes/${node._id.toString()}/thumbnail`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thumbnail: validThumbRaw }),
      }),
      { params: Promise.resolve({ id: node._id.toString() }) }
    );
    expect(okPatch.status).toBe(200);
    const patchJson = await okPatch.json();
    expect(patchJson.thumbnail).toMatch(/^data:image\/webp;base64,/);

    // Password-locked share MUST NOT leak thumbnail before unlocking
    const { plainToken: lockedToken } = await createShare({
      nodeId: node._id,
      ownerId,
      kind: "public",
      role: "viewer",
      allowDownload: true,
      password: "top-secret-password",
    });

    const lockedOpenRes = await shareOpenRoute(
      new NextRequest(`http://localhost:3000/api/s/${lockedToken}/open`, { method: "POST" }),
      { params: Promise.resolve({ token: lockedToken }) }
    );
    expect(lockedOpenRes.status).toBe(200);
    const lockedOpenJson = await lockedOpenRes.json();
    expect(lockedOpenJson.share.isUnlocked).toBe(false);
    expect(lockedOpenJson.node.thumbnail).toBeUndefined();

    // driveCache filters unsafe SVG thumbnails and supports snapshot update
    const normalizedBad = normalizeApiNode({
      id: "n1",
      name: "bad.png",
      type: "file",
      size: 100,
      mime: "image/png",
      category: "image",
      thumbnail: svgPayload,
    });
    expect(normalizedBad.thumbnail).toBeUndefined();

    const normalizedGood = normalizeApiNode({
      id: "n2",
      name: "doc.pdf",
      type: "file",
      size: 100,
      mime: "application/pdf",
      category: "document",
      thumbnail: undefined,
    });
    const snap: DriveSnapshot = {
      userId: ownerId.toString(),
      loadedAt: Date.now(),
      nodes: [normalizedGood],
      sharedNodes: [],
      sharedSubfolders: {},
      stats: null,
    };
    const updatedSnap = updateNodeThumbnailInSnapshot(snap, "n2", patchJson.thumbnail);
    expect(toCloudFile(updatedSnap.nodes[0]).thumbnail).toBe(patchJson.thumbnail);
    expect(r2GetCalls).toBe(0);
  });
});
