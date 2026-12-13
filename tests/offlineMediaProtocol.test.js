const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  OFFLINE_MAGIC,
  OFFLINE_HEADER_BYTES,
  encryptOfflineBuffer,
  decryptOfflineBuffer,
  parseByteRange,
  createDecryptedTrackCache,
  writeJsonAtomic,
  createSerialQueue
} = require('../lib/offlineMedia');

describe('Offline Media Protocol Helpers (lib/offlineMedia.js)', () => {
  describe('parseByteRange (RFC 9110)', () => {
    test('parses standard closed byte ranges and clamps end past EOF', () => {
      assert.deepEqual(parseByteRange('bytes=0-99', 1000), {
        status: 'ok',
        start: 0,
        end: 99,
        contentRange: 'bytes 0-99/1000'
      });

      assert.deepEqual(parseByteRange('bytes=5-5', 10), {
        status: 'ok',
        start: 5,
        end: 5,
        contentRange: 'bytes 5-5/10'
      });

      assert.deepEqual(parseByteRange('bytes=90-500', 100), {
        status: 'ok',
        start: 90,
        end: 99,
        contentRange: 'bytes 90-99/100'
      });
    });

    test('parses open-ended byte ranges (bytes=N-)', () => {
      assert.deepEqual(parseByteRange('bytes=0-', 100), {
        status: 'ok',
        start: 0,
        end: 99,
        contentRange: 'bytes 0-99/100'
      });

      assert.deepEqual(parseByteRange('bytes=99-', 100), {
        status: 'ok',
        start: 99,
        end: 99,
        contentRange: 'bytes 99-99/100'
      });
    });

    test('parses suffix byte ranges (bytes=-N) and clamps to start 0 when suffix exceeds total', () => {
      assert.deepEqual(parseByteRange('bytes=-10', 100), {
        status: 'ok',
        start: 90,
        end: 99,
        contentRange: 'bytes 90-99/100'
      });

      assert.deepEqual(parseByteRange('bytes=-1', 100), {
        status: 'ok',
        start: 99,
        end: 99,
        contentRange: 'bytes 99-99/100'
      });

      assert.deepEqual(parseByteRange('bytes=-500', 100), {
        status: 'ok',
        start: 0,
        end: 99,
        contentRange: 'bytes 0-99/100'
      });
    });

    test('returns unsatisfiable for start >= total, start > end, bytes=-0, and total === 0', () => {
      assert.deepEqual(parseByteRange('bytes=100-', 100), {
        status: 'unsatisfiable',
        contentRange: 'bytes */100'
      });

      assert.deepEqual(parseByteRange('bytes=150-200', 100), {
        status: 'unsatisfiable',
        contentRange: 'bytes */100'
      });

      assert.deepEqual(parseByteRange('bytes=50-20', 100), {
        status: 'unsatisfiable',
        contentRange: 'bytes */100'
      });

      assert.deepEqual(parseByteRange('bytes=-0', 100), {
        status: 'unsatisfiable',
        contentRange: 'bytes */100'
      });

      assert.deepEqual(parseByteRange('bytes=0-0', 0), {
        status: 'unsatisfiable',
        contentRange: 'bytes */0'
      });

      assert.deepEqual(parseByteRange('bytes=-10', 0), {
        status: 'unsatisfiable',
        contentRange: 'bytes */0'
      });
    });

    test('ignores missing, malformed, non-byte, and multi-range headers so caller serves HTTP 200', () => {
      assert.deepEqual(parseByteRange(null, 100), { status: 'none' });
      assert.deepEqual(parseByteRange('', 100), { status: 'none' });
      assert.deepEqual(parseByteRange('   ', 100), { status: 'none' });

      assert.deepEqual(parseByteRange('bytes=0-10, 20-30', 100), { status: 'ignore' });
      assert.deepEqual(parseByteRange('bytes=-', 100), { status: 'ignore' });
      assert.deepEqual(parseByteRange('bytes=abc-def', 100), { status: 'ignore' });
      assert.deepEqual(parseByteRange('items=0-10', 100), { status: 'ignore' });
      assert.deepEqual(parseByteRange('bytes=0-10-20', 100), { status: 'ignore' });
    });
  });

  describe('decryptOfflineBuffer header length validation (33-byte vs 34-byte)', () => {
    const key = crypto.randomBytes(32);

    test('rejects 33-byte truncated payload even with valid magic header', () => {
      assert.equal(OFFLINE_HEADER_BYTES, 34);
      const truncated33 = Buffer.concat([OFFLINE_MAGIC, Buffer.alloc(27, 0xab)]);
      assert.equal(truncated33.length, 33);

      assert.throws(
        () => decryptOfflineBuffer(truncated33, key),
        /Not a D-Tunes offline file/
      );
    });

    test('accepts valid 34-byte encrypted payload (empty plaintext) and rejects invalid magic', () => {
      const encryptedEmpty = encryptOfflineBuffer(Buffer.alloc(0), key);
      assert.equal(encryptedEmpty.length, 34);

      const decryptedEmpty = decryptOfflineBuffer(encryptedEmpty, key);
      assert.equal(decryptedEmpty.length, 0);

      const badMagic = Buffer.from(encryptedEmpty);
      badMagic.write('BADMGC', 0, 'utf8');
      assert.throws(
        () => decryptOfflineBuffer(badMagic, key),
        /Not a D-Tunes offline file/
      );
    });

    test('round-trips encrypted audio payload cleanly', () => {
      const plain = Buffer.from('D-Tunes RFC 9110 offline audio stream payload');
      const encrypted = encryptOfflineBuffer(plain, key);
      assert.equal(encrypted.length, 34 + plain.length);
      const decrypted = decryptOfflineBuffer(encrypted, key);
      assert.equal(decrypted.equals(plain), true);
    });
  });

  describe('createDecryptedTrackCache (bounded LRU)', () => {
    test('evicts least recently used entry when exceeding maxEntries and refreshes on get', () => {
      const cache = createDecryptedTrackCache({ maxEntries: 3, maxBytes: 1024 });

      cache.set('t1', { audio: Buffer.alloc(10, 1), mime: 'audio/mp4', mtimeMs: 100 });
      cache.set('t2', { audio: Buffer.alloc(10, 2), mime: 'audio/mp4', mtimeMs: 100 });
      cache.set('t3', { audio: Buffer.alloc(10, 3), mime: 'audio/mp4', mtimeMs: 100 });

      // Access t1 so t2 becomes least recently used
      assert.ok(cache.get('t1', 100));

      cache.set('t4', { audio: Buffer.alloc(10, 4), mime: 'audio/mpeg', mtimeMs: 100 });

      assert.equal(cache.get('t2', 100), undefined);
      assert.ok(cache.get('t1', 100));
      assert.ok(cache.get('t3', 100));
      assert.ok(cache.get('t4', 100));
      assert.equal(cache.stats().count, 3);
      assert.equal(cache.stats().totalBytes, 30);
    });

    test('evicts oldest entries to stay within maxBytes and skips tracks larger than maxBytes', () => {
      const cache = createDecryptedTrackCache({ maxEntries: 3, maxBytes: 100 });

      assert.equal(cache.set('t1', { audio: Buffer.alloc(60), mime: 'audio/mp4', mtimeMs: 1 }), true);
      assert.equal(cache.set('t2', { audio: Buffer.alloc(60), mime: 'audio/mp4', mtimeMs: 1 }), true);

      // t1 must be evicted to fit t2 within 100 bytes
      assert.equal(cache.get('t1', 1), undefined);
      assert.ok(cache.get('t2', 1));
      assert.equal(cache.stats().totalBytes, 60);

      // Oversized track > maxBytes must never be cached, and evicts any stale entry for same id
      assert.equal(cache.set('t2', { audio: Buffer.alloc(120), mime: 'audio/mp4', mtimeMs: 2 }), false);
      assert.equal(cache.get('t2', 1), undefined);
      assert.equal(cache.get('t2', 2), undefined);
      assert.equal(cache.stats().count, 0);
      assert.equal(cache.stats().totalBytes, 0);
    });

    test('invalidates entry on mtimeMs mismatch and supports explicit delete', () => {
      const cache = createDecryptedTrackCache({ maxEntries: 3, maxBytes: 1024 });

      cache.set('t1', { audio: Buffer.alloc(25), mime: 'audio/mp4', mtimeMs: 1000 });
      assert.equal(cache.get('t1', 2000), undefined);
      assert.equal(cache.stats().count, 0);
      assert.equal(cache.stats().totalBytes, 0);

      cache.set('t1', { audio: Buffer.alloc(25), mime: 'audio/mp4', mtimeMs: 2000 });
      assert.equal(cache.delete('t1'), true);
      assert.equal(cache.get('t1', 2000), undefined);
      assert.equal(cache.stats().totalBytes, 0);
    });
  });

  describe('writeJsonAtomic & createSerialQueue', () => {
    test('writes JSON atomically via temp file and leaves no temp files behind', async () => {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dtunes-atomic-'));
      try {
        const indexPath = path.join(tmpDir, 'offline_index.json');
        await writeJsonAtomic(indexPath, { a: { id: 'a', name: 'Track A' } });

        const parsed = JSON.parse(await fs.promises.readFile(indexPath, 'utf8'));
        assert.deepEqual(parsed, { a: { id: 'a', name: 'Track A' } });

        const files = await fs.promises.readdir(tmpDir);
        assert.deepEqual(files, ['offline_index.json']);
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });

    test('retries once on transient Windows lock error (EPERM) and succeeds', async () => {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dtunes-retry-'));
      try {
        const indexPath = path.join(tmpDir, 'offline_index.json');
        let renameAttempts = 0;
        const mockFs = {
          mkdir: fs.promises.mkdir,
          writeFile: fs.promises.writeFile,
          unlink: fs.promises.unlink,
          rename: async (src, dest) => {
            renameAttempts += 1;
            if (renameAttempts === 1) {
              const err = new Error('operation not permitted, rename');
              err.code = 'EPERM';
              throw err;
            }
            return fs.promises.rename(src, dest);
          }
        };

        await writeJsonAtomic(indexPath, { ok: true }, { fsPromises: mockFs, retryDelayMs: 0 });
        assert.equal(renameAttempts, 2);
        const parsed = JSON.parse(await fs.promises.readFile(indexPath, 'utf8'));
        assert.deepEqual(parsed, { ok: true });
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });

    test('cleans up temp file and preserves original index when rename fails permanently', async () => {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dtunes-crash-'));
      try {
        const indexPath = path.join(tmpDir, 'offline_index.json');
        await fs.promises.writeFile(indexPath, JSON.stringify({ original: true }), 'utf8');

        let renameAttempts = 0;
        const mockFs = {
          mkdir: fs.promises.mkdir,
          writeFile: fs.promises.writeFile,
          unlink: fs.promises.unlink,
          rename: async () => {
            renameAttempts += 1;
            const err = new Error('resource busy or locked');
            err.code = 'EBUSY';
            throw err;
          }
        };

        await assert.rejects(
          () => writeJsonAtomic(indexPath, { corrupted: true }, { fsPromises: mockFs, retryDelayMs: 0 }),
          /resource busy or locked/
        );

        assert.equal(renameAttempts, 2);

        // Original index must remain untouched and temp file must be cleaned up
        const parsed = JSON.parse(await fs.promises.readFile(indexPath, 'utf8'));
        assert.deepEqual(parsed, { original: true });
        const files = await fs.promises.readdir(tmpDir);
        assert.deepEqual(files, ['offline_index.json']);
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });

    test('createSerialQueue serializes concurrent index mutations and recovers after errors', async () => {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dtunes-queue-'));
      try {
        const indexPath = path.join(tmpDir, 'offline_index.json');
        await writeJsonAtomic(indexPath, {});
        const enqueue = createSerialQueue();

        const addTrack = (id, delayMs) => enqueue(async () => {
          const current = JSON.parse(await fs.promises.readFile(indexPath, 'utf8'));
          await new Promise((r) => setTimeout(r, delayMs));
          current[id] = { id };
          await writeJsonAtomic(indexPath, current);
          return id;
        });

        const failingTask = enqueue(async () => {
          throw new Error('simulated failure');
        });

        const results = await Promise.allSettled([
          addTrack('track-1', 20),
          failingTask,
          addTrack('track-2', 5),
          addTrack('track-3', 10)
        ]);

        assert.equal(results[0].status, 'fulfilled');
        assert.equal(results[1].status, 'rejected');
        assert.equal(results[2].status, 'fulfilled');
        assert.equal(results[3].status, 'fulfilled');

        const finalIndex = JSON.parse(await fs.promises.readFile(indexPath, 'utf8'));
        assert.deepEqual(Object.keys(finalIndex).sort(), ['track-1', 'track-2', 'track-3']);
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('main.js offline protocol & index wiring contracts', () => {
    const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

    test('registerOfflineProtocol uses async fs.promises, LRU cache, and RFC 9110 416/206 handling', () => {
      const startIdx = mainSource.indexOf('function registerOfflineProtocol()');
      const endIdx = mainSource.indexOf('function ensureWindowsAppIdentity()');
      assert.ok(startIdx > 0 && endIdx > startIdx, 'registerOfflineProtocol block should exist');

      const protocolBody = mainSource.slice(startIdx, endIdx);
      assert.doesNotMatch(protocolBody, /\bfs\.readFileSync\b/, 'registerOfflineProtocol must not call fs.readFileSync');
      assert.doesNotMatch(protocolBody, /\bfs\.existsSync\b/, 'registerOfflineProtocol must not call fs.existsSync');
      assert.match(protocolBody, /fs\.promises\.readFile/, 'registerOfflineProtocol must use fs.promises.readFile');
      assert.match(protocolBody, /decryptedTrackCache\.get\(/, 'registerOfflineProtocol must read from decryptedTrackCache');
      assert.match(protocolBody, /parseByteRange\(/, 'registerOfflineProtocol must delegate range parsing to parseByteRange');
      assert.match(protocolBody, /status:\s*416/, 'registerOfflineProtocol must return HTTP 416 for unsatisfiable ranges');
      assert.match(protocolBody, /'Content-Range':\s*parsedRange\.contentRange/, 'HTTP 416/206 must set Content-Range');
    });

    test('decryptBuffer validates 34-byte header and index mutations are serialized & evict cache', () => {
      assert.match(mainSource, /payload\.length\s*<\s*34/, 'decryptBuffer must check payload.length < 34');
      assert.match(mainSource, /writeJsonAtomic\(OFFLINE_INDEX/, 'writeOfflineIndex must use writeJsonAtomic');
      assert.match(mainSource, /enqueueOfflineIndexMutation\(/, 'index mutations must be serialized via enqueueOfflineIndexMutation');
      assert.match(mainSource, /decryptedTrackCache\.delete\(/, 'track downloads and deletions must evict cache');
    });
  });
});
