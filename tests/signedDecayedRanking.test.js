'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const {
  DEFAULT_WEIGHTS,
  calculateEventScore,
  calculateDecayFactor,
  normalizeMap,
  rebuildTasteProfile,
  scoreCandidate,
  getRecommendations,
} = require('../lib/recommendationEngine');
const store = require('../lib/jsonStore');
const { validateFeedbackBody } = require('../lib/apiSecurity');
const { topKeys } = require('../lib/recommendationRoutes');
const serverHandler = require('../server');

function makeSong(id, overrides = {}) {
  return {
    id,
    saavn_id: id,
    title: `Track ${id}`,
    name: `Track ${id}`,
    primary_artists: `Artist ${id}`,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    language: 'Hindi',
    year: 2020,
    popularity: 20,
    duration_seconds: 200,
    ...overrides,
  };
}

function invokeServer(method, reqPath, bodyObj = null) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = reqPath;
    req.headers = { host: 'localhost:3000', 'content-type': 'application/json' };
    if (bodyObj !== null) req.body = bodyObj;

    let statusCode = 200;
    let headers = {};
    const res = {
      writeHead(status, hdrs = {}) {
        statusCode = status;
        headers = hdrs;
      },
      end(payload) {
        const text = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload || '');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({ status: statusCode, headers, text, json });
      },
    };

    Promise.resolve(serverHandler(req, res)).catch(reject);
  });
}

test('normalizeMap preserves signed affinity in [-1, 1] using max absolute value', () => {
  const normalized = normalizeMap({ 'Artist A': 10, 'Artist B': -50 });
  assert.equal(normalized['Artist A'], 0.2);
  assert.equal(normalized['Artist B'], -1);

  assert.deepEqual(normalizeMap({ Zero: 0 }), {});
  assert.deepEqual(normalizeMap({}), {});
  assert.deepEqual(normalizeMap(null), {});
  assert.deepEqual(normalizeMap({ Good: 20, Bad: Number.NaN }), { Good: 1 });
});

test('calculateEventScore supports dislike and undislike symmetrically', () => {
  const dislikeScore = calculateEventScore({ eventType: 'dislike' });
  const undislikeScore = calculateEventScore({ eventType: 'undislike' });
  assert.ok(dislikeScore < 0, `expected negative dislike score, got ${dislikeScore}`);
  assert.equal(dislikeScore + undislikeScore, 0);
  assert.equal(DEFAULT_WEIGHTS.eventScores.dislike, dislikeScore);
  assert.equal(DEFAULT_WEIGHTS.eventScores.undislike, undislikeScore);
});

test('scoreCandidate applies strictly negative deltas for negative artist, album, and language profiles', () => {
  const song = makeSong('c1', { primary_artists: 'Artist B', album: 'Bad Album', language: 'Punjabi', year: 2020 });
  const baseCtx = {
    profile: { artist_scores_json: {}, language_scores_json: {}, album_scores_json: {}, decade_scores_json: {}, mood_scores_json: {} },
    userSongScores: new Map(),
    recentSongIds: new Set(),
    excludeRecentlyPlayed: true,
    playlistType: 'for-you',
    currentHour: 15,
  };

  const neutral = scoreCandidate(song, baseCtx);
  const negArtist = scoreCandidate(song, { ...baseCtx, profile: { ...baseCtx.profile, artist_scores_json: { 'Artist A': 10, 'Artist B': -50 } } });
  const negAlbum = scoreCandidate(song, { ...baseCtx, profile: { ...baseCtx.profile, album_scores_json: { 'Bad Album': -30 } } });
  const negLanguage = scoreCandidate(song, { ...baseCtx, profile: { ...baseCtx.profile, language_scores_json: { Punjabi: -25 } } });

  assert.ok(negArtist.recommendationScore < neutral.recommendationScore, 'negative artist should score below neutral');
  assert.ok(negAlbum.recommendationScore < neutral.recommendationScore, 'negative album should score below neutral');
  assert.ok(negLanguage.recommendationScore < neutral.recommendationScore, 'negative language should score below neutral');
  assert.ok(Number.isFinite(negArtist.recommendationScore));
  assert.ok(Number.isFinite(negAlbum.recommendationScore));
  assert.ok(Number.isFinite(negLanguage.recommendationScore));
});

test('scoreCandidate applies strictly positive deltas for matching decade_scores_json and mood_scores_json', () => {
  const songWithMood = makeSong('m1', { title: 'Evening Breeze', year: 2015, mood: 'chill' });
  const songByTitleMood = makeSong('m2', { title: 'Midnight Chill Acoustic', year: 2015 });
  const baseCtx = {
    profile: { artist_scores_json: {}, language_scores_json: {}, album_scores_json: {}, decade_scores_json: {}, mood_scores_json: {} },
    userSongScores: new Map(),
    recentSongIds: new Set(),
    excludeRecentlyPlayed: true,
    playlistType: 'for-you',
    currentHour: 15,
  };

  const neutral = scoreCandidate(songWithMood, baseCtx);
  const decadeBoosted = scoreCandidate(songWithMood, {
    ...baseCtx,
    profile: { ...baseCtx.profile, decade_scores_json: { '2010s': 20 } },
  });
  const moodBoosted = scoreCandidate(songWithMood, {
    ...baseCtx,
    profile: { ...baseCtx.profile, mood_scores_json: { chill: 15 } },
  });
  const bothBoosted = scoreCandidate(songWithMood, {
    ...baseCtx,
    profile: { ...baseCtx.profile, decade_scores_json: { '2010s': 20 }, mood_scores_json: { chill: 15 } },
  });

  const neutralTitleMood = scoreCandidate(songByTitleMood, baseCtx);
  const inferredMoodBoosted = scoreCandidate(songByTitleMood, {
    ...baseCtx,
    profile: { ...baseCtx.profile, mood_scores_json: { chill: 15 } },
  });

  assert.ok(decadeBoosted.recommendationScore > neutral.recommendationScore, 'matching decade should increase score');
  assert.ok(moodBoosted.recommendationScore > neutral.recommendationScore, 'matching explicit mood should increase score');
  assert.ok(bothBoosted.recommendationScore > decadeBoosted.recommendationScore);
  assert.ok(bothBoosted.recommendationScore > moodBoosted.recommendationScore);
  assert.ok(inferredMoodBoosted.recommendationScore > neutralTitleMood.recommendationScore, 'matching keyword mood should increase score');
});

test('rebuildTasteProfile and deriveSongScores apply exponential half-life decay and default missing timestamps to 1.0', () => {
  const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
  const oneDayAgo = new Date(nowMs - 1 * 24 * 60 * 60 * 1000).toISOString();
  const halfYearAgo = new Date(nowMs - 180 * 24 * 60 * 60 * 1000).toISOString();

  assert.equal(calculateDecayFactor(undefined, { nowMs }), 1.0);
  assert.equal(calculateDecayFactor(null, { nowMs }), 1.0);
  assert.equal(calculateDecayFactor('invalid-date', { nowMs }), 1.0);
  assert.ok(calculateDecayFactor(oneDayAgo, { nowMs }) > calculateDecayFactor(halfYearAgo, { nowMs }));

  const events = [
    { event_type: 'like', created_at: oneDayAgo, song: makeSong('recent-1', { primary_artists: 'Recent Artist' }) },
    { event_type: 'like', created_at: halfYearAgo, song: makeSong('old-1', { primary_artists: 'Old Artist' }) },
    { event_type: 'like', song: makeSong('legacy-1', { primary_artists: 'Legacy Artist' }) },
  ];

  const profile = rebuildTasteProfile(events, [], { nowMs });
  assert.ok(profile.artist_scores_json['Recent Artist'] > profile.artist_scores_json['Old Artist']);
  assert.equal(profile.artist_scores_json['Legacy Artist'], DEFAULT_WEIGHTS.eventScores.like);

  const scores = store.deriveSongScores(events, { nowMs });
  const recentRow = scores.find((row) => row.saavn_id === 'recent-1');
  const oldRow = scores.find((row) => row.saavn_id === 'old-1');
  const legacyRow = scores.find((row) => row.saavn_id === 'legacy-1');
  assert.ok(recentRow.score > oldRow.score);
  assert.equal(legacyRow.score, DEFAULT_WEIGHTS.eventScores.like);
});

test('negative affinity stays bounded and preserves diversify minSongs floor', async () => {
  const pool = [
    ...Array.from({ length: 14 }, (_, i) => makeSong(`neg${i}`, { primary_artists: 'Skipped Artist', artist: 'Skipped Artist' })),
    ...Array.from({ length: 4 }, (_, i) => makeSong(`ok${i}`, { primary_artists: 'Fresh Artist', artist: 'Fresh Artist' })),
  ];
  const result = await getRecommendations('user-floor', { limit: 15, playlistType: 'for-you' }, {
    getTasteProfile: async () => ({ artist_scores_json: { 'Skipped Artist': -500 }, language_scores_json: {}, album_scores_json: {} }),
    getRecentEvents: async () => [],
    getUserSongScores: async () => [],
    getLocalCandidates: async () => pool,
    fetchExternalCandidates: async () => [],
  });

  assert.equal(result.length, 15);
  assert.ok(result.every((song) => Number.isFinite(song.recommendationScore)));
  // Fresh Artist tracks should rank ahead of Skipped Artist tracks.
  assert.ok(result.slice(0, 3).every((song) => song.primary_artists === 'Fresh Artist'));
});

test('dislike and undislike update store scores, local candidate suppression, and remote hydration', async () => {
  const userId = `dislike_test_${Date.now()}`;
  const songA = makeSong(`ds_${Date.now()}_a`, { title: 'Disliked Track', primary_artists: 'Disliked Star', album: 'Album D', year: 2023 });
  const songB = makeSong(`ds_${Date.now()}_b`, { title: 'Other Track', primary_artists: 'Disliked Star', album: 'Album D2', year: 2023 });
  const songC = makeSong(`ds_${Date.now()}_c`, { title: 'Neutral Track', primary_artists: 'Neutral Star', album: 'Album N', year: 2023 });

  store.upsertSong(songA);
  store.upsertSong(songB);
  store.upsertSong(songC);

  // Dislike songA via server POST /api/music/event
  const resDislike = await invokeServer('POST', '/api/music/event', {
    userId,
    songSaavnId: songA.saavn_id,
    song: songA,
    eventType: 'dislike',
    context: { source: 'manual' },
  });
  assert.equal(resDislike.status, 201);
  assert.equal(resDislike.json.event.event_type, 'dislike');

  const scoresAfterDislike = store.getUserSongScores(userId);
  const rowA = scoresAfterDislike.find((r) => r.saavn_id === songA.saavn_id);
  assert.equal(rowA.dislike_count, 1);
  assert.equal(rowA.is_disliked, true);
  assert.ok(rowA.score < 0);

  // Actively disliked track is excluded from getLocalCandidates
  const localAfterDislike = store.getLocalCandidates(userId, { limit: 100 });
  assert.equal(localAfterDislike.some((s) => s.saavn_id === songA.saavn_id), false);

  // Another track by the same artist ranks lower than a neutral artist
  const profileAfterDislike = store.getTasteProfile(userId);
  assert.ok(profileAfterDislike.artist_scores_json['Disliked Star'] < 0);
  assert.deepEqual(topKeys(profileAfterDislike.artist_scores_json, 3), []);

  const scoreOtherByDisliked = scoreCandidate(songB, { profile: profileAfterDislike, userSongScores: new Map(), recentSongIds: new Set(), currentHour: 15 });
  const scoreNeutral = scoreCandidate(songC, { profile: profileAfterDislike, userSongScores: new Map(), recentSongIds: new Set(), currentHour: 15 });
  assert.ok(scoreOtherByDisliked.recommendationScore < scoreNeutral.recommendationScore);

  // Undislike songA via server POST /api/music/event
  const resUndislike = await invokeServer('POST', '/api/music/event', {
    userId,
    songSaavnId: songA.saavn_id,
    song: songA,
    eventType: 'undislike',
    context: { source: 'manual' },
  });
  assert.equal(resUndislike.status, 201);
  assert.equal(resUndislike.json.event.event_type, 'undislike');

  const scoresAfterUndislike = store.getUserSongScores(userId);
  const rowAUndisliked = scoresAfterUndislike.find((r) => r.saavn_id === songA.saavn_id);
  assert.equal(rowAUndisliked.dislike_count, 0);
  assert.equal(rowAUndisliked.is_disliked, false);
  assert.equal(rowAUndisliked.score, 0);

  // Track is restored to getLocalCandidates
  const localAfterUndislike = store.getLocalCandidates(userId, { limit: 100 });
  assert.equal(localAfterUndislike.some((s) => s.saavn_id === songA.saavn_id), true);

  // Remote hydration from dtunes_history supports dislike and undislike
  const remoteUser = '11111111-2222-4333-8444-666666666666';
  const fakeFetch = async (url) => {
    if (url.includes('/rest/v1/dtunes_history')) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 1,
            user_id: remoteUser,
            track_id: 'rem-1',
            played_at: '2026-12-10T10:00:00.000Z',
            context: { event_type: 'dislike' },
            dtunes_tracks: { id: 'rem-1', title: 'Remote Disliked', artist: 'Remote Artist', album: 'Remote Album' },
          },
          {
            id: 2,
            user_id: remoteUser,
            track_id: 'rem-2',
            played_at: '2026-12-10T11:00:00.000Z',
            context: { event_type: 'dislike' },
            dtunes_tracks: { id: 'rem-2', title: 'Remote Restored', artist: 'Remote Artist 2', album: 'Remote Album 2' },
          },
          {
            id: 3,
            user_id: remoteUser,
            track_id: 'rem-2',
            played_at: '2026-12-11T11:00:00.000Z',
            context: { event_type: 'undislike' },
            dtunes_tracks: { id: 'rem-2', title: 'Remote Restored', artist: 'Remote Artist 2', album: 'Remote Album 2' },
          },
        ],
      };
    }
    return { ok: true, status: 200, json: async () => [] };
  };

  const remoteEvents = await store.hydrateUserEvents(remoteUser, { enabled: true, fetch: fakeFetch });
  assert.deepEqual(remoteEvents.map((e) => e.event_type), ['dislike', 'dislike', 'undislike']);

  const remoteScores = store.deriveSongScores(remoteEvents);
  const rem1 = remoteScores.find((r) => r.saavn_id === 'rem-1');
  const rem2 = remoteScores.find((r) => r.saavn_id === 'rem-2');
  assert.equal(rem1.is_disliked, true);
  assert.equal(rem1.dislike_count, 1);
  assert.equal(rem2.is_disliked, false);
  assert.equal(rem2.dislike_count, 0);
});

test('apiSecurity validateFeedbackBody allows dislike and undislike event types', () => {
  const dislike = validateFeedbackBody({ userId: 'u1', songId: 's1', eventType: 'dislike' });
  const undislike = validateFeedbackBody({ userId: 'u1', songId: 's1', eventType: 'undislike' });
  assert.equal(dislike.ok, true);
  assert.equal(dislike.value.eventType, 'dislike');
  assert.equal(undislike.ok, true);
  assert.equal(undislike.value.eventType, 'undislike');
});

test('player.dislikeSong posts dislike and undislike events to /api/music/event', async () => {
  const clientPath = path.join(__dirname, '..', 'src', 'js', 'recommendationClient.js');
  const playerPath = path.join(__dirname, '..', 'src', 'js', 'player.js');
  const clientSrc = fs.readFileSync(clientPath, 'utf8');
  const playerSrc = fs.readFileSync(playerPath, 'utf8');

  const fetchCalls = [];
  const lsMap = new Map([['dtunesAnonymousUserId', 'anon_player_test']]);
  const localStorage = {
    getItem(k) { return lsMap.has(String(k)) ? lsMap.get(String(k)) : null; },
    setItem(k, v) { lsMap.set(String(k), String(v)); },
    removeItem(k) { lsMap.delete(String(k)); },
  };
  const fetchImpl = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return { ok: true, status: 201, json: async () => ({ event: { id: fetchCalls.length } }) };
  };

  const sandboxWindow = {
    addEventListener() {},
  };
  const track = {
    id: 'track-dislike-1',
    name: 'Skip Me',
    artist: 'Noisy Artist',
    album: 'Noisy Album',
    language: 'Hindi',
    year: 2022,
    duration: 185,
  };
  const mockAudioEl = () => ({
    currentTime: 0,
    duration: 185,
    setAttribute() {},
    addEventListener() {},
    pause() {},
    play() { return Promise.resolve(); },
    load() {},
    classList: { contains: () => true, add() {}, remove() {}, toggle() {} },
  });
  function MockAudio() {
    return mockAudioEl();
  }
  const sandbox = {
    window: sandboxWindow,
    document: {
      addEventListener() {},
      getElementById: () => mockAudioEl(),
    },
    Audio: MockAudio,
    localStorage,
    fetch: fetchImpl,
    navigator: { onLine: true, userAgent: 'node-test' },
    console: { log() {}, warn() {}, error() {} },
    crypto: { randomUUID: () => 'uuid-dislike' },
    AbortSignal: global.AbortSignal,
    URLSearchParams: global.URLSearchParams,
    Date,
    JSON,
    Math,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    state: {
      currentTrack: track,
      queue: [track],
      userQueue: [],
      playHistory: [],
      likedIds: [],
      libraryIds: [],
      dislikedSongs: [],
    },
    songStore: {
      songs: new Map([[track.id, track]]),
      get: (id) => (id === track.id ? track : null),
    },
    ui: { showToast() {} },
    cloudLibrary: { setLiked() {}, setLibrary() {} },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(clientSrc, sandbox, { filename: clientPath });
  vm.runInContext(`${playerSrc}\n;globalThis.__player = player;`, sandbox, { filename: playerPath });

  // First call dislikes the song
  sandbox.__player.dislikeSong(track.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, '/api/music/event');
  assert.equal(fetchCalls[0].opts.method, 'POST');
  const firstBody = JSON.parse(fetchCalls[0].opts.body);
  assert.equal(firstBody.eventType, 'dislike');
  assert.equal(firstBody.songSaavnId, track.id);
  assert.equal(firstBody.userId, 'anon_player_test');

  // Second call undislikes the song
  sandbox.__player.dislikeSong(track.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(fetchCalls.length, 2);
  const secondBody = JSON.parse(fetchCalls[1].opts.body);
  assert.equal(secondBody.eventType, 'undislike');
  assert.equal(secondBody.songSaavnId, track.id);
  assert.equal(secondBody.userId, 'anon_player_test');
});

test('profile rebuild and candidate scoring stay fast at scale', () => {
  const nowMs = Date.now();
  const events = Array.from({ length: 1000 }, (_, i) => ({
    event_type: i % 10 === 0 ? 'dislike' : 'play_complete',
    progress_ratio: 0.95,
    created_at: new Date(nowMs - (i % 180) * 24 * 60 * 60 * 1000).toISOString(),
    context: { mood: i % 2 === 0 ? 'chill' : 'party' },
    song: makeSong(`perf-${i % 100}`, {
      primary_artists: `Artist ${i % 25}`,
      album: `Album ${i % 40}`,
      year: 1995 + (i % 30),
    }),
  }));
  const candidates = Array.from({ length: 500 }, (_, i) => makeSong(`cand-${i}`, {
    primary_artists: `Artist ${i % 25}`,
    album: `Album ${i % 40}`,
    year: 1995 + (i % 30),
    mood: i % 2 === 0 ? 'chill' : 'party',
  }));

  const start = performance.now();
  const profile = rebuildTasteProfile(events, [], { nowMs });
  const ctx = {
    profile,
    normalizedArtistScores: normalizeMap(profile.artist_scores_json),
    normalizedLanguageScores: normalizeMap(profile.language_scores_json),
    normalizedAlbumScores: normalizeMap(profile.album_scores_json),
    normalizedDecadeScores: normalizeMap(profile.decade_scores_json),
    normalizedMoodScores: normalizeMap(profile.mood_scores_json),
    userSongScores: new Map(),
    recentSongIds: new Set(),
    currentHour: 15,
  };
  const scored = candidates.map((song) => scoreCandidate(song, ctx));
  const elapsedMs = performance.now() - start;

  assert.equal(scored.length, 500);
  assert.ok(elapsedMs < 200, `expected <200ms for 1000 events + 500 candidates, got ${elapsedMs.toFixed(2)}ms`);
});
