'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

const {
  MAX_RATE_LIMIT_ENTRIES,
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_FORCE_REFRESH_MAX,
  getCurationRateLimitConfig,
  consumeCurationRateLimit,
  resetCurationRateLimits,
  getCurationRateLimitMapSizes,
} = require('../lib/curationRateLimit');
const {
  buildAutoplay,
  buildMixes,
  buildVibeMix,
  clearResponseCache,
} = require('../lib/recommendationRoutes');
const serverHandler = require('../server');
const vercelHandler = require('../api/index');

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
  const catalog = Array.from({ length: 20 }, (_, i) => makeSong(i + 1));
  return {
    getSong: async () => catalog[0],
    getSongSuggestions: async (_id, limit = 10) => catalog.slice(0, limit),
    getArtistTopSongs: async (_artist, limit = 10) => catalog.slice(0, limit),
    searchSongs: async (query, limit = 3) => {
      const m = String(query).match(/Track\s+(\d+)/i);
      if (m) return [makeSong(Number(m[1]))];
      return catalog.slice(0, limit);
    },
    getTrending: async (limit = 10) => catalog.slice(0, limit),
  };
}

function createMockReqRes({ method = 'POST', url = '/', headers = {}, body = {}, remoteAddress = '127.0.0.1' } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', 'content-type': 'application/json', ...headers };
  req.socket = { remoteAddress };
  req.body = body;
  req.resume = () => {};

  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.rawChunks = [];
  res.setHeader = function setHeader(k, v) {
    this.headers[String(k).toLowerCase()] = v;
  };
  res.getHeader = function getHeader(k) {
    return this.headers[String(k).toLowerCase()];
  };
  res.writeHead = function writeHead(status, statusMsgOrHeaders, maybeHeaders) {
    this.statusCode = status;
    const hdrs = typeof statusMsgOrHeaders === 'object' && statusMsgOrHeaders !== null
      ? statusMsgOrHeaders
      : (maybeHeaders || {});
    for (const [k, v] of Object.entries(hdrs)) {
      this.headers[String(k).toLowerCase()] = v;
    }
  };
  res.end = function end(chunk) {
    if (chunk !== undefined) {
      this.rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    }
    this.bodyText = Buffer.concat(this.rawChunks).toString('utf8');
    try {
      this.json = this.bodyText ? JSON.parse(this.bodyText) : null;
    } catch {
      this.json = null;
    }
    this.writableEnded = true;
  };

  return { req, res };
}

function postJson(port, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body || {});
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      agent: false,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function listenServer(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('consumeCurationRateLimit enforces general and forceRefresh fixed-window quotas with Retry-After and window reset', () => {
  resetCurationRateLimits();
  const t0 = 1_700_000_000_000;

  // Stricter forceRefresh limit (max 2) inside general limit (max 4)
  const fr1 = consumeCurationRateLimit('ip:10.0.0.1', { now: t0, maxRequests: 4, windowMs: 60_000, forceRefresh: true, forceRefreshMax: 2, forceRefreshWindowMs: 30_000 });
  const fr2 = consumeCurationRateLimit('ip:10.0.0.1', { now: t0 + 1000, maxRequests: 4, windowMs: 60_000, forceRefresh: true, forceRefreshMax: 2, forceRefreshWindowMs: 30_000 });
  const fr3 = consumeCurationRateLimit('ip:10.0.0.1', { now: t0 + 2000, maxRequests: 4, windowMs: 60_000, forceRefresh: true, forceRefreshMax: 2, forceRefreshWindowMs: 30_000 });

  assert.equal(fr1.allowed, true);
  assert.equal(fr2.allowed, true);
  assert.equal(fr3.allowed, false);
  assert.equal(fr3.reason, 'force_refresh_rate_limited');
  assert.equal(fr3.retryAfterSeconds, 28);

  // Rejected forceRefresh must NOT have consumed general quota (2/4 used so far -> 2 normal calls still allowed)
  const g3 = consumeCurationRateLimit('ip:10.0.0.1', { now: t0 + 3000, maxRequests: 4, windowMs: 60_000 });
  const g4 = consumeCurationRateLimit('ip:10.0.0.1', { now: t0 + 4000, maxRequests: 4, windowMs: 60_000 });
  const g5 = consumeCurationRateLimit('ip:10.0.0.1', { now: t0 + 5000, maxRequests: 4, windowMs: 60_000 });

  assert.equal(g3.allowed, true);
  assert.equal(g4.allowed, true);
  assert.equal(g5.allowed, false);
  assert.equal(g5.reason, 'rate_limited');
  assert.equal(g5.retryAfterSeconds, 55);

  // Separate caller has independent quota
  const other = consumeCurationRateLimit('ip:10.0.0.2', { now: t0 + 5000, maxRequests: 4, windowMs: 60_000 });
  assert.equal(other.allowed, true);

  // After general window expires, caller is allowed again
  const afterWindow = consumeCurationRateLimit('ip:10.0.0.1', { now: t0 + 60_000, maxRequests: 4, windowMs: 60_000 });
  assert.equal(afterWindow.allowed, true);
  resetCurationRateLimits();
});

test('consumeCurationRateLimit bounds map size to MAX_RATE_LIMIT_ENTRIES under spoofed IPs and reads env overrides', () => {
  resetCurationRateLimits();
  const prevMax = process.env.AI_CURATION_RATE_LIMIT_MAX;
  const prevFrMax = process.env.AI_CURATION_FORCE_REFRESH_MAX;

  try {
    process.env.AI_CURATION_RATE_LIMIT_MAX = '7';
    process.env.AI_CURATION_FORCE_REFRESH_MAX = '2';
    const cfg = getCurationRateLimitConfig();
    assert.equal(cfg.max, 7);
    assert.equal(cfg.forceRefreshMax, 2);

    const t0 = 1_700_000_000_000;
    for (let i = 0; i < MAX_RATE_LIMIT_ENTRIES + 150; i++) {
      consumeCurationRateLimit(`ip:192.0.${Math.floor(i / 256)}.${i % 256}`, { now: t0, forceRefresh: true });
    }
    const sizes = getCurationRateLimitMapSizes();
    assert.equal(sizes.general, MAX_RATE_LIMIT_ENTRIES);
    assert.equal(sizes.forceRefresh, MAX_RATE_LIMIT_ENTRIES);
  } finally {
    if (prevMax === undefined) delete process.env.AI_CURATION_RATE_LIMIT_MAX;
    else process.env.AI_CURATION_RATE_LIMIT_MAX = prevMax;
    if (prevFrMax === undefined) delete process.env.AI_CURATION_FORCE_REFRESH_MAX;
    else process.env.AI_CURATION_FORCE_REFRESH_MAX = prevFrMax;
    resetCurationRateLimits();
  }
});

test('buildVibeMix, buildMixes, and buildAutoplay stop invoking callAIWithMeta once caller quota is exhausted', async () => {
  resetCurationRateLimits();
  clearResponseCache();
  const fakeSaavn = createFakeSaavn();
  let aiCalls = 0;

  const mockAI = async () => {
    aiCalls += 1;
    return {
      ok: true,
      reason: null,
      data: {
        title: 'Focus Flow',
        description: 'Steady beats.',
        styleIndex: 1,
        songs: Array.from({ length: 8 }, (_, i) => ({ title: `Track ${i + 1}`, artist: `Artist ${i + 1}` })),
        playlists: [{
          categoryTitle: 'Daily Mix 1',
          title: 'Daily Mix 1',
          description: 'Mix desc',
          styleIndex: 0,
          songs: Array.from({ length: 5 }, (_, i) => ({ title: `Track ${i + 1}`, artist: `Artist ${i + 1}` })),
        }],
      },
    };
  };

  const callerDeps = {
    callerKey: 'ip:203.0.113.10',
    rateLimitMax: 3,
    forceRefreshMax: 2,
    saavn: fakeSaavn,
    callAIWithMeta: mockAI,
    getRecommendations: async () => Array.from({ length: 10 }, (_, i) => makeSong(i + 1)),
    store: { getMixFeedback: async () => [] },
  };

  // 1. Two forceRefresh calls on mixes and autoplay succeed
  const mix1 = await buildMixes({ userId: 'u1', forceRefresh: true }, callerDeps);
  assert.equal(Boolean(mix1.rateLimited), false);
  const auto1 = await buildAutoplay({ userId: 'u1', seedTitle: 'Starboy', seedArtist: 'The Weeknd', forceRefresh: true }, callerDeps);
  assert.equal(Boolean(auto1.rateLimited), false);
  assert.equal(aiCalls, 2);

  // 2. Third forceRefresh call is rejected by stricter forceRefresh quota without invoking AI
  const mixBlocked = await buildMixes({ userId: 'u1', type: 'your-mix', forceRefresh: true }, callerDeps);
  assert.equal(mixBlocked.rateLimited, true);
  assert.equal(mixBlocked.degraded, true);
  assert.equal(mixBlocked.fallbackReason, 'rate_limited');
  assert.ok(mixBlocked.retryAfterSeconds > 0);
  assert.equal(aiCalls, 2, 'rate-limited forceRefresh must not invoke callAIWithMeta');

  // 3. One normal vibe-mix call uses remaining general quota (3/3), next is blocked
  const vibeOk = await buildVibeMix({ userId: 'u1', prompt: 'rainy night', limit: 8 }, callerDeps);
  assert.equal(Boolean(vibeOk.rateLimited), false);
  assert.equal(aiCalls, 3);

  const vibeBlocked = await buildVibeMix({ userId: 'u1', prompt: 'sunny morning', limit: 8 }, callerDeps);
  assert.equal(vibeBlocked.rateLimited, true);
  assert.equal(vibeBlocked.degraded, true);
  assert.equal(vibeBlocked.fallbackReason, 'rate_limited');
  assert.equal(aiCalls, 3, 'rate-limited vibe-mix must not invoke callAIWithMeta');

  resetCurationRateLimits();
  clearResponseCache();
});

test('server.js returns HTTP 429 with Retry-After on exhausted quota while cached responses continue returning HTTP 200', async () => {
  resetCurationRateLimits();
  clearResponseCache();
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevSupaUrl = process.env.SUPABASE_URL;
  const prevSupaKey = process.env.SUPABASE_ANON_KEY;
  const prevMax = process.env.AI_CURATION_RATE_LIMIT_MAX;
  const prevFrMax = process.env.AI_CURATION_FORCE_REFRESH_MAX;
  const origFetch = global.fetch;
  const MIXES_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI4ODg4ODg4OC03Nzc3LTQ2NjYtODU1NS00NDQ0NDQ0NDQ0NDQifQ.sig-rl';
  const MIXES_USER = '88888888-7777-4666-8555-444444444444';

  let aiFetchCount = 0;

  try {
    delete process.env.DTUNES_REQUIRE_AUTH;
    process.env.SUPABASE_URL = 'https://test-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'test-anon-key';
    process.env.AI_CURATION_RATE_LIMIT_MAX = '4';
    process.env.AI_CURATION_FORCE_REFRESH_MAX = '2';

    global.fetch = async (url, init = {}) => {
      const str = String(url);
      if (str.includes('/auth/v1/user')) {
        const auth = init.headers && (init.headers.Authorization || init.headers.authorization);
        return auth === `Bearer ${MIXES_TOKEN}`
          ? { ok: true, status: 200, json: async () => ({ id: MIXES_USER }) }
          : { ok: false, status: 401, json: async () => ({ error: 'invalid token' }) };
      }
      if (str.includes('ai.d-verse.in')) {
        aiFetchCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  title: 'Calm Focus',
                  description: 'Soft ambient focus tracks',
                  styleIndex: 1,
                  songs: Array.from({ length: 8 }, (_, i) => ({ title: `Track ${i + 1}`, artist: `Artist ${i + 1}` })),
                  playlists: [{
                    categoryTitle: 'Daily Mix 1',
                    title: 'Daily Mix 1',
                    description: 'Personalized mix',
                    styleIndex: 0,
                    songs: Array.from({ length: 5 }, (_, i) => ({ title: `Track ${i + 1}`, artist: `Artist ${i + 1}` })),
                  }],
                }),
              },
            }],
          }),
        };
      }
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

    const clientHeaders = { 'x-forwarded-for': '198.51.100.42' };
    const signedInMixHeaders = { ...clientHeaders, authorization: `Bearer ${MIXES_TOKEN}` };

    // 1. Identical vibe-mix calls: first hits AI (1/4), next 4 hit short-TTL vibeMixCache (0 additional AI calls)
    for (let i = 0; i < 5; i++) {
      const { req, res } = createMockReqRes({
        method: 'POST',
        url: '/api/music/vibe-mix',
        headers: clientHeaders,
        body: { userId: 'u-cache', prompt: 'calm focus', limit: 8 },
      });
      await serverHandler(req, res);
      assert.equal(res.statusCode, 200, `vibe-mix cached repeat #${i + 1} should return 200`);
    }
    assert.equal(aiFetchCount, 1, 'identical vibe-mix prompts should hit vibeMixCache without burning AI quota');

    // 2. Normal mixes load caches healthy response (2/4)
    {
      const { req, res } = createMockReqRes({
        method: 'POST',
        url: '/api/music/mixes',
        headers: signedInMixHeaders,
        body: { userId: 'u-cache', taste: { artists: [{ name: 'The Weeknd', count: 5 }] } },
      });
      await serverHandler(req, res);
      assert.equal(res.statusCode, 200);
    }
    assert.equal(aiFetchCount, 2);

    // 3. Repeated forceRefresh: true on mixes + autoplay hits forceRefresh limit (max 2)
    for (let i = 0; i < 2; i++) {
      const { req, res } = createMockReqRes({
        method: 'POST',
        url: i === 0 ? '/api/music/mixes' : '/api/music/autoplay',
        headers: i === 0 ? signedInMixHeaders : clientHeaders,
        body: i === 0
          ? { userId: 'u-cache', taste: { artists: [{ name: 'The Weeknd', count: 5 }] }, forceRefresh: true }
          : { userId: 'u-cache', seedTitle: 'Starboy', seedArtist: 'The Weeknd', limit: 8, forceRefresh: true },
      });
      await serverHandler(req, res);
      assert.equal(res.statusCode, 200);
    }
    assert.equal(aiFetchCount, 4);

    // 4. Next forceRefresh call through both server.js and api/index.js returns 429 with Retry-After and does not invoke AI
    const { req: rlReq, res: rlRes } = createMockReqRes({
      method: 'POST',
      url: '/api/music/autoplay',
      headers: clientHeaders,
      body: { userId: 'u-cache', seedTitle: 'Starboy', seedArtist: 'The Weeknd', limit: 8, forceRefresh: true },
    });
    await vercelHandler(rlReq, rlRes);
    assert.equal(rlRes.statusCode, 429);
    assert.ok(Number(rlRes.headers['retry-after']) >= 1, '429 must include Retry-After header');
    assert.equal(rlRes.headers['x-dtunes-ai-source'], 'fallback');
    assert.equal(rlRes.headers['x-dtunes-degraded'], 'true');
    assert.equal(rlRes.json.error, 'Too many requests');
    assert.equal(rlRes.json.degraded, true);
    assert.equal(rlRes.json.fallbackReason, 'rate_limited');
    assert.equal(aiFetchCount, 4, '429 must not trigger outbound AI calls');

    // 5. Normal cached request on /api/music/mixes STILL returns HTTP 200 even after quota is exhausted
    const { req: cachedReq, res: cachedRes } = createMockReqRes({
      method: 'POST',
      url: '/api/music/mixes',
      headers: signedInMixHeaders,
      body: { userId: 'u-cache', taste: { artists: [{ name: 'The Weeknd', count: 5 }] } },
    });
    await serverHandler(cachedReq, cachedRes);
    assert.equal(cachedRes.statusCode, 200, 'normal cached mixes request must continue returning HTTP 200');
    assert.equal(aiFetchCount, 4);
  } finally {
    global.fetch = origFetch;
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevSupaUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupaUrl;
    if (prevSupaKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevSupaKey;
    if (prevMax === undefined) delete process.env.AI_CURATION_RATE_LIMIT_MAX;
    else process.env.AI_CURATION_RATE_LIMIT_MAX = prevMax;
    if (prevFrMax === undefined) delete process.env.AI_CURATION_FORCE_REFRESH_MAX;
    else process.env.AI_CURATION_FORCE_REFRESH_MAX = prevFrMax;
    resetCurationRateLimits();
    clearResponseCache();
  }
});

test('end-to-end server.js throttles repeated vibe-mix and forceRefresh mixes/autoplay bursts against local mock servers', async () => {
  let aiHits = 0;
  let saavnHits = 0;

  const E2E_MIXES_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI3Nzc3Nzc3Ny02NjY2LTQ1NTUtODQ0NC0zMzMzMzMzMzMzMzMifQ.sig-e2e';
  const E2E_MIXES_USER = '77777777-6666-4555-8444-333333333333';

  const mockAiServer = http.createServer((req, res) => {
    req.resume();
    if (String(req.url || '').includes('/auth/v1/user')) {
      const auth = req.headers.authorization || '';
      if (auth === `Bearer ${E2E_MIXES_TOKEN}`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: E2E_MIXES_USER }));
      } else {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid token' }));
      }
      return;
    }
    aiHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            title: 'Calm Focus',
            description: 'Steady acoustic focus',
            styleIndex: 1,
            songs: Array.from({ length: 8 }, (_, i) => ({ title: `Mock Track ${i + 1}`, artist: `Mock Artist ${i + 1}` })),
            playlists: [{
              categoryTitle: 'Your Mix',
              title: 'Your Mix',
              description: 'Personal rotation',
              styleIndex: 5,
              songs: Array.from({ length: 5 }, (_, i) => ({ title: `Mock Track ${i + 1}`, artist: `Mock Artist ${i + 1}` })),
            }],
          }),
        },
      }],
    }));
  });

  const mockSaavnServer = http.createServer((req, res) => {
    saavnHits += 1;
    req.resume();
    const id = `mock_${saavnHits}`;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      data: {
        results: Array.from({ length: 4 }, (_, i) => ({
          id: `${id}_${i}`,
          name: `Mock Track ${i + 1}`,
          artists: { primary: [{ name: `Mock Artist ${i + 1}` }] },
          image: [{ quality: '500x500', url: `https://cdn.example.com/art/${i + 1}.jpg` }],
          downloadUrl: [{ quality: '320kbps', url: `https://cdn.example.com/audio/${i + 1}.mp4` }],
          duration: 200,
        })),
      },
    }));
  });

  const aiPort = await listenServer(mockAiServer);
  const saavnPort = await listenServer(mockSaavnServer);

  // Pick a free port for server.js
  const probe = http.createServer();
  const appPort = await listenServer(probe);
  await closeServer(probe);

  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(appPort),
      AI_ENDPOINT: `http://127.0.0.1:${aiPort}/api/chat`,
      JIOSAAVN_API_ENDPOINTS: `http://127.0.0.1:${saavnPort}/api`,
      SUPABASE_URL: `http://127.0.0.1:${aiPort}`,
      SUPABASE_ANON_KEY: 'test-anon-key',
      DTUNES_REQUIRE_AUTH: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    // Wait for server.js to listen
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('server.js startup timeout')), 5000);
      const onData = (buf) => {
        if (String(buf).includes('listening')) {
          clearTimeout(timeout);
          resolve();
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`server.js exited early with code ${code}`));
      });
    });

    const statuses = { vibeMix: [], mixes: [], autoplay: [] };

    // Replay the verification scenario: 8 vibe-mix + 6 mixes(forceRefresh) + 6 autoplay(forceRefresh)
    for (let i = 0; i < 8; i++) {
      const r = await postJson(appPort, '/api/music/vibe-mix', { userId: 'test-user', prompt: 'calm focus', limit: 3 });
      statuses.vibeMix.push(r.status);
    }
    for (let i = 0; i < 6; i++) {
      const m = await postJson(
        appPort,
        '/api/music/mixes',
        { userId: 'test-user', mixKeys: ['your-mix'], limit: 3, forceRefresh: true },
        { authorization: `Bearer ${E2E_MIXES_TOKEN}` }
      );
      statuses.mixes.push(m.status);
      const a = await postJson(appPort, '/api/music/autoplay', { userId: 'test-user', seedTitle: 'Starboy', seedArtist: 'The Weeknd', limit: 3, forceRefresh: true });
      statuses.autoplay.push(a.status);
    }
    assert.ok(statuses.mixes.includes(429), `expected 429 on /api/music/mixes burst, got ${JSON.stringify(statuses.mixes)}`);

    const total429 = [...statuses.vibeMix, ...statuses.mixes, ...statuses.autoplay].filter((s) => s === 429).length;
    assert.ok(total429 > 0, `expected HTTP 429 responses once quota reached, got statuses=${JSON.stringify(statuses)}`);
    assert.ok(
      aiHits <= DEFAULT_RATE_LIMIT_MAX && aiHits <= 1 + DEFAULT_FORCE_REFRESH_MAX,
      `expected bounded outbound AI calls (<= ${1 + DEFAULT_FORCE_REFRESH_MAX}), got ${aiHits}`
    );

    // Also verify distinct uncached vibe-mix prompts hit 429 once general quota is exhausted
    const distinctStatuses = [];
    for (let i = 0; i < DEFAULT_RATE_LIMIT_MAX + 2; i++) {
      const r = await postJson(appPort, '/api/music/vibe-mix', { userId: 'test-user', prompt: `unique mood ${i}`, limit: 3 });
      distinctStatuses.push(r.status);
    }
    assert.ok(distinctStatuses.includes(429), `expected 429 for repeated distinct vibe-mix prompts, got ${JSON.stringify(distinctStatuses)}`);
    assert.ok(aiHits <= DEFAULT_RATE_LIMIT_MAX, `outbound AI calls must never exceed general quota (${DEFAULT_RATE_LIMIT_MAX}), got ${aiHits}`);

    // Cached vibe-mix still returns 200 even after quota is exhausted
    const cachedReplay = await postJson(appPort, '/api/music/vibe-mix', { userId: 'test-user', prompt: 'calm focus', limit: 3 });
    assert.equal(cachedReplay.status, 200);
  } finally {
    child.kill('SIGTERM');
    await Promise.all([closeServer(mockAiServer), closeServer(mockSaavnServer)]);
  }
});

test('server.js keys rate limit by user:<userId> when DTUNES_REQUIRE_AUTH=1 and rate-limits GET /api/music/autoplay', async () => {
  resetCurationRateLimits();
  clearResponseCache();
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevSupaUrl = process.env.SUPABASE_URL;
  const prevMax = process.env.AI_CURATION_RATE_LIMIT_MAX;
  const origFetch = global.fetch;

  let aiCalls = 0;

  try {
    process.env.DTUNES_REQUIRE_AUTH = '1';
    process.env.SUPABASE_URL = 'https://auth-test.supabase.co';
    process.env.AI_CURATION_RATE_LIMIT_MAX = '2';

    global.fetch = async (url, init = {}) => {
      const str = String(url);
      if (str.includes('/auth/v1/user')) {
        const auth = String((init.headers && init.headers.Authorization) || '');
        if (auth.includes('user-token-a')) {
          return { ok: true, status: 200, json: async () => ({ id: 'auth-user-a' }) };
        }
        if (auth.includes('user-token-b')) {
          return { ok: true, status: 200, json: async () => ({ id: 'auth-user-b' }) };
        }
        return { ok: false, status: 401, json: async () => ({}) };
      }
      if (str.includes('ai.d-verse.in')) {
        aiCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  songs: Array.from({ length: 8 }, (_, i) => ({ title: `Track ${i + 1}`, artist: `Artist ${i + 1}` })),
                }),
              },
            }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            results: [{
              id: `s_${Math.random().toString(36).slice(2, 8)}`,
              name: 'Playable',
              artists: { primary: [{ name: 'Artist' }] },
              image: [{ quality: '500x500', url: 'https://cdn.example.com/art/ok.jpg' }],
              downloadUrl: [{ quality: '320kbps', url: 'https://cdn.example.com/audio/ok.mp4' }],
              duration: 200,
            }],
          },
        }),
      };
    };

    const tokenA = 'Bearer eyJhbGciOiJIUzI1NiJ9.user-token-a.sig';
    const tokenB = 'Bearer eyJhbGciOiJIUzI1NiJ9.user-token-b.sig';

    // Same authenticated user across 3 different spoofed IPs on GET /api/music/autoplay
    for (let i = 0; i < 2; i++) {
      const { req, res } = createMockReqRes({
        method: 'GET',
        url: `/api/music/autoplay?seedSongId=seed-${i}&limit=8`,
        headers: { authorization: tokenA, 'x-forwarded-for': `198.51.100.${i + 1}` },
      });
      await serverHandler(req, res);
      assert.equal(res.statusCode, 200);
    }
    assert.equal(aiCalls, 2);

    // 3rd request from same authenticated user with a new IP is still blocked (keyed by user:auth-user-a)
    {
      const { req, res } = createMockReqRes({
        method: 'GET',
        url: '/api/music/autoplay?seedSongId=seed-99&limit=8',
        headers: { authorization: tokenA, 'x-forwarded-for': '198.51.100.99' },
      });
      await serverHandler(req, res);
      assert.equal(res.statusCode, 429);
      assert.ok(Number(res.headers['retry-after']) >= 1);
      assert.equal(aiCalls, 2);
    }

    // Different authenticated user on the SAME IP still has independent quota
    {
      const { req, res } = createMockReqRes({
        method: 'GET',
        url: '/api/music/autoplay?seedSongId=seed-99&limit=8',
        headers: { authorization: tokenB, 'x-forwarded-for': '198.51.100.99' },
      });
      await serverHandler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(aiCalls, 3);
    }
  } finally {
    global.fetch = origFetch;
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevSupaUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupaUrl;
    if (prevMax === undefined) delete process.env.AI_CURATION_RATE_LIMIT_MAX;
    else process.env.AI_CURATION_RATE_LIMIT_MAX = prevMax;
    resetCurationRateLimits();
    clearResponseCache();
  }
});
