'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_MIX_KEYS, buildMixes } = require('../lib/recommendationRoutes');
const { normalizeSongKey } = require('../lib/recommendationHelpers');
const { deduplicateSongs } = require('../lib/deduplication');

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Unified Track ${index}`;
  const artist = overrides.artist || overrides.primary_artists || `Unified Artist ${index}`;
  return {
    saavn_id: overrides.saavn_id || overrides.id || `u${index}`,
    id: overrides.id || overrides.saavn_id || `u${index}`,
    title,
    name: title,
    primary_artists: artist,
    artist,
    album: overrides.album || `Album ${index}`,
    language: overrides.language || 'English',
    duration: 180 + (index % 60),
    url: overrides.url !== undefined ? overrides.url : `https://cdn.example.com/audio/u${index}.mp3`,
    img: overrides.img !== undefined ? overrides.img : `https://cdn.example.com/art/u${index}.jpg`,
    ...overrides,
  };
}

const POOL = Array.from({ length: 150 }, (_, index) => makeSong(index + 1));

function createSaavn(pool = POOL) {
  return {
    getSong: async () => pool[0],
    getSongSuggestions: async (_id, limit) => pool.slice(0, limit),
    getArtistTopSongs: async (_artist, limit) => pool.slice(0, limit),
    searchSongs: async (_query, limit) => pool.slice(0, limit),
    getTrending: async (limit) => pool.slice(0, limit),
  };
}

test('default buildMixes enforces exclusions, mix feedback keywords, and cross-mix deduplication on AI failure', async () => {
  const feedbackReadCalls = [];
  const engineCalls = [];
  const pool = [
    makeSong(1, { id: 'disliked-1', title: 'Blocked By Id' }),
    makeSong(2, { id: 'neg-title-1', title: 'Hated Ballad (Official Video)' }),
    makeSong(3, { id: 'queue-1', title: 'Currently Queued Song' }),
    makeSong(4, { id: 'excl-1', title: 'Explicitly Excluded Song' }),
    makeSong(5, { id: 'rap-1', title: 'Heavy Rap Anthem' }),
    makeSong(6, { id: 'taste-disliked-1', title: 'Taste Disliked Song', artist: 'Bad Artist' }),
    ...POOL.slice(10),
  ];

  const store = {
    getMixFeedback: async (userId) => {
      feedbackReadCalls.push(userId);
      return [{ mix_key: 'chill-vibes', is_liked: false, reason: 'too much rap', created_at: '2026-05-01T00:00:00Z' }];
    },
  };

  const result = await buildMixes(
    {
      userId: 'listener-1',
      limit: 20,
      dislikedSongIds: ['jiosaavn://disliked-1'],
      negativeTitles: ['Hated Ballad'],
      currentQueueIds: ['queue-1'],
      excludedSongIds: ['excl-1'],
      taste: {
        disliked: [{ title: 'Taste Disliked Song', artist: 'Bad Artist' }],
      },
    },
    {
      saavn: createSaavn(pool),
      store,
      callAI: async () => null,
      getRecommendations: async (_userId, options) => {
        engineCalls.push(options);
        return pool.slice(0, 30);
      },
    }
  );

  assert.equal(feedbackReadCalls.length, 1);
  assert.equal(feedbackReadCalls[0], 'listener-1');
  assert.equal(engineCalls.length, DEFAULT_MIX_KEYS.length);
  assert.deepEqual(result.mixes.map((mix) => mix.key), DEFAULT_MIX_KEYS);

  const allSongs = [];
  const seenIds = new Set();
  const seenKeys = new Set();

  for (const mix of result.mixes) {
    assert.equal(mix.songs.length, 20, `Mix ${mix.key} should meet requested limit 20`);
    for (const song of mix.songs) {
      assert.notEqual(song.id, 'disliked-1');
      assert.notEqual(song.id, 'neg-title-1');
      assert.notEqual(song.id, 'queue-1');
      assert.notEqual(song.id, 'excl-1');
      assert.notEqual(song.id, 'rap-1');
      assert.notEqual(song.id, 'taste-disliked-1');
      assert.ok(!seenIds.has(song.id), `Duplicate ID ${song.id} across mixes`);
      const canonical = normalizeSongKey(song);
      assert.ok(!seenKeys.has(canonical), `Duplicate canonical key ${canonical} across mixes`);
      seenIds.add(song.id);
      seenKeys.add(canonical);
      allSongs.push(song);
    }
  }

  assert.equal(deduplicateSongs(allSongs).length, allSongs.length);
});

test('default buildMixes deduplicates alternate packaging versions across mixes and filters unplayable tracks', async () => {
  const unplayableAudio = makeSong(901, { id: 'bad-audio', url: '', img: 'https://cdn.example.com/art/ok.jpg' });
  const unplayableArt = makeSong(902, { id: 'bad-art', url: 'https://cdn.example.com/audio/ok.mp3', img: 'assets/DTunes.svg' });
  const missingArt = makeSong(903, { id: 'no-art', url: 'https://cdn.example.com/audio/ok2.mp3', img: '' });
  const orig = makeSong(904, { id: 'bl-1', title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 });
  const repackaged = makeSong(905, { id: 'bl-2', title: 'Blinding Lights (Official Video)', artist: 'The Weeknd', duration: 201 });

  const saavn = {
    ...createSaavn(POOL),
    searchSongs: async (query, limit) => {
      if (query.includes('Blinding Lights')) return [unplayableAudio, unplayableArt, missingArt, orig, repackaged];
      return POOL.slice(0, limit);
    },
  };

  const result = await buildMixes(
    { userId: 'listener-2', limit: 15 },
    {
      saavn,
      store: {},
      callAI: async () => ({
        playlists: [
          {
            categoryTitle: 'Mix One',
            title: 'Mix One',
            description: 'First mix',
            styleIndex: 0,
            songs: [{ title: 'Blinding Lights', artist: 'The Weeknd' }],
          },
          {
            categoryTitle: 'Mix Two',
            title: 'Mix Two',
            description: 'Second mix',
            styleIndex: 1,
            songs: [{ title: 'Blinding Lights', artist: 'The Weeknd' }],
          },
        ],
      }),
      getRecommendations: async () => [unplayableAudio, unplayableArt, missingArt, repackaged, ...POOL.slice(0, 25)],
    }
  );

  const allSongs = result.mixes.flatMap((mix) => mix.songs);
  const blindingLightsMatches = allSongs.filter((song) => song.title.startsWith('Blinding Lights'));
  assert.equal(blindingLightsMatches.length, 1, 'Repackaged duplicate must not appear across mixes');

  for (const song of allSongs) {
    assert.ok(/^https?:\/\//i.test(song.url), `Track ${song.id} must have HTTP audio URL`);
    assert.ok(/^https?:\/\//i.test(song.img), `Track ${song.id} must have HTTP artwork URL`);
    assert.ok(!song.img.includes('DTunes.svg'), `Track ${song.id} must not use DTunes.svg fallback art`);
  }
});

test('default buildMixes merges client input.taste with server taste profile and uses DEFAULT_MODEL', async () => {
  let capturedPrompt = '';
  let capturedOptions = 'unset';

  const store = {
    getRecommendationTasteData: async () => ({
      profile: {
        artist_scores_json: { 'Arijit Singh': 10, 'Pritam': 7 },
        language_scores_json: { Hindi: 12, English: 8 },
      },
      recentEvents: [],
      userSongScores: [],
    }),
    getMixFeedback: async () => [],
  };

  await buildMixes(
    {
      userId: 'listener-3',
      limit: 15,
      taste: {
        artists: [{ name: 'The Weeknd', count: 14 }],
        liked: [{ title: 'Starboy', artist: 'The Weeknd' }],
        history: [{ title: 'Kesariya', artist: 'Arijit Singh', duration: 268 }],
        stats: [{ title: 'After Hours', artist: 'The Weeknd', playCount: 25, durationMs: 900000 }],
        playlists: [{ name: 'Late Drive', count: 5, songs: [{ title: 'Midnight City', artist: 'M83' }] }],
        library: [{ title: 'Levitating', artist: 'Dua Lipa' }],
        disliked: [{ title: 'Skip Me', artist: 'No Thanks' }],
      },
    },
    {
      saavn: createSaavn(POOL),
      store,
      callAI: async (prompt, _system, options) => {
        capturedPrompt = prompt;
        capturedOptions = options;
        return null;
      },
      getRecommendations: async (_userId, options) => POOL.slice(0, options.limit),
    }
  );

  assert.equal(capturedOptions?.model, undefined, 'callAI must not pass mercury-2.5 override');
  assert.ok(capturedPrompt.includes('The Weeknd'), 'Prompt must include client top artist');
  assert.ok(capturedPrompt.includes('Arijit Singh'), 'Prompt must include server top artist');
  assert.ok(capturedPrompt.includes('Hindi'), 'Prompt must include server language');
  assert.ok(capturedPrompt.includes('Starboy'), 'Prompt must include client liked track');
  assert.ok(capturedPrompt.includes('Late Drive'), 'Prompt must include client playlist');
  assert.ok(capturedPrompt.includes('Skip Me'), 'Prompt must include client disliked track in hints');
});
