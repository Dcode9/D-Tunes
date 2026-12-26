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

test('trackCatalogService: pre-check skips 100 existing complete rows with 0 upstream calls and 0 upserts', async () => {
  const trackIds = Array.from({ length: 100 }, (_, i) => `existing-${i + 1}`);
  let precheckCalls = 0;
  let upstreamCalls = 0;
  let upsertCalls = 0;

  const existingRows = trackIds.map((id, i) => ({
    id,
    title: `Complete Track ${i + 1}`,
    artist: `Complete Artist ${i + 1}`,
    album: `Complete Album ${i + 1}`,
    duration_ms: 200000,
    artwork_url: `https://c.saavncdn.com/${i + 1}/cover-500x500.jpg`,
    source: 'jiosaavn',
    metadata: { album: `Complete Album ${i + 1}`, duration: 200 },
  }));

  const res = await trackCatalogService.registerCatalogTracks(
    { trackIds },
    {
      fetchExistingTracks: async (ids) => {
        precheckCalls += 1;
        assert.equal(ids.length, 100);
        return existingRows;
      },
      fetchCatalogSong: async () => {
        upstreamCalls += 1;
        return null;
      },
      upsertTracks: async () => {
        upsertCalls += 1;
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(precheckCalls, 1);
  assert.equal(upstreamCalls, 0);
  assert.equal(upsertCalls, 0);
  assert.equal(res.registeredIds.length, 100);
  assert.equal(res.tracks.length, 100);
  assert.deepEqual(res.registeredIds, trackIds);
});

test('trackCatalogService: refetches only missing and placeholder rows while skipping complete rows, and force:true refetches all', async () => {
  const fetchedIds = [];
  const upsertedBatches = [];
  const existingRows = [
    {
      id: 'complete-1',
      title: 'Good Song',
      artist: 'Good Artist',
      album: 'Good Album',
      duration_ms: 210000,
      artwork_url: 'https://c.saavncdn.com/1/good-500x500.jpg',
      source: 'jiosaavn',
      metadata: {},
    },
    {
      id: 'placeholder-1',
      title: 'Unknown Track',
      artist: null,
      album: null,
      duration_ms: null,
      artwork_url: null,
      source: 'jiosaavn',
      metadata: {},
    },
  ];

  const deps = {
    fetchExistingTracks: async () => existingRows,
    fetchCatalogSong: async (id) => {
      fetchedIds.push(id);
      return {
        id,
        title: `Healed ${id}`,
        artist: `Artist ${id}`,
        album: `Album ${id}`,
        duration_seconds: 180,
        img: `https://c.saavncdn.com/${id}/cover-500x500.jpg`,
      };
    },
    upsertTracks: async (rows) => {
      upsertedBatches.push(rows);
    },
  };

  const res = await trackCatalogService.registerCatalogTracks(
    { trackIds: ['complete-1', 'placeholder-1', 'missing-1'] },
    deps
  );

  assert.equal(res.ok, true);
  assert.deepEqual(fetchedIds.sort(), ['missing-1', 'placeholder-1']);
  assert.equal(upsertedBatches.length, 1);
  assert.deepEqual(upsertedBatches[0].map((r) => r.id).sort(), ['missing-1', 'placeholder-1']);
  assert.deepEqual(res.registeredIds, ['complete-1', 'placeholder-1', 'missing-1']);

  // With force: true, even complete-1 must be refetched and upserted
  fetchedIds.length = 0;
  upsertedBatches.length = 0;
  const forcedRes = await trackCatalogService.registerCatalogTracks(
    { trackIds: ['complete-1', 'placeholder-1'], force: true },
    deps
  );
  assert.equal(forcedRes.ok, true);
  assert.deepEqual(fetchedIds.sort(), ['complete-1', 'placeholder-1']);
  assert.equal(upsertedBatches.length, 1);
  assert.equal(upsertedBatches[0].length, 2);
});

test('trackCatalogService: aborting signal stops concurrency pool and returns retryable 503', async () => {
  const controller = new AbortController();
  let started = 0;
  const ids = Array.from({ length: 20 }, (_, i) => `abort-${i + 1}`);

  const res = await trackCatalogService.registerCatalogTracks(
    { trackIds: ids },
    {
      concurrency: 2,
      signal: controller.signal,
      fetchExistingTracks: async () => [],
      fetchCatalogSong: async (id, { signal }) => {
        started += 1;
        if (started >= 2) controller.abort();
        if (signal && signal.aborted) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        }
        return {
          id,
          title: `Song ${id}`,
          artist: 'Artist',
          img: 'https://c.saavncdn.com/a/cover.jpg',
        };
      },
      upsertTracks: async () => {
        throw new Error('must not upsert after abort');
      },
    }
  );

  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.equal(res.retryable, true);
  assert.equal(res.aborted, true);
  assert.ok(started < ids.length, `Expected abort to stop pool early, started=${started}`);
});




