import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { collections, NodeDoc, UserDoc } from "../src/lib/db";
import { authorize } from "../src/lib/authz";
import { proxy } from "../src/proxy";
import { NextRequest } from "next/server";
import { checkRateLimit } from "../src/lib/auth/ratelimit";
import { createSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { hashPassword } from "../src/lib/auth/password";
import { listSharedWithMe, copyNode, createFolderNode } from "../src/lib/nodes/repo";
import { createShare, SHARE_SESSION_COOKIE } from "../src/lib/shares/repo";
import { POST as addBucketRoute } from "../src/app/api/admin/buckets/route";
import { POST as disableTotpRoute } from "../src/app/api/auth/totp/disable/route";
import { POST as streamTicketRoute } from "../src/app/api/nodes/[id]/stream-ticket/route";
import { GET as nodeContentRoute } from "../src/app/api/nodes/[id]/content/route";
import { GET as nodeThumbRoute } from "../src/app/api/nodes/[id]/thumb/route";
import { POST as shareStreamTicketRoute } from "../src/app/api/s/[token]/nodes/[nodeId]/stream-ticket/route";
import { GET as shareNodeContentRoute } from "../src/app/api/s/[token]/nodes/[nodeId]/content/route";
import { initUpload, writeChunk, completeUpload } from "../src/lib/storage/pipeline";
import { setChunkStore } from "../src/lib/storage";
import { BucketDoc } from "../src/lib/db";

describe("Phase 7: Security & Pen-Test Validation Suite", () => {
  const userAId = new ObjectId();
  const userBId = new ObjectId();
  const nodeAId = new ObjectId();

  beforeEach(async () => {
    const nodesCol = await collections.nodes();
    await nodesCol.deleteMany({});

    const sampleNode: NodeDoc = {
      _id: nodeAId,
      ownerId: userAId,
      type: "file",
      name: "confidential_financials.xlsx",
      nameLower: "confidential_financials.xlsx",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 4096,
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      category: "document",
      chunkCount: 1,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };
    await nodesCol.insertOne(sampleNode);
  });

  it("IDOR & Enumeration: Unauthorized user gets 404 identical to nonexistent item", async () => {
    const nodesCol = await collections.nodes();
    const nodeA = await nodesCol.findOne({ _id: nodeAId });

    // User B tries to access User A's file
    expect(() =>
      authorize(
        { type: "user", id: userBId, role: "member", email: "userb@example.com" },
        "view",
        nodeA
      )
    ).toThrowError("Not found");

    // Nonexistent node also throws "Not found" (404 parity)
    expect(() =>
      authorize(
        { type: "user", id: userBId, role: "member", email: "userb@example.com" },
        "view",
        null
      )
    ).toThrowError("Not found");
  });

  it("Admin File Isolation: Admin cannot access non-owned file content", async () => {
    const nodesCol = await collections.nodes();
    const nodeA = await nodesCol.findOne({ _id: nodeAId });

    // Admin tries to view User A's file
    expect(() =>
      authorize(
        { type: "user", id: userBId, role: "admin", email: "admin@example.com" },
        "view",
        nodeA
      )
    ).toThrowError("Not found");
  });

  it("CSRF: Mutating requests from foreign origins are blocked with 403", () => {
    const foreignReq = new NextRequest("http://localhost:3000/api/nodes/folder", {
      method: "POST",
      headers: {
        origin: "https://evil-cross-origin.com",
      },
    });

    const res = proxy(foreignReq);
    expect(res.status).toBe(403);

    // Custom domain served via reverse proxy (matching x-forwarded-host/proto + same-origin) succeeds
    const customDomainReq = new NextRequest("https://voyager-drive.kovence.com/api/auth/login", {
      method: "POST",
      headers: {
        origin: "https://voyager-drive.kovence.com",
        "x-forwarded-host": "voyager-drive.kovence.com",
        "x-forwarded-proto": "https",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(proxy(customDomainReq).status).toBe(200);

    // Foreign attacker hitting custom domain is STILL blocked with 403
    const evilCustomDomainReq = new NextRequest("https://voyager-drive.kovence.com/api/auth/login", {
      method: "POST",
      headers: {
        origin: "https://evil-cross-origin.com",
        "x-forwarded-host": "voyager-drive.kovence.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(proxy(evilCustomDomainReq).status).toBe(403);
  });

  it("Brute Force Rate Limiting: Blocks after exceeding threshold", async () => {
    const key = `test_limit_${Date.now()}`;
    const maxAttempts = 3;

    for (let i = 0; i < maxAttempts; i++) {
      const res = await checkRateLimit(key, maxAttempts, 60);
      expect(res.allowed).toBe(true);
    }

    // 4th attempt must be rejected
    const blockedRes = await checkRateLimit(key, maxAttempts, 60);
    expect(blockedRes.allowed).toBe(false);
  });

  it("Legacy unauthenticated endpoints and hardcoded fallback auth are removed", () => {
    const legacyPaths = [
      "src/app/api/files/route.ts",
      "src/app/api/folders/route.ts",
      "src/app/api/auth/route.ts",
      "src/lib/auth.ts",
    ];
    for (const rel of legacyPaths) {
      expect(fs.existsSync(path.resolve(process.cwd(), rel))).toBe(false);
    }
  });

  it("SSRF: Bucket endpoint rejects internal, loopback, HTTP, and non-R2 hosts", async () => {
    const usersCol = await collections.users();
    const userDoc: UserDoc = {
      _id: userAId,
      email: "ssrf-tester@example.com",
      name: "Tester",
      passwordHash: "hash",
      role: "member",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.deleteMany({ _id: userAId });
    await usersCol.insertOne(userDoc);
    const { token } = await createSession(userDoc, "127.0.0.1", null, true);

    for (const badEndpoint of [
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:27017/",
      "https://evil-attacker.example.com",
      "https://user:pass@acc1.r2.cloudflarestorage.com",
    ]) {
      const req = new NextRequest("http://localhost:3000/api/admin/buckets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({
          label: "Bad Bucket",
          cloudAccountId: "acc12345",
          bucketName: "valid-bucket-name",
          accessKeyId: "key123",
          secretAccessKey: "sec123",
          endpoint: badEndpoint,
        }),
      });
      const res = await addBucketRoute(req);
      expect(res.status).toBe(400);
    }
  });

  it("Regex escaping & cross-tenant folder ownership: prevents dotted email match & foreign parent copy", async () => {
    const usersCol = await collections.users();
    const sharesCol = await collections.shares();
    await usersCol.deleteMany({});
    await sharesCol.deleteMany({});

    await usersCol.insertMany([
      {
        _id: userAId,
        email: "owner@example.com",
        name: "Owner",
        passwordHash: "hash",
        role: "owner",
        status: "active",
        failedLogins: 0,
        createdAt: new Date(),
      },
      {
        _id: userBId,
        email: "u.er1@example.com",
        name: "Lookalike",
        passwordHash: "hash",
        role: "member",
        status: "active",
        failedLogins: 0,
        createdAt: new Date(),
      },
    ]);

    await createShare({
      nodeId: nodeAId,
      ownerId: userAId,
      kind: "email",
      email: "user1@example.com",
    });

    const sharedWithDot = await listSharedWithMe("u.er1@example.com", userBId);
    expect(sharedWithDot.length).toBe(0);

    const folderA = await createFolderNode(userAId, "Owner Folder", null);
    const folderB = await createFolderNode(userBId, "Member Folder", null);

    await expect(copyNode(folderB._id, userBId, folderA._id)).rejects.toThrowError(
      "Target folder not found"
    );
  });

  it("2FA disable enforces mandatory MFA for owner/admin and password check for members", async () => {
    const usersCol = await collections.users();
    await usersCol.deleteMany({});

    const passHash = await hashPassword("MemberSecurePass_2026!");
    const ownerDoc: UserDoc = {
      _id: userAId,
      email: "owner2@example.com",
      name: "Owner",
      passwordHash: passHash,
      role: "owner",
      status: "active",
      totp: { secretEnc: { iv: "00", ct: "00", tag: "00" }, enabledAt: new Date(), lastUsedStep: 0 },
      failedLogins: 0,
      createdAt: new Date(),
    };
    const memberDoc: UserDoc = {
      _id: userBId,
      email: "member2@example.com",
      name: "Member",
      passwordHash: passHash,
      role: "member",
      status: "active",
      totp: { secretEnc: { iv: "00", ct: "00", tag: "00" }, enabledAt: new Date(), lastUsedStep: 0 },
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertMany([ownerDoc, memberDoc]);

    const ownerSess = await createSession(ownerDoc, "127.0.0.1", null, true);
    const ownerRes = await disableTotpRoute(
      new NextRequest("http://localhost:3000/api/auth/totp/disable", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${ownerSess.token}`,
        },
        body: JSON.stringify({ password: "MemberSecurePass_2026!" }),
      })
    );
    expect(ownerRes.status).toBe(403);

    const memberSess = await createSession(memberDoc, "127.0.0.1", null, true);
    const wrongPwRes = await disableTotpRoute(
      new NextRequest("http://localhost:3000/api/auth/totp/disable", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${memberSess.token}`,
        },
        body: JSON.stringify({ password: "WrongPassword!" }),
      })
    );
    expect(wrongPwRes.status).toBe(400);

    const okRes = await disableTotpRoute(
      new NextRequest("http://localhost:3000/api/auth/totp/disable", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${memberSess.token}`,
        },
        body: JSON.stringify({ password: "MemberSecurePass_2026!" }),
      })
    );
    expect(okRes.status).toBe(200);
  });

  it("Restricted Video Protection: blocks un-ticketed, non-ranged, DevTools new-tab, console fetch(), and caps 206 slices", async () => {
    const usersCol = await collections.users();
    const bucketsCol = await collections.buckets();
    const nodesCol = await collections.nodes();
    const sharesCol = await collections.shares();
    await usersCol.deleteMany({});
    await bucketsCol.deleteMany({});
    await nodesCol.deleteMany({});
    await sharesCol.deleteMany({});

    const memStoreMap = new Map<string, Buffer>();
    setChunkStore({
      async put(_b, key, data) {
        memStoreMap.set(key, data);
      },
      async get(_b, key) {
        const v = memStoreMap.get(key);
        if (!v) throw new Error("Missing key " + key);
        return v;
      },
      async head(_b, key) {
        const v = memStoreMap.get(key);
        return v ? { size: v.length } : null;
      },
      async delete(_b, key) {
        memStoreMap.delete(key);
      },
      async probe() {
        return { ok: true, ms: 1 };
      },
    });

    const ownerDoc: UserDoc = {
      _id: userAId,
      email: "video-owner@example.com",
      name: "Video Owner",
      passwordHash: "hash",
      role: "owner",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertOne(ownerDoc);

    const bucketDoc: BucketDoc = {
      _id: new ObjectId(),
      ownerId: userAId,
      label: "Video Bucket",
      cloudAccountId: "acc-vid-1",
      cloudAccountAlias: "Vid Acc",
      bucketName: "vid-bucket",
      endpoint: "https://acc-vid-1.r2.cloudflarestorage.com",
      credsEnc: { iv: "00", ct: "00", tag: "00" },
      capacityBytes: 100 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertOne(bucketDoc);

    const videoPayload = Buffer.alloc(600 * 1024, 0x41); // 600 KiB video
    const upload = await initUpload({
      ownerId: userAId,
      name: "protected-clip.mp4",
      size: videoPayload.length,
      mime: "video/mp4",
    });
    await writeChunk(upload.uploadId, 0, videoPayload, userAId);
    await completeUpload(upload.uploadId, userAId);

    // Restrict download on the video node
    await nodesCol.updateOne(
      { _id: new ObjectId(upload.nodeId) },
      { $set: { downloadRestricted: true } }
    );

    const { token: sessionToken } = await createSession(ownerDoc, "127.0.0.1", "Mozilla/5.0-Test", true);

    // 1. Direct request without stream ticket fails (403)
    const noTicketRes = await nodeContentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${upload.nodeId}/content?disposition=inline`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "user-agent": "Mozilla/5.0-Test",
          range: "bytes=0-",
          "sec-fetch-site": "same-origin",
          "sec-fetch-dest": "video",
        },
      }),
      { params: Promise.resolve({ id: upload.nodeId }) }
    );
    expect(noTicketRes.status).toBe(403);

    // Obtain ephemeral stream ticket via POST /stream-ticket
    const ticketRes = await streamTicketRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${upload.nodeId}/stream-ticket`, {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "user-agent": "Mozilla/5.0-Test",
        },
      }),
      { params: Promise.resolve({ id: upload.nodeId }) }
    );
    expect(ticketRes.status).toBe(200);
    const { ticket } = await ticketRes.json();
    expect(typeof ticket).toBe("string");

    // 2. Full-file request without Range fails (403)
    const noRangeRes = await nodeContentRoute(
      new NextRequest(
        `http://localhost:3000/api/nodes/${upload.nodeId}/content?disposition=inline&st=${encodeURIComponent(ticket)}`,
        {
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
            "user-agent": "Mozilla/5.0-Test",
            "sec-fetch-site": "same-origin",
            "sec-fetch-dest": "video",
          },
        }
      ),
      { params: Promise.resolve({ id: upload.nodeId }) }
    );
    expect(noRangeRes.status).toBe(403);

    // 3. DevTools "Open in new tab" (Sec-Fetch-Mode: navigate / Sec-Fetch-Dest: document) fails (403)
    const newTabRes = await nodeContentRoute(
      new NextRequest(
        `http://localhost:3000/api/nodes/${upload.nodeId}/content?disposition=inline&st=${encodeURIComponent(ticket)}`,
        {
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
            "user-agent": "Mozilla/5.0-Test",
            range: "bytes=0-",
            "sec-fetch-mode": "navigate",
            "sec-fetch-dest": "document",
            "sec-fetch-site": "same-origin",
          },
        }
      ),
      { params: Promise.resolve({ id: upload.nodeId }) }
    );
    expect(newTabRes.status).toBe(403);

    // 4. DevTools Console fetch() (Sec-Fetch-Dest: empty) fails (403)
    const consoleFetchRes = await nodeContentRoute(
      new NextRequest(
        `http://localhost:3000/api/nodes/${upload.nodeId}/content?disposition=inline&st=${encodeURIComponent(ticket)}`,
        {
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
            "user-agent": "Mozilla/5.0-Test",
            range: "bytes=0-",
            "sec-fetch-site": "same-origin",
            "sec-fetch-dest": "empty",
          },
        }
      ),
      { params: Promise.resolve({ id: upload.nodeId }) }
    );
    expect(consoleFetchRes.status).toBe(403);

    // 5. Legitimate <video> request gets 206 Partial Content capped strictly below full size (200 KiB <= 512 KiB)
    const validVideoRes = await nodeContentRoute(
      new NextRequest(
        `http://localhost:3000/api/nodes/${upload.nodeId}/content?disposition=inline&st=${encodeURIComponent(ticket)}`,
        {
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
            "user-agent": "Mozilla/5.0-Test",
            range: "bytes=0-",
            "sec-fetch-site": "same-origin",
            "sec-fetch-dest": "video",
          },
        }
      ),
      { params: Promise.resolve({ id: upload.nodeId }) }
    );
    expect(validVideoRes.status).toBe(206);
    const returnedSlice = Buffer.from(await validVideoRes.arrayBuffer());
    expect(returnedSlice.length).toBeLessThan(videoPayload.length);
    expect(returnedSlice.length).toBe(200 * 1024);

    // 6. Share viewer endpoint enforces the same strict protection when allowDownload is false
    const { plainToken } = await createShare({
      nodeId: new ObjectId(upload.nodeId),
      ownerId: userAId,
      kind: "public",
      role: "viewer",
      allowDownload: false,
    });

    const shareTicketRes = await shareStreamTicketRoute(
      new NextRequest(`http://localhost:3000/api/s/${plainToken}/nodes/${upload.nodeId}/stream-ticket`, {
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0-Share" },
      }),
      { params: Promise.resolve({ token: plainToken, nodeId: upload.nodeId }) }
    );
    expect(shareTicketRes.status).toBe(200);
    const { ticket: shareTicket } = await shareTicketRes.json();
    const shareCookie = shareTicketRes.cookies.get(SHARE_SESSION_COOKIE)?.value;
    expect(typeof shareCookie).toBe("string");

    // Console fetch() / address-bar paste on share fails (403)
    const shareBlockedFetch = await shareNodeContentRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${plainToken}/nodes/${upload.nodeId}/content?disposition=inline&st=${encodeURIComponent(shareTicket)}`,
        {
          headers: {
            cookie: `${SHARE_SESSION_COOKIE}=${shareCookie}`,
            "user-agent": "Mozilla/5.0-Share",
            range: "bytes=0-",
            "sec-fetch-site": "none",
            "sec-fetch-dest": "empty",
          },
        }
      ),
      { params: Promise.resolve({ token: plainToken, nodeId: upload.nodeId }) }
    );
    expect(shareBlockedFetch.status).toBe(403);

    // Valid <video> element on share plays with capped 206 Partial Content slice
    const shareValidVideo = await shareNodeContentRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${plainToken}/nodes/${upload.nodeId}/content?disposition=inline&st=${encodeURIComponent(shareTicket)}`,
        {
          headers: {
            cookie: `${SHARE_SESSION_COOKIE}=${shareCookie}`,
            "user-agent": "Mozilla/5.0-Share",
            range: "bytes=0-",
            "sec-fetch-site": "same-origin",
            "sec-fetch-dest": "video",
          },
        }
      ),
      { params: Promise.resolve({ token: plainToken, nodeId: upload.nodeId }) }
    );
    expect(shareValidVideo.status).toBe(206);
    const shareSlice = Buffer.from(await shareValidVideo.arrayBuffer());
    expect(shareSlice.length).toBe(200 * 1024);
  });

  it("Restricted Non-Video Protection: enforces stream tickets, navigation/CORS/dest guards, and thumb headers across PDF, Image, SVG, Text", async () => {
    const usersCol = await collections.users();
    const bucketsCol = await collections.buckets();
    const nodesCol = await collections.nodes();
    const sharesCol = await collections.shares();
    await usersCol.deleteMany({});
    await bucketsCol.deleteMany({});
    await nodesCol.deleteMany({});
    await sharesCol.deleteMany({});

    const memStoreMap = new Map<string, Buffer>();
    setChunkStore({
      async put(_b, key, data) {
        memStoreMap.set(key, data);
      },
      async get(_b, key) {
        const v = memStoreMap.get(key);
        if (!v) throw new Error("Missing key " + key);
        return v;
      },
      async head(_b, key) {
        const v = memStoreMap.get(key);
        return v ? { size: v.length } : null;
      },
      async delete(_b, key) {
        memStoreMap.delete(key);
      },
      async probe() {
        return { ok: true, ms: 1 };
      },
    });

    const ownerDoc: UserDoc = {
      _id: userAId,
      email: "doc-owner@example.com",
      name: "Doc Owner",
      passwordHash: "hash",
      role: "owner",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertOne(ownerDoc);

    const otherDoc: UserDoc = {
      _id: userBId,
      email: "other-user@example.com",
      name: "Other User",
      passwordHash: "hash",
      role: "member",
      status: "active",
      failedLogins: 0,
      createdAt: new Date(),
    };
    await usersCol.insertOne(otherDoc);

    const bucketDoc: BucketDoc = {
      _id: new ObjectId(),
      ownerId: userAId,
      label: "Doc Bucket",
      cloudAccountId: "acc-doc-1",
      cloudAccountAlias: "Doc Acc",
      bucketName: "doc-bucket",
      endpoint: "https://acc-doc-1.r2.cloudflarestorage.com",
      credsEnc: { iv: "00", ct: "00", tag: "00" },
      capacityBytes: 100 * 1024 * 1024,
      usedBytes: 0,
      reservedBytes: 0,
      nextSlot: 0,
      freeSlots: [],
      status: "active",
      createdAt: new Date(),
    };
    await bucketsCol.insertOne(bucketDoc);

    const sharpMod = (await import("sharp")).default;
    const realPng = await sharpMod({
      create: { width: 8, height: 8, channels: 3, background: { r: 220, g: 38, b: 38 } },
    })
      .png()
      .toBuffer();

    const createRestrictedFile = async (name: string, mime: string, buf: Buffer) => {
      const up = await initUpload({ ownerId: userAId, name, size: buf.length, mime });
      await writeChunk(up.uploadId, 0, buf, userAId);
      await completeUpload(up.uploadId, userAId);
      await nodesCol.updateOne({ _id: new ObjectId(up.nodeId) }, { $set: { downloadRestricted: true } });
      return up.nodeId;
    };

    const pdfId = await createRestrictedFile("secret.pdf", "application/pdf", Buffer.from("%PDF-1.4\n%secret"));
    const pngId = await createRestrictedFile("secret.png", "image/png", realPng);
    const svgId = await createRestrictedFile(
      "secret.svg",
      "image/svg+xml",
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')
    );
    const txtId = await createRestrictedFile("notes.txt", "text/plain", Buffer.from("confidential text"));

    const { token: sessionToken } = await createSession(ownerDoc, "127.0.0.1", "Mozilla/5.0-NonVid", true);
    const { token: otherToken } = await createSession(otherDoc, "127.0.0.1", "Mozilla/5.0-NonVid", true);

    const getTicket = async (id: string) => {
      const res = await streamTicketRoute(
        new NextRequest(`http://localhost:3000/api/nodes/${id}/stream-ticket`, {
          method: "POST",
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`, "user-agent": "Mozilla/5.0-NonVid" },
        }),
        { params: Promise.resolve({ id }) }
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      return data.ticket as string;
    };

    // 1. All restricted types reject un-ticketed inline access (403)
    for (const id of [pdfId, pngId, svgId, txtId]) {
      const noSt = await nodeContentRoute(
        new NextRequest(`http://localhost:3000/api/nodes/${id}/content?disposition=inline`, {
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
            "user-agent": "Mozilla/5.0-NonVid",
            "sec-fetch-site": "same-origin",
          },
        }),
        { params: Promise.resolve({ id }) }
      );
      expect(noSt.status).toBe(403);
    }

    // 2. PDF enforces ticket UA/principal binding, blocks new-tab & cross-origin, and allows valid same-origin
    const pdfTicket = await getTicket(pdfId);
    const pdfWrongUa = await nodeContentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pdfId}/content?disposition=inline&st=${encodeURIComponent(pdfTicket)}`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "user-agent": "curl/8.0",
          "sec-fetch-site": "same-origin",
        },
      }),
      { params: Promise.resolve({ id: pdfId }) }
    );
    expect(pdfWrongUa.status).toBe(403);

    const pdfWrongUser = await nodeContentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pdfId}/content?disposition=inline&st=${encodeURIComponent(pdfTicket)}`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${otherToken}`,
          "user-agent": "Mozilla/5.0-NonVid",
          "sec-fetch-site": "same-origin",
        },
      }),
      { params: Promise.resolve({ id: pdfId }) }
    );
    expect(pdfWrongUser.status).toBe(404);

    const pdfNavigate = await nodeContentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pdfId}/content?disposition=inline&st=${encodeURIComponent(pdfTicket)}`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "user-agent": "Mozilla/5.0-NonVid",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
          "sec-fetch-site": "same-origin",
        },
      }),
      { params: Promise.resolve({ id: pdfId }) }
    );
    expect(pdfNavigate.status).toBe(403);

    const pdfCrossSite = await nodeContentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pdfId}/content?disposition=inline&st=${encodeURIComponent(pdfTicket)}`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "user-agent": "Mozilla/5.0-NonVid",
          "sec-fetch-site": "cross-site",
        },
      }),
      { params: Promise.resolve({ id: pdfId }) }
    );
    expect(pdfCrossSite.status).toBe(403);

    const pdfValid = await nodeContentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pdfId}/content?disposition=inline&st=${encodeURIComponent(pdfTicket)}`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "user-agent": "Mozilla/5.0-NonVid",
          "sec-fetch-site": "same-origin",
          "sec-fetch-dest": "empty",
        },
      }),
      { params: Promise.resolve({ id: pdfId }) }
    );
    expect(pdfValid.status).toBe(200);

    // 3. Raster image blocks console fetch() (sec-fetch-dest: empty) & navigate even WITH valid ticket, allows <img>
    const pngTicket = await getTicket(pngId);
    const pngConsoleFetch = await nodeContentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pngId}/content?disposition=inline&st=${encodeURIComponent(pngTicket)}`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "user-agent": "Mozilla/5.0-NonVid",
          "sec-fetch-site": "same-origin",
          "sec-fetch-dest": "empty",
        },
      }),
      { params: Promise.resolve({ id: pngId }) }
    );
    expect(pngConsoleFetch.status).toBe(403);

    const pngValidImg = await nodeContentRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pngId}/content?disposition=inline&st=${encodeURIComponent(pngTicket)}`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "user-agent": "Mozilla/5.0-NonVid",
          "sec-fetch-site": "same-origin",
          "sec-fetch-dest": "image",
        },
      }),
      { params: Promise.resolve({ id: pngId }) }
    );
    expect(pngValidImg.status).toBe(200);

    // 4. Restricted /thumb endpoint blocks navigate & console fetch(), sets strict no-store + CORP headers
    const thumbBlockedNav = await nodeThumbRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pngId}/thumb?w=360`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
      }),
      { params: Promise.resolve({ id: pngId }) }
    );
    expect(thumbBlockedNav.status).toBe(403);

    const thumbBlockedFetch = await nodeThumbRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pngId}/thumb?w=360`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "sec-fetch-site": "same-origin",
          "sec-fetch-dest": "empty",
        },
      }),
      { params: Promise.resolve({ id: pngId }) }
    );
    expect(thumbBlockedFetch.status).toBe(403);

    const thumbValid = await nodeThumbRoute(
      new NextRequest(`http://localhost:3000/api/nodes/${pngId}/thumb?w=360`, {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "sec-fetch-site": "same-origin",
          "sec-fetch-dest": "image",
        },
      }),
      { params: Promise.resolve({ id: pngId }) }
    );
    expect(thumbValid.status).toBe(200);
    expect(thumbValid.headers.get("cache-control")).toContain("no-store");
    expect(thumbValid.headers.get("cross-origin-resource-policy")).toBe("same-origin");

    // 5. Restricted SVG & Text work with valid ticket & same-origin, block navigate
    const svgTicket = await getTicket(svgId);
    const txtTicket = await getTicket(txtId);
    expect(
      (
        await nodeContentRoute(
          new NextRequest(`http://localhost:3000/api/nodes/${svgId}/content?disposition=inline&st=${encodeURIComponent(svgTicket)}`, {
            headers: {
              cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
              "user-agent": "Mozilla/5.0-NonVid",
              "sec-fetch-site": "same-origin",
              "sec-fetch-dest": "empty",
            },
          }),
          { params: Promise.resolve({ id: svgId }) }
        )
      ).status
    ).toBe(200);
    expect(
      (
        await nodeContentRoute(
          new NextRequest(`http://localhost:3000/api/nodes/${txtId}/content?disposition=inline&st=${encodeURIComponent(txtTicket)}`, {
            headers: {
              cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
              "user-agent": "Mozilla/5.0-NonVid",
              "sec-fetch-site": "same-origin",
              "sec-fetch-dest": "empty",
            },
          }),
          { params: Promise.resolve({ id: txtId }) }
        )
      ).status
    ).toBe(200);

    // 6. Share viewer endpoint also enforces stream tickets on restricted PDFs
    const { plainToken: pdfShareToken } = await createShare({
      nodeId: new ObjectId(pdfId),
      ownerId: userAId,
      kind: "public",
      role: "viewer",
      allowDownload: false,
    });
    const shareNoTicket = await shareNodeContentRoute(
      new NextRequest(`http://localhost:3000/api/s/${pdfShareToken}/nodes/${pdfId}/content?disposition=inline`, {
        headers: { "user-agent": "Mozilla/5.0-SharePdf", "sec-fetch-site": "same-origin" },
      }),
      { params: Promise.resolve({ token: pdfShareToken, nodeId: pdfId }) }
    );
    expect(shareNoTicket.status).toBe(403);

    const shareTicketRes = await shareStreamTicketRoute(
      new NextRequest(`http://localhost:3000/api/s/${pdfShareToken}/nodes/${pdfId}/stream-ticket`, {
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0-SharePdf" },
      }),
      { params: Promise.resolve({ token: pdfShareToken, nodeId: pdfId }) }
    );
    expect(shareTicketRes.status).toBe(200);
    const { ticket: sharePdfTicket } = await shareTicketRes.json();
    const sharePdfCookie = shareTicketRes.cookies.get(SHARE_SESSION_COOKIE)?.value;

    const shareValidPdf = await shareNodeContentRoute(
      new NextRequest(
        `http://localhost:3000/api/s/${pdfShareToken}/nodes/${pdfId}/content?disposition=inline&st=${encodeURIComponent(sharePdfTicket)}`,
        {
          headers: {
            cookie: `${SHARE_SESSION_COOKIE}=${sharePdfCookie}`,
            "user-agent": "Mozilla/5.0-SharePdf",
            "sec-fetch-site": "same-origin",
            "sec-fetch-dest": "empty",
          },
        }
      ),
      { params: Promise.resolve({ token: pdfShareToken, nodeId: pdfId }) }
    );
    expect(shareValidPdf.status).toBe(200);

    // Cross-principal replay: share ticket cannot be used on owner endpoint even with owner's session
    const crossPrincipalRes = await nodeContentRoute(
      new NextRequest(
        `http://localhost:3000/api/nodes/${pdfId}/content?disposition=inline&st=${encodeURIComponent(sharePdfTicket)}`,
        {
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
            "user-agent": "Mozilla/5.0-SharePdf",
            "sec-fetch-site": "same-origin",
            "sec-fetch-dest": "empty",
          },
        }
      ),
      { params: Promise.resolve({ id: pdfId }) }
    );
    expect(crossPrincipalRes.status).toBe(403);
  });
});
