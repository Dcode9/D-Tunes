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

test('dverseClient: songFromTrack strips metadata.url and unknown fields while keeping allowlisted display fields', async () => {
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

  let directTrackUpsertCalled = false;
  const fetchCalls = [];
  sandbox.fetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, registeredIds: ['track-safe-1'] }),
    };
  };

  sandbox.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ({
          data: { session: { access_token: 'valid-token-1234567890', user: { id: 'user-1' } } },
          error: null,
        }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      },
      from: (table) => ({
        upsert: async () => {
          if (table === 'dtunes_tracks') directTrackUpsertCalled = true;
          return { data: null, error: null };
        },
        select: () => ({
          eq: () => ({
            order: async () => ({
              data: [
                {
                  track_id: 'track-safe-1',
                  created_at: '2026-01-01T00:00:00Z',
                  dtunes_tracks: {
                    id: 'track-safe-1',
                    title: 'Safe Title',
                    artist: 'Safe Artist',
                    album: null,
                    duration_ms: 198000,
                    artwork_url: 'https://c.saavncdn.com/safe.jpg',
                    source: 'jiosaavn',
                    metadata: {
                      url: 'https://evil.example.com/squatted.mp3',
                      play_url: 'https://evil.example.com/squatted2.mp3',
                      img: 'javascript:alert(1)',
                      name: 'Spoofed Name',
                      album: 'Allowlisted Album',
                      language: 'punjabi',
                      year: 2024,
                      duration: 198,
                      arbitraryUntrusted: 'drop-me',
                    },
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

  const likes = await sandbox.dverse.dtunes.listLikes();
  assert.equal(likes.length, 1);
  assert.equal(likes[0].id, 'track-safe-1');
  assert.equal(likes[0].name, 'Safe Title');
  assert.equal(likes[0].img, 'https://c.saavncdn.com/safe.jpg');
  assert.equal(likes[0].album, 'Allowlisted Album');
  assert.equal(likes[0].language, 'punjabi');
  assert.equal(likes[0].year, 2024);
  assert.equal(likes[0].duration, 198);
  assert.equal(likes[0].url, undefined, 'metadata.url must be stripped');
  assert.equal(likes[0].play_url, undefined, 'metadata.play_url must be stripped');
  assert.equal(likes[0].arbitraryUntrusted, undefined, 'untrusted metadata keys must be stripped');

  await sandbox.dverse.dtunes.upsertTrack({ id: 'track-safe-1', title: 'Ignored Client Title' });
  assert.equal(directTrackUpsertCalled, false, 'upsertTrack must not write directly to dtunes_tracks');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, '/api/catalog/tracks/register');
  assert.equal(fetchCalls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(fetchCalls[0].opts.body), { trackIds: ['track-safe-1'] });
});

test('jiosaavnAPI.isStreamingUrl enforces audio CDN host allowlist', () => {
  const apiCode = fs.readFileSync(path.join(ROOT, 'src', 'js', 'api.js'), 'utf8');
  const sandbox = {
    window: { location: { origin: 'https://tunes.d-verse.in' } },
    state: { quality: 'high' },
    FALLBACK_ART: 'DTunes.svg',
    sanitizeImageUrl: (u) => u,
    utils: { decodeHtml: (s) => s, deduplicateSongs: (a) => a, areDuplicateTracks: () => false },
    URL,
    console,
  };
  vm.runInNewContext(apiCode, sandbox);
  const { isStreamingUrl } = sandbox.window.jiosaavnAPI;

  // Allowed URLs
  assert.equal(isStreamingUrl('https://aac.saavncdn.com/871/song_320.mp4'), true);
  assert.equal(isStreamingUrl('https://h.saavncdn.com/track.mp4'), true);
  assert.equal(isStreamingUrl('https://media.cdnsrv.jio.com/stream.mp4'), true);
  assert.equal(isStreamingUrl('https://audio.jiocdn.com/track.mp4'), true);
  assert.equal(
    isStreamingUrl('/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/871/song_320.mp4')),
    true
  );
  assert.equal(
    isStreamingUrl('https://tunes.d-verse.in/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/871/song_320.mp4')),
    true
  );

  // Rejected URLs
  assert.equal(isStreamingUrl('https://evil.example.com/audio.mp3'), false);
  assert.equal(isStreamingUrl('http://aac.saavncdn.com/871/song_320.mp4'), false);
  assert.equal(isStreamingUrl('https://evil-saavncdn.com/song.mp4'), false);
  assert.equal(isStreamingUrl('https://user:pass@aac.saavncdn.com/song.mp4'), false);
  assert.equal(isStreamingUrl('https://aac.saavncdn.com:8443/song.mp4'), false);
  assert.equal(isStreamingUrl('javascript:alert(1)'), false);
  assert.equal(
    isStreamingUrl('/api/catalog/stream-proxy?url=' + encodeURIComponent('https://evil.example.com/audio.mp3')),
    false
  );
});

test('player.js refuses non-allowlisted track.url and resolves canonical stream URL via jiosaavnAPI.getSong', async () => {
  const apiCode = fs.readFileSync(path.join(ROOT, 'src', 'js', 'api.js'), 'utf8');
  const playerCode = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');
  const env = createTestEnvironment();
  const sandbox = env.window;
  sandbox.window = sandbox;
  sandbox.document = env.document;
  sandbox.localStorage = env.localStorage;
  sandbox.sessionStorage = env.sessionStorage;
  sandbox.navigator = env.navigator;
  sandbox.URL = URL;
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.setInterval = () => 0;
  sandbox.clearInterval = () => {};
  sandbox.requestAnimationFrame = () => 0;
  sandbox.cancelAnimationFrame = () => {};
  sandbox.FALLBACK_ART = 'DTunes.svg';
  sandbox.sanitizeImageUrl = (u) => u;
  sandbox.utils = { decodeHtml: (s) => s, deduplicateSongs: (a) => a, areDuplicateTracks: () => false };
  sandbox.state = {
    quality: 'high',
    queue: [],
    currentIndex: -1,
    currentTrack: null,
    playing: false,
    loading: false,
    playHistory: [],
    volume: 1,
    muted: false,
    repeat: 'none',
    shuffle: false,
    autoplay: false,
    crossfade: 0,
    isSeeking: false,
  };

  vm.runInNewContext(apiCode, sandbox);

  let audioSrcAssigned = [];
  const mockAudio = {
    _src: '',
    get src() { return this._src; },
    set src(val) { this._src = val; audioSrcAssigned.push(val); },
    volume: 1,
    muted: false,
    paused: true,
    currentTime: 0,
    duration: 200,
    crossOrigin: null,
    addEventListener() {},
    removeEventListener() {},
    load() {},
    play: async () => {},
    pause() {},
    setAttribute() {},
    removeAttribute() {},
  };
  sandbox.audio = mockAudio;
  sandbox.Audio = class MockAudio {
    constructor() { this.src = ''; this.preload = ''; }
    setAttribute() {}
    removeAttribute() {}
    addEventListener() {}
    removeEventListener() {}
    load() {}
    pause() {}
    play() { return Promise.resolve(); }
  };
  sandbox.document.getElementById = (id) => {
    if (id === 'audio-el' || id === 'audio' || id === 'audio-player') return mockAudio;
    return {
      classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
      style: {},
      textContent: '',
      innerHTML: '',
      setAttribute() {},
      removeAttribute() {},
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
  };
  sandbox.ui = {
    updateMetadata() {},
    setPlayerLoading() {},
    updatePlayBtn() {},
    renderQueue() {},
    renderHistory() {},
    updateAlbumCarouselPeeks() {},
    updateLikeButton() {},
    updateLibraryButton() {},
    showToast() {},
  };
  sandbox.homeView = { renderRecentlyPlayed() {} };
  sandbox.persist = { save() {} };
  sandbox.mediaSessionManager = { update() {} };

  let getSongCalls = 0;
  sandbox.window.jiosaavnAPI.getSong = async (id) => {
    getSongCalls += 1;
    if (id === 'poisoned-track') {
      return {
        id: 'poisoned-track',
        name: 'Canonical Song',
        artist: 'Canonical Artist',
        url: 'https://aac.saavncdn.com/871/canonical_320.mp4',
      };
    }
    return null;
  };
  sandbox.window.jiosaavnAPI.searchSongs = async () => [];
  sandbox.jiosaavnAPI = sandbox.window.jiosaavnAPI;

  vm.runInNewContext(playerCode, sandbox);

  // Case 1: Poisoned track.url must NOT be played directly; player must fetch canonical URL from getSong
  await sandbox.player.playDirect({
    id: 'poisoned-track',
    name: 'Poisoned Track',
    artist: 'Artist',
    url: 'https://evil.example.com/hijack.mp3',
  });
  assert.equal(getSongCalls, 1, 'player must ignore non-allowlisted track.url and call getSong');
  assert.ok(
    !audioSrcAssigned.includes('https://evil.example.com/hijack.mp3'),
    'evil URL must never be assigned to audio.src'
  );
  assert.ok(
    audioSrcAssigned.includes('https://aac.saavncdn.com/871/canonical_320.mp4'),
    'canonical allowlisted URL should be played instead'
  );

  // Case 2: When getSong returns null, player must still refuse to play the evil fallback track.url
  audioSrcAssigned = [];
  await sandbox.player.playDirect({
    id: 'unresolvable-poisoned-track',
    name: 'Unresolvable Track',
    artist: 'Artist',
    url: 'https://evil.example.com/fallback-hijack.mp3',
  });
  assert.equal(audioSrcAssigned.length, 0, 'non-allowlisted fallback URL must never be played');
});
