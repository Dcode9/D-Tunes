'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const url = require('node:url');

function loadMainWithElectronShim({ isOnline = true, fetchImpl = null } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-sec-test-'));
  const ipcHandlers = new Map();
  const ipcListeners = new Map();
  const webContentsEvents = new EventEmitter();
  const appEvents = new EventEmitter();
  const calls = {
    browserWindowOptions: null,
    loadURL: [],
    loadFile: [],
    openExternal: [],
    netFetch: [],
    clearStorageData: [],
    protocolHandled: [],
    volumeSet: [],
  };

  let windowOpenHandler = null;
  let readyResolve;
  const readyPromise = new Promise((resolve) => {
    readyResolve = resolve;
  });

  const mockSession = {
    setUserAgent: () => {},
    webRequest: {
      onBeforeRequest: () => {},
    },
    clearStorageData: async (opts) => {
      calls.clearStorageData.push(opts);
    },
    clearCache: async () => {},
    clearAuthCache: async () => {},
  };

  class MockBrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      calls.browserWindowOptions = options;
      this._destroyed = false;
      this._maximized = false;
      this.webContents = Object.assign(webContentsEvents, {
        isLoading: () => false,
        send: () => {},
        reload: () => {},
        executeJavaScript: async () => {},
        setWindowOpenHandler: (fn) => {
          windowOpenHandler = fn;
        },
      });
    }
    loadURL(target) {
      calls.loadURL.push(target);
    }
    loadFile(target) {
      calls.loadFile.push(target);
    }
    isDestroyed() {
      return this._destroyed;
    }
    isMinimized() {
      return false;
    }
    isMaximized() {
      return this._maximized;
    }
    minimize() {}
    maximize() {
      this._maximized = true;
    }
    unmaximize() {
      this._maximized = false;
    }
    close() {}
    restore() {}
    show() {}
    focus() {}
    setAlwaysOnTop() {}
    setProgressBar() {}
    setThumbarButtons() {}
  }

  const electronMock = {
    app: Object.assign(appEvents, {
      userAgentFallback: '',
      setName: () => {},
      setAppUserModelId: () => {},
      setAsDefaultProtocolClient: () => true,
      isDefaultProtocolClient: () => true,
      requestSingleInstanceLock: () => true,
      quit: () => {},
      commandLine: { appendSwitch: () => {} },
      getPath: () => userDataDir,
      whenReady: () => readyPromise,
    }),
    BrowserWindow: Object.assign(MockBrowserWindow, {
      getAllWindows: () => [],
    }),
    ipcMain: {
      handle: (channel, fn) => {
        ipcHandlers.set(channel, fn);
      },
      on: (channel, fn) => {
        ipcListeners.set(channel, fn);
      },
    },
    shell: {
      openExternal: async (target) => {
        calls.openExternal.push(target);
      },
    },
    globalShortcut: {
      unregisterAll: () => {},
    },
    Menu: {
      setApplicationMenu: () => {},
      buildFromTemplate: () => ({ popup: () => {} }),
    },
    session: {
      fromPartition: () => mockSession,
    },
    protocol: {
      registerSchemesAsPrivileged: () => {},
      handle: (scheme, fn) => {
        calls.protocolHandled.push({ scheme, fn });
      },
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
    },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => true }),
    },
    net: {
      isOnline: () => isOnline,
      fetch: async (target, init) => {
        calls.netFetch.push({ url: target, init });
        if (fetchImpl) return fetchImpl(target, init);
        return {
          ok: true,
          status: 200,
          url: target,
          headers: { get: () => null },
          text: async () => '<html>__NEXT_DATA__</html>',
          arrayBuffer: async () => new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]).buffer,
        };
      },
    },
  };

  const winVolumeMock = Object.assign(new EventEmitter(), {
    setVolume: (v) => calls.volumeSet.push(v),
    getVolume: async () => 0.5,
    dispose: () => {},
  });

  const mainPath = require.resolve('../main.js');
  const winVolumePath = require.resolve('../winVolume.js');
  delete require.cache[mainPath];

  const origLoad = Module._load;
  const origCreateServer = require('http').createServer;
  const httpMod = require('http');

  httpMod.createServer = () => ({
    listen: () => {},
    on: () => {},
    close: () => {},
  });

  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronMock;
    if (parent && parent.filename === mainPath && request === './winVolume') return winVolumeMock;
    if (request === winVolumePath) return winVolumeMock;
    return origLoad.apply(this, arguments);
  };

  let mainExports;
  try {
    mainExports = require(mainPath);
    readyResolve();
  } finally {
    Module._load = origLoad;
  }

  return readyPromise
    .then(() => new Promise((r) => setImmediate(r)))
    .then(() => {
      return {
        mainExports,
        ipcHandlers,
        ipcListeners,
        webContentsEvents,
        windowOpenHandler,
        calls,
        cleanup: () => {
          if (mainExports && typeof mainExports.stopAuthLoopbackServer === 'function') {
            mainExports.stopAuthLoopbackServer();
          }
          httpMod.createServer = origCreateServer;
          delete require.cache[mainPath];
          fs.rmSync(userDataDir, { recursive: true, force: true });
        },
      };
    });
}

describe('Electron main.js origin, navigation, and URL allowlist enforcement', () => {
  test('BrowserWindow enables webSecurity and preserves dtunes-media protocol', async () => {
    const harness = await loadMainWithElectronShim({ isOnline: true });
    try {
      assert.ok(harness.calls.browserWindowOptions, 'BrowserWindow should be instantiated');
      assert.equal(harness.calls.browserWindowOptions.webPreferences.webSecurity, true);
      assert.notEqual(harness.calls.browserWindowOptions.webPreferences.webSecurity, false);
      assert.equal(harness.calls.browserWindowOptions.webPreferences.contextIsolation, true);
      assert.equal(harness.calls.browserWindowOptions.webPreferences.nodeIntegration, false);
      assert.ok(
        harness.calls.protocolHandled.some((p) => p.scheme === 'dtunes-media'),
        'dtunes-media protocol handler should remain registered'
      );
      assert.deepEqual(harness.calls.loadURL, ['https://tunes.d-verse.in']);
    } finally {
      harness.cleanup();
    }
  });

  test('Offline cold boot loads bundled local index.html', async () => {
    const harness = await loadMainWithElectronShim({ isOnline: false });
    try {
      assert.equal(harness.calls.loadFile.length, 1);
      assert.equal(path.resolve(harness.calls.loadFile[0]), path.resolve(__dirname, '..', 'index.html'));
    } finally {
      harness.cleanup();
    }
  });

  test('setWindowOpenHandler blocks substring spoofing and non-HTTP(S) schemes while allowing trusted origins and valid HTTP(S)', async () => {
    const harness = await loadMainWithElectronShim();
    try {
      harness.calls.loadURL.length = 0;
      harness.calls.openExternal.length = 0;

      // Substring spoof must NOT load in mainWindow
      const spoofRes = harness.windowOpenHandler({ url: 'https://example.invalid/?d-verse.in' });
      assert.deepEqual(spoofRes, { action: 'deny' });
      assert.equal(harness.calls.loadURL.length, 0);
      assert.deepEqual(harness.calls.openExternal, ['https://example.invalid/?d-verse.in']);

      // Non-HTTP(S) schemes must NOT call loadURL or shell.openExternal
      harness.calls.openExternal.length = 0;
      for (const badUrl of [
        'custom-scheme://inert-marker-popup',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'ms-msdt:/id',
        'not-a-valid-url',
      ]) {
        const res = harness.windowOpenHandler({ url: badUrl });
        assert.deepEqual(res, { action: 'deny' });
      }
      assert.equal(harness.calls.loadURL.length, 0);
      assert.equal(harness.calls.openExternal.length, 0);

      // Trusted origins load in mainWindow
      harness.windowOpenHandler({ url: 'https://tunes.d-verse.in/library' });
      harness.windowOpenHandler({ url: 'https://d-verse.in/account' });
      assert.deepEqual(harness.calls.loadURL, [
        'https://tunes.d-verse.in/library',
        'https://d-verse.in/account',
      ]);
      assert.equal(harness.calls.openExternal.length, 0);

      // Google OAuth URLs open externally with loopback redirect
      harness.windowOpenHandler({
        url: 'https://gmwieijbrrztukqpfwkg.supabase.co/auth/v1/authorize?provider=google&redirect_to=https://tunes.d-verse.in',
      });
      assert.equal(harness.calls.openExternal.length, 1);
      assert.match(harness.calls.openExternal[0], /^https:\/\/gmwieijbrrztukqpfwkg\.supabase\.co\/auth\/v1\/authorize/);
      assert.match(harness.calls.openExternal[0], /127\.0\.0\.1%3A49200%2Fcallback/);
    } finally {
      harness.cleanup();
    }
  });

  test('will-navigate and will-redirect block untrusted origins and allow trusted app origins + local index.html', async () => {
    const harness = await loadMainWithElectronShim();
    try {
      const localIndexUrl = url.pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href;

      for (const eventName of ['will-navigate', 'will-redirect']) {
        // Untrusted URLs must call preventDefault()
        for (const untrusted of [
          'https://example.invalid/untrusted',
          'https://example.invalid/?d-verse.in',
          'https://tunes.d-verse.in.evil.com/',
          'http://tunes.d-verse.in/',
          'file:///etc/passwd',
          'custom-scheme://evil',
        ]) {
          let prevented = false;
          const ev = { preventDefault: () => { prevented = true; } };
          harness.webContentsEvents.emit(eventName, ev, untrusted);
          assert.equal(prevented, true, `${eventName} must block ${untrusted}`);
        }

        // Trusted origins must NOT call preventDefault()
        for (const trusted of [
          'https://tunes.d-verse.in/',
          'https://d-verse.in/profile',
          localIndexUrl,
        ]) {
          let prevented = false;
          const ev = { preventDefault: () => { prevented = true; } };
          harness.webContentsEvents.emit(eventName, ev, trusted);
          assert.equal(prevented, false, `${eventName} must allow ${trusted}`);
        }

        // Google OAuth navigation is prevented in-window and routed to system browser
        harness.calls.openExternal.length = 0;
        let oauthPrevented = false;
        harness.webContentsEvents.emit(
          eventName,
          { preventDefault: () => { oauthPrevented = true; } },
          'https://accounts.google.com/o/oauth2/v2/auth?client_id=123'
        );
        assert.equal(oauthPrevented, true);
        assert.equal(harness.calls.openExternal.length, 1);
      }
    } finally {
      harness.cleanup();
    }
  });

  test('IPC handlers reject untrusted senderFrame origins and disallowed URLs (acceptance verification)', async () => {
    const harness = await loadMainWithElectronShim();
    try {
      const untrustedEvent = { senderFrame: { url: 'https://example.invalid/untrusted' } };
      const trustedEvent = { senderFrame: { url: 'https://tunes.d-verse.in/' } };
      const localIndexEvent = {
        senderFrame: { url: url.pathToFileURL(path.resolve(__dirname, '..', 'index.html')).href },
      };

      // 1. Untrusted senderFrame rejected across all sensitive handlers
      const resOpenUntrusted = await harness.ipcHandlers.get('app-open-external-url')(
        untrustedEvent,
        'custom-scheme://inert-marker-open-external'
      );
      assert.equal(resOpenUntrusted.ok, false);

      const resOpenHttpsUntrusted = await harness.ipcHandlers.get('app-open-external-url')(
        untrustedEvent,
        'https://example.com'
      );
      assert.equal(resOpenHttpsUntrusted.ok, false);

      const resGoogleUntrusted = await harness.ipcHandlers.get('app-start-google-login')(
        untrustedEvent,
        'custom-scheme://inert-marker-google-login'
      );
      assert.equal(resGoogleUntrusted.ok, false);

      const resSpotifyUntrusted = await harness.ipcHandlers.get('fetch-spotify-embed')(
        untrustedEvent,
        'http://127.0.0.1:1/inert-ssrf-marker'
      );
      assert.equal(resSpotifyUntrusted.ok, false);

      const resDownloadUntrusted = await harness.ipcHandlers.get('download-track')(
        untrustedEvent,
        { id: 'inert-test', url: 'http://127.0.0.1:1/inert-download-marker' }
      );
      assert.equal(resDownloadUntrusted.success, false);

      // Also verify ipcMain.on handlers reject untrusted senderFrame
      harness.ipcListeners.get('system-volume-set')(untrustedEvent, 0.9);
      await harness.ipcListeners.get('app-clear-storage-and-logout')(untrustedEvent);
      assert.equal(harness.calls.volumeSet.length, 0);
      assert.equal(harness.calls.clearStorageData.length, 0);
      assert.equal(harness.calls.openExternal.length, 0);
      assert.equal(harness.calls.netFetch.length, 0);

      // 2. Trusted senderFrame with disallowed URLs is still rejected
      assert.equal(
        (await harness.ipcHandlers.get('app-open-external-url')(trustedEvent, 'custom-scheme://bad')).ok,
        false
      );
      assert.equal(
        (await harness.ipcHandlers.get('app-open-external-url')(trustedEvent, 'file:///etc/passwd')).ok,
        false
      );
      assert.equal(
        (await harness.ipcHandlers.get('app-start-google-login')(trustedEvent, 'custom-scheme://bad')).ok,
        false
      );
      assert.equal(
        (await harness.ipcHandlers.get('app-start-google-login')(trustedEvent, 'https://evil.example.com/auth')).ok,
        false
      );
      assert.equal(
        (await harness.ipcHandlers.get('app-start-google-login')(trustedEvent, 'http://accounts.google.com/')).ok,
        false
      );

      for (const badSpotify of [
        'http://127.0.0.1:1/embed/playlist/123',
        'https://open.spotify.com/playlist/123',
        'https://open.spotify.com/embed/../api/secret',
        'https://evil.com/embed/playlist/123',
        'http://open.spotify.com/embed/playlist/123',
      ]) {
        const res = await harness.ipcHandlers.get('fetch-spotify-embed')(trustedEvent, badSpotify);
        assert.equal(res.ok, false, `fetch-spotify-embed must reject ${badSpotify}`);
      }

      for (const badMedia of [
        'http://127.0.0.1:1/track.mp4',
        'https://127.0.0.1/track.mp4',
        'https://[::1]/track.mp4',
        'https://169.254.169.254/latest/meta-data/',
        'https://10.0.0.1/track.mp4',
        'https://192.168.1.1/track.mp4',
        'https://localhost/track.mp4',
        'http://aac.saavncdn.com/123/track.mp4',
        'https://evil.example.com/track.mp4',
        'https://saavncdn.com.evil.com/track.mp4',
      ]) {
        const res = await harness.ipcHandlers.get('download-track')(trustedEvent, {
          id: 't1',
          url: badMedia,
        });
        assert.equal(res.success, false, `download-track must reject ${badMedia}`);
      }

      assert.equal(harness.calls.openExternal.length, 0);
      assert.equal(harness.calls.netFetch.length, 0);

      // 3. Trusted senderFrame (remote and local index.html) with valid allowlisted URLs succeeds
      assert.equal(
        (await harness.ipcHandlers.get('app-open-external-url')(trustedEvent, 'https://example.com/docs')).ok,
        true
      );
      assert.equal(
        (await harness.ipcHandlers.get('app-start-google-login')(trustedEvent)).ok,
        true
      );
      assert.equal(
        (await harness.ipcHandlers.get('app-start-google-login')(
          localIndexEvent,
          'https://gmwieijbrrztukqpfwkg.supabase.co/auth/v1/authorize?provider=google'
        )).ok,
        true
      );
      assert.equal(harness.calls.openExternal.length, 3);

      const spotifyOk = await harness.ipcHandlers.get('fetch-spotify-embed')(
        trustedEvent,
        'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M'
      );
      assert.equal(spotifyOk.ok, true);
      assert.equal(harness.calls.netFetch.length, 1);

      const dlOk = await harness.ipcHandlers.get('download-track')(trustedEvent, {
        id: 'track-1',
        name: 'Test Track',
        url: 'https://aac.saavncdn.com/123/test_320.mp4',
        img: 'http://127.0.0.1:8080/ssrf-art.jpg',
      });
      assert.equal(dlOk.success, true);
      // Only the allowlisted audio URL should be fetched; the loopback artwork URL must be skipped
      assert.equal(harness.calls.netFetch.length, 2);
      assert.equal(harness.calls.netFetch[1].url, 'https://aac.saavncdn.com/123/test_320.mp4');

      // Download with allowlisted artwork fetches both audio and artwork
      const dlWithArt = await harness.ipcHandlers.get('download-track')(trustedEvent, {
        id: 'track-2',
        name: 'Test Track 2',
        url: 'https://aac.saavncdn.com/123/test2_320.mp4',
        img: 'https://c.saavncdn.com/123/art-500x500.jpg',
      });
      assert.equal(dlWithArt.success, true);
      assert.equal(harness.calls.netFetch.length, 4);
      assert.equal(harness.calls.netFetch[3].url, 'https://c.saavncdn.com/123/art-500x500.jpg');
    } finally {
      harness.cleanup();
    }
  });

  test('download-track blocks SSRF via HTTP redirect to loopback/disallowed host', async () => {
    const harness = await loadMainWithElectronShim({
      fetchImpl: async (target) => ({
        ok: false,
        status: 302,
        url: target,
        headers: { get: (k) => (k.toLowerCase() === 'location' ? 'http://127.0.0.1:8080/internal' : null) },
      }),
    });
    try {
      const trustedEvent = { senderFrame: { url: 'https://tunes.d-verse.in/' } };
      const res = await harness.ipcHandlers.get('download-track')(trustedEvent, {
        id: 'redir-test',
        url: 'https://aac.saavncdn.com/123/redir.mp4',
      });
      assert.equal(res.success, false);
      assert.equal(harness.calls.netFetch.length, 1);
    } finally {
      harness.cleanup();
    }
  });
});
