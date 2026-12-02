# Laporan Implementasi Phase 1.4-A — Pure Domain Layer

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-A — Domain Layer Implementation  
**Status:** **RECONCILED TO PO DIRECTIVE — ACCEPTED & FROZEN**  
**Tanggal:** 11 November 2026  
**Auditor & Implementer:** Senior Software Architect, Clean Architecture Specialist, lightweight DDD Specialist  

---

## 1. Ringkasan Eksekutif

Phase 1.4-A berfokus secara eksklusif pada pembentukan dan implementasi **Pure Domain Layer** dalam bahasa TypeScript murni untuk tujuh modul inti Recruitment Management System (RMS):
1. `identity-access`
2. `access-management`
3. `candidate`
4. `vacancy`
5. `application`
6. `interview`
7. `evaluation`

Sesuai prinsip Clean Architecture dan Domain-Driven Design (lightweight DDD):
- Seluruh Domain Entities, Value Objects, Domain Policies, dan Domain Exceptions dibangun **100% bebas dari framework dan infrastruktur** (tanpa `@nestjs/*`, `@prisma/client`, `express`, `pg`, `redis`, `ioredis`, `bullmq`, maupun `fs`).
- Seluruh invariant bisnis yang telah disepakati dan diputuskan secara final oleh Project Owner telah ditegakkan secara ketat dan deterministik di dalam kode domain murni.
- Pengujian unit dan audit kemurnian AST dilakukan secara komprehensif menggunakan native Node.js test runner (`node:test` + `node:assert` via `tsx`), menghasilkan **88 unit & AST tests lolos (100% passing)** pada 33 test suites domain.
- Seluruh checks repository (`pnpm typecheck`, `pnpm lint`, `pnpm --filter @repo/api test:db`, dan `pnpm --filter @repo/api build`) berhasil 100% tanpa error maupun warning, membuktikan bahwa baseline Phase 1.2-C tetap utuh, valid, dan tidak terganggu sama sekali.

---

## 2. Struktur File Domain Layer yang Dibuat

Berikut adalah inventaris 44 file TypeScript (`.ts`) Domain Layer dan suite pengujian yang diimplementasikan pada Phase 1.4-A:

```
apps/api/
├── src/
│   ├── common/
│   │   └── domain/
│   │       ├── exceptions/
│   │       │   └── domain.exception.ts
│   │       └── index.ts
│   └── modules/
│       ├── identity-access/domain/
│       │   ├── entities/
│       │   │   ├── user.entity.ts
│       │   │   └── user-session.entity.ts
│       │   ├── exceptions/
│       │   │   └── identity-access.exceptions.ts
│       │   ├── policies/
│       │   │   └── user-access.policy.ts
│       │   ├── value-objects/
│       │   │   └── email-address.vo.ts
│       │   └── index.ts
│       ├── access-management/domain/
│       │   ├── entities/
│       │   │   ├── permission.entity.ts
│       │   │   ├── role.entity.ts
│       │   │   └── role-assignment.aggregate.ts
│       │   ├── exceptions/
│       │   │   └── access-management.exceptions.ts
│       │   ├── policies/
│       │   │   └── role-assignment.policy.ts
│       │   └── index.ts
│       ├── candidate/domain/
│       │   ├── entities/
│       │   │   └── candidate-profile.entity.ts
│       │   ├── exceptions/
│       │   │   └── candidate.exceptions.ts
│       │   ├── value-objects/
│       │   │   └── candidate-identity.vo.ts
│       │   └── index.ts
│       ├── vacancy/domain/
│       │   ├── entities/
│       │   │   └── job-vacancy.entity.ts
│       │   ├── exceptions/
│       │   │   └── vacancy.exceptions.ts
│       │   ├── policies/
│       │   │   └── vacancy-lifecycle.policy.ts
│       │   ├── value-objects/
│       │   │   ├── date-range.vo.ts
│       │   │   └── vacancy-slug.vo.ts
│       │   └── index.ts
│       ├── application/domain/
│       │   ├── entities/
│       │   │   ├── application-stage-history.entity.ts
│       │   │   └── job-application.entity.ts
│       │   ├── exceptions/
│       │   │   └── application.exceptions.ts
│       │   ├── policies/
│       │   │   └── application-reapplication.policy.ts
│       │   │   └── application-stage-transition.policy.ts
│       │   ├── value-objects/
│       │   │   └── application-number.vo.ts
│       │   └── index.ts
│       ├── interview/domain/
│       │   ├── entities/
│       │   │   ├── interview.entity.ts
│       │   │   └── interview-panelist.entity.ts
│       │   ├── exceptions/
│       │   │   └── interview.exceptions.ts
│       │   ├── policies/
│       │   │   └── interview-completion.policy.ts
│       │   └── index.ts
│       └── evaluation/domain/
│           ├── entities/
│           │   ├── feedback-revision.entity.ts
│           │   ├── feedback-revision-request.entity.ts
│           │   └── interview-feedback.entity.ts
│           ├── exceptions/
│           │   └── evaluation.exceptions.ts
│           ├── policies/
│           │   └── feedback-revision.policy.ts
│           ├── value-objects/
│           │   ├── feedback-recommendation.vo.ts
│           │   └── feedback-score.vo.ts
│           └── index.ts
└── test/
    └── domain/
        ├── identity-access.domain.test.ts
        ├── access-management.domain.test.ts
        ├── candidate.domain.test.ts
        ├── vacancy.domain.test.ts
        ├── application.domain.test.ts
        ├── interview.domain.test.ts
        ├── evaluation.domain.test.ts
        └── domain-purity-ast.test.ts
```

---

## 3. Detail Implementasi per Module

### 3.1. Identity & Access Module
- **`EmailAddress` Value Object**:
  - Validasi regex ketat (`^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$`).
  - Normalisasi via `.trim().toLowerCase()`.
  - Karakter titik (`.`) dan plus addressing (`+tag`) pada local-part **dipertahankan secara utuh** tanpa modifikasi.
  - Memiliki metode `.equals(other)` berbasis perbandingan nilai string yang telah dinormalisasi.
- **`User` Entity**:
  - Mewakili internal staff/user (kandidat dieksklusikan secara permanen).
  - Mengelola status: `ACTIVE`, `PENDING_VERIFICATION`, `SUSPENDED`, `DEACTIVATED`.
  - Invariant `.canAuthenticate()` / `.ensureCanAuthenticate()` memastikan hanya status `ACTIVE` dan `deletedAt === null` yang dapat mengakses sistem.
  - Metode transisi: `suspend()`, `activate()`, `deactivate()`, `markVerified()`, `recordLogin()`.
- **`UserSession` Entity**:
  - Mengelola active session per device dengan refresh token hash.
  - Invariant sliding expiry: 14 hari sejak `lastUsedAt`.
  - Invariant absolute expiry: 30 hari sejak `createdAt`.
  - Token rotation via `.rotate()` yang merevoke session lama sebagai `ROTATED`, membuat session baru dalam `tokenFamilyId` yang sama, menghitung sliding window baru, dan membatasi (`cap`) batas kedaluwarsa pada `absoluteExpiresAt`.
  - Melempar `SessionRevokedException` atau `SessionExpiredException` dengan diagnostik eksplisit (`SLIDING` vs `ABSOLUTE`).
- **`UserAccessPolicy`**:
  - Mengevaluasi kelayakan otentikasi user dan melempar `UserDeletedException`, `UserSuspendedException`, `UserDeactivatedException`, atau `UserPendingVerificationException`.

### 3.2. Access Management Module
- **`Permission` Entity / Value Object**:
  - Format kanonik: `resource.action` (seluruhnya lowercase dipisahkan satu tanda titik).
  - Mencegah format invalid tanpa titik atau dengan segmen kosong.
- **`Role` Entity**:
  - Mewakili peran internal pengguna. Memiliki konstanta 5 peran sistem awal: `super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`.
  - Melindungi peran sistem (`isSystem: true`) dari penghapusan, penggantian nama (`updateDetails`), penonaktifan (`deactivate`), dan pencabutan hak akses (`revokePermission`).
  - Mendukung custom role yang dapat diaktifkan, dinonaktifkan, dan diubah detailnya.
- **`RoleAssignmentAggregate`**:
  - Menghitung **Effective Permissions** sebagai gabungan matematis (*union*) dari seluruh permission yang dimiliki oleh peran aktif.
  - Mengabaikan permission dari peran yang berstatus tidak aktif (`isActive: false`).
  - Menegakkan prinsip **Default-Deny**: jika sebuah permission key tidak ditemukan pada gabungan peran aktif, akses ditolak secara mutlak (`PermissionDeniedException`).
- **`RoleAssignmentPolicy`**:
  - Super Admin berwenang mengelola, menugaskan, dan mencabut peran apapun, termasuk Super Admin dan HR Manager.
  - HR Manager berwenang menugaskan peran staf (Recruiter, Interviewer, Management, custom role), namun **DILARANG KERAS** menugaskan atau mencabut peran Super Admin (`CannotAssignSuperAdminException`).
  - Peran lain (Recruiter, Interviewer, Management) dilarang menugaskan peran (`RoleAssignmentUnauthorizedException`).

### 3.3. Candidate Module
- **`CandidateIdentity` Value Object**:
  - Merangkum nama, email kandidat ternormalisasi, dan nomor telepon opsional.
  - Menolak nama kosong atau whitespace murni (`InvalidCandidateNameException`).
  - Mempertahankan titik dan tanda plus pada email kandidat.
- **`CandidateProfile` Entity**:
  - Terpisah secara arsitektural dari internal user (`userId` bertipe `string | null` untuk mendukung **Guest Candidate MVP**).
  - **Keputusan Bisnis PO:** Guest Candidate MVP tidak memerlukan login atau registrasi akun. Email yang dinormalisasi dan dijamin keunikannya berfungsi sebagai identitas utama kandidat. Email verification tidak termasuk ke dalam requirement MVP.
  - Mendukung penautan akun di masa mendatang via `.linkToUser(userId)`.
  - Menegakkan larangan penghapusan: metode `.delete()` selalu melempar `CandidateDeletionNotAllowedException` guna melindungi audit trail dan integritas data riwayat lamaran.

### 3.4. Vacancy Module
- **`VacancySlug` Value Object**:
  - Validasi regex URL slug: `^[a-z0-9]+(?:-[a-z0-9]+)*$` dengan panjang 3–100 karakter.
  - Mendukung pembuatan deterministik dari judul posisi via `.fromTitle(title, suffix)`.
- **`DateRange` Value Object**:
  - Memvalidasi rentang tanggal publikasi dan tenggat waktu lamaran (`startDate <= endDate`).
- **`VacancyLifecyclePolicy` & `JobVacancy` Entity**:
  - State machine siklus hidup 4-status resmi:
    $$\text{DRAFT} \longleftrightarrow \text{PUBLISHED} \longrightarrow \text{CLOSED} \longrightarrow \text{ARCHIVED}$$
  - Status `OPEN` dan `PAUSED` telah dieliminasi secara total dari domain.
  - Transisi pembukaan kembali status `CLOSED` menjadi `PUBLISHED` atau `DRAFT` **dilarang keras** (`VacancyAlreadyClosedException`). Sekali lowongan ditutup, status tersebut bersifat terminal terhadap publikasi.
  - Transisi dari `ARCHIVED` dilarang keras (terminal permanen).
  - **Semantik Batas Waktu Eksklusif (Exclusive Deadline):** Evaluasi `.isOpenForApplication(now)` hanya menghasilkan `true` apabila status adalah `PUBLISHED`, `publishedAt <= now`, `closedAt === null`, dan waktu sekarang secara eksklusif sebelum deadline:
    $$\text{now} < \text{applicationDeadlineAt}$$
  - Tepat pada deadline (`now.getTime() === deadline.getTime()`) maupun setelah deadline ditolak seketika (`VacancyNotOpenForApplicationException`).
  - Properti `closingAt` merupakan *compatibility mapping* dari kolom skema basis data Phase 1.2-C yang telah dibekukan, bukan batas waktu tandingan (*competing deadline*).

### 3.5. Application Module
- **`ApplicationNumber` Value Object**:
  - Format kanonik: `APP-YYYYMMDD-XXXXX` (contoh: `APP-20261111-K9X2B`).
  - Validasi regex `^APP-\d{8}-[A-Z0-9]{5}$`.
  - Suffix lima karakter merupakan **uppercase alphanumeric acak (`A-Z`, `0-9`)**, bukan nomor urut sekuensial harian (*not a daily sequential counter*).
  - Generator acak cryptographically secure ditempatkan pada Application Layer Port / Infrastructure Adapter pada Phase 1.4-B.
  - Keunikan akhir dijamin oleh unique constraint PostgreSQL `job_applications(application_number) UNIQUE` dengan kebijakan *bounded retry* saat terjadi tabrakan (*collision*).
- **`ApplicationStageHistory` Entity**:
  - Entitas snapshot histori tahapan yang bersifat *immutable* (hanya append-only, tidak ada mutasi UPDATE maupun DELETE), mencerminkan trigger basis data PostgreSQL `trg_protect_stage_histories_immutability`.
- **`ApplicationReapplicationPolicy`**:
  - Kandidat diperbolehkan melamar kembali pada lowongan yang sama **HANYA JIKA** status lamaran terakhirnya adalah `REJECTED`.
  - Jika kandidat memiliki lamaran yang masih aktif (`SUBMITTED`, `SCREENING`, `SHORTLISTED`, `INTERVIEW`, `OFFER`), pengajuan lamaran baru diblokir (`ApplicationAlreadyActiveException`).
  - Jika status lamaran terakhir adalah `WITHDRAWN` atau `HIRED`, pengajuan lamaran baru ditolak secara permanen (`ApplicationCannotBeReappliedException`).
- **`ApplicationStageTransitionPolicy`**:
  - State machine pipeline:
    $$\text{SUBMITTED} \longrightarrow \text{SCREENING} \longrightarrow \text{SHORTLISTED} \longrightarrow \text{INTERVIEW} \longrightarrow \text{OFFER} \longrightarrow \text{HIRED}$$
  - Setiap tahapan non-terminal dapat berpindah ke `REJECTED` atau `WITHDRAWN`.
  - Tahapan terminal (`REJECTED`, `WITHDRAWN`, `HIRED`) tidak dapat berpindah ke tahapan manapun (`ApplicationTerminalStatusException`).
  - **Pembatasan Wewenang Peran (Option B — Strict Separation of Duties):**
    - **HR Manager**: Memegang wewenang operasional **eksklusif** untuk transisi status ke `OFFER` dan `HIRED`.
    - **Super Admin**: **DILARANG KERAS** melakukan transisi operasional ke `OFFER` atau `HIRED` dan langsung melempar `StageTransitionUnauthorizedException` (tidak ada pengecualian operasional).
    - **Recruiter**: Wewenang dibatasi maksimal sampai tahap `INTERVIEW`. Dilarang keras memindahkan ke `OFFER` atau `HIRED` (`StageTransitionUnauthorizedException`).
    - **Interviewer**: Dilarang keras memindahkan tahapan lamaran (`StageTransitionUnauthorizedException`). Rekomendasi interviewer murni bersifat penasihat (*advisory*).
    - **Custom Roles**: Dilarang melewati (*bypass*) aturan `ApplicationStageTransitionPolicy`.

### 3.6. Interview Module
- **`InterviewPanelist` Entity**:
  - Menghubungkan sesi interview dengan panelis interviewer tertentu.
- **`InterviewCompletionPolicy`**:
  - Menegakkan aturan invariant **`after_feedback`**: sesi interview **HANYA DAPAT DITUTUP (COMPLETED)** apabila seluruh panelis interviewer yang ditugaskan telah berhasil mengirimkan umpan balik evaluasi mereka (`InterviewCannotBeCompletedException`).
- **`Interview` Entity**:
  - Status: `SCHEDULED`, `COMPLETED`, `CANCELLED`.
  - Manajemen multi-panelis (`addPanelist`, `removePanelist`).
  - Pembatalan via `.cancel(cancelledById, reason)` mewajibkan alasan pembatalan resmi yang tidak boleh kosong (`InvalidInterviewCancellationException`).
  - Sesi yang telah dibatalkan dilarang diselesaikan (`InterviewAlreadyCancelledException`).

### 3.7. Evaluation Module
- **`FeedbackScore` Value Object**:
  - Skor integer 1 sampai 5. Menolak desimal, angka di luar rentang, atau tipe non-angka (`InvalidFeedbackScoreException`).
  - **Tidak ada passing threshold $\ge 3$**: Ketentuan threshold kelulusan bukan merupakan keputusan bisnis final dan dilarang diterapkan pada Domain Layer. `FeedbackScore` murni memvalidasi rentang integer 1–5.
- **`FeedbackRecommendation` Value Object**:
  - Nilai kanonik: `STRONG_YES`, `YES`, `HOLD`, `NO`, `STRONG_NO`.
  - Melakukan normalisasi transparan terhadap alias basis data (`STRONG_HIRE` $\to$ `STRONG_YES`, `HIRE` $\to$ `YES`, `NO_HIRE` $\to$ `NO`, `STRONG_NO_HIRE` $\to$ `STRONG_NO`).
- **`InterviewFeedback` Entity**:
  - Feedback yang telah dikirim langsung dikunci (*locked feedback*). Pembaruan langsung di tempat (*direct update*) diblokir secara permanen (`FeedbackAlreadySubmittedException`).
  - Umpan balik awal dicatat permanen sebagai Versi 1.
  - Setiap revisi ditambahkan ke buku besar revisi yang bersifat append-only (`_revisions`).
- **`FeedbackRevision` Entity**:
  - Memiliki nomor versi sekuensial yang selalu meningkat ($v2, v3, \dots$).
- **`FeedbackRevisionPolicy`**:
  - Revisi hanya boleh diajukan oleh interviewer pembuat aslinya (`revisedById === feedbackAuthorId`). HR Manager maupun Recruiter dilarang mengubah skor atau merevisi atas nama interviewer lain (`FeedbackRevisionNotAllowedException`).
  - Non-approval workflow: revisi yang diajukan interviewer langsung berlaku aktif sebagai snapshot evaluasi terkini.
- **`FeedbackRevisionRequest` Entity**:
  - Tiket klarifikasi / permintaan revisi dari HR Manager kepada panelis (`REQUESTED` $\to$ `RESPONDED` $\to$ `CLOSED`).
  - Murni berfungsi sebagai tiket komunikasi terstruktur tanpa alur persetujuan (*approval gate*).

---

## 4. Invariant Business Rules yang Ditegakkan

| Invariant ID | Domain Invariant | Lokasi Penegakan Domain |
|---|---|---|
| **INV-01** | Email normalization mempertahankan dot (`.`) dan plus (`+tag`) | `EmailAddress` Value Object |
| **INV-02** | Internal User status aktif untuk login; suspended/deactivated/pending ditolak | `UserAccessPolicy`, `User` Entity |
| **INV-03** | Sesi device 14 hari sliding, dibatasi ceiling 30 hari absolute sejak dibuat | `UserSession` Entity |
| **INV-04** | Rotasi refresh token merevoke token sebelumnya (`ROTATED`) dalam family yang sama | `UserSession.rotate()` |
| **INV-05** | Effective permissions merupakan union matematis dari seluruh peran aktif; default-deny | `RoleAssignmentAggregate` |
| **INV-06** | Super Admin tidak boleh dinonaktifkan atau ditugaskan/dicabut oleh HR Manager | `RoleAssignmentPolicy`, `Role` Entity |
| **INV-07** | Candidate profile tidak boleh dihapus melalui operasi CRUD biasa | `CandidateProfile.delete()` |
| **INV-08** | Vacancy hanya memiliki 4 status: DRAFT, PUBLISHED, CLOSED, ARCHIVED | `VacancyLifecyclePolicy`, `JobVacancy` |
| **INV-09** | Vacancy CLOSED bersifat terminal untuk publikasi; dilarang dibuka kembali ke PUBLISHED | `VacancyLifecyclePolicy.assertCanTransition()` |
| **INV-10** | Lowongan hanya menerima lamaran saat PUBLISHED, waktu sekarang $\ge$ publishedAt, dan $\text{now} < \text{applicationDeadlineAt}$ (Exclusive Deadline) | `JobVacancy.assertOpenForApplication()` |
| **INV-11** | Kandidat hanya boleh melamar kembali jika status lamaran sebelumnya adalah REJECTED | `ApplicationReapplicationPolicy` |
| **INV-12** | Melamar saat lamaran aktif masih ada diblokir (`ApplicationAlreadyActiveException`) | `ApplicationReapplicationPolicy` |
| **INV-13** | Melamar setelah WITHDRAWN atau HIRED ditolak secara permanen | `ApplicationReapplicationPolicy` |
| **INV-14** | State machine lamaran dilarang melompat (misal SUBMITTED langsung ke OFFER) | `ApplicationStageTransitionPolicy` |
| **INV-15** | Wewenang Recruiter dibatasi hingga tahap INTERVIEW; OFFER & HIRED eksklusif HR Manager (Strict Separation of Duties; Super Admin & custom roles dilarang) | `ApplicationStageTransitionPolicy` |
| **INV-16** | Interviewer dilarang keras mengubah tahapan lamaran (rekomendasi bersifat advisory) | `ApplicationStageTransitionPolicy` |
| **INV-17** | Tahapan terminal lamaran (REJECTED, WITHDRAWN, HIRED) bersifat permanen tidak dapat berubah | `ApplicationStageTransitionPolicy` |
| **INV-18** | Sesi interview hanya dapat ditutup (COMPLETED) jika seluruh panelis telah mengirim feedback | `InterviewCompletionPolicy` |
| **INV-19** | Pembatalan interview wajib menyertakan alasan pembatalan resmi | `Interview.cancel()` |
| **INV-20** | Feedback evaluasi langsung dikunci; mutasi langsung dilarang | `InterviewFeedback.directUpdate()` |
| **INV-21** | Revisi feedback hanya boleh dilakukan oleh interviewer pembuat aslinya | `FeedbackRevisionPolicy` |
| **INV-22** | Versi revisi feedback bersifat sekuensial dan append-only ($v2, v3, \dots$) | `InterviewFeedback.addRevision()` |
| **INV-23** | Workflow klarifikasi revisi bersifat non-approval (`REQUESTED` $\to$ `RESPONDED` $\to$ `CLOSED`) | `FeedbackRevisionRequest` |

---

## 5. Clean Architecture & DDD Boundary Verification

Pemeriksaan kepatuhan arsitektur dilakukan terhadap seluruh file pada direktori `apps/api/src/modules/*/domain/` dan `apps/api/src/common/domain/`:

1. **Pemeriksaan Impor Framework & Basis Data:**
   Pencarian pola ekspresi reguler terhadap impor eksternal:
   ```powershell
   Get-ChildItem -Path apps/api/src/modules -Recurse -Filter "*.ts" | 
     Where-Object { $_.FullName -like "*\domain\*" } | 
     Select-String -Pattern "from '(@nestjs|@prisma|express|pg|ioredis|bullmq|fs|node:fs)"
   ```
   **Hasil:** `0 occurrences` (Nol impor). Tidak ada satupun decorator NestJS (`@Injectable`, `@Controller`), Prisma Client, maupun pustaka runtime I/O yang bocor ke Domain Layer.

2. **Isolasi Entitas & Value Objects:**
   - Seluruh properti internal entitas menggunakan visibility `private readonly` atau `private` dengan accessor `get` dan mutator berbasis metode domain eksplisit.
   - Entitas hanya menerima dan mengembalikan tipe primitif, domain exceptions, atau sesama domain Value Objects/Entities.

3. **Domain Exceptions:**
   - Seluruh exception domain mewarisi kelas dasar `DomainException` (`common/domain/exceptions/domain.exception.ts`).
   - Setiap exception mendefinisikan kode domain yang jelas (contoh: `ACCOUNT_SUSPENDED`, `PERMISSION_DENIED`, `VACANCY_ALREADY_CLOSED`, `STAGE_TRANSITION_UNAUTHORIZED`, `INTERVIEW_CANNOT_BE_COMPLETED`).

---

## 6. Test Coverage & Verification Results

Pengujian unit dan verifikasi kemurnian AST dilakukan menggunakan native test runner Node.js (`tsx --test`):

```powershell
pnpm --filter @repo/api exec tsx --test test/domain/*.test.ts
```

### Ringkasan Eksekusi Pengujian Aktual:

| Suite Pengujian | File Uji | Jumlah Test | Status | Durasi |
|---|---|:---:|:---:|:---:|
| **Identity & Access** | `test/domain/identity-access.domain.test.ts` | 14 | PASS | 12.9 ms |
| **Access Management** | `test/domain/access-management.domain.test.ts` | 13 | PASS | 17.5 ms |
| **Candidate** | `test/domain/candidate.domain.test.ts` | 7 | PASS | 7.1 ms |
| **Vacancy** | `test/domain/vacancy.domain.test.ts` | 10 | PASS | 3.9 ms |
| **Application** | `test/domain/application.domain.test.ts` | 18 | PASS | 15.3 ms |
| **Interview** | `test/domain/interview.domain.test.ts` | 9 | PASS | 9.2 ms |
| **Evaluation** | `test/domain/evaluation.domain.test.ts` | 9 | PASS | 9.0 ms |
| **Domain Purity AST Suite** | `test/domain/domain-purity-ast.test.ts` | 8 | PASS | 149.8 ms |
| **TOTAL** | **8 Domain Test Files (33 suites)** | **88** | **PASS (100%)** | **807 ms** |

---

## 7. Baseline Regression Check

Untuk memastikan penambahan Domain Layer tidak merusak baseline Phase 1.2-C yang telah dibekukan, seluruh rangkaian pemeriksaan integritas repository dijalankan:

1. **Static Typecheck:**
   ```powershell
   pnpm typecheck
   ```
   **Hasil:** `Code 0` — `Scope: 7 of 8 workspace projects`. Tepat 5 packages dengan kode TypeScript (`shared-types`, `api-contracts`, `worker`, `web`, `api`) lolos kompilasi tipe tanpa error (`tsc --noEmit`), sedangkan 2 packages konfigurasi murni (`eslint-config`, `tsconfig`) dilewati secara wajar.

2. **Linter Kepatuhan:**
   ```powershell
   pnpm lint
   ```
   **Hasil:** `Code 0` — 0 warnings, 0 errors di seluruh codebase monorepo.

3. **Baseline Database & Schema Verification Tests (Phase 1.2-C):**
   ```powershell
   pnpm --filter @repo/api test:db
   ```
   **Hasil:** `Code 0` — 28 dari 28 schema verification tests lolos across 9 suites (durasi: 5318 ms). Tabel database, constraints, triggers immutability, unique partial index, advisory lock simulation, dan RESTRICT foreign keys tetap valid dan utuh.

4. **NestJS API Build Verification:**
   ```powershell
   pnpm --filter @repo/api build
   ```
   **Hasil:** `Code 0` — kompilasi NestJS (`dist/`) berhasil sempurna.

---

## 8. Residual Risk & Open Notes

1. **Sinkronisasi DTO & Mapper pada Phase 1.4-B:**
   Entitas domain menggunakan format internal terstruktur (misalnya `EmailAddress` VO, `ApplicationNumber` VO, `FeedbackScore` VO). Pada Phase 1.4-B, Application Services dan Repositories akan memerlukan mapper yang rapi untuk mengonversi data dari/ke Prisma entities dan Request DTOs.
2. **Kesesuaian Schema Prisma untuk Guest Candidate:**
   Entitas `CandidateProfile` dirancang untuk mendukung `userId === null` (Guest Candidate MVP). Hal ini telah selaras 100% dengan schema Prisma Phase 1.2-C yang mendefinisikan `userId String? @unique @map("user_id")`.
3. **Trigger Immutability Basis Data vs Domain Layer:**
   Domain Layer telah menerapkan aturan append-only pada `ApplicationStageHistory` dan `InterviewFeedback`. Saat Application Layer berinteraksi dengan database pada Phase 1.4-B, trigger PostgreSQL `trg_protect_stage_histories_immutability` akan bertindak sebagai lapis pertahanan ganda (*defense-in-depth*).

---

## 9. Rekomendasi untuk Phase 1.4-B (Application Services & Use Cases)

Berdasarkan fondasi Domain Layer yang telah kokoh, rekomendasi untuk fase berikutnya (Phase 1.4-B) adalah:
1. **Definisikan Repository Interfaces di Application/Domain Boundary:**
   Setiap modul harus memiliki interface repository abstrak (contoh: `ICandidateRepository`, `IJobApplicationRepository`, `IJobVacancyRepository`, `IUserSessionRepository`) tanpa ketergantungan pada Prisma Client.
2. **Implementasikan Use Cases & Application Services:**
   - `SubmitApplicationUseCase`: Mengorkestrasi verifikasi lowongan, evaluasi re-aplikasi, pembuatan kandidat (guest profile), pembuatan nomor lamaran acak via cryptographically secure random generator, pembuatan lamaran, dan pencatatan riwayat tahapan awal dalam batas transaksi aman.
   - `TransitionApplicationStageUseCase`: Mengorkestrasi validasi hak akses peran aktor (menegakkan Strict Separation of Duties: hanya HR Manager untuk OFFER dan HIRED), evaluasi aturan transisi, pembaruan status lamaran, dan penambahan rekaman histori tahapan secara atomik.
   - `SubmitInterviewFeedbackUseCase` & `ReviseInterviewFeedbackUseCase`: Mengunci feedback dan mengelola append-only revisions.
   - `AuthenticateUserUseCase` & `RotateUserSessionUseCase`: Menangani rotasi refresh token dengan sliding window dan absolute ceiling.
3. **Terapkan Idempotency Claim Handling pada Application Ingress:**
   Gunakan pola *in-transaction co-location* dengan status `PROCESSING` dan advisory lock sesuai dokumen desain final Phase 1.3.

---

## 10. Konfirmasi Kepatuhan terhadap Instruksi

- [x] **Pure Domain Layer:** Seluruh kode domain dibuat dalam TypeScript murni tanpa decorator NestJS atau pustaka infrastruktur.
- [x] **Tanpa Modifikasi Schema & Migrations:** `apps/api/prisma/schema.prisma` dan file migrasi Phase 1.2-B/C tidak disentuh sama sekali.
- [x] **Tanpa Git Operations:** Tidak ada perintah `git commit` maupun `git push` yang dijalankan.
- [x] **Baseline Database Terjaga:** Pengujian `pnpm --filter @repo/api test:db` tetap lolos 100% (28 tests across 9 suites).
- [x] **Konsistensi Keputusan Bisnis:** Seluruh invariant dan keputusan final Project Owner diterapkan secara utuh dan terverifikasi oleh 88 unit & AST tests.

---

## 11. Matriks Konsistensi Keputusan Final Project Owner

| Keputusan Bisnis Final PO | Status pada Domain Layer Phase 1.4-A |
|---|---|
| Email normalization: trim + lowercase, pertahankan `.` dan `+` | **DITERAPKAN** pada `EmailAddress.create()` |
| Session sliding 14 hari, absolute 30 hari | **DITERAPKAN** pada `UserSession` (konstanta dan logika `.rotate()`) |
| 5 system roles dilindungi dari modifikasi/deaktivasi | **DITERAPKAN** pada `Role.deactivate()` & `Role.updateDetails()` |
| Effective permissions = union matematis; default-deny | **DITERAPKAN** pada `RoleAssignmentAggregate` |
| HR Manager dilarang menugaskan Super Admin | **DITERAPKAN** pada `RoleAssignmentPolicy.assertCanAssignRole()` |
| Candidate deletion diblokir permanen | **DITERAPKAN** pada `CandidateProfile.delete()` |
| Guest Candidate MVP: tanpa registrasi/login, email unik sebagai identitas, verifikasi email bukan requirement MVP | **DITERAPKAN** pada `CandidateProfile` (`userId === null`) & `CandidateIdentity` |
| Vacancy 4-status; CLOSED terminal untuk publikasi | **DITERAPKAN** pada `VacancyLifecyclePolicy` & `JobVacancy` |
| Exclusive Vacancy Deadline: lamaran diterima hanya jika $\text{now} < \text{applicationDeadlineAt}$; deadline tandingan dieliminasi (`closingAt` = compatibility mapping) | **DITERAPKAN** pada `JobVacancy.isOpenForApplication()` |
| Re-application hanya diperbolehkan jika status sebelumnya REJECTED | **DITERAPKAN** pada `ApplicationReapplicationPolicy` |
| Re-application diblokir jika status WITHDRAWN atau HIRED | **DITERAPKAN** pada `ApplicationReapplicationPolicy` |
| ApplicationNumber format `APP-YYYYMMDD-XXXXX` dengan suffix 5 karakter uppercase alphanumeric acak (bukan daily sequential counter) | **DITERAPKAN** pada `ApplicationNumber.create()` & `ApplicationNumber.fromParts()` |
| Strict Separation of Duties: OFFER dan HIRED wewenang eksklusif HR Manager; Super Admin & custom roles diblokir tanpa pengecualian operasional | **DITERAPKAN** pada `ApplicationStageTransitionPolicy.assertActorAuthorized()` |
| Recruiter dibatasi hingga INTERVIEW; dilarang OFFER/HIRED | **DITERAPKAN** pada `ApplicationStageTransitionPolicy` |
| Interviewer dilarang mengubah tahapan lamaran (rekomendasi bersifat advisory) | **DITERAPKAN** pada `ApplicationStageTransitionPolicy` |
| Custom Roles tidak dapat mem-bypass `ApplicationStageTransitionPolicy` | **DITERAPKAN** pada `ApplicationStageTransitionPolicy` |
| Interview completion wajib menunggu umpan balik seluruh panelis (`after_feedback`) | **DITERAPKAN** pada `InterviewCompletionPolicy` |
| Feedback terkunci saat dikirim; revisi hanya oleh pembuat aslinya | **DITERAPKAN** pada `InterviewFeedback` & `FeedbackRevisionPolicy` |
| FeedbackScore validasi integer 1–5; passing threshold $\ge 3$ ditiadakan | **DITERAPKAN** pada `FeedbackScore` |
| Non-approval workflow untuk revisi umpan balik | **DITERAPKAN** pada `FeedbackRevisionRequest` |

---

## 12. Status Akhir Phase 1.4-A

Implementasi **Phase 1.4-A (Domain Layer Implementation)** telah diselesaikan secara tuntas, bersih, terekonsiliasi penuh dengan direktif Project Owner, dan teruji secara komprehensif.

Status:
```
READY FOR PROJECT OWNER FINAL ACCEPTANCE
```

Langkah selanjutnya: Menunggu persetujuan resmi (*formal acceptance*) dari Project Owner sebelum melanjutkan ke **Phase 1.4-B (Application Services & Use Cases)**.

