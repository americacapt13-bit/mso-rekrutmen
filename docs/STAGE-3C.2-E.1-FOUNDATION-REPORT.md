# Stage 3C.2-E.1 — HTTP Presentation Foundation Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Stage 3C.2-E.1 — Dependencies, Foundation Types, Access Decorators, Request Decorators & `ApiResponseHelper`  
**Date:** 2026-11-20  
**Final Status:** `READY FOR PROJECT OWNER REVIEW`

---

## 1. Executive Summary

Stage 3C.2-E.1 telah mengimplementasikan fondasi HTTP Presentation Layer untuk autentikasi dan authorization pada `@repo/api` secara terbatas sesuai otorisasi Project Owner:
- Pemasangan dependensi yang disetujui pada **AUTH-02** (`cookie-parser`, `zod`, dan `@types/cookie-parser`) tanpa upgrade massal.
- Pembuatan kontrak tipe request (`AuthenticatedRequest`, `AuthSource`, `RequestMetadataContext`), konstanta autentikasi/cookie/CSRF, access metadata decorators (`@Public`, `@AuthenticatedOnly`, `@RequirePermissions`, `@RequireAnyPermission`, `@RequireCookieCsrf`), request parameter decorators (`@CurrentActor`, `@RequestMetadata`), `ApiResponseHelper` (`ok`, `created`, `paginated`), dan barrel export `src/common/http/index.ts`.
- Seluruh 10 unit test E.1, `pnpm typecheck` (7/7), `pnpm lint` (7/7), `pnpm --filter @repo/api build`, dan PostgreSQL integration suite (33/33) berstatus **PASS**.
- Tidak ada security guard, `ActorContextBuilderService`, validation pipe, exception filter, controller, maupun perubahan `main.ts` / `app.module.ts` / `HealthController` yang diimplementasikan pada tahap ini.

---

## 2. Dependencies yang Ditambahkan

Baseline environment: Node.js `v24.22.2`, `pnpm 12.11.2`.

| Package | Jenis | Versi di `apps/api/package.json` | Otorisasi |
| :--- | :--- | :---: | :---: |
| `cookie-parser` | `dependencies` | `^1.4.7` | AUTH-02 |
| `zod` | `dependencies` | `^4.6.7` | AUTH-02 |
| `@types/cookie-parser` | `devDependencies` | `^1.4.10` | AUTH-02 |

- Tidak ada upgrade massal dan tidak ada perubahan versi dependensi eksisting.
- Tidak ada library CSRF tambahan yang dipasang.
- `pnpm-lock.yaml` diperbarui melalui `pnpm --filter @repo/api add`.

---

## 3. File Baru & File yang Dimodifikasi

### File Baru
1. [`apps/api/src/common/http/types/authenticated-request.interface.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/types/authenticated-request.interface.ts)
2. [`apps/api/src/common/http/constants/http-auth.constants.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/constants/http-auth.constants.ts)
3. [`apps/api/src/common/http/decorators/access.decorators.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/decorators/access.decorators.ts)
4. [`apps/api/src/common/http/decorators/request.decorators.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/decorators/request.decorators.ts)
5. [`apps/api/src/common/http/helpers/api-response.helper.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/helpers/api-response.helper.ts)
6. [`apps/api/src/common/http/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/index.ts)
7. [`apps/api/test/presentation/http-foundation.unit.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/presentation/http-foundation.unit.test.ts)
8. [`docs/STAGE-3C.2-E.1-FOUNDATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-E.1-FOUNDATION-REPORT.md)

### File Dimodifikasi
1. [`apps/api/package.json`](file:///d:/laragon/www/mso-rektrutmen/apps/api/package.json) (penambahan `cookie-parser`, `zod`, `@types/cookie-parser` saja)
2. [`pnpm-lock.yaml`](file:///d:/laragon/www/mso-rektrutmen/pnpm-lock.yaml) (diperbarui otomatis oleh `pnpm`)

---

## 4. Penjelasan Implementasi Setiap Komponen

1. **`AuthenticatedRequest` (`authenticated-request.interface.ts`)**:
   - Memperluas Express `Request` dengan `actor?: ActorContext` (diimpor langsung dari `../../../application/ports` tanpa duplikasi), `authSource?: 'cookie' | 'bearer'`, dan `cookies: Record<string, string | undefined>` tanpa `any` dan tanpa mengubah global Express declaration.
   - Mendefinisikan `RequestMetadataContext` (`{ readonly ipAddress: string | null; readonly userAgent: string | null }`) sesuai kebutuhan command DTO Application Layer.
2. **HTTP Authentication Constants (`http-auth.constants.ts`)**:
   - Metadata keys namespaced tanpa tabrakan: `IS_PUBLIC_KEY`, `AUTHENTICATED_ONLY_KEY`, `REQUIRE_PERMISSIONS_KEY`, `REQUIRE_ANY_PERMISSION_KEY`, `COOKIE_CSRF_REQUIRED_KEY`.
   - Cookie names: `ACCESS_TOKEN_COOKIE_NAME` (`'access_token'`), `REFRESH_TOKEN_COOKIE_NAME` (`'refresh_token'`).
   - CSRF headers: `CSRF_ORIGIN_HEADER` (`'Origin'`), `CSRF_REQUESTED_WITH_HEADER` (`'X-Requested-With'`), `CSRF_REQUESTED_WITH_VALUE` (`'XMLHttpRequest'`).
3. **Access Decorators (`access.decorators.ts`)**:
   - `@Public()`, `@AuthenticatedOnly()`, `@RequirePermissions(...permissions)` (ALL), `@RequireAnyPermission(...permissions)` (ANY), dan `@RequireCookieCsrf()` (metadata-only).
   - Menggunakan NestJS `SetMetadata` (kompatibel pada class dan method).
   - Memvalidasi setiap permission key terhadap format kanonis `resource.action` (`^[a-z0-9_-]+\.[a-z0-9_-]+$`), menolak array kosong / whitespace / format invalid, serta melakukan normalisasi lowercase + deduplikasi menggunakan `Set` semantics (`Object.freeze(Array.from(uniquePermissions))`).
4. **Request Decorators (`request.decorators.ts`)**:
   - `@CurrentActor()` (`extractCurrentActor`): mengembalikan referensi `req.actor` secara langsung tanpa membangun atau memverifikasi sendiri; **fail-closed** melempar `UnauthorizedException` bila `req.actor` tidak tersedia.
   - `@RequestMetadata()` (`extractRequestMetadata`): mengekstrak `ipAddress` (`req.ip`) dan `userAgent` (`req.headers['user-agent']`) dengan normalisasi trim → `null` bila kosong/tidak ada; tidak pernah digunakan sebagai trusted identity.
5. **`ApiResponseHelper` (`api-response.helper.ts`)**:
   - Menggunakan kontrak aktual `ApiResponse<T>`, `PaginatedResponse<T>`, dan `PaginationMeta` dari `@repo/shared-types` tanpa mengubah paket shared-types dan tanpa mengarang field tambahan.
   - Menyediakan `ok()`, `created()`, dan `paginated()` dengan perhitungan `totalPages`, `hasNextPage`, dan `hasPreviousPage` yang aman untuk batas halaman termasuk `total = 0`.
6. **Barrel Export (`src/common/http/index.ts`)**:
   - Hanya mengekspor 5 file E.1 yang telah dibuat.

---

## 5. Keputusan Desain yang Dipatuhi

- **E1 (CSRF)**: Konstanta header `Origin` dan `X-Requested-With: XMLHttpRequest` disediakan; zero double-submit CSRF cookie atau library CSRF lain.
- **E2 (Refresh Endpoint)**: `@RequireCookieCsrf()` diimplementasikan murni sebagai metadata decorator tanpa logika validasi, token, cookie, maupun controller.
- **E3 (User Status Error)**: Tidak mengimplementasikan exception mapping di E.1 (disiapkan untuk E.3).
- **E4 (Frozen Tests)**: `core-ports.test.ts` dan `identity-access.application.test.ts` tidak disentuh sama sekali.

---

## 6. Unit Test Results (Stage 3C.2-E.1)

Command:
```powershell
pnpm --filter @repo/api exec tsx --test test/presentation/http-foundation.unit.test.ts
```

Hasil aktual:
- **10/10 PASS** (5 suites, 0 FAIL, 0 SKIP, duration `1594ms`).
- Mencakup: keunikan metadata keys, konstanta cookie/CSRF, assignability `AuthenticatedRequest` ke Express `Request`, `@Public`/`@AuthenticatedOnly`/`@RequireCookieCsrf` pada class & method, `@RequirePermissions`/`@RequireAnyPermission` dengan Set deduplication & penolakan input kosong/invalid, `@CurrentActor` (pass & fail-closed `UnauthorizedException`), `@RequestMetadata` (valid/blank/missing), dan `ApiResponseHelper` (`ok`, `created`, `paginated` termasuk boundary `total = 0`).

---

## 7. Typecheck, Lint & Build Results

| Check | Command | Status | Detail |
| :--- | :--- | :---: | :--- |
| Typecheck | `pnpm typecheck` | **PASS** | 7/7 workspace projects (exit code 0) |
| Lint | `pnpm lint` | **PASS** | 7/7 workspace projects (exit code 0, 0 errors, 0 warnings) |
| API Build | `pnpm --filter @repo/api build` | **PASS** | `nest build` exit code 0 |

---

## 8. Regression Test Results

Masing-masing command dilaporkan secara terpisah (tanpa penjumlahan lintas suite):

| Suite | Command | Status | Hasil Aktual |
| :--- | :--- | :---: | :--- |
| PostgreSQL Integration Gabungan | `pnpm --filter @repo/api exec tsx --test test/integration/auth-use-cases-postgresql.integration.test.ts test/integration/user-session-postgresql.integration.test.ts test/integration/postgresql-integration.test.ts` | **PASS** | **33/33 PASS** (0 FAIL, 0 SKIP) |
| Unit + Contract + DI + `user-sessions-schema` Glob | `pnpm --filter @repo/api exec tsx --test test/domain/*.test.ts test/application/*.test.ts test/infrastructure/*.test.ts test/database/user-sessions-schema.test.ts` | **220/222 PASS** | **220 PASS / 2 pre-existing FAIL / 0 SKIP** (tidak ada failure baru dari E.1) |

---

## 9. Frozen Layer Protection Audit

- **Zero perubahan** pada Domain, Core Ports, Application Use Cases, Stage 3B Infrastructure, Stage 3C.2-A/B/C/D, `@repo/shared-types`, Prisma schema, SQL migrations, database, `.env`, dan frozen Stage 2.2 tests.

---

## 10. Scope Audit

- Tidak ada guard (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`), `ActorContextBuilderService`, `ZodValidationPipe`, `GlobalExceptionFilter`, middleware, maupun controller (`AuthController`) yang dibuat.
- Tidak ada perubahan pada `main.ts`, `app.module.ts`, maupun `health.controller.ts`.
- Tidak ada operasi database destruktif dan tidak ada Git commit/push.
- Stage 3C.2-E.2, E.3, E.4, dan 3C.2-F **belum dimulai**.

---

## 11. Known Issues & Technical Debt

Dua pre-existing file-count assertion mismatch dari frozen Stage 2.2 pada regression glob tetap tidak diubah sesuai keputusan **E4**:
1. [`apps/api/test/application/core-ports.test.ts:115`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/core-ports.test.ts#L115): expected `24` port files, actual `25` (1 file aditif Stage 3C.2-D: `user-credential.repository.port.ts`).
2. [`apps/api/test/application/identity-access.application.test.ts:876`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/identity-access.application.test.ts#L876): expected `47` Application Layer files, actual `51` (4 file aditif Stage 3C.2-D).

Stage 3C.2-E.1 tidak menambah file apa pun di `src/application/` maupun `src/modules/*/application/`.

---

## 12. Final Status

**`READY FOR PROJECT OWNER REVIEW`**

*(Proses berhenti di sini menunggu review & otorisasi eksplisit Project Owner sebelum memulai Stage 3C.2-E.2.)*
