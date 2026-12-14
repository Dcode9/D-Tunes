const { deduplicateSongs } = require('./deduplication');

const DEFAULT_API_ENDPOINTS = [
  'https://jiosaavn-api-taupe-phi.vercel.app/api',
  'https://saavn.dev/api',
  'https://jiosaavn-api-privatecvc2.vercel.app/api',
];

const DEFAULT_CB_FAILURE_THRESHOLD = 2;
const DEFAULT_CB_COOLDOWN_MS = 60 * 1000;
const DEFAULT_REFRESH_COOLDOWN_MS = 15 * 1000;

function normalizeEndpointUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return trimmed;
  } catch {
    return null;
  }
}

function getConfiguredEndpoints() {
  const envRaw = process.env.JIOSAAVN_API_ENDPOINTS;
  if (typeof envRaw === 'string' && envRaw.trim().length > 0) {
    const seen = new Set();
    const parsed = [];
    for (const part of envRaw.split(/[\s,]+/)) {
      const normalized = normalizeEndpointUrl(part);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        parsed.push(normalized);
      }
    }
    if (parsed.length > 0) return parsed;
  }
  return [...DEFAULT_API_ENDPOINTS];
}

const API_ENDPOINTS = getConfiguredEndpoints();

const MAX_CACHE_ENTRIES = 500;
const TTL = {
  SEARCH_SONGS: 5 * 60 * 1000,
  SEARCH_ALBUMS: 5 * 60 * 1000,
  SEARCH_ARTISTS: 5 * 60 * 1000,
  GET_SONG: 5 * 60 * 1000,
  SONG_SUGGESTIONS: 5 * 60 * 1000,
  ALBUM_DETAILS: 10 * 60 * 1000,
  ARTIST_DETAILS: 10 * 60 * 1000,
  PLAYLIST_DETAILS: 15 * 60 * 1000,
  ARTIST_TOP_SONGS: 5 * 60 * 1000,
  TRENDING: 30 * 60 * 1000,
};

const responseCache = new Map();
const inflight = new Map();
const inflightRefresh = new Map();
const endpointHealth = new Map();
const lastEndpointByKey = new Map();
const lastRefreshAtByKey = new Map();

function getRefreshCooldownMs(override) {
  if (Number.isFinite(override) && override >= 0) return override;
  const raw = process.env.JIOSAAVN_REFRESH_COOLDOWN_MS;
  if (raw !== undefined && String(raw).trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return DEFAULT_REFRESH_COOLDOWN_MS;
}

function getCircuitBreakerConfig(overrides = {}) {
  const envThreshold = Number(process.env.JIOSAAVN_CB_FAILURE_THRESHOLD);
  const envCooldown = Number(process.env.JIOSAAVN_CB_COOLDOWN_MS);
  const failureThreshold = Number.isFinite(overrides.failureThreshold) && overrides.failureThreshold > 0
    ? overrides.failureThreshold
    : (Number.isFinite(envThreshold) && envThreshold > 0 ? envThreshold : DEFAULT_CB_FAILURE_THRESHOLD);
  const cooldownMs = Number.isFinite(overrides.cooldownMs) && overrides.cooldownMs > 0
    ? overrides.cooldownMs
    : (Number.isFinite(envCooldown) && envCooldown > 0 ? envCooldown : DEFAULT_CB_COOLDOWN_MS);
  return { failureThreshold, cooldownMs };
}

function getEndpointHealthEntry(endpoint) {
  let entry = endpointHealth.get(endpoint);
  if (!entry) {
    entry = {
      consecutiveFailures: 0,
      cooldownUntil: 0,
      lastError: null,
      lastFailureAt: null,
      lastSuccessAt: null,
    };
    endpointHealth.set(endpoint, entry);
  }
  return entry;
}

function isEndpointInCooldown(endpoint, nowMs) {
  const entry = endpointHealth.get(endpoint);
  return Boolean(entry && entry.cooldownUntil > nowMs);
}

function recordEndpointSuccess(endpoint, nowMs) {
  const entry = getEndpointHealthEntry(endpoint);
  entry.consecutiveFailures = 0;
  entry.cooldownUntil = 0;
  entry.lastError = null;
  entry.lastSuccessAt = nowMs;
}

function recordEndpointFailure(endpoint, error, nowMs, { failureThreshold, cooldownMs }) {
  const entry = getEndpointHealthEntry(endpoint);
  entry.consecutiveFailures += 1;
  entry.lastFailureAt = nowMs;
  entry.lastError = error ? String(error.message || error) : 'Unknown error';
  if (entry.consecutiveFailures >= failureThreshold) {
    entry.cooldownUntil = nowMs + cooldownMs;
  }
}

function getCircuitBreakerState(nowFn = Date.now) {
  const nowMs = nowFn();
  const snapshot = {};
  for (const [endpoint, entry] of endpointHealth.entries()) {
    snapshot[endpoint] = {
      ...entry,
      isOpen: entry.cooldownUntil > nowMs,
    };
  }
  return snapshot;
}

function resetCircuitBreaker() {
  endpointHealth.clear();
}

function getCached(key, nowMs = Date.now()) {
  const entry = responseCache.get(key);
  if (!entry) return { hit: false, value: undefined };
  if (nowMs >= entry.expiresAt) {
    responseCache.delete(key);
    return { hit: false, value: undefined };
  }
  responseCache.delete(key);
  responseCache.set(key, entry);
  return { hit: true, value: entry.value };
}

function setCached(key, value, ttlMs, nowMs = Date.now()) {
  if (responseCache.has(key)) {
    responseCache.delete(key);
  } else if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { value, expiresAt: nowMs + ttlMs });
}

function setLastEndpoint(key, endpoint) {
  if (!key || !endpoint) return;
  if (lastEndpointByKey.has(key)) {
    lastEndpointByKey.delete(key);
  } else if (lastEndpointByKey.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = lastEndpointByKey.keys().next().value;
    if (oldestKey !== undefined) lastEndpointByKey.delete(oldestKey);
  }
  lastEndpointByKey.set(key, endpoint);
}

function setLastRefreshAt(key, timestamp) {
  if (!key || !Number.isFinite(timestamp)) return;
  if (lastRefreshAtByKey.has(key)) {
    lastRefreshAtByKey.delete(key);
  } else if (lastRefreshAtByKey.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = lastRefreshAtByKey.keys().next().value;
    if (oldestKey !== undefined) lastRefreshAtByKey.delete(oldestKey);
  }
  lastRefreshAtByKey.set(key, timestamp);
}

function clearCache() {
  responseCache.clear();
  inflight.clear();
  inflightRefresh.clear();
  lastEndpointByKey.clear();
  lastRefreshAtByKey.clear();
}

function withCacheAndCoalescing(
  key,
  ttlMs,
  fetcher,
  { bypassCache = false, now = Date.now, refreshCooldownMs } = {}
) {
  const nowMs = now();
  if (!bypassCache) {
    const cached = getCached(key, nowMs);
    if (cached.hit) return Promise.resolve(cached.value);
    if (inflight.has(key)) return inflight.get(key);
  } else {
    if (inflightRefresh.has(key)) return inflightRefresh.get(key);
    const cooldownMs = getRefreshCooldownMs(refreshCooldownMs);
    const lastRefreshAt = lastRefreshAtByKey.get(key);
    if (cooldownMs > 0 && lastRefreshAt !== undefined && (nowMs - lastRefreshAt) < cooldownMs) {
      const cached = getCached(key, nowMs);
      if (cached.hit) return Promise.resolve(cached.value);
    }
  }

  const activeMap = bypassCache ? inflightRefresh : inflight;
  const promise = Promise.resolve()
    .then(fetcher)
    .then((value) => {
      const completedAt = now();
      setCached(key, value, ttlMs, completedAt);
      if (bypassCache) {
        setLastRefreshAt(key, completedAt);
      }
      return value;
    })
    .finally(() => {
      if (activeMap.get(key) === promise) {
        activeMap.delete(key);
      }
    });

  activeMap.set(key, promise);
  return promise;
}

function decodeHtml(value = '') {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function bestImage(image = []) {
  if (!Array.isArray(image)) return '';
  return image[2]?.url || image[1]?.url || image[0]?.url || '';
}

function bestDownloadUrl(downloadUrl = []) {
  if (!Array.isArray(downloadUrl) || downloadUrl.length === 0) return '';
  return downloadUrl[downloadUrl.length - 1]?.url || '';
}

function normalizeSong(song = {}) {
  const primaryArtists = song.artists?.primary?.map((artist) => artist.name).join(', ') || song.primaryArtists || song.primary_artists || '';
  const featuredArtists = song.artists?.featured?.map((artist) => artist.name).join(', ') || song.featuredArtists || song.featured_artists || '';
  return {
    saavn_id: String(song.id || song.saavn_id || ''),
    id: String(song.id || song.saavn_id || ''),
    title: decodeHtml(song.name || song.title || 'Unknown'),
    name: decodeHtml(song.name || song.title || 'Unknown'),
    primary_artists: decodeHtml(primaryArtists || 'Unknown Artist'),
    primaryArtists: decodeHtml(primaryArtists || 'Unknown Artist'),
    artist: decodeHtml(primaryArtists || 'Unknown Artist'),
    featured_artists: decodeHtml(featuredArtists),
    album: decodeHtml(song.album?.name || song.album || ''),
    language: song.language || '',
    year: Number(song.year || 0) || null,
    image_url: bestImage(song.image) || song.image_url || song.img || '',
    img: bestImage(song.image) || song.image_url || song.img || '',
    duration_seconds: Number(song.duration || song.duration_seconds || 0) || null,
    duration: Number(song.duration || song.duration_seconds || 0) || 0,
    play_url: bestDownloadUrl(song.downloadUrl) || song.play_url || song.url || '',
    url: bestDownloadUrl(song.downloadUrl) || song.play_url || song.url || '',
    raw_metadata_json: song,
    source: 'jiosaavn',
  };
}

function buildAttemptOrder(activeEndpoints, nowMs, deprioritizeEndpoints = []) {
  const deprioritizedSet = new Set(deprioritizeEndpoints.filter(Boolean));
  const healthyPreferred = [];
  const healthyDeprioritized = [];
  const cooledDown = [];

  for (const endpoint of activeEndpoints) {
    if (isEndpointInCooldown(endpoint, nowMs)) {
      cooledDown.push(endpoint);
    } else if (deprioritizedSet.has(endpoint)) {
      healthyDeprioritized.push(endpoint);
    } else {
      healthyPreferred.push(endpoint);
    }
  }

  const eligible = [...healthyPreferred, ...healthyDeprioritized];
  if (eligible.length > 0) {
    return eligible;
  }

  // All mirrors are in cooldown: probe the mirror whose cooldown expires soonest.
  cooledDown.sort((a, b) => {
    const aUntil = endpointHealth.get(a)?.cooldownUntil || 0;
    const bUntil = endpointHealth.get(b)?.cooldownUntil || 0;
    return aUntil - bUntil;
  });
  return cooledDown;
}

async function fetchJsonWithMeta(path, options = {}) {
  const {
    endpoints,
    timeout = 6000,
    deprioritizeEndpoints = [],
    now = Date.now,
    failureThreshold,
    cooldownMs,
    fetchImpl = fetch,
  } = options;

  if (typeof path === 'string' && path.startsWith('http')) {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeout)
      : undefined;
    const response = await fetchImpl(path, { signal });
    if (!response.ok) throw new Error(`JioSaavn HTTP ${response.status}`);
    const json = await response.json();
    if (json && json.success === false) throw new Error(json.message || 'JioSaavn request failed');
    return { data: json, endpoint: path };
  }

  const rawEndpoints = Array.isArray(endpoints) && endpoints.length > 0
    ? endpoints
    : getConfiguredEndpoints();
  const activeEndpoints = rawEndpoints.map(normalizeEndpointUrl).filter(Boolean);
  if (activeEndpoints.length === 0) {
    throw new Error('No valid JioSaavn upstream endpoints configured');
  }

  const cbConfig = getCircuitBreakerConfig({ failureThreshold, cooldownMs });
  const nowMs = now();
  const attemptOrder = buildAttemptOrder(activeEndpoints, nowMs, deprioritizeEndpoints);

  let lastError = new Error('All JioSaavn upstream mirrors failed');
  for (const base of attemptOrder) {
    const url = `${base}${path}`;
    try {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeout)
        : undefined;
      const response = await fetchImpl(url, { signal });
      if (!response.ok) throw new Error(`JioSaavn HTTP ${response.status}`);
      const json = await response.json();
      if (json && json.success === false) throw new Error(json.message || 'JioSaavn request failed');
      recordEndpointSuccess(base, now());
      return { data: json, endpoint: base };
    } catch (error) {
      lastError = error;
      recordEndpointFailure(base, error, now(), cbConfig);
    }
  }
  throw lastError;
}

async function fetchJson(path, options = {}) {
  const result = await fetchJsonWithMeta(path, options);
  return result.data;
}

async function fetchRawCatalog(apiPath, {
  cacheKey,
  ttlMs = TTL.SEARCH_SONGS,
  refresh = false,
  preferAlternateForKey = null,
  timeout = 6000,
  endpoints,
  now,
  refreshCooldownMs,
  fetchImpl,
} = {}) {
  const altKey = preferAlternateForKey || cacheKey;
  const previousEndpoint = refresh && altKey ? lastEndpointByKey.get(altKey) : null;
  const deprioritizeEndpoints = previousEndpoint ? [previousEndpoint] : [];

  return withCacheAndCoalescing(
    cacheKey,
    ttlMs,
    async () => {
      const { data, endpoint } = await fetchJsonWithMeta(apiPath, {
        timeout,
        deprioritizeEndpoints,
        endpoints,
        now,
        fetchImpl,
      });
      if (altKey && endpoint) {
        setLastEndpoint(altKey, endpoint);
      }
      return data;
    },
    { bypassCache: Boolean(refresh), now, refreshCooldownMs }
  );
}

async function proxySearchSongs(query, limit = 20, options = {}) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const normalizedQ = String(query || '').trim();
  const key = `raw:search:songs:${normalizedQ.toLowerCase()}:${safeLimit}`;
  return fetchRawCatalog(`/search/songs?query=${encodeURIComponent(normalizedQ)}&limit=${safeLimit}`, {
    ...options,
    cacheKey: key,
    ttlMs: TTL.SEARCH_SONGS,
  });
}

async function proxySearchAlbums(query, limit = 8, options = {}) {
  const safeLimit = Math.max(1, Math.min(30, Number(limit) || 8));
  const normalizedQ = String(query || '').trim();
  const key = `raw:search:albums:${normalizedQ.toLowerCase()}:${safeLimit}`;
  return fetchRawCatalog(`/search/albums?query=${encodeURIComponent(normalizedQ)}&limit=${safeLimit}`, {
    ...options,
    cacheKey: key,
    ttlMs: TTL.SEARCH_ALBUMS,
  });
}

async function proxySearchArtists(query, limit = 8, options = {}) {
  const safeLimit = Math.max(1, Math.min(30, Number(limit) || 8));
  const normalizedQ = String(query || '').trim();
  const key = `raw:search:artists:${normalizedQ.toLowerCase()}:${safeLimit}`;
  return fetchRawCatalog(`/search/artists?query=${encodeURIComponent(normalizedQ)}&limit=${safeLimit}`, {
    ...options,
    cacheKey: key,
    ttlMs: TTL.SEARCH_ARTISTS,
  });
}

async function proxySongDetails(saavnId, { refresh = false, ...options } = {}) {
  const safeId = String(saavnId || '').trim();
  const key = `raw:song:${safeId}`;
  return fetchRawCatalog(`/songs/${encodeURIComponent(safeId)}`, {
    ...options,
    cacheKey: key,
    preferAlternateForKey: key,
    ttlMs: TTL.GET_SONG,
    refresh,
  });
}

async function proxySongSuggestions(saavnId, limit = 20, options = {}) {
  const safeId = String(saavnId || '').trim();
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const key = `raw:suggestions:${safeId}:${safeLimit}`;
  return fetchRawCatalog(`/songs/${encodeURIComponent(safeId)}/suggestions?limit=${safeLimit}`, {
    ...options,
    cacheKey: key,
    ttlMs: TTL.SONG_SUGGESTIONS,
  });
}

async function proxyAlbumDetails(albumId, options = {}) {
  const safeId = String(albumId || '').trim();
  const key = `raw:album:${safeId}`;
  return fetchRawCatalog(`/albums?id=${encodeURIComponent(safeId)}`, {
    ...options,
    cacheKey: key,
    ttlMs: TTL.ALBUM_DETAILS,
  });
}

async function proxyArtistDetails(artistId, { songCount, ...options } = {}) {
  const safeId = String(artistId || '').trim();
  const countParam = Number.isFinite(Number(songCount)) && Number(songCount) > 0
    ? `&songCount=${Math.min(50, Math.round(Number(songCount)))}`
    : '';
  const key = `raw:artist:${safeId}:${countParam}`;
  return fetchRawCatalog(`/artists?id=${encodeURIComponent(safeId)}${countParam}`, {
    ...options,
    cacheKey: key,
    ttlMs: TTL.ARTIST_DETAILS,
  });
}

async function proxyPlaylistDetails(playlistId, options = {}) {
  const safeId = String(playlistId || '').trim();
  const key = `raw:playlist:${safeId}`;
  return fetchRawCatalog(`/playlists?id=${encodeURIComponent(safeId)}`, {
    ...options,
    cacheKey: key,
    ttlMs: TTL.PLAYLIST_DETAILS,
  });
}

async function searchSongs(query, limit = 25) {
  const key = `search:${String(query || '').trim().toLowerCase()}:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.SEARCH_SONGS, async () => {
      const fetchCount = limit <= 3 ? Math.max(limit * 2, 5) : Math.min(limit * 2, 30);
      const data = await fetchJson(`/search/songs?query=${encodeURIComponent(query)}&limit=${fetchCount}`);
      const rawList = (data.data?.results || []).map(normalizeSong).filter((song) => song.saavn_id);
      return deduplicateSongs(rawList).slice(0, limit);
    });
  } catch (error) {
    return [];
  }
}

async function getSong(saavnId, { refresh = false } = {}) {
  const safeId = String(saavnId || '').trim();
  const key = `song:${safeId}`;
  try {
    return await withCacheAndCoalescing(key, TTL.GET_SONG, async () => {
      const previousEndpoint = refresh ? lastEndpointByKey.get(key) : null;
      const { data, endpoint } = await fetchJsonWithMeta(`/songs/${encodeURIComponent(safeId)}`, {
        deprioritizeEndpoints: previousEndpoint ? [previousEndpoint] : [],
      });
      if (endpoint) setLastEndpoint(key, endpoint);
      const raw = Array.isArray(data.data) ? data.data[0] : data.data;
      return raw ? normalizeSong(raw) : null;
    }, { bypassCache: Boolean(refresh) });
  } catch (error) {
    return null;
  }
}

async function getSongSuggestions(saavnId, limit = 20) {
  const key = `suggestions:${String(saavnId || '').trim()}:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.SONG_SUGGESTIONS, async () => {
      const data = await fetchJson(`/songs/${encodeURIComponent(saavnId)}/suggestions`);
      const list = Array.isArray(data.data) ? data.data : (data.data?.results || []);
      const normalized = list.map(normalizeSong).filter((s) => s.saavn_id && s.saavn_id !== String(saavnId));
      return deduplicateSongs(normalized).slice(0, limit);
    });
  } catch (error) {
    return [];
  }
}

async function getArtistTopSongs(artistName, limit = 20) {
  const key = `artist:${String(artistName || '').trim().toLowerCase()}:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.ARTIST_TOP_SONGS, async () => {
      // First try searching artist to get artistId
      const artistSearch = await fetchJson(`/search/artists?query=${encodeURIComponent(artistName)}&limit=1`).catch(() => null);
      const artistId = artistSearch?.data?.results?.[0]?.id;
      if (artistId) {
        const artistData = await fetchJson(`/artists?id=${encodeURIComponent(artistId)}&songCount=${limit * 2}`).catch(() => null);
        if (artistData?.data?.topSongs?.length) {
          const songs = artistData.data.topSongs.map(normalizeSong).filter((s) => s.saavn_id);
          return deduplicateSongs(songs).slice(0, limit);
        }
      }
      // Fallback to song search by artist name
      return await searchSongs(`${artistName} top hits`, limit);
    });
  } catch (error) {
    return [];
  }
}

async function getTrending(limit = 25) {
  const key = `trending:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.TRENDING, async () => {
      const trendingPlaylists = ['47599074', '1297282877', '1261305331', '158221835'];
      const allSongs = [];

      const playlistResults = await Promise.allSettled(
        trendingPlaylists.map((plId) => fetchJson(`/playlists?id=${plId}`))
      );
      for (const settled of playlistResults) {
        if (settled.status !== 'fulfilled') continue;
        const songs = (settled.value.data?.songs || []).map(normalizeSong).filter((song) => song.saavn_id);
        allSongs.push(...songs);
      }

      if (allSongs.length < limit) {
        const fallbackQueries = ['Top Bollywood Hits 2026', 'Global Top Hits', 'Viral Songs 2026', 'Trending Pop'];
        const fallbackResults = await Promise.allSettled(
          fallbackQueries.map((q) => searchSongs(q, 15))
        );
        for (const settled of fallbackResults) {
          if (settled.status !== 'fulfilled') continue;
          allSongs.push(...settled.value);
        }
      }

      return deduplicateSongs(allSongs).slice(0, limit);
    });
  } catch (error) {
    return [];
  }
}

module.exports = {
  DEFAULT_API_ENDPOINTS,
  API_ENDPOINTS,
  getConfiguredEndpoints,
  getCircuitBreakerState,
  resetCircuitBreaker,
  fetchJson,
  fetchJsonWithMeta,
  fetchRawCatalog,
  proxySearchSongs,
  proxySearchAlbums,
  proxySearchArtists,
  proxySongDetails,
  proxySongSuggestions,
  proxyAlbumDetails,
  proxyArtistDetails,
  proxyPlaylistDetails,
  normalizeSong,
  searchSongs,
  getSong,
  getSongSuggestions,
  getArtistTopSongs,
  getTrending,
  clearCache,
};
