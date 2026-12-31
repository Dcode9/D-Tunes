'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const aiSource = fs.readFileSync(path.join(ROOT, 'src/js/ai.js'), 'utf8');
const recClientSource = fs.readFileSync(path.join(ROOT, 'src/js/recommendationClient.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src/js/ai-hub.js'), 'utf8');
const musicAuthSource = fs.readFileSync(path.join(ROOT, 'src/js/musicAuth.js'), 'utf8');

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

test('musicAuth.withAuth adds a Bearer token only when a session token exists', () => {
  const { sandbox } = createWebSandbox({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const bare = vm.runInContext('window.musicAuth.withAuth({ "content-type": "application/json" })', sandbox);
  assert.equal(bare.Authorization, undefined, 'signed-out listeners must send no Authorization header');
  assert.equal(bare['content-type'], 'application/json');

  const signedIn = createWebSandbox({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
  });
  const withToken = vm.runInContext('window.musicAuth.withAuth({ "content-type": "application/json" })', signedIn.sandbox);
  assert.equal(withToken.Authorization, `Bearer ${TOKEN_1}`);
  assert.equal(vm.runInContext('window.musicAuth.getUserId()', signedIn.sandbox), TEST_UUID);
  assert.equal(vm.runInContext('window.musicAuth.getAccessToken()', signedIn.sandbox), TOKEN_1);
});




// ---------------------------------------------------------------------------
// 2. Web callers: ai.js, recommendationClient.js, ai-hub.js
// ---------------------------------------------------------------------------

test('ai.js postMusicApi forwards the signed-in listener Bearer token and omits it when signed out', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {} });
    return { ok: true, status: 200, json: async () => ({ mixes: [{ title: 'Mix', songs: [{ id: 's1', title: 'Song', artist: 'Artist' }] }] }) };
  };

  const signedIn = createWebSandbox({ fetchImpl, cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } } });
  vm.runInContext(aiSource, signedIn.sandbox, { filename: 'src/js/ai.js' });
  await signedIn.window.ai.fetchServerMixes({ userId: TEST_UUID, limit: 5 });

  const authed = calls.find((c) => c.url.includes('/api/music/mixes'));
  assert.ok(authed, 'mixes call must be made');
  assert.equal(authed.headers.Authorization, `Bearer ${TOKEN_1}`);

  calls.length = 0;
  const signedOut = createWebSandbox({ fetchImpl });
  vm.runInContext(aiSource, signedOut.sandbox, { filename: 'src/js/ai.js' });
  await signedOut.window.ai.fetchServerMixes({ userId: 'anon_local_1', limit: 5 });

  const anon = calls.find((c) => c.url.includes('/api/music/mixes'));
  assert.ok(anon, 'signed-out mixes call must still be made');
  assert.equal(anon.headers.Authorization, undefined, 'signed-out listeners must keep sending no token');
});

test('server identifies a signed-in listener from its Bearer token while auth stays optional', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevSupaUrl = process.env.SUPABASE_URL;
  const prevSupaKey = process.env.SUPABASE_ANON_KEY;
  const origFetch = globalThis.fetch;

  try {
    delete process.env.DTUNES_REQUIRE_AUTH;
    process.env.SUPABASE_URL = 'https://test-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'test-anon-key';

    globalThis.fetch = async (url, init = {}) => {
      if (String(url).includes('/auth/v1/user')) {
        const auth = init.headers && (init.headers.Authorization || init.headers.authorization);
        return auth === `Bearer ${TOKEN_1}`
          ? { ok: true, status: 200, json: async () => ({ id: TEST_UUID }) }
          : { ok: false, status: 401, json: async () => ({ error: 'invalid token' }) };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    // Signed in: the verified token wins over the client-supplied id.
    const authed = await invokeHandler(serverHandler, {
      method: 'POST',
      url: '/api/music/event',
      headers: { authorization: `Bearer ${TOKEN_1}` },
      body: { userId: 'some-other-client-id', eventType: 'play_start', songSaavnId: 's1' },
    });
    assert.equal(authed.status, 201);
    assert.equal(authed.json.event.user_id, TEST_UUID);

    // Signed out: unchanged behaviour, the supplied id is still used.
    const anon = await invokeHandler(serverHandler, {
      method: 'POST',
      url: '/api/music/event',
      body: { userId: TEST_UUID, eventType: 'play_start', songSaavnId: 's2' },
    });
    assert.equal(anon.status, 201);
    assert.equal(anon.json.event.user_id, TEST_UUID);

    // Bad token: falls back to the supplied id instead of rejecting the request.
    const badToken = await invokeHandler(serverHandler, {
      method: 'POST',
      url: '/api/music/event',
      headers: { authorization: 'Bearer invalid-token-value-1234567890' },
      body: { userId: TEST_UUID, eventType: 'play_start', songSaavnId: 's3' },
    });
    assert.equal(badToken.status, 201);
    assert.equal(badToken.json.event.user_id, TEST_UUID);
  } finally {
    globalThis.fetch = origFetch;
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevSupaUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupaUrl;
    if (prevSupaKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevSupaKey;
  }
});




test('/api/music/mixes serves a guest no mixes at all and never the hardcoded fallback list', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevSupaUrl = process.env.SUPABASE_URL;
  const prevSupaKey = process.env.SUPABASE_ANON_KEY;
  const origFetch = globalThis.fetch;

  try {
    delete process.env.DTUNES_REQUIRE_AUTH;
    process.env.SUPABASE_URL = 'https://test-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'test-anon-key';

    globalThis.fetch = async (url, init = {}) => {
      if (String(url).includes('/auth/v1/user')) {
        const auth = init.headers && (init.headers.Authorization || init.headers.authorization);
        return auth === `Bearer ${TOKEN_1}`
          ? { ok: true, status: 200, json: async () => ({ id: TEST_UUID }) }
          : { ok: false, status: 401, json: async () => ({ error: 'invalid token' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { results: [{ id: 'saavn-1', name: 'Mock Song', primaryArtists: 'Arijit Singh', language: 'Hindi', duration: 200, downloadUrl: [], image: [] }] } }),
      };
    };

    // No token at all: a guest, even with a client-supplied id.
    const guest = await invokeHandler(serverHandler, {
      method: 'POST',
      url: '/api/music/mixes',
      body: { userId: TEST_UUID, limit: 15 },
    });
    assert.equal(guest.status, 401);
    assert.equal(guest.json.code, 'auth_required');
    assert.deepEqual(guest.json.mixes, []);
    const serialized = JSON.stringify(guest.json);
    for (const fallbackTitle of ['Midnight Velvet', 'Sun-Drenched Waves']) {
      assert.equal(serialized.includes(fallbackTitle), false, `guest response must not carry the fallback mix ${fallbackTitle}`);
    }

    // A token that does not verify is also a guest, not a signed-in listener.
    const badToken = await invokeHandler(serverHandler, {
      method: 'POST',
      url: '/api/music/mixes',
      headers: { authorization: 'Bearer invalid-token-value-1234567890' },
      body: { userId: TEST_UUID, limit: 15 },
    });
    assert.equal(badToken.status, 401);
    assert.deepEqual(badToken.json.mixes, []);

    // Signed-in: unchanged, mixes are generated.
    const signedIn = await invokeHandler(serverHandler, {
      method: 'POST',
      url: '/api/music/mixes',
      headers: { authorization: `Bearer ${TOKEN_1}` },
      body: { userId: TEST_UUID, limit: 15 },
    });
    assert.equal(signedIn.status, 200, 'signed-in call must not be gated');
    assert.ok(Array.isArray(signedIn.json.mixes), 'signed-in call must return a mixes array');
    assert.notEqual(signedIn.json.code, 'auth_required');
  } finally {
    globalThis.fetch = origFetch;
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevSupaUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupaUrl;
    if (prevSupaKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevSupaKey;
  }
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

    // Valid accessToken -> attempts RPC first, then falls back to 7 PostgREST table queries when mock returns []
    store.clearTasteCache();
    const remoteSnapshot = await store.getRecommendationTasteData(TEST_UUID, { hours: 24 }, { accessToken: TOKEN_1 });
    assert.equal(fetchCalls, 8);
    assert.ok(remoteSnapshot.profile.artist_scores_json['Remote Artist'] > 0);
    assert.ok(remoteSnapshot.profile.language_scores_json.Hindi > 0);
  } finally {
    store.clearTasteCache();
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
      store.clearTasteCache();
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
    store.clearTasteCache();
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
    let returnEmpty = false;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          results: returnEmpty
            ? []
            : [{
                id: 'radio-1',
                name: 'Radio Track',
                primaryArtists: 'Arijit',
                duration: 210,
                image: [{ quality: '500x500', url: 'https://c.saavncdn.com/r1.jpg' }],
                downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/r1.mp4' }],
              }],
        },
      }),
    });

    const anonRes = await invokeHandler(vercelApiHandler, {
      method: 'GET',
      url: '/api/music/artist-radio?artist=Arijit',
    });
    assert.equal(anonRes.status, 200);
    assert.equal(anonRes.headers['cache-control'], PUBLIC);

    returnEmpty = true;
    require('../lib/saavnClient').clearCache();
    const origGetLocalCandidates = store.getLocalCandidates;
    store.getLocalCandidates = () => [];
    let emptyAnonRes;
    try {
      emptyAnonRes = await invokeHandler(vercelApiHandler, {
        method: 'GET',
        url: '/api/music/artist-radio?artist=UnknownEmptyArtist999',
      });
    } finally {
      store.getLocalCandidates = origGetLocalCandidates;
      returnEmpty = false;
      require('../lib/saavnClient').clearCache();
    }
    assert.equal(emptyAnonRes.status, 200);
    assert.deepEqual(emptyAnonRes.json.songs, []);
    assert.equal(emptyAnonRes.headers['cache-control'], PRIVATE);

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

