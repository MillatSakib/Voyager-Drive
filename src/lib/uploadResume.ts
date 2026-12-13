import { HttpRequestError, readApiJsonResponse, retryTransientAsync } from "./utils";

export interface ResumeCandidate {
  uploadId: string;
  nodeId?: string;
}

export type ServerUploadInitResponse = {
  ok: true;
  uploadId: string;
  nodeId?: string;
  chunkSize: number;
  totalChunks: number;
};

export type ServerUploadResumeResponse = {
  ok: true;
  uploadId: string;
  nodeId?: string;
  name?: string;
  size: number;
  chunkSize: number;
  totalChunks: number;
  receivedIndexes: number[];
  verifiedBytes?: number;
  expiresAt?: string;
};

export type UploadSessionResolution =
  | {
      mode: "resumed";
      uploadId: string;
      nodeId?: string;
      chunkSize: number;
      totalChunks: number;
      receivedIndexes: number[];
      initialUploadedBytes: number;
    }
  | {
      mode: "already_completed";
      node: Record<string, unknown>;
    }
  | {
      mode: "restarted" | "fresh";
      uploadId: string;
      nodeId?: string;
      chunkSize: number;
      totalChunks: number;
    };

async function requestApiJson<T extends Record<string, unknown>>(
  doFetch: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  fallbackMessage: string
): Promise<T> {
  let res: Response;
  try {
    res = await doFetch(input, init);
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
 * Computes verified uploaded byte count from deduplicated chunk indexes without drift on the tail chunk.
 */
export function computeUploadedBytesFromChunkIndexes(
  receivedIndexes: Iterable<number>,
  fileSize: number,
  chunkSize: number,
  totalChunks: number
): number {
  if (fileSize <= 0 || chunkSize <= 0 || totalChunks <= 0) return 0;
  const seen = new Set<number>();
  let bytes = 0;

  for (const idx of receivedIndexes) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= totalChunks || seen.has(idx)) {
      continue;
    }
    seen.add(idx);
    const expectedLen =
      idx === totalChunks - 1 ? Math.max(0, fileSize - idx * chunkSize) : chunkSize;
    bytes += expectedLen;
  }

  return Math.min(fileSize, bytes);
}

/**
 * Deletes an incomplete server upload session and all of its stored R2/DB chunks.
 * Accepts an optional nodeId fallback in case the UploadDoc record already expired.
 */
export async function deleteServerUploadSession(
  uploadId: string,
  nodeId?: string,
  options?: { keepalive?: boolean; fetcher?: typeof fetch }
): Promise<boolean> {
  if (!uploadId) return false;
  const doFetch = options?.fetcher ?? fetch;
  const query = nodeId ? `?nodeId=${encodeURIComponent(nodeId)}` : "";
  try {
    const res = await doFetch(`/api/uploads/${encodeURIComponent(uploadId)}${query}`, {
      method: "DELETE",
      ...(options?.keepalive ? { keepalive: true } : {}),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function isMatchingUploadSession(
  file: Pick<File, "size">,
  remote: ServerUploadResumeResponse
): boolean {
  if (!remote || remote.size !== file.size) return false;
  if (!Number.isFinite(remote.chunkSize) || remote.chunkSize <= 0) return false;
  const expectedTotalChunks = file.size === 0 ? 1 : Math.ceil(file.size / remote.chunkSize);
  return remote.totalChunks === expectedTotalChunks && Array.isArray(remote.receivedIndexes);
}

/**
 * Checks whether an existing upload session can be resumed cleanly; if not (expired, 404, 410,
 * or metadata mismatch), deletes all previous chunks on the server before initializing a fresh upload.
 * Transient network/5xx errors propagate without deleting the resumable session so the user can retry again.
 */
export async function resolveOrStartUploadSession(params: {
  file: Pick<File, "name" | "size" | "type">;
  parentId: string | null;
  resumeCandidate?: ResumeCandidate | null;
  signal: AbortSignal;
  onPhaseChange?: (phase: "resuming" | "cleaning" | "starting") => void;
  onBeforeRestart?: () => void;
  fetcher?: typeof fetch;
}): Promise<UploadSessionResolution> {
  const { file, parentId, resumeCandidate, signal, onPhaseChange, onBeforeRestart, fetcher } = params;
  const doFetch = fetcher ?? fetch;

  const startFresh = async (mode: "fresh" | "restarted"): Promise<UploadSessionResolution> => {
    onPhaseChange?.("starting");
    const initData = await requestApiJson<ServerUploadInitResponse>(
      doFetch,
      "/api/uploads",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          name: file.name,
          size: file.size,
          mime: file.type || "application/octet-stream",
          parentId,
        }),
      },
      "Failed to initialize upload"
    );

    return {
      mode,
      uploadId: initData.uploadId,
      nodeId: initData.nodeId,
      chunkSize: initData.chunkSize,
      totalChunks: initData.totalChunks,
    };
  };

  if (!resumeCandidate?.uploadId) {
    return startFresh("fresh");
  }

  onPhaseChange?.("resuming");

  let remoteState: ServerUploadResumeResponse | null = null;
  let probeStatus: number | null = null;

  try {
    remoteState = await retryTransientAsync(
      () =>
        requestApiJson<ServerUploadResumeResponse>(
          doFetch,
          `/api/uploads/${encodeURIComponent(resumeCandidate.uploadId)}`,
          { cache: "no-store", signal },
          "Failed to verify upload session"
        ),
      { maxAttempts: 2, baseDelayMs: 400, signal }
    );
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (signal.aborted) {
      throw new DOMException("Cancelled", "AbortError");
    }
    if (err instanceof HttpRequestError) {
      probeStatus = err.status;
      if (err.status === 0 || err.status >= 500 || err.status === 401) {
        // Offline / transient server error / auth issue: keep the partial chunks intact so user can retry
        throw err;
      }
    } else {
      throw err;
    }
  }

  if (remoteState && isMatchingUploadSession(file, remoteState)) {
    const validIndexes = Array.from(
      new Set(
        remoteState.receivedIndexes.filter(
          (i) => Number.isInteger(i) && i >= 0 && i < remoteState.totalChunks
        )
      )
    ).sort((a, b) => a - b);

    const initialUploadedBytes = computeUploadedBytesFromChunkIndexes(
      validIndexes,
      file.size,
      remoteState.chunkSize,
      remoteState.totalChunks
    );

    return {
      mode: "resumed",
      uploadId: remoteState.uploadId || resumeCandidate.uploadId,
      nodeId: remoteState.nodeId || resumeCandidate.nodeId,
      chunkSize: remoteState.chunkSize,
      totalChunks: remoteState.totalChunks,
      receivedIndexes: validIndexes,
      initialUploadedBytes,
    };
  }

  // If the upload session is missing, check whether /complete already succeeded on the server before restarting
  if (probeStatus === 404 && resumeCandidate.nodeId) {
    try {
      const nodeRes = await doFetch(`/api/nodes/${encodeURIComponent(resumeCandidate.nodeId)}`, {
        cache: "no-store",
        signal,
      });
      const nodeJson = await nodeRes.json().catch(() => null);
      if (nodeRes.ok && nodeJson?.ok && nodeJson.node?.status === "ready") {
        return {
          mode: "already_completed",
          node: nodeJson.node as Record<string, unknown>,
        };
      }
    } catch (err: unknown) {
      if ((err instanceof DOMException && err.name === "AbortError") || signal.aborted) {
        throw new DOMException("Cancelled", "AbortError");
      }
    }
  }

  // Resume was impossible (expired, 404/400/410, or metadata mismatch) -> delete old chunks first, then restart
  onPhaseChange?.("cleaning");
  onBeforeRestart?.();
  await deleteServerUploadSession(resumeCandidate.uploadId, resumeCandidate.nodeId, {
    fetcher: doFetch,
  });

  if (signal.aborted) {
    throw new DOMException("Cancelled", "AbortError");
  }

  return startFresh("restarted");
}
