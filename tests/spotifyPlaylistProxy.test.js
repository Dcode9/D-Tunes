'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const serverHandler = require('../server');

const VALID_PLAYLIST_HTML = `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: {
    pageProps: {
      state: {
        data: {
          entity: {
            name: 'Focus Beats',
            trackList: [
              { title: 'Night Drive', subtitle: 'Synth Artist' },
              { title: 'Deep Work', artists: [{ name: 'LoFi Lab' }, { name: 'Beat Maker' }] },
            ],
          },
        },
      },
    },
  },
})}</script></body></html>`;

const VALID_TRACK_HTML = `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: {
    pageProps: {
      state: {
        data: {
          entity: {
            name: 'Solo Anthem',
            artists: [{ name: 'Indie Star' }],
          },
        },
      },
    },
  },
})}</script></body></html>`;

async function startTestServer() {
  const server = serverHandler.createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function httpGet(baseUrl, pathAndQuery, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}${pathAndQuery}`, { headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(raw);
        } catch (_) {}
        resolve({
          status: res.statusCode,
          headers: res.headers,
          raw,
          json,
        });
      });
    });
    req.on('error', reject);
  });
}

test('GET /api/music/spotify-playlist imports valid playlists, albums, and tracks and passes timeout signal + redirect:error', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    const html = String(url).includes('/track/') ? VALID_TRACK_HTML : VALID_PLAYLIST_HTML;
    return new Response(html, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  };

  const srv = await startTestServer();
  try {
    const playlistRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc123')}`,
      { 'x-forwarded-for': '198.51.100.1' }
    );
    assert.equal(playlistRes.status, 200);
    assert.equal(playlistRes.json.ok, true);
    assert.equal(playlistRes.json.title, 'Focus Beats');
    assert.deepEqual(playlistRes.json.tracks, [
      { title: 'Night Drive', artist: 'Synth Artist' },
      { title: 'Deep Work', artist: 'LoFi Lab, Beat Maker' },
    ]);

    const trackRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent('spotify:track:4cOdK2wGLETKBW3PvgPWqT')}`,
      { 'x-forwarded-for': '198.51.100.1' }
    );
    assert.equal(trackRes.status, 200);
    assert.equal(trackRes.json.ok, true);
    assert.equal(trackRes.json.title, 'Solo Anthem');
    assert.deepEqual(trackRes.json.tracks, [
      { title: 'Solo Anthem', artist: 'Indie Star' },
    ]);

    assert.equal(fetchCalls.length, 2);
    for (const call of fetchCalls) {
      assert.ok(call.init && call.init.signal, 'fetch() must include an AbortSignal');
      assert.equal(call.init.redirect, 'error', 'fetch() must disallow redirects');
    }
    assert.equal(fetchCalls[0].url, 'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M');
    assert.equal(fetchCalls[1].url, 'https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT');
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('GET /api/music/spotify-playlist rejects missing, malformed, and overly long Spotify URLs/IDs with HTTP 400', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;
  let fetchCount = 0;
  global.fetch = async () => {
    fetchCount += 1;
    return new Response(VALID_PLAYLIST_HTML, { status: 200 });
  };

  const srv = await startTestServer();
  try {
    const missingRes = await httpGet(srv.baseUrl, '/api/music/spotify-playlist', {
      'x-forwarded-for': '198.51.100.2',
    });
    assert.equal(missingRes.status, 400);

    const longId65 = 'a'.repeat(65);
    const longIdRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent(`https://open.spotify.com/playlist/${longId65}`)}`,
      { 'x-forwarded-for': '198.51.100.2' }
    );
    assert.equal(longIdRes.status, 400);

    const longUrl = `https://open.spotify.com/playlist/validId123?pad=${'x'.repeat(600)}`;
    const longUrlRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent(longUrl)}`,
      { 'x-forwarded-for': '198.51.100.2' }
    );
    assert.equal(longUrlRes.status, 400);

    const evilHostRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent('https://evil.example/https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M')}`,
      { 'x-forwarded-for': '198.51.100.2' }
    );
    assert.equal(evilHostRes.status, 400);

    assert.equal(fetchCount, 0, 'invalid URLs must never trigger outbound fetch()');
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('GET /api/music/spotify-playlist enforces per-IP rate limit with HTTP 429 and Retry-After and bounds IP map size', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(VALID_PLAYLIST_HTML, { status: 200 });

  const srv = await startTestServer();
  try {
    const statuses = [];
    let sawRetryAfter = false;
    for (let i = 0; i < 40; i += 1) {
      const res = await httpGet(
        srv.baseUrl,
        `/api/music/spotify-playlist?url=${encodeURIComponent(`https://open.spotify.com/playlist/pl${i}`)}`,
        { 'x-forwarded-for': '198.51.100.10' }
      );
      statuses.push(res.status);
      if (res.status === 429) {
        const retryAfter = Number(res.headers['retry-after']);
        assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1, '429 must include positive numeric Retry-After header');
        sawRetryAfter = true;
      }
    }

    assert.ok(statuses.includes(200), 'initial requests should succeed');
    assert.ok(statuses.includes(429), '40-request burst from one IP must trigger HTTP 429');
    assert.equal(sawRetryAfter, true);

    // Untrusted rotating X-Forwarded-For from the same loopback client must STILL be rate-limited (429)
    const spoofedIpRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/otherIpPlaylist')}`,
      { 'x-forwarded-for': '198.51.100.11' }
    );
    assert.equal(spoofedIpRes.status, 429, 'Spoofed X-Forwarded-For from untrusted peer must not bypass rate limit');

    // Behind an explicitly trusted proxy, another client IP in X-Forwarded-For should be allowed
    const prevTrusted = process.env.DTUNES_TRUSTED_PROXIES;
    process.env.DTUNES_TRUSTED_PROXIES = '127.0.0.1,::1';
    try {
      const otherIpRes = await httpGet(
        srv.baseUrl,
        `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/otherIpPlaylist')}`,
        { 'x-forwarded-for': '198.51.100.11' }
      );
      assert.equal(otherIpRes.status, 200);
    } finally {
      if (prevTrusted === undefined) delete process.env.DTUNES_TRUSTED_PROXIES;
      else process.env.DTUNES_TRUSTED_PROXIES = prevTrusted;
    }

    // Verify rate-limit map eviction prevents unbounded memory growth across spoofed IPs
    const maxIps = serverHandler._spotifyProxy.MAX_SPOTIFY_RATE_LIMIT_IPS;
    for (let i = 0; i < maxIps + 50; i += 1) {
      serverHandler._spotifyProxy.spotifyRateLimitByIp.set(`10.0.${Math.floor(i / 256)}.${i % 256}`, {
        count: 1,
        resetAt: Date.now() + 60000,
      });
    }
    // Trim via one real request after priming just under/at cap
    serverHandler._spotifyProxy.spotifyRateLimitByIp.clear();
    for (let i = 0; i < maxIps + 25; i += 1) {
      const fakeIp = `10.1.${Math.floor(i / 256)}.${i % 256}`;
      await httpGet(
        srv.baseUrl,
        `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/pl0')}`,
        { 'x-forwarded-for': fakeIp }
      );
    }
    assert.ok(
      serverHandler._spotifyProxy.spotifyRateLimitByIp.size <= maxIps,
      `rate-limit map size (${serverHandler._spotifyProxy.spotifyRateLimitByIp.size}) must stay <= ${maxIps}`
    );
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('GET /api/music/spotify-playlist returns HTTP 504 when upstream fetch times out via AbortSignal', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;
  const prevTimeout = process.env.SPOTIFY_PROXY_TIMEOUT_MS;
  process.env.SPOTIFY_PROXY_TIMEOUT_MS = '40';

  let observedSignal = null;
  global.fetch = (_url, init) => new Promise((_resolve, reject) => {
    observedSignal = init && init.signal;
    assert.ok(observedSignal, 'fetch() must receive AbortSignal');
    if (observedSignal.aborted) {
      reject(observedSignal.reason || Object.assign(new Error('Aborted'), { name: 'TimeoutError' }));
      return;
    }
    observedSignal.addEventListener('abort', () => {
      reject(observedSignal.reason || Object.assign(new Error('Timed out'), { name: 'TimeoutError' }));
    }, { once: true });
  });

  const srv = await startTestServer();
  try {
    const res = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/timeoutTest123')}`,
      { 'x-forwarded-for': '198.51.100.20' }
    );
    assert.equal(res.status, 504);
    assert.equal(observedSignal.aborted, true);
  } finally {
    if (prevTimeout === undefined) delete process.env.SPOTIFY_PROXY_TIMEOUT_MS;
    else process.env.SPOTIFY_PROXY_TIMEOUT_MS = prevTimeout;
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('GET /api/music/spotify-playlist rejects oversized upstream responses (content-length, chunked stream, and 4 MiB body) with HTTP 502', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;

  const srv = await startTestServer();
  try {
    // 1. Oversized content-length header cancels stream without reading body
    let clCancelled = false;
    let clReadCount = 0;
    global.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(4 * 1024 * 1024) }),
      body: {
        cancel: async () => { clCancelled = true; },
        getReader: () => ({
          read: async () => {
            clReadCount += 1;
            return { done: true, value: undefined };
          },
          cancel: async () => { clCancelled = true; },
          releaseLock: () => {},
        }),
      },
    });

    const clRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/oversizeCL1')}`,
      { 'x-forwarded-for': '198.51.100.30' }
    );
    assert.equal(clRes.status, 502);
    assert.equal(clCancelled, true, 'oversized content-length body should be cancelled');
    assert.equal(clReadCount, 0, 'oversized content-length body must not be read');

    // 2. Chunked stream (no content-length) exceeding cap cancels mid-stream
    let streamCancelled = false;
    let chunksServed = 0;
    const chunk512k = Buffer.alloc(512 * 1024, 'a');
    global.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: new ReadableStream({
        pull(controller) {
          if (chunksServed >= 8) {
            controller.close();
            return;
          }
          chunksServed += 1;
          controller.enqueue(chunk512k);
        },
        cancel() {
          streamCancelled = true;
        },
      }),
    });

    const chunkedRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/oversizeChunked1')}`,
      { 'x-forwarded-for': '198.51.100.30' }
    );
    assert.equal(chunkedRes.status, 502);
    assert.equal(streamCancelled, true, 'oversized chunked stream must be cancelled');
    assert.ok(chunksServed <= 6, `stream should abort early after exceeding 2 MiB (served ${chunksServed} chunks)`);

    // 3. 4 MiB plain-object .text() mock fallback is also rejected with HTTP 502
    const fourMiB = 'x'.repeat(4 * 1024 * 1024);
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => fourMiB,
    });

    const fallbackRes = await httpGet(
      srv.baseUrl,
      `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/oversizeFallback1')}`,
      { 'x-forwarded-for': '198.51.100.30' }
    );
    assert.equal(fallbackRes.status, 502);
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});

test('GET /api/music/spotify-playlist caches responses and coalesces concurrent in-flight requests', async () => {
  serverHandler._spotifyProxy.resetState();
  const originalFetch = global.fetch;
  let fetchCount = 0;
  let releaseFetch;
  const fetchGate = new Promise((resolve) => { releaseFetch = resolve; });

  global.fetch = async () => {
    fetchCount += 1;
    await fetchGate;
    return new Response(VALID_PLAYLIST_HTML, { status: 200 });
  };

  const srv = await startTestServer();
  try {
    const target = `/api/music/spotify-playlist?url=${encodeURIComponent('https://open.spotify.com/playlist/dedupPlaylist1')}`;
    const p1 = httpGet(srv.baseUrl, target, { 'x-forwarded-for': '198.51.100.40' });
    const p2 = httpGet(srv.baseUrl, target, { 'x-forwarded-for': '198.51.100.41' });

    // Wait a tick so both requests enter the handler before releasing upstream fetch
    await new Promise((r) => setTimeout(r, 25));
    releaseFetch();

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r1.json.title, 'Focus Beats');
    assert.equal(r2.json.title, 'Focus Beats');
    assert.equal(fetchCount, 1, 'concurrent requests for the same Spotify entity must coalesce into one fetch()');

    // Subsequent request should be served from cache
    const r3 = await httpGet(srv.baseUrl, target, { 'x-forwarded-for': '198.51.100.42' });
    assert.equal(r3.status, 200);
    assert.equal(r3.json.title, 'Focus Beats');
    assert.equal(fetchCount, 1, 'cached Spotify entity should not trigger another fetch()');
  } finally {
    global.fetch = originalFetch;
    await srv.close();
  }
});
