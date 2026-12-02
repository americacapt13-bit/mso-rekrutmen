# Recruitment Management System — Blueprint Pack

Dokumen ini adalah baseline perencanaan untuk AI agent dan developer.

## Dokumen

1. `PROJECT.md` — tujuan, scope, stack, aturan kerja, Definition of Done.
2. `ARCHITECTURE.md` — monorepo, Clean Architecture, alur request, deployment, worker.
3. `DATABASE.md` — domain tables, relasi, constraint, index, partial unique index, migration, proposed schemas.
4. `RBAC.md` — role, permission, menu dinamis, resource-level authorization, 5 system roles matrix.
5. `UI-UX.md` — arah visual premium, design system, halaman, motion, accessibility.
6. `SECURITY.md` — asymmetric JWT RS256, session web, authorization, upload, VPS, audit, security logs, testing.
7. `PHASE-1.3-DESIGN.md` — spesifikasi desain arsitektur dan domain Phase 1.3 (Single Source of Truth).

## Pembaruan Keputusan Resmi (Decision Updates — Phase 1.3 Baseline)

- **Technology Stack MVP**: Backend NestJS, Frontend Next.js, Background Worker Node.js, Database PostgreSQL 18.3, ORM Prisma 6.19.3. Target deployment: Single Linux VPS tanpa Docker/Kubernetes untuk MVP. Redis dan BullMQ bukan dependensi wajib MVP.
- **Authentication & Session**: Menggunakan Asymmetric JWT (RS256) Access Token (15 menit) + Refresh Token (sliding 14 hari, absolute limit 30 hari sejak login awal). Sesi multi-perangkat disimpan di PostgreSQL (`user_sessions`). Password di-hash dengan Argon2id. Password reset token terpisah dari JWT. Token dikirim melalui HttpOnly Cookie dengan proteksi CSRF. Kandidat tidak memiliki login pada MVP.
- **Vacancy Lifecycle**: Alur resmi `DRAFT` → `PUBLISHED` → `CLOSED` → `ARCHIVED`. Tidak ada status `OPEN` atau `PAUSED`. Unpublish mengembalikan Published ke Draft. Closed bersifat terminal (tidak ada Reopen). Penutupan lowongan dan pengajuan lamaran berkoordinasi via transactional row locking (`FOR UPDATE` vs `FOR SHARE`).
- **Re-Application Policy**: Kandidat diizinkan melamar kembali untuk lowongan yang sama HANYA jika lamaran sebelumnya berstatus `REJECTED`. Status aktif (`SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`) menolak duplikasi via PostgreSQL partial unique index `uq_active_application_per_candidate_vacancy`. Status terminal `WITHDRAWN` dan `HIRED` menolak pengajuan ulang. Record lama tidak boleh ditimpa atau dihapus.
- **File Storage**: Dokumen disimpan di private local filesystem pada Linux VPS (`/var/lib/recruitment-management/storage/private`, Dev: `D:/rms-storage/private`) di luar web root melalui alur karantina privat. Metadata disimpan di `candidate_documents` dengan relative storage key. Maksimal ukuran berkas 5 MB.
- **Interview & Evaluation**: Sesi interview berstatus `COMPLETED` hanya setelah seluruh interviewer yang ditugaskan mengirimkan feedback (`after_feedback`). Feedback yang disubmit terkunci; koreksi dilakukan melalui buku besar revisi append-only (`interview_feedback_revisions`). Keputusan final seleksi berada pada HR Manager.
- **Background Worker**: Worker berjalan sebagai proses background mandiri (`apps/worker`) berbasis PostgreSQL polling dengan row locking (`FOR UPDATE SKIP LOCKED`), leasing, dan fencing token untuk memproses verifikasi dan pemindahan dokumen karantina ke penyimpanan bersih.
- **Audit & Security Logging**: Pemisahan tegas antara `business_audit_logs` (perubahan data operasional rekrutmen) dan `security_event_logs` (insiden keamanan, rotasi refresh token, session revocation, login failure).
- **RBAC**: Tepat 5 internal system roles (Super Admin, HR Manager, Recruiter, Interviewer, Management). Backend menerapkan kebijakan default-deny. Visibilitas menu navigasi dinamis murni untuk UX dan bukan pengganti otorisasi backend.

## Setup & Menjalankan Monorepo (Phase 0)

### Prasyarat

- Node.js >= 20 (Direkomendasikan v22/v24)
- pnpm >= 9 (Direkomendasikan v12)

### Instalasi Dependensi

```bash
# Instal seluruh dependensi di semua workspace
pnpm install
```

### Menjalankan Server Development

```bash
# Menjalankan frontend, API backend, dan worker secara bersamaan (concurrently)
pnpm dev

# Atau jalankan secara terpisah:
pnpm dev:web      # Next.js (port 3000)
pnpm dev:api      # NestJS API (port 4000)
pnpm dev:worker   # Background Worker
```

### Kompilasi & Quality Checks

```bash
# Kompilasi seluruh package dan aplikasi
pnpm build

# Pemeriksaan strict typecheck (TypeScript)
pnpm typecheck

# Linter (ESLint)
pnpm lint

# Formatter (Prettier)
pnpm format:check
pnpm format
```

### Verifikasi Port & API Proxy

- **Web App**: http://localhost:3000
- **NestJS Direct API**: http://localhost:4000/api/v1/health
- **Next.js Proxied API**: http://localhost:3000/api/v1/health (di-rewrite otomatis ke backend port 4000)

## Database Foundation (Phase 1.1)

### Konfigurasi PostgreSQL & Prisma

1. Pastikan PostgreSQL aktif pada port 5432 dan database `mso_recruitment` telah dibuat:
   ```sql
   CREATE DATABASE mso_recruitment;
   ```
2. Buat file `.env` di dalam `apps/api/` (mengikuti contoh `apps/api/.env.example`):
   ```env
   PORT_API=4000
   NODE_ENV=development
   CORS_ORIGIN=http://localhost:3000
   DATABASE_URL="postgresql://postgres:root@localhost:5432/mso_recruitment?schema=public"
   ```

### Perintah Database & Migrasi

```bash
# Validasi schema Prisma
pnpm db:validate

# Generate Prisma Client
pnpm db:generate

# Menjalankan migrasi database di development
pnpm --filter @repo/api db:migrate:dev --name <nama_migrasi>

# Deploy migrasi di staging / production
pnpm --filter @repo/api db:migrate:deploy

# Membuka Prisma Studio
pnpm --filter @repo/api db:studio
```

### Probes Kesehatan (Health & Readiness)

- **Liveness Probe**: `GET http://localhost:4000/api/v1/health/liveness` (Status 200 jika server API hidup).
- **Readiness Probe**: `GET http://localhost:4000/api/v1/health/readiness` (Status 200 jika PostgreSQL terhubung; Status 503 tanpa bocoran kredensial jika database mati).
