const { deduplicateSongs } = require('./deduplication');

const DEFAULT_API_ENDPOINTS = [
  'https://jiosaavn-api-taupe-phi.vercel.app/api',
  'https://saavn.dev/api',
  'https://jiosaavn-api-privatecvc2.vercel.app/api',
];

const DEFAULT_CB_FAILURE_THRESHOLD = 2;
const DEFAULT_CB_COOLDOWN_MS = 60 * 1000;
const DEFAULT_REFRESH_COOLDOWN_MS = 15 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5500;
const DEFAULT_HEDGE_DELAY_MS = 1200;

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
  if (isBenignCancellation(error)) return;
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
  { bypassCache = false, now = Date.now, refreshCooldownMs, inflightKey, signal } = {}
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
        setCached(key, value, ttlMs, completedAt);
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
      if (entry.activeCallers === 0 && !entry.settled) {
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
    timeout = DEFAULT_REQUEST_TIMEOUT_MS,
    hedgeDelayMs,
    enableHedge = true,
    deprioritizeEndpoints = [],
    now = Date.now,
    failureThreshold,
    cooldownMs,
    fetchImpl = fetch,
    signal,
    deadlineMs = null,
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
      if (!response.ok) throw new Error(`JioSaavn HTTP ${response.status}`);
      const json = await response.json();
      if (json && json.success === false) throw new Error(json.message || 'JioSaavn request failed');
      return { data: json, endpoint: path };
    } finally {
      clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }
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
      resolve({ data, endpoint: winner.base });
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

      const base = attemptOrder[nextIndex++];
      const url = `${base}${path}`;
      const attempt = {
        base,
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
          if (!response.ok) throw new Error(`JioSaavn HTTP ${response.status}`);
          const json = await response.json();
          if (settled || attempt.cancelledByWin || attempt.cancelledByCaller || attempt.cancelledByDeadline) {
            return;
          }
          if (json && json.success === false) throw new Error(json.message || 'JioSaavn request failed');
          finishSuccess(attempt, json);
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
  fetchImpl,
  signal,
  deadlineMs = null,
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
        fetchImpl,
        signal: sharedSignal,
        deadlineMs,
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
      });
      const rawList = (data.data?.results || []).map(normalizeSong).filter((song) => song.saavn_id);
      return deduplicateSongs(rawList).slice(0, limit);
    }, { signal });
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
      });
      const list = Array.isArray(data.data) ? data.data : (data.data?.results || []);
      const normalized = list.map(normalizeSong).filter((s) => s.saavn_id && s.saavn_id !== String(saavnId));
      return deduplicateSongs(normalized, { deprioritizeCompilations: true }).slice(0, limit);
    }, { signal });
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
      const artistSearch = await fetchJson(`/search/artists?query=${encodeURIComponent(artistName)}&limit=1`, fetchOpts).catch(() => null);
      if (sharedSignal && sharedSignal.aborted) return [];
      const artistId = artistSearch?.data?.results?.[0]?.id;
      if (artistId) {
        const artistData = await fetchJson(`/artists?id=${encodeURIComponent(artistId)}&songCount=${limit * 2}`, fetchOpts).catch(() => null);
        if (artistData?.data?.topSongs?.length) {
          const songs = artistData.data.topSongs.map(normalizeSong).filter((s) => s.saavn_id);
          return deduplicateSongs(songs, { deprioritizeCompilations: true }).slice(0, limit);
        }
      }
      if (sharedSignal && sharedSignal.aborted) return [];
      // Fallback to song search by artist name
      return await searchSongs(`${artistName} top hits`, limit, fetchOpts);
    }, { signal });
  } catch (error) {
    if (signal && signal.aborted) throw error;
    return [];
  }
}

async function getTrending(limit = 25, options = {}) {
  const key = `trending:${limit}`;
  const { signal, deadlineMs = null, timeout, hedgeDelayMs, enableHedge, endpoints, fetchImpl, now } = options || {};
  try {
    return await withCacheAndCoalescing(key, TTL.TRENDING, async (sharedSignal) => {
      const fetchOpts = { signal: sharedSignal, deadlineMs, timeout, hedgeDelayMs, enableHedge, endpoints, fetchImpl, now };
      const trendingPlaylists = ['47599074', '1297282877', '1261305331', '158221835'];
      const allSongs = [];

      const playlistResults = await Promise.allSettled(
        trendingPlaylists.map((plId) => fetchJson(`/playlists?id=${plId}`, fetchOpts))
      );
      if (sharedSignal && sharedSignal.aborted) {
        throw createAbortError(sharedSignal.reason, 'CLIENT_ABORTED');
      }
      for (const settled of playlistResults) {
        if (settled.status !== 'fulfilled') continue;
        const songs = (settled.value.data?.songs || []).map(normalizeSong).filter((song) => song.saavn_id);
        allSongs.push(...songs);
      }

      if (allSongs.length < limit) {
        const fallbackQueries = ['Top Bollywood Hits 2026', 'Global Top Hits', 'Viral Songs 2026', 'Trending Pop'];
        const fallbackResults = await Promise.allSettled(
          fallbackQueries.map((q) => searchSongs(q, 15, fetchOpts))
        );
        if (sharedSignal && sharedSignal.aborted) {
          throw createAbortError(sharedSignal.reason, 'CLIENT_ABORTED');
        }
        for (const settled of fallbackResults) {
          if (settled.status !== 'fulfilled') continue;
          allSongs.push(...settled.value);
        }
      }

      return deduplicateSongs(allSongs, { deprioritizeCompilations: true }).slice(0, limit);
    }, { signal });
  } catch (error) {
    if (signal && signal.aborted) throw error;
    return [];
  }
}

module.exports = {
  DEFAULT_API_ENDPOINTS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_HEDGE_DELAY_MS,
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
