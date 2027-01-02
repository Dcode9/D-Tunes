'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const saavnClient = require('../lib/saavnClient');
const { handleStreamProxy } = require('../lib/streamProxy');
const serverHandler = require('../server');
const vercelApiHandler = require('../api/index');

function createMockRes() {
  let statusCode = 200;
  const headers = {};
  const chunks = [];
  const listeners = new Map();
  return {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHeadCalls: 0,
    endCalls: 0,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    writeHead(code, statusMessage, hdrs) {
      this.writeHeadCalls += 1;
      statusCode = code;
      const obj = (statusMessage && typeof statusMessage === 'object') ? statusMessage : hdrs;
      if (obj) {
        for (const [k, v] of Object.entries(obj)) {
          headers[k.toLowerCase()] = v;
        }
      }
      this.headersSent = true;
    },
    write(chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(chunk) {
      this.endCalls += 1;
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      this.writableEnded = true;
      const closeHandlers = listeners.get('close') || [];
      for (const fn of closeHandlers) fn();
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    off(event, fn) {
      const list = listeners.get(event);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    get status() { return statusCode; },
    get headers() { return headers; },
    get bodyBuffer() { return Buffer.concat(chunks); },
  };
}

function buildLargeSongs(count = 40) {
  return Array.from({ length: count }, (_, i) => ({
    id: `song-${i}`,
    title: `Async Compression Track ${i} - Extended Studio Mix`,
    artist: `Artist ${i}, Collaborator ${i}`,
    album: `Album Volume ${i}`,
    duration: 200 + i,
    url: `https://aac.saavncdn.com/test/song-${i}.mp4`,
  }));
}

function withNoSyncZlib(fn) {
  const origBrotliSync = zlib.brotliCompressSync;
  const origGzipSync = zlib.gzipSync;
  zlib.brotliCompressSync = () => {
    throw new Error('zlib.brotliCompressSync must not be called by sendJson');
  };
  zlib.gzipSync = () => {
    throw new Error('zlib.gzipSync must not be called by sendJson');
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      zlib.brotliCompressSync = origBrotliSync;
      zlib.gzipSync = origGzipSync;
    });
}

test('sendJson returns a Promise and compresses br/gzip without calling sync zlib helpers', async () => {
  await withNoSyncZlib(async () => {
    const payload = { songs: buildLargeSongs(30) };
    const reqBr = { method: 'GET', headers: { 'accept-encoding': 'br, gzip' } };
    const resBr = createMockRes();
    const brPromise = serverHandler.sendJson(resBr, 200, payload, reqBr, '/api/catalog/trending', null);
    assert.ok(brPromise && typeof brPromise.then === 'function', 'sendJson must return a Promise');
    await brPromise;

    assert.equal(resBr.status, 200);
    assert.equal(resBr.headers['content-encoding'], 'br');
    assert.equal(resBr.headers['content-length'], resBr.bodyBuffer.length);
    assert.equal(resBr.headers.vary, 'Accept-Encoding, Origin');
    assert.match(resBr.headers['cache-control'], /^public, s-maxage=\d+, stale-while-revalidate=86400$/);
    assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(resBr.bodyBuffer).toString('utf8')), payload);

    const reqGzip = { method: 'GET', headers: { 'accept-encoding': 'gzip' } };
    const resGzip = createMockRes();
    const gzipPromise = serverHandler.sendJson(resGzip, 200, payload, reqGzip, '/api/catalog/trending', null);
    assert.ok(gzipPromise && typeof gzipPromise.then === 'function', 'sendJson must return a Promise');
    await gzipPromise;

    assert.equal(resGzip.status, 200);
    assert.equal(resGzip.headers['content-encoding'], 'gzip');
    assert.equal(resGzip.headers['content-length'], resGzip.bodyBuffer.length);
    assert.equal(resGzip.headers.vary, 'Accept-Encoding, Origin');
    assert.match(resGzip.headers['cache-control'], /^public, s-maxage=\d+, stale-while-revalidate=86400$/);
    assert.deepEqual(JSON.parse(zlib.gunzipSync(resGzip.bodyBuffer).toString('utf8')), payload);
  });
});

test('sendJson leaves responses <= 1024 bytes or without Accept-Encoding uncompressed', async () => {
  await withNoSyncZlib(async () => {
    const smallBody = { ok: true, msg: 'short' };
    const reqWithBr = { method: 'GET', headers: { 'accept-encoding': 'br, gzip' } };
    const resSmall = createMockRes();
    await serverHandler.sendJson(resSmall, 200, smallBody, reqWithBr, '/api/music/feedback', null);

    assert.equal(resSmall.headers['content-encoding'], undefined);
    assert.equal(resSmall.headers['content-length'], resSmall.bodyBuffer.length);
    assert.equal(resSmall.headers.vary, 'Accept-Encoding, Origin');
    assert.equal(resSmall.headers['cache-control'], 'no-store, private');
    assert.deepEqual(JSON.parse(resSmall.bodyBuffer.toString('utf8')), smallBody);

    const largeBody = { songs: buildLargeSongs(25) };
    const reqNoEnc = { method: 'GET', headers: {} };
    const resNoEnc = createMockRes();
    await serverHandler.sendJson(resNoEnc, 200, largeBody, reqNoEnc, '/api/catalog/trending', null);

    assert.equal(resNoEnc.headers['content-encoding'], undefined);
    assert.equal(resNoEnc.headers['content-length'], resNoEnc.bodyBuffer.length);
    assert.equal(resNoEnc.headers.vary, 'Accept-Encoding, Origin');
    assert.deepEqual(JSON.parse(resNoEnc.bodyBuffer.toString('utf8')), largeBody);
  });
});

test('server.js and api/index.js compress br, gzip, and uncompressed API responses with identical headers', async () => {
  const origGetTrending = saavnClient.getTrending;
  const largeSongs = buildLargeSongs(35);
  const smallSongs = [{ id: 's1', title: 'Tiny' }];

  try {
    await withNoSyncZlib(async () => {
      for (const [label, handler] of [['server.js', serverHandler], ['api/index.js', vercelApiHandler]]) {
        saavnClient.getTrending = async () => largeSongs;

        // Brotli
        const resBr = createMockRes();
        await handler(
          { method: 'GET', url: '/api/catalog/trending?limit=35', headers: { host: 'localhost', origin: 'https://tunes.d-verse.in', 'accept-encoding': 'br, gzip' } },
          resBr
        );
        assert.equal(resBr.status, 200, `${label} br status`);
        assert.equal(resBr.headers['content-encoding'], 'br', `${label} br encoding`);
        assert.equal(resBr.headers['content-length'], resBr.bodyBuffer.length, `${label} br length`);
        assert.equal(resBr.headers.vary, 'Accept-Encoding, Origin', `${label} br vary`);
        assert.match(resBr.headers['cache-control'], /^public, s-maxage=\d+, stale-while-revalidate=86400$/, `${label} br cache-control`);
        assert.equal(resBr.headers['access-control-allow-origin'], 'https://tunes.d-verse.in', `${label} br cors`);
        const parsedBr = JSON.parse(zlib.brotliDecompressSync(resBr.bodyBuffer).toString('utf8'));
        assert.equal(parsedBr.data.songs.length, 35, `${label} br body`);

        // Gzip
        const resGzip = createMockRes();
        await handler(
          { method: 'GET', url: '/api/catalog/trending?limit=35', headers: { host: 'localhost', 'accept-encoding': 'gzip' } },
          resGzip
        );
        assert.equal(resGzip.status, 200, `${label} gzip status`);
        assert.equal(resGzip.headers['content-encoding'], 'gzip', `${label} gzip encoding`);
        assert.equal(resGzip.headers['content-length'], resGzip.bodyBuffer.length, `${label} gzip length`);
        assert.equal(resGzip.headers.vary, 'Accept-Encoding, Origin', `${label} gzip vary`);
        assert.match(resGzip.headers['cache-control'], /^public, s-maxage=\d+, stale-while-revalidate=86400$/, `${label} gzip cache-control`);
        const parsedGzip = JSON.parse(zlib.gunzipSync(resGzip.bodyBuffer).toString('utf8'));
        assert.equal(parsedGzip.data.songs.length, 35, `${label} gzip body`);

        // No Accept-Encoding
        const resPlain = createMockRes();
        await handler(
          { method: 'GET', url: '/api/catalog/trending?limit=35', headers: { host: 'localhost' } },
          resPlain
        );
        assert.equal(resPlain.status, 200, `${label} plain status`);
        assert.equal(resPlain.headers['content-encoding'], undefined, `${label} plain no encoding`);
        assert.equal(resPlain.headers['content-length'], resPlain.bodyBuffer.length, `${label} plain length`);
        assert.equal(resPlain.headers.vary, 'Accept-Encoding, Origin', `${label} plain vary`);
        const parsedPlain = JSON.parse(resPlain.bodyBuffer.toString('utf8'));
        assert.equal(parsedPlain.data.songs.length, 35, `${label} plain body`);

        // Small payload (<= 1024 bytes) even with Accept-Encoding: br, gzip
        saavnClient.getTrending = async () => smallSongs;
        const resSmall = createMockRes();
        await handler(
          { method: 'GET', url: '/api/catalog/trending?limit=1', headers: { host: 'localhost', 'accept-encoding': 'br, gzip' } },
          resSmall
        );
        assert.equal(resSmall.status, 200, `${label} small status`);
        assert.equal(resSmall.headers['content-encoding'], undefined, `${label} small uncompressed`);
        assert.equal(resSmall.headers['content-length'], resSmall.bodyBuffer.length, `${label} small length`);
        assert.equal(resSmall.headers.vary, 'Accept-Encoding, Origin', `${label} small vary`);
        const parsedSmall = JSON.parse(resSmall.bodyBuffer.toString('utf8'));
        assert.equal(parsedSmall.success, true);
        assert.deepEqual(parsedSmall.data.songs, smallSongs);
        assert.equal(parsedSmall.data.meta.curated, true);
      }
    });
  } finally {
    saavnClient.getTrending = origGetTrending;
  }
});

test('sendJson falls back to uncompressed rawBuffer when brotliCompress or gzipCompress rejects', async () => {
  const serverModulePath = require.resolve('../server');
  const origModule = require.cache[serverModulePath];
  const origBrotli = zlib.brotliCompress;
  const origGzip = zlib.gzip;

  try {
    zlib.brotliCompress = (_buf, _opts, cb) => {
      const callback = typeof _opts === 'function' ? _opts : cb;
      setImmediate(() => callback(new Error('Simulated brotli failure')));
    };
    zlib.gzip = (_buf, _opts, cb) => {
      const callback = typeof _opts === 'function' ? _opts : cb;
      setImmediate(() => callback(new Error('Simulated gzip failure')));
    };

    delete require.cache[serverModulePath];
    const freshServer = require('../server');
    const largeBody = { songs: buildLargeSongs(25) };
    const expectedRaw = Buffer.from(JSON.stringify(largeBody), 'utf8');

    const resBr = createMockRes();
    await freshServer.sendJson(resBr, 200, largeBody, { method: 'GET', headers: { 'accept-encoding': 'br' } }, '/api/catalog/trending', null);
    assert.equal(resBr.status, 200);
    assert.equal(resBr.headers['content-encoding'], undefined);
    assert.equal(resBr.headers['content-length'], expectedRaw.length);
    assert.deepEqual(JSON.parse(resBr.bodyBuffer.toString('utf8')), largeBody);

    const resGzip = createMockRes();
    await freshServer.sendJson(resGzip, 200, largeBody, { method: 'GET', headers: { 'accept-encoding': 'gzip' } }, '/api/catalog/trending', null);
    assert.equal(resGzip.status, 200);
    assert.equal(resGzip.headers['content-encoding'], undefined);
    assert.equal(resGzip.headers['content-length'], expectedRaw.length);
    assert.deepEqual(JSON.parse(resGzip.bodyBuffer.toString('utf8')), largeBody);
  } finally {
    zlib.brotliCompress = origBrotli;
    zlib.gzip = origGzip;
    if (origModule) require.cache[serverModulePath] = origModule;
    else delete require.cache[serverModulePath];
  }
});

test('sendJson skips res.writeHead and res.end if client disconnects during async compression', async () => {
  const serverModulePath = require.resolve('../server');
  const origModule = require.cache[serverModulePath];
  const origBrotli = zlib.brotliCompress;

  try {
    zlib.brotliCompress = (buf, opts, cb) => {
      setTimeout(() => origBrotli(buf, opts, cb), 20);
    };

    delete require.cache[serverModulePath];
    const freshServer = require('../server');
    const largeBody = { songs: buildLargeSongs(25) };

    // Case 1: socket destroyed while compressing
    const resDestroyed = createMockRes();
    const p1 = freshServer.sendJson(resDestroyed, 200, largeBody, { method: 'GET', headers: { 'accept-encoding': 'br' } }, '/api/catalog/trending', null);
    resDestroyed.destroyed = true;
    await p1;
    assert.equal(resDestroyed.writeHeadCalls, 0);
    assert.equal(resDestroyed.endCalls, 0);

    // Case 2: response ended while compressing
    const resEnded = createMockRes();
    const p2 = freshServer.sendJson(resEnded, 200, largeBody, { method: 'GET', headers: { 'accept-encoding': 'br' } }, '/api/catalog/trending', null);
    resEnded.writableEnded = true;
    await p2;
    assert.equal(resEnded.writeHeadCalls, 0);
    assert.equal(resEnded.endCalls, 0);
  } finally {
    zlib.brotliCompress = origBrotli;
    if (origModule) require.cache[serverModulePath] = origModule;
    else delete require.cache[serverModulePath];
  }
});

test('handleStreamProxy awaits async writeJson before settling and preserves api/index.js headers', async () => {
  let finished = false;
  const resDirect = createMockRes();
  await handleStreamProxy(
    { method: 'POST', headers: {} },
    resDirect,
    new URL('http://localhost/api/catalog/stream-proxy'),
    {
      sendJson: async (response, status, body) => {
        await new Promise((r) => setTimeout(r, 15));
        finished = true;
        const buf = Buffer.from(JSON.stringify(body), 'utf8');
        response.writeHead(status, { 'content-type': 'application/json', 'content-length': buf.length });
        response.end(buf);
      },
    }
  );
  assert.equal(finished, true, 'handleStreamProxy must await async sendJson before resolving');
  assert.equal(resDirect.status, 405);

  // Through api/index.js wrapper: res.writeHead must not be restored before async sendJson finishes
  const resVercel = createMockRes();
  await vercelApiHandler(
    { method: 'GET', url: '/api/catalog/stream-proxy?url=http://evil.example/a.mp3', headers: { host: 'localhost', origin: 'https://tunes.d-verse.in', 'accept-encoding': 'br' } },
    resVercel
  );
  assert.equal(resVercel.status, 403);
  assert.equal(resVercel.headers['access-control-allow-origin'], 'https://tunes.d-verse.in');
  assert.equal(resVercel.headers['cache-control'], 'no-store, private');
  assert.match(resVercel.headers.vary, /\bOrigin\b/);
});

test('concurrency regression: 20 concurrent compressed requests complete cleanly without sync zlib', async () => {
  const origGetTrending = saavnClient.getTrending;
  const largeSongs = buildLargeSongs(50);
  saavnClient.getTrending = async () => largeSongs;

  try {
    await withNoSyncZlib(async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, async (_, idx) => {
          const enc = idx % 2 === 0 ? 'br' : 'gzip';
          const handler = idx % 4 === 0 ? vercelApiHandler : serverHandler;
          const res = createMockRes();
          await handler(
            {
              method: 'GET',
              url: '/api/catalog/trending?limit=50',
              headers: { host: 'localhost', 'accept-encoding': enc },
            },
            res
          );
          const raw = enc === 'br'
            ? zlib.brotliDecompressSync(res.bodyBuffer)
            : zlib.gunzipSync(res.bodyBuffer);
          const parsed = JSON.parse(raw.toString('utf8'));
          return {
            status: res.status,
            encoding: res.headers['content-encoding'],
            expectedEncoding: enc,
            lengthMatches: res.headers['content-length'] === res.bodyBuffer.length,
            songCount: parsed.data.songs.length,
          };
        })
      );

      assert.equal(results.length, 20);
      for (const r of results) {
        assert.equal(r.status, 200);
        assert.equal(r.encoding, r.expectedEncoding);
        assert.equal(r.lengthMatches, true);
        assert.equal(r.songCount, 50);
      }
    });
  } finally {
    saavnClient.getTrending = origGetTrending;
  }
});
