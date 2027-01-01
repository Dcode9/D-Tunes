'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    toggle: (cls, force) => {
      if (force === undefined) {
        if (set.has(cls)) { set.delete(cls); return false; }
        set.add(cls); return true;
      }
      if (force) { set.add(cls); return true; }
      set.delete(cls); return false;
    },
    contains: (cls) => set.has(cls),
    toArray: () => Array.from(set),
  };
}

function createHistorySim(initialUrl = '/album/desync-test-99', initialState = { path: '/album/desync-test-99' }) {
  const entries = [{ url: initialUrl, state: initialState }];
  let idx = 0;
  let backCalls = 0;
  const listeners = [];

  const location = {
    protocol: 'http:',
    pathname: initialUrl.split('?')[0],
    search: initialUrl.includes('?') ? `?${initialUrl.split('?')[1]}` : '',
    hash: '',
  };

  const syncLocation = () => {
    const raw = entries[idx].url || '/';
    const [pathPart, rest = ''] = raw.split('?');
    const [searchPart, hashPart = ''] = rest.split('#');
    location.pathname = pathPart || '/';
    location.search = searchPart ? `?${searchPart}` : '';
    location.hash = hashPart ? `#${hashPart}` : '';
  };

  const history = {
    get state() { return entries[idx].state; },
    get length() { return entries.length; },
    pushState(state, _title, url) {
      entries.splice(idx + 1);
      entries.push({ url: url || location.pathname, state });
      idx = entries.length - 1;
      syncLocation();
    },
    replaceState(state, _title, url) {
      entries[idx] = { url: url || entries[idx].url, state };
      syncLocation();
    },
    back() {
      backCalls += 1;
      if (idx > 0) {
        idx -= 1;
        syncLocation();
        const ev = { state: entries[idx].state };
        listeners.forEach((fn) => fn(ev));
      }
    },
  };

  return {
    history,
    location,
    getBackCalls: () => backCalls,
    getEntries: () => entries.slice(),
    getIndex: () => idx,
    onPopstate: (fn) => listeners.push(fn),
    userBack: () => {
      assert.ok(idx > 0, 'Cannot simulate browser Back at index 0');
      idx -= 1;
      syncLocation();
      const ev = { state: entries[idx].state };
      listeners.forEach((fn) => fn(ev));
    },
  };
}

function loadOverlayStack(sim, bodyClasses = []) {
  const body = { classList: createClassList(bodyClasses) };
  const sandbox = {
    console,
    Set,
    Map,
    Array,
    setTimeout: (fn) => ({ unref: () => {} }),
    document: { body },
    window: {
      history: sim.history,
      location: sim.location,
    },
  };
  sandbox.window.window = sandbox.window;
  const src = read('src/js/overlay-stack.js');
  vm.runInNewContext(`${src}\n;globalThis.__os = overlayStack;`, sandbox, { filename: 'src/js/overlay-stack.js' });
  return { overlayStack: sandbox.__os, body };
}

test('overlayStack: history-backed Back closes only top overlay and keeps URL aligned', () => {
  const sim = createHistorySim('/album/desync-test-99', { path: '/album/desync-test-99' });
  const { overlayStack } = loadOverlayStack(sim);

  const events = [];
  sim.onPopstate((ev) => {
    const handled = overlayStack.handlePopstate(ev);
    events.push(`popstate:${handled}`);
  });

  let eqOpen = true;
  overlayStack.open({
    id: 'equalizer-modal',
    historyBacked: true,
    isOpen: () => eqOpen,
    close: () => {
      eqOpen = false;
      events.push('closed:equalizer-modal');
    },
  });

  // Duplicate open must not push another history entry
  const lenAfterFirstOpen = sim.history.length;
  overlayStack.open({
    id: 'equalizer-modal',
    historyBacked: true,
    isOpen: () => eqOpen,
    close: () => {
      eqOpen = false;
      events.push('closed:equalizer-modal');
    },
  });
  assert.equal(sim.history.length, lenAfterFirstOpen, 'Duplicate open must not push duplicate history entries');
  assert.equal(sim.location.pathname, '/album/desync-test-99');

  // Browser Back closes Equalizer and keeps URL at /album/desync-test-99
  sim.userBack();
  assert.equal(eqOpen, false, 'Equalizer must be closed after Back');
  assert.equal(sim.location.pathname, '/album/desync-test-99', 'URL must remain /album/desync-test-99');
  assert.equal(overlayStack.size(), 0);
  assert.deepEqual(events, ['closed:equalizer-modal', 'popstate:true']);
});

test('overlayStack: multi-layer Back and Escape dismiss one layer at a time and never call history.back() without matching state', () => {
  const sim = createHistorySim('/album/desync-test-99', { path: '/album/desync-test-99' });
  const { overlayStack, body } = loadOverlayStack(sim, ['mobile-player-open']);

  let routePops = 0;
  sim.onPopstate((ev) => {
    if (!overlayStack.handlePopstate(ev)) routePops += 1;
  });

  let playerOpen = true;
  let sleepOpen = true;
  overlayStack.open({
    id: 'mobile-player',
    historyBacked: true,
    bodyClasses: ['mobile-player-open'],
    isOpen: () => playerOpen,
    close: () => { playerOpen = false; },
  });
  overlayStack.open({
    id: 'sleep-timer-modal',
    historyBacked: true,
    isOpen: () => sleepOpen,
    close: () => { sleepOpen = false; },
  });

  assert.equal(sim.history.length, 3);

  // Escape closes top-most layer (sleep-timer-modal) and pops its history entry cleanly
  assert.equal(overlayStack.dismissTop({ fromEscape: true }), true);
  assert.equal(sleepOpen, false);
  assert.equal(playerOpen, true);
  assert.equal(sim.getBackCalls(), 1);
  assert.equal(routePops, 0, 'Self-triggered history.back() must not trigger route navigation');

  // Browser Back closes remaining layer (mobile-player) and clears body class
  sim.userBack();
  assert.equal(playerOpen, false);
  assert.equal(body.classList.contains('mobile-player-open'), false);
  assert.equal(routePops, 0);

  // Fallback modal opened directly (not via overlayStack.open) closes on Escape WITHOUT calling history.back()
  let fallbackOpen = true;
  overlayStack.registerFallback({
    id: 'playlist-editor-modal',
    isOpen: () => fallbackOpen,
    close: () => { fallbackOpen = false; },
  });
  const backCallsBeforeFallback = sim.getBackCalls();
  assert.equal(overlayStack.dismissTop({ fromEscape: true }), true);
  assert.equal(fallbackOpen, false);
  assert.equal(sim.getBackCalls(), backCallsBeforeFallback, 'Closing a non-history fallback overlay must never call history.back()');
});

test('context-menu.js: mobile actions clear body.mobile-context-open, scroll dismisses menu, and Escape closes menu then playlist-selector', () => {
  const sim = createHistorySim('/', { path: '/' });
  const elements = {};
  const makeEl = (id, hidden = true) => {
    const listeners = new Map();
    const el = {
      id,
      style: {},
      innerHTML: '',
      textContent: '',
      offsetWidth: 200,
      offsetHeight: 240,
      classList: createClassList(hidden ? ['hidden'] : []),
      onclick: null,
      contains: (target) => target === el,
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent: (ev, payload = {}) => {
        (listeners.get(ev) || []).forEach((fn) => fn(payload));
      },
    };
    elements[id] = el;
    return el;
  };

  [
    'context-menu', 'cm-song-options', 'cm-playlist-options',
    'cm-play-next', 'cm-add-queue', 'cm-add-playlist', 'cm-like-song',
    'cm-add-library', 'cm-save-album', 'cm-copy-link', 'cm-download',
    'cm-dislike-song', 'cm-report-ai', 'cm-pl-play', 'cm-pl-play-next',
    'cm-pl-add-queue', 'cm-pl-download', 'cm-pl-copy-link', 'cm-pl-edit',
    'cm-pl-delete', 'playlist-selector-modal', 'playlist-selector-list',
    'main-container',
  ].forEach((id) => makeEl(id, true));

  const body = { classList: createClassList([]) };
  const docListeners = new Map();
  const winListeners = new Map();
  const sandbox = {
    console,
    Set,
    Map,
    Array,
    setTimeout: () => ({ unref: () => {} }),
    deviceMode: { isMobileUI: () => true },
    state: { playlists: { Favorites: [] } },
    utils: { escapeHtml: (s) => String(s || '') },
    songStore: new Map([['s1', { id: 's1', name: 'Test Track', artist: 'Artist', albumId: 'alb1' }]]),
    player: {
      isLiked: () => false,
      isInLibrary: () => false,
      isDisliked: () => false,
      addNext: () => {},
      addToQueue: () => {},
      likeSong: () => {},
      addToLibrary: () => {},
      dislikeSong: () => {},
      addPlaylistNext: () => {},
      addPlaylistToQueue: () => {},
    },
    ui: {
      isAlbumSaved: () => false,
      toggleAlbumSave: () => {},
      playPlaylist: () => {},
      openPlaylistEditor: () => {},
      deletePlaylist: () => {},
    },
    document: {
      body,
      getElementById: (id) => elements[id] || null,
      addEventListener: (ev, fn) => {
        if (!docListeners.has(ev)) docListeners.set(ev, []);
        docListeners.get(ev).push(fn);
      },
    },
    window: {
      innerWidth: 390,
      innerHeight: 844,
      history: sim.history,
      location: sim.location,
      addEventListener: (ev, fn) => {
        if (!winListeners.has(ev)) winListeners.set(ev, []);
        winListeners.get(ev).push(fn);
      },
    },
  };
  sandbox.window.window = sandbox.window;

  const osSrc = read('src/js/overlay-stack.js');
  const cmSrc = read('src/js/context-menu.js');
  vm.runInNewContext(`${osSrc}\n${cmSrc}\n;globalThis.__os = overlayStack; globalThis.__cm = ctxMenu;`, sandbox);

  const { __os: overlayStack, __cm: ctxMenu } = sandbox;
  ctxMenu.init();

  // 1. Tapping #cm-add-playlist clears body.mobile-context-open and opens #playlist-selector-modal
  ctxMenu.showSong({}, 's1');
  assert.equal(body.classList.contains('mobile-context-open'), true);
  assert.equal(elements['context-menu'].classList.contains('hidden'), false);

  elements['cm-add-playlist'].onclick({ stopPropagation: () => {} });
  assert.equal(body.classList.contains('mobile-context-open'), false, 'cm-add-playlist must clear body.mobile-context-open');
  assert.equal(elements['context-menu'].classList.contains('hidden'), true);
  assert.equal(elements['playlist-selector-modal'].classList.contains('hidden'), false);

  // Escape closes #playlist-selector-modal
  assert.equal(overlayStack.dismissTop({ fromEscape: true }), true);
  assert.equal(elements['playlist-selector-modal'].classList.contains('hidden'), true);

  // 2. Other actions (e.g. like, add-library, save-album, pl-edit) also clear body.mobile-context-open
  for (const btnId of ['cm-like-song', 'cm-add-library', 'cm-save-album', 'cm-dislike-song']) {
    ctxMenu.showSong({}, 's1');
    assert.equal(body.classList.contains('mobile-context-open'), true);
    elements[btnId].onclick();
    assert.equal(body.classList.contains('mobile-context-open'), false, `${btnId} must clear body.mobile-context-open`);
  }

  // 3. Container scroll dismisses open context menu and clears body.mobile-context-open
  ctxMenu.showSong({}, 's1');
  assert.equal(body.classList.contains('mobile-context-open'), true);
  elements['main-container'].dispatchEvent('scroll', { target: elements['main-container'] });
  assert.equal(elements['context-menu'].classList.contains('hidden'), true, 'Scroll must hide #context-menu');
  assert.equal(body.classList.contains('mobile-context-open'), false, 'Scroll must remove body.mobile-context-open');

  // 4. Escape dismisses open context menu
  ctxMenu.showPlaylist({}, 'Favorites');
  assert.equal(body.classList.contains('mobile-context-open'), true);
  assert.equal(overlayStack.dismissTop({ fromEscape: true }), true);
  assert.equal(elements['context-menu'].classList.contains('hidden'), true);
  assert.equal(body.classList.contains('mobile-context-open'), false);
});

test('ui.js switchView("home") removes body.mobile-player-open and main.js removes dead lyrics-modal references', () => {
  const uiSrc = read('src/js/ui.js');
  const mainSrc = read('src/js/main.js');

  assert.ok(!uiSrc.includes("if (view !== 'home' && deviceMode.isMobileUI())"), 'switchView must not skip home when removing mobile-player-open');
  assert.ok(!mainSrc.includes('ui.toggleLyricsModal(false)'), 'main.js must not call dead ui.toggleLyricsModal(false)');
  assert.ok(!mainSrc.includes("getElementById('lyrics-modal')"), 'main.js must not query dead #lyrics-modal');
  assert.ok(mainSrc.includes('parseQueryEntityRoute'), 'main.js must parse query-parameter entity deep links');
  assert.ok(mainSrc.includes('navigateByQuery'), 'main.js must dispatch query-parameter entity deep links');
});

test('GET /new-year returns HTTP 200 with new-year.html in server.js and is mapped in vercel.json', async () => {
  const vercel = JSON.parse(read('vercel.json'));
  const hasNewYearRewrite = (vercel.rewrites || []).some(
    (r) => r.source === '/new-year' && r.destination === '/new-year.html'
  );
  assert.equal(hasNewYearRewrite, true, 'vercel.json rewrites must map /new-year -> /new-year.html');

  const port = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(p)));
    });
  });

  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Server startup timeout')), 8000);
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('listening on')) {
          clearTimeout(t);
          resolve();
        }
      });
      child.once('exit', (code) => {
        clearTimeout(t);
        reject(new Error(`Server exited early with code ${code}`));
      });
    });

    const fetchRoute = (routePath) => new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, method: 'GET', path: routePath, agent: false },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
        }
      );
      req.on('error', reject);
      req.end();
    });

    const expectedHtml = read('new-year.html');
    const res1 = await fetchRoute('/new-year');
    assert.equal(res1.status, 200, 'GET /new-year must return HTTP 200');
    assert.equal(res1.body, expectedHtml, 'GET /new-year must serve new-year.html');

    const res2 = await fetchRoute('/new-year/');
    assert.equal(res2.status, 200, 'GET /new-year/ must return HTTP 200');
    assert.equal(res2.body, expectedHtml, 'GET /new-year/ must serve new-year.html');
  } finally {
    if (child.exitCode === null && !child.killed) {
      await new Promise((done) => {
        child.once('exit', () => done());
        child.kill('SIGTERM');
      });
    }
  }
});
