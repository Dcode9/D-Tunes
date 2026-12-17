'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_CANDIDATE_LIMIT,
  MAX_CANDIDATE_LIMIT,
  isPlayableTrack,
  scoreCandidateForPair,
  selectBestCandidate,
  hydrateTrackPair,
  hydrateTrackPairs,
} = require('../lib/aiTrackHydrator');
const {
  buildAutoplay,
  buildMixes,
  buildVibeMix,
} = require('../lib/recommendationRoutes');
const { generateLegacyAutoplay } = require('../lib/legacyAutoplay');
const { generateLegacyDailyMixes } = require('../lib/legacyDailyMixes');

function makeTrack(id, overrides = {}) {
  const title = overrides.title || `Song ${id}`;
  const artist = overrides.artist || `Artist ${id}`;
  return {
    id: String(id),
    saavn_id: String(id),
    title,
    name: title,
    primary_artists: artist,
    artist,
    album: overrides.album !== undefined ? overrides.album : `Studio Album ${id}`,
    year: overrides.year !== undefined ? overrides.year : 2021,
    duration: overrides.duration !== undefined ? overrides.duration : 210,
    url: overrides.url !== undefined ? overrides.url : `https://aac.saavncdn.com/audio/${id}.mp4`,
    img: overrides.img !== undefined ? overrides.img : `https://c.saavncdn.com/art/${id}-500x500.jpg`,
  };
}

test('isPlayableTrack enforces valid http(s) audio and non-placeholder artwork', () => {
  assert.equal(isPlayableTrack(makeTrack('ok')), true);
  assert.equal(isPlayableTrack({ ...makeTrack('no-url'), url: '' }), false);
  assert.equal(isPlayableTrack({ ...makeTrack('rel-url'), url: '/audio/1.mp4' }), false);
  assert.equal(isPlayableTrack({ ...makeTrack('no-img'), img: '' }), false);
  assert.equal(isPlayableTrack({ ...makeTrack('svg-img'), img: 'https://cdn.example.com/DTunes.svg' }), false);
  assert.equal(isPlayableTrack({ ...makeTrack('logo-img'), img: 'https://cdn.example.com/dtunes_logo.png' }), false);
  assert.equal(isPlayableTrack({ ...makeTrack('rel-img'), img: '/art/1.jpg' }), false);
});

test('selectBestCandidate prefers original album/single release and cover art over compilation #1', () => {
  const pair = { title: 'Blinding Lights', artist: 'The Weeknd' };
  const compilation = makeTrack('comp-1', {
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: '2026 Hits',
    year: 2026,
    img: 'https://c.saavncdn.com/art/2026-hits-500x500.jpg',
  });
  const original = makeTrack('orig-1', {
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    year: 2020,
    img: 'https://c.saavncdn.com/art/after-hours-500x500.jpg',
  });

  const best = selectBestCandidate(pair, [compilation, original]);
  assert.equal(best.id, 'orig-1');
  assert.equal(best.album, 'After Hours');
  assert.equal(best.img, 'https://c.saavncdn.com/art/after-hours-500x500.jpg');

  const compScore = scoreCandidateForPair(pair, compilation, 0);
  const origScore = scoreCandidateForPair(pair, original, 1);
  assert.ok(origScore.totalScore > compScore.totalScore);
});

test('selectBestCandidate penalizes unintended remixes/lofi edits but honors explicit remix/lofi requests', () => {
  const original = makeTrack('orig', {
    title: 'Kesariya',
    artist: 'Arijit Singh',
    album: 'Brahmastra',
    year: 2022,
  });
  const lofi = makeTrack('lofi', {
    title: 'Kesariya (Lofi Mix)',
    artist: 'Arijit Singh',
    album: 'Kesariya Lofi',
    year: 2023,
  });
  const remix = makeTrack('remix', {
    title: 'Kesariya (DJ Remix)',
    artist: 'Arijit Singh',
    album: 'Kesariya Remix',
    year: 2023,
  });

  // Unintended remix/lofi: original must win even if remix/lofi appear first
  const normalPick = selectBestCandidate(
    { title: 'Kesariya', artist: 'Arijit Singh' },
    [lofi, remix, original]
  );
  assert.equal(normalPick.id, 'orig');

  // Explicit lofi request: lofi must win over original and remix
  const lofiPick = selectBestCandidate(
    { title: 'Kesariya (Lofi)', artist: 'Arijit Singh' },
    [original, remix, lofi]
  );
  assert.equal(lofiPick.id, 'lofi');

  // Explicit remix request: remix must win over original and lofi
  const remixPick = selectBestCandidate(
    { title: 'Kesariya (Remix)', artist: 'Arijit Singh' },
    [original, lofi, remix]
  );
  assert.equal(remixPick.id, 'remix');
});

test('selectBestCandidate tolerates regional transliteration, punctuation, and featured artist suffixes', () => {
  const pair = { title: 'Kesaria', artist: 'Arijit Singh' };
  const regionalOriginal = makeTrack('reg-orig', {
    title: 'Kesariya (From "Brahmastra") [feat. Pritam]',
    artist: 'Pritam, Arijit Singh',
    album: 'Brahmastra',
    year: 2022,
  });
  const unrelated = makeTrack('other', {
    title: 'Random Bollywood Track',
    artist: 'Other Singer',
    album: 'Other Movie',
    year: 2022,
  });

  const best = selectBestCandidate(pair, [unrelated, regionalOriginal]);
  assert.equal(best.id, 'reg-orig');

  const scored = scoreCandidateForPair(pair, regionalOriginal, 1);
  assert.ok(scored.titleScore > 150, `expected strong transliteration titleScore, got ${scored.titleScore}`);
  assert.ok(scored.artistScore > 45, `expected strong artistScore, got ${scored.artistScore}`);
});

test('selectBestCandidate skips unplayable top hits and returns null when no playable/valid candidate exists', () => {
  const pair = { title: 'Starboy', artist: 'The Weeknd' };
  const brokenUrl = makeTrack('broken-1', { title: 'Starboy', artist: 'The Weeknd', url: '' });
  const brokenArt = makeTrack('broken-2', { title: 'Starboy', artist: 'The Weeknd', img: 'https://cdn.example.com/DTunes.svg' });
  const playableOriginal = makeTrack('good-3', { title: 'Starboy', artist: 'The Weeknd', album: 'Starboy', year: 2016 });

  const recovered = selectBestCandidate(pair, [brokenUrl, brokenArt, playableOriginal]);
  assert.equal(recovered.id, 'good-3');

  assert.equal(selectBestCandidate(pair, [brokenUrl, brokenArt]), null);

  // Unrelated compilation and unrelated remix are rejected below minScore
  const unrelatedComp = makeTrack('u-comp', {
    title: 'Totally Different Song',
    artist: 'Someone Else',
    album: 'Top Hits 2026',
    year: 2026,
  });
  const unrelatedRemix = makeTrack('u-remix', {
    title: 'Totally Different Song (Slowed Reverb)',
    artist: 'Someone Else',
    album: 'Slowed Edits',
    year: 2024,
  });
  assert.equal(selectBestCandidate(pair, [unrelatedComp, unrelatedRemix]), null);

  // Strict requireRelevance rejects unrelated studio track
  const unrelatedStudio = makeTrack('u-studio', {
    title: 'Completely Unrelated Song',
    artist: 'Another Artist',
    album: 'Another Album',
  });
  assert.equal(selectBestCandidate(pair, [unrelatedStudio], { requireRelevance: true }), null);
});

test('hydrateTrackPairs caps candidateLimit at 5, coalesces inflight queries, and caches repeat queries', async () => {
  const seenLimits = [];
  let searchCalls = 0;
  const fakeSaavn = {
    searchSongs: async (query, limit) => {
      seenLimits.push(limit);
      searchCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return [makeTrack('bl-orig', { title: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours' })];
    },
  };

  const pairs = [
    { title: 'Blinding Lights', artist: 'The Weeknd' },
    { title: 'Blinding Lights', artist: 'The Weeknd' },
    { title: 'blinding lights', artist: 'the weeknd' },
  ];

  const results = await hydrateTrackPairs(pairs, fakeSaavn, {
    candidateLimit: 20, // must clamp to MAX_CANDIDATE_LIMIT (5)
    concurrency: 6,
    preservePositions: true,
  });

  assert.equal(searchCalls, 1, 'duplicate concurrent queries must coalesce into one upstream call');
  assert.deepEqual(seenLimits, [MAX_CANDIDATE_LIMIT]);
  assert.equal(DEFAULT_CANDIDATE_LIMIT, 5);
  assert.equal(results.length, 3);
  assert.ok(results.every((track) => track && track.id === 'bl-orig'));
});

test('hydrateTrackPairs respects deadline truncation and abort signals', async () => {
  let calls = 0;
  const slowSaavn = {
    searchSongs: async (query) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 60));
      return [makeTrack(`t-${calls}`, { title: query, artist: 'Artist' })];
    },
  };

  const pairs = Array.from({ length: 12 }, (_, i) => ({ title: `Song ${i + 1}`, artist: `Artist ${i + 1}` }));
  const meta = { truncatedByDeadline: false, aborted: false };
  const startedAt = Date.now();
  await hydrateTrackPairs(pairs, slowSaavn, {
    concurrency: 2,
    deadlineMs: startedAt + 110,
    reserveMs: 25,
    meta,
  });

  assert.equal(meta.truncatedByDeadline, true, 'must report truncatedByDeadline when deadline reserve is reached');
  assert.ok(calls < 12, `expected early stop before all 12 pairs, ran ${calls}`);

  // Abort signal test
  const ac = new AbortController();
  ac.abort();
  const abortMeta = { truncatedByDeadline: false, aborted: false };
  let abortCalls = 0;
  const resAborted = await hydrateTrackPairs(pairs, {
    searchSongs: async () => {
      abortCalls += 1;
      return [];
    },
  }, {
    signal: ac.signal,
    meta: abortMeta,
  });
  assert.equal(abortCalls, 0);
  assert.equal(abortMeta.aborted, true);
  assert.deepEqual(resAborted, []);
});

test('Your Mix reproduction: 20 AI pairs return 20 of 20 AI originals with zero unintended remixes and zero unrelated hits', async () => {
  const aiPairs = Array.from({ length: 20 }, (_, i) => ({
    title: `Curated Song ${i + 1}`,
    artist: `Curated Artist ${i + 1}`,
  }));

  const fakeSaavn = {
    searchSongs: async (query) => {
      const m = String(query).match(/Curated Song\s+(\d+)/i);
      const idx = m ? Number(m[1]) : 1;
      return [
        makeTrack(`orig-${idx}`, {
          title: `Curated Song ${idx}`,
          artist: `Curated Artist ${idx}`,
          album: `Original Album ${idx}`,
          year: 2019,
        }),
        makeTrack(`remix-${idx}`, {
          title: `Curated Song ${idx} (Remix)`,
          artist: `Curated Artist ${idx}`,
          album: `Remix Single ${idx}`,
          year: 2023,
        }),
        makeTrack(`noise-${idx}`, {
          title: `Unrelated Hit ${idx}`,
          artist: `Random Artist ${idx}`,
          album: `Random Album ${idx}`,
          year: 2024,
        }),
      ];
    },
    getTrending: async () => [],
  };

  const result = await buildMixes(
    { userId: 'u-your-mix', type: 'your-mix', limit: 20 },
    {
      saavn: fakeSaavn,
      callAI: async () => ({
        playlists: [{
          categoryTitle: 'Your Mix',
          title: 'Your Mix',
          description: 'Personalized blend.',
          styleIndex: 5,
          songs: aiPairs,
        }],
      }),
      getRecommendations: async () => [],
      store: { getMixFeedback: async () => [] },
    }
  );

  assert.equal(result.mixes.length, 1);
  const songs = result.mixes[0].songs;
  assert.equal(songs.length, 20);
  assert.deepEqual(
    songs.map((s) => s.id),
    Array.from({ length: 20 }, (_, i) => `orig-${i + 1}`)
  );
  assert.ok(songs.every((s) => !/remix/i.test(s.title)), 'zero unintended remixes');
  assert.ok(songs.every((s) => !s.id.startsWith('noise-')), 'zero unrelated hits');
});

test('Vibe Mix reproduction: 14 AI pairs return 10 playable originals with zero lofi remixes and zero unrelated noise', async () => {
  const aiPairs = Array.from({ length: 14 }, (_, i) => ({
    title: `Vibe Song ${i + 1}`,
    artist: `Vibe Artist ${i + 1}`,
  }));

  const fakeSaavn = {
    searchSongs: async (query) => {
      const m = String(query).match(/Vibe Song\s+(\d+)/i);
      const idx = m ? Number(m[1]) : 1;
      return [
        makeTrack(`vibe-orig-${idx}`, {
          title: `Vibe Song ${idx}`,
          artist: `Vibe Artist ${idx}`,
          album: `Vibe Album ${idx}`,
          year: 2020,
        }),
        makeTrack(`vibe-lofi-${idx}`, {
          title: `Vibe Song ${idx} (Lofi Flip)`,
          artist: `Vibe Artist ${idx}`,
          album: `Lofi Chill ${idx}`,
          year: 2024,
        }),
        makeTrack(`vibe-noise-${idx}`, {
          title: `Unrelated Vibe Noise ${idx}`,
          artist: `Noise Artist ${idx}`,
          album: `Noise Album ${idx}`,
          year: 2024,
        }),
      ];
    },
    getTrending: async () => [],
  };

  const result = await buildVibeMix(
    { userId: 'u-vibe', prompt: 'Late night drive', limit: 10 },
    {
      saavn: fakeSaavn,
      callAI: async () => ({
        title: 'Midnight Drive',
        description: 'Smooth nocturnal originals.',
        styleIndex: 2,
        songs: aiPairs,
      }),
      getRecommendations: async () => [],
      store: { getMixFeedback: async () => [] },
    }
  );

  assert.equal(result.songs.length, 10);
  assert.ok(result.songs.every((s) => s.id.startsWith('vibe-orig-')), 'all 10 tracks must be playable AI originals');
  assert.ok(result.songs.every((s) => !/lofi/i.test(s.title)), 'zero lofi remixes');
  assert.ok(result.songs.every((s) => !s.id.startsWith('vibe-noise-')), 'zero unrelated noise');
});

test('Autoplay and Made For You reproduction: 5 AI pairs select 5/5 originals over compilations and unplayable top hits', async () => {
  const aiPairs = [
    { title: 'Midnight Echo', artist: 'Aria Vance' },
    { title: 'Velvet Horizon', artist: 'Kaelen Ross' },
    { title: 'Golden Rain', artist: 'Mira Sen' },
    { title: 'Paper Lanterns', artist: 'Devon Cole' },
    { title: 'Neon Pulse', artist: 'Zara Noor' },
  ];

  const catalogByTitle = {
    // 3 pairs where #1 is a compilation repack and #2 is the original studio release
    'Midnight Echo': [
      makeTrack('comp-1', { title: 'Midnight Echo', artist: 'Aria Vance', album: '2026 Hits', year: 2026, img: 'https://c.saavncdn.com/art/hits-2026.jpg' }),
      makeTrack('orig-1', { title: 'Midnight Echo', artist: 'Aria Vance', album: 'Midnight Echo', year: 2020, img: 'https://c.saavncdn.com/art/orig-1-500x500.jpg' }),
    ],
    'Velvet Horizon': [
      makeTrack('comp-2', { title: 'Velvet Horizon', artist: 'Kaelen Ross', album: 'Top Pop Hits 2025', year: 2025, img: 'https://c.saavncdn.com/art/pop-hits.jpg' }),
      makeTrack('orig-2', { title: 'Velvet Horizon', artist: 'Kaelen Ross', album: 'Horizons', year: 2019, img: 'https://c.saavncdn.com/art/orig-2-500x500.jpg' }),
    ],
    'Golden Rain': [
      makeTrack('comp-3', { title: 'Golden Rain', artist: 'Mira Sen', album: 'Best Of Monsoon Hits', year: 2025, img: 'https://c.saavncdn.com/art/monsoon-hits.jpg' }),
      makeTrack('orig-3', { title: 'Golden Rain', artist: 'Mira Sen', album: 'Golden Rain', year: 2021, img: 'https://c.saavncdn.com/art/orig-3-500x500.jpg' }),
    ],
    // 2 pairs where #1 is unplayable and #2 is the playable original release
    'Paper Lanterns': [
      makeTrack('bad-4', { title: 'Paper Lanterns', artist: 'Devon Cole', album: 'Lanterns', url: '' }),
      makeTrack('orig-4', { title: 'Paper Lanterns', artist: 'Devon Cole', album: 'Lanterns', year: 2021, img: 'https://c.saavncdn.com/art/orig-4-500x500.jpg' }),
    ],
    'Neon Pulse': [
      makeTrack('bad-5', { title: 'Neon Pulse', artist: 'Zara Noor', album: 'Neon Pulse', img: 'https://cdn.example.com/DTunes.svg' }),
      makeTrack('orig-5', { title: 'Neon Pulse', artist: 'Zara Noor', album: 'Neon Pulse', year: 2022, img: 'https://c.saavncdn.com/art/orig-5-500x500.jpg' }),
    ],
  };

  const fakeSaavn = {
    getSong: async () => null,
    getSongSuggestions: async () => [],
    getArtistTopSongs: async () => [],
    getTrending: async () => [],
    searchSongs: async (query, limit = 5) => {
      for (const [title, candidates] of Object.entries(catalogByTitle)) {
        if (String(query).toLowerCase().startsWith(title.toLowerCase())) {
          return candidates.slice(0, limit);
        }
      }
      return [];
    },
  };

  // 1. Legacy Autoplay
  const legacyAuto = await generateLegacyAutoplay(
    { seedTitle: 'Seed', seedArtist: 'Seed Artist', limit: 5 },
    { saavn: fakeSaavn, callAI: async () => ({ songs: aiPairs }) }
  );
  assert.deepEqual(legacyAuto.songs.map((s) => s.id), ['orig-1', 'orig-2', 'orig-3', 'orig-4', 'orig-5']);

  // 2. Server buildAutoplay
  const serverAuto = await buildAutoplay(
    { userId: 'u-auto', seedTitle: 'Seed', seedArtist: 'Seed Artist', limit: 8 },
    {
      saavn: fakeSaavn,
      callAI: async () => ({ songs: aiPairs }),
      getRecommendations: async () => [],
      store: { getMixFeedback: async () => [] },
    }
  );
  assert.deepEqual(serverAuto.songs.map((s) => s.id), ['orig-1', 'orig-2', 'orig-3', 'orig-4', 'orig-5']);

  // 3. Made For You (generateLegacyDailyMixes)
  const dailyMixes = await generateLegacyDailyMixes(
    { userId: 'u-mfy', taste: { artists: [{ name: 'Aria Vance', count: 5 }] } },
    {
      saavn: fakeSaavn,
      callAI: async () => ({
        playlists: [{
          categoryTitle: 'After Hours',
          title: 'Original Cuts',
          description: 'Curated studio originals.',
          styleIndex: 0,
          songs: aiPairs,
        }],
      }),
    }
  );
  assert.equal(dailyMixes.mixes.length, 1);
  assert.deepEqual(
    dailyMixes.mixes[0].songs.map((s) => s.id),
    ['orig-1', 'orig-2', 'orig-3', 'orig-4', 'orig-5']
  );
  assert.equal(dailyMixes.mixes[0].songs[0].img, 'https://c.saavncdn.com/art/orig-1-500x500.jpg');
});
