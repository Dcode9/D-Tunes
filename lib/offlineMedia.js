const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const OFFLINE_MAGIC = Buffer.from('DTUNE1');
const OFFLINE_IV_BYTES = 12;
const OFFLINE_TAG_BYTES = 16;
const OFFLINE_HEADER_BYTES = OFFLINE_MAGIC.length + OFFLINE_IV_BYTES + OFFLINE_TAG_BYTES; // 34 bytes

const DEFAULT_CACHE_MAX_ENTRIES = 3;
const DEFAULT_CACHE_MAX_BYTES = 50 * 1024 * 1024; // 50 MB
const TRANSIENT_RENAME_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Encrypts a plaintext Buffer into the D-Tunes .dtune format:
 * [6-byte magic "DTUNE1"][12-byte IV][16-byte GCM auth tag][ciphertext]
 */
function encryptOfflineBuffer(plain, key) {
  const iv = crypto.randomBytes(OFFLINE_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([OFFLINE_MAGIC, iv, cipher.getAuthTag(), enc]);
}

/**
 * Decrypts a D-Tunes .dtune payload using AES-256-GCM.
 * Rejects payloads shorter than the 34-byte header or with invalid magic bytes.
 */
function decryptOfflineBuffer(payload, key) {
  if (!Buffer.isBuffer(payload) || payload.length < OFFLINE_HEADER_BYTES || !payload.subarray(0, OFFLINE_MAGIC.length).equals(OFFLINE_MAGIC)) {
    throw new Error('Not a D-Tunes offline file');
  }
  const ivStart = OFFLINE_MAGIC.length;
  const tagStart = ivStart + OFFLINE_IV_BYTES;
  const iv = payload.subarray(ivStart, tagStart);
  const tag = payload.subarray(tagStart, OFFLINE_HEADER_BYTES);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(payload.subarray(OFFLINE_HEADER_BYTES)), decipher.final()]);
}

/**
 * Parses an HTTP Range header according to RFC 9110 Section 14.1.2.
 *
 * Returns one of:
 * - { status: 'none' } when no Range header is present
 * - { status: 'ignore' } for unsupported units, malformed syntax, or multi-range headers (serve HTTP 200)
 * - { status: 'unsatisfiable', contentRange: `bytes *\/${total}` } (serve HTTP 416)
 * - { status: 'ok', start, end, contentRange: `bytes ${start}-${end}/${total}` } (serve HTTP 206)
 */
function parseByteRange(rangeHeader, total) {
  if (rangeHeader === undefined || rangeHeader === null || rangeHeader === '') {
    return { status: 'none' };
  }
  if (typeof rangeHeader !== 'string') {
    return { status: 'ignore' };
  }

  const trimmed = rangeHeader.trim();
  if (!trimmed) {
    return { status: 'none' };
  }

  const unitMatch = /^bytes=(.+)$/i.exec(trimmed);
  if (!unitMatch) {
    return { status: 'ignore' };
  }

  const rangeSet = unitMatch[1].trim();
  // Multi-range requests (e.g. "bytes=0-10, 20-30") are ignored so the handler serves HTTP 200.
  if (!rangeSet || rangeSet.includes(',')) {
    return { status: 'ignore' };
  }

  const specMatch = /^(\d*)-(\d*)$/.exec(rangeSet);
  if (!specMatch || (!specMatch[1] && !specMatch[2])) {
    return { status: 'ignore' };
  }

  const safeTotal = Number.isInteger(total) && total >= 0 ? total : 0;
  const unsatisfiable = { status: 'unsatisfiable', contentRange: `bytes */${safeTotal}` };

  if (safeTotal === 0) {
    return unsatisfiable;
  }

  const [, rawStart, rawEnd] = specMatch;

  // Suffix range: bytes=-N
  if (!rawStart && rawEnd) {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return unsatisfiable;
    }
    const start = Math.max(0, safeTotal - suffixLength);
    const end = safeTotal - 1;
    return {
      status: 'ok',
      start,
      end,
      contentRange: `bytes ${start}-${end}/${safeTotal}`
    };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= safeTotal) {
    return unsatisfiable;
  }

  // Open-ended range: bytes=N-
  if (!rawEnd) {
    const end = safeTotal - 1;
    return {
      status: 'ok',
      start,
      end,
      contentRange: `bytes ${start}-${end}/${safeTotal}`
    };
  }

  // Closed range: bytes=N-M
  const requestedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(requestedEnd) || start > requestedEnd) {
    return unsatisfiable;
  }

  const end = Math.min(requestedEnd, safeTotal - 1);
  return {
    status: 'ok',
    start,
    end,
    contentRange: `bytes ${start}-${end}/${safeTotal}`
  };
}

/**
 * Creates a bounded LRU cache for decrypted audio tracks.
 * Entries are keyed by trackId and validated against file mtimeMs.
 */
function createDecryptedTrackCache(options = {}) {
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0
    ? options.maxEntries
    : DEFAULT_CACHE_MAX_ENTRIES;
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : DEFAULT_CACHE_MAX_BYTES;

  const entries = new Map();
  let totalBytes = 0;

  function removeKey(trackId) {
    const existing = entries.get(trackId);
    if (!existing) return false;
    entries.delete(trackId);
    totalBytes -= existing.size;
    return true;
  }

  function get(trackId, mtimeMs) {
    const entry = entries.get(trackId);
    if (!entry) return undefined;
    if (mtimeMs !== undefined && entry.mtimeMs !== mtimeMs) {
      removeKey(trackId);
      return undefined;
    }
    // Refresh recency in LRU order
    entries.delete(trackId);
    entries.set(trackId, entry);
    return entry;
  }

  function set(trackId, value) {
    if (!value || !Buffer.isBuffer(value.audio)) {
      return false;
    }
    const size = value.audio.length;
    removeKey(trackId);

    // Never cache a track larger than the cache byte limit
    if (size > maxBytes) {
      return false;
    }

    while (entries.size >= maxEntries || (totalBytes + size > maxBytes && entries.size > 0)) {
      const oldestKey = entries.keys().next().value;
      removeKey(oldestKey);
    }

    entries.set(trackId, {
      audio: value.audio,
      mime: value.mime,
      mtimeMs: value.mtimeMs,
      size
    });
    totalBytes += size;
    return true;
  }

  function clear() {
    entries.clear();
    totalBytes = 0;
  }

  function stats() {
    return {
      count: entries.size,
      totalBytes,
      maxEntries,
      maxBytes
    };
  }

  return {
    get,
    set,
    delete: removeKey,
    clear,
    stats
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Atomically writes JSON to filePath using a unique temp file in the same directory
 * followed by fs.promises.rename. Retries once on transient Windows lock errors and
 * always cleans up the temp file on failure.
 */
async function writeJsonAtomic(filePath, data, options = {}) {
  const fsPromises = options.fsPromises || fs.promises;
  const retryDelayMs = typeof options.retryDelayMs === 'number' ? options.retryDelayMs : 25;
  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath);
  const serialized = JSON.stringify(data, null, 2);

  await fsPromises.mkdir(dir, { recursive: true });

  const uniqueSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
  const tempPath = path.join(dir, `.${baseName}.${uniqueSuffix}.tmp`);

  try {
    await fsPromises.writeFile(tempPath, serialized, 'utf8');
    try {
      await fsPromises.rename(tempPath, filePath);
    } catch (renameErr) {
      if (TRANSIENT_RENAME_ERROR_CODES.has(renameErr && renameErr.code)) {
        if (retryDelayMs > 0) {
          await sleep(retryDelayMs);
        }
        await fsPromises.rename(tempPath, filePath);
      } else {
        throw renameErr;
      }
    }
  } catch (err) {
    await fsPromises.unlink(tempPath).catch(() => {});
    throw err;
  }
}

/**
 * Creates a FIFO promise queue to serialize concurrent async mutations.
 * Errors propagate to the caller without blocking subsequent queued tasks.
 */
function createSerialQueue() {
  let tail = Promise.resolve();
  return function enqueue(task) {
    const run = tail.then(() => task(), () => task());
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
}

module.exports = {
  OFFLINE_MAGIC,
  OFFLINE_HEADER_BYTES,
  DEFAULT_CACHE_MAX_ENTRIES,
  DEFAULT_CACHE_MAX_BYTES,
  encryptOfflineBuffer,
  decryptOfflineBuffer,
  parseByteRange,
  createDecryptedTrackCache,
  writeJsonAtomic,
  createSerialQueue
};
