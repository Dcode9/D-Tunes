const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { getRecommendations, PLAYLIST_TYPES } = require('./lib/recommendationEngine');
const { deduplicateSongs } = require('./lib/deduplication');
const store = require('./lib/jsonStore');
const {
  verifySupabaseJwt,
  isAuthRequired,
  normalizeUserId,
  buildCorsHeaders,
  buildSecurityHeaders,
  STREAM_HEALTH_MAX_BODY_BYTES,
} = require('./lib/apiSecurity');
const { ingestStreamHealthBatch } = require('./lib/streamHealthTelemetry');
const lyricsService = require('./lib/lyricsService');
const saavnClient = require('./lib/saavnClient');
const { handleStreamProxy } = require('./lib/streamProxy');
const trackCatalogService = require('./lib/trackCatalogService');
const { generateWrappedPersona } = require('./lib/wrappedPersonaService');
const {
  sendWelcomeEmailForToken,
  sendNewYear2027Campaign,
  renderNewYearBroadcastControlPage,
  authorizeNewYearBroadcast,
  unsubscribeByToken,
  renderUnsubscribePage,
} = require('./lib/emailService');
const {
  recommendationDeps,
  buildAutoplay,
  buildRecommendations,
  buildMixes,
  buildNewYearMixes,
  buildVibeMix,
  recordFeedback,
} = require('./lib/recommendationRoutes');
const {
  DEFAULT_CURATION_BUDGET_MS,
  DEFAULT_MIXES_BUDGET_MS,
  attachHttpRequestDeadline,
} = require('./lib/requestDeadline');

const brotliCompress = promisify(zlib.brotliCompress);
const gzipCompress = promisify(zlib.gzip);

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_ROOT = path.resolve(__dirname);
const PUBLIC_ROOT_REAL = fs.realpathSync(PUBLIC_ROOT);
const MAX_JSON_BODY_BYTES = 1024 * 1024;
const MAX_STATIC_CACHE_ENTRIES = 100;
const MIN_COMPRESS_BYTES = 1024;

const PUBLIC_STATIC_FILES = new Set([
  'index.html',
  'auth.html',
  'manifest.json',
  'robots.txt',
  'sitemap.xml',
  'favicon.ico',
  'apple-touch-icon.png',
  'DTunes.svg',
  'sw.js',
  'haptics.js',
  'googleb062d678bade36cb.html',
]);

const PUBLIC_STATIC_DIRS = new Set([
  'dist',
  'assets',
  'src',
  'about',
  'auth',
  'downloads',
  'feedback',
  'privacy_policy',
  'wrapped',
  '.well-known',
]);

const ALLOWED_EVENT_TYPES = new Set([
  'play_start', 'play_complete', 'skip', 'like', 'unlike',
  'search_play', 'playlist_add', 'repeat', 'queue_add',
]);

const PUBLIC_CACHEABLE_API_PATHS = new Set([
  '/api/music/lyrics',
  '/api/music/similar',
  '/api/music/artist-radio',
  '/api/music/spotify-playlist',
  '/api/catalog/search/songs',
  '/api/catalog/search/albums',
  '/api/catalog/search/artists',
  '/api/catalog/albums',
  '/api/catalog/artists',
  '/api/catalog/playlists',
  '/api/catalog/trending',
]);

const CATALOG_SONG_PATH_RE = /^\/api\/catalog\/songs\/[^/]+$/;
const DEFAULT_REFRESH_RATE_LIMIT_MAX = 30;
const DEFAULT_REFRESH_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_REFRESH_RATE_LIMIT_IPS = 1000;
const refreshRateLimitByIp = new Map();

const DEFAULT_SPOTIFY_RATE_LIMIT_MAX = 20;
const DEFAULT_SPOTIFY_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_SPOTIFY_RATE_LIMIT_IPS = 1000;
const MAX_SPOTIFY_URL_LENGTH = 512;
const MAX_SPOTIFY_ID_LENGTH = 64;
const DEFAULT_SPOTIFY_FETCH_TIMEOUT_MS = 8000;
const DEFAULT_SPOTIFY_MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const SPOTIFY_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_SPOTIFY_CACHE_ENTRIES = 100;
const SPOTIFY_URL_RE = /^(?:https?:\/\/)?(?:open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(?:embed\/)?|spotify:)(playlist|album|track)[/:]([a-zA-Z0-9]{1,64})(?:[/?#].*)?$/i;
const spotifyRateLimitByIp = new Map();
const spotifyPlaylistCache = new Map();
const spotifyPlaylistInflight = new Map();

function isRefreshableCatalogSongPath(pathname) {
  return typeof pathname === 'string' && CATALOG_SONG_PATH_RE.test(pathname);
}

function isRefreshRequested(searchParams) {
  if (!searchParams || typeof searchParams.get !== 'function') return false;
  const val = searchParams.get('refresh');
  return val === '1' || val === 'true';
}

function getClientIp(req) {
  const forwarded = req && req.headers && req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  const realIp = req && req.headers && req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return (req && req.socket && req.socket.remoteAddress) || 'unknown';
}

function getRefreshRateLimitConfig() {
  const rawMax = process.env.JIOSAAVN_REFRESH_RATE_LIMIT_MAX;
  const rawWindow = process.env.JIOSAAVN_REFRESH_RATE_LIMIT_WINDOW_MS;
  let max = DEFAULT_REFRESH_RATE_LIMIT_MAX;
  if (rawMax !== undefined && String(rawMax).trim() !== '') {
    const parsedMax = Number(rawMax);
    if (Number.isFinite(parsedMax) && parsedMax >= 0) max = parsedMax;
  }
  let windowMs = DEFAULT_REFRESH_RATE_LIMIT_WINDOW_MS;
  if (rawWindow !== undefined && String(rawWindow).trim() !== '') {
    const parsedWindow = Number(rawWindow);
    if (Number.isFinite(parsedWindow) && parsedWindow > 0) windowMs = parsedWindow;
  }
  return { max, windowMs };
}

function checkRefreshRateLimit(req, nowMs = Date.now()) {
  const { max, windowMs } = getRefreshRateLimitConfig();
  if (max === 0) return { allowed: true };
  const ip = getClientIp(req);
  const existing = refreshRateLimitByIp.get(ip);
  let entry;
  if (!existing || nowMs >= existing.resetAt) {
    entry = { count: 1, resetAt: nowMs + windowMs };
  } else {
    entry = { count: existing.count + 1, resetAt: existing.resetAt };
  }
  if (refreshRateLimitByIp.has(ip)) {
    refreshRateLimitByIp.delete(ip);
  } else if (refreshRateLimitByIp.size >= MAX_REFRESH_RATE_LIMIT_IPS) {
    const oldestIp = refreshRateLimitByIp.keys().next().value;
    if (oldestIp !== undefined) refreshRateLimitByIp.delete(oldestIp);
  }
  refreshRateLimitByIp.set(ip, entry);
  return { allowed: entry.count <= max };
}

function getSpotifyProxyConfig() {
  const parsePositiveInt = (raw, fallback, allowZero = false) => {
    if (raw !== undefined && String(raw).trim() !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && (allowZero ? parsed >= 0 : parsed > 0)) {
        return Math.floor(parsed);
      }
    }
    return fallback;
  };
  return {
    rateLimitMax: parsePositiveInt(process.env.SPOTIFY_PROXY_RATE_LIMIT_MAX, DEFAULT_SPOTIFY_RATE_LIMIT_MAX, true),
    rateLimitWindowMs: parsePositiveInt(process.env.SPOTIFY_PROXY_RATE_LIMIT_WINDOW_MS, DEFAULT_SPOTIFY_RATE_LIMIT_WINDOW_MS),
    timeoutMs: parsePositiveInt(process.env.SPOTIFY_PROXY_TIMEOUT_MS, DEFAULT_SPOTIFY_FETCH_TIMEOUT_MS),
    maxBodyBytes: parsePositiveInt(process.env.SPOTIFY_PROXY_MAX_BODY_BYTES, DEFAULT_SPOTIFY_MAX_BODY_BYTES),
  };
}

function checkSpotifyRateLimit(req, nowMs = Date.now()) {
  const { rateLimitMax: max, rateLimitWindowMs: windowMs } = getSpotifyProxyConfig();
  if (max === 0) return { allowed: true, retryAfterSeconds: 0 };
  const ip = getClientIp(req);
  const existing = spotifyRateLimitByIp.get(ip);
  let entry;
  if (!existing || nowMs >= existing.resetAt) {
    entry = { count: 1, resetAt: nowMs + windowMs };
  } else {
    entry = { count: existing.count + 1, resetAt: existing.resetAt };
  }
  if (spotifyRateLimitByIp.has(ip)) {
    spotifyRateLimitByIp.delete(ip);
  } else if (spotifyRateLimitByIp.size >= MAX_SPOTIFY_RATE_LIMIT_IPS) {
    const oldestIp = spotifyRateLimitByIp.keys().next().value;
    if (oldestIp !== undefined) spotifyRateLimitByIp.delete(oldestIp);
  }
  spotifyRateLimitByIp.set(ip, entry);
  const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
  return { allowed: entry.count <= max, retryAfterSeconds };
}

function parseSpotifyEmbedTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: 'url parameter is required' };
  }
  if (rawUrl.length > MAX_SPOTIFY_URL_LENGTH) {
    return { ok: false, error: 'Spotify URL is too long' };
  }
  const trimmed = rawUrl.trim();
  const match = trimmed.match(SPOTIFY_URL_RE);
  if (!match) {
    return { ok: false, error: 'Invalid Spotify URL' };
  }
  const type = match[1].toLowerCase();
  const id = match[2];
  if (!id || id.length > MAX_SPOTIFY_ID_LENGTH) {
    return { ok: false, error: 'Invalid Spotify URL' };
  }
  return { ok: true, type, id };
}

function getSpotifyCache(key, nowMs = Date.now()) {
  const cached = spotifyPlaylistCache.get(key);
  if (!cached) return null;
  if (nowMs >= cached.expiresAt) {
    spotifyPlaylistCache.delete(key);
    return null;
  }
  spotifyPlaylistCache.delete(key);
  spotifyPlaylistCache.set(key, cached);
  return cached.data;
}

function setSpotifyCache(key, data, nowMs = Date.now()) {
  if (spotifyPlaylistCache.has(key)) {
    spotifyPlaylistCache.delete(key);
  } else if (spotifyPlaylistCache.size >= MAX_SPOTIFY_CACHE_ENTRIES) {
    const oldestKey = spotifyPlaylistCache.keys().next().value;
    if (oldestKey !== undefined) spotifyPlaylistCache.delete(oldestKey);
  }
  spotifyPlaylistCache.set(key, { data, expiresAt: nowMs + SPOTIFY_CACHE_TTL_MS });
}

function createSpotifyProxyError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function isAbortOrTimeoutError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError' || err.code === 'ABORT_ERR') {
    return true;
  }
  if (err.cause && err.cause !== err) {
    return isAbortOrTimeoutError(err.cause);
  }
  return false;
}

async function readResponseTextWithLimit(fetchResponse, maxBytes) {
  if (fetchResponse && fetchResponse.headers && typeof fetchResponse.headers.get === 'function') {
    const rawLength = fetchResponse.headers.get('content-length');
    if (rawLength !== null && rawLength !== undefined && String(rawLength).trim() !== '') {
      const contentLength = Number(rawLength);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        if (fetchResponse.body && typeof fetchResponse.body.cancel === 'function') {
          await fetchResponse.body.cancel().catch(() => {});
        }
        throw createSpotifyProxyError(502, 'Spotify upstream response exceeded size limit', 'RESPONSE_TOO_LARGE');
      }
    }
  }

  if (fetchResponse && fetchResponse.body && typeof fetchResponse.body.getReader === 'function') {
    const reader = fetchResponse.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value === undefined || value === null) continue;
        const buf = Buffer.isBuffer(value)
          ? value
          : (typeof value === 'string'
            ? Buffer.from(value, 'utf8')
            : Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw createSpotifyProxyError(502, 'Spotify upstream response exceeded size limit', 'RESPONSE_TOO_LARGE');
        }
        chunks.push(buf);
      }
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }
    return Buffer.concat(chunks, totalBytes).toString('utf8');
  }

  if (fetchResponse && fetchResponse.body && typeof fetchResponse.body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of fetchResponse.body) {
      if (chunk === undefined || chunk === null) continue;
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : (typeof chunk === 'string'
          ? Buffer.from(chunk, 'utf8')
          : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        if (typeof fetchResponse.body.destroy === 'function') {
          try { fetchResponse.body.destroy(); } catch (_) {}
        }
        throw createSpotifyProxyError(502, 'Spotify upstream response exceeded size limit', 'RESPONSE_TOO_LARGE');
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks, totalBytes).toString('utf8');
  }

  const text = await fetchResponse.text();
  if (Buffer.byteLength(String(text || ''), 'utf8') > maxBytes) {
    throw createSpotifyProxyError(502, 'Spotify upstream response exceeded size limit', 'RESPONSE_TOO_LARGE');
  }
  return String(text || '');
}

function parseSpotifyEmbedHtml(html, type) {
  let title = `Spotify ${type}`;
  let tracks = [];

  const scriptMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (scriptMatch && scriptMatch[1]) {
    try {
      const json = JSON.parse(scriptMatch[1]);
      const pageProps = json.props?.pageProps;
      const stateData = pageProps?.state?.data;
      const entity = stateData?.entity || pageProps?.entity || stateData?.[type];
      if (entity) {
        title = entity.name || entity.title || title;
        const trackList = entity.trackList || stateData?.playlist?.trackList || stateData?.album?.trackList;
        if (Array.isArray(trackList)) {
          tracks = trackList.map((t) => {
            const songTitle = t.title || t.name || '';
            const subtitle = t.subtitle || (Array.isArray(t.artists) ? t.artists.map((a) => a.name).join(', ') : '');
            return { title: songTitle, artist: subtitle };
          }).filter((t) => t.title);
        } else if (type === 'track') {
          tracks = [{
            title: entity.name || entity.title || '',
            artist: entity.subtitle || (Array.isArray(entity.artists) ? entity.artists.map((a) => a.name).join(', ') : ''),
          }];
        }
      }
    } catch (parseErr) {
      console.warn('[Server Spotify] Parse __NEXT_DATA__ error:', parseErr);
    }
  }

  return { title, tracks };
}

async function fetchSpotifyEmbedData(type, id) {
  const cacheKey = `${type}:${id}`;
  const cached = getSpotifyCache(cacheKey);
  if (cached) return cached;
  if (spotifyPlaylistInflight.has(cacheKey)) {
    return spotifyPlaylistInflight.get(cacheKey);
  }

  const { timeoutMs, maxBodyBytes } = getSpotifyProxyConfig();
  const embedUrl = `https://open.spotify.com/embed/${type}/${id}`;

  const work = (async () => {
    const fetchResponse = await fetch(embedUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });

    if (!fetchResponse.ok) {
      if (fetchResponse.body && typeof fetchResponse.body.cancel === 'function') {
        await fetchResponse.body.cancel().catch(() => {});
      }
      throw createSpotifyProxyError(
        fetchResponse.status || 502,
        `Spotify embed returned HTTP ${fetchResponse.status}`,
        'UPSTREAM_HTTP_ERROR'
      );
    }

    const html = await readResponseTextWithLimit(fetchResponse, maxBodyBytes);
    const parsed = parseSpotifyEmbedHtml(html, type);
    setSpotifyCache(cacheKey, parsed);
    return parsed;
  })().finally(() => {
    spotifyPlaylistInflight.delete(cacheKey);
  });

  spotifyPlaylistInflight.set(cacheKey, work);
  return work;
}

function isPublicCacheableCatalogPath(pathname, searchParams) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/api/catalog/')) return false;
  if (pathname === '/api/catalog/stream-proxy') return false;
  if (isRefreshableCatalogSongPath(pathname) && isRefreshRequested(searchParams)) return false;
  if (PUBLIC_CACHEABLE_API_PATHS.has(pathname)) return true;
  if (/^\/api\/catalog\/songs\/[^/]+(?:\/suggestions)?$/.test(pathname)) return true;
  if (/^\/api\/catalog\/(?:albums|artists|playlists)\/[^/]+$/.test(pathname)) return true;
  return false;
}

const PUBLIC_API_CACHE_CONTROL = 'public, s-maxage=86400, stale-while-revalidate=604800';
const PRIVATE_API_CACHE_CONTROL = 'no-store, private';

const COMPRESSIBLE_EXTENSIONS = new Set([
  '.html', '.js', '.css', '.svg', '.json', '.xml', '.txt', '.map', '.webmanifest',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

// Bounded LRU cache for compressed/raw static assets: key -> Buffer
const staticAssetCache = new Map();

function getStaticCache(key) {
  if (!staticAssetCache.has(key)) return null;
  const value = staticAssetCache.get(key);
  staticAssetCache.delete(key);
  staticAssetCache.set(key, value);
  return value;
}

function setStaticCache(key, buffer) {
  if (staticAssetCache.has(key)) {
    staticAssetCache.delete(key);
  } else if (staticAssetCache.size >= MAX_STATIC_CACHE_ENTRIES) {
    const oldestKey = staticAssetCache.keys().next().value;
    if (oldestKey !== undefined) staticAssetCache.delete(oldestKey);
  }
  staticAssetCache.set(key, buffer);
}

function pickEncoding(req) {
  const header = req && req.headers && req.headers['accept-encoding'];
  if (typeof header !== 'string' || !header) return null;
  if (/\bbr\b/i.test(header)) return 'br';
  if (/\bgzip\b/i.test(header)) return 'gzip';
  return null;
}

function getAuthorizationHeader(req) {
  if (!req || !req.headers) return null;
  const header = req.headers.authorization || req.headers.Authorization;
  return typeof header === 'string' && header.trim().length > 0 ? header : null;
}

function resolveSearchParams(req, urlOrSearchParams) {
  if (urlOrSearchParams && typeof urlOrSearchParams.get === 'function') return urlOrSearchParams;
  if (urlOrSearchParams && urlOrSearchParams.searchParams && typeof urlOrSearchParams.searchParams.get === 'function') {
    return urlOrSearchParams.searchParams;
  }
  if (req && typeof req.url === 'string') {
    try {
      return new URL(req.url, 'http://localhost').searchParams;
    } catch (_) {}
  }
  return null;
}

function isPersonalizedRequest(req, urlOrSearchParams) {
  if (getAuthorizationHeader(req)) return true;
  const searchParams = resolveSearchParams(req, urlOrSearchParams);
  const rawUserId = searchParams && searchParams.get('userId');
  if (typeof rawUserId === 'string') {
    const trimmed = rawUserId.trim();
    if (trimmed.length > 0 && trimmed.toLowerCase() !== 'anonymous') {
      return true;
    }
  }
  return false;
}

function apiCacheControl(req, pathname, status, urlOrSearchParams) {
  const searchParams = resolveSearchParams(req, urlOrSearchParams);
  if (
    req &&
    req.method === 'GET' &&
    status >= 200 &&
    status < 300 &&
    (PUBLIC_CACHEABLE_API_PATHS.has(pathname) || isPublicCacheableCatalogPath(pathname, searchParams))
  ) {
    if (isRefreshableCatalogSongPath(pathname) && isRefreshRequested(searchParams)) return PRIVATE_API_CACHE_CONTROL;
    if ((pathname === '/api/music/similar' || pathname === '/api/music/artist-radio') && isPersonalizedRequest(req, urlOrSearchParams)) {
      return PRIVATE_API_CACHE_CONTROL;
    }
    return PUBLIC_API_CACHE_CONTROL;
  }
  return PRIVATE_API_CACHE_CONTROL;
}

function aiResponseHeaders(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const source = typeof payload.source === 'string' && payload.source ? payload.source : null;
  const degraded = typeof payload.degraded === 'boolean'
    ? payload.degraded
    : (source === 'fallback');
  if (!source && typeof payload.degraded !== 'boolean') return null;
  const headers = {};
  if (source) headers['x-dtunes-ai-source'] = source;
  headers['x-dtunes-degraded'] = degraded ? 'true' : 'false';
  return headers;
}

async function sendJson(res, status, body, req = res._dtunesReq, pathname = res._dtunesPathname, searchParams = res._dtunesUrl || res._dtunesSearchParams, extraHeaders = null) {
  if (!res || res.writableEnded || res.destroyed) return;
  const rawBuffer = Buffer.from(JSON.stringify(body), 'utf8');
  const encoding = rawBuffer.length > MIN_COMPRESS_BYTES ? pickEncoding(req) : null;
  const corsHeaders = buildCorsHeaders(req && req.headers && req.headers.origin, {
    existingVary: 'Accept-Encoding',
  });
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': apiCacheControl(req, pathname, status, searchParams),
    'x-content-type-options': 'nosniff',
    ...corsHeaders,
    ...(extraHeaders || {}),
  };

  let payload = rawBuffer;
  if (encoding === 'br' || encoding === 'gzip') {
    try {
      if (encoding === 'br') {
        payload = await brotliCompress(rawBuffer, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
        });
      } else {
        payload = await gzipCompress(rawBuffer, { level: 6 });
      }
      headers['content-encoding'] = encoding;
    } catch {
      payload = rawBuffer;
      delete headers['content-encoding'];
    }
  }

  if (res.writableEnded || res.destroyed) return;
  headers['content-length'] = payload.length;
  try {
    res.writeHead(status, headers);
    res.end(payload);
  } catch {
    if (!res.writableEnded && !res.destroyed) {
      try { res.end(); } catch {}
    }
  }
}

function getClientIp(req) {
  const forwarded = req && req.headers && req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  const remote = req && req.socket && req.socket.remoteAddress;
  if (typeof remote === 'string' && remote.trim()) {
    return remote.trim().slice(0, 64);
  }
  return 'unknown';
}

function sendCurationJson(res, status, body) {
  return sendJson(res, status, body, res._dtunesReq, res._dtunesPathname, res._dtunesSearchParams, aiResponseHeaders(body));
}

function bearerToken(req) {
  const header = getAuthorizationHeader(req);
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

// Identity for routes that only make sense for a signed-in listener (mixes are
// generated from a personal taste profile). Returns the verified Supabase user
// id, or null when the caller presents no valid token. Never falls back to a
// client-supplied id.

// Which client is asking. Never a user setting: the server decides from what
// the client sends, so the same listener gets the web set in a browser and the
// short set in the Android app.
function resolveClientPlatform(req, body) {
  const explicit = (body && typeof body.platform === 'string' && body.platform)
    || (req && req.headers && (req.headers['x-dtunes-platform'] || req.headers['x-client-platform']))
    || '';
  const value = String(explicit).toLowerCase().trim();
  if (value) {
    if (value.includes('android')) return 'android';
    if (value.includes('ios')) return 'ios';
    if (value.includes('web')) return 'web';
  }
  const agent = String((req && req.headers && req.headers['user-agent']) || '').toLowerCase();
  if (agent.includes('d-tunes-android') || agent.includes('okhttp') || agent.includes('dalvik')) return 'android';
  if (agent.includes('d-tunes-ios') || agent.includes('cfnetwork')) return 'ios';
  return 'web';
}

async function resolveVerifiedUserId(req) {
  const authorization = getAuthorizationHeader(req);
  if (!authorization) return null;
  return verifySupabaseJwt(authorization).catch(() => null);
}

// Legacy identity for the shipped Android app only. That app version cannot
// send a Supabase token (its HTTP layer posts a JSON body with userId and no
// Authorization header), so the verified-token gate returns 401 for every mix
// request it makes. Until an app release carries the token, a request that
// identifies itself as the Android client may name its own userId here.
// This is weaker identity than a verified token and it is NOT the real fix:
// the real fix is the app sending the token, tracked as the next Android
// release item. Never use this for anything that writes, registers or records.
function resolveLegacyAndroidUserId(req, body) {
  if (resolveClientPlatform(req, body) !== 'android') return null;
  const supplied = body && body.userId;
  if (typeof supplied !== 'string' || !supplied.trim()) return null;
  const normalized = normalizeUserId(supplied);
  return normalized === 'anonymous' ? null : normalized;
}

async function resolveUserId(req, supplied) {
  const authorization = getAuthorizationHeader(req);
  if (isAuthRequired()) {
    return verifySupabaseJwt(authorization);
  }
  // Auth is optional here: a caller that presents a verifiable Supabase token is
  // identified by that token, so taste is read for the real listener instead of
  // whatever id the client sent. Signed-out callers keep the old behaviour.
  if (authorization) {
    const verifiedUserId = await verifySupabaseJwt(authorization).catch(() => null);
    if (verifiedUserId) return verifiedUserId;
  }
  return normalizeUserId(supplied);
}

function bodyTooLargeError() {
  const error = new Error('Request body too large');
  error.status = 413;
  return error;
}

function isBodyTooLarge(value, maxBytes = MAX_JSON_BODY_BYTES) {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8') > maxBytes;
  } catch (error) {
    return false;
  }
}

function parseBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') {
      return isBodyTooLarge(req.body, maxBytes)
        ? Promise.reject(bodyTooLargeError())
        : Promise.resolve(req.body);
    }
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > maxBytes) return Promise.reject(bodyTooLargeError());
      try {
        const parsed = req.body ? JSON.parse(req.body) : {};
        return Promise.resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (error) { return Promise.reject(error); }
    }
  }
  return new Promise((resolve, reject) => {
    let raw = '';
    let bytes = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk, 'utf8') : chunk.length;
      if (bytes > maxBytes) {
        settled = true;
        reject(bodyTooLargeError());
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (error) { reject(error); }
    });
    req.on('error', (err) => {
      if (!settled) { settled = true; reject(err); }
    });
  });
}

function parseBodyAllowInvalid(req) {
  return parseBody(req).catch((error) => {
    if (error && error.status === 413) throw error;
    return {};
  });
}

function toIdArray(value) {
  return Array.isArray(value) ? value.map(String) : [];
}

async function handleApi(req, res, url) {
  res._dtunesReq = req;
  res._dtunesPathname = url.pathname;
  res._dtunesUrl = url;
  res._dtunesSearchParams = url.searchParams;

  if (req.method === 'OPTIONS') {
    const corsHeaders = buildCorsHeaders(req && req.headers && req.headers.origin, {
      preflight: true,
    });
    res.writeHead(204, {
      ...corsHeaders,
      'cache-control': PRIVATE_API_CACHE_CONTROL,
    });
    return res.end();
  }

  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_BODY_BYTES) {
      if (typeof req.resume === 'function') req.resume();
      return sendJson(res, 413, { error: 'Request body too large' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/email/welcome') {
    const token = bearerToken(req);
    const result = await sendWelcomeEmailForToken(token);
    if (!result.ok) {
      return sendJson(res, result.status || 500, { ok: false, error: result.error });
    }
    return sendJson(res, 200, {
      ok: true,
      sent: Boolean(result.sent),
      alreadySent: Boolean(result.alreadySent),
      id: result.id || null,
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/email/broadcast/new-year-2027') {
    // The control page is admin-only, the same way the send is: without a
    // verified admin token it must not render at all.
    const pageToken = bearerToken(req) || url.searchParams.get('access_token') || '';
    const pageAuth = await authorizeNewYearBroadcast(pageToken);
    if (!pageAuth.ok) {
      return sendJson(res, pageAuth.status || 401, { ok: false, error: pageAuth.error || 'Unauthorized' });
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(renderNewYearBroadcastControlPage(pageToken));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/email/broadcast/new-year-2027') {
    const token = bearerToken(req);
    const dryRun = url.searchParams.get('dryRun') === '1' || url.searchParams.get('dryRun') === 'true';
    const testOnly = url.searchParams.get('testOnly') === '1' || url.searchParams.get('testOnly') === 'true';
    const sendNow = url.searchParams.get('now') === '1' || url.searchParams.get('now') === 'true';
    const scheduledAt = sendNow ? '' : (url.searchParams.get('scheduledAt') || undefined);
    const result = await sendNewYear2027Campaign(token, { dryRun, testOnly, scheduledAt });
    if (!result.ok) {
      return sendJson(res, result.status || 500, { ok: false, error: result.error });
    }
    return sendJson(res, 200, result);
  }

  if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/api/email/unsubscribe') {
    const token = url.searchParams.get('token') || '';
    const result = await unsubscribeByToken(token);
    if (req.method === 'POST') {
      if (!result.ok) {
        return sendJson(res, result.status || 400, { ok: false, error: result.error });
      }
      return sendJson(res, 200, { ok: true, unsubscribed: true });
    }
    const html = renderUnsubscribePage({
      ok: result.ok,
      message: result.ok
        ? "You won't receive future D'Tunes marketing emails. You can still use D'Tunes anytime."
        : 'This unsubscribe link is invalid or has already expired.',
    });
    res.writeHead(result.ok ? 200 : (result.status || 400), {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/telemetry/stream-health') {
    const declaredLength = Number(req.headers && req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > STREAM_HEALTH_MAX_BODY_BYTES) {
      if (typeof req.resume === 'function') req.resume();
      return sendJson(res, 413, { error: 'Request body too large' });
    }
    let body;
    try {
      body = await parseBody(req, STREAM_HEALTH_MAX_BODY_BYTES);
    } catch (error) {
      if (error && error.status === 413) {
        return sendJson(res, 413, { error: 'Request body too large' });
      }
      return sendJson(res, 400, { error: 'Invalid JSON payload' });
    }
    const result = await ingestStreamHealthBatch(body, {
      authorization: req.headers && req.headers.authorization,
    });
    if (!result.ok) {
      return sendJson(res, result.status || 400, { error: result.error });
    }
    return sendJson(res, 202, { accepted: result.accepted, persisted: result.persisted });
  }

  if (req.method === 'POST' && url.pathname === '/api/music/event') {
    const body = await parseBody(req);
    const songId = body.songSaavnId !== undefined
      ? body.songSaavnId
      : (body.song && (body.song.saavn_id !== undefined ? body.song.saavn_id : body.song.id));
    const validUserId = typeof body.userId === 'string' && body.userId.trim().length > 0;
    const validEventType = typeof body.eventType === 'string' && ALLOWED_EVENT_TYPES.has(body.eventType);
    const validSongId = typeof songId === 'string' && songId.trim().length > 0;
    if (!validUserId || !validEventType || !validSongId) {
      return sendJson(res, 400, { error: 'userId, eventType, and songSaavnId/song are required' });
    }
    const resolvedUserId = await resolveUserId(req, body.userId);
    if (!resolvedUserId) return sendJson(res, 401, { error: 'Unauthorized' });
    body.userId = resolvedUserId;
    const event = store.recordEvent(body);
    return sendJson(res, 201, { event });
  }

  if (req.method === 'POST' && url.pathname === '/api/music/recalculate-profile') {
    const body = await parseBody(req);
    const userId = await resolveUserId(req, body.userId || url.searchParams.get('userId'));
    if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
    return sendJson(res, 200, { profile: store.rebuildUserTasteProfile(userId) });
  }

  if (req.method === 'POST' && url.pathname === '/api/music/recommendations') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_CURATION_BUDGET_MS });
    try {
      const body = await parseBodyAllowInvalid(req);
      if (reqCtx.signal.aborted) return;
      const userId = await resolveUserId(req, body.userId);
      if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
      body.userId = userId;
      const result = await buildRecommendations(body, {
        accessToken: bearerToken(req),
        signal: reqCtx.signal,
        deadlineMs: reqCtx.deadlineMs,
      });
      if (reqCtx.signal.aborted) return;
      return sendJson(res, 200, result);
    } finally {
      reqCtx.cleanup();
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/music/mixes') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_MIXES_BUDGET_MS });
    try {
      const body = await parseBodyAllowInvalid(req);
      if (reqCtx.signal.aborted) return;
      // Mixes are personal: a guest gets none. No hardcoded fallback list and no
      // mix generated from an unknown taste.
      const verifiedId = await resolveVerifiedUserId(req);
      // See resolveLegacyAndroidUserId: the shipped Android app cannot send a
      // token yet, so it keeps the pre-gate identity for these read-only mixes.
      const userId = verifiedId || resolveLegacyAndroidUserId(req, body);
      if (!userId) {
        return sendJson(res, 401, {
          error: 'Sign in to get your mixes',
          code: 'auth_required',
          requiresAuth: true,
          mixes: []
        });
      }
      body.userId = userId;
      const result = await buildMixes(body, {
        accessToken: bearerToken(req),
        signal: reqCtx.signal,
        deadlineMs: reqCtx.deadlineMs,
      });
      if (reqCtx.signal.aborted) return;
      return sendCurationJson(res, 200, result);
    } finally {
      reqCtx.cleanup();
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/music/new-year-2027') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_MIXES_BUDGET_MS });
    try {
      const body = await parseBodyAllowInvalid(req);
      if (reqCtx.signal.aborted) return;
      // The New Year layer is personal like the mixes: guests get nothing.
      const verifiedId = await resolveVerifiedUserId(req);
      // Same legacy path as /api/music/mixes, same scope: read-only mixes.
      const userId = verifiedId || resolveLegacyAndroidUserId(req, body);
      if (!userId) {
        return sendJson(res, 401, {
          error: 'Sign in for your New Year mix',
          code: 'auth_required',
          requiresAuth: true,
          mixes: []
        });
      }
      body.userId = userId;
      // The Android app is a native client on its own release cadence, so it
      // gets a shorter set than the web shelf. The client identifies itself:
      // an explicit platform field or header wins, otherwise the app's OkHttp
      // user agent is the only signal we have.
      const result = await buildNewYearMixes(body, {
        accessToken: bearerToken(req),
        platform: resolveClientPlatform(req, body),
        signal: reqCtx.signal,
        deadlineMs: reqCtx.deadlineMs,
      });
      if (reqCtx.signal.aborted) return;
      return sendJson(res, 200, result);
    } finally {
      reqCtx.cleanup();
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/music/vibe-mix') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_CURATION_BUDGET_MS });
    try {
      const body = await parseBodyAllowInvalid(req);
      if (reqCtx.signal.aborted) return;
      const userId = await resolveUserId(req, body.userId);
      if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
      body.userId = userId;
      const result = await buildVibeMix(body, {
        accessToken: bearerToken(req),
        signal: reqCtx.signal,
        deadlineMs: reqCtx.deadlineMs,
      });
      if (reqCtx.signal.aborted) return;
      return sendCurationJson(res, 200, result);
    } finally {
      reqCtx.cleanup();
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/music/wrapped-persona') {
    const body = await parseBodyAllowInvalid(req);
    const userId = await resolveUserId(req, body.userId);
    if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
    body.userId = userId;
    const callerKey = isAuthRequired() ? `user:${userId}` : `ip:${getClientIp(req)}`;
    const result = await generateWrappedPersona(body || {}, { callerKey });
    if (result && result.rateLimited) {
      return sendCurationJson(res, 429, {
        error: 'Too many requests',
        persona: result.persona,
        source: result.source,
        degraded: true,
        fallbackReason: result.fallbackReason || 'rate_limited',
      });
    }
    return sendCurationJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/music/feedback') {
    const body = await parseBodyAllowInvalid(req);
    const userId = await resolveUserId(req, body.userId);
    if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
    body.userId = userId;
    return sendJson(res, 200, await recordFeedback(body));
  }

  if (req.method === 'GET' && url.pathname === '/api/music/recommendations') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_CURATION_BUDGET_MS });
    try {
      const userId = await resolveUserId(req, url.searchParams.get('userId'));
      if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
      const type = url.searchParams.get('type') || PLAYLIST_TYPES.FOR_YOU;
      const limit = Number(url.searchParams.get('limit') || 25);
      const deps = await recommendationDeps(
        { language: url.searchParams.get('language') },
        { userId, accessToken: bearerToken(req), signal: reqCtx.signal, deadlineMs: reqCtx.deadlineMs }
      );
      const songs = await getRecommendations(userId, { limit, playlistType: type, language: url.searchParams.get('language') }, deps);
      if (reqCtx.signal.aborted) return;
      return sendJson(res, 200, { songs: deduplicateSongs(songs) });
    } finally {
      reqCtx.cleanup();
    }
  }

  if ((req.method === 'POST' || req.method === 'GET') && url.pathname === '/api/music/autoplay') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_CURATION_BUDGET_MS });
    try {
      const body = req.method === 'POST' ? await parseBodyAllowInvalid(req) : {};
      if (reqCtx.signal.aborted) return;
      const params = url.searchParams;
      const normalized = {
        ...body,
        seedSongId: body.seedSongId || body.songId || params.get('seedSongId') || params.get('songId') || undefined,
        userId: body.userId || params.get('userId') || 'anonymous',
        language: body.language || params.get('language') || undefined,
        limit: Number(body.limit || params.get('limit') || 10),
        currentQueueIds: toIdArray(body.currentQueueIds || params.getAll('currentQueueIds')),
        excludedSongIds: toIdArray(body.excludedSongIds || params.getAll('excludedSongIds')),
      };
      const userId = await resolveUserId(req, normalized.userId);
      if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
      normalized.userId = userId;
      const result = await buildAutoplay(normalized, {
        accessToken: bearerToken(req),
        signal: reqCtx.signal,
        deadlineMs: reqCtx.deadlineMs,
      });
      if (reqCtx.signal.aborted) return;
      return sendCurationJson(res, 200, result);
    } finally {
      reqCtx.cleanup();
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/music/similar') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_CURATION_BUDGET_MS });
    try {
      const seedSongId = url.searchParams.get('songId');
      const limit = Number(url.searchParams.get('limit') || 25);
      const language = (url.searchParams.get('language') || '').trim() || undefined;
      const deps = await recommendationDeps({ seedSongId, language }, { signal: reqCtx.signal, deadlineMs: reqCtx.deadlineMs });
      const songs = await getRecommendations('anonymous', { limit, playlistType: PLAYLIST_TYPES.SIMILAR, seedSongId, language }, deps);
      if (reqCtx.signal.aborted) return;
      return sendJson(res, 200, { songs: deduplicateSongs(songs) });
    } finally {
      reqCtx.cleanup();
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/music/artist-radio') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_CURATION_BUDGET_MS });
    try {
      const seedArtist = url.searchParams.get('artist');
      const userId = await resolveUserId(req, url.searchParams.get('userId'));
      if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
      const limit = Number(url.searchParams.get('limit') || 25);
      const language = (url.searchParams.get('language') || '').trim() || undefined;
      const deps = await recommendationDeps({ seedArtist, language }, { userId, accessToken: bearerToken(req), signal: reqCtx.signal, deadlineMs: reqCtx.deadlineMs });
      const songs = await getRecommendations(userId, { limit, playlistType: PLAYLIST_TYPES.ARTIST_RADIO, seedArtist, language }, deps);
      if (reqCtx.signal.aborted) return;
      return sendJson(res, 200, { songs: deduplicateSongs(songs) });
    } finally {
      reqCtx.cleanup();
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/music/playlist') {
    const reqCtx = attachHttpRequestDeadline(req, res, { budgetMs: DEFAULT_CURATION_BUDGET_MS });
    try {
      const type = url.searchParams.get('type') || PLAYLIST_TYPES.LATE_NIGHT;
      const userId = await resolveUserId(req, url.searchParams.get('userId'));
      if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
      const limit = Number(url.searchParams.get('limit') || 25);
      const deps = await recommendationDeps(
        { language: url.searchParams.get('language') },
        { userId, accessToken: bearerToken(req), signal: reqCtx.signal, deadlineMs: reqCtx.deadlineMs }
      );
      const songs = await getRecommendations(userId, { limit, playlistType: type, language: url.searchParams.get('language') }, deps);
      if (reqCtx.signal.aborted) return;
      return sendJson(res, 200, { songs: deduplicateSongs(songs) });
    } finally {
      reqCtx.cleanup();
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/music/lyrics') {
    const track = url.searchParams.get('track') || url.searchParams.get('track_name') || url.searchParams.get('title') || url.searchParams.get('name');
    const artist = url.searchParams.get('artist') || url.searchParams.get('artist_name') || url.searchParams.get('primary_artists') || '';
    const album = url.searchParams.get('album') || '';
    const duration = Number(url.searchParams.get('duration') || 0);

    if (!track) {
      return sendJson(res, 400, { error: 'track or title parameter is required' });
    }

    try {
      const result = await lyricsService.fetchLyrics({ track, artist, album, duration });
      return sendJson(res, 200, {
        lyrics: result,
        success: Boolean(result && (result.syncedLyrics || result.plainLyrics || result.instrumental))
      });
    } catch (err) {
      return sendJson(res, err.status || 500, { error: err.message || 'Failed to fetch lyrics' });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/music/spotify-playlist') {
    const rateLimit = checkSpotifyRateLimit(req);
    if (!rateLimit.allowed) {
      return sendJson(
        res,
        429,
        { error: 'Too many Spotify playlist requests' },
        undefined,
        undefined,
        undefined,
        { 'retry-after': String(rateLimit.retryAfterSeconds) }
      );
    }

    const rawUrl = url.searchParams.get('url');
    const parsedTarget = parseSpotifyEmbedTarget(rawUrl);
    if (!parsedTarget.ok) {
      return sendJson(res, 400, { error: parsedTarget.error });
    }

    try {
      const { title, tracks } = await fetchSpotifyEmbedData(parsedTarget.type, parsedTarget.id);
      return sendJson(res, 200, { ok: true, title, tracks });
    } catch (err) {
      if (isAbortOrTimeoutError(err)) {
        return sendJson(res, 504, { error: 'Spotify upstream request timed out' });
      }
      if (err && typeof err.status === 'number' && err.status >= 400 && err.status < 600) {
        return sendJson(res, err.status, { error: err.message || 'Failed to fetch Spotify playlist' });
      }
      return sendJson(res, 502, { error: (err && err.message) || 'Failed to fetch Spotify playlist' });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/config/youtube') {
    const DEFAULT_YOUTUBE_CLIENT_ID = '906225273455-bu2ec4j3rmverrq7mojos30fsa2bk0va.apps.googleusercontent.com';
    const hasOverride = process.env.YOUTUBE_CLIENT_ID !== undefined || process.env.GOOGLE_YOUTUBE_CLIENT_ID !== undefined;
    const rawClientId = process.env.YOUTUBE_CLIENT_ID !== undefined
      ? process.env.YOUTUBE_CLIENT_ID
      : (process.env.GOOGLE_YOUTUBE_CLIENT_ID !== undefined ? process.env.GOOGLE_YOUTUBE_CLIENT_ID : '');
    const clientId = String(hasOverride ? rawClientId : DEFAULT_YOUTUBE_CLIENT_ID).trim();
    return sendJson(res, 200, {
      ok: true,
      configured: Boolean(clientId),
      clientId,
      scope: 'https://www.googleapis.com/auth/youtube.readonly',
    });
  }

  if (url.pathname === '/api/catalog/stream-proxy') {
    return await handleStreamProxy(req, res, url, { sendJson });
  }

  if (req.method === 'POST' && url.pathname === '/api/catalog/tracks/register') {
    const verifiedUserId = await trackCatalogService.authenticateRequest(
      req.headers && req.headers.authorization
    );
    if (!verifiedUserId) {
      return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    }
    let body;
    try {
      body = await parseBody(req);
    } catch (err) {
      if (err && err.status === 413) {
        return sendJson(res, 413, { ok: false, error: 'Request body too large' });
      }
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
    }
    const result = await trackCatalogService.registerCatalogTracks(body);
    const { status, ...payload } = result;
    return sendJson(res, status || (result.ok ? 200 : 500), payload);
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/catalog/')) {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    if (typeof res.on === 'function') {
      res.on('close', onClose);
    }
    const signal = controller.signal;
    try {
      if (url.pathname === '/api/catalog/health') {
        const shouldProbe = url.searchParams.get('probe') === '1' || url.searchParams.get('probe') === 'true';
        if (shouldProbe) {
          const probeReport = saavnClient.recordProbeReport(await saavnClient.probeMirrors());
          return sendJson(res, probeReport.healthyCount > 0 ? 200 : 503, probeReport);
        }
        // The default report now includes the last real search probe, so the
        // status reflects whether search actually returns songs rather than
        // only whether requests got an HTTP response.
        const health = saavnClient.getCatalogHealth();
        return sendJson(res, health.status === 'unhealthy' ? 503 : 200, health);
      }

      if (url.pathname === '/api/catalog/search/songs') {
        const query = url.searchParams.get('query') || url.searchParams.get('q') || '';
        if (!query.trim()) return sendJson(res, 400, { error: 'query parameter is required' });
        const limit = Number(url.searchParams.get('limit') || 20);
        const data = await saavnClient.proxySearchSongs(query, limit, { signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, data);
      }

      if (url.pathname === '/api/catalog/search/albums') {
        const query = url.searchParams.get('query') || url.searchParams.get('q') || '';
        if (!query.trim()) return sendJson(res, 400, { error: 'query parameter is required' });
        const limit = Number(url.searchParams.get('limit') || 8);
        const data = await saavnClient.proxySearchAlbums(query, limit, { signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, data);
      }

      if (url.pathname === '/api/catalog/search/artists') {
        const query = url.searchParams.get('query') || url.searchParams.get('q') || '';
        if (!query.trim()) return sendJson(res, 400, { error: 'query parameter is required' });
        const limit = Number(url.searchParams.get('limit') || 8);
        const data = await saavnClient.proxySearchArtists(query, limit, { signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, data);
      }

      const suggestionsMatch = url.pathname.match(/^\/api\/catalog\/songs\/([^/]+)\/suggestions$/);
      if (suggestionsMatch) {
        let songId;
        try { songId = decodeURIComponent(suggestionsMatch[1]); } catch { return sendJson(res, 400, { error: 'Invalid song id' }); }
        const limit = Number(url.searchParams.get('limit') || 20);
        const data = await saavnClient.proxySongSuggestions(songId, limit, { signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, data);
      }

      const songMatch = url.pathname.match(/^\/api\/catalog\/songs\/([^/]+)$/);
      if (songMatch) {
        let songId;
        try { songId = decodeURIComponent(songMatch[1]); } catch { return sendJson(res, 400, { error: 'Invalid song id' }); }
        const refresh = isRefreshRequested(url.searchParams);
        if (refresh && !checkRefreshRateLimit(req).allowed) {
          return sendJson(res, 429, { success: false, error: 'Too many refresh requests' });
        }
        const data = await saavnClient.proxySongDetails(songId, { refresh, signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, data);
      }

      const albumMatch = url.pathname.match(/^\/api\/catalog\/albums(?:\/([^/]+))?$/);
      if (albumMatch) {
        const rawId = albumMatch[1] || url.searchParams.get('id') || '';
        let albumId;
        try { albumId = albumMatch[1] ? decodeURIComponent(rawId) : rawId; } catch { return sendJson(res, 400, { error: 'Invalid album id' }); }
        if (!albumId.trim()) return sendJson(res, 400, { error: 'id parameter is required' });
        const data = await saavnClient.proxyAlbumDetails(albumId, { signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, data);
      }

      const artistMatch = url.pathname.match(/^\/api\/catalog\/artists(?:\/([^/]+))?$/);
      if (artistMatch) {
        const rawId = artistMatch[1] || url.searchParams.get('id') || '';
        let artistId;
        try { artistId = artistMatch[1] ? decodeURIComponent(rawId) : rawId; } catch { return sendJson(res, 400, { error: 'Invalid artist id' }); }
        if (!artistId.trim()) return sendJson(res, 400, { error: 'id parameter is required' });
        const songCount = url.searchParams.get('songCount');
        const data = await saavnClient.proxyArtistDetails(artistId, { songCount, signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, data);
      }

      const playlistMatch = url.pathname.match(/^\/api\/catalog\/playlists(?:\/([^/]+))?$/);
      if (playlistMatch) {
        const rawId = playlistMatch[1] || url.searchParams.get('id') || '';
        let playlistId;
        try { playlistId = playlistMatch[1] ? decodeURIComponent(rawId) : rawId; } catch { return sendJson(res, 400, { error: 'Invalid playlist id' }); }
        if (!playlistId.trim()) return sendJson(res, 400, { error: 'id parameter is required' });
        const data = await saavnClient.proxyPlaylistDetails(playlistId, { signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, data);
      }

      if (url.pathname === '/api/catalog/trending') {
        const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit') || 25)));
        const songs = await saavnClient.getTrending(limit, { signal });
        if (signal.aborted || res.writableEnded) return;
        return sendJson(res, 200, { success: true, data: { songs } });
      }
    } catch (err) {
      if (signal.aborted || res.writableEnded) return;
      return sendJson(res, 502, { success: false, error: err.message || 'Catalog upstream unavailable' });
    } finally {
      if (typeof res.off === 'function') {
        res.off('close', onClose);
      } else if (typeof res.removeListener === 'function') {
        res.removeListener('close', onClose);
      }
    }
  }

  return sendJson(res, 404, { error: 'Not found' });
}

function staticCacheControl(pathname, ext) {
  if (pathname.startsWith('/dist/')) {
    return 'public, max-age=31536000, immutable';
  }
  if (pathname.startsWith('/assets/')) {
    return 'public, max-age=86400, stale-while-revalidate=604800';
  }
  if (pathname === '/sw.js') {
    return 'no-cache, no-store, must-revalidate';
  }
  if (ext === '.html') {
    return 'no-cache';
  }
  return 'public, max-age=3600';
}

function etagMatches(ifNoneMatch, etag) {
  if (typeof ifNoneMatch !== 'string' || !ifNoneMatch) return false;
  if (ifNoneMatch.trim() === '*') return true;
  return ifNoneMatch.split(',').some((tag) => tag.trim() === etag);
}

function isWithinRoot(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function isAllowedStaticRelPath(relPath) {
  if (!relPath || relPath === '.') return false;
  const segments = relPath.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === '.' || seg === '..') return false;
    if (seg.startsWith('.') && !(i === 0 && seg === '.well-known')) {
      return false;
    }
  }
  if (segments.length === 1) {
    return PUBLIC_STATIC_FILES.has(segments[0]) || PUBLIC_STATIC_DIRS.has(segments[0]);
  }
  return PUBLIC_STATIC_DIRS.has(segments[0]);
}

async function serveStatic(req, res, url) {
  const ALIASES = {
    '/download': '/downloads/index.html',
    '/downloads': '/downloads/index.html',
    '/wrapped': '/wrapped/index.html',
    '/wrapped/': '/wrapped/index.html',
  };

  if (typeof url.pathname !== 'string' || url.pathname.includes('\0')) {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  let requested;
  try {
    requested = url.pathname === '/'
      ? '/index.html'
      : (ALIASES[url.pathname] || decodeURIComponent(url.pathname));
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  if (requested.includes('\0') || /%[0-9a-fA-F]{2}/.test(requested)) {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  const normalizedRelInput = requested.replace(/\\/g, '/').replace(/^\/+/, '');
  let filePath = path.resolve(PUBLIC_ROOT, normalizedRelInput);
  if (!isWithinRoot(PUBLIC_ROOT, filePath)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  const lexicalRelPath = path.relative(PUBLIC_ROOT, filePath).split(path.sep).join('/');
  if (!isAllowedStaticRelPath(lexicalRelPath)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  let stat;
  try {
    stat = await fs.promises.stat(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      stat = await fs.promises.stat(filePath);
    }
    if (!stat.isFile()) {
      res.writeHead(404);
      return res.end('Not found');
    }
  } catch {
    res.writeHead(404);
    return res.end('Not found');
  }

  let realPath;
  try {
    realPath = await fs.promises.realpath(filePath);
  } catch {
    res.writeHead(404);
    return res.end('Not found');
  }

  if (!isWithinRoot(PUBLIC_ROOT_REAL, realPath)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  const realRelPath = path.relative(PUBLIC_ROOT_REAL, realPath).split(path.sep).join('/');
  if (!isAllowedStaticRelPath(realRelPath)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  const ext = path.extname(realPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = staticCacheControl(url.pathname, ext);
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const isCompressible = COMPRESSIBLE_EXTENSIONS.has(ext);

  if (etagMatches(req.headers && req.headers['if-none-match'], etag)) {
    const headers304 = {
      ...buildSecurityHeaders(),
      etag,
      'cache-control': cacheControl,
    };
    if (isCompressible) headers304.vary = 'Accept-Encoding';
    res.writeHead(304, headers304);
    return res.end();
  }

  const encoding = isCompressible && stat.size > MIN_COMPRESS_BYTES ? pickEncoding(req) : null;
  const cacheKey = `${realPath}|${stat.mtimeMs}|${encoding || 'identity'}`;
  let payload = getStaticCache(cacheKey);

  if (!payload) {
    let raw;
    try {
      raw = await fs.promises.readFile(realPath);
    } catch {
      res.writeHead(404);
      return res.end('Not found');
    }

    if (encoding === 'br') {
      payload = await brotliCompress(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
      });
    } else if (encoding === 'gzip') {
      payload = await gzipCompress(raw, { level: 6 });
    } else {
      payload = raw;
    }
    setStaticCache(cacheKey, payload);
  }

  const headers = {
    ...buildSecurityHeaders(),
    'content-type': contentType,
    'cache-control': cacheControl,
    etag,
    'content-length': payload.length,
  };
  if (isCompressible) headers.vary = 'Accept-Encoding';
  if (encoding) headers['content-encoding'] = encoding;

  res.writeHead(200, headers);
  res.end(payload);
}

function createAppServer() {
  return http.createServer(async (req, res) => {
    res._dtunesReq = req;
    try {
      const host = (req.headers && req.headers.host) || 'localhost';
      const url = new URL(req.url, `http://${host}`);
      res._dtunesPathname = url.pathname;
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return await serveStatic(req, res, url);
    } catch (error) {
      if (error && error.code === 'ERR_INVALID_URL') {
        return sendJson(res, 400, { error: 'Invalid request URL' });
      }
      const status = error && error.status === 413 ? 413 : 500;
      return sendJson(res, status, { error: error.message });
    }
  });
}

if (require.main === module) {
  createAppServer().listen(PORT, '0.0.0.0', () => {
    console.log(`D'Tunes listening on http://0.0.0.0:${PORT}`);
  });
}

const apiHandler = async (req, res) => {
  res._dtunesReq = req;
  try {
    const headers = req.headers || {};
    const host = headers['x-forwarded-host'] || headers.host || 'localhost';
    const protocol = headers['x-forwarded-proto'] || 'https';
    const url = new URL(req.url, `${protocol}://${host}`);
    res._dtunesPathname = url.pathname;
    res._dtunesUrl = url;
    return await handleApi(req, res, url);
  } catch (error) {
    if (error && error.code === 'ERR_INVALID_URL') {
      return sendJson(res, 400, { error: 'Invalid request URL' });
    }
    const status = error && error.status === 413 ? 413 : 500;
    return sendJson(res, status, { error: error.message });
  }
};
apiHandler.sendJson = sendJson;
apiHandler.apiCacheControl = apiCacheControl;
apiHandler.createAppServer = createAppServer;
apiHandler._spotifyProxy = {
  spotifyRateLimitByIp,
  spotifyPlaylistCache,
  spotifyPlaylistInflight,
  MAX_SPOTIFY_RATE_LIMIT_IPS,
  MAX_SPOTIFY_CACHE_ENTRIES,
  MAX_SPOTIFY_URL_LENGTH,
  MAX_SPOTIFY_ID_LENGTH,
  DEFAULT_SPOTIFY_FETCH_TIMEOUT_MS,
  DEFAULT_SPOTIFY_MAX_BODY_BYTES,
  resetState() {
    spotifyRateLimitByIp.clear();
    spotifyPlaylistCache.clear();
    spotifyPlaylistInflight.clear();
  },
};
module.exports = apiHandler;
