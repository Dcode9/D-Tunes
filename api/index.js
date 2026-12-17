const handler = require('../server');
const { logError, installProcessErrorHandlers } = require('../lib/errorLogger');
const {
  DEFAULT_CURATION_BUDGET_MS,
  DEFAULT_MIXES_BUDGET_MS,
  attachHttpRequestDeadline,
} = require('../lib/requestDeadline');
const { buildCorsHeaders, mergeVaryHeader } = require('../lib/apiSecurity');

installProcessErrorHandlers({ runtime: process.env.VERCEL ? 'vercel' : 'node' });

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

const PUBLIC_API_CACHE_CONTROL = 'public, s-maxage=86400, stale-while-revalidate=604800';
const PRIVATE_API_CACHE_CONTROL = 'no-store, private';

const CATALOG_SONG_PATH_RE = /^\/api\/catalog\/songs\/[^/]+$/;

function isRefreshableCatalogSongPath(pathname) {
  return typeof pathname === 'string' && CATALOG_SONG_PATH_RE.test(pathname);
}

function resolveSearchParams(req, url) {
  if (url && typeof url.get === 'function') return url;
  if (url && url.searchParams && typeof url.searchParams.get === 'function') return url.searchParams;
  if (req && typeof req.get === 'function') return req;
  if (req && typeof req.url === 'string') {
    try {
      return new URL(req.url, 'http://localhost').searchParams;
    } catch (_) {}
  }
  return null;
}

function isPersonalizedRequest(req, url) {
  const auth = req && req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof auth === 'string' && auth.trim().length > 0) return true;
  const searchParams = resolveSearchParams(req, url);
  const rawUserId = searchParams && searchParams.get('userId');
  if (typeof rawUserId === 'string') {
    const trimmed = rawUserId.trim();
    if (trimmed.length > 0 && trimmed.toLowerCase() !== 'anonymous') {
      return true;
    }
  }
  return false;
}

function isRefreshRequested(searchParams) {
  if (!searchParams || typeof searchParams.get !== 'function') return false;
  const val = searchParams.get('refresh');
  return val === '1' || val === 'true';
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

function resolveApiCacheControl(method, pathname, statusCode = 200, req = null, url = null) {
  const searchParams = resolveSearchParams(req, url);
  if (
    method === 'GET' &&
    statusCode >= 200 &&
    statusCode < 300 &&
    (PUBLIC_CACHEABLE_API_PATHS.has(pathname) || isPublicCacheableCatalogPath(pathname, searchParams))
  ) {
    if (isRefreshableCatalogSongPath(pathname) && isRefreshRequested(searchParams)) return PRIVATE_API_CACHE_CONTROL;
    if ((pathname === '/api/music/similar' || pathname === '/api/music/artist-radio') && isPersonalizedRequest(req, url)) {
      return PRIVATE_API_CACHE_CONTROL;
    }
    return PUBLIC_API_CACHE_CONTROL;
  }
  return PRIVATE_API_CACHE_CONTROL;
}

function applyApiHeaders(res, pathname, method, statusCode = 200, req = null, url = null) {
  if (typeof res.setHeader !== 'function') return;
  const existingVary = typeof res.getHeader === 'function' ? res.getHeader('vary') : undefined;
  const corsHeaders = buildCorsHeaders(req && req.headers && req.headers.origin, {
    preflight: method === 'OPTIONS',
    existingVary: Array.isArray(existingVary) ? existingVary.join(', ') : existingVary,
  });
  for (const [key, value] of Object.entries(corsHeaders)) {
    try { res.setHeader(key, value); } catch (_) {}
  }
  if (pathname && pathname.startsWith('/api/')) {
    try { res.setHeader('cache-control', resolveApiCacheControl(method, pathname, statusCode, req, url)); } catch (_) {}
  }
}

module.exports = async (req, res) => {
  const host = (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'localhost';
  const protocol = (req.headers && req.headers['x-forwarded-proto']) || 'https';
  let pathname = '/';
  let parsedUrl = null;
  try {
    parsedUrl = new URL(req.url || '/', `${protocol}://${host}`);
    pathname = parsedUrl.pathname;
  } catch (_) {}

  if (req.method === 'OPTIONS') {
    applyApiHeaders(res, pathname, req.method, 204, req, parsedUrl);
    res.statusCode = 204;
    if (typeof res.end === 'function') return res.end();
    return;
  }

  const originalWriteHead = typeof res.writeHead === 'function' ? res.writeHead.bind(res) : null;
  if (originalWriteHead) {
    res.writeHead = (statusCode, statusMessage, headers) => {
      let outHeaders = headers;
      let outStatusMessage = statusMessage;
      if (statusMessage && typeof statusMessage === 'object' && !Array.isArray(statusMessage)) {
        outHeaders = statusMessage;
        outStatusMessage = undefined;
      }
      const merged = { ...(outHeaders || {}) };
      let existingVary;
      for (const key of Object.keys(merged)) {
        const lower = key.toLowerCase();
        if (lower === 'vary') {
          existingVary = existingVary ? mergeVaryHeader(existingVary, String(merged[key])) : String(merged[key]);
          delete merged[key];
        } else if (lower === 'access-control-allow-origin') {
          delete merged[key];
        }
      }
      const corsHeaders = buildCorsHeaders(req && req.headers && req.headers.origin, {
        preflight: req.method === 'OPTIONS',
        existingVary,
      });
      for (const [key, value] of Object.entries(corsHeaders)) merged[key] = value;
      if (pathname && pathname.startsWith('/api/')) {
        const hasCacheControl = Object.keys(merged).some((k) => k.toLowerCase() === 'cache-control');
        if (!hasCacheControl) {
          merged['cache-control'] = resolveApiCacheControl(req.method, pathname, statusCode, req, parsedUrl);
        }
      }
      return outStatusMessage !== undefined
        ? originalWriteHead(statusCode, outStatusMessage, merged)
        : originalWriteHead(statusCode, merged);
    };
  } else {
    applyApiHeaders(res, pathname, req.method, 200, req, parsedUrl);
  }

  const isMixesPath = pathname === '/api/music/mixes';
  const reqCtx = pathname && pathname.startsWith('/api/')
    ? attachHttpRequestDeadline(req, res, {
        budgetMs: isMixesPath ? DEFAULT_MIXES_BUDGET_MS : DEFAULT_CURATION_BUDGET_MS,
      })
    : null;

  try {
    return await handler(req, res);
  } catch (error) {
    logError('api.serverless', error, {
      method: req && req.method,
      pathname,
    });
    if (!res.headersSent) {
      const payload = JSON.stringify({ error: 'Internal server error' });
      if (typeof res.writeHead === 'function') {
        res.writeHead(500, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': PRIVATE_API_CACHE_CONTROL,
        });
      } else {
        res.statusCode = 500;
      }
      if (typeof res.end === 'function') {
        res.end(payload);
      }
    }
  } finally {
    if (reqCtx) reqCtx.cleanup();
    if (originalWriteHead) res.writeHead = originalWriteHead;
  }
};
module.exports.resolveApiCacheControl = resolveApiCacheControl;
