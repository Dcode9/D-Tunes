/*
 * D'Tunes desktop integration (Windows).
 * Loaded as a classic script after main.js so window.player / state / ui exist.
 * Handles: service-worker app shell, offline (encrypted) downloads, offline
 * playback routing, taskbar media state, and system-level volume sync.
 */
(function () {
  const api = window.electronAPI;
  const isDesktop = Boolean((api && api.isDesktopApp) || window.isDTunesDesktop || window.dtunesDesktop?.isDesktop);
  if (isDesktop && typeof window !== "undefined") {
    window.isDTunesDesktop = true;
    window.dtunesDesktop = { isDesktop: true };
    window.isWindowsApp = () => true;
  }

  function isOfflineSupported() {
    if (window.offlineMedia && typeof window.offlineMedia.isPlatformSupported === 'function') {
      return Boolean(window.offlineMedia.isPlatformSupported());
    }
    return isDesktop;
  }

  async function resolveLyricsForDownload(song) {
    try {
      if (song && song.lyrics) return song.lyrics;
      const lm = (typeof lyricsManager !== 'undefined' && lyricsManager) || window.lyricsManager || null;
      if (!lm) return null;
      if (typeof lm.getCachedLyrics === 'function') {
        const cached = lm.getCachedLyrics(song);
        if (cached) return cached;
      }
      if (typeof lm.fetchLyricsData === 'function') {
        return await Promise.race([
          lm.fetchLyricsData(song),
          new Promise((resolve) => setTimeout(() => resolve(null), 2500))
        ]);
      }
    } catch (_) {}
    return null;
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
    if (!isDesktop || !api.listOfflineTracks) return;
    try {
      const list = (await api.listOfflineTracks()) || [];
      offlineIds.clear();
      offlineMeta.clear();
      list.forEach((entry) => {
        offlineIds.add(String(entry.id));
        offlineMeta.set(String(entry.id), entry);
      });
      if (window.offlineMedia && typeof window.offlineMedia.notifyChange === 'function') {
        window.offlineMedia.notifyChange();
      } else if (window.offlineStore && typeof window.offlineStore.notifyExternalChange === 'function') {
        window.offlineStore.notifyExternalChange();
      }
      window.dispatchEvent(new CustomEvent('dtunes:offline-changed', { detail: { list, ids: offlineIds } }));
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

  function extractTrackRelationalMeta(song) {
    const albumObj = song && song.album && typeof song.album === 'object' ? song.album : null;
    const album = albumObj ? String(albumObj.name || albumObj.title || '') : String(song?.album || '');
    const albumId = String(albumObj?.id || song?.albumId || song?.album_id || '').trim();
    const artistIds = [];
    const pushArtistId = (val) => {
      const clean = String(val || '').trim();
      if (clean && !artistIds.includes(clean)) artistIds.push(clean);
    };
    if (Array.isArray(song?.artistIds)) song.artistIds.forEach(pushArtistId);
    if (Array.isArray(song?.artists?.primary)) song.artists.primary.forEach((a) => pushArtistId(a?.id || a?.artist_id));
    const rawPrimaryIds = song?.primaryArtistsId || song?.primary_artists_id || '';
    if (typeof rawPrimaryIds === 'string' && rawPrimaryIds.trim()) {
      rawPrimaryIds.split(',').forEach(pushArtistId);
    }
    pushArtistId(song?.artistId || song?.artist_id);
    const artistId = artistIds[0] || '';
    const year = song?.year !== undefined && song?.year !== null ? String(song.year) : '';
    return { album, albumId, artistId, artistIds, year };
  }

  function updateOfflinePlatformBadge() {
    const badge = document.getElementById('offline-mode-platform-badge');
    if (!badge) return;
    const facade = window.offlineMedia || null;
    const desktopNow = isDesktop || Boolean(facade && typeof facade.isDesktopPlatform === 'function' && facade.isDesktopPlatform());
    const iosNow = Boolean(facade && typeof facade.isIOSPlatform === 'function' && facade.isIOSPlatform());
    if (desktopNow) {
      badge.textContent = 'Windows Desktop';
    } else if (iosNow) {
      badge.textContent = 'iOS';
    }
  }

  const DESKTOP_PROXY_CDN_SUFFIXES = ['saavncdn.com', 'cdnsrv.jio.com', 'jiocdn.com'];

  function getDesktopProxyOrigin() {
    try {
      if (window.location && /^https?:$/i.test(window.location.protocol)) {
        return window.location.origin;
      }
    } catch (_) {}
    return 'https://tunes.d-verse.in';
  }

  function buildDesktopStreamProxyUrl(rawUrl) {
    if (window.jiosaavnAPI && typeof window.jiosaavnAPI.getStreamProxyUrl === 'function') {
      return window.jiosaavnAPI.getStreamProxyUrl(rawUrl);
    }
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.includes('/api/catalog/stream-proxy')) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') return null;
      const host = parsed.hostname.toLowerCase();
      if (!DESKTOP_PROXY_CDN_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
        return null;
      }
      return `${getDesktopProxyOrigin()}/api/catalog/stream-proxy?url=${encodeURIComponent(trimmed)}`;
    } catch (_) {
      return null;
    }
  }

  function isExpiredOrMissingDownloadResult(res) {
    if (!res || res.success) return false;
    const status = Number(res.status) || 0;
    if (status === 403 || status === 404) return true;
    return /\bHTTP\s+(403|404)\b/i.test(String(res.error || ''));
  }

  async function downloadViaNativeWithRecovery(song, id, initialStreamUrl, lyrics) {
    const relMeta = extractTrackRelationalMeta(song);
    const buildPayload = (url) => ({
      id,
      name: song.name || song.title,
      artist: song.artist || song.primary_artists || '',
      album: relMeta.album,
      albumId: relMeta.albumId,
      artistId: relMeta.artistId,
      artistIds: relMeta.artistIds,
      language: song.language || '',
      year: relMeta.year,
      img: resolveArtUrl(song),
      duration: song.duration,
      url,
      lyrics: lyrics || undefined
    });

    let activeUrl = initialStreamUrl;
    let res = await api.downloadTrack(buildPayload(activeUrl));
    if (res && (res.success || res.cancelled)) {
      return { res, resolvedUrl: activeUrl };
    }

    if (isExpiredOrMissingDownloadResult(res) && window.jiosaavnAPI && typeof window.jiosaavnAPI.getSong === 'function') {
      try {
        const refreshed = await window.jiosaavnAPI.getSong(id, { refresh: true });
        if (refreshed && typeof refreshed.url === 'string' && /^https?:/i.test(refreshed.url)) {
          activeUrl = refreshed.url;
          res = await api.downloadTrack(buildPayload(activeUrl));
          if (res && res.success) {
            return { res, resolvedUrl: activeUrl };
          }
        }
      } catch (_) {}
    }

    const proxyUrl = buildDesktopStreamProxyUrl(activeUrl);
    if (proxyUrl && proxyUrl !== activeUrl) {
      const proxyRes = await api.downloadTrack(buildPayload(proxyUrl));
      if (proxyRes && proxyRes.success) {
        return { res: proxyRes, resolvedUrl: proxyUrl };
      }
      res = proxyRes || res;
    }

    return { res, resolvedUrl: activeUrl };
  }
  window.dtunesDownloadTrack = async function (song) {
    if (!isOfflineSupported()) return;
    if (!song || !song.id) return;
    const id = String(song.id);
    const alreadyOffline = (window.offlineMedia && typeof window.offlineMedia.isAvailable === 'function')
      ? window.offlineMedia.isAvailable(song)
      : (offlineIds.has(id) || (window.offlineStore && offlineStore.isDownloaded(id)));
    if (alreadyOffline) {
      if (window.ui && ui.showToast) ui.showToast("Already available offline");
      return;
    }
    const streamUrl = await resolveStreamUrl(song);
    if (!streamUrl) {
      if (window.ui && ui.showToast) ui.showToast("Could not resolve audio for download", "error");
      return;
    }
    if (window.ui && ui.showToast) ui.showToast(`Downloading "${song.name || song.title || "track"}"...`);
    let fallbackUrl = streamUrl;
    try {
      if (isDesktop && api && api.downloadTrack) {
        const lyrics = await resolveLyricsForDownload(song);
        const { res, resolvedUrl } = await downloadViaNativeWithRecovery(song, id, streamUrl, lyrics);
        fallbackUrl = resolvedUrl || streamUrl;
        if (res && res.success) {
          await refreshOfflineList();
          if (window.ui && ui.showToast) ui.showToast(`Saved "${res.name || song.name || "track"}" for offline`);
          return;
        }
      }
      if (window.offlineStore) {
        await offlineStore.download({ ...song, url: fallbackUrl });
        if (isDesktop) await refreshOfflineList();
        if (window.ui && ui.showToast) ui.showToast(`Saved "${song.name || song.title || "track"}" for offline`);
      }
    } catch (err) {
      if (window.ui && ui.showToast) ui.showToast("Download failed", "error");
    }
  };

  window.dtunesDeleteOffline = async function (id) {
    if (!isOfflineSupported()) return;
    const key = String(id || '').trim();
    if (!key) return;
    if (window.offlineMedia && typeof window.offlineMedia.remove === 'function') {
      const removed = await window.offlineMedia.remove(key);
      if (removed && window.ui && ui.showToast) ui.showToast('Removed offline download');
      return;
    }
    if (!isDesktop || !api || !api.deleteOfflineTrack) return;
    const res = await api.deleteOfflineTrack(key);
    if (res && res.success) {
      await refreshOfflineList();
      if (window.ui && ui.showToast) ui.showToast('Removed offline download');
    }
  };

  window.isWindowsApp = () => isDesktop;
  window.dtunesIsOfflineTrack = (id) => offlineIds.has(String(id));
  window.dtunesOfflineUrl = offlineUrl;
  window.dtunesRefreshOfflineList = refreshOfflineList;
  window.dtunesOfflineList = () => Array.from(offlineMeta.values());

  function toAppOfflineSong(song) {
    const id = String(song.saavn_id || song.id || '');
    const isNative = offlineIds.has(id);
    return {
      ...song,
      id,
      name: song.name || song.title || 'Unknown Track',
      title: song.title || song.name || 'Unknown Track',
      artist: song.artist || 'Unknown Artist',
      album: song.album || '',
      img: song.img || song.image || '',
      duration: song.duration || 0,
      url: isNative ? offlineUrl(id) : (song.url || ''),
      isOffline: true
    };
  }

  function registerNativeOfflineProvider() {
    if (!isDesktop || !window.offlineMedia || typeof window.offlineMedia.registerProvider !== 'function') return;
    window.offlineMedia.registerProvider('electron-native', {
      priority: 100,
      allowFallback: true,
      canDownload: () => Boolean(api && typeof api.downloadTrack === 'function'),
      supported: () => Boolean(api && typeof api.downloadTrack === 'function'),
      isAvailable: (id) => offlineIds.has(String(id)),
      resolvePlayUrl: async (id) => (offlineIds.has(String(id)) ? offlineUrl(id) : null),
      resolvePlayUrlSync: (id) => (offlineIds.has(String(id)) ? offlineUrl(id) : null),
      listTracks: async () => Array.from(offlineMeta.values()).map((entry) => ({
        ...entry,
        id: String(entry.id),
        name: entry.name || entry.title || 'Unknown Track',
        title: entry.title || entry.name || 'Unknown Track',
        artist: entry.artist || 'Unknown Artist',
        img: entry.img || '',
        duration: Number(entry.duration) || 0,
        size: Number(entry.size || entry.bytes) || 0,
        savedAt: entry.savedAt || entry.saved_at || '',
        url: offlineUrl(entry.id),
        isOffline: true,
        source: 'desktop-offline'
      })),
      getEntriesSync: () => Array.from(offlineMeta.values()).map((entry) => ({
        id: String(entry.id),
        size: Number(entry.size || entry.bytes) || 0
      })),
      getUsage: () => {
        let bytes = 0;
        offlineMeta.forEach((entry) => { bytes += Number(entry && (entry.size || entry.bytes)) || 0; });
        return { count: offlineIds.size, bytes };
      },
      download: async (song, options = {}) => {
        if (!api || typeof api.downloadTrack !== 'function') return false;
        const id = String(song.saavn_id || song.id || '').trim();
        if (!id) throw new Error('This track is missing an id, so it cannot be saved offline.');
        const streamUrl = await resolveStreamUrl(song);
        if (!streamUrl) throw new Error('Could not resolve audio for download');
        const lyrics = await resolveLyricsForDownload(song);
        const relMeta = extractTrackRelationalMeta(song);
        const { res, resolvedUrl } = await downloadViaNativeWithRecovery(song, id, streamUrl, lyrics);
        if (res && res.cancelled) {
          throw Object.assign(new Error('Download cancelled'), { name: 'AbortError', cancelled: true });
        }
        if (resolvedUrl && resolvedUrl !== streamUrl) {
          song.url = resolvedUrl;
        }
        if (res && res.success) {
          offlineIds.add(id);
          offlineMeta.set(id, {
            id,
            name: res.name || song.name || song.title || 'Unknown Track',
            title: res.title || res.name || song.title || song.name || 'Unknown Track',
            artist: res.artist || song.artist || song.primary_artists || '',
            album: res.album || relMeta.album,
            albumId: res.albumId || relMeta.albumId,
            artistId: res.artistId || relMeta.artistId,
            artistIds: Array.isArray(res.artistIds) ? res.artistIds : relMeta.artistIds,
            language: res.language || song.language || '',
            year: res.year || relMeta.year,
            img: res.img || resolveArtUrl(song),
            duration: Number(res.duration ?? song.duration) || 0,
            size: Number(res.size || res.bytes) || 0,
            savedAt: res.savedAt || res.saved_at || new Date().toISOString(),
            ...res
          });
          if (!options || !options.skipRefresh) {
            await refreshOfflineList();
          }
          return res;
        }
        return false;
      },
      cancel: (id) => {
        if (!api || typeof api.cancelOfflineDownload !== 'function') return false;
        const key = String(id || '').trim();
        if (!key) return false;
        Promise.resolve(api.cancelOfflineDownload(key)).catch(() => {});
        return true;
      },
      remove: async (id, options = {}) => {
        if (!api || typeof api.deleteOfflineTrack !== 'function') return false;
        const key = String(id);
        const res = await api.deleteOfflineTrack(key);
        if (res && res.success) {
          offlineIds.delete(key);
          offlineMeta.delete(key);
          if (!options || !options.skipRefresh) {
            await refreshOfflineList();
          }
          return true;
        }
        return false;
      }
    });
  }

  registerNativeOfflineProvider();

  // ----- Downloaded Songs Shelf (Windows Desktop & iOS) -----
  let downloadedShelfToken = 0;
  function paintDownloadedSongsSection(rawList) {
    if (!isOfflineSupported()) return;
    const section = document.getElementById('section-downloaded-songs');
    const grid = document.getElementById('downloaded-songs-grid');
    const countEl = document.getElementById('downloaded-songs-count');
    const actions = document.getElementById('downloaded-songs-actions');
    if (!section || !grid) return;

    const list = Array.isArray(rawList) ? rawList : [];

    // Register all downloaded songs into songStore so cards and queue can resolve them
    list.forEach(song => {
      const appSong = toAppOfflineSong(song);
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

    grid.innerHTML = list.map(song => {
      const appSong = toAppOfflineSong(song);
      return window.ui ? ui.createCard(appSong) : '';
    }).join('');

    if (window.updateMarquees) updateMarquees();
    if (window.setupShelfNavButtons) setupShelfNavButtons();
  }

  async function hydrateOfflineListArtwork(items) {
    const list = Array.isArray(items) ? items : [];
    const store = window.offlineStore || null;
    if (!store || typeof store.getArtworkUrl !== 'function') return list;
    return Promise.all(list.map(async (song) => {
      if (!song || String(song.img || '').startsWith('dtunes-media://art/')) return song;
      const cachedArt = await store.getArtworkUrl(song).catch(() => null);
      return cachedArt ? { ...song, img: cachedArt } : song;
    }));
  }

  function renderDownloadedSongsSection() {
    if (!isOfflineSupported()) return;
    const isOffline = (window.dtunesNetwork && window.dtunesNetwork.isOffline()) || (typeof navigator !== 'undefined' && !navigator.onLine);
    if (!isOffline) {
      const section = document.getElementById('section-downloaded-songs');
      if (section) section.classList.add('hidden');
      if (isDesktop && window.songStore && songStore.set) {
        offlineMeta.forEach((song) => {
          const appSong = toAppOfflineSong(song);
          songStore.set(String(appSong.id), appSong);
        });
      }
      return;
    }
    const token = ++downloadedShelfToken;
    if (isDesktop) {
      const syncNative = Array.from(offlineMeta.values());
      paintDownloadedSongsSection(syncNative);
    }
    if (window.offlineMedia && typeof window.offlineMedia.listTracks === 'function') {
      window.offlineMedia.listTracks()
        .then(hydrateOfflineListArtwork)
        .then((unified) => {
          if (token !== downloadedShelfToken) return;
          paintDownloadedSongsSection(unified);
        })
        .catch(() => {});
    }
  }

  window.dtunesRenderDownloadedSongs = renderDownloadedSongsSection;

  window.dtunesPlayAllDownloaded = async function (shuffle = false) {
    if (!isOfflineSupported()) return;
    let list = Array.from(offlineMeta.values());
    if (window.offlineMedia && typeof window.offlineMedia.listTracks === 'function') {
      try {
        const unified = await window.offlineMedia.listTracks();
        if (Array.isArray(unified) && unified.length > 0) list = unified;
      } catch (_) {}
    }
    if (!list || list.length === 0) {
      if (window.ui && ui.showToast) ui.showToast('No downloaded tracks found', 'warning');
      return;
    }

    list = await hydrateOfflineListArtwork(list);
    const appSongs = list.map(toAppOfflineSong);
    appSongs.forEach(s => {
      if (window.songStore && songStore.set) songStore.set(s.id, s);
    });

    if (window.player && typeof player.playCollection === 'function') {
      player.playCollection(appSongs, 0, 'Downloaded Songs', {
        clearUserQueue: true,
        shuffle: Boolean(shuffle)
      });
    } else {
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
    }
    if (window.deviceMode && deviceMode.isMobileUI && deviceMode.isMobileUI() && window.ui) {
      ui.toggleMobilePlayer(true);
    }
  };

  function applyOfflineModeState(isOffline) {
    if (!isOfflineSupported()) return;
    updateOfflinePlatformBadge();
    const banner = document.getElementById('offline-mode-banner');
    const trending = document.getElementById('section-trending');
    const downloadedSection = document.getElementById('section-downloaded-songs');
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
    const el = audioEl();
    if (isDesktop && api && api.setSystemVolume) {
      if (!fromSystem) {
        pushSystemVolume(v);
      }
      if (el) el.volume = 1;
    } else if (el) {
      el.volume = v;
    }
    if (v > 0 && window.player) {
      window.player._lastNonZeroVolume = v;
    }
    if (typeof window.updateVolumeUI === 'function') {
      window.updateVolumeUI(v);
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
        if (isOfflineSupported()) {
          applyOfflineModeState(false);
          if (window.cloudLibrary && typeof window.cloudLibrary.handleReconnect === 'function') {
            try { await window.cloudLibrary.handleReconnect(); } catch (_) {}
          }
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
      if (isOfflineSupported()) {
        applyOfflineModeState(true);
      }
      if (window.ui && ui.showToast) ui.showToast('Offline — downloaded songs & cached music ready', 'warning');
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
            if (window.cloudLibrary && typeof window.cloudLibrary.handleReconnect === 'function') {
              try { await window.cloudLibrary.handleReconnect(); } catch (_) {}
            }
            if (window.homeView && homeView.init) homeView.init();
            if (window.ui && ui.showToast) ui.showToast('Back online! Syncing music...', 'success');
            window.dispatchEvent(new CustomEvent('dtunes:network-restored'));
          }
        }
      });
    }
  }

  function initWindowsDesktopIntegrations() {
    if (!isDesktop) return;
    registerNativeOfflineProvider();
    refreshOfflineList().then(() => {
      renderDownloadedSongsSection();
    });
    initMediaState();
    initSystemVolume();
  }

  function boot() {
    patchPlayback();
    patchVolume();
    initConnectivity();
    if (window.ui && typeof window.ui.applyOfflinePlatformVisibility === 'function') {
      window.ui.applyOfflinePlatformVisibility();
    }
    if (window.ui && typeof window.ui.updateIosA2hsPrompt === 'function') {
      window.ui.updateIosA2hsPrompt();
    }
    if (!isOfflineSupported()) return;
    updateOfflinePlatformBadge();

    let initialOffline = (typeof navigator !== 'undefined' && !navigator.onLine);
    if (isDesktop && !initialOffline && api && api.checkNetwork) {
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

    if (isDesktop) {
      initWindowsDesktopIntegrations();
    } else {
      if (window.offlineMedia && typeof window.offlineMedia.requestPersistentStorage === 'function') {
        window.offlineMedia.requestPersistentStorage().catch(() => {});
      }
      renderDownloadedSongsSection();
    }
    if (window.offlineMedia && typeof window.offlineMedia.onChange === 'function') {
      window.offlineMedia.onChange(() => {
        patchPlayback();
        renderDownloadedSongsSection();
      });
    } else {
      window.addEventListener('dtunes:offline-changed', () => {
        patchPlayback();
        renderDownloadedSongsSection();
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
