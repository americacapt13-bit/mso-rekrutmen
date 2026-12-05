# Stage 4B.2 — Candidate & Public Application Technical Design

## Status

Usulan desain dimulai 2 Desember 2026 dan diperiksa kembali 3 Desember 2026.
Rujukan temuan terdapat pada
[audit 4B.1](STAGE-4B.1-CANDIDATE-PUBLIC-APPLICATION-AUDIT.md).
Nomor substage di bawah merupakan usulan kelanjutan roadmap.

## Target alur

Pelamar mengirim satu CV dan data lamaran ke lowongan terbuka, menerima nomor
lamaran unik, dan dapat mengulang request yang sama secara idempotent. Staf
berizin dapat membaca ringkasan atau detail kandidat sesuai scope. Status dokumen
awal PENDING mempersiapkan pemindaian pada 4F.

## Rekonsiliasi domain dan ports

### Candidate

CandidateIdentity menormalisasi nama, email dan telepon. Validasi input mengikuti
name 2–255, phone maksimal 30 dan email maksimal 255 sesuai schema. Nama minimum
dua karakter diterapkan pada input submit sebagaimana desain use case terdahulu.

CandidateProfile diperluas untuk summary, dateOfBirth, address, linkedinUrl dan
portfolioUrl yang sudah tersedia di database. Usulan kompatibilitas headline
adalah alias deprecated menuju summary, dengan summary mengambil prioritas ketika
keduanya diberikan. Adapter membaca serta menulis field existing secara eksplisit.

findOrCreateByEmail mengembalikan row existing tanpa mengubah profil melalui
request publik. Snapshot nama/telepon lamaran diambil dari request yang tervalidasi.
Dengan demikian, perubahan nama pada re-apply tersimpan di lamaran baru.

Tambahkan read projection kandidat untuk applicationCount serta scope query
terpisah. Nama/email pada list mengikuti kontrak candidates.read existing.
Search list hanya menggunakan field yang diizinkan pada projection tersebut.

### Application dan stage history

Tambahkan candidateNameSnapshot, candidatePhoneSnapshot, coverLetter,
privacyConsentAt, privacyPolicyVersion dan currentStageChangedAt pada aggregate.
Pertahankan assignedRecruiterId, rejectionReason dan withdrawnReason saat
rehydration/save. submittedAt dipetakan ke appliedAt.

Untuk kompatibilitas constructor lama, metadata submission dapat diwakili sebagai
objek optional bagi object domain legacy. Factory submit baru mewajibkan metadata
lengkap. Adapter menolak insert tanpa metadata wajib dan tidak mengganti metadata
existing dengan default palsu saat update. Uji caller lama sebelum memilih bentuk
final interface.

createInitial menerima actorId null untuk initial public SUBMITTED history.
Transition API internal tetap mewajibkan actor. Schema changed_by_id sudah nullable.
Repository history menyediakan append dalam transaksi submit. Stage 4C memakai
adapter yang sama untuk transisi lanjutan.

Tambahkan findActiveByCandidateAndVacancy. Ambil latest dengan appliedAt DESC,
createdAt DESC, id DESC untuk hasil stabil. Policy mengevaluasi active dan latest
sesuai semantik existing. Partial unique index tetap menjadi pengaman database.

### Adapter contracts

Implementasikan PrismaCandidateRepository, PrismaCandidateDocumentRepository,
PrismaJobApplicationRepository, PrismaApplicationStageHistoryRepository dan
PrismaIdempotencyRepository melalui port existing. Method port yang dipublikasikan
harus mempunyai implementasi nyata dan tes, termasuk query dan locking.

Untuk outbox, usulan memisahkan enqueue port kecil dari consumer interface existing.
Consumer interface dapat mewarisi enqueue port sehingga caller lama kompatibel.
API 4B membutuhkan enqueue saja. Lease, retry dan SMTP processor diselesaikan 4F.
Pemisahan port serupa dapat diterapkan pada operasi document submission dan scan
jika implementasi seluruh interface scanner akan memperluas substage terlalu jauh.

## Schema aditif

### IdempotencyRecord

Gunakan proposal schema reconciliation sebagai baseline migration.

| Kolom | Kontrak |
| --- | --- |
| id | UUID primary key |
| scope, idempotency_key | Unique gabungan, scope public_application_submit |
| request_hash | SHA-256 hex 64 karakter |
| status | PROCESSING atau COMPLETED |
| response_code, response_body | Nullable saat PROCESSING, terisi saat COMPLETED |
| locked_at, expires_at | Timestamptz, expiry klaim ditambah 48 jam |
| created_at, updated_at | Timestamptz |

CHECK menjaga konsistensi status dan response. Index expires_at untuk cleanup.
Usulan batas header Idempotency-Key 1–128 karakter, case-sensitive, tanpa karakter
kontrol. Migration dan HTTP schema memakai batas yang sama.

### EmailOutbox

Usulan implementasi fondasi pada 4B mencakup kolom dari EmailOutboxRecord dan
schema reconciliation, payload JSONB, status, retryCount, leaseToken,
leaseExpiresAt, nextRetryAt, sentAt, errorMessage dan createdAt.
Konfirmasi nama kolom/default serta index terhadap kontrak worker saat review
migration. Payload dibatasi kebutuhan template konfirmasi, dengan identifier
lamaran dan alamat penerima. Response idempotency tetap bebas nama/email/telepon.

Migration harus additive dan melakukan preflight terhadap constraint existing.
Preflight melaporkan data yang tidak kompatibel sebelum perubahan dijalankan.

## Protokol submit

1. Validasi multipart, satu file resume, consent, policy version aktif, ukuran,
   tipe dan signature. Resolve slug menjadi vacancyId. Gunakan server clock untuk
   appliedAt dan consentAt.
2. Normalisasi field bisnis, hitung fingerprint dari payload kanonik dan file
   content. Payload memuat vacancyId, identitas request, coverLetter, consent
   dan policyVersion. Header jaringan, request timestamp dan path sementara
   dikeluarkan dari fingerprint.
3. Simpan CV sebagai file karantina dengan key UUID unik. Catat ownership file
   untuk compensation, termasuk saat hasil claim ternyata replay.
4. Dalam satu unit of work, claim idempotency dengan lock_timeout lima detik.
   Gunakan ON CONFLICT dengan predicate expiry sesuai kontrak existing. Jika
   RETURNING kosong, baca record existing pada statement berikutnya.
5. Hash berbeda menghasilkan konflik. COMPLETED dengan hash sama menghasilkan
   replay response sebelum validasi status lowongan saat ini. Request yang sukses
   sebelumnya tetap dapat di-replay setelah lowongan ditutup.
6. Untuk klaim baru, ambil advisory lock email/vacancy yang deterministik, lalu
   vacancy FOR SHARE. Periksa publishedAt, status dan closingAt dengan clock yang
   dibaca setelah lock diperoleh. Department nonaktif tetap mengikuti aturan
   visibility Vacancy yang sudah disepakati.
7. Atomically find-or-create kandidat, periksa active/latest application, dan
   jalankan reapplication policy.
8. Generate APP-YYYYMMDD-XXXXX, dengan suffix random kriptografis A–Z/0–9.
   Usulan komponen tanggal menggunakan UTC agar stabil lintas host.
9. Simpan lamaran, metadata CV PENDING, initial history SUBMITTED, audit
   APPLICATION_SUBMITTED dan email outbox. actorId pada audit publik null.
   Audit hanya membawa identifier, status dan metadata operasional yang diperlukan.
10. Finalize idempotency COMPLETED dengan identifier/status minimal lalu commit.
11. Replay menghapus file baru milik retry. Rollback yang pasti menghapus file
    attempt yang gagal. Response hanya dikirim setelah hasil transaksi diketahui.

### Collision dan kegagalan parsial

Unique constraint nomor lamaran dapat berbenturan meskipun generator acak.
Usulkan maksimal lima percobaan dengan transaction SAVEPOINT di adapter, atau
retry seluruh transaksi setelah rollback terkonfirmasi. Pilih satu mekanisme
saat implementasi dan uji dengan generator collision terkontrol. Error P2002
tidak boleh ditangkap lalu melanjutkan transaksi PostgreSQL yang sudah aborted.

Benturan email lintas lowongan ditangani atomic insert/read. Advisory lock
email/vacancy melindungi re-application pada pasangan yang sama. Semua jalur
submit memakai urutan lock yang konsisten.

Jika hasil commit ambigu karena koneksi terputus, pertahankan file sampai
rekonsiliasi membuktikan tidak ada referensi committed. Compensation tidak
menimpa exception bisnis utama. File cleanup gagal menghasilkan log operasional
dan recovery melalui reaper. Reaper memeriksa umur minimum yang melebihi timeout
transaksi serta ketiadaan referensi database sebelum menghapus file orphan.
Reaper terjadwal mengikuti 4F, dengan prosedur recovery manual terdokumentasi
sejak 4B.

## Storage dan validasi upload

Gunakan FILE_STORAGE_ROOT sesuai SECURITY.md, dengan folder quarantine dan clean.
Path database berupa relative storage key. Path diselesaikan di bawah root yang
terverifikasi dan mempertimbangkan symlink/reparse point agar containment berlaku.
Original filename hanya metadata, dibatasi 255 karakter dan dibersihkan dari
karakter kontrol.

Validasi PDF dengan signature yang sesuai. DOCX memerlukan pemeriksaan ZIP/OOXML,
termasuk struktur Word, batas entry dan decompressed size, sehingga ZIP generik
tidak diterima sebagai DOCX. Pilih library sesuai dependency aktual pada substage
storage, lalu uji file rusak, MIME mismatch dan ZIP bomb.

Batas parser diterapkan sebelum buffering lebih dari 5 MiB. Ukuran disimpulkan
dari byte aktual. File ditulis dengan create-exclusive dan permission sesuai
platform. Partial write dibersihkan. Scanner 4F memutuskan CLEAN, INFECTED atau
FAILED setelah pemindaian.

## HTTP dan DTO

| Endpoint | Otorisasi | Result |
| --- | --- | --- |
| POST /api/v1/public/vacancies/:slug/apply | Public, Idempotency-Key wajib | 201 dengan applicationId, applicationNumber, candidateId, status, appliedAt |
| GET /api/v1/candidates | candidates.read | Paginated summary nama, email, applicationCount, createdAt |
| GET /api/v1/candidates/:candidateId | candidates.read_pii dan resource scope | Detail kandidat yang diizinkan |

Usulan multipart fields adalah candidateName, candidateEmail, candidatePhone,
coverLetter, privacyConsent, privacyPolicyVersion dan file resume.
privacyConsent menerima nilai string true secara eksplisit. Field asing, file
tambahan, consent false dan policy version tidak aktif ditolak.
Usulan coverLetter maksimum 10.000 karakter dan pagination 1–100 dengan default 20.

Response replay memakai status 201 dan header Idempotent-Replayed true.
Idempotency timeout menghasilkan 503 dan Retry-After 2. Payload conflict dan active
application menghasilkan 409. Latest WITHDRAWN/HIRED menghasilkan 422. Invalid input
400, oversized file 413, unsupported format 415. Exception filter ditambah hanya
untuk error baru yang memerlukan mapping.

Internal kandidat dan respons submit memakai Cache-Control no-store. Error
response tidak mengandung email existing, isi file, path disk atau SQL.
Rate limit public apply diperlukan sesuai security baseline, dengan parameter
kapasitas ditetapkan sebelum deployment dan diuji 429 sebelum file processing.

## Resource scope dan PII

HR Manager dengan candidates.read_pii dapat membaca detail. Recruiter memerlukan
assignment pada lamaran kandidat. Model Interview saat ini mempunyai scheduledById
dan feedback, tetapi belum mempunyai relasi assignment interviewer. Cabang scope
interviewer mengembalikan penolakan sampai relasi assignment diimplementasikan pada
4D. scheduledById dan keberadaan feedback tidak dipakai sebagai bukti assignment.
Permission saja tidak memberi bypass scope kepada Super Admin.

Query scope berjalan pada backend dan mengambil relasi aktual. DTO sensitif
diproyeksikan setelah authorization. Ringkasan tidak membawa phone, birth date,
address, portfolio, storageKey atau filename CV. Metadata CV dan download
terproteksi diselesaikan bersama scanner dan document access pada 4F.

## Urutan substage usulan

| Tahap | Deliverable | Bukti selesai |
| --- | --- | --- |
| 4B.1 | Audit source dan dependency | Laporan audit tersedia |
| 4B.2 | Desain, keputusan scope dan kontrak | Review desain dan keputusan owner |
| 4B.3 | Rekonsiliasi domain/ports dan migration idempotency/outbox | Domain tests, migration preflight serta PostgreSQL verification |
| 4B.4 | Repository kandidat, lamaran, history, document, idempotency dan outbox enqueue | Mapping lossless, constraint, rollback, locks dan replay PG tests |
| 4B.5 | Private storage, fingerprint, nomor lamaran | Validasi byte, canonical vectors, collision dan compensation tests |
| 4B.6 | SubmitPublicApplication, ListCandidates, GetCandidateDetail | Use-case unit tests, authorization, rollback dan retry |
| 4B.7 | Multipart HTTP, candidate routes, DI dan error mapping | HTTP tests, strict schemas, upload limits dan permission |
| 4B.8 | PostgreSQL HTTP E2E dan laporan | Auth nyata, filesystem nyata, concurrency, recovery dan cleanup |

Setiap implementasi mengikuti urutan review dan approval yang ditetapkan pengguna.
Tahap implementasi terdekat sesudah persetujuan desain adalah 4B.3.

## Matriks verifikasi wajib

- Fresh submit menghasilkan tepat satu kandidat, lamaran, CV, histori, audit,
  idempotency COMPLETED dan outbox event dalam satu transaksi.
- Key sama/hash sama, retry serentak, volatile fields berubah, hash berbeda,
  expiry boundary, rollback pemilik klaim dan timeout lima detik.
- Replay setelah vacancy CLOSED dan setelah deadline tetap memulihkan hasil sukses.
- REJECTED menerima record baru, status aktif menolak, WITHDRAWN/HIRED menolak.
- Email sama lintas lowongan tidak menciptakan kandidat duplikat.
- Submit versus close diuji kedua urutan lock dengan bukti pg_blocking_pids.
- Deadline diperiksa setelah menunggu lock, termasuk exact boundary.
- File PENDING tetap private, signature/MIME mismatch, oversize, multipart ganda,
  path traversal, partial write dan cleanup error.
- Nomor lamaran collision, audit/outbox failure dan commit ambiguity.
- Scope HR Manager, assigned/unassigned recruiter, assigned/unassigned interviewer,
  Super Admin tanpa scope, PII projection dan search.
  Pada 4B, kasus interviewer menguji penolakan karena assignment belum tersedia.
  Kasus keberhasilan assigned interviewer diselesaikan bersama schema assignment 4D.
- Rehydration data existing mempertahankan snapshot, consent dan profil tambahan.
- Cleanup E2E memakai schema disposable unik dan storage root milik run.
  Target schema dan path diverifikasi sebelum teardown. Immutability trigger
  production tetap diuji aktif. Perubahan test harness untuk schema disposable
  dibatasi target milik tes dengan guard ketat.

## Keputusan yang diminta

Keputusan produk dan perubahan urutan dependency tercantum pada audit 4B.1.
Usulan teknis dalam dokumen ini menjadi baseline implementasi setelah review.
Versi privacy policy merupakan input produk yang masih diperlukan untuk
memfinalisasi konfigurasi endpoint publik.

## Amandemen Keputusan Product Owner (3 Desember 2026 — Stage 4B.5)

- **Decision PO-4B.5-01 (Local Private Storage):** Penyimpanan CV menggunakan struktur private local filesystem bergaya Laravel di dalam monorepo (`<repository-root>/storage/app/private` dengan `quarantine/resumes/` dan `clean/resumes/`, dapat dikonfigurasi via `FILE_STORAGE_ROOT`, dikecualikan dari Git via `.gitignore` dan `storage/.gitignore`). Object storage eksternal (AWS S3/MinIO) ditangguhkan.
- **Decision PO-4B.5-02 (Application Number Format):** Format nomor lamaran baru diubah dari `APP-YYYYMMDD-XXXXX` (UTC) menjadi `MSO-YYMMDD-XXXXX` (16 karakter, tanggal `Asia/Jakarta` WIB UTC+7, 5 karakter CSPRNG uppercase `A–Z/0–9` tanpa modulo bias, maksimal 5 percobaan collision). Rehydration format historis `APP-YYYYMMDD-XXXXX` tetap didukung. Timestamp database tetap UTC.
- **Decision PO-4B.5-03 (Request Fingerprint):** Tetap menggunakan RFC 8785 JCS + SHA-256 internal (tidak diekspos ke publik), dengan `originalFilename` dan metadata volatil dikecualikan dari identitas semantik fingerprint, validasi runtime ketat `typeof privacyConsent === 'boolean'`, dan verifikasi konsistensi checksum bila `resumeContent` serta `resumeSha256` keduanya disediakan.
- **Decision PO-4B.5-04 (Node.js Runtime Standardization):** Runtime resmi RMS untuk development dan target production ditetapkan ke Node.js `v24.22.2` (`engines.node: ">=24.22.2 <25"`, `.nvmrc: 24.22.2`), menggantikan baseline historis Node.js 20. Penggunaan native `node:zlib.crc32` diizinkan.
- **Decision PO-4B.5-05 (DOCX Validation Dependencies — R-01):** Product Owner menyetujui penambahan exact version `yauzl@3.4.0` (+ devDependency `@types/yauzl@3.4.0`) dan `fast-xml-parser@5.12.1` pada `apps/api/package.json`. `ResumeFileValidator.validate()` kini berjalan secara asinkron dengan streaming decompression terbatas untuk seluruh entry ZIP, verifikasi `node:zlib.crc32`, dan validasi XML well-formedness + namespace-aware OOXML. Validasi ancestor chain penuh (R-02/R-03) dan verifikasi identitas file `dev+ino` sebelum kompensasi (R-07) telah diterapkan.
- **Stage 4B.6 Application Layer Alignment (3 Desember 2026):** `SubmitPublicApplicationUseCase`, `ListCandidatesUseCase`, dan `GetCandidateDetailUseCase` telah diimplementasikan. `SubmitPublicApplicationUseCase` memakai strategi whole-`UnitOfWork` retry (maksimal 5 percobaan) untuk `DUPLICATE_APPLICATION_NUMBER`, `documentType: 'CV'` sesuai constraint database `chk_candidate_documents_type`, fail-closed `EnvPrivacyPolicyProvider` (menunggu keputusan Product Owner atas versi privacy policy produksi sebelum aktivasi Stage 4B.7), dan retensi konservatif file karantina pada outcome commit yang ambigu.
- **Stage 4B.6 Review Fix & PO Decisions (5 Desember 2026 — PO-4B.6-01..08):**
  - `GetCandidateDetailUseCase` & `ListCandidatesUseCase` menegakkan scope recruiter pada satu query atomik (`findScopedDetailById`, `findPaginatedSummaries`) termasuk `applicationCount`; HR Manager bersifat terpusat lintas departemen (`PO-4B.6-01`), Recruiter berbasis assignment lamaran (`PO-4B.6-02`).
  - Replay idempotent yang identik tetap berhasil melintasi rotasi versi privacy policy (`PO-4B.6-08`) tanpa mengubah consent asli, sementara klaim baru/reclaimed wajib cocok dengan versi aktif dan konfigurasi kosong tetap fail-closed.
  - Tahap baru **Stage 4B.6A — Privacy Policy Management** (`PO-4B.6-05`, `PO-4B.6-06`, `PO-4B.6-07`; versi awal terencana `1.0` tanpa teks hukum buatan) ditambahkan sebelum Stage 4B.7.
  - **Prasyarat Desain Stage 4B.6A (R-07):** Kontrak `IPrivacyPolicyProvider.getActivePolicyVersion(): string | null` saat ini bersifat sinkron (untuk `EnvPrivacyPolicyProvider`). Desain teknis Stage 4B.6A wajib mengevaluasi kontrak asinkron/transaction-aware (mis. `Promise<string | null>` dengan `tx?: ITransactionContext` sebagai usulan ilustratif), skenario publikasi kebijakan bersamaan dengan transaksi lamaran yang sedang berjalan, serta strategi migrasi dari `EnvPrivacyPolicyProvider`.
