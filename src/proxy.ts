import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { env } from "./lib/env";

export function proxy(request: NextRequest) {
  const { method, headers } = request;

  // CSRF Protection for state-changing requests
  if (method !== "GET" && method !== "HEAD") {
    const origin = headers.get("origin");
    const referer = headers.get("referer");
    const secFetchSite = headers.get("sec-fetch-site");

    if (secFetchSite && secFetchSite !== "same-origin") {
      return new NextResponse(
        JSON.stringify({ ok: false, error: "CSRF check failed: Cross-site request blocked", code: "FORBIDDEN" }),
        {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    const expectedOrigin = new URL(env.APP_URL).origin;
    const sourceUrl = origin || referer;

    if (sourceUrl) {
      try {
        const requestOrigin = new URL(sourceUrl).origin;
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
