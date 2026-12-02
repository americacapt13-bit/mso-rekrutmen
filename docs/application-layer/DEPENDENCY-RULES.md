# Clean Architecture Dependency Rules & Boundaries — Phase 1.4-B

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design  
**Status:** DRAFT SPECIFICATION — PRE-IMPLEMENTATION  
**Tanggal:** 17 November 2026  
**Dokumen Pendukung:** Monorepo Boundary Enforcement & Clean Architecture Principles  

---

## 1. Aturan Ketergantungan Menyeluruh (The Dependency Rule)

Prinsip dasar arsitektur Recruitment Management System (RMS) menyatakan bahwa **arah ketergantungan kode sumber (source code dependencies) hanya boleh menunjuk ke dalam, menuju layer yang berlevel lebih tinggi (kebijakan bisnis murni)**:

```text
┌────────────────────────────────────────────────────────────────────────┐
│                        PRESENTATION LAYER                              │
│       (HTTP Controllers, Guards, Pipes, Interceptors, Filters)         │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ bergantung pada
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│                        APPLICATION LAYER                               │
│       (Use Cases, Commands, Queries, Application DTOs, Ports)          │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ bergantung pada
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│                          DOMAIN LAYER                                  │
│     (Pure Entities, Value Objects, Domain Policies, Exceptions)        │
└───────────────────────────────────▲────────────────────────────────────┘
                                    │ diimplementasikan oleh
┌───────────────────────────────────┴────────────────────────────────────┐
│                       INFRASTRUCTURE LAYER                             │
│   (Prisma Repositories, File Storage, JWT RS256, Argon2id, Loggers)    │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Batasan Spesifik Per Layer

### 2.1 Domain Layer (`apps/api/src/modules/*/domain/` & `common/domain/`)
- **Tanggung Jawab**: Kebijakan dan aturan bisnis murni (Enterprise Business Rules & Invariants).
- **Aturan Impor (Strict Purity)**:
  - **DILARANG KERAS** mengimpor library luar: `@nestjs/*`, `@prisma/*`, `express`, `fastify`, `pg`, `ioredis`, `redis`, `bullmq`, `fs`, `http`, `net`, `child_process`.
  - **DILARANG KERAS** mengimpor dari layer Presentation, Application, atau Infrastructure.
  - Hanya boleh menggunakan tipe dasar TypeScript/ECMAScript dan sesama objek domain murni.
  - Telah diverifikasi 100% murni oleh AST Dependency Audit pada Phase 1.4-A (44 file, 93 dependency nodes, 0 pelanggaran).

### 2.2 Application Layer (`apps/api/src/modules/*/application/` & `common/application/`)
- **Tanggung Jawab**: Orkestrasi kasus penggunaan (Application Business Rules / Use Cases).
- **Aturan Ketergantungan**:
  - **DIPERBOLEHKAN**: Mengimpor Domain Layer (entitas, value object, policy, exception).
  - **DIPERBOLEHKAN**: Mendefinisikan port (interface repositori, storage, token, hasher, transaction).
  - **DILARANG KERAS**: Mengimpor implementasi Infrastructure (`PrismaService`, Prisma Client models, filesystem drivers).
  - **DILARANG KERAS**: Mengimpor Presentation Layer (tidak ada tipe Request, Response, Controller, atau NestJS HTTP decorators di dalam use case).

### 2.3 Presentation Layer (`apps/api/src/presentation/` atau `modules/*/presentation/`)
- **Tanggung Jawab**: Menangani protokol transportasi HTTP/REST, parsing payload, validasi request pipe (`class-validator`), dan serialisasi respons.
- **Aturan Pengendali (Controllers)**:
  - Controller **HANYA** bertugas menerima request, memetakan ke Command/Query DTO, memanggil Application Use Case, dan memetakan hasil use case ke HTTP response.
  - **DILARANG KERAS**: Menempatkan logika bisnis atau percabangan aturan domain di dalam Controller.
  - **DILARANG KERAS**: Memanggil implementasi Repository atau Prisma secara langsung dari Controller (wajib melalui Use Case).

### 2.4 Infrastructure Layer (`apps/api/src/infrastructure/`)
- **Tanggung Jawab**: Mengimplementasikan antarmuka (ports) yang didefinisikan oleh Application Layer menggunakan pustaka dan teknologi spesifik.
- **Aturan Implementasi**:
  - Mengimplementasikan repository ports menggunakan Prisma Client (`@prisma/client`).
  - Mengimplementasikan storage port menggunakan Node.js `fs` / `fs/promises`.
  - Mengimplementasikan password hasher port menggunakan `argon2`.
  - Mengimplementasikan token port menggunakan `jsonwebtoken` dengan asymmetric keys RS256.

---

## 3. Eksekusi Use Case Bersama: API dan Worker (`apps/api` & `apps/worker`)

Project Owner Directive menetapkan:
> *"Worker memanggil use cases yang sama, bukan menduplikasi business logic."*

### 3.1 Pola Arsitektur Shared Application Kernel:
- Background Worker (`apps/worker`) dan API Backend (`apps/api`) berada dalam satu monorepo pnpm.
- `apps/worker` **TIDAK MEMILIKI** logika validasi dokumen atau manipulasi database sendiri.
- Saat worker mengklaim job pemindaian berkas (`candidate_documents`), worker memanggil Use Case yang sama persis: `FinalizeDocumentScanUseCase`.
- Use Case tersebut memastikan bahwa validasi status, penulisan checksum SHA-256, dan pencatatan audit log dijalankan dengan aturan domain yang persis identik dengan kernel API utama.

```mermaid
flowchart TD
    subgraph API_Process ["apps/api (NestJS HTTP Server)"]
        CTL[Document Controller] -->|panggil use case| FDS[FinalizeDocumentScanUseCase]
    end

    subgraph Worker_Process ["apps/worker (Node.js Polling Worker)"]
        POL[PostgreSQL Poller] -->|panggil use case| FDS
    end

    subgraph Shared_Application_Core ["Application Layer (Kernel)"]
        FDS --> CDR[ICandidateDocumentRepository]
        FDS --> BAL[IBusinessAuditLogger]
    end
```

---

## 4. Pola Komunikasi Antar-Modul (Cross-Module Communication)

RMS menerapkan arsitektur **Modular Monolith** dengan Lightweight DDD:

1. **Komunikasi Langsung (In-Process Direct Use Case Invocation)**:
   - Digunakan untuk kueri data read-only antar-modul (misal: `Application Management` memanggil `Vacancy Management` query service untuk memvalidasi status lowongan).
   - Selalu melalui interface/port abstraksi, bukan membaca tabel modul lain secara liar.
2. **Koordinasi Transaksi (Transaction Boundary Coordination)**:
   - Apabila satu aksi bisnis membutuhkan pembaruan lintas modul (misal: submit lamaran membutuhkan pembuatan profil kandidat + pembuatan lamaran + dokumen karantina), koordinasi dilakukan oleh satu Use Case orkestrator (`SubmitPublicApplicationUseCase`) di bawah naungan `IUnitOfWork`.
3. **Pemberitahuan Asinkron (Transactional Outbox)**:
   - Aksi yang menghasilkan efek samping non-kritis (seperti pengiriman email pelamar) dicatat ke tabel `email_outbox` dalam transaksi yang sama, lalu dikonsumsi secara asinkron oleh worker tanpa menahan siklus hidup request utama.

---

## 5. Anti-Pattern Guardrails (Larangan Arsitektural)

Untuk menjaga kode tetap bersih, mudah dirawat, dan performan:
1. **No Anemic Domain Model**: Entitas domain bukan sekadar *data holder* (getter/setter kosong). Entitas wajib membungkus invariant, validasi mutasi, dan encapsulation state.
2. **No Over-Abstraction**: Dilarang membuat lapisan wrapper / layer service perantara yang tidak melakukan apa-apa selain mem-forward panggilan (*pass-through services*). Jika Controller memanggil Use Case, tidak perlu ada service tambahan di antaranya.
3. **No Direct Prisma Client in Application**: Dilarang mengimpor `@prisma/client` pada use cases untuk mencegah coupling ke database vendor.
4. **No Leaking HTTP Details**: Objek `Request`, `Response`, `Headers`, status code HTTP, atau cookie tidak boleh masuk ke dalam Application Use Case.
