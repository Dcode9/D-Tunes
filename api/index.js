const handler = require('../server');
const {
  DEFAULT_CURATION_BUDGET_MS,
  DEFAULT_MIXES_BUDGET_MS,
  attachHttpRequestDeadline,
} = require('../lib/requestDeadline');

const API_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,HEAD,OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization, X-Requested-With, Range, If-Range',
  'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
  'access-control-max-age': '86400',
};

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

function resolveApiCacheControl(method, pathname, statusCode = 200, searchParams = null) {
  if (
    method === 'GET' &&
    statusCode >= 200 &&
    statusCode < 300 &&
    (PUBLIC_CACHEABLE_API_PATHS.has(pathname) || isPublicCacheableCatalogPath(pathname, searchParams))
  ) {
    if (isRefreshableCatalogSongPath(pathname) && isRefreshRequested(searchParams)) {
      return PRIVATE_API_CACHE_CONTROL;
    }
    if (pathname === '/api/music/similar' && searchParams && typeof searchParams.get === 'function') {
      const uid = (searchParams.get('userId') || '').trim();
      if (uid && uid !== 'anonymous') return PRIVATE_API_CACHE_CONTROL;
    }
    return PUBLIC_API_CACHE_CONTROL;
  }
  return PRIVATE_API_CACHE_CONTROL;
}

function applyApiHeaders(res, pathname, method, statusCode = 200, searchParams = null) {
  if (typeof res.setHeader !== 'function') return;
  for (const [key, value] of Object.entries(API_CORS_HEADERS)) {
    try { res.setHeader(key, value); } catch (_) {}
  }
  if (pathname && pathname.startsWith('/api/')) {
    try { res.setHeader('cache-control', resolveApiCacheControl(method, pathname, statusCode, searchParams)); } catch (_) {}
  }
}

module.exports = async (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const protocol = req.headers['x-forwarded-proto'] || 'https';
  let pathname = '/';
  let searchParams = null;
  try {
    const parsedUrl = new URL(req.url || '/', `${protocol}://${host}`);
    pathname = parsedUrl.pathname;
    searchParams = parsedUrl.searchParams;
  } catch (_) {}

  if (req.method === 'OPTIONS') {
    applyApiHeaders(res, pathname, req.method, 204, searchParams);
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
      for (const [key, value] of Object.entries(API_CORS_HEADERS)) merged[key] = value;
      if (pathname && pathname.startsWith('/api/')) {
        const hasCacheControl = Object.keys(merged).some((k) => k.toLowerCase() === 'cache-control');
        if (!hasCacheControl) {
          merged['cache-control'] = resolveApiCacheControl(req.method, pathname, statusCode, searchParams);
        }
      }
      return outStatusMessage !== undefined
        ? originalWriteHead(statusCode, outStatusMessage, merged)
        : originalWriteHead(statusCode, merged);
    };
  } else {
    applyApiHeaders(res, pathname, req.method, 200, searchParams);
  }

  const isMixesPath = pathname === '/api/music/mixes';
  const reqCtx = pathname && pathname.startsWith('/api/')
    ? attachHttpRequestDeadline(req, res, {
        budgetMs: isMixesPath ? DEFAULT_MIXES_BUDGET_MS : DEFAULT_CURATION_BUDGET_MS,
      })
    : null;

  try {
    return await handler(req, res);
  } finally {
    if (reqCtx) reqCtx.cleanup();
    if (originalWriteHead) res.writeHead = originalWriteHead;
  }
};
