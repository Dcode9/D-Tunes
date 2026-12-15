'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const musicAuthSource = fs.readFileSync(path.join(ROOT, 'src/js/musicAuth.js'), 'utf8');
const aiSource = fs.readFileSync(path.join(ROOT, 'src/js/ai.js'), 'utf8');
const recClientSource = fs.readFileSync(path.join(ROOT, 'src/js/recommendationClient.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src/js/ai-hub.js'), 'utf8');

const store = require('../lib/jsonStore');
const serverHandler = require('../server');
const vercelApiHandler = require('../api/index');

const TEST_UUID = '11111111-2222-4333-8444-555555555555';
const TOKEN_1 = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0yMjIyLTQzMzMtODQ0NC01NTU1NTU1NTU1NTUifQ.sig-one';
const TOKEN_2 = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0yMjIyLTQzMzMtODQ0NC01NTU1NTU1NTU1NTUifQ.sig-two';

function createLocalStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
  };
}

function createWebSandbox({ fetchImpl, cloudSession = null, dverse = null, jiosaavnAPI = null } = {}) {
  const ls = createLocalStorage({ dtunesAnonymousUserId: 'anon_local_1' });
  const win = {
    fetch: fetchImpl,
    localStorage: ls,
    addEventListener() {},
  };
  if (cloudSession !== null) {
    win.cloudLibrary = { session: cloudSession };
  }
  if (dverse !== null) {
    win.dverse = dverse;
  }
  if (jiosaavnAPI !== null) {
    win.jiosaavnAPI = jiosaavnAPI;
  }
  const sandbox = {
    window: win,
    self: win,
    localStorage: ls,
    fetch: fetchImpl,
    navigator: { onLine: true },
    document: {
      addEventListener() {},
      querySelectorAll() { return []; },
      getElementById() { return null; },
      visibilityState: 'visible',
    },
    console: { log() {}, warn() {}, error() {} },
    crypto: { randomUUID: () => 'uuid-test-1' },
    AbortController: global.AbortController,
    AbortSignal: global.AbortSignal,
    URLSearchParams: global.URLSearchParams,
    Headers: global.Headers,
    JSON,
    Math,
    Date,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
    cloudLibrary: win.cloudLibrary,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(musicAuthSource, sandbox, { filename: 'src/js/musicAuth.js' });
  return { sandbox, window: win, localStorage: ls };
}

function invokeHandler(handlerFn, { method = 'GET', url = '/', headers = {}, body = undefined } = {}) {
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

    Promise.resolve(handlerFn(req, res)).catch(reject);
  });
}

// ---------------------------------------------------------------------------
// 1. Shared musicAuth helper tests
// ---------------------------------------------------------------------------

test('musicAuth reads token from cloudLibrary.session or falls back to dverse.getSession()', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  // Case A: cloudLibrary.session has active access_token
  const sbA = createWebSandbox({
    fetchImpl,
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
  });
  await sbA.window.musicAuth.fetchWithAuth('/api/music/mixes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN_1}`);
  assert.equal(calls[0].init.headers['content-type'], 'application/json');

  // Case B: cloudLibrary.session missing, dverse.getSession() provides token
  let getSessionCalls = 0;
  const sbB = createWebSandbox({
    fetchImpl,
    dverse: {
      async getSession() {
        getSessionCalls += 1;
        return { access_token: TOKEN_2, user: { id: TEST_UUID } };
      },
    },
  });
  await sbB.window.musicAuth.fetchWithAuth('/api/music/playlist?type=late-night');
  assert.equal(getSessionCalls, 1);
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${TOKEN_2}`);

  // Case C: anonymous (no session) omits Authorization header
  const sbC = createWebSandbox({ fetchImpl });
  await sbC.window.musicAuth.fetchWithAuth('/api/music/playlist?type=late-night');
  assert.equal(calls[2].init.headers.Authorization, undefined);
});

test('musicAuth refreshes token once on HTTP 401 and retries with the refreshed Bearer token', async () => {
  const calls = [];
  let refreshCount = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers && init.headers.Authorization });
    if (calls.length === 1) {
      return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const sb = createWebSandbox({
    fetchImpl,
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
    dverse: {
      supabase: {
        auth: {
          async refreshSession() {
            refreshCount += 1;
            return { data: { session: { access_token: TOKEN_2, user: { id: TEST_UUID } } }, error: null };
          },
        },
      },
    },
  });

  const res = await sb.window.musicAuth.fetchWithAuth('/api/music/mixes', { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal(refreshCount, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].auth, `Bearer ${TOKEN_1}`);
  assert.equal(calls[1].auth, `Bearer ${TOKEN_2}`);
  assert.equal(sb.window.cloudLibrary.session.access_token, TOKEN_2);
});

test('musicAuth retries at most once on 401 and does not refresh for anonymous 401s', async () => {
  let refreshCount = 0;
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(init.headers && init.headers.Authorization);
    return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
  };

  // Signed-in request where retry ALSO returns 401 -> stops after 1 retry (2 total fetches)
  const sbSignedIn = createWebSandbox({
    fetchImpl,
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
    dverse: {
      supabase: {
        auth: {
          async refreshSession() {
            refreshCount += 1;
            return { data: { session: { access_token: TOKEN_2, user: { id: TEST_UUID } } }, error: null };
          },
        },
      },
    },
  });

  const res1 = await sbSignedIn.window.musicAuth.fetchWithAuth('/api/music/mixes', { method: 'POST' });
  assert.equal(res1.status, 401);
  assert.equal(refreshCount, 1);
  assert.equal(calls.length, 2);

  // Anonymous request receiving 401 -> no refresh, no retry
  calls.length = 0;
  refreshCount = 0;
  const sbAnon = createWebSandbox({
    fetchImpl,
    dverse: {
      supabase: {
        auth: {
          async refreshSession() {
            refreshCount += 1;
            return { data: { session: { access_token: TOKEN_2 } }, error: null };
          },
        },
      },
    },
  });
  const res2 = await sbAnon.window.musicAuth.fetchWithAuth('/api/music/mixes', { method: 'POST' });
  assert.equal(res2.status, 401);
  assert.equal(refreshCount, 0);
  assert.equal(calls.length, 1);
});

// ---------------------------------------------------------------------------
// 2. Web callers: ai.js, recommendationClient.js, ai-hub.js
// ---------------------------------------------------------------------------

test('ai.js postMusicApi propagates Bearer token for /api/music/mixes and /api/music/autoplay and retries once on 401', async () => {
  const calls = [];
  let failNextWith401 = true;
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers && init.headers.Authorization });
    if (failNextWith401) {
      failNextWith401 = false;
      return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
    }
    if (url === '/api/music/mixes') {
      return { ok: true, status: 200, json: async () => ({ mixes: [{ key: 'm1', title: 'Mix 1', songs: [{ id: 's1', name: 'Song 1', artist: 'A' }] }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ songs: [{ id: 's2', name: 'Song 2', artist: 'B' }] }) };
  };

  const { sandbox, window } = createWebSandbox({
    fetchImpl,
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
    dverse: {
      supabase: {
        auth: {
          async refreshSession() {
            return { data: { session: { access_token: TOKEN_2, user: { id: TEST_UUID } } }, error: null };
          },
        },
      },
    },
  });
  vm.runInContext(aiSource, sandbox, { filename: 'src/js/ai.js' });

  const mixes = await window.ai.fetchServerMixes({ limit: 15 });
  assert.ok(Array.isArray(mixes) && mixes.length === 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/api/music/mixes');
  assert.equal(calls[0].auth, `Bearer ${TOKEN_1}`);
  assert.equal(calls[1].auth, `Bearer ${TOKEN_2}`);

  const autoplay = await window.ai.fetchServerAutoplay({ seedSongId: 's1', limit: 8 });
  assert.ok(Array.isArray(autoplay) && autoplay.length === 1);
  assert.equal(calls[2].url, '/api/music/autoplay');
  assert.equal(calls[2].auth, `Bearer ${TOKEN_2}`);
});

test('recommendationClient propagates Bearer token on event, playlist, and artist-radio and falls back if retry fails', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers && init.headers.Authorization });
    if (String(url).includes('/api/music/artist-radio')) {
      return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
    }
    if (String(url).includes('/api/music/event')) {
      return { ok: true, status: 201, json: async () => ({ event: { id: 1 } }) };
    }
    return { ok: true, status: 200, json: async () => ({ songs: [{ saavn_id: 'p1', title: 'P1', primary_artists: 'A1' }] }) };
  };

  const jiosaavnAPI = {
    async searchSongs() { return [{ id: 'fb1', name: 'Fallback Track', artist: 'Arijit' }]; },
    async getTrending() { return []; },
    async getSong() { return null; },
  };

  const { sandbox, window } = createWebSandbox({
    fetchImpl,
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
    dverse: {
      supabase: {
        auth: {
          async refreshSession() {
            return { data: { session: { access_token: TOKEN_2, user: { id: TEST_UUID } } }, error: null };
          },
        },
      },
    },
    jiosaavnAPI,
  });
  vm.runInContext(recClientSource, sandbox, { filename: 'src/js/recommendationClient.js' });

  await window.recommendationClient.recordEvent('play_start', { id: 's1', name: 'Track 1', artist: 'A1', duration: 200 });
  assert.equal(calls[0].url, '/api/music/event');
  assert.equal(calls[0].auth, `Bearer ${TOKEN_1}`);

  const plSongs = await window.recommendationClient.fetchPlaylist('late-night', { limit: 15 });
  assert.equal(plSongs.length, 1);
  assert.equal(plSongs[0].id, 'p1');
  assert.match(calls[1].url, /^\/api\/music\/playlist\?/);
  assert.equal(calls[1].auth, `Bearer ${TOKEN_1}`);

  // artist-radio returns 401 on initial + retry -> falls back to JioSaavn local fallback
  const radioSongs = await window.recommendationClient.fetchPlaylist('artist-radio', { artist: 'Arijit', limit: 15 });
  assert.equal(radioSongs.length, 1);
  assert.equal(radioSongs[0].id, 'fb1');
  assert.match(calls[2].url, /^\/api\/music\/artist-radio\?/);
  assert.equal(calls[2].auth, `Bearer ${TOKEN_1}`);
  assert.equal(calls[3].auth, `Bearer ${TOKEN_2}`);
});

test('ai-hub.js submitMixFeedback propagates Bearer token to /api/music/feedback', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers && init.headers.Authorization, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const { sandbox, window } = createWebSandbox({
    fetchImpl,
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
  });
  vm.runInContext(aiHubSource, sandbox, { filename: 'src/js/ai-hub.js' });

  // Register a playlist item via aiHome internal store or render helper
  assert.ok(window.aiHome && typeof window.aiHome.submitMixFeedback === 'function');
  // Seed a mix into aiPlaylistsStore via registerMix / or test via aiHome._internal if exposed
  if (typeof window.aiHome.registerPlaylistForTest === 'function') {
    window.aiHome.registerPlaylistForTest('pl-1', { title: 'Daily Mix 1', mixKey: 'daily-mix-1', songs: [] });
  } else {
    // Use vm to seed aiPlaylistsStore inside the module or call via ai-hub's window.aiHome
    const seeded = vm.runInContext(`
      (function () {
        const s = window.aiHome;
        return typeof s.submitMixFeedback;
      })()
    `, sandbox);
    assert.equal(seeded, 'function');
  }

  // Test submitMixFeedback directly when playlist exists in aiPlaylistsStore by injecting via aiHome.renderAIHome or verifying with a small wrapper
  const patchedAiHub = aiHubSource.replace(
    'window.aiHome = {',
    'window.__seedAiPlaylist = (id, item) => aiPlaylistsStore.set(id, item);\n    window.aiHome = {'
  );
  const sb2 = createWebSandbox({
    fetchImpl,
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
  });
  vm.runInContext(patchedAiHub, sb2.sandbox, { filename: 'src/js/ai-hub.js' });
  sb2.window.__seedAiPlaylist('mix-1', { title: 'Chill Mix', mixKey: 'chill-vibes', songs: [] });

  const ok = await sb2.window.aiHome.submitMixFeedback('mix-1', { isLiked: true });
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/music/feedback');
  assert.equal(calls[0].auth, `Bearer ${TOKEN_1}`);
  assert.equal(calls[0].body.mixKey, 'chill-vibes');
});

// ---------------------------------------------------------------------------
// 3. lib/jsonStore.js anon-key fallback prevention
// ---------------------------------------------------------------------------

test('jsonStore.shouldUseRemote requires non-empty accessToken in production and falls back to local store without network calls', async () => {
  const prevRemote = process.env.DTUNES_REMOTE_TASTE;
  const prevToken = process.env.SUPABASE_ACCESS_TOKEN;
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;

  try {
    process.env.DTUNES_REMOTE_TASTE = '1';
    delete process.env.SUPABASE_ACCESS_TOKEN;

    assert.equal(store.shouldUseRemote(TEST_UUID, {}), false);
    assert.equal(store.shouldUseRemote(TEST_UUID, { accessToken: '' }), false);
    assert.equal(store.shouldUseRemote(TEST_UUID, { accessToken: '   ' }), false);
    assert.equal(store.shouldUseRemote('not-a-uuid', { accessToken: TOKEN_1 }), false);
    assert.equal(store.shouldUseRemote(TEST_UUID, { accessToken: TOKEN_1 }), true);

    globalThis.fetch = async (url, init) => {
      fetchCalls += 1;
      if (String(url).includes('/rest/v1/dtunes_history')) {
        return {
          ok: true,
          status: 200,
          json: async () => [{
            id: 1,
            user_id: TEST_UUID,
            track_id: 'remote-track-1',
            played_at: new Date().toISOString(),
            duration_ms: 210000,
            context: { mood: 'chill' },
            dtunes_tracks: {
              id: 'remote-track-1',
              title: 'Remote Song',
              artist: 'Remote Artist',
              album: 'Remote Album',
              duration_ms: 220000,
              metadata: { language: 'Hindi', year: 2024 },
            },
          }],
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    // Missing accessToken -> skips PostgREST completely (0 fetch calls) and falls back to local data
    const localSnapshot = await store.getRecommendationTasteData(TEST_UUID, { hours: 24 }, {});
    assert.equal(fetchCalls, 0);
    assert.equal(localSnapshot.profile.user_id, TEST_UUID);

    // Valid accessToken -> queries PostgREST and hydrates remote taste profile
    const remoteSnapshot = await store.getRecommendationTasteData(TEST_UUID, { hours: 24 }, { accessToken: TOKEN_1 });
    assert.equal(fetchCalls, 3);
    assert.ok(remoteSnapshot.profile.artist_scores_json['Remote Artist'] > 0);
    assert.ok(remoteSnapshot.profile.language_scores_json.Hindi > 0);
  } finally {
    globalThis.fetch = origFetch;
    if (prevRemote === undefined) delete process.env.DTUNES_REMOTE_TASTE;
    else process.env.DTUNES_REMOTE_TASTE = prevRemote;
    if (prevToken === undefined) delete process.env.SUPABASE_ACCESS_TOKEN;
    else process.env.SUPABASE_ACCESS_TOKEN = prevToken;
  }
});

// ---------------------------------------------------------------------------
// 4. Server strict auth (DTUNES_REQUIRE_AUTH=1) & playlist/artist-radio hydration
// ---------------------------------------------------------------------------

test('server routes enforce DTUNES_REQUIRE_AUTH=1 and hydrate remote taste on playlist & artist-radio', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevRemote = process.env.DTUNES_REMOTE_TASTE;
  const prevSupaUrl = process.env.SUPABASE_URL;
  const prevSupaKey = process.env.SUPABASE_ANON_KEY;
  const origFetch = globalThis.fetch;

  const postgrestCalls = [];

  try {
    process.env.DTUNES_REQUIRE_AUTH = '1';
    process.env.DTUNES_REMOTE_TASTE = '1';
    process.env.SUPABASE_URL = 'https://test-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'test-anon-key';

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.includes('/auth/v1/user')) {
        const auth = init.headers && (init.headers.Authorization || init.headers.authorization);
        if (auth === `Bearer ${TOKEN_1}`) {
          return { ok: true, status: 200, json: async () => ({ id: TEST_UUID }) };
        }
        return { ok: false, status: 401, json: async () => ({ error: 'invalid token' }) };
      }
      if (urlStr.includes('/rest/v1/')) {
        postgrestCalls.push({ url: urlStr, auth: init.headers && init.headers.authorization });
        if (urlStr.includes('/rest/v1/dtunes_history')) {
          return {
            ok: true,
            status: 200,
            json: async () => [{
              id: 7,
              user_id: TEST_UUID,
              track_id: 'hist-1',
              played_at: new Date().toISOString(),
              duration_ms: 200000,
              context: { mood: 'energetic' },
              dtunes_tracks: {
                id: 'hist-1',
                title: 'Hydrated Hit',
                artist: 'Arijit Singh',
                album: 'Best Of',
                duration_ms: 210000,
                metadata: { language: 'Hindi', year: 2023 },
              },
            }],
          };
        }
        return { ok: true, status: 200, json: async () => [] };
      }
      // JioSaavn external candidate fetch mock
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            results: [
              { id: 'saavn-1', name: 'Mock Song 1', primaryArtists: 'Arijit Singh', language: 'Hindi', duration: 200, downloadUrl: [], image: [] },
              { id: 'saavn-2', name: 'Mock Song 2', primaryArtists: 'Arijit Singh', language: 'Hindi', duration: 210, downloadUrl: [], image: [] },
            ],
          },
        }),
      };
    };

    const endpoints = [
      { method: 'POST', url: '/api/music/event', body: { userId: TEST_UUID, eventType: 'play_start', songSaavnId: 's1' }, expectedOk: 201 },
      { method: 'POST', url: '/api/music/mixes', body: { userId: TEST_UUID, limit: 15 }, expectedOk: 200 },
      { method: 'POST', url: '/api/music/autoplay', body: { userId: TEST_UUID, seedSongId: 's1', limit: 8 }, expectedOk: 200 },
      { method: 'POST', url: '/api/music/feedback', body: { userId: TEST_UUID, mixKey: 'mood', isLiked: true }, expectedOk: 200 },
      { method: 'GET', url: `/api/music/recommendations?userId=${TEST_UUID}&limit=15`, expectedOk: 200 },
      { method: 'GET', url: `/api/music/playlist?type=late-night&userId=${TEST_UUID}&limit=15`, expectedOk: 200 },
      { method: 'GET', url: `/api/music/artist-radio?artist=Arijit&userId=${TEST_UUID}&limit=15`, expectedOk: 200 },
    ];

    // Without Authorization header -> all 7 return 401
    for (const ep of endpoints) {
      const res = await invokeHandler(serverHandler, { method: ep.method, url: ep.url, body: ep.body });
      assert.equal(res.status, 401, `${ep.method} ${ep.url} should return 401 without Bearer token`);
    }

    // With valid Bearer token -> all 7 return 200 or 201
    for (const ep of endpoints) {
      const beforeCalls = postgrestCalls.length;
      const res = await invokeHandler(serverHandler, {
        method: ep.method,
        url: ep.url,
        headers: { authorization: `Bearer ${TOKEN_1}` },
        body: ep.body,
      });
      assert.equal(res.status, ep.expectedOk, `${ep.method} ${ep.url} should return ${ep.expectedOk} with valid Bearer token`);

      // Verify playlist and artist-radio hydrated remote taste with the user's Bearer token
      if (ep.url.startsWith('/api/music/playlist') || ep.url.startsWith('/api/music/artist-radio')) {
        const newCalls = postgrestCalls.slice(beforeCalls);
        assert.ok(newCalls.length >= 1, `${ep.url} must query remote PostgREST taste tables`);
        assert.ok(
          newCalls.every((c) => c.auth === `Bearer ${TOKEN_1}`),
          `${ep.url} must forward user Bearer token to PostgREST`
        );
      }
    }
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
  }
});

// ---------------------------------------------------------------------------
// 5. Cache-Control headers for /api/music/artist-radio in server.js & api/index.js
// ---------------------------------------------------------------------------

test('artist-radio returns private no-store cache headers when authenticated or personalized in server.js and api/index.js', async () => {
  const PRIVATE = 'no-store, private';
  const PUBLIC = 'public, s-maxage=300, stale-while-revalidate=600';

  // Direct helper checks: server.js
  assert.equal(
    serverHandler.apiCacheControl({ method: 'GET', url: '/api/music/artist-radio?artist=Arijit', headers: {} }, '/api/music/artist-radio', 200),
    PUBLIC
  );
  assert.equal(
    serverHandler.apiCacheControl({ method: 'GET', url: '/api/music/artist-radio?artist=Arijit&userId=anonymous', headers: {} }, '/api/music/artist-radio', 200),
    PUBLIC
  );
  assert.equal(
    serverHandler.apiCacheControl({ method: 'GET', url: `/api/music/artist-radio?artist=Arijit&userId=${TEST_UUID}`, headers: {} }, '/api/music/artist-radio', 200),
    PRIVATE
  );
  assert.equal(
    serverHandler.apiCacheControl({ method: 'GET', url: '/api/music/artist-radio?artist=Arijit', headers: { authorization: `Bearer ${TOKEN_1}` } }, '/api/music/artist-radio', 200),
    PRIVATE
  );

  // Direct helper checks: api/index.js
  assert.equal(
    vercelApiHandler.resolveApiCacheControl('GET', '/api/music/artist-radio', 200, { url: '/api/music/artist-radio?artist=Arijit', headers: {} }),
    PUBLIC
  );
  assert.equal(
    vercelApiHandler.resolveApiCacheControl('GET', '/api/music/artist-radio', 200, { url: '/api/music/artist-radio?artist=Arijit&userId=anonymous', headers: {} }),
    PUBLIC
  );
  assert.equal(
    vercelApiHandler.resolveApiCacheControl('GET', '/api/music/artist-radio', 200, { url: `/api/music/artist-radio?artist=Arijit&userId=${TEST_UUID}`, headers: {} }),
    PRIVATE
  );
  assert.equal(
    vercelApiHandler.resolveApiCacheControl('GET', '/api/music/artist-radio', 200, { url: '/api/music/artist-radio?artist=Arijit', headers: { authorization: `Bearer ${TOKEN_1}` } }),
    PRIVATE
  );

  // End-to-end check through api/index.js handler
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const origFetch = globalThis.fetch;
  try {
    delete process.env.DTUNES_REQUIRE_AUTH;
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/search/artists')) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { results: [{ id: 'art-1' }] } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            topSongs: [
              { id: 'saavn-1', name: 'Mock Song 1', primaryArtists: 'Arijit Singh', language: 'Hindi', duration: 200, downloadUrl: [], image: [] },
            ],
            results: [
              { id: 'saavn-1', name: 'Mock Song 1', primaryArtists: 'Arijit Singh', language: 'Hindi', duration: 200, downloadUrl: [], image: [] },
            ],
          },
        }),
      };
    };

    const anonRes = await invokeHandler(vercelApiHandler, {
      method: 'GET',
      url: '/api/music/artist-radio?artist=Arijit',
    });
    assert.equal(anonRes.status, 200);
    assert.equal(anonRes.headers['cache-control'], PUBLIC);

    const authRes = await invokeHandler(vercelApiHandler, {
      method: 'GET',
      url: '/api/music/artist-radio?artist=Arijit',
      headers: { authorization: `Bearer ${TOKEN_1}` },
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.headers['cache-control'], PRIVATE);

    const userRes = await invokeHandler(vercelApiHandler, {
      method: 'GET',
      url: `/api/music/artist-radio?artist=Arijit&userId=${TEST_UUID}`,
    });
    assert.equal(userRes.status, 200);
    assert.equal(userRes.headers['cache-control'], PRIVATE);

    const playlistRes = await invokeHandler(vercelApiHandler, {
      method: 'GET',
      url: `/api/music/playlist?type=late-night&userId=${TEST_UUID}`,
    });
    assert.equal(playlistRes.status, 200);
    assert.equal(playlistRes.headers['cache-control'], PRIVATE);
  } finally {
    globalThis.fetch = origFetch;
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
  }
});

// ---------------------------------------------------------------------------
// 6. Web bundle load order verification
// ---------------------------------------------------------------------------

test('scripts/build-web.mjs includes src/js/musicAuth.js after dverseClient.js and before music API callers', () => {
  const buildScript = fs.readFileSync(path.join(ROOT, 'scripts/build-web.mjs'), 'utf8');
  const dverseIdx = buildScript.indexOf("'src/js/dverseClient.js'");
  const musicAuthIdx = buildScript.indexOf("'src/js/musicAuth.js'");
  const aiIdx = buildScript.indexOf("'src/js/ai.js'");
  const recIdx = buildScript.indexOf("'src/js/recommendationClient.js'");
  const aiHubIdx = buildScript.indexOf("'src/js/ai-hub.js'");

  assert.ok(dverseIdx !== -1, 'dverseClient.js must be in jsOrder');
  assert.ok(musicAuthIdx !== -1, 'musicAuth.js must be in jsOrder');
  assert.ok(dverseIdx < musicAuthIdx, 'musicAuth.js must load after dverseClient.js');
  assert.ok(musicAuthIdx < aiIdx, 'musicAuth.js must load before ai.js');
  assert.ok(musicAuthIdx < recIdx, 'musicAuth.js must load before recommendationClient.js');
  assert.ok(musicAuthIdx < aiHubIdx, 'musicAuth.js must load before ai-hub.js');
});
