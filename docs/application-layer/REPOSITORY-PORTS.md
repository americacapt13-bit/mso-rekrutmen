# Application Layer Repository Ports Specification — Phase 1.4-B

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design  
**Status:** DRAFT SPECIFICATION — PRE-IMPLEMENTATION  
**Tanggal:** 17 November 2026  
**Dokumen Pendukung:** Clean Architecture Outbound Ports Contract Specification  

---

## 1. Pendahuluan & Prinsip Desain Port

Sesuai prinsip **Dependency Inversion** pada Clean Architecture:
- Seluruh kebutuhan akses persistensi basis data didefinisikan sebagai antarmuka murni (**Repository Ports**) pada layer Application (`apps/api/src/application/ports/repositories/`).
- Layer Application dan Domain **DILARANG KERAS** mengimpor `PrismaService`, `@prisma/client`, atau library database driver (`pg`, `mysql`).
- Implementasi konkret dari setiap port diletakkan secara terisolasi pada layer Infrastructure (`apps/api/src/infrastructure/repositories/`) dan diinjeksikan melalui mekanisme *Dependency Injection* NestJS.
- **Transaction Context (`ITransactionContext`)**: Untuk mendukung transaksi atomik lintas repositori (*Unit of Work*), setiap metode penulisan repository menerima parameter opsional context transaksi (`tx?: ITransactionContext`).

---

## 2. Abstraksi Transaksi & Unit of Work (`ITransactionContext` & `IUnitOfWork`)

```typescript
/**
 * Abstraksi opaque context transaksi database.
 * Diimplementasikan oleh Prisma Transaction Client pada layer Infrastructure.
 */
export interface ITransactionContext {
  readonly transactionId: string;
}

/**
 * Port Unit of Work untuk mengoordinasikan transaksi database atomik pada Application Layer.
 */
export interface IUnitOfWork {
  /**
   * Menjalankan serangkaian operasi di dalam satu transaksi database interaktif.
   * Mendukung rollback otomatis jika terjadi uncaught exception.
   */
  execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T>;

  /**
   * Mengambil transaction-scoped advisory lock PostgreSQL berdasarkan dua 32-bit integer.
   * Lock otomatis dilepas saat transaksi commit atau rollback.
   */
  acquireAdvisoryLock(key1: number, key2: number, tx: ITransactionContext): Promise<void>;
}
```

---

## 3. Repositori Identitas & Akses (`identity-access` Module)

### 3.1 `IUserRepository`
- **Tanggung Jawab**: Persistensi dan pencarian akun pengguna internal (`User` Domain Entity).
- **Kontrak Antarmuka**:
  ```typescript
  export interface IUserRepository {
    findById(id: string, tx?: ITransactionContext): Promise<User | null>;
    findByEmail(normalizedEmail: string, tx?: ITransactionContext): Promise<User | null>;
    findByUsername(username: string, tx?: ITransactionContext): Promise<User | null>;
    save(user: User, tx?: ITransactionContext): Promise<void>;
    updateLastLogin(userId: string, loginAt: Date, tx?: ITransactionContext): Promise<void>;
    findPaginated(params: {
      skip: number;
      take: number;
      status?: string;
      search?: string;
    }): Promise<{ items: User[]; totalCount: number }>;
  }
  ```
- **Karakteristik Operasi**:
  - `findByEmail`: Pencarian cepat berbasis indeks unik `users(email)`.
  - `save`: Mengelola insert/update pada tabel `users`. Operasi penulisan status dan password hash berjalan di dalam transaksi.

### 3.2 `IUserSessionRepository`
- **Tanggung Jawab**: Mengelola siklus hidup sesi multi-perangkat staf internal pada tabel `user_sessions`.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IUserSessionRepository {
    create(session: UserSession, tx?: ITransactionContext): Promise<void>;
    findById(sessionId: string, tx?: ITransactionContext): Promise<UserSession | null>;
    findByTokenHash(refreshTokenHash: string, tx?: ITransactionContext): Promise<UserSession | null>;
    
    /**
     * Mengunci baris sesi secara eksklusif (FOR UPDATE) selama rotasi token
     * untuk mencegah tabrakan konkurensi (race condition).
     */
    findByTokenHashForUpdate(refreshTokenHash: string, tx: ITransactionContext): Promise<UserSession | null>;
    
    update(session: UserSession, tx?: ITransactionContext): Promise<void>;
    revokeSession(sessionId: string, reason: string, tx?: ITransactionContext): Promise<void>;
    
    /**
     * Mencabut seluruh sesi dalam satu keluarga token saat terdeteksi token reuse.
     */
    revokeTokenFamily(tokenFamilyId: string, reason: string, tx?: ITransactionContext): Promise<number>;
    
    revokeAllUserSessions(userId: string, reason: string, tx?: ITransactionContext): Promise<number>;
    deleteExpiredSessions(olderThan: Date): Promise<number>;
  }
  ```
- **Karakteristik Operasi**:
  - `findByTokenHashForUpdate`: Wajib dijalankan di dalam transaksi interaktif dengan klausul `FOR UPDATE` PostgreSQL.
  - `revokeTokenFamily`: Penegakan mitigasi ancaman replay refresh token secara atomik.

### 3.3 `IPasswordResetTokenRepository`
- **Tanggung Jawab**: Persistensi token reset password sekali pakai pada tabel `password_reset_tokens`.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IPasswordResetTokenRepository {
    create(record: {
      userId: string;
      tokenHash: string;
      expiresAt: Date;
    }, tx?: ITransactionContext): Promise<void>;
    
    findByTokenHash(tokenHash: string, tx?: ITransactionContext): Promise<{
      id: string;
      userId: string;
      expiresAt: Date;
      usedAt: Date | null;
    } | null>;
    
    markAsUsed(id: string, usedAt: Date, tx?: ITransactionContext): Promise<void>;
    deleteExpiredTokens(now: Date): Promise<number>;
  }
  ```

---

## 4. Repositori Manajemen Akses & RBAC (`access-management` Module)

### 4.1 `IRoleRepository`
- **Tanggung Jawab**: Mengelola peran sistem dan custom roles serta relasinya dengan pengguna staf.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IRoleRepository {
    findById(id: string, tx?: ITransactionContext): Promise<Role | null>;
    findBySlug(slug: string, tx?: ITransactionContext): Promise<Role | null>;
    findAll(includeInactive?: boolean): Promise<Role[]>;
    findActiveRolesByUserId(userId: string, tx?: ITransactionContext): Promise<Role[]>;
    save(role: Role, tx?: ITransactionContext): Promise<void>;
    delete(id: string, tx?: ITransactionContext): Promise<void>;
    
    /**
     * Memperbarui daftar role yang ditugaskan ke user (tabel user_roles).
     */
    assignUserRoles(userId: string, roleIds: string[], tx?: ITransactionContext): Promise<void>;
  }
  ```
- **Invariants**: `delete` memblokir penghapusan system role (`is_system = true`).

### 4.2 `IPermissionRepository`
- **Tanggung Jawab**: Mengakses katalog 41 canonical permissions sistem.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IPermissionRepository {
    findById(id: string): Promise<Permission | null>;
    findByKey(canonicalKey: string): Promise<Permission | null>;
    findAll(): Promise<Permission[]>;
    findByRoleIds(roleIds: string[], tx?: ITransactionContext): Promise<Permission[]>;
  }
  ```
- **Karakteristik**: Read-heavy, data statis hasil migration Phase 1.3.

### 4.3 `IMenuRepository`
- **Tanggung Jawab**: Mengelola susunan menu navigasi dinamis dan keterkaitannya dengan permissions.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IMenuRepository {
    findAllActive(): Promise<Menu[]>;
    findAccessibleMenus(permissionKeys: string[]): Promise<Menu[]>;
    saveHierarchy(menus: Menu[], tx?: ITransactionContext): Promise<void>;
  }
  ```

---

## 5. Repositori Kandidat (`candidate` Module)

### 5.1 `ICandidateRepository`
- **Tanggung Jawab**: Persistensi profil kandidat pelamar kerja (`CandidateProfile` Entity).
- **Kontrak Antarmuka**:
  ```typescript
  export interface ICandidateRepository {
    findById(id: string, tx?: ITransactionContext): Promise<CandidateProfile | null>;
    findByEmail(normalizedEmail: string, tx?: ITransactionContext): Promise<CandidateProfile | null>;
    
    /**
     * Operasi atomik find-or-create profil kandidat saat submission lamaran publik.
     */
    findOrCreateByEmail(profile: CandidateProfile, tx: ITransactionContext): Promise<CandidateProfile>;
    
    updateEmail(candidateId: string, newNormalizedEmail: string, tx?: ITransactionContext): Promise<void>;
    save(profile: CandidateProfile, tx?: ITransactionContext): Promise<void>;
    
    findPaginated(params: {
      skip: number;
      take: number;
      search?: string;
    }): Promise<{ items: CandidateProfile[]; totalCount: number }>;
  }
  ```
- **Karakteristik**:
  - `findOrCreateByEmail`: Menjamin bahwa kandidat publik dengan email yang sama tidak terduplikasi di bawah beban konkurensi.
  - Tidak ada metode `delete` (penghapusan profil kandidat diblokir secara permanen).

### 5.2 `ICandidateDocumentRepository`
- **Tanggung Jawab**: Persistensi metadata berkas dokumen (CV / Portofolio) pada tabel `candidate_documents`.
- **Kontrak Antarmuka**:
  ```typescript
  export interface ICandidateDocumentRepository {
    create(doc: {
      candidateId: string;
      applicationId: string | null;
      documentType: string;
      originalFilename: string;
      storageKey: string;
      mimeType: string;
      sizeBytes: bigint;
      checksumSha256: string | null;
      scanStatus: string;
    }, tx?: ITransactionContext): Promise<string>;
    
    findById(id: string, tx?: ITransactionContext): Promise<CandidateDocumentRecord | null>;
    findByApplicationId(applicationId: string): Promise<CandidateDocumentRecord[]>;
    
    /**
     * Polling klaim job scanning oleh Background Worker dengan PostgreSQL SKIP LOCKED.
     */
    claimPendingScanJobs(params: {
      workerId: string;
      leaseToken: string;
      leaseDurationSeconds: number;
      batchSize: number;
    }, tx: ITransactionContext): Promise<CandidateDocumentRecord[]>;
    
    /**
     * Menyimpan hasil pemindaian berkas dengan validasi fencing token.
     * Apabila antivirus gagal atau tidak tersedia, status diarahkan ke 'PENDING'
     * dengan jadwal retry (backoff) atau 'FAILED' (tidak pernah menjadi 'CLEAN').
     */
    updateScanResult(params: {
      id: string;
      claimedToken: string;
      scanStatus: 'CLEAN' | 'INFECTED' | 'PENDING' | 'FAILED';
      newStorageKey?: string;
      checksumSha256?: string;
      failureCode?: string;
      retryCount?: number;
      nextRetryAt?: Date | null;
    }, tx?: ITransactionContext): Promise<boolean>;
  }
  ```

---

## 6. Repositori Lowongan (`vacancy` Module)

### 6.1 `IJobVacancyRepository`
- **Tanggung Jawab**: Mengelola data lowongan pekerjaan (`JobVacancy` Entity).
- **Kontrak Antarmuka**:
  ```typescript
  export interface IJobVacancyRepository {
    findById(id: string, tx?: ITransactionContext): Promise<JobVacancy | null>;
    findBySlug(slug: string, tx?: ITransactionContext): Promise<JobVacancy | null>;
    
    /**
     * Kunci baris lowongan secara eksklusif (FOR UPDATE) saat penutupan lowongan (close).
     */
    findByIdForUpdate(id: string, tx: ITransactionContext): Promise<JobVacancy | null>;
    
    /**
     * Kunci baris lowongan dengan shared lock (FOR SHARE) saat pengajuan lamaran publik.
     */
    findByIdForShare(id: string, tx: ITransactionContext): Promise<JobVacancy | null>;
    
    save(vacancy: JobVacancy, tx?: ITransactionContext): Promise<void>;
    updateStatus(id: string, status: string, tx?: ITransactionContext): Promise<void>;
    
    findPublicOpenVacancies(params: {
      skip: number;
      take: number;
      departmentId?: string;
      search?: string;
    }): Promise<{ items: JobVacancy[]; totalCount: number }>;
    
    findInternalVacancies(params: {
      skip: number;
      take: number;
      status?: string;
      departmentId?: string;
    }): Promise<{ items: JobVacancy[]; totalCount: number }>;
  }
  ```
- **Karakteristik Concurrency**:
  - `findByIdForUpdate` vs `findByIdForShare`: Menegakkan resolusi deterministik antara transaksi penutupan lowongan (`CloseVacancyUseCase`) dan pengajuan lamaran publik (`SubmitPublicApplicationUseCase`).

### 6.2 `IDepartmentRepository`
- **Tanggung Jawab**: Mengelola data master departemen pada tabel `departments`.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IDepartmentRepository {
    findById(id: string): Promise<Department | null>;
    findByCode(code: string): Promise<Department | null>;
    findAll(includeInactive?: boolean): Promise<Department[]>;
    save(dept: Department, tx?: ITransactionContext): Promise<void>;
  }
  ```

---

## 7. Repositori Lamaran & Proses Seleksi (`application` Module)

### 7.1 `IJobApplicationRepository`
- **Tanggung Jawab**: Persistensi entitas lamaran kerja (`JobApplication` Entity).
- **Kontrak Antarmuka**:
  ```typescript
  export interface IJobApplicationRepository {
    findById(id: string, tx?: ITransactionContext): Promise<JobApplication | null>;
    findByApplicationNumber(appNumber: string, tx?: ITransactionContext): Promise<JobApplication | null>;
    
    /**
     * Mengunci baris lamaran untuk mutasi tahapan seleksi (FOR UPDATE).
     */
    findByIdForUpdate(id: string, tx: ITransactionContext): Promise<JobApplication | null>;
    
    /**
     * Mengambil riwayat lamaran terakhir kandidat pada suatu lowongan
     * untuk evaluasi kebijakan re-application.
     */
    findLatestByCandidateAndVacancy(
      candidateId: string,
      vacancyId: string,
      tx: ITransactionContext
    ): Promise<JobApplication | null>;
    
    save(application: JobApplication, tx?: ITransactionContext): Promise<void>;
    updateStatus(id: string, status: string, changedAt: Date, tx?: ITransactionContext): Promise<void>;
    assignRecruiter(applicationId: string, recruiterId: string, tx?: ITransactionContext): Promise<void>;
    
    findPaginated(params: {
      skip: number;
      take: number;
      vacancyId?: string;
      status?: string;
      assignedRecruiterId?: string;
      search?: string;
    }): Promise<{ items: JobApplication[]; totalCount: number }>;
  }
  ```

### 7.2 `IApplicationStageHistoryRepository`
- **Tanggung Jawab**: Menulis rekaman riwayat tahapan seleksi append-only ke tabel `application_stage_histories`.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IApplicationStageHistoryRepository {
    append(history: ApplicationStageHistory, tx: ITransactionContext): Promise<void>;
    findByApplicationId(applicationId: string): Promise<ApplicationStageHistory[]>;
  }
  ```
- **Invariants**: Hanya mendukung operasi `append` dan `findByApplicationId`. Mutasi UPDATE dan DELETE diblokir oleh trigger database PostgreSQL `trg_protect_stage_histories_immutability`.

---

## 8. Repositori Wawancara & Evaluasi (`interview` & `evaluation` Modules)

### 8.1 `IInterviewRepository`
- **Tanggung Jawab**: Persistensi jadwal sesi wawancara dan penugasan multi-panelist.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IInterviewRepository {
    findById(id: string, tx?: ITransactionContext): Promise<Interview | null>;
    findByIdForUpdate(id: string, tx: ITransactionContext): Promise<Interview | null>;
    save(interview: Interview, tx?: ITransactionContext): Promise<void>;
    updateStatus(id: string, status: string, tx?: ITransactionContext): Promise<void>;
    
    findByApplicationId(applicationId: string): Promise<Interview[]>;
    findAssignedInterviews(interviewerId: string, status?: string): Promise<Interview[]>;
    
    // Multi-panelist associations
    addPanelists(interviewId: string, interviewerIds: string[], tx?: ITransactionContext): Promise<void>;
    removePanelist(interviewId: string, interviewerId: string, tx?: ITransactionContext): Promise<void>;
    getPanelistIds(interviewId: string, tx?: ITransactionContext): Promise<string[]>;
  }
  ```

### 8.2 `IInterviewFeedbackRepository`
- **Tanggung Jawab**: Persistensi lembar evaluasi awal (`InterviewFeedback` Entity) pada tabel `interview_feedback`.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IInterviewFeedbackRepository {
    findById(id: string, tx?: ITransactionContext): Promise<InterviewFeedback | null>;
    findByInterviewAndInterviewer(interviewId: string, interviewerId: string, tx?: ITransactionContext): Promise<InterviewFeedback | null>;
    findByInterviewId(interviewId: string, tx?: ITransactionContext): Promise<InterviewFeedback[]>;
    
    /**
     * Kunci baris induk feedback secara eksklusif (FOR UPDATE) sebelum mengalokasikan versi revisi baru.
     */
    findByIdForUpdate(id: string, tx: ITransactionContext): Promise<InterviewFeedback | null>;
    
    create(feedback: InterviewFeedback, tx?: ITransactionContext): Promise<void>;
  }
  ```
- **Invariants**: Lembar evaluasi terkunci setelah `create`. Tidak ada metode `update` di tempat (*direct update* dilarang mutlak).

### 8.3 `IInterviewFeedbackRevisionRepository`
- **Tanggung Jawab**: Persistensi buku besar revisi evaluasi append-only pada tabel `interview_feedback_revisions`.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IInterviewFeedbackRevisionRepository {
    append(revision: FeedbackRevision, tx: ITransactionContext): Promise<void>;
    findByFeedbackId(feedbackId: string): Promise<FeedbackRevision[]>;
    getLatestVersionNumber(feedbackId: string, tx: ITransactionContext): Promise<number>;
  }
  ```
- **Constraint**: Unique constraint `(feedback_id, version)` dan database trigger immutability.

### 8.4 `IFeedbackRevisionRequestRepository`
- **Tanggung Jawab**: Mengelola tiket klarifikasi revisi dari HR Manager pada tabel `feedback_revision_requests`.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IFeedbackRevisionRequestRepository {
    create(request: FeedbackRevisionRequest, tx?: ITransactionContext): Promise<void>;
    findById(id: string, tx?: ITransactionContext): Promise<FeedbackRevisionRequest | null>;
    findByFeedbackId(feedbackId: string): Promise<FeedbackRevisionRequest[]>;
    
    /**
     * Memperbarui status seluruh open request ('REQUESTED') menjadi 'RESPONDED'
     * secara atomik saat revisi di-submit.
     */
    markOpenRequestsAsResponded(feedbackId: string, tx: ITransactionContext): Promise<number>;
  }
  ```

---

## 9. Repositori Infrastruktur Pendukung (Cross-Cutting Ports)

### 9.1 `IIdempotencyRepository`
- **Tanggung Jawab**: Mengelola record kunci idempotensi pada tabel `idempotency_records` dengan masa retensi 48 jam.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IIdempotencyRecord {
    id: string;
    scope: string;
    idempotencyKey: string;
    requestHash: string;
    status: 'PROCESSING' | 'COMPLETED';
    responseCode: number | null;
    responseBody: unknown | null;
    expiresAt: Date;
  }

  export interface IIdempotencyRepository {
    /**
     * Melakukan klaim atomik ke basis data.
     * Menggunakan ON CONFLICT (scope, idempotency_key) DO UPDATE WHERE expires_at < NOW()
     * untuk mereklamasi kunci yang sudah kedaluwarsa secara atomik.
     * Apabila RETURNING menghasilkan 0 baris (karena key aktif belum kedaluwarsa),
     * implementasi WAJIB melakukan follow-up SELECT untuk mengembalikan record eksisting.
     */
    claimAtomic(params: {
      scope: string;
      idempotencyKey: string;
      requestHash: string;
      retentionHours: number;
    }, tx: ITransactionContext): Promise<{
      record: IIdempotencyRecord;
      isNewClaim: boolean;
    }>;

    findByScopeAndKey(scope: string, key: string, tx?: ITransactionContext): Promise<IIdempotencyRecord | null>;
    
    finalize(params: {
      id: string;
      responseCode: number;
      responseBody: unknown;
    }, tx: ITransactionContext): Promise<void>;

    deleteExpiredRecords(olderThan: Date): Promise<number>;
  }
  ```

### 9.2 `IBusinessAuditLogRepository` & `ISecurityEventLogRepository`
- **Tanggung Jawab**: Persistensi terpisah antara log audit bisnis operasional dan log peristiwa keamanan teknis.
- **Kontrak Antarmuka**:
  ```typescript
  export interface IBusinessAuditLogRepository {
    append(event: {
      actorId: string | null;
      action: string;
      resourceType: string;
      resourceId: string;
      payloadBefore?: unknown;
      payloadAfter?: unknown;
      ipAddress?: string | null;
      userAgent?: string | null;
    }, tx?: ITransactionContext): Promise<void>;
  }

  export interface ISecurityEventLogRepository {
    append(event: {
      userId: string | null;
      eventType: string;
      severity: 'INFO' | 'WARN' | 'CRITICAL';
      ipAddress?: string | null;
      userAgent?: string | null;
      metadata?: unknown;
    }, tx?: ITransactionContext): Promise<void>;
  }
  ```

### 9.3 `IEmailOutboxRepository`
- **Tanggung Jawab**: Persistensi antrean email transaksional pada tabel `email_outbox` (Transactional Outbox Pattern).
- **Kontrak Antarmuka**:
  ```typescript
  export interface IEmailOutboxRepository {
    enqueue(email: {
      recipient: string;
      subject: string;
      template: string;
      payload: Record<string, unknown>;
    }, tx: ITransactionContext): Promise<void>;

    claimPendingBatch(params: {
      workerId: string;
      leaseToken: string;
      leaseDurationSeconds: number;
      batchSize: number;
    }, tx: ITransactionContext): Promise<EmailOutboxRecord[]>;

    markAsSent(id: string, claimedToken: string, tx?: ITransactionContext): Promise<void>;
    markAsFailed(id: string, claimedToken: string, error: string, nextRetryAt: Date, tx?: ITransactionContext): Promise<void>;
  }
  ```
