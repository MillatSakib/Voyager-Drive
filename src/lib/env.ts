import { z } from "zod";

const envSchema = z
  .object({
    APP_URL: z.string().url().default("http://localhost:3000"),
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    MONGODB_URI: z.string().min(1).default("mongodb://127.0.0.1:27017"),
    MONGODB_DB: z.string().min(1).default("customdrive"),

    // Crypto
    MASTER_KEY_V1: z
      .string()
      .min(32, "MASTER_KEY_V1 must be at least 32 characters (base64 32-byte key recommended)")
      .default("dGVzdC1tYXN0ZXIta2V5LXZhbHVlLWZvci1kZXYtMzJieXRlcw=="),
    ACTIVE_KEK_VERSION: z.coerce.number().int().positive().default(1),
    SETUP_TOKEN: z.string().min(8).default("dev-setup-token-12345"),
    SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(10),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().int().positive().default(12),
    TRUSTED_PROXY_HOPS: z.coerce.number().int().nonnegative().default(1),

    // Storage
    STORAGE_DRIVER: z.enum(["r2", "fs", "memory"]).default("r2"),
    CHUNK_SIZE_BYTES: z.coerce.number().int().positive().default(10485760), // 10 MiB
    DEFAULT_BUCKET_CAPACITY_BYTES: z.coerce.number().int().positive().default(10737418240), // 10 GiB
    ALLOCATION_STRATEGY: z.enum(["scatter", "fill-first"]).default("scatter"),
    DEFAULT_REPLICATION: z.coerce.number().int().min(1).max(2).default(1),
    MAX_FILE_BYTES: z.coerce.number().int().positive().default(21474836480), // 20 GiB
    MAX_CONCURRENT_CHUNK_WRITES: z.coerce.number().int().positive().default(8),
    STREAM_CACHE_MB: z.coerce.number().int().positive().default(128),
    TRASH_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
    AUDIT_RETENTION_DAYS: z.coerce.number().int().positive().default(365),

    // SMTP
    SMTP_HOST: z.string().optional().default(""),
    SMTP_PORT: z.coerce.number().int().default(587),
    SMTP_SECURE: z
      .preprocess((val) => val === "true" || val === true, z.boolean())
      .default(false),
    SMTP_REQUIRE_TLS: z
      .preprocess((val) => val === "true" || val === true, z.boolean())
      .default(true),
    SMTP_USER: z.string().optional().default(""),
    SMTP_PASS: z.string().optional().default(""),
    SMTP_FROM: z.string().default("Drive <no-reply@example.com>"),
  })
  .refine(
    (data) => {
      if (
        data.NODE_ENV === "production" &&
        process.env.NEXT_PHASE !== "phase-production-build" &&
        data.STORAGE_DRIVER !== "r2"
      ) {
        return false;
      }
      return true;
    },
    {
      message: "STORAGE_DRIVER must be 'r2' in production",
      path: ["STORAGE_DRIVER"],
    }
  )
  .refine(
    (data) => {
      if (
        data.NODE_ENV === "production" &&
        process.env.NEXT_PHASE !== "phase-production-build"
      ) {
        if (data.MASTER_KEY_V1 === "dGVzdC1tYXN0ZXIta2V5LXZhbHVlLWZvci1kZXYtMzJieXRlcw==") {
          return false;
        }
      }
      return true;
    },
    {
      message: "MASTER_KEY_V1 must not use the development default in production",
      path: ["MASTER_KEY_V1"],
    }
  )
  .refine(
    (data) => {
      if (
        data.NODE_ENV === "production" &&
        process.env.NEXT_PHASE !== "phase-production-build"
      ) {
        if (data.SETUP_TOKEN === "dev-setup-token-12345") {
          return false;
        }
      }
      return true;
    },
    {
      message: "SETUP_TOKEN must not use the development default in production",
      path: ["SETUP_TOKEN"],
    }
  );

export type Env = z.infer<typeof envSchema>;

let parsedEnv: Env;
try {
  parsedEnv = envSchema.parse(process.env);
} catch (error) {
  if (error instanceof z.ZodError) {
    const formattedErrors = error.issues
      .map((issue) => `[ENV ERROR] ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    console.error("FATAL: Environment validation failed:\n" + formattedErrors);
  } else {
    console.error("FATAL: Environment validation failed:", error);
  }
  if (process.env.NODE_ENV === "production") {
    process.exit(1);
  }
  // In dev / test, parse with defaults or throw
  parsedEnv = envSchema.parse({});
}

export const env = parsedEnv;
