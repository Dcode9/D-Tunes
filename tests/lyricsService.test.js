const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fetchLyrics, cleanTrackTitle, cleanArtistName, parseLrc, _lyricsCache } = require('../lib/lyricsService');
const serverHandler = require('../server');

function withMockFetch(mockImpl, fn) {
  const originalFetch = global.fetch;
  global.fetch = mockImpl;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      global.fetch = originalFetch;
    });
}

function makeResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      return reject(err);
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function invokeServer(pathnameAndQuery) {
  return new Promise((resolve) => {
    const req = {
      method: 'GET',
      url: pathnameAndQuery,
      headers: { host: 'localhost:3000' },
    };
    let statusCode = 200;
    let headers = {};
    const chunks = [];
    const res = {
      writeHead(code, hdrs) {
        statusCode = code;
        headers = { ...headers, ...(hdrs || {}) };
      },
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      end(body) {
        if (body) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ statusCode, headers, body: raw, json });
      },
    };
    serverHandler(req, res);
  });
}

function loadClientLyricsManager(fetchImpl) {
  const lyricsPath = path.join(__dirname, '..', 'src', 'js', 'lyrics.js');
  const source = fs.readFileSync(lyricsPath, 'utf8');
  const sandbox = {
    fetch: fetchImpl,
    URLSearchParams: global.URLSearchParams,
    console: { warn() {}, log() {}, error() {} },
    document: {
      getElementById: () => null,
      body: { dataset: {} },
      visibilityState: 'hidden',
    },
    state: { currentTrack: null },
    audio: { currentTime: 0 },
    utils: { escapeHtml: (s) => String(s || '') },
    ui: { syncMobilePlayerTabs() {}, switchMobilePlayerTab() {} },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${source}\n;globalThis.__lyricsManager = lyricsManager;`, sandbox, { filename: lyricsPath });
  return sandbox.__lyricsManager;
}

test('cleanTrackTitle strips film tags, feat, and remix clutter', () => {
  assert.equal(cleanTrackTitle('Kesariya (From "Brahmastra")'), 'Kesariya');
  assert.equal(cleanTrackTitle('Tum Hi Ho - Aashiqui 2'), 'Tum Hi Ho');
  assert.equal(cleanTrackTitle('Starboy (feat. Daft Punk)'), 'Starboy');
  assert.equal(cleanTrackTitle('Levitating [Remix]'), 'Levitating');
  assert.equal(cleanTrackTitle('Blinding Lights (Official Music Video)'), 'Blinding Lights');
  assert.equal(cleanTrackTitle('Creepin\' [Prod. Metro Boomin]'), 'Creepin\'');
  assert.equal(cleanTrackTitle('Simple Song'), 'Simple Song');
});

test('cleanArtistName extracts primary lead artist', () => {
  assert.equal(cleanArtistName('Arijit Singh, Pritam, Amitabh Bhattacharya'), 'Arijit Singh');
  assert.equal(cleanArtistName('The Weeknd / Daft Punk'), 'The Weeknd');
  assert.equal(cleanArtistName('Post Malone & Swae Lee'), 'Post Malone');
  assert.equal(cleanArtistName('Taylor Swift'), 'Taylor Swift');
});

test('parseLrc correctly parses timestamps into seconds and text', () => {
  const lrc = `
[00:12.50] First line of the song
[00:15.80] Second line follows
[01:02.00] One minute mark
[02:14.250] Three digit millisecond line
  `;
  const parsed = parseLrc(lrc);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].time, 12.5);
  assert.equal(parsed[0].text, 'First line of the song');
  assert.equal(parsed[1].time, 15.8);
  assert.equal(parsed[1].text, 'Second line follows');
  assert.equal(parsed[2].time, 62);
  assert.equal(parsed[2].text, 'One minute mark');
  assert.equal(parsed[3].time, 134.25);
  assert.equal(parsed[3].text, 'Three digit millisecond line');
});

test('parseLrc handles empty or malformed input safely', () => {
  assert.deepEqual(parseLrc(''), []);
  assert.deepEqual(parseLrc(null), []);
  assert.deepEqual(parseLrc('No timestamps here\nJust text'), []);
});

function loadLyricsManager(options = {}) {
  const lyricsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'lyrics.js'), 'utf8');
  const sandbox = {
    console,
    URLSearchParams,
    encodeURIComponent,
    fetch: options.fetch || (async () => { throw new Error('unexpected network fetch'); }),
    document: {
      getElementById: () => null,
      body: { dataset: {} },
      visibilityState: 'visible'
    },
    state: { currentTrack: null },
    audio: { currentTime: 0 },
    utils: { escapeHtml: (s) => String(s || '') },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Promise,
    Math,
    parseInt
  };
  if (options.electronAPI) sandbox.electronAPI = options.electronAPI;
  if (options.offlineStore) sandbox.offlineStore = options.offlineStore;
  if (options.dtunesIsOfflineTrack) sandbox.dtunesIsOfflineTrack = options.dtunesIsOfflineTrack;
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(`${lyricsSource}\n;window.__lyricsManager = lyricsManager;`, context, { filename: 'lyrics.js' });
  return context.__lyricsManager;
}

test('lyricsManager.fetchLyricsData is side-effect-free and does not overwrite currentLyrics', async () => {
  const lm = loadLyricsManager({
    fetch: async (url) => {
      if (String(url).startsWith('/api/music/lyrics')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            lyrics: {
              track: 'Background Song',
              artist: 'Artist',
              syncedLyrics: '[00:05.00] Background line',
              plainLyrics: 'Background line'
            }
          })
        };
      }
      return { ok: false };
    }
  });

  const active = { track: 'Active Song', plainLyrics: 'Active line' };
  lm.currentLyrics = active;

  const fetched = await lm.fetchLyricsData({ id: 'bg-1', name: 'Background Song', artist: 'Artist' });
  assert.equal(lm.currentLyrics, active, 'fetchLyricsData must not overwrite currentLyrics');
  assert.equal(lm.cache.size, 0, 'fetchLyricsData must not mutate memory cache');
  assert.equal(fetched.parsedLines.length, 1);
  assert.equal(fetched.parsedLines[0].time, 5);
  assert.equal(fetched.parsedLines[0].text, 'Background line');
});

test('lyricsManager.fetchLyricsForTrack reads offlineStore lyrics before network and parses missing parsedLines', async () => {
  let networkCalls = 0;
  const lm = loadLyricsManager({
    fetch: async () => {
      networkCalls += 1;
      return { ok: false };
    },
    offlineStore: {
      getLyrics: async (id) => (id === 'web-1' ? {
        track: 'Saved Web Track',
        artist: 'Web Artist',
        syncedLyrics: '[00:10.50] Offline synced line',
        plainLyrics: 'Offline synced line'
      } : null)
    }
  });

  const result = await lm.fetchLyricsForTrack({ id: 'web-1', name: 'Saved Web Track', artist: 'Web Artist' });
  assert.equal(networkCalls, 0, 'persisted offline lyrics must avoid network requests');
  assert.ok(result);
  assert.equal(result.parsedLines.length, 1);
  assert.equal(result.parsedLines[0].time, 10.5);
  assert.equal(result.parsedLines[0].text, 'Offline synced line');
  assert.equal(lm.currentLyrics, result);
});

test('lyricsManager.fetchLyricsForTrack reads electronAPI.getOfflineLyrics before network', async () => {
  let networkCalls = 0;
  const lm = loadLyricsManager({
    fetch: async () => {
      networkCalls += 1;
      return { ok: false };
    },
    electronAPI: {
      getOfflineLyrics: async (id) => (id === 'desk-1' ? {
        track: 'Saved Desktop Track',
        artist: 'Desktop Artist',
        syncedLyrics: '[00:02.00] Desktop offline line'
      } : null)
    }
  });

  const result = await lm.fetchLyricsForTrack({ id: 'desk-1', name: 'Saved Desktop Track', artist: 'Desktop Artist' });
  assert.equal(networkCalls, 0, 'Electron offline lyrics must avoid network requests');
  assert.equal(result.parsedLines[0].text, 'Desktop offline line');
});

test('lyricsManager.fetchLyricsForTrack backfills persisted lyrics on online fetch for downloaded tracks', async () => {
  const savedWeb = [];
  const savedDesktop = [];
  const lm = loadLyricsManager({
    fetch: async (url) => {
      if (String(url).startsWith('/api/music/lyrics')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            lyrics: {
              track: 'Backfill Song',
              artist: 'Artist',
              syncedLyrics: '[00:03.00] Backfilled line',
              plainLyrics: 'Backfilled line'
            }
          })
        };
      }
      return { ok: false };
    },
    offlineStore: {
      getLyrics: async () => null,
      isDownloaded: (id) => id === 'dl-1',
      saveLyrics: async (id, lyrics) => { savedWeb.push({ id, lyrics }); return true; }
    },
    electronAPI: {
      getOfflineLyrics: async () => null,
      saveOfflineLyrics: async (id, lyrics) => { savedDesktop.push({ id, lyrics }); return { success: true }; }
    },
    dtunesIsOfflineTrack: (id) => id === 'dl-1'
  });

  const result = await lm.fetchLyricsForTrack({ id: 'dl-1', name: 'Backfill Song', artist: 'Artist' });
  assert.ok(result);
  assert.equal(savedWeb.length, 1, 'web offlineStore must be backfilled for downloaded tracks');
  assert.equal(savedWeb[0].id, 'dl-1');
  assert.equal(savedWeb[0].lyrics.syncedLyrics, '[00:03.00] Backfilled line');
  assert.equal(savedDesktop.length, 1, 'Electron offline lyrics must be backfilled for downloaded tracks');
  assert.equal(savedDesktop[0].id, 'dl-1');
});

test('fetchLyrics resolves /search hits in one parallel round instead of sequential rounds', async () => {
  _lyricsCache.clear();
  const rttMs = 80;
  const requestedUrls = [];

  await withMockFetch(async (url, opts) => {
    requestedUrls.push(String(url));
    await abortableDelay(rttMs, opts?.signal);
    if (String(url).includes('/search?')) {
      return makeResponse(200, [
        { trackName: 'Kesariya', artistName: 'Arijit Singh', syncedLyrics: '[00:01.00] Hello world' }
      ]);
    }
    return makeResponse(404, { message: 'Not found' });
  }, async () => {
    const start = Date.now();
    const res = await fetchLyrics({
      track: 'Kesariya (From "Brahmastra")',
      artist: 'Arijit Singh, Pritam',
      album: 'Brahmastra',
      duration: 268,
    });
    const elapsed = Date.now() - start;

    assert.equal(res.syncedLyrics, '[00:01.00] Hello world');
    assert.equal(res.parsedLines.length, 1);
    assert.equal(requestedUrls.length, 4);
    // Single parallel round should complete near 1 RTT (~80ms), well below 3 sequential rounds (~240ms)
    assert.ok(elapsed < rttMs * 2.2, `Expected single-round parallel latency (<${rttMs * 2.2}ms), got ${elapsed}ms`);
  });
});

test('fetchLyrics preserves priority order (raw /get > cleaned /get > cleaned-title/raw-artist /get > /search)', async () => {
  _lyricsCache.clear();

  await withMockFetch(async (url, opts) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/search')) {
      await abortableDelay(10, opts?.signal);
      return makeResponse(200, [{ trackName: 'Search Hit', artistName: 'A', plainLyrics: 'from-search' }]);
    }
    const trackName = u.searchParams.get('track_name');
    const artistName = u.searchParams.get('artist_name');
    if (trackName === 'Song (Remix)' && artistName === 'Artist A, Artist B') {
      await abortableDelay(60, opts?.signal);
      return makeResponse(200, { trackName, artistName, plainLyrics: 'from-raw-get' });
    }
    if (trackName === 'Song' && artistName === 'Artist A') {
      await abortableDelay(20, opts?.signal);
      return makeResponse(200, { trackName, artistName, plainLyrics: 'from-cleaned-get' });
    }
    await abortableDelay(15, opts?.signal);
    return makeResponse(200, { trackName, artistName, plainLyrics: 'from-cleaned-title-raw-artist' });
  }, async () => {
    const res = await fetchLyrics({ track: 'Song (Remix)', artist: 'Artist A, Artist B' });
    assert.equal(res.plainLyrics, 'from-raw-get');
  });

  // When raw /get misses, cleaned /get beats faster /search and cleaned-title/raw-artist
  _lyricsCache.clear();
  await withMockFetch(async (url, opts) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/search')) {
      await abortableDelay(10, opts?.signal);
      return makeResponse(200, [{ trackName: 'Search Hit', artistName: 'A', plainLyrics: 'from-search' }]);
    }
    const trackName = u.searchParams.get('track_name');
    const artistName = u.searchParams.get('artist_name');
    if (trackName === 'Song (Remix)') {
      await abortableDelay(20, opts?.signal);
      return makeResponse(404, {});
    }
    if (trackName === 'Song' && artistName === 'Artist A') {
      await abortableDelay(50, opts?.signal);
      return makeResponse(200, { trackName, artistName, plainLyrics: 'from-cleaned-get' });
    }
    await abortableDelay(15, opts?.signal);
    return makeResponse(200, { trackName, artistName, plainLyrics: 'from-cleaned-title-raw-artist' });
  }, async () => {
    const res = await fetchLyrics({ track: 'Song (Remix)', artist: 'Artist A, Artist B' });
    assert.equal(res.plainLyrics, 'from-cleaned-get');
  });
});

test('fetchLyrics aborts lower-priority requests immediately when raw /get hits', async () => {
  _lyricsCache.clear();
  let abortedLowerPriority = 0;

  await withMockFetch(async (url, opts) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/get') && u.searchParams.get('track_name') === 'Fast Raw (Remix)') {
      await abortableDelay(15, opts?.signal);
      return makeResponse(200, { trackName: 'Fast Raw (Remix)', artistName: 'A', plainLyrics: 'instant-hit' });
    }
    try {
      await abortableDelay(500, opts?.signal);
      return makeResponse(404, {});
    } catch (err) {
      if (err.name === 'AbortError' || opts?.signal?.aborted) {
        abortedLowerPriority += 1;
      }
      throw err;
    }
  }, async () => {
    const start = Date.now();
    const res = await fetchLyrics({ track: 'Fast Raw (Remix)', artist: 'Artist A, Artist B' });
    const elapsed = Date.now() - start;

    assert.equal(res.plainLyrics, 'instant-hit');
    assert.ok(elapsed < 150, `Expected early return on raw /get hit, got ${elapsed}ms`);
    assert.equal(abortedLowerPriority, 3);
  });
});

test('fetchLyrics deduplicates candidate queries based on title/artist cleaning', async () => {
  // Case 1: Clean title and single artist -> only raw /get + /search (2 requests)
  _lyricsCache.clear();
  let calls = [];
  await withMockFetch(async (url) => {
    calls.push(String(url));
    return makeResponse(404, {});
  }, async () => {
    await fetchLyrics({ track: 'Simple Song', artist: 'Taylor Swift' });
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes('/get?'));
    assert.ok(calls[1].includes('/search?'));
  });

  // Case 2: Dirty title and single artist -> raw /get + cleaned /get + /search (3 requests, no duplicate cleaned-title/raw-artist)
  _lyricsCache.clear();
  calls = [];
  await withMockFetch(async (url) => {
    calls.push(String(url));
    return makeResponse(404, {});
  }, async () => {
    await fetchLyrics({ track: 'Kesariya (From "Brahmastra")', artist: 'Arijit Singh' });
    assert.equal(calls.length, 3);
    assert.ok(calls[0].includes('/get?'));
    assert.ok(calls[1].includes('/get?'));
    assert.ok(calls[2].includes('/search?'));
  });

  // Case 3: Dirty title and multi-artist -> all 4 distinct requests
  _lyricsCache.clear();
  calls = [];
  await withMockFetch(async (url) => {
    calls.push(String(url));
    return makeResponse(404, {});
  }, async () => {
    await fetchLyrics({ track: 'Kesariya (From "Brahmastra")', artist: 'Arijit Singh, Pritam' });
    assert.equal(calls.length, 4);
  });
});

test('fetchLyrics caches confirmed 404 and empty-200 misses without re-fetching', async () => {
  _lyricsCache.clear();
  let fetchCount = 0;

  await withMockFetch(async (url) => {
    fetchCount += 1;
    if (String(url).includes('/search?')) {
      return makeResponse(200, []);
    }
    return makeResponse(404, { message: 'Track not found' });
  }, async () => {
    const first = await fetchLyrics({ track: 'No Lyrics Track', artist: 'Unknown Artist' });
    assert.equal(first.syncedLyrics, null);
    assert.equal(first.plainLyrics, null);
    assert.equal(first.instrumental, false);
    assert.equal(fetchCount, 2);

    const second = await fetchLyrics({ track: 'No Lyrics Track', artist: 'Unknown Artist' });
    assert.deepEqual(second, first);
    assert.equal(fetchCount, 2, 'Second call should hit negative cache');
  });
});

test('fetchLyrics returns and caches hit when another candidate returns a transient error', async () => {
  _lyricsCache.clear();
  let fetchCount = 0;

  await withMockFetch(async (url) => {
    fetchCount += 1;
    if (String(url).includes('/search?')) {
      return makeResponse(200, [{ trackName: 'Resilient', artistName: 'Band', plainLyrics: 'still found' }]);
    }
    return makeResponse(503, { error: 'upstream overloaded' });
  }, async () => {
    const first = await fetchLyrics({ track: 'Resilient', artist: 'Band' });
    assert.equal(first.plainLyrics, 'still found');
    assert.equal(fetchCount, 2);

    const second = await fetchLyrics({ track: 'Resilient', artist: 'Band' });
    assert.equal(second.plainLyrics, 'still found');
    assert.equal(fetchCount, 2, 'Hit should be cached');
  });
});

test('fetchLyrics bypasses cache and throws status 503 on 5xx, 429, or network errors, then allows retry', async () => {
  for (const mode of ['500', '429', 'network']) {
    _lyricsCache.clear();
    let attemptRound = 0;

    await withMockFetch(async (url) => {
      if (attemptRound === 0) {
        if (mode === 'network') throw new Error('ECONNRESET');
        if (String(url).includes('/search?')) {
          return makeResponse(Number(mode), { error: 'transient' });
        }
        return makeResponse(404, {});
      }
      if (String(url).includes('/get?')) {
        return makeResponse(200, { trackName: 'Recovered', artistName: 'Singer', plainLyrics: 'back online' });
      }
      return makeResponse(404, {});
    }, async () => {
      await assert.rejects(
        () => fetchLyrics({ track: 'Recovered', artist: 'Singer' }),
        (err) => err && err.status === 503
      );
      assert.equal(_lyricsCache.size, 0, `Mode ${mode} must not poison _lyricsCache`);

      // inflight entry must be cleaned up so immediate retry succeeds
      attemptRound = 1;
      const recovered = await fetchLyrics({ track: 'Recovered', artist: 'Singer' });
      assert.equal(recovered.plainLyrics, 'back online');
      assert.equal(_lyricsCache.size, 1);
    });
  }
});

test('fetchLyrics caps hanging upstream requests to a single 4000ms round and throws 503 without caching', async () => {
  _lyricsCache.clear();
  let abortedCount = 0;

  await withMockFetch(async (_url, opts) => {
    try {
      await abortableDelay(15000, opts?.signal);
      return makeResponse(404, {});
    } catch (err) {
      if (err.name === 'AbortError' || opts?.signal?.aborted) {
        abortedCount += 1;
      }
      throw err;
    }
  }, async () => {
    const start = Date.now();
    await assert.rejects(
      () => fetchLyrics({ track: 'Hung Track (Remix)', artist: 'Artist A, Artist B' }),
      (err) => err && err.status === 503
    );
    const elapsed = Date.now() - start;

    assert.equal(_lyricsCache.size, 0, 'Timed-out lookup must not poison cache');
    assert.equal(abortedCount, 4, 'All 4 parallel requests should share one AbortController');
    assert.ok(elapsed >= 3800 && elapsed < 6000, `Expected single-round ~4000ms timeout bound, got ${elapsed}ms`);
  });
});

test('GET /api/music/lyrics returns 503 with no-store on upstream failure and 200 with public cache on confirmed miss', async () => {
  _lyricsCache.clear();

  // 1. Transient 503 -> HTTP 503 + no-store, private
  await withMockFetch(async () => makeResponse(503, { error: 'down' }), async () => {
    const res = await invokeServer('/api/music/lyrics?track=OutageSong&artist=OutageArtist');
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers['cache-control'], 'no-store, private');
    assert.ok(res.json && res.json.error);
  });

  // 2. Confirmed 404 miss -> HTTP 200 + success: false + public cache-control
  await withMockFetch(async () => makeResponse(404, {}), async () => {
    const res = await invokeServer('/api/music/lyrics?track=MissingSong&artist=MissingArtist');
    assert.equal(res.statusCode, 200);
    assert.equal(res.json.success, false);
    assert.ok(res.json.lyrics);
    assert.match(res.headers['cache-control'], /public,\s*s-maxage=86400/);
  });
});

test('client lyricsManager caches confirmed misses, skips caching on 503/network errors, and never calls lrclib.net directly', async () => {
  const seenUrls = [];
  let mode = '503';
  const manager = loadClientLyricsManager(async (url) => {
    seenUrls.push(String(url));
    if (mode === '503') {
      return makeResponse(503, { error: 'Lyrics provider temporarily unavailable' });
    }
    if (mode === 'network') {
      throw new Error('Network down');
    }
    if (mode === 'miss') {
      return makeResponse(200, {
        success: false,
        lyrics: { track: 'T', artist: 'A', syncedLyrics: null, plainLyrics: null, instrumental: false, parsedLines: null },
      });
    }
    return makeResponse(200, {
      success: true,
      lyrics: { track: 'T', artist: 'A', syncedLyrics: null, plainLyrics: 'hello', instrumental: false, parsedLines: null },
    });
  });

  const track = { title: 'Test Song', artist: 'Test Artist', album: '', duration: 180 };

  // 503 error must NOT cache and must NOT call lrclib.net
  const errRes = await manager.fetchLyricsForTrack(track);
  assert.equal(errRes, null);
  assert.equal(manager.cache.has('test song:::test artist'), false);
  assert.equal(seenUrls.length, 1);
  assert.ok(!seenUrls.some((u) => u.includes('lrclib.net')));

  // Network error must NOT cache
  mode = 'network';
  const netRes = await manager.fetchLyricsForTrack(track);
  assert.equal(netRes, null);
  assert.equal(manager.cache.has('test song:::test artist'), false);
  assert.equal(seenUrls.length, 2);

  // Confirmed miss (200 with success: false) MUST cache null and not throw on cache hit
  mode = 'miss';
  const missRes = await manager.fetchLyricsForTrack(track);
  assert.equal(missRes, null);
  assert.equal(manager.cache.has('test song:::test artist'), true);
  assert.equal(manager.cache.get('test song:::test artist'), null);
  assert.equal(seenUrls.length, 3);
  assert.ok(!seenUrls.some((u) => u.includes('lrclib.net')));

  // Second call returns cached null without network request or throwing
  const cachedMiss = await manager.fetchLyricsForTrack(track);
  assert.equal(cachedMiss, null);
  assert.equal(seenUrls.length, 3);
});

test('player.js guards background metadata refresh so lyrics only re-fetch when title or artist changes', () => {
  const playerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'player.js'), 'utf8');
  assert.match(
    playerSrc,
    /const lyricsKeyChanged = nextTitle !== prevTitle \|\| nextArtist !== prevArtist;/
  );
  assert.match(
    playerSrc,
    /if \(lyricsKeyChanged && typeof lyricsManager !== 'undefined'\)\s*\{\s*lyricsManager\.fetchLyricsForTrack\(state\.currentTrack\);/
  );
});
