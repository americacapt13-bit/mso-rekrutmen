# Phase 1.4-C Stage 2.1 Review Correction Report

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-C / Stage 2.1 — Identity & Access Application Use Cases (Review Correction)  
**Tanggal:** 17 November 2026  
**Implementer:** Senior Software Architect, Clean Architecture Specialist  
**Status:** **CORRECTIONS COMPLETED — WAITING FOR PROJECT OWNER REVIEW**  

---

## 1. Ringkasan Empat Temuan yang Diperbaiki

1. **Menu Tanpa Permission Mapping (`FakeMenuRepository` & `GetCurrentUserUseCase` Test)**:
   - *Masalah*: Pada `FakeMenuRepository.findAccessibleMenus`, evaluasi `requiredPermissionKeys.some(...)` menghasilkan `false` ketika array kosong (`[]`), sehingga menu aktif dan visible yang tidak memiliki pemetaan permission ikut tersembunyi.
   - *Perbaikan*: Diperbaiki menjadi `m.requiredPermissionKeys.length === 0 || m.requiredPermissionKeys.some((req) => keySet.has(req))` sesuai RBAC SSOT, serta ditambahkan unit test yang membuktikan authenticated user (bahkan dengan 0 permission) dapat mengakses menu aktif & visible tanpa permission mapping, sementara menu `isVisible: false` atau ber-permission tetap tersaring.
2. **AST Dependency Purity & `Buffer` Detection Menyeluruh (`identity-access.application.test.ts`)**:
   - *Perbaikan*: Memperluas pemeriksaan AST berbasis TypeScript Compiler API secara rekursif ke seluruh direktori Application Layer (`apps/api/src/application/` dan seluruh `apps/api/src/modules/*/application/`) dengan verifikasi **eksplisit terhadap 30 file Application Layer wajib** (23 file Core Ports Stage 1 + 7 file Identity & Access Application Layer Stage 2.1), menggantikan pengecekan minimum count `>= 25`.
   - Cakupan AST mencakup:
     - `ImportDeclaration`, `ExportDeclaration`, `ImportTypeNode`, `ImportEqualsDeclaration`
     - Dynamic `import()` dan CommonJS `require()` via `CallExpression`
     - **Deteksi Lengkap Node.js `Buffer` (Value & Type Reference)**: Mendeteksi seluruh referensi `Buffer` baik sebagai nilai maupun tipe (`Buffer.from()`, `new Buffer()`, `instanceof Buffer`, `globalThis.Buffer`, `type X = Buffer`, destructuring `const { Buffer } = globalThis` / `const { Buffer: AliasedBuf } = global`, computed property `globalThis['Buffer']` / `globalThis["Buffer"]`, serta import `buffer`/`node:buffer`), sekaligus menghindari *false positive* pada nama properti/variabel/parameter/destructuring objek lokal (terbukti dengan AST fixture test 13 expected violations & 0 false positives).
   - Memverifikasi **0 pelanggaran** terhadap `@prisma/*`, `@nestjs/*`, database drivers, Node.js built-ins, `Infrastructure`, `Presentation`, maupun `Buffer`.
3. **Effective Permissions Strictly from Backend Permission Repository (`get-current-user.use-case.ts`)**:
   - *Masalah*: Sebelumnya `GetCurrentUserUseCase` menggabungkan `assignment.getEffectivePermissionKeys()` (yang berasal dari properti `Role.permissions`) dengan hasil `IPermissionRepository.findByRoleIds()`, sehingga berpotensi mempertahankan permission lama (*stale*) apabila objek `Role` membawa cache permission yang sudah dicabut di repository.
   - *Perbaikan*: Menghapus penggabungan dari objek `Role` dan menghitung union *effective permissions* **murni** dari `IPermissionRepository.findByRoleIds()` hanya untuk `activeRoles`. Ditambahkan unit test khusus yang membuktikan permission dari role nonaktif (`isActive: false`) dikecualikan dan permission lama (*stale*) pada objek `Role` diabaikan saat permission role berubah.
4. **Transaction Rollback Verification (`FakeUnitOfWork` & `FakeUserSessionRepository`)**:
   - *Perbaikan*: Memperkuat `FakeUnitOfWork` dan `FakeUserSessionRepository` agar mutasi di dalam transaksi (`create`, `update`, `revokeSession`, `revokeTokenFamily`, `revokeAllUserSessions`) ditahan pada callback staging transaksi (`FakeTxContext.commitCallbacks`) dan hanya diterapkan ke store saat commit. Apabila terjadi error di tengah transaksi, callback dibuang (rollback) dan store tetap utuh. Ditambahkan unit test pada `LogoutCurrentSessionUseCase` yang membuktikan sesi tetap tidak dicabut (*unrevoked*) apabila `ISecurityEventLogRepository.append` gagal di tengah transaksi.

---

## 2. Daftar File yang Berubah dan Alasan Perubahan

| No | File | Tipe | Alasan Perubahan |
|:--:|---|---|---|
| 1 | [`apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/src/modules/identity-access/application/use-cases/get-current-user.use-case.ts) | **Diperbarui** | Menghapus penggabungan `assignment.getEffectivePermissionKeys()` agar effective permissions dihitung murni dari `IPermissionRepository.findByRoleIds()` untuk active roles saja (mencegah stale permissions). |
| 2 | [`apps/api/test/application/identity-access.application.test.ts`](file:///d:/laragon/www/mso-rektrutmen/apps/api/test/application/identity-access.application.test.ts) | **Diperbarui** | Memperbaiki `FakeMenuRepository` untuk menu tanpa permission mapping, memperluas AST dependency audit ke seluruh bentuk AST dan direktori Application Layer, memperkuat `FakeUnitOfWork`/`FakeUserSessionRepository` untuk rollback staging state, serta menambahkan 3 unit tests baru. |
| 3 | [`docs/reports/PHASE-1.4-C-STAGE-2.1-REVIEW-CORRECTION-REPORT.md`](file:///d:/laragon/www/mso-rektrutmen/docs/reports/PHASE-1.4-C-STAGE-2.1-REVIEW-CORRECTION-REPORT.md) | **Baru dibuat** | Laporan dokumentasi perbaikan review Stage 2.1. |

---

## 3. Hasil Pengujian, Typecheck, Lint, dan Build Aktual

| Pemeriksaan | Perintah Eksekusi | Hasil Aktual | Status |
|---|---|---|:---:|
| **Application & Domain Tests** | `pnpm --filter @repo/api exec tsx --test test/application/*.test.ts test/domain/*.test.ts` | **110 PASS / 0 FAIL across 43 suites** (1407.25 ms)<br>*(15 Identity & Access Application tests, 7 Core Ports tests, 88 Domain + AST tests)* | ✅ Lolos |
| **Monorepo Static Typecheck** | `pnpm typecheck` | `Scope: 7 of 8 workspace projects` (**CODE 0**, 5 proyek TS lolos `tsc --noEmit`) | ✅ Lolos |
| **Monorepo Lint** | `pnpm lint` | **CODE 0** (0 errors, 0 warnings di seluruh monorepo) | ✅ Lolos |
| **API NestJS Build** | `pnpm --filter @repo/api build` | `nest build` selesai tanpa error (**CODE 0**) | ✅ Lolos |

---

## 4. Konfirmasi Batasan Ketat

- **Domain Layer Phase 1.4-A**: Tidak diubah.
- **Core Ports Stage 1 (`apps/api/src/application/ports/`)**: Tidak diubah.
- **Prisma Schema / Migrations / Seed / Database**: Tidak diubah dan tidak di-reset.
- **Empat Use Case Tertunda (`Login`, `RefreshSessionToken`, `ResetPasswordWithToken`, `ChangePassword`)**: Tidak diimplementasikan.
- **Stage 2.2 (Access Management)**: Belum dimulai.
- **Dependencies & Git**: Tidak ada penambahan dependencies dan tidak ada perintah `git commit` / `git push`.

---

```
WAITING FOR PROJECT OWNER APPROVAL
```
