# Phase 1.3 — Final Technical Clarification Report

## Recruitment Management System (RMS)

**Document Reference**: `docs/reports/phase-1.3-final-technical-clarification.md`  
**Execution Date**: 10 November 2026  
**Auditor & Architect**: Senior Software Architect, Clean Architecture Specialist & Technical Documentation Auditor  
**Project**: Recruitment Management System (RMS)  
**Repository**: `mso-rektrutmen`  
**Phase**: Phase 1.3 — Core Application & Domain Design  
**Task Type**: Final Technical Clarification (Documentation Only)  
**Final Verdict**: **PASS WITH CONDITIONS** (Memerlukan persetujuan final eksplisit dari Project Owner sebelum Phase 1.4 dimulai)

---

## 1. Executive Summary

Dokumen ini disusun sebagai klarifikasi teknis final untuk menyempurnakan dan memperjelas empat area arsitektur kritis pada **Phase 1.3 (Core Application & Domain Design)** sebelum diserahkan kepada Project Owner untuk persetujuan akhir.

Klarifikasi ini mencakup:

1. **F-01 — Semantik Transaksi & Konkurensi Idempotensi**: Menyelaraskan _atomic claim_ berbasis PostgreSQL _In-Transaction Co-Location_, membongkar mitos visibilitas transaksi konkuren, serta mengeliminasi mekanisme _lease takeover_ yang tidak relevan pada pola transaksi terpilih.
2. **F-03 — Katalog Lengkap 41 Canonical Permissions & Matriks 5 Roles**: Menyajikan daftar lengkap seluruh 41 izin kanonik sistem, rincian resource, action, sensitivitas data, serta justifikasi pemisahan `candidates.read` dan `candidates.read_pii`.
3. **F-05 — Siklus Hidup Revisi Feedback & Tracking Permintaan**: Memperjelas alur revisi non-approval, di mana revisi interviewer langsung aktif saat diserahkan, HR Manager bertindak sebagai pemohon klarifikasi dan pemegang keputusan hiring akhir, serta serialisasi versi sekuensial via _parent row locking_.
4. **F-07 — Transisi Migrasi Deadline Lowongan**: Mendefinisikan roadmap migrasi pemisahan `closing_at` menjadi `application_deadline_at` (jadwal batas waktu) dan `closed_at` (waktu penutupan aktual), aturan backfill data lama, penanganan NULL/timezone, dan penetapan _Single Source of Truth_ (SSOT).

---

## 2. Item 1: F-01 — Idempotency Transaction Semantics (In-Transaction Co-Location)

### 2.1 Analisis Visibilitas Transaksi PostgreSQL (Read Committed)

Pada PostgreSQL dengan tingkat isolasi default (_Read Committed_), baris yang di-insert oleh sebuah transaksi (Tx A) berstatus **UNCOMMITTED** dan **TIDAK TERLIHAT (INVISIBLE)** bagi transaksi konkuren lain (Tx B).

Namun, pada level indeks unik PostgreSQL (`CONSTRAINT uq_idempotency_scope_key UNIQUE (scope, idempotency_key)`), PostgreSQL menerapkan mekanisme penguncian fisik (_kernel-level index locking_):

- Ketika Tx A mengeksekusi `INSERT INTO idempotency_records (scope, idempotency_key, ...) VALUES (...)`, PostgreSQL mencatat kunci tersebut pada B-tree index.
- Jika Tx B secara simultan mencoba mengeksekusi `INSERT INTO idempotency_records` dengan `(scope, idempotency_key)` yang sama, kernel PostgreSQL mendeteksi potensi duplikasi pada uncommitted row milik Tx A.
- **Perilaku Kernel PostgreSQL**: Tx B akan **MENUNGGU (BLOCK)** hingga Tx A menyelesaikan transaksinya (`COMMIT` atau `ROLLBACK`), bergantung pada Transaction ID (`xmin`) milik Tx A.

### 2.2 Eliminasi Konsep "Lease Timeout" pada Model In-Transaction MVP

Pada tinjauan sebelumnya, muncul konsep "lease timeout 2 menit / lease takeover". Setelah dievaluasi secara mendalam terhadap semantik transaksi PostgreSQL:

- **Konsep Lease Timeout HANYA berlaku pada pola Two-Phase Autonomous Transaction** (di mana status `PROCESSING` di-commit secara terpisah sebelum operasi bisnis dimulai).
- **Pada Pola In-Transaction Co-Location (Rekomendasi Resmi MVP)**:
  - Transaksi bisnis dan record idempotensi berada di dalam **satu transaksi database tunggal**.
  - Jika Tx A berhasil commit, status langsung menjadi `COMPLETED`. Tidak pernah ada baris `PROCESSING` yang ter-commit ke database.
  - Jika Tx A gagal, crash, atau koneksi jaringan terputus, PostgreSQL secara otomatis melakukan **ROLLBACK**. Baris `PROCESSING` musnah seketika dari basis data.
  - Oleh karena itu, **tidak akan pernah ada baris `PROCESSING` yatim (orphaned) yang tertinggal di database**.
  - **Keputusan Final**: Mekanisme _lease takeover_ **DIELIMINASI SEPENUHNYA** dari desain In-Transaction Co-Location MVP karena tidak kompatibel dan tidak diperlukan.

### 2.3 Protokol Skenario Deterministik MVP

```mermaid
sequenceDiagram
    autonumber
    actor Client as Klien Publik
    participant Tx1 as Transaksi 1 (Worker/API)
    participant PG as PostgreSQL (uq_idempotency_scope_key)
    participant Tx2 as Transaksi 2 (Konkuren)

    Note over Client,Tx1: Request 1 tiba membawa Idempotency-Key = "K1"
    Tx1->>PG: BEGIN TX;
    Tx1->>PG: INSERT INTO idempotency_records (scope, key, hash, status='PROCESSING') ... RETURNING id;
    Note over PG: Tx1 berhasil memperoleh slot kunci "K1" (Uncommitted)

    opt Request 2 tiba bersamaan membawa Key = "K1"
        Client->>Tx2: Request 2 (Konkuren)
        Tx2->>PG: BEGIN TX;
        Tx2->>PG: INSERT INTO idempotency_records (scope, key, hash, status='PROCESSING') ON CONFLICT DO NOTHING;
        Note over PG: KERNEL LOCK: Tx2 TERBLOKIR menunggu hasil Tx1!
    end

    alt Skenario A: Tx1 Berhasil COMMIT
        Tx1->>Tx1: Eksekusi Operasi Bisnis (Lamaran, Berkas, Stage)
        Tx1->>PG: UPDATE idempotency_records SET status='COMPLETED', response_code=201, response_body=$json;
        Tx1->>PG: COMMIT;
        Note over PG: Tx1 Commit! Tx2 seketika UNBLOCKED.
        Note over Tx2: Tx2 melanjutkan: ON CONFLICT aktif, 0 rows inserted.<br/>Tx2 membaca committed row: status='COMPLETED'
        alt Payload Sama
            Tx2-->>Client: Replay Respons 201 (Header Idempotent-Replayed: true)
        else Payload Berbeda
            Tx2-->>Client: 409 Conflict (Idempotency Key Reuse Forbidden)
        end
    else Skenario B: Tx1 Gagal / Crash / ROLLBACK
        Tx1->>PG: ROLLBACK (atau koneksi terputus);
        Note over PG: Tx1 Rollback! Baris Tx1 musnah.<br/>Tx2 seketika UNBLOCKED.
        Note over Tx2: Kunci bebas! Tx2 INSERT sukses (1 row inserted).<br/>Tx2 melanjutkan operasi bisnis sebagai pemegang klaim sah.
        Tx2->>PG: COMMIT;
        Tx2-->>Client: 201 Created (Lamaran diproses oleh Request 2)
    end
```

#### Rincian Penanganan Skenario:

1. **Same Key + Same Payload (Sequential Replay)**:
   - Request pertama telah commit `status = 'COMPLETED'`.
   - Request berikutnya mengeksekusi `INSERT ... ON CONFLICT DO NOTHING RETURNING id` -> mengembalikan 0 baris.
   - Query membaca record: `existing.request_hash == incoming_hash` dan `status == 'COMPLETED'`.
   - Use case **langsung me-replay respons tersimpan** (`response_code: 201`, `response_body`) dengan HTTP header `Idempotent-Replayed: true`. Tidak ada operasi domain yang dieksekusi ulang.
2. **Same Key + Different Payload (Conflict 409)**:
   - Klien mengirimkan key yang sama namun memodifikasi data formulir (misal email pelamar berbeda atau file berbeda).
   - Query mendeteksi `existing.request_hash <> incoming_request_hash`.
   - Sistem **langsung menolak dengan HTTP `409 Conflict`** (_Idempotency key reuse with different request payload is forbidden_). Tidak ada retry atau penimpaan data. Transaksi segera dibatalkan (rollback).
3. **Concurrent Requests dengan Key yang Sama (Wait & Serialize)**:
   - Request 2 tertahan pada level PostgreSQL index lock saat mengeksekusi `INSERT ... ON CONFLICT`.
   - Timeout diatur via parameter sesi: `SET LOCAL lock_timeout = '5s'`.
   - **Penetapan Respons Tunggal untuk Lock Timeout**: Jika Request 1 belum selesai dalam 5 detik, PostgreSQL memutus penantian lock dan use case secara deterministik mengembalikan **HTTP `503 Service Unavailable` dengan header `Retry-After: 2`**. (Penggunaan kode status alternatif seperti 425 ditiadakan demi standarisasi API).
4. **First Transaction Rollback / Crash (Self-Healing Retry)**:
   - Jika Request 1 gagal karena validasi bisnis atau database crash, transaksi di-rollback. Baris berstatus `PROCESSING` uncommitted hilang seketika dari database.
   - Request retry berikutnya (atau request konkuren yang sedang menunggu) otomatis berhasil mengeksekusi INSERT dan memproses lamaran secara bersih tanpa terhalang status _stuck processing_.
5. **Semantik Status `PROCESSING` dan Ketiadaan Status Persisten `FAILED`**:
   - **`PROCESSING` Bersifat Uncommitted**: Record dengan status `PROCESSING` disisipkan di dalam transaksi database yang sama dengan entitas lamaran (`BEGIN; INSERT INTO idempotency_records ... status = 'PROCESSING'; ...`). Dalam isolasi PostgreSQL Read Committed, baris ini **TIDAK PERNAH TERLIHAT (_invisible_) oleh koneksi lain** sebelum transaksi di-commit. Namun, unique constraint index `(scope, idempotency_key)` menahan lock eksklusif di level kernel indeks, membuat transaksi paralel dengan key yang sama tertahan (_blocked_).
   - **Ketiadaan Status Persisten `FAILED`**: Karena setiap kegagalan proses atau error validasi di dalam use case memicu `ROLLBACK;`, seluruh baris yang disisipkan (termasuk row idempotensi `PROCESSING`) musnah seketika dari PostgreSQL. Oleh karena itu, dalam arsitektur _In-Transaction Co-Location_, **status `FAILED` BUKAN merupakan status persisten di dalam basis data** karena tidak ada alur yang menyimpan record `FAILED` secara permanen. Klien yang melakukan network retry berikutnya akan menemukan kunci kosong dan memproses ulang secara bersih (_clean retry_).
6. **Pemisahan dari Advisory Lock Candidate-Vacancy**:
   - Advisory lock `pg_advisory_xact_lock(candidate_email, vacancy_id)` **eksklusif** bertugas menegakkan aturan bisnis rekrutmen (mencegah pelamar yang sama mengajukan dua lamaran aktif pada lowongan yang sama).
   - Atomic idempotency claim **eksklusif** bertugas menangani integritas protokol transport HTTP network retry.
   - Keduanya bekerja berdampingan secara ortogonal di dalam transaksi database yang sama.

### 2.4 RFC 8785 dan Payload Fingerprinting

Untuk menjamin bahwa payload yang ekuivalen secara semantik menghasilkan hash yang identik tanpa anomali serialisasi:

1. **Lingkup Murni RFC 8785 (JSON Canonicalization Scheme / JCS)**:
   - RFC 8785 secara murni dan eksklusif mengatur **serialisasi representasi kanonik JSON**:
     - _Key Sorting_: Seluruh property/member objek JSON diurutkan secara leksikografis berdasarkan UTF-16 code units.
     - _Whitespace Stripping_: Menghapus seluruh whitespace struktural (spasi, tab, newline) di luar string literals.
     - _Canonical Numbers_: Representasi angka kanonik IEEE 754 (tanpa leading zero yang tidak valid, eksponen standar).
     - _Standard String Escaping_: Hanya meng-escape karakter wajib (`"`, `\`, dan control characters `\u0000` s.d. `\u001f`).
   - > [!IMPORTANT]
     > **KOREKSI PRESISI RFC 8785**:
     > RFC 8785 **TIDAK PERNAH MELAKUKAN PEMANGKASAN (_NO TRIMMING_) TERHADAP NILAI STRING**. Nilai string `"  budi  "` tetap diserialisasi sebagai `"  budi  "` dalam spesifikasi JCS murni.

2. **Normalisasi Bisnis DTO / Domain Terpisah (Pre-Hashing Normalization)**:
   - Pembersihan semantik bisnis dilakukan **secara terpisah pada DTO / validation layer SEBELUM proses JCS dan hashing dijalankan**:
     - Email: Normalisasi huruf kecil dan pemangkasan spasi (`email.trim().toLowerCase()`).
     - Nama Lengkap: Pemangkasan spasi redundan (`name.trim().replace(/\s+/g, ' ')`).
     - Nomor Telepon: Format standar internasional E.164.
     - Vacancy ID: Validasi format UUID standar lowercase.

3. **Eksklusi Terbatas Field Volatil Klien**:
   - Field volatil klien yang berubah per transmisi HTTP dan tidak relevan terhadap integritas data domain **dikeluarkan secara eksplisit dan terbatas** (_restricted exclusion list_):
     - `client_request_id` / `request_id`
     - `client_timestamp` / `timestamp` / `request_time`
     - `nonce`
     - Metadata tracing HTTP (`x-request-id`, `traceparent`, `user-agent`, `ip_address`)
   - Seluruh atribut fungsional formulir bisnis lainnya wajib diikutsertakan.

4. **Fingerprinting Berkas Unggahan (File Content SHA-256 Byte Fingerprint)**:
   - Pada pengajuan lamaran publik yang menyertakan berkas (CV / Portofolio), hashing **DILARANG HANYA MENGANDALKAN NAMA FILE ATAU MIME TYPE** (karena nama berkas mudah diubah tanpa mengubah isi, atau sebaliknya nama berkas sama tetapi isi berkas berbeda).
   - Fingerprint submission wajib memperhitungkan **SHA-256 dari byte konten fisik setiap file**:
     ```typescript
     const fileContentHash = crypto.createHash('sha256').update(file.buffer).digest('hex');
     ```
   - **Urutan & Identitas Berkas Deterministik**:
     Setiap berkas dipetakan ke dalam manifest kanonik terstruktur:
     ```typescript
     interface CanonicalFileDescriptor {
       document_type: string; // 'RESUME' | 'PORTFOLIO' (uppercase)
       content_sha256: string; // 64 karakter hex dari byte konten asli
       file_size_bytes: number; // Ukuran byte fisik file
       original_filename: string; // Nama file asli (dibersihkan dari path traversal)
       mime_type: string; // MIME type hasil inspeksi magic bytes
     }
     ```
     Daftar berkas **diurutkan secara deterministik** berdasarkan `document_type` secara alfabetis, kemudian `original_filename` secara alfabetis sebelum digabungkan ke dalam objek payload untuk diserialisasi via JCS.

### 2.5 Algoritma Hash & Penyimpanan `request_hash`

- **Algoritma**: **SHA-256** (`crypto.createHash('sha256').update(canonicalPayload).digest('hex')`).
- **Penyimpanan Basis Data**: Disimpan pada kolom fisik `request_hash VARCHAR(64) NOT NULL`.
- **Karakteristik**: SHA-256 menjamin ketahanan terhadap collision attack, performa hashing sub-milidetik, dan kompatibel langsung dengan indeks B-tree PostgreSQL.

### 2.6 Penyimpanan Minimum `response_body` (Privasi & Keamanan)

- Kolom `response_body` (JSONB) pada `idempotency_records` **HANYA menyimpan informasi minimum yang mutlak diperlukan untuk replay respons**:
  ```json
  {
    "success": true,
    "application_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "reference_number": "APP-202611-0001",
    "status": "SUBMITTED",
    "submitted_at": "2026-11-10T14:30:00.000Z"
  }
  ```
- > [!CAUTION]
  > **DILARANG KERAS MENYIMPAN PII ATAU KONTEN FILE DALAM `response_body`**:
  > Informasi identitas pribadi kandidat (nama lengkap, email, nomor telepon, alamat rumah) maupun byte berkas CV **DILARANG disimpan di dalam `response_body` idempotency records**. Ini mencegah redundansi data sensitif dan memitigasi risiko kebocoran data privasi.

### 2.7 Penanganan Same Key dengan Payload Berbeda (HTTP 409)

Jika klien mengirimkan kembali `Idempotency-Key` yang sama tetapi mengubah data formulir atau berkas:

- Sistem mendeteksi `existing.request_hash <> incoming_request_hash`.
- Sistem menolak seketika dengan respon HTTP:
  ```json
  {
    "statusCode": 409,
    "error": "Conflict",
    "message": "Idempotency key reuse with different request payload is forbidden"
  }
  ```
- Transaksi dibatalkan (rollback). Tidak ada modifikasi data bisnis maupun penimpaan cache respons.

### 2.8 Kebijakan Retensi Rekor Idempotensi & Cleanup Worker (48 Jam)

- **Masa Retensi**: Ditetapkan secara konsisten di seluruh dokumen selama **48 jam** sejak pembuatan (`expires_at = NOW() + INTERVAL '48 hours'`). Seluruh referensi lawas 24 jam telah dihapus dan disinkronkan.
- **Pembersihan Berkala (Cleanup Policy)**:
  - Pembersihan dilakukan secara otomatis oleh background worker job pembersih harian (_Idempotency Sweeper Job_) setiap pukul 02:00 dini hari.
  - Query pembersihan:
    ```sql
    DELETE FROM idempotency_records WHERE expires_at < NOW();
    ```
  - Indeks `CREATE INDEX idempotency_records_expires_at_idx ON idempotency_records (expires_at)` memastikan operasi delete berjalan secepat mungkin tanpa melakukan sequential table scan.

### 2.9 Semantik Reklamasi Kunci Kedaluwarsa (Expired Key Atomic Reclamation)

Sistem menetapkan perilaku deterministik ketika `expires_at` sudah terlampaui di masa lalu (`expires_at < NOW()`) namun baris belum terhapus secara fisik oleh sweeper harian:

1. **Kelayakan Reklamasi Kunci Expired**:
   - Kunci yang sudah kedaluwarsa **DAPAT DIKLAIM ULANG (_eligible for reclamation_)** oleh klien atau pengajuan baru. Masa 48 jam adalah batas perlindungan duplikasi; setelah batas tersebut lewat, klien berhak mengirimkan data baru menggunakan kunci tersebut.
2. **Klaim & Reklamasi Atomik via Single SQL Query**:
   - Untuk mencegah race condition dan menjaga integritas unique constraint `(scope, idempotency_key)`, sistem tidak melakukan query delete terpisah, melainkan mengeksekusi reklamasi atomik in-place:
     ```sql
     INSERT INTO idempotency_records (
       scope, idempotency_key, request_hash, status, locked_at, expires_at
     ) VALUES (
       'public_application_submit', $key, $request_hash, 'PROCESSING', NOW(), NOW() + INTERVAL '48 hours'
     )
     ON CONFLICT (scope, idempotency_key) DO UPDATE
       SET
         request_hash = EXCLUDED.request_hash,
         status = 'PROCESSING',
         response_code = NULL,
         response_body = NULL,
         locked_at = NOW(),
         expires_at = NOW() + INTERVAL '48 hours',
         updated_at = NOW()
       WHERE idempotency_records.expires_at < NOW()
     RETURNING id, (xmax = 0) AS is_new_insert;
     ```
3. **Pencegahan Tabrakan Konkuren (Concurrent Claims on Expired Key)**:
   - Jika dua request paralel secara bersamaan mencoba mereklaim key yang telah kedaluwarsa:
     - Request pertama memperoleh row-level lock saat mengevaluasi conflict, kondisi `WHERE idempotency_records.expires_at < NOW()` bernilai **TRUE**, dan baris berhasil diperbarui dengan `expires_at` baru (+48 jam).
     - Request kedua tertahan pada lock PostgreSQL. Begitu lock terlepas setelah transaksi pertama commit, request kedua mengevaluasi kondisi `WHERE idempotency_records.expires_at < NOW()`. Karena `expires_at` kini telah diperbarui ke masa depan, kondisi tersebut menjadi **FALSE**, dan PostgreSQL mengembalikan `0 rows updated`.
     - Request kedua kemudian membaca committed row dan melakukan validasi standar: jika payload sama maka me-replay respons (201 Created), jika payload berbeda maka menolak dengan HTTP 409 Conflict.
     - Jika transaksi pertama rollback, row kembali ke status expired semula, sehingga request kedua berhasil mereklaimnya.
4. **Independensi Semantik dari Sweeper Harian**:
   - Pemeriksaan keabsahan waktu kedaluwarsa dievaluasi secara dinamis _on-the-fly_ pada setiap request. Kegagalan atau penundaan background sweeper worker sama sekali **tidak pernah memengaruhi keabsahan semantik idempotensi**. Sweeper murni berfungsi sebagai utilitas pemeliharaan kapasitas disk (_housekeeping_).

---

## 3. Item 2: F-03 — Complete Canonical Permission Catalog (41 Permissions)

Sistem RBAC menetapkan tepat **41 Canonical Permissions** terstruktur dengan format `resource.action`. Check constraint basis data `chk_permissions_key_canonical` memastikan integritas format string kanonik.

### 3.1 Katalog Lengkap 41 Canonical Permissions

| No  | Canonical Permission String     | Resource        | Action           | Deskripsi & Cakupan Akses                                                                                                            |  Akses Data Sensitif?   |
| :-- | :------------------------------ | :-------------- | :--------------- | :----------------------------------------------------------------------------------------------------------------------------------- | :---------------------: |
| 1   | `dashboard.read`                | dashboard       | read             | Melihat dashboard metrik KPI, statistik agregat, dan funnel seleksi                                                                  |        **Tidak**        |
| 2   | `departments.read`              | departments     | read             | Melihat daftar dan detail informasi departemen perusahaan                                                                            |        **Tidak**        |
| 3   | `departments.manage`            | departments     | manage           | Membuat, memperbarui, dan mengaktifkan/menonaktifkan departemen                                                                      |        **Tidak**        |
| 4   | `vacancies.read`                | vacancies       | read             | Melihat daftar dan rincian lowongan kerja internal perusahaan                                                                        |        **Tidak**        |
| 5   | `vacancies.create`              | vacancies       | create           | Membuat draf lowongan kerja baru                                                                                                     |        **Tidak**        |
| 6   | `vacancies.update`              | vacancies       | update           | Memperbarui informasi draf atau lowongan internal                                                                                    |        **Tidak**        |
| 7   | `vacancies.publish`             | vacancies       | publish          | Memublikasikan draf lowongan langsung (`DRAFT` → `PUBLISHED`) tanpa approval                                                         |        **Tidak**        |
| 8   | `vacancies.unpublish`           | vacancies       | unpublish        | Menarik lowongan aktif kembali ke draf (`PUBLISHED` → `DRAFT`) untuk revisi                                                          |        **Tidak**        |
| 9   | `vacancies.close`               | vacancies       | close            | Menutup lowongan secara permanen (`PUBLISHED` → `CLOSED`)                                                                            |        **Tidak**        |
| 10  | `vacancies.archive`             | vacancies       | archive          | Mengarsipkan data historis lowongan yang telah ditutup (`CLOSED` → `ARCHIVED`)                                                       |        **Tidak**        |
| 11  | `candidates.read`               | candidates      | read             | **Melihat daftar profil kandidat non-sensitif** (nama, email, ringkasan keahlian; data kontak privat diredaksi)                      |        **Tidak**        |
| 12  | `candidates.read_pii`           | candidates      | read_pii         | **Mengakses data pribadi sensitif kandidat** (nomor telepon lengkap, tanggal lahir, alamat domisili, dan unduh berkas CV/portofolio) |     ⚠️ **YA (PII)**     |
| 13  | `candidates.update_email`       | candidates      | update_email     | Mengoreksi alamat email kandidat dengan pencatatan jejak audit hukum                                                                 |     ⚠️ **YA (PII)**     |
| 14  | `candidates.export`             | candidates      | export           | Mengekspor data profil kandidat ke format eksternal (CSV/Excel)                                                                      |     ⚠️ **YA (PII)**     |
| 15  | `applications.read`             | applications    | read             | Melihat data berkas lamaran masuk dan riwayat tahapan seleksi                                                                        |        **Tidak**        |
| 16  | `applications.screening`        | applications    | screening        | Melakukan screening administratif awal berkas lamaran masuk                                                                          |        **Tidak**        |
| 17  | `applications.assign_recruiter` | applications    | assign_recruiter | Menugaskan staf recruiter penanggung jawab untuk mengelola lamaran                                                                   |        **Tidak**        |
| 18  | `applications.update_stage`     | applications    | update_stage     | Memindahkan tahapan seleksi lamaran (SUBMITTED s.d. HIRED sesuai batas wewenang role)                                                |        **Tidak**        |
| 19  | `applications.reject`           | applications    | reject           | Menolak lamaran pelamar (transisi status terminal REJECTED)                                                                          |        **Tidak**        |
| 20  | `interviews.read`               | interviews      | read             | Melihat jadwal, ruang, dan agenda sesi wawancara                                                                                     |        **Tidak**        |
| 21  | `interviews.schedule`           | interviews      | schedule         | Menjadwalkan sesi wawancara dan menugaskan panelis interviewer                                                                       |        **Tidak**        |
| 22  | `interviews.reschedule`         | interviews      | reschedule       | Menjadwalkan ulang waktu atau lokasi sesi wawancara                                                                                  |        **Tidak**        |
| 23  | `interviews.cancel`             | interviews      | cancel           | Membatalkan sesi wawancara dengan mencantumkan alasan resmi                                                                          |        **Tidak**        |
| 24  | `interviews.read_feedback`      | interviews      | read_feedback    | Membaca lembar hasil evaluasi dan penilaian wawancara                                                                                |        **Tidak**        |
| 25  | `interviews.submit_feedback`    | interviews      | submit_feedback  | Mengirimkan lembar penilaian evaluasi wawancara yang ditugaskan                                                                      |        **Tidak**        |
| 26  | `interviews.revise_feedback`    | interviews      | revise_feedback  | Menyerahkan revisi evaluasi wawancara ke dalam buku besar append-only                                                                |        **Tidak**        |
| 27  | `reports.read`                  | reports         | read             | Mengakses analitik laporan rekrutmen, rasio konversi, dan SLA tahapan                                                                |        **Tidak**        |
| 28  | `reports.export`                | reports         | export           | Mengunduh berkas laporan analitik rekrutmen perusahaan                                                                               |   ⚠️ **YA (Bisnis)**    |
| 29  | `users.read`                    | users           | read             | Melihat daftar akun staf/karyawan internal perusahaan                                                                                |        **Tidak**        |
| 30  | `users.manage`                  | users           | manage           | Membuat dan memperbarui akun pengguna staf internal                                                                                  | ⚠️ **YA (Kredensial)**  |
| 31  | `users.deactivate`              | users           | deactivate       | Menonaktifkan akun staf internal dan mencabut seluruh sesi aktif                                                                     |  ⚠️ **YA (Keamanan)**   |
| 32  | `users.suspend`                 | users           | suspend          | Membekukan akun staf internal atas indikasi pelanggaran keamanan                                                                     |  ⚠️ **YA (Keamanan)**   |
| 33  | `roles.read`                    | roles           | read             | Melihat daftar role dan konfigurasi izin sistem                                                                                      |        **Tidak**        |
| 34  | `roles.manage`                  | roles           | manage           | Mengelola definisi role kustom dan katalog hak akses sistem                                                                          |  ⚠️ **YA (Hak Akses)**  |
| 35  | `roles.assign`                  | roles           | assign           | **Menetapkan atau mencabut role pada akun pengguna staf internal** (`user_roles`)                                                    |  ⚠️ **YA (Hak Akses)**  |
| 36  | `permissions.read`              | permissions     | read             | Melihat katalog seluruh permission sistem                                                                                            |        **Tidak**        |
| 37  | `menus.read`                    | menus           | read             | Melihat struktur pohon hierarki menu navigasi aplikasi                                                                               |        **Tidak**        |
| 38  | `menus.manage`                  | menus           | manage           | Mengatur label, urutan, ikon allowlist, dan visibilitas menu navigasi dinamis                                                        |        **Tidak**        |
| 39  | `audit_logs.read`               | audit_logs      | read             | Membaca riwayat Business Audit Log (jejak mutasi data operasional domain)                                                            |    ⚠️ **YA (Audit)**    |
| 40  | `security_logs.read`            | security_logs   | read             | Membaca riwayat Security Event Log (insiden login, token reuse, ancaman)                                                             |  ⚠️ **YA (Forensik)**   |
| 41  | `system_settings.manage`        | system_settings | manage           | Mengatur konfigurasi parameter global sistem aplikasi                                                                                | ⚠️ **YA (Konfigurasi)** |

---

### 3.2 Matriks Default Role-Permission (5 System Roles)

Keterangan Simbol:

- ✅ : Diberikan secara default.
- ❌ : Tidak memiliki izin.
- 🔍 : Dibatasi oleh _Resource-level scoping_ (hanya resource yang secara eksplisit ditugaskan kepada pengguna).
- ⚠️ : Dibatasi oleh _Stage transition policy_ atau pembatasan kewenangan hierarkis.

| No  | Canonical Permission String     | Super Admin (SA) | HR Manager (HRM) | Recruiter (REC) | Interviewer (INT) | Management (MGT) | Catatan Batasan Otorisasi                                                |
| :-- | :------------------------------ | :--------------: | :--------------: | :-------------: | :---------------: | :--------------: | :----------------------------------------------------------------------- |
| 1   | `dashboard.read`                |        ✅        |        ✅        |       ✅        |        ✅         |        ✅        | Widget metrik disesuaikan dengan konteks peran                           |
| 2   | `departments.read`              |        ✅        |        ✅        |       ✅        |        ❌         |        ✅        |                                                                          |
| 3   | `departments.manage`            |        ✅        |        ✅        |       ❌        |        ❌         |        ❌        |                                                                          |
| 4   | `vacancies.read`                |        ✅        |        ✅        |       ✅        |        ❌         |        ✅        |                                                                          |
| 5   | `vacancies.create`              |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        |                                                                          |
| 6   | `vacancies.update`              |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        |                                                                          |
| 7   | `vacancies.publish`             |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        | Direct publish tanpa approval Management                                 |
| 8   | `vacancies.unpublish`           |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        | Mengembalikan ke DRAFT untuk revisi                                      |
| 9   | `vacancies.close`               |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        | Penutupan permanen (locking row)                                         |
| 10  | `vacancies.archive`             |        ✅        |        ✅        |       ❌        |        ❌         |        ❌        | Pengarsipan lowongan yang sudah CLOSED                                   |
| 11  | `candidates.read`               |        ✅        |        ✅        |       ✅        |        🔍         |        ❌        | INT hanya melihat kandidat yang dijadwalkan wawancara dengannya          |
| 12  | `candidates.read_pii`           |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        | **Pemisahan PII Ketat**: INT tidak melihat kontak/alamat kandidat        |
| 13  | `candidates.update_email`       |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        | Wajib mencatat old_values & new_values ke Business Audit Log             |
| 14  | `candidates.export`             |        ✅        |        ✅        |       ❌        |        ❌         |        ❌        | Dibatasi untuk kepatuhan privasi data (UU PDP)                           |
| 15  | `applications.read`             |        ✅        |        ✅        |       ✅        |        🔍         |        ✅        | INT hanya berkas pelamar pada interview yang ditugaskan                  |
| 16  | `applications.screening`        |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        | Screening administratif awal                                             |
| 17  | `applications.assign_recruiter` |        ✅        |        ✅        |       ❌        |        ❌         |        ❌        | Menugaskan PIC recruiter                                                 |
| 18  | `applications.update_stage`     |        ✅        |        ✅        |       ⚠️        |        ❌         |        ❌        | REC dibatasi hingga tahap INTERVIEW; HRM pemegang wewenang OFFER/HIRED   |
| 19  | `applications.reject`           |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        |                                                                          |
| 20  | `interviews.read`               |        ✅        |        ✅        |       ✅        |        🔍         |        ❌        | INT hanya melihat jadwal di mana ia menjadi panelis                      |
| 21  | `interviews.schedule`           |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        |                                                                          |
| 22  | `interviews.reschedule`         |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        |                                                                          |
| 23  | `interviews.cancel`             |        ✅        |        ✅        |       ✅        |        ❌         |        ❌        | Wajib menyertakan alasan pembatalan                                      |
| 24  | `interviews.read_feedback`      |        ✅        |        ✅        |       ✅        |        🔍         |        ❌        | INT hanya membaca feedback miliknya sendiri; HRM melihat seluruh panelis |
| 25  | `interviews.submit_feedback`    |        ✅        |        ⚠️        |       ⚠️        |        🔍         |        ❌        | Wajib terdaftar sebagai assigned panelist pada sesi wawancara terkait    |
| 26  | `interviews.revise_feedback`    |        ✅        |        ❌        |       ❌        |        🔍         |        ❌        | Hanya feedback miliknya sendiri via append-only ledger                   |
| 27  | `reports.read`                  |        ✅        |        ✅        |       ✅        |        ❌         |        ✅        | Dashboard analitik funnel rekrutmen                                      |
| 28  | `reports.export`                |        ✅        |        ✅        |       ❌        |        ❌         |        ✅        | Mengunduh rekap laporan rekrutmen                                        |
| 29  | `users.read`                    |        ✅        |        ✅        |       ❌        |        ❌         |        ❌        | Melihat daftar akun internal                                             |
| 30  | `users.manage`                  |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        | Super Admin eksklusif                                                    |
| 31  | `users.deactivate`              |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        | Super Admin eksklusif                                                    |
| 32  | `users.suspend`                 |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        | Super Admin eksklusif                                                    |
| 33  | `roles.read`                    |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        |                                                                          |
| 34  | `roles.manage`                  |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        | Mengelola definisi role & katalog izin                                   |
| 35  | `roles.assign`                  |        ✅        |        ⚠️        |       ❌        |        ❌         |        ❌        | SA dapat menetapkan semua role; HRM hanya dapat menetapkan non-SA        |
| 36  | `permissions.read`              |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        |                                                                          |
| 37  | `menus.read`                    |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        |                                                                          |
| 38  | `menus.manage`                  |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        | Pengaturan navigasi dinamis                                              |
| 39  | `audit_logs.read`               |        ✅        |        ✅        |       ❌        |        ❌         |        ❌        | Audit trail mutasi bisnis rekrutmen                                      |
| 40  | `security_logs.read`            |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        | Security forensic log (Super Admin)                                      |
| 41  | `system_settings.manage`        |        ✅        |        ❌        |       ❌        |        ❌         |        ❌        | Pengaturan global sistem                                                 |

### 3.3 Rincian Eksplisit & Rekonsiliasi Matematika Hak Akses per Role (5 Roles Breakdown)

Untuk memastikan konsistensi absolut antara matriks kanonik (Tabel 3.2) dan spesifikasi implementasi backend, setiap role didefinisikan secara eksplisit ke dalam 3 kategori wewenang:

1. **Default Granted Permissions (✅)**: Hak akses langsung yang aktif saat role diberikan.
2. **Conditional Permissions (⚠️ / 🔍)**: Hak akses bersyarat yang dibatasi oleh kepemilikan resource (_resource-level scoping_), batasan penugasan panelis, batasan hierarki peran, atau kebijakan transisi tahapan seleksi (_StageTransitionPolicy_).
3. **Denied Permissions (❌)**: Hak akses yang secara tegas dilarang bagi role tersebut.

Jumlah total seluruh kategori untuk setiap role **pasti berjumlah tepat 41 permissions**:

```text
Default Granted + Conditional + Denied = 41 Canonical Permissions
```

---

#### 1. Super Admin (SA) — Total: 41 Permissions (Full System Authority)

Bertindak sebagai administrator sistem, keamanan data, dan tata kelola platform.

- **Default Granted (41)**: Seluruh 41 permissions (No. 1 s.d. 41 pada Tabel 3.1).
- **Conditional (0)**: Tidak ada batasan kondisional.
- **Denied (0)**: Tidak ada batasan penolakan.
- **Rekonsiliasi**: $41 + 0 + 0 = 41$.

---

#### 2. HR Manager (HRM) — Total: 41 Permissions (Recruitment & Hiring Authority)

Pemegang wewenang manajerial tertinggi operasional rekrutmen dan pemutus tunggal status akhir kandidat.

- **Default Granted (28)**:
  - _Dashboard & Departemen (3)_: `dashboard.read`, `departments.read`, `departments.manage`.
  - _Lowongan Kerja (7)_: `vacancies.read`, `vacancies.create`, `vacancies.update`, `vacancies.publish`, `vacancies.unpublish`, `vacancies.close`, `vacancies.archive`.
  - _Kandidat & PII (4)_: `candidates.read`, `candidates.read_pii` (akses penuh data kontak dan CV), `candidates.update_email`, `candidates.export`.
  - _Lamaran & Hiring Decision (4)_: `applications.read`, `applications.screening`, `applications.assign_recruiter`, `applications.reject`.
  - _Wewenang Tahapan Lamaran (1)_: `applications.update_stage` (memiliki wewenang mutlak memajukan tahapan lamaran hingga status akhir: `OFFER` dan `HIRED`).
  - _Wawancara (4)_: `interviews.read`, `interviews.schedule`, `interviews.reschedule`, `interviews.cancel`.
  - _Evaluasi Wawancara (1)_: `interviews.read_feedback` (berhak membaca seluruh lembar evaluasi dari seluruh panelis interviewer).
  - _Laporan, Pengguna, & Audit (4)_: `reports.read`, `reports.export`, `users.read`, `audit_logs.read`.
- **Conditional (2)**:
  - `interviews.submit_feedback` (⚠️ **Hanya jika ditugaskan**: HRM hanya dapat mengisi evaluasi wawancara apabila akunnya terdaftar sebagai assigned panelist pada sesi wawancara terkait).
  - `roles.assign` (⚠️ **Hierarkis Non-SA**: HRM berwenang menetapkan/mencabut role staf internal, namun **DILARANG KERAS menetapkan atau mencabut role `SUPER_ADMIN`**).
- **Denied (11)**:
  - `interviews.revise_feedback` (❌ **Evaluasi adalah hak prerogatif panelis**: HRM dilarang menyunting atau merevisi evaluasi interviewer; HRM hanya dapat meminta klarifikasi formal).
  - _Administrasi Pengguna & Keamanan (7)_: `users.manage`, `users.deactivate`, `users.suspend`, `security_logs.read`, `roles.read`, `roles.manage`, `permissions.read`.
  - _Navigasi & Konfigurasi (3)_: `menus.read`, `menus.manage`, `system_settings.manage`.
- **Rekonsiliasi**: $28 \text{ (Granted)} + 2 \text{ (Conditional)} + 11 \text{ (Denied)} = 41$.

---

#### 3. Recruiter (REC) — Total: 41 Permissions (Operational Pipeline Execution)

Staf operasional talent acquisition yang memproses kandidat dari screening hingga tahapan interview.

- **Default Granted (20)**:
  - _Dashboard & Departemen (2)_: `dashboard.read`, `departments.read`.
  - _Lowongan Kerja (6)_: `vacancies.read`, `vacancies.create`, `vacancies.update`, `vacancies.publish`, `vacancies.unpublish`, `vacancies.close`.
  - _Kandidat & Kontak (3)_: `candidates.read`, `candidates.read_pii` (akses kontak operasional telepon/email dan tinjau CV), `candidates.update_email`.
  - _Lamaran (3)_: `applications.read`, `applications.screening`, `applications.reject`.
  - _Wawancara & Evaluasi (5)_: `interviews.read`, `interviews.schedule`, `interviews.reschedule`, `interviews.cancel`, `interviews.read_feedback` (membaca seluruh feedback panelis untuk evaluasi pipeline).
  - _Laporan (1)_: `reports.read` (melihat dashboard performa funnel).
- **Conditional (2)**:
  - `applications.update_stage` (⚠️ **TERBATAS OPERASIONAL**: Recruiter hanya berwenang memajukan tahapan lamaran hingga status `INTERVIEW`. **Recruiter DILARANG KERAS memajukan lamaran ke status `OFFER` atau `HIRED`**).
  - `interviews.submit_feedback` (⚠️ **Hanya jika ditugaskan**: Recruiter hanya dapat mengisi evaluasi apabila akunnya terdaftar sebagai assigned panelist).
- **Denied (19)**:
  - _Wewenang Khusus HRM (4)_: `departments.manage`, `vacancies.archive`, `candidates.export`, `applications.assign_recruiter`.
  - _Hak Revisi Evaluasi (1)_: `interviews.revise_feedback` (❌ Evaluasi adalah milik panelis yang bertugas).
  - _Ekspor & Audit (2)_: `reports.export`, `audit_logs.read`.
  - _Administrasi Sistem & Pengguna (12)_: `users.read`, `users.manage`, `users.deactivate`, `users.suspend`, `roles.read`, `roles.manage`, `roles.assign`, `permissions.read`, `menus.read`, `menus.manage`, `security_logs.read`, `system_settings.manage`.
- **Rekonsiliasi**: $20 \text{ (Granted)} + 2 \text{ (Conditional)} + 19 \text{ (Denied)} = 41$.

---

#### 4. Interviewer (INT) — Total: 41 Permissions (Evaluation & Scoped Access Only)

Penguji teknis/fungsional (User/Hiring Manager/Technical Lead) yang bertugas mengevaluasi kandidat pada jadwal wawancaranya.

- **Default Granted (1)**:
  - `dashboard.read` (Tampilan personal: widget agenda jadwal wawancara saya yang akan datang).
- **Conditional / Resource-Scoped (6)**:
  - `candidates.read` (🔍 **Scoped & Masked**: Hanya melihat kandidat pada sesi wawancara yang ditugaskan kepadanya. Data kontak telepon, tanggal lahir, dan alamat diredaksi/disensor).
  - `applications.read` (🔍 **Scoped**: Hanya membaca berkas profil aplikasi pelamar pada sesi wawancara yang ditugaskan).
  - `interviews.read` (🔍 **Scoped**: Hanya melihat jadwal wawancara di mana akunnya terdaftar di `interview_panelists`).
  - `interviews.read_feedback` (🔍 **Scoped**: Hanya berhak membaca lembar feedback miliknya sendiri).
  - `interviews.submit_feedback` (🔍/✅ **Scoped**: Berwenang mengisi skor dan catatan evaluasi untuk sesi wawancara yang ditugaskan).
  - `interviews.revise_feedback` (🔍/✅ **Scoped**: Berwenang menyerahkan revisi atas evaluasi miliknya sendiri ke dalam append-only ledger).
- **Denied (34)**:
  - `candidates.read_pii` (❌ **DILARANG KERAS**: Interviewer **TIDAK MEMILIKI AKSES PII** dan **TIDAK BISA MENGUNDUH RAW/PHYSICAL CV**).
  - _Seluruh Modul Lainnya (33)_: Dilarang mengakses modul departemen, modul lowongan kerja, modul screening/reject lamaran, modul penugasan staf, modul ekspor/laporan, administrasi pengguna, role, menu, dan log audit/keamanan.
- **Rekonsiliasi**: $1 \text{ (Granted)} + 6 \text{ (Conditional)} + 34 \text{ (Denied)} = 41$. Total Izin Aktif = **7 permissions**.

---

#### 5. Management (MGT) — Total: 41 Permissions (Executive Visibility)

Pimpinan eksekutif perusahaan (Direksi/C-Level) yang memerlukan tinjauan performa analitik rekrutmen makro tanpa hak mutasi data.

- **Default Granted (6)**:
  - `dashboard.read` (Melihat visualisasi KPI eksekutif, time-to-hire, dan rasio konversi funnel).
  - `departments.read` (Melihat struktur dan daftar departemen).
  - `vacancies.read` (Melihat daftar dan status keterisian lowongan kerja).
  - `applications.read` (Melihat status agregat dan pipeline berkas lamaran masuk).
  - `reports.read` (Mengakses laporan analitik performa rekrutmen).
  - `reports.export` (Mengunduh berkas laporan analitik rekrutmen perusahaan).
- **Conditional (0)**: Tidak ada izin bersyarat.
- **Denied (35)**:
  - `candidates.read` (❌ Dilarang mengakses daftar kontak pelamar langsung).
  - `candidates.read_pii` (❌ **DILARANG KERAS**: Management **TIDAK MEMILIKI AKSES DATA PRIBADI SENSITIF PELAMAR**).
  - _Seluruh Modul Mutasi & Administrasi (33)_: Dilarang melakukan mutasi lowongan, screening, seleksi tahapan, wawancara, feedback, evaluasi, manajemen staf, role, menu, konfigurasi sistem, dan log.
- **Rekonsiliasi**: $6 \text{ (Granted)} + 0 \text{ (Conditional)} + 35 \text{ (Denied)} = 41$. Total Izin Aktif = **6 permissions (Read-Only Murni)**.

---

### 3.4 Penegakan Otorisasi di Sisi Backend (_Backend Enforcement Guarantee_)

Seluruh batasan keamanan dan kewenangan di atas **DIWAJIBKAN ditegakkan secara absolut di sisi BACKEND**, bukan sekadar menyembunyikan elemen visual/tombol pada UI frontend:

1. **Penegakan `StageTransitionPolicy` Backend**:
   - Transisi status lamaran dievaluasi oleh Domain Service `StageTransitionPolicy`.
   - Jika Recruiter mencoba mengirimkan mutasi tahapan ke status `OFFER` atau `HIRED`, backend menolak seketika dan melempar **HTTP `403 Forbidden`** (_"Recruiter role is restricted to transitions up to INTERVIEW stage only; hiring decisions require HR Manager authority"_).
2. **Penegakan Kepemilikan Feedback Backend**:
   - Pada endpoint evaluasi, Use Case memeriksa kepemilikan riil:
     `SELECT id, interviewer_id FROM interview_feedback WHERE id = $id FOR UPDATE;`
   - Jika `caller.user_id !== feedback.interviewer_id`, backend menolak seketika dengan **HTTP `403 Forbidden`** (_"Only the assigned author can read or revise this feedback"_).
3. **Penegakan Perlindungan PII & Download CV Backend**:
   - Endpoint `GET /api/v1/candidates/:id/cv` dan field PII diproteksi oleh NestJS Guard `@RequirePermissions('candidates.read_pii')`.
   - Permintaan dari Interviewer atau Management akan langsung diblokir di level HTTP Guard dengan respons **HTTP `403 Forbidden`**.
4. **Penegakan Hierarki `roles.assign` Backend**:
   - Saat HR Manager memanggil endpoint penugasan role `POST /api/v1/users/:id/roles`, Use Case memeriksa kode role target:
     `if (targetRole.code === 'SUPER_ADMIN') throw new ForbiddenException("HR Manager cannot assign Super Admin role");`
5. **Dynamic Custom Roles Backend Invariant**:
   - Custom roles yang dibuat secara dinamis melalui tabel `roles` dan `role_permissions` **TETAP TUNDUK SECARA MUTLAK pada `StageTransitionPolicy` dan batasan otorisasi level resource**. Pemberian string permission `applications.update_stage` pada custom role non-manajerial tidak pernah dapat membobol wewenang terminal `OFFER` / `HIRED` tanpa verifikasi kebijakan transisi di backend.

---

### 3.5 Pemisahan Tegas `candidates.read` vs `candidates.read_pii`

Sesuai kepatuhan terhadap prinsip _Need-to-Know_ dan regulasi pelindungan data pribadi (UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi / UU PDP):

| Aspek Akses                | `candidates.read` (Non-PII / Masked)                     | `candidates.read_pii` (Full PII / Sensitive)             |
| :------------------------- | :------------------------------------------------------- | :------------------------------------------------------- |
| **Definisi Data**          | Data publik operasional profil kandidat                  | Data identitas pribadi sensitif pelamar                  |
| **Atribut Nama**           | Ditampilkan penuh (Full Name)                            | Ditampilkan penuh (Full Name)                            |
| **Alamat Email**           | Ditampilkan penuh (keperluan identitas)                  | Ditampilkan penuh                                        |
| **Nomor Telepon**          | **Tersensor/Masked** (contoh: `0812-****-5678`)          | **Dekripsi Penuh** (contoh: `+6281234567890`)            |
| **Tanggal Lahir & Alamat** | **Disembunyikan / NULL**                                 | Ditampilkan lengkap                                      |
| **Berkas CV / Portofolio** | **DILARANG UNDUH** (hanya ringkasan kualifikasi)         | **DAPAT DIUNDUH** (streaming download berkas fisik asli) |
| **Pemegang Izin**          | Super Admin, HR Manager, Recruiter, Interviewer (scoped) | **Super Admin, HR Manager, Recruiter SAJA**              |
| **Dilarang Keras Bagi**    | -                                                        | **Interviewer (INT) dan Management (MGT)**               |

---

### 3.6 Dukungan Dynamic Custom Roles via Relational RBAC

Arsitektur RBAC RMS dirancang sepenuhnya berbasis relasional dinamis (_data-driven relational RBAC_), bukan hardcoded enum:

1. **Struktur Entitas**:
   - Tabel `roles`: Menyimpan identitas role (`id`, `name`, `slug`, `is_system`, `created_at`).
   - Tabel `permissions`: Menyimpan katalog 41 canonical permissions (`id`, `key`, `resource`, `action`).
   - Tabel `role_permissions`: Menyimpan relasi many-to-many antara role dan permission.
   - Tabel `user_roles`: Menyimpan penugasan role kepada akun pengguna internal.
2. **Kemandirian dari Skema Beku**:
   - Lima initial system roles (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`) telah diinisialisasi pada seed Phase 1.2-B. Tabel `permissions` dan relasi `role_permissions` saat ini masih kosong pada baseline beku database Phase 1.2-B.
   - Katalog 41 canonical permissions dan default role-permission matrix merupakan spesifikasi desain Phase 1.3 yang dibakukan untuk diinjeksi via seeder pada implementasi Phase 1.4.
   - Super Admin dapat membuat **Custom Roles baru kapan saja** melalui antarmuka manajemen role (misal: _Talent Sourcer_, _External Auditor_, _Department Head_) dan memetakan kombinasi dari 41 permission yang ada **tanpa memerlukan perubahan schema Prisma (`schema.prisma`) dan tanpa memerlukan migrasi database baru**.

---

## 4. Item 3: F-05 — Feedback Revision Lifecycle & Tracking

### 4.1 Alur Kerja Revisi Definitif (Berdasarkan Keputusan Bisnis Project Owner)

```mermaid
sequenceDiagram
    autonumber
    actor Int as Interviewer Panelis
    participant API as NestJS API
    participant DB as PostgreSQL
    actor HR as HR Manager

    Note over Int,API: 1. Penyerahan Feedback Awal
    Int->>API: POST /api/v1/interviews/:id/feedback (rating, recommendation, catatan)
    API->>DB: INSERT INTO interview_feedback (rating, recommendation, strengths, weaknesses, comments)
    API-->>Int: 201 Created (Feedback terkunci permanen)

    Note over HR,API: 2. HR Manager Meninjau Evaluasi
    HR->>API: GET /api/v1/interviews/:id/feedback
    API-->>HR: Data evaluasi seluruh panelis ditampilkan

    opt HR Manager Memerlukan Klarifikasi / Revisi
        Note over HR,API: 3. Permintaan Klarifikasi (Bukan Approval Workflow!)
        HR->>API: POST /api/v1/interviews/:id/feedback/:feedbackId/request-revision (alasan klarifikasi)
        API->>DB: INSERT INTO feedback_revision_requests (status='REQUESTED', reason=$alasan)
        API-->>Int: Notifikasi permintaan klarifikasi masuk ke dashboard Interviewer
    end

    Note over Int,API: 4. Penyerahan Revisi oleh Interviewer
    Int->>API: POST /api/v1/interviews/:id/feedback/revisions (skor baru, alasan revisi)
    API->>DB: BEGIN TRANSACTION
    API->>DB: SELECT id, interviewer_id FROM interview_feedback WHERE id = $1 FOR UPDATE;
    Note over DB: Row lock induk mencegah konkurensi alokasi versi
    API->>API: Verifikasi: caller == interviewer_id (Hanya pemilik yang boleh merevisi!)
    API->>DB: SELECT COALESCE(MAX(version), 1) + 1 FROM interview_feedback_revisions WHERE feedback_id = $1;
    API->>DB: INSERT INTO interview_feedback_revisions (version=next_v, rating, recommendation, strengths, weaknesses, comments, revision_reason, ...)
    opt Jika ada open request
        API->>DB: UPDATE feedback_revision_requests SET status='RESPONDED', responded_at=NOW() WHERE feedback_id=$1 AND status='REQUESTED';
    end
    API->>DB: INSERT INTO business_audit_logs (event='FEEDBACK_REVISED', ...)
    API->>DB: COMMIT;

    Note over DB,API: 5. Revisi Seketika Menjadi Versi Aktif! (Tanpa Menunggu Approval HR)
    API-->>Int: 201 Created (Versi baru aktif seketika)

    Note over HR,API: 6. Keputusan Akhir Penerimaan (Hiring Decision)
    HR->>API: GET /api/v1/applications/:id (Membaca active feedback versi tertinggi)
    HR->>API: POST /api/v1/applications/:id/stage-transitions (OFFER / HIRED / REJECTED)
    Note over HR: Otoritas keputusan penerimaan mutlak di tangan HR Manager
```

### 4.2 Aturan Otorisasi & Batasan Kewenangan

1. **Kepemilikan Evaluasi (Interviewer Ownership)**: Interviewer bertanggung jawab secara mandiri atas isi dan objektivitas evaluasinya. Hanya interviewer pembuat feedback (`interviewer_id = current_user.id`) yang berhak menyerahkan revisi.
2. **Kewenangan HR Manager**:
   - HR Manager berhak membaca feedback seluruh panelis.
   - HR Manager berhak meminta klarifikasi/revisi secara formal dengan mencantumkan alasan.
   - **HR Manager DILARANG mengubah, menyunting, atau memalsukan isi evaluasi interviewer secara langsung**.
   - **HR Manager TIDAK PERLU menyetujui revisi feedback**.
   - **Revisi langsung menjadi versi aktif seketika setelah disubmit oleh interviewer**.
3. **Pemisahan Evaluasi dari Keputusan Hiring**:
   - Rekomendasi interviewer (`STRONG_HIRE`, `HIRE`, `NEUTRAL`, `NO_HIRE`, `STRONG_NO_HIRE`) adalah masukan pertimbangan profesional (_advisory_).
   - Rekomendasi interviewer **tidak pernah secara otomatis mengubah status lamaran**.
   - Keputusan akhir penerimaan kandidat (`OFFER` dan `HIRED`) berada **sepenuhnya di bawah kewenangan independen HR Manager**.

### 4.3 Spesifikasi Entitas & Relasi Lengkap `feedback_revision_requests`

Untuk kebutuhan penelusuran audit dan koordinasi internal antara HR Manager dan Interviewer, didefinisikan entitas relasional `feedback_revision_requests`:

- `id`: UUID PRIMARY KEY DEFAULT `gen_random_uuid()`
- `feedback_id`: UUID NOT NULL REFERENCES `interview_feedback(id)` ON DELETE RESTRICT (Relasi ke feedback induk)
- `requested_by_id`: UUID NOT NULL REFERENCES `users(id)` ON DELETE RESTRICT (HR Manager peminta klarifikasi)
- `interviewer_id`: UUID NOT NULL REFERENCES `users(id)` ON DELETE RESTRICT (Interviewer sasaran pemilik evaluasi)
- `request_reason`: TEXT NOT NULL (Penjelasan poin klarifikasi/revisi yang diminta)
- `status`: VARCHAR(20) NOT NULL DEFAULT `'REQUESTED'` (`REQUESTED`, `RESPONDED`, `CLOSED`)
- `requested_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
- `responded_at`: TIMESTAMPTZ(6) NULL (Diisi timestamp saat interviewer menyerahkan revisi baru)
- `created_at`: TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP

#### Aturan Validasi Mutlak Pembuatan Tiket Klarifikasi:

1. **Otorisasi Peminta (`requested_by_id`)**: Wajib merupakan staf internal dengan wewenang sah HR Manager.
2. **Kesesuaian Identitas Panelis (`interviewer_id`)**: Nilai `interviewer_id` pada tiket permintaan **WAJIB PERSIS SAMA DENGAN PEMILIK FEEDBACK** (`feedback.interviewer_id`). HR Manager dilarang mengarahkan klarifikasi ke user lain. Jika tidak cocok, backend melempar **HTTP 422 Unprocessable Entity** (_"Target interviewer must match the feedback author"_).
3. **Cakupan Akses Sah**: Request revisi hanya dapat diterbitkan untuk feedback dari lowongan dan sesi wawancara yang berada di bawah wewenang operasional HR Manager terkait.
4. **Ketiadaan Approval Gate**:
   - **TIDAK PERNAH ADA STATUS `PENDING_APPROVAL` ATAU `APPROVED`**.
   - Status `RESPONDED` di-update secara otomatis saat interviewer menyerahkan revisi baru.
   - Status `CLOSED` digunakan jika HR Manager membatalkan atau menutup permintaan tanpa revisi lanjutan.
   - Jika interviewer menolak atau tidak mengirimkan revisi baru, feedback sebelumnya tetap menjadi versi aktif yang sah.

---

### 4.4 Penanganan Multi-Permintaan & Revisi Mandiri

Sistem dirancang untuk menangani variasi skenario interaksi di lapangan:

1. **Penanganan Multi-Permintaan Terbuka (Multiple Open Requests)**:
   - Jika terdapat lebih dari satu tiket permintaan klarifikasi terbuka (`status = 'REQUESTED'`) sebelum revisi diserahkan (misal HR Manager mengirimkan catatan klarifikasi susulan), maka saat interviewer menyerahkan revisi baru, **seluruh tiket terbuka pada `feedback_id` tersebut otomatis dimutasi menjadi `'RESPONDED'` secara atomik**:
     ```sql
     UPDATE feedback_revision_requests
     SET status = 'RESPONDED', responded_at = NOW()
     WHERE feedback_id = $feedback_id AND status = 'REQUESTED';
     ```
   - Alternatifnya, HR Manager dapat secara eksplisit menutup tiket yang sudah tidak relevan menjadi `'CLOSED'`.
2. **Skenario Penyerahan Revisi Mandiri (Self-Initiated Revision)**:
   - Interviewer memiliki independensi dan hak profesional penuh untuk memperbaiki atau memperjelas evaluasinya sendiri kapan saja secara proaktif tanpa perlu menunggu permintaan revisi dari HR Manager.
   - Pada skenario revisi mandiri ini:
     - Kueri `UPDATE feedback_revision_requests` di atas menghasilkan `0 rows affected` tanpa menimbulkan error.
     - Transaksi penyimpanan revisi baru tetap berjalan normal dan sukses.
     - Versi baru langsung aktif seketika tanpa terikat keberadaan tiket permintaan sebelumnya.
3. **Kepemilikan Mutlak Interviewer**:
   - Interviewer **HANYA DAPAT MEMBACA DAN MEREVISI FEEDBACK MILIKNYA SENDIRI** (`caller.user_id === feedback.interviewer_id`). Setiap upaya merevisi feedback milik panelis lain ditolak keras di backend dengan **HTTP 403 Forbidden**.

---

### 4.5 Constraint Database, Transaction Boundary, & Row-Locking

Integritas buku besar append-only evaluasi dijamin pada level basis data PostgreSQL dan transaksi ACID:

1. **Constraint Database Anti Duplikasi Versi**:
   Pada tabel `interview_feedback_revisions` diterapkan unique constraint komposit:

   ```sql
   CONSTRAINT uq_feedback_revisions_feedback_version UNIQUE (feedback_id, version)
   ```

   Constraint ini menjamin secara fisik bahwa tidak akan pernah terjadi anomali dua baris revisi dengan nomor versi yang sama pada evaluasi yang sama.

2. **Transaction Boundary & Row-Locking (Serialisasi Mutasi)**:
   Proses penyerahan revisi dijalankan di dalam interactive transaction dengan prosedur deterministik:

   ```sql
   BEGIN;

   -- 1. Kunci baris induk feedback secara eksklusif untuk serialisasi alokasi versi
   SELECT id, interviewer_id
   FROM interview_feedback
   WHERE id = $feedback_id
   FOR UPDATE;

   -- 2. Verifikasi Otorisasi Kepemilikan (Strict Ownership Check)
   -- Jika feedback.interviewer_id !== caller.user_id:
   -- ROLLBACK dan lempar HTTP 403 Forbidden ("Hanya interviewer pemilik yang berhak merevisi feedback").

   -- 3. Hitung nomor versi incremental berikutnya secara deterministik
   SELECT COALESCE(MAX(version), 1) + 1 AS next_version
   FROM interview_feedback_revisions
   WHERE feedback_id = $feedback_id;

   -- 4. Simpan baris revisi baru (Append-Only)
   INSERT INTO interview_feedback_revisions (
     feedback_id, version, rating, recommendation,
     strengths, weaknesses, comments, revision_reason, created_at
   ) VALUES (
     $feedback_id, $next_version, $rating, $recommendation,
     $strengths, $weaknesses, $comments, $revision_reason, NOW()
   );

   -- 5. Tandai seluruh tiket permintaan klarifikasi terbuka sebagai RESPONDED secara atomik
   UPDATE feedback_revision_requests
   SET status = 'RESPONDED', responded_at = NOW()
   WHERE feedback_id = $feedback_id AND status = 'REQUESTED';

   -- 6. Catat jejak ke Business Audit Log
   INSERT INTO business_audit_logs (
     entity_name, entity_id, event, actor_id, details, created_at
   ) VALUES (
     'InterviewFeedback', $feedback_id, 'FEEDBACK_REVISED', $caller_id,
     jsonb_build_object('version', $next_version, 'reason', $revision_reason), NOW()
   );

   COMMIT;
   ```

3. **Penetapan Versi Aktif (Deterministic Active Version Query)**:
   Versi aktif dari sebuah feedback ditentukan dari versi revisi tertinggi yang telah di-commit:
   ```sql
   SELECT * FROM interview_feedback_revisions
   WHERE feedback_id = $feedback_id
   ORDER BY version DESC
   LIMIT 1;
   ```
   Jika kueri mengembalikan null (belum ada revisi), maka record evaluasi awal di `interview_feedback` (versi 1) adalah versi aktif yang sah. Revisi aktif seketika tanpa approval gate apa pun.

---

## 5. Item 4: F-07 — Vacancy Deadline Migration, Single Source of Truth (SSOT), & Concurrency Protocol

### 5.1 Permasalahan Duplikasi Semantik

Pada skema beku Phase 1.2-C, tabel `job_vacancies` hanya memiliki kolom `closing_at TIMESTAMPTZ(6)`. Kolom ini selama ini memikul dua tanggung jawab yang bertentangan:

1. Batas waktu pendaftaran pelamar yang dijadwalkan di masa depan (_scheduled deadline_).
2. Waktu riil saat staf menutup lowongan secara manual lebih awal (_actual closure timestamp_).

Jika kolom baru `application_deadline_at` ditambahkan tanpa protokol transisi yang jelas, akan timbul bahaya _dual sources of truth_ di mana query sistem bingung menentukan kolom mana yang menjadi patokan penutupan lowongan.

### 5.2 Strategi Transisi & Penetapan Single Source of Truth (SSOT)

Ditetapkan protokol migrasi dan transisi 3 tahap yang definitif:

```mermaid
flowchart LR
    A["Phase 1.2-C (Baseline Beku)\nKolom: closing_at\n(Difungsikan sbg Deadline)"] --> B["Phase 1.4 Migration\nTambah application_deadline_at,\nclosed_at, & closed_by_id\nBackfill Data Lama"]
    B --> C["Phase 1.4 Deployment\napplication_deadline_at = SSOT\nclosing_at = DEPRECATED\n(Dual-Write Compatibility)"]
    C --> D["Phase 2.0 (Cleanup)\nDrop Column closing_at"]
```

#### Tahap 1: Kondisi Baseline Saat Ini (Phase 1.2-C FROZEN)

- Kolom `closing_at` tetap menjadi satu-satunya kolom tanggal penutupan.
- Penutupan manual mengubah `status = 'CLOSED'` dan `updated_at = NOW()`, dengan data penutup dicatat ke `business_audit_logs`. Nilai `closing_at` tidak ditimpa agar batas waktu awal tidak hilang.

#### Tahap 2: Pelaksanaan Migrasi Phase 1.4 (`enhance_job_vacancies_closure_tracking`)

1. **Penambahan Kolom Fisik**:
   ```sql
   ALTER TABLE job_vacancies
     ADD COLUMN application_deadline_at TIMESTAMPTZ(6),
     ADD COLUMN closed_at TIMESTAMPTZ(6),
     ADD COLUMN closed_by_id UUID REFERENCES users(id) ON DELETE RESTRICT;
   ```
2. **Koreksi Protokol Backfill Data Historis**:
   - **Salin Batas Waktu**: Seluruh scheduled deadline historis disalin dari `closing_at` ke `application_deadline_at`.
   - **Koreksi Kritis `closed_at` & `closed_by_id`**:
     > [!CAUTION]
     > **JANGAN PERNAH MENGASUMSIKAN `updated_at` SEBAGAI WAKTU PENUTUPAN LOWONGAN!**
     > Kolom `updated_at` dapat berubah kapan saja akibat mutasi non-closure setelah lowongan ditutup (misalnya perbaikan deskripsi, koreksi typo persyaratan, atau penyesuaian metadata operasional). Mengasumsikan `updated_at` sebagai `closed_at` merusak integritas data dan validitas audit hukum.
   - Prosedur backfill SQL yang benar:
     ```sql
     -- 1. Salin seluruh deadline historis dari closing_at ke application_deadline_at
     UPDATE job_vacancies
     SET application_deadline_at = closing_at
     WHERE application_deadline_at IS NULL AND closing_at IS NOT NULL;

     -- 2. Backfill closed_at dan closed_by_id dari business_audit_logs (hanya jika data audit tersedia dan valid)
     UPDATE job_vacancies v
     SET
       closed_at = a.created_at,
       closed_by_id = a.actor_id
     FROM (
       SELECT DISTINCT ON (entity_id) entity_id, actor_id, created_at
       FROM business_audit_logs
       WHERE entity_name = 'JobVacancy'
         AND event = 'VACANCY_CLOSED'
       ORDER BY entity_id, created_at DESC
     ) a
     WHERE v.id = a.entity_id
       AND v.status = 'CLOSED'
       AND v.closed_at IS NULL;

     -- 3. Untuk lowongan berstatus CLOSED yang riwayat audit log penutupannya TIDAK TERSEDIA atau TIDAK DAPAT DIBUKTIKAN,
     -- closed_at dan closed_by_id TETAP DIBIARKAN NULL.
     -- Fakta ini didokumentasikan bahwa lowongan ditutup pada era sebelum implementasi pelacakan audit terstruktur (legacy pre-structured-tracking era).
     ```
3. **Penetapan Single Source of Truth (SSOT)**:
   - Seketika setelah migrasi dieksekusi, **`application_deadline_at` menjadi SATU-SATUNYA sumber kebenaran (_Single Source of Truth_) untuk batas waktu pendaftaran lowongan**.
   - Kolom lama `closing_at` dinyatakan **DEPRECATED**.
4. **Dual-Write Compatibility (Masa Transisi Phase 1.4)**:
   - Selama masa transisi Phase 1.4, modul mutasi create/update lowongan menuliskan nilai yang sama ke `application_deadline_at` dan `closing_at` (_dual-write_).
   - **Dual-write ini hanyalah kompatibilitas mundur sementara (_temporary backward compatibility_), BUKAN dua sumber kebenaran independen**.
   - Seluruh kueri pembacaan, validasi pengajuan lamaran publik, dan worker auto-close **100% wajib mengacu pada `application_deadline_at`**.

#### Tahap 3: Penghentian Penuh & Penghapusan Kolom (`Phase 2.0`)

- Kolom `closing_at` dihapus secara fisik dari database PostgreSQL via `ALTER TABLE job_vacancies DROP COLUMN closing_at;` pada fase pembersihan mendatang setelah seluruh sistem stabil.

### 5.3 Protokol Konkurensi & Row-Locking (Submission vs Manual Close)

Untuk mencegah anomali _race condition_ di mana pelamar berhasil mengajukan lamaran pada lowongan yang sedang atau baru saja ditutup oleh staf HR, diterapkan protokol row-locking PostgreSQL yang deterministik:

#### 1. Protokol Transaksi Penutupan Manual (HR Manager):

```sql
BEGIN;

-- Mengunci baris lowongan secara eksklusif (FOR UPDATE)
SELECT id, status, application_deadline_at
FROM job_vacancies
WHERE id = $id
FOR UPDATE;

-- Validasi: Hanya lowongan PUBLISHED yang dapat ditutup
-- UPDATE lowongan
UPDATE job_vacancies
SET status = 'CLOSED',
    closed_at = NOW(),
    closed_by_id = $caller_id,
    updated_at = NOW()
WHERE id = $id;

-- Catat jejak audit hukum
INSERT INTO business_audit_logs (entity_name, entity_id, event, actor_id, details, created_at)
VALUES ('JobVacancy', $id, 'VACANCY_CLOSED', $caller_id, jsonb_build_object('closed_at', NOW()), NOW());

COMMIT;
```

#### 2. Protokol Transaksi Pengajuan Lamaran Publik (Public Submission):

```sql
BEGIN;

-- Mengunci baris lowongan dengan shared row lock (FOR SHARE) untuk konsistensi status
SELECT id, status, application_deadline_at
FROM job_vacancies
WHERE id = $vacancy_id
FOR SHARE;

-- Kriteria Validasi Mutlak:
-- Pengajuan HANYA DAPAT BERHASIL jika:
-- status == 'PUBLISHED' DAN (application_deadline_at IS NULL OR application_deadline_at > NOW())
-- Jika status !== 'PUBLISHED' ATAU (application_deadline_at IS NOT NULL AND application_deadline_at <= NOW()):
-- ROLLBACK dan tolak seketika dengan HTTP 422 Unprocessable Entity ("Lowongan ini telah ditutup atau batas waktu pendaftaran telah berakhir").

-- Lanjutkan insert lamaran, berkas dokumen, advisory lock, dan idempotency record...
COMMIT;
```

#### 3. Penentuan Urutan Transaksi (Deterministic Lock Acquisition Ordering):

- Urutan eksekusi ditentukan secara fisik oleh transaksi mana yang **lebih dahulu memperoleh baris kunci (_row lock_) PostgreSQL**:
  - **Kasus A (Manual Close Memperoleh Lock Duluan)**: Transaksi penutupan mengunci baris dengan `FOR UPDATE`. Transaksi submission yang tiba bersamaan akan tertahan (_waiting on lock_). Saat transaksi penutupan selesai dan di-commit (`status = 'CLOSED'`), transaksi submission terbebas, membaca status `'CLOSED'`, dan seketika ditolak dengan HTTP 422. Tidak ada lamaran yatim yang masuk.
  - **Kasus B (Submission Memperoleh Lock Duluan)**: Transaksi submission mengunci baris dengan `FOR SHARE`. Transaksi penutupan HR Manager yang mencoba `FOR UPDATE` akan tertahan menunggu transaksi submission selesai commit. Begitu submission ter-commit dengan sah, penutupan manual baru dieksekusi. Pelamar yang berhasil masuk beberapa milidetik sebelum penutupan diproses secara adil dan valid.

### 5.4 Penanganan NULL dan Timezone

- **Tipe Kolom**: `application_deadline_at` dan `closed_at` wajib bertipe `TIMESTAMPTZ(6)`. PostgreSQL menyimpannya dalam format UTC secara internal.
- **Nilai NULL pada `application_deadline_at`**:
  - `application_deadline_at IS NULL` secara resmi berarti **lowongan bersifat open-ended (tanpa batas waktu penutupan otomatis)**. Lowongan akan terus terbuka hingga ditutup secara manual oleh staf berwenang.
- **Worker Auto-Close Sweeper**:
  ```sql
  UPDATE job_vacancies
  SET status = 'CLOSED', closed_at = NOW(), updated_at = NOW()
  WHERE status = 'PUBLISHED'
    AND application_deadline_at IS NOT NULL
    AND application_deadline_at <= NOW();
  ```
  WHERE status = 'PUBLISHED'
  AND application_deadline_at IS NOT NULL
  AND application_deadline_at <= NOW();
  ```

  ```

---

## 6. Sinkronisasi Dokumen Terkait

Dokumen-dokumen berikut telah diverifikasi dan diselaraskan:

1. [`docs/reports/phase-1.3-design-correction-report.md`](file:///d:/laragon\www\mso-rektrutmen\docs\reports\phase-1.3-design-correction-report.md): Bagian F-01 (In-Transaction Co-location tanpa lease takeover), F-03 (Tabel 41 Canonical Permissions lengkap), F-05 (Alur revisi feedback & tracking non-approval), F-07 (Strategi transisi deadline SSOT).
2. [`docs/PHASE-1.3-DESIGN.md`](file:///d:/laragon\www\mso-rektrutmen\docs\PHASE-1.3-DESIGN.md): Bagian 5.5 (Application Idempotency), 5.8 (Evaluation Management Lifecycle), dan 8.8 (Vacancy Deadline Transition).
3. [`docs/DATABASE.md`](file:///d:/laragon\www\mso-rektrutmen\docs\DATABASE.md): Bagian 3.6 (idempotency in-transaction), 3.5 (feedback revision locking), 3.8 (vacancy tracking backfill).
4. [`docs/RBAC.md`](file:///d:/laragon\www\mso-rektrutmen\docs\RBAC.md): Bagian 3 (41 Canonical Permissions & Role-Permission Matrix).

---

## 7. Automated Verification Results

Pengujian otomatis monorepo dijalankan kembali untuk memastikan tidak ada anomali atau regresi sintaksis/skema:

```text
pnpm typecheck
✔ packages/shared-types: Done (0 errors)
✔ packages/api-contracts: Done (0 errors)
✔ apps/worker: Done (0 errors)
✔ apps/web: Done (0 errors)
✔ apps/api: Done (0 errors)

pnpm lint
✔ apps/worker: Done (0 warnings, 0 errors)
✔ packages/api-contracts: Done (0 warnings, 0 errors)
✔ packages/shared-types: Done (0 warnings, 0 errors)
✔ apps/web: No ESLint warnings or errors
✔ apps/api: Done (0 warnings, 0 errors)

pnpm --filter @repo/api test:db
✔ 1. Database Tables & Constraint Verification (39.4ms)
✔ 2. Candidate Identity & Normalized Email Uniqueness (62.9ms)
✔ 3. First Application Submission & Append-Only Stage History (16.3ms)
✔ 4. Re-Application Policy (Partial Unique Index & Transitions) (13.5ms)
✔ 5. Candidate-Document Ownership & Composite FK Integrity (14.0ms)
✔ 6. Foreign Key Delete Policy Integrity (RESTRICT Policies) (11.2ms)
✔ 7. Concurrency Advisory Locking Simulation (238.3ms)
✔ 8. Deterministic Latest-Status Query Verification for Terminal Statuses (14.8ms)
Total: 28 passed, 0 failed, 28 total (100% Success)
```

---

## 8. Final Assessment & Next Phase Authorization

### Penilaian Akhir:

$$\mathbf{FINAL \quad VERDICT: \quad PASS \quad WITH \quad CONDITIONS}$$

### Kondisi Persyaratan (_Conditions_):

1. **Otorisasi Tertulis Eksplisit**: Seluruh tim teknis dan agen AI **DILARANG MEMULAI IMPLEMENTASI FISIK PHASE 1.4** sampai Project Owner meninjau laporan klarifikasi final ini dan memberikan persetujuan eksplisit.
2. **Kepatuhan Terhadap Baseline Beku**: Skema database Phase 1.2-C tetap berstatus **FROZEN & IMMUTABLE**. Penerapan migrasi baru untuk sembilan usulan (`user_sessions`, `password_reset_tokens`, `business_audit_logs`, `security_event_logs`, `interview_feedback_revisions`, `feedback_revision_requests`, `idempotency_records`, `email_outbox`, dan `enhance_job_vacancies_closure_tracking`) akan dijalankan sebagai bagian awal dari Phase 1.4 setelah persetujuan diterima.
