const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { createTestEnvironment } = require('./testHarness');

function loadMainWithWindow({ argv = null, runWhenReady = true } = {}) {
  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-deeplink-test-'));
  const appListeners = new Map();
  const ipcHandlers = new Map();
  const webContentsListeners = new Map();
  const executedScripts = [];
  const openedExternalUrls = [];
  let focusCalls = 0;
  let showCalls = 0;
  let windowCreated = null;

  class MockBrowserWindow {
    constructor() {
      this._destroyed = false;
      this._minimized = false;
      this.webContents = {
        isLoading: () => false,
        executeJavaScript: (script) => {
          executedScripts.push(String(script));
          return Promise.resolve();
        },
        on: (event, cb) => {
          if (!webContentsListeners.has(event)) webContentsListeners.set(event, []);
          webContentsListeners.get(event).push(cb);
        },
        send: () => {},
        setWindowOpenHandler: () => {}
      };
      windowCreated = this;
    }
    isMinimized() { return this._minimized; }
    restore() { this._minimized = false; }
    setAlwaysOnTop() {}
    show() { showCalls++; }
    focus() { focusCalls++; }
    isDestroyed() { return this._destroyed; }
    loadURL() {}
    loadFile() {}
    on() {}
    setThumbarButtons() {}
    setProgressBar() {}
    static getAllWindows() { return windowCreated ? [windowCreated] : []; }
  }

  let readyCallback = null;
  const mockElectron = {
    app: {
      userAgentFallback: '',
      setName: () => {},
      setAppUserModelId: () => {},
      setAsDefaultProtocolClient: () => {},
      isDefaultProtocolClient: () => true,
      requestSingleInstanceLock: () => true,
      getPath: () => tmpUserData,
      commandLine: { appendSwitch: () => {} },
      whenReady: () => ({
        then: (cb) => {
          readyCallback = cb;
          if (runWhenReady) cb();
        }
      }),
      on: (event, cb) => {
        if (!appListeners.has(event)) appListeners.set(event, []);
        appListeners.get(event).push(cb);
      },
      quit: () => {}
    },
    BrowserWindow: MockBrowserWindow,
    ipcMain: {
      on: () => {},
      handle: (channel, handler) => ipcHandlers.set(channel, handler)
    },
    shell: {
      openExternal: async (targetUrl) => {
        openedExternalUrls.push(targetUrl);
      }
    },
    globalShortcut: { unregisterAll: () => {} },
    Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({ popup: () => {} }) },
    session: {
      fromPartition: () => ({
        setUserAgent: () => {},
        webRequest: {
          onBeforeSendHeaders: () => {},
          onBeforeRequest: () => {}
        }
      })
    },
    protocol: {
      registerSchemesAsPrivileged: () => {},
      handle: () => {}
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => b.toString('utf8')
    },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    net: {
      isOnline: () => true,
      fetch: async () => { throw new Error('net.fetch not stubbed'); }
    }
  };

  // Stub http.createServer so tests do not bind port 49200 across parallel runs.
  const mockHttp = {
    createServer: (handler) => ({
      _handler: handler,
      listen: (_port, _host, cb) => { if (typeof cb === 'function') cb(); },
      on: () => {},
      close: () => {}
    })
  };

  const mainPath = path.resolve(__dirname, '..', 'main.js');
  delete require.cache[mainPath];

  const origArgv = process.argv;
  if (argv !== null) {
    process.argv = argv;
  }

  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    if (request === 'http' && parent && parent.filename === mainPath) return mockHttp;
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const exports = require(mainPath);
    return {
      ...exports,
      appListeners,
      ipcHandlers,
      webContentsListeners,
      executedScripts,
      openedExternalUrls,
      getFocusCalls: () => focusCalls,
      getShowCalls: () => showCalls,
      triggerReady: () => { if (readyCallback) readyCallback(); },
      cleanup: () => {
        const quitHandlers = appListeners.get('will-quit') || [];
        for (const cb of quitHandlers) {
          try { cb(); } catch (_) {}
        }
        delete require.cache[mainPath];
        fs.rmSync(tmpUserData, { recursive: true, force: true });
      }
    };
  } finally {
    Module._load = origLoad;
    process.argv = origArgv;
  }
}

describe('Electron Deep-Link Active Login State Enforcement', () => {
  test('unsolicited second-instance and open-url dtunes://auth callbacks never call executeJavaScript', () => {
    const ctx = loadMainWithWindow();
    try {
      const secondInstanceHandlers = ctx.appListeners.get('second-instance') || [];
      const openUrlHandlers = ctx.appListeners.get('open-url') || [];

      assert.ok(secondInstanceHandlers.length > 0, 'second-instance handler registered');
      assert.ok(openUrlHandlers.length > 0, 'open-url handler registered');

      // Trigger unsolicited deep links without initiating any login flow
      for (const handler of secondInstanceHandlers) {
        handler({}, ['dtunes.exe', 'dtunes://auth?access_token=inert-at-marker&refresh_token=inert-rt-marker']);
        handler({}, ['dtunes.exe', 'dtunes://auth#access_token=inert-at-hash&refresh_token=inert-rt-hash&state=forged']);
      }
      for (const handler of openUrlHandlers) {
        handler({ preventDefault: () => {} }, 'dtunes://auth?code=inert-code-marker');
        handler({ preventDefault: () => {} }, 'dtunes://auth?code=inert-code-forged&state=forged');
      }

      const tokenInjected = ctx.executedScripts.some((s) => s.includes('inert-at-marker') && s.includes('setSession'));
      const codeInjected = ctx.executedScripts.some((s) => s.includes('inert-code-marker') && s.includes('exchangeCodeForSession'));

      assert.strictEqual(tokenInjected, false, 'Unsolicited access_token must never be injected');
      assert.strictEqual(codeInjected, false, 'Unsolicited code must never be injected');
      assert.strictEqual(ctx.executedScripts.length, 0, 'executeJavaScript must never be called for unsolicited deep links');
    } finally {
      ctx.cleanup();
    }
  });

  test('cold-start process.argv dtunes://auth URLs are rejected even after did-finish-load', () => {
    const ctx = loadMainWithWindow({
      argv: ['dtunes.exe', 'dtunes://auth?access_token=cold-at&refresh_token=cold-rt&code=cold-code']
    });
    try {
      const finishHandlers = ctx.webContentsListeners.get('did-finish-load') || [];
      for (const cb of finishHandlers) cb();

      assert.strictEqual(ctx.executedScripts.length, 0, 'Cold-start process.argv deep-link tokens must never execute');
    } finally {
      ctx.cleanup();
    }
  });

  test('non-auth dtunes:// deep links and non-dtunes protocols focus window without invoking auth', () => {
    const ctx = loadMainWithWindow();
    try {
      ctx.handleExternalGoogleAuth();
      const beforeFocus = ctx.getFocusCalls();

      assert.strictEqual(ctx.handleDeepLinkAuth('dtunes://track/abc123?code=ignored'), false);
      assert.ok(ctx.getFocusCalls() > beforeFocus, 'Non-auth dtunes:// link should focus mainWindow');
      assert.strictEqual(ctx.executedScripts.length, 0, 'Non-auth dtunes:// link must not invoke auth');

      assert.strictEqual(ctx.handleDeepLinkAuth('https://auth?code=ignored&state=anything'), false);
      assert.strictEqual(ctx.handleDeepLinkAuth('javascript:alert(1)'), false);
      assert.strictEqual(ctx.executedScripts.length, 0, 'Non-dtunes protocol must not invoke auth');
    } finally {
      ctx.cleanup();
    }
  });

  test('active desktop login state succeeds once with matching nonce and rejects replay and mismatched state', () => {
    const ctx = loadMainWithWindow();
    try {
      const state = ctx.handleExternalGoogleAuth();
      assert.match(state, /^[a-f0-9]{64}$/, 'handleExternalGoogleAuth generates 32-byte hex state nonce');
      assert.strictEqual(ctx.openedExternalUrls.length, 1, 'Opens external OAuth URL');

      const openedUrl = new URL(ctx.openedExternalUrls[0]);
      const redirectTo = openedUrl.searchParams.get('redirect_to');
      assert.ok(redirectTo, 'External OAuth URL includes redirect_to');
      const parsedRedirect = new URL(redirectTo);
      assert.strictEqual(parsedRedirect.searchParams.get('state'), state, 'Loopback redirect_to carries state nonce');

      // Mismatched state must fail and NOT consume the active login state
      const secondInstanceHandlers = ctx.appListeners.get('second-instance') || [];
      secondInstanceHandlers[0]({}, ['dtunes.exe', `dtunes://auth?code=wrong-state-code&state=${'0'.repeat(64)}`]);
      assert.strictEqual(ctx.executedScripts.length, 0, 'Mismatched state must be rejected');
      assert.ok(ctx.getPendingDesktopAuth(), 'Mismatched attempt must not consume active login state');

      // Matching state succeeds once
      secondInstanceHandlers[0]({}, ['dtunes.exe', `dtunes://auth?code=legit-code-123&state=${encodeURIComponent(state)}`]);
      assert.strictEqual(ctx.executedScripts.length, 1, 'Matching state injects code once');
      assert.ok(ctx.executedScripts[0].includes('legit-code-123') && ctx.executedScripts[0].includes('exchangeCodeForSession'));
      assert.strictEqual(ctx.getPendingDesktopAuth(), null, 'Pending login state consumed immediately');

      // Replay with same state must be rejected
      const openUrlHandlers = ctx.appListeners.get('open-url') || [];
      openUrlHandlers[0]({ preventDefault: () => {} }, `dtunes://auth?access_token=replay-at&refresh_token=replay-rt&state=${encodeURIComponent(state)}`);
      assert.strictEqual(ctx.executedScripts.length, 1, 'Replay of consumed state must be rejected');
    } finally {
      ctx.cleanup();
    }
  });

  test('expired login attempt focuses window and shows non-destructive retry prompt without injecting tokens', () => {
    const ctx = loadMainWithWindow();
    try {
      // Create an already-expired pending desktop auth session (past 5-minute TTL)
      const pastTs = Date.now() - ctx.DESKTOP_AUTH_TTL_MS - 10_000;
      const expiredState = ctx.createPendingDesktopAuth(pastTs);
      const beforeFocus = ctx.getFocusCalls();

      const accepted = ctx.handleDeepLinkAuth(
        `dtunes://auth?state=${encodeURIComponent(expiredState)}#access_token=stale-at&refresh_token=stale-rt`
      );
      assert.strictEqual(accepted, false, 'Expired login attempt must be rejected');
      assert.strictEqual(ctx.getPendingDesktopAuth(), null, 'Expired login state cleared');
      assert.ok(ctx.getFocusCalls() > beforeFocus, 'Expired login focuses mainWindow');

      const injectedStaleToken = ctx.executedScripts.some((s) => s.includes('stale-at') || s.includes('setSession') || s.includes('exchangeCodeForSession'));
      assert.strictEqual(injectedStaleToken, false, 'Expired login must never inject stale tokens or codes');
      const showedRetryToast = ctx.executedScripts.some((s) => s.includes('showToast') && s.includes('expired'));
      assert.strictEqual(showedRetryToast, true, 'Expired login shows non-destructive retry prompt');
    } finally {
      ctx.cleanup();
    }
  });

  function createDeepLinkWebSandbox({
    origin = 'https://tunes.d-verse.in',
    pathname = '/auth.html',
    search = '',
    hash = '',
    userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    initialSessionStorage = {},
    supabase = null
  } = {}) {
    const navigatedUrls = [];
    const store = new Map(Object.entries(initialSessionStorage));
    const sessionStorage = {
      getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
      setItem: (k, v) => { store.set(String(k), String(v)); },
      removeItem: (k) => { store.delete(String(k)); }
    };
    const localStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {}
    };

    const makeEl = (id = '') => {
      const children = [];
      const classes = new Set();
      return {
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
        appendChild(c) { c.parentElement = this; children.push(c); return c; },
        removeChild(c) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); c.parentElement = null; return c; },
        remove() { if (this.parentElement) this.parentElement.removeChild(this); },
        addEventListener() {},
        click() {},
        contains(t) { return t === this || children.some((c) => c.contains(t)); },
        querySelector(sel) {
          for (const c of children) {
            if (sel.startsWith('#') && c.id === sel.slice(1)) return c;
            if (sel.startsWith('.') && (c.className.split(/\s+/).includes(sel.slice(1)) || c.classList.contains(sel.slice(1)))) return c;
            const nested = c.querySelector(sel);
            if (nested) return nested;
          }
          return null;
        }
      };
    };

    const body = makeEl('body');
    const byId = new Map();
    for (const id of ['card', 'icon', 'title', 'desc', 'open-app-btn', 'continue-web-btn', 'hint']) {
      const el = makeEl(id);
      byId.set(id, el);
      body.appendChild(el);
    }

    const document = {
      title: "D'Tunes",
      cookie: '',
      readyState: 'complete',
      visibilityState: 'visible',
      body,
      documentElement: makeEl('html'),
      getElementById: (id) => byId.get(id) || body.querySelector(`#${id}`),
      querySelector: (sel) => body.querySelector(sel),
      createElement: () => makeEl(),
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
      replaceState(_s, _t, nextUrl) {
        if (typeof nextUrl === 'string') {
          const parsed = new URL(nextUrl, origin);
          location.pathname = parsed.pathname;
          location.search = parsed.search;
          location.hash = parsed.hash;
        }
      }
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
      fetch: async () => ({ ok: false, status: 500 }),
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

    return { windowObj, document, sessionStorage, navigatedUrls };
  }

  test('Cross-boundary contract: auth.html (/src/js/auth-page.js) builds dtunes://auth with state accepted once by handleDeepLinkAuth and rejected on replay', async () => {
    const ctx = loadMainWithWindow();
    const authPageJs = fs.readFileSync(path.resolve(__dirname, '..', 'src/js/auth-page.js'), 'utf8');
    try {
      const state = ctx.handleExternalGoogleAuth('https://tunes.d-verse.in/auth.html?start=1&desktop_auth=1');
      const sandbox = createDeepLinkWebSandbox({
        pathname: '/auth.html',
        search: '?desktop_auth=1&code=dl_authpage_pkce_code',
        initialSessionStorage: { dverse_desktop_state: state }
      });
      sandbox.windowObj.supabase = {
        createClient: () => ({
          auth: {
            exchangeCodeForSession: async () => ({
              data: {
                session: {
                  access_token: 'dl_authpage_at',
                  refresh_token: 'dl_authpage_rt',
                  expires_in: 3600,
                  token_type: 'bearer',
                  user: { id: 'u-dl', email: 'dl@d-verse.in' }
                }
              },
              error: null
            })
          }
        })
      };

      vm.runInNewContext(authPageJs, sandbox.windowObj);
      await new Promise((r) => setTimeout(r, 10));

      const deepLinkUrl = sandbox.navigatedUrls.find((u) => u.startsWith('dtunes://auth')) ||
        sandbox.document.getElementById('open-app-btn').href;
      assert.ok(deepLinkUrl.startsWith('dtunes://auth'), 'auth-page.js must build dtunes://auth URL');
      assert.ok(deepLinkUrl.includes(`state=${encodeURIComponent(state)}`), 'dtunes://auth URL must carry desktop state');

      assert.strictEqual(ctx.handleDeepLinkAuth(deepLinkUrl), true, 'main.js must accept auth-page.js deep link once');
      assert.strictEqual(ctx.executedScripts.length, 1);
      assert.ok(ctx.executedScripts[0].includes('dl_authpage_at'));

      // Replay must be rejected
      assert.strictEqual(ctx.handleDeepLinkAuth(deepLinkUrl), false, 'Replay of auth-page.js deep link must be rejected');
      assert.strictEqual(ctx.executedScripts.length, 1);
    } finally {
      ctx.cleanup();
    }
  });

  test('Cross-boundary contract: auth/index.html (/auth/auth.js) builds dtunes://auth with state accepted once by handleDeepLinkAuth and rejected on replay', () => {
    const ctx = loadMainWithWindow();
    const authJs = fs.readFileSync(path.resolve(__dirname, '..', 'auth/auth.js'), 'utf8');
    try {
      const state = ctx.handleExternalGoogleAuth();
      const sandbox = createDeepLinkWebSandbox({
        pathname: '/auth/',
        search: '?code=dl_authindex_code',
        initialSessionStorage: { dverse_desktop_state: state }
      });

      vm.runInNewContext(authJs, sandbox.windowObj);

      const deepLinkUrl = sandbox.navigatedUrls.find((u) => u.startsWith('dtunes://auth')) ||
        sandbox.document.getElementById('open-app-btn').href;
      assert.ok(deepLinkUrl.startsWith('dtunes://auth'), 'auth/auth.js must build dtunes://auth URL');
      assert.ok(deepLinkUrl.includes(`state=${encodeURIComponent(state)}`), 'dtunes://auth URL must carry desktop state');

      assert.strictEqual(ctx.handleDeepLinkAuth(deepLinkUrl), true, 'main.js must accept auth/auth.js deep link once');
      assert.strictEqual(ctx.executedScripts.length, 1);
      assert.ok(ctx.executedScripts[0].includes('dl_authindex_code'));

      assert.strictEqual(ctx.handleDeepLinkAuth(deepLinkUrl), false, 'Replay of auth/auth.js deep link must be rejected');
      assert.strictEqual(ctx.executedScripts.length, 1);
    } finally {
      ctx.cleanup();
    }
  });

  test('Cross-boundary contract: src/js/dverseClient.js builds dtunes://auth with state accepted once by handleDeepLinkAuth and rejected on replay', async () => {
    const ctx = loadMainWithWindow();
    const dverseClientJs = fs.readFileSync(path.resolve(__dirname, '..', 'src/js/dverseClient.js'), 'utf8');
    try {
      // 1. checkImmediateDesktopAuthHandoff path
      const state1 = ctx.handleExternalGoogleAuth();
      const immSandbox = createDeepLinkWebSandbox({
        pathname: '/',
        search: `?desktop_auth=1&code=dl_dverse_imm_code&state=${encodeURIComponent(state1)}`
      });
      vm.runInNewContext(dverseClientJs, immSandbox.windowObj);

      const deepLink1 = immSandbox.navigatedUrls.find((u) => u.startsWith('dtunes://auth'));
      assert.ok(deepLink1, 'dverseClient immediate handoff must build dtunes://auth URL');
      assert.strictEqual(ctx.handleDeepLinkAuth(deepLink1), true, 'main.js must accept immediate handoff deep link once');
      assert.strictEqual(ctx.executedScripts.length, 1);
      assert.ok(ctx.executedScripts[0].includes('dl_dverse_imm_code'));
      assert.strictEqual(ctx.handleDeepLinkAuth(deepLink1), false, 'Replay must be rejected');
      assert.strictEqual(ctx.executedScripts.length, 1);

      // 2. handleDesktopHandoffIfRequested path (state recovered from sessionStorage)
      const state2 = ctx.handleExternalGoogleAuth();
      const sessSandbox = createDeepLinkWebSandbox({
        pathname: '/',
        search: '?desktop_auth=1',
        initialSessionStorage: { dverse_desktop_state: state2 },
        supabase: {
          createClient: () => ({
            auth: {
              getSession: async () => ({
                data: {
                  session: {
                    access_token: 'dl_dverse_sess_at',
                    refresh_token: 'dl_dverse_sess_rt',
                    expires_in: 3600,
                    token_type: 'bearer',
                    user: { id: 'u2', email: 'u2@d-verse.in' }
                  }
                },
                error: null
              }),
              onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
            }
          })
        }
      });
      vm.runInNewContext(dverseClientJs, sessSandbox.windowObj);
      await sessSandbox.windowObj.dverse.getSession();

      const deepLink2 = sessSandbox.navigatedUrls.find((u) => u.startsWith('dtunes://auth'));
      assert.ok(deepLink2, 'dverseClient session handoff must build dtunes://auth URL');
      assert.strictEqual(ctx.handleDeepLinkAuth(deepLink2), true, 'main.js must accept session handoff deep link once');
      assert.strictEqual(ctx.executedScripts.length, 2);
      assert.ok(ctx.executedScripts[1].includes('dl_dverse_sess_at'));
      assert.strictEqual(ctx.handleDeepLinkAuth(deepLink2), false, 'Replay must be rejected');
      assert.strictEqual(ctx.executedScripts.length, 2);
    } finally {
      ctx.cleanup();
    }
  });

});
