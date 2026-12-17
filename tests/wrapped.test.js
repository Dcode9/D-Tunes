const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/js/wrappedEngine.js');

const ROOT = path.resolve(__dirname, '..');

test('Wrapped engine handles empty history safely without NaN or crashes', () => {
  const res = engine.computeWrapped({ year: 2026, history: [], listeningStats: [], listeningDaily: [] });
  assert.equal(res.hasData, false);
  assert.equal(res.totalMinutes, 0);
  assert.equal(res.totalPlays, 0);
  assert.equal(res.uniqueTracks, 0);
  assert.equal(res.uniqueArtists, 0);
  assert.equal(res.topSong, null);
  assert.equal(res.topArtist, null);
  assert.equal(res.monthlyActivity.length, 12);
});

test('Wrapped engine computes top songs, split artists, peak month, streak, and persona accurately', () => {
  const history = [
    { id: 't1', title: 'Midnight Echo', artist: 'Arijit Singh, Pritam', album: 'After Hours', duration: 240, played_at: '2026-10-01T23:10:00.000Z' },
    { id: 't1', title: 'Midnight Echo', artist: 'Arijit Singh, Pritam', album: 'After Hours', duration: 240, played_at: '2026-10-02T23:20:00.000Z' },
    { id: 't1', title: 'Midnight Echo', artist: 'Arijit Singh, Pritam', album: 'After Hours', duration: 240, played_at: '2026-10-03T23:30:00.000Z' },
    { id: 't1', title: 'Midnight Echo', artist: 'Arijit Singh, Pritam', album: 'After Hours', duration: 240, played_at: '2026-10-04T23:40:00.000Z' },
    { id: 't2', title: 'City Rain', artist: 'The Weeknd feat. Daft Punk', album: 'Starboy', duration: 210, played_at: '2026-10-05T23:50:00.000Z' },
    { id: 't2', title: 'City Rain', artist: 'The Weeknd feat. Daft Punk', album: 'Starboy', duration: 210, played_at: '2026-06-12T14:00:00.000Z' },
    // Prior year play should be ignored
    { id: 't99', title: 'Old Track 2025', artist: 'Old Artist', duration: 200, played_at: '2025-12-30T10:00:00.000Z' }
  ];

  const res = engine.computeWrapped({ year: 2026, history, userName: 'Dhairya' });
  assert.equal(res.hasData, true);
  assert.equal(res.totalPlays, 6);
  assert.equal(res.uniqueTracks, 2);
  assert.equal(res.topSong.title, 'Midnight Echo');
  assert.equal(res.topSong.playCount, 4);
  assert.equal(res.topArtist.name, 'Arijit Singh');
  assert.equal(res.topArtist.playCount, 4);
  assert.ok(res.topArtists.some((a) => a.name === 'Pritam'));
  assert.ok(res.topArtists.some((a) => a.name === 'The Weeknd'));
  assert.equal(res.peakMonth.label, 'Oct');
  assert.equal(res.longestStreakDays, 5);
  assert.equal(res.userName, 'Dhairya');
  assert.ok(res.persona && res.persona.title);
});

test('Wrapped engine merges listeningDaily and listeningStats without losing Android plays', () => {
  const res = engine.computeWrapped({
    year: 2026,
    history: [],
    listeningStats: [
      {
        track_id: 's1',
        play_count: 15,
        total_duration_ms: 3600000,
        last_played_at: '2026-11-20T12:00:00Z',
        dtunes_tracks: { id: 's1', title: 'Cloud Anthem', artist: 'Coldplay', duration_ms: 240000 }
      }
    ],
    listeningDaily: [
      { day: '2026-11-18', play_count: 5, total_duration_ms: 1200000 },
      { day: '2026-11-19', play_count: 6, total_duration_ms: 1440000 },
      { day: '2026-11-20', play_count: 4, total_duration_ms: 960000 }
    ]
  });

  assert.equal(res.hasData, true);
  assert.equal(res.totalPlays, 15);
  assert.equal(res.totalMinutes, 60);
  assert.equal(res.topSong.title, 'Cloud Anthem');
  assert.equal(res.longestStreakDays, 3);
  assert.equal(res.peakDay.date, '2026-11-19');
});

test('Wrapped engine sanitizes missing or corrupt durations safely', () => {
  const res = engine.computeWrapped({
    year: 2026,
    history: [
      { id: 'bad1', title: 'No Dur', artist: 'Artist A', duration: 'NaN', played_at: '2026-08-01T10:00:00Z' },
      { id: 'bad2', title: 'Huge Dur', artist: 'Artist A', duration_ms: 99999999999, played_at: '2026-08-02T10:00:00Z' }
    ]
  });
  assert.equal(res.hasData, true);
  assert.ok(Number.isFinite(res.totalMinutes) && res.totalMinutes > 0 && res.totalMinutes < 30);
});

test('Demo Wrapped generates complete 2026 experience with D-Tunes-only branding', () => {
  const demo = engine.buildDemoWrapped(2026);
  assert.equal(demo.isDemo, true);
  assert.equal(demo.hasData, true);
  assert.ok(demo.topSongs.length >= 5);
  assert.ok(demo.topArtists.length >= 5);
  assert.ok(demo.totalMinutes > 100);
  assert.ok(demo.peakMonth);
});

test('Wrapped routes, Home banner, service worker, and D-Tunes-only branding are wired properly', () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(vercel.rewrites.some((r) => r.source === '/wrapped' && r.destination === '/wrapped/index.html'));

  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("'/wrapped': '/wrapped/index.html'"));

  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(swSrc.includes("'/wrapped/index.html'"));
  assert.ok(swSrc.includes("'/src/js/wrappedEngine.js'"));

  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="wrapped-2026-banner"'));
  assert.ok(indexHtml.includes('href="/wrapped"'));

  const dverseSrc = fs.readFileSync(path.join(ROOT, 'src/js/dverseClient.js'), 'utf8');
  assert.ok(dverseSrc.includes('async function fetchWrappedData'));

  const wrappedHtml = fs.readFileSync(path.join(ROOT, 'wrapped/index.html'), 'utf8');
  const wrappedJs = fs.readFileSync(path.join(ROOT, 'src/js/wrapped.js'), 'utf8');
  assert.ok(!/jiosaavn|youtube/i.test(wrappedHtml), 'Wrapped HTML must keep third-party providers hidden');
  assert.ok(!/jiosaavn|youtube/i.test(wrappedJs), 'Wrapped JS must keep third-party providers hidden');
});

const { generateWrappedPersona, resetWrappedPersonaState } = require('../lib/wrappedPersonaService.js');
const { validateWrappedPersonaBody } = require('../lib/apiSecurity.js');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const serverHandler = require('../server.js');
const vercelHandler = require('../api/index.js');

function createMockReqRes({ method = 'POST', url = '/api/music/wrapped-persona', headers = {}, body = undefined, remoteAddress = '127.0.0.1' } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', 'content-type': 'application/json', ...headers };
  req.socket = { remoteAddress };
  if (body !== undefined) req.body = body;
  req.resume = () => {};

  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    json: null,
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    writeHead(status, statusMessage, hdrs) {
      this.statusCode = status;
      const obj = (statusMessage && typeof statusMessage === 'object') ? statusMessage : (hdrs || {});
      for (const [k, v] of Object.entries(obj)) {
        this.headers[String(k).toLowerCase()] = v;
      }
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        this.body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
      try { this.json = this.body ? JSON.parse(this.body) : null; } catch (_) { this.json = null; }
    },
  };
  return { req, res };
}

test('Wrapped LLM persona service returns sanitized custom archetype when AI succeeds', async () => {
  resetWrappedPersonaState();
  const res = await generateWrappedPersona(
    {
      year: 2026,
      totalMinutes: 4200,
      totalPlays: 980,
      uniqueTracks: 190,
      uniqueArtists: 45,
      repeatRatio: 5.1,
      longestStreakDays: 14,
      peakMonth: 'November',
      peakPeriod: 'night',
      topSongs: [{ title: 'Midnight Reverie', artist: 'Arijit Singh', playCount: 68 }],
      topArtists: [{ name: 'Arijit Singh', playCount: 140, sharePct: 32 }]
    },
    {
      callAI: async () => ({
        title: 'Velvet Midnight Architect',
        badge: 'late-night devotee',
        tagline: 'You turned 2 AM replays of Arijit Singh into a whole personal cinema.',
        traits: ['Velvet acoustics', 'Replay loyalist', 'After-hours flow']
      })
    }
  );
  assert.equal(res.source, 'ai');
  assert.equal(res.persona.title, 'Velvet Midnight Architect');
  assert.equal(res.persona.badge, 'LATE-NIGHT DEVOTEE');
  assert.equal(res.persona.traits.length, 3);
  assert.equal(res.persona.aiGenerated, true);
});

test('Wrapped LLM persona service falls back cleanly when AI fails or returns invalid JSON', async () => {
  resetWrappedPersonaState();
  const res = await generateWrappedPersona(
    { year: 2026, totalPlays: 50, peakPeriod: 'night', repeatRatio: 2.0 },
    { callAI: async () => { throw new Error('timeout'); } }
  );
  assert.equal(res.source, 'fallback');
  assert.equal(res.persona.title, 'Midnight Cruiser');
  assert.ok(Array.isArray(res.persona.traits) && res.persona.traits.length === 3);
});

test('validateWrappedPersonaBody sanitizes malformed, oversized, and prototype-polluting inputs', () => {
  const polluted = JSON.parse('{"__proto__":{"polluted":true},"totalPlays":50}');
  const pollutedRes = validateWrappedPersonaBody(polluted);
  assert.equal(pollutedRes.ok, false);
  assert.equal(pollutedRes.value.totalPlays, 0);
  assert.equal(({}).polluted, undefined);

  const oversized = validateWrappedPersonaBody({
    userId: '  user_42  ',
    year: 99999,
    totalMinutes: -10,
    totalPlays: 120,
    repeatRatio: 3.456,
    peakMonth: 'X'.repeat(200),
    peakPeriod: 'night',
    topSongs: Array.from({ length: 20 }, (_, i) => ({
      title: `Song ${i} ${'A'.repeat(200)}`,
      artist: `Artist ${i}`,
      playCount: 5,
    })),
    topArtists: Array.from({ length: 20 }, (_, i) => ({
      name: `Artist ${i} ${'B'.repeat(200)}`,
      playCount: 10,
      sharePct: 150,
    })),
  });
  assert.equal(oversized.ok, true);
  assert.equal(oversized.value.userId, 'user_42');
  assert.equal(oversized.value.year, 2100);
  assert.equal(oversized.value.totalMinutes, 0);
  assert.equal(oversized.value.repeatRatio, 3.46);
  assert.equal(oversized.value.peakMonth.length, 20);
  assert.equal(oversized.value.topSongs.length, 5);
  assert.equal(oversized.value.topSongs[0].title.length, 60);
  assert.equal(oversized.value.topArtists.length, 5);
  assert.equal(oversized.value.topArtists[0].name.length, 50);
  assert.equal(oversized.value.topArtists[0].sharePct, 100);
});

test('Wrapped persona service caches identical normalized summaries and respects TTL', async () => {
  resetWrappedPersonaState();
  let aiCalls = 0;
  let now = 1_000_000;
  const mockAI = async () => {
    aiCalls += 1;
    return {
      title: 'Neon Soundsmith',
      badge: 'SYNTH COLLECTOR',
      tagline: 'You spun electric nocturnal anthems on repeat all season.',
      traits: ['Electric pulse', 'Late-night loop', 'Deep focus'],
    };
  };

  const summary = {
    year: 2026,
    totalPlays: 42,
    peakPeriod: 'night',
    topArtists: [{ name: 'The Weeknd', playCount: 20, sharePct: 48 }],
  };

  const first = await generateWrappedPersona(summary, {
    callAI: mockAI,
    callerKey: 'user:u1',
    now: () => now,
    cacheTtlMs: 5000,
  });
  assert.equal(first.source, 'ai');
  assert.equal(first.cached, undefined);
  assert.equal(aiCalls, 1);

  // Identical summary with extra ignored property should hit cache with 0 new AI calls
  const second = await generateWrappedPersona({ ...summary, extraNoise: 'ignored' }, {
    callAI: mockAI,
    callerKey: 'user:u1',
    now: () => now + 1000,
    cacheTtlMs: 5000,
  });
  assert.equal(second.source, 'ai');
  assert.equal(second.cached, true);
  assert.equal(second.persona.title, 'Neon Soundsmith');
  assert.equal(aiCalls, 1);

  // After TTL expires, AI is invoked again
  now += 6000;
  const third = await generateWrappedPersona(summary, {
    callAI: mockAI,
    callerKey: 'user:u1',
    now: () => now,
    cacheTtlMs: 5000,
  });
  assert.equal(third.source, 'ai');
  assert.equal(third.cached, undefined);
  assert.equal(aiCalls, 2);
});

test('Wrapped persona service enforces per-caller rate limits and degrades cleanly to fallback', async () => {
  resetWrappedPersonaState();
  let aiCalls = 0;
  let now = 2_000_000;
  const mockAI = async () => {
    aiCalls += 1;
    return {
      title: `Archetype ${aiCalls}`,
      badge: 'CUSTOM EDITION',
      tagline: 'Your year in sound balanced late-night grooves with bold discoveries.',
      traits: ['Curated flow', 'Always listening', 'Sharp taste'],
    };
  };

  const opts = {
    callAI: mockAI,
    callerKey: 'ip:10.0.0.1',
    now: () => now,
    rateLimitMax: 2,
    rateLimitWindowMs: 60_000,
  };

  const r1 = await generateWrappedPersona({ totalPlays: 10, peakPeriod: 'night' }, opts);
  const r2 = await generateWrappedPersona({ totalPlays: 11, peakPeriod: 'night' }, opts);
  const r3 = await generateWrappedPersona({ totalPlays: 12, peakPeriod: 'night' }, opts);

  assert.equal(r1.source, 'ai');
  assert.equal(r2.source, 'ai');
  assert.equal(r3.source, 'fallback');
  assert.equal(r3.rateLimited, true);
  assert.equal(r3.persona.title, 'Midnight Cruiser');
  assert.equal(aiCalls, 2);

  // Different caller has independent quota
  const otherCaller = await generateWrappedPersona(
    { totalPlays: 12, peakPeriod: 'night' },
    { ...opts, callerKey: 'ip:10.0.0.2' }
  );
  assert.equal(otherCaller.source, 'ai');
  assert.equal(aiCalls, 3);

  // Window resets after rateLimitWindowMs
  now += 61_000;
  const afterWindow = await generateWrappedPersona({ totalPlays: 13, peakPeriod: 'night' }, opts);
  assert.equal(afterWindow.source, 'ai');
  assert.equal(aiCalls, 4);
});

test('POST /api/music/wrapped-persona enforces auth when DTUNES_REQUIRE_AUTH=1, caches repeats, and throttles bursts', async () => {
  resetWrappedPersonaState();
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevEndpoint = process.env.AI_ENDPOINT;

  let stubAiCalls = 0;
  const stubAiServer = http.createServer((req, res) => {
    stubAiCalls += 1;
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              title: 'Midnight Vinyl Curator',
              badge: 'STUDIO EDITION',
              tagline: 'You turned every late evening into an intentional listening ritual.',
              traits: ['Warm timbre', 'Deep replay', 'After-hours'],
            }),
          },
        }],
      }));
    });
  });

  await new Promise((resolve) => stubAiServer.listen(0, '127.0.0.1', resolve));
  const aiPort = stubAiServer.address().port;

  try {
    process.env.AI_ENDPOINT = `http://127.0.0.1:${aiPort}/api/chat`;

    // 1. DTUNES_REQUIRE_AUTH=1 without Bearer token -> 401 and 0 AI calls (server.js & api/index.js)
    process.env.DTUNES_REQUIRE_AUTH = '1';
    const { req: req401, res: res401 } = createMockReqRes({
      body: { totalPlays: 10, topArtists: [{ name: 'Test Artist', playCount: 10 }] },
    });
    await serverHandler(req401, res401);
    assert.equal(res401.statusCode, 401);
    assert.deepEqual(res401.json, { error: 'Unauthorized' });
    assert.equal(res401.headers['cache-control'], 'no-store, private');
    assert.equal(stubAiCalls, 0);

    const { req: req401Vercel, res: res401Vercel } = createMockReqRes({
      body: { totalPlays: 10, topArtists: [{ name: 'Test Artist', playCount: 10 }] },
    });
    await vercelHandler(req401Vercel, res401Vercel);
    assert.equal(res401Vercel.statusCode, 401);
    assert.deepEqual(res401Vercel.json, { error: 'Unauthorized' });
    assert.equal(stubAiCalls, 0);

    // 2. Anonymous mode (DTUNES_REQUIRE_AUTH unset): first request calls AI, repeated identical summary hits cache
    delete process.env.DTUNES_REQUIRE_AUTH;
    const payload = { totalPlays: 25, peakPeriod: 'night', topArtists: [{ name: 'Test Artist', playCount: 25 }] };
    const { req: reqOk1, res: resOk1 } = createMockReqRes({ body: payload, remoteAddress: '203.0.113.10' });
    await serverHandler(reqOk1, resOk1);
    assert.equal(resOk1.statusCode, 200);
    assert.equal(resOk1.json.source, 'ai');
    assert.equal(resOk1.json.persona.title, 'Midnight Vinyl Curator');
    assert.equal(stubAiCalls, 1);

    const { req: reqOk2, res: resOk2 } = createMockReqRes({ body: payload, remoteAddress: '203.0.113.10' });
    await serverHandler(reqOk2, resOk2);
    assert.equal(resOk2.statusCode, 200);
    assert.equal(resOk2.json.source, 'ai');
    assert.equal(resOk2.json.cached, true);
    assert.equal(stubAiCalls, 1);

    // 3. Burst of distinct uncached summaries from same IP triggers HTTP 429 (even if userId and X-Forwarded-For are rotated)
    for (let i = 1; i <= 4; i++) {
      const { req: r, res: s } = createMockReqRes({
        body: { userId: `spoof-${i}`, totalPlays: 100 + i, peakPeriod: 'night' },
        headers: { 'x-forwarded-for': `198.51.100.${i}` },
        remoteAddress: '203.0.113.10',
      });
      await serverHandler(r, s);
      assert.equal(s.statusCode, 200);
    }
    assert.equal(stubAiCalls, 5);

    const { req: req429, res: res429 } = createMockReqRes({
      body: { userId: 'spoof-6', totalPlays: 200, peakPeriod: 'night' },
      headers: { 'x-forwarded-for': '198.51.100.99' },
      remoteAddress: '203.0.113.10',
    });
    await serverHandler(req429, res429);
    assert.equal(res429.statusCode, 429);
    assert.equal(res429.json.error, 'Too many requests');
    assert.equal(res429.json.source, 'fallback');
    assert.ok(res429.json.persona && res429.json.persona.title);
    assert.equal(stubAiCalls, 5);
  } finally {
    await new Promise((resolve) => stubAiServer.close(resolve));
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevEndpoint === undefined) delete process.env.AI_ENDPOINT;
    else process.env.AI_ENDPOINT = prevEndpoint;
    resetWrappedPersonaState();
  }
});

test('Server exposes /api/music/wrapped-persona and wrapped.js prefetches it with Bearer auth when signed in', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("'/api/music/wrapped-persona'"));
  const wrappedJs = fs.readFileSync(path.join(ROOT, 'src/js/wrapped.js'), 'utf8');
  assert.ok(wrappedJs.includes('prefetchAiPersona'));
  assert.ok(wrappedJs.includes('/api/music/wrapped-persona'));
  assert.ok(wrappedJs.includes('Bearer ${token.trim()}'));
});
