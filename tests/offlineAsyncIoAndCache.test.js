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
  const defaultProtocolHandleCalls = [];
  const partitionSessions = new Map();
  const partitionCalls = [];
  const ipcHandlers = new Map();
  const appListeners = new Map();

  function getOrCreatePartitionSession(partition) {
    if (!partitionSessions.has(partition)) {
      const handlers = new Map();
      const handleCalls = [];
      partitionSessions.set(partition, {
        handlers,
        handleCalls,
        session: {
          setUserAgent: () => {},
          webRequest: { onBeforeRequest: () => {} },
          protocol: {
            isProtocolHandled: (scheme) => handlers.has(scheme),
            handle: (scheme, handler) => {
              if (handlers.has(scheme)) {
                throw new Error(`Protocol ${scheme} already handled on ${partition}`);
              }
              handleCalls.push(scheme);
              handlers.set(scheme, handler);
            }
          }
        }
      });
    }
    return partitionSessions.get(partition);
  }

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
    session: {
      fromPartition: (partition, options) => {
        partitionCalls.push({ partition, options });
        return getOrCreatePartitionSession(partition).session;
      }
    },
    protocol: {
      registerSchemesAsPrivileged: () => {},
      isProtocolHandled: (scheme) => registeredProtocols.has(scheme),
      handle: (scheme, handler) => {
        if (registeredProtocols.has(scheme)) {
          throw new Error(`Protocol ${scheme} already handled on defaultSession`);
        }
        defaultProtocolHandleCalls.push(scheme);
        registeredProtocols.set(scheme, handler);
      }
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
      tmpUserData,
      mockElectron,
      registeredProtocols,
      defaultProtocolHandleCalls,
      partitionSessions,
      partitionCalls,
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
          fetch: async (urlStr) => ({
            ok: true,
            status: 200,
            arrayBuffer: async () => Buffer.from(`ftyp-audio-${urlStr}`).buffer
          })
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
          fetch: async () => ({
            ok: true,
            status: 200,
            arrayBuffer: async () => Buffer.alloc(4 * 1024, 0x5a).buffer
          })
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

  test('7. registerOfflineProtocol registers dtunes-media on persist:dtunes_main and defaultSession, routes requests, and is idempotent', async () => {
    const fresh = loadMainExports();
    try {
      assert.equal(fresh.MAIN_SESSION_PARTITION, 'persist:dtunes_main');

      fresh.registerOfflineProtocol();

      assert.equal(fresh.partitionCalls.length, 1);
      assert.equal(fresh.partitionCalls[0].partition, 'persist:dtunes_main');
      assert.deepEqual(fresh.partitionCalls[0].options, { cache: true });

      const mainPartition = fresh.partitionSessions.get('persist:dtunes_main');
      assert.ok(mainPartition, 'persist:dtunes_main session must be created');
      assert.ok(mainPartition.handlers.has('dtunes-media'), 'dtunes-media must be registered on persist:dtunes_main');
      assert.ok(fresh.registeredProtocols.has('dtunes-media'), 'dtunes-media must also remain registered on defaultSession');

      // Seed an encrypted track in the main offlineManager's userData directory
      const offlineDir = path.join(fresh.tmpUserData, 'offline_media');
      const offlineIndexPath = path.join(fresh.tmpUserData, 'offline_index.json');
      await fs.promises.mkdir(offlineDir, { recursive: true });
      const key = await fresh.createOfflineManager({
        offlineDir,
        offlineIndexPath,
        offlineKeyFile: path.join(fresh.tmpUserData, 'offline.key')
      }).getOfflineKey();
      const plain = Buffer.from('ftyp-partition-protocol-routing-test');
      await fs.promises.writeFile(path.join(offlineDir, 'part1.dtune'), legacyEncryptDTune1(plain, key));
      await fs.promises.writeFile(
        offlineIndexPath,
        JSON.stringify({ part1: { id: 'part1', name: 'Partition Track', file: 'part1.dtune' } }),
        'utf8'
      );

      // Route a request through the persist:dtunes_main protocol handler
      const partitionHandler = mainPartition.handlers.get('dtunes-media');
      const trackResp = await partitionHandler(makeRequest('dtunes-media://track/part1', { range: 'bytes=0-15' }));
      assert.equal(trackResp.status, 206);
      assert.equal(Buffer.compare(Buffer.from(await trackResp.arrayBuffer()), plain.subarray(0, 16)), 0);

      // Unknown track routed through persist:dtunes_main returns 404
      const missingResp = await partitionHandler(makeRequest('dtunes-media://track/unknown-id'));
      assert.equal(missingResp.status, 404);

      // Repeated invocation must not throw or re-register when isProtocolHandled returns true
      assert.doesNotThrow(() => fresh.registerOfflineProtocol());
      assert.equal(mainPartition.handleCalls.length, 1);
      assert.equal(fresh.defaultProtocolHandleCalls.length, 1);
    } finally {
      fresh.cleanup();
    }
  });

  test('cleanup main loader temp dir', () => {
    loaded.cleanup();
  });
});
