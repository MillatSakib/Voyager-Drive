import { RangeNotSatisfiableError } from "../http";

export interface ParsedRange {
  start: number;
  end: number;
}

export function parseRange(
  rangeHeader: string | null | undefined,
  totalSize: number
): ParsedRange | null {
  if (!rangeHeader || !rangeHeader.startsWith("bytes=") || totalSize === 0) {
    return null;
  }

  const rangeSpec = rangeHeader.slice(6).trim();
  // We handle the first range if multiple comma-separated ranges are given
  const primaryRange = rangeSpec.split(",")[0].trim();
  const dashIndex = primaryRange.indexOf("-");

  if (dashIndex === -1) {
    throw new RangeNotSatisfiableError("Malformed Range header");
  }

  const startStr = primaryRange.slice(0, dashIndex).trim();
  const endStr = primaryRange.slice(dashIndex + 1).trim();

  let start: number;
  let end: number;

  if (startStr === "") {
    // Suffix range: "-n" means the last n bytes
    const suffixLength = parseInt(endStr, 10);
    if (isNaN(suffixLength) || suffixLength <= 0) {
      throw new RangeNotSatisfiableError("Invalid suffix range");
    }
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else if (endStr === "") {
    // Prefix range: "n-" means from byte n to EOF
    start = parseInt(startStr, 10);
    if (isNaN(start) || start < 0 || start >= totalSize) {
      throw new RangeNotSatisfiableError("Range start exceeds file size");
    }
    end = totalSize - 1;
  } else {
    // Explicit range: "n-m"
    start = parseInt(startStr, 10);
    end = parseInt(endStr, 10);
    if (isNaN(start) || isNaN(end) || start < 0 || start > end || start >= totalSize) {
      throw new RangeNotSatisfiableError("Unsatisfiable range specification");
    }
    end = Math.min(end, totalSize - 1);
  }

  return { start, end };
}
