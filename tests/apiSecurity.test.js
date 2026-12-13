'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const serverHandler = require('../server');

const {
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

const {
  buildAutoplay,
  buildRecommendations,
  buildMixes,
  recordFeedback,
} = require('../lib/recommendationRoutes');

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

test('verifySupabaseJwt returns null without SUPABASE_URL and never logs the token', async () => {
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
    assert.equal(await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, { fetch: fetchImpl }), null);
    assert.equal(await verifySupabaseJwt(`Bearer ${VALID_TOKEN}`, { fetch: fetchImpl, supabaseUrl: '   ' }), null);
    assert.equal(fetchImpl.tracker.calls.length, 0);
    assert.equal(logs.some((line) => line.includes(VALID_TOKEN)), false);
  } finally {
    console.log = previousLog;
    console.warn = previousWarn;
    console.error = previousError;
    if (previousUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previousUrl;
  }
});

// Route-level JWT enforcement & IDOR protection tests
const http = require('node:http');
const fs = require('node:fs');
const vercelApiHandler = require('../api/index');
const jsonStore = require('../lib/jsonStore');

async function startTestServer(handler) {
  const srv = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => srv.close(resolve)),
  };
}

async function startMockSupabaseAuth(expectedToken, userId) {
  const srv = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/auth/v1/user') {
      if (req.headers.authorization === `Bearer ${expectedToken}`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: userId }));
        return;
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_token' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => srv.close(resolve)),
  };
}

test('routes reject unauthenticated requests targeting non-anonymous userId with 401 in default config', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  delete process.env.DTUNES_REQUIRE_AUTH;
  jsonStore.clearStoreCache();

  const srv = await startTestServer(serverHandler);
  try {
    const eventRes = await fetch(`${srv.baseUrl}/api/music/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: 'victim-user-1',
        eventType: 'like',
        songSaavnId: 'canary-song-1',
        song: { saavn_id: 'canary-song-1', title: 'Canary Track', artist: 'Canary Artist' },
      }),
    });
    assert.equal(eventRes.status, 401);

    const recalcRes = await fetch(`${srv.baseUrl}/api/music/recalculate-profile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'victim-user-1' }),
    });
    assert.equal(recalcRes.status, 401);

    const playlistRes = await fetch(`${srv.baseUrl}/api/music/playlist?userId=victim-user-1&type=recently-obsessed`);
    assert.equal(playlistRes.status, 401);

    const artistRadioRes = await fetch(`${srv.baseUrl}/api/music/artist-radio?artist=Canary%20Artist&userId=victim-user-1`);
    assert.equal(artistRadioRes.status, 401);

    const recsGetRes = await fetch(`${srv.baseUrl}/api/music/recommendations?userId=victim-user-1`);
    assert.equal(recsGetRes.status, 401);

    const recsPostRes = await fetch(`${srv.baseUrl}/api/music/recommendations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'victim-user-1' }),
    });
    assert.equal(recsPostRes.status, 401);

    const mixesRes = await fetch(`${srv.baseUrl}/api/music/mixes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'victim-user-1' }),
    });
    assert.equal(mixesRes.status, 401);

    const feedbackRes = await fetch(`${srv.baseUrl}/api/music/feedback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'victim-user-1', songId: 's1', isLiked: true }),
    });
    assert.equal(feedbackRes.status, 401);

    const autoplayGetRes = await fetch(`${srv.baseUrl}/api/music/autoplay?userId=victim-user-1`);
    assert.equal(autoplayGetRes.status, 401);

    const autoplayPostRes = await fetch(`${srv.baseUrl}/api/music/autoplay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'victim-user-1' }),
    });
    assert.equal(autoplayPostRes.status, 401);

    const wrappedRes = await fetch(`${srv.baseUrl}/api/music/wrapped-persona`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'victim-user-1', totalPlays: 10 }),
    });
    assert.equal(wrappedRes.status, 401);

    // Invalid Authorization header must return 401 even when DTUNES_REQUIRE_AUTH is unset
    const badBearerRes = await fetch(`${srv.baseUrl}/api/music/recalculate-profile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer invalid.jwt.token.value' },
      body: JSON.stringify({ userId: 'anonymous' }),
    });
    assert.equal(badBearerRes.status, 401);

    // Anonymous playback without userId or with userId='anonymous' still works when DTUNES_REQUIRE_AUTH is unset
    const anonEventRes = await fetch(`${srv.baseUrl}/api/music/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: 'anonymous',
        eventType: 'like',
        songSaavnId: 'anon-song-1',
        song: { saavn_id: 'anon-song-1', title: 'Anon Track', artist: 'Anon Artist' },
      }),
    });
    assert.equal(anonEventRes.status, 201);
    const anonEventBody = await anonEventRes.json();
    assert.equal(anonEventBody.event.user_id, 'anonymous');
  } finally {
    await srv.close();
    jsonStore.clearStoreCache();
    try { fs.rmSync(path.join('/tmp', 'data', 'recommendations.json'), { force: true }); } catch (_) {}
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test('with DTUNES_REQUIRE_AUTH=1, all user-scoped routes require a valid Supabase JWT and ignore client userId', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevUrl = process.env.SUPABASE_URL;
  const prevVercel = process.env.VERCEL;
  process.env.DTUNES_REQUIRE_AUTH = '1';
  process.env.VERCEL = '1';
  jsonStore.clearStoreCache();

  const mockAuth = await startMockSupabaseAuth(VALID_TOKEN, 'verified-user-42');
  process.env.SUPABASE_URL = mockAuth.url;
  const srv = await startTestServer(serverHandler);

  try {
    // Unauthenticated requests must all return 401
    const unauthEndpoints = [
      ['/api/music/playlist?userId=victim-user-1&type=recently-obsessed', { method: 'GET' }],
      ['/api/music/artist-radio?artist=Canary%20Artist&userId=victim-user-1', { method: 'GET' }],
      ['/api/music/playlist?type=late-night', { method: 'GET' }],
      ['/api/music/artist-radio?artist=Canary%20Artist', { method: 'GET' }],
      ['/api/music/recommendations', { method: 'GET' }],
      ['/api/music/autoplay', { method: 'GET' }],
      ['/api/music/wrapped-persona', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['/api/music/recalculate-profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['/api/music/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventType: 'like', songSaavnId: 's1' }) }],
    ];
    for (const [route, init] of unauthEndpoints) {
      const res = await fetch(`${srv.baseUrl}${route}`, init);
      assert.equal(res.status, 401, `expected 401 for unauthenticated ${route}`);
    }

    // Authenticated request with valid Bearer JWT succeeds and ignores spoofed userId
    const authEventRes = await fetch(`${srv.baseUrl}/api/music/event`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${VALID_TOKEN}`,
      },
      body: JSON.stringify({
        userId: 'victim-user-1',
        eventType: 'like',
        songSaavnId: 'verified-song-1',
        song: { saavn_id: 'verified-song-1', title: 'Verified Track', artist: 'Verified Artist' },
      }),
    });
    assert.equal(authEventRes.status, 201);
    const authEventBody = await authEventRes.json();
    assert.equal(authEventBody.event.user_id, 'verified-user-42');

    // Authenticated artist-radio returns 200 with private Cache-Control (never public)
    const radioRes = await fetch(`${srv.baseUrl}/api/music/artist-radio?artist=Verified%20Artist&userId=victim-user-1`, {
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
    });
    assert.equal(radioRes.status, 200);
    const cacheControl = radioRes.headers.get('cache-control') || '';
    assert.match(cacheControl, /no-store/i);
    assert.match(cacheControl, /private/i);
    assert.doesNotMatch(cacheControl, /public/i);
  } finally {
    await srv.close();
    await mockAuth.close();
    jsonStore.clearStoreCache();
    try { fs.rmSync(path.join('/tmp', 'data', 'recommendations.json'), { force: true }); } catch (_) {}
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test('api/index.js never sets public Cache-Control on /api/music/artist-radio', async () => {
  const prevAuth = process.env.DTUNES_REQUIRE_AUTH;
  const prevUrl = process.env.SUPABASE_URL;
  const prevVercel = process.env.VERCEL;
  process.env.DTUNES_REQUIRE_AUTH = '1';
  process.env.VERCEL = '1';

  const mockAuth = await startMockSupabaseAuth(VALID_TOKEN, 'verified-user-99');
  process.env.SUPABASE_URL = mockAuth.url;
  const srv = await startTestServer(vercelApiHandler);

  try {
    const res = await fetch(`${srv.baseUrl}/api/music/artist-radio?artist=Test`, {
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
    });
    assert.equal(res.status, 200);
    const cacheControl = res.headers.get('cache-control') || '';
    assert.match(cacheControl, /no-store/i);
    assert.match(cacheControl, /private/i);
    assert.doesNotMatch(cacheControl, /public/i);
  } finally {
    await srv.close();
    await mockAuth.close();
    if (prevAuth === undefined) delete process.env.DTUNES_REQUIRE_AUTH;
    else process.env.DTUNES_REQUIRE_AUTH = prevAuth;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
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
