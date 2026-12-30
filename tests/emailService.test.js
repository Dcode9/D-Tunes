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
