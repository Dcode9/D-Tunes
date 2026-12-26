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

  test('browser handoff pages preserve state parameter in dtunes://auth redirect URLs', async () => {
    const stateNonce = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

    const authHandoffCode = fs.readFileSync(path.join(__dirname, '../src/js/authHandoff.js'), 'utf8');

    // 1. authHandoff.js immediate handoff (replaces legacy auth/index.html stub)
    {
      const env = createTestEnvironment();
      const sandbox = env.window;
      sandbox.window = sandbox;
      sandbox.document = env.document;
      sandbox.navigator = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
      sandbox.URLSearchParams = URLSearchParams;
      sandbox.fetch = async () => ({ ok: true });
      sandbox.setTimeout = () => 0;
      let redirectedTo = null;
      sandbox.location = {
        search: `?desktop_auth=1&code=pkce_1&state=${stateNonce}`,
        hash: '',
        href: `https://tunes.d-verse.in/?desktop_auth=1&code=pkce_1&state=${stateNonce}`,
        replace: (u) => { redirectedTo = u; }
      };
      vm.runInNewContext(authHandoffCode, sandbox);
      sandbox.DTunesAuthHandoff.runImmediateHandoff({ hideWebApp: true });
      assert.ok(redirectedTo, 'authHandoff immediate handoff triggers redirect');
      const parsed = new URL(redirectedTo);
      assert.strictEqual(parsed.protocol, 'dtunes:');
      assert.strictEqual(parsed.hostname, 'auth');
      assert.strictEqual(parsed.searchParams.get('state'), stateNonce, 'authHandoff preserves state');
    }

    // 2. dverseClient.js immediate desktop handoff (with shared authHandoff loaded)
    {
      const dverseCode = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
      const env = createTestEnvironment();
      const sandbox = env.window;
      sandbox.window = sandbox;
      sandbox.document = env.document;
      sandbox.localStorage = env.localStorage;
      sandbox.sessionStorage = env.sessionStorage;
      sandbox.navigator = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
      sandbox.URLSearchParams = URLSearchParams;
      sandbox.fetch = async () => ({ ok: true });
      sandbox.setTimeout = () => 0;
      sandbox.clearTimeout = () => {};
      sandbox.setInterval = () => 0;
      sandbox.clearInterval = () => {};
      sandbox.console = console;
      sandbox.CustomEvent = globalThis.CustomEvent || class CustomEvent {
        constructor(type, opts = {}) {
          this.type = type;
          this.detail = opts.detail;
        }
      };
      let redirectedTo = null;
      sandbox.location = {
        origin: 'https://tunes.d-verse.in',
        pathname: '/',
        search: `?desktop_auth=1&code=pkce_2&state=${stateNonce}`,
        hash: '',
        href: `https://tunes.d-verse.in/?desktop_auth=1&code=pkce_2&state=${stateNonce}`,
        replace: (u) => { redirectedTo = u; }
      };
      sandbox.history = { replaceState: () => {} };
      vm.runInNewContext(authHandoffCode, sandbox);
      vm.runInNewContext(dverseCode, sandbox);
      assert.ok(redirectedTo, 'dverseClient immediate handoff triggers redirect');
      const parsed = new URL(redirectedTo);
      assert.strictEqual(parsed.protocol, 'dtunes:');
      assert.strictEqual(parsed.hostname, 'auth');
      assert.strictEqual(parsed.searchParams.get('state'), stateNonce, 'dverseClient preserves state in dtunes://auth');
    }

    // 3. auth.html desktop handoff
    {
      const html = fs.readFileSync(path.join(__dirname, '../auth.html'), 'utf8');
      const matches = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
      const inline = matches.map((m) => m[1].trim()).filter(Boolean).pop();
      const env = createTestEnvironment();
      for (const id of ['card', 'icon', 'title', 'desc', 'open-app-btn', 'continue-web-btn', 'hint']) {
        env.document.body.appendChild(env.document.getElementById(id));
      }
      const sandbox = env.window;
      sandbox.window = sandbox;
      sandbox.document = env.document;
      sandbox.localStorage = env.localStorage;
      sandbox.sessionStorage = env.sessionStorage;
      sandbox.sessionStorage.setItem('dverse_oauth_state', stateNonce);
      sandbox.navigator = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
      sandbox.URLSearchParams = URLSearchParams;
      sandbox.TextEncoder = TextEncoder;
      sandbox.btoa = btoa;
      sandbox.fetch = async () => ({ ok: true });
      sandbox.setTimeout = (fn) => { fn(); return 0; };
      sandbox.console = console;
      sandbox.location = {
        origin: 'https://tunes.d-verse.in',
        pathname: '/auth.html',
        search: `?desktop_auth=1&code=pkce_3&state=${stateNonce}`,
        hash: '',
        href: `https://tunes.d-verse.in/auth.html?desktop_auth=1&code=pkce_3&state=${stateNonce}`,
        replace: (u) => { sandbox.location.href = u; }
      };
      sandbox.history = { replaceState: () => {} };
      sandbox.supabase = {
        createClient: () => ({
          auth: {
            exchangeCodeForSession: async () => ({
              data: {
                session: {
                  access_token: 'at_3',
                  refresh_token: 'rt_3',
                  expires_in: 3600,
                  token_type: 'bearer',
                  user: { id: 'u3', email: 'u3@d-verse.in' }
                }
              },
              error: null
            })
          }
        })
      };
      vm.runInNewContext(inline, sandbox);
      await new Promise((r) => setTimeout(r, 20));
      const openBtn = env.document.getElementById('open-app-btn');
      const parsed = new URL(openBtn.href);
      assert.strictEqual(parsed.protocol, 'dtunes:');
      assert.strictEqual(parsed.hostname, 'auth');
      assert.strictEqual(parsed.searchParams.get('state'), stateNonce, 'auth.html preserves state in dtunes://auth query');
    }
  });
});
