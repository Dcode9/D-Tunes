const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');

function loadClientApi({ quality = 'high', fetchImpl } = {}) {
  const code = fs.readFileSync(path.join(ROOT, 'src/js/api.js'), 'utf8');
  const windowObj = {};
  const ctx = vm.createContext({
    window: windowObj,
    navigator: { onLine: true },
    state: { quality },
    FALLBACK_ART: 'DTunes.svg',
    sanitizeImageUrl: (u) => u || 'DTunes.svg',
    utils: {
      decodeHtml: (s) => String(s || ''),
      deduplicateSongs: (arr) => arr,
      areDuplicateTracks: (a, b) => a.id === b.id,
    },
    fetch: fetchImpl || (async () => ({ ok: true, json: async () => ({ success: true, data: {} }) })),
    AbortController,
    setTimeout,
    clearTimeout,
    console,
    encodeURIComponent,
    Date,
    Map,
    Array,
    Promise,
    String,
    Math,
  });
  vm.runInContext(code, ctx);
  return { api: windowObj.jiosaavnAPI, ctx };
}

function loadRecommendationClient({ fetchImpl, jiosaavnAPI } = {}) {
  const code = fs.readFileSync(path.join(ROOT, 'src/js/recommendationClient.js'), 'utf8');
  const env = createTestEnvironment();
  if (jiosaavnAPI) env.window.jiosaavnAPI = jiosaavnAPI;
  const ctx = vm.createContext({
    window: env.window,
    document: env.document,
    navigator: { onLine: true },
    localStorage: env.localStorage,
    fetch: fetchImpl || (async () => ({ ok: true, json: async () => ({ songs: [] }) })),
    crypto: { randomUUID: () => 'test-uuid' },
    URLSearchParams,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    console,
    Date,
    JSON,
    Array,
    Map,
    Set,
    Promise,
    Number,
    Math,
    String,
    AbortSignal: { timeout: () => undefined },
  });
  vm.runInContext(code, ctx);
  return env.window.recommendationClient;
}

function loadStatePersist({ getSongImpl } = {}) {
  const code = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
  const env = createTestEnvironment();
  env.window.jiosaavnAPI = {
    getSong: getSongImpl || (async () => null),
    isStreamingUrl: (u) => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://')),
  };
  const seekBar = env.document.getElementById('seek-bar') || env.document.createElement('input');
  seekBar.id = 'seek-bar';
  const ctx = vm.createContext({
    window: env.window,
    document: env.document,
    navigator: env.navigator,
    localStorage: env.localStorage,
    audio: env.audio,
    currentProgress: 0,
    FALLBACK_ART: 'DTunes.svg',
    sanitizeImageUrl: (u) => u || 'DTunes.svg',
    utils: {
      decodeHtml: (s) => String(s || ''),
      deduplicateSongs: (a) => a,
    },
    ui: {
      enableControls: () => {},
      updateMetadata: () => {},
      renderQueue: () => {},
      renderHistory: () => {},
    },
    setTimeout,
    clearTimeout,
    console,
    Date,
    JSON,
    Array,
    Map,
    Set,
    Promise,
    Number,
    Math,
    String,
    Object,
  });
  vm.runInContext(`${code}\nthis.__persist = persist;\nthis.__state = state;`, ctx);
  return { persist: ctx.__persist, state: ctx.__state, audio: env.audio, seekBar, env };
}

function loadPlayer({ getSongImpl, searchSongsImpl, playImpl } = {}) {
  const code = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
  const env = createTestEnvironment();
  env.audio.load = () => {};
  env.audio.setAttribute = () => {};
  env.audio.removeAttribute = () => {};
  const origGetById = env.document.getElementById.bind(env.document);
  env.document.getElementById = (id) => (id === 'audio-el' ? env.audio : origGetById(id));
  if (playImpl) {
    env.audio.play = playImpl;
  } else {
    env.audio.play = async () => {};
  }
  const toasts = [];
  const state = {
    queue: [],
    userQueue: [],
    idx: 0,
    playing: false,
    loading: false,
    loaded: false,
    repeat: 0,
    shuffle: false,
    shuffledOrder: null,
    shufflePointer: 0,
    currentTrack: null,
    playHistory: [],
    userPaused: false,
    quality: 'high',
    upNextTriggered: false,
    nextTrackPreloadId: null,
    activeQueueTab: 'queue',
    queueExpanded: false,
    historyDirty: false,
  };
  const jiosaavnAPI = {
    isStreamingUrl: (u) => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://')),
    getSong: getSongImpl || (async () => null),
    searchSongs: searchSongsImpl || (async () => []),
    fetchWithRetry: async () => ({ data: {} }),
    normalizeSong: (s) => s,
  };
  env.window.jiosaavnAPI = jiosaavnAPI;
  const ui = {
    updateMetadata: () => {},
    setPlayerLoading: () => {},
    updatePlayBtn: () => {},
    renderQueue: () => {},
    renderHistory: () => {},
    enableControls: () => {},
    showToast: (msg, type, dur) => { toasts.push({ msg, type, dur }); },
  };
  const ctx = vm.createContext({
    window: env.window,
    document: env.document,
    navigator: env.navigator,
    localStorage: env.localStorage,
    Audio: class MockPreloadAudio {
      setAttribute() {}
      removeAttribute() {}
      load() {}
    },
    state,
    jiosaavnAPI,
    JIOSAAVN_API: 'https://example.test/api',
    switchToNextApi: () => false,
    ui,
    persist: { save: () => {}, savePosition: () => {} },
    homeView: {
      renderRecentlyPlayed: () => {},
      autoplayNextIntelligentTracks: async () => false,
    },
    songStore: new Map(),
    utils: {
      formatTime: (s) => `0:${String(Math.floor(s || 0)).padStart(2, '0')}`,
      decodeHtml: (s) => String(s || ''),
    },
    isAudioContextInitialized: true,
    audioContext: { state: 'running', resume: async () => {} },
    setupAudioContext: () => {},
    applyEqualizer: () => {},
    currentProgress: 0,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    console,
    Date,
    JSON,
    Array,
    Map,
    Set,
    Promise,
    Number,
    Math,
    String,
    Object,
    Boolean,
    Error,
  });
  vm.runInContext(`${code}\nthis.__player = player;`, ctx);
  return { player: ctx.__player, state, audio: env.audio, toasts, jiosaavnAPI };
}

test('client jiosaavnAPI.normalizeSong falls back across downloadUrl entries and drops unplayable tracks', async () => {
  const { api, ctx } = loadClientApi({ quality: 'high' });

  // High quality prefers last entry, falls back to earlier valid entry when last is null/invalid
  const fallbackHigh = api.normalizeSong({
    id: 's1',
    name: 'Fallback High',
    primaryArtists: 'Artist A',
    downloadUrl: [
      { quality: '96kbps', url: 'https://aac.saavncdn.com/s1-96.mp4' },
      { quality: '160kbps', url: 'https://aac.saavncdn.com/s1-160.mp4' },
      { quality: '320kbps', url: '' },
    ],
  });
  assert.ok(fallbackHigh);
  assert.equal(fallbackHigh.url, 'https://aac.saavncdn.com/s1-160.mp4');

  // Low quality prefers first entry, falls back ascending when first is invalid
  ctx.state.quality = 'low';
  const fallbackLow = api.normalizeSong({
    id: 's2',
    name: 'Fallback Low',
    primaryArtists: 'Artist B',
    downloadUrl: [
      { quality: '96kbps', url: 'invalid://bad' },
      { quality: '160kbps', url: 'https://aac.saavncdn.com/s2-160.mp4' },
      { quality: '320kbps', url: 'https://aac.saavncdn.com/s2-320.mp4' },
    ],
  });
  assert.ok(fallbackLow);
  assert.equal(fallbackLow.url, 'https://aac.saavncdn.com/s2-160.mp4');

  // Medium quality falls back when middle entry is missing/null
  ctx.state.quality = 'medium';
  const fallbackMed = api.normalizeSong({
    id: 's3',
    name: 'Fallback Med',
    primaryArtists: 'Artist C',
    downloadUrl: [
      { quality: '96kbps', url: 'https://aac.saavncdn.com/s3-96.mp4' },
      null,
      { quality: '320kbps', url: '' },
    ],
  });
  assert.ok(fallbackMed);
  assert.equal(fallbackMed.url, 'https://aac.saavncdn.com/s3-96.mp4');

  // Sets url: null when no valid streaming URL exists
  const bad1 = api.normalizeSong({ id: 'bad1', name: 'No URLs', downloadUrl: [] });
  assert.ok(bad1);
  assert.equal(bad1.url, null);
  const bad2 = api.normalizeSong({ id: 'bad2', name: 'Only Invalid', downloadUrl: [{ url: '' }, { url: 'ftp://nope' }] });
  assert.ok(bad2);
  assert.equal(bad2.url, null);

  // searchSongs filters out unplayable tracks
  const { api: searchApi } = loadClientApi({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          results: [
            { id: 'unplayable', name: 'Bad Track', downloadUrl: [{ url: null }] },
            { id: 'playable', name: 'Good Track', downloadUrl: [{ url: 'https://aac.saavncdn.com/good.mp4' }, { url: '' }] },
          ],
        },
      }),
    }),
  });
  const results = await searchApi.searchSongs('test query', 10);
  assert.equal(results.length, 1);
  assert.equal(results[0].id, 'playable');
  assert.equal(results[0].url, 'https://aac.saavncdn.com/good.mp4');
});

test('server saavnClient scans downloadUrl highest-to-lowest and filters empty-URL tracks in list helpers', async () => {
  const saavn = require('../lib/saavnClient');
  saavn.clearCache();

  assert.equal(
    saavn.bestDownloadUrl([
      { url: 'https://cdn.example.com/96.mp4' },
      { url: 'https://cdn.example.com/160.mp4' },
      { url: '' },
      { url: 'not-http' },
    ]),
    'https://cdn.example.com/160.mp4'
  );
  assert.equal(saavn.bestDownloadUrl([{ url: null }, { url: 'ftp://bad' }]), '');

  const originalFetch = global.fetch;
  try {
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/search/songs')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: {
              results: [
                { id: 's_bad', name: 'No Stream', downloadUrl: [{ url: '' }] },
                { id: 's_ok', name: 'Has Fallback', downloadUrl: [{ url: 'https://cdn.example.com/s_ok.mp4' }, { url: null }] },
              ],
            },
          }),
        };
      }
      if (u.includes('/suggestions')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: [
              { id: 'sug_bad', name: 'Bad Sug', downloadUrl: [] },
              { id: 'sug_ok', name: 'Good Sug', downloadUrl: [{ url: 'https://cdn.example.com/sug_ok.mp4' }] },
            ],
          }),
        };
      }
      if (u.includes('/search/artists')) {
        return { ok: true, json: async () => ({ success: true, data: { results: [{ id: 'art_1' }] } }) };
      }
      if (u.includes('/artists?id=')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: {
              topSongs: [
                { id: 'top_bad', name: 'Bad Top', downloadUrl: [{ url: 'invalid' }] },
                { id: 'top_ok', name: 'Good Top', downloadUrl: [{ url: 'https://cdn.example.com/top_ok.mp4' }] },
              ],
            },
          }),
        };
      }
      if (u.includes('/playlists?id=')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: {
              songs: [
                { id: 'tr_bad', name: 'Bad Trend', downloadUrl: [] },
                { id: 'tr_ok', name: 'Good Trend', downloadUrl: [{ url: 'https://cdn.example.com/tr_ok.mp4' }] },
              ],
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const searched = await saavn.searchSongs('unit-test-filter', 10);
    assert.deepEqual(searched.map((s) => s.saavn_id), ['s_ok']);

    const suggested = await saavn.getSongSuggestions('seed_1', 10);
    assert.deepEqual(suggested.map((s) => s.saavn_id), ['sug_ok']);

    const artistTop = await saavn.getArtistTopSongs('Test Artist Filter', 10);
    assert.deepEqual(artistTop.map((s) => s.saavn_id), ['top_ok']);

    const trending = await saavn.getTrending(1);
    assert.deepEqual(trending.map((s) => s.saavn_id), ['tr_ok']);
  } finally {
    global.fetch = originalFetch;
    saavn.clearCache();
  }
});

test('recommendationClient.normalizeSongs drops null/invalid URL tracks while keeping streaming and offline URLs', async () => {
  const client = loadRecommendationClient({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        songs: [
          { saavn_id: 'no_url', title: 'Missing URL' },
          { saavn_id: 'empty_url', title: 'Empty URL', play_url: '' },
          { saavn_id: 'bad_url', title: 'Bad URL', url: 'javascript:alert(1)' },
          { saavn_id: 'http_ok', title: 'Streaming Track', play_url: 'https://cdn.example.com/http_ok.mp4' },
          { saavn_id: 'offline_ok', title: 'Offline Track', url: 'dtunes-media://offline_ok.mp4' },
          { saavn_id: 'blob_ok', title: 'Blob Track', url: 'blob:https://tunes.d-verse.in/1234' },
        ],
      }),
    }),
  });

  const songs = await client.fetchPlaylist('discovery', { limit: 15 });
  assert.deepEqual(Array.from(songs, (s) => s.id), ['http_ok', 'offline_ok', 'blob_ok']);
});

test('persist.apply hydrates URL-less restored tracks via window.jiosaavnAPI.getSong and guards stale responses', async () => {
  const requestedIds = [];
  const { persist, state, audio, seekBar } = loadStatePersist({
    getSongImpl: async (id) => {
      requestedIds.push(id);
      return { id, name: 'Hydrated', url: 'https://cdn.example.com/hydrated.mp4' };
    },
  });

  persist.apply({
    track: { id: 'jiosaavn://abc123', name: 'Restored Song', artist: 'Artist', url: null },
    time: 42,
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(requestedIds, ['abc123']);
  assert.equal(state.currentTrack.url, 'https://cdn.example.com/hydrated.mp4');
  assert.equal(audio.src, 'https://cdn.example.com/hydrated.mp4');

  audio.duration = 200;
  audio.dispatchEvent('loadedmetadata');
  assert.equal(audio.currentTime, 42);
  assert.equal(seekBar.value, 42);

  // Stale hydration guard: switching tracks before getSong resolves must not overwrite audio.src
  let resolveSlow;
  const slowHydration = loadStatePersist({
    getSongImpl: () => new Promise((resolve) => { resolveSlow = resolve; }),
  });
  slowHydration.persist.apply({
    track: { id: 'slow-track', name: 'Slow Track', artist: 'A', url: null },
    time: 15,
  });
  // User starts another track before hydration completes
  slowHydration.state.currentTrack = { id: 'newer-track', name: 'Newer', url: 'https://cdn.example.com/newer.mp4' };
  slowHydration.audio.src = 'https://cdn.example.com/newer.mp4';

  resolveSlow({ id: 'slow-track', url: 'https://cdn.example.com/stale.mp4' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(slowHydration.audio.src, 'https://cdn.example.com/newer.mp4');
  assert.equal(slowHydration.state.currentTrack.id, 'newer-track');
});

test('player.playDirect auto-skips missing-URL tracks and resets skip counter on successful playback', async () => {
  const { player, state, audio, toasts } = loadPlayer({
    getSongImpl: async () => null,
    searchSongsImpl: async () => [],
  });

  state.queue = [
    { id: 'bad1', name: 'Bad 1', artist: 'A', url: null },
    { id: 'bad2', name: 'Bad 2', artist: 'B', url: null },
    { id: 'good3', name: 'Good 3', artist: 'C', url: 'https://cdn.example.com/good3.mp4' },
  ];
  state.idx = 0;

  await player.playDirect(state.queue[0]);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(state.idx, 2);
  assert.equal(state.currentTrack.id, 'good3');
  assert.equal(audio.src, 'https://cdn.example.com/good3.mp4');
  assert.equal(state.playing, true);
  assert.equal(toasts.length, 0);
});

test('player.playDirect bounds consecutive skips under repeat === 1 and halts with a toast', async () => {
  let getSongCalls = 0;
  const { player, state, toasts } = loadPlayer({
    getSongImpl: async () => {
      getSongCalls++;
      return null;
    },
    searchSongsImpl: async () => [],
  });

  state.repeat = 1;
  state.queue = [
    { id: 'u1', name: 'Unplayable 1', artist: 'A', url: null },
    { id: 'u2', name: 'Unplayable 2', artist: 'B', url: null },
    { id: 'u3', name: 'Unplayable 3', artist: 'C', url: null },
  ];
  state.idx = 0;

  await player.playDirect(state.queue[0]);
  await new Promise((r) => setTimeout(r, 30));

  // Should inspect each track at most once (3 total attempts, 2 skips) and never loop infinitely
  assert.equal(getSongCalls, 3);
  assert.equal(state.playing, false);
  assert.equal(state.loading, false);
  assert.ok(toasts.length >= 1, 'should show a warning toast when skip cap is reached');
});

test('player.playDirect preserves offline dtunes-media:// and blob: URLs without network lookup', async () => {
  let getSongCalls = 0;
  const { player, state, audio } = loadPlayer({
    getSongImpl: async () => {
      getSongCalls++;
      return null;
    },
  });

  await player.playDirect({ id: 'off1', name: 'Offline 1', artist: 'A', url: 'dtunes-media://off1.mp4', isOffline: true });
  assert.equal(audio.src, 'dtunes-media://off1.mp4');
  assert.equal(state.playing, true);
  assert.equal(getSongCalls, 0);

  await player.playDirect({ id: 'off2', name: 'Offline 2', artist: 'B', url: 'blob:https://tunes.d-verse.in/off2' });
  assert.equal(audio.src, 'blob:https://tunes.d-verse.in/off2');
  assert.equal(state.playing, true);
  assert.equal(getSongCalls, 0);
});
