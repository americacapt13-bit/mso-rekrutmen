# Idempotency Protocol & Request Fingerprinting Specification — Phase 1.4-B

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design  
**Status:** DRAFT SPECIFICATION — PRE-IMPLEMENTATION  
**Tanggal:** 17 November 2026  
**Dokumen Pendukung:** RFC 8785 JSON Canonicalization Scheme (JCS) & Idempotency Architecture  

---

## 1. Pendahuluan & Prinsip Desain Protokol Idempotensi

Protokol Idempotensi pada Recruitment Management System (RMS) dirancang khusus untuk melindungi mutasi data kritis (terutama pengajuan lamaran publik `SubmitPublicApplicationUseCase`) dari pengiriman ganda akibat:
1. *Network transient retries* (klien atau proxy mencoba mengirim ulang request karena koneksi timeout).
2. *User double-click submission* (pengguna menekan tombol submit berkali-kali).
3. Serangan replay atau ketidaksengajaan reload browser.

### Parameter Resmi Protokol:
- **Jendela Retensi (Retention Window)**: Tepat **48 jam** (`expires_at = NOW() + INTERVAL '48 hours'`).
- **Skop Kunci**: Membatasi keunikan kunci pada cakupan endpoint tertentu (`scope: 'public_application_submit'`).
- **Penyimpanan Status**: Tabel PostgreSQL `idempotency_records` (Proposed Migration 7).

---

## 2. Request Fingerprinting & RFC 8785 Canonical JSON

Untuk memastikan bahwa `Idempotency-Key` yang sama tidak disalahgunakan untuk payload yang berbeda, setiap request dihitung sidik jarinya (*request fingerprint* / `request_hash`) berupa **SHA-256 hex digest (64 karakter)**.

### 2.1 Alur Pembuatan Fingerprint Deterministik

```mermaid
flowchart TD
    A[Incoming Request DTO + File Upload] --> B[Langkah 1: Normalisasi Domain / DTO Terpisah]
    B --> C[Langkah 2: Pengecualian Field Volatil]
    C --> D[Langkah 3: Hashing Byte Konten Berkas SHA-256]
    D --> E[Langkah 4: Serialisasi Canonical JSON RFC 8785 / JCS]
    E --> F[Langkah 5: Hashing Akhir SHA-256 Request Hash]
```

#### Langkah 1: Normalisasi Domain / DTO Terpisah
- **Penting (Prinsip RFC 8785)**: RFC 8785 JSON Canonicalization Scheme (JCS) **HANYA** melakukan canonical serialization (pengurutan kunci alfabetis, format representasi angka float/integer, dan escaping karakter deterministik). JCS **DILARANG** melakukan trimming terhadap nilai string.
- Normalisasi nilai bisnis (seperti `.trim().toLowerCase()` pada email, `.trim()` pada nama, dan penghapusan spasi ganda) **wajib dilakukan secara terpisah** pada tahap validasi DTO / normalisasi domain sebelum data diserahkan ke canonical serializer.

#### Langkah 2: Pengecualian Field Volatil (Volatile Fields Exclusion)
Field-field yang nilainya berubah secara alamiah antar-request tanpa mengubah substansi bisnis lamaran **wajib dikecualikan secara eksplisit** dari fingerprint payload:
- Header `Idempotency-Key` itu sendiri.
- Header penjejak jaringan: `X-Request-Id`, `X-Forwarded-For`, `User-Agent`.
- Timestamp lokal klien: `requestTimestamp`, `clientSubmissionTime`.
- Metadata ephemeral lainnya (misal: path file temporer OS).

#### Langkah 3: Hashing Byte Konten Berkas (File Upload SHA-256)
- Fingerprint submission **wajib memperhitungkan byte konten aktual setiap berkas**, bukan hanya nama berkas atau MIME type.
- Setiap berkas yang diunggah dihitung hash byte-nya menggunakan algoritma SHA-256:
  $$\text{file\_hash} = \text{SHA-256}(\text{file.buffer})$$
- Metadata berkas disusun secara deterministik:
  ```json
  {
    "fieldName": "resume",
    "originalFilename": "CV_John_Doe.pdf",
    "mimeType": "application/pdf",
    "sizeBytes": 1048576,
    "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  }
  ```

#### Langkah 4 & 5: Serialisasi JCS & SHA-256 Request Hash (Infrastructure Adapter Port)
Application Layer memanggil abstraksi port `IRequestFingerprintService` (diimplementasikan pada Infrastructure Layer menggunakan library RFC 8785 JCS dan SHA-256 digest tanpa membocorkan `node:crypto` atau `Buffer` ke Application Layer). File payload diabstraksikan dengan `Uint8Array`:

```typescript
// Implementasi Infrastructure Adapter untuk port IRequestFingerprintService:
// import canonicalize from 'canonical-json'; // Implementasi kepatuhan RFC 8785 JCS
// import * as crypto from 'node:crypto';

export function computeRequestHash(
  normalizedPayload: Record<string, unknown>,
  fileDigests: Array<{ fieldName: string; originalFilename: string; sizeBytes: number; sha256: string }>
): string {
  // Susun payload terpadu tanpa field volatil
  const canonicalObject = {
    payload: normalizedPayload,
    files: [...fileDigests].sort((a, b) => a.fieldName.localeCompare(b.fieldName)),
  };

  // Serialisasi RFC 8785 deterministik (tanpa trimming string)
  const canonicalJsonString = canonicalize(canonicalObject);

  // Hitung final SHA-256 digest
  return crypto.createHash('sha256').update(canonicalJsonString, 'utf8').digest('hex');
}
```

---

## 3. Siklus Hidup Status Idempotensi & In-Transaction Co-Location

### 3.1 Status Idempotensi
1. **`PROCESSING`**: Menandakan transaksi sedang berlangsung. Status ini **HANYA BERLANGSUNG DI DALAM TRANSAKSI** (*uncommitted state*).
2. **`COMPLETED`**: Transaksi berhasil di-commit. Menyimpan `response_code` dan `response_body` ringkas untuk di-replay.

> [!IMPORTANT]
> **Status FAILED Ditiadakan dari Basis Data:**
> Jika transaksi database mengalami rollback (akibat exception bisnis, timeout, atau crash), PostgreSQL secara otomatis membatalkan baris `PROCESSING` tersebut sehingga musnah seketika. Tidak ada record `FAILED` yang tertinggal di basis data. Retry berikutnya akan diperlakukan sebagai request baru yang bersih (*clean attempt*).

---

## 4. Alur Penanganan Konkurensi & Collision Recovery

### 4.1 Logika Klaim Atomik (`claimAtomic`) & Penanganan Zero Rows

Klaim atomik memanfaatkan PostgreSQL *upsert* pada indeks unik `uq_idempotency_scope_key (scope, idempotency_key)`:

```sql
-- Langkah 1: Upsert atomik (insert baru atau reklamasi kunci kedaluwarsa)
INSERT INTO idempotency_records (
  scope, idempotency_key, request_hash, status, locked_at, expires_at
)
VALUES (
  $scope, $idempotency_key, $request_hash, 'PROCESSING', NOW(), NOW() + INTERVAL '48 hours'
)
ON CONFLICT (scope, idempotency_key) DO UPDATE
  SET request_hash = EXCLUDED.request_hash,
      status = 'PROCESSING',
      response_code = NULL,
      response_body = NULL,
      locked_at = NOW(),
      expires_at = NOW() + INTERVAL '48 hours',
      updated_at = NOW()
  WHERE idempotency_records.expires_at < NOW()
RETURNING id, status, request_hash, response_code, response_body, (xmax = 0) AS is_new_insert;
```

> [!IMPORTANT]
> **Penanganan Zero Rows pada `INSERT ... ON CONFLICT ... WHERE ... RETURNING`:**
> Di PostgreSQL, apabila kunci sudah ada dan belum kedaluwarsa (`expires_at >= NOW()`), klausa `WHERE` pada `DO UPDATE` akan bernilai `FALSE` sehingga `DO UPDATE` dilewati dan **query di atas mengembalikan ZERO (0) baris**. Demikian pula jika Request 2 sempat terblokir oleh Request 1 yang uncommitted, lalu Request 1 commit (`COMPLETED`, `expires_at = NOW() + 48h`), Request 2 yang terbangun akan mengevaluasi `expires_at < NOW()` menjadi `FALSE` dan menerima 0 baris.
> Oleh karena itu, implementasi `IIdempotencyRepository.claimAtomic()` di Infrastructure Layer **WAJIB** menjalankan langkah tindak lanjut apabila `RETURNING` menghasilkan 0 baris:
> ```sql
> -- Langkah 2 (Hanya dieksekusi jika Langkah 1 mengembalikan 0 baris):
> SELECT id, status, request_hash, response_code, response_body, expires_at
> FROM idempotency_records
> WHERE scope = $scope AND idempotency_key = $idempotency_key;
> ```
> - Dari baris hasil `SELECT` tersebut: repository mengembalikan `{ record, isNewClaim: false }` ke Application Use Case untuk dievaluasi apakah `COMPLETED` (replay), atau `request_hash` berbeda (konflik payload).

### 4.2 Pemisahan Tanggung Jawab Application vs Presentation Layer

- **Application Layer**:
  - Tidak mengenal HTTP status codes (`409`, `503`) maupun HTTP headers (`Retry-After`, `Idempotent-Replayed`).
  - Mengembalikan result `{ ..., isReplayed: true }` jika replay `COMPLETED`.
  - Melempar Application Exception `IdempotencyPayloadConflictException` (jika hash berbeda) atau `IdempotencyLockTimeoutException` (jika lock timeout 5 detik terlewati).
- **Presentation Layer (Controller / Exception Filter)**:
  - Memetakan `isReplayed: true` menjadi HTTP header `Idempotent-Replayed: true` dan HTTP status code yang sesuai (misal: 201 Created).
  - Memetakan `IdempotencyPayloadConflictException` $\to$ **HTTP 409 Conflict**.
  - Memetakan `IdempotencyLockTimeoutException` $\to$ **HTTP 503 Service Unavailable** dengan header `Retry-After: 2`.

### 4.2 Skenario Eksekusi Klien

```text
                                  KLIEN MENGIRIM REQUEST DENGAN Idempotency-Key
                                                       │
                                                       ▼
                                          Cek Record pada DB di bawah Lock
                                                       │
                 ┌─────────────────────────────────────┼─────────────────────────────────────┐
                 │                                     │                                     │
                 ▼                                     ▼                                     ▼
      Record BELUM PERNAH ADA             Record SUDAH ADA & COMPLETED           Record SUDAH ADA & PROCESSING
                 │                                     │                         (Permintaan Bersamaan / Paralel)
                 ▼                                     ▼                                     │
     Insert status 'PROCESSING'               Periksa request_hash                           ▼
                 │                                     │                         Koneksi kedua terblokir pada
                 ▼                     ┌───────────────┴───────────────┐         indeks unik PostgreSQL
     Eksekusi Bisnis Use Case          │                               │         menunggu TX 1 selesai
                 │                     ▼                               ▼         (Lock timeout: 5 detik)
                 ▼               Hash COCOK                       Hash BERBEDA               │
     Update status 'COMPLETED'         │                               │                     ▼
     dan simpan response_body          ▼                               ▼         ┌───────────┴───────────┐
                 │             Replay Respons Tersimpan         Tolak Seketika   │                       │
                 ▼             dengan header:                   dengan HTTP 409  ▼                       ▼
     Commit TX -> HTTP 201     Idempotent-Replayed: true           Conflict      TX 1 Commit          TX 1 Rollback
                                                                                 │                    │
                                                                                 ▼                    ▼
                                                                             Replay COMPLETED     TX 2 Mengambil Alih
                                                                             Respons              Klaim Bersih
```

#### Kasus 1: Replay Respons yang Berhasil (`COMPLETED`)
- Jika record ditemukan berstatus `COMPLETED` dan `request_hash` cocok persis:
  - Use case **TIDAK MENGEKSEKUSI ULANG** pembuatan kandidat atau lamaran.
  - Respons diambil dari kolom `response_body` (JSONB) dan `response_code`.
  - HTTP header ditambahkan: `Idempotent-Replayed: true`.
  - Hasil dikembalikan ke klien dengan status code yang sama persis (misal: HTTP 201 Created).

#### Kasus 2: Konflik Payload Mismatch (`409 Conflict`)
- Jika record ditemukan tetapi `existing.request_hash !== incoming.request_hash`:
  - Klien terdeteksi menggunakan kembali `Idempotency-Key` yang sama untuk data lamaran yang berbeda.
  - Sistem menolak seketika: `IdempotencyPayloadConflictException` $\to$ **HTTP 409 Conflict** (*"Idempotency key reuse with different request payload is strictly forbidden"*).

#### Kasus 3: Permintaan Paralel Bersamaan (`Concurrent PROCESSING`)
- Jika dua request identik tiba bersamaan dalam selang waktu beberapa milidetik:
  - Request pertama menjalankan `INSERT ... status = 'PROCESSING'` di dalam transaksi interaktifnya.
  - Request kedua terblokir (*blocked wait*) pada level physical row lock indeks unik PostgreSQL.
  - Jika Request 1 berhasil commit: Request 2 terbangun, melihat status telah menjadi `COMPLETED`, dan langsung melakukan replay respons aman.
  - Jika Request 1 gagal/crash: Transaksi 1 di-rollback, baris `PROCESSING` hilang, Request 2 terbangun dan memproses lamaran secara bersih.
  - Jika lock timeout (5 detik) terlewati akibat beban sistem ekstrem: Sistem mengembalikan **HTTP 503 Service Unavailable** dengan header `Retry-After: 2`.

---

## 5. Batasan Penyimpanan Respons (Response Body Hygiene)

Untuk mematuhi regulasi perlindungan data pribadi (GDPR / UU No. 27 Tahun 2022 tentang Perlindungan Data Pribadi / UU PDP):
- Kolom `response_body` (JSONB) pada tabel `idempotency_records` **DILARANG MENYIMPAN PII PELAMAR** (seperti nama lengkap, email, nomor telepon, alamat, atau konten CV).
- Kolom ini **HANYA MENYIMPAN IDENTIFIKATOR DAN STATUS MINIMAL**:
  ```json
  {
    "applicationId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "applicationNumber": "APP-20261117-K9X2B",
    "status": "SUBMITTED",
    "candidateId": "123e4567-e89b-12d3-a456-426614174000",
    "appliedAt": "2026-11-17T09:25:00.000Z"
  }
  ```

---

## 6. Pembersihan Record Kedaluwarsa (Expired Records Cleanup)

- Masa retensi record adalah 48 jam.
- Background Worker menjalankan cron job pembersihan berkala (misal: harian pada pukul 02:00 UTC):
  ```sql
  DELETE FROM idempotency_records WHERE expires_at < NOW();
  ```
- Indeks komposit `CREATE INDEX idempotency_records_expires_at_idx ON idempotency_records(expires_at)` memastikan operasi pembersihan berjalan cepat tanpa membebani performa database.
