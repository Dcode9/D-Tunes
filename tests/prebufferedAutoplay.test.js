'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const STATE_SRC = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
const UTILS_SRC = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
const SEARCH_SRC = fs.readFileSync(path.join(ROOT, 'src/js/search.js'), 'utf8');
const AI_HUB_SRC = fs.readFileSync(path.join(ROOT, 'src/js/ai-hub.js'), 'utf8');
const PLAYER_SRC = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
const UI_SRC = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
const CSP_SRC = fs.readFileSync(path.join(ROOT, 'src/js/csp-handlers.js'), 'utf8');

function makeTrack(id, overrides = {}) {
  return {
    id: String(id),
    saavn_id: String(id),
    name: overrides.name || `Song ${id}`,
    title: overrides.title || overrides.name || `Song ${id}`,
    artist: overrides.artist || `Artist ${id}`,
    primary_artists: overrides.primary_artists || overrides.artist || `Artist ${id}`,
    album: overrides.album || `Album ${id}`,
    duration: overrides.duration || 210,
    language: overrides.language || 'hindi',
    url: overrides.url || `https://cdn.example.com/audio/${id}.mp3`,
    img: overrides.img || `https://cdn.example.com/art/${id}.jpg`,
    ...overrides,
  };
}

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    _map: map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

function createMockElement(id = '', tag = 'DIV') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  return {
    id,
    tagName: tag.toUpperCase(),
    nodeType: 1,
    innerHTML: '',
    textContent: '',
    value: '',
    disabled: false,
    dataset: {},
    style: { setProperty() {} },
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => attrs.delete(k),
    addEventListener: (evt, fn) => {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    removeEventListener: () => {},
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    remove: () => {},
    _attrs: attrs,
    _listeners: listeners,
  };
}

function loadStateInSandbox(storageInit = {}) {
  const localStorage = createStorage(storageInit);
  const sandbox = {
    console,
    localStorage,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0, onLine: true },
    document: {
      documentElement: createMockElement('html', 'HTML'),
      body: createMockElement('body', 'BODY'),
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Promise,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  // Extract only up to `window.state = state;` to avoid needing full app globals
  const cut = STATE_SRC.indexOf('window.state = state;');
  assert.notEqual(cut, -1, 'window.state = state; must exist in state.js');
  vm.runInContext(STATE_SRC.slice(0, cut + 'window.state = state;'.length), ctx, { filename: 'src/js/state.js' });
  return { state: ctx.window.state, localStorage };
}

test('state.js: autoplayEnabled defaults to true and persists false across reloads via safeStorage', () => {
  const first = loadStateInSandbox({});
  assert.equal(first.state.autoplayEnabled, true);
  assert.deepEqual(Array.from(first.state.autoplayQueue), []);

  const second = loadStateInSandbox({ autoplayEnabled: 'false' });
  assert.equal(second.state.autoplayEnabled, false);
  assert.deepEqual(Array.from(second.state.autoplayQueue), []);

  const third = loadStateInSandbox({ autoplayEnabled: 'true' });
  assert.equal(third.state.autoplayEnabled, true);
});

test('index.html & search.js: Settings has strict-CSP Autoplay role="switch" and search.js has no duplicate handler', () => {
  const switchMatch = INDEX_HTML.match(/<button[^>]*id="setting-autoplay-toggle"[^>]*>/);
  assert.ok(switchMatch, 'Settings must render #setting-autoplay-toggle button');
  const tag = switchMatch[0];
  assert.ok(tag.includes('role="switch"'), 'Settings Autoplay control must have role="switch"');
  assert.ok(tag.includes('data-action="ui.toggleAutoplay"'), 'Settings Autoplay switch must route via CSP data-action');
  assert.ok(!/\bonclick\s*=|\bonchange\s*=/i.test(tag), 'Settings Autoplay switch must not use inline event handlers');
  assert.equal(SEARCH_SRC.includes('autoplayNextIntelligentTracks'), false, 'Duplicate autoplayNextIntelligentTracks must be removed from src/js/search.js');
});

test('ui.js & csp-handlers.js: toggling Autoplay syncs switches, persists preference, clears autoplayQueue without mutating queue/userQueue, and renders Next from Autoplay', () => {
  const localStorage = createStorage({});
  const settingSwitch = createMockElement('setting-autoplay-toggle', 'BUTTON');
  settingSwitch.setAttribute('role', 'switch');
  settingSwitch.setAttribute('aria-checked', 'true');
  settingSwitch.setAttribute('data-action', 'ui.toggleAutoplay');
  settingSwitch.setAttribute('data-autoplay-switch', '1');
  settingSwitch.closest = (sel) => (sel === '[data-action]' ? settingSwitch : null);

  const queueSwitch = createMockElement('queue-autoplay-toggle', 'BUTTON');
  queueSwitch.setAttribute('role', 'switch');
  queueSwitch.setAttribute('aria-checked', 'true');
  queueSwitch.setAttribute('data-action', 'ui.toggleAutoplay');
  queueSwitch.setAttribute('data-autoplay-switch', '1');
  queueSwitch.closest = (sel) => (sel === '[data-action]' ? queueSwitch : null);

  const queueList = createMockElement('queue-list', 'DIV');
  const clearBtn = createMockElement('btn-clear-queue', 'BUTTON');
  const docListeners = new Map();

  const elements = {
    'setting-autoplay-toggle': settingSwitch,
    'queue-autoplay-toggle': queueSwitch,
    'queue-list': queueList,
    'btn-clear-queue': clearBtn,
  };

  let primeCalls = 0;
  const state = {
    queue: [makeTrack('q1'), makeTrack('q2')],
    userQueue: [makeTrack('u1')],
    autoplayQueue: [makeTrack('ap1'), makeTrack('ap2')],
    idx: 0,
    shuffle: false,
    repeat: 0,
    autoplayEnabled: true,
    nextTrackPreloadId: 'ap1',
    fullscreenMode: false,
    likedIds: [],
  };

  const sandbox = {
    console,
    localStorage,
    safeStorage: {
      get: (k, f = null) => (localStorage.getItem(k) ?? f),
      set: (k, v) => localStorage.setItem(k, v),
    },
    FALLBACK_ART: 'DTunes.svg',
    state,
    songStore: {
      _i: 0,
      add: () => `s_${++sandbox.songStore._i}`,
      get: () => null,
    },
    utils: {
      escapeHtml: (s) => String(s || ''),
      escapeJs: (s) => String(s || ''),
      formatTime: () => '3:30',
    },
    primeNextTrack: () => { primeCalls += 1; },
    generateShuffledQueue: () => {},
    updateMarquees: () => {},
    document: {
      readyState: 'complete',
      body: createMockElement('body', 'BODY'),
      getElementById: (id) => elements[id] || null,
      querySelectorAll: (sel) => {
        if (sel.includes('data-autoplay-switch')) return [settingSwitch, queueSwitch];
        return [];
      },
      addEventListener: (evt, fn) => {
        if (!docListeners.has(evt)) docListeners.set(evt, []);
        docListeners.get(evt).push(fn);
      },
    },
    window: null,
    globalThis: null,
    setTimeout,
    clearTimeout,
    Promise,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  // Extract updateSettings, toggleAutoplay, syncAutoplayToggles, createQueuePill, createAutoplayQueuePill, renderQueue from ui.js
  const uiSnippet = `
    const ui = {
      adjustQueueMaxHeight: () => {},
      updateAlbumCarouselPeeks: () => {},
      initQueuePointerReorder: () => {},
      ${UI_SRC.slice(UI_SRC.indexOf('updateSettings: (key, val) => {'), UI_SRC.indexOf('renderEqualizerSettings: () => {'))}
      ${UI_SRC.slice(UI_SRC.indexOf('createQueuePill: (song, section, index) => {'), UI_SRC.indexOf('createSongPill: (song, clickHandlerStr'))}
      ${UI_SRC.slice(UI_SRC.indexOf('renderQueue: () => {'), UI_SRC.indexOf('renderHistory: () => {'))}
    };
    window.ui = ui;
  `;
  vm.runInContext(uiSnippet, ctx, { filename: 'ui-subset.js' });
  vm.runInContext(CSP_SRC, ctx, { filename: 'src/js/csp-handlers.js' });

  // Initial renderQueue shows Next from Autoplay with tracks and per-track queue/remove actions
  ctx.ui.renderQueue();
  assert.ok(queueList.innerHTML.includes('Next from Autoplay'), 'Queue drawer must render Next from Autoplay section');
  assert.ok(queueList.innerHTML.includes('id="queue-autoplay-toggle"'), 'Queue drawer must include inline Autoplay switch');
  assert.ok(queueList.innerHTML.includes('role="switch"'), 'Inline queue toggle must have role="switch"');
  assert.ok(queueList.innerHTML.includes('data-action="player.promoteAutoplayToQueue"'), 'Autoplay rows must include add-to-queue action');
  assert.ok(queueList.innerHTML.includes('data-action="player.removeFromQueue" data-arg="autoplay"'), 'Autoplay rows must include remove action');
  assert.ok(queueList.innerHTML.includes('Song ap1'), 'Autoplay preview track must appear in queue');

  // Click Settings switch via CSP click dispatcher -> turns Autoplay OFF
  const clickHandlers = docListeners.get('click') || [];
  assert.ok(clickHandlers.length > 0, 'csp-handlers must bind delegated click listener');
  clickHandlers.forEach((fn) => fn({ target: settingSwitch, stopPropagation() {} }));

  assert.equal(state.autoplayEnabled, false);
  assert.equal(localStorage.getItem('autoplayEnabled'), 'false');
  assert.deepEqual(Array.from(state.autoplayQueue), [], 'Toggling Autoplay off must immediately clear state.autoplayQueue');
  assert.equal(state.nextTrackPreloadId, null, 'Preload ID pointing to cleared autoplay track must be reset');
  assert.deepEqual(state.queue.map((t) => t.id), ['q1', 'q2'], 'state.queue must NOT be mutated');
  assert.deepEqual(state.userQueue.map((t) => t.id), ['u1'], 'state.userQueue must NOT be mutated');
  assert.equal(settingSwitch.getAttribute('aria-checked'), 'false');
  assert.equal(queueSwitch.getAttribute('aria-checked'), 'false');

  // Click Queue switch via CSP click dispatcher -> turns Autoplay back ON
  clickHandlers.forEach((fn) => fn({ target: queueSwitch, stopPropagation() {} }));
  assert.equal(state.autoplayEnabled, true);
  assert.equal(localStorage.getItem('autoplayEnabled'), 'true');
  assert.equal(settingSwitch.getAttribute('aria-checked'), 'true');
  assert.equal(queueSwitch.getAttribute('aria-checked'), 'true');
  assert.equal(primeCalls, 1, 'Enabling Autoplay should trigger primeNextTrack');
});

function createAiHubHarness(options = {}) {
  const localStorage = createStorage(options.storage || {});
  const searchCalls = [];
  const serverAutoplayCalls = [];
  const fallbackAutoplayCalls = [];

  const state = {
    currentTrack: options.currentTrack || makeTrack('seed-1', { name: 'Seed Track', artist: 'Seed Artist' }),
    queue: options.queue || [makeTrack('q1')],
    userQueue: options.userQueue || [makeTrack('u1')],
    autoplayQueue: options.autoplayQueue || [],
    playHistory: options.playHistory || [],
    dislikedSongs: options.dislikedSongs || [],
    autoplayEnabled: options.autoplayEnabled !== undefined ? options.autoplayEnabled : true,
    preferredLanguage: 'tamil', // must NEVER be used to filter Autoplay candidates
  };

  const sandbox = {
    console,
    localStorage,
    FALLBACK_ART: 'DTunes.svg',
    navigator: { onLine: options.offline ? false : true },
    document: {
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    state,
    homeView: {},
    ui: {
      renderQueue: () => {},
      showToast: () => {},
    },
    songStore: { add: () => 'st1', get: () => null },
    jiosaavnAPI: {
      searchSongs: async (q, limit) => {
        searchCalls.push({ q, limit });
        return [];
      },
    },
    ai: {
      fetchServerAutoplay: async (opts) => {
        serverAutoplayCalls.push(opts);
        return options.serverSongs ? options.serverSongs(opts) : [];
      },
      generateQueueAutoplay: async (title, artist, limit, disliked) => {
        fallbackAutoplayCalls.push({ title, artist, limit, disliked });
        return options.fallbackSongs ? options.fallbackSongs() : [];
      },
    },
    addEventListener: () => {},
    setTimeout,
    clearTimeout,
    Promise,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (options.offline) {
    sandbox.__dtunesIsOffline = () => true;
  }

  const ctx = vm.createContext(sandbox);
  vm.runInContext(UTILS_SRC, ctx, { filename: 'src/js/utils.js' });
  vm.runInContext(AI_HUB_SRC, ctx, { filename: 'src/js/ai-hub.js' });

  return {
    ctx,
    state,
    homeView: ctx.homeView,
    searchCalls,
    serverAutoplayCalls,
    fallbackAutoplayCalls,
  };
}

test('ai-hub.js: blends cached Daily Mixes with fetchServerAutoplay, filters disliked/recent/queued, deduplicates globally, and never filters by Preferred Language or calls artist hits', async () => {
  const validCache = {
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    playlists: [
      {
        title: 'Daily Mix 1',
        songs: [
          makeTrack('dm1', { name: 'Mix Track One', artist: 'Mix Artist A', language: 'english' }),
          makeTrack('disliked-1', { name: 'Bad Song', artist: 'Bad Artist' }),
          makeTrack('hist-1', { name: 'Recent Song', artist: 'Recent Artist' }),
        ],
      },
      {
        title: 'Daily Mix 2',
        songs: [
          makeTrack('dm2', { name: 'Mix Track Two', artist: 'Mix Artist B', language: 'korean' }),
          makeTrack('q1', { name: 'Already Queued', artist: 'Artist q1' }),
          makeTrack('srv1', { name: 'Server Track One', artist: 'Server Artist A' }), // duplicate of server track
        ],
      },
    ],
  };

  const harness = createAiHubHarness({
    storage: { dtunes_daily_mixes_cache_v1: JSON.stringify(validCache) },
    queue: [makeTrack('q1')],
    userQueue: [makeTrack('u1')],
    playHistory: [makeTrack('hist-1', { name: 'Recent Song', artist: 'Recent Artist' })],
    dislikedSongs: [{ id: 'disliked-1', name: 'Bad Song', artist: 'Bad Artist' }],
    serverSongs: () => [
      makeTrack('srv1', { name: 'Server Track One', artist: 'Server Artist A', language: 'spanish' }),
      makeTrack('u1', { name: 'User Queued', artist: 'Artist u1' }),
      makeTrack('srv2', { name: 'Server Track Two', artist: 'Server Artist B', language: 'punjabi' }),
    ],
  });

  const candidates = await harness.homeView.fetchAutoplayCandidates({ limit: 8 });
  const ids = candidates.map((t) => t.id);

  assert.ok(ids.includes('dm1'), 'Must include unplayed Daily Mix 1 track regardless of language');
  assert.ok(ids.includes('dm2'), 'Must include unplayed Daily Mix 2 track regardless of language');
  assert.ok(ids.includes('srv1'), 'Must include server Autoplay track');
  assert.ok(ids.includes('srv2'), 'Must include second server Autoplay track');
  assert.equal(new Set(ids).size, ids.length, 'Candidates must be globally deduplicated');
  assert.ok(!ids.includes('disliked-1'), 'Must exclude disliked songs');
  assert.ok(!ids.includes('hist-1'), 'Must exclude recently played history songs');
  assert.ok(!ids.includes('q1'), 'Must exclude already-queued state.queue tracks');
  assert.ok(!ids.includes('u1'), 'Must exclude already-queued state.userQueue tracks');
  assert.ok(!ids.includes('seed-1'), 'Must exclude seed track');
  assert.equal(harness.searchCalls.length, 0, 'Must NEVER call jiosaavnAPI.searchSongs(`${artist} hits`)');
  assert.equal(harness.fallbackAutoplayCalls.length, 0, 'Must not call generateQueueAutoplay when Daily Mixes or server returned candidates');
});

test('ai-hub.js: falls back to generateQueueAutoplay only when both Daily Mixes and server Autoplay return empty, and never calls artist hits', async () => {
  const harness = createAiHubHarness({
    serverSongs: () => [],
    fallbackSongs: () => [makeTrack('fb1', { name: 'Fallback Track', artist: 'Fallback Artist' })],
  });

  const candidates = await harness.homeView.fetchAutoplayCandidates({ limit: 8 });
  assert.deepEqual(Array.from(candidates).map((t) => t.id), ['fb1']);
  assert.equal(harness.fallbackAutoplayCalls.length, 1);
  assert.equal(harness.searchCalls.length, 0, 'Must NEVER call `${trackArtist} hits` fallback');
});

test('ai-hub.js: skips network Autoplay when offline', async () => {
  const harness = createAiHubHarness({
    offline: true,
    serverSongs: () => [makeTrack('srv1')],
  });

  const candidates = await harness.homeView.fetchAutoplayCandidates({ limit: 8 });
  assert.deepEqual(Array.from(candidates), []);
  assert.equal(harness.serverAutoplayCalls.length, 0, 'Must not call fetchServerAutoplay when offline');
});

function createPlayerHarness(options = {}) {
  const localStorage = createStorage({});
  const audioListeners = new Map();
  const preloadCalls = [];
  const audio = {
    src: '',
    currentTime: 0,
    duration: 200,
    paused: false,
    ended: false,
    loop: false,
    crossOrigin: 'anonymous',
    preload: 'auto',
    setAttribute() {},
    removeAttribute() {},
    load() {},
    play: async () => { audio.paused = false; },
    pause: () => { audio.paused = true; },
    addEventListener: (evt, fn) => {
      if (!audioListeners.has(evt)) audioListeners.set(evt, []);
      audioListeners.get(evt).push(fn);
    },
  };

  let preloadAudioInstance = null;
  function FakeAudio() {
    const inst = {
      src: '',
      crossOrigin: '',
      preload: '',
      setAttribute() {},
      load() { preloadCalls.push(this.src); },
    };
    preloadAudioInstance = inst;
    return inst;
  }

  const state = {
    queue: options.queue || [makeTrack('t1'), makeTrack('t2')],
    userQueue: options.userQueue || [],
    autoplayQueue: options.autoplayQueue || [],
    idx: options.idx !== undefined ? options.idx : 1,
    playing: true,
    loading: false,
    loaded: true,
    shuffle: Boolean(options.shuffle),
    repeat: options.repeat || 0,
    autoplayEnabled: options.autoplayEnabled !== undefined ? options.autoplayEnabled : true,
    shuffledOrder: [],
    shufflePointer: 0,
    currentTrack: options.currentTrack || (options.queue ? options.queue[options.idx ?? 1] : makeTrack('t2')),
    playHistory: [],
    dislikedSongs: [],
    likedIds: [],
    libraryIds: [],
    nextTrackPreloadId: null,
  };

  let renderQueueCalls = 0;
  let fetchCalls = 0;
  const mediaHandlers = {};

  const sandbox = {
    console,
    localStorage,
    Audio: FakeAudio,
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      platform: 'Win32',
      maxTouchPoints: 0,
      onLine: options.offline ? false : true,
      mediaSession: {
        playbackState: 'playing',
        setActionHandler: (act, fn) => { mediaHandlers[act] = fn; },
        setPositionState: () => {},
      },
    },
    document: {
      visibilityState: 'visible',
      body: createMockElement('body', 'BODY'),
      getElementById: (id) => (id === 'audio-el' ? audio : createMockElement(id)),
      addEventListener: () => {},
    },
    state,
    ui: {
      enableControls() {},
      updateMetadata() {},
      setPlayerLoading() {},
      updatePlayBtn() {},
      updateShuffleBtn() {},
      updateRepeatBtn() {},
      renderQueue() { renderQueueCalls += 1; },
      renderHistory() {},
      showToast() {},
    },
    persist: { save() {} },
    cloudLibrary: { flushPlaybackState() {} },
    recommendationEvents: {
      lastStartedSongId: null,
      currentPlayStartAt: 0,
      completedSongId: null,
      maybeRecordSkip() {},
      contextForTrack: () => ({ source: 'queue' }),
      record() {},
    },
    jiosaavnAPI: {
      isStreamingUrl: (u) => /^https?:\/\//i.test(String(u || '')),
      getSong: async () => null,
      searchSongs: async () => [],
    },
    offlineStore: {
      isDownloaded: (id) => Boolean(options.downloadedIds && options.downloadedIds.includes(id)),
      getPlayUrl: async (id) => `blob:offline/${id}`,
    },
    isOfflineBlockedTrack: (t) => Boolean(options.offline && !(options.downloadedIds && options.downloadedIds.includes(t.id))),
    notifyOfflineBlockedTrack: () => {},
    homeView: {
      renderRecentlyPlayed() {},
      fetchAutoplayCandidates: async (opts) => {
        fetchCalls += 1;
        return options.fetchAutoplayCandidates ? options.fetchAutoplayCandidates(opts) : [];
      },
    },
    utils: { formatTime: () => '3:30' },
    isAudioContextInitialized: true,
    audioContext: null,
    setupAudioContext() {},
    applyEqualizer() {},
    addEventListener: () => {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Promise,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (options.offline) {
    sandbox.__dtunesIsOffline = () => true;
  }

  const ctx = vm.createContext(sandbox);
  vm.runInContext(PLAYER_SRC, ctx, { filename: 'src/js/player.js' });

  return {
    ctx,
    player: ctx.window.player,
    state,
    audio,
    mediaHandlers,
    preloadCalls,
    getPreloadAudio: () => preloadAudioInstance,
    getRenderQueueCalls: () => renderQueueCalls,
    getFetchCalls: () => fetchCalls,
  };
}

test('player.js: entering final queued track prefetches Autoplay and preloads state.autoplayQueue[0] into preloadAudio', async () => {
  const ap1 = makeTrack('ap1');
  const ap2 = makeTrack('ap2');
  const h = createPlayerHarness({
    queue: [makeTrack('t1'), makeTrack('t2')],
    idx: 1,
    currentTrack: makeTrack('t2'),
    fetchAutoplayCandidates: async () => [ap1, ap2],
  });

  await h.player.playDirect(h.state.queue[1]);
  // Allow primeNextTrack microtasks to settle
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(h.getFetchCalls(), 1, 'primeNextTrack must prefetch Autoplay on final queued track');
  assert.deepEqual(h.state.autoplayQueue.map((t) => t.id), ['ap1', 'ap2']);
  assert.deepEqual(h.state.queue.map((t) => t.id), ['t1', 't2'], 'Prefetch must keep state.queue untouched');
  assert.equal(h.getPreloadAudio().src, ap1.url, 'state.autoplayQueue[0] must be preloaded into preloadAudio');
});

test('player.js: rapid track switches guard async prefetch with playRequestId and drop stale responses', async () => {
  let resolveStale;
  const stalePromise = new Promise((resolve) => { resolveStale = resolve; });
  let callNum = 0;

  const h = createPlayerHarness({
    queue: [makeTrack('t1'), makeTrack('t2')],
    idx: 1,
    currentTrack: makeTrack('t2'),
    fetchAutoplayCandidates: async () => {
      callNum += 1;
      if (callNum === 1) return stalePromise;
      return [makeTrack('fresh-ap')];
    },
  });

  // Start playing final track -> triggers stale prefetch
  await h.player.playDirect(h.state.queue[1]);
  // Immediately switch back to track 0 (not final track), incrementing playRequestId
  h.state.idx = 0;
  await h.player.playDirect(h.state.queue[0]);

  // Resolve stale prefetch after track switch
  resolveStale([makeTrack('stale-ap')]);
  await new Promise((r) => setTimeout(r, 20));

  assert.deepEqual(h.state.autoplayQueue, [], 'Stale prefetch response must be dropped when playRequestId changed');
});

test('player.js: player.next(true) (MediaSession nexttrack) wraps ONLY when repeat === 1, promotes autoplayQueue[0] when repeat === 0 & autoplay ON, and pauses cleanly when autoplay OFF', async () => {
  // 1. Repeat off + Autoplay ON -> MediaSession nexttrack promotes autoplayQueue[0] without wrapping
  const hAutoplay = createPlayerHarness({
    queue: [makeTrack('t1'), makeTrack('t2')],
    idx: 1,
    repeat: 0,
    autoplayEnabled: true,
    autoplayQueue: [makeTrack('ap1'), makeTrack('ap2')],
  });
  hAutoplay.mediaHandlers.nexttrack();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hAutoplay.state.currentTrack.id, 'ap1', 'MediaSession nexttrack must promote state.autoplayQueue[0]');
  assert.deepEqual(hAutoplay.state.autoplayQueue.map((t) => t.id), ['ap2']);

  // 2. Repeat off + Autoplay OFF -> MediaSession nexttrack pauses cleanly without wrapping to index 0
  const hOff = createPlayerHarness({
    queue: [makeTrack('t1'), makeTrack('t2')],
    idx: 1,
    repeat: 0,
    autoplayEnabled: false,
    autoplayQueue: [],
  });
  hOff.mediaHandlers.nexttrack();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hOff.state.idx, 1, 'Must NOT wrap to index 0 when repeat is off and Autoplay is disabled');
  assert.equal(hOff.state.playing, false, 'Must pause cleanly at queue end');
  assert.equal(hOff.audio.paused, true);

  // 3. Repeat All (repeat === 1) -> MediaSession nexttrack wraps to index 0
  const hRepeat = createPlayerHarness({
    queue: [makeTrack('t1'), makeTrack('t2')],
    idx: 1,
    repeat: 1,
    autoplayEnabled: false,
  });
  hRepeat.mediaHandlers.nexttrack();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hRepeat.state.idx, 0, 'Must wrap to index 0 when repeat === 1');
  assert.equal(hRepeat.state.currentTrack.id, 't1');
});

test('player.js: skips network Autoplay when offline and pauses cleanly without wrapping', async () => {
  const h = createPlayerHarness({
    offline: true,
    downloadedIds: ['t1', 't2'],
    queue: [makeTrack('t1'), makeTrack('t2')],
    idx: 1,
    repeat: 0,
    autoplayEnabled: true,
    fetchAutoplayCandidates: async () => [makeTrack('online-ap')],
  });

  await h.player.playDirect(h.state.queue[1]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.getFetchCalls(), 0, 'Must skip network Autoplay prefetch when offline');

  h.player.next(true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.state.playing, false, 'Offline queue end must pause cleanly');
  assert.equal(h.state.idx, 1, 'Offline next(true) with repeat === 0 must not wrap to index 0');
});

test('player.js: per-track Autoplay actions remove and promote to userQueue cleanly', () => {
  const h = createPlayerHarness({
    queue: [makeTrack('t1')],
    idx: 0,
    autoplayQueue: [makeTrack('ap1'), makeTrack('ap2'), makeTrack('ap3')],
  });

  h.player.promoteAutoplayToQueue(1);
  assert.deepEqual(h.state.userQueue.map((t) => t.id), ['ap2']);
  assert.deepEqual(h.state.autoplayQueue.map((t) => t.id), ['ap1', 'ap3']);

  h.player.removeFromQueue('autoplay', 0);
  assert.deepEqual(h.state.autoplayQueue.map((t) => t.id), ['ap3']);
});

test('utils.createTrackMatchIndex: matches utils.areDuplicateTracks across ID, cleanTitle, rootTitle, prefix, duration, alt-version, HTML entity, and artist cases', () => {
  const harness = createAiHubHarness();
  harness.ctx.document.createElement = () => ({
    set innerHTML(val) {
      this.value = String(val)
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
    },
    value: '',
  });
  const utils = vm.runInContext('utils', harness.ctx);

  const pool = [
    makeTrack('p1', { name: 'Kesariya (From "Brahmastra")', artist: 'Arijit Singh &amp; Pritam', album: 'Brahmastra', duration: 268 }),
    makeTrack('p2', { saavnId: 'camel-2', name: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours', duration: 200 }),
    makeTrack('p3', { name: 'Midnight Rain (Acoustic)', artist: 'Nova', album: 'Acoustic', duration: 195 }),
    makeTrack('p4', { name: 'Tum Hi Ho', artist: 'Arijit Singh', album: 'Aashiqui 2', duration: 262 }),
    makeTrack('p5', { name: 'Mystery Track', artist: '', album: '', duration: 0 }),
    'string-disliked-id',
  ];

  const index = utils.createTrackMatchIndex(pool);

  const testCandidates = [
    // Exact ID & saavnId match
    makeTrack('p1', { name: 'Different Name', artist: 'Other' }),
    { id: 'other-id', saavnId: 'camel-2', name: 'Other', artist: 'Other' },
    // Clean title + HTML entity match
    makeTrack('c1', { name: 'Kesariya', artist: 'Arijit Singh', album: '2026 Hits', duration: 265 }),
    // Prefix startsWith match where rootA !== rootB
    makeTrack('c2', { name: 'Tum Hi Ho Unofficial Extended', artist: 'Arijit Singh', duration: 260 }),
    // Alternate version mismatch (acoustic vs original)
    makeTrack('c3', { name: 'Midnight Rain', artist: 'Nova', duration: 195 }),
    // Alternate version match (both acoustic)
    makeTrack('c4', { name: 'Midnight Rain - Acoustic', artist: 'Nova', duration: 198 }),
    // Duration outside +/- 8s tolerance
    makeTrack('c5', { name: 'Blinding Lights', artist: 'The Weeknd', duration: 240 }),
    // Empty artist + zero duration match
    makeTrack('c6', { name: 'Mystery Track', artist: '', duration: 180 }),
    // Non-matching completely distinct song
    makeTrack('c7', { name: 'Starboy', artist: 'The Weeknd', duration: 230 }),
  ];

  const objectPool = pool.filter((x) => typeof x === 'object');
  for (const cand of testCandidates) {
    const expected = objectPool.some((ex) => {
      if (cand.saavnId && ex.saavnId && cand.saavnId === ex.saavnId) return true;
      return utils.areDuplicateTracks(ex, cand);
    });
    assert.equal(index.hasMatch(cand), expected, `Mismatch for candidate ${cand.id} (${cand.name})`);
  }
  assert.equal(index.hasMatch('string-disliked-id'), true);
});

test('ai-hub.js: fetchAutoplayCandidates scales linearly with exclusion pool size (100x300) and avoids duplicate filter pass', async () => {
  const queue = Array.from({ length: 100 }, (_, i) =>
    makeTrack(`q-${i}`, { name: `Queued Song ${i}`, artist: `Artist ${i % 20}`, album: `Album ${i % 15}`, duration: 200 + (i % 10) })
  );
  const dailySongs = Array.from({ length: 150 }, (_, i) =>
    makeTrack(`dm-${i}`, { name: `Daily Candidate ${i}`, artist: `DM Artist ${i % 25}`, album: `DM Album ${i % 10}`, duration: 210 })
  );
  const serverSongs = Array.from({ length: 150 }, (_, i) =>
    makeTrack(`srv-${i}`, { name: `Server Candidate ${i}`, artist: `SRV Artist ${i % 25}`, album: `SRV Album ${i % 10}`, duration: 215 })
  );
  const validCache = {
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    playlists: [{ title: 'Daily Mix 1', songs: dailySongs }],
  };

  const harness = createAiHubHarness({
    storage: { dtunes_daily_mixes_cache_v1: JSON.stringify(validCache) },
    queue,
    serverSongs: () => serverSongs,
  });

  const utils = vm.runInContext('utils', harness.ctx);
  let cleanTitleCalls = 0;
  let areDupCalls = 0;
  const origCleanTitle = utils.cleanTitle;
  const origAreDup = utils.areDuplicateTracks;
  utils.cleanTitle = (...args) => {
    cleanTitleCalls += 1;
    return origCleanTitle(...args);
  };
  utils.areDuplicateTracks = (...args) => {
    areDupCalls += 1;
    return origAreDup(...args);
  };

  const candidates = await harness.homeView.fetchAutoplayCandidates({ limit: 8 });
  assert.equal(candidates.length, 8);
  assert.equal(areDupCalls, 0, 'Indexed exclusion check must not fall back to quadratic utils.areDuplicateTracks');
  // 101 exclusion pool tracks + 300 candidates + 300 in deduplicateSongs = ~701 linear calls (vs >60,000 quadratic)
  assert.ok(cleanTitleCalls < 1200, `Expected linear cleanTitle calls (<1200), got ${cleanTitleCalls}`);
});

test('Solution 4: rapid final-to-final track switch discards stale Autoplay prefetch and populates fresh track Autoplay', async () => {
  const resolvers = [];
  const h = createPlayerHarness({
    queue: [makeTrack('final-a')],
    idx: 0,
    repeat: 0,
    autoplayEnabled: true,
    fetchAutoplayCandidates: async ({ seedTrack }) => new Promise((resolve) => {
      resolvers.push({ seedId: seedTrack.id, resolve });
    }),
  });

  // Start playing final-a -> triggers prefetch #1 (in flight)
  await h.player.playDirect(makeTrack('final-a'));
  assert.equal(resolvers.length, 1);
  assert.equal(resolvers[0].seedId, 'final-a');

  // Switch immediately to another single-track queue final-b -> triggers prefetch #2
  h.state.queue = [makeTrack('final-b')];
  h.state.idx = 0;
  await h.player.playDirect(makeTrack('final-b'));
  assert.equal(resolvers.length, 2, 'Second final track must start its own Autoplay prefetch instead of being blocked');
  assert.equal(resolvers[1].seedId, 'final-b');

  // Stale prefetch #1 resolves late -> must be discarded
  resolvers[0].resolve([makeTrack('stale-ap')]);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(h.state.autoplayQueue.map((t) => t.id), [], 'Stale prefetch from previous track must be discarded');

  // Fresh prefetch #2 resolves -> populates autoplayQueue
  resolvers[1].resolve([makeTrack('fresh-ap')]);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(h.state.autoplayQueue.map((t) => t.id), ['fresh-ap'], 'Active track prefetch must populate autoplayQueue');
});

test('Solution 4: empty-queue player.next() triggers Autoplay and concurrent triggerQueueEndAutoplay calls deduplicate', async () => {
  let fetchCount = 0;
  const h = createPlayerHarness({
    queue: [],
    userQueue: [],
    idx: -1,
    repeat: 0,
    autoplayEnabled: true,
    fetchAutoplayCandidates: async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 20));
      return [makeTrack('ap-empty-1'), makeTrack('ap-empty-2')];
    },
  });
  h.state.currentTrack = makeTrack('solo-track');

  // Call player.next() on empty queue -> must trigger Autoplay
  h.player.next(true);
  // Concurrent triggerQueueEndAutoplay call while first is in flight -> must deduplicate
  const concurrent = h.player.triggerQueueEndAutoplay();
  await concurrent;
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(fetchCount, 1, 'Concurrent Autoplay end-of-queue triggers must deduplicate to 1 fetch');
  assert.equal(h.state.currentTrack.id, 'ap-empty-1', 'Empty-queue next() must play fetched Autoplay track');
  assert.deepEqual(h.state.autoplayQueue.map((t) => t.id), ['ap-empty-2']);
});

test('Solution 4: shared collection Play All delegates to player.playCollection instead of mutating queue directly', () => {
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
  const start = uiSrc.indexOf('_renderSharedCollectionView:');
  assert.notEqual(start, -1, 'Expected _renderSharedCollectionView in src/js/ui.js');
  const snippet = uiSrc.slice(start, start + 8000);
  assert.match(
    snippet,
    /player\.playCollection\(songs,\s*0,\s*name,\s*\{\s*clearUserQueue:\s*true\s*\}\)/,
    'Shared collection Play All must delegate to player.playCollection'
  );
});

