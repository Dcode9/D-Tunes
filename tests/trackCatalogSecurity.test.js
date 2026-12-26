'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');
const trackCatalogService = require('../lib/trackCatalogService');
const serverHandler = require('../server');

const ROOT = path.resolve(__dirname, '..');

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(payload) {
      this.body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8');
    },
    json() {
      return JSON.parse(this.body.toString('utf8'));
    },
  };
}

test('trackCatalogService: rejects invalid/empty bodies and oversized batches', async () => {
  const empty = await trackCatalogService.registerCatalogTracks({});
  assert.equal(empty.ok, false);
  assert.equal(empty.status, 400);

  const proto = await trackCatalogService.registerCatalogTracks(
    JSON.parse('{"trackIds":["abc"],"__proto__":{"polluted":true}}')
  );
  assert.equal(proto.ok, false);
  assert.equal(proto.status, 400);

  const badIds = await trackCatalogService.registerCatalogTracks({
    trackIds: ['../etc/passwd', 'id with spaces', ''],
  });
  assert.equal(badIds.ok, false);
  assert.equal(badIds.status, 400);

  const tooMany = await trackCatalogService.registerCatalogTracks({
    trackIds: Array.from({ length: 101 }, (_, i) => `track-${i}`),
  });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.status, 400);
});

test('trackCatalogService: fetches canonical JioSaavn metadata, strips url, ignores client fields, and upserts via service_role', async () => {
  const upsertedBatches = [];
  const res = await trackCatalogService.registerCatalogTracks(
    {
      trackIds: ['song-123', 'song-123'],
      // Attacker-supplied fields must be completely ignored
      title: 'Evil Squatted Title',
      url: 'https://evil.example.com/malicious.mp3',
      metadata: { url: 'https://evil.example.com/malicious.mp3', injected: true },
    },
    {
      fetchCatalogSong: async (id) => ({
        id,
        title: 'Canonical Song',
        artist: 'Canonical Artist',
        album: 'Canonical Album',
        language: 'hindi',
        year: 2025,
        duration_seconds: 215,
        img: 'https://c.saavncdn.com/123/canonical-500x500.jpg',
        url: 'https://aac.saavncdn.com/123/canonical_320.mp4',
        play_url: 'https://aac.saavncdn.com/123/canonical_320.mp4',
      }),
      upsertTracks: async (rows) => {
        upsertedBatches.push(rows);
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.deepEqual(res.registeredIds, ['song-123']);
  assert.equal(upsertedBatches.length, 1);
  assert.equal(upsertedBatches[0].length, 1);

  const row = upsertedBatches[0][0];
  assert.equal(row.id, 'song-123');
  assert.equal(row.title, 'Canonical Song');
  assert.equal(row.artist, 'Canonical Artist');
  assert.equal(row.album, 'Canonical Album');
  assert.equal(row.duration_ms, 215000);
  assert.equal(row.artwork_url, 'https://c.saavncdn.com/123/canonical-500x500.jpg');
  assert.equal(row.source, 'jiosaavn');
  assert.deepEqual(row.metadata, {
    album: 'Canonical Album',
    language: 'hindi',
    year: 2025,
    duration: 215,
  });
  assert.equal(row.metadata.url, undefined, 'stream URL must never be stored in shared metadata');
  assert.equal(row.metadata.play_url, undefined);
  assert.equal(row.metadata.injected, undefined);
});

test('trackCatalogService: returns retryable 503 on transient upstream failure without persisting unverified data', async () => {
  let upsertCalled = false;
  const res = await trackCatalogService.registerCatalogTracks(
    { trackIds: ['transient-fail-1'] },
    {
      fetchCatalogSong: async () => {
        throw new Error('Upstream JioSaavn timeout');
      },
      upsertTracks: async () => {
        upsertCalled = true;
      },
    }
  );

  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.equal(res.retryable, true);
  assert.deepEqual(res.failedIds, ['transient-fail-1']);
  assert.equal(upsertCalled, false, 'must not upsert when upstream lookup fails');
});

test('POST /api/catalog/tracks/register rejects unauthenticated requests with 401', async () => {
  const req = {
    method: 'POST',
    url: '/api/catalog/tracks/register',
    headers: { host: 'localhost:3000' },
    body: { trackIds: ['song-1'] },
  };
  const res = createMockRes();
  await serverHandler(req, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error, 'Unauthorized');
});


test('trackCatalogService: pre-check skips upstream and upsert for 100 existing track IDs', async () => {
  const trackIds = Array.from({ length: 100 }, (_, i) => `existing-track-${i}`);
  let precheckQueries = 0;
  let upsertQueries = 0;
  let upstreamCalls = 0;

  const mockFetch = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    if (method === 'GET' && String(url).includes('/rest/v1/dtunes_tracks?select=id&id=in.(')) {
      precheckQueries += 1;
      return {
        ok: true,
        status: 200,
        json: async () => trackIds.map((id) => ({ id })),
      };
    }
    if (method === 'POST' && String(url).includes('/rest/v1/dtunes_tracks')) {
      upsertQueries += 1;
      return { ok: true, status: 201 };
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const res = await trackCatalogService.registerCatalogTracks(
    { trackIds },
    {
      supabaseUrl: 'https://example.supabase.co',
      serviceRoleKey: 'service-role-test-key',
      fetch: mockFetch,
      fetchCatalogSong: async () => {
        upstreamCalls += 1;
        throw new Error('Upstream should not be called for existing tracks');
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(precheckQueries, 1);
  assert.equal(upstreamCalls, 0);
  assert.equal(upsertQueries, 0);
  assert.equal(res.registeredIds.length, 100);
  assert.deepEqual(res.registeredIds, trackIds);
});

test('trackCatalogService: mixed batch fetches and upserts only missing track IDs while returning all valid IDs', async () => {
  const precheckCalls = [];
  const upstreamFetched = [];
  const upsertedRows = [];

  const mockFetch = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    if (method === 'GET' && String(url).includes('/rest/v1/dtunes_tracks?select=id&id=in.(')) {
      precheckCalls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => [{ id: 'exist-1' }, { id: 'exist-2' }],
      };
    }
    if (method === 'POST' && String(url).includes('/rest/v1/dtunes_tracks?on_conflict=id')) {
      upsertedRows.push(...JSON.parse(opts.body));
      return { ok: true, status: 201 };
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const res = await trackCatalogService.registerCatalogTracks(
    { trackIds: ['exist-1', 'new-1', 'exist-2', 'new-2'] },
    {
      supabaseUrl: 'https://example.supabase.co',
      serviceRoleKey: 'service-role-test-key',
      fetch: mockFetch,
      fetchCatalogSong: async (id) => {
        upstreamFetched.push(id);
        return {
          id,
          title: `Canonical ${id}`,
          artist: 'Artist',
          duration_seconds: 180,
          img: 'https://c.saavncdn.com/cover.jpg',
        };
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(precheckCalls.length, 1);
  assert.deepEqual(upstreamFetched, ['new-1', 'new-2']);
  assert.deepEqual(upsertedRows.map((r) => r.id), ['new-1', 'new-2']);
  assert.deepEqual(res.registeredIds, ['exist-1', 'new-1', 'exist-2', 'new-2']);
});

test('trackCatalogService: returns retryable 503 when pre-check query fails without upstream calls or writes', async () => {
  let upstreamCalls = 0;
  let upsertCalls = 0;

  const mockFetch = async (url, opts = {}) => {
    if ((opts.method || 'GET').toUpperCase() === 'GET') {
      return { ok: false, status: 500 };
    }
    upsertCalls += 1;
    return { ok: true, status: 201 };
  };

  const res = await trackCatalogService.registerCatalogTracks(
    { trackIds: ['song-a', 'song-b'] },
    {
      supabaseUrl: 'https://example.supabase.co',
      serviceRoleKey: 'service-role-test-key',
      fetch: mockFetch,
      fetchCatalogSong: async () => {
        upstreamCalls += 1;
        return { id: 'song-a', title: 'Song A' };
      },
    }
  );

  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.equal(res.retryable, true);
  assert.equal(upstreamCalls, 0);
  assert.equal(upsertCalls, 0);
});

test('trackCatalogService: aborting signal mid-batch stops subsequent concurrency waves and avoids partial upsert', async () => {
  const controller = new AbortController();
  const trackIds = Array.from({ length: 18 }, (_, i) => `wave-track-${i}`);
  let upstreamCalls = 0;
  let upsertCalled = false;

  const res = await trackCatalogService.registerCatalogTracks(
    { trackIds },
    {
      concurrency: 3,
      signal: controller.signal,
      fetchExistingTrackIds: async () => new Set(),
      fetchCatalogSong: async (id, { signal } = {}) => {
        upstreamCalls += 1;
        if (upstreamCalls === 2) {
          controller.abort(new Error('Client disconnected'));
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (signal && signal.aborted) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          throw err;
        }
        return { id, title: `Track ${id}` };
      },
      upsertTracks: async () => {
        upsertCalled = true;
      },
    }
  );

  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.equal(res.retryable, true);
  assert.equal(res.aborted, true);
  assert.equal(upsertCalled, false, 'must not persist partial rows when aborted');
  assert.ok(upstreamCalls <= 6, `expected subsequent waves to stop after abort, got ${upstreamCalls} calls`);
});

test('POST /api/catalog/tracks/register propagates client disconnect abort signal', async () => {
  const { EventEmitter } = require('node:events');
  const origAuth = trackCatalogService.authenticateRequest;
  const origRegister = trackCatalogService.registerCatalogTracks;
  let observedSignal = null;
  let abortedObserved = false;

  try {
    trackCatalogService.authenticateRequest = async () => 'user-abort-test';
    trackCatalogService.registerCatalogTracks = async (_body, deps = {}) => {
      observedSignal = deps.signal || null;
      await new Promise((resolve) => {
        if (observedSignal && observedSignal.aborted) {
          abortedObserved = true;
          resolve();
          return;
        }
        if (observedSignal) {
          observedSignal.addEventListener('abort', () => {
            abortedObserved = true;
            resolve();
          }, { once: true });
        } else {
          setTimeout(resolve, 50);
        }
      });
      return { ok: false, status: 503, retryable: true, aborted: true, error: 'Aborted' };
    };

    const emitter = new EventEmitter();
    const res = Object.assign(emitter, createMockRes(), { writableEnded: false });
    const req = {
      method: 'POST',
      url: '/api/catalog/tracks/register',
      headers: { host: 'localhost:3000', authorization: 'Bearer test-token' },
      body: { trackIds: ['song-abort-1'] },
    };

    const handlerPromise = serverHandler(req, res);
    await new Promise((resolve) => setTimeout(resolve, 10));
    res.emit('close');
    await handlerPromise;

    assert.ok(observedSignal, 'registerCatalogTracks must receive an AbortSignal');
    assert.equal(observedSignal.aborted, true, 'AbortSignal must abort when response closes');
    assert.equal(abortedObserved, true);
  } finally {
    trackCatalogService.authenticateRequest = origAuth;
    trackCatalogService.registerCatalogTracks = origRegister;
  }
});

test('dverseClient: session registration set deduplicates hydrated/confirmed tracks and clears on signOut or user change', async () => {
  const env = createTestEnvironment();
  const sandbox = env.window;
  sandbox.window = sandbox;
  sandbox.document = env.document;
  sandbox.localStorage = env.localStorage;
  sandbox.sessionStorage = env.sessionStorage;
  sandbox.navigator = env.navigator;
  sandbox.URLSearchParams = URLSearchParams;
  sandbox.location = {
    origin: 'https://tunes.d-verse.in',
    pathname: '/',
    search: '',
    hash: '',
    href: 'https://tunes.d-verse.in/',
  };
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.CustomEvent = globalThis.CustomEvent || class CustomEvent {
    constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; }
  };

  let activeSession = { access_token: 'token-user-1', user: { id: 'user-1' } };
  let authChangeListener = null;
  const registerBodies = [];

  sandbox.fetch = async (url, opts = {}) => {
    if (String(url).endsWith('/api/catalog/tracks/register') && opts.method === 'POST') {
      const parsed = JSON.parse(opts.body);
      registerBodies.push(parsed.trackIds);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, registeredIds: parsed.trackIds }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  sandbox.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: activeSession }, error: null }),
        signOut: async () => {
          activeSession = null;
          if (authChangeListener) authChangeListener('SIGNED_OUT', null);
          return { error: null };
        },
        onAuthStateChange: (cb) => {
          authChangeListener = cb;
          return { data: { subscription: { unsubscribe() {} } } };
        },
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            order: async () => ({
              data: [
                {
                  track_id: 'hydrated-1',
                  created_at: '2026-01-01T00:00:00Z',
                  dtunes_tracks: {
                    id: 'hydrated-1',
                    title: 'Hydrated Track',
                    artist: 'Hydrated Artist',
                  },
                },
              ],
              error: null,
            }),
          }),
        }),
      }),
    }),
  };

  const dverseCode = fs.readFileSync(path.join(ROOT, 'src', 'js', 'dverseClient.js'), 'utf8');
  vm.runInNewContext(dverseCode, sandbox);
  sandbox.dverse.onAuthStateChange(() => {});

  // 1. Hydrate from cloud read
  const likes = await sandbox.dverse.dtunes.listLikes();
  assert.equal(likes.length, 1);
  assert.equal(likes[0].id, 'hydrated-1');

  // 2. Upserting an already-hydrated track triggers 0 POST requests
  await sandbox.dverse.dtunes.upsertTrack({ id: 'hydrated-1', title: 'Hydrated Track' });
  assert.equal(registerBodies.length, 0);

  // 3. Upserting a new track registers it once; repeating triggers 0 extra POSTs
  await sandbox.dverse.dtunes.upsertTrack({ id: 'new-1', title: 'New Track 1' });
  assert.deepEqual(registerBodies, [['new-1']]);
  await sandbox.dverse.dtunes.upsertTrack({ id: 'new-1', title: 'New Track 1' });
  assert.equal(registerBodies.length, 1);

  // 4. Signing out clears the session set
  await sandbox.dverse.signOut();
  activeSession = { access_token: 'token-user-1-relogin', user: { id: 'user-1' } };
  authChangeListener('SIGNED_IN', activeSession);
  await sandbox.dverse.dtunes.upsertTrack({ id: 'new-1', title: 'New Track 1' });
  assert.equal(registerBodies.length, 2);
  assert.deepEqual(registerBodies[1], ['new-1']);

  // 5. Switching to a different user also clears the session set
  activeSession = { access_token: 'token-user-2', user: { id: 'user-2' } };
  authChangeListener('SIGNED_IN', activeSession);
  await sandbox.dverse.dtunes.upsertTrack({ id: 'new-1', title: 'New Track 1' });
  assert.equal(registerBodies.length, 3);
  assert.deepEqual(registerBodies[2], ['new-1']);
});
