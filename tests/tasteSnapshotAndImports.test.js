'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const jsonStore = require('../lib/jsonStore');
const { tasteFromStoreData } = require('../lib/legacyDailyMixes');
const { buildMixes, clearResponseCache } = require('../lib/recommendationRoutes');

const ROOT = path.join(__dirname, '..');

test('migration 022 expands get_user_taste_snapshot as SECURITY INVOKER with bounded collection tables', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'db', 'migrations', '023_expand_taste_snapshot_rpc.sql'), 'utf8');
  assert.match(sql, /create or replace function public\.get_user_taste_snapshot/i);
  assert.match(sql, /security invoker/i);
  assert.doesNotMatch(sql, /security definer/i);
  assert.ok(sql.includes('public.dtunes_playlists'), 'must read dtunes_playlists');
  assert.ok(sql.includes('public.dtunes_playlist_items'), 'must read dtunes_playlist_items');
  assert.ok(sql.includes('public.dtunes_saved_albums'), 'must read dtunes_saved_albums');
  assert.ok(sql.includes('public.dtunes_followed_artists'), 'must read dtunes_followed_artists');
  assert.ok(sql.includes('v_playlist_tracks_per_playlist'), 'must cap tracks per playlist in SQL');
  assert.ok(sql.includes("'playlists'"), 'must return playlists summary array in JSONB payload');
});

test('getRecommendationTasteData returns playlists from expanded RPC snapshot', async () => {
  const userId = '22222222-3333-4444-8555-666666666666';
  jsonStore.clearTasteCache();

  const snapshot = await jsonStore.getRecommendationTasteData(
    userId,
    { hours: 24 },
    {
      enabled: true,
      url: 'https://example.supabase.co',
      key: 'anon-key',
      accessToken: 'jwt-token',
      fetch: async (url) => {
        assert.ok(String(url).includes('/rest/v1/rpc/get_user_taste_snapshot'));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            profile: {
              user_id: userId,
              artist_scores_json: { 'Arijit Singh': 16 },
              album_scores_json: { 'Aashiqui 2': 6 },
              language_scores_json: { hindi: 12 },
              decade_scores_json: { '2010s': 12 },
              mood_scores_json: {},
            },
            userSongScores: [],
            recentEvents: [],
            playlists: [
              { name: 'Spotify Favorites', count: 2, songs: [{ title: 'Tum Hi Ho', artist: 'Arijit Singh' }] },
            ],
          }),
        };
      },
    }
  );

  assert.equal(snapshot.profile.artist_scores_json['Arijit Singh'], 16);
  assert.equal(snapshot.profile.album_scores_json['Aashiqui 2'], 6);
  assert.equal(snapshot.playlists.length, 1);
  assert.equal(snapshot.playlists[0].name, 'Spotify Favorites');
  assert.equal(snapshot.playlists[0].songs[0].title, 'Tum Hi Ho');

  const dailyTaste = tasteFromStoreData(snapshot);
  assert.equal(dailyTaste.playlists.length, 1);
  assert.equal(dailyTaste.playlists[0].name, 'Spotify Favorites');
  assert.equal(dailyTaste.playlists[0].count, 2);
  assert.equal(dailyTaste.playlists[0].songs[0].artist, 'Arijit Singh');
});

test('getRecommendationTasteData PostgREST fallback hydrates playlist-only, saved-album, and followed-artist users', async () => {
  const userId = '33333333-4444-4555-8666-777777777777';
  jsonStore.clearTasteCache();

  const requestedTables = [];
  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes('/rest/v1/rpc/get_user_taste_snapshot')) {
      return { ok: false, status: 404, text: async () => 'PGRST202' };
    }
    const tableMatch = s.match(/\/rest\/v1\/([a-z0-9_]+)/);
    const table = tableMatch ? tableMatch[1] : 'unknown';
    requestedTables.push(table);

    if (table === 'dtunes_history') return { ok: true, status: 200, json: async () => [] };
    if (table === 'dtunes_likes') return { ok: true, status: 200, json: async () => [] };
    if (table === 'dtunes_library') return { ok: true, status: 200, json: async () => [] };
    if (table === 'dtunes_behavioral_events') return { ok: false, status: 500, json: async () => ({}) }; // guarded error
    if (table === 'dtunes_playlists') {
      return {
        ok: true,
        status: 200,
        json: async () => [{ id: 'pl-1', name: 'YT Music Liked', updated_at: '2026-12-29T10:00:00Z' }],
      };
    }
    if (table === 'dtunes_playlist_items') {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            playlist_id: 'pl-1',
            track_id: 'trk-1',
            position: 0,
            dtunes_tracks: {
              id: 'trk-1',
              title: 'Kesariya',
              artist: 'Arijit Singh',
              album: 'Brahmastra',
              duration_ms: 268000,
              metadata: { language: 'hindi', year: '2022' },
            },
          },
        ],
      };
    }
    if (table === 'dtunes_saved_albums') {
      return {
        ok: true,
        status: 200,
        json: async () => [{ album_id: 'alb-1', title: 'Random Access Memories', artist: 'Daft Punk', year: '2013' }],
      };
    }
    if (table === 'dtunes_followed_artists') {
      return {
        ok: true,
        status: 200,
        json: async () => [{ artist_id: 'art-1', name: 'Pritam' }],
      };
    }
    return { ok: true, status: 200, json: async () => [] };
  };

  const snapshot = await jsonStore.getRecommendationTasteData(
    userId,
    { hours: 24 },
    {
      enabled: true,
      url: 'https://example.supabase.co',
      key: 'anon-key',
      accessToken: 'jwt-token',
      fetch: fakeFetch,
    }
  );

  assert.ok(requestedTables.includes('dtunes_playlists'));
  assert.ok(requestedTables.includes('dtunes_playlist_items'));
  assert.ok(requestedTables.includes('dtunes_saved_albums'));
  assert.ok(requestedTables.includes('dtunes_followed_artists'));

  assert.ok(snapshot.profile.artist_scores_json['Arijit Singh'] > 0, 'playlist artist must be scored');
  assert.ok(snapshot.profile.artist_scores_json['Daft Punk'] > 0, 'saved album artist must be scored');
  assert.ok(snapshot.profile.artist_scores_json['Pritam'] > 0, 'followed artist must be scored');
  assert.ok(snapshot.profile.album_scores_json['Random Access Memories'] > 0, 'saved album must be scored');
  assert.ok(snapshot.profile.album_scores_json['Brahmastra'] > 0, 'playlist track album must be scored');
  assert.equal(snapshot.playlists.length, 1);
  assert.equal(snapshot.playlists[0].name, 'YT Music Liked');
  assert.equal(snapshot.playlists[0].songs[0].title, 'Kesariya');
});

test('buildMixes invalidates tasteCache and forwards bypassCache when forceRefresh is true', async () => {
  clearResponseCache();
  let invalidatedUserId = null;
  let capturedBypassCache = false;
  const userId = '44444444-5555-4666-8777-888888888888';

  const fakeStore = {
    invalidateTasteCache: (uid) => { invalidatedUserId = uid; },
    getRecommendationTasteData: async (_uid, _opts, deps = {}) => {
      capturedBypassCache = Boolean(deps.bypassCache);
      return {
        profile: {
          user_id: userId,
          artist_scores_json: { 'Arijit Singh': 20 },
          album_scores_json: {},
          language_scores_json: { hindi: 20 },
          decade_scores_json: {},
          mood_scores_json: {},
        },
        userSongScores: [],
        recentEvents: [],
        playlists: [{ name: 'Imported Mix', count: 1, songs: [{ title: 'Kesariya', artist: 'Arijit Singh' }] }],
      };
    },
    getLocalCandidates: () => [],
  };

  const fakeSaavn = {
    searchSongs: async () => [{
      saavn_id: 's1',
      id: 's1',
      title: 'Kesariya',
      name: 'Kesariya',
      primary_artists: 'Arijit Singh',
      artist: 'Arijit Singh',
      url: 'https://cdn.example.com/1.mp3',
      img: 'https://cdn.example.com/1.jpg',
      duration: 240,
    }],
    getTrending: async () => [],
    getArtistTopSongs: async () => [],
  };

  await buildMixes(
    { userId, type: 'your-mix', forceRefresh: true },
    {
      store: fakeStore,
      saavn: fakeSaavn,
      callAIWithMeta: async () => ({ data: null, ok: false, reason: 'test_skip' }),
      getRecommendations: async () => [{
        saavn_id: 's1',
        id: 's1',
        title: 'Kesariya',
        name: 'Kesariya',
        primary_artists: 'Arijit Singh',
        artist: 'Arijit Singh',
        url: 'https://cdn.example.com/1.mp3',
        img: 'https://cdn.example.com/1.jpg',
        duration: 240,
      }],
    }
  );

  assert.equal(invalidatedUserId, userId, 'must invalidate server tasteCache on forceRefresh');
  assert.equal(capturedBypassCache, true, 'must pass bypassCache: true to getRecommendationTasteData');
});

test('ai-hub invalidateDailyMixesForTasteChange clears local & cloud mix caches and passes forceRefresh to loadYourMix', async () => {
  const aiHubSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
  const storage = new Map([
    ['dtunes_daily_mixes_cache_v1', JSON.stringify({ dateKey: '2026-12-29', playlists: [{ title: 'Stale' }] })],
  ]);
  let cloudDeleted = false;
  let capturedFetchMixesOpts = null;

  const sandbox = {
    window: {
      location: { origin: 'https://tunes.d-verse.in', pathname: '/' },
      addEventListener: () => {},
      cloudLibrary: { session: { user: { id: 'user-123' } } },
      dverse: {
        supabase: {
          from: (table) => {
            assert.equal(table, 'dtunes_daily_mixes');
            return {
              delete: () => ({
                eq: () => ({
                  eq: () => {
                    cloudDeleted = true;
                    return Promise.resolve({ error: null });
                  },
                }),
              }),
            };
          },
        },
        onAuthStateChange: () => {},
      },
      ai: {
        fetchServerMixes: async (opts) => {
          capturedFetchMixesOpts = opts;
          return [{
            key: 'your-mix',
            title: 'Your Fresh Mix',
            songs: [
              { id: '1', name: 'Song 1', artist: 'Artist 1', url: 'https://c.saavncdn.com/1.mp3', img: 'https://c.saavncdn.com/1.jpg' },
              { id: '2', name: 'Song 2', artist: 'Artist 2', url: 'https://c.saavncdn.com/2.mp3', img: 'https://c.saavncdn.com/2.jpg' },
            ],
          }];
        },
      },
    },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { onLine: true, userAgent: 'Mozilla/5.0' },
    state: { queue: [], playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], playlists: {} },
    FALLBACK_ART: 'DTunes.svg',
    console,
    setTimeout,
    clearTimeout,
    Intl,
    Date,
    Math,
    Map,
    Set,
    Array,
    Object,
    JSON,
    Promise,
    Number,
    String,
    Boolean,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.runInNewContext(aiHubSrc, sandbox, { filename: 'ai-hub.js' });

  assert.equal(typeof sandbox.window.aiHome.invalidateDailyMixesForTasteChange, 'function');
  sandbox.window.aiHome.invalidateDailyMixesForTasteChange({ immediate: true });

  assert.equal(storage.has('dtunes_daily_mixes_cache_v1'), false, 'local daily mixes cache must be cleared');
  assert.equal(cloudDeleted, true, 'today dtunes_daily_mixes row must be deleted');

  const yourMix = await sandbox.window.aiHome.loadYourMix('user-123');
  assert.ok(yourMix, 'loadYourMix should return refreshed mix');
  assert.equal(capturedFetchMixesOpts.forceRefresh, true, 'loadYourMix must forward forceRefresh: true after invalidation');
});

test('youtubeMusic.js syncs subscribed channels via setFollowedArtistsBatch and spotify.js invalidates mix cache', () => {
  const ytmSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'youtubeMusic.js'), 'utf8');
  const spSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'spotify.js'), 'utf8');

  assert.ok(ytmSrc.includes('setFollowedArtistsBatch'), 'youtubeMusic.js must call setFollowedArtistsBatch');
  assert.ok(ytmSrc.includes('invalidateDailyMixesForTasteChange'), 'youtubeMusic.js must invalidate daily mixes after import');
  assert.ok(spSrc.includes('invalidateDailyMixesForTasteChange'), 'spotify.js must invalidate daily mixes after import');
});
