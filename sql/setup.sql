-- =============================================================================
-- SMP Negeri 2 Cibalong — Skema Database & Keamanan RLS (Supabase / PostgreSQL)
-- Jalankan seluruh skrip ini di Supabase Dashboard -> SQL Editor.
-- Skrip bersifat idempoten (aman dijalankan ulang).
-- =============================================================================

create extension if not exists pgcrypto;

-- 1. TABEL PROFIL PENGGUNA (Admin / Staff TU & Guru)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (length(trim(full_name)) > 0),
  role text not null check (role in ('admin', 'guru')),
  created_at timestamptz not null default now()
);

-- 2. TABEL DATA SISWA
create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  nis text not null unique check (length(trim(nis)) > 0),
  full_name text not null check (length(trim(full_name)) > 0),
  grade text not null check (grade in ('VII', 'VIII', 'IX')),
  room text not null check (length(trim(room)) > 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. TABEL ABSENSI HARIAN
create table if not exists public.attendance (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete restrict,
  attendance_date date not null default (now() at time zone 'Asia/Jakarta')::date,
  status text not null check (status in ('Hadir', 'Terlambat', 'Sakit', 'Izin', 'Alpa')),
  note text not null default '',
  recorded_by uuid not null references public.profiles(id) on delete restrict,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (student_id, attendance_date)
);

-- Pastikan kolom baru tersedia jika migrasi dari skema lama
alter table public.students add column if not exists updated_at timestamptz not null default now();
alter table public.attendance add column if not exists note text not null default '';
alter table public.attendance add column if not exists updated_by uuid references public.profiles(id) on delete set null;
alter table public.attendance add column if not exists updated_at timestamptz not null default now();

-- 4. INDEKS PERFORMA
create index if not exists attendance_date_idx on public.attendance(attendance_date desc);
create index if not exists attendance_student_date_idx on public.attendance(student_id, attendance_date);
create index if not exists students_grade_room_idx on public.students(grade, room);
create index if not exists students_active_idx on public.students(active);

-- 5. TRIGGER OTOMATIS UPDATED_AT
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_students_updated_at on public.students;
create trigger trg_students_updated_at
  before update on public.students
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_attendance_updated_at on public.attendance;
create trigger trg_attendance_updated_at
  before update on public.attendance
  for each row execute function public.touch_updated_at();

-- 6. AKTIFKAN ROW LEVEL SECURITY (RLS)
alter table public.profiles enable row level security;
alter table public.students enable row level security;
alter table public.attendance enable row level security;

-- Fungsi helper role (SECURITY DEFINER mencegah rekursi policy pada tabel profiles)
create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

revoke all on function public.current_user_role() from public;
grant execute on function public.current_user_role() to authenticated;

-- -----------------------------------------------------------------------------
-- POLICY: profiles
-- Semua staf terautentikasi (admin & guru) boleh membaca nama & role staf lain
-- agar kolom "Pencatat" pada dashboard & rekap tampil lengkap.
-- Hanya admin yang boleh menambah/mengubah/menghapus profil.
-- -----------------------------------------------------------------------------
drop policy if exists "profiles read own or admin" on public.profiles;
drop policy if exists "profiles read staff" on public.profiles;
create policy "profiles read staff" on public.profiles
  for select to authenticated
  using (public.current_user_role() in ('admin', 'guru'));

drop policy if exists "profiles admin insert" on public.profiles;
create policy "profiles admin insert" on public.profiles
  for insert to authenticated
  with check (public.current_user_role() = 'admin');

drop policy if exists "profiles admin update" on public.profiles;
create policy "profiles admin update" on public.profiles
  for update to authenticated
  using (public.current_user_role() = 'admin')
  with check (public.current_user_role() = 'admin');

drop policy if exists "profiles admin delete" on public.profiles;
create policy "profiles admin delete" on public.profiles
  for delete to authenticated
  using (public.current_user_role() = 'admin');

-- -----------------------------------------------------------------------------
-- POLICY: students
-- Admin & guru dapat membaca daftar siswa. Hanya admin dapat mengubah data siswa.
-- -----------------------------------------------------------------------------
drop policy if exists "students read staff" on public.students;
create policy "students read staff" on public.students
  for select to authenticated
  using (public.current_user_role() in ('admin', 'guru'));

drop policy if exists "students admin insert" on public.students;
create policy "students admin insert" on public.students
  for insert to authenticated
  with check (public.current_user_role() = 'admin');

drop policy if exists "students admin update" on public.students;
create policy "students admin update" on public.students
  for update to authenticated
  using (public.current_user_role() = 'admin')
  with check (public.current_user_role() = 'admin');

drop policy if exists "students admin delete" on public.students;
create policy "students admin delete" on public.students
  for delete to authenticated
  using (public.current_user_role() = 'admin');

-- -----------------------------------------------------------------------------
-- POLICY: attendance
-- Admin & guru dapat melihat dan mencatat absensi untuk siswa yang masih aktif.
-- Hanya admin yang dapat mengoreksi (update) atau menghapus catatan absensi.
-- -----------------------------------------------------------------------------
drop policy if exists "attendance read staff" on public.attendance;
create policy "attendance read staff" on public.attendance
  for select to authenticated
  using (public.current_user_role() in ('admin', 'guru'));

drop policy if exists "attendance staff insert" on public.attendance;
create policy "attendance staff insert" on public.attendance
  for insert to authenticated
  with check (
    public.current_user_role() in ('admin', 'guru')
    and recorded_by = auth.uid()
    and exists (
      select 1 from public.students s
      where s.id = student_id and s.active = true
    )
  );

drop policy if exists "attendance admin update" on public.attendance;
create policy "attendance admin update" on public.attendance
  for update to authenticated
  using (public.current_user_role() = 'admin')
  with check (
    public.current_user_role() = 'admin'
    and (updated_by is null or updated_by = auth.uid())
  );

drop policy if exists "attendance admin delete" on public.attendance;
create policy "attendance admin delete" on public.attendance
  for delete to authenticated
  using (public.current_user_role() = 'admin');

-- =============================================================================
-- MENAMBAH PROFIL PENGGUNA PERTAMA (Jalankan manual setelah Add User di Auth)
-- =============================================================================
-- 1. Supabase Dashboard -> Authentication -> Users -> Add user.
-- 2. Salin User UID, lalu jalankan perintah berikut di SQL Editor:
--
-- insert into public.profiles (id, full_name, role)
-- values ('GANTI-DENGAN-USER-UUID', 'Admin TU SMPN 2 Cibalong', 'admin')
-- on conflict (id) do update set full_name = excluded.full_name, role = excluded.role;
--
-- Untuk akun guru, ganti 'admin' menjadi 'guru'.
