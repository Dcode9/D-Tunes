const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

test('main.js: always boots TARGET_URL first, uses inline error fallback, preserves SW on sign-out, and recovers web origin', () => {
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

  // Requirement 1: no upfront !net.isOnline() shortcut before loadURL(TARGET_URL)
  assert.doesNotMatch(mainJs, /if\s*\(!net\.isOnline\(\)\s*&&\s*fs\.existsSync\(localIndexPath\)\)/);
  assert.match(mainJs, /mainWindow\.loadURL\(TARGET_URL\)/);

  // Requirement 2: did-fail-load falls back to localIndexPath, no nonexistent error.html, inline data-URI fallback
  assert.doesNotMatch(mainJs, /error\.html/);
  assert.match(mainJs, /data:text\/html;charset=utf-8,/);
  assert.match(mainJs, /did-fail-load[\s\S]*?if\s*\(isMainFrame === false\) return;/);
  assert.match(mainJs, /did-fail-load[\s\S]*?mainWindow\.loadFile\(localIndexPath\)/);

  // Requirement 6: Reload and network poll recover web origin when on file://
  assert.match(mainJs, /function isWindowOnFileOrigin\(\)/);
  assert.match(mainJs, /function recoverWebOrigin\(\)/);
  assert.match(mainJs, /label:\s*'Reload Page'[\s\S]*?recoverWebOrigin\(\)/);
  assert.match(mainJs, /network-status-changed[\s\S]*?isWindowOnFileOrigin\(\)[\s\S]*?recoverWebOrigin\(\)/);
  assert.match(mainJs, /ipcMain\.on\('app-recover-web-origin'/);

  // Constraint 1: persist:dtunes_main and sign-out retains service workers & cache storage
  assert.match(mainJs, /session\.fromPartition\('persist:dtunes_main'\)/);
  assert.match(mainJs, /storages:\s*\['cookies',\s*'localstorage',\s*'indexdb',\s*'websql'\]/);
});

test('build_exe.js: builds web bundles, outputs to dist_exe/, preserves dist/, and includes dist/ in ASAR', () => {
  const buildExeJs = fs.readFileSync(path.join(ROOT, 'build_exe.js'), 'utf8');

  assert.match(buildExeJs, /execSync\(['"]npm run build:web['"]/);
  assert.match(buildExeJs, /path\.join\(__dirname,\s*'dist_exe'\)/);
  assert.doesNotMatch(buildExeJs, /path\.join\(__dirname,\s*'dist'\)/);

  // Extract ignore regex and verify dist/ bundles are NOT ignored while dist_exe/ IS ignored
  const regexMatch = buildExeJs.match(/ignore:\s*\[\s*(\/(?:\\\/|[^/\n])+\/)/);
  assert.ok(regexMatch, 'build_exe.js must define an ignore regex');
  const ignoreRe = new RegExp(regexMatch[1].slice(1, -1));

  assert.equal(ignoreRe.test('/dist/app.min.css'), false, 'dist/app.min.css must be packaged');
  assert.equal(ignoreRe.test('/dist/glass-ios.min.css'), false, 'dist/glass-ios.min.css must be packaged');
  assert.equal(ignoreRe.test('/dist/app.min.js'), false, 'dist/app.min.js must be packaged');
  assert.equal(ignoreRe.test('/dist_exe'), true, 'dist_exe must be ignored');
  assert.equal(ignoreRe.test('/dist_exe/D-Tunes-win32-x64'), true, 'dist_exe contents must be ignored');
  assert.equal(ignoreRe.test('/tests'), true, 'tests must be ignored');
});

test('build_store_package.js: builds web bundles, includes dist/**/*, and omits nonexistent error.html', () => {
  const buildStoreJs = fs.readFileSync(path.join(ROOT, 'build_store_package.js'), 'utf8');

  assert.match(buildStoreJs, /execSync\(['"]npm run build:web['"]/);
  assert.match(buildStoreJs, /'dist\/\*\*\/\*'/);
  assert.doesNotMatch(buildStoreJs, /error\.html/);
});

test('Assets: mezzotint-grain.png uses relative paths in index.html, src/css/styles.css, and compiled dist/app.min.css', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const stylesCss = fs.readFileSync(path.join(ROOT, 'src', 'css', 'styles.css'), 'utf8');
  const appMinCss = fs.readFileSync(path.join(ROOT, 'dist', 'app.min.css'), 'utf8');

  assert.doesNotMatch(indexHtml, /href="\/assets\/mezzotint-grain\.png/);
  assert.match(indexHtml, /href="assets\/mezzotint-grain\.png\?v=1\.5\.2"/);

  assert.doesNotMatch(stylesCss, /url\(["']?\/assets\/mezzotint-grain\.png/);
  assert.match(stylesCss, /url\(["']\.\.\/assets\/mezzotint-grain\.png\?v=1\.8\.1["']\)/);

  assert.doesNotMatch(appMinCss, /url\(["']?\/assets\/mezzotint-grain\.png/);
  assert.match(appMinCss, /\.\.\/assets\/mezzotint-grain\.png/);
});

test('desktop.js: reconnect on file:// notifies user and transitions back to https://tunes.d-verse.in', async () => {
  const desktopJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');

  const listeners = new Map();
  let networkStatusCb = null;
  const toasts = [];
  let recoverCalls = 0;
  let replacedUrl = null;
  const scheduledTimers = [];

  const mockWindow = {
    electronAPI: {
      isDesktopApp: true,
      checkNetwork: async () => true,
      listOfflineTracks: async () => [],
      getSystemVolume: async () => -1,
      onNetworkStatusChanged: (cb) => { networkStatusCb = cb; },
      onSystemVolumeChanged: () => {},
      recoverWebOrigin: () => { recoverCalls += 1; }
    },
    ui: {
      showToast: (msg, type) => toasts.push({ msg, type })
    },
    addEventListener: (evt, fn) => {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    dispatchEvent: () => true,
    CustomEvent: class CustomEvent {
      constructor(type, opts) { this.type = type; this.detail = opts && opts.detail; }
    }
  };

  const context = vm.createContext({
    window: mockWindow,
    ui: mockWindow.ui,
    document: {
      readyState: 'complete',
      getElementById: () => null,
      addEventListener: () => {}
    },
    navigator: { onLine: true },
    location: {
      protocol: 'file:',
      hostname: '',
      replace: (url) => { replacedUrl = url; }
    },
    fetch: async () => ({ ok: true, type: 'basic' }),
    CustomEvent: mockWindow.CustomEvent,
    AbortController,
    setTimeout: (fn, ms) => {
      scheduledTimers.push({ fn, ms });
      return scheduledTimers.length;
    },
    clearTimeout: () => {},
    console
  });

  vm.runInContext(desktopJs, context, { filename: 'desktop.js' });

  assert.equal(typeof networkStatusCb, 'function', 'onNetworkStatusChanged callback must be registered');
  await networkStatusCb(true);

  assert.ok(
    toasts.some((t) => /reconnecting/i.test(t.msg) && t.type === 'success'),
    'User must be notified with a toast before transitioning back to web origin'
  );
  assert.equal(recoverCalls, 0, 'Navigation should wait briefly so toast is visible');

  // Flush the scheduled origin recovery timer
  const recoveryTimer = scheduledTimers.find((t) => t.ms === 600);
  assert.ok(recoveryTimer, 'Origin recovery timer must be scheduled');
  recoveryTimer.fn();
  assert.equal(recoverCalls, 1, 'api.recoverWebOrigin must be invoked to navigate to https://tunes.d-verse.in');
  assert.equal(replacedUrl, null);
});

test('sw.js: short-circuits offline navigation requests immediately without waiting for NETWORK_TIMEOUT_MS', async () => {
  const swSource = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const cachedShell = new Response('<html>cached shell</html>', { status: 200 });
  let fetchCalled = false;
  let fetchHandler = null;

  const self = {
    location: { origin: 'https://tunes.d-verse.in' },
    addEventListener: (type, handler) => {
      if (type === 'fetch') fetchHandler = handler;
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [] }
  };

  const context = vm.createContext({
    self,
    navigator: { onLine: false },
    caches: {
      open: async () => ({
        match: async (key) => (key === '/index.html' || key === '/' ? cachedShell : null),
        put: async () => {}
      })
    },
    fetch: () => {
      fetchCalled = true;
      return new Promise(() => {}); // Never resolves
    },
    Response,
    Request,
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    console
  });

  vm.runInContext(swSource, context, { filename: 'sw.js' });

  const start = Date.now();
  const request = {
    method: 'GET',
    url: 'https://tunes.d-verse.in/',
    mode: 'navigate',
    destination: 'document'
  };
  let responsePromise = null;
  fetchHandler({ request, respondWith: (p) => { responsePromise = p; } });
  const response = await responsePromise;
  const elapsed = Date.now() - start;

  assert.equal(await response.text(), '<html>cached shell</html>');
  assert.equal(fetchCalled, false, 'Offline navigation must short-circuit before calling fetch()');
  assert.ok(elapsed < 500, `Offline navigation must resolve immediately (took ${elapsed}ms)`);
});
