import {
  S3Client,
  ListObjectsV2Command,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { CloudFile } from "./types";
import { formatBytes, getFileCategory } from "./utils";

const accountId = process.env.R2_ACCOUNT_ID || "";
const accessKeyId = process.env.R2_ACCESS_KEY_ID || "";
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY || "";
const bucketName = process.env.R2_BUCKET_NAME || "seyam";
const publicUrl = process.env.R2_PUBLIC_URL || "";

// Check if actual valid R2 credentials are provided
export const isR2Configured = Boolean(
  accountId &&
  accessKeyId &&
  secretAccessKey &&
  accessKeyId !== "your_access_key_id" &&
  secretAccessKey !== "your_secret_access_key" &&
  accessKeyId.trim() !== "" &&
  secretAccessKey.trim() !== ""
);

export const r2Client = isR2Configured
  ? new S3Client({
      region: "auto",
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    })
  : null;

// Storage files list (starts completely empty, no dummy files)
let mockFiles: CloudFile[] = [];

export async function listFiles(): Promise<CloudFile[]> {
  if (!isR2Configured || !r2Client) {
    return [...mockFiles];
  }

  try {
    const command = new ListObjectsV2Command({
      Bucket: bucketName,
    });
    const response = await r2Client.send(command);

    if (!response.Contents || response.Contents.length === 0) {
      return [];
    }

    const rawItems = response.Contents;
    const explicitFolderKeys = new Set<string>();
    const discoveredFolderKeys = new Set<string>();

    for (const item of rawItems) {
      const key = item.Key || "";
      if (key.endsWith("/")) {
        explicitFolderKeys.add(key);
        discoveredFolderKeys.add(key);
      } else if (key.includes("/")) {
        const segments = key.split("/");
        let accumulated = "";
        for (let i = 0; i < segments.length - 1; i++) {
          accumulated += segments[i] + "/";
          discoveredFolderKeys.add(accumulated);
        }
      }
    }

    const files: CloudFile[] = [];

    for (const item of rawItems) {
      const key = item.Key || "untitled";
      if (key.endsWith("/")) {
        // Explicit Folder created in R2 console or app
        const cleanName = key.replace(/\/+$/, "").split("/").pop() || key.replace(/\/+$/, "");
        const directChildrenCount = rawItems.filter((other) => {
          const otherKey = other.Key || "";
          if (otherKey === key) return false;
          if (!otherKey.startsWith(key)) return false;
          const remainder = otherKey.slice(key.length);
          const slashCount = (remainder.match(/\//g) || []).length;
          return slashCount === 0 || (slashCount === 1 && remainder.endsWith("/"));
        }).length;

        files.push({
          key,
          name: cleanName,
          size: 0,
          sizeFormatted: `${directChildrenCount} item${directChildrenCount === 1 ? "" : "s"}`,
          lastModified: item.LastModified ? item.LastModified.toISOString() : new Date().toISOString(),
          contentType: "application/x-directory",
          category: "folder",
          isFolder: true,
          itemCount: directChildrenCount,
        });
      } else {
        // Regular File
        const name = key.split("/").pop() || key;
        const size = item.Size || 0;
        const lastModified = item.LastModified
          ? item.LastModified.toISOString()
          : new Date().toISOString();
        const category = getFileCategory(name);

        let previewUrl: string | undefined = undefined;
        let downloadUrl: string | undefined = undefined;

        if (publicUrl) {
          const cleanPublic = publicUrl.replace(/\/$/, "");
          previewUrl = `${cleanPublic}/${encodeURIComponent(key)}`;
          downloadUrl = previewUrl;
        } else {
          try {
            const safeName = name.replace(/["\r\n\\]/g, "_");
            const previewCommand = new GetObjectCommand({
              Bucket: bucketName,
              Key: key,
              ResponseContentDisposition: `inline; filename="${safeName}"`,
            });
            const downloadCommand = new GetObjectCommand({
              Bucket: bucketName,
              Key: key,
              ResponseContentDisposition: `attachment; filename="${safeName}"`,
            });
            previewUrl = await getSignedUrl(r2Client!, previewCommand, { expiresIn: 3600 });
            downloadUrl = await getSignedUrl(r2Client!, downloadCommand, { expiresIn: 3600 });
          } catch {
            // Silently ignore if presigning fails
          }
        }

        files.push({
          key,
          name,
          size,
          sizeFormatted: formatBytes(size),
          lastModified,
          contentType: "application/octet-stream",
          category,
          isFolder: false,
          previewUrl,
          downloadUrl,
        });
      }
    }

    // Add any implicit folders that weren't explicitly stored as 0-byte markers
    for (const folderKey of discoveredFolderKeys) {
      if (!files.some((f) => f.key === folderKey)) {
        const cleanName = folderKey.replace(/\/+$/, "").split("/").pop() || folderKey.replace(/\/+$/, "");
        const directChildrenCount = rawItems.filter((other) => {
          const otherKey = other.Key || "";
          if (otherKey === folderKey) return false;
          if (!otherKey.startsWith(folderKey)) return false;
          const remainder = otherKey.slice(folderKey.length);
          const slashCount = (remainder.match(/\//g) || []).length;
          return slashCount === 0 || (slashCount === 1 && remainder.endsWith("/"));
        }).length;

        files.push({
          key: folderKey,
          name: cleanName,
          size: 0,
          sizeFormatted: `${directChildrenCount} item${directChildrenCount === 1 ? "" : "s"}`,
          lastModified: new Date().toISOString(),
          contentType: "application/x-directory",
          category: "folder",
          isFolder: true,
          itemCount: directChildrenCount,
        });
      }
    }

    return files;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("Error listing files from R2:", message);
    throw new Error(`Failed to list files from R2: ${message}`);
  }
}

export async function createFolder(
  name: string,
  parentPrefix: string = ""
): Promise<CloudFile> {
  const cleanName = name.trim().replace(/[/\\?%*:|"<>]/g, "-");
  if (!cleanName) {
    throw new Error("Folder name cannot be empty");
  }
  const prefix = parentPrefix ? parentPrefix.replace(/\/+$/, "") + "/" : "";
  const key = `${prefix}${cleanName}/`;

  if (!isR2Configured || !r2Client) {
    const newFolder: CloudFile = {
      key,
      name: cleanName,
      size: 0,
      sizeFormatted: "0 items",
      lastModified: new Date().toISOString(),
      contentType: "application/x-directory",
      category: "folder",
      isFolder: true,
      itemCount: 0,
    };
    mockFiles = [newFolder, ...mockFiles.filter((f) => f.key !== key)];
    return newFolder;
  }

  const command = new PutObjectCommand({
    Bucket: bucketName,
    Key: key,
    Body: "",
    ContentType: "application/x-directory",
  });
  await r2Client.send(command);

  return {
    key,
    name: cleanName,
    size: 0,
    sizeFormatted: "0 items",
    lastModified: new Date().toISOString(),
    contentType: "application/x-directory",
    category: "folder",
    isFolder: true,
    itemCount: 0,
  };
}

export async function getPresignedUploadUrl(
  filename: string,
  contentType: string,
  folderPrefix: string = ""
): Promise<{ uploadUrl: string; key: string; isMock?: boolean }> {
  const cleanName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const prefix = folderPrefix ? folderPrefix.replace(/\/+$/, "") + "/" : "";
  const key = `${prefix}${cleanName}`;

  if (!isR2Configured || !r2Client) {
    // In mock mode, we provide a mock API upload target
    return {
      uploadUrl: `/api/files/mock-upload?key=${encodeURIComponent(key)}`,
      key,
      isMock: true,
    };
  }

  const command = new PutObjectCommand({
    Bucket: bucketName,
    Key: key,
  });

  const uploadUrl = await getSignedUrl(r2Client, command, { expiresIn: 900 });
  return { uploadUrl, key, isMock: false };
}

export async function deleteFile(key: string): Promise<boolean> {
  if (!isR2Configured || !r2Client) {
    mockFiles = mockFiles.filter((f) => !f.key.startsWith(key) && f.key !== key);
    return true;
  }

  if (key.endsWith("/")) {
    try {
      const listCmd = new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: key,
      });
      const listRes = await r2Client.send(listCmd);
      if (listRes.Contents && listRes.Contents.length > 0) {
        for (const item of listRes.Contents) {
          if (item.Key) {
            await r2Client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: item.Key }));
          }
        }
      }
    } catch (e) {
      console.error("Error deleting folder contents:", e);
    }
  }

  const command = new DeleteObjectCommand({
    Bucket: bucketName,
    Key: key,
  });
  await r2Client.send(command);
  return true;
}

export function addMockFile(file: CloudFile) {
  mockFiles = [file, ...mockFiles.filter((f) => f.key !== file.key)];
}

export function getBucketDetails() {
  return {
    isConfigured: isR2Configured,
    bucketName,
    accountId: accountId ? `${accountId.slice(0, 6)}...${accountId.slice(-4)}` : "Not Set",
  };
}
