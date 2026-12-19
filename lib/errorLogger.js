'use strict';

const fs = require('node:fs');
const path = require('node:path');

let APP_VERSION = '0.0.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
    APP_VERSION = pkg.version.trim();
  }
} catch (_) {}

const SENSITIVE_KEY_RE = /(?:^|[_-])(token|access_token|refresh_token|id_token|secret|password|passwd|authorization|cookie|cookies|set-cookie|session|dverse_session|jwt|apikey|api_key|email|user_email)(?:$|[_-])/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SECRET_PARAM_RE = /([?&#;,\s]|^)(access_token|refresh_token|id_token|dverse_session|code|token|apikey|api_key|session|cookie)=([^&#\s;,]+)/gi;
const COOKIE_HEADER_RE = /\b(?:sb-[a-z0-9_-]+-auth-token|connect\.sid|sessionid|__Secure-[a-z0-9_-]+)=[^;\s]+/gi;

const ALLOWED_TELEMETRY_TYPES = new Set(['error', 'unhandledrejection', 'runtime', 'renderer']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function detectRuntime(explicitRuntime) {
  if (typeof explicitRuntime === 'string' && explicitRuntime.trim()) {
    return explicitRuntime.trim();
  }
  if (process.versions && process.versions.electron) return 'electron';
  if (process.env && process.env.VERCEL) return 'vercel';
  return 'node';
}

function truncateString(value, maxLen = 2000) {
  const str = String(value);
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen)}...[truncated]`;
}

function redactString(input, maxLen = 2000) {
  if (typeof input !== 'string') return '';
  const cleaned = input
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(COOKIE_HEADER_RE, '[REDACTED_COOKIE]')
    .replace(SECRET_PARAM_RE, '$1$2=[REDACTED]');
  return truncateString(cleaned, maxLen);
}

function stripUrlSensitiveParts(rawUrl, maxLen = 300) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed, 'https://tunes.d-verse.in');
    const isAbsolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
    const safe = isAbsolute ? `${parsed.origin}${parsed.pathname}` : parsed.pathname;
    return redactString(safe, maxLen);
  } catch (_) {
    const withoutQuery = trimmed.split(/[?#]/)[0];
    return redactString(withoutQuery, maxLen);
  }
}

function redactSensitive(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth > 5) return '[MAX_DEPTH]';

  if (value instanceof Error) {
    return serializeError(value);
  }

  if (typeof value === 'object') {
    if (seen.has(value)) return '[CIRCULAR]';
    seen.add(value);

    if (Array.isArray(value)) {
      return value.slice(0, 50).map((item) => redactSensitive(item, depth + 1, seen));
    }

    const out = {};
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitive(value[key], depth + 1, seen);
      }
    }
    return out;
  }

  return redactString(String(value));
}

function serializeError(err) {
  if (!err) {
    return { name: 'Error', message: 'Unknown error' };
  }
  if (typeof err === 'string') {
    return { name: 'Error', message: redactString(err, 500) };
  }
  const serialized = {
    name: redactString(String(err.name || 'Error'), 120),
    message: redactString(String(err.message || String(err)), 500),
  };
  if (typeof err.stack === 'string' && err.stack.trim()) {
    serialized.stack = redactString(err.stack, 2500);
  }
  if (err.code !== undefined && err.code !== null) {
    serialized.code = redactString(String(err.code), 80);
  }
  if (typeof err.status === 'number' && Number.isFinite(err.status)) {
    serialized.status = err.status;
  }
  return serialized;
}

function writeStructuredLog(entry, writer = console.error) {
  const line = JSON.stringify(entry);
  try {
    writer(line);
  } catch (_) {}
  return entry;
}

function logError(context, err, extra = {}, options = {}) {
  const safeExtra = extra && typeof extra === 'object' ? redactSensitive(extra) : {};
  const entry = {
    level: 'error',
    event: 'runtime_error',
    timestamp: new Date().toISOString(),
    service: 'd-tunes',
    version: APP_VERSION,
    runtime: detectRuntime(options.runtime || safeExtra.runtime),
    context: redactString(String(context || 'unknown'), 120),
    error: serializeError(err),
  };

  for (const [key, val] of Object.entries(safeExtra)) {
    if (!(key in entry) && val !== undefined) {
      entry[key] = val;
    }
  }

  return writeStructuredLog(entry, options.writer || console.error);
}

function hasDangerousKeys(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return false;
  if (Array.isArray(obj)) {
    return obj.some((item) => hasDangerousKeys(item, depth + 1));
  }
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) return true;
    if (hasDangerousKeys(obj[key], depth + 1)) return true;
  }
  return false;
}

function validateTelemetryPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Telemetry payload must be a JSON object' };
  }
  if (hasDangerousKeys(body)) {
    return { ok: false, error: 'Invalid telemetry payload keys' };
  }

  const rawMessage = typeof body.message === 'string'
    ? body.message.trim()
    : (body.error && typeof body.error.message === 'string' ? body.error.message.trim() : '');

  if (!rawMessage) {
    return { ok: false, error: 'message is required' };
  }

  const rawType = typeof body.type === 'string' ? body.type.trim().toLowerCase() : 'error';
  const type = ALLOWED_TELEMETRY_TYPES.has(rawType) ? rawType : 'error';

  const sanitized = {
    type,
    name: redactString(typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Error', 120),
    message: redactString(rawMessage, 500),
    stack: typeof body.stack === 'string' ? redactString(body.stack, 3000) : '',
    source: typeof body.source === 'string' ? stripUrlSensitiveParts(body.source, 300) : '',
    lineno: Number.isFinite(Number(body.lineno)) ? Math.max(0, Math.floor(Number(body.lineno))) : undefined,
    colno: Number.isFinite(Number(body.colno)) ? Math.max(0, Math.floor(Number(body.colno))) : undefined,
    url: typeof body.url === 'string' ? stripUrlSensitiveParts(body.url, 300) : '',
    version: typeof body.version === 'string' ? redactString(body.version.trim(), 40) : APP_VERSION,
    platform: typeof body.platform === 'string' ? redactString(body.platform.trim(), 40) : 'web',
    clientTimestamp: typeof body.timestamp === 'string' ? redactString(body.timestamp.trim(), 40) : undefined,
  };

  if (body.context && typeof body.context === 'object' && !Array.isArray(body.context)) {
    sanitized.context = redactSensitive(body.context);
  }

  // Drop undefined fields for cleaner JSON logs
  for (const key of Object.keys(sanitized)) {
    if (sanitized[key] === undefined || sanitized[key] === '') {
      delete sanitized[key];
    }
  }

  return { ok: true, value: sanitized };
}

function logTelemetryEvent(payload, meta = {}, options = {}) {
  const safeMeta = meta && typeof meta === 'object' ? redactSensitive(meta) : {};
  const entry = {
    level: 'error',
    event: 'client_error_telemetry',
    timestamp: new Date().toISOString(),
    service: 'd-tunes',
    version: APP_VERSION,
    runtime: detectRuntime(options.runtime),
    telemetry: redactSensitive(payload),
  };

  for (const [key, val] of Object.entries(safeMeta)) {
    if (!(key in entry) && val !== undefined) {
      entry[key] = val;
    }
  }

  return writeStructuredLog(entry, options.writer || console.error);
}

function createRateLimiter({ windowMs = 60_000, maxRequests = 20, maxKeys = 500 } = {}) {
  const buckets = new Map();

  function prune(now) {
    if (buckets.size < maxKeys) return;
    for (const [key, record] of buckets.entries()) {
      if (now >= record.resetAt) {
        buckets.delete(key);
      }
    }
    while (buckets.size >= maxKeys) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  return {
    check(key, now = Date.now()) {
      const safeKey = String(key || 'unknown').slice(0, 128);
      prune(now);
      let record = buckets.get(safeKey);
      if (!record || now >= record.resetAt) {
        record = { count: 0, resetAt: now + windowMs };
      }
      record.count += 1;
      buckets.delete(safeKey);
      buckets.set(safeKey, record);

      const allowed = record.count <= maxRequests;
      const retryAfterSeconds = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
      return {
        allowed,
        remaining: Math.max(0, maxRequests - record.count),
        retryAfterSeconds,
      };
    },
    reset() {
      buckets.clear();
    },
  };
}

let processHandlersInstalled = false;

function installProcessErrorHandlers(options = {}) {
  if (processHandlersInstalled && !options.force) return false;
  processHandlersInstalled = true;

  const targetProcess = options.targetProcess || process;
  const runtime = options.runtime;
  const writer = options.writer;

  targetProcess.on('uncaughtException', (err) => {
    logError('process.uncaughtException', err, { fatal: false }, { runtime, writer });
    if (typeof options.onError === 'function') {
      options.onError('uncaughtException', err);
    }
  });

  targetProcess.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    logError('process.unhandledRejection', err, { fatal: false }, { runtime, writer });
    if (typeof options.onError === 'function') {
      options.onError('unhandledRejection', err);
    }
  });

  return true;
}

module.exports = {
  APP_VERSION,
  detectRuntime,
  redactString,
  stripUrlSensitiveParts,
  redactSensitive,
  serializeError,
  logError,
  validateTelemetryPayload,
  logTelemetryEvent,
  createRateLimiter,
  installProcessErrorHandlers,
};
