const { deduplicateSongs } = require('./deduplication');
const { createAbortError, createLinkedAbortController } = require('./requestDeadline');

const DEFAULT_API_ENDPOINTS = [
  'https://jiosaavn-api-taupe-phi.vercel.app/api',
  'https://saavn.dev/api',
  'https://jiosaavn-api-privatecvc2.vercel.app/api',
];

const DEFAULT_CB_FAILURE_THRESHOLD = 2;
const DEFAULT_CB_COOLDOWN_MS = 60 * 1000;
const DEFAULT_HEDGE_DELAY_MS = 650;

function getHedgeDelayMs(override) {
  if (Number.isFinite(override) && override > 0) return override;
  const envVal = Number(process.env.JIOSAAVN_HEDGE_DELAY_MS);
  if (Number.isFinite(envVal) && envVal > 0) return envVal;
  return DEFAULT_HEDGE_DELAY_MS;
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
const endpointHealth = new Map();
const lastEndpointByKey = new Map();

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

function attachWaiter(entry, signal) {
  if (!signal) {
    const token = Symbol('unbounded-waiter');
    entry.waiters.add(token);
    return entry.promise.finally(() => {
      entry.waiters.delete(token);
    });
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError('Catalog request aborted'));
  }
  const token = Symbol('signal-waiter');
  entry.waiters.add(token);

  return new Promise((resolve, reject) => {
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      entry.waiters.delete(token);
      if (entry.waiters.size === 0 && !entry.settled && !entry.controller.signal.aborted) {
        entry.controller.abort(signal.reason || createAbortError('All waiters aborted'));
      }
      reject(createAbortError('Catalog request aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    entry.promise.then(
      (value) => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', onAbort);
        entry.waiters.delete(token);
        resolve(value);
      },
      (err) => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', onAbort);
        entry.waiters.delete(token);
        reject(err);
      }
    );
  });
}

function withCacheAndCoalescing(key, ttlMs, fetcher, { bypassCache = false, signal = null } = {}) {
  if (signal && signal.aborted) {
    return Promise.reject(createAbortError('Catalog request aborted'));
  }
  if (!bypassCache) {
    const cached = getCached(key);
    if (cached.hit) return Promise.resolve(cached.value);
    if (inflight.has(key)) return attachWaiter(inflight.get(key), signal);
  }

  if (bypassCache) {
    return Promise.resolve()
      .then(() => fetcher(signal))
      .then((value) => {
        setCached(key, value, ttlMs);
        return value;
      });
  }

  const sharedController = new AbortController();
  const entry = {
    controller: sharedController,
    waiters: new Set(),
    settled: false,
    promise: null,
  };

  entry.promise = Promise.resolve()
    .then(() => fetcher(sharedController.signal))
    .then((value) => {
      entry.settled = true;
      setCached(key, value, ttlMs);
      return value;
    })
    .catch((err) => {
      entry.settled = true;
      throw err;
    })
    .finally(() => {
      if (inflight.get(key) === entry) {
        inflight.delete(key);
      }
    });

  entry.promise.catch(() => {});
  inflight.set(key, entry);
  return attachWaiter(entry, signal);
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
    signal = null,
    deadlineMs = null,
    hedgeDelayMs = null,
    enableHedge = true,
  } = options;

  if (signal && signal.aborted) {
    throw createAbortError('JioSaavn request aborted');
  }

  const computeEffectiveTimeout = () => {
    if (Number.isFinite(deadlineMs)) {
      const remaining = deadlineMs - now();
      if (remaining <= 0) return 0;
      return Math.max(1, Math.min(timeout, remaining));
    }
    return timeout;
  };

  const initialTimeout = computeEffectiveTimeout();
  if (initialTimeout <= 0) {
    throw new Error('JioSaavn request deadline exceeded');
  }

  if (typeof path === 'string' && path.startsWith('http')) {
    const linked = createLinkedAbortController(signal, initialTimeout);
    try {
      const response = await fetchImpl(path, { signal: linked.signal });
      if (!response.ok) throw new Error(`JioSaavn HTTP ${response.status}`);
      const json = await response.json();
      if (json && json.success === false) throw new Error(json.message || 'JioSaavn request failed');
      return { data: json, endpoint: path };
    } finally {
      linked.cleanup();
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

  const configuredHedge = getHedgeDelayMs(hedgeDelayMs);
  const effectiveHedgeDelay = Math.min(configuredHedge, Math.max(25, Math.floor(initialTimeout / 3)));

  return new Promise((resolve, reject) => {
    let settled = false;
    let nextIndex = 0;
    let hedgeTimer = null;
    let lastError = new Error('All JioSaavn upstream mirrors failed');
    const activeProbes = new Map();

    const clearHedgeTimer = () => {
      if (hedgeTimer) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
    };

    const abortOtherProbes = (winnerBase, reason, markCancelledByHedge) => {
      for (const [base, probe] of activeProbes.entries()) {
        if (base === winnerBase) continue;
        if (markCancelledByHedge) probe.cancelledByHedge = true;
        probe.cleanup();
        if (!probe.controller.signal.aborted) {
          probe.controller.abort(reason);
        }
      }
      activeProbes.clear();
    };

    const cleanupAll = () => {
      clearHedgeTimer();
      if (signal && onCallerAbort) {
        try { signal.removeEventListener('abort', onCallerAbort); } catch (_) {}
      }
    };

    const onCallerAbort = () => {
      if (settled) return;
      settled = true;
      cleanupAll();
      const abortErr = createAbortError('JioSaavn request aborted');
      abortOtherProbes(null, abortErr, false);
      reject(abortErr);
    };

    if (signal) {
      if (signal.aborted) {
        onCallerAbort();
        return;
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const launchProbe = (base) => {
      if (settled) return false;
      const probeTimeout = computeEffectiveTimeout();
      if (probeTimeout <= 0) {
        lastError = new Error('JioSaavn request deadline exceeded');
        return false;
      }

      const linked = createLinkedAbortController(signal, probeTimeout);
      const probe = {
        base,
        controller: linked.controller,
        cleanup: linked.cleanup,
        cancelledByHedge: false,
      };
      activeProbes.set(base, probe);

      const url = `${base}${path}`;
      Promise.resolve()
        .then(() => fetchImpl(url, { signal: linked.signal }))
        .then(async (response) => {
          if (!response.ok) throw new Error(`JioSaavn HTTP ${response.status}`);
          const json = await response.json();
          if (json && json.success === false) throw new Error(json.message || 'JioSaavn request failed');
          return json;
        })
        .then((json) => {
          probe.cleanup();
          if (settled) return;
          settled = true;
          cleanupAll();
          recordEndpointSuccess(base, now());
          abortOtherProbes(base, createAbortError('Hedged mirror won'), true);
          resolve({ data: json, endpoint: base });
        })
        .catch((error) => {
          probe.cleanup();
          activeProbes.delete(base);
          if (settled || probe.cancelledByHedge || (signal && signal.aborted)) return;

          lastError = error;
          recordEndpointFailure(base, error, now(), cbConfig);

          if (nextIndex < attemptOrder.length) {
            clearHedgeTimer();
            const launched = launchProbe(attemptOrder[nextIndex++]);
            if (!launched && activeProbes.size === 0) {
              settled = true;
              cleanupAll();
              reject(lastError);
            }
          } else if (activeProbes.size === 0) {
            settled = true;
            cleanupAll();
            reject(lastError);
          }
        });

      return true;
    };

    const started = launchProbe(attemptOrder[nextIndex++]);
    if (!started) {
      settled = true;
      cleanupAll();
      reject(lastError);
      return;
    }

    if (enableHedge !== false && nextIndex < attemptOrder.length) {
      hedgeTimer = setTimeout(() => {
        hedgeTimer = null;
        if (settled || (signal && signal.aborted) || nextIndex >= attemptOrder.length) return;
        launchProbe(attemptOrder[nextIndex++]);
      }, effectiveHedgeDelay);
    }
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
  timeout = 6000,
  endpoints,
  now,
  fetchImpl,
  signal = null,
  deadlineMs = null,
  hedgeDelayMs = null,
} = {}) {
  const altKey = preferAlternateForKey || cacheKey;
  const previousEndpoint = refresh && altKey ? lastEndpointByKey.get(altKey) : null;
  const deprioritizeEndpoints = previousEndpoint ? [previousEndpoint] : [];

  return withCacheAndCoalescing(
    cacheKey,
    ttlMs,
    async (effectiveSignal) => {
      const { data, endpoint } = await fetchJsonWithMeta(apiPath, {
        timeout,
        deprioritizeEndpoints,
        endpoints,
        now,
        fetchImpl,
        signal: effectiveSignal,
        deadlineMs,
        hedgeDelayMs,
      });
      if (altKey && endpoint) {
        setLastEndpoint(altKey, endpoint);
      }
      return data;
    },
    { bypassCache: Boolean(refresh), signal }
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
  const { signal = null, deadlineMs = null, timeout, hedgeDelayMs, endpoints, fetchImpl, now } = options || {};
  try {
    return await withCacheAndCoalescing(key, TTL.SEARCH_SONGS, async (effectiveSignal) => {
      const fetchCount = limit <= 3 ? Math.max(limit * 2, 5) : Math.min(limit * 2, 30);
      const data = await fetchJson(`/search/songs?query=${encodeURIComponent(query)}&limit=${fetchCount}`, {
        signal: effectiveSignal,
        deadlineMs,
        timeout,
        hedgeDelayMs,
        endpoints,
        fetchImpl,
        now,
      });
      const rawList = (data.data?.results || []).map(normalizeSong).filter((song) => song.saavn_id);
      return deduplicateSongs(rawList).slice(0, limit);
    }, { signal });
  } catch (error) {
    return [];
  }
}

async function getSong(saavnId, { refresh = false, signal = null, deadlineMs = null, timeout, hedgeDelayMs, endpoints, fetchImpl, now } = {}) {
  const safeId = String(saavnId || '').trim();
  const key = `song:${safeId}`;
  try {
    return await withCacheAndCoalescing(key, TTL.GET_SONG, async (effectiveSignal) => {
      const previousEndpoint = refresh ? lastEndpointByKey.get(key) : null;
      const { data, endpoint } = await fetchJsonWithMeta(`/songs/${encodeURIComponent(safeId)}`, {
        deprioritizeEndpoints: previousEndpoint ? [previousEndpoint] : [],
        signal: effectiveSignal,
        deadlineMs,
        timeout,
        hedgeDelayMs,
        endpoints,
        fetchImpl,
        now,
      });
      if (endpoint) setLastEndpoint(key, endpoint);
      const raw = Array.isArray(data.data) ? data.data[0] : data.data;
      return raw ? normalizeSong(raw) : null;
    }, { bypassCache: Boolean(refresh), signal });
  } catch (error) {
    return null;
  }
}

async function getSongSuggestions(saavnId, limit = 20, options = {}) {
  const key = `suggestions:${String(saavnId || '').trim()}:${limit}`;
  const { signal = null, deadlineMs = null, timeout, hedgeDelayMs, endpoints, fetchImpl, now } = options || {};
  try {
    return await withCacheAndCoalescing(key, TTL.SONG_SUGGESTIONS, async (effectiveSignal) => {
      const data = await fetchJson(`/songs/${encodeURIComponent(saavnId)}/suggestions`, {
        signal: effectiveSignal,
        deadlineMs,
        timeout,
        hedgeDelayMs,
        endpoints,
        fetchImpl,
        now,
      });
      const list = Array.isArray(data.data) ? data.data : (data.data?.results || []);
      const normalized = list.map(normalizeSong).filter((s) => s.saavn_id && s.saavn_id !== String(saavnId));
      return deduplicateSongs(normalized).slice(0, limit);
    }, { signal });
  } catch (error) {
    return [];
  }
}

async function getArtistTopSongs(artistName, limit = 20, options = {}) {
  const key = `artist:${String(artistName || '').trim().toLowerCase()}:${limit}`;
  const { signal = null, deadlineMs = null, timeout, hedgeDelayMs, endpoints, fetchImpl, now } = options || {};
  try {
    return await withCacheAndCoalescing(key, TTL.ARTIST_TOP_SONGS, async (effectiveSignal) => {
      const fetchOpts = { signal: effectiveSignal, deadlineMs, timeout, hedgeDelayMs, endpoints, fetchImpl, now };
      // First try searching artist to get artistId
      const artistSearch = await fetchJson(`/search/artists?query=${encodeURIComponent(artistName)}&limit=1`, fetchOpts).catch(() => null);
      if (effectiveSignal && effectiveSignal.aborted) return [];
      const artistId = artistSearch?.data?.results?.[0]?.id;
      if (artistId) {
        const artistData = await fetchJson(`/artists?id=${encodeURIComponent(artistId)}&songCount=${limit * 2}`, fetchOpts).catch(() => null);
        if (artistData?.data?.topSongs?.length) {
          const songs = artistData.data.topSongs.map(normalizeSong).filter((s) => s.saavn_id);
          return deduplicateSongs(songs).slice(0, limit);
        }
      }
      if (effectiveSignal && effectiveSignal.aborted) return [];
      // Fallback to song search by artist name
      return await searchSongs(`${artistName} top hits`, limit, fetchOpts);
    }, { signal });
  } catch (error) {
    return [];
  }
}

async function getTrending(limit = 25, options = {}) {
  const key = `trending:${limit}`;
  const { signal = null, deadlineMs = null, timeout, hedgeDelayMs, endpoints, fetchImpl, now } = options || {};
  try {
    return await withCacheAndCoalescing(key, TTL.TRENDING, async (effectiveSignal) => {
      const fetchOpts = { signal: effectiveSignal, deadlineMs, timeout, hedgeDelayMs, endpoints, fetchImpl, now };
      const trendingPlaylists = ['47599074', '1297282877', '1261305331', '158221835'];
      const allSongs = [];

      const playlistResults = await Promise.allSettled(
        trendingPlaylists.map((plId) => fetchJson(`/playlists?id=${plId}`, fetchOpts))
      );
      for (const settled of playlistResults) {
        if (settled.status !== 'fulfilled') continue;
        const songs = (settled.value.data?.songs || []).map(normalizeSong).filter((song) => song.saavn_id);
        allSongs.push(...songs);
      }

      if (allSongs.length < limit && !(effectiveSignal && effectiveSignal.aborted)) {
        const fallbackQueries = ['Top Bollywood Hits 2026', 'Global Top Hits', 'Viral Songs 2026', 'Trending Pop'];
        const fallbackResults = await Promise.allSettled(
          fallbackQueries.map((q) => searchSongs(q, 15, fetchOpts))
        );
        for (const settled of fallbackResults) {
          if (settled.status !== 'fulfilled') continue;
          allSongs.push(...settled.value);
        }
      }

      return deduplicateSongs(allSongs).slice(0, limit);
    }, { signal });
  } catch (error) {
    return [];
  }
}

module.exports = {
  DEFAULT_API_ENDPOINTS,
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
