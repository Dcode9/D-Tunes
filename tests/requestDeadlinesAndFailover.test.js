'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const { callAI } = require('../lib/aiClient');
const saavnClient = require('../lib/saavnClient');
const {
  DEFAULT_CURATION_BUDGET_MS,
  DEFAULT_MIXES_BUDGET_MS,
} = require('../lib/requestDeadline');
const {
  buildAutoplay,
  buildVibeMix,
  buildMixes,
  clearResponseCache,
} = require('../lib/recommendationRoutes');
const { generateLegacyDailyMixes } = require('../lib/legacyDailyMixes');
const serverHandler = require('../server');
const vercelApiHandler = require('../api/index');

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Track ${index}`;
  const artist = overrides.artist || `Artist ${index}`;
  return {
    saavn_id: overrides.id || `s${index}`,
    id: overrides.id || `s${index}`,
    title,
    name: title,
    primary_artists: artist,
    artist,
    album: overrides.album || `Album ${index}`,
    language: overrides.language || 'English',
    duration: 185 + index,
    url: `https://cdn.example.com/audio/${index}.mp3`,
    img: `https://cdn.example.com/art/${index}.jpg`,
  };
}

function createMockReqRes({ method = 'POST', url = '/api/music/autoplay', headers = {}, body = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', 'content-type': 'application/json', ...headers };
  req.body = body;
  req.resume = () => {};

  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.writableEnded = false;
  res.writableFinished = false;
  res.destroyed = false;
  res.rawChunks = [];
  res.setHeader = (key, value) => {
    res.headers[String(key).toLowerCase()] = value;
  };
  res.writeHead = (status, statusMsgOrHeaders, maybeHeaders) => {
    res.statusCode = status;
    const hdrs = typeof statusMsgOrHeaders === 'object' && statusMsgOrHeaders !== null
      ? statusMsgOrHeaders
      : (maybeHeaders || {});
    for (const [k, v] of Object.entries(hdrs)) {
      res.headers[String(k).toLowerCase()] = v;
    }
  };
  res.end = (chunk) => {
    if (chunk !== undefined) {
      res.rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    }
    res.writableEnded = true;
    res.writableFinished = true;
    res.bodyText = Buffer.concat(res.rawChunks).toString('utf8');
    try {
      res.json = res.bodyText ? JSON.parse(res.bodyText) : null;
    } catch {
      res.json = null;
    }
    res.emit('finish');
  };

  return { req, res };
}

test('vercel.json maxDuration exceeds client API_TIMEOUT_MS which exceeds server soft deadlines', () => {
  const vercelConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const maxDurationSec = vercelConfig?.functions?.['api/index.js']?.maxDuration;
  assert.equal(typeof maxDurationSec, 'number', 'vercel.json must define functions["api/index.js"].maxDuration');
  const maxDurationMs = maxDurationSec * 1000;

  const aiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai.js'), 'utf8');
  const recClientSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'recommendationClient.js'), 'utf8');
  const aiTimeoutMatch = aiSource.match(/const\s+API_TIMEOUT_MS\s*=\s*(\d+)/);
  const recTimeoutMatch = recClientSource.match(/const\s+API_TIMEOUT_MS\s*=\s*(\d+)/);
  assert.ok(aiTimeoutMatch, 'src/js/ai.js must define API_TIMEOUT_MS');
  assert.ok(recTimeoutMatch, 'src/js/recommendationClient.js must define API_TIMEOUT_MS');

  const aiTimeoutMs = Number(aiTimeoutMatch[1]);
  const recTimeoutMs = Number(recTimeoutMatch[1]);

  assert.ok(aiTimeoutMs > DEFAULT_CURATION_BUDGET_MS, `ai.js timeout (${aiTimeoutMs}) must exceed curation budget (${DEFAULT_CURATION_BUDGET_MS})`);
  assert.ok(aiTimeoutMs > DEFAULT_MIXES_BUDGET_MS, `ai.js timeout (${aiTimeoutMs}) must exceed mixes budget (${DEFAULT_MIXES_BUDGET_MS})`);
  assert.ok(recTimeoutMs > DEFAULT_CURATION_BUDGET_MS, `recommendationClient timeout (${recTimeoutMs}) must exceed curation budget (${DEFAULT_CURATION_BUDGET_MS})`);
  assert.ok(maxDurationMs > aiTimeoutMs, `Vercel maxDuration (${maxDurationMs}ms) must exceed client timeout (${aiTimeoutMs}ms)`);
  assert.ok(maxDurationMs > recTimeoutMs, `Vercel maxDuration (${maxDurationMs}ms) must exceed recommendationClient timeout (${recTimeoutMs}ms)`);
});

test('callAI caps attempt timeout to remaining deadline, skips retries on low budget, and aborts active fetch on caller signal', async () => {
  // 1. Deadline capping + skip retries when budget is low
  let attempts = 0;
  let abortedInFetch = false;
  const startedAt = Date.now();
  const result = await callAI('prompt', 'system', {
    deadlineMs: startedAt + 320,
    timeoutMs: 6000,
    retries: 2,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      attempts += 1;
      init.signal.addEventListener('abort', () => {
        abortedInFetch = true;
        reject(new Error('Aborted'));
      }, { once: true });
    }),
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result, null);
  assert.equal(abortedInFetch, true, 'fetch signal must abort when deadline expires');
  assert.equal(attempts, 1, 'should not retry when remaining budget is too low');
  assert.ok(elapsed < 1200, `callAI should abort within deadline, took ${elapsed}ms`);

  // 2. Caller AbortSignal immediately cancels active fetch without retrying
  const ac = new AbortController();
  let callerAbortedFetch = false;
  let callerAttempts = 0;
  const start2 = Date.now();
  setTimeout(() => ac.abort(new Error('Client disconnected')), 40);
  const res2 = await callAI('prompt', 'system', {
    signal: ac.signal,
    deadlineMs: start2 + 5000,
    retries: 2,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      callerAttempts += 1;
      init.signal.addEventListener('abort', () => {
        callerAbortedFetch = true;
        reject(new Error('Aborted'));
      }, { once: true });
    }),
  });
  assert.equal(res2, null);
  assert.equal(callerAbortedFetch, true, 'caller abort must cancel in-flight fetch');
  assert.equal(callerAttempts, 1, 'caller abort must not retry');
  assert.ok(Date.now() - start2 < 500, 'caller abort must resolve promptly');
});

test('saavnClient.fetchJsonWithMeta hedges stalled primary mirror to healthy secondary and aborts slower mirror', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let primaryAborted = false;
  let primaryCalls = 0;
  let secondaryCalls = 0;

  const mockFetch = (url, init) => {
    if (url.startsWith('https://slow-primary.test/api')) {
      primaryCalls += 1;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          primaryAborted = true;
          reject(new Error('Aborted by hedge winner'));
        }, { once: true });
      });
    }
    secondaryCalls += 1;
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [{ id: 'hedged-track-1' }] }),
    });
  };

  const startedAt = Date.now();
  const res = await saavnClient.fetchJsonWithMeta('/songs/hedged-track-1', {
    endpoints: ['https://slow-primary.test/api', 'https://fast-secondary.test/api'],
    timeout: 4000,
    hedgeDelayMs: 40,
    deadlineMs: startedAt + 2000,
    fetchImpl: mockFetch,
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(res.endpoint, 'https://fast-secondary.test/api');
  assert.equal(res.data.data[0].id, 'hedged-track-1');
  assert.equal(primaryCalls, 1);
  assert.equal(secondaryCalls, 1);
  assert.equal(primaryAborted, true, 'slower primary mirror request must be aborted once hedged secondary wins');
  assert.ok(elapsed < 600, `hedged failover must complete quickly, took ${elapsed}ms`);

  // Losing a hedge race should not falsely trip circuit breaker as a hard failure
  const cbState = saavnClient.getCircuitBreakerState();
  assert.equal(cbState['https://slow-primary.test/api']?.consecutiveFailures || 0, 0);
});

test('saavnClient.fetchJsonWithMeta and coalesced searchSongs abort active fetches when caller aborts', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  let abortedMirrors = 0;
  const ac = new AbortController();
  const mockFetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      abortedMirrors += 1;
      reject(new Error('Aborted'));
    }, { once: true });
  });

  setTimeout(() => ac.abort(), 35);
  const start = Date.now();
  await assert.rejects(
    () => saavnClient.fetchJsonWithMeta('/songs/abort-me', {
      endpoints: ['https://m1.test/api', 'https://m2.test/api'],
      timeout: 5000,
      hedgeDelayMs: 20,
      signal: ac.signal,
      fetchImpl: mockFetch,
    }),
    (err) => err && err.name === 'AbortError'
  );
  assert.ok(abortedMirrors >= 1, 'active mirror fetches must be aborted on caller signal');
  assert.ok(Date.now() - start < 500);
  // Caller abort must not penalize circuit breaker
  const cb = saavnClient.getCircuitBreakerState();
  assert.equal(cb['https://m1.test/api']?.consecutiveFailures || 0, 0);
});

test('HTTP disconnect on /api/music/autoplay, /api/music/vibe-mix, and /api/music/mixes aborts in-flight AI fetch', async () => {
  clearResponseCache();
  saavnClient.clearCache();
  const originalFetch = globalThis.fetch;

  const routes = [
    { path: '/api/music/autoplay', body: { userId: 'u-abort', seedTitle: 'Starboy', seedArtist: 'The Weeknd', limit: 8 }, runner: serverHandler },
    { path: '/api/music/vibe-mix', body: { userId: 'u-abort', prompt: 'Midnight drive', limit: 8 }, runner: vercelApiHandler },
    { path: '/api/music/mixes', body: { userId: 'u-abort', taste: { artists: [{ name: 'The Weeknd', count: 5 }] } }, runner: vercelApiHandler },
  ];

  try {
    for (const route of routes) {
      let aiFetchStarted = false;
      let aiFetchAborted = false;

      globalThis.fetch = (url, init = {}) => {
        const strUrl = String(url);
        if (strUrl.includes('ai.d-verse.in')) {
          aiFetchStarted = true;
          return new Promise((_resolve, reject) => {
            if (init.signal) {
              if (init.signal.aborted) {
                aiFetchAborted = true;
                return reject(new Error('Aborted'));
              }
              init.signal.addEventListener('abort', () => {
                aiFetchAborted = true;
                reject(new Error('Aborted by client disconnect'));
              }, { once: true });
            }
          });
        }
        return new Promise((_resolve, reject) => {
          if (init.signal) {
            init.signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
          }
        });
      };

      const { req, res } = createMockReqRes({ method: 'POST', url: route.path, body: route.body });
      const pending = route.runner(req, res);

      // Wait briefly for AI fetch to start, then simulate client disconnect
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(aiFetchStarted, true, `${route.path} should have initiated AI fetch`);
      res.emit('close');
      await pending;

      assert.equal(aiFetchAborted, true, `${route.path} client disconnect must abort active AI fetch`);
    }
  } finally {
    globalThis.fetch = originalFetch;
    clearResponseCache();
    saavnClient.clearCache();
  }
});

test('buildAutoplay and buildVibeMix fall back to getRecommendations within budget when callAI stalls', async () => {
  const personalizedTracks = Array.from({ length: 12 }, (_, i) => makeSong(100 + i, { artist: `Taste Artist ${i + 1}` }));
  let aiSignalAborted = false;

  const stalledAI = (_prompt, _sys, opts = {}) => new Promise((_resolve) => {
    if (opts.signal) {
      opts.signal.addEventListener('abort', () => { aiSignalAborted = true; }, { once: true });
    }
    // Intentionally never resolves on its own
  });

  const fakeSaavn = {
    getSong: async () => makeSong(1),
    searchSongs: async () => personalizedTracks,
    getTrending: async () => personalizedTracks,
    getSongSuggestions: async () => personalizedTracks,
    getArtistTopSongs: async () => personalizedTracks,
  };

  // 1. buildAutoplay under stalled AI
  const startAutoplay = Date.now();
  const autoplayRes = await buildAutoplay(
    { userId: 'u-stall', seedTitle: 'Starboy', seedArtist: 'The Weeknd', limit: 8 },
    {
      budgetMs: 600,
      callAI: stalledAI,
      saavn: fakeSaavn,
      getRecommendations: async () => personalizedTracks,
      store: {},
    }
  );
  const autoplayElapsed = Date.now() - startAutoplay;

  assert.equal(aiSignalAborted, true, 'stalled callAI stage signal must be aborted');
  assert.equal(autoplayRes.songs.length, 8, 'buildAutoplay must return personalized tracks from getRecommendations');
  assert.equal(autoplayRes.degraded, true, 'buildAutoplay must flag degraded response');
  assert.equal(autoplayRes.degradationReason, 'ai_timeout');
  assert.ok(autoplayElapsed < 1000, `buildAutoplay must finish within budget, took ${autoplayElapsed}ms`);

  // 2. buildVibeMix under stalled AI
  aiSignalAborted = false;
  const startVibe = Date.now();
  const vibeRes = await buildVibeMix(
    { userId: 'u-stall', prompt: 'Late night synth', limit: 8 },
    {
      budgetMs: 600,
      callAI: stalledAI,
      saavn: fakeSaavn,
      getRecommendations: async () => personalizedTracks,
      store: {},
    }
  );
  const vibeElapsed = Date.now() - startVibe;

  assert.equal(aiSignalAborted, true, 'stalled vibe-mix callAI stage signal must be aborted');
  assert.equal(vibeRes.songs.length, 8, 'buildVibeMix must return personalized tracks from getRecommendations');
  assert.equal(vibeRes.degraded, true, 'buildVibeMix must flag degraded response');
  assert.equal(vibeRes.degradationReason, 'ai_timeout');
  assert.ok(vibeElapsed < 1000, `buildVibeMix must finish within budget, took ${vibeElapsed}ms`);
});

test('generateLegacyDailyMixes stops hydration waves once deadline reserve is reached', async () => {
  let searchCalls = 0;
  const slowSaavn = {
    searchSongs: async (query) => {
      searchCalls += 1;
      await new Promise((r) => setTimeout(r, 90));
      return [makeSong(searchCalls, { title: query })];
    },
  };

  const sixPlaylists = {
    playlists: Array.from({ length: 6 }, (_, p) => ({
      categoryTitle: `Cat ${p + 1}`,
      title: `Mix ${p + 1}`,
      description: `Desc ${p + 1}`,
      styleIndex: p,
      songs: Array.from({ length: 5 }, (_, s) => ({ title: `S${p}-${s}`, artist: `A${p}-${s}` })),
    })),
  };

  const start = Date.now();
  const res = await generateLegacyDailyMixes(
    { userId: 'u-budget', taste: { artists: [{ name: 'Arijit Singh', count: 10 }] } },
    {
      budgetMs: 220,
      callAI: async () => sixPlaylists,
      saavn: slowSaavn,
    }
  );
  const elapsed = Date.now() - start;

  assert.ok(searchCalls < 30, `should skip remaining hydration waves once deadline reserve is reached (called ${searchCalls}/30)`);
  assert.equal(res.degraded, true);
  assert.equal(res.degradationReason, 'deadline_budget');
  assert.ok(elapsed < 600, `should finish promptly after reserve, took ${elapsed}ms`);
});

test('degraded responses are not written to responseCache so subsequent healthy requests succeed', async () => {
  clearResponseCache();
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();
  const originalFetch = globalThis.fetch;

  let aiCallCount = 0;
  let aiShouldFail = true;

  try {
    globalThis.fetch = async (url) => {
      const strUrl = String(url);
      if (strUrl.includes('ai.d-verse.in')) {
        aiCallCount += 1;
        if (aiShouldFail) {
          return { ok: false, status: 503, json: async () => ({ error: 'throttled' }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  songs: Array.from({ length: 8 }, (_, i) => ({
                    title: `Fresh AI Track ${i + 1}`,
                    artist: `Fresh AI Artist ${i + 1}`,
                  })),
                }),
              },
            }],
          }),
        };
      }
      // JioSaavn search / trending / suggestions mock
      const match = strUrl.match(/query=([^&]+)/);
      const q = match ? decodeURIComponent(match[1]) : 'Fallback';
      const results = Array.from({ length: 10 }, (_, i) => ({
        id: `cache-test-${q.replace(/\W+/g, '_')}-${i}`,
        name: `${q} ${i + 1}`,
        artists: { primary: [{ name: `Artist ${i + 1}` }] },
        image: [{ url: `https://cdn.example.com/art/${i + 1}.jpg` }],
        downloadUrl: [{ url: `https://cdn.example.com/audio/${i + 1}.mp3` }],
        duration: 200,
      }));
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { results, songs: results } }),
      };
    };

    // First call: AI returns 503 -> degraded fallback (must NOT be cached)
    const body = { userId: 'u-cache-check', seedTitle: 'Seed', seedArtist: 'Artist', limit: 8 };
    const first = await buildAutoplay(body);
    assert.equal(first.degraded, true, 'first call must be marked degraded');
    assert.ok(first.songs.length > 0);
    assert.equal(aiCallCount, 1);

    // Second call: AI is healthy -> must NOT serve stale degraded cache
    aiShouldFail = false;
    const second = await buildAutoplay(body);
    assert.equal(aiCallCount, 2, 'degraded response must not have been cached');
    assert.equal(Boolean(second.degraded), false, 'healthy response should not be marked degraded');
    assert.ok(second.songs.some((s) => s.title.includes('Fresh AI Track')));
  } finally {
    globalThis.fetch = originalFetch;
    clearResponseCache();
    saavnClient.clearCache();
  }
});

test('frontend player.js and ai-hub.js preserve degraded personalized server results without generic fallback', async () => {
  // 1. src/js/ai.js preserves degraded flag on fetchServerAutoplay & fetchServerMixes
  const aiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai.js'), 'utf8');
  const aiCtx = vm.createContext({
    window: {},
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { onLine: true },
    fetch: async (url) => ({
      ok: true,
      status: 200,
      json: async () => (url.includes('autoplay')
        ? { songs: [makeSong(1), makeSong(2)], degraded: true, degradationReason: 'ai_timeout' }
        : { mixes: [{ key: 'your-mix', title: 'Your Mix', songs: [makeSong(1), makeSong(2)] }], degraded: true, degradationReason: 'ai_timeout' }),
    }),
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(aiSource, aiCtx);

  assert.ok(aiCtx.window.ai.API_TIMEOUT_MS > DEFAULT_MIXES_BUDGET_MS);
  const autoplaySongs = await aiCtx.window.ai.fetchServerAutoplay({ seedTitle: 'A', seedArtist: 'B', limit: 8 });
  assert.equal(autoplaySongs.length, 2);
  assert.equal(autoplaySongs.degraded, true);
  assert.equal(autoplaySongs.degradationReason, 'ai_timeout');

  const mixes = await aiCtx.window.ai.fetchServerMixes({ type: 'your-mix', limit: 15 });
  assert.equal(mixes.length, 1);
  assert.equal(mixes.degraded, true);
  assert.equal(mixes[0].degraded, true);
  assert.equal(mixes[0].degradationReason, 'ai_timeout');

  // 2. player.js does not overwrite degraded server autoplay with single-artist hits
  const playerSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'player.js'), 'utf8');
  const sig = 'triggerQueueAutoplay: async (count = 8) =>';
  const startIdx = playerSource.indexOf(sig);
  assert.notEqual(startIdx, -1);
  const braceStart = playerSource.indexOf('{', startIdx + sig.length);
  let depth = 0;
  let body = '';
  for (let i = braceStart; i < playerSource.length; i++) {
    if (playerSource[i] === '{') depth += 1;
    else if (playerSource[i] === '}') {
      depth -= 1;
      if (depth === 0) { body = playerSource.slice(braceStart, i + 1); break; }
    }
  }

  let genericArtistSearchCalled = false;
  const degradedServerTracks = [makeSong(10, { artist: 'Personalized Artist A' }), makeSong(11, { artist: 'Personalized Artist B' })];
  degradedServerTracks.degraded = true;
  degradedServerTracks.degradationReason = 'ai_timeout';

  const playerState = {
    currentTrack: makeSong(1),
    queue: [makeSong(1)],
    userQueue: [],
    dislikedSongs: [],
    playHistory: [makeSong(1)],
  };
  const playerCtx = vm.createContext({
    state: playerState,
    window: {
      ai: { fetchServerAutoplay: async () => degradedServerTracks },
      jiosaavnAPI: {
        searchSongs: async () => {
          genericArtistSearchCalled = true;
          return [makeSong(99)];
        },
      },
      ui: { showToast: () => {}, renderQueue: () => {} },
    },
    jiosaavnAPI: {
      searchSongs: async () => {
        genericArtistSearchCalled = true;
        return [makeSong(99)];
      },
    },
    ui: { showToast: () => {}, renderQueue: () => {} },
    persist: { save: () => {} },
    primeNextTrack: () => {},
    FALLBACK_ART: 'DTunes.svg',
    document: { getElementById: () => null },
    localStorage: { getItem: () => '' },
    console,
  });
  const triggerFn = vm.runInContext(`(async (count = 8) => ${body})`, playerCtx);
  await triggerFn(8);

  assert.equal(genericArtistSearchCalled, false, 'player.js must not fall back to generic single-artist hits when server returned personalized tracks');
  assert.ok(playerState.queue.some((s) => s.id === 's10'), 'personalized degraded tracks must be queued');
});
