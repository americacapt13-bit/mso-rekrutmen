# Stage 3C.2-B — PrismaUserSessionRepository & DI Wiring Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.2-B: `PrismaUserSessionRepository` Adapter & DI Wiring  
**Status:** Complete — Awaiting Project Owner Gate 2 Review & Explicit Approval for Stage 3C.2-C  
**Date:** 2026-11-20  

---

## 1. Ringkasan Implementasi

Stage 3C.2-B mengimplementasikan adapter PostgreSQL/Prisma `PrismaUserSessionRepository` untuk seluruh **9 method frozen `IUserSessionRepository`**, mendaftarkannya pada NestJS DI (`USER_SESSION_REPOSITORY_PORT` di `PersistenceModule`), serta memverifikasinya melalui unit tests, DI wiring tests, dan PostgreSQL integration tests nyata (`ST-01` – `ST-13` & `CT-01` – `CT-06`) terhadap database lokal `mso_recruitment`.

Seluruh kontrak frozen (`IUserSessionRepository`, `UserSession`, `SessionRevokeReason`, `IUnitOfWork`, `ITransactionContext`, `IClockPort`, 5 repository Stage 3B, `AccessManagementModule`, dan Prisma schema/migrations) tetap **100% tidak diubah**.

---

## 2. Verifikasi 9 Method `IUserSessionRepository`

Diverifikasi langsung terhadap [`apps/api/src/application/ports/repositories/identity-access.repositories.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/application/ports/repositories/identity-access.repositories.ts) dan diimplementasikan di [`apps/api/src/infrastructure/repositories/prisma-user-session.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-user-session.repository.ts):

| # | Frozen Signature | Implementasi di `PrismaUserSessionRepository` |
| :-: | :--- | :--- |
| 1 | `create(session: UserSession, tx?: ITransactionContext): Promise<void>` | `resolvePrismaClient(this.prisma, tx)` → `client.userSession.create`; menormalisasi `refreshTokenHash` ke lowercase; memetakan `P2002` pada `refresh_token_hash` ke `DuplicateResourceException('DUPLICATE_REFRESH_TOKEN_HASH')`. |
| 2 | `findById(sessionId: string, tx?: ITransactionContext): Promise<UserSession \| null>` | `resolvePrismaClient(this.prisma, tx)` → `client.userSession.findUnique({ where: { id: sessionId } })` → `toDomain()`. |
| 3 | `findByTokenHash(refreshTokenHash: string, tx?: ITransactionContext): Promise<UserSession \| null>` | `resolvePrismaClient(this.prisma, tx)` → normalisasi hash → `client.userSession.findUnique({ where: { refreshTokenHash } })` → `toDomain()`. |
| 4 | `findByTokenHashForUpdate(refreshTokenHash: string, tx: ITransactionContext): Promise<UserSession \| null>` | Wajib `tx` (fail-closed `InvalidTransactionContextException` bila kosong/foreign); parameterized `Prisma.sql` `SELECT ... FROM user_sessions WHERE refresh_token_hash = ${normalizedHash} FOR UPDATE`. |
| 5 | `update(session: UserSession, tx?: ITransactionContext): Promise<void>` | `resolvePrismaClient(this.prisma, tx)` → `client.userSession.update` hanya pada mutable fields; memetakan `P2025` ke `EntityNotFoundException('UserSession', session.id)` dan `P2002` ke `DuplicateResourceException`. |
| 6 | `revokeSession(sessionId: string, reason: string, tx?: ITransactionContext): Promise<void>` | `client.userSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: this.clock.now(), revokeReason: reason } })`. |
| 7 | `revokeTokenFamily(tokenFamilyId: string, reason: string, tx?: ITransactionContext): Promise<number>` | `client.userSession.updateMany({ where: { tokenFamilyId, revokedAt: null }, data: { revokedAt: this.clock.now(), revokeReason: reason } })`; mengembalikan `result.count`. |
| 8 | `revokeAllUserSessions(userId: string, reason: string, tx?: ITransactionContext): Promise<number>` | `client.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: this.clock.now(), revokeReason: reason } })`; mengembalikan `result.count`. |
| 9 | `deleteExpiredSessions(olderThan: Date): Promise<number>` | Bounded batch loop (`SESSION_CLEANUP_BATCH_SIZE = 1000`) via parameterized `Prisma.sql` CTE `FOR UPDATE SKIP LOCKED` dengan predikat strict `<` F-04 (SM-01 Option A & SM-03 Option A). |

---

## 3. Mapping Prisma ke Domain, Transaction, Locking, Revocation & Cleanup

- **Domain Mapping (`toDomain`)**: Memetakan seluruh 12 kolom ke `UserSession`, memvalidasi `revokeReason` terhadap tepat 5 literal `SessionRevokeReason` (`ROTATED`, `USER_LOGOUT`, `REUSE_DETECTED`, `PASSWORD_CHANGED`, `ADMIN_REVOCATION`), dan menolak nilai tak dikenal.
- **Transaction Context & Row Locking**: Seluruh method transaksional menggunakan `resolvePrismaClient(this.prisma, tx)` tanpa silent fallback ke global client; foreign `ITransactionContext` melempar `InvalidTransactionContextException`. `findByTokenHashForUpdate` berjalan ketat di atas `tx.client.$queryRaw` dengan parameterized `Prisma.sql` (`FOR UPDATE`).
- **Revocation Semantics**: Ketiga method revocation menyaring `WHERE revoked_at IS NULL` menggunakan `this.clock.now()`, menjaga metadata revocation asli (mis. `'ROTATED'` atau `'REUSE_DETECTED'`) tetap utuh dan idempoten.
- **Cleanup (`deleteExpiredSessions`)**: Menggunakan CTE `ORDER BY id ASC LIMIT 1000 FOR UPDATE SKIP LOCKED` yang berulang hingga `deletedInBatch < 1000`, memisahkan ketat 3 kategori F-04 dengan operator strict `<`:
  1. Unrevoked expired: `revoked_at IS NULL AND (expires_at < $1 OR absolute_expires_at < $1)`
  2. Rotated: `revoked_at IS NOT NULL AND revoke_reason = 'ROTATED' AND absolute_expires_at < $1`
  3. Terminal non-rotated: `revoked_at IS NOT NULL AND revoke_reason <> 'ROTATED' AND revoked_at < $1`
- **DI Wiring**: Menambahkan `USER_SESSION_REPOSITORY_PORT = Symbol.for('IUserSessionRepository')` di [`port.tokens.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/di/port.tokens.ts), mengekspor `PrismaUserSessionRepository` di [`repositories/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/index.ts), dan mendaftarkannya pada [`PersistenceModule`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/persistence/persistence.module.ts) dengan `@Inject(PrismaService)` & `@Inject(CLOCK_PORT)` tanpa circular dependency.

---

## 4. Hasil Pengujian: Unit, ST-01..ST-13 & CT-01..CT-06

### Unit Tests ([`prisma-user-session.repository.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/prisma-user-session.repository.test.ts) & [`nestjs-di-wiring.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/nestjs-di-wiring.test.ts))
- **7/7 PASS** di `prisma-user-session.repository.test.ts` (domain mapping 5 `SessionRevokeReason` + `null`, invalid reason rejection, valid/foreign `tx` enforcement, `P2002`→`DuplicateResourceException`, `P2025`→`EntityNotFoundException`, `revokedAt: null` preservation, parameterized `FOR UPDATE` SQL, looping 1,000-row `FOR UPDATE SKIP LOCKED` F-04 strict `<` cleanup).
- **1/1 PASS** di `nestjs-di-wiring.test.ts` (resolusi `USER_SESSION_REPOSITORY_PORT` → `PrismaUserSessionRepository` berbagi singleton `PrismaService`).

### PostgreSQL Integration Tests ([`user-session-postgresql.integration.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/integration/user-session-postgresql.integration.test.ts))
Seluruh **9 test cases (19 skenario: ST-01..ST-13 & CT-01..CT-06)** **PASS (0 FAIL, 0 SKIP)** terhadap PostgreSQL nyata (`mso_recruitment`, dua koneksi independen `ctxA` & `ctxB`):
- **ST-01 & ST-04**: Create, read independen, lookup by ID & normalized token hash (PASS).
- **ST-02 & ST-03**: Unique hash (`DuplicateResourceException`), CHECK `23514`, missing update (`EntityNotFoundException`) (PASS).
- **ST-05 & ST-07**: Atomic rotation `S1 → S2 → S3` + replay `S1 (ROTATED)` memicu `revokeTokenFamily('REUSE_DETECTED')` pada `S3` sambil mempertahankan `'ROTATED'` pada `S1`/`S2` (PASS).
- **ST-06**: Concurrent refresh `FOR UPDATE` menggunakan `Deferred` barrier + `withTimeout` pada dua koneksi (`55P03` lock timeout check + serialisasi `txB` membaca `ROTATED` setelah commit `txA` lalu mencabut `S2`) (PASS).
- **ST-08**: Ownership enforcement via `LogoutCurrentSessionUseCase` (cross-user ditolak `EntityNotFoundException`; device lain tetap aktif) (PASS).
- **ST-09 & ST-10**: Idempotent `revokeTokenFamily` (`2 → 0`) + `AdminRevokeUserSessionsUseCase` mencabut sisa sesi aktif tanpa menimpa `'ROTATED'`/`'REUSE_DETECTED'` serta menjaga sesi user lain (PASS).
- **ST-12 & ST-13**: Transaction rollback membatalkan create/revoke; user deactivation + `revokeAllUserSessions('ADMIN_REVOCATION')` atomik (PASS).
- **ST-11 & CT-01..CT-05**: Seluruh boundary strict `<` (`T - 1ms` terhapus = `5`, `= T` dan `T + 1ms` bertahan, `CT-04` rotated row dengan active descendant bertahan, `CT-05` absolute expired terhapus) (PASS).
- **CT-06**: Concurrent cleanup melewati row terkunci `FOR UPDATE` tanpa blocking (`FOR UPDATE SKIP LOCKED`), menghapus row tak terkunci (`1`), lalu menghapus row sisanya setelah lock dilepas (`1`) (PASS).

---

## 5. Baseline vs. Final Results & Build Checks

| Suite / Check | Baseline (Post-3C.2-A) | Final (Post-3C.2-B) | Status |
| :--- | :--- | :--- | :---: |
| Domain + App + Infra Unit/Contract Tests | 182 PASS (67 suites) | **189 PASS** (68 suites, +7 new) | PASS |
| `user_sessions` Schema Tests | 4 PASS (1 suite) | **4 PASS** (1 suite) | PASS |
| Stage 3B.5 PG Integration Tests | 19 PASS (8 suites) | **19 PASS** (8 suites) | PASS |
| Existing DB Schema Tests (`test:db`) | 28 PASS (9 suites) | **28 PASS** (9 suites) | PASS |
| **NEW** Session Repository PG Integration (`ST-01..13`, `CT-01..06`) | N/A | **9 PASS** (1 suite, 19 scenarios) | PASS |
| **Total Automated Tests** | **233 PASS / 0 FAIL / 0 SKIP** | **249 PASS / 0 FAIL / 0 SKIP** | **0 Regressions** |
| `pnpm typecheck` | PASS (7/7) | **PASS (7/7, exit 0)** | PASS |
| `pnpm lint` | PASS (7/7) | **PASS (7/7, exit 0)** | PASS |
| `pnpm --filter @repo/api build` | PASS (`nest build`) | **PASS (`nest build`, exit 0)** | PASS |

---

## 6. Files Created & Modified

### Created
1. [`apps/api/src/infrastructure/repositories/prisma-user-session.repository.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/prisma-user-session.repository.ts)
2. [`apps/api/test/infrastructure/prisma-user-session.repository.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/prisma-user-session.repository.test.ts)
3. [`apps/api/test/integration/user-session-postgresql.integration.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/integration/user-session-postgresql.integration.test.ts)
4. [`docs/STAGE-3C.2-B-PRISMA-USER-SESSION-REPOSITORY-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-B-PRISMA-USER-SESSION-REPOSITORY-REPORT.md)

### Modified
1. [`apps/api/src/infrastructure/repositories/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/repositories/index.ts)
2. [`apps/api/src/infrastructure/di/port.tokens.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/di/port.tokens.ts)
3. [`apps/api/src/infrastructure/persistence/persistence.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/persistence/persistence.module.ts)
4. [`apps/api/test/infrastructure/nestjs-di-wiring.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/nestjs-di-wiring.test.ts)

---

## 7. Risiko, Database Safety & Konfirmasi Stop Gate

- **Risiko / Temuan Tersisa**: Tidak ada blocker teknis pada Stage 3C.2-B. Tahap berikutnya (Stage 3C.2-C) akan membutuhkan instalasi dependensi `AUTH-02` (`jose`, `argon2`) setelah disetujui pada Gate 3.
- **Database Safety**: `verifyTargetDatabase()` memverifikasi `mso_recruitment` / `public` / `localhost:5432` (`::1/128`); seluruh fixture test menggunakan UUID unik dan dibersihkan di `after()` tanpa menyentuh data eksisting; zero destructive DB commands.
- **Konfirmasi Scope & Git**: Seluruh Domain, Core Ports, Application Use Cases, `PrismaUnitOfWork`, 5 repository Stage 3B, `AccessManagementModule`, Prisma schema/migrations, `seed.ts`, package dependencies, dan `.env` tidak disentuh. Tidak ada Git commit atau push.
- **STOP GATE**: Stage 3C.2-C (`Rs256TokenService`, `Argon2PasswordHasher`), 3C.2-D, 3C.2-E, dan 3C.2-F **belum dimulai**. Menunggu review dan persetujuan eksplisit Project Owner untuk menutup Gate 2.

---

## 8. Targeted Integration Test Corrections (Post-Review)

Following Project Owner review of Stage 3C.2-B, two targeted test-only corrections were applied strictly to [`apps/api/test/integration/user-session-postgresql.integration.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/integration/user-session-postgresql.integration.test.ts) without modifying `PrismaUserSessionRepository` or any production file:

1. **ST-06 — Deterministic PostgreSQL Lock-Wait Verification**:
   - Captured exact backend PIDs (`SELECT pg_backend_pid()`) for `txA` (`txAPid`) and `txB` (`txBPid`) on two independent `PrismaService` connections, asserting `txBPid !== txAPid`.
   - Kept `txA` holding the `FOR UPDATE` row lock via `Deferred` barrier while `txB` invoked `findByTokenHashForUpdate(h1, tx)`.
   - Inspected PostgreSQL `pg_stat_activity`, `pg_blocking_pids(txBPid)`, and `pg_locks` in a bounded loop (using `setImmediate`, zero `setTimeout` sleep) until all three conditions were deterministically confirmed:
     - `wait_event_type === 'Lock'`
     - `pg_blocking_pids(txBPid)` includes `txAPid`
     - `EXISTS (SELECT 1 FROM pg_locks WHERE pid = txBPid AND granted = false)` is `true`
   - Asserted lock-wait evidence (failing the test if `txB` never enters the lock-wait state) **before** calling `releaseTxA.resolve()`.
   - Verified `txB` resumed after `txA` committed rotation, observed `revokeReason === 'ROTATED'`, and revoked active descendant `S2` with `REUSE_DETECTED`, with full `try/finally` cleanup and timeout safeguards.
2. **CT-04 — Shared Token Family Fixture**:
   - Extended `makeRow` with optional `tokenFamilyId` and created a single shared `ct04FamilyId = randomUUID()` for both `ct04Rotated` (`ROTATED`, `absolute_expires_at = T + 20d`) and `ct04ActiveDescendant` (active, `absolute_expires_at = T + 20d`).
   - Explicitly asserted both retained rows belong to `ct04FamilyId` (`retainedCt04Rotated.tokenFamilyId === retainedCt04Descendant.tokenFamilyId === ct04FamilyId`), `revokeReason === 'ROTATED'` on parent, and `revokedAt === null` on active descendant after `deleteExpiredSessions(T)`.

### Post-Correction Verification Results
- `user-session-postgresql.integration.test.ts` (`ST-01..ST-13` & `CT-01..CT-06`): **9 PASS / 0 FAIL / 0 SKIP** (`885.43ms`)
- Existing baseline tests (`domain`, `application`, `infrastructure`, `user-sessions-schema`, `postgresql-integration`, `test:db`): **240 PASS / 0 FAIL / 0 SKIP**
- **Total**: **249 PASS / 0 FAIL / 0 SKIP**
- `pnpm typecheck`, `pnpm lint`, `pnpm --filter @repo/api build`: **PASS (exit 0)**
- **No production files, Prisma schema, migrations, `.env`, packages, or Git history were modified. Stage 3C.2-C has NOT started.**
