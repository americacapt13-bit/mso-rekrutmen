# STAGE 3C.3-C — POSTGRESQL-BACKED HTTP E2E REPORT

**Project:** Recruitment Management System (RMS)  
**Stage:** Stage 3C.3 — Access Management HTTP Presentation  
**Substage:** 3C.3-C — PostgreSQL-Backed HTTP E2E Testing  
**Date:** 2026-11-23  
**Status:** `COMPLETED — READY FOR PRODUCT OWNER REVIEW`

---

## 1. Scope & Tujuan

Substage 3C.3-C memverifikasi seluruh 12 endpoint Access Management secara end-to-end melalui **NestJS `AppModule` nyata** dan **PostgreSQL development nyata (`mso_recruitment`)** tanpa mock repository maupun mock Use Case pada E2E utama.

Pengujian mencakup:
- Siklus hidup seluruh 12 HTTP endpoint dan persistensi aktual di PostgreSQL.
- RBAC, authorization matrix, live effective permissions (OD-03), dan OD-01 filtering.
- Perlindungan Last Active Super Admin, idempotent revoke, restriksi HR Manager, dan concurrency advisory lock `(1042, 1)` dengan multiple `PrismaClient` independen.
- Atomicity transaksi, business audit logs, security event logs, dan rollback penuh saat kegagalan di tengah transaksi.
- Integrasi HTTP security (session, expired/revoked token, CSRF cookie vs Bearer, DTO validation, error mapping `400`/`401`/`403`/`404`/`409`, `ACCOUNT_UNAVAILABLE`, dan header `no-store`).
- Regression terhadap Stage 3B, Stage 3C.2, dan Stage 3C.3-B serta verifikasi `typecheck`, `lint`, dan `build`.

---

## 2. Database Target Verification & Post-Cleanup Proof

### Verifikasi Target Database (Sebelum Eksekusi Test)

```json
{
  "nodeEnv": "development (overridden to 'test' inside E2E harness with save/restore)",
  "info": [
    {
      "db": "mso_recruitment",
      "schema": "public",
      "host": "::1/128",
      "port": 5432
    }
  ],
  "rolesCount": 5,
  "permsCount": 0,
  "activeSuperAdmins": 0,
  "totalUsers": 0
}
```

- Setiap E2E harness menjalankan `verifyTargetDatabase(prisma)` sebelum membuat fixture apa pun (`current_database() === 'mso_recruitment'`, `current_schema() === 'public'`, `inet_server_addr()` loopback, `inet_server_port() === 5432`, dan `NODE_ENV === 'test'`).
- Tidak ada `prisma migrate reset`, `DROP`, `TRUNCATE`, maupun penghapusan data existing.

### Verifikasi Kebersihan Database (Setelah Seluruh E2E & Regression Selesai)

```json
{
  "users": 0,
  "userSessions": 0,
  "roles": 5,
  "permissions": 0,
  "rolePermissions": 0,
  "userRoles": 0,
  "businessAuditLogs": 0,
  "securityEventLogs": 0
}
```

Seluruh 5 system roles bawaan tetap utuh; nol record sisa dari test run.

---

## 3. Daftar File Baru & File yang Diubah

### File Baru (6 Test Files + 1 Report)
1. `apps/api/test/e2e/access-management-e2e.harness.ts` — Shared PostgreSQL-backed NestJS HTTP E2E harness dengan `verifyTargetDatabase`, unique run ID, dan surgical `FixtureTracker` cleanup.
2. `apps/api/test/e2e/access-management.http.e2e.test.ts` — Pengujian seluruh 12 endpoint HTTP & persistensi PostgreSQL.
3. `apps/api/test/e2e/access-management.rbac.e2e.test.ts` — Pengujian RBAC, authorization matrix, OD-01, dan live effective permissions.
4. `apps/api/test/e2e/access-management.super-admin.e2e.test.ts` — Pengujian Last Super Admin protection, idempotent revoke, HR Manager restriction, dan concurrent operations (advisory lock + dual NestJS apps).
5. `apps/api/test/e2e/access-management.transaction.e2e.test.ts` — Pengujian transaction atomicity, audit logs, security events, dan mid-transaction rollback.
6. `apps/api/test/e2e/access-management.security.e2e.test.ts` — Pengujian HTTP security integration (session, CSRF, validation, error mapping, `ACCOUNT_UNAVAILABLE`, dan `no-store` pada seluruh 12 endpoint).
7. `docs/STAGE-3C.3-C-POSTGRESQL-HTTP-E2E-REPORT.md` — Dokumen laporan ini.

### File Production yang Diubah
- **TIDAK ADA (0 file production diubah)**.

---

## 4. Daftar 12 Endpoint yang Diuji (Real NestJS + PostgreSQL)

| # | Method | Endpoint | Status Terverifikasi | DB Persistence & No-Store |
|:-:|:---|:---|:-:|---|
| 1 | `GET` | `/api/v1/permissions` | `200` | Katalog & filter `?resource=roles`, `Cache-Control: no-store`, `Pragma: no-cache` |
| 2 | `GET` | `/api/v1/roles` | `200` | Paginasi (`page`, `limit`, `meta`), `search`, OD-01 filtering, `no-store` |
| 3 | `GET` | `/api/v1/roles/:roleId` | `200` | Detail role + permissions dari PostgreSQL, `no-store` |
| 4 | `POST` | `/api/v1/roles` | `201` | Role & `role_permissions` terverifikasi di PostgreSQL, `no-store` |
| 5 | `PATCH` | `/api/v1/roles/:roleId` | `200` | Perubahan `name` & `description=null` terverifikasi di PostgreSQL, `no-store` |
| 6 | `POST` | `/api/v1/roles/:roleId/deactivate` | `200` | `is_active=false` terverifikasi di PostgreSQL, `no-store` |
| 7 | `DELETE` | `/api/v1/roles/:roleId` | `200` | Row role terhapus dari PostgreSQL, `no-store` |
| 8 | `PUT` | `/api/v1/roles/:roleId/permissions` | `200` | Replace-all `role_permissions` terverifikasi di PostgreSQL, `no-store` |
| 9 | `GET` | `/api/v1/users/:userId/roles` | `200` | Daftar role user dari PostgreSQL, `no-store` |
| 10 | `GET` | `/api/v1/users/:userId/effective-permissions` | `200` | Union live permissions dari active roles di PostgreSQL, `no-store` |
| 11 | `PUT` | `/api/v1/users/:userId/roles` | `200` | Replace-all `user_roles` terverifikasi di PostgreSQL, `no-store` |
| 12 | `DELETE` | `/api/v1/users/:userId/roles/:roleSlug` | `200` | Pencabutan `user_roles` terverifikasi di PostgreSQL, `no-store` |

---

## 5. Hasil RBAC & Authorization

Terbukti di `access-management.rbac.e2e.test.ts` (4/4 PASS):
- Super Admin dapat mengakses seluruh operasi administratif RBAC sesuai kewenangannya.
- HR Manager dengan tambahan permission `roles.manage` (via custom role) dapat membuat/mengubah custom role, namun tetap ditolak `403` saat membaca detail `super-admin` (tanpa `roles.read`), `403 SYSTEM_ROLE_MODIFICATION_FORBIDDEN` saat mencoba mengubah permission `super-admin`, dan `403 CANNOT_ASSIGN_SUPER_ADMIN` saat mencoba menetapkan `super-admin`.
- HR Manager default (`roles.assign` + `users.read`) dapat melakukan assignment role non-Super-Admin (`200`), namun ditolak `403 PERMISSION_DENIED` pada `POST /api/v1/roles`.
- Recruiter (tanpa permission RBAC) ditolak `403` pada seluruh endpoint Access Management; request tanpa autentikasi ditolak `401`.
- Perubahan permission pada role di database langsung tercermin pada `GET /api/v1/users/:userId/effective-permissions` dan langsung mengubah otorisasi request berikutnya menggunakan access token aktif yang sama (OD-03).

---

## 6. Hasil Verifikasi OD-01

Terbukti di `access-management.rbac.e2e.test.ts`:
- Pada `GET /api/v1/roles?page=1&limit=100`, Super Admin (`roles.read`) melihat `super-admin` di `items` dengan total `N`.
- HR Manager (hanya `roles.assign`, tanpa `roles.read`) **tidak melihat `super-admin` di `items`**, dan `meta.total` terbukti tepat `N - 1`.
- Pencarian eksplisit `GET /api/v1/roles?page=1&limit=10&search=super-admin` oleh HR Manager mengembalikan `items: []` dan `meta.total: 0`.

---

## 7. Hasil Last Super Admin Protection, Idempotent Revoke & HR Manager Restriction

Terbukti di `access-management.super-admin.e2e.test.ts` (A, B, C — PASS):
- **Last Super Admin Protection**: Baik `DELETE /api/v1/users/:id/roles/super-admin` maupun `PUT /api/v1/users/:id/roles` dengan `{ roleSlugs: [] }` terhadap satu-satunya Super Admin aktif ditolak dengan `409 LAST_SUPER_ADMIN_PROTECTED`, assignment `super-admin` tetap utuh di PostgreSQL, dan **0** audit log / security event palsu ditulis.
- **Idempotent Revoke**: Revoke pertama mencabut role dan mencatat tepat 1 `USER_ROLE_REVOKED`; revoke kedua mengembalikan `200 OK` no-op tanpa menambah audit log atau security event.
- **HR Manager Restriction**: Upaya HR Manager untuk assign atau revoke `super-admin` ditolak `403 CANNOT_ASSIGN_SUPER_ADMIN` dengan state PostgreSQL 100% tidak berubah.

---

## 8. Hasil Concurrency & Advisory Lock

Terbukti di `access-management.super-admin.e2e.test.ts` (D1 & D2 — PASS):
- **D1 — Deterministic Advisory Lock Barrier (3 `PrismaClient` independen)**:
  - Connection #2 membuka transaksi dan memegang `pg_advisory_xact_lock(1042, 1)` menggunakan `Deferred` barrier.
  - HTTP `DELETE /api/v1/users/:soleSa/roles/super-admin` melalui NestJS app (Connection #1) terblokir menunggu lock.
  - Observer Connection #3 memverifikasi secara deterministik pada `pg_locks` bahwa `locktype = 'advisory' AND granted = false AND classid = 1042 AND objid = 1`.
  - Setelah Connection #2 mencabut Super Admin kedua dan commit, HTTP request pada Connection #1 memperoleh lock, melihat tersisa 1 active Super Admin, dan menolak dengan `409 LAST_SUPER_ADMIN_PROTECTED`. State akhir PostgreSQL: tepat 1 active Super Admin.
- **D2 — Dual Independent NestJS HTTP Apps (2 `PrismaService` pool terpisah)**:
  - Dua request HTTP paralel ke dua instance NestJS terpisah untuk mencabut dua Super Admin terakhir secara bersamaan menghasilkan tepat satu `200 OK` dan satu `409 LAST_SUPER_ADMIN_PROTECTED`. State akhir PostgreSQL: tepat 1 active Super Admin (tidak pernah 0).

---

## 9. Hasil Transaction Rollback & Audit / Security Event Consistency

Terbukti di `access-management.transaction.e2e.test.ts` (5/5 PASS):
- **Assignment sukses (termasuk `super-admin`)**: `user_roles`, `business_audit_logs` (`USER_ROLES_MODIFIED`), dan `security_event_logs` (`PRIVILEGE_ROLE_MODIFIED`, `WARN`) seluruhnya tersimpan konsisten.
- **Assignment gagal (`INACTIVE_ROLE_ASSIGNMENT`, `409`)**: Nol perubahan parsial pada `user_roles`, nol audit log palsu, nol security event palsu.
- **Update permissions custom role**: `role_permissions` dan `ROLE_PERMISSIONS_UPDATED` tersimpan atomik.
- **Revoke `super-admin` sukses (saat ≥ 2 active SA)**: `user_roles`, `USER_ROLE_REVOKED`, dan `PRIVILEGE_ROLE_MODIFIED` konsisten.
- **Simulasi kegagalan di tengah transaksi**:
  - Kegagalan `businessAuditLogger.append` saat `PUT /roles/:roleId/permissions` mengembalikan `500` dan me-rollback penuh `role_permissions` serta `business_audit_logs`.
  - Kegagalan `securityEventLogger.append` saat `PUT /users/:userId/roles` (setelah `user_roles` & `business_audit_logs` tertulis dalam tx yang sama) mengembalikan `500` dan me-rollback penuh `user_roles`, `business_audit_logs`, dan `security_event_logs`.

---

## 10. Hasil HTTP Security Integration

Terbukti di `access-management.security.e2e.test.ts` (4/4 PASS):
- Login session valid bekerja dengan benar; invalid token → `401 INVALID_ACCESS_TOKEN`; revoked session (pasca `/auth/logout`) → `401 SESSION_REVOKED`; expired session → `401 SESSION_EXPIRED`.
- Cookie-authenticated mutation tanpa `Origin`/`X-Requested-With` ditolak `403 CSRF_VALIDATION_FAILED`; dengan header CSRF valid berhasil `201`; Bearer-authenticated mutation exempt CSRF dan berhasil `201`.
- Validasi DTO (UUID invalid, pagination `page=0&limit=101`, unknown body property `isSystem: true`) ditolak `400 VALIDATION_ERROR`.
- Error mapping `400`, `401`, `403`, `404`, dan `409` seluruhnya konsisten.
- `401 ACCOUNT_UNAVAILABLE` (OQ-3C3-01 Opsi A) pada target user `SUSPENDED` terverifikasi tetap terbedakan dari `INVALID_ACCESS_TOKEN`, `SESSION_REVOKED`, dan `SESSION_EXPIRED`.
- Header `Cache-Control: no-store` dan `Pragma: no-cache` terverifikasi hadir pada **semua 12 endpoint**, baik pada response sukses maupun response error.

---

## 11. Ringkasan Command, Exit Code, & PASS / FAIL / SKIP

| Kategori | Command | Exit Code | PASS | FAIL | SKIP |
|---|---|:---:|:---:|:---:|:---:|
| **Stage 3C.3-C PostgreSQL HTTP E2E** | `npx tsx --test --test-concurrency=1 test/e2e/access-management.http.e2e.test.ts test/e2e/access-management.rbac.e2e.test.ts test/e2e/access-management.super-admin.e2e.test.ts test/e2e/access-management.transaction.e2e.test.ts test/e2e/access-management.security.e2e.test.ts` | `0` | **21** | `0` | `0` |
| **Regression (Stage 3B + 3C.2 + 3C.3-B)** | `npx tsx --test --test-concurrency=1 test/integration/postgresql-integration.test.ts test/integration/user-session-postgresql.integration.test.ts test/integration/auth-use-cases-postgresql.integration.test.ts test/e2e/http-authentication-postgresql.e2e.test.ts test/e2e/http-security-pipeline.e2e.test.ts test/presentation/access-management-http.unit.test.ts test/presentation/auth-cookie.helper.unit.test.ts test/presentation/http-foundation.unit.test.ts test/presentation/http-pipe-and-filter.unit.test.ts test/presentation/http-security-guards.unit.test.ts` | `0` | **116** | `0` | `0` |
| **TypeScript Typecheck** | `pnpm run typecheck` (`apps/api`) | `0` | PASS | `0` | `0` |
| **ESLint** | `pnpm run lint` (`apps/api`) | `0` | PASS | `0` | `0` |
| **API Production Build** | `pnpm run build` (`apps/api`) | `0` | PASS | `0` | `0` |

---

## 12. Temuan & Risiko yang Masih Terbuka

1. **OQ-3C3-01 (Diterima sesuai Opsi A pada Stage 3C.3)**:
   `PUT /api/v1/users/:userId/roles` terhadap target user non-active (`SUSPENDED`/`DEACTIVATED`/`DELETED`) mengembalikan `401 ACCOUNT_UNAVAILABLE` karena `AssignUserRolesUseCase` memanggil `targetUser.ensureCanAuthenticate()` dan frozen `GlobalExceptionFilter` memetakan `User*Exception` ke `401 ACCOUNT_UNAVAILABLE`. Frontend/consumer API perlu membedakan `error === 'ACCOUNT_UNAVAILABLE'` pada endpoint admin agar tidak memicu auto-logout admin yang sedang login, atau menjadwalkan revisi terkontrol pada stage mendatang.
2. **Baseline Seed Permissions (`mso_recruitment`)**:
   Pada database development `mso_recruitment` saat ini, tabel `permissions` dan `role_permissions` masih kosong (hanya 5 system roles dari frozen seed Phase 1.2-B). E2E harness membuat canonical test permissions secara terisolasi dan membersihkannya kembali setelah selesai. Saat masuk tahap integrasi frontend/provisioning, seeder canonical 41 permissions (sesuai `docs/RBAC.md` Section 3.C) perlu diaktifkan sesuai jadwal Phase/Stage terkait.
3. **Sequential Execution pada Shared Dev DB**:
   Karena seluruh PostgreSQL E2E suites menggunakan satu database development bersama (`mso_recruitment`) dan `access-management.super-admin.e2e.test.ts` menguji invariant jumlah global active Super Admin, eksekusi multi-file PostgreSQL E2E wajib menggunakan `--test-concurrency=1`.

---

## 13. Bukti Frozen Layers Tidak Berubah

Tidak ada satu pun file di luar `apps/api/test/e2e/access-management*.ts` dan `docs/STAGE-3C.3-C-POSTGRESQL-HTTP-E2E-REPORT.md` yang dimodifikasi pada Stage 3C.3-C. Seluruh layer berikut 100% utuh:
- Domain Stage 2.2, Core Ports, Application Use Cases Stage 2.2
- Infrastructure Stage 3B (Prisma repositories, `PrismaUnitOfWork`, services)
- Authentication & HTTP Security Stage 3C.2 (`AuthController`, `UserSessionsController`, guards, `GlobalExceptionFilter`)
- Access Management HTTP Presentation Stage 3C.3-B (controllers, DTOs, middleware, module)
- Prisma schema, migrations, `.env`, `package.json` / dependencies.

---

*Stage 3C.3-C selesai. Menunggu review dan persetujuan eksplisit Product Owner sebelum melanjutkan ke tahap berikutnya.*
