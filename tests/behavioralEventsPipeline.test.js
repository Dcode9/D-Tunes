'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

const store = require('../lib/jsonStore');
const handler = require('../server');
const vercelHandler = require('../api/index');

const USER_ID = '22222222-3333-4444-8555-666666666666';
const ACCESS_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIyMjIyMjIyMi0zMzMzLTQ0NDQtODU1NS02NjY2NjY2NjY2NjYifQ.secret-token-sig';

function jsonResponse(rows, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => rows,
  };
}

function createInMemorySupabaseFetch() {
  const db = {
    dtunes_behavioral_events: [],
    dtunes_history: [],
    dtunes_likes: [],
    dtunes_library: [],
  };
  const calls = [];

  const fetchImpl = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    calls.push({ url: String(url), method, headers: options.headers || {}, body: options.body });

    if (String(url).includes('/rest/v1/dtunes_behavioral_events')) {
      if (method === 'POST') {
        const row = JSON.parse(options.body);
        const dup = db.dtunes_behavioral_events.some(
          (existing) => existing.client_event_id && existing.client_event_id === row.client_event_id
        );
        if (!dup) {
          db.dtunes_behavioral_events.push({ id: db.dtunes_behavioral_events.length + 1, ...row });
        }
        return jsonResponse([], 201);
      }
      return jsonResponse(db.dtunes_behavioral_events.filter((r) => String(url).includes(`eq.${r.user_id}`)));
    }
    if (String(url).includes('/rest/v1/dtunes_history')) {
      return jsonResponse(db.dtunes_history);
    }
    if (String(url).includes('/rest/v1/dtunes_likes')) {
      return jsonResponse(db.dtunes_likes);
    }
    if (String(url).includes('/rest/v1/dtunes_library')) {
      return jsonResponse(db.dtunes_library);
    }
    return jsonResponse([]);
  };

  fetchImpl.db = db;
  fetchImpl.calls = calls;
  return fetchImpl;
}

function startTestServer(requestHandler = handler) {
  return new Promise((resolve) => {
    const server = http.createServer(requestHandler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function httpRequest(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

test('SQL migration 008_behavioral_events.sql defines table, indexes, and RLS idempotently', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'db', 'migrations', '008_behavioral_events.sql'),
    'utf8'
  );
  assert.match(sql, /create table if not exists public\.dtunes_behavioral_events/i);
  assert.match(sql, /user_id uuid not null references auth\.users/i);
  assert.match(sql, /track_id text not null/i);
  assert.match(sql, /event_type text not null/i);
  assert.match(sql, /play_duration_seconds/i);
  assert.match(sql, /song_duration_seconds/i);
  assert.match(sql, /progress_ratio/i);
  assert.match(sql, /context jsonb/i);
  assert.match(sql, /client_event_id uuid/i);
  assert.match(sql, /create unique index if not exists dtunes_behavioral_events_client_event_id_uidx/i);
  assert.match(sql, /create index if not exists dtunes_behavioral_events_user_created_idx\s+on public\.dtunes_behavioral_events \(user_id, created_at desc\)/i);
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /auth\.uid\(\) = user_id/i);
});

test('VERCEL=1: all 9 behavioral events including <5s skips persist remotely and survive cold starts', async () => {
  const prevVercel = process.env.VERCEL;
  const prevFetch = globalThis.fetch;
  const fakeFetch = createInMemorySupabaseFetch();
  process.env.VERCEL = '1';
  globalThis.fetch = fakeFetch;

  const { server, baseUrl } = await startTestServer();
  try {
    const songA = {
      saavn_id: 'track-skip-fast',
      title: 'Instant Skip Track',
      primary_artists: 'Skipped Artist',
      album: 'Skip Album',
      language: 'Hindi',
      year: 2024,
      duration_seconds: 240,
    };
    const songB = {
      saavn_id: 'track-fav',
      title: 'Favorite Track',
      primary_artists: 'Favorite Artist',
      album: 'Fav Album',
      language: 'English',
      year: 2025,
      duration_seconds: 200,
    };

    const eventsToSend = [
      { eventType: 'play_start', song: songA, playDurationSeconds: 0, songDurationSeconds: 240, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111111' },
      { eventType: 'skip', song: songA, playDurationSeconds: 2, songDurationSeconds: 240, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111112' },
      { eventType: 'skip', song: songA, playDurationSeconds: 3, songDurationSeconds: 240, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111113' },
      { eventType: 'search_play', song: songB, playDurationSeconds: 0, songDurationSeconds: 200, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111114' },
      { eventType: 'play_complete', song: songB, playDurationSeconds: 198, songDurationSeconds: 200, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111115' },
      { eventType: 'repeat', song: songB, playDurationSeconds: 0, songDurationSeconds: 200, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111116' },
      { eventType: 'queue_add', song: songB, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111117' },
      { eventType: 'like', song: songB, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111118' },
      { eventType: 'playlist_add', song: songB, clientEventId: 'aaaaaaaa-1111-4111-8111-111111111119' },
      { eventType: 'unlike', song: songA, clientEventId: 'aaaaaaaa-1111-4111-8111-11111111111a' },
    ];

    for (const ev of eventsToSend) {
      const res = await httpRequest(`${baseUrl}/api/music/event`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${ACCESS_TOKEN}`,
        },
        body: { userId: USER_ID, ...ev },
      });
      assert.equal(res.status, 201);
      assert.equal(res.json.event.client_event_id, ev.clientEventId);
    }

    // Retry an identical clientEventId to verify idempotency.
    const retryRes = await httpRequest(`${baseUrl}/api/music/event`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${ACCESS_TOKEN}`,
      },
      body: { userId: USER_ID, ...eventsToSend[1] },
    });
    assert.equal(retryRes.status, 201);

    // Ensure writes went ONLY to dtunes_behavioral_events (never dtunes_history) with Bearer auth.
    const postCalls = fakeFetch.calls.filter((c) => c.method === 'POST');
    assert.ok(postCalls.length >= eventsToSend.length);
    for (const c of postCalls) {
      assert.match(c.url, /\/rest\/v1\/dtunes_behavioral_events\?on_conflict=client_event_id/);
      assert.equal(c.headers.authorization, `Bearer ${ACCESS_TOKEN}`);
    }
    assert.equal(fakeFetch.db.dtunes_history.length, 0, 'must not write behavioral events to dtunes_history');
    assert.equal(fakeFetch.db.dtunes_behavioral_events.length, eventsToSend.length, 'retries must not create duplicates');

    // Simulate a serverless cold start by wiping local cache and /tmp file.
    store.clearStoreCache();
    try { fs.unlinkSync('/tmp/data/recommendations.json'); } catch (_) {}

    const taste = await store.getRecommendationTasteData(
      USER_ID,
      { hours: 24 },
      { accessToken: ACCESS_TOKEN, fetch: fakeFetch }
    );

    const skippedRow = taste.userSongScores.find((r) => r.saavn_id === 'track-skip-fast');
    const favRow = taste.userSongScores.find((r) => r.saavn_id === 'track-fav');

    assert.ok(skippedRow, 'skipped track should exist in remote taste scores');
    assert.equal(skippedRow.skip_count, 2, 'both <5s skips must be counted');
    assert.ok(skippedRow.score < 0, 'skipped & unliked track should have negative score');

    assert.ok(favRow, 'favorite track should exist in remote taste scores');
    assert.equal(favRow.repeat_count, 1, 'repeat must increment repeat_count');
    assert.equal(favRow.play_count, 1, 'search_play must increment play_count');
    assert.equal(favRow.complete_count, 1, 'play_complete must increment complete_count');
    assert.equal(favRow.like_count, 1, 'like must increment like_count');
    assert.ok(favRow.score > 20, 'favorite track with repeat/search_play/queue_add/like/playlist_add must have high positive score');
    assert.ok(taste.profile.artist_scores_json['Favorite Artist'] > 0);
  } finally {
    server.close();
    globalThis.fetch = prevFetch;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    store.clearStoreCache();
  }
});

test('fetchRemoteTasteEvents deduplicates overlapping history and behavioral events while keeping distinct plays', async () => {
  const fakeFetch = createInMemorySupabaseFetch();
  // Behavioral play_complete at 10:00:00 and skip at 10:05:08
  fakeFetch.db.dtunes_behavioral_events.push(
    {
      id: 1,
      user_id: USER_ID,
      track_id: 'track-1',
      event_type: 'play_complete',
      play_duration_seconds: 235,
      song_duration_seconds: 240,
      progress_ratio: 0.98,
      client_event_id: 'bbbbbbbb-1111-4111-8111-111111111111',
      created_at: '2026-11-17T10:00:00.000Z',
      context: { song: { saavn_id: 'track-1', title: 'Song 1', primary_artists: 'Artist 1', duration_seconds: 240 } },
    },
    {
      id: 2,
      user_id: USER_ID,
      track_id: 'track-2',
      event_type: 'skip',
      play_duration_seconds: 8,
      song_duration_seconds: 200,
      progress_ratio: 0.04,
      client_event_id: 'bbbbbbbb-1111-4111-8111-111111111112',
      created_at: '2026-11-17T10:05:08.000Z',
      context: { song: { saavn_id: 'track-2', title: 'Song 2', primary_artists: 'Artist 2', duration_seconds: 200 } },
    },
    {
      id: 3,
      user_id: USER_ID,
      track_id: 'track-3',
      event_type: 'queue_add',
      client_event_id: 'bbbbbbbb-1111-4111-8111-111111111113',
      created_at: '2026-11-17T10:10:00.000Z',
      context: { song: { saavn_id: 'track-3', title: 'Song 3', primary_artists: 'Artist 3', duration_seconds: 180 } },
    }
  );

  // Overlapping dtunes_history rows for track-1 (+2s) and track-2 (+1s), PLUS a non-overlapping Android play for track-3 (+10s after queue_add) and track-4
  fakeFetch.db.dtunes_history.push(
    {
      id: 10,
      user_id: USER_ID,
      track_id: 'track-1',
      played_at: '2026-11-17T10:00:02.000Z',
      duration_ms: 235000,
      client_event_id: 'cccccccc-1111-4111-8111-111111111111',
      dtunes_tracks: { id: 'track-1', title: 'Song 1', artist: 'Artist 1', duration_ms: 240000 },
    },
    {
      id: 11,
      user_id: USER_ID,
      track_id: 'track-2',
      played_at: '2026-11-17T10:05:09.000Z',
      duration_ms: 8000,
      client_event_id: 'cccccccc-1111-4111-8111-111111111112',
      dtunes_tracks: { id: 'track-2', title: 'Song 2', artist: 'Artist 2', duration_ms: 200000 },
    },
    {
      id: 12,
      user_id: USER_ID,
      track_id: 'track-3',
      played_at: '2026-11-17T10:10:10.000Z',
      duration_ms: 175000,
      client_event_id: 'cccccccc-1111-4111-8111-111111111113',
      dtunes_tracks: { id: 'track-3', title: 'Song 3', artist: 'Artist 3', duration_ms: 180000 },
    },
    {
      id: 13,
      user_id: USER_ID,
      track_id: 'track-4',
      played_at: '2026-11-17T09:00:00.000Z',
      duration_ms: 190000,
      client_event_id: 'cccccccc-1111-4111-8111-111111111114',
      dtunes_tracks: { id: 'track-4', title: 'Song 4', artist: 'Artist 4', duration_ms: 200000 },
    }
  );

  const events = await store.fetchRemoteTasteEvents(USER_ID, { enabled: true, fetch: fakeFetch });
  const scores = store.deriveSongScores(events);

  const s1 = scores.find((s) => s.saavn_id === 'track-1');
  const s2 = scores.find((s) => s.saavn_id === 'track-2');
  const s3 = scores.find((s) => s.saavn_id === 'track-3');
  const s4 = scores.find((s) => s.saavn_id === 'track-4');

  assert.equal(s1.complete_count, 1, 'overlapping history play_complete must not double-count');
  assert.equal(s2.skip_count, 1, 'behavioral skip must be preserved');
  assert.equal(s2.play_count, 0, 'overlapping history play_start for a skip must be deduplicated');
  assert.equal(s3.complete_count, 1, 'queue_add must not suppress a subsequent history play_complete');
  assert.equal(s4.complete_count, 1, 'unrelated Android history row must be preserved');
});

test('POST /api/music/event falls back gracefully on Supabase error and works for anonymous users', async () => {
  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  try {
    // 1. Failing Supabase write still returns local event cleanly without throwing or leaking token.
    const failingFetch = async () => jsonResponse({ message: 'unavailable' }, 503);
    const ev = await store.recordEvent(
      {
        userId: USER_ID,
        songSaavnId: 'fallback-track',
        eventType: 'skip',
        playDurationSeconds: 2,
        songDurationSeconds: 200,
      },
      { enabled: true, accessToken: ACCESS_TOKEN, fetch: failingFetch }
    );
    assert.equal(ev.event_type, 'skip');
    assert.equal(ev.user_id, USER_ID);

    // 2. Anonymous user does not call remote Supabase when no custom fetch is injected.
    let remoteCalled = false;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      remoteCalled = true;
      return jsonResponse([], 201);
    };
    try {
      const anonEv = await store.recordEvent({
        userId: 'anon_local_user',
        songSaavnId: 'anon-track',
        eventType: 'queue_add',
      });
      assert.equal(remoteCalled, false, 'anonymous user must not hit Supabase');
      assert.equal(anonEv.user_id, 'anon_local_user');
    } finally {
      globalThis.fetch = prevFetch;
    }
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    store.clearStoreCache();
  }
});

test('GET /api/music/artist-radio and /api/music/playlist forward credentials and set private cache control when authenticated', async () => {
  const prevVercel = process.env.VERCEL;
  const prevFetch = globalThis.fetch;
  const seenRemoteAuth = [];

  process.env.VERCEL = '1';
  globalThis.fetch = async (url, options = {}) => {
    const strUrl = String(url);
    if (strUrl.includes('/rest/v1/')) {
      seenRemoteAuth.push({ url: strUrl, auth: options.headers && options.headers.authorization });
      return jsonResponse([]);
    }
    // Stub JioSaavn API calls so route returns quickly without external network.
    return jsonResponse({
      success: true,
      data: {
        results: [
          {
            id: 'saavn-1',
            name: 'Radio Song',
            artists: { primary: [{ name: 'Arijit Singh' }] },
            album: { name: 'Album' },
            language: 'hindi',
            duration: 210,
            image: [{ url: 'https://img.example/1.jpg' }],
            downloadUrl: [{ url: 'https://audio.example/1.mp3' }],
          },
        ],
      },
    });
  };

  const { server, baseUrl } = await startTestServer(vercelHandler);
  try {
    // Authenticated artist-radio -> must forward Bearer token to Supabase AND return no-store, private
    const authRadio = await httpRequest(
      `${baseUrl}/api/music/artist-radio?artist=Arijit%20Singh&userId=${USER_ID}&limit=15`,
      { headers: { authorization: `Bearer ${ACCESS_TOKEN}` } }
    );
    assert.equal(authRadio.status, 200);
    assert.equal(authRadio.headers['cache-control'], 'no-store, private');
    assert.ok(
      seenRemoteAuth.some((c) => c.url.includes('dtunes_behavioral_events') && c.auth === `Bearer ${ACCESS_TOKEN}`),
      'artist-radio must hydrate remote behavioral events with user Bearer token'
    );

    // Anonymous artist-radio -> keeps public cache-control
    const anonRadio = await httpRequest(
      `${baseUrl}/api/music/artist-radio?artist=Arijit%20Singh&limit=15`
    );
    assert.equal(anonRadio.status, 200);
    assert.match(String(anonRadio.headers['cache-control']), /^public,/);

    // Authenticated playlist -> must forward Bearer token to Supabase AND return no-store, private
    seenRemoteAuth.length = 0;
    const authPlaylist = await httpRequest(
      `${baseUrl}/api/music/playlist?type=discovery&userId=${USER_ID}&limit=15`,
      { headers: { authorization: `Bearer ${ACCESS_TOKEN}` } }
    );
    assert.equal(authPlaylist.status, 200);
    assert.equal(authPlaylist.headers['cache-control'], 'no-store, private');
    assert.ok(
      seenRemoteAuth.some((c) => c.url.includes('dtunes_behavioral_events') && c.auth === `Bearer ${ACCESS_TOKEN}`),
      'playlist route must hydrate remote behavioral events with user Bearer token'
    );
  } finally {
    server.close();
    globalThis.fetch = prevFetch;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test('web recommendationClient sends Authorization header, attaches clientEventId, and replays buffered events on reconnect/sign-in', async () => {
  const clientPath = path.join(__dirname, '..', 'src', 'js', 'recommendationClient.js');
  const clientSource = fs.readFileSync(clientPath, 'utf8');

  const lsStore = new Map();
  const localStorage = {
    getItem: (k) => (lsStore.has(String(k)) ? lsStore.get(String(k)) : null),
    setItem: (k, v) => lsStore.set(String(k), String(v)),
    removeItem: (k) => lsStore.delete(String(k)),
  };

  let online = false;
  let uuidCounter = 0;
  const listeners = new Map();
  const fetchCalls = [];
  let authCallback = null;

  const sandboxWindow = {
    addEventListener(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    cloudLibrary: {
      session: {
        access_token: ACCESS_TOKEN,
        user: { id: USER_ID },
      },
    },
    dverse: {
      onAuthStateChange(fn) {
        authCallback = fn;
      },
    },
  };

  const sandbox = {
    window: sandboxWindow,
    localStorage,
    navigator: { get onLine() { return online; } },
    fetch: async (url, opts = {}) => {
      fetchCalls.push({ url, opts });
      return { ok: true, status: 201, json: async () => ({ songs: [{ saavn_id: 's1', title: 'T', primary_artists: 'A' }] }) };
    },
    console: { warn() {}, log() {}, error() {} },
    crypto: { randomUUID: () => `11111111-1111-4111-8111-${String(++uuidCounter).padStart(12, '0')}` },
    AbortSignal: global.AbortSignal,
    URLSearchParams: global.URLSearchParams,
    Date,
    JSON,
    Math,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(clientSource, sandbox, { filename: clientPath });

  const client = sandboxWindow.recommendationClient;

  // 1. Offline: record skip & queue_add -> buffered in localStorage, no network calls.
  await client.recordEvent('skip', { id: 'offline-s1', name: 'Offline 1', artist: 'A', duration: 200 }, { playDurationSeconds: 2 });
  await client.recordEvent('queue_add', { id: 'offline-s2', name: 'Offline 2', artist: 'B', duration: 180 });
  assert.equal(fetchCalls.length, 0);
  const buffered = JSON.parse(localStorage.getItem('dtunesRecommendationEvents') || '[]');
  assert.equal(buffered.length, 2);
  assert.ok(buffered[0].clientEventId);
  assert.ok(buffered[1].clientEventId);

  // 2. Come online -> online listener replays buffered events with Bearer token and clears storage.
  online = true;
  for (const fn of (listeners.get('online') || [])) fn();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[0].url, '/api/music/event');
  assert.equal(fetchCalls[0].opts.headers.Authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.equal(JSON.parse(fetchCalls[0].opts.body).clientEventId, buffered[0].clientEventId);
  assert.equal(JSON.parse(localStorage.getItem('dtunesRecommendationEvents') || '[]').length, 0, 'confirmed events must be cleared from localStorage');

  // 3. Authenticated playlist and artist-radio fetches include Authorization header.
  await client.fetchPlaylist('discovery', { limit: 20, force: true });
  await client.fetchPlaylist('artist-radio', { artist: 'Arijit Singh', limit: 20, force: true });
  assert.equal(fetchCalls[2].opts.headers.Authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.equal(fetchCalls[3].opts.headers.Authorization, `Bearer ${ACCESS_TOKEN}`);

  // 4. Sign-in callback also triggers replay for events buffered while signed out.
  sandboxWindow.cloudLibrary.session = null;
  online = false;
  await client.recordEvent('repeat', { id: 'anon-then-signed-in', name: 'Track', artist: 'A', duration: 200 });
  assert.equal(JSON.parse(localStorage.getItem('dtunesRecommendationEvents') || '[]').length, 1);

  online = true;
  sandboxWindow.cloudLibrary.session = { access_token: ACCESS_TOKEN, user: { id: USER_ID } };
  assert.equal(typeof authCallback, 'function');
  authCallback('SIGNED_IN', sandboxWindow.cloudLibrary.session);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(fetchCalls.length, 5);
  assert.equal(JSON.parse(fetchCalls[4].opts.body).userId, USER_ID);
  assert.equal(JSON.parse(fetchCalls[4].opts.body).eventType, 'repeat');
  assert.equal(JSON.parse(localStorage.getItem('dtunesRecommendationEvents') || '[]').length, 0);
});
