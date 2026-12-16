'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const {
  callAI,
  callAIWithMeta,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
} = require('../lib/aiClient');
const { generateLegacyDailyMixes } = require('../lib/legacyDailyMixes');
const { LEGACY_MODEL, LEGACY_PROVIDER } = require('../lib/legacyAutoplay');
const {
  buildAutoplay,
  buildMixes,
  buildVibeMix,
  clearResponseCache,
} = require('../lib/recommendationRoutes');
const { generateWrappedPersona } = require('../lib/wrappedPersonaService');
const serverHandler = require('../server');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Track ${index}`;
  const artist = overrides.artist || `Artist ${index}`;
  return {
    id: overrides.id || `s${index}`,
    saavn_id: overrides.saavn_id || overrides.id || `s${index}`,
    title,
    name: title,
    primary_artists: artist,
    artist,
    album: overrides.album || `Album ${index}`,
    duration: 180 + index,
    url: overrides.url !== undefined ? overrides.url : `https://cdn.example.com/audio/${index}.mp3`,
    img: overrides.img !== undefined ? overrides.img : `https://cdn.example.com/art/${index}.jpg`,
  };
}

function createFakeSaavn() {
  const catalog = Array.from({ length: 30 }, (_, i) => makeSong(i + 1));
  return {
    getSong: async () => catalog[0],
    getSongSuggestions: async (_id, limit = 10) => catalog.slice(0, limit),
    getArtistTopSongs: async (_artist, limit = 10) => catalog.slice(5, 5 + limit),
    searchSongs: async (query, limit = 3) => {
      const m = String(query).match(/Track\s+(\d+)/i);
      if (m) return [makeSong(Number(m[1]))];
      return catalog.slice(10, 10 + limit);
    },
    getTrending: async (limit = 10) => catalog.slice(15, 15 + limit),
  };
}

function captureConsoleWarnings(fn) {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args); };
  return Promise.resolve()
    .then(fn)
    .then(
      (result) => { console.warn = originalWarn; return { result, warnings }; },
      (err) => { console.warn = originalWarn; throw err; }
    );
}

function createMockReqRes({ method = 'POST', url = '/', headers = {}, body = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', 'content-type': 'application/json', ...headers };
  req.body = body;
  req.resume = () => {};

  const res = {
    statusCode: 200,
    headers: {},
    rawChunks: [],
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    writeHead(status, statusMsgOrHeaders, maybeHeaders) {
      this.statusCode = status;
      const hdrs = typeof statusMsgOrHeaders === 'object' && statusMsgOrHeaders !== null
        ? statusMsgOrHeaders
        : (maybeHeaders || {});
      for (const [k, v] of Object.entries(hdrs)) {
        this.headers[String(k).toLowerCase()] = v;
      }
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      this.bodyText = Buffer.concat(this.rawChunks).toString('utf8');
      try { this.json = this.bodyText ? JSON.parse(this.bodyText) : null; } catch { this.json = null; }
    },
  };
  return { req, res };
}

test('aiClient exports unified DEFAULT_MODEL and DEFAULT_PROVIDER and removes mercury-2.5 drift', () => {
  assert.equal(DEFAULT_MODEL, 'mercury-3');
  assert.equal(DEFAULT_PROVIDER, 'inception');
  assert.equal(LEGACY_MODEL, DEFAULT_MODEL);
  assert.equal(LEGACY_PROVIDER, DEFAULT_PROVIDER);

  for (const rel of ['lib/legacyDailyMixes.js', 'lib/legacyAutoplay.js', 'src/js/ai.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(src.includes('mercury-2.5'), false, `${rel} must not contain hardcoded mercury-2.5`);
  }
});

test('callAIWithMeta classifies throttled (429/503), http_error (500), timeout, parse_error, empty_response, and network_error with structured logs', async () => {
  const secretPrompt = 'SENSITIVE_USER_TASTE_HISTORY_PROMPT_SECRET';
  const cases = [
    {
      name: 'HTTP 429 throttled',
      expectedReason: 'throttled',
      expectedStatus: 429,
      expectedAttempts: 1,
      fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }),
    },
    {
      name: 'HTTP 503 throttled',
      expectedReason: 'throttled',
      expectedStatus: 503,
      expectedAttempts: 1,
      fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    },
    {
      name: 'HTTP 500 http_error',
      expectedReason: 'http_error',
      expectedStatus: 500,
      expectedAttempts: 3,
      fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    },
    {
      name: 'Timeout error',
      expectedReason: 'timeout',
      expectedStatus: null,
      expectedAttempts: 3,
      fetchImpl: async () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      },
    },
    {
      name: 'Invalid JSON content parse_error',
      expectedReason: 'parse_error',
      expectedStatus: 200,
      expectedAttempts: 1,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'not valid json at all' } }] }),
      }),
    },
    {
      name: 'Empty response content empty_response',
      expectedReason: 'empty_response',
      expectedStatus: 200,
      expectedAttempts: 1,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '   ' } }] }),
      }),
    },
    {
      name: 'Network error',
      expectedReason: 'network_error',
      expectedStatus: null,
      expectedAttempts: 3,
      fetchImpl: async () => { throw new Error('ECONNRESET'); },
    },
  ];

  for (const tc of cases) {
    const { result, warnings } = await captureConsoleWarnings(() =>
      callAIWithMeta(secretPrompt, 'system', {
        caller: 'unit-test',
        retryDelayMs: 0,
        fetch: tc.fetchImpl,
      })
    );

    assert.equal(result.ok, false, tc.name);
    assert.equal(result.data, null, tc.name);
    assert.equal(result.reason, tc.expectedReason, tc.name);
    assert.equal(result.status, tc.expectedStatus, tc.name);
    assert.equal(result.model, DEFAULT_MODEL, tc.name);
    assert.equal(result.attempts, tc.expectedAttempts, tc.name);
    assert.equal(typeof result.durationMs, 'number', tc.name);

    assert.equal(warnings.length, 1, `${tc.name} must emit 1 structured warning`);
    const serialized = warnings[0].join(' ');
    assert.equal(serialized.includes(secretPrompt), false, 'log must never contain user prompt');
    const jsonPayload = JSON.parse(warnings[0][1]);
    assert.equal(jsonPayload.caller, 'unit-test');
    assert.equal(jsonPayload.model, DEFAULT_MODEL);
    assert.equal(jsonPayload.provider, DEFAULT_PROVIDER);
    assert.equal(jsonPayload.reason, tc.expectedReason);
    assert.equal(jsonPayload.status, tc.expectedStatus);
    assert.equal(jsonPayload.attempts, tc.expectedAttempts);
    assert.equal(typeof jsonPayload.durationMs, 'number');
  }
});

test('callAIWithMeta respects process.env.AI_MODEL and callAI returns parsed data on success', async () => {
  const prevModel = process.env.AI_MODEL;
  let capturedBody = null;
  try {
    process.env.AI_MODEL = 'mercury-4-test';
    const data = await callAI('prompt', 'sys', {
      retryDelayMs: 0,
      fetch: async (_url, init) => {
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"songs":[{"title":"A","artist":"B"}]}' } }] }),
        };
      },
    });
    assert.equal(capturedBody.model, 'mercury-4-test');
    assert.deepEqual(data, { songs: [{ title: 'A', artist: 'B' }] });
  } finally {
    if (prevModel === undefined) delete process.env.AI_MODEL;
    else process.env.AI_MODEL = prevModel;
  }
});

test('generateLegacyDailyMixes, buildAutoplay, buildMixes, buildVibeMix, and generateWrappedPersona return provenance fields', async () => {
  const fakeSaavn = createFakeSaavn();

  // 1. Legacy daily mixes: AI vs fallback
  const aiDaily = await generateLegacyDailyMixes(
    { userId: 'u1', taste: { artists: [{ name: 'A', count: 5 }] } },
    {
      saavn: fakeSaavn,
      callAIWithMeta: async () => ({
        ok: true,
        reason: null,
        data: {
          playlists: [{
            categoryTitle: 'Custom',
            title: 'Custom',
            description: 'Desc',
            styleIndex: 0,
            songs: [
              { title: 'Track 1', artist: 'Artist 1' },
              { title: 'Track 2', artist: 'Artist 2' },
            ],
          }],
        },
      }),
    }
  );
  assert.equal(aiDaily.source, 'ai');
  assert.equal(aiDaily.degraded, false);
  assert.equal(aiDaily.fallbackReason, undefined);

  const fallbackDaily = await generateLegacyDailyMixes(
    { userId: 'u1', taste: { artists: [{ name: 'A', count: 5 }] } },
    {
      saavn: fakeSaavn,
      callAIWithMeta: async () => ({ ok: false, data: null, reason: 'throttled' }),
    }
  );
  assert.equal(fallbackDaily.source, 'fallback');
  assert.equal(fallbackDaily.degraded, true);
  assert.equal(fallbackDaily.fallbackReason, 'throttled');

  // 2. buildAutoplay: ai, hybrid, fallback
  const autoplayAI = await buildAutoplay(
    { userId: 'u1', seedSongId: 'seed', limit: 8 },
    {
      saavn: fakeSaavn,
      callAIWithMeta: async () => ({
        ok: true,
        reason: null,
        data: { songs: Array.from({ length: 8 }, (_, i) => ({ title: `Track ${i + 1}`, artist: `Artist ${i + 1}` })) },
      }),
    }
  );
  assert.equal(autoplayAI.source, 'ai');
  assert.equal(autoplayAI.degraded, false);

  const autoplayHybrid = await buildAutoplay(
    { userId: 'u1', seedSongId: 'seed', limit: 8 },
    {
      saavn: fakeSaavn,
      callAIWithMeta: async () => ({
        ok: true,
        reason: null,
        data: { songs: [{ title: 'Track 1', artist: 'Artist 1' }] },
      }),
    }
  );
  assert.equal(autoplayHybrid.source, 'hybrid');
  assert.equal(autoplayHybrid.degraded, false);

  const autoplayFallback = await buildAutoplay(
    { userId: 'u1', seedSongId: 'seed', limit: 8 },
    {
      saavn: fakeSaavn,
      callAIWithMeta: async () => ({ ok: false, data: null, reason: 'timeout' }),
    }
  );
  assert.equal(autoplayFallback.source, 'fallback');
  assert.equal(autoplayFallback.degraded, true);
  assert.equal(autoplayFallback.fallbackReason, 'timeout');

  // 3. buildMixes (your-mix): fallback
  const yourMixFallback = await buildMixes(
    { userId: 'u1', type: 'your-mix', limit: 15 },
    {
      saavn: fakeSaavn,
      callAIWithMeta: async () => ({ ok: false, data: null, reason: 'http_error' }),
      getRecommendations: async () => Array.from({ length: 15 }, (_, i) => makeSong(i + 1)),
      store: { getMixFeedback: async () => [] },
    }
  );
  assert.equal(yourMixFallback.source, 'fallback');
  assert.equal(yourMixFallback.degraded, true);
  assert.equal(yourMixFallback.fallbackReason, 'http_error');

  // 4. buildVibeMix: ai & fallback
  const vibeFallback = await buildVibeMix(
    { userId: 'u1', prompt: 'rainy jazz', limit: 8 },
    {
      saavn: fakeSaavn,
      callAIWithMeta: async () => ({ ok: false, data: null, reason: 'parse_error' }),
      getRecommendations: async () => Array.from({ length: 10 }, (_, i) => makeSong(i + 1)),
      store: { getMixFeedback: async () => [] },
    }
  );
  assert.equal(vibeFallback.source, 'fallback');
  assert.equal(vibeFallback.degraded, true);
  assert.equal(vibeFallback.fallbackReason, 'parse_error');

  // 5. generateWrappedPersona: ai & fallback
  const wrappedFallback = await generateWrappedPersona(
    { year: 2026, totalPlays: 20, peakPeriod: 'night' },
    { callAIWithMeta: async () => ({ ok: false, data: null, reason: 'throttled' }) }
  );
  assert.equal(wrappedFallback.source, 'fallback');
  assert.equal(wrappedFallback.degraded, true);
  assert.equal(wrappedFallback.fallbackReason, 'throttled');
});

test('server.js attaches X-DTunes-AI-Source and X-DTunes-Degraded headers on all curation routes', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const origFetch = global.fetch;
  try {
    delete process.env.DTUNES_REQUIRE_AUTH;
    global.fetch = async (url) => {
      const str = String(url);
      if (str.includes('ai.d-verse.in')) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            results: [makeSong(1), makeSong(2)],
          },
        }),
      };
    };

    const routes = [
      { url: '/api/music/mixes', body: { userId: 'hdr-u1' } },
      { url: '/api/music/vibe-mix', body: { userId: 'hdr-u1', prompt: 'chill' } },
      { url: '/api/music/autoplay', body: { userId: 'hdr-u1', seedTitle: 'Starboy', seedArtist: 'The Weeknd' } },
      { url: '/api/music/wrapped-persona', body: { year: 2026, totalPlays: 10, peakPeriod: 'night' } },
    ];

    for (const route of routes) {
      const { req, res } = createMockReqRes({ method: 'POST', url: route.url, body: route.body });
      await captureConsoleWarnings(() => serverHandler(req, res));
      assert.equal(res.statusCode, 200, route.url);
      assert.equal(res.headers['x-dtunes-ai-source'], 'fallback', `${route.url} header x-dtunes-ai-source`);
      assert.equal(res.headers['x-dtunes-degraded'], 'true', `${route.url} header x-dtunes-degraded`);
      assert.equal(res.json.source, 'fallback', `${route.url} body source`);
      assert.equal(res.json.degraded, true, `${route.url} body degraded`);
    }
  } finally {
    global.fetch = origFetch;
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
  }
});

test('responseCache skips degraded responses from buildMixes and buildAutoplay so the next request retries AI immediately', async () => {
  clearResponseCache();
  const origFetch = global.fetch;
  let aiCallCount = 0;
  let shouldThrottle = true;

  try {
    global.fetch = async (url) => {
      const str = String(url);
      if (str.includes('ai.d-verse.in')) {
        aiCallCount += 1;
        if (shouldThrottle) {
          return { ok: false, status: 429, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  playlists: [{
                    categoryTitle: 'Recovered Mix',
                    title: 'Recovered Mix',
                    description: 'Personalized after recovery',
                    styleIndex: 1,
                    songs: [
                      { title: 'Track 1', artist: 'Artist 1' },
                      { title: 'Track 2', artist: 'Artist 2' },
                    ],
                  }],
                  songs: Array.from({ length: 8 }, (_, i) => ({ title: `Track ${i + 1}`, artist: `Artist ${i + 1}` })),
                }),
              },
            }],
          }),
        };
      }
      // Catalog search response for saavnClient
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            results: [{
              id: `song_${Math.random().toString(36).slice(2, 8)}`,
              name: 'Playable Song',
              artists: { primary: [{ name: 'Artist' }] },
              image: [{ quality: '500x500', url: 'https://cdn.example.com/art/ok.jpg' }],
              downloadUrl: [{ quality: '320kbps', url: 'https://cdn.example.com/audio/ok.mp4' }],
              duration: 210,
            }],
          },
        }),
      };
    };

    // 1. Degraded buildMixes is NOT cached
    const firstMix = (await captureConsoleWarnings(() =>
      buildMixes({ userId: 'cache-test-user', taste: { artists: [{ name: 'A', count: 3 }] } })
    )).result;
    assert.equal(firstMix.degraded, true);
    assert.equal(firstMix.source, 'fallback');
    assert.equal(aiCallCount, 1);

    // Upstream recovers -> next identical call retries AI immediately instead of returning cached fallback
    shouldThrottle = false;
    const secondMix = await buildMixes({ userId: 'cache-test-user', taste: { artists: [{ name: 'A', count: 3 }] } });
    assert.equal(secondMix.degraded, false);
    assert.equal(secondMix.source, 'ai');
    assert.equal(aiCallCount, 2);

    // Third call hits healthy cache (no additional AI call)
    const thirdMix = await buildMixes({ userId: 'cache-test-user', taste: { artists: [{ name: 'A', count: 3 }] } });
    assert.equal(thirdMix.source, 'ai');
    assert.equal(aiCallCount, 2);

    // 2. Degraded buildAutoplay is NOT cached
    shouldThrottle = true;
    const firstAutoplay = (await captureConsoleWarnings(() =>
      buildAutoplay({ userId: 'cache-test-user', seedTitle: 'Starboy', seedArtist: 'The Weeknd', limit: 8 })
    )).result;
    assert.equal(firstAutoplay.degraded, true);
    assert.equal(firstAutoplay.source, 'fallback');
    assert.equal(aiCallCount, 3);

    shouldThrottle = false;
    const secondAutoplay = await buildAutoplay({ userId: 'cache-test-user', seedTitle: 'Starboy', seedArtist: 'The Weeknd', limit: 8 });
    assert.equal(secondAutoplay.degraded, false);
    assert.equal(aiCallCount, 4);
  } finally {
    global.fetch = origFetch;
    clearResponseCache();
  }
});

test('client ai.js preserves provenance and ai-hub.js skips Supabase upsert and uses 15-minute localStorage TTL for degraded mixes', async () => {
  const aiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai.js'), 'utf8');
  const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');

  function runClientHarness({ mixesResponse, llmShouldFail = false }) {
    const env = createTestEnvironment();
    const supabaseUpserts = [];
    const songStore = {
      songs: new Map(),
      add(song) { this.songs.set(song.id, song); return song.id; },
      get(id) { return this.songs.get(id); },
      clear() { this.songs.clear(); },
    };

    const state = {
      playHistory: [],
      likedIds: [],
      libraryIds: [],
      dislikedSongs: [],
      queue: [],
      playlists: {},
      artistPlayCounts: {},
    };

    const jiosaavnAPI = {
      searchSongs: async (query) => [{
        id: `id_${query.replace(/\W+/g, '_')}`,
        name: query,
        artist: 'Artist',
        img: `https://cdn.example.com/${encodeURIComponent(query)}.jpg`,
        url: `https://cdn.example.com/${encodeURIComponent(query)}.mp4`,
      }],
    };

    env.window.songStore = songStore;
    env.window.jiosaavnAPI = jiosaavnAPI;
    env.window.dverse = {
      getSession: async () => ({ user: { id: 'client-user-1' } }),
      supabase: {
        from(table) {
          return {
            select() {
              return {
                eq() {
                  return { maybeSingle: async () => ({ data: null, error: null }) };
                },
              };
            },
            upsert: async (row) => {
              supabaseUpserts.push({ table, row });
              return { data: row, error: null };
            },
          };
        },
      },
    };

    const fetchImpl = async (url) => {
      if (String(url).includes('/api/music/mixes')) {
        if (!mixesResponse) return { ok: false, status: 503, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => mixesResponse };
      }
      if (llmShouldFail) {
        return { ok: false, status: 429, text: async () => 'Too Many Requests' };
      }
      return { ok: false, status: 500, text: async () => 'Error' };
    };

    const context = vm.createContext({
      window: env.window,
      document: env.document,
      localStorage: env.localStorage,
      navigator: { onLine: true },
      fetch: fetchImpl,
      console: { warn: () => {}, log: () => {}, error: () => {} },
      crypto: { randomUUID: () => 'uuid-1' },
      AbortController,
      setTimeout,
      clearTimeout,
      JSON,
      Map,
      Set,
      Date,
      Promise,
      Array,
      Object,
      String,
      Number,
      Math,
      RegExp,
      Error,
      FALLBACK_ART: 'assets/DTunes.svg',
      state,
      songStore,
      ui: { createCard: (s) => `<div class="scroll-card">${s.name}</div>`, showToast: () => {} },
      utils: { escapeHtml: (s) => String(s ?? '') },
      player: { playDirect: () => {} },
      jiosaavnAPI,
    });
    context.globalThis = context;

    vm.runInContext(aiSource, context, { filename: 'src/js/ai.js' });
    vm.runInContext(aiHubSource, context, { filename: 'src/js/ai-hub.js' });
    return { env, context, supabaseUpserts };
  }

  // Case 1: Server returns degraded fallback mixes
  const degradedHarness = runClientHarness({
    mixesResponse: {
      source: 'fallback',
      degraded: true,
      fallbackReason: 'throttled',
      mixes: [{
        key: 'daily-mix-1',
        categoryTitle: 'Midnight Velvet',
        title: 'Midnight Velvet',
        description: 'Fallback mix',
        styleIndex: 0,
        songs: [makeSong(1), makeSong(2)],
      }],
    },
  });

  const beforeDegraded = Date.now();
  await degradedHarness.context.window.aiHome.renderAIHome(true);
  const degradedHtml = degradedHarness.env.document.getElementById('ai-hub-container').innerHTML;
  assert.ok(degradedHtml.includes('Midnight Velvet'), 'Degraded mixes must still paint for playback');
  assert.equal(degradedHarness.supabaseUpserts.length, 0, 'Degraded mixes must NEVER be upserted to Supabase dtunes_daily_mixes');

  const degradedCache = JSON.parse(degradedHarness.env.localStorage.getItem('dtunes_daily_mixes_cache_v1'));
  assert.equal(degradedCache.degraded, true, 'localStorage cache must record degraded: true');
  const degradedTtlMs = Date.parse(degradedCache.expiresAt) - beforeDegraded;
  assert.ok(degradedTtlMs > 10 * 60 * 1000 && degradedTtlMs <= 16 * 60 * 1000, `Expected ~15-minute TTL, got ${degradedTtlMs}ms`);

  // Case 2: Server unavailable, client generateCustomPlaylists falls back to static playlists
  const clientFallbackHarness = runClientHarness({
    mixesResponse: null,
    llmShouldFail: true,
  });

  const beforeClientFallback = Date.now();
  await clientFallbackHarness.context.window.aiHome.renderAIHome(true);
  assert.equal(clientFallbackHarness.supabaseUpserts.length, 0, 'Client fallback mixes must NEVER be upserted to Supabase');
  const clientFallbackCache = JSON.parse(clientFallbackHarness.env.localStorage.getItem('dtunes_daily_mixes_cache_v1'));
  assert.equal(clientFallbackCache.degraded, true);
  const clientFallbackTtlMs = Date.parse(clientFallbackCache.expiresAt) - beforeClientFallback;
  assert.ok(clientFallbackTtlMs > 10 * 60 * 1000 && clientFallbackTtlMs <= 16 * 60 * 1000, `Expected ~15-minute TTL, got ${clientFallbackTtlMs}ms`);

  // Case 3: Healthy AI mixes persist to Supabase and cache for 24 hours
  const healthyHarness = runClientHarness({
    mixesResponse: {
      source: 'ai',
      degraded: false,
      mixes: [{
        key: 'daily-mix-1',
        categoryTitle: 'Personalized AI Mix',
        title: 'Personalized AI Mix',
        description: 'Tailored to your listening',
        styleIndex: 0,
        songs: [makeSong(1), makeSong(2)],
      }],
    },
  });

  const beforeHealthy = Date.now();
  await healthyHarness.context.window.aiHome.renderAIHome(true);
  assert.equal(healthyHarness.supabaseUpserts.length, 1, 'Healthy AI mixes must upsert to Supabase dtunes_daily_mixes');
  assert.equal(healthyHarness.supabaseUpserts[0].table, 'dtunes_daily_mixes');

  const healthyCache = JSON.parse(healthyHarness.env.localStorage.getItem('dtunes_daily_mixes_cache_v1'));
  assert.equal(healthyCache.degraded, undefined, 'Healthy cache must not have degraded: true');
  const healthyTtlMs = Date.parse(healthyCache.expiresAt) - beforeHealthy;
  assert.ok(healthyTtlMs > 23 * 60 * 60 * 1000 && healthyTtlMs <= 25 * 60 * 60 * 1000, `Expected ~24-hour TTL, got ${healthyTtlMs}ms`);
});
