'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

function loadMainWithMockElectron() {
  const openedExternalUrls = [];
  const executedScripts = [];
  const intervals = [];
  const whenReadyCallbacks = [];

  const mockWebContents = {
    executeJavaScript: (script) => {
      executedScripts.push(script);
      return Promise.resolve();
    },
    isLoading: () => false,
    on: () => {},
    send: () => {},
    setWindowOpenHandler: () => {}
  };

  class MockBrowserWindow {
    constructor() {
      this.webContents = mockWebContents;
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
    focus() {}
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
      getPath: () => '/tmp/dtunes-test-userdata',
      whenReady: () => ({
        then: (cb) => {
          whenReadyCallbacks.push(cb);
          return Promise.resolve();
        }
      })
    },
    BrowserWindow: MockBrowserWindow,
    ipcMain: {
      on: () => {},
      handle: () => {}
    },
    shell: {
      openExternal: (targetUrl) => {
        openedExternalUrls.push(targetUrl);
        return Promise.resolve();
      }
    },
    globalShortcut: {
      register: () => true,
      unregisterAll: () => {}
    },
    Menu: {
      setApplicationMenu: () => {},
      buildFromTemplate: () => ({ popup: () => {} })
    },
    session: {
      fromPartition: () => ({
        setUserAgent: () => {},
        webRequest: { onBeforeRequest: () => {} },
        protocol: { handle: () => {} }
      })
    },
    protocol: {
      registerSchemesAsPrivileged: () => {},
      handle: () => {}
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString('utf8')
    },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => true }),
      createFromBuffer: () => ({ isEmpty: () => true }),
      createEmpty: () => ({ isEmpty: () => true })
    },
    net: {
      isOnline: () => true
    }
  };

  const originalLoad = Module._load;
  const originalSetInterval = global.setInterval;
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

  const mockWindow = new MockBrowserWindow();
  mainExports._setMainWindowForTest(mockWindow);

  const cleanup = () => {
    mainExports.stopAuthLoopbackServer();
    for (const id of intervals) clearInterval(id);
    delete require.cache[mainPath];
  };

  return {
    mainExports,
    openedExternalUrls,
    executedScripts,
    whenReadyCallbacks,
    cleanup
  };
}

function waitForListening(server) {
  if (!server) throw new Error('Expected authServer to exist');
  if (server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
}

function sendRequest({ method = 'GET', reqPath = '/', headers = {}, body = null, port = 49200 }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      agent: false,
      headers
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: data
        });
      });
    });
    req.on('error', reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

test('Electron loopback auth server is not started on app.whenReady()', async () => {
  const { mainExports, whenReadyCallbacks, cleanup } = loadMainWithMockElectron();
  try {
    assert.equal(mainExports._getAuthServerState().authServer, null);
    assert.equal(mainExports._getAuthServerState().activeAuthNonce, null);

    // Execute app.whenReady callback and verify authServer is still NOT started
    assert.equal(whenReadyCallbacks.length, 1);
    whenReadyCallbacks[0]();

    assert.equal(mainExports._getAuthServerState().authServer, null);
    assert.equal(mainExports._getAuthServerState().activeAuthNonce, null);
  } finally {
    cleanup();
  }
});

test('Untrusted origins and missing/invalid nonces are rejected with 403 and never call executeJavaScript', async () => {
  const { mainExports, openedExternalUrls, executedScripts, cleanup } = loadMainWithMockElectron();
  try {
    mainExports.handleExternalGoogleAuth();
    const { authServer, activeAuthNonce } = mainExports._getAuthServerState();
    await waitForListening(authServer);

    assert.match(activeAuthNonce, /^[a-f0-9]{64}$/, 'Nonce must be 32 random bytes in hex');
    assert.equal(openedExternalUrls.length, 1);
    const opened = new URL(openedExternalUrls[0]);
    const redirectTo = new URL(opened.searchParams.get('redirect_to'));
    assert.equal(redirectTo.origin, `http://127.0.0.1:${mainExports.AUTH_PORT}`);
    assert.equal(redirectTo.pathname, '/callback');
    assert.equal(redirectTo.searchParams.get('nonce'), activeAuthNonce);

    // 1. Untrusted cross-origin PNA preflight
    const optRes = await sendRequest({
      method: 'OPTIONS',
      reqPath: '/token',
      headers: {
        Origin: 'https://example.invalid',
        'Access-Control-Request-Private-Network': 'true'
      },
      port: mainExports.AUTH_PORT
    });
    assert.equal(optRes.status, 403);
    assert.equal(optRes.headers['access-control-allow-origin'], undefined);
    assert.equal(optRes.headers['access-control-allow-private-network'], undefined);

    // 2. Untrusted cross-origin POST /token
    const postRes = await sendRequest({
      method: 'POST',
      reqPath: '/token',
      headers: {
        Origin: 'https://example.invalid',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ code: 'inert-canary-code' }),
      port: mainExports.AUTH_PORT
    });
    assert.equal(postRes.status, 403);
    assert.equal(postRes.headers['access-control-allow-origin'], undefined);
    assert.equal(postRes.headers['access-control-allow-private-network'], undefined);

    // 3. Untrusted Origin on GET /callback even with valid nonce
    const untrustedGetRes = await sendRequest({
      method: 'GET',
      reqPath: `/callback?nonce=${activeAuthNonce}&code=inert-canary-code`,
      headers: { Origin: 'https://example.invalid' },
      port: mainExports.AUTH_PORT
    });
    assert.equal(untrustedGetRes.status, 403);
    assert.equal(untrustedGetRes.headers['access-control-allow-origin'], undefined);

    // 4. GET /callback without nonce or with wrong nonce
    const noNonceGet = await sendRequest({
      method: 'GET',
      reqPath: '/callback?code=inert-canary-code',
      port: mainExports.AUTH_PORT
    });
    assert.equal(noNonceGet.status, 403);

    const badNonceGet = await sendRequest({
      method: 'GET',
      reqPath: '/callback?nonce=deadbeef&code=inert-canary-code',
      port: mainExports.AUTH_PORT
    });
    assert.equal(badNonceGet.status, 403);

    // 5. Trusted Origin POST /token with missing or mismatched nonce
    const trustedNoNoncePost = await sendRequest({
      method: 'POST',
      reqPath: '/token',
      headers: {
        Origin: 'https://tunes.d-verse.in',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ code: 'inert-canary-code' }),
      port: mainExports.AUTH_PORT
    });
    assert.equal(trustedNoNoncePost.status, 403);

    const trustedBadNoncePost = await sendRequest({
      method: 'POST',
      reqPath: '/token',
      headers: {
        Origin: 'https://tunes.d-verse.in',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ code: 'inert-canary-code', nonce: '0'.repeat(64) }),
      port: mainExports.AUTH_PORT
    });
    assert.equal(trustedBadNoncePost.status, 403);

    assert.equal(executedScripts.length, 0, 'executeJavaScript must never be called for rejected requests');
  } finally {
    cleanup();
  }
});

test('Trusted origin OPTIONS preflight succeeds, second sign-in rotates nonce, and valid POST /token closes server', async () => {
  const { mainExports, executedScripts, cleanup } = loadMainWithMockElectron();
  try {
    mainExports.handleExternalGoogleAuth();
    const firstState = mainExports._getAuthServerState();
    const firstServer = firstState.authServer;
    const firstNonce = firstState.activeAuthNonce;
    await waitForListening(firstServer);

    // Clicking Sign In a second time reuses the open server and invalidates the old nonce
    mainExports.handleExternalGoogleAuth();
    const secondState = mainExports._getAuthServerState();
    assert.strictEqual(secondState.authServer, firstServer, 'Must reuse already-open loopback server');
    assert.notEqual(secondState.activeAuthNonce, firstNonce, 'Must rotate nonce on second sign-in');

    // Old nonce must be rejected
    const staleRes = await sendRequest({
      method: 'POST',
      reqPath: '/token',
      headers: {
        Origin: 'https://tunes.d-verse.in',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ access_token: 'a', refresh_token: 'r', nonce: firstNonce }),
      port: mainExports.AUTH_PORT
    });
    assert.equal(staleRes.status, 403);
    assert.equal(executedScripts.length, 0);

    // Trusted origin OPTIONS preflight succeeds
    const optRes = await sendRequest({
      method: 'OPTIONS',
      reqPath: '/token',
      headers: {
        Origin: 'https://tunes.d-verse.in',
        'Access-Control-Request-Private-Network': 'true'
      },
      port: mainExports.AUTH_PORT
    });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers['access-control-allow-origin'], 'https://tunes.d-verse.in');
    assert.equal(optRes.headers['access-control-allow-private-network'], 'true');

    // Valid GET /callback without query tokens returns HTML with embedded nonce and keeps server open for POST /token
    const callbackRes = await sendRequest({
      method: 'GET',
      reqPath: `/callback?nonce=${secondState.activeAuthNonce}`,
      port: mainExports.AUTH_PORT
    });
    assert.equal(callbackRes.status, 200);
    assert.ok(callbackRes.body.includes(`nonce: "${secondState.activeAuthNonce}"`), 'Callback HTML must embed validated nonce');
    assert.notEqual(mainExports._getAuthServerState().authServer, null, 'Server stays open for fragment POST /token');

    // Valid POST /token from loopback origin applies session and closes server
    const validPostRes = await sendRequest({
      method: 'POST',
      reqPath: '/token',
      headers: {
        Origin: `http://127.0.0.1:${mainExports.AUTH_PORT}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        access_token: 'valid_access_tok',
        refresh_token: 'valid_refresh_tok',
        nonce: secondState.activeAuthNonce
      }),
      port: mainExports.AUTH_PORT
    });
    assert.equal(validPostRes.status, 200);
    assert.equal(validPostRes.headers['access-control-allow-origin'], `http://127.0.0.1:${mainExports.AUTH_PORT}`);
    assert.equal(executedScripts.length, 1);
    assert.ok(executedScripts[0].includes('valid_access_tok'));

    // Server and nonce must be closed/cleared after valid auth handoff
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mainExports._getAuthServerState().authServer, null);
    assert.equal(mainExports._getAuthServerState().activeAuthNonce, null);
  } finally {
    cleanup();
  }
});

test('Valid GET /callback with code (query or path nonce) applies code and closes server', async () => {
  const { mainExports, executedScripts, cleanup } = loadMainWithMockElectron();
  try {
    // Path-based nonce fallback (/callback/<nonce>?code=...)
    const nonce = mainExports.startAuthLoopbackServer();
    await waitForListening(mainExports._getAuthServerState().authServer);

    const res = await sendRequest({
      method: 'GET',
      reqPath: `/callback/${nonce}?code=pkce_code_123`,
      port: mainExports.AUTH_PORT
    });
    assert.equal(res.status, 200);
    assert.equal(executedScripts.length, 1);
    assert.ok(executedScripts[0].includes('pkce_code_123'));

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mainExports._getAuthServerState().authServer, null);
    assert.equal(mainExports._getAuthServerState().activeAuthNonce, null);
  } finally {
    cleanup();
  }
});

test('Inactivity timeout closes the loopback auth server and clears nonce', async () => {
  const { mainExports, cleanup } = loadMainWithMockElectron();
  try {
    mainExports.startAuthLoopbackServer(40);
    await waitForListening(mainExports._getAuthServerState().authServer);
    assert.notEqual(mainExports._getAuthServerState().activeAuthNonce, null);

    await new Promise((r) => setTimeout(r, 100));
    assert.equal(mainExports._getAuthServerState().authServer, null);
    assert.equal(mainExports._getAuthServerState().activeAuthNonce, null);
  } finally {
    cleanup();
  }
});

test('Web handoff callers forward desktop nonce when posting to loopback /token', () => {
  const root = path.join(__dirname, '..');
  const authHtml = fs.readFileSync(path.join(root, 'auth.html'), 'utf8');
  const authHandoff = fs.readFileSync(path.join(root, 'src/js/authHandoff.js'), 'utf8');
  const dverseClient = fs.readFileSync(path.join(root, 'src/js/dverseClient.js'), 'utf8');

  assert.match(authHtml, /desktopNonce/);
  assert.match(authHtml, /nonce:\s*desktopNonce/);
  assert.match(authHandoff, /desktopNonce/);
  assert.match(authHandoff, /nonce:\s*desktopNonce/);
  assert.match(dverseClient, /desktopNonce/);
  assert.match(dverseClient, /postTokensToLoopback\(session,\s*desktopNonce(?:\s*,\s*stateParam)?\)/);
});
