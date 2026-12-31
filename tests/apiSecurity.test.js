'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  ALLOWED_CORS_METHODS,
  ALLOWED_CORS_HEADERS,
  CONTENT_SECURITY_POLICY,
  getAllowedOrigins,
  resolveAllowedOrigin,
  mergeVaryHeader,
  buildCorsHeaders,
  buildSecurityHeaders,
  normalizeUserId,
  sanitizeStringList,
  clampLimit,
  validateAutoplayBody,
  validateRecommendationsBody,
  validateMixesBody,
  validateFeedbackBody,
  isAuthRequired,
  verifySupabaseJwt,
} = require('../lib/apiSecurity');

const serverHandler = require('../server');
const vercelApiHandler = require('../api/index');
const { STREAM_FETCH_TIMEOUT_MS } = require('../lib/streamProxy');

const {
  buildAutoplay,
  buildRecommendations,
  buildMixes,
  recordFeedback,
} = require('../lib/recommendationRoutes');
const { ALLOWED_AUDIO_CDN_SUFFIXES } = require('../lib/streamProxy');

const VALID_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.c2lnbmF0dXJlLXBhcnQ';

function fakeFetchFactory(response, tracker = { calls: [] }) {
  const impl = async (url, init) => {
    tracker.calls.push({ url, init });
    if (response instanceof Error) throw response;
    return response;
  };
  impl.tracker = tracker;
  return impl;
}

function jsonResponse(data, ok = true) {
  return { ok, json: async () => data };
}

test('normalizeUserId rejects non-strings, control characters, oversize, and prototype keys', () => {
  assert.equal(normalizeUserId(undefined), 'anonymous');
  assert.equal(normalizeUserId(null), 'anonymous');
  assert.equal(normalizeUserId(42), 'anonymous');
  assert.equal(normalizeUserId({ id: 'attacker' }), 'anonymous');
  assert.equal(normalizeUserId(['a', 'b']), 'anonymous');
  assert.equal(normalizeUserId(''), 'anonymous');
  assert.equal(normalizeUserId('   '), 'anonymous');
  assert.equal(normalizeUserId('__proto__'), 'anonymous');
  assert.equal(normalizeUserId('constructor'), 'anonymous');
  assert.equal(normalizeUserId('x'.repeat(5000)), 'anonymous');
  assert.equal(normalizeUserId(' user\u0000-1 '), 'user-1');
  assert.equal(normalizeUserId('anon_4f89-11d3.9a0c:@ok'), 'anon_4f89-11d3.9a0c:@ok');
});

test('sanitizeStringList strips non-strings, duplicates, blanks, and caps length', () => {
  assert.deepEqual(sanitizeStringList('not-an-array'), []);
  assert.deepEqual(sanitizeStringList(null), []);
  assert.deepEqual(sanitizeStringList([1, ' a ', 'a', '', null, {}, 'b']), ['a', 'b']);
  assert.deepEqual(sanitizeStringList([], 25), []);

  const long = 'z'.repeat(1000);
  const cleanedLong = sanitizeStringList([long]);
  assert.equal(cleanedLong[0].length, 256);

  const many = Array.from({ length: 5000 }, (_, index) => `id-${index}`);
  assert.equal(sanitizeStringList(many).length, 25);
  assert.equal(sanitizeStringList(many, 1000).length, 100);
});

test('clampLimit rejects NaN, negative, and non-numeric values in favour of the fallback', () => {
  assert.equal(clampLimit(undefined, 15, 25, 15), 15);
  assert.equal(clampLimit(null, 8, 25, 8), 8);
  assert.equal(clampLimit('abc', 15, 25, 15), 15);
  assert.equal(clampLimit(Number.NaN, 15, 25, 15), 15);
  assert.equal(clampLimit(Number.POSITIVE_INFINITY, 15, 25, 15), 15);
  assert.equal(clampLimit(-10, 8, 25, 8), 8);
  assert.equal(clampLimit(1e9, 8, 25, 8), 25);
  assert.equal(clampLimit(40, 15, 25, 15), 25);
  assert.equal(clampLimit('18', 8, 25, 8), 18);
  assert.equal(clampLimit(true, 8, 25, 8), 8);
});

test('validateAutoplayBody degrades safely on non-object bodies and clamps its input', () => {
  for (const body of [undefined, null, 'nope', 42, [], true]) {
    const result = validateAutoplayBody(body);
    assert.equal(result.ok, false);
    assert.deepEqual(result.value.excludedSongIds, []);
    assert.equal(result.value.limit, 8);
    assert.equal(result.value.userId, 'anonymous');
  }

  const many = Array.from({ length: 5000 }, (_, index) => `s${index}`);
  const result = validateAutoplayBody({
    userId: { evil: true },
    limit: -3,
    seedSongId: 12,
    excludedSongIds: many,
    negativeTitles: [1, 'Track 1', 'Track 1', 'Track 2'],
  });

  assert.equal(result.ok, true);
  assert.equal(result.value.userId, 'anonymous');
  assert.equal(result.value.limit, 8);
  assert.equal(result.value.seedSongId, '');
  assert.equal(result.value.excludedSongIds.length, 100);
  assert.deepEqual(result.value.negativeTitles, ['Track 1', 'Track 2']);
});

test('validators reject prototype-pollution keys without mutating Object.prototype', () => {
  const bodies = [
    JSON.parse('{"__proto__":{"polluted":true},"limit":20}'),
    JSON.parse('{"constructor":{"prototype":{"polluted":true}}}'),
    JSON.parse('{"currentQueueIds":[{"__proto__":{"polluted":true}}]}'),
  ];

  for (const body of bodies) {
    for (const validator of [validateAutoplayBody, validateRecommendationsBody, validateMixesBody, validateFeedbackBody]) {
      assert.equal(validator(body).ok, false);
    }
  }

  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('validateRecommendationsBody allowlists playlist types and bounds lists', () => {
  const result = validateRecommendationsBody({
    userId: 'anon_1',
    limit: 99,
    type: '../../etc/passwd',
    language: 'Hindi',
    dislikedSongIds: ['s1', 's2'],
    sessionHistory: [{ id: 's1', title: 'Track', artist: 'Artist' }, null, 'nope'],
  });

  assert.equal(result.ok, true);
  assert.equal(result.value.userId, 'anon_1');
  assert.equal(result.value.limit, 25);
  assert.equal(result.value.type, 'for-you');
  assert.equal(result.value.language, 'Hindi');
  assert.deepEqual(result.value.dislikedSongIds, ['s1', 's2']);
  assert.equal(result.value.sessionHistory.length, 1);
  assert.equal(validateRecommendationsBody({ type: 'mood' }).value.type, 'mood');
});

test('validateMixesBody keeps only safe strings ahead of the AI prompt', () => {
  const result = validateMixesBody({
    limit: 'not-a-number',
    negativeTitles: Array.from({ length: 100 }, (_, index) => `title-${index}`).concat({ evil: true }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.value.limit, 15);
  assert.equal(result.value.negativeTitles.length, 25);
  assert.ok(result.value.negativeTitles.every((title) => typeof title === 'string'));
});

test('validateFeedbackBody derives a safe event type and rejects malformed ids', () => {
  const liked = validateFeedbackBody({ songId: { $gt: '' }, isLiked: false, eventType: { x: 1 } });
  assert.equal(liked.ok, true);
  assert.equal(liked.value.songId, '');
  assert.equal(liked.value.eventType, 'unlike');

  const nested = validateFeedbackBody({ song: { saavn_id: 'abc', id: 'abc' }, isLiked: true });
  assert.equal(nested.value.songId, 'abc');
  assert.equal(nested.value.eventType, 'like');

  const reason = validateFeedbackBody({ songId: 'abc', reason: 'r'.repeat(2000) });
  assert.equal(reason.value.reason.length, 256);

  assert.equal(validateFeedbackBody('nope').ok, false);
});

test('builders return degraded shapes instead of throwing on malformed bodies', async () => {
  assert.deepEqual(await buildAutoplay(null), { songs: [] });
  assert.deepEqual(await buildAutoplay('malformed'), { songs: [] });
  assert.deepEqual(await buildRecommendations([1, 2, 3]), { songs: [] });
  assert.deepEqual(await buildMixes(JSON.parse('{"__proto__":{"polluted":true}}')), { mixes: [] });
  assert.deepEqual(await recordFeedback({ songId: { nested: true } }), { ok: true });
});

test('recordFeedback ignores unsafe bodies and only records validated fields', async () => {
  const recorded = [];
  const deps = { store: { recordEvent: (event) => recorded.push(event) } };

  await recordFeedback(JSON.parse('{"__proto__":{"polluted":true},"songId":"s1"}'), deps);
  await recordFeedback({ songId: '', userId: 'user-1' }, deps);
  assert.equal(recorded.length, 0);

  await recordFeedback(
    { userId: 'user-1', songId: 's1', isLiked: false, mixKey: 'mood', reason: 'too loud' },
    deps
  );
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].userId, 'user-1');
  assert.equal(recorded[0].songSaavnId, 's1');
  assert.equal(recorded[0].eventType, 'unlike');
  assert.equal(recorded[0].context.mixKey, 'mood');
});

test('isAuthRequired is opt-in through DTUNES_REQUIRE_AUTH', () => {
  const previous = process.env.DTUNES_REQUIRE_AUTH;
  try {
    delete process.env.DTUNES_REQUIRE_AUTH;
    assert.equal(isAuthRequired(), false);
    process.env.DTUNES_REQUIRE_AUTH = '0';
    assert.equal(isAuthRequired(), false);
    process.env.DTUNES_REQUIRE_AUTH = '1';
    assert.equal(isAuthRequired(), true);
  } finally {
    if (previous === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = previous;
  }
});

test('verifySupabaseJwt calls the Supabase user endpoint with the bearer token', async () => {
  const fetchImpl = fakeFetchFactory(jsonResponse({ id: 'user-123' }));

  const userId = await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, {
    fetch: fetchImpl,
    supabaseUrl: 'https://project.supabase.co/',
    apikey: 'anon-key',
  });

  assert.equal(userId, 'user-123');
  assert.equal(fetchImpl.tracker.calls.length, 1);
  assert.equal(fetchImpl.tracker.calls[0].url, 'https://project.supabase.co/auth/v1/user');
  assert.equal(fetchImpl.tracker.calls[0].init.method, 'GET');
  assert.equal(fetchImpl.tracker.calls[0].init.headers.Authorization, `Bearer ${VALID_TOKEN}`);
  assert.equal(fetchImpl.tracker.calls[0].init.headers.apikey, 'anon-key');
});

test('verifySupabaseJwt returns null for missing or malformed authorization headers', async () => {
  const fetchImpl = fakeFetchFactory(jsonResponse({ id: 'user-123' }));
  const options = { fetch: fetchImpl, supabaseUrl: 'https://project.supabase.co' };

  assert.equal(await verifySupabaseJwt(undefined, options), null);
  assert.equal(await verifySupabaseJwt('', options), null);
  assert.equal(await verifySupabaseJwt('Basic abc', options), null);
  assert.equal(await verifySupabaseJwt('Bearer short', options), null);
  assert.equal(await verifySupabaseJwt(`Bearer ${'a'.repeat(9000)}`, options), null);
  assert.equal(await verifySupabaseJwt({ token: VALID_TOKEN }, options), null);
  assert.equal(fetchImpl.tracker.calls.length, 0);
});

test('verifySupabaseJwt returns null when Supabase is unavailable or rejects the token', async () => {
  const options = { supabaseUrl: 'https://project.supabase.co' };

  assert.equal(
    await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, { ...options, fetch: fakeFetchFactory(jsonResponse({ id: 'u1' }, false)) }),
    null
  );
  assert.equal(
    await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, { ...options, fetch: fakeFetchFactory(new Error('network down')) }),
    null
  );
  assert.equal(
    await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, {
      ...options,
      fetch: fakeFetchFactory({ ok: true, json: async () => { throw new Error('bad json'); } }),
    }),
    null
  );
  assert.equal(
    await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, { ...options, fetch: fakeFetchFactory(jsonResponse({ id: 42 })) }),
    null
  );
});

test('verifySupabaseJwt falls back to the project defaults and never logs the token', async () => {
  const previousUrl = process.env.SUPABASE_URL;
  const previousLog = console.log;
  const previousWarn = console.warn;
  const previousError = console.error;
  const logs = [];
  const capture = (...args) => logs.push(args.join(' '));

  try {
    delete process.env.SUPABASE_URL;
    console.log = capture;
    console.warn = capture;
    console.error = capture;

    const fetchImpl = fakeFetchFactory(jsonResponse({ id: 'user-123' }));
    // Vercel does not set SUPABASE_URL for this project, so the module uses the
    // same project defaults as the other Supabase-backed libs and still verifies.
    assert.equal(await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, { fetch: fetchImpl }), 'user-123');
    const defaultCall = fetchImpl.tracker.calls[0];
    assert.equal(defaultCall.url, 'https://gmwieijbrrztukqpfwkg.supabase.co/auth/v1/user');
    assert.equal(defaultCall.init.headers.apikey, 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE');
    const before = fetchImpl.tracker.calls.length;
    assert.equal(await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, { fetch: fetchImpl, supabaseUrl: '   ' }), null);
    assert.equal(fetchImpl.tracker.calls.length, before);
    assert.equal(logs.some((line) => line.includes(VALID_TOKEN)), false);
  } finally {
    console.log = previousLog;
    console.warn = previousWarn;
    console.error = previousError;
    if (previousUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previousUrl;
  }
});

function sendHttpRequest(port, method, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      method,
      path: reqPath,
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('getAllowedOrigins and resolveAllowedOrigin enforce explicit allowlist and opt-in localhost dev origins', () => {
  assert.deepEqual(getAllowedOrigins({}), ['https://tunes.d-verse.in']);
  assert.deepEqual(getAllowedOrigins({ DTUNES_ALLOWED_ORIGINS: '  * , not-a-url  ' }), ['https://tunes.d-verse.in']);

  assert.equal(resolveAllowedOrigin('https://tunes.d-verse.in', { env: {} }), 'https://tunes.d-verse.in');
  assert.equal(resolveAllowedOrigin('https://untrusted.example', { env: {} }), null);
  assert.equal(resolveAllowedOrigin('https://tunes.d-verse.in.evil.com', { env: {} }), null);
  assert.equal(resolveAllowedOrigin('http://localhost:3000', { env: {} }), null);
  assert.equal(resolveAllowedOrigin('http://127.0.0.1:3000', { env: {} }), null);
  assert.equal(resolveAllowedOrigin('*', { env: {} }), null);

  const devEnv = {
    DTUNES_ALLOWED_ORIGINS: 'https://tunes.d-verse.in, http://localhost:*, http://127.0.0.1:*, *',
  };
  assert.equal(resolveAllowedOrigin('https://tunes.d-verse.in', { env: devEnv }), 'https://tunes.d-verse.in');
  assert.equal(resolveAllowedOrigin('http://localhost:3000', { env: devEnv }), 'http://localhost:3000');
  assert.equal(resolveAllowedOrigin('http://127.0.0.1:5173', { env: devEnv }), 'http://127.0.0.1:5173');
  assert.equal(resolveAllowedOrigin('http://localhost.evil.com:3000', { env: devEnv }), null);
  assert.equal(resolveAllowedOrigin('https://untrusted.example', { env: devEnv }), null);
});

test('buildCorsHeaders and mergeVaryHeader omit wildcard ACAO and never reflect requested headers', () => {
  assert.equal(mergeVaryHeader('Accept-Encoding', 'Origin', 'accept-encoding'), 'Accept-Encoding, Origin');

  const untrusted = buildCorsHeaders('https://untrusted.example', {
    preflight: true,
    env: {},
  });
  assert.equal(untrusted['access-control-allow-origin'], undefined);
  assert.equal(untrusted['access-control-allow-headers'], ALLOWED_CORS_HEADERS);
  assert.equal(untrusted['access-control-allow-methods'], ALLOWED_CORS_METHODS);
  assert.ok(ALLOWED_CORS_METHODS.split(',').map((m) => m.trim()).includes('HEAD'));
  assert.ok(ALLOWED_CORS_HEADERS.split(',').map((h) => h.trim()).includes('Range'));
  assert.ok(ALLOWED_CORS_HEADERS.split(',').map((h) => h.trim()).includes('If-Range'));
  assert.equal(untrusted.vary, 'Origin');

  const trusted = buildCorsHeaders('https://tunes.d-verse.in', {
    existingVary: 'Accept-Encoding',
    env: {},
  });
  assert.equal(trusted['access-control-allow-origin'], 'https://tunes.d-verse.in');
  assert.equal(trusted.vary, 'Accept-Encoding, Origin');

  const secHeaders = buildSecurityHeaders();
  assert.ok(secHeaders['content-security-policy'].includes("frame-ancestors 'none'"));
  assert.equal(secHeaders['x-frame-options'], 'DENY');
  assert.equal(secHeaders['x-content-type-options'], 'nosniff');
  assert.equal(secHeaders['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.ok(secHeaders['strict-transport-security'].includes('max-age=31536000'));
  assert.equal(secHeaders['cross-origin-opener-policy'], 'same-origin-allow-popups');
});

test('server.js enforces CORS allowlist on API routes and security headers on HTML routes', async (t) => {
  const previousOrigins = process.env.DTUNES_ALLOWED_ORIGINS;
  delete process.env.DTUNES_ALLOWED_ORIGINS;

  const server = serverHandler.createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (previousOrigins === undefined) delete process.env.DTUNES_ALLOWED_ORIGINS;
    else process.env.DTUNES_ALLOWED_ORIGINS = previousOrigins;
  });

  const optUntrusted = await sendHttpRequest(port, 'OPTIONS', '/api/music/recommendations', {
    Origin: 'https://untrusted.example',
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'X-Inert-Marker-Header',
  });
  assert.equal(optUntrusted.statusCode, 204);
  assert.equal(optUntrusted.headers['access-control-allow-origin'], undefined);
  assert.notEqual(optUntrusted.headers['access-control-allow-origin'], '*');
  assert.equal(
    String(optUntrusted.headers['access-control-allow-headers'] || '').includes('X-Inert-Marker-Header'),
    false
  );
  assert.equal(optUntrusted.headers['access-control-allow-headers'], ALLOWED_CORS_HEADERS);
  assert.match(String(optUntrusted.headers.vary || ''), /\bOrigin\b/i);

  const optTrusted = await sendHttpRequest(port, 'OPTIONS', '/api/music/recommendations', {
    Origin: 'https://tunes.d-verse.in',
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'Content-Type, X-Inert-Marker-Header',
  });
  assert.equal(optTrusted.statusCode, 204);
  assert.equal(optTrusted.headers['access-control-allow-origin'], 'https://tunes.d-verse.in');
  assert.equal(optTrusted.headers['access-control-allow-methods'], ALLOWED_CORS_METHODS);
  assert.equal(optTrusted.headers['access-control-allow-headers'], ALLOWED_CORS_HEADERS);
  assert.match(String(optTrusted.headers.vary || ''), /\bOrigin\b/i);

  const optStreamProxy = await sendHttpRequest(port, 'OPTIONS', '/api/catalog/stream-proxy', {
    Origin: 'https://tunes.d-verse.in',
    'Access-Control-Request-Method': 'HEAD',
    'Access-Control-Request-Headers': 'Range, If-Range',
  });
  assert.equal(optStreamProxy.statusCode, 204);
  assert.equal(optStreamProxy.headers['access-control-allow-origin'], 'https://tunes.d-verse.in');
  assert.notEqual(optStreamProxy.headers['access-control-allow-origin'], '*');
  assert.ok(String(optStreamProxy.headers['access-control-allow-methods'] || '').includes('HEAD'));
  assert.ok(String(optStreamProxy.headers['access-control-allow-headers'] || '').includes('Range'));
  assert.ok(String(optStreamProxy.headers['access-control-allow-headers'] || '').includes('If-Range'));
  assert.match(String(optStreamProxy.headers.vary || ''), /\bOrigin\b/i);

  const lyricsUntrusted = await sendHttpRequest(port, 'GET', '/api/music/lyrics', {
    Origin: 'https://untrusted.example',
  });
  assert.equal(lyricsUntrusted.statusCode, 400);
  assert.equal(lyricsUntrusted.headers['access-control-allow-origin'], undefined);
  assert.notEqual(lyricsUntrusted.headers['access-control-allow-origin'], '*');
  assert.match(String(lyricsUntrusted.headers.vary || ''), /\bOrigin\b/i);

  const lyricsTrusted = await sendHttpRequest(port, 'GET', '/api/music/lyrics', {
    Origin: 'https://tunes.d-verse.in',
  });
  assert.equal(lyricsTrusted.statusCode, 400);
  assert.equal(lyricsTrusted.headers['access-control-allow-origin'], 'https://tunes.d-verse.in');
  assert.match(String(lyricsTrusted.headers.vary || ''), /\bOrigin\b/i);

  for (const pagePath of ['/', '/auth.html']) {
    const pageRes = await sendHttpRequest(port, 'GET', pagePath, {
      Origin: 'https://untrusted.example',
    });
    assert.equal(pageRes.statusCode, 200);
    assert.equal(pageRes.headers['access-control-allow-origin'], undefined);
    assert.ok(String(pageRes.headers['content-security-policy'] || '').includes("frame-ancestors 'none'"));
    assert.equal(pageRes.headers['x-frame-options'], 'DENY');
    assert.equal(pageRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(pageRes.headers['referrer-policy'], 'strict-origin-when-cross-origin');
    assert.ok(String(pageRes.headers['strict-transport-security'] || '').includes('max-age='));
    assert.equal(pageRes.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
    assert.ok(String(pageRes.headers['permissions-policy'] || '').includes('identity-credentials-get='));
  }
});

test('api/index.js wrapper applies allowlist CORS headers without wildcards', async () => {
  const previousOrigins = process.env.DTUNES_ALLOWED_ORIGINS;
  delete process.env.DTUNES_ALLOWED_ORIGINS;

  const createMockRes = () => {
    const headers = {};
    return {
      statusCode: 200,
      headers,
      body: '',
      setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
      getHeader(k) { return headers[String(k).toLowerCase()]; },
      writeHead(code, hdrs) {
        this.statusCode = code;
        if (hdrs && typeof hdrs === 'object') {
          for (const [k, v] of Object.entries(hdrs)) headers[String(k).toLowerCase()] = v;
        }
      },
      end(chunk) { if (chunk) this.body += chunk.toString(); },
    };
  };

  try {
    const optRes = createMockRes();
    await vercelApiHandler({
      method: 'OPTIONS',
      url: '/api/music/recommendations',
      headers: {
        host: 'tunes.d-verse.in',
        origin: 'https://untrusted.example',
        'access-control-request-headers': 'X-Inert-Marker-Header',
      },
    }, optRes);
    assert.equal(optRes.statusCode, 204);
    assert.equal(optRes.headers['access-control-allow-origin'], undefined);
    assert.equal(optRes.headers['access-control-allow-methods'], ALLOWED_CORS_METHODS);
    assert.equal(optRes.headers['access-control-allow-headers'], ALLOWED_CORS_HEADERS);
    assert.match(String(optRes.headers.vary || ''), /\bOrigin\b/i);

    const optStreamProxyRes = createMockRes();
    await vercelApiHandler({
      method: 'OPTIONS',
      url: '/api/catalog/stream-proxy',
      headers: {
        host: 'tunes.d-verse.in',
        origin: 'https://tunes.d-verse.in',
        'access-control-request-method': 'HEAD',
        'access-control-request-headers': 'Range, If-Range',
      },
    }, optStreamProxyRes);
    assert.equal(optStreamProxyRes.statusCode, 204);
    assert.equal(optStreamProxyRes.headers['access-control-allow-origin'], 'https://tunes.d-verse.in');
    assert.notEqual(optStreamProxyRes.headers['access-control-allow-origin'], '*');
    assert.equal(optStreamProxyRes.headers['access-control-allow-methods'], ALLOWED_CORS_METHODS);
    assert.equal(optStreamProxyRes.headers['access-control-allow-headers'], ALLOWED_CORS_HEADERS);
    assert.ok(String(optStreamProxyRes.headers['access-control-allow-methods'] || '').includes('HEAD'));
    assert.ok(String(optStreamProxyRes.headers['access-control-allow-headers'] || '').includes('Range'));
    assert.ok(String(optStreamProxyRes.headers['access-control-allow-headers'] || '').includes('If-Range'));
    assert.match(String(optStreamProxyRes.headers.vary || ''), /\bOrigin\b/i);

    const trustedRes = createMockRes();
    await vercelApiHandler({
      method: 'GET',
      url: '/api/music/lyrics',
      headers: {
        host: 'tunes.d-verse.in',
        origin: 'https://tunes.d-verse.in',
      },
    }, trustedRes);
    assert.equal(trustedRes.statusCode, 400);
    assert.equal(trustedRes.headers['access-control-allow-origin'], 'https://tunes.d-verse.in');
    assert.match(String(trustedRes.headers.vary || ''), /\bOrigin\b/i);

    const untrustedRes = createMockRes();
    await vercelApiHandler({
      method: 'GET',
      url: '/api/music/lyrics',
      headers: {
        host: 'tunes.d-verse.in',
        origin: 'https://untrusted.example',
      },
    }, untrustedRes);
    assert.equal(untrustedRes.statusCode, 400);
    assert.equal(untrustedRes.headers['access-control-allow-origin'], undefined);
    assert.match(String(untrustedRes.headers.vary || ''), /\bOrigin\b/i);
  } finally {
    if (previousOrigins === undefined) delete process.env.DTUNES_ALLOWED_ORIGINS;
    else process.env.DTUNES_ALLOWED_ORIGINS = previousOrigins;
  }
});

test('vercel.json omits wildcard Access-Control-Allow-Origin and enforces global security headers', () => {
  const vercelConfig = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8')
  );
  const allHeaders = (vercelConfig.headers || []).flatMap((rule) => rule.headers || []);
  const wildcardAcao = allHeaders.find(
    (h) => String(h.key).toLowerCase() === 'access-control-allow-origin' && String(h.value).trim() === '*'
  );
  assert.equal(wildcardAcao, undefined);

  const globalRule = (vercelConfig.headers || []).find((rule) => rule.source === '/(.*)');
  assert.ok(globalRule, 'global /(.*) header rule must exist');
  const globalMap = new Map(globalRule.headers.map((h) => [String(h.key).toLowerCase(), h.value]));

  assert.equal(globalMap.get('access-control-allow-origin'), undefined);
  assert.equal(globalMap.get('content-security-policy'), CONTENT_SECURITY_POLICY);
  assert.ok(String(globalMap.get('content-security-policy')).includes("frame-ancestors 'none'"));
  assert.equal(globalMap.get('x-frame-options'), 'DENY');
  assert.equal(globalMap.get('x-content-type-options'), 'nosniff');
  assert.equal(globalMap.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.ok(String(globalMap.get('strict-transport-security')).includes('max-age=31536000'));
  assert.equal(globalMap.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  assert.ok(String(globalMap.get('permissions-policy')).includes('identity-credentials-get='));

  const apiRule = (vercelConfig.headers || []).find((rule) => rule.source === '/api/(.*)');
  assert.ok(apiRule, '/api/(.*) header rule must exist');
  const apiMap = new Map(apiRule.headers.map((h) => [String(h.key).toLowerCase(), h.value]));
  assert.equal(apiMap.get('access-control-allow-origin'), undefined);
  assert.equal(apiMap.get('access-control-allow-methods'), ALLOWED_CORS_METHODS);
  assert.equal(apiMap.get('access-control-allow-headers'), ALLOWED_CORS_HEADERS);
  assert.ok(String(apiMap.get('access-control-allow-methods')).split(',').map((m) => m.trim()).includes('HEAD'));
  assert.ok(String(apiMap.get('access-control-allow-headers')).split(',').map((h) => h.trim()).includes('Range'));
  assert.ok(String(apiMap.get('access-control-allow-headers')).split(',').map((h) => h.trim()).includes('If-Range'));

  const apiFnConfig = vercelConfig.functions && vercelConfig.functions['api/index.js'];
  assert.ok(apiFnConfig && typeof apiFnConfig.maxDuration === 'number', 'vercel.json must configure functions["api/index.js"].maxDuration');
  assert.ok(
    apiFnConfig.maxDuration * 1000 > STREAM_FETCH_TIMEOUT_MS,
    `functions["api/index.js"].maxDuration (${apiFnConfig.maxDuration}s) must exceed STREAM_FETCH_TIMEOUT_MS (${STREAM_FETCH_TIMEOUT_MS}ms)`
  );
});

test('CONTENT_SECURITY_POLICY connect-src allows Cloudflare probe and all allowlisted audio CDN hosts', () => {
  const directives = CONTENT_SECURITY_POLICY.split(';').map((part) => part.trim());
  const connectSrcDirective = directives.find((part) => part.startsWith('connect-src '));
  assert.ok(connectSrcDirective, 'connect-src directive must exist');

  const connectSrcTokens = new Set(connectSrcDirective.split(/\s+/).slice(1));
  assert.ok(
    connectSrcTokens.has('https://www.cloudflare.com'),
    'connect-src must allow https://www.cloudflare.com for connectivity fallback probes'
  );

  for (const suffix of ALLOWED_AUDIO_CDN_SUFFIXES) {
    assert.ok(
      connectSrcTokens.has(`https://${suffix}`),
      `connect-src must allow apex origin https://${suffix}`
    );
    assert.ok(
      connectSrcTokens.has(`https://*.${suffix}`),
      `connect-src must allow wildcard subdomain origin https://*.${suffix}`
    );
  }
});

test('CONTENT_SECURITY_POLICY and vercel.json enforce strict script-src/style-src without unsafe-inline or public CORS proxies', () => {
  const vercelConfig = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8')
  );
  const globalRule = (vercelConfig.headers || []).find((rule) => rule.source === '/(.*)');
  assert.ok(globalRule, 'global /(.*) header rule must exist');
  const vercelCsp = globalRule.headers.find(
    (h) => String(h.key).toLowerCase() === 'content-security-policy'
  )?.value;

  assert.equal(vercelCsp, CONTENT_SECURITY_POLICY, 'vercel.json CSP must match CONTENT_SECURITY_POLICY byte-for-byte');

  for (const [label, policy] of [
    ['lib/apiSecurity.js', CONTENT_SECURITY_POLICY],
    ['vercel.json', vercelCsp],
  ]) {
    const directives = new Map(
      String(policy)
        .split(';')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const tokens = part.split(/\s+/);
          return [tokens[0].toLowerCase(), new Set(tokens.slice(1))];
        })
    );

    const scriptSrc = directives.get('script-src');
    assert.ok(scriptSrc, `${label}: script-src directive must exist`);
    assert.equal(scriptSrc.has("'unsafe-inline'"), false, `${label}: script-src must exclude 'unsafe-inline'`);
    assert.equal(scriptSrc.has("'unsafe-eval'"), false, `${label}: script-src must exclude 'unsafe-eval'`);
    assert.equal(scriptSrc.has('https:'), false, `${label}: script-src must exclude wildcard https:`);

    const styleSrc = directives.get('style-src');
    assert.ok(styleSrc, `${label}: style-src directive must exist`);
    assert.equal(styleSrc.has("'unsafe-inline'"), false, `${label}: style-src must exclude 'unsafe-inline'`);

    const connectSrc = directives.get('connect-src');
    assert.ok(connectSrc, `${label}: connect-src directive must exist`);
    for (const proxyOrigin of [
      'https://api.allorigins.win',
      'https://api.codetabs.com',
      'https://corsproxy.io',
    ]) {
      assert.equal(
        connectSrc.has(proxyOrigin),
        false,
        `${label}: connect-src must exclude public CORS proxy ${proxyOrigin}`
      );
    }
  }

  // Verify Spotify importer does not reference public CORS proxies
  const spotifySrc = fs.readFileSync(path.join(__dirname, '..', 'src/js/spotify.js'), 'utf8');
  for (const proxyHost of ['api.allorigins.win', 'api.codetabs.com', 'corsproxy.io']) {
    assert.equal(
      spotifySrc.includes(proxyHost),
      false,
      `src/js/spotify.js must not reference public CORS proxy ${proxyHost}`
    );
  }

  // Verify web HTML routes have no inline executable <script>, no <style>, and no inline event handler attributes
  const htmlRoutes = [
    'index.html',
    'auth.html',
    'auth/index.html',
    'wrapped/index.html',
    'about/index.html',
    'downloads/index.html',
    'feedback/index.html',
    'privacy_policy/index.html',
    'new-year.html',
  ];
  for (const relPath of htmlRoutes) {
    const html = fs.readFileSync(path.join(__dirname, '..', relPath), 'utf8');
    const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(
      (m) => !/\bsrc\s*=/i.test(m[1]) && !/application\/ld\+json/i.test(m[1])
    );
    assert.equal(inlineScripts.length, 0, `${relPath} must not contain inline executable <script> blocks`);
    assert.equal(/<style\b/i.test(html), false, `${relPath} must not contain inline <style> blocks`);
    assert.equal(/\bon[a-z]+\s*=\s*["']/i.test(html), false, `${relPath} must not contain inline event handler attributes`);
    assert.equal(/\bstyle\s*=\s*["']/i.test(html), false, `${relPath} must not contain inline style attributes`);
  }

  // Verify server-rendered unsubscribe HTML page also obeys strict CSP (no inline styles/scripts/handlers)
  const { renderUnsubscribePage } = require('../lib/emailService');
  const unsubHtml = renderUnsubscribePage({ ok: true, message: 'Unsubscribed.' });
  assert.equal(/<script\b/i.test(unsubHtml), false, 'renderUnsubscribePage must not contain inline <script> blocks');
  assert.equal(/<style\b/i.test(unsubHtml), false, 'renderUnsubscribePage must not contain inline <style> blocks');
  assert.equal(/\bon[a-z]+\s*=\s*["']/i.test(unsubHtml), false, 'renderUnsubscribePage must not contain inline event handler attributes');
  assert.equal(/\bstyle\s*=\s*["']/i.test(unsubHtml), false, 'renderUnsubscribePage must not contain inline style attributes');
  assert.ok(unsubHtml.includes('/src/css/unsubscribe.css'), 'renderUnsubscribePage must link external stylesheet');
});

function getEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function sendRawHttpRequest(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.write(rawRequest);
    });
    sock.setTimeout(5000, () => {
      sock.destroy(new Error('Raw HTTP request timed out'));
    });
    sock.on('data', (chunk) => chunks.push(chunk));
    sock.on('error', reject);
    sock.on('end', () => {
      const responseText = Buffer.concat(chunks).toString('utf8');
      const separatorIndex = responseText.indexOf('\r\n\r\n');
      const headerBlock = separatorIndex === -1 ? responseText : responseText.slice(0, separatorIndex);
      const body = separatorIndex === -1 ? '' : responseText.slice(separatorIndex + 4);
      const statusLine = headerBlock.split('\r\n')[0] || '';
      const statusMatch = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/);
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
      resolve({ statusCode, statusLine, headers: headerBlock, body });
    });
  });
}

function startStandaloneServer(port) {
  return new Promise((resolve, reject) => {
    const serverPath = path.join(__dirname, '..', 'server.js');
    const child = spawn(process.execPath, [serverPath], {
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`Timed out waiting for standalone server to start. stderr: ${stderr}`));
    }, 5000);

    child.stdout.on('data', (chunk) => {
      if (!settled && chunk.toString('utf8').includes('listening on')) {
        settled = true;
        clearTimeout(timer);
        resolve(child);
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Standalone server exited early (code=${code}, signal=${signal}). stderr: ${stderr}`));
    });
  });
}

test('standalone server returns HTTP 400 on malformed Host or request URL without crashing', async () => {
  const port = await getEphemeralPort();
  const child = await startStandaloneServer(port);

  try {
    const badHostRes = await sendRawHttpRequest(
      port,
      'GET / HTTP/1.1\r\nHost: invalid:port:extra\r\nConnection: close\r\n\r\n'
    );
    assert.equal(badHostRes.statusCode, 400);
    assert.deepEqual(JSON.parse(badHostRes.body), { error: 'Invalid request URL' });
    assert.equal(child.exitCode, null);

    const badTargetRes = await sendRawHttpRequest(
      port,
      'GET http://[::1 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'
    );
    assert.equal(badTargetRes.statusCode, 400);
    assert.deepEqual(JSON.parse(badTargetRes.body), { error: 'Invalid request URL' });
    assert.equal(child.exitCode, null);

    const noHostRes = await sendRawHttpRequest(
      port,
      'GET / HTTP/1.0\r\n\r\n'
    );
    assert.equal(noHostRes.statusCode, 200);

    const okRes = await sendRawHttpRequest(
      port,
      `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(child.exitCode, null);
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await exited;
    }
  }
});

test('exported handler returns HTTP 400 on malformed Host header', async () => {
  let statusCode = null;
  let headers = null;
  let body = null;
  const req = {
    method: 'GET',
    url: '/api/music/recommendations',
    headers: { host: 'invalid:port:extra' },
  };
  const res = {
    writeHead(status, hdrs) {
      statusCode = status;
      headers = hdrs;
    },
    end(payload) {
      body = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload || '');
    },
  };

  await serverHandler(req, res);
  assert.equal(statusCode, 400);
  assert.equal(headers['content-type'], 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(body), { error: 'Invalid request URL' });
});
