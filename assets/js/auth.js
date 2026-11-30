/**
 * ============================================================================
 * PERSONAL DOCUMENT MANAGER - AUTH, SESSION, NAVIGATION & THEME (auth.js)
 * Manages Login/Logout Flow, Role-Based Navigation Guard, Theme Switching,
 * and App Shell Initialization
 * ============================================================================
 */

window.PDM_AUTH = (function() {

  function initTheme() {
    var saved = localStorage.getItem(PDM_CONFIG.STORAGE_KEYS.THEME) || 'light';
    document.documentElement.setAttribute('data-theme', saved);
    updateThemeButtons(saved);
  }

  function toggleTheme() {
    var current = document.documentElement.getAttribute('data-theme') || 'light';
    var next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(PDM_CONFIG.STORAGE_KEYS.THEME, next);
    updateThemeButtons(next);
  }

  function updateThemeButtons(theme) {
    var labelEl = document.getElementById('themeToggleLabel');
    if (labelEl) {
      labelEl.textContent = theme === 'dark' ? 'Mode Terang' : 'Mode Gelap';
    }
  }

  function getCachedUser() {
    var raw = localStorage.getItem(PDM_CONFIG.STORAGE_KEYS.SESSION_USER);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function getToken() {
    return localStorage.getItem(PDM_CONFIG.STORAGE_KEYS.SESSION_TOKEN) || '';
  }

  async function login(username, password) {
    var data = await PDM_API.request('auth.login', {
      username: username,
      password: password
    });
    localStorage.setItem(PDM_CONFIG.STORAGE_KEYS.SESSION_TOKEN, data.token);
    localStorage.setItem(PDM_CONFIG.STORAGE_KEYS.SESSION_USER, JSON.stringify(data.user));
    return data;
  }

  function logout() {
    var token = getToken();
    _bootstrapPromise = null;

    // 1. Kirim pencabutan sesi ke server secara non-blocking (sendBeacon / keepalive)
    if (window.PDM_API && typeof PDM_API.sendLogoutBeacon === 'function') {
      PDM_API.sendLogoutBeacon(token);
    } else if (window.PDM_API && typeof PDM_API.clearCache === 'function') {
      PDM_API.clearCache();
    }

    // 2. Hapus kredensial sesi lokal & arahkan instan (0 ms) ke halaman login
    localStorage.removeItem(PDM_CONFIG.STORAGE_KEYS.SESSION_TOKEN);
    localStorage.removeItem(PDM_CONFIG.STORAGE_KEYS.SESSION_USER);
    window.location.replace('login.html');
  }

  var _bootstrapPromise = null;

  function applyBootstrapData(boot) {
    if (!boot) return null;
    if (boot.user) {
      localStorage.setItem(PDM_CONFIG.STORAGE_KEYS.SESSION_USER, JSON.stringify(boot.user));
      applyUserToShell(boot.user);
    }
    if (window.PDM_API && typeof PDM_API.seedCache === 'function') {
      if (boot.dashboard) {
        PDM_API.seedCache('dashboard.stats', {}, boot.dashboard);
        // Fast-path data kosong: seed halaman daftar dokumen aktif & arsip agar pindah menu langsung 0 ms
        if (boot.dashboard.isEmpty === true || Number(boot.dashboard.totalAllDocuments || 0) === 0) {
          var emptyPage = {
            items: [],
            pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 1 }
          };
          PDM_API.seedCache('documents.list', {
            status: 'ACTIVE', page: 1, limit: 10, sortBy: 'CreatedAt', sortDir: 'DESC'
          }, emptyPage);
          PDM_API.seedCache('documents.list', {
            status: 'ARCHIVED', page: 1, limit: 10, sortBy: 'UpdatedAt', sortDir: 'DESC'
          }, emptyPage);
        }
      }
      if (Array.isArray(boot.categories)) {
        PDM_API.seedCache('categories.list', {}, boot.categories);
      }
      if (Array.isArray(boot.users)) {
        PDM_API.seedCache('users.list', {}, boot.users);
      }
      if (boot.backupOverview) {
        PDM_API.seedCache('backup.overview', {}, boot.backupOverview);
      }
    }
    return boot;
  }

  /**
   * Memuat paket bootstrap awal (validasi sesi + dashboard + kategori + data ringan) dalam 1x request GAS.
   * Dilengkapi fallback otomatis ke auth.me apabila deployment backend GAS belum mendukung app.bootstrap.
   */
  function runAppBootstrap() {
    if (_bootstrapPromise) return _bootstrapPromise;
    _bootstrapPromise = PDM_API.request('app.bootstrap', {}).then(function(boot) {
      return applyBootstrapData(boot);
    }).catch(function(err) {
      var msg = (err && err.message) ? String(err.message) : '';
      // Fallback kompatibilitas jika backend lama belum memiliki action app.bootstrap
      if (msg.indexOf('tidak dikenali') !== -1 || msg.indexOf('app.bootstrap') !== -1) {
        return PDM_API.request('auth.me', {}).then(function(me) {
          if (me && me.user) {
            localStorage.setItem(PDM_CONFIG.STORAGE_KEYS.SESSION_USER, JSON.stringify(me.user));
            applyUserToShell(me.user);
          }
          return me;
        });
      }
      throw err;
    });
    return _bootstrapPromise;
  }

  function getBootstrapPromise() {
    return _bootstrapPromise;
  }

  /**
   * Memverifikasi sesi di halaman utama (index.html)
   * dan menerapkan pembatasan menu sesuai Role (ADMIN vs USER).
   * Menggunakan single-request app.bootstrap + fast-boot cachedUser agar tidak terjadi waterfall 2x request GAS saat startup.
   */
  async function guardMainApp() {
    initTheme();

    var token = getToken();
    if (!token) {
      window.location.href = 'login.html';
      return null;
    }

    var cachedUser = getCachedUser();
    if (cachedUser && cachedUser.UserID && cachedUser.Role) {
      applyUserToShell(cachedUser);
      // Jalankan 1x bootstrap terpadu di background (dipakai bersama oleh dashboard.js tanpa request dobel)
      runAppBootstrap().catch(function() {
        // Jika UNAUTHORIZED, api.js sudah otomatis mengarahkan ke login.html?expired=1
      });
      return cachedUser;
    }

    try {
      var boot = await runAppBootstrap();
      var user = boot && boot.user ? boot.user : null;
      if (!user) throw new Error('Data pengguna tidak ditemukan.');
      return user;
    } catch (err) {
      localStorage.removeItem(PDM_CONFIG.STORAGE_KEYS.SESSION_TOKEN);
      localStorage.removeItem(PDM_CONFIG.STORAGE_KEYS.SESSION_USER);
      window.location.href = 'login.html?expired=1';
      return null;
    }
  }

  function applyUserToShell(user) {
    var isAdmin = (user.Role === 'ADMIN');

    // Update Sidebar Profile Info
    var initials = String(user.Nama || user.Username || 'U')
      .split(' ')
      .map(function(w) { return w.charAt(0); })
      .join('')
      .substring(0, 2)
      .toUpperCase();

    var avatarEl = document.getElementById('sidebarAvatar');
    var nameEl = document.getElementById('sidebarUserName');
    var roleEl = document.getElementById('sidebarUserRole');

    if (avatarEl) avatarEl.textContent = initials;
    if (nameEl) nameEl.textContent = user.Nama;
    if (roleEl) {
      roleEl.innerHTML = isAdmin
        ? '<span class="badge badge-green" style="padding:1px 7px;font-size:10px;">ADMINISTRATOR</span>'
        : '<span class="badge badge-gray" style="padding:1px 7px;font-size:10px;">PERSONAL USER</span>';
    }

    // Tampilkan/sembunyikan elemen khusus Admin
    var adminEls = document.querySelectorAll('.admin-only');
    adminEls.forEach(function(el) {
      el.style.display = isAdmin ? '' : 'none';
    });

    // Update indikator koneksi (Live GAS vs Belum Dikonfigurasi di config.js)
    var connText = document.getElementById('connectionModeText');
    var connDot = document.getElementById('connectionPulseDot');
    if (connText) {
      if (PDM_UTILS.isLiveGasMode()) {
        connText.textContent = 'Cloud Connected (GAS)';
        if (connDot) connDot.className = 'pulse-dot';
      } else {
        connText.textContent = 'Mode Lokal (Isi GAS_WEB_APP_URL di config.js)';
        if (connDot) connDot.className = 'pulse-dot warning';
      }
    }
  }

  /**
   * Navigasi antar View di dalam Single Page Application (index.html)
   */
  function navigateTo(viewName, params) {
    var user = getCachedUser();
    var isAdmin = user && user.Role === 'ADMIN';

    // Guard halaman khusus Admin
    if ((viewName === 'backup' || viewName === 'users') && !isAdmin) {
      PDM_UTILS.showToast('Akses Ditolak', 'Halaman tersebut hanya dapat diakses oleh Administrator.', 'error');
      return;
    }

    var allViews = document.querySelectorAll('.view-section');
    allViews.forEach(function(sec) {
      sec.classList.remove('active');
    });

    var targetEl = document.getElementById('view-' + viewName);
    if (targetEl) {
      targetEl.classList.add('active');
    }

    var navBtns = document.querySelectorAll('.nav-item[data-view]');
    navBtns.forEach(function(btn) {
      if (btn.getAttribute('data-view') === viewName) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    // Tutup sidebar mobile jika sedang terbuka
    var sb = document.getElementById('appSidebar');
    if (sb) sb.classList.remove('mobile-open');

    // Update Judul Halaman di Topbar
    var titles = {
      'dashboard': {
        title: isAdmin ? 'Dashboard Administrator' : 'Dashboard Ruang Pribadi',
        sub: isAdmin
          ? 'Ringkasan seluruh dokumen, kapasitas, pengguna, dan status replikasi Drive A ke Drive B'
          : 'Ringkasan dokumen pribadi Anda beserta status backup otomatis'
      },
      'my-documents': {
        title: isAdmin ? 'Seluruh Dokumen Aktif' : 'Dokumen Saya',
        sub: 'Kelola dokumen aktif yang tersimpan di Google Drive A & terbackup ke Drive B'
      },
      'search': {
        title: 'Pencarian & Filter Dokumen Tingkat Lanjut',
        sub: 'Cari berdasarkan nama file, kategori, format, pemilik, rentang tanggal, dan status backup'
      },
      'upload': {
        title: 'Upload Dokumen Baru',
        sub: 'Unggah PDF, JPG, JPEG, atau PNG ke Google Drive A dengan auto-backup ke Google Drive B'
      },
      'archive': {
        title: 'Arsip Dokumen',
        sub: 'Dokumen yang diarsipkan dari Drive A (Salinan cadangan di Drive B tetap utuh dan terlindungi)'
      },
      'preview': {
        title: 'Detail & Preview Dokumen',
        sub: 'Pratinjau dokumen terautentikasi, rincian metadata, checksum SHA-256, dan QR Code internal'
      },
      'backup': {
        title: 'Backup Center (Drive A \u2192 Drive B)',
        sub: 'Pusat kendali replikasi satu arah lintas akun Google Drive, antrean retry, dan audit integritas'
      },
      'users': {
        title: 'Manajemen Pengguna & Hak Akses',
        sub: 'Kelola akun pengguna, status aktif/nonaktif, reset password, dan kuota dokumen'
      },
      'settings': {
        title: 'Pengaturan Sistem & Konfigurasi Cloud',
        sub: 'Konfigurasi Google Drive A, Google Drive B, kategori dokumen, keamanan akun, dan Time-Driven Trigger'
      }
    };

    var meta = titles[viewName] || { title: PDM_CONFIG.APP_NAME, sub: '' };
    var h1 = document.getElementById('topbarTitle');
    var p = document.getElementById('topbarSubtitle');
    if (h1) h1.textContent = meta.title;
    if (p) p.textContent = meta.sub;

    // Trigger loader masing-masing modul
    if (viewName === 'dashboard' && window.PDM_DASHBOARD) {
      PDM_DASHBOARD.loadDashboard();
    } else if (viewName === 'my-documents' && window.PDM_DOCUMENTS) {
      PDM_DOCUMENTS.openMyDocumentsView();
    } else if (viewName === 'search' && window.PDM_DOCUMENTS) {
      PDM_DOCUMENTS.openSearchView();
    } else if (viewName === 'archive' && window.PDM_DOCUMENTS) {
      PDM_DOCUMENTS.openArchiveView();
    } else if (viewName === 'upload' && window.PDM_UPLOAD) {
      PDM_UPLOAD.initUploadView();
    } else if (viewName === 'preview' && window.PDM_PREVIEW && params && params.documentId) {
      PDM_PREVIEW.loadDocumentPreview(params.documentId, params.returnView || 'my-documents');
    } else if (viewName === 'backup' && window.PDM_BACKUP) {
      PDM_BACKUP.loadBackupCenter();
    } else if (viewName === 'users' && window.PDM_USERS) {
      PDM_USERS.loadUsersManagement();
    } else if (viewName === 'settings' && window.PDM_SETTINGS) {
      PDM_SETTINGS.loadSettingsView();
    }
  }

  return {
    initTheme: initTheme,
    toggleTheme: toggleTheme,
    getCachedUser: getCachedUser,
    getToken: getToken,
    login: login,
    logout: logout,
    guardMainApp: guardMainApp,
    getBootstrapPromise: getBootstrapPromise,
    navigateTo: navigateTo
  };

})();
