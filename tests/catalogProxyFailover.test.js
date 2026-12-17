const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Writable } = require('node:stream');
const vm = require('node:vm');

const saavnClient = require('../lib/saavnClient');
const streamProxy = require('../lib/streamProxy');
const serverHandler = require('../server');
const vercelApiHandler = require('../api/index');

function createMockRes() {
  let statusCode = 200;
  let headers = {};
  const chunks = [];
  const listeners = new Map();
  return {
    headersSent: false,
    writableEnded: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    writeHead(code, statusMessage, hdrs) {
      statusCode = code;
      const obj = (statusMessage && typeof statusMessage === 'object') ? statusMessage : hdrs;
      if (obj) {
        for (const [k, v] of Object.entries(obj)) {
          headers[k.toLowerCase()] = v;
        }
      }
      this.headersSent = true;
    },
    write(chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      this.writableEnded = true;
      const closeHandlers = listeners.get('close') || [];
      for (const fn of closeHandlers) fn();
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    off(event, fn) {
      const list = listeners.get(event);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    get status() { return statusCode; },
    get headers() { return headers; },
    get bodyBuffer() { return Buffer.concat(chunks); },
    json() { return JSON.parse(this.bodyBuffer.toString('utf8')); },
  };
}

function createWritableMockRes({ onWrite } = {}) {
  let statusCode = 200;
  const headers = {};
  const chunks = [];
  const res = new Writable({
    write(chunk, _encoding, callback) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      if (typeof onWrite === 'function') {
        onWrite(buf, res);
      }
      callback();
    },
  });
  res.headersSent = false;
  res.setHeader = (k, v) => { headers[String(k).toLowerCase()] = v; };
  res.getHeader = (k) => headers[String(k).toLowerCase()];
  res.writeHead = (code, statusMessage, hdrs) => {
    statusCode = code;
    const obj = (statusMessage && typeof statusMessage === 'object') ? statusMessage : hdrs;
    if (obj) {
      for (const [k, v] of Object.entries(obj)) {
        headers[String(k).toLowerCase()] = v;
      }
    }
    res.headersSent = true;
  };
  Object.defineProperties(res, {
    status: { get: () => statusCode },
    headers: { get: () => headers },
    bodyBuffer: { get: () => Buffer.concat(chunks) },
  });
  return res;
}

function startMockUpstream(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}/api`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('saavnClient: default fallback list contains multiple upstream mirrors and respects JIOSAAVN_API_ENDPOINTS', () => {
  const prevEnv = process.env.JIOSAAVN_API_ENDPOINTS;
  try {
    delete process.env.JIOSAAVN_API_ENDPOINTS;
    const defaults = saavnClient.getConfiguredEndpoints();
    assert.ok(defaults.length >= 2, 'Default fallback list must have multiple mirrors');

    process.env.JIOSAAVN_API_ENDPOINTS = 'https://mirror-a.example/api/, https://mirror-b.example/api';
    const configured = saavnClient.getConfiguredEndpoints();
    assert.deepEqual(configured, ['https://mirror-a.example/api', 'https://mirror-b.example/api']);
  } finally {
    if (prevEnv === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEnv;
  }
});

test('saavnClient: fails over from failing primary (500/429/timeout) to healthy secondary', async () => {
  const prevEnv = process.env.JIOSAAVN_API_ENDPOINTS;
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let primaryMode = '500';
  let primaryHits = 0;
  let secondaryHits = 0;

  const primary = await startMockUpstream((req, res) => {
    primaryHits++;
    if (primaryMode === '500') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Internal error' }));
    } else if (primaryMode === '429') {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Rate limited' }));
    } else if (primaryMode === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true, data: [] }));
        }
      }, 300);
    }
  });

  const secondary = await startMockUpstream((req, res) => {
    secondaryHits++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      data: [{
        id: 'track-42',
        name: 'Secondary Mirror Track',
        artists: { primary: [{ name: 'Mirror Artist' }] },
        downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/track-42.mp4' }],
        duration: 215,
      }],
    }));
  });

  try {
    process.env.JIOSAAVN_API_ENDPOINTS = `${primary.baseUrl},${secondary.baseUrl}`;

    // 1. Primary 500 -> secondary succeeds
    primaryMode = '500';
    const song1 = await saavnClient.getSong('track-42');
    assert.ok(song1);
    assert.equal(song1.id, 'track-42');
    assert.equal(song1.title, 'Secondary Mirror Track');
    assert.equal(song1.url, 'https://aac.saavncdn.com/track-42.mp4');
    assert.equal(primaryHits, 1);
    assert.equal(secondaryHits, 1);

    // 2. Primary 429 -> secondary succeeds
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
    primaryMode = '429';
    const song2 = await saavnClient.getSong('track-42');
    assert.equal(song2.id, 'track-42');
    assert.equal(secondaryHits, 2);

    // 3. Primary timeout -> secondary succeeds
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
    primaryMode = 'timeout';
    const data3 = await saavnClient.fetchJson('/songs/track-42', { timeout: 60 });
    assert.equal(data3.data[0].id, 'track-42');
    assert.equal(secondaryHits, 3);
  } finally {
    await primary.close();
    await secondary.close();
    if (prevEnv === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEnv;
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
  }
});

test('saavnClient: circuit breaker opens after consecutive failures, skips unhealthy host during cooldown, and recovers after cooldown', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const calls = { primary: 0, secondary: 0 };
  let primaryHealthy = false;

  const mockFetch = async (url) => {
    if (url.startsWith('https://primary.test/api')) {
      calls.primary++;
      if (!primaryHealthy) {
        return { ok: false, status: 503, json: async () => ({ success: false }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [{ id: 'from-primary' }] }) };
    }
    calls.secondary++;
    return { ok: true, status: 200, json: async () => ({ success: true, data: [{ id: 'from-secondary' }] }) };
  };

  const opts = {
    endpoints: ['https://primary.test/api', 'https://secondary.test/api'],
    failureThreshold: 2,
    cooldownMs: 30_000,
    now,
    fetchImpl: mockFetch,
  };

  // Failure 1 on primary -> fails over to secondary (circuit still closed)
  const r1 = await saavnClient.fetchJson('/songs/1', opts);
  assert.equal(r1.data[0].id, 'from-secondary');
  assert.equal(calls.primary, 1);
  assert.equal(calls.secondary, 1);
  assert.equal(saavnClient.getCircuitBreakerState(now)['https://primary.test/api'].isOpen, false);

  // Failure 2 on primary -> hits threshold, opens circuit for 30s
  const r2 = await saavnClient.fetchJson('/songs/2', opts);
  assert.equal(r2.data[0].id, 'from-secondary');
  assert.equal(calls.primary, 2);
  assert.equal(calls.secondary, 2);
  assert.equal(saavnClient.getCircuitBreakerState(now)['https://primary.test/api'].isOpen, true);

  // During cooldown window: primary MUST be skipped immediately (0 additional calls)
  nowMs += 10_000;
  const r3 = await saavnClient.fetchJson('/songs/3', opts);
  assert.equal(r3.data[0].id, 'from-secondary');
  assert.equal(calls.primary, 2, 'Primary must be skipped during cooldown');
  assert.equal(calls.secondary, 3);

  // After cooldown window expires: primary is tried again and recovers
  nowMs += 25_000;
  primaryHealthy = true;
  const r4 = await saavnClient.fetchJson('/songs/4', opts);
  assert.equal(r4.data[0].id, 'from-primary');
  assert.equal(calls.primary, 3, 'Primary should be retried after cooldown expires');
  assert.equal(saavnClient.getCircuitBreakerState(now)['https://primary.test/api'].isOpen, false);
  assert.equal(saavnClient.getCircuitBreakerState(now)['https://primary.test/api'].consecutiveFailures, 0);
});

test('Server /api/catalog/* routes: failover, edge caching, and ?refresh=1 cache bypass + alternate mirror preference', async () => {
  const prevEnv = process.env.JIOSAAVN_API_ENDPOINTS;
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const mirror1Hits = [];
  const mirror2Hits = [];
  let mirror1FailSong = true;

  const mirror1 = await startMockUpstream((req, res) => {
    mirror1Hits.push(req.url);
    if (mirror1FailSong && req.url.startsWith('/api/songs/failover-song')) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Bad gateway' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.startsWith('/api/songs/refresh-song')) {
      res.end(JSON.stringify({
        success: true,
        data: [{ id: 'refresh-song', name: 'Track', downloadUrl: [{ url: 'https://aac.saavncdn.com/mirror1.mp4' }] }],
      }));
      return;
    }
    res.end(JSON.stringify({ success: true, data: { results: [{ id: 'm1', name: 'Mirror 1 Result' }], songs: [{ id: 'm1', name: 'Mirror 1 Song' }] } }));
  });

  const mirror2 = await startMockUpstream((req, res) => {
    mirror2Hits.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.startsWith('/api/songs/failover-song')) {
      res.end(JSON.stringify({
        success: true,
        data: [{ id: 'failover-song', name: 'Recovered From Secondary', downloadUrl: [{ url: 'https://aac.saavncdn.com/secondary.mp4' }] }],
      }));
      return;
    }
    if (req.url.startsWith('/api/songs/refresh-song')) {
      res.end(JSON.stringify({
        success: true,
        data: [{ id: 'refresh-song', name: 'Track', downloadUrl: [{ url: 'https://aac.saavncdn.com/mirror2-fresh.mp4' }] }],
      }));
      return;
    }
    res.end(JSON.stringify({ success: true, data: { results: [{ id: 'm2', name: 'Mirror 2 Result' }] } }));
  });

  try {
    process.env.JIOSAAVN_API_ENDPOINTS = `${mirror1.baseUrl},${mirror2.baseUrl}`;

    // 1. /api/catalog/songs/:id fails over from primary to secondary and gets public edge cache header
    const res1 = createMockRes();
    await serverHandler({ method: 'GET', url: '/api/catalog/songs/failover-song', headers: { host: 'localhost:3000' } }, res1);
    assert.equal(res1.status, 200);
    assert.equal(res1.json().data[0].name, 'Recovered From Secondary');
    assert.match(res1.headers['cache-control'], /s-maxage=86400/);

    // 2. /api/catalog/songs/:id normal fetch hits mirror1, then ?refresh=1 bypasses cache, prefers mirror2, and is uncached
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
    mirror1FailSong = false;

    const resNormal = createMockRes();
    await vercelApiHandler({ method: 'GET', url: '/api/catalog/songs/refresh-song', headers: { host: 'tunes.d-verse.in' } }, resNormal);
    assert.equal(resNormal.status, 200);
    assert.equal(resNormal.json().data[0].downloadUrl[0].url, 'https://aac.saavncdn.com/mirror1.mp4');
    assert.match(resNormal.headers['cache-control'], /s-maxage=86400/);

    const resRefresh = createMockRes();
    await vercelApiHandler({ method: 'GET', url: '/api/catalog/songs/refresh-song?refresh=1', headers: { host: 'tunes.d-verse.in' } }, resRefresh);
    assert.equal(resRefresh.status, 200);
    assert.equal(resRefresh.json().data[0].downloadUrl[0].url, 'https://aac.saavncdn.com/mirror2-fresh.mp4');
    assert.equal(resRefresh.headers['cache-control'], 'no-store, private', 'Refresh requests must remain uncached');

    // 3. Other catalog metadata routes return 200 with public edge cache headers
    const catalogPaths = [
      '/api/catalog/search/songs?query=kesariya&limit=5',
      '/api/catalog/search/albums?query=rockstar&limit=5',
      '/api/catalog/search/artists?query=arijit&limit=5',
      '/api/catalog/songs/refresh-song/suggestions?limit=5',
      '/api/catalog/albums?id=alb-1',
      '/api/catalog/artists?id=art-1',
      '/api/catalog/playlists?id=47599074',
      '/api/catalog/trending?limit=5',
    ];
    for (const p of catalogPaths) {
      const r = createMockRes();
      await vercelApiHandler({ method: 'GET', url: p, headers: { host: 'tunes.d-verse.in' } }, r);
      assert.equal(r.status, 200, `Expected 200 for ${p}`);
      assert.match(r.headers['cache-control'], /s-maxage=86400/, `Expected edge cache header for ${p}`);
    }
  } finally {
    await mirror1.close();
    await mirror2.close();
    if (prevEnv === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEnv;
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
  }
});

test('/api/catalog/stream-proxy: enforces strict SSRF allowlist (403) and supports HTTP Range seeking (206)', async () => {
  const forbiddenUrls = [
    'https://evil.example.com/audio.mp4',
    'https://evil-saavncdn.com/audio.mp4',
    'https://127.0.0.1/audio.mp4',
    'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/audio.mp4',
    'https://localhost/audio.mp4',
    'http://aac.saavncdn.com/audio.mp4',
    'https://user:pass@aac.saavncdn.com/audio.mp4',
    'https://aac.saavncdn.com:8443/audio.mp4',
  ];

  for (const badUrl of forbiddenUrls) {
    const res = createMockRes();
    await serverHandler({
      method: 'GET',
      url: `/api/catalog/stream-proxy?url=${encodeURIComponent(badUrl)}`,
      headers: { host: 'localhost:3000' },
    }, res);
    assert.equal(res.status, 403, `Expected 403 for disallowed URL: ${badUrl}`);
    assert.equal(res.headers['cache-control'], 'no-store, private');
  }

  // Missing URL -> 400
  const missingRes = createMockRes();
  await serverHandler({
    method: 'GET',
    url: '/api/catalog/stream-proxy',
    headers: { host: 'localhost:3000' },
  }, missingRes);
  assert.equal(missingRes.status, 400);

  // Redirect to non-allowlisted host -> 403
  const redirectRes = createMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'GET', headers: {} },
    redirectRes,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/track.mp4')),
    {
      fetchImpl: async () => ({
        status: 302,
        ok: false,
        headers: new Headers({ location: 'http://169.254.169.254/latest/meta-data/' }),
      }),
    }
  );
  assert.equal(redirectRes.status, 403, 'Redirect to non-allowlisted host must be rejected with 403');

  // Allowlisted audio CDN with Range header -> forwards Range and streams 206 Partial Content
  let capturedHeaders = null;
  const fullAudio = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
  const slice = fullAudio.subarray(0, 16);
  const rangeRes = createMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'GET', headers: { range: 'bytes=0-15' } },
    rangeRes,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/song/track_320.mp4')),
    {
      fetchImpl: async (target, init) => {
        capturedHeaders = init.headers;
        return {
          status: 206,
          ok: true,
          headers: new Headers({
            'content-type': 'audio/mp4',
            'content-length': String(slice.length),
            'content-range': `bytes 0-15/${fullAudio.length}`,
            'accept-ranges': 'bytes',
          }),
          body: null,
          arrayBuffer: async () => slice,
        };
      },
    }
  );
  assert.equal(capturedHeaders.range, 'bytes=0-15');
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers['content-range'], `bytes 0-15/${fullAudio.length}`);
  assert.equal(rangeRes.headers['accept-ranges'], 'bytes');
  assert.equal(rangeRes.headers['cache-control'], 'no-store, private');
  assert.equal(rangeRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(rangeRes.headers['content-disposition'], 'inline');
  assert.equal(rangeRes.bodyBuffer.toString('utf8'), slice.toString('utf8'));
});

test('/api/catalog/stream-proxy: rejects non-audio MIME types and sets defensive headers on allowed audio responses', async () => {
  const blockedTypes = [
    'text/html; charset=utf-8',
    'image/svg+xml',
    'application/javascript',
    'text/plain',
  ];

  for (const contentType of blockedTypes) {
    let bodyCancelled = false;
    const res = createMockRes();
    await streamProxy.handleStreamProxy(
      { method: 'GET', headers: {} },
      res,
      new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://c.saavncdn.com/inert-check.html')),
      {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': contentType }),
          body: {
            cancel: async () => { bodyCancelled = true; },
          },
          arrayBuffer: async () => Buffer.from('<!-- inert-marker -->'),
        }),
      }
    );
    assert.equal(res.status, 502, `Expected 502 for blocked Content-Type: ${contentType}`);
    assert.match(res.headers['content-type'], /^application\/json/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(bodyCancelled, true, `Expected upstream body to be cancelled for ${contentType}`);
  }

  // End-to-end check through server.js matching the inert-check.html reproduction
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (targetUrl) => {
      if (targetUrl === 'https://c.saavncdn.com/inert-check.html') {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
          body: null,
          arrayBuffer: async () => Buffer.from('<!-- inert-marker -->'),
        };
      }
      throw new Error(`Unexpected fetch URL: ${targetUrl}`);
    };

    const serverRes = createMockRes();
    await serverHandler({
      method: 'GET',
      url: '/api/catalog/stream-proxy?url=' + encodeURIComponent('https://c.saavncdn.com/inert-check.html'),
      headers: { host: 'localhost:3000' },
    }, serverRes);
    assert.equal(serverRes.status, 502);
    assert.notEqual(serverRes.headers['content-type'], 'text/html; charset=utf-8');
    assert.match(serverRes.headers['content-type'], /^application\/json/);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Allowed audio/fallback MIME types (including missing Content-Type -> audio/mp4)
  const allowedCases = [
    { upstream: 'audio/mp4', expected: 'audio/mp4' },
    { upstream: 'audio/mpeg; charset=binary', expected: 'audio/mpeg' },
    { upstream: 'application/octet-stream', expected: 'application/octet-stream' },
    { upstream: 'video/mp4', expected: 'video/mp4' },
    { upstream: null, expected: 'audio/mp4' },
  ];

  for (const { upstream, expected } of allowedCases) {
    const hdrs = new Headers({ 'accept-ranges': 'bytes' });
    if (upstream !== null) hdrs.set('content-type', upstream);
    const payload = Buffer.from('audio-bytes-ok');
    const res = createMockRes();
    await streamProxy.handleStreamProxy(
      { method: 'GET', headers: { origin: 'https://tunes.d-verse.in' } },
      res,
      new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/track.mp4')),
      {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: hdrs,
          body: null,
          arrayBuffer: async () => payload,
        }),
      }
    );
    assert.equal(res.status, 200, `Expected 200 for allowed Content-Type: ${upstream}`);
    assert.equal(res.headers['content-type'], expected);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['content-disposition'], 'inline');
    assert.equal(res.headers['access-control-allow-origin'], 'https://tunes.d-verse.in');
    assert.equal(res.headers['accept-ranges'], 'bytes');
    assert.equal(res.bodyBuffer.toString('utf8'), 'audio-bytes-ok');
  }
});

test('/api/catalog/stream-proxy: enforces Content-Length cap, arrayBuffer cap, Web stream byte cap, and idle timeout', async () => {
  // 1. Oversized Content-Length rejected with 413 before streaming
  let arrayBufferCalled = false;
  const clRes = createMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'GET', headers: {} },
    clRes,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/huge.mp4')),
    {
      maxBytes: 1024,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'audio/mp4',
          'content-length': '2048',
        }),
        body: null,
        arrayBuffer: async () => {
          arrayBufferCalled = true;
          return Buffer.alloc(2048);
        },
      }),
    }
  );
  assert.equal(clRes.status, 413);
  assert.equal(arrayBufferCalled, false, 'Must reject oversized Content-Length before reading body');

  // 2. Non-numeric Content-Length is ignored, but arrayBuffer() exceeding maxBytes is rejected with 413 before headers are sent
  const fallbackCapRes = createMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'GET', headers: {} },
    fallbackCapRes,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/unknown-len.mp4')),
    {
      maxBytes: 16,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'audio/mp4',
          'content-length': 'not-a-number',
        }),
        body: null,
        arrayBuffer: async () => Buffer.alloc(32, 0x61),
      }),
    }
  );
  assert.equal(fallbackCapRes.status, 413);
  assert.match(fallbackCapRes.headers['content-type'], /^application\/json/);

  // 3. Web ReadableStream path: valid stream delivers full audio with nosniff
  const streamOkRes = createMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'GET', headers: {} },
    streamOkRes,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/stream-ok.mp4')),
    {
      maxBytes: 64,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'audio/mp4' }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(Buffer.from('chunk-1-')));
            controller.enqueue(new Uint8Array(Buffer.from('chunk-2')));
            controller.close();
          },
        }),
      }),
    }
  );
  assert.equal(streamOkRes.status, 200);
  assert.equal(streamOkRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(streamOkRes.headers['content-disposition'], 'inline');
  assert.equal(streamOkRes.bodyBuffer.toString('utf8'), 'chunk-1-chunk-2');

  // 4. Web ReadableStream path: exceeding maxBytes aborts signal and stops forwarding
  let streamSignalAborted = false;
  const streamCapRes = createMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'GET', headers: {} },
    streamCapRes,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/stream-huge.mp4')),
    {
      maxBytes: 10,
      fetchImpl: async (_url, init) => {
        init.signal.addEventListener('abort', () => { streamSignalAborted = true; });
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'audio/mp4' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(Buffer.from('123456'))); // 6 bytes (allowed)
              controller.enqueue(new Uint8Array(Buffer.from('789012'))); // +6 = 12 bytes (> 10, must abort)
              controller.close();
            },
          }),
        };
      },
    }
  );
  assert.equal(streamSignalAborted, true, 'Upstream AbortSignal must be aborted when Web stream exceeds maxBytes');
  assert.equal(streamCapRes.writableEnded, true);
  assert.ok(streamCapRes.bodyBuffer.length <= 10, 'Forwarded bytes must not exceed maxBytes');

  // 5. Web ReadableStream path: idle stall triggers idle timeout and aborts cleanly
  let stallSignalAborted = false;
  const stallRes = createMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'GET', headers: {} },
    stallRes,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/stalled.mp4')),
    {
      idleTimeoutMs: 50,
      fetchImpl: async (_url, init) => {
        init.signal.addEventListener('abort', () => { stallSignalAborted = true; });
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'audio/mp4' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(Buffer.from('partial')));
              // Intentionally never close or send more data to simulate upstream stall
            },
          }),
        };
      },
    }
  );
  assert.equal(stallSignalAborted, true, 'Upstream AbortSignal must be aborted on streaming idle timeout');
  assert.equal(stallRes.writableEnded, true, 'Response must be ended cleanly after streaming idle timeout');
});

test('streamProxy: awaits multi-chunk Web ReadableStream transfer before resolving and cleans up close listener', async () => {
  const parts = ['chunk-one|', 'chunk-two|', 'chunk-three'];
  const fullPayload = parts.join('');
  let enqueuedCount = 0;
  let resolved = false;
  let resolvedBeforeAllChunks = false;

  const webStream = new ReadableStream({
    async start(controller) {
      for (const part of parts) {
        await new Promise((r) => setTimeout(r, 15));
        if (resolved) resolvedBeforeAllChunks = true;
        enqueuedCount += 1;
        controller.enqueue(new TextEncoder().encode(part));
      }
      await new Promise((r) => setTimeout(r, 15));
      if (resolved) resolvedBeforeAllChunks = true;
      controller.close();
    },
  });

  let closeListenerActiveDuringWrite = false;
  const res = createWritableMockRes({
    onWrite(_buf, stream) {
      if (stream.listeners('close').some((fn) => fn.name === 'onClose')) {
        closeListenerActiveDuringWrite = true;
      }
    },
  });
  let capturedHeaders = null;

  const proxyPromise = streamProxy.handleStreamProxy(
    { method: 'GET', headers: { range: `bytes=0-${fullPayload.length - 1}`, 'if-range': '"etag-1"' } },
    res,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/song/stream_320.mp4')),
    {
      fetchImpl: async (_target, init) => {
        capturedHeaders = init.headers;
        return {
          status: 206,
          ok: true,
          headers: new Headers({
            'content-type': 'audio/mp4',
            'content-length': String(fullPayload.length),
            'content-range': `bytes 0-${fullPayload.length - 1}/${fullPayload.length}`,
            'accept-ranges': 'bytes',
          }),
          body: webStream,
        };
      },
    }
  ).then(() => {
    resolved = true;
  });

  await proxyPromise;

  assert.equal(resolvedBeforeAllChunks, false, 'handleStreamProxy must not resolve before all chunks are enqueued and flushed');
  assert.equal(enqueuedCount, parts.length);
  assert.equal(closeListenerActiveDuringWrite, true, 'close listener must remain attached during stream transfer');
  assert.equal(res.writableEnded, true, 'res.writableEnded must be true before handleStreamProxy resolves');
  assert.equal(res.status, 206);
  assert.equal(capturedHeaders.range, `bytes=0-${fullPayload.length - 1}`);
  assert.equal(capturedHeaders['if-range'], '"etag-1"');
  assert.equal(res.headers['cache-control'], 'no-store, private');
  assert.equal(res.bodyBuffer.toString('utf8'), fullPayload);
  assert.equal(res.listeners('close').some((fn) => fn.name === 'onClose'), false, 'close listener must be cleaned up in finally');
});

test('streamProxy: aborts upstream fetch and settles cleanly when client disconnects mid-stream', async () => {
  let capturedSignal = null;
  let streamCanceled = false;

  const res = createWritableMockRes({
    onWrite(_buf, stream) {
      // Simulate client disconnecting right after receiving the first chunk
      if (!stream.destroyed) {
        setImmediate(() => stream.destroy());
      }
    },
  });

  const webStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('first-chunk'));
    },
    pull() {
      return new Promise((resolve) => {
        if (capturedSignal && capturedSignal.aborted) {
          resolve();
          return;
        }
        if (capturedSignal) {
          capturedSignal.addEventListener('abort', () => resolve(), { once: true });
        }
      });
    },
    cancel() {
      streamCanceled = true;
    },
  });

  await assert.doesNotReject(async () => {
    await streamProxy.handleStreamProxy(
      { method: 'GET', headers: {} },
      res,
      new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/song/disconnect.mp4')),
      {
        fetchImpl: async (_target, init) => {
          capturedSignal = init.signal;
          return {
            status: 200,
            ok: true,
            headers: new Headers({
              'content-type': 'audio/mp4',
              'accept-ranges': 'bytes',
            }),
            body: webStream,
          };
        },
      }
    );
  });

  assert.ok(capturedSignal, 'upstream fetch must receive an AbortSignal');
  assert.equal(capturedSignal.aborted, true, 'client disconnect must abort the upstream AbortController signal');
  assert.equal(res.destroyed, true);
  assert.equal(streamCanceled, true, 'upstream Web ReadableStream should be canceled on disconnect');
  assert.equal(res.listeners('close').some((fn) => fn.name === 'onClose'), false, 'close listener must be cleaned up after disconnect');
});

test('streamProxy: HEAD forwards upstream method and cancels any upstream body without reading it', async () => {
  let capturedMethod = null;
  let capturedHeaders = null;
  let cancelCalled = false;
  let readerCalled = false;

  const res = createWritableMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'HEAD', headers: { range: 'bytes=0-15' } },
    res,
    new URL('http://localhost:3000/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/song/head.mp4')),
    {
      fetchImpl: async (_target, init) => {
        capturedMethod = init.method;
        capturedHeaders = init.headers;
        return {
          status: 200,
          ok: true,
          headers: new Headers({
            'content-type': 'audio/mp4',
            'content-length': '12345',
            'accept-ranges': 'bytes',
          }),
          body: {
            async cancel() {
              cancelCalled = true;
            },
            getReader() {
              readerCalled = true;
              throw new Error('HEAD must not read upstream response body');
            },
          },
        };
      },
    }
  );

  assert.equal(capturedMethod, 'HEAD');
  assert.equal(capturedHeaders.range, 'bytes=0-15');
  assert.equal(cancelCalled, true, 'HEAD must cancel any upstream body to avoid leaking connections');
  assert.equal(readerCalled, false, 'HEAD must not read upstream response body');
  assert.equal(res.status, 200);
  assert.equal(res.writableEnded, true);
  assert.equal(res.headers['content-length'], '12345');
  assert.equal(res.headers['cache-control'], 'no-store, private');
  assert.equal(res.bodyBuffer.length, 0);
  assert.equal(res.listenerCount('close'), 0);
});

test('Browser catalog client (src/js/api.js) routes all requests through /api/catalog/* and zero direct mirror URLs exist in src/js/', async () => {
  const jsDir = path.join(__dirname, '..', 'src', 'js');
  for (const file of fs.readdirSync(jsDir)) {
    if (!file.endsWith('.js')) continue;
    const content = fs.readFileSync(path.join(jsDir, file), 'utf8');
    assert.equal(
      content.includes('jiosaavn-api-taupe-phi.vercel.app'),
      false,
      `Browser file src/js/${file} must not reference jiosaavn-api-taupe-phi.vercel.app directly`
    );
  }

  const apiSource = fs.readFileSync(path.join(jsDir, 'api.js'), 'utf8');
  const requestedUrls = [];
  let songCallCount = 0;

  const sandbox = {
    window: {},
    navigator: { onLine: true },
    state: { quality: 'high' },
    FALLBACK_ART: '/assets/favicon.png',
    sanitizeImageUrl: (u) => u,
    utils: {
      decodeHtml: (s) => s,
      deduplicateSongs: (arr) => arr,
      areDuplicateTracks: () => false,
    },
    AbortController: global.AbortController,
    setTimeout,
    clearTimeout,
    console,
    fetch: async (url) => {
      requestedUrls.push(url);
      if (url === '/api/catalog/songs/s1' || url === '/api/catalog/songs/s1?refresh=1') {
        songCallCount++;
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: [{
              id: 's1',
              name: 'Demo',
              artists: { primary: [{ name: 'Artist' }] },
              downloadUrl: [{ url: `https://aac.saavncdn.com/s1-v${songCallCount}.mp4` }],
            }],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({ success: true, data: { results: [], songs: [] } }),
      };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(apiSource, sandbox, { filename: 'src/js/api.js' });

  const api = sandbox.window.jiosaavnAPI;
  await api.searchSongs('kesariya', 5);
  await api.searchAlbums('rockstar');
  await api.searchArtists('arijit');
  await api.getAlbum('alb-1');
  await api.getSongSuggestions('s1', 5);

  const firstSong = await api.getSong('s1');
  assert.equal(firstSong.url, 'https://aac.saavncdn.com/s1-v1.mp4');

  // Cached hit should not refetch
  const cachedSong = await api.getSong('s1');
  assert.equal(cachedSong.url, 'https://aac.saavncdn.com/s1-v1.mp4');
  assert.equal(songCallCount, 1);

  // Refresh hit MUST bypass client cache and request ?refresh=1
  const refreshedSong = await api.getSong('s1', { refresh: true });
  assert.equal(refreshedSong.url, 'https://aac.saavncdn.com/s1-v2.mp4');
  assert.equal(songCallCount, 2);
  assert.ok(requestedUrls.includes('/api/catalog/songs/s1?refresh=1'));

  for (const url of requestedUrls) {
    assert.ok(url.startsWith('/api/catalog/'), `Expected same-origin /api/catalog/* URL, got: ${url}`);
  }
});

test('player.js recoverFromAudioError: refreshes via /api/catalog/songs/:id?refresh=1, preserves timestamp, and falls back to stream-proxy', async () => {
  const playerSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'player.js'), 'utf8');
  assert.doesNotMatch(playerSource, /switchToNextApi/, 'Dead switchToNextApi branch must be removed');
  assert.match(playerSource, /jiosaavnAPI\.getSong\(state\.currentTrack\.id,\s*\{\s*refresh:\s*true\s*\}\)/);
  assert.match(playerSource, /jiosaavnAPI\.getStreamProxyUrl\(/);

  // Extract and execute the real recoverFromAudioError function from src/js/player.js
  const startIdx = playerSource.indexOf('const recoverFromAudioError = async () => {');
  const endIdx = playerSource.indexOf('const isOfflineBlockedTrack =', startIdx);
  assert.ok(startIdx > -1 && endIdx > startIdx, 'Could not locate recoverFromAudioError in src/js/player.js');
  const recoverSnippet = playerSource.slice(startIdx, endIdx) + '\nthis.recoverFromAudioError = recoverFromAudioError;';

  let nextCalls = 0;
  let playCalls = 0;
  let refreshOptionsSeen = null;
  const audio = {
    currentTime: 67.5,
    src: 'https://aac.saavncdn.com/stale.mp4',
    crossOrigin: '',
    error: { code: 2 },
    load() {},
    pause() {},
    async play() { playCalls++; },
  };
  const state = {
    currentTrack: { id: 'song-99', url: 'https://aac.saavncdn.com/stale.mp4' },
    _audioRetryCount: 2, // Next error is Attempt 3 (refresh)
    _usingStreamProxy: false,
    playing: true,
    userPaused: false,
    loading: false,
  };
  const sandbox = {
    window: {},
    navigator: { onLine: true },
    audio,
    state,
    isAudioRecoveryPending: false,
    offlineStore: { isDownloaded: () => false },
    ui: { setPlayerLoading() {}, updatePlayBtn() {}, showToast() {} },
    player: { next() { nextCalls++; } },
    jiosaavnAPI: {
      async getSong(id, opts) {
        refreshOptionsSeen = { id, opts };
        return { id, url: 'https://aac.saavncdn.com/fresh-secondary.mp4' };
      },
      getStreamProxyUrl: (u) => `/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`,
    },
    setTimeout,
    clearTimeout,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(recoverSnippet, sandbox);

  // Attempt 3: refreshes from secondary mirror and resumes at 67.5s without skipping
  await sandbox.recoverFromAudioError();
  assert.equal(refreshOptionsSeen.id, 'song-99');
  assert.equal(refreshOptionsSeen.opts.refresh, true);
  assert.equal(audio.src, 'https://aac.saavncdn.com/fresh-secondary.mp4');
  assert.equal(audio.currentTime, 67.5);
  assert.equal(playCalls, 1);
  assert.equal(nextCalls, 0, 'Must not skip to player.next() when refresh succeeds');

  // Attempt 4: if direct CDN still fails, falls back to /api/catalog/stream-proxy and preserves timestamp
  await sandbox.recoverFromAudioError();
  assert.equal(
    audio.src,
    `/api/catalog/stream-proxy?url=${encodeURIComponent('https://aac.saavncdn.com/fresh-secondary.mp4')}`
  );
  assert.equal(audio.currentTime, 67.5);
  assert.equal(playCalls, 2);
  assert.equal(nextCalls, 0, 'Must not skip to player.next() when stream-proxy fallback succeeds');

  // Attempt 5: once stream-proxy also fails, skip to next track
  await sandbox.recoverFromAudioError();
  assert.equal(nextCalls, 1, 'Should skip to player.next() only after stream-proxy fallback is exhausted');
});

function createStreamableMockRes() {
  let statusCode = 200;
  const headers = {};
  const chunks = [];
  const res = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      callback();
    },
  });
  res.headersSent = false;
  res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
  res.getHeader = (k) => headers[k.toLowerCase()];
  res.writeHead = (code, statusMessage, hdrs) => {
    statusCode = code;
    const obj = (statusMessage && typeof statusMessage === 'object') ? statusMessage : hdrs;
    if (obj) {
      for (const [k, v] of Object.entries(obj)) {
        headers[k.toLowerCase()] = v;
      }
    }
    res.headersSent = true;
  };
  Object.defineProperty(res, 'status', { get: () => statusCode });
  Object.defineProperty(res, 'headers', { get: () => headers });
  Object.defineProperty(res, 'bodyBuffer', { get: () => Buffer.concat(chunks) });
  return res;
}

test('/api/catalog/stream-proxy: caps Range chunks to 2 MiB, synthesizes initial Range on GET, and handles mid-file and suffix ranges', async () => {
  const MAX_CHUNK = 2 * 1024 * 1024;
  assert.equal(streamProxy.MAX_STREAM_CHUNK_BYTES, MAX_CHUNK);

  const trackUrl = 'https://aac.saavncdn.com/song/trending_320.mp4';
  const proxyUrl = new URL(`http://localhost:3000/api/catalog/stream-proxy?url=${encodeURIComponent(trackUrl)}`);
  const totalTrackBytes = 10 * 1024 * 1024;

  const cases = [
    { name: 'open-ended bytes=0-', incoming: 'bytes=0-', expected: 'bytes=0-2097151', contentRange: `bytes 0-2097151/${totalTrackBytes}`, contentLength: MAX_CHUNK },
    { name: 'missing Range on GET', incoming: undefined, expected: 'bytes=0-2097151', contentRange: `bytes 0-2097151/${totalTrackBytes}`, contentLength: MAX_CHUNK },
    { name: 'bounded within limit', incoming: 'bytes=0-15', expected: 'bytes=0-15', contentRange: `bytes 0-15/${totalTrackBytes}`, contentLength: 16 },
    { name: 'bounded exceeding 2 MiB', incoming: 'bytes=0-9000000', expected: 'bytes=0-2097151', contentRange: `bytes 0-2097151/${totalTrackBytes}`, contentLength: MAX_CHUNK },
    { name: 'mid-file open-ended', incoming: 'bytes=4194304-', expected: 'bytes=4194304-6291455', contentRange: `bytes 4194304-6291455/${totalTrackBytes}`, contentLength: MAX_CHUNK },
    { name: 'suffix within limit', incoming: 'bytes=-500', expected: 'bytes=-500', contentRange: `bytes ${totalTrackBytes - 500}-${totalTrackBytes - 1}/${totalTrackBytes}`, contentLength: 500 },
    { name: 'suffix exceeding limit', incoming: 'bytes=-5000000', expected: 'bytes=-2097152', contentRange: `bytes ${totalTrackBytes - MAX_CHUNK}-${totalTrackBytes - 1}/${totalTrackBytes}`, contentLength: MAX_CHUNK },
    { name: 'malformed range falls back to initial 2 MiB chunk', incoming: 'bytes=abc-def', expected: 'bytes=0-2097151', contentRange: `bytes 0-2097151/${totalTrackBytes}`, contentLength: MAX_CHUNK },
  ];

  for (const tc of cases) {
    let seenMethod = null;
    let seenHeaders = null;
    const res = createMockRes();
    const reqHeaders = tc.incoming === undefined ? {} : { range: tc.incoming };
    await streamProxy.handleStreamProxy(
      { method: 'GET', headers: reqHeaders },
      res,
      proxyUrl,
      {
        fetchImpl: async (_target, init) => {
          seenMethod = init.method;
          seenHeaders = init.headers;
          return {
            status: 206,
            ok: true,
            headers: new Headers({
              'content-type': 'audio/mp4',
              'content-length': String(tc.contentLength),
              'content-range': tc.contentRange,
              'accept-ranges': 'bytes',
            }),
            body: null,
            arrayBuffer: async () => Buffer.from('chunk-ok'),
          };
        },
      }
    );

    assert.equal(seenMethod, 'GET', `${tc.name}: expected GET upstream`);
    assert.equal(seenHeaders.range, tc.expected, `${tc.name}: unexpected upstream Range header`);
    assert.equal(res.status, 206, `${tc.name}: expected 206 Partial Content`);
    assert.equal(res.headers['content-range'], tc.contentRange, `${tc.name}: expected Content-Range preserved`);
    assert.equal(res.headers['accept-ranges'], 'bytes', `${tc.name}: expected Accept-Ranges preserved`);
    assert.ok(Number(res.headers['content-length']) <= MAX_CHUNK, `${tc.name}: Content-Length must not exceed 2 MiB`);
  }
});

test('/api/catalog/stream-proxy: forwards HEAD upstream without downloading body', async () => {
  const trackUrl = 'https://aac.saavncdn.com/song/head_check_320.mp4';
  const proxyUrl = new URL(`http://localhost:3000/api/catalog/stream-proxy?url=${encodeURIComponent(trackUrl)}`);
  let seenMethod = null;
  let seenHeaders = null;
  let bodyReadAttempted = false;

  const res = createMockRes();
  await streamProxy.handleStreamProxy(
    { method: 'HEAD', headers: {} },
    res,
    proxyUrl,
    {
      fetchImpl: async (_target, init) => {
        seenMethod = init.method;
        seenHeaders = init.headers;
        return {
          status: 200,
          ok: true,
          headers: new Headers({
            'content-type': 'audio/mp4',
            'content-length': '8388608',
            'accept-ranges': 'bytes',
            etag: '"audio-etag-1"',
          }),
          body: null,
          arrayBuffer: async () => {
            bodyReadAttempted = true;
            return Buffer.from('should-not-download');
          },
        };
      },
    }
  );

  assert.equal(seenMethod, 'HEAD', 'HEAD request must forward method: HEAD upstream');
  assert.equal(seenHeaders.range, undefined, 'HEAD without Range should not synthesize a Range header');
  assert.equal(bodyReadAttempted, false, 'HEAD must not download audio body');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'audio/mp4');
  assert.equal(res.headers['content-length'], '8388608');
  assert.equal(res.headers['accept-ranges'], 'bytes');
  assert.equal(res.headers.etag, '"audio-etag-1"');
  assert.equal(res.bodyBuffer.length, 0);
});

test('/api/catalog/stream-proxy: awaits ReadableStream completion and aborts upstream fetch on early res close', async () => {
  const trackUrl = 'https://aac.saavncdn.com/song/slow_stream_320.mp4';
  const proxyUrl = new URL(`http://localhost:3000/api/catalog/stream-proxy?url=${encodeURIComponent(trackUrl)}`);

  // 1. Slow stream completion: handleStreamProxy must remain pending until all chunks finish
  let releaseSecondChunk;
  let normalSignal = null;
  const slowStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(Buffer.from('part-1-')));
      releaseSecondChunk = () => {
        controller.enqueue(new Uint8Array(Buffer.from('part-2')));
        controller.close();
      };
    },
  });

  const normalRes = createStreamableMockRes();
  let resolved = false;
  const pendingPromise = streamProxy.handleStreamProxy(
    { method: 'GET', headers: { range: 'bytes=0-' } },
    normalRes,
    proxyUrl,
    {
      fetchImpl: async (_target, init) => {
        normalSignal = init.signal;
        return {
          status: 206,
          ok: true,
          headers: new Headers({
            'content-type': 'audio/mp4',
            'content-length': '13',
            'content-range': 'bytes 0-12/100',
            'accept-ranges': 'bytes',
          }),
          body: slowStream,
        };
      },
    }
  ).then(() => { resolved = true; });

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(resolved, false, 'handleStreamProxy must not resolve while ReadableStream is still piping');
  assert.equal(normalSignal.aborted, false);

  releaseSecondChunk();
  await pendingPromise;

  assert.equal(resolved, true);
  assert.equal(normalRes.status, 206);
  assert.equal(normalRes.bodyBuffer.toString('utf8'), 'part-1-part-2');
  assert.equal(normalSignal.aborted, false, 'Normal completion must not abort upstream AbortSignal');

  // 2. Early client disconnect: mid-stream res close must abort upstream AbortSignal
  let disconnectSignal = null;
  let streamCancelled = false;
  const stalledStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(Buffer.from('initial-bytes')));
    },
    cancel() {
      streamCancelled = true;
    },
  });

  const disconnectRes = createStreamableMockRes();
  let disconnectResolved = false;
  const disconnectPromise = streamProxy.handleStreamProxy(
    { method: 'GET', headers: { range: 'bytes=0-' } },
    disconnectRes,
    proxyUrl,
    {
      fetchImpl: async (_target, init) => {
        disconnectSignal = init.signal;
        return {
          status: 206,
          ok: true,
          headers: new Headers({
            'content-type': 'audio/mp4',
            'content-length': '2097152',
            'content-range': 'bytes 0-2097151/8388608',
            'accept-ranges': 'bytes',
          }),
          body: stalledStream,
        };
      },
    }
  ).then(() => { disconnectResolved = true; });

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(disconnectResolved, false, 'handleStreamProxy must remain pending while waiting for more chunks');
  assert.equal(disconnectSignal.aborted, false);

  // Simulate client disconnect mid-stream
  disconnectRes.emit('close');
  await disconnectPromise;

  assert.equal(disconnectSignal.aborted, true, 'Mid-stream res close must set AbortSignal.aborted to true');
  assert.equal(streamCancelled, true, 'Mid-stream res close must cancel the upstream ReadableStream');
  assert.equal(disconnectResolved, true);
});

test('vercel.json and api/index.js configure maxDuration and range/HEAD CORS headers for /api/*', async () => {
  const vercelPath = path.join(__dirname, '..', 'vercel.json');
  const vercelConfig = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));

  // Functions maxDuration configured and aligned with STREAM_FETCH_TIMEOUT_MS
  assert.ok(vercelConfig.functions && vercelConfig.functions['api/index.js'], 'vercel.json must configure functions["api/index.js"]');
  const maxDuration = vercelConfig.functions['api/index.js'].maxDuration;
  assert.equal(typeof maxDuration, 'number');
  assert.ok(maxDuration >= 15, `Expected maxDuration >= 15s, got ${maxDuration}`);
  assert.ok(
    streamProxy.STREAM_FETCH_TIMEOUT_MS < maxDuration * 1000,
    `STREAM_FETCH_TIMEOUT_MS (${streamProxy.STREAM_FETCH_TIMEOUT_MS}) must be strictly below maxDuration (${maxDuration * 1000}ms)`
  );

  // /api/(.*) CORS headers in vercel.json
  const apiHeaderRule = (vercelConfig.headers || []).find((h) => h.source === '/api/(.*)');
  assert.ok(apiHeaderRule, 'vercel.json must define headers for /api/(.*)');
  const vercelHeaders = Object.fromEntries(
    apiHeaderRule.headers.map((entry) => [entry.key.toLowerCase(), entry.value])
  );
  assert.match(vercelHeaders['access-control-allow-methods'], /\bHEAD\b/);
  assert.match(vercelHeaders['access-control-allow-headers'], /\bRange\b/);
  assert.match(vercelHeaders['access-control-allow-headers'], /\bIf-Range\b/);
  assert.match(vercelHeaders['access-control-expose-headers'], /\bContent-Length\b/);
  assert.match(vercelHeaders['access-control-expose-headers'], /\bContent-Range\b/);
  assert.match(vercelHeaders['access-control-expose-headers'], /\bAccept-Ranges\b/);

  // api/index.js OPTIONS preflight headers
  const preflightRes = createMockRes();
  await vercelApiHandler(
    { method: 'OPTIONS', url: '/api/catalog/stream-proxy', headers: { host: 'tunes.d-verse.in' } },
    preflightRes
  );
  assert.equal(preflightRes.statusCode, 204);
  assert.match(preflightRes.headers['access-control-allow-methods'], /\bHEAD\b/);
  assert.match(preflightRes.headers['access-control-allow-headers'], /\bRange\b/);
  assert.match(preflightRes.headers['access-control-allow-headers'], /\bIf-Range\b/);
  assert.match(preflightRes.headers['access-control-expose-headers'], /\bContent-Length\b/);
  assert.match(preflightRes.headers['access-control-expose-headers'], /\bContent-Range\b/);
  assert.match(preflightRes.headers['access-control-expose-headers'], /\bAccept-Ranges\b/);
});
test('saavnClient: concurrent ?refresh=1 requests coalesce to 1 upstream fetch and respect per-key refresh cooldown', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  let upstreamHits = 0;
  let mirror1Hits = 0;
  let mirror2Hits = 0;

  const mockFetch = async (url) => {
    upstreamHits += 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
    if (url.startsWith('https://mirror1.test/api')) {
      mirror1Hits += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [{ id: 'song-coalesce', name: `M1-${mirror1Hits}`, downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/m1.mp4' }] }],
        }),
      };
    }
    mirror2Hits += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [{ id: 'song-coalesce', name: `M2-${mirror2Hits}`, downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/m2.mp4' }] }],
      }),
    };
  };

  const opts = {
    endpoints: ['https://mirror1.test/api', 'https://mirror2.test/api'],
    now,
    refreshCooldownMs: 15_000,
    fetchImpl: mockFetch,
  };

  // 1. Initial non-refresh request populates cache from mirror1
  const initial = await saavnClient.proxySongDetails('song-coalesce', opts);
  assert.equal(initial.data[0].name, 'M1-1');
  assert.equal(upstreamHits, 1);

  // 2. Five concurrent refresh requests must coalesce to 1 upstream fetch (preferring mirror2)
  const concurrentResults = await Promise.all(
    Array.from({ length: 5 }, () => saavnClient.proxySongDetails('song-coalesce', { ...opts, refresh: true }))
  );
  assert.equal(upstreamHits, 2, 'Concurrent refresh requests must coalesce to 1 upstream fetch');
  assert.equal(mirror2Hits, 1, 'Refresh must prefer alternate mirror');
  for (const result of concurrentResults) {
    assert.equal(result.data[0].name, 'M2-1');
  }

  // 3. Repeated refresh within cooldown window reuses refreshed cache entry without calling upstream
  nowMs += 5_000;
  const throttled = await saavnClient.proxySongDetails('song-coalesce', { ...opts, refresh: true });
  assert.equal(throttled.data[0].name, 'M2-1');
  assert.equal(upstreamHits, 2, 'Repeated refresh within cooldown must reuse cached entry');

  // 4. After cooldown expires, refresh hits upstream again (alternating back to mirror1)
  nowMs += 11_000;
  const afterCooldown = await saavnClient.proxySongDetails('song-coalesce', { ...opts, refresh: true });
  assert.equal(afterCooldown.data[0].name, 'M1-2');
  assert.equal(upstreamHits, 3, 'Refresh after cooldown expires must hit upstream again');

  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();
});

test('saavnClient: failed refresh does not record cooldown timestamp so immediate retry succeeds', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  let shouldFail = false;
  let hits = 0;

  const mockFetch = async () => {
    hits += 1;
    if (shouldFail) {
      return { ok: false, status: 502, json: async () => ({ success: false }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [{ id: 'song-retry', version: hits, downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/retry.mp4' }] }] }),
    };
  };

  const opts = {
    endpoints: ['https://single-mirror.test/api'],
    now,
    refreshCooldownMs: 15_000,
    fetchImpl: mockFetch,
  };

  // Populate cache first
  const initial = await saavnClient.proxySongDetails('song-retry', opts);
  assert.equal(initial.data[0].version, 1);
  assert.equal(hits, 1);

  // Trigger a failing refresh
  shouldFail = true;
  await assert.rejects(
    () => saavnClient.proxySongDetails('song-retry', { ...opts, refresh: true }),
    /JioSaavn HTTP 502/
  );
  assert.equal(hits, 2);

  // Immediate retry at the same timestamp must NOT be blocked by cooldown
  shouldFail = false;
  const recovered = await saavnClient.proxySongDetails('song-retry', { ...opts, refresh: true });
  assert.equal(recovered.data[0].version, 3);
  assert.equal(hits, 3);

  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();
});

test('Server /api/catalog/*: scopes ?refresh=1 cache bypass to /api/catalog/songs/:id, coalesces concurrent refreshes, and rate-limits excessive refresh bursts', async () => {
  const prevEndpoints = process.env.JIOSAAVN_API_ENDPOINTS;
  const prevRateMax = process.env.JIOSAAVN_REFRESH_RATE_LIMIT_MAX;
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let upstreamSongHits = 0;
  const upstream = await startMockUpstream((req, res) => {
    if (req.url.startsWith('/api/songs/burst-song')) {
      upstreamSongHits += 1;
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          data: [{ id: 'burst-song', name: `Hit ${upstreamSongHits}`, downloadUrl: [{ url: 'https://aac.saavncdn.com/burst.mp4' }] }],
        }));
      }, 50);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: { results: [{ id: 's1', name: 'Demo' }], songs: [{ id: 's1', name: 'Demo' }] } }));
  });

  try {
    process.env.JIOSAAVN_API_ENDPOINTS = upstream.baseUrl;

    // 1. Concurrent ?refresh=1 requests for the same song coalesce to 1 upstream hit
    const refreshResponses = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const res = createMockRes();
        await serverHandler({
          method: 'GET',
          url: '/api/catalog/songs/burst-song?refresh=1',
          headers: { host: 'localhost:3000' },
          socket: { remoteAddress: '198.51.100.10' },
        }, res);
        return res;
      })
    );
    assert.equal(upstreamSongHits, 1, '5 concurrent ?refresh=1 requests must coalesce to 1 upstream fetch');
    for (const res of refreshResponses) {
      assert.equal(res.status, 200);
      assert.equal(res.headers['cache-control'], 'no-store, private');
    }

    // 2. ?refresh=1 on unrelated public catalog routes must NOT disable edge caching
    const nonRefreshablePaths = [
      '/api/catalog/search/songs?query=kesariya&refresh=1',
      '/api/catalog/songs/burst-song/suggestions?limit=5&refresh=1',
      '/api/catalog/albums?id=alb-1&refresh=1',
      '/api/catalog/trending?limit=5&refresh=1',
    ];
    for (const p of nonRefreshablePaths) {
      const serverRes = createMockRes();
      await serverHandler({ method: 'GET', url: p, headers: { host: 'localhost:3000' } }, serverRes);
      assert.equal(serverRes.status, 200, `Expected 200 for ${p} on server.js`);
      assert.match(serverRes.headers['cache-control'], /s-maxage=86400/, `Expected public edge cache header for ${p} on server.js`);

      const vercelRes = createMockRes();
      await vercelApiHandler({ method: 'GET', url: p, headers: { host: 'tunes.d-verse.in' } }, vercelRes);
      assert.equal(vercelRes.status, 200, `Expected 200 for ${p} on api/index.js`);
      assert.match(vercelRes.headers['cache-control'], /s-maxage=86400/, `Expected public edge cache header for ${p} on api/index.js`);
    }

    // 3. Per-IP refresh rate limit returns 429 when exceeded (even if X-Forwarded-For is rotated)
    process.env.JIOSAAVN_REFRESH_RATE_LIMIT_MAX = '2';
    const clientSocket = { remoteAddress: '203.0.113.42' };

    const rl1 = createMockRes();
    await serverHandler({
      method: 'GET',
      url: '/api/catalog/songs/burst-song?refresh=1',
      headers: { host: 'localhost:3000', 'x-forwarded-for': '198.51.100.101' },
      socket: clientSocket,
    }, rl1);
    assert.equal(rl1.status, 200);

    const rl2 = createMockRes();
    await serverHandler({
      method: 'GET',
      url: '/api/catalog/songs/burst-song?refresh=1',
      headers: { host: 'localhost:3000', 'x-forwarded-for': '198.51.100.102' },
      socket: clientSocket,
    }, rl2);
    assert.equal(rl2.status, 200);

    const rl3 = createMockRes();
    await serverHandler({
      method: 'GET',
      url: '/api/catalog/songs/burst-song?refresh=1',
      headers: { host: 'localhost:3000', 'x-forwarded-for': '198.51.100.103' },
      socket: clientSocket,
    }, rl3);
    assert.equal(rl3.status, 429, 'Exceeding per-IP refresh rate limit must return 429 even when X-Forwarded-For is rotated');
    assert.equal(rl3.headers['cache-control'], 'no-store, private');
  } finally {
    await upstream.close();
    if (prevEndpoints === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEndpoints;
    if (prevRateMax === undefined) delete process.env.JIOSAAVN_REFRESH_RATE_LIMIT_MAX;
    else process.env.JIOSAAVN_REFRESH_RATE_LIMIT_MAX = prevRateMax;
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
  }
});

test('saavnClient: staggered hedged failover launches secondary after hedge delay, aborts hung primary, and excludes winning-race cancellations from circuit breaker', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const endpoints = [
    'https://mirror1.test/api',
    'https://mirror2.test/api',
    'https://mirror3.test/api',
  ];
  const starts = [];
  let mirror1Aborted = false;
  let mirror3Hits = 0;

  const mockFetch = (url, { signal } = {}) => new Promise((resolve, reject) => {
    starts.push({ url, at: Date.now() });
    if (url.startsWith(endpoints[0])) {
      signal.addEventListener('abort', () => {
        mirror1Aborted = true;
        reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
      return;
    }
    if (url.startsWith(endpoints[1])) {
      setTimeout(() => {
        resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [{ id: 'hedged-1', from: 'mirror2' }] }),
        });
      }, 10);
      return;
    }
    mirror3Hits++;
    resolve({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [{ id: 'hedged-1', from: 'mirror3' }] }),
    });
  });

  const startedAt = Date.now();
  const result = await saavnClient.fetchJsonWithMeta('/songs/hedged-1', {
    endpoints,
    timeout: 5500,
    hedgeDelayMs: 60,
    fetchImpl: mockFetch,
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(result.endpoint, endpoints[1]);
  assert.equal(result.data.data[0].from, 'mirror2');
  assert.ok(elapsedMs >= 50 && elapsedMs < 500, `Expected hedged completion ~70ms, got ${elapsedMs}ms`);
  assert.equal(mirror1Aborted, true, 'Losing hung primary mirror must be aborted on secondary win');
  assert.equal(mirror3Hits, 0, 'Mirror 3 must not be launched once mirror 2 wins');

  const cbState = saavnClient.getCircuitBreakerState();
  const m1Health = cbState[endpoints[0]];
  assert.equal(
    m1Health ? m1Health.consecutiveFailures : 0,
    0,
    'Winning-race cancellation must not increment circuit-breaker failure count for mirror 1'
  );
  assert.equal(m1Health ? m1Health.isOpen : false, false);
});

test('saavnClient: two hung mirrors hedge to mirror 3 and abort both hung mirrors', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const endpoints = [
    'https://m1.test/api',
    'https://m2.test/api',
    'https://m3.test/api',
  ];
  const aborted = { m1: false, m2: false };

  const mockFetch = (url, { signal } = {}) => new Promise((resolve, reject) => {
    if (url.startsWith(endpoints[0])) {
      signal.addEventListener('abort', () => {
        aborted.m1 = true;
        reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
      return;
    }
    if (url.startsWith(endpoints[1])) {
      signal.addEventListener('abort', () => {
        aborted.m2 = true;
        reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
      return;
    }
    setTimeout(() => {
      resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [{ id: 'hedged-3', from: 'm3' }] }),
      });
    }, 10);
  });

  const startedAt = Date.now();
  const result = await saavnClient.fetchJsonWithMeta('/songs/hedged-3', {
    endpoints,
    timeout: 5500,
    hedgeDelayMs: 50,
    fetchImpl: mockFetch,
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(result.endpoint, endpoints[2]);
  assert.equal(result.data.data[0].from, 'm3');
  assert.ok(elapsedMs >= 90 && elapsedMs < 600, `Expected 2-hedge completion ~110ms, got ${elapsedMs}ms`);
  assert.equal(aborted.m1, true, 'Hung mirror 1 must be aborted when mirror 3 wins');
  assert.equal(aborted.m2, true, 'Hung mirror 2 must be aborted when mirror 3 wins');
});

test('saavnClient: enforces single overall server deadline across all mirrors and records timeout failures', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const endpoints = [
    'https://dead1.test/api',
    'https://dead2.test/api',
    'https://dead3.test/api',
  ];
  const abortedUrls = [];

  const mockFetch = (url, { signal } = {}) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      abortedUrls.push(url);
      reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }, { once: true });
  });

  const startedAt = Date.now();
  await assert.rejects(
    () => saavnClient.fetchJsonWithMeta('/songs/all-dead', {
      endpoints,
      timeout: 140,
      hedgeDelayMs: 35,
      fetchImpl: mockFetch,
    }),
    (err) => err && err.name === 'TimeoutError'
  );
  const elapsedMs = Date.now() - startedAt;

  assert.ok(elapsedMs < 350, `Overall deadline must bound total wait (~140ms), got ${elapsedMs}ms`);
  assert.equal(abortedUrls.length, 3, 'All active mirror attempts must be aborted at deadline');
  const cb = saavnClient.getCircuitBreakerState();
  for (const ep of endpoints) {
    assert.equal(cb[ep].consecutiveFailures, 1, `Timed-out mirror ${ep} should record failure`);
  }
});

test('Server /api/catalog/*: client disconnect aborts unshared upstream mirror fetch within 50ms', async () => {
  const prevEnv = process.env.JIOSAAVN_API_ENDPOINTS;
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let upstreamRequestStartedResolve;
  const upstreamRequestStarted = new Promise((r) => { upstreamRequestStartedResolve = r; });
  let upstreamClosedAt = null;
  let upstreamClosedResolve;
  const upstreamClosed = new Promise((r) => { upstreamClosedResolve = r; });

  const hungUpstream = await startMockUpstream((req, res) => {
    upstreamRequestStartedResolve();
    req.on('close', () => {
      if (!res.writableEnded && upstreamClosedAt === null) {
        upstreamClosedAt = Date.now();
        upstreamClosedResolve();
      }
    });
    // Intentionally never respond
  });

  const appServer = http.createServer(serverHandler);
  await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));
  const { port } = appServer.address();

  try {
    process.env.JIOSAAVN_API_ENDPOINTS = hungUpstream.baseUrl;

    const clientReq = http.get(`http://127.0.0.1:${port}/api/catalog/songs/disconnect-test`);
    clientReq.on('error', () => {});

    await upstreamRequestStarted;
    const disconnectAt = Date.now();
    clientReq.destroy();

    await Promise.race([
      upstreamClosed,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Upstream was not aborted after client disconnect')), 500)),
    ]);

    const abortDelayMs = upstreamClosedAt - disconnectAt;
    assert.ok(abortDelayMs <= 50, `Expected upstream abort within 50ms of disconnect, got ${abortDelayMs}ms`);

    const cb = saavnClient.getCircuitBreakerState();
    assert.equal(
      cb[hungUpstream.baseUrl] ? cb[hungUpstream.baseUrl].consecutiveFailures : 0,
      0,
      'Client-initiated disconnect must not increment circuit-breaker failures'
    );
  } finally {
    await new Promise((r) => appServer.close(r));
    await hungUpstream.close();
    if (prevEnv === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEnv;
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
  }
});

test('saavnClient: reference-counted coalescing preserves shared in-flight fetch on single disconnect and aborts when all callers disconnect', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  // Case 1: 2 callers share fetch; caller 1 disconnects, caller 2 succeeds
  let fetchCount1 = 0;
  let upstreamAborted1 = false;
  let resolveUpstream1;
  const mockFetch1 = (url, { signal }) => {
    fetchCount1++;
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        upstreamAborted1 = true;
        reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
      resolveUpstream1 = () => resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [{ id: 'shared-1' }] }),
      });
    });
  };

  const c1 = new AbortController();
  const c2 = new AbortController();
  const opts1 = {
    cacheKey: 'raw:song:shared-1',
    endpoints: ['https://shared.test/api'],
    fetchImpl: mockFetch1,
  };
  const p1 = saavnClient.fetchRawCatalog('/songs/shared-1', { ...opts1, signal: c1.signal });
  const p2 = saavnClient.fetchRawCatalog('/songs/shared-1', { ...opts1, signal: c2.signal });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fetchCount1, 1, 'Concurrent callers must coalesce into one upstream fetch');

  c1.abort();
  await assert.rejects(() => p1, (err) => err && err.name === 'AbortError');
  assert.equal(upstreamAborted1, false, 'Upstream fetch must stay alive while caller 2 is still connected');

  resolveUpstream1();
  const res2 = await p2;
  assert.equal(res2.data[0].id, 'shared-1');

  // Case 2: 2 callers share fetch; BOTH disconnect -> upstream aborts immediately
  let upstreamAborted2 = false;
  const mockFetch2 = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      upstreamAborted2 = true;
      reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }, { once: true });
  });

  const c3 = new AbortController();
  const c4 = new AbortController();
  const opts2 = {
    cacheKey: 'raw:song:shared-2',
    endpoints: ['https://shared.test/api'],
    fetchImpl: mockFetch2,
  };
  const p3 = saavnClient.fetchRawCatalog('/songs/shared-2', { ...opts2, signal: c3.signal });
  const p4 = saavnClient.fetchRawCatalog('/songs/shared-2', { ...opts2, signal: c4.signal });

  await new Promise((r) => setTimeout(r, 15));
  c3.abort();
  await assert.rejects(() => p3, (err) => err && err.name === 'AbortError');
  assert.equal(upstreamAborted2, false, 'Upstream must stay alive until last caller disconnects');

  c4.abort();
  await assert.rejects(() => p4, (err) => err && err.name === 'AbortError');
  assert.equal(upstreamAborted2, true, 'Upstream must abort once all shared callers disconnect');
});

test('Concurrent ?refresh=1 requests bypass cache while coalescing into one upstream failover operation (server + browser)', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  // --- Server-side refresh coalescing + alternate mirror preference ---
  const endpoints = ['https://m1.refresh.test/api', 'https://m2.refresh.test/api'];
  let m1Hits = 0;
  let m2Hits = 0;

  const mockServerFetch = async (url) => {
    if (url.startsWith(endpoints[0])) {
      m1Hits++;
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [{ id: 'song-r1', url: 'https://aac.saavncdn.com/m1.mp4', downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/m1.mp4' }] }] }),
      };
    }
    m2Hits++;
    await new Promise((r) => setTimeout(r, 30));
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [{ id: 'song-r1', url: 'https://aac.saavncdn.com/m2-fresh.mp4', downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/m2-fresh.mp4' }] }] }),
    };
  };

  // Seed cache from mirror 1
  const initial = await saavnClient.proxySongDetails('song-r1', { endpoints, fetchImpl: mockServerFetch });
  assert.equal(initial.data[0].url, 'https://aac.saavncdn.com/m1.mp4');
  assert.equal(m1Hits, 1);
  assert.equal(m2Hits, 0);

  // Fire 2 concurrent refresh requests -> must bypass cache, prefer mirror 2, and coalesce into 1 upstream call
  const [r1, r2] = await Promise.all([
    saavnClient.proxySongDetails('song-r1', { refresh: true, endpoints, fetchImpl: mockServerFetch }),
    saavnClient.proxySongDetails('song-r1', { refresh: true, endpoints, fetchImpl: mockServerFetch }),
  ]);
  assert.equal(r1.data[0].url, 'https://aac.saavncdn.com/m2-fresh.mp4');
  assert.equal(r2.data[0].url, 'https://aac.saavncdn.com/m2-fresh.mp4');
  assert.equal(m2Hits, 1, 'Concurrent ?refresh=1 calls must coalesce into one upstream request');

  // --- Browser-side (src/js/api.js) refresh coalescing + 8,000ms timeout / 2-attempt budget ---
  const apiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'api.js'), 'utf8');
  let browserFetchCalls = 0;
  let refreshFetchCalls = 0;
  const recordedTimeouts = [];

  const sandbox = {
    window: {},
    navigator: { onLine: true },
    state: { quality: 'high' },
    FALLBACK_ART: '/assets/favicon.png',
    sanitizeImageUrl: (u) => u,
    utils: {
      decodeHtml: (s) => s,
      deduplicateSongs: (arr) => arr,
      areDuplicateTracks: () => false,
    },
    AbortController: global.AbortController,
    setTimeout: (fn, ms, ...args) => {
      recordedTimeouts.push(ms);
      return setTimeout(fn, ms, ...args);
    },
    clearTimeout,
    console,
    fetch: async (url) => {
      browserFetchCalls++;
      if (url === '/api/catalog/songs/s-coalesce') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: [{ id: 's-coalesce', name: 'Track', downloadUrl: [{ url: 'https://aac.saavncdn.com/v1.mp4' }] }],
          }),
        };
      }
      if (url === '/api/catalog/songs/s-coalesce?refresh=1') {
        refreshFetchCalls++;
        await new Promise((r) => setTimeout(r, 30));
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: [{ id: 's-coalesce', name: 'Track', downloadUrl: [{ url: 'https://aac.saavncdn.com/v2-fresh.mp4' }] }],
          }),
        };
      }
      throw new Error('Simulated upstream failure');
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(apiSource, sandbox, { filename: 'src/js/api.js' });

  const api = sandbox.window.jiosaavnAPI;
  const seeded = await api.getSong('s-coalesce');
  assert.equal(seeded.url, 'https://aac.saavncdn.com/v1.mp4');

  const [br1, br2] = await Promise.all([
    api.getSong('s-coalesce', { refresh: true }),
    api.getSong('s-coalesce', { refresh: true }),
  ]);
  assert.equal(br1.url, 'https://aac.saavncdn.com/v2-fresh.mp4');
  assert.equal(br2.url, 'https://aac.saavncdn.com/v2-fresh.mp4');
  assert.equal(refreshFetchCalls, 1, 'Browser concurrent getSong({ refresh: true }) must coalesce into one network request');

  // Subsequent non-refresh call should hit updated cache
  const afterRefresh = await api.getSong('s-coalesce');
  assert.equal(afterRefresh.url, 'https://aac.saavncdn.com/v2-fresh.mp4');
  assert.equal(browserFetchCalls, 2);

  // Verify default fetchWithRetry uses 8,000ms per-attempt timeout and 2 attempts
  recordedTimeouts.length = 0;
  const beforeFailCalls = browserFetchCalls;
  await assert.rejects(() => api.fetchWithRetry('/api/catalog/songs/will-fail'));
  assert.equal(browserFetchCalls - beforeFailCalls, 2, 'fetchWithRetry must default to 2 attempts');
  assert.ok(recordedTimeouts.includes(8000), 'fetchWithRetry must use 8,000ms per-attempt timeout');
});

test('saavnClient: default mirror registry contains zero dead mirrors and parses typed v1:/v2: JIOSAAVN_API_ENDPOINTS', () => {
  const prevEnv = process.env.JIOSAAVN_API_ENDPOINTS;
  try {
    delete process.env.JIOSAAVN_API_ENDPOINTS;
    const mirrors = saavnClient.getConfiguredMirrors();
    assert.ok(mirrors.length >= 2, 'Default mirror registry must have at least 2 mirrors');
    assert.equal(mirrors.some((m) => m.url.includes('saavn.dev')), false, 'Dead saavn.dev mirror must be removed');
    assert.deepEqual(mirrors[0], {
      url: 'https://jiosaavn-api-taupe-phi.vercel.app/api',
      adapter: 'v2',
    });
    assert.deepEqual(mirrors[1], {
      url: 'https://jiosaavn-api-privatecvc2.vercel.app',
      adapter: 'v1',
    });

    process.env.JIOSAAVN_API_ENDPOINTS = 'v2:https://primary.example/api/, v1:https://backup.example/, https://plain.example/api';
    const parsed = saavnClient.getConfiguredMirrors();
    assert.deepEqual(parsed, [
      { url: 'https://primary.example/api', adapter: 'v2' },
      { url: 'https://backup.example', adapter: 'v1' },
      { url: 'https://plain.example/api', adapter: 'v2' },
    ]);
    assert.deepEqual(saavnClient.getConfiguredEndpoints(), [
      'https://primary.example/api',
      'https://backup.example',
      'https://plain.example/api',
    ]);
  } finally {
    if (prevEnv === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEnv;
  }
});

test('saavnClient: fails over from v2 outage to v1 backup mirror and translates v1 schema into canonical v2 JSON', async () => {
  const prevEnv = process.env.JIOSAAVN_API_ENDPOINTS;
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const v1RequestedUrls = [];

  const v2Primary = await startMockUpstream((req, res) => {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: false, message: 'Primary outage' }));
  });

  const v1Server = await new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      v1RequestedUrls.push(req.url);
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url.startsWith('/search/songs')) {
        res.end(JSON.stringify({
          status: 'SUCCESS',
          message: null,
          data: {
            total: 1,
            start: 1,
            results: [{
              id: 'v1-song-1',
              name: 'Kesariya',
              duration: '268',
              primaryArtists: 'Pritam, Arijit Singh',
              primaryArtistsId: '456323, 459320',
              url: 'https://www.jiosaavn.com/song/kesariya/AgIAQyBeWlI',
              image: [{ quality: '500x500', link: 'https://c.saavncdn.com/kesariya-500x500.jpg' }],
              downloadUrl: [{ quality: '320kbps', link: 'https://aac.saavncdn.com/kesariya_320.mp4' }],
            }],
          },
        }));
        return;
      }
      if (req.url.startsWith('/songs?id=')) {
        res.end(JSON.stringify({
          status: 'SUCCESS',
          message: null,
          data: [{
            id: 'v1-song-1',
            name: 'Kesariya',
            duration: '268',
            primaryArtists: 'Pritam, Arijit Singh',
            url: 'https://www.jiosaavn.com/song/kesariya/AgIAQyBeWlI',
            image: [{ quality: '500x500', link: 'https://c.saavncdn.com/kesariya-500x500.jpg' }],
            downloadUrl: [{ quality: '320kbps', link: 'https://aac.saavncdn.com/kesariya_320.mp4' }],
          }],
        }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'FAILED', message: 'route not found', data: null }));
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });

  try {
    process.env.JIOSAAVN_API_ENDPOINTS = `v2:${v2Primary.baseUrl},v1:${v1Server.baseUrl}`;

    const searchRes = createMockRes();
    await serverHandler({ method: 'GET', url: '/api/catalog/search/songs?query=kesariya&limit=5', headers: { host: 'localhost:3000' } }, searchRes);
    assert.equal(searchRes.status, 200);
    const searchJson = searchRes.json();
    assert.equal(searchJson.success, true);
    assert.equal(searchJson.data.results[0].id, 'v1-song-1');
    assert.equal(searchJson.data.results[0].duration, 268);
    assert.equal(searchJson.data.results[0].downloadUrl[0].url, 'https://aac.saavncdn.com/kesariya_320.mp4');
    assert.equal(searchJson.data.results[0].image[0].url, 'https://c.saavncdn.com/kesariya-500x500.jpg');
    assert.equal(searchJson.data.results[0].artists.primary[0].name, 'Pritam');

    const songRes = createMockRes();
    await serverHandler({ method: 'GET', url: '/api/catalog/songs/v1-song-1', headers: { host: 'localhost:3000' } }, songRes);
    assert.equal(songRes.status, 200);
    const songJson = songRes.json();
    assert.equal(songJson.success, true);
    assert.equal(songJson.data[0].id, 'v1-song-1');
    assert.equal(songJson.data[0].downloadUrl[0].url, 'https://aac.saavncdn.com/kesariya_320.mp4');
    assert.ok(v1RequestedUrls.includes('/songs?id=v1-song-1'), 'v1 adapter must map song details to /songs?id=');
  } finally {
    await v2Primary.close();
    await v1Server.close();
    if (prevEnv === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEnv;
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
  }
});

test('saavnClient & src/js/api.js: normalizeSong reads .url || .link and never falls back to HTML webpage URLs', () => {
  const v1Payload = {
    id: 'song-v1',
    name: 'Legacy Track',
    primaryArtists: 'Legacy Artist',
    url: 'https://www.jiosaavn.com/song/legacy-track/abc123',
    image: [{ quality: '500x500', link: 'https://c.saavncdn.com/legacy.jpg' }],
    downloadUrl: [{ quality: '320kbps', link: 'https://aac.saavncdn.com/legacy_320.mp4' }],
  };
  const noDownloadPayload = {
    id: 'song-webpage-only',
    name: 'Broken Track',
    primaryArtists: 'Artist',
    url: 'https://www.jiosaavn.com/song/broken-track/xyz789',
  };

  // Server normalizeSong
  const serverV1 = saavnClient.normalizeSong(v1Payload);
  assert.equal(serverV1.play_url, 'https://aac.saavncdn.com/legacy_320.mp4');
  assert.equal(serverV1.url, 'https://aac.saavncdn.com/legacy_320.mp4');
  assert.equal(serverV1.image_url, 'https://c.saavncdn.com/legacy.jpg');

  const serverNoDl = saavnClient.normalizeSong(noDownloadPayload);
  assert.equal(serverNoDl.play_url, '');
  assert.equal(serverNoDl.url, '');

  // Client normalizeSong (src/js/api.js)
  const apiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'api.js'), 'utf8');
  const sandbox = {
    window: {},
    navigator: { onLine: true },
    state: { quality: 'high' },
    FALLBACK_ART: '/assets/favicon.png',
    sanitizeImageUrl: (u) => u,
    utils: { decodeHtml: (s) => s, deduplicateSongs: (a) => a, areDuplicateTracks: () => false },
    URL,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(apiSource, sandbox, { filename: 'src/js/api.js' });
  const api = sandbox.window.jiosaavnAPI;

  const clientV1 = api.normalizeSong(v1Payload);
  assert.equal(clientV1.url, 'https://aac.saavncdn.com/legacy_320.mp4');
  assert.equal(clientV1.img, 'https://c.saavncdn.com/legacy.jpg');

  const clientNoDl = api.normalizeSong(noDownloadPayload);
  assert.equal(clientNoDl.url, null);
  assert.equal(api.isStreamingUrl('https://www.jiosaavn.com/song/broken-track/xyz789'), false);
});

test('saavnClient: validates song payloads and fails over without opening circuit when mirror returns webpage-only downloadUrl', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const calls = { unplayable: 0, healthy: 0 };
  const mockFetch = async (url) => {
    if (url.startsWith('https://unplayable-song.test/api')) {
      calls.unplayable++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [{
            id: 'song-1',
            name: 'Webpage Only',
            url: 'https://www.jiosaavn.com/song/webpage-only/123',
            downloadUrl: [{ quality: '320kbps', url: 'https://www.jiosaavn.com/song/webpage-only/123' }],
          }],
        }),
      };
    }
    calls.healthy++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [{
          id: 'song-1',
          name: 'Valid Stream',
          downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/valid_320.mp4' }],
        }],
      }),
    };
  };

  const result = await saavnClient.proxySongDetails('song-1', {
    endpoints: ['https://unplayable-song.test/api', 'https://healthy.test/api'],
    fetchImpl: mockFetch,
  });
  assert.equal(result.data[0].downloadUrl[0].url, 'https://aac.saavncdn.com/valid_320.mp4');
  assert.equal(calls.unplayable, 1);
  assert.equal(calls.healthy, 1);
  const cb = saavnClient.getCircuitBreakerState();
  assert.equal(cb['https://unplayable-song.test/api'], undefined, 'Single unplayable songDetails must not open circuit or record mirror failure');
});

test('saavnClient: permanent errors (ENOTFOUND, structural INVALID_SCHEMA) open circuit immediately with extended cooldown while HTTP 404 on songDetails does not', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const calls = { dnsDead: 0, badSchema: 0, http404: 0, healthy: 0 };

  const mockFetch = async (url) => {
    if (url.startsWith('https://dns-dead.test/api')) {
      calls.dnsDead++;
      const err = new Error('fetch failed');
      err.cause = { code: 'ENOTFOUND' };
      throw err;
    }
    if (url.startsWith('https://bad-schema.test/api')) {
      calls.badSchema++;
      return { ok: true, status: 200, json: async () => ({ unexpected: true }) };
    }
    if (url.startsWith('https://not-found.test/api')) {
      calls.http404++;
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    }
    calls.healthy++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [{ id: 's1', name: 'Healthy', downloadUrl: [{ url: 'https://aac.saavncdn.com/s1.mp4' }] }],
      }),
    };
  };

  const opts = {
    endpoints: [
      'https://dns-dead.test/api',
      'https://bad-schema.test/api',
      'https://not-found.test/api',
      'https://healthy.test/api',
    ],
    failureThreshold: 3,
    cooldownMs: 10_000,
    enableHedge: false,
    now,
    fetchImpl: mockFetch,
  };

  await saavnClient.proxySongDetails('s1', opts);
  assert.equal(calls.dnsDead, 1);
  assert.equal(calls.badSchema, 1);
  assert.equal(calls.http404, 1);
  assert.equal(calls.healthy, 1);

  const cb = saavnClient.getCircuitBreakerState(now);
  assert.equal(cb['https://dns-dead.test/api'].isOpen, true, 'ENOTFOUND must open circuit after 1 failure');
  assert.equal(cb['https://dns-dead.test/api'].lastErrorType, 'permanent');
  assert.equal(cb['https://dns-dead.test/api'].cooldownUntil, nowMs + 50_000, 'Permanent errors must use extended cooldown');
  assert.equal(cb['https://bad-schema.test/api'].isOpen, true, 'Structural INVALID_SCHEMA must open circuit after 1 failure');
  assert.equal(cb['https://bad-schema.test/api'].lastErrorType, 'permanent');
  assert.equal(cb['https://bad-schema.test/api'].cooldownUntil, nowMs + 50_000);
  assert.equal(cb['https://not-found.test/api'], undefined, 'HTTP 404 on songDetails must be isolated as a resource error');

  // After standard cooldown (15s), permanent mirrors MUST STILL be skipped, while the 404 mirror remains healthy and eligible
  nowMs += 15_000;
  saavnClient.clearCache();
  await saavnClient.proxySongDetails('s1', opts);
  assert.equal(calls.dnsDead, 1, 'ENOTFOUND mirror must stay skipped during extended cooldown');
  assert.equal(calls.badSchema, 1, 'Structural INVALID_SCHEMA mirror must stay skipped during extended cooldown');
  assert.equal(calls.http404, 2, 'Mirror that returned 404 for one song must remain healthy and eligible');
  assert.equal(calls.healthy, 2);
});

test('saavnClient: ?refresh=1 rotates to live alternate mirror without probing cooled-down dead mirrors, and keeps sole healthy mirror first', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const calls = { m1: 0, dead: 0, m2: 0 };

  const mockFetch = async (url) => {
    if (url.startsWith('https://dead.test/api')) {
      calls.dead++;
      const err = new Error('getaddrinfo ENOTFOUND dead.test');
      err.cause = { code: 'ENOTFOUND' };
      throw err;
    }
    if (url.startsWith('https://m1.test/api')) {
      calls.m1++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [{ id: 'track-r', name: 'T', downloadUrl: [{ url: 'https://aac.saavncdn.com/m1.mp4' }] }],
        }),
      };
    }
    calls.m2++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [{ id: 'track-r', name: 'T', downloadUrl: [{ url: 'https://aac.saavncdn.com/m2.mp4' }] }],
      }),
    };
  };

  // Put dead.test into cooldown first
  await saavnClient.proxySongDetails('seed', {
    endpoints: ['https://dead.test/api', 'https://m1.test/api'],
    now,
    fetchImpl: mockFetch,
  });
  assert.equal(calls.dead, 1);

  // Normal fetch hits m1, then ?refresh=1 rotates to m2 without probing dead.test
  const optsThree = {
    endpoints: ['https://m1.test/api', 'https://dead.test/api', 'https://m2.test/api'],
    now,
    fetchImpl: mockFetch,
  };
  const first = await saavnClient.proxySongDetails('track-r', optsThree);
  assert.equal(first.data[0].downloadUrl[0].url, 'https://aac.saavncdn.com/m1.mp4');

  const refreshed = await saavnClient.proxySongDetails('track-r', { ...optsThree, refresh: true });
  assert.equal(refreshed.data[0].downloadUrl[0].url, 'https://aac.saavncdn.com/m2.mp4');
  assert.equal(calls.dead, 1, 'Dead mirror in cooldown must not be probed during ?refresh=1');

  // When only 1 non-cooled-down mirror exists, buildAttemptOrder keeps it first without deprioritizing behind dead mirrors
  const orderSingleHealthy = saavnClient.buildAttemptOrder(
    [{ url: 'https://m1.test/api', adapter: 'v2' }, { url: 'https://dead.test/api', adapter: 'v2' }],
    nowMs,
    ['https://m1.test/api']
  );
  assert.deepEqual(orderSingleHealthy.map((m) => m.url), ['https://m1.test/api']);
});

test('saavnClient: classifyUpstreamError separates resource, permanent, and transient errors', () => {
  assert.equal(saavnClient.classifyUpstreamError({ status: 404, message: 'JioSaavn HTTP 404' }), 'resource');
  assert.equal(saavnClient.classifyUpstreamError({ status: 410, message: 'JioSaavn HTTP 410' }), 'resource');
  assert.equal(saavnClient.classifyUpstreamError(new Error('JioSaavn HTTP 404')), 'resource');
  assert.equal(saavnClient.classifyUpstreamError(new Error('JioSaavn HTTP 410')), 'resource');
  assert.equal(saavnClient.classifyUpstreamError({ code: 'RESOURCE_UNPLAYABLE', message: 'unplayable' }), 'resource');
  assert.equal(saavnClient.classifyUpstreamError({ failureType: 'resource', message: 'missing track' }), 'resource');

  assert.equal(saavnClient.classifyUpstreamError({ code: 'ENOTFOUND', message: 'dns' }), 'permanent');
  assert.equal(saavnClient.classifyUpstreamError({ code: 'EAI_NONAME', message: 'dns' }), 'permanent');
  assert.equal(saavnClient.classifyUpstreamError(new Error('getaddrinfo ENOTFOUND example.com')), 'permanent');
  assert.equal(saavnClient.classifyUpstreamError({ code: 'INVALID_SCHEMA', message: 'bad envelope' }), 'permanent');

  assert.equal(saavnClient.classifyUpstreamError({ status: 500, message: 'JioSaavn HTTP 500' }), 'transient');
  assert.equal(saavnClient.classifyUpstreamError({ status: 429, message: 'JioSaavn HTTP 429' }), 'transient');
  assert.equal(saavnClient.classifyUpstreamError({ failureType: 'transient', status: 404 }), 'transient');
});

test('saavnClient: single 404, 410, missing id, and empty downloadUrl fail over cleanly and keep getCatalogHealth() healthy', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const prevEnv = process.env.JIOSAAVN_API_ENDPOINTS;
  const v2Url = 'https://v2-healthy.test/api';
  const v1Url = 'https://v1-healthy.test';
  process.env.JIOSAAVN_API_ENDPOINTS = `v2:${v2Url},v1:${v1Url}`;

  try {
    let mode = '404';
    const mockFetch = async (url) => {
      if (url.startsWith(v2Url)) {
        if (mode === '404') {
          return { ok: false, status: 404, json: async () => ({ success: false }) };
        }
        if (mode === '410') {
          return { ok: false, status: 410, json: async () => ({ success: false }) };
        }
        if (mode === 'empty-dl') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: [{ id: 'song-empty', name: 'Empty DL', downloadUrl: [] }],
            }),
          };
        }
        if (mode === 'missing-id') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: [{ name: 'No ID', downloadUrl: [{ url: 'https://aac.saavncdn.com/x.mp4' }] }],
            }),
          };
        }
      }
      if (url.startsWith(v1Url)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'SUCCESS',
            data: [{
              id: 'fallback-ok',
              name: 'Fallback Song',
              downloadUrl: [{ quality: '320kbps', link: 'https://aac.saavncdn.com/fallback_320.mp4' }],
            }],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    for (const nextMode of ['404', '410', 'empty-dl', 'missing-id']) {
      mode = nextMode;
      const result = await saavnClient.proxySongDetails(`song-${nextMode}`, {
        enableHedge: false,
        fetchImpl: mockFetch,
      });
      assert.equal(result.data[0].downloadUrl[0].url, 'https://aac.saavncdn.com/fallback_320.mp4');
    }

    // Even when BOTH mirrors return 404 for a nonexistent song, neither mirror should open circuit
    const both404Fetch = async () => ({ ok: false, status: 404, json: async () => ({ success: false }) });
    await assert.rejects(
      () => saavnClient.proxySongDetails('does-not-exist', { enableHedge: false, fetchImpl: both404Fetch }),
      /HTTP 404/
    );

    const health = saavnClient.getCatalogHealth();
    assert.equal(health.status, 'ok', 'getCatalogHealth() must stay ok after resource-level 404/410/unplayable errors');
    assert.equal(health.healthyCount, 2);
    for (const mirror of health.mirrors) {
      assert.equal(mirror.isOpen, false);
      assert.equal(mirror.consecutiveFailures, 0);
    }
  } finally {
    if (prevEnv === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEnv;
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
  }
});

test('saavnClient: albumDetails and playlistDetails with unplayable tracks fail over without opening circuit', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const primary = 'https://primary-res.test/api';
  const backup = 'https://backup-res.test/api';
  const mockFetch = async (url) => {
    if (url.startsWith(primary)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            id: 'col-1',
            name: 'Unplayable Collection',
            songs: [{ id: 's1', name: 'T1', downloadUrl: [] }],
          },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          id: 'col-1',
          name: 'Playable Collection',
          songs: [{ id: 's1', name: 'T1', downloadUrl: [{ url: 'https://aac.saavncdn.com/s1.mp4' }] }],
        },
      }),
    };
  };

  const opts = { endpoints: [primary, backup], enableHedge: false, fetchImpl: mockFetch };
  const album = await saavnClient.proxyAlbumDetails('col-1', opts);
  assert.equal(album.data.name, 'Playable Collection');
  const playlist = await saavnClient.proxyPlaylistDetails('col-1', opts);
  assert.equal(playlist.data.name, 'Playable Collection');

  const cb = saavnClient.getCircuitBreakerState();
  assert.equal(cb[primary], undefined, 'Unplayable album/playlist tracks must not penalize primary mirror');
});

test('saavnClient: HTTP 404/410 on search routes are treated as transient and trip after failureThreshold', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const brokenSearch = 'https://broken-search.test/api';
  const healthy = 'https://healthy-search.test/api';
  let statusToReturn = 404;

  const mockFetch = async (url) => {
    if (url.startsWith(brokenSearch)) {
      return { ok: false, status: statusToReturn, json: async () => ({ success: false }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          results: [{ id: 's1', name: 'Found', downloadUrl: [{ url: 'https://aac.saavncdn.com/s1.mp4' }] }],
        },
      }),
    };
  };

  const opts = {
    endpoints: [brokenSearch, healthy],
    failureThreshold: 2,
    cooldownMs: 30_000,
    enableHedge: false,
    now,
    fetchImpl: mockFetch,
  };

  // 1st search 404 -> transient failure #1 (not yet open)
  await saavnClient.proxySearchSongs('query-1', 5, opts);
  let cb = saavnClient.getCircuitBreakerState(now);
  assert.equal(cb[brokenSearch].consecutiveFailures, 1);
  assert.equal(cb[brokenSearch].lastErrorType, 'transient');
  assert.equal(cb[brokenSearch].isOpen, false);

  // 2nd search 410 -> transient failure #2 (opens standard cooldown, not 5x permanent)
  statusToReturn = 410;
  await saavnClient.proxySearchAlbums('query-2', 5, opts);
  cb = saavnClient.getCircuitBreakerState(now);
  assert.equal(cb[brokenSearch].consecutiveFailures, 2);
  assert.equal(cb[brokenSearch].lastErrorType, 'transient');
  assert.equal(cb[brokenSearch].isOpen, true);
  assert.equal(cb[brokenSearch].cooldownUntil, nowMs + 30_000);
});

test('saavnClient: songSuggestions probes cooled-down v2 mirror when v1 does not support songSuggestions', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const v2Url = 'https://v2-primary.test/api';
  const v1Url = 'https://v1-backup.test';
  const calls = { v2Suggestions: 0, v2Details: 0, v1Details: 0 };

  // Trip v2 into cooldown with 2 real HTTP 500 failures on songDetails
  const failV2Fetch = async (url) => {
    if (url.startsWith(v2Url)) {
      calls.v2Details++;
      return { ok: false, status: 500, json: async () => ({ success: false }) };
    }
    calls.v1Details++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: 'SUCCESS',
        data: [{ id: 'track-1', name: 'T', downloadUrl: [{ link: 'https://aac.saavncdn.com/t.mp4' }] }],
      }),
    };
  };

  const endpoints = [`v2:${v2Url}`, `v1:${v1Url}`];
  await saavnClient.proxySongDetails('track-1', {
    endpoints,
    failureThreshold: 2,
    cooldownMs: 60_000,
    enableHedge: false,
    now,
    fetchImpl: failV2Fetch,
  });
  await saavnClient.proxySongDetails('track-2', {
    endpoints,
    failureThreshold: 2,
    cooldownMs: 60_000,
    enableHedge: false,
    now,
    fetchImpl: failV2Fetch,
  });
  assert.equal(saavnClient.getCircuitBreakerState(now)[v2Url].isOpen, true, 'v2 must be in cooldown after 2x 500s');

  // Now call songSuggestions while v2 is in cooldown and v1 is healthy:
  // v1 cannot serve songSuggestions, so v2 MUST still be probed instead of throwing unsupported-operation.
  const suggestionsFetch = async (url) => {
    assert.ok(url.startsWith(v2Url), `Expected v2 probe for songSuggestions, got ${url}`);
    calls.v2Suggestions++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [{ id: 'sug-1', name: 'Suggested', downloadUrl: [{ url: 'https://aac.saavncdn.com/sug1.mp4' }] }],
      }),
    };
  };

  const suggestions = await saavnClient.proxySongSuggestions('track-1', 10, {
    endpoints,
    enableHedge: false,
    now,
    fetchImpl: suggestionsFetch,
  });
  assert.equal(calls.v2Suggestions, 1);
  assert.equal(suggestions.data[0].id, 'sug-1');
  assert.equal(saavnClient.getCircuitBreakerState(now)[v2Url].isOpen, false, 'Successful probe should recover v2 mirror');

  // If zero configured mirrors support songSuggestions (v1-only), it must still throw unsupported-operation
  saavnClient.clearCache();
  await assert.rejects(
    () => saavnClient.proxySongSuggestions('track-1', 10, {
      endpoints: [`v1:${v1Url}`],
      enableHedge: false,
      now,
      fetchImpl: suggestionsFetch,
    }),
    /No configured JioSaavn mirror supports operation songSuggestions/
  );
});

test('saavnClient: songSuggestions probes soonest-expiring cooled-down v2 mirror when multiple v2 mirrors are in cooldown', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const v2Later = 'https://v2-later.test/api';
  const v2Sooner = 'https://v2-sooner.test/api';
  const v1Url = 'https://v1-only.test';

  // Put v2Sooner into cooldown at T=0 (expires at T+60s)
  const failOnce = async () => ({ ok: false, status: 500, json: async () => ({ success: false }) });
  await assert.rejects(() => saavnClient.proxySongDetails('seed-a', {
    endpoints: [`v2:${v2Sooner}`],
    failureThreshold: 1,
    cooldownMs: 60_000,
    enableHedge: false,
    now,
    fetchImpl: failOnce,
  }));

  // Put v2Later into cooldown at T+10s (expires at T+70s)
  nowMs += 10_000;
  await assert.rejects(() => saavnClient.proxySongDetails('seed-b', {
    endpoints: [`v2:${v2Later}`],
    failureThreshold: 1,
    cooldownMs: 60_000,
    enableHedge: false,
    now,
    fetchImpl: failOnce,
  }));

  const probed = [];
  const res = await saavnClient.proxySongSuggestions('track-x', 5, {
    endpoints: [`v2:${v2Later}`, `v2:${v2Sooner}`, `v1:${v1Url}`],
    enableHedge: false,
    now,
    fetchImpl: async (url) => {
      probed.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [{ id: 'sug-sooner', name: 'Sooner', downloadUrl: [{ url: 'https://aac.saavncdn.com/s.mp4' }] }],
        }),
      };
    },
  });

  assert.equal(res.data[0].id, 'sug-sooner');
  assert.equal(probed.length, 1);
  assert.ok(probed[0].startsWith(v2Sooner), `Expected soonest-expiring v2 mirror to be probed first, got ${probed[0]}`);
});

test('Server /api/catalog/health: reports mirror registry and circuit breaker status with no-store cache headers', async () => {
  saavnClient.resetCircuitBreaker();
  const res = createMockRes();
  await serverHandler({ method: 'GET', url: '/api/catalog/health', headers: { host: 'localhost:3000' } }, res);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store, private');
  const body = res.json();
  assert.equal(body.success, true);
  assert.equal(body.status, 'ok');
  assert.ok(Array.isArray(body.mirrors) && body.mirrors.length >= 2);
  assert.equal(body.mirrors[0].adapter, 'v2');
  assert.equal(body.mirrors[1].adapter, 'v1');
  assert.equal(body.mirrors[0].url, undefined, 'unauthenticated health response must omit internal mirror URLs');
  assert.equal(body.mirrors[0].lastError, undefined, 'unauthenticated health response must omit raw lastError');
});

test('saavnClient.probeMirrors: coalesces concurrent probes, caches within TTL, respects bypassCache, and recovers after abort', async () => {
  saavnClient.clearCache();
  let nowMs = 1_000_000;
  const now = () => nowMs;
  let fetchCount = 0;

  const mockFetch = async (url, { signal } = {}) => {
    fetchCount += 1;
    await new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        return reject(err);
      }
      const timer = setTimeout(resolve, 25);
      if (signal) {
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      }
    });

    if (String(url).includes('/search/songs')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            success: true,
            data: {
              results: [{
                id: 'song-probe-1',
                name: 'Kesariya',
                downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/probe-1.mp4' }],
              }],
            },
          };
        },
      };
    }

    if (String(url).includes('mirror-bad.test')) {
      return {
        ok: false,
        status: 500,
        async json() { return { success: false }; },
      };
    }

    return {
      ok: true,
      status: 200,
      async json() {
        return {
          success: true,
          data: [{
            id: 'song-probe-1',
            name: 'Kesariya',
            downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/probe-1.mp4' }],
          }],
        };
      },
    };
  };

  const endpoints = ['v2:https://mirror-good.test/api', 'v2:https://mirror-bad.test/api'];

  // 1. 5 concurrent calls coalesce into 1 probe cycle (2 mirrors * 2 fetches = 4)
  const concurrentReports = await Promise.all(
    Array.from({ length: 5 }, () => saavnClient.probeMirrors({ endpoints, fetchImpl: mockFetch, now, ttlMs: 30_000 }))
  );
  assert.equal(fetchCount, 4, '5 concurrent probeMirrors calls must coalesce into 4 upstream fetches');
  for (const report of concurrentReports) {
    assert.equal(report.status, 'degraded');
    assert.equal(report.healthyCount, 1);
    assert.equal(report.totalMirrors, 2);
    assert.equal(report.mirrors[0].url, 'https://mirror-good.test/api');
    assert.equal(report.mirrors[0].streamUrl, 'https://aac.saavncdn.com/probe-1.mp4');
    assert.equal(report.mirrors[1].error, 'Song HTTP 500');
  }

  // 2. Subsequent call within TTL returns cached report without new fetches
  nowMs += 10_000;
  const cachedReport = await saavnClient.probeMirrors({ endpoints, fetchImpl: mockFetch, now, ttlMs: 30_000 });
  assert.equal(fetchCount, 4, 'probeMirrors within TTL must serve cached report');
  assert.equal(cachedReport.checkedAt, concurrentReports[0].checkedAt);

  // 3. bypassCache: true forces a fresh probe immediately even within TTL
  const freshReport = await saavnClient.probeMirrors({
    endpoints,
    fetchImpl: mockFetch,
    now,
    ttlMs: 30_000,
    bypassCache: true,
  });
  assert.equal(fetchCount, 8, 'bypassCache: true must force a fresh probe cycle');
  assert.equal(freshReport.healthyCount, 1);

  // 4. Advancing past TTL triggers a fresh probe
  nowMs += 31_000;
  await saavnClient.probeMirrors({ endpoints, fetchImpl: mockFetch, now, ttlMs: 30_000 });
  assert.equal(fetchCount, 12, 'expired TTL must trigger a new probe cycle');

  // 5. Aborting the sole caller does not cache aborted results and does not poison future probes
  saavnClient.clearCache();
  fetchCount = 0;
  const abortController = new AbortController();
  const abortedPromise = saavnClient.probeMirrors({
    endpoints: ['v2:https://mirror-good.test/api'],
    fetchImpl: mockFetch,
    now,
    ttlMs: 30_000,
    signal: abortController.signal,
  });
  setTimeout(() => abortController.abort(), 5);
  await assert.rejects(abortedPromise, (err) => err && (err.code === 'CLIENT_ABORTED' || err.name === 'AbortError'));

  const afterAbort = await saavnClient.probeMirrors({
    endpoints: ['v2:https://mirror-good.test/api'],
    fetchImpl: mockFetch,
    now,
    ttlMs: 30_000,
  });
  assert.equal(afterAbort.healthyCount, 1, 'subsequent probe after abort must succeed and not be poisoned');
  assert.equal(afterAbort.mirrors[0].ok, true);
});

test('Server /api/catalog/health?probe=1: gates unauthenticated probes, enforces DTUNES_DIAGNOSTICS_TOKEN, coalesces, and redacts public output', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();
  serverHandler.resetProbeRateLimit();

  let totalUpstreamCalls = 0;
  const createMockMirror = (failSong) => http.createServer((req, res) => {
    totalUpstreamCalls += 1;
    setTimeout(() => {
      if (req.url.includes('/search/songs')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          data: {
            results: [{
              id: 'song-live-1',
              name: 'Kesariya',
              downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/live-probe.mp4' }],
            }],
          },
        }));
        return;
      }
      if (failSong) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'upstream boom' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        data: [{
          id: 'song-live-1',
          name: 'Kesariya',
          downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/live-probe.mp4' }],
        }],
      }));
    }, 20);
  });

  const mirror1 = createMockMirror(false);
  const mirror2 = createMockMirror(true);
  const appServer = serverHandler.createAppServer();

  const listen = (srv) => new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve(srv.address().port));
  });
  const close = (srv) => new Promise((resolve) => srv.close(() => resolve()));

  const prevEndpoints = process.env.JIOSAAVN_API_ENDPOINTS;
  const prevToken = process.env.DTUNES_DIAGNOSTICS_TOKEN;
  const prevPublicProbe = process.env.DTUNES_ALLOW_PUBLIC_HEALTH_PROBE;
  const prevProbeMax = process.env.JIOSAAVN_PROBE_RATE_LIMIT_MAX;

  try {
    const [port1, port2, appPort] = await Promise.all([listen(mirror1), listen(mirror2), listen(appServer)]);
    process.env.JIOSAAVN_API_ENDPOINTS = `v2:http://127.0.0.1:${port1}/api,v2:http://127.0.0.1:${port2}/api`;
    delete process.env.DTUNES_DIAGNOSTICS_TOKEN;
    delete process.env.DTUNES_ALLOW_PUBLIC_HEALTH_PROBE;

    // 1. Default secure behavior: unauthenticated probe=1 rejected with 403 and zero upstream calls
    const blockedResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`http://127.0.0.1:${appPort}/api/catalog/health?probe=1`).then(async (res) => ({
          status: res.status,
          body: await res.json(),
        }))
      )
    );
    assert.equal(totalUpstreamCalls, 0, 'blocked unauthenticated probes must trigger 0 upstream calls');
    for (const r of blockedResponses) {
      assert.equal(r.status, 403);
      assert.equal(r.body.success, false);
      assert.equal(r.body.mirrors, undefined);
    }

    // 2. Configured DTUNES_DIAGNOSTICS_TOKEN: 401 when missing, 403 when invalid, 200 with full diagnostics when valid
    process.env.DTUNES_DIAGNOSTICS_TOKEN = 'super-secret-diagnostics-token-123';

    const missingTokenRes = await fetch(`http://127.0.0.1:${appPort}/api/catalog/health?probe=1`);
    assert.equal(missingTokenRes.status, 401);
    assert.equal(totalUpstreamCalls, 0);

    const wrongTokenRes = await fetch(`http://127.0.0.1:${appPort}/api/catalog/health?probe=1`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(wrongTokenRes.status, 403);
    assert.equal(totalUpstreamCalls, 0);

    // 5 concurrent authenticated probes coalesce to 1 probe cycle (4 upstream calls) and return full diagnostics
    const authResponses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        fetch(`http://127.0.0.1:${appPort}/api/catalog/health?probe=1`, {
          headers: idx % 2 === 0
            ? { Authorization: 'Bearer super-secret-diagnostics-token-123' }
            : { 'x-diagnostics-token': 'super-secret-diagnostics-token-123' },
        }).then(async (res) => ({
          status: res.status,
          body: await res.json(),
        }))
      )
    );
    assert.equal(totalUpstreamCalls, 4, '5 concurrent authenticated probes must coalesce to 4 upstream calls');
    for (const r of authResponses) {
      assert.equal(r.status, 200);
      assert.equal(r.body.status, 'degraded');
      assert.equal(r.body.healthyCount, 1);
      assert.equal(r.body.totalMirrors, 2);
      assert.equal(r.body.mirrors[0].url, `http://127.0.0.1:${port1}/api`);
      assert.equal(r.body.mirrors[0].streamUrl, 'https://aac.saavncdn.com/live-probe.mp4');
      assert.equal(r.body.mirrors[1].error, 'Song HTTP 500');
    }

    // Unprobed health with valid token includes mirror URLs; without token omits them
    const authHealthRes = await fetch(`http://127.0.0.1:${appPort}/api/catalog/health`, {
      headers: { 'x-diagnostics-token': 'super-secret-diagnostics-token-123' },
    });
    const authHealthBody = await authHealthRes.json();
    assert.equal(authHealthRes.status, 200);
    assert.equal(authHealthBody.mirrors[0].url, `http://127.0.0.1:${port1}/api`);

    // 3. Opt-in public probe mode: coalesces, redacts internal fields, and rate-limits bursts with 429
    saavnClient.clearCache();
    serverHandler.resetProbeRateLimit();
    totalUpstreamCalls = 0;
    delete process.env.DTUNES_DIAGNOSTICS_TOKEN;
    process.env.DTUNES_ALLOW_PUBLIC_HEALTH_PROBE = 'true';
    process.env.JIOSAAVN_PROBE_RATE_LIMIT_MAX = '5';

    const publicResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`http://127.0.0.1:${appPort}/api/catalog/health?probe=1`).then(async (res) => ({
          status: res.status,
          body: await res.json(),
        }))
      )
    );
    assert.equal(totalUpstreamCalls, 4, '5 concurrent public probes must coalesce to at most 4 upstream calls');
    for (const r of publicResponses) {
      assert.equal(r.status, 200);
      assert.equal(r.body.success, true);
      assert.equal(r.body.status, 'degraded');
      assert.equal(r.body.healthyCount, 1);
      assert.equal(r.body.totalMirrors, 2);
      assert.ok(typeof r.body.checkedAt === 'string');
      assert.equal(r.body.mirrors.length, 2);
      for (const mirror of r.body.mirrors) {
        assert.deepEqual(Object.keys(mirror).sort(), ['adapter', 'latencyMs', 'ok']);
        assert.equal(mirror.url, undefined);
        assert.equal(mirror.streamUrl, undefined);
        assert.equal(mirror.sampleSongId, undefined);
        assert.equal(mirror.error, undefined);
      }
      const serialized = JSON.stringify(r.body);
      assert.equal(serialized.includes(`127.0.0.1:${port1}`), false);
      assert.equal(serialized.includes(`127.0.0.1:${port2}`), false);
      assert.equal(serialized.includes('saavncdn.com'), false);
      assert.equal(serialized.includes('Song HTTP 500'), false);
    }

    // 6th request from same IP exceeds rate limit -> 429
    const rateLimitedRes = await fetch(`http://127.0.0.1:${appPort}/api/catalog/health?probe=1`);
    assert.equal(rateLimitedRes.status, 429);
    assert.equal(totalUpstreamCalls, 4, 'rate-limited probe must not trigger upstream calls');
  } finally {
    if (prevEndpoints === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEndpoints;
    if (prevToken === undefined) delete process.env.DTUNES_DIAGNOSTICS_TOKEN;
    else process.env.DTUNES_DIAGNOSTICS_TOKEN = prevToken;
    if (prevPublicProbe === undefined) delete process.env.DTUNES_ALLOW_PUBLIC_HEALTH_PROBE;
    else process.env.DTUNES_ALLOW_PUBLIC_HEALTH_PROBE = prevPublicProbe;
    if (prevProbeMax === undefined) delete process.env.JIOSAAVN_PROBE_RATE_LIMIT_MAX;
    else process.env.JIOSAAVN_PROBE_RATE_LIMIT_MAX = prevProbeMax;
    saavnClient.clearCache();
    serverHandler.resetProbeRateLimit();
    await Promise.all([close(appServer), close(mirror1), close(mirror2)]);
  }
});

