import { describe, it, expect } from "vitest";
import { env } from "../src/lib/env";
import {
  AppError,
  BadRequestError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  errorResponse,
  okResponse,
} from "../src/lib/http";
import nextConfig from "../next.config";

describe("Phase 0: Foundation Tests", () => {
  it("validates env configuration with safe defaults", () => {
    expect(env.APP_URL).toBeDefined();
    expect(env.CHUNK_SIZE_BYTES).toBe(10485760);
    expect(env.DEFAULT_BUCKET_CAPACITY_BYTES).toBe(10737418240);
    expect(env.SESSION_IDLE_MINUTES).toBe(10);
  });

  it("handles HTTP errors safely without leaking stack traces", async () => {
    const err = new NotFoundError("File not found");
    const res = errorResponse(err);
    const body = await res.json();

    expect(res.status).toBe(404);
    expect(body.ok).toBe(false);
    expect(body.error).toBe("File not found");
    expect(body.code).toBe("NOT_FOUND");
    expect(body.stack).toBeUndefined();

    // Internal unknown error
    const internalErr = new Error("Database connection crashed secretly at line 42");
    const resInternal = errorResponse(internalErr);
    const bodyInternal = await resInternal.json();

    expect(resInternal.status).toBe(500);
    expect(bodyInternal.ok).toBe(false);
    expect(bodyInternal.error).toBe("An unexpected error occurred");
    expect(bodyInternal.stack).toBeUndefined();
  });

  it("produces standardized ok responses", async () => {
    const res = okResponse({ items: [1, 2, 3] });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.items).toEqual([1, 2, 3]);
  });

  it("configures security headers properly", async () => {
    if (typeof nextConfig.headers === "function") {
      const headersConfig = await nextConfig.headers();
      const globalHeaders = headersConfig.find((h) => h.source === "/:path*");
      expect(globalHeaders).toBeDefined();

      const headerKeys = globalHeaders!.headers.map((h) => h.key);
      expect(headerKeys).toContain("X-Content-Type-Options");
      expect(headerKeys).toContain("X-Frame-Options");
      expect(headerKeys).toContain("Referrer-Policy");
      expect(headerKeys).toContain("Content-Security-Policy");

      // Verify no-store is scoped to /api/:path*
      const apiHeaders = headersConfig.find((h) => h.source === "/api/:path*");
      expect(apiHeaders).toBeDefined();
      const cacheControl = apiHeaders!.headers.find((h) => h.key === "Cache-Control");
      expect(cacheControl?.value).toContain("no-store");
    }
  });
});
