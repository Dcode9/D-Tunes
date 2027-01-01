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

function createLyricsDomHarness(options = {}) {
  const createClassList = (initial = []) => {
    const set = new Set(initial);
    let mutations = 0;
    return {
      add: (...cls) => {
        cls.forEach((c) => {
          mutations += 1;
          set.add(c);
        });
      },
      remove: (...cls) => {
        cls.forEach((c) => {
          mutations += 1;
          set.delete(c);
        });
      },
      toggle: (cls, force) => {
        mutations += 1;
        if (force === undefined) {
          if (set.has(cls)) { set.delete(cls); return false; }
          set.add(cls); return true;
        }
        if (force) { set.add(cls); return true; }
        set.delete(cls); return false;
      },
      contains: (cls) => set.has(cls),
      getMutationCount: () => mutations,
      resetMutationCount: () => { mutations = 0; },
    };
  };

  const createEl = (id, initialClasses = []) => {
    const attrs = new Map();
    const scrollCalls = [];
    let children = [];
    const el = {
      id,
      dataset: {},
      style: {},
      classList: createClassList(initialClasses),
      isConnected: true,
      offsetParent: {},
      scrollTop: 0,
      scrollHeight: 2400,
      clientHeight: 400,
      _innerHTML: '',
      set innerHTML(val) {
        this._innerHTML = String(val);
        const matches = [...this._innerHTML.matchAll(/data-index="(\d+)"/g)];
        children = matches.map((m) => {
          const idx = Number(m[1]);
          return {
            dataset: { index: String(idx) },
            classList: createClassList(['lyric-line']),
            getBoundingClientRect: () => ({
              top: 40 + idx * 90 - el.scrollTop,
              height: 44,
            }),
            scrollIntoView: () => {},
          };
        });
      },
      get innerHTML() { return this._innerHTML; },
      querySelectorAll: (sel) => (sel === '.lyric-line' ? children : []),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      setAttribute: (k, v) => attrs.set(k, String(v)),
      addEventListener: () => {},
      getBoundingClientRect: () => ({ top: 0, height: el.clientHeight }),
      scrollTo: (opts) => {
        scrollCalls.push(opts);
        if (opts && typeof opts.top === 'number') el.scrollTop = opts.top;
      },
      _scrollCalls: scrollCalls,
    };
    return el;
  };

  const sidebarScroll = createEl('sidebar-lyrics-scroll');
  const fullscreenScroll = createEl('fullscreen-lyrics-scroll');
  const mobileContainer = createEl('mobile-lyrics-container');
  const mobileScroll = createEl('mobile-lyrics-scroll');
  const queueWrapper = createEl('queue-wrapper', ['queue-expanded', 'sidebar-show-lyrics']);
  const fullscreenPlayer = createEl('fullscreen-player', ['is-active']);
  const fullscreenBody = createEl('fullscreen-body');
  fullscreenBody.setAttribute('data-view', 'split');
  const syncBadge = createEl('sidebar-lyrics-sync-badge');
  const btnLyrics = createEl('btn-lyrics');
  const mTabLyrics = createEl('m-tab-lyrics');
  const body = createEl('body', ['mobile-player-open']);
  body.dataset.mobileTab = 'lyrics';

  const byId = {
    'sidebar-lyrics-scroll': sidebarScroll,
    'fullscreen-lyrics-scroll': fullscreenScroll,
    'mobile-lyrics-container': mobileContainer,
    'mobile-lyrics-scroll': mobileScroll,
    'queue-wrapper': queueWrapper,
    'fullscreen-player': fullscreenPlayer,
    'fullscreen-body': fullscreenBody,
    'sidebar-lyrics-sync-badge': syncBadge,
    'btn-lyrics': btnLyrics,
    'm-tab-lyrics': mTabLyrics,
  };

  let rafCount = 0;
  const doc = {
    body,
    visibilityState: options.visibilityState || 'visible',
    getElementById: (id) => byId[id] || null,
  };

  const state = { currentTrack: options.currentTrack || null };
  const audio = { currentTime: options.currentTime || 0 };

  const lyricsPath = path.join(__dirname, '..', 'src', 'js', 'lyrics.js');
  const source = fs.readFileSync(lyricsPath, 'utf8');
  const sandbox = {
    fetch: options.fetchImpl || (async () => makeResponse(404, {})),
    URLSearchParams: global.URLSearchParams,
    console: { warn() {}, log() {}, error() {} },
    document: doc,
    window: {},
    navigator: { onLine: true },
    state,
    audio,
    utils: { escapeHtml: (s) => String(s || '') },
    ui: { syncMobilePlayerTabs() {}, switchMobilePlayerTab() {} },
    requestAnimationFrame: (fn) => {
      rafCount += 1;
      fn();
      return rafCount;
    },
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
  };
  sandbox.window = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(`${source}\n;globalThis.__lyricsManager = lyricsManager;`, sandbox, { filename: lyricsPath });

  return {
    lm: sandbox.__lyricsManager,
    doc,
    state,
    audio,
    els: byId,
    getRafCount: () => rafCount,
    resetRafCount: () => { rafCount = 0; },
  };
}

test('lyricsManager renders synced, plain, instrumental, and empty states across all surfaces and toggles #sidebar-lyrics-sync-badge', () => {
  const { lm, els } = createLyricsDomHarness();

  // 1. Synced lyrics
  const syncedLrc = '[00:00.00] First line\n[00:05.00] Second line';
  lm.currentLyrics = { syncedLyrics: syncedLrc, parsedLines: lm.parseLrc(syncedLrc) };
  lm.setIndicator(true);
  lm.updateUI();
  assert.equal(els['sidebar-lyrics-sync-badge'].classList.contains('hidden'), false, 'Sync badge visible for synced lyrics');
  assert.ok(els['sidebar-lyrics-scroll'].innerHTML.includes('First line'));
  assert.ok(els['fullscreen-lyrics-scroll'].innerHTML.includes('First line'));
  assert.ok(els['mobile-lyrics-scroll'].innerHTML.includes('First line'));

  // 2. Plain lyrics
  lm.currentLyrics = { syncedLyrics: null, plainLyrics: 'Plain verse one', parsedLines: null };
  lm.setIndicator(true);
  lm.updateUI();
  assert.equal(els['sidebar-lyrics-sync-badge'].classList.contains('hidden'), true, 'Sync badge hidden for plain lyrics');
  assert.ok(els['sidebar-lyrics-scroll'].innerHTML.includes('Plain verse one'));
  assert.ok(els['fullscreen-lyrics-scroll'].innerHTML.includes('Plain verse one'));
  assert.ok(els['mobile-lyrics-scroll'].innerHTML.includes('Plain verse one'));

  // 3. Instrumental
  lm.currentLyrics = { syncedLyrics: null, plainLyrics: null, instrumental: true, parsedLines: null };
  lm.setIndicator(false);
  lm.updateUI();
  assert.equal(els['sidebar-lyrics-sync-badge'].classList.contains('hidden'), true, 'Sync badge hidden for instrumental');
  assert.ok(els['sidebar-lyrics-scroll'].innerHTML.includes('Instrumental Piece'));
  assert.ok(els['fullscreen-lyrics-scroll'].innerHTML.includes('Instrumental Piece'));

  // 4. Empty / unavailable
  lm.currentLyrics = null;
  lm.setIndicator(false);
  lm.updateUI();
  assert.equal(els['sidebar-lyrics-sync-badge'].classList.contains('hidden'), true, 'Sync badge hidden when unavailable');
  assert.ok(els['sidebar-lyrics-scroll'].innerHTML.includes('No lyrics available'));
  assert.ok(els['fullscreen-lyrics-scroll'].innerHTML.includes('No lyrics available'));
});

test('lyricsManager targets #mobile-lyrics-container as mobile scroll host and suppresses rAF when document is hidden unless forced', () => {
  const { lm, doc, els, getRafCount, resetRafCount } = createLyricsDomHarness();
  const sampleLrc = Array.from({ length: 12 }, (_, i) => `[00:${String(i * 4).padStart(2, '0')}.00] Line ${i}`).join('\n');

  lm.currentLyrics = { syncedLyrics: sampleLrc, parsedLines: lm.parseLrc(sampleLrc) };
  lm.updateUI();

  // Seek to line 8 (33s) -> mobile outer container scrolls, inner mobile-lyrics-scroll does not
  lm.syncTime(33, true);
  assert.ok(els['mobile-lyrics-container'].scrollTop > 0, '#mobile-lyrics-container should scroll on mobile');
  assert.equal(els['mobile-lyrics-scroll']._scrollCalls.length, 0, '#mobile-lyrics-scroll must not be scrolled directly');

  // Hide document -> non-forced sync must not schedule scroll rAF
  doc.visibilityState = 'hidden';
  resetRafCount();
  lm.syncTime(37, false);
  assert.equal(lm.activeLineIndex, 9);
  assert.equal(getRafCount(), 0, 'Hidden document must not schedule scroll rAF unless forceScroll is true');

  // Forced sync while document is hidden still scrolls visible surfaces
  lm.syncTime(41, true);
  assert.equal(lm.activeLineIndex, 10);
  assert.ok(getRafCount() > 0, 'forceScroll=true should still scroll visible surfaces');
});

test('fetchLyricsForTrack discards stale responses from overlapping fetches and mid-flight track switches', async () => {
  let resolveFirst;
  let resolveSecond;
  const firstPromise = new Promise((r) => { resolveFirst = r; });
  const secondPromise = new Promise((r) => { resolveSecond = r; });

  const { lm, state, els } = createLyricsDomHarness({
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('Track+One')) {
        await firstPromise;
        return makeResponse(200, {
          success: true,
          lyrics: { syncedLyrics: '[00:00.00] Stale Track One line' },
        });
      }
      if (u.includes('Track+Two')) {
        await secondPromise;
        return makeResponse(200, {
          success: true,
          lyrics: { syncedLyrics: '[00:00.00] Fresh Track Two line' },
        });
      }
      return makeResponse(404, {});
    },
  });

  const track1 = { id: 'track-1', name: 'Track One', artist: 'Artist One' };
  const track2 = { id: 'track-2', name: 'Track Two', artist: 'Artist Two' };

  state.currentTrack = track1;
  const p1 = lm.fetchLyricsForTrack(track1);

  state.currentTrack = track2;
  const p2 = lm.fetchLyricsForTrack(track2);

  // Second resolves first, first resolves last
  resolveSecond();
  await p2;
  assert.ok(els['sidebar-lyrics-scroll'].innerHTML.includes('Fresh Track Two line'));

  resolveFirst();
  const staleRes = await p1;
  assert.equal(staleRes, null, 'Out-of-order first fetch must abort and return null');
  assert.equal(lm.currentLyrics.syncedLyrics, '[00:00.00] Fresh Track Two line');
  assert.ok(els['sidebar-lyrics-scroll'].innerHTML.includes('Fresh Track Two line'));
  assert.ok(!els['sidebar-lyrics-scroll'].innerHTML.includes('Stale Track One line'));

  // Mid-flight track change without starting a second fetch also aborts stale response
  let resolveThird;
  const thirdPromise = new Promise((r) => { resolveThird = r; });
  const { lm: lm2, state: state2, els: els2 } = createLyricsDomHarness({
    fetchImpl: async () => {
      await thirdPromise;
      return makeResponse(200, {
        success: true,
        lyrics: { syncedLyrics: '[00:00.00] Should be dropped' },
      });
    },
  });

  const track3 = { id: 'track-3', name: 'Track Three', artist: 'Artist Three' };
  const track4 = { id: 'track-4', name: 'Track Four', artist: 'Artist Four' };
  state2.currentTrack = track3;
  const p3 = lm2.fetchLyricsForTrack(track3);
  state2.currentTrack = track4;
  resolveThird();
  const dropped = await p3;
  assert.equal(dropped, null, 'Fetch must abort when state.currentTrack ID changes mid-flight');
  assert.equal(lm2.currentLyrics, null);
  assert.ok(!els2['sidebar-lyrics-scroll'].innerHTML.includes('Should be dropped'));
});

test('syncTime reconciles hidden surfaces per-surface on open and keeps sequential playback updates O(1)', () => {
  const { lm, doc, els } = createLyricsDomHarness();

  // Start with fullscreen hidden, sidebar visible, mobile hidden
  els['fullscreen-player'].classList.remove('is-active');
  els['fullscreen-player'].classList.add('hidden');
  doc.body.classList.remove('mobile-player-open');
  doc.body.dataset.mobileTab = 'track';

  const sampleLrc = [
    '[00:00.00] Zero',
    '[00:05.00] One',
    '[00:10.00] Two',
    '[00:15.00] Three',
    '[00:20.00] Four',
    '[00:25.00] Five',
  ].join('\n');

  lm.currentLyrics = { syncedLyrics: sampleLrc, parsedLines: lm.parseLrc(sampleLrc) };
  lm.updateUI();

  const sidebarLines = els['sidebar-lyrics-scroll'].querySelectorAll('.lyric-line');
  const fsLines = els['fullscreen-lyrics-scroll'].querySelectorAll('.lyric-line');

  // Initial updateUI painted index 0 on both surfaces
  assert.equal(fsLines[0].classList.contains('active'), true);

  // Advance playback sequentially 1 -> 2 -> 3 -> 4 while fullscreen is hidden
  lm.syncTime(6, false);
  // Verify O(1) mutation count on next sequential step (1 -> 2)
  sidebarLines.forEach((l) => l.classList.resetMutationCount());
  lm.syncTime(11, false);
  const mutatedIndices = sidebarLines
    .map((l, idx) => (l.classList.getMutationCount() > 0 ? idx : -1))
    .filter((idx) => idx >= 0);
  assert.deepEqual(mutatedIndices, [1, 2], 'Sequential line-to-line tick must touch only previous and current lines (O(1))');

  lm.syncTime(16, false);
  lm.syncTime(21, false);
  assert.equal(lm.activeLineIndex, 4);

  // Fullscreen was hidden, so it should NOT have been scrolled or mutated during playback
  assert.equal(els['fullscreen-lyrics-scroll']._scrollCalls.length, 0, 'Hidden fullscreen panel must not be scrolled');

  // Now open fullscreen mid-song at line 4 (same activeLineIndex) and sync without forceScroll
  els['fullscreen-player'].classList.remove('hidden');
  els['fullscreen-player'].classList.add('is-active');
  lm.syncTime(21, false);

  for (let i = 0; i < 4; i++) {
    assert.equal(fsLines[i].classList.contains('past'), true, `Fullscreen line ${i} should be marked .past`);
    assert.equal(fsLines[i].classList.contains('active'), false, `Fullscreen line ${i} must not retain stale .active`);
  }
  assert.equal(fsLines[4].classList.contains('active'), true, 'Fullscreen line 4 should be marked .active');
  assert.equal(fsLines[4].classList.contains('past'), false, 'Active line must not be marked .past');
  assert.equal(fsLines[5].classList.contains('active'), false);
  assert.equal(fsLines[5].classList.contains('past'), false);
});




