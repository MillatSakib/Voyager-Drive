import { describe, it, expect, afterEach, vi } from "vitest";
import { createSpeedTracker, downloadFile, downloadManager, formatBytes, formatSpeed } from "@/lib/utils";

describe("Download Manager & Speed Utilities", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    downloadManager.clear();
  });

  it("formats bytes and speeds cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatSpeed(0)).toBe("0 B/s");
    expect(formatSpeed(0.5)).toBe("1 B/s");
    expect(formatSpeed(512 * 1024)).toBe("512 KB/s");
    expect(formatSpeed(2.5 * 1024 * 1024)).toBe("2.5 MB/s");
  });

  it("computes smoothed speed and detects transfer stalls in createSpeedTracker", () => {
    const start = 1000;
    vi.spyOn(performance, "now").mockReturnValue(start);
    const tracker = createSpeedTracker();

    // First sample before 250ms window uses elapsed time
    expect(tracker.record(100_000, start + 100)).toBeCloseTo(1_000_000, 0);

    // Sample after 250ms window applies EMA smoothing
    const speed2 = tracker.record(600_000, start + 350);
    expect(speed2).toBeGreaterThan(1_000_000);

    // No stall shortly after chunk
    expect(tracker.checkStall(start + 800)).toBe(false);

    // Stall after >1200ms of inactivity resets speed to 0 (avg speed = 600_000 / 1.6s = 375_000)
    expect(tracker.checkStall(start + 1600)).toBe(true);
    expect(tracker.checkStall(start + 1700)).toBe(false);
    expect(tracker.finalSpeed(600_000, start + 1600)).toBeCloseTo(375_000, 0);
  });

  it("tracks total size, speed, completion, and duplicate active check", () => {
    const id = downloadManager.start("/api/nodes/1/content?disposition=attachment", "archive.zip", 1000);
    expect(downloadManager.isActive("/api/nodes/1/content?disposition=attachment")).toBe(true);
    expect(downloadManager.hasActive()).toBe(true);

    let item = downloadManager.getSnapshot().items.find((i) => i.id === id)!;
    expect(item.total).toBe(1000);
    expect(item.received).toBe(0);
    expect(item.speed).toBe(0);
    expect(item.status).toBe("downloading");

    downloadManager.progress(id, 400, 1000, 2048);
    item = downloadManager.getSnapshot().items.find((i) => i.id === id)!;
    expect(item.received).toBe(400);
    expect(item.speed).toBe(2048);

    downloadManager.complete(id, 1000, 1000, 4096);
    item = downloadManager.getSnapshot().items.find((i) => i.id === id)!;
    expect(item.status).toBe("completed");
    expect(item.received).toBe(1000);
    expect(item.total).toBe(1000);
    expect(downloadManager.isActive("/api/nodes/1/content?disposition=attachment")).toBe(false);
    expect(downloadManager.hasActive()).toBe(false);

    downloadManager.clear();
    expect(downloadManager.getSnapshot().items).toHaveLength(0);
  });

  it("uses expectedSize and X-File-Size even when Content-Length is stripped", async () => {
    const createdLinks: Array<{ href: string; download: string }> = [];
    const mockLink = {
      href: "",
      download: "",
      click: vi.fn(),
    };
    const createObjectURL = vi.fn(() => "blob:test-url");
    const revokeObjectURL = vi.fn();

    vi.stubGlobal("window", {
      URL: { createObjectURL, revokeObjectURL },
    });
    vi.stubGlobal("document", {
      createElement: vi.fn(() => mockLink),
      body: {
        appendChild: vi.fn((el) => createdLinks.push({ href: el.href, download: el.download })),
        removeChild: vi.fn(),
      },
    });

    const chunk1 = new Uint8Array(600);
    const chunk2 = new Uint8Array(400);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk1);
        controller.enqueue(chunk2);
        controller.close();
      },
    });

    const headers = new Headers({
      "Content-Type": "application/zip",
      "X-File-Size": "1000",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stream, { status: 200, headers }))
    );

    await downloadFile("/api/nodes/42/content?disposition=attachment", "CloudSync.zip", 1000);

    const items = downloadManager.getSnapshot().items;
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe("CloudSync.zip");
    expect(items[0].received).toBe(1000);
    expect(items[0].total).toBe(1000);
    expect(items[0].status).toBe("completed");
    expect(mockLink.click).toHaveBeenCalledTimes(1);
    expect(createdLinks[0]).toEqual({ href: "blob:test-url", download: "CloudSync.zip" });
  });

  it("notifies with toast when downloading the same active file again", async () => {
    let releaseStream!: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(128));
        releaseStream = () => controller.close();
      },
    });

    vi.stubGlobal("window", {
      URL: { createObjectURL: vi.fn(() => "blob:u"), revokeObjectURL: vi.fn() },
    });
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({ href: "", download: "", click: vi.fn() })),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stream, { status: 200, headers: new Headers({ "X-File-Size": "1024" }) }))
    );

    const p1 = downloadFile("/api/nodes/99/content?disposition=attachment", "Test.zip", 1024);
    await new Promise((r) => setTimeout(r, 10));

    // Clicking download again while still downloading
    await downloadFile("/api/nodes/99/content?disposition=attachment", "Test.zip", 1024);
    expect(downloadManager.getSnapshot().toast?.message).toBe('"Test.zip" is already downloading');
    expect(downloadManager.getSnapshot().items).toHaveLength(1);

    releaseStream();
    await p1;
    expect(downloadManager.getSnapshot().items[0].status).toBe("completed");
  });
});
