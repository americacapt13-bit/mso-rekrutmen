# RBAC, Permissions, and Dynamic Menu Blueprint

## 1. Goals

Sistem harus memungkinkan administrator yang berwenang untuk:

- Membuat dan mengelola role.
- Menetapkan permission kepada role.
- Menetapkan role kepada user.
- Mengatur menu/submenu yang aktif, terlihat, urut, dan permission-nya.
- Melihat audit perubahan akses.

Menu visibility dan authorization adalah dua konsep berbeda:

- Menu menentukan navigasi yang ditampilkan.
- Permission menentukan tindakan/API yang boleh dilakukan.
- Resource-level authorization menentukan data mana yang boleh diakses user.

## 2. Initial System Roles

Role awal sistem untuk staf/karyawan internal perusahaan:

- Super Admin
- HR Manager
- Recruiter
- Interviewer
- Management

Role tambahan (_custom roles_) dapat dibuat dan dikonfigurasi secara dinamis oleh administrator melalui menu manajemen role & permission.

> [!IMPORTANT]
> **Keputusan Desain & Batasan MVP:**
>
> - Role `Candidate` **ditiadakan** dari daftar initial system role maupun seed database, karena pelamar kerja pada MVP tidak memiliki akun login pengguna dan tidak berpartisipasi dalam sistem RBAC internal.
> - Pengguna internal dapat memiliki satu atau beberapa role (_multiple roles_ didukung penuh dan bersifat opsional melalui tabel junction `user_roles`).
> - Penetapan role dikendalikan secara ketat oleh administrator yang berwenang.
> - Nama role bukan sumber otorisasi langsung; seluruh otorisasi wajib didasarkan pada granular permissions dan pemeriksaan resource-level di backend.

## 3. Canonical Permission Catalog & Role-Permission Matrix

Format penamaan izin menggunakan standar kanonik: `resource.action` (seluruhnya lowercase, tanpa spasi, dipisahkan tanda titik).
Check constraint database `chk_permissions_key_canonical` menegakkan aturan mutlak: `resource <> '' AND action <> '' AND key = (resource || '.' || action)`.

### A. Canonical Permission Catalog (Phase 1.3 Baseline)

Tabel berikut adalah katalog izin kanonik resmi. Standar kata kerja aksi baca menggunakan kata kerja `read` (sebagai bentuk kanonik API backend), dengan alias representasi UI `view` yang dipetakan secara identik.

| Resource            | Action           | Canonical Permission Key        | Alias / Legacy Ref            | Deskripsi Bisnis                                                                    |
| ------------------- | ---------------- | ------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------- |
| **dashboard**       | read             | `dashboard.read`                | `dashboard.view`              | Melihat dashboard metrik dan ringkasan KPI                                          |
| **departments**     | read             | `departments.read`              | `departments.view`            | Melihat daftar dan detail departemen                                                |
| **departments**     | manage           | `departments.manage`            | -                             | Membuat, mengubah, dan mengaktifkan/menonaktifkan departemen                        |
| **vacancies**       | read             | `vacancies.read`                | `vacancies.view`              | Melihat daftar dan detail lowongan internal                                         |
| **vacancies**       | create           | `vacancies.create`              | -                             | Membuat draft lowongan baru                                                         |
| **vacancies**       | update           | `vacancies.update`              | -                             | Memperbarui informasi umum lowongan                                                 |
| **vacancies**       | publish          | `vacancies.publish`             | -                             | Memublikasikan draft lowongan (`DRAFT` → `PUBLISHED`) tanpa approval                |
| **vacancies**       | unpublish        | `vacancies.unpublish`           | -                             | Mengembalikan lowongan aktif ke draft (`PUBLISHED` → `DRAFT`)                       |
| **vacancies**       | close            | `vacancies.close`               | -                             | Menutup lowongan secara manual (`PUBLISHED` → `CLOSED`)                             |
| **vacancies**       | archive          | `vacancies.archive`             | -                             | Mengarsipkan lowongan yang telah ditutup (`CLOSED` → `ARCHIVED`)                    |
| **candidates**      | read             | `candidates.read`               | `candidates.view`             | Melihat daftar dan ringkasan profil kandidat (tanpa data sensitif PII)              |
| **candidates**      | read_pii         | `candidates.read_pii`           | -                             | Mengakses data pribadi sensitif kandidat (telepon, tanggal lahir, alamat, unduh CV) |
| **candidates**      | update_email     | `candidates.update_email`       | -                             | Mengoreksi email kandidat dengan pencatatan audit log                               |
| **candidates**      | export           | `candidates.export`             | -                             | Mengekspor data profil kandidat                                                     |
| **applications**    | read             | `applications.read`             | `applications.view`           | Melihat berkas dan riwayat lamaran masuk                                            |
| **applications**    | screening        | `applications.screening`        | -                             | Melakukan screening awal berkas lamaran                                             |
| **applications**    | assign_recruiter | `applications.assign_recruiter` | -                             | Menugaskan recruiter penanggung jawab lamaran                                       |
| **applications**    | update_stage     | `applications.update_stage`     | `applications.change_stage`   | Mengubah tahapan seleksi lamaran (SUBMITTED s.d. HIRED)                             |
| **applications**    | reject           | `applications.reject`           | -                             | Menolak lamaran kandidat (transisi ke status terminal REJECTED)                     |
| **interviews**      | read             | `interviews.read`               | `interviews.view`             | Melihat jadwal dan agenda interview                                                 |
| **interviews**      | schedule         | `interviews.schedule`           | -                             | Menjadwalkan sesi interview dan menugaskan interviewer                              |
| **interviews**      | reschedule       | `interviews.reschedule`         | -                             | Menjadwalkan ulang waktu/lokasi sesi interview                                      |
| **interviews**      | cancel           | `interviews.cancel`             | -                             | Membatalkan sesi interview dengan menyertakan alasan resmi                          |
| **interviews**      | read_feedback    | `interviews.read_feedback`      | `evaluations.view`            | Melihat lembar penilaian/evaluasi interview                                         |
| **interviews**      | submit_feedback  | `interviews.submit_feedback`    | `evaluations.submit_feedback` | Mengirimkan lembar penilaian feedback interview yang ditugaskan                     |
| **interviews**      | revise_feedback  | `interviews.revise_feedback`    | `evaluations.revise_feedback` | Mengajukan revisi evaluasi melalui append-only revision ledger                      |
| **reports**         | read             | `reports.read`                  | `reports.view`                | Melihat laporan analitik rekrutmen dan funnel konversi                              |
| **reports**         | export           | `reports.export`                | -                             | Mengunduh file laporan rekrutmen (CSV/Excel/PDF)                                    |
| **users**           | read             | `users.read`                    | `users.view`                  | Melihat daftar akun pengguna internal                                               |
| **users**           | manage           | `users.manage`                  | -                             | Membuat dan memperbarui akun pengguna internal                                      |
| **users**           | deactivate       | `users.deactivate`              | -                             | Menonaktifkan akun pengguna internal dan mencabut sesi                              |
| **users**           | suspend          | `users.suspend`                 | -                             | Membekukan akun pengguna internal atas alasan keamanan                              |
| **roles**           | read             | `roles.read`                    | `roles.view`                  | Melihat daftar role dan pemetaan permission                                         |
| **roles**           | manage           | `roles.manage`                  | -                             | Mengelola definisi custom roles dan pemetaan permission katalog                     |
| **roles**           | assign           | `roles.assign`                  | -                             | Menetapkan atau mencabut role pada akun pengguna internal (user_roles)              |
| **permissions**     | read             | `permissions.read`              | `permissions.view`            | Melihat katalog seluruh permission sistem                                           |
| **menus**           | read             | `menus.read`                    | `menus.view`                  | Melihat struktur hierarki menu navigasi                                             |
| **menus**           | manage           | `menus.manage`                  | -                             | Mengatur konfigurasi label, ikon, urutan, dan visibilitas menu                      |
| **audit_logs**      | read             | `audit_logs.read`               | `audit_logs.view`             | Membaca riwayat Business Audit Log                                                  |
| **security_logs**   | read             | `security_logs.read`            | `security_logs.view`          | Membaca riwayat Security Event Log                                                  |
| **system_settings** | manage           | `system_settings.manage`        | -                             | Mengatur konfigurasi global sistem                                                  |

---

### B. Default Role-Permission Matrix (5 System Roles)

Keterangan:

- **SA**: Super Admin
- **HRM**: HR Manager
- **REC**: Recruiter
- **INT**: Interviewer
- **MGT**: Management

| Canonical Permission Key        | SA  | HRM | REC | INT | MGT | Catatan Otorisasi Khusus                                                       |
| ------------------------------- | :-: | :-: | :-: | :-: | :-: | ------------------------------------------------------------------------------ |
| `dashboard.read`                | ✅  | ✅  | ✅  | ✅  | ✅  | Tampilan dashboard disesuaikan per role                                        |
| `departments.read`              | ✅  | ✅  | ✅  | ❌  | ✅  |                                                                                |
| `departments.manage`            | ✅  | ✅  | ❌  | ❌  | ❌  |                                                                                |
| `vacancies.read`                | ✅  | ✅  | ✅  | ❌  | ✅  |                                                                                |
| `vacancies.create`              | ✅  | ✅  | ✅  | ❌  | ❌  |                                                                                |
| `vacancies.update`              | ✅  | ✅  | ✅  | ❌  | ❌  |                                                                                |
| `vacancies.publish`             | ✅  | ✅  | ✅  | ❌  | ❌  | Direct publish (tanpa approval MGT)                                            |
| `vacancies.unpublish`           | ✅  | ✅  | ✅  | ❌  | ❌  | Mengembalikan ke DRAFT                                                         |
| `vacancies.close`               | ✅  | ✅  | ✅  | ❌  | ❌  | Terminal closing (locking row)                                                 |
| `vacancies.archive`             | ✅  | ✅  | ❌  | ❌  | ❌  |                                                                                |
| `candidates.read`               | ✅  | ✅  | ✅  | 🔍  | ❌  | INT hanya profil kandidat yang ditugaskan padanya                              |
| `candidates.read_pii`           | ✅  | ✅  | ✅  | ❌  | ❌  | Mengakses PII sensitif (telepon, alamat, CV); INT melihat versi diredaksi      |
| `candidates.update_email`       | ✅  | ✅  | ✅  | ❌  | ❌  | Wajib mencatat business audit log                                              |
| `candidates.export`             | ✅  | ✅  | ❌  | ❌  | ❌  |                                                                                |
| `applications.read`             | ✅  | ✅  | ✅  | 🔍  | ✅  | INT hanya berkas kandidat yang ditugaskan                                      |
| `applications.screening`        | ✅  | ✅  | ✅  | ❌  | ❌  |                                                                                |
| `applications.assign_recruiter` | ✅  | ✅  | ❌  | ❌  | ❌  |                                                                                |
| `applications.update_stage`     | ✅  | ✅  | ⚠️  | ❌  | ❌  | HRM pemegang keputusan eksklusif OFFER/HIRED; SA & REC dibatasi StageTransitionPolicy |
| `applications.reject`           | ✅  | ✅  | ✅  | ❌  | ❌  |                                                                                |
| `interviews.read`               | ✅  | ✅  | ✅  | 🔍  | ❌  | INT hanya sesi yang ditugaskan padanya                                         |
| `interviews.schedule`           | ✅  | ✅  | ✅  | ❌  | ❌  |                                                                                |
| `interviews.reschedule`         | ✅  | ✅  | ✅  | ❌  | ❌  |                                                                                |
| `interviews.cancel`             | ✅  | ✅  | ✅  | ❌  | ❌  | Wajib menyertakan alasan resmi pembatalan                                      |
| `interviews.read_feedback`      | ✅  | ✅  | ✅  | 🔍  | ❌  | INT hanya feedback miliknya sendiri; HRM melihat seluruh panelist              |
| `interviews.submit_feedback`    | ✅  | ⚠️  | ⚠️  | 🔍  | ❌  | Hanya jika berstatus panelist pada sesi terkait                                |
| `interviews.revise_feedback`    | ✅  | ❌  | ❌  | 🔍  | ❌  | Hanya feedback miliknya via append-only ledger; HRM hanya dapat meminta revisi |
| `reports.read`                  | ✅  | ✅  | ✅  | ❌  | ✅  |                                                                                |
| `reports.export`                | ✅  | ✅  | ❌  | ❌  | ✅  |                                                                                |
| `users.read`                    | ✅  | ✅  | ❌  | ❌  | ❌  |                                                                                |
| `users.manage`                  | ✅  | ❌  | ❌  | ❌  | ❌  | Super Admin eksklusif                                                          |
| `users.deactivate`              | ✅  | ❌  | ❌  | ❌  | ❌  |                                                                                |
| `users.suspend`                 | ✅  | ❌  | ❌  | ❌  | ❌  |                                                                                |
| `roles.read`                    | ✅  | ❌  | ❌  | ❌  | ❌  |                                                                                |
| `roles.manage`                  | ✅  | ❌  | ❌  | ❌  | ❌  | Super Admin eksklusif mengelola definisi role                                  |
| `roles.assign`                  | ✅  | ⚠️  | ❌  | ❌  | ❌  | SA dapat menetapkan semua role; HRM hanya dapat menetapkan non-SA              |
| `permissions.read`              | ✅  | ❌  | ❌  | ❌  | ❌  |                                                                                |
| `menus.read`                    | ✅  | ❌  | ❌  | ❌  | ❌  |                                                                                |
| `menus.manage`                  | ✅  | ❌  | ❌  | ❌  | ❌  |                                                                                |
| `audit_logs.read`               | ✅  | ✅  | ❌  | ❌  | ❌  |                                                                                |
| `security_logs.read`            | ✅  | ❌  | ❌  | ❌  | ❌  | Khusus security administrator (Super Admin)                                    |
| `system_settings.manage`        | ✅  | ❌  | ❌  | ❌  | ❌  |                                                                                |

_Simbol:_

- ✅ : Diberikan secara default.
- ❌ : Tidak memiliki izin.
- 🔍 : Akses terbatas pada resource yang ditugaskan secara eksplisit (_Resource-level scoping_).
- ⚠️ : Dibatasi oleh kebijakan tahapan seleksi (_Stage transition policy_) atau batasan hierarki peran.

#### Rekonsiliasi Jumlah Permission per Role (Katalog 41 Canonical Permissions)

Setiap role sistem bawaan dipetakan secara matematis ke dalam 3 kategori wewenang (`Default Granted + Conditional + Denied = 41 Permissions`):

| Peran Sistem          | Default Granted (✅) | Conditional (⚠️ / 🔍) | Denied (❌) | Total Izin Aktif | Total Katalog | Status Verifikasi  |
| :-------------------- | :------------------: | :-------------------: | :---------: | :--------------: | :-----------: | :----------------: |
| **Super Admin (SA)**  |          41          |           0           |      0      |      **41**      |      41       | $41 + 0 + 0 = 41$  |
| **HR Manager (HRM)**  |          28          |           2           |     11      |      **30**      |      41       | $28 + 2 + 11 = 41$ |
| **Recruiter (REC)**   |          20          |           2           |     19      |      **22**      |      41       | $20 + 2 + 19 = 41$ |
| **Interviewer (INT)** |          1           |           6           |     34      |      **7**       |      41       | $1 + 6 + 34 = 41$  |
| **Management (MGT)**  |          6           |           0           |     35      |      **6**       |      41       | $6 + 0 + 35 = 41$  |

#### Aturan Mutlak Penegakan Backend:

1. **Pembatasan Tahapan Recruiter vs Wewenang Akhir HR Manager (Strict Separation of Duties)**:
   - Recruiter (`applications.update_stage = ⚠️`) hanya berwenang memindahkan tahapan pelamar hingga status `INTERVIEW`. **Recruiter DILARANG KERAS memindahkan tahapan ke `OFFER` atau `HIRED`**.
   - **Wewenang penetapan status `OFFER` dan `HIRED` dipegang secara EKSKLUSIF oleh HR Manager**. Berdasarkan keputusan final Project Owner (Option B — Strict Separation of Duties), **Super Admin TIDAK BERWENANG melakukan transisi operasional ke `OFFER` maupun `HIRED`**, dan izin administratif RBAC Super Admin tidak dapat melewati batasan `ApplicationStageTransitionPolicy`.
   - Pelanggaran aturan ini langsung diblokir di backend oleh `StageTransitionPolicy` domain service dengan melempar **HTTP 403 Forbidden**.
2. **Pembatasan Hirarkis `roles.assign` Milik HR Manager**:
   - HR Manager berhak menetapkan dan mencabut peran staf internal non-Super Admin.
   - **HR Manager DILARANG KERAS menetapkan atau mencabut peran `SUPER_ADMIN`** (`targetRole.slug !== 'super-admin'`). Upaya tersebut ditolak oleh Use Case dengan HTTP 403 Forbidden.
3. **Perlindungan Data Sensitif & Akses CV**:
   - Akses terhadap dokumen fisik CV kandidat dan data kontak privat wajib memiliki izin **`candidates.read_pii`** DAN lolos **pemeriksaan resource scope**.
   - **Interviewer (INT) dan Management (MGT) DILARANG memiliki `candidates.read_pii`** (`candidates.read_pii = ❌`). Interviewer hanya melihat data kontak yang telah diredaksi/disensor (_masked_), dan tidak dapat mengunduh berkas mentah CV.
   - Management murni memiliki akses _read-only_ analitik agregat tanpa akses data pribadi kandidat.
4. **Kepemilikan Evaluasi Interviewer**:
   - Interviewer hanya dapat membaca dan merevisi feedback miliknya sendiri (`caller.user_id === interview_feedback.interviewer_id`).
   - Penyerahan revisi langsung aktif seketika tanpa approval workflow.
5. **Dynamic Custom Roles Invariant**:
   - Pembuatan Custom Roles baru secara dinamis melalui relasi `roles` dan `role_permissions` **TIDAK DAPAT MELEWATI `StageTransitionPolicy` atau aturan otorisasi level resource**.
   - Seluruh pembatasan di atas ditegakkan secara absolut di sisi **BACKEND** (NestJS Guards, Domain Services, Use Case Interactors, dan Database Constraints), bukan sekadar menyembunyikan tombol UI.

---

### C. Hubungan dengan Seed Phase 1.2-B & Baseline Status

- **Kondisi Aktual Seed (`apps/api/prisma/seed.ts`)**:
  Seed aktif Phase 1.2-B saat ini hanya menginisialisasi 5 initial system roles (`super-admin`, `hr-manager`, `recruiter`, `interviewer`, `management`). Tabel `permissions` dan relasi `role_permissions` masih kosong pada baseline database beku.
- **Batasan Ketat**:
  Sesuai aturan tata kelola Phase 1.3, `seed.ts` dan database Phase 1.2-B berstatus **FROZEN & IMMUTABLE**. Tidak ada modifikasi kode pada `seed.ts` yang dilakukan pada Phase 1.3.
- **Rencana Implementasi Phase 1.4**:
  Pada Phase 1.4, seeder akan diperluas untuk menginjeksi 41 canonical permissions di atas dan memetakan default `role_permissions` sesuai matriks kanonik secara otomatis saat provisioning aplikasi.

_Simbol:_

- ✅ : Diberikan secara default.
- ❌ : Tidak memiliki izin.
- 🔍 : Akses terbatas pada resource yang ditugaskan secara eksplisit (_Resource-level scoping_).
- ⚠️ : Dibatasi oleh kebijakan tahapan seleksi (_Stage transition policy_).

---

## 4. Implemented Data Model (F1.2-B)

Skema RBAC diimplementasikan secara relasional melalui 6 tabel inti:

1. `roles`: Kelompok hak akses staf internal (`id`, `name`, `slug`, `description`, `is_system`, `is_active`, timestamps).
2. `permissions`: Hak izin granular (`id`, `resource`, `action`, `key`, `description`, timestamps).
3. `user_roles`: Relasi many-to-many antara `users` dan `roles` (`user_id`, `role_id`, `created_at`).
4. `role_permissions`: Relasi many-to-many antara `roles` dan `permissions` (`role_id`, `permission_id`, `created_at`).
5. `menus`: Struktur pohon navigasi menu/submenu dinamis (`id`, `parent_id`, `label`, `route_name`, `icon`, `sort_order`, `is_visible`, `is_active`, timestamps).
6. `menu_permissions`: Relasi many-to-many antara `menus` dan `permissions` yang mengontrol visibilitas (`menu_id`, `permission_id`, `created_at`).

Constraints & Integritas:

- Unique Constraints:
  - `roles.slug` (UNIQUE B-Tree)
  - `permissions.key` (UNIQUE B-Tree)
  - `permissions(resource, action)` (Composite UNIQUE B-Tree)
  - `user_roles(user_id, role_id)` (Composite Primary Key)
  - `role_permissions(role_id, permission_id)` (Composite Primary Key)
  - `menu_permissions(menu_id, permission_id)` (Composite Primary Key)
- Check Constraints:
  - `chk_roles_slug_normalized`: `slug <> '' AND slug = lower(trim(slug))`
  - `chk_permissions_key_canonical`: `resource <> '' AND action <> '' AND key = (resource || '.' || action)`
  - `chk_menus_no_direct_self_reference`: `parent_id IS NULL OR id <> parent_id`
- Deletion Behaviors:
  - Junction tables (`user_roles`, `role_permissions`, `menu_permissions`) menerapkan `ON DELETE CASCADE`.
  - Self-referencing foreign key pada `menus.parent_id` menerapkan `ON DELETE SET NULL` guna menghindari penghapusan hierarki menu secara destruktif (_uncontrolled cascading tree purge_).
- Multiple Roles:
  - Didukung penuh melalui `user_roles`. Seorang pengguna internal dapat memiliki satu atau lebih peran (misal: Recruiter + Interviewer).
  - Penugasan peran ganda bersifat opsional; pengguna dengan tepat satu peran didukung penuh.

Tambahkan `user_permissions` hanya jika kebutuhan override per-user sudah jelas. Untuk tahap awal, role-based permission lebih sederhana dan mudah diaudit.

## 5. Menu Tree Example

```text
Dashboard
Manajemen Lowongan
  - Daftar Lowongan
  - Buat Lowongan
  - Departemen
Manajemen Kandidat
  - Daftar Kandidat
  - Lamaran Masuk
  - Pipeline Seleksi
Interview
  - Jadwal Interview
  - Evaluasi Interview
Laporan
Pengaturan Sistem
  - Manajemen User
  - Role & Permission
  - Manajemen Menu
  - Audit Log
```

`menus.parent_id` membentuk tree. `route_name` harus dipetakan ke route yang memang didefinisikan di aplikasi. Jangan izinkan administrator memasukkan URL arbitrary atau executable component.

Administrator boleh mengubah label, urutan, icon dari allowlist, status aktif/visible, dan relasi permission. Administrator tidak boleh membuat route atau kode frontend baru melalui database.

## 6. Menu Visibility Rules & Authorization Semantics

- **Default Deny Principle**: Secara default seluruh endpoint dan tindakan bisnis backend terkunci kecuali diberikan permission secara eksplisit.
- **Konvensi Visibilitas Menu (OR Semantics)**:
  - Menu tanpa pemetaan izin (`menu_permissions` kosong) terlihat oleh seluruh pengguna internal yang terautentikasi (selama `is_active = true` dan `is_visible = true`).
  - Menu dengan satu atau lebih pemetaan izin (`menu_permissions` >= 1) terlihat apabila pengguna internal memiliki **setidaknya salah satu izin** yang dipetakan (_OR logic / ANY of permissions_).
  - Parent menu otomatis ditampilkan jika setidaknya satu menu anaknya (_child menu_) berstatus aktif dan dapat diakses oleh user.
- **Menu Visibility Bukan Otorisasi**:
  - Menyembunyikan menu pada navigasi frontend murni bertujuan untuk kemudahan pengalaman pengguna (UX) dan **BUKAN** security boundary.
  - Setiap endpoint backend wajib memverifikasi permission dan resource-level authorization secara mandiri, terlepas dari apakah menu terkait terlihat atau disembunyikan.
- **Resource-Level Authorization**: Pemeriksaan kepemilikan data, departemen, dan penugasan interviewer wajib ditegakkan di application use case layer pada fase mendatang.

## 7. Backend Authorization Flow

1. Validate session.
2. Resolve user identity and active status.
3. Load effective permissions from authorization service.
4. Check required permission for the action.
5. Check resource scope/ownership/assignment.
6. Execute use case only after authorization succeeds.
7. Record audit event for sensitive actions.

Gunakan NestJS guards/decorators untuk permission, tetapi resource-level checks sebaiknya berada di application/domain policy agar tidak hanya bergantung pada controller.

Contoh konseptual:

```ts
@RequirePermissions('applications.change_stage')
@Post(':id/stage-transitions')
changeStage() {
  // Controller delegates to use case.
}
```

Kode ini hanya ilustrasi. Implementasi harus memastikan guard membaca permission terkini dan use case memeriksa akses terhadap application ID yang diminta.

## 8. Resource-Level Authorization Examples

- Interviewer hanya dapat melihat jadwal interview, kandidat, dan memberikan penilaian sesuai assignment yang ditugaskan kepadanya.
- Recruiter hanya dapat memproses dan mengubah tahapan lamaran dalam lingkup departemen/pekerjaan yang menjadi tanggung jawabnya.

> **Product Owner Amendment (5 December 2026 — PO-4B.6-01 through PO-4B.6-04):**
> - **PO-4B.6-01 (Centralized HR):** `hr-manager` is centralized operational HR across all departments (department membership must not restrict HR Manager access or application counts).
> - **PO-4B.6-02 (Recruiter Assignment Scope):** `recruiter` is strictly restricted to explicitly assigned job applications (`assigned_recruiter_id`), NOT department membership. Both candidate list and candidate detail `applicationCount` follow recruiter assignment scope.
> - **PO-4B.6-03 (Internal Interviewers — Stage 4D):** Restricted to explicitly assigned interviews and minimum necessary candidate data (currently denied candidate operational access in Stage 4B.6).
> - **PO-4B.6-04 (External Interviewers — Business Direction, Pending Stage 4D Design):** Temporary assignment-scoped access via secure invitation link + email OTP without permanent RMS accounts, no general dashboard/browsing/unrestricted CV export, expiring and revocable sessions, and audit logging.
> - **Super Admin:** Never receives an implicit candidate PII/resource-scope bypass.
- Management dapat melihat ringkasan agregat dan laporan analitik, namun tidak otomatis dapat mengakses dokumen sensitif tanpa permission eksplisit.
- Seluruh data kandidat (profil pelamar, dokumen CV, hasil screening, riwayat lamaran, dan evaluasi interview) bersifat konfidensial dan hanya dapat diakses oleh akun internal perusahaan yang terotentikasi dan memiliki permission yang sah.
- Pengguna publik/unauthenticated tidak memiliki akses ke database kandidat atau endpoint internal apapun.

Gunakan query scoping di backend. Jangan mengambil semua data lalu menyembunyikannya di frontend.

## 9. Super Admin Safeguards

- System role tidak dapat dihapus sembarangan.
- Cegah penghapusan/nonaktifkan akses administrator terakhir.
- Perubahan role/permission memerlukan konfirmasi.
- Semua perubahan dicatat ke audit log.
- Terapkan re-authentication atau MFA untuk perubahan akses yang sangat sensitif.
- Permission changes harus berlaku segera atau setelah invalidasi cache yang terjamin.
- Cache permission di Redis harus memiliki strategi invalidasi/versioning.
- Jangan mengandalkan permission lama yang tertanam dalam token/session tanpa refresh.

## 10. Admin UI Requirements

Role & Permission screen:

- Pilih role.
- Tampilkan permission berdasarkan modul.
- Checkbox per permission.
- Select all/clear per modul.
- Expand/collapse kelompok.
- Ringkasan perubahan sebelum simpan.
- Konfirmasi perubahan sensitif.
- Tampilkan waktu dan aktor perubahan terakhir jika tersedia.

Menu Management screen:

- Tree view menu/submenu.
- Atur label, icon allowlist, urutan, active/visible.
- Pilih permission yang diperlukan.
- Preview hasil navigasi per role.
- Tidak menyediakan editor route/component/code.

## 11. RBAC Test Cases

Wajib menguji:

- User tanpa permission mendapat `403` saat mengakses endpoint.
- Menyembunyikan menu tidak dianggap sebagai authorization.
- User tidak dapat mengubah ID resource untuk membaca data user lain (IDOR/BOLA).
- Interviewer tidak dapat melihat kandidat di luar assignment.
- Pengguna publik / unauthenticated tidak dapat mencari, membaca, atau mendownload data lamaran dan profil kandidat lain (IDOR/BOLA pada data kandidat dicegah mutlak).
- Perubahan permission berlaku sesuai strategi invalidasi cache.
- Role system dan administrator terakhir terlindungi.
- Perubahan permission tercatat di audit log.
- User inactive/suspended tidak dapat memakai session yang masih ada.

## 12. Authorization Rules for AI Agent

- Jangan membuat pemeriksaan `user.role === 'HRD'` sebagai satu-satunya kontrol.
- Gunakan permission identifiers dan resource policies.
- Semua endpoint sensitif harus punya test negative (akses ditolak).
- Frontend permission checks hanya untuk UX.
- Default deny: jika permission tidak diketahui atau gagal dimuat, tolak akses.

---

## 13. Proposed Permission Addendum — Privacy Policy Management (5 December 2026 — Stage 4B.6A.2 Technical Design, Pending Implementation)

*(Status: Proposed technical design — NOT yet seeded; coordinated with Stage 4B.6A.6 and Stage 3C.5.)*

- **Proposed Canonical Permissions (`PO-4B.6A-06`, `PO-4B.6A-12`):**
  - `privacy_policies.read` (Default: `super-admin`, `hr-manager`, `management`)
  - `privacy_policies.manage` (Default: `hr-manager` only — create/edit/delete unpublished drafts)
  - `privacy_policies.publish` (Default: `hr-manager` only — publish/activate drafts; separate from `.manage`; no implicit `super-admin` publication authority)
  - `privacy_policies.read_consents` (Default: `hr-manager` only — restricted, potentially linkable consent metadata `{ applicationId, applicationNumber, privacyConsentAt, privacyPolicyVersion }` without implicit candidate PII access)
- **Planned Menu (`Settings > Privacy Policy`):** `/settings/privacy-policy`, visibility gated by `privacy_policies.read` (UI navigation only; backend enforces all guards).
