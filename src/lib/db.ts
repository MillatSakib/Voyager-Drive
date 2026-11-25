import { MongoClient, Db, Collection, ObjectId } from "mongodb";
import { env } from "./env";

export interface UserDoc {
  _id: ObjectId;
  email: string;
  name: string;
  passwordHash: string;
  role: "owner" | "admin" | "member";
  status: "active" | "invited" | "disabled";
  totp?: {
    secretEnc: { iv: string; ct: string; tag: string };
    enabledAt: Date;
    lastUsedStep: number;
  };
  recoveryCodeHashes?: string[];
  failedLogins: number;
  lockedUntil?: Date | null;
  quotaBytes?: number;
  preferences?: {
    volume?: number;
    isMuted?: boolean;
    textWrap?: boolean;
    theme?: string;
  };
  createdAt: Date;
  updatedAt?: Date;
}

export interface SessionDoc {
  _id: string; // sha256(sessionId)
  userId: ObjectId;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  ipHash: string;
  uaHash: string;
  mfaVerifiedAt?: Date | null;
}

export interface NodeDoc {
  _id: ObjectId;
  ownerId: ObjectId;
  type: "file" | "folder";
  name: string;
  nameLower: string;
  parentId: ObjectId | null;
  ancestors: ObjectId[];
  status: "uploading" | "ready" | "trashed" | "deleting";
  trashedAt?: Date | null;
  trashRootId?: ObjectId | null;
  size: number;
  mime: string;
  category: "folder" | "image" | "video" | "audio" | "document" | "archive" | "code" | "other";
  downloadRestricted?: boolean;
  crypto?: {
    alg: string;
    kekVersion: number;
    wrappedDek: { iv: string; ct: string; tag: string };
    chunkSize: number;
  };
  chunkCount: number;
  digest?: string;
  protection: "standard" | "replicated";
  health: "ok" | "degraded" | "lost";
  createdAt: Date;
  updatedAt: Date;
  lastAccessedAt: Date;
}

export interface ChunkCopy {
  bucketId: ObjectId;
  objectKey: string;
  slot: number;
  role: "primary" | "replica";
  sha256: string;
  state: "pending" | "ok" | "corrupt" | "missing";
  verifiedAt?: Date;
}

export interface ChunkDoc {
  _id: ObjectId;
  fileId: ObjectId;
  kind: "data" | "thumb";
  index: number;
  plainSize: number;
  cipherSize: number;
  nonce: string; // 12 bytes hex
  copies: ChunkCopy[];
  createdAt: Date;
}

export interface BucketDoc {
  _id: ObjectId;
  ownerId?: ObjectId | null;
  label: string;
  cloudAccountId: string;
  cloudAccountAlias: string;
  bucketName: string;
  endpoint: string;
  credsEnc: { iv: string; ct: string; tag: string };
  capacityBytes: number;
  usedBytes: number;
  reservedBytes: number;
  nextSlot: number;
  freeSlots: number[];
  status: "active" | "readonly" | "offline";
  lastProbeAt?: Date;
  lastProbeOk?: boolean;
  lastProbeMs?: number;
  createdAt: Date;
}

export interface UploadDoc {
  _id: ObjectId;
  nodeId: ObjectId;
  userId: ObjectId;
  totalChunks: number;
  receivedIndexes: number[];
  expiresAt: Date;
  createdAt: Date;
}

export interface ShareDoc {
  _id: ObjectId;
  nodeId: ObjectId;
  ownerId: ObjectId;
  kind: "public" | "email";
  tokenHash: string;
  token?: string;
  email?: string;
  role: "viewer" | "editor";
  allowDownload: boolean;
  passwordHash?: string;
  requireOtp: boolean;
  expiresAt?: Date | null;
  maxViews?: number | null;
  maxDownloads?: number | null;
  viewCount: number;
  downloadCount: number;
  accessedUserIds?: ObjectId[];
  revokedAt?: Date | null;
  createdAt: Date;
  lastAccessAt?: Date | null;
}

export interface ShareSessionDoc {
  _id: string; // sha256(shareSessionId)
  shareId: ObjectId;
  email?: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface DeletedShareDoc {
  _id: ObjectId;
  tokenHash: string;
  itemType: "file" | "folder";
  deletedAt: Date;
  expiresAt: Date;
}

export interface OtpDoc {
  _id: ObjectId;
  purpose: "share_access" | "password_reset" | "invite" | "login_mfa" | "signup_verify";
  userId?: ObjectId;
  shareId?: ObjectId;
  email: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  createdAt?: Date;
}

export interface StarDoc {
  _id: ObjectId;
  userId: ObjectId;
  nodeId: ObjectId;
  createdAt: Date;
}

export interface AuditLogDoc {
  _id: ObjectId;
  ts: Date;
  actor: {
    type: "user" | "share" | "system";
    id?: string;
    email?: string;
  };
  action: string;
  nodeId?: ObjectId;
  shareId?: ObjectId;
  ip?: string;
  uaHash?: string;
  outcome: "ok" | "denied" | "error";
  meta?: Record<string, unknown>;
}

export interface EmailOutboxDoc {
  _id: ObjectId;
  to: string;
  template: string;
  payload: Record<string, unknown>;
  status: "queued" | "sending" | "sent" | "failed";
  attempts: number;
  nextAttemptAt: Date;
  lastError?: string;
  createdAt: Date;
}

export interface RateLimitDoc {
  _id: ObjectId;
  key: string;
  count: number;
  resetAt: Date;
}

export interface JobLockDoc {
  _id: string;
  owner: string;
  leaseUntil: Date;
}

let client: MongoClient | null = null;
let clientPromise: Promise<MongoClient> | null = null;

declare global {
  // eslint-disable-next-line no-var
  var _mongoClientPromise: Promise<MongoClient> | undefined;
}

export async function getMongoClient(): Promise<MongoClient> {
  if (client) return client;

  if (process.env.NODE_ENV === "development") {
    if (!global._mongoClientPromise) {
      client = new MongoClient(env.MONGODB_URI);
      global._mongoClientPromise = client.connect();
    }
    clientPromise = global._mongoClientPromise;
  } else {
    if (!clientPromise) {
      client = new MongoClient(env.MONGODB_URI);
      clientPromise = client.connect();
    }
  }

  client = await clientPromise;
  return client;
}

export async function getDb(): Promise<Db> {
  const cli = await getMongoClient();
  return cli.db(env.MONGODB_DB);
}

export async function getCollection<T extends { _id: any }>(name: string): Promise<Collection<T>> {
  const db = await getDb();
  return db.collection<T>(name);
}

export const collections = {
  users: () => getCollection<UserDoc>("users"),
  sessions: () => getCollection<SessionDoc>("sessions"),
  nodes: () => getCollection<NodeDoc>("nodes"),
  chunks: () => getCollection<ChunkDoc>("chunks"),
  buckets: () => getCollection<BucketDoc>("buckets"),
  uploads: () => getCollection<UploadDoc>("uploads"),
  shares: () => getCollection<ShareDoc>("shares"),
  shareSessions: () => getCollection<ShareSessionDoc>("shareSessions"),
  deletedShares: () => getCollection<DeletedShareDoc>("deletedShares"),
  otps: () => getCollection<OtpDoc>("otps"),
  stars: () => getCollection<StarDoc>("stars"),
  auditLogs: () => getCollection<AuditLogDoc>("auditLogs"),
  emailOutbox: () => getCollection<EmailOutboxDoc>("emailOutbox"),
  rateLimits: () => getCollection<RateLimitDoc>("rateLimits"),
  jobLocks: () => getCollection<JobLockDoc>("jobLocks"),
};

export async function ensureIndexes(): Promise<void> {
  try {
    const db = await getDb();

    // users
    await db.collection("users").createIndex({ email: 1 }, { unique: true });

    // sessions
    await db.collection("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await db.collection("sessions").createIndex({ userId: 1 });

    // nodes
    await db.collection("nodes").createIndex({ ownerId: 1, parentId: 1, status: 1, nameLower: 1 });
    await db.collection("nodes").createIndex(
      { ownerId: 1, parentId: 1, nameLower: 1 },
      {
        unique: true,
        partialFilterExpression: { status: { $in: ["uploading", "ready"] } },
      }
    );
    await db.collection("nodes").createIndex({ ancestors: 1 });
    await db.collection("nodes").createIndex({ ownerId: 1, status: 1, trashedAt: 1 });
    await db.collection("nodes").createIndex({ ownerId: 1, lastAccessedAt: 1 });

    // chunks
    await db.collection("chunks").createIndex({ fileId: 1, kind: 1, index: 1 }, { unique: true });
    await db.collection("chunks").createIndex({ "copies.bucketId": 1 });
    await db.collection("chunks").createIndex({ "copies.state": 1 });

    // buckets
    await db.collection("buckets").createIndex({ status: 1 });
    await db.collection("buckets").createIndex({ ownerId: 1, status: 1 });
    // Migrate legacy global { cloudAccountId, bucketName } index to per-owner uniqueness
    await db.collection("buckets").dropIndex("cloudAccountId_1_bucketName_1").catch(() => {});
    await db.collection("buckets").createIndex(
      { ownerId: 1, cloudAccountId: 1, bucketName: 1 },
      { unique: true }
    );

    // uploads
    await db.collection("uploads").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

    // shares
    await db.collection("shares").createIndex({ tokenHash: 1 }, { unique: true });
    await db.collection("shares").createIndex({ nodeId: 1 });
    await db.collection("shares").createIndex({ email: 1 });

    // shareSessions
    await db.collection("shareSessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

    // deletedShares tombstones (so shared links display a clean deleted-item page after purge)
    await db.collection("deletedShares").createIndex({ tokenHash: 1 });
    await db.collection("deletedShares").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

    // otps
    await db.collection("otps").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await db.collection("otps").createIndex({ email: 1, purpose: 1 });

    // stars
    await db.collection("stars").createIndex({ userId: 1, nodeId: 1 }, { unique: true });

    // auditLogs
    const retentionSeconds = (env.AUDIT_RETENTION_DAYS || 365) * 86400;
    await db.collection("auditLogs").createIndex({ ts: 1 }, { expireAfterSeconds: retentionSeconds });
    await db.collection("auditLogs").createIndex({ "actor.id": 1 });
    await db.collection("auditLogs").createIndex({ nodeId: 1 });

    // emailOutbox
    await db.collection("emailOutbox").createIndex({ status: 1, nextAttemptAt: 1 });

    // rateLimits
    await db.collection("rateLimits").createIndex({ key: 1 }, { unique: true });
    await db.collection("rateLimits").createIndex({ resetAt: 1 }, { expireAfterSeconds: 0 });

    // jobLocks (primary key _id: jobName)
  } catch (err) {
    console.error("ensureIndexes error:", err);
  }
}
