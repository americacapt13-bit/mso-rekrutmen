# Stage 3B.5 — PostgreSQL Integration Test Report

**Project**: Recruitment Management System (RMS)  
**Stage**: Phase 1.4-C — Stage 3B.5: PostgreSQL Integration Tests (Updated after Review Findings Correction)  
**Status**: Complete (Awaiting Project Owner Review)  
**Date**: 2026-11-19

---

## 1. Executive Summary

Stage 3B.5 verified the Prisma + PostgreSQL Infrastructure Layer (Stages 3B.1–3B.4) and frozen Stage 2.2 Access Management Use Cases against the real local PostgreSQL database (`mso_recruitment` on `localhost:5432`, schema `public`, server address `::1/128`).

Following Project Owner review findings, six test-quality corrections were applied and verified:
1. **E3/E7 Deterministic Concurrency**: Replaced passive `Promise.allSettled()` racing with an explicit advisory lock barrier on `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` and direct `pg_locks` contention assertion (`granted = false`) across two independent connections.
2. **C3-rollback Explicit Contention Assertion**: Added mandatory `waitForAdvisoryLockContention()` assertion requiring `ctxB` to appear in `pg_locks` with `granted = false` before `ctxA` triggers rollback.
3. **G3/G4 Specific PostgreSQL Error Assertions**: Replaced generic `assert.rejects()` with explicit assertions for SQLSTATE `23514` + `chk_security_event_logs_severity` (`G3`) and invalid UUID syntax/parsing errors on `resource_id` (`G4`).
4. **Timeout & Cleanup Safety**: Wrapped all `Deferred`-gated and concurrent transactions in `try/finally` blocks that release gates and `await Promise.allSettled(...)` even on assertion failure, alongside `FixtureTracker.cleanup()` and `disconnect()`.
5. **Database Server Address Verification**: Extended `verifyTargetDatabase()` to verify `inet_server_addr()` against permitted local development addresses (`127.0.0.1`, `127.0.0.1/32`, `::1`, `::1/128`), failing closed if unmatched.
6. **D4 Unique UUID Fixture Isolation**: Replaced static hardcoded UUIDs in `D4` with dynamically generated unique UUID pairs sorted lexicographically (`[u1, u2].sort()`).

All **19 integration tests across 8 suites** passed (`0` failures, `0` skipped) in `3094.0663 ms`.

---

## 2. Database Environment Verification

Verified directly via `verifyTargetDatabase(ctxA.prisma)` (`SELECT current_database() AS db, current_schema() AS schema, inet_server_addr()::text AS addr, inet_server_port() AS port`):
- **Database**: `mso_recruitment`
- **Schema**: `public`
- **Server Address (`inet_server_addr()`)**: `::1/128` (verified in `PERMITTED_LOCAL_SERVER_ADDRS`)
- **Port**: `5432`
- **Seeded System Roles Present (Untouched)**: `super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`
- **Pre-existing Users / Active Super Admins**: `0` before suite start (verified via `before()` assertion)
- **Safety Guarantees**: No `prisma migrate reset`, no `DROP DATABASE`, no `TRUNCATE`, and no schema/migration changes were executed.

---

## 3. Integration Test Architecture

Located in `apps/api/test/integration/` (isolated from unit tests):
- `apps/api/test/integration/postgres-test-harness.ts`:
  - `createIndependentAdapterContext()`: creates an independent `PrismaService` connection (`$connect()`) with its own `PrismaUnitOfWork`, all 5 `Prisma*Repository` adapters, `CryptoIdGenerator`, `SystemClockAdapter`, and all 12 Stage 2.2 Use Cases.
  - `verifyTargetDatabase()`: enforces `mso_recruitment` / `public` / local `inet_server_addr()` / `5432` before any test writes occur (fails closed).
  - `waitForAdvisoryLockContention()`: polls `pg_locks` for `locktype = 'advisory' AND granted = false` on `(classid, objid)` to prove real PostgreSQL lock blocking.
  - `createDeferred()` & `withTimeout()`: deterministic barrier synchronization and deadlock/hang protection.
  - `FixtureTracker`: tracks every test-created `userId`, `roleId`, `permissionId`, `auditActorId`, `auditResourceId`, and `securityUserId`, deleting strictly those tracked UUIDs in `finally` in safe FK order.
- `apps/api/test/integration/postgresql-integration.test.ts`: executes all 7 mandatory scenario categories (`A`–`G`) against real PostgreSQL.

---

## 4. Test List & Results

| Suite | Test Case | Duration | Status |
| :--- | :--- | :--- | :--- |
| A. Transaction Foundation | `A1/A3`: Commit & visibility on independent connection | 57.42 ms | PASS |
| A. Transaction Foundation | `A2/A4`: Rollback discards repository writes | 16.66 ms | PASS |
| A. Transaction Foundation | `A5/A6`: Reject foreign `ITransactionContext` without global fallback | 9.83 ms | PASS |
| B. Transaction Client Propagation | `B1`: Propagate single `tx` across all 5 repositories (rollback & commit) | 180.40 ms | PASS |
| C. Advisory Lock | `C1/C2/C3/C5`: Block second connection until commit & auto-release | 72.81 ms | PASS |
| C. Advisory Lock | `C3-rollback`: Assert `pg_locks` waiting (`granted=false`), then release on rollback | 22.39 ms | PASS |
| C. Advisory Lock | `C4`: Distinct advisory lock keys proceed concurrently | 4.01 ms | PASS |
| C. Advisory Lock | `C6`: Reject keys outside signed 32-bit integer range | 1.44 ms | PASS |
| D. Row Locking | `D1`: `findByIdForUpdate` on User blocks conflicting `FOR UPDATE` (`55P03`) | 243.17 ms | PASS |
| D. Row Locking | `D2`: `findByIdForUpdate` on Role blocks conflicting `FOR UPDATE` (`55P03`) | 161.21 ms | PASS |
| D. Row Locking | `D3`: `findBySlugForShare` allows concurrent `FOR SHARE` while blocking `FOR UPDATE` | 230.28 ms | PASS |
| D. Row Locking | `D4`: `findBySlugsForShare` locks multiple roles in `ORDER BY id ASC` (dynamic UUIDs) | 17.63 ms | PASS |
| E. Last Active Super Admin Protection | `E1/E2/E4`: Protect sole active Super Admin (revoke, replace-all, inactive user ignored) | 63.24 ms | PASS |
| E. Last Active Super Admin Protection | `E5/E6`: Allow revoke when 2+ active Super Admins exist; non-destructive assign succeeds | 52.09 ms | PASS |
| E. Last Active Super Admin Protection | `E3/E7`: Deterministic barrier + `pg_locks` contention on `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` allows only 1 revoke | 75.15 ms | PASS |
| F. Audit & Security Log Atomicity | `F1/F2`: Role create persists audit; failed system role update emits 0 audits | 43.78 ms | PASS |
| F. Audit & Security Log Atomicity | `F3/F4/F5/F6`: Assign/revoke atomicity, rollback on failure, idempotent revoke = 0 duplicates | 78.65 ms | PASS |
| F. Audit & Security Log Atomicity | `F7/F8`: JSONB objects, `Prisma.JsonNull`, and SQL `NULL` round-trip accurately | 20.82 ms | PASS |
| G. Database Constraints | `G1-G6`: FK (`P2003`), `CHECK` severity (`23514` / `chk_security_event_logs_severity`), UUID `resource_id`, unique `slug` | 43.35 ms | PASS |

---

## 5. Test Matrix (PASS/FAIL)

| Test ID | Scenario | Components Tested | Setup | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `A1/A3` | Commit & Tx Visibility | `PrismaUnitOfWork`, `PrismaRoleRepository` | Write inside `ctxA` UoW; read via `tx` and `ctxB` before/after commit | Visible in `tx`, invisible in `ctxB` pre-commit, visible post-commit | Verified via `ctxB.roleRepo.findById` | PASS |
| `A2/A4` | Rollback on Error | `PrismaUnitOfWork`, `PrismaRoleRepository` | Write inside `ctxA` UoW then throw | `ctxB` finds `null` after rollback | `afterRollback === null` | PASS |
| `A5/A6` | Foreign `ITransactionContext` | `resolvePrismaClient`, `PrismaRoleRepository`, `PrismaUnitOfWork` | Pass plain `{ transactionId }` object | Throw `InvalidTransactionContextException`; 0 rows in DB | Threw `InvalidTransactionContextException`; DB row `null` | PASS |
| `B1` | 5-Repo Tx Propagation | All 5 `Prisma*Repository` adapters + `PrismaUnitOfWork` | Write user, role, role-perms, user-role, audit, security in one `tx`; abort once, then commit once | Abort leaves 0 rows in `ctxB`; commit persists all atomically | Verified row counts in `ctxB` for all 5 tables | PASS |
| `C1/C2/C3/C5` | Advisory Lock Contention & Commit Release | `PrismaUnitOfWork.acquireAdvisoryLock` | `ctxA` locks `(9101, 7001)`, `ctxB` requests same lock | `pg_locks` shows `ctxB` waiting (`granted=false`); `ctxB` acquires post-commit; 0 locks remain | Event order `['tx1:acquired', 'tx1:committing', 'tx2:acquired']`, 0 remaining locks | PASS |
| `C3-rb` | Advisory Lock Release on Rollback | `PrismaUnitOfWork.acquireAdvisoryLock` | `ctxA` locks `(9101, 7002)`; `ctxB` waits; `waitForAdvisoryLockContention` asserts `granted=false`; `ctxA` throws | Contention observed in `pg_locks`; `ctxB` acquires immediately after rollback | `waitingAdvisory === true`; event order `['tx1:acquired', 'tx1:aborting', 'tx2:acquired']` | PASS |
| `C4` | Distinct Advisory Keys | `PrismaUnitOfWork.acquireAdvisoryLock` | `ctxA` locks `(9102, 1)`, `ctxB` locks `(9102, 2)` simultaneously | Both locks acquired concurrently without blocking | Both `tx1Locked` and `tx2Locked` resolved concurrently | PASS |
| `C6` | Signed Int32 Validation | `PrismaUnitOfWork.acquireAdvisoryLock` | Keys `2147483648`, `-2147483649`, `1.5` | Reject with `InvalidTransactionContextException` | All 3 rejected with `InvalidTransactionContextException` | PASS |
| `D1` | User `FOR UPDATE` Lock | `PrismaUserRepository.findByIdForUpdate` | `ctxA` locks user row; `ctxB` sets `lock_timeout='120ms'` and calls `findByIdForUpdate` | `ctxB` throws `InfrastructureLockNotAvailableException` (`55P03`), succeeds post-release | Caught `55P03`; succeeded after `ctxA` commit | PASS |
| `D2` | Role `FOR UPDATE` Lock | `PrismaRoleRepository.findByIdForUpdate` | `ctxA` locks role row; `ctxB` sets `lock_timeout='120ms'` and calls `findByIdForUpdate` | `ctxB` throws `InfrastructureLockNotAvailableException` (`55P03`) | Caught `55P03` | PASS |
| `D3` | Role `FOR SHARE` vs `FOR UPDATE` | `PrismaRoleRepository.findBySlugForShare` | `ctxA` & `ctxB` both call `findBySlugForShare`; `ctxC` attempts `findByIdForUpdate` with `lock_timeout='120ms'` | `ctxA` & `ctxB` both succeed concurrently; `ctxC` throws `55P03` | `tx1Shared` & `tx2Shared` resolved; `ctxC` threw `55P03` | PASS |
| `D4` | Multi-Role `ORDER BY id ASC` | `PrismaRoleRepository.findBySlugsForShare` | Dynamic unique `[u1, u2].sort()`; pass `[roleB.slug, roleA.slug]` where `roleA.id < roleB.id` | Returned array ordered `[id1, id2]` | `locked[0].id === id1`, `locked[1].id === id2` | PASS |
| `E1/E2/E4` | Sole Active Super Admin Protection | `RevokeUserRoleUseCase`, `AssignUserRolesUseCase` | 1 `ACTIVE` + 1 `SUSPENDED` Super Admin | Revoke & replace-all throw `LastSuperAdminProtectedException`; DB retains `super-admin` | Threw `LastSuperAdminProtectedException`; `user_roles` intact | PASS |
| `E5/E6` | 2+ Active Super Admins & Non-Destructive Assign | `AssignUserRolesUseCase`, `RevokeUserRoleUseCase` | 2 `ACTIVE` Super Admins | Assign `[super-admin, recruiter]` & revoke `super-admin` from `user1` succeed | `user1` reduced to `['recruiter']`; `super-admin` removed in DB | PASS |
| `E3/E7` | Deterministic Concurrent Last Super Admin Race | `RevokeUserRoleUseCase`, `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` | `ctxA` acquires `SUPER_ADMIN_MEMBERSHIP_LOCK_KEY` and pauses at barrier; `ctxB` calls `revokeUserRole`; assert `pg_locks` waiting (`granted=false`); release `ctxA` | `pg_locks` contention observed; `ctxA` fulfills, `ctxB` rejects `LastSuperAdminProtectedException`, DB retains 1 | `contentionObserved === true`, `res1='fulfilled'`, `res2='rejected'` (`LastSuperAdminProtectedException`), DB count=`1` | PASS |
| `F1/F2` | Role Audit Atomicity | `CreateCustomRoleUseCase`, `UpdateCustomRoleUseCase` | Create custom role; then attempt to update `super-admin` | Create writes 1 audit row; failed system-role update writes 0 audit rows | `createAudits.length === 1`, `systemRoleAudits === 0` | PASS |
| `F3/F4/F5/F6` | Assign/Revoke Audit+Security Atomicity & Idempotency | `AssignUserRolesUseCase`, `RevokeUserRoleUseCase` | Assign `super-admin`, fail on inactive role, revoke `super-admin`, repeat revoke | Counts progress `1 -> 1 (fail) -> 2 (revoke) -> 2 (idempotent)` | Exact DB counts verified in `ctxB` | PASS |
| `F7/F8` | JSONB & `NULL` Handling | `PrismaBusinessAuditLogRepository`, `PrismaSecurityEventLogRepository` | Append `null`, nested object, and `undefined` | `null` -> JSONB `'null'`, `undefined` -> SQL `NULL`, nested object preserved | Verified via `jsonb_typeof` and `IS NULL` SQL query | PASS |
| `G1-G6` | PostgreSQL Constraints | `business_audit_logs`, `security_event_logs`, `roles`, `user_roles` | `G1`/`G2`/`G6` FKs (`P2003`), `G3` `23514` + `chk_security_event_logs_severity`, `G4` invalid UUID, `G5` duplicate slug | All rejected with exact PostgreSQL / mapped errors | All 6 constraints verified with specific error assertions | PASS |

---

## 6. Verification Results (All Suites, Typecheck, Lint, Build)

| Check | Command | Result |
| :--- | :--- | :--- |
| PostgreSQL Integration Tests | `pnpm --filter @repo/api exec tsx --test test/integration/postgresql-integration.test.ts` | **19 PASS / 0 FAIL / 0 SKIP** across **8 suites** (`3094.0663 ms`) |
| Existing API Unit & Contract Tests | `pnpm --filter @repo/api exec tsx --test test/infrastructure/*.test.ts test/application/*.test.ts test/domain/*.test.ts` | **182 PASS / 0 FAIL / 0 SKIP** across **67 suites** (`2894.457 ms`) |
| Workspace Typecheck | `pnpm typecheck` | **Exit code 0** across all 7 workspace projects |
| API NestJS Build | `pnpm --filter @repo/api build` | **Exit code 0** (`nest build`) |
| Workspace Lint | `pnpm lint` | **Exit code 0** across all 7 workspace projects |

---

## 7. New & Modified Files

### Modified Files (Scope-Limited)
- `apps/api/test/integration/postgres-test-harness.ts` — added `inet_server_addr()` verification in `verifyTargetDatabase()` and `waitForAdvisoryLockContention()`.
- `apps/api/test/integration/postgresql-integration.test.ts` — applied all 6 review findings corrections (`E3/E7`, `C3-rollback`, `G3/G4`, `try/finally` safety, host verification assertion, `D4` dynamic UUIDs).
- `docs/reports/STAGE-3B.5-POSTGRESQL-INTEGRATION-TEST-REPORT.md` — updated with correction details, concurrency & constraint evidence, and latest verification outputs.

### Frozen Layers
- Domain, Core Ports, Application Use Cases, Infrastructure implementation, Prisma schema, and migrations remain untouched.

---

## 8. Known Limitations & Recommendations

- **Known Limitations**:
  - Integration tests execute against local development PostgreSQL `mso_recruitment` (`::1/128:5432`) sequentially across test cases using UUID-isolated fixtures, assuming no external process concurrently creates/deletes `super-admin` user assignments during test execution (guarded by the `before()` check confirming `0` pre-existing active Super Admins).
  - `G4` asserts Prisma's client/driver UUID rejection (`Error creating UUID|invalid input syntax for type uuid`) because Prisma rejects non-UUID strings before PostgreSQL execution.
- **Recommendations**:
  - Proceed to Stage 3C (Controller / HTTP Presentation Layer & E2E wiring) once Project Owner approves Stage 3B.5.
