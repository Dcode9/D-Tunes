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

function rangeResponse(bytes, start, end, total, extraHeaders = {}) {
    const headersMap = new Map([
        ['content-range', `bytes ${start}-${end}/${total}`],
        ['content-length', String(bytes.byteLength)],
        ['content-type', 'audio/mp4']
    ]);
    for (const [k, v] of Object.entries(extraHeaders)) {
        if (v === null || v === undefined) headersMap.delete(k.toLowerCase());
        else headersMap.set(k.toLowerCase(), String(v));
    }
    let delivered = false;
    return {
        ok: true,
        status: 206,
        headers: { get: (name) => headersMap.get(String(name).toLowerCase()) ?? null },
        body: {
            getReader: () => ({
                read: async () => {
                    if (delivered) return { done: true, value: undefined };
                    delivered = true;
                    return { done: false, value: bytes };
                },
                cancel: async () => {}
            }),
            cancel: async () => {}
        }
    };
}

test('Offline downloads: 5 MiB track via real stream-proxy reassembles 3 HTTP 206 chunks and decrypts completely', async () => {
    const streamProxy = require('../lib/streamProxy');
    const TOTAL_BYTES = 5 * 1024 * 1024; // 5242880 bytes
    const CHUNK_BYTES = streamProxy.MAX_STREAM_CHUNK_BYTES; // 2097152 bytes
    const original = new Uint8Array(TOTAL_BYTES);
    for (let i = 0; i < TOTAL_BYTES; i++) {
        original[i] = (i * 31 + 17) & 0xff;
    }

    const directUrl = 'https://aac.saavncdn.com/871/five_mib_track_320.mp4';
    const expectedProxyUrl = `/api/catalog/stream-proxy?url=${encodeURIComponent(directUrl)}`;
    const upstreamRequests = [];
    const proxyResponses = [];

    const mockUpstreamFetch = async (url, opts = {}) => {
        const reqHeaders = opts.headers || {};
        const rangeHeader = reqHeaders.range || reqHeaders.Range || '';
        const ifRangeHeader = reqHeaders['if-range'] || reqHeaders['If-Range'] || null;
        upstreamRequests.push({ url, range: rangeHeader, ifRange: ifRangeHeader });

        const match = /^bytes=(\d+)-(\d+)$/i.exec(rangeHeader);
        assert.ok(match, `streamProxy must send a bounded Range header, got "${rangeHeader}"`);
        const start = Number(match[1]);
        const end = Math.min(TOTAL_BYTES - 1, Number(match[2]));
        const slice = original.subarray(start, end + 1);
        assert.ok(slice.byteLength <= CHUNK_BYTES, `upstream chunk must stay <= ${CHUNK_BYTES} bytes`);

        return rangeResponse(slice, start, end, TOTAL_BYTES, { etag: '"track-5mib-etag"' });
    };

    const runProxyRequest = async (proxyUrl, opts = {}) => {
        const parsedUrl = new URL(proxyUrl, 'https://tunes.d-verse.in');
        const reqHeaders = {};
        if (opts.headers) {
            for (const [k, v] of Object.entries(opts.headers)) {
                reqHeaders[k.toLowerCase()] = v;
            }
        }
        const req = { method: 'GET', url: proxyUrl, headers: reqHeaders };
        let statusCode = 200;
        let outHeaders = {};
        const bodyChunks = [];
        const res = {
            writableEnded: false,
            writableFinished: false,
            headersSent: false,
            destroyed: false,
            on() {},
            off() {},
            writeHead(code, headers = {}) {
                statusCode = code;
                this.headersSent = true;
                for (const [k, v] of Object.entries(headers)) {
                    outHeaders[k.toLowerCase()] = v;
                }
            },
            write(chunk) {
                bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                return true;
            },
            end(chunk) {
                if (chunk) bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                this.writableEnded = true;
                this.writableFinished = true;
            },
            destroy() {
                this.destroyed = true;
            }
        };

        await streamProxy.handleStreamProxy(req, res, parsedUrl, { fetchImpl: mockUpstreamFetch });
        const bodyBuf = Buffer.concat(bodyChunks);
        proxyResponses.push({ statusCode, headers: outHeaders, byteLength: bodyBuf.byteLength });

        let delivered = false;
        return {
            ok: statusCode >= 200 && statusCode < 300,
            status: statusCode,
            headers: { get: (name) => outHeaders[String(name).toLowerCase()] ?? null },
            body: {
                getReader: () => ({
                    read: async () => {
                        if (delivered) return { done: true, value: undefined };
                        delivered = true;
                        return { done: false, value: new Uint8Array(bodyBuf.buffer, bodyBuf.byteOffset, bodyBuf.byteLength) };
                    },
                    cancel: async () => {}
                }),
                cancel: async () => {}
            }
        };
    };

    const store = loadOfflineStore({
        fetch: async (url, opts) => {
            if (url === directUrl) throw new TypeError('Failed to fetch');
            if (url === expectedProxyUrl) return runProxyRequest(url, opts);
            throw new Error(`Unexpected URL: ${url}`);
        }
    });
    await store.init();

    const progressSnapshots = [];
    store.onChange(() => {
        const snap = store.getProgress('five-mib-1');
        if (snap) progressSnapshots.push({ ...snap });
    });

    const meta = await store.download({
        id: 'five-mib-1',
        name: 'Five MiB Track',
        artist: 'Test Artist',
        url: directUrl
    });

    assert.equal(meta.id, 'five-mib-1');
    assert.equal(store.isDownloaded('five-mib-1'), true);
    assert.equal(store.getProgress('five-mib-1').status, 'done');

    // Exactly 3 bounded range requests through the proxy
    assert.equal(upstreamRequests.length, 3);
    assert.deepEqual(
        upstreamRequests.map((r) => r.range),
        ['bytes=0-2097151', 'bytes=2097152-4194303', 'bytes=4194304-5242879']
    );
    assert.equal(upstreamRequests[0].ifRange, null);
    assert.equal(upstreamRequests[1].ifRange, '"track-5mib-etag"');
    assert.equal(upstreamRequests[2].ifRange, '"track-5mib-etag"');

    // Every proxy response stays <= 2 MiB and exposes ETag
    assert.equal(proxyResponses.length, 3);
    for (const res of proxyResponses) {
        assert.equal(res.statusCode, 206);
        assert.ok(res.byteLength <= CHUNK_BYTES);
        assert.match(res.headers['access-control-expose-headers'], /\bETag\b/);
    }

    // Monotonic downloading progress against full 5242880 total until encrypting begins
    const downloadingSnaps = progressSnapshots.filter((s) => s.status === 'downloading' && s.received > 0);
    assert.ok(downloadingSnaps.length >= 3, 'must emit progress across all 3 chunks');
    let prevReceived = 0;
    for (const snap of downloadingSnaps) {
        assert.equal(snap.total, TOTAL_BYTES, 'progress total must reflect full track size');
        assert.ok(snap.received >= prevReceived, 'received bytes must be monotonic');
        prevReceived = snap.received;
    }
    assert.equal(prevReceived, TOTAL_BYTES);
    assert.ok(progressSnapshots.some((s) => s.status === 'encrypting' && s.received === TOTAL_BYTES && s.total === TOTAL_BYTES));

    // Decrypt and verify all 5242880 bytes match byte-for-byte
    const record = await store._internals.readTrack('five-mib-1');
    assert.ok(record && record.bytes && record.iv);
    const decrypted = new Uint8Array(await store._internals.decryptBytes(record.iv, record.bytes));
    assert.equal(decrypted.byteLength, TOTAL_BYTES);
    assert.equal(Buffer.compare(Buffer.from(decrypted), Buffer.from(original)), 0);
});

test('Offline downloads: single-chunk HTTP 206 under 2 MiB completes in one request', async () => {
    const payload = new Uint8Array(512 * 1024).map((_, i) => i % 251);
    const calls = [];
    const proxyUrl = '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2F871%2Fshort.mp4';
    const store = loadOfflineStore({
        fetch: async (url, opts) => {
            calls.push({ url, opts });
            return rangeResponse(payload, 0, payload.byteLength - 1, payload.byteLength);
        }
    });
    await store.init();

    await store.download({ id: 'short-206', name: 'Short 206', url: proxyUrl });
    assert.equal(calls.length, 1, 'tracks fitting in the first 206 chunk must not issue extra requests');
    const record = await store._internals.readTrack('short-206');
    const decrypted = new Uint8Array(await store._internals.decryptBytes(record.iv, record.bytes));
    assert.equal(Buffer.compare(Buffer.from(decrypted), Buffer.from(payload)), 0);
});

test('Offline downloads: malformed or inconsistent HTTP 206 responses fail closed without persisting', async () => {
    const proxyUrl = '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2F871%2Fbad.mp4';
    const chunk1 = new Uint8Array(1024).fill(1);
    const chunk2 = new Uint8Array(1024).fill(2);

    const cases = [
        {
            name: 'missing Content-Range',
            fetch: async () => rangeResponse(chunk1, 0, 1023, 2048, { 'content-range': null }),
            pattern: /Content-Range/i
        },
        {
            name: 'unknown total size (*)',
            fetch: async () => rangeResponse(chunk1, 0, 1023, 2048, { 'content-range': 'bytes 0-1023/*' }),
            pattern: /Content-Range/i
        },
        {
            name: 'initial chunk start !== 0',
            fetch: async () => rangeResponse(chunk1, 10, 1033, 2048),
            pattern: /Content-Range/i
        },
        {
            name: 'total size above MAX_TRACK_BYTES',
            fetch: async () => rangeResponse(chunk1, 0, 1023, 250 * 1024 * 1024),
            pattern: /too large/i
        },
        {
            name: 'mismatched total size on second chunk',
            fetch: (() => {
                let n = 0;
                return async () => (++n === 1
                    ? rangeResponse(chunk1, 0, 1023, 2048)
                    : rangeResponse(chunk2, 1024, 2047, 4096));
            })(),
            pattern: /inconsistent HTTP 206 Content-Range/i
        },
        {
            name: 'mismatched start offset on second chunk',
            fetch: (() => {
                let n = 0;
                return async () => (++n === 1
                    ? rangeResponse(chunk1, 0, 1023, 2048)
                    : rangeResponse(chunk2, 1025, 2047, 2048));
            })(),
            pattern: /inconsistent HTTP 206 Content-Range/i
        },
        {
            name: 'chunk byte length shorter than Content-Range',
            fetch: async () => rangeResponse(new Uint8Array(512), 0, 1023, 1024, { 'content-length': null }),
            pattern: /incomplete/i
        },
        {
            name: 'mid-transfer HTTP 502 error',
            fetch: (() => {
                let n = 0;
                return async () => (++n === 1
                    ? rangeResponse(chunk1, 0, 1023, 2048)
                    : { ok: false, status: 502, headers: { get: () => null } });
            })(),
            pattern: /HTTP 502/
        },
        {
            name: 'unexpected HTTP 200 on subsequent range request',
            fetch: (() => {
                let n = 0;
                return async () => (++n === 1
                    ? rangeResponse(chunk1, 0, 1023, 2048, { etag: '"v1"' })
                    : bufferResponse(chunk2));
            })(),
            pattern: /HTTP 200/
        },
        {
            name: 'max chunk count guard stops infinite range loops',
            fetch: (() => {
                let offset = 0;
                return async () => {
                    const start = offset;
                    offset += 1;
                    return rangeResponse(new Uint8Array([42]), start, start, 500);
                };
            })(),
            pattern: /maximum range chunk limit/i
        }
    ];

    for (let i = 0; i < cases.length; i++) {
        const tc = cases[i];
        const id = `bad-206-${i}`;
        const store = loadOfflineStore({ fetch: tc.fetch });
        await store.init();
        await assert.rejects(() => store.download({ id, name: tc.name, url: proxyUrl }), tc.pattern, tc.name);
        assert.equal(store.isDownloaded(id), false, `${tc.name}: must not mark track downloaded`);
        assert.equal(await store._internals.readTrack(id), null, `${tc.name}: must leave no record in IndexedDB`);
        assert.equal(store.getProgress(id).status, 'error', `${tc.name}: must report error status`);
    }
});

test('Offline downloads: cancellation mid-range aborts in-flight chunk and stops further range requests', async () => {
    const proxyUrl = '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2F871%2Fcancel_range.mp4';
    const chunk1 = new Uint8Array(2 * 1024 * 1024).fill(7);
    const total = 5 * 1024 * 1024;
    let callCount = 0;
    let chunk2StartedResolve;
    const chunk2Started = new Promise((resolve) => { chunk2StartedResolve = resolve; });

    const store = loadOfflineStore({
        fetch: (url, opts) => {
            callCount += 1;
            if (callCount === 1) {
                return Promise.resolve(rangeResponse(chunk1, 0, chunk1.byteLength - 1, total));
            }
            chunk2StartedResolve();
            return new Promise((_, reject) => {
                opts.signal.addEventListener('abort', () => {
                    reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                }, { once: true });
            });
        }
    });
    await store.init();

    const pending = store.download({ id: 'cancel-range-1', name: 'Cancel Range', url: proxyUrl });
    await chunk2Started;
    assert.equal(store.cancel('cancel-range-1'), true);

    await assert.rejects(pending, (err) => err && (err.name === 'AbortError' || /abort|cancel/i.test(err.message)));
    assert.equal(callCount, 2, 'must not issue chunk 3 after cancellation during chunk 2');
    assert.equal(store.isDownloaded('cancel-range-1'), false);
    assert.equal(await store._internals.readTrack('cancel-range-1'), null);
    assert.equal(store.getProgress('cancel-range-1').status, 'cancelled');
});

test('Offline downloads: truncated HTTP 200 responses fail closed without persisting', async () => {
    const url = 'https://aac.saavncdn.com/871/truncated_200.mp4';

    // Streamed HTTP 200 with fewer bytes than declared Content-Length
    const streamedStore = loadOfflineStore({
        fetch: async () => {
            let sent = false;
            return {
                ok: true,
                status: 200,
                headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? '4096' : null) },
                body: {
                    getReader: () => ({
                        read: async () => {
                            if (sent) return { done: true, value: undefined };
                            sent = true;
                            return { done: false, value: new Uint8Array(2048).fill(3) };
                        },
                        cancel: async () => {}
                    })
                }
            };
        }
    });
    await streamedStore.init();
    await assert.rejects(() => streamedStore.download({ id: 'trunc-stream', url }), /incomplete/i);
    assert.equal(streamedStore.isDownloaded('trunc-stream'), false);
    assert.equal(await streamedStore._internals.readTrack('trunc-stream'), null);

    // Buffered (arrayBuffer) HTTP 200 with fewer bytes than declared Content-Length
    const bufferedStore = loadOfflineStore({
        fetch: async () => ({
            ok: true,
            status: 200,
            headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? '4096' : null) },
            arrayBuffer: async () => new Uint8Array(1024).buffer
        })
    });
    await bufferedStore.init();
    await assert.rejects(() => bufferedStore.download({ id: 'trunc-buf', url }), /incomplete/i);
    assert.equal(bufferedStore.isDownloaded('trunc-buf'), false);
    assert.equal(await bufferedStore._internals.readTrack('trunc-buf'), null);
});

test('Offline downloads: vercel.json and streamProxy expose ETag in Access-Control-Expose-Headers', () => {
    const vercelConfig = JSON.parse(read(path.join(ROOT, 'vercel.json')));
    const apiRule = (vercelConfig.headers || []).find((rule) => rule.source === '/api/(.*)');
    assert.ok(apiRule, 'vercel.json must configure /api/(.*) headers');
    const exposeHeader = apiRule.headers.find((h) => h.key.toLowerCase() === 'access-control-expose-headers');
    assert.ok(exposeHeader, 'vercel.json must configure Access-Control-Expose-Headers');
    assert.match(exposeHeader.value, /\bETag\b/);

    const streamProxySrc = read(path.join(ROOT, 'lib', 'streamProxy.js'));
    assert.match(streamProxySrc, /'access-control-expose-headers':\s*'[^']*\bETag\b[^']*'/);
});
