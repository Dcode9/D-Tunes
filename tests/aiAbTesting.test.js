'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_GROQ_MODEL,
  DEFAULT_MERCURY_MODEL,
  assignAbVariant,
  clampPercent,
  computeBucket,
  hashUserKey,
  isAbTestEnabled,
} = require('../lib/aiAbTesting');
const { callAIWithMeta, DIRECT_GROQ_ENDPOINT, DIRECT_INCEPTION_ENDPOINT } = require('../lib/aiClient');

test('isAbTestEnabled defaults to false and accepts truthy flags', () => {
  assert.equal(isAbTestEnabled({}), false);
  assert.equal(isAbTestEnabled({ AI_AB_ENABLED: '0' }), false);
  assert.equal(isAbTestEnabled({ AI_AB_ENABLED: 'false' }), false);
  assert.equal(isAbTestEnabled({ AI_AB_ENABLED: 'true' }), true);
  assert.equal(isAbTestEnabled({ AI_AB_ENABLED: '1' }), true);
});

test('assignAbVariant is deterministic and sticky per userKey and respects 0/100 splits', () => {
  const first = assignAbVariant({ userKey: 'user-abc-123', env: { AI_AB_GROQ_PERCENT: '50' } });
  const second = assignAbVariant({ userKey: 'user-abc-123', env: { AI_AB_GROQ_PERCENT: '50' } });
  assert.equal(first.variant, second.variant);
  assert.equal(first.bucket, second.bucket);
  assert.equal(first.userHash, hashUserKey('user-abc-123'));
  assert.equal(computeBucket('user-abc-123'), first.bucket);

  const allGroq = assignAbVariant({ userKey: 'user-xyz', env: { AI_AB_GROQ_PERCENT: '100' } });
  assert.equal(allGroq.variant, 'groq');
  assert.equal(allGroq.provider, 'groq');
  assert.equal(allGroq.model, DEFAULT_GROQ_MODEL);
  assert.equal(allGroq.fallbackProvider, 'inception');

  const allMercury = assignAbVariant({ userKey: 'user-xyz', env: { AI_AB_GROQ_PERCENT: '0' } });
  assert.equal(allMercury.variant, 'mercury');
  assert.equal(allMercury.provider, 'inception');
  assert.equal(allMercury.model, DEFAULT_MERCURY_MODEL);
  assert.equal(allMercury.fallbackProvider, 'groq');

  assert.equal(clampPercent('150'), 100);
  assert.equal(clampPercent('-10'), 0);
  assert.equal(clampPercent('bad'), 50);
});

test('callAIWithMeta routes to Groq when AI_AB_ENABLED=true and AI_AB_GROQ_PERCENT=100', async () => {
  const prevEnabled = process.env.AI_AB_ENABLED;
  const prevPct = process.env.AI_AB_GROQ_PERCENT;
  const prevPersist = process.env.AI_AB_PERSIST;
  const captured = [];

  try {
    process.env.AI_AB_ENABLED = '1';
    process.env.AI_AB_GROQ_PERCENT = '100';
    process.env.AI_AB_PERSIST = '0';

    const res = await callAIWithMeta('Recommend songs', 'Raw JSON', {
      caller: 'autoplay',
      abUserKey: 'listener-1',
      fetchImpl: async (url, init) => {
        captured.push({ url, body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"songs":[{"title":"T","artist":"A"}]}' } }] }),
        };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.provider, 'groq');
    assert.equal(res.model, DEFAULT_GROQ_MODEL);
    assert.equal(res.abVariant, 'groq');
    assert.equal(res.fallbackUsed, false);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].body.provider, 'groq');
    assert.equal(captured[0].body.model, DEFAULT_GROQ_MODEL);
  } finally {
    if (prevEnabled === undefined) delete process.env.AI_AB_ENABLED; else process.env.AI_AB_ENABLED = prevEnabled;
    if (prevPct === undefined) delete process.env.AI_AB_GROQ_PERCENT; else process.env.AI_AB_GROQ_PERCENT = prevPct;
    if (prevPersist === undefined) delete process.env.AI_AB_PERSIST; else process.env.AI_AB_PERSIST = prevPersist;
  }
});

test('callAIWithMeta falls back from Groq to Mercury on failure and logs A/B telemetry', async () => {
  const prevEnabled = process.env.AI_AB_ENABLED;
  const prevPct = process.env.AI_AB_GROQ_PERCENT;
  const prevPersist = process.env.AI_AB_PERSIST;
  const prevUrl = process.env.SUPABASE_URL;
  const calls = [];
  const loggedRows = [];

  try {
    process.env.AI_AB_ENABLED = '1';
    process.env.AI_AB_GROQ_PERCENT = '100';
    process.env.AI_AB_PERSIST = '1';
    process.env.SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';

    const res = await callAIWithMeta('Recommend songs', 'Raw JSON', {
      caller: 'vibeMix',
      abUserKey: 'listener-2',
      retries: 0,
      fetchImpl: async (url, init) => {
        if (String(url).includes('/rest/v1/dtunes_ai_ab_events')) {
          loggedRows.push(JSON.parse(init.body));
          return { ok: true, status: 201 };
        }
        const body = JSON.parse(init.body);
        calls.push(body);
        if (body.provider === 'groq') {
          return { ok: false, status: 429, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"title":"Mix","songs":[]}' } }] }),
        };
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(res.ok, true);
    assert.equal(res.provider, 'inception');
    assert.equal(res.model, DEFAULT_MERCURY_MODEL);
    assert.equal(res.abVariant, 'groq');
    assert.equal(res.fallbackUsed, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].provider, 'groq');
    assert.equal(calls[1].provider, 'inception');
    assert.equal(loggedRows.length, 1);
    assert.equal(loggedRows[0].variant, 'groq');
    assert.equal(loggedRows[0].fallback_used, true);
    assert.equal(loggedRows[0].primary_reason, 'throttled');
    assert.equal(loggedRows[0].ok, true);
    assert.equal(loggedRows[0].caller, 'vibeMix');
  } finally {
    if (prevEnabled === undefined) delete process.env.AI_AB_ENABLED; else process.env.AI_AB_ENABLED = prevEnabled;
    if (prevPct === undefined) delete process.env.AI_AB_GROQ_PERCENT; else process.env.AI_AB_GROQ_PERCENT = prevPct;
    if (prevPersist === undefined) delete process.env.AI_AB_PERSIST; else process.env.AI_AB_PERSIST = prevPersist;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
  }
});

test('callAIWithMeta calls Groq and Inception directly when API keys are set (bypassing D-Ai proxy)', async () => {
  const prevEnabled = process.env.AI_AB_ENABLED;
  const prevPct = process.env.AI_AB_GROQ_PERCENT;
  const prevPersist = process.env.AI_AB_PERSIST;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevInception = process.env.INCEPTION_API_KEY;
  const requests = [];

  try {
    process.env.AI_AB_ENABLED = '1';
    process.env.AI_AB_GROQ_PERCENT = '100';
    process.env.AI_AB_PERSIST = '0';
    process.env.GROQ_API_KEY = 'gsk_test_direct';
    process.env.INCEPTION_API_KEY = 'inc_test_direct';

    const res = await callAIWithMeta('Recommend songs', 'Raw JSON', {
      caller: 'autoplay',
      abUserKey: 'direct-listener',
      retries: 0,
      fetchImpl: async (url, init) => {
        requests.push({
          url: String(url),
          headers: init.headers,
          body: JSON.parse(init.body),
        });
        if (String(url) === DIRECT_GROQ_ENDPOINT) {
          return { ok: false, status: 503, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"songs":[]}' } }] }),
        };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.abVariant, 'groq');
    assert.equal(res.fallbackUsed, true);
    assert.equal(requests.length, 2);

    assert.equal(requests[0].url, DIRECT_GROQ_ENDPOINT);
    assert.equal(requests[0].headers.authorization, 'Bearer gsk_test_direct');
    assert.equal('provider' in requests[0].body, false);
    assert.equal(requests[0].body.model, DEFAULT_GROQ_MODEL);

    assert.equal(requests[1].url, DIRECT_INCEPTION_ENDPOINT);
    assert.equal(requests[1].headers.authorization, 'Bearer inc_test_direct');
    assert.equal('provider' in requests[1].body, false);
    assert.equal(requests[1].body.model, DEFAULT_MERCURY_MODEL);
  } finally {
    if (prevEnabled === undefined) delete process.env.AI_AB_ENABLED; else process.env.AI_AB_ENABLED = prevEnabled;
    if (prevPct === undefined) delete process.env.AI_AB_GROQ_PERCENT; else process.env.AI_AB_GROQ_PERCENT = prevPct;
    if (prevPersist === undefined) delete process.env.AI_AB_PERSIST; else process.env.AI_AB_PERSIST = prevPersist;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = prevGroq;
    if (prevInception === undefined) delete process.env.INCEPTION_API_KEY; else process.env.INCEPTION_API_KEY = prevInception;
  }
});
