const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMockLocalStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(k, String(v)); },
        removeItem: (k) => { map.delete(k); },
        clear: () => { map.clear(); }
    };
}

function loadOfflineMediaWithProvider({
    platform = 'windows',
    onLine = true,
    downloadImpl = null,
    initialSaved = []
} = {}) {
    const saved = new Set(initialSaved);
    const downloadLog = [];
    const removeLog = [];
    let persistCalls = 0;
    let inFlight = 0;
    let maxConcurrency = 0;

    const isIOS = platform === 'ios';
    const isDesktop = platform === 'windows';
    const isAndroid = platform === 'android';

    const localStorage = createMockLocalStorage();
    const navigator = {
        userAgent: isIOS
            ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'
            : (isAndroid
                ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8)'
                : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'),
        platform: isIOS ? 'iPhone' : (isAndroid ? 'Linux armv8l' : 'Win32'),
        maxTouchPoints: isIOS ? 5 : 0,
        onLine,
        storage: {
            persist: async () => {
                persistCalls += 1;
                return true;
            }
        }
    };

    const win = {
        navigator,
        electronAPI: isDesktop ? { isDesktopApp: true } : undefined,
        isDTunesDesktop: isDesktop
    };

    const context = vm.createContext({
        window: win,
        navigator,
        localStorage,
        console,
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
        setTimeout,
        clearTimeout
    });

    vm.runInContext(read('src/js/offline-media.js'), context, { filename: 'offline-media.js' });
    const offlineMedia = win.offlineMedia;
    const collectionOffline = win.collectionOffline;

    offlineMedia.registerProvider('mock-provider', {
        priority: 100,
        isAvailable: (id) => saved.has(String(id)),
        download: async (track) => {
            const id = String(track.saavn_id || track.id);
            inFlight += 1;
            if (inFlight > maxConcurrency) maxConcurrency = inFlight;
            downloadLog.push(id);
            try {
                if (downloadImpl) {
                    await downloadImpl(track, id);
                } else {
                    await new Promise((r) => setTimeout(r, 8));
                }
                saved.add(id);
                return true;
            } finally {
                inFlight -= 1;
            }
        },
        remove: async (id) => {
            removeLog.push(String(id));
            saved.delete(String(id));
            return true;
        },
        supported: () => true
    });

    return {
        offlineMedia,
        collectionOffline,
        localStorage,
        saved,
        downloadLog,
        removeLog,
        getPersistCalls: () => persistCalls,
        getMaxConcurrency: () => maxConcurrency
    };
}

test('collectionOffline: Windows Desktop uses concurrency 2, skips already-downloaded tracks, and persists pins', async () => {
    const env = loadOfflineMediaWithProvider({
        platform: 'windows',
        initialSaved: ['s1']
    });

    const songs = [
        { id: 's1', name: 'Already Saved' },
        { id: 's2', name: 'Track 2' },
        { id: 's3', name: 'Track 3' },
        { id: 's4', name: 'Track 4' }
    ];

    const updates = [];
    env.collectionOffline.onChange(() => {
        updates.push(env.collectionOffline.getState('playlist:Workout', songs));
    });

    const res = await env.collectionOffline.pinAndDownload('playlist:Workout', {
        type: 'playlist',
        name: 'Workout',
        songs
    });

    assert.equal(res.status, 'downloaded');
    assert.equal(res.total, 4);
    assert.equal(res.completed, 4);
    assert.equal(res.failed, 0);
    assert.deepEqual(env.downloadLog.sort(), ['s2', 's3', 's4'], 'Already-downloaded s1 must be skipped');
    assert.equal(env.getMaxConcurrency(), 2, 'Windows Desktop batch queue uses concurrency 2');
    assert.equal(env.collectionOffline.isPinned('playlist:Workout'), true);
    assert.ok(env.localStorage.getItem('dtunes_offline_collections_v1').includes('playlist:Workout'), 'Pin persisted in localStorage');
    assert.ok(updates.some((u) => u.status === 'downloading'), 'Emits live downloading progress');
    assert.equal(updates[updates.length - 1].status, 'downloaded', 'Final state is downloaded');
});

test('collectionOffline: iOS runs strictly sequentially (concurrency 1) and calls requestPersistentStorage()', async () => {
    const env = loadOfflineMediaWithProvider({ platform: 'ios' });
    const songs = [
        { id: 'i1', name: 'Track 1' },
        { id: 'i2', name: 'Track 2' },
        { id: 'i3', name: 'Track 3' }
    ];

    const res = await env.collectionOffline.pinAndDownload('album:alb-1', {
        type: 'album',
        name: 'My Album',
        songs
    });

    assert.equal(res.status, 'downloaded');
    assert.equal(env.getMaxConcurrency(), 1, 'iOS batch downloads must execute sequentially (concurrency 1)');
    assert.ok(env.getPersistCalls() >= 1, 'iOS batch downloads must call requestPersistentStorage()');
});

test('collectionOffline: unpinning preserves shared tracks and explicit single-track downloads', async () => {
    const env = loadOfflineMediaWithProvider({ platform: 'windows' });

    // Explicit single-track download of s_explicit
    await env.offlineMedia.download({ id: 's_explicit', name: 'Explicit' });

    const plA = [
        { id: 's_only_a', name: 'Only A' },
        { id: 's_shared', name: 'Shared' },
        { id: 's_explicit', name: 'Explicit' }
    ];
    const plB = [
        { id: 's_shared', name: 'Shared' },
        { id: 's_only_b', name: 'Only B' }
    ];

    await env.collectionOffline.pinAndDownload('playlist:A', { type: 'playlist', name: 'A', songs: plA });
    await env.collectionOffline.pinAndDownload('playlist:B', { type: 'playlist', name: 'B', songs: plB });

    // Unpin A: only s_only_a should be deleted; s_shared (pinned by B) and s_explicit (single download) remain
    const unpinRes = await env.collectionOffline.unpin('playlist:A', { removeUnreferenced: true });
    assert.equal(unpinRes.removedCount, 1);
    assert.equal(unpinRes.preservedCount, 2);
    assert.deepEqual(env.removeLog, ['s_only_a']);
    assert.equal(env.saved.has('s_only_a'), false);
    assert.equal(env.saved.has('s_shared'), true, 'Shared track preserved');
    assert.equal(env.saved.has('s_explicit'), true, 'Explicit single-track download preserved');
});

test('collectionOffline: cancel stops remaining tracks cleanly and retryFailed recovers failed tracks', async () => {
    let failS2 = true;
    const env = loadOfflineMediaWithProvider({
        platform: 'ios',
        downloadImpl: async (_track, id) => {
            await new Promise((r) => setTimeout(r, 10));
            if (id === 'c2' && failS2) throw new Error('network error');
        }
    });

    const songs = [{ id: 'c1', name: 'C1' }, { id: 'c2', name: 'C2' }, { id: 'c3', name: 'C3' }];
    const res1 = await env.collectionOffline.pinAndDownload('playlist:RetryTest', {
        type: 'playlist',
        name: 'RetryTest',
        songs
    });
    assert.equal(res1.status, 'partial');
    assert.equal(res1.completed, 2);
    assert.equal(res1.failed, 1);
    assert.equal(env.collectionOffline.getState('playlist:RetryTest', songs).canRetry, true);

    // Retry with c2 succeeding
    failS2 = false;
    const res2 = await env.collectionOffline.retryFailed('playlist:RetryTest');
    assert.equal(res2.status, 'downloaded');
    assert.equal(res2.completed, 3);
    assert.equal(res2.failed, 0);

    // Cancel mid-flight on a fresh album
    const albumSongs = [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }];
    const cancelEnv = loadOfflineMediaWithProvider({
        platform: 'ios',
        downloadImpl: async (_track, id) => {
            await new Promise((r) => setTimeout(r, 15));
            if (id === 'a1') cancelEnv.collectionOffline.cancel('album:cancel-me');
        }
    });
    const cancelRes = await cancelEnv.collectionOffline.pinAndDownload('album:cancel-me', {
        type: 'album',
        name: 'Cancel Me',
        songs: albumSongs
    });
    assert.equal(cancelRes.cancelled, true);
    assert.equal(cancelRes.status, 'cancelled');
    assert.equal(cancelEnv.saved.has('a1'), true, 'Already saved track preserved after cancel');
    assert.equal(cancelEnv.saved.has('a3'), false, 'Remaining queued tracks stopped cleanly');
});

test('collectionOffline: syncPinnedPlaylist auto-downloads new tracks online, cleans orphans, and handles rename/delete', async () => {
    const env = loadOfflineMediaWithProvider({ platform: 'windows', onLine: true });
    const s1 = { id: 'm1', name: 'M1' };
    const s2 = { id: 'm2', name: 'M2' };
    const s3 = { id: 'm3', name: 'M3' };

    await env.collectionOffline.pinAndDownload('playlist:Gym', { type: 'playlist', name: 'Gym', songs: [s1, s2] });
    assert.equal(env.saved.has('m1'), true);
    assert.equal(env.saved.has('m2'), true);

    // Add s3 -> auto-downloaded while online
    const syncAdd = await env.collectionOffline.syncPinnedPlaylist('Gym', [s1, s2, s3]);
    assert.equal(syncAdd.queuedNew, 1);
    assert.equal(env.saved.has('m3'), true, 'Newly added track auto-downloaded while online');

    // Remove s2 -> orphan cleaned up
    const syncRemove = await env.collectionOffline.syncPinnedPlaylist('Gym', [s1, s3]);
    assert.equal(syncRemove.removedOrphans, 1);
    assert.equal(env.saved.has('m2'), false, 'Orphaned track removed');

    // Rename Gym -> Cardio
    assert.equal(env.collectionOffline.renamePinnedPlaylist('Gym', 'Cardio'), true);
    assert.equal(env.collectionOffline.isPinned('playlist:Gym'), false);
    assert.equal(env.collectionOffline.isPinned('playlist:Cardio'), true);

    // Delete Cardio -> unpins and frees remaining unreferenced tracks
    const delRes = await env.collectionOffline.handlePlaylistDeleted('Cardio');
    assert.equal(delRes.removedCount, 2);
    assert.equal(env.saved.has('m1'), false);
    assert.equal(env.saved.has('m3'), false);
});

test('Platform gating: Android and desktop web browsers reject collection downloads and hide all controls', async () => {
    const androidEnv = loadOfflineMediaWithProvider({ platform: 'android' });
    const webEnv = loadOfflineMediaWithProvider({ platform: 'web' });

    assert.equal(androidEnv.offlineMedia.isPlatformSupported(), false);
    assert.equal(webEnv.offlineMedia.isPlatformSupported(), false);

    const rAndroid = await androidEnv.collectionOffline.pinAndDownload('playlist:Test', { type: 'playlist', name: 'Test', songs: [{ id: 'x1' }] });
    const rWeb = await webEnv.collectionOffline.pinAndDownload('album:Test', { type: 'album', name: 'Test', songs: [{ id: 'x1' }] });
    assert.equal(rAndroid.unsupported, true);
    assert.equal(rWeb.unsupported, true);
    assert.equal(androidEnv.downloadLog.length, 0);
    assert.equal(webEnv.downloadLog.length, 0);

    // Static HTML & CSP wiring checks
    const indexHtml = read('index.html');
    const cspHandlers = read('src/js/csp-handlers.js');
    const contextMenu = read('src/js/context-menu.js');

    assert.ok(indexHtml.includes('id="playlist-offline-controls" data-offline-feature="true"'), 'Playlist offline controls strictly platform-gated');
    assert.ok(indexHtml.includes('id="album-offline-controls" data-offline-feature="true"'), 'Album offline controls strictly platform-gated');
    assert.ok(indexHtml.includes('id="cm-pl-download" data-offline-feature="true"'), 'Playlist context menu download item strictly platform-gated');
    assert.ok(cspHandlers.includes("case 'ui.toggleActivePlaylistDownload':"), 'CSP handler registered for playlist download toggle');
    assert.ok(cspHandlers.includes("case 'ui.toggleActiveAlbumDownload':"), 'CSP handler registered for album download toggle');
    assert.ok(contextMenu.includes("document.getElementById('cm-pl-download')"), 'context-menu.js wires #cm-pl-download');

    // syncAllPinned respects platform gating on Android and web
    const sAndroid = await androidEnv.collectionOffline.syncAllPinned(() => [{ id: 'x1' }]);
    const sWeb = await webEnv.collectionOffline.syncAllPinned(() => [{ id: 'x1' }]);
    assert.equal(sAndroid.unsupported, true);
    assert.equal(sWeb.unsupported, true);
});

test('collectionOffline: pinning Liked Songs and toggling player.likeSong syncs downloads and prunes unliked tracks', async () => {
    const env = loadOfflineMediaWithProvider({ platform: 'windows', onLine: true });
    const s1 = { id: 'lk1', name: 'Liked 1' };
    const s2 = { id: 'lk2', name: 'Liked 2' };

    await env.collectionOffline.pinAndDownload('playlist:Liked Songs', {
        type: 'playlist',
        name: 'Liked Songs',
        songs: [s1]
    });
    assert.equal(env.saved.has('lk1'), true);

    // Load real player.js in a minimal VM wired to env.collectionOffline
    const localStorage = createMockLocalStorage();
    const state = {
        currentTrack: s2,
        queue: [s1, s2],
        userQueue: [],
        playHistory: [],
        likedIds: [s1, 'bare-string-id-without-metadata'],
        libraryIds: [s1],
        playlists: {},
        dislikedSongs: []
    };
    const makeMockAudio = () => ({
        crossOrigin: '',
        preload: '',
        paused: true,
        currentTime: 0,
        duration: 0,
        volume: 1,
        muted: false,
        src: '',
        setAttribute: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        play: () => Promise.resolve(),
        pause: () => {},
        load: () => {}
    });
    const audioEl = makeMockAudio();
    const win = {
        collectionOffline: env.collectionOffline,
        addEventListener: () => {}
    };
    const playerCtx = vm.createContext({
        window: win,
        Audio: function MockAudio() { return makeMockAudio(); },
        document: {
            getElementById: (id) => (id === 'audio-el' ? audioEl : null),
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {}
        },
        navigator: { userAgent: 'Windows', platform: 'Win32', maxTouchPoints: 0, mediaSession: null, onLine: true },
        localStorage,
        console,
        state,
        songStore: { getByTrackId: () => null, songs: new Map() },
        recommendationEvents: { record: () => {} },
        cloudLibrary: { setLiked: () => {}, setLibrary: () => {} },
        ui: {
            renderLibraryLists: () => {},
            updateMetadata: () => {},
            syncTrackLikeButtons: () => {},
            renderPlaylists: () => {},
            openPlaylist: () => {}
        },
        persist: { save: () => {} },
        Math,
        Date,
        JSON,
        String,
        Number,
        Object,
        Array,
        Set,
        Map,
        Promise,
        Boolean,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {}
    });

    vm.runInContext(read('src/js/player.js'), playerCtx, { filename: 'player.js' });
    const playerObj = win.player || playerCtx.player;
    assert.ok(playerObj && typeof playerObj.likeSong === 'function', 'player.likeSong must be loaded');

    // Like s2 -> should auto-download lk2 into pinned Liked Songs without crashing on bare string ID
    playerObj.likeSong('lk2');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(env.saved.has('lk2'), true, 'Newly liked track must be auto-downloaded when Liked Songs is pinned');

    // Unlike s1 -> should prune unreferenced lk1
    playerObj.likeSong('lk1');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(env.saved.has('lk1'), false, 'Unliked track must be pruned from pinned Liked Songs');
    assert.equal(env.saved.has('lk2'), true, 'Remaining liked track must stay downloaded');
});

test('collectionOffline: syncAllPinned reconciles offline edits on reconnect, deduplicates overlapping calls, and skips active jobs', async () => {
    let slowResolve = null;
    const env = loadOfflineMediaWithProvider({
        platform: 'windows',
        onLine: true,
        downloadImpl: async (_track, id) => {
            if (id === 'slow-active') {
                await new Promise((resolve) => { slowResolve = resolve; });
                return;
            }
            await new Promise((r) => setTimeout(r, 12));
        }
    });

    const s1 = { id: 'r1', name: 'R1' };
    const s2 = { id: 'r2', name: 'R2' };
    const p1 = { id: 'p1', name: 'P1' };
    const p2 = { id: 'p2', name: 'P2' };

    // Verify offline edits skip downloads while offline
    const offlineEnv = loadOfflineMediaWithProvider({
        platform: 'windows',
        onLine: false,
        initialSaved: ['r1', 'p1']
    });
    await offlineEnv.collectionOffline.pinAndDownload('playlist:Liked Songs', { type: 'playlist', name: 'Liked Songs', songs: [s1] });
    const offLiked = await offlineEnv.collectionOffline.syncPinnedPlaylist('Liked Songs', [s1, s2]);
    assert.equal(offLiked.queuedNew, 0, 'Offline sync must not start downloads');
    assert.equal(offlineEnv.saved.has('r2'), false);
    const stillOfflineRes = await offlineEnv.collectionOffline.syncAllPinned(() => [s1, s2]);
    assert.equal(stillOfflineRes.offline, true);

    // Pin Liked Songs and Roadtrip online, then simulate missing tracks added offline before reconnect
    await env.collectionOffline.pinAndDownload('playlist:Liked Songs', { type: 'playlist', name: 'Liked Songs', songs: [s1] });
    await env.collectionOffline.pinAndDownload('playlist:Roadtrip', { type: 'playlist', name: 'Roadtrip', songs: [p1] });
    assert.equal(env.saved.has('r1'), true);
    assert.equal(env.saved.has('p1'), true);

    // Start an active downloading job on a third pinned playlist
    const activeJobPromise = env.collectionOffline.pinAndDownload('playlist:ActiveJob', {
        type: 'playlist',
        name: 'ActiveJob',
        songs: [{ id: 'slow-active', name: 'Slow' }]
    });
    for (let i = 0; i < 30 && !slowResolve; i++) {
        await new Promise((r) => setTimeout(r, 5));
    }
    assert.ok(slowResolve, 'ActiveJob download should be in-flight');

    // Trigger overlapping syncAllPinned calls (simulating online + dtunes:network-restored back-to-back)
    let resolverInvocations = 0;
    const dedupResolver = (playlistName) => {
        resolverInvocations += 1;
        if (playlistName === 'Liked Songs') return [s1, s2];
        if (playlistName === 'Roadtrip') return [p1, p2];
        if (playlistName === 'ActiveJob') return [{ id: 'slow-active', name: 'Slow' }];
        return null;
    };

    const [syncA, syncB] = await Promise.all([
        env.collectionOffline.syncAllPinned(dedupResolver),
        env.collectionOffline.syncAllPinned(dedupResolver)
    ]);

    assert.deepEqual(syncA, syncB, 'Overlapping reconnect triggers must share the same in-flight reconciliation promise');
    assert.equal(syncA.syncedCount, 2, 'Liked Songs and Roadtrip should be synced');
    assert.equal(syncA.skippedActive, 1, 'ActiveJob with downloading status must be skipped');
    assert.equal(resolverInvocations, 2, 'Overlapping calls must not re-iterate pinned collections');
    assert.equal(env.saved.has('r2'), true, 'Missing Liked Songs track downloaded on reconnect');
    assert.equal(env.saved.has('p2'), true, 'Missing Roadtrip track downloaded on reconnect');

    slowResolve();
    await activeJobPromise;
    assert.equal(env.saved.has('slow-active'), true);
});

test('Cloud hydration, realtime likes, and UI reconnect listeners wire pinned collection sync', () => {
    const stateJs = read('src/js/state.js');
    const uiJs = read('src/js/ui.js');
    const playerJs = read('src/js/player.js');

    // Realtime dtunes_likes merge triggers syncPinnedPlaylist('Liked Songs', ...)
    const realtimeLikesIdx = stateJs.indexOf("if (slices.has('dtunes_likes'))");
    assert.ok(realtimeLikesIdx !== -1);
    const realtimeSlice = stateJs.slice(realtimeLikesIdx, realtimeLikesIdx + 900);
    assert.ok(realtimeSlice.includes("syncPinnedPlaylist('Liked Songs', likedSongs)"), 'Realtime likes merge must sync pinned Liked Songs');

    // Full cloud hydration triggers syncAllPinned
    const ownerIdx = stateJs.indexOf('cloudLibrary.setLocalLibraryOwner(user.id)');
    assert.ok(ownerIdx !== -1);
    const hydrationSlice = stateJs.slice(ownerIdx, ownerIdx + 700);
    assert.ok(hydrationSlice.includes('collectionOffline.syncAllPinned'), 'Full cloud hydration must call syncAllPinned');

    // ui.js wires both online and dtunes:network-restored to syncAllPinned
    assert.ok(uiJs.includes("window.addEventListener('online', handleNetworkReconnect)"));
    assert.ok(uiJs.includes("window.addEventListener('dtunes:network-restored', handleNetworkReconnect)"));
    assert.ok(uiJs.includes('col.syncAllPinned('));

    // player.likeSong wires syncPinnedPlaylist('Liked Songs', likedSongs)
    assert.ok(playerJs.includes("window.collectionOffline.syncPinnedPlaylist('Liked Songs', likedSongs)"));
});

test('syncAllPinned reconciles pinned albums via async resolver on reconnect', async () => {
    const env = loadOfflineMediaWithProvider({
        platform: 'windows',
        onLine: true,
        initialSaved: ['alb-1']
    });

    const albumTracks = [
        { id: 'alb-1', name: 'Album Track 1' },
        { id: 'alb-2', name: 'Album Track 2' },
        { id: 'alb-3', name: 'Album Track 3' }
    ];

    // Seed a partial pinned album
    env.localStorage.setItem('dtunes_offline_collections_v1', JSON.stringify({
        pins: {
            'album:9001': { key: 'album:9001', type: 'album', name: 'Partial Album', trackIds: ['alb-1', 'alb-2', 'alb-3'], pinnedAt: 1 }
        },
        explicitTracks: {}
    }));

    // Re-load environment with seeded pin
    const seededEnv = (() => {
        const saved = new Set(['alb-1']);
        const downloadLog = [];
        const localStorage = env.localStorage;
        const navigator = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', maxTouchPoints: 0, onLine: true };
        const win = { navigator, electronAPI: { isDesktopApp: true }, isDTunesDesktop: true };
        const context = vm.createContext({
            window: win, navigator, localStorage, console,
            Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, isNaN, parseInt, setTimeout, clearTimeout
        });
        vm.runInContext(read('src/js/offline-media.js'), context, { filename: 'offline-media.js' });
        win.offlineMedia.registerProvider('mock', {
            priority: 100,
            isAvailable: (id) => saved.has(String(id)),
            download: async (track) => {
                const id = String(track.id);
                downloadLog.push(id);
                saved.add(id);
                return true;
            },
            remove: async (id) => saved.delete(String(id)),
            supported: () => true
        });
        return { collectionOffline: win.collectionOffline, saved, downloadLog };
    })();

    const res = await seededEnv.collectionOffline.syncAllPinned(async (identifier, key) => {
        if (key === 'album:9001') {
            await new Promise((r) => setTimeout(r, 5));
            return albumTracks;
        }
        return null;
    });

    assert.equal(res.syncedCount, 1, 'Pinned album must be synced on reconnect');
    assert.deepEqual(seededEnv.downloadLog, ['alb-2', 'alb-3'], 'Only missing album tracks should be downloaded');
    assert.equal(seededEnv.saved.has('alb-2'), true);
    assert.equal(seededEnv.saved.has('alb-3'), true);
});

test('collectionOffline.cancel aborts in-flight provider downloads and unpin leaves zero orphans on late completion', async () => {
    const saved = new Set();
    const cancelledIds = [];
    const removedIds = [];
    const pendingResolvers = new Map();
    const localStorage = createMockLocalStorage();
    const navigator = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5, onLine: true };
    const win = { navigator };
    const context = vm.createContext({
        window: win, navigator, localStorage, console,
        Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, isNaN, parseInt, setTimeout, clearTimeout
    });
    vm.runInContext(read('src/js/offline-media.js'), context, { filename: 'offline-media.js' });

    win.offlineMedia.registerProvider('abortable', {
        priority: 100,
        isAvailable: (id) => saved.has(String(id)),
        download: (track) => new Promise((resolve, reject) => {
            const id = String(track.id);
            pendingResolvers.set(id, { resolve, reject });
        }),
        cancel: (id) => {
            const key = String(id);
            cancelledIds.push(key);
            const entry = pendingResolvers.get(key);
            if (entry) {
                pendingResolvers.delete(key);
                entry.reject(Object.assign(new Error('Download cancelled'), { name: 'AbortError', cancelled: true }));
                return true;
            }
            return false;
        },
        remove: async (id) => {
            const key = String(id);
            removedIds.push(key);
            saved.delete(key);
            return true;
        },
        supported: () => true
    });

    // 1. Test cancel() aborts active track and does not count it as failed
    const jobPromise = win.collectionOffline.pinAndDownload('playlist:AbortTest', {
        type: 'playlist',
        name: 'AbortTest',
        songs: [{ id: 'ab-1', name: 'One' }, { id: 'ab-2', name: 'Two' }]
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(win.collectionOffline.cancel('playlist:AbortTest'), true);
    const jobRes = await jobPromise;
    assert.equal(jobRes.status, 'cancelled');
    assert.equal(jobRes.failed, 0, 'Aborted download must not be counted as failed');
    assert.ok(cancelledIds.includes('ab-1'), 'cancel() must propagate abort to provider for in-flight track');

    // 2. Test unpin() mid-download where provider ignores cancel and finishes late -> late track cleaned up, zero orphans
    const lateSaved = new Set();
    let finishLate = null;
    win.offlineMedia.registerProvider('abortable', {
        priority: 100,
        isAvailable: (id) => lateSaved.has(String(id)),
        download: (track) => new Promise((resolve) => {
            finishLate = () => {
                lateSaved.add(String(track.id));
                resolve(true);
            };
        }),
        cancel: () => false,
        remove: async (id) => {
            lateSaved.delete(String(id));
            return true;
        },
        supported: () => true
    });

    const unpinJob = win.collectionOffline.pinAndDownload('playlist:UnpinRace', {
        type: 'playlist',
        name: 'UnpinRace',
        songs: [{ id: 'race-1', name: 'Race Track' }]
    });
    await new Promise((r) => setTimeout(r, 15));
    const unpinPromise = win.collectionOffline.unpin('playlist:UnpinRace', { removeUnreferenced: true });
    finishLate();
    await Promise.all([unpinJob, unpinPromise]);
    assert.equal(lateSaved.has('race-1'), false, 'Late-completing track after unpin must be cleaned up with zero orphans');
});

test('hydrateLikedSongsForOffline hydrates string IDs online and preserves unresolved string IDs offline without pruning', async () => {
    const stateSrc = read('src/js/state.js');
    const fnStart = stateSrc.indexOf('async function hydrateLikedSongsForOffline(');
    assert.ok(fnStart !== -1, 'state.js must define hydrateLikedSongsForOffline');
    const fnEnd = stateSrc.indexOf('if (typeof window !== \'undefined\') {', fnStart);
    const fnCode = stateSrc.slice(fnStart, fnEnd);

    const storage = createMockLocalStorage();
    const fetchedIds = [];
    const stateObj = {
        likedIds: ['s-mem', 's-api', 's-missing', { id: 's-obj', name: 'Already Object' }],
        libraryIds: [{ id: 's-mem', name: 'From Memory', url: 'https://cdn.example/s-mem.m4a' }],
        playHistory: [],
        queue: [],
        userQueue: [],
        playlists: {},
        currentTrack: null
    };

    const ctx = vm.createContext({
        state: stateObj,
        songStore: { songs: new Map() },
        localStorage: storage,
        navigator: { onLine: true },
        window: {},
        jiosaavnAPI: {
            getSong: async (id) => {
                fetchedIds.push(id);
                if (id === 's-api') return { id: 's-api', name: 'From API', url: 'https://cdn.example/s-api.m4a' };
                return null;
            }
        }
    });
    vm.runInContext(fnCode, ctx);

    const hydratedOnline = await ctx.hydrateLikedSongsForOffline();
    assert.deepEqual(fetchedIds, ['s-api', 's-missing'], 'In-memory track must not trigger API call');
    assert.equal(hydratedOnline.length, 4);
    assert.equal(hydratedOnline[0].name, 'From Memory');
    assert.equal(hydratedOnline[1].name, 'From API');
    assert.equal(hydratedOnline[2], 's-missing', 'Unresolved ID must be preserved for pin trackIds');
    assert.equal(hydratedOnline[3].id, 's-obj');
    assert.equal(JSON.parse(storage.getItem('likedIds'))[1].name, 'From API', 'Hydrated tracks must persist to localStorage');

    // Verify syncPinnedPlaylist preserves unresolved string IDs in pin.trackIds and does not prune them offline
    const env = loadOfflineMediaWithProvider({
        platform: 'ios',
        onLine: false,
        initialSaved: ['s-mem', 's-missing']
    });
    await env.collectionOffline.pinAndDownload('playlist:Liked Songs', {
        type: 'playlist',
        name: 'Liked Songs',
        songs: [{ id: 's-mem', name: 'From Memory' }, { id: 's-missing', name: 'Missing Offline' }]
    });
    const syncRes = await env.collectionOffline.syncPinnedPlaylist('Liked Songs', hydratedOnline);
    assert.equal(syncRes.removedOrphans, 0, 'Unresolved string IDs must not be pruned as orphans');
    assert.equal(env.saved.has('s-missing'), true, 'Already-downloaded track with unresolved string ID must stay saved');
});
