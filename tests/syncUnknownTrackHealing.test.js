'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');
const trackCatalogService = require('../lib/trackCatalogService');

const ROOT = path.resolve(__dirname, '..');

function loadDverseClient({ fetchHandler, fromHandler, session } = {}) {
  const env = createTestEnvironment();
  const sandbox = env.window;
  sandbox.window = sandbox;
  sandbox.document = env.document;
  sandbox.location = {
    origin: 'https://tunes.d-verse.in',
    pathname: '/',
    search: '',
    hash: '',
    protocol: 'https:',
    hostname: 'tunes.d-verse.in',
    href: 'https://tunes.d-verse.in/',
  };
  sandbox.history = { replaceState: () => {} };
  sandbox.localStorage = env.localStorage;
  sandbox.sessionStorage = env.sessionStorage;
  sandbox.navigator = env.navigator;
  const defaultFetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, tracks: [], registeredIds: [], notFound: [] }) });
  const baseFetch = fetchHandler || defaultFetch;
  sandbox.fetch = async (url, init) => {
    const urlStr = String(url || '');
    if (urlStr === '/api/email/welcome' || urlStr.endsWith('/api/email/welcome')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, sent: false, alreadySent: true }) };
    }
    return baseFetch(url, init);
  };
  sandbox.URLSearchParams = URLSearchParams;
  sandbox.TextEncoder = TextEncoder;
  sandbox.TextDecoder = TextDecoder;
  sandbox.Uint8Array = Uint8Array;
  sandbox.btoa = btoa;
  sandbox.atob = atob;
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.setInterval = setInterval;
  sandbox.clearInterval = clearInterval;
  sandbox.crypto = globalThis.crypto || require('node:crypto').webcrypto;
  sandbox.CustomEvent = globalThis.CustomEvent || class CustomEvent {
    constructor(type, opts = {}) {
      this.type = type;
      this.detail = opts.detail;
    }
  };

  const activeSession = session || {
    access_token: 'tok_sync_heal_test',
    refresh_token: 'ref_sync_heal_test',
    user: { id: 'user-sync-1', email: '9dhairy@gmail.com' },
  };

  const fromCalls = [];
  sandbox.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: activeSession }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        signOut: async () => ({ error: null }),
      },
      from: (table) => {
        fromCalls.push(table);
        if (fromHandler) return fromHandler(table);
        throw new Error(`Unexpected direct table access: ${table}`);
      },
    }),
  };

  const code = fs.readFileSync(path.join(ROOT, 'src/js/dverseClient.js'), 'utf8');
  vm.runInNewContext(code, sandbox);
  return { sandbox, dverse: sandbox.dverse, fromCalls, env };
}

test('trackCatalogService uses merge-duplicates to heal stale dtunes_tracks rows and strips jiosaavn:// prefix', async () => {
  const parsed = trackCatalogService.extractTrackIds({
    trackIds: ['jiosaavn://abc_123', 'abc_123', 'xyz-9'],
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.trackIds, ['abc_123', 'xyz-9']);

  let capturedHeaders = null;
  await trackCatalogService.upsertTracksViaServiceRole(
    [{ id: 'abc_123', title: 'Kesariya', artist: 'Arijit Singh' }],
    {
      supabaseUrl: 'https://example.supabase.co',
      serviceRoleKey: 'service-key-test',
      fetch: async (_url, init) => {
        capturedHeaders = init.headers;
        return { ok: true, status: 201 };
      },
    }
  );
  assert.ok(capturedHeaders);
  assert.equal(capturedHeaders.prefer, 'resolution=merge-duplicates,return=minimal');
});

test('dverseClient songFromTrack prefers canonical columns over stale placeholder metadata', () => {
  const { dverse } = loadDverseClient();
  const song = dverse.dtunes.songFromTrack({
    id: 'jiosaavn://track_42',
    title: 'Tum Hi Ho',
    artist: 'Arijit Singh',
    album: 'Aashiqui 2',
    duration_ms: 262000,
    artwork_url: 'https://c.saavncdn.com/42/cover-500x500.jpg',
    metadata: {
      name: 'Unknown Track',
      title: '',
      artist: 'Unknown Artist',
      album: null,
      img: 'DTunes.svg',
      year: '2013',
      language: 'hindi',
      extraTag: 'dropped',
    },
  });

  assert.equal(song.id, 'track_42');
  assert.equal(song.name, 'Tum Hi Ho');
  assert.equal(song.title, 'Tum Hi Ho');
  assert.equal(song.artist, 'Arijit Singh');
  assert.equal(song.album, 'Aashiqui 2');
  assert.equal(song.img, 'https://c.saavncdn.com/42/cover-500x500.jpg');
  assert.equal(song.duration, 262);
  assert.equal(song.year, '2013');
  assert.equal(song.language, 'hindi');
  assert.equal(song.extraTag, undefined);
  assert.equal(dverse.dtunes.isTrackIncomplete(song), false);
});

test('dverseClient upsertTrack registers via /api/catalog/tracks/register instead of direct dtunes_tracks upsert', async () => {
  const registerRequests = [];
  const { dverse, fromCalls } = loadDverseClient({
    fetchHandler: async (url, init) => {
      registerRequests.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          registeredIds: ['song_77'],
          tracks: [{
            id: 'song_77',
            title: 'Apna Bana Le',
            artist: 'Arijit Singh',
            album: 'Bhediya',
            duration_ms: 204000,
            artwork_url: 'https://c.saavncdn.com/77/cover.jpg',
          }],
          notFound: [],
        }),
      };
    },
  });

  await dverse.dtunes.upsertTrack({ id: 'song_77', name: 'Apna Bana Le' });
  assert.equal(fromCalls.length, 0, 'must not call revoked direct dtunes_tracks upsert');
  assert.equal(registerRequests.length, 1);
  assert.equal(registerRequests[0].url, 'https://tunes.d-verse.in/api/catalog/tracks/register');
  assert.equal(registerRequests[0].init.headers.Authorization, 'Bearer tok_sync_heal_test');
  assert.deepEqual(JSON.parse(registerRequests[0].init.body), { trackIds: ['song_77'] });
});

test('dverseClient fetchWrappedData self-heals rows with null or placeholder dtunes_tracks', async () => {
  const registerCalls = [];
  const { dverse } = loadDverseClient({
    fetchHandler: async (url, init) => {
      registerCalls.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          registeredIds: ['broken_1'],
          tracks: [{
            id: 'broken_1',
            title: 'Raataan Lambiyan',
            artist: 'Jubin Nautiyal',
            album: 'Shershaah',
            duration_ms: 230000,
            artwork_url: 'https://c.saavncdn.com/1/raataan.jpg',
          }],
          notFound: [],
        }),
      };
    },
    fromHandler: (table) => {
      if (table === 'dtunes_history') {
        return {
          select: () => ({
            eq: () => ({
              gte: () => ({
                lte: () => ({
                  order: () => ({
                    range: async () => ({
                      data: [{ played_at: '2026-08-01T12:00:00Z', duration_ms: 200000, track_id: 'broken_1', dtunes_tracks: null }],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'dtunes_listening_stats') {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({
                  data: [{ play_count: 5, total_duration_ms: 1000000, last_played_at: '2026-08-01T12:00:00Z', track_id: 'broken_1', dtunes_tracks: { id: 'broken_1', title: 'Unknown Track', artist: null } }],
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'dtunes_listening_daily') {
        return {
          select: () => ({
            eq: () => ({
              gte: () => ({
                lte: () => ({
                  order: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'dtunes_likes' || table === 'dtunes_playlists') {
        return {
          select: () => ({
            eq: async () => ({ count: 1, error: null }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { id: 'user-sync-1', display_name: 'Dhairya' }, error: null }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  });

  const wrapped = await dverse.dtunes.fetchWrappedData(2026);
  assert.equal(registerCalls.length, 1);
  assert.deepEqual(registerCalls[0].body, { trackIds: ['broken_1'], force: true });
  assert.equal(wrapped.history[0].dtunes_tracks.title, 'Raataan Lambiyan');
  assert.equal(wrapped.listeningStats[0].dtunes_tracks.title, 'Raataan Lambiyan');
  assert.equal(wrapped.listeningStats[0].dtunes_tracks.artist, 'Jubin Nautiyal');
});

test('state.js compactSongs merges richer metadata and healUnknownTracks repairs all collections', async () => {
  const env = createTestEnvironment();
  const sandbox = env.window;
  sandbox.window = sandbox;
  sandbox.document = env.document;
  sandbox.localStorage = env.localStorage;
  sandbox.sessionStorage = env.sessionStorage;
  sandbox.navigator = env.navigator;
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.audio = { currentTime: 0, duration: 0, volume: 1 };
  sandbox.FALLBACK_ART = 'DTunes.svg';

  const uiCalls = [];
  sandbox.ui = {
    renderPlaylists: () => uiCalls.push('playlists'),
    renderLibraryLists: () => uiCalls.push('library'),
    renderHistory: () => uiCalls.push('history'),
    renderQueue: () => uiCalls.push('queue'),
    updatePlayerMeta: (track) => uiCalls.push(`player:${track.name}`),
    getCurrentView: () => 'library',
  };
  sandbox.homeView = {
    renderRecentlyPlayed: () => uiCalls.push('recent'),
  };

  const registerBatches = [];
  sandbox.dverse = {
    isConfigured: true,
    dtunes: {
      registerCatalogTracks: async (ids, opts) => {
        registerBatches.push({ ids, opts });
        return {
          ok: true,
          registeredIds: ['heal_1', 'heal_2'],
          tracks: [
            {
              id: 'heal_1',
              name: 'Chaleya',
              title: 'Chaleya',
              artist: 'Arijit Singh',
              album: 'Jawan',
              img: 'https://c.saavncdn.com/1/chaleya.jpg',
              artwork_url: 'https://c.saavncdn.com/1/chaleya.jpg',
              duration: 200,
            },
            {
              id: 'heal_2',
              name: 'Heeriye',
              title: 'Heeriye',
              artist: 'Jasleen Royal',
              album: 'Heeriye',
              img: 'https://c.saavncdn.com/2/heeriye.jpg',
              artwork_url: 'https://c.saavncdn.com/2/heeriye.jpg',
              duration: 194,
            },
          ],
          notFound: [],
        };
      },
    },
  };

  const stateCode = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
  vm.runInNewContext(`${stateCode}\nwindow.__state = state;\nwindow.__cloudLibrary = cloudLibrary;`, sandbox);

  const st = sandbox.__state;
  const cl = sandbox.__cloudLibrary;

  // 1. compactSongs keeps order of first appearance but merges richer metadata from duplicate
  const merged = cl.compactSongs([
    { id: 'dup_1', name: 'Unknown Track', artist: '', img: 'DTunes.svg', playedAt: '2026-12-19T10:00:00.000Z' },
    { id: 'dup_1', name: 'Kun Faya Kun', artist: 'A.R. Rahman', img: 'https://c.saavncdn.com/kfk.jpg', duration: 473 },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, 'Kun Faya Kun');
  assert.equal(merged[0].artist, 'A.R. Rahman');
  assert.equal(merged[0].img, 'https://c.saavncdn.com/kfk.jpg');
  assert.equal(merged[0].playedAt, '2026-12-19T10:00:00.000Z');

  // 2. healUnknownTracks heals history, bare-string likedIds, playlists, and currentTrack
  st.playHistory = [{ id: 'heal_1', name: 'Track heal_1', artist: '', img: 'DTunes.svg', playedAt: '2026-12-19T11:00:00.000Z' }];
  st.likedIds = ['heal_2'];
  st.libraryIds = [{ id: 'heal_1', name: 'Unknown Track', artist: 'Unknown', img: 'DTunes.svg' }];
  st.playlists = { 'Road Trip': [{ id: 'heal_2', name: 'Unknown', artist: '', img: 'DTunes.svg' }] };
  st.currentTrack = { id: 'heal_1', name: 'Unknown Track', artist: '', img: 'DTunes.svg' };

  const healedCount = await cl.healUnknownTracks();
  assert.ok(healedCount >= 4);
  assert.equal(registerBatches.length, 1);
  assert.equal(registerBatches[0].opts.force, true);
  assert.deepEqual([...registerBatches[0].ids].sort(), ['heal_1', 'heal_2']);

  assert.equal(st.playHistory[0].name, 'Chaleya');
  assert.equal(st.playHistory[0].artist, 'Arijit Singh');
  assert.equal(st.playHistory[0].playedAt, '2026-12-19T11:00:00.000Z');
  assert.equal(st.likedIds[0].name, 'Heeriye');
  assert.equal(st.libraryIds[0].name, 'Chaleya');
  assert.equal(st.playlists['Road Trip'][0].name, 'Heeriye');
  assert.equal(st.currentTrack.name, 'Chaleya');
  assert.ok(uiCalls.includes('history'));
  assert.ok(uiCalls.includes('library'));
  assert.ok(uiCalls.includes('playlists'));
  assert.ok(uiCalls.includes('player:Chaleya'));
});
