'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const saavn = require('../lib/saavnClient');
const store = require('../lib/jsonStore');
const lyricsService = require('../lib/lyricsService');
const serverHandler = require('../server');
const vercelApiHandler = require('../api/index');

const LONG_TTL_HEADER = 'public, s-maxage=86400, stale-while-revalidate=604800';
const SHORT_TTL_HEADER = 'public, s-maxage=300, stale-while-revalidate=600';
const PRIVATE_HEADER = 'no-store, private';

function makeRawSong(id, name = 'Test Track', artist = 'Test Artist') {
  return {
    id: String(id),
    name,
    artists: { primary: [{ name: artist }], featured: [] },
    album: { name: 'Test Album' },
    language: 'hindi',
    year: '2026',
    duration: '210',
    image: [{ url: `https://img.example/${id}.jpg` }],
    downloadUrl: [{ url: `https://cdn.example/${id}.mp4` }],
  };
}

async function invokeHandler(handler, urlPath, method = 'GET') {
  const req = {
    method,
    url: urlPath,
    headers: { host: 'localhost:3000' },
  };
  let statusCode = 0;
  let headers = {};
  let rawBody = Buffer.alloc(0);

  const res = {
    setHeader(key, value) {
      headers[String(key).toLowerCase()] = value;
    },
    writeHead(status, statusMessageOrHeaders, maybeHeaders) {
      statusCode = status;
      const incoming =
        statusMessageOrHeaders && typeof statusMessageOrHeaders === 'object'
          ? statusMessageOrHeaders
          : (maybeHeaders || {});
      for (const [k, v] of Object.entries(incoming)) {
        headers[String(k).toLowerCase()] = v;
      }
      return res;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        rawBody = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      }
    },
  };

  await handler(req, res);
  const body = rawBody.length > 0 ? JSON.parse(rawBody.toString('utf8')) : null;
  return { statusCode, headers, body };
}

test('withCacheAndCoalescing skips caching null, undefined, and empty arrays by default', async () => {
  saavn.clearCache();

  let nullCalls = 0;
  const r1 = await saavn.withCacheAndCoalescing('k:null', 60_000, async () => {
    nullCalls += 1;
    return null;
  });
  const r2 = await saavn.withCacheAndCoalescing('k:null', 60_000, async () => {
    nullCalls += 1;
    return { id: 'recovered' };
  });
  assert.equal(r1, null);
  assert.deepEqual(r2, { id: 'recovered' });
  assert.equal(nullCalls, 2);

  // Subsequent call hits cache now that a non-null object was returned.
  const r3 = await saavn.withCacheAndCoalescing('k:null', 60_000, async () => {
    nullCalls += 1;
    return { id: 'should-not-run' };
  });
  assert.deepEqual(r3, { id: 'recovered' });
  assert.equal(nullCalls, 2);

  let undefCalls = 0;
  assert.equal(await saavn.withCacheAndCoalescing('k:undef', 60_000, async () => { undefCalls += 1; return undefined; }), undefined);
  assert.equal(await saavn.withCacheAndCoalescing('k:undef', 60_000, async () => { undefCalls += 1; return 'ok'; }), 'ok');
  assert.equal(undefCalls, 2);

  let emptyArrCalls = 0;
  assert.deepEqual(await saavn.withCacheAndCoalescing('k:empty', 60_000, async () => { emptyArrCalls += 1; return []; }), []);
  assert.deepEqual(await saavn.withCacheAndCoalescing('k:empty', 60_000, async () => { emptyArrCalls += 1; return ['song-1']; }), ['song-1']);
  assert.deepEqual(await saavn.withCacheAndCoalescing('k:empty', 60_000, async () => { emptyArrCalls += 1; return ['song-2']; }), ['song-1']);
  assert.equal(emptyArrCalls, 2);
});

test('withCacheAndCoalescing coalesces concurrent in-flight calls even when result is null or empty', async () => {
  saavn.clearCache();

  for (const uncacheable of [null, []]) {
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });

    const fetcher = async () => {
      calls += 1;
      await gate;
      return uncacheable;
    };

    const p1 = saavn.withCacheAndCoalescing(`k:inflight:${JSON.stringify(uncacheable)}`, 60_000, fetcher);
    const p2 = saavn.withCacheAndCoalescing(`k:inflight:${JSON.stringify(uncacheable)}`, 60_000, fetcher);
    release();

    const [v1, v2] = await Promise.all([p1, p2]);
    assert.deepEqual(v1, uncacheable);
    assert.deepEqual(v2, uncacheable);
    assert.equal(calls, 1, 'concurrent callers must share the single in-flight promise');

    // After completion, uncacheable result must not remain cached.
    const v3 = await saavn.withCacheAndCoalescing(`k:inflight:${JSON.stringify(uncacheable)}`, 60_000, async () => {
      calls += 1;
      return ['fresh'];
    });
    assert.deepEqual(v3, ['fresh']);
    assert.equal(calls, 2);
  }
});

test('withCacheAndCoalescing supports custom shouldCache predicate', async () => {
  saavn.clearCache();

  let calls = 0;
  const onlyPositive = (val) => typeof val === 'number' && val > 0;

  assert.equal(await saavn.withCacheAndCoalescing('k:pred', 60_000, async () => { calls += 1; return 0; }, onlyPositive), 0);
  assert.equal(await saavn.withCacheAndCoalescing('k:pred', 60_000, async () => { calls += 1; return 42; }, onlyPositive), 42);
  assert.equal(await saavn.withCacheAndCoalescing('k:pred', 60_000, async () => { calls += 1; return 99; }, onlyPositive), 42);
  assert.equal(calls, 2);
});

test('saavnClient lookup helpers do not negatively cache transient failures or empty payloads', async () => {
  const originalFetch = global.fetch;
  try {
    saavn.clearCache();
    saavn.resetCircuitBreaker();

    // 1. getSong: first call fails transiently across mirrors (resolves null), second call returns song and caches it.
    let songPhase = 'fail';
    let getSongFetches = 0;
    global.fetch = async () => {
      getSongFetches += 1;
      if (songPhase === 'fail') {
        return { ok: false, status: 503, json: async () => ({ success: false }) };
      }
      return { ok: true, json: async () => ({ success: true, data: [makeRawSong('s-100', 'Recovered Song')] }) };
    };

    assert.equal(await saavn.getSong('s-100'), null);
    songPhase = 'ok';
    const recoveredSong = await saavn.getSong('s-100');
    assert.equal(recoveredSong?.saavn_id, 's-100');
    const songFetchesBeforeHit = getSongFetches;
    const cachedSong = await saavn.getSong('s-100');
    assert.equal(cachedSong?.saavn_id, 's-100');
    assert.equal(getSongFetches, songFetchesBeforeHit);

    // 2. getArtistTopSongs: first call fails upstream (resolves []), second succeeds and caches.
    saavn.clearCache();
    saavn.resetCircuitBreaker();
    let artistPhase = 'fail';
    let artistFetches = 0;
    global.fetch = async (url) => {
      artistFetches += 1;
      if (artistPhase === 'fail') {
        return { ok: false, status: 503, json: async () => ({ success: false }) };
      }
      if (String(url).includes('/search/artists')) {
        return { ok: true, json: async () => ({ success: true, data: { results: [{ id: 'art-1' }] } }) };
      }
      return { ok: true, json: async () => ({ success: true, data: { topSongs: [makeRawSong('a-1', 'Artist Hit', 'Arijit')] } }) };
    };

    assert.deepEqual(await saavn.getArtistTopSongs('Arijit', 5), []);
    artistPhase = 'ok';
    const artistSongs = await saavn.getArtistTopSongs('Arijit', 5);
    assert.equal(artistSongs.length, 1);
    assert.equal(artistSongs[0].saavn_id, 'a-1');
    const fetchesBeforeCacheHit = artistFetches;
    const artistSongsCached = await saavn.getArtistTopSongs('Arijit', 5);
    assert.equal(artistSongsCached.length, 1);
    assert.equal(artistFetches, fetchesBeforeCacheHit);

    // 3. getTrending: all playlists + fallbacks fail (resolves []), next call succeeds and caches.
    saavn.clearCache();
    let trendingPhase = 'fail';
    let trendingFetches = 0;
    global.fetch = async () => {
      trendingFetches += 1;
      if (trendingPhase === 'fail') {
        return { ok: false, status: 502, json: async () => ({ success: false }) };
      }
      return { ok: true, json: async () => ({ success: true, data: { songs: [makeRawSong('t-1', 'Trending Hit')] } }) };
    };

    assert.deepEqual(await saavn.getTrending(1), []);
    trendingPhase = 'ok';
    const trending = await saavn.getTrending(1);
    assert.equal(trending.length, 1);
    assert.equal(trending[0].saavn_id, 't-1');
    const trendingFetchesBeforeHit = trendingFetches;
    const trendingCached = await saavn.getTrending(1);
    assert.equal(trendingCached.length, 1);
    assert.equal(trendingFetches, trendingFetchesBeforeHit);
  } finally {
    global.fetch = originalFetch;
    saavn.clearCache();
    saavn.resetCircuitBreaker();
  }
});

test('/api/music/similar and /api/music/artist-radio use short CDN TTL for non-empty payloads and no-store for empty payloads', async () => {
  const originalFetch = global.fetch;
  const originalGetLocalCandidates = store.getLocalCandidates;
  const originalFetchLyrics = lyricsService.fetchLyrics;

  try {
    store.getLocalCandidates = () => [];

    // Empty upstream responses -> no-store, private across both server.js and api/index.js
    saavn.clearCache();
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({ success: false }) });

    for (const [label, handler] of [['server.js', serverHandler], ['api/index.js', vercelApiHandler]]) {
      const simEmpty = await invokeHandler(handler, '/api/music/similar?songId=missing-song&limit=5');
      assert.equal(simEmpty.statusCode, 200, `${label} /api/music/similar empty status`);
      assert.deepEqual(simEmpty.body.songs, [], `${label} /api/music/similar empty songs`);
      assert.equal(simEmpty.headers['cache-control'], PRIVATE_HEADER, `${label} /api/music/similar empty cache-control`);

      const radioEmpty = await invokeHandler(handler, '/api/music/artist-radio?artist=MissingArtist&limit=5');
      assert.equal(radioEmpty.statusCode, 200, `${label} /api/music/artist-radio empty status`);
      assert.deepEqual(radioEmpty.body.songs, [], `${label} /api/music/artist-radio empty songs`);
      assert.equal(radioEmpty.headers['cache-control'], PRIVATE_HEADER, `${label} /api/music/artist-radio empty cache-control`);
    }

    // Non-empty upstream responses -> public, s-maxage=300, stale-while-revalidate=600
    saavn.clearCache();
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/suggestions')) {
        return { ok: true, json: async () => ({ success: true, data: [makeRawSong('sim-1', 'Similar One', 'Artist One')] }) };
      }
      if (u.includes('/songs/')) {
        return { ok: true, json: async () => ({ success: true, data: [makeRawSong('seed-1', 'Seed Track', 'Artist One')] }) };
      }
      if (u.includes('/search/artists')) {
        return { ok: true, json: async () => ({ success: true, data: { results: [{ id: 'art-1' }] } }) };
      }
      if (u.includes('/artists?')) {
        return { ok: true, json: async () => ({ success: true, data: { topSongs: [makeRawSong('rad-1', 'Radio Track', 'Artist One')] } }) };
      }
      return { ok: true, json: async () => ({ success: true, data: { results: [makeRawSong('srch-1', 'Search Track', 'Artist One')], songs: [makeRawSong('pl-1', 'Playlist Track', 'Artist One')] } }) };
    };

    for (const [label, handler] of [['server.js', serverHandler], ['api/index.js', vercelApiHandler]]) {
      const simOk = await invokeHandler(handler, '/api/music/similar?songId=seed-1&limit=5');
      assert.equal(simOk.statusCode, 200, `${label} /api/music/similar ok status`);
      assert.ok(Array.isArray(simOk.body.songs) && simOk.body.songs.length > 0, `${label} /api/music/similar has songs`);
      assert.equal(simOk.headers['cache-control'], SHORT_TTL_HEADER, `${label} /api/music/similar ok cache-control`);

      const radioOk = await invokeHandler(handler, '/api/music/artist-radio?artist=Artist%20One&limit=5');
      assert.equal(radioOk.statusCode, 200, `${label} /api/music/artist-radio ok status`);
      assert.ok(Array.isArray(radioOk.body.songs) && radioOk.body.songs.length > 0, `${label} /api/music/artist-radio has songs`);
      assert.equal(radioOk.headers['cache-control'], SHORT_TTL_HEADER, `${label} /api/music/artist-radio ok cache-control`);
    }

    // Long-lived metadata routes retain 24h s-maxage / 7d stale-while-revalidate
    lyricsService.fetchLyrics = async () => ({ plainLyrics: 'la la la', syncedLyrics: null, instrumental: false });
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => '<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"state":{"data":{"entity":{"name":"My Playlist","trackList":[{"title":"Track A","subtitle":"Artist A"}]}}}}}}</script>',
    });

    for (const [label, handler] of [['server.js', serverHandler], ['api/index.js', vercelApiHandler]]) {
      const lyricsRes = await invokeHandler(handler, '/api/music/lyrics?track=Song&artist=Artist');
      assert.equal(lyricsRes.statusCode, 200, `${label} /api/music/lyrics status`);
      assert.equal(lyricsRes.headers['cache-control'], LONG_TTL_HEADER, `${label} /api/music/lyrics cache-control`);

      const spotifyRes = await invokeHandler(handler, '/api/music/spotify-playlist?url=https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
      assert.equal(spotifyRes.statusCode, 200, `${label} /api/music/spotify-playlist status`);
      assert.equal(spotifyRes.headers['cache-control'], LONG_TTL_HEADER, `${label} /api/music/spotify-playlist cache-control`);
    }
  } finally {
    global.fetch = originalFetch;
    store.getLocalCandidates = originalGetLocalCandidates;
    lyricsService.fetchLyrics = originalFetchLyrics;
    saavn.clearCache();
    saavn.resetCircuitBreaker();
  }
});
