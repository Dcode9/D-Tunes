const net = require('node:net');
const { buildCorsHeaders } = require('./apiSecurity');

const ALLOWED_AUDIO_CDN_SUFFIXES = [
  'saavncdn.com',
  'cdnsrv.jio.com',
  'jiocdn.com',
];

const ALLOWED_EXACT_MEDIA_TYPES = new Set([
  'application/octet-stream',
  'video/mp4',
]);

const MAX_REDIRECTS = 2;
const MAX_STREAM_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB (strictly below Vercel's 4.5 MiB body limit)
const STREAM_FETCH_TIMEOUT_MS = 15000;
const STREAM_IDLE_TIMEOUT_MS = 15000;
const MAX_STREAM_BYTES = 50 * 1024 * 1024; // 50 MB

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

function parseAllowedMediaType(rawContentType) {
  if (typeof rawContentType !== 'string' || !rawContentType.trim()) {
    return { ok: true, mediaType: 'audio/mp4' };
  }

  const mediaType = rawContentType.split(';')[0].trim().toLowerCase();
  if (!mediaType) {
    return { ok: true, mediaType: 'audio/mp4' };
  }

  if (/^audio\/[a-z0-9.+-]+$/.test(mediaType) || ALLOWED_EXACT_MEDIA_TYPES.has(mediaType)) {
    return { ok: true, mediaType };
  }

  return { ok: false, mediaType };
}

function parseContentLength(rawContentLength) {
  if (typeof rawContentLength !== 'string') return null;
  const trimmed = rawContentLength.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

function cancelUpstreamBody(response) {
  if (response && response.body && typeof response.body.cancel === 'function') {
    try {
      const result = response.body.cancel();
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch (_) {}
  }
}

function raceWithTimeout(promise, timeoutMs, onTimeout) {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      if (typeof onTimeout === 'function') {
        try { onTimeout(); } catch (_) {}
      }
      reject(new Error('Upstream stream timed out'));
    }, timeoutMs);
  });

  // Prevent unhandled rejection if the underlying promise rejects after timeout
  promise.catch(() => {});

  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timerId);
  });
}

function terminateResponse(res) {
  if (typeof res.destroy === 'function') {
    res.destroy();
  } else if (!res.writableEnded) {
    res.end();
  }
}

function waitForDrain(res) {
  return new Promise((resolve) => {
    if (typeof res.on !== 'function') {
      resolve();
      return;
    }
    const cleanup = () => {
      if (typeof res.off === 'function') {
        res.off('drain', onDone);
        res.off('close', onDone);
        res.off('error', onDone);
      }
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    res.on('drain', onDone);
    res.on('close', onDone);
    res.on('error', onDone);
  });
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
      if (response.body && typeof response.body.cancel === 'function') {
        await response.body.cancel().catch(() => {});
      }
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

async function handleStreamProxy(
  req,
  res,
  url,
  {
    fetchImpl = fetch,
    sendJson,
    maxBytes = MAX_STREAM_BYTES,
    fetchTimeoutMs = STREAM_FETCH_TIMEOUT_MS,
    idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS,
  } = {}
) {
  const writeJson = sendJson || ((response, status, body) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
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
  let clientClosed = false;
  let activeReader = null;
  const timeoutId = setTimeout(() => controller.abort(), fetchTimeoutMs);
  const onClose = () => {
    clientClosed = true;
    clearTimeout(timeoutId);
    if (!res.writableEnded && !res.writableFinished) {
      controller.abort();
      if (activeReader && typeof activeReader.cancel === 'function') {
        try {
          const cancelResult = activeReader.cancel();
          if (cancelResult && typeof cancelResult.catch === 'function') {
            cancelResult.catch(() => {});
          }
        } catch (_) {}
      }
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
      return await writeJson(res, errorStatus, { error: errorMessage });
    }

    if (!response.ok && response.status !== 206) {
      if (response.body && typeof response.body.cancel === 'function') {
        await response.body.cancel().catch(() => {});
      }
      return await writeJson(res, response.status >= 400 && response.status < 600 ? response.status : 502, {
        error: `Upstream audio CDN returned HTTP ${response.status}`,
      });
    }

    const getHeader = (name) => (response.headers && typeof response.headers.get === 'function'
      ? response.headers.get(name)
      : null);

    const mediaCheck = parseAllowedMediaType(getHeader('content-type'));
    if (!mediaCheck.ok) {
      cancelUpstreamBody(response);
      controller.abort();
      return await writeJson(res, 502, { error: 'Upstream returned unsupported media type' });
    }

    const parsedContentLength = parseContentLength(getHeader('content-length'));
    if (parsedContentLength !== null && parsedContentLength > maxBytes) {
      cancelUpstreamBody(response);
      controller.abort();
      return await writeJson(res, 413, { error: 'Upstream audio stream exceeds maximum allowed size' });
    }

    const outHeaders = {
      'content-type': mediaCheck.mediaType,
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline',
      'accept-ranges': getHeader('accept-ranges') || 'bytes',
      'cache-control': 'no-store, private',
      ...buildCorsHeaders(req && req.headers && req.headers.origin),
      'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges, ETag',
    };

    if (parsedContentLength !== null) {
      outHeaders['content-length'] = String(parsedContentLength);
    }
    const contentRange = getHeader('content-range');
    if (contentRange) outHeaders['content-range'] = contentRange;
    const etag = getHeader('etag');
    if (etag) outHeaders.etag = etag;

    if (req.method === 'HEAD') {
      if (response.body && typeof response.body.cancel === 'function') {
        await response.body.cancel().catch(() => {});
      }
      res.writeHead(response.status, outHeaders);
      return res.end();
    }

    if (response.body && typeof response.body.getReader === 'function') {
      res.writeHead(response.status, outHeaders);
      const reader = response.body.getReader();
      activeReader = reader;
      let transferredBytes = 0;

      try {
        while (!clientClosed && !res.writableEnded) {
          const { done, value } = await raceWithTimeout(
            reader.read(),
            idleTimeoutMs,
            () => {
              controller.abort();
              if (typeof reader.cancel === 'function') {
                reader.cancel().catch(() => {});
              }
            }
          );

          if (done) break;
          if (!value || value.byteLength === 0) continue;

          const chunk = Buffer.isBuffer(value)
            ? value
            : (ArrayBuffer.isView(value)
              ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
              : Buffer.from(value));

          transferredBytes += chunk.length;
          if (transferredBytes > maxBytes) {
            controller.abort();
            if (typeof reader.cancel === 'function') {
              reader.cancel().catch(() => {});
            }
            terminateResponse(res);
            return;
          }

          if (clientClosed || res.writableEnded) {
            if (typeof reader.cancel === 'function') {
              reader.cancel().catch(() => {});
            }
            return;
          }

          const canContinue = res.write(chunk);
          if (canContinue === false) {
            await waitForDrain(res);
          }
        }

        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
        return;
      } finally {
        activeReader = null;
        if (typeof reader.releaseLock === 'function') {
          try { reader.releaseLock(); } catch (_) {}
        }
      }
    }

    if (typeof response.arrayBuffer === 'function') {
      const raw = await raceWithTimeout(
        Promise.resolve(response.arrayBuffer()),
        idleTimeoutMs,
        () => {
          controller.abort();
          cancelUpstreamBody(response);
        }
      );
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (buf.length > maxBytes) {
        return await writeJson(res, 413, { error: 'Upstream audio stream exceeds maximum allowed size' });
      }
      res.writeHead(response.status, outHeaders);
      return res.end(buf);
    }

    res.writeHead(response.status, outHeaders);
    return res.end();
  } catch (error) {
    clearTimeout(timeoutId);
    controller.abort();
    if (!res.headersSent && !res.destroyed) {
      return await writeJson(res, 502, { error: error.message || 'Audio stream relay failed' });
    }
    if (!res.writableEnded && !res.destroyed) {
      terminateResponse(res);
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
  ALLOWED_EXACT_MEDIA_TYPES,
  MAX_STREAM_CHUNK_BYTES,
  MAX_STREAM_BYTES,
  STREAM_FETCH_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
  capRangeHeader,
  isAllowedAudioHost,
  parseAllowedMediaType,
  parseContentLength,
  validateStreamProxyUrl,
  handleStreamProxy,
};
