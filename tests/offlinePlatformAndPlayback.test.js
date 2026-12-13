const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MockDocument, MockElement } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'preload.js'), 'utf8');
const offlineSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline.js'), 'utf8');
const contextMenuSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'context-menu.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');

function runPreload({ userAgent = '', platform = '', maxTouchPoints = 0, electronAPI = null, isDTunesDesktop = false } = {}) {
    const attrs = new Map();
    const doc = {
        documentElement: {
            setAttribute: (k, v) => attrs.set(k, v),
            getAttribute: (k) => attrs.get(k)
        }
    };
    const win = {
        innerWidth: 1280,
        innerHeight: 800,
        screen: { width: 1280, height: 800 },
        matchMedia: () => ({ matches: false })
    };
    if (electronAPI) win.electronAPI = electronAPI;
    if (isDTunesDesktop) win.isDTunesDesktop = true;

    const sandbox = {
        window: win,
        document: doc,
        navigator: { userAgent, platform, maxTouchPoints, onLine: true },
        Number,
        Boolean,
        String,
        Math,
        RegExp
    };
    vm.runInContext(preloadSrc, vm.createContext(sandbox), { filename: 'preload.js' });
    return { window: win, attrs };
}

function loadOfflineWithPlatform({
    userAgent = '',
    platform = '',
    maxTouchPoints = 0,
    electronAPI = null,
    fetchImpl = null,
    jiosaavnAPI = null,
    indexedDB = undefined,
    state = null
} = {}) {
    const { window: win } = runPreload({ userAgent, platform, maxTouchPoints, electronAPI });
    const createdBlobs = [];
    const revokedUrls = [];
    let blobSeq = 0;

    if (jiosaavnAPI) win.jiosaavnAPI = jiosaavnAPI;
    if (state) win.state = state;

    const sandbox = {
        window: win,
        navigator: {
            userAgent,
            platform,
            maxTouchPoints,
            onLine: true,
            storage: { persist: async () => true }
        },
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: fetchImpl || (async () => { throw new Error('fetch not stubbed'); }),
        Blob: globalThis.Blob,
        URL: {
            createObjectURL: (blob) => {
                const url = `blob:dtunes/${++blobSeq}/${blob.type}/${blob.size}`;
                createdBlobs.push({ url, type: blob.type, size: blob.size });
                return url;
            },
            revokeObjectURL: (url) => { revokedUrls.push(url); }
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
        parseInt
    };
    if (indexedDB !== undefined) sandbox.indexedDB = indexedDB;
    if (state) sandbox.state = state;
    win.addEventListener = () => {};

    const ctx = vm.createContext(sandbox);
    vm.runInContext(`${offlineSrc}\n;window.__store = offlineStore;`, ctx, { filename: 'offline.js' });
    return { store: win.__store, createdBlobs, revokedUrls, window: win };
}

test('Platform detection: Windows native wrapper and iOS ONLY are offline-supported', () => {
    const cases = [
        {
            name: 'Windows native wrapper (Electron)',
            env: {
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
                platform: 'Win32',
                electronAPI: { isDesktopApp: true, platform: 'windows' }
            },
            win: true, ios: false, supported: true
        },
        {
            name: 'iOS iPhone Safari',
            env: {
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
                platform: 'iPhone',
                maxTouchPoints: 5
            },
            win: false, ios: true, supported: true
        },
        {
            name: 'iPadOS Safari (MacIntel + touch)',
            env: {
                userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15',
                platform: 'MacIntel',
                maxTouchPoints: 5
            },
            win: false, ios: true, supported: true
        },
        {
            name: 'Windows Chrome web browser (NOT native wrapper)',
            env: {
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
                platform: 'Win32',
                maxTouchPoints: 0
            },
            win: false, ios: false, supported: false
        },
        {
            name: 'macOS Safari desktop',
            env: {
                userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15',
                platform: 'MacIntel',
                maxTouchPoints: 0
            },
            win: false, ios: false, supported: false
        },
        {
            name: 'Android Chrome',
            env: {
                userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
                platform: 'Linux armv8l',
                maxTouchPoints: 5
            },
            win: false, ios: false, supported: false
        },
        {
            name: 'Linux Firefox desktop',
            env: {
                userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0',
                platform: 'Linux x86_64',
                maxTouchPoints: 0
            },
            win: false, ios: false, supported: false
        }
    ];

    for (const tc of cases) {
        const { window: win, attrs } = runPreload(tc.env);
        assert.equal(win.__dtunesIsWindowsWrapper(), tc.win, `${tc.name}: __dtunesIsWindowsWrapper`);
        assert.equal(win.__dtunesIsIOS(), tc.ios, `${tc.name}: __dtunesIsIOS`);
        assert.equal(win.__dtunesSupportsOffline(), tc.supported, `${tc.name}: __dtunesSupportsOffline`);
        assert.equal(attrs.get('data-offline-supported'), tc.supported ? '1' : '0', `${tc.name}: data-offline-supported`);
    }
});

test('offlineStore.supported() is true on Windows wrapper & iOS, false on web/Android/macOS', () => {
    const winApp = loadOfflineWithPlatform({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0',
        platform: 'Win32',
        electronAPI: { isDesktopApp: true, platform: 'windows' }
    });
    assert.equal(winApp.store.supported(), true);

    const ios = loadOfflineWithPlatform({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5
    });
    assert.equal(ios.store.supported(), true);

    const winWeb = loadOfflineWithPlatform({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0',
        platform: 'Win32'
    });
    assert.equal(winWeb.store.supported(), false);

    const android = loadOfflineWithPlatform({
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/124.0.0.0 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5
    });
    assert.equal(android.store.supported(), false);
});

test('iOS offlineStore: detects audio MIME (MP3/MP4/OGG/FLAC), falls back to CORS proxy, and bounds LRU blob URLs', async () => {
    // Build a valid ID3/MP3 payload
    const mp3Payload = new Uint8Array(256);
    mp3Payload[0] = 0x49; mp3Payload[1] = 0x44; mp3Payload[2] = 0x33; // 'ID3'
    for (let i = 3; i < mp3Payload.length; i++) mp3Payload[i] = i % 251;

    const fetchedUrls = [];
    const currentState = { currentTrack: { id: 't1' } };
    const { store, createdBlobs, revokedUrls } = loadOfflineWithPlatform({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        state: currentState,
        jiosaavnAPI: {
            getStreamProxyUrl: (u) => `/api/stream?url=${encodeURIComponent(u)}`
        },
        fetchImpl: async (url) => {
            fetchedUrls.push(String(url));
            if (String(url).startsWith('https://aac.saavncdn.com/')) {
                throw new TypeError('Load failed (CORS)');
            }
            return {
                ok: true,
                status: 200,
                headers: { get: () => null },
                arrayBuffer: async () => mp3Payload.buffer.slice(0)
            };
        }
    });

    await store.init();
    const meta = await store.download({
        id: 't1',
        name: 'CORS Proxy MP3',
        artist: 'Test',
        url: 'https://aac.saavncdn.com/cors-blocked.mp3'
    });

    assert.equal(fetchedUrls.length, 2, 'must retry via stream proxy on CORS failure');
    assert.ok(fetchedUrls[1].startsWith('/api/stream?url='), 'second fetch must use stream proxy');
    assert.equal(meta.mime, 'audio/mpeg', 'must detect MP3 MIME from ID3 header');

    const url1 = await store.getPlayUrl('t1');
    assert.ok(url1.includes('audio/mpeg'), 'blob URL must use detected audio/mpeg MIME');

    // Force-refresh must revoke old URL and create a fresh one
    const refreshedUrl = await store.getPlayUrl('t1', { forceRefresh: true });
    assert.notEqual(refreshedUrl, url1, 'forceRefresh must produce a new blob URL');
    assert.ok(revokedUrls.includes(url1), 'forceRefresh must revoke the old blob URL');

    // Download 7 more tracks to trigger bounded LRU eviction (MAX_BLOB_URLS = 6) while keeping active track t1 alive
    for (let i = 2; i <= 8; i++) {
        await store.download({
            id: `t${i}`,
            name: `Track ${i}`,
            url: `https://proxy.ok/t${i}.mp3`
        });
        await store.getPlayUrl(`t${i}`);
    }

    assert.ok(store._internals.blobUrls.size <= 6, 'blob URL cache must stay bounded at <= 6 entries for iOS memory safety');
    assert.ok(store._internals.blobUrls.has('t1'), 'currently playing track blob URL must NOT be evicted');
    assert.ok(revokedUrls.length >= 2, 'evicted blob URLs must be revoked via URL.revokeObjectURL');
});

test('iOS offlineStore: recovers cleanly when IndexedDB connection closes (InvalidStateError)', async () => {
    let openCount = 0;
    let failedOnce = false;
    const backing = new Map();

    const fakeIndexedDB = {
        open: () => {
            openCount += 1;
            const req = {};
            const myOpen = openCount;
            setTimeout(() => {
                const db = {
                    objectStoreNames: { contains: () => true },
                    transaction: () => {
                        if (myOpen === 1 && !failedOnce && backing.size > 0) {
                            failedOnce = true;
                            const err = new Error('The database connection is closing.');
                            err.name = 'InvalidStateError';
                            throw err;
                        }
                        const tx = {};
                        return {
                            objectStore: () => ({
                                get: (k) => {
                                    const r = {};
                                    setTimeout(() => { r.result = backing.get(k); r.onsuccess && r.onsuccess(); }, 0);
                                    return r;
                                },
                                put: (val, k) => {
                                    backing.set(k !== undefined ? k : val.id, val);
                                    setTimeout(() => { tx.oncomplete && tx.oncomplete(); }, 0);
                                },
                                getAll: () => {
                                    const r = {};
                                    setTimeout(() => { r.result = Array.from(backing.values()); r.onsuccess && r.onsuccess(); }, 0);
                                    return r;
                                },
                                getAllKeys: () => {
                                    const r = {};
                                    setTimeout(() => { r.result = Array.from(backing.keys()); r.onsuccess && r.onsuccess(); }, 0);
                                    return r;
                                }
                            }),
                            set oncomplete(fn) { tx.oncomplete = fn; },
                            set onerror(fn) { tx.onerror = fn; },
                            set onabort(fn) { tx.onabort = fn; }
                        };
                    }
                };
                req.result = db;
                req.onsuccess && req.onsuccess();
            }, 0);
            return req;
        }
    };

    const { store } = loadOfflineWithPlatform({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        indexedDB: fakeIndexedDB
    });

    await store._internals.writeMeta('meta:test', { id: 'test', name: 'Survives Backgrounding' });
    // Next read hits simulated InvalidStateError from closed connection and must reopen & succeed
    const list = await store.list();
    assert.equal(openCount, 2, 'must reopen IndexedDB after InvalidStateError');
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'test');
});

test('UI & Context Menu gating: hides Downloads tab/tile/context option on unsupported web, shows on Windows wrapper & iOS', () => {
    function testGating({ supported, nativeTracks = [] }) {
        const doc = new MockDocument();
        const tabBtn = doc.getElementById('lib-tab-downloads');
        const tile = doc.getElementById('library-tile-downloads');
        const panel = doc.getElementById('library-tab-content-downloads');
        const cmDownload = doc.getElementById('cm-download');
        const cmLabel = doc.getElementById('cm-download-label');
        const cmMenu = doc.getElementById('context-menu');
        doc.getElementById('cm-song-options');
        doc.getElementById('cm-playlist-options');

        const win = {
            innerWidth: 1280,
            innerHeight: 800,
            addEventListener: () => {},
            removeEventListener: () => {},
            __dtunesSupportsOffline: () => supported,
            __dtunesIsWindowsWrapper: () => supported && nativeTracks.length > 0,
            __dtunesIsIOS: () => supported && nativeTracks.length === 0,
            __dtunesIsOffline: () => true,
            dtunesIsOfflineTrack: (id) => nativeTracks.some(t => t.id === String(id)),
            dtunesOfflineList: () => nativeTracks,
            dtunesOfflineUrl: (id) => `dtunes-media://track/${id}`
        };

        const songs = new Map([['s1', { id: 'win-1', name: 'Native Track', artist: 'Artist', img: 'a.jpg' }]]);
        const ctx = vm.createContext({
            window: win,
            document: doc,
            navigator: { userAgent: '', platform: '', maxTouchPoints: 0, onLine: false },
            localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
            console: { warn: () => {}, log: () => {}, error: () => {} },
            setTimeout,
            clearTimeout,
            JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
            FALLBACK_ART: 'DTunes.svg',
            state: { currentTrack: null, playing: false, likedArtists: [], playHistory: [], playlists: {}, likedIds: [] },
            songStore: { songs, get: (id) => songs.get(id), add: (s) => s.id },
            offlineStore: { isDownloaded: () => false, usage: () => ({ count: 0, bytes: 0 }), list: async () => [], formatBytes: (b) => `${b} B` },
            utils: { escapeHtml: (s) => String(s ?? ''), escapeJs: (s) => String(s ?? ''), formatRelativeTime: () => 'now' },
            deviceMode: { isMobileUI: () => false },
            player: { isLiked: () => false, isInLibrary: () => false, likeSong: () => {}, addNext: () => {}, addToQueue: () => {} },
            updateMarquees: () => {}
        });

        vm.runInContext(uiSrc, ctx, { filename: 'ui.js' });
        vm.runInContext(`${contextMenuSrc}\nwindow.ctxMenu = ctxMenu;`, ctx, { filename: 'context-menu.js' });

        ctx.window.ui.applyOfflinePlatformGating();
        ctx.window.ui.switchLibraryTab('downloads');
        ctx.window.ctxMenu.showSong({ clientX: 50, clientY: 50 }, 's1');

        return {
            ui: ctx.window.ui,
            tabHidden: tabBtn.classList.contains('hidden'),
            tileHidden: tile.classList.contains('hidden'),
            cmHidden: cmDownload.classList.contains('hidden'),
            cmLabelText: cmLabel.textContent,
            activeTab: ctx.window.ui.activeLibraryTab,
            panelHidden: panel.classList.contains('hidden')
        };
    }

    // Unsupported platform (e.g. Chrome on Windows web / Android / macOS)
    const unsupported = testGating({ supported: false });
    assert.equal(unsupported.tabHidden, true, 'Downloads tab must be hidden on unsupported platforms');
    assert.equal(unsupported.tileHidden, true, 'Offline Downloads tile must be hidden on unsupported platforms');
    assert.equal(unsupported.cmHidden, true, 'Context menu download button must be hidden on unsupported platforms');
    assert.equal(unsupported.activeTab, 'all', 'Switching to downloads tab on unsupported platform must fall back to all');

    // Windows native wrapper with a natively downloaded track
    const winWrapper = testGating({
        supported: true,
        nativeTracks: [{ id: 'win-1', name: 'Native Track', artist: 'Artist', size: 4096 }]
    });
    assert.equal(winWrapper.tabHidden, false, 'Downloads tab must be visible on Windows wrapper');
    assert.equal(winWrapper.tileHidden, false, 'Offline Downloads tile must be visible on Windows wrapper');
    assert.equal(winWrapper.cmHidden, false, 'Context menu download button must be visible on Windows wrapper');
    assert.equal(winWrapper.cmLabelText, 'Remove offline download', 'Windows native track must show Remove offline download');
    assert.equal(winWrapper.activeTab, 'downloads', 'Downloads tab must be selectable on Windows wrapper');
    assert.equal(
        winWrapper.ui.isOfflineUnavailable({ id: 'win-1', name: 'Native Track' }),
        false,
        'Windows native downloaded track must NOT be marked unavailable offline even when offlineStore is empty'
    );

    // iOS device
    const ios = testGating({ supported: true, nativeTracks: [] });
    assert.equal(ios.tabHidden, false, 'Downloads tab must be visible on iOS');
    assert.equal(ios.tileHidden, false, 'Offline Downloads tile must be visible on iOS');
    assert.equal(ios.cmHidden, false, 'Context menu download button must be visible on iOS');
    assert.equal(ios.cmLabelText, 'Download for offline', 'Unsaved track on iOS must show Download for offline');
});
