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

test('Backend deduplicateSongs preserves reference identity when existing wins unchanged and avoids mutating inputs on backfill', () => {
  const original = Object.freeze({
    id: 'orig-ref-1',
    title: 'Starboy',
    artist: 'The Weeknd',
    album: 'Starboy',
    year: '2016',
    duration: 230,
    img: 'https://cdn.example.com/starboy-500x500.jpg',
    url: 'https://cdn.example.com/starboy.mp4',
  });
  const compilation = Object.freeze({
    id: 'comp-ref-1',
    title: 'Starboy',
    artist: 'The Weeknd',
    album: '2026 Hits',
    year: '2026',
    duration: 230,
    img: 'https://cdn.example.com/hits-500x500.jpg',
    url: 'https://cdn.example.com/hits.mp4',
  });

  const unchanged = dedup.deduplicateSongs([original, compilation]);
  assert.equal(unchanged.length, 1);
  assert.equal(unchanged[0], original, 'existing winner with no missing fields should be returned by reference');

  // Backfill missing field from loser without mutating frozen winner or loser
  const missingUrl = Object.freeze({
    id: 'orig-ref-2',
    title: 'After Hours',
    artist: 'The Weeknd',
    album: 'After Hours',
    year: '2020',
    duration: 361,
    img: 'https://cdn.example.com/ah-500x500.jpg',
    url: '',
  });
  const withUrl = Object.freeze({
    id: 'orig-ref-2-dup',
    title: 'After Hours',
    artist: 'The Weeknd',
    album: '2026 Hits',
    year: '2026',
    duration: 361,
    img: 'https://cdn.example.com/hits-500x500.jpg',
    url: 'https://cdn.example.com/ah.mp4',
  });

  const backfilled = dedup.deduplicateSongs([missingUrl, withUrl]);
  assert.equal(backfilled.length, 1);
  assert.notEqual(backfilled[0], missingUrl, 'backfill must clone instead of mutating winner');
  assert.equal(backfilled[0].url, 'https://cdn.example.com/ah.mp4');
  assert.equal(backfilled[0].album, 'After Hours');
  assert.equal(missingUrl.url, '', 'original caller object must remain untouched');
});

test('Backend combined compilation regex matches all compilation categories and spares studio albums', () => {
  const mustMatch = [
    '2025 Anthems',
    'Romantic Hits of 2024',
    "Now That's What I Call Pop",
    'Evergreen Melodies',
    'Non-Stop Hits',
    '90s Vibes',
    'New Music Friday',
    "Collector's Edition",
    'Jukebox Vol. 2',
    'Bollywood Hits',
  ];
  for (const name of mustMatch) {
    assert.equal(dedup.isCompilationAlbum(name), true, `Expected "${name}" to match`);
  }
  const mustNotMatch = ['25', '1989', 'Midnights', 'Random Access Memories', 'Thriller', 'Future Nostalgia'];
  for (const name of mustNotMatch) {
    assert.equal(dedup.isCompilationAlbum(name), false, `Expected "${name}" NOT to match`);
  }
});

test('Backend deduplicateSongs handles ID hits with differing fields, missing artists, and Various Artists parity', () => {
  // ID hit with differing release metadata (clean title + original album + URL wins over noisy/missing-URL copy)
  const idHitResult = dedup.deduplicateSongs([
    Object.freeze({
      id: 'same-id-1',
      title: 'Blinding Lights (Official Audio)',
      artist: 'The Weeknd',
      album: '2026 Hits',
      year: '2026',
      duration: 200,
      img: 'https://cdn.example.com/hits-500x500.jpg',
      url: '',
    }),
    Object.freeze({
      id: 'same-id-1',
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      album: 'After Hours',
      year: '2020',
      duration: 200,
      img: 'https://cdn.example.com/after-hours-500x500.jpg',
      url: 'https://cdn.example.com/orig.mp4',
    }),
  ]);
  assert.equal(idHitResult.length, 1);
  assert.equal(idHitResult[0].album, 'After Hours');
  assert.equal(idHitResult[0].url, 'https://cdn.example.com/orig.mp4');
  assert.equal(idHitResult[0].img, 'https://cdn.example.com/after-hours-500x500.jpg');

  // Missing-artist track matches titled track in either order and preserves earliest index
  const missingFirst = dedup.deduplicateSongs([
    { id: 't1', title: 'The Night We Met', artist: '', album: 'Strange Trails', duration: 208, url: 'https://cdn.example.com/1.mp4', img: 'https://cdn.example.com/1-500x500.jpg' },
    { id: 't2', title: 'The Night We Met (Official Audio)', artist: 'Lord Huron', album: 'Strange Trails', duration: 208, url: 'https://cdn.example.com/2.mp4', img: 'https://cdn.example.com/2-500x500.jpg' },
  ]);
  assert.equal(missingFirst.length, 1);
  assert.equal(missingFirst[0].artist, 'Lord Huron');

  const missingSecond = dedup.deduplicateSongs([
    { id: 't3', title: 'The Night We Met', artist: 'Lord Huron', album: 'Strange Trails', duration: 208, url: 'https://cdn.example.com/1.mp4', img: 'https://cdn.example.com/1-500x500.jpg' },
    { id: 't4', title: 'The Night We Met (Official Audio)', artist: '', album: '2026 Hits', duration: 208, url: 'https://cdn.example.com/2.mp4', img: 'https://cdn.example.com/2-500x500.jpg' },
  ]);
  assert.equal(missingSecond.length, 1);
  assert.equal(missingSecond[0].id, 't3');

  // Various Artists does NOT match via root-prefix when titles differ
  const vaDistinct = dedup.deduplicateSongs([
    { id: 'va-a', title: 'The Rhythm', artist: 'Various Artists', album: 'Top Hits 2026', duration: 210 },
    { id: 'va-b', title: 'The Rhythm Of Love', artist: 'Indie Band', album: 'Studio', duration: 210 },
  ]);
  assert.equal(vaDistinct.length, 2);
});

test('Backend deduplicateSongs scales near-linearly on 2,000 unique tracks sharing leading word "The"', () => {
  const tracks = Array.from({ length: 2000 }, (_, i) => ({
    id: `the-track-${i}`,
    title: `The Unique Track ${i}`,
    artist: `Performer${i}`,
    album: `Studio Album ${i}`,
    year: '2022',
    duration: 200 + (i % 40),
    img: 'https://cdn.example.com/art-500x500.jpg',
    url: `https://cdn.example.com/audio-${i}.mp4`,
  }));

  const t0 = performance.now();
  const result = dedup.deduplicateSongs(tracks);
  const elapsedMs = performance.now() - t0;

  assert.equal(result.length, 2000);
  assert.ok(elapsedMs < 250, `Expected near-linear 2,000-track "The" dedup (<250ms), took ${elapsedMs.toFixed(2)}ms`);
});




