# Stage 3C.2-A — Database Schema & Migration (`user_sessions`) Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.2-A: Database Schema & Migration (`user_sessions`)  
**Status:** Complete — Awaiting Project Owner Review & Explicit Approval for Stage 3C.2-B  
**Date:** 2026-11-20  

---

## 1. Approved Project Owner Decisions Applied

- **AUTH-01 (Option A)**: Additive `IUserCredentialRepository` recorded in design/plan docs *(implementation deferred to Stage 3C.2-D)*.
- **AUTH-02 (Option A)**: `jose`, `argon2`, `cookie-parser`, `@types/cookie-parser`, `zod` recorded in design/plan docs *(installation deferred to Stages 3C.2-C & 3C.2-E)*.
- **AUTH-03 (Option A)**: PEM env vars or file path recorded in design/plan docs *(implementation deferred to Stage 3C.2-C)*.
- **AUTH-04 (Option A)**: `GET /api/v1/auth/me` deferred.
- **AUTH-05**: Implementation plan approved; **Stage 3C.2-A ONLY** authorized and executed.

---

## 2. Pre-Implementation Documentation Corrections Applied (`COR-01` – `COR-05`)

Updated [`docs/STAGE-3C.2-HTTP-AUTHENTICATION-AUDIT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-HTTP-AUTHENTICATION-AUDIT.md) and [`docs/STAGE-3C.2-HTTP-AUTHENTICATION-IMPLEMENTATION-PLAN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-HTTP-AUTHENTICATION-IMPLEMENTATION-PLAN.md):
- **COR-01 (Controlled Migration Strategy)**: Removed `prisma migrate dev --create-only`; applied controlled manual SQL migration creation + `prisma validate` + `prisma generate` + `prisma migrate deploy` without modifying old migrations or running destructive commands.
- **COR-02 (`updateLastLogin` Verification)**: Verified directly in source code that `IUserRepository.updateLastLogin(userId: string, loginAt: Date, tx?: ITransactionContext): Promise<void>` **already exists** in frozen [`identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts#L28-L32) and is implemented in [`prisma-user.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-user.repository.ts#L147-L161). No additive port or frozen-contract change is needed for `updateLastLogin`.
- **COR-03 (`@AuthenticatedOnly()`)**: Added `@AuthenticatedOnly()` decorator semantics alongside `@Public()`, `@RequirePermissions()`, `@RequireAnyPermission()`, and default-deny; assigned `@AuthenticatedOnly()` to `/api/v1/auth/logout` and `/api/v1/auth/logout-all`.
- **COR-04 (Database Target Verification)**: Verified host, port, database name, schema, `inet_server_addr()`, and local development environment before migration.
- **COR-05 (Test Baseline)**: Executed and recorded full pre-migration baseline before any schema or migration edits.

---

## 3. Target Database Verification (`COR-04`)

Verified read-only against PostgreSQL prior to applying migration:
- **Environment `NODE_ENV`**: `development`
- **Connection URL Host**: `localhost`
- **Connection URL Port**: `5432`
- **Database (`current_database()`)**: `mso_recruitment`
- **Schema (`current_schema()`)**: `public`
- **Server Address (`inet_server_addr()`)**: `::1/128` (verified local loopback)
- **Server Port (`inet_server_port()`)**: `5432`
- **Pre-Migration Status (`prisma migrate status`)**: `7 migrations found in prisma/migrations`, `Database schema is up to date!`
- **Post-Migration Status (`prisma migrate status`)**: `8 migrations found in prisma/migrations`, `Database schema is up to date!`

---

## 4. Prisma Schema & Migration SQL Summary (Aligned with Approved SM-04)

### Prisma Schema Changes (`apps/api/prisma/schema.prisma`)
- Added relation field `sessions UserSession[] @relation("UserSessions")` on `User`.
- Added `model UserSession` (`@@map("user_sessions")`) with all 12 approved columns, `@unique` on `refreshTokenHash`, FK to `User` (`onDelete: Cascade`), and 4 Prisma `@@index` declarations (`[userId, revokedAt]`, `[tokenFamilyId, revokedAt]`, `[expiresAt]`, `[absoluteExpiresAt]`).

### Controlled SQL Migration (`apps/api/prisma/migrations/20261120085800_add_user_sessions/migration.sql`)
- **Table**: `user_sessions` (12 columns, `PRIMARY KEY ("id")` → `user_sessions_pkey`).
- **Unique Index (1)**: `user_sessions_refresh_token_hash_key` on `("refresh_token_hash")`.
- **Secondary Indexes (5)**:
  1. `user_sessions_user_id_revoked_at_idx` on `("user_id", "revoked_at")`
  2. `user_sessions_token_family_id_revoked_at_idx` on `("token_family_id", "revoked_at")`
  3. `user_sessions_expires_at_idx` on `("expires_at")`
  4. `user_sessions_absolute_expires_at_idx` on `("absolute_expires_at")`
  5. `user_sessions_revoked_at_idx` partial index on `("revoked_at") WHERE "revoked_at" IS NOT NULL`
- **Foreign Key (1)**: `user_sessions_user_id_fkey` → `users(id) ON DELETE CASCADE ON UPDATE CASCADE`.
- **CHECK Constraints (4)**:
  1. `chk_user_sessions_token_hash_sha256` (`"refresh_token_hash" ~ '^[0-9a-f]{64}$'`)
  2. `chk_user_sessions_expiry_bounds` (`"expires_at" <= "absolute_expires_at" AND "absolute_expires_at" > "created_at"`)
  3. `chk_user_sessions_revocation_pair` (both `NULL` or both `NOT NULL`)
  4. `chk_user_sessions_revoke_reason` (`NULL` or one of `'ROTATED'`, `'USER_LOGOUT'`, `'REUSE_DETECTED'`, `'PASSWORD_CHANGED'`, `'ADMIN_REVOCATION'`)

---

## 5. Constraint & Index Verification Results (Real PostgreSQL)

Executed [`apps/api/test/database/user-sessions-schema.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/database/user-sessions-schema.test.ts) against `mso_recruitment`:
- Verified all 12 columns in `information_schema.columns`.
- Verified all **7 index/constraint entries** in `pg_indexes` (1 PK + 1 UNIQUE + 5 secondary indexes, including partial `WHERE (revoked_at IS NOT NULL)` predicate on `user_sessions_revoked_at_idx`).
- Verified **1 FK** (`contype = 'f'`, `confdeltype = 'c'` = `ON DELETE CASCADE`) and all **4 CHECK constraints** in `pg_constraint`.
- Verified active runtime enforcement on real writes: valid active & revoked inserts succeed; duplicate `refresh_token_hash` rejected (`P2002`); non-existent `user_id` rejected (`P2003`); all 4 CHECK violations rejected with PostgreSQL SQLSTATE `23514` and exact constraint names.
- All test-created rows cleaned up in `after()` without touching pre-existing data.

---

## 6. Test Results: Baseline (Before) vs. Post-Migration (After)

| Suite / Check | Baseline (Before 3C.2-A) | Post-Migration (After 3C.2-A) | Regression? |
| :--- | :--- | :--- | :---: |
| Domain + Application + Infrastructure Unit/Contract Tests | **182 PASS / 0 FAIL / 0 SKIP** (67 suites) | **182 PASS / 0 FAIL / 0 SKIP** (67 suites) | None |
| Stage 3B.5 PostgreSQL Integration Tests (`postgresql-integration.test.ts`) | **19 PASS / 0 FAIL / 0 SKIP** (8 suites) | **19 PASS / 0 FAIL / 0 SKIP** (8 suites) | None |
| Existing DB Schema Verification (`pnpm --filter @repo/api test:db`) | **28 PASS / 0 FAIL / 0 SKIP** (9 suites) | **28 PASS / 0 FAIL / 0 SKIP** (9 suites) | None |
| **NEW** `user_sessions` Schema Verification (`user-sessions-schema.test.ts`) | N/A | **4 PASS / 0 FAIL / 0 SKIP** (1 suite) | N/A |
| **Total Automated Tests** | **229 PASS / 0 FAIL / 0 SKIP** | **233 PASS / 0 FAIL / 0 SKIP** | **None** |
| Workspace Typecheck (`pnpm typecheck`) | **PASS** (7/7 projects, exit 0) | **PASS** (7/7 projects, exit 0) | None |
| Workspace Lint (`pnpm lint`) | **PASS** (7/7 projects, exit 0) | **PASS** (7/7 projects, exit 0) | None |
| API NestJS Build (`pnpm --filter @repo/api build`) | **PASS** (`nest build`, exit 0) | **PASS** (`nest build`, exit 0) | None |

---

## 7. Files Created & Modified

### Created
1. [`apps/api/prisma/migrations/20261120085800_add_user_sessions/migration.sql`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/migrations/20261120085800_add_user_sessions/migration.sql)
2. [`apps/api/test/database/user-sessions-schema.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/database/user-sessions-schema.test.ts)
3. [`docs/STAGE-3C.2-A-DATABASE-SCHEMA-MIGRATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-A-DATABASE-SCHEMA-MIGRATION-REPORT.md)

### Modified
1. [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma) (added `UserSession` model & `User.sessions` relation)
2. [`docs/STAGE-3C.2-HTTP-AUTHENTICATION-AUDIT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-HTTP-AUTHENTICATION-AUDIT.md) (applied `AUTH-01`–`AUTH-05` & `COR-02`)
3. [`docs/STAGE-3C.2-HTTP-AUTHENTICATION-IMPLEMENTATION-PLAN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-HTTP-AUTHENTICATION-IMPLEMENTATION-PLAN.md) (applied `AUTH-01`–`AUTH-05` & `COR-01`–`COR-05`)

---

## 8. Scope & Stop-Gate Confirmation

- **Untouched**: All 7 previous migrations, `seed.ts`, frozen Domain, Core Ports, Application Use Cases, Stage 3B repository adapters, `PrismaUnitOfWork`, `package.json`, `pnpm-lock.yaml`, and `.env` remain untouched.
- **No destructive DB operations** (`migrate reset`, `DROP DATABASE`, `TRUNCATE`) were executed.
- **No Git commit or push** was performed.
- **Stage 3C.2-B (`PrismaUserSessionRepository`) has NOT started**; stopping at the Stage 3C.2-A gate awaiting Project Owner review and explicit authorization.
