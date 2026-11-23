# ☁️ Drive

A modern, high-performance personal cloud storage web app powered by **Next.js (Turbopack)**, **Cloudflare R2 (S3-compatible object storage)**, and **Tailwind CSS**.

---

## ✨ Features

- ⚡ **Direct Cloudflare R2 Integration** — Ultra-fast uploads and downloads via secure presigned S3 URLs.
- ⏱️ **Automatic 10-Minute Session Auto-Logout** — Enforces automatic session expiration across all devices with real-time countdown timer badge in Navbar.
- 📱 **Fully Responsive UI** — Seamless experience on Mobile, Tablet, and Desktop with smooth drawer transitions and native-feeling interactions.
- 🎨 **Pure OLED Dark Mode** — Deep black (`#000000`) theme with glowing laser animations and customizable visual effects.
- 📁 **Folder Management & Drag-and-Drop** — Instant folder creation, subfolder navigation, and real-time upload progress tracking.
- 🗑️ **Custom Safe Deletion Modal** — High-contrast OLED confirmation modal with item size & child count preview (no browser-native confirm dialogs).
- 🔒 **Password-Protected Access** — Cryptographically signed HMAC-SHA256 session tokens.

---

## 🚀 Getting Started

### 1. Clone the repository
```bash
git clone https://github.com/jiseyam/drive.git
cd drive
```

### 2. Install dependencies
```bash
npm install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env.local`:
```bash
cp .env.example .env.local
```

Fill in your Cloudflare R2 credentials in `.env.local`:
```env
R2_ACCOUNT_ID=your_cloudflare_account_id
R2_ACCESS_KEY_ID=your_r2_access_key_id
R2_SECRET_ACCESS_KEY=your_r2_secret_access_key
R2_BUCKET_NAME=your_bucket_name

# Password protection for personal drive
APP_ACCESS_PASSWORD=your_secure_password
```

### 4. Run Development Server
```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) or your custom domain (e.g., `https://drive.seyam.app`).

---

## 🛠️ Tech Stack

- **Framework:** Next.js 16 (App Router & Turbopack)
- **Styling:** Tailwind CSS & Lucide Icons
- **Storage:** Cloudflare R2 via `@aws-sdk/client-s3` & `@aws-sdk/s3-request-presigner`
- **Security:** HMAC-SHA256 Time-Bound Tokens & HTTP-only Cookies
