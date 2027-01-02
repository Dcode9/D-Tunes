'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const serverHandler = require('../server');
const vercelApiHandler = require('../api/index');
const saavnClient = require('../lib/saavnClient');
const store = require('../lib/jsonStore');
const { recommendationDeps } = require('../lib/recommendationRoutes');

const VALID_PLAYLIST_HTML = `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: {
    pageProps: {
      state: {
        data: {
          entity: {
            name: 'Recovered Mix',
            trackList: [
              { title: 'Sunrise Drive', subtitle: 'LoFi Collective' },
            ],
          },
        },
      },
    },
  },
})}</script></body></html>`;

function createMockReqRes({ method = 'GET', url = '/', headers = {}, body = undefined } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', ...headers };
  req.body = body;
  req.complete = true;
  req.resume = () => {};

  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.writableEnded = false;
  res.writableFinished = false;
  res.destroyed = false;
  res.rawChunks = [];
  res.getHeader = (key) => res.headers[String(key).toLowerCase()];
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

test('GET /api/music/spotify-playlist aborts hung upstream within stage timeout and returns 504 with no-store, private', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;
  const prevTimeout = process.env.SPOTIFY_PROXY_TIMEOUT_MS;
  process.env.SPOTIFY_PROXY_TIMEOUT_MS = '50';

  let observedSignal = null;
  global.fetch = (_url, init) => new Promise((_resolve, reject) => {
    observedSignal = init && init.signal;
    assert.ok(observedSignal, 'Spotify fetch must receive linked AbortSignal');
    observedSignal.addEventListener('abort', () => {
      reject(observedSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }, { once: true });
  });

  try {
    const startedAt = Date.now();
    const { req, res } = createMockReqRes({
      method: 'GET',
      url: `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/hungPlaylist1')}`,
      headers: { 'x-forwarded-for': '198.51.100.70' },
    });
    await vercelApiHandler(req, res);
    const elapsed = Date.now() - startedAt;

    assert.equal(res.statusCode, 504);
    assert.equal(res.headers['cache-control'], 'no-store, private');
    assert.equal(observedSignal.aborted, true);
    assert.ok(elapsed < 1000, `hung Spotify fetch should abort promptly, took ${elapsed}ms`);
    assert.equal(serverHandler._spotifyProxy.spotifyPlaylistCache.size, 0, 'timed-out fetch must not populate cache');
  } finally {
    if (prevTimeout === undefined) delete process.env.SPOTIFY_PROXY_TIMEOUT_MS;
    else process.env.SPOTIFY_PROXY_TIMEOUT_MS = prevTimeout;
    global.fetch = originalFetch;
  }
});

test('GET /api/music/spotify-playlist returns 502 with no-store, private on missing or malformed __NEXT_DATA__ and recovers on retry', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;
  let callCount = 0;

  global.fetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return new Response('<html><body>No next data here</body></html>', { status: 200 });
    }
    if (callCount === 2) {
      return new Response('<html><body><script id="__NEXT_DATA__" type="application/json">{broken json</script></body></html>', { status: 200 });
    }
    return new Response(VALID_PLAYLIST_HTML, { status: 200 });
  };

  try {
    const targetUrl = `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/parseGuard1')}`;

    const missing = createMockReqRes({ method: 'GET', url: targetUrl, headers: { 'x-forwarded-for': '198.51.100.71' } });
    await vercelApiHandler(missing.req, missing.res);
    assert.equal(missing.res.statusCode, 502);
    assert.equal(missing.res.headers['cache-control'], 'no-store, private');
    assert.equal(serverHandler._spotifyProxy.spotifyPlaylistCache.size, 0);

    const malformed = createMockReqRes({ method: 'GET', url: targetUrl, headers: { 'x-forwarded-for': '198.51.100.71' } });
    await vercelApiHandler(malformed.req, malformed.res);
    assert.equal(malformed.res.statusCode, 502);
    assert.equal(malformed.res.headers['cache-control'], 'no-store, private');
    assert.equal(serverHandler._spotifyProxy.spotifyPlaylistCache.size, 0);

    const recovered = createMockReqRes({ method: 'GET', url: targetUrl, headers: { 'x-forwarded-for': '198.51.100.71' } });
    await vercelApiHandler(recovered.req, recovered.res);
    assert.equal(recovered.res.statusCode, 200);
    assert.equal(recovered.res.json.ok, true);
    assert.equal(recovered.res.json.title, 'Recovered Mix');
    assert.equal(recovered.res.json.tracks.length, 1);
    assert.match(recovered.res.headers['cache-control'], /public, s-maxage=86400/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('GET /api/music/spotify-playlist aborts in-flight upstream fetch on client disconnect via req._dtunesRequestContext', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;

  let fetchStarted = false;
  let fetchAborted = false;
  global.fetch = (_url, init) => {
    fetchStarted = true;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        fetchAborted = true;
        reject(init.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
    });
  };

  try {
    const { req, res } = createMockReqRes({
      method: 'GET',
      url: `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/disconnectTest1')}`,
      headers: { 'x-forwarded-for': '198.51.100.72' },
    });

    const pending = vercelApiHandler(req, res);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetchStarted, true);
    res.emit('close');
    await pending;
    assert.equal(fetchAborted, true, 'client disconnect must abort in-flight Spotify fetch');
  } finally {
    global.fetch = originalFetch;
  }
});

test('hung Supabase PostgREST endpoint aborts within stage timeout and falls back to local taste data', async () => {
  const userId = '22222222-3333-4444-8555-666666666666';
  const localProfile = store.getTasteProfile(userId);
  let abortedCount = 0;

  const hungFetch = (_url, init = {}) => new Promise((_resolve, reject) => {
    assert.ok(init.signal, 'PostgREST fetch must receive an AbortSignal');
    if (init.signal.aborted) {
      abortedCount += 1;
      reject(init.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    init.signal.addEventListener('abort', () => {
      abortedCount += 1;
      reject(init.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }, { once: true });
  });

  const startedAt = Date.now();
  const snapshot = await store.getRecommendationTasteData(
    userId,
    { hours: 24 },
    { enabled: true, fetch: hungFetch, timeoutMs: 60 }
  );
  const elapsed = Date.now() - startedAt;

  assert.equal(abortedCount, 1, 'RPC PostgREST fetch must abort on stage timeout');
  assert.ok(elapsed < 1000, `hung PostgREST read should abort promptly, took ${elapsed}ms`);
  assert.deepEqual(snapshot.profile, { ...localProfile, user_id: userId });
  assert.ok(Array.isArray(snapshot.recentEvents));
  assert.ok(Array.isArray(snapshot.userSongScores));
});

test('recommendationDeps threads signal and deadlineMs into getRecommendationTasteData', async () => {
  const ac = new AbortController();
  const expectedDeadline = Date.now() + 4500;
  let observedDeps = null;

  const customStore = {
    getRecommendationTasteData: async (_userId, _opts, deps) => {
      observedDeps = deps;
      return {
        profile: { user_id: 'u-1', artist_scores_json: { 'Test Artist': 10 } },
        recentEvents: [],
        userSongScores: [],
      };
    },
    getTasteProfile: () => ({}),
    getRecentEvents: () => [],
    getUserSongScores: () => [],
  };

  await recommendationDeps({}, {
    storeMod: customStore,
    userId: 'u-1',
    accessToken: 'tok-abc',
    signal: ac.signal,
    deadlineMs: expectedDeadline,
  });

  assert.ok(observedDeps, 'getRecommendationTasteData should be invoked');
  assert.equal(observedDeps.accessToken, 'tok-abc');
  assert.equal(observedDeps.signal, ac.signal);
  assert.equal(observedDeps.deadlineMs, expectedDeadline);
});

test('total JioSaavn outage skips caching empty trending list and returns 503 no-store, then recovers to 200 public', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const originalFetch = global.fetch;
  let outage = true;
  let fetchCalls = 0;

  global.fetch = async (url) => {
    fetchCalls += 1;
    if (outage) {
      throw new Error('upstream mirror down');
    }
    const strUrl = String(url);
    if (strUrl.includes('/playlists')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            songs: [
              {
                id: 'trend-1',
                name: 'Trending Anthem',
                primaryArtists: 'Chart Topper',
                album: { name: 'Top Hits' },
                duration: 210,
                language: 'english',
                image: [{ quality: '500x500', url: 'https://c.saavncdn.com/1.jpg' }],
                downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/trend-1.mp4' }],
              },
            ],
          },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { results: [] } }),
    };
  };

  try {
    // 1. Outage: GET /api/catalog/trending returns 503 with no-store, private
    const first = createMockReqRes({ method: 'GET', url: '/api/catalog/trending?limit=10' });
    await vercelApiHandler(first.req, first.res);
    assert.equal(first.res.statusCode, 503);
    assert.equal(first.res.headers['cache-control'], 'no-store, private');
    assert.equal(first.res.json.success, false);
    assert.deepEqual(first.res.json.data.songs, []);

    const callsAfterOutage = fetchCalls;
    assert.ok(callsAfterOutage > 0);

    // 2. Recovery: empty outage result was NOT cached in responseCache, so next call fetches fresh songs
    outage = false;
    saavnClient.resetCircuitBreaker();

    const recovered = createMockReqRes({ method: 'GET', url: '/api/catalog/trending?limit=10' });
    await vercelApiHandler(recovered.req, recovered.res);
    assert.equal(recovered.res.statusCode, 200);
    assert.match(recovered.res.headers['cache-control'], /public,\s*s-maxage=\d+,\s*stale-while-revalidate=86400/);
    assert.equal(recovered.res.json.success, true);
    assert.equal(recovered.res.json.data.songs.length, 1);
    assert.equal(recovered.res.json.data.songs[0].saavn_id, 'trend-1');
    assert.ok(fetchCalls > callsAfterOutage, 'recovery request must hit upstream rather than serving cached []');
  } finally {
    global.fetch = originalFetch;
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
  }
});

test('lib/jsonStore enforces caps, omits embedded song blobs in user_events, and flushes asynchronously without fs.writeFileSync', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-jsonstore-test-'));
  const origCwd = process.cwd();
  const prevEnv = {
    VERCEL: process.env.VERCEL,
    DTUNES_STORE_MAX_USER_EVENTS: process.env.DTUNES_STORE_MAX_USER_EVENTS,
    DTUNES_STORE_MAX_SONGS: process.env.DTUNES_STORE_MAX_SONGS,
    DTUNES_STORE_MAX_USER_SONG_SCORES: process.env.DTUNES_STORE_MAX_USER_SONG_SCORES,
    DTUNES_STORE_SAVE_DEBOUNCE_MS: process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS,
  };

  delete process.env.VERCEL;
  process.env.DTUNES_STORE_MAX_USER_EVENTS = '5';
  process.env.DTUNES_STORE_MAX_SONGS = '4';
  process.env.DTUNES_STORE_MAX_USER_SONG_SCORES = '4';
  process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS = '15';

  process.chdir(tmpDir);
  store.clearStoreCache();

  const origWriteFileSync = fs.writeFileSync;
  const origPromisesWriteFile = fs.promises.writeFile;
  let syncWriteCalls = 0;
  let activeAsyncWrites = 0;
  let maxConcurrentAsyncWrites = 0;
  let asyncWriteCalls = 0;

  fs.writeFileSync = (...args) => {
    syncWriteCalls += 1;
    return origWriteFileSync.apply(fs, args);
  };
  fs.promises.writeFile = async (...args) => {
    asyncWriteCalls += 1;
    activeAsyncWrites += 1;
    maxConcurrentAsyncWrites = Math.max(maxConcurrentAsyncWrites, activeAsyncWrites);
    try {
      await new Promise((r) => setTimeout(r, 10));
      return await origPromisesWriteFile.apply(fs.promises, args);
    } finally {
      activeAsyncWrites -= 1;
    }
  };

  try {
    for (let i = 1; i <= 10; i += 1) {
      store.recordEvent({
        userId: 'bounded-user',
        song: {
          saavn_id: `song-${i}`,
          title: `Track ${i}`,
          primary_artists: `Artist ${i}`,
          duration_seconds: 200,
        },
        eventType: 'play_complete',
        playDurationSeconds: 195,
        songDurationSeconds: 200,
      });
    }

    assert.equal(syncWriteCalls, 0, 'recordEvent must never call fs.writeFileSync');

    const inMemory = store.load();
    assert.equal(inMemory.user_events.length, 5, 'user_events must be capped at 5');
    assert.equal(inMemory.songs.length, 4, 'songs must be capped at 4');
    assert.equal(inMemory.user_song_scores.length, 4, 'user_song_scores must be capped at 4');

    // Oldest events evicted; newest retained without embedded song blobs
    for (const ev of inMemory.user_events) {
      assert.equal('song' in ev, false, 'stored user_events must omit embedded song blob');
      assert.ok(typeof ev.song_id === 'number');
    }

    // Recent events still join song metadata via song_id
    const recent = store.getRecentEvents('bounded-user', 24);
    assert.equal(recent.length, 5);
    assert.equal(recent[recent.length - 1].song.saavn_id, 'song-10');

    // Wait for debounced async flush
    await store.flushStore();
    assert.ok(asyncWriteCalls >= 1, 'debounced flush should write asynchronously');
    assert.equal(maxConcurrentAsyncWrites, 1, 'async flushes must be serialized one at a time');

    const dataFile = path.join(tmpDir, 'data', 'recommendations.json');
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.equal(persisted.user_events.length, 5);
    assert.equal('song' in persisted.user_events[0], false);

    // Read-only / failing filesystem must never throw unhandled rejections
    fs.promises.writeFile = async () => {
      const err = new Error('EROFS: read-only file system');
      err.code = 'EROFS';
      throw err;
    };
    store.recordEvent({
      userId: 'bounded-user',
      song: { saavn_id: 'song-11', title: 'Track 11', primary_artists: 'Artist 11' },
      eventType: 'play_start',
    });
    await store.flushStore();
  } finally {
    fs.writeFileSync = origWriteFileSync;
    fs.promises.writeFile = origPromisesWriteFile;
    store.clearStoreCache();
    process.chdir(origCwd);
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonStore: evicts least-recently-updated user_taste_profiles and strips untrusted raw_metadata_json blobs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-taste-cap-'));
  const origCwd = process.cwd();
  const prevMaxProfiles = process.env.DTUNES_STORE_MAX_USER_TASTE_PROFILES;
  const prevDebounce = process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS;

  try {
    process.chdir(tmpDir);
    process.env.DTUNES_STORE_MAX_USER_TASTE_PROFILES = '3';
    process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS = '10';
    store.clearStoreCache();

    for (let i = 1; i <= 6; i += 1) {
      store.recordEvent({
        userId: `taste-user-${i}`,
        song: {
          saavn_id: `song-${i}`,
          title: `Song ${i}`,
          primary_artists: `Artist ${i}`,
          language: 'hindi',
          raw: { hugeBlob: 'X'.repeat(50000) },
          raw_metadata_json: { hugeBlob: 'Y'.repeat(50000) },
        },
        eventType: 'play_start',
      });
    }

    await store.flushStore();
    const persisted = JSON.parse(fs.readFileSync(path.join(tmpDir, 'data', 'recommendations.json'), 'utf8'));
    assert.equal(persisted.user_taste_profiles.length, 3, 'user_taste_profiles must be capped at 3');
    const survivingUsers = persisted.user_taste_profiles.map((p) => p.user_id);
    assert.deepEqual(survivingUsers, ['taste-user-4', 'taste-user-5', 'taste-user-6']);
    assert.ok(persisted.user_taste_profiles.every((p) => typeof p.updated_at === 'string' && p.updated_at.length > 0));
    assert.equal(JSON.stringify(persisted.songs).includes('hugeBlob'), false, 'raw song blobs must not be persisted in raw_metadata_json');
  } finally {
    store.clearStoreCache();
    process.chdir(origCwd);
    if (prevMaxProfiles === undefined) delete process.env.DTUNES_STORE_MAX_USER_TASTE_PROFILES;
    else process.env.DTUNES_STORE_MAX_USER_TASTE_PROFILES = prevMaxProfiles;
    if (prevDebounce === undefined) delete process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS;
    else process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS = prevDebounce;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonStore: defers taste rebuilds lazily with exact parity after eviction and zero per-write Array.sort calls at caps', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-lazy-taste-'));
  const origCwd = process.cwd();
  const prevEnv = {
    DTUNES_STORE_MAX_USER_EVENTS: process.env.DTUNES_STORE_MAX_USER_EVENTS,
    DTUNES_STORE_MAX_SONGS: process.env.DTUNES_STORE_MAX_SONGS,
    DTUNES_STORE_MAX_USER_SONG_SCORES: process.env.DTUNES_STORE_MAX_USER_SONG_SCORES,
    DTUNES_STORE_MAX_USER_TASTE_PROFILES: process.env.DTUNES_STORE_MAX_USER_TASTE_PROFILES,
    DTUNES_STORE_SAVE_DEBOUNCE_MS: process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS,
  };

  process.chdir(tmpDir);
  process.env.DTUNES_STORE_MAX_USER_EVENTS = '6';
  process.env.DTUNES_STORE_MAX_SONGS = '5';
  process.env.DTUNES_STORE_MAX_USER_SONG_SCORES = '5';
  process.env.DTUNES_STORE_MAX_USER_TASTE_PROFILES = '4';
  process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS = '60000';
  store.clearStoreCache();

  // Seed store at cap first
  for (let i = 1; i <= 6; i += 1) {
    store.recordEvent({
      userId: i <= 3 ? 'user-evict' : `user-other-${i}`,
      song: {
        saavn_id: `seed-${i}`,
        title: `Seed ${i}`,
        primary_artists: i <= 3 ? 'Old Artist' : `Artist ${i}`,
        language: i <= 3 ? 'tamil' : 'hindi',
        album: `Album ${i}`,
        year: 2020,
      },
      eventType: 'play_complete',
    });
  }

  const origSort = Array.prototype.sort;
  let sortCalls = 0;
  Array.prototype.sort = function (...args) {
    sortCalls += 1;
    return origSort.apply(this, args);
  };

  try {
    // Write 8 more events at steady-state caps: old 'user-evict' events should be evicted
    for (let i = 1; i <= 8; i += 1) {
      store.recordEvent({
        userId: 'user-evict',
        song: {
          saavn_id: `new-${i}`,
          title: `New ${i}`,
          primary_artists: 'New Artist',
          language: 'punjabi',
          album: 'New Album',
          year: 2024,
        },
        eventType: 'play_complete',
      });
    }

    assert.equal(sortCalls, 0, 'steady-state recordEvent at caps must not call Array.prototype.sort');

    const data = store.load();
    assert.equal(data.user_events.length, 6);
    assert.equal(data.songs.length, 5);
    assert.equal(data.user_song_scores.length, 5);

    // Lazy getTasteProfile must reflect only surviving events (no evicted 'Old Artist' / 'tamil')
    const profile = store.getTasteProfile('user-evict');
    assert.equal(profile.language_scores_json.tamil, undefined, 'evicted events must not appear in lazy taste profile');
    assert.ok(profile.language_scores_json.punjabi > 0, 'surviving events must be reflected in lazy taste profile');
    assert.ok(profile.artist_scores_json['New Artist'] > 0);
    assert.equal(profile.artist_scores_json['Old Artist'], undefined);
  } finally {
    Array.prototype.sort = origSort;
    store.clearStoreCache();
    process.chdir(origCwd);
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

