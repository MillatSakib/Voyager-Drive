import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { createShare, getValidShareByToken, requestShareOtp } from "../src/lib/shares/repo";
import { collections, ShareDoc, NodeDoc } from "../src/lib/db";
import { authorize } from "../src/lib/authz";

describe("Phase 5: Sharing & Access Control Acceptance Tests", () => {
  const ownerId = new ObjectId();
  const fileId = new ObjectId();
  const folderId = new ObjectId();
  const siblingId = new ObjectId();

  beforeEach(async () => {
    const nodesCol = await collections.nodes();
    await nodesCol.deleteMany({});
    const sharesCol = await collections.shares();
    await sharesCol.deleteMany({});
    const otpsCol = await collections.otps();
    await otpsCol.deleteMany({});

    // Seed shared folder and sibling folder
    const folderDoc: NodeDoc = {
      _id: folderId,
      ownerId,
      type: "folder",
      name: "Shared Project",
      nameLower: "shared project",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 0,
      mime: "application/x-directory",
      category: "folder",
      chunkCount: 0,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };
    await nodesCol.insertOne(folderDoc);

    const siblingDoc: NodeDoc = {
      _id: siblingId,
      ownerId,
      type: "folder",
      name: "Private Sibling",
      nameLower: "private sibling",
      parentId: null,
      ancestors: [],
      status: "ready",
      size: 0,
      mime: "application/x-directory",
      category: "folder",
      chunkCount: 0,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };
    await nodesCol.insertOne(siblingDoc);

    // File inside shared folder
    const fileDoc: NodeDoc = {
      _id: fileId,
      ownerId,
      type: "file",
      name: "design.png",
      nameLower: "design.png",
      parentId: folderId,
      ancestors: [folderId],
      status: "ready",
      size: 2048,
      mime: "image/png",
      category: "image",
      chunkCount: 1,
      protection: "standard",
      health: "ok",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastAccessedAt: new Date(),
    };
    await nodesCol.insertOne(fileDoc);
  });

  it("ensures wrong email CANNOT receive OTP for an email-gated share", async () => {
    const targetEmail = "invited.partner@company.com";
    const { share } = await createShare({
      nodeId: fileId,
      ownerId,
      kind: "email",
      email: targetEmail,
      role: "viewer",
    });

    const otpsCol = await collections.otps();

    // Attacker tries with a different email
    await requestShareOtp(share, "attacker@evil.com", "127.0.0.1");
    const attackerOtp = await otpsCol.findOne({ email: "attacker@evil.com" });
    expect(attackerOtp).toBeNull(); // NEVER created or sent!

    // Legitimate invited email requests OTP
    await requestShareOtp(share, targetEmail, "127.0.0.1");
    const legitimateOtp = await otpsCol.findOne({ email: targetEmail });
    expect(legitimateOtp).not.toBeNull();
    expect(legitimateOtp?.email).toBe(targetEmail);
  });

  it("throws 404 for expired, revoked, or over-limit share links", async () => {
    // 1. Expired share link
    const { plainToken: expiredToken, share: expiredShare } = await createShare({
      nodeId: fileId,
      ownerId,
      kind: "public",
      expiresAt: new Date(Date.now() - 1000), // in the past
    });

    await expect(getValidShareByToken(expiredToken)).rejects.toThrow("Share link has expired");

    // 2. Revoked share link
    const { plainToken: revokedToken, share: revokedShare } = await createShare({
      nodeId: fileId,
      ownerId,
      kind: "public",
    });
    const sharesCol = await collections.shares();
    await sharesCol.updateOne({ _id: revokedShare._id }, { $set: { revokedAt: new Date() } });

    await expect(getValidShareByToken(revokedToken)).rejects.toThrow("revoked");

    // 3. View limit exceeded share link
    const { plainToken: limitToken, share: limitShare } = await createShare({
      nodeId: fileId,
      ownerId,
      kind: "public",
      maxViews: 2,
    });
    await sharesCol.updateOne({ _id: limitShare._id }, { $set: { viewCount: 2 } });

    await expect(getValidShareByToken(limitToken)).rejects.toThrow("limit exceeded");
  });

  it("enforces folder-share confinement: share cannot reach sibling nodes", async () => {
    const { share } = await createShare({
      nodeId: folderId,
      ownerId,
      kind: "public",
      role: "viewer",
    });

    const nodesCol = await collections.nodes();
    const sharedChild = await nodesCol.findOne({ _id: fileId });
    const siblingNode = await nodesCol.findOne({ _id: siblingId });

    // Shared child inside folder is authorized
    expect(
      authorize(
        {
          type: "share",
          shareId: share._id,
          role: "viewer",
          allowDownload: true,
          nodeId: folderId,
        },
        "view",
        sharedChild
      )
    ).toBe(true);

    // Sibling folder is NOT authorized and throws NotFoundError (404)
    expect(() =>
      authorize(
        {
          type: "share",
          shareId: share._id,
          role: "viewer",
          allowDownload: true,
          nodeId: folderId,
        },
        "view",
        siblingNode
      )
    ).toThrowError("Not found");
  });

  it("refuses attachment download when allowDownload is disabled", async () => {
    const { share } = await createShare({
      nodeId: fileId,
      ownerId,
      kind: "public",
      role: "viewer",
      allowDownload: false, // Download disabled
    });

    const nodesCol = await collections.nodes();
    const node = await nodesCol.findOne({ _id: fileId });

    // Viewing inline is permitted
    expect(
      authorize(
        {
          type: "share",
          shareId: share._id,
          role: "viewer",
          allowDownload: false,
          nodeId: fileId,
        },
        "view",
        node
      )
    ).toBe(true);

    // Download action is refused and throws NotFoundError
    expect(() =>
      authorize(
        {
          type: "share",
          shareId: share._id,
          role: "viewer",
          allowDownload: false,
          nodeId: fileId,
        },
        "download",
        node
      )
    ).toThrowError("Not found");
  });
});
