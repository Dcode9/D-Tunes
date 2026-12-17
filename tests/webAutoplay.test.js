const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { clampLimit, applyExclusions, serializeApiSong, withDualAliases, normalizeSongKey } = require('../lib/recommendationHelpers');
const { parseJsonSafe } = require('../lib/aiClient');
const { buildAutoplay, buildRecommendations, buildMixes } = require('../lib/recommendationRoutes');

function makeSong(index) {
  return {
    saavn_id: `s${index}`,
    id: `s${index}`,
    title: `Track ${index}`,
    name: `Track ${index}`,
    primary_artists: `Artist ${index}`,
    artist: `Artist ${index}`,
    album: `Album ${index}`,
    duration: 180 + index,
    url: `https://cdn.example.com/audio/${index}.mp3`,
    img: `https://cdn.example.com/art/${index}.jpg`,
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

function assertDualAliases(song) {
  assert.ok(song.id, 'id must be present');
  assert.equal(song.saavn_id, song.id);
  assert.equal(song.name, song.title);
  assert.equal(song.artist, song.primary_artists);
  assert.ok(typeof song.album === 'string');
  assert.ok(Number.isFinite(song.duration));
  assert.ok(song.url);
  assert.ok(song.img);
  assert.equal(song.artwork_url, song.img);
}

test('clampLimit enforces min/max and tolerates invalid input', () => {
  assert.equal(clampLimit(2, 8, 25), 8);
  assert.equal(clampLimit(99, 8, 25), 25);
  assert.equal(clampLimit('18', 8, 25), 18);
  assert.equal(clampLimit(undefined), 15);
  assert.equal(clampLimit(7, 15, 25), 15);
  assert.equal(clampLimit(30), 25);
});

test('normalizeSongKey strips brackets, casing, and punctuation', () => {
  assert.equal(normalizeSongKey({ title: 'Blinding Lights (Official Video)', primary_artists: 'The Weeknd' }), 'blinding lights::the weeknd');
  assert.equal(normalizeSongKey('Blinding Lights::The Weeknd'), 'blinding lights::the weeknd');
});

test('applyExclusions filters by id, normalized key, negative title, queue, and session history', () => {
  const songs = [
    { id: 'a1', title: 'Blinding Lights (Official Video)', primary_artists: 'The Weeknd' },
    { id: 'a2', title: 'Shape of You', primary_artists: 'Ed Sheeran' },
    { id: 'a3', title: 'Levitating', primary_artists: 'Dua Lipa' },
    { id: 'a4', title: 'Stay', primary_artists: 'The Kid LAROI' },
  ];

  const result = applyExclusions(songs, {
    ids: ['jiosaavn://a2'],
    keys: ['Blinding Lights::The Weeknd'],
    negativeTitles: ['levitating!'],
    currentQueueIds: ['a4'],
  });
  assert.equal(result.length, 0);

  assert.equal(applyExclusions(songs, { sessionHistory: [{ id: 'a3' }] }).length, 3);
  assert.equal(applyExclusions(songs, { sessionHistory: [{ title: 'Shape of You', artist: 'Ed Sheeran' }] }).length, 3);
  assert.equal(applyExclusions(songs, {}).length, 4);
});

test('withDualAliases exposes both web and Android-compatible keys and strips raw_metadata_json', () => {
  const input = {
    saavn_id: 'x1',
    name: 'Song',
    artist: 'Artist',
    artwork_url: 'https://cdn.example.com/art.jpg',
    play_url: 'https://cdn.example.com/audio.mp3',
    recommendationScore: 0.92,
    source: 'jiosaavn',
    raw_metadata_json: { id: 'x1', downloadUrl: [{ quality: '320kbps', url: 'https://cdn.example.com/audio.mp3' }] },
  };
  const aliased = withDualAliases(input);
  assert.equal(aliased.id, 'x1');
  assert.equal(aliased.saavn_id, 'x1');
  assert.equal(aliased.title, 'Song');
  assert.equal(aliased.name, 'Song');
  assert.equal(aliased.primary_artists, 'Artist');
  assert.equal(aliased.artist, 'Artist');
  assert.equal(aliased.img, 'https://cdn.example.com/art.jpg');
  assert.equal(aliased.artwork_url, 'https://cdn.example.com/art.jpg');
  assert.equal(aliased.url, 'https://cdn.example.com/audio.mp3');
  assert.equal(aliased.play_url, 'https://cdn.example.com/audio.mp3');
  assert.equal(aliased.recommendationScore, 0.92);
  assert.equal(aliased.source, 'jiosaavn');
  assert.equal(Object.prototype.hasOwnProperty.call(aliased, 'raw_metadata_json'), false);
  assert.ok(input.raw_metadata_json, 'must not mutate input song');

  // Tolerates null, undefined, and non-object inputs without throwing
  assert.equal(withDualAliases(null).id, '');
  assert.equal(withDualAliases(undefined).title, '');
  assert.equal(withDualAliases('invalid').artist, '');
});

test('serializeApiSong omits raw_metadata_json, preserves extra fields, and avoids extra allocations', () => {
  const withRaw = {
    saavn_id: 's1',
    title: 'Track 1',
    primary_artists: 'Artist 1',
    recommendationScore: 0.85,
    source: 'jiosaavn',
    raw_metadata_json: { huge: 'payload' },
  };
  const stripped = serializeApiSong(withRaw);
  assert.notEqual(stripped, withRaw);
  assert.equal(Object.prototype.hasOwnProperty.call(stripped, 'raw_metadata_json'), false);
  assert.equal(stripped.saavn_id, 's1');
  assert.equal(stripped.title, 'Track 1');
  assert.equal(stripped.recommendationScore, 0.85);
  assert.equal(stripped.source, 'jiosaavn');
  assert.deepEqual(withRaw.raw_metadata_json, { huge: 'payload' });

  // Returns original object reference when raw_metadata_json is already absent
  const clean = { saavn_id: 's2', title: 'Track 2', source: 'jiosaavn' };
  assert.equal(serializeApiSong(clean), clean);

  // Tolerates null, undefined, and non-object inputs without throwing
  assert.equal(serializeApiSong(null), null);
  assert.equal(serializeApiSong(undefined), undefined);
  assert.equal(serializeApiSong('not-an-object'), 'not-an-object');
  assert.equal(serializeApiSong(42), 42);
});

test('parseJsonSafe handles fenced and surrounded JSON without throwing', () => {
  assert.deepEqual(parseJsonSafe('```json\n{"songs":[]}\n```'), { songs: [] });
  assert.deepEqual(parseJsonSafe('Here you go: {"songs":[{"title":"A"}]} hope this helps'), { songs: [{ title: 'A' }] });
  assert.equal(parseJsonSafe('not json'), null);
});

test('buildAutoplay backfills to the requested limit when AI returns null', async () => {
  const result = await buildAutoplay(
    {
      seedSongId: 'jiosaavn://seed-1',
      limit: 40,
      currentQueueIds: ['s1'],
      excludedSongIds: ['s2'],
      negativeTitles: ['Track 3'],
    },
    { saavn: createFakeSaavn(), callAI: async () => null }
  );

  assert.equal(result.songs.length, 25);
  assert.equal(new Set(result.songs.map((song) => song.id)).size, result.songs.length);
  assert.ok(result.songs.every((song) => song.id !== 's1' && song.id !== 's2' && song.id !== 'seed-1'));
  assert.ok(result.songs.every((song) => song.title !== 'Track 3'));
  result.songs.forEach(assertDualAliases);
});

test('buildRecommendations suppresses dislikes and meets the 15-song minimum', async () => {
  const result = await buildRecommendations(
    { limit: 2, dislikedSongIds: ['s1', 's2'], negativeTitles: ['Track 3'] },
    {
      saavn: createFakeSaavn(),
      getRecommendations: async (_userId, options) => LIBRARY.slice(0, options.limit),
      store: {},
    }
  );

  assert.equal(result.songs.length, 15);
  assert.ok(result.songs.every((song) => !['s1', 's2', 's3'].includes(song.id)));
  result.songs.forEach(assertDualAliases);
});

test('buildMixes falls back to the legacy daily mixes when AI returns null', async () => {
  const result = await buildMixes(
    { limit: 15, currentQueueIds: ['s1'], negativeTitles: ['Track 2'] },
    {
      saavn: createFakeSaavn(),
      callAI: async () => null,
      getRecommendations: async (_userId, options) => LIBRARY.slice(0, options.limit),
      store: {},
    }
  );

  assert.equal(result.mixes.length, 4);
  assert.deepEqual(result.mixes.map((mix) => mix.key), ['daily-mix-1', 'daily-mix-2', 'daily-mix-3', 'daily-mix-4']);
  for (const mix of result.mixes) {
    assert.equal(mix.songs.length, 5);
    assert.ok(!/diwali|festival|festive|holiday|seasonal/i.test(`${mix.title} ${mix.description}`));
    mix.songs.forEach(assertDualAliases);
  }
});

test('buildMixes drops festive AI mixes and hydrates the legacy fallbacks instead', async () => {
  const result = await buildMixes(
    { limit: 15 },
    {
      saavn: createFakeSaavn(),
      callAI: async () => ({
        playlists: [{ categoryTitle: 'Diwali Special', title: 'Festive Lights', description: 'Celebration', styleIndex: 0, songs: [] }],
      }),
      getRecommendations: async (_userId, options) => LIBRARY.slice(0, options.limit),
      store: {},
    }
  );

  assert.deepEqual(result.mixes.map((mix) => mix.key), ['daily-mix-1', 'daily-mix-2', 'daily-mix-3', 'daily-mix-4']);
  assert.ok(result.mixes.every((mix) => mix.songs.length === 5));
  assert.ok(result.mixes.every((mix) => !/diwali|festive|festival/i.test(`${mix.categoryTitle} ${mix.title} ${mix.description}`)));
});

function extractMethodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `Could not find ${signature}`);
  const braceStart = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(braceStart, i + 1);
    }
  }
  throw new Error(`Unbalanced braces for ${signature}`);
}

test('ai-hub autoplayNextIntelligentTracks sends language and sessionHistory and filters client fallbacks', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai-hub.js'), 'utf8');
  const body = extractMethodBody(source, 'homeView.autoplayNextIntelligentTracks = async () =>');

  let receivedPayload = null;
  const state = {
    currentTrack: makeSong(1),
    queue: [makeSong(1), makeSong(2)],
    dislikedSongs: [{ id: 's3', name: 'Track 3', artist: 'Artist 3' }],
    playHistory: [makeSong(1), makeSong(4)],
  };
  const fallbackSongs = [
    makeSong(2), // already in queue
    makeSong(3), // disliked
    makeSong(4), // in playHistory
    makeSong(5), // valid new track
    makeSong(6), // valid new track
  ];

  const context = vm.createContext({
    state,
    window: {
      ai: {
        fetchServerAutoplay: async (payload) => {
          receivedPayload = payload;
          return [];
        },
      },
      jiosaavnAPI: {
        searchSongs: async () => fallbackSongs,
      },
      ui: { showToast: () => {}, renderQueue: () => {} },
    },
    jiosaavnAPI: {
      searchSongs: async () => fallbackSongs,
    },
    ui: { showToast: () => {}, renderQueue: () => {} },
    hydrateApiSongs: async (songs) => songs,
    document: {
      getElementById: (id) => (id === 'preferred-language-select' ? { value: 'Hindi' } : null),
    },
    localStorage: {
      getItem: () => 'Punjabi',
    },
    console,
  });

  const fn = vm.runInContext(`(async () => ${body})`, context);
  const ok = await fn();

  assert.equal(ok, true);
  assert.equal(receivedPayload.language, 'Hindi');
  assert.equal(receivedPayload.sessionHistory.length, 2);
  assert.equal(receivedPayload.sessionHistory[0].id, 's1');
  assert.equal(receivedPayload.sessionHistory[1].id, 's4');
  assert.deepEqual(state.queue.map((song) => song.id), ['s1', 's2', 's5', 's6']);
});

test('player triggerQueueAutoplay sends language and sessionHistory and filters client fallbacks', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'player.js'), 'utf8');
  const body = extractMethodBody(source, 'triggerQueueAutoplay: async (count = 8) =>');

  let receivedPayload = null;
  const state = {
    currentTrack: makeSong(1),
    queue: [makeSong(1), makeSong(2)],
    dislikedSongs: [{ id: 's3', name: 'Track 3', artist: 'Artist 3' }],
    playHistory: [makeSong(1), makeSong(4)],
  };
  const fallbackSongs = [
    makeSong(2), // already in queue
    makeSong(3), // disliked
    makeSong(4), // in playHistory
    makeSong(7), // valid new track
    makeSong(8), // valid new track
  ];

  const context = vm.createContext({
    state,
    FALLBACK_ART: 'fallback.svg',
    window: {
      ai: {
        fetchServerAutoplay: async (payload) => {
          receivedPayload = payload;
          return [];
        },
      },
      jiosaavnAPI: {
        searchSongs: async () => fallbackSongs,
      },
      ui: { showToast: () => {}, renderQueue: () => {} },
    },
    jiosaavnAPI: {
      searchSongs: async () => fallbackSongs,
    },
    ui: { showToast: () => {}, renderQueue: () => {} },
    primeNextTrack: () => {},
    persist: { save: () => {} },
    document: {
      getElementById: () => null,
    },
    localStorage: {
      getItem: (key) => (key === 'preferredLanguage' ? 'Tamil' : null),
    },
    console,
  });

  const fn = vm.runInContext(`(async (count = 8) => ${body})`, context);
  const ok = await fn(8);

  assert.equal(ok, true);
  assert.equal(receivedPayload.language, 'Tamil');
  assert.equal(receivedPayload.sessionHistory.length, 2);
  assert.equal(receivedPayload.sessionHistory[0].id, 's1');
  assert.equal(receivedPayload.sessionHistory[1].id, 's4');
  assert.deepEqual(state.queue.map((song) => song.id), ['s1', 's2', 's7', 's8']);
});

test('callAI honors timeoutMs, retries, and retryDelayMs overrides while preserving defaults', async () => {
  const { callAI } = require('../lib/aiClient');
  const origFetch = global.fetch;

  try {
    // 1. Default behavior: 1 initial + 2 retries = 3 attempts
    let defaultAttempts = 0;
    global.fetch = async () => {
      defaultAttempts += 1;
      throw new Error('transient error');
    };
    const defaultRes = await callAI('test', 'sys', { retryDelayMs: 1 });
    assert.equal(defaultRes, null);
    assert.equal(defaultAttempts, 3, 'default RETRIES=2 must make 3 total attempts');

    // 2. Override retries: 0 and short timeoutMs
    let overrideAttempts = 0;
    global.fetch = async (_url, init) => {
      overrideAttempts += 1;
      return new Promise((_resolve, reject) => {
        const keepAlive = setTimeout(() => {}, 30000);
        if (init && init.signal) {
          init.signal.addEventListener('abort', () => {
            clearTimeout(keepAlive);
            const err = new Error('aborted');
            err.name = 'TimeoutError';
            reject(err);
          }, { once: true });
        }
      });
    };
    const startedAt = Date.now();
    const overrideRes = await callAI('test', 'sys', { timeoutMs: 80, retries: 0, retryDelayMs: 0 });
    const elapsedMs = Date.now() - startedAt;
    assert.equal(overrideRes, null);
    assert.equal(overrideAttempts, 1, 'retries: 0 must make exactly 1 attempt');
    assert.ok(elapsedMs < 500, `timeoutMs: 80 must abort quickly, took ${elapsedMs}ms`);
  } finally {
    global.fetch = origFetch;
  }
});

test('buildAutoplay passes per-route AI budget under 5000ms and completes fallback within 6000ms on stalled AI', async () => {
  const { callAI } = require('../lib/aiClient');
  let capturedOptions = null;
  let fetchCalls = 0;
  const origFetch = global.fetch;

  global.fetch = async (_url, init) => {
    fetchCalls += 1;
    return new Promise((_resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 30000);
      if (init && init.signal) {
        init.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          const err = new Error('The operation was aborted due to timeout');
          err.name = 'TimeoutError';
          reject(err);
        }, { once: true });
      }
    });
  };

  try {
    const startedAt = Date.now();
    const result = await buildAutoplay(
      { seedSongId: 'jiosaavn://seed-1', seedTitle: 'Seed Track', seedArtist: 'Seed Artist', limit: 8 },
      {
        saavn: createFakeSaavn(),
        callAI: (prompt, systemPrompt, options) => {
          capturedOptions = options;
          return callAI(prompt, systemPrompt, options);
        },
      }
    );
    const elapsedMs = Date.now() - startedAt;

    assert.ok(capturedOptions && capturedOptions.timeoutMs > 0 && capturedOptions.timeoutMs < 5000,
      `expected timeoutMs < 5000, got ${capturedOptions?.timeoutMs}`);
    assert.equal(capturedOptions.retries, 0, 'expected retries: 0 for Autoplay route');
    assert.equal(fetchCalls, 1, 'stalled AI must not be retried on Autoplay route');
    assert.ok(elapsedMs < 6000, `expected degraded autoplay fallback under 6000ms, took ${elapsedMs}ms`);
    assert.equal(result.songs.length, 8);
  } finally {
    global.fetch = origFetch;
  }
});

test('player and ai-hub skip generateQueueAutoplay when /api/music/autoplay aborts on timeout', async () => {
  // Verify ai.js records timeout for /api/music/autoplay
  const aiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai.js'), 'utf8');
  const aiWindow = {};
  const ls = new Map();
  const aiSandbox = {
    window: aiWindow,
    state: { dislikedSongs: [], playHistory: [], likedIds: [], artistPlayCounts: {}, queue: [] },
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: (k) => ls.delete(k),
    },
    navigator: { onLine: true },
    fetch: async () => {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    },
    console: { warn() {}, log() {}, error() {} },
    crypto: { randomUUID: () => 'test-uuid' },
    AbortController,
    setTimeout,
    clearTimeout,
    JSON,
    Math,
    Date,
  };
  aiSandbox.globalThis = aiSandbox;
  vm.createContext(aiSandbox);
  vm.runInContext(aiSource, aiSandbox, { filename: 'src/js/ai.js' });

  const serverSongs = await aiWindow.ai.fetchServerAutoplay({ seedTitle: 'Starboy', seedArtist: 'The Weeknd', limit: 8 });
  assert.equal(serverSongs, null);
  assert.equal(aiWindow.ai.didServerRequestTimeout('/api/music/autoplay'), true);

  // Verify player.js skips generateQueueAutoplay on server timeout
  let playerLlmCalls = 0;
  const playerSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'player.js'), 'utf8');
  const playerBody = extractMethodBody(playerSource, 'triggerQueueAutoplay: async (count = 8) =>');
  const playerContext = vm.createContext({
    state: { currentTrack: makeSong(1), queue: [makeSong(1)], dislikedSongs: [], playHistory: [] },
    FALLBACK_ART: 'fallback.svg',
    window: {
      ai: {
        fetchServerAutoplay: async () => null,
        didServerRequestTimeout: (p) => p === '/api/music/autoplay',
        generateQueueAutoplay: async () => { playerLlmCalls += 1; return [makeSong(9)]; },
      },
      jiosaavnAPI: { searchSongs: async () => [] },
      ui: { showToast: () => {}, renderQueue: () => {} },
    },
    jiosaavnAPI: { searchSongs: async () => [] },
    ui: { showToast: () => {}, renderQueue: () => {} },
    primeNextTrack: () => {},
    persist: { save: () => {} },
    document: { getElementById: () => null },
    localStorage: { getItem: () => null },
    console,
  });
  const playerFn = vm.runInContext(`(async (count = 8) => ${playerBody})`, playerContext);
  await playerFn(8);
  assert.equal(playerLlmCalls, 0, 'player.js must skip generateQueueAutoplay after server timeout');

  // Verify ai-hub.js skips generateQueueAutoplay on server timeout
  let hubLlmCalls = 0;
  const hubSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai-hub.js'), 'utf8');
  const hubBody = extractMethodBody(hubSource, 'homeView.autoplayNextIntelligentTracks = async () =>');
  const hubContext = vm.createContext({
    state: { currentTrack: makeSong(1), queue: [makeSong(1)], dislikedSongs: [], playHistory: [] },
    window: {
      ai: {
        fetchServerAutoplay: async () => null,
        didServerRequestTimeout: (p) => p === '/api/music/autoplay',
        generateQueueAutoplay: async () => { hubLlmCalls += 1; return [makeSong(9)]; },
      },
      jiosaavnAPI: { searchSongs: async () => [] },
      ui: { showToast: () => {}, renderQueue: () => {} },
    },
    jiosaavnAPI: { searchSongs: async () => [] },
    ui: { showToast: () => {}, renderQueue: () => {} },
    hydrateApiSongs: async (songs) => songs,
    document: { getElementById: () => null },
    localStorage: { getItem: () => null },
    console,
  });
  const hubFn = vm.runInContext(`(async () => ${hubBody})`, hubContext);
  await hubFn();
  assert.equal(hubLlmCalls, 0, 'ai-hub.js must skip generateQueueAutoplay after server timeout');
});

test('player triggerQueueAutoplay hydrates fallback tracks with bounded concurrency of 6 preserving order and exclusions', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'player.js'), 'utf8');
  const body = extractMethodBody(source, 'triggerQueueAutoplay: async (count = 8) =>');

  const unhydrated = [
    ...Array.from({ length: 10 }, (_, i) => ({ title: `Track ${i + 10}`, artist: `Artist ${i + 10}` })),
    { title: 'Track 12', artist: 'Artist 12' }, // duplicate
    { title: 'Track 3', artist: 'Artist 3' },   // disliked
  ];

  let inFlight = 0;
  let maxInFlight = 0;
  const state = {
    currentTrack: makeSong(1),
    queue: [makeSong(1)],
    dislikedSongs: [{ id: 's3', name: 'Track 3', artist: 'Artist 3' }],
    playHistory: [],
  };

  const context = vm.createContext({
    state,
    FALLBACK_ART: 'fallback.svg',
    window: {
      ai: {
        fetchServerAutoplay: async () => unhydrated,
      },
      aiHome: {
        searchTrackData: async (title) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          const match = String(title).match(/Track\s+(\d+)/);
          const idx = match ? Number(match[1]) : 99;
          // Stagger resolution so later items finish earlier
          await new Promise((r) => setTimeout(r, 40 - Math.min(idx, 19)));
          inFlight -= 1;
          return makeSong(idx);
        },
      },
      ui: { showToast: () => {}, renderQueue: () => {} },
    },
    jiosaavnAPI: { searchSongs: async () => [] },
    ui: { showToast: () => {}, renderQueue: () => {} },
    primeNextTrack: () => {},
    persist: { save: () => {} },
    document: { getElementById: () => null },
    localStorage: { getItem: () => null },
    console,
  });

  const fn = vm.runInContext(`(async (count = 8) => ${body})`, context);
  const ok = await fn(10);

  assert.equal(ok, true);
  assert.equal(maxInFlight, 6, `expected bounded concurrency of 6, got ${maxInFlight}`);
  assert.deepEqual(
    state.queue.map((s) => s.id),
    ['s1', ...Array.from({ length: 10 }, (_, i) => `s${i + 10}`)],
    'must preserve exact track order, deduplicate duplicates, and filter disliked tracks'
  );
});
