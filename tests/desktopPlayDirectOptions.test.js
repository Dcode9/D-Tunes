'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const desktopSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');

function createDesktopSandbox({ isDesktop = false, offlineTracks = [], offlineStoreIds = new Map() } = {}) {
  const playDirectCalls = [];
  const listeners = new Map();
  let swRegisterCalls = 0;

  const originalPlayDirect = function (track, ...args) {
    playDirectCalls.push({ thisArg: this, track, args });
    return Promise.resolve({ track, args });
  };

  const originalIsStreamingUrl = function (candidate) {
    return typeof candidate === 'string' && candidate.startsWith('https://');
  };

  const player = {
    playDirect: originalPlayDirect,
    setVolume() {},
  };

  const jiosaavnAPI = {
    isStreamingUrl: originalIsStreamingUrl,
  };

  const offlineStore = {
    isDownloaded(id) {
      return offlineStoreIds.has(String(id));
    },
    async getPlayUrl(id) {
      return offlineStoreIds.get(String(id)) || null;
    },
  };

  const electronAPI = isDesktop
    ? {
        isDesktopApp: true,
        async listOfflineTracks() {
          return offlineTracks;
        },
        async checkNetwork() {
          return true;
        },
      }
    : undefined;

  const doc = {
    readyState: 'complete',
    body: { classList: { toggle() {}, add() {}, remove() {} } },
    documentElement: { classList: { toggle() {}, add() {}, remove() {} } },
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
  };

  const win = {
    player,
    jiosaavnAPI,
    offlineStore,
    electronAPI,
    document: doc,
    location: { protocol: 'https:', hostname: 'tunes.d-verse.in' },
    navigator: {
      onLine: true,
      serviceWorker: {
        register() {
          swRegisterCalls += 1;
          return Promise.resolve();
        },
      },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    dispatchEvent(evt) {
      const fns = listeners.get(evt && evt.type) || [];
      fns.forEach((fn) => fn(evt));
      return true;
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    setTimeout,
    clearTimeout,
    setInterval() {
      return 0;
    },
    clearInterval() {},
    fetch: async () => ({ ok: true }),
    console,
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;

  const sandbox = vm.createContext(win);
  vm.runInContext(desktopSource, sandbox, { filename: 'desktop.js' });

  return {
    sandbox,
    player,
    jiosaavnAPI,
    originalPlayDirect,
    originalIsStreamingUrl,
    playDirectCalls,
    triggerLoad() {
      win.dispatchEvent({ type: 'load' });
    },
    getSwRegisterCalls() {
      return swRegisterCalls;
    },
  };
}

test('desktop.js skips patchPlayback on Web while still registering service worker', () => {
  const ctx = createDesktopSandbox({ isDesktop: false });

  assert.equal(Boolean(ctx.player.__dtunesOfflinePatched), false, 'Web mode must not wrap window.player.playDirect');
  assert.equal(ctx.player.playDirect, ctx.originalPlayDirect, 'Web mode must leave playDirect untouched');
  assert.equal(
    Boolean(ctx.jiosaavnAPI.__dtunesOfflinePatched),
    false,
    'Web mode must not wrap jiosaavnAPI.isStreamingUrl'
  );
  assert.equal(ctx.jiosaavnAPI.isStreamingUrl, ctx.originalIsStreamingUrl);

  ctx.triggerLoad();
  assert.equal(ctx.getSwRegisterCalls(), 1, 'Web mode should still register the service worker on load');
});

test('desktop.js forwards playDirect options across all three Electron Desktop wrapper branches', async () => {
  const ctx = createDesktopSandbox({
    isDesktop: true,
    offlineTracks: [{ id: 'desk-1', name: 'Desktop Offline', img: 'desk-art.jpg' }],
    offlineStoreIds: new Map([['idb-2', 'blob:idb-track-2']]),
  });

  // Allow refreshOfflineList() promise microtasks to populate offlineIds
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(ctx.player.__dtunesOfflinePatched, true, 'Desktop mode must patch window.player.playDirect');
  assert.equal(ctx.jiosaavnAPI.__dtunesOfflinePatched, true, 'Desktop mode must patch jiosaavnAPI.isStreamingUrl');
  assert.equal(ctx.jiosaavnAPI.isStreamingUrl('dtunes-media://track/desk-1'), true);

  // Branch 1: Electron Desktop offlineIds
  const opts1 = { startTime: 90, autoPlay: true };
  await ctx.player.playDirect({ id: 'desk-1', name: 'Desktop Offline' }, opts1, 'extra-1');
  assert.equal(ctx.playDirectCalls.length, 1);
  assert.equal(ctx.playDirectCalls[0].thisArg, ctx.player);
  assert.equal(ctx.playDirectCalls[0].track.url, 'dtunes-media://track/desk-1');
  assert.equal(ctx.playDirectCalls[0].track.img, 'desk-art.jpg');
  assert.equal(ctx.playDirectCalls[0].track.isOffline, true);
  assert.deepEqual(ctx.playDirectCalls[0].args, [opts1, 'extra-1']);

  // Branch 2: IndexedDB offlineStore.isDownloaded
  const opts2 = { startTime: 45 };
  await ctx.player.playDirect({ id: 'idb-2', name: 'IDB Track' }, opts2);
  assert.equal(ctx.playDirectCalls.length, 2);
  assert.equal(ctx.playDirectCalls[1].thisArg, ctx.player);
  assert.equal(ctx.playDirectCalls[1].track.url, 'blob:idb-track-2');
  assert.equal(ctx.playDirectCalls[1].track.isOffline, true);
  assert.deepEqual(ctx.playDirectCalls[1].args, [opts2]);

  // Branch 3: Default passthrough
  const opts3 = { startTime: 120 };
  const cloudTrack = { id: 'cloud-3', name: 'Cloud Track' };
  await ctx.player.playDirect(cloudTrack, opts3);
  assert.equal(ctx.playDirectCalls.length, 3);
  assert.equal(ctx.playDirectCalls[2].thisArg, ctx.player);
  assert.equal(ctx.playDirectCalls[2].track, cloudTrack);
  assert.deepEqual(ctx.playDirectCalls[2].args, [opts3]);

  // Edge case: Omitted options
  await ctx.player.playDirect({ id: 'cloud-4', name: 'No Options Track' });
  assert.equal(ctx.playDirectCalls.length, 4);
  assert.deepEqual(ctx.playDirectCalls[3].args, []);
});
