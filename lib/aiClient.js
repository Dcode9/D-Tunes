'use strict';

const { createLinkedAbortController } = require('./requestDeadline');
const { isAbTestEnabled, assignAbVariant, logAiAbEvent } = require('./aiAbTesting');

const DEFAULT_ENDPOINT = 'https://ai.d-verse.in/api/chat';
const DIRECT_GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const DIRECT_INCEPTION_ENDPOINT = 'https://api.inceptionlabs.ai/v1/chat/completions';
const DEFAULT_MODEL = 'mercury-3';
const DEFAULT_PROVIDER = 'inception';
const TIMEOUT_MS = 6000;
const RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 200;
const MIN_ATTEMPT_BUDGET_MS = 250;
const MIN_RETRY_BUDGET_MS = 800;
const THROTTLE_STATUS = new Set([429, 503]);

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

function logAIFailure({ caller, model, provider, status, reason, attempts, durationMs }) {
  try {
    console.warn('[AI]', JSON.stringify({
      event: 'ai_call_failed',
      caller,
      model,
      provider,
      status,
      reason,
      attempts,
      durationMs,
    }));
  } catch (_) {}
}

function resolveProviderRequest({ provider, model, options = {}, env = process.env }) {
  const groqKey = String(options.groqApiKey || env.GROQ_API_KEY || env.GROQ_API || '').trim();
  const inceptionKey = String(options.inceptionApiKey || env.INCEPTION_API_KEY || env.INCEPTION_API || '').trim();

  if (options.endpoint) {
    return {
      endpoint: options.endpoint,
      headers: { 'content-type': 'application/json' },
      includeProviderInBody: true,
      direct: false,
    };
  }

  if (provider === 'groq' && groqKey) {
    return {
      endpoint: String(env.GROQ_BASE_URL || DIRECT_GROQ_ENDPOINT).trim(),
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${groqKey}`,
      },
      includeProviderInBody: false,
      direct: true,
    };
  }

  if (provider === 'inception' && inceptionKey) {
    return {
      endpoint: String(env.INCEPTION_BASE_URL || DIRECT_INCEPTION_ENDPOINT).trim(),
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${inceptionKey}`,
      },
      includeProviderInBody: false,
      direct: true,
    };
  }

  return {
    endpoint: env.AI_ENDPOINT || DEFAULT_ENDPOINT,
    headers: { 'content-type': 'application/json' },
    includeProviderInBody: true,
    direct: false,
  };
}

async function executeSingleAICall(prompt, systemPrompt, options = {}) {
  const model = options.model || process.env.AI_MODEL || DEFAULT_MODEL;
  const provider = options.provider || process.env.AI_PROVIDER || DEFAULT_PROVIDER;
  const resolved = resolveProviderRequest({ provider, model, options, env: process.env });
  const endpoint = resolved.endpoint;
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
    ...(resolved.includeProviderInBody ? { provider } : {}),
    stream: false,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: prompt },
    ],
  };

  const startedAt = now();
  const fail = (reason, status, attempts) => {
    const result = {
      data: null,
      ok: false,
      reason,
      status: status !== null && status !== undefined && Number.isFinite(Number(status)) ? Number(status) : null,
      provider,
      model,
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
    });
    return result;
  };

  if (callerSignal && callerSignal.aborted) {
    return fail('aborted', null, 0);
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
        headers: resolved.headers,
        body: JSON.stringify(payload),
        signal: linked.signal,
      });

      if (THROTTLE_STATUS.has(response.status)) {
        return fail('throttled', response.status, attempts);
      }

      if (!response.ok) {
        if (attempt === maxRetries) {
          return fail('http_error', response.status, attempts);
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
        provider,
        model,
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

async function callAIWithMeta(prompt, systemPrompt = 'You output strictly raw JSON. No markdown or commentary.', options = {}) {
  const useAb = isAbTestEnabled(process.env) && !options.provider && !options.model && options.disableAb !== true;
  if (!useAb) {
    return executeSingleAICall(prompt, systemPrompt, options);
  }

  const assignment = assignAbVariant({ userKey: options.abUserKey || 'anonymous', env: process.env });
  const caller = typeof options.caller === 'string' && options.caller.trim() ? options.caller.trim() : 'unknown';
  const fetchImpl = typeof options.fetchImpl === 'function'
    ? options.fetchImpl
    : (typeof options.fetch === 'function' ? options.fetch : fetch);

  const primaryRes = await executeSingleAICall(prompt, systemPrompt, {
    ...options,
    provider: assignment.provider,
    model: assignment.model,
  });

  if (primaryRes.ok) {
    Promise.resolve(logAiAbEvent({
      variant: assignment.variant,
      provider: primaryRes.provider,
      model: primaryRes.model,
      caller,
      userHash: assignment.userHash,
      ok: true,
      reason: null,
      status: primaryRes.status,
      attempts: primaryRes.attempts,
      durationMs: primaryRes.durationMs,
      fallbackUsed: false,
      primaryReason: null,
    }, { fetchImpl })).catch(() => {});

    return {
      ...primaryRes,
      abVariant: assignment.variant,
      fallbackUsed: false,
    };
  }

  const callerSignal = options.signal || null;
  const deadlineMs = Number.isFinite(options.deadlineMs) ? options.deadlineMs : null;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const canFallback = !(callerSignal && callerSignal.aborted) &&
    (deadlineMs === null || (deadlineMs - now()) > MIN_RETRY_BUDGET_MS) &&
    assignment.fallbackProvider !== assignment.provider;

  if (!canFallback) {
    Promise.resolve(logAiAbEvent({
      variant: assignment.variant,
      provider: primaryRes.provider,
      model: primaryRes.model,
      caller,
      userHash: assignment.userHash,
      ok: false,
      reason: primaryRes.reason,
      status: primaryRes.status,
      attempts: primaryRes.attempts,
      durationMs: primaryRes.durationMs,
      fallbackUsed: false,
      primaryReason: primaryRes.reason,
    }, { fetchImpl })).catch(() => {});

    return {
      ...primaryRes,
      abVariant: assignment.variant,
      fallbackUsed: false,
    };
  }

  const fallbackRes = await executeSingleAICall(prompt, systemPrompt, {
    ...options,
    provider: assignment.fallbackProvider,
    model: assignment.fallbackModel,
    retries: 0,
  });

  Promise.resolve(logAiAbEvent({
    variant: assignment.variant,
    provider: fallbackRes.provider,
    model: fallbackRes.model,
    caller,
    userHash: assignment.userHash,
    ok: fallbackRes.ok,
    reason: fallbackRes.reason,
    status: fallbackRes.status,
    attempts: (primaryRes.attempts || 0) + (fallbackRes.attempts || 0),
    durationMs: (primaryRes.durationMs || 0) + (fallbackRes.durationMs || 0),
    fallbackUsed: true,
    primaryReason: primaryRes.reason,
  }, { fetchImpl })).catch(() => {});

  return {
    ...fallbackRes,
    abVariant: assignment.variant,
    fallbackUsed: true,
  };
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
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  DIRECT_GROQ_ENDPOINT,
  DIRECT_INCEPTION_ENDPOINT,
  resolveProviderRequest,
  TIMEOUT_MS,
  MIN_ATTEMPT_BUDGET_MS,
  MIN_RETRY_BUDGET_MS,
};
