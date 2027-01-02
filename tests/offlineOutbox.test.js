'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function loadOfflineStoreSandbox({ withIndexedDB = false } = {}) {
  const offlineSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline.js'), 'utf8');
  const storage = new Map();
  const createdStores = [];

  let mockIndexedDB;
  if (withIndexedDB) {
    const storesData = new Map();
    const db = {
      objectStoreNames: {
        contains: (name) => storesData.has(name),
      },
      createObjectStore: (name) => {
        createdStores.push(name);
        if (!storesData.has(name)) storesData.set(name, new Map());
        return {};
      },
      transaction: (storeName) => {
        const map = storesData.get(storeName) || new Map();
        const tx = { oncomplete: null, onerror: null, onabort: null };
        const scheduleComplete = () => queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
        tx.objectStore = () => ({
          getAll: () => {
            const req = { result: Array.from(map.values()), onsuccess: null, onerror: null };
            queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
            return req;
          },
          put: (rec) => {
            map.set(rec.id, rec);
            scheduleComplete();
          },
          delete: (id) => {
            map.delete(id);
            scheduleComplete();
          },
        });
        return tx;
      },
    };
    mockIndexedDB = {
      open: (_name, version) => {
        const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
        db._openedVersion = version;
        queueMicrotask(() => {
          if (req.onupgradeneeded) req.onupgradeneeded();
          if (req.onsuccess) req.onsuccess();
        });
        return req;
      },
    };
  }

  const sandbox = {
    window: {},
    indexedDB: mockIndexedDB,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    state: { quality: 'high' },
    FALLBACK_ART: 'DTunes.svg',
    console,
    Date,
    Math,
    Map,
    Set,
    Array,
    Object,
    JSON,
    Promise,
    Number,
    String,
    Boolean,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(offlineSrc, sandbox, { filename: 'offline.js' });
  return { sandbox, storage, createdStores };
}

test('offlineStore upgrades DB_VERSION to 3 with outbox store and preserves existing stores', async () => {
  const { sandbox, createdStores } = loadOfflineStoreSandbox({ withIndexedDB: true });
  const outbox = sandbox.window.cloudOutbox;
  assert.ok(outbox, 'window.cloudOutbox must be exposed');
  assert.equal(sandbox.window.offlineStore._internals.dbVersion, 3);

  await outbox.enqueue({ userId: 'u1', type: 'setLiked', entityKey: 's1', payload: { song: { id: 's1' }, liked: true } });
  assert.ok(createdStores.includes('tracks'));
  assert.ok(createdStores.includes('meta'));
  assert.ok(createdStores.includes('artwork'));
  assert.ok(createdStores.includes('lyrics'));
  assert.ok(createdStores.includes('outbox'));

  const list = await outbox.list('u1');
  assert.equal(list.length, 1);
  assert.equal(list[0].type, 'setLiked');
});

test('offlineStore.outbox coalesces toggles per entity, preserves playlist save/delete final intent, and keeps every play record', async () => {
  const { sandbox } = loadOfflineStoreSandbox({ withIndexedDB: false });
  const outbox = sandbox.window.cloudOutbox;

  // Toggle like on -> off -> on (final intent: liked=true)
  await outbox.enqueue({ userId: 'u1', type: 'setLiked', entityKey: 's1', payload: { song: { id: 's1' }, liked: true } });
  await outbox.enqueue({ userId: 'u1', type: 'setLiked', entityKey: 's1', payload: { song: { id: 's1' }, liked: false } });
  await outbox.enqueue({ userId: 'u1', type: 'setLiked', entityKey: 's1', payload: { song: { id: 's1' }, liked: true } });

  // Playlist save then delete -> only deletePlaylist remains
  await outbox.enqueue({ userId: 'u1', type: 'savePlaylist', entityKey: 'Roadtrip', payload: { name: 'Roadtrip', tracks: [] } });
  await outbox.enqueue({ userId: 'u1', type: 'deletePlaylist', entityKey: 'Roadtrip', payload: { name: 'Roadtrip' } });

  // Two distinct plays of the same song must NOT coalesce
  await outbox.enqueue({ userId: 'u1', type: 'recordPlay', entityKey: null, payload: { song: { id: 's1' }, options: { duration_ms: 12000, client_event_id: 'ev-1' } } });
  await outbox.enqueue({ userId: 'u1', type: 'recordPlay', entityKey: null, payload: { song: { id: 's1' }, options: { duration_ms: 18000, client_event_id: 'ev-2' } } });

  // Another user's entry must stay isolated
  await outbox.enqueue({ userId: 'u2', type: 'setLiked', entityKey: 's9', payload: { song: { id: 's9' }, liked: true } });

  const u1Items = await outbox.list('u1');
  assert.equal(u1Items.length, 4, 'expected 1 coalesced like + 1 coalesced playlist delete + 2 play records');
  assert.equal(u1Items[0].type, 'setLiked');
  assert.equal(u1Items[0].payload.liked, true);
  assert.equal(u1Items[1].type, 'deletePlaylist');
  assert.equal(u1Items[2].type, 'recordPlay');
  assert.equal(u1Items[2].payload.options.client_event_id, 'ev-1');
  assert.equal(u1Items[3].type, 'recordPlay');
  assert.equal(u1Items[3].payload.options.client_event_id, 'ev-2');

  await outbox.clearUser('u1');
  assert.equal((await outbox.list('u1')).length, 0);
  assert.equal((await outbox.list('u2')).length, 1, 'clearUser must not wipe another user');
});

test('offlineStore.metaFromSong preserves album, language, and year on iOS; desktop.js and main.js preserve language and year on Windows', () => {
  const offlineSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline.js'), 'utf8');
  const desktopSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

  assert.match(offlineSrc, /const metaFromSong =[\s\S]*?album:[\s\S]*?language:[\s\S]*?year:/);
  assert.match(desktopSrc, /(?:api\.downloadTrack\(\{|const buildPayload = \(url\) => \(\{)[\s\S]*?language:[\s\S]*?year:[\s\S]*?api\.downloadTrack\(/);
  assert.match(mainSrc, /normalizedLanguage[\s\S]*?normalizedYear[\s\S]*?language:\s*normalizedLanguage[\s\S]*?year:\s*normalizedYear/);
});

test('cloudLibrary enqueues offline/failed mutations, drains FIFO before load on reconnect, and clears outbox on signOutAndPurgeAll', async () => {
  const { sandbox: offlineSandbox } = loadOfflineStoreSandbox({ withIndexedDB: false });
  const stateSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');

  const storage = new Map();
  let isOffline = true;
  const calls = [];
  let failNextSetLiked = false;

  const listeners = new Map();
  const sandbox = {
    window: {
      __dtunesIsOffline: () => isOffline,
      cloudOutbox: offlineSandbox.window.cloudOutbox,
      offlineStore: offlineSandbox.window.offlineStore,
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      removeEventListener: () => {},
      dispatchEvent: () => {},
      location: { origin: 'https://tunes.d-verse.in', pathname: '/', search: '', hash: '' },
      dverse: {
        isConfigured: () => true,
        getSession: async () => ({ user: { id: 'user-abc', email: 'a@b.com' } }),
        onAuthStateChange: () => {},
        signOut: async () => {},
        dtunes: {
          setLiked: async (song, liked) => {
            if (failNextSetLiked) {
              failNextSetLiked = false;
              return false; // retryable false return
            }
            calls.push({ op: 'setLiked', id: song.id, liked });
            return true;
          },
          setLibrary: async (song, inLib) => {
            calls.push({ op: 'setLibrary', id: song.id, inLib });
            return true;
          },
          recordPlay: async (song, opts) => {
            calls.push({ op: 'recordPlay', id: song.id, duration_ms: opts.duration_ms, client_event_id: opts.client_event_id });
            return true;
          },
          setSavedAlbum: async (album, saved) => {
            calls.push({ op: 'setSavedAlbum', id: album.id, saved });
            return true;
          },
          setFollowedArtist: async (artist, followed) => {
            calls.push({ op: 'setFollowedArtist', id: artist.id, followed });
            return true;
          },
          savePlaylist: async (name, tracks) => {
            calls.push({ op: 'savePlaylist', name, count: tracks.length });
            return true;
          },
          deletePlaylist: async (name) => {
            calls.push({ op: 'deletePlaylist', name });
            return true;
          },
        },
      },
    },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      visibilityState: 'visible',
      body: { classList: { remove: () => {}, add: () => {}, toggle: () => {} } },
      documentElement: { style: { setProperty: () => {} }, setAttribute: () => {} },
    },
    navigator: { get onLine() { return !isOffline; }, userAgent: 'Mozilla/5.0' },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      clear: () => storage.clear(),
    },
    audio: { paused: false, pause: () => {}, removeAttribute: () => {}, load: () => {} },
    ui: {
      setPlayerLoading: () => {},
      updateProfileUI: () => {},
      renderPlaylists: () => {},
      renderLibraryLists: () => {},
      renderQueue: () => {},
      renderHistory: () => {},
      updatePlayBtn: () => {},
      switchView: () => {},
      showToast: () => {},
    },
    crypto: { randomUUID: () => 'uuid-test-1234' },
    console,
    Date,
    Math,
    Map,
    Set,
    Array,
    Object,
    JSON,
    Promise,
    Number,
    String,
    Boolean,
    setTimeout: (fn) => { const t = setTimeout(fn, 0); if (t.unref) t.unref(); return t; },
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(stateSrc, ctx, { filename: 'state.js' });
  const vmState = vm.runInContext('state', ctx);

  const cl = sandbox.window.cloudLibrary;
  const ls = sandbox.window.listeningSession;
  cl.session = { user: { id: 'user-abc' } };
  cl._loadedUserId = 'user-abc';
  let loadCalledCount = 0;
  cl.load = async () => {
    calls.push({ op: 'cloudLibrary.load' });
    loadCalledCount += 1;
  };
  cl.connectRealtime = () => {};
  cl.disconnectRealtime = () => {};
  cl.updateUI = () => {};
  cl.setStatus = () => {};
  cl.markLocalSnapshotSynced = () => {};
  cl.captureLocalSnapshot = () => ({});

  // While offline, enqueue mutations and a >= 5s listening session
  cl.setLiked({ id: 't1', name: 'Song 1' }, true);
  cl.setLibrary({ id: 't1', name: 'Song 1' }, true);
  cl.setSavedAlbum({ id: 'alb1', title: 'Album 1' }, true);
  cl.setFollowedArtist({ id: 'art1', name: 'Artist 1' }, true);
  vmState.playlists['Offline Mix'] = [{ id: 't1', name: 'Song 1' }];
  cl.savePlaylist('Offline Mix');

  ls.start({ id: 't1', name: 'Song 1', artist: 'Artist 1', language: 'hindi', album: 'Album 1', year: '2024' });
  ls.accumulatedMs = 15000;
  ls.lastUpdate = Date.now();
  ls.finalize();

  // Wait a tick for async enqueue promises
  await new Promise((r) => setTimeout(r, 20));
  const pendingBefore = await offlineSandbox.window.cloudOutbox.list('user-abc');
  assert.equal(pendingBefore.length, 6, 'all 6 offline mutations including listeningSession play must be queued');
  assert.equal(calls.length, 0, 'no cloud calls should fire while offline');

  // Reconnect: flushOutbox must run FIFO BEFORE cloudLibrary.load(), bypassing _loadedUserId guard
  isOffline = false;
  await cl.handleReconnect();

  assert.equal(loadCalledCount, 1, 'cloudLibrary.load must run after reconnect flush even when _loadedUserId matched');
  assert.equal(calls[calls.length - 1].op, 'cloudLibrary.load', 'cloudLibrary.load must happen AFTER outbox flush');
  assert.equal(calls[0].op, 'setLiked');
  assert.equal(calls[5].op, 'recordPlay');
  assert.equal(calls[5].duration_ms, 15000);
  assert.equal(calls[5].client_event_id, 'uuid-test-1234');
  assert.equal((await offlineSandbox.window.cloudOutbox.list('user-abc')).length, 0, 'outbox must be empty after flush');

  // Online retryable failure (dverse returns false) must enqueue
  failNextSetLiked = true;
  cl.setLiked({ id: 't2', name: 'Song 2' }, true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await offlineSandbox.window.cloudOutbox.list('user-abc')).length, 1, 'false return must enqueue for retry');

  // Signing out must clear user-scoped outbox
  await cl.signOutAndPurgeAll();
  assert.equal((await offlineSandbox.window.cloudOutbox.list('user-abc')).length, 0, 'signOutAndPurgeAll must clear outbox');
});
