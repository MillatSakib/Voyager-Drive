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

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0 B/s";
  if (bytesPerSec < 1) return "1 B/s";
  const decimals = bytesPerSec >= 1024 * 1024 ? 2 : 1;
  return `${formatBytes(bytesPerSec, decimals)}/s`;
}

export function createSpeedTracker(options?: {
  stallTimeoutMs?: number;
  graceHoldMs?: number;
  windowMs?: number;
  emaAlpha?: number;
  sampleIntervalMs?: number;
  stabilityBlend?: number;
}) {
  const stallTimeoutMs = options?.stallTimeoutMs ?? 1200;
  const graceHoldMs = options?.graceHoldMs ?? stallTimeoutMs;
  const windowMs = options?.windowMs ?? 3000;
  const emaAlpha = options?.emaAlpha ?? 0.15;
  const sampleIntervalSec = (options?.sampleIntervalMs ?? 250) / 1000;
  const stabilityBlend = options?.stabilityBlend ?? 0;
  const startTime = performance.now();
  let lastSampleTime = startTime;
  let lastChunkTime = startTime;
  let emaSpeed = 0;
  const samples: Array<{ t: number; b: number }> = [{ t: startTime, b: 0 }];

  return {
    record(totalBytes: number, now: number = performance.now()): number {
      lastChunkTime = now;
      samples.push({ t: now, b: totalBytes });
      while (samples.length > 2 && now - samples[0].t > windowMs) {
        samples.shift();
      }

      const sampleDt = (now - lastSampleTime) / 1000;
      if (sampleDt >= sampleIntervalSec) {
        const anchor = samples[0];
        const winDt = Math.max((now - anchor.t) / 1000, 0.05);
        const winBytes = Math.max(0, totalBytes - anchor.b);
        const windowSpeed = winBytes / winDt;
        const totalElapsed = Math.max((now - startTime) / 1000, 0.05);
        const cumulativeSpeed = totalBytes / totalElapsed;
        const blendedSpeed =
          stabilityBlend > 0
            ? windowSpeed * (1 - stabilityBlend) + cumulativeSpeed * stabilityBlend
            : windowSpeed;
        emaSpeed =
          emaSpeed === 0
            ? blendedSpeed
            : emaSpeed * (1 - emaAlpha) + blendedSpeed * emaAlpha;
        lastSampleTime = now;
      } else if (emaSpeed === 0 && now - startTime >= 40 && totalBytes > 0) {
        emaSpeed = totalBytes / ((now - startTime) / 1000);
      }
      return emaSpeed;
    },
    checkStall(now: number = performance.now()): boolean {
      if (now - lastChunkTime > stallTimeoutMs && emaSpeed > 0) {
        emaSpeed = 0;
        return true;
      }
      return false;
    },
    getDisplaySpeed(now: number = performance.now()): number {
      if (emaSpeed <= 0) return 0;
      const idleMs = now - lastChunkTime;
      if (idleMs <= graceHoldMs) return emaSpeed;
      if (idleMs > stallTimeoutMs) return 0;
      const span = Math.max(1, stallTimeoutMs - graceHoldMs);
      const decay = 1 - ((idleMs - graceHoldMs) / span) * 0.1;
      return Math.max(1, emaSpeed * decay);
    },
    finalSpeed(totalBytes: number, now: number = performance.now()): number {
      if (emaSpeed > 0) return emaSpeed;
      const elapsedSec = Math.max((now - startTime) / 1000, 0.001);
      return totalBytes > 0 ? totalBytes / elapsedSec : 0;
    },
  };
}

const CODE_FILE_EXTENSIONS = new Set([
  // Notebooks & literate programming
  'ipynb', 'rmd', 'qmd',
  // Python
  'py', 'pyw', 'pyi', 'pyx', 'pxd', 'pxi',
  // JS / TS / Web
  'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx',
  'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less', 'styl',
  'vue', 'svelte', 'astro', 'json', 'jsonc', 'json5', 'jsonl', 'ndjson', 'map', 'wat',
  // C / C++ / C# / Systems / GPU shaders / HDL
  'c', 'h', 'cc', 'cpp', 'cxx', 'c++', 'hpp', 'hh', 'hxx', 'h++',
  'cs', 'csx', 'm', 'mm', 'zig', 'nim', 'v', 'sv', 'svh', 'vhd', 'vhdl',
  'd', 'asm', 's', 'nasm', 'cu', 'cuh', 'wgsl', 'hlsl', 'glsl', 'vert', 'frag', 'comp', 'geom',
  // JVM / BEAM / Functional / Mobile
  'java', 'kt', 'kts', 'scala', 'sc', 'groovy', 'gradle', 'clj', 'cljs', 'cljc', 'edn',
  'fs', 'fsi', 'fsx', 'vb', 'vbs', 'go', 'mod', 'sum', 'rs', 'swift', 'dart',
  'rb', 'erb', 'rake', 'gemspec', 'php', 'phtml', 'pl', 'pm', 'pod',
  'lua', 'r', 'jl', 'ex', 'exs', 'erl', 'hrl', 'hs', 'lhs', 'ml', 'mli', 're', 'rei', 'elm', 'purs',
  'rkt', 'scm', 'lisp', 'cl', 'el', 'tcl', 'awk', 'sed', 'f', 'f90', 'f95', 'f03', 'for', 'pas', 'cob', 'cbl', 'ada', 'adb', 'ads',
  // Shell & Scripting
  'sh', 'bash', 'zsh', 'fish', 'ksh', 'csh', 'tcsh', 'ps1', 'psm1', 'psd1', 'bat', 'cmd', 'nu', 'xsh',
  // Query / API / Schema / Contracts
  'sql', 'psql', 'mysql', 'prisma', 'graphql', 'gql', 'proto', 'avsc', 'thrift', 'fbs',
  // Config / IaC / Build / Docs-as-code / Logs
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'cnf', 'properties', 'env', 'dotenv',
  'editorconfig', 'gitignore', 'gitattributes', 'gitmodules', 'dockerignore', 'npmignore',
  'npmrc', 'yarnrc', 'nvmrc', 'eslintrc', 'prettierrc', 'babelrc', 'browserslistrc',
  'dockerfile', 'containerfile', 'tf', 'tfvars', 'hcl', 'nix', 'cmake', 'mk', 'mak', 'meson', 'bzl', 'star',
  'xml', 'xsl', 'xslt', 'xsd', 'dtd', 'plist', 'pom', 'csproj', 'vbproj', 'fsproj', 'sln',
  'mdx', 'markdown', 'tex', 'bib', 'sty', 'cls', 'rst', 'adoc', 'org', 'wiki', 'diff', 'patch',
  'sol', 'vy', 'move', 'cairo', 'lock', 'tsv', 'log',
]);

const CODE_SPECIAL_BASENAMES = new Set([
  'dockerfile', 'containerfile', 'makefile', 'gnumakefile', 'cmakelists.txt',
  'procfile', 'rakefile', 'gemfile', 'podfile', 'fastfile', 'appfile', 'brewfile',
  'vagrantfile', 'jenkinsfile', 'justfile', 'taskfile',
  '.env', '.env.local', '.env.example', '.env.development', '.env.production', '.env.test', '.env.staging',
  '.gitignore', '.gitattributes', '.gitmodules', '.dockerignore', '.npmignore', '.npmrc', '.yarnrc', '.nvmrc',
  '.editorconfig', '.eslintrc', '.prettierrc', '.babelrc', 'license', 'readme', 'changelog', 'authors', 'contributors', 'codeowners',
]);

const KNOWN_BINARY_EXTENSIONS = new Set([
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'zst', 'lz4', 'cab', 'iso', 'img', 'dmg', 'vhd', 'vhdx',
  'exe', 'dll', 'so', 'dylib', 'msi', 'deb', 'rpm', 'apk', 'ipa', 'appimage', 'bin', 'dat', 'o', 'a', 'lib', 'obj', 'class', 'pyc', 'pyo', 'pyd', 'wasm',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key', 'epub', 'mobi',
  'sqlite', 'sqlite3', 'db', 'mdb', 'accdb', 'parquet', 'orc', 'feather', 'arrow', 'onnx', 'pt', 'pth', 'safetensors', 'h5', 'hdf5', 'pkl', 'pickle', 'npy', 'npz',
  'ttf', 'otf', 'woff', 'woff2', 'eot', 'psd', 'ai', 'eps', 'sketch', 'fig', 'blend', 'fbx', 'glb', 'gltf',
]);

const PLAIN_TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'nfo', 'rtf']);

function getLowerBasenameAndExt(filename: string): { base: string; ext: string } {
  const clean = filename.split('?')[0].split('#')[0];
  const base = (clean.split('/').pop() || clean).toLowerCase().trim();
  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx > 0 ? base.slice(dotIdx + 1) : '';
  return { base, ext };
}

export function isCodeFilename(filename: string): boolean {
  const { base, ext } = getLowerBasenameAndExt(filename);
  if (!base) return false;
  if (CODE_SPECIAL_BASENAMES.has(base) || base.startsWith('.env.')) return true;
  if (base.startsWith('.') && base.indexOf('.', 1) === -1 && CODE_FILE_EXTENSIONS.has(base.slice(1))) return true;
  return Boolean(ext && CODE_FILE_EXTENSIONS.has(ext));
}

export function isKnownBinaryFilename(filename: string): boolean {
  const { ext } = getLowerBasenameAndExt(filename);
  return Boolean(ext && KNOWN_BINARY_EXTENSIONS.has(ext));
}

export function isHtmlOrExecutableMarkup(filename: string, mime?: string): boolean {
  const { ext } = getLowerBasenameAndExt(filename);
  const m = (mime || '').toLowerCase().split(';')[0].trim();
  return ext === 'html' || ext === 'htm' || ext === 'xhtml' || m === 'text/html' || m === 'application/xhtml+xml';
}

export function looksLikeUtf8TextBytes(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true;
  const sampleLen = Math.min(bytes.length, 32 * 1024);
  let suspiciousControls = 0;

  // Decode UTF-8 strictly if valid; reject invalid multi-byte sequences when clearly binary
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    // Avoid failing on a split UTF-8 codepoint at sample boundary by dropping up to 3 trailing bytes
    let end = sampleLen;
    if (sampleLen < bytes.length && (bytes[sampleLen - 1] & 0x80) !== 0) {
      let leadIdx = sampleLen - 1;
      while (leadIdx > 0 && sampleLen - 1 - leadIdx < 3 && (bytes[leadIdx] & 0b11000000) === 0b10000000) {
        leadIdx--;
      }
      const lead = bytes[leadIdx];
      const expectedLen =
        (lead & 0b11111000) === 0b11110000 ? 4 :
        (lead & 0b11110000) === 0b11100000 ? 3 :
        (lead & 0b11100000) === 0b11000000 ? 2 : 1;
      if (leadIdx + expectedLen > sampleLen) {
        end = leadIdx;
      }
    }
    decoder.decode(bytes.subarray(0, end));
  } catch {
    return false;
  }

  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0) return false; // NUL byte -> binary
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c) {
      suspiciousControls++;
    }
  }
  return suspiciousControls / sampleLen <= 0.01;
}

export function getMimeTypeFromFilename(filename: string, fallbackMime?: string): string {
  if (fallbackMime && fallbackMime !== 'application/octet-stream' && fallbackMime !== 'binary/octet-stream') {
    return fallbackMime;
  }
  const { base, ext } = getLowerBasenameAndExt(filename);
  if (CODE_SPECIAL_BASENAMES.has(base) || base.startsWith('.env.')) {
    return base.endsWith('.json') ? 'application/json' : 'text/plain';
  }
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
    log: 'text/plain',
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    md: 'text/markdown',
    mdx: 'text/markdown',
    markdown: 'text/markdown',
    json: 'application/json',
    jsonc: 'application/json',
    json5: 'application/json',
    jsonl: 'application/json',
    ndjson: 'application/json',
    ipynb: 'application/x-ipynb+json',
    xml: 'application/xml',
    html: 'text/html',
    htm: 'text/html',
    css: 'text/css',
    scss: 'text/x-scss',
    sass: 'text/x-sass',
    less: 'text/x-less',
    js: 'application/javascript',
    mjs: 'application/javascript',
    cjs: 'application/javascript',
    jsx: 'text/jsx',
    ts: 'application/typescript',
    mts: 'application/typescript',
    cts: 'application/typescript',
    tsx: 'text/tsx',
    py: 'text/x-python',
    pyw: 'text/x-python',
    pyi: 'text/x-python',
    java: 'text/x-java-source',
    c: 'text/x-c',
    h: 'text/x-c',
    cpp: 'text/x-c++src',
    cc: 'text/x-c++src',
    cxx: 'text/x-c++src',
    hpp: 'text/x-c++hdr',
    cs: 'text/x-csharp',
    go: 'text/x-go',
    rs: 'text/x-rustsrc',
    rb: 'text/x-ruby',
    php: 'application/x-httpd-php',
    swift: 'text/x-swift',
    kt: 'text/x-kotlin',
    kts: 'text/x-kotlin',
    scala: 'text/x-scala',
    dart: 'application/dart',
    r: 'text/x-r',
    rmd: 'text/markdown',
    qmd: 'text/markdown',
    sql: 'application/sql',
    sh: 'application/x-sh',
    bash: 'application/x-sh',
    zsh: 'application/x-sh',
    ps1: 'text/plain',
    bat: 'text/plain',
    yaml: 'application/x-yaml',
    yml: 'application/x-yaml',
    toml: 'application/toml',
    ini: 'text/plain',
    cfg: 'text/plain',
    conf: 'text/plain',
    env: 'text/plain',
    properties: 'text/plain',
    vue: 'text/plain',
    svelte: 'text/plain',
    astro: 'text/plain',
    proto: 'text/plain',
    graphql: 'application/graphql',
    gql: 'application/graphql',
    prisma: 'text/plain',
    tf: 'text/plain',
    hcl: 'text/plain',
    diff: 'text/x-diff',
    patch: 'text/x-diff',
    tex: 'application/x-tex',
  };
  if (map[ext]) return map[ext];
  if (isCodeFilename(filename)) return 'text/plain';
  return fallbackMime || 'application/octet-stream';
}

export function getFileCategory(filename: string, mimeType: string = ''): 'folder' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'other' {
  if (filename.endsWith('/') || mimeType === 'application/x-directory') {
    return 'folder';
  }
  const { ext } = getLowerBasenameAndExt(filename);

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
  if (
    isCodeFilename(filename) ||
    mimeType === 'application/x-ipynb+json' ||
    mimeType === 'application/json' ||
    mimeType === 'application/javascript' ||
    mimeType === 'application/typescript' ||
    mimeType === 'application/xml' ||
    mimeType === 'text/plain' ||
    mimeType === 'text/x-python'
  ) {
    return 'code';
  }
  return 'other';
}

export function resolveEffectiveMime(filename: string, storedMime?: string): string {
  if (storedMime && storedMime !== 'application/octet-stream' && storedMime !== 'binary/octet-stream') {
    return storedMime;
  }
  return getMimeTypeFromFilename(filename, storedMime);
}

export function resolveEffectiveCategory(
  filename: string,
  storedMime?: string,
  storedCategory?: 'folder' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'other'
): 'folder' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'other' {
  if (storedCategory === 'folder') return 'folder';
  const effectiveMime = resolveEffectiveMime(filename, storedMime);
  if (!storedCategory || storedCategory === 'other') {
    return getFileCategory(filename, effectiveMime);
  }
  return storedCategory;
}

export function isPreviewableCodeOrTextFile(
  filename: string,
  mime?: string,
  category?: string,
  size?: number
): { previewable: boolean; sniffRequired: boolean } {
  const { ext } = getLowerBasenameAndExt(filename);
  const m = (mime || '').toLowerCase().split(';')[0].trim();

  if (category === 'image' || category === 'video' || category === 'audio' || category === 'archive') {
    return { previewable: false, sniffRequired: false };
  }
  if (ext === 'pdf' || m === 'application/pdf') {
    return { previewable: false, sniffRequired: false };
  }
  if (
    category === 'code' ||
    isCodeFilename(filename) ||
    PLAIN_TEXT_EXTENSIONS.has(ext) ||
    m.startsWith('text/') ||
    m === 'application/json' ||
    m === 'application/x-ipynb+json' ||
    m === 'application/javascript' ||
    m === 'application/typescript' ||
    m === 'application/xml' ||
    m === 'application/sql' ||
    m === 'application/toml' ||
    m === 'application/x-yaml' ||
    m === 'application/x-sh' ||
    m === 'application/graphql' ||
    m.endsWith('+json') ||
    m.endsWith('+xml')
  ) {
    return { previewable: true, sniffRequired: false };
  }

  // Fallback for unknown code/script extensions saved as 'other' with generic mime (<= 5 MiB)
  if (
    (!category || category === 'other') &&
    !isKnownBinaryFilename(filename) &&
    (!m || m === 'application/octet-stream' || m === 'binary/octet-stream') &&
    (size === undefined || size <= 5 * 1024 * 1024)
  ) {
    return { previewable: true, sniffRequired: true };
  }

  return { previewable: false, sniffRequired: false };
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

export async function downloadFile(
  url?: string | null,
  filename: string = "download",
  expectedSize?: number
): Promise<void> {
  if (!url || typeof window === "undefined") return;
  // Same file already downloading -> just notify
  if (downloadManager.isActive(url)) {
    downloadManager.notify(`"${filename}" is already downloading`);
    return;
  }
  const initialTotal = typeof expectedSize === "number" && expectedSize > 0 ? expectedSize : 0;
  const id = downloadManager.start(url, filename, initialTotal);
  const controller = new AbortController();
  downloadManager.setController(id, controller);

  let stallTimer: ReturnType<typeof setInterval> | null = null;

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(res.status === 403 ? "Download not allowed" : "Download failed");

    const xDownloadCountRaw = res.headers.get("x-download-count");
    const xFileSize = Number(res.headers.get("x-file-size"));
    const hasEncoding = Boolean(res.headers.get("content-encoding"));
    const contentLength = !hasEncoding ? Number(res.headers.get("content-length")) : 0;
    let total =
      Number.isFinite(xFileSize) && xFileSize > 0
        ? xFileSize
        : initialTotal > 0
        ? initialTotal
        : Number.isFinite(contentLength) && contentLength > 0
        ? contentLength
        : 0;

    if (total !== initialTotal) {
      downloadManager.progress(id, 0, total, 0);
    }

    const speedTracker = createSpeedTracker();
    let blob: Blob;
    let received = 0;
    let latestSpeed = 0;

    if (res.body) {
      const reader = res.body.getReader();
      const chunks: BlobPart[] = [];
      let lastEmitTime = 0;

      stallTimer = setInterval(() => {
        if (speedTracker.checkStall()) {
          latestSpeed = 0;
          downloadManager.progress(id, received, total, 0);
        }
      }, 500);

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length > 0) {
          chunks.push(value as BlobPart);
          received += value.length;
          const now = performance.now();
          latestSpeed = speedTracker.record(received, now);

          if (total > 0 && received > total) {
            total = received;
          }

          if (now - lastEmitTime >= 100) {
            lastEmitTime = now;
            downloadManager.progress(id, received, total, latestSpeed);
          }
        }
      }
      blob = new Blob(chunks, { type: res.headers.get("content-type") || "application/octet-stream" });
    } else {
      blob = await res.blob();
      received = blob.size;
    }

    if (controller.signal.aborted) {
      throw new DOMException("Cancelled", "AbortError");
    }

    const finalTotal = total > 0 ? Math.max(total, received) : received;
    const finalSpeed = latestSpeed > 0 ? latestSpeed : speedTracker.finalSpeed(received);

    const blobUrl = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      link.remove();
    }, 150);
    setTimeout(() => {
      window.URL.revokeObjectURL(blobUrl);
    }, 2_000);

    downloadManager.complete(id, received, finalTotal, finalSpeed);

    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      const parsedDownloadCount =
        xDownloadCountRaw !== null && xDownloadCountRaw.trim() !== ""
          ? Number(xDownloadCountRaw)
          : NaN;
      window.dispatchEvent(
        new CustomEvent("voyager:file-downloaded", {
          detail: {
            url,
            downloadCount: Number.isFinite(parsedDownloadCount) ? parsedDownloadCount : undefined,
          },
        })
      );
    }
  } catch (e) {
    if ((e as Error)?.name === "AbortError") {
      downloadManager.fail(id, "Cancelled");
    } else {
      downloadManager.fail(id, (e as Error)?.message || "Download failed");
    }
  } finally {
    if (stallTimer) clearInterval(stallTimer);
  }
}

export type DownloadStatus = "downloading" | "completed" | "error";
export interface DownloadItem {
  id: string;
  url: string;
  name: string;
  received: number;
  total: number;
  speed: number;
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
  start(url: string, name: string, total: number = 0) {
    const id = `dl-${Date.now()}-${++this.seq}`;
    this.set({
      items: [{ id, url, name, received: 0, total, speed: 0, status: "downloading" }, ...this.state.items],
    });
    return id;
  }
  setController(id: string, c: AbortController) {
    this.controllers.set(id, c);
  }
  progress(id: string, received: number, total: number, speed: number) {
    this.update(id, { received, total, speed });
  }
  complete(id: string, received?: number, total?: number, speed?: number) {
    this.controllers.delete(id);
    const current = this.state.items.find((i) => i.id === id);
    const nextReceived = received ?? current?.received ?? 0;
    const nextTotal = total ?? current?.total ?? nextReceived;
    this.update(id, {
      status: "completed",
      received: nextReceived,
      total: nextTotal,
      speed: speed ?? current?.speed ?? 0,
    });
  }
  fail(id: string, error: string) {
    this.controllers.delete(id);
    this.update(id, { status: "error", speed: 0, error });
  }
  cancel(id: string) {
    this.controllers.get(id)?.abort();
  }
  clear() {
    this.set({ items: this.state.items.filter((i) => i.status === "downloading") });
  }
  cancelAll() {
    for (const c of this.controllers.values()) {
      c.abort();
    }
    this.controllers.clear();
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.set({ items: [], toast: null });
  }
  notify(message: string) {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.set({ toast: { id: ++this.seq, message } });
    this.toastTimer = setTimeout(() => this.set({ toast: null }), 3000);
  }
}

export const downloadManager = new DownloadManager();

export class HttpRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly transient: boolean
  ) {
    super(message);
    this.name = "HttpRequestError";
  }
}

export function isRetryableHttpStatus(status: number): boolean {
  return (
    status === 0 ||
    status === 408 ||
    status === 429 ||
    (status >= 500 && status !== 501 && status !== 507)
  );
}

/**
 * Safely parse an API JSON payload without crashing on plain-text/HTML
 * platform error responses (e.g., Vercel 500 "A server error has occurred").
 */
export function parseApiJsonResponse<
  T extends Record<string, unknown> = Record<string, unknown>,
>(
  rawText: string,
  status: number,
  fallbackMessage: string
): T {
  const trimmed = rawText.trim();
  let parsed: unknown = null;

  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const snippet = trimmed.replace(/\s+/g, " ").slice(0, 120);
      const message =
        status >= 500
          ? `Server error (${status}): ${snippet}`
          : status === 413
            ? "Payload too large for server limit (413)"
            : `${fallbackMessage} (${status}): ${snippet}`;
      throw new HttpRequestError(message, status, isRetryableHttpStatus(status));
    }
  }

  const obj =
    parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};

  if (status < 200 || status >= 300 || !obj.ok) {
    throw new HttpRequestError(
      typeof obj.error === "string" && obj.error
        ? obj.error
        : `${fallbackMessage} (${status})`,
      status,
      isRetryableHttpStatus(status)
    );
  }

  return obj as T;
}

export async function readApiJsonResponse<
  T extends Record<string, unknown> = Record<string, unknown>,
>(
  res: Response,
  fallbackMessage: string
): Promise<T> {
  const rawText = await res.text();
  return parseApiJsonResponse<T>(rawText, res.status, fallbackMessage);
}

export async function fetchApiJson<
  T extends Record<string, unknown> = Record<string, unknown>,
>(
  input: RequestInfo | URL,
  init: RequestInit,
  fallbackMessage: string
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      throw err;
    }
    const msg = err instanceof Error ? err.message : "Network error";
    throw new HttpRequestError(msg || fallbackMessage, 0, true);
  }
  return readApiJsonResponse<T>(res, fallbackMessage);
}

/**
 * Retry transient network / 5xx / 429 errors with exponential backoff while
 * respecting AbortSignal cancellation immediately.
 */
export async function retryTransientAsync<T>(
  task: () => Promise<T>,
  options: {
    maxAttempts?: number;
    baseDelayMs?: number;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 600;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new DOMException("Cancelled", "AbortError");
    }
    try {
      return await task();
    } catch (err: unknown) {
      lastError = err;
      const isCancelled =
        options.signal?.aborted ||
        (err instanceof Error && err.name === "AbortError");
      const isRetryable = err instanceof HttpRequestError && err.transient;

      if (isCancelled || !isRetryable || attempt >= maxAttempts) {
        throw err;
      }

      const base = baseDelayMs * Math.pow(2, attempt - 1);
      const delayMs = Math.round(base * (0.85 + Math.random() * 0.3));
      await new Promise<void>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new DOMException("Cancelled", "AbortError"));
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException("Cancelled", "AbortError"));
        };
        const timer = setTimeout(() => {
          options.signal?.removeEventListener("abort", onAbort);
          resolve();
        }, delayMs);
        options.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  }

  throw lastError;
}
