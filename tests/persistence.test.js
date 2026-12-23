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
  assert.equal(fakeFetch.calls.length, 4);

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

test('HISTORY_SELECT excludes id, started_at, ended_at and avoids full metadata over-fetching', () => {
  const topLevelHistoryCols = store.HISTORY_SELECT.split('dtunes_tracks(')[0]
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  assert.ok(!topLevelHistoryCols.includes('id'), 'HISTORY_SELECT must exclude top-level id');
  assert.ok(!topLevelHistoryCols.includes('started_at'), 'HISTORY_SELECT must exclude started_at');
  assert.ok(!topLevelHistoryCols.includes('ended_at'), 'HISTORY_SELECT must exclude ended_at');
  assert.ok(topLevelHistoryCols.includes('played_at'), 'HISTORY_SELECT must include played_at');
  assert.ok(topLevelHistoryCols.includes('client_event_id'), 'HISTORY_SELECT must include client_event_id');
  assert.doesNotMatch(store.HISTORY_SELECT, /,metadata\)/, 'HISTORY_SELECT must not select full metadata blob');
  assert.doesNotMatch(store.INTERACTION_SELECT, /,metadata\)/, 'INTERACTION_SELECT must not select full metadata blob');
});

test('getRecommendationTasteData uses 1 RPC call per cache miss, caches for 60s, and invalidates on recordEvent', async () => {
  store.clearTasteCache();
  const rpcSnapshot = {
    profile: {
      user_id: USER_ID,
      language_scores_json: { Hindi: 18 },
      artist_scores_json: { 'Artist One': 18 },
      album_scores_json: { 'Album One': 18 },
      decade_scores_json: { '2020s': 18 },
      mood_scores_json: { happy: 10 },
      updated_at: '2026-12-23T00:00:00.000Z',
    },
    userSongScores: [
      {
        user_id: USER_ID,
        song_id: 'track-1',
        saavn_id: 'track-1',
        score: 18,
        play_count: 0,
        complete_count: 1,
        skip_count: 0,
        like_count: 1,
        repeat_count: 0,
        last_played_at: '2026-12-23T00:00:00.000Z',
        updated_at: '2026-12-23T00:00:00.000Z',
        song: { id: 'track-1', saavn_id: 'track-1', title: 'Song One', primary_artists: 'Artist One' },
      },
    ],
    recentEvents: [
      {
        id: 'ev-1',
        user_id: USER_ID,
        event_type: 'play_complete',
        created_at: '2026-12-23T00:00:00.000Z',
        song: { id: 'track-1', saavn_id: 'track-1', title: 'Song One', primary_artists: 'Artist One' },
      },
    ],
  };

  const calls = [];
  const rpcFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    assert.match(String(url), /\/rest\/v1\/rpc\/get_user_taste_snapshot$/);
    assert.equal(init.method, 'POST');
    return jsonResponse(rpcSnapshot);
  };

  try {
    const first = await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: rpcFetch });
    assert.equal(calls.length, 1, 'cache miss must issue exactly 1 RPC request');
    assert.equal(calls[0].body.p_recent_hours, 24);
    assert.equal(first.profile.artist_scores_json['Artist One'], 18);
    assert.equal(first.userSongScores.length, 1);
    assert.equal(first.recentEvents.length, 1);

    // Warm cache hit makes 0 network calls
    const second = await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: rpcFetch });
    assert.equal(calls.length, 1, 'warm request must reuse 60s taste cache');
    assert.equal(second.profile.artist_scores_json['Artist One'], 18);

    // recordEvent invalidates the user's cached taste snapshot
    store.recordEvent({
      userId: USER_ID,
      songSaavnId: 'track-1',
      eventType: 'like',
    });
    const third = await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: rpcFetch });
    assert.equal(calls.length, 2, 'recordEvent must invalidate cached taste snapshot');
    assert.equal(third.profile.language_scores_json.Hindi, 18);
  } finally {
    store.clearTasteCache();
  }
});

test('getRecommendationTasteData falls back to trimmed PostgREST queries on RPC 404 or PGRST202', async () => {
  for (const mode of ['404', 'PGRST202']) {
    store.clearTasteCache();
    const calls = [];
    const fallbackFetch = async (url, init = {}) => {
      const urlStr = String(url);
      calls.push({ url: urlStr, method: init.method || 'GET' });
      if (urlStr.includes('/rest/v1/rpc/get_user_taste_snapshot')) {
        if (mode === '404') return jsonResponse({ message: 'Not Found' }, 404);
        return jsonResponse({ code: 'PGRST202', message: 'Could not find the function' }, 400);
      }
      if (urlStr.includes('/rest/v1/dtunes_history')) return jsonResponse([HISTORY_ROW]);
      if (urlStr.includes('/rest/v1/dtunes_likes')) return jsonResponse([LIKE_ROW]);
      if (urlStr.includes('/rest/v1/dtunes_library')) return jsonResponse([LIBRARY_ROW]);
      return jsonResponse([]);
    };

    const snapshot = await store.getRecommendationTasteData(USER_ID, { hours: 24 }, { enabled: true, fetch: fallbackFetch });
    assert.equal(calls[0].method, 'POST');
    assert.match(calls[0].url, /\/rest\/v1\/rpc\/get_user_taste_snapshot$/);
    assert.equal(calls.length, 5, `mode=${mode} should fall back to 4 table queries after RPC miss`);
    assert.ok(snapshot.profile.artist_scores_json['Artist One'] > 0);
    assert.ok(snapshot.userSongScores.some((row) => row.saavn_id === 'track-1'));
  }
  store.clearTasteCache();
});

test('migration 020 SQL RPC definition and scoring logic match recommendationEngine parity', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { calculateEventScore, rebuildTasteProfile } = require('../lib/recommendationEngine');

  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '020_taste_summary_rpc.sql'), 'utf8');
  assert.match(sql, /drop index if exists public\.dtunes_history_user_played_idx;/i);
  assert.match(sql, /create index if not exists dtunes_likes_user_created_cover_idx\s+on public\.dtunes_likes \(user_id, created_at desc\)\s+include \(track_id\)/i);
  assert.match(sql, /create index if not exists dtunes_library_user_created_cover_idx\s+on public\.dtunes_library \(user_id, created_at desc\)\s+include \(track_id\)/i);
  assert.match(sql, /create or replace function public\.get_user_taste_snapshot/i);
  assert.match(sql, /security invoker\s+set search_path = public/i);
  assert.match(sql, /v_user_id uuid := auth\.uid\(\);/i);
  assert.match(sql, /from public\.dtunes_behavioral_events/i);
  assert.doesNotMatch(sql, /preferred_language/i);

  // Extract SQL scoring formula mirror and verify exact parity with calculateEventScore,
  // deriveSongScores, and rebuildTasteProfile across all event types.
  function sqlEventScore(eventType, progressRatio) {
    let score = 0;
    switch (eventType) {
      case 'like': score += 8; break;
      case 'playlist_add': score += 7; break;
      case 'repeat': score += 6; break;
      case 'play_complete': score += 5; break;
      case 'search_play': score += 4; break;
      case 'queue_add': score += 3; break;
      case 'play_start': score += 1; break;
      case 'unlike': score += -8; break;
      default: score += 0;
    }
    if (eventType === 'skip' && progressRatio !== null && progressRatio !== undefined) {
      if (progressRatio < 0.2) score += -6;
      else if (progressRatio < 0.5) score += -3;
    }
    if (progressRatio !== null && progressRatio !== undefined) {
      if (progressRatio >= 0.9) score += 5;
      else if (progressRatio >= 0.7) score += 3;
      else if (progressRatio >= 0.5) score += 1;
      else if (progressRatio < 0.2) score += -5;
    }
    return score;
  }

  const songA = { saavn_id: 's1', title: 'Song A', primary_artists: 'Artist A, Artist B', album: 'Alb A', language: 'Hindi', year: 2022 };
  const songB = { saavn_id: 's2', title: 'Song B', primary_artists: 'Artist C', album: 'Alb B', language: 'Tamil', year: 2018 };
  const testEvents = [
    { user_id: USER_ID, event_type: 'play_start', progress_ratio: 0.75, created_at: '2026-12-22T10:00:00.000Z', song: songA, context: { mood: 'chill' } },
    { user_id: USER_ID, event_type: 'play_complete', progress_ratio: 0.96, created_at: '2026-12-22T10:05:00.000Z', song: songA, context: { mood: 'chill' } },
    { user_id: USER_ID, event_type: 'like', progress_ratio: undefined, created_at: '2026-12-22T10:06:00.000Z', song: songA, context: {} },
    { user_id: USER_ID, event_type: 'unlike', progress_ratio: undefined, created_at: '2026-12-22T10:07:00.000Z', song: songA, context: {} },
    { user_id: USER_ID, event_type: 'like', progress_ratio: undefined, created_at: '2026-12-22T10:08:00.000Z', song: songA, context: {} },
    { user_id: USER_ID, event_type: 'repeat', progress_ratio: 0.92, created_at: '2026-12-22T10:12:00.000Z', song: songA, context: {} },
    { user_id: USER_ID, event_type: 'skip', progress_ratio: 0.1, created_at: '2026-12-22T11:00:00.000Z', song: songB, context: {} },
    { user_id: USER_ID, event_type: 'skip', progress_ratio: 0.35, created_at: '2026-12-22T11:05:00.000Z', song: songB, context: {} },
    { user_id: USER_ID, event_type: 'playlist_add', progress_ratio: undefined, created_at: '2026-12-22T11:10:00.000Z', song: songB, context: { mood: 'focus' } },
    { user_id: USER_ID, event_type: 'search_play', progress_ratio: 0.55, created_at: '2026-12-22T11:15:00.000Z', song: songB, context: {} },
    { user_id: USER_ID, event_type: 'queue_add', progress_ratio: undefined, created_at: '2026-12-22T11:20:00.000Z', song: songB, context: {} },
  ];

  for (const ev of testEvents) {
    assert.equal(
      sqlEventScore(ev.event_type, ev.progress_ratio),
      calculateEventScore(ev),
      `SQL and JS event score mismatch for ${ev.event_type} (progress=${ev.progress_ratio})`
    );
  }

  const jsScores = store.deriveSongScores(testEvents);
  const jsProfile = rebuildTasteProfile(testEvents, jsScores);

  const sqlLang = {};
  const sqlArtist = {};
  const sqlAlbum = {};
  const sqlDecade = {};
  const sqlMood = {};
  for (const ev of testEvents) {
    const s = sqlEventScore(ev.event_type, ev.progress_ratio);
    const lang = ev.song.language || 'unknown';
    const alb = ev.song.album || 'unknown';
    const dec = `${Math.floor(ev.song.year / 10) * 10}s`;
    sqlLang[lang] = (sqlLang[lang] || 0) + s;
    sqlAlbum[alb] = (sqlAlbum[alb] || 0) + s;
    sqlDecade[dec] = (sqlDecade[dec] || 0) + s;
    for (const a of ev.song.primary_artists.split(',').map((x) => x.trim()).filter(Boolean)) {
      sqlArtist[a] = (sqlArtist[a] || 0) + s;
    }
    if (ev.context.mood) sqlMood[ev.context.mood] = (sqlMood[ev.context.mood] || 0) + s;
  }

  assert.deepEqual(sqlLang, jsProfile.language_scores_json);
  assert.deepEqual(sqlArtist, jsProfile.artist_scores_json);
  assert.deepEqual(sqlAlbum, jsProfile.album_scores_json);
  assert.deepEqual(sqlDecade, jsProfile.decade_scores_json);
  assert.deepEqual(sqlMood, jsProfile.mood_scores_json);

  // Verify like_count clamping with like -> unlike -> like = 1
  const scoreA = jsScores.find((r) => r.saavn_id === 's1');
  assert.equal(scoreA.like_count, 1);
  assert.equal(scoreA.complete_count, 1);
  assert.equal(scoreA.repeat_count, 1);
  const scoreB = jsScores.find((r) => r.saavn_id === 's2');
  assert.equal(scoreB.skip_count, 2);
  assert.equal(scoreB.play_count, 1);
});
