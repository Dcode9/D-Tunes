const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const offlineSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const contextMenuSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'context-menu.js'), 'utf8');

function createMockStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        clear: () => map.clear()
    };
}

function bufferResponse(size = 1024) {
    const bytes = new Uint8Array(size).map((_, i) => (i * 13) % 251);
    return {
        ok: true,
        status: 200,
        headers: { get: () => String(size) },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    };
}

function loadOfflineModule(options = {}) {
    const toasts = [];
    const storage = createMockStorage();
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: options.fetch || (async () => bufferResponse(512)),
        Blob: globalThis.Blob,
        URL: { createObjectURL: (b) => `blob:dtunes/${b.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        localStorage: storage,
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
        ui: {
            showToast: (msg, type, duration, opts) => toasts.push({ msg, type, duration, opts })
        },
        jiosaavnAPI: options.jiosaavnAPI || null,
        electronAPI: options.electronAPI || null,
        isDTunesDesktop: Boolean(options.isDesktop),
        dtunesIsOfflineTrack: options.dtunesIsOfflineTrack || null,
        dtunesRefreshOfflineList: options.dtunesRefreshOfflineList || (async () => {}),
        dtunesResolveStreamUrl: options.dtunesResolveStreamUrl || null,
        confirm: options.confirm || (() => false)
    };
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(offlineSource, context, { filename: 'offline.js' });
    return {
        offlineStore: context.window.offlineStore,
        batch: context.window.batchDownloadManager,
        toasts,
        storage,
        window: context.window
    };
}

test('Batch download queue: enforces max concurrency of 2 and skips already-downloaded tracks', async () => {
    let active = 0;
    let maxActive = 0;
    const fetchedUrls = [];

    const { offlineStore, batch } = loadOfflineModule({
        fetch: async (url) => {
            fetchedUrls.push(url);
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise((r) => setTimeout(r, 25));
            active -= 1;
            return bufferResponse(512);
        }
    });
    await offlineStore.init();

    // Pre-download track t1
    await offlineStore.download({ id: 't1', name: 'Track 1', url: 'https://cdn.example.com/t1.mp4' });
    fetchedUrls.length = 0;

    const tracks = [
        { id: 't1', name: 'Track 1', url: 'https://cdn.example.com/t1.mp4' },
        { id: 't2', name: 'Track 2', url: 'https://cdn.example.com/t2.mp4' },
        { id: 't3', name: 'Track 3', url: 'https://cdn.example.com/t3.mp4' },
        { id: 't4', name: 'Track 4', url: 'https://cdn.example.com/t4.mp4' },
        { id: 't5', name: 'Track 5', url: 'https://cdn.example.com/t5.mp4' }
    ];

    const summary = await batch.startCollection('playlist:Roadtrip', tracks, { label: 'Roadtrip' });

    assert.equal(batch.MAX_CONCURRENCY, 2);
    assert.ok(maxActive <= 2, `Expected concurrency <= 2, observed ${maxActive}`);
    assert.equal(maxActive, 2, 'Should utilize up to 2 concurrent workers');
    assert.equal(fetchedUrls.length, 4, 'Already-downloaded track t1 must be skipped');
    assert.equal(summary.status, 'done');
    assert.equal(summary.completed, 5);
    assert.equal(summary.total, 5);
    assert.equal(summary.skipped, 1);
    for (const t of tracks) {
        assert.equal(offlineStore.isDownloaded(t.id), true);
    }
});

test('Batch download queue: resolves missing stream URLs before downloading', async () => {
    const resolvedIds = [];
    const { offlineStore, batch } = loadOfflineModule({
        dtunesResolveStreamUrl: async (song) => {
            resolvedIds.push(song.id);
            return `https://cdn.example.com/resolved/${song.id}.mp4`;
        },
        fetch: async () => bufferResponse(256)
    });
    await offlineStore.init();

    const summary = await batch.startCollection('album:A1', [
        { id: 's1', name: 'No URL One' },
        { id: 's2', name: 'No URL Two' }
    ], { label: 'Album A1' });

    assert.deepEqual(resolvedIds.sort(), ['s1', 's2']);
    assert.equal(summary.status, 'done');
    assert.equal(summary.completed, 2);
    assert.equal(offlineStore.isDownloaded('s1'), true);
    assert.equal(offlineStore.isDownloaded('s2'), true);
});

test('Batch download queue: cancelling aborts in-flight, clears pending, and retains completed tracks', async () => {
    let releaseFirst;
    const firstDone = new Promise((r) => { releaseFirst = r; });
    let fetchCount = 0;

    const { offlineStore, batch } = loadOfflineModule({
        fetch: async (url, init) => {
            fetchCount += 1;
            if (url.includes('/t1.mp4')) {
                const res = bufferResponse(256);
                setTimeout(() => releaseFirst(), 5);
                return res;
            }
            // Hold t2+ open until aborted
            return new Promise((resolve, reject) => {
                if (init && init.signal) {
                    if (init.signal.aborted) {
                        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                        return;
                    }
                    init.signal.addEventListener('abort', () => {
                        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                    });
                }
            });
        }
    });
    await offlineStore.init();

    const tracks = [
        { id: 't1', name: 'Track 1', url: 'https://cdn.example.com/t1.mp4' },
        { id: 't2', name: 'Track 2', url: 'https://cdn.example.com/t2.mp4' },
        { id: 't3', name: 'Track 3', url: 'https://cdn.example.com/t3.mp4' },
        { id: 't4', name: 'Track 4', url: 'https://cdn.example.com/t4.mp4' }
    ];

    const promise = batch.startCollection('playlist:CancelTest', tracks, { label: 'CancelTest' });
    await firstDone;
    // Wait briefly so t1 finishes encryption/write
    await new Promise((r) => setTimeout(r, 30));

    const cancelled = batch.cancelCollection('playlist:CancelTest');
    assert.equal(cancelled, true);

    const summary = await promise;
    assert.equal(summary.status, 'cancelled');
    assert.equal(offlineStore.isDownloaded('t1'), true, 'Completed track t1 must be retained');
    assert.equal(offlineStore.isDownloaded('t4'), false, 'Pending track t4 must not be downloaded');
    assert.ok(fetchCount < 4, 'Pending tracks should not have been fetched after cancel');
});

test('Batch download queue: reports failed tracks with Retry Failed toast action and retries only failed tracks', async () => {
    let failT2 = true;
    const attempts = { t1: 0, t2: 0 };

    const { offlineStore, batch, toasts } = loadOfflineModule({
        fetch: async (url) => {
            if (url.includes('/t1.mp4')) {
                attempts.t1 += 1;
                return bufferResponse(256);
            }
            if (!url.includes('/api/catalog/stream-proxy')) {
                attempts.t2 += 1;
            }
            if (failT2) return { ok: false, status: 503, headers: { get: () => null } };
            return bufferResponse(256);
        }
    });
    await offlineStore.init();

    const tracks = [
        { id: 't1', name: 'Track 1', url: 'https://cdn.example.com/t1.mp4' },
        { id: 't2', name: 'Track 2', url: 'https://cdn.example.com/t2.mp4' }
    ];

    const summary = await batch.startCollection('playlist:RetryMix', tracks, { label: 'RetryMix' });
    assert.equal(summary.status, 'partial');
    assert.equal(summary.completed, 1);
    assert.equal(summary.failedCount, 1);

    const retryToast = toasts.find((t) => t.opts && t.opts.actionLabel === 'Retry Failed');
    assert.ok(retryToast, 'Summary toast must provide a Retry Failed action');
    assert.match(retryToast.msg, /1 failed/i);

    failT2 = false;
    const retrySummary = await batch.retryFailed('playlist:RetryMix');
    assert.equal(retrySummary.status, 'done');
    assert.equal(attempts.t1, 1, 'Successful track t1 must not be re-fetched on retry');
    assert.equal(attempts.t2, 2, 'Failed track t2 must be retried');
    assert.equal(offlineStore.isDownloaded('t2'), true);
});

test('Batch download queue: stops cleanly and warns when storage quota fills mid-batch', async () => {
    let count = 0;
    const { offlineStore, batch, toasts } = loadOfflineModule({
        fetch: async () => {
            count += 1;
            if (count === 1) return bufferResponse(256);
            const err = new Error('QuotaExceededError: storage is full');
            err.name = 'QuotaExceededError';
            throw err;
        }
    });
    await offlineStore.init();

    const tracks = [
        { id: 'q1', name: 'Q1', url: 'https://cdn.example.com/q1.mp4' },
        { id: 'q2', name: 'Q2', url: 'https://cdn.example.com/q2.mp4' },
        { id: 'q3', name: 'Q3', url: 'https://cdn.example.com/q3.mp4' }
    ];

    const summary = await batch.startCollection('playlist:Quota', tracks, { label: 'Quota' });
    assert.equal(summary.status, 'storage_full');
    assert.equal(summary.storageFull, true);
    assert.ok(toasts.some((t) => /storage is full/i.test(t.msg)), 'User must be warned when storage fills');
});

test('Batch download queue: routes Windows Desktop downloads through electronAPI.downloadTrack', async () => {
    const desktopDownloaded = new Set();
    const calls = [];

    const { batch } = loadOfflineModule({
        isDesktop: true,
        electronAPI: {
            isDesktopApp: true,
            downloadTrack: async (payload) => {
                calls.push(payload);
                desktopDownloaded.add(String(payload.id));
                return { success: true, id: payload.id, name: payload.name };
            },
            deleteOfflineTrack: async (id) => {
                desktopDownloaded.delete(String(id));
                return { success: true };
            }
        },
        dtunesIsOfflineTrack: (id) => desktopDownloaded.has(String(id))
    });

    const summary = await batch.startCollection('playlist:DesktopMix', [
        { id: 'd1', name: 'Desk 1', artist: 'A', url: 'https://cdn.example.com/d1.mp4' },
        { id: 'd2', name: 'Desk 2', artist: 'B', url: 'https://cdn.example.com/d2.mp4' }
    ], { label: 'DesktopMix' });

    assert.equal(summary.status, 'done');
    assert.equal(calls.length, 2, 'Must route through electronAPI.downloadTrack on Windows Desktop');
    assert.equal(batch.isDownloaded('d1'), true);
    assert.equal(batch.isDownloaded('d2'), true);
});

test('Batch download queue: removing a collection protects shared tracks unless confirmed', async () => {
    const { offlineStore, batch } = loadOfflineModule({
        fetch: async () => bufferResponse(256)
    });
    await offlineStore.init();

    const shared = { id: 'shared-1', name: 'Shared', url: 'https://cdn.example.com/shared.mp4' };
    const onlyA = { id: 'only-a', name: 'Only A', url: 'https://cdn.example.com/a.mp4' };
    const onlyB = { id: 'only-b', name: 'Only B', url: 'https://cdn.example.com/b.mp4' };

    await batch.startCollection('playlist:A', [shared, onlyA], { label: 'A', silent: true });
    await batch.startCollection('playlist:B', [shared, onlyB], { label: 'B', silent: true });

    // User declines removing shared tracks
    const res1 = await batch.removeCollection('playlist:A', [shared, onlyA], {
        confirmShared: () => false,
        silent: true
    });
    assert.equal(res1.removed, 1);
    assert.equal(res1.keptShared, 1);
    assert.equal(offlineStore.isDownloaded('only-a'), false, 'Exclusive track must be deleted');
    assert.equal(offlineStore.isDownloaded('shared-1'), true, 'Shared track must be kept when user declines');

    // Re-add A and now user confirms removing shared tracks
    await batch.startCollection('playlist:A', [shared, onlyA], { label: 'A', silent: true });
    const res2 = await batch.removeCollection('playlist:A', [shared, onlyA], {
        confirmShared: () => true,
        silent: true
    });
    assert.equal(res2.removed, 2);
    assert.equal(res2.keptShared, 0);
    assert.equal(offlineStore.isDownloaded('shared-1'), false, 'Shared track is deleted when user confirms');
});

test('Offline home: displays honest 0 of N tracks downloaded for uncached Daily Mixes and X of Y ready offline for cached ones', async () => {
    const env = createTestEnvironment();
    const future = new Date(Date.now() + 6 * 3600000).toISOString();
    env.localStorage.setItem('dtunes_daily_mixes_cache_v1', JSON.stringify({
        userId: 'u1',
        dateKey: '2026-12-12',
        generatedAt: new Date().toISOString(),
        expiresAt: future,
        playlists: [
            {
                categoryTitle: 'Uncached Chill Mix',
                title: 'Uncached Chill Mix',
                styleIndex: 0,
                songs: [
                    { id: 'u1', name: 'Track U1', artist: 'A', img: 'https://cdn.example.com/u1.jpg', url: 'https://cdn.example.com/u1.mp4' },
                    { id: 'u2', name: 'Track U2', artist: 'B', img: 'https://cdn.example.com/u2.jpg', url: 'https://cdn.example.com/u2.mp4' }
                ]
            },
            {
                categoryTitle: 'Downloaded Drive Mix',
                title: 'Downloaded Drive Mix',
                styleIndex: 1,
                songs: [
                    { id: 'd1', name: 'Track D1', artist: 'C', img: 'https://cdn.example.com/d1.jpg', url: 'https://cdn.example.com/d1.mp4' },
                    { id: 'd2', name: 'Track D2', artist: 'D', img: 'https://cdn.example.com/d2.jpg', url: 'https://cdn.example.com/d2.mp4' }
                ]
            }
        ]
    }));

    const downloadedSet = new Set(['d1']);
    env.window.songStore = { add: () => 's', get: () => null, set: () => {} };
    env.window.offlineStore = {
        list: async () => [],
        isDownloaded: (id) => downloadedSet.has(String(id))
    };
    env.window.dtunesIsOfflineTrack = () => false;
    env.window.__dtunesIsOffline = () => true;
    env.window.__dtunesIsOnline = () => false;

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON,
        Map,
        Set,
        Date,
        Promise,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        FALLBACK_ART: 'DTunes.svg',
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] },
        songStore: env.window.songStore,
        ui: { createCard: (s) => `<div>${s.name}</div>` },
        utils: { escapeHtml: (s) => String(s ?? ''), deduplicateSongs: (a) => a || [] },
        player: { playDirect: () => {} }
    });
    vm.runInContext(aiHubSource, context);

    await context.window.aiHome.renderAIHome();
    const html = env.document.getElementById('ai-hub-container').innerHTML;

    assert.equal(html.includes('Your daily mixes, ready for offline listening.'), false, 'Must not claim uncached Daily Mixes are ready for offline listening');
    assert.ok(html.includes('0 of 2 tracks downloaded'), 'Uncached mix must show 0 of 2 tracks downloaded');
    assert.ok(html.includes('1 of 2 tracks ready offline'), 'Partially downloaded mix must show 1 of 2 tracks ready offline');
});

test('All six download surfaces and offline gating contracts are wired', () => {
    assert.ok(indexSource.includes('id="playlist-download-slot"'), 'Surface 1: #view-playlist download slot');
    assert.ok(indexSource.includes('id="album-download-slot"'), 'Surface 2: #view-album download slot');
    assert.ok(indexSource.includes('id="liked-download-slot"'), 'Surface 3: #library-tab-content-liked download slot');
    assert.ok(indexSource.includes('id="cm-pl-download"'), 'Surface 4: #cm-playlist-options download button');
    assert.ok(aiHubSource.includes('data-daily-mix-dl-slot'), 'Surface 5: Daily Mix batch download control');
    assert.ok(contextMenuSource.includes('batchDownloadManager') && contextMenuSource.includes('cm-download'), 'Surface 6: Cross-platform #cm-download');
    assert.ok(uiSource.includes('dtunesIsOfflineTrack') && uiSource.includes('renderCollectionDownloadControl'), 'UI supports desktop offline checks and collection download controls');
});
