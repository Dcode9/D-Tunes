'use strict';

const crypto = require('crypto');

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';
const AB_EVENTS_TABLE = 'dtunes_ai_ab_events';
const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';
const DEFAULT_MERCURY_MODEL = 'mercury-3';
const DEFAULT_GROQ_PERCENT = 50;
const DEFAULT_LOG_TIMEOUT_MS = 3000;

function isTruthyFlag(value) {
  if (typeof value === 'boolean') return value;
  const normalized = String(value || '').trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function clampPercent(value, fallback = DEFAULT_GROQ_PERCENT) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function isAbTestEnabled(env = process.env) {
  return isTruthyFlag(env.AI_AB_ENABLED);
}

function isAbPersistEnabled(deps = {}, env = process.env) {
  if (typeof deps.persistAb === 'boolean') return deps.persistAb;
  if (env.AI_AB_PERSIST === '0' || env.AI_AB_PERSIST === 'false') return false;
  if (env.AI_AB_PERSIST === '1' || env.AI_AB_PERSIST === 'true') return true;
  return Boolean(env.VERCEL || (env.SUPABASE_URL && env.SUPABASE_URL.trim()));
}

function hashUserKey(userKey) {
  const normalized = String(userKey || 'anonymous').trim() || 'anonymous';
  return crypto.createHash('sha256').update(`dtunes-ab-v1:${normalized}`).digest('hex').slice(0, 32);
}

function computeBucket(userKey) {
  const normalized = String(userKey || 'anonymous').trim() || 'anonymous';
  if (normalized === 'anonymous') {
    return crypto.randomInt(0, 100);
  }
  const digest = crypto.createHash('sha256').update(`dtunes-ab-bucket-v1:${normalized}`).digest();
  const value = digest.readUInt32BE(0);
  return value % 100;
}

function assignAbVariant({ userKey = 'anonymous', env = process.env } = {}) {
  const groqPercent = clampPercent(env.AI_AB_GROQ_PERCENT, DEFAULT_GROQ_PERCENT);
  const groqModel = String(env.AI_AB_GROQ_MODEL || DEFAULT_GROQ_MODEL).trim() || DEFAULT_GROQ_MODEL;
  const mercuryModel = String(env.AI_AB_MERCURY_MODEL || env.AI_MODEL || DEFAULT_MERCURY_MODEL).trim() || DEFAULT_MERCURY_MODEL;
  const bucket = computeBucket(userKey);
  const useGroq = bucket < groqPercent;

  if (useGroq) {
    return {
      variant: 'groq',
      provider: 'groq',
      model: groqModel,
      fallbackProvider: 'inception',
      fallbackModel: mercuryModel,
      groqPercent,
      bucket,
      userHash: userKey && userKey !== 'anonymous' ? hashUserKey(userKey) : 'anonymous',
    };
  }

  return {
    variant: 'mercury',
    provider: 'inception',
    model: mercuryModel,
    fallbackProvider: 'groq',
    fallbackModel: groqModel,
    groqPercent,
    bucket,
    userHash: userKey && userKey !== 'anonymous' ? hashUserKey(userKey) : 'anonymous',
  };
}

function resolveSupabaseConfig(deps = {}, env = process.env) {
  const url = String(deps.supabaseUrl || env.SUPABASE_URL || DEFAULT_SUPABASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const apiKey = String(
    deps.supabaseKey ||
    env.SUPABASE_SERVICE_ROLE_KEY ||
    env.SUPABASE_ANON_KEY ||
    DEFAULT_SUPABASE_ANON_KEY
  ).trim();
  return { url, apiKey };
}

function toDbRow(event = {}) {
  return {
    variant: event.variant === 'groq' ? 'groq' : 'mercury',
    provider: String(event.provider || 'inception').slice(0, 64),
    model: String(event.model || DEFAULT_MERCURY_MODEL).slice(0, 128),
    caller: String(event.caller || 'unknown').slice(0, 64),
    user_hash: String(event.userHash || 'anonymous').slice(0, 64),
    ok: Boolean(event.ok),
    reason: event.reason ? String(event.reason).slice(0, 64) : null,
    status_code: Number.isFinite(Number(event.status)) ? Number(event.status) : null,
    attempts: Number.isInteger(event.attempts) && event.attempts >= 0 ? event.attempts : 0,
    duration_ms: Number.isFinite(Number(event.durationMs)) ? Math.max(0, Math.round(Number(event.durationMs))) : 0,
    fallback_used: Boolean(event.fallbackUsed),
    primary_reason: event.primaryReason ? String(event.primaryReason).slice(0, 64) : null,
  };
}

async function logAiAbEvent(event, deps = {}) {
  const env = deps.env || process.env;
  if (!isAbPersistEnabled(deps, env)) return { persisted: false };

  const fetchImpl = typeof deps.fetchImpl === 'function'
    ? deps.fetchImpl
    : (typeof deps.fetch === 'function' ? deps.fetch : (typeof globalThis.fetch === 'function' ? globalThis.fetch : null));
  if (typeof fetchImpl !== 'function') return { persisted: false };

  const { url, apiKey } = resolveSupabaseConfig(deps, env);
  if (!url || !/^https?:\/\//i.test(url) || !apiKey) return { persisted: false };

  const timeoutMs = Number.isFinite(Number(deps.timeoutMs))
    ? Math.max(500, Math.min(10000, Number(deps.timeoutMs)))
    : DEFAULT_LOG_TIMEOUT_MS;

  const request = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: apiKey,
      authorization: `Bearer ${apiKey}`,
      prefer: 'return=minimal',
    },
    body: JSON.stringify(toDbRow(event)),
  };

  if (typeof AbortSignal === 'function' && typeof AbortSignal.timeout === 'function') {
    request.signal = AbortSignal.timeout(timeoutMs);
  }

  try {
    const response = await fetchImpl(`${url}/rest/v1/${AB_EVENTS_TABLE}`, request);
    if (!response || response.ok === false) {
      return { persisted: false, status: response ? response.status : null };
    }
    return { persisted: true };
  } catch {
    return { persisted: false };
  }
}

module.exports = {
  AB_EVENTS_TABLE,
  DEFAULT_GROQ_MODEL,
  DEFAULT_MERCURY_MODEL,
  DEFAULT_GROQ_PERCENT,
  isAbTestEnabled,
  isAbPersistEnabled,
  clampPercent,
  hashUserKey,
  computeBucket,
  assignAbVariant,
  toDbRow,
  logAiAbEvent,
};
