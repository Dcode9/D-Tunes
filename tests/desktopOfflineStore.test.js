const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const offlineSource = read('src/js/offline.js');
const desktopSource = read('src/js/desktop.js');
const playerSource = read('src/js/player.js');
const uiSource = read('src/js/ui.js');
const contextMenuSource = read('src/js/context-menu.js');

function createMockElement(id = '') {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        max: 100,
        style: { setProperty: () => {} },
        offsetWidth: 220,
        offsetHeight: 280,
        offsetParent: null,
        nextElementSibling: null,
        classList: {
            add: (...cls) => cls.forEach((c) => classes.add(c)),
            remove: (...cls) => cls.forEach((c) => classes.delete(c)),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classes.has(c)) classes.delete(c);
                    else classes.add(c);
                } else if (force) {
                    classes.add(c);
                } else {
                    classes.delete(c);
                }
            },
            contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) || null,
        removeAttribute: (k) => attrs.delete(k),
        addEventListener: (evt, fn) => {
            if (!listeners.has(evt)) listeners.set(evt, []);
            listeners.get(evt).push(fn);
        },
        removeEventListener: (evt, fn) => {
            if (!listeners.has(evt)) return;
            listeners.set(evt, listeners.get(evt).filter((f) => f !== fn));
        },
        dispatchEvent: (evt) => {
            const list = listeners.get(evt.type) || [];
            list.forEach((fn) => fn(evt));
        },
        insertBefore: () => {},
        appendChild: () => {},
        remove: () => {},
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: () => []
    };
}

function createDesktopApi(initialTracks = []) {
    const store = new Map();
    initialTracks.forEach((t) => store.set(String(t.id), { ...t }));
    const calls = {
        list: 0,
        download: [],
        delete: []
    };
    return {
        calls,
        store,
        api: {
            isDesktopApp: true,
            listOfflineTracks: async () => {
                calls.list += 1;
                return Array.from(store.values()).map((t) => ({ ...t }));
            },
            downloadTrack: async (data) => {
                calls.download.push(data);
                const size = 2048000;
                const entry = {
                    id: String(data.id),
                    name: data.name || 'Unknown Track',
                    artist: data.artist || '',
                    album: data.album || '',
                    img: `dtunes-media://art/${data.id}`,
                    duration: Number(data.duration) || 0,
                    file: `${data.id}.dtune`,
                    size,
                    downloadedAt: Date.now()
                };
                store.set(entry.id, entry);
                return { success: true, id: entry.id, name: entry.name, size };
            },
            deleteOfflineTrack: async (id) => {
                calls.delete.push(String(id));
                store.delete(String(id));
                return { success: true };
            },
            checkNetwork: async () => false,
            onNetworkStatusChanged: () => () => {}
        }
    };
}

function createOfflineStoreContext(options = {}) {
    const sandbox = {
        console,
        setTimeout: options.setTimeout || setTimeout,
        clearTimeout: options.clearTimeout || clearTimeout,
        crypto: globalThis.crypto,
        fetch: options.fetch || (async () => { throw new Error('fetch not stubbed'); }),
        Blob: globalThis.Blob,
        URL: { createObjectURL: (blob) => `blob:dtunes/${blob.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        Uint8Array,
        ArrayBuffer,
        Map,
        Set,
        Date,
        JSON,
        Math,
        Number,
        String,
        Object,
        Array,
        Error,
        Promise,
        RegExp,
        Boolean,
        isNaN,
        parseInt,
        encodeURIComponent,
        decodeURIComponent,
        electronAPI: options.electronAPI
    };
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(`${offlineSource}\n;window.__loadedOfflineStore = offlineStore;`, context, { filename: 'offline.js' });
    return { context, store: context.__loadedOfflineStore };
}

test('Desktop offlineStore: hydrates native .dtune tracks, merges legacy IDB without duplicates, and resolves URLs', async () => {
    const desktop = createDesktopApi([
        {
            id: 'native-1',
            name: 'Native Song 1',
            artist: 'Artist A',
            img: 'dtunes-media://art/native-1',
            duration: 210,
            size: 3500000,
            downloadedAt: Date.parse('2026-05-01T10:00:00Z')
        },
        {
            id: 'shared-1',
            name: 'Shared Track (Native)',
            artist: 'Artist S',
            img: 'dtunes-media://art/shared-1',
            duration: 180,
            size: 4000000,
            downloadedAt: Date.parse('2026-05-02T10:00:00Z')
        }
    ]);

    const plain = new Uint8Array(1024).fill(42);
    const { store } = createOfflineStoreContext({
        electronAPI: desktop.api,
        fetch: async () => ({
            ok: true,
            status: 200,
            headers: { get: () => null },
            arrayBuffer: async () => plain.buffer.slice(0)
        })
    });

    // Seed two legacy IndexedDB (memory fallback) records: one unique, one colliding with native shared-1
    const sealed1 = await store._internals.encryptBytes(plain.buffer);
    await store._internals.writeMeta(store._internals.metaKey('legacy-1'), {
        id: 'legacy-1',
        name: 'Legacy IDB Track',
        artist: 'Artist L',
        size: sealed1.bytes.byteLength,
        savedAt: '2026-04-01T00:00:00.000Z',
        source: 'offline'
    });
    // Also write encrypted bytes via download-like internal path by temporarily disabling desktop API
    const { store: idbHelperStore } = createOfflineStoreContext({
        fetch: async () => ({
            ok: true,
            status: 200,
            headers: { get: () => null },
            arrayBuffer: async () => plain.buffer.slice(0)
        })
    });
    assert.equal(idbHelperStore.isDesktopBackend(), false);

    // Seed colliding meta for shared-1 with a different legacy size
    await store._internals.writeMeta(store._internals.metaKey('shared-1'), {
        id: 'shared-1',
        name: 'Shared Track (Legacy)',
        artist: 'Artist S',
        size: 999999,
        savedAt: '2026-03-01T00:00:00.000Z',
        source: 'offline'
    });

    let changeEvents = 0;
    store.onChange(() => { changeEvents += 1; });

    await store.init();

    assert.equal(store.isDesktopBackend(), true);
    assert.equal(store.supported(), true);
    assert.ok(changeEvents >= 1, 'init must notify listeners');

    // isDownloaded checks native, shared, legacy, and object with saavn_id
    assert.equal(store.isDownloaded('native-1'), true);
    assert.equal(store.isDownloaded('shared-1'), true);
    assert.equal(store.isDownloaded('legacy-1'), true);
    assert.equal(store.isDownloaded({ saavn_id: 'native-1', id: 'other' }), true);
    assert.equal(store.isDownloaded('not-downloaded'), false);

    // usage must deduplicate shared-1 and use native size (4000000), not legacy size (999999)
    const usage = store.usage();
    assert.equal(usage.count, 3);
    assert.equal(usage.bytes, 3500000 + 4000000 + sealed1.bytes.byteLength);

    // list must contain 3 unique IDs with native metadata winning for shared-1
    const list = await store.list();
    assert.equal(list.length, 3);
    const ids = list.map((item) => item.id);
    assert.equal(new Set(ids).size, 3, 'list must not contain duplicate IDs');
    const sharedMeta = await store.getMeta('shared-1');
    assert.equal(sharedMeta.name, 'Shared Track (Native)');
    assert.equal(sharedMeta.backend, 'desktop');

    // URL resolution returns dtunes-media://track/<id> for native desktop tracks
    assert.equal(await store.getPlayUrl('native-1'), 'dtunes-media://track/native-1');
    assert.equal(store.getPlayUrlSync('native-1'), 'dtunes-media://track/native-1');
    assert.equal(
        await store.resolvePlayUrl({ saavn_id: 'native-1', id: 'alt', url: 'https://example.com/live.mp4' }),
        'dtunes-media://track/native-1'
    );
    assert.equal(
        await store.resolvePlayUrl({ id: 'streaming-only', url: 'https://example.com/live.mp4' }),
        'https://example.com/live.mp4'
    );
});

test('Desktop offlineStore: download and remove delegate to electronAPI and clean up legacy IDB records', async () => {
    const desktop = createDesktopApi([]);
    const { store } = createOfflineStoreContext({
        electronAPI: desktop.api,
        setTimeout: (fn) => { fn(); return 0; }
    });

    await store.init();
    assert.equal(store.usage().count, 0);

    const observedCounts = [];
    store.onChange((s) => observedCounts.push(s.usage().count));

    const meta = await store.download({
        saavn_id: 'track-42',
        id: 'local-42',
        name: 'Desktop Song',
        artist: 'Desktop Artist',
        img: 'https://cdn.example.com/art.jpg',
        duration: 240,
        url: 'https://aac.saavncdn.com/track42.mp4'
    });

    assert.equal(desktop.calls.download.length, 1);
    assert.equal(desktop.calls.download[0].id, 'track-42');
    assert.equal(meta.id, 'track-42');
    assert.equal(meta.img, 'dtunes-media://art/track-42');
    assert.equal(store.isDownloaded('track-42'), true);
    assert.equal(store.getPlayUrlSync('track-42'), 'dtunes-media://track/track-42');
    assert.equal(store.usage().count, 1);
    assert.equal(store.usage().bytes, 2048000);
    assert.ok(observedCounts.includes(1));

    // Also seed a legacy IndexedDB meta for the same ID to verify remove cleans up both
    await store._internals.writeMeta(store._internals.metaKey('track-42'), {
        id: 'track-42',
        name: 'Legacy Duplicate',
        size: 100
    });

    await store.remove('track-42');

    assert.deepEqual(desktop.calls.delete, ['track-42']);
    assert.equal(store.isDownloaded('track-42'), false);
    assert.equal(store.getPlayUrlSync('track-42'), null);
    assert.equal(store.usage().count, 0);
    assert.equal(store.usage().bytes, 0);
    assert.equal(await store.getMeta('track-42'), null);
    assert.deepEqual(await store.list(), []);
});

test('Desktop player integration: offline gating, dtunes-media playback, queue skipping, and error/stall recovery', async () => {
    const desktop = createDesktopApi([
        {
            id: 'dl-1',
            name: 'Downloaded One',
            artist: 'Artist 1',
            img: 'dtunes-media://art/dl-1',
            duration: 200,
            size: 1500000,
            downloadedAt: Date.now()
        },
        {
            id: 'dl-2',
            name: 'Downloaded Two',
            artist: 'Artist 2',
            img: 'dtunes-media://art/dl-2',
            duration: 210,
            size: 1600000,
            downloadedAt: Date.now()
        }
    ]);

    const audioListeners = new Map();
    const audio = {
        src: '',
        crossOrigin: null,
        preload: '',
        currentTime: 0,
        duration: 200,
        paused: true,
        loop: false,
        playbackRate: 1,
        error: null,
        volume: 1,
        playCalls: [],
        pauseCalls: 0,
        loadCalls: 0,
        load() { this.loadCalls += 1; },
        play: async function () {
            this.paused = false;
            this.playCalls.push(this.src);
        },
        pause: function () {
            this.paused = true;
            this.pauseCalls += 1;
        },
        setAttribute: () => {},
        removeAttribute: function (attr) {
            if (attr === 'crossorigin') this.crossOrigin = null;
        },
        addEventListener: (evt, fn) => {
            if (!audioListeners.has(evt)) audioListeners.set(evt, []);
            audioListeners.get(evt).push(fn);
        },
        emit: async (evt) => {
            const list = audioListeners.get(evt) || [];
            for (const fn of list) {
                await fn({ type: evt });
            }
        }
    };

    const toasts = [];
    const scheduledTimers = [];
    const songs = new Map();
    const songStore = {
        add: (s) => { const k = `song:${s.saavn_id || s.id}`; songs.set(k, s); return k; },
        set: (k, s) => songs.set(k, s),
        get: (k) => songs.get(k)
    };

    const state = {
        queue: [],
        userQueue: [],
        idx: 0,
        currentTrack: null,
        playing: false,
        loading: false,
        loaded: false,
        repeat: 0,
        shuffle: false,
        playHistory: [],
        likedIds: [],
        likedArtists: [],
        playlists: {},
        quality: 'high'
    };

    const winListeners = new Map();
    const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout: (fn, ms) => {
            const entry = { fn, ms, cleared: false };
            scheduledTimers.push(entry);
            return entry;
        },
        clearTimeout: (entry) => { if (entry) entry.cleared = true; },
        setInterval: () => 0,
        clearInterval: () => {},
        crypto: globalThis.crypto,
        Blob: globalThis.Blob,
        URL: { createObjectURL: (b) => `blob:dtunes/${b.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        Audio: class Audio { constructor() { this.src = ''; } setAttribute() {} load() {} },
        navigator: { onLine: false, userAgent: 'Electron/Windows', platform: 'Win32', maxTouchPoints: 0 },
        location: { protocol: 'file:', hostname: '' },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        document: {
            readyState: 'complete',
            getElementById: (id) => (id === 'audio-el' ? audio : createMockElement(id)),
            querySelectorAll: () => [],
            body: createMockElement('body'),
            addEventListener: () => {}
        },
        addEventListener: (evt, fn) => {
            if (!winListeners.has(evt)) winListeners.set(evt, []);
            winListeners.get(evt).push(fn);
        },
        removeEventListener: () => {},
        dispatchEvent: (evt) => {
            (winListeners.get(evt.type) || []).forEach((fn) => fn(evt));
        },
        electronAPI: desktop.api,
        __dtunesIsOffline: () => true,
        FALLBACK_ART: 'DTunes.svg',
        state,
        songStore,
        isAudioContextInitialized: true,
        audioContext: { state: 'running', resume: async () => {} },
        setupAudioContext: () => {},
        applyEqualizer: () => {},
        currentProgress: 0,
        recommendationEvents: {
            maybeRecordSkip: () => {},
            contextForTrack: () => ({ source: 'home' }),
            record: () => {}
        },
        persist: { save: () => {}, load: () => {} },
        homeView: {
            renderRecentlyPlayed: () => {},
            autoplayNextIntelligentTracks: async () => false
        },
        jiosaavnAPI: {
            isStreamingUrl: (u) => Boolean(u && (u.startsWith('http://') || u.startsWith('https://'))),
            getSong: async () => { throw new Error('Network should not be called offline'); },
            searchSongs: async () => { throw new Error('Network should not be called offline'); }
        },
        switchToNextApi: () => false,
        utils: {
            formatTime: () => '0:00',
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? '')
        },
        ui: {
            updateMetadata: () => {},
            setPlayerLoading: () => {},
            updatePlayBtn: () => {},
            renderQueue: () => {},
            renderHistory: () => {},
            enableControls: () => {},
            createCard: () => '',
            showToast: (msg, type) => toasts.push({ msg, type })
        },
        Uint8Array, ArrayBuffer, Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, isNaN, parseInt, encodeURIComponent, decodeURIComponent
    };
    sandbox.window = sandbox;

    const context = vm.createContext(sandbox);
    vm.runInContext(offlineSource, context, { filename: 'offline.js' });
    vm.runInContext(playerSource, context, { filename: 'player.js' });
    const playDirectBeforeDesktop = context.window.player.playDirect;
    vm.runInContext(desktopSource, context, { filename: 'desktop.js' });

    // Verify desktop.js did NOT monkey-patch player.playDirect
    assert.equal(context.window.player.playDirect, playDirectBeforeDesktop, 'desktop.js must not monkey-patch player.playDirect');
    assert.equal(context.window.jiosaavnAPI.isStreamingUrl('dtunes-media://track/dl-1'), true);

    await context.window.offlineStore.init();

    // 1. playSongById plays native downloaded track via dtunes-media://track/dl-1
    const dl1 = { saavn_id: 'dl-1', id: 'local-dl-1', name: 'Downloaded One', artist: 'Artist 1', img: 'https://remote/img.jpg', duration: 200 };
    const uncached = { id: 'online-1', name: 'Online Only', artist: 'Artist X', url: 'https://remote/stream.mp4' };
    const dl2 = { id: 'dl-2', name: 'Downloaded Two', artist: 'Artist 2', duration: 210 };

    const dl1Key = songStore.add(dl1);
    const uncachedKey = songStore.add(uncached);

    context.window.playSongById(dl1Key);
    await new Promise((r) => setImmediate(r));

    assert.equal(audio.src, 'dtunes-media://track/dl-1');
    assert.equal(state.playing, true);
    assert.equal(state.currentTrack.img, 'dtunes-media://art/dl-1');
    assert.equal(toasts.length, 0, 'playing a native desktop download offline must not show an offline warning toast');

    // 2. playSongById blocks undownloaded track while offline
    context.window.playSongById(uncachedKey);
    assert.ok(toasts.some((t) => /not downloaded/i.test(t.msg)), 'undownloaded track must be blocked with warning toast');

    // 3. player.next and player.prev skip uncached tracks in a mixed queue
    state.queue = [dl1, uncached, dl2];
    state.idx = 0;
    audio.currentTime = 0;

    context.window.player.next();
    await new Promise((r) => setImmediate(r));
    assert.equal(state.idx, 2, 'player.next must skip uncached track at index 1');
    assert.equal(audio.src, 'dtunes-media://track/dl-2');

    audio.currentTime = 0;
    context.window.player.prev();
    await new Promise((r) => setImmediate(r));
    assert.equal(state.idx, 0, 'player.prev must skip uncached track at index 1 and return to index 0');
    assert.equal(audio.src, 'dtunes-media://track/dl-1');

    // 4. recoverFromAudioError must NOT pause native desktop track with an offline warning
    toasts.length = 0;
    audio.pauseCalls = 0;
    audio.error = { code: 2 }; // MEDIA_ERR_NETWORK
    state.playing = true;
    state.currentTrack = dl1;
    await audio.emit('error');
    assert.equal(audio.pauseCalls, 0, 'error recovery must not pause native desktop download');
    assert.equal(toasts.filter((t) => /streaming paused/i.test(t.msg)).length, 0);
    assert.equal(audio.src, 'dtunes-media://track/dl-1');

    // 5. waiting / stalled timer must NOT pause native desktop track
    scheduledTimers.length = 0;
    await audio.emit('stalled');
    const stallTimer = scheduledTimers.find((t) => t.ms === 1800 && !t.cleared);
    assert.ok(stallTimer, 'stalled handler schedules 1800ms timer');
    stallTimer.fn();
    assert.equal(audio.pauseCalls, 0, 'stalled timer must not pause native desktop download');
    assert.equal(state.playing, true);

    // Contrast: stalled timer DOES pause an undownloaded track while offline
    state.currentTrack = uncached;
    scheduledTimers.length = 0;
    await audio.emit('waiting');
    const uncachedStallTimer = scheduledTimers.find((t) => t.ms === 1800 && !t.cleared);
    uncachedStallTimer.fn();
    assert.equal(audio.pauseCalls, 1, 'stalled timer must pause undownloaded stream while offline');
    assert.equal(state.playing, false);
});

test('Desktop UI & context-menu: cards, pills, Library Downloads, Downloaded Songs shelf, and onChange updates', async () => {
    const desktop = createDesktopApi([
        {
            id: 'dl-100',
            name: 'Offline Anthem',
            artist: 'Desktop Band',
            img: 'dtunes-media://art/dl-100',
            duration: 195,
            size: 5242880,
            downloadedAt: Date.parse('2026-06-01T12:00:00Z')
        }
    ]);

    const elements = new Map();
    const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, createMockElement(id));
        return elements.get(id);
    };

    const songs = new Map();
    const songStore = {
        add: (s) => { const k = `song:${s.saavn_id || s.id}`; songs.set(k, s); return k; },
        set: (k, s) => songs.set(k, s),
        get: (k) => songs.get(k)
    };

    const state = {
        currentTrack: null,
        playing: false,
        likedIds: [],
        likedSongs: [],
        likedArtists: [],
        playHistory: [],
        playlists: {},
        queue: [],
        userQueue: []
    };

    const winListeners = new Map();
    const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout: (fn) => { fn(); return 0; },
        clearTimeout: () => {},
        requestAnimationFrame: (fn) => { fn(); return 0; },
        setInterval: () => 0,
        clearInterval: () => {},
        crypto: globalThis.crypto,
        Blob: globalThis.Blob,
        URL: { createObjectURL: (b) => `blob:dtunes/${b.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        navigator: { onLine: false },
        location: { protocol: 'file:', hostname: '' },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        document: {
            readyState: 'complete',
            getElementById: (id) => getEl(id),
            createElement: (tag) => createMockElement(tag),
            querySelectorAll: () => [],
            documentElement: { style: { setProperty: () => {} } },
            body: createMockElement('body'),
            addEventListener: () => {}
        },
        addEventListener: (evt, fn) => {
            if (!winListeners.has(evt)) winListeners.set(evt, []);
            winListeners.get(evt).push(fn);
        },
        removeEventListener: () => {},
        dispatchEvent: (evt) => {
            (winListeners.get(evt.type) || []).forEach((fn) => fn(evt));
        },
        electronAPI: desktop.api,
        __dtunesIsOffline: () => true,
        FALLBACK_ART: 'DTunes.svg',
        state,
        songStore,
        updateMarquees: () => {},
        setupShelfNavButtons: () => {},
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? '').replace(/'/g, "\\'"),
            formatRelativeTime: () => 'now'
        },
        deviceMode: { isMobileUI: () => false },
        player: {
            likeSong: () => {},
            addNext: () => {},
            addToQueue: () => {},
            isLiked: () => false,
            isInLibrary: () => false,
            isDisliked: () => false,
            playDirect: () => {}
        },
        Uint8Array, ArrayBuffer, Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, isNaN, parseInt, encodeURIComponent, decodeURIComponent
    };
    sandbox.window = sandbox;

    const context = vm.createContext(sandbox);
    vm.runInContext(offlineSource, context, { filename: 'offline.js' });
    vm.runInContext(`${contextMenuSource}\n;window.__ctxMenu = ctxMenu;`, context, { filename: 'context-menu.js' });
    vm.runInContext(uiSource, context, { filename: 'ui.js' });
    vm.runInContext(desktopSource, context, { filename: 'desktop.js' });

    const { ui, offlineStore } = context.window;

    // Trigger startup hydration (simulating concurrent offlineStore.init())
    await offlineStore.init();
    await new Promise((r) => setImmediate(r));

    const downloadedSong = { saavn_id: 'dl-100', id: 'local-100', name: 'Offline Anthem', artist: 'Desktop Band', img: 'dtunes-media://art/dl-100' };
    const uncachedSong = { id: 'uncached-1', name: 'Online Track', artist: 'Web Band', img: 'https://remote/a.jpg' };

    // isOfflineUnavailable
    assert.equal(ui.isOfflineUnavailable(downloadedSong), false);
    assert.equal(ui.isOfflineUnavailable(uncachedSong), true);

    // All 5 UI card/pill renderers render native desktop downloads unlocked and uncached tracks locked
    for (const [label, renderFn] of [
        ['createCard', (s) => ui.createCard(s)],
        ['createPlayerListPill', (s) => ui.createPlayerListPill(s, "playSongById('x')", 'queue')],
        ['createSongPill', (s) => ui.createSongPill(s, "playSongById('x')", 'downloads')],
        ['createListRow', (s) => ui.createListRow(s)],
        ['createForYouCard', (s) => ui.createForYouCard(s)]
    ]) {
        const unlockedHtml = renderFn(downloadedSong);
        assert.equal(unlockedHtml.includes('Not downloaded'), false, `${label} must not lock native desktop download`);
        const lockedHtml = renderFn(uncachedSong);
        assert.equal(lockedHtml.includes('Not downloaded'), true, `${label} must lock undownloaded track offline`);
    }

    // Library Downloads list and stats updated automatically via offlineStore.onChange
    assert.equal(getEl('lib-count-downloads').textContent, 1);
    assert.equal(getEl('card-downloads-count').textContent, '1 offline track');
    assert.equal(getEl('card-downloads-storage').textContent, '5.0 MB');
    assert.ok(getEl('library-downloads').innerHTML.includes('Offline Anthem'));
    assert.equal(getEl('library-downloads').innerHTML.includes('Not downloaded'), false);
    assert.ok(getEl('library-downloads-storage').textContent.includes('1 saved'));
    assert.ok(getEl('library-downloads-storage').textContent.includes('5.0 MB'));

    // Downloaded Songs shelf on Home view updated automatically via offlineStore.onChange
    assert.equal(getEl('downloaded-songs-count').textContent, '1 song');
    assert.ok(getEl('downloaded-songs-grid').innerHTML.includes('Offline Anthem'));
    assert.equal(getEl('downloaded-songs-grid').innerHTML.includes('Not downloaded'), false);

    // Context menu normalizes saavn_id || id for desktop offline label
    const storeId = songStore.add(downloadedSong);
    context.window.__ctxMenu.showSong({ clientX: 10, clientY: 10 }, storeId);
    assert.equal(getEl('cm-download-label').textContent, 'Remove offline download');

    // Deleting via dtunesDeleteOffline delegates to offlineStore and re-renders both Library and Downloaded Songs shelf
    await context.window.dtunesDeleteOffline(downloadedSong);
    await new Promise((r) => setImmediate(r));
    assert.equal(offlineStore.isDownloaded('dl-100'), false);
    assert.equal(getEl('lib-count-downloads').textContent, 0);
    assert.equal(getEl('downloaded-songs-count').textContent, '0 songs');
});
