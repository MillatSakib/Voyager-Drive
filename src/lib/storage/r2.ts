import crypto from "crypto";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { ChunkStore, BucketRef, StoredObjectSummary, BatchDeleteResult } from "./ChunkStore";
import { decryptVault } from "../crypto/vault";

interface CachedClient {
  client: S3Client;
  expiresAt: number;
}

const isServerlessRuntime = Boolean(
  process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.NETLIFY ||
    process.env.FUNCTION_TARGET
);

const DEFAULT_R2_TIMEOUT_MS = isServerlessRuntime ? 20_000 : 35_000;
const DEFAULT_R2_DELETE_TIMEOUT_MS = isServerlessRuntime ? 12_000 : 20_000;
const DEFAULT_R2_BATCH_DELETE_TIMEOUT_MS = isServerlessRuntime ? 15_000 : 30_000;
const DEFAULT_R2_PROBE_TIMEOUT_MS = 8_000;
const DEFAULT_R2_MAX_ATTEMPTS = isServerlessRuntime ? 2 : 3;

function combineAbortSignal(signal?: AbortSignal, timeoutMs = DEFAULT_R2_TIMEOUT_MS): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function getHttpStatusCode(err: unknown): number | undefined {
  return (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
}

async function runWithR2Retries<T>(
  operation: () => Promise<T>,
  options: { maxAttempts?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_R2_MAX_ATTEMPTS);
  let attempts = 0;

  while (attempts < maxAttempts) {
    try {
      attempts++;
      return await operation();
    } catch (err: unknown) {
      const statusCode = getHttpStatusCode(err);
      if (options.signal?.aborted || attempts >= maxAttempts || (statusCode && statusCode < 500)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, Math.pow(2, attempts) * 100));
    }
  }
  throw new Error("R2 operation exhausted retries");
}

export class R2ChunkStore implements ChunkStore {
  // In-memory cache of decrypted S3Clients, short TTL
  private clientCache = new Map<string, CachedClient>();

  private createClient(bucket: BucketRef): S3Client {
    const plainJson = decryptVault(bucket.credsEnc, "bucket-creds", bucket._id).toString("utf8");
    const creds = JSON.parse(plainJson);

    return new S3Client({
      region: "auto",
      endpoint: bucket.endpoint || `https://${bucket.cloudAccountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: creds.accessKeyId,
        secretAccessKey: creds.secretAccessKey,
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }

  private pruneExpiredClients(now: number): void {
    for (const [id, entry] of this.clientCache.entries()) {
      if (entry.expiresAt <= now) {
        try {
          entry.client.destroy();
        } catch {}
        this.clientCache.delete(id);
      }
    }
  }

  dispose(bucketId: string): void {
    const cached = this.clientCache.get(bucketId);
    if (cached) {
      try {
        cached.client.destroy();
      } catch {}
      this.clientCache.delete(bucketId);
    }
  }

  private getClient(bucket: BucketRef): { client: S3Client; ephemeral: boolean } {
    // Never cache temporary synthetic probe IDs (e.g. failed Add Bucket tests)
    if (bucket._id === "probe") {
      return { client: this.createClient(bucket), ephemeral: true };
    }

    const now = Date.now();
    this.pruneExpiredClients(now);

    const cached = this.clientCache.get(bucket._id);
    if (cached && cached.expiresAt > now) {
      return { client: cached.client, ephemeral: false };
    }

    const client = this.createClient(bucket);
    this.clientCache.set(bucket._id, {
      client,
      expiresAt: now + 10 * 60 * 1000,
    });

    return { client, ephemeral: false };
  }

  private async withClient<T>(
    bucket: BucketRef,
    fn: (client: S3Client) => Promise<T>
  ): Promise<T> {
    const { client, ephemeral } = this.getClient(bucket);
    try {
      return await fn(client);
    } finally {
      if (ephemeral) {
        try {
          client.destroy();
        } catch {}
      }
    }
  }

  async put(
    bucket: BucketRef,
    key: string,
    body: Buffer,
    sha256B64?: string,
    options?: { timeoutMs?: number; maxAttempts?: number }
  ): Promise<void> {
    await this.withClient(bucket, (client) =>
      runWithR2Retries(
        async () => {
          const command = new PutObjectCommand({
            Bucket: bucket.bucketName,
            Key: key,
            Body: body,
            ContentType: "application/octet-stream",
            ChecksumSHA256: sha256B64,
          });
          await client.send(command, {
            abortSignal: combineAbortSignal(undefined, options?.timeoutMs ?? DEFAULT_R2_TIMEOUT_MS),
          });
        },
        { maxAttempts: options?.maxAttempts }
      )
    );
  }

  async get(
    bucket: BucketRef,
    key: string,
    signal?: AbortSignal,
    options?: { timeoutMs?: number; maxAttempts?: number }
  ): Promise<Buffer> {
    return this.withClient(bucket, (client) =>
      runWithR2Retries(
        async () => {
          let bodyStream:
            | { destroy?: () => void; transformToByteArray: () => Promise<Uint8Array> }
            | undefined;
          try {
            const combinedSignal = combineAbortSignal(
              signal,
              options?.timeoutMs ?? DEFAULT_R2_TIMEOUT_MS
            );
            const command = new GetObjectCommand({
              Bucket: bucket.bucketName,
              Key: key,
            });
            const res = await client.send(command, { abortSignal: combinedSignal });
            bodyStream = res.Body as typeof bodyStream;

            const abortBody = () => {
              try {
                bodyStream?.destroy?.();
              } catch {}
            };
            combinedSignal.addEventListener("abort", abortBody, { once: true });
            try {
              const bytes = await bodyStream?.transformToByteArray();
              if (!bytes) throw new Error("Empty body returned from R2");
              return Buffer.from(bytes);
            } finally {
              combinedSignal.removeEventListener("abort", abortBody);
            }
          } catch (err: unknown) {
            try {
              bodyStream?.destroy?.();
            } catch {}
            throw err;
          }
        },
        { maxAttempts: options?.maxAttempts, signal }
      )
    );
  }

  async head(bucket: BucketRef, key: string): Promise<{ size: number } | null> {
    return this.withClient(bucket, async (client) => {
      try {
        const command = new HeadObjectCommand({
          Bucket: bucket.bucketName,
          Key: key,
        });
        const res = await client.send(command, { abortSignal: combineAbortSignal(undefined, 15_000) });
        return { size: res.ContentLength || 0 };
      } catch {
        return null;
      }
    });
  }

  async delete(
    bucket: BucketRef,
    key: string,
    options?: { timeoutMs?: number; maxAttempts?: number }
  ): Promise<void> {
    await this.withClient(bucket, (client) =>
      runWithR2Retries(
        async () => {
          const command = new DeleteObjectCommand({
            Bucket: bucket.bucketName,
            Key: key,
          });
          await client.send(command, {
            abortSignal: combineAbortSignal(
              undefined,
              options?.timeoutMs ?? DEFAULT_R2_DELETE_TIMEOUT_MS
            ),
          });
        },
        { maxAttempts: options?.maxAttempts }
      )
    );
  }

  async deleteMany(bucket: BucketRef, keys: string[]): Promise<BatchDeleteResult> {
    const uniqueKeys = Array.from(new Set(keys)).filter(Boolean);
    if (uniqueKeys.length === 0) {
      return { deleted: [], errors: [] };
    }

    return this.withClient(bucket, async (client) => {
      const deleted: string[] = [];
      const errors: string[] = [];

      for (let offset = 0; offset < uniqueKeys.length; offset += 1000) {
        const batch = uniqueKeys.slice(offset, offset + 1000);
        try {
          const res = await runWithR2Retries(async () => {
            const command = new DeleteObjectsCommand({
              Bucket: bucket.bucketName,
              Delete: {
                Objects: batch.map((Key) => ({ Key })),
                Quiet: false,
              },
            });
            return await client.send(command, {
              abortSignal: combineAbortSignal(undefined, DEFAULT_R2_BATCH_DELETE_TIMEOUT_MS),
            });
          });

          const failedSet = new Set<string>();
          for (const errItem of res.Errors || []) {
            if (errItem.Key && errItem.Code !== "NoSuchKey") {
              failedSet.add(errItem.Key);
            }
          }
          for (const key of batch) {
            if (failedSet.has(key)) {
              errors.push(key);
            } else {
              deleted.push(key);
            }
          }
        } catch {
          errors.push(...batch);
        }
      }
      return { deleted, errors };
    });
  }

  async list(bucket: BucketRef): Promise<StoredObjectSummary[]> {
    return this.withClient(bucket, async (client) => {
      const items: StoredObjectSummary[] = [];
      let continuationToken: string | undefined;

      do {
        const res = await client.send(
          new ListObjectsV2Command({
            Bucket: bucket.bucketName,
            ContinuationToken: continuationToken,
          }),
          { abortSignal: combineAbortSignal(undefined, 30_000) }
        );
        for (const obj of res.Contents || []) {
          if (obj.Key) {
            items.push({
              key: obj.Key,
              size: obj.Size || 0,
              lastModified: obj.LastModified ? new Date(obj.LastModified) : new Date(0),
            });
          }
        }
        continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (continuationToken);
      return items;
    });
  }

  async probe(
    bucket: BucketRef,
    options?: { timeoutMs?: number }
  ): Promise<{ ok: boolean; ms: number }> {
    const start = Date.now();
    const timeoutMs = options?.timeoutMs ?? DEFAULT_R2_PROBE_TIMEOUT_MS;
    const probeKey = `_probe_${crypto.randomBytes(8).toString("hex")}`;
    const probeData = Buffer.from("probe");
    try {
      await this.put(bucket, probeKey, probeData, undefined, { timeoutMs, maxAttempts: 1 });
      const readBack = await this.get(bucket, probeKey, undefined, { timeoutMs, maxAttempts: 1 });
      return { ok: readBack.length === 5, ms: Date.now() - start };
    } catch {
      return { ok: false, ms: Date.now() - start };
    } finally {
      await this.delete(bucket, probeKey, { timeoutMs: Math.min(timeoutMs, 5_000), maxAttempts: 1 }).catch(
        () => {}
      );
    }
  }
}
