'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const apiHandler = require('../api/index');
const aiClient = require('../lib/aiClient');
const lyricsService = require('../lib/lyricsService');
const saavnClient = require('../lib/saavnClient');
const store = require('../lib/jsonStore');

function createMockReqRes(method, urlPath, headers = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = urlPath;
  req.headers = { host: 'localhost:3000', ...headers };
  req.resume = () => {};

  const response = {
    statusCode: null,
    headers: {},
    body: Buffer.alloc(0),
    ended: false,
  };

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  const res = {
    statusCode: 200,
    setHeader(name, value) {
      response.headers[String(name).toLowerCase()] = value;
    },
    writeHead(statusCode, statusMessage, hdrs) {
      let actualHeaders = hdrs;
      if (statusMessage && typeof statusMessage === 'object' && !Array.isArray(statusMessage)) {
        actualHeaders = statusMessage;
      }
      response.statusCode = statusCode;
      res.statusCode = statusCode;
      if (actualHeaders) {
        for (const [k, v] of Object.entries(actualHeaders)) {
          response.headers[String(k).toLowerCase()] = v;
        }
      }
      return res;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        response.body = Buffer.concat([response.body, buf]);
      }
      response.ended = true;
      resolveDone(response);
    },
  };

  return { req, res, done };
}

function createAbortableHangingFetch() {
  const calls = [];
  const fetchImpl = (url, options = {}) => {
    calls.push({ url, options });
    return new Promise((_, reject) => {
      const signal = options && options.signal;
      const keepAlive = setTimeout(() => {}, 60_000);
      const finish = (err) => {
        clearTimeout(keepAlive);
        reject(err);
      };
      if (!signal) return;
      if (signal.aborted) {
        finish(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        return;
      }
      signal.addEventListener('abort', () => {
        finish(signal.reason || Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
      }, { once: true });
    });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('Spotify embed fetch aborts within 4.5s and returns HTTP 504 with no-store, private', async () => {
  const originalFetch = global.fetch;
  const hangingFetch = createAbortableHangingFetch();
  global.fetch = hangingFetch;
  try {
    const start = Date.now();
    const { req, res, done } = createMockReqRes(
      'GET',
      '/api/music/spotify-playlist?url=https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'
    );
    await apiHandler(req, res);
    const out = await done;
    const elapsed = Date.now() - start;

    assert.equal(hangingFetch.calls.length, 1);
    assert.ok(hangingFetch.calls[0].options.signal, 'must pass AbortSignal to Spotify fetch');
    assert.ok(elapsed >= 4000 && elapsed < 6000, `expected timeout near 4500ms, got ${elapsed}ms`);
    assert.equal(out.statusCode, 504);
    assert.equal(out.headers['cache-control'], 'no-store, private');
  } finally {
    global.fetch = originalFetch;
  }
});

test('Spotify embed parse errors return HTTP 502 with no-store, private; empty tracks return 200 no-store; valid tracks return 200 public cache', async () => {
  const originalFetch = global.fetch;
  try {
    // Malformed __NEXT_DATA__ JSON
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => '<html><script id="__NEXT_DATA__" type="application/json">{not valid json</script></html>',
    });
    {
      const { req, res, done } = createMockReqRes(
        'GET',
        '/api/music/spotify-playlist?url=https://open.spotify.com/playlist/abc123'
      );
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 502);
      assert.equal(out.headers['cache-control'], 'no-store, private');
    }

    // Missing __NEXT_DATA__ script tag
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => '<html><body>Changed markup</body></html>',
    });
    {
      const { req, res, done } = createMockReqRes(
        'GET',
        '/api/music/spotify-playlist?url=https://open.spotify.com/playlist/abc123'
      );
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 502);
      assert.equal(out.headers['cache-control'], 'no-store, private');
    }

    // Valid __NEXT_DATA__ but zero tracks
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { pageProps: { state: { data: { entity: { name: 'Empty List', trackList: [] } } } } },
      })}</script></html>`,
    });
    {
      const { req, res, done } = createMockReqRes(
        'GET',
        '/api/music/spotify-playlist?url=https://open.spotify.com/playlist/abc123'
      );
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 200);
      assert.equal(out.headers['cache-control'], 'no-store, private');
      const json = JSON.parse(out.body.toString('utf8'));
      assert.deepEqual(json.tracks, []);
    }

    // Valid __NEXT_DATA__ with tracks
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          pageProps: {
            state: {
              data: {
                entity: {
                  name: 'Hits',
                  trackList: [{ title: 'Song A', subtitle: 'Artist A' }],
                },
              },
            },
          },
        },
      })}</script></html>`,
    });
    {
      const { req, res, done } = createMockReqRes(
        'GET',
        '/api/music/spotify-playlist?url=https://open.spotify.com/playlist/abc123'
      );
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 200);
      assert.match(out.headers['cache-control'], /s-maxage=86400/);
      const json = JSON.parse(out.body.toString('utf8'));
      assert.equal(json.ok, true);
      assert.equal(json.tracks.length, 1);
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test('Supabase PostgREST fetch aborts within timeout and falls back to local state', async () => {
  assert.equal(store.REMOTE_TIMEOUT_MS, 3500);
  const userId = '11111111-2222-4333-8444-555555555555';

  // Fast override test
  const fastHang = createAbortableHangingFetch();
  const startFast = Date.now();
  const profileFast = await store.getTasteProfileForUser(userId, {
    enabled: true,
    fetch: fastHang,
    timeoutMs: 120,
  });
  const elapsedFast = Date.now() - startFast;
  assert.equal(fastHang.calls.length, 3);
  assert.ok(fastHang.calls.every((c) => Boolean(c.options && c.options.signal)));
  assert.ok(elapsedFast < 1000, `expected fast timeout fallback, took ${elapsedFast}ms`);
  assert.equal(profileFast.user_id, userId);

  // Default 3500ms budget verification
  const defaultHang = createAbortableHangingFetch();
  const startDefault = Date.now();
  const snapshot = await store.getRecommendationTasteData(
    userId,
    { hours: 24 },
    { enabled: true, fetch: defaultHang }
  );
  const elapsedDefault = Date.now() - startDefault;
  assert.ok(elapsedDefault >= 3200 && elapsedDefault < 4800, `expected ~3500ms abort, took ${elapsedDefault}ms`);
  assert.equal(snapshot.profile.user_id, userId);
});

test('aiClient fails fast on HTTP 400/401/404 in a single attempt and caps retry budget under 7.5s', async () => {
  assert.equal(aiClient.TIMEOUT_MS, 3500);
  assert.equal(aiClient.RETRIES, 1);
  assert.equal(aiClient.RETRY_DELAY_MS, 200);
  assert.ok(
    aiClient.TIMEOUT_MS * (aiClient.RETRIES + 1) + aiClient.RETRY_DELAY_MS * aiClient.RETRIES < 7500,
    'worst-case AI retry budget must stay under 7.5s'
  );

  const originalFetch = global.fetch;
  try {
    for (const status of [400, 401, 404]) {
      let calls = 0;
      global.fetch = async () => {
        calls += 1;
        return { ok: false, status, json: async () => ({ error: 'client error' }) };
      };
      const result = await aiClient.callAI('test prompt');
      assert.equal(result, null);
      assert.equal(calls, 1, `HTTP ${status} must not retry`);
    }

    // Repeated timeouts abort and finish within budget (max 1 retry = 2 total attempts)
    const hangingFetch = createAbortableHangingFetch();
    global.fetch = hangingFetch;
    const start = Date.now();
    const result = await aiClient.callAI('test prompt', undefined, { timeoutMs: 120, retryDelayMs: 40 });
    const elapsed = Date.now() - start;
    assert.equal(result, null);
    assert.equal(hangingFetch.calls.length, 2, 'must attempt initial call + 1 retry');
    assert.ok(elapsed < 1000, `expected fast completion, got ${elapsed}ms`);
  } finally {
    global.fetch = originalFetch;
  }
});

test('lyricsService enforces deadline, skips cache on upstream errors, caches confirmed misses for 5m, and /api/music/lyrics sets no-store on failure', async () => {
  assert.equal(lyricsService.FETCH_TIMEOUT_MS, 2500);
  assert.equal(lyricsService.OVERALL_DEADLINE_MS, 7500);
  assert.equal(lyricsService.NEGATIVE_CACHE_TTL_MS, 5 * 60 * 1000);

  const originalFetch = global.fetch;
  lyricsService._lyricsCache.clear();
  try {
    // 1. Sequential timeouts: completes within deadline and does NOT insert into _lyricsCache
    const hangingFetch = createAbortableHangingFetch();
    global.fetch = hangingFetch;
    const start = Date.now();
    const timeoutResult = await lyricsService.fetchLyrics(
      { track: 'Hanging Track (Remix)', artist: 'Artist One, Artist Two' },
      { perRequestTimeoutMs: 120, overallDeadlineMs: 280 }
    );
    const elapsed = Date.now() - start;
    assert.equal(timeoutResult.syncedLyrics, null);
    assert.equal(timeoutResult.plainLyrics, null);
    assert.ok(elapsed < 700, `expected completion near 280ms deadline, took ${elapsed}ms`);
    assert.equal(lyricsService._lyricsCache.size, 0, 'upstream timeouts must not populate _lyricsCache');

    // 2. Upstream 503 via /api/music/lyrics: not cached and response has no-store, private
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    {
      const { req, res, done } = createMockReqRes(
        'GET',
        '/api/music/lyrics?track=Outage%20Song&artist=Some%20Artist'
      );
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 200);
      assert.equal(out.headers['cache-control'], 'no-store, private');
      const body = JSON.parse(out.body.toString('utf8'));
      assert.equal(body.success, false);
      assert.equal(lyricsService._lyricsCache.size, 0, 'HTTP 503 must not populate _lyricsCache');
    }

    // 3. Confirmed 404 miss: cached for 5 minutes (not 24 hours) and response still has no-store, private
    global.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    {
      const { req, res, done } = createMockReqRes(
        'GET',
        '/api/music/lyrics?track=Missing%20Track&artist=Missing%20Artist'
      );
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 200);
      assert.equal(out.headers['cache-control'], 'no-store, private');
      assert.equal(lyricsService._lyricsCache.size, 1);
      const entry = [...lyricsService._lyricsCache.values()][0];
      assert.equal(entry.expiresAt - entry.timestamp, 5 * 60 * 1000);
    }

    // 4. Successful lyrics: cached for 24 hours and response has public CDN cache-control
    lyricsService._lyricsCache.clear();
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        trackName: 'Found Track',
        artistName: 'Found Artist',
        syncedLyrics: '[00:01.00] Hello world',
        plainLyrics: 'Hello world',
        instrumental: false,
      }),
    });
    {
      const { req, res, done } = createMockReqRes(
        'GET',
        '/api/music/lyrics?track=Found%20Track&artist=Found%20Artist'
      );
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 200);
      assert.match(out.headers['cache-control'], /s-maxage=86400/);
      const body = JSON.parse(out.body.toString('utf8'));
      assert.equal(body.success, true);
      const entry = [...lyricsService._lyricsCache.values()][0];
      assert.equal(entry.expiresAt - entry.timestamp, 24 * 60 * 60 * 1000);
    }
  } finally {
    lyricsService._lyricsCache.clear();
    global.fetch = originalFetch;
  }
});

test('saavnClient does not cache empty results on upstream failure and recovers immediately when healthy', async () => {
  const originalFetch = global.fetch;
  saavnClient.clearCache();
  try {
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    assert.deepEqual(await saavnClient.getTrending(10), []);
    assert.deepEqual(await saavnClient.getArtistTopSongs('Arijit Singh', 10), []);
    assert.deepEqual(await saavnClient.searchSongs('Kesariya', 10), []);
    assert.deepEqual(await saavnClient.getSongSuggestions('song-1', 10), []);
    assert.equal(saavnClient._responseCache.size, 0, 'failed/empty calls must not populate responseCache');

    // Now upstream recovers
    global.fetch = async (url) => {
      if (url.includes('/playlists?id=')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              songs: [{ id: 't1', name: 'Trending One', artists: { primary: [{ name: 'Artist 1' }] } }],
            },
          }),
        };
      }
      if (url.includes('/search/artists')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { results: [{ id: 'art-1' }] } }),
        };
      }
      if (url.includes('/artists?id=')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              topSongs: [{ id: 'a1', name: 'Artist Hit', artists: { primary: [{ name: 'Arijit Singh' }] } }],
            },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            results: [{ id: 's1', name: 'Search Hit', artists: { primary: [{ name: 'Artist S' }] } }],
          },
        }),
      };
    };

    const trending = await saavnClient.getTrending(10);
    const artistSongs = await saavnClient.getArtistTopSongs('Arijit Singh', 10);
    assert.ok(trending.length >= 1, 'getTrending must recover immediately after outage');
    assert.ok(artistSongs.length >= 1, 'getArtistTopSongs must recover immediately after outage');
    assert.ok(saavnClient._responseCache.size >= 2, 'non-empty results should be cached');
  } finally {
    saavnClient.clearCache();
    global.fetch = originalFetch;
  }
});

test('/api/music/similar and /api/music/artist-radio send no-store, private when songs array is empty', async () => {
  const originalFetch = global.fetch;
  const originalCwd = process.cwd();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-empty-routes-'));
  saavnClient.clearCache();
  store.clearStoreCache();
  try {
    process.chdir(tmpDir);
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });

    {
      const { req, res, done } = createMockReqRes('GET', '/api/music/similar?songId=missing-id');
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 200);
      assert.equal(out.headers['cache-control'], 'no-store, private');
      assert.deepEqual(JSON.parse(out.body.toString('utf8')).songs, []);
    }

    {
      const { req, res, done } = createMockReqRes('GET', '/api/music/artist-radio?artist=Unknown');
      await apiHandler(req, res);
      const out = await done;
      assert.equal(out.statusCode, 200);
      assert.equal(out.headers['cache-control'], 'no-store, private');
      assert.deepEqual(JSON.parse(out.body.toString('utf8')).songs, []);
    }
  } finally {
    process.chdir(originalCwd);
    store.clearStoreCache();
    saavnClient.clearCache();
    global.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('jsonStore caps user_events at 2000 and songs at 1000, omits embedded song, and flushes asynchronously without fs.writeFileSync', async () => {
  const originalCwd = process.cwd();
  const originalWriteFileSync = fs.writeFileSync;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-store-cap-'));
  let syncWriteCalls = 0;

  store.clearStoreCache();
  try {
    process.chdir(tmpDir);
    fs.writeFileSync = (...args) => {
      syncWriteCalls += 1;
      return originalWriteFileSync.apply(fs, args);
    };

    for (let i = 1; i <= 2500; i += 1) {
      const returned = store.recordEvent({
        userId: 'user-cap-test',
        song: {
          saavn_id: `song-${i}`,
          title: `Song ${i}`,
          primary_artists: `Artist ${i % 10}`,
          duration_seconds: 180,
        },
        eventType: 'play_start',
        playDurationSeconds: 30,
        songDurationSeconds: 180,
      });
      if (i === 2500) {
        assert.equal(returned.song.saavn_id, 'song-2500');
      }
    }

    assert.equal(syncWriteCalls, 0, 'recordEvent must never call fs.writeFileSync');

    const data = store.load();
    assert.equal(data.user_events.length, 2000);
    assert.equal(data.songs.length, 1000);
    assert.equal(data.user_events[0].id, 501, 'FIFO eviction must drop oldest 500 events');
    assert.equal(data.user_events[1999].id, 2500, 'latest event must be retained');
    assert.equal(data.songs[0].saavn_id, 'song-1501', 'oldest-first eviction must drop oldest 1500 songs');
    assert.equal(data.songs[999].saavn_id, 'song-2500');
    assert.ok(
      data.user_events.every((event) => !Object.prototype.hasOwnProperty.call(event, 'song')),
      'persisted user_events must omit duplicate embedded song objects'
    );

    await store.flushStore();
    assert.equal(syncWriteCalls, 0, 'flushStore must write asynchronously without fs.writeFileSync');

    const diskPath = path.join(tmpDir, 'data', 'recommendations.json');
    assert.ok(fs.existsSync(diskPath), 'recommendations.json must be persisted by flushStore');
    const persisted = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    assert.equal(persisted.user_events.length, 2000);
    assert.equal(persisted.songs.length, 1000);
    assert.ok(persisted.user_events.every((event) => !Object.prototype.hasOwnProperty.call(event, 'song')));
  } finally {
    fs.writeFileSync = originalWriteFileSync;
    process.chdir(originalCwd);
    store.clearStoreCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('vercel.json configures explicit functions maxDuration for api/index.js', () => {
  const vercelConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  assert.ok(vercelConfig.functions && vercelConfig.functions['api/index.js']);
  assert.equal(vercelConfig.functions['api/index.js'].maxDuration, 10);
});
