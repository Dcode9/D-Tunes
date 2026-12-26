'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const store = require('../lib/jsonStore');
const { createTestEnvironment } = require('./testHarness');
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

test('buildMixes includes disliked mix reasons in the AI prompt', async () => {
  let prompt = '';
  const rows = [{ mix_key: 'chill-vibes', is_liked: false, reason: 'too much rap' }];

  await buildMixes(
    { userId: 'user-1', limit: 15, type: 'your-mix' },
    {
      saavn: createFakeSaavn(),
      store: createFeedbackStore(rows),
      callAI: async (text) => {
        prompt = text;
        return null;
      },
      getRecommendations: async (_userId, options) => LIBRARY.slice(0, options.limit),
    }
  );

  assert.ok(prompt.includes('Disliked mixes to avoid'));
  assert.ok(prompt.includes('too much rap'));
  assert.ok(prompt.includes('rap'));
  assert.ok(prompt.includes('Curate exactly 1'));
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

async function withTempStoreDir(fn) {
  const prevCwd = process.cwd();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-mix-feedback-'));
  store.clearStoreCache();
  process.chdir(tempDir);
  try {
    return await fn(tempDir);
  } finally {
    process.chdir(prevCwd);
    store.clearStoreCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

test('real jsonStore persists and reads mix feedback locally for anonymous users', async () => {
  await withTempStoreDir(async () => {
    const userId = 'anon_local_feedback_user';

    const res = await recordFeedback(
      {
        userId,
        mixKey: 'chill-vibes',
        mixTitle: 'Chill Vibes',
        isLiked: false,
        reason: 'too slow',
        customFeedback: 'More upbeat tracks',
      },
      { enabled: false }
    );
    assert.deepEqual(res, { ok: true });

    const exclusions = await getMixFeedbackExclusions(userId, { enabled: false });
    assert.deepEqual(exclusions.dislikedMixKeys, ['chill-vibes']);
    assert.deepEqual(exclusions.reasons, ['too slow']);
    assert.ok(exclusions.keywords.includes('slow'));
    assert.ok(exclusions.promptHints.includes('chill-vibes (too slow)'));

    // Re-rating the same mix as liked supersedes the earlier dislike.
    await recordFeedback(
      {
        userId,
        mixKey: 'chill-vibes',
        mixTitle: 'Chill Vibes',
        isLiked: true,
        reason: null,
      },
      { enabled: false }
    );
    const updated = await getMixFeedbackExclusions(userId, { enabled: false });
    assert.deepEqual(updated.dislikedMixKeys, []);
  });
});

test('real jsonStore writes and reads dtunes_mix_feedback via PostgREST with bearer token', async () => {
  await withTempStoreDir(async () => {
    const userId = '11111111-2222-4333-8444-555555555555';
    const remoteRows = [];
    const calls = [];
    const fakeFetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (options.method === 'POST' && url.includes('/rest/v1/dtunes_mix_feedback')) {
        const body = JSON.parse(options.body);
        const inserted = { id: remoteRows.length + 1, ...body };
        remoteRows.push(inserted);
        return { ok: true, status: 201, json: async () => [inserted] };
      }
      if ((!options.method || options.method === 'GET') && url.includes('/rest/v1/dtunes_mix_feedback')) {
        return { ok: true, status: 200, json: async () => remoteRows.slice().reverse() };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    const res = await recordFeedback(
      {
        userId,
        mixKey: 'daily-mix-1',
        mixTitle: 'Daily Mix 1',
        isLiked: false,
        reason: 'too much rap',
        customFeedback: 'Prefer indie',
      },
      { enabled: true, fetch: fakeFetch, accessToken: 'supabase-jwt-token' }
    );
    assert.deepEqual(res, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.method, 'POST');
    assert.match(calls[0].url, /\/rest\/v1\/dtunes_mix_feedback$/);
    assert.equal(calls[0].options.headers.authorization, 'Bearer supabase-jwt-token');

    const sentPayload = JSON.parse(calls[0].options.body);
    assert.equal(sentPayload.user_id, userId);
    assert.equal(sentPayload.mix_key, 'daily-mix-1');
    assert.equal(sentPayload.mix_title, 'Daily Mix 1');
    assert.equal(sentPayload.is_liked, false);
    assert.equal(sentPayload.reason, 'too much rap');
    assert.equal(sentPayload.custom_feedback, 'Prefer indie');

    const exclusions = await getMixFeedbackExclusions(userId, {
      enabled: true,
      fetch: fakeFetch,
      accessToken: 'supabase-jwt-token',
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].options.method, 'GET');
    assert.match(calls[1].url, /\/rest\/v1\/dtunes_mix_feedback\?/);
    assert.match(calls[1].url, new RegExp(`user_id=eq\\.${userId}`));
    assert.equal(calls[1].options.headers.authorization, 'Bearer supabase-jwt-token');
    assert.deepEqual(exclusions.dislikedMixKeys, ['daily-mix-1']);
    assert.ok(exclusions.keywords.includes('rap'));
  });
});

test('real jsonStore falls back to local JSON when Supabase rejects mix feedback under RLS', async () => {
  await withTempStoreDir(async () => {
    const userId = '22222222-3333-4444-8555-666666666666';
    const rlsDeniedFetch = async () => ({ ok: false, status: 403, json: async () => ({ message: 'RLS denied' }) });

    const res = await recordFeedback(
      {
        userId,
        mixKey: 'chill-vibes',
        mixTitle: 'Chill Vibes',
        isLiked: false,
        reason: 'too loud',
      },
      { enabled: true, fetch: rlsDeniedFetch, accessToken: 'expired-jwt' }
    );
    assert.deepEqual(res, { ok: true });

    const exclusions = await getMixFeedbackExclusions(userId, {
      enabled: true,
      fetch: rlsDeniedFetch,
      accessToken: 'expired-jwt',
    });
    assert.deepEqual(exclusions.dislikedMixKeys, ['chill-vibes']);
    assert.ok(exclusions.keywords.includes('loud'));
  });
});

test('default buildMixes loads real-store exclusions into legacy prompt, filters tracks, and preserves fallbacks', async () => {
  await withTempStoreDir(async () => {
    const userId = 'anon_default_mix_user';
    await recordFeedback(
      {
        userId,
        mixKey: 'daily-mix-2',
        mixTitle: 'Daily Mix 2',
        isLiked: false,
        reason: 'too much rap',
      },
      { enabled: false }
    );

    let capturedPrompt = '';
    const saavn = {
      searchSongs: async (query) => {
        if (/rap/i.test(query)) {
          return [makeSong(99, { title: 'Rap Anthem', artist: 'MC Loud' })];
        }
        return [makeSong(1, { title: query, artist: 'Indie Artist' })];
      },
    };

    const result = await buildMixes(
      { userId, limit: 15 },
      {
        enabled: false,
        saavn,
        callAI: async (prompt) => {
          capturedPrompt = prompt;
          return {
            playlists: [
              {
                categoryTitle: 'Evening Indie',
                title: 'Soft Glow',
                description: 'Warm tracks',
                styleIndex: 0,
                songs: [
                  { title: 'Rap Beat', artist: 'MC Loud' },
                  { title: 'Sunset Walk', artist: 'Indie Artist' },
                  { title: 'Ocean Breeze', artist: 'Indie Artist' },
                ],
              },
            ],
          };
        },
      }
    );

    assert.ok(capturedPrompt.includes('Disliked mixes to avoid'));
    assert.ok(capturedPrompt.includes('daily-mix-2 (too much rap)'));
    assert.equal(result.mixes.length, 1);
    assert.ok(result.mixes[0].songs.every((song) => !/rap/i.test(song.title)));
    assert.equal(result.mixes[0].songs.length, 2);

    // If avoided keywords would eliminate every hydrated song, fallback mixes are still preserved.
    const fallbackResult = await buildMixes(
      { userId, limit: 15 },
      {
        enabled: false,
        saavn: {
          searchSongs: async () => [makeSong(50, { title: 'Rap Only Track', artist: 'Rap Artist' })],
        },
        callAI: async () => null,
      }
    );
    assert.ok(fallbackResult.mixes.length > 0, 'fallback mixes must be preserved when filtering removes all playlists');
  });
});

test('ai-hub submitMixFeedback invalidates daily mix cache and attaches Supabase bearer token', async () => {
  const aiHubSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai-hub.js'), 'utf8');
  const env = createTestEnvironment();
  const fetchCalls = [];
  let generateCount = 0;

  env.window.songStore = {
    add: (song) => `song:${song.id}`,
    get: () => null,
    clear: () => {},
  };
  env.window.jiosaavnAPI = {
    searchSongs: async (query) => [{
      id: `id_${query.replace(/\W+/g, '_')}`,
      name: query,
      artist: 'Artist A',
      img: 'https://cdn.example.com/art.jpg',
      url: 'https://cdn.example.com/audio.mp4',
    }],
  };
  env.window.cloudLibrary = {
    session: {
      access_token: 'session-jwt-abc',
      user: { id: '33333333-4444-4555-8666-777777777777' },
    },
  };
  env.window.dverse = {
    getSession: async () => env.window.cloudLibrary.session,
  };
  env.window.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  env.window.ai = {
    generateCustomPlaylists: async () => {
      generateCount += 1;
      return [{
        categoryTitle: 'Golden Hour',
        title: `Golden Hour ${generateCount}`,
        description: 'Warm evening favourites',
        styleIndex: 0,
        songs: [
          { title: 'Song One', artist: 'Artist A' },
          { title: 'Song Two', artist: 'Artist B' },
        ],
      }];
    },
  };

  const context = vm.createContext({
    window: env.window,
    document: env.document,
    localStorage: env.localStorage,
    console: { warn: () => {}, log: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    JSON,
    Map,
    Date,
    Promise,
    Array,
    Object,
    String,
    Number,
    Math,
    RegExp,
    Error,
    FALLBACK_ART: 'assets/DTunes.svg',
    state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] },
    songStore: env.window.songStore,
    ui: {
      createCard: (song) => `<div class="scroll-card">${song.name}</div>`,
      showToast: () => {},
    },
    utils: { escapeHtml: (s) => String(s ?? '') },
    player: { playDirect: () => {} },
    jiosaavnAPI: env.window.jiosaavnAPI,
    cloudLibrary: env.window.cloudLibrary,
  });

  vm.runInContext(aiHubSource, context);

  await context.window.aiHome.renderAIHome(true);
  assert.equal(generateCount, 1);
  assert.ok(env.localStorage.getItem('dtunes_daily_mixes_cache_v1'), 'daily mix cache should be populated after render');

  // Extract rendered playlist id from the rendered markup.
  const html = env.document.getElementById('ai-hub-container').innerHTML;
  const match = html.match(/data-playlist-id="([^"]+)"/);
  assert.ok(match && match[1], 'rendered mix card must expose data-playlist-id');

  const ok = await context.window.aiHome.submitMixFeedback(match[1], {
    isLiked: false,
    reason: 'too slow',
    customFeedback: 'More tempo',
  });
  assert.equal(ok, true);
  assert.equal(env.localStorage.getItem('dtunes_daily_mixes_cache_v1'), null, 'daily mix cache must be cleared after rating');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, '/api/music/feedback');
  assert.equal(fetchCalls[0].options.method, 'POST');
  assert.equal(fetchCalls[0].options.headers.Authorization, 'Bearer session-jwt-abc');

  // Next non-forced render must regenerate instead of returning stale in-memory playlists.
  await context.window.aiHome.renderAIHome(false);
  assert.equal(generateCount, 2, 'renderAIHome must regenerate after feedback clears in-memory cache state');
});
