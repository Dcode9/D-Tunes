'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const {
  validateUserFeedbackBody,
  FEEDBACK_MAX_BODY_BYTES,
} = require('../lib/apiSecurity');
const feedbackService = require('../lib/feedbackService');
const serverHandler = require('../server');

const ROOT = path.resolve(__dirname, '..');

function createMockReq({ method = 'POST', url = '/api/feedback', headers = {}, body = '', remoteAddress = '127.0.0.1' } = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { host: 'localhost:3000', ...headers };
  stream.socket = { remoteAddress };
  return stream;
}

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: Buffer.alloc(0),
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(payload) {
      this.writableEnded = true;
      this.body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8');
    },
    json() {
      return JSON.parse(this.body.toString('utf8'));
    },
  };
}

test('validateUserFeedbackBody: rejects missing, empty, oversized, and malformed payloads', () => {
  assert.equal(validateUserFeedbackBody(null).ok, false);
  assert.equal(validateUserFeedbackBody([]).ok, false);
  assert.equal(validateUserFeedbackBody({}).ok, false);
  assert.equal(validateUserFeedbackBody({ message: '   ' }).ok, false);
  assert.equal(validateUserFeedbackBody({ message: 'a'.repeat(2001) }).ok, false);
  assert.equal(
    validateUserFeedbackBody(JSON.parse('{"message":"hi","__proto__":{"polluted":true}}')).ok,
    false
  );
  assert.equal(validateUserFeedbackBody({ message: 'ok', name: 'n'.repeat(121) }).ok, false);
  assert.equal(validateUserFeedbackBody({ message: 'ok', email: 'e'.repeat(255) }).ok, false);
  assert.equal(validateUserFeedbackBody({ message: 'ok', email: 'not-an-email' }).ok, false);
  assert.equal(validateUserFeedbackBody({ message: 'ok', category: 'unknown_cat' }).ok, false);
  assert.equal(validateUserFeedbackBody({ message: 'ok', rating: 0 }).ok, false);
  assert.equal(validateUserFeedbackBody({ message: 'ok', rating: 6 }).ok, false);
  assert.equal(validateUserFeedbackBody({ message: 'ok', rating: 3.5 }).ok, false);
  assert.equal(validateUserFeedbackBody({ message: 'ok', app_version: 'v'.repeat(65) }).ok, false);
});

test('validateUserFeedbackBody: accepts valid payload, strips control chars, and omits client user_id', () => {
  const res = validateUserFeedbackBody(
    {
      user_id: '33333333-3333-3333-3333-333333333333',
      userId: '33333333-3333-3333-3333-333333333333',
      name: '  Alice\u0000  ',
      email: 'alice@example.com',
      category: 'AI_SAFETY',
      rating: '5',
      message: '  Great app!\nLove the mixes.  ',
      user_agent: 'u'.repeat(600),
      app_version: '1.5.0-web',
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.value.name, 'Alice');
  assert.equal(res.value.email, 'alice@example.com');
  assert.equal(res.value.category, 'ai_safety');
  assert.equal(res.value.rating, 5);
  assert.equal(res.value.message, 'Great app!\nLove the mixes.');
  assert.equal(res.value.user_agent.length, 512);
  assert.equal(res.value.app_version, '1.5.0-web');
  assert.equal(res.value.user_id, undefined);
  assert.equal(res.value.userId, undefined);
});

test('feedbackService.submitFeedback: ignores spoofed user_id for anonymous callers and persists user_id=null', async () => {
  const inserted = [];
  const result = await feedbackService.submitFeedback(
    {
      user_id: '33333333-3333-3333-3333-333333333333',
      category: 'general',
      rating: 4,
      message: 'Anonymous feedback attempt with spoofed user_id',
    },
    { authorization: undefined, userAgent: 'TestAgent/1.0' },
    {
      insertFeedback: async (row) => {
        inserted.push(row);
      },
    }
  );

  assert.equal(result.ok, true);
  assert.equal(result.status, 201);
  assert.equal(result.authenticated, false);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].user_id, null);
  assert.equal(inserted[0].user_agent, 'TestAgent/1.0');
});

test('feedbackService.submitFeedback: derives user_id exclusively from verified JWT', async () => {
  const verifiedUuid = '11111111-1111-1111-1111-111111111111';
  const spoofedUuid = '22222222-2222-2222-2222-222222222222';
  const inserted = [];

  const result = await feedbackService.submitFeedback(
    {
      user_id: spoofedUuid,
      category: 'feature_request',
      rating: 5,
      message: 'Please add gapless playback!',
    },
    { authorization: 'Bearer valid.jwt.token.value.1234567890' },
    {
      verifyJwt: async () => verifiedUuid,
      insertFeedback: async (row) => {
        inserted.push(row);
      },
    }
  );

  assert.equal(result.ok, true);
  assert.equal(result.status, 201);
  assert.equal(result.authenticated, true);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].user_id, verifiedUuid);
});

test('feedbackService.submitFeedback: writes via service_role and returns 503 when unconfigured', async () => {
  const unconfigured = await feedbackService.submitFeedback(
    { message: 'Valid feedback', category: 'general', rating: 5 },
    {},
    { serviceRoleKey: '' }
  );
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.status, 503);

  const calls = [];
  const configured = await feedbackService.submitFeedback(
    { message: 'Persisted via service_role', category: 'bug_report', rating: 3 },
    {},
    {
      supabaseUrl: 'https://example.supabase.co',
      serviceRoleKey: 'srk_secret_test_key',
      fetch: async (url, req) => {
        calls.push({ url, req });
        return { ok: true, status: 201 };
      },
    }
  );

  assert.equal(configured.ok, true);
  assert.equal(configured.status, 201);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.supabase.co/rest/v1/dtunes_feedback');
  assert.equal(calls[0].req.headers.apikey, 'srk_secret_test_key');
  assert.equal(calls[0].req.headers.authorization, 'Bearer srk_secret_test_key');
  const sentBody = JSON.parse(calls[0].req.body);
  assert.equal(sentBody[0].user_id, null);
  assert.equal(sentBody[0].message, 'Persisted via service_role');
});

test('feedbackService.createFeedbackRateLimiter: enforces per-IP limits, resets after window, and bounds map size', () => {
  const limiter = feedbackService.createFeedbackRateLimiter({ max: 2, windowMs: 10000, maxIps: 3 });

  const t0 = 1000000;
  assert.equal(limiter.check('1.2.3.4', t0).allowed, true);
  assert.equal(limiter.check('1.2.3.4', t0 + 100).allowed, true);
  const blocked = limiter.check('1.2.3.4', t0 + 200);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 9 && blocked.retryAfterSeconds <= 10);

  // Different IP is unaffected.
  assert.equal(limiter.check('5.6.7.8', t0 + 200).allowed, true);

  // Window reset restores allowance.
  assert.equal(limiter.check('1.2.3.4', t0 + 10001).allowed, true);

  // Map size stays bounded to maxIps.
  limiter.check('9.9.9.1', t0 + 10002);
  limiter.check('9.9.9.2', t0 + 10003);
  assert.equal(limiter.size(), 3);
});

test('POST /api/feedback: enforces body size limit (413), validation (400), and per-IP rate limiting (429)', async () => {
  serverHandler.resetFeedbackRateLimit();

  // 1. Declared oversized Content-Length -> 413
  const oversizedReq = createMockReq({
    headers: { 'content-length': String(FEEDBACK_MAX_BODY_BYTES + 1) },
    body: '{}',
  });
  oversizedReq.socket = { remoteAddress: '203.0.113.10' };
  const oversizedRes = createMockRes();
  await serverHandler(oversizedReq, oversizedRes);
  assert.equal(oversizedRes.statusCode, 413);

  // 2. Invalid JSON -> 400
  const invalidJsonReq = createMockReq({
    headers: { 'content-type': 'application/json' },
    body: '{bad-json',
  });
  invalidJsonReq.socket = { remoteAddress: '203.0.113.11' };
  const invalidJsonRes = createMockRes();
  await serverHandler(invalidJsonReq, invalidJsonRes);
  assert.equal(invalidJsonRes.statusCode, 400);

  // 3. Per-IP rate limit -> 429 with Retry-After after 5 requests (even with rotating X-Forwarded-For)
  const ip = '203.0.113.99';
  for (let i = 0; i < 5; i += 1) {
    const req = createMockReq({
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${i + 1}` },
      body: { message: '' }, // invalid message -> 400, still consumes rate-limit budget
    });
    req.socket = { remoteAddress: ip };
    const res = createMockRes();
    await serverHandler(req, res);
    assert.equal(res.statusCode, 400);
  }

  const rateLimitedReq = createMockReq({
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.99' },
    body: { message: 'Sixth request should be rate-limited' },
  });
  rateLimitedReq.socket = { remoteAddress: ip };
  const rateLimitedRes = createMockRes();
  await serverHandler(rateLimitedReq, rateLimitedRes);
  assert.equal(rateLimitedRes.statusCode, 429);
  assert.ok(Number(rateLimitedRes.headers['retry-after']) >= 1);

  serverHandler.resetFeedbackRateLimit();
});

test('Migration 015 and frontend submission flows enforce RLS hardening and /api/feedback routing', () => {
  const migrationSql = fs.readFileSync(
    path.join(ROOT, 'db', 'migrations', '015_harden_dtunes_feedback_rls.sql'),
    'utf8'
  );
  assert.match(migrationSql, /drop policy if exists "Anyone can submit feedback" on public\.dtunes_feedback;/i);
  assert.match(migrationSql, /for insert\s+to anon\s+with check\s*\(\s*user_id is null/i);
  assert.match(migrationSql, /for all\s+to authenticated\s+using \(auth\.uid\(\) = user_id\)[\s\S]*with check \(auth\.uid\(\) = user_id\)/i);
  assert.match(migrationSql, /dtunes_feedback_name_length_chk/i);
  assert.match(migrationSql, /dtunes_feedback_email_length_chk/i);
  assert.match(migrationSql, /dtunes_feedback_category_length_chk/i);
  assert.match(migrationSql, /dtunes_feedback_rating_range_chk/i);
  assert.match(migrationSql, /dtunes_feedback_message_length_chk/i);
  assert.match(migrationSql, /dtunes_feedback_user_agent_length_chk/i);
  assert.match(migrationSql, /dtunes_feedback_app_version_length_chk/i);

  const feedbackHtml = fs.readFileSync(path.join(ROOT, 'feedback', 'index.html'), 'utf8');
  const feedbackJs = fs.readFileSync(path.join(ROOT, 'feedback', 'feedback.js'), 'utf8');
  assert.ok(feedbackHtml.includes('/feedback/feedback.js'), 'feedback/index.html must load external /feedback/feedback.js');
  assert.doesNotMatch(feedbackHtml, /supabase-js/, 'feedback/index.html must not load Supabase CDN script');
  assert.ok(feedbackJs.includes("fetch('/api/feedback'"), 'feedback/feedback.js must POST to /api/feedback');
  assert.doesNotMatch(feedbackHtml, /\.from\(['"]dtunes_feedback['"]\)/, 'feedback/index.html must not insert directly into Supabase');
  assert.doesNotMatch(feedbackJs, /\.from\(['"]dtunes_feedback['"]\)/, 'feedback/feedback.js must not insert directly into Supabase');

  const uiJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
  const postMatches = uiJs.match(/const endpoint = '\/api\/feedback';/g) || [];
  assert.equal(postMatches.length, 2, 'Both aiReportManager and reviewsManager must POST to /api/feedback');
});
