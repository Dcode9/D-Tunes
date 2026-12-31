'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  MIX_KEYS,
  MIX_META,
  getMixFeedbackExclusions,
  buildAutoplay,
  buildRecommendations,
  buildMixes,
  recordFeedback,
} = require('../lib/recommendationRoutes');

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Track ${index}`;
  return {
    saavn_id: `s${index}`,
    id: `s${index}`,
    title,
    name: title,
    primary_artists: overrides.artist || `Artist ${index}`,
    artist: overrides.artist || `Artist ${index}`,
    album: overrides.album || `Album ${index}`,
    language: overrides.language || 'English',
    duration: 180 + index,
    url: `https://cdn.example.com/audio/${index}.mp3`,
    img: `https://cdn.example.com/art/${index}.jpg`,
    ...overrides,
  };
}

const LIBRARY = Array.from({ length: 60 }, (_, index) => makeSong(index + 1));

function createFakeSaavn() {
  return {
    getSong: async () => ({ saavn_id: 'seed-1', id: 'seed-1', title: 'Seed Track', primary_artists: 'Seed Artist' }),
    getSongSuggestions: async (_id, limit) => LIBRARY.slice(0, limit),
    getArtistTopSongs: async (_artist, limit) => LIBRARY.slice(5, 5 + limit),
    searchSongs: async (_query, limit) => LIBRARY.slice(10, 10 + limit),
    getTrending: async (limit) => LIBRARY.slice(0, limit),
  };
}

function createFeedbackStore(rows = [], saved = []) {
  return {
    getMixFeedback: async () => rows,
    recordMixFeedback: async (record) => saved.push(record),
    recordEvent: () => {},
  };
}

test('recordFeedback persists mix-only feedback through the injected store', async () => {
  const saved = [];
  const deps = { store: createFeedbackStore([], saved) };

  const result = await recordFeedback(
    {
      userId: 'user-1',
      mixKey: 'chill-vibes',
      mixTitle: 'Chill Vibes',
      isLiked: false,
      reason: 'too slow',
      customFeedback: 'More energy please',
    },
    deps
  );

  assert.deepEqual(result, { ok: true });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].userId, 'user-1');
  assert.equal(saved[0].mixKey, 'chill-vibes');
  assert.equal(saved[0].mixTitle, 'Chill Vibes');
  assert.equal(saved[0].isLiked, false);
  assert.equal(saved[0].reason, 'too slow');
  assert.equal(saved[0].customFeedback, 'More energy please');
  assert.ok(saved[0].createdAt);
});

test('recordFeedback still records a like/unlike event when a songId is present', async () => {
  const saved = [];
  const events = [];
  const store = createFeedbackStore([], saved);
  store.recordEvent = (event) => events.push(event);

  await recordFeedback(
    { userId: 'user-1', songId: 's1', isLiked: true, mixKey: 'mood', reason: 'great mix' },
    { store }
  );

  assert.equal(saved.length, 1);
  assert.equal(saved[0].isLiked, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].songSaavnId, 's1');
  assert.equal(events[0].eventType, 'like');
  assert.equal(events[0].context.mixKey, 'mood');
});

test('recordFeedback never throws and does nothing for bodies without a mix rating', async () => {
  const saved = [];
  const deps = { store: createFeedbackStore([], saved) };

  assert.deepEqual(await recordFeedback({ songId: '', userId: 'user-1' }, deps), { ok: true });
  assert.deepEqual(await recordFeedback({ userId: 'user-1', mixKey: 'mood' }, deps), { ok: true });
  assert.deepEqual(await recordFeedback(null, deps), { ok: true });
  assert.equal(saved.length, 0);
});

test('getMixFeedbackExclusions turns disliked mixes and reasons into hints and keywords', async () => {
  const rows = [
    { mix_key: 'chill-vibes', mix_title: 'Chill Vibes', is_liked: false, reason: 'too sad', created_at: '2026-01-02T00:00:00Z' },
    { mix_key: 'daily-mix-1', mix_title: 'Daily Mix 1', is_liked: false, reason: 'too much rap', created_at: '2026-01-03T00:00:00Z' },
    { mix_key: 'mood', mix_title: 'Mood Mix', is_liked: true, reason: 'loved it', created_at: '2026-01-04T00:00:00Z' },
  ];
  const hints = await getMixFeedbackExclusions('user-1', { store: createFeedbackStore(rows) });

  assert.deepEqual(hints.dislikedMixKeys.sort(), ['chill-vibes', 'daily-mix-1']);
  assert.deepEqual(hints.reasons.sort(), ['too much rap', 'too sad']);
  assert.ok(hints.keywords.includes('sad'));
  assert.ok(hints.keywords.includes('rap'));
  assert.ok(hints.keywords.includes('chill'));
  assert.ok(hints.promptHints.includes('too much rap'));
  assert.ok(!hints.dislikedMixKeys.includes('mood'));
});

test('buildRecommendations passes disliked mix hints to the engine and filters fallback songs', async () => {
  const library = [
    makeSong(1, { title: 'Normal Song', artist: 'Artist One' }),
    makeSong(2, { title: 'Sad Rap Anthem', artist: 'Artist Two' }),
    ...Array.from({ length: 40 }, (_, index) => makeSong(index + 3)),
  ];
  let engineOptions = null;
  const rows = [{ mix_key: 'daily-mix-1', is_liked: false, reason: 'too much rap' }];

  const result = await buildRecommendations(
    { userId: 'user-1', limit: 15 },
    {
      saavn: createFakeSaavn(),
      store: createFeedbackStore(rows),
      getRecommendations: async (_userId, options) => {
        engineOptions = options;
        return library.slice(0, options.limit);
      },
    }
  );

  assert.equal(result.songs.length, 15);
  assert.ok(result.songs.every((song) => song.title !== 'Sad Rap Anthem'));
  assert.deepEqual(engineOptions.avoidedKeywords, ['rap']);
  assert.ok(engineOptions.negativeTitles.includes('rap'));
  assert.deepEqual(engineOptions.dislikedMixKeys, ['daily-mix-1']);
});

test('buildMixes frames exclusions as Strict Exclusions, merges client and server taste, and omits positive Hints', async () => {
  let prompt = '';
  let engineOptions = null;
  const rows = [{ mix_key: 'chill-vibes', is_liked: false, reason: 'too much rap' }];
  const store = {
    ...createFeedbackStore(rows),
    getTasteProfile: async () => ({
      artist_scores_json: { 'Arijit Singh': 40, 'Pritam': 25 },
      language_scores_json: { Hindi: 50, Punjabi: 15 },
    }),
  };

  await buildMixes(
    {
      userId: 'user-1',
      limit: 15,
      type: 'your-mix',
      negativeTitles: ['Bad Track One'],
      taste: {
        artists: [{ name: 'The Weeknd', count: 12 }],
        liked: [{ title: 'Blinding Lights', artist: 'The Weeknd' }],
        history: [{ title: 'Kesariya', artist: 'Arijit Singh' }],
        disliked: [{ title: 'Taste Disliked Song', artist: 'Skip Artist' }],
      },
    },
    {
      saavn: createFakeSaavn(),
      store,
      callAI: async (text) => {
        prompt = text;
        return null;
      },
      getRecommendations: async (_userId, options) => {
        engineOptions = options;
        return LIBRARY.slice(0, options.limit);
      },
    }
  );

  assert.ok(prompt.includes('Strict Exclusions (NEVER recommend):'));
  const exclusionLine = prompt.split('\n').find((line) => line.startsWith('Strict Exclusions (NEVER recommend):')) || '';
  assert.ok(exclusionLine.includes('Bad Track One'));
  assert.ok(exclusionLine.includes('Taste Disliked Song'));
  assert.ok(exclusionLine.includes('rap'));
  assert.equal(prompt.includes('Use the artist/title hints when provided.'), false);
  assert.equal(/^Hints:/m.test(prompt), false);
  assert.ok(prompt.includes('Disliked mixes to avoid'));
  assert.ok(prompt.includes('too much rap'));
  assert.ok(prompt.includes('Arijit Singh'));
  assert.ok(prompt.includes('The Weeknd'));
  assert.ok(prompt.includes('Hindi'));
  assert.ok(prompt.includes('"Blinding Lights" by The Weeknd'));
  assert.ok(prompt.includes('"Kesariya" by Arijit Singh'));
  assert.ok(prompt.includes('Curate exactly 1'));
  assert.ok(engineOptions.negativeTitles.includes('Bad Track One'));
  assert.ok(engineOptions.negativeTitles.includes('Taste Disliked Song'));
  assert.ok(engineOptions.negativeTitles.includes('rap'));
});

test('buildMixes Your Mix defaults empty exclusions/taste cleanly and filters negative variants with artist variety', async () => {
  let emptyPrompt = '';
  await buildMixes(
    { userId: 'user-empty', limit: 15, type: 'your-mix' },
    {
      saavn: createFakeSaavn(),
      store: createFeedbackStore([]),
      callAI: async (text) => {
        emptyPrompt = text;
        return null;
      },
      getRecommendations: async (_userId, options) => LIBRARY.slice(0, options.limit),
    }
  );
  assert.ok(emptyPrompt.includes('Strict Exclusions (NEVER recommend): none'));
  assert.ok(emptyPrompt.includes('Listener taste: unknown'));

  const aiSongs = [
    { title: 'Blocked Song (Lofi Remix)', artist: 'Unique Artist 1' },
    { title: 'Disliked From Taste (Slowed)', artist: 'Unique Artist 2' },
    { title: 'Repeat Track 1', artist: 'Repeated Artist' },
    { title: 'Repeat Track 2', artist: 'Repeated Artist' },
    { title: 'Repeat Track 3', artist: 'Repeated Artist' },
    { title: 'Repeat Track 4', artist: 'Repeated Artist' },
    ...Array.from({ length: 14 }, (_, i) => ({
      title: `Fresh Pick ${i + 1}`,
      artist: `Distinct Artist ${i + 1}`,
    })),
  ];

  const saavn = {
    ...createFakeSaavn(),
    searchSongs: async (query) => {
      const idx = aiSongs.findIndex((s) => query.startsWith(`${s.title} `));
      if (idx === -1) return [];
      const item = aiSongs[idx];
      return [makeSong(200 + idx, { title: item.title, artist: item.artist })];
    },
  };

  const result = await buildMixes(
    {
      userId: 'user-variety',
      limit: 15,
      type: 'your-mix',
      negativeTitles: ['Blocked Song'],
      taste: {
        disliked: [{ title: 'Disliked From Taste', artist: 'Unique Artist 2' }],
      },
    },
    {
      saavn,
      store: createFeedbackStore([]),
      callAI: async () => ({
        playlists: [{
          categoryTitle: 'Your Mix',
          title: 'Your Mix',
          description: 'Curated mix',
          styleIndex: 5,
          songs: aiSongs,
        }],
      }),
      getRecommendations: async () => [],
    }
  );

  const titles = result.mixes[0].songs.map((s) => s.title);
  assert.equal(titles.some((t) => t.includes('Blocked Song')), false, 'Negative title variant must be filtered');
  assert.equal(titles.some((t) => t.includes('Disliked From Taste')), false, 'Taste disliked variant must be filtered');
  const repeatedCount = result.mixes[0].songs.filter((s) => s.artist === 'Repeated Artist').length;
  assert.ok(repeatedCount <= 2, `Expected at most 2 tracks per artist, got ${repeatedCount}`);
  assert.equal(result.mixes[0].songs.length, 15);
});

test('buildAutoplay includes taste, language, capped sessionHistory, and mixFeedback in the AI prompt and defaults to 8 songs', async () => {
  let prompt = '';
  const sessionHistory = Array.from({ length: 12 }, (_, index) => ({
    id: `h${index + 1}`,
    title: `History ${index + 1}`,
    artist: `History Artist ${index + 1}`,
  }));
  const rows = [
    { mix_key: 'chill-vibes', is_liked: false, reason: 'too much rap' },
  ];
  const store = {
    ...createFeedbackStore(rows),
    getTasteProfile: async () => ({
      artist_scores_json: { 'Arijit Singh': 42, 'Pritam': 28, 'Shreya Ghoshal': 19, 'Extra Artist': 5 },
      language_scores_json: { Hindi: 50, Punjabi: 20, Tamil: 5 },
    }),
  };

  const result = await buildAutoplay(
    {
      userId: 'user-1',
      seedSongId: 'seed-1',
      language: 'Hindi',
      sessionHistory,
    },
    {
      saavn: createFakeSaavn(),
      store,
      callAI: async (text) => {
        prompt = text;
        return null;
      },
    }
  );

  assert.equal(result.songs.length, 8);
  assert.ok(prompt.includes('The listener is currently enjoying "Seed Track" by "Seed Artist".'));
  assert.ok(prompt.includes('Preferred language: Hindi'));
  assert.ok(prompt.includes('Arijit Singh'));
  assert.ok(prompt.includes('Pritam'));
  assert.ok(prompt.includes('Hindi'));
  assert.ok(prompt.includes('History 1'));
  assert.ok(prompt.includes('History 6'));
  assert.ok(!prompt.includes('History 12'), 'sessionHistory in prompt must be capped');
  assert.ok(prompt.includes('too much rap'));
  assert.ok(prompt.includes('Recommend 8 real, popular, and stylistically similar songs'));
});

test('buildAutoplay backfills via getRecommendations with SIMILAR, language, avoidedKeywords, and dislikedMixKeys', async () => {
  let engineOptions = null;
  const rows = [{ mix_key: 'daily-mix-1', is_liked: false, reason: 'too much rap' }];
  const saavn = {
    ...createFakeSaavn(),
    searchSongs: async (query) => {
      if (query.startsWith('Playable AI')) return [makeSong(90, { title: 'Playable AI Track', artist: 'AI Artist' })];
      if (query.startsWith('Broken AI')) return [{ ...makeSong(91, { title: 'Broken AI Track' }), url: '' }];
      return [];
    },
  };
  const rankedPool = [
    makeSong(1, { title: 'Clean Track 1' }),
    makeSong(2, { title: 'Rap Anthem', artist: 'Artist Rap' }),
    makeSong(3, { title: 'Disliked Track' }),
    makeSong(4, { title: 'History Track' }),
    ...Array.from({ length: 12 }, (_, index) => makeSong(index + 5)),
  ];

  const result = await buildAutoplay(
    {
      userId: 'user-1',
      seedSongId: 'seed-1',
      language: 'Hindi',
      limit: 8,
      dislikedSongIds: ['s3'],
      sessionHistory: [{ id: 's4', title: 'History Track', artist: 'Artist 4' }],
    },
    {
      saavn,
      store: createFeedbackStore(rows),
      callAI: async () => ({
        songs: [
          { title: 'Playable AI', artist: 'AI Artist' },
          { title: 'Broken AI', artist: 'Broken Artist' },
        ],
      }),
      getRecommendations: async (_userId, options) => {
        engineOptions = options;
        return rankedPool;
      },
    }
  );

  assert.equal(result.songs.length, 8);
  assert.equal(result.songs[0].id, 's90');
  assert.equal(engineOptions.playlistType, 'similar');
  assert.equal(engineOptions.seedSongId, 'seed-1');
  assert.equal(engineOptions.language, 'Hindi');
  assert.deepEqual(engineOptions.avoidedKeywords, ['rap']);
  assert.deepEqual(engineOptions.dislikedMixKeys, ['daily-mix-1']);
  assert.ok(result.songs.every((song) => song.id !== 's91'));
  assert.ok(result.songs.every((song) => song.title !== 'Rap Anthem'));
  assert.ok(result.songs.every((song) => song.id !== 's3'));
  assert.ok(result.songs.every((song) => song.id !== 's4'));
});

test('buildAutoplay tolerates missing or failing taste and feedback stores', async () => {
  const failingStore = {
    getTasteProfile: async () => { throw new Error('store unavailable'); },
    getMixFeedback: async () => { throw new Error('feedback unavailable'); },
  };

  const result = await buildAutoplay(
    { userId: 'anonymous', seedSongId: 'seed-1', limit: 8 },
    {
      saavn: createFakeSaavn(),
      store: failingStore,
      callAI: async () => null,
    }
  );

  assert.equal(result.songs.length, 8);
});

test('buildAutoplay keeps explicit small counts at the 8-song floor', async () => {
  const result = await buildAutoplay(
    { seedSongId: 'seed-1', limit: 2 },
    { saavn: createFakeSaavn(), callAI: async () => null }
  );
  assert.equal(result.songs.length, 8);

  const eight = await buildAutoplay(
    { seedSongId: 'seed-1', limit: 8 },
    { saavn: createFakeSaavn(), callAI: async () => null }
  );
  assert.equal(eight.songs.length, 8);
});

test('your-mix is a first-class server mix but stays out of the default mix payload', async () => {
  assert.ok(MIX_KEYS.includes('your-mix'));
  assert.equal(MIX_META['your-mix'].title, 'Your Mix');

  const deps = {
    saavn: createFakeSaavn(),
    callAI: async () => null,
    getRecommendations: async (_userId, options) => LIBRARY.slice(0, options.limit),
    store: createFeedbackStore(),
  };

  const requested = await buildMixes({ type: 'your-mix', limit: 15 }, deps);
  assert.equal(requested.mixes.length, 1);
  assert.equal(requested.mixes[0].key, 'your-mix');
  assert.equal(requested.mixes[0].title, 'Your Mix');
  assert.equal(requested.mixes[0].styleIndex, 5);
  assert.equal(requested.mixes[0].songs.length, 15);

  const defaultResult = await buildMixes({ limit: 15 }, deps);
  assert.equal(defaultResult.mixes.length, 4);
  assert.ok(defaultResult.mixes.every((mix) => mix.key !== 'your-mix'));
});

test('migration 007 creates the durable mix feedback contract', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'db', 'migrations', '007_mix_feedback.sql'),
    'utf8'
  );

  assert.match(sql, /create table if not exists public\.dtunes_mix_feedback/i);
  assert.match(sql, /user_id uuid/i);
  assert.match(sql, /references auth\.users/i);
  assert.match(sql, /is_liked boolean/i);
  assert.match(sql, /reason text/i);
  assert.match(sql, /custom_feedback text/i);
  assert.match(sql, /Users manage own dtunes_mix_feedback rows/);
  assert.match(sql, /auth\.uid\(\) = user_id/);
  assert.match(sql, /dtunes_mix_feedback_user_created_idx/);
  assert.match(sql, /alter publication supabase_realtime add table public\.dtunes_mix_feedback/);
});
