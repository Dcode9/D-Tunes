const handler = require('../server');

const API_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization, X-Requested-With',
  'access-control-max-age': '86400',
};

const LONG_LIVED_PUBLIC_API_PATHS = new Set([
  '/api/music/lyrics',
  '/api/music/spotify-playlist',
]);

const SHORT_LIVED_STREAM_API_PATHS = new Set([
  '/api/music/similar',
  '/api/music/artist-radio',
]);

const PUBLIC_API_CACHE_CONTROL = 'public, s-maxage=86400, stale-while-revalidate=604800';
const SHORT_STREAM_API_CACHE_CONTROL = 'public, s-maxage=300, stale-while-revalidate=600';
const PRIVATE_API_CACHE_CONTROL = 'no-store, private';

function resolveApiCacheControl(method, pathname, statusCode = 200) {
  if (method === 'GET' && statusCode >= 200 && statusCode < 300) {
    if (LONG_LIVED_PUBLIC_API_PATHS.has(pathname)) {
      return PUBLIC_API_CACHE_CONTROL;
    }
    if (SHORT_LIVED_STREAM_API_PATHS.has(pathname)) {
      return SHORT_STREAM_API_CACHE_CONTROL;
    }
  }
  return PRIVATE_API_CACHE_CONTROL;
}

function applyApiHeaders(res, pathname, method, statusCode = 200) {
  if (typeof res.setHeader !== 'function') return;
  for (const [key, value] of Object.entries(API_CORS_HEADERS)) {
    try { res.setHeader(key, value); } catch (_) {}
  }
  if (pathname && pathname.startsWith('/api/')) {
    try { res.setHeader('cache-control', resolveApiCacheControl(method, pathname, statusCode)); } catch (_) {}
  }
}

module.exports = async (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const protocol = req.headers['x-forwarded-proto'] || 'https';
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', `${protocol}://${host}`).pathname;
  } catch (_) {}

  if (req.method === 'OPTIONS') {
    applyApiHeaders(res, pathname, req.method, 204);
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
          merged['cache-control'] = resolveApiCacheControl(req.method, pathname, statusCode);
        }
      }
      return outStatusMessage !== undefined
        ? originalWriteHead(statusCode, outStatusMessage, merged)
        : originalWriteHead(statusCode, merged);
    };
  } else {
    applyApiHeaders(res, pathname, req.method);
  }

  try {
    return await handler(req, res);
  } finally {
    if (originalWriteHead) res.writeHead = originalWriteHead;
  }
};
