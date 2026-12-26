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
});
