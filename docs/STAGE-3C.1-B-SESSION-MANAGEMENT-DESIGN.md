# Stage 3C.1-B — Session Management Technical Design

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.1-B: Session Management Design (PO-09 Option A — All Decisions Approved)  
**Status:** DESIGN ONLY — SM-01 through SM-05 APPROVED (Project Owner); Implementation (Stage 3C.2) Not Yet Authorized/Started  
**Date:** 2026-11-19  

---

## 1. Context, Scope & Mandatory Constraints

Following Project Owner approval of **PO-09 Option A (Session-based Authentication)**, this document defines the complete technical design for persistent PostgreSQL session management as a prerequisite for Stage 3C.2 (HTTP Authentication).

### 1.1 Frozen Contracts & Non-Negotiable Constraints

- **Frozen Layers (Zero Modifications)**:
  - Domain Entity: [`UserSession`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/entities/user-session.entity.ts) (`SLIDING_DURATION_MS = 14 days`, `ABSOLUTE_DURATION_MS = 30 days`, `SessionRevokeReason` union).
  - Core Port: [`IUserSessionRepository`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts) (exact 9 methods; no new port methods introduced).
  - Token Port: [`ITokenService`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/services/token.service.port.ts) (`AccessTokenClaims { sub, sid, token_use: 'access' }`, 32-byte opaque refresh tokens + SHA-256 hex digest).
  - Identity-Access Use Cases: [`LogoutCurrentSessionUseCase`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/logout-current-session.use-case.ts), [`LogoutAllOwnSessionsUseCase`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/logout-all-own-sessions.use-case.ts), [`AdminRevokeUserSessionsUseCase`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/admin-revoke-user-sessions.use-case.ts).
- **Existing Infrastructure Decisions Respected**:
  - PostgreSQL + Prisma ORM, `PrismaUnitOfWork` (`maxWait: 5000ms`, `timeout: 10000ms`), no automatic whole-transaction retry, `resolvePrismaClient(prisma, tx)` with fail-closed `InvalidTransactionContextException`.
  - Approved Stage 3C.1 decisions `PO-01` – `PO-08` (including `PO-02`: HttpOnly `access_token` cookie with `Authorization: Bearer` fallback; CSRF protection strictly on cookie-authenticated mutations).
- **Design-Only Gate**: No Prisma schema edits, migrations, repository implementations, guards, workers, or database operations are performed in this stage.

---

## 2. Database Model (`user_sessions`)

### 2.1 Proposed Table Definition

The `user_sessions` table maps 1:1 to the frozen [`UserSession`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/entities/user-session.entity.ts) domain entity. Raw refresh tokens are **never** stored.

| Column | PostgreSQL Type | Nullable | Default | Classification | Purpose & Rationale |
| :--- | :--- | :---: | :--- | :---: | :--- |
| `id` | `UUID` | `NOT NULL` | `gen_random_uuid()` | Required (PK) | Unique session identifier (`sid` claim in RS256 access token). Matches `UserSession.id`. |
| `user_id` | `UUID` | `NOT NULL` | — | Required (FK) | Owner internal user (`users.id`). Enforces strict session ownership and user-scoped revocation. |
| `token_family_id` | `UUID` | `NOT NULL` | — | Required | Logical device/login chain identifier. Shared across all rotated refresh tokens from one login; enables atomic family-wide revocation on token reuse. |
| `refresh_token_hash` | `VARCHAR(64)` | `NOT NULL` | — | Required (UNIQUE) | Lowercase SHA-256 hex digest (64 hex chars) of the 32-byte CSPRNG opaque refresh token. Raw token is never persisted. |
| `expires_at` | `TIMESTAMPTZ(6)` | `NOT NULL` | — | Required | Effective idle/sliding expiration (`min(last_used_at + 14d, absolute_expires_at)`). Enforces 14-day inactivity timeout. |
| `absolute_expires_at` | `TIMESTAMPTZ(6)` | `NOT NULL` | — | Required | Immutable hard session expiration (`initial_login_at + 30d`). Copied verbatim to child rows on rotation so a session can never be extended past 30 days. |
| `revoked_at` | `TIMESTAMPTZ(6)` | `NULL` | `NULL` | Optional | Timestamp when session became inactive via rotation, logout, reuse detection, password change, or admin revocation. `NULL` denotes an unrevoked session. |
| `revoke_reason` | `VARCHAR(30)` | `NULL` | `NULL` | Optional | Canonical revocation reason matching `SessionRevokeReason`: `'ROTATED'`, `'USER_LOGOUT'`, `'REUSE_DETECTED'`, `'PASSWORD_CHANGED'`, `'ADMIN_REVOCATION'`. |
| `last_used_at` | `TIMESTAMPTZ(6)` | `NOT NULL` | `NOW()` | Required | Timestamp of session creation or last refresh rotation. Not updated on every read-only access-token API call (prevents write amplification). |
| `created_at` | `TIMESTAMPTZ(6)` | `NOT NULL` | `NOW()` | Required | Immutable creation timestamp of this session row. |
| `ip_address` | `VARCHAR(45)` | `NULL` | `NULL` | Optional (Metadata) | Client IPv4/IPv6 address at login/rotation (audit/forensic metadata only — never used as identity proof). Matches `business_audit_logs.ip_address`. |
| `user_agent` | `VARCHAR(500)` | `NULL` | `NULL` | Optional (Metadata) | Client User-Agent string at login/rotation (audit/device metadata only — never used as identity proof). Matches `business_audit_logs.user_agent`. |

### 2.2 Foreign Keys, Check Constraints & Indexes

#### Foreign Keys
- `user_sessions_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`
  - *Rationale*: Internal users are soft-deleted (`users.deleted_at`) in production, so normal deactivation does not trigger cascade; `ON DELETE CASCADE` matches `user_roles` in `schema.prisma` and ensures clean teardown if a user record is hard-deleted in test environments.

#### Database CHECK Constraints (Defense in Depth)
1. **`chk_user_sessions_token_hash_sha256`**:
   ```sql
   CHECK (refresh_token_hash ~ '^[0-9a-f]{64}$')
   ```
   Prevents empty strings, whitespace, or accidental raw/non-SHA-256 token persistence.
2. **`chk_user_sessions_expiry_bounds`**:
   ```sql
   CHECK (expires_at <= absolute_expires_at AND absolute_expires_at > created_at)
   ```
   Enforces the domain invariant that sliding expiry never exceeds the 30-day absolute cap.
3. **`chk_user_sessions_revocation_pair`**:
   ```sql
   CHECK (
     (revoked_at IS NULL AND revoke_reason IS NULL)
     OR (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL)
   )
   ```
   Prevents half-revoked inconsistent rows.
4. **`chk_user_sessions_revoke_reason`**:
   ```sql
   CHECK (
     revoke_reason IS NULL
     OR revoke_reason IN ('ROTATED', 'USER_LOGOUT', 'REUSE_DETECTED', 'PASSWORD_CHANGED', 'ADMIN_REVOCATION')
   )
   ```
   Enforces exact alignment with frozen `SessionRevokeReason`.

#### Proposed Indexes & Unique Constraints (7 Total: 2 PK/UNIQUE + 5 Secondary Indexes)
*(Design approved under SM-04 — Project Owner; not yet implemented in Prisma schema, migrations, or database.)*

**Primary Key & Unique Constraint (2)**
| # | Index / Constraint Name | Definition | Purpose & Query Pattern |
| :-: | :--- | :--- | :--- |
| 1 | `user_sessions_pkey` | `PRIMARY KEY (id)` | Hot-path lookup on every authenticated HTTP request (`AccessTokenAuthGuard` → `findById(claims.sid)`). |
| 2 | `user_sessions_refresh_token_hash_key` | `UNIQUE (refresh_token_hash)` | Enforces cryptographic hash uniqueness and serves `findByTokenHash` / `findByTokenHashForUpdate` in O(log n) without table scans. |

**Secondary Indexes (5)**
| # | Index Name | Definition | Purpose & Query Pattern |
| :-: | :--- | :--- | :--- |
| 3 | `user_sessions_user_id_revoked_at_idx` | `INDEX (user_id, revoked_at)` | Accelerates `revokeAllUserSessions(userId, ...)` (`WHERE user_id = $1 AND revoked_at IS NULL`) and active-session listing per user. |
| 4 | `user_sessions_token_family_id_revoked_at_idx` | `INDEX (token_family_id, revoked_at)` | Accelerates `revokeTokenFamily(tokenFamilyId, ...)` (`WHERE token_family_id = $1 AND revoked_at IS NULL`) on reuse detection. |
| 5 | `user_sessions_expires_at_idx` | `INDEX (expires_at)` | Accelerates batch expiration cleanup (`deleteExpiredSessions`) for unrevoked expired rows (`expires_at < $1`). |
| 6 | `user_sessions_absolute_expires_at_idx` | `INDEX (absolute_expires_at)` | Accelerates batch cleanup (`deleteExpiredSessions`) for `ROTATED` and absolute-expired rows (`absolute_expires_at < $1`). |
| 7 | `user_sessions_revoked_at_idx` | `INDEX (revoked_at) WHERE revoked_at IS NOT NULL` | Partial index accelerating batch cleanup of terminal non-`ROTATED` revoked rows (`revoked_at < $1`) without indexing active sessions. |

*(Constraint inventory summary: **1 Foreign Key** (`user_sessions_user_id_fkey`), **4 CHECK Constraints**, and **7 Index/Constraint entries** comprising 1 Primary Key + 1 Unique Constraint + 5 Secondary Indexes.)*

### 2.3 Proposed Prisma Model (Reference Only — Not Applied in Stage 3C.1-B)

```prisma
model UserSession {
  id                String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId            String    @map("user_id") @db.Uuid
  tokenFamilyId     String    @map("token_family_id") @db.Uuid
  refreshTokenHash  String    @unique @map("refresh_token_hash") @db.VarChar(64)
  userAgent         String?   @map("user_agent") @db.VarChar(500)
  ipAddress         String?   @map("ip_address") @db.VarChar(45)
  expiresAt         DateTime  @map("expires_at") @db.Timestamptz(6)
  absoluteExpiresAt DateTime  @map("absolute_expires_at") @db.Timestamptz(6)
  revokedAt         DateTime? @map("revoked_at") @db.Timestamptz(6)
  revokeReason      String?   @map("revoke_reason") @db.VarChar(30)
  lastUsedAt        DateTime  @default(now()) @map("last_used_at") @db.Timestamptz(6)
  createdAt         DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)

  user User @relation("UserSessions", fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, revokedAt])
  @@index([tokenFamilyId, revokedAt])
  @@index([expiresAt])
  @@index([absoluteExpiresAt])
  @@map("user_sessions")
}
```
*(The 4 CHECK constraints and partial index `user_sessions_revoked_at_idx` are approved as part of SM-04 design and will be added in the SQL migration alongside Prisma's DDL only when Stage 3C.2 implementation is explicitly authorized.)*

---

## 3. Token & Session Lifecycle

### 3.1 Distinct Token Purposes & Lifetimes

| Property | Access Token | Refresh Token |
| :--- | :--- | :--- |
| **Purpose** | Short-lived API request authentication (`AccessTokenAuthGuard`) | Long-lived session renewal at `/api/v1/auth/refresh` only |
| **Format** | Asymmetric JWT (**RS256**) with `kid` header | 32-byte CSPRNG opaque random token (hex/base64url) |
| **Claims / Payload** | Minimal: `{ sub: userId, sid: sessionId, token_use: 'access', iat, exp, iss, aud }`. **Zero roles/permissions.** | Opaque random bytes; SHA-256 hex digest stored in `user_sessions.refresh_token_hash` |
| **Lifetime** | **15 minutes** (`900` seconds) | **14 days** sliding idle expiry (`SLIDING_DURATION_MS`), capped by **30 days** absolute hard expiry (`ABSOLUTE_DURATION_MS`) |
| **Browser Cookie** | `access_token` (`Path=/api/v1`, `HttpOnly`, `Secure` in prod, `SameSite=Lax`, `Max-Age=900`) | `refresh_token` (`Path=/api/v1/auth/refresh`, `HttpOnly`, `Secure` in prod, `SameSite=Lax`, `Max-Age=1209600`) |

### 3.2 Lifecycle Events & Impact on Subsequent Requests

1. **Login (Initial Session Creation)**:
   - Generates `sessionId` (UUID), `tokenFamilyId` (UUID), and 32-byte opaque refresh token + SHA-256 hash.
   - Calls `UserSession.createInitial(...)` setting `absoluteExpiresAt = now + 30d`, `expiresAt = now + 14d`, `lastUsedAt = now`.
   - Persists via `IUserSessionRepository.create(session, tx)`. Issues RS256 access token (`sub = user.id`, `sid = session.id`) + refresh token.
2. **Authenticated Request (`AccessTokenAuthGuard`)**:
   - Verifies RS256 signature/expiry/claims (`token_use === 'access'`).
   - Loads session via `IUserSessionRepository.findById(claims.sid)` (read-only; no DB write).
   - Verifies `session !== null`, `session.userId === claims.sub`, and calls `session.ensureValid(clock.now())` (checks `revokedAt === null`, `now < absoluteExpiresAt`, `now < expiresAt`).
   - Loads user via `IUserRepository.findById(claims.sub)` and calls `user.ensureCanAuthenticate()`.
   - Builds live `ActorContext` via `IRoleRepository.findRolesByUserId(user.id)` → `RoleAssignmentAggregate.activeRoles` → `IPermissionRepository.findByRoleIds(...)`.
   - **Immediate Revocation Effect**: Because every request checks `user_sessions` by `sid`, revoking a session takes effect **immediately** on the very next HTTP request (does not wait for the 15-minute access token `exp`).
3. **Idle Expiration (14 Days)** & **Absolute Expiration (30 Days)**:
   - `UserSession.ensureValid(now)` throws `SessionExpiredException('SLIDING')` if `now >= expiresAt` and `SessionExpiredException('ABSOLUTE')` if `now >= absoluteExpiresAt`. Both map to `401 Unauthorized`.
4. **Refresh Token Rotation**:
   - Single-use refresh tokens: `UserSession.rotate(newSessionId, newRefreshTokenHash, userAgent, ipAddress, now)` revokes the old row (`revokeReason = 'ROTATED'`, `revokedAt = now`) and returns a new child `UserSession` with the **same** `tokenFamilyId` and **same** `absoluteExpiresAt`, and `expiresAt = min(now + 14d, absoluteExpiresAt)`.
   - The new access token carries `sid = newSession.id`.
5. **Refresh Token Reuse Detection (Per-Reason Policy — F-03)**:
   - Presenting a revoked refresh token is evaluated strictly by `session.revokeReason` (preserving original revocation metadata):
     - **`ROTATED`**: True reuse/replay indicator → executes `revokeTokenFamily(session.tokenFamilyId, 'REUSE_DETECTED', tx)` (revoking active descendants while preserving `'ROTATED'` on the replayed row), appends a `CRITICAL` security event (`TOKEN_REUSE_DETECTED`), **commits** the transaction before throwing `TokenReuseDetectedException` (`401 Unauthorized` + clear cookies).
     - **`REUSE_DETECTED`**: Compromised family replay → idempotent defensive handling (family already revoked; `revokeTokenFamily` is a no-op returning `0`, original revocation metadata preserved, logs at `WARN` rather than repeatedly generating `CRITICAL` alert storms), rejects with `401 Unauthorized` (`TokenReuseDetectedException` + clear cookies).
     - **`USER_LOGOUT` / `PASSWORD_CHANGED` / `ADMIN_REVOCATION`**: Expected invalid-token behavior → **no** family-wide revocation and **no** `CRITICAL` reuse alert; preserves original `revoke_reason`; returns normal `401 Unauthorized` (`SESSION_REVOKED` via `SessionRevokedException` + clear cookies; optional `INFO`/`WARN` audit log).
6. **Logout Current Session (`LogoutCurrentSessionUseCase` — Frozen)**:
   - Loads `findById(actor.sessionId, tx)`, verifies `session.userId === actor.userId`, calls `revokeSession(actor.sessionId, 'USER_LOGOUT', tx)`, logs `AUTH_SESSION_REVOKED_CURRENT`. Only that device's session is revoked; other device sessions remain active.
7. **Logout All Own Sessions (`LogoutAllOwnSessionsUseCase` — Frozen)**:
   - Calls `revokeAllUserSessions(actor.userId, 'USER_LOGOUT', tx)`, logs `AUTH_SESSION_REVOKED_ALL`. All devices are immediately invalidated.
8. **Administrative Session Revocation (`AdminRevokeUserSessionsUseCase` — Frozen)**:
   - Requires `users.manage` or `users.deactivate`, enforces Super Admin hierarchy (non-Super-Admin cannot revoke Super Admin sessions), requires non-empty reason, calls `revokeAllUserSessions(targetUserId, 'ADMIN_REVOCATION', tx)`, and logs both `business_audit_logs` (`USER_SESSIONS_REVOKED_BY_ADMIN`) and `security_event_logs` (`AUTH_SESSION_REVOKED_ALL`, `WARN`).
9. **User Deactivation / Suspension**:
   - When a user is deactivated or suspended (future `DeactivateUserUseCase` / `SuspendUserUseCase`), the transaction updates `users.status` and calls `revokeAllUserSessions(targetUserId, 'ADMIN_REVOCATION', tx)` (reusing canonical `'ADMIN_REVOCATION'` so frozen `SessionRevokeReason` requires zero changes).
   - Defense in depth: `AccessTokenAuthGuard` also calls `user.ensureCanAuthenticate()` on every request, blocking `SUSPENDED`, `DEACTIVATED`, `PENDING_VERIFICATION`, or soft-deleted users immediately even if a race occurred.

---

## 4. Refresh Token Rotation & Concurrency Design

### 4.1 Atomic Rotation & Reuse Detection Workflow

All refresh operations execute inside `PrismaUnitOfWork.execute()` (`maxWait: 5000ms`, `timeout: 10000ms`, `READ COMMITTED`, no automatic whole-transaction retry):

```text
POST /api/v1/auth/refresh (rawRefreshToken from refresh_token cookie)
  │
  ├── 1. Compute tokenHash = tokenService.hashToken(rawRefreshToken) [SHA-256 hex]
  │
  ├── 2. Begin UoW Transaction (tx)
  │      │
  │      ├── 2a. session = await userSessionRepo.findByTokenHashForUpdate(tokenHash, tx)
  │      │       SQL: SELECT ... FROM user_sessions WHERE refresh_token_hash = $1 FOR UPDATE
  │      │       If null -> abort tx, throw InvalidCredentialsException (401)
  │      │
  │      ├── 2b. REVOKED SESSION BRANCH (switch on session.revokeReason — F-03):
  │      │       - Case 'ROTATED' (True Token Reuse):
  │      │           • await userSessionRepo.revokeTokenFamily(session.tokenFamilyId, 'REUSE_DETECTED', tx)
  │      │             (revokes active descendants; preserves 'ROTATED' on this row via WHERE revoked_at IS NULL)
  │      │           • await securityEventRepo.append({ userId: session.userId, eventType: 'TOKEN_REUSE_DETECTED', severity: 'CRITICAL', ... }, tx)
  │      │           • Return sentinel { outcome: 'REUSE_DETECTED' } so UoW COMMITS family revocation & security log!
  │      │           • After UoW commits -> throw TokenReuseDetectedException (401) + clear cookies.
  │      │       - Case 'REUSE_DETECTED' (Compromised Family Replay — Idempotent):
  │      │           • Family is already revoked (defensive idempotent no-op; preserves original 'REUSE_DETECTED' metadata)
  │      │           • Optional WARN security event ('COMPROMISED_FAMILY_REPLAY') — do NOT repeatedly emit CRITICAL alerts
  │      │           • Return sentinel { outcome: 'COMPROMISED_FAMILY_REPLAY' } so log commits -> throw TokenReuseDetectedException (401) + clear cookies.
  │      │       - Case 'USER_LOGOUT' | 'PASSWORD_CHANGED' | 'ADMIN_REVOCATION' (Expected Revoked Session):
  │      │           • NO family-wide revocation, NO CRITICAL reuse alert; original revoke_reason preserved
  │      │           • Throw SessionRevokedException(session.revokeReason) -> 401 SESSION_REVOKED + clear cookies.
  │      │
  │      ├── 2c. EXPIRY & USER VALIDATION:
  │      │       - session.ensureValid(clock.now()) -> throws SessionExpiredException (401)
  │      │       - user = await userRepo.findById(session.userId, tx)
  │      │       - user.ensureCanAuthenticate() -> throws UserSuspended/Deactivated/etc. (401)
  │      │
  │      ├── 2d. ATOMIC ROTATION:
  │      │       - newSessionId = idGenerator.generateUuid()
  │      │       - { rawToken, tokenHash: newHash } = await tokenService.generateRefreshToken()
  │      │       - nextSession = session.rotate(newSessionId, newHash, userAgent, ipAddress, now)
  │      │         (marks old `session` as revokedAt=now, revokeReason='ROTATED')
  │      │       - await userSessionRepo.update(session, tx)
  │      │       - await userSessionRepo.create(nextSession, tx)
  │      │       - accessToken = await tokenService.generateAccessToken({ sub: user.id, sid: nextSession.id, token_use: 'access' })
  │      │
  │      └── 2e. COMMIT transaction (tx)
  │
  └── 3. Return new access_token + refresh_token HttpOnly cookies
```

> [!IMPORTANT]
> **Critical Transaction Rollback Invariant on Reuse Detection**:
> Throwing `TokenReuseDetectedException` *inside* `unitOfWork.execute()` would roll back `revokeTokenFamily(...)` and `securityEventLogger.append(...)`! Therefore, the reuse-detection branch **must** return a sentinel result from `unitOfWork.execute()` so the family revocation and `CRITICAL` security event **commit atomically**, and then throw `TokenReuseDetectedException` immediately after `unitOfWork.execute()` resolves.

### 4.2 Concurrent Refresh Coordination

Suppose Request A and Request B arrive simultaneously with the same valid refresh token `T1` (row `S1`):
1. Request A executes `findByTokenHashForUpdate(hash(T1), txA)` and acquires the PostgreSQL `FOR UPDATE` row lock on `S1`.
2. Request B executes `findByTokenHashForUpdate(hash(T1), txB)` and **blocks** at PostgreSQL until `txA` commits or rolls back.
3. Request A marks `S1` as `revoked_at = now, revoke_reason = 'ROTATED'`, inserts child row `S2` (same `token_family_id`), and commits `txA`.
4. Request B unblocks. Under PostgreSQL `READ COMMITTED`, `FOR UPDATE` re-evaluates the committed tuple of `S1` and returns the updated row with `revoked_at IS NOT NULL` (`revoke_reason = 'ROTATED'`).
5. Request B enters the **reuse detection branch**, revokes the entire `token_family_id` (invalidating `S2` immediately), commits the revocation + `CRITICAL` security event, and rejects with `401` (`TokenReuseDetectedException`).
6. **Failure / Rollback Behavior**: If `txA` fails before commit (e.g., DB error during `create(nextSession)`), PostgreSQL rolls back `update(session)` and releases the `FOR UPDATE` lock; `S1` remains unrevoked and consistent. If `txB` hits lock timeout (`55P03`) or deadlock (`40P01`), `mapPrismaDatabaseError` maps it cleanly to `InfrastructureLockNotAvailableException` (`409`) or `InfrastructureTransientDatabaseException` (`503`) with no automatic whole-transaction retry.

*(Design note — Confirmed under `SM-02` Option A: Strict zero-grace reuse detection matches `docs/SECURITY.md`. The Next.js frontend coordinates cross-tab refreshes via Web Locks API + `BroadcastChannel` + `lastRefreshAt`, with fail-closed re-authentication when Web Locks API is unavailable; see Section 10.2.)*

---

## 5. Session Ownership, Security & Cookie Alignment

### 5.1 Security Controls

- **Self-Revocation Ownership**: `LogoutCurrentSessionUseCase` derives `sessionId` and `userId` exclusively from trusted `ActorContext` (never from request body/params) and asserts `session.userId === actor.userId`. `LogoutAllOwnSessionsUseCase` revokes strictly `actor.userId`.
- **Administrative Revocation Control**: `AdminRevokeUserSessionsUseCase` requires `users.manage` or `users.deactivate`, blocks non-Super-Admin from revoking Super Admin sessions, requires a non-empty reason, and writes both business audit and security event logs.
- **Cryptographic Hashing & Secure Comparison**:
  - Refresh tokens are 32-byte CSPRNG values (256 bits of entropy), hashed with SHA-256 (`tokenService.hashToken(rawToken)` → 64-char lowercase hex) before any DB query.
  - Because lookups use exact indexed SHA-256 digests of high-entropy 256-bit tokens (and never compare plaintext secrets in memory), timing side channels on token values are eliminated; if any in-memory digest comparison is ever performed in application/infrastructure code, `crypto.timingSafeEqual` must be used.
- **Session ID (`sid`) Is Not a Credential**: `user_sessions.id` alone can never authenticate a request. It is only trusted after cryptographic RS256 signature verification of the JWT containing both `sub` and `sid`, followed by verifying `session.userId === claims.sub`.
- **IP & User-Agent Are Metadata Only**: `ip_address` and `user_agent` are recorded for audit/forensics and device visibility, never used to authenticate or reject a valid session on mobile/roaming IP changes.

### 5.2 Cookie & Transport Security (Aligned with `docs/SECURITY.md` & Approved `PO-02`)

| Control | Access Token Cookie (`access_token`) | Refresh Token Cookie (`refresh_token`) | `Authorization: Bearer` Fallback (`PO-02`) |
| :--- | :--- | :--- | :--- |
| **`HttpOnly`** | `true` (blocks JS/XSS theft) | `true` (blocks JS/XSS theft) | N/A (header-based API/E2E clients) |
| **`Secure`** | `true` in production (`NODE_ENV === 'production'`); configurable for local HTTP dev | `true` in production | HTTPS in production |
| **`SameSite`** | `Lax` | `Lax` | N/A |
| **`Path`** | `/api/v1` (all internal API routes) | `/api/v1/auth/refresh` (strictly isolated from business endpoints) | N/A |
| **`Domain`** | Omitted (host-only cookie — tightest scoping; avoids subdomain leakage) | Omitted (host-only cookie) | N/A |
| **Cookie Clearing** | Must match exact `Path=/api/v1` with `Max-Age=0` (RFC 6265) | Must match exact `Path=/api/v1/auth/refresh` with `Max-Age=0` | N/A |
| **CSRF Protection (`PO-02`)** | **Enforced** by `CsrfOriginGuard` (`Origin` allowlist + `X-Requested-With: XMLHttpRequest`) on all cookie-authenticated mutations (`POST`, `PUT`, `PATCH`, `DELETE`) | **Enforced** on `POST /api/v1/auth/refresh` | **Exempt** (not vulnerable to browser cookie CSRF when no `access_token` cookie is used) |

---

## 6. Exact `IUserSessionRepository` Mapping Table

Verified directly against [`apps/api/src/application/ports/repositories/identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts) (all 9 frozen methods; zero new methods added). Every method resolves its Prisma client via `resolvePrismaClient(this.prisma, tx)` and wraps errors via `mapPrismaDatabaseError(error)`.

| # | Frozen Method Signature | Database Operation | `tx` Requirement | Locking Requirement | Expected Behavior | Error Conditions |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `create(session: UserSession, tx?: ITransactionContext): Promise<void>` | `client.userSession.create({ data: ... })` | Optional (`tx?`); uses `tx.client` when provided | None (row insert) | Inserts new `user_sessions` row from `UserSession` props. | `P2002` on `refresh_token_hash` → `DuplicateResourceException('DUPLICATE_REFRESH_TOKEN_HASH')`; `P2003` FK violation (`user_id`); `23514` CHECK violation; `InvalidTransactionContextException` if foreign `tx`. |
| 2 | `findById(sessionId: string, tx?: ITransactionContext): Promise<UserSession \| null>` | `client.userSession.findUnique({ where: { id: sessionId } })` | Optional (`tx?`) | None (read-only) | Returns mapped `UserSession` domain entity or `null` if not found. Used on every authenticated request (`AccessTokenAuthGuard`) and `LogoutCurrentSessionUseCase`. | `InvalidTransactionContextException` on foreign `tx`; transient DB errors mapped via `mapPrismaDatabaseError`. |
| 3 | `findByTokenHash(refreshTokenHash: string, tx?: ITransactionContext): Promise<UserSession \| null>` | `client.userSession.findUnique({ where: { refreshTokenHash } })` | Optional (`tx?`) | None (read-only) | Returns mapped `UserSession` by normalized lowercase SHA-256 hash or `null`. | `InvalidTransactionContextException` on foreign `tx`; transient DB errors mapped. |
| 4 | `findByTokenHashForUpdate(refreshTokenHash: string, tx: ITransactionContext): Promise<UserSession \| null>` | Parameterized `$queryRaw`: `SELECT id, user_id AS "userId", ... FROM user_sessions WHERE refresh_token_hash = ${hash} FOR UPDATE` | **Required (`tx`)** | **Exclusive Row Lock (`FOR UPDATE`)** | Acquires exclusive row lock on matching session row inside active transaction to serialize concurrent refresh attempts and prevent race conditions. Returns mapped `UserSession` or `null`. | `InvalidTransactionContextException` if `tx` is invalid/foreign; `55P03` → `InfrastructureLockNotAvailableException`; `40P01` → `InfrastructureTransientDatabaseException`. |
| 5 | `update(session: UserSession, tx?: ITransactionContext): Promise<void>` | `client.userSession.update({ where: { id: session.id }, data: { refreshTokenHash, userAgent, ipAddress, expiresAt, revokedAt, revokeReason, lastUsedAt } })` | Optional (`tx?`); callers pass `tx` during rotation | Caller holds `FOR UPDATE` during rotation | Persists mutable fields of `UserSession` (primarily `revokedAt`, `revokeReason`, `expiresAt`, `lastUsedAt` during rotation). Immutable fields (`id`, `userId`, `tokenFamilyId`, `absoluteExpiresAt`, `createdAt`) are not mutated. | `P2025` (row not found) → `EntityNotFoundException('UserSession', session.id)`; `P2002` hash collision; `23514` CHECK violation; `InvalidTransactionContextException`. |
| 6 | `revokeSession(sessionId: string, reason: string, tx?: ITransactionContext): Promise<void>` | `client.userSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: clock.now(), revokeReason: reason } })` | Optional (`tx?`) | Row-level update lock (implicit) | Idempotently revokes a single unrevoked session. Does not overwrite `revoked_at`/`revoke_reason` if already revoked (preserves original audit reason such as `'REUSE_DETECTED'`). | `23514` if invalid `reason` violates CHECK constraint; `InvalidTransactionContextException`; transient DB errors mapped. |
| 7 | `revokeTokenFamily(tokenFamilyId: string, reason: string, tx?: ITransactionContext): Promise<number>` | `client.userSession.updateMany({ where: { tokenFamilyId, revokedAt: null }, data: { revokedAt: clock.now(), revokeReason: reason } })` | Optional (`tx?`); callers pass `tx` | Row-level update lock on matching unrevoked family rows | Atomically revokes all active (`revoked_at IS NULL`) sessions in the token family and returns `result.count`. Already-revoked rows (e.g., `'ROTATED'`) keep their original reason. | `23514` invalid `reason`; `InvalidTransactionContextException`; `40P01`/`55P03` mapped. |
| 8 | `revokeAllUserSessions(userId: string, reason: string, tx?: ITransactionContext): Promise<number>` | `client.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: clock.now(), revokeReason: reason } })` | Optional (`tx?`); callers pass `tx` | Row-level update lock on user's unrevoked rows | Atomically revokes all active (`revoked_at IS NULL`) sessions for `userId` and returns `result.count`. | `23514` invalid `reason`; `InvalidTransactionContextException`; `40P01`/`55P03` mapped. |
| 9 | `deleteExpiredSessions(olderThan: Date): Promise<number>` | Bounded batch CTE `$queryRaw` / `$executeRaw` using `FOR UPDATE SKIP LOCKED` (see Section 7) | None (standalone cleanup) | `FOR UPDATE SKIP LOCKED` on batch rows | Safely deletes eligible expired and aged-revoked sessions older than `olderThan` in bounded batches without blocking active refresh transactions. Returns total deleted count. | Transient DB errors mapped via `mapPrismaDatabaseError`. |

---

## 7. Cleanup & Expiration Strategy (Reconciled with Confirmed SM-01 Option A & SM-03 Option A)

### 7.1 Eligibility & Retention Semantics (**SM-01 Option A — Confirmed: 0 Additional Retention Days**)

Under confirmed **SM-01 Option A**, there are **0 additional retention days** after `absolute_expires_at` (no 30-day or 90-day post-expiry retention buffer):
- **Role of `olderThan`**: The cleanup caller passes `olderThan = now` (from `IClockPort.now()`) directly to `deleteExpiredSessions(olderThan)`. `olderThan` represents the current cleanup cutoff timestamp and **must not** subtract an extra retention period.
- **Qualifying Rows (Strict `<` Boundary Semantics — Preserving F-04 Categories)**:
  1. **Expired, unrevoked sessions**: `revoked_at IS NULL AND (expires_at < $1 OR absolute_expires_at < $1)` — eligible immediately after their expiry boundary.
  2. **`ROTATED` sessions**: `revoked_at IS NOT NULL AND revoke_reason = 'ROTATED' AND absolute_expires_at < $1` — retained **until** their `absolute_expires_at` boundary so token-family reuse detection remains intact while any descendant session could still be active, and eligible immediately once `absolute_expires_at < now` (0 additional days after absolute expiry).
  3. **Terminal non-`ROTATED` revoked sessions** (`'USER_LOGOUT'`, `'PASSWORD_CHANGED'`, `'ADMIN_REVOCATION'`, `'REUSE_DETECTED'`): `revoked_at IS NOT NULL AND revoke_reason <> 'ROTATED' AND revoked_at < $1` — eligible immediately after their revocation boundary, subject to strict `<` comparison.

### 7.2 Non-Blocking Batch Deletion Strategy (**SM-03 Option A — Confirmed**)

To avoid long-running table locks, WAL spikes, or interfering with active `findByTokenHashForUpdate` refreshes:
- Execute cleanup **asynchronously** via a scheduled background job (future `apps/worker` or cron — **not implemented in this stage**), never inline during login, refresh, or API requests.
- Process bounded batches of at most **1,000 rows** using PostgreSQL `FOR UPDATE SKIP LOCKED`, looping until `0` qualifying rows remain (never an unbounded single `DELETE`):
  ```sql
  WITH doomed AS (
    SELECT id
    FROM user_sessions
    WHERE
      (revoked_at IS NULL AND (expires_at < $1 OR absolute_expires_at < $1))
      OR (revoked_at IS NOT NULL AND revoke_reason = 'ROTATED' AND absolute_expires_at < $1)
      OR (revoked_at IS NOT NULL AND revoke_reason <> 'ROTATED' AND revoked_at < $1)
    ORDER BY id ASC
    LIMIT 1000
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM user_sessions
  WHERE id IN (SELECT id FROM doomed);
  ```
- **Index Usage**: Uses `user_sessions_expires_at_idx`, `user_sessions_absolute_expires_at_idx`, and partial index `user_sessions_revoked_at_idx`.
- **Zero Interference**: `SKIP LOCKED` skips any row currently locked by an active `findByTokenHashForUpdate` refresh transaction or family revocation, guaranteeing zero lock-wait contention or deadlocks between cleanup and authentication traffic.

---

## 8. PostgreSQL Integration Test Design (Pre-Implementation Blueprint)

To be implemented in a dedicated PostgreSQL integration suite (using `verifyTargetDatabase()`, independent `PrismaService` connections `ctxA`/`ctxB`, `Deferred` barriers, `pg_locks` assertions, and `FixtureTracker` — zero destructive DB commands):

| ID | Test Scenario | Setup & Execution | Expected Outcome & Verified Constraints |
| :-: | :--- | :--- | :--- |
| **ST-01** | Session Creation | Create `UserSession.createInitial(...)` and persist via `create(session)`. Read via independent `ctxB.findById(session.id)`. | Row persisted with exact timestamps, `revokedAt === null`, `revokeReason === null`, `expiresAt <= absoluteExpiresAt`. |
| **ST-02** | Token Hash Uniqueness & SHA-256 CHECK | (a) Insert two sessions with identical `refreshTokenHash`. (b) Insert malformed non-64-hex hash. | (a) `P2002` (`user_sessions_refresh_token_hash_key`) mapped to `DuplicateResourceException`. (b) SQLSTATE `23514` (`chk_user_sessions_token_hash_sha256`). |
| **ST-03** | Expiry Bounds & Revocation Pair CHECKs | Attempt raw/invalid inserts violating `expires_at > absolute_expires_at`, `revoked_at IS NOT NULL` with `revoke_reason IS NULL`, or unknown `revoke_reason`. | Rejected by PostgreSQL SQLSTATE `23514` (`chk_user_sessions_expiry_bounds`, `chk_user_sessions_revocation_pair`, `chk_user_sessions_revoke_reason`). |
| **ST-04** | Finding by Token Hash | Persist session with SHA-256 hash; query via `findByTokenHash(hash)` and unknown hash. | Returns exact mapped `UserSession` for matching hash; returns `null` for unknown hash. |
| **ST-05** | Atomic Refresh Token Rotation | Inside `uow.execute()`, lock via `findByTokenHashForUpdate`, call `session.rotate(...)`, `update(old)`, `create(next)`, commit. | Old row has `revokedAt !== null`, `revokeReason === 'ROTATED'`; new row has same `tokenFamilyId` & `absoluteExpiresAt`, new `id` & `refreshTokenHash`, `revokedAt === null`. |
| **ST-06** | Concurrent Refresh Attempts (`FOR UPDATE` Serialization) | `ctxA` locks `S1` via `findByTokenHashForUpdate` and pauses at `Deferred` barrier; `ctxB` calls `findByTokenHashForUpdate(hash(T1))` (assert `pg_locks` waiting / `lock_timeout` `55P03` in sub-test); release `ctxA` to rotate `S1 -> S2` and commit; `ctxB` unblocks. | `ctxB` reads the committed `S1` with `revokedAt !== null` (`ROTATED`), triggers reuse detection, revokes `S2` via `revokeTokenFamily(..., 'REUSE_DETECTED')`, and fails with `TokenReuseDetectedException`. |
| **ST-07** | Refresh Token Reuse Detection | Rotate `S1 -> S2 -> S3` in family `F1`. Replay `S1`'s old token hash. | `revokeTokenFamily(F1, 'REUSE_DETECTED')` returns `1` (revoking active `S3`), preserves `'ROTATED'` on `S1`/`S2`, commits `CRITICAL` security event, throws `TokenReuseDetectedException`. |
| **ST-08** | Current Session Revocation & Ownership | User A has sessions `S1`, `S2`; User B has `S3`. Run `LogoutCurrentSessionUseCase` for User A (`sid = S1`); also attempt with mismatched `actor.userId = User B, sid = S1`. | `S1` revoked (`USER_LOGOUT`), `S2` & `S3` remain active. Cross-user attempt throws `EntityNotFoundException` and leaves `S1` untouched. |
| **ST-09** | Token Family Revocation | User has Family `F1` (2 active rows) and Family `F2` (1 active row). Call `revokeTokenFamily(F1, 'REUSE_DETECTED')`. | Returns `2`; `F1` rows revoked; `F2` remains active. Repeat call returns `0` (idempotent). |
| **ST-10** | Revocation of All User Sessions (Self & Admin) | User A has 3 active sessions + 1 already rotated; User B has 1 active session. Call `revokeAllUserSessions(UserA, 'USER_LOGOUT')` / `AdminRevokeUserSessionsUseCase`. | Returns `3` (does not overwrite already-rotated row); User B's session untouched; audit + security logs persisted atomically. |
| **ST-11** | Expired Session Cleanup (`deleteExpiredSessions`) | Seed 1 active session, 1 unrevoked expired session (`expires_at < now`), 1 rotated session with active family (`revoked_at < now` but `absolute_expires_at > now`), 1 terminal revoked session (`revoke_reason = 'USER_LOGOUT'`, `revoked_at < now`). Call `deleteExpiredSessions(now)`. | Deletes exactly `2` rows (unrevoked expired + terminal revoked); preserves active session AND rotated session whose `absolute_expires_at >= now` (see also `CT-01` – `CT-06` in Section 10.4). |
| **ST-12** | User Deactivation Effect | User has active session `S1`. Update user status to `DEACTIVATED` + call `revokeAllUserSessions(userId, 'ADMIN_REVOCATION', tx)`. | `S1` is revoked (`ADMIN_REVOCATION`) AND `user.ensureCanAuthenticate()` throws `UserDeactivatedException`. |
| **ST-13** | Transaction Rollback | Inside `uow.execute()`, call `create(session)` or `update(old)` + `create(next)` then throw an error before commit. | Independent `ctxB` observes zero persisted changes; old session remains unrevoked. |

---

## 9. Decision Register (SM-01 through SM-05 — All APPROVED)

| ID | Topic | Approved Decision | Status |
| :-: | :--- | :--- | :---: |
| **SM-01** | **Session Retention** | **Option A** — **0 additional retention days** after `absolute_expires_at` (`olderThan = now`). `ROTATED` rows remain until `absolute_expires_at < now`; expired unrevoked and terminal non-`ROTATED` revoked rows become eligible immediately after their strict `<` boundary. | **APPROVED — Project Owner** |
| **SM-02** | **Refresh Token Policy** | **Option A** — Strict zero-grace reuse detection on backend + Web Locks API cross-tab coordination on frontend (with safe re-authentication fallback when Web Locks API is unavailable; see Section 10.2). | **APPROVED — Project Owner** |
| **SM-03** | **Session Cleanup** | **Option A** — Bounded batch loop of at most **1,000 rows** per iteration using `FOR UPDATE SKIP LOCKED` until `0` qualifying records remain. | **APPROVED — Project Owner** |
| **SM-04** | **Schema & Migration (`user_sessions`)** | Approved `UserSession` Prisma model + SQL migration design with **1 FK**, **4 CHECK constraints**, and **7 index/constraint entries** (1 PK + 1 UNIQUE + 5 secondary indexes). Approval basis: explicit confirmation from Project Owner in the current project discussion. *(Design approval only — implementation has not been authorized or started.)* | **APPROVED — Project Owner** |
| **SM-05** | **Sliding Expiration (F-01) & Per-Reason Reuse Matrix (F-03)** | F-01 clarified sliding expiration semantics (14d from last rotation, ≤15m drift) and F-03 per-reason reuse detection matrix (only `'ROTATED'` triggers active family `REUSE_DETECTED`). | **APPROVED — Project Owner** |

---

## 10. Project Owner Review Findings (Rev. 2 — Post-Review Analysis)

This section preserves Sections 1–9 as the original Stage 3C.1-B baseline and documents the investigation, source verification, and design clarifications/corrections for Project Owner Findings **F-01** through **F-04**. All frozen Domain, Core Port, and Application contracts remain untouched.

---

### 10.1 Finding F-01 — Sliding Expiration Semantics (`CLARIFIED`)

#### Verified Source Behavior
Direct inspection of [`UserSession`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/domain/entities/user-session.entity.ts) and [`identity-access.domain.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/domain/identity-access.domain.test.ts) confirms:
- `createInitial({ ..., now })`: sets `absoluteExpiresAt = now + 30d`, `expiresAt = min(now + 14d, absoluteExpiresAt)`, `lastUsedAt = now`, `createdAt = now`.
- `rotate(..., now)`: calls `ensureValid(now)`, revokes the old instance (`'ROTATED'`, `now`), and creates a new `UserSession` with `expiresAt = min(now + 14d, this._absoluteExpiresAt)`, `lastUsedAt = now`, `createdAt = now`, preserving `absoluteExpiresAt`.
- `ensureValid(now)`: throws `SessionRevokedException` if `revokedAt !== null`, `SessionExpiredException('ABSOLUTE')` if `now >= absoluteExpiresAt`, and `SessionExpiredException('SLIDING')` if `now >= expiresAt`.
- Neither `UserSession` nor `IUserSessionRepository` has a `touch()` or per-request `lastUsedAt` update method.

#### Semantic Analysis & Consequences of Not Updating `last_used_at` on Ordinary API Requests
- **Exact Domain Semantics**: `expires_at` is measured from the **last login or refresh-token rotation** (`last_used_at`), not from every individual API call.
- **Why This Matches Intended Business Semantics (Bounded ≤15-Minute Drift)**:
  - Because RS256 Access Tokens expire every **15 minutes**, any active user working for >15 minutes automatically triggers `POST /api/v1/auth/refresh`, which rotates the session and extends `expires_at` by +14 days (capped at `absolute_expires_at`).
  - Therefore, the maximum possible discrepancy between a user's last ordinary API request and `last_used_at` is **at most 15 minutes** out of a 14-day (20,160-minute) sliding window (**0.074%** maximum drift).
  - Updating `last_used_at` on every `GET` request would convert every read-only endpoint into a PostgreSQL `UPDATE` (causing row-lock contention, WAL growth, and write amplification) for negligible behavioral difference.

#### Concrete Timeline Example
1. `Day 0, 09:00` — User logs in → Session `S1` created (`last_used_at = Day 0 09:00`, `expires_at = Day 14 09:00`, `absolute_expires_at = Day 30 09:00`). Access token `AT1` valid until `Day 0 09:15`.
2. `Day 0, 09:10` — User calls `GET /api/v1/roles` with `AT1`. Succeeds via read-only `findById(S1.id)`; `S1.last_used_at` remains `Day 0 09:00`.
3. `Day 0, 09:16` — User calls `GET /api/v1/roles`; `AT1` is expired (`401`) → client calls `POST /api/v1/auth/refresh` → `S1` rotates to `S2` (`last_used_at = Day 0 09:16`, `expires_at = Day 14 09:16`, `absolute_expires_at = Day 30 09:00`).
4. `Day 0, 09:20` — User makes their final API call and closes the browser. `S2.last_used_at` stays `Day 0 09:16` (4 minutes earlier than last API call).
5. `Day 14, 09:16` — `S2` reaches sliding expiration (13d 23h 56m after the last API call — within the ≤15-minute bound).
6. `Day 14, 09:17` — User returns and attempts to refresh → `SessionExpiredException('SLIDING')` → `401 Unauthorized` (must re-authenticate).
7. *(Active user contrast)* — A user active every few days rotates regularly; `expires_at` slides forward until capped by `absolute_expires_at` at `Day 30, 09:00`, when `SessionExpiredException('ABSOLUTE')` forces re-authentication.

#### Resolution & Approval Impact
- **Status**: **CLARIFIED** — No mismatch with business intent; terminology clarified as **14-day sliding refresh-activity expiration (within ≤15 minutes of true user inactivity)**.
- **Frozen Contract Impact**: None. No Domain or Core Port change required. Approved under **SM-05** (see Section 10.5).

---

### 10.2 Finding F-02 — Strict Zero-Grace Multi-Tab Refresh (`CLARIFIED`)

#### Behavior When Two Browser Tabs Refresh Simultaneously
All tabs and windows in the same browser profile and origin share a single cookie jar (`refresh_token` HttpOnly cookie on `Path=/api/v1/auth/refresh`). If Tab A and Tab B both receive `401` (expired `access_token`) and independently call `POST /api/v1/auth/refresh`:
1. Both requests transmit the same refresh token `T1` (`S1`).
2. PostgreSQL `findByTokenHashForUpdate(hash(T1), tx)` serializes them: Tab A rotates `S1 → S2` and receives `Set-Cookie: access_token=AT2; refresh_token=T2`.
3. Tab B unblocks under `READ COMMITTED`, reads `S1` with `revoke_reason = 'ROTATED'`, triggers **false-positive `REUSE_DETECTED`**, revokes `S2`, and logs out both tabs.

#### Why an In-Memory JS Mutex Is Insufficient
An in-memory Promise mutex (`let activeRefreshPromise = null`) exists only inside a single tab's JavaScript heap. Separate tabs and separate windows run isolated JS runtimes and cannot see each other's in-memory promises.

#### Cross-Tab & Multi-Window Coordination Design (Zero HttpOnly Token Exposure)
JavaScript **never** accesses, reads, or transmits `access_token` or `refresh_token` cookies. Coordination relies on three browser-native primitives available across all tabs and separate windows of the same origin:
1. **Per-Tab Single-Flight Mutex**: Deduplicates concurrent `401` retries within one tab.
2. **Cross-Tab Web Lock (`navigator.locks.request('rms-auth-refresh', ...)`)**: Provides origin-wide mutual exclusion across all tabs and separate browser windows. Crucially, if the lock-holding tab crashes, closes, or is killed by the OS, the browser **automatically releases** the lock.
3. **`BroadcastChannel('rms-auth-sync')` + Non-Sensitive Timestamp (`localStorage` key `rms_auth_last_refresh_at`)**:
   - The leader tab (Tab A) executes `POST /api/v1/auth/refresh` with `credentials: 'include'`.
   - The browser automatically updates the shared HttpOnly cookie jar from the `Set-Cookie` response headers.
   - Tab A writes `localStorage.setItem('rms_auth_last_refresh_at', String(Date.now()))` and broadcasts `{ type: 'REFRESH_SUCCESS', refreshedAt }` (no token values!).
   - When Tab B acquires the Web Lock (or wakes from the broadcast), it compares `lastRefreshAt >= tabB.requestStartedAt`. Because Tab A already refreshed the shared cookie jar, Tab B **skips `POST /api/v1/auth/refresh`** and simply retries its original API request — the browser automatically attaches the new `access_token` cookie.

#### Message Flow Diagram
```text
Tab A (401 at t0)                          Tab B (401 at t0)
  │                                          │
  ├─ Acquire Web Lock 'rms-auth-refresh'     ├─ Wait on Web Lock 'rms-auth-refresh'
  ├─ Check lastRefreshAt < t0 (true)         │
  ├─ POST /api/v1/auth/refresh (10s timeout) │
  │    └─ Browser updates HttpOnly cookies   │
  ├─ Store lastRefreshAt = t1                │
  ├─ Broadcast { type: 'REFRESH_SUCCESS', t1 }
  ├─ Release Web Lock ──────────────────────►├─ Acquire Web Lock
  ├─ Retry original API call (new cookie)    ├─ Check lastRefreshAt (t1) >= t0 (true!)
                                             ├─ Skip /auth/refresh! Release Web Lock
                                             └─ Retry original API call (new cookie)
```

#### Failure & Edge-Case Handling
| Edge Case | Coordination Behavior |
| :--- | :--- |
| **Simultaneous refresh in same tab** | In-memory single-flight promise coalesces all concurrent `401`s into one refresh attempt before even touching Web Locks. |
| **Simultaneous refresh across tabs / separate windows (same origin)** | `navigator.locks` serializes across all tabs and windows sharing the origin's cookie jar; follower tabs observe `lastRefreshAt >= requestStartedAt` and retry their API call without calling `/auth/refresh`. |
| **Tab becomes inactive / frozen / closed mid-refresh** | Browser auto-releases Web Lock on tab close/crash; leader tab enforces an `AbortController` timeout (e.g., `10s`, aligned with `PRISMA_TX_TIMEOUT_MS`) so a stalled network call cannot starve other tabs. |
| **Network timeout AFTER server commits rotation** | If the HTTP response containing `Set-Cookie: refresh_token=T2` is dropped in transit, the browser still holds `T1`. A subsequent refresh sends `T1` → server detects `ROTATED` replay → revokes family (`REUSE_DETECTED`) → broadcasts `{ type: 'AUTH_LOGOUT_REQUIRED' }` → all tabs cleanly redirect to login. This is an **accepted, fail-safe trade-off** of strict zero-grace rotation. |
| **Out-of-sync tab retrying with an old refresh token** | Server revokes family (`REUSE_DETECTED`, `401`); receiving tab broadcasts `{ type: 'AUTH_LOGOUT_REQUIRED' }` so all tabs clear UI state and navigate to login. |
| **Separate browser profiles / Incognito windows** | Isolated cookie jars with distinct `token_family_id`s; zero cross-profile collision. |

#### Web Locks API Unsupported-Browser Fallback (Security-First Rule)
- **Primary Mechanism**: Web Locks API (`navigator.locks`) remains the mandatory primary mechanism for atomic cross-tab refresh coordination.
- **No Unsafe Fallback**: If `navigator.locks` is unavailable (e.g., unsupported/legacy browser or restricted runtime context), the frontend **must NOT** fall back to an in-memory per-tab mutex or any non-atomic mechanism (`localStorage` polling, timers, or uncoordinated retries) to perform automatic token refresh across tabs.
- **No Server Weakening**: Do **NOT** introduce a server-side grace period for rotated refresh tokens, and do **NOT** weaken server-side refresh-token reuse detection.
- **Safe Fallback Behavior (Fail-Closed Re-Authentication)**:
  1. On startup or before refresh, check `typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'`.
  2. When unavailable, **disable automatic background refresh**.
  3. When the 15-minute access token expires and an API request returns `401 Unauthorized`, the client stops automatic refresh, clears in-memory UI auth state, preserves the current route path (optional UX return URL), displays a clear session-expired notice, and redirects the user to authenticate again.
  4. Never read, store, or expose `access_token` or `refresh_token` HttpOnly cookies via JavaScript in either primary or fallback flows.
- **Role of `BroadcastChannel` and `localStorage` Without Web Locks**:
  - `BroadcastChannel('rms-auth-sync')` and `localStorage` remain useful **only for non-atomic notifications and UI coordination hints** (for example, broadcasting `{ type: 'AUTH_LOGOUT_REQUIRED' }` so open sibling tabs clear UI state and navigate to login together, or `{ type: 'AUTH_RELOGIN_COMPLETED' }` after manual re-authentication).
  - They **must NOT** be used or described as a substitute for an atomic cross-tab lock.

#### Frontend Coordination Test Scenarios (Blueprint Only — No Implementation)
- **FE-01**: Two tabs simultaneously receive `401` (Web Locks available) → verify exactly **1** `POST /api/v1/auth/refresh` network request is sent and both tabs' API retries succeed (`200`).
- **FE-02**: Two separate browser windows (same profile/origin, Web Locks available) simultaneously receive `401` → verify single refresh call and both succeed.
- **FE-03**: Leader tab closed/aborted mid-refresh → verify Web Lock releases and follower tab proceeds cleanly.
- **FE-04**: Leader receives `401` (`TOKEN_REUSE_DETECTED` / `SESSION_REVOKED`) → verify `AUTH_LOGOUT_REQUIRED` broadcast redirects all open tabs to login.
- **FE-05**: `navigator.locks` unavailable → verify **0** automatic `POST /api/v1/auth/refresh` calls are issued on `401`, client enters authentication-required state, redirects cleanly to login, and never accesses HttpOnly cookies via JS.

#### Resolution & Approval Impact
- **Status**: **CLARIFIED & CONFIRMED (`SM-02` Option A)** — Strict zero-grace rotation remains the approved backend security policy, paired with Web Locks API cross-tab coordination on supported browsers and fail-closed re-authentication (no automatic refresh) when Web Locks API is unavailable.

---

### 10.3 Finding F-03 — Refresh Token Reuse Detection by Revocation Reason (`CORRECTED`)

#### Design Correction Rationale *(Historical Defect — Superseded & Corrected in Sections 3.2 and 4.1)*
The original Stage 3C.1-B draft of Sections 3.2 and 4.1 stated that presenting *any* revoked refresh token (`session.isRevoked() === true`) triggers family-wide `REUSE_DETECTED` and a `CRITICAL` security alert. That broad rule has been **superseded and corrected** in Sections 3.2 and 4.1 to prevent false-positive security incidents during normal logout, password change, and admin revocation flows.

#### Per-Reason Decision Matrix (Preserving Frozen `SessionRevokeReason`)

| Existing `SessionRevokeReason` | Family Revocation (`revokeTokenFamily`) | Security Event | HTTP Result | Preserve Original Reason? | Rationale |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **`ROTATED`** | **YES** — `revokeTokenFamily(tokenFamilyId, 'REUSE_DETECTED', tx)` (committed before throwing) | **YES — `CRITICAL`** (`TOKEN_REUSE_DETECTED`) | `401 Unauthorized` (`TOKEN_REUSE_DETECTED`) + clear cookies | **YES** (`'ROTATED'` preserved on replayed row; active descendant gets `'REUSE_DETECTED'`) | **True token-theft indicator**: token was already rotated to an active descendant; replaying the parent indicates theft or replay attack. |
| **`REUSE_DETECTED`** | **Idempotent / Defensive** — family is already revoked (no-op `revokeTokenFamily` returns `0`) | **YES — `WARN`** (`COMPROMISED_FAMILY_REPLAY` or `TOKEN_REUSE_DETECTED`) | `401 Unauthorized` (`TOKEN_REUSE_DETECTED`) + clear cookies | **YES** (`'REUSE_DETECTED'` preserved) | **Continued replay on compromised family**: family is already killed; logging at `WARN` preserves forensic trail without amplifying `CRITICAL` alert storms. |
| **`USER_LOGOUT`** | **NO** | Optional `INFO` (`AUTH_REFRESH_REJECTED_REVOKED`) — **NOT** `TOKEN_REUSE_DETECTED` | `401 Unauthorized` (`SESSION_REVOKED`) + clear cookies | **YES** (`'USER_LOGOUT'` preserved) | **Expected invalid-token behavior**: e.g., another open tab attempting to refresh after the user logged out; not evidence of token theft. |
| **`PASSWORD_CHANGED`** | **NO** | Optional `INFO` (`AUTH_REFRESH_REJECTED_REVOKED`) — **NOT** `TOKEN_REUSE_DETECTED` | `401 Unauthorized` (`SESSION_REVOKED`) + clear cookies | **YES** (`'PASSWORD_CHANGED'` preserved) | **Expected invalid-token behavior**: another device still holding a pre-password-change cookie after password change/reset. |
| **`ADMIN_REVOCATION`** | **NO** | Optional `INFO`/`WARN` (`AUTH_REFRESH_REJECTED_REVOKED`) — **NOT** `TOKEN_REUSE_DETECTED` | `401 Unauthorized` (`SESSION_REVOKED`) + clear cookies | **YES** (`'ADMIN_REVOCATION'` preserved) | **Expected invalid-token behavior**: revoked user's browser attempting refresh after admin session revocation or account deactivation. |

#### Frozen Contract Compatibility
- `UserSession.revokeReason` already exposes the exact `SessionRevokeReason | null` value.
- `revokeTokenFamily` filters `WHERE revoked_at IS NULL`, guaranteeing original reasons on already-revoked rows are never overwritten.
- **Zero changes** to `UserSession`, `SessionRevokeReason`, or `IUserSessionRepository`.

#### Resolution & Approval Impact
- **Status**: **CORRECTED** — Section 4.1 branch `2b` is superseded by the per-reason decision matrix above: only `revokeReason === 'ROTATED'` triggers active family-wide `REUSE_DETECTED` revocation + `CRITICAL` alert; `USER_LOGOUT`, `PASSWORD_CHANGED`, and `ADMIN_REVOCATION` return normal `401` (`SESSION_REVOKED`) without family revocation or `CRITICAL` reuse alerts.

---

### 10.4 Finding F-04 — Cleanup Retention & Reuse Detection Boundary (`CORRECTED`)

#### Defect Identified in Original Section 7.2 SQL Predicate
The original Section 7.2 SQL predicate:
```sql
OR (revoked_at IS NOT NULL AND revoked_at < $1)
```
had a **critical boundary flaw**: if a caller invokes `deleteExpiredSessions(olderThan)` with `olderThan = now` (or any cutoff shorter than 30 days), a `'ROTATED'` row whose `revoked_at < olderThan` would be **deleted while its descendant session in the same `token_family_id` is still active**! Deleting a `'ROTATED'` row before its family reaches `absolute_expires_at` destroys reuse detection for that family.

#### Corrected Eligibility Rule (Mathematically Safe for Any `olderThan`)
Every session in a token family shares the **identical immutable `absolute_expires_at`** (`initial_login_at + 30 days`). Therefore, **no descendant session in that family can possibly remain active once `absolute_expires_at < now`**.

A row is eligible for deletion by `deleteExpiredSessions(olderThan: Date)` if and only if:
1. **Unrevoked expired session**: `revoked_at IS NULL AND (expires_at < $1 OR absolute_expires_at < $1)` — safe because an unrevoked row was never rotated and has no descendants.
2. **Rotated session (`'ROTATED'`)**: `revoked_at IS NOT NULL AND revoke_reason = 'ROTATED' AND absolute_expires_at < $1` — **guarantees** a rotated row can **never** be deleted while any descendant session in its token family is still alive (for any `olderThan <= now`).
3. **Terminal revoked session (`'USER_LOGOUT'`, `'PASSWORD_CHANGED'`, `'ADMIN_REVOCATION'`, `'REUSE_DETECTED'`)**: `revoked_at IS NOT NULL AND revoke_reason <> 'ROTATED' AND revoked_at < $1` — safe because no active descendant exists, and retains forensic rows until they age past `olderThan`.

*(Strict inequality `< $1` ensures rows expiring/revoked **exactly at** `olderThan` are retained until the next cycle.)*

#### Corrected SQL Pseudocode (Bounded Batch + `FOR UPDATE SKIP LOCKED`)
```sql
WITH doomed AS (
  SELECT id
  FROM user_sessions
  WHERE
    (revoked_at IS NULL AND (expires_at < $1 OR absolute_expires_at < $1))
    OR (revoked_at IS NOT NULL AND revoke_reason = 'ROTATED' AND absolute_expires_at < $1)
    OR (revoked_at IS NOT NULL AND revoke_reason <> 'ROTATED' AND revoked_at < $1)
  ORDER BY id ASC
  LIMIT 1000
  FOR UPDATE SKIP LOCKED
)
DELETE FROM user_sessions
WHERE id IN (SELECT id FROM doomed);
```

#### Index Update Required for Corrected Predicate
Add **`user_sessions_absolute_expires_at_idx`** (`INDEX (absolute_expires_at)`) to Section 2.2 so `absolute_expires_at < $1` uses an index scan rather than a sequential scan. This reconciles the `user_sessions` index inventory to **7 total index/constraint entries** (**1 Primary Key** + **1 Unique Constraint** + **5 Secondary Indexes**), distinct from the **1 Foreign Key** and **4 CHECK Constraints** (approved under **SM-04 — Project Owner**; not yet implemented in any database).

#### Boundary Behavior Analysis (Aligned with Confirmed SM-01 Option A: `olderThan = now`, 0 Additional Retention Days)
1. **Rotated token replayed within 30-day family lifetime (`now < absolute_expires_at`)**: Row is guaranteed present regardless of cleanup runs → triggers `REUSE_DETECTED` and revokes active descendant.
2. **Rotated token replayed after `absolute_expires_at` (`absolute_expires_at < now`)**: Eligible immediately for cleanup under SM-01 Option A (0 additional retention days); once cleaned up, replay fails with `401` (`INVALID_CREDENTIALS`), and **no active descendant exists** because the entire family already expired at `absolute_expires_at`.
3. **Token family reaching absolute expiration**: Once `now >= absolute_expires_at`, all rows in the family fail `ensureValid(now)` (`SessionExpiredException('ABSOLUTE')`) and become eligible for cleanup immediately once `absolute_expires_at < now` (strict `<` inequality).
4. **Terminal non-`ROTATED` revoked sessions**: Become eligible immediately once `revoked_at < now` (strict `<` inequality; 0 additional retention days).
5. **Cleanup concurrent with refresh**: Active refresh locks an unexpired row (`FOR UPDATE`); cleanup uses `FOR UPDATE SKIP LOCKED` in bounded 1,000-row batches (SM-03 Option A) and skips any locked row → zero blocking and zero deadlocks.
6. **Cleanup concurrent with family revocation**: `revokeTokenFamily` locks unrevoked family rows (`revoked_at IS NULL`); cleanup cannot target active unrevoked rows or `'ROTATED'` rows with `absolute_expires_at >= $1`, and `SKIP LOCKED` prevents lock contention on boundary overlaps.
7. **Can a recently rotated token be deleted while a descendant is active?**: **NO — mathematically impossible** under the corrected predicate (`absolute_expires_at < $1`) for `olderThan = now`.

#### Required Cleanup Boundary Test Matrix (Blueprint Only — No Implementation)

| ID | Boundary Scenario | Setup (`cutoff = T`) | Expected Outcome |
| :-: | :--- | :--- | :--- |
| **CT-01** | Just before cutoff (`T - 1ms`) | Unrevoked expired (`expires_at = T - 1ms`), rotated (`absolute_expires_at = T - 1ms`), terminal revoked (`revoked_at = T - 1ms`). | All 3 rows **deleted** (returned count = `3`). |
| **CT-02** | Exactly at cutoff (`= T`) | Unrevoked (`expires_at = T`), rotated (`absolute_expires_at = T`), terminal revoked (`revoked_at = T`). | **0 rows deleted** (strict `<` inequality preserves boundary rows). |
| **CT-03** | Just after cutoff (`T + 1ms`) | Unrevoked (`expires_at = T + 1ms`), rotated (`absolute_expires_at = T + 1ms`), terminal revoked (`revoked_at = T + 1ms`). | **0 rows deleted** (all retained). |
| **CT-04** | Recently rotated token with active descendant | `S1` rotated (`revoked_at = T - 10d`, `revoke_reason = 'ROTATED'`, `absolute_expires_at = T + 20d`); active descendant `S2` (`absolute_expires_at = T + 20d`). Call `deleteExpiredSessions(T)`. | **Both `S1` and `S2` retained** (`0` deleted); replaying `S1` still triggers `REUSE_DETECTED` and revokes `S2`. |
| **CT-05** | Family reached absolute expiration | `S1` (`ROTATED`, `absolute_expires_at = T - 1ms`) and `S2` (`revoked_at = NULL`, `absolute_expires_at = T - 1ms`). Call `deleteExpiredSessions(T)`. | Both `S1` and `S2` **deleted** (count = `2`). |
| **CT-06** | Concurrent cleanup vs. refresh & family revocation | `ctxA` holds `FOR UPDATE` on an expired/revoked candidate row via barrier; `ctxB` runs `deleteExpiredSessions(T)` (and in sub-test `ctxA` runs `revokeTokenFamily`). | Cleanup completes immediately without blocking (`SKIP LOCKED`), skipping the locked row; zero deadlocks and zero interference with `ctxA`. |

#### Resolution & Approval Impact
- **Status**: **CORRECTED** — SQL eligibility predicate corrected to gate `'ROTATED'` rows on `absolute_expires_at < $1` and added `user_sessions_absolute_expires_at_idx`.

---

### 10.5 Final Decision Status (Stage 3C.1-B — All SM-01 through SM-05 APPROVED)

| ID | Topic | Status | Approved Decision Scope |
| :-: | :--- | :---: | :--- |
| **SM-01** | Session Retention | **APPROVED — Project Owner** | **Option A** — **0 additional retention days** after `absolute_expires_at` (`olderThan = now`, strict `<` semantics, preserving F-04 categories). |
| **SM-02** | Refresh Token Policy | **APPROVED — Project Owner** | **Option A** — Strict zero-grace reuse detection + Web Locks API cross-tab coordination (with fail-closed re-authentication fallback when Web Locks API is unavailable). |
| **SM-03** | Session Cleanup | **APPROVED — Project Owner** | **Option A** — Bounded batch loop of at most **1,000 rows** using `FOR UPDATE SKIP LOCKED` until `0` qualifying records remain. |
| **SM-04** | Schema & Migration (`user_sessions`) | **APPROVED — Project Owner** | Approved `user_sessions` table design (**1 FK**, **4 CHECK constraints**, **7 index/constraint entries**: 1 PK + 1 UNIQUE + 5 secondary indexes). Approval basis: explicit confirmation from Project Owner in the current project discussion. *(Design approval only — does not authorize implementation; Stage 3C.2 has not started.)* |
| **SM-05** | Sliding Expiration (F-01) & Per-Reason Reuse Matrix (F-03) | **APPROVED — Project Owner** | F-01 clarified sliding expiration semantics (14d from last rotation, ≤15m drift) and F-03 per-reason reuse detection matrix (only `'ROTATED'` triggers active family `REUSE_DETECTED`). |
