/*
 * D'Tunes Unified Offline Capability Facade
 * Loaded before state.js, context-menu.js, player.js, search.js, and ai-hub.js.
 * Selects the storage adapter by runtime capability:
 *   - Electron Windows Desktop: window.electronAPI (with offlineStore fallback)
 *   - Browser (Desktop Web / Mobile Web): window.offlineStore (WebCrypto AES-GCM + IndexedDB)
 *   - Unsupported browser (no WebCrypto): gracefully hides download actions and shows notice
 * Also owns unified dtunesNetwork connectivity tracking and offline Home/Library orchestration.
 */
(function () {
  const offlineIds = new Set();
  const offlineMeta = new Map();
  const changeListeners = new Set();

  function getApi() {
    return typeof window !== 'undefined' ? window.electronAPI : null;
  }

  function getStore() {
    return typeof window !== 'undefined' && window.offlineStore ? window.offlineStore : null;
  }

  function isDesktopApp() {
    if (typeof window === 'undefined') return false;
    const api = getApi();
    return Boolean(
      (api && api.isDesktopApp) ||
      window.isDTunesDesktop ||
      (window.dtunesDesktop && window.dtunesDesktop.isDesktop) ||
      (window.process && window.process.type === 'renderer') ||
      (typeof window.isWindowsApp === 'function' && window.isWindowsApp())
    );
  }

  function hasElectronStorage() {
    const api = getApi();
    return Boolean(isDesktopApp() && api && (typeof api.downloadTrack === 'function' || typeof api.listOfflineTracks === 'function'));
  }

  function hasWebCryptoStorage() {
    const store = getStore();
    return Boolean(store && typeof store.supported === 'function' && store.supported());
  }

  function getStorageAdapter() {
    if (hasElectronStorage()) return 'electron';
    if (hasWebCryptoStorage()) return 'webcrypto';
    return 'unsupported';
  }

  function isSupported() {
    return getStorageAdapter() !== 'unsupported';
  }

  function getDeviceMode() {
    if (typeof deviceMode !== 'undefined' && deviceMode) return deviceMode;
    return typeof window !== 'undefined' ? window.deviceMode : null;
  }

  function isMobileClient() {
    if (typeof window === 'undefined') return false;
    const dm = getDeviceMode();
    if (dm && typeof dm.isMobileUI === 'function' && dm.isMobileUI()) {
      return true;
    }
    if (typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')) {
      return true;
    }
    if (typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth <= 768) {
      return true;
    }
    return false;
  }

  function getPlatformBadge() {
    if (isDesktopApp()) return 'Windows Desktop';
    if (isMobileClient()) return 'Mobile Web';
    return 'Desktop Web';
  }

  function formatBytes(value) {
    const store = getStore();
    if (store && typeof store.formatBytes === 'function') {
      return store.formatBytes(value);
    }
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let size = bytes / 1024;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit += 1;
    }
    return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
  }

  function trackIdOf(songOrId) {
    if (!songOrId) return '';
    if (typeof songOrId === 'string' || typeof songOrId === 'number') return String(songOrId);
    const raw = songOrId.saavn_id || songOrId.id || songOrId.songid || '';
    return raw ? String(raw) : '';
  }

  function offlineUrl(id) {
    return 'dtunes-media://track/' + encodeURIComponent(String(id));
  }

  function notifyChange() {
    const list = listSync();
    changeListeners.forEach((fn) => {
      try { fn(offlineManager); } catch (_) {}
    });
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('dtunes:offline-changed', { detail: { list, ids: new Set(offlineIds) } }));
    }
  }

  function toAppSong(song) {
    const id = trackIdOf(song);
    const store = getStore();
    const isElectronTrack = hasElectronStorage() && song && song._adapter === 'electron';
    let url = song.url || '';
    if (isElectronTrack) {
      url = offlineUrl(id);
    } else if (store && typeof store.getPlayUrlSync === 'function') {
      url = store.getPlayUrlSync(id) || url;
    }
    return {
      id,
      name: song.name || song.title || 'Unknown Track',
      title: song.name || song.title || 'Unknown Track',
      artist: song.artist || 'Unknown Artist',
      album: song.album || '',
      albumId: song.albumId ? String(song.albumId) : '',
      artistId: song.artistId ? String(song.artistId) : '',
      artistIds: Array.isArray(song.artistIds) ? song.artistIds.map(String).filter(Boolean) : (song.artistId ? [String(song.artistId)] : []),
      img: song.img || song.image || '',
      duration: Number(song.duration) || 0,
      size: Number(song.size) || 0,
      savedAt: song.savedAt || '',
      url,
      isOffline: true,
      _adapter: song._adapter || getStorageAdapter()
    };
  }

  // ----- Robust Multi-Angle Network Engine -----
  const dtunesNetwork = (function () {
    let _isOnline = (typeof navigator !== 'undefined') ? navigator.onLine !== false : true;
    let _checking = false;
    const _listeners = new Set();

    function setStatus(online) {
      const next = Boolean(online);
      const changed = _isOnline !== next;
      _isOnline = next;
      if (changed) {
        for (const fn of _listeners) {
          try { fn(next); } catch (_) {}
        }
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('dtunes:connectivity-changed', { detail: { online: next } }));
        }
      }
    }

    async function verifyRealInternet() {
      // 1. Fast local checks (OS and browser interface)
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return false;
      }
      const api = getApi();
      if (isDesktopApp() && api && typeof api.checkNetwork === 'function') {
        try {
          const sysOnline = await api.checkNetwork();
          if (!sysOnline) return false;
        } catch (_) {}
      }

      if (typeof fetch !== 'function') {
        return typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
      }

      // 2. Active lightweight probe to verify actual WAN data reachability
      try {
        let fetchSignal;
        let timer;
        if (typeof AbortController !== 'undefined') {
          const controller = new AbortController();
          timer = setTimeout(() => controller.abort(), 2000);
          fetchSignal = controller.signal;
        }
        const res = await fetch('https://tunes.d-verse.in/assets/favicon.png?_probe=' + Date.now(), {
          method: 'HEAD',
          cache: 'no-store',
          signal: fetchSignal
        });
        if (timer) clearTimeout(timer);
        return res.ok || res.type === 'opaque';
      } catch (err) {
        // Local dev server fallback (e.g. localhost / 127.0.0.1 in isolated environments)
        try {
          if (typeof location !== 'undefined' && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
            let localSignal;
            let localTimer;
            if (typeof AbortController !== 'undefined') {
              const localCtrl = new AbortController();
              localTimer = setTimeout(() => localCtrl.abort(), 1500);
              localSignal = localCtrl.signal;
            }
            const localRes = await fetch(location.origin + '/favicon.ico?_probe=' + Date.now(), {
              method: 'HEAD',
              cache: 'no-store',
              signal: localSignal
            });
            if (localTimer) clearTimeout(localTimer);
            if (localRes && (localRes.ok || localRes.status < 500)) return true;
          }
        } catch (_) {}

        // Fallback reachability check in case domain CDN is slow
        try {
          let fetchSignal2;
          let timer2;
          if (typeof AbortController !== 'undefined') {
            const controller2 = new AbortController();
            timer2 = setTimeout(() => controller2.abort(), 2000);
            fetchSignal2 = controller2.signal;
          }
          await fetch('https://www.cloudflare.com/cdn-cgi/trace', {
            method: 'GET',
            cache: 'no-store',
            mode: 'no-cors',
            signal: fetchSignal2
          });
          if (timer2) clearTimeout(timer2);
          return true;
        } catch (_) {
          return false;
        }
      }
    }

    async function checkNow() {
      if (_checking) return _isOnline;
      _checking = true;
      try {
        const actuallyOnline = await verifyRealInternet();
        setStatus(actuallyOnline);
        return actuallyOnline;
      } finally {
        _checking = false;
      }
    }

    return {
      isOnline: () => _isOnline,
      isOffline: () => !_isOnline,
      checkNow,
      onChange: (fn) => {
        if (typeof fn !== 'function') return () => {};
        _listeners.add(fn);
        return () => _listeners.delete(fn);
      },
      setStatus
    };
  })();

  // ----- Offline Library Management -----
  async function refreshOfflineList() {
    const nextIds = new Set();
    const nextMeta = new Map();

    const api = getApi();
    if (isDesktopApp() && api && typeof api.listOfflineTracks === 'function') {
      try {
        const list = (await api.listOfflineTracks()) || [];
        list.forEach((entry) => {
          if (!entry || !entry.id) return;
          const id = String(entry.id);
          nextIds.add(id);
          nextMeta.set(id, Object.assign({}, entry, { id, _adapter: 'electron' }));
        });
      } catch (_) {}
    }

    const store = getStore();
    if (store && typeof store.list === 'function') {
      try {
        const webList = (await store.list()) || [];
        webList.forEach((entry) => {
          const id = trackIdOf(entry);
          if (!id || nextMeta.has(id)) return;
          nextIds.add(id);
          nextMeta.set(id, Object.assign({}, entry, { id, _adapter: 'webcrypto' }));
        });
      } catch (_) {}
    }

    offlineIds.clear();
    offlineMeta.clear();
    nextIds.forEach((id) => offlineIds.add(id));
    nextMeta.forEach((val, key) => offlineMeta.set(key, val));

    notifyChange();
    return listSync();
  }

  function listSync() {
    return Array.from(offlineMeta.values()).map(toAppSong);
  }

  async function list() {
    await refreshOfflineList();
    return listSync();
  }

  function isDownloaded(songOrId) {
    const id = trackIdOf(songOrId);
    if (!id) return false;
    if (offlineIds.has(id)) return true;
    const store = getStore();
    return Boolean(store && typeof store.isDownloaded === 'function' && store.isDownloaded(id));
  }

  function usage() {
    const store = getStore();
    if (hasElectronStorage() && offlineMeta.size > 0) {
      let bytes = 0;
      offlineMeta.forEach((entry) => {
        bytes += Number(entry && entry.size) || 0;
      });
      if (bytes === 0 && store && typeof store.usage === 'function') {
        bytes = store.usage().bytes || 0;
      }
      return { count: offlineMeta.size, bytes };
    }
    if (store && typeof store.usage === 'function') {
      const u = store.usage();
      return { count: u.count || offlineMeta.size || 0, bytes: u.bytes || 0 };
    }
    return { count: offlineMeta.size, bytes: 0 };
  }

  function getProgress(songOrId) {
    const id = trackIdOf(songOrId);
    if (!id) return null;
    const store = getStore();
    return store && typeof store.getProgress === 'function' ? store.getProgress(id) : null;
  }

  function formatProgress(progressState) {
    const store = getStore();
    if (store && typeof store.formatProgress === 'function') {
      return store.formatProgress(progressState);
    }
    return '';
  }

  async function resolveStreamUrl(song) {
    if (!song) return null;
    if (typeof song.url === 'string' && /^https?:/.test(song.url)) return song.url;
    if (typeof song.streamUrl === 'string' && /^https?:/.test(song.streamUrl)) return song.streamUrl;
    if (Array.isArray(song.downloadUrl) && song.downloadUrl.length) {
      const last = song.downloadUrl[song.downloadUrl.length - 1];
      const candidate = (last && (last.url || last.link)) || last;
      if (typeof candidate === 'string' && /^https?:/.test(candidate)) return candidate;
    }
    if (song.download_url) {
      try {
        const parsed = typeof song.download_url === 'string' ? JSON.parse(song.download_url) : song.download_url;
        if (Array.isArray(parsed) && parsed.length) {
          const candidate = parsed[parsed.length - 1]?.url || parsed[parsed.length - 1]?.link;
          if (candidate) return candidate;
        }
      } catch (_) {}
    }
    if (typeof window !== 'undefined' && window.jiosaavnAPI && typeof window.jiosaavnAPI.getSong === 'function') {
      try {
        const id = trackIdOf(song);
        if (id) {
          const fresh = await window.jiosaavnAPI.getSong(id);
          if (fresh && fresh.url) return fresh.url;
        }
      } catch (_) {}
    }
    return null;
  }

  function resolveArtUrl(song) {
    if (!song) return '';
    if (typeof song.img === 'string' && /^https?:\/\//i.test(song.img)) return song.img;
    if (typeof song.image === 'string' && /^https?:\/\//i.test(song.image)) return song.image;
    if (Array.isArray(song.image) && song.image.length > 0) {
      const last = song.image[song.image.length - 1];
      const u = (last && (last.url || last.link)) || (typeof last === 'string' ? last : '');
      if (typeof u === 'string' && /^https?:\/\//i.test(u)) return u;
    }
    if (Array.isArray(song.img) && song.img.length > 0) {
      const last = song.img[song.img.length - 1];
      const u = (last && (last.url || last.link)) || (typeof last === 'string' ? last : '');
      if (typeof u === 'string' && /^https?:\/\//i.test(u)) return u;
    }
    return (typeof song.img === 'string' ? song.img : '') || (typeof song.image === 'string' ? song.image : '');
  }

  async function downloadTrack(song) {
    if (!isSupported()) {
      if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
        window.ui.showToast('Offline downloads are not supported in this browser.', 'error');
      }
      return null;
    }
    const id = trackIdOf(song);
    if (!song || !id) return null;

    if (isDownloaded(id)) {
      if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
        window.ui.showToast('Already available offline');
      }
      return offlineMeta.get(id) || null;
    }

    const streamUrl = await resolveStreamUrl(song);
    if (!streamUrl) {
      if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
        window.ui.showToast('Could not resolve audio for download', 'error');
      }
      return null;
    }

    const trackName = song.name || song.title || 'track';
    if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
      window.ui.showToast(`Downloading "${trackName}"...`);
    }

    const api = getApi();
    const store = getStore();
    try {
      if (hasElectronStorage() && api && typeof api.downloadTrack === 'function') {
        const rawAlbum = (song.album && typeof song.album === 'object')
          ? (song.album.name || song.album.title || '')
          : (song.album || song.albumName || '');
        const rawAlbumId = (song.album && typeof song.album === 'object' ? song.album.id : null)
          || song.albumId || song.album_id || '';
        const artistIds = Array.isArray(song.artistIds)
          ? song.artistIds.map(String).filter(Boolean)
          : (Array.isArray(song.artists?.primary)
            ? song.artists.primary.map(a => a && a.id ? String(a.id) : '').filter(Boolean)
            : (song.artistId ? [String(song.artistId)] : []));
        const artistId = String(song.artistId || artistIds[0] || '');
        const res = await api.downloadTrack({
          id,
          name: song.name || song.title,
          artist: song.artist || song.primary_artists || '',
          album: rawAlbum,
          albumId: rawAlbumId ? String(rawAlbumId) : '',
          artistId,
          artistIds,
          img: resolveArtUrl(song),
          duration: song.duration,
          url: streamUrl
        });
        if (res && res.success) {
          await refreshOfflineList();
          if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
            window.ui.showToast(`Saved "${res.name || trackName}" for offline`, 'success');
          }
          return res;
        }
      }

      if (store && typeof store.download === 'function') {
        const meta = await store.download(Object.assign({}, song, {
          id,
          name: song.name || song.title || 'Unknown',
          artist: song.artist || song.primary_artists || 'Unknown Artist',
          img: resolveArtUrl(song) || song.img || '',
          url: streamUrl
        }));
        await refreshOfflineList();
        if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
          window.ui.showToast(`Saved "${trackName}" for offline`, 'success');
        }
        return meta;
      }
    } catch (err) {
      const msg = err && err.message ? err.message : 'Download failed';
      if (typeof window !== 'undefined' && window.ui && window.ui.showToast && !/cancel|abort/i.test(msg)) {
        window.ui.showToast(msg, 'error');
      }
    }
    return null;
  }

  async function deleteTrack(songOrId) {
    const id = trackIdOf(songOrId);
    if (!id) return false;
    let removed = false;

    const api = getApi();
    if (hasElectronStorage() && api && typeof api.deleteOfflineTrack === 'function') {
      try {
        const res = await api.deleteOfflineTrack(id);
        if (res && res.success) removed = true;
      } catch (_) {}
    }

    const store = getStore();
    if (store && typeof store.remove === 'function') {
      try {
        if (store.isDownloaded && store.isDownloaded(id)) {
          await store.remove(id);
          removed = true;
        } else if (!hasElectronStorage()) {
          await store.remove(id);
          removed = true;
        }
      } catch (_) {}
    }

    if (removed) {
      await refreshOfflineList();
      if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
        window.ui.showToast('Removed offline download');
      }
    }
    return removed;
  }

  // ----- Offline Home Shelf & Mode State -----
  function renderDownloadedSongsSection() {
    if (typeof document === 'undefined') return;
    const section = document.getElementById('section-downloaded-songs');
    const grid = document.getElementById('downloaded-songs-grid');
    const countEl = document.getElementById('downloaded-songs-count');
    const storageEl = document.getElementById('downloaded-songs-storage');
    const actions = document.getElementById('downloaded-songs-actions');
    if (!section || !grid) return;

    const list = listSync();

    // Register all downloaded songs into songStore so cards and queue can resolve them
    list.forEach((appSong) => {
      if (typeof window !== 'undefined' && window.songStore && typeof window.songStore.set === 'function') {
        window.songStore.set(String(appSong.id), appSong);
      }
    });

    const isOffline = dtunesNetwork.isOffline() || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (!isOffline) {
      // Home page downloaded songs shelf MUST ONLY show when offline
      section.classList.add('hidden');
      return;
    }

    if (countEl) {
      countEl.textContent = `${list.length} song${list.length === 1 ? '' : 's'}`;
    }

    if (storageEl) {
      const stats = usage();
      if (list.length > 0 && stats.bytes > 0) {
        storageEl.textContent = `${formatBytes(stats.bytes)} saved`;
      } else if (list.length > 0) {
        storageEl.textContent = 'Available for offline playback anytime without an internet connection.';
      } else {
        storageEl.textContent = isSupported()
          ? 'Save songs while online to listen anytime without a connection.'
          : 'Offline downloads are not supported in this browser.';
      }
    }

    if (!isSupported()) {
      section.classList.remove('hidden');
      if (actions) actions.classList.add('hidden');
      grid.innerHTML = `
        <div class="w-full px-6 py-8 rounded-2xl glass-panel border border-white/10 bg-white/[0.03] text-center my-2">
          <p class="text-sm font-semibold text-white">Offline Downloads Unavailable</p>
          <p class="text-xs text-neutral-400 mt-1 max-w-md mx-auto">This browser does not support WebCrypto encryption required for offline downloads.</p>
        </div>
      `;
      return;
    }

    if (list.length === 0) {
      section.classList.remove('hidden');
      if (actions) actions.classList.add('hidden');
      grid.innerHTML = `
        <div class="w-full px-6 py-8 rounded-2xl glass-panel border border-white/10 bg-white/[0.03] text-center my-2">
          <div class="w-12 h-12 rounded-full bg-white/5 flex items-center justify-center text-gray-400 mx-auto mb-3">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10"/></svg>
          </div>
          <p class="text-sm font-semibold text-white">No Downloaded Songs Yet</p>
          <p class="text-xs text-neutral-400 mt-1 max-w-md mx-auto">When connected, right-click any track or open song options and choose <span class="text-cyan-300 font-semibold">Download for offline</span> to store music on this device.</p>
        </div>
      `;
      return;
    }

    section.classList.remove('hidden');
    if (actions) actions.classList.remove('hidden');

    grid.innerHTML = list.map((appSong) => (
      typeof window !== 'undefined' && window.ui && typeof window.ui.createCard === 'function'
        ? window.ui.createCard(appSong)
        : ''
    )).join('');

    if (typeof window !== 'undefined' && window.updateMarquees) window.updateMarquees();
    if (typeof window !== 'undefined' && window.setupShelfNavButtons) window.setupShelfNavButtons();
  }

  async function playAllDownloaded(shuffle = false) {
    let appSongs = listSync();
    if (appSongs.length === 0) {
      appSongs = await list();
    }
    if (!appSongs || appSongs.length === 0) {
      if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
        window.ui.showToast('No downloaded tracks found', 'warning');
      }
      return;
    }

    appSongs.forEach((s) => {
      if (typeof window !== 'undefined' && window.songStore && typeof window.songStore.set === 'function') {
        window.songStore.set(s.id, s);
      }
    });

    if (typeof state !== 'undefined' && state) {
      state.queue = [...appSongs];
      state.userQueue = [];
      state.idx = 0;

      if (shuffle) {
        state.shuffle = true;
        try { localStorage.setItem('playShuffle', 'true'); } catch (_) {}
        if (typeof window !== 'undefined' && window.ui && window.ui.updateShuffleBtn) window.ui.updateShuffleBtn();
        if (typeof window !== 'undefined' && window.player && window.player.generateShuffledQueue) window.player.generateShuffledQueue();
      }
    }

    if (typeof window !== 'undefined' && window.ui && window.ui.renderQueue) window.ui.renderQueue();
    if (typeof window !== 'undefined' && window.player && window.player.playDirect) {
      await window.player.playDirect(appSongs[0]);
    }
    if (typeof window !== 'undefined' && window.deviceMode && window.deviceMode.isMobileUI && window.deviceMode.isMobileUI() && window.ui && window.ui.toggleMobilePlayer) {
      window.ui.toggleMobilePlayer(true);
    }
  }

  function applyOfflineModeState(isOffline) {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('offline-mode-banner');
    const badge = document.getElementById('offline-mode-platform-badge');
    const trending = document.getElementById('section-trending');
    const downloadedSection = document.getElementById('section-downloaded-songs');
    const aiHubSection = document.getElementById('section-ai-hub');
    const homeView = document.getElementById('view-home');

    if (badge) {
      badge.textContent = getPlatformBadge();
    }

    if (isOffline) {
      if (banner) banner.classList.remove('hidden');
      if (trending) trending.classList.add('hidden');

      // Place downloaded songs prominently at the top of home view
      if (downloadedSection && homeView && aiHubSection) {
        if (downloadedSection.nextElementSibling !== aiHubSection) {
          homeView.insertBefore(downloadedSection, aiHubSection);
        }
      }
    } else {
      if (banner) banner.classList.add('hidden');
      if (trending) trending.classList.remove('hidden');

      // Return downloaded songs below recent/trending
      if (downloadedSection && homeView) {
        homeView.appendChild(downloadedSection);
      }
    }

    renderDownloadedSongsSection();
  }

  // ----- Offline-first playback routing -----
  function patchPlayback() {
    if (typeof window === 'undefined') return;
    if (window.player && !window.player.__dtunesOfflinePatched) {
      window.player.__dtunesOfflinePatched = true;

      const originalPlayDirect = window.player.playDirect;
      window.player.playDirect = function (track) {
        const id = trackIdOf(track);
        const meta = id ? offlineMeta.get(id) : null;
        if (track && id && meta && meta._adapter === 'electron' && hasElectronStorage()) {
          const art = (meta && meta.img) || track.img || 'DTunes.svg';
          const trackUrl = offlineUrl(id);
          return originalPlayDirect.call(window.player, Object.assign({}, track, {
            url: trackUrl,
            img: art,
            isOffline: true
          }));
        }
        const store = getStore();
        if (track && id && store && typeof store.isDownloaded === 'function' && store.isDownloaded(id)) {
          return originalPlayDirect.call(window.player, Object.assign({}, track, {
            isOffline: true
          }));
        }
        return originalPlayDirect.call(window.player, track);
      };
    }

    const japi = window.jiosaavnAPI;
    if (japi && typeof japi.isStreamingUrl === 'function' && !japi.__dtunesOfflinePatched) {
      japi.__dtunesOfflinePatched = true;
      const originalIsStreaming = japi.isStreamingUrl.bind(japi);
      japi.isStreamingUrl = function (candidate) {
        if (typeof candidate === 'string' && (candidate.startsWith('dtunes-media://') || candidate.startsWith('blob:'))) {
          return true;
        }
        return originalIsStreaming(candidate);
      };
    }
  }

  async function checkConnection() {
    if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
      window.ui.showToast('Checking connection...');
    }
    const online = await dtunesNetwork.checkNow();
    if (online) {
      if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
        window.ui.showToast('Connected! Online mode active.', 'success');
      }
      applyOfflineModeState(false);
      if (typeof window !== 'undefined' && window.homeView && window.homeView.init) {
        window.homeView.init();
      }
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('dtunes:network-restored'));
      }
      return true;
    } else {
      if (typeof window !== 'undefined' && window.ui && window.ui.showToast) {
        window.ui.showToast('Still offline. Please check your internet connection.', 'warning');
      }
      applyOfflineModeState(true);
      return false;
    }
  }

  let _lastStoreCount = -1;
  let _lastStoreBytes = -1;
  function handleStoreChange() {
    // Notify listeners synchronously so open context menu progress updates live
    changeListeners.forEach((fn) => {
      try { fn(offlineManager); } catch (_) {}
    });

    const store = getStore();
    if (store && typeof store.list === 'function') {
      const u = typeof store.usage === 'function' ? store.usage() : { count: 0, bytes: 0 };
      if (u.count === _lastStoreCount && u.bytes === _lastStoreBytes) return;
      _lastStoreCount = u.count;
      _lastStoreBytes = u.bytes;

      store.list().then((webList) => {
        // Keep Electron entries, update WebCrypto entries
        Array.from(offlineMeta.entries()).forEach(([key, val]) => {
          if (val && val._adapter === 'webcrypto') {
            offlineMeta.delete(key);
            offlineIds.delete(key);
          }
        });
        (webList || []).forEach((entry) => {
          const id = trackIdOf(entry);
          if (!id || offlineMeta.has(id)) return;
          offlineIds.add(id);
          offlineMeta.set(id, Object.assign({}, entry, { id, _adapter: 'webcrypto' }));
        });
        notifyChange();
        renderDownloadedSongsSection();
        if (typeof window !== 'undefined' && window.ui) {
          if (typeof window.ui.renderDownloads === 'function') window.ui.renderDownloads();
          if (typeof window.ui.updateLibraryStats === 'function') window.ui.updateLibraryStats();
        }
      }).catch(() => {});
    }
  }

  function initConnectivityListeners() {
    if (typeof window === 'undefined' || window.__dtunesOfflineListenersBound) return;
    window.__dtunesOfflineListenersBound = true;

    window.addEventListener('online', async () => {
      const ok = await dtunesNetwork.checkNow();
      if (ok) {
        applyOfflineModeState(false);
        if (window.homeView && window.homeView.init) {
          window.homeView.init();
        }
        if (window.ui && window.ui.showToast) {
          window.ui.showToast('Back online! Syncing music...', 'success');
        }
        if (typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('dtunes:network-restored'));
        }
      }
    });

    window.addEventListener('offline', () => {
      dtunesNetwork.setStatus(false);
      applyOfflineModeState(true);
      if (window.ui && window.ui.showToast) {
        window.ui.showToast('Offline — downloaded songs & cached music ready', 'warning');
      }
      if (typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('dtunes:network-lost'));
      }
    });

    window.addEventListener('dtunes:offline-changed', () => {
      patchPlayback();
      renderDownloadedSongsSection();
    });
  }

  function boot() {
    patchPlayback();
    initConnectivityListeners();

    const store = getStore();
    if (store && typeof store.onChange === 'function' && !store.__dtunesManagerSubscribed) {
      store.__dtunesManagerSubscribed = true;
      store.onChange(handleStoreChange);
    }

    const initialOffline = (typeof navigator !== 'undefined' && navigator.onLine === false);
    dtunesNetwork.setStatus(!initialOffline);

    if (initialOffline) {
      applyOfflineModeState(true);
    } else {
      dtunesNetwork.checkNow().then((isReallyOnline) => {
        if (!isReallyOnline) applyOfflineModeState(true);
      }).catch(() => {});
    }

    refreshOfflineList().then(() => {
      renderDownloadedSongsSection();
      if (typeof window !== 'undefined' && window.ui && typeof window.ui.updateLibraryStats === 'function') {
        window.ui.updateLibraryStats();
      }
    }).catch(() => {});
  }

  const offlineManager = {
    isDesktopApp,
    getStorageAdapter,
    isSupported,
    getPlatformBadge,
    isOffline: () => dtunesNetwork.isOffline(),
    isOnline: () => dtunesNetwork.isOnline(),
    network: dtunesNetwork,
    isDownloaded,
    downloadTrack,
    deleteTrack,
    list,
    listSync,
    usage,
    getProgress,
    formatProgress,
    formatBytes,
    offlineUrl,
    resolveStreamUrl,
    resolveArtUrl,
    refreshOfflineList,
    renderDownloadedSongsSection,
    playAllDownloaded,
    applyOfflineModeState,
    checkConnection,
    patchPlayback,
    onChange: (fn) => {
      if (typeof fn !== 'function') return () => {};
      changeListeners.add(fn);
      return () => changeListeners.delete(fn);
    },
    boot
  };

  if (typeof window !== 'undefined') {
    window.offlineManager = offlineManager;
    window.dtunesNetwork = dtunesNetwork;
    window.__dtunesIsOffline = () => dtunesNetwork.isOffline();
    window.isDTunesOfflineMode = () => dtunesNetwork.isOffline();
    window.dtunesDownloadTrack = downloadTrack;
    window.dtunesDeleteOffline = deleteTrack;
    window.dtunesIsOfflineTrack = isDownloaded;
    window.dtunesOfflineUrl = offlineUrl;
    window.dtunesRefreshOfflineList = refreshOfflineList;
    window.dtunesOfflineList = listSync;
    window.dtunesRenderDownloadedSongs = renderDownloadedSongsSection;
    window.dtunesPlayAllDownloaded = playAllDownloaded;
    window.dtunesApplyOfflineModeState = applyOfflineModeState;
    window.dtunesCheckConnection = checkConnection;
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
  }
})();
