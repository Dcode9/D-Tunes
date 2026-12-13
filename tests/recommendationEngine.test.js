const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_WEIGHTS,
  calculateEventScore,
  diversify,
  getRecommendations,
  scoreCandidate,
  rebuildTasteProfile,
  splitArtists,
} = require('../lib/recommendationEngine');
const { areDuplicateTracks } = require('../lib/deduplication');

test('calculateEventScore applies event weights and completion bonuses', () => {
  assert.equal(calculateEventScore({ eventType: 'like' }), 8);
  assert.equal(calculateEventScore({ eventType: 'play_complete', progressRatio: 0.95 }), 10);
  assert.equal(calculateEventScore({ eventType: 'queue_add', progressRatio: 0.72 }), 6);
});

test('calculateEventScore penalizes short skips and unlikes', () => {
  assert.equal(calculateEventScore({ eventType: 'skip', progressRatio: 0.1 }), -11);
  assert.equal(calculateEventScore({ eventType: 'skip', progressRatio: 0.4 }), -3);
  assert.equal(calculateEventScore({ eventType: 'unlike' }), -8);
});

test('scoreCandidate favors matching artists and languages while penalizing skips', () => {
  const profile = { artist_scores_json: { Asha: 10 }, language_scores_json: { Hindi: 6 }, album_scores_json: { Hits: 4 } };
  const scored = scoreCandidate(
    { id: 's1', primary_artists: 'Asha', language: 'Hindi', album: 'Hits', year: 2024 },
    { profile, userSongScores: new Map([['s1', { score: 20, skip_count: 0 }]]), recentSongIds: new Set(), excludeRecentlyPlayed: true }
  );
  const skipped = scoreCandidate(
    { id: 's2', primary_artists: 'Asha', language: 'Hindi', album: 'Hits', year: 2024 },
    { profile, userSongScores: new Map([['s2', { score: 20, skip_count: 2 }]]), recentSongIds: new Set(), excludeRecentlyPlayed: true }
  );
  assert.ok(scored.recommendationScore > skipped.recommendationScore);
});

test('diversify limits repeated artists', () => {
  const songs = Array.from({ length: 6 }, (_, index) => ({ id: `a${index}`, title: `Track ${index}`, primary_artists: 'Same Artist', recommendationScore: 10 - index }));
  const result = diversify(songs, 25);
  assert.equal(result.length, 3);
});

test('diversify removes duplicate songs from different albums or with different IDs', () => {
  const songs = [
    { id: '101', title: 'Tum Hi Ho', album: 'Aashiqui 2', primary_artists: 'Arijit Singh', duration_seconds: 262, recommendationScore: 99 },
    { id: '202', title: 'Tum Hi Ho (Aashiqui 2)', album: 'Arijit Hits', primary_artists: 'Arijit Singh', duration_seconds: 262, recommendationScore: 95 },
    { id: '303', title: 'Kesariya (From "Brahmastra")', album: 'Brahmastra', primary_artists: 'Pritam, Arijit Singh', duration_seconds: 268, recommendationScore: 90 },
    { id: '404', title: 'Kesariya', album: 'Pritam Best', primary_artists: 'Arijit Singh, Pritam', duration_seconds: 268, recommendationScore: 88 },
    { id: '505', title: 'Apna Bana Le', album: 'Bhediya', primary_artists: 'Arijit Singh, Sachin-Jigar', duration_seconds: 240, recommendationScore: 80 },
  ];
  const result = diversify(songs, 10);
  assert.equal(result.length, 3);
  assert.equal(result[0].id, '101');
  assert.equal(result[1].id, '303');
  assert.equal(result[2].id, '505');
});

test('rebuildTasteProfile aggregates taste dimensions from events', () => {
  const profile = rebuildTasteProfile([
    { eventType: 'like', song: { language: 'Tamil', primary_artists: 'Artist One', album: 'Album One', year: 2018 } },
    { eventType: 'play_complete', progressRatio: 0.95, song: { language: 'Tamil', primary_artists: 'Artist One', album: 'Album Two', year: 2019 } },
  ]);
  assert.ok(profile.language_scores_json.Tamil > 0);
  assert.ok(profile.artist_scores_json['Artist One'] > 0);
  assert.ok(profile.decade_scores_json['2010s'] > 0);
});

function naiveDiversify(scoredSongs, limit, config = DEFAULT_WEIGHTS, options = {}) {
  const parsedLimit = Number(limit);
  const maxSongs = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.round(parsedLimit) : scoredSongs.length;
  const floor = Math.max(0, Math.min(Number(options.minSongs) || 0, maxSongs));
  const artistCap = Number(config.maxSongsPerArtist) > 0 ? Math.round(Number(config.maxSongsPerArtist)) : Infinity;
  const picked = [];
  const pickedIds = new Set();
  const perArtist = new Map();

  const takePass = (relaxArtistCap) => {
    for (const song of scoredSongs) {
      if (picked.length >= maxSongs) return;
      const id = String(song.saavn_id || song.saavnId || song.id || '');
      if (!id || pickedIds.has(id)) continue;
      if (picked.some((existing) => areDuplicateTracks(existing, song))) continue;
      const artists = splitArtists(song);
      if (!relaxArtistCap && artists.some((artist) => (perArtist.get(artist) || 0) >= artistCap)) continue;
      picked.push(song);
      pickedIds.add(id);
      for (const artist of artists) perArtist.set(artist, (perArtist.get(artist) || 0) + 1);
    }
  };

  takePass(false);
  if (picked.length < floor) takePass(true);
  return picked;
}

function countRegExpCompilations(fn) {
  const OrigRegExp = global.RegExp;
  let compilations = 0;
  function CountingRegExp(...args) {
    compilations += 1;
    return new OrigRegExp(...args);
  }
  CountingRegExp.prototype = OrigRegExp.prototype;
  Object.setPrototypeOf(CountingRegExp, OrigRegExp);
  global.RegExp = CountingRegExp;
  try {
    return { result: fn(), compilations };
  } finally {
    global.RegExp = OrigRegExp;
  }
}

async function countAsyncRegExpCompilations(fn) {
  const OrigRegExp = global.RegExp;
  let compilations = 0;
  function CountingRegExp(...args) {
    compilations += 1;
    return new OrigRegExp(...args);
  }
  CountingRegExp.prototype = OrigRegExp.prototype;
  Object.setPrototypeOf(CountingRegExp, OrigRegExp);
  global.RegExp = CountingRegExp;
  try {
    return { result: await fn(), compilations };
  } finally {
    global.RegExp = OrigRegExp;
  }
}

test('diversify matches naive multi-pass behavior across cross-field IDs, alt versions, missing durations, and root prefixes', () => {
  const songs = [
    { id: 'c1', saavn_id: 'shared-1', title: 'Moonlight', album: 'Lunar Echoes', primary_artists: 'Artist A', duration_seconds: 210, recommendationScore: 100 },
    // Cross-field ID duplicate (songId matches saavn_id)
    { id: 'c2', songId: 'shared-1', title: 'Completely Different Title', album: 'Other Album', primary_artists: 'Artist B', duration_seconds: 190, recommendationScore: 99 },
    // Root-prefix duplicate with album tag
    { id: 'c3', title: 'Moonlight - From "Lunar Echoes"', album: 'Lunar Echoes', primary_artists: 'Artist A', duration_seconds: 212, recommendationScore: 98 },
    // Alternate version must stay distinct
    { id: 'c4', title: 'Moonlight (Acoustic)', album: 'Lunar Unplugged', primary_artists: 'Artist A', duration_seconds: 205, recommendationScore: 97 },
    // Missing duration matches root prefix
    { id: 'c5', title: 'Moonlight (From "Best Of")', album: 'Best Of', primary_artists: 'Artist A', recommendationScore: 96 },
    // Distinct song with same first word
    { id: 'c6', title: 'Moonlight Sonata', album: 'Classical Hits', primary_artists: 'Artist A', duration_seconds: 210, recommendationScore: 95 },
    // Additional Artist A tracks to trigger pass-1 artistCap and pass-2 backfill
    { id: 'c7', title: 'Starfall', album: 'Night Sky', primary_artists: 'Artist A', duration_seconds: 220, recommendationScore: 94 },
    { id: 'c8', title: 'Starfall (From "Night Sky")', album: 'Night Sky', primary_artists: 'Artist A', duration_seconds: 221, recommendationScore: 93 },
    { id: 'c9', title: 'Dawn Chorus', album: 'Morning Light', primary_artists: 'Artist A', duration_seconds: 200, recommendationScore: 92 },
    { id: 'c10', title: 'Sunset Drive', album: 'Evening Glow', primary_artists: 'Artist B', duration_seconds: 195, recommendationScore: 91 },
    { id: 'c11', title: 'Sunset Drive (Remix)', album: 'Club Edits', primary_artists: 'Artist B', duration_seconds: 198, recommendationScore: 90 },
    { id: 'c12', title: 'Ocean Breeze', album: 'Coastal', primary_artists: 'Artist A', duration_seconds: 230, recommendationScore: 89 },
  ];

  const config = { ...DEFAULT_WEIGHTS, maxSongsPerArtist: 2 };
  const expected = naiveDiversify(songs, 8, config, { minSongs: 8 });
  const actual = diversify(songs, 8, config, { minSongs: 8 });

  assert.deepEqual(actual.map((s) => s.id), expected.map((s) => s.id));
  assert.ok(actual.some((s) => s.id === 'c4'), 'acoustic alternate should survive');
  assert.ok(actual.some((s) => s.id === 'c11'), 'remix alternate should survive');
  assert.ok(!actual.some((s) => s.id === 'c2'), 'cross-field ID duplicate should be excluded');
  assert.ok(!actual.some((s) => s.id === 'c3'), 'root-prefix duplicate should be excluded');
  assert.ok(!actual.some((s) => s.id === 'c5'), 'missing-duration duplicate should be excluded');
  assert.ok(!actual.some((s) => s.id === 'c8'), 'pass-2 backfill must still exclude duplicates');
});

test('diversify handles empty inputs, default limit, and zero or infinite artistCap', () => {
  assert.deepEqual(diversify([], 10), []);
  assert.deepEqual(diversify([], undefined, { maxSongsPerArtist: 0 }), []);

  const songs = Array.from({ length: 5 }, (_, i) => ({
    id: `e${i}`,
    title: `Edge Track ${i}`,
    primary_artists: 'Single Artist',
    duration_seconds: 180 + i,
  }));

  assert.equal(diversify(songs, undefined, { maxSongsPerArtist: 0 }).length, 5);
  assert.equal(diversify(songs, undefined, { maxSongsPerArtist: Infinity }).length, 5);
});

test('getRecommendations filters seedSong duplicates while keeping alternates and handling falsy seedSong', async () => {
  const pool = [
    { id: 's1', saavn_id: 'seed-saavn', title: 'Seed Track', album: 'Seed Album', primary_artists: 'Seed Artist', duration_seconds: 210 },
    { id: 's2', song_id: 'seed-saavn', title: 'Different Title Same Saavn ID', album: 'Other', primary_artists: 'Other Artist', duration_seconds: 200 },
    { id: 's3', title: 'Seed Track (From "Seed Album")', album: 'Seed Album', primary_artists: 'Seed Artist', duration_seconds: 211 },
    { id: 's4', title: 'Seed Track (Acoustic)', album: 'Unplugged', primary_artists: 'Seed Artist', duration_seconds: 205 },
    { id: 's5', title: 'Unrelated Song', album: 'Fresh Album', primary_artists: 'Other Artist', duration_seconds: 195 },
  ];
  const deps = {
    getTasteProfile: async () => ({ language_scores_json: {}, artist_scores_json: {}, album_scores_json: {} }),
    getRecentEvents: async () => [],
    getUserSongScores: async () => [],
    getLocalCandidates: async () => pool,
    fetchExternalCandidates: async () => [],
  };

  const withSeed = await getRecommendations('user-1', {
    limit: 10,
    seedSong: { id: 'seed-0', saavn_id: 'seed-saavn', title: 'Seed Track', album: 'Seed Album', primary_artists: 'Seed Artist', duration_seconds: 210 },
  }, deps);
  assert.deepEqual(withSeed.map((s) => s.id).sort(), ['s4', 's5']);

  const withoutSeed = await getRecommendations('user-1', { limit: 10, seedSong: null }, deps);
  assert.ok(withoutSeed.some((s) => s.id === 's1'));
});

test('multi-pass diversify and seedSong filtering keep dynamic RegExp compilations linear', async () => {
  const songs = Array.from({ length: 120 }, (_, i) => ({
    id: `r${i}`,
    title: `Horizon Song ${i} (From "Album ${i}")`,
    album: `Album ${i}`,
    primary_artists: i < 90 ? 'Dominant Artist' : `Artist ${i}`,
    duration_seconds: 200 + (i % 20),
    recommendationScore: 200 - i,
  }));

  const { result: picked, compilations } = countRegExpCompilations(() =>
    diversify(songs, 40, { ...DEFAULT_WEIGHTS, maxSongsPerArtist: 1 }, { minSongs: 40 })
  );
  assert.equal(picked.length, 40);
  // Each candidate has at most 2 dynamic RegExps compiled once across both passes (memoized)
  assert.ok(compilations <= songs.length * 2, `expected <= ${songs.length * 2} RegExp compilations, got ${compilations}`);

  const seedSong = {
    id: 'seed-r',
    title: 'Seed Horizon (From "Seed Album")',
    album: 'Seed Album',
    primary_artists: 'Seed Artist',
    duration_seconds: 215,
  };
  const deps = {
    getTasteProfile: async () => ({ language_scores_json: {}, artist_scores_json: {}, album_scores_json: {} }),
    getRecentEvents: async () => [],
    getUserSongScores: async () => [],
    getLocalCandidates: async () => songs,
    fetchExternalCandidates: async () => [],
  };

  const { result: recs, compilations: recCompilations } = await countAsyncRegExpCompilations(() =>
    getRecommendations('user-1', { limit: 25, seedSong, playlistType: 'similar' }, deps)
  );
  assert.equal(recs.length, 25);
  // deduplicateSongs (<= 2*N) + seedMeta (2) + candidate filter (<= 2*N) + diversify (<= 2*N)
  const linearUpperBound = (songs.length * 6) + 4;
  assert.ok(recCompilations <= linearUpperBound, `expected <= ${linearUpperBound} RegExp compilations, got ${recCompilations}`);
});

test('scoreCandidate matches ctx.language and profile language scores case-insensitively', () => {
  const emptyProfile = { artist_scores_json: {}, language_scores_json: {}, album_scores_json: {} };
  const matching = scoreCandidate(
    { id: 'lang-1', primary_artists: 'Artist A', language: 'Hindi', album: 'Album A', year: 2024 },
    { profile: emptyProfile, language: 'hindi', userSongScores: new Map(), recentSongIds: new Set() }
  );
  const nonMatching = scoreCandidate(
    { id: 'lang-1', primary_artists: 'Artist A', language: 'English', album: 'Album A', year: 2024 },
    { profile: emptyProfile, language: 'hindi', userSongScores: new Map(), recentSongIds: new Set() }
  );
  assert.ok(
    matching.recommendationScore > nonMatching.recommendationScore,
    'Case-insensitive ctx.language match (Hindi vs hindi) must boost recommendationScore'
  );

  const profileWithUpper = { artist_scores_json: {}, language_scores_json: { Tamil: 10 }, album_scores_json: {} };
  const lowerSong = scoreCandidate(
    { id: 'lang-2', primary_artists: 'Artist B', language: 'tamil', album: 'Album B', year: 2024 },
    { profile: profileWithUpper, userSongScores: new Map(), recentSongIds: new Set() }
  );
  const otherSong = scoreCandidate(
    { id: 'lang-2', primary_artists: 'Artist B', language: 'english', album: 'Album B', year: 2024 },
    { profile: profileWithUpper, userSongScores: new Map(), recentSongIds: new Set() }
  );
  assert.ok(
    lowerSong.recommendationScore > otherSong.recommendationScore,
    'Profile language_scores_json must match song.language case-insensitively'
  );
});
