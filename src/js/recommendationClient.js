(function () {
  const ANON_USER_KEY = 'dtunesAnonymousUserId';
  const LOCAL_EVENTS_KEY = 'dtunesRecommendationEvents';
  const DUPLICATE_WINDOW_MS = 3500;
  const API_TIMEOUT_MS = 12000;
  const EVENT_TIMEOUT_MS = 4000;
  const DEFAULT_LIMIT = 20;
  const MIN_LIMIT = 15;
  const MAX_LIMIT = 25;
  const PLAYLIST_CACHE_TTL_MS = 60 * 1000;
  const EVENT_PERSIST_DEBOUNCE_MS = 1200;

  const MAX_LOCAL_EVENTS = 500;
  const playlistCache = new Map();
  const inFlightPlaylists = new Map();

  let localEventsBuffer = null;
  let localEventsDirty = false;
  let localEventsFlushTimer = null;
  let inFlightReplay = null;

  function generateClientEventId() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (_) {}
    return `ev_${Date.now()}_${Math.random().toString(16).slice(2)}_${Math.random().toString(16).slice(2)}`;
  }

  function isPermanentClientError(status) {
    return status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
  }

  async function authFetch(url, init = {}, options = {}) {
    if (typeof window !== 'undefined' && window.musicAuth && typeof window.musicAuth.fetchWithAuth === 'function') {
      return window.musicAuth.fetchWithAuth(url, init, options);
    }
    const requestInit = { ...(init || {}) };
    if (typeof options.createSignal === 'function' && !requestInit.signal) {
      requestInit.signal = options.createSignal();
    }
    return fetch(url, requestInit);
  }

  function isOffline() {
    try {
      if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') return window.__dtunesIsOffline();
      return typeof navigator !== 'undefined' && navigator.onLine === false;
    } catch (_) {
      return false;
    }
  }

  function getUserId() {
    if (typeof window !== 'undefined' && window.cloudLibrary?.session?.user?.id) {
      return window.cloudLibrary.session.user.id;
    }
    let userId = localStorage.getItem(ANON_USER_KEY);
    if (!userId) {
      userId = `anon_${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(16).slice(2)}`}`;
      localStorage.setItem(ANON_USER_KEY, userId);
    }
    return userId;
  }

  function normalizeLimit(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULT_LIMIT;
    return Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.round(n)));
  }

  function toApiSong(song) {
    if (!song) return null;
    return {
      saavn_id: song.saavn_id || song.id || null,
      title: song.title || song.name || '',
      primary_artists: song.primary_artists || song.primaryArtists || song.artist || '',
      featured_artists: song.featured_artists || song.featuredArtists || '',
      album: song.album || '',
      language: song.language || '',
      year: song.year || null,
      image_url: song.image_url || song.img || '',
      duration_seconds: song.duration_seconds || song.duration || null,
      play_url: song.play_url || song.url || '',
      raw_metadata_json: song.raw_metadata_json || song,
    };
  }

  function toAppSong(song) {
    if (!song) return null;
    return {
      ...song,
      id: song.saavn_id || song.id || null,
      name: song.name || song.title || '',
      artist: song.artist || song.primary_artists || song.primaryArtists || 'Unknown Artist',
      img: song.img || song.image_url || 'DTunes.svg',
      url: song.url || song.play_url || null,
      duration: song.duration || song.duration_seconds || 0,
      source: song.source || 'recommendation',
    };
  }

  function isValidStreamUrl(url) {
    if (typeof url !== 'string' || !url) return false;
    if (typeof window !== 'undefined' && window.jiosaavnAPI && typeof window.jiosaavnAPI.isStreamingUrl === 'function') {
      return window.jiosaavnAPI.isStreamingUrl(url);
    }
    return url.startsWith('http://') || url.startsWith('https://');
  }

  function normalizeSongs(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const playable = [];
    const idOnly = [];
    for (const item of list) {
      const appSong = toAppSong(item);
      const id = appSong && appSong.id != null ? String(appSong.id) : '';
      if (!id || seen.has(id)) continue;
      const rawUrl = typeof appSong.url === 'string' ? appSong.url.trim() : '';
      if (rawUrl) {
        if (!isValidStreamUrl(rawUrl)) continue;
        seen.add(id);
        playable.push(appSong);
      } else {
        seen.add(id);
        idOnly.push(appSong);
      }
    }
    return playable.length > 0 ? playable : idOnly;
  }

  function makeTimeoutSignal(ms) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
    return undefined;
  }

  const recentKeys = new Map();

  function loadLocalEvents() {
    if (!Array.isArray(localEventsBuffer)) {
      try {
        const parsed = JSON.parse(localStorage.getItem(LOCAL_EVENTS_KEY) || '[]');
        localEventsBuffer = Array.isArray(parsed)
          ? parsed.slice(-MAX_LOCAL_EVENTS).map((item) => {
              if (item && typeof item === 'object' && !item.clientEventId) {
                return { ...item, clientEventId: generateClientEventId() };
              }
              return item;
            })
          : [];
      } catch (_) {
        localEventsBuffer = [];
      }
    }
    return localEventsBuffer;
  }

  function flushLocalEvents() {
    if (localEventsFlushTimer) {
      clearTimeout(localEventsFlushTimer);
      localEventsFlushTimer = null;
    }
    if (!localEventsDirty || !Array.isArray(localEventsBuffer)) return;
    localEventsDirty = false;
    try {
      localStorage.setItem(LOCAL_EVENTS_KEY, JSON.stringify(localEventsBuffer.slice(-MAX_LOCAL_EVENTS)));
    } catch (_) {
      // Ignore localStorage quota/parse failures.
    }
  }

  function scheduleLocalEventsFlush() {
    localEventsDirty = true;
    if (localEventsFlushTimer) clearTimeout(localEventsFlushTimer);
    localEventsFlushTimer = setTimeout(flushLocalEvents, EVENT_PERSIST_DEBOUNCE_MS);
  }

  function rememberLocal(payload) {
    try {
      const queue = loadLocalEvents();
      queue.push(payload);
      if (queue.length > MAX_LOCAL_EVENTS) {
        localEventsBuffer = queue.slice(-MAX_LOCAL_EVENTS);
      }
      scheduleLocalEventsFlush();
    } catch (_) {
      // Ignore localStorage quota/parse failures.
    }
  }

  function removeLocalEvent(clientEventId, { flushImmediately = false } = {}) {
    if (!clientEventId) return;
    try {
      const queue = loadLocalEvents();
      const before = queue.length;
      localEventsBuffer = queue.filter((item) => !item || item.clientEventId !== clientEventId);
      if (localEventsBuffer.length !== before) {
        localEventsDirty = true;
        if (flushImmediately || localEventsBuffer.length === 0) {
          flushLocalEvents();
        } else {
          scheduleLocalEventsFlush();
        }
      }
    } catch (_) {
      // Ignore localStorage quota/parse failures.
    }
  }

  async function sendEventPayload(payload) {
    const activeUserId = getUserId();
    const shouldUpgradeUserId = activeUserId && !String(activeUserId).startsWith('anon_')
      && (!payload.userId || String(payload.userId).startsWith('anon_') || payload.userId === 'anonymous');
    const bodyPayload = shouldUpgradeUserId ? { ...payload, userId: activeUserId } : payload;

    try {
      const response = await authFetch('/api/music/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      }, {
        createSignal: () => makeTimeoutSignal(EVENT_TIMEOUT_MS),
      });
      if (response && response.ok) {
        return { outcome: 'acked', status: response.status };
      }
      if (response && isPermanentClientError(response.status)) {
        return { outcome: 'drop', status: response.status };
      }
      return { outcome: 'retry', status: response ? response.status : 0 };
    } catch (_) {
      return { outcome: 'retry', status: 0 };
    }
  }

  async function replayPendingEvents() {
    if (inFlightReplay) return inFlightReplay;
    inFlightReplay = (async () => {
      const queue = loadLocalEvents();
      if (isOffline() || queue.length === 0) {
        return { replayed: 0, dropped: 0, remaining: queue.length };
      }

      const snapshot = queue.slice();
      let replayed = 0;
      let dropped = 0;

      for (const item of snapshot) {
        if (isOffline()) break;
        if (!item || typeof item !== 'object') continue;
        const clientEventId = item.clientEventId || generateClientEventId();
        const itemWithId = item.clientEventId ? item : { ...item, clientEventId };
        const result = await sendEventPayload(itemWithId);
        if (result.outcome === 'acked') {
          removeLocalEvent(clientEventId, { flushImmediately: false });
          replayed += 1;
        } else if (result.outcome === 'drop') {
          removeLocalEvent(clientEventId, { flushImmediately: false });
          dropped += 1;
        } else {
          // Stop on transient failure so we preserve order and avoid hammering an unreachable backend.
          break;
        }
      }

      flushLocalEvents();
      return { replayed, dropped, remaining: loadLocalEvents().length };
    })().finally(() => {
      inFlightReplay = null;
    });

    return inFlightReplay;
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', flushLocalEvents);
    window.addEventListener('beforeunload', flushLocalEvents);
    window.addEventListener('online', () => {
      void replayPendingEvents();
    });
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushLocalEvents();
      } else if (document.visibilityState === 'visible') {
        void replayPendingEvents();
      }
    });
  }
  if (typeof window !== 'undefined' && window.dverse && typeof window.dverse.onAuthStateChange === 'function') {
    try {
      window.dverse.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_IN' || (event !== 'SIGNED_OUT' && session && session.access_token)) {
          void replayPendingEvents();
        }
      });
    } catch (_) {}
  }

  async function recordEvent(eventType, song, details = {}) {
    if (!song || !(song.id || song.saavn_id)) return;
    const now = Date.now();
    const key = `${eventType}:${song.id || song.saavn_id}:${details.context?.source || 'manual'}`;
    if (recentKeys.has(key) && now - recentKeys.get(key) < DUPLICATE_WINDOW_MS) return;
    recentKeys.set(key, now);

    const clientEventId = details.clientEventId || generateClientEventId();
    const payload = {
      userId: details.userId || getUserId(),
      songSaavnId: song.saavn_id || song.id,
      song: toApiSong(song),
      eventType,
      playDurationSeconds: details.playDurationSeconds,
      songDurationSeconds: details.songDurationSeconds || song.duration || song.duration_seconds,
      context: details.context || { source: 'manual' },
      clientEventId,
    };
    rememberLocal(payload);

    if (isOffline()) {
      flushLocalEvents();
      return;
    }

    const result = await sendEventPayload(payload);
    if (result.outcome === 'acked' || result.outcome === 'drop') {
      removeLocalEvent(clientEventId, { flushImmediately: true });
    } else {
      flushLocalEvents();
    }
  }

  async function generateClientFallback(type, options = {}) {
    const limit = normalizeLimit(options.limit);
    try {
      if (typeof window !== 'undefined' && window.jiosaavnAPI) {
        if (type === 'artist-radio' && options.artist) {
          const res = await window.jiosaavnAPI.searchSongs(options.artist, limit);
          const songs = normalizeSongs(res).slice(0, limit);
          if (songs.length > 0) return songs;
        }
        if (type === 'similar' && options.songId) {
          const song = await window.jiosaavnAPI.getSong(options.songId);
          if (song && (song.artist || song.name || song.primary_artists || song.title)) {
            const artist = (song.artist || song.primary_artists || '').split(',')[0].trim();
            const query = `${artist} ${song.name || song.title || ''}`.trim();
            if (query) {
              const res = await window.jiosaavnAPI.searchSongs(query, limit);
              const songs = normalizeSongs(res).filter((s) => String(s.id) !== String(options.songId)).slice(0, limit);
              if (songs.length > 0) return songs;
            }
          }
        }
        if (type === 'late-night') {
          const res = await window.jiosaavnAPI.searchSongs('acoustic romantic songs', limit);
          const songs = normalizeSongs(res).slice(0, limit);
          if (songs.length > 0) return songs;
        }
        if (type === 'discovery') {
          const res = await window.jiosaavnAPI.searchSongs('indie songs', limit);
          const songs = normalizeSongs(res).slice(0, limit);
          if (songs.length > 0) return songs;
        }
        let seed = '';
        try {
          const counts = JSON.parse(localStorage.getItem('artistPlayCounts') || '{}');
          const topArtist = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
          if (topArtist && topArtist[0]) seed = topArtist[0];
        } catch (_) {}
        if (seed) {
          const res = await window.jiosaavnAPI.searchSongs(seed, limit);
          const songs = normalizeSongs(res).slice(0, limit);
          if (songs.length > 0) return songs;
        }
        if (typeof window.jiosaavnAPI.getTrending === 'function') {
          const trending = await window.jiosaavnAPI.getTrending();
          const songs = normalizeSongs(trending).slice(0, limit);
          if (songs.length > 0) return songs;
        }
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[RecommendationClient] Client playlist fallback failed:', e);
      }
    }
    return [];
  }

  async function fetchPlaylist(type, options = {}) {
    const limit = normalizeLimit(options.limit);
    const seedSongId = options.songId || options.seedSongId || '';
    const seedArtist = options.artist || options.seedArtist || '';
    const userId = options.userId || getUserId();
    const cacheKey = `${type}|${userId}|${limit}|${seedSongId}|${seedArtist}`;

    if (!options.force) {
      const cached = playlistCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.songs;
      }
      if (inFlightPlaylists.has(cacheKey)) {
        return inFlightPlaylists.get(cacheKey);
      }
    }

    const requestPromise = (async () => {
      const params = new URLSearchParams({ userId, type, limit: String(limit) });

      if (isOffline()) {
        const fallbackSongs = await generateClientFallback(type, { ...options, userId, songId: seedSongId, artist: seedArtist, limit });
        if (fallbackSongs.length > 0) {
          playlistCache.set(cacheKey, { songs: fallbackSongs, expiresAt: Date.now() + PLAYLIST_CACHE_TTL_MS });
        }
        return fallbackSongs;
      }

      const endpoint = type === 'similar'
        ? `/api/music/similar?songId=${encodeURIComponent(seedSongId)}&limit=${encodeURIComponent(String(limit))}`
        : type === 'artist-radio'
          ? `/api/music/artist-radio?artist=${encodeURIComponent(seedArtist)}&userId=${encodeURIComponent(userId)}&limit=${encodeURIComponent(String(limit))}`
          : `/api/music/playlist?${params.toString()}`;

      try {
        const response = await authFetch(endpoint, {}, {
          createSignal: () => makeTimeoutSignal(API_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json().catch(() => null);
        const songs = normalizeSongs(data && data.songs);
        if (songs.length > 0) {
          const result = songs.slice(0, limit);
          playlistCache.set(cacheKey, { songs: result, expiresAt: Date.now() + PLAYLIST_CACHE_TTL_MS });
          return result;
        }
      } catch (_) {
        // Offline/static hosting fallback (e.g. Vercel static, timeout, server error)
      }
      const fallbackSongs = await generateClientFallback(type, { ...options, userId, songId: seedSongId, artist: seedArtist, limit });
      if (fallbackSongs.length > 0) {
        playlistCache.set(cacheKey, { songs: fallbackSongs, expiresAt: Date.now() + PLAYLIST_CACHE_TTL_MS });
      }
      return fallbackSongs;
    })().finally(() => {
      inFlightPlaylists.delete(cacheKey);
    });

    inFlightPlaylists.set(cacheKey, requestPromise);
    return requestPromise;
  }

  window.recommendationClient = {
    getUserId,
    recordEvent,
    replayPendingEvents,
    fetchPlaylist,
    toAppSong,
    toApiSong,
    normalizeLimit,
    _internal: {
      ANON_USER_KEY,
      LOCAL_EVENTS_KEY,
      MAX_LOCAL_EVENTS,
      DEFAULT_LIMIT,
      MIN_LIMIT,
      MAX_LIMIT,
      API_TIMEOUT_MS,
      PLAYLIST_CACHE_TTL_MS,
      flushLocalEvents,
      replayPendingEvents,
    },
  };
}());
