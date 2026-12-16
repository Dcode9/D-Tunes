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

test('saavnClient: validates song payloads and fails over when mirror returns missing or webpage-only downloadUrl', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const calls = { broken: 0, healthy: 0 };
  const mockFetch = async (url) => {
    if (url.startsWith('https://broken-schema.test/api')) {
      calls.broken++;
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
    endpoints: ['https://broken-schema.test/api', 'https://healthy.test/api'],
    fetchImpl: mockFetch,
  });
  assert.equal(result.data[0].downloadUrl[0].url, 'https://aac.saavncdn.com/valid_320.mp4');
  assert.equal(calls.broken, 1);
  assert.equal(calls.healthy, 1);
  assert.equal(saavnClient.getCircuitBreakerState()['https://broken-schema.test/api'].isOpen, true);
  assert.equal(saavnClient.getCircuitBreakerState()['https://broken-schema.test/api'].lastErrorType, 'permanent');
});

test('saavnClient: permanent errors (ENOTFOUND, HTTP 404) open circuit immediately after 1 failure with extended cooldown', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const calls = { dnsDead: 0, http404: 0, healthy: 0 };

  const mockFetch = async (url) => {
    if (url.startsWith('https://dns-dead.test/api')) {
      calls.dnsDead++;
      const err = new Error('fetch failed');
      err.cause = { code: 'ENOTFOUND' };
      throw err;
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
    endpoints: ['https://dns-dead.test/api', 'https://not-found.test/api', 'https://healthy.test/api'],
    failureThreshold: 3,
    cooldownMs: 10_000,
    now,
    fetchImpl: mockFetch,
  };

  await saavnClient.proxySongDetails('s1', opts);
  assert.equal(calls.dnsDead, 1);
  assert.equal(calls.http404, 1);
  assert.equal(calls.healthy, 1);

  const cb = saavnClient.getCircuitBreakerState(now);
  assert.equal(cb['https://dns-dead.test/api'].isOpen, true, 'ENOTFOUND must open circuit after 1 failure');
  assert.equal(cb['https://not-found.test/api'].isOpen, true, 'HTTP 404 must open circuit after 1 failure');
  assert.equal(cb['https://dns-dead.test/api'].cooldownUntil, nowMs + 50_000, 'Permanent errors must use extended cooldown');

  // After standard cooldown (15s), permanent mirrors MUST STILL be skipped
  nowMs += 15_000;
  saavnClient.clearCache();
  await saavnClient.proxySongDetails('s1', opts);
  assert.equal(calls.dnsDead, 1, 'ENOTFOUND mirror must stay skipped during extended cooldown');
  assert.equal(calls.http404, 1, 'HTTP 404 mirror must stay skipped during extended cooldown');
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
      return { ok: false, status: 404, json: async () => ({ success: false }) };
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
});

