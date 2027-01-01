const { deduplicateSongs } = require('./deduplication');
const {
  TRENDING_PLAYLIST_SOURCES,
  getDailyDateKey,
  isSupabaseTrendingConfigured,
  readTrendingSnapshots,
  claimTrendingRefreshLease,
  persistTrendingSnapshot,
  getCachedDailyTrending,
  setCachedDailyTrending,
  startBackgroundTrendingRefresh,
  fetchAppleMusicIndiaBucket,
  curateDailyTrending,
  clearTrendingCache,
} = require('./trendingService');

const DEFAULT_TRENDING_COMPUTE_BUDGET_MS = 8500;
const DEFAULT_TRENDING_BACKGROUND_BUDGET_MS = 12000;

const DEFAULT_MIRRORS = [
  { url: 'https://jiosaavn-api-taupe-phi.vercel.app/api', adapter: 'v2' },
  { url: 'https://jiosaavn-api-privatecvc2.vercel.app', adapter: 'v1' },
];

const DEFAULT_API_ENDPOINTS = DEFAULT_MIRRORS.map((mirror) => mirror.url);

const DEFAULT_ADAPTER_BY_URL = new Map(
  DEFAULT_MIRRORS.map((mirror) => [mirror.url, mirror.adapter])
);

const DEFAULT_CB_FAILURE_THRESHOLD = 2;
const DEFAULT_CB_COOLDOWN_MS = 60 * 1000;
const DEFAULT_REFRESH_COOLDOWN_MS = 15 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5500;
const DEFAULT_HEDGE_DELAY_MS = 1200;
const DEFAULT_CB_PERMANENT_COOLDOWN_MULTIPLIER = 5;
const DEFAULT_PER_MIRROR_TIMEOUT_MS = 2500;

const WEBPAGE_HOST_RE = /(?:^|\.)jiosaavn\.com$/i;
const WEBPAGE_PATH_RE = /^\/(?:song|album|artist|featured|s\/playlist)\//i;

function createAbortError(reason, code = 'CLIENT_ABORTED') {
  if (reason instanceof Error && reason.name === 'AbortError') {
    if (code && !reason.code) reason.code = code;
    return reason;
  }
  const message = reason instanceof Error
    ? reason.message
    : (typeof reason === 'string' && reason ? reason : 'Request aborted');
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = code;
  return err;
}

function createTimeoutError(timeoutMs) {
  const err = new Error(`JioSaavn upstream deadline (${timeoutMs}ms) exceeded`);
  err.name = 'TimeoutError';
  err.code = 'UPSTREAM_TIMEOUT';
  return err;
}

function isBenignCancellation(error) {
  return Boolean(
    error &&
    (error.code === 'HEDGE_CANCELLED' || error.code === 'CLIENT_ABORTED')
  );
}

function normalizeEndpointUrl(raw) {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  const prefixMatch = cleaned.match(/^(v1|v2):(.+)$/i);
  if (prefixMatch) {
    cleaned = prefixMatch[2].trim();
  }
  const trimmed = cleaned.replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return trimmed;
  } catch {
    return null;
  }
}

function normalizeAdapterName(raw) {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  return lower === 'v1' || lower === 'v2' ? lower : null;
}

function inferAdapterForUrl(url) {
  if (DEFAULT_ADAPTER_BY_URL.has(url)) {
    return DEFAULT_ADAPTER_BY_URL.get(url);
  }
  return 'v2';
}

function parseMirrorSpec(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && typeof raw.url === 'string') {
    const url = normalizeEndpointUrl(raw.url);
    if (!url) return null;
    const adapter = normalizeAdapterName(raw.adapter) || inferAdapterForUrl(url);
    return { url, adapter };
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const prefixMatch = trimmed.match(/^(v1|v2):(.+)$/i);
  if (prefixMatch) {
    const adapter = prefixMatch[1].toLowerCase();
    const url = normalizeEndpointUrl(prefixMatch[2]);
    if (!url) return null;
    return { url, adapter };
  }
  const url = normalizeEndpointUrl(trimmed);
  if (!url) return null;
  return { url, adapter: inferAdapterForUrl(url) };
}

function getConfiguredMirrors() {
  const envRaw = process.env.JIOSAAVN_API_ENDPOINTS;
  if (typeof envRaw === 'string' && envRaw.trim().length > 0) {
    const seen = new Set();
    const parsed = [];
    for (const part of envRaw.split(/[\s,]+/)) {
      const mirror = parseMirrorSpec(part);
      if (mirror && !seen.has(mirror.url)) {
        seen.add(mirror.url);
        parsed.push(mirror);
      }
    }
    if (parsed.length > 0) return parsed;
  }
  return DEFAULT_MIRRORS.map((mirror) => ({ ...mirror }));
}

function getConfiguredEndpoints() {
  return getConfiguredMirrors().map((mirror) => mirror.url);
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
  TRENDING: 24 * 60 * 60 * 1000,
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

function createUpstreamError(message, { code, status, failureType } = {}) {
  const err = new Error(message);
  if (code) err.code = code;
  if (status !== undefined) err.status = status;
  if (failureType) err.failureType = failureType;
  return err;
}

function classifyUpstreamError(error) {
  if (!error) return 'transient';
  if (error.failureType === 'permanent' || error.failureType === 'transient') {
    return error.failureType;
  }
  const code = String(error.code || error.cause?.code || '').toUpperCase();
  if (code === 'ENOTFOUND' || code === 'EAI_NONAME' || code === 'INVALID_SCHEMA') {
    return 'permanent';
  }
  const status = Number(error.status);
  if (status === 404 || status === 410) {
    return 'permanent';
  }
  const msg = String(error.message || '');
  if (/\b(ENOTFOUND|EAI_NONAME|getaddrinfo)\b/i.test(msg)) {
    return 'permanent';
  }
  if (/HTTP\s+(404|410)\b/i.test(msg)) {
    return 'permanent';
  }
  return 'transient';
}

function getCircuitBreakerConfig(overrides = {}) {
  const envThreshold = Number(process.env.JIOSAAVN_CB_FAILURE_THRESHOLD);
  const envCooldown = Number(process.env.JIOSAAVN_CB_COOLDOWN_MS);
  const envPermanentCooldown = Number(process.env.JIOSAAVN_CB_PERMANENT_COOLDOWN_MS);
  const failureThreshold = Number.isFinite(overrides.failureThreshold) && overrides.failureThreshold > 0
    ? overrides.failureThreshold
    : (Number.isFinite(envThreshold) && envThreshold > 0 ? envThreshold : DEFAULT_CB_FAILURE_THRESHOLD);
  const cooldownMs = Number.isFinite(overrides.cooldownMs) && overrides.cooldownMs > 0
    ? overrides.cooldownMs
    : (Number.isFinite(envCooldown) && envCooldown > 0 ? envCooldown : DEFAULT_CB_COOLDOWN_MS);
  const permanentCooldownMs = Number.isFinite(overrides.permanentCooldownMs) && overrides.permanentCooldownMs > 0
    ? overrides.permanentCooldownMs
    : (Number.isFinite(envPermanentCooldown) && envPermanentCooldown > 0
      ? envPermanentCooldown
      : cooldownMs * DEFAULT_CB_PERMANENT_COOLDOWN_MULTIPLIER);
  return { failureThreshold, cooldownMs, permanentCooldownMs };
}

function getEndpointHealthEntry(endpoint) {
  let entry = endpointHealth.get(endpoint);
  if (!entry) {
    entry = {
      consecutiveFailures: 0,
      cooldownUntil: 0,
      lastError: null,
      lastErrorType: null,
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
  entry.lastErrorType = null;
  entry.lastSuccessAt = nowMs;
}

function recordEndpointFailure(endpoint, error, nowMs, { failureThreshold, cooldownMs, permanentCooldownMs }) {
  if (isBenignCancellation(error)) return;
  const entry = getEndpointHealthEntry(endpoint);
  const errorType = classifyUpstreamError(error);
  entry.consecutiveFailures += 1;
  entry.lastFailureAt = nowMs;
  entry.lastError = error ? String(error.message || error) : 'Unknown error';
  entry.lastErrorType = errorType;

  if (errorType === 'permanent') {
    const extendedMs = Number.isFinite(permanentCooldownMs) && permanentCooldownMs > 0
      ? permanentCooldownMs
      : cooldownMs * DEFAULT_CB_PERMANENT_COOLDOWN_MULTIPLIER;
    entry.cooldownUntil = nowMs + extendedMs;
  } else if (entry.consecutiveFailures >= failureThreshold) {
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
  clearTrendingCache();
}

function withCacheAndCoalescing(
  key,
  ttlMs,
  fetcher,
  { bypassCache = false, now = Date.now, refreshCooldownMs, inflightKey, signal, shouldCache, detachOnAbort = false } = {}
) {
  if (signal && signal.aborted) {
    return Promise.reject(createAbortError(signal.reason, 'CLIENT_ABORTED'));
  }

  const nowMs = now();
  if (!bypassCache) {
    const cached = getCached(key, nowMs);
    if (cached.hit) return Promise.resolve(cached.value);
  }

  const coalesceKey = inflightKey || (bypassCache ? `${key}:refresh` : key);
  let entry = inflight.get(coalesceKey);

  if (bypassCache && !entry) {
    const cooldownMs = getRefreshCooldownMs(refreshCooldownMs);
    const lastRefreshAt = lastRefreshAtByKey.get(key);
    if (cooldownMs > 0 && lastRefreshAt !== undefined && (nowMs - lastRefreshAt) < cooldownMs) {
      const cached = getCached(key, nowMs);
      if (cached.hit) return Promise.resolve(cached.value);
    }
  }

  if (!entry) {
    const sharedController = new AbortController();
    entry = {
      activeCallers: 0,
      controller: sharedController,
      settled: false,
      promise: null,
    };
    entry.promise = Promise.resolve()
      .then(() => fetcher(sharedController.signal))
      .then((value) => {
        const completedAt = now();
        const cacheable = typeof shouldCache === 'function' ? Boolean(shouldCache(value)) : true;
        if (cacheable) {
          setCached(key, value, ttlMs, completedAt);
        }
        if (bypassCache) {
          setLastRefreshAt(key, completedAt);
        }
        return value;
      })
      .finally(() => {
        entry.settled = true;
        if (inflight.get(coalesceKey) === entry) {
          inflight.delete(coalesceKey);
        }
      });
    // Prevent unhandled rejections if all callers abort before the shared promise settles.
    entry.promise.catch(() => {});
    inflight.set(coalesceKey, entry);
  }

  entry.activeCallers += 1;

  if (!signal) {
    return entry.promise.finally(() => {
      entry.activeCallers = Math.max(0, entry.activeCallers - 1);
    });
  }

  return new Promise((resolve, reject) => {
    let callerDone = false;

    const detachCaller = () => {
      if (callerDone) return;
      callerDone = true;
      signal.removeEventListener('abort', onCallerAbort);
      entry.activeCallers = Math.max(0, entry.activeCallers - 1);
    };

    const onCallerAbort = () => {
      detachCaller();
      const abortErr = createAbortError(signal.reason, 'CLIENT_ABORTED');
      if (!detachOnAbort && entry.activeCallers === 0 && !entry.settled) {
        if (inflight.get(coalesceKey) === entry) {
          inflight.delete(coalesceKey);
        }
        entry.controller.abort(abortErr);
      }
      reject(abortErr);
    };

    if (signal.aborted) {
      onCallerAbort();
      return;
    }

    signal.addEventListener('abort', onCallerAbort, { once: true });

    entry.promise.then(
      (value) => {
        if (callerDone) return;
        detachCaller();
        resolve(value);
      },
      (err) => {
        if (callerDone) return;
        detachCaller();
        reject(err);
      }
    );
  });
}

function decodeHtml(value = '') {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function isPlayableAudioUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/catalog/stream-proxy')) return true;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (WEBPAGE_HOST_RE.test(parsed.hostname)) return false;
  if (WEBPAGE_PATH_RE.test(parsed.pathname)) return false;
  return true;
}

function extractMediaUrl(item) {
  if (!item || typeof item !== 'object') return '';
  const candidate = item.url || item.link || '';
  return typeof candidate === 'string' ? candidate.trim() : '';
}

const UNSAFE_IMAGE_URL_CHARS = /["'<>()\\\s\x00-\x1f\x7f]/;

function sanitizeSaavnImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  let url = rawUrl.trim();
  if (!url || UNSAFE_IMAGE_URL_CHARS.test(url)) return '';
  if (url.startsWith('http://')) {
    url = 'https://' + url.slice(7);
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:') {
      parsed.protocol = 'https:';
    }
    if (parsed.protocol !== 'https:' || !parsed.hostname) return '';
    if (UNSAFE_IMAGE_URL_CHARS.test(parsed.href)) return '';
    return parsed.href;
  } catch {
    return '';
  }
}

function bestImage(image = []) {
  if (!Array.isArray(image)) return '';
  return (
    sanitizeSaavnImageUrl(extractMediaUrl(image[2])) ||
    sanitizeSaavnImageUrl(extractMediaUrl(image[1])) ||
    sanitizeSaavnImageUrl(extractMediaUrl(image[0])) ||
    ''
  );
}

function bestDownloadUrl(downloadUrl = []) {
  if (!Array.isArray(downloadUrl) || downloadUrl.length === 0) return '';
  for (let i = downloadUrl.length - 1; i >= 0; i -= 1) {
    const candidate = extractMediaUrl(downloadUrl[i]);
    if (isPlayableAudioUrl(candidate)) return candidate;
  }
  return '';
}

function normalizeImageList(image) {
  if (!Array.isArray(image)) return image;
  return image
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const url = sanitizeSaavnImageUrl(extractMediaUrl(item));
      if (!url) return null;
      return {
        quality: item.quality || '',
        url,
      };
    })
    .filter(Boolean);
}

function normalizeDownloadUrlList(downloadUrl) {
  if (!Array.isArray(downloadUrl)) return downloadUrl;
  return downloadUrl
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const url = extractMediaUrl(item);
      if (!isPlayableAudioUrl(url)) return null;
      return {
        quality: item.quality || '',
        url,
      };
    })
    .filter(Boolean);
}

function buildArtistList(rawArtists, rawIds = '', role = 'primary_artists') {
  if (Array.isArray(rawArtists)) {
    return rawArtists
      .map((artist) => {
        if (typeof artist === 'string') {
          const name = artist.trim();
          return name ? { id: '', name, role } : null;
        }
        if (artist && typeof artist === 'object' && artist.name) {
          return {
            ...artist,
            id: String(artist.id || ''),
            name: String(artist.name),
            role: artist.role || role,
            image: Array.isArray(artist.image) ? normalizeImageList(artist.image) : artist.image,
          };
        }
        return null;
      })
      .filter(Boolean);
  }
  if (typeof rawArtists === 'string' && rawArtists.trim()) {
    const names = rawArtists.split(',').map((s) => s.trim()).filter(Boolean);
    const ids = typeof rawIds === 'string' ? rawIds.split(',').map((s) => s.trim()) : [];
    return names.map((name, idx) => ({
      id: ids[idx] || '',
      name,
      role,
    }));
  }
  return [];
}

function normalizeCanonicalSong(song) {
  if (!song || typeof song !== 'object') return song;
  const out = { ...song };

  if (Array.isArray(song.image)) {
    out.image = normalizeImageList(song.image);
  }
  if (Array.isArray(song.downloadUrl)) {
    out.downloadUrl = normalizeDownloadUrlList(song.downloadUrl);
  }
  if (song.duration !== undefined && song.duration !== null && song.duration !== '') {
    const numDuration = Number(song.duration);
    if (Number.isFinite(numDuration)) out.duration = numDuration;
  }

  if (!song.artists || typeof song.artists !== 'object' || !Array.isArray(song.artists.primary)) {
    const primary = buildArtistList(song.primaryArtists, song.primaryArtistsId, 'primary_artists');
    const featured = buildArtistList(song.featuredArtists, song.featuredArtistsId, 'featured_artists');
    if (primary.length > 0 || featured.length > 0) {
      out.artists = {
        primary,
        featured,
        all: [...primary, ...featured],
      };
    }
  } else {
    out.artists = {
      ...song.artists,
      primary: buildArtistList(song.artists.primary, '', 'primary_artists'),
      featured: buildArtistList(song.artists.featured || [], '', 'featured_artists'),
    };
  }

  return out;
}

function normalizeCanonicalEntity(entity) {
  if (!entity || typeof entity !== 'object') return entity;
  const out = { ...entity };
  if (Array.isArray(entity.image)) {
    out.image = normalizeImageList(entity.image);
  }
  if (Array.isArray(entity.songs)) {
    out.songs = entity.songs.map(normalizeCanonicalSong);
  }
  if (Array.isArray(entity.topSongs)) {
    out.topSongs = entity.topSongs.map(normalizeCanonicalSong);
  }
  if (Array.isArray(entity.topAlbums)) {
    out.topAlbums = entity.topAlbums.map(normalizeCanonicalEntity);
  }
  if (Array.isArray(entity.singles)) {
    out.singles = entity.singles.map(normalizeCanonicalEntity);
  }
  if (Array.isArray(entity.similarArtists)) {
    out.similarArtists = entity.similarArtists.map(normalizeCanonicalEntity);
  }
  if (Array.isArray(entity.results)) {
    out.results = entity.results.map((item) => {
      if (item && typeof item === 'object' && ('downloadUrl' in item || 'primaryArtists' in item || item.type === 'song')) {
        return normalizeCanonicalSong(item);
      }
      return normalizeCanonicalEntity(item);
    });
  }
  return out;
}

function normalizeUpstreamEnvelope(json, adapterName, operation) {
  if (!json || typeof json !== 'object') {
    throw createUpstreamError('JioSaavn invalid JSON payload', {
      code: 'INVALID_SCHEMA',
      failureType: 'permanent',
    });
  }

  if (json.success === false) {
    throw createUpstreamError(json.message || 'JioSaavn request failed');
  }
  if (typeof json.status === 'string' && json.status.toUpperCase() !== 'SUCCESS') {
    const msg = typeof json.message === 'string' ? json.message : 'JioSaavn v1 request failed';
    throw createUpstreamError(msg);
  }

  const isV1Shape = adapterName === 'v1' || (json.success === undefined && typeof json.status === 'string');
  if (!isV1Shape && json.success !== true && json.data === undefined) {
    throw createUpstreamError('JioSaavn response missing success/data envelope', {
      code: 'INVALID_SCHEMA',
      failureType: 'permanent',
    });
  }

  let data = json.data;
  if (Array.isArray(data)) {
    data = data.map(normalizeCanonicalSong);
  } else if (data && typeof data === 'object') {
    if (operation?.type === 'searchSongs' && Array.isArray(data.results)) {
      data = {
        ...data,
        results: data.results.map(normalizeCanonicalSong),
      };
    } else if (operation?.type === 'songSuggestions') {
      if (Array.isArray(data.results)) {
        data = { ...data, results: data.results.map(normalizeCanonicalSong) };
      } else {
        data = normalizeCanonicalEntity(data);
      }
    } else {
      data = normalizeCanonicalEntity(data);
    }
  }

  return {
    success: true,
    data,
  };
}

function songHasStreamMetadataSignals(song) {
  if (!song || typeof song !== 'object') return false;
  return 'downloadUrl' in song || 'url' in song || 'play_url' in song;
}

function validateNormalizedResponse(operation, canonical, { requirePlayableAudio = false } = {}) {
  if (!canonical || canonical.success !== true || canonical.data === undefined || canonical.data === null) {
    throw createUpstreamError('JioSaavn normalized payload missing data', {
      code: 'INVALID_SCHEMA',
      failureType: 'permanent',
    });
  }

  const opType = operation?.type;
  if (opType === 'songDetails') {
    const list = Array.isArray(canonical.data) ? canonical.data : [canonical.data];
    const primary = list[0];
    if (!primary || typeof primary !== 'object' || !primary.id) {
      throw createUpstreamError('JioSaavn song payload missing song id', {
        code: 'INVALID_SCHEMA',
        failureType: 'permanent',
      });
    }
    if (requirePlayableAudio || songHasStreamMetadataSignals(primary)) {
      const streamUrl = bestDownloadUrl(primary.downloadUrl);
      if (!isPlayableAudioUrl(streamUrl)) {
        throw createUpstreamError('JioSaavn song payload missing playable audio stream URL', {
          code: 'INVALID_SCHEMA',
          failureType: 'permanent',
        });
      }
    }
    return canonical;
  }

  if (opType === 'searchSongs') {
    const results = canonical.data?.results;
    if (!Array.isArray(results)) {
      throw createUpstreamError('JioSaavn searchSongs payload missing results array', {
        code: 'INVALID_SCHEMA',
        failureType: 'permanent',
      });
    }
    if (results.length > 0 && (requirePlayableAudio || results.some(songHasStreamMetadataSignals))) {
      const hasAnyPlayable = results.some((song) => isPlayableAudioUrl(bestDownloadUrl(song.downloadUrl)));
      if (!hasAnyPlayable) {
        throw createUpstreamError('JioSaavn searchSongs payload contains no playable audio streams', {
          code: 'INVALID_SCHEMA',
          failureType: 'permanent',
        });
      }
    }
    return canonical;
  }

  if (opType === 'albumDetails' || opType === 'playlistDetails') {
    if (typeof canonical.data !== 'object') {
      throw createUpstreamError(`JioSaavn ${opType} payload invalid`, {
        code: 'INVALID_SCHEMA',
        failureType: 'permanent',
      });
    }
    const songs = canonical.data.songs;
    if (Array.isArray(songs) && songs.length > 0 && (requirePlayableAudio || songs.some(songHasStreamMetadataSignals))) {
      const hasAnyPlayable = songs.some((song) => isPlayableAudioUrl(bestDownloadUrl(song.downloadUrl)));
      if (!hasAnyPlayable) {
        throw createUpstreamError(`JioSaavn ${opType} payload contains no playable audio streams`, {
          code: 'INVALID_SCHEMA',
          failureType: 'permanent',
        });
      }
    }
    return canonical;
  }

  if (opType === 'searchAlbums' || opType === 'searchArtists') {
    if (!Array.isArray(canonical.data?.results)) {
      throw createUpstreamError(`JioSaavn ${opType} payload missing results array`, {
        code: 'INVALID_SCHEMA',
        failureType: 'permanent',
      });
    }
    return canonical;
  }

  return canonical;
}

const ADAPTERS = {
  v2: {
    name: 'v2',
    buildPath(operation, fallbackPath) {
      if (!operation) return fallbackPath;
      switch (operation.type) {
        case 'searchSongs':
          return `/search/songs?query=${encodeURIComponent(operation.query)}&limit=${operation.limit}`;
        case 'searchAlbums':
          return `/search/albums?query=${encodeURIComponent(operation.query)}&limit=${operation.limit}`;
        case 'searchArtists':
          return `/search/artists?query=${encodeURIComponent(operation.query)}&limit=${operation.limit}`;
        case 'songDetails':
          return `/songs/${encodeURIComponent(operation.id)}`;
        case 'songSuggestions':
          return operation.limit
            ? `/songs/${encodeURIComponent(operation.id)}/suggestions?limit=${operation.limit}`
            : `/songs/${encodeURIComponent(operation.id)}/suggestions`;
        case 'albumDetails':
          return `/albums?id=${encodeURIComponent(operation.id)}`;
        case 'artistDetails': {
          const countParam = Number.isFinite(Number(operation.songCount)) && Number(operation.songCount) > 0
            ? `&songCount=${Math.min(50, Math.round(Number(operation.songCount)))}`
            : '';
          return `/artists?id=${encodeURIComponent(operation.id)}${countParam}`;
        }
        case 'playlistDetails':
          return `/playlists?id=${encodeURIComponent(operation.id)}`;
        default:
          return fallbackPath;
      }
    },
    normalizeResponse(json, operation) {
      return normalizeUpstreamEnvelope(json, 'v2', operation);
    },
  },
  v1: {
    name: 'v1',
    buildPath(operation, fallbackPath) {
      if (!operation) return fallbackPath;
      switch (operation.type) {
        case 'searchSongs':
          return `/search/songs?query=${encodeURIComponent(operation.query)}&limit=${operation.limit}`;
        case 'searchAlbums':
          return `/search/albums?query=${encodeURIComponent(operation.query)}&limit=${operation.limit}`;
        case 'searchArtists':
          return `/search/artists?query=${encodeURIComponent(operation.query)}&limit=${operation.limit}`;
        case 'songDetails':
          return `/songs?id=${encodeURIComponent(operation.id)}`;
        case 'songSuggestions':
          // Legacy v1 mirrors do not implement /songs/:id/suggestions.
          return null;
        case 'albumDetails':
          return `/albums?id=${encodeURIComponent(operation.id)}`;
        case 'artistDetails':
          // Legacy v1 mirrors reject songCount with HTTP 400.
          return `/artists?id=${encodeURIComponent(operation.id)}`;
        case 'playlistDetails':
          return `/playlists?id=${encodeURIComponent(operation.id)}`;
        default:
          return fallbackPath;
      }
    },
    normalizeResponse(json, operation) {
      return normalizeUpstreamEnvelope(json, 'v1', operation);
    },
  },
};

function parseOperationFromPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/')) return null;
  let parsed;
  try {
    parsed = new URL(rawPath, 'https://mirror.local');
  } catch {
    return null;
  }
  const pathname = parsed.pathname;
  const sp = parsed.searchParams;

  if (pathname === '/search/songs') {
    return { type: 'searchSongs', query: sp.get('query') || '', limit: Number(sp.get('limit') || 20) };
  }
  if (pathname === '/search/albums') {
    return { type: 'searchAlbums', query: sp.get('query') || '', limit: Number(sp.get('limit') || 8) };
  }
  if (pathname === '/search/artists') {
    return { type: 'searchArtists', query: sp.get('query') || '', limit: Number(sp.get('limit') || 8) };
  }
  const suggestionsMatch = pathname.match(/^\/songs\/([^/]+)\/suggestions$/);
  if (suggestionsMatch) {
    const limitVal = sp.get('limit');
    return {
      type: 'songSuggestions',
      id: decodeURIComponent(suggestionsMatch[1]),
      limit: limitVal ? Number(limitVal) : undefined,
    };
  }
  const songMatch = pathname.match(/^\/songs\/([^/]+)$/);
  if (songMatch) {
    return { type: 'songDetails', id: decodeURIComponent(songMatch[1]) };
  }
  if (pathname === '/songs' && sp.get('id')) {
    return { type: 'songDetails', id: sp.get('id') };
  }
  if (pathname === '/albums' && sp.get('id')) {
    return { type: 'albumDetails', id: sp.get('id') };
  }
  if (pathname === '/artists' && sp.get('id')) {
    return { type: 'artistDetails', id: sp.get('id'), songCount: sp.get('songCount') || undefined };
  }
  if (pathname === '/playlists' && sp.get('id')) {
    return { type: 'playlistDetails', id: sp.get('id') };
  }
  return null;
}

function normalizeSong(song = {}) {
  const primaryArtists = song.artists?.primary?.map((artist) => artist.name).join(', ') || song.primaryArtists || song.primary_artists || '';
  const featuredArtists = song.artists?.featured?.map((artist) => artist.name).join(', ') || song.featuredArtists || song.featured_artists || '';
  const streamUrl = bestDownloadUrl(song.downloadUrl) || (isPlayableAudioUrl(song.play_url) ? song.play_url : '');
  const imageUrl = bestImage(song.image) || song.image_url || song.img || '';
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
    image_url: imageUrl,
    img: imageUrl,
    duration_seconds: Number(song.duration || song.duration_seconds || 0) || null,
    duration: Number(song.duration || song.duration_seconds || 0) || 0,
    play_url: streamUrl,
    url: streamUrl,
    raw_metadata_json: song,
    source: 'jiosaavn',
  };
}

function getMirrorKey(mirrorOrUrl) {
  return typeof mirrorOrUrl === 'string' ? mirrorOrUrl : mirrorOrUrl?.url;
}

function buildAttemptOrder(activeMirrors, nowMs, deprioritizeEndpoints = []) {
  const deprioritizedSet = new Set(
    deprioritizeEndpoints.map(getMirrorKey).filter(Boolean)
  );
  const nonCooledDown = [];
  const cooledDown = [];

  for (const mirror of activeMirrors) {
    const key = getMirrorKey(mirror);
    if (isEndpointInCooldown(key, nowMs)) {
      cooledDown.push(mirror);
    } else {
      nonCooledDown.push(mirror);
    }
  }

  if (nonCooledDown.length > 0) {
    const preferred = [];
    const deprioritized = [];
    for (const mirror of nonCooledDown) {
      if (deprioritizedSet.has(getMirrorKey(mirror))) {
        deprioritized.push(mirror);
      } else {
        preferred.push(mirror);
      }
    }
    // Only deprioritize the previous mirror when another non-cooled-down mirror exists.
    if (preferred.length > 0) {
      return [...preferred, ...deprioritized];
    }
    return nonCooledDown;
  }

  // All mirrors are in cooldown: probe the mirror whose cooldown expires soonest.
  cooledDown.sort((a, b) => {
    const aUntil = endpointHealth.get(getMirrorKey(a))?.cooldownUntil || 0;
    const bUntil = endpointHealth.get(getMirrorKey(b))?.cooldownUntil || 0;
    return aUntil - bUntil;
  });
  return cooledDown;
}

function resolveMirrors(endpoints) {
  if (Array.isArray(endpoints) && endpoints.length > 0) {
    const seen = new Set();
    const list = [];
    for (const item of endpoints) {
      const mirror = parseMirrorSpec(item);
      if (mirror && !seen.has(mirror.url)) {
        seen.add(mirror.url);
        list.push(mirror);
      }
    }
    return list;
  }
  return getConfiguredMirrors();
}

async function fetchJsonWithMeta(path, options = {}) {
  const {
    endpoints,
    timeout = DEFAULT_REQUEST_TIMEOUT_MS,
    hedgeDelayMs,
    enableHedge = true,
    deprioritizeEndpoints = [],
    now = Date.now,
    failureThreshold,
    cooldownMs,
    permanentCooldownMs,
    fetchImpl = fetch,
    signal,
    deadlineMs = null,
    operation: explicitOperation = null,
    requirePlayableAudio = false,
  } = options;

  if (signal && signal.aborted) {
    throw createAbortError(signal.reason, 'CLIENT_ABORTED');
  }

  let effectiveTimeout = Number.isFinite(Number(timeout)) && Number(timeout) > 0
    ? Number(timeout)
    : DEFAULT_REQUEST_TIMEOUT_MS;

  if (Number.isFinite(deadlineMs)) {
    const remaining = deadlineMs - now();
    if (remaining <= 0) {
      throw createTimeoutError(0);
    }
    effectiveTimeout = Math.max(1, Math.min(effectiveTimeout, remaining));
  }

  if (typeof path === 'string' && path.startsWith('http')) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(createTimeoutError(effectiveTimeout)), effectiveTimeout);
    const onExternalAbort = () => controller.abort(createAbortError(signal.reason, 'CLIENT_ABORTED'));
    if (signal) {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      const response = await fetchImpl(path, { signal: controller.signal });
      if (!response.ok) {
        throw createUpstreamError(`JioSaavn HTTP ${response.status}`, { status: response.status });
      }
      const json = await response.json();
      const canonical = normalizeUpstreamEnvelope(json, 'v2', explicitOperation);
      return { data: canonical, endpoint: path, adapter: 'v2' };
    } finally {
      clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  const activeMirrors = resolveMirrors(endpoints);
  if (activeMirrors.length === 0) {
    throw new Error('No valid JioSaavn upstream endpoints configured');
  }

  const operation = explicitOperation || parseOperationFromPath(path);
  const cbConfig = getCircuitBreakerConfig({ failureThreshold, cooldownMs, permanentCooldownMs });
  const nowMs = now();
  const rawAttemptOrder = buildAttemptOrder(activeMirrors, nowMs, deprioritizeEndpoints);
  const attemptOrder = [];
  for (const mirror of rawAttemptOrder) {
    const adapter = ADAPTERS[mirror.adapter] || ADAPTERS.v2;
    const targetPath = adapter.buildPath(operation, path);
    if (!targetPath) continue;
    attemptOrder.push({ mirror, adapter, targetPath });
  }
  if (attemptOrder.length === 0) {
    throw new Error(`No configured JioSaavn mirror supports operation ${operation?.type || path}`);
  }

  const envHedgeDelay = Number(process.env.JIOSAAVN_HEDGE_DELAY_MS);
  const defaultHedgeDelay = Number.isFinite(envHedgeDelay) && envHedgeDelay > 0
    ? envHedgeDelay
    : DEFAULT_HEDGE_DELAY_MS;
  const hasExplicitHedgeDelay = hedgeDelayMs !== null && hedgeDelayMs !== undefined && hedgeDelayMs !== '';
  const effectiveHedgeDelayMs = hasExplicitHedgeDelay && Number.isFinite(Number(hedgeDelayMs)) && Number(hedgeDelayMs) >= 0
    ? Number(hedgeDelayMs)
    : Math.min(
      defaultHedgeDelay,
      Math.max(10, Math.floor(effectiveTimeout / Math.max(2, attemptOrder.length)))
    );

  return new Promise((resolve, reject) => {
    let settled = false;
    let nextIndex = 0;
    let hedgeTimer = null;
    let lastError = new Error('All JioSaavn upstream mirrors failed');
    const activeAttempts = new Set();

    const clearTimers = () => {
      if (hedgeTimer) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    };

    const finishSuccess = (winner, data) => {
      if (settled) return;
      settled = true;
      clearTimers();

      const cancelErr = createAbortError('Cancelled by faster mirror', 'HEDGE_CANCELLED');
      for (const attempt of activeAttempts) {
        if (attempt === winner) continue;
        attempt.cancelledByWin = true;
        attempt.controller.abort(cancelErr);
      }
      activeAttempts.clear();

      recordEndpointSuccess(winner.base, now());
      resolve({ data, endpoint: winner.base, adapter: winner.adapterName });
    };

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      clearTimers();
      activeAttempts.clear();
      reject(err);
    };

    const onExternalAbort = () => {
      if (settled) return;
      settled = true;
      clearTimers();
      const abortErr = createAbortError(signal ? signal.reason : undefined, 'CLIENT_ABORTED');
      for (const attempt of activeAttempts) {
        attempt.cancelledByCaller = true;
        attempt.controller.abort(abortErr);
      }
      activeAttempts.clear();
      reject(abortErr);
    };

    let deadlineTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimers();
      const timeoutErr = createTimeoutError(effectiveTimeout);
      const failureNow = now();
      for (const attempt of activeAttempts) {
        attempt.cancelledByDeadline = true;
        if (!attempt.failureRecorded) {
          attempt.failureRecorded = true;
          recordEndpointFailure(attempt.base, timeoutErr, failureNow, cbConfig);
        }
        attempt.controller.abort(timeoutErr);
      }
      activeAttempts.clear();
      reject(timeoutErr);
    }, effectiveTimeout);

    if (signal) {
      if (signal.aborted) {
        onExternalAbort();
        return;
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const launchNext = () => {
      if (settled || nextIndex >= attemptOrder.length) return;
      if (hedgeTimer) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }

      const { mirror, adapter, targetPath } = attemptOrder[nextIndex++];
      const base = mirror.url;
      const url = `${base}${targetPath}`;
      const attempt = {
        base,
        adapterName: adapter.name,
        controller: new AbortController(),
        cancelledByWin: false,
        cancelledByCaller: false,
        cancelledByDeadline: false,
        failureRecorded: false,
      };
      activeAttempts.add(attempt);

      if (enableHedge !== false && nextIndex < attemptOrder.length) {
        hedgeTimer = setTimeout(() => {
          hedgeTimer = null;
          launchNext();
        }, effectiveHedgeDelayMs);
      }

      Promise.resolve()
        .then(async () => {
          const response = await fetchImpl(url, { signal: attempt.controller.signal });
          if (settled || attempt.cancelledByWin || attempt.cancelledByCaller || attempt.cancelledByDeadline) {
            return;
          }
          if (!response.ok) {
            throw createUpstreamError(`JioSaavn HTTP ${response.status}`, { status: response.status });
          }
          const json = await response.json();
          if (settled || attempt.cancelledByWin || attempt.cancelledByCaller || attempt.cancelledByDeadline) {
            return;
          }
          const canonical = adapter.normalizeResponse(json, operation);
          validateNormalizedResponse(operation, canonical, { requirePlayableAudio });
          finishSuccess(attempt, canonical);
        })
        .catch((error) => {
          activeAttempts.delete(attempt);
          if (!attempt.cancelledByWin && !attempt.cancelledByCaller && !attempt.failureRecorded) {
            attempt.failureRecorded = true;
            recordEndpointFailure(base, error, now(), cbConfig);
          }
          if (settled) return;

          lastError = error;
          if (nextIndex < attemptOrder.length) {
            launchNext();
          } else if (activeAttempts.size === 0) {
            finishError(lastError);
          }
        });
    };

    launchNext();
  });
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
  timeout = DEFAULT_REQUEST_TIMEOUT_MS,
  hedgeDelayMs,
  enableHedge = true,
  endpoints,
  now,
  refreshCooldownMs,
  failureThreshold,
  cooldownMs,
  permanentCooldownMs,
  fetchImpl,
  signal,
  deadlineMs = null,
  operation = null,
  requirePlayableAudio = false,
} = {}) {
  const altKey = preferAlternateForKey || cacheKey;
  const previousEndpoint = refresh && altKey ? lastEndpointByKey.get(altKey) : null;
  const deprioritizeEndpoints = previousEndpoint ? [previousEndpoint] : [];
  const inflightKey = refresh ? `${cacheKey}:refresh` : cacheKey;

  return withCacheAndCoalescing(
    cacheKey,
    ttlMs,
    async (sharedSignal) => {
      const { data, endpoint } = await fetchJsonWithMeta(apiPath, {
        timeout,
        hedgeDelayMs,
        enableHedge,
        deprioritizeEndpoints,
        endpoints,
        now,
        failureThreshold,
        cooldownMs,
        permanentCooldownMs,
        fetchImpl,
        signal: sharedSignal,
        deadlineMs,
        operation,
        requirePlayableAudio,
      });
      if (altKey && endpoint) {
        setLastEndpoint(altKey, endpoint);
      }
      return data;
    },
    { bypassCache: Boolean(refresh), now, refreshCooldownMs, inflightKey, signal }
  );
}

async function proxySearchSongs(query, limit = 20, options = {}) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const normalizedQ = String(query || '').trim();
  const key = `raw:search:songs:${normalizedQ.toLowerCase()}:${safeLimit}`;
  return fetchRawCatalog(`/search/songs?query=${encodeURIComponent(normalizedQ)}&limit=${safeLimit}`, {
    ...options,
    operation: { type: 'searchSongs', query: normalizedQ, limit: safeLimit },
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
    operation: { type: 'searchAlbums', query: normalizedQ, limit: safeLimit },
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
    operation: { type: 'searchArtists', query: normalizedQ, limit: safeLimit },
    cacheKey: key,
    ttlMs: TTL.SEARCH_ARTISTS,
  });
}

async function proxySongDetails(saavnId, { refresh = false, ...options } = {}) {
  const safeId = String(saavnId || '').trim();
  const key = `raw:song:${safeId}`;
  return fetchRawCatalog(`/songs/${encodeURIComponent(safeId)}`, {
    ...options,
    operation: { type: 'songDetails', id: safeId },
    requirePlayableAudio: true,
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
    operation: { type: 'songSuggestions', id: safeId, limit: safeLimit },
    cacheKey: key,
    ttlMs: TTL.SONG_SUGGESTIONS,
  });
}

async function proxyAlbumDetails(albumId, options = {}) {
  const safeId = String(albumId || '').trim();
  const key = `raw:album:${safeId}`;
  return fetchRawCatalog(`/albums?id=${encodeURIComponent(safeId)}`, {
    ...options,
    operation: { type: 'albumDetails', id: safeId },
    cacheKey: key,
    ttlMs: TTL.ALBUM_DETAILS,
  });
}

async function proxyArtistDetails(artistId, { songCount, ...options } = {}) {
  const safeId = String(artistId || '').trim();
  const safeSongCount = Number.isFinite(Number(songCount)) && Number(songCount) > 0
    ? Math.min(50, Math.round(Number(songCount)))
    : undefined;
  const countParam = safeSongCount ? `&songCount=${safeSongCount}` : '';
  const key = `raw:artist:${safeId}:${countParam}`;
  return fetchRawCatalog(`/artists?id=${encodeURIComponent(safeId)}${countParam}`, {
    ...options,
    operation: { type: 'artistDetails', id: safeId, songCount: safeSongCount },
    cacheKey: key,
    ttlMs: TTL.ARTIST_DETAILS,
  });
}

async function proxyPlaylistDetails(playlistId, options = {}) {
  const safeId = String(playlistId || '').trim();
  const key = `raw:playlist:${safeId}`;
  return fetchRawCatalog(`/playlists?id=${encodeURIComponent(safeId)}`, {
    ...options,
    operation: { type: 'playlistDetails', id: safeId },
    cacheKey: key,
    ttlMs: TTL.PLAYLIST_DETAILS,
  });
}

async function searchSongs(query, limit = 25, options = {}) {
  const key = `search:${String(query || '').trim().toLowerCase()}:${limit}`;
  const { signal, deadlineMs = null, timeout, hedgeDelayMs, enableHedge, endpoints, fetchImpl, now } = options || {};
  try {
    return await withCacheAndCoalescing(key, TTL.SEARCH_SONGS, async (sharedSignal) => {
      const fetchCount = Math.min(Math.max(limit * 2, 10), 30);
      const data = await fetchJson(`/search/songs?query=${encodeURIComponent(query)}&limit=${fetchCount}`, {
        signal: sharedSignal,
        deadlineMs,
        timeout,
        hedgeDelayMs,
        enableHedge,
        endpoints,
        fetchImpl,
        now,
        operation: { type: 'searchSongs', query: String(query || '').trim(), limit: fetchCount },
      });
      const rawList = (data.data?.results || []).map(normalizeSong).filter((song) => song.saavn_id && isPlayableAudioUrl(song.play_url));
      return deduplicateSongs(rawList).slice(0, limit);
    }, { signal, shouldCache: (songs) => Array.isArray(songs) && songs.length > 0 });
  } catch (error) {
    if (signal && signal.aborted) throw error;
    return [];
  }
}

async function getSong(saavnId, { refresh = false, signal, deadlineMs = null, timeout, hedgeDelayMs, enableHedge, endpoints, fetchImpl, now } = {}) {
  const safeId = String(saavnId || '').trim();
  const key = `song:${safeId}`;
  try {
    return await withCacheAndCoalescing(key, TTL.GET_SONG, async (sharedSignal) => {
      const previousEndpoint = refresh ? lastEndpointByKey.get(key) : null;
      const { data, endpoint } = await fetchJsonWithMeta(`/songs/${encodeURIComponent(safeId)}`, {
        operation: { type: 'songDetails', id: safeId },
        requirePlayableAudio: true,
        deprioritizeEndpoints: previousEndpoint ? [previousEndpoint] : [],
        signal: sharedSignal,
        deadlineMs,
        timeout,
        hedgeDelayMs,
        enableHedge,
        endpoints,
        fetchImpl,
        now,
      });
      if (endpoint) setLastEndpoint(key, endpoint);
      const raw = Array.isArray(data.data) ? data.data[0] : data.data;
      return raw ? normalizeSong(raw) : null;
    }, {
      bypassCache: Boolean(refresh),
      inflightKey: refresh ? `${key}:refresh` : key,
      signal,
    });
  } catch (error) {
    if (signal && signal.aborted) throw error;
    return null;
  }
}

async function getSongSuggestions(saavnId, limit = 20, options = {}) {
  const key = `suggestions:${String(saavnId || '').trim()}:${limit}`;
  const { signal, deadlineMs = null, timeout, hedgeDelayMs, enableHedge, endpoints, fetchImpl, now } = options || {};
  try {
    return await withCacheAndCoalescing(key, TTL.SONG_SUGGESTIONS, async (sharedSignal) => {
      const data = await fetchJson(`/songs/${encodeURIComponent(saavnId)}/suggestions`, {
        signal: sharedSignal,
        deadlineMs,
        timeout,
        hedgeDelayMs,
        enableHedge,
        endpoints,
        fetchImpl,
        now,
        operation: { type: 'songSuggestions', id: String(saavnId || '').trim() },
      });
      const list = Array.isArray(data.data) ? data.data : (data.data?.results || []);
      const normalized = list.map(normalizeSong).filter((s) => s.saavn_id && s.saavn_id !== String(saavnId) && isPlayableAudioUrl(s.play_url));
      return deduplicateSongs(normalized, { deprioritizeCompilations: true }).slice(0, limit);
    }, { signal, shouldCache: (songs) => Array.isArray(songs) && songs.length > 0 });
  } catch (error) {
    if (signal && signal.aborted) throw error;
    return [];
  }
}

async function getArtistTopSongs(artistName, limit = 20, options = {}) {
  const key = `artist:${String(artistName || '').trim().toLowerCase()}:${limit}`;
  const { signal, deadlineMs = null, timeout, hedgeDelayMs, enableHedge, endpoints, fetchImpl, now } = options || {};
  try {
    return await withCacheAndCoalescing(key, TTL.ARTIST_TOP_SONGS, async (sharedSignal) => {
      const fetchOpts = { signal: sharedSignal, deadlineMs, timeout, hedgeDelayMs, enableHedge, endpoints, fetchImpl, now };
      // First try searching artist to get artistId
      const artistSearch = await fetchJson(`/search/artists?query=${encodeURIComponent(artistName)}&limit=1`, {
        ...fetchOpts,
        operation: { type: 'searchArtists', query: String(artistName || '').trim(), limit: 1 },
      }).catch(() => null);
      if (sharedSignal && sharedSignal.aborted) return [];
      const artistId = artistSearch?.data?.results?.[0]?.id;
      if (artistId) {
        const artistData = await fetchJson(`/artists?id=${encodeURIComponent(artistId)}&songCount=${limit * 2}`, {
          ...fetchOpts,
          operation: { type: 'artistDetails', id: artistId, songCount: limit * 2 },
        }).catch(() => null);
        if (artistData?.data?.topSongs?.length) {
          const songs = artistData.data.topSongs.map(normalizeSong).filter((s) => s.saavn_id && isPlayableAudioUrl(s.play_url));
          return deduplicateSongs(songs, { deprioritizeCompilations: true }).slice(0, limit);
        }
      }
      if (sharedSignal && sharedSignal.aborted) return [];
      // Fallback to song search by artist name
      return await searchSongs(`${artistName} top hits`, limit, fetchOpts);
    }, { signal, shouldCache: (songs) => Array.isArray(songs) && songs.length > 0 });
  } catch (error) {
    if (signal && signal.aborted) throw error;
    return [];
  }
}

async function computeLiveTrending(limit, dateKey, options = {}) {
  const {
    signal = null,
    deadlineMs = null,
    computeBudgetMs = DEFAULT_TRENDING_COMPUTE_BUDGET_MS,
    timeout,
    hedgeDelayMs,
    enableHedge,
    endpoints,
    fetchImpl,
    appleFetchImpl,
    disableExternalCharts,
    now,
    callAIWithMeta,
    disableAI,
  } = options || {};

  const nowFn = typeof now === 'function' ? now : Date.now;
  const budgetCapMs = Number.isFinite(computeBudgetMs) && computeBudgetMs > 0
    ? computeBudgetMs
    : DEFAULT_TRENDING_COMPUTE_BUDGET_MS;
  const effectiveDeadlineMs = Number.isFinite(deadlineMs)
    ? Math.min(deadlineMs, nowFn() + budgetCapMs)
    : (nowFn() + budgetCapMs);

  const initialRemaining = Math.max(0, effectiveDeadlineMs - nowFn());
  const playlistStageBudget = initialRemaining > 3000
    ? Math.min(4500, initialRemaining - 2500)
    : Math.max(800, initialRemaining - 400);
  const playlistDeadlineMs = Math.min(effectiveDeadlineMs, nowFn() + Math.max(500, playlistStageBudget));

  const appleStageBudget = initialRemaining > 3200
    ? Math.min(3500, initialRemaining - 2800)
    : Math.max(500, initialRemaining - 800);
  const appleDeadlineMs = Math.min(effectiveDeadlineMs, nowFn() + Math.max(400, appleStageBudget));

  const baseFetchOpts = { signal, timeout, hedgeDelayMs, enableHedge, endpoints, fetchImpl, now };
  const playlistFetchOpts = { ...baseFetchOpts, deadlineMs: playlistDeadlineMs };
  const chartBuckets = [];

  const [playlistResults, appleBucketSettled] = await Promise.all([
    Promise.allSettled(
      TRENDING_PLAYLIST_SOURCES.map((source) => fetchJson(`/playlists?id=${source.id}&limit=30`, {
        ...playlistFetchOpts,
        operation: { type: 'playlistDetails', id: source.id },
      }))
    ),
    fetchAppleMusicIndiaBucket(
      (query, count, searchOpts = {}) => searchSongs(query, count, {
        ...baseFetchOpts,
        deadlineMs: searchOpts.deadlineMs || appleDeadlineMs,
      }),
      {
        signal,
        deadlineMs: appleDeadlineMs,
        now: nowFn,
        fetchImpl,
        appleFetchImpl,
        disableExternalCharts,
      }
    ).catch(() => null),
  ]);

  if (signal && signal.aborted) {
    throw createAbortError(signal.reason, 'CLIENT_ABORTED');
  }
  if (appleBucketSettled && Array.isArray(appleBucketSettled.songs) && appleBucketSettled.songs.length > 0) {
    chartBuckets.push(appleBucketSettled);
  }
  playlistResults.forEach((settled, idx) => {
    if (settled.status !== 'fulfilled') return;
    const source = TRENDING_PLAYLIST_SOURCES[idx];
    const songs = (settled.value.data?.songs || []).map(normalizeSong).filter((song) => song.saavn_id && isPlayableAudioUrl(song.play_url));
    if (songs.length > 0) {
      chartBuckets.push({
        id: source.id,
        label: source.label,
        weight: source.weight,
        songs,
      });
    }
  });

  const totalCandidates = chartBuckets.reduce((sum, bucket) => sum + bucket.songs.length, 0);
  const remainingBeforeFallback = effectiveDeadlineMs - nowFn();
  if (totalCandidates < limit && remainingBeforeFallback > 1200) {
    const fallbackDeadlineMs = Math.min(effectiveDeadlineMs, nowFn() + Math.min(2500, remainingBeforeFallback - 800));
    const fallbackFetchOpts = { ...baseFetchOpts, deadlineMs: fallbackDeadlineMs };
    const year = String(dateKey).slice(0, 4);
    const fallbackQueries = [`Latest Hindi Hits ${year}`, `Latest Punjabi Hits ${year}`, 'Top English Hits'];
    const fallbackResults = await Promise.allSettled(
      fallbackQueries.map((q) => searchSongs(q, 15, fallbackFetchOpts))
    );
    if (signal && signal.aborted) {
      throw createAbortError(signal.reason, 'CLIENT_ABORTED');
    }
    const fallbackSongs = [];
    for (const settled of fallbackResults) {
      if (settled.status !== 'fulfilled') continue;
      fallbackSongs.push(...settled.value);
    }
    if (fallbackSongs.length > 0) {
      chartBuckets.push({ id: 'fallback', label: 'Search Fallback', weight: 0.7, songs: fallbackSongs });
    }
  }

  return curateDailyTrending(chartBuckets, {
    limit: Math.max(limit, 30),
    dateKey,
    now: nowFn,
    signal,
    deadlineMs: effectiveDeadlineMs,
    fetchImpl,
    callAIWithMeta,
    disableAI,
  });
}

async function getTrendingWithMeta(limit = 25, options = {}) {
  const {
    signal,
    deadlineMs = null,
    bypassCache = false,
    now,
    disableAI,
    dateKey: explicitDateKey,
  } = options || {};
  const nowFn = typeof now === 'function' ? now : Date.now;
  const dateKey = explicitDateKey || getDailyDateKey(nowFn());
  const key = `trending:meta:${dateKey}:${limit}${disableAI ? ':noai' : ''}`;

  if (signal && signal.aborted) {
    throw createAbortError(signal.reason, 'CLIENT_ABORTED');
  }

  // 1. Check in-memory responseCache first
  if (!bypassCache) {
    const memHit = getCached(key, nowFn());
    if (memHit.hit && memHit.value && Array.isArray(memHit.value.songs) && memHit.value.songs.length > 0) {
      return {
        ...memHit.value,
        source: 'memory',
        stale: false,
      };
    }

    // 2. Check shared in-memory dailyCuratedCache (across different limit values)
    if (!disableAI) {
      const dailyMem = getCachedDailyTrending(dateKey);
      if (dailyMem && Array.isArray(dailyMem.songs) && dailyMem.songs.length >= Math.min(limit, dailyMem.songs.length) && dailyMem.songs.length > 0) {
        const meta = {
          songs: dailyMem.songs.slice(0, limit),
          dateKey,
          curatedBy: dailyMem.curatedBy || 'charts',
          source: 'memory',
          stale: false,
          curated: true,
        };
        setCached(key, meta, TTL.TRENDING, nowFn());
        return meta;
      }
    }

    // 3. Check Supabase persistent daily snapshot store (today -> prior day SWR)
    if (!disableAI && isSupabaseTrendingConfigured(options)) {
      const { today, prior, todayRow } = await readTrendingSnapshots(dateKey, {
        ...options,
        deadlineMs,
        now: nowFn,
      });
      if (signal && signal.aborted) {
        throw createAbortError(signal.reason, 'CLIENT_ABORTED');
      }

      if (today && Array.isArray(today.songs) && today.songs.length > 0) {
        setCachedDailyTrending(dateKey, today);
        const meta = {
          songs: today.songs.slice(0, limit),
          dateKey: today.dateKey,
          curatedBy: today.curatedBy || 'charts',
          source: 'supabase',
          stale: false,
          curated: true,
        };
        setCached(key, meta, TTL.TRENDING, nowFn());
        return meta;
      }

      if (prior && Array.isArray(prior.songs) && prior.songs.length > 0) {
        // Serve prior day's snapshot immediately and trigger a single-flight detached refresh
        const refreshPromise = startBackgroundTrendingRefresh(dateKey, async () => {
          const leaseAcquired = await claimTrendingRefreshLease(dateKey, todayRow, { ...options, now: nowFn });
          if (!leaseAcquired) return null;
          const computed = await computeLiveTrending(Math.max(limit, 30), dateKey, {
            ...options,
            signal: null,
            deadlineMs: nowFn() + DEFAULT_TRENDING_BACKGROUND_BUDGET_MS,
            computeBudgetMs: DEFAULT_TRENDING_BACKGROUND_BUDGET_MS,
            now: nowFn,
          });
          if (computed && Array.isArray(computed.songs) && computed.songs.length > 0) {
            setCachedDailyTrending(dateKey, computed);
            const freshMeta = {
              songs: computed.songs.slice(0, limit),
              dateKey,
              curatedBy: computed.curatedBy || 'charts',
              source: 'supabase',
              stale: false,
              curated: true,
            };
            setCached(key, freshMeta, TTL.TRENDING, nowFn());
            await persistTrendingSnapshot(dateKey, computed, { ...options, now: nowFn });
          }
          return computed;
        });

        return {
          songs: prior.songs.slice(0, limit),
          dateKey: prior.dateKey,
          curatedBy: prior.curatedBy || 'charts',
          source: 'supabase-stale',
          stale: true,
          curated: true,
          refreshPromise,
        };
      }
    }
  }

  // 4. Cold compute: deadline-bounded live curation, detached on single client abort so snapshot persist completes
  try {
    return await withCacheAndCoalescing(
      key,
      TTL.TRENDING,
      async (sharedSignal) => {
        const curated = await computeLiveTrending(limit, dateKey, {
          ...options,
          signal: sharedSignal,
          deadlineMs,
          now: nowFn,
        });
        const songs = Array.isArray(curated?.songs) ? curated.songs.slice(0, limit) : [];
        const meta = {
          songs,
          dateKey,
          curatedBy: curated?.curatedBy || 'empty',
          source: 'live',
          stale: false,
          curated: songs.length > 0,
        };
        if (!disableAI && !bypassCache && songs.length > 0) {
          setCachedDailyTrending(dateKey, curated);
          if (isSupabaseTrendingConfigured(options)) {
            await persistTrendingSnapshot(dateKey, curated, { ...options, now: nowFn }).catch(() => false);
          }
        }
        return meta;
      },
      {
        signal,
        bypassCache,
        detachOnAbort: true,
        now: nowFn,
        shouldCache: (meta) => Boolean(meta && Array.isArray(meta.songs) && meta.songs.length > 0),
      }
    );
  } catch (error) {
    if (signal && signal.aborted) throw error;
    return {
      songs: [],
      dateKey,
      curatedBy: 'empty',
      source: 'live',
      stale: false,
      curated: false,
    };
  }
}

async function getTrending(limit = 25, options = {}) {
  const result = await getTrendingWithMeta(limit, options);
  return Array.isArray(result?.songs) ? result.songs : [];
}

// The most recent probe result, so the health endpoint can report real search
// health instead of only circuit-breaker state. An empty 200 never trips the
// breaker, so breaker state alone reported "2 of 2 healthy" while every search
// returned nothing.
let lastProbeReport = null;
const PROBE_FRESH_MS = 5 * 60 * 1000;

function recordProbeReport(report) {
  if (report && typeof report === 'object') lastProbeReport = report;
  return report;
}

function getLastProbeReport() {
  return lastProbeReport;
}

function getCatalogHealth(nowFn = Date.now) {
  const nowMs = nowFn();
  const mirrors = getConfiguredMirrors();
  const cbState = getCircuitBreakerState(nowFn);
  const mirrorStatuses = mirrors.map((mirror) => {
    const entry = cbState[mirror.url] || {
      consecutiveFailures: 0,
      cooldownUntil: 0,
      lastError: null,
      lastErrorType: null,
      lastFailureAt: null,
      lastSuccessAt: null,
      isOpen: false,
    };
    return {
      url: mirror.url,
      adapter: mirror.adapter,
      ...entry,
    };
  });
  const openCount = mirrorStatuses.filter((m) => m.isOpen).length;
  const healthyCount = mirrorStatuses.length - openCount;
  const breakerStatus = healthyCount === 0
    ? 'unhealthy'
    : (openCount > 0 ? 'degraded' : 'ok');

  // Fold in the last real search probe. A probe that ran and found every mirror
  // answering with an empty payload is the case this exists to catch.
  const probeAge = lastProbeReport && lastProbeReport.checkedAt
    ? nowMs - Date.parse(lastProbeReport.checkedAt)
    : null;
  const probeFresh = probeAge !== null && Number.isFinite(probeAge) && probeAge >= 0 && probeAge <= PROBE_FRESH_MS;
  const probeStatus = probeFresh ? lastProbeReport.status : null;
  const rank = { ok: 0, degraded: 1, unhealthy: 2 };
  const status = probeStatus && rank[probeStatus] > rank[breakerStatus] ? probeStatus : breakerStatus;
  // The reported count must not say 2 of 2 while the probe found one mirror
  // serving empty payloads, so the effective count is the lower of the two.
  const effectiveHealthy = probeFresh && typeof lastProbeReport.healthyCount === 'number'
    ? Math.min(healthyCount, lastProbeReport.healthyCount)
    : healthyCount;

  return {
    success: status !== 'unhealthy',
    status,
    healthyCount: effectiveHealthy,
    totalMirrors: mirrorStatuses.length,
    checkedAt: new Date(nowMs).toISOString(),
    mirrors: mirrorStatuses,
    searchProbe: lastProbeReport
      ? {
          status: lastProbeReport.status,
          healthyCount: lastProbeReport.healthyCount,
          totalMirrors: lastProbeReport.totalMirrors,
          checkedAt: lastProbeReport.checkedAt,
          ageMs: probeAge,
          fresh: probeFresh,
          mirrors: lastProbeReport.mirrors,
        }
      : null,
  };
}

async function probeMirrors({
  query = 'kesariya',
  fallbackSongId = '3IoDK8qI',
  timeout = 5000,
  endpoints,
  fetchImpl = fetch,
} = {}) {
  const mirrors = resolveMirrors(endpoints);
  const results = await Promise.all(
    mirrors.map(async (mirror) => {
      const adapter = ADAPTERS[mirror.adapter] || ADAPTERS.v2;
      const startedAt = Date.now();
      let searchOk = false;
      let songOk = false;
      let hasPlayableStream = false;
      let sampleSongId = fallbackSongId;
      let streamUrl = null;
      let error = null;

      try {
        const searchOp = { type: 'searchSongs', query, limit: 2 };
        const searchUrl = `${mirror.url}${adapter.buildPath(searchOp)}`;
        const searchSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeout)
          : undefined;
        const searchRes = await fetchImpl(searchUrl, { signal: searchSignal });
        if (!searchRes.ok) {
          throw createUpstreamError(`Search HTTP ${searchRes.status}`, { status: searchRes.status });
        }
        const searchJson = await searchRes.json();
        const canonicalSearch = adapter.normalizeResponse(searchJson, searchOp);
        validateNormalizedResponse(searchOp, canonicalSearch, { requirePlayableAudio: true });
        // A 200 with an empty result set is not a healthy mirror. The probe asks
        // for a query that always has songs, so zero results means the upstream
        // is serving an empty payload, which is exactly the failure that used to
        // be graded healthy while real searches returned nothing.
        const probeResults = canonicalSearch.data && canonicalSearch.data.results;
        if (!Array.isArray(probeResults) || probeResults.length === 0) {
          throw createUpstreamError(`Search returned zero results for the probe query "${query}"`, {
            code: 'EMPTY_PAYLOAD',
            failureType: 'transient',
          });
        }
        searchOk = true;
        const firstResult = canonicalSearch.data?.results?.[0];
        if (firstResult?.id) {
          sampleSongId = String(firstResult.id);
        }

        const songOp = { type: 'songDetails', id: sampleSongId };
        const songUrl = `${mirror.url}${adapter.buildPath(songOp)}`;
        const songSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeout)
          : undefined;
        const songRes = await fetchImpl(songUrl, { signal: songSignal });
        if (!songRes.ok) {
          throw createUpstreamError(`Song HTTP ${songRes.status}`, { status: songRes.status });
        }
        const songJson = await songRes.json();
        const canonicalSong = adapter.normalizeResponse(songJson, songOp);
        validateNormalizedResponse(songOp, canonicalSong, { requirePlayableAudio: true });
        songOk = true;

        const detailObj = Array.isArray(canonicalSong.data) ? canonicalSong.data[0] : canonicalSong.data;
        streamUrl = bestDownloadUrl(detailObj?.downloadUrl) || null;
        hasPlayableStream = isPlayableAudioUrl(streamUrl);
        if (!hasPlayableStream) {
          throw createUpstreamError('Song detail missing playable audio stream URL', {
            code: 'INVALID_SCHEMA',
            failureType: 'permanent',
          });
        }
      } catch (err) {
        error = err ? String(err.message || err) : 'Unknown probe error';
      }

      return {
        url: mirror.url,
        adapter: adapter.name,
        ok: Boolean(searchOk && songOk && hasPlayableStream),
        latencyMs: Date.now() - startedAt,
        searchOk,
        songOk,
        hasPlayableStream,
        sampleSongId,
        streamUrl,
        error,
      };
    })
  );

  const healthyCount = results.filter((r) => r.ok).length;
  const status = healthyCount === 0
    ? 'unhealthy'
    : (healthyCount < results.length ? 'degraded' : 'ok');

  return {
    success: healthyCount > 0,
    status,
    healthyCount,
    totalMirrors: results.length,
    checkedAt: new Date().toISOString(),
    mirrors: results,
  };
}

module.exports = {
  DEFAULT_MIRRORS,
  DEFAULT_API_ENDPOINTS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_HEDGE_DELAY_MS,
  API_ENDPOINTS,
  ADAPTERS,
  parseMirrorSpec,
  getConfiguredMirrors,
  getConfiguredEndpoints,
  classifyUpstreamError,
  isPlayableAudioUrl,
  buildAttemptOrder,
  getCircuitBreakerState,
  resetCircuitBreaker,
  getCatalogHealth,
  probeMirrors,
  recordProbeReport,
  getLastProbeReport,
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
  getTrendingWithMeta,
  _defaultGetTrending: getTrending,
  clearCache,
};
