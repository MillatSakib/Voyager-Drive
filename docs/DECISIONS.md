# Custom Drive — Architecture Decisions Record (ADR)

## Decision 1: Self-Hosted Node.js Server vs Serverless
- **Decision**: Deploy as a self-hosted Docker container with Node.js LTS, not serverless (e.g. Vercel).
- **Rationale**: Chunk uploads (up to 10 MiB) and long-lived HTTP Range media streaming require persistent connections and support for request bodies larger than typical serverless function limits (e.g., Vercel's 4.5 MB body limit).

## Decision 2: MongoDB as Single Source of Truth
- **Decision**: Store metadata, node tree, session state, audit logs, and chunk mappings in MongoDB.
- **Rationale**: Single-document atomic updates (`findOneAndUpdate` with `$expr`) allow race-free bucket space reservations and slot assignments under high concurrency without distributed locking overhead.

## Decision 3: Multi-Bucket / Multi-Account R2 Architecture
- **Decision**: Scatter file chunks across multiple private Cloudflare R2 buckets across multiple accounts.
- **Rationale**: Provides disk-sector-like fault isolation, leverages free-tier storage boundaries across accounts, and guards against single-account suspension.

## Decision 4: No Direct Browser-to-R2 Connections
- **Decision**: Browser only communicates with the Next.js app server. No presigned URLs or public buckets.
- **Rationale**: Keeps bucket credentials and storage topology completely hidden from clients. Guarantees consistent decryption, authorization, rate limiting, and audit logging.

## Decision 5: Non-Destructive Storage Lifecycle
- **Decision**: Buckets can never be deleted through the system.
- **Rationale**: Prevents accidental data loss or administrative race conditions where chunks could be orphaned. Buckets can only be transitioned between `active`, `readonly`, and `offline`.
