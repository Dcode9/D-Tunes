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
  assert.equal(rangeRes.bodyBuffer.toString('utf8'), slice.toString('utf8'));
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
