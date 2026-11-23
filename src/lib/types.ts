export interface CloudFile {
  key: string;
  name: string;
  size: number;
  sizeFormatted: string;
  lastModified: string;
  contentType: string;
  category: 'folder' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'other';
  isFolder?: boolean;
  itemCount?: number;
  folderPath?: string;
  downloadUrl?: string;
  previewUrl?: string;
  isStarred?: boolean;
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
}

export interface UploadProgressItem {
  id: string;
  name: string;
  size: number;
  sizeFormatted: string;
  progress: number;
  status: 'pending' | 'uploading' | 'completed' | 'error';
  error?: string;
}
