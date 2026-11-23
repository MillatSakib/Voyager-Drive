# Custom Drive — Implementation Plan (for an AI coding agent)

**Goal.** Turn the existing single-bucket "Drive" app (Next.js App Router + Tailwind v4 + lucide-react, in `custom-drive/`) into a secure, multi-user, Google-Drive-style platform where:

- every file is split into fixed-size **chunks**, each chunk is **encrypted**, and the chunks are **scattered across many Cloudflare R2 buckets (many Cloudflare accounts)** like sectors on a hard disk;
- **MongoDB** stores the file tree, the chunk map (which chunk of which file lives in which bucket, in order), users, shares, audit logs;
- files can be **private**, shared with **specific emails** (invite sent through SMTP), or shared via a **public link**; unauthorised access is impossible by design;
- video, audio, images, PDFs and text can be **viewed/streamed in the browser** like Google Drive;
- one unique feature: the **Sector Map** (a disk-defrag-style live map of every chunk across every bucket, with integrity scan and self-healing).

---

## 0. Operating rules for the agent

1. **Read the Next.js docs bundled in this repo first.** `AGENTS.md` warns that this Next.js version has breaking changes. Before using any Next API (route handlers, streaming responses, cookies/headers, proxy/middleware, `instrumentation.ts`, CSP/nonce) read the relevant guide in `node_modules/next/dist/docs/`. Do not rely on memory.
2. Build **phase by phase** (§14). Do not start a phase until the previous phase's *Definition of Done* passes. Commit at the end of every phase.
3. Items marked **[MUST]** are non-negotiable security requirements. When convenience and security conflict, security wins. If unsure, choose the more restrictive behaviour and leave a `// SECURITY:` comment explaining why.
4. Do not ask the user questions. Use the **Decisions** table (§2) and the defaults in §15. If something is genuinely unspecified, pick the simplest secure option and note it in `docs/DECISIONS.md`.
5. **Never** commit secrets, never print secrets/tokens/keys/passwords/share tokens in logs or error messages, never return stack traces to clients.
6. Keep the existing look and feel: OLED-black dark mode, laser/animated background, responsive drawers, grid/list views, the session countdown badge. Extend the UI, don't restyle it.
7. Validate **every** external input with `zod` (request bodies, query strings, params, env vars). Fail fast on invalid env at boot.
8. TypeScript strict mode, no `any` in new code, ESLint clean, unit + integration tests for everything in §16.

---

## 1. Feature overview

**Core Drive features:** register-less invite-only accounts, My Drive with nested folders, drag-and-drop & folder upload, resumable chunked upload with progress/pause/retry, rename, move (drag & drop), copy, star, trash/restore/auto-purge, search, sort, grid/list view, multi-select + bulk actions, recent, "Shared with me", "Shared by me", details panel (info, sharing, activity, chunk locations), folder download as ZIP, storage usage panel, keyboard shortcuts, PWA, mobile responsive.

**Viewing:** inline image viewer (zoom/pan/next/prev), video player with seeking (HTTP Range), audio player, PDF viewer, text/code/markdown/CSV preview. Everything is streamed through the app server (never through public/presigned R2 URLs).

**Sharing:** private (default) / specific people by email / anyone-with-link. Roles viewer or editor, expiry, password, view/download limits, download-disabled, instant revoke, audit trail.

**Security:** envelope encryption (AES-256-GCM per chunk), Argon2id passwords, mandatory TOTP 2FA for owner/admin, server-side sessions, CSRF protection, rate limiting, strict headers/CSP, hardened file serving, audit log, key rotation, encrypted bucket credentials.

**Storage engine:** unlimited buckets across unlimited Cloudflare accounts, each with a configurable capacity (default 10 GiB); add buckets at any time from an admin screen; **buckets can never be deleted**; chunk allocation scatters a file across buckets/accounts.

**Unique feature:** Sector Map + Scan & Self-Heal (+ optional per-file replication across accounts).

> Honest limits to document in the README: no system is "100% secure" — this design is defence-in-depth. "Disable download" for viewers is a deterrent only (anyone who can view can screen-record). The server can decrypt files (it must, to stream them), so anyone who compromises **both** the app server/env **and** the database sees plaintext; Cloudflare, or anyone holding only bucket credentials, sees only encrypted fragments.

---

## 2. Decisions already made (do not revisit)

| Topic | Decision |
|---|---|
| Hosting | **Self-hosted Node.js server (Docker)** behind a TLS reverse proxy / Cloudflare Tunnel. **Not** Vercel/serverless: chunk uploads and streaming need long-lived requests and >4.5 MB bodies. |
| Database | MongoDB 6+ (Atlas or self-hosted) with the official `mongodb` driver + `zod`. Prefer single-document atomic updates over transactions. |
| Object store | Cloudflare R2 via S3 API (`@aws-sdk/client-s3`). All buckets **private**: no public access, no r2.dev URL, no custom domain, no CORS rules needed (the browser never talks to R2). |
| Upload path | Browser → app server (one chunk per request) → encrypt → R2. Bucket credentials never reach the browser. |
| Read path | R2 → app server (authorise, verify, decrypt) → browser. **No presigned or public URLs for file content, ever.** |
| Chunk size | Fixed **10 MiB** (`CHUNK_SIZE_BYTES=10485760`), configurable; last chunk is smaller. Chunk *i* covers plaintext bytes `[i*S, min((i+1)*S, size))`. |
| Bucket capacity | Default **10 GiB** (`DEFAULT_BUCKET_CAPACITY_BYTES`), editable per bucket in the admin UI (cannot go below current usage). |
| Encryption | AES-256-GCM per chunk; random 256-bit DEK per file; DEK wrapped by a master KEK (envelope encryption, versioned for rotation). |
| Passwords / sessions | Argon2id; opaque random session IDs stored hashed in MongoDB; TOTP 2FA. |
| Email | `nodemailer` over SMTP with a Mongo-backed outbox (retries). |
| Bucket deletion | **Not possible** — no API, no UI, no repository method. Buckets can only be set `readonly` or `offline`. |
| Unique feature | Sector Map + Scan & Self-Heal. |
| Dedup | **None** (cross-user dedup leaks information). |

---

## 3. Architecture

```
Browser (Next.js UI)
   │  HTTPS, cookie session, CSRF-checked
   ▼
App server (Next.js route handlers, Node runtime)
   ├─ authn/authz  ── MongoDB (users, sessions, nodes, chunks, buckets, shares, audit…)
   ├─ crypto  (KEK→DEK→per-chunk AES-256-GCM)
   ├─ allocator (picks a bucket per chunk, atomic space reservation)
   ├─ ChunkStore interface ─┬─ R2ChunkStore  → bucket A (CF account 1)
   │                        │                → bucket B (CF account 2) … N
   │                        ├─ MemoryChunkStore (tests)
   │                        └─ FsChunkStore (local dev only)
   ├─ streaming engine (Range → chunk indexes → fetch → verify → decrypt → stream)
   ├─ background jobs (instrumentation.ts): GC, orphan reaper, trash purge, bucket probe, scan/heal, email outbox
   └─ SMTP (nodemailer)
```

Suggested layout (refactor the 46 KB `page.tsx` monolith into routes + hooks + components):

```
src/
  app/
    (auth)/login, setup, invite/[token], reset/[token]
    (app)/layout.tsx            # authenticated shell (Navbar, Sidebar, UploadDrawer)
    (app)/page.tsx              # My Drive           ?folder=<id>
    (app)/recent|starred|shared|trash|search
    (app)/settings/security     # password, TOTP, sessions
    (app)/admin/buckets|users|sector-map|audit
    s/[token]/page.tsx          # share viewer (public + email gate)
    api/...                     # see §12
  components/                   # keep existing, add ShareDialog, DetailsPanel, SectorMap, players
  lib/
    env.ts  db.ts  http.ts (json helpers, error mapping)
    auth/ (password, session, totp, csrf, ratelimit)
    authz.ts
    crypto/ (kek, dek, chunkcrypt, hkdf, credsvault)
    storage/ (ChunkStore.ts, r2.ts, memory.ts, fs.ts, allocator.ts, pipeline.ts, gc.ts, heal.ts)
    nodes/ (repo, paths, names)
    shares/ (repo, tokens, otp)
    mail/ (transport, outbox, templates)
    stream/ (range.ts, engine.ts, cache.ts)
    audit.ts  jobs/ (index.ts + each job)
```

---

## 4. Data model (MongoDB)

All `_id`s are ObjectIds unless noted. Create indexes in a startup migration (`lib/db.ts` → `ensureIndexes()`), idempotently.

**users** `{ email (unique, lowercase), name, passwordHash, role: 'owner'|'admin'|'member', status: 'active'|'invited'|'disabled', totp: { secretEnc, enabledAt, lastUsedStep }, recoveryCodeHashes[], failedLogins, lockedUntil, quotaBytes?, createdAt }`

**sessions** `{ _id: sha256(sessionId) (string), userId, createdAt, lastSeenAt, expiresAt (TTL idx), ipHash, uaHash, mfaVerifiedAt }`

**nodes** (files and folders)
`{ ownerId, type: 'file'|'folder', name, nameLower, parentId|null, ancestors: ObjectId[] (root→parent), status: 'uploading'|'ready'|'trashed'|'deleting', trashedAt?, trashRootId?, size, mime (sniffed+allowlisted), category, crypto: { alg:'AES-256-GCM-CHUNKED-v1', kekVersion, wrappedDek:{iv,ct,tag}, chunkSize }, chunkCount, digest, protection: 'standard'|'replicated', health: 'ok'|'degraded'|'lost', createdAt, updatedAt, lastAccessedAt }`
Indexes: `{ownerId, parentId, status, nameLower}`; unique partial `{ownerId, parentId, nameLower}` where `status ∈ {uploading, ready}`; `{ancestors:1}`; `{ownerId, status, trashedAt}`; `{ownerId, lastAccessedAt}`.

**chunks**
`{ fileId, kind: 'data'|'thumb', index, plainSize, cipherSize, nonce (12 B), copies: [ { bucketId, objectKey, slot, role: 'primary'|'replica', sha256 (of stored object), state: 'pending'|'ok'|'corrupt'|'missing', verifiedAt } ], createdAt }`
Indexes: unique `{fileId, kind, index}`; `{'copies.bucketId':1}`; `{'copies.state':1}`.
`objectKey` is opaque random (`v1/<32 hex>`) — **no filenames, folder names, or user IDs ever appear in R2 keys or object metadata**.

**buckets** (the registry; append-only)
`{ label, cloudAccountId, cloudAccountAlias, bucketName, endpoint, credsEnc:{iv,ct,tag}, capacityBytes (default 10 GiB), usedBytes, reservedBytes, nextSlot, freeSlots: number[], status: 'active'|'readonly'|'offline', lastProbeAt, lastProbeOk, lastProbeMs, createdAt }`
Index: `{status:1}`, unique `{cloudAccountId, bucketName}`.
**[MUST]** No delete operation exists for buckets anywhere (API, repo, UI, scripts). Add a unit test asserting the repository exports no delete method and that no route handler file named `DELETE` exists under `/api/admin/buckets`.

**uploads** (resumable upload sessions) `{ nodeId, userId, totalChunks, receivedIndexes: number[], expiresAt (TTL, 24 h), createdAt }`

**shares** `{ nodeId, ownerId, kind: 'public'|'email', tokenHash (unique), email?, role: 'viewer'|'editor', allowDownload, passwordHash?, requireOtp, expiresAt?, maxViews?, maxDownloads?, viewCount, downloadCount, revokedAt?, createdAt, lastAccessAt }`

**shareSessions** `{ _id: sha256(id), shareId, email?, createdAt, expiresAt (TTL) }` — viewer sessions after OTP/password gate.
**otps** `{ purpose, shareId?, email, codeHash, attempts, expiresAt (TTL) }`
**stars** `{ userId, nodeId }` unique pair.
**auditLogs** `{ ts, actor:{type:'user'|'share'|'system', id?, email?}, action, nodeId?, shareId?, ip, uaHash, outcome:'ok'|'denied'|'error', meta }` — append-only; TTL configurable (`AUDIT_RETENTION_DAYS`, default 365).
**emailOutbox** `{ to, template, payload, status:'queued'|'sent'|'failed', attempts, nextAttemptAt, lastError }`
**rateLimits** `{ key, count, resetAt (TTL) }`
**jobLocks** `{ _id: jobName, owner, leaseUntil }` — so only one instance runs a job.

---

## 5. Storage engine

### 5.1 ChunkStore interface (storage/ChunkStore.ts)
```ts
interface ChunkStore {
  put(bucket: BucketRef, key: string, body: Buffer, sha256B64: string): Promise<void>;
  get(bucket: BucketRef, key: string, signal?: AbortSignal): Promise<Buffer>;
  head(bucket: BucketRef, key: string): Promise<{ size: number } | null>;
  delete(bucket: BucketRef, key: string): Promise<void>;     // objects only — never buckets
  probe(bucket: BucketRef): Promise<{ ok: boolean; ms: number }>; // put+get+delete a tiny probe object
}
```
`R2ChunkStore` implementation notes:
- One cached `S3Client` per bucket: `region:'auto'`, `endpoint:https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, credentials decrypted from `credsEnc` at use time (cache decrypted creds in memory only, short TTL).
- R2 compatibility: set `requestChecksumCalculation: "WHEN_REQUIRED"` and `responseChecksumValidation: "WHEN_REQUIRED"` on the client (newer AWS SDK defaults can break R2); pass an explicit `ChecksumSHA256` on `PutObject` so R2 rejects corrupted uploads. Verify against current R2 S3-compatibility docs.
- Retries: 3 attempts, exponential backoff + jitter, only for 5xx/network errors. Timeouts on every call.
- `put` uses `Content-Type: application/octet-stream`; no tags, no user metadata.
- `FsChunkStore` is allowed only when `NODE_ENV!=='production'` (replaces the old "mock mode"); production boot **must fail** unless `STORAGE_DRIVER=r2`.

### 5.2 Bucket registry & admin UI
- Admin screen `/admin/buckets` lists buckets with label, Cloudflare account alias, capacity, used/reserved, % full, status, last probe latency.
- **Add bucket** form: label, Cloudflare Account ID, R2 Access Key ID, Secret Access Key, bucket name, capacity (default from env, e.g. 10 GiB). Server validates, runs `probe`, then stores credentials **encrypted** (`credsvault`, §6) and creates the bucket as `active`. Secrets are write-only: never returned by any API.
- **Edit**: label, capacity (min = `usedBytes + reservedBytes`), status (`active` ⇄ `readonly` ⇄ `offline`). `readonly` = still served for reads, receives no new chunks.
- Recommend in the UI help text: create each R2 API token scoped to **Object Read & Write on that single bucket** (so a leaked token can't touch other buckets, and can't delete the bucket).
- Note shown in the UI: Cloudflare's free tier is per **account**, not per bucket — one 10 GiB bucket per account is the intended pattern. (Admins should also check Cloudflare's current terms for multi-account use; the replication feature below exists partly to mitigate an account being suspended.)
- Total capacity shown on the dashboard = Σ capacity of active+readonly buckets; "free" = Σ over `active` buckets only.

### 5.3 Allocator (storage/allocator.ts)
`reserve(cipherSize, ctx) → { bucket, slot }`:
1. Candidates = buckets with `status:'active'`.
2. Order by strategy (`ALLOCATION_STRATEGY`):
   - `scatter` (default): prefer a bucket on a **different Cloudflare account than the previous 2 chunks of the same file**, weight by free-space ratio, random tiebreak.
   - `fill-first`: lowest-index bucket with space.
   - Replica copies **must** go to a different `cloudAccountId` than the primary if one exists (else a different bucket, with a warning surfaced in the UI).
3. Atomically reserve using a conditional update (concurrency-safe, no read-modify-write):
```js
buckets.findOneAndUpdate(
  { _id, status: 'active',
    $expr: { $lte: [ { $add: ['$usedBytes', '$reservedBytes', size] }, '$capacityBytes' ] } },
  { $inc: { reservedBytes: size } }, { returnDocument: 'after' })
```
   Try the next candidate on null; throw `InsufficientCapacity` (HTTP 507) when none succeed.
4. Take a stable **slot** (for the Sector Map): `$pop` from `freeSlots` if non-empty, else `$inc nextSlot`.
5. On successful store: `$inc {reservedBytes:-size, usedBytes:+size}`. On failure/abort/expiry: `$inc {reservedBytes:-size}` and push the slot back to `freeSlots`.
6. Upload-init pre-check: reject if `Σ free (active) < fileSize × copies`.

### 5.4 Chunk write pipeline (storage/pipeline.ts)
For `PUT /api/uploads/:id/chunks/:index`:
1. AuthN/AuthZ (owner of the upload), CSRF check, rate limit, validate `index < totalChunks`.
2. Validate `Content-Length` **before reading**: must equal `CHUNK_SIZE_BYTES` for non-final chunks, or the exact remainder for the final one → else 413/400. Read the body (≤10 MiB) into a Buffer.
3. If `index===0`, sniff the real MIME from magic bytes (`file-type`); store sniffed type, ignore the client's.
4. Encrypt (§6) → `cipher`; compute `sha256(cipher)`.
5. `reserve()` a bucket; `store.put()` with checksum; on error release reservation and retry another bucket (max 3).
6. Upsert the `chunks` doc (idempotent: if the index already exists, write the new object first, then swap the record, then delete the old object).
7. Commit space accounting, `$addToSet` index into `uploads.receivedIndexes`, emit an SSE `chunk.stored` event, write nothing sensitive to logs. Respond `{ index, received, total }`.
- Limit in-flight chunk requests: ≤3 per user, ≤`MAX_CONCURRENT_CHUNK_WRITES` globally (semaphore) to bound memory.

**Complete** (`POST /api/uploads/:id/complete`): verify all indexes `0..n-1` stored, Σ plainSize == declared size, then set `node.status='ready'`, compute `digest = SHA256(concat of chunk sha256s in order)`, enqueue thumbnail job and (if `protection:'replicated'`) the replication job. **Abort/expiry**: reaper deletes stored objects and releases reservations.

### 5.5 Deletion & GC
- Delete = move to trash (`status:'trashed'`, 30-day retention). Permanent delete (user action or trash purge job) sets `status:'deleting'`; the GC job deletes each chunk object from R2 (`ChunkStore.delete`), decrements `usedBytes`, frees the slot, then removes `chunks` and `nodes` rows. Idempotent and resumable.
- **Orphan reconciliation** (admin-triggered, rate-limited): list objects per bucket, compare with `chunks`, report objects with no record (do not auto-delete; require explicit confirmation).

### 5.6 Integrity, Scan & Self-Heal (powers the Sector Map)
- **Scan**: for each copy, `get` the object, verify `sha256` and GCM tag (decrypt-verify). Update `copies[].state` and `verifiedAt`. Throttle (default 4 parallel). Show an estimate of R2 operations before running (R2 free tier limits operations per month — check current limits).
- Scheduled **sampling scan** (default 2 % of chunks/day) + full scan on demand.
- **Heal**: if a primary is `corrupt|missing` and a replica is `ok`, copy the replica to a new location (different bucket/account), update the record, emit `chunk.healed`. If no good copy exists, mark file `health:'lost'|'degraded'` and email the owner.
- **Replication** (optional, per file via "Protect" toggle, or global `DEFAULT_REPLICATION=1|2`): every chunk gets a second copy on a different account. Doubles space use for that file; the UI shows the cost before enabling.
- **Bucket probe job** every 10 min: failing probes mark a bucket `offline` automatically (allocator skips it; reads fall back to replicas); recovery sets it back after 3 consecutive OKs.

---

## 6. Cryptography design

**[MUST]** Use only Node's built-in `crypto` (and `argon2`); no hand-rolled primitives.

- **KEK (master key)**: `MASTER_KEY_V1` (32 random bytes, base64) from env/secret manager; `ACTIVE_KEK_VERSION=1`. Support multiple versions to allow rotation. Document: **losing the master key = permanent loss of all files**; back it up offline, separate from DB backups.
- **DEK**: 32 random bytes per file. Stored only as `wrappedDek = AES-256-GCM(KEK_v, dek, aad = fileId)` plus `kekVersion`.
- **Per-chunk key**: `ck = HKDF-SHA256(ikm = DEK, salt = fileId, info = "chunk-v1" ‖ uint32(index))`. Random 12-byte nonce per chunk (stored in the chunk record **and** in the object header).
- **Object layout**: `"CDV1"(4) ‖ nonce(12) ‖ ciphertext ‖ gcmTag(16)`; `cipherSize = plainSize + 32`.
- **AAD** = `fileId ‖ uint32(index) ‖ uint32(plainSize) ‖ uint32(totalChunks)` → binds each chunk to its file and position; prevents chunk swapping, reordering, truncation, and cross-file substitution.
- **Decryption** buffers the whole chunk (≤10 MiB), **verifies the GCM tag first**, only then releases plaintext. Never stream unauthenticated plaintext.
- **Bucket credentials** are encrypted with a key derived from the KEK (`HKDF(info="bucket-creds")`), AAD = bucketId.
- **TOTP secrets** encrypted the same way (`info="totp"`).
- **Tokens** (share links, invite/reset links, session IDs): 32 bytes from `crypto.randomBytes`, base64url; only `SHA-256(token)` is stored.
- **Comparisons** of secrets/hashes via `crypto.timingSafeEqual`.
- **Password hashing**: Argon2id (`argon2` package), ≥64 MiB memory, t≥3, p=1 (OWASP-level), per-password salt; rehash on login if parameters change.
- **KEK rotation job**: re-wrap every file's DEK with the new KEK (no chunk re-encryption), then retire the old version.
- Unit tests: round-trip, tamper detection (flip 1 bit in body/header/tag → fail), wrong index/file AAD → fail, nonce uniqueness, rotation.

---

## 7. Authentication & authorisation

### 7.1 Accounts
- **No public sign-up.** First run: `/setup` works only while the `users` collection is empty **and** the correct one-time `SETUP_TOKEN` env value is supplied; it creates the `owner` and then permanently disables itself.
- Owner/admin **invites** members by email (invite link, single-use, 48 h). Invitee sets password and enrols TOTP.
- Password policy: ≥12 chars, check against a small common-password list, reject if equal to email.
- **TOTP 2FA mandatory for owner/admin**, optional for members; 10 single-use recovery codes (hashed). Accept each TOTP step only once (`lastUsedStep`).
- Password reset by emailed single-use token (30 min); on reset, revoke all sessions and send a security-alert email.

### 7.2 Sessions
- Cookie `__Host-sid` (HttpOnly, Secure, `SameSite=Lax`, Path=/), value = 256-bit random; Mongo stores its SHA-256.
- **Idle timeout default 10 minutes (sliding)** to keep the existing countdown badge UX (`SESSION_IDLE_MINUTES=10`), absolute lifetime 12 h. Any API call, upload chunk, or stream range request counts as activity (so long uploads/videos aren't interrupted). Rotate the ID on login and on privilege/2FA changes.
- Sessions page: list devices (coarse UA, last seen), revoke one / revoke all.
- Admin actions require MFA verified within the last 15 min (step-up).

### 7.3 Login hardening
- Generic error messages; equalise timing for unknown emails (verify against a dummy hash).
- Throttle: per-IP and per-account sliding windows; after 5 failures lock the account for 15 min with exponential growth; alert email on lock and on login from a new device.
- Behind a reverse proxy, derive client IP **only** from `X-Forwarded-For` set by a trusted proxy (`TRUSTED_PROXY_HOPS`).

### 7.4 CSRF
**[MUST]** Every non-GET/HEAD request must carry an `Origin` (or `Sec-Fetch-Site: same-origin`) matching `APP_URL`, else 403. Combined with `SameSite=Lax` and JSON content-type requirement this blocks cross-site writes.

### 7.5 Authorisation (single choke point: `lib/authz.ts`)
- **Deny by default.** Principal = `{type:'user', id, role}` or `{type:'share', shareId, email?}`. Every route calls `authorize(principal, action, node)`; never fetch a node by id alone — queries are always scoped by owner or by a valid grant (prevents IDOR).
- Unauthorised/nonexistent both return **404** (no enumeration).
- Share grant applies to the shared node and its descendants (verify via `ancestors` containing the shared node id).

| Action | Owner | Share: viewer | Share: editor (folders) | Admin (non-owner of file) |
|---|---|---|---|---|
| list / view / stream | ✔ | ✔ | ✔ | ✘ |
| download | ✔ | only if `allowDownload` | only if `allowDownload` | ✘ |
| upload / create folder / rename / move (inside shared folder) | ✔ | ✘ | ✔ | ✘ |
| trash / permanent delete / manage shares | ✔ | ✘ | ✘ | ✘ |
| buckets, users, sector map, audit (system-level) | owner/admin | — | — | ✔ |

Admins manage infrastructure; they do **not** get access to other users' file contents. The Sector Map shows other users' chunks anonymised (see §10).

---

## 8. Sharing

### 8.1 Modes
1. **Private** (default): no share docs exist; only the owner.
2. **Specific people (email)**: one `shares` doc **per recipient** (own token → per-recipient revoke and audit).
3. **Anyone with the link**: `kind:'public'`.

### 8.2 Email-based access flow
1. Owner opens Share dialog → enters email(s), role (viewer/editor), optional message, options (expiry, allowDownload). Server validates emails, creates share docs, queues an invite email via the outbox.
2. Email contains `https://<APP_URL>/s/<token>` (no file contents, HTML-escaped file name, no tracking pixels).
3. Recipient opens the link → gate: if logged in as that same verified email → allowed; else enter email → server sends a **6-digit OTP** to the *invited* address only (never to an address typed by the visitor if it differs; respond identically either way). OTP: hashed, 10 min TTL, max 5 attempts, resend cooldown 60 s, rate-limited per email+IP.
4. On success create a `shareSession` (HttpOnly cookie scoped to the share, 2 h sliding) → viewer UI.
5. Registered users also see it under **Shared with me**.

### 8.3 Public link options
Expiry date, optional password (Argon2id; wrong attempts throttled), max views, max downloads, allowDownload flag, instant revoke, regenerate link. Public responses carry `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`; share tokens are redacted from access logs.

### 8.4 Share dialog UI (Google-Drive style)
People with access (avatar/email, role dropdown, remove) · General access dropdown (Restricted / Anyone with the link) with link options · Copy link · "Notify people" toggle + message · Activity tab (who viewed/downloaded and when, from `auditLogs`) · Revoke-all button.

### 8.5 SMTP (lib/mail)
- `nodemailer` with pooled SMTP transport; env: `SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, SMTP_FROM`, `SMTP_REQUIRE_TLS=true`.
- Templates (HTML + text): user-invite, share-invite, otp, password-reset, new-device/security-alert, file-health-alert. HTML-escape **all** interpolated user content; validate addresses with `zod`; no header injection (never put raw user input in headers).
- Outbox with retry (5 attempts, exponential backoff); send failures never fail the user request. Per-user invite rate limit (e.g., 30 emails/hour).
- Dev: add `mailpit` to docker-compose; document SPF/DKIM/DMARC for production deliverability.

---

## 9. Viewing & streaming

### 9.1 Content endpoint
`GET|HEAD /api/nodes/:id/content?disposition=inline|attachment` (and the share variant `/api/s/:token/nodes/:id/content`):
- AuthZ first; then load node + chunk map.
- Parse `Range`: `bytes=a-b`, `a-`, `-n`. Multi-range → serve full 200 or first range. Unsatisfiable → `416` with `Content-Range: bytes */size`. Valid → `206` with `Content-Range`, `Content-Length`, `Accept-Ranges: bytes`.
- Map range → chunk indexes (`floor(start/S)`…`floor(end/S)`); for each: get object → verify+decrypt (§6) → slice → write to a `ReadableStream`. **Prefetch the next chunk**; cancel upstream fetches via `AbortSignal` when the client disconnects.
- Read from a healthy copy; on `corrupt/missing/offline`, transparently fall back to a replica and queue a heal.
- In-memory **LRU cache of decrypted chunks** (`STREAM_CACHE_MB`, default 128; memory only, never disk) because players issue many small ranges inside one chunk.
- Concurrency caps: per-user active streams (default 6), global decrypt semaphore.
- Counts as session activity; audit-log `view/stream` once per (principal, file, 10 min) and every `download`.

### 9.2 Safe file serving **[MUST]**
- `Content-Type` from an **allowlist** keyed by the sniffed type; everything else → `application/octet-stream` + `Content-Disposition: attachment`.
- Inline-allowed: `image/png|jpeg|gif|webp|avif`, `video/mp4|webm`, `audio/mpeg|mp4|aac|ogg|opus|wav|flac`, `application/pdf`, plain text types. **SVG and HTML are never rendered inline from the app origin** (SVG only via `<img>`, otherwise attachment).
- Always: `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Security-Policy: sandbox; default-src 'none'` (exception: `application/pdf`, because CSP sandbox breaks Chrome's PDF viewer), RFC 5987 `filename*` encoding with sanitised names.
- Optional hardening: serve raw content from a separate origin with short-lived signed URLs.

### 9.3 Preview UI (extend `FilePreviewModal`)
- **Image**: zoom/pan, rotate, next/prev in folder, slideshow, keyboard arrows.
- **Video**: `<video>` bound to the content URL (cookie auth, Range works), custom controls skin, speed, PiP, fullscreen, keyboard shortcuts, remembers position locally. Natively playable formats only in v1 (MP4/H.264+AAC, WebM, MOV/H.264); other containers show "Preview not available — Download" (optional later: ffmpeg transcode worker → MP4/HLS).
- **Audio**: player with progress, volume, next/prev in folder.
- **PDF**: embedded viewer. **Text/code/markdown/CSV/JSON** (≤2 MB): fetch and render as **escaped text** (never `dangerouslySetInnerHTML`).
- **Thumbnails**: image thumbnails via `sharp` (320 px WebP) generated by a background job, stored as an encrypted 1-chunk blob (`chunks.kind='thumb'`) and served at `/api/nodes/:id/thumb`. Optional: video poster frame via ffmpeg if present.
- **Viewer watermark** (optional setting, on by default for share viewers): semi-transparent moving overlay with the viewer's email over image/video/PDF — deters leaks and helps trace them.

---

## 10. Unique feature: Sector Map + Scan & Self-Heal

A live, disk-defragmenter-style visualisation of how every file is scattered across every bucket — it mirrors the "chunks like HDD sectors" mental model and doubles as an operations dashboard.

**Layout.** One panel per bucket (label, account alias, % full, status, latency). Each panel is a grid where **one cell = one chunk slot** (`slots = floor(capacityBytes / CHUNK_SIZE_BYTES)`, e.g. 1,024 cells for a 10 GiB bucket). Render on `<canvas>` for performance (≥10k cells).

**Cell colours:** free · used · reserved (upload in flight) · replica · selected-file highlight · corrupt · missing · bucket offline.

**Interactions**
- Click/hover a cell: tooltip `file name (own files only) · chunk i/n · bucket · slot · state · verifiedAt`. Other users' chunks show as anonymous "used".
- Select a file (from the drive or from the map): highlights all its chunks in order and draws numbered links `0 → A#12, 1 → C#344, 2 → B#7 …` ("Where is my file?"). The same list appears in the file Details panel (account alias only, never credentials).
- **Live updates** via authenticated SSE `/api/events`: cells light up as chunks are written during upload, a "read head" moves along chunks while streaming, red flash on corruption, green pulse on heal.
- Buttons: **Scan** (all / one bucket / one file, with ops estimate), **Heal**, **Protect (replicate)**, per-bucket **Probe**.
- Summary strip: total capacity, used, free, fragmentation-style stat (average distinct buckets per file), health score (% chunks verified in last 7 days).

API: `GET /api/admin/sector-map` returns per bucket `{bucket meta, slots, occupied:[{slot, state, role, mine?:{fileId,name,index}}]}` — only occupied cells, compressed; file names/ids included **only** for the requesting user's own files.

---

## 11. Drive UX details

- Names: NFC-normalise, ≤255 chars, reject `/ \`, control chars, bidi-override chars (U+202A–202E, U+2066–2069), trailing dots/spaces; duplicates auto-suffix "(1)".
- Move/copy: forbid moving a folder into its own descendant; update `ancestors` for all descendants atomically (bulk update).
- Folder upload (`webkitdirectory` + drag-drop of directories) recreates the tree.
- Uploader: slice with `File.slice`, **3 concurrent chunks**, per-chunk retry with backoff, pause/resume/cancel, resumes an interrupted upload by matching `uploadId`/name/size/lastModified (ask user to re-select the file), progress by bytes, speed + ETA, queue drawer (existing `UploadDrawer`). Show a bucket-per-chunk mini strip live (ties into the Sector Map).
- Search: name search (escaped, case-insensitive) within own + shared-with-me; filter by type.
- Folder download: streaming ZIP (`archiver`/`zip-stream`), decrypting chunk by chunk, with the same authorisation per file.
- Storage panel: personal usage + (admin) total/used/free across buckets.
- Stars move from `localStorage` to the `stars` collection.

---

## 12. API surface (all JSON unless noted; all validated with zod; all return uniform `{ok,error?}` shapes)

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/setup` · `login` · `logout` · `logout-all` · `password/forgot` · `password/reset` · `invite/accept` · `totp/enroll` · `totp/verify` · `GET /api/auth/me` · `GET/DELETE /api/auth/sessions` |
| Admin users | `GET /api/admin/users` · `POST /api/admin/users/invite` · `PATCH /api/admin/users/:id` (disable/role) |
| Admin buckets | `GET/POST /api/admin/buckets` · `PATCH /api/admin/buckets/:id` (label, capacity, status) · `POST /api/admin/buckets/:id/probe` · **no DELETE** |
| Sector map & health | `GET /api/admin/sector-map` · `POST /api/maintenance/scan` · `POST /api/maintenance/heal` · `GET /api/events` (SSE) · `GET /api/health` (no sensitive info) |
| Nodes | `GET /api/nodes?parentId&view=drive\|recent\|starred\|trash\|shared&q&sort` · `POST /api/nodes/folder` · `GET /api/nodes/:id` · `PATCH /api/nodes/:id` (rename/move/star) · `POST /api/nodes/:id/copy` · `POST /api/nodes/:id/trash` · `POST /api/nodes/:id/restore` · `DELETE /api/nodes/:id` (permanent) · `POST /api/nodes/:id/protect` |
| Upload | `POST /api/uploads` (init) · `PUT /api/uploads/:id/chunks/:index` (raw bytes) · `GET /api/uploads/:id` (resume info) · `POST /api/uploads/:id/complete` · `DELETE /api/uploads/:id` (abort) |
| Content | `GET\|HEAD /api/nodes/:id/content` · `GET /api/nodes/:id/thumb` · `GET /api/nodes/:id/archive` |
| Shares (owner) | `GET/POST /api/nodes/:id/shares` · `PATCH/DELETE /api/shares/:shareId` · `GET /api/nodes/:id/activity` |
| Share viewer | `POST /api/s/:token/open` · `…/otp/request` · `…/otp/verify` · `…/password` · `GET /api/s/:token/nodes?parentId` · `GET\|HEAD /api/s/:token/nodes/:id/content` · `GET …/thumb` |

**Rate limits (defaults, via `rateLimits` collection; configurable):** login 10/10 min/IP + 5 failures/account; OTP request 3/10 min per email; OTP verify 5 attempts per code; share-token lookups 60/min/IP (extra penalty on 404s); chunk upload 3 concurrent/user; invites 30/h/user; admin routes 60/min.

---

## 13. Security checklist (verify every item before release)

**Transport & headers**
- [ ] HTTPS only, HSTS (`max-age=63072000; includeSubDomains; preload`).
- [ ] CSP with nonces (`script-src 'self' 'nonce-…'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` minimal, `Cross-Origin-Opener-Policy: same-origin`, `X-Content-Type-Options: nosniff`.
- [ ] `Cache-Control: no-store` **only** on API/file responses (not on static assets — fix the current global `no-store`).

**AuthN/Z**
- [ ] No hard-coded secrets or fallback keys anywhere (remove the existing fallback session secret).
- [ ] Argon2id; timing-safe comparisons; account lockout; TOTP for admins; session rotation; step-up for admin actions.
- [ ] Every route authorises through `authz.ts`; IDOR tests for every resource type; unauthorised → 404.
- [ ] CSRF Origin check on all mutations.

**Data**
- [ ] All chunk objects are AES-256-GCM encrypted; GCM verified before releasing plaintext.
- [ ] R2 keys are opaque; no PII in R2 metadata; buckets private; no CORS; no presigned/public URLs.
- [ ] Bucket credentials encrypted at rest, write-only in API/UI, scoped single-bucket tokens recommended.
- [ ] Share/invite/reset tokens and session IDs stored hashed; ≥256-bit entropy.
- [ ] Master key backup procedure documented; DB backup procedure documented.

**Input & output**
- [ ] zod validation everywhere; filename sanitisation; no path concatenation from user input; Mongo queries use typed params (no operator injection — reject objects where strings are expected).
- [ ] No `dangerouslySetInnerHTML` with user data; email templates escape content.
- [ ] Inline-serving allowlist + sandbox CSP + nosniff; SVG/HTML never rendered inline in the app origin.

**Abuse & availability**
- [ ] Rate limits above; request size limits; chunk-size checks before reading bodies; memory semaphores; stream concurrency caps; abort on disconnect.
- [ ] Audit log for logins, failures, share create/revoke, OTP, view/download, denied access, admin actions, bucket changes.
- [ ] `npm audit` clean (or documented), lockfile committed, minimal dependencies, Dockerfile runs as non-root with read-only filesystem.

---

## 14. Phased delivery (each phase ends with its Definition of Done)

**Phase 0 — Foundation & cleanup.** Read Next docs. Add `env.ts` (zod, fail-fast), `db.ts` (+ `ensureIndexes`), `http.ts` (error mapping, no stack leaks), security headers/CSP. Remove: `api/files/mock-upload`, in-memory mock files, base64 image previews, `R2_PUBLIC_URL`, fallback secret, single-password auth, localStorage stars. Fix `.env.example` (placeholders only — it currently contains a real-looking account ID and bucket name). Scope the service worker to static assets only (never cache authenticated HTML/API) and clear caches on logout. Set up Vitest, docker-compose (Mongo, Mailpit, MinIO or `FsChunkStore`).
*DoD:* app boots, lint/tests pass, old behaviours gone, headers verified by a test.

**Phase 1 — Accounts & sessions.** Users, setup flow, invite flow, login, TOTP, recovery codes, sessions UI, CSRF, rate limiting, audit log, password reset, security-alert emails, session countdown badge preserved.
*DoD:* §7 acceptance tests pass (lockout, TOTP replay rejected, CSRF rejected, session revoke works).

**Phase 2 — Crypto & storage engine.** `crypto/*`, `ChunkStore` + `R2ChunkStore` + test stores, bucket registry + admin UI (add/edit/probe, **no delete**), credential vault, allocator with atomic reservation, probe job.
*DoD:* concurrency test (200 parallel reservations never exceed capacity), crypto tamper tests, adding a second bucket at runtime immediately receives chunks, no bucket-delete path exists.

**Phase 3 — Files & chunked upload/download.** Nodes tree, folders, rename/move/copy/trash/restore/purge, resumable chunk upload client + server pipeline, complete/abort/reaper, content endpoint with Range, ZIP download, GC, search, stars, recent.
*DoD:* upload 1 GiB across ≥3 buckets with random chunk order & injected failures, byte-exact download, kill/restart mid-upload and resume, delete frees space in the right buckets.

**Phase 4 — Preview & media.** Image/video/audio/PDF/text viewers, seeking via Range, LRU cache, prefetch, thumbnails, safe serving headers.
*DoD:* seek anywhere in a 500 MB MP4 within ~1–2 s on a good connection; audio plays; SVG/HTML uploads cannot execute script in the app origin (test).

**Phase 5 — Sharing.** Share model, dialog UI, email invites via SMTP outbox, OTP gate, public links with options, Shared with me/by me, revoke, activity view, viewer watermark, share viewer page.
*DoD:* §8 acceptance tests: wrong email can't get OTP, expired/revoked/over-limit links 404, guessing tokens impossible by rate limit, folder-share cannot reach siblings, download-disabled share refuses `attachment`.

**Phase 6 — Sector Map, scan, heal, replication.** Map canvas + SSE, scan/heal jobs, replication, degraded/lost flows and emails, "Where is my file?" panel.
*DoD:* corrupt one stored object manually → scan flags it → heal restores from replica → map shows the transitions live; taking a bucket offline keeps replicated files streamable.

**Phase 7 — Hardening & release.** Full §13 checklist, pen-test-style suite (§16), Dockerfile, compose, runbooks, README rewrite (replace the old README, remove personal domains from `allowedDevOrigins` → env-driven).
*DoD:* all tests green, checklist signed off in `docs/SECURITY.md`.

*(Optional Phase 8: ffmpeg transcoding/HLS for non-native video, KEK rotation UI, passkeys/WebAuthn, version history, true client-side zero-knowledge mode.)*

---

## 15. Environment variables (validate all in `env.ts`)

```
APP_URL=https://drive.example.com
NODE_ENV=production
MONGODB_URI=...
MONGODB_DB=customdrive

# Crypto — generate with: openssl rand -base64 32
MASTER_KEY_V1=...
ACTIVE_KEK_VERSION=1
SETUP_TOKEN=...                 # one-time, for first owner creation
SESSION_IDLE_MINUTES=10
SESSION_ABSOLUTE_HOURS=12
TRUSTED_PROXY_HOPS=1

# Storage
STORAGE_DRIVER=r2               # r2 | fs | memory (fs/memory refused in production)
CHUNK_SIZE_BYTES=10485760
DEFAULT_BUCKET_CAPACITY_BYTES=10737418240
ALLOCATION_STRATEGY=scatter     # scatter | fill-first
DEFAULT_REPLICATION=1           # 1 = no replica, 2 = mirror to another account
MAX_FILE_BYTES=21474836480
MAX_CONCURRENT_CHUNK_WRITES=8
STREAM_CACHE_MB=128
TRASH_RETENTION_DAYS=30
AUDIT_RETENTION_DAYS=365

# SMTP
SMTP_HOST=...
SMTP_PORT=587
SMTP_SECURE=false
SMTP_REQUIRE_TLS=true
SMTP_USER=...
SMTP_PASS=...
SMTP_FROM="Drive <no-reply@example.com>"
```
R2 credentials are **not** env vars — they are added through the admin UI and stored encrypted (an optional `scripts/seed-bucket.ts` may read a one-off env set for first bootstrap, then the env values are removed).

---

## 16. Testing

- **Unit:** crypto (round-trip, tamper, AAD binding, rotation), range parsing (edge cases: `0-`, `-1`, last byte, exactly on chunk boundary, beyond EOF, zero-byte file), range→chunk mapping, allocator (capacity never exceeded under concurrency, scatter/account-spread, replica on different account), name sanitiser, authz matrix, token hashing, OTP rules, rate limiter.
- **Integration** (Mongo + MinIO/`FsChunkStore` + Mailpit): full upload→download byte equality with shuffled chunk order and injected R2 failures; resume; abort/reaper; GC frees space; trash/purge; share flows incl. OTP and revoke; email outbox retries; scan/heal; bucket offline fallback.
- **Security tests:** IDOR on every resource, enumeration (404 parity), CSRF without Origin, session fixation, brute-force lockouts, OTP attempt cap, expired/revoked tokens, path traversal in names, NoSQL operator injection (`{"$ne":null}` bodies), XSS payload filenames/SVG/HTML uploads, oversize/lying `Content-Length`, malformed Range headers, cookie flags, header presence.
- **E2E (Playwright):** login+TOTP, upload/folder/drag-drop, preview each media type, share by email (Mailpit), public link, Sector Map renders and updates live.
- CI runs lint, typecheck, unit, integration, `npm audit`.

---

## 17. Deployment & operations

- Multi-stage Dockerfile (Node LTS), non-root user, read-only root FS, health check on `/api/health`. `docker-compose.yml` for app + Mongo + reverse proxy (Caddy auto-TLS) — or run behind a Cloudflare Tunnel.
- Reverse proxy must not buffer large request/response bodies unnecessarily; set generous timeouts for chunk uploads and streams. If Next's proxy/middleware layer buffers request bodies with a size limit (check the bundled docs), **exclude `/api/uploads/*` and content routes from its matcher** so 10 MiB chunks aren't truncated.
- Background jobs run from `instrumentation.ts` (Node runtime only), each guarded by a `jobLocks` lease so multiple instances don't collide.
- **Backups (critical):** the chunk map lives in MongoDB — *losing MongoDB = losing the ability to reassemble every file*. Nightly encrypted `mongodump` to a location **outside** the R2 buckets; store `MASTER_KEY_*` separately and offline. Document restore drills in `docs/RUNBOOK.md`.
- Observability: structured logs without secrets/tokens, metrics (active streams, chunk latency, bucket free space, failures), alerts when any bucket < 10 % free, any bucket offline, scan finds corrupt chunks, or email outbox fails repeatedly.
- Capacity planning note in the admin UI: total = Σ bucket capacities (e.g., 10 × 10 GiB = 100 GiB); free tier limits and per-operation costs are per Cloudflare account — verify current pricing.

---

## 18. Required changes to the existing code (checklist)

- `lib/auth.ts`: remove the hard-coded fallback secret `seyam_drive_secret_key_session_2026`, the plain `===` password comparison, the single shared password, and the stateless HMAC session; replace with §7.
- `lib/r2.ts`: replace single-bucket globals, `ListObjectsV2`-as-filesystem, presigned GET/PUT URLs, and mock mode with the `ChunkStore` + Mongo tree + allocator.
- `api/files/route.ts`: drop presigned upload and the hard-coded `TEN_GB_BYTES` stat; storage stats now come from the bucket registry.
- `api/files/mock-upload`: **delete** (unauthenticated, holds uploads in memory as base64).
- `api/files/upload-url`: delete; superseded by `/api/uploads`.
- `next.config.ts`: remove personal `allowedDevOrigins`; make env-driven; limit `no-store` to API/content routes; add security headers/CSP.
- `public/sw.js`: restrict to static assets; never cache API or authenticated HTML; purge on logout.
- `.env.example`: placeholders only; document every variable in §15.
- `page.tsx` (46 KB): split into routes/hooks/components; move state to server data fetching + a small client store; reuse `FileCard`, `FileTableRow`, `Sidebar`, `Navbar`, `UploadDrawer`, `DeleteConfirmModal`, `CreateFolderModal`, `LoginScreen`, `AnimatedBackground`.
- `FilePreviewModal.tsx`: switch from `previewUrl` (public/presigned) to the authenticated content endpoint; add viewers from §9.3.
- `types.ts`: replace `CloudFile` (S3-key based) with `Node` (ids, ancestors, status, health, shares summary).
- README: rewrite for the new architecture, deployment, backup/restore, key management, and the honest-limits note from §1.

---

## 19. Out of scope for v1 (design must not block these)

True zero-knowledge client-side encryption mode; ffmpeg transcoding/HLS; Office document preview/editing; full-text content search; version history; desktop/mobile sync clients; cross-user deduplication (intentionally excluded).
