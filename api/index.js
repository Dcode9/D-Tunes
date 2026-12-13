const handler = require('../server');

const API_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization, X-Requested-With',
  'access-control-max-age': '86400',
};

const PUBLIC_CACHEABLE_API_PATHS = new Set([
  '/api/music/lyrics',
  '/api/music/similar',
  '/api/music/artist-radio',
  '/api/music/spotify-playlist',
]);

const PUBLIC_API_CACHE_CONTROL = 'public, s-maxage=86400, stale-while-revalidate=604800';
const PRIVATE_API_CACHE_CONTROL = 'no-store, private';

function isPersonalizedRequest(req, url) {
  const auth = req && req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof auth === 'string' && auth.trim().length > 0) return true;
  let searchParams = url && url.searchParams;
  if (!searchParams && req && typeof req.url === 'string') {
    try {
      searchParams = new URL(req.url, 'http://localhost').searchParams;
    } catch (_) {}
  }
  const rawUserId = searchParams && searchParams.get('userId');
  if (typeof rawUserId === 'string') {
    const trimmed = rawUserId.trim();
    if (trimmed.length > 0 && trimmed.toLowerCase() !== 'anonymous') {
      return true;
    }
  }
  return false;
}

function resolveApiCacheControl(method, pathname, statusCode = 200, req = null, url = null) {
  if (
    method === 'GET' &&
    statusCode >= 200 &&
    statusCode < 300 &&
    PUBLIC_CACHEABLE_API_PATHS.has(pathname)
  ) {
    if (pathname === '/api/music/artist-radio' && isPersonalizedRequest(req, url)) {
      return PRIVATE_API_CACHE_CONTROL;
    }
    return PUBLIC_API_CACHE_CONTROL;
  }
  return PRIVATE_API_CACHE_CONTROL;
}

function applyApiHeaders(res, pathname, method, statusCode = 200, req = null, url = null) {
  if (typeof res.setHeader !== 'function') return;
  for (const [key, value] of Object.entries(API_CORS_HEADERS)) {
    try { res.setHeader(key, value); } catch (_) {}
  }
  if (pathname && pathname.startsWith('/api/')) {
    try { res.setHeader('cache-control', resolveApiCacheControl(method, pathname, statusCode, req, url)); } catch (_) {}
  }
}

module.exports = async (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const protocol = req.headers['x-forwarded-proto'] || 'https';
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
      for (const [key, value] of Object.entries(API_CORS_HEADERS)) merged[key] = value;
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

  try {
    return await handler(req, res);
  } finally {
    if (originalWriteHead) res.writeHead = originalWriteHead;
  }
};
module.exports.resolveApiCacheControl = resolveApiCacheControl;
