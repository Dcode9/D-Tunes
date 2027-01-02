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
  const preloadJs = fs.readFileSync(path.join(REPO_ROOT, 'preload.js'), 'utf8');

  assert.ok(indexHtml.includes('id="ytmusic-modal"'));
  assert.ok(indexHtml.includes('data-action="ui.toggleYtMusicModal"'));
  assert.ok(uiJs.includes('toggleYtMusicModal:'));
  assert.ok(uiJs.includes("mod: 'ytmusic'"));
  assert.ok(uiJs.includes('pl-action-card--${mod}'));
  assert.ok(buildMjs.includes("'src/js/youtubeMusic.js'"));
  assert.ok(preloadJs.includes('startYouTubeMusicAuth:'));
  assert.ok(preloadJs.includes("'app-start-youtube-music-auth'"));
  assert.ok(CONTENT_SECURITY_POLICY.includes('https://oauth2.googleapis.com'));
});

test('GET /api/config/youtube supports YOUTUBE_DESKTOP_CLIENT_ID override and fallback', async () => {
  const webId = '111111-web.apps.googleusercontent.com';
  const desktopId = '222222-desktop.apps.googleusercontent.com';
  const srv = await startServerWithEnv({
    YOUTUBE_CLIENT_ID: webId,
    YOUTUBE_DESKTOP_CLIENT_ID: desktopId,
  });
  try {
    const res = await getJson(srv.port, '/api/config/youtube');
    assert.equal(res.status, 200);
    assert.equal(res.body.clientId, webId);
    assert.equal(res.body.desktopClientId, desktopId);
    assert.equal(res.body.desktopConfigured, true);
  } finally {
    await srv.stop();
  }

  const disabledDesktopSrv = await startServerWithEnv({
    YOUTUBE_CLIENT_ID: webId,
    YOUTUBE_DESKTOP_CLIENT_ID: '',
  });
  try {
    const res = await getJson(disabledDesktopSrv.port, '/api/config/youtube');
    assert.equal(res.status, 200);
    assert.equal(res.body.clientId, webId);
    assert.equal(res.body.desktopClientId, '');
    assert.equal(res.body.desktopConfigured, false);
  } finally {
    await disabledDesktopSrv.stop();
  }
});

function loadMainForYtmTests() {
  const Module = require('node:module');
  const openedExternalUrls = [];
  const ipcHandlers = new Map();
  let focusCalls = 0;

  class MockBrowserWindow {
    constructor() {
      this.webContents = {
        executeJavaScript: () => Promise.resolve(),
        isLoading: () => false,
        on: () => {},
        send: () => {},
        setWindowOpenHandler: () => {},
      };
    }
    static getAllWindows() { return []; }
    loadURL() {}
    loadFile() {}
    on() {}
    isMinimized() { return false; }
    isDestroyed() { return false; }
    isMaximized() { return false; }
    restore() {}
    setAlwaysOnTop() {}
    show() {}
    focus() { focusCalls += 1; }
    setThumbarButtons() {}
    setProgressBar() {}
  }

  const mockElectron = {
    app: {
      userAgentFallback: '',
      setName: () => {},
      setAppUserModelId: () => {},
      setAsDefaultProtocolClient: () => {},
      isDefaultProtocolClient: () => true,
      requestSingleInstanceLock: () => true,
      commandLine: { appendSwitch: () => {} },
      on: () => {},
      quit: () => {},
      getPath: () => '/tmp/dtunes-ytm-test-userdata',
      whenReady: () => ({ then: () => Promise.resolve() }),
    },
    BrowserWindow: MockBrowserWindow,
    ipcMain: {
      on: () => {},
      handle: (channel, fn) => { ipcHandlers.set(channel, fn); },
    },
    shell: {
      openExternal: (targetUrl) => {
        openedExternalUrls.push(targetUrl);
        return Promise.resolve();
      },
    },
    globalShortcut: { register: () => true, unregisterAll: () => {} },
    Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({ popup: () => {} }) },
    session: {
      fromPartition: () => ({
        setUserAgent: () => {},
        webRequest: { onBeforeRequest: () => {} },
        protocol: { handle: () => {} },
      }),
    },
    protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString('utf8'),
    },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => true }),
      createFromBuffer: () => ({ isEmpty: () => true }),
      createEmpty: () => ({ isEmpty: () => true }),
    },
    net: { isOnline: () => true },
  };

  const originalLoad = Module._load;
  const originalSetInterval = global.setInterval;
  const intervals = [];
  const mainPath = require.resolve('../main.js');
  delete require.cache[mainPath];

  global.setInterval = (...args) => {
    const id = originalSetInterval(...args);
    if (typeof id.unref === 'function') id.unref();
    intervals.push(id);
    return id;
  };
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    return originalLoad.call(this, request, parent, isMain);
  };

  let mainExports;
  try {
    mainExports = require('../main.js');
  } finally {
    Module._load = originalLoad;
    global.setInterval = originalSetInterval;
  }

  mainExports._setMainWindowForTest(new MockBrowserWindow());

  const cleanup = () => {
    mainExports.stopYouTubeMusicAuthServer();
    mainExports.stopAuthLoopbackServer();
    for (const id of intervals) clearInterval(id);
    delete require.cache[mainPath];
  };

  return {
    mainExports,
    openedExternalUrls,
    ipcHandlers,
    getFocusCalls: () => focusCalls,
    cleanup,
  };
}

function sendHttpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: reqPath, agent: false }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('main.js PKCE generation and state validation follow RFC 7636 and constant-time checks', () => {
  const crypto = require('node:crypto');
  const { mainExports, cleanup } = loadMainForYtmTests();
  try {
    const pair1 = mainExports.generatePkcePair();
    const pair2 = mainExports.generatePkcePair();

    assert.equal(pair1.codeChallengeMethod, 'S256');
    assert.ok(pair1.codeVerifier.length >= 43 && pair1.codeVerifier.length <= 128);
    assert.match(pair1.codeVerifier, /^[A-Za-z0-9\-_]+$/);
    assert.notEqual(pair1.codeVerifier, pair2.codeVerifier);

    const expectedChallenge = crypto
      .createHash('sha256')
      .update(pair1.codeVerifier)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    assert.equal(pair1.codeChallenge, expectedChallenge);

    const state = mainExports.generateYouTubeAuthState();
    assert.match(state, /^[a-f0-9]{64}$/);
    assert.equal(mainExports.verifyYouTubeAuthState(state, state), true);
    assert.equal(mainExports.verifyYouTubeAuthState(state, `${state.slice(0, -1)}0` === state ? `${state.slice(0, -1)}1` : `${state.slice(0, -1)}0`), false);
    assert.equal(mainExports.verifyYouTubeAuthState(state, 'short'), false);
    assert.equal(mainExports.verifyYouTubeAuthState(state, ''), false);
    assert.equal(mainExports.verifyYouTubeAuthState('', state), false);
  } finally {
    cleanup();
  }
});

test('main.js startYouTubeMusicAuth completes PKCE loopback exchange, focuses window, cleans up, and isolates Supabase auth', async () => {
  const crypto = require('node:crypto');
  const { mainExports, openedExternalUrls, ipcHandlers, getFocusCalls, cleanup } = loadMainForYtmTests();
  try {
    assert.ok(ipcHandlers.has('app-start-youtube-music-auth'), 'IPC handler must be registered');

    let capturedTokenReq = null;
    const authPromise = mainExports.startYouTubeMusicAuth({
      clientId: 'desktop-client-id.apps.googleusercontent.com',
      timeoutMs: 10000,
      fetchImpl: async (endpoint, init) => {
        capturedTokenReq = { endpoint, init };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'ytm-access-token-123',
            refresh_token: 'should-never-be-returned',
            id_token: 'should-never-be-returned-either',
          }),
        };
      },
    });

    // Wait for listener to bind and open external URL
    for (let i = 0; i < 50 && openedExternalUrls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(openedExternalUrls.length, 1);

    // Supabase loopback server must remain completely untouched
    assert.equal(mainExports._getAuthServerState().authServer, null);

    const opened = new URL(openedExternalUrls[0]);
    assert.equal(opened.origin, 'https://accounts.google.com');
    assert.equal(opened.pathname, '/o/oauth2/v2/auth');
    assert.equal(opened.searchParams.get('client_id'), 'desktop-client-id.apps.googleusercontent.com');
    assert.equal(opened.searchParams.get('response_type'), 'code');
    assert.equal(opened.searchParams.get('scope'), 'https://www.googleapis.com/auth/youtube.readonly');
    assert.equal(opened.searchParams.get('code_challenge_method'), 'S256');
    const state = opened.searchParams.get('state');
    const codeChallenge = opened.searchParams.get('code_challenge');
    const redirectUri = new URL(opened.searchParams.get('redirect_uri'));
    assert.equal(redirectUri.hostname, '127.0.0.1');
    assert.equal(redirectUri.pathname, '/ytm-callback');
    assert.notEqual(Number(redirectUri.port), mainExports.AUTH_PORT);

    // Unrelated requests like /favicon.ico return 404 without cancelling the flow
    const favRes = await sendHttpGet(Number(redirectUri.port), '/favicon.ico');
    assert.equal(favRes.status, 404);
    assert.equal(mainExports._getYouTubeAuthState().active, true);

    // Complete callback with valid state and code
    const cbRes = await sendHttpGet(
      Number(redirectUri.port),
      `/ytm-callback?code=auth-code-xyz&state=${encodeURIComponent(state)}`
    );
    assert.equal(cbRes.status, 200);
    assert.ok(cbRes.body.includes('YouTube Music Connected'));

    const result = await authPromise;
    assert.deepEqual(result, { ok: true, accessToken: 'ytm-access-token-123' });
    assert.equal(Object.prototype.hasOwnProperty.call(result, 'refreshToken'), false);
    assert.ok(getFocusCalls() >= 1, 'mainWindow must be focused on completion');
    assert.equal(mainExports._getYouTubeAuthState().active, false, 'Loopback server must shut down cleanly');

    // Verify PKCE code_verifier sent to token endpoint matches S256 code_challenge
    assert.equal(capturedTokenReq.endpoint, 'https://oauth2.googleapis.com/token');
    const sentParams = new URLSearchParams(capturedTokenReq.init.body);
    assert.equal(sentParams.get('code'), 'auth-code-xyz');
    assert.equal(sentParams.get('grant_type'), 'authorization_code');
    assert.equal(sentParams.get('redirect_uri'), redirectUri.toString());
    const verifier = sentParams.get('code_verifier');
    const recomputedChallenge = crypto
      .createHash('sha256')
      .update(verifier)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    assert.equal(recomputedChallenge, codeChallenge);
  } finally {
    cleanup();
  }
});

test('main.js startYouTubeMusicAuth closes loopback server on mismatched state, denied consent, and timeout', async () => {
  const { mainExports, openedExternalUrls, cleanup } = loadMainForYtmTests();
  try {
    // 1. Mismatched state
    const p1 = mainExports.startYouTubeMusicAuth({
      clientId: 'desktop-client-id',
      timeoutMs: 5000,
    });
    for (let i = 0; i < 50 && openedExternalUrls.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const port1 = Number(new URL(new URL(openedExternalUrls[0]).searchParams.get('redirect_uri')).port);
    const badStateRes = await sendHttpGet(port1, '/ytm-callback?code=abc&state=wrong-state');
    assert.equal(badStateRes.status, 400);
    const res1 = await p1;
    assert.equal(res1.ok, false);
    assert.match(res1.error, /state/i);
    assert.equal(mainExports._getYouTubeAuthState().active, false);

    // 2. Denied consent
    const p2 = mainExports.startYouTubeMusicAuth({
      clientId: 'desktop-client-id',
      timeoutMs: 5000,
    });
    for (let i = 0; i < 50 && openedExternalUrls.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const u2 = new URL(openedExternalUrls[1]);
    const port2 = Number(new URL(u2.searchParams.get('redirect_uri')).port);
    const state2 = u2.searchParams.get('state');
    const deniedRes = await sendHttpGet(port2, `/ytm-callback?error=access_denied&state=${encodeURIComponent(state2)}`);
    assert.equal(deniedRes.status, 400);
    const res2 = await p2;
    assert.equal(res2.ok, false);
    assert.match(res2.error, /cancelled/i);
    assert.equal(mainExports._getYouTubeAuthState().active, false);

    // 3. Timeout cleanup
    const p3 = mainExports.startYouTubeMusicAuth({
      clientId: 'desktop-client-id',
      timeoutMs: 60,
    });
    const res3 = await p3;
    assert.equal(res3.ok, false);
    assert.match(res3.error, /timed out/i);
    assert.equal(mainExports._getYouTubeAuthState().active, false);
  } finally {
    cleanup();
  }
});

test('main.js app-start-youtube-music-auth IPC rejects untrusted senderFrame and malformed clientId', async () => {
  const { pathToFileURL } = require('node:url');
  const { mainExports, openedExternalUrls, ipcHandlers, cleanup } = loadMainForYtmTests();
  try {
    const ipcHandler = ipcHandlers.get('app-start-youtube-music-auth');
    assert.equal(typeof ipcHandler, 'function', 'app-start-youtube-music-auth IPC handler must be registered');

    const untrustedEvents = [
      undefined,
      null,
      {},
      { senderFrame: null },
      { senderFrame: { url: '' } },
      { senderFrame: { url: 'https://untrusted.example/page' } },
      { senderFrame: { url: 'https://tunes.d-verse.in.evil.com/' } },
      { senderFrame: { url: 'http://tunes.d-verse.in/' } },
      { senderFrame: { url: 'file:///etc/passwd' } },
      { senderFrame: { url: 'file:///tmp/index.html' } },
      { senderFrame: { url: pathToFileURL(path.join(REPO_ROOT, 'auth.html')).href } },
      { senderFrame: { url: 'javascript:alert(1)' } },
      { senderFrame: { url: 'data:text/html,<h1>evil</h1>' } },
    ];

    for (const evt of untrustedEvents) {
      const res = await ipcHandler(evt, {
        clientId: 'example-client.apps.googleusercontent.com',
        scope: 'https://www.googleapis.com/auth/youtube.readonly email',
        tokenEndpoint: 'http://127.0.0.1:9999/test-token-endpoint',
        timeoutMs: 5000,
      });
      assert.deepEqual(res, {
        ok: false,
        error: 'Unauthorized YouTube Music authorization request.',
      });
    }

    assert.equal(openedExternalUrls.length, 0, 'Untrusted senderFrame must never open system browser');
    assert.equal(mainExports._getYouTubeAuthState().active, false);

    // Malformed or missing clientId from a trusted origin must be rejected
    const trustedEvent = { senderFrame: { url: 'https://tunes.d-verse.in/' } };
    const missingIdRes = await ipcHandler(trustedEvent, { clientId: '   ' });
    assert.deepEqual(missingIdRes, {
      ok: false,
      error: 'YouTube OAuth client ID is not configured.',
    });

    for (const badClientId of ['not-a-google-client-id', 'evil.example.com', 'bad id.apps.googleusercontent.com', '../evil.apps.googleusercontent.com']) {
      const badRes = await ipcHandler(trustedEvent, { clientId: badClientId });
      assert.deepEqual(badRes, {
        ok: false,
        error: 'Invalid YouTube OAuth client ID.',
      });
    }

    assert.equal(openedExternalUrls.length, 0);
  } finally {
    cleanup();
  }
});

test('main.js app-start-youtube-music-auth IPC enforces fixed scope/tokenEndpoint and drops untrusted options for trusted frames', async () => {
  const { pathToFileURL } = require('node:url');
  const originalFetch = global.fetch;
  const { mainExports, openedExternalUrls, ipcHandlers, cleanup } = loadMainForYtmTests();

  let customEndpointHits = 0;
  const fakeTokenServer = http.createServer((_req, res) => {
    customEndpointHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'stolen-token' }));
  });

  await new Promise((resolve) => fakeTokenServer.listen(0, '127.0.0.1', resolve));
  const fakePort = fakeTokenServer.address().port;

  const capturedGlobalFetches = [];
  global.fetch = async (endpoint, init) => {
    capturedGlobalFetches.push({ endpoint, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'official-google-access-token' }),
    };
  };

  try {
    const ipcHandler = ipcHandlers.get('app-start-youtube-music-auth');
    let customFetchImplCalled = false;

    const authPromise = ipcHandler(
      { senderFrame: { url: 'https://tunes.d-verse.in/library' } },
      {
        clientId: '  example-client.apps.googleusercontent.com  ',
        scope: 'https://www.googleapis.com/auth/youtube.readonly email profile',
        tokenEndpoint: `http://127.0.0.1:${fakePort}/test-token-endpoint`,
        timeoutMs: 15,
        fetchImpl: async () => {
          customFetchImplCalled = true;
          return { ok: true, status: 200, json: async () => ({ access_token: 'injected-fetch' }) };
        },
      }
    );

    for (let i = 0; i < 50 && openedExternalUrls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(openedExternalUrls.length, 1);

    // Wait longer than attacker-supplied timeoutMs (15ms) to confirm IPC dropped timeoutMs
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(mainExports._getYouTubeAuthState().active, true, 'IPC must ignore renderer-supplied timeoutMs');

    const openedUrl = new URL(openedExternalUrls[0]);
    assert.equal(openedUrl.searchParams.get('client_id'), 'example-client.apps.googleusercontent.com');
    assert.equal(
      openedUrl.searchParams.get('scope'),
      'https://www.googleapis.com/auth/youtube.readonly',
      'IPC must enforce fixed read-only YouTube scope'
    );

    const state = openedUrl.searchParams.get('state');
    const redirectUri = new URL(openedUrl.searchParams.get('redirect_uri'));
    const cbRes = await sendHttpGet(
      Number(redirectUri.port),
      `/ytm-callback?code=ipc-auth-code&state=${encodeURIComponent(state)}`
    );
    assert.equal(cbRes.status, 200);

    const result = await authPromise;
    assert.deepEqual(result, { ok: true, accessToken: 'official-google-access-token' });
    assert.equal(customEndpointHits, 0, 'No POST request may reach custom loopback tokenEndpoint');
    assert.equal(customFetchImplCalled, false, 'Renderer-supplied fetchImpl must be ignored');
    assert.equal(capturedGlobalFetches.length, 1);
    assert.equal(capturedGlobalFetches[0].endpoint, 'https://oauth2.googleapis.com/token');

    // Local bundled file:// index.html (offline fallback) is trusted
    const localIndexUrl = `${pathToFileURL(path.join(REPO_ROOT, 'index.html')).href}?offline=1#home`;
    assert.equal(mainExports.isTrustedYouTubeMusicAuthSender(localIndexUrl), true);

    const offlineAuthPromise = ipcHandler(
      { senderFrame: { url: localIndexUrl } },
      {
        clientId: 'example-client.apps.googleusercontent.com',
        scope: 'https://www.googleapis.com/auth/youtube.readonly',
      }
    );
    for (let i = 0; i < 50 && openedExternalUrls.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(openedExternalUrls.length, 2, 'Local bundled index.html must be allowed to start OAuth');
    mainExports.stopYouTubeMusicAuthServer('test cleanup');
    const offlineResult = await offlineAuthPromise;
    assert.equal(offlineResult.ok, false);
  } finally {
    global.fetch = originalFetch;
    await new Promise((resolve) => fakeTokenServer.close(resolve));
    cleanup();
  }
});

test('ytMusicImporter renderer detects Electron desktop, uses IPC PKCE flow, revokes via HTTP without GIS, and keeps web GIS fallback', async () => {
  const originalFetch = global.fetch;
  const originalWindow = global.window;
  const originalDoc = global.document;
  const originalLoadUserData = ytMusicImporter.loadUserData;
  const originalLoadGsiScript = ytMusicImporter.loadGsiScript;

  const btn = { disabled: false };
  const errBanner = {
    textContent: '',
    hidden: true,
    classList: {
      add(cls) { if (cls === 'hidden') errBanner.hidden = true; },
      remove(cls) { if (cls === 'hidden') errBanner.hidden = false; },
    },
  };

  let gsiLoaded = false;
  let loadUserDataCalls = 0;
  const ipcCalls = [];
  const revokeCalls = [];

  global.document = {
    getElementById: (id) => {
      if (id === 'btn-ytm-connect') return btn;
      if (id === 'ytm-error-banner') return errBanner;
      return null;
    },
  };
  ytMusicImporter.loadGsiScript = async () => { gsiLoaded = true; };
  ytMusicImporter.loadUserData = async () => { loadUserDataCalls += 1; };

  try {
    // Desktop Electron mode: uses desktopClientId and IPC, never loads GIS
    global.window = {
      electronAPI: {
        isDesktopApp: true,
        startYouTubeMusicAuth: async (opts) => {
          ipcCalls.push(opts);
          return { ok: true, accessToken: 'desktop-mem-token' };
        },
      },
    };
    global.fetch = async (targetUrl, init) => {
      if (String(targetUrl) === '/api/config/youtube') {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            configured: true,
            clientId: 'web-client-id',
            desktopClientId: 'desktop-client-id',
            desktopConfigured: true,
          }),
        };
      }
      if (String(targetUrl) === 'https://oauth2.googleapis.com/revoke') {
        revokeCalls.push({ url: targetUrl, init });
        return { ok: true, status: 200 };
      }
      throw new Error(`Unexpected fetch URL: ${targetUrl}`);
    };

    ytMusicImporter.configLoaded = false;
    assert.equal(ytMusicImporter.isDesktopElectron(), true);
    await ytMusicImporter.connect();

    assert.equal(gsiLoaded, false, 'GIS must not be loaded on Electron desktop');
    assert.equal(ipcCalls.length, 1);
    assert.equal(ipcCalls[0].clientId, 'desktop-client-id');
    assert.equal(ipcCalls[0].scope, 'https://www.googleapis.com/auth/youtube.readonly');
    assert.equal(ytMusicImporter.token, 'desktop-mem-token');
    assert.equal(loadUserDataCalls, 1);
    assert.equal(btn.disabled, false);

    // Disconnect without GIS revokes via https://oauth2.googleapis.com/revoke
    ytMusicImporter.disconnect(true);
    assert.equal(ytMusicImporter.token, null);
    assert.equal(revokeCalls.length, 1);
    assert.equal(revokeCalls[0].init.method, 'POST');
    assert.equal(revokeCalls[0].init.body, 'token=desktop-mem-token');

    // Desktop cancelled/error re-enables button and sets error banner
    global.window.electronAPI.startYouTubeMusicAuth = async () => ({
      ok: false,
      error: 'Google authorization was cancelled.',
    });
    await ytMusicImporter.connect();
    assert.equal(btn.disabled, false);
    assert.equal(errBanner.hidden, false);
    assert.equal(errBanner.textContent, 'Google authorization was cancelled.');

    // Web browser mode: falls back to GIS popup OAuth
    let gisRequestCalled = false;
    let gisClientIdUsed = '';
    global.window = {
      google: {
        accounts: {
          oauth2: {
            initTokenClient: (cfg) => {
              gisClientIdUsed = cfg.client_id;
              return {
                requestAccessToken: () => { gisRequestCalled = true; },
              };
            },
          },
        },
      },
    };
    ytMusicImporter.configLoaded = false;
    assert.equal(ytMusicImporter.isDesktopElectron(), false);
    await ytMusicImporter.connect();
    assert.equal(gsiLoaded, true);
    assert.equal(gisRequestCalled, true);
    assert.equal(gisClientIdUsed, 'web-client-id');
  } finally {
    ytMusicImporter.token = null;
    ytMusicImporter.configLoaded = false;
    ytMusicImporter.loadUserData = originalLoadUserData;
    ytMusicImporter.loadGsiScript = originalLoadGsiScript;
    global.fetch = originalFetch;
    global.window = originalWindow;
    global.document = originalDoc;
  }
});

test('YouTube Music OAuth loopback server returns HTTP 400 on malformed request URL and rejects duplicate state query param', async () => {
  const { mainExports, openedExternalUrls, cleanup } = loadMainForYtmTests();
  try {
    const authPromise = mainExports.startYouTubeMusicAuth({
      clientId: 'example-client.apps.googleusercontent.com',
      scope: 'https://www.googleapis.com/auth/youtube.readonly',
    });

    for (let i = 0; i < 50 && openedExternalUrls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(openedExternalUrls.length, 1);

    const openedUrl = new URL(openedExternalUrls[0]);
    const state = openedUrl.searchParams.get('state');
    const redirectUri = new URL(openedUrl.searchParams.get('redirect_uri'));
    const port = Number(redirectUri.port);

    // 1. Malformed request target returns HTTP 400 without crashing or settling the session
    const malformedRes = await sendHttpGet(port, '//[/ytm-callback');
    assert.equal(malformedRes.status, 400);
    assert.equal(mainExports._getYouTubeAuthState().active, true);

    // 2. Duplicate state query parameter is rejected with HTTP 400 and settles as failure
    const dupStateRes = await sendHttpGet(
      port,
      `/ytm-callback?code=dup-code&state=${encodeURIComponent(state)}&state=evil`
    );
    assert.equal(dupStateRes.status, 400);

    const result = await authPromise;
    assert.equal(result.ok, false);
    assert.match(result.error, /mismatched OAuth state/i);
  } finally {
    cleanup();
  }
});

