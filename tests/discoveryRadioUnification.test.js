'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const { validateRecommendationsBody } = require('../lib/apiSecurity');
const { scoreCandidate, getRecommendations, PLAYLIST_TYPES } = require('../lib/recommendationEngine');
const { buildRecommendations, clearResponseCache } = require('../lib/recommendationRoutes');
const store = require('../lib/jsonStore');
const serverHandler = require('../server');

const TEST_UUID = '22222222-3333-4444-8555-666666666666';
const TEST_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIyMjIyMjIyMi0zMzMzLTQ0NDQtODU1NS02NjY2NjY2NjY2NjYifQ.sig-discovery';

function makeTrack(id, title, artist = 'Artist A', extra = {}) {
  return {
    id: String(id),
    saavn_id: String(id),
    title,
    name: title,
    primary_artists: artist,
    artist,
    album: extra.album || `Album ${id}`,
    language: extra.language || 'hindi',
    year: extra.year || 2024,
    duration_seconds: extra.duration_seconds || 220,
    play_url: `https://cdn.example.com/${id}.mp3`,
    image_url: `https://cdn.example.com/${id}.jpg`,
    ...extra,
  };
}

function invokeServer({ method = 'GET', url = '/', headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost:3000', ...headers };
    if (body !== undefined) {
      req.body = typeof body === 'string' ? body : JSON.stringify(body);
    }

    const resHeaders = {};
    let statusCode = 200;
    const chunks = [];
    const res = {
      statusCode: 200,
      setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
      getHeader(k) { return resHeaders[String(k).toLowerCase()]; },
      writeHead(code, msgOrHeaders, maybeHeaders) {
        statusCode = code;
        const hdrs = typeof msgOrHeaders === 'object' ? msgOrHeaders : maybeHeaders;
        if (hdrs) {
          for (const [k, v] of Object.entries(hdrs)) {
            resHeaders[String(k).toLowerCase()] = v;
          }
        }
      },
      end(data) {
        if (data !== undefined) {
          chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
        }
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch (_) {}
        resolve({ status: statusCode, headers: resHeaders, body: raw, json });
      },
    };

    Promise.resolve(serverHandler(req, res)).catch(reject);
  });
}

function createLocalStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
  };
}

// ---------------------------------------------------------------------------
// 1. validateRecommendationsBody accepts seedSongId, seedArtist, and bounds exclusions
// ---------------------------------------------------------------------------

test('validateRecommendationsBody accepts seedSongId and seedArtist alongside bounded exclusions', () => {
  const res = validateRecommendationsBody({
    userId: TEST_UUID,
    type: 'similar',
    limit: 20,
    language: 'hindi',
    seedSongId: 'seed-track-99',
    seedArtist: 'Arijit Singh',
    dislikedSongIds: Array.from({ length: 150 }, (_, i) => `dis-${i}`),
    currentQueueIds: Array.from({ length: 120 }, (_, i) => `q-${i}`),
    excludedSongIds: Array.from({ length: 130 }, (_, i) => `ex-${i}`),
    sessionHistory: Array.from({ length: 80 }, (_, i) => ({ id: `h-${i}`, title: `Hist ${i}`, artist: 'Artist' })),
  });
  assert.equal(res.ok, true);
  assert.equal(res.value.seedSongId, 'seed-track-99');
  assert.equal(res.value.seedArtist, 'Arijit Singh');
  assert.equal(res.value.type, 'similar');
  assert.equal(res.value.dislikedSongIds.length, 100);
  assert.equal(res.value.currentQueueIds.length, 100);
  assert.equal(res.value.excludedSongIds.length, 100);
  assert.equal(res.value.sessionHistory.length, 50);

  // Also supports songId / artist aliases
  const aliasRes = validateRecommendationsBody({ songId: 'alias-song', artist: 'Pritam' });
  assert.equal(aliasRes.ok, true);
  assert.equal(aliasRes.value.seedSongId, 'alias-song');
  assert.equal(aliasRes.value.seedArtist, 'Pritam');
});

// ---------------------------------------------------------------------------
// 2. buildRecommendations enforces dislikes, mix feedback, compilation deprioritization, and seeds
// ---------------------------------------------------------------------------

test('buildRecommendations excludes disliked tracks, enforces mix feedback keywords, and ranks original albums ahead of compilations', async () => {
  const catalog = [
    makeTrack('comp-1', 'Kesariya', 'Arijit Singh', { album: 'Best of Arijit Singh Hits', year: 2024 }),
    makeTrack('orig-1', 'Kesariya', 'Arijit Singh', { album: 'Brahmastra', year: 2022 }),
    makeTrack('disliked-1', 'Skipped Track', 'Artist X', { album: 'Single' }),
    makeTrack('feedback-1', 'Sad Heartbreak Anthem', 'Artist Y', { album: 'Heartbreak' }),
    makeTrack('seed-1', 'Seed Song', 'Arijit Singh', { album: 'Seed Album' }),
    ...Array.from({ length: 20 }, (_, i) => makeTrack(`ok-${i}`, `Fresh Track ${i}`, `Artist ${i % 8}`, { album: `Original Album ${i}` })),
  ];

  const customSaavn = {
    async getSongSuggestions() { return catalog; },
    async getSong() { return catalog[4]; },
    async getArtistTopSongs() { return catalog; },
    async searchSongs() { return catalog; },
    async getTrending() { return catalog; },
  };
  const customStore = {
    getTasteProfile() { return { artist_scores_json: { 'Arijit Singh': 10 }, language_scores_json: { hindi: 8 }, album_scores_json: {} }; },
    getRecentEvents() { return []; },
    getUserSongScores() { return []; },
    getLocalCandidates() { return []; },
    getMixFeedback() {
      return [{ mixKey: 'discover-weekly', isLiked: false, customFeedback: 'too much heartbreak' }];
    },
  };

  const result = await buildRecommendations(
    {
      userId: TEST_UUID,
      type: 'similar',
      seedSongId: 'seed-1',
      limit: 15,
      dislikedSongIds: ['disliked-1'],
    },
    { saavn: customSaavn, store: customStore }
  );

  assert.equal(result.songs.length, 15);
  const ids = result.songs.map((s) => s.id);
  assert.equal(ids.includes('disliked-1'), false, 'disliked song must be excluded');
  assert.equal(ids.includes('seed-1'), false, 'seed song must be excluded from Similar Songs');
  assert.equal(ids.includes('feedback-1'), false, 'mix-feedback avoided keyword track must be excluded');
  assert.equal(ids.includes('comp-1'), false, 'compilation duplicate must not beat original release');
  assert.equal(ids.includes('orig-1'), true, 'original album track must be preserved over compilation');
});

// ---------------------------------------------------------------------------
// 3. externalCandidates scopes playlist-specific queries ahead of shared pools
// ---------------------------------------------------------------------------

test('buildRecommendations scopes externalCandidates so playlist-specific queries take priority over shared trending pool', async () => {
  const searchedQueries = [];
  let trendingCalls = 0;

  const chillTracks = Array.from({ length: 20 }, (_, i) =>
    makeTrack(`chill-${i}`, `Acoustic Midnight ${i}`, `Chill Artist ${i % 10}`, { album: `Chill EP ${i}` })
  );
  const trendingTracks = Array.from({ length: 20 }, (_, i) =>
    makeTrack(`trend-${i}`, `Loud Club Hit ${i}`, `Pop Artist ${i % 10}`, { album: `Pop Album ${i}` })
  );

  const customSaavn = {
    async searchSongs(query) {
      searchedQueries.push(query);
      if (/acoustic|midnight|chill|lofi/i.test(query)) return chillTracks;
      return trendingTracks;
    },
    async getArtistTopSongs() { return trendingTracks; },
    async getTrending() {
      trendingCalls += 1;
      return trendingTracks;
    },
    async getSong() { return null; },
    async getSongSuggestions() { return []; },
  };
  const customStore = {
    getTasteProfile() { return { artist_scores_json: { 'Pop Artist 0': 10 }, language_scores_json: { hindi: 5 }, album_scores_json: {} }; },
    getRecentEvents() { return []; },
    getUserSongScores() { return []; },
    getLocalCandidates() { return []; },
    getMixFeedback() { return []; },
  };

  const result = await buildRecommendations(
    { userId: TEST_UUID, type: 'chill-vibes', limit: 15 },
    { saavn: customSaavn, store: customStore }
  );

  assert.equal(result.songs.length, 15);
  assert.ok(result.songs.every((s) => s.id.startsWith('chill-')), 'chill-vibes should be populated from playlist-specific queries');
  assert.ok(searchedQueries.some((q) => /acoustic|midnight|chill/i.test(q)));
  assert.equal(trendingCalls, 0, 'shared trending pool should not be queried when playlist-specific pool already fills the limit');
});

// ---------------------------------------------------------------------------
// 4. Daily UTC date salt in serendipityJitter
// ---------------------------------------------------------------------------

test('scoreCandidate and getRecommendations rotate rankings across UTC dates while staying stable on the same UTC date', async () => {
  const emptyProfile = { artist_scores_json: {}, language_scores_json: {}, album_scores_json: {} };
  const candidates = Array.from({ length: 20 }, (_, i) =>
    makeTrack(`day-${i}`, `Track ${i}`, `Artist ${i}`, { album: `Album ${i}`, year: 2024 })
  );
  const deps = {
    getTasteProfile: async () => emptyProfile,
    getRecentEvents: async () => [],
    getUserSongScores: async () => [],
    getLocalCandidates: async () => candidates,
  };

  const day1RunA = await getRecommendations('u1', { limit: 15, playlistType: PLAYLIST_TYPES.DISCOVER_WEEKLY, utcDate: '2026-12-17' }, deps);
  const day1RunB = await getRecommendations('u1', { limit: 15, playlistType: PLAYLIST_TYPES.DISCOVER_WEEKLY, utcDate: '2026-12-17' }, deps);
  const day2Run = await getRecommendations('u1', { limit: 15, playlistType: PLAYLIST_TYPES.DISCOVER_WEEKLY, utcDate: '2026-12-18' }, deps);

  const ids1A = day1RunA.map((s) => s.id);
  const ids1B = day1RunB.map((s) => s.id);
  const ids2 = day2Run.map((s) => s.id);

  assert.deepEqual(ids1A, ids1B, 'same UTC date must yield deterministic identical ordering');
  assert.notDeepEqual(ids1A, ids2, 'different UTC dates must rotate track ordering');

  // Direct scoreCandidate check
  const sA = scoreCandidate(candidates[0], { profile: emptyProfile, playlistType: 'discover-weekly', utcDate: '2026-12-17', currentHour: 14 });
  const sB = scoreCandidate(candidates[0], { profile: emptyProfile, playlistType: 'discover-weekly', utcDate: '2026-12-18', currentHour: 14 });
  assert.notEqual(sA.recommendationScore, sB.recommendationScore);
});

// ---------------------------------------------------------------------------
// 5. Legacy GET routes + Authenticated GET /api/music/similar
// ---------------------------------------------------------------------------

test('GET /api/music/similar resolves authenticated userId, loads remote taste with accessToken, and all 4 legacy GET routes enforce exclusions and compilation deprioritization', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevRemote = process.env.DTUNES_REMOTE_TASTE;
  const prevSupaUrl = process.env.SUPABASE_URL;
  const prevSupaKey = process.env.SUPABASE_ANON_KEY;
  const origFetch = globalThis.fetch;

  const postgrestCalls = [];
  clearResponseCache();

  try {
    process.env.DTUNES_REQUIRE_AUTH = '1';
    process.env.DTUNES_REMOTE_TASTE = '1';
    process.env.SUPABASE_URL = 'https://test-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-test';

    const saavnResults = [
      { id: 'comp-a', name: 'Tum Hi Ho', primaryArtists: 'Arijit Singh', album: { name: 'Best of Bollywood Hits' }, year: '2024', duration: 260, downloadUrl: [{ url: 'https://cdn.example.com/comp.mp3' }], image: [] },
      { id: 'orig-a', name: 'Tum Hi Ho', primaryArtists: 'Arijit Singh', album: { name: 'Aashiqui 2' }, year: '2013', duration: 260, downloadUrl: [{ url: 'https://cdn.example.com/orig.mp3' }], image: [] },
      { id: 'dis-a', name: 'Disliked Track', primaryArtists: 'Artist Dis', album: { name: 'Single' }, year: '2024', duration: 200, downloadUrl: [{ url: 'https://cdn.example.com/dis.mp3' }], image: [] },
      ...Array.from({ length: 18 }, (_, i) => ({
        id: `cat-${i}`,
        name: `Catalog Song ${i}`,
        primaryArtists: `Singer ${i % 8}`,
        album: { name: `Original ${i}` },
        year: '2024',
        duration: 210,
        downloadUrl: [{ url: `https://cdn.example.com/cat-${i}.mp3` }],
        image: [],
      })),
    ];

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      const auth = init.headers && (init.headers.Authorization || init.headers.authorization);
      if (urlStr.includes('/auth/v1/user')) {
        if (auth === `Bearer ${TEST_TOKEN}`) {
          return { ok: true, status: 200, json: async () => ({ id: TEST_UUID }) };
        }
        return { ok: false, status: 401, json: async () => ({ message: 'invalid' }) };
      }
      if (urlStr.includes('/rest/v1/')) {
        postgrestCalls.push({ url: urlStr, auth });
        return { ok: true, status: 200, json: async () => [] };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { results: saavnResults } }),
      };
    };

    // Unauthenticated GET /api/music/similar returns 401 when DTUNES_REQUIRE_AUTH=1
    const unauthSim = await invokeServer({ method: 'GET', url: '/api/music/similar?songId=seed-x&limit=15' });
    assert.equal(unauthSim.status, 401);

    // Authenticated GET /api/music/similar resolves userId and queries remote taste with Bearer token
    const beforeCalls = postgrestCalls.length;
    const authSim = await invokeServer({
      method: 'GET',
      url: '/api/music/similar?songId=seed-x&limit=15&dislikedSongIds=dis-a',
      headers: { authorization: `Bearer ${TEST_TOKEN}` },
    });
    assert.equal(authSim.status, 200);
    assert.equal(authSim.headers['cache-control'], 'no-store, private');
    const newCalls = postgrestCalls.slice(beforeCalls);
    assert.ok(newCalls.length >= 1, 'Authenticated GET /api/music/similar must query remote taste via PostgREST');
    assert.ok(newCalls.every((c) => c.auth === `Bearer ${TEST_TOKEN}`), 'Must forward caller accessToken');
    const simIds = (authSim.json.songs || []).map((s) => s.id);
    assert.equal(simIds.includes('dis-a'), false, 'GET /api/music/similar must exclude dislikedSongIds');
    assert.equal(simIds.includes('comp-a'), false, 'GET /api/music/similar must deprioritize compilation duplicate');

    // All other 3 legacy GET routes also enforce exclusions and compilation deprioritization
    const legacyUrls = [
      '/api/music/recommendations?limit=15&dislikedSongIds=dis-a',
      '/api/music/artist-radio?artist=Arijit&limit=15&dislikedSongIds=dis-a',
      '/api/music/playlist?type=chill-vibes&limit=15&dislikedSongIds=dis-a',
    ];
    for (const url of legacyUrls) {
      const res = await invokeServer({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${TEST_TOKEN}` },
      });
      assert.equal(res.status, 200, `${url} should return 200`);
      const ids = (res.json.songs || []).map((s) => s.id);
      assert.equal(ids.includes('dis-a'), false, `${url} must exclude dislikedSongIds`);
      assert.equal(ids.includes('comp-a'), false, `${url} must deprioritize compilation duplicate`);
    }

    // When auth is optional and absent, GET /api/music/similar falls back to anonymous
    delete process.env.DTUNES_REQUIRE_AUTH;
    const anonSim = await invokeServer({ method: 'GET', url: '/api/music/similar?songId=seed-x&limit=15' });
    assert.equal(anonSim.status, 200);
    assert.ok(Array.isArray(anonSim.json.songs));
  } finally {
    globalThis.fetch = origFetch;
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevRemote === undefined) delete process.env.DTUNES_REMOTE_TASTE;
    else process.env.DTUNES_REMOTE_TASTE = prevRemote;
    if (prevSupaUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupaUrl;
    if (prevSupaKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevSupaKey;
    clearResponseCache();
  }
});

// ---------------------------------------------------------------------------
// 6. recommendationClient sends POST /api/music/recommendations with bounded exclusions
//    and filters state.dislikedSongs in generateClientFallback
// ---------------------------------------------------------------------------

test('recommendationClient forwards bounded state exclusions via POST and filters state.dislikedSongs in offline fallback', async () => {
  const clientSource = fs.readFileSync(path.join(ROOT, 'src/js/recommendationClient.js'), 'utf8');
  const calls = [];
  let shouldFail = false;

  const appState = {
    dislikedSongs: [
      { id: 'bad-1', name: 'Bad Song One', artist: 'Bad Artist' },
      'bad-2',
      ...Array.from({ length: 120 }, (_, i) => `extra-dis-${i}`),
    ],
    queue: Array.from({ length: 110 }, (_, i) => ({ id: `q-${i}`, name: `Queue ${i}` })),
    playHistory: Array.from({ length: 65 }, (_, i) => ({ id: `h-${i}`, name: `Hist ${i}`, artist: `Art ${i}` })),
  };

  const ls = createLocalStorage({ dtunesAnonymousUserId: 'anon_client_1' });
  const win = {
    localStorage: ls,
    state: appState,
    addEventListener() {},
    jiosaavnAPI: {
      async searchSongs() {
        return [
          { id: 'bad-1', name: 'Bad Song One', artist: 'Bad Artist' },
          { id: 'bad-2', name: 'Another Disliked', artist: 'Other' },
          { id: 'bad-dup', name: 'Bad Song One', artist: 'Bad Artist' },
          { id: 'good-1', name: 'Good Song', artist: 'Good Artist' },
        ];
      },
      async getSong() { return { id: 'seed-1', name: 'Seed', artist: 'Good Artist' }; },
      async getTrending() { return [{ id: 'bad-1', name: 'Bad Song One', artist: 'Bad Artist' }, { id: 'good-2', name: 'Good 2', artist: 'Good Artist' }]; },
    },
  };

  const sandbox = {
    window: win,
    self: win,
    state: appState,
    localStorage: ls,
    navigator: { onLine: true },
    document: { addEventListener() {}, getElementById() { return null; }, visibilityState: 'visible' },
    console: { warn() {}, log() {}, error() {} },
    crypto: { randomUUID: () => 'u-1' },
    AbortSignal: global.AbortSignal,
    URLSearchParams: global.URLSearchParams,
    JSON, Math, Date, Set, Map, Array, Object, String, Number, Boolean, Promise, Error, setTimeout, clearTimeout,
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, body: JSON.parse(init.body) });
      if (shouldFail) throw new Error('offline');
      return { ok: true, status: 200, json: async () => ({ songs: [{ saavn_id: 'ok-1', title: 'OK', primary_artists: 'A' }] }) };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(clientSource, sandbox, { filename: 'src/js/recommendationClient.js' });

  await win.recommendationClient.fetchPlaylist('for-you', { limit: 25, excludedSongIds: ['ex-1', 'ex-2'] });
  await win.recommendationClient.fetchPlaylist('similar', { songId: 'seed-1', limit: 25 });
  await win.recommendationClient.fetchPlaylist('artist-radio', { artist: 'Arijit', limit: 25 });

  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.url, '/api/music/recommendations');
    assert.equal(c.method, 'POST');
    assert.equal(c.body.dislikedSongIds.length, 100, 'dislikedSongIds capped at 100');
    assert.equal(c.body.currentQueueIds.length, 100, 'currentQueueIds capped at 100');
    assert.equal(c.body.sessionHistory.length, 50, 'sessionHistory capped at 50');
    assert.ok(c.body.dislikedSongIds.includes('bad-1'));
    assert.ok(c.body.dislikedSongIds.includes('bad-2'));
  }
  assert.deepEqual(calls[0].body.excludedSongIds, ['ex-1', 'ex-2']);
  assert.equal(calls[1].body.seedSongId, 'seed-1');
  assert.equal(calls[2].body.seedArtist, 'Arijit');

  // Offline / error fallback must return zero disliked tracks
  shouldFail = true;
  const fallback = await win.recommendationClient.fetchPlaylist('discovery', { limit: 15, force: true });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].id, 'good-1');
  assert.equal(fallback.some((s) => s.id === 'bad-1' || s.id === 'bad-2' || s.id === 'bad-dup'), false);
});

// ---------------------------------------------------------------------------
// 7. Cross-mix deduplication across all 6 DISCOVER_MIX_DEFINITIONS in src/js/search.js
// ---------------------------------------------------------------------------

test('renderDiscoverSection coordinates cross-mix deduplication across all 6 Discover mixes using excludedSongIds', async () => {
  const searchSource = fs.readFileSync(path.join(ROOT, 'src/js/search.js'), 'utf8');
  const fullPool = Array.from({ length: 150 }, (_, i) => ({
    id: `pool-${i}`,
    name: `Pool Track ${i}`,
    artist: `Artist ${i}`,
  }));

  const fetchCalls = [];
  const grid = {
    children: [],
    innerHTML: '',
    querySelector() { return null; },
  };
  const appState = { discoverMixes: {}, playHistory: [], dislikedSongs: [], queue: [] };

  const sandbox = {
    window: {
      recommendationClient: {
        async fetchPlaylist(type, opts = {}) {
          fetchCalls.push({ type, excludedSongIds: opts.excludedSongIds || [] });
          const excluded = new Set(opts.excludedSongIds || []);
          return fullPool.filter((s) => !excluded.has(s.id)).slice(0, opts.limit || 20);
        },
      },
      setupShelfNavButtons() {},
    },
    document: {
      getElementById(id) {
        if (id === 'discover-grid') return grid;
        return null;
      },
      querySelectorAll() { return []; },
    },
    localStorage: createLocalStorage(),
    state: appState,
    ui: {
      createDiscoverCard(mix) { return `<div data-mix="${mix.key}">${mix.songs.length}</div>`; },
    },
    utils: {
      areDuplicateTracks(a, b) { return a.id === b.id; },
    },
    stripTouchHoverClasses() {},
    updateMarquees() {},
    setupShelfNavButtons() {},
    deviceMode: { isMobileUI: () => false },
    persist: { save() {} },
    player: { playDirect() {} },
    console: { log() {}, warn() {}, error() {} },
    JSON, Math, Date, Set, Map, Array, Object, String, Number, Boolean, Promise, Error, setTimeout, clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(searchSource, sandbox, { filename: 'src/js/search.js' });
  const homeView = vm.runInContext('homeView', sandbox);

  await homeView.renderDiscoverSection();

  const mixKeys = ['discover-weekly', 'daily-mix-1', 'daily-mix-2', 'release-radar', 'chill-vibes', 'recently-obsessed'];
  const allAssigned = new Set();
  for (const key of mixKeys) {
    const songs = appState.discoverMixes[key];
    assert.ok(Array.isArray(songs) && songs.length === 20, `${key} should have 20 unique tracks (got ${songs && songs.length})`);
    for (const song of songs) {
      assert.equal(allAssigned.has(song.id), false, `track ${song.id} duplicated across Discover mixes`);
      allAssigned.add(song.id);
    }
  }
  assert.equal(allAssigned.size, 120, 'all 6 mixes x 20 tracks = 120 distinct tracks');
  assert.ok(fetchCalls.some((c) => c.excludedSongIds.length > 0), 'subsequent mixes must pass excludedSongIds');
});
