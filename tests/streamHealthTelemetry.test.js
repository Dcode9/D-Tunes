'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const {
  validateStreamHealthBatch,
  STREAM_HEALTH_EVENT_TYPES,
  STREAM_HEALTH_MAX_BATCH_EVENTS,
  STREAM_HEALTH_MAX_BODY_BYTES,
} = require('../lib/apiSecurity');
const {
  STREAM_HEALTH_TABLE,
  resolveSupabaseWriteConfig,
  resolveSupabaseAuthConfig,
  resolveSessionType,
  persistStreamHealthEvents,
  ingestStreamHealthBatch,
} = require('../lib/streamHealthTelemetry');
const store = require('../lib/jsonStore');
const serverHandler = require('../server');
const vercelHandler = require('../api/index');

const ROOT = path.join(__dirname, '..');
const streamHealthClientSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'streamHealthClient.js'), 'utf8');
const playerSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');
const migrationSource = fs.readFileSync(path.join(ROOT, 'db', 'migrations', '010_stream_health_telemetry.sql'), 'utf8');

function createMockReqRes({ method = 'POST', url = '/api/telemetry/stream-health', headers = {}, body = null, remoteAddress = null } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', ...headers };
  if (remoteAddress) {
    req.socket = { remoteAddress };
  }
  req.resume = () => {};
  if (body !== null && typeof body === 'object' && !Buffer.isBuffer(body)) {
    req.body = body;
  }

  const res = {
    statusCode: 200,
    headers: {},
    bodyChunks: [],
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    writeHead(status, statusMsgOrHeaders, maybeHeaders) {
      this.statusCode = status;
      const hdrs = typeof statusMsgOrHeaders === 'object' ? statusMsgOrHeaders : maybeHeaders;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          this.headers[String(k).toLowerCase()] = v;
        }
      }
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      this.ended = true;
    },
    json() {
      return JSON.parse(Buffer.concat(this.bodyChunks).toString('utf8'));
    },
  };

  return { req, res };
}

async function invokeHandler(handler, { method = 'POST', url = '/api/telemetry/stream-health', headers = {}, rawBody = null, body = null, remoteAddress = null } = {}) {
  const { req, res } = createMockReqRes({ method, url, headers, body, remoteAddress });
  const promise = handler(req, res);
  if (rawBody !== null) {
    setImmediate(() => {
      req.emit('data', Buffer.from(rawBody, 'utf8'));
      req.emit('end');
    });
  } else if (body === null) {
    setImmediate(() => req.emit('end'));
  }
  await promise;
  return res;
}

function loadStreamHealthClient({
  sendBeacon = null,
  fetchImpl = null,
  onLine = true,
  isOfflineFn = null,
  jiosaavnApi = 'https://jiosaavn-api-taupe-phi.vercel.app/api',
  desktop = false,
  standalone = false,
  userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  accessToken = null,
} = {}) {
  const windowListeners = new Map();
  const docListeners = new Map();
  const intervals = [];

  const sandboxWindow = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    matchMedia: (query) => ({ matches: standalone && query.includes('standalone') }),
  };
  if (isOfflineFn) sandboxWindow.__dtunesIsOffline = isOfflineFn;
  if (desktop) sandboxWindow.dtunesDesktop = {};
  if (accessToken) sandboxWindow.cloudLibrary = { session: { access_token: accessToken } };

  const sandboxDocument = {
    visibilityState: 'visible',
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  const sandboxNavigator = {
    onLine,
    userAgent,
    platform: 'Win32',
    maxTouchPoints: 0,
  };
  if (typeof sendBeacon === 'function') {
    sandboxNavigator.sendBeacon = sendBeacon;
  }

  class MockBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts && opts.type ? opts.type : '';
      this.textContent = parts.join('');
    }
  }

  const sandbox = {
    window: sandboxWindow,
    document: sandboxDocument,
    navigator: sandboxNavigator,
    fetch: fetchImpl,
    Blob: MockBlob,
    JIOSAAVN_API: jiosaavnApi,
    URL: global.URL,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Promise,
    setInterval(fn, ms) {
      const handle = { fn, ms, cleared: false };
      intervals.push(handle);
      return handle;
    },
    clearInterval(handle) {
      if (handle) handle.cleared = true;
    },
    console: { warn() {}, log() {}, error() {} },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(streamHealthClientSource, sandbox, { filename: 'streamHealthClient.js' });

  return {
    telemetry: sandboxWindow.streamHealthTelemetry,
    window: sandboxWindow,
    document: sandboxDocument,
    navigator: sandboxNavigator,
    intervals,
    emitWindow(type) {
      for (const fn of windowListeners.get(type) || []) fn();
    },
    emitDocument(type) {
      for (const fn of docListeners.get(type) || []) fn();
    },
  };
}

test('validateStreamHealthBatch accepts all 6 valid event types and strips unsafe/PII fields', () => {
  const allTypes = Array.from(STREAM_HEALTH_EVENT_TYPES);
  assert.deepEqual(allTypes.sort(), [
    'buffer_stall',
    'forced_skip',
    'media_error',
    'play_failure',
    'retry_attempt',
    'time_to_first_audio',
  ]);

  const result = validateStreamHealthBatch({
    events: [
      {
        eventType: 'media_error',
        trackId: 'track-123',
        errorCode: 2,
        errorReason: 'audio_element_error',
        retryCount: 1,
        upstreamHost: 'https://jiosaavn-api-taupe-phi.vercel.app/api/songs?token=secret123',
        isOnline: true,
        isOfflineTrack: false,
        platform: 'pwa',
        clientVersion: '1.5.0',
        timestamp: '2026-12-12T20:00:00.000Z',
        userAgent: 'Mozilla/5.0 SHOULD_BE_DROPPED',
        email: 'pii@example.com',
      },
      {
        eventType: 'buffer_stall',
        trackId: 'track-123',
        stallDurationMs: 1450.7,
        isOnline: false,
        platform: 'unknown-platform',
      },
    ],
  });

  assert.equal(result.ok, true);
  assert.equal(result.events.length, 2);
  assert.equal(result.events[0].upstreamHost, 'jiosaavn-api-taupe-phi.vercel.app');
  assert.equal(result.events[0].errorCode, 2);
  assert.equal(result.events[0].platform, 'pwa');
  assert.equal('userAgent' in result.events[0], false);
  assert.equal('email' in result.events[0], false);
  assert.equal(result.events[1].stallDurationMs, 1451);
  assert.equal(result.events[1].platform, 'web');
});

test('validateStreamHealthBatch rejects malformed payloads, invalid event types, prototype pollution, and oversized batches', () => {
  assert.equal(validateStreamHealthBatch(null).ok, false);
  assert.equal(validateStreamHealthBatch({}).ok, false);
  assert.equal(validateStreamHealthBatch({ events: [] }).ok, false);
  assert.equal(validateStreamHealthBatch({ events: 'nope' }).ok, false);
  assert.equal(validateStreamHealthBatch({ events: [{ eventType: 'play_start' }] }).ok, false);
  assert.equal(validateStreamHealthBatch({ events: [{ eventType: 'unknown_event' }] }).ok, false);
  assert.equal(
    validateStreamHealthBatch(JSON.parse('{"__proto__":{"polluted":true},"events":[{"eventType":"media_error"}]}')).ok,
    false
  );

  const oversized = Array.from({ length: STREAM_HEALTH_MAX_BATCH_EVENTS + 1 }, () => ({
    eventType: 'buffer_stall',
    stallDurationMs: 500,
  }));
  assert.equal(validateStreamHealthBatch({ events: oversized }).ok, false);
});

test('persistStreamHealthEvents posts sanitized rows to Supabase PostgREST and fails gracefully on errors', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 201 };
  };

  const validation = validateStreamHealthBatch({
    events: [
      {
        eventType: 'forced_skip',
        trackId: 's-42',
        errorCode: 4,
        retryCount: 3,
        upstreamHost: 'https://cdn.example.com/audio.mp4?sig=abc',
        isOnline: true,
        platform: 'desktop',
        clientVersion: '1.5.0',
      },
    ],
  });

  const persisted = await persistStreamHealthEvents(
    validation.events,
    { sessionType: 'authenticated' },
    { fetch: mockFetch, supabaseUrl: 'https://proj.supabase.co', supabaseKey: 'test-key' }
  );

  assert.equal(persisted.persisted, true);
  assert.equal(persisted.count, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://proj.supabase.co/rest/v1/${STREAM_HEALTH_TABLE}`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.prefer, 'return=minimal');
  const rows = JSON.parse(calls[0].init.body);
  assert.equal(rows[0].event_type, 'forced_skip');
  assert.equal(rows[0].track_id, 's-42');
  assert.equal(rows[0].error_code, 4);
  assert.equal(rows[0].retry_count, 3);
  assert.equal(rows[0].upstream_host, 'cdn.example.com');
  assert.equal(rows[0].session_type, 'authenticated');

  // Network failure degrades gracefully without throwing
  const failed = await persistStreamHealthEvents(
    validation.events,
    { sessionType: 'anonymous' },
    { fetch: async () => { throw new Error('network down'); }, supabaseUrl: 'https://proj.supabase.co', supabaseKey: 'test-key' }
  );
  assert.equal(failed.persisted, false);
});

test('POST /api/telemetry/stream-health returns 202 for valid batches, 400 for invalid, 413 for oversized, and works via Vercel wrapper', async () => {
  const beforeEventsCount = store.load().user_events.length;

  // Valid anonymous batch via server.js
  const resOk = await invokeHandler(serverHandler, {
    rawBody: JSON.stringify({
      events: [
        { eventType: 'media_error', trackId: 't1', errorCode: 2, retryCount: 1, upstreamHost: 'jiosaavn-api-taupe-phi.vercel.app', isOnline: true, platform: 'web' },
        { eventType: 'buffer_stall', trackId: 't1', stallDurationMs: 2200, isOnline: true, platform: 'web' },
      ],
    }),
  });
  assert.equal(resOk.statusCode, 202);
  assert.equal(resOk.json().accepted, 2);

  // Valid batch via Vercel api/index.js wrapper
  const resVercel = await invokeHandler(vercelHandler, {
    body: {
      events: [{ eventType: 'time_to_first_audio', trackId: 't2', timeToFirstAudioMs: 310, isOnline: true, platform: 'pwa' }],
    },
  });
  assert.equal(resVercel.statusCode, 202);
  assert.equal(resVercel.json().accepted, 1);

  // Invalid event type -> 400
  const resInvalidType = await invokeHandler(serverHandler, {
    rawBody: JSON.stringify({ events: [{ eventType: 'play_start', trackId: 't1' }] }),
  });
  assert.equal(resInvalidType.statusCode, 400);

  // Malformed JSON -> 400
  const resBadJson = await invokeHandler(serverHandler, {
    rawBody: '{not valid json',
  });
  assert.equal(resBadJson.statusCode, 400);

  // Oversized payload -> 413
  const hugePayload = JSON.stringify({
    events: [{ eventType: 'media_error', trackId: 'x'.repeat(STREAM_HEALTH_MAX_BODY_BYTES + 1024) }],
  });
  const resTooLarge = await invokeHandler(serverHandler, {
    rawBody: hugePayload,
    headers: { 'content-length': String(Buffer.byteLength(hugePayload, 'utf8')) },
  });
  assert.equal(resTooLarge.statusCode, 413);

  // Strict isolation: user_events in jsonStore must be untouched
  assert.equal(store.load().user_events.length, beforeEventsCount);

  // Existing /api/music/event still rejects stream health event types with 400
  const resTasteReject = await invokeHandler(serverHandler, {
    url: '/api/music/event',
    rawBody: JSON.stringify({ userId: 'u1', eventType: 'media_error', songSaavnId: 't1' }),
  });
  assert.equal(resTasteReject.statusCode, 400);
});

test('ingestStreamHealthBatch accepts both authenticated and anonymous sessions', async () => {
  const captured = [];
  const fakeFetch = async (url, init) => {
    captured.push(JSON.parse(init.body));
    return { ok: true, status: 201 };
  };

  const anonRes = await ingestStreamHealthBatch(
    { events: [{ eventType: 'play_failure', trackId: 't1' }] },
    {},
    { fetch: fakeFetch, supabaseUrl: 'https://proj.supabase.co', supabaseKey: 'k' }
  );
  assert.equal(anonRes.status, 202);
  assert.equal(captured[0][0].session_type, 'anonymous');

  const authRes = await ingestStreamHealthBatch(
    { events: [{ eventType: 'play_failure', trackId: 't2' }] },
    { authorization: 'Bearer valid.jwt.token.here.1234567890' },
    {
      fetch: fakeFetch,
      supabaseUrl: 'https://proj.supabase.co',
      supabaseKey: 'k',
      verifySupabaseJwt: async () => 'user-uuid-1',
    }
  );
  assert.equal(authRes.status, 202);
  assert.equal(captured[1][0].session_type, 'authenticated');
});

test('streamHealthClient batches events, flushes on max size, interval, and unload via sendBeacon with fetch keepalive fallback', () => {
  const beacons = [];
  const fetches = [];
  const env = loadStreamHealthClient({
    sendBeacon: (url, body) => {
      beacons.push({ url, body: body.textContent || body });
      return true;
    },
    fetchImpl: async (url, init) => {
      fetches.push({ url, init });
      return { ok: true, status: 202 };
    },
  });

  // Record 2 events -> queued, interval started
  env.telemetry.record('media_error', { trackId: 't1', errorCode: 2, retryCount: 1 });
  env.telemetry.record('buffer_stall', { trackId: 't1', stallDurationMs: 1200 });
  assert.equal(env.telemetry.getQueueLength(), 2);
  assert.equal(beacons.length, 0);
  assert.equal(env.intervals.length, 1);

  // Hiding tab flushes via sendBeacon
  env.document.visibilityState = 'hidden';
  env.emitDocument('visibilitychange');
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].url, '/api/telemetry/stream-health');
  const sentPayload = JSON.parse(beacons[0].body);
  assert.equal(sentPayload.events.length, 2);
  assert.equal(sentPayload.events[0].upstreamHost, 'jiosaavn-api-taupe-phi.vercel.app');
  assert.equal(env.telemetry.getQueueLength(), 0);

  // Fallback to fetch with keepalive when sendBeacon returns false
  const fallbackFetches = [];
  const fallbackEnv = loadStreamHealthClient({
    sendBeacon: () => false,
    fetchImpl: async (url, init) => {
      fallbackFetches.push({ url, init });
      return { ok: false, status: 500 };
    },
  });
  fallbackEnv.telemetry.record('play_failure', { trackId: 't9', errorReason: 'NotAllowedError' });
  fallbackEnv.emitWindow('pagehide');
  assert.equal(fallbackFetches.length, 1);
  assert.equal(fallbackFetches[0].url, '/api/telemetry/stream-health');
  assert.equal(fallbackFetches[0].init.keepalive, true);
  assert.equal(fallbackFetches[0].init.method, 'POST');

  // Auto-flush at MAX_BATCH_SIZE (20)
  const batchBeacons = [];
  const batchEnv = loadStreamHealthClient({
    sendBeacon: (url, body) => {
      batchBeacons.push(JSON.parse(body.textContent || body));
      return true;
    },
  });
  for (let i = 0; i < 20; i++) {
    batchEnv.telemetry.record('retry_attempt', { trackId: `t-${i}`, retryCount: 1 });
  }
  assert.equal(batchBeacons.length, 1);
  assert.equal(batchBeacons[0].events.length, 20);
  assert.equal(batchEnv.telemetry.getQueueLength(), 0);
});

test('streamHealthClient bounds in-memory queue when offline and fails silently on HTTP 500 / network errors', () => {
  const env = loadStreamHealthClient({
    onLine: false,
    sendBeacon: () => { throw new Error('beacon exploded'); },
    fetchImpl: async () => { throw new Error('network error'); },
  });

  for (let i = 0; i < 150; i++) {
    env.telemetry.record('buffer_stall', { trackId: `track-${i}`, stallDurationMs: 500 + i });
  }
  assert.equal(env.telemetry.getQueueLength(), env.telemetry.MAX_QUEUE_SIZE);
  const snapshot = env.telemetry.getQueueSnapshot();
  // Oldest 50 dropped; newest 100 retained
  assert.equal(snapshot[0].trackId, 'track-50');
  assert.equal(snapshot[snapshot.length - 1].trackId, 'track-149');

  // Flushing while offline does not throw
  assert.doesNotThrow(() => env.telemetry.flush());
});

test('player.js instrumentation queues media_error, retry_attempt, forced_skip, play_failure, buffer_stall, and time_to_first_audio without blocking playback', async () => {
  const audioListeners = new Map();
  const audioEl = {
    src: '',
    currentTime: 12,
    duration: 180,
    paused: true,
    ended: false,
    crossOrigin: 'anonymous',
    preload: 'auto',
    loop: false,
    error: null,
    setAttribute() {},
    removeAttribute() {},
    load() {},
    pause() { this.paused = true; },
    async play() { this.paused = false; },
    addEventListener(type, fn) {
      if (!audioListeners.has(type)) audioListeners.set(type, []);
      audioListeners.get(type).push(fn);
    },
    async emit(type) {
      for (const fn of audioListeners.get(type) || []) {
        await fn();
      }
    },
  };

  let nowMs = 1700000000000;
  let nextCalls = 0;
  const beacons = [];
  const windowListeners = new Map();
  const docListeners = new Map();

  const sandboxWindow = {
    devicePixelRatio: 1,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    matchMedia: () => ({ matches: false }),
  };

  const sandboxDocument = {
    visibilityState: 'visible',
    body: { classList: { add() {}, remove() {}, contains: () => false } },
    getElementById(id) {
      if (id === 'audio-el') return audioEl;
      return { classList: { add() {}, remove() {}, contains: () => true }, style: {} };
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  const state = {
    queue: [
      { id: 'song-1', name: 'Song 1', artist: 'Artist 1', url: 'https://cdn.test/1.mp3', duration: 180 },
      { id: 'song-2', name: 'Song 2', artist: 'Artist 2', url: 'https://cdn.test/2.mp3', duration: 200 },
    ],
    userQueue: [],
    playHistory: [],
    idx: 0,
    shuffle: false,
    repeat: 0,
    loaded: true,
    playing: true,
    loading: false,
    userPaused: false,
    currentTrack: { id: 'song-1', name: 'Song 1', artist: 'Artist 1', url: 'https://cdn.test/1.mp3', duration: 180 },
    _audioRetryCount: 0,
  };

  class MockBlob {
    constructor(parts) { this.textContent = parts.join(''); }
  }

  const sandbox = {
    window: sandboxWindow,
    document: sandboxDocument,
    navigator: {
      onLine: true,
      userAgent: 'Mozilla/5.0',
      platform: 'Win32',
      maxTouchPoints: 0,
      sendBeacon: (url, body) => {
        beacons.push({ url, payload: JSON.parse(body.textContent || body) });
        return true;
      },
    },
    Blob: MockBlob,
    Audio: class { setAttribute() {} load() {} },
    URL: global.URL,
    localStorage: { getItem: () => null, setItem() {} },
    JIOSAAVN_API: 'https://jiosaavn-api-taupe-phi.vercel.app/api',
    switchToNextApi: () => false,
    jiosaavnAPI: {
      isStreamingUrl: (u) => Boolean(u && String(u).startsWith('http')),
      getSong: async () => null,
      searchSongs: async () => [],
    },
    offlineStore: { isDownloaded: () => false },
    state,
    ui: {
      updatePlayBtn() {},
      setPlayerLoading() {},
      updateMetadata() {},
      renderQueue() {},
      enableControls() {},
      showToast() {},
      renderHistory() {},
    },
    persist: { save() {} },
    utils: { formatTime: () => '0:00' },
    recommendationEvents: {
      maybeRecordSkip() {},
      record() {},
      contextForTrack: () => ({ source: 'player' }),
    },
    applyEqualizer() {},
    setupAudioContext() {},
    isAudioContextInitialized: true,
    audioContext: { state: 'running', resume: async () => {} },
    currentProgress: 0,
    songStore: new Map(),
    homeView: { renderRecentlyPlayed() {} },
    cloudLibrary: { isSignedIn: () => false, flushPending() {}, syncNow() {}, flushPlaybackState() {} },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [nowMs])); }
      static now() { return nowMs; }
    },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    setInterval: () => ({ unref() {} }),
    clearInterval() {},
    console: { warn() {}, log() {}, error() {} },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(streamHealthClientSource, sandbox, { filename: 'streamHealthClient.js' });
  vm.runInContext(`${playerSource}\nglobalThis.__player = player;\nglobalThis.__requestPlay = requestPlay;`, sandbox, { filename: 'player.js' });

  const telemetry = sandboxWindow.streamHealthTelemetry;
  const playerObj = sandbox.__player;
  const origNext = playerObj.next;
  playerObj.next = (...args) => {
    nextCalls++;
    return origNext.apply(playerObj, args);
  };

  // 1. playDirect -> playing emits time_to_first_audio
  await playerObj.playDirect(state.queue[0]);
  nowMs += 420;
  await audioEl.emit('playing');

  // 2. waiting -> playing emits buffer_stall with duration
  await audioEl.emit('waiting');
  nowMs += 1350;
  await audioEl.emit('playing');

  // 3. audio error on retry 3 (exhausted) emits media_error, retry_attempt, and forced_skip
  state._audioRetryCount = 2;
  audioEl.error = { code: 2 };
  await audioEl.emit('error');
  assert.equal(nextCalls, 1);

  // 4. playDirect failure (no URL) emits play_failure
  await playerObj.playDirect({ id: 'bad-song', name: 'Bad', artist: 'X' });

  // 4b. requestPlay failure emits play_failure
  state.currentTrack = state.queue[0];
  audioEl.src = state.queue[0].url;
  const origPlay = audioEl.play;
  audioEl.play = async () => { throw new Error('NotAllowedError'); };
  await sandbox.__requestPlay();
  audioEl.play = origPlay;

  // 5. Closing tab during an active stall flushes both prior events and the in-progress stall via sendBeacon
  state.currentTrack = state.queue[0];
  await audioEl.emit('stalled');
  nowMs += 800;
  sandboxDocument.visibilityState = 'hidden';
  for (const fn of docListeners.get('visibilitychange') || []) fn();

  assert.equal(beacons.length, 1);
  const events = beacons[0].payload.events;
  const types = events.map((e) => e.eventType);
  assert.ok(types.includes('time_to_first_audio'), `Expected time_to_first_audio in ${types}`);
  assert.ok(types.includes('buffer_stall'), `Expected buffer_stall in ${types}`);
  assert.ok(types.includes('media_error'), `Expected media_error in ${types}`);
  assert.ok(types.includes('retry_attempt'), `Expected retry_attempt in ${types}`);
  assert.ok(types.includes('forced_skip'), `Expected forced_skip in ${types}`);
  const playFailures = events.filter((e) => e.eventType === 'play_failure');
  assert.equal(playFailures.length, 2, 'Expected play_failure from both playDirect and requestPlay');

  const ttfa = events.find((e) => e.eventType === 'time_to_first_audio');
  assert.equal(ttfa.timeToFirstAudioMs, 420);
  const stalls = events.filter((e) => e.eventType === 'buffer_stall');
  assert.equal(stalls.length, 2);
  assert.equal(stalls[0].stallDurationMs, 1350);
  assert.equal(stalls[1].stallDurationMs, 800);
  const mediaErr = events.find((e) => e.eventType === 'media_error');
  assert.equal(mediaErr.errorCode, 2);
  assert.equal(mediaErr.retryCount, 3);
  assert.equal(telemetry.getQueueLength(), 0);
});

test('Supabase migration 010_stream_health_telemetry.sql defines table, indexes, RLS, and hardened retention pruning', () => {
  assert.match(migrationSource, /create table if not exists public\.dtunes_stream_health_events/i);
  assert.match(migrationSource, /dtunes_stream_health_created_idx/i);
  assert.match(migrationSource, /dtunes_stream_health_event_type_created_idx/i);
  assert.match(migrationSource, /dtunes_stream_health_error_code_created_idx/i);
  assert.match(migrationSource, /enable row level security/i);
  assert.match(migrationSource, /prune_dtunes_stream_health_events/i);
  assert.match(
    migrationSource,
    /create or replace function public\.prune_dtunes_stream_health_events\([^)]*\)[\s\S]*?security definer\s+set search_path = public,\s*pg_temp/i,
  );
  const fnEndMatch = /create or replace function public\.prune_dtunes_stream_health_events[\s\S]*?\$\$;/i.exec(migrationSource);
  assert.ok(fnEndMatch, 'Expected prune_dtunes_stream_health_events function definition');
  const afterFn = migrationSource.slice(fnEndMatch.index + fnEndMatch[0].length);
  assert.match(
    afterFn,
    /revoke all on function public\.prune_dtunes_stream_health_events\(integer\) from public,\s*anon,\s*authenticated;/i,
  );
  assert.match(
    afterFn,
    /grant execute on function public\.prune_dtunes_stream_health_events\(integer\) to service_role;/i,
  );
});

test('Supabase forward migration 011_harden_stream_health_prune_rpc.sql pins search_path and restricts execute privileges', () => {
  const hardenMigrationSource = fs.readFileSync(
    path.join(ROOT, 'db', 'migrations', '011_harden_stream_health_prune_rpc.sql'),
    'utf8',
  );
  assert.match(
    hardenMigrationSource,
    /alter function public\.prune_dtunes_stream_health_events\(integer\)\s+set search_path = public,\s*pg_temp;/i,
  );
  assert.match(
    hardenMigrationSource,
    /revoke all on function public\.prune_dtunes_stream_health_events\(integer\) from public,\s*anon,\s*authenticated;/i,
  );
  assert.match(
    hardenMigrationSource,
    /grant execute on function public\.prune_dtunes_stream_health_events\(integer\) to service_role;/i,
  );
});

test('persistStreamHealthEvents logs PostgREST non-2xx and thrown errors via deps.logger with 512-char truncation and no secret leakage', async () => {
  const validation = validateStreamHealthBatch({
    events: [{ eventType: 'media_error', trackId: 't-log-1', errorCode: 2 }],
  });
  const secretKey = 'super-secret-supabase-api-key-12345';

  // 1. Non-2xx PostgREST response (e.g. 404 PGRST205) logs status and body
  const logged404 = [];
  const res404 = await persistStreamHealthEvents(
    validation.events,
    { sessionType: 'anonymous' },
    {
      supabaseUrl: 'https://proj.supabase.co',
      supabaseKey: secretKey,
      logger: (msg) => logged404.push(msg),
      fetch: async () => ({
        ok: false,
        status: 404,
        text: async () => '{"code":"PGRST205","message":"Could not find the table public.dtunes_stream_health_events"}',
      }),
    }
  );
  assert.equal(res404.persisted, false);
  assert.equal(res404.count, 0);
  assert.equal(logged404.length, 1);
  assert.match(logged404[0], /status=404/);
  assert.match(logged404[0], /PGRST205/);
  assert.equal(logged404[0].includes(secretKey), false);

  // 2. Oversized error body is truncated to 512 chars and apikey is redacted
  const loggedTruncated = [];
  const hugeBody = `prefix-${secretKey}-${'X'.repeat(900)}`;
  await persistStreamHealthEvents(
    validation.events,
    { sessionType: 'anonymous' },
    {
      supabaseUrl: 'https://proj.supabase.co',
      supabaseKey: secretKey,
      logger: { error: (msg) => loggedTruncated.push(msg) },
      fetch: async () => ({
        ok: false,
        status: 500,
        text: async () => hugeBody,
      }),
    }
  );
  assert.equal(loggedTruncated.length, 1);
  const bodyPortion = loggedTruncated[0].split(': ').slice(1).join(': ');
  assert.ok(bodyPortion.length <= 512, `Expected logged body <= 512 chars, got ${bodyPortion.length}`);
  assert.equal(loggedTruncated[0].includes(secretKey), false);

  // 3. Thrown fetch error logs message without throwing or breaking HTTP 202 ingestion contract
  const loggedThrow = [];
  const ingestRes = await ingestStreamHealthBatch(
    { events: [{ eventType: 'play_failure', trackId: 't-log-2' }] },
    {},
    {
      supabaseUrl: 'https://proj.supabase.co',
      supabaseKey: secretKey,
      logger: (msg) => loggedThrow.push(msg),
      fetch: async () => { throw new Error('ECONNRESET while posting'); },
    }
  );
  assert.equal(ingestRes.ok, true);
  assert.equal(ingestRes.status, 202);
  assert.equal(ingestRes.persisted, false);
  assert.equal(loggedThrow.length, 1);
  assert.match(loggedThrow[0], /ECONNRESET/);
  assert.equal(loggedThrow[0].includes(secretKey), false);
});

test('resolveSessionType forwards supabaseUrl and apikey from resolveSupabaseAuthConfig to verifySupabaseJwt while resolveSupabaseWriteConfig requires service role key', async () => {
  const previousUrl = process.env.SUPABASE_URL;
  const previousAnon = process.env.SUPABASE_ANON_KEY;
  const previousService = process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    // Write config must NOT fall back to the anon key when service role key is absent
    const writeConfigWithoutService = resolveSupabaseWriteConfig();
    assert.equal(writeConfigWithoutService.apiKey, '');

    const capturedCalls = [];
    const expectedConfig = resolveSupabaseAuthConfig();
    assert.ok(expectedConfig.apiKey.length > 0, 'Expected auth config to retain anon key fallback for JWT verification');

    const sessionType = await resolveSessionType('Bearer valid.jwt.token.0123456789abcdef', {
      verifySupabaseJwt: async (authHeader, options) => {
        capturedCalls.push({ authHeader, options });
        return 'user-uuid-42';
      },
    });

    assert.equal(sessionType, 'authenticated');
    assert.equal(capturedCalls.length, 1);
    assert.equal(capturedCalls[0].options.supabaseUrl, expectedConfig.url);
    assert.equal(capturedCalls[0].options.apikey, expectedConfig.apiKey);

    // End-to-end with real verifySupabaseJwt via injected fetch (even with SUPABASE_URL unset)
    const authRequests = [];
    const e2eSessionType = await resolveSessionType('Bearer valid.jwt.token.0123456789abcdef', {
      fetch: async (url, init) => {
        authRequests.push({ url, init });
        return {
          ok: true,
          json: async () => ({ id: 'user-uuid-99' }),
        };
      },
    });

    assert.equal(e2eSessionType, 'authenticated');
    assert.equal(authRequests.length, 1);
    assert.equal(authRequests[0].url, `${expectedConfig.url}/auth/v1/user`);
    assert.equal(authRequests[0].init.headers.apikey, expectedConfig.apiKey);
    assert.equal(authRequests[0].init.headers.Authorization, 'Bearer valid.jwt.token.0123456789abcdef');
  } finally {
    if (previousUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previousUrl;
    if (previousAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = previousAnon;
    if (previousService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previousService;
  }
});

test('streamHealthClient uses fetch with keepalive and Authorization header for timer, batch-full, online, and authenticated unload flushes while keeping sendBeacon for anonymous unload', () => {
  const token = 'auth.jwt.token.9876543210';
  const beacons = [];
  const fetches = [];

  const env = loadStreamHealthClient({
    accessToken: token,
    sendBeacon: (url, body) => {
      beacons.push({ url, body: body.textContent || body });
      return true;
    },
    fetchImpl: async (url, init) => {
      fetches.push({ url, init });
      return { ok: true, status: 202 };
    },
  });

  // 1. Timer flush uses fetch with keepalive + Authorization header
  env.telemetry.record('media_error', { trackId: 't-timer', errorCode: 2 });
  assert.equal(env.intervals.length, 1);
  env.intervals[0].fn();
  assert.equal(beacons.length, 0);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].init.keepalive, true);
  assert.equal(fetches[0].init.headers.Authorization, `Bearer ${token}`);

  // 2. Batch-full flush uses fetch with keepalive + Authorization header
  for (let i = 0; i < env.telemetry.MAX_BATCH_SIZE; i++) {
    env.telemetry.record('retry_attempt', { trackId: `t-batch-${i}`, retryCount: 1 });
  }
  assert.equal(beacons.length, 0);
  assert.equal(fetches.length, 2);
  assert.equal(fetches[1].init.keepalive, true);
  assert.equal(fetches[1].init.headers.Authorization, `Bearer ${token}`);

  // 3. Online / dtunes:network-restored flushes use fetch with keepalive + Authorization header
  env.telemetry.record('buffer_stall', { trackId: 't-online', stallDurationMs: 500 });
  env.emitWindow('online');
  assert.equal(beacons.length, 0);
  assert.equal(fetches.length, 3);
  assert.equal(fetches[2].init.headers.Authorization, `Bearer ${token}`);

  env.telemetry.record('buffer_stall', { trackId: 't-restored', stallDurationMs: 600 });
  env.emitWindow('dtunes:network-restored');
  assert.equal(beacons.length, 0);
  assert.equal(fetches.length, 4);
  assert.equal(fetches[3].init.headers.Authorization, `Bearer ${token}`);

  // 4. Authenticated unload flush uses fetch with keepalive + Authorization header (not sendBeacon)
  env.telemetry.record('forced_skip', { trackId: 't-unload' });
  env.document.visibilityState = 'hidden';
  env.emitDocument('visibilitychange');
  assert.equal(beacons.length, 0);
  assert.equal(fetches.length, 5);
  assert.equal(fetches[4].init.keepalive, true);
  assert.equal(fetches[4].init.headers.Authorization, `Bearer ${token}`);

  // 5. Anonymous unload flush still uses sendBeacon
  const anonBeacons = [];
  const anonFetches = [];
  const anonEnv = loadStreamHealthClient({
    sendBeacon: (url, body) => {
      anonBeacons.push({ url, body: body.textContent || body });
      return true;
    },
    fetchImpl: async (url, init) => {
      anonFetches.push({ url, init });
      return { ok: true, status: 202 };
    },
  });
  anonEnv.telemetry.record('play_failure', { trackId: 't-anon-unload' });
  anonEnv.emitWindow('pagehide');
  assert.equal(anonBeacons.length, 1);
  assert.equal(anonFetches.length, 0);
});

test('player.js recordStreamHealth reports audio stream CDN host when streamUrl exists and falls back to JIOSAAVN_API when streamUrl is null', async () => {
  const audioListeners = new Map();
  const audioEl = {
    src: '',
    currentTime: 0,
    duration: 180,
    paused: true,
    ended: false,
    crossOrigin: 'anonymous',
    preload: 'auto',
    loop: false,
    error: null,
    setAttribute() {},
    removeAttribute() {},
    load() {},
    pause() { this.paused = true; },
    async play() { this.paused = false; },
    addEventListener(type, fn) {
      if (!audioListeners.has(type)) audioListeners.set(type, []);
      audioListeners.get(type).push(fn);
    },
    async emit(type) {
      for (const fn of audioListeners.get(type) || []) {
        await fn();
      }
    },
  };

  const sandboxWindow = {
    devicePixelRatio: 1,
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
  };

  const sandboxDocument = {
    visibilityState: 'visible',
    body: { classList: { add() {}, remove() {}, contains: () => false } },
    getElementById(id) {
      if (id === 'audio-el') return audioEl;
      return { classList: { add() {}, remove() {}, contains: () => true }, style: {} };
    },
    addEventListener() {},
  };

  const state = {
    queue: [
      { id: 'cdn-song-1', name: 'CDN Song', artist: 'Artist', url: 'https://aac.saavncdn.com/123/track_320.mp4', duration: 180 },
    ],
    userQueue: [],
    playHistory: [],
    idx: 0,
    shuffle: false,
    repeat: 0,
    loaded: false,
    playing: false,
    loading: false,
    userPaused: false,
    currentTrack: null,
    _audioRetryCount: 0,
  };

  const sandbox = {
    window: sandboxWindow,
    document: sandboxDocument,
    navigator: {
      onLine: true,
      userAgent: 'Mozilla/5.0',
      platform: 'Win32',
      maxTouchPoints: 0,
    },
    Audio: class { setAttribute() {} load() {} },
    URL: global.URL,
    localStorage: { getItem: () => null, setItem() {} },
    JIOSAAVN_API: 'https://jiosaavn-api-taupe-phi.vercel.app/api',
    switchToNextApi: () => false,
    jiosaavnAPI: {
      isStreamingUrl: (u) => Boolean(u && String(u).startsWith('http')),
      getSong: async () => null,
      searchSongs: async () => [],
    },
    offlineStore: { isDownloaded: () => false },
    state,
    ui: {
      updatePlayBtn() {},
      setPlayerLoading() {},
      updateMetadata() {},
      renderQueue() {},
      enableControls() {},
      showToast() {},
      renderHistory() {},
    },
    persist: { save() {} },
    utils: { formatTime: () => '0:00' },
    recommendationEvents: {
      maybeRecordSkip() {},
      record() {},
      contextForTrack: () => ({ source: 'player' }),
    },
    applyEqualizer() {},
    setupAudioContext() {},
    isAudioContextInitialized: true,
    audioContext: { state: 'running', resume: async () => {} },
    currentProgress: 0,
    songStore: new Map(),
    homeView: { renderRecentlyPlayed() {} },
    cloudLibrary: { isSignedIn: () => false, flushPending() {}, syncNow() {}, flushPlaybackState() {} },
    Date,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    setInterval: () => ({ unref() {} }),
    clearInterval() {},
    console: { warn() {}, log() {}, error() {} },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(streamHealthClientSource, sandbox, { filename: 'streamHealthClient.js' });
  vm.runInContext(`${playerSource}\nglobalThis.__player = player;`, sandbox, { filename: 'player.js' });

  const telemetry = sandboxWindow.streamHealthTelemetry;

  // 1. Failure before any streamUrl exists falls back to JIOSAAVN_API host
  await sandbox.__player.playDirect({ id: 'no-url-song', name: 'No URL', artist: 'Artist' });
  // 2. Playing a track with a CDN streamUrl records the CDN host (aac.saavncdn.com)
  await sandbox.__player.playDirect(state.queue[0]);
  await audioEl.emit('playing');

  const events = telemetry.getQueueSnapshot();
  const playFailure = events.find((e) => e.eventType === 'play_failure' && e.trackId === 'no-url-song');
  const ttfa = events.find((e) => e.eventType === 'time_to_first_audio' && e.trackId === 'cdn-song-1');

  assert.ok(playFailure, 'Expected play_failure event for track without streamUrl');
  assert.equal(playFailure.upstreamHost, 'jiosaavn-api-taupe-phi.vercel.app');
  assert.ok(ttfa, 'Expected time_to_first_audio event for CDN track');
  assert.equal(ttfa.upstreamHost, 'aac.saavncdn.com');
});

test('persistStreamHealthEvents requires SUPABASE_SERVICE_ROLE_KEY and refuses anon-key fallback writes', async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevPersist = process.env.DTUNES_STREAM_HEALTH_PERSIST;

  try {
    process.env.SUPABASE_URL = 'https://proj.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-must-not-be-used-for-writes';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.DTUNES_STREAM_HEALTH_PERSIST = '1';

    assert.equal(resolveSupabaseWriteConfig().apiKey, '');

    const validation = validateStreamHealthBatch({
      events: [{ eventType: 'buffer_stall', trackId: 't-svc-1', stallDurationMs: 500 }],
    });

    let fetchCalled = 0;
    const skipped = await persistStreamHealthEvents(
      validation.events,
      { sessionType: 'anonymous' },
      {
        fetch: async () => {
          fetchCalled += 1;
          return { ok: true, status: 201 };
        },
      }
    );
    assert.equal(skipped.persisted, false);
    assert.equal(skipped.count, 0);
    assert.equal(fetchCalled, 0, 'Must not call PostgREST when SUPABASE_SERVICE_ROLE_KEY is unset');

    // Now set SUPABASE_SERVICE_ROLE_KEY and confirm writes use it
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret-key';
    assert.equal(resolveSupabaseWriteConfig().apiKey, 'service-role-secret-key');

    const capturedHeaders = [];
    const written = await persistStreamHealthEvents(
      validation.events,
      { sessionType: 'anonymous' },
      {
        fetch: async (url, init) => {
          capturedHeaders.push(init.headers);
          return { ok: true, status: 201 };
        },
      }
    );
    assert.equal(written.persisted, true);
    assert.equal(written.count, 1);
    assert.equal(capturedHeaders.length, 1);
    assert.equal(capturedHeaders[0].apikey, 'service-role-secret-key');
    assert.equal(capturedHeaders[0].authorization, 'Bearer service-role-secret-key');
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevAnon;
    if (prevService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevService;
    if (prevPersist === undefined) delete process.env.DTUNES_STREAM_HEALTH_PERSIST;
    else process.env.DTUNES_STREAM_HEALTH_PERSIST = prevPersist;
  }
});

test('POST /api/telemetry/stream-health enforces configurable per-IP rate limit with HTTP 429 and Retry-After', async () => {
  const prevMax = process.env.DTUNES_STREAM_HEALTH_RATE_LIMIT_MAX;
  const prevWindow = process.env.DTUNES_STREAM_HEALTH_RATE_LIMIT_WINDOW_MS;
  const prevTrustProxy = process.env.DTUNES_TRUST_PROXY;
  const prevVercel = process.env.VERCEL;

  serverHandler.resetStreamHealthRateLimit();

  try {
    process.env.DTUNES_STREAM_HEALTH_RATE_LIMIT_MAX = '3';
    process.env.DTUNES_STREAM_HEALTH_RATE_LIMIT_WINDOW_MS = '60000';

    const payload = JSON.stringify({
      events: [{ eventType: 'buffer_stall', trackId: 'rl-track-1', stallDurationMs: 200 }],
    });

    // First 3 requests from IP A succeed with 202
    for (let i = 0; i < 3; i++) {
      const res = await invokeHandler(serverHandler, {
        remoteAddress: '198.51.100.77',
        rawBody: payload,
      });
      assert.equal(res.statusCode, 202, `Expected request ${i + 1} to return 202`);
    }

    // 4th request from IP A returns 429 with Retry-After header
    const res429 = await invokeHandler(serverHandler, {
      remoteAddress: '198.51.100.77',
      rawBody: payload,
    });
    assert.equal(res429.statusCode, 429);
    assert.equal(res429.headers['cache-control'], 'no-store, private');
    const retryAfter = Number(res429.headers['retry-after']);
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `Expected Retry-After between 1 and 60, got ${res429.headers['retry-after']}`);
    assert.match(res429.json().error, /too many/i);

    // 429 also propagates Retry-After through Vercel wrapper
    const resVercel429 = await invokeHandler(vercelHandler, {
      remoteAddress: '198.51.100.77',
      body: { events: [{ eventType: 'buffer_stall', trackId: 'rl-track-1', stallDurationMs: 200 }] },
    });
    assert.equal(resVercel429.statusCode, 429);
    assert.ok(Number(resVercel429.headers['retry-after']) >= 1);

    // Independent IP B is unaffected
    const resOtherIp = await invokeHandler(serverHandler, {
      remoteAddress: '203.0.113.88',
      rawBody: payload,
    });
    assert.equal(resOtherIp.statusCode, 202);

    // Direct TCP socket ignores spoofed X-Forwarded-For when DTUNES_TRUST_PROXY and VERCEL are unset
    delete process.env.DTUNES_TRUST_PROXY;
    delete process.env.VERCEL;
    serverHandler.resetStreamHealthRateLimit();
    for (let i = 0; i < 3; i++) {
      const check = serverHandler.checkStreamHealthRateLimit({
        socket: { remoteAddress: '127.0.0.1' },
        headers: { 'x-forwarded-for': `198.51.100.${i + 1}` },
      }, 10000);
      assert.equal(check.allowed, true);
    }
    const spoofedBlocked = serverHandler.checkStreamHealthRateLimit({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '198.51.100.99' },
    }, 10000);
    assert.equal(spoofedBlocked.allowed, false, 'Spoofed X-Forwarded-For must not bypass rate limit on untrusted direct sockets');

    // Window expiry resets counter cleanly
    const afterWindow = serverHandler.checkStreamHealthRateLimit({
      socket: { remoteAddress: '127.0.0.1' },
      headers: {},
    }, 10000 + 60000);
    assert.equal(afterWindow.allowed, true);
  } finally {
    serverHandler.resetStreamHealthRateLimit();
    if (prevMax === undefined) delete process.env.DTUNES_STREAM_HEALTH_RATE_LIMIT_MAX;
    else process.env.DTUNES_STREAM_HEALTH_RATE_LIMIT_MAX = prevMax;
    if (prevWindow === undefined) delete process.env.DTUNES_STREAM_HEALTH_RATE_LIMIT_WINDOW_MS;
    else process.env.DTUNES_STREAM_HEALTH_RATE_LIMIT_WINDOW_MS = prevWindow;
    if (prevTrustProxy === undefined) delete process.env.DTUNES_TRUST_PROXY;
    else process.env.DTUNES_TRUST_PROXY = prevTrustProxy;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test('streamHealthClient fails silently on HTTP 429 without interrupting playback', () => {
  const fetches = [];
  const env = loadStreamHealthClient({
    fetchImpl: async (url, init) => {
      fetches.push({ url, init });
      return { ok: false, status: 429, headers: { get: () => '60' } };
    },
  });

  env.telemetry.record('buffer_stall', { trackId: 'track-429', stallDurationMs: 900 });
  assert.doesNotThrow(() => env.telemetry.flush());
  assert.equal(fetches.length, 1);
  assert.equal(env.telemetry.getQueueLength(), 0);
});

test('Supabase forward migration 014_harden_stream_health_telemetry_rls.sql drops open policy, revokes client INSERT, and adds CHECK constraints', () => {
  const hardenMigration014 = fs.readFileSync(
    path.join(ROOT, 'db', 'migrations', '014_harden_stream_health_telemetry_rls.sql'),
    'utf8',
  );

  assert.match(hardenMigration014, /alter table public\.dtunes_stream_health_events enable row level security;/i);
  assert.match(
    hardenMigration014,
    /drop policy if exists "Allow stream health telemetry insert" on public\.dtunes_stream_health_events;/i,
  );
  assert.match(
    hardenMigration014,
    /revoke insert on table public\.dtunes_stream_health_events from anon,\s*authenticated;/i,
  );
  assert.match(hardenMigration014, /char_length\(track_id\)\s*<=\s*128/i);
  assert.match(hardenMigration014, /char_length\(error_reason\)\s*<=\s*64/i);
  assert.match(hardenMigration014, /char_length\(upstream_host\)\s*<=\s*128/i);
  assert.match(hardenMigration014, /char_length\(client_version\)\s*<=\s*64/i);
  assert.match(hardenMigration014, /error_code\s*>=\s*0\s+and\s+error_code\s*<=\s*99/i);
  assert.match(hardenMigration014, /retry_count\s*>=\s*0\s+and\s+retry_count\s*<=\s*100/i);
  assert.match(hardenMigration014, /stall_duration_ms\s*<=\s*3600000/i);
  assert.match(hardenMigration014, /time_to_first_audio_ms\s*<=\s*3600000/i);
  assert.match(hardenMigration014, /pg_constraint/i);
});
