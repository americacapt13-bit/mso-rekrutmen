# Stage 3C.2 — HTTP Authentication: Current-State Repository Audit

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.2 Phase 1 (Current-State Audit & Implementation Planning)  
**Mode:** READ-ONLY — AUDIT AND PLANNING ONLY (No Implementation Performed)  
**Date:** 2026-11-19  

---

## 1. Executive Summary

This document presents a verified, source-code-level audit of the `mso-rektrutmen` backend (`apps/api`) as a prerequisite for **Stage 3C.2 — HTTP Authentication**.

### Headline Audit Findings
1. **Persistence & Access Management Foundation Is Ready**: `PrismaService`, `PrismaUnitOfWork` (`maxWait: 5000ms`, `timeout: 10000ms`), 5 Prisma repository adapters (`User`, `Role`, `Permission`, `BusinessAuditLog`, `SecurityEventLog`), `CryptoIdGenerator`, `SystemClockAdapter`, and all 12 Access Management Use Cases are implemented, wired in NestJS DI, and verified against PostgreSQL (Stages 3B.1–3B.5).
2. **Zero HTTP Authentication/Security Components Exist Yet**: No `AuthController`, `AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `GlobalExceptionFilter`, `ZodValidationPipe`, `cookie-parser`, or RS256 `ITokenService` adapter exists in `apps/api/src/`.
3. **No `user_sessions` Table or Repository Adapter Exists Yet**: `apps/api/prisma/schema.prisma` has 17 models across 7 migrations (including `business_audit_logs` and `security_event_logs`), but `user_sessions` has not been created yet (design approved under **SM-04**; awaiting Stage 3C.2-A execution approval).
4. **Critical Application-Layer Blocker Identified (`AUTH-01`)**: `LoginUseCase` and `RefreshSessionTokenUseCase` do **not** exist in `apps/api/src/modules/identity-access/application/use-cases/` (only 5 Identity-Access use cases exist). Furthermore, frozen `User` and `IUserRepository` intentionally do **not** expose `passwordHash`, so `LoginUseCase` requires an explicit Project Owner decision on how credential hashes are read without modifying frozen contracts (e.g., a new additive `IUserCredentialRepository` port).

---

## 2. Repository Current-State Audit (11 Required Areas)

### 2.1 NestJS Application Structure & Modules
- **Status**: **Sudah tersedia (parsial)**
- **Locations & Symbols**:
  - [`apps/api/src/main.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/main.ts) (`bootstrap`)
  - [`apps/api/src/app.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/app.module.ts) (`AppModule`)
  - [`apps/api/src/health/health.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/health/health.module.ts) & [`health.controller.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/health/health.controller.ts) (`HealthController`)
  - [`apps/api/src/modules/access-management/access-management.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/access-management.module.ts) (`AccessManagementModule`)
- **Evidence**: `AppModule` imports `PrismaModule`, `PersistenceModule`, `HealthModule`, and `AccessManagementModule`. `main.ts` sets global prefix `api/v1`, enables shutdown hooks, and configures CORS (`origin: [env.corsOrigin], credentials: true`). There is no `IdentityAccessModule` and no `AuthController`.
- **Impact on Stage 3C.2**: `IdentityAccessModule` must be created and imported in `AppModule`; `HealthController` routes must be marked `@Public()` once global `AccessTokenAuthGuard` and `PermissionsGuard` are registered.

### 2.2 Authentication Controllers, Guards, Strategies, Middleware, Decorators & DTOs
- **Status**: **Belum tersedia**
- **Locations**: None exist in `apps/api/src/`. Only `apps/api/src/common/config/` and `apps/api/src/common/domain/` exist under `common/`.
- **Evidence**: Directory scan of `apps/api/src/` confirms zero files under `common/http/`, zero guards, zero decorators (`@Public`, `@CurrentActor`, `@RequestMetadata`, `@RequirePermissions`, `@RequireAnyPermission`), zero auth controllers, and zero HTTP DTOs.
- **Impact on Stage 3C.2**: All shared HTTP security primitives and `AuthController` + Zod HTTP DTOs must be built in Stage 3C.2-E and Stage 3C.2-F.

### 2.3 `ITokenService` & Related Adapters (`IPasswordHasher`)
- **Status**: **Belum tersedia (Port tersedia, Adapter belum)**
- **Locations & Symbols**:
  - [`apps/api/src/application/ports/services/token.service.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/token.service.port.ts) (`ITokenService`, `AccessTokenClaims`, `AccessTokenResult`, `GeneratedOpaqueToken`)
  - [`apps/api/src/application/ports/services/password-hasher.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/password-hasher.port.ts) (`IPasswordHasher`)
  - [`apps/api/src/infrastructure/services/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/services/index.ts) (exports only `CryptoIdGenerator` and `SystemClockAdapter`)
- **Evidence**: `ITokenService` defines `generateAccessToken`, `verifyAccessToken`, `generateRefreshToken`, `generatePasswordResetToken`, and `hashToken`. No concrete RS256 JWT or Argon2id adapter exists, and [`apps/api/package.json`](file:///d:/laragon/www/mso-rektrutmen/apps/api/package.json) has no JWT (`jose` / `jsonwebtoken`) or password-hashing (`argon2`) package installed.
- **Impact on Stage 3C.2**: Concrete RS256 `ITokenService` adapter (and `IPasswordHasher` adapter if `LoginUseCase` is included) must be implemented and registered in DI (Stage 3C.2-C).

### 2.4 `IUserSessionRepository` & Adapter Status
- **Status**: **Belum tersedia (Port & Domain tersedia; Schema & Adapter belum)**
- **Locations & Symbols**:
  - Frozen Port: [`apps/api/src/application/ports/repositories/identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts) (`IUserSessionRepository` — 9 methods: `create`, `findById`, `findByTokenHash`, `findByTokenHashForUpdate`, `update`, `revokeSession`, `revokeTokenFamily`, `revokeAllUserSessions`, `deleteExpiredSessions`).
  - Frozen Domain: [`apps/api/src/modules/identity-access/domain/entities/user-session.entity.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/entities/user-session.entity.ts) (`UserSession`, `SLIDING_DURATION_MS = 14d`, `ABSOLUTE_DURATION_MS = 30d`, `SessionRevokeReason`).
  - Prisma Schema & Migrations: [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma) and `apps/api/prisma/migrations/` (7 migrations ending with `20261119144500_add_audit_and_security_event_logs`). No `user_sessions` model/table exists.
- **Impact on Stage 3C.2**: Requires Stage 3C.2-A (`UserSession` Prisma model + SQL migration per approved SM-04) followed by Stage 3C.2-B (`PrismaUserSessionRepository` + DI wiring + PostgreSQL integration tests).

### 2.5 `IUnitOfWork` & Transaction Foundation
- **Status**: **Sudah tersedia**
- **Locations & Symbols**:
  - [`apps/api/src/infrastructure/database/prisma-unit-of-work.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-unit-of-work.ts) (`PrismaUnitOfWork`, `PRISMA_TX_MAX_WAIT_MS = 5000`, `PRISMA_TX_TIMEOUT_MS = 10000`)
  - [`apps/api/src/infrastructure/database/prisma-transaction-context.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-transaction-context.ts) (`PrismaTransactionContext`, `resolvePrismaClient`)
  - [`apps/api/src/infrastructure/database/database-error.mapper.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/database-error.mapper.ts) (`mapPrismaDatabaseError` — maps `40P01`, `55P03`, `P2034`)
- **Evidence**: Verified in Stage 3B.5 (19 PostgreSQL integration tests passing). Enforces `maxWait: 5000ms`, `timeout: 10000ms`, no automatic whole-transaction retry, and fail-closed `InvalidTransactionContextException`.
- **Impact on Stage 3C.2**: Ready for immediate reuse by `PrismaUserSessionRepository`, `RefreshSessionTokenUseCase`, `LoginUseCase`, and logout/revocation use cases.

### 2.6 Dependency Injection & Port Token Registration
- **Status**: **Sudah tersedia (perlu penambahan token auth/session)**
- **Locations & Symbols**:
  - [`apps/api/src/infrastructure/di/port.tokens.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/di/port.tokens.ts) (8 `Symbol.for(...)` tokens: `UNIT_OF_WORK_PORT`, `USER_REPOSITORY_PORT`, `ROLE_REPOSITORY_PORT`, `PERMISSION_REPOSITORY_PORT`, `BUSINESS_AUDIT_LOG_REPOSITORY_PORT`, `SECURITY_EVENT_LOG_REPOSITORY_PORT`, `ID_GENERATOR_PORT`, `CLOCK_PORT`).
  - [`apps/api/src/infrastructure/persistence/persistence.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/persistence/persistence.module.ts) (`@Global() PersistenceModule`).
- **Evidence**: All 8 existing tokens resolve cleanly (`nestjs-di-wiring.test.ts` passes). Missing tokens: `USER_SESSION_REPOSITORY_PORT`, `TOKEN_SERVICE_PORT`, `PASSWORD_HASHER_PORT` (and `USER_CREDENTIAL_REPOSITORY_PORT` if `AUTH-01` Option A is approved).
- **Impact on Stage 3C.2**: Additive Symbol tokens and providers must be added in Stages 3C.2-B and 3C.2-C without modifying existing tokens.

### 2.7 User, Role, Permission & Relevant Database Relations
- **Status**: **Sudah tersedia (catatan: `passwordHash` tidak diekspos di `IUserRepository`)**
- **Locations & Symbols**:
  - `schema.prisma`: `User` (`users`, has `passwordHash String?`), `Role` (`roles`), `Permission` (`permissions`), `UserRole` (`user_roles`), `RolePermission` (`role_permissions`), `BusinessAuditLog` (`business_audit_logs`), `SecurityEventLog` (`security_event_logs`).
  - Adapters: `PrismaUserRepository`, `PrismaRoleRepository` (`findRolesByUserId`), `PrismaPermissionRepository` (`findByRoleIds`).
  - Domain: `User.ensureCanAuthenticate()`, `RoleAssignmentAggregate.activeRoles`.
- **Evidence**: `PrismaUserRepository.toDomain()` maps `users` to `User`, omitting `passwordHash` because `User` intentionally does not store credential hashes. **COR-02 Verified**: `IUserRepository.updateLastLogin(userId: string, loginAt: Date, tx?: ITransactionContext): Promise<void>` **is already present** in frozen [`identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts#L28-L32) and implemented in [`prisma-user.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-user.repository.ts#L147-L161) (no additive port needed for `updateLastLogin`). Also `apps/api/prisma/seed.ts` seeds only the 5 system roles (`permissions` and `role_permissions` are empty in baseline DB).
- **Impact on Stage 3C.2**: `AccessTokenAuthGuard` can immediately build live `ActorContext` using `IUserRepository.findById` + `IRoleRepository.findRolesByUserId` + `RoleAssignmentAggregate.activeRoles` + `IPermissionRepository.findByRoleIds`. However, `LoginUseCase` requires a credential-read port (**Blocker `AUTH-01`**).

### 2.8 Identity-Access & Access Management Use Cases
- **Status**: **Access Management lengkap (12/12); Identity-Access parsial (5 ada, 2 belum ada)**
- **Locations & Symbols**:
  - Access Management (`apps/api/src/modules/access-management/application/use-cases/`): All 12 frozen Use Cases exist and are wired in `AccessManagementModule`.
  - Identity-Access (`apps/api/src/modules/identity-access/application/use-cases/`):
    - **Existing (5)**: `LogoutCurrentSessionUseCase`, `LogoutAllOwnSessionsUseCase`, `AdminRevokeUserSessionsUseCase`, `RequestPasswordResetUseCase`, `GetCurrentUserUseCase`.
    - **Missing (2)**: `LoginUseCase`, `RefreshSessionTokenUseCase`.
- **Evidence**: Verified via [`apps/api/src/modules/identity-access/application/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/index.ts). Note also `GetCurrentUserUseCase` depends on `IMenuRepository` (no `PrismaMenuRepository` adapter exists yet).
- **Impact on Stage 3C.2**: `RefreshSessionTokenUseCase` and `LoginUseCase` must be implemented in Stage 3C.2-D before `AuthController` can expose `/auth/login` and `/auth/refresh`.

### 2.9 HTTP Exception Mapping & Validation Pipe
- **Status**: **Belum tersedia**
- **Locations & Symbols**:
  - Existing exceptions: `DomainException`, `ApplicationException`, `EntityNotFoundException`, `InvalidCredentialsException`, `TokenReuseDetectedException`, `DuplicateResourceException`, `SessionRevokedException`, `SessionExpiredException`, `User*Exception`, `PermissionDeniedException`, `Infrastructure*Exception`.
  - Shared contracts: [`packages/shared-types/src/api.ts`](file:///d:/laragon/www/mso-rektrutmen/packages/shared-types/src/api.ts) (`ApiResponse<T>`, `ApiErrorResponse`), [`packages/api-contracts/src/common.ts`](file:///d:/laragon/www/mso-rektrutmen/packages/api-contracts/src/common.ts) (`zod ^3.24.2`).
- **Evidence**: No `GlobalExceptionFilter` and no `ZodValidationPipe` exist in `apps/api/src/`. `zod` is not yet listed as a direct dependency of `apps/api/package.json`.
- **Impact on Stage 3C.2**: Must be implemented in Stage 3C.2-E (per approved `PO-01`).

### 2.10 Cookie, CORS, CSRF & Environment Configuration
- **Status**: **Parsial (CORS ada; Cookie, CSRF, Trust Proxy, JWT env belum ada)**
- **Locations & Symbols**:
  - [`apps/api/src/main.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/main.ts) (CORS `origin: [env.corsOrigin], credentials: true`)
  - [`apps/api/src/common/config/env.validator.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/config/env.validator.ts) & [`apps/api/.env.example`](file:///d:/laragon/www/mso-rektrutmen/apps/api/.env.example) (only `PORT_API`, `NODE_ENV`, `CORS_ORIGIN`, `DATABASE_URL`)
- **Evidence**: No `cookie-parser`, no `app.set('trust proxy', 'loopback')`, no `CsrfOriginGuard`, and no RS256 key/issuer/audience/cookie-secure environment variables validated at startup.
- **Impact on Stage 3C.2**: Must add `cookie-parser`, `trust proxy`, `CsrfOriginGuard`, and RS256 env validation in Stages 3C.2-C and 3C.2-E.

### 2.11 Unit, Integration & E2E Tests Related to Authentication
- **Status**: **Unit Domain/App parsial; Integration & E2E Auth belum tersedia**
- **Locations**:
  - Existing: `apps/api/test/domain/identity-access.domain.test.ts` (tests `EmailAddress`, `User`, `UserSession` rotation/expiry/revocation), `apps/api/test/application/identity-access.application.test.ts` (tests the 5 existing Identity-Access use cases with in-memory fakes), `apps/api/test/integration/postgres-test-harness.ts` (`verifyTargetDatabase`, `FixtureTracker`, `Deferred`).
  - Missing: PostgreSQL integration tests for `PrismaUserSessionRepository` & `RefreshSessionTokenUseCase`/`LoginUseCase`, unit tests for RS256 `ITokenService` & HTTP guards/filters/pipes, and HTTP E2E tests for auth flows.
- **Impact on Stage 3C.2**: Existing `node:test` + `tsx --test` + `verifyTargetDatabase()` + Node native `fetch()` (`PO-08`) harness can be extended cleanly without adding `supertest`.

---

## 3. Existing Implementation Inventory vs. Missing Components

| Component | Status | Action Needed in Stage 3C.2 |
| :--- | :---: | :--- |
| `PrismaService`, `PrismaUnitOfWork`, `resolvePrismaClient`, `mapPrismaDatabaseError` | ✅ Ready | Reuse as-is |
| `PrismaUserRepository`, `PrismaRoleRepository`, `PrismaPermissionRepository`, `PrismaBusinessAuditLogRepository`, `PrismaSecurityEventLogRepository` | ✅ Ready | Reuse as-is |
| `CryptoIdGenerator`, `SystemClockAdapter` | ✅ Ready | Reuse as-is |
| `UserSession` domain entity & `IUserSessionRepository` port | ✅ Frozen | Reuse as-is |
| `LogoutCurrentSessionUseCase`, `LogoutAllOwnSessionsUseCase`, `AdminRevokeUserSessionsUseCase` | ✅ Frozen | Wire into `IdentityAccessModule` & `AuthController` |
| `user_sessions` Prisma model & SQL migration (SM-04) | ❌ Missing | Build in **Stage 3C.2-A** |
| `PrismaUserSessionRepository` & `USER_SESSION_REPOSITORY_PORT` | ❌ Missing | Build in **Stage 3C.2-B** |
| RS256 `ITokenService` adapter, `IPasswordHasher` adapter, JWT env validator | ❌ Missing | Build in **Stage 3C.2-C** |
| `RefreshSessionTokenUseCase`, `LoginUseCase`, `IdentityAccessModule` | ❌ Missing | Build in **Stage 3C.2-D** *(Login gated on `AUTH-01`)* |
| `cookie-parser`, `AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `ZodValidationPipe`, `GlobalExceptionFilter`, decorators | ❌ Missing | Build in **Stage 3C.2-E** |
| `AuthController` (`/api/v1/auth/*` + admin revoke) & HTTP E2E suite | ❌ Missing | Build in **Stage 3C.2-F** |

---

## 4. Dependencies, Blockers & Technical Risks

### Blockers
1. **Blocker `AUTH-01` (Credential Read Port for `LoginUseCase`)**: Frozen `IUserRepository` and `User` do not expose `passwordHash`. Implementing `LoginUseCase` requires Project Owner approval to add a narrow, additive `IUserCredentialRepository` port (e.g., `findCredentialsByEmail(normalizedEmail): Promise<{ user: User; passwordHash: string | null } | null>`) without touching frozen `IUserRepository` or `User`.
2. **Blocker `AUTH-02` (Package Dependencies)**: `apps/api/package.json` requires installing `cookie-parser` + `@types/cookie-parser`, `zod` (direct dependency in `apps/api`), and crypto/password packages (`argon2` for Argon2id; `jose` or `jsonwebtoken` or Node built-in `node:crypto` for RS256 JWT).
3. **Blocker `AUTH-03` (RS256 Key Provisioning Format)**: `env.validator.ts` needs an approved convention for loading RS256 private/public keys (PEM env vars vs. file paths, plus `JWT_KEY_ID`, `JWT_ISSUER`, `JWT_AUDIENCE`).

### Technical Risks
1. **Reuse-Detection Rollback Trap**: Throwing `TokenReuseDetectedException` inside `PrismaUnitOfWork.execute()` would roll back `revokeTokenFamily` and the `CRITICAL` security log. *Mitigation*: Enforce the sentinel-result return pattern and verify with dedicated PostgreSQL integration tests.
2. **Global Guard Breaking `/health`**: Registering `AccessTokenAuthGuard` and `PermissionsGuard` globally via `APP_GUARD` will break `GET /api/v1/health/*` unless `HealthController` is annotated `@Public()`. *Mitigation*: Annotate `HealthController` in the same substage (3C.2-E) and cover with E2E test.
3. **Empty Baseline `permissions` / `role_permissions` in E2E**: Frozen `seed.ts` only seeds 5 system roles. *Mitigation*: Use `E2EFixtureTracker` to insert and safely clean up only test-created permissions, role-permissions, users, and sessions.

---

## 5. Project Owner Decisions (`AUTH-01` – `AUTH-05` — APPROVED)

*(Note: `AUTH-01` through `AUTH-04` are recorded as approved design decisions for their respective substages and do **not** authorize implementation of Substages B–F. Only **Stage 3C.2-A** is authorized under `AUTH-05`.)*

| ID | Topic | Approved Decision | Status |
| :-: | :--- | :--- | :---: |
| **AUTH-01** | **Credential Lookup for `LoginUseCase`** | **Option A** — Additive narrow port `IUserCredentialRepository` (`findCredentialsByEmail`) + `PrismaUserCredentialRepository` (zero modification to frozen `IUserRepository` / `User`). *(Target: Stage 3C.2-D)* | **APPROVED — Project Owner** |
| **AUTH-02** | **JWT & Password Hashing Libraries** | **Option A** — `jose` + `argon2` + `cookie-parser` + `@types/cookie-parser` + `zod`. *(Target: Stages 3C.2-C & 3C.2-E)* | **APPROVED — Project Owner** |
| **AUTH-03** | **RS256 Key Configuration** | **Option A** — PEM environment variables (`JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`) or file paths (`JWT_PRIVATE_KEY_PATH`, `JWT_PUBLIC_KEY_PATH`), plus `JWT_KEY_ID`, `JWT_ISSUER`, `JWT_AUDIENCE`. *(Target: Stage 3C.2-C)* | **APPROVED — Project Owner** |
| **AUTH-04** | **Scope of `GET /api/v1/auth/me`** | **Option A** — Defer `GET /api/v1/auth/me` (`GetCurrentUserUseCase`) until `PrismaMenuRepository` is built. | **APPROVED — Project Owner** |
| **AUTH-05** | **Plan & Substage A Authorization** | Approve implementation plan and authorize **Stage 3C.2-A ONLY** (`user_sessions` Prisma model & migration). Substages B–F remain gated. | **APPROVED — Project Owner** |
