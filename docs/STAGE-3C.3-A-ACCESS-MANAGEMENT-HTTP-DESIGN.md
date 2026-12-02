# STAGE 3C.3-A — ACCESS MANAGEMENT HTTP PRESENTATION DESIGN & READ-ONLY AUDIT

**Project:** Recruitment Management System (RMS)  
**Stage:** Stage 3C.3 — Access Management HTTP Presentation  
**Substage:** 3C.3-A — Read-Only Audit & API Design  
**Mode:** READ-ONLY AUDIT & DESIGN ONLY (Zero source code, schema, migration, `.env`, dependency, or Git changes)  
**Date:** 2026-11-23  
**Status:** `DESIGN PROPOSAL — WAITING FOR PRODUCT OWNER APPROVAL BEFORE 3C.3-B`

---

## 1. Executive Summary

Audit read-only terhadap source code aktual **Stage 2.2 (Access Management Application Layer)**, **Stage 3B (Infrastructure & Persistence)**, dan **Stage 3C.2 (Authentication & HTTP Security Presentation)** mengonfirmasi bahwa seluruh fondasi backend yang dibutuhkan untuk mengekspos Access Management melalui NestJS HTTP REST API telah tersedia, lengkap, dan ter-wire penuh.

### Temuan Utama Audit

1. **Seluruh 12 Use Case Stage 2.2 ditemukan, utuh, dan sudah ter-wire di `AccessManagementModule`**:
   `apps/api/src/modules/access-management/access-management.module.ts` sudah mendaftarkan factory providers dan exports untuk ke-12 Use Case serta sudah diimpor oleh `AppModule`. Saat ini `AccessManagementModule` belum memiliki `controllers`.
2. **HTTP Security Pipeline global telah siap pakai tanpa modifikasi**:
   `AppModule` sudah menerapkan urutan global guard yang ketat: `AccessTokenAuthGuard` → `CsrfOriginGuard` → `PermissionsGuard`, serta `GlobalExceptionFilter` dan `ActorContextBuilderService`.
3. **Zero permission baru diperlukan**:
   Seluruh 12 Use Case dipetakan secara 1-to-1 ke 5 canonical permissions yang sudah ada di katalog (`permissions.read`, `roles.read`, `roles.manage`, `roles.assign`, `users.read`) menggunakan decorator `@RequirePermissions` dan `@RequireAnyPermission`.
4. **Pemetaan exception di `GlobalExceptionFilter` sudah mencakup seluruh exception Access Management**:
   `PermissionDeniedException`, `SystemRoleModificationException`, `CannotAssignSuperAdminException`, `RoleAssignmentUnauthorizedException`, `EntityNotFoundException`, `DuplicateResourceException`, `RoleInUseException`, `InactiveRoleAssignmentException`, `LastSuperAdminProtectedException`, dan `InvalidRoleInputException` seluruhnya sudah memiliki HTTP status mapping.
5. **Temuan Penting pada Frozen Layer (Didokumentasikan Tanpa Modifikasi)**:
   - `AssignUserRolesUseCase` memanggil `targetUser.ensureCanAuthenticate()`. Apabila **target user** berstatus `SUSPENDED`, `DEACTIVATED`, `PENDING_VERIFICATION`, atau `DELETED`, exception yang dilempar (`User*Exception`) saat ini dipetakan oleh `GlobalExceptionFilter` (Decision E3) menjadi **HTTP `401 ACCOUNT_UNAVAILABLE`** — bukan `409`/`422`. Hal ini berpotensi membuat client/frontend salah mengira sesi admin yang sedang login telah expired. Dicatat pada Bagian 12 sebagai **Risk & Open Question (OQ-3C3-01)**.
   - `ListRolesUseCase` menggunakan kontrak `skip`/`take`, sedangkan `ApiResponseHelper.paginated()` menggunakan `page`/`limit`. Controller perlu melakukan konversi deterministik `skip = (page - 1) * limit` dan `take = limit`.
   - `GetUserRolesUseCase` memiliki default `includeInactive = true` (OD-04), sedangkan `ListRolesUseCase` memiliki default `includeInactive = false`. Query parser Zod harus mem-parsing string boolean secara eksplisit (`'true' | 'false'`), bukan `z.coerce.boolean()`.
6. **Usulan Desain API**:
   **12 REST endpoints** yang dipetakan **1-to-1** dengan 12 Use Case Stage 2.2, dikelompokkan ke dalam **3 controller** di bawah `AccessManagementModule` (`PermissionsController`, `RolesController`, `UserAccessController`) tanpa konflik routing dengan `AuthController` dan `UserSessionsController` di `IdentityAccessModule`.

---

## 2. Current Architecture Audit

### 2.1 Request Lifecycle & Global HTTP Pipeline (Actual Implementation)

Berdasarkan pemeriksaan langsung terhadap `apps/api/src/main.ts`, `apps/api/src/common/http/configure-http-app.ts`, dan `apps/api/src/app.module.ts`:

```text
HTTP Request
  │
  ▼
[Express Middleware — apps/api/src/common/http/configure-http-app.ts]
  - trust proxy: 'loopback', disable('x-powered-by')
  - cookieParser()
  - Security headers: X-Content-Type-Options: nosniff, X-Frame-Options: DENY,
                      Referrer-Policy: no-referrer, X-DNS-Prefetch-Control: off
  - CORS explicit allowlist (CORS_ORIGIN, wildcard '*' stripped, credentials: true)
  - Global route prefix: /api/v1
  │
  ▼
[APP_GUARD #1 — AccessTokenAuthGuard]
  - Menghapus request.actor & request.authSource di awal (anti-spoofing)
  - @Public() -> bypass
  - Token precedence: HttpOnly cookie `access_token` (prioritas utama; invalid -> 401 tanpa fallback)
                      -> fallback `Authorization: Bearer <jwt>` hanya bila cookie tidak ada
  - Verifikasi RS256 -> cek session aktif di DB -> cek user.ensureCanAuthenticate()
  - ActorContextBuilderService.build(user, session.id):
      * IRoleRepository.findRolesByUserId(user.id) -> filter activeRoles via RoleAssignmentAggregate
      * IPermissionRepository.findByRoleIds(activeRoleIds) -> deduplikasi & sort
      * Object.freeze({ userId, sessionId, activeRoles, effectivePermissions })
  - Menetapkan request.actor & request.authSource ('cookie' | 'bearer')
  │
  ▼
[APP_GUARD #2 — CsrfOriginGuard]
  - Safe methods (GET, HEAD, OPTIONS) -> exempt
  - Cookie-authenticated mutations (POST, PATCH, PUT, DELETE) -> WAJIB:
      * Header `Origin` cocok dengan allowlist `CORS_ORIGIN`
      * Header `X-Requested-With: XMLHttpRequest`
  - Bearer-authenticated mutations (tanpa @RequireCookieCsrf) -> exempt
  │
  ▼
[APP_GUARD #3 — PermissionsGuard]
  - @Public() -> bypass
  - @RequirePermissions(...keys) -> wajib memiliki SEMUA permission (AND)
  - @RequireAnyPermission(...keys) -> wajib memiliki MINIMAL SATU permission (OR)
  - @AuthenticatedOnly() -> lulus bila actor valid
  - Tanpa metadata akses -> Default-Deny: 403 ACCESS_POLICY_NOT_DECLARED
  │
  ▼
[Route-Level Pipe — ZodValidationPipe]
  - Validasi @Param, @Query, @Body menggunakan schema Zod
  - Gagal -> 400 BadRequestException({ code: 'VALIDATION_ERROR', message, errors })
  │
  ▼
[Access Management Controller]
  - Ekstrak @CurrentActor() & @RequestMetadata()
  - Delegasi murni ke Use Case Stage 2.2
  - Bentuk response via ApiResponseHelper.ok / created / paginated
  │
  ▼
[APP_FILTER — GlobalExceptionFilter]
  - Memetakan seluruh Domain, Application, Infrastructure, Zod, dan HttpException
    ke ApiErrorResponse standar (@repo/shared-types) tanpa membocorkan stack trace / SQL
```

### 2.2 Audit Komponen HTTP Presentation Eksisting

| Komponen | Lokasi Aktual | Status & Pola Penggunaan untuk Stage 3C.3 |
|---|---|---|
| `AuthenticatedRequest` | `apps/api/src/common/http/types/authenticated-request.interface.ts` | Menyediakan `actor?: ActorContext`, `authSource?: 'cookie' \| 'bearer'`, `cookies`. Tidak perlu diakses langsung oleh controller Access Management karena tersedia decorator `@CurrentActor()`. |
| `ActorContext` | `apps/api/src/application/ports/common/actor-context.port.ts` | `{ userId, sessionId, activeRoles, effectivePermissions }` (frozen). Dibangun fresh dari PostgreSQL pada setiap request oleh `ActorContextBuilderService`. |
| Access Decorators | `apps/api/src/common/http/decorators/access.decorators.ts` | `@Public()`, `@AuthenticatedOnly()`, `@RequirePermissions(...keys)`, `@RequireAnyPermission(...keys)`, `@RequireCookieCsrf()`. Memvalidasi format kanonik `/^[a-z0-9_-]+\.[a-z0-9_-]+$/` saat bootstrap. |
| `@CurrentActor()` | `apps/api/src/common/http/decorators/request.decorators.ts` | Mengekstrak `request.actor`; fail-closed dengan `401 UnauthorizedException` bila tidak ada. |
| `@RequestMetadata()` | `apps/api/src/common/http/decorators/request.decorators.ts` | Mengekstrak `{ ipAddress: string \| null, userAgent: string \| null }` untuk kebutuhan audit log & security event. |
| `ApiResponseHelper` | `apps/api/src/common/http/helpers/api-response.helper.ts` | `ok<T>(data, message?)`, `created<T>(data, message?)`, `paginated<T>({ items, page, limit, total, message? })`. Mematuhi kontrak `@repo/shared-types`. |
| `ZodValidationPipe` | `apps/api/src/common/http/pipes/zod-validation.pipe.ts` | Digunakan per-parameter (`@Param`, `@Query`, `@Body`) dengan `new ZodValidationPipe(Schema)`. Mengembalikan data hasil parse/transformasi Zod. |
| `GlobalExceptionFilter` | `apps/api/src/common/http/filters/global-exception.filter.ts` | Terdaftar sebagai `APP_FILTER` di `AppModule`. Memetakan seluruh exception Access Management ke `400`/`403`/`404`/`409`/`500`/`503`. |
| Existing Controllers | `HealthController` (`health`), `AuthController` (`auth`), `UserSessionsController` (`users`) | Referensi pola: `@Inject(UseCase)` di constructor, `ZodValidationPipe` pada `@Param`/`@Body`, `@HttpCode(...)` eksplisit, return `Promise<ApiResponse<...>>`. |

---

## 3. Inventory 12 Use Cases (Stage 2.2)

Seluruh 12 Use Case berada di `apps/api/src/modules/access-management/application/use-cases/` dan seluruh DTO kontrak berada di `apps/api/src/modules/access-management/application/dtos/access-management.dtos.ts`.

### 3.1 Ringkasan 12 Use Cases

| No | Class & Lokasi File | Tanggung Jawab | Input (Command/Query) | Output (Return Type) | ActorContext? | Permission / Authz Requirement | Repository / Ports | Transaction & Locking | Exceptions |
|:-:|:---|:---|:---|:---|:-:|:---|:---|:---|:---|
| 1 | **`ListPermissionsUseCase`** (`use-cases/list-permissions.use-case.ts`) | Mengambil katalog canonical permissions, opsional difilter per `resource`, diurutkan alfabetis berdasarkan `key`. | `ListPermissionsQuery`: `{ actor, resource? }` | `Promise<ListPermissionsResult>`: `{ items: PermissionDto[] }` | Ya | `permissions.read` | `IPermissionRepository` | Tidak (read-only) | `PermissionDeniedException` |
| 2 | **`ListRolesUseCase`** (`use-cases/list-roles.use-case.ts`) | Daftar & pencarian role dengan paginasi (`skip`/`take`, default `take=20`, max `100`) dan filter (`includeInactive` default `false`, `isSystem`, `search`). | `ListRolesQuery`: `{ actor, includeInactive?, isSystem?, search?, skip?, take? }` | `Promise<PaginatedResult<RoleSummaryDto>>`: `{ items, totalCount }` | Ya | `roles.read` **OR** `roles.assign`. *(OD-01: tanpa `roles.read`, `excludeSlugs: ['super-admin']` diterapkan di repository)* | `IRoleRepository` | Tidak (read-only) | `PermissionDeniedException` |
| 3 | **`GetRoleDetailUseCase`** (`use-cases/get-role-detail.use-case.ts`) | Mengambil detail satu role beserta daftar canonical permissions terurut dari `IPermissionRepository`. | `GetRoleDetailQuery`: `{ actor, roleId }` | `Promise<RoleDetailResult>` (`RoleSummaryDto & { permissions: PermissionDto[] }`) | Ya | `roles.read` | `IRoleRepository`, `IPermissionRepository` | Tidak (read-only) | `PermissionDeniedException`, `EntityNotFoundException` |
| 4 | **`CreateCustomRoleUseCase`** (`use-cases/create-custom-role.use-case.ts`) | Membuat custom role baru (`isSystem=false`, `isActive=true`) beserta mapping canonical permissions awal dan mencatat audit `ROLE_CREATED`. | `CreateCustomRoleCommand`: `{ actor, name, slug, description: string \| null, permissionKeys: string[], ipAddress?, userAgent? }` | `Promise<RoleDetailResult>` | Ya | `roles.manage` | `IUnitOfWork`, `IRoleRepository`, `IPermissionRepository`, `IBusinessAuditLogRepository`, `IIdGenerator`, `IClockPort` | Ya (`unitOfWork.execute`) — cek slug unik, resolve permissions, `save`, `syncRolePermissions`, `audit.append` | `PermissionDeniedException`, `InvalidRoleInputException`, `DuplicateResourceException` (`DUPLICATE_ROLE_SLUG`), `EntityNotFoundException` (`Permission`) |
| 5 | **`UpdateCustomRoleUseCase`** (`use-cases/update-custom-role.use-case.ts`) | Memperbarui `name` dan `description` custom role. No-op (tanpa save/audit) jika tidak ada perubahan state. | `UpdateCustomRoleCommand`: `{ actor, roleId, name, description: string \| null, ipAddress?, userAgent? }` | `Promise<RoleDetailResult>` | Ya | `roles.manage` | `IUnitOfWork`, `IRoleRepository`, `IPermissionRepository`, `IBusinessAuditLogRepository`, `IClockPort` | Ya (`unitOfWork.execute`) + `findByIdForUpdate` (`FOR UPDATE`). Audit `ROLE_UPDATED` hanya jika berubah. | `PermissionDeniedException`, `InvalidRoleInputException`, `EntityNotFoundException`, `SystemRoleModificationException` |
| 6 | **`DeactivateCustomRoleUseCase`** (`use-cases/deactivate-custom-role.use-case.ts`) | Menonaktifkan custom role secara idempoten (OD-02). Jika sudah nonaktif, return sukses tanpa save/audit duplikat. | `DeactivateCustomRoleCommand`: `{ actor, roleId, reason?: string \| null, ipAddress?, userAgent? }` | `Promise<DeactivateCustomRoleResult>`: `{ roleId, slug, isActive: false, updatedAt }` | Ya | `roles.manage` | `IUnitOfWork`, `IRoleRepository`, `IBusinessAuditLogRepository`, `IClockPort` | Ya (`unitOfWork.execute`) + `findByIdForUpdate` (`FOR UPDATE`). Audit `ROLE_DEACTIVATED` hanya saat transisi aktif → nonaktif. | `PermissionDeniedException`, `EntityNotFoundException`, `SystemRoleModificationException` |
| 7 | **`DeleteCustomRoleUseCase`** (`use-cases/delete-custom-role.use-case.ts`) | Menghapus custom role yang tidak digunakan oleh user mana pun (termasuk user nonaktif) untuk mencegah silent cascade delete. | `DeleteCustomRoleCommand`: `{ actor, roleId, ipAddress?, userAgent? }` | `Promise<DeleteCustomRoleResult>`: `{ deletedRoleId, slug }` | Ya | `roles.manage` | `IUnitOfWork`, `IRoleRepository`, `IBusinessAuditLogRepository` | Ya (`unitOfWork.execute`) + `findByIdForUpdate` (`FOR UPDATE`) + `countUsersByRoleId`. Audit `ROLE_DELETED`. | `PermissionDeniedException`, `EntityNotFoundException`, `SystemRoleModificationException`, `RoleInUseException` |
| 8 | **`UpdateRolePermissionsUseCase`** (`use-cases/update-role-permissions.use-case.ts`) | Mengganti/menyinkronkan (replace-all) canonical permissions untuk custom role atau non-Super-Admin system role. No-op jika set permission identik. | `UpdateRolePermissionsCommand`: `{ actor, roleId, permissionKeys: string[], ipAddress?, userAgent? }` | `Promise<RoleDetailResult>` | Ya | `roles.manage` | `IUnitOfWork`, `IRoleRepository`, `IPermissionRepository`, `IBusinessAuditLogRepository`, `IClockPort` | Ya (`unitOfWork.execute`) + `findByIdForUpdate` (`FOR UPDATE`). Audit `ROLE_PERMISSIONS_UPDATED` hanya jika berubah. | `PermissionDeniedException`, `InvalidRoleInputException`, `EntityNotFoundException` (`Role`/`Permission`), `SystemRoleModificationException` (`super-admin`) |
| 9 | **`GetUserRolesUseCase`** (`use-cases/get-user-roles.use-case.ts`) | Mengambil daftar role yang terpasang pada target user (urut berdasarkan `slug`). Default menyertakan role nonaktif kecuali `includeInactive === false` (OD-04). | `GetUserRolesQuery`: `{ actor, targetUserId, includeInactive? }` | `Promise<UserRolesResult>`: `{ userId, roles: RoleSummaryDto[] }` | Ya | `roles.read` **OR** `roles.assign` **OR** `users.read` | `IUserRepository`, `IRoleRepository` | Tidak (read-only) | `PermissionDeniedException`, `EntityNotFoundException` (`User`) |
| 10 | **`GetUserEffectivePermissionsUseCase`** (`use-cases/get-user-effective-permissions.use-case.ts`) | Menghitung union matematis canonical permissions dari seluruh active roles milik target user melalui `IPermissionRepository`. | `GetUserEffectivePermissionsQuery`: `{ actor, targetUserId }` | `Promise<UserEffectivePermissionsResult>`: `{ userId, activeRoleSlugs: string[], effectivePermissions: string[] }` | Ya | `roles.read` **OR** `users.read` | `IUserRepository`, `IRoleRepository`, `IPermissionRepository` | Tidak (read-only) | `PermissionDeniedException`, `EntityNotFoundException` (`User`) |
| 11 | **`AssignUserRolesUseCase`** (`use-cases/assign-user-roles.use-case.ts`) | Mengganti seluruh role assignment user (`user_roles`, replace-all semantics). Menegakkan `RoleAssignmentPolicy` dan Last Active Super Admin Protection. No-op jika set role identik. | `AssignUserRolesCommand`: `{ actor, targetUserId, roleSlugs: string[], ipAddress?, userAgent? }` | `Promise<UserRolesResult>`: `{ userId, roles: RoleSummaryDto[] }` | Ya | `roles.assign` + `RoleAssignmentPolicy` (`super-admin` atau `hr-manager`; HRM dilarang menambah/mencabut `super-admin`) | `IUnitOfWork`, `IUserRepository`, `IRoleRepository`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository` | Ya (`unitOfWork.execute`): (1) Advisory lock `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` (`1042, 1`) → (2) User `FOR UPDATE` → (3) Read current roles → (4) Target roles `FOR SHARE` (`ORDER BY id ASC`). Audit `USER_ROLES_MODIFIED` + Security Event `PRIVILEGE_ROLE_MODIFIED` bila status `super-admin` berubah. | `PermissionDeniedException`, `InvalidRoleInputException`, `EntityNotFoundException` (`User`/`Role`), `User*Exception` (dari `targetUser.ensureCanAuthenticate()`), `InactiveRoleAssignmentException`, `RoleAssignmentUnauthorizedException`, `CannotAssignSuperAdminException`, `LastSuperAdminProtectedException` |
| 12 | **`RevokeUserRoleUseCase`** (`use-cases/revoke-user-role.use-case.ts`) | Mencabut satu role dari target user secara idempoten (missing assignment → no-op tanpa audit/security event). Menegakkan `RoleAssignmentPolicy` dan Last Active Super Admin Protection. | `RevokeUserRoleCommand`: `{ actor, targetUserId, roleSlug, ipAddress?, userAgent? }` | `Promise<UserRolesResult>`: `{ userId, roles: RoleSummaryDto[] }` | Ya | `roles.assign` + `RoleAssignmentPolicy` (`super-admin` atau `hr-manager`; HRM dilarang mencabut `super-admin`) | `IUnitOfWork`, `IUserRepository`, `IRoleRepository`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository` | Ya (`unitOfWork.execute`): (1) Advisory lock (hanya jika `roleSlug === 'super-admin'`) → (2) User `FOR UPDATE` → (3) Read current roles → (4) Target role `FOR SHARE`. Audit `USER_ROLE_REVOKED` + Security Event `PRIVILEGE_ROLE_MODIFIED` bila `super-admin` dicabut. | `PermissionDeniedException`, `InvalidRoleInputException`, `EntityNotFoundException` (`User`/`Role`), `RoleAssignmentUnauthorizedException`, `CannotAssignSuperAdminException`, `LastSuperAdminProtectedException` |

### 3.2 Aturan Bisnis Stage 2.2 yang Wajib Dipertahankan (Frozen Invariants)

1. **System Role Protection**: 5 system roles (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`) tidak boleh diubah nama/deskripsi (`UpdateCustomRoleUseCase`), tidak boleh dinonaktifkan (`DeactivateCustomRoleUseCase`), dan tidak boleh dihapus (`DeleteCustomRoleUseCase`).
2. **Super Admin Permission Protection**: `UpdateRolePermissionsUseCase` mengizinkan perubahan permission pada custom role dan non-Super-Admin system roles, tetapi **melarang mutlak** modifikasi/pencabutan permission pada `super-admin`.
3. **Role-in-Use Protection**: `DeleteCustomRoleUseCase` menolak penghapusan jika `countUsersByRoleId > 0` (termasuk user nonaktif).
4. **Inactive Role Assignment Protection**: `AssignUserRolesUseCase` menolak assignment role dengan `isActive === false` (`InactiveRoleAssignmentException`).
5. **Hierarchical Authority (`RoleAssignmentPolicy`)**: Hanya actor dengan active role `super-admin` atau `hr-manager` yang dapat meng-assign/revoke role; `hr-manager` dilarang menambah atau mencabut `super-admin` (`CannotAssignSuperAdminException`).
6. **Last Active Super Admin Protection**: `AssignUserRolesUseCase` dan `RevokeUserRoleUseCase` melarang pencabutan `super-admin` dari satu-satunya user `ACTIVE` yang memiliki `super-admin` (`LastSuperAdminProtectedException`), diserialisasi dengan PostgreSQL transaction-scoped advisory lock `(1042, 1)`.
7. **OD-01 Scoping pada `ListRolesUseCase`**: Caller yang hanya memiliki `roles.assign` (tanpa `roles.read`, seperti HR Manager) tidak pernah melihat role `super-admin` dalam daftar maupun `totalCount`.
8. **Idempotency & Audit Accuracy**: Operasi no-op pada `UpdateCustomRole`, `DeactivateCustomRole`, `UpdateRolePermissions`, `AssignUserRoles`, dan `RevokeUserRole` tidak menulis mutasi DB maupun audit log/security event duplikat.
9. **OD-03 Live Permission Evaluation**: Perubahan role/permission tidak mencabut sesi user karena `ActorContextBuilderService` mengevaluasi active roles & permissions langsung dari PostgreSQL pada setiap request.

---

## 4. Permission Mapping

### 4.1 Pemetaan Decorator HTTP vs Use Case Guard (1-to-1 Verification)

Setiap endpoint wajib mendeklarasikan decorator akses secara eksplisit agar lolos `PermissionsGuard` (default-deny). Tidak ada permission baru yang dibuat.

| No | Endpoint Proposal | Use Case | HTTP Decorator (`PermissionsGuard`) | Internal Check di Use Case | Super Admin | HR Manager | Recruiter / Interviewer / Management | Catatan Kebijakan Khusus |
|:-:|:---|:---|:---|:---|:-:|:---:|:-:|:---|
| 1 | `GET /api/v1/permissions` | `ListPermissionsUseCase` | `@RequirePermissions('permissions.read')` | `effectivePermissions.includes('permissions.read')` | ✅ | ❌ | ❌ | Katalog read-only 41 canonical permissions. |
| 2 | `GET /api/v1/roles` | `ListRolesUseCase` | `@RequireAnyPermission('roles.read', 'roles.assign')` | `has('roles.read') \|\| has('roles.assign')` | ✅ | ⚠️ (OD-01) | ❌ | HR Manager hanya melihat non-`super-admin` (difilter di Use Case & Repo). |
| 3 | `GET /api/v1/roles/:roleId` | `GetRoleDetailUseCase` | `@RequirePermissions('roles.read')` | `effectivePermissions.includes('roles.read')` | ✅ | ❌ | ❌ | HR Manager tidak punya `roles.read` secara default → ditolak `403`. |
| 4 | `POST /api/v1/roles` | `CreateCustomRoleUseCase` | `@RequirePermissions('roles.manage')` | `effectivePermissions.includes('roles.manage')` | ✅ | ❌ | ❌ | `isSystem` selalu dipaksa `false` di Use Case. |
| 5 | `PATCH /api/v1/roles/:roleId` | `UpdateCustomRoleUseCase` | `@RequirePermissions('roles.manage')` | `effectivePermissions.includes('roles.manage')` | ✅ | ❌ | ❌ | System role ditolak `403 SYSTEM_ROLE_MODIFICATION_FORBIDDEN`. |
| 6 | `POST /api/v1/roles/:roleId/deactivate` | `DeactivateCustomRoleUseCase` | `@RequirePermissions('roles.manage')` | `effectivePermissions.includes('roles.manage')` | ✅ | ❌ | ❌ | System role ditolak `403 SYSTEM_ROLE_MODIFICATION_FORBIDDEN`. |
| 7 | `DELETE /api/v1/roles/:roleId` | `DeleteCustomRoleUseCase` | `@RequirePermissions('roles.manage')` | `effectivePermissions.includes('roles.manage')` | ✅ | ❌ | ❌ | System role → `403`; role masih dipakai user → `409 ROLE_IN_USE`. |
| 8 | `PUT /api/v1/roles/:roleId/permissions` | `UpdateRolePermissionsUseCase` | `@RequirePermissions('roles.manage')` | `effectivePermissions.includes('roles.manage')` | ✅ | ❌ | ❌ | `super-admin` → `403 SYSTEM_ROLE_MODIFICATION_FORBIDDEN`. |
| 9 | `GET /api/v1/users/:userId/roles` | `GetUserRolesUseCase` | `@RequireAnyPermission('roles.read', 'roles.assign', 'users.read')` | `has('roles.read') \|\| has('roles.assign') \|\| has('users.read')` | ✅ | ✅ | ❌ | HR Manager punya `roles.assign` & `users.read`. |
| 10 | `GET /api/v1/users/:userId/effective-permissions` | `GetUserEffectivePermissionsUseCase` | `@RequireAnyPermission('roles.read', 'users.read')` | `has('roles.read') \|\| has('users.read')` | ✅ | ✅ | ❌ | HR Manager punya `users.read`. |
| 11 | `PUT /api/v1/users/:userId/roles` | `AssignUserRolesUseCase` | `@RequirePermissions('roles.assign')` | `effectivePermissions.includes('roles.assign')` + `RoleAssignmentPolicy` | ✅ | ⚠️ | ❌ | HRM dilarang assign/revoke `super-admin` (`403 CANNOT_ASSIGN_SUPER_ADMIN`); custom role dengan `roles.assign` tanpa slug SA/HRM ditolak `403 ROLE_ASSIGNMENT_UNAUTHORIZED`. |
| 12 | `DELETE /api/v1/users/:userId/roles/:roleSlug` | `RevokeUserRoleUseCase` | `@RequirePermissions('roles.assign')` | `effectivePermissions.includes('roles.assign')` + `RoleAssignmentPolicy` | ✅ | ⚠️ | ❌ | HRM dilarang revoke `super-admin` (`403 CANNOT_ASSIGN_SUPER_ADMIN`); Last Active Super Admin → `409 LAST_SUPER_ADMIN_PROTECTED`. |

### 4.2 Verifikasi Ketidaksesuaian Permission (Audit Result)

- **Tidak ditemukan ketidaksesuaian** antara permission yang diperiksa oleh ke-12 Use Case aktual dengan `docs/RBAC.md` maupun dengan kemampuan `PermissionsGuard` (`@RequirePermissions` dan `@RequireAnyPermission`).
- **Catatan Penting pada `PermissionsGuard` vs Use Case**:
  - Ketika `@RequireAnyPermission('roles.read', 'roles.assign')` menolak caller, `PermissionsGuard` melempar `PermissionDeniedException('roles.read | roles.assign')` (`403 PERMISSION_DENIED`), sedangkan bila dipanggil langsung di Use Case, pesan error-nya adalah `roles.read`. Kedua status code (`403`) dan error code (`PERMISSION_DENIED`) identik.
  - Pemeriksaan hierarki (`RoleAssignmentPolicy`) dan scoping OD-01 **tidak boleh** diduplikasi di Guard/Controller; keduanya tetap menjadi tanggung jawab eksklusif Use Case & Domain Policy.

---

## 5. REST API Endpoint Matrix

Semua endpoint berada di bawah global prefix `/api/v1` (dikonfigurasi di `configure-http-app.ts`).

### 5.1 Ringkasan 12 Endpoints (3 Controllers)

| No | Controller | Method | URL | Tujuan | Use Case | Required Permission | Success Status |
|:-:|:---|:---|:---|:---|:---|:---|:-:|
| 1 | `PermissionsController` | `GET` | `/api/v1/permissions` | Daftar katalog canonical permissions (opsional filter `resource`) | `ListPermissionsUseCase` | `permissions.read` | `200 OK` |
| 2 | `RolesController` | `GET` | `/api/v1/roles` | Daftar & pencarian roles dengan paginasi dan filter | `ListRolesUseCase` | `roles.read` OR `roles.assign` | `200 OK` |
| 3 | `RolesController` | `GET` | `/api/v1/roles/:roleId` | Detail role beserta daftar canonical permissions-nya | `GetRoleDetailUseCase` | `roles.read` | `200 OK` |
| 4 | `RolesController` | `POST` | `/api/v1/roles` | Membuat custom role baru beserta permission awal | `CreateCustomRoleUseCase` | `roles.manage` | `201 Created` |
| 5 | `RolesController` | `PATCH` | `/api/v1/roles/:roleId` | Memperbarui metadata (`name`, `description`) custom role | `UpdateCustomRoleUseCase` | `roles.manage` | `200 OK` |
| 6 | `RolesController` | `POST` | `/api/v1/roles/:roleId/deactivate` | Menonaktifkan custom role secara idempoten | `DeactivateCustomRoleUseCase` | `roles.manage` | `200 OK` |
| 7 | `RolesController` | `DELETE` | `/api/v1/roles/:roleId` | Menghapus custom role yang tidak sedang digunakan | `DeleteCustomRoleUseCase` | `roles.manage` | `200 OK` |
| 8 | `RolesController` | `PUT` | `/api/v1/roles/:roleId/permissions` | Mengganti seluruh canonical permissions milik sebuah role | `UpdateRolePermissionsUseCase` | `roles.manage` | `200 OK` |
| 9 | `UserAccessController` | `GET` | `/api/v1/users/:userId/roles` | Melihat daftar role yang ditetapkan pada user internal | `GetUserRolesUseCase` | `roles.read` OR `roles.assign` OR `users.read` | `200 OK` |
| 10 | `UserAccessController` | `GET` | `/api/v1/users/:userId/effective-permissions` | Melihat active roles & union effective permissions milik user | `GetUserEffectivePermissionsUseCase` | `roles.read` OR `users.read` | `200 OK` |
| 11 | `UserAccessController` | `PUT` | `/api/v1/users/:userId/roles` | Mengganti seluruh role assignment user (replace-all) | `AssignUserRolesUseCase` | `roles.assign` | `200 OK` |
| 12 | `UserAccessController` | `DELETE` | `/api/v1/users/:userId/roles/:roleSlug` | Mencabut satu role dari user secara idempoten | `RevokeUserRoleUseCase` | `roles.assign` | `200 OK` |

### 5.2 Spesifikasi Detail Per Endpoint

#### 1. `GET /api/v1/permissions`
- **Use Case**: `ListPermissionsUseCase.execute({ actor, resource: query.resource })`
- **Permission**: `@RequirePermissions('permissions.read')`
- **Path Params**: —
- **Query Params**: `resource?: string` (opsional, lowercase resource name, mis. `roles`, `vacancies`)
- **Request Body**: —
- **Response (`200 OK`)**: `ApiResponseHelper.ok<ListPermissionsResult>(result, 'Permissions retrieved')` → `data: { items: PermissionDto[] }`
- **Possible Errors**: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` / `INVALID_ACCESS_TOKEN` / `SESSION_*` / `ACCOUNT_UNAVAILABLE`, `403 PERMISSION_DENIED`.

#### 2. `GET /api/v1/roles`
- **Use Case**: `ListRolesUseCase.execute({ actor, includeInactive: query.includeInactive, isSystem: query.isSystem, search: query.search, skip: (query.page - 1) * query.limit, take: query.limit })`
- **Permission**: `@RequireAnyPermission('roles.read', 'roles.assign')`
- **Path Params**: —
- **Query Params**:
  - `page?: number` (default `1`, integer ≥ `1`)
  - `limit?: number` (default `20`, integer `1..100`)
  - `includeInactive?: boolean` (string `'true' | 'false'`, default `false`)
  - `isSystem?: boolean` (string `'true' | 'false'`, opsional)
  - `search?: string` (opsional, max 100 karakter)
- **Request Body**: —
- **Response (`200 OK`)**: `ApiResponseHelper.paginated<RoleSummaryDto>({ items: result.items, page: query.page, limit: query.limit, total: result.totalCount, message: 'Roles retrieved' })` → `data: { items: RoleSummaryDto[], meta: PaginationMeta }`
- **Possible Errors**: `400 VALIDATION_ERROR`, `401`, `403 PERMISSION_DENIED`.

#### 3. `GET /api/v1/roles/:roleId`
- **Use Case**: `GetRoleDetailUseCase.execute({ actor, roleId })`
- **Permission**: `@RequirePermissions('roles.read')`
- **Path Params**: `roleId: string` (UUID)
- **Query Params**: —
- **Request Body**: —
- **Response (`200 OK`)**: `ApiResponseHelper.ok<RoleDetailResult>(result, 'Role detail retrieved')`
- **Possible Errors**: `400 VALIDATION_ERROR`, `401`, `403 PERMISSION_DENIED`, `404 RESOURCE_NOT_FOUND`.

#### 4. `POST /api/v1/roles`
- **Use Case**: `CreateCustomRoleUseCase.execute({ actor, name: body.name, slug: body.slug, description: body.description, permissionKeys: body.permissionKeys, ipAddress: meta.ipAddress, userAgent: meta.userAgent })`
- **Permission**: `@RequirePermissions('roles.manage')`
- **Path Params / Query Params**: —
- **Request Body**: `{ name: string, slug: string, description?: string | null, permissionKeys: string[] }`
- **Response (`201 Created`)**: `ApiResponseHelper.created<RoleDetailResult>(result, 'Custom role created')`
- **Possible Errors**: `400 VALIDATION_ERROR` / `INVALID_ROLE_INPUT`, `401`, `403 PERMISSION_DENIED` / `CSRF_VALIDATION_FAILED`, `404 RESOURCE_NOT_FOUND` (permission key tidak ditemukan), `409 DUPLICATE_ROLE_SLUG`.

#### 5. `PATCH /api/v1/roles/:roleId`
- **Use Case**: `UpdateCustomRoleUseCase.execute({ actor, roleId, name: body.name, description: body.description, ipAddress: meta.ipAddress, userAgent: meta.userAgent })`
- **Permission**: `@RequirePermissions('roles.manage')`
- **Path Params**: `roleId: string` (UUID)
- **Query Params**: —
- **Request Body**: `{ name: string, description?: string | null }` *(Catatan: `name` wajib sesuai kontrak `UpdateCustomRoleCommand`; `description` opsional/nullable dinormalisasi ke `null` bila tidak dikirim.)*
- **Response (`200 OK`)**: `ApiResponseHelper.ok<RoleDetailResult>(result, 'Custom role updated')`
- **Possible Errors**: `400 VALIDATION_ERROR` / `INVALID_ROLE_INPUT`, `401`, `403 PERMISSION_DENIED` / `CSRF_VALIDATION_FAILED` / `SYSTEM_ROLE_MODIFICATION_FORBIDDEN`, `404 RESOURCE_NOT_FOUND`.

#### 6. `POST /api/v1/roles/:roleId/deactivate`
- **Use Case**: `DeactivateCustomRoleUseCase.execute({ actor, roleId, reason: body.reason, ipAddress: meta.ipAddress, userAgent: meta.userAgent })`
- **Permission**: `@RequirePermissions('roles.manage')`
- **Path Params**: `roleId: string` (UUID)
- **Query Params**: —
- **Request Body**: `{ reason?: string | null }` (body boleh kosong `{}` atau omitted)
- **Response (`200 OK`)**: `ApiResponseHelper.ok<DeactivateCustomRoleResult>(result, 'Custom role deactivated')` → `data: { roleId, slug, isActive: false, updatedAt }`
- **Possible Errors**: `400 VALIDATION_ERROR`, `401`, `403 PERMISSION_DENIED` / `CSRF_VALIDATION_FAILED` / `SYSTEM_ROLE_MODIFICATION_FORBIDDEN`, `404 RESOURCE_NOT_FOUND`.

#### 7. `DELETE /api/v1/roles/:roleId`
- **Use Case**: `DeleteCustomRoleUseCase.execute({ actor, roleId, ipAddress: meta.ipAddress, userAgent: meta.userAgent })`
- **Permission**: `@RequirePermissions('roles.manage')`
- **Path Params**: `roleId: string` (UUID)
- **Query Params / Request Body**: —
- **Response (`200 OK`)**: `ApiResponseHelper.ok<DeleteCustomRoleResult>(result, 'Custom role deleted')` → `data: { deletedRoleId, slug }`
- **Possible Errors**: `400 VALIDATION_ERROR`, `401`, `403 PERMISSION_DENIED` / `CSRF_VALIDATION_FAILED` / `SYSTEM_ROLE_MODIFICATION_FORBIDDEN`, `404 RESOURCE_NOT_FOUND`, `409 ROLE_IN_USE`.

#### 8. `PUT /api/v1/roles/:roleId/permissions`
- **Use Case**: `UpdateRolePermissionsUseCase.execute({ actor, roleId, permissionKeys: body.permissionKeys, ipAddress: meta.ipAddress, userAgent: meta.userAgent })`
- **Permission**: `@RequirePermissions('roles.manage')`
- **Path Params**: `roleId: string` (UUID)
- **Query Params**: —
- **Request Body**: `{ permissionKeys: string[] }` (replace-all; array kosong `[]` diperbolehkan oleh Use Case)
- **Response (`200 OK`)**: `ApiResponseHelper.ok<RoleDetailResult>(result, 'Role permissions updated')`
- **Possible Errors**: `400 VALIDATION_ERROR` / `INVALID_ROLE_INPUT`, `401`, `403 PERMISSION_DENIED` / `CSRF_VALIDATION_FAILED` / `SYSTEM_ROLE_MODIFICATION_FORBIDDEN`, `404 RESOURCE_NOT_FOUND` (`Role` atau `Permission`).

#### 9. `GET /api/v1/users/:userId/roles`
- **Use Case**: `GetUserRolesUseCase.execute({ actor, targetUserId: userId, includeInactive: query.includeInactive })`
- **Permission**: `@RequireAnyPermission('roles.read', 'roles.assign', 'users.read')`
- **Path Params**: `userId: string` (UUID)
- **Query Params**: `includeInactive?: boolean` (string `'true' | 'false'`, default `undefined` → Use Case menganggap `true` sesuai OD-04)
- **Request Body**: —
- **Response (`200 OK`)**: `ApiResponseHelper.ok<UserRolesResult>(result, 'User roles retrieved')` → `data: { userId, roles: RoleSummaryDto[] }`
- **Possible Errors**: `400 VALIDATION_ERROR`, `401`, `403 PERMISSION_DENIED`, `404 RESOURCE_NOT_FOUND` (`User`).

#### 10. `GET /api/v1/users/:userId/effective-permissions`
- **Use Case**: `GetUserEffectivePermissionsUseCase.execute({ actor, targetUserId: userId })`
- **Permission**: `@RequireAnyPermission('roles.read', 'users.read')`
- **Path Params**: `userId: string` (UUID)
- **Query Params / Request Body**: —
- **Response (`200 OK`)**: `ApiResponseHelper.ok<UserEffectivePermissionsResult>(result, 'User effective permissions retrieved')` → `data: { userId, activeRoleSlugs, effectivePermissions }`
- **Possible Errors**: `400 VALIDATION_ERROR`, `401`, `403 PERMISSION_DENIED`, `404 RESOURCE_NOT_FOUND` (`User`).

#### 11. `PUT /api/v1/users/:userId/roles`
- **Use Case**: `AssignUserRolesUseCase.execute({ actor, targetUserId: userId, roleSlugs: body.roleSlugs, ipAddress: meta.ipAddress, userAgent: meta.userAgent })`
- **Permission**: `@RequirePermissions('roles.assign')`
- **Path Params**: `userId: string` (UUID)
- **Query Params**: —
- **Request Body**: `{ roleSlugs: string[] }` (replace-all; array kosong `[]` diperbolehkan oleh Use Case)
- **Response (`200 OK`)**: `ApiResponseHelper.ok<UserRolesResult>(result, 'User roles updated')` → `data: { userId, roles: RoleSummaryDto[] }`
- **Possible Errors**: `400 VALIDATION_ERROR` / `INVALID_ROLE_INPUT`, `401` *(termasuk `ACCOUNT_UNAVAILABLE` bila target user non-active — lihat OQ-3C3-01)*, `403 PERMISSION_DENIED` / `CSRF_VALIDATION_FAILED` / `CANNOT_ASSIGN_SUPER_ADMIN` / `ROLE_ASSIGNMENT_UNAUTHORIZED`, `404 RESOURCE_NOT_FOUND` (`User` atau `Role`), `409 INACTIVE_ROLE_ASSIGNMENT` / `LAST_SUPER_ADMIN_PROTECTED`.

#### 12. `DELETE /api/v1/users/:userId/roles/:roleSlug`
- **Use Case**: `RevokeUserRoleUseCase.execute({ actor, targetUserId: userId, roleSlug, ipAddress: meta.ipAddress, userAgent: meta.userAgent })`
- **Permission**: `@RequirePermissions('roles.assign')`
- **Path Params**: `userId: string` (UUID), `roleSlug: string` (normalized slug)
- **Query Params / Request Body**: —
- **Response (`200 OK`)**: `ApiResponseHelper.ok<UserRolesResult>(result, 'User role revoked')` → `data: { userId, roles: RoleSummaryDto[] }`
- **Possible Errors**: `400 VALIDATION_ERROR` / `INVALID_ROLE_INPUT`, `401`, `403 PERMISSION_DENIED` / `CSRF_VALIDATION_FAILED` / `CANNOT_ASSIGN_SUPER_ADMIN` / `ROLE_ASSIGNMENT_UNAUTHORIZED`, `404 RESOURCE_NOT_FOUND` (`User` atau `Role`), `409 LAST_SUPER_ADMIN_PROTECTED`.

### 5.3 Kebutuhan di Luar Cakupan Stage 2.2 (Tidak Dibuatkan Endpoint)

Sesuai kontrak audit, fungsi berikut **tidak memiliki Use Case di Stage 2.2** dan **tidak** dibuatkan endpoint:
- Re-aktivasi custom role (`ActivateCustomRoleUseCase` — eksplisit di luar Stage 2.2 per OD-02).
- CRUD user internal (`ListUsers`, `CreateUser`, `UpdateUser`, `DeactivateUser`, `SuspendUser`).
- Manajemen menu dinamis (`GetNavigationMenu`, `ConfigureMenuHierarchy`).

---

## 6. Request DTO & Zod Validation Design

### 6.1 Prinsip Validasi Transport vs Business Validation

- **Tanggung jawab Zod (HTTP Presentation)**:
  - Validasi tipe data, panjang string, format UUID, format sintaks canonical permission key / role slug, batas pagination, penolakan unknown properties (`.strict()`), normalisasi transport dasar (`trim`, `toLowerCase`) yang identik dengan kontrak Use Case, serta batas ukuran array untuk mencegah payload abuse.
- **Tanggung jawab Use Case / Domain (JANGAN dipindah ke Controller/Zod)**:
  - Keberadaan `roleId` / `userId` / `permissionKey` / `roleSlug` di database.
  - Uniqueness `slug` role.
  - Status `isSystem` dan `isActive` role atau user.
  - Hierarki `RoleAssignmentPolicy` dan proteksi Last Active Super Admin.

### 6.2 Shared Primitives & Helper Schemas

Lokasi usulan: `apps/api/src/modules/access-management/presentation/dtos/access-management.http-dto.ts`

```ts
// 1. UUID Path Params
export const RoleIdParamSchema = z.string().uuid('Invalid roleId UUID');
export const UserIdParamSchema = z.string().uuid('Invalid userId UUID');

// 2. Role Slug (identik dengan ROLE_SLUG_PATTERN di CreateCustomRoleUseCase: /^[a-z0-9]+(?:-[a-z0-9]+)*$/, max 50)
export const RoleSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'Role slug is required')
  .max(50, 'Role slug must not exceed 50 characters')
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Role slug must be lowercase alphanumeric with hyphens',
  );

// 3. Canonical Permission Key (identik dengan CANONICAL_PERMISSION_PATTERN di access.decorators.ts)
export const CanonicalPermissionKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Permission key is required')
  .max(100, 'Permission key must not exceed 100 characters')
  .regex(
    /^[a-z0-9_-]+\.[a-z0-9_-]+$/,
    'Permission key must match canonical format "resource.action"',
  );

// 4. Query String Boolean Parser (WAJIB eksplisit — jangan pakai z.coerce.boolean() karena "false" -> true!)
export const QueryBooleanSchema = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');
```

### 6.3 Schema Per Endpoint

| Endpoint | Target | Zod Schema Design | Catatan Normalisasi & Edge Case |
|---|---|---|---|
| `GET /permissions` | `@Query` | `z.object({ resource: z.string().trim().toLowerCase().min(1).max(50).regex(/^[a-z0-9_-]+$/).optional() }).strict()` | Kosong/tidak dikirim → semua permission. |
| `GET /roles` | `@Query` | `z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20), includeInactive: QueryBooleanSchema.optional().default(false), isSystem: QueryBooleanSchema.optional(), search: z.string().trim().max(100).optional() }).strict()` | `page` & `limit` dikonversi menjadi `skip = (page - 1) * limit`, `take = limit`. `search: ""` diteruskan sebagai `undefined` oleh Use Case. |
| `GET /roles/:roleId` | `@Param('roleId')` | `RoleIdParamSchema` | Menolak non-UUID dengan `400 VALIDATION_ERROR` sebelum menyentuh PostgreSQL. |
| `POST /roles` | `@Body` | `z.object({ name: z.string().trim().min(1).max(100), slug: RoleSlugSchema, description: z.string().trim().max(255).nullable().optional().transform((v) => v || null), permissionKeys: z.array(CanonicalPermissionKeySchema).max(200) }).strict()` | Array kosong `[]` sah. Duplikasi key dinormalisasi/dideduplikasi oleh Use Case (atau dapat ditolak/dideduplikasi — lihat OQ-3C3-02). `description` opsional → `null`. |
| `PATCH /roles/:roleId` | `@Param('roleId')`, `@Body` | `RoleIdParamSchema` + `z.object({ name: z.string().trim().min(1).max(100), description: z.string().trim().max(255).nullable().optional().transform((v) => v || null) }).strict()` | `name` wajib sesuai `UpdateCustomRoleCommand`. `description` opsional/nullable → `null`. |
| `POST /roles/:roleId/deactivate` | `@Param('roleId')`, `@Body` | `RoleIdParamSchema` + `z.preprocess((v) => (v === undefined ? {} : v), z.object({ reason: z.string().trim().max(500).nullable().optional().transform((v) => v || null) }).strict())` | Mendukung request `POST` tanpa body maupun `{}` maupun `{ reason: "..." }`. |
| `DELETE /roles/:roleId` | `@Param('roleId')` | `RoleIdParamSchema` | Tanpa request body. |
| `PUT /roles/:roleId/permissions` | `@Param('roleId')`, `@Body` | `RoleIdParamSchema` + `z.object({ permissionKeys: z.array(CanonicalPermissionKeySchema).max(200) }).strict()` | Array kosong `[]` sah (menghapus semua permission dari custom/staff role). |
| `GET /users/:userId/roles` | `@Param('userId')`, `@Query` | `UserIdParamSchema` + `z.object({ includeInactive: QueryBooleanSchema.optional() }).strict()` | Jika `includeInactive` tidak dikirim → `undefined`, sehingga Use Case mempertahankan default OD-04 (`true`). |
| `GET /users/:userId/effective-permissions` | `@Param('userId')` | `UserIdParamSchema` | Tanpa query/body. |
| `PUT /users/:userId/roles` | `@Param('userId')`, `@Body` | `UserIdParamSchema` + `z.object({ roleSlugs: z.array(RoleSlugSchema).max(50) }).strict()` | Array kosong `[]` sah (mencabut seluruh role user, tetap tunduk pada `RoleAssignmentPolicy` & Last Super Admin). |
| `DELETE /users/:userId/roles/:roleSlug` | `@Param('userId')`, `@Param('roleSlug')` | `UserIdParamSchema` + `RoleSlugSchema` | Normalisasi lowercase & validasi format slug pada path param. |

---

## 7. Response & HTTP Status Mapping

### 7.1 Success Response Envelope (`ApiResponseHelper`)

Seluruh endpoint wajib menggunakan `ApiResponseHelper` dari `apps/api/src/common/http/helpers/api-response.helper.ts`:

- **Single / Collection Non-Paginated (`200 OK`)**: `ApiResponseHelper.ok(data, message)`
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Role detail retrieved",
    "data": { ... },
    "timestamp": "2026-11-23T07:55:00.000Z"
  }
  ```
- **Resource Creation (`201 Created`)** — `POST /api/v1/roles`: `ApiResponseHelper.created(data, 'Custom role created')`
- **Paginated List (`200 OK`)** — `GET /api/v1/roles`: `ApiResponseHelper.paginated({ items, page, limit, total, message: 'Roles retrieved' })`
  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Roles retrieved",
    "data": {
      "items": [ ... ],
      "meta": {
        "page": 1,
        "limit": 20,
        "total": 5,
        "totalPages": 1,
        "hasNextPage": false,
        "hasPreviousPage": false
      }
    },
    "timestamp": "2026-11-23T07:55:00.000Z"
  }
  ```

### 7.2 Error Response Mapping (Actual `GlobalExceptionFilter` Behavior)

| HTTP Status | Error Code (`error`) | Sumber Exception | Skenario pada Access Management |
|:-:|:---|:---|:---|
| `400` | `VALIDATION_ERROR` | `ZodValidationPipe` / `ZodError` | UUID tidak valid, query param salah, body melanggar schema / unknown fields. |
| `400` | `INVALID_ROLE_INPUT` | `InvalidRoleInputException` | Validasi input pada Use Case (fallback defense-in-depth). |
| `400` | `INVALID_PERMISSION_KEY` | `InvalidPermissionKeyException` | Format key tidak sesuai `resource.action`. |
| `401` | `UNAUTHORIZED` / `INVALID_ACCESS_TOKEN` / `SESSION_REVOKED` / `SESSION_EXPIRED` / `ACCOUNT_UNAVAILABLE` | `AccessTokenAuthGuard` / `GlobalExceptionFilter` | Token absen/invalid, sesi dicabut/expired, akun caller non-active. *(Juga terjadi saat target user non-active di `AssignUserRolesUseCase` — lihat OQ-3C3-01.)* |
| `403` | `PERMISSION_DENIED` | `PermissionsGuard` / Use Cases | Caller tidak memiliki canonical permission yang dibutuhkan. |
| `403` | `CSRF_VALIDATION_FAILED` | `CsrfOriginGuard` | Mutasi berbasis cookie tanpa `Origin` valid atau tanpa `X-Requested-With: XMLHttpRequest`. |
| `403` | `SYSTEM_ROLE_MODIFICATION_FORBIDDEN` | `SystemRoleModificationException` | Mencoba update/deactivate/delete system role, atau mengubah permission `super-admin`. |
| `403` | `CANNOT_ASSIGN_SUPER_ADMIN` | `CannotAssignSuperAdminException` | HR Manager mencoba assign atau revoke role `super-admin`. |
| `403` | `ROLE_ASSIGNMENT_UNAUTHORIZED` | `RoleAssignmentUnauthorizedException` | Actor tanpa active role `super-admin` atau `hr-manager` mencoba assign/revoke role. |
| `404` | `RESOURCE_NOT_FOUND` | `EntityNotFoundException` | `Role`, `User`, atau `Permission` tidak ditemukan. |
| `409` | `DUPLICATE_ROLE_SLUG` | `DuplicateResourceException` | Slug custom role sudah terdaftar. |
| `409` | `ROLE_IN_USE` | `RoleInUseException` | Menghapus custom role yang masih terpasang pada ≥ 1 user. |
| `409` | `INACTIVE_ROLE_ASSIGNMENT` | `InactiveRoleAssignmentException` | Menetapkan role yang `isActive === false` kepada user. |
| `409` | `LAST_SUPER_ADMIN_PROTECTED` | `LastSuperAdminProtectedException` | Mencabut `super-admin` dari satu-satunya Super Admin aktif. |
| `409` | `LOCK_NOT_AVAILABLE` | `InfrastructureLockNotAvailableException` | Contention lock database. |
| `500` / `503` | `INTERNAL_SERVER_ERROR` / `SERVICE_UNAVAILABLE` | Unexpected / transient DB error | Tersanitasi penuh oleh `GlobalExceptionFilter`. |

---

## 8. Controller Responsibility

### 8.1 Struktur Controller yang Diusulkan

Mengikuti pola pemisahan resource pada Stage 3C.2 (`AuthController` + `UserSessionsController`), seluruh controller Access Management ditempatkan di `apps/api/src/modules/access-management/presentation/`:

```text
apps/api/src/modules/access-management/presentation/
  ├── index.ts
  ├── dtos/
  │   └── access-management.http-dto.ts
  └── controllers/
      ├── permissions.controller.ts      (@Controller('permissions') — 1 endpoint)
      ├── roles.controller.ts            (@Controller('roles') — 7 endpoints)
      └── user-access.controller.ts      (@Controller('users') — 4 endpoints)
```

### 8.2 Batasan Tanggung Jawab Controller (Strict Clean Architecture)

**Controller WAJIB hanya melakukan 4 hal:**
1. Validasi transport input (`@Param`, `@Query`, `@Body`) menggunakan `ZodValidationPipe`.
2. Mengambil trusted `@CurrentActor()` dan `@RequestMetadata()`.
3. Mendelegasikan eksekusi langsung ke Use Case Stage 2.2 yang diinjeksi melalui `@Inject(UseCaseClass)`.
4. Membungkus hasil Use Case dengan `ApiResponseHelper` (`ok`, `created`, atau `paginated`).

**Controller DILARANG keras:**
- Mengakses `PrismaService` atau repository port secara langsung.
- Mengandung business logic (cek `isSystem`, cek `isActive`, cek `super-admin`, cek `countUsersByRoleId`, dll.).
- Mengimplementasikan ulang authorization/policy dari Use Case (`RoleAssignmentPolicy`, OD-01 filtering, Last Super Admin check).
- Membuka/mengubah transaksi `IUnitOfWork` atau advisory lock.
- Menangkap dan mengubah domain/application exception (biarkan mengalir ke `GlobalExceptionFilter`).

---

## 9. NestJS Module & DI Changes

### 9.1 Perubahan Minimal pada `AccessManagementModule`

File `apps/api/src/modules/access-management/access-management.module.ts` saat ini sudah mendaftarkan dan mengekspor seluruh 12 Use Case sebagai `providers` dan `exports`, serta sudah diimpor di `AppModule`.

Perubahan minimal yang diperlukan saat implementasi (Stage 3C.3-B) hanyalah menambahkan array `controllers` pada `@Module(...)` di `AccessManagementModule`:

```ts
@Module({
  controllers: [
    PermissionsController,
    RolesController,
    UserAccessController,
  ],
  providers: [
    // ... 12 factory providers eksisting (TIDAK DIUBAH)
  ],
  exports: [
    // ... 12 exports eksisting (TIDAK DIUBAH)
  ],
})
export class AccessManagementModule {}
```

### 9.2 Verifikasi Zero Collision & Zero Changes pada Module Lain

- **`AppModule`**: Tidak perlu diubah (`AccessManagementModule`, global guards, dan `GlobalExceptionFilter` sudah terdaftar).
- **`PersistenceModule`**: Tidak perlu diubah (berstatus `@Global()`, semua repository & service port tokens sudah diekspor).
- **`IdentityAccessModule`**: Tidak perlu diubah. `UserSessionsController` (`@Controller('users')`, route `POST /api/v1/users/:userId/sessions/revoke`) dan `UserAccessController` (`@Controller('users')`, routes `:userId/roles`, `:userId/roles/:roleSlug`, `:userId/effective-permissions`) dapat hidup berdampingan di NestJS tanpa konflik route karena seluruh sub-path berbeda dan tidak ambigu.

---

## 10. Security Considerations

1. **Authentication & Live Authorization**:
   - Seluruh 12 endpoint Access Management adalah endpoint terproteksi (TIDAK ada `@Public()` maupun `@AuthenticatedOnly()`).
   - `AccessTokenAuthGuard` memverifikasi RS256 + live session + live user status, lalu membangun `ActorContext` baru dari PostgreSQL pada setiap request (`ActorContextBuilderService`).
2. **CSRF Protection untuk Mutasi Cookie**:
   - 7 endpoint mutasi (`POST /roles`, `PATCH /roles/:roleId`, `POST /roles/:roleId/deactivate`, `DELETE /roles/:roleId`, `PUT /roles/:roleId/permissions`, `PUT /users/:userId/roles`, `DELETE /users/:userId/roles/:roleSlug`) secara otomatis dilindungi oleh global `CsrfOriginGuard` ketika menggunakan cookie `access_token` (wajib `Origin` allowlist + `X-Requested-With: XMLHttpRequest`).
   - 5 endpoint `GET` exempt dari CSRF sesuai HTTP safe method semantics.
3. **Default-Deny & Defense-in-Depth**:
   - Setiap route mendeklarasikan `@RequirePermissions` atau `@RequireAnyPermission`.
   - Use Case Stage 2.2 tetap memverifikasi permission + `RoleAssignmentPolicy` + OD-01 + Last Super Admin sebagai lapisan kedua.
4. **Anti-Mass-Assignment & Anti-Payload-Abuse**:
   - Seluruh Zod object schema menggunakan `.strict()` sehingga properti asing (mis. `isSystem: true`, `actor: {...}`) langsung ditolak dengan `400 VALIDATION_ERROR`.
   - Batas panjang string dan ukuran array (`max(200)` untuk `permissionKeys`, `max(50)` untuk `roleSlugs`, `limit <= 100`) mencegah DoS payload besar.
5. **Audit Trail Integrity**:
   - Seluruh endpoint mutasi meneruskan `meta.ipAddress` dan `meta.userAgent` dari `@RequestMetadata()` ke Use Case agar `business_audit_logs` dan `security_event_logs` mencatat konteks transport lengkap.
   - `actor.userId` selalu berasal dari `@CurrentActor()` yang dibangun backend — tidak pernah dari request body.
6. **Preventing Cache Leakage on Admin Responses**:
   - Pertimbangkan apakah endpoint Access Management membutuhkan header `Cache-Control: no-store` seperti `AuthNoStoreMiddleware` pada `IdentityAccessModule` (dicatat sebagai OQ-3C3-03).

---

## 11. Implementation Substage Proposal

Berdasarkan hasil audit, implementasi Stage 3C.3 sebaiknya dibagi menjadi **2 substage yang terukur dan bertahap** (selaras dengan pola sukses Stage 3C.2-F.2 dan 3C.2-F.3):

| Substage | Scope | Deliverable Utama | Verifikasi |
|---|---|---|---|
| **Stage 3C.3-B** | **HTTP Presentation Implementation & Unit Tests** | 1. `access-management.http-dto.ts` (Zod schemas untuk 12 endpoints).<br>2. `PermissionsController`, `RolesController`, `UserAccessController`.<br>3. Registrasi 3 controllers di `AccessManagementModule`.<br>4. Unit tests untuk seluruh Zod schemas dan 3 controllers (delegasi ke mock Use Cases, konversi pagination, status code, metadata decorators). | `typecheck`, `build`, unit tests hijau, zero perubahan pada frozen layers. |
| **Stage 3C.3-C** | **PostgreSQL-Backed HTTP E2E Tests** | Suite HTTP E2E terhadap PostgreSQL riil (menggunakan pola `http-authentication-postgresql.e2e.test.ts`):<br>1. Happy path ke-12 endpoint (Super Admin & HR Manager sesuai haknya).<br>2. Negative auth/authz tests (unauthenticated `401`, Recruiter/Interviewer/Management `403`, HR Manager diblokir pada `roles.manage` / `roles.read` / `super-admin` assignment & OD-01 filtering).<br>3. CSRF tests untuk mutasi cookie.<br>4. Domain & concurrency invariant tests (system role protection, `super-admin` permissions protection, `ROLE_IN_USE`, `INACTIVE_ROLE_ASSIGNMENT`, `LAST_SUPER_ADMIN_PROTECTED`, idempotency no-op, audit & security event verification). | Full PostgreSQL HTTP E2E suite hijau, `typecheck` & `build` hijau. |

**Alasan Pembagian 2 Substage (B & C)**:
Karena seluruh 12 Use Case, repository Prisma, guards, pipes, dan exception filter **sudah selesai dan teruji**, tidak diperlukan substage infrastruktur tambahan. Memisahkan implementasi controller + unit test (3C.3-B) dari PostgreSQL HTTP E2E (3C.3-C) memastikan verifikasi cepat pada kontrak DTO/routing sebelum validasi end-to-end penuh terhadap database.

---

## 12. Risks, Gaps, and Open Questions

### 12.1 Risks & Gaps yang Ditemukan Saat Audit

1. **[HIGH — Frozen Layer Finding] `AssignUserRolesUseCase` terhadap Target User Non-Active menghasilkan HTTP `401 ACCOUNT_UNAVAILABLE`**:
   - **Fakta Source Code**: `AssignUserRolesUseCase.execute()` baris 88 memanggil `targetUser.ensureCanAuthenticate()`, yang melempar `UserSuspendedException` / `UserDeactivatedException` / `UserPendingVerificationException` / `UserDeletedException` / `UserNotActiveException`. Pada `GlobalExceptionFilter` baris 223–235, seluruh exception tersebut dipetakan ke **`401 ACCOUNT_UNAVAILABLE`** ("Account is not eligible for authentication.").
   - **Dampak**: Ketika Super Admin/HR Manager mencoba menetapkan role kepada user target yang berstatus `SUSPENDED`/`DEACTIVATED`, HTTP response-nya adalah `401` (bukan `409 Conflict` atau `422 Unprocessable Entity`), yang pada SPA frontend biasanya memicu interceptor refresh-token/auto-logout untuk admin yang sedang login.
   - **Status**: Tidak diubah pada tahap audit karena keduanya berada di frozen layer. Membutuhkan keputusan Product Owner (OQ-3C3-01).
2. **[MEDIUM] Perbedaan Perilaku `AssignUserRolesUseCase` vs `RevokeUserRoleUseCase` untuk Target User Non-Active**:
   - `AssignUserRolesUseCase` menolak target user non-active (`ensureCanAuthenticate()`), sedangkan `RevokeUserRoleUseCase` mengizinkan pencabutan role dari target user non-active. Kontrak ini dipertahankan apa adanya dan harus didokumentasikan untuk consumer API.
3. **[LOW] `PATCH /api/v1/roles/:roleId` Memerlukan `name` (Bukan Partial Update Murni)**:
   - `UpdateCustomRoleCommand` mewajibkan `name: string` dan `description: string | null`. Jika client hanya ingin mengubah `description`, client tetap harus mengirim `name` saat ini.

### 12.2 Open Questions untuk Keputusan Product Owner (Sebelum Stage 3C.3-B)

| ID | Topik | Opsi Keputusan | Rekomendasi |
|---|---|---|---|
| **OQ-3C3-01** | Status HTTP saat `PUT /api/v1/users/:userId/roles` menargetkan user non-active (`SUSPENDED`/`DEACTIVATED`/`DELETED`) | **Opsi A**: Terima perilaku frozen `GlobalExceptionFilter` saat ini (`401 ACCOUNT_UNAVAILABLE`) dan dokumentasikan sebagai known limitation hingga ada izin revisi frozen layer.<br>**Opsi B**: Berikan izin eksplisit untuk memetakan atau menormalkan error ini di masa depan (memerlukan perubahan terkontrol di luar scope controller). | **Opsi A** untuk menjaga strict freeze Stage 2.2 & 3C.2 pada Stage 3C.3-B/C, kecuali PO secara eksplisit menyetujui pengecualian. |
| **OQ-3C3-02** | Penanganan duplikasi item dalam array `permissionKeys` (`POST /roles`, `PUT /roles/:roleId/permissions`) dan `roleSlugs` (`PUT /users/:userId/roles`) | **Opsi A**: Izinkan duplikasi di Zod dan biarkan Use Case melakukan deduplikasi sesuai kontrak Stage 2.2.<br>**Opsi B**: Tolak array yang mengandung duplikat di Zod dengan `400 VALIDATION_ERROR`. | **Opsi A** (selaras penuh dengan kontrak idempoten Use Case Stage 2.2 yang sudah memiliki logika deduplikasi). |
| **OQ-3C3-03** | Header `Cache-Control: no-store` pada endpoint Access Management | **Opsi A**: Tambahkan `Cache-Control: no-store` (via middleware serupa `AuthNoStoreMiddleware` di `AccessManagementModule`) untuk seluruh endpoint `/permissions`, `/roles`, dan `/users/:userId/roles|effective-permissions` karena memuat data RBAC administratif sensitif.<br>**Opsi B**: Gunakan default HTTP response headers dari `configure-http-app.ts` tanpa middleware tambahan. | **Opsi A** (best practice keamanan untuk endpoint RBAC/admin, risiko implementasi sangat rendah). |
| **OQ-3C3-04** | HTTP Method untuk `UpdateCustomRoleUseCase` | **Opsi A**: `PATCH /api/v1/roles/:roleId` (memperbarui subset metadata `name` & `description` dari resource Role; `slug`, `isSystem`, `isActive`, `permissions` tidak disentuh).<br>**Opsi B**: `PUT /api/v1/roles/:roleId`. | **Opsi A** (`PATCH`), karena `PUT` telah dipakai secara konsisten untuk full-replacement sub-resources (`PUT /roles/:roleId/permissions`, `PUT /users/:userId/roles`). |
| **OQ-3C3-05** | Query Parameter Pagination pada `GET /api/v1/roles` | **Opsi A**: Gunakan `page` (default `1`) dan `limit` (default `20`, max `100`), dikonversi ke `skip`/`take` untuk `ListRolesUseCase`, dan dibungkus `ApiResponseHelper.paginated()`.<br>**Opsi B**: Terima `skip`/`take` langsung di query string. | **Opsi A** (konsisten 100% dengan `ApiResponseHelper.paginated()` dan `PaginationMeta` di `@repo/shared-types`). |

---

*Audit dan dokumen desain Stage 3C.3-A selesai. Menunggu review dan persetujuan eksplisit Product Owner atas desain serta Open Questions (OQ-3C3-01 s.d. OQ-3C3-05) sebelum memulai Stage 3C.3-B.*
