'use strict';

const { createLinkedAbortController } = require('./requestDeadline');

const DEFAULT_ENDPOINT = 'https://ai.d-verse.in/api/chat';
const DEFAULT_MODEL = 'mercury-3';
const DEFAULT_PROVIDER = 'inception';
const TIMEOUT_MS = 6000;
const RETRIES = 2;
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
  if (ms <= 0) return Promise.resolve();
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

async function callAI(prompt, systemPrompt = 'You output strictly raw JSON. No markdown or commentary.', options = {}) {
  const endpoint = options.endpoint || process.env.AI_ENDPOINT || DEFAULT_ENDPOINT;
  const model = options.model || process.env.AI_MODEL || DEFAULT_MODEL;
  const provider = options.provider || process.env.AI_PROVIDER || DEFAULT_PROVIDER;
  const callerSignal = options.signal || null;
  const deadlineMs = Number.isFinite(options.deadlineMs) ? options.deadlineMs : null;
  const baseTimeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : TIMEOUT_MS;
  const maxRetries = Number.isFinite(options.retries) && options.retries >= 0
    ? Math.trunc(options.retries)
    : RETRIES;
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
  const now = typeof options.now === 'function' ? options.now : Date.now;

  if (callerSignal && callerSignal.aborted) return null;

  const payload = {
    model,
    provider,
    stream: false,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: prompt },
    ],
  };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (callerSignal && callerSignal.aborted) return null;

    let attemptTimeoutMs = baseTimeoutMs;
    if (deadlineMs !== null) {
      const remaining = deadlineMs - now();
      if (remaining <= MIN_ATTEMPT_BUDGET_MS) return null;
      attemptTimeoutMs = Math.min(baseTimeoutMs, remaining);
    }

    const linked = createLinkedAbortController(callerSignal, attemptTimeoutMs);
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: linked.signal,
      });
      if (THROTTLE_STATUS.has(response.status)) return null;
      if (!response.ok) throw new Error(`AI HTTP ${response.status}`);
      const data = await response.json();
      return parseJsonSafe(extractContent(data));
    } catch (error) {
      if (callerSignal && callerSignal.aborted) return null;
      if (attempt === maxRetries) return null;
      const backoffMs = 200 * (attempt + 1);
      if (deadlineMs !== null) {
        const remainingAfterBackoff = deadlineMs - now() - backoffMs;
        if (remainingAfterBackoff < MIN_RETRY_BUDGET_MS) return null;
      }
      await sleep(backoffMs, callerSignal);
    } finally {
      linked.cleanup();
    }
  }
  return null;
}

module.exports = {
  callAI,
  parseJsonSafe,
  stripFences,
  extractContent,
  TIMEOUT_MS,
  MIN_ATTEMPT_BUDGET_MS,
  MIN_RETRY_BUDGET_MS,
};
