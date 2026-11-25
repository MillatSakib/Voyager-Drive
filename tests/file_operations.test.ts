import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { collections, BucketDoc } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { copyNode, moveNode, renameNode, createFolderNode } from "../src/lib/nodes/repo";
import { initUpload, writeChunk, completeUpload } from "../src/lib/storage/pipeline";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { NextRequest } from "next/server";
import { POST as copyRoute } from "../src/app/api/nodes/[id]/copy/route";

describe("File Operations: Copy, Move, Rename, and Right-Click Actions", () => {
  const userId = new ObjectId();
  const bucketId = new ObjectId();

  beforeEach(async () => {
    const bucketsCol = await collections.buckets();
    await bucketsCol.deleteMany({});
    const nodesCol = await collections.nodes();
    await nodesCol.deleteMany({});
    const chunksCol = await collections.chunks();
    await chunksCol.deleteMany({});
    const usersCol = await collections.users();
    await usersCol.deleteMany({});
    const sharesCol = await collections.shares();
    await sharesCol.deleteMany({});

    // Create user
    const testUser = {
      _id: userId,
      email: "test@example.com",
      name: "Test User",
      role: "owner" as const,
      status: "active" as const,
      passwordHash: "hash",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertOne(testUser);

    // Mock storage
    const memoryStorage = new Map<string, Buffer>();
    setChunkStore({
      async put(b, key, data) {
        memoryStorage.set(key, data);
      },
      async get(b, key) {
        const val = memoryStorage.get(key);
        if (!val) throw new Error("Key not found: " + key);
        return val;
      },
      async delete(b, key) {
        memoryStorage.delete(key);
      },
      async head(b, key) {
        const val = memoryStorage.get(key);
        if (!val) return null;
        return { size: val.length };
      },
      async probe() {
        return { ok: true, ms: 1 };
      },
    });

    const bucket: BucketDoc = {
      _id: bucketId,
      ownerId: userId,
      label: "Test Bucket",
      cloudAccountId: "acc-1",
      cloudAccountAlias: "Account 1",
      bucketName: "b1",
      endpoint: "https://r2.test",
      credsEnc: { iv: "0", ct: "0", tag: "0" },
      capacityBytes: 50 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertOne(bucket);
  });

  it("duplicates a file with unique name in the same folder", async () => {
    const fileBuf = Buffer.from("Hello VoyagerDrive File Copy!");
    const upload = await initUpload({
      name: "report.pdf",
      size: fileBuf.length,
      mime: "application/pdf",
      ownerId: userId,
      parentId: null,
    });

    await writeChunk(upload.uploadId, 0, fileBuf, userId);
    await completeUpload(upload.uploadId, userId);

    const fileNodeId = new ObjectId(upload.nodeId);

    // Copy file
    const copiedNode = await copyNode(fileNodeId, userId);
    expect(copiedNode).toBeDefined();
    expect(copiedNode!.name).toBe("report (1).pdf");
    expect(copiedNode!.size).toBe(fileBuf.length);
    expect(copiedNode!.parentId).toBeNull();

    // Verify copied file has its own wrapped DEK and decrypts cleanly via createContentStream
    const { createContentStream } = await import("../src/lib/stream/engine");
    const stream = await createContentStream({
      node: copiedNode!,
      start: 0,
      end: fileBuf.length - 1,
    });
    const copiedBytes = Buffer.from(await new Response(stream).arrayBuffer());
    expect(copiedBytes.toString("utf8")).toBe("Hello VoyagerDrive File Copy!");

    // Copy again -> should be (2)
    const copiedNode2 = await copyNode(fileNodeId, userId);
    expect(copiedNode2!.name).toBe("report (2).pdf");
  });

  it("moves a file into a subfolder and renames it", async () => {
    const targetFolder = await createFolderNode(userId, "Projects", null);

    const fileBuf = Buffer.from("Move test data");
    const upload = await initUpload({
      name: "notes.txt",
      size: fileBuf.length,
      mime: "text/plain",
      ownerId: userId,
      parentId: null,
    });

    await writeChunk(upload.uploadId, 0, fileBuf, userId);
    await completeUpload(upload.uploadId, userId);

    const fileNodeId = new ObjectId(upload.nodeId);

    // Move file
    const moved = await moveNode(fileNodeId, userId, targetFolder._id);
    expect(moved.parentId?.toString()).toBe(targetFolder._id.toString());
    expect(moved.ancestors.map((a) => a.toString())).toContain(targetFolder._id.toString());

    // Rename file
    const renamed = await renameNode(fileNodeId, userId, "meeting_notes.txt");
    expect(renamed.name).toBe("meeting_notes.txt");
  });

  it("recursively copies a folder with nested files and subfolders", async () => {
    const parentFolder = await createFolderNode(userId, "Documents", null);
    const subFolder = await createFolderNode(userId, "Work", parentFolder._id);

    const fileBuf = Buffer.from("Nested document data");
    const upload = await initUpload({
      name: "doc.docx",
      size: fileBuf.length,
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ownerId: userId,
      parentId: subFolder._id,
    });

    await writeChunk(upload.uploadId, 0, fileBuf, userId);
    await completeUpload(upload.uploadId, userId);

    // Copy the entire parent folder
    const copiedFolder = await copyNode(parentFolder._id, userId);
    expect(copiedFolder).toBeDefined();
    expect(copiedFolder!.name).toBe("Documents (1)");
    expect(copiedFolder!.type).toBe("folder");

    const nodesCol = await collections.nodes();
    const children = await nodesCol.find({ ancestors: copiedFolder!._id }).toArray();
    expect(children.length).toBe(2); // subFolder copy + file copy

    const copiedSubFolder = children.find((c) => c.type === "folder");
    const copiedFile = children.find((c) => c.type === "file");

    expect(copiedSubFolder).toBeDefined();
    expect(copiedSubFolder!.name).toBe("Work");
    expect(copiedFile).toBeDefined();
    expect(copiedFile!.name).toBe("doc.docx");
  });

  it("POST /api/nodes/[id]/copy endpoint handles copy requests accurately", async () => {
    const fileBuf = Buffer.from("API copy content test");
    const upload = await initUpload({
      name: "presentation.pptx",
      size: fileBuf.length,
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ownerId: userId,
      parentId: null,
    });

    await writeChunk(upload.uploadId, 0, fileBuf, userId);
    await completeUpload(upload.uploadId, userId);

    const userDoc = (await (await collections.users()).findOne({ _id: userId }))!;
    const { token } = await createSession(userDoc, "127.0.0.1", "test-agent", true);
    const req = new NextRequest(`http://localhost:3000/api/nodes/${upload.nodeId}/copy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      },
      body: JSON.stringify({ targetParentId: null }),
    });

    const res = await copyRoute(req, {
      params: Promise.resolve({ id: upload.nodeId }),
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.node.name).toBe("presentation (1).pptx");
  });

  it("lists both video and audio files across folders when filtering by category 'media'", async () => {
    const mediaFolder = await createFolderNode(userId, "MediaVault", null);

    const vidBuf = Buffer.from("video data");
    const vidUpload = await initUpload({
      name: "intro.mp4",
      size: vidBuf.length,
      mime: "video/mp4",
      ownerId: userId,
      parentId: mediaFolder._id,
    });
    await writeChunk(vidUpload.uploadId, 0, vidBuf, userId);
    await completeUpload(vidUpload.uploadId, userId);

    const audBuf = Buffer.from("audio data");
    const audUpload = await initUpload({
      name: "track.mp3",
      size: audBuf.length,
      mime: "audio/mpeg",
      ownerId: userId,
      parentId: null,
    });
    await writeChunk(audUpload.uploadId, 0, audBuf, userId);
    await completeUpload(audUpload.uploadId, userId);

    // Call listNodes with category: "media"
    const { listNodes } = await import("../src/lib/nodes/repo");
    const mediaNodes = await listNodes({
      ownerId: userId,
      category: "media",
    });

    expect(mediaNodes.length).toBe(2);
    const names = mediaNodes.map((n) => n.name);
    expect(names).toContain("intro.mp4");
    expect(names).toContain("track.mp3");
  });

  it("streams PDF range requests and sets permissive framing CSP without blocking X-Frame-Options", async () => {
    const { isPdfFile } = await import("../src/lib/pdfjs");
    expect(isPdfFile("sample.pdf")).toBe(true);
    expect(isPdfFile("document.PDF", "application/octet-stream")).toBe(true);
    expect(isPdfFile("unnamed", "application/pdf")).toBe(true);
    expect(isPdfFile("photo.png", "image/png")).toBe(false);

    const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF");
    const upload = await initUpload({
      name: "guide.pdf",
      size: pdfBytes.length,
      mime: "application/pdf",
      ownerId: userId,
      parentId: null,
    });
    await writeChunk(upload.uploadId, 0, pdfBytes, userId);
    await completeUpload(upload.uploadId, userId);

    const userDoc = (await (await collections.users()).findOne({ _id: userId }))!;
    const { token } = await createSession(userDoc, "127.0.0.1", "test-agent", true);
    const { GET: contentRoute } = await import("../src/app/api/nodes/[id]/content/route");

    const req = new NextRequest(`http://localhost:3000/api/nodes/${upload.nodeId}/content?disposition=inline`, {
      method: "GET",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
        range: "bytes=0-15",
      },
    });
    const res = await contentRoute(req, {
      params: Promise.resolve({ id: upload.nodeId }),
    });

    expect(res.status).toBe(206);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    const slice = Buffer.from(await res.arrayBuffer());
    expect(slice.toString("utf8")).toBe("%PDF-1.4\n1 0 obj");
  });

  it("enforces folder download restriction inheritance by default with intentional per-file Can Download override", async () => {
    const { PATCH: patchNodeRoute } = await import("../src/app/api/nodes/[id]/route");
    const { GET: contentRoute } = await import("../src/app/api/nodes/[id]/content/route");
    const { POST: streamTicketRoute } = await import("../src/app/api/nodes/[id]/stream-ticket/route");
    const { GET: archiveRoute } = await import("../src/app/api/nodes/[id]/archive/route");
    const { GET: shareNodesRoute } = await import("../src/app/api/s/[token]/nodes/route");
    const { GET: shareContentRoute } = await import("../src/app/api/s/[token]/nodes/[nodeId]/content/route");
    const { createShare } = await import("../src/lib/shares/repo");
    const { resolveEffectiveDownloadRestrictedMap } = await import("../src/lib/nodes/repo");

    const parentFolder = await createFolderNode(userId, "CourseVault", null);
    const subFolder = await createFolderNode(userId, "Week1", parentFolder._id);

    const directBuf = Buffer.from("Direct syllabus content");
    const directUpload = await initUpload({
      name: "syllabus.pdf",
      size: directBuf.length,
      mime: "application/pdf",
      ownerId: userId,
      parentId: parentFolder._id,
    });
    await writeChunk(directUpload.uploadId, 0, directBuf, userId);
    await completeUpload(directUpload.uploadId, userId);

    const nestedBuf = Buffer.from("Allowed exception lecture notes");
    const nestedUpload = await initUpload({
      name: "lecture1.pdf",
      size: nestedBuf.length,
      mime: "application/pdf",
      ownerId: userId,
      parentId: subFolder._id,
    });
    await writeChunk(nestedUpload.uploadId, 0, nestedBuf, userId);
    await completeUpload(nestedUpload.uploadId, userId);

    const userDoc = (await (await collections.users()).findOne({ _id: userId }))!;
    const { token } = await createSession(userDoc, "127.0.0.1", "test-agent", true);

    // 1. Set parentFolder download restricted via PATCH
    const restrictRes = await patchNodeRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${parentFolder._id.toString()}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ downloadRestricted: true }),
      }),
      { params: Promise.resolve({ id: parentFolder._id.toString() }) }
    );
    expect(restrictRes.status).toBe(200);

    // 2. Newly uploaded file inside subFolder inherits restriction automatically
    const laterBuf = Buffer.from("Newly uploaded quiz");
    const laterUpload = await initUpload({
      name: "quiz.pdf",
      size: laterBuf.length,
      mime: "application/pdf",
      ownerId: userId,
      parentId: subFolder._id,
    });
    await writeChunk(laterUpload.uploadId, 0, laterBuf, userId);
    await completeUpload(laterUpload.uploadId, userId);

    const nodesCol = await collections.nodes();
    const allFolderTree = await nodesCol
      .find({ _id: { $in: [parentFolder._id, subFolder._id, new ObjectId(directUpload.nodeId), new ObjectId(nestedUpload.nodeId), new ObjectId(laterUpload.nodeId)] } })
      .toArray();
    const effMap = await resolveEffectiveDownloadRestrictedMap(allFolderTree);
    expect(effMap.get(parentFolder._id.toString())?.effective).toBe(true);
    expect(effMap.get(subFolder._id.toString())?.effective).toBe(true);
    expect(effMap.get(directUpload.nodeId)?.effective).toBe(true);
    expect(effMap.get(nestedUpload.nodeId)?.effective).toBe(true);
    expect(effMap.get(laterUpload.nodeId)?.effective).toBe(true);

    // Attachment and un-ticketed inline requests are blocked (403); ticketed inline preview succeeds (200)
    const blockedAttachment = await contentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${nestedUpload.nodeId}/content?disposition=attachment`, {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ id: nestedUpload.nodeId }) }
    );
    expect(blockedAttachment.status).toBe(403);

    const unticketedInline = await contentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${nestedUpload.nodeId}/content?disposition=inline`, {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, "user-agent": "test-agent" },
      }),
      { params: Promise.resolve({ id: nestedUpload.nodeId }) }
    );
    expect(unticketedInline.status).toBe(403);

    const inlineTicketRes = await streamTicketRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${nestedUpload.nodeId}/stream-ticket`, {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, "user-agent": "test-agent" },
      }),
      { params: Promise.resolve({ id: nestedUpload.nodeId }) }
    );
    expect(inlineTicketRes.status).toBe(200);
    const { ticket: inlineTicket } = await inlineTicketRes.json();

    const allowedInline = await contentRoute(
      new NextRequest(
        `http://localhost:3000/api/nodes/${nestedUpload.nodeId}/content?disposition=inline&st=${encodeURIComponent(inlineTicket)}`,
        {
          method: "GET",
          headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, "user-agent": "test-agent" },
        }
      ),
      { params: Promise.resolve({ id: nestedUpload.nodeId }) }
    );
    expect(allowedInline.status).toBe(200);

    // Folder archive download is also blocked (403)
    const blockedArchive = await archiveRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${parentFolder._id.toString()}/archive`, {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ id: parentFolder._id.toString() }) }
    );
    expect(blockedArchive.status).toBe(403);

    // 3. Intentionally allow ONLY nestedUpload ("Can download" override)
    const allowFileRes = await patchNodeRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${nestedUpload.nodeId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ downloadRestricted: false }),
      }),
      { params: Promise.resolve({ id: nestedUpload.nodeId }) }
    );
    expect(allowFileRes.status).toBe(200);

    // Verify nestedUpload CAN download while directUpload & laterUpload remain blocked
    const allowedFileDownload = await contentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${nestedUpload.nodeId}/content?disposition=attachment`, {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ id: nestedUpload.nodeId }) }
    );
    expect(allowedFileDownload.status).toBe(200);
    expect(Buffer.from(await allowedFileDownload.arrayBuffer()).toString("utf8")).toBe(
      "Allowed exception lecture notes"
    );

    const siblingStillBlocked = await contentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${laterUpload.nodeId}/content?disposition=attachment`, {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ id: laterUpload.nodeId }) }
    );
    expect(siblingStillBlocked.status).toBe(403);

    // 4. Share parentFolder publicly (with allowDownload: false) -> nestedUpload override is still downloadable, siblings blocked
    const { plainToken } = await createShare({
      nodeId: parentFolder._id,
      ownerId: userId,
      kind: "public",
      role: "viewer",
      allowDownload: false,
    });

    const listedSub = await shareNodesRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/nodes?parentId=${subFolder._id.toString()}`),
      { params: Promise.resolve({ token: plainToken }) }
    );
    expect(listedSub.status).toBe(200);
    const listedData = await listedSub.json();
    const lectureItem = listedData.nodes.find((n: any) => n.name === "lecture1.pdf");
    const quizItem = listedData.nodes.find((n: any) => n.name === "quiz.pdf");
    expect(lectureItem.canDownload).toBe(true);
    expect(lectureItem.downloadRestricted).toBe(false);
    expect(quizItem.canDownload).toBe(false);
    expect(quizItem.downloadRestricted).toBe(true);

    const shareAllowedDownload = await shareContentRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/nodes/${nestedUpload.nodeId}/content?disposition=attachment`),
      { params: Promise.resolve({ token: plainToken, nodeId: nestedUpload.nodeId }) }
    );
    expect(shareAllowedDownload.status).toBe(200);

    const shareBlockedDownload = await shareContentRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/nodes/${laterUpload.nodeId}/content?disposition=attachment`),
      { params: Promise.resolve({ token: plainToken, nodeId: laterUpload.nodeId }) }
    );
    expect(shareBlockedDownload.status).toBe(404);

    // 5. Re-restricting parentFolder resets explicit child exceptions back to default restricted
    await patchNodeRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${parentFolder._id.toString()}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ downloadRestricted: true }),
      }),
      { params: Promise.resolve({ id: parentFolder._id.toString() }) }
    );
    const reblocked = await contentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${nestedUpload.nodeId}/content?disposition=attachment`, {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ id: nestedUpload.nodeId }) }
    );
    expect(reblocked.status).toBe(403);
  });
});
