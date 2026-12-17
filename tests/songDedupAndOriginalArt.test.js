'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dedup = require('../lib/deduplication');
const saavnClient = require('../lib/saavnClient');

const ROOT = path.resolve(__dirname, '..');

function loadFrontendUtils(storage = new Map()) {
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    URL,
    setTimeout,
    clearTimeout,
    localStorage,
    window: {},
    document: { createElement: () => ({ style: {} }) },
    FALLBACK_ART: 'DTunes.svg',
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
  vm.runInNewContext(`${utilsSrc}\nglobalThis.utils = utils;`, ctx, { filename: 'src/js/utils.js' });
  return { utils: ctx.utils, ctx, localStorage };
}

test('Backend compilation/repack detection identifies hits compilations and spares studio albums', () => {
  const compilations = [
    '2026 Hits',
    'Top Bollywood Hits 2026',
    "Now That's What I Call Music 88",
    'Summer Hits 2025',
    'Best Of The Weeknd',
    'Ultimate Workout Mix',
    'Top 50 Global Viral Hits',
    'Party Anthems Vol. 3',
    'Road Trip Playlist Essentials',
    'Greatest Hits Collection',
  ];
  for (const album of compilations) {
    assert.equal(dedup.isCompilationAlbum(album), true, `Expected "${album}" to be detected as compilation`);
  }

  const originals = [
    'After Hours',
    'Starboy',
    'Aashiqui 2',
    'Brahmastra (Original Motion Picture Soundtrack)',
    'Rockstar',
    'Midnight Memories',
    'Blinding Lights',
    'Divide',
  ];
  for (const album of originals) {
    assert.equal(dedup.isCompilationAlbum(album), false, `Expected "${album}" NOT to be flagged as compilation`);
  }

  assert.equal(dedup.isVariousArtists('Various Artists'), true);
  assert.equal(dedup.isVariousArtists('The Weeknd'), false);
  assert.equal(dedup.isCompilationRelease({ album: 'After Hours', artist: 'Various Artists' }), true);
  assert.equal(dedup.isCompilationRelease({ album: 'After Hours', artist: 'The Weeknd' }), false);
});

test('Backend deduplicateSongs prefers original studio release over compilation regardless of order', () => {
  const compilation = {
    id: 'comp-2026',
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: '2026 Hits',
    year: '2026',
    duration: 200,
    img: 'https://cdn.example.com/2026-hits-500x500.jpg',
    url: 'https://cdn.example.com/comp.mp4',
  };
  const original = {
    id: 'orig-2020',
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    year: '2020',
    duration: 200,
    img: 'https://cdn.example.com/after-hours-500x500.jpg',
    url: 'https://cdn.example.com/orig.mp4',
  };

  // Compilation appears first in upstream response
  const res1 = dedup.deduplicateSongs([compilation, original]);
  assert.equal(res1.length, 1);
  assert.equal(res1[0].id, 'orig-2020');
  assert.equal(res1[0].album, 'After Hours');
  assert.equal(res1[0].img, 'https://cdn.example.com/after-hours-500x500.jpg');

  // Original appears first in upstream response
  const res2 = dedup.deduplicateSongs([original, compilation]);
  assert.equal(res2.length, 1);
  assert.equal(res2[0].id, 'orig-2020');
  assert.equal(res2[0].album, 'After Hours');
  assert.equal(res2[0].img, 'https://cdn.example.com/after-hours-500x500.jpg');
});

test('Backend deduplicateSongs matches Various Artists compilation duplicates and preserves distinct musical versions', () => {
  const tracks = [
    {
      id: 'va-1',
      title: 'Kesariya (From "Brahmastra")',
      artist: 'Various Artists',
      album: 'Top Bollywood Hits 2026',
      year: '2026',
      duration: 268,
      img: 'https://cdn.example.com/hits-2026.jpg',
    },
    {
      id: 'orig-1',
      title: 'Kesariya',
      artist: 'Arijit Singh',
      album: 'Brahmastra',
      year: '2022',
      duration: 268,
      img: 'https://cdn.example.com/brahmastra.jpg',
    },
    {
      id: 'acoustic-1',
      title: 'Kesariya (Acoustic)',
      artist: 'Arijit Singh',
      album: 'Kesariya Acoustic',
      year: '2022',
      duration: 240,
      img: 'https://cdn.example.com/kesariya-acoustic.jpg',
    },
    {
      id: 'remix-1',
      title: 'Kesariya (Remix)',
      artist: 'Arijit Singh',
      album: 'Kesariya Remix',
      year: '2023',
      duration: 250,
      img: 'https://cdn.example.com/kesariya-remix.jpg',
    },
  ];

  const deduped = dedup.deduplicateSongs(tracks);
  assert.equal(deduped.length, 3);
  assert.equal(deduped[0].id, 'orig-1');
  assert.equal(deduped[0].img, 'https://cdn.example.com/brahmastra.jpg');
  assert.deepEqual(deduped.map((t) => t.id), ['orig-1', 'acoustic-1', 'remix-1']);
});

test('Backend deduplicateSongs deprioritizeCompilations pushes standalone compilation tracks after originals', () => {
  const list = [
    { id: 'c1', title: 'Track A', artist: 'Artist A', album: 'Summer Hits 2026', duration: 200, img: 'https://cdn.example.com/c1.jpg' },
    { id: 'o1', title: 'Track B', artist: 'Artist B', album: 'Studio Album', duration: 210, img: 'https://cdn.example.com/o1.jpg' },
  ];
  const res = dedup.deduplicateSongs(list, { deprioritizeCompilations: true });
  assert.deepEqual(res.map((t) => t.id), ['o1', 'c1']);
});

test('Backend saavnClient.searchSongs(query, 1) widens fetch window and returns original release over 2026 Hits', async () => {
  const originalFetch = global.fetch;
  let capturedUrl = '';
  global.fetch = async (url) => {
    capturedUrl = String(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          results: [
            {
              id: 'comp-hit',
              name: 'Blinding Lights',
              primaryArtists: 'The Weeknd',
              album: { name: '2026 Hits' },
              year: '2026',
              duration: 200,
              image: [{ quality: '500x500', url: 'https://cdn.example.com/2026-hits.jpg' }],
              downloadUrl: [{ quality: '320kbps', url: 'https://cdn.example.com/comp.mp4' }],
            },
            {
              id: 'orig-after-hours',
              name: 'Blinding Lights',
              primaryArtists: 'The Weeknd',
              album: { name: 'After Hours' },
              year: '2020',
              duration: 200,
              image: [{ quality: '500x500', url: 'https://cdn.example.com/after-hours.jpg' }],
              downloadUrl: [{ quality: '320kbps', url: 'https://cdn.example.com/orig.mp4' }],
            },
          ],
        },
      }),
    };
  };

  try {
    const results = await saavnClient.searchSongs('Blinding Lights The Weeknd', 1);
    assert.ok(capturedUrl.includes('limit=10'), `Expected widened limit=10, got ${capturedUrl}`);
    assert.equal(results.length, 1);
    assert.equal(results[0].id, 'orig-after-hours');
    assert.equal(results[0].album, 'After Hours');
    assert.equal(results[0].img, 'https://cdn.example.com/after-hours.jpg');
  } finally {
    global.fetch = originalFetch;
  }
});

test('Frontend utils.deduplicateSongs prefers original release & locks canonical artwork across views', () => {
  const { utils } = loadFrontendUtils();
  utils.clearCanonicalArtworkCache();

  const compilation = {
    id: 'comp-1',
    name: 'Starboy (feat. Daft Punk)',
    artist: 'The Weeknd',
    album: 'Top Hits 2026',
    year: '2026',
    duration: 230,
    img: 'https://cdn.example.com/top-hits-2026.jpg',
    url: 'https://cdn.example.com/comp.mp4',
  };
  const original = {
    id: 'orig-1',
    name: 'Starboy',
    artist: 'The Weeknd',
    album: 'Starboy',
    year: '2016',
    duration: 230,
    img: 'https://cdn.example.com/starboy-original.jpg',
    url: 'https://cdn.example.com/orig.mp4',
  };

  const deduped = utils.deduplicateSongs([compilation, original]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].id, 'orig-1');
  assert.equal(deduped[0].img, 'https://cdn.example.com/starboy-original.jpg');

  // Later encounter with a compilation copy from another surface (e.g. playlist or recommendation)
  const laterComp = {
    id: 'comp-99',
    name: 'Starboy',
    artist: 'The Weeknd',
    album: 'Now That\'s What I Call Music 99',
    year: '2026',
    duration: 230,
    img: 'https://cdn.example.com/now-99.jpg',
  };
  const applied = utils.applyCanonicalArtwork(laterComp);
  assert.equal(applied.img, 'https://cdn.example.com/starboy-original.jpg');
  assert.equal(utils.getCanonicalArtwork(laterComp), 'https://cdn.example.com/starboy-original.jpg');
});

test('Frontend canonical artwork upgrades compilation cover when original is discovered and never downgrades during playback refresh', () => {
  const { utils } = loadFrontendUtils();
  utils.clearCanonicalArtworkCache();

  // 1. User first encounters a compilation copy
  const compTrack = {
    id: 'comp-2026',
    name: 'Tum Hi Ho',
    artist: 'Arijit Singh',
    album: '2026 Hits',
    year: '2026',
    duration: 262,
    img: 'https://cdn.example.com/2026-hits.jpg',
  };
  utils.registerCanonicalTrack(compTrack);
  assert.equal(utils.getCanonicalArtwork(compTrack), 'https://cdn.example.com/2026-hits.jpg');

  // 2. Original studio release is seen -> registry upgrades cleanly
  const origTrack = {
    id: 'orig-2013',
    name: 'Tum Hi Ho',
    artist: 'Arijit Singh',
    album: 'Aashiqui 2',
    year: '2013',
    duration: 262,
    img: 'https://cdn.example.com/aashiqui-2.jpg',
  };
  utils.registerCanonicalTrack(origTrack);
  assert.equal(utils.getCanonicalArtwork(compTrack), 'https://cdn.example.com/aashiqui-2.jpg');

  // 3. Background playback refresh returns a compilation cover or fallback -> mergeTrackPreservingArtwork keeps original art
  const mergedWithComp = utils.mergeTrackPreservingArtwork(origTrack, {
    id: 'orig-2013',
    name: 'Tum Hi Ho',
    artist: 'Arijit Singh',
    album: 'Best Of Bollywood Hits 2026',
    year: '2026',
    img: 'https://cdn.example.com/best-of-2026.jpg',
    url: 'https://cdn.example.com/320kbps.mp4',
  });
  assert.equal(mergedWithComp.img, 'https://cdn.example.com/aashiqui-2.jpg');
  assert.equal(mergedWithComp.album, 'Aashiqui 2');
  assert.equal(mergedWithComp.url, 'https://cdn.example.com/320kbps.mp4');

  const mergedWithFallback = utils.mergeTrackPreservingArtwork(origTrack, {
    id: 'orig-2013',
    img: 'DTunes.svg',
  });
  assert.equal(mergedWithFallback.img, 'https://cdn.example.com/aashiqui-2.jpg');
});

test('Frontend utils.deduplicateSongs handles mixed string IDs and song objects without crashing', () => {
  const { utils } = loadFrontendUtils();
  const res = utils.deduplicateSongs([
    'song-id-1',
    { id: 'song-id-2', name: 'Blinding Lights', artist: 'The Weeknd', album: '2026 Hits', img: 'https://cdn.example.com/hits.jpg' },
    { id: 'song-id-3', name: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours', img: 'https://cdn.example.com/orig.jpg' },
    'song-id-1',
  ]);
  assert.equal(res.length, 2);
  assert.equal(res[0], 'song-id-1');
  assert.equal(res[1].id, 'song-id-3');
  assert.equal(res[1].img, 'https://cdn.example.com/orig.jpg');
});

test('Backend & frontend deduplicateSongs preserve unchanged-winner object references and clone only when merging fields', () => {
  const original = {
    id: 'orig-ref',
    title: 'Blinding Lights',
    name: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    year: '2020',
    duration: 200,
    img: 'https://cdn.example.com/after-hours-500x500.jpg',
    url: 'https://cdn.example.com/orig.mp4',
  };
  const compilation = {
    id: 'comp-ref',
    title: 'Blinding Lights',
    name: 'Blinding Lights',
    artist: 'The Weeknd',
    album: '2026 Hits',
    year: '2026',
    duration: 200,
    img: 'https://cdn.example.com/2026-hits-500x500.jpg',
    url: 'https://cdn.example.com/comp.mp4',
  };

  // Backend: existing wins unchanged -> exact reference preserved
  const be1 = dedup.deduplicateSongs([original, compilation]);
  assert.equal(be1.length, 1);
  assert.equal(be1[0], original);

  // Backend: incoming wins unchanged -> exact reference preserved
  const be2 = dedup.deduplicateSongs([compilation, original]);
  assert.equal(be2.length, 1);
  assert.equal(be2[0], original);

  // Backend: missing field on winner -> clones and fills without mutating original
  const originalNoUrl = { ...original, url: '' };
  const be3 = dedup.deduplicateSongs([originalNoUrl, compilation]);
  assert.equal(be3.length, 1);
  assert.notEqual(be3[0], originalNoUrl);
  assert.equal(be3[0].url, 'https://cdn.example.com/comp.mp4');
  assert.equal(be3[0].album, 'After Hours');
  assert.equal(originalNoUrl.url, '');

  // Frontend: existing wins unchanged & incoming wins unchanged -> exact references preserved
  const { utils } = loadFrontendUtils();
  utils.clearCanonicalArtworkCache();
  const fe1 = utils.deduplicateSongs([original, compilation]);
  assert.equal(fe1.length, 1);
  assert.equal(fe1[0], original);

  utils.clearCanonicalArtworkCache();
  const fe2 = utils.deduplicateSongs([compilation, original]);
  assert.equal(fe2.length, 1);
  assert.equal(fe2[0], original);
});

test('Backend & frontend handle multi-collision compilation upgrades and deprioritizeCompilations consistently', () => {
  const comp1 = {
    id: 'mc-1',
    title: 'Tum Hi Ho',
    name: 'Tum Hi Ho',
    artist: 'Arijit Singh',
    album: '2025 Hits',
    year: '2025',
    duration: 262,
    img: 'https://cdn.example.com/2025-hits.jpg',
    url: 'https://cdn.example.com/mc1.mp4',
  };
  const comp2 = {
    id: 'mc-2',
    title: 'Tum Hi Ho',
    name: 'Tum Hi Ho',
    artist: 'Various Artists',
    album: 'Top Bollywood Hits 2026',
    year: '2026',
    duration: 262,
    img: 'https://cdn.example.com/bollywood-2026.jpg',
    url: 'https://cdn.example.com/mc2.mp4',
  };
  const original = {
    id: 'mc-orig',
    title: 'Tum Hi Ho',
    name: 'Tum Hi Ho',
    artist: 'Arijit Singh',
    album: 'Aashiqui 2',
    year: '2013',
    duration: 262,
    img: 'https://cdn.example.com/aashiqui-2-500x500.jpg',
    url: 'https://cdn.example.com/orig.mp4',
  };
  const comp3 = {
    id: 'mc-3',
    title: 'Tum Hi Ho',
    name: 'Tum Hi Ho',
    artist: 'Arijit Singh',
    album: 'Greatest Hits Collection',
    year: '2026',
    duration: 262,
    img: 'https://cdn.example.com/greatest-hits.jpg',
    url: 'https://cdn.example.com/mc3.mp4',
  };
  const standaloneComp = {
    id: 'mc-standalone-comp',
    title: 'Other Track',
    name: 'Other Track',
    artist: 'Other Artist',
    album: 'Summer Hits 2026',
    year: '2026',
    duration: 210,
    img: 'https://cdn.example.com/summer-2026.jpg',
    url: 'https://cdn.example.com/other.mp4',
  };

  const beRes = dedup.deduplicateSongs([standaloneComp, comp1, comp2, original, comp3], { deprioritizeCompilations: true });
  assert.equal(beRes.length, 2);
  assert.equal(beRes[0].id, 'mc-orig');
  assert.equal(beRes[0].img, 'https://cdn.example.com/aashiqui-2-500x500.jpg');
  assert.equal(beRes[1].id, 'mc-standalone-comp');

  const { utils } = loadFrontendUtils();
  utils.clearCanonicalArtworkCache();
  const feRes = utils.deduplicateSongs([standaloneComp, comp1, comp2, original, comp3], { deprioritizeCompilations: true });
  assert.equal(feRes.length, 2);
  assert.equal(feRes[0].id, 'mc-orig');
  assert.equal(feRes[0].img, 'https://cdn.example.com/aashiqui-2-500x500.jpg');
  assert.equal(feRes[1].id, 'mc-standalone-comp');
});

test('Frontend pass 2 upgrades artwork for non-merged duplicates and tracks lacking valid artwork', () => {
  const { utils } = loadFrontendUtils();
  utils.clearCanonicalArtworkCache();

  // Duration differs by > 8s so these two do not merge, but share identityKey
  const compEarly = {
    id: 'nm-1',
    name: 'Starboy',
    artist: 'The Weeknd',
    album: '2026 Hits',
    year: '2026',
    duration: 230,
    img: 'https://cdn.example.com/2026-hits.jpg',
    url: 'https://cdn.example.com/nm1.mp4',
  };
  const missingArtTrack = {
    id: 'nm-missing',
    name: 'Starboy',
    artist: 'The Weeknd',
    album: 'Unknown',
    duration: 260,
    img: 'DTunes.svg',
    url: 'https://cdn.example.com/nm-missing.mp4',
  };
  const origLater = {
    id: 'nm-2',
    name: 'Starboy',
    artist: 'The Weeknd',
    album: 'Starboy',
    year: '2016',
    duration: 290,
    img: 'https://cdn.example.com/starboy-orig-500x500.jpg',
    url: 'https://cdn.example.com/nm2.mp4',
  };

  const res = utils.deduplicateSongs([compEarly, missingArtTrack, origLater]);
  assert.equal(res.length, 3);
  assert.equal(res[0].img, 'https://cdn.example.com/starboy-orig-500x500.jpg');
  assert.equal(res[1].img, 'https://cdn.example.com/starboy-orig-500x500.jpg');
  assert.equal(res[2].img, 'https://cdn.example.com/starboy-orig-500x500.jpg');

  // Direct applyCanonicalArtwork on a track lacking valid artwork adopts cached canonical artwork
  const noArtLater = {
    id: 'nm-no-art-2',
    name: 'Starboy',
    artist: 'The Weeknd',
    img: 'DTunes.svg',
    artwork_url: 'DTunes.svg',
  };
  const applied = utils.applyCanonicalArtwork(noArtLater);
  assert.equal(applied.img, 'https://cdn.example.com/starboy-orig-500x500.jpg');
  assert.equal(applied.artwork_url, 'https://cdn.example.com/starboy-orig-500x500.jpg');
});

test('Various Artists mixed artist-token filtering matches getTrackIdentityKey in buildMeta and canonical artwork', () => {
  const { utils } = loadFrontendUtils();
  utils.clearCanonicalArtworkCache();

  const mixedArtistComp = {
    id: 'va-mix-1',
    name: 'Kesariya',
    artist: 'Various Artists, Arijit Singh',
    album: 'Top Bollywood Hits 2026',
    year: '2026',
    duration: 268,
    img: 'https://cdn.example.com/hits-2026.jpg',
  };
  const namedArtistOrig = {
    id: 'va-mix-2',
    name: 'Kesariya',
    artist: 'Arijit Singh',
    album: 'Brahmastra',
    year: '2022',
    duration: 300, // > 8s difference so they don't merge, testing pass-2 identityKey match
    img: 'https://cdn.example.com/brahmastra-orig.jpg',
  };

  assert.equal(utils.getTrackIdentityKey(mixedArtistComp), 'kesariya|arijit singh|');
  assert.equal(utils.getTrackIdentityKey(namedArtistOrig), 'kesariya|arijit singh|');
  assert.equal(dedup.getTrackIdentityKey(mixedArtistComp), 'kesariya|arijit singh|');

  const res = utils.deduplicateSongs([mixedArtistComp, namedArtistOrig]);
  assert.equal(res.length, 2);
  assert.equal(res[0].img, 'https://cdn.example.com/brahmastra-orig.jpg');
  assert.equal(res[1].img, 'https://cdn.example.com/brahmastra-orig.jpg');
});

test('Optimization regression guard: call-count ceilings on isCompilationRelease, scoreTrackRelease, and cached backend release scoring', () => {
  // Frontend call-count ceiling
  const { utils } = loadFrontendUtils();
  utils.clearCanonicalArtworkCache();

  let compCalls = 0;
  let scoreCalls = 0;
  let cleanCalls = 0;
  const origComp = utils.isCompilationRelease;
  const origScore = utils.scoreTrackRelease;
  const origClean = utils.cleanTitle;

  utils.isCompilationRelease = (...args) => { compCalls++; return origComp(...args); };
  utils.scoreTrackRelease = (...args) => { scoreCalls++; return origScore(...args); };
  utils.cleanTitle = (...args) => { cleanCalls++; return origClean(...args); };

  const batch = [];
  for (let i = 0; i < 40; i++) {
    batch.push({
      id: `orig-${i}`,
      name: `Song Title ${i}`,
      artist: `Artist ${i}`,
      album: `Studio Album ${i}`,
      year: String(2015 + (i % 10)),
      duration: 200 + i,
      img: `https://cdn.example.com/orig-${i}-500x500.jpg`,
      url: `https://cdn.example.com/orig-${i}.mp4`,
    });
    if (i < 20) {
      batch.push({
        id: `comp-${i}`,
        name: `Song Title ${i}`,
        artist: `Artist ${i}`,
        album: '2026 Hits',
        year: '2026',
        duration: 200 + i,
        img: `https://cdn.example.com/comp-${i}-500x500.jpg`,
        url: `https://cdn.example.com/comp-${i}.mp4`,
      });
    }
  }

  const feOut = utils.deduplicateSongs(batch, { deprioritizeCompilations: true });
  assert.equal(feOut.length, 40);
  // Before optimization, 60 tracks triggered >300 calls each to cleanTitle and isCompilationRelease and >100 to scoreTrackRelease.
  assert.ok(compCalls <= batch.length, `Expected <= ${batch.length} utils.isCompilationRelease calls, got ${compCalls}`);
  assert.ok(scoreCalls <= batch.length, `Expected <= ${batch.length} utils.scoreTrackRelease calls, got ${scoreCalls}`);
  assert.ok(cleanCalls <= batch.length, `Expected <= ${batch.length} utils.cleanTitle calls, got ${cleanCalls}`);

  // Backend release-score caching guard: existing winner is scored once across 6 collisions (not re-scored every collision)
  let scoreEvalReads = 0;
  const winnerTrack = {
    id: 'cache-winner',
    title: 'Cached Track',
    artist: 'Cached Artist',
    album: 'Studio Release',
    year: '2018',
    duration: 210,
    img: 'https://cdn.example.com/studio-500x500.jpg',
    url: 'https://cdn.example.com/studio.mp4',
  };
  Object.defineProperty(winnerTrack, 'play_url', {
    enumerable: true,
    get() {
      scoreEvalReads++;
      return 'https://cdn.example.com/studio.mp4';
    },
  });

  const beInput = [winnerTrack];
  for (let i = 0; i < 6; i++) {
    beInput.push({
      id: `cache-loser-${i}`,
      title: 'Cached Track',
      artist: 'Cached Artist',
      album: '2026 Hits',
      year: '2026',
      duration: 210,
      img: 'https://cdn.example.com/hits-500x500.jpg',
      url: 'https://cdn.example.com/hits.mp4',
    });
  }

  const beOut = dedup.deduplicateSongs(beInput, { deprioritizeCompilations: true });
  assert.equal(beOut.length, 1);
  assert.equal(beOut[0], winnerTrack);
  // Cached release scoring evaluates winnerTrack only once on the first collision (instead of 6 times without caching)
  assert.equal(scoreEvalReads, 1, `Expected winnerTrack.play_url to be read once via cached release info, got ${scoreEvalReads}`);
});

