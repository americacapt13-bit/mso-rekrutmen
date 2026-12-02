# Stage 3C.1 — HTTP Presentation Layer Design (Access Management)

**Project:** Recruitment Management System (RMS)  
**Module:** Access Management (`apps/api/src/modules/access-management`)  
**Stage:** Phase 1.4-C — Stage 3C.1 (HTTP Presentation Design — Rev. 2 after Project Owner Review)  
**Status:** DESIGN ONLY — PO-01..PO-08 Approved; Pending PO-09 Resolution & Final Sign-off  
**Date:** 2026-11-19  

---

## 0. Approved Project Owner Decisions (Locked Baseline)

| ID | Topic | Approved Decision |
| :-: | :--- | :--- |
| **PO-01** | Validation Library | **Option A** — Zod + custom `ZodValidationPipe` (reusing `zod` in `@repo/api-contracts`). |
| **PO-02** | Access Token Transport | **Option B** — `HttpOnly` `access_token` cookie with `Authorization: Bearer` header fallback. |
| **PO-03** | Default Page Limit (`GET /roles`) | **Option A** — Default `limit = 20` (matches frozen `ListRolesUseCase` `DEFAULT_PAGE_SIZE = 20`). |
| **PO-04** | Update Custom Role HTTP Method | **Option B** — `PUT /api/v1/roles/:roleId` (explicit full metadata replacement). |
| **PO-05** | `SystemRoleModificationException` Status | **Option A** — HTTP `403 Forbidden`. |
| **PO-06** | Duplicate Elements in `permissionKeys` / `roleSlugs` | **Option A** — Preserve frozen Use Case normalization & deduplication semantics (`Set`). |
| **PO-07** | Swagger / OpenAPI | **Option A** — Defer `@nestjs/swagger` to a dedicated documentation substage. |
| **PO-08** | E2E HTTP Client | **Option A** — Node 20+ native `fetch()` against `app.listen(0)` (zero new HTTP test dependencies). |
| **PO-09** | **Session Persistence Strategy (`user_sessions` vs DR-01)** | **PENDING** — Requires explicit Project Owner decision and separate schema gate before creating any `user_sessions` table (see Section 4.2 & 4.3). |

---

## 1. Architectural Boundaries & Frozen Layer Compliance

This document defines the HTTP Presentation Layer architecture for exposing the 12 frozen Access Management Application Use Cases over RESTful HTTP in NestJS (`@nestjs/platform-express`).

### 1.1 Dependency Direction (Clean Architecture)

```text
HTTP Request (Express / NestJS)
  │
  ├──► Global Middleware (CORS, Cookie Parser, Security Headers)
  ├──► Global Guards:
  │      1. AccessTokenAuthGuard (RS256 JWT + [Session Check pending PO-09] + User + ActorContext)
  │      2. CsrfOriginGuard (Origin allowlist + X-Requested-With on cookie mutations)
  │      3. PermissionsGuard (Default-Deny canonical permission check)
  ├──► Pipes (ZodValidationPipe for Params, Query, and Body)
  ├──► Presentation Controllers (Access Management)
  │      - Extracts ActorContext & RequestMetadata (ipAddress, userAgent)
  │      - Maps validated HTTP inputs to frozen Use Case Query/Command
  │      - Invokes frozen Application Use Case
  │      - Wraps Use Case output in standard ApiResponse<T> envelope
  │        │
  │        ▼
  │    Application Layer [FROZEN — Stage 2.2]
  │      - 12 Access Management Use Cases
  │      - Re-enforces permissions, OD-01, RoleAssignmentPolicy, locks, audit logs
  │        │
  │        ▼
  │    Domain Layer [FROZEN] & Core Ports [FROZEN]
  │        │
  │        ▼
  │    Infrastructure Layer [COMPLETE — Stages 3B.1–3B.5]
  │      - PrismaUnitOfWork, 5 Prisma Repositories, Clock, IdGenerator
  │
  └──► Global Exception Filter (Maps Domain/Application/Infrastructure/HTTP errors
       to safe ApiErrorResponse without leaking SQL, Prisma internals, or stack traces)
```

### 1.2 Frozen Layer Invariants

- **Domain Layer** (`apps/api/src/modules/access-management/domain/`), **Core Ports** (`apps/api/src/application/ports/`), **Application Use Cases** (`apps/api/src/modules/access-management/application/`), **Prisma Schema / Migrations**, and **Frozen Seed** (`apps/api/prisma/seed.ts`) remain **100% unmodified**.
- Controllers **must only** inject Application Use Cases — never `PrismaService`, `PrismaUnitOfWork`, or repository adapters.
- Controllers **must not** contain business logic, role-hierarchy checks, `super-admin` filtering, or transaction management.
- No new Core Port methods are introduced or proposed.

---

## 2. Proposed Module & Directory Structure

Consistent with existing conventions (`apps/api/src/common/`, `apps/api/src/modules/access-management/`, and `packages/api-contracts/`):

### 2.1 Shared HTTP Cross-Cutting Infrastructure (`apps/api/src/common/http/`)

```text
apps/api/src/common/http/
├── index.ts
├── decorators/
│   ├── current-actor.decorator.ts       # @CurrentActor() -> ActorContext
│   ├── public.decorator.ts              # @Public() metadata for unauthenticated routes (e.g. /health)
│   ├── request-metadata.decorator.ts    # @RequestMetadata() -> { ipAddress, userAgent }
│   └── require-permissions.decorator.ts # @RequirePermissions(...keys) / @RequireAnyPermission(...keys)
├── filters/
│   └── global-exception.filter.ts       # Maps Domain, Application, Infrastructure & HTTP errors -> ApiErrorResponse
├── guards/
│   ├── access-token-auth.guard.ts       # Lapis 1: RS256 JWT + User + ActorContext (+ session check pending PO-09)
│   ├── csrf-origin.guard.ts             # Origin allowlist + X-Requested-With on cookie mutations
│   └── permissions.guard.ts             # Lapis 2: Default-Deny canonical permission enforcement
├── helpers/
│   └── api-response.helper.ts           # ok(), created(), paginated() builders matching @repo/shared-types
├── pipes/
│   └── zod-validation.pipe.ts           # PO-01: Zod schema validation pipe with strict error formatting
└── types/
    └── authenticated-request.type.ts    # Express Request augmentation with readonly actor?: ActorContext
```

### 2.2 Access Management Presentation Layer (`apps/api/src/modules/access-management/presentation/`)

```text
apps/api/src/modules/access-management/
├── access-management.module.ts          # Registers controllers alongside existing 12 Use Case providers
├── application/                         # [FROZEN] 12 Use Cases, DTOs, Exceptions, Constants
├── domain/                              # [FROZEN] Entities, Policies, Exceptions
└── presentation/
    ├── index.ts
    ├── controllers/
    │   ├── permissions.controller.ts    # /api/v1/permissions (1 Use Case)
    │   ├── roles.controller.ts          # /api/v1/roles (7 Use Cases)
    │   └── user-roles.controller.ts     # /api/v1/users/:userId/roles & effective-permissions (4 Use Cases)
    └── dtos/
        ├── permissions.http-dto.ts      # Zod query schema for ListPermissions
        ├── roles.http-dto.ts            # Zod param, query, body schemas for Role endpoints
        └── user-roles.http-dto.ts       # Zod param, query, body schemas for User-Role endpoints
```

### 2.3 Controller Decomposition Rationale

Splitting the 12 Use Cases across **3 focused controllers** matches REST resource boundaries without creating unnecessary abstractions:
1. **`PermissionsController`** (`@Controller('permissions')`): Catalog read endpoint (`GET /api/v1/permissions`).
2. **`RolesController`** (`@Controller('roles')`): Role CRUD, deactivation, and role-permission sync (`GET/POST /roles`, `GET/PUT/DELETE /roles/:roleId`, `POST /roles/:roleId/deactivate`, `PUT /roles/:roleId/permissions`).
3. **`UserRolesController`** (`@Controller('users')`): User-scoped RBAC endpoints (`GET/PUT /users/:userId/roles`, `DELETE /users/:userId/roles/:roleSlug`, `GET /users/:userId/effective-permissions`). Keeping user-role routes in `AccessManagementModule` avoids coupling to the future `UsersModule` while exposing the natural `/api/v1/users/:userId/...` URI hierarchy.

### 2.4 Module Registration Pattern

`AccessManagementModule` retains all 12 existing `useFactory` Use Case providers unchanged and adds:
```typescript
@Module({
  controllers: [
    PermissionsController,
    RolesController,
    UserRolesController,
  ],
  providers: [
    // ... existing 12 Use Case factory providers (unchanged)
  ],
  exports: [
    // ... existing 12 Use Case exports (unchanged)
  ],
})
export class AccessManagementModule {}
```

Global cross-cutting guards and filters (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `GlobalExceptionFilter`) are registered in `AppModule` via `APP_GUARD` and `APP_FILTER` so they participate in NestJS Dependency Injection.

---

## 3. Complete Endpoint Mapping (All 12 Application Use Cases)

Global prefix is already configured in `apps/api/src/main.ts` as `api/v1`. All paths below are relative to `/api/v1`.

| # | HTTP Method | Full Path | Controller & Method | Application Use Case | Required Permission (Endpoint Guard) | Request DTO / Params | Response `data` Shape | Status Codes |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/api/v1/permissions` | `PermissionsController.listPermissions` | `ListPermissionsUseCase` | `permissions.read` | Query: `ListPermissionsQuerySchema` (`resource?`) | `ListPermissionsResult` (`{ items: PermissionDto[] }`) | `200`, `400`, `401`, `403`, `500` |
| 2 | `GET` | `/api/v1/roles` | `RolesController.listRoles` | `ListRolesUseCase` | `roles.read` **OR** `roles.assign` | Query: `ListRolesQuerySchema` (`page?`, `limit?`, `includeInactive?`, `isSystem?`, `search?`) | `PaginatedResponse<RoleSummaryDto>` (`{ items, meta }`) | `200`, `400`, `401`, `403`, `500` |
| 3 | `GET` | `/api/v1/roles/:roleId` | `RolesController.getRoleDetail` | `GetRoleDetailUseCase` | `roles.read` | Param: `RoleIdParamSchema` (`roleId: uuid`) | `RoleDetailResult` | `200`, `400`, `401`, `403`, `404`, `500` |
| 4 | `POST` | `/api/v1/roles` | `RolesController.createCustomRole` | `CreateCustomRoleUseCase` | `roles.manage` | Body: `CreateCustomRoleBodySchema` (`name`, `slug`, `description?`, `permissionKeys`) | `RoleDetailResult` | `201`, `400`, `401`, `403`, `404`, `409`, `500` |
| 5 | `PUT` | `/api/v1/roles/:roleId` | `RolesController.updateCustomRole` | `UpdateCustomRoleUseCase` | `roles.manage` | Param: `RoleIdParamSchema`; Body: `UpdateCustomRoleBodySchema` (`name`, `description`) | `RoleDetailResult` | `200`, `400`, `401`, `403`, `404`, `500` |
| 6 | `POST` | `/api/v1/roles/:roleId/deactivate` | `RolesController.deactivateCustomRole` | `DeactivateCustomRoleUseCase` | `roles.manage` | Param: `RoleIdParamSchema`; Body: `DeactivateCustomRoleBodySchema` (`reason?`) | `DeactivateCustomRoleResult` | `200`, `400`, `401`, `403`, `404`, `500` |
| 7 | `DELETE` | `/api/v1/roles/:roleId` | `RolesController.deleteCustomRole` | `DeleteCustomRoleUseCase` | `roles.manage` | Param: `RoleIdParamSchema` | `DeleteCustomRoleResult` (`{ deletedRoleId, slug }`) | `200`, `400`, `401`, `403`, `404`, `409`, `500` |
| 8 | `PUT` | `/api/v1/roles/:roleId/permissions` | `RolesController.updateRolePermissions` | `UpdateRolePermissionsUseCase` | `roles.manage` | Param: `RoleIdParamSchema`; Body: `UpdateRolePermissionsBodySchema` (`permissionKeys`) | `RoleDetailResult` | `200`, `400`, `401`, `403`, `404`, `500` |
| 9 | `GET` | `/api/v1/users/:userId/roles` | `UserRolesController.getUserRoles` | `GetUserRolesUseCase` | `roles.read` **OR** `roles.assign` **OR** `users.read` | Param: `UserIdParamSchema` (`userId: uuid`); Query: `GetUserRolesQuerySchema` (`includeInactive?`) | `UserRolesResult` (`{ userId, roles }`) | `200`, `400`, `401`, `403`, `404`, `500` |
| 10 | `GET` | `/api/v1/users/:userId/effective-permissions` | `UserRolesController.getUserEffectivePermissions` | `GetUserEffectivePermissionsUseCase` | `roles.read` **OR** `users.read` | Param: `UserIdParamSchema` (`userId: uuid`) | `UserEffectivePermissionsResult` (`{ userId, activeRoleSlugs, effectivePermissions }`) | `200`, `400`, `401`, `403`, `404`, `500` |
| 11 | `PUT` | `/api/v1/users/:userId/roles` | `UserRolesController.assignUserRoles` | `AssignUserRolesUseCase` | `roles.assign` | Param: `UserIdParamSchema`; Body: `AssignUserRolesBodySchema` (`roleSlugs`) | `UserRolesResult` (`{ userId, roles }`) | `200`, `400`, `401`, `403`, `404`, `409`, `422`, `500` |
| 12 | `DELETE` | `/api/v1/users/:userId/roles/:roleSlug` | `UserRolesController.revokeUserRole` | `RevokeUserRoleUseCase` | `roles.assign` | Param: `RevokeUserRoleParamSchema` (`userId: uuid`, `roleSlug: slug`) | `UserRolesResult` (`{ userId, roles }`) | `200`, `400`, `401`, `403`, `404`, `409`, `500` |

### 3.1 Contract-Preservation Notes

1. **Endpoint #5 (`PUT /api/v1/roles/:roleId` — `UpdateCustomRoleUseCase`, PO-04)**:
   - Uses `PUT` to explicitly communicate **full mutable metadata replacement** semantics matching frozen `UpdateCustomRoleCommand { actor, roleId, name, description, ipAddress?, userAgent? }`.
   - Both `name` (`string`, 1..100 chars) and `description` (`string | null`, max 255 chars; must be explicitly provided as a string or `null`) are required in the request contract. `UpdateCustomRoleUseCase` is untouched.
2. **Endpoint #2 (`GET /api/v1/roles` — `ListRolesUseCase`, PO-03)**:
   - Frozen `ListRolesQuery` uses offset-based `skip`/`take` (`DEFAULT_PAGE_SIZE = 20`, `MAX_PAGE_SIZE = 100`) and does **not** support `sortBy` or `sortOrder`. `ListRolesQuerySchema` intentionally omits `sortBy`/`sortOrder`.
   - Default `page = 1`, `limit = 20` (PO-03). Controller translates `skip = (page - 1) * limit`, `take = limit`, and computes `PaginationMeta` from `result.totalCount`, `page`, and `limit`.
3. **Endpoint #6 (`POST /api/v1/roles/:roleId/deactivate`)**:
   - Uses `@HttpCode(HttpStatus.OK)` because deactivation is an idempotent state transition returning `DeactivateCustomRoleResult`. Reactivation is out of scope per approved Stage 2.2 **OD-02**.
4. **Endpoints #7 & #12 (`DELETE` returning `200 OK`)**:
   - Preserves `DeleteCustomRoleResult` and `UserRolesResult` payloads inside `ApiResponse<T>`.

---

## 4. Authentication Integration, ActorContext & Session Persistence Gap (PO-09)

### 4.1 Audit Finding: Current State

Verification of `apps/api/src/` and `apps/api/prisma/schema.prisma` confirms:
- **No authentication guard, JWT adapter, session persistence table, session repository adapter, or cookie parser exists yet.**
- `ITokenService` (`apps/api/src/application/ports/services/token.service.port.ts`) and `IUserSessionRepository` (`apps/api/src/application/ports/repositories/identity-access.repositories.ts`) exist only as frozen Core Port interfaces.
- `PrismaUserRepository`, `PrismaRoleRepository`, and `PrismaPermissionRepository` already exist and are wired in `PersistenceModule`.

### 4.2 Session Persistence Conflict with Stage 3A DR-01 (**PO-09 — Unresolved**)

> [!CAUTION]
> **Database Schema Governance Conflict (DR-01 vs. `IUserSessionRepository`)**
>
> Under the approved Stage 3A decision **DR-01**, **only `business_audit_logs` and `security_event_logs`** were approved as new database tables. **`user_sessions` was explicitly excluded** and does **not** exist in [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma) or any SQL migration.
>
> The existence of the frozen port interface `IUserSessionRepository` does **not** authorize creating a `user_sessions` table or migration during Stage 3C.2.

#### Existing Frozen `IUserSessionRepository` Contract
Defined in [`apps/api/src/application/ports/repositories/identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts):
- `create(session: UserSession, tx?: ITransactionContext): Promise<void>`
- `findById(sessionId: string, tx?: ITransactionContext): Promise<UserSession | null>`
- `findByTokenHash(refreshTokenHash: string, tx?: ITransactionContext): Promise<UserSession | null>`
- `findByTokenHashForUpdate(refreshTokenHash: string, tx: ITransactionContext): Promise<UserSession | null>`
- `update(session: UserSession, tx?: ITransactionContext): Promise<void>`
- `revokeSession(sessionId: string, reason: string, tx?: ITransactionContext): Promise<void>`
- `revokeTokenFamily(tokenFamilyId: string, reason: string, tx?: ITransactionContext): Promise<number>`
- `revokeAllUserSessions(userId: string, reason: string, tx?: ITransactionContext): Promise<number>`
- `deleteExpiredSessions(olderThan: Date): Promise<number>`

#### Required Session Behavior (per `docs/SECURITY.md` & `AUTHORIZATION.md`)
For full Lapis-1 session validation, `AccessTokenAuthGuard` must:
1. Call `IUserSessionRepository.findById(claims.sid)`.
2. Verify the session record exists and `session.userId === claims.sub`.
3. Verify the session is not revoked (`revokedAt === null`) and not expired against both sliding (14-day) and absolute (30-day) expiry timestamps using `IClockPort.now()`.

#### PO-09 Proposal (Requires Project Owner Decision Before Stage 3C.2)
- **Option A (Recommended — Separate Schema & Migration Approval Gate)**: Open a dedicated, narrow schema design & approval gate (**Stage 3C.1-B / DR-01 Amendment**) to design, review, and approve the `user_sessions` Prisma model, SQL migration, constraints/indexes, and `PrismaUserSessionRepository` adapter **before** implementing session-backed `AccessTokenAuthGuard` in Stage 3C.2.
- **Option B (Temporary Stateless JWT-Only Guard with Explicit Deferral)**: Implement `AccessTokenAuthGuard` in Stage 3C.2 verifying RS256 JWT signature/expiry + `User.ensureCanAuthenticate()` + live `ActorContext` **without** `user_sessions` lookup, explicitly deferring server-side session revocation checks until `user_sessions` is approved in a later Identity-Access stage. *(Security trade-off: an issued access token remains accepted up to its 15-minute TTL unless the user account itself is suspended/deactivated.)*

### 4.3 Target Authentication & `ActorContext` Flow (`AccessTokenAuthGuard`)

Aligned with `docs/SECURITY.md` (Section 2), `docs/application-layer/AUTHORIZATION.md`, approved **PO-02**, and **strictly using existing frozen repository contracts**:

1. **Public Route Bypass**:
   - Check `@Public()` metadata via NestJS `Reflector`. Only explicitly marked public routes (e.g., `HealthController`) bypass authentication.
2. **Token Extraction (PO-02)**:
   - **Primary**: Extract JWT from `HttpOnly` cookie `access_token` (`req.cookies?.access_token`, requires `cookie-parser`). Record `authTransport = 'cookie'`.
   - **Fallback**: If cookie is absent, extract from `Authorization: Bearer <token>` header. Record `authTransport = 'bearer'`.
   - If neither is present → throw `UnauthorizedException` (`401`, code `AUTHENTICATION_REQUIRED`).
3. **Cryptographic Verification**:
   - Invoke `ITokenService.verifyAccessToken(rawToken)` (RS256 signature, `exp`, `iss`, `aud`, `token_use === 'access'`).
   - Returns minimal `AccessTokenClaims { sub: userId, sid: sessionId, token_use: 'access' }`.
   - **Never** read roles or permissions from JWT claims.
   - Any failure → throw `UnauthorizedException` (`401`, code `INVALID_ACCESS_TOKEN`).
4. **Active Session Verification *(Gated on PO-09)***:
   - **If PO-09 Option A is approved** (after separate `user_sessions` schema gate): invoke `IUserSessionRepository.findById(claims.sid)` and verify ownership (`session.userId === claims.sub`), non-revocation, and sliding/absolute expiry; otherwise throw `401` (`SESSION_INVALID`).
   - **If PO-09 Option B is selected**: skip session lookup until `user_sessions` is approved, retaining `claims.sid` in `ActorContext.sessionId`.
5. **Active User Verification**:
   - Load user via `IUserRepository.findById(claims.sub)`.
   - Verify user exists and call `user.ensureCanAuthenticate()`.
   - Catch missing/deleted/suspended/deactivated/pending-verification errors inside `AccessTokenAuthGuard` and throw `UnauthorizedException` (`401`, code `ACCOUNT_UNAVAILABLE`).
6. **Live `ActorContext` Construction (Using Approved Repository & Domain Contracts Only)**:
   - Load assigned roles using the approved repository contract:
     ```typescript
     const assignedRoles = await this.roleRepo.findRolesByUserId(user.id);
     ```
   - Derive active roles deterministically through the frozen Domain aggregate `RoleAssignmentAggregate`:
     ```typescript
     const assignment = new RoleAssignmentAggregate({
       userId: user.id,
       roles: assignedRoles,
     });
     const activeRoles = assignment.activeRoles; // Filters r.isActive === true in Domain layer
     const activeRoleSlugs = activeRoles.map((r) => r.slug).sort();
     ```
   - Compute effective permissions strictly from `IPermissionRepository.findByRoleIds(...)` for active role IDs only:
     ```typescript
     const permissionKeySet = new Set<string>();
     if (activeRoles.length > 0) {
       const repoPermissions = await this.permissionRepo.findByRoleIds(
         activeRoles.map((r) => r.id),
       );
       for (const perm of repoPermissions) {
         permissionKeySet.add(perm.key);
       }
     }
     const effectivePermissions = Array.from(permissionKeySet).sort();
     ```
   - Attach frozen `ActorContext` to the request:
     ```typescript
     request.actor = Object.freeze<ActorContext>({
       userId: user.id,
       sessionId: claims.sid,
       activeRoles: Object.freeze(activeRoleSlugs),
       effectivePermissions: Object.freeze(effectivePermissions),
     });
     ```
   - **Verification**: Uses **only** `IUserRepository.findById`, `IRoleRepository.findRolesByUserId`, `IPermissionRepository.findByRoleIds`, and domain `RoleAssignmentAggregate.activeRoles` — zero new Core Port methods, 100% consistent with Stage 2.2 **OD-03**.

### 4.4 CSRF & Origin Protection (`CsrfOriginGuard`)

Per `docs/SECURITY.md` Section 2, for state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) authenticated via `access_token` cookie (`authTransport === 'cookie'`):
- Validate `req.headers.origin` against strict allowlist (`env.corsOrigin` / `FRONTEND_URL`).
- Require custom header `X-Requested-With: XMLHttpRequest`.
- Reject mismatches with `403 Forbidden` (`CSRF_VALIDATION_FAILED`).
- Requests authenticated exclusively via `Authorization: Bearer` header (PO-02 fallback, no cookie) are immune to browser cookie CSRF and do not require `Origin`/`X-Requested-With` CSRF enforcement.

### 4.5 Trusted Audit Metadata Extraction (`ipAddress` & `userAgent`)

- **Zero Client Trust**: Controllers **never** read `actor`, `actorId`, `ipAddress`, or `userAgent` from request body or query params.
- **`ipAddress`**: Configure Express `app.set('trust proxy', 'loopback')` (matching Nginx reverse proxy on localhost per `docs/ARCHITECTURE.md`), extract `req.ip ?? req.socket?.remoteAddress ?? null`, cap at 45 chars (`VARCHAR(45)`).
- **`userAgent`**: Extract `req.headers['user-agent']` (trimmed string, capped at 500 chars matching `business_audit_logs.user_agent VARCHAR(500)`), or `null` if absent.
- Supplied via `@RequestMetadata()` parameter decorator.

---

## 5. Authorization Integration & Responsibility Boundary

### 5.1 Two-Layer Enforcement (No Business Logic Duplication)

| Responsibility | Enforced By | Mechanism |
| :--- | :--- | :--- |
| **Default-Deny on all internal endpoints** | `PermissionsGuard` (Presentation) | Any non-`@Public()` route without `@RequirePermissions` / `@RequireAnyPermission` metadata is rejected with `403 Forbidden`. |
| **Endpoint-level canonical permission check** | `PermissionsGuard` (Presentation) | Evaluates `request.actor.effectivePermissions` against declared permission key(s) (`ALL` or `ANY`). |
| **Defense-in-depth permission check** | Application Use Cases (Frozen) | Each Use Case independently checks `actor.effectivePermissions` and throws `PermissionDeniedException`. |
| **HR Manager `super-admin` invisibility (OD-01)** | `ListRolesUseCase` (Frozen) | When actor holds `roles.assign` without `roles.read`, `ListRolesUseCase` passes `excludeSlugs: ['super-admin']` to `IRoleRepository.findPaginated()`, excluding `super-admin` from both `items` and `totalCount`. **Controller must NOT re-filter.** |
| **HR Manager `roles.manage` exclusion** | Seeded RBAC Matrix + `PermissionsGuard` + Use Cases | HR Manager lacks `roles.manage`, so all role mutation endpoints fail fast at `PermissionsGuard` (`403`). |
| **HR Manager cannot assign/revoke `super-admin`** | `RoleAssignmentPolicy` inside `AssignUserRolesUseCase` & `RevokeUserRoleUseCase` (Frozen) | Throws `CannotAssignSuperAdminException` → `403 Forbidden`. **Controller must NOT inspect role slugs.** |
| **Non-privileged actor role assignment block** | `RoleAssignmentPolicy` inside Use Cases (Frozen) | Throws `RoleAssignmentUnauthorizedException` → `403 Forbidden`. |
| **System role immutability & Super Admin permission lock** | `Role` entity (`updateDetails`, `deactivate`, `delete`, `updatePermissions`) (Frozen) | Throws `SystemRoleModificationException` → `403 Forbidden` (PO-05). **Controller must NOT inspect `isSystem`.** |
| **Last Active Super Admin Protection** | `AssignUserRolesUseCase` & `RevokeUserRoleUseCase` under `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` (Frozen) | Throws `LastSuperAdminProtectedException` → `409 Conflict`. |
| **Custom role non-bypass & Recruiter/Interviewer caps** | Domain Policies & Use Cases (Frozen) | Permissions are checked by canonical key; domain policies enforce role-specific and resource-scope boundaries regardless of custom role creation. |

### 5.2 Endpoint Permission Decorator Mapping

- `@RequirePermissions('permissions.read')` → `GET /permissions`
- `@RequireAnyPermission('roles.read', 'roles.assign')` → `GET /roles`
- `@RequirePermissions('roles.read')` → `GET /roles/:roleId`
- `@RequirePermissions('roles.manage')` → `POST /roles`, `PUT /roles/:roleId`, `POST /roles/:roleId/deactivate`, `DELETE /roles/:roleId`, `PUT /roles/:roleId/permissions`
- `@RequireAnyPermission('roles.read', 'roles.assign', 'users.read')` → `GET /users/:userId/roles`
- `@RequireAnyPermission('roles.read', 'users.read')` → `GET /users/:userId/effective-permissions`
- `@RequirePermissions('roles.assign')` → `PUT /users/:userId/roles`, `DELETE /users/:userId/roles/:roleSlug`

---

## 6. Request Validation Design (PO-01, PO-03, PO-04, PO-06)

### 6.1 Approved Validation Strategy (PO-01)

- Use **Zod** with a lightweight `ZodValidationPipe` in `apps/api/src/common/http/pipes/zod-validation.pipe.ts`, aligning with `zod` already used in `packages/api-contracts`.
- All body and query object schemas enforce `.strict()` so unknown properties (including spoofed `actor`, `actorId`, `isSystem`, `isActive`, `ipAddress`, `userAgent`) are rejected with `400 Bad Request` (`VALIDATION_ERROR`).
- Boolean query parameters use an explicit parser accepting only `'true'`, `'false'`, `true`, or `false` (never `z.coerce.boolean()`, which erroneously coerces `"false"` to `true`).

### 6.2 Field-by-Field Validation Specification (Aligned with Frozen Use Cases & DB Schema)

#### Path Parameters
| Parameter | Zod Schema Rule | Rationale |
| :--- | :--- | :--- |
| `roleId` | `z.string().uuid()` | Matches `roles.id @db.Uuid`; prevents raw-SQL `::uuid` cast errors. |
| `userId` | `z.string().uuid()` | Matches `users.id @db.Uuid`; prevents raw-SQL `::uuid` cast errors. |
| `roleSlug` | `z.string().trim().toLowerCase().min(1).max(50).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)` | Matches `roles.slug VARCHAR(50)` and `ROLE_SLUG_PATTERN`. |

#### Query Parameters
| Endpoint | Parameter | Zod Rule | Default | Alignment Note |
| :--- | :--- | :--- | :--- | :--- |
| `GET /permissions` | `resource` | Optional `z.string().trim().toLowerCase().min(1).max(50).regex(/^[a-z0-9_]+$/)` | `undefined` | Matches `permissions.resource VARCHAR(50)`. |
| `GET /roles` | `page` | Optional `z.coerce.number().int().min(1)` | `1` | Translated to `skip = (page - 1) * limit`. |
| `GET /roles` | `limit` | Optional `z.coerce.number().int().min(1).max(100)` | `20` **(PO-03)** | Matches `ListRolesUseCase` `DEFAULT_PAGE_SIZE = 20`, `MAX_PAGE_SIZE = 100`. |
| `GET /roles` | `includeInactive` | Optional strict query boolean | `false` | Matches `ListRolesUseCase`. |
| `GET /roles` | `isSystem` | Optional strict query boolean | `undefined` | Matches `ListRolesQuery.isSystem`. |
| `GET /roles` | `search` | Optional `z.string().trim().max(100)` | `undefined` | Matches `ListRolesQuery.search`. |
| `GET /users/:userId/roles` | `includeInactive` | Optional strict query boolean | `true` | Matches Stage 2.2 **OD-04**. |

#### Request Bodies
| Endpoint | Field | Zod Rule | Alignment with Frozen Use Case |
| :--- | :--- | :--- | :--- |
| `POST /roles` | `name` | Required `z.string().trim().min(1).max(100)` | `MAX_ROLE_NAME_LENGTH = 100` |
| | `slug` | Required `z.string().trim().toLowerCase().min(1).max(50).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)` | `MAX_ROLE_SLUG_LENGTH = 50`, `ROLE_SLUG_PATTERN` |
| | `description` | Optional `z.string().trim().max(255).nullable().optional()` (empty/omitted → `null`) | `MAX_ROLE_DESCRIPTION_LENGTH = 255` |
| | `permissionKeys` | Required `z.array(z.string().trim().toLowerCase().min(1).max(100).regex(/^[a-z0-9_]+\.[a-z0-9_]+$/))` (`[]` allowed) | Rejects empty/malformed keys; preserves Use Case deduplication **(PO-06)**. |
| `PUT /roles/:roleId` **(PO-04)** | `name` | Required `z.string().trim().min(1).max(100)` | Full metadata replacement; `MAX_ROLE_NAME_LENGTH = 100` |
| | `description` | **Required nullable** `z.string().trim().max(255).nullable()` (explicitly `string` or `null`; empty string normalized to `null`) | Explicit full metadata replacement matching `UpdateCustomRoleCommand { name, description: string \| null }`. |
| `POST /roles/:roleId/deactivate` | `reason` | Optional `z.string().trim().max(500).nullable().optional()` (empty/omitted → `null`) | `DeactivateCustomRoleCommand.reason` |
| `PUT /roles/:roleId/permissions` | `permissionKeys` | Required `z.array(z.string().trim().toLowerCase().min(1).max(100).regex(/^[a-z0-9_]+\.[a-z0-9_]+$/))` (`[]` allowed) | Rejects empty/malformed keys; preserves Use Case deduplication **(PO-06)**. |
| `PUT /users/:userId/roles` | `roleSlugs` | Required `z.array(z.string().trim().toLowerCase().min(1).max(50).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/))` (`[]` allowed) | Rejects empty/malformed slugs; preserves Use Case deduplication **(PO-06)**. |

---

## 7. HTTP Exception Mapping (PO-05 Applied)

`GlobalExceptionFilter` (`@Catch()`) intercepts all thrown exceptions and formats them into `ApiErrorResponse` (`@repo/shared-types`).

| Category | Exception Class / Source | Exists Today? | HTTP Status | Error Code (`error`) | Client Message Policy |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **Request Validation** | `ZodValidationPipe` / `BadRequestException` / Malformed JSON | Needs impl | `400 Bad Request` | `VALIDATION_ERROR` / `BAD_REQUEST` | Safe field-level `errors: Record<string, string[]>` |
| **Application Input Validation** | `InvalidRoleInputException` | ✅ Exists | `400 Bad Request` | `INVALID_ROLE_INPUT` | Safe application message |
| **Domain Input Validation** | `InvalidPermissionKeyException`, `InvalidEmailException` | ✅ Exists | `400 Bad Request` | `INVALID_PERMISSION_KEY` / `INVALID_EMAIL` | Safe domain message |
| **Authentication (Guard)** | Missing/invalid/expired JWT, invalid session *(PO-09)*, unavailable actor account | Needs impl | `401 Unauthorized` | `AUTHENTICATION_REQUIRED` / `INVALID_ACCESS_TOKEN` / `SESSION_INVALID` / `ACCOUNT_UNAVAILABLE` | Generic auth failure message |
| **Authentication (App/Domain)** | `InvalidCredentialsException`, `TokenReuseDetectedException`, `SessionRevokedException`, `SessionExpiredException` | ✅ Exists | `401 Unauthorized` | Exception `.code` | Safe generic auth message |
| **Authorization (Guard / Domain)** | `PermissionDeniedException` | ✅ Exists | `403 Forbidden` | `PERMISSION_DENIED` | Safe permission denied message |
| **Authorization (Policy)** | `CannotAssignSuperAdminException`, `RoleAssignmentUnauthorizedException` | ✅ Exists | `403 Forbidden` | `CANNOT_ASSIGN_SUPER_ADMIN` / `ROLE_ASSIGNMENT_UNAUTHORIZED` | Safe policy message |
| **System Role Protection (PO-05)** | `SystemRoleModificationException` | ✅ Exists | **`403 Forbidden`** | `SYSTEM_ROLE_MODIFICATION_FORBIDDEN` | Safe domain message |
| **CSRF / Origin Defense** | `CsrfOriginGuard` rejection | Needs impl | `403 Forbidden` | `CSRF_VALIDATION_FAILED` | `"Request origin or CSRF header validation failed."` |
| **Resource Not Found** | `EntityNotFoundException` (Role, User, Permission) | ✅ Exists | `404 Not Found` | `RESOURCE_NOT_FOUND` | Safe message from exception |
| **Duplicate Resource** | `DuplicateResourceException` (`DUPLICATE_ROLE_SLUG`) | ✅ Exists | `409 Conflict` | `DUPLICATE_ROLE_SLUG` (exception `.code`) | Safe message from exception |
| **Role In Use** | `RoleInUseException` | ✅ Exists | `409 Conflict` | `ROLE_IN_USE` | Safe message from exception |
| **Last Super Admin Protection** | `LastSuperAdminProtectedException` | ✅ Exists | `409 Conflict` | `LAST_SUPER_ADMIN_PROTECTED` | Safe message from exception |
| **Inactive Role Assignment** | `InactiveRoleAssignmentException` | ✅ Exists | `422 Unprocessable Entity` | `INACTIVE_ROLE_ASSIGNMENT` | Safe message from exception |
| **Target User State Violation** | `UserSuspendedException`, `UserDeactivatedException`, `UserPendingVerificationException`, `UserDeletedException`, `UserNotActiveException` *(target user in `AssignUserRolesUseCase`)* | ✅ Exists | `422 Unprocessable Entity` | Exception `.code` | Safe message (actor status errors are caught in `AccessTokenAuthGuard` → `401`) |
| **DB Lock Contention** | `InfrastructureLockNotAvailableException` (`55P03`) | ✅ Exists | `409 Conflict` | `RESOURCE_LOCKED` | `"The resource is currently busy. Please retry your request."` (Never expose SQLSTATE) |
| **DB Transient / Deadlock** | `InfrastructureTransientDatabaseException` (`40P01`, `P2034`) | ✅ Exists | `503 Service Unavailable` | `TEMPORARY_UNAVAILABLE` | `"A temporary conflict occurred. Please retry your request."` (Never expose SQL/P2034) |
| **Invalid Transaction Context** | `InvalidTransactionContextException` | ✅ Exists | `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` | `"An internal server error occurred."` (Log server-side only) |
| **Unmapped Prisma / DB Errors** | `PrismaClientKnownRequestError`, `PrismaClientValidationError`, `PrismaClientInitializationError` | ✅ Prisma | `500` (`503` on connection failure) | `INTERNAL_SERVER_ERROR` / `SERVICE_UNAVAILABLE` | Generic message only (Never expose SQL, table names, constraint names, Prisma codes, or stack traces) |
| **Unexpected Errors** | Unknown `Error` / non-Error throw | Built-in | `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` | `"An internal server error occurred."` (Log stack trace server-side only) |

---

## 8. Response & Pagination Convention

Reuses the existing contracts in `packages/shared-types/src/api.ts` (already used by `HealthController`).

### 8.1 Successful Single-Resource / Action Response
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Role retrieved successfully",
  "data": { "...": "exact Use Case result object" },
  "timestamp": "2026-11-19T08:55:00.000Z"
}
```
*(For `POST /api/v1/roles`, `statusCode` is `201`.)*

### 8.2 Successful Paginated List Response (`GET /api/v1/roles`)
Wraps `PaginatedResponse<RoleSummaryDto>` inside `ApiResponse<T>`:
- `data.items`: `RoleSummaryDto[]`
- `data.meta`: `{ page, limit, total, totalPages, hasNextPage, hasPreviousPage }`
  - `total = result.totalCount` (already excludes `super-admin` for `roles.assign`-only callers per OD-01)
  - `totalPages = total === 0 ? 0 : Math.ceil(total / limit)`
  - `hasNextPage = page < totalPages`
  - `hasPreviousPage = page > 1 && totalPages > 0`
  - Empty results: `items: []`, `meta: { page, limit, total: 0, totalPages: 0, hasNextPage: false, hasPreviousPage: false }`, HTTP `200 OK`.

### 8.3 Non-Paginated List Responses
Preserves exact Use Case output without fake pagination metadata:
- `GET /api/v1/permissions` → `data: { items: PermissionDto[] }`
- `GET /api/v1/users/:userId/roles` → `data: { userId, roles: RoleSummaryDto[] }`

### 8.4 Error & Validation Error Response (`ApiErrorResponse`)
```json
{
  "success": false,
  "statusCode": 400,
  "message": "Request validation failed",
  "error": "VALIDATION_ERROR",
  "errors": {
    "description": ["Required"]
  },
  "timestamp": "2026-11-19T08:55:00.000Z",
  "path": "/api/v1/roles/550e8400-e29b-41d4-a716-446655440000"
}
```

---

## 9. E2E Test Strategy, Fixture Lifecycle & Test Matrix (PO-08 Applied)

### 9.1 Test Infrastructure & Database Safety

- **Runner & HTTP Client (PO-08)**: `node:test` + `tsx --test` using Node 20+ native `fetch()` against a real NestJS `INestApplication` bound to `app.listen(0)` (same global prefix `api/v1`, `cookie-parser`, guards, `ZodValidationPipe`, and `GlobalExceptionFilter` as `main.ts`).
- **Database Safety**: Reuse `verifyTargetDatabase()` (fail-closed check for `mso_recruitment` / `public` / local `inet_server_addr()` / port `5432`) from `apps/api/test/integration/postgres-test-harness.ts`.
  - **Zero destructive operations**: Never run `prisma migrate reset`, `DROP`, or `TRUNCATE`.
  - **Frozen seed untouched**: Never modify `apps/api/prisma/seed.ts`.

### 9.2 Explicit E2E Fixture Preparation & Cleanup Strategy

Because `apps/api/prisma/seed.ts` only seeds the 5 system roles (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`) and leaves `permissions` and `role_permissions` empty, the E2E harness will use an extended `E2EFixtureTracker` wrapped in `try/finally`:

1. **Permission Fixtures**:
   - Before inserting a required canonical permission (e.g., `permissions.read`, `roles.read`, `roles.manage`, `roles.assign`, `users.read`), check `prisma.permission.findUnique({ where: { key } })`.
   - If absent, insert with a generated UUID and record `permissionId` in `tracker.createdPermissionIds`. If already present in DB, reuse it **without** adding it to `createdPermissionIds` (never delete pre-existing rows).
   - For custom permission tests, create uniquely scoped test permissions or reuse tracked permissions.
2. **Role-Permission Assignments**:
   - For **seeded system roles** (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`) that need baseline permissions during E2E execution, check whether `(roleId, permissionId)` already exists in `role_permissions`. Insert only missing pairs and record exact `{ roleId, permissionId }` composite keys in `tracker.createdRolePermissions`.
   - For **test-created custom roles**, record `roleId` in `tracker.createdRoleIds` (cleanup deletes their `role_permissions` and the role row).
3. **User & User-Role Assignments**:
   - Create unique test internal users per suite/test (`id = randomUUID()`, `email = e2e-<label>-<uuid>@rms.test`, `status = ACTIVE`) and record every `userId` in `tracker.createdUserIds`.
   - Insert `user_roles` rows linking test users to their target roles and record `{ userId, roleId }` in `tracker.createdUserRoles`.
   - Track all audit/security log owners (`auditActorIds`, `auditResourceIds`, `securityUserIds`) so all logs generated by test runs are deleted deterministically.
4. **User Session Fixtures *(Strictly Gated on PO-09 Approval)***:
   - **Only after PO-09 is approved** and session persistence is implemented: create tracked `user_sessions` rows for each test actor (recording `sessionId` in `tracker.createdSessionIds`) and sign RS256 access tokens containing `{ sub: userId, sid: sessionId, token_use: 'access' }`.
   - Cleanup deletes `tracker.createdSessionIds` **before** deleting `tracker.createdUserIds`.
   - Do **not** assume or create `user_sessions` fixtures prior to PO-09 approval.
5. **Deterministic FK-Safe Cleanup Order (`finally`)**:
   1. Delete tracked `user_sessions` *(only when PO-09 session table exists)*
   2. Delete tracked `user_roles` (by `userId IN createdUserIds` or `roleId IN createdRoleIds`)
   3. Delete tracked `role_permissions` (exact `createdRolePermissions` pairs + `roleId IN createdRoleIds`)
   4. Delete tracked `business_audit_logs` (by `actorId IN auditActorIds` or `resourceId IN auditResourceIds`)
   5. Delete tracked `security_event_logs` (by `userId IN securityUserIds`)
   6. Delete tracked `roles` (`id IN createdRoleIds` — never seeded system roles)
   7. Delete tracked `permissions` (`id IN createdPermissionIds`)
   8. Delete tracked `users` (`id IN createdUserIds`)

### 9.3 E2E Test Matrix

| ID | Category | HTTP Request(s) | Actor / Auth State | Expected HTTP Status & Assertions |
| :-: | :--- | :--- | :--- | :--- |
| **E2E-01** | Unauthenticated Access | All 12 Access Management endpoints | No cookie / no Bearer / invalid or expired JWT *(+ revoked session once PO-09 approved)* | `401 Unauthorized`, `success: false`, safe `ApiErrorResponse` |
| **E2E-02** | Public Health Isolation | `GET /api/v1/health/liveness` | Unauthenticated | `200 OK` (`@Public()` works with global guards active) |
| **E2E-03** | Dual Token Transport & CSRF (PO-02) | `POST /roles` via Cookie (with & without `Origin` + `X-Requested-With`) and via `Authorization: Bearer` | Authenticated Super Admin | Cookie without CSRF headers → `403` (`CSRF_VALIDATION_FAILED`); Cookie with valid headers → `201`; Bearer without cookie → `201` |
| **E2E-04** | Permission Denied (Non-Admin Roles) | All 12 endpoints | Authenticated Recruiter, Interviewer, Management | `403 Forbidden` (`PERMISSION_DENIED`) |
| **E2E-05** | Super Admin Full Access | `GET /permissions`, `GET /roles`, `GET /roles/:id` | Authenticated Super Admin | `200 OK`; `GET /roles` includes `super-admin` in `items` and `meta.total` |
| **E2E-06** | HR Manager Role Visibility (OD-01) | `GET /api/v1/roles?search=super` and `GET /api/v1/roles` | Authenticated HR Manager (`roles.assign`, no `roles.read`) | `200 OK`; `super-admin` absent from `items` and excluded from `meta.total` |
| **E2E-07** | HR Manager Role Management Restriction | `GET /roles/:id`, `POST /roles`, `PUT /roles/:id`, `POST /roles/:id/deactivate`, `DELETE /roles/:id`, `PUT /roles/:id/permissions`, `GET /permissions` | Authenticated HR Manager | `403 Forbidden` (`PERMISSION_DENIED`) |
| **E2E-08** | Custom Role CRUD Lifecycle (PO-04) | `POST /roles` → `GET /roles/:id` → `PUT /roles/:id` (`{ name, description }`) → `POST /roles/:id/deactivate` (x2 idempotent) → `DELETE /roles/:id` | Authenticated Super Admin | `201` → `200` → `200` → `200` (no duplicate audit on 2nd call) → `200` (`deletedRoleId`, `slug`); audit logs record real `actorId`, `ipAddress`, `userAgent` |
| **E2E-09** | System Role Protection (PO-05) | `PUT /roles/:saId`, `POST /roles/:saId/deactivate`, `DELETE /roles/:saId`, `PUT /roles/:saId/permissions` | Authenticated Super Admin | **`403 Forbidden`** (`SYSTEM_ROLE_MODIFICATION_FORBIDDEN`); 0 audit rows written |
| **E2E-10** | Role Permission Updates (PO-06) | `PUT /api/v1/roles/:customRoleId/permissions` (including duplicate keys & identical repeat call) | Authenticated Super Admin | `200 OK`; deduplicated sorted `permissions`; identical repeat call is no-op (0 extra audit rows) |
| **E2E-11** | Assign & Revoke User Roles (Super Admin) | `PUT /users/:id/roles` → `GET /users/:id/roles` → `GET /users/:id/effective-permissions` → `DELETE /users/:id/roles/:slug` (x2 idempotent) | Authenticated Super Admin | `200 OK`; effective permissions reflect active role union; `super-admin` change records `PRIVILEGE_ROLE_MODIFIED` security event |
| **E2E-12** | HR Manager Role Assignment Hierarchy | `PUT /users/:id/roles` with `['recruiter']` vs `['super-admin']`; `DELETE /users/:saUserId/roles/super-admin` | Authenticated HR Manager | `200 OK` for `recruiter`; `403 Forbidden` (`CANNOT_ASSIGN_SUPER_ADMIN`) for assigning or revoking `super-admin` |
| **E2E-13** | Last Active Super Admin Protection | `DELETE /users/:soleSaId/roles/super-admin` & `PUT /users/:soleSaId/roles` with `['recruiter']` | Authenticated Super Admin (sole active SA) | `409 Conflict` (`LAST_SUPER_ADMIN_PROTECTED`); role assignment preserved in DB |
| **E2E-14** | Inactive Role & In-Use / Duplicate Conflicts | `PUT /users/:id/roles` with deactivated role; `DELETE /roles/:assignedRoleId`; `POST /roles` with duplicate slug | Authenticated Super Admin | `422` (`INACTIVE_ROLE_ASSIGNMENT`), `409` (`ROLE_IN_USE`), `409` (`DUPLICATE_ROLE_SLUG`) |
| **E2E-15** | Malformed Requests, Invalid UUIDs & Spoofing | Invalid UUID in `:roleId`/`:userId`, `PUT /roles/:id` missing `description`, unknown body fields (`actor`, `isSystem`), empty `name`, invalid `slug` | Authenticated Super Admin | `400 Bad Request` (`VALIDATION_ERROR`) with `errors` map; no SQL/Prisma error leaked |
| **E2E-16** | Pagination & Filtering (PO-03) | `GET /roles` (default `limit=20`), `GET /roles?page=1&limit=2&isSystem=true&includeInactive=false&search=rec`; `GET /permissions?resource=roles`; `GET /users/:id/roles?includeInactive=false` | Authenticated Super Admin | `200 OK`; exact `meta` (`limit: 20` default, `total`, `totalPages`, `hasNextPage`, `hasPreviousPage`), accurate empty-result `meta` |
| **E2E-17** | Live Permission Recalculation (OD-03) | Revoke role from active user via Super Admin, then immediately call protected endpoint using that user's existing valid JWT | Affected user with existing non-expired JWT | Immediately `403 Forbidden` without session revocation |
