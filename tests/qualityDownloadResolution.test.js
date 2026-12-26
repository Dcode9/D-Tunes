const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const apiPath = path.join(ROOT, 'src', 'js', 'api.js');
const offlinePath = path.join(ROOT, 'src', 'js', 'offline.js');
const desktopPath = path.join(ROOT, 'src', 'js', 'desktop.js');
const mainPath = path.join(ROOT, 'main.js');
const indexPath = path.join(ROOT, 'index.html');

const read = (file) => fs.readFileSync(file, 'utf8');

function bufferResponse(bytes) {
    return {
        ok: true,
        status: 200,
        headers: { get: () => String(bytes.byteLength) },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    };
}

function jsonResponse(payload) {
    return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => payload
    };
}

function createClientSandbox(options = {}) {
    const fetchedUrls = [];
    const toasts = [];
    const ipcCalls = [];
    let isOnline = options.online !== undefined ? options.online : true;

    const state = {
        quality: options.quality || 'high'
    };

    const customFetch = async (url, init) => {
        fetchedUrls.push(String(url));
        if (options.fetch) return options.fetch(url, init);
        return bufferResponse(new Uint8Array(256).fill(42));
    };

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: customFetch,
        Blob: globalThis.Blob,
        URL: { createObjectURL: (blob) => `blob:dtunes/${blob.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        DOMException: globalThis.DOMException,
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
        FALLBACK_ART: 'DTunes.svg',
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        utils: {
            decodeHtml: (s) => String(s || ''),
            deduplicateSongs: (list) => list,
            areDuplicateTracks: () => false
        },
        state,
        navigator: {
            get onLine() { return isOnline; }
        },
        location: { protocol: 'https:', hostname: 'dtunes.app' },
        document: {
            getElementById: () => null,
            addEventListener: () => {}
        },
        CustomEvent: function CustomEvent(type, init) {
            this.type = type;
            this.detail = init && init.detail;
        },
        addEventListener: () => {},
        dispatchEvent: () => true,
        ui: {
            showToast: (msg, type) => toasts.push({ msg, type })
        }
    };

    if (options.desktop) {
        const offlineEntries = [];
        sandbox.electronAPI = {
            isDesktopApp: true,
            downloadTrack: options.downloadTrack || (async (payload) => {
                ipcCalls.push(payload);
                offlineEntries.push({
                    id: payload.id,
                    name: payload.name,
                    artist: payload.artist,
                    album: payload.album,
                    img: payload.img,
                    duration: payload.duration,
                    quality: payload.quality,
                    size: 1024
                });
                return { success: true, id: payload.id, name: payload.name, quality: payload.quality };
            }),
            listOfflineTracks: async () => offlineEntries.slice(),
            deleteOfflineTrack: async (id) => {
                const idx = offlineEntries.findIndex((e) => String(e.id) === String(id));
                if (idx >= 0) offlineEntries.splice(idx, 1);
                return { success: true };
            }
        };
    }

    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);

    vm.runInContext(read(apiPath), context, { filename: 'api.js' });
    vm.runInContext(read(offlinePath), context, { filename: 'offline.js' });
    if (options.desktop) {
        vm.runInContext(read(desktopPath), context, { filename: 'desktop.js' });
    }

    return {
        context,
        state,
        fetchedUrls,
        toasts,
        ipcCalls,
        setOnline: (val) => { isOnline = Boolean(val); },
        jiosaavnAPI: context.window.jiosaavnAPI,
        offlineStore: context.window.offlineStore,
        dtunesDownloadTrack: context.window.dtunesDownloadTrack,
        dtunesCancelDownload: context.window.dtunesCancelDownload,
        dtunesOfflineList: context.window.dtunesOfflineList
    };
}

const FIVE_TIER_DOWNLOAD_URLS = [
    { quality: '12kbps', url: 'https://aac.saavncdn.com/871/track_12.mp4' },
    { quality: '48kbps', url: 'https://aac.saavncdn.com/871/track_48.mp4' },
    { quality: '96kbps', url: 'https://aac.saavncdn.com/871/track_96.mp4' },
    { quality: '160kbps', url: 'https://aac.saavncdn.com/871/track_160.mp4' },
    { quality: '320kbps', url: 'https://aac.saavncdn.com/871/track_320.mp4' }
];

test('Shared resolver selects 96, 160, and 320 kbps streams matching state.quality', async () => {
    const env = createClientSandbox({ quality: 'low' });
    const song = {
        id: 't-1',
        name: 'Multi Bitrate',
        url: 'https://aac.saavncdn.com/871/track_320.mp4',
        downloadUrl: FIVE_TIER_DOWNLOAD_URLS
    };

    const low = await env.jiosaavnAPI.resolveStreamUrl(song);
    assert.equal(low.url, 'https://aac.saavncdn.com/871/track_96.mp4');
    assert.equal(low.quality, 'low');

    env.state.quality = 'medium';
    const med = await env.jiosaavnAPI.resolveStreamUrl(song);
    assert.equal(med.url, 'https://aac.saavncdn.com/871/track_160.mp4');
    assert.equal(med.quality, 'medium');

    env.state.quality = 'high';
    const high = await env.jiosaavnAPI.resolveStreamUrl(song);
    assert.equal(high.url, 'https://aac.saavncdn.com/871/track_320.mp4');
    assert.equal(high.quality, 'high');
});

test('Shared resolver ignores cached 320 kbps song.url when state.quality is low or medium and fetches from getSong', async () => {
    const apiCalls = [];
    const env = createClientSandbox({
        quality: 'low',
        fetch: async (url) => {
            apiCalls.push(String(url));
            if (String(url).includes('/songs/cached-320')) {
                return jsonResponse({
                    success: true,
                    data: [{
                        id: 'cached-320',
                        name: 'Cached Song',
                        primaryArtists: 'Artist',
                        duration: 210,
                        downloadUrl: FIVE_TIER_DOWNLOAD_URLS
                    }]
                });
            }
            return bufferResponse(new Uint8Array(128).fill(7));
        }
    });

    const cachedSong = {
        id: 'cached-320',
        name: 'Cached Song',
        artist: 'Artist',
        url: 'https://aac.saavncdn.com/871/track_320.mp4'
    };

    const lowRes = await env.jiosaavnAPI.resolveStreamUrl(cachedSong);
    assert.equal(lowRes.url, 'https://aac.saavncdn.com/871/track_96.mp4');
    assert.equal(lowRes.quality, 'low');
    assert.ok(apiCalls.some((u) => u.includes('/songs/cached-320')), 'must fetch fresh track data via getSong');

    env.state.quality = 'medium';
    const medRes = await env.jiosaavnAPI.resolveStreamUrl(cachedSong);
    assert.equal(medRes.url, 'https://aac.saavncdn.com/871/track_160.mp4');
    assert.equal(medRes.quality, 'medium');
});

test('Shared resolver falls back to nearest available bitrate and records actual fetched tier', async () => {
    const env = createClientSandbox({ quality: 'high' });

    const twoTiersLowMed = {
        id: 'two-tier-1',
        name: 'Only Low and Medium',
        downloadUrl: [
            { quality: '96kbps', url: 'https://aac.saavncdn.com/871/two_96.mp4' },
            { quality: '160kbps', url: 'https://aac.saavncdn.com/871/two_160.mp4' }
        ]
    };
    const resHigh = await env.jiosaavnAPI.resolveStreamUrl(twoTiersLowMed);
    assert.equal(resHigh.url, 'https://aac.saavncdn.com/871/two_160.mp4');
    assert.equal(resHigh.quality, 'medium', 'must record actual fetched tier (medium), not requested high');

    env.state.quality = 'low';
    const twoTiersMedHigh = {
        id: 'two-tier-2',
        name: 'Only Medium and High',
        downloadUrl: [
            { quality: '160kbps', url: 'https://aac.saavncdn.com/871/two_160.mp4' },
            { quality: '320kbps', url: 'https://aac.saavncdn.com/871/two_320.mp4' }
        ]
    };
    const resLow = await env.jiosaavnAPI.resolveStreamUrl(twoTiersMedHigh);
    assert.equal(resLow.url, 'https://aac.saavncdn.com/871/two_160.mp4');
    assert.equal(resLow.quality, 'medium', 'must fall back to nearest tier (160 kbps -> medium)');
});

test('Web offlineStore.download respects state.quality and records actual resolved quality tier', async () => {
    const plain96 = new Uint8Array(512).fill(3);
    const plain160 = new Uint8Array(768).fill(5);
    const env = createClientSandbox({
        quality: 'low',
        fetch: async (url) => {
            const u = String(url);
            if (u.includes('/songs/web-1')) {
                return jsonResponse({
                    success: true,
                    data: [{
                        id: 'web-1',
                        name: 'Web Track',
                        primaryArtists: 'Singer',
                        duration: 200,
                        downloadUrl: FIVE_TIER_DOWNLOAD_URLS
                    }]
                });
            }
            if (u.includes('/songs/web-limited')) {
                return jsonResponse({
                    success: true,
                    data: [{
                        id: 'web-limited',
                        name: 'Limited Tier Track',
                        primaryArtists: 'Singer',
                        duration: 180,
                        downloadUrl: [
                            { quality: '160kbps', url: 'https://aac.saavncdn.com/871/limited_160.mp4' }
                        ]
                    }]
                });
            }
            if (u.includes('_96.mp4')) return bufferResponse(plain96);
            if (u.includes('_160.mp4')) return bufferResponse(plain160);
            throw new Error(`Unexpected fetch URL: ${u}`);
        }
    });
    await env.offlineStore.init();

    // 1. Cached 320 kbps song downloaded under state.quality = 'low' fetches 96 kbps and records 'low'
    const metaLow = await env.offlineStore.download({
        id: 'web-1',
        name: 'Web Track',
        artist: 'Singer',
        url: 'https://aac.saavncdn.com/871/track_320.mp4'
    });
    assert.equal(metaLow.quality, 'low');
    assert.ok(env.fetchedUrls.includes('https://aac.saavncdn.com/871/track_96.mp4'));
    assert.ok(!env.fetchedUrls.includes('https://aac.saavncdn.com/871/track_320.mp4'));

    // 2. Track with only 160 kbps available when state.quality = 'high' records actual tier 'medium'
    env.state.quality = 'high';
    const metaLimited = await env.offlineStore.download({
        id: 'web-limited',
        name: 'Limited Tier Track',
        artist: 'Singer'
    });
    assert.equal(metaLimited.quality, 'medium', 'metaFromSong must record actual resolved tier instead of blindly copying state.quality');
    assert.ok(env.fetchedUrls.includes('https://aac.saavncdn.com/871/limited_160.mp4'));

    // 3. Changing state.quality does not re-download existing track and playback still works
    env.state.quality = 'medium';
    const fetchCountBefore = env.fetchedUrls.length;
    const existingMeta = await env.offlineStore.download({ id: 'web-1', name: 'Web Track' });
    assert.equal(existingMeta.quality, 'low');
    assert.equal(env.fetchedUrls.length, fetchCountBefore, 'already-downloaded track must not be re-downloaded');
    const playUrl = await env.offlineStore.getPlayUrl('web-1');
    assert.ok(String(playUrl).startsWith('blob:'));
});

test('Web offlineStore.download succeeds for cloud-synced URL-less track via jiosaavnAPI.getSong', async () => {
    const plain = new Uint8Array(1024).fill(9);
    const env = createClientSandbox({
        quality: 'medium',
        fetch: async (url) => {
            const u = String(url);
            if (u.includes('/songs/cloud-sync-42')) {
                return jsonResponse({
                    success: true,
                    data: [{
                        id: 'cloud-sync-42',
                        name: 'Synced Anthem',
                        primaryArtists: 'Cloud Artist',
                        duration: 245,
                        downloadUrl: FIVE_TIER_DOWNLOAD_URLS
                    }]
                });
            }
            if (u === 'https://aac.saavncdn.com/871/track_160.mp4') {
                return bufferResponse(plain);
            }
            throw new Error(`Unexpected URL: ${u}`);
        }
    });
    await env.offlineStore.init();

    // Shape produced by dverseClient.songFromTrack (no url or downloadUrl field)
    const cloudTrack = {
        id: 'cloud-sync-42',
        name: 'Synced Anthem',
        title: 'Synced Anthem',
        artist: 'Cloud Artist',
        album: 'Cloud Album',
        img: 'DTunes.svg',
        source: 'jiosaavn'
    };

    const meta = await env.offlineStore.download(cloudTrack);
    assert.equal(meta.id, 'cloud-sync-42');
    assert.equal(meta.quality, 'medium');
    assert.equal(meta.duration, 245);
    assert.equal(env.offlineStore.isDownloaded('cloud-sync-42'), true);
    const playUrl = await env.offlineStore.getPlayUrl('cloud-sync-42');
    assert.ok(String(playUrl).startsWith('blob:'));
});

test('Web offlineStore.download supports cancellation before and during URL resolution', async () => {
    let resolveApi;
    const audioFetches = [];
    const env = createClientSandbox({
        quality: 'low',
        fetch: async (url) => {
            const u = String(url);
            if (u.includes('/songs/cancel-during-resolve')) {
                return new Promise((resolve) => { resolveApi = resolve; });
            }
            audioFetches.push(u);
            return bufferResponse(new Uint8Array(256).fill(1));
        }
    });
    await env.offlineStore.init();

    // Cancel DURING URL resolution
    const pending = env.offlineStore.download({
        id: 'cancel-during-resolve',
        name: 'Slow Resolve Track'
    });
    assert.equal(env.offlineStore.cancel('cancel-during-resolve'), true);

    await assert.rejects(pending, (err) => err && (err.name === 'AbortError' || /cancel/i.test(err.message)));
    if (resolveApi) {
        resolveApi(jsonResponse({
            success: true,
            data: [{ id: 'cancel-during-resolve', name: 'Slow Resolve Track', downloadUrl: FIVE_TIER_DOWNLOAD_URLS }]
        }));
    }
    assert.equal(audioFetches.length, 0, 'aborted download must not fetch audio');
    assert.equal(env.offlineStore.isDownloaded('cancel-during-resolve'), false);
    assert.equal(await env.offlineStore._internals.readTrack('cancel-during-resolve'), null);
    assert.equal(env.offlineStore.getProgress('cancel-during-resolve').status, 'cancelled');

    // Cancel BEFORE URL resolution (pre-aborted signal)
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
        () => env.offlineStore.download({ id: 'cancel-before', name: 'Pre-aborted' }, { signal: preAborted.signal }),
        (err) => err && (err.name === 'AbortError' || /cancel/i.test(err.message))
    );
    assert.equal(env.offlineStore.isDownloaded('cancel-before'), false);
    assert.equal(env.offlineStore.getProgress('cancel-before').status, 'cancelled');
});

test('Web offlineStore.download returns clear errors when offline or catalog returns no playable URL', async () => {
    const env = createClientSandbox({
        quality: 'low',
        online: false,
        fetch: async () => jsonResponse({ success: true, data: [] })
    });
    await env.offlineStore.init();

    await assert.rejects(
        () => env.offlineStore.download({ id: 'offline-track', name: 'Offline Track' }),
        /offline/i,
        'offline URL-less download must return a clear offline error'
    );

    env.setOnline(true);
    await assert.rejects(
        () => env.offlineStore.download({ id: 'missing-track', name: 'Missing Track' }),
        /no downloadable audio source/i,
        'URL-less track with empty API response must return a clear error'
    );
});

test('Desktop dtunesDownloadTrack resolves quality-aware URL, passes quality to Electron IPC, and supports cancellation', async () => {
    let resolveSlowSong;
    const env = createClientSandbox({
        desktop: true,
        quality: 'low',
        fetch: async (url) => {
            const u = String(url);
            if (u.includes('/songs/desk-1')) {
                return jsonResponse({
                    success: true,
                    data: [{
                        id: 'desk-1',
                        name: 'Desktop Song',
                        primaryArtists: 'Desktop Artist',
                        duration: 195,
                        downloadUrl: FIVE_TIER_DOWNLOAD_URLS
                    }]
                });
            }
            if (u.includes('/songs/desk-cancel')) {
                return new Promise((resolve) => { resolveSlowSong = resolve; });
            }
            return bufferResponse(new Uint8Array(256).fill(1));
        }
    });

    // Cached 320 kbps URL must NOT be reused when state.quality is 'low'
    await env.dtunesDownloadTrack({
        id: 'desk-1',
        name: 'Desktop Song',
        artist: 'Desktop Artist',
        url: 'https://aac.saavncdn.com/871/track_320.mp4'
    });

    assert.equal(env.ipcCalls.length, 1);
    assert.equal(env.ipcCalls[0].url, 'https://aac.saavncdn.com/871/track_96.mp4');
    assert.equal(env.ipcCalls[0].quality, 'low');

    // Cancellation during URL resolution must not call electronAPI.downloadTrack
    const pendingDesktop = env.dtunesDownloadTrack({
        id: 'desk-cancel',
        name: 'Cancelled Desktop Track'
    });
    assert.equal(env.dtunesCancelDownload('desk-cancel'), true);
    await pendingDesktop;
    if (resolveSlowSong) {
        resolveSlowSong(jsonResponse({ success: true, data: [] }));
    }
    assert.equal(env.ipcCalls.length, 1, 'cancelled desktop download must not invoke electronAPI.downloadTrack');
});

test('Electron main.js handleDownloadTrack persists quality in offline_index.json and preserves legacy entries', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-offline-test-'));
    const offlineDir = path.join(tmpDir, 'offline_media');
    const indexFile = path.join(tmpDir, 'offline_index.json');
    const keyFile = path.join(tmpDir, 'offline.key');
    // Seed a legacy entry without a quality field
    fs.writeFileSync(indexFile, JSON.stringify({
        'legacy-1': {
            id: 'legacy-1',
            name: 'Legacy Track',
            artist: 'Old Artist',
            file: 'legacy-1.dtune',
            size: 512,
            downloadedAt: 1700000000000
        }
    }));

    const mockElectron = {
        app: {
            userAgentFallback: '',
            setName: () => {},
            setAppUserModelId: () => {},
            setAsDefaultProtocolClient: () => {},
            isDefaultProtocolClient: () => true,
            requestSingleInstanceLock: () => true,
            getPath: () => tmpDir,
            commandLine: { appendSwitch: () => {} },
            whenReady: () => ({ then: () => {} }),
            on: () => {},
            quit: () => {}
        },
        BrowserWindow: class {},
        ipcMain: { on: () => {}, handle: () => {} },
        shell: { openExternal: async () => {} },
        globalShortcut: { unregisterAll: () => {} },
        Menu: { setApplicationMenu: () => {} },
        session: { fromPartition: () => ({}) },
        protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
        safeStorage: {
            isEncryptionAvailable: () => false,
            encryptString: (s) => Buffer.from(s, 'utf8'),
            decryptString: (b) => b.toString('utf8')
        },
        nativeImage: { createFromPath: () => ({}) },
        net: { isOnline: () => true, fetch: async () => { throw new Error('not stubbed'); } }
    };

    delete require.cache[mainPath];
    const origLoad = Module._load;
    let createOfflineManager;
    Module._load = function patchedLoad(request, parent, isMain) {
        if (request === 'electron') return mockElectron;
        return origLoad.call(this, request, parent, isMain);
    };
    try {
        ({ createOfflineManager } = require(mainPath));
    } finally {
        Module._load = origLoad;
    }

    try {
        const audioBytes = Buffer.from('mock-aac-audio-bytes-96kbps');
        const mgr = createOfflineManager({
            offlineDir,
            offlineIndexPath: indexFile,
            offlineKeyFile: keyFile,
            safeStorage: mockElectron.safeStorage,
            net: {
                fetch: async () => ({
                    ok: true,
                    status: 200,
                    arrayBuffer: async () => audioBytes.buffer.slice(audioBytes.byteOffset, audioBytes.byteOffset + audioBytes.byteLength)
                })
            }
        });

        const res = await mgr.handleDownloadTrack({
            id: 'new-96',
            name: 'Low Bitrate Track',
            artist: 'Artist',
            album: 'Album',
            duration: 180,
            quality: 'low',
            url: 'https://aac.saavncdn.com/871/track_96.mp4'
        });

        assert.equal(res.success, true);
        assert.equal(res.quality, 'low');

        const written = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
        assert.equal(written['new-96'].quality, 'low', 'offline_index.json must persist resolved quality');
        assert.equal(written['legacy-1'].id, 'legacy-1', 'legacy entries without quality must remain intact');
        assert.equal(written['legacy-1'].quality, undefined);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('Constraint: #setting-audio-quality in index.html remains unchanged with 96, 160, and 320 kbps options', () => {
    const html = read(indexPath);
    assert.ok(html.includes('id="setting-audio-quality"'), '#setting-audio-quality control must exist');
    assert.ok(html.includes('value="low"'), 'low quality option must exist');
    assert.ok(html.includes('value="medium"'), 'medium quality option must exist');
    assert.ok(html.includes('value="high"'), 'high quality option must exist');
    assert.ok(html.includes("onchange=\"ui.updateSettings('quality', this.value)\""), 'control must remain wired to ui.updateSettings');
});
