const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { getRecommendations, PLAYLIST_TYPES } = require('./lib/recommendationEngine');
const { deduplicateSongs } = require('./lib/deduplication');
const store = require('./lib/jsonStore');
const { verifySupabaseJwt, isAuthRequired, normalizeUserId } = require('./lib/apiSecurity');
const lyricsService = require('./lib/lyricsService');
const { generateWrappedPersona } = require('./lib/wrappedPersonaService');
const {
  recommendationDeps,
  buildAutoplay,
  buildRecommendations,
  buildMixes,
  recordFeedback,
} = require('./lib/recommendationRoutes');
const {
  APP_VERSION,
  detectRuntime,
  logError,
  validateTelemetryPayload,
  logTelemetryEvent,
  createRateLimiter,
  installProcessErrorHandlers,
} = require('./lib/errorLogger');

const telemetryRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  maxKeys: 500,
});

const brotliCompress = promisify(zlib.brotliCompress);
const gzipCompress = promisify(zlib.gzip);

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_ROOT = __dirname;
const MAX_JSON_BODY_BYTES = 1024 * 1024;
const MAX_STATIC_CACHE_ENTRIES = 100;
const MIN_COMPRESS_BYTES = 1024;

const ALLOWED_EVENT_TYPES = new Set([
  'play_start', 'play_complete', 'skip', 'like', 'unlike',
  'search_play', 'playlist_add', 'repeat', 'queue_add',
]);

const PUBLIC_CACHEABLE_API_PATHS = new Set([
  '/api/music/lyrics',
  '/api/music/similar',
  '/api/music/artist-radio',
  '/api/music/spotify-playlist',
]);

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

function apiCacheControl(req, pathname, status) {
  if (
    req &&
    req.method === 'GET' &&
    status >= 200 &&
    status < 300 &&
    PUBLIC_CACHEABLE_API_PATHS.has(pathname)
  ) {
    return PUBLIC_API_CACHE_CONTROL;
  }
  return PRIVATE_API_CACHE_CONTROL;
}

function sendJson(res, status, body, req = res._dtunesReq, pathname = res._dtunesPathname) {
  const rawBuffer = Buffer.from(JSON.stringify(body), 'utf8');
  const encoding = rawBuffer.length > MIN_COMPRESS_BYTES ? pickEncoding(req) : null;
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': apiCacheControl(req, pathname, status),
    vary: 'Accept-Encoding',
  };

  let payload = rawBuffer;
  if (encoding === 'br') {
    payload = zlib.brotliCompressSync(rawBuffer, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
    });
    headers['content-encoding'] = 'br';
  } else if (encoding === 'gzip') {
    payload = zlib.gzipSync(rawBuffer, { level: 6 });
    headers['content-encoding'] = 'gzip';
  }

  headers['content-length'] = payload.length;
  res.writeHead(status, headers);
  res.end(payload);
}

function bearerToken(req) {
  const header = req.headers && req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

async function resolveUserId(req, supplied) {
  if (isAuthRequired()) {
    return verifySupabaseJwt(req.headers && req.headers.authorization);
  }
  return normalizeUserId(supplied);
}

function bodyTooLargeError() {
  const error = new Error('Request body too large');
  error.status = 413;
  return error;
}

function isBodyTooLarge(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_JSON_BODY_BYTES;
  } catch (error) {
    return false;
  }
}

function parseBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') {
      return isBodyTooLarge(req.body)
        ? Promise.reject(bodyTooLargeError())
        : Promise.resolve(req.body);
    }
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > MAX_JSON_BODY_BYTES) return Promise.reject(bodyTooLargeError());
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
      if (bytes > MAX_JSON_BODY_BYTES) {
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

function getClientIp(req) {
  const forwarded = req && req.headers && req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return (req && req.socket && req.socket.remoteAddress) || 'unknown';
}

async function handleApi(req, res, url) {
  res._dtunesReq = req;
  res._dtunesPathname = url.pathname;

  if (req.method === 'OPTIONS') {
    const requestedHeaders = req.headers['access-control-request-headers'];
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': requestedHeaders || 'content-type, authorization, x-requested-with',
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

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, {
      status: 'ok',
      service: 'd-tunes',
      version: APP_VERSION,
      timestamp: new Date().toISOString(),
      runtime: detectRuntime(),
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/telemetry/error') {
    const rate = telemetryRateLimiter.check(getClientIp(req));
    if (!rate.allowed) {
      if (typeof res.setHeader === 'function') {
        try { res.setHeader('retry-after', String(rate.retryAfterSeconds)); } catch (_) {}
      }
      return sendJson(res, 429, { error: 'Too many error reports' });
    }

    let body;
    try {
      body = await parseBody(req);
    } catch (err) {
      if (err && err.status === 413) {
        return sendJson(res, 413, { error: 'Request body too large' });
      }
      return sendJson(res, 400, { error: 'Invalid JSON payload' });
    }

    const validation = validateTelemetryPayload(body);
    if (!validation.ok) {
      return sendJson(res, 400, { error: validation.error });
    }

    logTelemetryEvent(validation.value, {
      route: url.pathname,
      method: req.method,
    });
    return sendJson(res, 202, { ok: true });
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
    const body = await parseBodyAllowInvalid(req);
    const userId = await resolveUserId(req, body.userId);
    if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
    body.userId = userId;
    return sendJson(res, 200, await buildRecommendations(body, { accessToken: bearerToken(req) }));
  }

  if (req.method === 'POST' && url.pathname === '/api/music/mixes') {
    const body = await parseBodyAllowInvalid(req);
    const userId = await resolveUserId(req, body.userId);
    if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
    body.userId = userId;
    return sendJson(res, 200, await buildMixes(body, { accessToken: bearerToken(req) }));
  }

  if (req.method === 'POST' && url.pathname === '/api/music/wrapped-persona') {
    const body = await parseBodyAllowInvalid(req);
    const result = await generateWrappedPersona(body || {});
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/music/feedback') {
    const body = await parseBodyAllowInvalid(req);
    const userId = await resolveUserId(req, body.userId);
    if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
    body.userId = userId;
    return sendJson(res, 200, await recordFeedback(body));
  }

  if (req.method === 'GET' && url.pathname === '/api/music/recommendations') {
    const userId = await resolveUserId(req, url.searchParams.get('userId'));
    if (!userId) return sendJson(res, 401, { error: 'Unauthorized' });
    const type = url.searchParams.get('type') || PLAYLIST_TYPES.FOR_YOU;
    const limit = Number(url.searchParams.get('limit') || 25);
    const deps = await recommendationDeps(
      { language: url.searchParams.get('language') },
      { userId, accessToken: bearerToken(req) }
    );
    const songs = await getRecommendations(userId, { limit, playlistType: type, language: url.searchParams.get('language') }, deps);
    return sendJson(res, 200, { songs: deduplicateSongs(songs) });
  }

  if ((req.method === 'POST' || req.method === 'GET') && url.pathname === '/api/music/autoplay') {
    const body = req.method === 'POST' ? await parseBodyAllowInvalid(req) : {};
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
    return sendJson(res, 200, await buildAutoplay(normalized, { accessToken: bearerToken(req) }));
  }

  if (req.method === 'GET' && url.pathname === '/api/music/similar') {
    const seedSongId = url.searchParams.get('songId');
    const limit = Number(url.searchParams.get('limit') || 25);
    const deps = await recommendationDeps({ seedSongId });
    const songs = await getRecommendations('anonymous', { limit, playlistType: PLAYLIST_TYPES.SIMILAR, seedSongId }, deps);
    return sendJson(res, 200, { songs: deduplicateSongs(songs) });
  }

  if (req.method === 'GET' && url.pathname === '/api/music/artist-radio') {
    const seedArtist = url.searchParams.get('artist');
    const userId = url.searchParams.get('userId') || 'anonymous';
    const limit = Number(url.searchParams.get('limit') || 25);
    const deps = await recommendationDeps({ seedArtist });
    const songs = await getRecommendations(userId, { limit, playlistType: PLAYLIST_TYPES.ARTIST_RADIO, seedArtist }, deps);
    return sendJson(res, 200, { songs: deduplicateSongs(songs) });
  }

  if (req.method === 'GET' && url.pathname === '/api/music/playlist') {
    const type = url.searchParams.get('type') || PLAYLIST_TYPES.LATE_NIGHT;
    const userId = url.searchParams.get('userId') || 'anonymous';
    const limit = Number(url.searchParams.get('limit') || 25);
    const deps = await recommendationDeps({ language: url.searchParams.get('language') });
    const songs = await getRecommendations(userId, { limit, playlistType: type, language: url.searchParams.get('language') }, deps);
    return sendJson(res, 200, { songs: deduplicateSongs(songs) });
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
      return sendJson(res, 500, { error: err.message || 'Failed to fetch lyrics' });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/music/spotify-playlist') {
    const rawUrl = url.searchParams.get('url');
    if (!rawUrl) {
      return sendJson(res, 400, { error: 'url parameter is required' });
    }
    try {
      const spotifyUrlRegex = /(?:https?:\/\/)?(?:open\.spotify\.com\/(?:embed\/)?|spotify:)(playlist|album|track)[/:]([a-zA-Z0-9]+)/i;
      const match = rawUrl.trim().match(spotifyUrlRegex);
      if (!match) {
        return sendJson(res, 400, { error: 'Invalid Spotify URL' });
      }
      const type = match[1].toLowerCase();
      const id = match[2];
      const embedUrl = `https://open.spotify.com/embed/${type}/${id}`;

      const fetchResponse = await fetch(embedUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        }
      });

      if (!fetchResponse.ok) {
        return sendJson(res, fetchResponse.status, { error: `Spotify embed returned HTTP ${fetchResponse.status}` });
      }

      const html = await fetchResponse.text();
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
              tracks = trackList.map(t => {
                const songTitle = t.title || t.name || '';
                const subtitle = t.subtitle || (Array.isArray(t.artists) ? t.artists.map(a => a.name).join(', ') : '');
                return { title: songTitle, artist: subtitle };
              }).filter(t => t.title);
            } else if (type === 'track') {
              tracks = [{
                title: entity.name || entity.title || '',
                artist: entity.subtitle || (Array.isArray(entity.artists) ? entity.artists.map(a => a.name).join(', ') : '')
              }];
            }
          }
        } catch (parseErr) {
          console.warn('[Server Spotify] Parse __NEXT_DATA__ error:', parseErr);
        }
      }

      return sendJson(res, 200, { ok: true, title, tracks });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Failed to fetch Spotify playlist' });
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

async function serveStatic(req, res, url) {
  const ALIASES = {
    '/download': '/downloads/index.html',
    '/downloads': '/downloads/index.html',
    '/wrapped': '/wrapped/index.html',
    '/wrapped/': '/wrapped/index.html',
  };
  let requested;
  try {
    requested = url.pathname === '/'
      ? '/index.html'
      : (ALIASES[url.pathname] || decodeURIComponent(url.pathname));
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  let filePath = path.normalize(path.join(PUBLIC_ROOT, requested));
  if (!filePath.startsWith(PUBLIC_ROOT)) {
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
  } catch {
    res.writeHead(404);
    return res.end('Not found');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = staticCacheControl(url.pathname, ext);
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const isCompressible = COMPRESSIBLE_EXTENSIONS.has(ext);

  if (etagMatches(req.headers && req.headers['if-none-match'], etag)) {
    const headers304 = {
      etag,
      'cache-control': cacheControl,
    };
    if (isCompressible) headers304.vary = 'Accept-Encoding';
    res.writeHead(304, headers304);
    return res.end();
  }

  const encoding = isCompressible && stat.size > MIN_COMPRESS_BYTES ? pickEncoding(req) : null;
  const cacheKey = `${filePath}|${stat.mtimeMs}|${encoding || 'identity'}`;
  let payload = getStaticCache(cacheKey);

  if (!payload) {
    let raw;
    try {
      raw = await fs.promises.readFile(filePath);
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

if (require.main === module) {
  installProcessErrorHandlers({ runtime: 'node' });
  http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    res._dtunesReq = req;
    res._dtunesPathname = url.pathname;
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return await serveStatic(req, res, url);
    } catch (error) {
      const status = error && error.status === 413 ? 413 : 500;
      if (status >= 500) {
        logError('server.http', error, {
          method: req && req.method,
          pathname: url && url.pathname,
        });
      }
      return sendJson(res, status, {
        error: status === 413 ? error.message : 'Internal server error',
      });
    }
  }).listen(PORT, '0.0.0.0', () => {
    console.log(`D'Tunes listening on http://0.0.0.0:${PORT}`);
  });
}

const serverlessHandler = async (req, res) => {
  try {
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
    const protocol = req.headers['x-forwarded-proto'] || 'https';
    const url = new URL(req.url, `${protocol}://${host}`);
    res._dtunesReq = req;
    res._dtunesPathname = url.pathname;
    return await handleApi(req, res, url);
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 500;
    if (status >= 500) {
      logError('server.handler', error, {
        method: req && req.method,
        pathname: res && res._dtunesPathname,
      });
    }
    return sendJson(res, status, {
      error: status === 413 ? error.message : 'Internal server error',
    });
  }
};

serverlessHandler._resetTelemetryRateLimiter = () => telemetryRateLimiter.reset();

module.exports = serverlessHandler;
