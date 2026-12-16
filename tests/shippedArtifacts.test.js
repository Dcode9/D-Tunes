const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const BUILD_WEB_PATH = path.join(ROOT, 'scripts', 'build-web.mjs');
const DIST_APP_JS_PATH = path.join(ROOT, 'dist', 'app.min.js');
const SRC_JS_DIR = path.join(ROOT, 'src', 'js');

// Standalone entrypoints loaded directly by dedicated HTML pages (e.g. wrapped/index.html)
const STANDALONE_ENTRYPOINT_ALLOWLIST = new Set([
  'src/js/wrapped.js',
  'src/js/wrappedEngine.js',
]);

function extractJsOrderFromBuildScript() {
  const source = fs.readFileSync(BUILD_WEB_PATH, 'utf8');
  const match = source.match(/const\s+jsOrder\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(match, 'scripts/build-web.mjs must define a jsOrder array');
  const entries = [];
  const literalRe = /['"]([^'"]+)['"]/g;
  let m;
  while ((m = literalRe.exec(match[1])) !== null) {
    entries.push(m[1]);
  }
  return entries;
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => { map.clear(); },
    key: (i) => Array.from(map.keys())[i] || null,
    get length() { return map.size; },
  };
}

function createStubElement(tagName = 'div', id = '') {
  const classes = new Set();
  const attrs = new Map();
  const children = [];
  const styleProps = {};
  const style = new Proxy(styleProps, {
    get(target, prop) {
      if (prop === 'setProperty') return (k, v) => { target[k] = String(v); };
      if (prop === 'getPropertyValue') return (k) => target[k] || '';
      if (prop === 'removeProperty') return (k) => { delete target[k]; };
      return target[prop] ?? '';
    },
    set(target, prop, value) {
      target[prop] = String(value);
      return true;
    },
  });

  const el = {
    tagName: String(tagName).toUpperCase(),
    id,
    className: '',
    textContent: '',
    innerText: '',
    innerHTML: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    src: '',
    href: '',
    dataset: {},
    style,
    children,
    childNodes: children,
    parentNode: null,
    parentElement: null,
    offsetWidth: 1024,
    offsetHeight: 768,
    clientWidth: 1024,
    clientHeight: 768,
    scrollWidth: 1024,
    scrollHeight: 768,
    scrollLeft: 0,
    scrollTop: 0,
    classList: {
      add: (...names) => names.forEach((n) => String(n).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c))),
      remove: (...names) => names.forEach((n) => String(n).split(/\s+/).filter(Boolean).forEach((c) => classes.delete(c))),
      toggle: (name, force) => {
        if (typeof force === 'boolean') {
          if (force) classes.add(name);
          else classes.delete(name);
          return force;
        }
        if (classes.has(name)) { classes.delete(name); return false; }
        classes.add(name);
        return true;
      },
      contains: (name) => classes.has(name),
    },
    setAttribute: (k, v) => attrs.set(String(k), String(v)),
    getAttribute: (k) => (attrs.has(String(k)) ? attrs.get(String(k)) : null),
    removeAttribute: (k) => attrs.delete(String(k)),
    hasAttribute: (k) => attrs.has(String(k)),
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    appendChild: (child) => {
      if (child) {
        child.parentNode = el;
        child.parentElement = el;
        children.push(child);
      }
      return child;
    },
    removeChild: (child) => {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      return child;
    },
    insertBefore: (child) => {
      if (child) {
        child.parentNode = el;
        child.parentElement = el;
        children.unshift(child);
      }
      return child;
    },
    remove: () => {},
    focus: () => {},
    blur: () => {},
    click: () => {},
    scrollIntoView: () => {},
    scrollTo: () => {},
    closest: () => null,
    matches: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementsByTagName: () => [],
    getElementsByClassName: () => [],
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100 }),
    getContext: () => ({
      clearRect: () => {},
      fillRect: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      fill: () => {},
      arc: () => {},
      rect: () => {},
      clip: () => {},
      save: () => {},
      restore: () => {},
      scale: () => {},
      translate: () => {},
      rotate: () => {},
      setTransform: () => {},
      fillText: () => {},
      measureText: () => ({ width: 0 }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      drawImage: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(16) }),
    }),
  };
  return el;
}

function createBundleSandbox({ userAgent, platform } = {}) {
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  const docEl = createStubElement('html');
  const head = createStubElement('head');
  const body = createStubElement('body');
  const elementsById = new Map();

  const audioEl = createStubElement('audio', 'audio-el');
  audioEl.paused = true;
  audioEl.volume = 1;
  audioEl.currentTime = 0;
  audioEl.duration = 0;
  audioEl.play = () => Promise.resolve();
  audioEl.pause = () => {};
  audioEl.load = () => {};
  elementsById.set('audio-el', audioEl);
  elementsById.set('visualizer-canvas', createStubElement('canvas', 'visualizer-canvas'));

  const document = {
    documentElement: docEl,
    head,
    body,
    hidden: false,
    visibilityState: 'visible',
    readyState: 'complete',
    title: "D'Tunes",
    cookie: '',
    activeElement: body,
    createElement: (tag) => createStubElement(tag),
    createElementNS: (_ns, tag) => createStubElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text || '') }),
    createDocumentFragment: () => createStubElement('fragment'),
    getElementById: (id) => {
      if (!id) return null;
      if (!elementsById.has(id)) {
        elementsById.set(id, createStubElement('div', id));
      }
      return elementsById.get(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementsByTagName: () => [],
    getElementsByClassName: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };

  const navigator = {
    userAgent: userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    platform: platform || 'Win32',
    onLine: true,
    maxTouchPoints: 0,
    language: 'en-US',
    languages: ['en-US'],
    vibrate: () => false,
    mediaSession: {
      metadata: null,
      playbackState: 'none',
      setActionHandler: () => {},
      setPositionState: () => {},
    },
    serviceWorker: {
      register: () => Promise.resolve({}),
      addEventListener: () => {},
    },
  };

  const location = {
    href: 'https://tunes.d-verse.in/',
    origin: 'https://tunes.d-verse.in',
    protocol: 'https:',
    host: 'tunes.d-verse.in',
    hostname: 'tunes.d-verse.in',
    pathname: '/',
    search: '',
    hash: '',
    assign: () => {},
    replace: () => {},
    reload: () => {},
  };

  class StubObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  class StubEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
    }
    preventDefault() {}
    stopPropagation() {}
  }

  class StubAudioContext {
    constructor() {
      this.state = 'suspended';
      this.destination = {};
    }
    resume() { return Promise.resolve(); }
    createMediaElementSource() { return { connect: () => {} }; }
    createAnalyser() {
      return {
        fftSize: 256,
        frequencyBinCount: 128,
        connect: () => {},
        getByteFrequencyData: () => {},
      };
    }
    createBiquadFilter() {
      return { type: 'peaking', frequency: { value: 0 }, Q: { value: 1 }, gain: { value: 0 }, connect: () => {} };
    }
    createGain() {
      return { gain: { value: 1, setValueAtTime: () => {}, linearRampToValueAtTime: () => {} }, connect: () => {} };
    }
  }

  let nextTimerId = 1;
  const sandbox = {
    document,
    navigator,
    location,
    localStorage,
    sessionStorage,
    history: {
      state: null,
      replaceState: () => {},
      pushState: () => {},
      back: () => {},
    },
    screen: { width: 1920, height: 1080 },
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    visualViewport: {
      width: 1280,
      height: 800,
      offsetTop: 0,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    open: () => null,
    scrollTo: () => {},
    alert: () => {},
    confirm: () => false,
    prompt: () => null,
    setTimeout: () => nextTimerId++,
    clearTimeout: () => {},
    setInterval: () => nextTimerId++,
    clearInterval: () => {},
    requestAnimationFrame: () => nextTimerId++,
    cancelAnimationFrame: () => {},
    fetch: () => Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: [] }),
      text: async () => '',
    }),
    Audio: function Audio() { return audioEl; },
    AudioContext: StubAudioContext,
    webkitAudioContext: StubAudioContext,
    MutationObserver: StubObserver,
    ResizeObserver: StubObserver,
    IntersectionObserver: StubObserver,
    Event: StubEvent,
    CustomEvent: StubEvent,
    HTMLElement: function HTMLElement() {},
    Element: function Element() {},
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    CSS: { supports: () => true },
    performance: { now: () => Date.now() },
    crypto: globalThis.crypto,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    Blob,
    Headers,
    Request,
    Response,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
  };

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  return sandbox;
}

function invokeServerlessHandler(handler, { method = 'GET', url = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = { host: 'tunes.d-verse.in', ...headers };
    req.resume = () => {};

    const responseHeaders = {};
    let statusCode = 200;
    const chunks = [];
    let ended = false;

    const res = {
      get statusCode() { return statusCode; },
      set statusCode(code) { statusCode = code; },
      setHeader(key, value) {
        responseHeaders[String(key).toLowerCase()] = value;
      },
      getHeader(key) {
        return responseHeaders[String(key).toLowerCase()];
      },
      writeHead(code, statusMessage, hdrs) {
        statusCode = code;
        const headerObj = (statusMessage && typeof statusMessage === 'object') ? statusMessage : hdrs;
        if (headerObj) {
          for (const [k, v] of Object.entries(headerObj)) {
            responseHeaders[String(k).toLowerCase()] = v;
          }
        }
        return res;
      },
      write(chunk) {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
      },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        if (!ended) {
          ended = true;
          resolve({
            statusCode,
            headers: responseHeaders,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        }
      },
    };

    Promise.resolve(handler(req, res))
      .then(() => {
        if (!ended) {
          ended = true;
          resolve({
            statusCode,
            headers: responseHeaders,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        }
      })
      .catch(reject);

    process.nextTick(() => {
      if (body !== null && body !== undefined) {
        const serialized = typeof body === 'string' ? body : JSON.stringify(body);
        req.emit('data', Buffer.from(serialized, 'utf8'));
      }
      req.emit('end');
    });
  });
}

test('Shipped Artifacts: scripts/build-web.mjs manifest covers every src/js/*.js file', () => {
  const jsOrder = extractJsOrderFromBuildScript();
  const jsOrderSet = new Set(jsOrder);

  // Every entry listed in jsOrder must exist on disk
  for (const rel of jsOrder) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `scripts/build-web.mjs references missing file: ${rel}`);
  }

  // Every file in src/js/ must be bundled or explicitly allowlisted as standalone
  const srcJsFiles = fs
    .readdirSync(SRC_JS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => `src/js/${entry.name}`)
    .sort();

  const missingFromManifest = srcJsFiles.filter(
    (rel) => !jsOrderSet.has(rel) && !STANDALONE_ENTRYPOINT_ALLOWLIST.has(rel)
  );

  assert.deepStrictEqual(
    missingFromManifest,
    [],
    `Unbundled src/js files missing from scripts/build-web.mjs jsOrder (or standalone allowlist): ${missingFromManifest.join(', ')}`
  );

  // Built bundle must exist and ship msStoreManager
  assert.ok(fs.existsSync(DIST_APP_JS_PATH), 'dist/app.min.js must exist (run npm run build:web)');
  const bundleSource = fs.readFileSync(DIST_APP_JS_PATH, 'utf8');
  assert.ok(bundleSource.includes('msStoreManager'), 'dist/app.min.js must contain msStoreManager');
  assert.ok(bundleSource.includes('dtunes_ms_store_pref'), 'dist/app.min.js must contain dtunes_ms_store_pref');
});

test('Shipped Artifacts: dist/app.min.js evaluates cleanly in a sandboxed VM and exposes core globals', async () => {
  const bundleSource = fs.readFileSync(DIST_APP_JS_PATH, 'utf8');
  const sandbox = createBundleSandbox();

  vm.createContext(sandbox);
  assert.doesNotThrow(
    () => vm.runInContext(bundleSource, sandbox, { filename: 'dist/app.min.js' }),
    'dist/app.min.js must evaluate cleanly without uncaught runtime errors'
  );

  // Flush any async startup microtasks scheduled during bundle evaluation
  await new Promise((resolve) => setImmediate(resolve));

  // Core global registrations
  assert.ok(sandbox.window.msStoreManager && typeof sandbox.window.msStoreManager === 'object', 'window.msStoreManager must be registered');
  assert.ok(sandbox.window.offlineStore && typeof sandbox.window.offlineStore === 'object', 'window.offlineStore must be registered');
  assert.strictEqual(sandbox.window.msStoreManager.STORAGE_KEY, 'dtunes_ms_store_pref');

  // Behavioral checks on bundled msStoreManager
  assert.strictEqual(sandbox.window.msStoreManager.isWindowsPC(), true, 'Windows desktop UA should be detected as Windows PC');

  // Non-Windows platform check
  sandbox.navigator.userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
  sandbox.navigator.platform = 'MacIntel';
  assert.strictEqual(sandbox.window.msStoreManager.isWindowsPC(), false, 'macOS UA must not be detected as Windows PC');

  // Desktop app suppression check
  sandbox.navigator.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  sandbox.navigator.platform = 'Win32';
  sandbox.window.__IS_DESKTOP_APP__ = true;
  assert.strictEqual(sandbox.window.msStoreManager.isWindowsPC(), false, 'Desktop app must suppress Windows web banner');
  delete sandbox.window.__IS_DESKTOP_APP__;

  // Preference lifecycle check
  assert.strictEqual(sandbox.window.msStoreManager.shouldShowBanner(), true);
  const pref = sandbox.window.msStoreManager.setPreference('later');
  assert.strictEqual(pref.status, 'later');
  assert.strictEqual(sandbox.window.msStoreManager.shouldShowBanner(), false);

  // Core offlineStore API check
  assert.strictEqual(typeof sandbox.window.offlineStore.isMemoryOnly, 'function');
  assert.strictEqual(typeof sandbox.window.offlineStore.supported, 'function');
  assert.strictEqual(typeof sandbox.window.offlineStore.isMemoryOnly(), 'boolean');
});

test('Shipped Artifacts: api/index.js serverless handler enforces CORS, OPTIONS, and cache-control policies', async () => {
  const apiHandler = require('../api/index.js');
  const lyricsService = require('../lib/lyricsService');
  const jsonStore = require('../lib/jsonStore');
  const allowedOrigin = 'https://tunes.d-verse.in';

  // 1. OPTIONS preflight handling for allowed origin
  const optRes = await invokeServerlessHandler(apiHandler, {
    method: 'OPTIONS',
    url: '/api/music/recommendations',
    headers: { origin: allowedOrigin },
  });
  assert.strictEqual(optRes.statusCode, 204);
  assert.strictEqual(optRes.headers['access-control-allow-origin'], allowedOrigin);
  assert.strictEqual(optRes.headers['access-control-allow-methods'], 'GET,POST,HEAD,OPTIONS');
  assert.ok(String(optRes.headers['access-control-allow-headers']).includes('Content-Type'));
  assert.strictEqual(optRes.headers['access-control-max-age'], '86400');
  assert.ok(String(optRes.headers.vary).includes('Origin'));
  assert.strictEqual(optRes.headers['cache-control'], 'no-store, private');

  // 1b. Disallowed origin must not receive access-control-allow-origin
  const disallowedOptRes = await invokeServerlessHandler(apiHandler, {
    method: 'OPTIONS',
    url: '/api/music/recommendations',
    headers: { origin: 'https://untrusted.example' },
  });
  assert.strictEqual(disallowedOptRes.statusCode, 204);
  assert.strictEqual(disallowedOptRes.headers['access-control-allow-origin'], undefined);
  assert.ok(String(disallowedOptRes.headers.vary).includes('Origin'));
  assert.strictEqual(disallowedOptRes.headers['cache-control'], 'no-store, private');

  // 2. Public cacheable GET /api/music/lyrics (200 -> public cache-control)
  const originalFetchLyrics = lyricsService.fetchLyrics;
  lyricsService.fetchLyrics = async () => ({
    plainLyrics: 'Smoke test lyrics line',
    syncedLyrics: null,
    instrumental: false,
  });
  try {
    const publicOkRes = await invokeServerlessHandler(apiHandler, {
      method: 'GET',
      url: '/api/music/lyrics?track=Kesariya&artist=Arijit',
      headers: { origin: allowedOrigin },
    });
    assert.strictEqual(publicOkRes.statusCode, 200);
    assert.strictEqual(publicOkRes.headers['access-control-allow-origin'], allowedOrigin);
    assert.ok(String(publicOkRes.headers.vary).includes('Origin'));
    assert.strictEqual(
      publicOkRes.headers['cache-control'],
      'public, s-maxage=86400, stale-while-revalidate=604800'
    );
  } finally {
    lyricsService.fetchLyrics = originalFetchLyrics;
  }

  // 3. Public path with non-2xx status must remain private/no-store
  const publicErrRes = await invokeServerlessHandler(apiHandler, {
    method: 'GET',
    url: '/api/music/lyrics',
    headers: { origin: allowedOrigin },
  });
  assert.strictEqual(publicErrRes.statusCode, 400);
  assert.strictEqual(publicErrRes.headers['access-control-allow-origin'], allowedOrigin);
  assert.strictEqual(publicErrRes.headers['cache-control'], 'no-store, private');

  // 4. Private /api/* path returning 200 must use no-store, private
  const originalRebuildProfile = jsonStore.rebuildUserTasteProfile;
  jsonStore.rebuildUserTasteProfile = () => ({ userId: 'smoke_user', artists: {} });
  try {
    const privateOkRes = await invokeServerlessHandler(apiHandler, {
      method: 'POST',
      url: '/api/music/recalculate-profile',
      headers: { 'content-type': 'application/json', origin: allowedOrigin },
      body: { userId: 'smoke_user' },
    });
    assert.strictEqual(privateOkRes.statusCode, 200);
    assert.strictEqual(privateOkRes.headers['access-control-allow-origin'], allowedOrigin);
    assert.strictEqual(privateOkRes.headers['cache-control'], 'no-store, private');
  } finally {
    jsonStore.rebuildUserTasteProfile = originalRebuildProfile;
  }

  // 5. Private /api/* path returning 400 must include CORS headers and no-store, private
  const privateErrRes = await invokeServerlessHandler(apiHandler, {
    method: 'POST',
    url: '/api/music/event',
    headers: { 'content-type': 'application/json', origin: allowedOrigin },
    body: {},
  });
  assert.strictEqual(privateErrRes.statusCode, 400);
  assert.strictEqual(privateErrRes.headers['access-control-allow-origin'], allowedOrigin);
  assert.strictEqual(privateErrRes.headers['cache-control'], 'no-store, private');
});
