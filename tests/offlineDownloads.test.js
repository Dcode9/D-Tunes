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
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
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

// ============================================
// HARDENING REGRESSION TESTS
// ============================================

function makeMp4Bytes(size = 1024, fill = 0x42) {
    const bytes = new Uint8Array(Math.max(16, size)).fill(fill);
    // ISO BMFF 'ftyp' header at bytes 4..7
    bytes[0] = 0x00; bytes[1] = 0x00; bytes[2] = 0x00; bytes[3] = 0x18;
    bytes[4] = 0x66; bytes[5] = 0x74; bytes[6] = 0x79; bytes[7] = 0x70;
    bytes[8] = 0x6D; bytes[9] = 0x70; bytes[10] = 0x34; bytes[11] = 0x32;
    return bytes;
}

function makeMockIndexedDB(options = {}) {
    const stores = {
        tracks: new Map(options.initialTracks || []),
        meta: new Map(options.initialMeta || [])
    };
    const openBehavior = Array.isArray(options.openSequence) ? [...options.openSequence] : [];
    let openCount = 0;

    const createDb = () => ({
        objectStoreNames: {
            contains: (name) => Object.prototype.hasOwnProperty.call(stores, name)
        },
        createObjectStore: (name) => {
            if (!stores[name]) stores[name] = new Map();
            return {};
        },
        close: () => {},
        transaction: (storeNames, mode) => {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const staged = new Map();
            names.forEach((n) => staged.set(n, new Map(stores[n])));
            let aborted = false;
            let error = null;
            const tx = {
                mode,
                oncomplete: null,
                onerror: null,
                onabort: null,
                get error() { return error; },
                abort: () => { aborted = true; },
                objectStore: (name) => {
                    const backing = mode === 'readwrite' ? staged.get(name) : stores[name];
                    const makeReq = (fn) => {
                        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                        queueMicrotask(() => {
                            try {
                                req.result = fn();
                                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
                            } catch (err) {
                                req.error = err;
                                error = err;
                                aborted = true;
                                if (typeof req.onerror === 'function') req.onerror({ target: req });
                            }
                        });
                        return req;
                    };
                    return {
                        get: (key) => makeReq(() => backing.get(key)),
                        getAll: () => makeReq(() => Array.from(backing.values())),
                        getAllKeys: () => makeReq(() => Array.from(backing.keys())),
                        put: (val, key) => {
                            const k = name === 'tracks' ? val.id : key;
                            if (options.failOnPut && options.failOnPut(name, k, val)) {
                                error = Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
                                aborted = true;
                                return;
                            }
                            backing.set(k, val);
                        },
                        delete: (key) => {
                            backing.delete(key);
                        },
                        clear: () => {
                            backing.clear();
                        }
                    };
                }
            };
            if (mode === 'readwrite') {
                setTimeout(() => {
                    if (aborted || error) {
                        if (typeof tx.onerror === 'function') tx.onerror({ target: tx });
                        else if (typeof tx.onabort === 'function') tx.onabort({ target: tx });
                    } else {
                        names.forEach((n) => {
                            stores[n].clear();
                            for (const [k, v] of staged.get(n).entries()) stores[n].set(k, v);
                        });
                        if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                    }
                }, 0);
            }
            return tx;
        }
    });

    const indexedDB = {
        open: () => {
            openCount += 1;
            const behavior = openBehavior.length > 0 ? openBehavior.shift() : 'ok';
            const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            setTimeout(() => {
                if (behavior === 'blocked') {
                    if (typeof req.onblocked === 'function') req.onblocked({ target: req });
                    return;
                }
                if (behavior === 'error') {
                    req.error = new Error('Storage access denied');
                    if (typeof req.onerror === 'function') req.onerror({ target: req });
                    return;
                }
                req.result = createDb();
                if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
            }, 0);
            return req;
        }
    };

    return { indexedDB, stores, getOpenCount: () => openCount };
}

function loadOfflineStoreWithEnv(options = {}) {
    const activeBlobs = new Set();
    const revokedBlobs = [];
    let blobSeq = 0;
    let peakActiveBlobs = 0;

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: options.fetch || (async () => { throw new Error('fetch not stubbed'); }),
        Blob: globalThis.Blob,
        URL: {
            createObjectURL: (blob) => {
                const url = `blob:dtunes/${++blobSeq}/${blob.size}`;
                activeBlobs.add(url);
                if (activeBlobs.size > peakActiveBlobs) peakActiveBlobs = activeBlobs.size;
                return url;
            },
            revokeObjectURL: (url) => {
                activeBlobs.delete(url);
                revokedBlobs.push(url);
            }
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
    if (options.indexedDB) sandbox.indexedDB = options.indexedDB;
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(`${read(offlinePath)}\n;window.__loadedOfflineStore = offlineStore;`, context, { filename: 'offline.js' });
    const store = context.__loadedOfflineStore || context.window.offlineStore;
    return {
        store,
        context,
        activeBlobs,
        revokedBlobs,
        getPeakActiveBlobs: () => peakActiveBlobs
    };
}

function makeResponse({ bytes, contentType = null, contentLength = null, streamed = false, chunkSize = 512 }) {
    const headers = new Map();
    if (contentType !== null) headers.set('content-type', contentType);
    if (contentLength !== null) headers.set('content-length', String(contentLength));
    const headerApi = { get: (name) => headers.get(String(name).toLowerCase()) ?? null };
    if (!streamed) {
        return {
            ok: true,
            status: 200,
            headers: headerApi,
            arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        };
    }
    const chunks = [];
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
        chunks.push(bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength)));
    }
    let idx = 0;
    return {
        ok: true,
        status: 200,
        headers: headerApi,
        body: {
            getReader: () => ({
                read: async () => (idx < chunks.length ? { done: false, value: chunks[idx++] } : { done: true, value: undefined }),
                cancel: async () => {}
            })
        }
    };
}

test('Offline hardening: rejects HTML, JSON, plain text, 0-byte, truncated, and invalid-header HTTP 200 responses', async () => {
    const idb = makeMockIndexedDB();
    let currentResp = null;
    const { store } = loadOfflineStoreWithEnv({
        indexedDB: idb.indexedDB,
        fetch: async () => currentResp
    });
    await store.init();

    // 1. text/html response
    currentResp = makeResponse({ bytes: Buffer.from('<!DOCTYPE html><html><body>Login</body></html>'), contentType: 'text/html; charset=utf-8' });
    await assert.rejects(() => store.download({ id: 'bad-html', url: 'https://cdn.test/a.mp4' }), /expected audio/i);
    assert.equal(store.isDownloaded('bad-html'), false);
    assert.equal(idb.stores.tracks.size, 0);
    assert.equal(idb.stores.meta.has('meta:bad-html'), false);

    // 2. application/json response
    currentResp = makeResponse({ bytes: Buffer.from('{"error":"expired"}'), contentType: 'application/json' });
    await assert.rejects(() => store.download({ id: 'bad-json', url: 'https://cdn.test/b.mp4' }), /expected audio/i);
    assert.equal(store.isDownloaded('bad-json'), false);

    // 3. text/plain response
    currentResp = makeResponse({ bytes: Buffer.from('Access Denied'), contentType: 'text/plain' });
    await assert.rejects(() => store.download({ id: 'bad-txt', url: 'https://cdn.test/c.mp4' }), /expected audio/i);

    // 4. 0-byte body (non-streamed & streamed)
    currentResp = makeResponse({ bytes: new Uint8Array(0), contentType: 'audio/mp4', streamed: false });
    await assert.rejects(() => store.download({ id: 'empty-buf', url: 'https://cdn.test/d.mp4' }), /empty audio/i);
    currentResp = makeResponse({ bytes: new Uint8Array(0), contentType: 'audio/mp4', streamed: true });
    await assert.rejects(() => store.download({ id: 'empty-stream', url: 'https://cdn.test/e.mp4' }), /empty audio/i);

    // 5. Truncated stream (declared > received)
    currentResp = makeResponse({ bytes: makeMp4Bytes(512), contentType: 'audio/mp4', contentLength: 2048, streamed: true });
    await assert.rejects(() => store.download({ id: 'trunc-stream', url: 'https://cdn.test/f.mp4' }), /truncated/i);
    currentResp = makeResponse({ bytes: makeMp4Bytes(512), contentType: 'audio/mp4', contentLength: 2048, streamed: false });
    await assert.rejects(() => store.download({ id: 'trunc-buf', url: 'https://cdn.test/g.mp4' }), /truncated/i);

    // 6. application/octet-stream with non-audio bytes
    currentResp = makeResponse({ bytes: new Uint8Array(128).fill(0x11), contentType: 'application/octet-stream' });
    await assert.rejects(() => store.download({ id: 'bad-octet', url: 'https://cdn.test/h.mp4' }), /not a valid audio/i);

    // 7. Absent Content-Type with non-audio bytes under IndexedDB
    currentResp = makeResponse({ bytes: new Uint8Array(128).fill(0x22), contentType: null });
    await assert.rejects(() => store.download({ id: 'bad-no-ct', url: 'https://cdn.test/i.mp4' }), /not a valid audio/i);

    assert.equal(idb.stores.tracks.size, 0, 'no rejected downloads may touch TRACK_STORE');
    assert.equal(store.usage().count, 0, 'no rejected downloads may enter downloadedIds');

    // 8. Valid audio containers with application/octet-stream or absent Content-Type succeed
    const validHeaders = [
        ['mp4', makeMp4Bytes(256)],
        ['mp3-id3', Uint8Array.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])],
        ['ogg', Uint8Array.from([0x4F, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])],
        ['webm', Uint8Array.from([0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x42, 0xF7, 0x81])]
    ];
    for (const [id, bytes] of validHeaders) {
        currentResp = makeResponse({ bytes, contentType: 'application/octet-stream', contentLength: bytes.byteLength, streamed: true });
        await store.download({ id, name: id, url: `https://cdn.test/${id}.bin` });
        assert.equal(store.isDownloaded(id), true, `valid ${id} container should save`);
    }
});

test('Offline hardening: enforces MAX_TOTAL_BYTES before download and before encryption', async () => {
    const idb = makeMockIndexedDB({
        initialTracks: [['existing', { id: 'existing', iv: new Uint8Array(12), bytes: new ArrayBuffer(16) }]],
        initialMeta: [['meta:existing', { id: 'existing', size: (2 * 1024 * 1024 * 1024) - 512, savedAt: '2026-01-01T00:00:00Z' }]]
    });
    let fetchCalled = false;
    const { store } = loadOfflineStoreWithEnv({
        indexedDB: idb.indexedDB,
        fetch: async () => {
            fetchCalled = true;
            return makeResponse({ bytes: makeMp4Bytes(1024), contentType: 'audio/mp4', contentLength: 1024, streamed: true });
        }
    });
    await store.init();
    assert.equal(store.usage().bytes, (2 * 1024 * 1024 * 1024) - 512);

    await assert.rejects(
        () => store.download({ id: 'over-quota', url: 'https://cdn.test/over.mp4' }),
        /Offline storage is full/i
    );
    assert.equal(fetchCalled, true);
    assert.equal(store.isDownloaded('over-quota'), false);
    assert.equal(idb.stores.tracks.has('over-quota'), false);
});

test('Offline hardening: QuotaExceededError during multi-store write rolls back both stores cleanly', async () => {
    const idb = makeMockIndexedDB({
        failOnPut: (storeName, key) => storeName === 'meta' && key === 'meta:quota-track'
    });
    const { store } = loadOfflineStoreWithEnv({
        indexedDB: idb.indexedDB,
        fetch: async () => makeResponse({ bytes: makeMp4Bytes(1024), contentType: 'audio/mp4', contentLength: 1024 })
    });
    await store.init();

    await assert.rejects(
        () => store.download({ id: 'quota-track', name: 'Quota Track', url: 'https://cdn.test/q.mp4' }),
        /QuotaExceededError/
    );
    assert.equal(idb.stores.tracks.has('quota-track'), false, 'TRACK_STORE must roll back on QuotaExceededError');
    assert.equal(idb.stores.meta.has('meta:quota-track'), false, 'META_STORE must not contain failed track');
    assert.equal(store.isDownloaded('quota-track'), false);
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

test('Offline hardening: openDb onblocked and onerror reject download and allow subsequent retry', async () => {
    const idb = makeMockIndexedDB({
        openSequence: ['blocked', 'error', 'ok']
    });
    const { store } = loadOfflineStoreWithEnv({
        indexedDB: idb.indexedDB,
        fetch: async () => makeResponse({ bytes: makeMp4Bytes(512), contentType: 'audio/mp4', contentLength: 512 })
    });

    await assert.rejects(
        () => store.download({ id: 'retry-1', name: 'Retry 1', url: 'https://cdn.test/r1.mp4' }),
        /blocked by another open tab/i
    );
    assert.equal(store.isMemoryOnly(), false, 'onblocked must not silently switch to memoryOnly');

    await assert.rejects(
        () => store.download({ id: 'retry-1', name: 'Retry 1', url: 'https://cdn.test/r1.mp4' }),
        /could not be opened/i
    );
    assert.equal(store.isMemoryOnly(), false, 'onerror must not silently switch to memoryOnly');

    const meta = await store.download({ id: 'retry-1', name: 'Retry 1', url: 'https://cdn.test/r1.mp4' });
    assert.equal(meta.id, 'retry-1');
    assert.equal(store.isDownloaded('retry-1'), true);
    assert.equal(idb.getOpenCount(), 3, 'subsequent call must retry indexedDB.open()');
});

test('Offline hardening: startup reconciliation cleans orphaned track and metadata records', async () => {
    const idb = makeMockIndexedDB({
        initialTracks: [
            ['valid-1', { id: 'valid-1', iv: new Uint8Array(12), bytes: new ArrayBuffer(32) }],
            ['orphan-track', { id: 'orphan-track', iv: new Uint8Array(12), bytes: new ArrayBuffer(64) }]
        ],
        initialMeta: [
            ['master-key', { type: 'secret', algorithm: { name: 'AES-GCM' } }],
            ['meta:valid-1', { id: 'valid-1', name: 'Valid', size: 32, savedAt: '2026-01-01T00:00:00Z' }],
            ['meta:orphan-meta', { id: 'orphan-meta', name: 'Orphan Meta', size: 48, savedAt: '2026-01-02T00:00:00Z' }]
        ]
    });
    const { store } = loadOfflineStoreWithEnv({ indexedDB: idb.indexedDB });
    await store.init();

    assert.equal(store.isDownloaded('valid-1'), true);
    assert.equal(store.isDownloaded('orphan-track'), false);
    assert.equal(store.isDownloaded('orphan-meta'), false);
    assert.equal(idb.stores.tracks.has('orphan-track'), false, 'orphaned track record must be deleted');
    assert.equal(idb.stores.meta.has('meta:orphan-meta'), false, 'orphaned metadata record must be deleted');
    assert.equal(idb.stores.meta.has('master-key'), true, 'master-key must be preserved');
});

function loadPlayerWithOfflineStore({ offlineStore, isOffline = false, audioPlayImpl = null, getSongImpl = null }) {
    const listeners = new Map();
    const audioEl = {
        src: '',
        currentSrc: '',
        crossOrigin: 'anonymous',
        preload: 'auto',
        paused: true,
        ended: false,
        currentTime: 0,
        duration: 200,
        volume: 1,
        loop: false,
        error: null,
        setAttribute: () => {},
        removeAttribute: () => { audioEl.crossOrigin = null; },
        load: () => { audioEl.currentSrc = audioEl.src; },
        play: async () => {
            if (audioPlayImpl) return audioPlayImpl(audioEl);
            audioEl.paused = false;
        },
        pause: () => { audioEl.paused = true; },
        addEventListener: (evt, fn) => {
            if (!listeners.has(evt)) listeners.set(evt, []);
            listeners.get(evt).push(fn);
        },
        dispatch: async (evt) => {
            const fns = listeners.get(evt) || [];
            for (const fn of fns) await fn();
        }
    };
    const preloadAudioEl = {
        src: '',
        crossOrigin: 'anonymous',
        preload: 'auto',
        setAttribute: () => {},
        load: () => {}
    };
    const toasts = [];
    const dummyEl = {
        classList: { add: () => {}, remove: () => {}, contains: () => true },
        style: {},
        textContent: '',
        value: 0,
        max: 100,
        width: 0,
        offsetParent: null
    };
    const state = {
        queue: [],
        userQueue: [],
        idx: -1,
        currentTrack: null,
        playing: false,
        loading: false,
        loaded: false,
        userPaused: false,
        shuffle: false,
        repeat: 0,
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        playlists: {},
        nextTrackPreloadId: null
    };
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        Promise,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Date,
        Math,
        JSON,
        Map,
        Set,
        Error,
        navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32', maxTouchPoints: 0, onLine: !isOffline },
        document: {
            body: { classList: { add: () => {}, remove: () => {}, contains: () => false } },
            visibilityState: 'visible',
            getElementById: (id) => (id === 'audio-el' ? audioEl : dummyEl),
            addEventListener: () => {}
        },
        Audio: function () { return preloadAudioEl; },
        localStorage: { getItem: () => null, setItem: () => {} },
        state,
        offlineStore,
        ui: {
            updateMetadata: () => {},
            setPlayerLoading: () => {},
            updatePlayBtn: () => {},
            enableControls: () => {},
            renderQueue: () => {},
            renderHistory: () => {},
            showToast: (msg, type) => toasts.push({ msg, type })
        },
        persist: { save: () => {} },
        utils: { formatTime: () => '0:00' },
        jiosaavnAPI: {
            isStreamingUrl: (u) => typeof u === 'string' && /^https?:\/\//i.test(u),
            getSong: getSongImpl || (async (id) => ({ id, url: `https://online.stream/${id}.mp4` })),
            searchSongs: async () => []
        },
        switchToNextApi: () => false,
        isAudioContextInitialized: true,
        audioContext: null,
        setupAudioContext: () => {},
        applyEqualizer: () => {},
        cloudLibrary: { flushPlaybackState: () => {} },
        homeView: { renderRecentlyPlayed: () => {}, autoplayNextIntelligentTracks: async () => false },
        currentProgress: 0,
        addEventListener: () => {},
        __dtunesIsOffline: () => isOffline
    };
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(read(playerPath), context, { filename: 'player.js' });
    return { player: context.window.player, state, audioEl, preloadAudioEl, toasts, setOffline: (v) => { isOffline = v; sandbox.navigator.onLine = !v; } };
}

test('Offline hardening: 10 sequential offline tracks with primeNextTrack keep at most 2 active blob URLs', async () => {
    const idb = makeMockIndexedDB();
    const { store, activeBlobs, getPeakActiveBlobs } = loadOfflineStoreWithEnv({
        indexedDB: idb.indexedDB,
        fetch: async () => makeResponse({ bytes: makeMp4Bytes(512), contentType: 'audio/mp4', contentLength: 512 })
    });
    await store.init();

    const tracks = [];
    for (let i = 1; i <= 10; i++) {
        const track = { id: `t-${i}`, name: `Track ${i}`, artist: 'Artist', url: `https://cdn.test/t-${i}.mp4` };
        await store.download(track);
        tracks.push(track);
    }

    const { player, state, audioEl } = loadPlayerWithOfflineStore({ offlineStore: store });
    state.queue = tracks;

    for (let i = 0; i < tracks.length; i++) {
        state.idx = i;
        await player.playDirect(tracks[i]);
        // Allow async primeNextTrack() to settle
        await new Promise((r) => setTimeout(r, 15));
        assert.ok(String(audioEl.src).startsWith('blob:'), `track ${i + 1} should play from offline blob`);
        assert.ok(activeBlobs.size <= 2, `active blob URLs (${activeBlobs.size}) must stay <= 2 at track ${i + 1}`);
    }
    assert.ok(getPeakActiveBlobs() <= 2, `peak active blob URLs (${getPeakActiveBlobs()}) must never exceed 2`);
});

test('Offline hardening: remove() on playing track deletes from IndexedDB and defers blob revocation until track switch', async () => {
    const idb = makeMockIndexedDB();
    const { store, activeBlobs, revokedBlobs } = loadOfflineStoreWithEnv({
        indexedDB: idb.indexedDB,
        fetch: async () => makeResponse({ bytes: makeMp4Bytes(512), contentType: 'audio/mp4', contentLength: 512 })
    });
    await store.init();

    const trackA = { id: 'playing-a', name: 'A', url: 'https://cdn.test/a.mp4' };
    const trackB = { id: 'playing-b', name: 'B', url: 'https://cdn.test/b.mp4' };
    await store.download(trackA);
    await store.download(trackB);

    const { player, state, audioEl } = loadPlayerWithOfflineStore({ offlineStore: store });
    state.queue = [trackA, trackB];
    state.idx = 0;

    await player.playDirect(trackA);
    const playingBlobUrl = audioEl.src;
    assert.ok(playingBlobUrl.startsWith('blob:'));
    assert.ok(activeBlobs.has(playingBlobUrl));

    // Delete currently playing track
    await store.remove('playing-a');
    assert.equal(store.isDownloaded('playing-a'), false, 'removed track leaves downloadedIds immediately');
    assert.equal(idb.stores.tracks.has('playing-a'), false, 'removed track deleted from TRACK_STORE immediately');
    assert.equal(idb.stores.meta.has('meta:playing-a'), false, 'removed track deleted from META_STORE immediately');
    assert.equal(revokedBlobs.includes(playingBlobUrl), false, 'playing blob URL must NOT be revoked while leased');
    assert.ok(activeBlobs.has(playingBlobUrl), 'playing blob URL stays alive until track switch');

    // Switch to next track -> lease released -> blob URL revoked
    state.idx = 1;
    await player.playDirect(trackB);
    assert.equal(revokedBlobs.includes(playingBlobUrl), true, 'removed track blob URL must be revoked on track switch');
    assert.equal(activeBlobs.has(playingBlobUrl), false);
});

test('Offline hardening: corrupt offline blob error removes record, bypasses Attempt 0, and falls back online (or skips offline)', async () => {
    const idb = makeMockIndexedDB();
    const { store } = loadOfflineStoreWithEnv({
        indexedDB: idb.indexedDB,
        fetch: async () => makeResponse({ bytes: makeMp4Bytes(512), contentType: 'audio/mp4', contentLength: 512 })
    });
    await store.init();

    const corruptTrack = { id: 'corrupt-1', name: 'Corrupt', url: 'https://cdn.test/corrupt-online.mp4' };
    await store.download(corruptTrack);

    const playedSrcs = [];
    const { player, state, audioEl } = loadPlayerWithOfflineStore({
        offlineStore: store,
        isOffline: false,
        audioPlayImpl: async (el) => {
            playedSrcs.push(el.src);
            el.paused = false;
        }
    });
    state.queue = [corruptTrack];
    state.idx = 0;

    await player.playDirect(corruptTrack);
    assert.ok(audioEl.src.startsWith('blob:'), 'initially loads offline blob');

    // Simulate <audio> decode error on the offline blob
    audioEl.error = { code: 3 }; // MEDIA_ERR_DECODE
    await audioEl.dispatch('error');

    assert.equal(store.isDownloaded('corrupt-1'), false, 'corrupt record must be evicted');
    assert.equal(idb.stores.tracks.has('corrupt-1'), false, 'corrupt record must be removed from TRACK_STORE');
    assert.equal(audioEl.src, 'https://cdn.test/corrupt-online.mp4', 'must fall back to online stream without looping in Attempt 0');
    assert.equal(playedSrcs.filter((s) => s.startsWith('blob:')).length, 1, 'must not retry the broken offline blob in Attempt 0');

    // Offline case: corrupt record while offline notifies user and skips to next playable track
    const corruptOffline = { id: 'corrupt-2', name: 'Corrupt 2', url: 'https://cdn.test/c2.mp4' };
    const healthyNext = { id: 'healthy-3', name: 'Healthy 3', url: 'https://cdn.test/h3.mp4' };
    await store.download(corruptOffline);
    await store.download(healthyNext);

    const offlineEnv = loadPlayerWithOfflineStore({ offlineStore: store, isOffline: true });
    offlineEnv.state.queue = [corruptOffline, healthyNext];
    offlineEnv.state.idx = 0;

    await offlineEnv.player.playDirect(corruptOffline);
    assert.ok(offlineEnv.audioEl.src.startsWith('blob:'));

    offlineEnv.audioEl.error = { code: 3 };
    await offlineEnv.audioEl.dispatch('error');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(store.isDownloaded('corrupt-2'), false, 'corrupt record must be removed when offline');
    assert.ok(offlineEnv.toasts.some((t) => /corrupted/i.test(t.msg)), 'user must be notified when offline download is corrupted');
    assert.equal(offlineEnv.state.currentTrack.id, 'healthy-3', 'must skip to next playable offline track');
});
