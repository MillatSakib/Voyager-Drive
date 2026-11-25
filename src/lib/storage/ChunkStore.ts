export interface BucketRef {
  _id: string;
  cloudAccountId: string;
  cloudAccountAlias?: string;
  bucketName: string;
  endpoint: string;
  credsEnc: { iv: string; ct: string; tag: string };
}

export interface StoredObjectSummary {
  key: string;
  size: number;
  lastModified: Date;
}

export interface ChunkStore {
  put(bucket: BucketRef, key: string, body: Buffer, sha256B64?: string): Promise<void>;
  get(bucket: BucketRef, key: string, signal?: AbortSignal): Promise<Buffer>;
  head(bucket: BucketRef, key: string): Promise<{ size: number } | null>;
  delete(bucket: BucketRef, key: string): Promise<void>; // objects only — never buckets!
  probe(bucket: BucketRef): Promise<{ ok: boolean; ms: number }>;
  list?(bucket: BucketRef): Promise<StoredObjectSummary[]>;
  dispose?(bucketId: string): void;
}
