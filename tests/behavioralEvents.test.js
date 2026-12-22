'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const migration019Sql = fs.readFileSync(path.join(ROOT, 'db/migrations/019_behavioral_events.sql'), 'utf8');
const musicAuthSource = fs.readFileSync(path.join(ROOT, 'src/js/musicAuth.js'), 'utf8');
const recClientSource = fs.readFileSync(path.join(ROOT, 'src/js/recommendationClient.js'), 'utf8');
const aiSource = fs.readFileSync(path.join(ROOT, 'src/js/ai.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src/js/ai-hub.js'), 'utf8');
const playerSource = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
const stateSource = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
const buildWebSource = fs.readFileSync(path.join(ROOT, 'scripts/build-web.mjs'), 'utf8');

const store = require('../lib/jsonStore');
const serverHandler = require('../server');

const TEST_UUID = '11111111-2222-4333-8444-555555555555';
const TOKEN_1 = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0yMjIyLTQzMzMtODQ0NC01NTU1NTU1NTU1NTUifQ.sig-one';
const TOKEN_2 = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0yMjIyLTQzMzMtODQ0NC01NTU1NTU1NTU1NTUifQ.sig-two';

function createLocalStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
  };
}

function invokeHandler(handlerFn, { method = 'GET', url = '/', headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost:3000', ...headers };
    if (body !== undefined) {
      req.body = typeof body === 'string' ? body : JSON.stringify(body);
    }

    const resHeaders = {};
    let statusCode = 200;
    const chunks = [];
    const res = {
      statusCode: 200,
      setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
      getHeader(k) { return resHeaders[String(k).toLowerCase()]; },
      writeHead(code, msgOrHeaders, maybeHeaders) {
        statusCode = code;
        const hdrs = typeof msgOrHeaders === 'object' ? msgOrHeaders : maybeHeaders;
        if (hdrs) {
          for (const [k, v] of Object.entries(hdrs)) {
            resHeaders[String(k).toLowerCase()] = v;
          }
        }
      },
      end(data) {
        if (data !== undefined) {
          chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
        }
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch (_) {}
        resolve({ status: statusCode, headers: resHeaders, body: raw, json });
      },
    };

    Promise.resolve(handlerFn(req, res)).catch(reject);
  });
}

function createWebSandbox({ fetchImpl, cloudSession = null, dverse = null, seedStorage = {} } = {}) {
  const ls = createLocalStorage({ dtunesAnonymousUserId: 'anon_local_1', ...seedStorage });
  const winListeners = new Map();
  const docListeners = new Map();
  let uuidCounter = 0;

  const win = {
    fetch: fetchImpl,
    localStorage: ls,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatch(type) {
      for (const fn of winListeners.get(type) || []) fn();
    },
  };
  if (cloudSession !== null) {
    win.cloudLibrary = { session: cloudSession };
  }
  if (dverse !== null) {
    win.dverse = dverse;
  }

  const doc = {
    visibilityState: 'visible',
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch(type) {
      for (const fn of docListeners.get(type) || []) fn();
    },
    querySelectorAll() { return []; },
    getElementById() { return null; },
  };

  const sandbox = {
    window: win,
    self: win,
    localStorage: ls,
    fetch: fetchImpl,
    navigator: { onLine: true },
    document: doc,
    console: { log() {}, warn() {}, error() {} },
    crypto: { randomUUID: () => `11111111-2222-4333-8444-${String(++uuidCounter).padStart(12, '0')}` },
    AbortController: global.AbortController,
    AbortSignal: global.AbortSignal,
    URLSearchParams: global.URLSearchParams,
    Headers: global.Headers,
    JSON,
    Math,
    Date,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
    cloudLibrary: win.cloudLibrary,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(musicAuthSource, sandbox, { filename: 'src/js/musicAuth.js' });
  return { sandbox, window: win, document: doc, localStorage: ls };
}

// ---------------------------------------------------------------------------
// 1. Migration 019 schema, RLS, indexes, retention pruning, and guardrails
// ---------------------------------------------------------------------------

test('migration 019 defines dtunes_behavioral_events with RLS, dedup index, retention pruning, and no dtunes_tracks FK', () => {
  assert.match(migration019Sql, /create table if not exists public\.dtunes_behavioral_events/i);
  assert.match(migration019Sql, /user_id uuid not null references auth\.users \(id\) on delete cascade/i);
  assert.match(migration019Sql, /track_id text not null/i);
  assert.doesNotMatch(
    migration019Sql,
    /references\s+public\.dtunes_tracks/i,
    'dtunes_behavioral_events must NOT reference public.dtunes_tracks because authenticated INSERT is revoked'
  );
  assert.doesNotMatch(
    migration019Sql,
    /preferred_language/i,
    'migration 019 must not introduce preferred_language'
  );

  for (const eventType of [
    'play_start', 'play_complete', 'skip', 'like', 'unlike',
    'search_play', 'playlist_add', 'repeat', 'queue_add',
  ]) {
    assert.ok(migration019Sql.includes(`'${eventType}'`), `event_type check must include ${eventType}`);
  }

  assert.match(migration019Sql, /song_metadata jsonb not null default '\{\}'::jsonb/i);
  assert.match(migration019Sql, /context jsonb not null default '\{\}'::jsonb/i);
  assert.match(migration019Sql, /client_event_id text/i);
  assert.match(migration019Sql, /create unique index if not exists dtunes_behavioral_events_user_client_event_uidx\s+on public\.dtunes_behavioral_events \(user_id, client_event_id\)/i);
  assert.match(migration019Sql, /create index if not exists dtunes_behavioral_events_user_created_idx\s+on public\.dtunes_behavioral_events \(user_id, created_at desc\)/i);
  assert.match(migration019Sql, /alter table public\.dtunes_behavioral_events enable row level security/i);
  assert.match(migration019Sql, /for select\s+to authenticated\s+using \(auth\.uid\(\) = user_id\)/i);
  assert.match(migration019Sql, /for insert\s+to authenticated\s+with check \(auth\.uid\(\) = user_id\)/i);
  assert.match(migration019Sql, /create or replace function public\.prune_dtunes_behavioral_events/i);
  assert.match(migration019Sql, /security definer\s+set search_path = public, pg_temp/i);
  assert.match(migration019Sql, /grant execute on function public\.prune_dtunes_behavioral_events\(integer\) to service_role/i);
  assert.match(migration019Sql, /cron\.schedule/i);
});

// ---------------------------------------------------------------------------
// 2. Vercel POST /api/music/event persistence + cold-start Supabase hydration
// ---------------------------------------------------------------------------

test('POST /api/music/event under VERCEL=1 persists behavioral events to dtunes_behavioral_events and cold-start hydration recovers skip_count and repeat_count', async () => {
  const prevVercel = process.env.VERCEL;
  const prevSupaUrl = process.env.SUPABASE_URL;
  const prevSupaKey = process.env.SUPABASE_ANON_KEY;
  const prevRequireAuth = process.env.DTUNES_REQUIRE_AUTH;
  const origFetch = globalThis.fetch;

  // Simulated Supabase table with unique (user_id, client_event_id) enforcement.
  const behavioralRows = [];
  const seenKeys = new Set();
  const postHeaders = [];

  try {
    process.env.VERCEL = '1';
    process.env.SUPABASE_URL = 'https://test-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'test-anon-key';
    process.env.DTUNES_REQUIRE_AUTH = '1';

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.includes('/auth/v1/user')) {
        const auth = init.headers && (init.headers.Authorization || init.headers.authorization);
        if (auth === `Bearer ${TOKEN_1}`) {
          return { ok: true, status: 200, json: async () => ({ id: TEST_UUID }) };
        }
        return { ok: false, status: 401, json: async () => ({ error: 'invalid' }) };
      }
      if (urlStr.includes('/rest/v1/dtunes_behavioral_events')) {
        if ((init.method || 'GET').toUpperCase() === 'POST') {
          postHeaders.push({ url: urlStr, headers: init.headers });
          const row = JSON.parse(init.body);
          const dedupKey = row.client_event_id ? `${row.user_id}:${row.client_event_id}` : null;
          if (!dedupKey || !seenKeys.has(dedupKey)) {
            if (dedupKey) seenKeys.add(dedupKey);
            behavioralRows.push({ id: behavioralRows.length + 1, ...row });
          }
          return { ok: true, status: 201, json: async () => [] };
        }
        return { ok: true, status: 200, json: async () => behavioralRows.slice().reverse() };
      }
      if (urlStr.includes('/rest/v1/dtunes_history') || urlStr.includes('/rest/v1/dtunes_likes') || urlStr.includes('/rest/v1/dtunes_library')) {
        return { ok: true, status: 200, json: async () => [] };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    const song = {
      saavn_id: 'track-cold-1',
      title: 'Cold Start Track',
      primary_artists: 'Cold Artist',
      album: 'Cold Album',
      language: 'Hindi',
      year: 2025,
      duration_seconds: 240,
    };

    const eventBatch = [
      { eventType: 'skip', playDurationSeconds: 2, songDurationSeconds: 240, clientEventId: 'ev-skip-1' },
      { eventType: 'skip', playDurationSeconds: 2, songDurationSeconds: 240, clientEventId: 'ev-skip-1' }, // duplicate replay
      { eventType: 'repeat', playDurationSeconds: 240, songDurationSeconds: 240, clientEventId: 'ev-repeat-1' },
      { eventType: 'queue_add', clientEventId: 'ev-queue-1' },
      { eventType: 'search_play', playDurationSeconds: 30, songDurationSeconds: 240, clientEventId: 'ev-search-1' },
      { eventType: 'unlike', clientEventId: 'ev-unlike-1' },
    ];

    for (const item of eventBatch) {
      const res = await invokeHandler(serverHandler, {
        method: 'POST',
        url: '/api/music/event',
        headers: { authorization: `Bearer ${TOKEN_1}` },
        body: { userId: TEST_UUID, song, ...item },
      });
      assert.equal(res.status, 201, `POST /api/music/event for ${item.eventType} must return 201`);
    }

    // 6 requests sent, 1 duplicate clientEventId ignored -> 5 unique rows persisted
    assert.equal(behavioralRows.length, 5);
    assert.ok(postHeaders.every((h) => h.url.includes('on_conflict=user_id%2Cclient_event_id')));
    assert.ok(postHeaders.every((h) => h.headers.authorization === `Bearer ${TOKEN_1}`));
    assert.ok(postHeaders.every((h) => String(h.headers.prefer || '').includes('resolution=ignore-duplicates')));

    // Simulate a Vercel cold start: wipe in-memory cache and /tmp/data/recommendations.json
    store.clearStoreCache();
    const tmpFile = path.resolve('/tmp/data/recommendations.json');
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);

    const snapshot = await store.getRecommendationTasteData(TEST_UUID, { hours: 24 }, { accessToken: TOKEN_1 });
    const score = snapshot.userSongScores.find((row) => row.saavn_id === 'track-cold-1');
    assert.ok(score, 'Cold-start taste hydration must recover track from dtunes_behavioral_events');
    assert.equal(score.skip_count, 1, 'skip_count must be 1 (early 2s skip persisted, duplicate ignored)');
    assert.equal(score.repeat_count, 1, 'repeat_count must be 1');
    assert.equal(score.play_count, 1, 'search_play increments play_count');
  } finally {
    globalThis.fetch = origFetch;
    store.clearStoreCache();
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevSupaUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupaUrl;
    if (prevSupaKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevSupaKey;
    if (prevRequireAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevRequireAuth;
  }
});

// ---------------------------------------------------------------------------
// 3. Deduplication between dtunes_history and dtunes_behavioral_events
// ---------------------------------------------------------------------------

test('fetchRemoteTasteEvents deduplicates overlapping play events by client_event_id and timestamp bucket', async () => {
  const ts = '2026-12-20T12:00:10.000Z';
  const tsSameBucket = '2026-12-20T12:00:45.000Z';

  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes('/rest/v1/dtunes_history')) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 1,
            user_id: TEST_UUID,
            track_id: 'track-dup-id',
            played_at: ts,
            duration_ms: 235000,
            client_event_id: 'shared-event-uuid-1',
            context: {},
            dtunes_tracks: { id: 'track-dup-id', title: 'Song A', artist: 'Artist A', duration_ms: 240000 },
          },
          {
            id: 2,
            user_id: TEST_UUID,
            track_id: 'track-dup-bucket',
            played_at: tsSameBucket,
            duration_ms: 235000,
            context: {},
            dtunes_tracks: { id: 'track-dup-bucket', title: 'Song B', artist: 'Artist B', duration_ms: 240000 },
          },
        ],
      };
    }
    if (s.includes('/rest/v1/dtunes_behavioral_events')) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 10,
            user_id: TEST_UUID,
            track_id: 'track-dup-id',
            event_type: 'play_complete',
            play_duration_seconds: 235,
            song_duration_seconds: 240,
            progress_ratio: 0.98,
            client_event_id: 'shared-event-uuid-1',
            song_metadata: { saavn_id: 'track-dup-id', title: 'Song A', primary_artists: 'Artist A', duration_seconds: 240 },
            context: {},
            created_at: ts,
          },
          {
            id: 11,
            user_id: TEST_UUID,
            track_id: 'track-dup-bucket',
            event_type: 'play_complete',
            play_duration_seconds: 235,
            song_duration_seconds: 240,
            progress_ratio: 0.98,
            song_metadata: { saavn_id: 'track-dup-bucket', title: 'Song B', primary_artists: 'Artist B', duration_seconds: 240 },
            context: {},
            created_at: ts,
          },
          {
            id: 12,
            user_id: TEST_UUID,
            track_id: 'track-skip-only',
            event_type: 'skip',
            play_duration_seconds: 2,
            song_duration_seconds: 200,
            progress_ratio: 0.01,
            client_event_id: 'skip-only-1',
            song_metadata: { saavn_id: 'track-skip-only', title: 'Skipped Track', primary_artists: 'Skip Artist', duration_seconds: 200 },
            context: {},
            created_at: ts,
          },
        ],
      };
    }
    return { ok: true, status: 200, json: async () => [] };
  };

  const events = await store.fetchRemoteTasteEvents(TEST_UUID, { enabled: true, fetch: fakeFetch });
  assert.equal(events.length, 3, 'Overlapping plays by client_event_id and bucket must deduplicate to 3 unique events');
  const scores = store.deriveSongScores(events);
  assert.equal(scores.find((s) => s.saavn_id === 'track-dup-id').complete_count, 1);
  assert.equal(scores.find((s) => s.saavn_id === 'track-dup-bucket').complete_count, 1);
  assert.equal(scores.find((s) => s.saavn_id === 'track-skip-only').skip_count, 1);
});

// ---------------------------------------------------------------------------
// 4. Web Bearer auth propagation across all 6 endpoints + 401 refresh + bundle order
// ---------------------------------------------------------------------------

test('web callers send Authorization: Bearer <token> on all music endpoints and build-web.mjs bundles musicAuth.js', async () => {
  // Verify build-web.mjs bundles musicAuth.js before ai.js, recommendationClient.js, and ai-hub.js
  const idxDverse = buildWebSource.indexOf("'src/js/dverseClient.js'");
  const idxMusicAuth = buildWebSource.indexOf("'src/js/musicAuth.js'");
  const idxAi = buildWebSource.indexOf("'src/js/ai.js'");
  const idxRec = buildWebSource.indexOf("'src/js/recommendationClient.js'");
  const idxAiHub = buildWebSource.indexOf("'src/js/ai-hub.js'");
  assert.ok(idxDverse > -1 && idxMusicAuth > idxDverse && idxMusicAuth < idxAi && idxAi < idxRec && idxRec < idxAiHub);

  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {} });
    if (String(url).includes('/api/music/mixes')) {
      return { ok: true, status: 200, json: async () => ({ mixes: [{ key: 'daily-1', title: 'Mix 1', songs: [{ id: 's1', name: 'Song 1', artist: 'A' }] }] }) };
    }
    if (String(url).includes('/api/music/autoplay') || String(url).includes('/api/music/playlist') || String(url).includes('/api/music/artist-radio')) {
      return { ok: true, status: 200, json: async () => ({ songs: [{ id: 's1', name: 'Song 1', artist: 'A' }] }) };
    }
    return { ok: true, status: 201, json: async () => ({ ok: true }) };
  };

  // Provide session via dverse.getSession() (no cached cloudLibrary.session initially)
  const env = createWebSandbox({
    fetchImpl,
    dverse: {
      getSession: async () => ({ access_token: TOKEN_1, user: { id: TEST_UUID } }),
    },
  });

  vm.runInContext(recClientSource, env.sandbox, { filename: 'src/js/recommendationClient.js' });
  vm.runInContext(aiSource, env.sandbox, { filename: 'src/js/ai.js' });

  await env.window.recommendationClient.recordEvent('skip', { id: 's1', title: 'Song 1' }, { playDurationSeconds: 2, songDurationSeconds: 200 });
  await env.window.recommendationClient.fetchPlaylist('discovery', { force: true });
  await env.window.recommendationClient.fetchPlaylist('artist-radio', { artist: 'Arijit Singh', force: true });
  await env.window.ai.fetchServerMixes({ userId: TEST_UUID });
  await env.window.ai.fetchServerAutoplay({ userId: TEST_UUID, seedSongId: 's1' });

  // Verify ai-hub.js feedback call uses musicAuth.fetchWithAuth
  assert.match(aiHubSource, /window\.musicAuth\.fetchWithAuth\('\/api\/music\/feedback'/);

  const expectedPaths = [
    '/api/music/event',
    '/api/music/playlist',
    '/api/music/artist-radio',
    '/api/music/mixes',
    '/api/music/autoplay',
  ];
  for (const p of expectedPaths) {
    const match = requests.find((r) => r.url.startsWith(p));
    assert.ok(match, `Expected request to ${p}`);
    assert.equal(match.headers.Authorization, `Bearer ${TOKEN_1}`, `${p} must include Bearer token`);
  }

  // Verify 401 refresh retry in musicAuth
  let refreshCalls = 0;
  let attempts = 0;
  const retryEnv = createWebSandbox({
    fetchImpl: async (_url, init = {}) => {
      attempts += 1;
      if (init.headers.Authorization === `Bearer ${TOKEN_1}`) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    cloudSession: { access_token: TOKEN_1, user: { id: TEST_UUID } },
    dverse: {
      refreshSession: async () => {
        refreshCalls += 1;
        return { access_token: TOKEN_2, user: { id: TEST_UUID } };
      },
    },
  });

  const retryRes = await retryEnv.window.musicAuth.fetchWithAuth('/api/music/playlist?type=discovery');
  assert.equal(retryRes.status, 200);
  assert.equal(attempts, 2);
  assert.equal(refreshCalls, 1);
});

// ---------------------------------------------------------------------------
// 5. Client bounded replay queue: UUIDs, 2xx drain, 4xx drop, online/visibility/sign-in replay
// ---------------------------------------------------------------------------

test('dtunesRecommendationEvents queues offline/5xx events with UUIDs, drops 4xx, caps at 500, and replays on online/visibility/sign-in', async () => {
  let mode = '503';
  const sentPayloads = [];
  let authCallback = null;

  const fetchImpl = async (url, init = {}) => {
    if (String(url) === '/api/music/event') {
      const payload = JSON.parse(init.body);
      sentPayloads.push({ payload, auth: init.headers && init.headers.Authorization });
      if (mode === '503') return { ok: false, status: 503, json: async () => ({}) };
      if (mode === '400') return { ok: false, status: 400, json: async () => ({}) };
      return { ok: true, status: 201, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const env = createWebSandbox({
    fetchImpl,
    dverse: {
      getSession: async () => (env.window.cloudLibrary ? env.window.cloudLibrary.session : null),
      onAuthStateChange: (cb) => { authCallback = cb; },
    },
  });
  vm.runInContext(recClientSource, env.sandbox, { filename: 'src/js/recommendationClient.js' });

  // 1. Transient 503 keeps event in localStorage queue with UUID clientEventId
  await env.window.recommendationClient.recordEvent('skip', { id: 'q-track-1', title: 'Queued 1' }, { playDurationSeconds: 2, songDurationSeconds: 200 });
  let queued = JSON.parse(env.localStorage.getItem('dtunesRecommendationEvents') || '[]');
  assert.equal(queued.length, 1);
  assert.match(queued[0].clientEventId, /^[0-9a-f-]{36}$/i);

  // 2. Permanent 400 drops the bad event immediately without poisoning the queue
  mode = '400';
  await env.window.recommendationClient.recordEvent('skip', { id: 'bad-track', title: 'Bad Track' });
  queued = JSON.parse(env.localStorage.getItem('dtunesRecommendationEvents') || '[]');
  assert.equal(queued.length, 1, 'Permanent 400 entry must be dropped, leaving only q-track-1');
  assert.equal(queued[0].songSaavnId, 'q-track-1');

  // 3. Sign-in triggers replay with Bearer token and drains localStorage queue on 201
  mode = '201';
  env.window.cloudLibrary = { session: { access_token: TOKEN_1, user: { id: TEST_UUID } } };
  assert.equal(typeof authCallback, 'function', 'recommendationClient must subscribe to dverse.onAuthStateChange');
  authCallback('SIGNED_IN', env.window.cloudLibrary.session);
  await new Promise((r) => setTimeout(r, 25));

  queued = JSON.parse(env.localStorage.getItem('dtunesRecommendationEvents') || '[]');
  assert.equal(queued.length, 0, 'Queue must drain after HTTP 201 replay on sign-in');
  const replayedCall = sentPayloads[sentPayloads.length - 1];
  assert.equal(replayedCall.payload.songSaavnId, 'q-track-1');
  assert.equal(replayedCall.payload.userId, TEST_UUID, 'Queued anonymous event upgrades userId on signed-in replay');
  assert.equal(replayedCall.auth, `Bearer ${TOKEN_1}`);

  // 4. Offline + online event replay
  env.sandbox.navigator.onLine = false;
  await env.window.recommendationClient.recordEvent('repeat', { id: 'offline-track-1', title: 'Offline 1' });
  queued = JSON.parse(env.localStorage.getItem('dtunesRecommendationEvents') || '[]');
  assert.equal(queued.length, 1);

  env.sandbox.navigator.onLine = true;
  env.window.dispatch('online');
  await new Promise((r) => setTimeout(r, 25));
  queued = JSON.parse(env.localStorage.getItem('dtunesRecommendationEvents') || '[]');
  assert.equal(queued.length, 0, 'online event must replay and drain queued events');

  // 5. visibilitychange -> visible replays queued events
  env.sandbox.navigator.onLine = false;
  await env.window.recommendationClient.recordEvent('queue_add', { id: 'vis-track-1', title: 'Vis 1' });
  assert.equal(JSON.parse(env.localStorage.getItem('dtunesRecommendationEvents') || '[]').length, 1);

  env.sandbox.navigator.onLine = true;
  env.document.visibilityState = 'visible';
  env.document.dispatch('visibilitychange');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(JSON.parse(env.localStorage.getItem('dtunesRecommendationEvents') || '[]').length, 0);

  // 6. Queue is bounded at 500 events while offline
  env.sandbox.navigator.onLine = false;
  for (let i = 0; i < 520; i += 1) {
    await env.window.recommendationClient.recordEvent('skip', { id: `cap-${i}`, title: `Cap ${i}` });
  }
  queued = JSON.parse(env.localStorage.getItem('dtunesRecommendationEvents') || '[]');
  assert.equal(queued.length, 500, 'Offline queue must be bounded to 500 events');
});

// ---------------------------------------------------------------------------
// 6. Early skip at 2 seconds in player.js without polluting dtunes_history
// ---------------------------------------------------------------------------

test('player.js maybeRecordSkip emits skip at 2 seconds while state.js retains 5000ms dtunes_history threshold', () => {
  // Verify player.js no longer has progress > 0.02 floor
  const maybeSkipMatch = playerSource.match(/maybeRecordSkip:\s*\(\)\s*=>\s*\{[\s\S]*?\n {12}\}/);
  assert.ok(maybeSkipMatch, 'maybeRecordSkip must exist in src/js/player.js');
  assert.doesNotMatch(maybeSkipMatch[0], /progress\s*>\s*0\.02/, 'progress > 0.02 floor must be removed');
  assert.match(maybeSkipMatch[0], /progress\s*>=\s*0\s*&&\s*progress\s*<\s*0\.5/);

  // Execute the extracted maybeRecordSkip logic directly with a 2-second skip of a 240-second track
  const recorded = [];
  const sandbox = {
    state: { currentTrack: { id: 'early-skip-song', title: 'Early Skip' } },
    audio: { currentTime: 2, duration: 240 },
    recommendationEvents: {
      completedSongId: null,
      record(eventType, song, details) {
        recorded.push({ eventType, song, details });
      },
    },
  };
  vm.runInNewContext(`const obj = { ${maybeSkipMatch[0]} }; obj.maybeRecordSkip();`, sandbox);
  assert.equal(recorded.length, 1, 'Skipping at 2s of 240s (progress=0.0083) must emit a skip event');
  assert.equal(recorded[0].eventType, 'skip');
  assert.equal(recorded[0].details.playDurationSeconds, 2);
  assert.equal(recorded[0].details.songDurationSeconds, 240);

  // Verify state.js still enforces >= 5000ms before writing to dtunes_history via recordPlay
  assert.match(stateSource, /if\s*\(\s*song\s*&&\s*ms\s*>=\s*5000\s*\)/, 'state.js must retain 5000ms threshold for dtunes_history');
});
