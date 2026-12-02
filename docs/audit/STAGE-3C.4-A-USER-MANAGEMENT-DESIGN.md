# STAGE 3C.4-A — USER MANAGEMENT APPLICATION & HTTP DESIGN

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Current Baseline:** Stage 3C.3-C — APPROVED & CLOSED  
**Stage:** 3C.4-A  
**Mode:** STRICT READ-ONLY AUDIT & DESIGN (Zero source code, schema, migration, `.env`, dependency, database, or Git changes)  
**Date:** 2026-11-23  
**Status:** `DESIGN PROPOSAL — WAITING FOR PRODUCT OWNER APPROVAL BEFORE STAGE 3C.4-B`

---

## 1. Executive Summary

Audit langsung terhadap source code aktual modul `identity-access`, `access-management`, Core Ports, Prisma adapters, dan SQL migrations mengonfirmasi bahwa fondasi Domain (`User`, `EmailAddress`, `UserAccessPolicy`), Infrastructure (`PrismaUserRepository`, `PrismaUserSessionRepository`, `PrismaRoleRepository`, `Argon2PasswordHasher`, `PrismaUnitOfWork`), dan HTTP Security Pipeline (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `ZodValidationPipe`, `GlobalExceptionFilter`) telah tersedia dan matang untuk mendukung **Stage 3C.4 — User Management**.

### Temuan & Keputusan Desain Utama

1. **7 Use Cases User Management belum ada di Application Layer**: `ListUsersUseCase`, `GetUserDetailUseCase`, `CreateUserUseCase`, `UpdateUserUseCase`, `ActivateUserUseCase`, `SuspendUserUseCase`, dan `DeactivateUserUseCase` perlu diimplementasikan pada Stage 3C.4-B sebelum HTTP presentation (3C.4-C) dan PostgreSQL E2E (3C.4-D).
2. **Kebutuhan Ekstensi Aditif pada Frozen Port (`PROPOSED ADDITIVE CHANGE`)**:
   - `IUserCredentialRepository` saat ini hanya memiliki `findCredentialsByEmail(...)` (read-only). Untuk memenuhi keputusan Product Owner (**admin menetapkan initial password saat membuat user**), diusulkan penambahan method aditif `setPasswordHash(userId, passwordHash, passwordChangedAt, tx)` pada `IUserCredentialRepository` dan `PrismaUserCredentialRepository` agar user dan credential ditulis secara atomik dalam satu `IUnitOfWork` transaksi.
   - `PrismaUserRepository.save()` belum memetakan Prisma `P2002` (unique violation pada `users_email_key`) ke `DuplicateResourceException`, sehingga race condition duplicate email saat ini dapat menghasilkan `500` alih-alih `409`. Diusulkan ekstensi aditif mapping `P2002` pada `PrismaUserRepository.save()` (OQ-3C4-04).
3. **Temuan `username` pada Frozen Domain `User`**:
   - Kolom `users.username` (`VARCHAR(50) UNIQUE NULLABLE`) ada di `schema.prisma`, namun **Domain `User` entity** dan **`PrismaUserRepository.save()`** tidak memiliki field `username`. Desain merekomendasikan mempertahankan `username = null` pada MVP 3C.4 agar Domain `User` tetap 100% frozen (OQ-3C4-02).
4. **Zero Perubahan Database Schema / Migration Diperlukan**:
   - Tabel `users`, `user_sessions`, `user_roles`, `roles`, `business_audit_logs`, dan `security_event_logs` sudah sepenuhnya mendukung ketujuh Use Case.
5. **Lock Ordering Deterministik & Konsisten dengan Stage 2.2**:
   - `SuspendUserUseCase` dan `DeactivateUserUseCase` mengakuisisi PostgreSQL transaction-scoped advisory lock `(RBAC_LOCK_NAMESPACE = 1042, SUPER_ADMIN_MEMBERSHIP_LOCK_KEY = 1)` **terlebih dahulu** sebelum `userRepo.findByIdForUpdate(targetUserId, tx)`, sehingga kompatibel dan bebas deadlock terhadap operasi paralel `AssignUserRolesUseCase` / `RevokeUserRoleUseCase`.
6. **Zero Duplikasi Endpoint Existing**:
   - 7 endpoint baru di bawah `UsersController` (`@Controller('users')`) hidup berdampingan tanpa konflik route dengan `UserSessionsController` (`POST /api/v1/users/:userId/sessions/revoke`) dan `UserAccessController` (`GET/PUT/DELETE /api/v1/users/:userId/roles`, `GET /api/v1/users/:userId/effective-permissions`).

---

## 2. Actual Repository Findings

| Komponen | Lokasi Aktual | Temuan Audit dari Source Code |
|---|---|---|
| `User` Entity | `apps/api/src/modules/identity-access/domain/entities/user.entity.ts` | Memiliki `id`, `email` (`EmailAddress`), `name`, `status` (`ACTIVE`, `PENDING_VERIFICATION`, `SUSPENDED`, `DEACTIVATED`), `emailVerifiedAt`, `passwordChangedAt`, `lastLoginAt`, `createdAt`, `updatedAt`, `deletedAt`. Methods: `activate(now)`, `suspend(now)`, `deactivate(now)`, `updateName(name, now)`, `updateEmail(email, now)`, `recordPasswordChange(at)`, `softDelete(at)`, `ensureCanAuthenticate()`, `isActive()`, `isSuspended()`, `isDeactivated()`, `isPendingVerification()`, `isDeleted()`. **Tidak memiliki `username` maupun `passwordHash`.** |
| `EmailAddress` VO | `apps/api/src/modules/identity-access/domain/value-objects/email-address.vo.ts` | `EmailAddress.create(rawEmail)`: trim, lowercase, max 255, preserves `.` dan `+`, validasi RFC regex; melempar `InvalidEmailException` (`INVALID_EMAIL`). |
| `UserAccessPolicy` | `apps/api/src/modules/identity-access/domain/policies/user-access.policy.ts` | Memastikan hanya `ACTIVE` (`deletedAt === null`) yang dapat mengakses sistem. |
| `IUserRepository` & `PrismaUserRepository` | `apps/api/src/application/ports/repositories/identity-access.repositories.ts`, `apps/api/src/infrastructure/repositories/prisma-user.repository.ts` | Menyediakan `findById`, `findByIdForUpdate` (`SELECT ... FOR UPDATE`), `findByEmail`, `findByUsername`, `save` (`upsert` tanpa `username` & tanpa `passwordHash`), `updateLastLogin`, `findPaginated` (filter `deletedAt: null`, `status`, `search` case-insensitive pada `name`/`email`, sort `createdAt desc`). **Belum memetakan `P2002` ke `DuplicateResourceException`.** |
| `IUserCredentialRepository` & `PrismaUserCredentialRepository` | `apps/api/src/application/ports/repositories/user-credential.repository.port.ts`, `apps/api/src/infrastructure/repositories/prisma-user-credential.repository.ts` | Saat ini hanya memiliki `findCredentialsByEmail(normalizedEmail, tx?)`. Belum memiliki method untuk menulis `passwordHash`. |
| `IUserSessionRepository` & `PrismaUserSessionRepository` | `apps/api/src/infrastructure/repositories/prisma-user-session.repository.ts` | `revokeAllUserSessions(userId, reason, tx?)` mengembalikan `Promise<number>` (`revokedCount`). `VALID_REVOKE_REASONS` hanya menerima `'ROTATED' | 'USER_LOGOUT' | 'REUSE_DETECTED' | 'PASSWORD_CHANGED' | 'ADMIN_REVOCATION'`. |
| `IRoleRepository` | `apps/api/src/application/ports/repositories/access-management.repositories.ts` | Menyediakan `findActiveRolesByUserId(userId, tx?)`, `countActiveUsersByRoleSlug(slug, tx?)`, `findBySlugsForShare(slugs, tx)`, `assignUserRoles(userId, roleIds, tx?)`. |
| `Argon2PasswordHasher` | `apps/api/src/infrastructure/services/argon2-password.hasher.ts` | OWASP Argon2id (64 MiB, timeCost 3, parallelism 1, CSPRNG salt). Ter-wire via `PASSWORD_HASHER_PORT`. |
| `PrismaUnitOfWork` | `apps/api/src/infrastructure/database/prisma-unit-of-work.ts` | `execute(work)` (maxWait 5s, timeout 10s, tanpa automatic deadlock retry) & `acquireAdvisoryLock(key1, key2, tx)` (`pg_advisory_xact_lock`). |
| `AdminRevokeUserSessionsUseCase` | `apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts` | Referensi pola hierarki: cek `targetRoles.some(r => r.slug === Role.SUPER_ADMIN_SLUG)` dan `actor.activeRoles.includes(Role.SUPER_ADMIN_SLUG)`. |
| `IdentityAccessModule` | `apps/api/src/modules/identity-access/identity-access.module.ts` | Mem-wire 5 Auth Use Cases + `AuthController` + `UserSessionsController` + `AuthNoStoreMiddleware`. |
| SQL Migrations (`users`) | `20261106083354`, `20261106085200`, `20261106090300` | `users_email_key` (UNIQUE), `users_username_key` (UNIQUE), `chk_users_email_normalized` (`email <> '' AND email = lower(trim(email))`), `users_status_idx`. |

---

## 3. Existing Domain & Port Contract

### 3.1 Kontrak yang Digunakan Langsung (Tanpa Perubahan)
- `IUnitOfWork`: `execute<T>(work)`, `acquireAdvisoryLock(1042, 1, tx)`
- `IUserRepository`: `findById`, `findByIdForUpdate`, `findByEmail`, `save`, `findPaginated`
- `IUserSessionRepository`: `revokeAllUserSessions(userId, 'ADMIN_REVOCATION', tx)`
- `IRoleRepository`: `findActiveRolesByUserId(userId, tx)`, `countActiveUsersByRoleSlug('super-admin', tx)` *(serta `findBySlugsForShare` & `assignUserRoles` jika OQ-3C4-01 menyertakan initial role assignment)*
- `IPasswordHasher`: `hash(plainPassword)`
- `IBusinessAuditLogRepository`: `append(entry, tx)`
- `ISecurityEventLogRepository`: `append(entry, tx)`
- `IIdGenerator`: `generateUuid()`
- `IClockPort`: `now()`

### 3.2 `PROPOSED ADDITIVE CHANGE #1` — `IUserCredentialRepository.setPasswordHash`
- **Alasan**: Domain `User` dan `IUserRepository.save()` sengaja mengisolasi `passwordHash` (keputusan AUTH-01 Option A). Agar `CreateUserUseCase` dapat menyimpan `password_hash` secara atomik dalam transaksi yang sama dengan `userRepo.save(user, tx)`, diperlukan method penulisan aditif pada `IUserCredentialRepository`.
- **Signature Usulan**:
  ```ts
  setPasswordHash(
    userId: string,
    passwordHash: string,
    passwordChangedAt: Date,
    tx: ITransactionContext,
  ): Promise<void>;
  ```
- **Dampak Adapter**: Menambahkan satu method `client.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt } })` pada `PrismaUserCredentialRepository` (menggunakan `resolvePrismaClient(this.prisma, tx)`, tidak pernah global client ketika `tx` diberikan).
- **Dampak Unit Tests**: Mock `IUserCredentialRepository` pada test existing (`auth-use-cases.application.test.ts`) hanya memanggil `findCredentialsByEmail`; jika mock tidak memakai `satisfies`, tetap aman atau cukup menambah stub `setPasswordHash`.
- **Dampak Transaction Boundary**: Wajib menerima `tx: ITransactionContext` (non-optional) sehingga hanya dapat dipanggil di dalam `IUnitOfWork.execute(...)`.

### 3.3 `PROPOSED ADDITIVE CHANGE #2` — Unique Violation Mapping (`P2002`) pada `PrismaUserRepository.save()`
- **Alasan**: Menjamin race condition dua `CreateUser`/`UpdateUser` paralel dengan email identik mengembalikan `409 DUPLICATE_USER_EMAIL` secara deterministik (bukan `500`), selaras dengan pola `PrismaUserSessionRepository.create()`.
- **Perilaku Usulan**: Jika `PrismaClientKnownRequestError` dengan `error.code === 'P2002'` pada constraint `users_email_key`/`email`, lempar `DuplicateResourceException('DUPLICATE_USER_EMAIL', 'User with this email already exists.')`.

---

## 4. Seven Use Case Specifications

### Shared Output DTOs (`apps/api/src/modules/identity-access/application/dtos/user-management.dtos.ts`)

```ts
export interface UserSummaryDto {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly status: UserStatus;
  readonly emailVerifiedAt: Date | null;
  readonly passwordChangedAt: Date | null;
  readonly lastLoginAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface UserDetailResult extends UserSummaryDto {
  readonly activeRoleSlugs: readonly string[];
}

export interface UserStatusChangeResult {
  readonly userId: string;
  readonly status: UserStatus;
  readonly revokedSessionsCount: number;
  readonly updatedAt: Date;
}
```
*(Catatan: `passwordHash` TIDAK PERNAH ada pada DTO output mana pun.)*

---

### 4.1 `ListUsersUseCase`
- **Input (`ListUsersQuery`)**: `{ actor: ActorContext, status?: UserStatus, search?: string, skip?: number, take?: number }`
- **Output**: `Promise<PaginatedResult<UserSummaryDto>>` (`{ items, totalCount }`)
- **Authorization**: `actor.effectivePermissions.includes('users.read')` → gagal lempar `PermissionDeniedException('users.read')` (`403`).
- **Repositories**: `IUserRepository.findPaginated({ skip, take, status, search })`.
- **Transaction**: Tidak (read-only). Bounds clamping: default `skip=0`, `take=20`, max `take=100` (identik dengan `ListRolesUseCase`). Soft-deleted users otomatis dikecualikan (`deletedAt: null` di `PrismaUserRepository.findPaginated`).

### 4.2 `GetUserDetailUseCase`
- **Input (`GetUserDetailQuery`)**: `{ actor: ActorContext, targetUserId: string }`
- **Output**: `Promise<UserDetailResult>`
- **Authorization**: `actor.effectivePermissions.includes('users.read')` → `403 PERMISSION_DENIED`.
- **Repositories**: `IUserRepository.findById(targetUserId)`, `IRoleRepository.findActiveRolesByUserId(targetUserId)`.
- **Rules**: Jika `!user || user.isDeleted()` → lempar `EntityNotFoundException('User', targetUserId)` (`404`). Mengembalikan profil user + `activeRoleSlugs` terurut alfabetis (tidak menampilkan `passwordHash`).
- **Transaction**: Tidak (read-only).

### 4.3 `CreateUserUseCase`
- **Input (`CreateUserCommand`)**: `{ actor: ActorContext, email: string, name: string, initialPassword: string, status?: 'ACTIVE' | 'PENDING_VERIFICATION', ipAddress?: string | null, userAgent?: string | null }` *(Lihat OQ-3C4-01 mengenai `roleSlugs?` dan OQ-3C4-03 mengenai default `status = 'ACTIVE'`.)*
- **Output**: `Promise<UserDetailResult>`
- **Authorization**: `actor.effectivePermissions.includes('users.manage')` → `403 PERMISSION_DENIED`.
- **Pre-Transaction Steps**:
  1. Validasi & normalisasi `EmailAddress.create(command.email)` → gagal lempar `InvalidEmailException` (`400`).
  2. Validasi `name = command.name.trim()` (`1..255` char) → gagal lempar `InvalidUserInputException` (`400`).
  3. Validasi kekuatan `initialPassword` (min 12 karakter, max 128 karakter, kombinasi huruf besar, huruf kecil, angka, dan simbol; lihat Bagian 5) → gagal lempar `InvalidUserInputException` (`400`).
  4. Hitung `passwordHash = await passwordHasher.hash(command.initialPassword)` **di luar transaksi** agar Argon2id (~100ms) tidak menahan koneksi/lock DB.
- **Transaction (`unitOfWork.execute`)**:
  1. Cek `existing = await userRepo.findByEmail(email.getValue(), tx)` → jika ada, lempar `DuplicateResourceException('DUPLICATE_USER_EMAIL', ...)` (`409`).
  2. Buat entitas `new User({ id: idGenerator.generateUuid(), email, name, status: initialStatus, emailVerifiedAt: initialStatus === 'ACTIVE' ? now : null, passwordChangedAt: now, createdAt: now, updatedAt: now })`.
  3. `await userRepo.save(user, tx)`.
  4. `await userCredentialRepo.setPasswordHash(user.id, passwordHash, now, tx)`.
  5. `await businessAuditLogger.append({ actorId: actor.userId, action: 'USER_CREATED', resourceType: 'User', resourceId: user.id, payloadAfter: { email: email.getValue(), name: user.name, status: user.status }, ipAddress, userAgent }, tx)` — **NEVER log `initialPassword` atau `passwordHash`**.
  6. `await securityEventLogger.append({ userId: user.id, eventType: 'USER_ACCOUNT_CREATED', severity: 'INFO', ipAddress, userAgent, metadata: { createdBy: actor.userId, status: user.status } }, tx)`.

### 4.4 `UpdateUserUseCase`
- **Input (`UpdateUserCommand`)**: `{ actor: ActorContext, targetUserId: string, name: string, email: string, ipAddress?: string | null, userAgent?: string | null }`
- **Output**: `Promise<UserDetailResult>`
- **Authorization**: `actor.effectivePermissions.includes('users.manage')` + hierarchical guard: jika target memiliki active role `super-admin` dan actor bukan `super-admin` → `PermissionDeniedException('super-admin.user_management')` (`403`).
- **Transaction (`unitOfWork.execute`)**:
  1. `targetUser = await userRepo.findByIdForUpdate(targetUserId, tx)` → jika `!targetUser || targetUser.isDeleted()` → `EntityNotFoundException('User', targetUserId)` (`404`).
  2. Cek hierarki Super Admin (`roleRepo.findActiveRolesByUserId(targetUser.id, tx)`).
  3. Validasi `name` (`1..255`) dan `EmailAddress.create(command.email)`.
  4. Jika `email` berubah: cek `userRepo.findByEmail(newEmail.getValue(), tx)` → jika milik user lain → `DuplicateResourceException('DUPLICATE_USER_EMAIL', ...)` (`409`).
  5. Jika tidak ada perubahan (`name` & `email` identik) → **idempotent no-op** (skip save & audit).
  6. Panggil `targetUser.updateName(name, now)` & `targetUser.updateEmail(newEmail, now)` → `userRepo.save(targetUser, tx)` → `businessAuditLogger.append({ action: 'USER_UPDATED', payloadBefore, payloadAfter }, tx)`.
  7. **TIDAK mengubah `passwordHash` maupun `status`.**

### 4.5 `ActivateUserUseCase`
- **Input (`ActivateUserCommand`)**: `{ actor: ActorContext, targetUserId: string, reason?: string | null, ipAddress?: string | null, userAgent?: string | null }`
- **Output**: `Promise<UserStatusChangeResult>` (`revokedSessionsCount: 0`)
- **Authorization**: `actor.effectivePermissions.includes('users.manage')` + hierarchical guard terhadap target `super-admin`.
- **Transaction (`unitOfWork.execute`)**:
  1. `targetUser = await userRepo.findByIdForUpdate(targetUserId, tx)` → jika `!targetUser || targetUser.isDeleted()` → `404 EntityNotFoundException`.
  2. Cek hierarki Super Admin.
  3. **Idempotency**: Jika `targetUser.isActive()` → return sukses no-op (tanpa save/audit duplikat).
  4. Status asal yang diizinkan: `PENDING_VERIFICATION`, `SUSPENDED`, `DEACTIVATED` → panggil `targetUser.activate(now)` → `userRepo.save(targetUser, tx)`.
  5. Catat `businessAuditLogger.append({ action: 'USER_ACTIVATED', payloadBefore: { status: prevStatus }, payloadAfter: { status: 'ACTIVE', reason } }, tx)` + `securityEventLogger.append({ eventType: 'USER_ACCOUNT_ACTIVATED', severity: 'INFO', ... }, tx)`.

### 4.6 `SuspendUserUseCase`
- **Input (`SuspendUserCommand`)**: `{ actor: ActorContext, targetUserId: string, reason: string, ipAddress?: string | null, userAgent?: string | null }`
- **Output**: `Promise<UserStatusChangeResult>`
- **Authorization**: `actor.effectivePermissions.includes('users.suspend')` + hierarchical guard (HR Manager / non-Super-Admin dilarang suspend Super Admin → `403`).
- **Pre-Transaction Validation**: `reason = command.reason.trim()` wajib non-kosong (`1..500` char), gagal → `InvalidUserInputException` (`400`).
- **Transaction (`unitOfWork.execute`) — Lock Order Ketat**:
  1. `await unitOfWork.acquireAdvisoryLock(RBAC_LOCK_NAMESPACE, SUPER_ADMIN_MEMBERSHIP_LOCK_KEY, tx)` *(1042, 1 — SELALU PERTAMA!)*.
  2. `targetUser = await userRepo.findByIdForUpdate(targetUserId, tx)` → jika `!targetUser || targetUser.isDeleted()` → `404`.
  3. `targetRoles = await roleRepo.findActiveRolesByUserId(targetUser.id, tx)`.
  4. Hierarchical guard: jika `targetIsSuperAdmin && !actorIsSuperAdmin` → `403 PermissionDeniedException`.
  5. **Idempotency**: Jika `targetUser.isSuspended()` → return `{ userId, status: 'SUSPENDED', revokedSessionsCount: 0, updatedAt }` (no-op tanpa audit/security event duplikat).
  6. **Last Active Super Admin Protection**: Jika `targetUser.isActive() && targetIsSuperAdmin`: cek `activeSuperAdmins = await roleRepo.countActiveUsersByRoleSlug('super-admin', tx)`. Jika `activeSuperAdmins <= 1` → lempar `LastSuperAdminProtectedException()` (`409 LAST_SUPER_ADMIN_PROTECTED`).
  7. `targetUser.suspend(now)` → `await userRepo.save(targetUser, tx)`.
  8. `revokedSessionsCount = await userSessionRepo.revokeAllUserSessions(targetUser.id, 'ADMIN_REVOCATION', tx)`.
  9. `await businessAuditLogger.append({ action: 'USER_SUSPENDED', payloadBefore: { status: prevStatus }, payloadAfter: { status: 'SUSPENDED', reason, revokedSessionsCount } }, tx)`.
  10. `await securityEventLogger.append({ userId: targetUser.id, eventType: 'USER_ACCOUNT_SUSPENDED', severity: 'WARN', metadata: { suspendedBy: actor.userId, reason, revokedSessionsCount } }, tx)`.

### 4.7 `DeactivateUserUseCase`
- **Input (`DeactivateUserCommand`)**: `{ actor: ActorContext, targetUserId: string, reason?: string | null, ipAddress?: string | null, userAgent?: string | null }`
- **Output**: `Promise<UserStatusChangeResult>`
- **Authorization**: `actor.effectivePermissions.includes('users.deactivate')` + hierarchical guard (HR Manager / non-Super-Admin dilarang deactivate Super Admin → `403`).
- **Transaction (`unitOfWork.execute`) — Lock Order Ketat**:
  1. `await unitOfWork.acquireAdvisoryLock(RBAC_LOCK_NAMESPACE, SUPER_ADMIN_MEMBERSHIP_LOCK_KEY, tx)` *(1042, 1 — SELALU PERTAMA!)*.
  2. `targetUser = await userRepo.findByIdForUpdate(targetUserId, tx)` → jika `!targetUser || targetUser.isDeleted()` → `404`.
  3. `targetRoles = await roleRepo.findActiveRolesByUserId(targetUser.id, tx)`.
  4. Hierarchical guard: jika `targetIsSuperAdmin && !actorIsSuperAdmin` → `403 PermissionDeniedException`.
  5. **Idempotency**: Jika `targetUser.isDeactivated()` → return `{ userId, status: 'DEACTIVATED', revokedSessionsCount: 0, updatedAt }` (no-op tanpa audit/security event duplikat).
  6. **Last Active Super Admin Protection**: Jika `targetUser.isActive() && targetIsSuperAdmin`: cek `countActiveUsersByRoleSlug('super-admin', tx)`. Jika `<= 1` → lempar `LastSuperAdminProtectedException()` (`409 LAST_SUPER_ADMIN_PROTECTED`).
  7. `targetUser.deactivate(now)` → `await userRepo.save(targetUser, tx)`.
  8. `revokedSessionsCount = await userSessionRepo.revokeAllUserSessions(targetUser.id, 'ADMIN_REVOCATION', tx)`.
  9. `await businessAuditLogger.append({ action: 'USER_DEACTIVATED', payloadBefore: { status: prevStatus }, payloadAfter: { status: 'DEACTIVATED', reason, revokedSessionsCount } }, tx)`.
  10. `await securityEventLogger.append({ userId: targetUser.id, eventType: 'USER_ACCOUNT_DEACTIVATED', severity: 'WARN', metadata: { deactivatedBy: actor.userId, reason, revokedSessionsCount } }, tx)`.

---

## 5. Initial Password & Credential Lifecycle

Sesuai keputusan Product Owner (**Admin menetapkan initial password ketika membuat user**):
1. **Password Policy Usulan** (ditegakkan di Zod DTO & defense-in-depth di `CreateUserUseCase`):
   - Panjang: minimal **12 karakter**, maksimal **128 karakter** (mencegah Argon2id CPU DoS).
   - Kompleksitas: minimal 1 huruf besar (`A-Z`), 1 huruf kecil (`a-z`), 1 angka (`0-9`), dan 1 karakter simbol (`[^A-Za-z0-9]`).
   - Tidak di-trim (spasi yang disengaja di password valid, sesuai NIST SP 800-63B).
2. **Hashing & Storage**:
   - Di-hash menggunakan `Argon2PasswordHasher.hash(initialPassword)` **sebelum** memulai transaksi DB.
   - Disimpan atomik bersama `User` melalui `userCredentialRepo.setPasswordHash(user.id, passwordHash, now, tx)`.
3. **Zero Leakage Guarantees**:
   - `initialPassword` dan `passwordHash` **TIDAK PERNAH** ditulis ke `business_audit_logs`, `security_event_logs`, application logs, error messages, atau HTTP response body.
4. **Di Luar Scope Stage 3C.4**: Password reset token, email invitation, self-service change password, dan `forcePasswordChange` flag tidak dibuat pada tahap ini.

---

## 6. User Lifecycle State Transition Matrix

| Status Asal | `ActivateUser` | `SuspendUser` | `DeactivateUser` | `UpdateUser` |
|---|:---:|:---:|:---:|:---:|
| `ACTIVE` | `200` (idempotent no-op) | `ACTIVE → SUSPENDED` + revoke sessions *(Last SA check)* | `ACTIVE → DEACTIVATED` + revoke sessions *(Last SA check)* | ✅ |
| `PENDING_VERIFICATION` | `PENDING_VERIFICATION → ACTIVE` | `PENDING_VERIFICATION → SUSPENDED` + revoke sessions | `PENDING_VERIFICATION → DEACTIVATED` + revoke sessions | ✅ |
| `SUSPENDED` | `SUSPENDED → ACTIVE` | `200` (idempotent no-op) | `SUSPENDED → DEACTIVATED` + revoke sessions | ✅ |
| `DEACTIVATED` | `DEACTIVATED → ACTIVE` | `DEACTIVATED → SUSPENDED` + revoke sessions | `200` (idempotent no-op) | ✅ |
| Soft-Deleted (`deletedAt !== null`) | `404 RESOURCE_NOT_FOUND` | `404 RESOURCE_NOT_FOUND` | `404 RESOURCE_NOT_FOUND` | `404 RESOURCE_NOT_FOUND` |

---

## 7. Authorization / Permission Matrix

Menggunakan 100% canonical permissions yang sudah ada di `docs/RBAC.md` (**0 permission baru**):

| Use Case | HTTP Endpoint | Canonical Permission | Super Admin | HR Manager | Recruiter / Interviewer / Management | Scope / Kebijakan Khusus |
|---|---|---|:---:|:---:|:---:|---|
| `ListUsersUseCase` | `GET /api/v1/users` | `users.read` | ✅ | ✅ | ❌ | Exclude soft-deleted (`deletedAt: null`) |
| `GetUserDetailUseCase` | `GET /api/v1/users/:userId` | `users.read` | ✅ | ✅ | ❌ | Tanpa `passwordHash` |
| `CreateUserUseCase` | `POST /api/v1/users` | `users.manage` | ✅ | ❌ | ❌ | Initial password di-hash Argon2id |
| `UpdateUserUseCase` | `PATCH /api/v1/users/:userId` | `users.manage` | ✅ | ❌ | ❌ | Non-SA dilarang mengubah akun SA |
| `ActivateUserUseCase` | `POST /api/v1/users/:userId/activate` | `users.manage` | ✅ | ❌ | ❌ | Non-SA dilarang mengubah akun SA |
| `SuspendUserUseCase` | `POST /api/v1/users/:userId/suspend` | `users.suspend` | ✅ | ❌ | ❌ | Non-SA dilarang suspend SA; Last SA protected; auto-revoke sessions |
| `DeactivateUserUseCase` | `POST /api/v1/users/:userId/deactivate` | `users.deactivate` | ✅ | ❌ | ❌ | Non-SA dilarang deactivate SA; Last SA protected; auto-revoke sessions |

*(Catatan: Meskipun HR Manager tidak memiliki `users.manage`/`users.suspend`/`users.deactivate` pada default matrix, hierarchical guard `if (targetIsSuperAdmin && !actorIsSuperAdmin)` tetap ditegakkan di Use Case agar custom role yang diberi izin tersebut tetap tidak dapat melakukan privilege escalation / menonaktifkan Super Admin.)*

---

## 8. Last Active Super Admin Protection Design

- **Shared Advisory Lock**: Menggunakan konstanta yang sama dengan Stage 2.2 (`RBAC_LOCK_NAMESPACE = 1042`, `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY = 1`) via `unitOfWork.acquireAdvisoryLock(1042, 1, tx)`.
- **Urutan Lock Identik Lintas Modul (Anti-Deadlock)**:
  1. `pg_advisory_xact_lock(1042, 1)` (pertama)
  2. `users FOR UPDATE` (`userRepo.findByIdForUpdate(targetUserId, tx)`)
  3. Read active roles (`roleRepo.findActiveRolesByUserId(targetUserId, tx)`)
  4. Count active Super Admins (`roleRepo.countActiveUsersByRoleSlug('super-admin', tx)`)
- **Jaminan Concurrency**:
  - Dua request paralel `SuspendUser`/`DeactivateUser` terhadap 2 Super Admin terakhir terserialisasi pada advisory lock `(1042, 1)`: tepat satu berhasil (`200`) dan satu ditolak (`409 LAST_SUPER_ADMIN_PROTECTED`).
  - Request paralel `SuspendUser` pada SA #1 dan `DELETE /users/:sa2/roles/super-admin` pada SA #2 juga terserialisasi pada lock yang sama dengan urutan lock identik → nol deadlock, nol risiko 0 active Super Admin.

---

## 9. Session Revocation & Transaction Boundary

| Use Case | Transaction? | Locks | Revoke Sessions? | Business Audit Log | Security Event Log |
|---|:-:|---|:-:|---|---|
| `ListUsers` | Tidak | — | Tidak | — | — |
| `GetUserDetail` | Tidak | — | Tidak | — | — |
| `CreateUser` | Ya | Unique index `users_email_key` | Tidak | `USER_CREATED` | `USER_ACCOUNT_CREATED` (`INFO`) |
| `UpdateUser` | Ya | User `FOR UPDATE` | Tidak | `USER_UPDATED` (jika berubah) | — |
| `ActivateUser` | Ya | User `FOR UPDATE` | Tidak | `USER_ACTIVATED` (jika berubah) | `USER_ACCOUNT_ACTIVATED` (`INFO`) |
| `SuspendUser` | Ya | Advisory `(1042, 1)` → User `FOR UPDATE` | **Ya** (`'ADMIN_REVOCATION'`, atomik dalam `tx`) | `USER_SUSPENDED` (jika berubah) | `USER_ACCOUNT_SUSPENDED` (`WARN`) |
| `DeactivateUser` | Ya | Advisory `(1042, 1)` → User `FOR UPDATE` | **Ya** (`'ADMIN_REVOCATION'`, atomik dalam `tx`) | `USER_DEACTIVATED` (jika berubah) | `USER_ACCOUNT_DEACTIVATED` (`WARN`) |

- Semua pemanggilan repository di dalam `unitOfWork.execute` **WAJIB** meneruskan `tx` (tidak boleh memakai global Prisma client).
- Tidak ada automatic deadlock retry (sesuai keputusan arsitektur `PrismaUnitOfWork` Stage 3B.2).

---

## 10. HTTP Endpoint & DTO Contract

Semua 7 endpoint ditempatkan di **`UsersController`** (`@Controller('users')`) pada `IdentityAccessModule`, berdampingan tanpa konflik dengan `UserSessionsController` (`POST :userId/sessions/revoke`) dan `UserAccessController` (`:userId/roles`, `:userId/effective-permissions`).

### 10.1 Ringkasan 7 Endpoint

| Method | Path | Decorator | Request DTO (Zod `.strict()`) | Response Envelope & Status | Error Codes |
|---|---|---|---|---|---|
| `GET` | `/api/v1/users` | `@RequirePermissions('users.read')` | Query: `{ page=1, limit=20 (max 100), status?: UserStatus, search?: string (max 100) }` | `200` `ApiResponseHelper.paginated<UserSummaryDto>` | `400`, `401`, `403` |
| `GET` | `/api/v1/users/:userId` | `@RequirePermissions('users.read')` | Param: `userId` (UUID) | `200` `ApiResponseHelper.ok<UserDetailResult>` | `400`, `401`, `403`, `404` |
| `POST` | `/api/v1/users` | `@RequirePermissions('users.manage')` | Body: `{ email: string (max 255), name: string (1..255), initialPassword: string (12..128 + complexity), status?: 'ACTIVE' \| 'PENDING_VERIFICATION' }` | `201` `ApiResponseHelper.created<UserDetailResult>` | `400`, `401`, `403`, `409 DUPLICATE_USER_EMAIL` |
| `PATCH` | `/api/v1/users/:userId` | `@RequirePermissions('users.manage')` | Param: `userId` (UUID); Body: `{ name: string (1..255), email: string (max 255) }` | `200` `ApiResponseHelper.ok<UserDetailResult>` | `400`, `401`, `403`, `404`, `409 DUPLICATE_USER_EMAIL` |
| `POST` | `/api/v1/users/:userId/activate` | `@RequirePermissions('users.manage')` | Param: `userId` (UUID); Body (optional): `{ reason?: string \| null (max 500) }` | `200` `ApiResponseHelper.ok<UserStatusChangeResult>` | `400`, `401`, `403`, `404` |
| `POST` | `/api/v1/users/:userId/suspend` | `@RequirePermissions('users.suspend')` | Param: `userId` (UUID); Body: `{ reason: string (1..500) }` | `200` `ApiResponseHelper.ok<UserStatusChangeResult>` | `400`, `401`, `403`, `404`, `409 LAST_SUPER_ADMIN_PROTECTED` |
| `POST` | `/api/v1/users/:userId/deactivate` | `@RequirePermissions('users.deactivate')` | Param: `userId` (UUID); Body (optional): `{ reason?: string \| null (max 500) }` | `200` `ApiResponseHelper.ok<UserStatusChangeResult>` | `400`, `401`, `403`, `404`, `409 LAST_SUPER_ADMIN_PROTECTED` |

### 10.2 Security Headers & CSRF
- **No-Store**: Terapkan `AuthNoStoreMiddleware` (atau `UsersNoStoreMiddleware`) untuk memasang `Cache-Control: no-store` dan `Pragma: no-cache` pada seluruh 7 endpoint `/users` (termasuk `GET` dan response error), tanpa memengaruhi `HealthController`.
- **CSRF**: Seluruh 5 endpoint mutasi (`POST`, `PATCH`) otomatis dilindungi oleh global `CsrfOriginGuard` untuk request berbasis cookie (`Origin` allowlist + `X-Requested-With: XMLHttpRequest`) dan exempt untuk Bearer.

---

## 11. Database Impact Assessment

- **Schema Migration Needed?** **TIDAK (0 migration dibutuhkan)**.
- Tabel `users` sudah memiliki seluruh kolom dan constraint (`users_email_key`, `chk_users_email_normalized`, `users_status_idx`, `password_hash`, `password_changed_at`, `email_verified_at`, `deleted_at`).
- Tabel `user_sessions`, `user_roles`, `roles`, `business_audit_logs`, dan `security_event_logs` sudah siap tanpa perubahan.

---

## 12. Unit Test Scenario Matrix (Stage 3C.4-B & 3C.4-C)

1. **Application Unit Tests (`user-management.application.test.ts`)**:
   - Happy path ke-7 Use Case (termasuk pagination clamping `ListUsers`, active roles di `GetUserDetail`, Argon2id hashing di luar tx pada `CreateUser`, no-op pada `UpdateUser`/`ActivateUser`/`SuspendUser`/`DeactivateUser`).
   - Invalid email (`InvalidEmailException`), weak/short password, blank name/reason (`InvalidUserInputException`).
   - Duplicate email pada `CreateUser` & `UpdateUser` (`DuplicateResourceException`).
   - Target user not found & soft-deleted user (`EntityNotFoundException`).
   - Permission denied untuk Recruiter/Interviewer/Management & HR Manager tanpa `users.manage`/`users.suspend`/`users.deactivate`.
   - Non-Super-Admin dengan `users.manage`/`users.suspend`/`users.deactivate` mencoba memodifikasi/suspend/deactivate Super Admin → `403 PermissionDeniedException`.
   - Last Active Super Admin protection pada `SuspendUser` & `DeactivateUser` → `LastSuperAdminProtectedException` + verifikasi lock order `(1042, 1)` sebelum `findByIdForUpdate` + zero session revocation / zero spurious audit.
   - Session revocation (`revokeAllUserSessions(..., 'ADMIN_REVOCATION', tx)`) dan transaction rollback saat audit/security event gagal.
   - Verifikasi `initialPassword` & `passwordHash` tidak pernah muncul di output DTO, audit payload, maupun security event metadata.
2. **HTTP Presentation Unit Tests (`user-management-http.unit.test.ts`)**:
   - Seluruh Zod schemas valid/invalid, UUID, pagination defaults/max, `.strict()` unknown fields, password complexity, optional body pada `activate`/`deactivate`.
   - Permission decorators pada 7 route, delegasi exact commands/queries, HTTP status `200`/`201`, response envelope, dan `no-store` headers pada sukses & error.

---

## 13. PostgreSQL HTTP E2E Scenario Matrix (Stage 3C.4-D)

Menggunakan real NestJS `AppModule` + real PostgreSQL `mso_recruitment` (`verifyTargetDatabase` + surgical cleanup):
1. **All 7 Endpoints Lifecycle**: `POST /users` (201) → login dengan initial password via `POST /auth/login` (200!) → `GET /users` → `GET /users/:id` → `PATCH /users/:id` → `POST /users/:id/suspend` (verifikasi login/session langsung ditolak `401 SESSION_REVOKED` & `ACCOUNT_UNAVAILABLE`) → `POST /users/:id/activate` (login kembali sukses!) → `POST /users/:id/deactivate`.
2. **RBAC & CSRF**: HR Manager dapat `GET /users` & `GET /users/:id` (`200`), ditolak `403` pada mutasi; Recruiter ditolak `403` di semua endpoint; cookie mutation tanpa CSRF ditolak `403 CSRF_VALIDATION_FAILED`; Bearer mutation exempt.
3. **Concurrent Last Super Admin Protection (2+ independent `PrismaClient`s)**:
   - Deterministic `pg_locks` advisory lock `(1042, 1)` barrier saat `SuspendUser` / `DeactivateUser`.
   - Dual independent NestJS HTTP apps: concurrent `DeactivateUser` pada SA #1 & `SuspendUser` pada SA #2 (serta `DeactivateUser` pada SA #1 vs `DELETE /roles/super-admin` pada SA #2) → tepat satu `200` dan satu `409 LAST_SUPER_ADMIN_PROTECTED`, tepat 1 active Super Admin tersisa di PostgreSQL.
4. **Concurrent Duplicate Email Race**: Dua paralel `POST /users` dengan email sama → tepat satu `201` dan satu `409 DUPLICATE_USER_EMAIL` (jika OQ-3C4-04 disetujui).
5. **Transaction Rollback Atomicity**: Simulasi kegagalan `businessAuditLogger`/`securityEventLogger` mid-tx → status user, `password_hash`, `user_sessions`, dan audit/security logs seluruhnya rollback.

---

## 14. Frozen Layer Impact Assessment

| Frozen File / Layer | Dampak | Kategori |
|---|---|---|
| Domain `User`, `EmailAddress`, `UserAccessPolicy` | **0 perubahan** (jika OQ-3C4-02 = Opsi A) | Frozen Utuh |
| Stage 2.2 Access Management Use Cases & Stage 3C.3 Controllers | **0 perubahan** *(hanya import konstanta `RBAC_LOCK_NAMESPACE` & `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY`)* | Frozen Utuh |
| `GlobalExceptionFilter`, Guards, `ZodValidationPipe`, `ApiResponseHelper` | **0 perubahan** | Frozen Utuh |
| `PrismaUnitOfWork`, `PrismaUserSessionRepository`, `PrismaRoleRepository`, `Argon2PasswordHasher` | **0 perubahan** | Frozen Utuh |
| `IUserCredentialRepository` & `PrismaUserCredentialRepository` | Penambahan 1 method aditif `setPasswordHash(userId, hash, changedAt, tx)` | **PROPOSED ADDITIVE CHANGE (Memerlukan Persetujuan PO)** |
| `PrismaUserRepository.save()` | Mapping `P2002` (`users_email_key`) → `DuplicateResourceException('DUPLICATE_USER_EMAIL')` | **PROPOSED ADDITIVE CHANGE (OQ-3C4-04)** |

---

## 15. Open Questions / Product Owner Decisions

| ID | Topik | Opsi | Rekomendasi |
|---|---|---|---|
| **OQ-3C4-01** | Apakah `POST /api/v1/users` menerima `roleSlugs` awal sekaligus, atau role ditetapkan terpisah melalui `PUT /api/v1/users/:userId/roles` (Stage 3C.3)? | **Opsi A**: `POST /api/v1/users` fokus membuat user + credential saja (separation of concerns; role assignment menggunakan endpoint Stage 3C.3 yang sudah live dan teruji).<br>**Opsi B**: `POST /api/v1/users` menerima `roleSlugs?: string[]` opsional dalam satu transaksi (mensyaratkan `roles.assign` tambahan & `RoleAssignmentPolicy`). | **Opsi A** (lebih bersih, zero duplikasi logika `AssignUserRolesUseCase`, zero coupling ke lock role di `CreateUser`). |
| **OQ-3C4-02** | Field `username` pada `CreateUser` & `UpdateUser` | **Opsi A**: Tidak diekspos pada MVP 3C.4 (`username` tetap `null`), mempertahankan Domain `User` dan `PrismaUserRepository` 100% frozen.<br>**Opsi B**: Tambahkan `username` ke Domain `User` & `PrismaUserRepository`. | **Opsi A** (login RMS berbasis email, menjaga strict freeze Domain `User`). |
| **OQ-3C4-03** | Status awal user pada `CreateUser` | **Opsi A**: Default `ACTIVE` (opsional `PENDING_VERIFICATION`), sehingga user yang dibuat admin dengan initial password dapat langsung login.<br>**Opsi B**: Selalu `PENDING_VERIFICATION` (memerlukan panggilan `ActivateUser` terpisah sebelum bisa login). | **Opsi A** (karena admin sudah menetapkan initial password dan belum ada flow email verification pada MVP). |
| **OQ-3C4-04** | Izin ekstensi aditif pada frozen adapters (`IUserCredentialRepository.setPasswordHash` + mapping `P2002` pada `PrismaUserRepository.save()`) | **Opsi A**: Setujui kedua perubahan aditif minimal tersebut.<br>**Opsi B**: Hanya setujui `IUserCredentialRepository.setPasswordHash` (terima perilaku existing `P2002` pada race condition). | **Opsi A** (keduanya sangat kecil, aditif, zero breaking change, dan menjamin `409 DUPLICATE_USER_EMAIL` deterministik pada race condition). |
| **OQ-3C4-05** | `reason` pada `DeactivateUser` & `ActivateUser` | **Opsi A**: `SuspendUser` mewajibkan `reason` (non-empty); `DeactivateUser` dan `ActivateUser` menerima `reason` opsional (`string \| null`).<br>**Opsi B**: Ketiganya mewajibkan `reason`. | **Opsi A** (konsisten dengan `DeactivateCustomRoleUseCase` Stage 2.2 yang menerima `reason` opsional, sementara suspend keamanan wajib alasan). |

---

## 16. Recommended Implementation Sequence for Stage 3C.4

1. **Stage 3C.4-B — User Management Application Layer & Unit Tests**:
   - Terapkan ekstensi aditif yang disetujui PO (`IUserCredentialRepository.setPasswordHash`, optional `P2002` mapping di `PrismaUserRepository`).
   - Implementasikan 7 Use Cases + DTOs + Application Exceptions di `apps/api/src/modules/identity-access/application/`.
   - Wire 7 Use Cases di `IdentityAccessModule`.
   - Implementasikan Application Unit Tests + regression + typecheck/lint/build.
2. **Stage 3C.4-C — User Management HTTP Presentation & Unit Tests**:
   - Implementasikan `UsersController` (`@Controller('users')`), Zod DTOs, dan registrasi `no-store` middleware untuk 7 route di `IdentityAccessModule`.
   - Implementasikan HTTP Presentation Unit Tests + regression + typecheck/lint/build.
3. **Stage 3C.4-D — PostgreSQL-Backed HTTP E2E Testing**:
   - Implementasikan PostgreSQL HTTP E2E suites (7 endpoints lifecycle + login with initial password, RBAC, CSRF, concurrent Last Super Admin protection dengan 2+ `PrismaClient`s, session revocation atomicity, mid-tx rollback, duplicate email race) + full regression report.

---

*Stage 3C.4-A selesai. Menunggu review serta keputusan eksplisit Product Owner atas OQ-3C4-01 s.d. OQ-3C4-05 sebelum memulai Stage 3C.4-B.*
