# VoyagerDrive

A secure, multi-user, Google-Drive-style cloud platform where every file is split into fixed-size chunks, envelope-encrypted with AES-256-GCM, and scattered across multiple Cloudflare R2 buckets (across multiple Cloudflare accounts) like sectors on a physical hard disk.

## Architecture Highlights

- **Multi-Account Storage Scattering**: Files are split into 10 MiB chunks and allocated across unlimited Cloudflare R2 buckets/accounts using a scatter allocator.
- **Envelope Encryption**: Each file has a random 256-bit DEK wrapped by a master KEK (`MASTER_KEY_V1`). Each chunk is encrypted with AES-256-GCM and bound to its file position via Additional Authenticated Data (AAD).
- **Sector Map Visualizer**: Interactive live disk-defragmenter-style map showing physical chunk slot allocations across all buckets with real-time SSE updates.
- **Integrity Scan & Self-Healing**: Detects damaged/corrupt chunks via SHA-256 and GCM tag verification, automatically restoring from replicas.
- **Strict Security & Privacy**:
  - No public or presigned R2 URLs. All content is streamed through the server with Range request support.
  - Zero bucket deletion capability in API, UI, or repository.
  - Safe file serving: SVG and HTML are quarantined to attachment-only downloads to prevent cross-site scripting (XSS).
  - Rate limiting, CSRF protection, and Argon2id password hashing with mandatory TOTP 2FA for administrators.
- **Rich Media Preview**: Inline image viewer with zoom/rotate, video player with seeking, audio player, PDF viewer, and safe text/code viewers.

## Honest Limits Note

No system is 100% secure — VoyagerDrive is designed with defense-in-depth:
- "Disable download" for share viewers is a deterrent only (anyone who can view on screen can screenshot or screen-record).
- The server decrypts files to stream them, so anyone who compromises **both** the application server environment and the database sees plaintext. Cloudflare, or anyone holding only bucket credentials, sees only opaque encrypted fragments.

## Quick Start (Local Development)

### 1. Prerequisites
- Node.js 20.9+ (Node 22 LTS recommended)
- Docker & Docker Compose (for MongoDB and Mailpit)

### 2. Environment Setup
Copy the environment template:
```bash
cp .env.example .env.local
```
Generate a secure 32-byte master key and setup token:
```bash
openssl rand -base64 32 # Set as MASTER_KEY_V1
openssl rand -hex 16    # Set as SETUP_TOKEN
```

### 3. Start Supporting Services
```bash
docker compose up -d
```
This starts MongoDB on `localhost:27017` and Mailpit on `localhost:8025` (SMTP on `localhost:1025`).

### 4. Install Dependencies & Run
```bash
npm install
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

### 5. First-Time Setup
Visit `http://localhost:3000/setup` to create the initial owner account using your `SETUP_TOKEN`.

## Running Tests

Run unit and security integration tests:
```bash
npm test
```

## Production Deployment (Docker)

Build and run using Docker:
```bash
docker build -t voyager-drive .
docker run -p 3000:3000 --env-file .env.production voyager-drive
```

For operational backup and disaster recovery runbooks, refer to [`docs/RUNBOOK.md`](docs/RUNBOOK.md).
For the complete security checklist, see [`docs/SECURITY.md`](docs/SECURITY.md).
