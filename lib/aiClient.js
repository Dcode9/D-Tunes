'use strict';

const { createLinkedAbortController } = require('./requestDeadline');

// All D'Tunes server-side AI inference (Daily Mix, Vibe Mix, Autoplay, Wrapped Persona) uses Groq directly.
const DEFAULT_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_MODEL = 'openai/gpt-oss-20b';
const DEFAULT_PROVIDER = 'groq';
const TIMEOUT_MS = 8000;
const RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 200;
const MIN_ATTEMPT_BUDGET_MS = 250;
const MIN_RETRY_BUDGET_MS = 800;
const THROTTLE_STATUS = new Set([429, 503]);
const NON_RETRYABLE_STATUS = new Set([400, 401, 403, 404]);
const LEGACY_NON_GROQ_MODEL_RE = /^(?:mercury|inception)\b/i;

function resolveGroqApiKey(options = {}) {
  const key = options.apiKey || process.env.GROQ_API_KEY || process.env.AI_API_KEY || '';
  return String(key).trim().replace(/^['"]+|['"]+$/g, '').trim();
}

function resolveGroqModel(options = {}) {
  const explicit = String(options.model || '').trim();
  if (explicit) return explicit;
  const groqModel = String(process.env.GROQ_MODEL || '').trim();
  if (groqModel) return groqModel;
  const aiModel = String(process.env.AI_MODEL || '').trim();
  if (aiModel && !LEGACY_NON_GROQ_MODEL_RE.test(aiModel)) return aiModel;
  return DEFAULT_MODEL;
}

function extractContent(data) {
  if (data && Array.isArray(data.choices) && data.choices[0]?.message?.content) {
    return data.choices[0].message.content;
  }
  if (data && typeof data.content === 'string') return data.content;
  if (typeof data === 'string') return data;
  return '';
}

function stripFences(raw = '') {
  let clean = String(raw || '').trim();
  clean = clean.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  return clean;
}

function parseJsonSafe(content) {
  const clean = stripFences(content);
  if (!clean) return null;
  try {
    return JSON.parse(clean);
  } catch (error) {
    // Models sometimes append prose around the JSON object; recover the balanced block.
    const starts = [clean.indexOf('{'), clean.indexOf('[')].filter((index) => index >= 0).sort((a, b) => a - b);
    for (const start of starts) {
      const open = clean[start];
      const close = open === '{' ? '}' : ']';
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let i = start; i < clean.length; i++) {
        const char = clean[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (char === '\\') escaped = true;
          else if (char === '"') inString = false;
          continue;
        }
        if (char === '"') { inString = true; continue; }
        if (char === open) depth += 1;
        else if (char === close) {
          depth -= 1;
          if (depth === 0) {
            try { return JSON.parse(clean.slice(start, i + 1)); } catch (inner) { break; }
          }
        }
      }
    }
    return null;
  }
}

function sleep(ms, signal = null) {
  if (!ms || ms <= 0) return Promise.resolve();
  if (signal && signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let timer = null;
    const onAbort = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve();
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimeout(() => {
      timer = null;
      if (signal) {
        try { signal.removeEventListener('abort', onAbort); } catch (_) {}
      }
      resolve();
    }, ms);
  });
}

function resolvePositiveNumber(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function resolveNonNegativeInt(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const num = Number(value);
  return Number.isInteger(num) && num >= 0 ? num : fallback;
}

function resolveNonNegativeNumber(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function classifyError(error) {
  const name = error && typeof error.name === 'string' ? error.name : '';
  const message = error && typeof error.message === 'string' ? error.message : '';
  if (name === 'TimeoutError' || name === 'AbortError' || /timeout|timed out|aborted/i.test(message)) {
    return 'timeout';
  }
  return 'network_error';
}

function logAIFailure({ caller, model, provider, status, reason, attempts, durationMs, detail }) {
  try {
    const entry = {
      event: 'ai_call_failed',
      caller,
      model,
      provider,
      status,
      reason,
      attempts,
      durationMs,
    };
    if (detail) entry.detail = detail;
    console.warn('[AI][Groq]', JSON.stringify(entry));
  } catch (_) {}
}

async function callAIWithMeta(prompt, systemPrompt = 'You output strictly raw JSON. No markdown or commentary.', options = {}) {
  const endpoint = options.endpoint || process.env.GROQ_ENDPOINT || DEFAULT_ENDPOINT;
  const model = resolveGroqModel(options);
  const provider = DEFAULT_PROVIDER;
  const apiKey = resolveGroqApiKey(options);
  const caller = typeof options.caller === 'string' && options.caller.trim() ? options.caller.trim() : 'unknown';
  const callerSignal = options.signal || null;
  const deadlineMs = Number.isFinite(options.deadlineMs) ? options.deadlineMs : null;
  const baseTimeoutMs = resolvePositiveNumber(options.timeoutMs, TIMEOUT_MS);
  const maxRetries = resolveNonNegativeInt(options.retries, RETRIES);
  const retryDelayMs = resolveNonNegativeNumber(options.retryDelayMs, DEFAULT_RETRY_DELAY_MS);
  const fetchImpl = typeof options.fetchImpl === 'function'
    ? options.fetchImpl
    : (typeof options.fetch === 'function' ? options.fetch : fetch);
  const now = typeof options.now === 'function' ? options.now : Date.now;

  const payload = {
    model,
    stream: false,
    temperature: Number.isFinite(options.temperature) ? options.temperature : 0.65,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: prompt },
    ],
  };

  const mentionsJson = /\bjson\b/i.test(`${systemPrompt || ''}\n${prompt || ''}`);
  if (options.jsonMode !== false && mentionsJson) {
    payload.response_format = { type: 'json_object' };
  }
  if (/^openai\/gpt-oss-/i.test(model)) {
    payload.reasoning_effort = options.reasoningEffort || 'low';
  }
  if (Number.isFinite(options.maxTokens) && options.maxTokens > 0) {
    payload.max_tokens = Math.round(options.maxTokens);
  }

  const headers = { 'content-type': 'application/json' };
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  const startedAt = now();
  const fail = (reason, status, attempts, detail = '') => {
    const result = {
      data: null,
      ok: false,
      reason,
      status: status !== null && status !== undefined && Number.isFinite(Number(status)) ? Number(status) : null,
      model,
      provider,
      durationMs: Math.max(0, now() - startedAt),
      attempts,
    };
    logAIFailure({
      caller,
      model: result.model,
      provider,
      status: result.status,
      reason: result.reason,
      attempts: result.attempts,
      durationMs: result.durationMs,
      detail: detail ? String(detail).slice(0, 240) : '',
    });
    return result;
  };

  if (callerSignal && callerSignal.aborted) {
    return fail('aborted', null, 0);
  }

  if (!apiKey && !options.fetchImpl && !options.fetch) {
    return fail('missing_api_key', null, 0, 'GROQ_API_KEY is not set');
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const attempts = attempt + 1;
    if (callerSignal && callerSignal.aborted) {
      return fail('aborted', null, attempt);
    }

    let attemptTimeoutMs = baseTimeoutMs;
    if (deadlineMs !== null) {
      const remaining = deadlineMs - now();
      if (remaining <= MIN_ATTEMPT_BUDGET_MS) {
        return fail('deadline_exceeded', null, attempt);
      }
      attemptTimeoutMs = Math.min(baseTimeoutMs, remaining);
    }

    const linked = createLinkedAbortController(callerSignal, attemptTimeoutMs);
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: linked.signal,
      });

      if (THROTTLE_STATUS.has(response.status)) {
        return fail('throttled', response.status, attempts);
      }

      if (!response.ok) {
        let errorDetail = '';
        if (typeof response.text === 'function') {
          try { errorDetail = (await response.text()).replace(/\s+/g, ' ').trim(); } catch (_) {}
        }
        if (NON_RETRYABLE_STATUS.has(response.status) || attempt === maxRetries) {
          return fail('http_error', response.status, attempts, errorDetail);
        }
        const backoffMs = retryDelayMs * attempts;
        if (deadlineMs !== null && (deadlineMs - now() - backoffMs) < MIN_RETRY_BUDGET_MS) {
          return fail('deadline_exceeded', response.status, attempts);
        }
        await sleep(backoffMs, callerSignal);
        continue;
      }

      let data;
      try {
        data = await response.json();
      } catch (_) {
        return fail('parse_error', response.status, attempts);
      }

      const content = extractContent(data);
      if (!String(content || '').trim()) {
        return fail('empty_response', response.status, attempts);
      }

      const parsed = parseJsonSafe(content);
      if (parsed === null) {
        return fail('parse_error', response.status, attempts);
      }

      return {
        data: parsed,
        ok: true,
        reason: null,
        status: response.status,
        model,
        provider,
        durationMs: Math.max(0, Date.now() - startedAt),
        attempts,
      };
    } catch (error) {
      if (callerSignal && callerSignal.aborted) {
        return fail('aborted', null, attempts);
      }
      const reason = classifyError(error);
      if (attempt === maxRetries) {
        return fail(reason, null, attempts);
      }
      const backoffMs = retryDelayMs * attempts;
      if (deadlineMs !== null) {
        const remainingAfterBackoff = deadlineMs - now() - backoffMs;
        if (remainingAfterBackoff < MIN_RETRY_BUDGET_MS) {
          return fail('deadline_exceeded', null, attempts);
        }
      }
      await sleep(backoffMs, callerSignal);
    } finally {
      linked.cleanup();
    }
  }

  return fail('network_error', null, maxRetries + 1);
}

async function callAI(prompt, systemPrompt = 'You output strictly raw JSON. No markdown or commentary.', options = {}) {
  const result = await callAIWithMeta(prompt, systemPrompt, options);
  return result.data;
}

module.exports = {
  callAI,
  callAIWithMeta,
  parseJsonSafe,
  stripFences,
  extractContent,
  resolveGroqApiKey,
  resolveGroqModel,
  DEFAULT_ENDPOINT,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  TIMEOUT_MS,
  MIN_ATTEMPT_BUDGET_MS,
  MIN_RETRY_BUDGET_MS,
};
