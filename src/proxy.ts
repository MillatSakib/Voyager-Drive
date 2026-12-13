import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { env } from "./lib/env";

function isValidHttpHost(value: string): boolean {
  return /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(value) && !value.startsWith(".") && !value.includes("..");
}

function buildAllowedOrigins(headers: Headers, nextUrl?: URL): Set<string> {
  const allowed = new Set<string>();

  try {
    allowed.add(new URL(env.APP_URL).origin);
  } catch {}

  for (const hostEnv of [
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ]) {
    if (hostEnv && isValidHttpHost(hostEnv.trim())) {
      allowed.add(`https://${hostEnv.trim().toLowerCase()}`);
    }
  }

  if (nextUrl?.origin && nextUrl.origin !== "null") {
    allowed.add(nextUrl.origin);
  }

  const forwardedHostRaw = headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  const hostHeaderRaw = headers.get("host")?.split(",")[0]?.trim().toLowerCase();
  const protoRaw = headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const fallbackProto = nextUrl?.protocol === "https:" ? "https" : "http";
  const proto = protoRaw === "http" || protoRaw === "https" ? protoRaw : fallbackProto;

  for (const h of [forwardedHostRaw, hostHeaderRaw]) {
    if (h && isValidHttpHost(h)) {
      allowed.add(`${proto}://${h}`);
      if (proto !== "https") {
        allowed.add(`https://${h}`);
      }
    }
  }

  return allowed;
}

export function proxy(request: NextRequest) {
  const { method, headers, nextUrl } = request;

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

    const allowedOrigins = buildAllowedOrigins(headers, nextUrl);
    const sourceUrl = origin || referer;

    if (sourceUrl) {
      try {
        const requestOrigin = new URL(sourceUrl).origin;
        if (!allowedOrigins.has(requestOrigin)) {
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
