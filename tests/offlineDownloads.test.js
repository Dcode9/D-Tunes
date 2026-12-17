const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const offlinePath = path.join(ROOT, 'src', 'js', 'offline.js');
const contextMenuPath = path.join(ROOT, 'src', 'js', 'context-menu.js');
const playerPath = path.join(ROOT, 'src', 'js', 'player.js');
const mainPath = path.join(ROOT, 'src', 'js', 'main.js');
const indexPath = path.join(ROOT, 'index.html');

const read = (file) => fs.readFileSync(file, 'utf8');

// Loads the real src/js/offline.js in an isolated ECMAScript context. There is no
// IndexedDB in Node, so the module exercises its in-memory fallback while still
// using the platform WebCrypto implementation (the same AES-GCM path browsers run).
function loadOfflineStore(options = {}) {
    let urlCounter = 0;
    const createdUrls = [];
    const revokedUrls = [];
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: options.fetch || (async () => { throw new Error('fetch not stubbed'); }),
        Blob: globalThis.Blob,
        URL: options.URL || {
            createObjectURL: (blob) => {
                const url = `blob:dtunes/${++urlCounter}/${blob.size}/${blob.type || ''}`;
                createdUrls.push({ url, size: blob.size, type: blob.type });
                return url;
            },
            revokeObjectURL: (url) => {
                revokedUrls.push(url);
            }
        },
        navigator: options.navigator || undefined,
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
    if (options.jiosaavnAPI) {
        sandbox.jiosaavnAPI = options.jiosaavnAPI;
    }
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(`${read(offlinePath)}\n;window.__loadedOfflineStore = offlineStore;`, context, { filename: 'offline.js' });
    const store = context.__loadedOfflineStore || context.window.offlineStore;
    if (!store) throw new Error('offline.js did not expose offlineStore');
    store._testHooks = { createdUrls, revokedUrls };
    return store;
}

function bufferResponse(bytes) {
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    };
}

function streamResponse(chunks) {
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    let index = 0;
    return {
        ok: true,
        status: 200,
        headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? String(total) : null) },
        body: {
            getReader: () => ({
                read: async () => (index < chunks.length ? { done: false, value: chunks[index++] } : { done: true, value: undefined }),
                cancel: async () => {}
            })
        }
    };
}

test('Offline downloads: module, encryption contract and app wiring exist', () => {
    const offline = read(offlinePath);

    assert.match(offline, /DB_NAME = 'dtunes-offline'/, 'downloads must live in a dedicated IndexedDB database');
    assert.match(offline, /name: 'AES-GCM'/, 'audio must be sealed with AES-GCM');
    assert.match(offline, /length: 256/, 'the vault key must be 256-bit');
    assert.match(
        offline,
        /generateKey\(\s*\{ name: 'AES-GCM', length: 256 \},\s*false,/,
        'the master key must be generated as NON-extractable so stored bytes are useless outside the app'
    );
    assert.match(offline, /getRandomValues/, 'every track needs a fresh IV');
    assert.ok(offline.includes('window.offlineStore = offlineStore;'), 'offline store must be exposed globally');

    const index = read(indexPath);
    const buildScript = read(path.join(ROOT, 'scripts', 'build-web.mjs'));
    const loadedDirectly = index.includes('src/js/offline.js') && index.indexOf('src/js/offline.js') < index.indexOf('src/js/player.js');
    const loadedBundled = index.includes('dist/app.min.js') && buildScript.includes('src/js/offline.js') && buildScript.indexOf('src/js/offline.js') < buildScript.indexOf('src/js/player.js');
    assert.ok(loadedDirectly || loadedBundled, 'index.html must load src/js/offline.js before src/js/player.js (directly or via dist/app.min.js)');
    assert.ok(index.includes('id="cm-download"'), 'context menu must expose the download action');
    assert.ok(index.includes('id="library-downloads"'), 'Library must expose the Offline Downloads list');
    assert.ok(index.includes('Offline Downloads'), 'Library must label the Offline Downloads section');

    assert.ok(read(contextMenuPath).includes("getElementById('cm-download')"), 'context menu must wire the download action');
    assert.ok(read(playerPath).includes('offlineStore.getPlayUrl'), 'player must resolve offline blob URLs');
    assert.ok(read(mainPath).includes('offlineStore.init()'), 'app init must boot the offline store');
});

test('Offline downloads: audio is encrypted at rest and only decryptable in-app', async () => {
    const plain = new Uint8Array(4096).map((_, index) => (index * 7) % 251);
    const store = loadOfflineStore({ fetch: async () => bufferResponse(plain) });

    await store.init();
    assert.equal(store.isDownloaded('saavn-1'), false);

    const events = [];
    store.onChange((current) => events.push(current.usage().count));

    const meta = await store.download({
        id: 'saavn-1',
        name: 'Kesariya',
        artist: 'Arijit Singh',
        duration: 268,
        url: 'https://aac.saavncdn.com/871/kesariya_320.mp4'
    });

    assert.equal(meta.id, 'saavn-1');
    assert.equal(meta.name, 'Kesariya');
    assert.equal(meta.source, 'offline');
    assert.equal(store.isDownloaded('saavn-1'), true);
    assert.equal(store.usage().count, 1);
    assert.ok(store.usage().bytes > 0, 'usage must report stored bytes');
    assert.ok(events.length > 0, 'onChange must fire so the UI can react');

    const record = await store._internals.readTrack('saavn-1');
    assert.ok(record && record.bytes && record.iv, 'an encrypted record must be persisted');

    const cipher = new Uint8Array(record.bytes);
    assert.equal(cipher.byteLength, plain.byteLength + 16, 'AES-GCM appends a 16-byte auth tag');
    assert.notDeepEqual(
        Array.from(cipher.slice(0, 16)),
        Array.from(plain.slice(0, 16)),
        'stored bytes must not be the plain audio'
    );

    const key = await store._internals.getKey();
    assert.equal(key.extractable, false, 'the master key must never be exportable');
    assert.equal(key.algorithm.name, 'AES-GCM');

    const decrypted = await store._internals.decryptBytes(record.iv, record.bytes);
    assert.deepEqual(Array.from(new Uint8Array(decrypted)), Array.from(plain), 'the app must decrypt its own copy');

    const blobUrl = await store.getPlayUrl('saavn-1');
    assert.ok(String(blobUrl).startsWith('blob:'), 'offline playback must use a local blob URL');
    assert.equal(store.getPlayUrlSync('saavn-1'), blobUrl, 'decrypted URLs are cached per track');
    assert.equal(await store.resolvePlayUrl({ id: 'saavn-1' }), blobUrl, 'offline copies win over the network');
    assert.equal(
        await store.resolvePlayUrl({ id: 'not-saved', url: 'https://aac.saavncdn.com/live.mp4' }),
        'https://aac.saavncdn.com/live.mp4',
        'tracks without an offline copy fall back to streaming'
    );

    const listed = await store.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, 'saavn-1');
    assert.equal(listed[0].size, cipher.byteLength);

    await store.remove('saavn-1');
    assert.equal(store.isDownloaded('saavn-1'), false);
    assert.deepEqual(await store.list(), []);
    assert.equal(await store._internals.readTrack('saavn-1'), null);
    assert.equal(store.usage().count, 0);
});

test('Offline downloads: streamed progress, size limits and rejection paths', async () => {
    const chunks = [new Uint8Array(1024).fill(1), new Uint8Array(1024).fill(2), new Uint8Array(512).fill(3)];
    const store = loadOfflineStore({ fetch: async () => streamResponse(chunks) });
    await store.init();

    const seen = [];
    store.onChange(() => {
        const job = store.getProgress('stream-1');
        if (job) seen.push(`${job.status}:${job.received}`);
    });

    await store.download({ id: 'stream-1', name: 'Streamed', url: 'https://aac.saavncdn.com/871/stream_320.mp4' });

    assert.equal(store.isDownloaded('stream-1'), true);
    assert.ok(seen.some((entry) => entry.startsWith('downloading:1024')), 'progress must be reported per chunk');
    assert.ok(seen.some((entry) => entry === 'done:2576'), 'completion must be reported with the sealed size');
    assert.equal(store.formatProgress({ status: 'downloading', received: 50, total: 100 }), '50%');

    assert.equal(store.supported(), true, 'WebCrypto is available in this environment');

    await assert.rejects(
        () => store.download({ id: 'no-url', name: 'Broken' }),
        /no downloadable audio source/,
        'tracks without a stream URL cannot be saved'
    );
    await assert.rejects(() => store.download({ name: 'No id', url: 'https://x/y.mp4' }), /missing an id/);

    const failing = loadOfflineStore({ fetch: async () => ({ ok: false, status: 503, headers: { get: () => null } }) });
    await failing.init();
    await assert.rejects(() => failing.download({ id: 'boom', url: 'https://aac.saavncdn.com/871/boom.mp4' }), /HTTP 503/);
    assert.equal(failing.isDownloaded('boom'), false);
    assert.equal(failing.getProgress('boom').status, 'error');
});

test('Offline downloads: cancellation aborts cleanly and stores nothing', async () => {
    const store = loadOfflineStore({ fetch: async () => streamResponse([new Uint8Array(2048).fill(9)]) });
    await store.init();

    const pending = store.download({ id: 'cancel-me', name: 'Cancel', url: 'https://aac.saavncdn.com/871/cancel_160.mp4' });
    assert.equal(store.cancel('cancel-me'), true, 'an in-flight download must be cancellable');

    await assert.rejects(pending, (err) => err && (err.name === 'AbortError' || /cancel/i.test(err.message)));
    assert.equal(store.isDownloaded('cancel-me'), false);
    assert.equal(await store._internals.readTrack('cancel-me'), null);
    assert.equal(store.getProgress('cancel-me').status, 'cancelled');
});

test('Offline hardening: bounded 3-entry LRU Blob URL cache revokes oldest unpinned entries across 10+ tracks', async () => {
    const plain = new Uint8Array(512).fill(7);
    const store = loadOfflineStore({ fetch: async () => bufferResponse(plain) });
    await store.init();

    for (let i = 1; i <= 10; i++) {
        await store.download({ id: `track-${i}`, name: `Track ${i}`, url: `https://aac.saavncdn.com/t${i}.mp4` });
    }

    for (let i = 1; i <= 10; i++) {
        const url = await store.getPlayUrl(`track-${i}`);
        assert.ok(url && url.startsWith('blob:'), `track-${i} must resolve a blob URL`);
        assert.ok(store._internals.blobUrls.size <= 3, `blobUrls.size (${store._internals.blobUrls.size}) must never exceed 3`);
        assert.ok(store.blobUrlCount() <= 3);
    }

    assert.equal(store._internals.blobUrls.size, 3);
    assert.equal(store._testHooks.createdUrls.length, 10);
    assert.equal(store._testHooks.revokedUrls.length, 7, '7 older Blob URLs must have been revoked');
    assert.equal(store.getPlayUrlSync('track-1'), null, 'oldest track should be evicted');
    assert.ok(store.getPlayUrlSync('track-10'), 'most recent track should remain cached');
});

test('Offline hardening: pinned active and preloaded tracks are never evicted during playback', async () => {
    const plain = new Uint8Array(256).fill(3);
    const store = loadOfflineStore({ fetch: async () => bufferResponse(plain) });
    await store.init();

    for (let i = 1; i <= 5; i++) {
        await store.download({ id: `pin-${i}`, name: `Pin ${i}`, url: `https://aac.saavncdn.com/p${i}.mp4` });
    }

    store.setActiveTrack('pin-1');
    const activeUrl = await store.getPlayUrl('pin-1');
    store.setPreloadedTrack('pin-2');
    const preloadUrl = await store.getPlayUrl('pin-2');

    await store.getPlayUrl('pin-3');
    await store.getPlayUrl('pin-4');
    await store.getPlayUrl('pin-5');

    assert.equal(store.getPlayUrlSync('pin-1'), activeUrl, 'active track Blob URL must remain pinned');
    assert.equal(store.getPlayUrlSync('pin-2'), preloadUrl, 'preloaded track Blob URL must remain pinned');
    assert.equal(store._internals.blobUrls.size, 3, 'cache must remain bounded at 3 entries');
    assert.ok(!store._testHooks.revokedUrls.includes(activeUrl), 'active track URL must never be revoked');
    assert.ok(!store._testHooks.revokedUrls.includes(preloadUrl), 'preloaded track URL must never be revoked');

    await store.clear();
    assert.equal(store._internals.blobUrls.size, 0, 'clear() must revoke and clear all Blob URLs');
    assert.ok(store._testHooks.revokedUrls.includes(activeUrl), 'clear() must revoke active track URL');
    assert.ok(store._testHooks.revokedUrls.includes(preloadUrl), 'clear() must revoke preloaded track URL');
    assert.equal(store.usage().bytes, 0);
});

test('Offline hardening: magic-byte MIME detection stores accurate MIME in tracks and meta', async () => {
    const makeHeader = (bytes, total = 64) => {
        const out = new Uint8Array(total);
        out.set(bytes, 0);
        return out;
    };
    const mp4Bytes = makeHeader([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4D, 0x34, 0x41, 0x20]); // ....ftypM4A
    const mp3Id3Bytes = makeHeader([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]); // ID3
    const mp3SyncBytes = makeHeader([0xFF, 0xFB, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]); // MP3 frame sync
    const oggBytes = makeHeader([0x4F, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]); // OggS
    const flacBytes = makeHeader([0x66, 0x4C, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22]); // fLaC
    const unknownBytes = makeHeader([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);

    const payloads = {
        'https://cdn.example/a.m4a': mp4Bytes,
        'https://cdn.example/b.mp3': mp3Id3Bytes,
        'https://cdn.example/c.mp3': mp3SyncBytes,
        'https://cdn.example/d.ogg': oggBytes,
        'https://cdn.example/e.flac': flacBytes,
        'https://cdn.example/f.bin': unknownBytes
    };

    const store = loadOfflineStore({ fetch: async (url) => bufferResponse(payloads[url]) });
    await store.init();

    const cases = [
        ['id-mp4', 'https://cdn.example/a.m4a', 'audio/mp4'],
        ['id-mp3-id3', 'https://cdn.example/b.mp3', 'audio/mpeg'],
        ['id-mp3-sync', 'https://cdn.example/c.mp3', 'audio/mpeg'],
        ['id-ogg', 'https://cdn.example/d.ogg', 'audio/ogg'],
        ['id-flac', 'https://cdn.example/e.flac', 'audio/flac'],
        ['id-unknown', 'https://cdn.example/f.bin', 'audio/mp4']
    ];

    for (const [id, url, expectedMime] of cases) {
        const meta = await store.download({ id, name: id, url });
        const trackRecord = await store._internals.readTrack(id);
        assert.equal(meta.mime, expectedMime, `${id} meta.mime must be ${expectedMime}`);
        assert.equal(trackRecord.mime, expectedMime, `${id} track.mime must be ${expectedMime}`);
        const blobUrl = await store.getPlayUrl(id);
        assert.ok(blobUrl.endsWith(`/${expectedMime}`), `${id} Blob URL must be constructed with ${expectedMime}`);
    }
});

test('Offline hardening: persistent storage request on first download and low-quota guard blocks writes', async () => {
    let persistCalls = 0;
    let persistedValue = true;
    let estimateValue = { usage: 100 * 1024, quota: 10 * 1024 * 1024 };

    const store = loadOfflineStore({
        fetch: async () => streamResponse([new Uint8Array(1024).fill(5)]),
        navigator: {
            storage: {
                persist: async () => { persistCalls += 1; return persistedValue; },
                persisted: async () => persistedValue,
                estimate: async () => estimateValue
            }
        }
    });
    await store.init();

    assert.equal(persistCalls, 0, 'persist() should not be called before first download');
    await store.download({ id: 'first-dl', name: 'First', url: 'https://aac.saavncdn.com/first.mp4' });
    assert.equal(persistCalls, 1, 'persist() must run on first download');
    assert.equal(await store.getPersistenceStatus(), 'persisted');

    await store.download({ id: 'second-dl', name: 'Second', url: 'https://aac.saavncdn.com/second.mp4' });
    assert.equal(persistCalls, 1, 'persist() should only be requested once per session');

    // Simulate critically low browser quota before writing to IndexedDB
    estimateValue = { usage: 950 * 1024, quota: 1000 * 1024 };
    await assert.rejects(
        () => store.download({ id: 'low-quota-dl', name: 'Blocked', url: 'https://aac.saavncdn.com/blocked.mp4' }),
        /Not enough storage space/i,
        'low quota must block download with actionable error'
    );
    assert.equal(store.isDownloaded('low-quota-dl'), false);
    assert.equal(await store._internals.readTrack('low-quota-dl'), null, 'blocked download must not write to IndexedDB');

    // Graceful degradation when navigator.storage is missing
    const degradedStore = loadOfflineStore({ fetch: async () => bufferResponse(new Uint8Array(256).fill(1)) });
    await degradedStore.init();
    assert.equal(await degradedStore.getPersistenceStatus(), 'unsupported');
    assert.equal(await degradedStore.storageEstimate(), null);
    await degradedStore.download({ id: 'degraded-1', name: 'Degraded', url: 'https://aac.saavncdn.com/d.mp4' });
    assert.equal(degradedStore.isDownloaded('degraded-1'), true);
});

test('Offline hardening: Electron sign-out preserves IndexedDB and UI controls are wired', () => {
    const electronMain = read(path.join(ROOT, 'main.js'));
    const logoutBlockMatch = electronMain.match(/ipcMain\.on\('app-clear-storage-and-logout'[\s\S]*?\n\}\);/);
    assert.ok(logoutBlockMatch, 'main.js must define app-clear-storage-and-logout');
    assert.ok(!logoutBlockMatch[0].includes('indexdb'), 'Electron sign-out must NOT clear indexdb');
    assert.ok(logoutBlockMatch[0].includes('cookies'), 'Electron sign-out must still clear cookies');
    assert.ok(logoutBlockMatch[0].includes('localstorage'), 'Electron sign-out must still clear localstorage');

    const indexHtml = read(indexPath);
    assert.ok(indexHtml.includes('id="library-downloads-storage"'), 'Library Downloads must render #library-downloads-storage');
    assert.ok(indexHtml.includes('id="library-downloads-clear-btn"'), 'Library Downloads must render Clear All button');
    assert.ok(indexHtml.includes('id="library-downloads-persistence-badge"'), 'Library Downloads must render persistence badge');
    assert.ok(indexHtml.includes('id="settings-offline-storage-card"'), 'Settings must render Offline Storage card');
    assert.ok(indexHtml.includes('id="settings-clear-downloads-btn"'), 'Settings must render Clear All Downloads button');
    assert.ok(indexHtml.includes('id="settings-offline-persistence-badge"'), 'Settings must render persistence badge');

    const uiJs = read(path.join(ROOT, 'src', 'js', 'ui.js'));
    assert.ok(uiJs.includes('clearOfflineDownloads'), 'ui.js must implement clearOfflineDownloads');
    assert.ok(uiJs.includes('renderOfflineStorageSettings'), 'ui.js must implement renderOfflineStorageSettings');
    assert.ok(uiJs.includes("Also clear") && uiJs.includes('offlineStore.clear'), 'ui.clearAllData must prompt whether to clear offline downloads');

    const playerJs = read(playerPath);
    assert.ok(playerJs.includes('offlineStore.setActiveTrack'), 'player.js must pin active offline track');
    assert.ok(playerJs.includes('offlineStore.setPreloadedTrack'), 'player.js must pin preloaded offline track');

    const offlineJs = read(offlinePath);
    assert.match(offlineJs, /DB_VERSION = 1;/, 'IndexedDB must remain at DB_VERSION = 1');
});

test('Offline downloads: accepts relative /api/catalog/stream-proxy URLs without re-proxying', async () => {
    const plain = new Uint8Array(1024).fill(5);
    const calls = [];
    const proxyPath = '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2F871%2Fproxy_320.mp4';
    const store = loadOfflineStore({
        fetch: async (url, opts) => {
            calls.push({ url, opts });
            return bufferResponse(plain);
        }
    });
    await store.init();

    const meta = await store.download({
        id: 'proxy-direct-1',
        name: 'Proxied Track',
        artist: 'Artist',
        url: proxyPath
    });

    assert.equal(meta.id, 'proxy-direct-1');
    assert.equal(store.isDownloaded('proxy-direct-1'), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, proxyPath);
    assert.equal(calls[0].opts.credentials, 'omit');
    assert.ok(calls[0].opts.signal, 'proxy fetch must receive abort signal');

    const failCalls = [];
    const failingProxy = loadOfflineStore({
        fetch: async (url, opts) => {
            failCalls.push({ url, opts });
            return { ok: false, status: 502, headers: { get: () => null } };
        }
    });
    await failingProxy.init();
    await assert.rejects(
        () => failingProxy.download({ id: 'proxy-fail-1', url: proxyPath }),
        /HTTP 502/
    );
    assert.equal(failCalls.length, 1, 'already-proxied URLs must not fall back to a second proxy request');
    assert.equal(failingProxy.isDownloaded('proxy-fail-1'), false);
});

test('Offline downloads: falls back to stream proxy on direct HTTPS CORS or HTTP errors', async () => {
    const plain = new Uint8Array(2048).map((_, idx) => idx % 251);
    const directUrl = 'https://aac.saavncdn.com/871/cors_blocked_320.mp4';
    const expectedProxyUrl = `/api/catalog/stream-proxy?url=${encodeURIComponent(directUrl)}`;

    // 1. Direct CORS/network failure with fallback URL built without jiosaavnAPI
    const corsCalls = [];
    const corsStore = loadOfflineStore({
        fetch: async (url, opts) => {
            corsCalls.push({ url, opts });
            if (url === directUrl) throw new TypeError('Failed to fetch');
            if (url === expectedProxyUrl) return bufferResponse(plain);
            throw new Error(`Unexpected URL: ${url}`);
        }
    });
    await corsStore.init();

    const corsMeta = await corsStore.download({ id: 'cors-1', name: 'CORS Blocked', url: directUrl });
    assert.equal(corsMeta.id, 'cors-1');
    assert.equal(corsStore.isDownloaded('cors-1'), true);
    assert.equal(corsCalls.length, 2);
    assert.equal(corsCalls[0].url, directUrl);
    assert.equal(corsCalls[0].opts.mode, 'cors');
    assert.equal(corsCalls[1].url, expectedProxyUrl);
    assert.equal(corsCalls[1].opts.credentials, 'omit');
    assert.ok(corsCalls[1].opts.signal, 'proxy fallback must receive abort signal');

    // 2. Direct non-OK HTTP status using jiosaavnAPI.getStreamProxyUrl
    const httpCalls = [];
    const customProxyUrl = `/api/catalog/stream-proxy?url=${encodeURIComponent(directUrl)}&via=api`;
    const httpStore = loadOfflineStore({
        jiosaavnAPI: { getStreamProxyUrl: () => customProxyUrl },
        fetch: async (url, opts) => {
            httpCalls.push({ url, opts });
            if (url === directUrl) return { ok: false, status: 403, headers: { get: () => null } };
            if (url === customProxyUrl) return bufferResponse(plain);
            throw new Error(`Unexpected URL: ${url}`);
        }
    });
    await httpStore.init();

    await httpStore.download({ id: 'http-fallback-1', name: 'HTTP 403 Direct', url: directUrl });
    assert.equal(httpStore.isDownloaded('http-fallback-1'), true);
    assert.equal(httpCalls.length, 2);
    assert.equal(httpCalls[0].url, directUrl);
    assert.equal(httpCalls[1].url, customProxyUrl);

    // 3. Plain http:// URLs skip proxy fallback (matching validateStreamProxyUrl)
    const httpOnlyCalls = [];
    const httpOnlyStore = loadOfflineStore({
        fetch: async (url) => {
            httpOnlyCalls.push(url);
            throw new TypeError('Failed to fetch');
        }
    });
    await httpOnlyStore.init();
    await assert.rejects(
        () => httpOnlyStore.download({ id: 'insecure-1', url: 'http://aac.saavncdn.com/871/plain.mp4' }),
        /Failed to fetch/
    );
    assert.equal(httpOnlyCalls.length, 1, 'http:// URLs must not fall back to the HTTPS-only stream proxy');
});

test('Offline downloads: cancellation during direct fetch aborts without proxy fallback', async () => {
    const calls = [];
    const store = loadOfflineStore({
        fetch: (url, opts) => {
            calls.push(url);
            return new Promise((resolve, reject) => {
                opts.signal.addEventListener('abort', () => {
                    reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
                }, { once: true });
            });
        }
    });
    await store.init();

    const pending = store.download({ id: 'cancel-direct', name: 'Cancel Direct', url: 'https://aac.saavncdn.com/871/cancel_direct.mp4' });
    assert.equal(store.cancel('cancel-direct'), true, 'in-flight direct fetch must be cancellable');

    await assert.rejects(
        pending,
        (err) => err && (err.name === 'AbortError' || /abort|cancel/i.test(err.message))
    );
    assert.equal(calls.length, 1, 'cancelled direct fetch must not trigger a proxy fallback request');
    assert.equal(store.isDownloaded('cancel-direct'), false);
    assert.equal(await store._internals.readTrack('cancel-direct'), null);
    assert.equal(store.getProgress('cancel-direct').status, 'cancelled');
});

test('Offline downloads: double failure propagates proxy error without writing partial data', async () => {
    const directUrl = 'https://evil.example.com/audio.mp4';
    const expectedProxyUrl = `/api/catalog/stream-proxy?url=${encodeURIComponent(directUrl)}`;
    const calls = [];
    const store = loadOfflineStore({
        fetch: async (url) => {
            calls.push(url);
            if (url === directUrl) throw new TypeError('Failed to fetch');
            if (url === expectedProxyUrl) return { ok: false, status: 403, headers: { get: () => null } };
            throw new Error(`Unexpected URL: ${url}`);
        }
    });
    await store.init();

    await assert.rejects(
        () => store.download({ id: 'double-fail-1', name: 'Blocked Host', url: directUrl }),
        /HTTP 403/
    );
    assert.equal(calls.length, 2);
    assert.equal(calls[0], directUrl);
    assert.equal(calls[1], expectedProxyUrl);
    assert.equal(store.isDownloaded('double-fail-1'), false);
    assert.equal(await store._internals.readTrack('double-fail-1'), null);
    assert.equal(store.getProgress('double-fail-1').status, 'error');
});
