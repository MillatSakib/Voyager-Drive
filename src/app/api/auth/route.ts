import { NextRequest, NextResponse } from "next/server";
import {
  checkAuth,
  createSessionToken,
  SESSION_DURATION_SECONDS,
} from "@/lib/auth";

export async function GET(request: NextRequest) {
  const { isAuthRequired, isAuthenticated } = checkAuth(request);

  return NextResponse.json({
    isAuthRequired,
    isAuthenticated,
  });
}

export async function POST(request: NextRequest) {
  let body: { password?: string } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid request body" },
      { status: 400 }
    );
  }

  const { password } = body;
  const configuredPassword = process.env.APP_ACCESS_PASSWORD;

  if (!configuredPassword || configuredPassword.trim() === "") {
    const { token, expiresAt } = createSessionToken();
    return NextResponse.json({
      success: true,
      token,
      expiresAt,
      message: "No password configured",
    });
  }

  if (password === configuredPassword) {
    const isHttps =
      request.headers.get("x-forwarded-proto") === "https" ||
      request.nextUrl.protocol === "https:";

    const { token, expiresAt } = createSessionToken();

    const response = NextResponse.json({
      success: true,
      token,
      expiresAt,
    });

    response.cookies.set("drive_auth", token, {
      httpOnly: true,
      secure: isHttps || process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: SESSION_DURATION_SECONDS, // Exactly 10 minutes (600s)
      path: "/",
    });

    return response;
  }

  return NextResponse.json(
    { success: false, error: "Incorrect password! Please try again." },
    { status: 401 }
  );
}

export async function DELETE() {
  const response = NextResponse.json({ success: true, message: "Logged out" });
  response.cookies.delete("drive_auth");
  return response;
}
