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
  cleanupLeaseUntil?: Date | null;
  cleanupClaimId?: string | null;
  cleanupRetryCount?: number;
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
  thumbnail?: string;
  viewCount?: number;
  downloadCount?: number;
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
  lastReservedAt?: Date;
  lastProbeAt?: Date;
  lastProbeOk?: boolean;
  lastProbeMs?: number;
  consecutiveProbeFailures?: number;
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
  sendingAt?: Date;
  lastError?: string;
  createdAt: Date;
}

export interface OrphanObjectDoc {
  _id: ObjectId;
  bucketId: ObjectId;
  objectKey: string;
  cipherSize: number;
  slot?: number;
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
  var _mongoClientPromise: Promise<MongoClient> | undefined;
  var _voyagerIndexesPromise: Promise<void> | undefined;
}

const isServerlessRuntime = Boolean(
  process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.NETLIFY ||
    process.env.FUNCTION_TARGET
);

const MONGO_CLIENT_OPTIONS = {
  maxPoolSize: isServerlessRuntime ? 10 : 25,
  minPoolSize: 0,
  maxIdleTimeMS: 60_000,
  serverSelectionTimeoutMS: 10_000,
  connectTimeoutMS: 10_000,
  compressors: ["zlib"] as ("zlib" | "none" | "snappy" | "zstd")[],
};

export async function getMongoClient(): Promise<MongoClient> {
  if (client) return client;

  const connectSafely = () => {
    const instance = new MongoClient(env.MONGODB_URI, MONGO_CLIENT_OPTIONS);
    return instance.connect().catch((err) => {
      client = null;
      clientPromise = null;
      global._mongoClientPromise = undefined;
      throw err;
    });
  };

  // Share the client promise globally across both dev HMR and warm prod/serverless workers
  if (!global._mongoClientPromise) {
    global._mongoClientPromise = connectSafely();
  }
  clientPromise = global._mongoClientPromise;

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
  orphanObjects: () => getCollection<OrphanObjectDoc>("orphanObjects"),
  rateLimits: () => getCollection<RateLimitDoc>("rateLimits"),
  jobLocks: () => getCollection<JobLockDoc>("jobLocks"),
};

async function safeIndexStep(label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`ensureIndexes step failed (${label}):`, err);
  }
}

const SCHEMA_INDEX_MARKER_ID = "schema_indexes_v2";

export async function ensureIndexes(): Promise<void> {
  const db = await getDb();
  const retentionSeconds = (env.AUDIT_RETENTION_DAYS || 365) * 86400;

  await Promise.all([
    // users
    safeIndexStep("users.email", () => db.collection("users").createIndex({ email: 1 }, { unique: true })),
    safeIndexStep("users.status_createdAt", () => db.collection("users").createIndex({ status: 1, createdAt: 1 })),

    // sessions
    safeIndexStep("sessions.expiresAt", () =>
      db.collection("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    ),
    safeIndexStep("sessions.userId", () => db.collection("sessions").createIndex({ userId: 1 })),

    // nodes
    safeIndexStep("nodes.list", () =>
      db.collection("nodes").createIndex({ ownerId: 1, parentId: 1, status: 1, nameLower: 1 })
    ),
    safeIndexStep("nodes.unique_name", () =>
      db.collection("nodes").createIndex(
        { ownerId: 1, parentId: 1, nameLower: 1 },
        {
          unique: true,
          partialFilterExpression: { status: { $in: ["uploading", "ready"] } },
        }
      )
    ),
    safeIndexStep("nodes.ancestors", () => db.collection("nodes").createIndex({ ancestors: 1 })),
    safeIndexStep("nodes.owner_trash", () =>
      db.collection("nodes").createIndex({ ownerId: 1, status: 1, trashedAt: 1 })
    ),
    safeIndexStep("nodes.global_trash", () =>
      db.collection("nodes").createIndex({ status: 1, trashedAt: 1 })
    ),
    safeIndexStep("nodes.trashRoot", () =>
      db.collection("nodes").createIndex({ trashRootId: 1, ownerId: 1 })
    ),
    safeIndexStep("nodes.recent", () =>
      db.collection("nodes").createIndex({ ownerId: 1, lastAccessedAt: 1 })
    ),
    safeIndexStep("nodes.status_updatedAt", () =>
      db.collection("nodes").createIndex({ status: 1, updatedAt: 1 })
    ),

    // chunks
    safeIndexStep("chunks.unique_coord", () =>
      db.collection("chunks").createIndex({ fileId: 1, kind: 1, index: 1 }, { unique: true })
    ),
    safeIndexStep("chunks.bucketId", () => db.collection("chunks").createIndex({ "copies.bucketId": 1 })),
    safeIndexStep("chunks.state", () => db.collection("chunks").createIndex({ "copies.state": 1 })),

    // buckets (drop legacy index before creating per-owner unique index)
    safeIndexStep("buckets.status", () => db.collection("buckets").createIndex({ status: 1 })),
    safeIndexStep("buckets.owner_status", () =>
      db.collection("buckets").createIndex({ ownerId: 1, status: 1 })
    ),
    (async () => {
      await db.collection("buckets").dropIndex("cloudAccountId_1_bucketName_1").catch(() => {});
      await safeIndexStep("buckets.owner_account_name", () =>
        db.collection("buckets").createIndex({ ownerId: 1, cloudAccountId: 1, bucketName: 1 }, { unique: true })
      );
    })(),

    // uploads (drop legacy TTL index before creating regular expiresAt index)
    (async () => {
      await safeIndexStep("uploads.drop_legacy_ttl", async () => {
        const uploadIndexes = await db.collection("uploads").indexes().catch(() => []);
        const legacyUploadTtl = uploadIndexes.find(
          (idx) =>
            idx.name === "expiresAt_1" && "expireAfterSeconds" in idx && idx.expireAfterSeconds !== undefined
        );
        if (legacyUploadTtl) {
          await db.collection("uploads").dropIndex("expiresAt_1").catch(() => {});
        }
      });
      await Promise.all([
        safeIndexStep("uploads.expiresAt", () => db.collection("uploads").createIndex({ expiresAt: 1 })),
        safeIndexStep("uploads.nodeId", () => db.collection("uploads").createIndex({ nodeId: 1 })),
      ]);
    })(),

    // shares
    safeIndexStep("shares.tokenHash", () =>
      db.collection("shares").createIndex({ tokenHash: 1 }, { unique: true })
    ),
    safeIndexStep("shares.nodeId", () => db.collection("shares").createIndex({ nodeId: 1 })),
    safeIndexStep("shares.email", () => db.collection("shares").createIndex({ email: 1 })),
    safeIndexStep("shares.accessedUserIds", () =>
      db.collection("shares").createIndex({ accessedUserIds: 1 })
    ),
    safeIndexStep("shares.revoked_expires", () =>
      db.collection("shares").createIndex({ revokedAt: 1, expiresAt: 1 })
    ),

    // shareSessions
    safeIndexStep("shareSessions.expiresAt", () =>
      db.collection("shareSessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    ),
    safeIndexStep("shareSessions.shareId", () =>
      db.collection("shareSessions").createIndex({ shareId: 1 })
    ),

    // deletedShares
    safeIndexStep("deletedShares.tokenHash", () =>
      db.collection("deletedShares").createIndex({ tokenHash: 1 })
    ),
    safeIndexStep("deletedShares.expiresAt", () =>
      db.collection("deletedShares").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    ),

    // otps
    safeIndexStep("otps.expiresAt", () =>
      db.collection("otps").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    ),
    safeIndexStep("otps.email_purpose", () =>
      db.collection("otps").createIndex({ email: 1, purpose: 1 })
    ),

    // stars
    safeIndexStep("stars.user_node", () =>
      db.collection("stars").createIndex({ userId: 1, nodeId: 1 }, { unique: true })
    ),

    // auditLogs
    safeIndexStep("auditLogs.ts_ttl", () =>
      db.collection("auditLogs").createIndex({ ts: 1 }, { expireAfterSeconds: retentionSeconds })
    ),
    safeIndexStep("auditLogs.actor", () => db.collection("auditLogs").createIndex({ "actor.id": 1 })),
    safeIndexStep("auditLogs.nodeId", () => db.collection("auditLogs").createIndex({ nodeId: 1 })),

    // emailOutbox
    safeIndexStep("emailOutbox.status_nextAttempt", () =>
      db.collection("emailOutbox").createIndex({ status: 1, nextAttemptAt: 1 })
    ),
    safeIndexStep("emailOutbox.ttl", () =>
      db.collection("emailOutbox").createIndex(
        { createdAt: 1 },
        {
          expireAfterSeconds: 14 * 86400,
          partialFilterExpression: { status: { $in: ["sent", "failed"] } },
        }
      )
    ),

    // orphanObjects
    safeIndexStep("orphanObjects.createdAt", () =>
      db.collection("orphanObjects").createIndex({ createdAt: 1 })
    ),

    // rateLimits
    safeIndexStep("rateLimits.key", () =>
      db.collection("rateLimits").createIndex({ key: 1 }, { unique: true })
    ),
    safeIndexStep("rateLimits.resetAt", () =>
      db.collection("rateLimits").createIndex({ resetAt: 1 }, { expireAfterSeconds: 0 })
    ),
  ]);
}

/**
 * Ensures indexes once per schema version across cold starts (serverless & VPS).
 * Cold containers pay only a single lightweight primary-key lookup instead of 35+ index checks.
 */
export async function ensureIndexesIfNeeded(): Promise<void> {
  if (global._voyagerIndexesPromise) {
    return global._voyagerIndexesPromise;
  }

  global._voyagerIndexesPromise = (async () => {
    try {
      const locksCol = await collections.jobLocks();
      const marker = await locksCol.findOne({ _id: SCHEMA_INDEX_MARKER_ID });
      if (marker) {
        return;
      }
      await ensureIndexes();
      await locksCol
        .updateOne(
          { _id: SCHEMA_INDEX_MARKER_ID },
          {
            $set: {
              owner: "ready",
              leaseUntil: new Date(Date.now() + 3650 * 86400_000),
            },
          },
          { upsert: true }
        )
        .catch(() => {});
    } catch (err) {
      global._voyagerIndexesPromise = undefined;
      throw err;
    }
  })();

  return global._voyagerIndexesPromise;
}

export function requireObjectId(
  id: string | null | undefined,
  onInvalid: () => Error
): ObjectId {
  if (!id || !ObjectId.isValid(id)) {
    throw onInvalid();
  }
  return new ObjectId(id);
}
