# STAGE 4A.3 — DATABASE MIGRATION EXECUTION REPORT

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rekrutmen`  
**Stage:** `4A.3` — Database Migration Execution  
**Target Migration:** `20261202101500_align_vacancies_and_departments_constraints`  
**Date:** 2026-12-02  
**Status:** `STAGE 4A.3 DATABASE MIGRATION — EXECUTED & VERIFIED`

---

## 1. Database Target & PostgreSQL Version

- **Database:** `mso_recruitment`
- **Schema:** `public`
- **Server Address / Port:** `::1/128:5432` (local PostgreSQL)
- **PostgreSQL Version:** `PostgreSQL 18.3 on x86_64-windows, compiled by msvc-19.44.35225, 64-bit`

*(Kredensial database tidak dicantumkan dalam laporan ini.)*

---

## 2. Lokasi & Status Backup

- **Tool:** `pg_dump.exe -Fc` (PostgreSQL 18 custom archive format)
- **Lokasi File Backup:** `C:\Users\asus\.gemini\antigravity\brain\52816220-e1b6-4ad2-b00b-2c5bc94f3fdf\scratch\mso_recruitment_pre_stage_4a3_20261202.dump`
- **Ukuran File:** `64,524` bytes (tidak kosong)
- **Status Pembuatan:** **SUCCESS** (`pg_dump` exit code `0`)
- **Verifikasi Keterbacaan:** **PASS** (`pg_restore.exe --list` exit code `0`, `152` TOC entries terbaca dengan valid)

---

## 3. Hasil Read-Only Preflight (Kondisi Database Terkini)

| Pemeriksaan | Hasil Aktual | Status |
| :--- | :--- | :---: |
| **Database Identity** | `mso_recruitment`, schema `public`, PostgreSQL 18.3 | **PASS** |
| **Department Code Validation** | `0` baris `departments`, `0` pelanggaran format (`2..20`, `upper(trim)`, regex R-03) | **PASS** |
| **Vacancy Status Distribution** | `[]` (`0` baris `job_vacancies`; `0` `OPEN`, `0` `PAUSED`, `0` non-kanonik) | **PASS** |
| **Closure Metadata Check** | `0` baris `CLOSED`/`ARCHIVED`, `0` baris `DRAFT`/`PUBLISHED` dengan metadata penutupan | **PASS** |
| **Foreign Key Target (`users.id`)** | Kolom `users.id` bertipe `uuid`, kompatibel dengan `closed_by_id UUID` | **PASS** |
| **Existing Constraints & Indexes** | Belum ada `closed_at`, `closed_by_id`, `job_vacancies_closed_by_id_fkey`, `job_vacancies_closed_by_id_idx`, maupun `chk_job_vacancies_closure_consistency`; `chk_job_vacancies_status` lama masih berisi `DRAFT, OPEN, PAUSED, CLOSED, ARCHIVED` | **PASS** |
| **Pre-Migration Row Counts** | `users=0`, `roles=5`, `departments=0`, `job_vacancies=0` | **RECORDED** |

---

## 4. Daftar Migration Pending Sebelum Eksekusi

- **Applied sebelumnya (`_prisma_migrations`):** `8` migration (`20261106083354_init_identity_schema` s.d. `20261120085800_add_user_sessions`), seluruhnya berstatus `finished_at != null`, `rolled_back_at == null`, dan `0` migration gagal/tidak selesai.
- **Pending sebelum eksekusi (tepat 1 migration):**
  1. `20261202101500_align_vacancies_and_departments_constraints`

Tidak ada migration pending lain di luar scope.

---

## 5. Migration yang Benar-Benar Dijalankan

- **Migration:** `20261202101500_align_vacancies_and_departments_constraints`
- **File:** `apps/api/prisma/migrations/20261202101500_align_vacancies_and_departments_constraints/migration.sql` (dijalankan tanpa modifikasi, dengan explicit `BEGIN; ... COMMIT;`)
- **Command:** `npx prisma migrate deploy`

---

## 6. Hasil Eksekusi & Durasi

- **Status Eksekusi:** **SUCCESS** (`prisma migrate deploy` exit code `0`)
- **Durasi Eksekusi SQL (`_prisma_migrations`):** `143 ms` (`2026-12-02T03:52:31.604Z` → `2026-12-02T03:52:31.747Z`, `applied_steps_count = 1`)
- **Total Durasi CLI (`prisma migrate deploy`):** `3,776 ms`
- **Prisma Migrate Status Pasca-Eksekusi:** `9 migrations found in prisma/migrations — Database schema is up to date!` (exit code `0`)

---

## 7. Daftar Kolom, Constraint, Foreign Key, dan Index Setelah Migration

### Kolom Baru pada `job_vacancies`
- `closed_at`: `timestamp with time zone`, nullable (`YES`)
- `closed_by_id`: `uuid`, nullable (`YES`)

### Foreign Key Baru
- `job_vacancies_closed_by_id_fkey`: `FOREIGN KEY (closed_by_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`

### Index Baru
- `job_vacancies_closed_by_id_idx`: `CREATE INDEX job_vacancies_closed_by_id_idx ON public.job_vacancies USING btree (closed_by_id)`

### CHECK Constraints Terverifikasi (`pg_constraint`)
- `chk_job_vacancies_status`: `CHECK (((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'PUBLISHED'::character varying, 'CLOSED'::character varying, 'ARCHIVED'::character varying])::text[])))`
- `chk_job_vacancies_closure_consistency`: `CHECK (((((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'PUBLISHED'::character varying])::text[])) AND (closed_at IS NULL) AND (closed_by_id IS NULL)) OR (((status)::text = ANY ((ARRAY['CLOSED'::character varying, 'ARCHIVED'::character varying])::text[])) AND (closed_at IS NOT NULL) AND (closed_by_id IS NOT NULL))))`
- `chk_departments_code_format`: `CHECK ((((char_length((code)::text) >= 2) AND (char_length((code)::text) <= 20)) AND ((code)::text = upper(TRIM(BOTH FROM code))) AND ((code)::text ~ '^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$'::text)))`

---

## 8. Hasil Verifikasi Data Integrity

- Status non-kanonik di `job_vacancies`: `0`
- `DRAFT`/`PUBLISHED` dengan `closed_at`/`closed_by_id` non-null: `0`
- `CLOSED`/`ARCHIVED` dengan `closed_at`/`closed_by_id` null: `0`
- **Post-Migration Row Counts:** `users=0`, `roles=5`, `departments=0`, `job_vacancies=0` (identik 100% dengan kondisi pra-migration).

---

## 9–10. Hasil Prisma Validate, Generate, Typecheck, dan Build

| Pemeriksaan | Command | Hasil | Exit Code |
| :--- | :--- | :--- | :---: |
| **Prisma Validate** | `npx prisma validate` | **PASS** (`schema.prisma is valid`) | `0` |
| **Prisma Generate** | `npx prisma generate` | **PASS** (`Generated Prisma Client v6.19.3 in 147ms`) | `0` |
| **API Typecheck** | `pnpm run typecheck` (`tsc --noEmit`) | **PASS** | `0` |
| **API Build** | `pnpm run build` (`nest build`) | **PASS** | `0` |

---

## 11–13. Konfirmasi Kepatuhan

- **Tidak ada migration lain yang dijalankan:** Hanya `20261202101500_align_vacancies_and_departments_constraints` yang dieksekusi.
- **Tidak ada data yang dihapus atau diubah tanpa persetujuan:** Seluruh data existing (`roles=5`, dll.) utuh 100%.
- **Tidak ada perubahan source code, migration lama, frozen layers, maupun Git commit/push.**
- **Stage 4A.4 belum dimulai.**

---

**Status Akhir:** `STAGE 4A.3 DATABASE MIGRATION — EXECUTED & VERIFIED`

**STOP** — Menunggu review dan persetujuan eksplisit Product Owner sebelum memulai Stage 4A.4.
