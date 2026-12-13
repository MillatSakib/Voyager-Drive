import sharp from "sharp";
import {
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_MAX_DATA_URL_CHARS,
  THUMBNAIL_MAX_DIMENSION,
} from "@/lib/thumbnailShared";

const INPUT_RASTER_DATA_URL_RE = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/=]+)$/;
const MAX_INPUT_DATA_URL_CHARS = 250_000;
const MAX_INPUT_BYTES = 180 * 1024;

/**
 * Validates, strips metadata, downscales (<=180px), and re-encodes a client-supplied
 * raster thumbnail into a compact image/webp data URL safe for MongoDB storage.
 */
export async function sanitizeAndOptimizeThumbnailDataUrl(raw: unknown): Promise<string | null> {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_INPUT_DATA_URL_CHARS) {
    return null;
  }

  const match = INPUT_RASTER_DATA_URL_RE.exec(raw.trim());
  if (!match) {
    return null;
  }

  const base64Body = match[2];
  if (!base64Body || Math.ceil((base64Body.length * 3) / 4) > MAX_INPUT_BYTES) {
    return null;
  }

  const rawBuf = Buffer.from(base64Body, "base64");
  if (rawBuf.length === 0 || rawBuf.length > MAX_INPUT_BYTES) {
    return null;
  }

  try {
    let outBuf = await sharp(rawBuf, { limitInputPixels: 25_000_000 })
      .rotate()
      .resize(THUMBNAIL_MAX_DIMENSION, THUMBNAIL_MAX_DIMENSION, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 56, effort: 4 })
      .toBuffer();

    if (outBuf.length > 9 * 1024) {
      outBuf = await sharp(rawBuf, { limitInputPixels: 25_000_000 })
        .rotate()
        .resize(144, 144, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 42, effort: 4 })
        .toBuffer();
    }

    if (outBuf.length > THUMBNAIL_MAX_BYTES) {
      return null;
    }

    const dataUrl = `data:image/webp;base64,${outBuf.toString("base64")}`;
    return dataUrl.length <= THUMBNAIL_MAX_DATA_URL_CHARS ? dataUrl : null;
  } catch {
    return null;
  }
}
