# Sistem Absensi Siswa Online — SMP Negeri 2 Cibalong

Aplikasi web absensi siswa berbasis HTML/CSS/JavaScript dan Supabase (Auth + PostgreSQL + RLS), dilengkapi pemindai kamera QR beruntun, input manual cepat, kartu QR siap cetak, koreksi absensi untuk Staff TU/Admin, dan ekspor Excel (`.xlsx`).

## Fitur Utama
- **Login & Hak Akses (RBAC + RLS):** Pemisahan akses **Admin / Staff TU** dan **Guru** yang dijaga langsung di level database.
- **Ringkasan Harian:** Statistik real-time (Total Siswa Aktif, Hadir/Terlambat, Izin/Sakit, Alpa, Belum Tercatat) + pencarian cepat.
- **Pindai QR Beruntun & Input Manual:** Pilih status (`Hadir`/`Terlambat`), mode pindai beruntun dengan jeda 2,5 detik, serta input manual dengan pencarian Nama/NIS/ID QR dan kolom keterangan.
- **Data Siswa & Kartu QR Siap Cetak:** Tambah, edit, nonaktifkan/aktifkan kembali siswa, serta modal Kartu QR dengan logo sekolah yang bisa langsung dicetak atau diunduh sebagai PNG.
- **Koreksi Absensi (Admin/TU):** Ubah status/keterangan atau hapus catatan absensi langsung dari tabel Ringkasan maupun Rekap.
- **Rekap & Ekspor Excel:** Filter berdasarkan rentang tanggal, kelas, dan status dengan pagination otomatis (mendukung lebih dari 1.000 baris) dan proteksi formula Excel.
- **Mode Simulasi Lokal:** Bisa langsung diuji di browser tanpa perlu membuat proyek Supabase terlebih dahulu.

## Logo Sekolah
Logo resmi SMP Negeri 2 Cibalong tersimpan di `assets/smpn2-cibalong.jpeg` (dapat diganti lewat `SCHOOL_LOGO_PATH` di `config.js`) dan otomatis tampil di **Header**, **Halaman Login**, **Favicon**, dan **Kartu QR Siswa saat dicetak**.

## Menjalankan Uji Coba Lokal
Jalankan server lokal dari folder proyek:
```bash
python3 -m http.server 8000
```
Lalu buka `http://localhost:8000` di browser. Jika `config.js` belum diisi, tombol **Mode Simulasi Lokal** (Admin/TU & Guru) akan otomatis muncul di halaman login.

## Setup Database Supabase (Produksi)
1. Buat proyek baru di [Supabase](https://supabase.com/).
2. Buka **SQL Editor**, salin seluruh isi `sql/setup.sql`, lalu jalankan.
3. Buka **Project Settings → API**, salin **Project URL** dan **anon/public key**.
4. Masukkan ke dalam `config.js`:
   - `window.SUPABASE_URL`
   - `window.SUPABASE_ANON_KEY`
   - **Jangan pernah** menaruh `service_role` key di `config.js`.
5. Buat akun pertama di **Authentication → Users → Add user**, salin User UID-nya, lalu jalankan di **SQL Editor**:
   ```sql
   insert into public.profiles (id, full_name, role)
   values ('GANTI-DENGAN-USER-UUID', 'Admin TU SMPN 2 Cibalong', 'admin')
   on conflict (id) do update set full_name = excluded.full_name, role = excluded.role;
   ```
   Untuk akun guru, gunakan role `'guru'`.

## Hosting Gratis (GitHub + Vercel)
1. Push folder proyek ke repository GitHub.
2. Hubungkan repository di [Vercel](https://vercel.com/) lalu Deploy (tanpa build command khusus).
3. Pastikan akses menggunakan `https://` agar kamera pemindai QR berfungsi di HP guru.
