export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function formatBytes(bytes: number, decimals: number = 2): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

export function getMimeTypeFromFilename(filename: string, fallbackMime?: string): string {
  if (fallbackMime && fallbackMime !== 'application/octet-stream' && fallbackMime !== 'binary/octet-stream') {
    return fallbackMime;
  }
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    jfif: 'image/jpeg',
    pjpeg: 'image/jpeg',
    pjp: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    cur: 'image/x-icon',
    tiff: 'image/tiff',
    tif: 'image/tiff',
    apng: 'image/apng',
    heic: 'image/heic',
    heif: 'image/heif',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mkv: 'video/x-matroska',
    avi: 'video/x-msvideo',
    flv: 'video/x-flv',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    aac: 'audio/aac',
    flac: 'audio/flac',
    m4a: 'audio/mp4',
    pdf: 'application/pdf',
    txt: 'text/plain',
    csv: 'text/csv',
    md: 'text/markdown',
    json: 'application/json',
    xml: 'application/xml',
    html: 'text/html',
    htm: 'text/html',
    css: 'text/css',
    js: 'application/javascript',
    ts: 'application/typescript',
  };
  return map[ext] || fallbackMime || 'application/octet-stream';
}

export function getFileCategory(filename: string, mimeType: string = ''): 'folder' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'other' {
  if (filename.endsWith('/') || mimeType === 'application/x-directory') {
    return 'folder';
  }
  const ext = filename.split('.').pop()?.toLowerCase() || '';

  if (
    mimeType.startsWith('image/') ||
    [
      'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico',
      'cur', 'tiff', 'tif', 'avif', 'apng', 'heic', 'heif', 'jfif', 'pjpeg', 'pjp'
    ].includes(ext)
  ) {
    return 'image';
  }
  if (mimeType.startsWith('video/') || ['mp4', 'mkv', 'mov', 'webm', 'avi', 'flv'].includes(ext)) {
    return 'video';
  }
  if (mimeType.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'aac', 'flac', 'm4a'].includes(ext)) {
    return 'audio';
  }
  if (
    mimeType.includes('pdf') ||
    mimeType.includes('word') ||
    mimeType.includes('document') ||
    mimeType.includes('spreadsheet') ||
    mimeType.includes('presentation') ||
    ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'md', 'csv'].includes(ext)
  ) {
    return 'document';
  }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(ext)) {
    return 'archive';
  }
  if (['js', 'ts', 'jsx', 'tsx', 'html', 'css', 'json', 'py', 'java', 'c', 'cpp', 'rs', 'go', 'php', 'sh', 'yaml', 'yml'].includes(ext)) {
    return 'code';
  }
  return 'other';
}

export function formatDate(dateString: string | Date | undefined): string {
  if (!dateString) return 'Just now';
  const date = new Date(dateString);
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export async function downloadFile(url?: string | null, filename: string = "download"): Promise<void> {
  if (!url || typeof window === "undefined") return;
  // Same file already downloading -> just notify
  if (downloadManager.isActive(url)) {
    downloadManager.notify(`"${filename}" is already downloading`);
    return;
  }
  const id = downloadManager.start(url, filename);
  const controller = new AbortController();
  downloadManager.setController(id, controller);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(res.status === 403 ? "Download not allowed" : "Download failed");
    const total = Number(res.headers.get("content-length")) || 0;
    let blob: Blob;
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: BlobPart[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value as BlobPart);
          received += value.length;
          downloadManager.progress(id, received, total);
        }
      }
      blob = new Blob(chunks, { type: res.headers.get("content-type") || "application/octet-stream" });
    } else {
      blob = await res.blob();
    }
    const blobUrl = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      window.URL.revokeObjectURL(blobUrl);
      document.body.removeChild(link);
    }, 150);
    downloadManager.complete(id);
  } catch (e) {
    if ((e as Error)?.name === "AbortError") {
      downloadManager.fail(id, "Cancelled");
    } else {
      downloadManager.fail(id, (e as Error)?.message || "Download failed");
    }
  }
}

export type DownloadStatus = "downloading" | "completed" | "error";
export interface DownloadItem {
  id: string;
  url: string;
  name: string;
  received: number;
  total: number;
  status: DownloadStatus;
  error?: string;
}

type DMState = { items: DownloadItem[]; toast: { id: number; message: string } | null };

class DownloadManager {
  private state: DMState = { items: [], toast: null };
  private listeners = new Set<() => void>();
  private controllers = new Map<string, AbortController>();
  private seq = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  getSnapshot = () => this.state;
  private set(patch: Partial<DMState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }
  private update(id: string, patch: Partial<DownloadItem>) {
    this.set({ items: this.state.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) });
  }
  isActive(url: string) {
    return this.state.items.some((i) => i.url === url && i.status === "downloading");
  }
  hasActive() {
    return this.state.items.some((i) => i.status === "downloading");
  }
  start(url: string, name: string) {
    const id = `dl-${Date.now()}-${++this.seq}`;
    this.set({ items: [{ id, url, name, received: 0, total: 0, status: "downloading" }, ...this.state.items] });
    return id;
  }
  setController(id: string, c: AbortController) {
    this.controllers.set(id, c);
  }
  progress(id: string, received: number, total: number) {
    this.update(id, { received, total });
  }
  complete(id: string) {
    this.controllers.delete(id);
    this.update(id, { status: "completed" });
  }
  fail(id: string, error: string) {
    this.controllers.delete(id);
    this.update(id, { status: "error", error });
  }
  cancel(id: string) {
    this.controllers.get(id)?.abort();
  }
  clear() {
    this.set({ items: this.state.items.filter((i) => i.status === "downloading") });
  }
  notify(message: string) {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.set({ toast: { id: ++this.seq, message } });
    this.toastTimer = setTimeout(() => this.set({ toast: null }), 3000);
  }
}

export const downloadManager = new DownloadManager();
