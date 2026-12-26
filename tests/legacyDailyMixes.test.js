const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildPrompt,
  FALLBACK_PLAYLISTS,
  tasteFromStoreData,
  generateLegacyDailyMixes,
} = require('../lib/legacyDailyMixes');
const { buildMixes } = require('../lib/recommendationRoutes');
const { validateMixesBody } = require('../lib/apiSecurity');

function makeSong(index) {
  return {
    saavn_id: `legacy-${index}`,
    id: `legacy-${index}`,
    title: `Legacy Track ${index}`,
    name: `Legacy Track ${index}`,
    primary_artists: `Legacy Artist ${index}`,
    artist: `Legacy Artist ${index}`,
    album: `Legacy Album ${index}`,
    duration: 180 + index,
    url: `https://cdn.example.com/audio/legacy-${index}.mp3`,
    img: `https://cdn.example.com/art/legacy-${index}.jpg`,
  };
}

function tasteFixture() {
  return {
    playlists: [{
      name: 'Road Trip',
      count: 12,
      songs: [{ title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 }],
    }],
    stats: [{ title: 'Kesariya', artist: 'Arijit Singh', playCount: 42, durationMs: 11256000 }],
    history: [{ title: 'Leela', artist: 'Prateek Kuhad', duration: 268, playedAt: '2026-11-19T10:20:30Z' }],
    artists: [{ name: 'The Weeknd', count: 9 }, { name: 'Dua Lipa', count: 4 }],
    liked: [{ title: 'Starboy', artist: 'The Weeknd' }],
    library: [{ title: 'Heat Waves', artist: 'Glass Animals' }],
    disliked: [{ title: 'Sad Rap Anthem', artist: 'Someone' }],
  };
}

function makeAiPlaylists(count = 6, songsPerMix = 5) {
  return {
    playlists: Array.from({ length: count }, (_, mixIndex) => ({
      categoryTitle: `Category ${mixIndex + 1}`,
      title: `Mix ${mixIndex + 1}`,
      description: `Mood ${mixIndex + 1}`,
      styleIndex: mixIndex,
      songs: Array.from({ length: songsPerMix }, (_, songIndex) => ({
        title: `Song ${mixIndex}-${songIndex}`,
        artist: `Artist ${mixIndex}-${songIndex}`,
      })),
    })),
  };
}

test('buildPrompt recreates the pre-API daily mix prompt exactly', () => {
  const { prompt, systemPrompt } = buildPrompt(tasteFixture());

  assert.ok(prompt.includes('Each mix must contain EXACTLY 5'));
  assert.ok(prompt.includes('Generate 6 distinct'));
  assert.ok(!prompt.includes('BETWEEN 15 AND 25'));
  assert.ok(prompt.includes('Playlist "Road Trip" (12 tracks): ["Blinding Lights" by The Weeknd [3:20]]'));
  assert.ok(prompt.includes('"Leela" by Prateek Kuhad (length: 4:28) at 2026-11-19 10:20'));
  assert.ok(prompt.includes('"Kesariya" by Arijit Singh (42 plays, ~188 min listened)'));
  assert.ok(prompt.includes('The Weeknd (9 plays)'));
  assert.ok(prompt.includes('"Sad Rap Anthem" by Someone'));
  assert.match(systemPrompt, /elite music curation director/);
});

test('generateLegacyDailyMixes hydrates six five-song mixes from first search results', async () => {
  let counter = 0;
  const saavn = { searchSongs: async () => [makeSong(++counter)] };
  const result = await generateLegacyDailyMixes(
    { userId: 'user-1', taste: tasteFixture() },
    { saavn, callAI: async () => makeAiPlaylists() }
  );

  assert.equal(result.mixes.length, 6);
  assert.deepEqual(result.mixes.map((mix) => mix.key), [
    'daily-mix-1', 'daily-mix-2', 'daily-mix-3', 'daily-mix-4', 'daily-mix-5', 'daily-mix-6',
  ]);
  result.mixes.forEach((mix) => {
    assert.equal(mix.songs.length, 5);
    mix.songs.forEach((song) => {
      assert.ok(song.url.startsWith('http'));
      assert.ok(song.img.startsWith('http'));
      assert.equal(song.artwork_url, song.img);
    });
  });
});

test('generateLegacyDailyMixes drops mixes with fewer than two playable songs', async () => {
  const saavn = {
    searchSongs: async (query) => (query.startsWith('Broken')
      ? [{ ...makeSong(1), url: '', img: '' }]
      : [makeSong(2)]),
  };
  const result = await generateLegacyDailyMixes(
    { userId: 'user-1', taste: tasteFixture() },
    {
      saavn,
      callAI: async () => ({
        playlists: [
          {
            categoryTitle: 'Broken Mix',
            title: 'Broken',
            description: 'Missing audio',
            styleIndex: 0,
            songs: Array.from({ length: 5 }, (_, i) => ({ title: `Broken ${i}`, artist: 'Nobody' })),
          },
          {
            categoryTitle: 'Good Mix',
            title: 'Good',
            description: 'Playable',
            styleIndex: 1,
            songs: Array.from({ length: 5 }, (_, i) => ({ title: `Good ${i}`, artist: 'Somebody' })),
          },
        ],
      }),
    }
  );

  assert.equal(result.mixes.length, 1);
  assert.equal(result.mixes[0].key, 'daily-mix-1');
  assert.equal(result.mixes[0].title, 'Good');
  assert.equal(result.mixes[0].songs.length, 5);
});

test('generateLegacyDailyMixes uses the hardcoded fallbacks when the AI fails', async () => {
  const saavn = { searchSongs: async (query) => [{ ...makeSong(1), title: query }] };
  const result = await generateLegacyDailyMixes(
    { userId: 'user-1', taste: tasteFixture() },
    { saavn, callAI: async () => null }
  );

  assert.equal(result.mixes.length, FALLBACK_PLAYLISTS.length);
  assert.deepEqual(result.mixes.map((mix) => mix.title), FALLBACK_PLAYLISTS.map((mix) => mix.title));
  result.mixes.forEach((mix) => {
    assert.equal(mix.songs.length, 5);
    assert.ok(!/diwali|festive|festival|holiday|seasonal/i.test(`${mix.categoryTitle} ${mix.title} ${mix.description}`));
  });
});

test('validateMixesBody sanitizes client taste context and drops unknown fields', () => {
  const { ok, value } = validateMixesBody({
    taste: {
      history: [{ title: ' Song ', artist: ' Artist ', duration: 200, extra: 'dropped' }],
      liked: [{ name: 'C', primary_artists: 'D' }],
      playlists: [{ name: ' P ', count: 2, songs: [{ title: 'A', artist: 'B' }] }],
    },
  });

  assert.equal(ok, true);
  assert.deepEqual(value.taste.history, [{ title: 'Song', artist: 'Artist', duration: 200, playedAt: '' }]);
  assert.deepEqual(value.taste.liked, [{ title: 'C', artist: 'D', duration: 0, playedAt: '' }]);
  assert.equal(value.taste.playlists[0].name, 'P');
  assert.equal(value.taste.playlists[0].count, 2);
  assert.equal(value.taste.history[0].extra, undefined);
});

test('tasteFromStoreData populates playlists with track titles and artists without duplicating into library', () => {
  const taste = tasteFromStoreData({
    userSongScores: [],
    recentEvents: [
      {
        event_type: 'playlist_add',
        created_at: '2026-11-19T12:00:00.000Z',
        context: { source: 'playlist', playlist_id: 'pl-1', playlist_name: 'Late Night Indie' },
        song: { id: 's1', title: 'Cold/Mess', artist: 'Prateek Kuhad', duration: 282 },
      },
      {
        event_type: 'playlist_add',
        created_at: '2026-11-19T11:00:00.000Z',
        context: {},
        song: { id: 's2', title: 'Saved Library Song', artist: 'Library Artist', duration: 200 },
      },
    ],
    playlists: [
      {
        id: 'pl-1',
        name: 'Late Night Indie',
        count: 14,
        songs: [
          { id: 's1', title: 'Cold/Mess', artist: 'Prateek Kuhad', duration: 282 },
          { id: 's3', title: 'Kasoor', artist: 'Prateek Kuhad', duration: 196 },
        ],
      },
    ],
  });

  assert.equal(taste.playlists.length, 1);
  assert.equal(taste.playlists[0].name, 'Late Night Indie');
  assert.equal(taste.playlists[0].count, 14);
  assert.deepEqual(taste.playlists[0].songs, [
    { title: 'Cold/Mess', artist: 'Prateek Kuhad', duration: 282 },
    { title: 'Kasoor', artist: 'Prateek Kuhad', duration: 196 },
  ]);
  // Only the dtunes_library row (non-playlist source) belongs in library.
  assert.deepEqual(taste.library, [{ title: 'Saved Library Song', artist: 'Library Artist' }]);

  const { prompt } = buildPrompt(taste);
  assert.ok(prompt.includes('Playlist "Late Night Indie" (14 tracks): ["Cold/Mess" by Prateek Kuhad [4:42], "Kasoor" by Prateek Kuhad [3:16]]'));
});

test('buildMixes your-mix returns personalized tracks for a playlist-only listener without client taste payload', async () => {
  const storeMod = {
    getRecommendationTasteData: async () => ({
      profile: {
        user_id: 'playlist-only-user',
        artist_scores_json: { 'Prateek Kuhad': 21 },
        language_scores_json: { Hindi: 14, English: 7 },
        album_scores_json: { 'Cold/Mess': 14 },
        decade_scores_json: { '2010s': 21 },
        mood_scores_json: {},
      },
      recentEvents: [],
      userSongScores: [
        {
          saavn_id: 'p1',
          song_id: 'p1',
          score: 7,
          song: { id: 'p1', saavn_id: 'p1', title: 'Cold/Mess', primary_artists: 'Prateek Kuhad', language: 'English', year: 2018 },
        },
      ],
      playlists: [
        {
          id: 'pl-1',
          name: 'Imported Indie',
          count: 1,
          songs: [{ title: 'Cold/Mess', artist: 'Prateek Kuhad', duration: 282 }],
        },
      ],
    }),
    getLocalCandidates: () => [],
  };

  let capturedPrompt = '';
  const queriedArtists = [];
  const saavn = {
    getArtistTopSongs: async (artist) => {
      queriedArtists.push(artist);
      return Array.from({ length: 10 }, (_, i) => ({
        ...makeSong(i + 1),
        title: `${artist} Hit ${i + 1}`,
        name: `${artist} Hit ${i + 1}`,
        primary_artists: artist,
        artist,
        language: 'Hindi',
      }));
    },
    searchSongs: async (query) => [{ ...makeSong(99), title: query, name: query }],
    getTrending: async () => Array.from({ length: 10 }, (_, i) => makeSong(200 + i)),
  };

  const result = await buildMixes(
    { userId: 'playlist-only-user', type: 'your-mix', limit: 10 },
    {
      store: storeMod,
      saavn,
      callAI: async (prompt) => {
        capturedPrompt = prompt;
        return null; // Exercise algorithmic personalization path too
      },
      listMixFeedback: async () => [],
    }
  );

  assert.ok(capturedPrompt.includes('Prateek Kuhad'), 'AI prompt must include playlist-derived artist taste');
  assert.ok(queriedArtists.includes('Prateek Kuhad'), 'Engine must query top songs for playlist-derived artist');
  assert.equal(result.mixes.length, 1);
  assert.equal(result.mixes[0].key, 'your-mix');
  assert.ok(result.mixes[0].songs.length > 0);
  assert.ok(result.mixes[0].songs.some((s) => String(s.artist || s.primary_artists).includes('Prateek Kuhad')));
});

test('buildPrompt includes preferred language guidance only when language is provided', () => {
  const withoutLang = buildPrompt(tasteFixture());
  assert.ok(!withoutLang.prompt.includes('PREFERRED LANGUAGE'));

  const withLang = buildPrompt(tasteFixture(), { language: 'tamil' });
  assert.ok(withLang.prompt.includes('8. PREFERRED LANGUAGE:\ntamil'));
  assert.ok(withLang.prompt.includes('Prioritize songs in tamil'));
});

test('generateLegacyDailyMixes forwards input.language into the AI curation prompt', async () => {
  let capturedPrompt = '';
  let counter = 0;
  const saavn = { searchSongs: async () => [makeSong(++counter)] };
  const result = await generateLegacyDailyMixes(
    { userId: 'user-1', language: 'punjabi', taste: tasteFixture() },
    {
      saavn,
      callAI: async (prompt) => {
        capturedPrompt = prompt;
        return makeAiPlaylists();
      },
    }
  );

  assert.equal(result.mixes.length, 6);
  assert.ok(capturedPrompt.includes('8. PREFERRED LANGUAGE:\npunjabi'));
  assert.ok(capturedPrompt.includes('Prioritize songs in punjabi'));
});
