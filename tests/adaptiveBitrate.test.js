const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const saavnClient = require('../lib/saavnClient');
const { withDualAliases } = require('../lib/recommendationHelpers');
const { MockStorage, MockElement, MockDocument } = require('./testHarness');

const ROOT = path.resolve(__dirname, '..');
const API_JS = fs.readFileSync(path.join(ROOT, 'src/js/api.js'), 'utf8');
const STATE_JS = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
const PLAYER_JS = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function makeRawSong(id = 's1') {
  return {
    id,
    name: `Track ${id}`,
    duration: 210,
    artists: { primary: [{ name: 'Arijit Singh' }] },
    image: [
      { quality: '50x50', url: `https://img.example.com/${id}-50.jpg` },
      { quality: '150x150', url: `https://img.example.com/${id}-150.jpg` },
      { quality: '500x500', url: `https://img.example.com/${id}-500.jpg` },
    ],
    downloadUrl: [
      { quality: '12kbps', url: `https://aac.saavncdn.com/${id}_12.mp4` },
      { quality: '48kbps', url: `https://aac.saavncdn.com/${id}_48.mp4` },
      { quality: '96kbps', url: `https://aac.saavncdn.com/${id}_96.mp4` },
      { quality: '160kbps', url: `https://aac.saavncdn.com/${id}_160.mp4` },
      { quality: '320kbps', url: `https://aac.saavncdn.com/${id}_320.mp4` },
    ],
  };
}

function createFakeAudio() {
  const listeners = new Map();
  const audio = {
    src: '',
    crossOrigin: '',
    preload: 'auto',
    currentTime: 0,
    duration: 210,
    paused: true,
    ended: false,
    loop: false,
    volume: 1,
    playbackRate: 1,
    error: null,
    loadCalls: 0,
    playCalls: 0,
    pauseCalls: 0,
    attributes: new Map(),
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    removeAttribute(k) {
      this.attributes.delete(k);
      if (k === 'src') this.src = '';
      if (k === 'crossorigin') this.crossOrigin = '';
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(type, payload = {}) {
      const list = [...(listeners.get(type) || [])];
      for (const fn of list) fn.call(audio, { type, ...payload });
    },
    load() {
      this.loadCalls++;
    },
    async play() {
      this.playCalls++;
      this.paused = false;
      return undefined;
    },
    pause() {
      this.pauseCalls++;
      this.paused = true;
    },
  };
  return audio;
}

function createClientSandbox({
  savedQuality = null,
  connection = undefined,
  fetchImpl = null,
  downloadedIds = new Set(),
  offlineUrls = new Map(),
  useFakeTimers = false,
} = {}) {
  const localStorage = new MockStorage();
  if (savedQuality !== null) localStorage.setItem('audioQuality', savedQuality);

  const audio = createFakeAudio();
  const preloadAudio = createFakeAudio();

  const doc = new MockDocument();
  doc.elements.set('audio-el', audio);
  doc.elements.set('seek-bar', new MockElement('input', 'seek-bar'));
  doc.elements.set('seek-current-time', new MockElement('span', 'seek-current-time'));
  doc.elements.set('seek-duration-time', new MockElement('span', 'seek-duration-time'));
  doc.elements.set('seek-tooltip', new MockElement('div', 'seek-tooltip'));
  doc.elements.set('seek-bar-track', new MockElement('div', 'seek-bar-track'));
  doc.elements.set('viz-canvas', new MockElement('canvas', 'viz-canvas'));
  doc.elements.set('player-footer', new MockElement('div', 'player-footer'));
  doc.elements.set('queue-wrapper', new MockElement('div', 'queue-wrapper'));
  doc.elements.set('view-search', new MockElement('div', 'view-search'));
  doc.elements.set('view-home', new MockElement('div', 'view-home'));
  doc.elements.get('view-search').classList.add('hidden');
  doc.elements.get('view-home').classList.add('hidden');

  const scheduledTimers = new Map();
  let nextTimerId = 1;
  const fakeSetTimeout = (fn, ms = 0) => {
    const id = nextTimerId++;
    scheduledTimers.set(id, { fn, ms, cleared: false });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const entry = scheduledTimers.get(id);
    if (entry) entry.cleared = true;
    scheduledTimers.delete(id);
  };
  const flushTimersByMinMs = (minMs = 0) => {
    const entries = Array.from(scheduledTimers.entries())
      .filter(([, e]) => !e.cleared && e.ms >= minMs)
      .sort((a, b) => a[1].ms - b[1].ms);
    for (const [id, entry] of entries) {
      if (entry.cleared) continue;
      scheduledTimers.delete(id);
      entry.fn();
    }
  };

  const nav = {
    onLine: true,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    platform: 'Win32',
    maxTouchPoints: 0,
  };
  if (connection !== undefined) nav.connection = connection;

  const uiStub = {
    updatePlayBtn: () => {},
    setPlayerLoading: () => {},
    updateMetadata: () => {},
    enableControls: () => {},
    renderQueue: () => {},
    renderHistory: () => {},
    showToast: () => {},
    updateAlbumCarouselPeeks: () => {},
  };

  const offlineStoreStub = {
    isDownloaded: (id) => downloadedIds.has(String(id)),
    getPlayUrl: async (id) => offlineUrls.get(String(id)) || null,
  };

  const windowObj = {
    localStorage,
    document: doc,
    navigator: nav,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    ui: uiStub,
  };

  const sandbox = {
    window: windowObj,
    self: windowObj,
    document: doc,
    localStorage,
    navigator: nav,
    Audio: function MockPreloadAudio() { return preloadAudio; },
    FALLBACK_ART: 'DTunes.svg',
    sanitizeImageUrl: (u) => u || 'DTunes.svg',
    utils: {
      decodeHtml: (s) => String(s || ''),
      deduplicateSongs: (list) => list,
      areDuplicateTracks: () => false,
      formatTime: (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`,
    },
    ui: uiStub,
    offlineStore: offlineStoreStub,
    isAudioContextInitialized: true,
    audioContext: null,
    setupAudioContext: () => {},
    applyEqualizer: () => {},
    currentProgress: 0,
    songStore: new Map(),
    homeView: {
      renderRecentlyPlayed: () => {},
      autoplayNextIntelligentTracks: async () => false,
    },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: [] }) })),
    AbortController,
    URLSearchParams,
    console,
    setTimeout: useFakeTimers ? fakeSetTimeout : setTimeout,
    clearTimeout: useFakeTimers ? fakeClearTimeout : clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  };

  vm.createContext(sandbox);
  vm.runInContext(API_JS, sandbox);
  vm.runInContext(STATE_JS, sandbox);
  vm.runInContext(PLAYER_JS, sandbox);
  vm.runInContext('this.jiosaavnAPI = jiosaavnAPI; this.state = state; this.player = player;', sandbox);

  // Wire ui.updateSettings like src/js/ui.js
  sandbox.ui.updateSettings = (key, val) => {
    if (key === 'quality') {
      const normalized = (val === 'low' || val === 'medium' || val === 'high') ? val : 'high';
      sandbox.state.quality = normalized;
      localStorage.setItem('audioQuality', normalized);
      if (sandbox.player && typeof sandbox.player.handleQualityChange === 'function') {
        return sandbox.player.handleQualityChange(normalized);
      }
    }
  };

  return {
    sandbox,
    audio,
    preloadAudio,
    localStorage,
    flushTimersByMinMs,
    scheduledTimers,
  };
}

test('Requirement 1 & 2: Client and server normalizeSong preserve streamUrls (low/medium/high) and withDualAliases forwards it', () => {
  const raw = makeRawSong('track-multi');

  // Server normalization (lib/saavnClient.js)
  const serverNorm = saavnClient.normalizeSong(raw);
  assert.deepEqual(serverNorm.streamUrls, {
    low: 'https://aac.saavncdn.com/track-multi_96.mp4',
    medium: 'https://aac.saavncdn.com/track-multi_160.mp4',
    high: 'https://aac.saavncdn.com/track-multi_320.mp4',
  });
  assert.equal(serverNorm.url, 'https://aac.saavncdn.com/track-multi_320.mp4');
  assert.equal(serverNorm.play_url, 'https://aac.saavncdn.com/track-multi_320.mp4');

  // withDualAliases passthrough (lib/recommendationHelpers.js)
  const aliased = withDualAliases(serverNorm);
  assert.deepEqual(aliased.streamUrls, serverNorm.streamUrls);

  // Client normalization (src/js/api.js)
  const { sandbox } = createClientSandbox({ savedQuality: 'medium' });
  const clientNorm = sandbox.jiosaavnAPI.normalizeSong(raw);
  assert.deepEqual({ ...clientNorm.streamUrls }, {
    low: 'https://aac.saavncdn.com/track-multi_96.mp4',
    medium: 'https://aac.saavncdn.com/track-multi_160.mp4',
    high: 'https://aac.saavncdn.com/track-multi_320.mp4',
  });
  assert.equal(clientNorm.url, 'https://aac.saavncdn.com/track-multi_160.mp4');
  assert.equal(sandbox.jiosaavnAPI.resolveStreamUrl(clientNorm, 'low'), 'https://aac.saavncdn.com/track-multi_96.mp4');
  assert.equal(sandbox.jiosaavnAPI.resolveStreamUrl(clientNorm, 'high'), 'https://aac.saavncdn.com/track-multi_320.mp4');
});

test('Requirement 3: Client API cache keys are quality-agnostic and avoid redundant fetches when quality changes', async () => {
  let fetchCount = 0;
  const raw = makeRawSong('cache-1');
  const fetchImpl = async (url) => {
    fetchCount++;
    if (String(url).includes('/songs/cache-1/suggestions')) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: [makeRawSong('sug-1')] }) };
    }
    if (String(url).includes('/albums?id=alb-1')) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'alb-1', name: 'Album', songs: [raw] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, data: [raw] }) };
  };

  const { sandbox } = createClientSandbox({ savedQuality: 'high', fetchImpl });

  const s1 = await sandbox.jiosaavnAPI.getSong('cache-1');
  assert.equal(fetchCount, 1);
  assert.ok(s1.streamUrls.low && s1.streamUrls.medium && s1.streamUrls.high);

  // Changing quality must hit the cache with zero extra fetches
  sandbox.state.quality = 'low';
  const s2 = await sandbox.jiosaavnAPI.getSong('cache-1');
  assert.equal(fetchCount, 1);
  assert.equal(s2.streamUrls.low, 'https://aac.saavncdn.com/cache-1_96.mp4');

  // Same for albums and suggestions
  await sandbox.jiosaavnAPI.getAlbum('alb-1');
  sandbox.state.quality = 'medium';
  await sandbox.jiosaavnAPI.getAlbum('alb-1');
  assert.equal(fetchCount, 2);

  await sandbox.jiosaavnAPI.getSongSuggestions('cache-1', 10);
  sandbox.state.quality = 'high';
  await sandbox.jiosaavnAPI.getSongSuggestions('cache-1', 10);
  assert.equal(fetchCount, 3);
});

test('Requirement 4: Network-aware initial quality selection via navigator.connection when no localStorage preference exists', () => {
  const slow2g = createClientSandbox({ connection: { effectiveType: 'slow-2g', saveData: false } });
  assert.equal(slow2g.sandbox.state.quality, 'low');
  assert.equal(slow2g.localStorage.getItem('audioQuality'), null);

  const conn2g = createClientSandbox({ connection: { effectiveType: '2g', saveData: false } });
  assert.equal(conn2g.sandbox.state.quality, 'low');

  const saveData = createClientSandbox({ connection: { effectiveType: '4g', saveData: true } });
  assert.equal(saveData.sandbox.state.quality, 'low');

  const conn3g = createClientSandbox({ connection: { effectiveType: '3g', saveData: false } });
  assert.equal(conn3g.sandbox.state.quality, 'medium');

  const conn4g = createClientSandbox({ connection: { effectiveType: '4g', saveData: false } });
  assert.equal(conn4g.sandbox.state.quality, 'high');

  const unsupported = createClientSandbox({ connection: undefined });
  assert.equal(unsupported.sandbox.state.quality, 'high');

  // Explicit saved preference overrides navigator.connection
  const savedOverride = createClientSandbox({ savedQuality: 'high', connection: { effectiveType: '2g', saveData: true } });
  assert.equal(savedOverride.sandbox.state.quality, 'high');
});

test('Requirement 5a: Prolonged stalled event steps down 320 -> 160 -> 96 kbps at current position without skipping or overwriting localStorage', async () => {
  const { sandbox, audio, localStorage, flushTimersByMinMs } = createClientSandbox({
    savedQuality: 'high',
    useFakeTimers: true,
  });

  const track = sandbox.jiosaavnAPI.normalizeSong(makeRawSong('stall-track'));
  let nextCalled = false;
  sandbox.player.next = () => { nextCalled = true; };

  await sandbox.player.playDirect(track);
  assert.equal(audio.src, 'https://aac.saavncdn.com/stall-track_320.mp4');
  assert.equal(sandbox.state.playing, true);

  // Advance playback to 42.5s and trigger prolonged stall #1
  audio.currentTime = 42.5;
  audio.dispatchEvent('stalled');
  flushTimersByMinMs(3500);
  for (let i = 0; i < 6; i++) await Promise.resolve();

  assert.equal(audio.src, 'https://aac.saavncdn.com/stall-track_160.mp4');
  assert.equal(audio.currentTime, 42.5);
  assert.equal(sandbox.state._activeStreamTier, 'medium');
  assert.equal(sandbox.state.quality, 'high');
  assert.equal(localStorage.getItem('audioQuality'), 'high');
  assert.equal(nextCalled, false);

  // Trigger prolonged stall #2 -> steps down to 96 kbps
  audio.currentTime = 43.0;
  audio.dispatchEvent('waiting');
  flushTimersByMinMs(3500);
  for (let i = 0; i < 6; i++) await Promise.resolve();

  assert.equal(audio.src, 'https://aac.saavncdn.com/stall-track_96.mp4');
  assert.equal(audio.currentTime, 43.0);
  assert.equal(sandbox.state._activeStreamTier, 'low');
  assert.equal(sandbox.state.quality, 'high');
  assert.equal(localStorage.getItem('audioQuality'), 'high');
  assert.equal(nextCalled, false);
});

test('Requirement 5b: Media error steps down 320 -> 160 -> 96 kbps before API refresh or skipping; legacy tracks fall back to single getSong', async () => {
  let getSongCalls = 0;
  const fetchImpl = async (url) => {
    getSongCalls++;
    const match = String(url).match(/\/songs\/([^/?]+)/);
    const id = match ? match[1] : 'err-track';
    return { ok: true, status: 200, json: async () => ({ success: true, data: [makeRawSong(id)] }) };
  };

  const { sandbox, audio, localStorage } = createClientSandbox({ savedQuality: 'high', fetchImpl });
  let nextCalled = false;
  sandbox.player.next = () => { nextCalled = true; };

  const track = sandbox.jiosaavnAPI.normalizeSong(makeRawSong('err-track'));
  await sandbox.player.playDirect(track);
  // Wait for background getSong in playDirect to settle
  await new Promise((r) => setTimeout(r, 10));
  const baselineGetSong = getSongCalls;

  audio.currentTime = 65.2;
  audio.error = { code: 2 }; // MEDIA_ERR_NETWORK
  audio.dispatchEvent('error');
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(audio.src, 'https://aac.saavncdn.com/err-track_160.mp4');
  assert.equal(audio.currentTime, 65.2);
  assert.equal(getSongCalls, baselineGetSong, 'Should not call API when stepping down via streamUrls');
  assert.equal(nextCalled, false);
  assert.equal(localStorage.getItem('audioQuality'), 'high');

  // Second error steps down to 96 kbps
  audio.currentTime = 65.2;
  audio.error = { code: 2 };
  audio.dispatchEvent('error');
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(audio.src, 'https://aac.saavncdn.com/err-track_96.mp4');
  assert.equal(audio.currentTime, 65.2);
  assert.equal(nextCalled, false);

  // Legacy track without streamUrls continues playing via track.url and uses a single getSong refresh on error
  const { sandbox: legacySandbox, audio: legacyAudio } = createClientSandbox({ savedQuality: 'high' });
  let legacyApiCalls = 0;
  legacySandbox.jiosaavnAPI.getSong = async (id) => {
    legacyApiCalls++;
    return {
      id,
      name: 'Legacy Song',
      artist: 'Artist',
      url: 'https://aac.saavncdn.com/legacy-1_320.mp4',
      streamUrls: {
        low: 'https://aac.saavncdn.com/legacy-1_96.mp4',
        medium: 'https://aac.saavncdn.com/legacy-1_160.mp4',
        high: 'https://aac.saavncdn.com/legacy-1_320.mp4',
      },
    };
  };
  legacySandbox.state.currentTrack = { id: 'legacy-1', name: 'Legacy Song', url: 'https://aac.saavncdn.com/legacy-old.mp4' };
  legacySandbox.state.playing = true;
  legacySandbox.state._audioRetryCount = 2;
  legacyAudio.src = 'https://aac.saavncdn.com/legacy-old.mp4';
  legacyAudio.paused = false;
  legacyAudio.currentTime = 18.5;
  legacyAudio.error = { code: 2 };

  legacyAudio.dispatchEvent('error');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(legacyApiCalls, 1);
  assert.equal(legacyAudio.src, 'https://aac.saavncdn.com/legacy-1_320.mp4');
  assert.equal(legacyAudio.currentTime, 18.5);
});

test('Requirement 6: Manual quality change hot-swaps active stream at currentTime, updates queues & preloadAudio with zero API calls, and preserves pause state', async () => {
  let apiCalls = 0;
  const fetchImpl = async () => {
    apiCalls++;
    return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
  };
  const { sandbox, audio, preloadAudio } = createClientSandbox({ savedQuality: 'high', fetchImpl });

  const t1 = sandbox.jiosaavnAPI.normalizeSong(makeRawSong('q1'));
  const t2 = sandbox.jiosaavnAPI.normalizeSong(makeRawSong('q2'));
  const uq1 = sandbox.jiosaavnAPI.normalizeSong(makeRawSong('uq1'));

  sandbox.state.queue = [t1, t2];
  sandbox.state.userQueue = [uq1];
  sandbox.state.idx = 0;

  await sandbox.player.playDirect(t1);
  await new Promise((r) => setTimeout(r, 10));
  const baselineCalls = apiCalls;

  assert.equal(audio.src, 'https://aac.saavncdn.com/q1_320.mp4');
  assert.equal(preloadAudio.src, 'https://aac.saavncdn.com/uq1_320.mp4');

  // Active playback -> switch to low
  audio.currentTime = 77.4;
  await sandbox.ui.updateSettings('quality', 'low');
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(apiCalls, baselineCalls, 'Manual quality switch must make zero extra API calls when streamUrls exist');
  assert.equal(audio.src, 'https://aac.saavncdn.com/q1_96.mp4');
  assert.equal(audio.currentTime, 77.4);
  assert.equal(sandbox.state.playing, true);
  assert.equal(audio.paused, false);
  assert.equal(sandbox.state.queue[1].url, 'https://aac.saavncdn.com/q2_96.mp4');
  assert.equal(sandbox.state.userQueue[0].url, 'https://aac.saavncdn.com/uq1_96.mp4');
  assert.equal(preloadAudio.src, 'https://aac.saavncdn.com/uq1_96.mp4');

  // Paused playback -> switch to medium preserves paused state
  sandbox.player.togglePlay(); // pause
  assert.equal(sandbox.state.playing, false);
  assert.equal(audio.paused, true);
  const playCallsBefore = audio.playCalls;
  audio.currentTime = 80.1;

  await sandbox.ui.updateSettings('quality', 'medium');
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(audio.src, 'https://aac.saavncdn.com/q1_160.mp4');
  assert.equal(audio.currentTime, 80.1);
  assert.equal(sandbox.state.playing, false);
  assert.equal(audio.paused, true);
  assert.equal(audio.playCalls, playCallsBefore, 'Paused track must not auto-play after quality switch');
});

test('Constraint 1 & Acceptance Criterion 5: Offline downloaded track is never interrupted on quality change or stall, while future online queue items still update', async () => {
  const downloadedIds = new Set(['off-1']);
  const offlineUrls = new Map([['off-1', 'blob:https://tunes.d-verse.in/offline-blob-1']]);

  const { sandbox, audio, preloadAudio, flushTimersByMinMs } = createClientSandbox({
    savedQuality: 'high',
    downloadedIds,
    offlineUrls,
    useFakeTimers: true,
  });

  const offlineTrack = sandbox.jiosaavnAPI.normalizeSong(makeRawSong('off-1'));
  const onlineNext = sandbox.jiosaavnAPI.normalizeSong(makeRawSong('on-2'));

  sandbox.state.queue = [offlineTrack, onlineNext];
  sandbox.state.idx = 0;

  await sandbox.player.playDirect(offlineTrack);
  assert.equal(audio.src, 'blob:https://tunes.d-verse.in/offline-blob-1');
  const loadCallsBefore = audio.loadCalls;

  // Manual quality change leaves offline blob playing without reloading, while updating onlineNext & preloadAudio
  await sandbox.ui.updateSettings('quality', 'low');
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(audio.src, 'blob:https://tunes.d-verse.in/offline-blob-1');
  assert.equal(audio.loadCalls, loadCallsBefore, 'Offline active audio must not reload');
  assert.equal(sandbox.state.queue[1].url, 'https://aac.saavncdn.com/on-2_96.mp4');
  assert.equal(preloadAudio.src, 'https://aac.saavncdn.com/on-2_96.mp4');

  // Simulated stall on offline track must never step down to network URL
  audio.dispatchEvent('stalled');
  flushTimersByMinMs(3500);
  await Promise.resolve();
  assert.equal(audio.src, 'blob:https://tunes.d-verse.in/offline-blob-1');
});

test('Requirement 7: Settings Audio Quality helper copy in index.html does not claim next-track-only application', () => {
  assert.doesNotMatch(INDEX_HTML, /applied to next track/i);
  assert.match(INDEX_HTML, /id="setting-audio-quality"/);
  assert.match(INDEX_HTML, /switches immediately/i);
});
