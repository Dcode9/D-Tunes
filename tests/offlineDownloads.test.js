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
        parseInt,
        encodeURIComponent,
        ...(options.globals || {})
    };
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
    const manifest = JSON.parse(read(path.join(ROOT, 'dist', 'asset-manifest.json')));
    const bundledAppRel = manifest.assets['app.min.js'].replace(/^\/+/, '');
    const loadedDirectly = index.includes('src/js/offline.js') && index.indexOf('src/js/offline.js') < index.indexOf('src/js/player.js');
    const loadedBundled = index.includes(bundledAppRel) && buildScript.includes('src/js/offline.js') && buildScript.indexOf('src/js/offline.js') < buildScript.indexOf('src/js/player.js');
    assert.ok(loadedDirectly || loadedBundled, `index.html must load src/js/offline.js before src/js/player.js (directly or via ${bundledAppRel})`);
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

test('Offline downloads: falls back to /api/catalog/stream-proxy on direct CORS/network failure', async () => {
    const plain = new Uint8Array(2048).map((_, i) => (i * 13) % 251);
    const seenUrls = [];
    const store = loadOfflineStore({
        fetch: async (url) => {
            seenUrls.push(String(url));
            if (String(url).startsWith('https://')) {
                throw new TypeError('Failed to fetch (CORS)');
            }
            return bufferResponse(plain);
        }
    });
    await store.init();

    await store.download({ id: 'proxy-1', name: 'Proxy Track', url: 'https://aac.saavncdn.com/871/proxy_320.mp4' });
    assert.equal(seenUrls.length, 2, 'must attempt direct fetch first then proxy fallback');
    assert.equal(seenUrls[0], 'https://aac.saavncdn.com/871/proxy_320.mp4');
    assert.equal(
        seenUrls[1],
        '/api/catalog/stream-proxy?url=' + encodeURIComponent('https://aac.saavncdn.com/871/proxy_320.mp4')
    );

    const record = await store._internals.readTrack('proxy-1');
    const decrypted = new Uint8Array(await store._internals.decryptBytes(record.iv, record.bytes));
    assert.deepEqual(Array.from(decrypted), Array.from(plain));
});

test('Offline downloads: reassembles multi-chunk HTTP 206 responses (>2 MiB) with Range and If-Range headers and unified progress', async () => {
    const CHUNK_SIZE = 2 * 1024 * 1024;
    const TOTAL = 3 * 1024 * 1024; // 3 MiB -> 2 chunks
    const fullAudio = new Uint8Array(TOTAL);
    for (let i = 0; i < TOTAL; i++) fullAudio[i] = (i * 31 + 7) & 0xff;

    const requests = [];
    const store = loadOfflineStore({
        fetch: async (url, init = {}) => {
            requests.push({ url: String(url), headers: init.headers || {} });
            // Simulate direct CDN CORS failure -> proxy returns 206 chunks
            if (String(url).startsWith('https://')) {
                throw new TypeError('CORS blocked');
            }
            const rangeHeader = (init.headers && init.headers.Range) || '';
            const match = /^bytes=(\d+)-/.exec(rangeHeader);
            const start = match ? Number(match[1]) : 0;
            const end = Math.min(start + CHUNK_SIZE - 1, TOTAL - 1);
            const slice = fullAudio.slice(start, end + 1);
            return {
                ok: true,
                status: 206,
                headers: {
                    get: (name) => {
                        const k = String(name).toLowerCase();
                        if (k === 'content-range') return `bytes ${start}-${end}/${TOTAL}`;
                        if (k === 'content-length') return String(slice.byteLength);
                        if (k === 'etag') return '"v1-etag"';
                        return null;
                    }
                },
                arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength)
            };
        }
    });
    await store.init();

    const statuses = [];
    store.onChange(() => {
        const job = store.getProgress('chunked-3mb');
        if (job) statuses.push(`${job.status}:${job.received}/${job.total}`);
    });

    await store.download({ id: 'chunked-3mb', name: 'Big Track', url: 'https://aac.saavncdn.com/big_320.mp4' });

    // First direct attempt + 2 proxy chunk requests (second chunk goes directly to proxy without re-probing CDN)
    const proxyReqs = requests.filter((r) => r.url.startsWith('/api/catalog/stream-proxy?url='));
    assert.equal(proxyReqs.length, 2, 'must issue 2 sequential proxy chunk requests for 3 MiB');
    assert.equal(proxyReqs[1].headers.Range, `bytes=${CHUNK_SIZE}-`);
    assert.equal(proxyReqs[1].headers['If-Range'], '"v1-etag"');

    // Progress stays in 'downloading' across chunks and only hits 'encrypting' after merge
    const firstEncryptIdx = statuses.findIndex((s) => s.startsWith('encrypting:'));
    const lastDownloadIdx = statuses.reduce((acc, s, i) => (s.startsWith('downloading:') ? i : acc), -1);
    assert.ok(firstEncryptIdx > lastDownloadIdx && lastDownloadIdx >= 0, 'encrypting must occur only after all chunks finish downloading');

    const record = await store._internals.readTrack('chunked-3mb');
    const decrypted = new Uint8Array(await store._internals.decryptBytes(record.iv, record.bytes));
    assert.equal(decrypted.byteLength, TOTAL);
    assert.deepEqual(Array.from(decrypted.slice(0, 64)), Array.from(fullAudio.slice(0, 64)));
    assert.deepEqual(Array.from(decrypted.slice(CHUNK_SIZE - 32, CHUNK_SIZE + 32)), Array.from(fullAudio.slice(CHUNK_SIZE - 32, CHUNK_SIZE + 32)));
    assert.deepEqual(Array.from(decrypted.slice(TOTAL - 64)), Array.from(fullAudio.slice(TOTAL - 64)));
});

test('Offline downloads: HTTP 206 reassembly rejects missing/malformed/wildcard Content-Range, unexpected 200 follow-up, and zero-byte chunks', async () => {
    const make206 = (contentRange, bytes = new Uint8Array(16).fill(1)) => ({
        ok: true,
        status: 206,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-range' ? contentRange : null) },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    });

    // Missing Content-Range
    let store = loadOfflineStore({ fetch: async () => make206(null) });
    await store.init();
    await assert.rejects(() => store.download({ id: 'bad-1', url: 'https://aac.saavncdn.com/a.mp4' }), /Content-Range/);

    // Wildcard total (*)
    store = loadOfflineStore({ fetch: async () => make206('bytes 0-15/*') });
    await store.init();
    await assert.rejects(() => store.download({ id: 'bad-2', url: 'https://aac.saavncdn.com/a.mp4' }), /unknown total|Content-Range/i);

    // Unexpected 200 on follow-up chunk
    let calls = 0;
    store = loadOfflineStore({
        fetch: async () => {
            calls += 1;
            if (calls === 1) return make206('bytes 0-15/32', new Uint8Array(16).fill(5));
            return bufferResponse(new Uint8Array(32).fill(5));
        }
    });
    await store.init();
    await assert.rejects(() => store.download({ id: 'bad-3', url: 'https://aac.saavncdn.com/a.mp4' }), /HTTP 206|200/);

    // Zero-byte chunk
    store = loadOfflineStore({ fetch: async () => make206('bytes 0-15/32', new Uint8Array(0)) });
    await store.init();
    await assert.rejects(() => store.download({ id: 'bad-4', url: 'https://aac.saavncdn.com/a.mp4' }), /empty chunk/i);
});

test('Offline downloads: offlineStore unifies Windows native desktop downloads across isDownloaded, getPlayUrl, list, usage, and remove', async () => {
    let nativePresent = true;
    const removedNative = [];
    const store = loadOfflineStore({
        globals: {
            dtunesIsOfflineTrack: (id) => nativePresent && String(id) === 'nat-1',
            dtunesOfflineUrl: (id) => (nativePresent && String(id) === 'nat-1' ? 'dtunes-media://offline/nat-1' : null),
            dtunesOfflineList: () => (nativePresent ? [{ id: 'nat-1', title: 'Native Track', artist: 'Native Artist', size: 4096, downloadedAt: 500 }] : []),
            electronAPI: {
                isDesktopApp: true,
                deleteOfflineTrack: async (id) => {
                    removedNative.push(String(id));
                    if (String(id) === 'nat-1') nativePresent = false;
                }
            }
        }
    });
    await store.init();

    assert.equal(store.isDownloaded('nat-1'), true);
    assert.equal(store.isDownloaded({ saavn_id: 'nat-1' }), true);
    assert.equal(store.getPlayUrlSync('nat-1'), 'dtunes-media://offline/nat-1');
    assert.equal(await store.getPlayUrl('nat-1'), 'dtunes-media://offline/nat-1');
    assert.equal(await store.resolvePlayUrl({ id: 'nat-1', url: 'https://cdn/nat-1.mp4' }), 'dtunes-media://offline/nat-1');

    const listed = await store.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, 'nat-1');
    assert.equal(listed[0].name, 'Native Track');
    assert.equal(store.usage().count, 1);
    assert.equal(store.usage().bytes, 4096);

    await store.remove('nat-1');
    assert.deepEqual(removedNative, ['nat-1']);
    assert.equal(store.isDownloaded('nat-1'), false);
    assert.equal(store.usage().count, 0);
});

test('Offline downloads: persists artwork blobs and synced lyrics in v2 stores, tolerates artwork/lyrics errors, and cleans up on remove/clear', async () => {
    const offlineSrc = read(offlinePath);
    assert.match(offlineSrc, /DB_VERSION\s*=\s*(?:[2-9]|\d{2,})/, 'offlineStore must have DB_VERSION >= 2');
    assert.match(offlineSrc, /ARTWORK_STORE\s*=\s*'artwork'/, 'offlineStore must define artwork store');
    assert.match(offlineSrc, /LYRICS_STORE\s*=\s*'lyrics'/, 'offlineStore must define lyrics store');

    const audioBytes = new Uint8Array(1024).fill(7);
    const artBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const revoked = [];
    let blobSeq = 0;

    const syncedSample = {
        track: 'Starlight',
        artist: 'Muse',
        syncedLyrics: '[00:01.00] Far away\n[00:05.00] This ship is taking me far away',
        plainLyrics: 'Far away\nThis ship is taking me far away',
        instrumental: false,
        parsedLines: [
            { time: 1, text: 'Far away' },
            { time: 5, text: 'This ship is taking me far away' }
        ]
    };

    const store = loadOfflineStore({
        fetch: async (url) => {
            if (String(url).includes('art-ok.jpg')) {
                return {
                    ok: true,
                    status: 200,
                    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'image/jpeg' : String(artBytes.byteLength)) },
                    arrayBuffer: async () => artBytes.buffer.slice(0)
                };
            }
            if (String(url).includes('art-html.jpg')) {
                return {
                    ok: true,
                    status: 200,
                    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'text/html' : '12') },
                    arrayBuffer: async () => new Uint8Array(12).buffer
                };
            }
            if (String(url).includes('art-fail.jpg')) {
                throw new Error('artwork network failure');
            }
            return bufferResponse(audioBytes);
        },
        globals: {
            URL: {
                createObjectURL: (blob) => `blob:https://tunes.d-verse.in/obj-${++blobSeq}-${blob.type}`,
                revokeObjectURL: (u) => revoked.push(u)
            },
            lyricsManager: {
                fetchLyricsData: async (song) => (song.id === 's-art-ok' ? syncedSample : null)
            }
        }
    });

    await store.init();
    await store.download({
        id: 's-art-ok',
        name: 'Starlight',
        artist: 'Muse',
        img: 'https://c.saavncdn.com/art-ok.jpg',
        url: 'https://aac.saavncdn.com/starlight.mp4'
    });

    const artUrl = await store.getArtworkUrl('s-art-ok');
    assert.ok(artUrl && artUrl.startsWith('blob:https://tunes.d-verse.in/'), 'cached artwork must resolve to blob URL');
    assert.equal(await store.getArtworkUrl('s-art-ok'), artUrl, 'repeated getArtworkUrl reuses cached blob URL');

    const savedLyrics = await store.getLyrics('s-art-ok');
    assert.equal(savedLyrics.syncedLyrics, syncedSample.syncedLyrics);
    assert.equal(savedLyrics.parsedLines.length, 2);

    // Non-image or failing artwork must NOT fail audio download
    await store.download({
        id: 's-art-html',
        name: 'Bad Art Type',
        artist: 'A',
        img: 'https://c.saavncdn.com/art-html.jpg',
        url: 'https://aac.saavncdn.com/bad-type.mp4'
    });
    assert.equal(store.isDownloaded('s-art-html'), true);
    assert.equal(await store.getArtworkUrl('s-art-html'), null, 'non-image response must not be cached as artwork');

    await store.download({
        id: 's-art-fail',
        name: 'Failed Art',
        artist: 'A',
        img: 'https://c.saavncdn.com/art-fail.jpg',
        url: 'https://aac.saavncdn.com/fail-art.mp4'
    });
    assert.equal(store.isDownloaded('s-art-fail'), true);
    assert.equal(await store.getArtworkUrl('s-art-fail'), null);

    // Lazy lyrics backfill via saveLyrics
    const saved = await store.saveLyrics('s-art-fail', { plainLyrics: 'Backfilled line', instrumental: false });
    assert.equal(saved, true);
    assert.equal((await store.getLyrics('s-art-fail')).plainLyrics, 'Backfilled line');

    // remove() revokes artwork blob URL and deletes artwork & lyrics records
    await store.remove('s-art-ok');
    assert.ok(revoked.includes(artUrl), 'remove must revoke artwork blob URL');
    assert.equal(await store.getArtworkUrl('s-art-ok'), null);
    assert.equal(await store.getLyrics('s-art-ok'), null);

    // clear() wipes remaining lyrics records
    await store.clear();
    assert.equal(await store.getLyrics('s-art-fail'), null);
});

test('Offline downloads: audio blobUrls LRU caps at 3 entries and protects pinned active/preloaded tracks', async () => {
    let urlSeq = 0;
    const revoked = [];
    const plain = new Uint8Array(512).fill(0x41);
    const store = loadOfflineStore({
        fetch: async () => bufferResponse(plain),
        globals: {
            URL: {
                createObjectURL: () => `blob:https://tunes.d-verse.in/audio-${++urlSeq}`,
                revokeObjectURL: (u) => { revoked.push(u); }
            }
        }
    });
    await store.init();

    for (let i = 1; i <= 10; i += 1) {
        await store.download({ id: `t${i}`, name: `Track ${i}`, artist: 'Artist', url: `https://aac.saavncdn.com/t${i}.m4a` });
    }

    // Play 10 tracks sequentially, pinning current + next preloaded track
    for (let i = 1; i <= 10; i += 1) {
        const nextId = i < 10 ? `t${i + 1}` : null;
        store.setPinnedTracks({ activeId: `t${i}`, preloadedId: nextId });
        const playUrl = await store.getPlayUrl(`t${i}`);
        assert.ok(playUrl && playUrl.startsWith('blob:'));
        assert.ok(store._internals.blobUrls.size <= 3, `blobUrls size (${store._internals.blobUrls.size}) must never exceed 3`);
        assert.ok(store._internals.blobUrls.has(`t${i}`), `active track t${i} must remain cached`);
    }

    assert.equal(store._internals.blobUrls.size, 3, 'LRU cache holds at most 3 audio blob URLs');
    assert.ok(revoked.length >= 7, `expected at least 7 revoked audio URLs, got ${revoked.length}`);
});

test('Offline downloads: artworkBlobUrls LRU caps at 30 entries and protects pinned active track artwork', async () => {
    let urlSeq = 0;
    const revoked = [];
    const audioBytes = new Uint8Array(128).fill(0x41);
    const artBytes = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);
    const store = loadOfflineStore({
        fetch: async (url) => {
            if (String(url).includes('art-')) {
                return {
                    ok: true,
                    status: 200,
                    headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'image/jpeg' : String(artBytes.length)) },
                    arrayBuffer: async () => artBytes.buffer.slice(0)
                };
            }
            return bufferResponse(audioBytes);
        },
        globals: {
            URL: {
                createObjectURL: () => `blob:https://tunes.d-verse.in/art-${++urlSeq}`,
                revokeObjectURL: (u) => { revoked.push(u); }
            }
        }
    });
    await store.init();

    // Download 35 tracks with artwork
    for (let i = 1; i <= 35; i += 1) {
        await store.download({
            id: `a${i}`,
            name: `Track ${i}`,
            artist: 'Artist',
            img: `https://c.saavncdn.com/art-${i}.jpg`,
            url: `https://aac.saavncdn.com/a${i}.m4a`
        });
    }

    // Pin track a1 as currently playing and hydrate all 35 tracks
    store.setPinnedTracks({ activeId: 'a1' });
    const a1Url = await store.getArtworkUrl('a1');
    assert.ok(a1Url);

    for (let i = 2; i <= 35; i += 1) {
        const u = await store.getArtworkUrl(`a${i}`);
        assert.ok(u);
        assert.ok(store._internals.artworkBlobUrls.size <= 30, `artworkBlobUrls size must never exceed 30`);
    }

    assert.equal(store._internals.artworkBlobUrls.size, 30, 'LRU cache holds at most 30 artwork blob URLs');
    assert.equal(store._internals.artworkBlobUrls.get('a1'), a1Url, 'pinned active track artwork must not be evicted');
    assert.ok(!revoked.includes(a1Url), 'pinned active track artwork URL must never be revoked');
    assert.ok(revoked.length >= 5, `expected at least 5 revoked artwork URLs, got ${revoked.length}`);
});

test('Offline downloads: detects MP3, Ogg, FLAC, MP4 magic bytes and persists MIME in tracks and meta', async () => {
    const samples = {
        mp3: new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), // ID3
        ogg: new Uint8Array([0x4F, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), // OggS
        flac: new Uint8Array([0x66, 0x4C, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22, 0x00, 0x00, 0x00, 0x00]), // fLaC
        mp4: new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6F, 0x6D]), // ftyp
        unknown: new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C])
    };
    const expected = {
        mp3: 'audio/mpeg',
        ogg: 'audio/ogg',
        flac: 'audio/flac',
        mp4: 'audio/mp4',
        unknown: 'audio/mp4'
    };

    const store = loadOfflineStore({
        fetch: async (url) => {
            const key = Object.keys(samples).find((k) => String(url).includes(k));
            return bufferResponse(samples[key]);
        }
    });
    await store.init();

    for (const [key, expectedMime] of Object.entries(expected)) {
        const meta = await store.download({
            id: `mime-${key}`,
            name: `Track ${key}`,
            artist: 'Artist',
            url: `https://aac.saavncdn.com/${key}.bin`
        });
        assert.equal(meta.mime, expectedMime, `meta.mime for ${key} must be ${expectedMime}`);
        const trackRec = await store._internals.readTrack(`mime-${key}`);
        assert.equal(trackRec.mime, expectedMime, `track.mime for ${key} must be ${expectedMime}`);
    }
});

test('Offline downloads: rejects low browser quota preflight and cleans up partial records on QuotaExceededError', async () => {
    let fetchCalls = 0;
    const lowSpaceStore = loadOfflineStore({
        fetch: async () => {
            fetchCalls += 1;
            return bufferResponse(new Uint8Array(2048));
        },
        globals: {
            navigator: {
                storage: {
                    estimate: async () => ({ usage: 950 * 1024 * 1024, quota: 1000 * 1024 * 1024 })
                }
            }
        }
    });
    await lowSpaceStore.init();

    await assert.rejects(
        () => lowSpaceStore.download({ id: 'quota-1', name: 'Big Track', artist: 'A', url: 'https://aac.saavncdn.com/q1.m4a' }),
        /not enough storage space/i
    );
    assert.equal(fetchCalls, 0, 'preflight quota failure must reject before fetching audio');
    assert.equal(lowSpaceStore.isDownloaded('quota-1'), false);

    // Simulate IndexedDB QuotaExceededError on writeMeta after writeTrack succeeds
    const deletedKeys = [];
    const fakeDb = {
        objectStoreNames: { contains: () => true },
        transaction: (storeName) => {
            const tx = { oncomplete: null, onerror: null, onabort: null };
            const isMeta = storeName === 'meta';
            return {
                objectStore: () => ({
                    get: () => {
                        const req = { result: undefined, onsuccess: null, onerror: null };
                        setTimeout(() => req.onsuccess && req.onsuccess(), 0);
                        return req;
                    },
                    getAll: () => {
                        const req = { result: [], onsuccess: null, onerror: null };
                        setTimeout(() => req.onsuccess && req.onsuccess(), 0);
                        return req;
                    },
                    getAllKeys: () => {
                        const req = { result: [], onsuccess: null, onerror: null };
                        setTimeout(() => req.onsuccess && req.onsuccess(), 0);
                        return req;
                    },
                    put: (_val, key) => {
                        setTimeout(() => {
                            if (isMeta && String(key || '').startsWith('meta:')) {
                                tx.error = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
                                if (tx.onerror) tx.onerror();
                            } else if (tx.oncomplete) {
                                tx.oncomplete();
                            }
                        }, 0);
                    },
                    delete: (k) => {
                        deletedKeys.push(`${storeName}:${k}`);
                        setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
                    }
                }),
                set oncomplete(fn) { tx.oncomplete = fn; },
                set onerror(fn) { tx.onerror = fn; },
                set onabort(fn) { tx.onabort = fn; },
                get error() { return tx.error; }
            };
        }
    };

    const quotaErrStore = loadOfflineStore({
        fetch: async () => bufferResponse(new Uint8Array(1024)),
        globals: {
            indexedDB: {
                open: () => {
                    const req = { result: fakeDb, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
                    setTimeout(() => req.onsuccess && req.onsuccess(), 0);
                    return req;
                }
            }
        }
    });
    await quotaErrStore.init();

    await assert.rejects(
        () => quotaErrStore.download({ id: 'quota-err-1', name: 'Quota Track', artist: 'A', url: 'https://aac.saavncdn.com/q2.m4a' }),
        /device storage is full/i
    );
    assert.equal(quotaErrStore.isDownloaded('quota-err-1'), false, 'failed track must not be marked downloaded');
    assert.ok(deletedKeys.includes('tracks:quota-err-1'), 'partial track record must be cleaned up on QuotaExceededError');
});

test('Offline storage management UI and Electron sign-out IndexedDB preservation', () => {
    const indexHtml = read(indexPath);
    const mainJs = read(path.join(ROOT, 'main.js'));
    const uiJs = read(path.join(ROOT, 'src', 'js', 'ui.js'));
    const cspJs = read(path.join(ROOT, 'src', 'js', 'csp-handlers.js'));

    // Library Downloads inline storage controls
    assert.ok(indexHtml.includes('id="library-downloads-storage"'), 'index.html must include #library-downloads-storage');
    assert.ok(indexHtml.includes('id="library-downloads-persistence"'), 'index.html must include persistence status badge');
    assert.ok(indexHtml.includes('id="btn-clear-all-offline"'), 'index.html must include Clear All button in Downloads');
    assert.ok(indexHtml.includes('id="btn-settings-clear-offline"'), 'index.html must include Clear Downloads control in Settings');
    assert.ok(cspJs.includes("case 'ui.clearOfflineDownloads':"), 'csp-handlers.js must wire ui.clearOfflineDownloads');
    assert.ok(uiJs.includes('clearOfflineDownloads:'), 'ui.js must implement clearOfflineDownloads');
    assert.ok(uiJs.includes('Also remove all saved offline downloads'), 'ui.clearAllData must offer clearing offline downloads');

    // Electron sign-out must preserve IndexedDB (dtunes-offline)
    const signOutMatch = mainJs.match(/ipcMain\.on\('app-clear-storage-and-logout'[\s\S]*?clearStorageData\(\{([\s\S]*?)\}\)/);
    assert.ok(signOutMatch, 'main.js must define app-clear-storage-and-logout');
    assert.ok(!signOutMatch[1].includes('indexdb'), 'Electron sign-out must NOT wipe indexdb so offline downloads survive');
});

test('Offline downloads: 50-chunk stream emits progress without triggering offlineMedia.onChange or readAllMeta before completion', async () => {
    const chunks = Array.from({ length: 50 }, () => new Uint8Array(256).fill(5));
    let fakeNow = 1000000;
    class FakeDate extends Date {
        static now() { return fakeNow; }
    }
    const baseStream = streamResponse(chunks);
    const origGetReader = baseStream.body.getReader;
    baseStream.body.getReader = () => {
        const reader = origGetReader();
        return {
            read: async () => {
                fakeNow += 150;
                return reader.read();
            },
            cancel: reader.cancel
        };
    };
    const store = loadOfflineStore({
        fetch: async () => baseStream,
        globals: { Date: FakeDate }
    });
    await store.init();

    // Load offline-media.js wired to this real offlineStore
    const mediaCode = read(path.join(ROOT, 'src', 'js', 'offline-media.js'));
    const mediaSandbox = {
        console,
        window: null,
        offlineStore: store,
        navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' },
        localStorage: { _m: new Map(), getItem(k) { return this._m.get(k) ?? null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); } },
        document: { getElementById: () => null },
        Map, Set, Array, Object, String, Number, Boolean, Promise, Error, Date, JSON, Math, RegExp
    };
    mediaSandbox.window = mediaSandbox;
    vm.runInNewContext(mediaCode, mediaSandbox);
    const offlineMedia = mediaSandbox.offlineMedia;
    if (typeof offlineMedia.ready === 'function') await offlineMedia.ready();

    let inventoryChangeCount = 0;
    let progressEventCount = 0;
    let readAllMetaCallsDuringProgress = 0;
    const origList = store.list.bind(store);
    let downloadCompleted = false;
    store.list = async () => {
        if (!downloadCompleted) readAllMetaCallsDuringProgress++;
        return origList();
    };

    offlineMedia.onChange(() => { inventoryChangeCount++; });
    offlineMedia.onProgress(() => { progressEventCount++; });

    await offlineMedia.download({
        id: 'chunk-50',
        name: 'Fifty Chunks',
        artist: 'Stream Artist',
        url: 'https://aac.saavncdn.com/871/chunk50.mp4'
    });
    downloadCompleted = true;

    assert.ok(progressEventCount >= 50, `Expected >= 50 progress events, got ${progressEventCount}`);
    assert.equal(inventoryChangeCount, 1, `Expected exactly 1 inventory onChange on completion, got ${inventoryChangeCount}`);
    assert.equal(readAllMetaCallsDuringProgress, 0, 'Streaming progress chunks must never trigger readAllMeta/list()');

    // Verify ui.js handleOfflineProgress (registered via facade.onProgress) only updates matching open context menu without rebuilding Downloads/Library/Queue
    const uiCode = read(path.join(ROOT, 'src', 'js', 'ui.js'));
    let labelUpdateCount = 0;
    let renderDownloadsCalls = 0;
    let renderLibraryCalls = 0;
    let renderQueueCalls = 0;
    const uiSandbox = {
        state: { likedIds: [], libraryIds: [], playHistory: [], queue: [], userQueue: [], currentTrack: null, likedArtists: [] },
        songStore: {
            songs: new Map([['s_1', { id: 'chunk-50', name: 'Fifty Chunks' }]]),
            get(k) { return this.songs.get(k) || null; }
        },
        document: {
            getElementById: (id) => (id === 'context-menu' ? { classList: { contains: () => false } } : null)
        },
        addEventListener: () => {},
        window: null,
        offlineMedia,
        ctxMenu: { activeStoreId: 's_1' },
        updateMarquees() {},
        console
    };
    uiSandbox.window = uiSandbox;
    vm.runInNewContext(`${uiCode}\n;window.__ui = ui;`, uiSandbox);
    const uiObj = uiSandbox.__ui;
    uiObj.updateDownloadContextLabel = () => { labelUpdateCount++; };
    uiObj.renderDownloads = () => { renderDownloadsCalls++; };
    uiObj.renderLibrary = () => { renderLibraryCalls++; };
    uiObj.renderQueue = () => { renderQueueCalls++; };

    offlineMedia.notifyProgress({ type: 'progress', trackId: 'other-track', progress: { status: 'downloading', received: 100, total: 1000 } });
    assert.equal(labelUpdateCount, 0, 'Non-matching track progress must not update context menu label');

    offlineMedia.notifyProgress({ type: 'progress', trackId: 'chunk-50', progress: { status: 'downloading', received: 500, total: 1000 } });
    assert.equal(labelUpdateCount, 1, 'Matching open context menu track must update label in place');
    assert.equal(renderDownloadsCalls, 0, 'Progress tick must not call renderDownloads');
    assert.equal(renderLibraryCalls, 0, 'Progress tick must not call renderLibrary');
    assert.equal(renderQueueCalls, 0, 'Progress tick must not call renderQueue');

    // Verify offline.js uses a single multi-store deleteTrackBundle transaction
    const offlineSrc = read(offlinePath);
    assert.match(offlineSrc, /const deleteTrackBundle\s*=/, 'offline.js must define deleteTrackBundle');
    assert.match(offlineSrc, /db\.transaction\(storeNames,\s*'readwrite'\)/, 'deleteTrackBundle must delete across stores in one readwrite transaction');
});

test('Offline desktop & batched unpin: single IPC refresh, 0 online listTracks, and O(P+K) ref counting', async () => {
    const mediaCode = read(path.join(ROOT, 'src', 'js', 'offline-media.js'));
    const desktopCode = read(path.join(ROOT, 'src', 'js', 'desktop.js'));

    // Build 20 tracks owned exclusively by "Big Mix" + 2 shared with "Other Mix"
    const exclusiveIds = Array.from({ length: 20 }, (_, i) => `ex_${i}`);
    const sharedIds = ['sh_1', 'sh_2'];
    const allIds = [...exclusiveIds, ...sharedIds];
    const nativeList = allIds.map((id) => ({ id, name: `Track ${id}`, artist: 'Artist', size: 1024 }));
    let ipcOfflineListCalls = 0;
    let ipcOfflineRemoveCalls = 0;
    let refreshOfflineStatesCalls = 0;

    const storageMap = new Map([
        ['dtunes_offline_collections_v1', JSON.stringify({
            pins: {
                'playlist:Big Mix': { key: 'playlist:Big Mix', type: 'playlist', name: 'Big Mix', trackIds: allIds },
                'playlist:Other Mix': { key: 'playlist:Other Mix', type: 'playlist', name: 'Other Mix', trackIds: sharedIds }
            },
            explicitTracks: {}
        })]
    ]);
    const listeners = new Map();
    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        URL: globalThis.URL,
        fetch: async () => ({ ok: true, status: 200 }),
        navigator: {
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/30.0.0',
            onLine: true
        },
        localStorage: {
            getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
            setItem: (k, v) => storageMap.set(k, String(v)),
            removeItem: (k) => storageMap.delete(k)
        },
        document: {
            documentElement: { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} },
            body: { classList: { add() {}, remove() {}, toggle() {} } },
            getElementById: (id) => {
                if (id === 'section-downloaded-songs') {
                    return { classList: { add() {}, remove() {}, toggle() {} } };
                }
                return null;
            },
            querySelectorAll: () => [],
            addEventListener: () => {}
        },
        addEventListener: (ev, fn) => {
            if (!listeners.has(ev)) listeners.set(ev, []);
            listeners.get(ev).push(fn);
        },
        dispatchEvent: (ev) => {
            const fns = listeners.get(ev.type) || [];
            fns.forEach((fn) => fn(ev));
        },
        CustomEvent: class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
        electronAPI: {
            isDesktopApp: true,
            platform: 'win32',
            listOfflineTracks: async () => {
                ipcOfflineListCalls++;
                return nativeList.slice();
            },
            deleteOfflineTrack: async (id) => {
                ipcOfflineRemoveCalls++;
                const idx = nativeList.findIndex((t) => t.id === id);
                if (idx >= 0) nativeList.splice(idx, 1);
                return { ok: true };
            },
            downloadTrack: async () => ({ ok: true }),
            onWindowState: () => {},
            onMediaKey: () => {},
            onUpdateStatus: () => {},
            onNetworkStatusChanged: () => {}
        },
        dtunesDesktop: { isDesktop: true, platform: 'win32' },
        ui: {
            refreshOfflineStates: () => { refreshOfflineStatesCalls++; },
            renderDownloads: () => {},
            renderLibraryLists: () => {},
            renderPlaylists: () => {},
            renderQueue: () => {}
        },
        state: {
            likedIds: [],
            libraryIds: [],
            playlists: {},
            currentTrack: null
        },
        songStore: { songs: new Map(), add() { return 's_0'; } },
        Map, Set, Array, Object, String, Number, Boolean, Promise, Error, Date, JSON, Math, RegExp
    };
    sandbox.window = sandbox;

    vm.runInNewContext(mediaCode, sandbox);
    vm.runInNewContext(desktopCode, sandbox);

    // Wait briefly for desktop.js boot() async refreshOfflineList to finish
    await new Promise((r) => setTimeout(r, 30));

    // Reset counters after boot
    ipcOfflineListCalls = 0;
    refreshOfflineStatesCalls = 0;

    // 1. Online renderDownloadedSongsSection must NOT call offlineMedia.listTracks()
    let listTracksCalls = 0;
    const origListTracks = sandbox.offlineMedia.listTracks.bind(sandbox.offlineMedia);
    sandbox.offlineMedia.listTracks = async () => {
        listTracksCalls++;
        return origListTracks();
    };
    await sandbox.dtunesRefreshOfflineList();
    assert.equal(listTracksCalls, 0, 'renderDownloadedSongsSection must not call offlineMedia.listTracks() while online');
    assert.equal(ipcOfflineListCalls, 1, 'dtunesRefreshOfflineList should invoke offlineList IPC once');

    // 2. Unpin "Big Mix" (20 exclusive + 2 shared tracks)
    ipcOfflineListCalls = 0;
    ipcOfflineRemoveCalls = 0;
    refreshOfflineStatesCalls = 0;
    let onChangeCount = 0;
    sandbox.offlineMedia.onChange(() => { onChangeCount++; });

    const res = await sandbox.collectionOffline.unpin('playlist:Big Mix');
    assert.equal(res.removedCount, 20, 'Should remove all 20 exclusive tracks');
    assert.equal(res.preservedCount, 2, 'Should keep both shared tracks');
    assert.equal(ipcOfflineRemoveCalls, 20, 'Should remove 20 tracks via IPC');
    assert.ok(ipcOfflineListCalls <= 1, `Batched unpin must invoke offline-list IPC at most once, got ${ipcOfflineListCalls}`);
    assert.equal(onChangeCount, 1, `Batched unpin must emit exactly 1 offlineMedia onChange event, got ${onChangeCount}`);
});

test('Offline downloads: csp-handlers dispatches delegated clicks for Liked Songs and AI Daily Mix offline controls', () => {
    const cspCode = read(path.join(ROOT, 'src', 'js', 'csp-handlers.js'));

    function loadCspHandlers(globals = {}) {
        const docListeners = new Map();
        const sandbox = {
            console,
            setTimeout,
            clearTimeout,
            URLSearchParams,
            document: {
                readyState: 'complete',
                body: null,
                getElementById: () => null,
                addEventListener: (type, fn) => {
                    if (!docListeners.has(type)) docListeners.set(type, []);
                    docListeners.get(type).push(fn);
                }
            },
            ...globals
        };
        sandbox.window = sandbox;
        vm.runInNewContext(cspCode, sandbox, { filename: 'src/js/csp-handlers.js' });

        function dispatchClick(attrs = {}) {
            const button = {
                getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
                closest: (selector) => (selector === '[data-action]' && attrs['data-action'] ? button : null)
            };
            // Simulate clicking an inner icon/span inside the button
            const childTarget = {
                closest: (selector) => button.closest(selector)
            };
            const event = {
                target: childTarget,
                stopPropagation: () => {}
            };
            for (const fn of docListeners.get('click') || []) {
                fn(event);
            }
        }

        return { dispatchClick };
    }

    // 1. All six Liked Songs and AI Daily Mix offline buttons dispatch to their handlers with expected args
    const calls = [];
    const { dispatchClick } = loadCspHandlers({
        ui: {
            toggleLikedSongsDownload: () => calls.push(['ui.toggleLikedSongsDownload']),
            cancelLikedSongsDownload: () => calls.push(['ui.cancelLikedSongsDownload']),
            retryLikedSongsDownload: () => calls.push(['ui.retryLikedSongsDownload'])
        },
        aiHome: {
            toggleMixDownload: (playlistId) => calls.push(['aiHome.toggleMixDownload', playlistId]),
            cancelMixDownload: (playlistId) => calls.push(['aiHome.cancelMixDownload', playlistId]),
            retryMixDownload: (playlistId) => calls.push(['aiHome.retryMixDownload', playlistId])
        }
    });

    dispatchClick({ 'data-action': 'ui.toggleLikedSongsDownload' });
    dispatchClick({ 'data-action': 'ui.cancelLikedSongsDownload' });
    dispatchClick({ 'data-action': 'ui.retryLikedSongsDownload' });
    dispatchClick({ 'data-action': 'aiHome.toggleMixDownload', 'data-arg': 'mix-daily-1' });
    dispatchClick({ 'data-action': 'aiHome.cancelMixDownload', 'data-arg': 'mix-daily-1' });
    dispatchClick({ 'data-action': 'aiHome.retryMixDownload', 'data-arg': 'mix-daily-1' });

    assert.deepEqual(calls, [
        ['ui.toggleLikedSongsDownload'],
        ['ui.cancelLikedSongsDownload'],
        ['ui.retryLikedSongsDownload'],
        ['aiHome.toggleMixDownload', 'mix-daily-1'],
        ['aiHome.cancelMixDownload', 'mix-daily-1'],
        ['aiHome.retryMixDownload', 'mix-daily-1']
    ]);

    // 2. Uninitialized ui / window.aiHome safely no-op without throwing
    const uninitialized = loadCspHandlers();
    assert.doesNotThrow(() => {
        uninitialized.dispatchClick({ 'data-action': 'ui.toggleLikedSongsDownload' });
        uninitialized.dispatchClick({ 'data-action': 'ui.cancelLikedSongsDownload' });
        uninitialized.dispatchClick({ 'data-action': 'ui.retryLikedSongsDownload' });
        uninitialized.dispatchClick({ 'data-action': 'aiHome.toggleMixDownload', 'data-arg': 'mix-daily-1' });
        uninitialized.dispatchClick({ 'data-action': 'aiHome.cancelMixDownload', 'data-arg': 'mix-daily-1' });
        uninitialized.dispatchClick({ 'data-action': 'aiHome.retryMixDownload', 'data-arg': 'mix-daily-1' });
        uninitialized.dispatchClick({ 'data-action': 'aiHome.toggleMixDownload' });
    });
});


