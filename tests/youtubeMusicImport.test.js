'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');

const { CONTENT_SECURITY_POLICY } = require('../lib/apiSecurity');
const { ytMusicImporter, ytmHelpers } = require('../src/js/youtubeMusic');

const REPO_ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function startServerWithEnv(extraEnv = {}) {
  return getFreePort().then((port) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server.js')], {
      cwd: REPO_ROOT,
      env: { ...process.env, PORT: String(port), ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`Server startup timed out. stderr: ${stderr}`));
      }
    }, 8000);
    child.stdout.on('data', (chunk) => {
      if (!settled && String(chunk).includes('listening on')) {
        settled = true;
        clearTimeout(timeout);
        resolve({
          port,
          stop: () => new Promise((done) => {
            if (child.exitCode !== null || child.killed) return done();
            child.once('exit', () => done());
            child.kill('SIGTERM');
          }),
        });
      }
    });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.once('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`Server exited early (${code}): ${stderr}`));
      }
    });
  }));
}

function getJson(port, reqPath) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: reqPath }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, body: JSON.parse(body), headers: res.headers });
      });
    }).on('error', reject);
  });
}

test('CSP in apiSecurity.js and vercel.json allows YouTube Data API v3', () => {
  const directives = CONTENT_SECURITY_POLICY.split(';').map((s) => s.trim());
  const connectSrc = directives.find((d) => d.startsWith('connect-src '));
  assert.ok(connectSrc, 'connect-src must exist');
  assert.ok(connectSrc.includes('https://www.googleapis.com'));
  assert.ok(connectSrc.includes('https://accounts.google.com'));

  const vercelJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'vercel.json'), 'utf8'));
  const cspHeader = vercelJson.headers[0].headers.find((h) => h.key === 'Content-Security-Policy');
  assert.ok(cspHeader.value.includes('https://www.googleapis.com'));
});

test('GET /api/config/youtube reports default, unconfigured override, and custom override states cleanly', async () => {
  const defaultId = '906225273455-bu2ec4j3rmverrq7mojos30fsa2bk0va.apps.googleusercontent.com';
  const defaultSrv = await startServerWithEnv({});
  try {
    const res = await getJson(defaultSrv.port, '/api/config/youtube');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.configured, true);
    assert.equal(res.body.clientId, defaultId);
    assert.equal(res.body.scope, 'https://www.googleapis.com/auth/youtube.readonly');
  } finally {
    await defaultSrv.stop();
  }

  const unconfigured = await startServerWithEnv({ YOUTUBE_CLIENT_ID: '', GOOGLE_YOUTUBE_CLIENT_ID: '' });
  try {
    const res = await getJson(unconfigured.port, '/api/config/youtube');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.configured, false);
    assert.equal(res.body.clientId, '');
    assert.equal(res.body.scope, 'https://www.googleapis.com/auth/youtube.readonly');
  } finally {
    await unconfigured.stop();
  }

  const testId = '1234567890-testclient.apps.googleusercontent.com';
  const configured = await startServerWithEnv({ YOUTUBE_CLIENT_ID: testId });
  try {
    const res = await getJson(configured.port, '/api/config/youtube');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.configured, true);
    assert.equal(res.body.clientId, testId);
  } finally {
    await configured.stop();
  }
});

test('ytmHelpers parses YouTube track metadata and cleans channel names', () => {
  assert.equal(ytmHelpers.parseTrackMetadata('Deleted video', 'Someone'), null);
  assert.equal(ytmHelpers.parseTrackMetadata('Private video', 'Someone'), null);

  const split = ytmHelpers.parseTrackMetadata(
    'Arijit Singh - Tum Hi Ho (Official Music Video) | T-Series',
    'T-Series'
  );
  assert.equal(split.artist, 'Arijit Singh');
  assert.equal(split.title, 'Tum Hi Ho');
  assert.equal(split.query, 'Tum Hi Ho Arijit Singh');

  const topic = ytmHelpers.parseTrackMetadata('Blinding Lights (Official Audio)', 'The Weeknd - Topic');
  assert.equal(topic.artist, 'The Weeknd');
  assert.equal(topic.title, 'Blinding Lights');
  assert.equal(topic.query, 'Blinding Lights The Weeknd');

  assert.equal(ytmHelpers.cleanChannelName('DuaLipaVEVO'), 'DuaLipa');
  assert.equal(ytmHelpers.cleanChannelName('Coldplay Official'), 'Coldplay');
  assert.equal(ytmHelpers.sanitizeThumbUrl('javascript:alert(1)'), '');
  assert.equal(ytmHelpers.sanitizeThumbUrl('https://yt3.ggpht.com/avatar.jpg'), 'https://yt3.ggpht.com/avatar.jpg');
});

test('ytmHelpers matches artists strictly and deduplicates playlists/songs', () => {
  const candidates = [
    { id: '1', name: 'Arijit Singh' },
    { id: '2', name: 'Arijit Singh Remix' },
  ];
  assert.equal(ytmHelpers.matchArtistResult('Arijit Singh - Topic', candidates).id, '1');
  assert.equal(ytmHelpers.matchArtistResult('BBC News', [{ id: '9', name: 'Coldplay' }]), null);

  assert.equal(ytmHelpers.getUniquePlaylistName('Road Trip', { 'Road Trip': [], 'Road Trip (1)': [] }), 'Road Trip (2)');
  const deduped = ytmHelpers.dedupeSongsById([{ id: 'a' }, { id: 'b' }, { id: 'a' }, { title: 'no id' }]);
  assert.deepEqual(deduped, [{ id: 'a' }, { id: 'b' }]);
});

test('ytMusicImporter fetches user data and imports playlists, YT Music Liked, and likedArtists without touching likedIds', async () => {
  const originalFetch = global.fetch;
  const originalLocalStorage = global.localStorage;
  const originalState = global.state;
  const originalJio = global.jiosaavnAPI;
  const originalWindow = global.window;
  const originalDoc = global.document;

  const storageMap = new Map();
  const cloudSaved = [];

  global.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  global.document = {
    getElementById: () => null,
    querySelectorAll: () => [],
  };
  global.state = {
    playlists: { 'Chill Mix': [{ id: 'existing-song', title: 'Existing' }] },
    playlistStyles: {},
    likedIds: ['orig-like-1'],
    likedArtists: [{ id: 'art-1', name: 'Existing Artist', type: 'artist' }],
  };
  global.window = {
    cloudLibrary: {
      session: { user: { id: 'u1' } },
      savePlaylist: (name) => cloudSaved.push(name),
    },
  };
  global.jiosaavnAPI = {
    searchSongs: async (query) => {
      if (/tum hi ho/i.test(query)) return [{ id: 'song-tum', title: 'Tum Hi Ho', artist: 'Arijit Singh' }];
      if (/blinding lights/i.test(query)) return [{ id: 'song-blinding', title: 'Blinding Lights', artist: 'The Weeknd' }];
      return [];
    },
    searchArtists: async (query) => {
      if (/arijit singh/i.test(query)) return [{ id: 'art-arijit', name: 'Arijit Singh', artist: 'Singer', img: 'https://img/a.jpg' }];
      if (/existing artist/i.test(query)) return [{ id: 'art-1', name: 'Existing Artist', artist: 'Singer', img: 'https://img/e.jpg' }];
      return [{ id: 'art-other', name: 'Random Singer', artist: 'Singer' }];
    },
  };
  global.fetch = async (rawUrl) => {
    const u = new URL(String(rawUrl));
    const okJson = (payload) => ({ ok: true, status: 200, json: async () => payload });
    if (u.pathname.endsWith('/channels')) {
      return okJson({
        items: [{
          id: 'UC123',
          snippet: { title: 'Demo Listener', customUrl: '@demolistener', thumbnails: { default: { url: 'https://yt3.ggpht.com/p.jpg' } } },
          statistics: { subscriberCount: '5', videoCount: '0' },
          contentDetails: { relatedPlaylists: { likes: 'LL' } },
        }],
      });
    }
    if (u.pathname.endsWith('/playlists')) {
      return okJson({
        items: [{
          id: 'PL1',
          snippet: { title: 'Chill Mix', description: 'Relax', thumbnails: {} },
          contentDetails: { itemCount: 1 },
          status: { privacyStatus: 'private' },
        }],
      });
    }
    if (u.pathname.endsWith('/videos')) {
      return okJson({
        items: [
          { id: 'v1', snippet: { title: 'The Weeknd - Blinding Lights (Official Audio)', channelTitle: 'The Weeknd - Topic', categoryId: '10', thumbnails: {} } },
          { id: 'v2', snippet: { title: 'Tech Review 2026', channelTitle: 'Tech Reviewer', categoryId: '28', thumbnails: {} } },
        ],
      });
    }
    if (u.pathname.endsWith('/subscriptions')) {
      return okJson({
        items: [
          { snippet: { title: 'Arijit Singh - Topic', resourceId: { channelId: 'UCa' }, thumbnails: {} } },
          { snippet: { title: 'Existing Artist', resourceId: { channelId: 'UCb' }, thumbnails: {} } },
          { snippet: { title: 'Tech Reviewer', resourceId: { channelId: 'UCc' }, thumbnails: {} } },
        ],
      });
    }
    if (u.pathname.endsWith('/playlistItems')) {
      return okJson({
        items: [
          { contentDetails: { videoId: 'v3' }, snippet: { title: 'Arijit Singh - Tum Hi Ho (Official Music Video)', videoOwnerChannelTitle: 'T-Series' } },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${rawUrl}`);
  };

  try {
    ytMusicImporter.token = 'ephemeral-test-token';
    await ytMusicImporter.loadUserData();

    assert.equal(ytMusicImporter.profile.title, 'Demo Listener');
    assert.equal(ytMusicImporter.playlists.length, 1);
    assert.equal(ytMusicImporter.allLikedVideos.length, 2);
    assert.equal(ytMusicImporter.musicLikedVideos.length, 1);
    assert.equal(ytMusicImporter.subscriptions.length, 3);

    await ytMusicImporter.startImport();

    // Liked music goes into separate playlist, never mutating state.likedIds
    assert.deepEqual(global.state.likedIds, ['orig-like-1']);
    assert.equal(global.state.playlists['YT Music Liked'].length, 1);
    assert.equal(global.state.playlists['YT Music Liked'][0].id, 'song-blinding');

    // Colliding playlist gets unique suffix
    assert.equal(global.state.playlists['Chill Mix'].length, 1);
    assert.equal(global.state.playlists['Chill Mix (1)'].length, 1);
    assert.equal(global.state.playlists['Chill Mix (1)'][0].id, 'song-tum');

    // Cloud sync invoked for imported playlists
    assert.deepEqual(cloudSaved.sort(), ['Chill Mix (1)', 'YT Music Liked']);

    // Subscribed channels matched strictly & deduplicated against existing likedArtists
    assert.equal(global.state.likedArtists.length, 2);
    assert.equal(global.state.likedArtists[1].id, 'art-arijit');

    // Token must never be persisted to localStorage
    for (const [k, v] of storageMap.entries()) {
      assert.ok(!v.includes('ephemeral-test-token'), `Token leaked into localStorage key ${k}`);
    }
  } finally {
    ytMusicImporter.disconnect(true);
    global.fetch = originalFetch;
    global.localStorage = originalLocalStorage;
    global.state = originalState;
    global.jiosaavnAPI = originalJio;
    global.window = originalWindow;
    global.document = originalDoc;
  }
});

test('UI wiring includes YT Music modal, entry buttons, and build inclusion', () => {
  const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
  const uiJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/ui.js'), 'utf8');
  const buildMjs = fs.readFileSync(path.join(REPO_ROOT, 'scripts/build-web.mjs'), 'utf8');

  assert.ok(indexHtml.includes('id="ytmusic-modal"'));
  assert.ok(indexHtml.includes('data-action="ui.toggleYtMusicModal"'));
  assert.ok(uiJs.includes('toggleYtMusicModal:'));
  assert.ok(uiJs.includes("mod: 'ytmusic'"));
  assert.ok(uiJs.includes('pl-action-card--${mod}'));
  assert.ok(buildMjs.includes("'src/js/youtubeMusic.js'"));
});
