# Stage 3C.1 — HTTP Presentation Design & Audit Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.1: HTTP Presentation Design (Rev. 2 — Post-Review Corrections)  
**Mode:** DESIGN ONLY — No Implementation Performed  
**Status:** Updated with PO-01..PO-08 Approvals & Review Corrections; Awaiting PO-09 Resolution & Final Sign-off  
**Date:** 2026-11-19  

---

## 1. Executive Summary

Stage 3C.1 audited the existing NestJS backend (`apps/api`), shared workspace packages (`packages/shared-types`, `packages/api-contracts`), Prisma schema, and architecture baselines, and produced the HTTP Presentation Layer design for exposing all **12 frozen Access Management Application Use Cases** in [`docs/architecture/STAGE-3C.1-HTTP-PRESENTATION-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/architecture/STAGE-3C.1-HTTP-PRESENTATION-DESIGN.md).

Following Project Owner review, this revision incorporates:
- All **8 approved decisions (`PO-01` through `PO-08`)**.
- **Correction A (Repository Contract Consistency)**: Replaced `findActiveRolesByUserId` in `AccessTokenAuthGuard` with the approved `IRoleRepository.findRolesByUserId(userId)` + domain `RoleAssignmentAggregate.activeRoles` + `IPermissionRepository.findByRoleIds(...)`.
- **Correction B (Update Custom Role Endpoint)**: Changed `PATCH /api/v1/roles/:roleId` to `PUT /api/v1/roles/:roleId` with explicit full metadata replacement (`name` required, `description` required nullable).
- **Correction C (Session Persistence Conflict — `PO-09`)**: Documented the exact conflict between `IUserSessionRepository` session validation and approved Stage 3A **DR-01** (which excluded `user_sessions`), adding **PO-09** as a pending decision with a separate schema approval gate before any `user_sessions` table may be created.
- **Correction D (E2E Fixture Strategy)**: Detailed unique, non-destructive fixture preparation and FK-safe cleanup for permissions, role-permission assignments, user-role assignments, and (post-PO-09) user sessions, without touching frozen `seed.ts`.

---

## 2. Files Inspected

### Application & NestJS Core
- [`apps/api/package.json`](file:///d:/laragon/www/mso-rektrutmen/apps/api/package.json) & [`package.json`](file:///d:/laragon/www/mso-rektrutmen/package.json)
- [`apps/api/tsconfig.json`](file:///d:/laragon/www/mso-rektrutmen/apps/api/tsconfig.json)
- [`apps/api/src/main.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/main.ts)
- [`apps/api/src/app.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/app.module.ts)
- [`apps/api/src/common/config/env.validator.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/config/env.validator.ts)
- [`apps/api/src/health/health.controller.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/health/health.controller.ts) & [`apps/api/src/health/health.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/health/health.module.ts)

### Infrastructure & DI Wiring
- [`apps/api/src/infrastructure/di/port.tokens.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/di/port.tokens.ts)
- [`apps/api/src/infrastructure/database/prisma.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma.module.ts)
- [`apps/api/src/infrastructure/database/database.exceptions.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/database.exceptions.ts)
- [`apps/api/src/infrastructure/database/database-error.mapper.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/database-error.mapper.ts)
- [`apps/api/src/infrastructure/persistence/persistence.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/persistence/persistence.module.ts)
- [`apps/api/src/infrastructure/repositories/prisma-role.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-role.repository.ts)

### Core Ports & Shared Workspace Contracts
- [`apps/api/src/application/ports/common/actor-context.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/actor-context.port.ts)
- [`apps/api/src/application/ports/common/application.exception.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/application.exception.ts)
- [`apps/api/src/application/ports/common/pagination.types.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/common/pagination.types.ts)
- [`apps/api/src/application/ports/repositories/access-management.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/access-management.repositories.ts)
- [`apps/api/src/application/ports/repositories/identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts)
- [`apps/api/src/application/ports/services/token.service.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/token.service.port.ts)
- [`apps/api/src/common/domain/exceptions/domain.exception.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/domain/exceptions/domain.exception.ts)
- [`packages/shared-types/src/api.ts`](file:///d:/laragon/www/mso-rektrutmen/packages/shared-types/src/api.ts) & [`packages/shared-types/src/enums.ts`](file:///d:/laragon/www/mso-rektrutmen/packages/shared-types/src/enums.ts)
- [`packages/api-contracts/package.json`](file:///d:/laragon/www/mso-rektrutmen/packages/api-contracts/package.json), [`packages/api-contracts/src/common.ts`](file:///d:/laragon/www/mso-rektrutmen/packages/api-contracts/src/common.ts), [`packages/api-contracts/src/health.ts`](file:///d:/laragon/www/mso-rektrutmen/packages/api-contracts/src/health.ts)

### Access Management Module (All 12 Use Cases + Domain)
- [`apps/api/src/modules/access-management/access-management.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/access-management.module.ts)
- [`apps/api/src/modules/access-management/application/constants/access-management.constants.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/application/constants/access-management.constants.ts)
- [`apps/api/src/modules/access-management/application/dtos/access-management.dtos.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/application/dtos/access-management.dtos.ts)
- [`apps/api/src/modules/access-management/application/exceptions/access-management.application.exceptions.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/access-management/application/exceptions/access-management.application.exceptions.ts)
- All 12 Use Cases in `apps/api/src/modules/access-management/application/use-cases/`
- Domain entities, policies, and exceptions in `apps/api/src/modules/access-management/domain/`
- [`apps/api/src/modules/identity-access/domain/entities/user.entity.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/entities/user.entity.ts), [`apps/api/src/modules/identity-access/domain/exceptions/identity-access.exceptions.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/exceptions/identity-access.exceptions.ts), and [`apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts)

### Schema, Seed, Tests & Architecture Baselines
- [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma) & [`apps/api/prisma/seed.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/seed.ts)
- [`apps/api/test/infrastructure/nestjs-di-wiring.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/nestjs-di-wiring.test.ts)
- [`apps/api/test/integration/postgres-test-harness.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/integration/postgres-test-harness.ts)
- [`docs/ARCHITECTURE.md`](file:///d:/laragon/www/mso-rektrutmen/docs/ARCHITECTURE.md), [`docs/SECURITY.md`](file:///d:/laragon/www/mso-rektrutmen/docs/SECURITY.md), [`docs/RBAC.md`](file:///d:/laragon/www/mso-rektrutmen/docs/RBAC.md), [`docs/PHASE-1.4-C-STAGE-2.2-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.4-C-STAGE-2.2-DESIGN.md), [`docs/PHASE-1.4-C-STAGE-3A-INFRASTRUCTURE-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.4-C-STAGE-3A-INFRASTRUCTURE-DESIGN.md), [`docs/application-layer/AUTHORIZATION.md`](file:///d:/laragon/www/mso-rektrutmen/docs/application-layer/AUTHORIZATION.md), [`docs/reports/STAGE-3B.5-POSTGRESQL-INTEGRATION-TEST-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/STAGE-3B.5-POSTGRESQL-INTEGRATION-TEST-REPORT.md)

---

## 3. Existing Capabilities vs. Missing Prerequisites

| Area | Existing Capabilities (Verified in Source) | Missing Prerequisites (Gaps Identified) |
| :--- | :--- | :--- |
| **NestJS Bootstrap** | `main.ts` configures CORS (`credentials: true`), shutdown hooks, and `api/v1` global prefix; `env.validator.ts` validates `DATABASE_URL`, `PORT_API`, `CORS_ORIGIN`. | No `cookie-parser`, no `helmet`, no `trust proxy` config, no RS256 key env vars, no `ZodValidationPipe`, no `GlobalExceptionFilter`. |
| **DI & Module Wiring** | `PrismaModule` & `PersistenceModule` (`@Global()`) bind all 5 repositories (`PrismaUserRepository`, `PrismaRoleRepository`, `PrismaPermissionRepository`, `PrismaBusinessAuditLogRepository`, `PrismaSecurityEventLogRepository`), `PrismaUnitOfWork`, `CryptoIdGenerator`, `SystemClockAdapter`. `AccessManagementModule` provides & exports all 12 Use Cases. | No concrete `ITokenService` (RS256 JWT) adapter or DI token; no session persistence table or `PrismaUserSessionRepository` (**blocked by DR-01 / PO-09**); no HTTP controllers in `AccessManagementModule`. |
| **Authentication** | `ITokenService` & `IUserSessionRepository` frozen port interfaces; `ActorContext` interface; `User.ensureCanAuthenticate()`. | No `AccessTokenAuthGuard`, no `CsrfOriginGuard`, no `@Public()`, no `@CurrentActor()`, no `@RequestMetadata()`. |
| **Authorization** | `RoleAssignmentAggregate`, `RoleAssignmentPolicy`, and all 12 Use Cases enforce canonical permissions, OD-01, system role protection, and Last Super Admin protection. | No `@RequirePermissions` / `@RequireAnyPermission` decorators; no default-deny `PermissionsGuard` at HTTP perimeter. |
| **Validation & DTOs** | `packages/api-contracts` uses `zod` (`^3.24.2`) with `PaginationQuerySchema` and `UuidParamSchema`. | `ZodValidationPipe` and Access Management Zod HTTP schemas not yet implemented in `apps/api`. |
| **Exception Handling** | Clean exception hierarchies exist (`DomainException`, `ApplicationException`, `Database*Exception`, `mapPrismaDatabaseError`). | No `GlobalExceptionFilter` mapping Domain, Application, Infrastructure, Prisma, or Zod validation errors to `ApiErrorResponse`. |
| **API Response Envelope** | `packages/shared-types/src/api.ts` defines `ApiResponse<T>`, `ApiErrorResponse`, `PaginatedResponse<T>`, `PaginationMeta`. `HealthController` uses `ApiResponse<T>`. | No shared response builder helper (`ok`, `created`, `paginated`). |
| **Swagger / OpenAPI** | None. | Explicitly deferred per **PO-07**. |
| **E2E Test Harness** | `@nestjs/testing` installed; `node:test` + `tsx --test` runner; `verifyTargetDatabase()` & `FixtureTracker` exist in `test/integration/postgres-test-harness.ts`; Node 20+ native `fetch()` approved (**PO-08**). | No HTTP E2E test suite yet; `permissions` & `role_permissions` tables are empty in frozen `seed.ts` (handled via tracked E2E fixtures). |

---

## 4. Session Persistence Gap & Stage 3A DR-01 Conflict (**PO-09**)

1. **Current State (Verified in `schema.prisma`)**: No `user_sessions` model or SQL migration exists in [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma) or `apps/api/prisma/migrations/`. No `PrismaUserSessionRepository` exists.
2. **Stage 3A DR-01 Constraint**: Under approved Stage 3A decision **DR-01**, **only `business_audit_logs` and `security_event_logs`** were approved as new database tables. `user_sessions` was explicitly excluded.
3. **Frozen `IUserSessionRepository` Contract**: Exists in [`apps/api/src/application/ports/repositories/identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts) (`create`, `findById`, `findByTokenHash`, `findByTokenHashForUpdate`, `update`, `revokeSession`, `revokeTokenFamily`, `revokeAllUserSessions`, `deleteExpiredSessions`), but the existence of a port interface does **not** authorize creating a database table or migration during Stage 3C.2.
4. **Impact on Stage 3C.2**: `AccessTokenAuthGuard` requires a Project Owner decision (**PO-09**) on whether to:
   - **Option A (Recommended)**: Open a separate, dedicated schema design & approval gate (**Stage 3C.1-B / DR-01 Amendment**) for `user_sessions` + `PrismaUserSessionRepository` before Stage 3C.2.
   - **Option B**: Temporarily implement `AccessTokenAuthGuard` with RS256 JWT + `User.ensureCanAuthenticate()` + live `ActorContext` without `user_sessions` lookup, deferring server-side session revocation checks until `user_sessions` is approved in a later Auth/Identity-Access stage.

---

## 5. Project Owner Decision Register (`PO-01` – `PO-09`)

| ID | Topic | Status | Decision / Proposal |
| :-: | :--- | :---: | :--- |
| **PO-01** | Validation Library (`apps/api`) | **APPROVED** | Option A — Zod + custom `ZodValidationPipe`. |
| **PO-02** | Access Token Transport | **APPROVED** | Option B — `HttpOnly` `access_token` cookie with `Authorization: Bearer` fallback. |
| **PO-03** | Default Page Limit (`GET /roles`) | **APPROVED** | Option A — Default `limit = 20`. |
| **PO-04** | Update Custom Role HTTP Method | **APPROVED** | Option B — `PUT /api/v1/roles/:roleId` (explicit full metadata replacement: required `name`, required nullable `description`). |
| **PO-05** | `SystemRoleModificationException` Status | **APPROVED** | Option A — HTTP `403 Forbidden`. |
| **PO-06** | Duplicate `permissionKeys` / `roleSlugs` | **APPROVED** | Option A — Preserve frozen Use Case deduplication semantics (`Set`). |
| **PO-07** | Swagger / OpenAPI | **APPROVED** | Option A — Defer `@nestjs/swagger`. |
| **PO-08** | HTTP E2E Client | **APPROVED** | Option A — Node 20+ native `fetch()`. |
| **PO-09** | **Session Persistence (`user_sessions` vs DR-01)** | **PENDING** | **Option A (Recommended)**: Separate schema design & approval gate (**Stage 3C.1-B**) for `user_sessions` + `PrismaUserSessionRepository` before Stage 3C.2.<br>**Option B**: Temporary stateless JWT-only `AccessTokenAuthGuard` (verifying RS256 JWT + `User.ensureCanAuthenticate()` + live `ActorContext`) with session revocation check explicitly deferred. |

---

## 6. Risks & Open Items

1. **PO-09 Blocker**: Stage 3C.2 must not begin until **PO-09** is decided. Under no circumstances may Stage 3C.2 create `user_sessions` without a separate approved schema/migration gate.
2. **Empty `permissions` / `role_permissions` in Frozen Seed**: Handled safely in E2E tests via `E2EFixtureTracker` (tracks only test-inserted permissions, role-permission pairs, users, custom roles, audit logs, security logs, and — post-PO-09 — sessions; never modifies `seed.ts` or deletes pre-existing data).
3. **Actor vs. Target User Status Disambiguation**: Maintained cleanly by catching actor account status exceptions inside `AccessTokenAuthGuard` (`401`) while `GlobalExceptionFilter` maps target-user status exceptions from `AssignUserRolesUseCase` to `422 Unprocessable Entity`.

---

## 7. Proposed Implementation Sequence (Gated on PO-09)

1. **Gate: Resolve PO-09**:
   - *If PO-09 = Option A*: Execute **Stage 3C.1-B (User Sessions Schema Design & Approval Gate)** → design & approve `user_sessions` model, SQL migration, and `PrismaUserSessionRepository` before proceeding.
   - *If PO-09 = Option B*: Proceed directly to Stage 3C.2 with documented temporary stateless JWT verification (no `user_sessions` table).
2. **Stage 3C.2 — Auth & HTTP Security Prerequisites**:
   - Implement RS256 `JwtTokenService` (`ITokenService`) + extend `env.validator.ts` for RS256 keys (+ `PrismaUserSessionRepository` only if PO-09 = Option A was approved in Stage 3C.1-B).
   - Install `cookie-parser` (and ensure `zod` is resolvable in `apps/api`).
   - Implement `AccessTokenAuthGuard` (using `IRoleRepository.findRolesByUserId` + `RoleAssignmentAggregate.activeRoles` + `IPermissionRepository.findByRoleIds`), `CsrfOriginGuard`, `PermissionsGuard`, `GlobalExceptionFilter`, `ZodValidationPipe`, `api-response.helper.ts`, and decorators.
   - Mark `HealthController` routes `@Public()`.
   - Unit test guards, `ZodValidationPipe`, and `GlobalExceptionFilter`.
3. **Stage 3C.3 — Access Management Controllers & HTTP DTOs**:
   - Implement `permissions.http-dto.ts`, `roles.http-dto.ts`, `user-roles.http-dto.ts` (Zod schemas).
   - Implement `PermissionsController`, `RolesController`, `UserRolesController`.
   - Register controllers in `AccessManagementModule` and global guards/filters in `AppModule`.
   - Verify `pnpm typecheck`, `pnpm lint`, `pnpm --filter @repo/api build`, and all existing unit/integration tests.
4. **Stage 3C.4 — HTTP E2E Test Suite (PostgreSQL-Backed)**:
   - Implement `apps/api/test/e2e/access-management.e2e.test.ts` using Node native `fetch()` (`PO-08`), `verifyTargetDatabase()`, and `E2EFixtureTracker` covering all 17 scenarios (`E2E-01` – `E2E-17`).

---

## 8. Scope & Compliance Confirmation

- **No implementation performed**: Zero Controllers, DTOs, Guards, Filters, Pipes, Repositories, Use Cases, Domain entities, Core Ports, Prisma schema, migrations, or seed files were created or modified.
- **No dependencies installed**: `package.json` and `pnpm-lock.yaml` remain untouched.
- **No database operations executed**.
- **No Git commit or push performed**.
- **Files modified (strictly limited to Stage 3C.1 documentation deliverables)**:
  1. [`docs/architecture/STAGE-3C.1-HTTP-PRESENTATION-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/architecture/STAGE-3C.1-HTTP-PRESENTATION-DESIGN.md)
  2. [`docs/reports/STAGE-3C.1-HTTP-PRESENTATION-DESIGN-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/STAGE-3C.1-HTTP-PRESENTATION-DESIGN-REPORT.md)
