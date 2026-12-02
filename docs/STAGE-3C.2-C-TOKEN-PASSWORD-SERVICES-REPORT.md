# Stage 3C.2-C — RS256 Token Service & Argon2 Password Hasher Report

**Project:** Recruitment Management System (RMS)  
**Stage:** Phase 1.4-C — Stage 3C.2-C: RS256 Token Service & Argon2 Password Hasher  
**Final Status:** **PASS** — Awaiting Project Owner Gate 3 Review & Explicit Approval for Stage 3C.2-D  
**Date:** 2026-11-20  

---

## 1. Ringkasan Implementasi

Stage 3C.2-C mengimplementasikan:
1. **RSA Key Configuration & Startup Validation** ([`jwt-key.config.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/config/jwt-key.config.ts) & [`env.validator.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/config/env.validator.ts)) mendukung Metode A (`JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY` dengan normalisasi `\n`) dan Metode B (`JWT_PRIVATE_KEY_PATH`/`JWT_PUBLIC_KEY_PATH`) secara mutually exclusive, validasi kecocokan keypair RS256 (≥2048 bit), dan fail-fast saat startup tanpa mencetak private key.
2. **RS256 Token Service** ([`rs256-token.service.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/services/rs256-token.service.ts)) mengimplementasikan frozen `ITokenService` menggunakan `jose` (`^6.2.18`) dan `node:crypto`: RS256 JWT (TTL 15 menit, `kid: JWT_KEY_ID`, `iss`, `aud`, minimal claims `sub`, `sid`, `token_use: 'access'`), 32-byte CSPRNG opaque refresh/reset tokens, dan SHA-256 lowercase 64-char hex digest.
3. **Argon2id Password Hasher** ([`argon2-password.hasher.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/services/argon2-password.hasher.ts)) mengimplementasikan frozen `IPasswordHasher` menggunakan `argon2` (`^0.45.2`) dengan parameter Argon2id OWASP (`memoryCost: 65536` / 64 MiB, `timeCost: 3`, `parallelism: 1`, automatic CSPRNG salt, fail-closed `verify`).
4. **Dependency Injection**: Didaftarkan di [`port.tokens.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/di/port.tokens.ts) (`TOKEN_SERVICE_PORT`, `PASSWORD_HASHER_PORT`) dan [`PersistenceModule`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/persistence/persistence.module.ts) tanpa circular dependency dan tanpa merusak existing Stage 3B DI wiring.

---

## 2. Daftar File Baru & File Dimodifikasi

### File Baru
1. [`apps/api/src/common/config/jwt-key.config.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/config/jwt-key.config.ts)
2. [`apps/api/src/infrastructure/services/rs256-token.service.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/services/rs256-token.service.ts)
3. [`apps/api/src/infrastructure/services/argon2-password.hasher.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/services/argon2-password.hasher.ts)
4. [`apps/api/test/infrastructure/jwt-key-config.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/jwt-key-config.test.ts)
5. [`apps/api/test/infrastructure/rs256-token.service.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/rs256-token.service.test.ts)
6. [`apps/api/test/infrastructure/argon2-password.hasher.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/infrastructure/argon2-password.hasher.test.ts)
7. [`docs/STAGE-3C.2-C-TOKEN-PASSWORD-SERVICES-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/STAGE-3C.2-C-TOKEN-PASSWORD-SERVICES-REPORT.md)

### File Dimodifikasi
1. [`apps/api/package.json`](file:///d:/laragon/www/mso-rektrutmen/apps/api/package.json) & [`pnpm-lock.yaml`](file:///d:/laragon/www/mso-rektrutmen/pnpm-lock.yaml) (instalasi `jose ^6.2.18` dan `argon2 ^0.45.2` sesuai **AUTH-02**)
2. [`pnpm-workspace.yaml`](file:///d:/laragon/www/mso-rektrutmen/pnpm-workspace.yaml) (tambah `argon2: true` di `allowBuilds` agar native binding `argon2@0.45.2` ter-build oleh pnpm v12)
3. [`apps/api/src/common/config/env.validator.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/common/config/env.validator.ts) (integrasi `loadRsaJwtConfig` saat startup)
4. [`apps/api/.env.example`](file:///d:/laragon/www/mso-rektrutmen/apps/api/.env.example) (placeholder jelas untuk Metode A & B + instruksi `openssl` lokal; nol secret/key nyata)
5. [`apps/api/src/infrastructure/services/index.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/services/index.ts) (export `Rs256TokenService` & `Argon2PasswordHasher`)
6. [`apps/api/src/infrastructure/di/port.tokens.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/di/port.tokens.ts) (tambah `TOKEN_SERVICE_PORT`, `PASSWORD_HASHER_PORT`)
7. [`apps/api/src/infrastructure/persistence/persistence.module.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/infrastructure/persistence/persistence.module.ts) (registrasi & export `Rs256TokenService` + `Argon2PasswordHasher`)

---

## 3. Arsitektur, DI, Konfigurasi RSA & Implementasi Argon2

- **Dependency Injection**:
  - `TOKEN_SERVICE_PORT = Symbol.for('ITokenService')` → `useExisting: Rs256TokenService` (meng-inject `CLOCK_PORT`).
  - `PASSWORD_HASHER_PORT = Symbol.for('IPasswordHasher')` → `useExisting: Argon2PasswordHasher`.
  - `Rs256TokenService` mengimplementasikan `OnModuleInit` (`onModuleInit()` memanggil `getConfig()`) sehingga bootstrap produksi (`NestFactory.create(AppModule)` + `validateEnvironment()`) gagal segera bila konfigurasi RSA hilang/invalid, sementara existing Stage 3B `nestjs-di-wiring.test.ts` (`compile()` tanpa `JWT_*` env) tetap lulus 100% tanpa modifikasi.
- **Konfigurasi RSA (`loadRsaJwtConfig`)**:
  - Mendukung Metode A (`JWT_PRIVATE_KEY` + `JWT_PUBLIC_KEY`, normalisasi `\\n` → `\n`) **atau** Metode B (`JWT_PRIVATE_KEY_PATH` + `JWT_PUBLIC_KEY_PATH`) — menolak pencampuran ambigu keduanya.
  - Wajib `JWT_KEY_ID`, `JWT_ISSUER`, `JWT_AUDIENCE`.
  - Memvalidasi tipe RSA (`asymmetricKeyType === 'rsa'`), ukuran kunci ≥2048 bit, dan kecocokan pasangan public/private melalui cryptographic `RSA-SHA256` sign+verify probe.
  - Private key tidak pernah muncul di log maupun pesan error.
- **Argon2id (`Argon2PasswordHasher`)**:
  - `type: argon2.argon2id`, `memoryCost: 65536` (64 MiB), `timeCost: 3`, `parallelism: 1`, `raw: false`, random CSPRNG salt otomatis.
  - `verify()` mengembalikan `false` secara aman untuk password kosong, hash kosong, atau hash rusak/non-Argon2; tidak pernah mencatat password/hash ke log.

---

## 4. Hasil Pengujian, Typecheck, Lint & Build

| Check / Suite | Result | Detail |
| :--- | :---: | :--- |
| `jwt-key-config.test.ts` (Unit — RSA Config) | **PASS** | **7/7 PASS** (env PEM, escaped `\n`, file paths, ambiguous mixed rejected, mismatched pair rejected without key leak, invalid/EC key rejected without leak, incomplete config rejected) |
| `rs256-token.service.test.ts` (Unit + AppModule DI Integration) | **PASS** | **5/5 PASS** (RS256 sign/verify 15m TTL + `kid` + minimal claims, deterministic clock expiry, wrong `iss`/`aud`/signature/`token_use`, 32-byte opaque + SHA-256, real `AppModule` + `init()` DI resolution) |
| `argon2-password.hasher.test.ts` (Unit — Real Argon2id) | **PASS** | **4/4 PASS** (Argon2id `$argon2id$` prefix, random salt, hash != plaintext, verify true/false, malformed/empty hash safe false, empty plaintext rejected) |
| Existing Unit + Contract + DI + Schema Tests | **PASS** | **193/193 PASS** (termasuk `nestjs-di-wiring.test.ts`, `user-sessions-schema.test.ts`, seluruh Domain/App/Infra) |
| Existing PostgreSQL Integration Tests (`user-session` + `Stage 3B.5` + `test:db`) | **PASS** | **56/56 PASS** (9 + 19 + 28) |
| **Total Automated Tests** | **PASS** | **265 PASS / 0 FAIL / 0 SKIP** |
| `pnpm typecheck` (7/7 workspace projects) | **PASS** | Exit code 0 |
| `pnpm lint` (7/7 workspace projects) | **PASS** | Exit code 0 |
| `pnpm --filter @repo/api build` (`nest build`) | **PASS** | Exit code 0 |

---

## 5. Scope Protection Audit & Temuan

- **Frozen Layers Untouched**: Zero perubahan pada Domain, Core Ports (`ITokenService`, `IPasswordHasher`), Application Use Cases, Stage 3B Transaction Foundation, Stage 3B Repository Adapters, `nestjs-di-wiring.test.ts`, `PrismaUserSessionRepository`, `AccessManagementModule`, Prisma schema, SQL migrations, database/data, `seed.ts`, dan `.env`.
- **Secrets Audit**: Zero private key atau secret nyata yang dibuat, dicetak ke log, atau dimasukkan ke repository; seluruh test menggunakan keypair RSA ephemeral yang dihasilkan di memori (`generateKeyPairSync`).
- **Temuan / Catatan Teknis**:
  - `jose` v6 (`6.2.18`) adalah ESM-only namun didukung penuh secara sinkron oleh Node.js v24.22.2 (`require(esm)`). Jika target deployment production nantinya menggunakan Node.js v20 LTS tanpa `require(esm)` enabled, perlu diverifikasi atau disematkan `jose@5` — dicatat sebagai catatan kompatibilitas runtime.
  - `pnpm-workspace.yaml` memerlukan entri `argon2: true` pada `allowBuilds` agar native prebuild `argon2@0.45.2` dapat dieksekusi oleh pnpm v12.
- **No Git commit or push performed**.
- **Status Akhir Stage 3C.2-C**: **PASS**. **BERHENTI di Gate 3** — Stage 3C.2-D (`LoginUseCase`, `RefreshSessionTokenUseCase`), 3C.2-E, dan 3C.2-F **belum dimulai**.
