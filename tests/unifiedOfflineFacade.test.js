const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const offlineJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline.js'), 'utf8');
const offlineManagerJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline-manager.js'), 'utf8');
const contextMenuJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'context-menu.js'), 'utf8');
const buildWebMjs = fs.readFileSync(path.join(ROOT, 'scripts', 'build-web.mjs'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function makeElement(id, tag = 'div') {
    const classes = new Set();
    const attrs = new Map();
    const el = {
        id,
        tagName: tag.toUpperCase(),
        innerHTML: '',
        textContent: '',
        value: '',
        style: {},
        children: [],
        nextElementSibling: null,
        classList: {
            add: (...cls) => cls.forEach((c) => classes.add(c)),
            remove: (...cls) => cls.forEach((c) => classes.delete(c)),
            toggle: (c, force) => {
                const shouldHave = force === undefined ? !classes.has(c) : Boolean(force);
                if (shouldHave) classes.add(c);
                else classes.delete(c);
                return shouldHave;
            },
            contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) || null,
        addEventListener: () => {},
        appendChild: (child) => {
            el.children = el.children.filter((c) => c !== child);
            el.children.push(child);
            el.children.forEach((c, idx) => { c.nextElementSibling = el.children[idx + 1] || null; });
            return child;
        },
        insertBefore: (child, ref) => {
            el.children = el.children.filter((c) => c !== child);
            const idx = el.children.indexOf(ref);
            if (idx === -1) el.children.push(child);
            else el.children.splice(idx, 0, child);
            el.children.forEach((c, i) => { c.nextElementSibling = el.children[i + 1] || null; });
            return child;
        }
    };
    return el;
}

function createBrowserSandbox(options = {}) {
    const elements = new Map();
    const ensureEl = (id, tag = 'div') => {
        if (!elements.has(id)) elements.set(id, makeElement(id, tag));
        return elements.get(id);
    };

    const viewHome = ensureEl('view-home');
    const banner = ensureEl('offline-mode-banner');
    banner.classList.add('hidden');
    const badge = ensureEl('offline-mode-platform-badge', 'span');
    const trending = ensureEl('section-trending', 'section');
    const aiHub = ensureEl('section-ai-hub', 'section');
    const downloadedSection = ensureEl('section-downloaded-songs', 'section');
    downloadedSection.classList.add('hidden');
    ensureEl('downloaded-songs-grid');
    ensureEl('downloaded-songs-count', 'span');
    ensureEl('downloaded-songs-storage', 'p');
    ensureEl('downloaded-songs-actions');

    viewHome.appendChild(banner);
    viewHome.appendChild(aiHub);
    viewHome.appendChild(trending);
    viewHome.appendChild(downloadedSection);

    // Context menu DOM
    const cm = ensureEl('context-menu');
    cm.classList.add('hidden');
    ensureEl('cm-song-options');
    ensureEl('cm-playlist-options');
    ensureEl('cm-play-next', 'button');
    ensureEl('cm-add-queue', 'button');
    ensureEl('cm-add-playlist', 'button');
    ensureEl('cm-like-song', 'button');
    ensureEl('cm-like-song-label', 'span');
    ensureEl('cm-add-library', 'button');
    ensureEl('cm-add-library-label', 'span');
    ensureEl('cm-download', 'button');
    ensureEl('cm-download-label', 'span');
    ensureEl('cm-download-progress', 'span');
    ensureEl('cm-dislike-song', 'button');
    ensureEl('cm-dislike-song-label', 'span');
    ensureEl('cm-report-ai', 'button');
    ensureEl('cm-rec-divider');
    ensureEl('cm-pl-play', 'button');
    ensureEl('cm-pl-play-next', 'button');
    ensureEl('cm-pl-add-queue', 'button');
    ensureEl('cm-pl-edit', 'button');
    ensureEl('cm-pl-delete', 'button');

    const listeners = new Map();
    const toasts = [];
    const playedTracks = [];
    const songMap = new Map();
    const songStore = {
        set: (id, s) => songMap.set(String(id), s),
        add: (s) => { const id = String(s.id || s.saavn_id); songMap.set(id, s); return id; },
        get: (id) => songMap.get(String(id))
    };

    const state = {
        quality: 'high',
        queue: [],
        userQueue: [],
        idx: -1,
        shuffle: false,
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        playlists: {}
    };

    const ui = {
        showToast: (msg, type) => toasts.push({ msg, type }),
        createCard: (song) => `<div class="scroll-card" data-id="${song.id}">${song.name}</div>`,
        renderQueue: () => {},
        renderDownloads: () => { ui._renderDownloadsCalls = (ui._renderDownloadsCalls || 0) + 1; },
        updateLibraryStats: () => { ui._updateLibraryStatsCalls = (ui._updateLibraryStatsCalls || 0) + 1; },
        updateShuffleBtn: () => {},
        toggleMobilePlayer: () => {}
    };

    const player = {
        isLiked: () => false,
        isInLibrary: () => false,
        isDisliked: () => false,
        addNext: () => {},
        addToQueue: () => {},
        likeSong: () => {},
        addToLibrary: () => {},
        generateShuffledQueue: () => {},
        playDirect: async (track) => {
            if (track && track.isOffline && !track.url && sandbox.offlineStore && typeof sandbox.offlineStore.getPlayUrl === 'function') {
                const playUrl = await sandbox.offlineStore.getPlayUrl(track.id).catch(() => null);
                playedTracks.push(Object.assign({}, track, { url: playUrl || track.url }));
                return;
            }
            playedTracks.push(track);
        }
    };

    const doc = {
        readyState: 'complete',
        documentElement: makeElement('html', 'html'),
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        body: { classList: makeElement('body').classList }
    };
    if (options.isMobile) doc.documentElement.setAttribute('data-device-mode', 'mobile');

    const nav = {
        onLine: options.onLine !== undefined ? options.onLine : true,
        userAgent: options.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0'
    };

    const storage = new Map();
    const localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k)
    };

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: options.noCrypto ? undefined : globalThis.crypto,
        fetch: options.fetch || (async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array(1024).fill(42).buffer })),
        Blob: globalThis.Blob,
        URL: { createObjectURL: (blob) => `blob:dtunes-test/${blob.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        document: doc,
        navigator: nav,
        localStorage,
        location: { protocol: 'https:', hostname: 'tunes.d-verse.in', origin: 'https://tunes.d-verse.in' },
        innerWidth: options.innerWidth || 1280,
        innerHeight: options.innerHeight || 800,
        electronAPI: options.electronAPI || undefined,
        deviceMode: { isMobileUI: () => Boolean(options.isMobile) },
        state,
        songStore,
        ui,
        player,
        Uint8Array, ArrayBuffer, Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, isNaN, parseInt,
        addEventListener: (type, fn) => {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        dispatchEvent: (evt) => {
            const list = listeners.get(evt.type) || [];
            list.forEach((fn) => fn(evt));
        }
    };
    sandbox.window = sandbox;

    const context = vm.createContext(sandbox);
    vm.runInContext(offlineJs, context, { filename: 'offline.js' });
    vm.runInContext(offlineManagerJs, context, { filename: 'offline-manager.js' });
    vm.runInContext(contextMenuJs + '\n;window.ctxMenu = ctxMenu;', context, { filename: 'context-menu.js' });
    context.ctxMenu.init();

    return { context, elements, toasts, playedTracks, songStore, state, ui, nav };
}

test('Build order: offline.js and offline-manager.js load before state.js and ai-hub.js', () => {
    const idxOffline = buildWebMjs.indexOf("'src/js/offline.js'");
    const idxManager = buildWebMjs.indexOf("'src/js/offline-manager.js'");
    const idxState = buildWebMjs.indexOf("'src/js/state.js'");
    const idxAiHub = buildWebMjs.indexOf("'src/js/ai-hub.js'");

    assert.ok(idxOffline > -1 && idxManager > -1, 'build-web.mjs must include offline.js and offline-manager.js');
    assert.ok(idxOffline < idxManager, 'offline.js must load before offline-manager.js');
    assert.ok(idxManager < idxState, 'offline-manager.js must load before state.js');
    assert.ok(idxManager < idxAiHub, 'offline-manager.js must load before ai-hub.js');
    assert.ok(indexHtml.includes('id="offline-mode-platform-badge"'), 'index.html must expose dynamic #offline-mode-platform-badge');
    assert.ok(!indexHtml.includes('>Windows Desktop</span>'), 'index.html must not hardcode Windows Desktop in #offline-mode-banner');
});

test('Capability adapter selection: Electron vs WebCrypto vs Unsupported browser', () => {
    // 1. Desktop Web (WebCrypto)
    const webEnv = createBrowserSandbox({ innerWidth: 1280, isMobile: false });
    assert.equal(webEnv.context.offlineManager.getStorageAdapter(), 'webcrypto');
    assert.equal(webEnv.context.offlineManager.isSupported(), true);
    assert.equal(webEnv.context.offlineManager.getPlatformBadge(), 'Desktop Web');

    // 2. Mobile Web (WebCrypto)
    const mobileEnv = createBrowserSandbox({ innerWidth: 390, isMobile: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' });
    assert.equal(mobileEnv.context.offlineManager.getStorageAdapter(), 'webcrypto');
    assert.equal(mobileEnv.context.offlineManager.isSupported(), true);
    assert.equal(mobileEnv.context.offlineManager.getPlatformBadge(), 'Mobile Web');

    // 3. Windows Desktop (Electron IPC)
    const electronEnv = createBrowserSandbox({
        electronAPI: { isDesktopApp: true, downloadTrack: async () => ({ success: true }), listOfflineTracks: async () => [] }
    });
    assert.equal(electronEnv.context.offlineManager.getStorageAdapter(), 'electron');
    assert.equal(electronEnv.context.offlineManager.isSupported(), true);
    assert.equal(electronEnv.context.offlineManager.getPlatformBadge(), 'Windows Desktop');

    // 4. Unsupported browser (no WebCrypto)
    const noCryptoEnv = createBrowserSandbox({ noCrypto: true });
    assert.equal(noCryptoEnv.context.offlineManager.getStorageAdapter(), 'unsupported');
    assert.equal(noCryptoEnv.context.offlineManager.isSupported(), false);
});

test('Context menu: #cm-download visible on desktop/mobile web and hidden when WebCrypto unavailable', async () => {
    const song = { id: 'track-1', name: 'Midnight City', artist: 'M83', url: 'https://cdn.example.com/midnight.mp4', duration: 243 };

    // Mobile Web with WebCrypto
    const mobileEnv = createBrowserSandbox({ innerWidth: 390, isMobile: true });
    const storeId = mobileEnv.songStore.add(song);
    mobileEnv.context.ctxMenu.showSong({ clientX: 20, clientY: 20 }, storeId);

    const dlBtn = mobileEnv.elements.get('cm-download');
    const dlLabel = mobileEnv.elements.get('cm-download-label');
    assert.equal(dlBtn.classList.contains('hidden'), false, '#cm-download must be visible on mobile web');
    assert.equal(dlBtn.style.display, '', '#cm-download display must not be none');
    assert.equal(dlLabel.textContent, 'Download for offline');

    // Download via facade and verify label transitions to Remove offline download
    await mobileEnv.context.dtunesDownloadTrack(song);
    assert.equal(mobileEnv.context.offlineManager.isDownloaded('track-1'), true);
    mobileEnv.context.ctxMenu.showSong({ clientX: 20, clientY: 20 }, storeId);
    assert.equal(dlLabel.textContent, 'Remove offline download');
    assert.equal(mobileEnv.elements.get('cm-download-progress').textContent, 'Saved');

    // Unsupported browser hides #cm-download
    const noCryptoEnv = createBrowserSandbox({ noCrypto: true });
    const storeId2 = noCryptoEnv.songStore.add(song);
    noCryptoEnv.context.ctxMenu.showSong({ clientX: 20, clientY: 20 }, storeId2);
    assert.equal(noCryptoEnv.elements.get('cm-download').classList.contains('hidden'), true, '#cm-download must be hidden without WebCrypto');
    assert.equal(noCryptoEnv.elements.get('cm-download').style.display, 'none');
});

test('Web offline playback: download -> go offline -> promote shelf -> Play All plays decrypted blob URL', async () => {
    const song = { id: 'track-42', name: 'Starboy', artist: 'The Weeknd', url: 'https://cdn.example.com/starboy.mp4', duration: 230 };
    const env = createBrowserSandbox({ innerWidth: 390, isMobile: true, onLine: true });

    await env.context.dtunesDownloadTrack(song);
    assert.equal(env.context.offlineManager.isDownloaded('track-42'), true);

    // Go offline on Mobile Web
    env.nav.onLine = false;
    env.context.dtunesNetwork.setStatus(false);
    env.context.dtunesApplyOfflineModeState(true);

    const banner = env.elements.get('offline-mode-banner');
    const badge = env.elements.get('offline-mode-platform-badge');
    const trending = env.elements.get('section-trending');
    const downloadedSection = env.elements.get('section-downloaded-songs');
    const aiHub = env.elements.get('section-ai-hub');
    const countEl = env.elements.get('downloaded-songs-count');

    assert.equal(banner.classList.contains('hidden'), false, '#offline-mode-banner must be visible offline');
    assert.equal(badge.textContent, 'Mobile Web', 'Platform badge must show Mobile Web, not Windows Desktop');
    assert.equal(trending.classList.contains('hidden'), true, '#section-trending must be hidden offline');
    assert.equal(downloadedSection.classList.contains('hidden'), false, '#section-downloaded-songs must be visible offline');
    assert.equal(downloadedSection.nextElementSibling, aiHub, '#section-downloaded-songs must be promoted above #section-ai-hub');
    assert.equal(countEl.textContent, '1 song');

    // Play All Offline must queue and play decrypted blob: URL
    await env.context.dtunesPlayAllDownloaded(false);
    assert.equal(env.state.queue.length, 1);
    assert.equal(env.playedTracks.length, 1);
    assert.ok(String(env.playedTracks[0].url).startsWith('blob:'), 'Web offline playback must resolve decrypted blob URL');

    // Delete offline track and verify removal
    await env.context.dtunesDeleteOffline('track-42');
    assert.equal(env.context.offlineManager.isDownloaded('track-42'), false);
    assert.equal(env.context.offlineManager.usage().count, 0);
});

test('Electron desktop adapter: uses electronAPI and dtunes-media:// playback', async () => {
    const nativeTracks = [];
    const env = createBrowserSandbox({
        electronAPI: {
            isDesktopApp: true,
            downloadTrack: async (payload) => {
                nativeTracks.push(Object.assign({}, payload, { size: 4096 }));
                return { success: true, name: payload.name };
            },
            listOfflineTracks: async () => nativeTracks.slice(),
            deleteOfflineTrack: async (id) => {
                const idx = nativeTracks.findIndex((t) => String(t.id) === String(id));
                if (idx >= 0) nativeTracks.splice(idx, 1);
                return { success: true };
            }
        }
    });

    await env.context.dtunesDownloadTrack({ id: 'win-1', name: 'Desktop Track', artist: 'Artist', url: 'https://cdn.example.com/win.mp4' });
    assert.equal(nativeTracks.length, 1);
    assert.equal(env.context.offlineManager.isDownloaded('win-1'), true);

    await env.context.dtunesPlayAllDownloaded(false);
    assert.equal(env.playedTracks.length, 1);
    assert.equal(env.playedTracks[0].url, 'dtunes-media://track/win-1');

    await env.context.dtunesDeleteOffline('win-1');
    assert.equal(nativeTracks.length, 0);
    assert.equal(env.context.offlineManager.isDownloaded('win-1'), false);
});

test('Offline boot on web/mobile: skips dverse.getSession() and jiosaavnAPI.getTrending()', async () => {
    const stateJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');
    const searchJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');

    const env = createBrowserSandbox({ innerWidth: 390, isMobile: true, onLine: false });
    let getSessionCalled = 0;
    let getTrendingCalled = 0;

    env.context.dverse = {
        isConfigured: () => true,
        getSession: async () => { getSessionCalled += 1; return null; },
        onAuthStateChange: () => {}
    };
    env.context.jiosaavnAPI = {
        getTrending: async () => { getTrendingCalled += 1; return []; },
        isStreamingUrl: () => true
    };
    env.context.stripTouchHoverClasses = () => {};
    env.context.updateMarquees = () => {};
    env.context.setupShelfNavButtons = () => {};
    env.context.ui.updateProfileUI = () => {};
    env.context.ui.renderEqualizerSettings = () => {};
    env.context.ui.renderPlaylists = () => {};
    env.context.ui.renderLibraryLists = () => {};
    env.context.ui.updateCloudSyncUI = () => {};
    env.context.ui.switchView = () => {};
    env.context.document.getElementById = (id) => {
        if (!env.elements.has(id)) env.elements.set(id, makeElement(id));
        return env.elements.get(id);
    };

    // Load cloudLibrary from state.js (minimal harness check)
    vm.runInContext(stateJs + '\n;window.__cloudLibrary = cloudLibrary;', env.context, { filename: 'state.js' });
    await env.context.__cloudLibrary.init();
    await env.context.__cloudLibrary.load();
    assert.equal(getSessionCalled, 0, 'Offline web/mobile boot must skip window.dverse.getSession()');

    // Load homeView from search.js
    vm.runInContext(searchJs + '\n;window.__homeView = homeView;', env.context, { filename: 'search.js' });
    await env.context.__homeView.init();
    assert.equal(getTrendingCalled, 0, 'Offline web/mobile boot must skip jiosaavnAPI.getTrending()');
    assert.equal(env.elements.get('section-trending').classList.contains('hidden'), true);
    assert.equal(env.elements.get('offline-mode-banner').classList.contains('hidden'), false);
    assert.equal(env.elements.get('offline-mode-platform-badge').textContent, 'Mobile Web');
});

test('Unsupported browser (no WebCrypto): Library Downloads shows clear unsupported notice', () => {
    const uiJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
    const env = createBrowserSandbox({ noCrypto: true });
    const libDownloads = makeElement('library-downloads');
    const libStorage = makeElement('library-downloads-storage');
    env.elements.set('library-downloads', libDownloads);
    env.elements.set('library-downloads-storage', libStorage);
    env.context.FALLBACK_ART = 'DTunes.svg';
    env.context.utils = { escapeHtml: (s) => String(s ?? ''), escapeJs: (s) => String(s ?? '') };

    vm.runInContext(uiJs + '\n;window.__realUi = ui;', env.context, { filename: 'ui.js' });
    env.context.__realUi.renderDownloads();

    assert.ok(libDownloads.innerHTML.includes('Offline downloads not supported'), 'Library Downloads must display unsupported notice when WebCrypto is unavailable');
    assert.equal(libStorage.textContent, 'Unavailable in this browser');
});
