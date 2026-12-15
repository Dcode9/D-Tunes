const net = require('node:net');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { buildCorsHeaders } = require('./apiSecurity');

const ALLOWED_AUDIO_CDN_SUFFIXES = [
  'saavncdn.com',
  'cdnsrv.jio.com',
  'jiocdn.com',
];

const MAX_REDIRECTS = 2;
const MAX_STREAM_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB (strictly below Vercel's 4.5 MiB body limit)
const STREAM_FETCH_TIMEOUT_MS = 10000;

function capRangeHeader(rawRange, { maxChunkBytes = MAX_STREAM_CHUNK_BYTES, defaultToInitialChunk = true } = {}) {
  const defaultRange = defaultToInitialChunk ? `bytes=0-${maxChunkBytes - 1}` : null;
  if (typeof rawRange !== 'string' || !rawRange.trim()) {
    return defaultRange;
  }

  const trimmed = rawRange.trim();
  const unitMatch = /^bytes\s*=\s*(.+)$/i.exec(trimmed);
  if (!unitMatch) {
    return defaultRange;
  }

  // Only serve a single bounded byte range; take the first spec if multiple are provided.
  const firstSpec = unitMatch[1].split(',')[0].trim();
  const rangeMatch = /^(\d*)\s*-\s*(\d*)$/.exec(firstSpec);
  if (!rangeMatch) {
    return defaultRange;
  }

  const [, startStr, endStr] = rangeMatch;
  if (!startStr && !endStr) {
    return defaultRange;
  }

  // Suffix range: bytes=-<suffixLength>
  if (!startStr && endStr) {
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return defaultRange;
    }
    const cappedSuffix = Math.min(suffixLength, maxChunkBytes);
    return `bytes=-${cappedSuffix}`;
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isSafeInteger(start) || start < 0) {
    return defaultRange;
  }

  const maxEnd = start + maxChunkBytes - 1;
  if (!endStr) {
    return `bytes=${start}-${maxEnd}`;
  }

  const requestedEnd = Number.parseInt(endStr, 10);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return defaultRange;
  }

  const cappedEnd = Math.min(requestedEnd, maxEnd);
  return `bytes=${start}-${cappedEnd}`;
}

function isAllowedAudioHost(hostname) {
  if (typeof hostname !== 'string' || !hostname) return false;
  const normalized = hostname.trim().toLowerCase();
  if (!normalized || normalized.endsWith('.')) return false;

  // Reject any IPv4/IPv6 literal (prevents loopback, link-local, RFC1918, metadata SSRF)
  const stripped = normalized.replace(/^\[|\]$/g, '');
  if (net.isIP(stripped) !== 0) return false;
  if (normalized === 'localhost' || normalized.endsWith('.local') || normalized.endsWith('.internal')) {
    return false;
  }

  return ALLOWED_AUDIO_CDN_SUFFIXES.some(
    (suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`)
  );
}

function validateStreamProxyUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, status: 400, error: 'url parameter is required' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, status: 400, error: 'Invalid stream URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, status: 403, error: 'Only HTTPS audio CDN URLs are allowed' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, status: 403, error: 'Credentials in stream URL are not allowed' };
  }

  if (parsed.port && parsed.port !== '443') {
    return { ok: false, status: 403, error: 'Non-standard ports are not allowed' };
  }

  if (!isAllowedAudioHost(parsed.hostname)) {
    return { ok: false, status: 403, error: 'Stream host is not allowlisted' };
  }

  return { ok: true, url: parsed.toString() };
}

async function fetchAllowlistedUpstream(initialUrl, headers, { fetchImpl = fetch, signal, method = 'GET' } = {}) {
  const upstreamMethod = method === 'HEAD' ? 'HEAD' : 'GET';
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(currentUrl, {
      method: upstreamMethod,
      headers,
      redirect: 'manual',
      signal,
    });

    if (response.status >= 300 && response.status < 400) {
      if (response.body && typeof response.body.cancel === 'function') {
        response.body.cancel().catch(() => {});
      }
      const location = response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('location')
        : null;
      if (!location || hop === MAX_REDIRECTS) {
        return { errorStatus: 502, errorMessage: 'Upstream redirect limit exceeded' };
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        return { errorStatus: 403, errorMessage: 'Invalid upstream redirect URL' };
      }
      const check = validateStreamProxyUrl(nextUrl);
      if (!check.ok) {
        return { errorStatus: 403, errorMessage: 'Upstream redirect host is not allowlisted' };
      }
      currentUrl = check.url;
      continue;
    }

    return { response };
  }
  return { errorStatus: 502, errorMessage: 'Failed to resolve upstream stream' };
}

async function handleStreamProxy(req, res, url, { fetchImpl = fetch, sendJson } = {}) {
  const writeJson = sendJson || ((response, status, body) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, private',
      ...buildCorsHeaders(req && req.headers && req.headers.origin),
      'content-length': payload.length,
    });
    response.end(payload);
  });

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return writeJson(res, 405, { error: 'Method not allowed' });
  }

  const rawUrl = url.searchParams.get('url');
  const validation = validateStreamProxyUrl(rawUrl);
  if (!validation.ok) {
    return writeJson(res, validation.status, { error: validation.error });
  }

  const upstreamHeaders = {};
  const cappedRange = capRangeHeader(req.headers && req.headers.range, {
    defaultToInitialChunk: req.method !== 'HEAD',
  });
  if (cappedRange) {
    upstreamHeaders.range = cappedRange;
  }
  if (req.headers && typeof req.headers['if-range'] === 'string' && req.headers['if-range'].trim()) {
    upstreamHeaders['if-range'] = req.headers['if-range'].trim();
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), STREAM_FETCH_TIMEOUT_MS);
  const onClose = () => {
    clearTimeout(timeoutId);
    if (!res.writableEnded && !res.writableFinished) {
      controller.abort();
    }
  };
  if (typeof res.on === 'function') {
    res.on('close', onClose);
  }

  try {
    const { response, errorStatus, errorMessage } = await fetchAllowlistedUpstream(
      validation.url,
      upstreamHeaders,
      { fetchImpl, signal: controller.signal, method: req.method }
    );
    clearTimeout(timeoutId);

    if (errorStatus) {
      return writeJson(res, errorStatus, { error: errorMessage });
    }

    if (!response.ok && response.status !== 206) {
      return writeJson(res, response.status >= 400 && response.status < 600 ? response.status : 502, {
        error: `Upstream audio CDN returned HTTP ${response.status}`,
      });
    }

    const getHeader = (name) => (response.headers && typeof response.headers.get === 'function'
      ? response.headers.get(name)
      : null);

    const outHeaders = {
      'content-type': getHeader('content-type') || 'audio/mp4',
      'accept-ranges': getHeader('accept-ranges') || 'bytes',
      'cache-control': 'no-store, private',
      ...buildCorsHeaders(req && req.headers && req.headers.origin),
      'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
    };

    const contentLength = getHeader('content-length');
    if (contentLength) outHeaders['content-length'] = contentLength;
    const contentRange = getHeader('content-range');
    if (contentRange) outHeaders['content-range'] = contentRange;
    const etag = getHeader('etag');
    if (etag) outHeaders.etag = etag;

    res.writeHead(response.status, outHeaders);

    if (req.method === 'HEAD' || !response.body) {
      if (typeof response.arrayBuffer === 'function' && req.method !== 'HEAD') {
        const buf = Buffer.from(await response.arrayBuffer());
        return res.end(buf);
      }
      return res.end();
    }

    if (typeof response.body.getReader === 'function' && typeof Readable.fromWeb === 'function') {
      const nodeStream = Readable.fromWeb(response.body);
      await pipeline(nodeStream, res, { signal: controller.signal });
      return;
    }

    const buf = Buffer.from(await response.arrayBuffer());
    return res.end(buf);
  } catch (error) {
    clearTimeout(timeoutId);
    if (!res.headersSent) {
      return writeJson(res, 502, { error: error.message || 'Audio stream relay failed' });
    }
    if (!res.writableEnded && !res.destroyed && typeof res.end === 'function') {
      res.end();
    }
  } finally {
    clearTimeout(timeoutId);
    if (typeof res.off === 'function') {
      res.off('close', onClose);
    }
  }
}

module.exports = {
  ALLOWED_AUDIO_CDN_SUFFIXES,
  MAX_STREAM_CHUNK_BYTES,
  STREAM_FETCH_TIMEOUT_MS,
  capRangeHeader,
  isAllowedAudioHost,
  validateStreamProxyUrl,
  handleStreamProxy,
};
