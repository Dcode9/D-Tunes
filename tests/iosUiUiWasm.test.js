'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const { CONTENT_SECURITY_POLICY } = require('../lib/apiSecurity');
const loader = require('../src/js/ios-uiui-loader');

const REPO_ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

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

function startServer(serverScriptPath, cwd) {
  return getFreePort().then((port) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverScriptPath], {
      cwd,
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`Timed out waiting for server startup. stderr: ${stderr}`));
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
        reject(new Error(`Server exited early with code ${code}. stderr: ${stderr}`));
      }
    });
  }));
}

function request(port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method: 'GET', path: reqPath, headers: { Host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('server.js serves .wasm with application/wasm, compression, CSP, and manifest no-cache', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-uiui-wasm-srv-'));
  try {
    fs.copyFileSync(path.join(REPO_ROOT, 'server.js'), path.join(tmpBase, 'server.js'));
    fs.cpSync(path.join(REPO_ROOT, 'lib'), path.join(tmpBase, 'lib'), { recursive: true });
    const uiuiDir = path.join(tmpBase, 'dist', 'uiui');
    fs.mkdirSync(uiuiDir, { recursive: true });
    fs.writeFileSync(path.join(uiuiDir, 'manifest.json'), JSON.stringify({
      js: 'dtunes-uiui.12345678.js',
      wasm: 'dtunes-uiui.12345678.wasm',
    }));
    fs.writeFileSync(path.join(uiuiDir, 'dtunes-uiui.12345678.js'), 'window.createDTunesUiUi=function(){};');
    // > MIN_COMPRESS_BYTES (1024) so brotli/gzip triggers
    fs.writeFileSync(path.join(uiuiDir, 'dtunes-uiui.12345678.wasm'), Buffer.alloc(4096, 0x42));

    const srv = await startServer(path.join(tmpBase, 'server.js'), tmpBase);
    try {
      const manifestRes = await request(srv.port, '/dist/uiui/manifest.json');
      assert.equal(manifestRes.status, 200);
      assert.equal(manifestRes.headers['cache-control'], 'no-cache, must-revalidate');
      assert.ok(String(manifestRes.headers['content-security-policy']).includes("'wasm-unsafe-eval'"));

      const wasmRes = await request(srv.port, '/dist/uiui/dtunes-uiui.12345678.wasm', { 'Accept-Encoding': 'br, gzip' });
      assert.equal(wasmRes.status, 200);
      assert.equal(wasmRes.headers['content-type'], 'application/wasm');
      assert.equal(wasmRes.headers['content-encoding'], 'br');
      assert.equal(wasmRes.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.ok(wasmRes.body.length < 4096, 'compressed .wasm payload must be smaller than raw');

      const wasmGzipRes = await request(srv.port, '/dist/uiui/dtunes-uiui.12345678.wasm', { 'Accept-Encoding': 'gzip' });
      assert.equal(wasmGzipRes.status, 200);
      assert.equal(wasmGzipRes.headers['content-encoding'], 'gzip');

      const jsRes = await request(srv.port, '/dist/uiui/dtunes-uiui.12345678.js');
      assert.equal(jsRes.status, 200);
      assert.equal(jsRes.headers['cache-control'], 'public, max-age=31536000, immutable');
    } finally {
      await srv.stop();
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('lib/apiSecurity.js and vercel.json keep wasm-unsafe-eval CSP parity and UiUi header overrides', () => {
  const vercel = JSON.parse(read('vercel.json'));
  const headers = vercel.headers || [];

  const globalRule = headers.find((r) => r.source === '/(.*)');
  assert.ok(globalRule, 'global /(.*) rule must exist');
  const cspHeader = globalRule.headers.find((h) => h.key === 'Content-Security-Policy');
  assert.ok(cspHeader, 'Content-Security-Policy header must exist in vercel.json');
  assert.equal(cspHeader.value, CONTENT_SECURITY_POLICY, 'vercel.json CSP must match lib/apiSecurity.js byte-for-byte');

  const scriptSrc = CONTENT_SECURITY_POLICY.split(';').map((s) => s.trim()).find((d) => d.startsWith('script-src '));
  assert.ok(scriptSrc && scriptSrc.includes("'wasm-unsafe-eval'"), "script-src must include 'wasm-unsafe-eval'");

  const distIdx = headers.findIndex((r) => r.source === '/dist/(.*)');
  const manifestIdx = headers.findIndex((r) => r.source === '/dist/uiui/manifest.json');
  const wasmRule = headers.find((r) => r.source === '/dist/uiui/(.*).wasm');
  assert.ok(distIdx >= 0 && manifestIdx > distIdx, '/dist/uiui/manifest.json rule must follow /dist/(.*) to override immutable');
  assert.equal(
    headers[manifestIdx].headers.find((h) => h.key === 'Cache-Control').value,
    'no-cache, must-revalidate'
  );
  assert.ok(wasmRule, '/dist/uiui/(.*).wasm header rule must exist');
  assert.equal(wasmRule.headers.find((h) => h.key === 'Content-Type').value, 'application/wasm');
});

test('sw.js excludes /dist/uiui/ from SHELL and uses dedicated UIUI_WASM_CACHE', async () => {
  const source = read('sw.js');
  assert.match(source, /const VERSION = 'dtunes-shell-v1\.6\.1-uiui-wasm-2';/);
  assert.match(source, /const UIUI_WASM_CACHE = 'dtunes-uiui-wasm-v1';/);

  const shellMatch = source.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellMatch, 'SHELL array must exist');
  assert.ok(!shellMatch[1].includes('/dist/uiui/'), 'SHELL must NOT precache /dist/uiui/');
  assert.ok(!shellMatch[1].includes('.wasm'), 'SHELL must NOT precache any .wasm asset');

  const stores = new Map();
  const getStore = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name);
  };
  const deletedCaches = [];
  let fetchHandler = null;
  let activateHandler = null;
  let fetchBehavior = async (req) => new Response(`net:${req.url}`, { status: 200 });

  const cacheKeys = ['dtunes-uiui-wasm-v0', 'dtunes-uiui-wasm-v1'];
  const context = vm.createContext({
    self: {
      location: { origin: 'https://app.example.com' },
      addEventListener: (type, fn) => {
        if (type === 'fetch') fetchHandler = fn;
        if (type === 'activate') activateHandler = fn;
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [] },
    },
    caches: {
      open: async (name) => {
        const map = getStore(name);
        return {
          match: async (key) => {
            const k = typeof key === 'string' ? key : new URL(key.url).pathname;
            return map.get(k) || map.get(typeof key === 'string' ? key : key.url) || null;
          },
          put: async (key, res) => {
            const k = typeof key === 'string' ? key : new URL(key.url).pathname;
            map.set(k, res);
          },
          keys: async () => [...map.keys()],
          delete: async (key) => map.delete(key),
        };
      },
      keys: async () => cacheKeys,
      delete: async (name) => { deletedCaches.push(name); return true; },
    },
    fetch: (req) => fetchBehavior(req),
    Response,
    Request,
    URL,
    Set,
    Promise,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(source, context, { filename: 'sw.js' });

  const dispatch = (url) => {
    let result = null;
    fetchHandler({ request: new Request(url), respondWith: (p) => { result = p; } });
    return result;
  };

  // Seed stale hashed asset and old manifest cache
  const uiuiStore = getStore('dtunes-uiui-wasm-v1');
  uiuiStore.set('/dist/uiui/old.00000000.wasm', new Response('old-wasm', { status: 200 }));
  uiuiStore.set('/dist/uiui/app.11111111.wasm', new Response('cached-wasm', { status: 200 }));

  // 1. manifest.json: network-first, updates cache, prunes stale hashed files
  fetchBehavior = async () => new Response(JSON.stringify({
    js: 'app.11111111.js',
    wasm: 'app.11111111.wasm',
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const mRes = await dispatch('https://app.example.com/dist/uiui/manifest.json');
  assert.equal((await mRes.json()).wasm, 'app.11111111.wasm');
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(uiuiStore.has('/dist/uiui/manifest.json'));
  assert.ok(!uiuiStore.has('/dist/uiui/old.00000000.wasm'), 'superseded hashed file must be pruned');
  assert.ok(uiuiStore.has('/dist/uiui/app.11111111.wasm'), 'active hashed file must be preserved');

  // 2. manifest.json offline fallback
  fetchBehavior = async () => { throw new Error('offline'); };
  const mFallback = await dispatch('https://app.example.com/dist/uiui/manifest.json');
  assert.equal(mFallback.status, 200);
  assert.equal((await mFallback.json()).js, 'app.11111111.js');

  // 3. hashed .wasm is cache-first (does not call network when cached)
  let netCalls = 0;
  fetchBehavior = async () => { netCalls++; return new Response('fresh-wasm', { status: 200 }); };
  const wRes = await dispatch('https://app.example.com/dist/uiui/app.11111111.wasm');
  assert.equal(await wRes.text(), 'cached-wasm');
  assert.equal(netCalls, 0);

  // 4. uncached hashed .js populates UIUI_WASM_CACHE
  const jRes = await dispatch('https://app.example.com/dist/uiui/app.11111111.js');
  assert.equal(await jRes.text(), 'fresh-wasm');
  assert.equal(netCalls, 1);
  assert.ok(uiuiStore.has('/dist/uiui/app.11111111.js'));

  // 5. activate keeps dtunes-uiui-wasm-v1 alive and removes superseded dtunes-uiui-wasm-v0
  let waited = null;
  activateHandler({ waitUntil: (p) => { waited = p; } });
  await waited;
  assert.ok(deletedCaches.includes('dtunes-uiui-wasm-v0'));
  assert.ok(!deletedCaches.includes('dtunes-uiui-wasm-v1'));
});

test('haptics.js skips overlay label injection inside #ios-uiui-root and [data-uiui-canvas]', () => {
  const source = read('haptics.js');
  const appendedTo = [];
  const makeEl = (tag, attrs = {}, parent = null) => {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      id: attrs.id || '',
      className: '',
      parentNode: parent,
      parentElement: parent,
      children: [],
      attributes: { ...attrs },
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        contains(c) { return this._set.has(c); },
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); },
      matches(sel) {
        const parts = sel.split(',').map((s) => s.trim());
        return parts.some((p) => {
          if (p === el.tagName.toLowerCase()) return true;
          if (p === '[data-haptic]') return el.hasAttribute('data-haptic');
          if (p === '[role=button]') return el.getAttribute('role') === 'button';
          if (p === '[onclick]') return el.hasAttribute('onclick');
          return false;
        });
      },
      closest(sel) {
        const parts = sel.split(',').map((s) => s.trim());
        let cur = el;
        while (cur && cur.nodeType === 1) {
          for (const p of parts) {
            if (p.startsWith('#') && cur.id === p.slice(1)) return cur;
            if (p === '[data-uiui-canvas]' && cur.hasAttribute('data-uiui-canvas')) return cur;
          }
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      appendChild(child) {
        child.parentNode = el;
        child.parentElement = el;
        el.children.push(child);
        if (child.hasAttribute && child.hasAttribute('data-haptic-cover')) {
          appendedTo.push(el.id || el.tagName);
        }
        return child;
      },
      addEventListener() {},
      dispatchEvent() {},
    };
    return el;
  };

  const uiuiRoot = makeEl('div', { id: 'ios-uiui-root' });
  const btnInsideRoot = makeEl('button', { id: 'inside-root' }, uiuiRoot);
  const canvasWrap = makeEl('div', { id: 'canvas-wrap', 'data-uiui-canvas': '1' });
  const btnInsideCanvas = makeEl('button', { id: 'inside-canvas' }, canvasWrap);
  const normalBtn = makeEl('button', { id: 'outside-btn' });
  const body = makeEl('body', { id: 'body' });
  body.querySelectorAll = () => [btnInsideRoot, btnInsideCanvas, normalBtn];

  const doc = {
    readyState: 'complete',
    body,
    head: makeEl('head', { id: 'head' }),
    documentElement: makeEl('html', { id: 'html' }),
    getElementById: () => null,
    createElement: (tag) => makeEl(tag),
    addEventListener: () => {},
  };
  const win = {
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ position: 'relative' }),
    localStorage: { getItem: () => null, setItem: () => {} },
    document: doc,
    MouseEvent: function MouseEvent() {},
  };
  vm.runInContext(source, vm.createContext({
    window: win,
    document: doc,
    navigator: win.navigator,
    matchMedia: win.matchMedia,
    localStorage: win.localStorage,
    setTimeout,
    Date,
  }), { filename: 'haptics.js' });

  assert.deepEqual(appendedTo, ['outside-btn'], 'Only normal buttons outside #ios-uiui-root/[data-uiui-canvas] may receive haptic cover labels');
});

test('ios-uiui-loader.js enforces strict iOS gating, capability detection, and safe manifest validation', () => {
  const makeDoc = (osAttr, glImpl) => ({
    documentElement: { getAttribute: (k) => (k === 'data-os' ? osAttr : null) },
    createElement: () => ({ getContext: (type) => (type === 'webgl2' ? glImpl : null) }),
  });

  // Strict boot gating
  assert.equal(loader.shouldBoot(makeDoc('ios', null), { search: '', hash: '' }, {}), true);
  assert.equal(loader.shouldBoot(makeDoc('ios', null), { search: '?ios-glass', hash: '' }, {}), true);
  assert.equal(loader.shouldBoot(makeDoc('ios', null), { search: '?ios-classic', hash: '' }, {}), false);
  assert.equal(loader.shouldBoot(makeDoc('ios', null), { search: '', hash: '#ios-classic' }, {}), false);
  assert.equal(loader.shouldBoot(makeDoc('android', null), { search: '', hash: '' }, {}), false);
  assert.equal(loader.shouldBoot(makeDoc(null, null), { search: '', hash: '' }, {}), false);
  assert.equal(loader.shouldBoot(makeDoc('ios', null), { search: '', hash: '' }, { __STOP_DVERSE_WEB_APP__: true }), false);

  // Verified probe bytes pass real WebAssembly.validate
  assert.equal(WebAssembly.validate(loader.WASM_SIMD_BYTES), true);
  assert.equal(WebAssembly.validate(loader.WASM_LEGACY_EH_BYTES), true);

  // Full capability pass + WebGL context cleanup
  let lost = false;
  const goodGl = {
    getExtension: (name) => {
      if (name === 'EXT_color_buffer_half_float') return {};
      if (name === 'WEBGL_lose_context') return { loseContext: () => { lost = true; } };
      return null;
    },
  };
  const goodCaps = loader.detectCapabilities({
    win: { WebGL2RenderingContext: function WebGL2RenderingContext() {} },
    doc: makeDoc('ios', goodGl),
    WebAssembly,
    Intl,
  });
  assert.equal(goodCaps.supported, true);
  assert.equal(lost, true, 'probe WebGL2 context must be released via WEBGL_lose_context');

  // Missing float extension fails cleanly
  const noFloatGl = { getExtension: () => null };
  const noFloatCaps = loader.detectCapabilities({
    win: { WebGL2RenderingContext: function WebGL2RenderingContext() {} },
    doc: makeDoc('ios', noFloatGl),
    WebAssembly,
    Intl,
  });
  assert.equal(noFloatCaps.supported, false);
  assert.ok(noFloatCaps.reasons.includes('missing-float-renderable-ext'));

  // Missing SIMD / legacy EH fails cleanly
  const noSimdCaps = loader.detectCapabilities({
    win: { WebGL2RenderingContext: function WebGL2RenderingContext() {} },
    doc: makeDoc('ios', goodGl),
    WebAssembly: { validate: (bytes) => bytes !== loader.WASM_SIMD_BYTES },
    Intl,
  });
  assert.equal(noSimdCaps.supported, false);
  assert.ok(noSimdCaps.reasons.includes('missing-wasm-simd'));

  const noEhCaps = loader.detectCapabilities({
    win: { WebGL2RenderingContext: function WebGL2RenderingContext() {} },
    doc: makeDoc('ios', goodGl),
    WebAssembly: { validate: (bytes) => bytes !== loader.WASM_LEGACY_EH_BYTES },
    Intl,
  });
  assert.equal(noEhCaps.supported, false);
  assert.ok(noEhCaps.reasons.includes('missing-wasm-legacy-eh'));

  // Missing Intl.Segmenter fails cleanly
  const noSegCaps = loader.detectCapabilities({
    win: { WebGL2RenderingContext: function WebGL2RenderingContext() {} },
    doc: makeDoc('ios', goodGl),
    WebAssembly,
    Intl: {},
  });
  assert.equal(noSegCaps.supported, false);
  assert.ok(noSegCaps.reasons.includes('missing-intl-segmenter'));

  // Artifact name validation & appearance override
  assert.equal(loader.isSafeArtifactName('dtunes-uiui.ab12cd34.wasm', /^[A-Za-z0-9._-]+\.wasm$/), true);
  assert.equal(loader.isSafeArtifactName('../evil.wasm', /^[A-Za-z0-9._-]+\.wasm$/), false);
  assert.equal(loader.isSafeArtifactName('sub/app.js', /^[A-Za-z0-9._-]+\.js$/), false);
  assert.equal(loader.resolveAppearanceOverride({ search: '?appearance=dark', hash: '' }), 'dark');
  assert.equal(loader.resolveAppearanceOverride({ search: '', hash: '#ios-glass?appearance=light' }), 'light');
});

test('index.html loads gated ios-uiui-loader.js without bundling WASM and package.json defines build:uiui', () => {
  const html = read('index.html');
  const pkg = JSON.parse(read('package.json'));

  assert.equal(pkg.scripts['build:uiui'], 'bash ios-uiui-app/build.sh');
  const appScriptIdx = html.indexOf('dist/app.min.js?v=1.6.0-uiui');
  const loaderScriptIdx = html.indexOf('/src/js/ios-uiui-loader.js?v=1.6.1-uiui-wasm');
  assert.ok(appScriptIdx > 0 && loaderScriptIdx > appScriptIdx, 'ios-uiui-loader.js must load deferred after dist/app.min.js');
  assert.ok(!html.includes('/dist/uiui/'), 'index.html must not hardcode /dist/uiui/ assets directly');

  const mainIdx = html.indexOf('<main id="main-container"');
  const mainCloseIdx = html.indexOf('</main>', mainIdx);
  const audioIdx = html.indexOf('<audio id="audio-el"');
  assert.ok(mainIdx > 0 && mainCloseIdx > mainIdx && audioIdx > mainCloseIdx, '#audio-el must remain outside hidden #main-container');

  const loaderSrc = read('src/js/ios-uiui-loader.js');
  assert.ok(loaderSrc.includes('#main-container'), 'ios-uiui-loader.js must hide #main-container when data-uiui-active="1"');
  assert.ok(!loaderSrc.includes('#audio-el'), 'ios-uiui-loader.js must never hide #audio-el');
});
