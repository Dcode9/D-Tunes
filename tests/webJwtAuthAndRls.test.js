'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');

const ROOT = path.join(__dirname, '..');
const musicApiAuthSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'musicApiAuth.js'), 'utf8');
const aiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const recommendationClientSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'recommendationClient.js'), 'utf8');

const store = require('../lib/jsonStore');
const {
  buildMixes,
  clearResponseCache,
} = require('../lib/recommendationRoutes');
const serverHandler = require('../server');

const TEST_USER_UUID = '11111111-2222-4333-8444-555555555555';
const VALID_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMTExMTExMS0yMjIyLTQzMzMtODQ0NC01NTU1NTU1NTU1NTUifQ.sig1234567890abcdef';
const REFRESHED_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMTExMTExMS0yMjIyLTQzMzMtODQ0NC01NTU1NTU1NTU1NTUifQ.refreshed9876543210';

function createLocalStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
  };
}

function createWebSandbox({ fetchImpl, dverse = null, cloudLibrary = null, navigator = { onLine: true } } = {}) {
  const ls = createLocalStorage({ dtunesAnonymousUserId: 'anon_test_user' });
  const sandboxWindow = {
    localStorage: ls,
    navigator,
    fetch: fetchImpl,
    __dtunesIsOffline: () => navigator.onLine === false,
  };
  if (dverse) sandboxWindow.dverse = dverse;
  if (cloudLibrary) sandboxWindow.cloudLibrary = cloudLibrary;

  const sandbox = {
    window: sandboxWindow,
    cloudLibrary: cloudLibrary || null,
    document: {
      addEventListener() {},
      querySelectorAll: () => [],
      getElementById: () => null,
    },
    localStorage: ls,
    navigator,
    fetch: fetchImpl,
    console: { log() {}, warn() {}, error() {} },
    crypto: { randomUUID: () => 'uuid-test-1' },
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
    URLSearchParams: globalThis.URLSearchParams,
    Headers: globalThis.Headers,
    setTimeout,
    clearTimeout,
    JSON,
    Math,
    Date,
    Map,
    Set,
    Promise,
    Array,
    Object,
    String,
    Number,
    RegExp,
    Error,
    FALLBACK_ART: 'DTunes.svg',
    state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], queue: [] },
    songStore: { add: () => 'song:1', get: () => null, clear: () => {} },
    ui: { showToast() {}, createCard: () => '' },
    utils: { escapeHtml: (s) => String(s ?? '') },
    player: { playDirect() {} },
    jiosaavnAPI: {
      searchSongs: async () => [],
      getTrending: async () => [],
      getSong: async () => null,
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(musicApiAuthSource, sandbox, { filename: 'musicApiAuth.js' });
  return { sandbox, window: sandboxWindow, localStorage: ls };
}

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Track ${index}`;
  return {
    saavn_id: `s${index}`,
    id: `s${index}`,
    title,
    name: title,
    primary_artists: overrides.artist || `Artist ${index}`,
    artist: overrides.artist || `Artist ${index}`,
    album: overrides.album || `Album ${index}`,
    language: overrides.language || 'Hindi',
    duration: 200 + index,
    url: `https://cdn.example.com/audio/${index}.mp3`,
    img: `https://cdn.example.com/art/${index}.jpg`,
    ...overrides,
  };
}

function createFakeSaavn() {
  const library = Array.from({ length: 40 }, (_, idx) => makeSong(idx + 1));
  return {
    getSong: async () => library[0],
    getSongSuggestions: async (_id, limit) => library.slice(0, limit),
    getArtistTopSongs: async (_artist, limit) => library.slice(0, limit),
    searchSongs: async (_query, limit) => library.slice(0, limit),
    getTrending: async (limit) => library.slice(0, limit),
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test('Client auth: postMusicApi (ai.js) attaches Bearer JWT when signed in and omits when signed out', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === '/api/music/mixes') {
      return jsonResponse({ mixes: [{ key: 'your-mix', title: 'Your Mix', songs: [makeSong(1)] }] });
    }
    return jsonResponse({ songs: [makeSong(2)] });
  };

  // Signed in via window.dverse.getSession()
  const signedIn = createWebSandbox({
    fetchImpl,
    dverse: { getSession: async () => ({ access_token: VALID_JWT, user: { id: TEST_USER_UUID } }) },
  });
  vm.runInContext(aiSource, signedIn.sandbox, { filename: 'ai.js' });

  await signedIn.window.ai.fetchServerMixes({ userId: TEST_USER_UUID, type: 'your-mix' });
  await signedIn.window.ai.fetchServerAutoplay({ userId: TEST_USER_UUID, seedSongId: 's1' });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/api/music/mixes');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${VALID_JWT}`);
  assert.equal(calls[1].url, '/api/music/autoplay');
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${VALID_JWT}`);

  // Signed out
  calls.length = 0;
  const signedOut = createWebSandbox({
    fetchImpl,
    dverse: { getSession: async () => null },
  });
  vm.runInContext(aiSource, signedOut.sandbox, { filename: 'ai.js' });

  await signedOut.window.ai.fetchServerMixes({ userId: 'anon_1', type: 'your-mix' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[0].init.headers.authorization, undefined);
});

test('Client auth: submitMixFeedback (ai-hub.js) attaches Bearer JWT when signed in and omits when signed out', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({ ok: true });
  };

  const makeAiHubEnv = ({ dverse = null, cloudLibrary = null }) => {
    const container = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    const env = createWebSandbox({ fetchImpl, dverse, cloudLibrary });
    env.sandbox.document.getElementById = (id) => (id === 'ai-hub-container' ? container : null);
    env.window.ai = {
      fetchServerMixes: async () => [{
        key: 'daily-mix-1',
        title: 'Daily Mix 1',
        songs: [makeSong(1), makeSong(2)],
      }],
    };
    vm.runInContext(aiHubSource, env.sandbox, { filename: 'ai-hub.js' });
    return { env, container };
  };

  // Signed in via cloudLibrary fallback
  const { env: signedIn } = makeAiHubEnv({
    cloudLibrary: { session: { access_token: VALID_JWT, user: { id: TEST_USER_UUID } } },
  });
  await signedIn.window.aiHome.renderAIHome(true);
  await signedIn.window.aiHome.submitMixFeedback('pl_daily_0', { isLiked: true });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/music/feedback');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${VALID_JWT}`);

  // Signed out (same registered mix, no active session)
  calls.length = 0;
  signedIn.window.cloudLibrary = { session: null };
  signedIn.sandbox.cloudLibrary = { session: null };
  signedIn.window.dverse = { getSession: async () => null };
  await signedIn.window.aiHome.submitMixFeedback('pl_daily_0', { isLiked: false, reason: 'too slow' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/music/feedback');
  assert.equal(calls[0].init.headers.Authorization, undefined);
});

test('Client auth: recommendationClient.js recordEvent and fetchPlaylist attach Bearer JWT when signed in and omit when signed out', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === '/api/music/event') return jsonResponse({ event: { id: 'e1' } }, 201);
    return jsonResponse({ songs: [makeSong(1)] });
  };

  const signedIn = createWebSandbox({
    fetchImpl,
    dverse: { getSession: async () => ({ access_token: VALID_JWT, user: { id: TEST_USER_UUID } }) },
  });
  vm.runInContext(recommendationClientSource, signedIn.sandbox, { filename: 'recommendationClient.js' });

  await signedIn.window.recommendationClient.recordEvent('play_complete', makeSong(1), { playDurationSeconds: 190 });
  await signedIn.window.recommendationClient.fetchPlaylist('late-night', { limit: 15, force: true });
  await signedIn.window.recommendationClient.fetchPlaylist('artist-radio', { artist: 'Arijit Singh', limit: 15, force: true });

  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, '/api/music/event');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${VALID_JWT}`);
  assert.ok(calls[1].url.startsWith('/api/music/playlist?'));
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${VALID_JWT}`);
  assert.ok(calls[2].url.startsWith('/api/music/artist-radio?'));
  assert.equal(calls[2].init.headers.Authorization, `Bearer ${VALID_JWT}`);

  // Signed out
  calls.length = 0;
  const signedOut = createWebSandbox({
    fetchImpl,
    dverse: { getSession: async () => null },
  });
  vm.runInContext(recommendationClientSource, signedOut.sandbox, { filename: 'recommendationClient.js' });

  await signedOut.window.recommendationClient.recordEvent('play_complete', makeSong(2), { playDurationSeconds: 180 });
  await signedOut.window.recommendationClient.fetchPlaylist('late-night', { limit: 15, force: true });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[1].init?.headers?.Authorization, undefined);
});

test('Client retry: single HTTP 401 triggers one session refresh and retry; second 401 returns cleanly without looping', async () => {
  // Case 1: first call returns 401, refresh succeeds, retry returns 200
  const calls1 = [];
  let refreshCount1 = 0;
  const fetch1 = async (url, init) => {
    calls1.push({ url, init });
    if (calls1.length === 1) return jsonResponse({ error: 'Unauthorized' }, 401);
    return jsonResponse({ ok: true, mixes: [] }, 200);
  };
  const env1 = createWebSandbox({
    fetchImpl: fetch1,
    dverse: {
      getSession: async () => ({ access_token: VALID_JWT, user: { id: TEST_USER_UUID } }),
      refreshSession: async () => {
        refreshCount1 += 1;
        return { access_token: REFRESHED_JWT, user: { id: TEST_USER_UUID } };
      },
    },
  });

  const res1 = await env1.window.dtunesMusicApi.fetchWithAuth('/api/music/mixes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(res1.status, 200);
  assert.equal(refreshCount1, 1);
  assert.equal(calls1.length, 2);
  assert.equal(calls1[0].init.headers.Authorization, `Bearer ${VALID_JWT}`);
  assert.equal(calls1[1].init.headers.Authorization, `Bearer ${REFRESHED_JWT}`);

  // Case 2: both initial and retry return 401 -> stops after 1 retry (no infinite loop)
  const calls2 = [];
  let refreshCount2 = 0;
  const fetch2 = async (url, init) => {
    calls2.push({ url, init });
    return jsonResponse({ error: 'Unauthorized' }, 401);
  };
  const env2 = createWebSandbox({
    fetchImpl: fetch2,
    dverse: {
      getSession: async () => ({ access_token: VALID_JWT, user: { id: TEST_USER_UUID } }),
      refreshSession: async () => {
        refreshCount2 += 1;
        return { access_token: REFRESHED_JWT, user: { id: TEST_USER_UUID } };
      },
    },
  });

  const res2 = await env2.window.dtunesMusicApi.fetchWithAuth('/api/music/mixes', { method: 'POST' });
  assert.equal(res2.status, 401);
  assert.equal(refreshCount2, 1);
  assert.equal(calls2.length, 2);

  // Case 3: offline mode never triggers refreshSession network call
  let offlineRefreshCalled = false;
  const envOffline = createWebSandbox({
    fetchImpl: async () => jsonResponse({ error: 'Unauthorized' }, 401),
    navigator: { onLine: false },
    dverse: {
      getSession: async () => ({ access_token: VALID_JWT }),
      refreshSession: async () => {
        offlineRefreshCalled = true;
        return { access_token: REFRESHED_JWT };
      },
    },
  });
  const resOffline = await envOffline.window.dtunesMusicApi.fetchWithAuth('/api/music/mixes', { method: 'POST' });
  assert.equal(resOffline.status, 401);
  assert.equal(offlineRefreshCalled, false);
});

test('Server jsonStore: blocks anon-key Bearer fallback for RLS taste tables and emits skip log/telemetry without tokens', async () => {
  store.resetRemoteTasteTelemetry();
  const fetchCalls = [];
  const fakeFetch = async (url, options) => {
    fetchCalls.push({ url, options });
    return jsonResponse([]);
  };

  for (const table of ['dtunes_history', 'dtunes_likes', 'dtunes_library']) {
    await assert.rejects(
      () => store.fetchPostgrestRows(table, { filters: { user_id: `eq.${TEST_USER_UUID}` } }, { fetch: fakeFetch, accessToken: null }),
      /requires a user access token/i
    );
  }
  assert.equal(fetchCalls.length, 0, 'fetch must not be called with anon key for RLS tables when accessToken is null');

  // shouldUseRemote skips cloud hydration for UUID user without accessToken and logs structured event
  const logs = [];
  const useRemote = store.shouldUseRemote(TEST_USER_UUID, {
    enabled: true,
    fetch: fakeFetch,
    accessToken: null,
    logger: (line) => logs.push(line),
  });
  assert.equal(useRemote, false);
  assert.equal(store.getRemoteTasteTelemetry().skippedMissingAccessToken, 1);
  assert.equal(logs.length, 1);
  const parsedLog = JSON.parse(logs[0]);
  assert.equal(parsedLog.event, 'remote_taste_hydration_skipped');
  assert.equal(parsedLog.reason, 'missing_access_token');
  assert.equal(parsedLog.userId, TEST_USER_UUID);
  assert.equal('accessToken' in parsedLog, false);
  assert.equal('authorization' in parsedLog, false);

  // hydrateUserEvents skips remote fetch cleanly and falls back to local events
  const hydrated = await store.hydrateUserEvents(TEST_USER_UUID, {
    enabled: true,
    fetch: fakeFetch,
    accessToken: null,
    logger: () => {},
  });
  assert.ok(Array.isArray(hydrated));
  assert.equal(fetchCalls.length, 0);
});

test('End-to-end buildMixes your-mix forwards user JWT to PostgREST RLS tables and populates Listener taste prompt', async () => {
  clearResponseCache();
  const postgrestCalls = [];
  const fakePostgrestFetch = async (url, options) => {
    postgrestCalls.push({ url, headers: options.headers });
    if (url.includes('/rest/v1/dtunes_history')) {
      return jsonResponse([{
        id: 1,
        user_id: TEST_USER_UUID,
        track_id: 't1',
        played_at: new Date().toISOString(),
        duration_ms: 230000,
        dtunes_tracks: {
          id: 't1',
          title: 'Kesariya',
          artist: 'Arijit Singh',
          album: 'Brahmastra',
          duration_ms: 240000,
          metadata: { language: 'Hindi', year: 2022 },
        },
      }]);
    }
    if (url.includes('/rest/v1/dtunes_likes')) {
      return jsonResponse([{
        user_id: TEST_USER_UUID,
        track_id: 't2',
        created_at: new Date().toISOString(),
        dtunes_tracks: {
          id: 't2',
          title: 'Channa Mereya',
          artist: 'Arijit Singh',
          duration_ms: 240000,
          metadata: { language: 'Hindi', year: 2016 },
        },
      }]);
    }
    if (url.includes('/rest/v1/dtunes_library')) {
      return jsonResponse([{
        user_id: TEST_USER_UUID,
        track_id: 't3',
        created_at: new Date().toISOString(),
        dtunes_tracks: {
          id: 't3',
          title: 'Tum Hi Ho',
          artist: 'Arijit Singh',
          duration_ms: 240000,
          metadata: { language: 'Hindi', year: 2013 },
        },
      }]);
    }
    return jsonResponse([]);
  };

  let capturedPrompt = '';
  const remoteBackedStore = {
    ...store,
    getRecommendationTasteData: (userId, opts, deps) =>
      store.getRecommendationTasteData(userId, opts, {
        ...deps,
        enabled: true,
        fetch: fakePostgrestFetch,
      }),
    getMixFeedback: async () => [],
  };

  const result = await buildMixes(
    { userId: TEST_USER_UUID, type: 'your-mix', limit: 15 },
    {
      accessToken: VALID_JWT,
      store: remoteBackedStore,
      saavn: createFakeSaavn(),
      callAI: async (prompt) => {
        capturedPrompt = prompt;
        return null;
      },
    }
  );

  assert.equal(result.mixes.length, 1);
  assert.equal(result.mixes[0].key, 'your-mix');
  assert.equal(postgrestCalls.length, 3);
  for (const table of ['dtunes_history', 'dtunes_likes', 'dtunes_library']) {
    const call = postgrestCalls.find((entry) => entry.url.includes(`/rest/v1/${table}`));
    assert.ok(call, `Expected PostgREST call to ${table}`);
    assert.equal(call.headers.authorization, `Bearer ${VALID_JWT}`);
  }
  assert.ok(capturedPrompt.includes('Listener taste:'), 'Prompt should contain Listener taste line');
  assert.equal(capturedPrompt.includes('Listener taste: unknown'), false, 'Prompt must not fall back to Listener taste: unknown');
  assert.ok(capturedPrompt.includes('Arijit Singh'), 'Prompt should include hydrated artist taste');
});

test('Cache isolation: unauthenticated UUID buildMixes request does not poison cached response for later authenticated request', async () => {
  clearResponseCache();
  let aiCallCount = 0;
  const prompts = [];

  const mockStore = {
    getMixFeedback: async () => [],
    getRecommendationTasteData: async (userId, _opts, { accessToken }) => {
      if (accessToken) {
        return {
          profile: {
            user_id: userId,
            artist_scores_json: { 'Arijit Singh': 42 },
            language_scores_json: { Hindi: 35 },
          },
          recentEvents: [],
          userSongScores: [],
        };
      }
      return {
        profile: {
          user_id: userId,
          artist_scores_json: {},
          language_scores_json: {},
        },
        recentEvents: [],
        userSongScores: [],
      };
    },
    getTasteProfile: () => ({ artist_scores_json: {}, language_scores_json: {} }),
    getRecentEvents: () => [],
    getUserSongScores: () => [],
    getLocalCandidates: () => [],
  };

  const sharedDeps = {
    enableCache: true,
    store: mockStore,
    saavn: createFakeSaavn(),
    callAI: async (prompt) => {
      aiCallCount += 1;
      prompts.push(prompt);
      return {
        playlists: [{
          categoryTitle: 'Your Mix',
          title: prompt.includes('Arijit Singh') ? 'Personalized Arijit Mix' : 'Generic Fallback Mix',
          description: 'Test mix',
          styleIndex: 5,
          songs: [{ title: 'Track 1', artist: 'Artist 1' }],
        }],
      };
    },
  };

  // 1. Unauthenticated request for UUID user -> must bypass cache
  const unauthRes = await buildMixes(
    { userId: TEST_USER_UUID, type: 'your-mix', limit: 15 },
    { ...sharedDeps, accessToken: null }
  );
  assert.equal(unauthRes.mixes[0].title, 'Generic Fallback Mix');
  assert.equal(aiCallCount, 1);

  // 2. Authenticated request for same UUID user -> must NOT receive cached unauthenticated response
  const authRes = await buildMixes(
    { userId: TEST_USER_UUID, type: 'your-mix', limit: 15 },
    { ...sharedDeps, accessToken: VALID_JWT }
  );
  assert.equal(authRes.mixes[0].title, 'Personalized Arijit Mix');
  assert.equal(aiCallCount, 2);
  assert.ok(prompts[1].includes('Arijit Singh'));

  // 3. Repeat authenticated request -> hits cache
  const authCachedRes = await buildMixes(
    { userId: TEST_USER_UUID, type: 'your-mix', limit: 15 },
    { ...sharedDeps, accessToken: VALID_JWT }
  );
  assert.equal(authCachedRes.mixes[0].title, 'Personalized Arijit Mix');
  assert.equal(aiCallCount, 2, 'Authenticated response should be served from cache');

  // 4. Subsequent unauthenticated request -> must NOT leak authenticated cached response
  const unauthAgainRes = await buildMixes(
    { userId: TEST_USER_UUID, type: 'your-mix', limit: 15 },
    { ...sharedDeps, accessToken: null }
  );
  assert.equal(unauthAgainRes.mixes[0].title, 'Generic Fallback Mix');
  assert.equal(aiCallCount, 3);
});

test('DTUNES_REQUIRE_AUTH=1 HTTP gate: authenticated web requests succeed while missing or invalid tokens return HTTP 401', async () => {
  const prevRequireAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevSupabaseUrl = process.env.SUPABASE_URL;
  const prevRemoteTaste = process.env.DTUNES_REMOTE_TASTE;
  const prevFetch = globalThis.fetch;

  process.env.DTUNES_REQUIRE_AUTH = '1';
  process.env.SUPABASE_URL = 'https://auth.example.supabase.co';
  process.env.DTUNES_REMOTE_TASTE = '0';

  const authChecks = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith('https://auth.example.supabase.co/auth/v1/user')) {
      authChecks.push(init.headers && init.headers.Authorization);
      if (init.headers && init.headers.Authorization === `Bearer ${VALID_JWT}`) {
        return jsonResponse({ id: TEST_USER_UUID }, 200);
      }
      return jsonResponse({ error: 'invalid_token' }, 401);
    }
    // Stub external JioSaavn/AI calls quickly so HTTP test stays local & deterministic
    return jsonResponse({ data: { results: [] } }, 200);
  };

  const server = http.createServer((req, res) => serverHandler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  function requestJson(method, pathname, { token = null, body = null } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : null;
      const headers = {};
      if (payload) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = Buffer.byteLength(payload);
      }
      if (token) headers.authorization = `Bearer ${token}`;
      const req = http.request(`${baseUrl}${pathname}`, { method, headers }, (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(raw); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  try {
    // Missing token -> 401
    const noTokenFeedback = await requestJson('POST', '/api/music/feedback', {
      body: { userId: TEST_USER_UUID, mixKey: 'daily-mix-1', isLiked: true },
    });
    assert.equal(noTokenFeedback.status, 401);

    const noTokenPlaylist = await requestJson('GET', `/api/music/playlist?type=late-night&userId=${TEST_USER_UUID}`);
    assert.equal(noTokenPlaylist.status, 401);

    const noTokenArtistRadio = await requestJson('GET', `/api/music/artist-radio?artist=Arijit&userId=${TEST_USER_UUID}`);
    assert.equal(noTokenArtistRadio.status, 401);

    // Invalid token -> 401
    const badTokenEvent = await requestJson('POST', '/api/music/event', {
      token: 'invalid_token_value_12345678901234567890',
      body: { userId: TEST_USER_UUID, eventType: 'play_start', songSaavnId: 'song-1' },
    });
    assert.equal(badTokenEvent.status, 401);

    // Valid token -> 200 / 201
    const okFeedback = await requestJson('POST', '/api/music/feedback', {
      token: VALID_JWT,
      body: { userId: TEST_USER_UUID, mixKey: 'daily-mix-1', isLiked: true },
    });
    assert.equal(okFeedback.status, 200);
    assert.equal(okFeedback.body.ok, true);

    const okEvent = await requestJson('POST', '/api/music/event', {
      token: VALID_JWT,
      body: { userId: TEST_USER_UUID, eventType: 'play_start', songSaavnId: 'song-1' },
    });
    assert.equal(okEvent.status, 201);
    assert.equal(okEvent.body.event.user_id, TEST_USER_UUID);

    const okPlaylist = await requestJson('GET', `/api/music/playlist?type=late-night&userId=${TEST_USER_UUID}`, {
      token: VALID_JWT,
    });
    assert.equal(okPlaylist.status, 200);
    assert.ok(Array.isArray(okPlaylist.body.songs));

    const okArtistRadio = await requestJson('GET', `/api/music/artist-radio?artist=Arijit&userId=${TEST_USER_UUID}`, {
      token: VALID_JWT,
    });
    assert.equal(okArtistRadio.status, 200);
    assert.ok(Array.isArray(okArtistRadio.body.songs));
    assert.equal(okArtistRadio.headers['cache-control'], 'no-store, private');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    globalThis.fetch = prevFetch;
    if (prevRequireAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevRequireAuth;
    if (prevSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupabaseUrl;
    if (prevRemoteTaste === undefined) delete process.env.DTUNES_REMOTE_TASTE;
    else process.env.DTUNES_REMOTE_TASTE = prevRemoteTaste;
  }
});
