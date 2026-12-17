(function () {
  const ANON_USER_KEY = 'dtunesAnonymousUserId';
  const LOCAL_EVENTS_KEY = 'dtunesRecommendationEvents';
  const DUPLICATE_WINDOW_MS = 3500;
  const API_TIMEOUT_MS = 18000;
  const EVENT_TIMEOUT_MS = 4000;
  const DEFAULT_LIMIT = 20;
  const MIN_LIMIT = 15;
  const MAX_LIMIT = 25;
  const MAX_ID_LIST = 100;
  const MAX_SESSION_HISTORY = 50;
  const MAX_NEGATIVE_TITLES = 25;
  const PLAYLIST_CACHE_TTL_MS = 60 * 1000;
  const EVENT_PERSIST_DEBOUNCE_MS = 1200;

  const playlistCache = new Map();
  const inFlightPlaylists = new Map();

  let localEventsBuffer = null;
  let localEventsDirty = false;
  let localEventsFlushTimer = null;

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
    const normalized = {
      ...song,
      id: song.saavn_id || song.id || null,
      name: song.name || song.title || '',
      artist: song.artist || song.primary_artists || song.primaryArtists || 'Unknown Artist',
      album: song.album?.name || (typeof song.album === 'string' ? song.album : '') || song.album_name || '',
      year: Number(song.year || 0) || null,
      img: song.img || song.image_url || 'DTunes.svg',
      url: song.url || song.play_url || null,
      duration: song.duration || song.duration_seconds || 0,
      source: song.source || 'recommendation',
    };
    if (typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function') {
      return utils.applyCanonicalArtwork(normalized);
    }
    return normalized;
  }

  function normalizeSongs(list) {
    if (!Array.isArray(list)) return [];
    const mapped = [];
    for (const item of list) {
      const appSong = toAppSong(item);
      const id = appSong && appSong.id != null ? String(appSong.id) : '';
      if (!id) continue;
      mapped.push(appSong);
    }
    if (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
      return utils.deduplicateSongs(mapped, { deprioritizeCompilations: true });
    }
    const seen = new Set();
    const out = [];
    for (const appSong of mapped) {
      const id = String(appSong.id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(appSong);
    }
    return out;
  }

  function makeTimeoutSignal(ms) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
    return undefined;
  }

  const recentKeys = new Map();

  function flushLocalEvents() {
    if (localEventsFlushTimer) {
      clearTimeout(localEventsFlushTimer);
      localEventsFlushTimer = null;
    }
    if (!localEventsDirty || !Array.isArray(localEventsBuffer)) return;
    localEventsDirty = false;
    try {
      localStorage.setItem(LOCAL_EVENTS_KEY, JSON.stringify(localEventsBuffer.slice(-500)));
    } catch (_) {
      // Ignore localStorage quota/parse failures.
    }
  }

  function rememberLocal(payload) {
    try {
      if (!Array.isArray(localEventsBuffer)) {
        const parsed = JSON.parse(localStorage.getItem(LOCAL_EVENTS_KEY) || '[]');
        localEventsBuffer = Array.isArray(parsed) ? parsed : [];
      }
      localEventsBuffer.push(payload);
      if (localEventsBuffer.length > 500) {
        localEventsBuffer = localEventsBuffer.slice(-500);
      }
      localEventsDirty = true;
      if (localEventsFlushTimer) clearTimeout(localEventsFlushTimer);
      localEventsFlushTimer = setTimeout(flushLocalEvents, EVENT_PERSIST_DEBOUNCE_MS);
    } catch (_) {
      // Ignore localStorage quota/parse failures.
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', flushLocalEvents);
    window.addEventListener('beforeunload', flushLocalEvents);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushLocalEvents();
    });
  }

  async function recordEvent(eventType, song, details = {}) {
    if (!song || !(song.id || song.saavn_id)) return;
    const now = Date.now();
    const key = `${eventType}:${song.id || song.saavn_id}:${details.context?.source || 'manual'}`;
    if (recentKeys.has(key) && now - recentKeys.get(key) < DUPLICATE_WINDOW_MS) return;
    recentKeys.set(key, now);

    const payload = {
      userId: details.userId || getUserId(),
      songSaavnId: song.saavn_id || song.id,
      song: toApiSong(song),
      eventType,
      playDurationSeconds: details.playDurationSeconds,
      songDurationSeconds: details.songDurationSeconds || song.duration || song.duration_seconds,
      context: details.context || { source: 'manual' },
    };
    rememberLocal(payload);

    if (isOffline()) return;
    try {
      const musicAuth = (typeof window !== 'undefined' && window.musicAuth) ? window.musicAuth : null;
      const reqInit = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: makeTimeoutSignal(EVENT_TIMEOUT_MS),
      };
      let response;
      if (musicAuth && typeof musicAuth.fetchWithAuth === 'function') {
        response = await musicAuth.fetchWithAuth('/api/music/event', reqInit, {
          createSignal: () => makeTimeoutSignal(EVENT_TIMEOUT_MS),
        });
      } else {
        const token = (typeof window !== 'undefined' && window.cloudLibrary?.session?.access_token) || null;
        if (typeof token === 'string' && token.trim()) {
          reqInit.headers.Authorization = `Bearer ${token.trim()}`;
        }
        response = await fetch('/api/music/event', reqInit);
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (_) {
      // Offline/static hosting fallback: keep anonymous history in localStorage and sync later.
    }
  }

  function getPreferredLanguage() {
    try {
      const el = typeof document !== 'undefined' ? document.getElementById('preferred-language-select') : null;
      const fromDom = el && typeof el.value === 'string' ? el.value.trim().toLowerCase() : '';
      if (fromDom) return fromDom;
    } catch (_) {}
    try {
      const fromStorage = typeof localStorage !== 'undefined' ? localStorage.getItem('preferredLanguage') : '';
      return typeof fromStorage === 'string' ? fromStorage.trim().toLowerCase() : '';
    } catch (_) {
      return '';
    }
  }

  function resolveLanguage(value) {
    if (typeof value === 'string') return value.trim().toLowerCase();
    return getPreferredLanguage();
  }

  function getAppState() {
    try {
      if (typeof state !== 'undefined' && state && typeof state === 'object') return state;
    } catch (_) {}
    if (typeof window !== 'undefined' && window.state && typeof window.state === 'object') {
      return window.state;
    }
    return null;
  }

  function extractSongId(item) {
    if (typeof item === 'string') return item.trim();
    if (typeof item === 'number' && Number.isFinite(item)) return String(item);
    if (item && typeof item === 'object') {
      const raw = item.saavn_id || item.saavnId || item.id || '';
      if (typeof raw === 'string') return raw.trim();
      if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
    }
    return '';
  }

  function toBoundedIdList(list, max = MAX_ID_LIST) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (out.length >= max) break;
      const id = extractSongId(item);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id.slice(0, 256));
    }
    return out;
  }

  function toBoundedStringList(list, max = MAX_NEGATIVE_TITLES) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (out.length >= max) break;
      if (typeof item !== 'string') continue;
      const cleaned = item.trim().slice(0, 256);
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
    }
    return out;
  }

  function toBoundedSessionHistory(list, max = MAX_SESSION_HISTORY) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const item of list) {
      if (out.length >= max) break;
      if (!item || typeof item !== 'object') continue;
      const id = extractSongId(item).slice(0, 128);
      const rawTitle = item.title || item.name || '';
      const rawArtist = item.artist || item.primary_artists || item.primaryArtists || '';
      const title = typeof rawTitle === 'string' ? rawTitle.trim().slice(0, 256) : '';
      const artist = typeof rawArtist === 'string' ? rawArtist.trim().slice(0, 256) : '';
      if (!id && !title && !artist) continue;
      const entry = {};
      if (id) entry.id = id;
      if (title) entry.title = title;
      if (artist) entry.artist = artist;
      out.push(entry);
    }
    return out;
  }

  function normalizeTextKey(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function collectDislikedMatcher(options = {}) {
    const appState = getAppState();
    const stateDisliked = Array.isArray(appState && appState.dislikedSongs) ? appState.dislikedSongs : [];
    const optDisliked = Array.isArray(options.dislikedSongIds) ? options.dislikedSongIds : [];
    const optExcluded = Array.isArray(options.excludedSongIds) ? options.excludedSongIds : [];
    const excludedIds = new Set(toBoundedIdList([...stateDisliked, ...optDisliked, ...optExcluded], MAX_ID_LIST * 2));
    const dislikedKeys = new Set();
    for (const item of stateDisliked) {
      if (item && typeof item === 'object') {
        const titleKey = normalizeTextKey(item.name || item.title);
        const artistKey = normalizeTextKey(item.artist || item.primary_artists || item.primaryArtists);
        if (titleKey && artistKey) dislikedKeys.add(`${titleKey}::${artistKey}`);
        else if (titleKey) dislikedKeys.add(titleKey);
      }
    }
    return { excludedIds, dislikedKeys };
  }

  function filterFallbackSongs(list, options = {}, limit = DEFAULT_LIMIT) {
    const { excludedIds, dislikedKeys } = collectDislikedMatcher(options);
    const seedSongId = extractSongId(options.songId || options.seedSongId);
    if (seedSongId) excludedIds.add(seedSongId);
    return normalizeSongs(list)
      .filter((song) => {
        const id = extractSongId(song);
        if (id && excludedIds.has(id)) return false;
        if (dislikedKeys.size > 0) {
          const titleKey = normalizeTextKey(song.name || song.title);
          const artistKey = normalizeTextKey(song.artist || song.primary_artists || song.primaryArtists);
          if (titleKey && dislikedKeys.has(titleKey)) return false;
          if (titleKey && artistKey && dislikedKeys.has(`${titleKey}::${artistKey}`)) return false;
        }
        return true;
      })
      .slice(0, limit);
  }

  function buildRecommendationPayload(type, options = {}, resolved = {}) {
    const appState = getAppState();
    const stateDisliked = Array.isArray(appState && appState.dislikedSongs) ? appState.dislikedSongs : [];
    const stateQueue = Array.isArray(appState && appState.queue) ? appState.queue : [];
    const stateHistory = Array.isArray(appState && appState.playHistory) ? appState.playHistory : [];

    const dislikedSongIds = toBoundedIdList([
      ...(Array.isArray(options.dislikedSongIds) ? options.dislikedSongIds : []),
      ...stateDisliked,
    ], MAX_ID_LIST);
    const currentQueueIds = toBoundedIdList([
      ...(Array.isArray(options.currentQueueIds) ? options.currentQueueIds : []),
      ...stateQueue,
    ], MAX_ID_LIST);
    const sessionHistory = toBoundedSessionHistory(
      Array.isArray(options.sessionHistory) ? options.sessionHistory : stateHistory,
      MAX_SESSION_HISTORY
    );
    const excludedSongIds = toBoundedIdList(options.excludedSongIds, MAX_ID_LIST);
    const negativeTitles = toBoundedStringList(options.negativeTitles, MAX_NEGATIVE_TITLES);

    const payload = {
      userId: resolved.userId,
      type,
      limit: resolved.limit,
      dislikedSongIds,
      currentQueueIds,
      sessionHistory,
      excludedSongIds,
    };
    if (resolved.language) payload.language = resolved.language;
    if (resolved.seedSongId) payload.seedSongId = resolved.seedSongId;
    if (resolved.seedArtist) payload.seedArtist = resolved.seedArtist;
    if (negativeTitles.length > 0) payload.negativeTitles = negativeTitles;
    return payload;
  }

  async function generateClientFallback(type, options = {}) {
    const limit = normalizeLimit(options.limit);
    const lang = resolveLanguage(options.language);
    try {
      if (typeof window !== 'undefined' && window.jiosaavnAPI) {
        if (type === 'artist-radio' && options.artist) {
          const query = `${options.artist}${lang ? ` ${lang}` : ''}`.trim();
          const res = await window.jiosaavnAPI.searchSongs(query, limit);
          const songs = filterFallbackSongs(res, options, limit);
          if (songs.length > 0) return songs;
        }
        if (type === 'similar' && options.songId) {
          const song = await window.jiosaavnAPI.getSong(options.songId);
          if (song && (song.artist || song.name || song.primary_artists || song.title)) {
            const artist = (song.artist || song.primary_artists || '').split(',')[0].trim();
            const query = `${artist} ${song.name || song.title || ''}${lang ? ` ${lang}` : ''}`.trim();
            if (query) {
              const res = await window.jiosaavnAPI.searchSongs(query, limit);
              const songs = filterFallbackSongs(res, options, limit);
              if (songs.length > 0) return songs;
            }
          }
        }
        if (type === 'late-night') {
          const res = await window.jiosaavnAPI.searchSongs(`${lang} acoustic romantic songs`.trim(), limit);
          const songs = filterFallbackSongs(res, options, limit);
          if (songs.length > 0) return songs;
        }
        if (type === 'discovery') {
          const res = await window.jiosaavnAPI.searchSongs(`${lang} indie songs`.trim(), limit);
          const songs = filterFallbackSongs(res, options, limit);
          if (songs.length > 0) return songs;
        }
        let seed = '';
        try {
          const counts = JSON.parse(localStorage.getItem('artistPlayCounts') || '{}');
          const topArtist = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
          if (topArtist && topArtist[0]) seed = topArtist[0];
        } catch (_) {}
        if (seed) {
          const query = `${seed}${lang ? ` ${lang}` : ''}`.trim();
          const res = await window.jiosaavnAPI.searchSongs(query, limit);
          const songs = filterFallbackSongs(res, options, limit);
          if (songs.length > 0) return songs;
        }
        if (lang) {
          const res = await window.jiosaavnAPI.searchSongs(`top ${lang} hits`, limit);
          const songs = filterFallbackSongs(res, options, limit);
          if (songs.length > 0) return songs;
        }
        if (typeof window.jiosaavnAPI.getTrending === 'function') {
          const trending = await window.jiosaavnAPI.getTrending();
          const songs = filterFallbackSongs(trending, options, limit);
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

  function clearPlaylistCache() {
    playlistCache.clear();
  }

  function normalizeTextKey(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function getDislikedSongsList() {
    if (typeof window !== 'undefined' && window.state && Array.isArray(window.state.dislikedSongs)) {
      return window.state.dislikedSongs;
    }
    return [];
  }

  function isTrackDisliked(song, dislikedList) {
    if (!song || !Array.isArray(dislikedList) || dislikedList.length === 0) return false;
    const songId = String(song.id || song.saavn_id || '').trim();
    const songName = normalizeTextKey(song.name || song.title);
    const songArtist = normalizeTextKey(song.artist || song.primary_artists || song.primaryArtists);
    const dupCheck = (typeof window !== 'undefined' && window.utils && typeof window.utils.areDuplicateTracks === 'function')
      ? window.utils.areDuplicateTracks
      : null;

    return dislikedList.some((entry) => {
      if (entry === null || entry === undefined) return false;
      if (typeof entry !== 'object') {
        const entryId = String(entry).trim();
        return Boolean(songId && entryId && entryId === songId);
      }
      const entryId = String(entry.id || entry.saavn_id || '').trim();
      if (songId && entryId && entryId === songId) return true;
      const entryName = normalizeTextKey(entry.name || entry.title);
      const entryArtist = normalizeTextKey(entry.artist || entry.primary_artists || entry.primaryArtists);
      if (songName && entryName && songName === entryName && (!entryArtist || !songArtist || songArtist === entryArtist)) {
        return true;
      }
      if (dupCheck && dupCheck(song, entry)) return true;
      return false;
    });
  }

  function filterDislikedSongs(songs) {
    if (!Array.isArray(songs) || songs.length === 0) return [];
    const dislikedList = getDislikedSongsList();
    if (!dislikedList.length) return songs;
    return songs.filter((song) => !isTrackDisliked(song, dislikedList));
  }

  async function fetchPlaylist(type, options = {}) {
    const limit = normalizeLimit(options.limit);
    const seedSongId = options.songId || options.seedSongId || '';
    const seedArtist = options.artist || options.seedArtist || '';
    const userId = options.userId || getUserId();
    const lang = resolveLanguage(options.language);
    const payload = buildRecommendationPayload(type, options, {
      userId,
      limit,
      language: lang,
      seedSongId,
      seedArtist,
    });
    const exclusionSig = `${payload.dislikedSongIds.join(',')}|${payload.excludedSongIds.join(',')}`;
    const cacheKey = `${type}|${userId}|${limit}|${lang}|${seedSongId}|${seedArtist}|${exclusionSig}`;

    if (!options.force) {
      const cached = playlistCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return filterDislikedSongs(cached.songs);
      }
      if (inFlightPlaylists.has(cacheKey)) {
        return inFlightPlaylists.get(cacheKey);
      }
    }

    const requestPromise = (async () => {
      if (isOffline()) {
        const rawFallback = await generateClientFallback(type, {
          ...options,
          userId,
          songId: seedSongId,
          artist: seedArtist,
          limit,
          language: lang,
          dislikedSongIds: payload.dislikedSongIds,
          excludedSongIds: payload.excludedSongIds,
        });
        const fallbackSongs = filterDislikedSongs(rawFallback).slice(0, limit);
        if (fallbackSongs.length > 0) {
          playlistCache.set(cacheKey, { songs: fallbackSongs, expiresAt: Date.now() + PLAYLIST_CACHE_TTL_MS });
        }
        return fallbackSongs;
      }

      const endpoint = '/api/music/recommendations';

      try {
        const musicAuth = (typeof window !== 'undefined' && window.musicAuth) ? window.musicAuth : null;
        const reqInit = {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: makeTimeoutSignal(API_TIMEOUT_MS),
        };
        let response;
        if (musicAuth && typeof musicAuth.fetchWithAuth === 'function') {
          response = await musicAuth.fetchWithAuth(endpoint, reqInit, {
            createSignal: () => makeTimeoutSignal(API_TIMEOUT_MS),
          });
        } else {
          const token = (typeof window !== 'undefined' && window.cloudLibrary?.session?.access_token) || null;
          if (typeof token === 'string' && token.trim()) {
            reqInit.headers.Authorization = `Bearer ${token.trim()}`;
          }
          response = await fetch(endpoint, reqInit);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json().catch(() => null);
        const songs = filterDislikedSongs(normalizeSongs(data && data.songs));
        if (songs.length > 0) {
          const result = songs.slice(0, limit);
          if (data && data.degraded) {
            result.degraded = true;
            result.degradationReason = data.degradationReason || null;
          } else {
            playlistCache.set(cacheKey, { songs: result, expiresAt: Date.now() + PLAYLIST_CACHE_TTL_MS });
          }
          return result;
        }
      } catch (_) {
        // Offline/static hosting fallback (e.g. Vercel static, timeout, server error)
      }
      const rawFallback = await generateClientFallback(type, {
        ...options,
        userId,
        songId: seedSongId,
        artist: seedArtist,
        limit,
        language: lang,
        dislikedSongIds: payload.dislikedSongIds,
        excludedSongIds: payload.excludedSongIds,
      });
      const fallbackSongs = filterDislikedSongs(rawFallback).slice(0, limit);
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
    fetchPlaylist,
    clearPlaylistCache,
    filterDislikedSongs,
    toAppSong,
    toApiSong,
    normalizeLimit,
    _internal: {
      ANON_USER_KEY,
      DEFAULT_LIMIT,
      MIN_LIMIT,
      MAX_LIMIT,
      MAX_ID_LIST,
      MAX_SESSION_HISTORY,
      API_TIMEOUT_MS,
      PLAYLIST_CACHE_TTL_MS,
      flushLocalEvents,
      generateClientFallback,
    },
  };
}());
