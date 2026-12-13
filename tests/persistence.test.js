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

test('isRemoteTasteEnabled honors true/TRUE/1 and rejects false/0/empty/unset', () => {
  const prevFlag = process.env.DTUNES_REMOTE_TASTE;
  const prevVercel = process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    delete process.env.DTUNES_REMOTE_TASTE;
    assert.equal(store.isRemoteTasteEnabled(), false);

    for (const disabled of ['', '   ', '0', 'false', 'FALSE', ' False ']) {
      process.env.DTUNES_REMOTE_TASTE = disabled;
      assert.equal(store.isRemoteTasteEnabled(), false, `expected "${disabled}" to be disabled`);
    }

    for (const enabled of ['1', ' 1 ', 'true', 'TRUE', ' True ']) {
      process.env.DTUNES_REMOTE_TASTE = enabled;
      assert.equal(store.isRemoteTasteEnabled(), true, `expected "${enabled}" to be enabled`);
    }
  } finally {
    if (prevFlag === undefined) delete process.env.DTUNES_REMOTE_TASTE;
    else process.env.DTUNES_REMOTE_TASTE = prevFlag;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test('recordMixFeedback and getMixFeedback round-trip locally per user', async () => {
  const userA = `local-mix-user-a-${Date.now()}`;
  const userB = `local-mix-user-b-${Date.now()}`;

  await store.recordMixFeedback({
    userId: userA,
    mixKey: 'chill-vibes',
    mixTitle: 'Chill Vibes',
    isLiked: false,
    reason: 'too slow',
    customFeedback: 'more tempo',
    createdAt: '2026-11-18T10:00:00.000Z',
  }, { enabled: false });

  await store.recordMixFeedback({
    userId: userA,
    mixKey: 'daily-mix-1',
    mixTitle: 'Daily Mix 1',
    isLiked: true,
    reason: 'great flow',
    createdAt: '2026-11-18T11:00:00.000Z',
  }, { enabled: false });

  await store.recordMixFeedback({
    userId: userB,
    mixKey: 'mood',
    mixTitle: 'Mood Mix',
    isLiked: false,
    reason: 'other user',
    createdAt: '2026-11-18T12:00:00.000Z',
  }, { enabled: false });

  const rowsA = await store.getMixFeedback(userA, { limit: 10 }, { enabled: false });
  assert.equal(rowsA.length, 2);
  assert.equal(rowsA[0].mix_key, 'daily-mix-1');
  assert.equal(rowsA[0].is_liked, true);
  assert.equal(rowsA[1].mix_key, 'chill-vibes');
  assert.equal(rowsA[1].is_liked, false);
  assert.equal(rowsA[1].custom_feedback, 'more tempo');

  const limitedA = await store.getMixFeedback(userA, { limit: 1 }, { enabled: false });
  assert.equal(limitedA.length, 1);
  assert.equal(limitedA[0].mix_key, 'daily-mix-1');

  const rowsB = await store.getMixFeedback(userB, { limit: 10 }, { enabled: false });
  assert.equal(rowsB.length, 1);
  assert.equal(rowsB[0].mix_key, 'mood');
});

test('recordMixFeedback and getMixFeedback use Supabase PostgREST with bearer token when enabled', async () => {
  const remoteRows = [];
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (options.method === 'POST' && url.includes('/rest/v1/dtunes_mix_feedback')) {
      const parsed = JSON.parse(options.body);
      const inserted = { id: remoteRows.length + 1, ...parsed };
      remoteRows.unshift(inserted);
      return jsonResponse([inserted], 201);
    }
    if (options.method === 'GET' && url.includes('/rest/v1/dtunes_mix_feedback')) {
      return jsonResponse(remoteRows, 200);
    }
    return jsonResponse([]);
  };

  const saved = await store.recordMixFeedback({
    userId: USER_ID,
    mixKey: 'chill-vibes',
    mixTitle: 'Chill Vibes',
    isLiked: false,
    reason: 'too sad',
    customFeedback: 'upbeat tracks',
  }, { enabled: true, fetch: fakeFetch, accessToken: 'user-jwt-token' });

  assert.equal(saved.mix_key, 'chill-vibes');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'POST');
  assert.match(calls[0].url, /\/rest\/v1\/dtunes_mix_feedback$/);
  assert.equal(calls[0].options.headers.authorization, 'Bearer user-jwt-token');

  const fetched = await store.getMixFeedback(
    USER_ID,
    { limit: 20 },
    { enabled: true, fetch: fakeFetch, accessToken: 'user-jwt-token' }
  );
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0].mix_key, 'chill-vibes');
  assert.equal(fetched[0].reason, 'too sad');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.method, 'GET');
  assert.match(calls[1].url, /\/rest\/v1\/dtunes_mix_feedback\?/);
  assert.match(calls[1].url, new RegExp(`user_id=eq\\.${USER_ID}`));
  assert.equal(calls[1].options.headers.authorization, 'Bearer user-jwt-token');
});

test('recordMixFeedback and getMixFeedback fall back to local store on remote failure or non-UUID user', async () => {
  const failingFetch = async () => {
    throw new Error('supabase unreachable');
  };
  const fallbackUser = `22222222-3333-4444-8555-${String(Date.now()).slice(-12).padStart(12, '0')}`;

  await store.recordMixFeedback({
    userId: fallbackUser,
    mixKey: 'workout',
    mixTitle: 'Workout',
    isLiked: false,
    reason: 'too repetitive',
  }, { enabled: true, fetch: failingFetch });

  const localRows = await store.getMixFeedback(fallbackUser, { limit: 10 }, { enabled: true, fetch: failingFetch });
  assert.equal(localRows.length, 1);
  assert.equal(localRows[0].mix_key, 'workout');
  assert.equal(localRows[0].reason, 'too repetitive');

  // Non-UUID user ID with DTUNES_REMOTE_TASTE=true (and no injected fetch) stays local
  const prevFlag = process.env.DTUNES_REMOTE_TASTE;
  const nonUuidUser = `anon-feedback-${Date.now()}`;
  try {
    process.env.DTUNES_REMOTE_TASTE = 'true';
    await store.recordMixFeedback({
      userId: nonUuidUser,
      mixKey: 'mood',
      isLiked: false,
      reason: 'not my vibe',
    });
    const rows = await store.getMixFeedback(nonUuidUser, { limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].mix_key, 'mood');
  } finally {
    if (prevFlag === undefined) delete process.env.DTUNES_REMOTE_TASTE;
    else process.env.DTUNES_REMOTE_TASTE = prevFlag;
  }
});
