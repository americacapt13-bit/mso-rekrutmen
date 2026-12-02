# Application Layer Transaction Boundaries & Concurrency Control Specification — Phase 1.4-B

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design  
**Status:** DRAFT SPECIFICATION — PRE-IMPLEMENTATION  
**Tanggal:** 17 November 2026  
**Dokumen Pendukung:** Transaction Isolation, Row Locking, and Concurrency Architecture  

---

## 1. Prinsip Utama Batas Transaksi (Transaction Boundary Principles)

Pengelolaan transaksi basis data pada Recruitment Management System (RMS) dirancang dengan mematuhi prinsip keandalan tingkat tinggi (*high reliability*) dan pertahanan mendalam (*defense-in-depth*):

1. **Short-Lived Interactive Transactions**: Transaksi database PostgreSQL hanya mencakup operasi data relasional yang esensial. Transaksi dijaga sesingkat mungkin (dalam orde milidetik) untuk meminimalkan durasi *lock holding* dan mencegah *connection pool exhaustion*.
2. **Pemisahan Efek Samping Eksternal (Out-of-Transaction Isolation)**:
   - **Operasi File I/O**: Penulisan berkas ke filesystem privat lokal VPS (direktori karantina), penghitungan SHA-256 byte berkas, dan pemindaian antivirus ClamAV dieksekusi **SEPENUHNYA DI LUAR TRANSAKSI BASIS DATA**.
   - **Pengiriman Email & Notifikasi**: Menggunakan pola **Transactional Outbox**. Transaksi use case hanya menulis data event ke tabel `email_outbox`. Pengiriman jaringan SMTP/API aktual dieksekusi oleh Background Worker asinkron secara terpisah.
   - **Komputasi Kriptografis Berat**: Algoritma hashing password Argon2id dan generasi token kriptografis acak (CSPRNG) dihitung di memori sebelum transaksi dimulai.
3. **Kompensasi Post-Rollback**: Apabila transaksi basis data mengalami kegagalan atau rollback, use case bertanggung jawab mengeksekusi *compensating action* yang aman (misalnya: menghapus berkas sementara dari direktori karantina).

---

## 2. Matriks Concurrency Primitives & Mekanisme Penguncian

RMS mengombinasikan empat tingkat proteksi konkurensi di PostgreSQL:

| Primitive Konkurensi | Sintaks / Representasi PostgreSQL | Tujuan Proteksi | Titik Penerapan Utama |
|---|---|---|---|
| **Transaction Advisory Lock** | `pg_advisory_xact_lock(int4, int4)` | Serialisasi proses bisnis tingkat aplikasi lintas koneksi tanpa mengunci baris fisik tabel | `SubmitPublicApplicationUseCase` (kandidat-lowongan) |
| **Exclusive Row Lock** | `SELECT ... FOR UPDATE` | Mengunci baris data target dari mutasi paralel hingga transaksi selesai | `CloseJobVacancyUseCase`<br>`ReviseInterviewFeedbackUseCase`<br>`RefreshSessionTokenUseCase` |
| **Shared Row Lock** | `SELECT ... FOR SHARE` | Mengizinkan konkurensi pembacaan bersama sambil mencegah baris target di-update/di-delete | `SubmitPublicApplicationUseCase` (validasi status lowongan) |
| **Partial Unique Index** | `uq_active_application_per_candidate_vacancy` | Benteng perlindungan fisik tingkat kernel PostgreSQL terhadap duplikasi lamaran aktif | Tabel `job_applications` (status non-terminal) |

---

## 3. Rincian Batas Transaksi per Use Case Kritis

### 3.1 Public Application Submission (`SubmitPublicApplicationUseCase`)

Use case ini memiliki orkestrasi transaksi paling kompleks karena melibatkan multi-entitas, unggahan berkas, idempotensi, dan kebijakan re-aplikasi.

```mermaid
sequenceDiagram
    autonumber
    actor C as Candidate (Public Client)
    participant UC as SubmitPublicApplicationUseCase
    participant FS as Local Filesystem (/quarantine)
    participant DB as PostgreSQL Interactive TX
    participant W as Background Worker

    Note over UC,FS: TAHAP 1: DI LUAR TRANSAKSI (Pre-Transaction)
    UC->>UC: Validasi MIME & ukuran berkas (<= 5MB)
    UC->>UC: Hitung SHA-256 berkas & RFC 8785 canonical hash
    UC->>FS: Tulis berkas ke /quarantine/{uuid}.pdf

    Note over UC,DB: TAHAP 2: DI DALAM SATU TRANSAKSI ATOMIK (Interactive TX)
    UC->>DB: BEGIN TRANSACTION
    UC->>DB: INSERT INTO idempotency_records (status='PROCESSING') [Lock Idempotency Key]
    UC->>DB: SELECT pg_advisory_xact_lock(hashtext(email), hashtext(vacancy_id))
    UC->>DB: SELECT id, status, closing_at FROM job_vacancies WHERE id = :id FOR SHARE
    Note over DB: Evaluasi exclusive deadline: now < applicationDeadlineAt
    UC->>DB: Find or create candidate_profiles (normalized email)
    UC->>DB: SELECT status FROM job_applications WHERE candidate_id=:c AND vacancy_id=:v ORDER BY created_at DESC LIMIT 1
    Note over DB: Evaluasi re-application policy: tolak jika aktif atau terminal WITHDRAWN/HIRED
    UC->>DB: Generate APP-YYYYMMDD-XXXXX (CSPRNG random suffix)
    UC->>DB: INSERT INTO job_applications
    UC->>DB: INSERT INTO candidate_documents (scan_status='PENDING')
    UC->>DB: INSERT INTO application_stage_histories (to_status='SUBMITTED')
    UC->>DB: INSERT INTO email_outbox (notifikasi konfirmasi pelamar)
    UC->>DB: UPDATE idempotency_records SET status='COMPLETED', response_body=:json
    UC->>DB: COMMIT TRANSACTION

    alt TX Berhasil Commit
        UC->>C: Return HTTP 201 Created (Nomor Lamaran)
        W->>DB: Worker polling candidate_documents via SKIP LOCKED
    else TX Rollback (Error / Crash)
        Note over UC,FS: TAHAP 3: KOMPENSASI PASCA-ROLLBACK
        UC->>FS: Hapus berkas karantina /quarantine/{uuid}.pdf
        UC->>C: Return HTTP 400 / 409 / 500
    end
```

#### Aturan Concurrency Transaksi:
1. **Advisory Lock Scope**: `pg_advisory_xact_lock` menjamin bahwa dua request pengajuan lamaran dengan kombinasi kandidat dan lowongan yang sama yang tiba secara bersamaan akan diserialisasi secara deterministik.
2. **Kompensasi Aman**: Penghapusan berkas karantina hanya dijalankan jika transaksi terbukti rollback, mencegah berkas yatim piatu (*orphaned files*).

---

### 3.2 Penutupan Lowongan vs Pengajuan Lamaran (`CloseVacancy` vs `SubmitApplication`)

Mencegah *race condition* saat HR Manager menutup lowongan pada saat yang persis sama dengan kandidat yang sedang menekan tombol submit lamaran.

#### Matriks Resolusi Concurrency:

```text
Kasus A: CloseVacancyUseCase memperoleh lock lebih dahulu
┌─────────────────────────────────────────┐  ┌─────────────────────────────────────────┐
│     CloseJobVacancyUseCase (TX 1)       │  │   SubmitPublicApplicationUseCase (TX 2) │
├─────────────────────────────────────────┤  ├─────────────────────────────────────────┤
│ 1. BEGIN TX                             │  │ 1. BEGIN TX                             │
│ 2. SELECT ... FOR UPDATE (Lock Acquired)│  │ 2. ...                                  │
│ 3. UPDATE job_vacancies SET status=CLOSED│  │ 3. SELECT ... FOR SHARE (TERBLOKIR)     │
│ 4. COMMIT TX (Lock Released)            │  │    ... menunggu TX 1 selesai ...        │
└─────────────────────────────────────────┘  │ 4. Lock Acquired -> Baca status 'CLOSED'│
                                             │ 5. Domain Exception: VacancyNotOpen!    │
                                             │ 6. ROLLBACK TX                          │
                                             └─────────────────────────────────────────┘
Hasil: Lowongan ditutup bersih; lamaran ditolak dengan pesan lowongan sudah ditutup.

Kasus B: SubmitPublicApplicationUseCase memperoleh lock lebih dahulu
┌─────────────────────────────────────────┐  ┌─────────────────────────────────────────┐
│   SubmitPublicApplicationUseCase (TX 1) │  │     CloseJobVacancyUseCase (TX 2)       │
├─────────────────────────────────────────┤  ├─────────────────────────────────────────┤
│ 1. BEGIN TX                             │  │ 1. BEGIN TX                             │
│ 2. SELECT ... FOR SHARE (Lock Acquired) │  │ 2. SELECT ... FOR UPDATE (TERBLOKIR)    │
│ 3. Simpan lamaran pelamar               │  │    ... menunggu TX 1 selesai ...        │
│ 4. COMMIT TX (Lock Released)            │  │ 3. Lock Acquired                        │
└─────────────────────────────────────────┘  │ 4. UPDATE job_vacancies SET status=CLOSED│
                                             │ 5. COMMIT TX                            │
                                             └─────────────────────────────────────────┘
Hasil: Lamaran terakhir berhasil diterima secara sah sebelum lowongan ditutup permanen.
```

---

### 3.3 Transisi Tahapan Seleksi (`TransitionApplicationStageUseCase`)

- **Tujuan**: Memperbarui status lamaran dan mencatat histori panggung secara atomik.
- **Batas Transaksi**:
  ```typescript
  await unitOfWork.execute(async (tx) => {
    // 1. Kunci baris lamaran dengan exclusive lock
    const app = await applicationRepo.findByIdForUpdate(applicationId, tx);
    
    // 2. Evaluasi invariant domain (Strict SoD, state machine, terminal state)
    stageTransitionPolicy.assertCanTransition(app.status, targetStatus, actor.activeRoles);
    
    // 3. Mutasi status entitas
    app.transitionStage(targetStatus, actor.userId, reason);
    await applicationRepo.updateStatus(app.id, app.status, app.currentStageChangedAt, tx);
    
    // 4. Catat snapshot histori append-only (dilindungi trigger immutability)
    await stageHistoryRepo.append(new ApplicationStageHistory({
      applicationId: app.id,
      fromStatus: previousStatus,
      toStatus: targetStatus,
      changedById: actor.userId,
      reason: reason,
    }), tx);
    
    // 5. Catat jejak audit bisnis
    await auditLogger.append({
      action: 'APPLICATION_STAGE_CHANGED',
      resourceType: 'JobApplication',
      resourceId: app.id,
      payloadBefore: { status: previousStatus },
      payloadAfter: { status: targetStatus },
    }, tx);
  });
  ```
- **Durasi Transaksi**: $< 15\text{ ms}$.

---

### 3.4 Pengisian & Revisi Evaluasi Interview (`Submit` & `ReviseFeedbackUseCase`)

#### A. Submission Feedback Awal (`SubmitInterviewFeedbackUseCase`)
- **Batas Transaksi**: Single interactive transaction dengan **consistent locking pada induk `interviews`**.
- **Operasi**:
  1. Kunci baris induk wawancara secara eksklusif: `SELECT id, status FROM interviews WHERE id = $interview_id FOR UPDATE` (mencegah *race condition* apabila panelis terakhir mengirim feedback bersamaan dengan eksekusi `CompleteInterviewUseCase`).
  2. Verifikasi penugasan panelis pada `interview_assignments`.
  3. Insert ke `interview_feedback` (`submitted_at = NOW()`).
  4. Catat audit log bisnis.
- **Invariants**: Baris `interview_feedback` langsung terkunci; UPDATE langsung diblokir.

#### B. Revisi Feedback Append-Only (`ReviseInterviewFeedbackUseCase`)
- **Batas Transaksi**: Interactive transaction di bawah exclusive lock feedback induk:
  ```sql
  -- Langkah 1: Kunci baris induk feedback secara serial
  SELECT id, interviewer_id FROM interview_feedback WHERE id = $feedback_id FOR UPDATE;

  -- Langkah 2: Hitung nomor versi berikutnya di bawah lock
  SELECT COALESCE(MAX(version), 1) + 1 AS next_version 
  FROM interview_feedback_revisions 
  WHERE feedback_id = $feedback_id;

  -- Langkah 3: Insert versi baru (v2, v3, ...) ke append-only ledger
  INSERT INTO interview_feedback_revisions (
    feedback_id, version, rating, recommendation, strengths, weaknesses, comments,
    revised_by_id, revision_reason, created_at
  ) VALUES (...);

  -- Langkah 4: Mutasi seluruh tiket permintaan klarifikasi terbuka menjadi RESPONDED
  UPDATE feedback_revision_requests 
  SET status = 'RESPONDED', responded_at = NOW(), updated_at = NOW() 
  WHERE feedback_id = $feedback_id AND status = 'REQUESTED';

  -- Langkah 5: Catat audit log bisnis
  INSERT INTO business_audit_logs (...);
  ```
- **Jaminan Integritas**: Penguncian `FOR UPDATE` pada baris induk mencegah tabrakan alokasi nomor versi concurrent (`uq_feedback_revisions_feedback_version`).

---

### 3.5 Penutupan Sesi Wawancara (`CompleteInterviewUseCase`) & Perubahan `interview_assignments`

#### A. Penutupan Sesi Wawancara (`CompleteInterviewUseCase`)
- **Batas Transaksi**: Single transaction.
- **Operasi**:
  1. Kunci baris interview: `SELECT id, status FROM interviews WHERE id = $1 FOR UPDATE` (lock yang sama dengan `SubmitInterviewFeedbackUseCase`).
  2. Ambil seluruh penugasan panelis dari `interview_assignments` dan periksa keberadaan record feedback pada tabel `interview_feedback`.
  3. **Penegakan Invariant `after_feedback`**:
     Jika $\text{jumlah panelis yang ditugaskan} \neq \text{jumlah panelis yang telah submit feedback}$, transaksi dibatalkan seketika dengan exception `InterviewCannotBeCompletedException`.
  4. Perbarui status interview menjadi `COMPLETED`.
  5. Catat audit log bisnis.

#### B. Perubahan Penugasan Panelis (`interview_assignments` Mutation)
- **Batas Transaksi**: Single interactive transaction.
- **Operasi**:
  1. Kunci baris induk interview: `SELECT id, status FROM interviews WHERE id = $1 FOR UPDATE` (menggunakan lock yang sama persis dengan `SubmitInterviewFeedbackUseCase` dan `CompleteInterviewUseCase`).
  2. Periksa apakah sudah ada feedback yang disubmit (`SELECT EXISTS(SELECT 1 FROM interview_feedback WHERE interview_id = $1)`). Apabila sudah terdapat feedback pertama yang masuk, **tolak perubahan assignment** secara mutlak.
  3. Lakukan insert/delete pada `interview_assignments` dan catat perubahan ke `business_audit_logs` di dalam transaksi yang sama.

---

### 3.6 Rotasi Token Sesi Multi-Perangkat (`RefreshSessionTokenUseCase`)

- **Batas Transaksi**: Single transaction dengan exclusive lock pada hash token.
- **Operasi**:
  1. `SELECT * FROM user_sessions WHERE refresh_token_hash = $1 FOR UPDATE`.
  2. Jika sesi berstatus `revoked_at IS NOT NULL`:
     - Pemicu deteksi kompromi (Token Reuse).
     - Eksekusi atomik: `UPDATE user_sessions SET revoked_at = NOW(), revoke_reason = 'REUSE_DETECTED' WHERE token_family_id = $family_id AND revoked_at IS NULL`.
     - Catat insiden keamanan ke `security_event_logs` (Severity: `CRITICAL`).
     - Commit transaksi dan lempar `TokenReuseDetectedException` (HTTP 401).
  3. Jika sesi sah:
     - Mutasi sesi lama: `revoked_at = NOW()`, `revoke_reason = 'ROTATED'`.
     - Insert sesi baru dalam `token_family_id` yang sama dengan hash baru, perpanjang sliding expiry 14 hari, batasi pada ceiling `absolute_expires_at` (30 hari sejak login awal).
     - Commit transaksi.

---

### 3.7 Penugasan Peran & Izin Pengguna (`AssignUserRolesUseCase` & `UpdateRolePermissionsUseCase`)

- **Batas Transaksi**: Single transaction.
- **Operasi**:
  1. Validasi wewenang aktor melalui `RoleAssignmentPolicy` (Super Admin vs HR Manager).
  2. Hapus pemetaan lama pada tabel junction (`DELETE FROM user_roles WHERE user_id = $1`).
  3. Masukkan pemetaan baru (`INSERT INTO user_roles ...`).
  4. Catat event `USER_ROLES_MODIFIED` ke `business_audit_logs`.
  5. Commit transaksi.
- **Invariants**: Wewenang Super Admin dilindungi dari pencabutan sepihak oleh peran non-Super Admin.
