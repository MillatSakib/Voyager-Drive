import { describe, it, expect } from "vitest";
import {
  DriveSnapshot,
  normalizeApiNode,
  queryDriveSnapshot,
  resolveFolderBreadcrumbsFromCache,
  upsertNodesInSnapshot,
  renameNodeInSnapshot,
  toggleStarInSnapshot,
  setDownloadRestrictedInSnapshot,
  moveNodeInSnapshot,
  trashNodesInSnapshot,
  restoreNodesInSnapshot,
  deleteNodesInSnapshot,
  emptyTrashInSnapshot,
} from "../src/lib/driveCache";

function createBaseSnapshot(): DriveSnapshot {
  const folderA = normalizeApiNode({
    id: "folderA",
    name: "Projects",
    type: "folder",
    parentId: null,
    ancestors: [],
    status: "ready",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const folderB = normalizeApiNode({
    id: "folderB",
    name: "Docs",
    type: "folder",
    parentId: "folderA",
    ancestors: ["folderA"],
    status: "ready",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const file1 = normalizeApiNode({
    id: "file1",
    name: "report.pdf",
    type: "file",
    size: 1024,
    mime: "application/pdf",
    category: "document",
    parentId: "folderB",
    ancestors: ["folderA", "folderB"],
    status: "ready",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const file2 = normalizeApiNode({
    id: "file2",
    name: "photo.png",
    type: "file",
    size: 2048,
    mime: "image/png",
    category: "image",
    parentId: null,
    ancestors: [],
    status: "ready",
    updatedAt: "2026-01-02T00:00:00.000Z",
  });

  return {
    userId: "user1",
    loadedAt: Date.now(),
    nodes: [folderA, folderB, file1, file2],
    sharedNodes: [],
    sharedSubfolders: {},
    stats: {
      usedBytes: 3072,
      totalBytes: 10240,
      usedFormatted: "3 KB",
      totalFormatted: "10 KB",
      percentUsed: 30,
      totalFiles: 2,
      isR2Configured: true,
      bucketName: "1 Active Bucket",
      bucketsCount: 1,
    },
  };
}

describe("In-memory JSON Drive Cache", () => {
  it("queries folders, categories, search, and breadcrumbs purely from memory", () => {
    const snap = createBaseSnapshot();

    const rootRes = queryDriveSnapshot(snap, {
      category: "all",
      folderId: null,
      searchQuery: "",
    });
    expect(rootRes.files.map((f) => f.id)).toEqual(["folderA", "file2"]);
    expect(rootRes.counts.all).toBe(2);
    expect(rootRes.counts.document).toBe(1);
    expect(rootRes.counts.image).toBe(1);

    const folderBRes = queryDriveSnapshot(snap, {
      category: "all",
      folderId: "folderB",
      searchQuery: "",
    });
    expect(folderBRes.files.map((f) => f.id)).toEqual(["file1"]);

    const crumbs = resolveFolderBreadcrumbsFromCache(snap, "folderB");
    expect(crumbs?.breadcrumbs).toEqual([
      { id: null, name: "Home" },
      { id: "folderA", name: "Projects" },
      { id: "folderB", name: "Docs" },
    ]);

    const docRes = queryDriveSnapshot(snap, {
      category: "document",
      folderId: null,
      searchQuery: "",
    });
    expect(docRes.files.map((f) => f.id)).toEqual(["file1"]);

    const searchRes = queryDriveSnapshot(snap, {
      category: "all",
      folderId: null,
      searchQuery: "report",
    });
    expect(searchRes.files.map((f) => f.id)).toEqual(["file1"]);
  });

  it("updates local JSON on upload, rename, star, download restriction, move, trash, restore, and delete", () => {
    let snap = createBaseSnapshot();

    // Upload new file
    const uploaded = normalizeApiNode({
      id: "file3",
      name: "notes.txt",
      type: "file",
      size: 1024,
      mime: "text/plain",
      category: "code",
      parentId: null,
      ancestors: [],
      status: "ready",
    });
    snap = upsertNodesInSnapshot(snap, [uploaded]);
    expect(snap.stats?.usedBytes).toBe(4096);
    expect(snap.stats?.percentUsed).toBe(40);

    // Rename & Star
    snap = renameNodeInSnapshot(snap, "file3", "readme.md");
    snap = toggleStarInSnapshot(snap, "file3", true);
    const starred = queryDriveSnapshot(snap, {
      category: "starred",
      folderId: null,
      searchQuery: "",
    });
    expect(starred.files.map((f) => f.name)).toEqual(["readme.md"]);
    expect(starred.counts.starred).toBe(1);

    // Download restriction inheritance on folderA -> cascades to folderB & file1
    snap = setDownloadRestrictedInSnapshot(snap, "folderA", true);
    const folderBView = queryDriveSnapshot(snap, {
      category: "all",
      folderId: "folderB",
      searchQuery: "",
    });
    expect(folderBView.files[0].downloadRestricted).toBe(true);
    expect(folderBView.files[0].downloadRestrictedInherited).toBe(true);

    // Move folderB out to root -> restriction no longer inherited from folderA
    snap = moveNodeInSnapshot(snap, "folderB", null, []);
    const movedCrumbs = resolveFolderBreadcrumbsFromCache(snap, "folderB");
    expect(movedCrumbs?.breadcrumbs).toEqual([
      { id: null, name: "Home" },
      { id: "folderB", name: "Docs" },
    ]);
    const folderBViewAfterMove = queryDriveSnapshot(snap, {
      category: "all",
      folderId: "folderB",
      searchQuery: "",
    });
    expect(folderBViewAfterMove.files[0].downloadRestricted).toBe(false);

    // Trash folderB -> trashes folderB & file1; Restore -> restores both
    snap = trashNodesInSnapshot(snap, ["folderB"]);
    expect(
      queryDriveSnapshot(snap, { category: "trash", folderId: null, searchQuery: "" }).files.length
    ).toBe(2);
    snap = restoreNodesInSnapshot(snap, ["folderB"]);
    expect(
      queryDriveSnapshot(snap, { category: "trash", folderId: null, searchQuery: "" }).files.length
    ).toBe(0);

    // Delete file3 permanently -> decreases usedBytes
    snap = deleteNodesInSnapshot(snap, ["file3"]);
    expect(snap.stats?.usedBytes).toBe(3072);
    expect(
      queryDriveSnapshot(snap, { category: "all", folderId: null, searchQuery: "" }).counts.all
    ).toBe(2);

    // Trash & emptyTrash
    snap = trashNodesInSnapshot(snap, ["file2"]);
    snap = emptyTrashInSnapshot(snap);
    expect(snap.stats?.usedBytes).toBe(1024);
    expect(
      queryDriveSnapshot(snap, { category: "all", folderId: null, searchQuery: "" }).counts.all
    ).toBe(1);
  });
});
