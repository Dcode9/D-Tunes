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
    const defaultCreateObjectURL = (blob) => `blob:dtunes/${++urlCounter}/${blob.size}`;
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        crypto: globalThis.crypto,
        fetch: options.fetch || (async () => { throw new Error('fetch not stubbed'); }),
        Blob: globalThis.Blob,
        URL: {
            createObjectURL: options.createObjectURL || defaultCreateObjectURL,
            revokeObjectURL: options.revokeObjectURL || (() => {})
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
    if (options.lyricsManager) {
        sandbox.lyricsManager = options.lyricsManager;
    }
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

test('Offline downloads: v2 schema defines artwork/lyrics stores and playback resolves local artwork', () => {
    const offline = read(offlinePath);
    const player = read(playerPath);
    const desktop = read(path.join(ROOT, 'src', 'js', 'desktop.js'));

    assert.match(offline, /DB_VERSION = 2/, 'IndexedDB schema must be bumped to version 2');
    assert.match(offline, /ARTWORK_STORE = 'artwork'/, 'artwork object store must be defined');
    assert.match(offline, /LYRICS_STORE = 'lyrics'/, 'lyrics object store must be defined');
    assert.match(offline, /createObjectStore\(ARTWORK_STORE,\s*\{\s*keyPath:\s*'id'\s*\}\)/, 'artwork store must use keyPath id');
    assert.match(offline, /createObjectStore\(LYRICS_STORE,\s*\{\s*keyPath:\s*'id'\s*\}\)/, 'lyrics store must use keyPath id');
    assert.ok(player.includes('offlineStore.getArtworkUrl'), 'player.js must resolve offline artwork URLs');
    assert.ok(desktop.includes('originalPlayDirect.call(window.player'), 'desktop.js must delegate offlineStore playback (and artwork resolution) to player.playDirect');
});

test('Offline downloads: artwork blob storage, 5 MB cap, list() resolution, and revocation on remove/clear', async () => {
    const audioBytes = new Uint8Array(1024).fill(7);
    const artBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
    const revoked = [];

    const store = loadOfflineStore({
        revokeObjectURL: (url) => revoked.push(url),
        fetch: async (url) => {
            if (String(url).includes('oversized.jpg')) {
                return {
                    ok: true,
                    status: 200,
                    headers: {
                        get: (name) => {
                            const lower = String(name).toLowerCase();
                            if (lower === 'content-length') return String(6 * 1024 * 1024);
                            if (lower === 'content-type') return 'image/jpeg';
                            return null;
                        }
                    },
                    arrayBuffer: async () => new ArrayBuffer(6 * 1024 * 1024)
                };
            }
            if (String(url).includes('broken.jpg')) {
                throw new Error('CORS blocked');
            }
            if (String(url).includes('cover.png')) {
                return {
                    ok: true,
                    status: 200,
                    headers: {
                        get: (name) => (String(name).toLowerCase() === 'content-type' ? 'image/png; charset=binary' : null)
                    },
                    arrayBuffer: async () => artBytes.buffer.slice(artBytes.byteOffset, artBytes.byteOffset + artBytes.byteLength)
                };
            }
            return bufferResponse(audioBytes);
        }
    });

    await store.init();

    await store.download({
        id: 'art-1',
        name: 'With Art',
        artist: 'Artist A',
        img: 'https://c.saavncdn.com/art/cover.png',
        url: 'https://aac.saavncdn.com/871/art1_320.mp4'
    });

    const artRecord = await store._internals.readArtwork('art-1');
    assert.ok(artRecord && artRecord.bytes, 'artwork bytes must be persisted');
    assert.equal(artRecord.mime, 'image/png', 'artwork mime must be normalized from content-type');

    const artUrl = await store.getArtworkUrl('art-1');
    assert.ok(String(artUrl).startsWith('blob:'), 'getArtworkUrl must return a blob URL');
    assert.equal(await store.getArtworkUrl('art-1'), artUrl, 'artwork blob URL must be cached');

    const listed = await store.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].img, artUrl, 'list() must attach local artwork blob URL');
    const rawMeta = await store.getMeta('art-1');
    assert.equal(rawMeta.img, 'https://c.saavncdn.com/art/cover.png', 'stored metadata must preserve original URL');

    const playUrl = await store.getPlayUrl('art-1');
    await store.remove('art-1');
    assert.ok(revoked.includes(playUrl), 'remove() must revoke audio blob URL');
    assert.ok(revoked.includes(artUrl), 'remove() must revoke artwork blob URL');
    assert.equal(await store.getArtworkUrl('art-1'), null, 'artwork record must be deleted on remove()');

    // Oversized (>5 MB) and failing artwork fetches must not block audio downloads
    await store.download({
        id: 'art-big',
        name: 'Big Art',
        img: 'https://c.saavncdn.com/art/oversized.jpg',
        url: 'https://aac.saavncdn.com/871/big_320.mp4'
    });
    assert.equal(store.isDownloaded('art-big'), true);
    assert.equal(await store.getArtworkUrl('art-big'), null, 'artwork exceeding 5 MB must be skipped');

    await store.download({
        id: 'art-fail',
        name: 'Broken Art',
        img: 'https://c.saavncdn.com/art/broken.jpg',
        url: 'https://aac.saavncdn.com/871/fail_320.mp4'
    });
    assert.equal(store.isDownloaded('art-fail'), true, 'artwork fetch failure must not fail audio download');

    // Verify clear() revokes cached artwork URLs and deletes artwork records
    await store.download({
        id: 'art-2',
        name: 'With Art 2',
        img: 'https://c.saavncdn.com/art/cover.png',
        url: 'https://aac.saavncdn.com/871/art2_320.mp4'
    });
    const artUrl2 = await store.getArtworkUrl('art-2');
    assert.ok(String(artUrl2).startsWith('blob:'));
    await store.clear();
    assert.ok(revoked.includes(artUrl2), 'clear() must revoke cached artwork blob URLs');
    assert.equal(await store.getArtworkUrl('art-2'), null, 'clear() must remove all artwork records');
});

test('Offline downloads: lyrics are fetched side-effect-free on download, round-tripped, and cleaned up', async () => {
    const audioBytes = new Uint8Array(512).fill(3);
    const activeLyrics = { track: 'Currently Playing', plainLyrics: 'Keep me untouched' };
    const stubLyricsManager = {
        currentLyrics: activeLyrics,
        fetchLyricsData: async (song) => ({
            track: song.name,
            artist: song.artist,
            syncedLyrics: '[00:01.00] Hello offline world',
            plainLyrics: 'Hello offline world',
            instrumental: false
        })
    };

    const store = loadOfflineStore({
        fetch: async () => bufferResponse(audioBytes),
        lyricsManager: stubLyricsManager
    });
    await store.init();

    await store.download({
        id: 'lyr-1',
        name: 'Offline Anthem',
        artist: 'Test Artist',
        url: 'https://aac.saavncdn.com/871/lyr1_320.mp4'
    });

    assert.equal(stubLyricsManager.currentLyrics, activeLyrics, 'background download must not overwrite currentLyrics');
    const saved = await store.getLyrics('lyr-1');
    assert.equal(saved.syncedLyrics, '[00:01.00] Hello offline world');

    await store.saveLyrics('lyr-1', { track: 'Offline Anthem', plainLyrics: 'Updated lyrics' });
    assert.equal((await store.getLyrics('lyr-1')).plainLyrics, 'Updated lyrics');

    await store.remove('lyr-1');
    assert.equal(await store.getLyrics('lyr-1'), null, 'remove() must delete stored lyrics');

    await store.download({
        id: 'lyr-2',
        name: 'Offline Anthem 2',
        artist: 'Test Artist',
        url: 'https://aac.saavncdn.com/871/lyr2_320.mp4'
    });
    assert.ok(await store.getLyrics('lyr-2'));
    await store.clear();
    assert.equal(await store.getLyrics('lyr-2'), null, 'clear() must delete all stored lyrics');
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
