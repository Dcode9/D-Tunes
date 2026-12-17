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
