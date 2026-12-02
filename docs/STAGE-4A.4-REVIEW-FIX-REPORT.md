# STAGE 4A.4 — REVIEW FIX REPORT

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rekrutmen`  
**Stage:** `4A.4` — PO Review Fixes (Minor Corrections)  
**Date:** 2026-12-02  
**Status:** `STAGE 4A.4 REVIEW FIXES COMPLETE — PENDING PO REVIEW`

---

## 1. Root Cause Masing-Masing Temuan

### Temuan 1 — `PATCH /api/v1/departments/:departmentId` Menghapus `description` Saat Field Tidak Dikirim
- **Root Cause (2 titik):**
  1. Pada `UpdateDepartmentRequestSchema` (`department.http-dto.ts`), `.transform((value) => (value && value.length > 0 ? value : null))` mengubah `undefined` (saat `description` tidak dikirim pada PATCH) menjadi `null`.
  2. Pada `UpdateDepartmentUseCase` (`update-department.use-case.ts`), ekspresi `command.description ?? null` turut mengubah `undefined` menjadi `null`.
- **Dampak Sebelum Perbaikan:** Klien yang hanya memperbarui `name`/`code` tanpa menyertakan `description` secara tidak sengaja menghapus `description` existing menjadi `null`.

### Temuan 2 — Validasi `departmentId` Belum Spesifik UUID v4
- **Root Cause:** `DepartmentIdParamSchema` menggunakan `z.string().uuid(...)` yang menerima seluruh versi UUID (termasuk UUID v1 dan UUID v7), belum spesifik menegakkan UUID v4 sesuai kontrak HTTP Stage 4A.2.
- **Versi Zod Aktual Project:** `zod@^4.6.7` (mendukung validator native `z.uuidv4(...)`).

---

## 2. File yang Diubah (4 File, Strict Scope)

1. `apps/api/src/modules/vacancy/presentation/dtos/department.http-dto.ts`
2. `apps/api/src/modules/vacancy/application/use-cases/department/update-department.use-case.ts`
3. `apps/api/test/application/department.application.test.ts`
4. `apps/api/test/e2e/department-postgresql.e2e.test.ts`

*(Ditambah laporan ini: `docs/STAGE-4A.4-REVIEW-FIX-REPORT.md`.)*

---

## 3. Perilaku Sebelum dan Sesudah

| Skenario | Sebelum | Sesudah |
| :--- | :--- | :--- |
| **PATCH tanpa field `description`** | `description` existing tertimpa menjadi `null` | `description` existing **dipertahankan**; jika `name` & `code` juga sama → true no-op (0 write, 0 audit log) |
| **PATCH dengan `description: null`** | `description` dihapus menjadi `null` | `description` dihapus menjadi `null`; audit `payloadBefore`/`payloadAfter` akurat |
| **PATCH dengan `description: "text"`** | `description` diperbarui ke `"text"` | `description` diperbarui ke `"text"` (trimmed); audit `payloadBefore`/`payloadAfter` akurat |
| **POST create `description`** | `undefined` → `null` | **Tidak berubah** (`CreateDepartmentRequestSchema` tidak disentuh) |
| **Param `:departmentId` UUID v4 valid** | Diterima | Diterima (`z.uuidv4(...)`) |
| **Param `:departmentId` UUID v1 / v7** | Diterima | **Ditolak** (`400 VALIDATION_ERROR`) |
| **Param `:departmentId` malformed** | Ditolak (`400`) | **Ditolak** (`400 VALIDATION_ERROR`) |

---

## 4. Hasil Pengujian, Typecheck, Lint, dan Build

Seluruh command dijalankan dari `d:\laragon\www\mso-rektrutmen\apps\api`:

| Pemeriksaan | Command | PASS | FAIL | SKIP | Exit Code |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Department Application Unit Tests** | `npx tsx --test test/application/department.application.test.ts` | **4** | 0 | 0 | `0` |
| **Department Domain Unit Tests** | `npx tsx --test test/domain/department.domain.test.ts` | **3** | 0 | 0 | `0` |
| **PostgreSQL Repository & Concurrency Tests** | `npx tsx --test test/infrastructure/prisma-department.repository.test.ts` | **2** | 0 | 0 | `0` |
| **PostgreSQL-Backed Department HTTP E2E** | `npx tsx --test test/e2e/department-postgresql.e2e.test.ts` | **1** | 0 | 0 | `0` |
| **TypeScript Typecheck** | `pnpm run typecheck` (`tsc --noEmit`) | **PASS** | — | — | `0` |
| **ESLint** | `pnpm run lint` (`eslint "src/**/*.ts"`) | **PASS** | — | — | `0` |
| **API Production Build** | `pnpm run build` (`nest build`) | **PASS** | — | — | `0` |

**Kebersihan Database Pasca-Test (`mso_recruitment`):** `users=0`, `user_sessions=0`, `user_roles=0`, `roles=5`, `permissions=0`, `role_permissions=0`, `departments=0`, `job_vacancies=0`, `business_audit_logs=0`, `security_event_logs=0`.

---

## 5. Konfirmasi Kepatuhan Scope

- **Frozen layers tidak berubah:** Stage 2.2, 3B, 3C.2 (`GlobalExceptionFilter`), 3C.3, 3C.4, 3C.5 (41 canonical permissions), dan Stage 4A.3 tidak disentuh.
- **Database & Schema tidak dimodifikasi:** Tidak ada migration baru maupun perubahan schema/data.
- **Stage 4A.5 belum dimulai.**
- **Tidak ada operasi `git commit` maupun `git push`.**

**STOP — Menunggu review dan persetujuan Product Owner.**
