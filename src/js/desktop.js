/*
 * D'Tunes desktop integration (Windows).
 * Loaded as a classic script after main.js so window.player / state / ui exist.
 * Handles: offline (encrypted) downloads, offline
 * playback routing, taskbar media state, and system-level volume sync.
 */
(function () {
  const api = window.electronAPI;
  const isDesktop = Boolean(
    (typeof window.__dtunesIsWindowsWrapper === 'function' && window.__dtunesIsWindowsWrapper()) ||
    (api && api.isDesktopApp && (!api.platform || api.platform === 'windows' || api.platform === 'win32')) ||
    window.isDTunesDesktop ||
    window.dtunesDesktop?.isDesktop
  );
  const isIOS = Boolean(
    (typeof window.__dtunesIsIOS === 'function' && window.__dtunesIsIOS()) ||
    (typeof navigator !== 'undefined' && (
      (/iPad|iPhone|iPod/i.test(navigator.userAgent || '') && !window.MSStream) ||
      (navigator.platform === 'MacIntel' && (Number(navigator.maxTouchPoints) || 0) > 1)
    ))
  );
  const isOfflineSupported = isDesktop || isIOS;
  if (isDesktop && typeof window !== "undefined") {
    window.isDTunesDesktop = true;
    window.dtunesDesktop = { isDesktop: true };
    window.isWindowsApp = () => true;
  }

  const offlineIds = new Set();
  const offlineMeta = new Map();
  let systemVolumeEnabled = false;

  function audioEl() { return document.getElementById('audio-el'); }

  // ----- Offline library -----
  function offlineUrl(id) {
    return 'dtunes-media://track/' + encodeURIComponent(String(id));
  }

  async function refreshOfflineList() {
    if (!isOfflineSupported) return;
    try {
      const merged = new Map();
      offlineIds.clear();
      offlineMeta.clear();
      if (isDesktop && api && api.listOfflineTracks) {
        const nativeList = (await api.listOfflineTracks()) || [];
        nativeList.forEach((entry) => {
          if (!entry || !entry.id) return;
          const id = String(entry.id);
          offlineIds.add(id);
          offlineMeta.set(id, entry);
          merged.set(id, entry);
        });
      }
      if (window.offlineStore && typeof window.offlineStore.list === 'function') {
        const webList = (await window.offlineStore.list().catch(() => [])) || [];
        webList.forEach((entry) => {
          if (!entry || !entry.id) return;
          const id = String(entry.id);
          if (!merged.has(id)) {
            merged.set(id, entry);
          }
        });
      }
      const list = Array.from(merged.values());
      window.dispatchEvent(new CustomEvent('dtunes:offline-changed', { detail: { list, ids: new Set(merged.keys()) } }));
    } catch (err) {
      /* ignore */
    }
  }

  async function resolveStreamUrl(song) {
    if (!song) return null;
    if (typeof song.url === 'string' && /^https?:/.test(song.url)) return song.url;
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
      } catch (err) { /* ignore */ }
    }
    if (window.jiosaavnAPI && window.jiosaavnAPI.getSong) {
      try {
        const fresh = await window.jiosaavnAPI.getSong(String(song.id));
        if (fresh && fresh.url) return fresh.url;
      } catch (err) { /* ignore */ }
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

  window.dtunesDownloadTrack = async function (song) {
    if (!isOfflineSupported) return;
    if (!song) return;
    const id = String(song.saavn_id || song.id || '');
    if (!id) return;
    if (offlineIds.has(id) || (window.offlineStore && offlineStore.isDownloaded(id))) {
      if (window.ui && ui.showToast) ui.showToast("Already available offline");
      return;
    }
    const streamUrl = await resolveStreamUrl(song);
    if (!streamUrl) {
      if (window.ui && ui.showToast) ui.showToast("Could not resolve audio for download", "error");
      return;
    }
    if (window.ui && ui.showToast) ui.showToast(`Downloading "${song.name || song.title || "track"}"...`);
    try {
      if (isDesktop && api && api.downloadTrack) {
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
          artist: song.artist || song.primary_artists || "",
          album: rawAlbum,
          albumId: rawAlbumId ? String(rawAlbumId) : "",
          artistId,
          artistIds,
          img: resolveArtUrl(song),
          duration: song.duration,
          url: streamUrl
        });
        if (res && res.success) {
          await refreshOfflineList();
          if (window.ui && ui.showToast) ui.showToast(`Saved "${res.name || song.name || "track"}" for offline`, "success");
          return;
        }
      }
      if (window.offlineStore && offlineStore.supported && offlineStore.supported()) {
        await offlineStore.download({ ...song, id, img: resolveArtUrl(song) || song.img, url: streamUrl });
        await refreshOfflineList();
        if (window.ui && ui.showToast) ui.showToast(`Saved "${song.name || song.title || "track"}" for offline`, "success");
        return;
      }
      if (window.ui && ui.showToast) ui.showToast("Offline downloads are not supported on this device", "error");
    } catch (err) {
      const msg = err && err.message ? err.message : "Download failed";
      if (!/cancel|abort/i.test(msg) && window.ui && ui.showToast) {
        ui.showToast(msg, "error");
      }
    }
  };

  window.dtunesDeleteOffline = async function (id) {
    if (!isOfflineSupported || !id) return;
    const key = String(id);
    let removed = false;
    if (isDesktop && api && api.deleteOfflineTrack && offlineIds.has(key)) {
      try {
        const res = await api.deleteOfflineTrack(key);
        if (res && res.success) removed = true;
      } catch (_) {}
    }
    if (window.offlineStore && typeof window.offlineStore.remove === 'function' && window.offlineStore.isDownloaded && window.offlineStore.isDownloaded(key)) {
      try {
        await window.offlineStore.remove(key);
        removed = true;
      } catch (_) {}
    }
    if (removed) {
      await refreshOfflineList();
      if (window.ui && ui.showToast) ui.showToast('Removed offline download');
    }
  };

  window.isWindowsApp = () => isDesktop;
  window.dtunesIsNativeOfflineTrack = (id) => Boolean(id) && offlineIds.has(String(id));
  window.dtunesIsOfflineTrack = (id) => {
    if (!id) return false;
    const key = String(id);
    if (offlineIds.has(key)) return true;
    if (window.offlineStore && typeof window.offlineStore.isDownloaded === 'function') {
      return window.offlineStore.isDownloaded(key);
    }
    return false;
  };
  window.dtunesOfflineUrl = offlineUrl;
  window.dtunesRefreshOfflineList = refreshOfflineList;
  window.dtunesOfflineList = () => Array.from(offlineMeta.values());

  async function getAllOfflineEntries() {
    const merged = new Map();
    Array.from(offlineMeta.values()).forEach((song) => {
      if (!song || !song.id) return;
      merged.set(String(song.id), {
        id: String(song.id),
        name: song.name || 'Unknown Track',
        title: song.name || 'Unknown Track',
        artist: song.artist || 'Unknown Artist',
        album: song.album || '',
        albumId: song.albumId ? String(song.albumId) : '',
        artistId: song.artistId ? String(song.artistId) : '',
        artistIds: Array.isArray(song.artistIds) ? song.artistIds.map(String).filter(Boolean) : (song.artistId ? [String(song.artistId)] : []),
        img: song.img || '',
        duration: song.duration || 0,
        size: Number(song.size) || 0,
        url: offlineUrl(song.id),
        isOffline: true,
        _nativeOffline: true
      });
    });
    if (window.offlineStore && typeof window.offlineStore.list === 'function') {
      try {
        const webList = await window.offlineStore.list();
        (webList || []).forEach((song) => {
          if (!song || !song.id) return;
          const key = String(song.id);
          if (!merged.has(key)) {
            merged.set(key, {
              id: key,
              name: song.name || song.title || 'Unknown Track',
              title: song.name || song.title || 'Unknown Track',
              artist: song.artist || 'Unknown Artist',
              album: song.album || '',
              albumId: song.albumId ? String(song.albumId) : '',
              artistId: song.artistId ? String(song.artistId) : '',
              artistIds: Array.isArray(song.artistIds) ? song.artistIds.map(String).filter(Boolean) : (song.artistId ? [String(song.artistId)] : []),
              img: song.img || '',
              duration: song.duration || 0,
              size: Number(song.size) || 0,
              url: song.url || '',
              isOffline: true
            });
          }
        });
      } catch (_) {}
    }
    return Array.from(merged.values());
  }

  // ----- Downloaded Songs Shelf (Windows Desktop + iOS) -----
  async function renderDownloadedSongsSection() {
    const section = document.getElementById('section-downloaded-songs');
    if (!isOfflineSupported) {
      if (section) section.classList.add('hidden');
      return;
    }
    const grid = document.getElementById('downloaded-songs-grid');
    const countEl = document.getElementById('downloaded-songs-count');
    const actions = document.getElementById('downloaded-songs-actions');
    if (!section || !grid) return;

    const list = await getAllOfflineEntries();

    // Register all downloaded songs into songStore so cards and queue can resolve them
    list.forEach(appSong => {
      if (window.songStore && songStore.set) {
        songStore.set(String(appSong.id), appSong);
      }
    });

    const isOffline = (window.dtunesNetwork && window.dtunesNetwork.isOffline()) || (typeof navigator !== 'undefined' && !navigator.onLine);
    if (!isOffline) {
      // Home page downloaded songs shelf MUST ONLY show when offline
      section.classList.add('hidden');
      return;
    }

    if (countEl) {
      countEl.textContent = `${list.length} song${list.length === 1 ? '' : 's'}`;
    }

    if (list.length === 0) {
      section.classList.remove('hidden');
      if (actions) actions.classList.add('hidden');
      const deviceNoun = isIOS ? 'this device' : 'this PC';
      grid.innerHTML = `
        <div class="w-full px-6 py-8 rounded-2xl glass-panel border border-white/10 bg-white/[0.03] text-center my-2">
          <div class="w-12 h-12 rounded-full bg-white/5 flex items-center justify-center text-gray-400 mx-auto mb-3">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M9 19l3 3m0 0l3-3m-3 3V10"/></svg>
          </div>
          <p class="text-sm font-semibold text-white">No Downloaded Songs Yet</p>
          <p class="text-xs text-neutral-400 mt-1 max-w-md mx-auto">When connected, open song options and choose <span class="text-cyan-300 font-semibold">Download for offline</span> to store music on ${deviceNoun}.</p>
        </div>
      `;
      return;
    }

    section.classList.remove('hidden');
    if (actions) actions.classList.remove('hidden');

    grid.innerHTML = list.map(appSong => (window.ui ? ui.createCard(appSong) : '')).join('');

    if (window.updateMarquees) updateMarquees();
    if (window.setupShelfNavButtons) setupShelfNavButtons();
  }

  window.dtunesRenderDownloadedSongs = renderDownloadedSongsSection;

  window.dtunesPlayAllDownloaded = async function (shuffle = false) {
    if (!isOfflineSupported) return;
    const appSongs = await getAllOfflineEntries();
    if (!appSongs || appSongs.length === 0) {
      if (window.ui && ui.showToast) ui.showToast('No downloaded tracks found', 'warning');
      return;
    }

    appSongs.forEach(s => {
      if (window.songStore && songStore.set) songStore.set(s.id, s);
    });

    state.queue = [...appSongs];
    state.userQueue = [];
    state.idx = 0;

    if (shuffle) {
      state.shuffle = true;
      localStorage.setItem('playShuffle', 'true');
      if (window.ui && ui.updateShuffleBtn) ui.updateShuffleBtn();
      if (window.player && player.generateShuffledQueue) player.generateShuffledQueue();
    }

    if (window.ui && ui.renderQueue) ui.renderQueue();
    if (window.player && player.playDirect) player.playDirect(appSongs[0]);
    if (window.deviceMode && deviceMode.isMobileUI && deviceMode.isMobileUI() && window.ui) {
      ui.toggleMobilePlayer(true);
    }
  };

  function applyOfflineModeState(isOffline) {
    const banner = document.getElementById('offline-mode-banner');
    const downloadedSection = document.getElementById('section-downloaded-songs');
    if (!isOfflineSupported) {
      if (banner) banner.classList.add('hidden');
      if (downloadedSection) downloadedSection.classList.add('hidden');
      return;
    }
    const trending = document.getElementById('section-trending');
    const aiHubSection = document.getElementById('section-ai-hub');
    const homeView = document.getElementById('view-home');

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

  window.dtunesApplyOfflineModeState = applyOfflineModeState;

    // ----- Robust Multi-Angle Network Engine -----
  const dtunesNetwork = (function () {
    let _isOnline = (typeof navigator !== 'undefined') ? navigator.onLine : true;
    let _checking = false;
    const _listeners = new Set();

    function setStatus(online) {
      const changed = _isOnline !== online;
      _isOnline = online;
      if (changed) {
        for (const fn of _listeners) {
          try { fn(online); } catch (_) {}
        }
        window.dispatchEvent(new CustomEvent('dtunes:connectivity-changed', { detail: { online } }));
      }
    }

    async function verifyRealInternet() {
      // 1. Fast local checks (OS and browser interface)
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return false;
      }
      if (isDesktop && api && api.checkNetwork) {
        try {
          const sysOnline = await api.checkNetwork();
          if (!sysOnline) return false;
        } catch (_) {}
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

    async function checkNow(quiet = false) {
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
        _listeners.add(fn);
        return () => _listeners.delete(fn);
      },
      setStatus
    };
  })();

  window.dtunesNetwork = dtunesNetwork;
  window.__dtunesIsOffline = () => dtunesNetwork.isOffline();

  window.dtunesCheckConnection = async function () {
    if (window.ui && ui.showToast) ui.showToast('Checking connection...');
    const online = await dtunesNetwork.checkNow();
    if (online) {
      if (window.ui && ui.showToast) ui.showToast('Connected! Online mode active.', 'success');
      applyOfflineModeState(false);
      if (window.homeView && homeView.init) homeView.init();
      window.dispatchEvent(new CustomEvent('dtunes:network-restored'));
      return true;
    } else {
      if (window.ui && ui.showToast) ui.showToast('Still offline. Please check your internet connection.', 'warning');
      applyOfflineModeState(true);
      return false;
    }
  };

  // ----- Offline-first playback routing -----
  function patchPlayback() {
    if (!window.player || window.player.__dtunesOfflinePatched) return;
    window.player.__dtunesOfflinePatched = true;

    const originalPlayDirect = window.player.playDirect;
    window.player.playDirect = function (track) {
      if (track && track.id && offlineIds.has(String(track.id))) {
        const meta = offlineMeta.get(String(track.id));
        const art = (meta && meta.img) || track.img || "DTunes.svg";
        const trackUrl = offlineUrl(track.id);
        return originalPlayDirect.call(window.player, Object.assign({}, track, {
          url: trackUrl,
          img: art,
          isOffline: true
        }));
      }
      if (track && track.id && window.offlineStore && offlineStore.isDownloaded(track.id)) {
        return originalPlayDirect.call(window.player, Object.assign({}, track, {
          isOffline: true
        }));
      }
      return originalPlayDirect.call(window.player, track);
    };

    const japi = window.jiosaavnAPI;
    if (japi && typeof japi.isStreamingUrl === 'function' && !japi.__dtunesOfflinePatched) {
      japi.__dtunesOfflinePatched = true;
      const originalIsStreaming = japi.isStreamingUrl.bind(japi);
      japi.isStreamingUrl = function (candidate) {
        if (typeof candidate === 'string' && candidate.startsWith('dtunes-media://')) return true;
        return originalIsStreaming(candidate);
      };
    }
  }

  // ----- Taskbar / SMTC media state -----
  function sendMediaState() {
    if (!isDesktop || !api.sendMediaState) return;
    const el = audioEl();
    const track = window.state && window.state.currentTrack;
    const duration = el && Number.isFinite(el.duration) && el.duration > 0
      ? el.duration
      : (Number(track && track.duration) || 0);
    api.sendMediaState({
      playing: Boolean(window.state && window.state.playing),
      hasTrack: Boolean(track),
      position: el && Number.isFinite(el.currentTime) ? Math.max(0, el.currentTime) : 0,
      duration,
      title: (track && (track.name || track.title)) || '',
      artist: (track && track.artist) || '',
      shuffle: Boolean(window.state && window.state.shuffle),
      repeat: (window.state && window.state.repeat) || 0
    });
  }

  function initMediaState() {
    if (!isDesktop || !api.sendMediaState) return;
    const el = audioEl();
    ['play', 'pause', 'playing', 'loadedmetadata', 'ended', 'seeked'].forEach((evt) => {
      if (el) el.addEventListener(evt, sendMediaState);
    });
    let lastTimeUpdate = 0;
    if (el) {
      el.addEventListener('timeupdate', () => {
        const now = Date.now();
        if (now - lastTimeUpdate > 300) {
          lastTimeUpdate = now;
          sendMediaState();
        }
      });
    }
    if (window.player) {
      const origShuffle = window.player.toggleShuffle;
      window.player.toggleShuffle = function () {
        const result = origShuffle.apply(this, arguments);
        setTimeout(sendMediaState, 0);
        return result;
      };
      const origRepeat = window.player.toggleRepeat;
      window.player.toggleRepeat = function () {
        const result = origRepeat.apply(this, arguments);
        setTimeout(sendMediaState, 0);
        return result;
      };
    }
    setInterval(sendMediaState, 1000);
    sendMediaState();
  }

    // ----- System-level volume from the in-app slider -----
  let volumeSendTimer = null;
  function pushSystemVolume(v) {
    if (!api.setSystemVolume) return;
    if (volumeSendTimer) clearTimeout(volumeSendTimer);
    volumeSendTimer = setTimeout(() => {
      volumeSendTimer = null;
      try { api.setSystemVolume(v); } catch (err) { /* ignore */ }
    }, 40);
  }

  function applyVolume(value, fromSystem) {
    const v = Math.max(0, Math.min(1, Number(value)));
    if (!Number.isFinite(v)) return;
    window.dtunesVolume = v;
    const slider = document.getElementById('volume-slider');
    if (slider) {
      // If updating from Windows system volume, sync slider position unless actively being dragged
      if (!fromSystem || !slider._dtunesUserDragging) {
        slider.value = v;
      }
    }
    if (typeof window.updateVolumeUI === 'function' && (!fromSystem || !slider || !slider._dtunesUserDragging)) {
      window.updateVolumeUI(v);
    }
    const el = audioEl();
    if (isDesktop && api && api.setSystemVolume) {
      if (!fromSystem) {
        pushSystemVolume(v);
      }
      if (el) el.volume = 1;
    } else if (el) {
      el.volume = v;
    }
  }
  window.dtunesApplyVolume = applyVolume;

  function patchVolume() {
    if (!window.player || window.player.__dtunesVolumePatched) return;
    window.player.__dtunesVolumePatched = true;
    const original = window.player.setVolume;
    window.player.setVolume = function (value) {
      if (isDesktop) { applyVolume(value, false); return; }
      return original.call(window.player, value);
    };
  }

  async function initSystemVolume() {
    if (!isDesktop || !api.getSystemVolume) return;
    const slider = document.getElementById('volume-slider');
    if (slider && !slider._dtunesSystemBound) {
      slider._dtunesSystemBound = true;
      slider.addEventListener('pointerdown', () => { slider._dtunesUserDragging = true; });
      slider.addEventListener('pointerup', () => { slider._dtunesUserDragging = false; });
      slider.addEventListener('change', () => { slider._dtunesUserDragging = false; });
      slider.addEventListener('input', (e) => {
        applyVolume(e.target.value, false);
      });
    }

    // Subscribe to system master volume changes (from hardware volume keys / taskbar slider)
    if (api.onSystemVolumeChanged && !api._dtunesVolumeSubscribed) {
      api._dtunesVolumeSubscribed = true;
      api.onSystemVolumeChanged((vol) => {
        if (typeof vol === 'number' && Number.isFinite(vol)) {
          systemVolumeEnabled = true;
          applyVolume(vol, true);
        }
      });
    }

    // Initial read with retry shim compilation
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const current = await api.getSystemVolume();
        if (typeof current === 'number' && current >= 0) {
          systemVolumeEnabled = true;
          applyVolume(current, true);
          window.addEventListener('focus', async () => {
            try {
              const v = await api.getSystemVolume();
              if (typeof v === 'number' && v >= 0) applyVolume(v, true);
            } catch (err) { /* ignore */ }
          });
          return;
        }
      } catch (err) {
        /* retry */
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  // ----- Connectivity feedback & mode switching -----
  function initConnectivity() {
    window.addEventListener('online', async () => {
      const ok = await dtunesNetwork.checkNow();
      if (ok) {
        if (isOfflineSupported) {
          applyOfflineModeState(false);
          if (window.homeView && homeView.init) {
            homeView.init();
          }
        }
        if (window.ui && ui.showToast) ui.showToast('Back online! Syncing music...', 'success');
        window.dispatchEvent(new CustomEvent('dtunes:network-restored'));
      }
    });

    window.addEventListener('offline', () => {
      dtunesNetwork.setStatus(false);
      if (isOfflineSupported) {
        applyOfflineModeState(true);
        if (window.ui && ui.showToast) ui.showToast('Offline — downloaded songs & cached music ready', 'warning');
      } else if (window.ui && ui.showToast) {
        ui.showToast('You are offline — connect to the internet to stream music', 'warning');
      }
      window.dispatchEvent(new CustomEvent('dtunes:network-lost'));
    });

    if (isDesktop && api.onNetworkStatusChanged) {
      api.onNetworkStatusChanged(async (sysOnline) => {
        if (!sysOnline) {
          dtunesNetwork.setStatus(false);
          applyOfflineModeState(true);
          if (window.ui && ui.showToast) ui.showToast('Offline — downloaded songs & cached music ready', 'warning');
          window.dispatchEvent(new CustomEvent('dtunes:network-lost'));
        } else {
          const ok = await dtunesNetwork.checkNow();
          if (ok) {
            applyOfflineModeState(false);
            if (window.homeView && homeView.init) homeView.init();
            if (window.ui && ui.showToast) ui.showToast('Back online! Syncing music...', 'success');
            window.dispatchEvent(new CustomEvent('dtunes:network-restored'));
          }
        }
      });
    }
  }

  function boot() {
    patchPlayback();
    patchVolume();
    initConnectivity();
    if (!isOfflineSupported) {
      applyOfflineModeState(false);
      return;
    }

    let initialOffline = (typeof navigator !== 'undefined' && !navigator.onLine);
    if (!initialOffline && isDesktop && api && api.checkNetwork) {
      try {
        api.checkNetwork().then((sysOnline) => {
          if (!sysOnline) {
            dtunesNetwork.setStatus(false);
            applyOfflineModeState(true);
          }
        }).catch(() => {});
      } catch (_) {}
    }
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
    });
    if (window.offlineStore && typeof window.offlineStore.onChange === 'function') {
      window.offlineStore.onChange(() => {
        renderDownloadedSongsSection();
      });
    }
    window.addEventListener('dtunes:offline-changed', () => {
      patchPlayback();
      renderDownloadedSongsSection();
    });

    if (!isDesktop) return;
    initMediaState();
    initSystemVolume();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
