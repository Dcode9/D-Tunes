const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');

function loadMainExports() {
  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-main-load-'));
  const registeredProtocols = new Map();
  const ipcHandlers = new Map();
  const appListeners = new Map();

  const mockElectron = {
    app: {
      userAgentFallback: '',
      setName: () => {},
      setAppUserModelId: () => {},
      setAsDefaultProtocolClient: () => {},
      isDefaultProtocolClient: () => true,
      requestSingleInstanceLock: () => true,
      getPath: () => tmpUserData,
      commandLine: { appendSwitch: () => {} },
      whenReady: () => ({ then: () => {} }),
      on: (event, cb) => {
        if (!appListeners.has(event)) appListeners.set(event, []);
        appListeners.get(event).push(cb);
      },
      quit: () => {}
    },
    BrowserWindow: class {},
    ipcMain: {
      on: () => {},
      handle: (channel, handler) => ipcHandlers.set(channel, handler)
    },
    shell: { openExternal: async () => {} },
    globalShortcut: { unregisterAll: () => {} },
    Menu: { setApplicationMenu: () => {} },
    session: { fromPartition: () => ({}) },
    protocol: {
      registerSchemesAsPrivileged: () => {},
      handle: (scheme, handler) => registeredProtocols.set(scheme, handler)
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => b.toString('utf8')
    },
    nativeImage: { createFromPath: () => ({}) },
    net: {
      isOnline: () => true,
      fetch: async () => { throw new Error('net.fetch not stubbed'); }
    }
  };

  const mainPath = path.resolve(__dirname, '..', 'main.js');
  delete require.cache[mainPath];

  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const exports = require(mainPath);
    return {
      ...exports,
      mockElectron,
      registeredProtocols,
      ipcHandlers,
      appListeners,
      cleanup: () => fs.rmSync(tmpUserData, { recursive: true, force: true })
    };
  } finally {
    Module._load = origLoad;
  }
}

function createTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-offline-test-'));
  return {
    dir,
    offlineDir: path.join(dir, 'offline_media'),
    offlineIndexPath: path.join(dir, 'offline_index.json'),
    offlineKeyFile: path.join(dir, 'offline.key'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

function legacyEncryptDTune1(plain, key) {
  const magic = Buffer.from('DTUNE1');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([magic, iv, cipher.getAuthTag(), enc]);
}

function makeRequest(urlStr, headers = {}) {
  const lower = new Map();
  for (const [k, v] of Object.entries(headers)) lower.set(k.toLowerCase(), v);
  return {
    url: urlStr,
    headers: {
      get: (name) => lower.get(String(name).toLowerCase()) ?? null
    }
  };
}

describe('Async Offline I/O, In-Memory Index Cache, and Bounded Track LRU Cache', () => {
  const loaded = loadMainExports();

  test('1. Single-flight index loading reads offline_index.json only once across concurrent callers', async () => {
    const env = createTempEnv();
    try {
      await fs.promises.writeFile(
        env.offlineIndexPath,
        JSON.stringify({ t1: { id: 't1', name: 'Track 1', file: 't1.dtune' } }),
        'utf8'
      );

      let indexReads = 0;
      const wrappedFs = {
        ...fs,
        promises: {
          ...fs.promises,
          readFile: async (p, ...rest) => {
            if (p === env.offlineIndexPath) {
              indexReads++;
              await new Promise((r) => setTimeout(r, 15));
            }
            return fs.promises.readFile(p, ...rest);
          }
        }
      };

      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        fs: wrappedFs
      });

      const results = await Promise.all([
        mgr.readOfflineIndex(),
        mgr.readOfflineIndex(),
        mgr.readOfflineIndex(),
        mgr.readOfflineIndex(),
        mgr.readOfflineIndex()
      ]);

      assert.equal(indexReads, 1, 'concurrent cold reads must deduplicate into 1 disk read');
      for (const r of results) {
        assert.equal(r.t1.name, 'Track 1');
      }

      // Subsequent reads hit memory cache with zero additional disk reads
      await mgr.readOfflineIndex();
      await mgr.readOfflineIndex();
      assert.equal(indexReads, 1, 'cached reads must not re-read offline_index.json');
    } finally {
      env.cleanup();
    }
  });

  test('2. Serialized atomic index updates via temp-file rename prevent corruption under concurrent writes', async () => {
    const env = createTempEnv();
    try {
      let renameCount = 0;
      const wrappedFs = {
        ...fs,
        promises: {
          ...fs.promises,
          rename: async (src, dest) => {
            if (dest === env.offlineIndexPath) {
              assert.match(src, /\.tmp$/, 'index writes must rename from a .tmp file');
              renameCount++;
            }
            return fs.promises.rename(src, dest);
          }
        }
      };

      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        fs: wrappedFs,
        net: {
          fetch: async (urlStr) => {
            const payload = Buffer.concat([
              Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
              Buffer.from(`audio-${urlStr}`)
            ]);
            return {
              ok: true,
              status: 200,
              headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'audio/mp4' : null) },
              arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)
            };
          }
        }
      });

      // Fire 8 concurrent downloads
      const downloads = Array.from({ length: 8 }, (_, i) =>
        mgr.handleDownloadTrack({
          id: `track-${i}`,
          name: `Song ${i}`,
          url: `https://example.com/audio-${i}.mp4`
        })
      );
      const outcomes = await Promise.all(downloads);
      assert.ok(outcomes.every((o) => o.success), 'all concurrent downloads should succeed');
      assert.equal(renameCount, 8, 'each serialized index mutation must atomically rename into place');

      // Verify on-disk JSON is valid and contains all 8 entries
      const onDisk = JSON.parse(await fs.promises.readFile(env.offlineIndexPath, 'utf8'));
      assert.equal(Object.keys(onDisk).length, 8);
      for (let i = 0; i < 8; i++) {
        assert.equal(onDisk[`track-${i}`].name, `Song ${i}`);
      }

      // No stray .tmp files left behind
      const filesInDir = await fs.promises.readdir(env.dir);
      assert.equal(filesInDir.filter((f) => f.endsWith('.tmp')).length, 0);
    } finally {
      env.cleanup();
    }
  });

  test('3. Async getOfflineKey matches legacy pbkdf2Sync key and deduplicates concurrent cold derivations', async () => {
    const env = createTempEnv();
    try {
      let execCalls = 0;
      const fakeExecFile = (_cmd, _args, _opts, cb) => {
        execCalls++;
        setTimeout(() => cb(null, '    MachineGuid    REG_SZ    11111111-2222-3333-4444-555555555555\r\n'), 10);
      };

      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        platform: 'win32',
        execFile: fakeExecFile
      });

      const [k1, k2, k3] = await Promise.all([
        mgr.getOfflineKey(),
        mgr.getOfflineKey(),
        mgr.getOfflineKey()
      ]);

      assert.equal(execCalls, 1, 'concurrent cold getOfflineKey calls must share a single derivation');
      assert.equal(k1.length, 32);
      assert.equal(Buffer.compare(k1, k2), 0);
      assert.equal(Buffer.compare(k1, k3), 0);

      // Verify exact equivalence with legacy pbkdf2Sync derivation
      const username = process.env.USERNAME || process.env.USER || 'dtunes_user';
      const expectedIdentity = `11111111-2222-3333-4444-555555555555:${username}`;
      const legacyKey = crypto.pbkdf2Sync(expectedIdentity, loaded.OFFLINE_MASTER_SALT, 100000, 32, 'sha256');
      assert.equal(Buffer.compare(k1, legacyKey), 0, 'async derived key must be byte-identical to legacy pbkdf2Sync key');
    } finally {
      env.cleanup();
    }
  });

  test('4. RFC 7233 byte-range slicing matches legacy DTUNE1 files and deduplicates concurrent range decrypts', async () => {
    const env = createTempEnv();
    try {
      await fs.promises.mkdir(env.offlineDir, { recursive: true });

      let dtuneReads = 0;
      const wrappedFs = {
        ...fs,
        promises: {
          ...fs.promises,
          readFile: async (p, ...rest) => {
            if (String(p).endsWith('.dtune')) {
              dtuneReads++;
              await new Promise((r) => setTimeout(r, 15));
            }
            return fs.promises.readFile(p, ...rest);
          }
        }
      };

      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        fs: wrappedFs
      });

      // Build an MP4-like payload (ftyp header) encrypted with legacy DTUNE1 format
      const plain = Buffer.alloc(65536);
      plain.write('ftyp', 4, 'binary');
      for (let i = 12; i < plain.length; i++) plain[i] = (i * 13 + 7) & 0xff;

      const key = await mgr.getOfflineKey();
      const dtunePayload = legacyEncryptDTune1(plain, key);
      await fs.promises.writeFile(path.join(env.offlineDir, 'legacy1.dtune'), dtunePayload);
      await fs.promises.writeFile(
        env.offlineIndexPath,
        JSON.stringify({ legacy1: { id: 'legacy1', name: 'Legacy', file: 'legacy1.dtune' } }),
        'utf8'
      );

      // Fire 5 concurrent range requests on the same cold track
      const ranges = [
        [0, 1023],
        [1024, 4095],
        [4096, 8191],
        [10000, 19999],
        [60000, 65535]
      ];
      const responses = await Promise.all(
        ranges.map(([s, e]) =>
          mgr.handleProtocolRequest(makeRequest('dtunes-media://track/legacy1', { range: `bytes=${s}-${e}` }))
        )
      );

      assert.equal(dtuneReads, 1, 'concurrent range requests for the same track must share 1 disk read and decrypt');

      for (let i = 0; i < ranges.length; i++) {
        const [s, e] = ranges[i];
        const resp = responses[i];
        assert.equal(resp.status, 206);
        assert.equal(resp.headers.get('content-type'), 'audio/mp4');
        assert.equal(resp.headers.get('accept-ranges'), 'bytes');
        assert.equal(resp.headers.get('cache-control'), 'no-store');
        assert.equal(resp.headers.get('access-control-allow-origin'), '*');
        assert.equal(resp.headers.get('content-range'), `bytes ${s}-${e}/${plain.length}`);
        assert.equal(resp.headers.get('content-length'), String(e - s + 1));

        const body = Buffer.from(await resp.arrayBuffer());
        assert.equal(Buffer.compare(body, plain.subarray(s, e + 1)), 0);
      }

      // Full 200 OK request served from cache with zero additional disk reads
      const fullResp = await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/legacy1'));
      assert.equal(fullResp.status, 200);
      assert.equal(fullResp.headers.get('content-length'), String(plain.length));
      assert.equal(Buffer.compare(Buffer.from(await fullResp.arrayBuffer()), plain), 0);
      assert.equal(dtuneReads, 1);

      // 404 for unknown track
      const notFound = await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/does-not-exist'));
      assert.equal(notFound.status, 404);
    } finally {
      env.cleanup();
    }
  });

  test('5. LRU byte-budget eviction, oversized bypass, and buffer zeroing on overflow, delete, re-download, and quit', async () => {
    const env = createTempEnv();
    try {
      await fs.promises.mkdir(env.offlineDir, { recursive: true });

      // Configure tight budget: 10 KB max bytes, max 3 items
      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        maxCacheBytes: 10 * 1024,
        maxCacheItems: 3,
        net: {
          fetch: async () => {
            const payload = Buffer.alloc(4 * 1024, 0x5a);
            payload.write('ftyp', 4, 'binary');
            return {
              ok: true,
              status: 200,
              headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'audio/mp4' : null) },
              arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)
            };
          }
        }
      });

      const key = await mgr.getOfflineKey();
      const index = {};
      for (const [id, size, fillByte] of [
        ['t1', 4 * 1024, 0x11],
        ['t2', 4 * 1024, 0x22],
        ['t3', 4 * 1024, 0x33],
        ['huge', 12 * 1024, 0x44]
      ]) {
        const plain = Buffer.alloc(size, fillByte);
        await fs.promises.writeFile(path.join(env.offlineDir, `${id}.dtune`), legacyEncryptDTune1(plain, key));
        index[id] = { id, name: id, file: `${id}.dtune` };
      }
      await fs.promises.writeFile(env.offlineIndexPath, JSON.stringify(index), 'utf8');

      // Load t1 (4 KB) and t2 (4 KB) -> total 8 KB <= 10 KB
      await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/t1', { range: 'bytes=0-15' }));
      await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/t2', { range: 'bytes=0-15' }));
      assert.equal(mgr.getCacheStats().items, 2);
      assert.equal(mgr.getCacheStats().bytes, 8 * 1024);

      const t1BufRef = mgr._internals.decryptedTrackCache.get('t1').buffer;
      assert.equal(t1BufRef[0], 0x11);

      // Load t3 (4 KB) -> exceeds 10 KB, so LRU (t1) must be evicted and zeroed!
      await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/t3', { range: 'bytes=0-15' }));
      assert.equal(mgr.getCacheStats().items, 2);
      assert.equal(mgr.getCacheStats().bytes, 8 * 1024);
      assert.deepEqual(mgr.getCacheStats().keys, ['t2', 't3']);
      assert.ok(t1BufRef.every((b) => b === 0), 'evicted buffer must be zeroed with buf.fill(0)');

      // Oversized track (12 KB > 10 KB budget) must bypass cache without evicting existing tracks
      const hugeResp = await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/huge', { range: 'bytes=0-15' }));
      assert.equal(hugeResp.status, 206);
      assert.equal(Buffer.from(await hugeResp.arrayBuffer())[0], 0x44);
      assert.deepEqual(mgr.getCacheStats().keys, ['t2', 't3'], 'oversized track must bypass cache');
      assert.ok(mgr.getCacheStats().bytes <= 10 * 1024, 'cache must never exceed configured byte budget');

      // Delete t2 -> evicted and zeroed
      const t2BufRef = mgr._internals.decryptedTrackCache.get('t2').buffer;
      const delRes = await mgr.handleDeleteTrack('t2');
      assert.equal(delRes.success, true);
      assert.deepEqual(mgr.getCacheStats().keys, ['t3']);
      assert.ok(t2BufRef.every((b) => b === 0), 'deleted track buffer must be zeroed');

      // Re-download t3 -> evicted and zeroed
      const t3BufRef = mgr._internals.decryptedTrackCache.get('t3').buffer;
      const redlRes = await mgr.handleDownloadTrack({ id: 't3', name: 't3-new', url: 'https://example.com/t3.mp4' });
      assert.equal(redlRes.success, true);
      assert.equal(mgr.getCacheStats().items, 0);
      assert.ok(t3BufRef.every((b) => b === 0), 're-downloaded track buffer must be zeroed');

      // Load t3 again, then simulate app will-quit via clearDecryptedTrackCache()
      await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/t3', { range: 'bytes=0-15' }));
      const t3NewRef = mgr._internals.decryptedTrackCache.get('t3').buffer;
      assert.equal(t3NewRef[0], 0x5a);
      mgr.clearDecryptedTrackCache();
      assert.equal(mgr.getCacheStats().items, 0);
      assert.equal(mgr.getCacheStats().bytes, 0);
      assert.ok(t3NewRef.every((b) => b === 0), 'clearDecryptedTrackCache on will-quit must zero all buffers');
    } finally {
      env.cleanup();
    }
  });

  test('6. Regression: registerOfflineProtocol never invokes fs.readFileSync or fs.existsSync on dtunes-media:// requests', async () => {
    const env = createTempEnv();
    try {
      await fs.promises.mkdir(env.offlineDir, { recursive: true });
      const fallbackIconPath = path.join(env.dir, 'fallback.png');
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
      await fs.promises.writeFile(fallbackIconPath, pngBytes);
      await fs.promises.writeFile(path.join(env.offlineDir, 'art1.art'), jpegBytes);

      const syncCalls = [];
      const guardedFs = {
        ...fs,
        readFileSync: (...args) => {
          syncCalls.push({ fn: 'readFileSync', path: args[0] });
          throw new Error(`Unexpected fs.readFileSync(${args[0]})`);
        },
        existsSync: (...args) => {
          syncCalls.push({ fn: 'existsSync', path: args[0] });
          throw new Error(`Unexpected fs.existsSync(${args[0]})`);
        },
        promises: fs.promises
      };

      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        fallbackCandidates: [fallbackIconPath],
        fs: guardedFs
      });

      const key = await mgr.getOfflineKey();
      const plain = Buffer.from('ID3-regression-track-payload');
      await fs.promises.writeFile(path.join(env.offlineDir, 'art1.dtune'), legacyEncryptDTune1(plain, key));
      await fs.promises.writeFile(
        env.offlineIndexPath,
        JSON.stringify({
          art1: { id: 'art1', name: 'Art Track', file: 'art1.dtune', artFile: 'art1.art' },
          noart: { id: 'noart', name: 'No Art', file: 'art1.dtune' }
        }),
        'utf8'
      );

      // Exercise track range, track full, art hit, and art fallback (twice to verify fallback caching)
      const r1 = await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/art1', { range: 'bytes=0-9' }));
      assert.equal(r1.status, 206);
      const r2 = await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/art1'));
      assert.equal(r2.status, 200);
      const r3 = await mgr.handleProtocolRequest(makeRequest('dtunes-media://art/art1'));
      assert.equal(r3.status, 200);
      assert.equal(r3.headers.get('content-type'), 'image/jpeg');
      const r4 = await mgr.handleProtocolRequest(makeRequest('dtunes-media://art/noart'));
      assert.equal(r4.status, 200);
      assert.equal(r4.headers.get('content-type'), 'image/png');
      const r5 = await mgr.handleProtocolRequest(makeRequest('dtunes-media://art/noart'));
      assert.equal(r5.status, 200);

      assert.equal(syncCalls.length, 0, `Protocol handler must not call sync fs methods, saw: ${JSON.stringify(syncCalls)}`);
    } finally {
      env.cleanup();
    }
  });

  test('11. Electron offline lyrics sidecar lifecycle: download writes .lyrics.json, IPC handlers read/backfill, delete removes file', async () => {
    assert.equal(typeof loaded.ipcHandlers.get('offline-get-lyrics'), 'function', 'offline-get-lyrics IPC handler must be registered');
    assert.equal(typeof loaded.ipcHandlers.get('offline-save-lyrics'), 'function', 'offline-save-lyrics IPC handler must be registered');

    const env = createTempEnv();
    try {
      const audioPayload = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
        Buffer.from('AAC-AUDIO-STREAM-DATA')
      ]);
      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        net: {
          fetch: async () => ({
            ok: true,
            status: 200,
            arrayBuffer: async () => audioPayload.buffer.slice(audioPayload.byteOffset, audioPayload.byteOffset + audioPayload.byteLength)
          })
        }
      });

      const lyricsPayload = {
        track: 'Midnight City',
        artist: 'M83',
        syncedLyrics: '[00:10.00] Waiting in a car',
        plainLyrics: 'Waiting in a car',
        instrumental: false,
        parsedLines: [{ time: 10, text: 'Waiting in a car' }]
      };

      const dl = await mgr.handleDownloadTrack({
        id: 'trk-lyrics-1',
        name: 'Midnight City',
        artist: 'M83',
        url: 'https://aac.saavncdn.com/m83.mp4',
        lyrics: lyricsPayload
      });
      assert.equal(dl.success, true);

      const index = await mgr.handleProtocolRequest ? await mgr.readOfflineIndex() : {};
      assert.equal(index['trk-lyrics-1'].lyricsFile, 'trk-lyrics-1.lyrics.json');
      const sidecarPath = path.join(env.offlineDir, 'trk-lyrics-1.lyrics.json');
      assert.equal(fs.existsSync(sidecarPath), true, '.lyrics.json sidecar must exist on disk');

      const readBack = await mgr.handleGetOfflineLyrics('trk-lyrics-1');
      assert.equal(readBack.syncedLyrics, '[00:10.00] Waiting in a car');
      assert.deepEqual(readBack.parsedLines, [{ time: 10, text: 'Waiting in a car' }]);

      // Download a track without lyrics, then backfill via handleSaveOfflineLyrics
      const dl2 = await mgr.handleDownloadTrack({
        id: 'trk-lyrics-2',
        name: 'Outro',
        artist: 'M83',
        url: 'https://aac.saavncdn.com/outro.mp4'
      });
      assert.equal(dl2.success, true);
      assert.equal(await mgr.handleGetOfflineLyrics('trk-lyrics-2'), null);

      const backfill = await mgr.handleSaveOfflineLyrics('trk-lyrics-2', {
        track: 'Outro',
        artist: 'M83',
        plainLyrics: 'I am the king of my own land',
        instrumental: false
      });
      assert.equal(backfill.success, true);
      const readBack2 = await mgr.handleGetOfflineLyrics('trk-lyrics-2');
      assert.equal(readBack2.plainLyrics, 'I am the king of my own land');

      // Deleting track cleans up .lyrics.json sidecar
      const del = await mgr.handleDeleteTrack('trk-lyrics-1');
      assert.equal(del.success, true);
      assert.equal(fs.existsSync(sidecarPath), false, 'handleDeleteTrack must remove .lyrics.json sidecar');
      assert.equal(await mgr.handleGetOfflineLyrics('trk-lyrics-1'), null);
    } finally {
      env.cleanup();
    }
  });

  test('12. handleDownloadTrack rejects HTML/JSON, truncated Content-Length, unrecognized bytes, and timeouts without updating offline_index.json', async () => {
    const env = createTempEnv();
    try {
      const validMp4 = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
        Buffer.alloc(64, 0x33)
      ]);
      const toAB = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      const makeHeaders = (obj) => ({
        get: (k) => {
          const lower = String(k).toLowerCase();
          for (const [hk, hv] of Object.entries(obj)) {
            if (hk.toLowerCase() === lower) return hv;
          }
          return null;
        }
      });

      const responses = {
        'https://cdn.example.com/html.mp4': async () => ({
          ok: true,
          status: 200,
          headers: makeHeaders({ 'content-type': 'text/html; charset=utf-8' }),
          arrayBuffer: async () => toAB(Buffer.from('<html><body>403 Forbidden</body></html>'))
        }),
        'https://cdn.example.com/json.mp4': async () => ({
          ok: true,
          status: 200,
          headers: makeHeaders({ 'content-type': 'application/json' }),
          arrayBuffer: async () => toAB(Buffer.from('{"error":"expired"}'))
        }),
        'https://cdn.example.com/truncated.mp4': async () => ({
          ok: true,
          status: 200,
          headers: makeHeaders({ 'content-type': 'audio/mp4', 'content-length': String(validMp4.length + 500) }),
          arrayBuffer: async () => toAB(validMp4)
        }),
        'https://cdn.example.com/garbage.mp4': async () => ({
          ok: true,
          status: 200,
          headers: makeHeaders({ 'content-type': 'application/octet-stream' }),
          arrayBuffer: async () => toAB(Buffer.from('NOT-AN-AUDIO-CONTAINER-PAYLOAD'))
        }),
        'https://cdn.example.com/hang.mp4': (_url, opts) => new Promise((_resolve, reject) => {
          if (opts && opts.signal) {
            opts.signal.addEventListener('abort', () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            }, { once: true });
          }
        })
      };

      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        audioFetchTimeoutMs: 40,
        net: {
          fetch: (urlStr, opts) => responses[urlStr](urlStr, opts)
        }
      });

      const rHtml = await mgr.handleDownloadTrack({ id: 'bad-html', name: 'HTML', url: 'https://cdn.example.com/html.mp4' });
      assert.equal(rHtml.success, false);
      assert.equal(rHtml.reason, 'invalid-content-type');

      const rJson = await mgr.handleDownloadTrack({ id: 'bad-json', name: 'JSON', url: 'https://cdn.example.com/json.mp4' });
      assert.equal(rJson.success, false);
      assert.equal(rJson.reason, 'invalid-content-type');

      const rTrunc = await mgr.handleDownloadTrack({ id: 'bad-trunc', name: 'Truncated', url: 'https://cdn.example.com/truncated.mp4' });
      assert.equal(rTrunc.success, false);
      assert.equal(rTrunc.reason, 'truncated-body');

      const rGarbage = await mgr.handleDownloadTrack({ id: 'bad-garbage', name: 'Garbage', url: 'https://cdn.example.com/garbage.mp4' });
      assert.equal(rGarbage.success, false);
      assert.equal(rGarbage.reason, 'invalid-audio-data');

      const rTimeout = await mgr.handleDownloadTrack({ id: 'bad-timeout', name: 'Timeout', url: 'https://cdn.example.com/hang.mp4' });
      assert.equal(rTimeout.success, false);
      assert.equal(rTimeout.reason, 'timeout');

      assert.equal(fs.existsSync(env.offlineIndexPath), false, 'Rejected downloads must not create or update offline_index.json');
    } finally {
      env.cleanup();
    }
  });

  test('13. handleDownloadTrack stitches multi-part HTTP 206 responses and rejects mismatched Content-Range', async () => {
    const env = createTempEnv();
    try {
      const fullAudio = Buffer.alloc(120);
      fullAudio.write('\x00\x00\x00\x20ftypM4A ', 0, 'binary');
      for (let i = 12; i < fullAudio.length; i++) fullAudio[i] = (i * 7 + 3) & 0xff;
      const toAB = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      const makeHeaders = (obj) => ({
        get: (k) => {
          const lower = String(k).toLowerCase();
          for (const [hk, hv] of Object.entries(obj)) {
            if (hk.toLowerCase() === lower) return hv;
          }
          return null;
        }
      });

      const seenHeaders = [];
      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        net: {
          fetch: async (urlStr, opts = {}) => {
            seenHeaders.push(opts.headers || {});
            if (urlStr.includes('mismatch')) {
              if (!opts.headers?.Range) {
                return {
                  ok: true,
                  status: 206,
                  headers: makeHeaders({ 'content-type': 'audio/mp4', 'content-range': 'bytes 0-39/120', 'etag': '"e1"' }),
                  arrayBuffer: async () => toAB(fullAudio.subarray(0, 40))
                };
              }
              return {
                ok: true,
                status: 206,
                headers: makeHeaders({ 'content-type': 'audio/mp4', 'content-range': 'bytes 50-119/120' }),
                arrayBuffer: async () => toAB(fullAudio.subarray(50, 120))
              };
            }

            const range = opts.headers?.Range || '';
            if (!range) {
              return {
                ok: true,
                status: 206,
                headers: makeHeaders({ 'content-type': 'audio/mp4', 'content-range': 'bytes 0-39/120', 'etag': '"abc123"' }),
                arrayBuffer: async () => toAB(fullAudio.subarray(0, 40))
              };
            }
            if (range === 'bytes=40-') {
              return {
                ok: true,
                status: 206,
                headers: makeHeaders({ 'content-type': 'audio/mp4', 'content-range': 'bytes 40-79/120' }),
                arrayBuffer: async () => toAB(fullAudio.subarray(40, 80))
              };
            }
            return {
              ok: true,
              status: 206,
              headers: makeHeaders({ 'content-type': 'audio/mp4', 'content-range': 'bytes 80-119/120' }),
              arrayBuffer: async () => toAB(fullAudio.subarray(80, 120))
            };
          }
        }
      });

      const okRes = await mgr.handleDownloadTrack({ id: 'stitch-1', name: 'Stitched', url: 'https://cdn.example.com/stitch.mp4' });
      assert.equal(okRes.success, true);
      assert.equal(okRes.size, fullAudio.length);
      assert.equal(seenHeaders[1].Range, 'bytes=40-');
      assert.equal(seenHeaders[1]['If-Range'], '"abc123"');
      assert.equal(seenHeaders[2].Range, 'bytes=80-');
      assert.equal(seenHeaders[2]['If-Range'], '"abc123"');

      // Decrypt and verify byte-exact stitched buffer
      const protoResp = await mgr.handleProtocolRequest(makeRequest('dtunes-media://track/stitch-1'));
      assert.equal(protoResp.status, 200);
      const served = Buffer.from(await protoResp.arrayBuffer());
      assert.equal(Buffer.compare(served, fullAudio), 0, 'Stitched HTTP 206 buffer must match full audio byte-for-byte');

      // Mismatched Content-Range must fail without indexing
      const badRes = await mgr.handleDownloadTrack({ id: 'stitch-bad', name: 'Bad Range', url: 'https://cdn.example.com/mismatch.mp4' });
      assert.equal(badRes.success, false);
      assert.equal(badRes.reason, 'invalid-content-range');
      const idx = await mgr.readOfflineIndex();
      assert.equal(idx['stitch-bad'], undefined);
    } finally {
      env.cleanup();
    }
  });

  test('14. handleDownloadTrack writes .dtune atomically via .tmp + rename and cleans up .tmp on write failure', async () => {
    const env = createTempEnv();
    try {
      const validMp4 = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
        Buffer.alloc(32, 0x77)
      ]);
      const toAB = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

      const renamedFiles = [];
      let failRename = false;
      const wrappedFs = {
        ...fs,
        promises: {
          ...fs.promises,
          rename: async (src, dest) => {
            renamedFiles.push({ src, dest });
            if (failRename && String(dest).endsWith('.dtune')) {
              throw new Error('Simulated disk rename failure');
            }
            return fs.promises.rename(src, dest);
          }
        }
      };

      const mgr = loaded.createOfflineManager({
        offlineDir: env.offlineDir,
        offlineIndexPath: env.offlineIndexPath,
        offlineKeyFile: env.offlineKeyFile,
        fs: wrappedFs,
        net: {
          fetch: async () => ({
            ok: true,
            status: 200,
            headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'audio/mp4' : null) },
            arrayBuffer: async () => toAB(validMp4)
          })
        }
      });

      const ok = await mgr.handleDownloadTrack({ id: 'atomic-ok', name: 'Atomic OK', url: 'https://cdn.example.com/ok.mp4' });
      assert.equal(ok.success, true);
      assert.ok(
        renamedFiles.some((r) => String(r.src).endsWith('.tmp') && String(r.dest).endsWith('atomic-ok.dtune')),
        '.dtune file must be written via .tmp + rename'
      );

      failRename = true;
      const fail = await mgr.handleDownloadTrack({ id: 'atomic-fail', name: 'Atomic Fail', url: 'https://cdn.example.com/fail.mp4' });
      assert.equal(fail.success, false);
      const files = await fs.promises.readdir(env.offlineDir);
      assert.equal(files.some((f) => f.includes('atomic-fail')), false, 'Failed atomic write must leave no partial .dtune or .tmp file');
    } finally {
      env.cleanup();
    }
  });

  test('15. desktop.js refreshes expired URL once on HTTP 403/404 and supports stream-proxy fallback', async () => {
    const vm = require('node:vm');
    const desktopSrc = fs.readFileSync(path.resolve(__dirname, '..', 'src/js/desktop.js'), 'utf8');

    const downloadCalls = [];
    const getSongCalls = [];
    let registeredProvider = null;

    const sandbox = {
      URL,
      console: { log() {}, warn() {}, error() {} },
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
      clearInterval: () => {},
      CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
      navigator: { onLine: true, userAgent: 'Electron' },
      location: { protocol: 'https:', origin: 'https://tunes.d-verse.in' },
      document: {
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } }
      },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      electronAPI: {
        isDesktopApp: true,
        listOfflineTracks: async () => [],
        downloadTrack: async (payload) => {
          downloadCalls.push(payload.url);
          if (payload.url.includes('expired-403.mp4')) {
            return { success: false, status: 403, reason: 'http-error', error: 'HTTP 403' };
          }
          if (payload.url.includes('direct-fail-proxy-ok.mp4') && !payload.url.includes('/api/catalog/stream-proxy')) {
            return { success: false, status: 502, reason: 'http-error', error: 'HTTP 502' };
          }
          return { success: true, id: payload.id, name: payload.name, size: 1024 };
        },
        deleteOfflineTrack: async () => ({ success: true }),
        onSystemVolumeChanged: () => {},
        onNetworkStatusChanged: () => {},
        checkNetwork: async () => true
      },
      offlineMedia: {
        isPlatformSupported: () => true,
        isAvailable: () => false,
        registerProvider: (name, provider) => { if (name === 'electron-native') registeredProvider = provider; },
        notifyChange: () => {}
      },
      jiosaavnAPI: {
        getSong: async (id, opts) => {
          getSongCalls.push({ id, opts });
          return { id, url: 'https://aac.saavncdn.com/refreshed-desktop.mp4' };
        },
        getStreamProxyUrl: (u) => `https://tunes.d-verse.in/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`
      },
      ui: { showToast: () => {} },
      addEventListener: () => {},
      dispatchEvent: () => {}
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(desktopSrc, ctx, { filename: 'src/js/desktop.js' });

    assert.ok(registeredProvider, 'electron-native provider must be registered');

    // Case 1: HTTP 403 triggers single getSong(id, { refresh: true }) and retries native download
    const res403 = await registeredProvider.download({
      id: 'desk-403',
      name: 'Expired Desktop Track',
      url: 'https://aac.saavncdn.com/expired-403.mp4'
    });
    assert.equal(res403.success, true);
    assert.equal(getSongCalls.length, 1);
    assert.equal(getSongCalls[0].id, 'desk-403');
    assert.equal(getSongCalls[0].opts.refresh, true);
    assert.deepEqual(downloadCalls.slice(0, 2), [
      'https://aac.saavncdn.com/expired-403.mp4',
      'https://aac.saavncdn.com/refreshed-desktop.mp4'
    ]);

    // Case 2: Direct CDN 502 falls back to stream-proxy
    downloadCalls.length = 0;
    const resProxy = await registeredProvider.download({
      id: 'desk-proxy',
      name: 'Proxy Desktop Track',
      url: 'https://aac.saavncdn.com/direct-fail-proxy-ok.mp4'
    });
    assert.equal(resProxy.success, true);
    assert.equal(downloadCalls.length, 2);
    assert.ok(downloadCalls[1].includes('/api/catalog/stream-proxy?url='), 'Must retry via stream-proxy when direct CDN fails');
  });

  test('16. offline-media.js downloadCollection times out a hung track without blocking remaining tracks', async () => {
    const vm = require('node:vm');
    const offlineMediaSrc = fs.readFileSync(path.resolve(__dirname, '..', 'src/js/offline-media.js'), 'utf8');

    const downloaded = new Set();
    const sandbox = {
      console: { log() {}, warn() {}, error() {} },
      setTimeout,
      clearTimeout,
      navigator: { onLine: true, userAgent: 'Windows Electron' },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      electronAPI: { isDesktopApp: true },
      isDTunesDesktop: true,
      addEventListener: () => {},
      dispatchEvent: () => {}
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(offlineMediaSrc, ctx, { filename: 'src/js/offline-media.js' });

    sandbox.offlineMedia.registerProvider('mock-desktop', {
      priority: 100,
      supported: () => true,
      canDownload: () => true,
      isAvailable: (id) => downloaded.has(String(id)),
      download: async (song) => {
        if (song.id === 'hung-track') {
          return new Promise(() => {}); // Never settles
        }
        downloaded.add(String(song.id));
        return { success: true, id: song.id };
      }
    });

    const result = await sandbox.offlineMedia.collectionOffline.pinAndDownload('playlist:test-timeout', {
      type: 'playlist',
      name: 'Timeout Test',
      trackTimeoutMs: 40,
      songs: [
        { id: 'hung-track', name: 'Hung' },
        { id: 'fast-1', name: 'Fast 1' },
        { id: 'fast-2', name: 'Fast 2' }
      ]
    });

    assert.equal(result.status, 'partial');
    assert.equal(result.completed, 2, 'Non-hung tracks must complete');
    assert.equal(result.failed, 1, 'Hung track must fail after per-track timeout');
    assert.equal(downloaded.has('fast-1'), true);
    assert.equal(downloaded.has('fast-2'), true);
  });

  test('cleanup main loader temp dir', () => {
    loaded.cleanup();
  });
});
