const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateEventScore, diversify, scoreCandidate, rebuildTasteProfile } = require('../lib/recommendationEngine');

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

test('scoreCandidate matches profile language scores case-insensitively and ignores explicit ctx.language', () => {
  const emptyProfile = { artist_scores_json: {}, language_scores_json: {}, album_scores_json: {} };
  const songA = scoreCandidate(
    { id: 'lang-1', primary_artists: 'Artist A', language: 'Hindi', album: 'Album A', year: 2024 },
    { profile: emptyProfile, language: 'hindi', userSongScores: new Map(), recentSongIds: new Set() }
  );
  const songB = scoreCandidate(
    { id: 'lang-1', primary_artists: 'Artist A', language: 'English', album: 'Album A', year: 2024 },
    { profile: emptyProfile, language: 'hindi', userSongScores: new Map(), recentSongIds: new Set() }
  );
  assert.equal(
    songA.recommendationScore,
    songB.recommendationScore,
    'Explicit ctx.language must not skew recommendationScore'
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

test('diversify multi-pass indexed output matches reference quadratic behavior and handles edge cases', () => {
  const { areDuplicateTracks, createDuplicateIndex, extractTrackMeta } = require('../lib/deduplication');

  // Reference quadratic diversify implementation for exact parity check
  function referenceDiversify(scoredSongs, limit, config, options = {}) {
    const parsedLimit = Number(limit);
    const maxSongs = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.round(parsedLimit) : scoredSongs.length;
    const floor = Math.max(0, Math.min(Number(options.minSongs) || 0, maxSongs));
    const rawCap = Number(config.maxSongsPerArtist);
    const artistCap = Number.isFinite(rawCap) && rawCap > 0 ? Math.round(rawCap) : Infinity;
    const picked = [];
    const pickedIds = new Set();
    const perArtist = new Map();
    const takePass = (relax) => {
      for (const song of scoredSongs) {
        if (picked.length >= maxSongs) return;
        const id = String(song.saavn_id || song.saavnId || song.id || '');
        if (!id || pickedIds.has(id)) continue;
        if (picked.some((existing) => areDuplicateTracks(existing, song))) continue;
        const artists = String(song.primary_artists || song.primaryArtists || song.artist || '').split(',').map((a) => a.trim()).filter(Boolean);
        if (!relax && artists.some((a) => (perArtist.get(a) || 0) >= artistCap)) continue;
        picked.push(song);
        pickedIds.add(id);
        for (const a of artists) perArtist.set(a, (perArtist.get(a) || 0) + 1);
      }
    };
    takePass(false);
    if (picked.length < floor) takePass(true);
    return picked;
  }

  const pool = [
    { id: 'a1', title: 'Midnight Echo', primary_artists: 'Alpha', album: 'Original', duration_seconds: 210 },
    { id: 'a2', title: 'Midnight Echo (From "Best Hits")', primary_artists: 'Alpha', album: 'Best Hits', duration_seconds: 210 },
    { id: 'a3', title: 'Starlight', primary_artists: 'Alpha', album: 'Original', duration_seconds: 200 },
    { id: 'a4', title: 'Moonbeam', primary_artists: 'Alpha', album: 'Original', duration_seconds: 0 },
    // Capped in pass 1, includes duplicate ID and fuzzy duplicate inside deferred
    { id: 'a5', title: 'Dawn', primary_artists: 'Alpha', album: 'Original', duration_seconds: 195 },
    { id: 'a5', title: 'Dawn', primary_artists: 'Alpha', album: 'Original', duration_seconds: 195 },
    { id: 'a6', title: 'Dawn - Single', primary_artists: 'Alpha', album: 'Single', duration_seconds: 195 },
    { id: 'a7', title: 'Dawn (Acoustic)', primary_artists: 'Alpha', album: 'Unplugged', duration_seconds: 190 },
    { id: 'a8', title: 'Horizon', primary_artists: 'Alpha', album: 'Original', duration_seconds: 220 },
    { id: 'b1', title: 'Ocean Wave', primary_artists: 'Beta', album: 'Sea', duration_seconds: 180 },
    { id: 'b2', title: 'Ocean Wave - OST', primary_artists: 'Beta', album: 'OST', duration_seconds: 182 },
    { id: 'c1', saavn_id: 'a1', title: 'Cross-ID Alias', primary_artists: 'Gamma', duration_seconds: 210 },
  ];

  const cfg = { maxSongsPerArtist: 2 };
  const actual = diversify(pool, 7, cfg, { minSongs: 6 });
  const expected = referenceDiversify(pool, 7, cfg, { minSongs: 6 });
  assert.deepEqual(actual.map((s) => s.id), expected.map((s) => s.id));
  assert.equal(actual.length, 7);

  // Edge cases: empty pool, non-finite limit, non-finite artistCap
  assert.deepEqual(diversify([], 10), []);
  assert.equal(diversify(pool.slice(0, 3), NaN, { maxSongsPerArtist: NaN }).length, 2);
  assert.equal(diversify(pool.slice(0, 3), Infinity, { maxSongsPerArtist: Infinity }).length, 2);

  // Verify createDuplicateIndex performs O(1) bucketed lookups
  const idx = createDuplicateIndex();
  const s1 = { id: 'x1', title: 'Neon Lights', primary_artists: 'Nova', duration_seconds: 200 };
  const s2 = { id: 'x2', title: 'Neon Lights (From "OST")', primary_artists: 'Nova', duration_seconds: 200 };
  const s3 = { id: 'x3', title: 'Neon Lights (Remix)', primary_artists: 'Nova', duration_seconds: 200 };
  idx.add(s1, extractTrackMeta(s1));
  assert.equal(idx.has(s2), true);
  assert.equal(idx.has(s3), false);
});

test('getRecommendations pre-extracts seedSong metadata once and excludes fuzzy seed duplicates', async () => {
  const { getRecommendations } = require('../lib/recommendationEngine');
  const pool = [
    { id: 'seed-dup', title: 'Kesariya (From "Brahmastra")', primary_artists: 'Arijit Singh', album: 'Brahmastra', duration_seconds: 268, year: 2022 },
    { id: 'seed-alt', title: 'Kesariya (Acoustic)', primary_artists: 'Arijit Singh', album: 'Unplugged', duration_seconds: 260, year: 2022 },
    ...Array.from({ length: 14 }, (_, i) => ({
      id: `keep-${i}`,
      title: `Unique Song ${i}`,
      primary_artists: `Artist ${i}`,
      album: `Album ${i}`,
      duration_seconds: 200,
      year: 2023,
    })),
  ];

  const deps = {
    getTasteProfile: async () => ({ artist_scores_json: {}, language_scores_json: {}, album_scores_json: {} }),
    getRecentEvents: async () => [],
    getUserSongScores: async () => [],
    getLocalCandidates: async () => pool,
    fetchExternalCandidates: async () => [],
  };

  const withSeed = await getRecommendations('u1', {
    limit: 15,
    seedSong: { id: 'seed-1', title: 'Kesariya', primary_artists: 'Arijit Singh', duration_seconds: 268 },
  }, deps);
  assert.ok(!withSeed.some((s) => s.id === 'seed-dup'), 'fuzzy duplicate of seedSong must be excluded');
  assert.ok(withSeed.some((s) => s.id === 'seed-alt'), 'distinct acoustic alternate of seedSong must be preserved');

  // Falsy seedSong must not throw
  const withoutSeed = await getRecommendations('u1', { limit: 15, seedSong: null }, deps);
  assert.equal(withoutSeed.length, 15);
});
