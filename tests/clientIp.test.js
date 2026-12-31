const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const serverHandler = require('../server');
const { getClientIp, createAppServer } = serverHandler;
const saavnClient = require('../lib/saavnClient');
const { resetWrappedPersonaState } = require('../lib/wrappedPersonaService');

const ROOT = path.resolve(__dirname, '..');

function withEnv(overrides, fn) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  const restore = () => {
    for (const key of Object.keys(overrides)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

function sendLoopbackRequest(port, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['content-type'] = 'application/json';
      reqHeaders['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: reqHeaders,
        agent: false,
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let json = null;
          try { json = raw ? JSON.parse(raw) : null; } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, body: raw, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('server.js maintains a single canonical getClientIp definition', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const matches = src.match(/function\s+getClientIp\s*\(/g) || [];
  assert.equal(matches.length, 1, 'server.js must define getClientIp exactly once');
});

test('getClientIp defaults to normalized socket.remoteAddress and ignores untrusted proxy headers', () => {
  withEnv({ VERCEL: undefined, DTUNES_TRUSTED_PROXIES: undefined }, () => {
    assert.equal(
      getClientIp({
        headers: {
          'x-forwarded-for': '203.0.113.99, 198.51.100.5',
          'x-real-ip': '203.0.113.88',
          'x-vercel-forwarded-for': '203.0.113.77',
        },
        socket: { remoteAddress: '::ffff:127.0.0.1' },
      }),
      '127.0.0.1'
    );

    assert.equal(
      getClientIp({
        headers: { 'x-forwarded-for': '203.0.113.99' },
        socket: { remoteAddress: '::FFFF:198.51.100.20' },
      }),
      '198.51.100.20'
    );

    assert.equal(
      getClientIp({
        headers: {},
        socket: { remoteAddress: '2001:DB8::1' },
      }),
      '2001:db8::1'
    );

    const longAddr = 'a'.repeat(120);
    assert.equal(
      getClientIp({ headers: {}, socket: { remoteAddress: longAddr } }).length,
      64
    );

    assert.equal(getClientIp({ headers: { 'x-forwarded-for': '203.0.113.1' } }), 'unknown');
    assert.equal(getClientIp(null), 'unknown');
  });
});

test('getClientIp reads x-vercel-forwarded-for on Vercel and ignores spoofed x-forwarded-for', () => {
  withEnv({ VERCEL: '1', DTUNES_TRUSTED_PROXIES: undefined }, () => {
    assert.equal(
      getClientIp({
        headers: {
          'x-forwarded-for': '198.51.100.1',
          'x-vercel-forwarded-for': '::ffff:203.0.113.55',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      '203.0.113.55'
    );

    // Falls back to socket.remoteAddress if x-vercel-forwarded-for is absent
    assert.equal(
      getClientIp({
        headers: { 'x-forwarded-for': '198.51.100.1' },
        socket: { remoteAddress: '::ffff:10.0.0.5' },
      }),
      '10.0.0.5'
    );
  });
});

test('getClientIp honors rightmost non-trusted X-Forwarded-For entry only for allowlisted DTUNES_TRUSTED_PROXIES', () => {
  withEnv({ VERCEL: undefined, DTUNES_TRUSTED_PROXIES: '::ffff:127.0.0.1, 10.0.0.10' }, () => {
    // Trusted proxy connects via IPv6-mapped IPv4; attacker prepends spoofed leftmost IP
    assert.equal(
      getClientIp({
        headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.42, 10.0.0.10' },
        socket: { remoteAddress: '::ffff:127.0.0.1' },
      }),
      '203.0.113.42'
    );

    // Untrusted socket cannot spoof via X-Forwarded-For even when allowlist is configured
    assert.equal(
      getClientIp({
        headers: { 'x-forwarded-for': '198.51.100.1' },
        socket: { remoteAddress: '203.0.113.9' },
      }),
      '203.0.113.9'
    );

    // All entries in X-Forwarded-For are trusted -> falls back to normalized socket remoteAddress
    assert.equal(
      getClientIp({
        headers: { 'x-forwarded-for': '10.0.0.10, 127.0.0.1' },
        socket: { remoteAddress: '10.0.0.10' },
      }),
      '10.0.0.10'
    );
  });
});

test('Loopback server enforces HTTP 429 after 30 refresh requests and 5 wrapped-persona requests despite rotating X-Forwarded-For', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();
  resetWrappedPersonaState();

  const mockCatalogServer = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const id = u.pathname.split('/').pop() || 'song-1';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      data: [{
        id,
        name: `Track ${id}`,
        duration: 210,
        downloadUrl: [{ quality: '320kbps', url: `https://aac.saavncdn.com/${id}.mp4` }],
      }],
    }));
  });

  const mockAiServer = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              title: 'Loopback Listener',
              badge: 'VERIFIED',
              tagline: 'Testing rate limits over loopback.',
              traits: ['Steady', 'Resilient', 'Secure'],
            }),
          },
        }],
      }));
    });
  });

  const appServer = createAppServer();

  await Promise.all([
    new Promise((resolve) => mockCatalogServer.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => mockAiServer.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve)),
  ]);

  const catalogPort = mockCatalogServer.address().port;
  const aiPort = mockAiServer.address().port;
  const appPort = appServer.address().port;

  try {
    await withEnv(
      {
        VERCEL: undefined,
        DTUNES_TRUSTED_PROXIES: undefined,
        DTUNES_REQUIRE_AUTH: '0',
        JIOSAAVN_REFRESH_RATE_LIMIT_MAX: undefined,
        JIOSAAVN_REFRESH_RATE_LIMIT_WINDOW_MS: undefined,
        JIOSAAVN_API_ENDPOINTS: `http://127.0.0.1:${catalogPort}/api`,
        AI_ENDPOINT: `http://127.0.0.1:${aiPort}/api/chat`,
      },
      async () => {
        // 31 catalog refresh requests with rotating X-Forwarded-For -> first 30 succeed, 31st returns 429
        const refreshStatuses = [];
        for (let i = 1; i <= 31; i += 1) {
          const res = await sendLoopbackRequest(
            appPort,
            'GET',
            `/api/catalog/songs/song-${i}?refresh=1`,
            { 'x-forwarded-for': `203.0.113.${i}` }
          );
          refreshStatuses.push(res.status);
        }
        assert.equal(refreshStatuses.slice(0, 30).every((s) => s === 200), true, `Expected first 30 refresh requests to be 200, got: ${refreshStatuses.join(',')}`);
        assert.equal(refreshStatuses[30], 429, '31st refresh request must return HTTP 429 despite rotating X-Forwarded-For');

        // 6 wrapped-persona requests with rotating X-Forwarded-For -> first 5 succeed, 6th returns 429
        const wrappedStatuses = [];
        for (let i = 1; i <= 6; i += 1) {
          const res = await sendLoopbackRequest(
            appPort,
            'POST',
            '/api/music/wrapped-persona',
            { 'x-forwarded-for': `198.51.100.${i}` },
            { userId: 'guest-verifier', year: 2020 + i, totalPlays: 10 + i }
          );
          wrappedStatuses.push(res.status);
        }
        assert.equal(wrappedStatuses.slice(0, 5).every((s) => s === 200), true, `Expected first 5 wrapped-persona requests to be 200, got: ${wrappedStatuses.join(',')}`);
        assert.equal(wrappedStatuses[5], 429, '6th wrapped-persona request must return HTTP 429 despite rotating X-Forwarded-For');
      }
    );
  } finally {
    await Promise.all([
      new Promise((resolve) => appServer.close(resolve)),
      new Promise((resolve) => mockCatalogServer.close(resolve)),
      new Promise((resolve) => mockAiServer.close(resolve)),
    ]);
    saavnClient.clearCache();
    saavnClient.resetCircuitBreaker();
    resetWrappedPersonaState();
  }
});
