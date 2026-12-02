(() => {
  'use strict';

  const $ = id => document.getElementById(id);

  // ================= UTILITAS TANGGAL & KEAMANAN =================
  function getTodayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatTodayID() {
    return new Date().toLocaleDateString('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
  }

  function formatTimeID(isoStr) {
    if (!isoStr) return '-';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  }

  function esc(val) {
    return String(val ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  function safeExcelCell(val) {
    const str = String(val ?? '');
    return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  }

  function statusBadgeClass(status) {
    const map = {
      Hadir: 'badge-hadir',
      Terlambat: 'badge-terlambat',
      Sakit: 'badge-sakit',
      Izin: 'badge-izin',
      Alpa: 'badge-alpa'
    };
    return map[status] || 'badge-hadir';
  }

  function playBeep(ok = true) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = ok ? 880 : 320;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (ok ? 0.12 : 0.22));
    } catch (_e) {
      // Abaikan jika browser memblokir audio otomatis
    }
  }

  // ================= SLOT LOGO SEKOLAH =================
  function initSchoolLogos() {
    const logoPath = window.SCHOOL_LOGO_PATH || 'assets/smpn2-cibalong.jpeg';
    document.querySelectorAll('.school-logo-img').forEach(img => {
      const slot = img.closest('.logo-slot');
      img.addEventListener('load', () => {
        if (slot) slot.classList.add('has-logo');
      });
      img.addEventListener('error', () => {
        if (slot) slot.classList.remove('has-logo');
      });
      img.src = logoPath;
      if (img.complete && img.naturalWidth > 0 && slot) {
        slot.classList.add('has-logo');
      }
    });
  }

  // ================= STATE APLIKASI =================
  const configOK = Boolean(
    window.SUPABASE_URL &&
    !window.SUPABASE_URL.includes('TEMPEL_') &&
    window.SUPABASE_ANON_KEY &&
    !window.SUPABASE_ANON_KEY.includes('TEMPEL_')
  );

  let api = null;
  let isDemoMode = false;
  let currentUser = null;
  let currentProfile = null;
  let authLock = false;

  let allStudents = [];
  let dashboardRows = [];
  let reportCache = [];
  let activeQrStudent = null;

  let scanner = null;
  let scanRunning = false;
  let scanCooldown = false;
  let toastTimer = null;

  const isAdmin = () => currentProfile?.role === 'admin';

  // ================= NOTIFIKASI UI =================
  function setFeedback(id, text, isError = false) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('error', isError);
  }

  function setScanBanner(text, type = 'ok') {
    const el = $('scanMessage');
    if (!text) {
      el.classList.add('hidden');
      return;
    }
    el.textContent = text;
    el.classList.remove('hidden', 'is-error', 'is-warn');
    if (type === 'error') el.classList.add('is-error');
    if (type === 'warn') el.classList.add('is-warn');
  }

  function toast(text) {
    const el = $('globalMessage');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
  }

  // ================= ADAPTER BACKEND: SUPABASE =================
  function createSupabaseApi(client) {
    const PAGE_SIZE = 1000;

    async function fetchAllPages(buildQuery) {
      let from = 0;
      const rows = [];
      while (true) {
        const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        if (!data || data.length === 0) break;
        rows.push(...data);
        if (data.length < PAGE_SIZE) break;
        from += PAGE_SIZE;
      }
      return rows;
    }

    return {
      async getProfile(userId) {
        const { data, error } = await client
          .from('profiles')
          .select('id, full_name, role')
          .eq('id', userId)
          .single();
        if (error || !data || !['admin', 'guru'].includes(data.role)) {
          throw new Error('Profil akun belum terdaftar atau role tidak valid. Hubungi Staff TU / Admin.');
        }
        return data;
      },

      async signIn(email, password) {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        return data.user;
      },

      async signOut() {
        await client.auth.signOut();
      },

      async listStudents() {
        return fetchAllPages(() =>
          client
            .from('students')
            .select('id, nis, full_name, grade, room, active, created_at')
            .order('grade', { ascending: true })
            .order('room', { ascending: true })
            .order('full_name', { ascending: true })
        );
      },

      async findActiveStudent(idOrNis) {
        const clean = idOrNis.trim();
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean);
        let query = client
          .from('students')
          .select('id, nis, full_name, grade, room, active')
          .eq('active', true);
        query = isUuid ? query.eq('id', clean) : query.eq('nis', clean);
        const { data, error } = await query.maybeSingle();
        if (error) throw error;
        return data;
      },

      async createStudent(payload) {
        const { error } = await client.from('students').insert(payload);
        if (error) throw error;
      },

      async updateStudent(id, payload) {
        const { error } = await client.from('students').update(payload).eq('id', id);
        if (error) throw error;
      },

      async setStudentActive(id, active) {
        const { error } = await client.from('students').update({ active }).eq('id', id);
        if (error) throw error;
      },

      async getTodayDashboard(todayISO) {
        const [{ count: activeCount, error: countErr }, rows] = await Promise.all([
          client.from('students').select('*', { count: 'exact', head: true }).eq('active', true),
          fetchAllPages(() =>
            client
              .from('attendance')
              .select('id, attendance_date, created_at, status, note, student_id, recorded_by, students(full_name, nis, grade, room, active), recorder:profiles!recorded_by(full_name)')
              .eq('attendance_date', todayISO)
              .order('created_at', { ascending: false })
          )
        ]);
        if (countErr) throw countErr;
        return { activeStudentCount: activeCount || 0, rows };
      },

      async recordAttendance({ studentId, attendanceDate, status, note, recordedBy }) {
        const { data: existing, error: checkErr } = await client
          .from('attendance')
          .select('id, status')
          .eq('student_id', studentId)
          .eq('attendance_date', attendanceDate)
          .maybeSingle();
        if (checkErr) throw checkErr;
        if (existing) {
          return { duplicate: true, existingStatus: existing.status };
        }
        const { error } = await client.from('attendance').insert({
          student_id: studentId,
          attendance_date: attendanceDate,
          status,
          note: note || '',
          recorded_by: recordedBy
        });
        if (error) {
          if (error.code === '23505') return { duplicate: true };
          throw error;
        }
        return { duplicate: false };
      },

      async updateAttendance(id, { status, note, updatedBy }) {
        const { error } = await client
          .from('attendance')
          .update({ status, note: note || '', updated_by: updatedBy })
          .eq('id', id);
        if (error) throw error;
      },

      async deleteAttendance(id) {
        const { error } = await client.from('attendance').delete().eq('id', id);
        if (error) throw error;
      },

      async listAttendanceRange(fromDate, toDate) {
        return fetchAllPages(() =>
          client
            .from('attendance')
            .select('id, attendance_date, created_at, status, note, student_id, students(full_name, nis, grade, room), recorder:profiles!recorded_by(full_name)')
            .gte('attendance_date', fromDate)
            .lte('attendance_date', toDate)
            .order('attendance_date', { ascending: true })
            .order('created_at', { ascending: true })
        );
      }
    };
  }

  // ================= ADAPTER BACKEND: SIMULASI LOKAL (DEMO) =================
  function createDemoApi() {
    const STORAGE_KEY = 'smpn2_cibalong_demo_v1';

    function makeUuid() {
      if (window.crypto?.randomUUID) return window.crypto.randomUUID();
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
      });
    }

    function seedStore() {
      const today = getTodayISO();
      const now = Date.now();
      const profiles = [
        { id: 'demo-admin-001', full_name: 'Ibu Siti Rahmawati (TU)', role: 'admin' },
        { id: 'demo-guru-001', full_name: 'Bapak Dedi Kurniawan, S.Pd.', role: 'guru' }
      ];
      const students = [
        { id: '11111111-1111-4111-8111-111111111101', nis: '252607001', full_name: 'Ahmad Fauzan', grade: 'VII', room: 'A', active: true },
        { id: '11111111-1111-4111-8111-111111111102', nis: '252607002', full_name: 'Nadia Putri Ramadhani', grade: 'VII', room: 'A', active: true },
        { id: '11111111-1111-4111-8111-111111111103', nis: '252607003', full_name: 'Rizky Pratama', grade: 'VII', room: 'B', active: true },
        { id: '11111111-1111-4111-8111-111111111104', nis: '242508001', full_name: 'Salsabila Azzahra', grade: 'VIII', room: 'A', active: true },
        { id: '11111111-1111-4111-8111-111111111105', nis: '242508002', full_name: 'Fajar Nugroho', grade: 'VIII', room: 'B', active: true },
        { id: '11111111-1111-4111-8111-111111111106', nis: '232409001', full_name: 'Dewi Lestari', grade: 'IX', room: 'A', active: true },
        { id: '11111111-1111-4111-8111-111111111107', nis: '232409002', full_name: 'Ilham Saputra', grade: 'IX', room: 'A', active: true },
        { id: '11111111-1111-4111-8111-111111111108', nis: '232409003', full_name: 'Mutiara Hikmah', grade: 'IX', room: 'B', active: true }
      ];
      const attendance = [
        {
          id: makeUuid(),
          student_id: students[0].id,
          attendance_date: today,
          status: 'Hadir',
          note: '',
          recorded_by: profiles[1].id,
          created_at: new Date(now - 35 * 60000).toISOString()
        },
        {
          id: makeUuid(),
          student_id: students[1].id,
          attendance_date: today,
          status: 'Hadir',
          note: '',
          recorded_by: profiles[1].id,
          created_at: new Date(now - 31 * 60000).toISOString()
        },
        {
          id: makeUuid(),
          student_id: students[3].id,
          attendance_date: today,
          status: 'Terlambat',
          note: 'Datang pukul 07.18',
          recorded_by: profiles[0].id,
          created_at: new Date(now - 20 * 60000).toISOString()
        },
        {
          id: makeUuid(),
          student_id: students[5].id,
          attendance_date: today,
          status: 'Sakit',
          note: 'Surat keterangan orang tua',
          recorded_by: profiles[0].id,
          created_at: new Date(now - 12 * 60000).toISOString()
        }
      ];
      return { profiles, students, attendance };
    }

    function loadStore() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) return JSON.parse(raw);
      } catch (_e) {}
      const seeded = seedStore();
      saveStore(seeded);
      return seeded;
    }

    function saveStore(store) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
      } catch (_e) {}
    }

    function hydrateAttendance(store, list) {
      return list.map(a => {
        const st = store.students.find(s => s.id === a.student_id) || null;
        const rec = store.profiles.find(p => p.id === a.recorded_by) || null;
        return {
          ...a,
          students: st ? { full_name: st.full_name, nis: st.nis, grade: st.grade, room: st.room, active: st.active } : null,
          recorder: rec ? { full_name: rec.full_name } : null
        };
      });
    }

    return {
      getDemoProfile(role) {
        const store = loadStore();
        return store.profiles.find(p => p.role === role) || store.profiles[0];
      },

      async signOut() {
        // Tidak ada sesi server di mode simulasi
      },

      async listStudents() {
        const store = loadStore();
        return [...store.students].sort((a, b) =>
          a.grade.localeCompare(b.grade) ||
          a.room.localeCompare(b.room) ||
          a.full_name.localeCompare(b.full_name)
        );
      },

      async findActiveStudent(idOrNis) {
        const store = loadStore();
        const q = idOrNis.trim();
        return store.students.find(s => s.active && (s.id === q || s.nis === q)) || null;
      },

      async createStudent(payload) {
        const store = loadStore();
        if (store.students.some(s => s.nis.toLowerCase() === payload.nis.toLowerCase())) {
          throw new Error(`NIS ${payload.nis} sudah terdaftar.`);
        }
        store.students.push({ id: makeUuid(), ...payload, active: true });
        saveStore(store);
      },

      async updateStudent(id, payload) {
        const store = loadStore();
        const idx = store.students.findIndex(s => s.id === id);
        if (idx === -1) throw new Error('Data siswa tidak ditemukan.');
        if (store.students.some(s => s.id !== id && s.nis.toLowerCase() === payload.nis.toLowerCase())) {
          throw new Error(`NIS ${payload.nis} sudah digunakan siswa lain.`);
        }
        store.students[idx] = { ...store.students[idx], ...payload };
        saveStore(store);
      },

      async setStudentActive(id, active) {
        const store = loadStore();
        const st = store.students.find(s => s.id === id);
        if (!st) throw new Error('Data siswa tidak ditemukan.');
        st.active = active;
        saveStore(store);
      },

      async getTodayDashboard(todayISO) {
        const store = loadStore();
        const activeStudentCount = store.students.filter(s => s.active).length;
        const rows = hydrateAttendance(
          store,
          store.attendance
            .filter(a => a.attendance_date === todayISO)
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
        );
        return { activeStudentCount, rows };
      },

      async recordAttendance({ studentId, attendanceDate, status, note, recordedBy }) {
        const store = loadStore();
        const existing = store.attendance.find(
          a => a.student_id === studentId && a.attendance_date === attendanceDate
        );
        if (existing) {
          return { duplicate: true, existingStatus: existing.status };
        }
        store.attendance.push({
          id: makeUuid(),
          student_id: studentId,
          attendance_date: attendanceDate,
          status,
          note: note || '',
          recorded_by: recordedBy,
          created_at: new Date().toISOString()
        });
        saveStore(store);
        return { duplicate: false };
      },

      async updateAttendance(id, { status, note }) {
        const store = loadStore();
        const rec = store.attendance.find(a => a.id === id);
        if (!rec) throw new Error('Catatan absensi tidak ditemukan.');
        rec.status = status;
        rec.note = note || '';
        saveStore(store);
      },

      async deleteAttendance(id) {
        const store = loadStore();
        store.attendance = store.attendance.filter(a => a.id !== id);
        saveStore(store);
      },

      async listAttendanceRange(fromDate, toDate) {
        const store = loadStore();
        const filtered = store.attendance
          .filter(a => a.attendance_date >= fromDate && a.attendance_date <= toDate)
          .sort((a, b) => a.attendance_date.localeCompare(b.attendance_date) || a.created_at.localeCompare(b.created_at));
        return hydrateAttendance(store, filtered);
      }
    };
  }

  // ================= NAVIGASI & ROLE UI =================
  function applyRoleUI() {
    const admin = isAdmin();
    document.querySelectorAll('.admin-only').forEach(el => {
      el.classList.toggle('hidden', !admin);
    });
    const name = currentProfile?.full_name || currentUser?.email || 'Petugas';
    $('welcomeTitle').textContent = `Selamat datang, ${name}`;
    $('roleEyebrow').textContent = admin ? 'STAFF TU / ADMINISTRATOR' : 'PORTAL GURU';
    $('welcomeSub').textContent = admin
      ? 'Anda memiliki akses penuh untuk mengelola data siswa, koreksi absensi, dan rekap laporan.'
      : 'Gunakan menu Pindai QR atau Input Manual untuk mencatat kehadiran siswa hari ini.';
    $('userChipName').textContent = name;
    $('userChipRole').textContent = admin ? 'Admin / TU' : 'Guru';
    $('userChip').classList.remove('hidden');
    $('demoBadge').classList.toggle('hidden', !isDemoMode);
    $('todayLabel').textContent = formatTodayID();
  }

  function switchTab(tabName) {
    if (tabName === 'users' && !isAdmin()) tabName = 'dashboard';
    if (tabName !== 'scan' && scanRunning) stopScanner();

    document.querySelectorAll('.tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tabview').forEach(view => {
      view.classList.toggle('hidden', view.id !== `tab-${tabName}`);
    });

    if (tabName === 'dashboard') loadDashboard();
    if (tabName === 'students') loadStudents();
    if (tabName === 'scan') refreshManualDatalist();
  }

  async function enterApp() {
    $('loginView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    $('logoutBtn').classList.remove('hidden');

    const today = getTodayISO();
    $('dateFrom').value = today;
    $('dateTo').value = today;

    applyRoleUI();
    switchTab('dashboard');
    await Promise.all([loadStudents(), loadDashboard()]);
  }

  function exitApp() {
    if (scanRunning) stopScanner();
    currentUser = null;
    currentProfile = null;
    allStudents = [];
    dashboardRows = [];
    reportCache = [];

    $('appView').classList.add('hidden');
    $('logoutBtn').classList.add('hidden');
    $('userChip').classList.add('hidden');
    $('demoBadge').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    $('password').value = '';
    setScanBanner('');
  }

  // ================= DASHBOARD =================
  async function loadDashboard() {
    const tbody = $('recentRows');
    const today = getTodayISO();
    $('todayLabel').textContent = formatTodayID();

    try {
      const { activeStudentCount, rows } = await api.getTodayDashboard(today);
      dashboardRows = rows;

      const activeRows = rows.filter(r => r.students?.active !== false);
      const hadirCount = activeRows.filter(r => r.status === 'Hadir').length;
      const lateCount = activeRows.filter(r => r.status === 'Terlambat').length;
      const excusedCount = activeRows.filter(r => ['Sakit', 'Izin'].includes(r.status)).length;
      const alpaCount = activeRows.filter(r => r.status === 'Alpa').length;

      $('statStudents').textContent = activeStudentCount;
      $('statPresent').textContent = hadirCount + lateCount;
      $('statPresentDetail').textContent = `${hadirCount} tepat waktu · ${lateCount} terlambat`;
      $('statExcused').textContent = excusedCount;
      $('statAlpaDetail').textContent = `${alpaCount} alpa tercatat`;
      $('statMissing').textContent = Math.max(0, activeStudentCount - activeRows.length);

      renderDashboardTable();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">Gagal memuat ringkasan: ${esc(err.message)}</td></tr>`;
    }
  }

  function renderDashboardTable() {
    const tbody = $('recentRows');
    const q = $('dashboardSearch').value.trim().toLowerCase();
    const filtered = dashboardRows.filter(r => {
      if (!q) return true;
      const haystack = `${r.students?.full_name || ''} ${r.students?.nis || ''} ${r.students?.grade || ''}-${r.students?.room || ''} ${r.status} ${r.note || ''}`.toLowerCase();
      return haystack.includes(q);
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">${dashboardRows.length ? 'Tidak ada catatan yang cocok dengan pencarian.' : 'Belum ada catatan absensi hari ini.'}</td></tr>`;
      return;
    }

    const admin = isAdmin();
    tbody.innerHTML = filtered.map(r => `
      <tr>
        <td>${esc(formatTimeID(r.created_at))}</td>
        <td><strong>${esc(r.students?.full_name || '-')}</strong></td>
        <td>${esc(r.students ? `${r.students.grade}-${r.students.room}` : '-')}</td>
        <td><span class="badge ${statusBadgeClass(r.status)}">${esc(r.status)}</span></td>
        <td class="note-cell" title="${esc(r.note || '')}">${esc(r.note || '-')}</td>
        <td>${esc(r.recorder?.full_name || '-')}</td>
        <td class="admin-only ${admin ? '' : 'hidden'}">
          ${admin ? `
            <div class="action-cell">
              <button type="button" class="btn btn-outline btn-sm edit-att-btn" data-id="${esc(r.id)}" data-source="dashboard">Edit</button>
              <button type="button" class="btn btn-danger-outline btn-sm del-att-btn" data-id="${esc(r.id)}" data-name="${esc(r.students?.full_name || '')}">Hapus</button>
            </div>
          ` : ''}
        </td>
      </tr>
    `).join('');

    bindAttendanceRowActions(tbody);
  }

  // ================= DATA SISWA =================
  async function loadStudents() {
    const tbody = $('studentRows');
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">Memuat data siswa…</td></tr>';
    try {
      allStudents = await api.listStudents();
      renderStudentsTable();
      refreshManualDatalist();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">Gagal memuat data siswa: ${esc(err.message)}</td></tr>`;
    }
  }

  function refreshManualDatalist() {
    const dl = $('studentOptions');
    const active = allStudents.filter(s => s.active);
    dl.innerHTML = active.map(s =>
      `<option value="${esc(`${s.full_name} — NIS ${s.nis} (${s.grade}-${s.room})`)}"></option>`
    ).join('');
  }

  function renderStudentsTable() {
    const tbody = $('studentRows');
    const q = $('studentSearch').value.trim().toLowerCase();
    const cls = $('classFilter').value;
    const statusVal = isAdmin() ? $('statusFilter').value : 'active';

    const list = allStudents.filter(s => {
      if (statusVal === 'active' && !s.active) return false;
      if (statusVal === 'inactive' && s.active) return false;
      if (cls && s.grade !== cls) return false;
      if (!q) return true;
      return `${s.full_name} ${s.nis} ${s.grade}-${s.room} ${s.id}`.toLowerCase().includes(q);
    });

    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">Tidak ada data siswa yang cocok.</td></tr>';
      return;
    }

    const admin = isAdmin();
    tbody.innerHTML = list.map(s => `
      <tr>
        <td><strong>${esc(s.full_name)}</strong></td>
        <td><code>${esc(s.nis)}</code></td>
        <td>${esc(s.grade)}-${esc(s.room)}</td>
        <td><span class="badge ${s.active ? 'badge-aktif' : 'badge-nonaktif'}">${s.active ? 'Aktif' : 'Nonaktif'}</span></td>
        <td>
          <button type="button" class="btn btn-secondary btn-sm qr-btn" data-id="${esc(s.id)}">Lihat &amp; Cetak QR</button>
        </td>
        <td class="admin-only ${admin ? '' : 'hidden'}">
          ${admin ? `
            <div class="action-cell">
              <button type="button" class="btn btn-outline btn-sm edit-student-btn" data-id="${esc(s.id)}">Edit</button>
              <button type="button" class="btn ${s.active ? 'btn-danger-outline' : 'btn-secondary'} btn-sm toggle-student-btn" data-id="${esc(s.id)}" data-active="${s.active ? '1' : '0'}">
                ${s.active ? 'Nonaktifkan' : 'Aktifkan'}
              </button>
            </div>
          ` : ''}
        </td>
      </tr>
    `).join('');

    tbody.querySelectorAll('.qr-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const st = allStudents.find(x => x.id === btn.dataset.id);
        if (st) openQrModal(st);
      });
    });

    tbody.querySelectorAll('.edit-student-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const st = allStudents.find(x => x.id === btn.dataset.id);
        if (st) openStudentForm(st);
      });
    });

    tbody.querySelectorAll('.toggle-student-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const isCurrentlyActive = btn.dataset.active === '1';
        const st = allStudents.find(x => x.id === btn.dataset.id);
        const msg = isCurrentlyActive
          ? `Nonaktifkan ${st?.full_name || 'siswa ini'}? Riwayat absensi sebelumnya tetap tersimpan.`
          : `Aktifkan kembali ${st?.full_name || 'siswa ini'}?`;
        if (!window.confirm(msg)) return;
        try {
          await api.setStudentActive(btn.dataset.id, !isCurrentlyActive);
          toast(isCurrentlyActive ? 'Siswa dinonaktifkan.' : 'Siswa diaktifkan kembali.');
          await Promise.all([loadStudents(), loadDashboard()]);
        } catch (err) {
          toast('Gagal mengubah status: ' + err.message);
        }
      });
    });
  }

  function openStudentForm(student = null) {
    const form = $('studentForm');
    form.classList.remove('hidden');
    if (student) {
      $('studentFormTitle').textContent = 'Edit Data Siswa';
      $('studentSubmitBtn').textContent = 'Simpan Perubahan';
      $('editStudentId').value = student.id;
      $('studentName').value = student.full_name;
      $('studentNis').value = student.nis;
      $('studentClass').value = student.grade;
      $('studentRoom').value = student.room;
    } else {
      $('studentFormTitle').textContent = 'Tambah Siswa Baru';
      $('studentSubmitBtn').textContent = 'Simpan Data Siswa';
      $('editStudentId').value = '';
      form.reset();
    }
    $('studentName').focus();
  }

  function closeStudentForm() {
    $('studentForm').reset();
    $('editStudentId').value = '';
    $('studentForm').classList.add('hidden');
  }

  // ================= MODAL KARTU QR =================
  function openQrModal(student) {
    activeQrStudent = student;
    $('qrStudentName').textContent = student.full_name;
    $('qrStudentMeta').textContent = `NIS: ${student.nis} · Kelas ${student.grade}-${student.room}`;
    $('qrStudentId').textContent = student.id;

    const box = $('qrCanvasBox');
    box.innerHTML = '';

    if (window.QRCode) {
      new window.QRCode(box, {
        text: student.id,
        width: 196,
        height: 196,
        colorDark: '#182230',
        colorLight: '#ffffff',
        correctLevel: window.QRCode.CorrectLevel.M
      });
    } else {
      box.innerHTML = '<p class="muted">Pustaka QR belum dimuat. Periksa koneksi internet.</p>';
    }

    $('qrModal').classList.remove('hidden');
  }

  function closeQrModal() {
    $('qrModal').classList.add('hidden');
    activeQrStudent = null;
  }

  function downloadQrImage() {
    if (!activeQrStudent) return;
    const box = $('qrCanvasBox');
    const canvas = box.querySelector('canvas');
    const img = box.querySelector('img');
    const dataUrl = canvas ? canvas.toDataURL('image/png') : (img ? img.src : null);
    if (!dataUrl) {
      toast('Gambar QR belum siap diunduh.');
      return;
    }
    const a = document.createElement('a');
    const safeName = activeQrStudent.full_name.replace(/[^a-z0-9]+/gi, '_');
    a.href = dataUrl;
    a.download = `QR_${activeQrStudent.nis}_${safeName}.png`;
    a.click();
  }

  // ================= PINDAI QR & INPUT MANUAL =================
  function resolveStudentQuery(rawInput) {
    const val = rawInput.trim();
    if (!val) return null;

    // 1. Cocokkan langsung dengan format datalist: "Nama — NIS 12345 (VII-A)"
    const nisMatch = val.match(/NIS\s+([^\s)]+)/i);
    if (nisMatch) {
      const byNis = allStudents.find(s => s.active && s.nis.toLowerCase() === nisMatch[1].toLowerCase());
      if (byNis) return byNis.id;
    }

    // 2. Cocokkan dengan ID atau NIS di cache lokal
    const exact = allStudents.find(
      s => s.active && (s.id === val || s.nis.toLowerCase() === val.toLowerCase() || s.full_name.toLowerCase() === val.toLowerCase())
    );
    if (exact) return exact.id;

    // 3. Kembalikan nilai mentah agar dicek langsung ke database (untuk siswa baru)
    return val;
  }

  async function processAttendance({ rawIdentifier, status, note = '', source = 'scan' }) {
    const today = getTodayISO();
    const target = resolveStudentQuery(rawIdentifier);
    if (!target) {
      const msg = 'Masukkan nama, NIS, atau pindai QR siswa terlebih dahulu.';
      if (source === 'scan') setScanBanner(msg, 'error');
      else setFeedback('manualMessage', msg, true);
      return false;
    }

    try {
      // Cek langsung ke backend agar tidak bergantung pada cache memori
      const student = await api.findActiveStudent(target);
      if (!student) {
        const msg = 'Siswa tidak ditemukan atau berstatus nonaktif.';
        if (source === 'scan') {
          setScanBanner(msg, 'error');
          playBeep(false);
        } else {
          setFeedback('manualMessage', msg, true);
        }
        return false;
      }

      const result = await api.recordAttendance({
        studentId: student.id,
        attendanceDate: today,
        status,
        note: note.trim(),
        recordedBy: currentUser.id
      });

      if (result.duplicate) {
        const info = result.existingStatus ? ` (${result.existingStatus})` : '';
        const msg = `${student.full_name} (${student.grade}-${student.room}) sudah tercatat hari ini${info}.`;
        if (source === 'scan') {
          setScanBanner(msg, 'warn');
          playBeep(false);
        } else {
          setFeedback('manualMessage', msg, true);
        }
        return false;
      }

      const okMsg = `Tercatat: ${student.full_name} (${student.grade}-${student.room}) — ${status}`;
      if (source === 'scan') {
        setScanBanner(okMsg, 'ok');
        playBeep(true);
      } else {
        setFeedback('manualMessage', okMsg, false);
      }
      toast(okMsg);
      loadDashboard();
      return true;
    } catch (err) {
      const msg = 'Gagal menyimpan absensi: ' + err.message;
      if (source === 'scan') {
        setScanBanner(msg, 'error');
        playBeep(false);
      } else {
        setFeedback('manualMessage', msg, true);
      }
      return false;
    }
  }

  async function startScanner() {
    if (!window.Html5Qrcode) {
      setScanBanner('Pustaka pemindai QR belum dimuat. Periksa koneksi internet.', 'error');
      return;
    }
    if (scanRunning) return;

    $('reader').innerHTML = '';
    try {
      scanner = new window.Html5Qrcode('reader');
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        async decodedText => {
          if (scanCooldown) return;
          scanCooldown = true;

          const status = $('scanStatus').value || 'Hadir';
          const continuous = $('continuousScan').checked;

          if (!continuous) {
            await stopScanner();
          }

          await processAttendance({
            rawIdentifier: decodedText,
            status,
            source: 'scan'
          });

          if (continuous && scanRunning) {
            setTimeout(() => {
              scanCooldown = false;
            }, 2500);
          } else {
            scanCooldown = false;
          }
        },
        () => {}
      );

      scanRunning = true;
      scanCooldown = false;
      $('startScan').disabled = true;
      $('stopScan').disabled = false;
      setScanBanner('Kamera aktif. Arahkan ke kartu QR siswa.', 'ok');
    } catch (err) {
      $('reader').innerHTML = '<p class="reader-hint">Kamera tidak dapat diakses. Pastikan izin kamera aktif dan halaman dibuka lewat HTTPS atau localhost.</p>';
      setScanBanner('Gagal membuka kamera: ' + (err.message || err), 'error');
    }
  }

  async function stopScanner() {
    if (scanner && scanRunning) {
      try {
        await scanner.stop();
        await scanner.clear();
      } catch (_e) {}
    }
    scanner = null;
    scanRunning = false;
    scanCooldown = false;
    $('startScan').disabled = false;
    $('stopScan').disabled = true;
    $('reader').innerHTML = '<p class="reader-hint">Kamera dihentikan. Tekan <strong>Mulai Kamera</strong> untuk memindai lagi.</p>';
  }

  // ================= KOREKSI & HAPUS ABSENSI (ADMIN) =================
  function bindAttendanceRowActions(container) {
    container.querySelectorAll('.edit-att-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const list = btn.dataset.source === 'report' ? reportCache : dashboardRows;
        const rec = list.find(x => x.id === btn.dataset.id);
        if (!rec) return;
        $('editAttId').value = rec.id;
        $('editAttStudentInfo').textContent = `${rec.students?.full_name || '-'} (${rec.students?.grade || ''}-${rec.students?.room || ''}) · ${rec.attendance_date}`;
        $('editAttStatus').value = rec.status;
        $('editAttNote').value = rec.note || '';
        $('editAttendanceModal').classList.remove('hidden');
      });
    });

    container.querySelectorAll('.del-att-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!window.confirm(`Hapus catatan absensi untuk ${btn.dataset.name || 'siswa ini'}?`)) return;
        try {
          await api.deleteAttendance(btn.dataset.id);
          toast('Catatan absensi dihapus.');
          await loadDashboard();
          if (reportCache.length) await loadReport();
        } catch (err) {
          toast('Gagal menghapus catatan: ' + err.message);
        }
      });
    });
  }

  function closeEditAttModal() {
    $('editAttendanceModal').classList.add('hidden');
  }

  // ================= REKAP & EKSPOR EXCEL =================
  async function loadReport() {
    const from = $('dateFrom').value;
    const to = $('dateTo').value;
    const cls = $('reportClass').value;
    const statusFilter = $('reportStatus').value;

    if (!from || !to || from > to) {
      setFeedback('reportMessage', 'Rentang tanggal tidak valid. Pastikan tanggal awal tidak melebihi tanggal akhir.', true);
      return;
    }

    const tbody = $('reportRows');
    tbody.innerHTML = '<tr><td colspan="9" class="empty-cell">Memuat rekap absensi…</td></tr>';
    setFeedback('reportMessage', '');

    try {
      const data = await api.listAttendanceRange(from, to);
      reportCache = data.filter(r => {
        if (cls && r.students?.grade !== cls) return false;
        if (statusFilter && r.status !== statusFilter) return false;
        return true;
      });

      renderReportSummary();
      renderReportTable();
      setFeedback('reportMessage', `Menampilkan ${reportCache.length} catatan dari ${from} sampai ${to}.`);
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">Gagal memuat rekap: ${esc(err.message)}</td></tr>`;
      setFeedback('reportMessage', 'Gagal memuat rekap: ' + err.message, true);
    }
  }

  function renderReportSummary() {
    const box = $('reportSummary');
    if (!reportCache.length) {
      box.classList.add('hidden');
      return;
    }
    const counts = { Hadir: 0, Terlambat: 0, Sakit: 0, Izin: 0, Alpa: 0 };
    reportCache.forEach(r => {
      if (counts[r.status] !== undefined) counts[r.status]++;
    });
    box.innerHTML = `
      <span class="summary-chip">Total <strong>${reportCache.length}</strong></span>
      <span class="summary-chip">Hadir <strong>${counts.Hadir}</strong></span>
      <span class="summary-chip">Terlambat <strong>${counts.Terlambat}</strong></span>
      <span class="summary-chip">Sakit <strong>${counts.Sakit}</strong></span>
      <span class="summary-chip">Izin <strong>${counts.Izin}</strong></span>
      <span class="summary-chip">Alpa <strong>${counts.Alpa}</strong></span>
    `;
    box.classList.remove('hidden');
  }

  function renderReportTable() {
    const tbody = $('reportRows');
    if (!reportCache.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="empty-cell">Tidak ada data absensi pada filter ini.</td></tr>';
      return;
    }

    const admin = isAdmin();
    tbody.innerHTML = reportCache.map(r => `
      <tr>
        <td>${esc(r.attendance_date)}</td>
        <td>${esc(formatTimeID(r.created_at))}</td>
        <td><strong>${esc(r.students?.full_name || '-')}</strong></td>
        <td><code>${esc(r.students?.nis || '-')}</code></td>
        <td>${esc(r.students ? `${r.students.grade}-${r.students.room}` : '-')}</td>
        <td><span class="badge ${statusBadgeClass(r.status)}">${esc(r.status)}</span></td>
        <td class="note-cell" title="${esc(r.note || '')}">${esc(r.note || '-')}</td>
        <td>${esc(r.recorder?.full_name || '-')}</td>
        <td class="admin-only ${admin ? '' : 'hidden'}">
          ${admin ? `
            <div class="action-cell">
              <button type="button" class="btn btn-outline btn-sm edit-att-btn" data-id="${esc(r.id)}" data-source="report">Edit</button>
              <button type="button" class="btn btn-danger-outline btn-sm del-att-btn" data-id="${esc(r.id)}" data-name="${esc(r.students?.full_name || '')}">Hapus</button>
            </div>
          ` : ''}
        </td>
      </tr>
    `).join('');

    bindAttendanceRowActions(tbody);
  }

  function exportExcel() {
    if (!reportCache.length) {
      setFeedback('reportMessage', 'Tekan Tampilkan terlebih dahulu. Belum ada data untuk diekspor.', true);
      return;
    }
    if (!window.XLSX) {
      setFeedback('reportMessage', 'Pustaka Excel belum termuat. Periksa koneksi internet.', true);
      return;
    }

    const rows = reportCache.map((r, idx) => ({
      No: idx + 1,
      Tanggal: safeExcelCell(r.attendance_date),
      Waktu: safeExcelCell(formatTimeID(r.created_at)),
      'Nama Siswa': safeExcelCell(r.students?.full_name || ''),
      NIS: safeExcelCell(r.students?.nis || ''),
      Kelas: safeExcelCell(r.students ? `${r.students.grade}-${r.students.room}` : ''),
      Status: safeExcelCell(r.status),
      Keterangan: safeExcelCell(r.note || ''),
      Pencatat: safeExcelCell(r.recorder?.full_name || '')
    }));

    const ws = window.XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 5 }, { wch: 12 }, { wch: 8 }, { wch: 26 },
      { wch: 14 }, { wch: 9 }, { wch: 12 }, { wch: 24 }, { wch: 24 }
    ];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Rekap Absensi');
    const filename = `Rekap_Absensi_SMPN2_Cibalong_${$('dateFrom').value}_sd_${$('dateTo').value}.xlsx`;
    window.XLSX.writeFile(wb, filename);
    toast('File Excel berhasil diunduh.');
  }

  // ================= EVENT LISTENERS =================
  function bindEvents() {
    // Login Supabase
    $('loginForm').addEventListener('submit', async e => {
      e.preventDefault();
      if (!configOK) {
        setFeedback('loginMessage', 'Konfigurasi Supabase belum diisi di config.js. Anda bisa mencoba lewat Mode Simulasi di bawah.', true);
        return;
      }
      const btn = $('loginSubmitBtn');
      btn.disabled = true;
      setFeedback('loginMessage', 'Memeriksa akun…');
      authLock = true;
      try {
        const user = await api.signIn($('email').value.trim(), $('password').value);
        const profile = await api.getProfile(user.id);
        currentUser = user;
        currentProfile = profile;
        isDemoMode = false;
        setFeedback('loginMessage', '');
        await enterApp();
      } catch (err) {
        setFeedback('loginMessage', err.message || 'Email atau kata sandi salah.', true);
        try { await api.signOut(); } catch (_e) {}
      } finally {
        authLock = false;
        btn.disabled = false;
      }
    });

    // Login Mode Simulasi Lokal
    const startDemo = async role => {
      const demoApi = createDemoApi();
      api = demoApi;
      isDemoMode = true;
      const prof = demoApi.getDemoProfile(role);
      currentProfile = prof;
      currentUser = { id: prof.id, email: `${role}@smpn2cibalong.sch.id` };
      setFeedback('loginMessage', '');
      await enterApp();
      toast(`Masuk dalam Mode Simulasi sebagai ${role === 'admin' ? 'Admin / TU' : 'Guru'}.`);
    };
    $('demoAdminBtn').addEventListener('click', () => startDemo('admin'));
    $('demoGuruBtn').addEventListener('click', () => startDemo('guru'));

    // Logout
    $('logoutBtn').addEventListener('click', async () => {
      if (api) {
        try { await api.signOut(); } catch (_e) {}
      }
      exitApp();
    });

    // Navigasi Tab
    document.querySelectorAll('.tab').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Dashboard
    $('refreshBtn').addEventListener('click', loadDashboard);
    $('dashboardSearch').addEventListener('input', renderDashboardTable);

    // Scanner & Input Manual
    $('startScan').addEventListener('click', startScanner);
    $('stopScan').addEventListener('click', stopScanner);
    $('manualForm').addEventListener('submit', async e => {
      e.preventDefault();
      const ok = await processAttendance({
        rawIdentifier: $('manualStudentInput').value,
        status: $('manualStatus').value,
        note: $('manualNote').value,
        source: 'manual'
      });
      if (ok) {
        $('manualStudentInput').value = '';
        $('manualNote').value = '';
        $('manualStudentInput').focus();
      }
    });

    // Data Siswa
    $('addStudentToggle').addEventListener('click', () => {
      if ($('studentForm').classList.contains('hidden')) openStudentForm(null);
      else closeStudentForm();
    });
    $('cancelStudent').addEventListener('click', closeStudentForm);
    $('resetStudentBtn').addEventListener('click', closeStudentForm);
    $('studentSearch').addEventListener('input', renderStudentsTable);
    $('classFilter').addEventListener('change', renderStudentsTable);
    $('statusFilter').addEventListener('change', renderStudentsTable);

    $('studentForm').addEventListener('submit', async e => {
      e.preventDefault();
      if (!isAdmin()) return;
      const editId = $('editStudentId').value;
      const payload = {
        full_name: $('studentName').value.trim(),
        nis: $('studentNis').value.trim(),
        grade: $('studentClass').value,
        room: $('studentRoom').value.trim().toUpperCase()
      };
      if (!payload.full_name || !payload.nis || !payload.room) {
        toast('Mohon lengkapi seluruh data siswa.');
        return;
      }

      try {
        if (editId) {
          await api.updateStudent(editId, payload);
          toast('Perubahan data siswa disimpan.');
        } else {
          await api.createStudent({ ...payload, active: true });
          toast('Siswa baru berhasil ditambahkan.');
        }
        closeStudentForm();
        await Promise.all([loadStudents(), loadDashboard()]);
      } catch (err) {
        toast('Gagal menyimpan siswa: ' + err.message);
      }
    });

    // Rekap & Excel
    $('loadReport').addEventListener('click', loadReport);
    $('exportExcel').addEventListener('click', exportExcel);

    // Modal QR
    $('closeQrModal').addEventListener('click', closeQrModal);
    $('qrModal').addEventListener('click', e => {
      if (e.target === $('qrModal')) closeQrModal();
    });
    $('printQrBtn').addEventListener('click', () => window.print());
    $('downloadQrBtn').addEventListener('click', downloadQrImage);
    $('copyQrIdBtn').addEventListener('click', async () => {
      if (!activeQrStudent) return;
      try {
        await navigator.clipboard.writeText(activeQrStudent.id);
        toast('ID QR siswa disalin ke clipboard.');
      } catch (_e) {
        toast('ID QR: ' + activeQrStudent.id);
      }
    });

    // Modal Koreksi Absensi
    $('closeEditAttModal').addEventListener('click', closeEditAttModal);
    $('cancelEditAttBtn').addEventListener('click', closeEditAttModal);
    $('editAttendanceModal').addEventListener('click', e => {
      if (e.target === $('editAttendanceModal')) closeEditAttModal();
    });
    $('editAttendanceForm').addEventListener('submit', async e => {
      e.preventDefault();
      if (!isAdmin()) return;
      try {
        await api.updateAttendance($('editAttId').value, {
          status: $('editAttStatus').value,
          note: $('editAttNote').value.trim(),
          updatedBy: currentUser.id
        });
        closeEditAttModal();
        toast('Catatan absensi berhasil diperbarui.');
        await loadDashboard();
        if (reportCache.length) await loadReport();
      } catch (err) {
        toast('Gagal memperbarui absensi: ' + err.message);
      }
    });

    // Tutup modal dengan tombol Escape
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        closeQrModal();
        closeEditAttModal();
      }
    });
  }

  // ================= INISIALISASI =================
  async function init() {
    $('year').textContent = new Date().getFullYear();
    initSchoolLogos();
    bindEvents();

    if (!configOK) {
      $('demoBox').classList.remove('hidden');
      setFeedback('loginMessage', 'Konfigurasi Supabase belum diisi. Gunakan Mode Simulasi di bawah untuk langsung mencoba aplikasi.');
      return;
    }

    if (!window.supabase) {
      setFeedback('loginMessage', 'Pustaka Supabase gagal dimuat. Periksa koneksi internet Anda.', true);
      return;
    }

    const client = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
    api = createSupabaseApi(client);

    const { data: { session } } = await client.auth.getSession();
    if (session?.user) {
      authLock = true;
      try {
        const profile = await api.getProfile(session.user.id);
        currentUser = session.user;
        currentProfile = profile;
        await enterApp();
      } catch (err) {
        setFeedback('loginMessage', err.message, true);
        await api.signOut();
      } finally {
        authLock = false;
      }
    }

    client.auth.onAuthStateChange(async (_event, nextSession) => {
      if (authLock || isDemoMode) return;
      if (nextSession?.user && !currentUser) {
        authLock = true;
        try {
          const profile = await api.getProfile(nextSession.user.id);
          currentUser = nextSession.user;
          currentProfile = profile;
          await enterApp();
        } catch (_err) {
          exitApp();
        } finally {
          authLock = false;
        }
      } else if (!nextSession && currentUser) {
        exitApp();
      }
    });
  }

  init();
})();
