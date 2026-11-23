import { BadRequestError } from "../http";

const BIDI_CHARS_REGEX = /[\u202A-\u202E\u2066-\u2069]/;
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F-\u009F]/;

export function sanitizeNodeName(rawName: string): string {
  if (!rawName || typeof rawName !== "string") {
    throw new BadRequestError("Item name cannot be empty");
  }

  // NFC-normalize
  let normalized = rawName.normalize("NFC").trim();

  // Strip or reject bidi override characters
  if (BIDI_CHARS_REGEX.test(normalized)) {
    throw new BadRequestError("Item name contains illegal bidirectional override characters");
  }

  // Reject control characters
  if (CONTROL_CHARS_REGEX.test(normalized)) {
    throw new BadRequestError("Item name contains illegal control characters");
  }

  // Reject path separators
  if (normalized.includes("/") || normalized.includes("\\")) {
    throw new BadRequestError("Item name cannot contain path separators ('/' or '\\')");
  }

  // Trim trailing dots and spaces (Windows / cross-platform safety)
  normalized = normalized.replace(/[.\s]+$/, "");

  if (!normalized) {
    throw new BadRequestError("Item name cannot be empty");
  }

  if (normalized.length > 255) {
    throw new BadRequestError("Item name cannot exceed 255 characters");
  }

  return normalized;
}

export function generateUniqueSuffix(baseName: string, existingNames: Set<string>): string {
  if (!existingNames.has(baseName.toLowerCase())) {
    return baseName;
  }

  // Split extension if file
  const lastDot = baseName.lastIndexOf(".");
  const hasExt = lastDot > 0 && lastDot < baseName.length - 1;
  const namePart = hasExt ? baseName.slice(0, lastDot) : baseName;
  const extPart = hasExt ? baseName.slice(lastDot) : "";

  let counter = 1;
  while (counter < 1000) {
    const candidate = `${namePart} (${counter})${extPart}`;
    if (!existingNames.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter++;
  }

  return `${namePart} (${Date.now()})${extPart}`;
}
