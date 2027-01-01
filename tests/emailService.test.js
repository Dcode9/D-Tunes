'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sendWelcomeEmailForToken,
  unsubscribeByToken,
  renderWelcomeEmail,
  extractFirstName,
} = require('../lib/emailService');

test('extractFirstName pulls first token from user metadata', () => {
  assert.equal(extractFirstName({ user_metadata: { full_name: 'Dhairya Shah' } }), 'Dhairya');
  assert.equal(extractFirstName({ user_metadata: {} }), '');
});

test('renderWelcomeEmail produces escaped HTML and plain text fallback', () => {
  const result = renderWelcomeEmail({
    firstName: 'Dhairya <Admin>',
    unsubscribeUrl: 'https://tunes.d-verse.in/api/email/unsubscribe?token=abc123',
  });
  assert.match(result.subject, /Welcome to D'Tunes/);
  assert.ok(result.html.includes('Dhairya &lt;Admin&gt;'));
  assert.ok(result.html.includes('https://tunes.d-verse.in/api/email/unsubscribe?token=abc123'));
  assert.ok(result.text.includes('Welcome to D\'Tunes, Dhairya <Admin>.'));
});

test('sendWelcomeEmailForToken sends once via Resend and marks sent', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/auth/v1/user')) {
      return new Response(
        JSON.stringify({ id: 'user-1', email: 'listener@example.com', user_metadata: { full_name: 'Dhairya Shah' } }),
        { status: 200 }
      );
    }
    if (url.includes('/rest/v1/dtunes_email_subscriptions') && init.method === 'GET') {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes('/rest/v1/dtunes_email_subscriptions') && init.method === 'POST') {
      return new Response(
        JSON.stringify([{ user_id: 'user-1', unsubscribe_token: 'a'.repeat(48), welcome_email_status: 'sending' }]),
        { status: 201 }
      );
    }
    if (url === 'https://api.resend.com/emails') {
      return new Response(JSON.stringify({ id: 're_msg_123' }), { status: 200 });
    }
    if (url.includes('/rest/v1/dtunes_email_subscriptions') && init.method === 'PATCH') {
      return new Response(JSON.stringify([{ user_id: 'user-1', welcome_email_status: 'sent' }]), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await sendWelcomeEmailForToken('valid-jwt', {
    fetch: mockFetch,
    env: {
      RESEND_API: 're_test_key',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'svc-role-key',
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.sent, true);
  assert.equal(res.id, 're_msg_123');
  const resendCall = calls.find((c) => c.url === 'https://api.resend.com/emails');
  assert.equal(resendCall.body.from, "D'Tunes <tunes@d-verse.in>");
  assert.equal(resendCall.body.reply_to, 'tunes@d-verse.in');
  assert.deepEqual(resendCall.body.to, ['listener@example.com']);
  assert.equal(resendCall.body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
});

test('sendWelcomeEmailForToken is idempotent when already sent', async () => {
  let resendCalled = false;
  const mockFetch = async (url, init) => {
    if (url.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: 'user-1', email: 'listener@example.com' }), { status: 200 });
    }
    if (url.includes('/rest/v1/dtunes_email_subscriptions') && init.method === 'GET') {
      return new Response(
        JSON.stringify([{ user_id: 'user-1', unsubscribe_token: 'a'.repeat(48), welcome_email_status: 'sent' }]),
        { status: 200 }
      );
    }
    if (url === 'https://api.resend.com/emails') {
      resendCalled = true;
    }
    throw new Error(`Unexpected call: ${url}`);
  };

  const res = await sendWelcomeEmailForToken('valid-jwt', {
    fetch: mockFetch,
    env: {
      RESEND_API_KEY: 're_test_key',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'svc-role-key',
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.sent, false);
  assert.equal(res.alreadySent, true);
  assert.equal(resendCalled, false);
});

test('unsubscribeByToken rejects malformed tokens and updates valid tokens', async () => {
  const bad = await unsubscribeByToken('not-valid');
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);

  const mockFetch = async () => new Response(JSON.stringify([{ user_id: 'user-1', marketing_opt_in: false }]), { status: 200 });
  const good = await unsubscribeByToken('b'.repeat(48), {
    fetch: mockFetch,
    env: {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'svc-role-key',
    },
  });
  assert.equal(good.ok, true);
  assert.equal(good.unsubscribed, true);
});

test('renderNewYear2027Email renders escaped dark-mode HTML and plain text', () => {
  const { renderNewYear2027Email } = require('../lib/emailService');
  const out = renderNewYear2027Email({
    firstName: 'Dhairya <Admin>',
    unsubscribeUrl: 'https://tunes.d-verse.in/api/email/unsubscribe?token=ny2027',
  });
  assert.match(out.subject, /Happy 2027/);
  assert.ok(out.html.includes('Happy 2027, Dhairya &lt;Admin&gt;.'));
  assert.ok(!out.html.includes('<img'));
  assert.ok(out.html.includes('content="light dark"'));
  assert.ok(out.html.includes('https://tunes.d-verse.in/api/email/unsubscribe?token=ny2027'));
  assert.ok(out.text.includes('Happy 2027, Dhairya <Admin>.'));
});

test('sendNewYear2027Campaign enforces admin gate, respects opt-outs, and is idempotent', async () => {
  const { sendNewYear2027Campaign } = require('../lib/emailService');
  const sentTo = [];
  const mockFetch = async (url, init = {}) => {
    if (url.endsWith('/auth/v1/user')) {
      const auth = init.headers && init.headers.Authorization;
      const email = auth === 'Bearer admin-jwt' ? '9dhairy@gmail.com' : 'random@example.com';
      return new Response(JSON.stringify({ id: 'u-admin', email }), { status: 200 });
    }
    if (url.includes('/auth/v1/admin/users')) {
      return new Response(
        JSON.stringify({
          users: [
            { id: 'u-1', email: 'alice@example.com', user_metadata: { full_name: 'Alice' } },
            { id: 'u-2', email: 'optedout@example.com', user_metadata: { full_name: 'Bob' } },
            { id: 'u-3', email: 'alreadysent@example.com', user_metadata: { full_name: 'Cara' } },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/rest/v1/dtunes_email_subscriptions') && (!init.method || init.method === 'GET')) {
      return new Response(
        JSON.stringify([
          { user_id: 'u-1', email: 'alice@example.com', marketing_opt_in: true, unsubscribe_token: 'c'.repeat(48) },
          { user_id: 'u-2', email: 'optedout@example.com', marketing_opt_in: false, unsubscribe_token: 'd'.repeat(48) },
        ]),
        { status: 200 }
      );
    }
    if (url.includes('/rest/v1/dtunes_email_campaign_sends') && (!init.method || init.method === 'GET')) {
      return new Response(JSON.stringify([{ user_id: 'u-3', status: 'sent' }]), { status: 200 });
    }
    if (url.includes('/rest/v1/dtunes_email_campaign_sends')) {
      return new Response(JSON.stringify([{ ok: true }]), { status: 200 });
    }
    if (url === 'https://api.resend.com/emails') {
      const body = JSON.parse(init.body);
      sentTo.push(body.to[0]);
      return new Response(JSON.stringify({ id: 're_ny_1' }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const env = {
    RESEND_API: 're_test_key',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'svc-role-key',
  };

  const forbidden = await sendNewYear2027Campaign('user-jwt', { fetch: mockFetch, env, delayMs: 0 });
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.status, 403);

  const dry = await sendNewYear2027Campaign('admin-jwt', { fetch: mockFetch, env, dryRun: true, delayMs: 0 });
  assert.equal(dry.ok, true);
  assert.equal(dry.eligibleCount, 1);
  assert.equal(dry.skippedOptOut, 1);
  assert.equal(dry.skippedAlreadySent, 1);
  assert.deepEqual(dry.recipients, ['alice@example.com']);

  const live = await sendNewYear2027Campaign('admin-jwt', { fetch: mockFetch, env, delayMs: 0 });
  assert.equal(live.ok, true);
  assert.equal(live.sentCount, 1);
  assert.equal(live.failedCount, 0);
  assert.deepEqual(sentTo, ['alice@example.com']);
});
