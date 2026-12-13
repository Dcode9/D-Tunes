const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../lib/jsonStore');

function makeTempStorePath(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dtunes-${prefix}-`));
  return {
    dir,
    file: path.join(dir, 'recommendations.json'),
  };
}

function cleanupTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

test('DTUNES_STORE_PATH isolates store writes and flushStore persists atomically', async (t) => {
  const prevEnv = process.env.DTUNES_STORE_PATH;
  const tmp = makeTempStorePath('isolation');
  t.after(() => {
    store.clearStoreCache();
    if (prevEnv === undefined) delete process.env.DTUNES_STORE_PATH;
    else process.env.DTUNES_STORE_PATH = prevEnv;
    cleanupTempDir(tmp.dir);
  });

  process.env.DTUNES_STORE_PATH = tmp.file;
  store.clearStoreCache();

  const recorded = store.recordEvent({
    userId: 'user-isolated',
    song: {
      saavn_id: 'track-iso-1',
      title: 'Isolated Song',
      primary_artists: 'Artist A, Artist B',
      album: 'Isolated Album',
      language: 'Hindi',
      year: 2023,
      duration_seconds: 200,
    },
    eventType: 'play_complete',
    playDurationSeconds: 195,
    songDurationSeconds: 200,
    context: { mood: 'chill' },
  });

  // Return shape still includes hydrated song
  assert.equal(recorded.song.saavn_id, 'track-iso-1');
  assert.equal(recorded.song.title, 'Isolated Song');

  // Async debounced write does not synchronously create the file immediately
  assert.equal(fs.existsSync(tmp.file), false);

  // Explicit flushStore writes valid JSON atomically
  await store.flushStore();
  assert.equal(fs.existsSync(tmp.file), true);

  const rawOnDisk = JSON.parse(fs.readFileSync(tmp.file, 'utf8'));
  assert.equal(rawOnDisk.songs.length, 1);
  assert.equal(rawOnDisk.user_events.length, 1);
  // Persisted events are compact and do not duplicate the full dbSong object
  assert.equal('song' in rawOnDisk.user_events[0], false);

  // Capture in-memory snapshots before clearing cache
  const beforeProfile = structuredClone(store.getTasteProfile('user-isolated'));
  const beforeScores = structuredClone(store.getUserSongScores('user-isolated'));
  const beforeRecent = structuredClone(store.getRecentEvents('user-isolated', 24));
  const beforeHydrated = structuredClone(await store.hydrateUserEvents('user-isolated', { enabled: false }));

  // Clear cache and reload from disk
  store.clearStoreCache();
  const reloaded = store.load();
  assert.equal(reloaded.songs.length, 1);
  assert.equal(reloaded.user_events.length, 1);

  assert.deepEqual(store.getTasteProfile('user-isolated'), beforeProfile);
  assert.deepEqual(store.getUserSongScores('user-isolated'), beforeScores);
  assert.deepEqual(store.getRecentEvents('user-isolated', 24), beforeRecent);
  assert.deepEqual(await store.hydrateUserEvents('user-isolated', { enabled: false }), beforeHydrated);

  // Hydrated song is present on read-back
  assert.equal(store.getRecentEvents('user-isolated', 24)[0].song.saavn_id, 'track-iso-1');
  assert.equal(store.getUserSongScores('user-isolated')[0].song.saavn_id, 'track-iso-1');
});

test('incremental taste profile matches rebuildUserTasteProfile field-for-field across all event types', async (t) => {
  const prevEnv = process.env.DTUNES_STORE_PATH;
  const tmp = makeTempStorePath('parity');
  t.after(() => {
    store.clearStoreCache();
    if (prevEnv === undefined) delete process.env.DTUNES_STORE_PATH;
    else process.env.DTUNES_STORE_PATH = prevEnv;
    cleanupTempDir(tmp.dir);
  });

  process.env.DTUNES_STORE_PATH = tmp.file;
  store.clearStoreCache();

  const userId = 'user-parity';
  const songs = [
    {
      saavn_id: 's1',
      title: 'Track One',
      primary_artists: 'Arijit Singh, Pritam',
      album: 'Album Alpha',
      language: 'Hindi',
      year: 2022,
      duration_seconds: 240,
    },
    {
      saavn_id: 's2',
      title: 'Track Two',
      primary_artists: 'The Weeknd, Daft Punk',
      album: 'Starboy',
      language: 'English',
      year: 2016,
      duration_seconds: 230,
    },
    {
      saavn_id: 's3',
      title: 'Track Three',
      primary_artists: 'Anirudh Ravichander',
      album: '',
      language: '',
      year: null,
      duration_seconds: 180,
    },
  ];

  const events = [
    { song: songs[0], eventType: 'play_start', playDurationSeconds: 120, songDurationSeconds: 240, context: { mood: 'happy' } },
    { song: songs[0], eventType: 'play_complete', playDurationSeconds: 235, songDurationSeconds: 240, context: { mood: 'happy' } },
    { song: songs[1], eventType: 'skip', playDurationSeconds: 20, songDurationSeconds: 230, context: { mood: 'energetic' } },
    { song: songs[1], eventType: 'skip', playDurationSeconds: 90, songDurationSeconds: 230 },
    { song: songs[0], eventType: 'like', context: { mood: 'romantic' } },
    { song: songs[0], eventType: 'unlike', context: { mood: 'romantic' } },
    { song: songs[1], eventType: 'search_play', playDurationSeconds: 180, songDurationSeconds: 230, context: { mood: 'chill' } },
    { song: songs[2], eventType: 'playlist_add', context: { mood: 'focus' } },
    { song: songs[0], eventType: 'repeat', playDurationSeconds: 240, songDurationSeconds: 240 },
    { song: songs[2], eventType: 'queue_add' },
  ];

  for (const evt of events) {
    store.recordEvent({ userId, ...evt });
  }

  const incremental = structuredClone(store.getTasteProfile(userId));
  const rebuilt = structuredClone(store.rebuildUserTasteProfile(userId));

  assert.equal(incremental.user_id, rebuilt.user_id);
  assert.deepEqual(incremental.language_scores_json, rebuilt.language_scores_json);
  assert.deepEqual(incremental.artist_scores_json, rebuilt.artist_scores_json);
  assert.deepEqual(incremental.album_scores_json, rebuilt.album_scores_json);
  assert.deepEqual(incremental.decade_scores_json, rebuilt.decade_scores_json);
  assert.deepEqual(incremental.mood_scores_json, rebuilt.mood_scores_json);
});

test('bounded event retention caps user_events at 1000 per user while preserving cumulative scores', async (t) => {
  const prevEnv = process.env.DTUNES_STORE_PATH;
  const tmp = makeTempStorePath('retention');
  t.after(() => {
    store.clearStoreCache();
    if (prevEnv === undefined) delete process.env.DTUNES_STORE_PATH;
    else process.env.DTUNES_STORE_PATH = prevEnv;
    cleanupTempDir(tmp.dir);
  });

  process.env.DTUNES_STORE_PATH = tmp.file;
  store.clearStoreCache();

  const song = {
    saavn_id: 'cap-song-1',
    title: 'Cap Track',
    primary_artists: 'Cap Artist',
    album: 'Cap Album',
    language: 'Hindi',
    year: 2024,
    duration_seconds: 200,
  };

  for (let i = 0; i < 1050; i += 1) {
    store.recordEvent({
      userId: 'user-capped',
      song,
      eventType: 'play_start',
      playDurationSeconds: 100,
      songDurationSeconds: 200,
    });
  }

  const data = store.load();
  assert.equal(data.user_events.length, 1000);
  // Cumulative play_count reflects all 1050 events
  const scores = store.getUserSongScores('user-capped');
  assert.equal(scores.length, 1);
  assert.equal(scores[0].play_count, 1050);

  // Concurrent flushes serialize cleanly and produce valid JSON
  await Promise.all([store.flushStore(), store.flushStore(), store.flushStore()]);
  const parsed = JSON.parse(fs.readFileSync(tmp.file, 'utf8'));
  assert.equal(parsed.user_events.length, 1000);
});
