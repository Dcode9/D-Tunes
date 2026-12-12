const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const offlineSrc = read('src/js/offline.js');
const desktopSrc = read('src/js/desktop.js');
const uiSrc = read('src/js/ui.js');
const playerSrc = read('src/js/player.js');
const contextMenuSrc = read('src/js/context-menu.js');
const aiHubSrc = read('src/js/ai-hub.js');

function bufferResponse(bytes) {
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    };
}

function createOfflineSandbox(options = {}) {
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: options.fetch || (async () => { throw new Error('unexpected network fetch'); }),
        Blob: globalThis.Blob,
        URL: {
            createObjectURL: (blob) => `blob:dtunes/${blob.size}/${Math.random().toString(36).slice(2, 6)}`,
            revokeObjectURL: () => {}
        },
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
        FALLBACK_ART: 'DTunes.svg'
    };
    if (options.electronAPI) {
        sandbox.electronAPI = options.electronAPI;
    }
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(offlineSrc, context, { filename: 'offline.js' });
    return { context, offlineStore: context.window.offlineStore };
}

function createMockElectronApi(initialEntries = []) {
    const entries = new Map(initialEntries.map((e) => [String(e.id), { ...e }]));
    const calls = { list: 0, download: [], remove: [] };
    return {
        calls,
        entries,
        api: {
            isDesktopApp: true,
            platform: 'windows',
            listOfflineTracks: async () => {
                calls.list += 1;
                return Array.from(entries.values());
            },
            downloadTrack: async (payload) => {
                calls.download.push(payload);
                const id = String(payload.id);
                const entry = {
                    id,
                    name: payload.name || 'Unknown Track',
                    artist: payload.artist || '',
                    album: payload.album || '',
                    img: `dtunes-media://art/${id}`,
                    duration: Number(payload.duration) || 0,
                    file: `${id}.dtune`,
                    size: 1024 * 512,
                    downloadedAt: Date.now()
                };
                entries.set(id, entry);
                return { success: true, id, name: entry.name, size: entry.size };
            },
            deleteOfflineTrack: async (id) => {
                calls.remove.push(String(id));
                entries.delete(String(id));
                return { success: true };
            }
        }
    };
}

test('Unified offlineStore: loads native Electron index, merges & deduplicates with IndexedDB preferring native', async () => {
    const plain = new Uint8Array(2048).map((_, i) => (i * 13) % 251);
    const mock = createMockElectronApi([
        {
            id: 'native-1',
            name: 'Native Song',
            artist: 'Native Artist',
            img: 'dtunes-media://art/native-1',
            duration: 210,
            size: 5000000,
            downloadedAt: 1700000002000
        },
        {
            id: 'shared-1',
            name: 'Shared Native Version',
            artist: 'Shared Artist',
            img: 'dtunes-media://art/shared-1',
            duration: 180,
            size: 4000000,
            downloadedAt: 1700000003000
        }
    ]);

    // First seed IndexedDB (in-memory fallback) without electronAPI so legacy tracks exist
    const { context, offlineStore } = createOfflineSandbox({
        fetch: async () => bufferResponse(plain)
    });
    await offlineStore.init();
    await offlineStore.download({ id: 'idb-1', name: 'Legacy IDB Song', artist: 'IDB Artist', url: 'https://cdn.example.com/idb1.mp4' });
    await offlineStore.download({ id: 'shared-1', name: 'Shared IDB Version', artist: 'Shared Artist', url: 'https://cdn.example.com/shared.mp4' });

    const idb1Size = (await offlineStore.getMeta('idb-1')).size;
    assert.equal(offlineStore.usage().count, 2);

    // Now attach native Electron IPC and re-init
    context.window.electronAPI = mock.api;
    const changeEvents = [];
    offlineStore.onChange((store) => changeEvents.push(store.usage()));

    await offlineStore.init();

    assert.equal(offlineStore.isDownloaded('native-1'), true);
    assert.equal(offlineStore.isDownloaded('shared-1'), true);
    assert.equal(offlineStore.isDownloaded('idb-1'), true);
    assert.equal(offlineStore.isDownloaded('missing'), false);

    // Deduplicated count: native-1, shared-1 (native preferred), idb-1 = 3
    const usage = offlineStore.usage();
    assert.equal(usage.count, 3);
    assert.equal(usage.bytes, 5000000 + 4000000 + idb1Size);
    assert.ok(changeEvents.length >= 1, 'init must emit onChange');

    // Playback URLs: native -> dtunes-media://track/{id}, IDB -> blob:
    assert.equal(offlineStore.getPlayUrlSync('native-1'), 'dtunes-media://track/native-1');
    assert.equal(await offlineStore.getPlayUrl('native-1'), 'dtunes-media://track/native-1');
    assert.equal(offlineStore.getPlayUrlSync('shared-1'), 'dtunes-media://track/shared-1');
    assert.equal(await offlineStore.getPlayUrl('shared-1'), 'dtunes-media://track/shared-1');
    const idbUrl = await offlineStore.getPlayUrl('idb-1');
    assert.ok(String(idbUrl).startsWith('blob:'), 'legacy IndexedDB track must still decrypt to blob URL');

    // Merged list prefers native entry for shared-1
    const listed = await offlineStore.list();
    assert.equal(listed.length, 3);
    const sharedEntry = listed.find((t) => t.id === 'shared-1');
    assert.equal(sharedEntry.name, 'Shared Native Version');
    assert.equal(sharedEntry.provider, 'native');

    // Deleting legacy IDB track works alongside native downloads
    await offlineStore.remove('idb-1');
    assert.equal(offlineStore.isDownloaded('idb-1'), false);
    assert.equal(offlineStore.isDownloaded('native-1'), true);
    assert.equal(offlineStore.usage().count, 2);
});

test('Unified offlineStore: routes download and remove to native IPC first on desktop and emits onChange', async () => {
    const mock = createMockElectronApi([]);
    let fetchCalled = false;
    const { offlineStore } = createOfflineSandbox({
        electronAPI: mock.api,
        fetch: async () => {
            fetchCalled = true;
            throw new Error('fetch should not be called when native IPC is present');
        }
    });

    await offlineStore.init();
    assert.equal(offlineStore.usage().count, 0);

    let onChangeCount = 0;
    offlineStore.onChange(() => { onChangeCount += 1; });

    const saved = await offlineStore.download({
        id: 'track-42',
        name: 'Desktop Hit',
        artist: 'Desktop Artist',
        img: 'https://cdn.example.com/art.jpg',
        duration: 245,
        url: 'https://cdn.example.com/track42.mp4'
    });

    assert.equal(fetchCalled, false, 'native desktop download must not fetch in renderer');
    assert.equal(mock.calls.download.length, 1);
    assert.equal(mock.calls.download[0].id, 'track-42');
    assert.equal(saved.id, 'track-42');
    assert.equal(saved.url, 'dtunes-media://track/track-42');
    assert.equal(offlineStore.isDownloaded('track-42'), true);
    assert.equal(offlineStore.usage().count, 1);
    assert.equal(offlineStore.usage().bytes, 1024 * 512);
    assert.ok(onChangeCount >= 2, 'download must emit onChange notifications');

    // Native refresh emits onChange
    const beforeRefresh = onChangeCount;
    await offlineStore.refresh();
    assert.ok(onChangeCount > beforeRefresh, 'refresh must emit onChange');

    // Remove deletes via IPC and clears index
    const beforeRemove = onChangeCount;
    await offlineStore.remove('track-42');
    assert.deepEqual(mock.calls.remove, ['track-42']);
    assert.equal(offlineStore.isDownloaded('track-42'), false);
    assert.equal(offlineStore.usage().count, 0);
    assert.ok(onChangeCount > beforeRemove, 'remove must emit onChange');
});

test('Desktop integration: delegates dtunes* globals to offlineStore, removes playDirect wrapper, and refreshes shelf on change', async () => {
    const mock = createMockElectronApi([
        { id: 'n1', name: 'Offline One', artist: 'Artist One', img: 'dtunes-media://art/n1', duration: 200, size: 3000000, downloadedAt: 1700000001000 }
    ]);

    const elements = new Map();
    const makeEl = (id) => {
        const classes = new Set();
        return {
            id,
            innerHTML: '',
            textContent: '',
            style: {},
            classList: {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
                contains: (c) => classes.has(c)
            },
            addEventListener: () => {},
            insertBefore: () => {},
            appendChild: () => {}
        };
    };
    ['section-downloaded-songs', 'downloaded-songs-grid', 'downloaded-songs-count', 'downloaded-songs-actions', 'offline-mode-banner', 'section-trending', 'section-ai-hub', 'view-home']
        .forEach((id) => elements.set(id, makeEl(id)));

    const playedTracks = [];
    const originalPlayDirect = function (track) { playedTracks.push(track); };
    const toasts = [];
    const songStoreMap = new Map();

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        crypto: globalThis.crypto,
        electronAPI: mock.api,
        navigator: { onLine: false },
        location: { protocol: 'https:', hostname: 'tunes.d-verse.in' },
        CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
        addEventListener: () => {},
        dispatchEvent: () => {},
        document: {
            readyState: 'complete',
            getElementById: (id) => elements.get(id) || null,
            addEventListener: () => {}
        },
        localStorage: { getItem: () => null, setItem: () => {} },
        state: { queue: [], userQueue: [], idx: 0, shuffle: false, repeat: 0 },
        songStore: { set: (k, v) => songStoreMap.set(k, v), get: (k) => songStoreMap.get(k) },
        player: { playDirect: originalPlayDirect, setVolume: () => {}, toggleShuffle: () => {}, toggleRepeat: () => {} },
        jiosaavnAPI: { isStreamingUrl: (u) => Boolean(u && /^https?:\/\//.test(u)) },
        ui: {
            showToast: (msg, type) => toasts.push({ msg, type }),
            createCard: (song) => `<div data-card-id="${song.id}">${song.name}</div>`,
            renderQueue: () => {},
            updateShuffleBtn: () => {}
        },
        Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean,
        encodeURIComponent, decodeURIComponent, FALLBACK_ART: 'DTunes.svg'
    };
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);

    vm.runInContext(offlineSrc, context, { filename: 'offline.js' });
    vm.runInContext(desktopSrc, context, { filename: 'desktop.js' });

    // Wait for boot() refreshOfflineList promise
    await context.window.dtunesRefreshOfflineList();

    // playDirect must NOT be wrapped by desktop.js
    assert.strictEqual(context.window.player.playDirect, originalPlayDirect, 'desktop.js must not wrap player.playDirect');
    assert.equal(context.window.jiosaavnAPI.isStreamingUrl('dtunes-media://track/n1'), true);

    // Globals delegate to offlineStore
    assert.equal(context.window.dtunesIsOfflineTrack('n1'), true);
    assert.equal(context.window.dtunesOfflineList().length, 1);
    assert.ok(elements.get('downloaded-songs-grid').innerHTML.includes('Offline One'));

    // dtunesPlayAllDownloaded queues and plays
    context.window.dtunesPlayAllDownloaded(false);
    assert.equal(playedTracks.length, 1);
    assert.equal(playedTracks[0].id, 'n1');
    assert.equal(playedTracks[0].url, 'dtunes-media://track/n1');

    // dtunesDownloadTrack delegates to offlineStore.download -> native IPC -> refreshes shelf
    await context.window.dtunesDownloadTrack({
        id: 'n2',
        name: 'Offline Two',
        artist: 'Artist Two',
        url: 'https://cdn.example.com/n2.mp4'
    });
    assert.equal(context.window.offlineStore.isDownloaded('n2'), true);
    assert.equal(context.window.dtunesIsOfflineTrack('n2'), true);
    assert.ok(elements.get('downloaded-songs-grid').innerHTML.includes('Offline Two'));

    // dtunesDeleteOffline delegates to offlineStore.remove -> native IPC -> refreshes shelf
    await context.window.dtunesDeleteOffline('n1');
    assert.equal(context.window.offlineStore.isDownloaded('n1'), false);
    assert.equal(elements.get('downloaded-songs-grid').innerHTML.includes('Offline One'), false);
});

test('UI & Context Menu: native downloads appear active offline, populate Library Downloads/stats, and toggle via offlineStore', async () => {
    const mock = createMockElectronApi([
        { id: 'nat-1', name: 'Midnight Rain', artist: 'Singer A', img: 'dtunes-media://art/nat-1', duration: 195, size: 2048000, downloadedAt: 1700000005000 }
    ]);

    const elements = new Map();
    const makeEl = (id) => {
        const classes = new Set();
        return {
            id,
            innerHTML: '',
            textContent: '',
            style: {},
            onclick: null,
            classList: {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
                contains: (c) => classes.has(c)
            }
        };
    };
    [
        'library-downloads', 'library-downloads-storage', 'library-stats-text',
        'lib-count-playlists', 'lib-count-liked', 'lib-count-artists', 'lib-count-downloads',
        'card-liked-count', 'card-downloads-count', 'card-downloads-storage',
        'section-playlists-count', 'section-liked-count', 'section-artists-count',
        'context-menu', 'cm-play-next', 'cm-add-queue', 'cm-add-playlist',
        'cm-like-song', 'cm-add-library', 'cm-download', 'cm-download-label',
        'cm-pl-play', 'cm-pl-delete', 'cm-song-options', 'cm-playlist-options'
    ].forEach((id) => elements.set(id, makeEl(id)));

    const songMap = new Map();
    const songStore = {
        add: (s) => { const k = `song:${s.id}`; songMap.set(k, s); return k; },
        get: (k) => songMap.get(k),
        set: (k, v) => songMap.set(k, v)
    };

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        electronAPI: mock.api,
        isDTunesDesktop: true,
        __dtunesIsOffline: () => true,
        __dtunesIsOnline: () => false,
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: () => {},
        removeEventListener: () => {},
        document: {
            getElementById: (id) => elements.get(id) || null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            documentElement: { style: { setProperty: () => {} } },
            body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } }
        },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        FALLBACK_ART: 'DTunes.svg',
        state: { currentTrack: null, playing: false, playlists: {}, likedIds: [], likedArtists: [], playHistory: [] },
        songStore,
        updateMarquees: () => {},
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? '').replace(/'/g, "\\'"),
            formatRelativeTime: () => 'now'
        },
        deviceMode: { isMobileUI: () => false },
        player: {
            isLiked: () => false,
            isInLibrary: () => false,
            isDisliked: () => false,
            likeSong: () => {},
            addNext: () => {},
            addToQueue: () => {}
        },
        Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean,
        encodeURIComponent, decodeURIComponent
    };
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);

    vm.runInContext(offlineSrc, context, { filename: 'offline.js' });
    vm.runInContext(uiSrc, context, { filename: 'ui.js' });
    vm.runInContext(`${contextMenuSrc}\n;window.ctxMenu = ctxMenu;`, context, { filename: 'context-menu.js' });

    const { offlineStore, ui } = context.window;
    context.window.ctxMenu.init();

    // Initializing offlineStore should trigger onChange -> ui.updateLibraryStats & ui.renderDownloads automatically
    await offlineStore.init();
    await new Promise((r) => setTimeout(r, 10));

    const nativeSong = { id: 'nat-1', name: 'Midnight Rain', artist: 'Singer A', img: 'dtunes-media://art/nat-1' };
    const onlineOnlySong = { id: 'web-9', name: 'Online Only', artist: 'Singer B', img: 'https://cdn.example.com/b.jpg' };

    // Gating & card rendering
    assert.equal(ui.isOfflineUnavailable(nativeSong), false);
    assert.equal(ui.isOfflineUnavailable(onlineOnlySong), true);

    const activeCard = ui.createCard(nativeSong);
    assert.equal(activeCard.includes('aria-disabled="true"'), false);
    assert.equal(activeCard.includes('Not downloaded'), false);
    assert.ok(activeCard.includes('playSongById('));

    // Library stats & Downloads view updated automatically via onChange
    assert.equal(elements.get('lib-count-downloads').textContent, 1);
    assert.equal(elements.get('card-downloads-count').textContent, '1 offline track');
    assert.equal(elements.get('card-downloads-storage').textContent, offlineStore.formatBytes(2048000));
    assert.ok(elements.get('library-downloads').innerHTML.includes('Midnight Rain'));

    // Context menu reads status via offlineStore
    const natKey = songStore.add(nativeSong);
    context.window.ctxMenu.showSong({ clientX: 50, clientY: 50 }, natKey);
    assert.equal(elements.get('cm-download-label').textContent, 'Remove offline download');

    // Clicking cm-download removes via offlineStore (even without dtunesDeleteOffline)
    elements.get('cm-download').onclick();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(offlineStore.isDownloaded('nat-1'), false);
    assert.equal(elements.get('lib-count-downloads').textContent, 0);
    assert.ok(elements.get('library-downloads').innerHTML.includes('Nothing saved offline yet'));
});

test('Player: plays native downloads offline via dtunes-media://, skips uncached tracks in mixed queue, and never pauses offline tracks on error/stall', async () => {
    const mock = createMockElectronApi([
        { id: 'dl-1', name: 'Track One', artist: 'A', img: 'dtunes-media://art/dl-1', duration: 180, size: 1000000, downloadedAt: 1700000001000 },
        { id: 'dl-3', name: 'Track Three', artist: 'C', img: 'dtunes-media://art/dl-3', duration: 200, size: 1200000, downloadedAt: 1700000002000 }
    ]);

    const audioListeners = new Map();
    let playCount = 0;
    let pauseCount = 0;
    const audioEl = {
        src: '',
        crossOrigin: null,
        preload: '',
        loop: false,
        paused: true,
        ended: false,
        currentTime: 0,
        duration: 180,
        volume: 1,
        playbackRate: 1,
        error: null,
        addEventListener: (evt, fn) => {
            if (!audioListeners.has(evt)) audioListeners.set(evt, []);
            audioListeners.get(evt).push(fn);
        },
        setAttribute: () => {},
        removeAttribute: () => {},
        load: () => {},
        play: async () => { playCount += 1; audioEl.paused = false; },
        pause: () => { pauseCount += 1; audioEl.paused = true; }
    };

    const scheduledTimeouts = [];
    const fakeSetTimeout = (fn, ms) => {
        const entry = { fn, ms, cleared: false };
        scheduledTimeouts.push(entry);
        return entry;
    };
    const fakeClearTimeout = (entry) => { if (entry) entry.cleared = true; };

    let getSongCalls = 0;
    let lyricsCalls = 0;
    const toasts = [];
    const songMap = new Map();

    const sandbox = {
        console,
        Audio: class Audio { constructor() { this.src = ''; } setAttribute() {} load() {} },
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        crypto: globalThis.crypto,
        electronAPI: mock.api,
        __dtunesIsOffline: () => true,
        __dtunesIsOnline: () => false,
        navigator: { onLine: false },
        addEventListener: () => {},
        document: {
            addEventListener: () => {},
            getElementById: (id) => {
                if (id === 'audio-el') return audioEl;
                if (String(id).startsWith('view-')) return { classList: { contains: () => true, add: () => {}, remove: () => {} } };
                return null;
            },
            body: { classList: { add: () => {}, remove: () => {}, contains: () => false } }
        },
        localStorage: { getItem: () => null, setItem: () => {} },
        FALLBACK_ART: 'DTunes.svg',
        isAudioContextInitialized: true,
        audioContext: null,
        setupAudioContext: () => {},
        applyEqualizer: () => {},
        state: {
            currentTrack: null,
            playing: false,
            loading: false,
            loaded: false,
            userPaused: false,
            queue: [
                { id: 'dl-1', name: 'Track One', artist: 'A', duration: 180 },
                { id: 'online-2', name: 'Track Two', artist: 'B', duration: 190 },
                { id: 'dl-3', name: 'Track Three', artist: 'C', duration: 200 }
            ],
            userQueue: [],
            idx: 0,
            shuffle: false,
            repeat: 0,
            playHistory: [],
            likedIds: [],
            libraryIds: [],
            dislikedSongs: []
        },
        songStore: {
            add: (s) => { const k = `song:${s.id}`; songMap.set(k, s); return k; },
            get: (k) => songMap.get(k)
        },
        jiosaavnAPI: {
            isStreamingUrl: (u) => Boolean(u && (/^https?:\/\//.test(u) || String(u).startsWith('dtunes-media://'))),
            getSong: async () => { getSongCalls += 1; return null; }
        },
        lyricsManager: {
            fetchLyricsForTrack: () => { lyricsCalls += 1; }
        },
        recommendationEvents: {
            maybeRecordSkip: () => {},
            record: () => {},
            contextForTrack: () => ({ source: 'home' })
        },
        persist: { save: () => {} },
        ui: {
            updateMetadata: () => {},
            setPlayerLoading: () => {},
            updatePlayBtn: () => {},
            renderQueue: () => {},
            renderHistory: () => {},
            enableControls: () => {},
            showToast: (msg, type) => toasts.push({ msg, type })
        },
        utils: { formatTime: () => '0:00' },
        homeView: { renderRecentlyPlayed: () => {} },
        Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean,
        encodeURIComponent, decodeURIComponent
    };
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);

    vm.runInContext(offlineSrc, context, { filename: 'offline.js' });
    vm.runInContext(`${playerSrc}\n;window.player = player;`, context, { filename: 'player.js' });

    await context.window.offlineStore.init();

    // 1. playSongById plays native download via dtunes-media:// without metadata or lyrics network calls
    const dl1Key = sandbox.songStore.add(sandbox.state.queue[0]);
    context.window.playSongById(dl1Key);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(audioEl.src, 'dtunes-media://track/dl-1');
    assert.equal(sandbox.state.playing, true);
    assert.equal(sandbox.state.currentTrack.img, 'dtunes-media://art/dl-1');
    assert.equal(getSongCalls, 0, 'must not call jiosaavnAPI.getSong for dtunes-media:// track');
    assert.equal(lyricsCalls, 0, 'must not call lyricsManager.fetchLyricsForTrack for dtunes-media:// track');

    // 2. player.next() skips online-2 and plays dl-3
    context.window.player.next();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sandbox.state.idx, 2);
    assert.equal(audioEl.src, 'dtunes-media://track/dl-3');

    // 3. player.prev() skips online-2 and returns to dl-1
    audioEl.currentTime = 0;
    context.window.player.prev();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sandbox.state.idx, 0);
    assert.equal(audioEl.src, 'dtunes-media://track/dl-1');

    // 4. waiting/stalled 1800ms timer must NOT pause native offline track
    const pausesBeforeStall = pauseCount;
    (audioListeners.get('waiting') || []).forEach((fn) => fn());
    const stallTimers = scheduledTimeouts.filter((t) => t.ms === 1800 && !t.cleared);
    assert.ok(stallTimers.length >= 1, 'waiting handler should schedule 1800ms stall check');
    stallTimers.forEach((t) => t.fn());
    assert.equal(pauseCount, pausesBeforeStall, 'native offline track must not be paused on waiting/stalled');
    assert.equal(sandbox.state.playing, true);

    // 5. recoverFromAudioError must NOT pause native offline track and must recover via offlineStore.getPlayUrl
    const playsBeforeError = playCount;
    audioEl.error = { code: 2 };
    const errorHandlers = audioListeners.get('error') || [];
    for (const fn of errorHandlers) await fn();
    assert.equal(pauseCount, pausesBeforeStall, 'recoverFromAudioError must not pause native offline track');
    assert.ok(playCount > playsBeforeError, 'recoverFromAudioError must retry playback via dtunes-media://');
    assert.equal(audioEl.src, 'dtunes-media://track/dl-1');
});

test('ai-hub renderOfflineHome: reads unified list directly from offlineStore.list() without dtunesOfflineList', async () => {
    assert.equal(
        aiHubSrc.includes('window.dtunesOfflineList'),
        false,
        'ai-hub.js should no longer manually merge window.dtunesOfflineList'
    );
});
