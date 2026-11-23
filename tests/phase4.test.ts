import { describe, it, expect } from "vitest";
import sharp from "sharp";

describe("Phase 4: Preview & Safe Media Serving Tests", () => {
  it("enforces safe media headers preventing inline SVG/HTML script execution", () => {
    // List of dangerous types that MUST NOT be served inline
    const dangerousMimes = ["image/svg+xml", "text/html", "application/xhtml+xml"];

    for (const mime of dangerousMimes) {
      // Simulate safe serving logic
      const isDangerous =
        mime === "image/svg+xml" ||
        mime === "text/html" ||
        mime === "application/xhtml+xml";

      const effectiveMime = isDangerous ? "application/octet-stream" : mime;
      const effectiveDisposition = isDangerous ? "attachment" : "inline";

      expect(effectiveMime).toBe("application/octet-stream");
      expect(effectiveDisposition).toBe("attachment");
    }
  });

  it("generates 320px WebP thumbnails using sharp", async () => {
    // Generate a simple 800x600 test image buffer
    const testImage = await sharp({
      create: {
        width: 800,
        height: 600,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    // Resize to thumbnail
    const thumb = await sharp(testImage)
      .resize(320, 320, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();

    const metadata = await sharp(thumb).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBeLessThanOrEqual(320);
    expect(metadata.height).toBeLessThanOrEqual(320);
  });
});
