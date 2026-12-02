# STAGE 3C.5-A — DESIGN: CANONICAL PERMISSIONS, MENU REPOSITORY & GET `/api/v1/auth/me`

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Baseline:** Stage 3C.4-D — User Management PostgreSQL HTTP E2E (`APPROVED`)  
**Stage:** 3C.5-A — Read-Only Audit & Technical Design  
**Mode:** STRICT READ-ONLY AUDIT & DESIGN (Zero source code, schema, migration, seed, `.env`, dependency, database, or Git changes)  
**Date:** 2026-11-24  
**Status:** `DESIGN PROPOSAL — WAITING FOR PRODUCT OWNER APPROVAL BEFORE STAGE 3C.5-B`

---

## 1. Executive Summary

Stage 3C.5 menyelesaikan tiga komponen fondasi terakhir sebelum masuk ke modul bisnis Recruitment (Stage 4A) dan integrasi Frontend (Stage 5A):

1. **Canonical 41 Permissions Seed (`VERIFIED`)**: Katalog resmi 41 canonical permissions dan Role-Permission Matrix untuk 5 system roles sudah terdokumentasi lengkap di `docs/RBAC.md` (Section 3.A–3.B). Saat ini tabel `permissions`, `role_permissions`, `menus`, dan `menu_permissions` pada PostgreSQL `mso_recruitment` berisi **0 baris** (hanya 5 system roles dari frozen seed Phase 1.2-B).
2. **`PrismaMenuRepository` (`VERIFIED`)**: Kontrak port `IMenuRepository` dan tipe `MenuRecord` sudah tersedia di `apps/api/src/application/ports/repositories/access-management.repositories.ts`, dan tabel `menus` + `menu_permissions` sudah ada di `schema.prisma` (migration `20261106095900_init_rbac_schema`) — **zero schema migration dibutuhkan**. Adapter Prisma dan DI token `MENU_REPOSITORY_PORT` belum ada.
3. **`GET /api/v1/auth/me` Integration (`VERIFIED`)**: `GetCurrentUserUseCase` dan DTO `GetCurrentUserQuery` / `GetCurrentUserResult` sudah ada di `apps/api/src/modules/identity-access/application/`, namun belum di-wire di `IdentityAccessModule` dan belum diekspos di `AuthController` (ditunda pada Stage 3C.2-F.1 per keputusan `AUTH-04` menunggu `PrismaMenuRepository`).

Seluruh area yang menyentuh file frozen (`port.tokens.ts`, `persistence.module.ts`, `repositories/index.ts`, `auth.controller.ts`, `identity-access.module.ts`, `prisma/seed.ts`) diidentifikasi secara eksplisit sebagai **additive changes** yang memerlukan persetujuan Product Owner.

---

## 2. Current Repository State

| Komponen | Status Verifikasi | Bukti Aktual |
|---|---|---|
| 5 System Roles di PostgreSQL `mso_recruitment` | `VERIFIED` | `roles = 5` (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`), semuanya `isSystem: true, isActive: true`. |
| Tabel `permissions`, `role_permissions`, `menus`, `menu_permissions` | `VERIFIED` | Seluruhnya `0` rows di `mso_recruitment` (hasil query `SELECT COUNT(*)`). |
| DB Constraints (`20261106095900_init_rbac_schema/migration.sql`) | `VERIFIED` | `permissions_key_key` (UNIQUE), `permissions_resource_action_key` (UNIQUE), `chk_permissions_key_canonical` (`resource <> '' AND resource = lower(trim(resource)) AND action <> '' AND action = lower(trim(action)) AND key = resource || '.' || action`), `chk_menus_no_direct_self_reference`, `ON DELETE SET NULL` pada `menus.parent_id`, `ON DELETE CASCADE` pada junction tables. |
| `apps/api/prisma/seed.ts` | `VERIFIED` | Saat ini hanya men-seed `INITIAL_SYSTEM_ROLES` (5 roles). Belum men-seed `permissions`, `role_permissions`, atau `menus`. |
| `IMenuRepository` & `MenuRecord` | `VERIFIED` | `apps/api/src/application/ports/repositories/access-management.repositories.ts` (L15–25, L102–109). |
| `MENU_REPOSITORY_PORT` & `PrismaMenuRepository` | `VERIFIED` *(belum ada)* | `apps/api/src/infrastructure/di/port.tokens.ts` (L1–20) dan `apps/api/src/infrastructure/repositories/index.ts` (L1–7) belum memiliki menu token/adapter. |
| `GetCurrentUserUseCase` | `VERIFIED` *(ada, belum wired)* | `apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts` (L1–74). Belum terdaftar di `IdentityAccessModule` dan belum diekspos di `AuthController`. |

---

## 3. Canonical 41 Permissions Inventory (`VERIFIED`)

Sumber kebenaran: `docs/RBAC.md` Section 3.A (L48–90). Seluruh 41 keys mematuhi `chk_permissions_key_canonical`, bebas duplikasi, tersebar pada 14 resources:

| # | Resource | Action | Canonical Key | Deskripsi Bisnis |
|:-:|:---|:---|:---|:---|
| 1 | `dashboard` | `read` | `dashboard.read` | Melihat dashboard metrik dan ringkasan KPI |
| 2 | `departments` | `read` | `departments.read` | Melihat daftar dan detail departemen |
| 3 | `departments` | `manage` | `departments.manage` | Membuat, mengubah, dan mengaktifkan/menonaktifkan departemen |
| 4 | `vacancies` | `read` | `vacancies.read` | Melihat daftar dan detail lowongan internal |
| 5 | `vacancies` | `create` | `vacancies.create` | Membuat draft lowongan baru |
| 6 | `vacancies` | `update` | `vacancies.update` | Memperbarui informasi umum lowongan |
| 7 | `vacancies` | `publish` | `vacancies.publish` | Memublikasikan draft lowongan (`DRAFT → PUBLISHED`) |
| 8 | `vacancies` | `unpublish` | `vacancies.unpublish` | Mengembalikan lowongan aktif ke draft (`PUBLISHED → DRAFT`) |
| 9 | `vacancies` | `close` | `vacancies.close` | Menutup lowongan secara manual (`PUBLISHED → CLOSED`) |
| 10 | `vacancies` | `archive` | `vacancies.archive` | Mengarsipkan lowongan yang telah ditutup (`CLOSED → ARCHIVED`) |
| 11 | `candidates` | `read` | `candidates.read` | Melihat daftar dan ringkasan profil kandidat (tanpa PII sensitif) |
| 12 | `candidates` | `read_pii` | `candidates.read_pii` | Mengakses data pribadi sensitif kandidat & unduh CV |
| 13 | `candidates` | `update_email` | `candidates.update_email` | Mengoreksi email kandidat dengan pencatatan audit log |
| 14 | `candidates` | `export` | `candidates.export` | Mengekspor data profil kandidat |
| 15 | `applications` | `read` | `applications.read` | Melihat berkas dan riwayat lamaran masuk |
| 16 | `applications` | `screening` | `applications.screening` | Melakukan screening awal berkas lamaran |
| 17 | `applications` | `assign_recruiter` | `applications.assign_recruiter` | Menugaskan recruiter penanggung jawab lamaran |
| 18 | `applications` | `update_stage` | `applications.update_stage` | Mengubah tahapan seleksi lamaran |
| 19 | `applications` | `reject` | `applications.reject` | Menolak lamaran kandidat (`REJECTED`) |
| 20 | `interviews` | `read` | `interviews.read` | Melihat jadwal dan agenda interview |
| 21 | `interviews` | `schedule` | `interviews.schedule` | Menjadwalkan sesi interview dan menugaskan interviewer |
| 22 | `interviews` | `reschedule` | `interviews.reschedule` | Menjadwalkan ulang waktu/lokasi sesi interview |
| 23 | `interviews` | `cancel` | `interviews.cancel` | Membatalkan sesi interview dengan alasan resmi |
| 24 | `interviews` | `read_feedback` | `interviews.read_feedback` | Melihat lembar penilaian/evaluasi interview |
| 25 | `interviews` | `submit_feedback` | `interviews.submit_feedback` | Mengirimkan lembar penilaian feedback interview |
| 26 | `interviews` | `revise_feedback` | `interviews.revise_feedback` | Mengajukan revisi evaluasi melalui append-only ledger |
| 27 | `reports` | `read` | `reports.read` | Melihat laporan analitik rekrutmen dan funnel konversi |
| 28 | `reports` | `export` | `reports.export` | Mengunduh file laporan rekrutmen |
| 29 | `users` | `read` | `users.read` | Melihat daftar akun pengguna internal |
| 30 | `users` | `manage` | `users.manage` | Membuat dan memperbarui akun pengguna internal |
| 31 | `users` | `deactivate` | `users.deactivate` | Menonaktifkan akun pengguna internal dan mencabut sesi |
| 32 | `users` | `suspend` | `users.suspend` | Membekukan akun pengguna internal atas alasan keamanan |
| 33 | `roles` | `read` | `roles.read` | Melihat daftar role dan pemetaan permission |
| 34 | `roles` | `manage` | `roles.manage` | Mengelola definisi custom roles dan pemetaan permission |
| 35 | `roles` | `assign` | `roles.assign` | Menetapkan atau mencabut role pada akun pengguna internal |
| 36 | `permissions` | `read` | `permissions.read` | Melihat katalog seluruh permission sistem |
| 37 | `menus` | `read` | `menus.read` | Melihat struktur hierarki menu navigasi |
| 38 | `menus` | `manage` | `menus.manage` | Mengatur konfigurasi label, ikon, urutan, dan visibilitas menu |
| 39 | `audit_logs` | `read` | `audit_logs.read` | Membaca riwayat Business Audit Log |
| 40 | `security_logs` | `read` | `security_logs.read` | Membaca riwayat Security Event Log |
| 41 | `system_settings` | `manage` | `system_settings.manage` | Mengatur konfigurasi global sistem |

**Verifikasi Konsistensi dengan Source Code (`VERIFIED`)**: Seluruh permission yang dipakai di Stage 2.2, Stage 3C.2, Stage 3C.3, dan Stage 3C.4 (`permissions.read`, `roles.read`, `roles.manage`, `roles.assign`, `users.read`, `users.manage`, `users.suspend`, `users.deactivate`) 100% ada di dalam katalog 41 permissions di atas. Tidak ada permission baru yang dikarang.

---

## 4. Role-Permission Matrix (`VERIFIED`)

Sumber kebenaran: `docs/RBAC.md` Section 3.B (L104–166). Permission berstatus conditional (`⚠️` / `🔍`) **tetap di-seed ke `role_permissions`** (`INFERRED` dari mekanisme `PermissionsGuard` yang melakukan coarse-grained check sebelum Domain Policy/resource scoping di Use Case):

| System Role | Slug | Total Granted (`role_permissions`) | Daftar Permission |
|---|---|:---:|---|
| **Super Admin** | `super-admin` | **41** | Seluruh 41 canonical permissions. |
| **HR Manager** | `hr-manager` | **30** *(28 ✅ + 2 ⚠️)* | `dashboard.read`, `departments.read`, `departments.manage`, `vacancies.read`, `vacancies.create`, `vacancies.update`, `vacancies.publish`, `vacancies.unpublish`, `vacancies.close`, `vacancies.archive`, `candidates.read`, `candidates.read_pii`, `candidates.update_email`, `candidates.export`, `applications.read`, `applications.screening`, `applications.assign_recruiter`, `applications.update_stage`, `applications.reject`, `interviews.read`, `interviews.schedule`, `interviews.reschedule`, `interviews.cancel`, `interviews.read_feedback`, `interviews.submit_feedback` *(⚠️)*, `reports.read`, `reports.export`, `users.read`, `roles.assign` *(⚠️)*, `audit_logs.read`. |
| **Recruiter** | `recruiter` | **22** *(20 ✅ + 2 ⚠️)* | `dashboard.read`, `departments.read`, `vacancies.read`, `vacancies.create`, `vacancies.update`, `vacancies.publish`, `vacancies.unpublish`, `vacancies.close`, `candidates.read`, `candidates.read_pii`, `candidates.update_email`, `applications.read`, `applications.screening`, `applications.update_stage` *(⚠️)*, `applications.reject`, `interviews.read`, `interviews.schedule`, `interviews.reschedule`, `interviews.cancel`, `interviews.read_feedback`, `interviews.submit_feedback` *(⚠️)*, `reports.read`. |
| **Interviewer** | `interviewer` | **7** *(1 ✅ + 6 🔍)* | `dashboard.read`, `candidates.read` *(🔍)*, `applications.read` *(🔍)*, `interviews.read` *(🔍)*, `interviews.read_feedback` *(🔍)*, `interviews.submit_feedback` *(🔍)*, `interviews.revise_feedback` *(🔍)*. |
| **Management** | `management` | **6** *(6 ✅)* | `dashboard.read`, `departments.read`, `vacancies.read`, `applications.read`, `reports.read`, `reports.export`. |

---

## 5. Permission Seed Strategy (`INFERRED` + `NEEDS OWNER CONFIRMATION`)

### 5.1 Desain Modul Seed Terpisah & Idempotent
Daripada menulis semua logika di satu file besar, pisahkan data & fungsi seed ke modul reusable:
- `apps/api/prisma/seeds/canonical-permissions.seed.ts`: mengekspor `CANONICAL_PERMISSIONS` (41 item), `DEFAULT_ROLE_PERMISSION_MATRIX`, fungsi `seedPermissions(prisma)`, dan `seedRolePermissions(prisma)`.
- `apps/api/prisma/seed.ts`: memanggil `seedRoles()` → `seedPermissions()` → `seedRolePermissions()` secara berurutan.

### 5.2 Aturan Keamanan & Non-Destructive Idempotency
1. **Permissions (`seedPermissions`)**:
   - Gunakan `prisma.permission.upsert({ where: { key }, create: { resource, action, key, description }, update: { description } })`.
   - **NEVER** menjalankan `deleteMany` pada `permissions`. Jika database sudah berisi sebagian permission atau custom permission tambahan, seluruh record eksisting tetap utuh.
2. **Role-Permissions (`seedRolePermissions`)**:
   - **Untuk `super-admin`**: Selalu memastikan seluruh 41 canonical permissions terpasang melalui `createMany({ skipDuplicates: true })` (sejalan dengan invariant bahwa Super Admin tidak boleh kehilangan permission kanoniknya).
   - **Untuk 4 non-Super-Admin system roles (`hr-manager`, `recruiter`, `interviewer`, `management`)** — **`NEEDS OWNER CONFIRMATION` (OQ-3C5-01)**:
     - **Opsi A (Recommended — Seed-If-Empty untuk non-SA, Always-Ensure untuk SA)**: Untuk 4 system roles non-SA, hanya insert default matrix jika `role_permissions` role tersebut saat ini masih `0` baris (`count === 0`), menggunakan `createMany({ skipDuplicates: true })`. Ini menjamin kustomisasi admin via `PUT /api/v1/roles/:roleId/permissions` (termasuk pencabutan permission secara sengaja) **tidak pernah tertimpa** saat seed dijalankan ulang.
     - **Opsi B (Additive `skipDuplicates` untuk semua 5 roles)**: Selalu menambahkan permission default yang belum ada tanpa menghapus permission tambahan (namun akan memulihkan permission default yang pernah dicabut admin).
   - **NEVER** menyentuh custom roles (`isSystem: false`) maupun menghapus `role_permissions` yang sudah ada.
3. **Default Menus Seed (`NEEDS OWNER CONFIRMATION` — OQ-3C5-02)**:
   - Saat ini `menus = 0`. Perlu keputusan PO apakah Stage 3C.5-B juga menyertakan seed awal struktur menu default (mengacu pada `docs/RBAC.md` Section 5) atau membiarkan `menus` kosong terlebih dahulu (diuji dengan fixture khusus pada E2E Stage 3C.5-D).

---

## 6. `PrismaMenuRepository` Design (`VERIFIED` Port + `INFERRED` Algorithm)

### 6.1 Kontrak Port (Frozen — `VERIFIED`)
Lokasi: `apps/api/src/application/ports/repositories/access-management.repositories.ts` (L15–25, L102–109):
- `findAllActive(): Promise<MenuRecord[]>`
- `findAccessibleMenus(permissionKeys: readonly string[]): Promise<MenuRecord[]>`
- `saveHierarchy(menus: readonly MenuRecord[], tx?: ITransactionContext): Promise<void>`

### 6.2 Lokasi Adapter & DI Wiring
- Adapter baru: `apps/api/src/infrastructure/repositories/prisma-menu.repository.ts` (`@Injectable() export class PrismaMenuRepository implements IMenuRepository`).
- Export baru di `apps/api/src/infrastructure/repositories/index.ts`.
- Token DI baru di `apps/api/src/infrastructure/di/port.tokens.ts`:
  ```ts
  export const MENU_REPOSITORY_PORT = Symbol.for('IMenuRepository');
  ```
- Registrasi di `apps/api/src/infrastructure/persistence/persistence.module.ts`: provider `PrismaMenuRepository` + `{ provide: MENU_REPOSITORY_PORT, useExisting: PrismaMenuRepository }` dan export keduanya.

### 6.3 Query & Parent-Child Filtering Strategy (`findAccessibleMenus`)
1. **Query Tunggal Efisien**:
   ```ts
   const rows = await this.prisma.menu.findMany({
     where: { isActive: true, isVisible: true },
     include: {
       menuPermissions: {
         include: { permission: { select: { key: true } } },
       },
     },
     orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }, { id: 'asc' }],
   });
   ```
   *(Menu nonaktif `isActive: false` dan tersembunyi `isVisible: false` langsung dikecualikan pada query SQL. Jika sebuah parent menu nonaktif/tersembunyi, seluruh subtree anak-anaknya yang `parentId` mengacu ke node tersebut ikut dipangkas saat resolusi pohon in-memory sehingga tidak muncul sebagai orphan menu!)*
2. **Evaluasi Direct Access (OR Semantics per `docs/RBAC.md` Section 6)**:
   - Normalisasi input: `permSet = new Set(permissionKeys.map((k) => k.trim().toLowerCase()).filter(Boolean))`.
   - Untuk setiap node menu `m` dengan `keys = m.requiredPermissionKeys`:
     - Jika `keys.length === 0`:
       - Apabila `m.routeName !== null` (menu routable/leaf): `directAccess = true` (terlihat untuk semua authenticated user).
       - Apabila `m.routeName === null` (container/group header tanpa route sendiri): `directAccess = false` (hanya tampil jika memiliki minimal 1 child yang dapat diakses).
     - Jika `keys.length >= 1`:
       - `directAccess = keys.some((k) => permSet.has(k))`.
3. **Bottom-Up Tree Pruning & Cycle Safety**:
   - Bangun `byId` dan `childrenByParentId` hanya dari node yang `isActive && isVisible` (node dengan `parentId !== null` yang parent-nya tidak ada di `byId` berarti parent-nya nonaktif/tersembunyi → **dikecualikan**).
   - Evaluasi rekursif (dengan `visiting` Set untuk proteksi anti-siklus multi-level):
     - Sebuah node `m` **accessible** jika `directAccess(m) === true` **ATAU** memiliki ≥ 1 child yang **accessible**.
   - Kembalikan array flat `MenuRecord[]` yang sudah difilter dengan urutan deterministik (`sortOrder ASC, label ASC, id ASC`) dan `requiredPermissionKeys` terurut alfabetis.
4. **Edge Cases**:
   - **User tanpa role / tanpa permission (`permissionKeys = []`)**: Hanya menerima menu routable aktif+visible yang memiliki `menu_permissions` kosong (jika tidak ada, mengembalikan `[]`).
   - **Menu nonaktif (`isActive = false`) atau `isVisible = false`**: Tidak pernah dikembalikan, termasuk seluruh submenunya.
5. **`findAllActive()`**:
   - Mengembalikan seluruh menu dengan `isActive: true` (termasuk `isVisible: false` untuk keperluan admin menu management) beserta `requiredPermissionKeys` terurut.
6. **`saveHierarchy(menus, tx?)`**:
   - Menggunakan `resolvePrismaClient(this.prisma, tx)`, memvalidasi tidak ada direct self-reference, melakukan upsert node `menus` dan sinkronisasi `menu_permissions` berdasarkan `requiredPermissionKeys` (resolving permission IDs dari `permissions.key`).

---

## 7. `GET /api/v1/auth/me` Integration Design (`VERIFIED`)

### 7.1 Kontrak Use Case Eksisting (Frozen — `VERIFIED`)
`GetCurrentUserUseCase` (`apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts`):
- Input: `GetCurrentUserQuery = { actor: ActorContext }`
- Output: `GetCurrentUserResult`:
  ```ts
  {
    user: { id, email, name, status, lastLoginAt }, // ZERO passwordHash, ZERO tokens
    activeRoles: readonly string[],
    effectivePermissions: readonly string[],
    menus: readonly MenuRecord[],
  }
  ```
- Catatan Audit (`VERIFIED`): `GetCurrentUserUseCase` melakukan pembacaan live dari PostgreSQL (`userRepo.findById` → `user.ensureCanAuthenticate()` → `roleRepo.findActiveRolesByUserId` → `permissionRepo.findByRoleIds` → `menuRepo.findAccessibleMenus`). Tidak ada perubahan yang diperlukan pada `GetCurrentUserUseCase`.

### 7.2 Kontrak HTTP Endpoint
- **Route**: `GET /api/v1/auth/me`
- **Controller**: `AuthController` (`apps/api/src/modules/identity-access/presentation/controllers/auth.controller.ts`) — additive handler `@AuthenticatedOnly() @Get('me') @HttpCode(HttpStatus.OK)` *(lihat OQ-3C5-03 mengenai izin additive edit pada `AuthController`)*.
- **Guards**:
  1. `AccessTokenAuthGuard`: Wajib valid RS256 access token (cookie `access_token` atau Bearer fallback) + live active PostgreSQL session + live `user.ensureCanAuthenticate()`. Gagal → `401` (`UNAUTHORIZED` / `INVALID_ACCESS_TOKEN` / `SESSION_REVOKED` / `SESSION_EXPIRED` / `ACCOUNT_UNAVAILABLE`).
  2. `CsrfOriginGuard`: Exempt (`GET` adalah safe HTTP method).
  3. `PermissionsGuard`: `@AuthenticatedOnly()` — lulus untuk semua user aktif terautentikasi, termasuk user dengan **0 roles / 0 permissions**.
- **No-Store Middleware**: Daftarkan `{ path: 'auth/me', method: RequestMethod.GET }` pada `AuthNoStoreMiddleware` di `IdentityAccessModule.configure()` agar header `Cache-Control: no-store` dan `Pragma: no-cache` selalu hadir pada response `200` maupun `401`.
- **Response (`200 OK`)**: `ApiResponseHelper.ok<GetCurrentUserResult>(result, 'Current user retrieved')`.

---

## 8. Data Flow / Sequence Diagram

```mermaid
sequenceDiagram
  autonumber
  participant C as Client (Web / API)
  participant MW as AuthNoStoreMiddleware
  participant AG as AccessTokenAuthGuard
  participant PG as PermissionsGuard
  participant AC as AuthController
  participant UC as GetCurrentUserUseCase
  participant DB as PostgreSQL (Prisma Repos)

  C->>MW: GET /api/v1/auth/me (Cookie / Bearer)
  MW->>MW: Set Cache-Control: no-store, Pragma: no-cache
  MW->>AG: Next
  AG->>DB: Verify RS256 JWT + live UserSession + live User + ActorContext
  alt Invalid / Revoked / Expired / Inactive
    AG-->>C: 401 ApiErrorResponse (with no-store headers)
  end
  AG->>PG: request.actor attached
  PG->>PG: Check @AuthenticatedOnly() -> ALLOW
  PG->>AC: getCurrentUser(@CurrentActor() actor)
  AC->>UC: execute({ actor })
  UC->>DB: userRepo.findById(actor.userId) + ensureCanAuthenticate()
  UC->>DB: roleRepo.findActiveRolesByUserId(userId)
  UC->>DB: permissionRepo.findByRoleIds(activeRoleIds)
  UC->>DB: menuRepo.findAccessibleMenus(effectivePermissions)
  UC-->>AC: GetCurrentUserResult { user, activeRoles, effectivePermissions, menus }
  AC-->>C: 200 ApiResponseHelper.ok(result, 'Current user retrieved')
```

---

## 9. File Implementation Plan (Tahap 3C.5-B, 3C.5-C, 3C.5-D)

| Substage | File Baru | File Dimodifikasi (Additive Only) |
|---|---|---|
| **3C.5-B** *(Canonical Permissions Seed & `PrismaMenuRepository`)* | 1. `apps/api/prisma/seeds/canonical-permissions.seed.ts`<br>2. *(opsional sesuai OQ-3C5-02)* `apps/api/prisma/seeds/default-menus.seed.ts`<br>3. `apps/api/src/infrastructure/repositories/prisma-menu.repository.ts`<br>4. `apps/api/test/infrastructure/prisma-menu.repository.test.ts` (unit + PG integration) | 1. `apps/api/prisma/seed.ts`<br>2. `apps/api/src/infrastructure/di/port.tokens.ts` (+ `MENU_REPOSITORY_PORT`)<br>3. `apps/api/src/infrastructure/repositories/index.ts`<br>4. `apps/api/src/infrastructure/persistence/persistence.module.ts` |
| **3C.5-C** *(`GET /api/v1/auth/me` Wiring & Unit Tests)* | 1. `apps/api/test/presentation/auth-me.unit.test.ts` | 1. `apps/api/src/modules/identity-access/presentation/controllers/auth.controller.ts` (+ `@Get('me')`)<br>2. `apps/api/src/modules/identity-access/identity-access.module.ts` (+ `GetCurrentUserUseCase` provider/export + `GET auth/me` no-store route) |
| **3C.5-D** *(PostgreSQL-Backed HTTP E2E & Seed Idempotency Verification)* | 1. `apps/api/test/e2e/auth-me-and-rbac-seed-postgresql.e2e.test.ts`<br>2. `docs/STAGE-3C.5-D-POSTGRESQL-HTTP-E2E-REPORT.md` | — (0 file production) |

---

## 10. Test Strategy

1. **Seed Idempotency Tests (3C.5-B / 3C.5-D)**:
   - Verifikasi 41 canonical permissions ter-seed sesuai `chk_permissions_key_canonical` dan count per system role (`41`, `30`, `22`, `7`, `6`).
   - Jalankan seed 2x berturut-turut → zero duplicate, zero error, custom permission & custom role assignments tidak terhapus.
2. **`PrismaMenuRepository` Unit & PostgreSQL Integration Tests (3C.5-B)**:
   - Filtering OR semantics (`menu_permissions` kosong vs ≥ 1 permission).
   - Parent container (`routeName: null`) tampil HANYA jika ada minimal 1 child accessible.
   - Parent nonaktif (`isActive: false`) atau tersembunyi (`isVisible: false`) memangkas seluruh subtree anak-anaknya.
   - Urutan deterministik (`sortOrder ASC, label ASC, id ASC`).
   - User dengan `effectivePermissions = []`.
   - `findAllActive()` dan `saveHierarchy(menus, tx)`.
3. **`GET /api/v1/auth/me` Unit & PostgreSQL HTTP E2E Tests (3C.5-C & 3C.5-D)**:
   - Login sebagai Super Admin, HR Manager, Recruiter, Interviewer, Management, dan user tanpa role → verifikasi profil aman (zero `passwordHash`/token), `activeRoles`, `effectivePermissions` (live DB), dan `menus` terfilter akurat.
   - Live RBAC mutation: tambahkan/cabut role user → request `GET /api/v1/auth/me` berikutnya langsung mencerminkan permissions & menus terbaru tanpa re-login.
   - Invalid/expired/revoked session & suspended/deactivated user → `401` dengan `Cache-Control: no-store` & `Pragma: no-cache`.
   - Regression: pastikan seluruh test Stage 3B, 3C.2, 3C.3, 3C.4, `typecheck`, `lint`, dan `build` tetap hijau.

---

## 11. Dependencies & Risks

| Risiko / Dependency | Dampak | Mitigasi |
|---|---|---|
| Dampak menjalankan seed 41 permissions terhadap E2E test existing (`access-management.*.e2e.test.ts`, `user-management-postgresql.e2e.test.ts`) | **LOW (Aman!)** — `VERIFIED`: Kedua harness E2E existing sudah mengecek `prisma.permission.findUnique({ where: { key } })` dan `prisma.rolePermission.findUnique(...)` sebelum membuat fixture, serta hanya membersihkan record yang benar-benar baru dibuat oleh test run tersebut! | Verifikasi ulang seluruh PostgreSQL E2E existing pada Stage 3C.5-D setelah seed dijalankan. |
| Additive edits pada file frozen (`port.tokens.ts`, `persistence.module.ts`, `auth.controller.ts`, `identity-access.module.ts`, `seed.ts`) | Memerlukan izin eksplisit PO sesuai aturan Stage 3C.5-A. | Seluruh perubahan didokumentasikan sebagai OQ-3C5-03 sebelum 3C.5-B dimulai. |
| `GetCurrentUserUseCase` tidak men-sort `activeRoles` secara eksplisit | Minor (urutan `activeRoles` bergantung pada query repo; `effectivePermissions` sudah `.sort()`). | Pertahankan `GetCurrentUserUseCase` frozen tanpa modifikasi. |

---

## 12. Open Questions / `NEEDS OWNER CONFIRMATION`

| ID | Topik | Opsi | Rekomendasi |
|---|---|---|---|
| **OQ-3C5-01** | Strategi re-run `seedRolePermissions` untuk 4 non-Super-Admin system roles (`hr-manager`, `recruiter`, `interviewer`, `management`) | **Opsi A**: Always-ensure 41 permissions untuk `super-admin`; untuk 4 role lainnya hanya seed default matrix jika role tersebut saat ini memiliki `0` permissions (`seed-if-empty`), agar kustomisasi admin tidak pernah tertimpa.<br>**Opsi B**: Selalu jalankan additive `createMany({ skipDuplicates: true })` untuk semua 5 system roles. | **Opsi A** (paling aman untuk environment yang sudah dikustomisasi admin via `PUT /roles/:id/permissions`). |
| **OQ-3C5-02** | Apakah Stage 3C.5-B juga menyertakan seed awal struktur menu default (sesuai `docs/RBAC.md` Section 5)? | **Opsi A**: Ya, sertakan seed menu default yang idempotent (dan aman terhadap data menu existing) sehingga `GET /api/v1/auth/me` langsung mengembalikan navigasi nyata untuk Frontend Stage 5A.<br>**Opsi B**: Tidak dulu; tabel `menus` dibiarkan kosong dan hanya diuji dengan test fixtures di 3C.5-D. | **Opsi A** (membuka langsung integrasi Frontend sidebar di Stage 5A tanpa tahap seed tambahan). |
| **OQ-3C5-03** | Persetujuan additive changes pada file frozen Stage 3B & 3C.2 | Menyetujui penambahan aditif minimal: `MENU_REPOSITORY_PORT` (`port.tokens.ts`), registrasi `PrismaMenuRepository` (`persistence.module.ts`, `repositories/index.ts`), handler `@Get('me')` (`auth.controller.ts`), wiring `GetCurrentUserUseCase` + route no-store `GET auth/me` (`identity-access.module.ts`), dan perluasan `prisma/seed.ts`. | **Setujui** (seluruhnya murni aditif, zero breaking change, dan memang direncanakan oleh `AUTH-04` Stage 3C.2-F.1). |

---

## 13. Rekomendasi Urutan Eksekusi (3C.5-B → 3C.5-C → 3C.5-D)

1. **Stage 3C.5-B — Canonical 41 Permissions Seed & `PrismaMenuRepository`**:
   - Implementasi `canonical-permissions.seed.ts` (+ `default-menus.seed.ts` jika OQ-3C5-02 = Opsi A), update `seed.ts`, implementasi `PrismaMenuRepository`, registrasi `MENU_REPOSITORY_PORT` di `PersistenceModule`, serta unit & PostgreSQL adapter tests.
2. **Stage 3C.5-C — `GET /api/v1/auth/me` HTTP Integration & Unit Tests**:
   - Wire `GetCurrentUserUseCase` di `IdentityAccessModule`, tambahkan `@AuthenticatedOnly() @Get('me')` di `AuthController`, daftarkan `GET auth/me` pada `AuthNoStoreMiddleware`, dan buat `auth-me.unit.test.ts` + typecheck/lint/build.
3. **Stage 3C.5-D — PostgreSQL-Backed HTTP E2E & Full Regression**:
   - Jalankan E2E penuh untuk seed idempotency + `GET /api/v1/auth/me` (seluruh 5 system roles + zero-role user + live RBAC update + 401/no-store) serta verifikasi regresi penuh Stage 3B, 3C.2, 3C.3, dan 3C.4 terhadap `mso_recruitment`.

---

*Stage 3C.5-A selesai. Menunggu review serta keputusan eksplisit Product Owner atas OQ-3C5-01 s.d. OQ-3C5-03 sebelum memulai Stage 3C.5-B.*
