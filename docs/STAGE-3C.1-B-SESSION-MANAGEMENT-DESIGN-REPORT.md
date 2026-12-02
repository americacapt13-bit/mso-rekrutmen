# Stage 3C.1-B — Session Management Design Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.1-B: Session Management Design (PO-09 Option A — All Decisions Approved)  
**Mode:** DESIGN ONLY — No Implementation Performed  
**Status:** DESIGN ONLY — SM-01 through SM-05 APPROVED (Project Owner); Implementation (Stage 3C.2) Not Yet Authorized/Started  
**Date:** 2026-11-19  

---

## 1. Executive Summary

Following Project Owner approval of **PO-09 Option A (Session-based Authentication)**, Stage 3C.1-B inspected all frozen Identity-Access domain entities, Core Ports, use cases, and the Stage 3B transaction foundation, and produced the complete technical design in [`docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN.md).

All 9 methods of the frozen `IUserSessionRepository` contract map cleanly to the proposed `user_sessions` PostgreSQL table and `PrismaUnitOfWork` without adding or altering any Core Port, Domain entity, or Application Use Case.

---

## 2. Files Inspected

- [`apps/api/src/modules/identity-access/domain/entities/user-session.entity.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/entities/user-session.entity.ts)
- [`apps/api/src/modules/identity-access/domain/entities/user.entity.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/entities/user.entity.ts)
- [`apps/api/src/modules/identity-access/domain/exceptions/identity-access.exceptions.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/exceptions/identity-access.exceptions.ts)
- [`apps/api/src/application/ports/repositories/identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts)
- [`apps/api/src/application/ports/services/token.service.port.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/token.service.port.ts)
- [`apps/api/src/modules/identity-access/application/dtos/identity-access.dtos.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/dtos/identity-access.dtos.ts)
- [`apps/api/src/modules/identity-access/application/use-cases/logout-current-session.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/logout-current-session.use-case.ts)
- [`apps/api/src/modules/identity-access/application/use-cases/logout-all-own-sessions.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/logout-all-own-sessions.use-case.ts)
- [`apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts)
- [`apps/api/src/infrastructure/database/prisma-unit-of-work.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/prisma-unit-of-work.ts)
- [`apps/api/src/infrastructure/database/database-error.mapper.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/database/database-error.mapper.ts)
- [`apps/api/prisma/schema.prisma`](file:///d:/laragon/www/mso-rektrutmen/apps/api/prisma/schema.prisma)
- [`docs/SECURITY.md`](file:///d:/laragon/www/mso-rektrutmen/docs/SECURITY.md) & [`docs/PHASE-1.4-C-STAGE-3A-INFRASTRUCTURE-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/PHASE-1.4-C-STAGE-3A-INFRASTRUCTURE-DESIGN.md)

---

## 3. Decisions & Rationale Summary

1. **Zero Port or Domain Changes**: `UserSession` (`SLIDING_DURATION_MS = 14d`, `ABSOLUTE_DURATION_MS = 30d`, 5-value `SessionRevokeReason`) and `IUserSessionRepository` (9 methods) already encode all required session semantics. User deactivation/suspension reuses canonical `'ADMIN_REVOCATION'` so frozen `SessionRevokeReason` remains untouched.
2. **Read-Only `AccessTokenAuthGuard` Lookup**: `AccessTokenAuthGuard` calls `findById(claims.sid)` without writing `last_used_at` on every API request, avoiding write amplification and row-lock contention on read-heavy endpoints. `last_used_at` is updated at login (`createInitial`) and rotation (`rotate`).
3. **Preserve Original Revocation Metadata**: `revokeSession`, `revokeTokenFamily`, and `revokeAllUserSessions` filter `WHERE revoked_at IS NULL` so already-revoked rows (such as `'ROTATED'` or `'REUSE_DETECTED'`) never have their original timestamp or forensic reason overwritten.
4. **Reuse-Detection Commit Guarantee**: When refresh token reuse is detected, `revokeTokenFamily(..., 'REUSE_DETECTED', tx)` and the `CRITICAL` security event log must **commit** before throwing `TokenReuseDetectedException` (so `PrismaUnitOfWork` does not roll back the family revocation).
5. **Non-Blocking Cleanup (`SM-01` Option A & `SM-03` Option A — Confirmed)**: `deleteExpiredSessions(olderThan)` runs with `olderThan = now` (**0 additional retention days** after `absolute_expires_at`), uses bounded batches of at most **1,000 rows** with `FOR UPDATE SKIP LOCKED` looping until `0` qualifying records remain, and retains `ROTATED` rows until `absolute_expires_at < now` so token-family reuse detection remains intact.

---

## 4. Proposed Database Structure (`user_sessions`) *(Design Approved Under SM-04 — Not Yet Implemented)*

- **Required Columns (`NOT NULL`)**: `id` (UUID PK), `user_id` (UUID FK → `users.id ON DELETE CASCADE`), `token_family_id` (UUID), `refresh_token_hash` (VARCHAR(64) UNIQUE), `expires_at` (TIMESTAMPTZ(6)), `absolute_expires_at` (TIMESTAMPTZ(6)), `last_used_at` (TIMESTAMPTZ(6)), `created_at` (TIMESTAMPTZ(6)).
- **Optional Columns (`NULL`)**: `revoked_at` (TIMESTAMPTZ(6)), `revoke_reason` (VARCHAR(30)), `ip_address` (VARCHAR(45)), `user_agent` (VARCHAR(500)).
- **Foreign Key (1)**:
  1. `user_sessions_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE` — enforces session ownership by an internal user.
- **Proposed CHECK Constraints (4)**:
  1. `chk_user_sessions_token_hash_sha256` (`refresh_token_hash ~ '^[0-9a-f]{64}$'`) — prevents empty strings or raw/non-SHA-256 tokens from being stored.
  2. `chk_user_sessions_expiry_bounds` (`expires_at <= absolute_expires_at AND absolute_expires_at > created_at`) — enforces that sliding expiry never exceeds the 30-day absolute cap.
  3. `chk_user_sessions_revocation_pair` (`(revoked_at IS NULL AND revoke_reason IS NULL) OR (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL)`) — prevents half-revoked inconsistent rows.
  4. `chk_user_sessions_revoke_reason` (`revoke_reason IS NULL OR revoke_reason IN ('ROTATED', 'USER_LOGOUT', 'REUSE_DETECTED', 'PASSWORD_CHANGED', 'ADMIN_REVOCATION')`) — enforces exact alignment with frozen `SessionRevokeReason`.
- **Proposed Indexes & Unique Constraints (7 Total: 2 PK/UNIQUE + 5 Secondary Indexes)**:
  - *Primary Key & Unique Constraint (2)*:
    1. `user_sessions_pkey` — `PRIMARY KEY (id)`
    2. `user_sessions_refresh_token_hash_key` — `UNIQUE (refresh_token_hash)`
  - *Secondary Indexes (5)*:
    3. `user_sessions_user_id_revoked_at_idx` — `INDEX (user_id, revoked_at)`
    4. `user_sessions_token_family_id_revoked_at_idx` — `INDEX (token_family_id, revoked_at)`
    5. `user_sessions_expires_at_idx` — `INDEX (expires_at)`
    6. `user_sessions_absolute_expires_at_idx` — `INDEX (absolute_expires_at)`
    7. `user_sessions_revoked_at_idx` — Partial `INDEX (revoked_at) WHERE revoked_at IS NOT NULL`

---

## 5. Repository Mapping Summary (`IUserSessionRepository`)

All 9 frozen methods map to `PrismaUserSessionRepository` using `resolvePrismaClient(this.prisma, tx)`, `IClockPort`, and `mapPrismaDatabaseError`:
- `create(session, tx?)` → `userSession.create` (`P2002` hash → `DuplicateResourceException`)
- `findById(sessionId, tx?)` → `userSession.findUnique` (hot-path read-only)
- `findByTokenHash(hash, tx?)` → `userSession.findUnique` (read-only)
- `findByTokenHashForUpdate(hash, tx)` → parameterized `$queryRaw ... FOR UPDATE` (**required `tx`**, exclusive row lock)
- `update(session, tx?)` → `userSession.update` (mutable fields only; `P2025` → `EntityNotFoundException`)
- `revokeSession(sessionId, reason, tx?)` → `userSession.updateMany` (`WHERE id AND revoked_at IS NULL`)
- `revokeTokenFamily(familyId, reason, tx?)` → `userSession.updateMany` (`WHERE token_family_id AND revoked_at IS NULL`, returns count)
- `revokeAllUserSessions(userId, reason, tx?)` → `userSession.updateMany` (`WHERE user_id AND revoked_at IS NULL`, returns count)
- `deleteExpiredSessions(olderThan)` → bounded CTE batch delete with `FOR UPDATE SKIP LOCKED` (returns total deleted count)

---

## 6. Token Lifecycle, Security & Concurrency Highlights

- **Token Separation**: 15-minute RS256 access token (`sub`, `sid`, `token_use: 'access'`; no permissions) vs. 32-byte CSPRNG opaque refresh token (SHA-256 hashed in DB; 14-day sliding / 30-day absolute).
- **Immediate Revocation**: Every authenticated request validates `sid` via `findById` + `session.ensureValid(now)` + `user.ensureCanAuthenticate()`.
- **Concurrency**: Concurrent refresh attempts on the same token are serialized by PostgreSQL `FOR UPDATE` (`findByTokenHashForUpdate`). The first request rotates (`S1` → `ROTATED`, inserts `S2`); the second unblocks under `READ COMMITTED`, observes `S1.revokeReason === 'ROTATED'`, revokes the entire `token_family_id` (`REUSE_DETECTED`), commits the revocation + `CRITICAL` security event, and throws `TokenReuseDetectedException`. Other revocation reasons (`USER_LOGOUT`, `PASSWORD_CHANGED`, `ADMIN_REVOCATION`) return normal `401` (`SESSION_REVOKED`) without family revocation or `CRITICAL` alerts (per F-03). Respects `PrismaUnitOfWork` (`maxWait: 5000ms`, `timeout: 10000ms`, no automatic whole-transaction retry).
- **Cookie & CSRF Alignment (`PO-02`)**: `access_token` (`Path=/api/v1`, `HttpOnly`, `Secure` in prod, `SameSite=Lax`), `refresh_token` (`Path=/api/v1/auth/refresh`, `HttpOnly`, `Secure` in prod, `SameSite=Lax`), host-only (no `Domain`). `CsrfOriginGuard` (`Origin` allowlist + `X-Requested-With: XMLHttpRequest`) applies strictly to cookie-authenticated mutations; `Authorization: Bearer` fallback is exempt from browser cookie CSRF.
- **Metadata Hygiene**: `ip_address` and `user_agent` are forensic metadata only; `sid` is never a standalone credential without RS256 signature + `session.userId === claims.sub`.

---

## 7. PostgreSQL Integration Test Strategy

13 integration scenarios (`ST-01` – `ST-13`) defined in Section 8 of the design doc, covering creation, hash uniqueness & SHA-256 CHECK, expiry/revocation CHECKs, hash lookup, atomic rotation, deterministic concurrent refresh (`Deferred` barrier + `FOR UPDATE`), reuse detection & family revocation, self/ownership revocation, admin revocation, `deleteExpiredSessions` retention safety, user deactivation, and transaction rollback — executed against `mso_recruitment` with `verifyTargetDatabase()` and `FixtureTracker` (zero destructive DB commands).

---

## 8. Decision Register (SM-01 through SM-05 — All APPROVED)

| ID | Topic | Status | Approved Decision Scope |
| :-: | :--- | :---: | :--- |
| **SM-01** | Session Retention | **APPROVED — Project Owner** | **Option A** — **0 additional retention days** after `absolute_expires_at` (`olderThan = now`, strict `<` boundary semantics). |
| **SM-02** | Refresh Token Policy | **APPROVED — Project Owner** | **Option A** — Strict zero-grace reuse detection + Web Locks API cross-tab coordination (with fail-closed re-authentication fallback when Web Locks API is unavailable). |
| **SM-03** | Session Cleanup | **APPROVED — Project Owner** | **Option A** — Bounded batch loop of at most **1,000 rows** using `FOR UPDATE SKIP LOCKED` until `0` qualifying records remain. |
| **SM-04** | Schema & Migration (`user_sessions`) | **APPROVED — Project Owner** | Approved `user_sessions` table design (**1 FK**, **4 CHECK constraints**, **7 index/constraint entries**: 1 PK + 1 UNIQUE + 5 secondary indexes). Approval basis: explicit confirmation from Project Owner in the current project discussion. *(Design approval only — implementation has not been authorized or started.)* |
| **SM-05** | Sliding Expiration (F-01) & Per-Reason Reuse Matrix (F-03) | **APPROVED — Project Owner** | F-01 clarified sliding expiration semantics (14d from last rotation, ≤15m drift) and F-03 per-reason reuse detection matrix (only `'ROTATED'` triggers active family `REUSE_DETECTED`; synchronized in Sections 3.2 & 4.1). |

---

## 9. Final Validation & Compliance Confirmation

- All 9 `IUserSessionRepository` method signatures and `UserSession` domain properties verified directly against source code.
- Consistent with Stage 3A/3B transaction (`maxWait: 5000ms`, `timeout: 10000ms`, no automatic retry) and Stage 3C.1 decisions (`PO-01` – `PO-09`).
- **No implementation performed**: Zero repositories, guards, controllers, services, workers, or tests were created or modified.
- **No frozen files modified**: Domain, Core Ports, and Application Use Cases are 100% untouched.
- **No Prisma schema, migration, database, or package changes occurred**.
- **No Git commit or push performed**.
- **Deliverables created (strictly limited to Stage 3C.1-B docs)**:
  1. [`docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN.md)
  2. [`docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN-REPORT.md)

---

## 10. Project Owner Review Findings Summary (Rev. 2)

Following Project Owner review of Stage 3C.1-B, four findings (**F-01** through **F-04**) were investigated against actual source code (including additional inspection of [`apps/api/test/domain/identity-access.domain.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/domain/identity-access.domain.test.ts)) and resolved in Section 10 of [`docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN.md).

### 10.1 Findings Resolution Table

| Finding | Topic | Status | Summary of Resolution |
| :-: | :--- | :---: | :--- |
| **F-01** | Sliding Expiration Semantics | **CLARIFIED** | Verified `UserSession.createInitial()`, `rotate()`, and `ensureValid()`. `expires_at` slides from last login/refresh rotation (`last_used_at`), not per-API-request writes. Because RS256 access tokens expire every 15 minutes, maximum drift from true inactivity is ≤15 minutes (0.074% of 14 days), avoiding read-path DB write amplification. No Domain/Port change needed. |
| **F-02** | Strict Zero-Grace Multi-Tab Refresh | **CLARIFIED** | Confirmed an in-memory JS mutex is insufficient across tabs/windows. Documented cross-tab/multi-window frontend coordination using **Web Locks API (`navigator.locks`)** + **`BroadcastChannel`** + non-sensitive `lastRefreshAt` timestamp, never exposing HttpOnly tokens to JS. Strict zero-grace remains viable without a server grace window; dropped post-commit network response is documented as an accepted fail-safe trade-off. |
| **F-03** | Reuse Detection by Revocation Reason | **CORRECTED** | Original design triggered `REUSE_DETECTED` on *any* revoked refresh token. Corrected to a per-reason matrix: only `ROTATED` triggers active family-wide `REUSE_DETECTED` + `CRITICAL` alert; `REUSE_DETECTED` logs `WARN` (idempotent family check); `USER_LOGOUT`, `PASSWORD_CHANGED`, and `ADMIN_REVOCATION` return normal `401` (`SESSION_REVOKED`) without family revocation or `CRITICAL` reuse alerts, preserving original reasons. |
| **F-04** | Cleanup Retention & Reuse Boundary | **CORRECTED** | Original SQL `revoked_at IS NOT NULL AND revoked_at < $1` risked deleting `'ROTATED'` rows while a descendant session was still active if `olderThan = now`. Corrected SQL gates `'ROTATED'` rows strictly on `absolute_expires_at < $1` (mathematically guaranteeing no active descendant exists), added `user_sessions_absolute_expires_at_idx`, and defined 6 boundary test scenarios (`CT-01` – `CT-06`). |

### 10.2 Approved Decisions Summary (SM-01 through SM-05 — All APPROVED)

- **All Session Management & Prior Decisions APPROVED (Project Owner)**:
  - `PO-01` – `PO-08`, `PO-09 Option A` (Session-based Authentication), Stage 3A/3B transaction settings (`maxWait: 5000ms`, `timeout: 10000ms`, no automatic retry).
  - **SM-01 (`APPROVED — Project Owner`)**: Option A — **0 additional retention days** after `absolute_expires_at` (`olderThan = now`, strict `<` comparisons; `ROTATED` rows retained until `absolute_expires_at < now`, expired unrevoked and terminal non-`ROTATED` revoked rows eligible immediately after their boundary).
  - **SM-02 (`APPROVED — Project Owner`)**: Option A — Strict zero-grace reuse detection + Web Locks API cross-tab coordination, with **fail-closed re-authentication fallback** (no automatic refresh via per-tab mutex, no grace period, no JS access to HttpOnly cookies) when Web Locks API is unavailable. `BroadcastChannel` and `localStorage` remain notification/UI-hint channels only, never an atomic cross-tab lock substitute.
  - **SM-03 (`APPROVED — Project Owner`)**: Option A — Bounded batch loop of at most **1,000 rows** using `FOR UPDATE SKIP LOCKED` until `0` qualifying records remain.
  - **SM-04 (`APPROVED — Project Owner`)**: Approved `user_sessions` schema & SQL migration design (**1 FK**, **4 CHECK constraints**, **7 index/constraint entries**: 1 PK + 1 UNIQUE + 5 secondary indexes). Approval basis: explicit confirmation from Project Owner in the current project discussion. *(Design approval only — does not authorize implementation; Stage 3C.2 has NOT started.)*
  - **SM-05 (`APPROVED — Project Owner`)**: F-01 clarified sliding expiration semantics and F-03 per-reason reuse detection matrix (synchronized across Sections 3.2, 4.1, and 10.3).

### 10.3 Compliance Confirmation

- **All SM-01 through SM-05 design decisions are APPROVED — Project Owner**, and **Stage 3C.2 implementation has NOT started** (separate implementation authorization is still required).
- **No implementation performed**: Zero repositories, guards, controllers, services, frontend code, or workers were created or modified.
- **No frozen files modified**: Domain, Core Ports, and Application Use Cases are 100% untouched.
- **No Prisma schema, SQL migration, database, or package changes occurred**.
- **No Git commit or push performed**.
- **Files updated (strictly limited to Stage 3C.1-B design docs)**:
  1. [`docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN.md)
  2. [`docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.1-B-SESSION-MANAGEMENT-DESIGN-REPORT.md)
