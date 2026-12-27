'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  TRENDING_PLAYLIST_SOURCES,
  getDailyDateKey,
  scoreAndRankCandidates,
  applyDiversityOrdering,
  curateDailyTrending,
  clearTrendingCache,
} = require('../lib/trendingService');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeSong(id, title, artist, year, language = 'hindi') {
  return { id, saavn_id: id, title, name: title, artist, year, language, duration: 180 };
}

test('getDailyDateKey rolls over at IST midnight (Asia/Kolkata)', () => {
  // 2026-12-23T18:29:59Z -> 2026-12-23 23:59:59 IST
  const beforeMidnight = Date.parse('2026-12-23T18:29:59Z');
  // 2026-12-23T18:30:01Z -> 2026-12-24 00:00:01 IST
  const afterMidnight = Date.parse('2026-12-23T18:30:01Z');
  assert.equal(getDailyDateKey(beforeMidnight), '2026-12-23');
  assert.equal(getDailyDateKey(afterMidnight), '2026-12-24');
});

test('TRENDING_PLAYLIST_SOURCES excludes old 2015 sad songs playlist and uses live editorial charts', () => {
  const ids = TRENDING_PLAYLIST_SOURCES.map((s) => s.id);
  assert.ok(!ids.includes('158221835'), 'Must not include Best Of Sad Songs - Hindi (2015)');
  assert.ok(ids.includes('1134548194'), 'Must include India Superhits Top 50');
  assert.ok(ids.includes('47599074'), 'Must include Now Trending');
});

test('scoreAndRankCandidates rewards cross-chart overlap & recency over old throwbacks', () => {
  const freshHit = makeSong('s-fresh', 'Fresh Hit', 'Artist A', 2026, 'hindi');
  const oldSad = makeSong('s-old', 'Old Sad Song', 'Artist B', 2015, 'hindi');
  const singleFresh = makeSong('s-single', 'Single Chart Fresh', 'Artist C', 2026, 'punjabi');

  const ranked = scoreAndRankCandidates([
    { label: 'India Superhits Top 50', weight: 1.35, songs: [oldSad, freshHit] },
    { label: 'Now Trending', weight: 1.25, songs: [freshHit, singleFresh] },
  ], '2026-12-23');

  assert.equal(ranked[0].id, 's-fresh');
  assert.equal(ranked[0].charts.length, 2);
  assert.ok(ranked.findIndex((e) => e.id === 's-single') < ranked.findIndex((e) => e.id === 's-old'));
});

test('applyDiversityOrdering avoids clustering more than 2 tracks by same lead artist near the top', () => {
  const entries = [
    { id: '1', song: makeSong('1', 'Track 1', 'Same Artist', 2026) },
    { id: '2', song: makeSong('2', 'Track 2', 'Same Artist', 2026) },
    { id: '3', song: makeSong('3', 'Track 3', 'Same Artist', 2026) },
    { id: '4', song: makeSong('4', 'Track 4', 'Other Artist', 2026) },
  ];
  const ordered = applyDiversityOrdering(entries, 4);
  assert.deepEqual(ordered.map((s) => s.id), ['1', '2', '4', '3']);
});

test('curateDailyTrending honors verified LLM ordering, rejects hallucinated IDs, and backfills gaps', async () => {
  clearTrendingCache();
  const buckets = [{
    label: 'India Superhits Top 50',
    weight: 1.35,
    songs: [
      makeSong('a', 'Song A', 'Artist 1', 2026, 'hindi'),
      makeSong('b', 'Song B', 'Artist 2', 2026, 'punjabi'),
      makeSong('c', 'Song C', 'Artist 3', 2026, 'haryanvi'),
      makeSong('d', 'Song D', 'Artist 4', 2026, 'english'),
      makeSong('e', 'Song E', 'Artist 5', 2026, 'tamil'),
    ],
  }];

  const res = await curateDailyTrending(buckets, {
    limit: 5,
    dateKey: '2026-12-23',
    callAIWithMeta: async () => ({
      ok: true,
      data: { ids: ['d', 'HALLUCINATED_ID', 'b', 'd', 'e'] },
    }),
  });

  assert.equal(res.curatedBy, 'llm+charts');
  // Drops HALLUCINATED_ID and duplicate 'd', keeps LLM order, backfills 'a' and 'c'
  assert.deepEqual(res.songs.map((s) => s.id), ['d', 'b', 'e', 'a', 'c']);
});

test('curateDailyTrending falls back deterministically when LLM fails', async () => {
  clearTrendingCache();
  const buckets = [{
    label: 'Now Trending',
    weight: 1.25,
    songs: [
      makeSong('x1', 'Hit 1', 'Artist X', 2026),
      makeSong('x2', 'Hit 2', 'Artist Y', 2026),
      makeSong('x3', 'Hit 3', 'Artist Z', 2026),
      makeSong('x4', 'Hit 4', 'Artist W', 2026),
    ],
  }];

  const res = await curateDailyTrending(buckets, {
    limit: 4,
    dateKey: '2026-12-23',
    callAIWithMeta: async () => { throw new Error('LLM unavailable'); },
  });

  assert.equal(res.curatedBy, 'charts');
  assert.deepEqual(res.songs.map((s) => s.id), ['x1', 'x2', 'x3', 'x4']);
});

test('client wiring uses /api/catalog/trending and daily IST dateKey cache', () => {
  const apiJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/api.js'), 'utf8');
  const aiHubJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/ai-hub.js'), 'utf8');

  assert.ok(apiJs.includes('/api/catalog/trending?limit='));
  assert.ok(apiJs.includes("if (typeof navigator !== 'undefined' && !navigator.onLine) return [];"));
  assert.ok(aiHubJs.includes("const TRENDING_CACHE_KEY = 'dtunes_trending_cache_v2'"));
  assert.ok(aiHubJs.includes("LEGACY_TRENDING_CACHE_KEY = 'dtunes_trending_cache_v1'"));
  assert.ok(aiHubJs.includes('localStorage.removeItem(LEGACY_TRENDING_CACHE_KEY)'));
  assert.ok(aiHubJs.includes('getTrendingDateKey'));
  assert.ok(aiHubJs.includes('data.dateKey !== todayKey'));
  assert.ok(aiHubJs.includes('getNextMidnightIstMs'));
});

test('fetchAppleMusicIndiaBucket matches Apple Music India songs onto JioSaavn and rejects mismatches', async () => {
  const { fetchAppleMusicIndiaBucket, titlesRoughlyMatch } = require('../lib/trendingService');
  assert.equal(titlesRoughlyMatch('Veezha Veera', 'Veezha Veera (From "O.M: Operation Mole")'), true);
  assert.equal(titlesRoughlyMatch('Ashke', 'Totally Different Track'), false);

  const bucket = await fetchAppleMusicIndiaBucket(
    async (query) => {
      if (/ashke/i.test(query)) return [makeSong('j-ashke', 'Ashke', 'Karan Aujla', 2026, 'punjabi')];
      return [makeSong('j-bad', 'Unrelated Song', 'Someone', 2020, 'hindi')];
    },
    {
      appleFetchImpl: async () => ({
        ok: true,
        json: async () => ({
          feed: {
            results: [
              { name: 'Ashke', artistName: 'Karan Aujla & MXRCI' },
              { name: 'Missing Track (From "Movie")', artistName: 'Unknown' },
            ],
          },
        }),
      }),
    }
  );

  assert.ok(bucket);
  assert.equal(bucket.id, 'apple-music-in');
  assert.equal(bucket.weight, 1.5);
  assert.deepEqual(bucket.songs.map((s) => s.id), ['j-ashke']);
});

test('cold-start Supabase hit returns today snapshot immediately without upstream JioSaavn/LLM fan-out', async () => {
  const saavnClient = require('../lib/saavnClient');
  saavnClient.clearCache();

  let upstreamCalls = 0;
  let aiCalls = 0;
  const storedSongs = [
    makeSong('sb-1', 'Supabase Hit 1', 'Artist A', 2026, 'hindi'),
    makeSong('sb-2', 'Supabase Hit 2', 'Artist B', 2026, 'punjabi'),
  ];

  const supabaseFetch = async (url) => {
    assert.ok(url.includes('/rest/v1/dtunes_daily_trending'), 'Must query dtunes_daily_trending');
    return {
      ok: true,
      status: 200,
      json: async () => [{
        date_key: '2026-12-26',
        songs: storedSongs,
        curated_by: 'llm+charts',
        song_count: 2,
        refresh_lease_until: null,
        updated_at: '2026-12-26T00:05:00.000Z',
      }],
    };
  };

  const result = await saavnClient.getTrendingWithMeta(10, {
    dateKey: '2026-12-26',
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'test-service-role-key',
    supabaseFetch,
    fetchImpl: async () => {
      upstreamCalls += 1;
      throw new Error('Should not call upstream JioSaavn on Supabase hit');
    },
    callAIWithMeta: async () => {
      aiCalls += 1;
      return { ok: true, data: { ids: [] } };
    },
  });

  assert.equal(result.source, 'supabase');
  assert.equal(result.stale, false);
  assert.equal(result.curated, true);
  assert.equal(result.curatedBy, 'llm+charts');
  assert.equal(result.dateKey, '2026-12-26');
  assert.deepEqual(result.songs.map((s) => s.id), ['sb-1', 'sb-2']);
  assert.equal(upstreamCalls, 0, 'Must not trigger upstream JioSaavn calls on Supabase hit');
  assert.equal(aiCalls, 0, 'Must not trigger LLM calls on Supabase hit');
  saavnClient.clearCache();
});

test('midnight IST rollover serves prior-day Supabase snapshot immediately and runs single-flight background refresh', async () => {
  const saavnClient = require('../lib/saavnClient');
  saavnClient.clearCache();

  const priorSongs = [
    makeSong('prev-1', 'Yesterday Hit 1', 'Artist Y', 2026, 'hindi'),
    makeSong('prev-2', 'Yesterday Hit 2', 'Artist Z', 2026, 'punjabi'),
  ];
  const freshUpstreams = [
    { id: 'new-1', name: 'Today Hit 1', artists: { primary: [{ name: 'Artist N1' }] }, year: '2026', language: 'hindi', duration: 200, downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/new-1.mp4' }] },
    { id: 'new-2', name: 'Today Hit 2', artists: { primary: [{ name: 'Artist N2' }] }, year: '2026', language: 'punjabi', duration: 210, downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/new-2.mp4' }] },
    { id: 'new-3', name: 'Today Hit 3', artists: { primary: [{ name: 'Artist N3' }] }, year: '2026', language: 'tamil', duration: 190, downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/new-3.mp4' }] },
    { id: 'new-4', name: 'Today Hit 4', artists: { primary: [{ name: 'Artist N4' }] }, year: '2026', language: 'english', duration: 195, downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/new-4.mp4' }] },
  ];

  let leaseClaims = 0;
  const persistedRows = [];
  const rowsByDate = new Map([
    ['2026-12-25', {
      date_key: '2026-12-25',
      songs: priorSongs,
      curated_by: 'llm+charts',
      song_count: priorSongs.length,
      refresh_lease_until: null,
    }],
  ]);

  const supabaseStore = {
    async readSnapshots(dateKey) {
      const todayRow = rowsByDate.get(dateKey) || null;
      const today = todayRow && todayRow.songs.length > 0
        ? { dateKey: todayRow.date_key, curatedBy: todayRow.curated_by, songs: todayRow.songs }
        : null;
      const priorRow = rowsByDate.get('2026-12-25');
      const prior = priorRow ? { dateKey: priorRow.date_key, curatedBy: priorRow.curated_by, songs: priorRow.songs } : null;
      return { today, prior, todayRow };
    },
    async claimLease() {
      leaseClaims += 1;
      return true;
    },
    async upsertSnapshot(payload) {
      persistedRows.push(payload);
      rowsByDate.set(payload.date_key, payload);
    },
  };

  let upstreamFetches = 0;
  const fetchImpl = async () => {
    upstreamFetches += 1;
    await new Promise((r) => setTimeout(r, 20));
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { songs: freshUpstreams } }),
    };
  };

  // Two concurrent requests right after midnight IST both get yesterday's snapshot immediately
  const [r1, r2] = await Promise.all([
    saavnClient.getTrendingWithMeta(10, {
      dateKey: '2026-12-26',
      supabaseStore,
      fetchImpl,
      disableExternalCharts: true,
      callAIWithMeta: async () => ({ ok: true, data: { ids: ['new-4', 'new-2', 'new-1', 'new-3'] } }),
    }),
    saavnClient.getTrendingWithMeta(10, {
      dateKey: '2026-12-26',
      supabaseStore,
      fetchImpl,
      disableExternalCharts: true,
      callAIWithMeta: async () => ({ ok: true, data: { ids: ['new-4', 'new-2', 'new-1', 'new-3'] } }),
    }),
  ]);

  assert.equal(r1.source, 'supabase-stale');
  assert.equal(r1.stale, true);
  assert.deepEqual(r1.songs.map((s) => s.id), ['prev-1', 'prev-2']);
  assert.equal(r2.source, 'supabase-stale');
  assert.equal(r2.stale, true);

  // Wait for single-flight background refresh to complete
  assert.ok(r1.refreshPromise, 'Must expose background refresh promise');
  await r1.refreshPromise;

  assert.equal(leaseClaims, 1, 'Single-flight background refresh must claim lease only once');
  assert.equal(persistedRows.length, 1, 'Must persist today snapshot once to Supabase');
  assert.equal(persistedRows[0].date_key, '2026-12-26');
  assert.equal(persistedRows[0].curated_by, 'llm+charts');
  assert.ok(upstreamFetches > 0);

  // Subsequent request (even after clearing memory cache) reads today's freshly persisted snapshot
  saavnClient.clearCache();
  const afterRefresh = await saavnClient.getTrendingWithMeta(10, {
    dateKey: '2026-12-26',
    supabaseStore,
    fetchImpl: async () => { throw new Error('Should not refetch upstream after Supabase persist'); },
  });
  assert.equal(afterRefresh.source, 'supabase');
  assert.equal(afterRefresh.stale, false);
  assert.equal(afterRefresh.dateKey, '2026-12-26');
  assert.deepEqual(afterRefresh.songs.map((s) => s.id), ['new-4', 'new-2', 'new-1', 'new-3']);
  saavnClient.clearCache();
});

test('deadline-bounded cold compute degrades cleanly to charts ranking and does not abort snapshot persist on client disconnect', async () => {
  const saavnClient = require('../lib/saavnClient');
  saavnClient.clearCache();

  // 1. Tight deadline skips LLM and degrades deterministically to charts ranking
  const buckets = [{
    label: 'India Superhits Top 50',
    weight: 1.35,
    songs: [
      makeSong('c1', 'Chart 1', 'A1', 2026),
      makeSong('c2', 'Chart 2', 'A2', 2026),
      makeSong('c3', 'Chart 3', 'A3', 2026),
      makeSong('c4', 'Chart 4', 'A4', 2026),
    ],
  }];
  let llmCalled = false;
  const nowFixed = 1_700_000_000_000;
  const degraded = await curateDailyTrending(buckets, {
    limit: 4,
    dateKey: '2026-12-26',
    now: () => nowFixed,
    deadlineMs: nowFixed + 500, // below MIN_LLM_REMAINING_MS
    callAIWithMeta: async () => {
      llmCalled = true;
      return { ok: true, data: { ids: ['c4', 'c3', 'c2', 'c1'] } };
    },
  });
  assert.equal(llmCalled, false, 'Tight deadline must skip LLM and degrade cleanly to deterministic charts');
  assert.equal(degraded.curatedBy, 'charts');
  assert.deepEqual(degraded.songs.map((s) => s.id), ['c1', 'c2', 'c3', 'c4']);

  // 2. Single client disconnect rejects that caller without aborting active cold compute + Supabase persist
  const persisted = [];
  let persistResolve;
  const persistDone = new Promise((r) => { persistResolve = r; });

  const supabaseStore = {
    async readSnapshots() { return { today: null, prior: null, todayRow: null }; },
    async upsertSnapshot(payload) {
      persisted.push(payload);
      persistResolve();
    },
  };

  const clientController = new AbortController();
  const coldPromise = saavnClient.getTrendingWithMeta(5, {
    dateKey: '2026-12-26',
    signal: clientController.signal,
    deadlineMs: Date.now() + 5000,
    supabaseStore,
    disableExternalCharts: true,
    fetchImpl: async () => {
      await new Promise((r) => setTimeout(r, 40));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            songs: [
              { id: 'd-1', name: 'Detached 1', artists: { primary: [{ name: 'Art 1' }] }, year: '2026', language: 'hindi', duration: 200, downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/d-1.mp4' }] },
            ],
          },
        }),
      };
    },
  });

  // Disconnect client mid-flight
  setTimeout(() => clientController.abort(new Error('Client closed')), 10);
  await assert.rejects(() => coldPromise, { name: 'AbortError' });

  // Detached compute & Supabase persist must still complete
  await persistDone;
  assert.equal(persisted.length, 1, 'Snapshot persist must complete even after single client disconnect');
  assert.equal(persisted[0].date_key, '2026-12-26');
  assert.equal(persisted[0].songs[0].saavn_id, 'd-1');
  saavnClient.clearCache();
});

test('api/index.js returns daily-aligned Cache-Control for curated trending and no-store for errors', () => {
  const { resolveApiCacheControl } = require('../api/index');
  const { buildTrendingCacheControl } = require('../lib/trendingService');

  const okHeader = resolveApiCacheControl('GET', '/api/catalog/trending', 200);
  assert.match(okHeader, /^public, s-maxage=(\d+), stale-while-revalidate=86400$/);
  const sMaxAge = Number(okHeader.match(/s-maxage=(\d+)/)[1]);
  assert.ok(sMaxAge > 300 && sMaxAge <= 86400, `Expected s-maxage > 300 and <= 86400, got ${sMaxAge}`);

  assert.equal(resolveApiCacheControl('GET', '/api/catalog/trending', 503), 'no-store, private');
  assert.equal(resolveApiCacheControl('GET', '/api/catalog/trending', 500), 'no-store, private');
  assert.equal(buildTrendingCacheControl(Date.now(), { stale: true }), 'public, s-maxage=60, stale-while-revalidate=300');
});

test('client caches Tier 2 fallback for 10-15 min while keeping midnight IST for Tier 1 curated lists', async () => {
  const vm = require('node:vm');
  const apiJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/api.js'), 'utf8');
  const aiHubJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/ai-hub.js'), 'utf8');

  // Verify /trending proxy timeout is raised above bounded server compute budget (8500ms)
  assert.match(apiJs, /isTrendingPath\s*\?\s*10500\s*:\s*4500/);
  assert.ok(apiJs.includes('_trendingMeta'), 'src/js/api.js must attach _trendingMeta source metadata');

  // Execute writeTrendingCache directly from ai-hub.js in an isolated VM to test TTL behavior
  const storage = new Map();
  const fixedNow = Date.parse('2026-12-26T04:00:00.000Z'); // 09:30 IST (14.5h before midnight IST)
  const sandbox = {
    Date: class MockDate extends Date {
      constructor(...args) {
        if (args.length === 0) super(fixedNow);
        else super(...args);
      }
      static now() { return fixedNow; }
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    Intl,
    Math,
    JSON,
    Array,
    Object,
    Number,
    String,
  };
  const snippetStart = aiHubJs.indexOf("const TRENDING_CACHE_KEY = 'dtunes_trending_cache_v2';");
  const snippetEnd = aiHubJs.indexOf('async function searchTrackData(', snippetStart);
  assert.ok(snippetStart > 0 && snippetEnd > snippetStart, 'Could not locate trending cache helpers in src/js/ai-hub.js');

  const helperCode = `${aiHubJs.slice(snippetStart, snippetEnd)}\nthis.__exports = { writeTrendingCache, getNextMidnightIstMs };`;
  vm.runInNewContext(helperCode, sandbox);
  const { writeTrendingCache, getNextMidnightIstMs } = sandbox.__exports;

  // 1. Tier 1 curated list caches until midnight IST
  const curatedSongs = [{ id: 't1', title: 'Curated Hit' }];
  Object.defineProperty(curatedSongs, '_trendingMeta', { value: { source: 'curated', curated: true }, enumerable: false });
  writeTrendingCache(curatedSongs);
  const curatedStored = JSON.parse(storage.get('dtunes_trending_cache_v2'));
  assert.equal(curatedStored.source, 'curated');
  assert.equal(Date.parse(curatedStored.expiresAt), getNextMidnightIstMs(fixedNow));

  // 2. Tier 2 fallback list caches for 10-15 minutes instead of midnight IST
  const fallbackSongs = [{ id: 'f1', title: 'Fallback Hit' }];
  Object.defineProperty(fallbackSongs, '_trendingMeta', { value: { source: 'fallback', curated: false }, enumerable: false });
  writeTrendingCache(fallbackSongs);
  const fallbackStored = JSON.parse(storage.get('dtunes_trending_cache_v2'));
  const fallbackTtlMs = Date.parse(fallbackStored.expiresAt) - fixedNow;
  assert.equal(fallbackStored.source, 'fallback');
  assert.ok(fallbackTtlMs >= 10 * 60 * 1000 && fallbackTtlMs <= 15 * 60 * 1000,
    `Expected fallback TTL between 10 and 15 min, got ${fallbackTtlMs}ms`);
});
