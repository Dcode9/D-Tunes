'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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

function createStorageMock(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); },
    clear: () => { store.clear(); },
    _dump: () => Object.fromEntries(store.entries())
  };
}

function createMinimalElement(tagName, id = '') {
  const children = [];
  const classes = new Set();
  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    id,
    className: '',
    href: '',
    textContent: '',
    hidden: false,
    style: {},
    parentElement: null,
    children,
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (n) => classes.has(n)
    },
    appendChild(child) {
      child.parentElement = this;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentElement = null;
      return child;
    },
    remove() {
      if (this.parentElement) this.parentElement.removeChild(this);
    },
    addEventListener() {},
    click() {},
    contains(target) {
      if (target === this) return true;
      return children.some((c) => typeof c.contains === 'function' && c.contains(target));
    },
    querySelector(selector) {
      for (const child of children) {
        if (selector.startsWith('#') && child.id === selector.slice(1)) return child;
        if (selector.startsWith('.') && (
          child.className.split(/\s+/).includes(selector.slice(1)) ||
          child.classList.contains(selector.slice(1))
        )) return child;
        if (typeof child.querySelector === 'function') {
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
      }
      return null;
    }
  };
  return el;
}

function createWebHandoffSandbox({
  origin = 'https://tunes.d-verse.in',
  pathname = '/auth.html',
  search = '',
  hash = '',
  userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  initialSessionStorage = {},
  port = 49200,
  supabase = null
} = {}) {
  const fetchCalls = [];
  const fetchPromises = [];
  const navigatedUrls = [];
  const sessionStorage = createStorageMock(initialSessionStorage);
  const localStorage = createStorageMock();

  const body = createMinimalElement('body');
  const byId = new Map();
  const registerEl = (tag, id, className = '') => {
    const el = createMinimalElement(tag, id);
    if (className) {
      el.className = className;
      className.split(/\s+/).forEach((c) => c && el.classList.add(c));
    }
    if (id) byId.set(id, el);
    body.appendChild(el);
    return el;
  };

  registerEl('main', 'card', 'card');
  registerEl('div', 'icon', 'icon-circle');
  registerEl('h1', 'title');
  registerEl('p', 'desc');
  registerEl('a', 'open-app-btn', 'btn');
  registerEl('a', 'continue-web-btn', 'btn');
  registerEl('div', 'hint', 'hint');

  const document = {
    title: "D'Tunes",
    cookie: '',
    readyState: 'complete',
    visibilityState: 'visible',
    body,
    documentElement: createMinimalElement('html'),
    getElementById: (id) => {
      if (byId.has(id)) return byId.get(id);
      return body.querySelector(`#${id}`);
    },
    querySelector: (selector) => body.querySelector(selector),
    createElement: (tag) => createMinimalElement(tag),
    addEventListener() {}
  };

  let currentHref = `${origin}${pathname}${search}${hash}`;
  const location = {
    origin,
    protocol: new URL(origin).protocol,
    hostname: new URL(origin).hostname,
    pathname,
    search,
    hash,
    get href() { return currentHref; },
    set href(val) {
      currentHref = String(val);
      navigatedUrls.push(currentHref);
    },
    replace(val) {
      currentHref = String(val);
      navigatedUrls.push(currentHref);
    }
  };

  const history = {
    replaceState(_state, _title, nextUrl) {
      if (typeof nextUrl === 'string') {
        const parsed = new URL(nextUrl, origin);
        location.pathname = parsed.pathname;
        location.search = parsed.search;
        location.hash = parsed.hash;
      }
    }
  };

  const fetchImpl = (targetUrl, options = {}) => {
    const urlStr = String(targetUrl);
    if (urlStr === '/api/email/welcome' || urlStr.endsWith('/api/email/welcome')) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, sent: false, alreadySent: true }),
        text: async () => '{"ok":true}'
      });
    }
    const record = {
      url: urlStr,
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body || null,
      status: null,
      responseBody: null
    };
    fetchCalls.push(record);
    const parsed = new URL(record.url);
    const p = sendRequest({
      method: record.method,
      reqPath: parsed.pathname + parsed.search,
      headers: {
        Origin: origin,
        ...record.headers
      },
      body: record.body,
      port: Number(parsed.port) || port
    }).then((res) => {
      record.status = res.status;
      record.responseBody = res.body;
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        json: async () => JSON.parse(res.body || '{}'),
        text: async () => res.body
      };
    });
    fetchPromises.push(p);
    return p;
  };

  const windowObj = {
    location,
    history,
    document,
    navigator: { userAgent },
    sessionStorage,
    localStorage,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    fetch: fetchImpl,
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener: () => {},
    dispatchEvent: () => true,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    console,
    supabase
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.globalThis = windowObj;

  return {
    windowObj,
    document,
    sessionStorage,
    fetchCalls,
    navigatedUrls,
    flushFetches: async () => {
      await Promise.all(fetchPromises);
      await new Promise((r) => setImmediate(r));
    }
  };
}

test('handleExternalGoogleAuth attaches both nonce and state to custom web handoff URLs', () => {
  const { mainExports, openedExternalUrls, cleanup } = loadMainWithMockElectron();
  try {
    const authState = mainExports.handleExternalGoogleAuth('https://tunes.d-verse.in/auth.html?start=1&desktop_auth=1');
    const { activeAuthNonce } = mainExports._getAuthServerState();

    assert.equal(openedExternalUrls.length, 1);
    const opened = new URL(openedExternalUrls[0]);
    assert.equal(opened.origin, 'https://tunes.d-verse.in');
    assert.equal(opened.pathname, '/auth.html');
    assert.equal(opened.searchParams.get('desktop_auth'), '1');
    assert.equal(opened.searchParams.get('nonce'), activeAuthNonce, 'Custom web handoff URL must include active nonce');
    assert.equal(opened.searchParams.get('state'), authState, 'Custom web handoff URL must include active state');
  } finally {
    cleanup();
  }
});

test('Cross-boundary contract: auth.html (/src/js/auth-page.js) preserves nonce/state, passes live POST /token, skips without nonce, and shows retry on 403', async () => {
  const root = path.join(__dirname, '..');
  const authHtml = fs.readFileSync(path.join(root, 'auth.html'), 'utf8');
  assert.match(authHtml, /<script\s+defer\s+src="\/src\/js\/auth-page\.js"><\/script>/, 'auth.html must load external auth-page.js for strict CSP');
  assert.doesNotMatch(authHtml, /<script(?![^>]*\bsrc=)/i, 'auth.html must not contain inline scripts');
  const authPageJs = fs.readFileSync(path.join(root, 'src/js/auth-page.js'), 'utf8');

  // 1. start=1 persists nonce/state in sessionStorage and includes both in Supabase redirectTo & AUTH_START_URL
  let capturedOAuthOptions = null;
  const startSandbox = createWebHandoffSandbox({
    pathname: '/auth.html',
    search: '?start=1&desktop_auth=1&nonce=nonce_abc_123&state=state_xyz_456',
    supabase: {
      createClient: () => ({
        auth: {
          signInWithOAuth: async (args) => {
            capturedOAuthOptions = args;
            return { data: {}, error: null };
          }
        }
      })
    }
  });
  vm.runInNewContext(authPageJs, startSandbox.windowObj);
  assert.equal(startSandbox.sessionStorage.getItem('dverse_desktop_nonce'), 'nonce_abc_123');
  assert.equal(startSandbox.sessionStorage.getItem('dverse_desktop_state'), 'state_xyz_456');
  assert.ok(capturedOAuthOptions, 'startGoogleSignIn should invoke signInWithOAuth');
  const redirectTo = new URL(capturedOAuthOptions.options.redirectTo);
  assert.equal(redirectTo.searchParams.get('desktop_auth'), '1');
  assert.equal(redirectTo.searchParams.get('nonce'), 'nonce_abc_123');
  assert.equal(redirectTo.searchParams.get('state'), 'state_xyz_456');

  // 2. Live loopback POST /token using nonce & state recovered from sessionStorage succeeds with HTTP 200
  const { mainExports, executedScripts, cleanup } = loadMainWithMockElectron();
  try {
    const authState = mainExports.handleExternalGoogleAuth('https://tunes.d-verse.in/auth.html?start=1&desktop_auth=1');
    const { authServer, activeAuthNonce } = mainExports._getAuthServerState();
    await waitForListening(authServer);

    const makePkceSupabase = (at, rt) => ({
      createClient: () => ({
        auth: {
          exchangeCodeForSession: async () => ({
            data: {
              session: {
                access_token: at,
                refresh_token: rt,
                expires_in: 3600,
                token_type: 'bearer',
                user: { id: 'u-pkce', email: 'pkce@d-verse.in' }
              }
            },
            error: null
          })
        }
      })
    });

    const callbackSandbox = createWebHandoffSandbox({
      pathname: '/auth.html',
      search: '?desktop_auth=1&code=pkce_code_valid',
      initialSessionStorage: {
        dverse_desktop_nonce: activeAuthNonce,
        dverse_desktop_state: authState
      },
      supabase: makePkceSupabase('auth_page_at', 'auth_page_rt'),
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(authPageJs, callbackSandbox.windowObj);
    await new Promise((r) => setTimeout(r, 10));
    await callbackSandbox.flushFetches();

    assert.equal(callbackSandbox.fetchCalls.length, 1, 'auth-page.js must POST /token when desktop nonce is present');
    assert.equal(callbackSandbox.fetchCalls[0].status, 200, 'main.js must accept auth-page.js POST /token with HTTP 200');
    assert.equal(executedScripts.length, 1, 'main.js must apply session to mainWindow');
    assert.ok(executedScripts[0].includes('auth_page_at'));
    assert.equal(callbackSandbox.sessionStorage.getItem('dverse_desktop_nonce'), null, 'nonce must be cleared from sessionStorage');
    assert.equal(callbackSandbox.sessionStorage.getItem('dverse_desktop_state'), null, 'state must be cleared from sessionStorage');

    // 3. Without desktop nonce, auth-page.js must skip POST /token completely
    const noNonceSandbox = createWebHandoffSandbox({
      pathname: '/auth.html',
      search: '?desktop_auth=1&code=pkce_code_no_nonce',
      supabase: makePkceSupabase('no_nonce_at', 'no_nonce_rt'),
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(authPageJs, noNonceSandbox.windowObj);
    await new Promise((r) => setTimeout(r, 10));
    await noNonceSandbox.flushFetches();
    assert.equal(noNonceSandbox.fetchCalls.length, 0, 'auth-page.js must NOT POST /token when no desktop nonce is present');

    // 4. When main.js rejects stale nonce with HTTP 403, auth-page.js displays a visible retry prompt
    mainExports.handleExternalGoogleAuth();
    await waitForListening(mainExports._getAuthServerState().authServer);
    const rejectedSandbox = createWebHandoffSandbox({
      pathname: '/auth.html',
      search: `?desktop_auth=1&code=pkce_code_stale&nonce=${'f'.repeat(64)}`,
      supabase: makePkceSupabase('stale_at', 'stale_rt'),
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(authPageJs, rejectedSandbox.windowObj);
    await new Promise((r) => setTimeout(r, 10));
    await rejectedSandbox.flushFetches();

    assert.equal(rejectedSandbox.fetchCalls.length, 1);
    assert.equal(rejectedSandbox.fetchCalls[0].status, 403);
    assert.match(rejectedSandbox.document.getElementById('title').textContent, /didn't finish/i);
    assert.match(rejectedSandbox.document.getElementById('desc').textContent, /expired|rejected|try signing in again/i);
    assert.equal(rejectedSandbox.document.getElementById('open-app-btn').hidden, false);
  } finally {
    cleanup();
  }
});

test('Cross-boundary contract: auth/index.html (/auth/auth.js) passes live POST /token, skips without nonce, and shows retry on 403', async () => {
  const root = path.join(__dirname, '..');
  const authIndexHtml = fs.readFileSync(path.join(root, 'auth/index.html'), 'utf8');
  assert.match(authIndexHtml, /<script\s+defer\s+src="\/auth\/auth\.js"><\/script>/, 'auth/index.html must load external auth/auth.js for strict CSP');
  assert.doesNotMatch(authIndexHtml, /<script(?![^>]*\bsrc=)/i, 'auth/index.html must not contain inline scripts');
  const authJs = fs.readFileSync(path.join(root, 'auth/auth.js'), 'utf8');

  const { mainExports, executedScripts, cleanup } = loadMainWithMockElectron();
  try {
    const authState = mainExports.handleExternalGoogleAuth();
    const { authServer, activeAuthNonce } = mainExports._getAuthServerState();
    await waitForListening(authServer);

    // 1. Valid nonce + state succeeds with HTTP 200
    const validSandbox = createWebHandoffSandbox({
      pathname: '/auth/',
      search: `?code=auth_index_code_1&nonce=${encodeURIComponent(activeAuthNonce)}&state=${encodeURIComponent(authState)}`,
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(authJs, validSandbox.windowObj);
    await validSandbox.flushFetches();

    assert.equal(validSandbox.fetchCalls.length, 1);
    assert.equal(validSandbox.fetchCalls[0].status, 200);
    assert.equal(executedScripts.length, 1);
    assert.ok(executedScripts[0].includes('auth_index_code_1'));
    assert.equal(validSandbox.sessionStorage.getItem('dverse_desktop_nonce'), null);
    assert.equal(validSandbox.sessionStorage.getItem('dverse_desktop_state'), null);

    // 2. Without nonce, skips POST /token
    const noNonceSandbox = createWebHandoffSandbox({
      pathname: '/auth/',
      search: '?code=auth_index_no_nonce',
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(authJs, noNonceSandbox.windowObj);
    await noNonceSandbox.flushFetches();
    assert.equal(noNonceSandbox.fetchCalls.length, 0, 'auth/auth.js must skip POST /token without nonce');

    // 3. Stale nonce returns HTTP 403 and updates DOM with visible retry prompt
    mainExports.handleExternalGoogleAuth();
    await waitForListening(mainExports._getAuthServerState().authServer);
    const rejectedSandbox = createWebHandoffSandbox({
      pathname: '/auth/',
      search: `?code=auth_index_stale&nonce=${'e'.repeat(64)}`,
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(authJs, rejectedSandbox.windowObj);
    await rejectedSandbox.flushFetches();

    assert.equal(rejectedSandbox.fetchCalls.length, 1);
    assert.equal(rejectedSandbox.fetchCalls[0].status, 403);
    assert.match(rejectedSandbox.document.getElementById('title').textContent, /didn't finish/i);
    assert.match(rejectedSandbox.document.getElementById('desc').textContent, /expired|rejected|try signing in again/i);
  } finally {
    cleanup();
  }
});

test('Cross-boundary contract: src/js/dverseClient.js passes live POST /token, skips without nonce, and shows retry on 403', async () => {
  const root = path.join(__dirname, '..');
  const dverseClientJs = fs.readFileSync(path.join(root, 'src/js/dverseClient.js'), 'utf8');

  const { mainExports, executedScripts, cleanup } = loadMainWithMockElectron();
  try {
    // 1. checkImmediateDesktopAuthHandoff with active nonce & state succeeds with HTTP 200
    const authState = mainExports.handleExternalGoogleAuth();
    const { authServer, activeAuthNonce } = mainExports._getAuthServerState();
    await waitForListening(authServer);

    const immediateSandbox = createWebHandoffSandbox({
      pathname: '/',
      search: `?desktop_auth=1&code=dverse_imm_code&nonce=${encodeURIComponent(activeAuthNonce)}&state=${encodeURIComponent(authState)}`,
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(dverseClientJs, immediateSandbox.windowObj);
    await immediateSandbox.flushFetches();

    assert.equal(immediateSandbox.fetchCalls.length, 1);
    assert.equal(immediateSandbox.fetchCalls[0].status, 200);
    assert.equal(executedScripts.length, 1);
    assert.ok(executedScripts[0].includes('dverse_imm_code'));
    assert.equal(immediateSandbox.sessionStorage.getItem('dverse_desktop_nonce'), null);
    assert.equal(immediateSandbox.sessionStorage.getItem('dverse_desktop_state'), null);

    // 2. Without desktop nonce, dverseClient.js must skip POST /token
    const noNonceSandbox = createWebHandoffSandbox({
      pathname: '/',
      search: '?desktop_auth=1&code=dverse_no_nonce_code',
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(dverseClientJs, noNonceSandbox.windowObj);
    await noNonceSandbox.flushFetches();
    assert.equal(noNonceSandbox.fetchCalls.length, 0, 'dverseClient.js must NOT POST /token when no nonce is present');

    // 3. handleDesktopHandoffIfRequested via getSession() with active nonce/state in sessionStorage succeeds with HTTP 200
    const authState2 = mainExports.handleExternalGoogleAuth();
    const { authServer: server2, activeAuthNonce: nonce2 } = mainExports._getAuthServerState();
    await waitForListening(server2);

    const sessionSandbox = createWebHandoffSandbox({
      pathname: '/',
      search: '?desktop_auth=1',
      initialSessionStorage: {
        dverse_desktop_nonce: nonce2,
        dverse_desktop_state: authState2
      },
      port: mainExports.AUTH_PORT,
      supabase: {
        createClient: () => ({
          auth: {
            getSession: async () => ({
              data: {
                session: {
                  access_token: 'dverse_sess_at',
                  refresh_token: 'dverse_sess_rt',
                  expires_in: 3600,
                  token_type: 'bearer',
                  user: { id: 'u1', email: 'u1@d-verse.in' }
                }
              },
              error: null
            }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
          }
        })
      }
    });
    vm.runInNewContext(dverseClientJs, sessionSandbox.windowObj);
    await sessionSandbox.windowObj.dverse.getSession();
    await sessionSandbox.flushFetches();

    assert.equal(sessionSandbox.fetchCalls.length, 1);
    assert.equal(sessionSandbox.fetchCalls[0].status, 200);
    assert.equal(executedScripts.length, 2);
    assert.ok(executedScripts[1].includes('dverse_sess_at'));
    assert.equal(sessionSandbox.sessionStorage.getItem('dverse_desktop_nonce'), null);
    assert.equal(sessionSandbox.sessionStorage.getItem('dverse_desktop_state'), null);

    // 4. Stale nonce returns HTTP 403 and updates handoff overlay with visible retry message
    mainExports.handleExternalGoogleAuth();
    await waitForListening(mainExports._getAuthServerState().authServer);
    const rejectedSandbox = createWebHandoffSandbox({
      pathname: '/',
      search: `?desktop_auth=1&code=dverse_stale_code&nonce=${'a'.repeat(64)}`,
      port: mainExports.AUTH_PORT
    });
    vm.runInNewContext(dverseClientJs, rejectedSandbox.windowObj);
    await rejectedSandbox.flushFetches();

    assert.equal(rejectedSandbox.fetchCalls.length, 1);
    assert.equal(rejectedSandbox.fetchCalls[0].status, 403);
    const overlay = rejectedSandbox.document.getElementById('dtunes-desktop-handoff-overlay');
    assert.ok(overlay, 'Retry overlay must be rendered on HTTP 403');
    assert.match(overlay.querySelector('.dtunes-handoff-title').textContent, /didn't finish/i);
    assert.match(overlay.querySelector('.dtunes-handoff-desc').textContent, /expired|rejected|try signing in again/i);
  } finally {
    cleanup();
  }
});

test('OAuth loopback server returns HTTP 400 on malformed request URL and rejects duplicate nonce or state query params', async () => {
  const { mainExports, executedScripts, cleanup } = loadMainWithMockElectron();
  try {
    const authState = mainExports.handleExternalGoogleAuth('https://tunes.d-verse.in/auth.html?start=1&desktop_auth=1');
    const { authServer, activeAuthNonce } = mainExports._getAuthServerState();
    await waitForListening(authServer);

    // 1. Malformed request target that fails WHATWG URL parsing returns 400 without crashing
    const malformedRes = await sendRequest({
      method: 'GET',
      reqPath: '//[/callback',
      port: mainExports.AUTH_PORT
    });
    assert.equal(malformedRes.status, 400);

    // 2. Duplicate nonce query parameter is rejected with 403
    const dupNonceRes = await sendRequest({
      method: 'GET',
      reqPath: `/callback?nonce=${activeAuthNonce}&nonce=${activeAuthNonce}&code=dup_nonce_code`,
      port: mainExports.AUTH_PORT
    });
    assert.equal(dupNonceRes.status, 403);

    // 3. Duplicate nonce on POST /token query is rejected with 403
    const dupTokenNonceRes = await sendRequest({
      method: 'POST',
      reqPath: `/token?nonce=${activeAuthNonce}&nonce=extra`,
      headers: {
        Origin: `http://127.0.0.1:${mainExports.AUTH_PORT}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ code: 'dup_post_code' }),
      port: mainExports.AUTH_PORT
    });
    assert.equal(dupTokenNonceRes.status, 403);

    // 4. Duplicate state query parameter on GET /callback does not apply code
    const dupStateRes = await sendRequest({
      method: 'GET',
      reqPath: `/callback?nonce=${activeAuthNonce}&code=dup_state_code&state=${encodeURIComponent(authState)}&state=evil`,
      port: mainExports.AUTH_PORT
    });
    assert.equal(dupStateRes.status, 200);
    assert.equal(executedScripts.length, 0, 'Duplicate state parameter must never apply auth code');

    // Server remains alive after malformed/rejected requests
    assert.notEqual(mainExports._getAuthServerState().authServer, null);
  } finally {
    cleanup();
  }
});

