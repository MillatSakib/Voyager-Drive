import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { ChunkStore, BucketRef } from "./ChunkStore";
import { decryptVault } from "../crypto/vault";

interface CachedClient {
  client: S3Client;
  expiresAt: number;
}

export class R2ChunkStore implements ChunkStore {
  // In-memory cache of decrypted S3Clients, short TTL
  private clientCache = new Map<string, CachedClient>();

  private getClient(bucket: BucketRef): S3Client {
    const now = Date.now();
    const cached = this.clientCache.get(bucket._id);
    if (cached && cached.expiresAt > now) {
      return cached.client;
    }

    // Decrypt credentials at use-time
    const plainJson = decryptVault(bucket.credsEnc, "bucket-creds", bucket._id).toString("utf8");
    const creds = JSON.parse(plainJson);

    const client = new S3Client({
      region: "auto",
      endpoint: bucket.endpoint || `https://${bucket.cloudAccountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: creds.accessKeyId,
        secretAccessKey: creds.secretAccessKey,
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });

    // Cache client for 10 minutes
    this.clientCache.set(bucket._id, {
      client,
      expiresAt: now + 10 * 60 * 1000,
    });

    return client;
  }

  async put(bucket: BucketRef, key: string, body: Buffer, sha256B64?: string): Promise<void> {
    const client = this.getClient(bucket);
    let attempts = 0;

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
        await client.send(command);
        return;
      } catch (err: any) {
        if (attempts >= 3 || (err.$metadata?.httpStatusCode && err.$metadata.httpStatusCode < 500)) {
          throw err;
        }
        // Exponential backoff
        await new Promise((r) => setTimeout(r, Math.pow(2, attempts) * 100));
      }
    }
  }

  async get(bucket: BucketRef, key: string, signal?: AbortSignal): Promise<Buffer> {
    const client = this.getClient(bucket);
    let attempts = 0;

    while (attempts < 3) {
      try {
        attempts++;
        const command = new GetObjectCommand({
          Bucket: bucket.bucketName,
          Key: key,
        });
        const res = await client.send(command, { abortSignal: signal });
        const bytes = await res.Body?.transformToByteArray();
        if (!bytes) throw new Error("Empty body returned from R2");
        return Buffer.from(bytes);
      } catch (err: any) {
        if (signal?.aborted || attempts >= 3 || (err.$metadata?.httpStatusCode && err.$metadata.httpStatusCode < 500)) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, Math.pow(2, attempts) * 100));
      }
    }
    throw new Error("Failed to get object from R2 after retries");
  }

  async head(bucket: BucketRef, key: string): Promise<{ size: number } | null> {
    const client = this.getClient(bucket);
    try {
      const command = new HeadObjectCommand({
        Bucket: bucket.bucketName,
        Key: key,
      });
      const res = await client.send(command);
      return { size: res.ContentLength || 0 };
    } catch {
      return null;
    }
  }

  async delete(bucket: BucketRef, key: string): Promise<void> {
    const client = this.getClient(bucket);
    const command = new DeleteObjectCommand({
      Bucket: bucket.bucketName,
      Key: key,
    });
    await client.send(command);
  }

  async probe(bucket: BucketRef): Promise<{ ok: boolean; ms: number }> {
    const start = Date.now();
    const probeKey = `_probe_${Date.now()}`;
    const probeData = Buffer.from("probe");
    try {
      await this.put(bucket, probeKey, probeData);
      const readBack = await this.get(bucket, probeKey);
      await this.delete(bucket, probeKey);
      return { ok: readBack.length === 5, ms: Date.now() - start };
    } catch (err) {
      return { ok: false, ms: Date.now() - start };
    }
  }
}
