'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const serverHandler = require('../server');
const store = require('../lib/jsonStore');

function withTempWorkspace(fn) {
  return async () => {
    const originalCwd = process.cwd();
    const originalVercel = process.env.VERCEL;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-event-hardening-'));
    try {
      delete process.env.VERCEL;
      process.chdir(tmpDir);
      store.clearStoreCache();
      await fn(tmpDir);
    } finally {
      await store.flush().catch(() => {});
      store.clearStoreCache();
      process.chdir(originalCwd);
      if (originalVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = originalVercel;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

async function startTestServer() {
  const srv = http.createServer((req, res) => serverHandler(req, res));
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  return {
    port,
    close: () => new Promise((resolve) => srv.close(resolve)),
  };
}

test('POST /api/music/event rejects oversized context payloads and keeps recommendations.json bounded', withTempWorkspace(async (tmpDir) => {
  const srv = await startTestServer();
  try {
    const pad = 'A'.repeat(100 * 1024);
    for (let i = 1; i <= 8; i++) {
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/music/event`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          userId: 'verify-dos-user',
          eventType: 'play_start',
          songSaavnId: `song-${i}`,
          context: { pad },
        }),
      });
      assert.equal(res.status, 413, `request ${i} with 100 KB context.pad should be rejected with 413`);
    }

    await store.flush();
    const dataFile = path.join(tmpDir, 'data', 'recommendations.json');
    assert.equal(fs.existsSync(dataFile), false, 'rejected oversized requests must not grow recommendations.json');
  } finally {
    await srv.close();
  }
}));

test('POST /api/music/event accepts normal events, preserves event.song in response, and strips song/raw_metadata_json from persisted user_events', withTempWorkspace(async (tmpDir) => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/music/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: 'normal-user',
        eventType: 'play_complete',
        songSaavnId: 'song-normal-1',
        playDurationSeconds: 205,
        songDurationSeconds: 210,
        song: {
          saavn_id: 'song-normal-1',
          title: 'Normal Song',
          primary_artists: 'Normal Artist',
          album: 'Normal Album',
          language: 'Hindi',
          year: 2023,
          duration_seconds: 210,
          image_url: 'https://cdn.example.com/normal.jpg',
          play_url: 'https://cdn.example.com/normal.mp3',
          raw_metadata_json: { largeBlob: 'x'.repeat(2048) },
        },
        context: { source: 'player', mood: 'happy' },
      }),
    });

    assert.equal(res.status, 201);
    const body = await res.json();
    assert.ok(body.event, 'response must include event');
    assert.equal(body.event.user_id, 'normal-user');
    assert.ok(body.event.song, 'HTTP 201 response must preserve event.song');
    assert.equal(body.event.song.saavn_id, 'song-normal-1');
    assert.equal(body.event.song.title, 'Normal Song');
    assert.equal(body.event.song.raw_metadata_json, undefined);

    const scores = store.getUserSongScores('normal-user');
    assert.equal(scores.length, 1);
    assert.ok(scores[0].score > 0);
    assert.equal(scores[0].complete_count, 1);

    const profile = store.getTasteProfile('normal-user');
    assert.ok(profile.language_scores_json.Hindi > 0);
    assert.ok(profile.artist_scores_json['Normal Artist'] > 0);
    assert.ok(profile.mood_scores_json.happy > 0);

    await store.flush();
    const dataFile = path.join(tmpDir, 'data', 'recommendations.json');
    assert.equal(fs.existsSync(dataFile), true);
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert.equal(persisted.user_events.length, 1);
    assert.equal(persisted.user_events[0].song, undefined, 'persisted user_events must not embed full song object');
    assert.equal(persisted.user_events[0].song_id, persisted.songs[0].id);
    assert.equal(persisted.songs[0].raw_metadata_json, undefined, 'persisted songs must not store raw_metadata_json');
  } finally {
    await srv.close();
  }
}));

test('jsonStore enforces ring-buffer caps on collections and bounds recommendations.json file size', withTempWorkspace(async (tmpDir) => {
  const totalEvents = store.STORE_LIMITS.user_events + 150;
  for (let i = 0; i < totalEvents; i++) {
    const songIndex = i % (store.STORE_LIMITS.songs + 100);
    const userIndex = i % (store.STORE_LIMITS.user_taste_profiles + 50);
    store.recordEvent({
      userId: `user-${userIndex}`,
      eventType: 'play_start',
      songSaavnId: `saavn-${songIndex}`,
      song: {
        saavn_id: `saavn-${songIndex}`,
        title: `Song ${songIndex}`,
        primary_artists: `Artist ${songIndex % 20}`,
        album: `Album ${songIndex % 10}`,
        language: 'Hindi',
        year: 2024,
        raw_metadata_json: { bloat: 'Z'.repeat(5000) },
      },
      context: { source: 'test', pad: 'P'.repeat(5000) },
    });
  }

  const data = store.load();
  assert.equal(data.user_events.length, store.STORE_LIMITS.user_events);
  assert.equal(data.songs.length, store.STORE_LIMITS.songs);
  assert.ok(data.user_song_scores.length <= store.STORE_LIMITS.user_song_scores);
  assert.equal(data.user_taste_profiles.length, store.STORE_LIMITS.user_taste_profiles);

  // Oldest events were evicted; newest event ID is preserved
  assert.equal(data.user_events[data.user_events.length - 1].id, totalEvents);
  assert.equal(data.user_events[0].id, totalEvents - store.STORE_LIMITS.user_events + 1);

  await store.flush();
  const dataFile = path.join(tmpDir, 'data', 'recommendations.json');
  const stat = fs.statSync(dataFile);
  // Bounded store with stripped metadata and capped strings stays compact (< 2 MB even at full capacity)
  assert.ok(stat.size < 2 * 1024 * 1024, `expected bounded store size < 2MB, got ${stat.size} bytes`);

  // Readers still hydrate song by song_id
  const latestUser = `user-${(totalEvents - 1) % (store.STORE_LIMITS.user_taste_profiles + 50)}`;
  const recent = store.getRecentEvents(latestUser, 24);
  assert.ok(recent.length > 0);
  assert.ok(recent[recent.length - 1].song && recent[recent.length - 1].song.saavn_id);
}));

test('jsonStore async flush handles read-only/unwritable paths without throwing', withTempWorkspace(async (tmpDir) => {
  // Create a regular file named 'data' so mkdirSync/mkdir('data') fails with EEXIST/ENOTDIR
  fs.writeFileSync(path.join(tmpDir, 'data'), 'not-a-directory');
  assert.doesNotThrow(() => {
    store.recordEvent({
      userId: 'ro-user',
      eventType: 'like',
      songSaavnId: 'ro-song',
    });
  });
  await assert.doesNotReject(() => store.flush());
}));
