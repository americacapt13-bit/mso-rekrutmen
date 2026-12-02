# Laporan Targeted Domain Review & Clarification — Phase 1.4-A

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-A — Domain Layer Implementation (Targeted Review & Pre-Approval Audit)  
**Tanggal:** 11 November 2026  
**Auditor:** Senior Software Architect, Clean Architecture Specialist, lightweight DDD Specialist  
**Status:** AUDIT SELESAI — AWAITING PROJECT OWNER FINAL APPROVAL  

---

## 1. Ringkasan Eksekutif

Audit terarah ini dilakukan terhadap hasil implementasi Pure Domain Layer Phase 1.4-A sebelum Project Owner memberikan persetujuan final (*approval*). Evaluasi dilakukan secara independen terhadap enam temuan spesifik dengan mencocokkan kode aktual terhadap Single Source of Truth (SSOT): `docs/DATABASE.md`, `docs/RBAC.md`, dan `docs/PHASE-1.3-DESIGN.md`.

Hasil audit:
1. **FeedbackScore**: Ditemukan metode `isPassing()` dengan hardcoded threshold $\ge 3$. Aturan tersebut telah **dihapus dari Domain Layer** karena threshold kelulusan belum menjadi keputusan bisnis final. Rentang integer 1–5 dan tipe tetap divalidasi ketat.
2. **ApplicationNumber**: Format `APP-YYYYMMDD-XXXXX` tercantum dalam SSOT (`docs/DATABASE.md` dan `docs/PHASE-1.3-DESIGN.md`) sebagai contoh/standar konvensi, namun skema basis data PostgreSQL Phase 1.2-C mendefinisikan kolom sebagai `VARCHAR(50) UNIQUE` tanpa CHECK regex. Mekanisme nomor urut (*sequential counter* vs *random alphanumeric*, serta *daily reset*) dilaporkan sebagai item yang membutuhkan konfirmasi PO untuk Phase 1.4-B.
3. **Role & Permission Management**: Kode telah diperbaiki untuk secara tegas membedakan:
   - *Penghapusan*: System role tidak dapat dihapus (`role.delete()` diblokir).
   - *Penggantian nama/deskripsi*: System role tidak dapat diubah namanya/detailnya (`role.updateDetails()` diblokir).
   - *Penonaktifan*: System role tidak dapat dinonaktifkan (`role.deactivate()` diblokir).
   - *Pengelolaan permission*: Super Admin dapat mengelola, menambah, mencabut, dan menyinkronkan permission pada system role lain (`hr-manager`, `recruiter`, `interviewer`, `management`) maupun custom role via `updatePermissions()`, sementara Super Admin sendiri tidak dapat dicabut hak aksesnya.
   - HR Manager tetap dilarang keras menugaskan atau mencabut role Super Admin.
4. **Vacancy Deadline**: Semantik deadline dicocokkan dengan SSOT. Entitas `JobVacancy` kini mendukung `closingAt` (kolom baseline Phase 1.2-C) secara transparan di samping `applicationDeadlineAt`. Batas waktu diverifikasi menggunakan perbandingan timestamp epoch absolut (`now.getTime() > deadline.getTime()`) yang 100% konsisten antar-timezone. Pengajuan publik, penutupan manual, dan auto-close worker berbagi batas semantik temporal yang identik.
5. **Candidate Email Verification**: Dipastikan bahwa `CandidateIdentity` dan `CandidateProfile` **TIDAK** memuat kewajiban verifikasi email. Kandidat pada MVP adalah Guest Candidate tanpa login/registrasi. Email dinormalisasi via `trim().toLowerCase()` dengan mempertahankan titik (`.`) dan plus addressing (`+tag`) secara utuh.
6. **Super Admin dan Final Hiring Decision**: `ApplicationStageTransitionPolicy` telah diperiksa. HR Manager dikonfirmasi sebagai pengambil keputusan operasional utama pada tahap penawaran dan penerimaan (`OFFER` $\to$ `HIRED`). Super Admin memiliki hak akses administratif sistem berdasarkan RBAC matrix (`applications.update_stage = ✅`), namun custom role diblokir secara mutlak dari tahap `OFFER`/`HIRED`.

---

## 2. Hasil Audit Terarah per Poin

### Poin 1: FeedbackScore

- **Source File yang Diperiksa:**
  - `apps/api/src/modules/evaluation/domain/value-objects/feedback-score.vo.ts`
  - `apps/api/test/domain/evaluation.domain.test.ts`
- **Referensi SSOT:**
  - `docs/DATABASE.md` (tabel `interview_feedback`: kolom `score INTEGER NOT NULL`, check constraint `chk_interview_feedback_score_range` $1 \le \text{score} \le 5$).
  - `docs/PHASE-1.3-DESIGN.md` (Evaluasi interviewer bersifat advisory, skala integer 1–5).
- **Temuan:**
  Pada implementasi awal, terdapat metode `public isPassing(): boolean { return this.value >= 3; }`. Batasan $\ge 3$ ini merupakan asumsi dan **belum disetujui** sebagai aturan kelulusan bisnis formal oleh Project Owner. Keputusan kelulusan merupakan wewenang human reviewer (HR Manager / Hiring Committee) dan bukan evaluasi biner otomatis di Value Object.
- **Tindakan Koreksi Kode:**
  - Menghapus metode `isPassing()` dari `FeedbackScore`.
  - Mempertahankan validasi rentang integer $[1, 5]$ dan penolakan terhadap nilai non-integer / di luar rentang.
  - Memperbarui unit test pada `evaluation.domain.test.ts` untuk menghapus pengujian `isPassing()`.

---

### Poin 2: ApplicationNumber

- **Source File yang Diperiksa:**
  - `apps/api/src/modules/application/domain/value-objects/application-number.vo.ts`
  - `apps/api/prisma/schema.prisma` (`model JobApplication`)
- **Referensi SSOT:**
  - `docs/DATABASE.md` baris 275:
    `- application_number VARCHAR(50) UNIQUE (format terstandar, e.g. APP-YYYYMMDD-XXXXX)`
  - `docs/DATABASE.md` baris 683:
    `1. Buat record baru di job_applications dengan UUID baru dan format application_number unik (APP-YYYYMMDD-XXXXX).`
  - `docs/PHASE-1.3-DESIGN.md` baris 308:
    `- Buat record baru job_applications dengan format nomor unik APP-YYYYMMDD-XXXXX.`
- **Temuan:**
  1. Format string `APP-YYYYMMDD-XXXXX` memang tercantum di dalam dokumentasi SSOT, namun dicantumkan dengan label "format terstandar, e.g. APP-YYYYMMDD-XXXXX" (sebagai contoh / konvensi penamaan).
  2. Pada skema database PostgreSQL Phase 1.2-C (FROZEN), kolom `application_number` bertipe `VARCHAR(50)` dengan `UNIQUE INDEX`, **tanpa CHECK constraint regex** di tingkat database.
  3. Domain Value Object saat ini memvalidasi regex `^APP-\d{8}-[A-Z0-9]{5}$`.
- **Status Keputusan Project Owner:**
  Format `APP-YYYYMMDD-XXXXX` valid sebagai konvensi domain MVP. Namun, detail teknis generator nomor urut pada Phase 1.4-B membutuhkan arahan PO:
  - Apakah 5 karakter terakhir murni angka berurutan per hari (`00001`, `00002` dengan reset harian) atau kombinasi alphanumeric acak/terurut?
  - Karena tidak ada perubahan skema database atau migrasi, format `VARCHAR(50)` di database tetap aman dan tidak diubah.

---

### Poin 3: Role System dan Permission Management

- **Source File yang Diperiksa:**
  - `apps/api/src/modules/access-management/domain/entities/role.entity.ts`
  - `apps/api/src/modules/access-management/domain/policies/role-assignment.policy.ts`
  - `apps/api/test/domain/access-management.domain.test.ts`
- **Referensi SSOT:**
  - `docs/RBAC.md` Bagian 2 & Bagian 7:
    - 5 Initial System Roles: `super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`.
    - "System role tidak dapat dihapus sembarangan."
    - HR Manager dilarang keras menugaskan/mencabut role Super Admin.
  - `docs/PHASE-1.3-DESIGN.md` Bagian 3:
    - Default Role-Permission Matrix: Super Admin berwenang mengelola permission role staf melalui use case `UpdateRolePermissions`.
- **Temuan:**
  1. Pada implementasi awal `Role`, proteksi terhadap peran sistem (`isSystem: true`) belum memisahkan secara eksplisit antara penghapusan role (`delete()`) dengan pengelolaan permission role (`updatePermissions()`).
  2. Apabila proteksi system role diterapkan terlalu luas tanpa pembedaan operasi, Super Admin berisiko terhalang saat menyinkronkan permission matrix untuk role staf seperti `hr-manager`, `recruiter`, `interviewer`, atau `management`.
- **Tindakan Koreksi Kode:**
  - Menambahkan metode `delete(): void` pada `Role` yang secara eksplisit memblokir penghapusan system role (`throw SystemRoleModificationException(this._slug, 'deleted')`).
  - Menambahkan metode `updatePermissions(permissions: Permission[]): void` yang memungkinkan Super Admin memperbarui/menyinkronkan daftar permission pada peran staf atau custom role. Metode ini tetap melindungi role `super-admin` agar tidak dapat dikosongkan/dilucuti permission-nya.
  - Memverifikasi `RoleAssignmentPolicy`: HR Manager tetap **DILARANG KERAS** menugaskan atau mencabut role Super Admin (`CannotAssignSuperAdminException`).

---

### Poin 4: Vacancy Deadline Semantics

- **Source File yang Diperiksa:**
  - `apps/api/src/modules/vacancy/domain/entities/job-vacancy.entity.ts`
  - `apps/api/src/modules/vacancy/domain/policies/vacancy-lifecycle.policy.ts`
  - `apps/api/test/domain/vacancy.domain.test.ts`
- **Referensi SSOT:**
  - `docs/DATABASE.md` baris 570–575:
    - Baseline Phase 1.2-C (FROZEN): tabel `job_vacancies` memiliki kolom `closing_at TIMESTAMPTZ(6) NULL` yang difungsikan sebagai *scheduled deadline*.
    - Proposed Migration 8 (Phase 1.5): memisahkan `application_deadline_at`, `closed_at`, dan `closed_by_id`.
  - `docs/PHASE-1.3-DESIGN.md` baris 248–254 & 639–645:
    - Sebelum Proposed Migration 8 diterapkan, penutupan manual memperbarui status menjadi `CLOSED`, sedangkan `closing_at` tetap dipertahankan sebagai jadwal deadline.
- **Temuan:**
  1. Di `JobVacancyProps`, entitas sebelumnya hanya menerima properti `applicationDeadlineAt`. Hal ini berpotensi menimbulkan *impedance mismatch* saat repository Phase 1.4-B memetakan dari Prisma entity Phase 1.2-C yang menggunakan nama kolom `closingAt`.
  2. Evaluasi deadline harus memastikan tidak ada bias zona waktu lokal server.
- **Tindakan Koreksi Kode:**
  - Memperbarui `JobVacancyProps` dan `JobVacancy` agar menerima `closingAt?: Date | null` sebagai alias resmi dari deadline pendaftaran terjadwal, sehingga kompatibel 100% dengan skema beku Phase 1.2-C maupun rancangan masa depan.
  - Memastikan seluruh perbandingan tanggal menggunakan `now.getTime() > deadline.getTime()` (epoch milliseconds UTC), menjamin evaluasi waktu seragam tanpa distorsi timezone.
  - Memvalidasi bahwa:
    - *Public submission*: Ditolak jika `status !== 'PUBLISHED'`, `now > deadline`, atau `closedAt !== null`.
    - *Manual close*: Staf memanggil `.close()`, mengubah status ke `CLOSED` (langsung menutup akses publik seketika).
    - *Auto-close worker*: Sweeper memanggil `.close(null, at)` saat mendeteksi `now > deadline`, mengubah status ke `CLOSED`.
    Ketiganya beroperasi pada batas logika temporal yang sepenuhnya konsisten.

---

### Poin 5: Candidate Email Verification

- **Source File yang Diperiksa:**
  - `apps/api/src/modules/candidate/domain/value-objects/candidate-identity.vo.ts`
  - `apps/api/src/modules/candidate/domain/entities/candidate-profile.entity.ts`
  - `apps/api/src/modules/identity-access/domain/value-objects/email-address.vo.ts`
- **Referensi SSOT:**
  - `docs/RBAC.md` baris 34: Role `Candidate` ditiadakan dari sistem internal karena pelamar pada MVP tidak memiliki akun pengguna.
  - `docs/DATABASE.md` baris 244–268: Tabel `candidate_profiles` tidak memiliki kolom `email_verified_at` atau `is_verified`. Kolom `user_id` bernilai `NULL` untuk Guest Candidate MVP.
- **Temuan:**
  1. Dipastikan **TIDAK ADA** aturan atau kewajiban verifikasi email pada entitas `CandidateProfile` maupun Value Object `CandidateIdentity`.
  2. Profil kandidat bersifat independen dari akun internal pengguna (`userId: null`).
  3. Email kandidat dinormalisasi menggunakan `EmailAddress.create()`:
     - Diterapkan `.trim().toLowerCase()`.
     - Titik (`.`) dan tanda plus (`+tag`) pada local-part **dipertahankan secara utuh**.
     - Format email tidak valid ditolak (`InvalidEmailException`).

---

### Poin 6: Super Admin dan Final Hiring Decision

- **Source File yang Diperiksa:**
  - `apps/api/src/modules/application/domain/policies/application-stage-transition.policy.ts`
  - `apps/api/test/domain/application.domain.test.ts`
- **Referensi SSOT:**
  - `docs/RBAC.md` baris 123 & 170–172:
    - `applications.update_stage`: Super Admin (✅), HR Manager (✅), Recruiter (⚠️ capped at INTERVIEW), Interviewer (❌), Management (❌).
    - "Wewenang penetapan status OFFER dan HIRED dipegang secara eksklusif oleh HR Manager dan Super Admin."
  - `docs/PHASE-1.3-DESIGN.md` baris 323:
    - "Keputusan akhir penerimaan (OFFER → HIRED) berada di bawah wewenang HR Manager."
  - `docs/RBAC.md` baris 184:
    - "Pembuatan Custom Roles baru secara dinamis melalui relasi roles dan role_permissions TIDAK DAPAT MELEWATI StageTransitionPolicy."
- **Temuan:**
  1. Pada proses bisnis rekrutmen aktual, HR Manager adalah pemegang keputusan operasional utama (*operational decision maker*) untuk penetapan `OFFER` dan penerimaan akhir `HIRED`.
  2. Super Admin memiliki hak akses administratif penuh di tingkat RBAC (`applications.update_stage = ✅`) sebagai pengawas sistem atau penanganan eskalasi darurat, tetapi bukan aktor operasional harian rekrutmen.
  3. `ApplicationStageTransitionPolicy.assertActorAuthorized()` telah membatasi Recruiter maksimal hingga tahap `INTERVIEW`, memblokir total Interviewer dari pengubahan tahap lamaran, dan memblokir Custom Role dari penetapan `OFFER` dan `HIRED`.
- **Status Klarifikasi Project Owner:**
  Kebijakan saat ini mengizinkan HR Manager dan Super Admin (sebagai administrative fallback) mengeksekusi `OFFER` dan `HIRED`. Apabila Project Owner menghendaki Super Admin **sepenuhnya dilarang** secara operasional melakukan hiring (hanya HR Manager tunggal), penyesuaian dapat dilakukan pada policy dengan menghapus branching Super Admin pada target status `OFFER`/`HIRED`.

---

## 3. Matriks Perubahan Kode

| File | Status | Ringkasan Perubahan |
|---|:---:|---|
| `apps/api/src/modules/evaluation/domain/value-objects/feedback-score.vo.ts` | **MODIFIED** | Menghapus metode `isPassing()`. Mempertahankan validasi rentang integer 1–5. |
| `apps/api/test/domain/evaluation.domain.test.ts` | **MODIFIED** | Menghapus test case `should evaluate passing threshold (>= 3)`. |
| `apps/api/src/modules/access-management/domain/entities/role.entity.ts` | **MODIFIED** | Menambahkan `delete()` (memblokir delete system role) dan `updatePermissions()` (memungkinkan Super Admin mengelola permission role staf). |
| `apps/api/test/domain/access-management.domain.test.ts` | **MODIFIED** | Menambahkan test case proteksi penghapusan system role dan pembaruan permission matrix. |
| `apps/api/src/modules/vacancy/domain/entities/job-vacancy.entity.ts` | **MODIFIED** | Menambahkan dukungan properti dan getter `closingAt` untuk menyelaraskan dengan kolom skema beku Phase 1.2-C. |
| `apps/api/test/domain/vacancy.domain.test.ts` | **MODIFIED** | Menambahkan test case verifikasi bahwa `closingAt` beroperasi identik dengan `applicationDeadlineAt`. |

---

## 4. Hasil Verifikasi dan Pengujian Aktual

Seluruh pengujian dijalankan ulang setelah penyesuaian kode:

### 1. Domain Unit Tests (Native Test Runner)
```powershell
pnpm --filter @repo/api exec tsx --test test/domain/*.domain.test.ts
```
**Hasil:**
```
✔ Access Management Domain Layer (10.99ms)
✔ Application Domain Layer (13.55ms)
✔ Candidate Domain Layer (17.08ms)
✔ Evaluation Domain Layer (13.26ms)
✔ Identity & Access Domain Layer (11.67ms)
✔ Interview Domain Layer (10.93ms)
✔ Vacancy Domain Layer (10.23ms)
ℹ tests 79
ℹ suites 31
ℹ pass 79
ℹ fail 0
ℹ duration_ms 773ms
```
**Status: 79 TESTS PASS (100% SUCCESS)**.

### 2. Static Typecheck Monorepo
```powershell
pnpm typecheck
```
**Hasil: Code 0 (7 of 7 workspace packages passed without errors)**.

### 3. Baseline Database Schema Verification (Phase 1.2-C)
```powershell
pnpm --filter @repo/api test:db
```
**Hasil:**
```
✔ Phase 1.2-C Database Schema Verification (650ms)
ℹ tests 28
ℹ suites 9
ℹ pass 28
ℹ fail 0
```
**Status: 28 TESTS PASS (100% SUCCESS)** — Skema, migrasi, dan database beku Phase 1.2-C tetap utuh dan valid.

---

## 5. Keputusan yang Membutuhkan Klarifikasi Project Owner

Sebelum melangkah ke Phase 1.4-B, dua poin berikut diserahkan kepada Project Owner untuk konfirmasi final:

1. **Strategi Penomoran `ApplicationNumber` pada Phase 1.4-B:**
   - Format: `APP-YYYYMMDD-XXXXX`.
   - *Pilihan A (Rekomendasi)*: 5 digit angka sekuensial harian (e.g. `APP-20261111-00001`), di-generate menggunakan Redis atomic counter atau PostgreSQL sequence harian.
   - *Pilihan B*: 5 karakter alphanumeric acak (e.g. `APP-20261111-A8F2K`), menghindari konkurensi counter lock.
2. **Keterlibatan Super Admin pada Penetapan `OFFER` & `HIRED`:**
   - *Pilihan A (Status Quo RBAC)*: Super Admin memiliki izin sistem `applications.update_stage` dan dapat melakukan override `OFFER` dan `HIRED` jika diperlukan dalam kondisi eskalasi/darurat.
   - *Pilihan B (Strict Separation of Duties)*: Super Admin dilarang secara mutlak memindahkan lamaran ke `OFFER`/`HIRED` di Application Service, menjadikannya wewenang tunggal HR Manager secara operasional.

---

## 6. Status dan Rekomendasi

Targeted review Phase 1.4-A telah selesai dilaksanakan dengan hasil yang memuaskan dan patuh penuh terhadap batasan arsitektur.

**Rekomendasi:** Domain Layer Phase 1.4-A siap menerima **Approval Final dari Project Owner**. Tidak ada pekerjaan implementasi lanjutan yang dilakukan sampai persetujuan resmi diberikan.

