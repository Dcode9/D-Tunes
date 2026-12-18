'use strict';

const {
  validateUserFeedbackBody,
  verifySupabaseJwt,
} = require('./apiSecurity');

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';
const FEEDBACK_TABLE = 'dtunes_feedback';
const DEFAULT_INSERT_TIMEOUT_MS = 8000;
const DEFAULT_FEEDBACK_RATE_LIMIT_MAX = 5;
const DEFAULT_FEEDBACK_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_FEEDBACK_RATE_LIMIT_IPS = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveFeedbackRateLimitConfig(env = process.env) {
  const rawMax = env && env.DTUNES_FEEDBACK_RATE_LIMIT_MAX;
  const rawWindow = env && env.DTUNES_FEEDBACK_RATE_LIMIT_WINDOW_MS;

  let max = DEFAULT_FEEDBACK_RATE_LIMIT_MAX;
  if (rawMax !== undefined && String(rawMax).trim() !== '') {
    const parsedMax = Number(rawMax);
    if (Number.isFinite(parsedMax) && parsedMax >= 0) {
      max = Math.trunc(parsedMax);
    }
  }

  let windowMs = DEFAULT_FEEDBACK_RATE_LIMIT_WINDOW_MS;
  if (rawWindow !== undefined && String(rawWindow).trim() !== '') {
    const parsedWindow = Number(rawWindow);
    if (Number.isFinite(parsedWindow) && parsedWindow > 0) {
      windowMs = Math.trunc(parsedWindow);
    }
  }

  return { max, windowMs };
}

function createFeedbackRateLimiter(options = {}) {
  const buckets = new Map();
  const maxIps = Number.isFinite(Number(options.maxIps)) && Number(options.maxIps) > 0
    ? Math.trunc(Number(options.maxIps))
    : MAX_FEEDBACK_RATE_LIMIT_IPS;

  function check(ip, nowMs = Date.now(), env = process.env) {
    const { max, windowMs } = resolveFeedbackRateLimitConfig(options.env || env);
    const effectiveMax = Number.isFinite(Number(options.max)) ? Math.trunc(Number(options.max)) : max;
    const effectiveWindowMs = Number.isFinite(Number(options.windowMs)) && Number(options.windowMs) > 0
      ? Math.trunc(Number(options.windowMs))
      : windowMs;

    if (effectiveMax === 0) {
      return { allowed: true, remaining: Infinity, retryAfterSeconds: 0 };
    }

    const key = typeof ip === 'string' && ip.trim() ? ip.trim() : 'unknown';
    const existing = buckets.get(key);
    let entry;
    if (!existing || nowMs >= existing.resetAt) {
      entry = { count: 1, resetAt: nowMs + effectiveWindowMs };
    } else {
      entry = { count: existing.count + 1, resetAt: existing.resetAt };
    }

    if (buckets.has(key)) {
      buckets.delete(key);
    } else if (buckets.size >= maxIps) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }
    buckets.set(key, entry);

    const allowed = entry.count <= effectiveMax;
    const remaining = Math.max(0, effectiveMax - entry.count);
    const retryAfterSeconds = allowed
      ? 0
      : Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));

    return { allowed, remaining, retryAfterSeconds };
  }

  function reset() {
    buckets.clear();
  }

  function size() {
    return buckets.size;
  }

  return { check, reset, size };
}

function resolveSupabaseConfig(deps = {}) {
  const supabaseUrl = String(deps.supabaseUrl || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const serviceRoleKey = String(deps.serviceRoleKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  const anonKey = String(deps.anonKey || process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY).trim();
  return { supabaseUrl, serviceRoleKey, anonKey };
}

async function resolveVerifiedUserId(authorizationHeader, deps = {}) {
  if (typeof authorizationHeader !== 'string' || !authorizationHeader.trim()) {
    return null;
  }

  const verifyImpl = typeof deps.verifyJwt === 'function'
    ? deps.verifyJwt
    : verifySupabaseJwt;

  const { supabaseUrl, anonKey } = resolveSupabaseConfig(deps);
  try {
    const userId = await verifyImpl(authorizationHeader, {
      fetch: deps.fetch,
      supabaseUrl,
      apikey: anonKey,
      timeoutMs: deps.timeoutMs,
    });
    if (typeof userId !== 'string' || !UUID_RE.test(userId.trim())) {
      return null;
    }
    return userId.trim();
  } catch {
    return null;
  }
}

async function insertFeedbackViaServiceRole(row, deps = {}) {
  if (typeof deps.insertFeedback === 'function') {
    await deps.insertFeedback(row);
    return;
  }

  const { supabaseUrl, serviceRoleKey } = resolveSupabaseConfig(deps);
  if (!supabaseUrl || !/^https?:\/\//i.test(supabaseUrl) || !serviceRoleKey) {
    const err = new Error('Feedback submission service is not configured');
    err.status = 503;
    throw err;
  }

  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    const err = new Error('Server fetch is unavailable');
    err.status = 503;
    throw err;
  }

  const request = {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      authorization: `Bearer ${serviceRoleKey}`,
      'content-type': 'application/json',
      prefer: 'return=minimal',
    },
    body: JSON.stringify([row]),
  };

  if (typeof AbortSignal === 'function' && typeof AbortSignal.timeout === 'function') {
    request.signal = AbortSignal.timeout(deps.timeoutMs || DEFAULT_INSERT_TIMEOUT_MS);
  }

  const response = await fetchImpl(`${supabaseUrl}/rest/v1/${FEEDBACK_TABLE}`, request);
  if (!response || !response.ok) {
    const status = response && typeof response.status === 'number' ? response.status : null;
    const err = new Error(`Feedback persistence failed${status ? ` (HTTP ${status})` : ''}`);
    err.status = status && status >= 400 && status < 500 ? 400 : 503;
    throw err;
  }
}

async function submitFeedback(body, options = {}, deps = {}) {
  const validation = validateUserFeedbackBody(body, {
    userAgent: options.userAgent,
  });
  if (!validation.ok) {
    return {
      ok: false,
      status: 400,
      error: validation.error,
    };
  }

  const { serviceRoleKey } = resolveSupabaseConfig(deps);
  if (typeof deps.insertFeedback !== 'function' && !serviceRoleKey) {
    return {
      ok: false,
      status: 503,
      error: 'Feedback submission service is not configured',
    };
  }

  // Derive user_id exclusively from a verified Supabase JWT (never trust client body).
  const verifiedUserId = await resolveVerifiedUserId(options.authorization, deps);

  const row = {
    user_id: verifiedUserId,
    name: validation.value.name,
    email: validation.value.email,
    category: validation.value.category,
    rating: validation.value.rating,
    message: validation.value.message,
    user_agent: validation.value.user_agent,
    app_version: validation.value.app_version,
  };

  try {
    await insertFeedbackViaServiceRole(row, deps);
    return {
      ok: true,
      status: 201,
      authenticated: Boolean(verifiedUserId),
    };
  } catch (error) {
    const status = error && typeof error.status === 'number' ? error.status : 503;
    return {
      ok: false,
      status,
      error: status === 400
        ? 'Feedback payload was rejected by storage constraints'
        : 'Failed to submit feedback; please try again later',
    };
  }
}

module.exports = {
  FEEDBACK_TABLE,
  DEFAULT_FEEDBACK_RATE_LIMIT_MAX,
  DEFAULT_FEEDBACK_RATE_LIMIT_WINDOW_MS,
  MAX_FEEDBACK_RATE_LIMIT_IPS,
  resolveFeedbackRateLimitConfig,
  createFeedbackRateLimiter,
  resolveVerifiedUserId,
  insertFeedbackViaServiceRole,
  submitFeedback,
};
