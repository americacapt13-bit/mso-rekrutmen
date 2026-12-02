# Stage 3C.2-E.2 — ActorContextBuilderService & Security Guards Implementation Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Stage 3C.2-E.2 — `ActorContextBuilderService`, `AccessTokenAuthGuard`, `PermissionsGuard` & `CsrfOriginGuard`  
**Date:** 2026-11-20  
**Final Status:** `READY FOR PROJECT OWNER REVIEW`

---

## 1. Ringkasan Implementasi

Stage 3C.2-E.2 mengimplementasikan layanan pembangun `ActorContext` dinamis serta 3 security guards inti HTTP Presentation Layer pada `@repo/api`:
1. **`ActorContextBuilderService`**: Membangun `ActorContext` aktual per request menggunakan `IRoleRepository.findRolesByUserId(user.id)` → `RoleAssignmentAggregate.activeRoles` → `IPermissionRepository.findByRoleIds(...)` tanpa menggunakan cached permissions pada entity `Role` maupun klaim JWT.
2. **`AccessTokenAuthGuard`**: Menegakkan precedence Cookie (`access_token`) tanpa fallback ke Bearer saat cookie invalid, verifikasi RS256 melalui `ITokenService`, validasi session aktif di PostgreSQL (`findById(sid)`, ownership, revocation, expiry), validasi kelayakan akun (`User.ensureCanAuthenticate()` → `401 ACCOUNT_UNAVAILABLE`), dan membangun `request.actor` + `request.authSource` secara atomik (zero partial context).
3. **`PermissionsGuard`**: Default-deny authorization berdasarkan metadata E.1 (`@Public()`, `@AuthenticatedOnly()`, `@RequirePermissions()` ALL, `@RequireAnyPermission()` ANY) dengan prioritas Reflector method-over-class.
4. **`CsrfOriginGuard`**: Proteksi CSRF berbasis `Origin` allowlist (`CORS_ORIGIN`, menolak wildcard `*`) dan `X-Requested-With: XMLHttpRequest` khusus mutasi berbasis cookie dan endpoint `@RequireCookieCsrf()` (termasuk refresh), dengan pengecualian untuk safe methods, Bearer authentication, dan login.

---

## 2. Daftar File Baru

1. [`apps/api/src/common/http/services/actor-context-builder.service.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/services/actor-context-builder.service.ts)
2. [`apps/api/src/common/http/services/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/services/index.ts)
3. [`apps/api/src/common/http/guards/access-token-auth.guard.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/guards/access-token-auth.guard.ts)
4. [`apps/api/src/common/http/guards/permissions.guard.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/guards/permissions.guard.ts)
5. [`apps/api/src/common/http/guards/csrf-origin.guard.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/guards/csrf-origin.guard.ts)
6. [`apps/api/src/common/http/guards/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/guards/index.ts)
7. [`apps/api/test/presentation/http-security-guards.unit.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/presentation/http-security-guards.unit.test.ts)
8. [`docs/STAGE-3C.2-E.2-IMPLEMENTATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-E.2-IMPLEMENTATION-REPORT.md)

---

## 3. Daftar File yang Dimodifikasi

- **Tidak ada file eksisting yang dimodifikasi (0 modified files).** Seluruh file Stage 3C.2-E.1 (termasuk `src/common/http/index.ts`), `AppModule`, `main.ts`, `HealthController`, dan seluruh frozen layers tetap 100% tidak disentuh.

---

## 4. Arsitektur & Alur Request

Urutan eksekusi pipeline guard yang dirancang untuk wiring global pada Stage 3C.2-E.4:
1. **`AccessTokenAuthGuard`**: Membersihkan `request.actor`/`request.authSource`, memeriksa `@Public()`, mengekstrak token (cookie > bearer), memverifikasi RS256 via `ITokenService`, memvalidasi session & user di PostgreSQL, lalu mengisi `request.actor` + `request.authSource`.
2. **`CsrfOriginGuard`**: Mengecualikan safe methods (`GET`, `HEAD`, `OPTIONS`) dan Bearer requests; memvalidasi `Origin` (allowlist `CORS_ORIGIN`) + `X-Requested-With: XMLHttpRequest` untuk cookie-authenticated mutations dan endpoint `@RequireCookieCsrf()`.
3. **`PermissionsGuard`**: Mengecualikan `@Public()`, fail-closed jika `request.actor` kosong, mengizinkan `@AuthenticatedOnly()`, mengevaluasi ALL (`@RequirePermissions`) dan ANY (`@RequireAnyPermission`), serta menolak default-deny (`403 ACCESS_POLICY_NOT_DECLARED`) jika endpoint tidak memiliki metadata akses.

---

## 5. Detail Autentikasi Cookie & Bearer

- **Precedence ketat**: Jika properti `access_token` ada pada `request.cookies` (termasuk string kosong atau token rusak), guard menetapkan `authSource = 'cookie'` dan **tidak pernah melakukan fallback** ke header `Authorization: Bearer`.
- **Bearer fallback**: Hanya digunakan apabila cookie `access_token` tidak ada dan header `Authorization` cocok dengan pola `^Bearer\s+(\S+)$` (case-insensitive scheme).
- **Verifikasi RS256**: Memanggil `ITokenService.verifyAccessToken(rawToken)` (implementasi `Rs256TokenService`: RS256 pinning, `iss`, `aud`, `exp` via `IClockPort`, `token_use === 'access'`, `sub`, `sid`) — tidak ada implementasi JWT kedua.

---

## 6. Detail Session Validation

- JWT valid **tidak pernah** dianggap cukup sebagai bukti session aktif.
- Guard membaca `userSessionRepo.findById(claims.sid)`:
  - Session tidak ditemukan atau `session.userId !== claims.sub` → `401 INVALID_SESSION`.
  - `session.ensureValid(clock.now())` melempar `SessionRevokedException` → `401 SESSION_REVOKED`; `SessionExpiredException` → `401 SESSION_EXPIRED`.
- Guard membaca `userRepo.findById(claims.sub)` dan memanggil `user.ensureCanAuthenticate()`:
  - User tidak ditemukan, `SUSPENDED`, `DEACTIVATED`, `PENDING_VERIFICATION`, atau soft-deleted → `401 ACCOUNT_UNAVAILABLE` (sesuai keputusan **E3**).
- Kegagalan di titik mana pun menghapus `request.actor` & `request.authSource` (fail-closed, zero partial context).

---

## 7. `ActorContext` Construction

- `ActorContextBuilderService.build(user, sessionId)`:
  1. Memanggil `roleRepo.findRolesByUserId(user.id)`.
  2. Membentuk `new RoleAssignmentAggregate({ userId: user.id, roles })` dan mengambil `aggregate.activeRoles` (role inactive otomatis gugur).
  3. Memanggil `permissionRepo.findByRoleIds(activeRoleIds)` hanya jika `activeRoleIds.length > 0` (tidak membaca `role.permissions` cache).
  4. Mendeduplikasi & mengurutkan `activeRoles` (slug) dan `effectivePermissions` (canonical key) menggunakan `Set` semantics, lalu mengembalikan frozen `ActorContext`.

---

## 8. Authorization ALL / ANY

- `PermissionsGuard` menggunakan `Reflector.getAllAndOverride(..., [context.getHandler(), context.getClass()])` agar metadata method meng-override metadata class.
- `@RequirePermissions(...)` menerapkan **ALL semantics**; kekurangan satu permission melempar frozen `PermissionDeniedException`.
- `@RequireAnyPermission(...)` menerapkan **ANY semantics**; jika tidak ada satu pun yang dimiliki, melempar `PermissionDeniedException`.
- `@AuthenticatedOnly()` meloloskan request ber-`ActorContext` valid tanpa memerlukan admin permission tambahan.
- Route tanpa deklarasi akses ditolak secara **default-deny** (`403 ACCESS_POLICY_NOT_DECLARED`).

---

## 9. CSRF Behavior

- Menggunakan environment variable eksisting `CORS_ORIGIN` (sesuai audit `env.validator.ts`, default `http://localhost:3000`); wildcard `*` selalu ditolak/diabaikan.
- Memeriksa `Origin` hanya dari `request.headers['origin']` (bukan body/query/Referer) dan menormalisasi via `new URL(...)` (hanya `http:` / `https:`).
- Wajib header `X-Requested-With: XMLHttpRequest`.
- **Urutan evaluasi (Targeted Security Correction)**:
  1. Safe HTTP methods (`GET`, `HEAD`, `OPTIONS`) dikecualikan.
  2. Metadata `@RequireCookieCsrf()` (`COOKIE_CSRF_REQUIRED_KEY`) dievaluasi **sebelum** pengecualian Bearer — apabila `@RequireCookieCsrf()` aktif, validasi `Origin` allowlist dan `X-Requested-With: XMLHttpRequest` **wajib** dijalankan meskipun `request.authSource === 'bearer'`.
  3. Pengecualian Bearer (`request.authSource === 'bearer'`) hanya berlaku apabila endpoint **tidak** menggunakan `@RequireCookieCsrf()`.
  4. Mutasi non-safe dengan `request.authSource === 'cookie'` wajib lolos validasi CSRF.
  5. Endpoint `@Public()` tanpa `@RequireCookieCsrf()` (mis. `POST /api/v1/auth/login`) tetap exempt.

---

## 10. Dependency Injection

- Seluruh constructor dependency menggunakan eksplisit `@Inject(...)` (`Reflector`, `ActorContextBuilderService`, `TOKEN_SERVICE_PORT`, `USER_SESSION_REPOSITORY_PORT`, `USER_REPOSITORY_PORT`, `ROLE_REPOSITORY_PORT`, `PERMISSION_REPOSITORY_PORT`, `CLOCK_PORT`) agar 100% kompatibel dengan runtime `tsc`/`nest build` maupun `tsx` (esbuild) tanpa bergantung pada `emitDecoratorMetadata`.
- Diverifikasi lewat NestJS `Test.createTestingModule()` DI integration test.

---

## 11. Test Coverage & Hasil Verifikasi

Seluruh hasil dilaporkan per command secara terpisah (tanpa penjumlahan lintas suite):

| Suite / Check | Command | PASS | FAIL | SKIP | Status |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Stage E.2 Security Guards & DI Tests | `pnpm --filter @repo/api exec tsx --test test/presentation/http-security-guards.unit.test.ts` | **21** | **0** | **0** | **PASS** |
| Stage E.1 HTTP Foundation Tests | `pnpm --filter @repo/api exec tsx --test test/presentation/http-foundation.unit.test.ts` | **10** | **0** | **0** | **PASS** |
| Auth Use Cases Regression | `pnpm --filter @repo/api exec tsx --test test/application/auth-use-cases.application.test.ts` | **13** | **0** | **0** | **PASS** |
| PostgreSQL Integration Gabungan (3C.2-D + 3C.2-B + 3B.5) | `pnpm --filter @repo/api exec tsx --test test/integration/auth-use-cases-postgresql.integration.test.ts test/integration/user-session-postgresql.integration.test.ts test/integration/postgresql-integration.test.ts` | **33** | **0** | **0** | **PASS** |
| TypeScript Typecheck | `pnpm typecheck` | 7/7 projects | 0 | 0 | **PASS** |
| ESLint | `pnpm lint` | 7/7 projects | 0 | 0 | **PASS** |
| API Build | `pnpm --filter @repo/api build` | `nest build` | 0 | 0 | **PASS** |

### Targeted Security Correction — `CsrfOriginGuard` `@RequireCookieCsrf()` Precedence
- **Temuan**: Sebelumnya pemeriksaan `request.authSource === 'bearer'` dijalankan sebelum pembacaan metadata `COOKIE_CSRF_REQUIRED_KEY`, sehingga request dengan `authSource === 'bearer'` dapat melewati validasi CSRF pada endpoint yang secara eksplisit diberi `@RequireCookieCsrf()`.
- **Koreksi (`apps/api/src/common/http/guards/csrf-origin.guard.ts`)**: Metadata `COOKIE_CSRF_REQUIRED_KEY` kini dievaluasi sebelum pengecualian Bearer (`if (requireCookieCsrf !== true && request.authSource === 'bearer') return true;`).
- **Regression Tests (`apps/api/test/presentation/http-security-guards.unit.test.ts`)**: Ditambahkan verifikasi untuk Bearer mutation pada endpoint biasa (exempt), Bearer mutation pada `@RequireCookieCsrf()` tanpa Origin (`403`), dengan Origin tidak diizinkan (`403`), dan dengan Origin + `X-Requested-With: XMLHttpRequest` valid (`PASS`).

---

## 12. Security Considerations

- **No JWT-only trust**: Setiap request terautentikasi memvalidasi session aktif dan status user ke PostgreSQL.
- **No Cookie→Bearer downgrade**: Cookie invalid langsung ditolak (`401`) tanpa fallback ke Bearer.
- **No partial ActorContext**: `delete request.actor` & `delete request.authSource` dijalankan di awal dan di blok `catch`.
- **Zero wildcard CSRF**: Wildcard `*` pada allowlist Origin ditolak secara eksplisit.
- **No permission claims in JWT**: Seluruh permission selalu dievaluasi live dari `IPermissionRepository.findByRoleIds`.

---

## 13. Known Limitations & Technical Debt

- **Global Wiring & Exception Formatting**: Registrasi global `APP_GUARD` (urutan 1→2→3), `ZodValidationPipe`, `GlobalExceptionFilter` (mapping `PermissionDeniedException` → `403`, dll.), `cookieParser()`, `trust proxy`, dan `@Public()` pada `HealthController` akan dikerjakan pada **Stage 3C.2-E.3 & E.4**.
- **Pre-Existing Frozen Stage 2.2 Technical Debt (E4)**: Dua file-count assertion mismatch pada test frozen Stage 2.2 (`core-ports.test.ts:115` 24 vs 25; `identity-access.application.test.ts:876` 47 vs 51) tetap tidak diubah dan tidak terdampak oleh Stage 3C.2-E.2 (0 file ditambahkan ke `src/application/` atau `src/modules/*/application/`).

---

## 14. Pernyataan Frozen Layers

Konfirmasi: **ZERO perubahan** pada Domain, Core Ports, Application Use Cases Stage 2.2, Stage 3B Infrastructure, Stage 3C.2-A/B/C/D, Stage 3C.2-E.1, Prisma schema, SQL migrations, `.env`, maupun frozen tests.

## 15. Pernyataan Database Safety

Konfirmasi: **ZERO** operasi database destruktif (`migrate reset`, `DROP`, `TRUNCATE`, atau penghapusan data produksi/dev).

## 16. Pernyataan Git Safety

Konfirmasi: **ZERO** `git commit` atau `git push` dilakukan.

---

**Final Status: `READY FOR PROJECT OWNER REVIEW`**

*(Proses berhenti di sini menunggu review & otorisasi eksplisit Project Owner sebelum memulai Stage 3C.2-E.3 atau E.4.)*
