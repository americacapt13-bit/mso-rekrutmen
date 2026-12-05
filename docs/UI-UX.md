# UI/UX Design Blueprint

## 1. Design Direction

Nama arah desain: **Premium Futuristic Enterprise**.

Tujuan visual:

- Terlihat modern, premium, profesional, dan terpercaya.
- Futuristik melalui tipografi, komposisi, visual, micro-interaction, dan motion yang terukur.
- Hindari neon berlebihan, glassmorphism di semua elemen, dan animasi yang mengganggu produktivitas.
- Dashboard internal harus mengutamakan keterbacaan dan kecepatan kerja.

## 2. Design System

### Color tokens

| Token          | Light     | Dark      |
| -------------- | --------- | --------- |
| Primary        | `#2563EB` | `#3B82F6` |
| Primary hover  | `#1D4ED8` | `#60A5FA` |
| Accent cyan    | `#06B6D4` | `#22D3EE` |
| Background     | `#F8FAFC` | `#0B1120` |
| Surface        | `#FFFFFF` | `#111C31` |
| Text primary   | `#0F172A` | `#F1F5F9` |
| Text secondary | `#64748B` | `#94A3B8` |
| Success        | `#16A34A` | `#22C55E` |
| Warning        | `#D97706` | `#FBBF24` |
| Danger         | `#DC2626` | `#F87171` |

Gunakan semantic tokens, bukan hardcode warna di setiap komponen. Periksa contrast ratio untuk teks, badge, tombol, dan focus state.

### Typography

- Gunakan Inter atau Geist.
- Heading jelas dan ringkas.
- Body text nyaman dibaca.
- Angka KPI menggunakan tabular numerals jika tersedia.
- Batasi jumlah ukuran dan weight agar konsisten.

### Components

- Button variants dan states.
- Input, select, textarea, date picker.
- File upload dropzone dengan preview, validasi tipe file, dan indikator progress.
- Dialog/drawer.
- Dropdown/popover.
- Tabs.
- Breadcrumb.
- Toast/notification.
- Badge status (active, terminal, stage badge).
- Data table dengan pagination, sorting, filtering.
- Stepper / form progress indicator untuk form lamaran publik.
- Empty, loading, error, and skeleton states.
- Confirmation dialog untuk destructive/sensitive action.

## 3. Layout Architecture

### Public Candidate Layout (MVP)

Pengalaman publik bagi pelamar kerja dirancang modern, cepat, dan **tanpa kewajiban login/registrasi akun**:

- **Career Discovery Layout**:
  - Header publik dan navigasi (Brand logo, Tautan Lowongan, Tentang Perusahaan, CTA Lamaran).
  - Hero section dengan value proposition dan pencarian lowongan cepat.
  - Featured vacancies dan filter kategori departemen/lokasi.
  - Company culture, recruitment workflow overview, dan FAQ.
  - Footer dengan kontak resmi, informasi legal, dan tautan kepatuhan privasi (UU PDP).
- **Public Recruitment Application Form Layout**:
  - Tampilan _focused application layout_ yang meminimalkan distraksi (header disederhanakan).
  - Ringkasan posisi lowongan yang dilamar di bagian atas.
  - Form input identitas dan kontak kandidat (nama lengkap, email, nomor WhatsApp/telepon, domisili, profil LinkedIn/portfolio).
  - Area unggah dokumen (CV/Resume wajib, sertifikat pendukung opsional) dengan fitur drag-and-drop dan validasi format (PDF/DOCX, maks 5MB).
  - Notifikasi kebijakan re-application dan persetujuan pemrosesan data kandidat (_privacy consent checkbox_).
  - Action bar submit dengan proteksi anti-double-click / idempotency.
- **Submission Confirmation Layout**:
  - Halaman konfirmasi sukses setelah pengajuan berhasil dikirim.
  - Menampilkan nomor referensi lamaran (_application reference number_).
  - Petunjuk tahapan selanjutnya dan pemberitahuan bahwa informasi seleksi dikirimkan melalui email.

### Internal Management Layout (MVP)

Dashboard terpusat untuk staf dan manajemen perusahaan dengan fokus pada produktivitas dan keterbacaan data:

- **Internal Authentication Layout**:
  - Halaman login staf internal (`/login`) dengan desain enterprise terpusat (_centered card_).
  - Dukungan MFA challenge screen bagi pengguna dengan hak akses administratif.
  - Alur reset password internal.
- **Internal Application Shell**:
  - Sidebar collapsible dengan pohon menu dinamis yang dikontrol langsung oleh RBAC backend (`menus` dan `menu_permissions`).
  - Topbar memuat global search, notifikasi tugas/review, switch tema (light/dark), dan profil staf yang sedang aktif.
  - Breadcrumb dinamis dan header halaman dengan tombol aksi utama (_primary action_).
  - Area konten berbasis grid fleksibel yang dioptimalkan untuk tabel data densitas tinggi dan alur kanban pipeline.
  - Drawer responsif untuk navigasi mobile/tablet.

### Candidate Portal Layout (Post-MVP Roadmap)

> [!NOTE]
> **Status Post-MVP**: Layout portal mandiri kandidat (sidebar kandidat, ringkasan profil tersimpan, pelacakan linimasa lamaran pribadi) dialokasikan sebagai roadmap masa depan dan **tidak diimplementasikan pada MVP**.

## 4. Page Inventory

### A. MVP — Public Candidate Pages (Tanpa Akun / No-Auth)

1. **Public Career Page** (`/` atau `/careers`): Halaman utama karir, pengenalan perusahaan, dan pencarian cepat lowongan.
2. **Job Listing** (`/vacancies`): Daftar seluruh lowongan pekerjaan aktif dengan fitur filter departemen, tipe pekerjaan, lokasi, dan kata kunci.
3. **Job Detail** (`/vacancies/:slug`): Deskripsi komprehensif pekerjaan, tanggung jawab, kualifikasi, benefit, dan tombol aksi "Lamar Pekerjaan".
4. **Public Recruitment Application Form** (`/vacancies/:slug/apply`): Formulir publik pengisian data pelamar, unggah CV/dokumen, dan persetujuan kebijakan rekrutmen.
5. **Application Submission Confirmation** (`/vacancies/:slug/apply/success`): Halaman sukses pengajuan lamaran yang menyajikan nomor lamaran unik dan konfirmasi pengiriman notifikasi email.

### B. MVP — Internal Company Pages (Authenticated & RBAC Scoped)

1. **Internal Authentication**:
   - Internal Login (`/login`)
   - Internal Forgot & Reset Password (`/forgot-password`, `/reset-password`)
   - Internal MFA Verification (`/mfa-verify`)
2. **Dashboard & Operations**:
   - Executive & Recruiter Dashboard (`/dashboard`): Ringkasan KPI rekrutmen, lowongan aktif, dan antrean lamaran baru.
   - Vacancy Management (`/vacancies-management`): Manajemen status lowongan dengan alur resmi (`DRAFT` → `PUBLISHED` → `CLOSED` → `ARCHIVED`). Fitur mencakup: Buat Draft, Terbitkan Langsung (Publish tanpa approval), Kembalikan ke Draft (Unpublish), Tutup Lowongan (Close - terminal), dan Arsipkan (Archive).
   - Vacancy Editor (`/vacancies-management/create`, `.../:id/edit`): Form pembuatan dan pengeditan detail serta kriteria lowongan.
   - Department Management (`/departments`): Pengelolaan departemen dan unit kerja perusahaan.
   - Candidate Database (`/candidates`): Repositori profil seluruh kandidat pelamar yang masuk berbasis normalized email.
   - Candidate Detail View (`/candidates/:id`): Profil lengkap pelamar, riwayat lamaran historis, dan dokumen terlampir (tanpa fitur Delete normal).
   - Incoming Applications (`/applications`): Daftar lamaran masuk terbaru yang siap diproses.
   - Recruitment Pipeline (`/pipeline`): Papan kanban / tabel manajemen tahapan seleksi (Screening, Shortlisted, Interview, Offer, Hired, Rejected).
   - Interview Schedule & Calendar (`/interviews`): Kalender jadwal interview, penugasan multiple interviewer, dan link temu virtual/lokasi fisik.
   - Interview Evaluation & Revisions (`/interviews/:id/evaluate`): Form pengisian penilaian kriteria dan rekomendasi. Feedback terkunci setelah submit; revisi dilakukan melalui dialog append-only version history. Status interview menjadi `COMPLETED` otomatis setelah seluruh interviewer selesai mengisi evaluasi.
   - Recruitment Reports & Export (`/reports`): Laporan metrik time-to-hire, rasio konversi seleksi, dan export data.
3. **System Administration & Security**:
   - User Profile & Active Sessions (`/profile/sessions`): Manajemen sesi multi-perangkat staf internal dengan tombol "Logout Current Session" dan "Logout All Other Devices".
   - Internal User Management (`/settings/users`): Pengelolaan akun staf internal (tambah user, status aktif/suspend/deactivate, penugasan 5 system roles).
   - Role & Permission Management (`/settings/roles`): Konfigurasi matriks izin kanonik (`resource.action`) untuk masing-masing peran.
   - Dynamic Menu Management (`/settings/menus`): Pengaturan urutan, visibilitas, dan hak akses menu navigasi internal.
   - Business Audit Trail (`/settings/audit-logs`): Jejak rekaman seluruh aktivitas bisnis dan perubahan data operasional rekrutmen.
   - Security Event Trail (`/settings/security-logs`): Rekaman log peristiwa keamanan (rotasi refresh token, token reuse detection, login failures, session revocations).
   - System Settings (`/settings/general`): Konfigurasi umum aplikasi rekrutmen.
   - Privacy Policy Management (`/settings/privacy-policy`) *(Planned Stage 5A; Backend Stage 4B.6A)*: Pengelolaan draft, preview Markdown aman, publikasi versi aktif tunggal, riwayat versi immutable, dan ringkasan metadata persetujuan terbatas (gated oleh `privacy_policies.*`).

### C. Post-MVP — Candidate Portal Pages (Rencana Pengembangan Masa Depan)

Halaman berikut dialokasikan secara eksplisit untuk pengembangan lanjutan setelah MVP dan **tidak termasuk** dalam lingkup rilis saat ini:

1. **Candidate Registration & Activation** (`/candidate/register`, `/candidate/verify-email`)
2. **Candidate Login & Security** (`/candidate/login`, `/candidate/forgot-password`)
3. **Candidate Personal Dashboard** (`/candidate/dashboard`)
4. **Candidate Profile Center** (`/candidate/profile`)
5. **My Applications** (`/candidate/applications`): Riwayat lamaran mandiri kandidat.
6. **Application Status Tracking & Timeline** (`/candidate/applications/:id`): Pemantauan tahapan seleksi secara interaktif oleh pelamar.
7. **Document Locker** (`/candidate/documents`): Penyimpanan dan pembaruan berkas CV/portofolio mandiri.

## 5. User Journey Highlights (MVP)

### Public Candidate Journey (Tanpa Login)

```text
[Buka Career Page / Job Listing]
         │
         ▼
[Pilih & Baca Job Detail]
         │
         ▼
[Klik "Lamar Sekarang" -> Buka Public Application Form]
         │
         ▼
[Isi Data Diri & Kontak + Unggah CV (File Dropzone)]
         │
         ▼
[Validasi Aturan Re-Application (Backend) & Klik Submit]
         │
         ▼
[Halaman Konfirmasi Berhasil + Terima Email Konfirmasi]
```

### Internal Staff Journey (Authenticated & RBAC)

```text
[Akses /login -> Autentikasi Staf Internal (+ MFA)]
         │
         ▼
[Dashboard Internal RMS (Menu Sesuai Role & Permission)]
         │
         ▼
[Review Lamaran Masuk -> Screening -> Atur Jadwal Interview]
         │
         ▼
[Interviewer Isi Evaluasi Wawancara]
         │
         ▼
[Keputusan Seleksi: Offer / Hired / Rejected (Email Otomatis)]
```

## 6. Motion and Visual Effects

- Use Motion for React for page transitions, modal/drawer, list entrance, hover feedback, and small state changes.
- GSAP only for complex, timeline-based marketing/hero animation where justified.
- Keep dashboard animations subtle and short.
- Avoid animating large data tables or every element on every render.
- Respect `prefers-reduced-motion`.
- Never make animation necessary to understand information or complete a task.
- Avoid layout shifts and animation that delays access to controls.

## 7. Data-Dense UX

Recruitment tools are data-heavy:

- Provide search, filters, sort, pagination, and saved filter presets if useful.
- Keep table columns configurable only where it improves workflow.
- Use clear status labels and consistent stage colors.
- Provide bulk actions with explicit confirmation and audit trail.
- Use accessible keyboard navigation.
- Do not rely on color alone to communicate status.
- Keep candidate PII masked or omitted unless needed by the user's role and task.

## 8. Accessibility and Responsiveness

- Semantic HTML and accessible labels.
- Keyboard navigation and visible focus states.
- Dialog focus management.
- Sufficient contrast.
- Reduced-motion support.
- Responsive from mobile to desktop.
- Useful validation and error messages.
- Avoid tiny clickable targets.

## 9. UI Security Considerations

- UI permission checks are for presentation only; backend enforces all authorization.
- Do not render private candidate data before authorization is confirmed.
- Do not place secrets or sensitive tokens in client bundles.
- Do not expose private file storage URLs.
- Avoid rendering untrusted candidate-provided HTML; sanitize if rich text is genuinely required.
- Do not log PII to browser console or analytics.

## 10. UI Acceptance Criteria

A page is ready when:

- Light and dark modes are consistent.
- Responsive states are tested.
- Loading, empty, error, and success states exist.
- Keyboard and focus behavior work.
- Reduced motion is respected.
- Permission-based UI is correct but backed by API enforcement.
- Visual hierarchy is clear and data is readable.
- No sensitive information leaks in UI, URL, or client logs.
