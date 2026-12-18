'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const apiSecurity = require('../lib/apiSecurity');
const jsonStore = require('../lib/jsonStore');
const legacyDailyMixes = require('../lib/legacyDailyMixes');

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => { map.clear(); },
    key: (i) => Array.from(map.keys())[i] || null,
    get length() { return map.size; },
    _map: map,
  };
}

function makeElement(id = '') {
  const classes = new Set();
  return {
    id,
    style: {},
    innerHTML: '',
    textContent: '',
    offsetWidth: 220,
    offsetHeight: 280,
    dataset: {},
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        if (typeof force === 'boolean') {
          if (force) classes.add(c);
          else classes.delete(c);
          return force;
        }
        if (classes.has(c)) { classes.delete(c); return false; }
        classes.add(c); return true;
      },
      contains: (c) => classes.has(c),
    },
    closest: () => null,
    addEventListener: () => {},
  };
}

test('migrations 014_dtunes_dislikes.sql and 001_recommendations.sql define dtunes_dislikes RLS and dislike event_type', () => {
  const m014 = fs.readFileSync(path.join(ROOT, 'db/migrations/014_dtunes_dislikes.sql'), 'utf8');
  const m001 = fs.readFileSync(path.join(ROOT, 'db/migrations/001_recommendations.sql'), 'utf8');

  assert.match(m014, /create table if not exists public\.dtunes_dislikes/i);
  assert.match(m014, /alter table public\.dtunes_dislikes enable row level security/i);
  assert.match(m014, /Users manage own dtunes_dislikes rows/);
  assert.match(m014, /auth\.uid\(\)\s*=\s*user_id/i);
  assert.match(m014, /alter publication supabase_realtime add table public\.dtunes_dislikes/i);
  assert.match(m014, /alter table public\.dtunes_dislikes replica identity full/i);
  assert.match(m001, /'dislike'/);
});

test('apiSecurity allows event_type "dislike" and jsonStore.recordEvent stores it in user_events', () => {
  const validation = apiSecurity.validateFeedbackBody({
    userId: 'user-dislike-1',
    eventType: 'dislike',
    song: { saavn_id: 'saavn-dis-1', title: 'Hidden Song', primary_artists: 'Artist A' },
  });
  assert.equal(validation.ok, true);
  assert.equal(validation.value.eventType, 'dislike');

  const stored = jsonStore.recordEvent({
    userId: 'user-dislike-test-' + Date.now(),
    eventType: 'dislike',
    song: { saavn_id: 'saavn-dis-1', title: 'Hidden Song', primary_artists: 'Artist A' },
    context: { source: 'manual' },
  });
  assert.equal(stored.event_type, 'dislike');
  assert.equal(stored.song.saavn_id, 'saavn-dis-1');
});

test('fetchRemoteTasteEvents queries dtunes_dislikes and catches missing-table errors gracefully', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const requestedTables = [];

  const mockFetch = async (url) => {
    const parsed = new URL(url);
    const table = parsed.pathname.split('/').pop();
    requestedTables.push(table);

    if (table === 'dtunes_history') {
      return {
        ok: true,
        status: 200,
        json: async () => [{
          track_id: 't-hist',
          played_at: '2026-12-01T10:00:00Z',
          dtunes_tracks: { id: 't-hist', title: 'Played Track', artist: 'Singer 1' },
        }],
      };
    }
    if (table === 'dtunes_dislikes') {
      return {
        ok: true,
        status: 200,
        json: async () => [{
          track_id: 't-dis',
          created_at: '2026-12-02T10:00:00Z',
          dtunes_tracks: { id: 't-dis', title: 'Disliked Track', artist: 'Singer 2' },
        }],
      };
    }
    return { ok: true, status: 200, json: async () => [] };
  };

  const events = await jsonStore.fetchRemoteTasteEvents(userId, {
    fetch: mockFetch,
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: 'anon-key',
    accessToken: 'jwt-token',
  });

  assert.ok(requestedTables.includes('dtunes_dislikes'));
  const dislikeEvents = events.filter((e) => e.event_type === 'dislike');
  assert.equal(dislikeEvents.length, 1);
  assert.equal(dislikeEvents[0].song.saavn_id, 't-dis');
  assert.equal(dislikeEvents[0].song.title, 'Disliked Track');

  // Unmigrated environment where dtunes_dislikes returns 404/permission error
  const fallbackEvents = await jsonStore.fetchRemoteTasteEvents(userId, {
    fetch: async (url) => {
      const table = new URL(url).pathname.split('/').pop();
      if (table === 'dtunes_dislikes') {
        return { ok: false, status: 404, json: async () => ({ message: 'relation does not exist' }) };
      }
      if (table === 'dtunes_history') {
        return {
          ok: true,
          status: 200,
          json: async () => [{
            track_id: 't-hist',
            played_at: '2026-12-01T10:00:00Z',
            dtunes_tracks: { id: 't-hist', title: 'Played Track', artist: 'Singer 1' },
          }],
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    },
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: 'anon-key',
    accessToken: 'jwt-token',
  });

  assert.equal(fallbackEvents.length, 1);
  assert.equal(fallbackEvents[0].song.saavn_id, 't-hist');
});

test('tasteFromStoreData populates disliked array from dislike events', () => {
  const taste = legacyDailyMixes.tasteFromStoreData({
    recentEvents: [
      {
        event_type: 'like',
        created_at: '2026-12-01T10:00:00Z',
        song: { saavn_id: 's1', title: 'Liked One', primary_artists: 'Artist L' },
      },
      {
        event_type: 'dislike',
        created_at: '2026-12-02T10:00:00Z',
        song: { saavn_id: 's2', title: 'Hidden One', primary_artists: 'Artist H' },
      },
      {
        event_type: 'dislike',
        created_at: '2026-12-01T09:00:00Z',
        song: { saavn_id: 's2', title: 'Hidden One', primary_artists: 'Artist H' },
      },
    ],
    userSongScores: [],
  });

  assert.equal(taste.liked.length, 1);
  assert.equal(taste.disliked.length, 1);
  assert.deepEqual(taste.disliked[0], { title: 'Hidden One', artist: 'Artist H' });
});

test('recommendationClient.fetchPlaylist excludes disliked tracks across online, cached, and offline fallback paths', async () => {
  const storage = makeStorage();
  const state = {
    dislikedSongs: [{ id: 'bad-1', name: 'Bad Track', artist: 'Bad Artist' }],
    playHistory: [],
    likedIds: [],
    libraryIds: [],
  };

  let offline = false;
  let fetchCalls = 0;

  const windowObj = {
    state,
    localStorage: storage,
    __dtunesIsOffline: () => offline,
    jiosaavnAPI: {
      searchSongs: async () => [
        { id: 'bad-1', name: 'Bad Track', artist: 'Bad Artist', url: 'https://cdn.example/1.mp3', img: 'https://cdn.example/1.jpg' },
        { id: 'good-fallback', name: 'Good Fallback', artist: 'Good Artist', url: 'https://cdn.example/2.mp3', img: 'https://cdn.example/2.jpg' },
      ],
      getTrending: async () => [
        { id: 'bad-1', name: 'Bad Track', artist: 'Bad Artist', url: 'https://cdn.example/1.mp3', img: 'https://cdn.example/1.jpg' },
        { id: 'good-fallback', name: 'Good Fallback', artist: 'Good Artist', url: 'https://cdn.example/2.mp3', img: 'https://cdn.example/2.jpg' },
      ],
    },
  };

  const sandbox = {
    window: windowObj,
    localStorage: storage,
    navigator: { onLine: true },
    URLSearchParams,
    AbortController,
    crypto: { randomUUID: () => 'uuid-1' },
    fetch: async () => {
      fetchCalls++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          songs: [
            { saavn_id: 'bad-1', title: 'Bad Track', primary_artists: 'Bad Artist', play_url: 'https://cdn.example/1.mp3', image_url: 'https://cdn.example/1.jpg' },
            { saavn_id: 'good-1', title: 'Good Track', primary_artists: 'Good Artist', play_url: 'https://cdn.example/2.mp3', image_url: 'https://cdn.example/2.jpg' },
            { saavn_id: 'good-2', title: 'Another Good', primary_artists: 'Artist 2', play_url: 'https://cdn.example/3.mp3', image_url: 'https://cdn.example/3.jpg' },
          ],
        }),
      };
    },
    setTimeout,
    clearTimeout,
    console,
  };

  const code = fs.readFileSync(path.join(ROOT, 'src/js/recommendationClient.js'), 'utf8');
  vm.runInNewContext(code, sandbox);

  const client = windowObj.recommendationClient;
  assert.equal(typeof client.clearPlaylistCache, 'function');

  // 1. Online fetch filters disliked songs
  const onlineSongs = await client.fetchPlaylist('for-you', { userId: 'u1', limit: 20 });
  assert.equal(fetchCalls, 1);
  assert.equal(onlineSongs.some((s) => s.id === 'bad-1'), false);
  assert.deepEqual(Array.from(onlineSongs, (s) => s.id), ['good-1', 'good-2']);

  // 2. Newly disliked track is filtered even from cached response
  state.dislikedSongs.push({ id: 'good-2', name: 'Another Good', artist: 'Artist 2' });
  const cachedSongs = await client.fetchPlaylist('for-you', { userId: 'u1', limit: 20 });
  assert.equal(fetchCalls, 1);
  assert.deepEqual(Array.from(cachedSongs, (s) => s.id), ['good-1']);

  // 3. clearPlaylistCache invalidates cache so next fetch hits network
  client.clearPlaylistCache();
  await client.fetchPlaylist('for-you', { userId: 'u1', limit: 20 });
  assert.equal(fetchCalls, 2);

  // 4. Offline fallback path also filters disliked songs
  offline = true;
  client.clearPlaylistCache();
  const offlineSongs = await client.fetchPlaylist('discover-weekly', { userId: 'u1', limit: 20 });
  assert.equal(offlineSongs.some((s) => s.id === 'bad-1'), false);
  assert.ok(offlineSongs.some((s) => s.id === 'good-fallback'));
});

test('context-menu.js displays #cm-dislike-song on all track rows including non-AI shelves and queue', () => {
  const elements = new Map();
  const ids = [
    'context-menu', 'cm-like-label', 'cm-lib-label', 'cm-go-artist', 'cm-go-album',
    'cm-copy-link', 'cm-nav-divider', 'cm-rec-divider', 'cm-dislike-song',
    'cm-dislike-song-label', 'cm-report-ai', 'cm-report-ai-label',
    'cm-song-options', 'cm-playlist-options',
  ];
  ids.forEach((id) => elements.set(id, makeElement(id)));

  const song = { id: 'search-song-1', name: 'Search Track', artist: 'Artist S', albumId: 'alb-1' };
  const bodyClasses = new Set();
  const sandbox = {
    window: { innerWidth: 1280, innerHeight: 800 },
    document: {
      getElementById: (id) => elements.get(id) || null,
      body: { classList: { add: (c) => bodyClasses.add(c), remove: (c) => bodyClasses.delete(c) } },
      addEventListener: () => {},
    },
    songStore: { get: (id) => (id === song.id ? song : null) },
    player: { isLiked: () => false, isInLibrary: () => false, isDisliked: () => false },
    deviceMode: { isMobileUI: () => false },
    console,
  };

  const code = fs.readFileSync(path.join(ROOT, 'src/js/context-menu.js'), 'utf8');
  vm.runInNewContext(code + '\nthis.__ctxMenu = ctxMenu;', sandbox);

  // Non-AI shelf trigger (e.g. Search / For You / Queue)
  sandbox.__ctxMenu.showSong({ clientX: 100, clientY: 100, currentTarget: { closest: () => null } }, song.id);

  const dislikeBtn = elements.get('cm-dislike-song');
  const recDivider = elements.get('cm-rec-divider');
  const reportAiBtn = elements.get('cm-report-ai');
  assert.equal(recDivider.classList.contains('hidden'), false);
  assert.equal(dislikeBtn.classList.contains('hidden'), false);
  assert.equal(dislikeBtn.style.display, '');
  assert.equal(elements.get('cm-dislike-song-label').textContent, "Don't recommend this");
  assert.equal(reportAiBtn.classList.contains('hidden'), true);
});

test('dverseClient exposes setDisliked, listDislikedTracks, clearDislikedTracks and subscribes to dtunes_dislikes', async () => {
  const subscribedTables = [];
  const upsertedRows = [];
  const deletedFilters = [];
  const storedRemoteDislikes = [
    {
      created_at: '2026-12-10T10:00:00Z',
      track_id: 'cloud-dis-1',
      dtunes_tracks: { id: 'cloud-dis-1', title: 'Cloud Hidden', artist: 'Cloud Artist', artwork_url: 'https://img.example/c.jpg' },
    },
  ];

  const makeQueryBuilder = (table) => ({
    upsert: async (row) => {
      upsertedRows.push({ table, row });
      return { error: null };
    },
    delete: () => ({
      eq: (col1, val1) => {
        const chain = {
          eq: async (col2, val2) => {
            deletedFilters.push({ table, [col1]: val1, [col2]: val2 });
            return { error: null };
          },
          then: (resolve) => {
            deletedFilters.push({ table, [col1]: val1 });
            return Promise.resolve({ error: null }).then(resolve);
          },
        };
        return chain;
      },
    }),
    select: () => ({
      eq: () => ({
        order: async () => ({
          data: table === 'dtunes_dislikes' ? storedRemoteDislikes : [],
          error: null,
        }),
      }),
    }),
  });

  const mockSupabaseClient = {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'user-cloud-1' }, access_token: 'tok' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: (table) => makeQueryBuilder(table),
    channel: () => ({
      on: (_evt, cfg) => {
        subscribedTables.push(cfg.table);
      },
      subscribe: () => {},
      unsubscribe: () => {},
    }),
  };

  const storage = makeStorage();
  const windowObj = {
    location: { origin: 'http://localhost:3000', href: 'http://localhost:3000/', pathname: '/', search: '', hash: '' },
    supabase: { createClient: () => mockSupabaseClient },
    localStorage: storage,
    sessionStorage: makeStorage(),
    addEventListener: () => {},
    dispatchEvent: () => {},
    CustomEvent: function CustomEvent(name, detail) { this.name = name; this.detail = detail; },
    DVERSE_SUPABASE_URL: 'https://example.supabase.co',
    DVERSE_SUPABASE_ANON_KEY: 'anon-key',
  };

  const sandbox = {
    window: windowObj,
    document: { cookie: '', visibilityState: 'visible', addEventListener: () => {} },
    localStorage: storage,
    sessionStorage: windowObj.sessionStorage,
    navigator: { onLine: true },
    CustomEvent: windowObj.CustomEvent,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
  };

  const code = fs.readFileSync(path.join(ROOT, 'src/js/dverseClient.js'), 'utf8');
  vm.runInNewContext(code, sandbox);

  const dverse = windowObj.dverse;
  await dverse.getSession();

  assert.equal(typeof dverse.dtunes.setDisliked, 'function');
  assert.equal(typeof dverse.dtunes.listDislikedTracks, 'function');
  assert.equal(typeof dverse.dtunes.clearDislikedTracks, 'function');

  await dverse.dtunes.setDisliked({ id: 'track-99', name: 'Track 99', artist: 'Artist 99' }, true);
  assert.ok(upsertedRows.some((entry) => entry.table === 'dtunes_dislikes' && entry.row.track_id === 'track-99'));

  await dverse.dtunes.setDisliked({ id: 'track-99', name: 'Track 99', artist: 'Artist 99' }, false);
  assert.ok(deletedFilters.some((entry) => entry.table === 'dtunes_dislikes' && entry.track_id === 'track-99'));

  const listed = await dverse.dtunes.listDislikedTracks();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'cloud-dis-1');
  assert.equal(listed[0].name, 'Cloud Hidden');

  const ch = dverse.subscribeToCloud(() => {});
  assert.ok(subscribedTables.includes('dtunes_dislikes'));
  if (ch && ch.unsubscribe) ch.unsubscribe();
});

test('player.dislikeSong syncs to cloud, records dislike event, prunes queues, skips playing track, handles last-item safely, and invalidates caches', () => {
  const storage = makeStorage();
  storage.setItem('dtunes_daily_mixes_cache_v1', JSON.stringify({ playlists: [{ title: 'Mix 1', songs: [] }] }));

  const track1 = { id: 't1', name: 'Track One', artist: 'Artist 1', img: 'https://img/1.jpg' };
  const track2 = { id: 't2', name: 'Track Two', artist: 'Artist 2', img: 'https://img/2.jpg' };

  const state = {
    currentTrack: track1,
    queue: [track1, track2],
    userQueue: [track1],
    idx: 0,
    playing: true,
    loading: false,
    repeat: 0,
    shuffle: false,
    dislikedSongs: [],
    playHistory: [track1, track2],
    forYouSongs: [track1, track2],
    discoverMixes: { 'daily-mix-1': [track1, track2] },
  };

  const cloudCalls = [];
  const recordedEvents = [];
  const removedFromMixes = [];
  let dailyMixCacheInvalidated = 0;
  let playlistCacheCleared = 0;
  let hiddenTracksRendered = 0;
  let nextCalled = 0;
  let audioPaused = 0;

  const mockAudio = {
    pause: () => { audioPaused++; },
    currentTime: 10,
    duration: 200,
    crossOrigin: '',
    preload: '',
    setAttribute: () => {},
    addEventListener: () => {},
  };

  const sandbox = {
    window: {
      addEventListener: () => {},
      aiHome: {
        removeTrackFromRenderedMixes: (song) => { removedFromMixes.push(song.id); return true; },
        invalidateDailyMixCache: () => {
          dailyMixCacheInvalidated++;
          storage.removeItem('dtunes_daily_mixes_cache_v1');
        },
      },
      recommendationClient: {
        clearPlaylistCache: () => { playlistCacheCleared++; },
        recordEvent: (type, song) => { recordedEvents.push({ type, id: song.id }); },
      },
    },
    document: {
      getElementById: (id) => (id === 'audio-el' ? mockAudio : null),
      addEventListener: () => {},
    },
    Audio: function Audio() { return { crossOrigin: '', preload: '', setAttribute: () => {}, addEventListener: () => {} }; },
    localStorage: storage,
    navigator: { onLine: true, userAgent: 'Mozilla/5.0', platform: 'Linux', maxTouchPoints: 0 },
    state,
    audio: mockAudio,
    cloudLibrary: {
      session: { user: { id: 'u-1' } },
      setDisliked: (song, disliked) => { cloudCalls.push({ id: song.id, disliked }); },
      clearDisliked: () => { cloudCalls.push({ cleared: true }); },
    },
    songStore: { get: (id) => [track1, track2].find((t) => t.id === id) || null },
    persist: { save: () => {} },
    ui: {
      showToast: () => {},
      renderQueue: () => {},
      renderHiddenTracks: () => { hiddenTracksRendered++; },
      setPlayerLoading: () => {},
      updatePlayBtn: () => {},
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  };

  const playerCode = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
  vm.runInNewContext(playerCode + '\nthis.__player = player; this.__recommendationEvents = recommendationEvents;', sandbox);

  // Stub player.next to verify advancement
  sandbox.__player.next = () => {
    nextCalled++;
    state.idx = 0;
    state.currentTrack = state.queue[0] || null;
  };

  // Hide currently playing track (t1) while t2 remains in queue
  sandbox.__player.dislikeSong('t1');

  assert.equal(state.dislikedSongs.length, 1);
  assert.equal(state.dislikedSongs[0].id, 't1');
  assert.deepEqual(cloudCalls, [{ id: 't1', disliked: true }]);
  assert.equal(recordedEvents.some((e) => e.type === 'dislike' && e.id === 't1'), true);
  assert.deepEqual(Array.from(state.queue, (s) => s.id), ['t2']);
  assert.deepEqual(Array.from(state.userQueue), []);
  assert.equal(nextCalled, 1);
  assert.deepEqual(removedFromMixes, ['t1']);
  assert.deepEqual(Array.from(state.forYouSongs, (s) => s.id), ['t2']);
  assert.deepEqual(Array.from(state.discoverMixes['daily-mix-1'], (s) => s.id), ['t2']);
  assert.equal(dailyMixCacheInvalidated, 1);
  assert.equal(storage.getItem('dtunes_daily_mixes_cache_v1'), null);
  assert.equal(playlistCacheCleared, 1);
  assert.equal(hiddenTracksRendered, 1);

  // Hide the LAST track in the queue (t2): must not throw, must pause cleanly
  sandbox.__player.dislikeSong('t2');
  assert.equal(state.queue.length, 0);
  assert.equal(state.currentTrack, null);
  assert.equal(state.playing, false);
  assert.equal(audioPaused, 1);

  // Restore t1 from Settings even though it is no longer in queue
  sandbox.__player.restoreDislikedSong('t1');
  assert.equal(state.dislikedSongs.some((s) => s.id === 't1'), false);
  assert.ok(cloudCalls.some((c) => c.id === 't1' && c.disliked === false));

  // Clear all hidden tracks
  sandbox.__player.clearDislikedSongs();
  assert.equal(state.dislikedSongs.length, 0);
  assert.ok(cloudCalls.some((c) => c.cleared === true));

  // Guest mode (no cloud session): hides and restores cleanly in localStorage without errors
  sandbox.cloudLibrary.session = null;
  sandbox.__player.dislikeSong(track1);
  assert.equal(state.dislikedSongs.length, 1);
  assert.equal(JSON.parse(storage.getItem('dislikedSongs')).length, 1);
  sandbox.__player.restoreDislikedSong('t1');
  assert.equal(state.dislikedSongs.length, 0);
});

test('Settings HTML includes Hidden Tracks UI and ui.renderHiddenTracks renders escaped rows with Restore and Clear All', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="settings-hidden-tracks-section"/);
  assert.match(html, /id="settings-hidden-tracks-list"/);
  assert.match(html, /id="settings-hidden-tracks-count"/);
  assert.match(html, /id="settings-clear-hidden-tracks"/);

  const listEl = makeElement('settings-hidden-tracks-list');
  const countEl = makeElement('settings-hidden-tracks-count');
  const clearBtn = makeElement('settings-clear-hidden-tracks');
  clearBtn.classList.add('hidden');

  const uiCode = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
  const match = uiCode.match(/renderHiddenTracks:\s*\(\)\s*=>\s*\{[\s\S]*?\n\s*\},\n\s*renderEqualizerSettings:/);
  assert.ok(match, 'renderHiddenTracks method should exist in src/js/ui.js');

  const fnSource = match[0].replace(/,\n\s*renderEqualizerSettings:$/, '').replace(/^renderHiddenTracks:\s*/, '');
  const state = {
    dislikedSongs: [
      { id: 'h1', name: 'Bad <script>Song', artist: 'Artist & Co', img: 'https://img.example/h1.jpg' },
    ],
  };
  const sandbox = {
    state,
    document: {
      getElementById: (id) => ({
        'settings-hidden-tracks-list': listEl,
        'settings-hidden-tracks-count': countEl,
        'settings-clear-hidden-tracks': clearBtn,
      }[id] || null),
    },
  };
  const renderHiddenTracks = vm.runInNewContext(`(${fnSource})`, sandbox);

  renderHiddenTracks();
  assert.equal(countEl.textContent, '1');
  assert.equal(clearBtn.classList.contains('hidden'), false);
  assert.match(listEl.innerHTML, /Bad &lt;script&gt;Song/);
  assert.match(listEl.innerHTML, /Artist &amp; Co/);
  assert.match(listEl.innerHTML, /data-restore-hidden-track="h1"/);
  assert.match(listEl.innerHTML, /player\.restoreDislikedSong\('h1'\)/);

  // Empty state hides Clear All button
  state.dislikedSongs = [];
  renderHiddenTracks();
  assert.equal(countEl.textContent, '0');
  assert.equal(clearBtn.classList.contains('hidden'), true);
  assert.match(listEl.innerHTML, /No hidden tracks yet/);
});
