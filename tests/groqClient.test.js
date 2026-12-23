'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const aiClient = require('../lib/aiClient');

test('aiClient defaults to Groq with supported openai/gpt-oss-20b model', () => {
  assert.equal(aiClient.DEFAULT_PROVIDER, 'groq');
  assert.equal(aiClient.DEFAULT_ENDPOINT, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(aiClient.DEFAULT_MODEL, 'openai/gpt-oss-20b');
});

test('aiClient strips quoted GROQ_API_KEY, ignores legacy Mercury AI_MODEL, and sends reasoning_effort low', async () => {
  const prevAiModel = process.env.AI_MODEL;
  const prevGroqModel = process.env.GROQ_MODEL;
  const prevGroqKey = process.env.GROQ_API_KEY;
  try {
    process.env.AI_MODEL = 'mercury-3';
    delete process.env.GROQ_MODEL;
    process.env.GROQ_API_KEY = '  "gsk_test_123"  ';

    assert.equal(aiClient.resolveGroqModel(), 'openai/gpt-oss-20b');
    assert.equal(aiClient.resolveGroqApiKey(), 'gsk_test_123');

    let captured = null;
    const res = await aiClient.callAIWithMeta('{"task":"recommend"}', 'Return valid JSON only.', {
      fetchImpl: async (url, init) => {
        captured = { url, headers: init.headers, body: JSON.parse(init.body) };
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"songs":[{"title":"A","artist":"B"}]}' } }] }),
        };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.provider, 'groq');
    assert.equal(captured.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(captured.headers.authorization, 'Bearer gsk_test_123');
    assert.equal(captured.body.model, 'openai/gpt-oss-20b');
    assert.equal(captured.body.reasoning_effort, 'low');
    assert.deepEqual(captured.body.response_format, { type: 'json_object' });
  } finally {
    if (prevAiModel === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = prevAiModel;
    if (prevGroqModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = prevGroqModel;
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = prevGroqKey;
  }
});

test('aiClient omits response_format json_object when prompt does not mention json', async () => {
  let capturedBody = null;
  const res = await aiClient.callAIWithMeta('plain prompt', 'plain system', {
    apiKey: 'gsk_test_key',
    fetchImpl: async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }),
      };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(capturedBody.response_format, undefined);
});

test('aiClient fails fast on missing GROQ_API_KEY and non-retryable 401/404 responses', async () => {
  const prevGroqKey = process.env.GROQ_API_KEY;
  const prevAiKey = process.env.AI_API_KEY;
  try {
    delete process.env.GROQ_API_KEY;
    delete process.env.AI_API_KEY;
    const missingRes = await aiClient.callAIWithMeta('test json', 'Return JSON');
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.reason, 'missing_api_key');
    assert.equal(missingRes.attempts, 0);
  } finally {
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = prevGroqKey;
    if (prevAiKey === undefined) delete process.env.AI_API_KEY; else process.env.AI_API_KEY = prevAiKey;
  }

  let attempts = 0;
  const authRes = await aiClient.callAIWithMeta('test json', 'Return JSON', {
    apiKey: 'gsk_invalid',
    fetchImpl: async () => {
      attempts += 1;
      return {
        ok: false,
        status: 401,
        text: async () => '{"error":{"message":"Invalid API Key"}}',
      };
    },
  });
  assert.equal(authRes.ok, false);
  assert.equal(authRes.status, 401);
  assert.equal(attempts, 1);
});
