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



