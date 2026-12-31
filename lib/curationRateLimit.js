'use strict';

const MAX_RATE_LIMIT_ENTRIES = 1000;
const DEFAULT_RATE_LIMIT_MAX = 10;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_FORCE_REFRESH_MAX = 3;
const DEFAULT_FORCE_REFRESH_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

// Bounded per-caller fixed-window maps with LRU eviction:
// callerKey -> { count, resetAt }
const aiCurationLimits = new Map();
const forceRefreshLimits = new Map();

function parseNonNegativeInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 0) return Math.trunc(parsed);
  return fallback;
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
  return fallback;
}

function getCurationRateLimitConfig(overrides = {}) {
  const max = overrides.maxRequests !== undefined
    ? parseNonNegativeInt(overrides.maxRequests, DEFAULT_RATE_LIMIT_MAX)
    : parseNonNegativeInt(process.env.AI_CURATION_RATE_LIMIT_MAX, DEFAULT_RATE_LIMIT_MAX);

  const windowMs = overrides.windowMs !== undefined
    ? parsePositiveInt(overrides.windowMs, DEFAULT_RATE_LIMIT_WINDOW_MS)
    : parsePositiveInt(process.env.AI_CURATION_RATE_LIMIT_WINDOW_MS, DEFAULT_RATE_LIMIT_WINDOW_MS);

  const forceRefreshMax = overrides.forceRefreshMax !== undefined
    ? parseNonNegativeInt(overrides.forceRefreshMax, DEFAULT_FORCE_REFRESH_MAX)
    : parseNonNegativeInt(process.env.AI_CURATION_FORCE_REFRESH_MAX, DEFAULT_FORCE_REFRESH_MAX);

  const forceRefreshWindowMs = overrides.forceRefreshWindowMs !== undefined
    ? parsePositiveInt(overrides.forceRefreshWindowMs, DEFAULT_FORCE_REFRESH_WINDOW_MS)
    : parsePositiveInt(process.env.AI_CURATION_FORCE_REFRESH_WINDOW_MS, DEFAULT_FORCE_REFRESH_WINDOW_MS);

  return { max, windowMs, forceRefreshMax, forceRefreshWindowMs };
}

function normalizeCallerKey(callerKey) {
  if (typeof callerKey === 'string' && callerKey.trim()) {
    return callerKey.trim().slice(0, 160);
  }
  return 'anonymous';
}

function checkBucket(map, key, now, max) {
  if (max === 0) return { allowed: true, retryAfterSeconds: 0, existing: null };
  const existing = map.get(key);
  if (!existing || now >= existing.resetAt) {
    return { allowed: true, retryAfterSeconds: 0, existing: null };
  }
  if (existing.count >= max) {
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, retryAfterSeconds, existing };
  }
  return { allowed: true, retryAfterSeconds: 0, existing };
}

function incrementBucket(map, key, now, windowMs, max) {
  if (max === 0) return null;
  const existing = map.get(key);
  let entry;
  if (!existing || now >= existing.resetAt) {
    entry = { count: 1, resetAt: now + windowMs };
  } else {
    entry = { count: existing.count + 1, resetAt: existing.resetAt };
  }
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, entry);
  return entry;
}

/**
 * Enforces bounded per-caller rate limits for AI curation routes.
 * Checks both general AI quota and (when `forceRefresh` is true) the stricter
 * force-refresh quota before incrementing either bucket so a rejected request
 * does not consume quota from the other bucket.
 */
function consumeCurationRateLimit(callerKey, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const forceRefresh = Boolean(options.forceRefresh);
  const { max, windowMs, forceRefreshMax, forceRefreshWindowMs } = getCurationRateLimitConfig(options);
  const key = normalizeCallerKey(callerKey);

  const generalCheck = checkBucket(aiCurationLimits, key, now, max);
  if (!generalCheck.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: generalCheck.retryAfterSeconds,
      reason: 'rate_limited',
      remaining: 0,
    };
  }

  if (forceRefresh) {
    const frCheck = checkBucket(forceRefreshLimits, key, now, forceRefreshMax);
    if (!frCheck.allowed) {
      return {
        allowed: false,
        retryAfterSeconds: frCheck.retryAfterSeconds,
        reason: 'force_refresh_rate_limited',
        remaining: 0,
      };
    }
  }

  const generalEntry = incrementBucket(aiCurationLimits, key, now, windowMs, max);
  if (forceRefresh) {
    incrementBucket(forceRefreshLimits, key, now, forceRefreshWindowMs, forceRefreshMax);
  }

  const remaining = max === 0
    ? Number.POSITIVE_INFINITY
    : Math.max(0, max - (generalEntry ? generalEntry.count : 0));

  return {
    allowed: true,
    retryAfterSeconds: 0,
    reason: null,
    remaining,
  };
}

function resetCurationRateLimits() {
  aiCurationLimits.clear();
  forceRefreshLimits.clear();
}

function getCurationRateLimitMapSizes() {
  return {
    general: aiCurationLimits.size,
    forceRefresh: forceRefreshLimits.size,
  };
}

module.exports = {
  MAX_RATE_LIMIT_ENTRIES,
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  DEFAULT_FORCE_REFRESH_MAX,
  DEFAULT_FORCE_REFRESH_WINDOW_MS,
  getCurationRateLimitConfig,
  consumeCurationRateLimit,
  resetCurationRateLimits,
  getCurationRateLimitMapSizes,
};
