import { NextRequest, NextResponse } from "next/server";
import { createFolder, deleteFile } from "@/lib/r2";
import { checkAuth } from "@/lib/auth";

export async function POST(request: NextRequest) {
  if (!checkAuth(request).isAuthenticated) {
    return NextResponse.json(
      { success: false, error: "Unauthorized access. Please log in.", requiresAuth: true },
      { status: 401 }
    );
  }

  try {
    const body = await request.json();
    const { name, parentPrefix } = body;

    if (!name || typeof name !== "string" || name.trim() === "") {
      return NextResponse.json(
        { success: false, error: "Folder name is required" },
        { status: 400 }
      );
    }

    const folder = await createFolder(name.trim(), parentPrefix || "");

    return NextResponse.json({
      success: true,
      folder,
      message: `Folder "${folder.name}" created successfully`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to create folder";
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  if (!checkAuth(request).isAuthenticated) {
    return NextResponse.json(
      { success: false, error: "Unauthorized access. Please log in.", requiresAuth: true },
      { status: 401 }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const key = searchParams.get("key");

    if (!key) {
      return NextResponse.json(
        { success: false, error: "Folder key is required" },
        { status: 400 }
      );
    }

    await deleteFile(key);

    return NextResponse.json({
      success: true,
      message: `Folder deleted successfully`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to delete folder";
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
