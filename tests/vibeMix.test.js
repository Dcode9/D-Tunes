'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const { validateVibeMixBody } = require('../lib/apiSecurity');
const { buildVibeMix } = require('../lib/recommendationRoutes');
const serverHandler = require('../server');
const vercelHandler = require('../api/index');

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Track ${index}`;
  const artist = overrides.artist || `Artist ${index}`;
  return {
    saavn_id: overrides.saavn_id || overrides.id || `s${index}`,
    id: overrides.id || overrides.saavn_id || `s${index}`,
    title,
    name: title,
    primary_artists: artist,
    artist,
    album: overrides.album || `Album ${index}`,
    language: overrides.language || 'English',
    duration: 190 + index,
    url: overrides.url !== undefined ? overrides.url : `https://cdn.example.com/audio/${index}.mp3`,
    img: overrides.img !== undefined ? overrides.img : `https://cdn.example.com/art/${index}.jpg`,
  };
}

const CATALOG = Array.from({ length: 40 }, (_, i) => makeSong(i + 1));

function createFakeSaavn(overrides = {}) {
  return {
    getSong: async () => CATALOG[0],
    getSongSuggestions: async (_id, limit = 10) => CATALOG.slice(0, limit),
    getArtistTopSongs: async (_artist, limit = 10) => CATALOG.slice(5, 5 + limit),
    searchSongs: async (query, limit = 3) => {
      const match = String(query).match(/Track\s+(\d+)/i);
      if (match) {
        const idx = Number(match[1]);
        return [makeSong(idx)];
      }
      return CATALOG.slice(10, 10 + limit);
    },
    getTrending: async (limit = 10) => CATALOG.slice(20, 20 + limit),
    ...overrides,
  };
}

function createMockReqRes({ method = 'POST', url = '/api/music/vibe-mix', headers = {}, body = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', 'content-type': 'application/json', ...headers };
  req.body = body;
  req.resume = () => {};

  const response = {
    statusCode: 200,
    headers: {},
    rawChunks: [],
    setHeader(key, value) {
      this.headers[String(key).toLowerCase()] = value;
    },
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
      try {
        this.json = this.bodyText ? JSON.parse(this.bodyText) : null;
      } catch {
        this.json = null;
      }
    },
  };

  return { req, res: response };
}

test('validateVibeMixBody sanitizes fields, clamps limit to 8-10, and rejects unsafe bodies', () => {
  for (const bad of [null, undefined, 'str', 123, []]) {
    const res = validateVibeMixBody(bad);
    assert.equal(res.ok, false);
    assert.equal(res.value.limit, 10);
    assert.equal(res.value.isTimeCapsule, false);
    assert.equal(res.value.infuseTaste, true);
  }

  const polluted = JSON.parse('{"__proto__":{"polluted":true},"prompt":"chill"}');
  assert.equal(validateVibeMixBody(polluted).ok, false);
  assert.equal({}.polluted, undefined);

  const low = validateVibeMixBody({ prompt: '  midnight lo-fi  ', limit: 3, isTimeCapsule: true, infuseTaste: false });
  assert.equal(low.ok, true);
  assert.equal(low.value.prompt, 'midnight lo-fi');
  assert.equal(low.value.limit, 8);
  assert.equal(low.value.isTimeCapsule, true);
  assert.equal(low.value.infuseTaste, false);

  const high = validateVibeMixBody({
    userId: 'user-42',
    prompt: 'a'.repeat(500),
    limit: 99,
    dislikedSongIds: ['s1', 's1', 42, 's2'],
    negativeTitles: ['Bad Song', null, 'Bad Song'],
  });
  assert.equal(high.ok, true);
  assert.equal(high.value.userId, 'user-42');
  assert.equal(high.value.prompt.length, 256);
  assert.equal(high.value.limit, 10);
  assert.deepEqual(high.value.dislikedSongIds, ['s1', 's2']);
  assert.deepEqual(high.value.negativeTitles, ['Bad Song']);
});

test('buildVibeMix curates 8-10 playable tracks in parallel and drops unplayable results', async () => {
  const aiPairs = Array.from({ length: 12 }, (_, i) => ({
    title: `Track ${i + 1}`,
    artist: `Artist ${i + 1}`,
  }));

  let inFlight = 0;
  let maxInFlight = 0;
  const fakeSaavn = createFakeSaavn({
    searchSongs: async (query) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight -= 1;
      const match = String(query).match(/Track\s+(\d+)/i);
      const idx = match ? Number(match[1]) : 1;
      if (idx === 1) return [makeSong(1, { url: '' })]; // missing audio URL
      if (idx === 2) return [makeSong(2, { img: 'DTunes.svg' })]; // invalid placeholder artwork
      return [makeSong(idx)];
    },
  });

  const result = await buildVibeMix(
    { userId: 'u1', prompt: 'Late night rain drive', limit: 10 },
    {
      saavn: fakeSaavn,
      callAI: async () => ({
        title: 'Midnight Rain',
        description: 'Warm nocturnal synths for rain-soaked streets.',
        styleIndex: 3,
        songs: aiPairs,
      }),
      getRecommendations: async () => CATALOG.slice(15, 30),
      store: {
        getTasteProfile: () => ({ artist_scores_json: { 'Arijit Singh': 10 }, language_scores_json: { Hindi: 8 } }),
        getMixFeedback: async () => [],
      },
    }
  );

  assert.equal(result.title, 'Midnight Rain');
  assert.equal(result.styleIndex, 3);
  assert.ok(result.songs.length >= 8 && result.songs.length <= 10, `expected 8-10 tracks, got ${result.songs.length}`);
  assert.ok(maxInFlight > 1, `expected parallel hydration, maxInFlight=${maxInFlight}`);
  for (const song of result.songs) {
    assert.notEqual(song.id, 's1', 'track with empty url must be filtered');
    assert.notEqual(song.id, 's2', 'track with DTunes.svg artwork must be filtered');
    assert.match(song.url, /^https?:\/\//i);
    assert.match(song.img, /^https?:\/\//i);
    assert.equal(song.saavn_id, song.id);
    assert.equal(song.artwork_url, song.img);
    assert.equal(song.play_url, song.url);
  }
});

test('buildVibeMix excludes disliked IDs, negative titles, fuzzy variants, and mix feedback keywords', async () => {
  const aiPairs = [
    { title: 'Blocked Song (Official Video)', artist: 'Artist X' },
    { title: 'Blocked Song - Slowed + Reverb', artist: 'Artist X' },
    { title: 'Disliked By Id', artist: 'Artist Y' },
    { title: 'Sad Melody', artist: 'Artist Z' },
    { title: 'Duplicate Hit', artist: 'Artist D' },
    { title: 'Duplicate Hit (Deluxe Edition)', artist: 'Artist D' },
    ...Array.from({ length: 10 }, (_, i) => ({ title: `Clean Track ${i + 1}`, artist: `Clean Artist ${i + 1}` })),
  ];

  const fakeSaavn = createFakeSaavn({
    searchSongs: async (query) => {
      if (query.includes('Blocked Song (Official Video)')) {
        return [makeSong(101, { id: 'b1', title: 'Blocked Song (Official Video)', artist: 'Artist X' })];
      }
      if (query.includes('Blocked Song - Slowed')) {
        return [makeSong(102, { id: 'b2', title: 'Blocked Song - Slowed + Reverb', artist: 'Artist X' })];
      }
      if (query.includes('Disliked By Id')) {
        return [makeSong(103, { id: 'disliked-99', title: 'Disliked By Id', artist: 'Artist Y' })];
      }
      if (query.includes('Sad Melody')) {
        return [makeSong(104, { id: 'sad-1', title: 'Sad Melody', artist: 'Artist Z' })];
      }
      if (query.includes('Duplicate Hit (Deluxe')) {
        return [makeSong(105, { id: 'dup-2', title: 'Duplicate Hit (Deluxe Edition)', artist: 'Artist D' })];
      }
      if (query.includes('Duplicate Hit')) {
        return [makeSong(106, { id: 'dup-1', title: 'Duplicate Hit', artist: 'Artist D' })];
      }
      const match = query.match(/Clean Track\s+(\d+)/i);
      const idx = match ? Number(match[1]) : 1;
      return [makeSong(200 + idx, { id: `clean-${idx}`, title: `Clean Track ${idx}`, artist: `Clean Artist ${idx}` })];
    },
  });

  const result = await buildVibeMix(
    {
      userId: 'u2',
      prompt: 'Focus flow',
      limit: 10,
      dislikedSongIds: ['disliked-99'],
      negativeTitles: ['Blocked Song'],
    },
    {
      saavn: fakeSaavn,
      callAI: async () => ({ title: 'Clean Focus', description: 'Steady beats.', styleIndex: 1, songs: aiPairs }),
      getRecommendations: async () => CATALOG.slice(0, 20),
      store: {
        getMixFeedback: async () => [
          { mix_key: 'chill-vibes', is_liked: false, reason: 'too sad', created_at: '2026-06-01T00:00:00Z' },
        ],
      },
    }
  );

  const ids = result.songs.map((s) => s.id);
  const titles = result.songs.map((s) => s.title.toLowerCase());
  assert.ok(!ids.includes('disliked-99'), 'disliked ID must be excluded');
  assert.ok(!ids.includes('b1') && !ids.includes('b2'), 'negative title and its fuzzy variants must be excluded');
  assert.ok(!ids.includes('sad-1'), 'mix feedback avoided keyword must be excluded');
  assert.equal(
    titles.filter((t) => t.startsWith('duplicate hit')).length,
    1,
    'fuzzy duplicate variant must be deduplicated'
  );
  assert.equal(result.songs.length, 10);
});

test('buildVibeMix falls back to getRecommendations when callAI fails and never returns static pop tracks', async () => {
  let recCalled = false;
  const adaptiveSongs = Array.from({ length: 14 }, (_, i) =>
    makeSong(300 + i, { id: `adapt-${i}`, title: `Adaptive Gem ${i + 1}`, artist: `Indie Artist ${i + 1}` })
  );

  const result = await buildVibeMix(
    { userId: 'u3', prompt: 'Rainy acoustic coffeehouse', limit: 9, dislikedSongIds: ['adapt-0'] },
    {
      saavn: createFakeSaavn(),
      callAI: async () => { throw new Error('AI provider timeout'); },
      getRecommendations: async () => {
        recCalled = true;
        return adaptiveSongs;
      },
      store: { getMixFeedback: async () => [] },
    }
  );

  assert.equal(recCalled, true, 'must backfill from getRecommendations on AI failure');
  assert.equal(result.songs.length, 9);
  assert.ok(result.songs.every((s) => s.id !== 'adapt-0'), 'disliked song excluded in fallback');
  assert.ok(result.songs.every((s) => s.title.startsWith('Adaptive Gem')), 'returns adaptive engine tracks');
  const staticTitles = new Set(['blinding lights', 'starboy', 'levitating', 'get lucky', 'cruel summer', 'midnight city']);
  assert.ok(result.songs.every((s) => !staticTitles.has(s.title.toLowerCase())), 'never returns static 6-song pop fallback');
});

test('buildVibeMix Time Capsule blends older listening history and server taste profile with artist variety', async () => {
  let capturedPrompt = '';
  const history = Array.from({ length: 16 }, (_, i) => ({
    title: `History Song ${i + 1}`,
    artist: `Past Artist ${i + 1}`,
  }));

  const aiPairs = [
    { title: 'Track 1', artist: 'Repeat Artist' },
    { title: 'Track 2', artist: 'Repeat Artist' },
    { title: 'Track 3', artist: 'Repeat Artist' },
    ...Array.from({ length: 8 }, (_, i) => ({ title: `Track ${i + 4}`, artist: `Artist ${i + 4}` })),
  ];

  const fakeSaavn = createFakeSaavn({
    searchSongs: async (query) => {
      const m = query.match(/Track\s+(\d+)/i);
      const idx = m ? Number(m[1]) : 1;
      const artist = idx <= 3 ? 'Repeat Artist' : `Artist ${idx}`;
      return [makeSong(idx, { artist })];
    },
  });

  const result = await buildVibeMix(
    {
      userId: 'u4',
      prompt: 'Musical Time Capsule',
      isTimeCapsule: true,
      infuseTaste: true,
      limit: 8,
      taste: { history },
    },
    {
      saavn: fakeSaavn,
      callAI: async (prompt) => {
        capturedPrompt = prompt;
        return { title: 'Echoes of Yesterday', description: 'Your nostalgic rewind.', styleIndex: 4, songs: aiPairs };
      },
      getRecommendations: async () => CATALOG.slice(20, 35),
      store: {
        getTasteProfile: () => ({ artist_scores_json: { 'Prateek Kuhad': 12 }, language_scores_json: { Hindi: 5 } }),
        getMixFeedback: async () => [],
      },
    }
  );

  assert.match(capturedPrompt, /Time Capsule/i);
  assert.match(capturedPrompt, /Prateek Kuhad/);
  assert.match(capturedPrompt, /History Song 11/, 'should include older listening history slice');
  assert.equal(result.songs.length, 8);
  const repeatCount = result.songs.filter((s) => s.artist === 'Repeat Artist').length;
  assert.ok(repeatCount <= 2, `expected at most 2 tracks per artist, got ${repeatCount}`);
});

test('POST /api/music/vibe-mix works through server.js and api/index.js with private no-store headers and auth check', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  try {
    delete process.env.DTUNES_REQUIRE_AUTH;

    const { req: req1, res: res1 } = createMockReqRes({
      method: 'POST',
      url: '/api/music/vibe-mix',
      body: JSON.parse('{"__proto__":{"polluted":true}}'),
    });
    await serverHandler(req1, res1);
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.headers['cache-control'], 'no-store, private');
    assert.ok(Array.isArray(res1.json.songs));

    const { req: req2, res: res2 } = createMockReqRes({
      method: 'POST',
      url: '/api/music/vibe-mix',
      body: JSON.parse('{"__proto__":{"polluted":true}}'),
    });
    await vercelHandler(req2, res2);
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.headers['cache-control'], 'no-store, private');
    assert.ok(Array.isArray(res2.json.songs));

    process.env.DTUNES_REQUIRE_AUTH = '1';
    const { req: req3, res: res3 } = createMockReqRes({
      method: 'POST',
      url: '/api/music/vibe-mix',
      body: { prompt: 'chill' },
    });
    await serverHandler(req3, res3);
    assert.equal(res3.statusCode, 401);
    assert.equal(res3.headers['cache-control'], 'no-store, private');
  } finally {
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
  }
});

test('client ai.js fetchServerVibeMix / generateVibeMix prefers server, checks offline, and filters local fallback', async () => {
  const aiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai.js'), 'utf8');

  function loadAi({ fetchImpl, online = true, dislikedSongs = [], playHistory = [] } = {}) {
    const sandboxWindow = {};
    const ls = new Map();
    const sandbox = {
      window: sandboxWindow,
      state: {
        dislikedSongs,
        playHistory,
        likedIds: [],
        artistPlayCounts: { 'Artist 1': 5 },
        queue: [],
      },
      localStorage: {
        getItem: (k) => (ls.has(k) ? ls.get(k) : null),
        setItem: (k, v) => ls.set(k, String(v)),
        removeItem: (k) => ls.delete(k),
      },
      navigator: { onLine: online },
      fetch: fetchImpl,
      console: { warn() {}, log() {}, error() {} },
      crypto: { randomUUID: () => 'test-uuid' },
      AbortController,
      setTimeout,
      clearTimeout,
      JSON,
      Math,
      Date,
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(aiSource, sandbox, { filename: 'src/js/ai.js' });
    return { ai: sandboxWindow.ai, window: sandboxWindow };
  }

  // 1. Server-first happy path
  const calls = [];
  const serverSongs = Array.from({ length: 8 }, (_, i) => makeSong(i + 1));
  const { ai: aiOk } = loadAi({
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        json: async () => ({
          title: 'Server Velvet',
          description: 'Server curated',
          styleIndex: 2,
          songs: serverSongs,
        }),
      };
    },
    dislikedSongs: [{ id: 'bad-1', name: 'Nope Song', artist: 'Bad Artist' }],
  });

  const generated = await aiOk.generateVibeMix('midnight jazz', { infuseTaste: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/music/vibe-mix');
  assert.equal(calls[0].body.prompt, 'midnight jazz');
  assert.deepEqual(calls[0].body.dislikedSongIds, ['bad-1']);
  assert.deepEqual(calls[0].body.negativeTitles, ['Nope Song']);
  assert.equal(generated.title, 'Server Velvet');
  assert.equal(generated.hydrated, true);
  assert.equal(generated.songs.length, 8);

  // 2. Offline error check
  const { ai: aiOffline } = loadAi({ online: false, fetchImpl: async () => { throw new Error('should not fetch'); } });
  await assert.rejects(() => aiOffline.generateVibeMix('chill'), /Offline/i);

  // 3. Filtered local fallback when backend is unreachable
  const { ai: aiFallback } = loadAi({
    fetchImpl: async () => { throw new Error('network down'); },
    dislikedSongs: [{ id: 'x1', name: 'Blinding Lights', artist: 'The Weeknd' }],
  });
  const localMix = await aiFallback.generateVibeMix('chill');
  assert.ok(localMix.songs.length > 0);
  assert.ok(
    localMix.songs.every((s) => !String(s.title || s.name).toLowerCase().includes('blinding lights')),
    'local fallback must filter out disliked songs'
  );
});

test('submitVibeMix saves pre-hydrated server tracks directly with zero client JioSaavn searches', async () => {
  const uiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ui.js'), 'utf8');
  const start = uiSource.indexOf('submitVibeMix: async () => {');
  const end = uiSource.indexOf('initPlaylistCoverControls: () => {', start);
  assert.ok(start > 0 && end > start, 'submitVibeMix block must exist in src/js/ui.js');

  const snippet = uiSource.slice(start, end).trim().replace(/,\s*$/, '');
  const searchCalls = [];
  const serverTracks = Array.from({ length: 8 }, (_, i) => makeSong(i + 1));

  const elements = {
    'vibe-input': { value: 'Neon Highway' },
    'vibe-infuse-taste': { checked: true },
    'vibe-loading-status': { classList: { add() {}, remove() {} } },
    'vibe-loading-text': { textContent: '' },
    'btn-create-vibe-mix': { disabled: false, classList: { add() {}, remove() {} } },
  };

  const savedPlaylists = {};
  const state = {
    playlists: savedPlaylists,
    playlistStyles: {},
    dislikedSongs: [],
  };

  const sandboxWindow = {
    ai: {
      generateVibeMix: async () => ({
        title: 'Neon Highway',
        description: 'Synthwave cruise',
        styleIndex: 4,
        songs: serverTracks,
        hydrated: true,
      }),
    },
    jiosaavnAPI: {
      searchSongs: async (q) => {
        searchCalls.push(q);
        return [];
      },
    },
    aiHome: {
      searchTrackData: async (t, a) => {
        searchCalls.push(`${t} ${a}`);
        return null;
      },
    },
  };

  const sandbox = {
    window: sandboxWindow,
    document: { getElementById: (id) => elements[id] || null },
    localStorage: { setItem() {}, getItem() { return null; } },
    state,
    FALLBACK_ART: 'DTunes.svg',
    ui: {
      renderPlaylists() {},
      toggleVibeMixModal() {},
      showToast() {},
      openPlaylist() {},
    },
    console: { error() {}, warn() {}, log() {} },
  };
  vm.createContext(sandbox);
  const obj = vm.runInContext(`({ ${snippet} })`, sandbox);

  await obj.submitVibeMix();

  assert.equal(searchCalls.length, 0, 'submitVibeMix must perform zero client JioSaavn searches for pre-hydrated server tracks');
  assert.ok(Array.isArray(savedPlaylists['Neon Highway']), 'playlist must be saved');
  assert.equal(savedPlaylists['Neon Highway'].length, 8);
});

test('buildVibeMix runs getMixFeedbackExclusions and recommendationDeps concurrently', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let tasteDataStarted = false;
  let releaseFeedback = null;
  const feedbackGate = new Promise((resolve) => { releaseFeedback = resolve; });

  const result = await buildVibeMix(
    { userId: 'u-parallel', prompt: 'Sunny drive', limit: 8 },
    {
      saavn: createFakeSaavn(),
      callAI: async () => ({
        title: 'Sunny Drive',
        description: 'Bright upbeat tracks.',
        styleIndex: 1,
        songs: Array.from({ length: 8 }, (_, i) => ({ title: `Track ${i + 1}`, artist: `Artist ${i + 1}` })),
      }),
      getRecommendations: async () => CATALOG.slice(0, 16),
      store: {
        getMixFeedback: async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          // Wait until getRecommendationTasteData has started (proves concurrent invocation)
          await Promise.race([feedbackGate, new Promise((r) => setTimeout(r, 150))]);
          inFlight -= 1;
          return [];
        },
        getRecommendationTasteData: async () => {
          tasteDataStarted = true;
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          if (releaseFeedback) releaseFeedback();
          await new Promise((r) => setTimeout(r, 20));
          inFlight -= 1;
          return {
            profile: { artist_scores_json: { 'Artist 1': 5 }, language_scores_json: { English: 5 } },
            recentEvents: [],
            userSongScores: [],
          };
        },
      },
    }
  );

  assert.equal(tasteDataStarted, true);
  assert.equal(maxInFlight, 2, `expected getMixFeedback and getRecommendationTasteData to overlap (maxInFlight=${maxInFlight})`);
  assert.equal(result.songs.length, 8);
});

test('buildVibeMix passes per-route AI budget under 5000ms and completes fallback within 6000ms on stalled AI', async () => {
  const { callAI } = require('../lib/aiClient');
  let capturedOptions = null;
  let fetchCalls = 0;
  const origFetch = global.fetch;

  global.fetch = async (_url, init) => {
    fetchCalls += 1;
    return new Promise((_resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 30000);
      if (init && init.signal) {
        init.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          const err = new Error('The operation was aborted due to timeout');
          err.name = 'TimeoutError';
          reject(err);
        }, { once: true });
      }
    });
  };

  try {
    const startedAt = Date.now();
    const result = await buildVibeMix(
      { userId: 'u-stalled', prompt: 'Late night chill', limit: 8 },
      {
        saavn: createFakeSaavn(),
        callAI: (prompt, systemPrompt, options) => {
          capturedOptions = options;
          return callAI(prompt, systemPrompt, options);
        },
        getRecommendations: async () => CATALOG.slice(0, 16),
        store: { getMixFeedback: async () => [] },
      }
    );
    const elapsedMs = Date.now() - startedAt;

    assert.ok(capturedOptions && capturedOptions.timeoutMs > 0 && capturedOptions.timeoutMs < 5000,
      `expected timeoutMs < 5000, got ${capturedOptions?.timeoutMs}`);
    assert.equal(capturedOptions.retries, 0, 'expected retries: 0 for Vibe Mix route');
    assert.equal(fetchCalls, 1, 'stalled AI must not be retried on Vibe Mix route');
    assert.ok(elapsedMs < 6000, `expected degraded fallback under 6000ms, took ${elapsedMs}ms`);
    assert.equal(result.songs.length, 8);
  } finally {
    global.fetch = origFetch;
  }
});

test('client ai.js skips direct callLLM retries when /api/music/vibe-mix aborts on timeout', async () => {
  const aiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai.js'), 'utf8');
  const requestedUrls = [];
  const sandboxWindow = {};
  const ls = new Map();

  const sandbox = {
    window: sandboxWindow,
    state: {
      dislikedSongs: [{ id: 'd1', name: 'Blinding Lights', artist: 'The Weeknd' }],
      playHistory: [makeSong(11), makeSong(12)],
      likedIds: [],
      artistPlayCounts: {},
      queue: [],
    },
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: (k) => ls.delete(k),
    },
    navigator: { onLine: true },
    fetch: async (url) => {
      requestedUrls.push(String(url));
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    },
    console: { warn() {}, log() {}, error() {} },
    crypto: { randomUUID: () => 'test-uuid' },
    AbortController,
    setTimeout,
    clearTimeout,
    JSON,
    Math,
    Date,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(aiSource, sandbox, { filename: 'src/js/ai.js' });

  const startedAt = Date.now();
  const mix = await sandboxWindow.ai.generateVibeMix('midnight focus');
  const elapsedMs = Date.now() - startedAt;

  assert.equal(sandboxWindow.ai.didServerRequestTimeout('/api/music/vibe-mix'), true);
  assert.deepEqual(requestedUrls, ['/api/music/vibe-mix'], 'must not call https://ai.d-verse.in/api/chat after server timeout');
  assert.ok(elapsedMs < 500, `must return immediately without 20.4s LLM retries, took ${elapsedMs}ms`);
  assert.ok(mix.songs.length > 0, 'should fall back to local filtered tracks');
  assert.ok(mix.songs.every((s) => !String(s.title || s.name).toLowerCase().includes('blinding lights')));
});

test('submitVibeMix fallback hydrates with bounded concurrency of 6 while preserving order, dedup, and dislike filtering', async () => {
  const uiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ui.js'), 'utf8');
  const start = uiSource.indexOf('submitVibeMix: async () => {');
  const end = uiSource.indexOf('initPlaylistCoverControls: () => {', start);
  const snippet = uiSource.slice(start, end).trim().replace(/,\s*$/, '');

  const unhydratedSongs = [
    ...Array.from({ length: 10 }, (_, i) => ({ title: `Fallback ${i + 1}`, artist: `Artist ${i + 1}` })),
    { title: 'Fallback 2', artist: 'Artist 2' }, // duplicate to test dedup
    { title: 'Blocked Song', artist: 'Bad Artist' }, // disliked to test filtering
  ];

  let inFlight = 0;
  let maxInFlight = 0;
  const elements = {
    'vibe-input': { value: 'Rainy Afternoon' },
    'vibe-infuse-taste': { checked: true },
    'vibe-loading-status': { classList: { add() {}, remove() {} } },
    'vibe-loading-text': { textContent: '' },
    'btn-create-vibe-mix': { disabled: false, classList: { add() {}, remove() {} } },
  };
  const savedPlaylists = {};
  const state = {
    playlists: savedPlaylists,
    playlistStyles: {},
    dislikedSongs: [{ id: 'bad-track', name: 'Blocked Song', artist: 'Bad Artist' }],
  };

  const sandboxWindow = {
    ai: {
      generateVibeMix: async () => ({
        title: 'Rainy Afternoon',
        description: 'Fallback tracks',
        styleIndex: 1,
        songs: unhydratedSongs,
      }),
    },
    aiHome: {
      searchTrackData: async (title, artist) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        // Stagger latency (later tracks resolve faster) to verify original order is preserved
        const match = String(title).match(/Fallback\s+(\d+)/);
        const idx = match ? Number(match[1]) : 99;
        await new Promise((r) => setTimeout(r, 35 - Math.min(idx, 10) * 2));
        inFlight -= 1;
        if (title === 'Blocked Song') {
          return makeSong(999, { id: 'bad-track', title: 'Blocked Song', artist });
        }
        return makeSong(idx, { id: `fb-${idx}`, title, artist });
      },
    },
  };

  const sandbox = {
    window: sandboxWindow,
    document: { getElementById: (id) => elements[id] || null },
    localStorage: { setItem() {}, getItem() { return null; } },
    state,
    FALLBACK_ART: 'DTunes.svg',
    ui: {
      renderPlaylists() {},
      toggleVibeMixModal() {},
      showToast() {},
      openPlaylist() {},
    },
    console: { error() {}, warn() {}, log() {} },
  };
  vm.createContext(sandbox);
  const obj = vm.runInContext(`({ ${snippet} })`, sandbox);

  await obj.submitVibeMix();

  assert.equal(maxInFlight, 6, `expected bounded concurrency of 6, got ${maxInFlight}`);
  const saved = savedPlaylists['Rainy Afternoon'];
  assert.ok(Array.isArray(saved), 'playlist must be saved');
  assert.deepEqual(
    Array.from(saved, (s) => s.id),
    Array.from({ length: 10 }, (_, i) => `fb-${i + 1}`),
    'must preserve exact track order, deduplicate duplicates, and filter disliked tracks'
  );
});
