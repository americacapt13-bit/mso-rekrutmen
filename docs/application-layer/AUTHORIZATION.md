# Authorization, RBAC, and Resource Scope Specification — Phase 1.4-B

**Project:** Recruitment Management System (RMS)  
**Repository:** `mso-rektrutmen`  
**Phase:** 1.4-B — Application Layer Design  
**Status:** DRAFT SPECIFICATION — PRE-IMPLEMENTATION  
**Tanggal:** 17 November 2026  
**Dokumen Pendukung:** RBAC Architecture, Multi-Role Union, and Strict Separation of Duties  

---

## 1. Tiga Lapis Pertahanan Otorisasi (Three-Tier Defense Architecture)

Sistem Otorisasi Recruitment Management System (RMS) memisahkan secara tegas antara tiga tingkatan evaluasi keamanan:

```text
┌────────────────────────────────────────────────────────────────────────┐
│ LAPIS 1: PERIMETER AUTHENTICATION (Presentation Layer)                 │
│ - Memvalidasi token JWT RS256 (tanda tangan asimetris & kedaluwarsa)   │
│ - JWT HANYA memuat identitas & sesi (sub: userId, sid: sessionId,      │
│   token_use: 'access'); permissions TIDAK disimpan di dalam JWT        │
│ - Memvalidasi status sesi aktif di PostgreSQL                          │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ lolos autentikasi
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ LAPIS 2: GRANULAR RBAC PERMISSIONS (Trusted Backend Authorization)     │
│ - Prinsip DEFAULT-DENY: Seluruh endpoint internal tertutup default     │
│ - Mengambil peran aktif user dari backend store & menghitung union     │
│   matematis effective permissions via RoleAssignmentAggregate          │
│ - Membentuk trusted ActorContext (userId, sessionId, activeRoles,      │
│   effectivePermissions) — DILARANG berasal dari request body klien     │
│ - Memeriksa kepemilikan 41 Canonical Permissions (resource.action)     │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ lolos izin kanonik
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ LAPIS 3: RESOURCE SCOPE & DOMAIN POLICIES (Application & Domain Layer) │
│ - Resource Ownership Scoping: Apakah staf berhak mengakses data ini?   │
│ - Interviewer Scope: Hanya mengakses interview & kandidat tugasannya   │
│ - Strict Separation of Duties: HR Manager eksklusif untuk OFFER/HIRED  │
│ - Super Admin Operational Block: Super Admin dilarang bypass policy    │
│ - PII Protection: candidates.read_pii + legitimate resource scope      │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Prinsip-Prinsip Keamanan Inti

### 2.1 Backend Default-Deny & Trusted `ActorContext`
Setiap endpoint API internal tertutup secara default. Endpoint hanya dapat diakses jika dilindungi secara eksplisit oleh guard otorisasi yang memvalidasi keberadaan izin kanonik yang sesuai melalui **trusted backend authorization layer**.

- **Klaim Minimal JWT**: Token JWT RS256 **HANYA** memuat `sub` (`userId`), `sid` (`sessionId`), `token_use: 'access'`, serta klaim teknis standar minimum (`iat`, `exp`). **Permissions dan daftar role TIDAK disimpan di dalam JWT**.
- **Pembentukan `ActorContext`**: Setelah JWT diverifikasi dan sesi dipastikan aktif di basis data, backend mengambil daftar *active roles* dan menghitung *effective permissions* melalui `RoleAssignmentAggregate` dari trusted backend store untuk membentuk objek `ActorContext` (`userId`, `sessionId`, `activeRoles`, `effectivePermissions`).
- **Zero Client Trust**: Identitas aktor (`userId`/`actorId`), `roles`, dan `permissions` **DILARANG KERAS** diterima atau dipercaya dari request body klien.

### 2.2 Mathematical Permission Union (Dukungan Multi-Peran)
Seorang staf internal dapat ditugaskan memiliki satu atau lebih peran (misalnya: seorang staf merangkap peran `recruiter` dan `interviewer`).
- Izin efektif (*effective permissions*) dihitung sebagai **gabungan himpunan matematis (*set union*)** dari seluruh peran yang berstatus aktif:
  $$\text{EffectivePermissions} = \bigcup_{r \in \text{ActiveRoles}} \text{Permissions}(r)$$
- Jika salah satu peran pengguna dinonaktifkan (`isActive = false`), izin dari peran tersebut secara otomatis diabaikan dari perhitungan union.
- Perhitungan union dilakukan deterministik oleh aggregate domain `RoleAssignmentAggregate`.

### 2.3 Pemisahan Tegas Menu Visibility vs Keamanan Backend
- **Menu Navigasi Dinamis (`menus` & `menu_permissions`)**: Murni berfungsi untuk kenyamanan antarmuka pengguna (*UX frontend*). Konfigurasi menu menggunakan semantik `OR` (jika user memiliki minimal salah satu izin dari menu tersebut, menu akan tampil).
- **Keamanan Backend**: Tidak pernah mengandalkan apakah menu terlihat atau tidak di UI. Backend selalu memvalidasi izin spesifik dan resource scope pada setiap request independen.

---

## 3. Strict Separation of Duties (SOX Compliance & Option B)

Berdasarkan keputusan final Project Owner Directive (Option B), sistem menerapkan **Pemisahan Wewenang Mutlak** pada alur rekrutmen:

```mermaid
flowchart LR
    subgraph Staf_Operasional
        REC[Recruiter]
        INT[Interviewer]
        CUS[Custom Roles]
    end

    subgraph Otoritas_Hiring
        HRM[HR Manager]
    end

    subgraph Administrator_Sistem
        SA[Super Admin]
    end

    REC -->|Tahapan Awal| S1[SUBMITTED -> SCREENING -> SHORTLISTED -> INTERVIEW]
    INT -->|Advisory Only| S2[Kirim Evaluasi & Rekomendasi]
    INT -.->|DILARANG MUTLAK| S1

    HRM -->|Wewenang Eksklusif| S3[OFFER & HIRED]
    REC -.->|DIBLOKIR KETAT| S3
    INT -.->|DIBLOKIR KETAT| S3
    CUS -.->|DIBLOKIR KETAT| S3
    SA -.->|OPERASIONAL DIBLOKIR| S3
```

### 3.1 Aturan Penegakan Matriks Peran:
1. **Wewenang Eksklusif HR Manager**:
   - Transisi status lamaran menuju `OFFER` dan `HIRED` berada di bawah wewenang operasional **eksklusif HR Manager**.
   - HR Manager bertanggung jawab penuh atas komitmen kontrak kerja dan penerimaan karyawan baru.
2. **Super Admin Operational Block**:
   - Super Admin memegang wewenang administratif tertinggi (mengelola role, menu, konfigurasi sistem, dan penugasan peran).
   - Namun, **Super Admin secara operasional DILARANG KERAS** melakukan transisi tahapan seleksi ke `OFFER` atau `HIRED` (`StageTransitionUnauthorizedException` $\to$ HTTP 403 Forbidden). Tidak ada pengecualian *bypass* operasional bagi Super Admin dalam proses seleksi pelamar.
3. **Pembatasan Wewenang Recruiter (Stage Cap)**:
   - Recruiter dapat memproses berkas pelamar hingga tahap `INTERVIEW`.
   - Recruiter dilarang keras memindahkan status ke `OFFER` atau `HIRED`.
4. **Interviewer Bersifat Advisory**:
   - Rekomendasi interviewer (`STRONG_YES`, `YES`, `HOLD`, `NO`, `STRONG_NO`) murni bersifat saran profesional (*advisory*).
   - Interviewer dilarang keras mengubah tahapan seleksi lamaran.
5. **Kekebalan Policy Terhadap Custom Roles**:
   - Custom role baru yang dibuat oleh Super Admin **tidak dapat melewati (*bypass*) batasan `ApplicationStageTransitionPolicy`**.

---

## 4. Perlindungan Data Pribadi Pelamar (Candidate PII Protection)

Untuk memenuhi kepatuhan regulasi perlindungan data pribadi (UU PDP):

### 4.1 Pemisahan Izin Baca Publik vs Sensitif:
- **`candidates.read`**: Izin untuk melihat daftar ringkasan pelamar (nama, email, jumlah lamaran, status saat ini).
- **`candidates.read_pii`**: Izin khusus untuk membuka data sensitif (nomor telepon lengkap, tanggal lahir, alamat rumah, URL portofolio/LinkedIn, serta mengunduh dokumen CV/resume).

### 4.2 Resource Scope Verification untuk Unduh Dokumen CV:
Akses unduh dokumen CV (`GetCandidateDocumentUseCase`) mewajibkan **dua lapis verifikasi**:
1. Memiliki izin kanonik `candidates.read_pii`.
2. **DAN** memenuhi salah satu kriteria *Resource Scope* berikut:
   - Pengguna adalah **HR Manager** di perusahaan.
   - Pengguna adalah **Recruiter yang secara resmi ditugaskan** pada lamaran tersebut (`assignedRecruiterId === currentUser.id`).
   - Pengguna adalah **Interviewer yang secara resmi ditugaskan** sebagai panelis pada sesi wawancara aktif lamaran tersebut.

Jika staf internal tidak memiliki hubungan kerja yang sah dengan lamaran tersebut, akses unduh CV ditolak (**HTTP 403 Forbidden: Resource scope unauthorized**).

---

## 5. Cakupan Akses Modul Wawancara (Interviewer Scope)

Interviewer staf internal memiliki cakupan akses data yang dibatasi secara ketat (*principle of least privilege*):
1. **Akses Sesi Wawancara**: Interviewer hanya dapat melihat jadwal dan detail kandidat untuk sesi wawancara di mana dirinya terdaftar sebagai panelis (`interviewerId === currentUser.id`).
2. **Akses Lembar Evaluasi (Feedback Isolation)**:
   - Panelis interviewer hanya dapat mengisi dan merevisi lembar evaluasi miliknya sendiri.
   - Selama proses wawancara berlangsung sebelum seluruh feedback disubmit, panelis dilarang melihat lembar penilaian panelis lain (mencegah *evaluation bias*).
   - Hanya HR Manager yang berwenang melihat kompilasi evaluasi dari seluruh panelis.
3. **Revisi Evaluasi (Author-Only)**:
   - Revisi hanya boleh diserahkan oleh interviewer pembuat aslinya.
   - HR Manager maupun Recruiter dilarang mengubah skor atas nama panelis lain.

---

## 6. Penugasan Peran & Proteksi Hierarkis (Role Assignment Hierarchy)

Penugasan peran staf internal diatur oleh `RoleAssignmentPolicy`:

| Peran Aktor (Pelaksana) | Target Peran yang Dapat Ditugaskan / Dicabut | Status Kebijakan |
|---|---|:---:|
| **Super Admin** | Semua peran: Super Admin, HR Manager, Recruiter, Interviewer, Management, Custom Roles | **DISETUJUI** |
| **HR Manager** | Recruiter, Interviewer, Management, Custom Roles | **DISETUJUI** |
| **HR Manager** | Super Admin | **DILARANG KERAS** (`CannotAssignSuperAdminException`) |
| **Recruiter / Lainnya** | Semua peran | **DILARANG KERAS** (`RoleAssignmentUnauthorizedException`) |

### Proteksi Akun & Peran Sistem:
- 5 Initial System Roles (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`) memiliki atribut `is_system = true` dan **dilindungi permanen** dari penghapusan dan penonaktifan.
- Akun Super Admin dilindungi dari pencabutan hak akses (*lock-out protection*).
