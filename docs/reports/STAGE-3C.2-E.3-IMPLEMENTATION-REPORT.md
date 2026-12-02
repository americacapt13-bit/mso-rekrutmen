# Stage 3C.2-E.3 — `ZodValidationPipe` & `GlobalExceptionFilter` Implementation Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Stage 3C.2-E.3 — HTTP Validation Pipe & Global Exception Filter  
**Date:** 2026-11-23  
**Final Status:** `CORRECTIONS IMPLEMENTED — WAITING FOR PROJECT OWNER REVIEW`

---

## 1. Objective

Mengimplementasikan dua komponen inti HTTP Presentation Layer pada `@repo/api` sebagai kelanjutan dari Stage 3C.2-E.1 dan E.2 (APPROVED & CLOSED):
1. **`ZodValidationPipe`**: Validasi input HTTP berbasis Zod (`zod ^4.6.7`) dengan struktur field-level validation error konsisten (HTTP `400`).
2. **`GlobalExceptionFilter`**: Pemetaan terpusat seluruh Domain, Application, Infrastructure, Zod, NestJS `HttpException`, dan unexpected/non-Error exceptions ke kontrak `@repo/shared-types` `ApiErrorResponse` tanpa kebocoran stack trace, SQL, password, token, maupun detail internal.
3. Unit tests menyeluruh untuk kedua komponen tanpa mengubah frozen layers maupun wiring global (`main.ts` / `app.module.ts` tetap di Stage E.4).

---

## 2. Pre-Implementation Audit Findings

Audit langsung terhadap seluruh exception aktual di repository menghasilkan temuan:
- **Response Envelope Eksisting (`packages/shared-types/src/api.ts`)**: `ApiErrorResponse` sudah tersedia (`{ success: false, statusCode, message, error, errors?: Record<string, string[]>, timestamp, path? }`) — tidak perlu format response baru.
- **Exception Hierarchy Aktual**:
  - `DomainException` (`common/domain/exceptions/domain.exception.ts`) dan seluruh subclass di 6 modul (`identity-access`, `access-management`, `application`, `candidate`, `evaluation`, `interview`, `vacancy`).
  - `ApplicationException` (`application/ports/common/application.exception.ts`), `InvalidRevocationReasonException` (`identity-access/application`), serta 4 exception `access-management/application`.
  - Infrastructure exceptions (`InvalidAccessTokenException`, `InfrastructureLockNotAvailableException`, `InfrastructureTransientDatabaseException`, `InvalidTransactionContextException`).
  - NestJS `HttpException` yang dilempar oleh E.1/E.2 (`AccessTokenAuthGuard`, `CsrfOriginGuard`, `PermissionsGuard`, `CurrentActor`) dan `HealthController` (`503`).
- **Tidak ada exception baru yang dibuat** — `ZodValidationPipe` melempar standar NestJS `BadRequestException` dengan payload `{ code: 'VALIDATION_ERROR', message: 'Request validation failed.', errors }`, yang diproses konsisten oleh `GlobalExceptionFilter`.

---

## 3. Files Created / Modified

### File Baru
1. [`apps/api/src/common/http/pipes/zod-validation.pipe.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/pipes/zod-validation.pipe.ts)
2. [`apps/api/src/common/http/pipes/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/pipes/index.ts)
3. [`apps/api/src/common/http/filters/global-exception.filter.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/filters/global-exception.filter.ts)
4. [`apps/api/src/common/http/filters/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/filters/index.ts)
5. [`apps/api/test/presentation/http-pipe-and-filter.unit.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/presentation/http-pipe-and-filter.unit.test.ts)
6. [`docs/reports/STAGE-3C.2-E.3-IMPLEMENTATION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/STAGE-3C.2-E.3-IMPLEMENTATION-REPORT.md)

### File Dimodifikasi
- **0 file eksisting dimodifikasi.** Seluruh file Stage E.1, Stage E.2, `main.ts`, `app.module.ts`, `HealthController`, dan seluruh frozen layers tetap 100% tidak tersentuh.

---

## 4. `ZodValidationPipe` Implementation

- Menerima `ZodType<TOutput>` melalui constructor.
- Mengeksekusi `schema.safeParse(value)` dan mengembalikan `result.data` sehingga nilai hasil transformasi/coercion Zod tetap terjaga.
- Mengekspor helper `formatZodIssues(error: ZodError): Record<string, string[]>` (digunakan bersama oleh `ZodValidationPipe` dan `GlobalExceptionFilter` untuk konsistensi penuh):
  - Memetakan setiap `issue.path` menjadi dot-path (`email`, `items.0.id`, atau `_root` untuk error root seperti `.strict()` unknown key).
  - Menggabungkan multiple issues pada field yang sama ke dalam satu array pesan.
- Melempar `BadRequestException({ code: 'VALIDATION_ERROR', message: 'Request validation failed.', errors })` (HTTP `400`, tanpa stack trace).

---

## 5. Exception Mapping Table

| Kategori | Exception Class | HTTP Status | `error` Code | Catatan Sanitasi / Kontrak |
| :--- | :--- | :---: | :--- | :--- |
| **Zod Validation** | `ZodError` / `ZodValidationPipe` (`BadRequestException`) | `400` | `VALIDATION_ERROR` | Menyertakan `errors: Record<string, string[]>`; tanpa stack trace |
| **Authentication** | `InvalidAccessTokenException` | `401` | `INVALID_ACCESS_TOKEN` | Pesan generik `'Access token is invalid or expired.'` |
| **Authentication** | `InvalidCredentialsException` | `401` | `INVALID_CREDENTIALS` | Pesan generik anti-enumeration |
| **Authentication** | `TokenReuseDetectedException` | `401` | `TOKEN_REUSE_DETECTED` | Mempertahankan semantik reuse detection |
| **Authentication** | `SessionRevokedException` | `401` | `SESSION_REVOKED` | Pesan disanitasi `'Session has been revoked.'` (tidak membocorkan `revokeReason` internal) |
| **Authentication** | `SessionExpiredException` | `401` | `SESSION_EXPIRED` | Pesan aman `'Session has expired.'` |
| **Authentication (E3)** | `UserSuspendedException`, `UserDeactivatedException`, `UserPendingVerificationException`, `UserDeletedException`, `UserNotActiveException` | `401` | `ACCOUNT_UNAVAILABLE` | Sesuai keputusan **E3**: seluruh kegagalan kelayakan akun dipetakan ke `401 ACCOUNT_UNAVAILABLE` |
| **Authorization** | `PermissionDeniedException`, `SystemRoleModificationException` (**PO-05**), `CannotAssignSuperAdminException`, `RoleAssignmentUnauthorizedException`, `StageTransitionUnauthorizedException`, `FeedbackRevisionNotAllowedException`, `CandidateDeletionNotAllowedException`, `DocumentNotAccessibleException` | `403` | `exception.code` | `SystemRoleModificationException` → `403 SYSTEM_ROLE_MODIFICATION_FORBIDDEN` |
| **Not Found** | `EntityNotFoundException` | `404` | `RESOURCE_NOT_FOUND` | Mempertahankan kontrak not found |
| **Conflict** | `DuplicateResourceException`, `RoleInUseException`, `InactiveRoleAssignmentException`, `LastSuperAdminProtectedException`, `IdempotencyPayloadConflictException`, `ApplicationAlreadyActiveException`, `ApplicationCannotBeReappliedException`, `ApplicationTerminalStatusException`, `DuplicateCandidateEmailException`, `FeedbackAlreadySubmittedException`, `InterviewAlreadyCancelledException`, `InterviewAlreadyCompletedException`, `InterviewCannotBeCompletedException`, `VacancyAlreadyClosedException`, `VacancyNotOpenForApplicationException` | `409` | `exception.code` | Conflict bisnis terstruktur |
| **Lock Contention** | `InfrastructureLockNotAvailableException`, `IdempotencyLockTimeoutException` | `409` | `exception.code` | Pesan disanitasi `'Resource is currently locked. Please retry shortly.'` (zero SQLSTATE/SQL) |
| **Domain / App Default** | `DomainException` / `ApplicationException` lain (input/rule violations, mis. `InvalidEmailException`, `InvalidRoleInputException`, `InvalidRevocationReasonException`) | `400` | `exception.code` | Safe default `400` mempertahankan semantik Domain/Application |
| **NestJS `HttpException`** | `HttpException` (4xx preserved; 503 & 500 selalu disanitasi) | `exception.getStatus()` | `payload.code` / `payload.error` / `SERVICE_UNAVAILABLE` / `INTERNAL_SERVER_ERROR` | HTTP `503` dan `500` **tidak pernah** meneruskan `rawResponse.message` ke client |
| **Transient DB** | `InfrastructureTransientDatabaseException` | `503` | `SERVICE_UNAVAILABLE` | Pesan disanitasi tanpa SQL/SQLSTATE |
| **Unexpected / Non-Error** | `InvalidTransactionContextException`, unknown `Error`, Prisma raw errors, non-`Error` (`string`, `object`, `null`, `undefined`) | `500` | `INTERNAL_SERVER_ERROR` | 100% disanitasi: `'An unexpected internal error occurred.'` |

---

## 6. Response Contract

Mengikuti kontrak eksisting `@repo/shared-types` `ApiErrorResponse` secara ketat:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Request validation failed.",
  "error": "VALIDATION_ERROR",
  "errors": {
    "email": ["Invalid email format"]
  },
  "timestamp": "2026-11-23T03:00:00.000Z",
  "path": "/api/v1/auth/login"
}
```

---

## 7. Unit Test Coverage (`http-pipe-and-filter.unit.test.ts`)

- **`ZodValidationPipe` (4 tests)**: valid input + coercion/trim transformation, invalid input + `.strict()` unknown key → HTTP `400 VALIDATION_ERROR` + field-level `errors` + zero stack traces, agregasi multiple validation issues pada field yang sama, serta **hardening regression test** untuk property names khusus (`__proto__`, `constructor`, `prototype`) tanpa `TypeError`, tanpa mutasi prototype (`Object.getPrototypeOf(result) === null`), dan tetap menggabungkan multiple issues.
- **`GlobalExceptionFilter` (5 tests)**: seluruh authentication exceptions (401 + E3 `ACCOUNT_UNAVAILABLE` + sanitasi `SessionRevokedException`), authorization exceptions (403 termasuk PO-05 `SystemRoleModificationException`), not-found (404) / conflict (409 termasuk sanitasi `55P03`) / validation domain & app exceptions (400), NestJS `HttpException` (dari `ZodValidationPipe`, `CsrfOriginGuard`, `AccessTokenAuthGuard`) & raw `ZodError` di luar pipe, serta sanitasi penuh `InfrastructureTransientDatabaseException` (503), **`ServiceUnavailableException` (503) berisi DB connection string / username-password / SQL / Bearer JWT**, unknown `Error`, `InvalidTransactionContextException`, `InternalServerErrorException`, dan non-`Error` (`string`, `object`, `null`, `undefined`) → `500 INTERNAL_SERVER_ERROR`.

---

## 8. Verification Results

| Check / Suite | Command | PASS | FAIL | SKIP | Status |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Stage E.3 Unit Tests | `pnpm --filter @repo/api exec tsx --test test/presentation/http-pipe-and-filter.unit.test.ts` | **9** | **0** | **0** | **PASS** |
| HTTP Presentation Regression (E.1 + E.2) | `pnpm --filter @repo/api exec tsx --test test/presentation/http-security-guards.unit.test.ts test/presentation/http-foundation.unit.test.ts` | **31** *(21 E.2 + 10 E.1)* | **0** | **0** | **PASS** |
| Auth Application Regression | `pnpm --filter @repo/api exec tsx --test test/application/auth-use-cases.application.test.ts` | **13** | **0** | **0** | **PASS** |
| TypeScript Typecheck | `pnpm typecheck` | 7/7 projects | 0 | 0 | **PASS** |
| ESLint | `pnpm lint` | 7/7 projects | 0 | 0 | **PASS** |
| API Production Build | `pnpm --filter @repo/api build` | `nest build` | 0 | 0 | **PASS** |

---

## 8.1 Targeted Corrections Applied (Post-Review)

1. **Sanitize HTTP 503 Exception Message ([`global-exception.filter.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/filters/global-exception.filter.ts))**:
   - `resolveHttpException()` kini **selalu** mengembalikan `{ statusCode: 503, error: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable. Please retry shortly.' }` untuk HTTP `503` dan tidak pernah meneruskan `rawResponse.message` ke client.
   - Regression test memverifikasi `ServiceUnavailableException` dengan DB connection string, kredensial, SQL, dan token/secret tidak membocorkan satu pun substring sensitif.
2. **Harden `formatZodIssues()` Against Special Property Names ([`zod-validation.pipe.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/http/pipes/zod-validation.pipe.ts))**:
   - Pengelompokan kini menggunakan `Map<string, string[]>` dan output dibangun dengan `Object.create(null)` + `Object.defineProperty(...)` sehingga aman terhadap `__proto__`, `constructor`, dan `prototype` tanpa `TypeError` maupun prototype mutation, sambil mempertahankan `Record<string, string[]>`, dot-path, `_root`, dan penggabungan multiple issues.
   - Regression test memverifikasi `__proto__`, `constructor`, dan `prototype` dengan multiple issues, `Object.getPrototypeOf(formatted) === null`, snapshot `Reflect.ownKeys(Object.prototype)` sebelum vs sesudah `formatZodIssues()` identik (`assert.deepStrictEqual`), dan serialisasi JSON bersih.

---

## 9. Pre-Existing Failures (Technical Debt)

- Tidak ada failure baru yang ditimbulkan oleh Stage 3C.2-E.3.
- Dua pre-existing file-count assertion mismatch pada test frozen Stage 2.2 (`core-ports.test.ts:115` 24 vs 25; `identity-access.application.test.ts:876` 47 vs 51) tetap tidak diubah sesuai keputusan **E4** dan tidak terdampak oleh E.3.

---

## 10. Scope Protection Confirmation

- **Zero perubahan** pada Domain, Core Ports, Application Use Cases, Infrastructure, Repository Adapters, Stage 3B, Stage 3C.2-A/B/C/D, Stage E.1, Stage E.2, Prisma schema, SQL migrations, `.env`, `main.ts`, `app.module.ts`, maupun `HealthController`.
- Tidak ada wiring global filter/pipe pada tahap ini.
- Tidak ada operasi database dan tidak ada Git commit/push.

---

## 11. Known Limitations

- `GlobalExceptionFilter` dan `ZodValidationPipe` belum terdaftar secara global di `AppModule` / `main.ts` (bagian dari Stage E.4).
- Structured server-side error logging (logger injection untuk error 5xx tanpa membocorkan secret ke log) dapat ditambahkan secara terkontrol saat wiring E.4 jika dibutuhkan.

---

## 12. Recommendation for Stage 3C.2-E.4

1. Perbarui `main.ts` (`NestExpressApplication`, `trust proxy` `'loopback'`, `cookieParser()`, basic security headers).
2. Daftarkan di `AppModule`: `ActorContextBuilderService`, urutan `APP_GUARD` (1. `AccessTokenAuthGuard`, 2. `CsrfOriginGuard`, 3. `PermissionsGuard`), dan `APP_FILTER` (`GlobalExceptionFilter`).
3. Tambahkan `@Public()` pada `HealthController` dan verifikasi end-to-end dengan native `fetch` bahwa `/api/v1/health/liveness` tetap `200 OK` sementara route protected & error pipeline bekerja sesuai kontrak.

---

**Final Status: `CORRECTIONS IMPLEMENTED — WAITING FOR PROJECT OWNER REVIEW`**
