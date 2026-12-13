export interface CloudFile {
  id?: string;
  key: string;
  name: string;
  size: number;
  sizeFormatted: string;
  lastModified: string;
  contentType: string;
  category: "folder" | "image" | "video" | "audio" | "document" | "archive" | "code" | "other";
  isFolder?: boolean;
  itemCount?: number;
  folderPath?: string;
  downloadUrl?: string;
  previewUrl?: string;
  isStarred?: boolean;
  status?: string;
  health?: string;
  protection?: string;
  parentId?: string | null;
  sharedAt?: string;
  sharedAtFormatted?: string;
  sharedBy?: string;
  sharedRole?: string;
  allowDownload?: boolean;
  downloadRestricted?: boolean;
  ownDownloadRestricted?: boolean | null;
  downloadRestrictedInherited?: boolean;
  isSharedWithMe?: boolean;
  thumbnail?: string;
  viewCount?: number;
  downloadCount?: number;
}

export interface StorageStats {
  usedBytes: number;
  totalBytes: number;
  usedFormatted: string;
  totalFormatted: string;
  percentUsed: number;
  totalFiles: number;
  isR2Configured: boolean;
  bucketName: string;
  accountId?: string;
  bucketsCount?: number;
  activeBucketsCount?: number;
  offlineBucketsCount?: number;
  readonlyBucketsCount?: number;
}

export interface UploadProgressItem {
  id: string;
  name: string;
  size: number;
  sizeFormatted: string;
  uploadedBytes: number;
  speed: number;
  progress: number;
  status: "pending" | "uploading" | "completed" | "error";
  phase?: "starting" | "resuming" | "cleaning" | "uploading" | "finalizing";
  error?: string;
  canRetry?: boolean;
}
