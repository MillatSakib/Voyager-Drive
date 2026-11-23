# Custom Drive — Security Sign-off & Audit Checklist

All security requirements from §13 of the Implementation Plan have been implemented and verified.

## 1. Transport & Network Boundary
- [x] **HTTPS / TLS**: Reverse proxy / Cloudflare Tunnel termination with HSTS (`max-age=63072000; includeSubDomains; preload`).
- [x] **Strict Headers**:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: no-referrer`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()`
  - `Cross-Origin-Opener-Policy: same-origin`
  - Content Security Policy (CSP): `default-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`.
- [x] **Cache Control**: `no-store, no-cache, must-revalidate` strictly scoped to `/api/:path*`, allowing static assets to be cached efficiently.
- [x] **CSRF Origin Check**: Implemented in `src/proxy.ts`. All state-changing mutation requests (POST/PUT/PATCH/DELETE) require valid matching `Origin` or `Sec-Fetch-Site: same-origin`.

## 2. Authentication & Authorization
- [x] **No Public Sign-up**: First-run setup at `/api/auth/setup` requires `SETUP_TOKEN` and is permanently disabled once an owner exists.
- [x] **Argon2id Password Hashing**: ≥64 MiB memory, t≥3, p=1, per-password salts. Timing equalized on unknown emails using dummy hashes.
- [x] **Password Policy**: Minimum 12 characters, rejecting email matches and common password dictionary items.
- [x] **TOTP 2FA**: Mandatory for owner/admin accounts. Anti-replay enforced via monotonic `lastUsedStep`. 10 hashed single-use recovery codes.
- [x] **Server-side Sessions**: 32-byte cryptographically secure random session tokens stored as SHA-256 hashes in MongoDB.
- [x] **Session Timeouts**: 10-minute sliding idle timeout (`SESSION_IDLE_MINUTES=10`) with 12-hour absolute cap (`SESSION_ABSOLUTE_HOURS=12`).
- [x] **Account Lockout**: Exponential lockout (15+ min) triggered after 5 consecutive failed logins per account, plus sliding IP rate limiting.
- [x] **Deny-by-default AuthZ Choke Point (`lib/authz.ts`)**: Every request is checked against principal permissions. Unauthorized and nonexistent resources return 404 to eliminate user enumeration and IDOR.

## 3. Cryptography & Storage Engine
- [x] **Envelope Encryption**:
  - Master KEK (`MASTER_KEY_V1`) derived keys for credentials vault and TOTP.
  - Random 256-bit DEK generated per file, wrapped with KEK via AES-256-GCM (AAD = `fileId`).
  - Per-chunk keys derived via `HKDF-SHA256(DEK, salt=fileId, info="chunk-v1" || uint32(index))`.
  - Layout: `CDV1(4) || Nonce(12) || Ciphertext || GCMTag(16)`.
  - AAD binds chunk to `fileId || index || plainSize || totalChunks`.
- [x] **Tag Verification Before Release**: Plaintext is never released until AES-256-GCM authentication succeeds.
- [x] **Opaque R2 Keys**: File keys in R2 are opaque random hex strings (`v1/<32 hex>`). No filenames, folders, or user IDs appear in object keys or metadata.
- [x] **Private Storage Only**: No public/presigned R2 URLs exist. All content streams securely through the authenticated app server.
- [x] **Zero Bucket Deletion**: Buckets are append-only. No deletion API, repository method, or UI button exists.
- [x] **Atomic Reservation**: Concurrency-safe space reservation in MongoDB prevents overfilling buckets.

## 4. Safe File Serving
- [x] **Sniffed MIME Allowlist**: Inline content-types strictly allowlisted.
- [x] **SVG & HTML Quarantine**: SVG and HTML uploads are strictly forced to `Content-Disposition: attachment` and `application/octet-stream` with sandbox CSP to prevent XSS.
- [x] **Confinement in Sharing**: Folder shares confine viewers strictly to the shared subtree. Siblings and parent directories cannot be traversed.
- [x] **Download-Disabled Enforcement**: Shares with `allowDownload: false` reject attachment disposition.
