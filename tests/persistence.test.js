const test = require('node:test');
const assert = require('node:assert/strict');
const store = require('../lib/jsonStore');

const USER_ID = '11111111-2222-4333-8444-555555555555';

function jsonResponse(rows, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => rows,
  };
}

function createFakeFetch(tables = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    for (const [table, rows] of Object.entries(tables)) {
      if (url.includes(`/rest/v1/${table}`)) {
        if (typeof rows === 'function') return rows();
        return jsonResponse(rows);
      }
    }
    return jsonResponse([]);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const HISTORY_ROW = {
  id: 42,
  user_id: USER_ID,
  track_id: 'track-1',
  played_at: '2026-11-17T10:00:00.000Z',
  started_at: '2026-11-17T09:56:10.000Z',
  ended_at: '2026-11-17T10:00:00.000Z',
  duration_ms: 230000,
  client: 'dtunes-web',
  context: { mood: 'happy', source: 'dtunes-web' },
  client_event_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  dtunes_tracks: {
    id: 'track-1',
    title: 'Song One',
    artist: 'Artist One',
    album: 'Album One',
    duration_ms: 240000,
    artwork_url: 'https://cdn.example.com/art-one.jpg',
    metadata: { language: 'Hindi', year: 2021 },
  },
};

const LIKE_ROW = {
  user_id: USER_ID,
  track_id: 'track-1',
  created_at: '2026-11-16T08:00:00.000Z',
  dtunes_tracks: {
    id: 'track-1',
    title: 'Song One',
    artist: 'Artist One',
    album: 'Album One',
    duration_ms: 240000,
    metadata: { language: 'Hindi', year: 2021 },
  },
};

const LIBRARY_ROW = {
  user_id: USER_ID,
  track_id: 'track-2',
  created_at: '2026-11-15T08:00:00.000Z',
  dtunes_tracks: {
    id: 'track-2',
    title: 'Song Two',
    artist: 'Artist Two',
    album: 'Album Two',
    duration_ms: 200000,
    metadata: { language: 'Tamil', year: 2019 },
  },
};

test('remote history, likes, and library hydrate into engine events', async () => {
  const fakeFetch = createFakeFetch({
    dtunes_history: [HISTORY_ROW],
    dtunes_likes: [LIKE_ROW],
    dtunes_library: [LIBRARY_ROW],
  });

  const events = await store.hydrateUserEvents(USER_ID, { enabled: true, fetch: fakeFetch });
  assert.equal(events.length, 3);
  assert.equal(fakeFetch.calls.length, 3);

  const play = events.find((event) => event.event_type === 'play_complete');
  assert.ok(play, 'a >90% play should map to play_complete');
  assert.equal(play.user_id, USER_ID);
  assert.equal(play.song.saavn_id, 'track-1');
  assert.equal(play.song.title, 'Song One');
  assert.equal(play.song.primary_artists, 'Artist One');
  assert.equal(play.song.album, 'Album One');
  assert.equal(play.song.language, 'Hindi');
  assert.equal(play.song.year, 2021);
  assert.equal(play.song.duration_seconds, 240);
  assert.equal(play.play_duration_seconds, 230);
  assert.ok(play.progress_ratio > 0.9 && play.progress_ratio <= 1);
  assert.equal(play.created_at, HISTORY_ROW.played_at);
  assert.equal(play.context.mood, 'happy');

  const like = events.find((event) => event.event_type === 'like');
  assert.ok(like);
  assert.equal(like.song.saavn_id, 'track-1');

  const saved = events.find((event) => event.event_type === 'playlist_add');
  assert.ok(saved);
  assert.equal(saved.song.saavn_id, 'track-2');
  assert.equal(saved.created_at, LIBRARY_ROW.created_at);

  // Events are replayed oldest-first so scoring is deterministic.
  assert.deepEqual(events.map((event) => event.created_at), [
    LIBRARY_ROW.created_at,
    LIKE_ROW.created_at,
    HISTORY_ROW.played_at,
  ]);

  const scores = await store.getUserSongScoresForUser(USER_ID, { enabled: true, fetch: fakeFetch });
  const trackOne = scores.find((row) => row.saavn_id === 'track-1');
  assert.ok(trackOne);
  assert.equal(trackOne.like_count, 1);
  assert.equal(trackOne.complete_count, 1);
  assert.ok(trackOne.score > 0);
});

test('remote hydration builds a taste profile from durable signals', async () => {
  const fakeFetch = createFakeFetch({
    dtunes_history: [HISTORY_ROW],
    dtunes_likes: [LIKE_ROW],
    dtunes_library: [LIBRARY_ROW],
  });

  const profile = await store.getTasteProfileForUser(USER_ID, { enabled: true, fetch: fakeFetch });

  assert.equal(profile.user_id, USER_ID);
  assert.ok(profile.language_scores_json.Hindi > 0);
  assert.ok(profile.language_scores_json.Tamil > 0);
  assert.ok(profile.artist_scores_json['Artist One'] > 0);
  assert.ok(profile.album_scores_json['Album One'] > 0);
  assert.ok(profile.decade_scores_json['2020s'] > 0);
  assert.ok(profile.decade_scores_json['2010s'] > 0);
  assert.ok(profile.mood_scores_json.happy > 0);
});

test('failed remote reads fall back to the local JSON store', async () => {
  const localProfile = store.getTasteProfile(USER_ID);
  const localScores = store.getUserSongScores(USER_ID);

  const networkFetch = async () => {
    throw new Error('network down');
  };
  const httpErrorFetch = async () => jsonResponse([], 503);

  const profile = await store.getTasteProfileForUser(USER_ID, { enabled: true, fetch: networkFetch });
  assert.deepEqual(profile, { ...localProfile, user_id: USER_ID });

  const snapshot = await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: httpErrorFetch });
  assert.deepEqual(snapshot.profile, { ...localProfile, user_id: USER_ID });
  assert.deepEqual(snapshot.userSongScores, localScores);
  assert.ok(Array.isArray(snapshot.recentEvents));
});

test('remote reads stay disabled unless the flag is on', async () => {
  let calls = 0;
  const fakeFetch = async () => {
    calls += 1;
    return jsonResponse([]);
  };

  const profile = await store.getTasteProfileForUser(USER_ID, { enabled: false, fetch: fakeFetch });
  assert.equal(calls, 0);
  assert.deepEqual(profile, { ...store.getTasteProfile(USER_ID), user_id: USER_ID });
  assert.equal(store.isRemoteTasteEnabled({ enabled: false }), false);
  assert.equal(store.isRemoteTasteEnabled({ enabled: true }), true);
});

const fs = require('node:fs');
const path = require('node:path');
const { rebuildTasteProfile } = require('../lib/recommendationEngine');
const { recordFeedback, clearResponseCache } = require('../lib/recommendationRoutes');
const { generateLegacyDailyMixes } = require('../lib/legacyDailyMixes');

const COVERED_HISTORY_COLUMNS = new Set([
  'user_id',
  'played_at',
  'track_id',
  'duration_ms',
  'context',
  'client',
  'client_event_id',
]);

test('regression: HISTORY_SELECT only selects covering-index columns and slim JSONB projections', async () => {
  const select = store.HISTORY_SELECT;
  const embeddedStart = select.indexOf('dtunes_tracks(');
  assert.ok(embeddedStart > 0, 'HISTORY_SELECT should embed dtunes_tracks');
  const topLevelCols = select
    .slice(0, embeddedStart)
    .split(',')
    .map((col) => col.trim())
    .filter(Boolean);

  assert.deepEqual(
    new Set(topLevelCols),
    COVERED_HISTORY_COLUMNS,
    'HISTORY_SELECT top-level columns must match dtunes_history_user_played_cover_idx exactly'
  );
  assert.ok(!topLevelCols.includes('id'), 'HISTORY_SELECT must omit uncovered id column');
  assert.ok(!topLevelCols.includes('started_at'), 'HISTORY_SELECT must omit uncovered started_at column');
  assert.ok(!topLevelCols.includes('ended_at'), 'HISTORY_SELECT must omit uncovered ended_at column');

  const trackProjection = select.slice(embeddedStart);
  assert.ok(!/[,(]metadata[,)]/.test(trackProjection), 'HISTORY_SELECT must not select raw metadata JSONB');
  assert.ok(trackProjection.includes('language:metadata->>language'));
  assert.ok(trackProjection.includes('year:metadata->>year'));
  assert.ok(trackProjection.includes('url:metadata->>url'));

  assert.ok(!/[,(]metadata[,)]/.test(store.INTERACTION_SELECT), 'INTERACTION_SELECT must not select raw metadata JSONB');
  assert.ok(store.INTERACTION_SELECT.includes('language:metadata->>language'));
  assert.ok(store.INTERACTION_SELECT.includes('year:metadata->>year'));
  assert.ok(store.INTERACTION_SELECT.includes('url:metadata->>url'));

  // Verify the actual PostgREST query URLs emitted by fetchRemoteTasteEvents.
  const fakeFetch = createFakeFetch({
    dtunes_history: [],
    dtunes_likes: [],
    dtunes_library: [],
  });
  await store.fetchRemoteTasteEvents(USER_ID, { enabled: true, fetch: fakeFetch });
  const historyCall = fakeFetch.calls.find((c) => c.url.includes('/rest/v1/dtunes_history'));
  assert.ok(historyCall);
  const historySelectParam = new URL(historyCall.url).searchParams.get('select');
  assert.equal(historySelectParam, store.HISTORY_SELECT);
});

test('slim projected PostgREST rows preserve language, year, decade, and playback url', async () => {
  const slimHistoryRow = {
    user_id: USER_ID,
    track_id: 'slim-1',
    played_at: '2026-11-18T10:00:00.000Z',
    duration_ms: 220000,
    client: 'dtunes-web',
    context: { mood: 'chill' },
    client_event_id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
    dtunes_tracks: {
      id: 'slim-1',
      title: 'Slim Track',
      artist: 'Slim Artist',
      album: 'Slim Album',
      duration_ms: 230000,
      artwork_url: 'https://cdn.example.com/slim.jpg',
      language: 'Punjabi',
      year: '2023',
      url: 'https://aac.example.com/slim.mp4',
    },
  };
  const fakeFetch = createFakeFetch({
    dtunes_history: [slimHistoryRow],
    dtunes_likes: [],
    dtunes_library: [],
  });

  const snapshot = await store.getRecommendationTasteData(
    USER_ID,
    { hours: 24 * 365 },
    { enabled: true, fetch: fakeFetch }
  );
  assert.equal(snapshot.userSongScores.length, 1);
  const song = snapshot.userSongScores[0].song;
  assert.equal(song.language, 'Punjabi');
  assert.equal(song.year, 2023);
  assert.equal(song.url, 'https://aac.example.com/slim.mp4');
  assert.equal(song.play_url, 'https://aac.example.com/slim.mp4');
  assert.ok(snapshot.profile.language_scores_json.Punjabi > 0);
  assert.ok(snapshot.profile.decade_scores_json['2020s'] > 0);
  assert.ok(snapshot.profile.mood_scores_json.chill > 0);
});

test('bounded time windows push down played_at=gte and created_at=gte filters to PostgREST', async () => {
  const fakeFetch = createFakeFetch({
    dtunes_history: [],
    dtunes_likes: [],
    dtunes_library: [],
  });

  await store.getRecentEventsForUser(USER_ID, 24, { enabled: true, fetch: fakeFetch });
  assert.equal(fakeFetch.calls.length, 3);
  const historyUrl = new URL(fakeFetch.calls.find((c) => c.url.includes('dtunes_history')).url);
  const likesUrl = new URL(fakeFetch.calls.find((c) => c.url.includes('dtunes_likes')).url);
  const libraryUrl = new URL(fakeFetch.calls.find((c) => c.url.includes('dtunes_library')).url);

  assert.match(historyUrl.searchParams.get('played_at') || '', /^gte\.\d{4}-\d{2}-\d{2}T/);
  assert.match(likesUrl.searchParams.get('created_at') || '', /^gte\.\d{4}-\d{2}-\d{2}T/);
  assert.match(libraryUrl.searchParams.get('created_at') || '', /^gte\.\d{4}-\d{2}-\d{2}T/);

  // Daily-mix tasteFromStore forwards a 30-day windowHours option to getRecommendationTasteData.
  let capturedOptions = null;
  await generateLegacyDailyMixes(
    { userId: USER_ID },
    {
      store: {
        getRecommendationTasteData: async (_id, opts) => {
          capturedOptions = opts;
          return { profile: {}, recentEvents: [], userSongScores: [] };
        },
      },
      callAI: async () => ({ playlists: [] }),
      saavn: {
        searchSongs: async () => [{ id: 'f1', title: 'T', artist: 'A', img: 'https://x/1.jpg', url: 'https://x/1.mp4', duration: 180 }],
      },
    }
  );
  assert.equal(capturedOptions.hours, 24 * 30);
  assert.equal(capturedOptions.windowHours, 24 * 30);
});

test('single-pass getRecommendationTasteData matches baseline deriveSongScores + rebuildTasteProfile', async () => {
  const now = Date.now();
  const iso = (hoursAgo) => new Date(now - hoursAgo * 3600 * 1000).toISOString();
  const historyRows = [
    {
      user_id: USER_ID,
      track_id: 't1',
      played_at: iso(1),
      duration_ms: 235000,
      client: 'dtunes-web',
      context: { mood: 'energetic' },
      client_event_id: 'ev-1',
      dtunes_tracks: { id: 't1', title: 'Track 1', artist: 'Arijit Singh, Pritam', album: 'Alb A', duration_ms: 240000, language: 'Hindi', year: '2022', url: 'https://x/1.mp4' },
    },
    {
      user_id: USER_ID,
      track_id: 't2',
      played_at: iso(3),
      duration_ms: 15000,
      client: 'dtunes-web',
      context: { skipped: true },
      client_event_id: 'ev-2',
      dtunes_tracks: { id: 't2', title: 'Track 2', artist: 'Artist B', album: 'Alb B', duration_ms: 200000, language: 'English', year: '2015', url: 'https://x/2.mp4' },
    },
    {
      user_id: USER_ID,
      track_id: 't1',
      played_at: iso(48),
      duration_ms: 240000,
      client: 'dtunes-android',
      context: { event_type: 'repeat', mood: 'energetic' },
      client_event_id: 'ev-3',
      dtunes_tracks: { id: 't1', title: 'Track 1', artist: 'Arijit Singh, Pritam', album: 'Alb A', duration_ms: 240000, language: 'Hindi', year: '2022', url: 'https://x/1.mp4' },
    },
  ];
  const likeRows = [
    {
      user_id: USER_ID,
      track_id: 't1',
      created_at: iso(2),
      dtunes_tracks: { id: 't1', title: 'Track 1', artist: 'Arijit Singh, Pritam', album: 'Alb A', duration_ms: 240000, language: 'Hindi', year: '2022', url: 'https://x/1.mp4' },
    },
  ];
  const libraryRows = [
    {
      user_id: USER_ID,
      track_id: 't3',
      created_at: iso(72),
      dtunes_tracks: { id: 't3', title: 'Track 3', artist: 'Shreya Ghoshal', album: 'Alb C', duration_ms: 190000, language: 'Tamil', year: null, url: 'https://x/3.mp4' },
    },
  ];

  const fakeFetch = createFakeFetch({
    dtunes_history: historyRows,
    dtunes_likes: likeRows,
    dtunes_library: libraryRows,
  });

  const events = await store.fetchRemoteTasteEvents(USER_ID, { enabled: true, fetch: fakeFetch });
  const expectedScores = store.deriveSongScores(events);
  const expectedProfile = { user_id: USER_ID, ...rebuildTasteProfile(events, expectedScores) };
  const snapshot = await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch });

  assert.deepEqual(snapshot.userSongScores, expectedScores);
  assert.deepEqual(snapshot.profile.language_scores_json, expectedProfile.language_scores_json);
  assert.deepEqual(snapshot.profile.artist_scores_json, expectedProfile.artist_scores_json);
  assert.deepEqual(snapshot.profile.album_scores_json, expectedProfile.album_scores_json);
  assert.deepEqual(snapshot.profile.decade_scores_json, expectedProfile.decade_scores_json);
  assert.deepEqual(snapshot.profile.mood_scores_json, expectedProfile.mood_scores_json);
  assert.equal(snapshot.profile.user_id, USER_ID);
  assert.equal(snapshot.recentEvents.length, 3, '3 events within last 24h');
});

test('per-user taste cache reuses snapshots within TTL, bypasses custom fetch by default, and invalidates on writes', async () => {
  store.clearTasteCache();
  const fakeFetch = createFakeFetch({
    dtunes_history: [HISTORY_ROW],
    dtunes_likes: [LIKE_ROW],
    dtunes_library: [LIBRARY_ROW],
  });

  // Custom fetch without useCache: true bypasses the cache.
  await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch });
  await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch });
  assert.equal(fakeFetch.calls.length, 6, 'custom fetch should bypass cache by default');

  // With useCache: true (or production global fetch), repeat calls make 0 extra PostgREST requests.
  fakeFetch.calls.length = 0;
  const first = await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch, useCache: true });
  assert.equal(fakeFetch.calls.length, 3);
  const second = await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch, useCache: true });
  assert.equal(fakeFetch.calls.length, 3, 'warm cache hit must make 0 additional PostgREST calls');
  assert.strictEqual(second, first);

  // Different window options use a separate cache key.
  await store.getRecommendationTasteData(USER_ID, { hours: 24 * 30, windowHours: 24 * 30 }, { enabled: true, fetch: fakeFetch, useCache: true });
  assert.equal(fakeFetch.calls.length, 6);

  // recordEvent immediately invalidates the user's cached entries.
  store.recordEvent({ userId: USER_ID, songSaavnId: 'track-1', eventType: 'like' });
  await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch, useCache: true });
  assert.equal(fakeFetch.calls.length, 9, 'recordEvent must invalidate cached taste immediately');

  // recordFeedback immediately invalidates the user's cached entries even for mix-only feedback.
  await recordFeedback({ userId: USER_ID, mixKey: 'daily-mix-1', isLiked: false, reason: 'too repetitive' });
  await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch, useCache: true });
  assert.equal(fakeFetch.calls.length, 12, 'recordFeedback must invalidate cached taste immediately');

  // TTL expiry forces a refresh.
  store.clearTasteCache();
  fakeFetch.calls.length = 0;
  await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch, useCache: true, cacheTtlMs: 15 });
  assert.equal(fakeFetch.calls.length, 3);
  await new Promise((resolve) => setTimeout(resolve, 25));
  await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fakeFetch, useCache: true, cacheTtlMs: 15 });
  assert.equal(fakeFetch.calls.length, 6, 'expired entry must re-fetch from PostgREST');

  store.clearTasteCache();
  clearResponseCache();
});

test('migration 008 idempotently drops redundant dtunes_history_user_played_idx', () => {
  const migrationPath = path.join(__dirname, '..', 'db', 'migrations', '008_drop_redundant_history_index.sql');
  assert.ok(fs.existsSync(migrationPath), '008_drop_redundant_history_index.sql must exist');
  const sql = fs.readFileSync(migrationPath, 'utf8').toLowerCase();
  assert.ok(
    sql.includes('drop index if exists public.dtunes_history_user_played_idx'),
    'migration must idempotently drop public.dtunes_history_user_played_idx'
  );
});

test('GET /api/music/recommendations uses responseCache and shared tasteCache on warm repeats', async () => {
  store.clearTasteCache();
  clearResponseCache();

  const serverHandler = require('../server');
  const originalFetch = globalThis.fetch;
  const originalRemoteFlag = process.env.DTUNES_REMOTE_TASTE;
  const postgrestCalls = [];

  const testToken = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0yMjIyLTQzMzMtODQ0NC01NTU1NTU1NTU1NTUifQ.sig-cache-test';
  process.env.DTUNES_REMOTE_TASTE = '1';
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.includes('/auth/v1/user')) {
      return jsonResponse({ id: USER_ID });
    }
    if (href.includes('/rest/v1/dtunes_history')) {
      postgrestCalls.push(href);
      return jsonResponse([HISTORY_ROW]);
    }
    if (href.includes('/rest/v1/dtunes_likes')) {
      postgrestCalls.push(href);
      return jsonResponse([LIKE_ROW]);
    }
    if (href.includes('/rest/v1/dtunes_library')) {
      postgrestCalls.push(href);
      return jsonResponse([LIBRARY_ROW]);
    }
    // Stub JioSaavn / external HTTP calls so the test stays fully offline.
    return jsonResponse({ data: { results: [] }, results: [] });
  };

  function invokeGet(urlPath) {
    return new Promise((resolve, reject) => {
      const req = {
        method: 'GET',
        url: urlPath,
        headers: { host: 'localhost', authorization: `Bearer ${testToken}` },
      };
      let statusCode = 200;
      let bodyText = '';
      const res = {
        setHeader() {},
        writeHead(code) { statusCode = code; },
        end(chunk = '') {
          bodyText += String(chunk);
          resolve({ statusCode, body: JSON.parse(bodyText || '{}') });
        },
      };
      Promise.resolve(serverHandler(req, res)).catch(reject);
    });
  }

  try {
    const first = await invokeGet(`/api/music/recommendations?userId=${USER_ID}&limit=15`);
    assert.equal(first.statusCode, 200);
    assert.ok(Array.isArray(first.body.songs));
    assert.equal(postgrestCalls.length, 3, 'cold GET should hydrate once via 3 PostgREST calls');

    // Exact repeat hits responseCache (0 additional PostgREST calls).
    const second = await invokeGet(`/api/music/recommendations?userId=${USER_ID}&limit=15`);
    assert.equal(second.statusCode, 200);
    assert.deepEqual(second.body, first.body);
    assert.equal(postgrestCalls.length, 3, 'warm repeat GET must make 0 additional PostgREST calls');

    // Different query params miss responseCache but still hit shared per-user tasteCache (0 additional PostgREST calls).
    const third = await invokeGet(`/api/music/recommendations?userId=${USER_ID}&limit=20&type=discovery`);
    assert.equal(third.statusCode, 200);
    assert.equal(postgrestCalls.length, 3, 'different GET params within TTL must reuse shared tasteCache');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalRemoteFlag === undefined) delete process.env.DTUNES_REMOTE_TASTE;
    else process.env.DTUNES_REMOTE_TASTE = originalRemoteFlag;
    store.clearTasteCache();
    clearResponseCache();
  }
});


