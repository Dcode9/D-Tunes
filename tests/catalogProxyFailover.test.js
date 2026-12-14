const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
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
        json: async () => ({ success: true, data: [{ id: 'song-r1', url: 'https://aac.saavncdn.com/m1.mp4' }] }),
      };
    }
    m2Hits++;
    await new Promise((r) => setTimeout(r, 30));
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [{ id: 'song-r1', url: 'https://aac.saavncdn.com/m2-fresh.mp4' }] }),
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

