#!/usr/bin/env node
/**
 * Remote Taste Hydration Benchmark (500 / 1,500 / 3,000 joined rows)
 *
 * Compares:
 *   BEFORE: Wide PostgREST rows (with id, started_at, ended_at, and full raw JioSaavn
 *           metadata JSONB ~1.4 KiB/row) + two-pass scoring (deriveSongScores + rebuildTasteProfile)
 *   AFTER (cold): Slim PostgREST rows (covering-index columns + language/year/url JSON path
 *                 projections) + single-pass buildTasteSnapshotFromEvents
 *   AFTER (warm): Per-user in-memory taste cache hit (0 PostgREST requests, 0 JSON bytes)
 *
 * Usage: node benchmarks/remote-taste-hydration.mjs
 */
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const store = require('../lib/jsonStore');
const { rebuildTasteProfile } = require('../lib/recommendationEngine');

const USER_ID = '11111111-2222-4333-8444-555555555555';
const ROW_COUNTS = [500, 1500, 3000];
const ITERATIONS = 10;

const LANGUAGES = ['Hindi', 'Tamil', 'Punjabi', 'English', 'Telugu'];
const ARTISTS = [
  'Arijit Singh', 'Pritam', 'Shreya Ghoshal', 'A.R. Rahman', 'Anirudh Ravichander',
  'The Weeknd', 'Taylor Swift', 'Diljit Dosanjh', 'Vishal-Shekhar', 'Sachin-Jigar',
];
const MOODS = ['chill', 'energetic', 'romantic', 'focus', 'happy'];

function buildRawJioSaavnMetadata(i) {
  const artist = ARTISTS[i % ARTISTS.length];
  const feat = ARTISTS[(i + 3) % ARTISTS.length];
  return {
    id: `saavn_${i % 250}`,
    name: `Track Title ${i % 250} (From "Soundtrack ${i % 40}")`,
    title: `Track Title ${i % 250}`,
    type: 'song',
    year: String(2012 + (i % 15)),
    releaseDate: `${2012 + (i % 15)}-05-14`,
    duration: 185 + (i % 90),
    label: 'T-Series Music Records Pvt Ltd',
    explicitContent: false,
    playCount: 1500000 + i * 321,
    language: LANGUAGES[i % LANGUAGES.length],
    hasLyrics: true,
    lyricsId: `lyr_${i}`,
    url: `https://aac.saavncdn.com/audio/track_${i % 250}_320.mp4`,
    copyright: '© 2024 Super Cassettes Industries Private Limited',
    album: {
      id: `alb_${i % 40}`,
      name: `Album ${i % 40}`,
      url: `https://www.jiosaavn.com/album/album-${i % 40}/alb_${i % 40}`,
    },
    artists: {
      primary: [
        { id: `art_${i % 10}`, name: artist, role: 'primary_artists', image: [{ quality: '500x500', url: `https://c.saavncdn.com/artists/${i % 10}_500x500.jpg` }] },
      ],
      featured: [
        { id: `art_${(i + 3) % 10}`, name: feat, role: 'featured_artists', image: [{ quality: '500x500', url: `https://c.saavncdn.com/artists/${(i + 3) % 10}_500x500.jpg` }] },
      ],
      all: [
        { id: `art_${i % 10}`, name: artist, role: 'singer' },
        { id: `art_${(i + 3) % 10}`, name: feat, role: 'music' },
      ],
    },
    image: [
      { quality: '50x50', url: `https://c.saavncdn.com/${i % 250}_50x50.jpg` },
      { quality: '150x150', url: `https://c.saavncdn.com/${i % 250}_150x150.jpg` },
      { quality: '500x500', url: `https://c.saavncdn.com/${i % 250}_500x500.jpg` },
    ],
    downloadUrl: [
      { quality: '12kbps', url: `https://aac.saavncdn.com/audio/track_${i % 250}_12.mp4` },
      { quality: '48kbps', url: `https://aac.saavncdn.com/audio/track_${i % 250}_48.mp4` },
      { quality: '96kbps', url: `https://aac.saavncdn.com/audio/track_${i % 250}_96.mp4` },
      { quality: '160kbps', url: `https://aac.saavncdn.com/audio/track_${i % 250}_160.mp4` },
      { quality: '320kbps', url: `https://aac.saavncdn.com/audio/track_${i % 250}_320.mp4` },
    ],
  };
}

function generateTables(totalRows, slim) {
  const perTable = Math.floor(totalRows / 3);
  const rem = totalRows - perTable * 3;
  const now = Date.now();

  const makeTrack = (i) => {
    const base = {
      id: `saavn_${i % 250}`,
      title: `Track Title ${i % 250}`,
      artist: `${ARTISTS[i % ARTISTS.length]}, ${ARTISTS[(i + 3) % ARTISTS.length]}`,
      album: `Album ${i % 40}`,
      duration_ms: (185 + (i % 90)) * 1000,
      artwork_url: `https://c.saavncdn.com/${i % 250}_500x500.jpg`,
    };
    if (slim) {
      return {
        ...base,
        language: LANGUAGES[i % LANGUAGES.length],
        year: String(2012 + (i % 15)),
        url: `https://aac.saavncdn.com/audio/track_${i % 250}_320.mp4`,
      };
    }
    return { ...base, metadata: buildRawJioSaavnMetadata(i) };
  };

  const history = Array.from({ length: perTable + rem }, (_, i) => {
    const ts = new Date(now - i * 1800 * 1000).toISOString();
    const row = {
      user_id: USER_ID,
      track_id: `saavn_${i % 250}`,
      played_at: ts,
      duration_ms: (170 + (i % 60)) * 1000,
      client: i % 2 === 0 ? 'dtunes-web' : 'dtunes-android',
      context: { mood: MOODS[i % MOODS.length], source: 'home' },
      client_event_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      dtunes_tracks: makeTrack(i),
    };
    if (!slim) {
      row.id = i + 1;
      row.started_at = new Date(now - i * 1800 * 1000 - 200000).toISOString();
      row.ended_at = ts;
    }
    return row;
  });

  const likes = Array.from({ length: perTable }, (_, i) => ({
    user_id: USER_ID,
    track_id: `saavn_${i % 250}`,
    created_at: new Date(now - i * 3600 * 1000).toISOString(),
    dtunes_tracks: makeTrack(i),
  }));

  const library = Array.from({ length: perTable }, (_, i) => ({
    user_id: USER_ID,
    track_id: `saavn_${(i + 7) % 250}`,
    created_at: new Date(now - i * 5400 * 1000).toISOString(),
    dtunes_tracks: makeTrack(i + 7),
  }));

  return {
    dtunes_history: JSON.stringify(history),
    dtunes_likes: JSON.stringify(likes),
    dtunes_library: JSON.stringify(library),
  };
}

function createSerializedFetch(serializedTables) {
  let bytesTransferred = 0;
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    for (const [table, jsonText] of Object.entries(serializedTables)) {
      if (url.includes(`/rest/v1/${table}`)) {
        bytesTransferred += Buffer.byteLength(jsonText, 'utf8');
        return {
          ok: true,
          status: 200,
          json: async () => JSON.parse(jsonText),
        };
      }
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  fetchImpl.stats = () => ({ bytesTransferred, calls });
  fetchImpl.reset = () => { bytesTransferred = 0; calls = 0; };
  return fetchImpl;
}

async function runBaselineTwoPass(fetchImpl) {
  const events = await store.fetchRemoteTasteEvents(USER_ID, { enabled: true, fetch: fetchImpl });
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const userSongScores = store.deriveSongScores(events);
  const profile = { user_id: USER_ID, ...rebuildTasteProfile(events, userSongScores) };
  const recentEvents = events.filter((event) => new Date(event.created_at || 0).getTime() >= cutoff);
  return { profile, recentEvents, userSongScores };
}

function pctReduction(before, after) {
  if (!before) return '0.0%';
  return `-${(((before - after) / before) * 100).toFixed(1)}%`;
}

async function benchRowCount(totalRows) {
  const wideTables = generateTables(totalRows, false);
  const slimTables = generateTables(totalRows, true);

  const wideFetch = createSerializedFetch(wideTables);
  const slimFetch = createSerializedFetch(slimTables);

  // Warmup
  await runBaselineTwoPass(wideFetch);
  await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: slimFetch });

  // Measure BEFORE (wide payload + two-pass scoring)
  wideFetch.reset();
  const tBefore0 = performance.now();
  for (let i = 0; i < ITERATIONS; i++) {
    await runBaselineTwoPass(wideFetch);
  }
  const beforeMeanMs = (performance.now() - tBefore0) / ITERATIONS;
  const beforeBytes = Math.round(wideFetch.stats().bytesTransferred / ITERATIONS);

  // Measure AFTER cold (slim payload + single-pass scoring)
  slimFetch.reset();
  const tAfterCold0 = performance.now();
  for (let i = 0; i < ITERATIONS; i++) {
    await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: slimFetch });
  }
  const afterColdMeanMs = (performance.now() - tAfterCold0) / ITERATIONS;
  const afterColdBytes = Math.round(slimFetch.stats().bytesTransferred / ITERATIONS);

  // Measure AFTER warm (per-user taste cache hit)
  store.clearTasteCache();
  slimFetch.reset();
  await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: slimFetch, useCache: true });
  slimFetch.reset();
  const tAfterWarm0 = performance.now();
  for (let i = 0; i < ITERATIONS; i++) {
    await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: slimFetch, useCache: true });
  }
  const afterWarmMeanMs = (performance.now() - tAfterWarm0) / ITERATIONS;
  const afterWarmBytes = slimFetch.stats().bytesTransferred;
  const afterWarmCalls = slimFetch.stats().calls;
  store.clearTasteCache();

  return {
    rows: totalRows,
    before: {
      payloadBytes: beforeBytes,
      payloadMiB: Number((beforeBytes / (1024 * 1024)).toFixed(3)),
      meanMs: Number(beforeMeanMs.toFixed(2)),
    },
    afterCold: {
      payloadBytes: afterColdBytes,
      payloadMiB: Number((afterColdBytes / (1024 * 1024)).toFixed(3)),
      meanMs: Number(afterColdMeanMs.toFixed(2)),
      bytesDelta: pctReduction(beforeBytes, afterColdBytes),
      cpuDelta: pctReduction(beforeMeanMs, afterColdMeanMs),
    },
    afterWarm: {
      payloadBytes: afterWarmBytes,
      postgrestCalls: afterWarmCalls,
      meanMs: Number(afterWarmMeanMs.toFixed(4)),
    },
  };
}

const results = [];
for (const count of ROW_COUNTS) {
  results.push(await benchRowCount(count));
}

console.log('=== Remote Taste Hydration Benchmark (Before vs After) ===');
console.log(JSON.stringify(results, null, 2));
