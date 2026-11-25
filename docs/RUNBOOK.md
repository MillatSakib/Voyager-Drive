# VoyagerDrive — Operational Runbook

## 1. Master Key Management (Critical)
The master Key Encryption Key (`MASTER_KEY_V1`) wraps the Data Encryption Keys (DEKs) for all files.
- **CRITICAL WARNING**: Losing `MASTER_KEY_V1` will result in the permanent, irreversible loss of all stored files.
- Store a cold offline backup of `MASTER_KEY_V1` in a secure password manager or offline vault, separate from database backups.

### Generating a New Master Key:
```bash
openssl rand -base64 32
```

## 2. Backup and Disaster Recovery
The chunk mapping and file hierarchy live in MongoDB. *Losing MongoDB means losing the ability to reassemble files.*

### Nightly Encrypted Database Dump:
```bash
mongodump --uri="mongodb://localhost:27017/customdrive" --archive="customdrive-$(date +%F).archive"
# Encrypt backup
gpg --symmetric --cipher-algo AES256 customdrive-*.archive
```

### Restore Procedure:
```bash
# Decrypt archive
gpg -d customdrive-backup.archive.gpg > backup.archive
# Restore to MongoDB
mongorestore --uri="mongodb://localhost:27017/customdrive" --archive=backup.archive --drop
```

## 3. Adding Cloudflare R2 Buckets
1. In the Cloudflare Dashboard, create an R2 API token scoped to **Object Read & Write** for that bucket only.
2. In VoyagerDrive, navigate to `/admin/buckets` (or use `POST /api/admin/buckets`).
3. Enter the Cloudflare Account ID, Access Key ID, and Secret Access Key.
4. VoyagerDrive automatically probes the bucket with a test write/read/delete and saves credentials encrypted with the KEK.

## 4. Running Cluster Integrity Scans
- **Automated**: The system runs a sampling scan periodically.
- **Manual**: Navigate to Sector Map -> click **Integrity Scan** (or send `POST /api/maintenance/scan`).
- If any chunks are reported corrupt or missing, click **Self-Heal Cluster** (or send `POST /api/maintenance/heal`).
