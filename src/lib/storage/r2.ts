import crypto from "crypto";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { ChunkStore, BucketRef, StoredObjectSummary } from "./ChunkStore";
import { decryptVault } from "../crypto/vault";

interface CachedClient {
  client: S3Client;
  expiresAt: number;
}

const DEFAULT_R2_TIMEOUT_MS = 45_000;

function combineAbortSignal(signal?: AbortSignal, timeoutMs = DEFAULT_R2_TIMEOUT_MS): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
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

  async put(bucket: BucketRef, key: string, body: Buffer, sha256B64?: string): Promise<void> {
    const { client, ephemeral } = this.getClient(bucket);
    let attempts = 0;

    try {
      while (attempts < 3) {
        try {
          attempts++;
          const command = new PutObjectCommand({
            Bucket: bucket.bucketName,
            Key: key,
            Body: body,
            ContentType: "application/octet-stream",
            ChecksumSHA256: sha256B64,
          });
          await client.send(command, { abortSignal: combineAbortSignal() });
          return;
        } catch (err: unknown) {
          const statusCode = (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
          if (attempts >= 3 || (statusCode && statusCode < 500)) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, Math.pow(2, attempts) * 100));
        }
      }
    } finally {
      if (ephemeral) {
        try {
          client.destroy();
        } catch {}
      }
    }
  }

  async get(bucket: BucketRef, key: string, signal?: AbortSignal): Promise<Buffer> {
    const { client, ephemeral } = this.getClient(bucket);
    let attempts = 0;

    try {
      while (attempts < 3) {
        let bodyStream: { destroy?: () => void; transformToByteArray: () => Promise<Uint8Array> } | undefined;
        try {
          attempts++;
          const combinedSignal = combineAbortSignal(signal);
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
          const statusCode = (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
          if (signal?.aborted || attempts >= 3 || (statusCode && statusCode < 500)) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, Math.pow(2, attempts) * 100));
        }
      }
      throw new Error("Failed to get object from R2 after retries");
    } finally {
      if (ephemeral) {
        try {
          client.destroy();
        } catch {}
      }
    }
  }

  async head(bucket: BucketRef, key: string): Promise<{ size: number } | null> {
    const { client, ephemeral } = this.getClient(bucket);
    try {
      const command = new HeadObjectCommand({
        Bucket: bucket.bucketName,
        Key: key,
      });
      const res = await client.send(command, { abortSignal: combineAbortSignal(undefined, 15_000) });
      return { size: res.ContentLength || 0 };
    } catch {
      return null;
    } finally {
      if (ephemeral) {
        try {
          client.destroy();
        } catch {}
      }
    }
  }

  async delete(bucket: BucketRef, key: string): Promise<void> {
    const { client, ephemeral } = this.getClient(bucket);
    let attempts = 0;
    try {
      while (attempts < 3) {
        try {
          attempts++;
          const command = new DeleteObjectCommand({
            Bucket: bucket.bucketName,
            Key: key,
          });
          await client.send(command, { abortSignal: combineAbortSignal(undefined, 20_000) });
          return;
        } catch (err: unknown) {
          const statusCode = (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
          if (attempts >= 3 || (statusCode && statusCode < 500)) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, Math.pow(2, attempts) * 100));
        }
      }
    } finally {
      if (ephemeral) {
        try {
          client.destroy();
        } catch {}
      }
    }
  }

  async list(bucket: BucketRef): Promise<StoredObjectSummary[]> {
    const { client, ephemeral } = this.getClient(bucket);
    const items: StoredObjectSummary[] = [];
    let continuationToken: string | undefined;

    try {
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
    } finally {
      if (ephemeral) {
        try {
          client.destroy();
        } catch {}
      }
    }
  }

  async probe(bucket: BucketRef): Promise<{ ok: boolean; ms: number }> {
    const start = Date.now();
    const probeKey = `_probe_${crypto.randomBytes(8).toString("hex")}`;
    const probeData = Buffer.from("probe");
    try {
      await this.put(bucket, probeKey, probeData);
      const readBack = await this.get(bucket, probeKey);
      return { ok: readBack.length === 5, ms: Date.now() - start };
    } catch {
      return { ok: false, ms: Date.now() - start };
    } finally {
      await this.delete(bucket, probeKey).catch(() => {});
    }
  }
}
