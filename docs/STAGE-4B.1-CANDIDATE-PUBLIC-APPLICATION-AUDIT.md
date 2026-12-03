# Stage 4B.1 — Candidate & Public Application Audit

## Status dan dasar pemeriksaan

Audit dimulai pada 2 Desember 2026 dan review source diselesaikan pada
3 Desember 2026. Dokumen pendamping
[4B.2](STAGE-4B.2-CANDIDATE-PUBLIC-APPLICATION-DESIGN.md) berisi usulan desain
untuk review sebelum implementasi.

Pemeriksaan meliputi source domain, core ports, Prisma schema dan migration,
dependency injection, AppModule, security, serta keputusan arsitektur terdahulu.
Temuan database pada laporan ini berasal dari schema dan migration di repository.
Kondisi katalog database live belum diperiksa ulang untuk Stage 4B.

## Referensi

- [Roadmap audit](RMS-PROJECT-STATUS-AND-ROADMAP-AUDIT.md), baris Stage 4B–4F.
- [Bukti penutupan teknis 4A.8](STAGE-4A.8-POSTGRESQL-HTTP-E2E-REPORT.md).
- [Use cases](application-layer/USE-CASES.md), bagian 4 dan 6.
- [Idempotency](application-layer/IDEMPOTENCY.md).
- [Transaction boundaries](application-layer/TRANSACTION-BOUNDARIES.md).
- [Authorization](application-layer/AUTHORIZATION.md), bagian 4 dan 5.
- [Security](SECURITY.md), upload dan private storage.
- [Rekonsiliasi schema](reports/PHASE-1.4-B-SCHEMA-RECONCILIATION-REPORT.md).
- [Final design review](reports/PHASE-1.4-B-FINAL-DESIGN-REVIEW-REPORT.md).

## Inventaris aktual

| Area | Bukti source | Kondisi |
| --- | --- | --- |
| Kandidat | modules/candidate/domain | CandidateProfile, CandidateIdentity dan exceptions tersedia |
| Lamaran | modules/application/domain | JobApplication, ApplicationNumber, reapplication policy dan stage history tersedia |
| Vacancy | modules/vacancy dan repository | FOR SHARE, lifecycle dan deadline tersedia, telah diuji di 4A.8 |
| Database | prisma/schema.prisma | CandidateProfile, JobApplication, CandidateDocument dan ApplicationStageHistory tersedia |
| Constraint | 20261110110000_init_recruitment_schema/migration.sql | Unique normalized email, nomor lamaran, partial unique active application, composite document ownership dan ukuran file tersedia |
| Core ports | application/ports/repositories | Candidate, document, application, stage history, idempotency dan email outbox contracts tersedia |
| Service ports | application/ports/services | File storage, fingerprint, application number, antivirus dan mailer tersedia |
| Adapter dan wiring | infrastructure/repositories, persistence, di/port.tokens.ts | Adapter serta token khusus Candidate/Application/Idempotency/Storage belum tersedia |
| Runtime modules | app.module.ts | CandidateModule dan ApplicationModule belum terdaftar |
| Schema pendukung | prisma/schema.prisma dan migrations | IdempotencyRecord dan EmailOutbox belum tersedia |
| HTTP | modules/candidate dan modules/application | Endpoint submit publik dan kandidat internal belum tersedia |

Path source pada tabel relatif terhadap apps/api/src kecuali path Prisma.

## Gap yang harus ditangani

| ID | Temuan | Dampak dan penyelesaian yang diusulkan |
| --- | --- | --- |
| G-01 | JobApplicationProps hanya membawa identitas, status dan submittedAt | Schema mewajibkan candidateNameSnapshot, privacyConsentAt dan privacyPolicyVersion. Tambahkan representasi snapshot dan consent, serta pemetaan appliedAt, currentStageChangedAt, coverLetter dan field existing lain secara lossless |
| G-02 | createInitial.actorId dan ApplicationStageHistory.changedById bertipe string | Pelamar publik tidak mempunyai User. Schema changed_by_id sudah nullable. Izinkan null pada histori awal SUBMITTED dan pertahankan actor wajib untuk transisi internal |
| G-03 | CandidateProfile mempunyai headline, schema memakai summary dan beberapa field profil tambahan | Tentukan pemetaan kompatibilitas eksplisit dan perluas representasi profil agar adapter tidak menghilangkan data existing |
| G-04 | findLatestByCandidateAndVacancy hanya mengembalikan satu riwayat | Policy memeriksa keberadaan semua status aktif. Tambahkan pembacaan active application untuk defense in depth, lalu evaluasi latest dengan urutan deterministik |
| G-05 | Idempotency port tersedia, tabel dan adapter belum tersedia | Migration aditif dan implementasi claim atomic, fallback SELECT, replay, expiry 48 jam dan timeout 5 detik |
| G-06 | Dokumentasi submit mewajibkan transactional outbox, roadmap menjadwalkan fondasinya pada 4F | Usulkan fondasi enqueue ikut 4B sehingga commit lamaran dan event email atomik. Consumer, SMTP dan scanner mengikuti 4F. Perubahan urutan ini memerlukan keputusan review |
| G-07 | findOrCreateByEmail belum diimplementasikan | Dua lamaran email sama pada lowongan berbeda dapat membuat kandidat secara bersamaan. Gunakan INSERT ON CONFLICT DO NOTHING disertai pembacaan row hasil tanpa menimpa profil existing |
| G-08 | Scope baca kandidat belum mempunyai query port | Tambahkan query authorization terhadap recruiter assignment dan interviewer assignment yang tersedia, dengan HR Manager sebagai cakupan yang sudah ditetapkan desain |
| G-09 | Ringkasan kandidat meminta jumlah lamaran, port paginated hanya mengembalikan CandidateProfile | Tambahkan read projection untuk count, hindari query per kandidat dan filter PII yang bocor melalui search |
| G-10 | File storage, fingerprint dan generator belum diimplementasikan | Butuh private quarantine, signature validation, digest byte nyata, canonical serialization dan unique number collision recovery |
| G-11 | Database dan filesystem mempunyai commit terpisah | Replay, rollback, kegagalan penghapusan, crash dan hasil commit yang ambigu memerlukan penanganan eksplisit agar CV yang sudah direferensikan tidak terhapus |
| G-12 | Trigger stage history menolak DELETE | Cleanup E2E 4A yang menghapus fixture biasa perlu strategi tambahan. Usulkan schema PostgreSQL disposable khusus E2E 4B, terisolasi dari schema public |
| G-13 | Interview mempunyai scheduledById dan feedback, tanpa relasi assignment interviewer | scheduledById mengidentifikasi penjadwal. Resource scope interviewer baru dapat dibuktikan setelah assignment tersedia pada 4D. Sebelum itu akses melalui cabang interviewer ditolak |
| G-14 | SECURITY.md menyebut /public/applications, roadmap 4B menyebut /public/vacancies/:slug/apply | Desain ini mengusulkan route dari roadmap sebagai kontrak final dan mencatat kebutuhan rekonsiliasi dokumentasi pada implementasi HTTP |

Rekonsiliasi schema lama menyatakan beberapa repository didukung penuh. Source
domain aktual memperlihatkan gap G-01 sampai G-03 sehingga adapter harus didesain
terhadap source saat ini.

## Keputusan existing yang tetap menjadi dasar

- Kandidat mengajukan lamaran tanpa akun internal, userId nullable.
- Kandidat dikenali lewat email yang dinormalisasi.
- Lamaran baru diperbolehkan setelah REJECTED. Status aktif menghasilkan 409,
  latest WITHDRAWN atau HIRED menghasilkan 422.
- Public apply memegang shared lock lowongan dan memeriksa deadline eksklusif.
- CV PDF/DOCX maksimal 5 × 1024 × 1024 byte, private quarantine, scan PENDING.
- Idempotency scoped public_application_submit, retention 48 jam, fingerprint
  mengandung hash konten file dan mengabaikan metadata volatil.
- Response replay hanya menyimpan identifier dan status minimal.
- candidates.read mengizinkan ringkasan nama/email. Field sensitif memerlukan
  candidates.read_pii dan resource scope sesuai dokumen authorization.
- Pengiriman email dan pemindaian file dijalankan worker.

## Keputusan review sebelum implementasi

1. Setujui pemindahan fondasi tabel dan enqueue outbox ke 4B agar kontrak submit
   terdahulu dapat dipenuhi.
2. Setujui perilaku profil saat email sudah terdaftar. Usulan mempertahankan profil
   existing, lalu menyimpan nama dan telepon yang dikirim pada snapshot lamaran baru.
   Pengiriman publik belum membuktikan kepemilikan email.
3. Setujui cakupan kandidat internal pada 4B berupa list dan detail. Koreksi email
   serta ekspor dijadwalkan sebagai substage terpisah sesudah flow apply stabil.
4. Tetapkan versi privacy policy aktif dan referensi teks consent sebelum endpoint
   submit difinalisasi. Nilai produk ini belum ditemukan dalam konfigurasi source.

Keputusan 1–3 diminta pada review desain sebelum 4B.3. Versi dan teks privacy
policy diperlukan sebelum finalisasi 4B.7 dan dapat disiapkan sambil fondasi
domain dan repository dikerjakan.

## Hasil tahap

Audit menghasilkan rencana desain dan urutan substage dalam 4B.2. Pemeriksaan
ini berupa review source dan dokumen. Bukti tes 4A.8 tetap merujuk laporan 4A.8.
