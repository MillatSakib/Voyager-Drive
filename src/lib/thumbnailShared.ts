import { resolveEffectiveCategory, resolveEffectiveMime } from "./utils";

export const THUMBNAIL_MAX_DIMENSION = 180;
export const THUMBNAIL_MAX_BYTES = 16 * 1024;
export const THUMBNAIL_TARGET_DATA_URL_CHARS = 12_000;
export const THUMBNAIL_MAX_DATA_URL_CHARS = 24_000;

const SAFE_RASTER_DATA_URL_RE = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;

/**
 * Validates that a thumbnail string is strictly a bounded safe raster base64 data URL (never SVG/HTML).
 */
export function isSafeRasterThumbnailDataUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > THUMBNAIL_MAX_DATA_URL_CHARS) return false;
  return SAFE_RASTER_DATA_URL_RE.test(value);
}

/**
 * Returns whether a file is eligible for thumbnail generation/persistence ("image" | "video" | "pdf").
 */
export function getThumbnailMediaKind(
  filename: string,
  mime?: string,
  category?: string
): "image" | "video" | "pdf" | null {
  if (category === "folder") return null;
  const effMime = resolveEffectiveMime(filename, mime).toLowerCase();
  const cleanName = filename.split("?")[0].toLowerCase();
  if (effMime === "application/pdf" || cleanName.endsWith(".pdf")) {
    return "pdf";
  }
  const effCategory = resolveEffectiveCategory(
    filename,
    effMime,
    category as
      | "folder"
      | "image"
      | "video"
      | "audio"
      | "document"
      | "archive"
      | "code"
      | "other"
      | undefined
  );
  if (effCategory === "image") return "image";
  if (effCategory === "video") return "video";
  return null;
}
