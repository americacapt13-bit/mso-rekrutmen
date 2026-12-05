# Recruitment Management System — Project Blueprint

## 1. Tujuan Proyek

Membangun aplikasi Recruitment Management System (RMS) berbasis web untuk mengelola proses rekrutmen perusahaan secara terpusat, aman, terukur, dan mudah dikembangkan.

Aplikasi melayani dua kelompok utama:

1. **Public/Candidate:** melihat lowongan publik dan mengirimkan lamaran pekerjaan melalui public recruitment form (MVP: tanpa registrasi akun atau login).
2. **Internal/Company:** mengelola lowongan, kandidat, lamaran, tahapan seleksi, interview, evaluasi, laporan, pengguna, role, permission, dan konfigurasi.

Sistem harus siap menangani perkiraan 1.000–10.000 pelamar per bulan. Angka ini merupakan target kebutuhan awal, bukan jaminan kapasitas tanpa load testing.

## 2. Prinsip Utama

- Security by Design: keamanan dipertimbangkan sejak desain dan menjadi bagian dari Definition of Done.
- Clean Architecture pada backend dengan dependency mengarah ke dalam.
- Modular monolith terlebih dahulu; jangan memecah menjadi microservices tanpa kebutuhan terukur.
- API backend terpisah dari frontend.
- TypeScript strict mode.
- PostgreSQL sebagai database utama.
- RBAC dinamis: administrator dapat mengatur role, permission, dan akses menu/submenu.
- Auditability: perubahan dan aktivitas sensitif dapat ditelusuri.
- UI premium, responsif, accessible, dan mendukung dark/light mode.
- Tidak menggunakan Docker/Kubernetes pada tahap awal kecuali diputuskan kemudian. Deployment awal menggunakan satu VPS.
- Jangan mengirim kode ke GitHub atau melakukan push/commit tanpa instruksi eksplisit dari pemilik proyek.

## 3. Stack Teknologi yang Disepakati

| Area                       | Teknologi                                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Frontend                   | Next.js + React + TypeScript                                                                                    |
| Backend API                | NestJS + TypeScript                                                                                             |
| Architecture               | Clean Architecture + lightweight DDD (Modular Monolith)                                                         |
| Database                   | PostgreSQL 18.3                                                                                                 |
| ORM                        | Prisma 6.19.3                                                                                                   |
| Session Storage (MVP)      | PostgreSQL (Tabel `user_sessions`); Redis dapat dipertimbangkan untuk iterasi post-MVP                          |
| Background Worker (MVP)    | Node.js Worker process dengan PostgreSQL polling & row locking; BullMQ/Redis dipersiapkan untuk fase berikutnya |
| Private File Storage (MVP) | Private Local Filesystem pada Linux VPS (di luar public web root dan source directory)                          |
| Styling                    | Tailwind CSS                                                                                                    |
| UI components              | shadcn/ui                                                                                                       |
| Animation                  | Motion for React; GSAP hanya untuk animasi kompleks yang memang diperlukan                                      |
| Forms                      | React Hook Form + Zod                                                                                           |
| Data fetching              | TanStack Query                                                                                                  |
| Tables                     | TanStack Table                                                                                                  |
| Charts                     | Apache ECharts                                                                                                  |
| API documentation          | OpenAPI / Swagger                                                                                               |
| Testing                    | Node Test Runner / Jest / Vitest, Supertest, Playwright                                                         |
| Package manager            | pnpm (Workspaces)                                                                                               |
| Node.js Runtime            | Node.js `v24.22.2` (Node.js 24 LTS, `>=24.22.2 <25`, pinned in `.nvmrc`; Decision PO-4B.5-04 supersedes historical Node.js 20 baseline) |

Gunakan versi stabil yang kompatibel pada saat implementasi. Jangan mengunci versi berdasarkan angka lama di dokumen ini; verifikasi dokumentasi resmi dan kompatibilitas dependency sebelum instalasi.

## 4. Arsitektur Aplikasi

Repository berbentuk pnpm monorepo:

```text
recruitment-management/
├── apps/
│   ├── web/                 # Next.js frontend
│   ├── api/                 # NestJS REST API
│   └── worker/              # Node.js background worker (PostgreSQL polling)
├── packages/
│   ├── shared-types/
│   ├── api-contracts/
│   ├── eslint-config/
│   └── tsconfig/
├── docs/
│   ├── PROJECT.md
│   ├── ARCHITECTURE.md
│   ├── DATABASE.md
│   ├── RBAC.md
│   ├── UI-UX.md
│   └── SECURITY.md
├── package.json
├── pnpm-workspace.yaml
└── README.md
```

Tanggunjawab:

- `web`: rendering UI, navigasi, form, client-side state, dan konsumsi REST API backend.
- `api`: seluruh business logic, authentication (JWT RS256), authorization (RBAC default-deny), validasi, transaksi database, dan manajemen session.
- `worker`: proses background mandiri yang memproses antrean pekerjaan via PostgreSQL polling (pemindaian & finalisasi dokumen, notifikasi email).
- Hanya backend API dan worker yang boleh mengakses PostgreSQL secara langsung.
- Browser tidak boleh mengakses database.
- Next.js tidak boleh menjadi backend bisnis kedua yang menduplikasi business logic NestJS.

Contoh port development:

- Next.js: `3000`
- NestJS: `4000`

Port production harus berada di belakang reverse proxy Nginx dan tidak semuanya dibuka ke internet.

## 5. Lingkup Fitur

### Public dan Candidate (MVP Scope)

- Career discovery landing page.
- Daftar lowongan publik (hanya menampilkan lowongan dengan status `PUBLISHED` yang belum melewati closing date) dengan fitur pencarian dan filter.
- Detail lowongan pekerjaan.
- Public recruitment application form (tanpa memerlukan login atau pembuatan akun pengguna):
  - Pengisian data identitas dan kontak kandidat yang disyaratkan perusahaan (nama lengkap, normalized email, nomor telepon, portfolio/LinkedIn, resume).
  - Upload CV dan dokumen pendukung ke private local filesystem pada VPS (melalui direktori karantina privat).
  - Penegakan Re-Application Policy resmi:
    - Kandidat boleh melamar kembali untuk lowongan yang sama HANYA jika lamaran sebelumnya berstatus `REJECTED`.
    - Duplikasi lamaran aktif (`SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`) ditolak dengan HTTP 409 Conflict via database partial unique index `uq_active_application_per_candidate_vacancy`.
    - Lamaran sebelumnya berstatus `WITHDRAWN` atau `HIRED` menolak pengajuan baru secara mutlak.
    - Setiap pengajuan menghasilkan record baru dengan application number unik; data riwayat lamaran lama tidak boleh ditimpa atau dihapus.
- Notifikasi status lamaran melalui email secara berkala.
- _(Catatan Roadmap: Akun login kandidat, portal mandiri kandidat, dan dashboard riwayat pelamar dialokasikan sebagai fitur masa depan / post-MVP)._

### Internal Management (MVP Scope)

- Dashboard dan ringkasan KPI rekrutmen.
- Manajemen Departemen.
- Manajemen Lowongan (Siklus Hidup Resmi: `DRAFT` → `PUBLISHED` → `CLOSED` → `ARCHIVED`):
  - HR Manager dan Recruiter berwenang dapat langsung memublikasikan lowongan tanpa approval Management.
  - Fitur `Unpublish` mengembalikan status dari `PUBLISHED` ke `DRAFT`.
  - Penutupan lowongan (`CLOSED`) bersifat terminal (tidak ada `ReopenVacancy`).
  - Koordinasi transaksi dan locking (`FOR SHARE` vs `FOR UPDATE`) antara penutupan lowongan dan pengajuan lamaran baru.
- Database kandidat (profil independen berbasis normalized email, tanpa Delete normal).
- Manajemen lamaran masuk dan screening pipeline.
- Manajemen tahapan rekrutmen (`application_stage_histories` dengan trigger immutability).
- Penjadwalan interview (multi-interviewer internal user, status `SCHEDULED`, `COMPLETED`, `CANCELLED`).
  - Status interview menjadi `COMPLETED` hanya setelah seluruh interviewer yang ditugaskan mengirimkan evaluasi/feedback (`after_feedback`).
  - Pembatalan interview wajib menyertakan alasan dan tercatat pada audit log.
- Evaluasi interviewer:
  - Seluruh assigned interviewer wajib mengisi feedback.
  - Feedback terkunci setelah submission. Koreksi dilakukan melalui mekanisme `append_only` revision history tanpa menimpa versi lama.
  - Rekomendasi interviewer tidak otomatis mengubah status lamaran; keputusan final berada pada HR Manager.
- Pengaturan sistem.
- Pemisahan Logging:
  - **Business Audit Log**: mencatat seluruh perubahan data bisnis dan operasional rekrutmen.
  - **Security Event Log**: mencatat peristiwa autentikasi, refresh token rotation/reuse, session revocation, dan proteksi keamanan sistem.

## 6. Peran Pengguna Awal

Initial internal system roles (untuk akun karyawan internal perusahaan):

- Super Admin
- HR Manager
- Recruiter
- Interviewer
- Management

Role tambahan (_custom roles_) dapat dibuat dan dikonfigurasi secara dinamis oleh administrator melalui menu manajemen RBAC.

> [!NOTE]
> Role `Candidate` **dikeluarkan** dari initial system roles karena pada MVP pelamar kerja tidak memiliki akun login pengguna dan tidak memiliki akses ke sistem RBAC internal.
> Pengguna internal dapat memiliki satu atau beberapa role (_multiple roles_ didukung penuh).
> Nama role bukan sumber otorisasi langsung; semua otorisasi dijalankan berdasarkan granular permissions dan resource-level checks di backend.

## 7. Non-Functional Requirements

- Keamanan mengikuti praktik OWASP dan target verifikasi yang ditetapkan di `SECURITY.md`.
- Semua endpoint internal yang sensitif wajib terotorisasi.
- Perubahan tahapan lamaran dan pengajuan lamaran baru harus konsisten dengan stage history dalam satu transaksi atomik.
- Pencegahan race condition dan submission ganda menggunakan PostgreSQL partial unique index `uq_active_application_per_candidate_vacancy` dan idempotency key.
- File kandidat bersifat private.
- Semua perubahan role/permission dan aktivitas sensitif dicatat.
- Sistem harus memiliki backup dan prosedur restore yang diuji.
- UI mendukung keyboard navigation, kontras memadai, dan reduced motion.
- Performa harus diukur melalui query profiling dan load testing, bukan asumsi.

## 8. Aturan Kerja untuk AI Agent

1. Baca seluruh dokumen di folder `docs/` sebelum membuat perubahan arsitektur atau fitur.
2. Dokumen ini adalah baseline keputusan proyek. Jika ada konflik, jangan diam-diam mengubah keputusan; jelaskan konflik dan minta persetujuan.
3. Implementasikan secara bertahap per modul. Jangan membangun seluruh aplikasi sekaligus.
4. Sebelum coding, buat ringkasan rencana, file yang akan dibuat/diubah, dan asumsi.
5. Jangan menghapus atau mengubah data produksi.
6. Jangan menjalankan migration destruktif tanpa persetujuan eksplisit dan backup.
7. Jangan menambahkan dependency tanpa alasan, evaluasi keamanan, dan kompatibilitas.
8. Jangan menonaktifkan test, lint, type checking, CSRF, guard, atau validasi untuk membuat build sekadar lolos.
9. Jangan menaruh secret, credential, token, atau data kandidat nyata di source code, log, fixture publik, maupun commit.
10. Jangan push/commit ke GitHub atau remote repository tanpa instruksi eksplisit.
11. Sertakan test untuk business logic dan authorization pada setiap fitur.
12. Setelah implementasi, laporkan perubahan, test yang dijalankan, hasil, risiko tersisa, dan langkah manual yang diperlukan.

## 9. Definition of Done

Sebuah modul dianggap selesai jika:

- Business flow dan acceptance criteria terpenuhi (termasuk verifikasi seluruh skenario re-application policy: pengajuan pertama diterima, re-apply setelah REJECTED diterima, duplikasi saat aktif/WITHDRAWN/HIRED ditolak, race condition ditangani, dan integritas riwayat lama terjaga).
- Validasi frontend dan backend sesuai kebutuhan; backend tetap menjadi sumber kebenaran.
- Authentication, permission, dan resource-level authorization diterapkan.
- Error handling tidak membocorkan informasi sensitif.
- Audit log ditambahkan untuk aktivitas sensitif.
- Unit/integration/E2E test yang relevan lulus.
- Typecheck dan lint lulus.
- Swagger/API contract diperbarui.
- UI responsive, accessible, dan konsisten dengan design system.
- Dokumentasi dan migration diperbarui.

---

## 10. Product Owner Decisions Addendum (5 December 2026 — PO-4B.6-01 through PO-4B.6-08)

- **PO-4B.6-01 (Centralized HR):** One centralized HR (`hr-manager`) manages recruitment across all departments; department membership does not restrict centralized HR access.
- **PO-4B.6-02 (Recruiter Assignment Scope):** `recruiter` remains preserved for future expansion and is strictly restricted to explicitly assigned applications (not department membership); both list and detail application counts follow recruiter assignment scope.
- **PO-4B.6-03 (Internal Interviewers — Planned Stage 4D):** Authenticated RMS accounts restricted to explicitly assigned interviews and minimum necessary candidate information.
- **PO-4B.6-04 (External Interviewers — Approved Business Direction, Pending Stage 4D Design):** Temporary restricted access via secure invitation link + email OTP without permanent RMS accounts, assignment-specific authorization, expiring/revocable sessions, audit trail, and no general dashboard/browsing/unrestricted CV export. Final technical design belongs to Stage 4D (email delivery coordinated with Stage 4F).
- **PO-4B.6-05 / PO-4B.6-06 / PO-4B.6-07 (Dynamic Privacy Policy Management — Planned Stage 4B.6A):** Privacy policies will be managed via `Settings > Privacy Policy` (dashboard UI in Stage 5A; public consent UI in Stage 5B; backend/schema/API in new **Stage 4B.6A**). Proposed lifecycle `DRAFT → ACTIVE → ARCHIVED` with one active version, immutable published content, and audit trail. Planned initial version identifier is `1.0` (identifier only — actual legal content must be supplied and approved before public activation; fail-closed behavior remains enforced).
- **PO-4B.6-08 (Idempotency Replay Across Policy Rotation — Implemented Stage 4B.6 Review Fix):** Identical previously committed requests replay cleanly within the 48-hour retention window even after active privacy policy rotation, without altering original consent timestamp/version; new applications always require the active privacy policy.
- **Stage 4B.6A Approved Product Owner Decisions (5 December 2026 — PO-4B.6A-01 through PO-4B.6A-12, Technical Design Completed in Stage 4B.6A.2, Pending Implementation):**
  - `PO-4B.6A-01`: Dedicated `apps/api/src/modules/privacy-policy` bounded context.
  - `PO-4B.6A-02`: Manual numeric major/minor version entry (`1.0`, `1.1`, `2.0`) with advisory UI suggestion.
  - `PO-4B.6A-03`: Restricted Markdown content format; raw HTML execution prohibited.
  - `PO-4B.6A-04`: Audited deletion of unpublished drafts only; published/archived policies non-deletable.
  - `PO-4B.6A-05`: Direct `ARCHIVED → ACTIVE` reactivation prohibited; clone to new draft version instead.
  - `PO-4B.6A-06`: Centralized `hr-manager` manages & publishes via separate permissions (no dual-approval in MVP; no implicit `super-admin` business authority).
  - `PO-4B.6A-07`: Preserve `privacy_policy_version` + `privacy_consent_at` and add relational `privacy_policy_id` FK.
  - `PO-4B.6A-08`: Strategy B transactional locking coordinating publication and new submissions.
  - `PO-4B.6A-09`: Public API exposes active policy only; historical versions are internal-only in MVP.
  - `PO-4B.6A-10`: Database-backed provider replaces env provider with zero env fallback; empty table fails closed.
  - `PO-4B.6A-11`: Automated retention/erasure deferred pending company legal retention rules.
  - `PO-4B.6A-12`: Dedicated `privacy_policies.read_consents` permission for restricted consent metadata without implicit candidate PII access.
  - **Approved Technical Design Decisions (`OD-01` through `OD-06`, 5 December 2026 — Stage 4B.6A.2 Review Fix):**
    - `OD-01`: Never-published deleted draft versions may be reused (`UNIQUE (version)`); published versions are permanently non-reusable; draft deletions are audited with distinct `policyId` UUIDs.
    - `OD-02`: Both `expectedRevision` and `expectedActivePolicyId` (`string | null`, explicit `null` for first publish; omitted/undefined/empty rejected `400`) are mandatory on publication.
    - `OD-03`: Public active policy endpoint uses `Cache-Control: no-cache` + strong `ETag` over exact serialized response (no positive freshness window).
    - `OD-04`: `marked` lexer-only Markdown validation approved in principle (exact version installation separately gated before Stage 4B.6A.5).
    - `OD-05`: Every successful authorized consent metadata list query emits mandatory fail-closed `PRIVACY_POLICY_CONSENTS_VIEWED` audit event.
    - `OD-06`: No standalone manual deactivate/archive endpoints in MVP; archival occurs only inside atomic replacement publication.
- Tidak ada secret atau data sensitif di repository.
