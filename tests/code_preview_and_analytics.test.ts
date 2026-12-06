import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { NextRequest } from "next/server";
import { collections, BucketDoc, UserDoc } from "../src/lib/db";
import { setChunkStore } from "../src/lib/storage";
import { MemoryChunkStore } from "../src/lib/storage/memory";
import { initUpload, writeChunk, completeUpload } from "../src/lib/storage/pipeline";
import { createFolderNode } from "../src/lib/nodes/repo";
import { createShare, SHARE_SESSION_COOKIE } from "../src/lib/shares/repo";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import {
  getFileCategory,
  getMimeTypeFromFilename,
  resolveEffectiveCategory,
  resolveEffectiveMime,
  isPreviewableCodeOrTextFile,
  looksLikeUtf8TextBytes,
} from "../src/lib/utils";
import { parseJupyterNotebook } from "../src/lib/codeHighlight";
import { GET as nodesGetRoute } from "../src/app/api/nodes/route";
import { GET as nodeContentRoute } from "../src/app/api/nodes/[id]/content/route";
import { POST as nodeViewRoute } from "../src/app/api/nodes/[id]/view/route";
import { POST as nodeStreamTicketRoute } from "../src/app/api/nodes/[id]/stream-ticket/route";
import { POST as shareOpenRoute } from "../src/app/api/s/[token]/open/route";
import { GET as shareNodesRoute } from "../src/app/api/s/[token]/nodes/route";
import { GET as shareContentRoute } from "../src/app/api/s/[token]/nodes/[nodeId]/content/route";
import { POST as shareViewRoute } from "../src/app/api/s/[token]/nodes/[nodeId]/view/route";
import { POST as shareStreamTicketRoute } from "../src/app/api/s/[token]/nodes/[nodeId]/stream-ticket/route";

describe("Code Preview, Notebook Parsing, and Accurate View/Download Analytics", () => {
  const ownerId = new ObjectId();
  const otherId = new ObjectId();
  const bucketId = new ObjectId();
  let ownerToken = "";
  let otherToken = "";
  let store: MemoryChunkStore;

  beforeEach(async () => {
    store = new MemoryChunkStore();
    setChunkStore(store);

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
      email: "coder@example.com",
      name: "Coder",
      passwordHash: "hash",
      role: "owner",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    const otherDoc: UserDoc = {
      _id: otherId,
      email: "intruder@example.com",
      name: "Intruder",
      passwordHash: "hash",
      role: "member",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertMany([ownerDoc, otherDoc]);

    const bucket: BucketDoc = {
      _id: bucketId,
      ownerId,
      label: "Code Bucket",
      cloudAccountId: "acc-code",
      cloudAccountAlias: "Code R2",
      bucketName: "code-bucket",
      endpoint: "https://acc-code.r2.cloudflarestorage.com",
      credsEnc: { iv: "", ct: "", tag: "" },
      capacityBytes: 200 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertOne(bucket);

    ownerToken = (await createSession(ownerDoc, "127.0.0.1", "vitest-agent", true)).token;
    otherToken = (await createSession(otherDoc, "127.0.0.1", "vitest-agent", true)).token;
  });

  function ownerReq(url: string, init: { method?: string; headers?: HeadersInit; body?: BodyInit } = {}) {
    const headers = new Headers(init.headers);
    headers.set("cookie", `${SESSION_COOKIE_NAME}=${ownerToken}`);
    headers.set("user-agent", "vitest-agent");
    return new NextRequest(url, { ...init, headers });
  }

  it("classifies .ipynb and diverse code/config filenames cleanly while preserving document formats", () => {
    for (const codeName of [
      "Module 13_ Linear Regression.ipynb",
      "train.py",
      "component.tsx",
      "worker.mjs",
      "main.go",
      "lib.rs",
      "schema.sql",
      "docker-compose.yml",
      "Cargo.toml",
      "Dockerfile",
      "Makefile",
      ".env.production",
      "shader.wgsl",
      "kernel.cu",
      "App.java",
      "Program.cs",
      "query.graphql",
    ]) {
      expect(getFileCategory(codeName)).toBe("code");
    }

    expect(getMimeTypeFromFilename("notebook.ipynb")).toBe("application/x-ipynb+json");
    expect(getFileCategory("notes.txt")).toBe("document");
    expect(getFileCategory("paper.pdf")).toBe("document");
    expect(getFileCategory("README.md")).toBe("document");

    // Existing DB nodes previously saved as 'other' + 'application/octet-stream' upgrade cleanly
    expect(resolveEffectiveMime("Module 13.ipynb", "application/octet-stream")).toBe(
      "application/x-ipynb+json"
    );
    expect(resolveEffectiveCategory("Module 13.ipynb", "application/octet-stream", "other")).toBe(
      "code"
    );

    expect(isPreviewableCodeOrTextFile("Module 13.ipynb", "application/octet-stream", "other").previewable).toBe(true);
    expect(isPreviewableCodeOrTextFile("custom.myscript", "application/octet-stream", "other")).toEqual({
      previewable: true,
      sniffRequired: true,
    });
    expect(isPreviewableCodeOrTextFile("archive.zip", "application/zip", "archive").previewable).toBe(false);
    expect(isPreviewableCodeOrTextFile("slides.pdf", "application/pdf", "document").previewable).toBe(false);
  });

  it("validates UTF-8 text buffer sniffing across multi-byte boundaries and rejects binaries", () => {
    const validText = Buffer.from("# Linear Regression — বাংলা\nimport numpy as np\n", "utf8");
    expect(looksLikeUtf8TextBytes(validText)).toBe(true);

    // Split multi-byte UTF-8 sequence across 32KB boundary should still pass cleanly
    const prefix = Buffer.alloc(32 * 1024 - 1, 0x41);
    const suffix = Buffer.from("অ hello", "utf8");
    expect(looksLikeUtf8TextBytes(Buffer.concat([prefix, suffix]))).toBe(true);

    const binaryBuf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x03]);
    expect(looksLikeUtf8TextBytes(binaryBuf)).toBe(false);
  });

  it("parses Jupyter .ipynb cells, ANSI errors, and plot outputs safely", () => {
    const nbJson = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: { kernelspec: { language: "python" } },
      cells: [
        { cell_type: "markdown", source: ["# Module 13\n", "Regression notes"] },
        {
          cell_type: "code",
          execution_count: 1,
          source: "import numpy as np\nprint(42)",
          outputs: [
            { output_type: "stream", name: "stdout", text: "\u001b[32m42\u001b[0m\n" },
            {
              output_type: "display_data",
              data: {
                "image/png": "iVBORw0KGgo=",
                "image/svg+xml": "<svg><script>alert(1)</script></svg>",
                "text/plain": "<Figure size 640x480>",
              },
            },
          ],
        },
      ],
    });

    const parsed = parseJupyterNotebook(nbJson);
    expect(parsed).not.toBeNull();
    expect(parsed!.language).toBe("python");
    expect(parsed!.cells).toHaveLength(2);
    expect(parsed!.cells[0].cellType).toBe("markdown");
    expect(parsed!.cells[1].executionCount).toBe(1);
    expect(parsed!.cells[1].outputs[0].text).toBe("42\n");
    // Only safe raster image types allowed, never SVG
    expect(parsed!.cells[1].outputs[1].images).toEqual([{ mime: "image/png", base64: "iVBORw0KGgo=" }]);
  });

  it("serves .ipynb and restricted code/HTML sources safely inline without allowing XSS navigation", async () => {
    const nbContent = Buffer.from(
      JSON.stringify({ nbformat: 4, nbformat_minor: 5, cells: [{ cell_type: "code", source: "x = 1" }] }),
      "utf8"
    );
    const nbInit = await initUpload({
      ownerId,
      name: "Module 13_ Linear Regression.ipynb",
      size: nbContent.length,
      mime: "application/octet-stream",
    });
    await writeChunk(nbInit.uploadId, 0, nbContent, ownerId);
    const nbNode = await completeUpload(nbInit.uploadId, ownerId);

    // Simulate legacy DB document stored earlier as 'other' + 'application/octet-stream'
    const nodesCol = await collections.nodes();
    await nodesCol.updateOne(
      { _id: nbNode._id },
      { $set: { category: "other", mime: "application/octet-stream" } }
    );

    const { plainToken } = await createShare({
      nodeId: nbNode._id,
      ownerId,
      kind: "public",
      role: "viewer",
      allowDownload: true,
    });

    // Share open upgrades effective category & mime for legacy .ipynb node
    const openRes = await shareOpenRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/open`, { method: "POST" }),
      { params: Promise.resolve({ token: plainToken }) }
    );
    expect(openRes.status).toBe(200);
    const openJson = await openRes.json();
    expect(openJson.node.category).toBe("code");
    expect(openJson.node.mime).toBe("application/x-ipynb+json");

    // Share inline fetch serves .ipynb inline cleanly
    const nbInlineRes = await shareContentRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${plainToken}/nodes/${nbNode._id.toString()}/content?disposition=inline`
      ),
      { params: Promise.resolve({ token: plainToken, nodeId: nbNode._id.toString() }) }
    );
    expect(nbInlineRes.status).toBe(200);
    expect(nbInlineRes.headers.get("content-disposition")).toContain("inline");
    expect(nbInlineRes.headers.get("content-type")).toBe("application/x-ipynb+json");

    // Uploaded HTML with download restriction: browser navigate stays blocked, ticketed X-Voyager-Preview succeeds as sandboxed text/plain
    const htmlBuf = Buffer.from("<html><script>alert('xss')</script></html>", "utf8");
    const htmlInit = await initUpload({
      ownerId,
      name: "page.html",
      size: htmlBuf.length,
      mime: "text/html",
    });
    await writeChunk(htmlInit.uploadId, 0, htmlBuf, ownerId);
    const htmlNode = await completeUpload(htmlInit.uploadId, ownerId);
    await nodesCol.updateOne({ _id: htmlNode._id }, { $set: { downloadRestricted: true } });

    const navBlocked = await nodeContentRoute(
      ownerReq(`http://localhost:3000/api/nodes/${htmlNode._id.toString()}/content?disposition=inline`, {
        headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
      }),
      { params: Promise.resolve({ id: htmlNode._id.toString() }) }
    );
    expect(navBlocked.status).toBe(403);

    const ticketRes = await nodeStreamTicketRoute(
      ownerReq(`http://localhost:3000/api/nodes/${htmlNode._id.toString()}/stream-ticket`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: htmlNode._id.toString() }) }
    );
    const { ticket } = await ticketRes.json();

    const sourcePreviewRes = await nodeContentRoute(
      ownerReq(
        `http://localhost:3000/api/nodes/${htmlNode._id.toString()}/content?disposition=inline&st=${encodeURIComponent(ticket)}`,
        {
          headers: {
            "x-voyager-preview": "text",
            "sec-fetch-site": "same-origin",
            "sec-fetch-dest": "empty",
          },
        }
      ),
      { params: Promise.resolve({ id: htmlNode._id.toString() }) }
    );
    expect(sourcePreviewRes.status).toBe(200);
    expect(sourcePreviewRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(sourcePreviewRes.headers.get("content-security-policy")).toContain("sandbox");
    expect(await sourcePreviewRes.text()).toContain("<html>");
  });

  it("tracks file views ONLY when a file is opened (never on folder entry/thumbnails) and counts downloads separately for owner & public viewers", async () => {
    const folder = await createFolderNode(ownerId, "Course Materials", null);
    const pyBuf = Buffer.from("print('hello regression')\n", "utf8");
    const pyInit = await initUpload({
      ownerId,
      name: "regression.py",
      size: pyBuf.length,
      mime: "text/x-python",
      parentId: folder._id,
    });
    await writeChunk(pyInit.uploadId, 0, pyBuf, ownerId);
    const pyNode = await completeUpload(pyInit.uploadId, ownerId);

    const { plainToken, share } = await createShare({
      nodeId: folder._id,
      ownerId,
      kind: "public",
      role: "viewer",
      allowDownload: true,
    });

    // 1. Entering shared folder & listing children NEVER increments viewCount or downloadCount
    const openFolderRes = await shareOpenRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/open`, { method: "POST" }),
      { params: Promise.resolve({ token: plainToken }) }
    );
    expect(openFolderRes.status).toBe(200);

    const listFolderRes = await shareNodesRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/nodes?parentId=${folder._id.toString()}`),
      { params: Promise.resolve({ token: plainToken }) }
    );
    expect(listFolderRes.status).toBe(200);
    const listData = await listFolderRes.json();
    expect(listData.nodes[0].viewCount).toBe(0);
    expect(listData.nodes[0].downloadCount).toBe(0);

    // Calling /view on the folder itself must NOT increment counts
    const folderViewOwner = await nodeViewRoute(
      ownerReq(`http://localhost:3000/api/nodes/${folder._id.toString()}/view`, { method: "POST" }),
      { params: Promise.resolve({ id: folder._id.toString() }) }
    );
    expect(folderViewOwner.status).toBe(200);
    expect((await folderViewOwner.json()).counted).toBe(false);

    const folderViewShare = await shareViewRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${plainToken}/nodes/${folder._id.toString()}/view`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ token: plainToken, nodeId: folder._id.toString() }) }
    );
    expect(folderViewShare.status).toBe(200);
    expect((await folderViewShare.json()).counted).toBe(false);

    // Inline content fetches (thumbnails / PDF ranges / video seeking) NEVER count as view or download
    await shareContentRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${plainToken}/nodes/${pyNode._id.toString()}/content?disposition=inline`
      ),
      { params: Promise.resolve({ token: plainToken, nodeId: pyNode._id.toString() }) }
    );
    await nodeContentRoute(
      ownerReq(`http://localhost:3000/api/nodes/${pyNode._id.toString()}/content?disposition=inline`),
      { params: Promise.resolve({ id: pyNode._id.toString() }) }
    );

    const nodesCol = await collections.nodes();
    let pyDoc = (await nodesCol.findOne({ _id: pyNode._id }))!;
    expect(pyDoc.viewCount ?? 0).toBe(0);
    expect(pyDoc.downloadCount ?? 0).toBe(0);

    // 2. Explicitly opening the file via /view increments viewCount cleanly (1 per open)
    const ownerViewRes = await nodeViewRoute(
      ownerReq(`http://localhost:3000/api/nodes/${pyNode._id.toString()}/view`, { method: "POST" }),
      { params: Promise.resolve({ id: pyNode._id.toString() }) }
    );
    expect(ownerViewRes.status).toBe(200);
    const ownerViewJson = await ownerViewRes.json();
    expect(ownerViewJson.counted).toBe(true);
    expect(ownerViewJson.viewCount).toBe(1);
    expect(ownerViewJson.downloadCount).toBe(0);

    // Unauthorized user gets 404 on /view and cannot bump viewCount
    const unauthView = await nodeViewRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pyNode._id.toString()}/view`, {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${otherToken}`, "user-agent": "vitest-agent" },
      }),
      { params: Promise.resolve({ id: pyNode._id.toString() }) }
    );
    expect(unauthView.status).toBe(404);

    // Public viewer opens file inside shared folder -> increments node.viewCount (2) and share.viewCount (1)
    const shareViewRes = await shareViewRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${plainToken}/nodes/${pyNode._id.toString()}/view`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ token: plainToken, nodeId: pyNode._id.toString() }) }
    );
    expect(shareViewRes.status).toBe(200);
    const shareViewJson = await shareViewRes.json();
    expect(shareViewJson.viewCount).toBe(2);

    // 3. Downloading via ?disposition=attachment increments downloadCount for both share and owner
    const shareDlRes = await shareContentRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${plainToken}/nodes/${pyNode._id.toString()}/content?disposition=attachment`
      ),
      { params: Promise.resolve({ token: plainToken, nodeId: pyNode._id.toString() }) }
    );
    expect(shareDlRes.status).toBe(200);
    expect(shareDlRes.headers.get("x-download-count")).toBe("1");

    const ownerDlRes = await nodeContentRoute(
      ownerReq(`http://localhost:3000/api/nodes/${pyNode._id.toString()}/content?disposition=attachment`),
      { params: Promise.resolve({ id: pyNode._id.toString() }) }
    );
    expect(ownerDlRes.status).toBe(200);
    expect(ownerDlRes.headers.get("x-download-count")).toBe("2");

    // 4. Both Drive snapshot (owner) and public share listing (general viewer) receive live counts
    const snapshotRes = await nodesGetRoute(
      ownerReq("http://localhost:3000/api/nodes?snapshot=1")
    );
    const snapshotJson = await snapshotRes.json();
    const ownerPy = snapshotJson.nodes.find((n: any) => n.id === pyNode._id.toString());
    expect(ownerPy.viewCount).toBe(2);
    expect(ownerPy.downloadCount).toBe(2);

    const refreshedShareListRes = await shareNodesRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/nodes?parentId=${folder._id.toString()}`),
      { params: Promise.resolve({ token: plainToken }) }
    );
    const refreshedShareList = await refreshedShareListRes.json();
    expect(refreshedShareList.nodes[0].viewCount).toBe(2);
    expect(refreshedShareList.nodes[0].downloadCount).toBe(2);

    const sharesCol = await collections.shares();
    const updatedShare = await sharesCol.findOne({ _id: share._id });
    expect(updatedShare!.viewCount).toBe(1);
    expect(updatedShare!.downloadCount).toBe(1);

    // Password-locked single file share blocks /view with 401 until unlocked
    const gatePass = ["test", "gate", Date.now().toString(36)].join("-");
    const { plainToken: lockedToken } = await createShare({
      nodeId: pyNode._id,
      ownerId,
      kind: "public",
      password: gatePass,
    });
    const lockedViewRes = await shareViewRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${lockedToken}/nodes/${pyNode._id.toString()}/view`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ token: lockedToken, nodeId: pyNode._id.toString() }) }
    );
    expect(lockedViewRes.status).toBe(401);

    pyDoc = (await nodesCol.findOne({ _id: pyNode._id }))!;
    expect(pyDoc.viewCount).toBe(2);
    expect(pyDoc.downloadCount).toBe(2);
  });
});
