const net = require('node:net');
const { Readable } = require('node:stream');
const { buildCorsHeaders } = require('./apiSecurity');

const ALLOWED_AUDIO_CDN_SUFFIXES = [
  'saavncdn.com',
  'cdnsrv.jio.com',
  'jiocdn.com',
];

const MAX_REDIRECTS = 2;
const STREAM_FETCH_TIMEOUT_MS = 15000;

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

async function fetchAllowlistedUpstream(initialUrl, headers, { fetchImpl = fetch, signal } = {}) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal,
    });

    if (response.status >= 300 && response.status < 400) {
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
    return await writeJson(res, 405, { error: 'Method not allowed' });
  }

  const rawUrl = url.searchParams.get('url');
  const validation = validateStreamProxyUrl(rawUrl);
  if (!validation.ok) {
    return await writeJson(res, validation.status, { error: validation.error });
  }

  const upstreamHeaders = {};
  if (req.headers && typeof req.headers.range === 'string' && req.headers.range.trim()) {
    upstreamHeaders.range = req.headers.range.trim();
  }
  if (req.headers && typeof req.headers['if-range'] === 'string' && req.headers['if-range'].trim()) {
    upstreamHeaders['if-range'] = req.headers['if-range'].trim();
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), STREAM_FETCH_TIMEOUT_MS);
  const onClose = () => {
    clearTimeout(timeoutId);
    controller.abort();
  };
  if (typeof res.on === 'function') {
    res.on('close', onClose);
  }

  try {
    const { response, errorStatus, errorMessage } = await fetchAllowlistedUpstream(
      validation.url,
      upstreamHeaders,
      { fetchImpl, signal: controller.signal }
    );
    clearTimeout(timeoutId);

    if (errorStatus) {
      return await writeJson(res, errorStatus, { error: errorMessage });
    }

    if (!response.ok && response.status !== 206) {
      return await writeJson(res, response.status >= 400 && response.status < 600 ? response.status : 502, {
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
      nodeStream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      if (typeof res.on === 'function') {
        res.on('close', () => {
          nodeStream.destroy();
        });
      }
      nodeStream.pipe(res);
      return;
    }

    const buf = Buffer.from(await response.arrayBuffer());
    return res.end(buf);
  } catch (error) {
    clearTimeout(timeoutId);
    if (!res.headersSent) {
      return await writeJson(res, 502, { error: error.message || 'Audio stream relay failed' });
    }
    if (!res.writableEnded) res.end();
  } finally {
    if (typeof res.off === 'function') {
      res.off('close', onClose);
    }
  }
}

module.exports = {
  ALLOWED_AUDIO_CDN_SUFFIXES,
  isAllowedAudioHost,
  validateStreamProxyUrl,
  handleStreamProxy,
};
