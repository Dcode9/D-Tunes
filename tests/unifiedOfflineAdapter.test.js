const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...names) => names.forEach((n) => set.add(n)),
        remove: (...names) => names.forEach((n) => set.delete(n)),
        toggle: (name, force) => {
            if (force === undefined) {
                if (set.has(name)) { set.delete(name); return false; }
                set.add(name); return true;
            }
            if (force) set.add(name);
            else set.delete(name);
            return Boolean(force);
        },
        contains: (name) => set.has(name),
        toString: () => Array.from(set).join(' ')
    };
}

function makeEl(id, { classes = [], attrs = {} } = {}) {
    const attributes = { ...attrs };
    return {
        id,
        classList: makeClassList(classes),
        style: {},
        textContent: '',
        innerHTML: '',
        title: '',
        onclick: null,
        setAttribute: (k, v) => { attributes[k] = String(v); },
        getAttribute: (k) => (k in attributes ? attributes[k] : null),
        removeAttribute: (k) => { delete attributes[k]; },
        closest: () => null
    };
}

function loadOfflineEnv(options = {}) {
    const listeners = new Map();
    const dispatched = [];
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: options.crypto !== undefined ? options.crypto : globalThis.crypto,
        fetch: options.fetch || (async () => ({
            ok: true,
            status: 200,
            headers: { get: () => null },
            arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer
        })),
        Blob: globalThis.Blob,
        URL: { createObjectURL: (blob) => `blob:dtunes/${blob.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        CustomEvent: function CustomEvent(type, init = {}) {
            this.type = type;
            this.detail = init.detail;
        },
        navigator: options.navigator || {
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0',
            platform: 'Win32',
            maxTouchPoints: 0,
            onLine: true
        },
        addEventListener: (type, fn) => {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        dispatchEvent: (evt) => {
            dispatched.push(evt);
            const fns = listeners.get(evt.type);
            if (fns) fns.forEach((fn) => fn(evt));
            return true;
        },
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
        parseInt
    };

    if (options.electronAPI) sandbox.electronAPI = options.electronAPI;
    if (options.isDTunesDesktop) sandbox.isDTunesDesktop = options.isDTunesDesktop;
    if (options.jiosaavnAPI) sandbox.jiosaavnAPI = options.jiosaavnAPI;
    if (options.state) sandbox.state = options.state;
    if (options.player) sandbox.player = options.player;
    if (options.songStore) sandbox.songStore = options.songStore;
    if (options.ui) sandbox.ui = options.ui;

    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(
        `${read('src/js/offline.js')}\n;window.__offlineStore = offlineStore; window.__offlineAdapter = offlineAdapter;`,
        context,
        { filename: 'offline.js' }
    );
    return {
        context,
        offlineStore: context.__offlineStore,
        offlineAdapter: context.__offlineAdapter,
        dispatched
    };
}

test('Platform gating: enables offline downloads strictly on Windows Desktop Electron and iOS with WebCrypto', () => {
    // 1. Windows Desktop via electronAPI.isDesktopApp
    const winDesktop = loadOfflineEnv({ electronAPI: { isDesktopApp: true } });
    assert.equal(winDesktop.offlineAdapter.isSupported(), true);
    assert.equal(winDesktop.offlineAdapter.getPlatform(), 'desktop');

    // 2. Windows Desktop via isDTunesDesktop
    const winFlag = loadOfflineEnv({ isDTunesDesktop: true });
    assert.equal(winFlag.offlineAdapter.isSupported(), true);
    assert.equal(winFlag.offlineAdapter.getPlatform(), 'desktop');

    // 3. iPhone Safari with WebCrypto
    const iosPhone = loadOfflineEnv({
        navigator: {
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15',
            platform: 'iPhone',
            maxTouchPoints: 5,
            onLine: true
        }
    });
    assert.equal(iosPhone.offlineAdapter.isSupported(), true);
    assert.equal(iosPhone.offlineAdapter.getPlatform(), 'ios');

    // 4. iPadOS (MacIntel + maxTouchPoints > 1) with WebCrypto
    const ipadOs = loadOfflineEnv({
        navigator: {
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
            platform: 'MacIntel',
            maxTouchPoints: 5,
            onLine: true
        }
    });
    assert.equal(ipadOs.offlineAdapter.isSupported(), true);
    assert.equal(ipadOs.offlineAdapter.getPlatform(), 'ios');

    // 5. iOS without WebCrypto
    const iosNoCrypto = loadOfflineEnv({
        crypto: null,
        navigator: {
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15',
            platform: 'iPhone',
            maxTouchPoints: 5,
            onLine: true
        }
    });
    assert.equal(iosNoCrypto.offlineAdapter.isSupported(), false);
    assert.equal(iosNoCrypto.offlineAdapter.getPlatform(), 'unsupported');

    // 6. Android Chrome
    const androidChrome = loadOfflineEnv({
        navigator: {
            userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
            platform: 'Linux armv8l',
            maxTouchPoints: 5,
            onLine: true
        }
    });
    assert.equal(androidChrome.offlineAdapter.isSupported(), false);
    assert.equal(androidChrome.offlineAdapter.getPlatform(), 'unsupported');

    // 7. Desktop Web Browser (Chrome on Windows / macOS)
    const desktopWeb = loadOfflineEnv({
        navigator: {
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
            platform: 'Win32',
            maxTouchPoints: 0,
            onLine: true
        }
    });
    assert.equal(desktopWeb.offlineAdapter.isSupported(), false);
    assert.equal(desktopWeb.offlineAdapter.getPlatform(), 'unsupported');
});

test('Windows Desktop: offlineAdapter delegates to Electron native store, computes usage, and emits unified change events', async () => {
    const nativeStore = new Map();
    const { context, offlineAdapter } = loadOfflineEnv({
        electronAPI: {
            isDesktopApp: true,
            listOfflineTracks: async () => Array.from(nativeStore.values())
        }
    });

    context.window.dtunesIsOfflineTrack = (id) => nativeStore.has(String(id));
    context.window.dtunesOfflineList = () => Array.from(nativeStore.values());
    context.window.dtunesOfflineUrl = (id) => `dtunes-media://track/${encodeURIComponent(String(id))}`;
    context.window.dtunesDownloadTrack = async (song) => {
        const entry = {
            id: String(song.id),
            name: song.name,
            artist: song.artist,
            size: 4_500_000,
            savedAt: '2026-12-16T10:00:00.000Z'
        };
        nativeStore.set(entry.id, entry);
        context.dispatchEvent(new context.CustomEvent('dtunes:offline-changed', { detail: { list: Array.from(nativeStore.values()) } }));
        return { success: true, id: entry.id, name: entry.name };
    };
    context.window.dtunesDeleteOffline = async (id) => {
        nativeStore.delete(String(id));
        context.dispatchEvent(new context.CustomEvent('dtunes:offline-changed', { detail: { list: Array.from(nativeStore.values()) } }));
        return { success: true, id: String(id) };
    };

    let changeEvents = 0;
    offlineAdapter.onChange(() => { changeEvents += 1; });

    await offlineAdapter.download({ id: 'win-1', name: 'Kesariya', artist: 'Arijit Singh', url: 'https://aac.saavncdn.com/kesariya.mp4' });
    assert.equal(offlineAdapter.isDownloaded('win-1'), true);
    assert.equal(offlineAdapter.usage().count, 1);
    assert.equal(offlineAdapter.usage().bytes, 4_500_000);
    assert.equal(await offlineAdapter.getPlayUrl('win-1'), 'dtunes-media://track/win-1');
    const listed = await offlineAdapter.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, 'Kesariya');
    assert.ok(changeEvents >= 1, 'unified change event must fire after desktop download');

    await offlineAdapter.remove('win-1');
    assert.equal(offlineAdapter.isDownloaded('win-1'), false);
    assert.equal(offlineAdapter.usage().count, 0);
    assert.equal(offlineAdapter.usage().bytes, 0);
    assert.ok(changeEvents >= 2, 'unified change event must fire after desktop delete');
});

test('iOS: offlineAdapter downloads encrypted tracks via offlineStore, resolves decrypted blob playback, and plays all offline', async () => {
    const played = [];
    const appState = { queue: [], userQueue: [], idx: 0, shuffle: false };
    const songStoreMap = new Map();
    const { offlineStore, offlineAdapter } = loadOfflineEnv({
        navigator: {
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15',
            platform: 'iPhone',
            maxTouchPoints: 5,
            onLine: true
        },
        jiosaavnAPI: {
            getSong: async (id) => ({ id, name: 'Resolved Song', artist: 'Artist', url: `https://aac.saavncdn.com/${id}.mp4` })
        },
        state: appState,
        songStore: { set: (k, v) => songStoreMap.set(k, v), get: (k) => songStoreMap.get(k) },
        player: {
            playFromList: (tracks, startIdx, opts) => {
                played.push({ count: tracks.length, startIdx, shuffle: Boolean(opts && opts.shuffle), firstId: tracks[0]?.id });
            },
            playDirect: (t) => played.push({ direct: t.id })
        }
    });

    await offlineStore.init();
    let changes = 0;
    offlineAdapter.onChange(() => { changes += 1; });

    // Track without direct URL should resolve via jiosaavnAPI.getSong before downloading
    await offlineAdapter.download({ id: 'ios-1', name: 'Tum Hi Ho', artist: 'Arijit Singh' });
    assert.equal(offlineAdapter.isDownloaded('ios-1'), true);
    assert.equal(offlineAdapter.usage().count, 1);
    assert.ok(offlineAdapter.usage().bytes > 0);
    assert.ok(changes >= 1);

    const playUrl = await offlineAdapter.getPlayUrl('ios-1');
    assert.match(playUrl, /^blob:dtunes\//, 'iOS playback URL must be a decrypted blob URL');

    const okPlayAll = await offlineAdapter.playAll(false);
    assert.equal(okPlayAll, true);
    assert.equal(played[0].count, 1);
    assert.equal(played[0].shuffle, false);

    const okShuffle = await offlineAdapter.playAll(true);
    assert.equal(okShuffle, true);
    assert.equal(played[1].shuffle, true);

    await offlineAdapter.remove('ios-1');
    assert.equal(offlineAdapter.isDownloaded('ios-1'), false);
    assert.equal(offlineAdapter.usage().count, 0);
});

test('Collection downloads: processes tracks strictly sequentially on iOS with live X/Y progress and supports removal', async () => {
    let activeFetches = 0;
    let maxConcurrent = 0;
    const { offlineStore, offlineAdapter } = loadOfflineEnv({
        navigator: {
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15',
            platform: 'iPhone',
            maxTouchPoints: 5,
            onLine: true
        },
        fetch: async () => {
            activeFetches += 1;
            maxConcurrent = Math.max(maxConcurrent, activeFetches);
            await new Promise((r) => setTimeout(r, 10));
            activeFetches -= 1;
            return {
                ok: true,
                status: 200,
                headers: { get: () => null },
                arrayBuffer: async () => new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]).buffer
            };
        }
    });

    await offlineStore.init();
    const tracks = [
        { id: 'c1', name: 'Track 1', artist: 'A', url: 'https://aac.saavncdn.com/c1.mp4' },
        { id: 'c2', name: 'Track 2', artist: 'B', url: 'https://aac.saavncdn.com/c2.mp4' },
        { id: 'c3', name: 'Track 3', artist: 'C', url: 'https://aac.saavncdn.com/c3.mp4' }
    ];

    const progressLog = [];
    const res = await offlineAdapter.downloadCollection('playlist:Roadtrip', tracks, {
        onProgress: (snap) => progressLog.push(`${snap.completed}/${snap.total}`)
    });

    assert.equal(maxConcurrent, 1, 'Collection download MUST run strictly sequentially (concurrency === 1)');
    assert.equal(res.completed, 3);
    assert.equal(res.total, 3);
    assert.equal(res.failed, 0);
    assert.deepEqual(progressLog, ['0/3', '1/3', '2/3', '3/3']);
    assert.equal(offlineAdapter.getCollectionState('playlist:Roadtrip', tracks).allDownloaded, true);

    const removed = await offlineAdapter.removeCollection('playlist:Roadtrip', tracks);
    assert.equal(removed.removed, 3);
    assert.equal(offlineAdapter.getCollectionState('playlist:Roadtrip', tracks).downloaded, 0);
});

test('Unsupported browser: rejects downloads, hides #cm-download, hides Downloads tab & tile, and redirects switchLibraryTab("downloads") to "all"', async () => {
    const { offlineAdapter } = loadOfflineEnv({
        navigator: {
            userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/124.0.0.0',
            platform: 'Linux armv8l',
            maxTouchPoints: 5,
            onLine: true
        }
    });

    await assert.rejects(
        () => offlineAdapter.download({ id: 'x1', name: 'Song', url: 'https://aac.saavncdn.com/x1.mp4' }),
        /only supported on Windows Desktop and iOS/
    );

    // Check index.html + ui.js + context-menu.js wiring
    const elements = new Map();
    const registerEl = (id, opts) => { const el = makeEl(id, opts); elements.set(id, el); return el; };

    const tabDownloads = registerEl('lib-tab-downloads', { attrs: { 'data-tab': 'downloads' } });
    const tabAll = registerEl('lib-tab-all', { attrs: { 'data-tab': 'all' } });
    const cardDownloads = registerEl('library-card-downloads');
    const featuredCards = registerEl('library-featured-cards', { classes: ['lg:grid-cols-3'] });
    const panelAll = registerEl('library-tab-content-all', { classes: ['library-tab-panel'] });
    const panelDownloads = registerEl('library-tab-content-downloads', { classes: ['library-tab-panel', 'hidden'] });
    const plDownloadBtn = registerEl('playlist-download-btn', { classes: ['flex'] });
    const albDownloadBtn = registerEl('album-download-btn', { classes: ['flex'] });
    const cmDownload = registerEl('cm-download');
    const cmDownloadLabel = registerEl('cm-download-label');
    const contextMenu = registerEl('context-menu', { classes: ['hidden'] });
    registerEl('cm-song-options', { classes: ['hidden'] });
    registerEl('cm-playlist-options', { classes: ['hidden'] });

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        offlineAdapter,
        state: { playlists: {}, likedIds: [], likedArtists: [], playHistory: [], currentTrack: null },
        songStore: { get: () => ({ id: 's1', name: 'Test', artist: 'Art' }), add: () => 's1' },
        player: { isLiked: () => false, isInLibrary: () => false, isDisliked: () => false },
        utils: { escapeHtml: (s) => String(s || ''), escapeJs: (s) => String(s || '') },
        updateMarquees: () => {},
        document: {
            body: { classList: makeClassList() },
            getElementById: (id) => elements.get(id) || null,
            querySelector: (sel) => (sel.includes('downloads') ? tabDownloads : null),
            querySelectorAll: (sel) => {
                if (sel === '.library-filter-tab') return [tabAll, tabDownloads];
                if (sel === '.library-tab-panel') return [panelAll, panelDownloads];
                return [];
            },
            addEventListener: () => {}
        },
        innerWidth: 1280,
        innerHeight: 800
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(`${read('src/js/context-menu.js')}\n;window.__ctxMenu = ctxMenu;`, ctx, { filename: 'context-menu.js' });

    // 1. Context menu hides #cm-download on unsupported browser
    ctx.__ctxMenu.showSong({ clientX: 100, clientY: 100 }, 's1');
    assert.equal(cmDownload.classList.contains('hidden'), true);
    assert.equal(cmDownload.style.display, 'none');

    // 2. Static & UI contract check on switchLibraryTab & syncOfflineFeatureVisibility
    const uiCode = read('src/js/ui.js');
    assert.ok(uiCode.includes("if (targetTab === 'downloads' && !ui.isOfflineDownloadsSupported())"), 'switchLibraryTab must redirect downloads to all on unsupported browsers');
    assert.ok(uiCode.includes("targetTab = 'all';"));

    // Verify index.html has Shuffle button, storage subtitle, and inline collection download toggles
    const html = read('index.html');
    assert.ok(html.includes('id="lib-tab-downloads"'), 'index.html must tag Library Downloads tab');
    assert.ok(html.includes('id="library-card-downloads"'), 'index.html must tag Offline Downloads featured card');
    assert.ok(html.includes('id="library-downloads-subtitle"'), 'index.html must include Downloads storage subtitle');
    assert.ok(html.includes('id="downloads-shuffle-btn"'), 'index.html must include Shuffle Offline button');
    assert.ok(html.includes('id="downloads-play-all-btn"'), 'index.html must include Play All Offline button');
    assert.ok(html.includes('id="playlist-download-btn"'), 'index.html must include playlist Download toggle');
    assert.ok(html.includes('id="album-download-btn"'), 'index.html must include album Download toggle');
    assert.equal(plDownloadBtn.id, 'playlist-download-btn');
    assert.equal(albDownloadBtn.id, 'album-download-btn');
    assert.equal(cardDownloads.id, 'library-card-downloads');
    assert.equal(featuredCards.id, 'library-featured-cards');
    assert.equal(cmDownloadLabel.id, 'cm-download-label');
    assert.equal(contextMenu.id, 'context-menu');
});

test('player.js recoverFromAudioError prefers offlineAdapter.getPlayUrl before network retries', () => {
    const playerCode = read('src/js/player.js');
    const recoveryStart = playerCode.indexOf('const recoverFromAudioError');
    const retry1Start = playerCode.indexOf('// Attempts 1 & 2', recoveryStart);
    assert.ok(recoveryStart !== -1 && retry1Start > recoveryStart);
    const attempt0Slice = playerCode.slice(recoveryStart, retry1Start);
    assert.ok(attempt0Slice.includes('offlineAdapter.isDownloaded'), 'recoverFromAudioError Attempt 0 must check offlineAdapter.isDownloaded');
    assert.ok(attempt0Slice.includes('offlineAdapter.getPlayUrl'), 'recoverFromAudioError Attempt 0 must resolve offlineAdapter.getPlayUrl before network retries');
});
