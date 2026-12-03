# Stage 4A.8 — PostgreSQL HTTP E2E

## Status

Implementasi dan verifikasi selesai pada 2 Desember 2026, siap untuk review.

## Referensi desain

- STAGE-4A.2-VACANCY-DEPARTMENT-TECHNICAL-DESIGN.md, bagian 13, 14, 17 dan 18.
- STAGE-4A.4-REVIEW-FIX-REPORT.md.
- STAGE-4A.7-IMPLEMENTATION-REPORT.md.
- Pola fixture dan login pada department-postgresql.e2e.test.ts serta
  FixtureTracker dan verifyTargetDatabase pada postgres-test-harness.ts.

Aturan lifecycle mengikuti desain final 4A.2 yang menghapus unpublish. Kalimat
unpublish pada baseline lama docs/README.md sudah tertinggal dari keputusan tersebut.

## Deliverable

File apps/api/test/e2e/department-vacancy-postgresql.e2e.test.ts berisi sembilan
tes dengan AppModule, repository Prisma, PostgreSQL lokal dan cookie hasil login
nyata. Request melewati guard autentikasi, permission, CSRF, validasi, controller,
use case dan penyimpanan audit.

| Tes | Cakupan |
| --- | --- |
| Otorisasi dan kontrak HTTP | 401, 403, CSRF, no-store, input strict, UUID, 404, duplicate slug 409, pagination internal |
| Lifecycle dan edit | Seluruh 12 skenario pada bagian 17 desain 4A.2, termasuk snapshot audit, slug frozen, publishedAt tetap, CLOSED dan ARCHIVED read-only |
| Department dan visibilitas | Create/publish ditolak saat Department nonaktif, update Department, aktivasi, scheduled dan expired vacancy tersembunyi |
| Deadline eksklusif | Public list dan detail pada closingAt minus 1 ms, tepat closingAt dan plus 1 ms |
| Create lebih dahulu | Shared lock create menahan deactivation sampai transaksi create selesai |
| Deactivation sebelum create | Create menunggu exclusive lock lalu ditolak setelah membaca Department nonaktif |
| Publish lebih dahulu | Shared lock publish menahan deactivation sampai publish selesai |
| Deactivation sebelum publish | Publish menunggu exclusive lock lalu ditolak, status tetap DRAFT |
| Close dan shared lock | HTTP close menunggu shared lock lowongan lalu menyimpan status CLOSED |

Tes konkurensi Department menahan adapter nyata setelah PostgreSQL memperoleh
row lock. Kedua operasi tetap berjalan melalui HTTP dan transaksi sebenarnya.
pg_blocking_pids diperiksa terhadap PID transaksi pemegang lock agar bukti
contention terkait transaksi yang diuji. Semua barrier dilepas dalam finally.

Tes batas deadline mengendalikan clock port sementara dan memulihkan implementasi
aslinya dalam finally. Tes close menggunakan transaksi FOR SHARE untuk mewakili
pembacaan lowongan saat pengajuan lamaran pada Stage 4B.

## Kepemilikan fixture dan cleanup

Fixture memakai UUID dan prefix per run, role khusus tes, serta permission existing
jika sudah tersedia. Permission baru dicatat oleh FixtureTracker. ID Department,
Vacancy, user, role dan relasi milik tes dicatat untuk cleanup.

Cleanup juga mencari Vacancy berdasarkan createdById milik tes dan Department
berdasarkan audit DEPARTMENT_CREATED oleh actor tes untuk menangani response yang
gagal setelah commit. Penghapusan berjalan sesuai urutan foreign key.

Sesudah cleanup, jumlah baris dibandingkan dengan baseline sebelum fixture pada
sepuluh tabel, yaitu users, user_sessions, user_roles, roles, permissions,
role_permissions, departments, job_vacancies, business_audit_logs dan security_event_logs.
Seluruh perbandingan lulus. Suite dijalankan berurutan agar pengujian lain tidak
mengubah baseline saat pemeriksaan berlangsung.

## Hasil verifikasi

| Pemeriksaan | Hasil |
| --- | --- |
| Stage 4A.8 PostgreSQL HTTP E2E | 9 lulus |
| Department HTTP E2E existing | 1 lulus |
| Department repository dan concurrency | 2 lulus |
| Vacancy repository | 6 lulus |
| Total run PostgreSQL berurutan | 18 lulus, 0 gagal, 0 skip |
| API typecheck | Lulus |
| ESLint source API dengan resolusi plugin workspace | Lulus, exit code 0 |
| Nest build | Lulus, exit code 0 |
| Git diff whitespace check | Lulus |

Perintah dari root repository

```powershell
pnpm.cmd --filter @repo/api exec tsx --test --test-concurrency=1 test/e2e/department-vacancy-postgresql.e2e.test.ts test/e2e/department-postgresql.e2e.test.ts test/infrastructure/prisma-job-vacancy.repository.test.ts test/infrastructure/prisma-department.repository.test.ts
node apps/api/node_modules/typescript/bin/tsc --noEmit -p apps/api/tsconfig.json
```

Eksekusi PostgreSQL dan HTTP loopback memerlukan akses di luar sandbox sesi ini.
Log Prisma unique constraint muncul dari skenario negatif duplicate code/slug yang
berhasil memverifikasi pemetaan error 409.

## Tahap berikutnya

Stage 4A.8 siap direview bersama bukti pengujian ini. Tahap berikutnya pada roadmap
adalah audit dan desain Stage 4B — Candidate & Public Application, termasuk profil
kandidat, submit lamaran, upload CV, storage dan idempotency.
