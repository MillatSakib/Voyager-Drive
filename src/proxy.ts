import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { env } from "./lib/env";

export function proxy(request: NextRequest) {
  const { method, headers } = request;

  // CSRF Protection for state-changing requests
  if (method !== "GET" && method !== "HEAD") {
    const origin = headers.get("origin");
    const secFetchSite = headers.get("sec-fetch-site");

    // Allow same-origin requests
    if (secFetchSite === "same-origin") {
      return NextResponse.next();
    }

    if (origin) {
      try {
        const expectedOrigin = new URL(env.APP_URL).origin;
        const requestOrigin = new URL(origin).origin;
        if (expectedOrigin !== requestOrigin) {
          return new NextResponse(
            JSON.stringify({ ok: false, error: "CSRF check failed: Origin mismatch", code: "FORBIDDEN" }),
            {
              status: 403,
              headers: { "Content-Type": "application/json" },
            }
          );
        }
      } catch {
        return new NextResponse(
          JSON.stringify({ ok: false, error: "CSRF check failed: Invalid origin", code: "FORBIDDEN" }),
          {
            status: 403,
            headers: { "Content-Type": "application/json" },
          }
        );
      }
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico, manifest.json, sw.js (PWA and icon files)
     */
    "/((?!_next/static|_next/image|favicon.ico|manifest.json|sw.js).*)",
  ],
};
