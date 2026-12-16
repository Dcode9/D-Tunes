const { deduplicateSongs } = require('./deduplication');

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
const DEFAULT_CB_PERMANENT_COOLDOWN_MULTIPLIER = 5;
const DEFAULT_PER_MIRROR_TIMEOUT_MS = 2500;

const WEBPAGE_HOST_RE = /(?:^|\.)jiosaavn\.com$/i;
const WEBPAGE_PATH_RE = /^\/(?:song|album|artist|featured|s\/playlist)\//i;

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
  TRENDING: 30 * 60 * 1000,
};

const responseCache = new Map();
const inflight = new Map();
const endpointHealth = new Map();
const lastEndpointByKey = new Map();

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

function getCached(key) {
  const entry = responseCache.get(key);
  if (!entry) return { hit: false, value: undefined };
  if (Date.now() >= entry.expiresAt) {
    responseCache.delete(key);
    return { hit: false, value: undefined };
  }
  responseCache.delete(key);
  responseCache.set(key, entry);
  return { hit: true, value: entry.value };
}

function setCached(key, value, ttlMs) {
  if (responseCache.has(key)) {
    responseCache.delete(key);
  } else if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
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

function clearCache() {
  responseCache.clear();
  inflight.clear();
  lastEndpointByKey.clear();
}

function withCacheAndCoalescing(key, ttlMs, fetcher, { bypassCache = false } = {}) {
  if (!bypassCache) {
    const cached = getCached(key);
    if (cached.hit) return Promise.resolve(cached.value);
    if (inflight.has(key)) return inflight.get(key);
  }

  const promise = Promise.resolve()
    .then(fetcher)
    .then((value) => {
      setCached(key, value, ttlMs);
      return value;
    })
    .finally(() => {
      if (!bypassCache && inflight.get(key) === promise) {
        inflight.delete(key);
      }
    });

  if (!bypassCache) {
    inflight.set(key, promise);
  }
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

function bestImage(image = []) {
  if (!Array.isArray(image)) return '';
  return (
    extractMediaUrl(image[2]) ||
    extractMediaUrl(image[1]) ||
    extractMediaUrl(image[0]) ||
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
      const url = extractMediaUrl(item);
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
    timeout,
    deprioritizeEndpoints = [],
    now = Date.now,
    failureThreshold,
    cooldownMs,
    permanentCooldownMs,
    fetchImpl = fetch,
    operation: explicitOperation = null,
    requirePlayableAudio = false,
  } = options;

  if (typeof path === 'string' && path.startsWith('http')) {
    const reqTimeout = Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_PER_MIRROR_TIMEOUT_MS;
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(reqTimeout)
      : undefined;
    const response = await fetchImpl(path, { signal });
    if (!response.ok) {
      throw createUpstreamError(`JioSaavn HTTP ${response.status}`, { status: response.status });
    }
    const json = await response.json();
    const canonical = normalizeUpstreamEnvelope(json, 'v2', explicitOperation);
    return { data: canonical, endpoint: path, adapter: 'v2' };
  }

  const activeMirrors = resolveMirrors(endpoints);
  if (activeMirrors.length === 0) {
    throw new Error('No valid JioSaavn upstream endpoints configured');
  }

  const operation = explicitOperation || parseOperationFromPath(path);
  const cbConfig = getCircuitBreakerConfig({ failureThreshold, cooldownMs, permanentCooldownMs });
  const nowMs = now();
  const attemptOrder = buildAttemptOrder(activeMirrors, nowMs, deprioritizeEndpoints);

  // Use bounded per-mirror timeout so multi-mirror failover completes within the 6000ms browser budget.
  const perMirrorTimeout = Number.isFinite(timeout) && timeout > 0
    ? timeout
    : Math.min(DEFAULT_PER_MIRROR_TIMEOUT_MS, Math.max(1500, Math.floor(5000 / Math.max(1, attemptOrder.length))));

  let lastError = new Error('All JioSaavn upstream mirrors failed');
  let attemptedCount = 0;

  for (const mirror of attemptOrder) {
    const adapter = ADAPTERS[mirror.adapter] || ADAPTERS.v2;
    const targetPath = adapter.buildPath(operation, path);
    if (!targetPath) {
      continue;
    }

    attemptedCount += 1;
    const url = `${mirror.url}${targetPath}`;
    try {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(perMirrorTimeout)
        : undefined;
      const response = await fetchImpl(url, { signal });
      if (!response.ok) {
        throw createUpstreamError(`JioSaavn HTTP ${response.status}`, { status: response.status });
      }
      const json = await response.json();
      const canonical = adapter.normalizeResponse(json, operation);
      validateNormalizedResponse(operation, canonical, { requirePlayableAudio });
      recordEndpointSuccess(mirror.url, now());
      return { data: canonical, endpoint: mirror.url, adapter: adapter.name };
    } catch (error) {
      lastError = error;
      recordEndpointFailure(mirror.url, error, now(), cbConfig);
    }
  }

  if (attemptedCount === 0) {
    throw new Error(`No configured JioSaavn mirror supports operation ${operation?.type || path}`);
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
  timeout,
  endpoints,
  now,
  failureThreshold,
  cooldownMs,
  permanentCooldownMs,
  fetchImpl,
  operation = null,
  requirePlayableAudio = false,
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
        failureThreshold,
        cooldownMs,
        permanentCooldownMs,
        fetchImpl,
        operation,
        requirePlayableAudio,
      });
      if (altKey && endpoint) {
        setLastEndpoint(altKey, endpoint);
      }
      return data;
    },
    { bypassCache: Boolean(refresh) }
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

async function searchSongs(query, limit = 25) {
  const key = `search:${String(query || '').trim().toLowerCase()}:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.SEARCH_SONGS, async () => {
      const fetchCount = limit <= 3 ? Math.max(limit * 2, 5) : Math.min(limit * 2, 30);
      const data = await fetchJson(`/search/songs?query=${encodeURIComponent(query)}&limit=${fetchCount}`, {
        operation: { type: 'searchSongs', query: String(query || '').trim(), limit: fetchCount },
      });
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
        operation: { type: 'songDetails', id: safeId },
        requirePlayableAudio: true,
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
      const data = await fetchJson(`/songs/${encodeURIComponent(saavnId)}/suggestions`, {
        operation: { type: 'songSuggestions', id: String(saavnId || '').trim() },
      });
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
      const artistSearch = await fetchJson(`/search/artists?query=${encodeURIComponent(artistName)}&limit=1`, {
        operation: { type: 'searchArtists', query: String(artistName || '').trim(), limit: 1 },
      }).catch(() => null);
      const artistId = artistSearch?.data?.results?.[0]?.id;
      if (artistId) {
        const artistData = await fetchJson(`/artists?id=${encodeURIComponent(artistId)}&songCount=${limit * 2}`, {
          operation: { type: 'artistDetails', id: artistId, songCount: limit * 2 },
        }).catch(() => null);
        if (artistData?.data?.topSongs?.length) {
          const songs = artistData.data.topSongs.map(normalizeSong).filter((s) => s.saavn_id);
          return deduplicateSongs(songs).slice(0, limit);
        }
      }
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
        trendingPlaylists.map((plId) => fetchJson(`/playlists?id=${plId}`, {
          operation: { type: 'playlistDetails', id: plId },
        }))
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
  const status = healthyCount === 0
    ? 'unhealthy'
    : (openCount > 0 ? 'degraded' : 'ok');

  return {
    success: true,
    status,
    healthyCount,
    totalMirrors: mirrorStatuses.length,
    checkedAt: new Date(nowMs).toISOString(),
    mirrors: mirrorStatuses,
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
