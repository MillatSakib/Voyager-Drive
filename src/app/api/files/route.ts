import { NextRequest, NextResponse } from "next/server";
import {
  listFiles,
  getPresignedUploadUrl,
  deleteFile,
  getBucketDetails,
} from "@/lib/r2";
import { formatBytes } from "@/lib/utils";
import { checkAuth } from "@/lib/auth";

// 10 GB Free Tier in Cloudflare R2
const TEN_GB_BYTES = 10 * 1024 * 1024 * 1024;

export async function GET(request: NextRequest) {
  if (!checkAuth(request).isAuthenticated) {
    return NextResponse.json(
      { success: false, error: "Unauthorized access. Please log in.", requiresAuth: true },
      { status: 401 }
    );
  }

  try {
    const files = await listFiles();
    const bucketInfo = getBucketDetails();

    const usedBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);
    const percentUsed = Math.min(100, (usedBytes / TEN_GB_BYTES) * 100);

    return NextResponse.json({
      success: true,
      files,
      stats: {
        usedBytes,
        totalBytes: TEN_GB_BYTES,
        usedFormatted: formatBytes(usedBytes),
        totalFormatted: "10 GB",
        percentUsed: parseFloat(percentUsed.toFixed(2)),
        totalFiles: files.length,
        isR2Configured: bucketInfo.isConfigured,
        bucketName: bucketInfo.bucketName,
        accountId: bucketInfo.accountId,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  if (!checkAuth(request).isAuthenticated) {
    return NextResponse.json(
      { success: false, error: "Unauthorized access. Please log in.", requiresAuth: true },
      { status: 401 }
    );
  }

  try {
    const body = await request.json();
    const { filename, contentType, folderPrefix } = body;

    if (!filename) {
      return NextResponse.json(
        { success: false, error: "Filename is required" },
        { status: 400 }
      );
    }

    const { uploadUrl, key, isMock } = await getPresignedUploadUrl(
      filename,
      contentType || "application/octet-stream",
      folderPrefix || ""
    );

    return NextResponse.json({
      success: true,
      uploadUrl,
      key,
      isMock,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to generate upload URL";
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
        { success: false, error: "File key is required" },
        { status: 400 }
      );
    }

    await deleteFile(key);

    return NextResponse.json({
      success: true,
      message: `File ${key} deleted successfully`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to delete file";
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
