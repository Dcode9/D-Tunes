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
