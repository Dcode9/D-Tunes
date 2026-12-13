const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { rebuildTasteProfile } = require('../lib/recommendationEngine');

function createStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
        setItem: (k, v) => { map.set(String(k), String(v)); },
        removeItem: (k) => { map.delete(String(k)); },
        clear: () => { map.clear(); },
        get length() { return map.size; },
        key: (i) => Array.from(map.keys())[i] ?? null,
        _map: map
    };
}

/**
 * Lightweight in-memory IndexedDB mock supporting DB version upgrades,
 * objectStores with keyPath or out-of-line keys, createIndex, get/put/delete/getAll/getAllKeys/clear.
 */
function createMockIndexedDB(initialDbs = {}) {
    const dbs = new Map();
    for (const [name, spec] of Object.entries(initialDbs)) {
        const stores = new Map();
        for (const [storeName, storeSpec] of Object.entries(spec.stores || {})) {
            stores.set(storeName, {
                keyPath: storeSpec.keyPath || null,
                indexes: new Set(storeSpec.indexes || []),
                records: new Map(Object.entries(storeSpec.records || {}))
            });
        }
        dbs.set(name, { version: spec.version || 1, stores });
    }

    const makeReq = (executor) => {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
            try {
                req.result = executor();
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
            } catch (err) {
                req.error = err;
                if (typeof req.onerror === 'function') req.onerror({ target: req });
            }
        });
        return req;
    };

    return {
        _dbs: dbs,
        open(name, version = 1) {
            const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => {
                let dbState = dbs.get(name);
                const needsUpgrade = !dbState || version > dbState.version;
                if (!dbState) {
                    dbState = { version, stores: new Map() };
                    dbs.set(name, dbState);
                }

                const dbHandle = {
                    name,
                    version,
                    objectStoreNames: {
                        contains: (storeName) => dbState.stores.has(storeName)
                    },
                    createObjectStore: (storeName, opts = {}) => {
                        const storeData = { keyPath: opts.keyPath || null, indexes: new Set(), records: new Map() };
                        dbState.stores.set(storeName, storeData);
                        return {
                            createIndex: (idxName) => { storeData.indexes.add(idxName); }
                        };
                    },
                    transaction: (storeNames) => {
                        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
                        const tx = {
                            oncomplete: null,
                            onerror: null,
                            onabort: null,
                            objectStore: (storeName) => {
                                if (!names.includes(storeName) || !dbState.stores.has(storeName)) {
                                    throw new Error(`Object store not found: ${storeName}`);
                                }
                                const storeData = dbState.stores.get(storeName);
                                return {
                                    get: (k) => makeReq(() => storeData.records.get(String(k))),
                                    getAll: () => makeReq(() => Array.from(storeData.records.values())),
                                    getAllKeys: () => makeReq(() => Array.from(storeData.records.keys())),
                                    put: (val, outKey) => makeReq(() => {
                                        const k = storeData.keyPath ? String(val[storeData.keyPath]) : String(outKey);
                                        storeData.records.set(k, val);
                                        return k;
                                    }),
                                    delete: (k) => makeReq(() => {
                                        storeData.records.delete(String(k));
                                    }),
                                    clear: () => makeReq(() => {
                                        storeData.records.clear();
                                    })
                                };
                            }
                        };
                        setTimeout(() => {
                            if (typeof tx.oncomplete === 'function') tx.oncomplete();
                        }, 0);
                        return tx;
                    }
                };

                req.result = dbHandle;
                if (needsUpgrade) {
                    dbState.version = version;
                    if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
                }
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
            });
            return req;
        }
    };
}

function createWindowEvents() {
    const listeners = new Map();
    return {
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatchEvent(evt) {
            const type = typeof evt === 'string' ? evt : evt.type;
            const set = listeners.get(type);
            if (!set) return;
            for (const fn of Array.from(set)) fn(typeof evt === 'string' ? { type: evt } : evt);
        },
        _listeners: listeners
    };
}

function loadOfflineModule(options = {}) {
    const localStorage = options.localStorage || createStorage();
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: options.fetch || (async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array(32).buffer })),
        Blob: globalThis.Blob,
        URL: { createObjectURL: (blob) => `blob:dtunes/${blob.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        localStorage,
        indexedDB: options.indexedDB,
        navigator: options.navigator || { onLine: true },
        Uint8Array, ArrayBuffer, Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, isNaN, parseInt
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(read('src/js/offline.js'), ctx, { filename: 'offline.js' });
    return {
        offlineStore: ctx.window.offlineStore,
        offlineOutbox: ctx.window.offlineOutbox,
        localStorage,
        window: ctx.window
    };
}

function loadIntegratedRuntime(options = {}) {
    const localStorage = options.localStorage || createStorage();
    const sessionStorage = createStorage();
    const events = createWindowEvents();
    const statusHistory = [];
    const aiHomeCalls = [];
    const elements = new Map();
    if (options.mountAiHub !== false) {
        elements.set('ai-hub-container', { innerHTML: '', classList: { add() {}, remove() {}, contains: () => false }, querySelector: () => null });
    }

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: options.fetch || (async () => ({ ok: true, status: 201, json: async () => ({ ok: true }) })),
        Blob: globalThis.Blob,
        URL: { createObjectURL: () => 'blob:dtunes/1', revokeObjectURL: () => {} },
        URLSearchParams,
        AbortController: globalThis.AbortController,
        AbortSignal: globalThis.AbortSignal,
        CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        localStorage,
        sessionStorage,
        indexedDB: options.indexedDB,
        navigator: options.navigator || { onLine: true },
        document: {
            visibilityState: 'visible',
            body: { classList: { add() {}, remove() {} } },
            getElementById: (id) => elements.get(id) || null,
            addEventListener: () => {}
        },
        audio: { paused: false, pause() {}, removeAttribute() {}, load() {} },
        FALLBACK_ART: 'DTunes.svg',
        ui: {
            renderPlaylists() {},
            renderLibraryLists() {},
            renderQueue() {},
            renderHistory() {},
            updatePlayBtn() {},
            updateProfileUI() {},
            setPlayerLoading() {},
            switchView() {},
            showToast() {}
        },
        homeView: {
            renderRecentlyPlayed() {},
            renderDiscoverSection() {}
        },
        dverse: options.dverse,
        addEventListener: events.addEventListener,
        removeEventListener: events.removeEventListener,
        dispatchEvent: events.dispatchEvent,
        Uint8Array, ArrayBuffer, Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, isNaN, parseInt
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);

    vm.runInContext(read('src/js/recommendationClient.js'), ctx, { filename: 'recommendationClient.js' });
    vm.runInContext(read('src/js/state.js'), ctx, { filename: 'state.js' });
    vm.runInContext(read('src/js/offline.js'), ctx, { filename: 'offline.js' });

    const origSetStatus = ctx.window.cloudLibrary.setStatus;
    ctx.window.cloudLibrary.setStatus = (msg) => {
        statusHistory.push(msg);
        return origSetStatus(msg);
    };
    ctx.window.aiHome = {
        renderAIHome: async (force) => { aiHomeCalls.push(Boolean(force)); }
    };

    return {
        window: ctx.window,
        cloudLibrary: ctx.window.cloudLibrary,
        listeningSession: ctx.window.listeningSession,
        offlineStore: ctx.window.offlineStore,
        offlineOutbox: ctx.window.offlineOutbox,
        recommendationClient: ctx.window.recommendationClient,
        state: ctx.state,
        songStore: ctx.songStore,
        localStorage,
        statusHistory,
        aiHomeCalls
    };
}

test('IndexedDB v1 -> v2 upgrade preserves existing encrypted tracks and master key while creating outbox store', async () => {
    const existingTrack = { id: 'track-1', iv: new Uint8Array(12), bytes: new Uint8Array(16).buffer, mime: 'audio/mp4' };
    const existingKey = { type: 'secret', algorithm: { name: 'AES-GCM', length: 256 } };
    const existingMeta = { id: 'track-1', name: 'Old Track', artist: 'Artist', size: 16 };

    const mockIdb = createMockIndexedDB({
        'dtunes-offline': {
            version: 1,
            stores: {
                tracks: { keyPath: 'id', records: { 'track-1': existingTrack } },
                meta: { records: { 'master-key': existingKey, 'meta:track-1': existingMeta } }
            }
        }
    });

    const { offlineStore, offlineOutbox } = loadOfflineModule({ indexedDB: mockIdb });
    await offlineStore.init();

    const dbState = mockIdb._dbs.get('dtunes-offline');
    assert.equal(dbState.version, 2, 'dtunes-offline should upgrade cleanly to v2');
    assert.ok(dbState.stores.has('outbox'), 'outbox objectStore must be created');
    assert.ok(dbState.stores.get('outbox').indexes.has('createdAt'));
    assert.ok(dbState.stores.get('outbox').indexes.has('coalesceKey'));
    assert.ok(dbState.stores.get('outbox').indexes.has('userId'));

    // Existing data preserved
    assert.deepEqual(await offlineStore._internals.readTrack('track-1'), existingTrack);
    assert.equal(await offlineStore.getMeta('track-1'), existingMeta);
    assert.equal(dbState.stores.get('meta').records.get('master-key'), existingKey);

    // Enqueue an outbox entry and confirm offlineStore.clear() does NOT wipe outbox
    await offlineOutbox.enqueue({ type: 'setLiked', userId: 'u1', coalesceKey: 'like:u1:track-1', payload: { song: { id: 'track-1' }, liked: true } });
    await offlineStore.clear();
    assert.equal(await offlineOutbox.count('u1'), 1, 'clearing downloads must not delete queued outbox mutations');
});

test('Bounded localStorage fallback persists outbox items across reloads when IndexedDB is unavailable', async () => {
    const sharedStorage = createStorage();
    const first = loadOfflineModule({ indexedDB: undefined, localStorage: sharedStorage });

    await first.offlineOutbox.enqueue({
        type: 'setLiked',
        userId: 'u1',
        coalesceKey: 'like:u1:song-1',
        payload: { song: { id: 'song-1', name: 'Song 1' }, liked: true }
    });

    // Simulate app restart with a fresh module instance reading the same localStorage
    const second = loadOfflineModule({ indexedDB: undefined, localStorage: sharedStorage });
    const items = await second.offlineOutbox.list('u1');
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'setLiked');
    assert.equal(items[0].payload.liked, true);
});

test('Web and Windows desktop downloads preserve and hydrate language, album, year, primary_artists, and featured_artists', async () => {
    const richSong = {
        id: 'saavn-kesariya',
        name: 'Kesariya',
        title: 'Kesariya',
        artist: 'Arijit Singh',
        primary_artists: 'Arijit Singh',
        featured_artists: 'Pritam, Amitabh Bhattacharya',
        album: 'Brahmastra',
        language: 'hindi',
        year: '2022',
        duration: 268,
        img: 'https://cdn.example/kesariya.jpg',
        url: 'https://cdn.example/kesariya.m4a'
    };

    // 1. Web offlineStore
    const { offlineStore } = loadOfflineModule({
        fetch: async () => ({
            ok: true,
            status: 200,
            headers: { get: () => null },
            arrayBuffer: async () => new Uint8Array(64).buffer
        })
    });
    await offlineStore.init();
    const savedMeta = await offlineStore.download(richSong);
    assert.equal(savedMeta.language, 'hindi');
    assert.equal(savedMeta.album, 'Brahmastra');
    assert.equal(savedMeta.year, '2022');
    assert.equal(savedMeta.primary_artists, 'Arijit Singh');
    assert.equal(savedMeta.featured_artists, 'Pritam, Amitabh Bhattacharya');

    // 2. Windows desktop download + songStore hydration
    let downloadedPayload = null;
    const songStoreMap = new Map();
    const elements = new Map([
        ['section-downloaded-songs', { classList: { add() {}, remove() {} } }],
        ['downloaded-songs-grid', { innerHTML: '' }],
        ['downloaded-songs-count', { textContent: '' }],
        ['downloaded-songs-actions', { classList: { add() {}, remove() {} } }]
    ]);
    const desktopEvents = createWindowEvents();
    const desktopSandbox = {
        console,
        setTimeout,
        clearTimeout,
        navigator: { onLine: false },
        location: { protocol: 'http:', hostname: 'localhost' },
        CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        localStorage: createStorage(),
        document: {
            readyState: 'loading',
            getElementById: (id) => elements.get(id) || null,
            addEventListener: () => {}
        },
        state: { queue: [], userQueue: [], idx: 0, shuffle: false },
        songStore: { set: (k, v) => songStoreMap.set(k, v), get: (k) => songStoreMap.get(k) },
        ui: { createCard: () => '', showToast: () => {}, renderQueue: () => {}, updateShuffleBtn: () => {} },
        player: { playDirect: () => {} },
        electronAPI: {
            isDesktopApp: true,
            downloadTrack: async (payload) => {
                downloadedPayload = payload;
                return { success: true, id: payload.id, name: payload.name };
            },
            listOfflineTracks: async () => (downloadedPayload ? [downloadedPayload] : [])
        },
        addEventListener: desktopEvents.addEventListener,
        dispatchEvent: desktopEvents.dispatchEvent,
        Set, Map, Array, Object, String, Number, Boolean, Date, JSON, Promise, RegExp, encodeURIComponent
    };
    desktopSandbox.window = desktopSandbox;
    const dCtx = vm.createContext(desktopSandbox);
    vm.runInContext(read('src/js/desktop.js'), dCtx, { filename: 'desktop.js' });

    await dCtx.window.dtunesDownloadTrack(richSong);
    assert.ok(downloadedPayload, 'desktop downloadTrack IPC must be called');
    assert.equal(downloadedPayload.language, 'hindi');
    assert.equal(downloadedPayload.album, 'Brahmastra');
    assert.equal(downloadedPayload.year, '2022');
    assert.equal(downloadedPayload.primary_artists, 'Arijit Singh');
    assert.equal(downloadedPayload.featured_artists, 'Pritam, Amitabh Bhattacharya');

    dCtx.window.dtunesRenderDownloadedSongs();
    const hydrated = songStoreMap.get('saavn-kesariya');
    assert.equal(hydrated.language, 'hindi');
    assert.equal(hydrated.album, 'Brahmastra');
    assert.equal(hydrated.year, '2022');
    assert.equal(hydrated.primary_artists, 'Arijit Singh');
    assert.equal(hydrated.featured_artists, 'Pritam, Amitabh Bhattacharya');

    dCtx.window.dtunesPlayAllDownloaded(false);
    assert.equal(desktopSandbox.state.queue[0].language, 'hindi');
    assert.equal(desktopSandbox.state.queue[0].album, 'Brahmastra');
    assert.equal(desktopSandbox.state.queue[0].year, '2022');
    assert.equal(desktopSandbox.state.queue[0].primary_artists, 'Arijit Singh');
    assert.equal(desktopSandbox.state.queue[0].featured_artists, 'Pritam, Amitabh Bhattacharya');

    // 3. Static contract check for main.js offline index persistence
    const mainJs = read('main.js');
    assert.match(mainJs, /language:\s*data\.language/);
    assert.match(mainJs, /year:\s*data\.year/);
    assert.match(mainJs, /primary_artists:\s*data\.primary_artists/);
    assert.match(mainJs, /featured_artists:\s*data\.featured_artists/);
});

test('dverseClient propagates Supabase write errors from recordPlay, setLiked, and setLibrary', async () => {
    const dbError = { message: 'Failed to fetch (offline)' };
    const fakeSupabaseClient = {
        auth: {
            getSession: async () => ({ data: { session: { user: { id: 'u-err' }, access_token: 'tok' } } }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
        },
        from: (table) => ({
            upsert: async () => (table === 'dtunes_tracks' ? { error: null } : { error: dbError }),
            delete: () => ({
                eq: () => ({
                    eq: async () => ({ error: dbError })
                })
            })
        })
    };

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        localStorage: createStorage(),
        sessionStorage: createStorage(),
        location: { origin: 'https://tunes.d-verse.in', href: 'https://tunes.d-verse.in/', search: '', hash: '', pathname: '/' },
        history: { replaceState() {} },
        document: { cookie: '', addEventListener() {}, getElementById: () => null },
        navigator: { onLine: true },
        supabase: { createClient: () => fakeSupabaseClient },
        DVERSE_CONFIG: { supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'anon-key' },
        CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        addEventListener() {},
        dispatchEvent() {},
        URLSearchParams, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, Set, Map
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(read('src/js/dverseClient.js'), ctx, { filename: 'dverseClient.js' });
    await ctx.window.dverse.getSession();

    const song = { id: 'song-err-1', name: 'Test Song', artist: 'Tester' };
    await assert.rejects(() => ctx.window.dverse.dtunes.recordPlay(song, { duration_ms: 9000 }), { message: /Failed to fetch/ });
    await assert.rejects(() => ctx.window.dverse.dtunes.setLiked(song, true), { message: /Failed to fetch/ });
    await assert.rejects(() => ctx.window.dverse.dtunes.setLiked(song, false), { message: /Failed to fetch/ });
    await assert.rejects(() => ctx.window.dverse.dtunes.setLibrary(song, true), { message: /Failed to fetch/ });
    await assert.rejects(() => ctx.window.dverse.dtunes.setLibrary(song, false), { message: /Failed to fetch/ });
});

test('Offline plays >= 5s enqueue with full metadata and timestamps; < 5s ignored; replaying twice produces zero duplicates', async () => {
    const historyTable = new Map(); // keyed by client_event_id (models onConflict: 'client_event_id', ignoreDuplicates: true)
    const mockIdb = createMockIndexedDB();
    const nav = { onLine: false };

    const dverse = {
        ready: () => true,
        getSession: async () => ({ user: { id: 'user-1' } }),
        onAuthStateChange: () => {},
        dtunes: {
            recordPlay: async (song, context) => {
                assert.ok(context.client_event_id, 'client_event_id must be present for idempotency');
                if (!historyTable.has(context.client_event_id)) {
                    historyTable.set(context.client_event_id, { song, context });
                }
            },
            listHistory: async () => [],
            listLikes: async () => [],
            listLibrary: async () => [],
            listPlaylists: async () => [],
            getPlaybackState: async () => null
        }
    };

    const rt = loadIntegratedRuntime({ indexedDB: mockIdb, navigator: nav, dverse });
    // Simulate offline restart: session is null, only dtunes_last_user_id is cached
    rt.localStorage.setItem('dtunes_last_user_id', 'user-1');

    const richTrack = {
        id: 't-offline-1',
        name: 'Tum Hi Ho',
        title: 'Tum Hi Ho',
        artist: 'Arijit Singh',
        primary_artists: 'Arijit Singh',
        featured_artists: 'Mithoon',
        album: 'Aashiqui 2',
        language: 'hindi',
        year: 2013,
        duration: 262
    };

    // Short play (< 5s) must NOT enqueue
    rt.listeningSession.start(richTrack);
    rt.listeningSession.accumulatedMs = 3000;
    rt.listeningSession.isPlaying = false;
    rt.listeningSession.finalize();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await rt.offlineOutbox.count('user-1'), 0);

    // Valid play (>= 5s) MUST enqueue with original duration_ms, started_at, ended_at, client_event_id, and full metadata
    rt.listeningSession.start(richTrack);
    rt.listeningSession.accumulatedMs = 14500;
    rt.listeningSession.isPlaying = false;
    rt.listeningSession.finalize();
    await new Promise((r) => setTimeout(r, 20));

    const queued = await rt.offlineOutbox.list('user-1');
    assert.equal(queued.length, 1);
    assert.equal(queued[0].type, 'recordPlay');
    assert.equal(queued[0].payload.context.duration_ms, 14500);
    assert.ok(queued[0].payload.context.started_at);
    assert.ok(queued[0].payload.context.ended_at);
    assert.ok(queued[0].payload.context.client_event_id);
    assert.equal(queued[0].payload.song.language, 'hindi');
    assert.equal(queued[0].payload.song.album, 'Aashiqui 2');
    assert.equal(queued[0].payload.song.year, 2013);
    assert.equal(queued[0].payload.song.primary_artists, 'Arijit Singh');
    assert.equal(queued[0].payload.song.featured_artists, 'Mithoon');

    // Simulate interrupted reconnect: replay the same batch twice
    const snapshotEntry = { ...queued[0] };
    nav.onLine = true;
    rt.cloudLibrary.session = { user: { id: 'user-1' } };
    await rt.offlineOutbox.flush({ force: true, userId: 'user-1' });
    assert.equal(historyTable.size, 1);

    // Re-insert identical entry (as if crash happened before delete) and flush again
    await rt.offlineOutbox.enqueue(snapshotEntry);
    await rt.offlineOutbox.flush({ force: true, userId: 'user-1' });
    assert.equal(historyTable.size, 1, 'replaying the same outbox batch twice must produce zero duplicate rows');
});

test('Offline likes, unlikes, library removals, and playlist edits coalesce so final intent wins on reconnect', async () => {
    const applied = [];
    const nav = { onLine: false };
    const dverse = {
        ready: () => true,
        getSession: async () => ({ user: { id: 'user-2' } }),
        onAuthStateChange: () => {},
        dtunes: {
            setLiked: async (song, liked) => applied.push(['setLiked', song.id, liked]),
            setLibrary: async (song, inLib) => applied.push(['setLibrary', song.id, inLib]),
            savePlaylist: async (name, songs) => applied.push(['savePlaylist', name, songs.map((s) => s.id)]),
            deletePlaylist: async (name) => applied.push(['deletePlaylist', name]),
            listHistory: async () => [],
            listLikes: async () => [],
            listLibrary: async () => [],
            listPlaylists: async () => [],
            getPlaybackState: async () => null
        }
    };

    const rt = loadIntegratedRuntime({ indexedDB: createMockIndexedDB(), navigator: nav, dverse });
    rt.cloudLibrary.session = { user: { id: 'user-2' } };
    rt.cloudLibrary.rememberUserId('user-2');

    const songA = { id: 'song-a', name: 'Song A' };
    const songB = { id: 'song-b', name: 'Song B' };

    // Repeated conflicting toggles while offline
    rt.cloudLibrary.setLiked(songA, true);
    rt.cloudLibrary.setLiked(songA, false);
    rt.cloudLibrary.setLiked(songA, true);
    rt.cloudLibrary.setLiked(songA, false);

    rt.cloudLibrary.setLibrary(songB, true);
    rt.cloudLibrary.setLibrary(songB, false);

    rt.state.playlists['Roadtrip'] = [songA];
    rt.cloudLibrary.savePlaylist('Roadtrip');
    rt.state.playlists['Roadtrip'] = [songA, songB];
    rt.cloudLibrary.savePlaylist('Roadtrip');
    delete rt.state.playlists['Roadtrip'];
    rt.cloudLibrary.deletePlaylist('Roadtrip');

    rt.cloudLibrary.deletePlaylist('Chill');
    rt.state.playlists['Chill'] = [songB];
    rt.cloudLibrary.savePlaylist('Chill');

    await new Promise((r) => setTimeout(r, 30));
    const items = await rt.offlineOutbox.list('user-2');
    assert.equal(items.length, 4, 'conflicting toggles for the same entity must coalesce');

    // Reconnect and flush
    nav.onLine = true;
    const res = await rt.cloudLibrary.flushOutbox({ force: true, userId: 'user-2' });
    assert.equal(res.replayed, 4);
    assert.equal(res.failed, 0);
    assert.deepEqual(applied, [
        ['setLiked', 'song-a', false],
        ['setLibrary', 'song-b', false],
        ['deletePlaylist', 'Roadtrip'],
        ['savePlaylist', 'Chill', ['song-b']]
    ]);
});

test('Offline recommendation events replay to /api/music/event, backoff on failure, and score non-unknown taste profile fields', async () => {
    const receivedEvents = [];
    let shouldFail = true;
    const nav = { onLine: false };

    const rt = loadIntegratedRuntime({
        indexedDB: createMockIndexedDB(),
        navigator: nav,
        fetch: async (url, init) => {
            assert.equal(url, '/api/music/event');
            if (shouldFail) return { ok: false, status: 503 };
            receivedEvents.push(JSON.parse(init.body));
            return { ok: true, status: 201 };
        }
    });
    rt.cloudLibrary.session = { user: { id: 'user-rec' } };

    const song = {
        id: 'saavn-99',
        name: 'Apna Bana Le',
        artist: 'Arijit Singh',
        primary_artists: 'Arijit Singh',
        featured_artists: 'Sachin-Jigar',
        album: 'Bhediya',
        language: 'hindi',
        year: 2022,
        duration: 261
    };

    await rt.recommendationClient.recordEvent('play_complete', song, { playDurationSeconds: 261 });
    assert.equal(await rt.offlineOutbox.count('user-rec'), 1);

    // Come online, first flush fails -> retained with exponential backoff
    nav.onLine = true;
    const firstAttempt = await rt.offlineOutbox.flush({ force: true, userId: 'user-rec', disableRetryTimer: true });
    assert.equal(firstAttempt.replayed, 0);
    assert.equal(firstAttempt.failed, 1);
    assert.equal(firstAttempt.remaining, 1);

    const afterFail = await rt.offlineOutbox.list('user-rec');
    assert.equal(afterFail[0].attempts, 1);
    assert.ok(afterFail[0].nextRetryAt > Date.now());
    assert.ok(rt.offlineOutbox.computeBackoffMs(1) < rt.offlineOutbox.computeBackoffMs(2));
    assert.ok(rt.offlineOutbox.computeBackoffMs(2) < rt.offlineOutbox.computeBackoffMs(3));

    // Second flush succeeds -> removed from queue
    shouldFail = false;
    const secondAttempt = await rt.offlineOutbox.flush({ force: true, userId: 'user-rec', disableRetryTimer: true });
    assert.equal(secondAttempt.replayed, 1);
    assert.equal(secondAttempt.remaining, 0);
    assert.equal(receivedEvents.length, 1);

    // Feed replayed event into recommendationEngine.rebuildTasteProfile
    const profile = rebuildTasteProfile([{
        event_type: receivedEvents[0].eventType,
        song: receivedEvents[0].song,
        play_duration_seconds: receivedEvents[0].playDurationSeconds,
        song_duration_seconds: receivedEvents[0].songDurationSeconds
    }]);
    assert.ok((profile.language_scores_json.hindi || 0) > 0, 'language score must be non-unknown');
    assert.ok((profile.album_scores_json.Bhediya || 0) > 0, 'album score must be non-unknown');
    assert.ok((profile.decade_scores_json['2020s'] || 0) > 0, 'decade score must be non-unknown');
    assert.equal(profile.language_scores_json.unknown, undefined);
    assert.equal(profile.album_scores_json.unknown, undefined);
});

test('Reconnect via dtunes:network-restored bypasses _loadedUserId, drains outbox before cloud load, updates status, and refreshes AI Home', async () => {
    const order = [];
    const nav = { onLine: true };
    let authCb = null;

    const dverse = {
        isConfigured: true,
        ready: () => true,
        getSession: async () => ({ user: { id: 'user-sync' } }),
        onAuthStateChange: (cb) => { authCb = cb; },
        dtunes: {
            setLiked: async (song, liked) => { order.push(`replay:setLiked:${song.id}:${liked}`); },
            listHistory: async () => { order.push('cloud:listHistory'); return []; },
            listLikes: async () => { order.push('cloud:listLikes'); return []; },
            listLibrary: async () => [],
            listPlaylists: async () => [],
            getPlaybackState: async () => null
        }
    };

    const rt = loadIntegratedRuntime({ indexedDB: createMockIndexedDB(), navigator: nav, dverse });
    await rt.cloudLibrary.init();
    assert.equal(rt.cloudLibrary._loadedUserId, 'user-sync');
    order.length = 0;

    // Go offline and enqueue a mutation
    nav.onLine = false;
    rt.cloudLibrary.setLiked({ id: 's-1', name: 'S1' }, true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await rt.offlineOutbox.count('user-sync'), 1);

    // Trigger reconnect via dtunes:network-restored
    nav.onLine = true;
    rt.window.dispatchEvent(new rt.window.CustomEvent('dtunes:network-restored'));
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(order[0], 'replay:setLiked:s-1:true', 'outbox must drain before cloud library fetch');
    assert.ok(order.includes('cloud:listHistory'), 'cloud library refresh must run after outbox drain');
    assert.ok(rt.aiHomeCalls.includes(true), 'AI Home must refresh with forceRefresh=true after replay');
    assert.ok(rt.statusHistory.some((msg) => /Synced 1 offline change/.test(msg)), 'sync status must surface offline replay completion');

    // Also verify triggerLoadOnce bypasses _loadedUserId when pending outbox items exist
    order.length = 0;
    nav.onLine = false;
    rt.cloudLibrary.setLiked({ id: 's-2', name: 'S2' }, true);
    await new Promise((r) => setTimeout(r, 20));
    nav.onLine = true;
    assert.ok(typeof authCb === 'function');
    await authCb('SIGNED_IN', { user: { id: 'user-sync' } });
    assert.equal(order[0], 'replay:setLiked:s-2:true', 'triggerLoadOnce must bypass _loadedUserId when outbox has pending items');
});

test('Explicit sign-out clears user-scoped outbox entries to prevent cross-account leakage', async () => {
    const rt = loadIntegratedRuntime({
        indexedDB: createMockIndexedDB(),
        navigator: { onLine: false },
        dverse: {
            ready: () => true,
            signOut: async () => {},
            dtunes: {}
        }
    });
    rt.cloudLibrary.session = { user: { id: 'user-A' } };
    rt.cloudLibrary.rememberUserId('user-A');

    await rt.offlineOutbox.enqueue({ type: 'setLiked', userId: 'user-A', coalesceKey: 'like:user-A:s1', payload: { song: { id: 's1' }, liked: true } });
    await rt.offlineOutbox.enqueue({ type: 'recommendationEvent', userId: 'anon_123', payload: { eventType: 'play' } });
    await rt.offlineOutbox.enqueue({ type: 'setLiked', userId: 'user-B', coalesceKey: 'like:user-B:s2', payload: { song: { id: 's2' }, liked: true } });

    await rt.cloudLibrary.signOutAndPurgeAll();

    const remaining = await rt.offlineOutbox.list();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].userId, 'user-B', 'user-A and anonymous entries must be purged without touching other accounts');
});
