const handler = require('../server');
const { buildCorsHeaders, mergeVaryHeader } = require('../lib/apiSecurity');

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

function isRefreshRequested(searchParams) {
  if (!searchParams || typeof searchParams.get !== 'function') return false;
  const val = searchParams.get('refresh');
  return val === '1' || val === 'true';
}

function isPublicCacheableCatalogPath(pathname, searchParams) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/api/catalog/')) return false;
  if (pathname === '/api/catalog/stream-proxy') return false;
  if (isRefreshRequested(searchParams)) return false;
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
    if (isRefreshRequested(searchParams)) return PRIVATE_API_CACHE_CONTROL;
    return PUBLIC_API_CACHE_CONTROL;
  }
  return PRIVATE_API_CACHE_CONTROL;
}

function applyApiHeaders(req, res, pathname, method, statusCode = 200, searchParams = null) {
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
    try { res.setHeader('cache-control', resolveApiCacheControl(method, pathname, statusCode, searchParams)); } catch (_) {}
  }
}

module.exports = async (req, res) => {
  const host = (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'localhost';
  const protocol = (req.headers && req.headers['x-forwarded-proto']) || 'https';
  let pathname = '/';
  let searchParams = null;
  try {
    const parsedUrl = new URL(req.url || '/', `${protocol}://${host}`);
    pathname = parsedUrl.pathname;
    searchParams = parsedUrl.searchParams;
  } catch (_) {}

  if (req.method === 'OPTIONS') {
    applyApiHeaders(req, res, pathname, req.method, 204, searchParams);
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
          merged['cache-control'] = resolveApiCacheControl(req.method, pathname, statusCode, searchParams);
        }
      }
      return outStatusMessage !== undefined
        ? originalWriteHead(statusCode, outStatusMessage, merged)
        : originalWriteHead(statusCode, merged);
    };
  } else {
    applyApiHeaders(req, res, pathname, req.method, 200, searchParams);
  }

  try {
    return await handler(req, res);
  } finally {
    if (originalWriteHead) res.writeHead = originalWriteHead;
  }
};
