const handler = require('../server');
const {
  DEFAULT_CURATION_BUDGET_MS,
  DEFAULT_MIXES_BUDGET_MS,
  attachHttpRequestDeadline,
} = require('../lib/requestDeadline');
const { buildCorsHeaders, mergeVaryHeader } = require('../lib/apiSecurity');
const { resolveApiCacheControl } = require('../lib/apiCachePolicy');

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
  } finally {
    if (reqCtx) reqCtx.cleanup();
    if (originalWriteHead) res.writeHead = originalWriteHead;
  }
};
module.exports.resolveApiCacheControl = resolveApiCacheControl;
