'use strict';

const {
  validateStreamHealthBatch,
  verifySupabaseJwt,
} = require('./apiSecurity');

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';
const STREAM_HEALTH_TABLE = 'dtunes_stream_health_events';
const DEFAULT_PERSIST_TIMEOUT_MS = 4000;
const MAX_ERROR_LOG_LENGTH = 512;

function resolveLogger(deps = {}) {
  if (typeof deps.logger === 'function') {
    return deps.logger;
  }
  if (deps.logger && typeof deps.logger.error === 'function') {
    return (...args) => deps.logger.error(...args);
  }
  return (...args) => console.error(...args);
}

function truncateErrorText(value, secretToRedact = '') {
  if (typeof value !== 'string') return '';
  let text = value;
  if (secretToRedact && text.includes(secretToRedact)) {
    text = text.split(secretToRedact).join('[redacted]');
  }
  return text.slice(0, MAX_ERROR_LOG_LENGTH);
}

function safeLogError(logger, message) {
  try {
    logger(message);
  } catch {
    // Never let logger failures break telemetry ingestion.
  }
}

function isStreamHealthPersistEnabled(deps = {}) {
  if (typeof deps.enabled === 'boolean') return deps.enabled;
  if (typeof deps.fetch === 'function') return true;
  if (process.env.DTUNES_STREAM_HEALTH_PERSIST === '0') return false;
  return (
    process.env.DTUNES_STREAM_HEALTH_PERSIST === '1' ||
    Boolean(process.env.VERCEL) ||
    Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_URL.trim())
  );
}

function resolveSupabaseWriteConfig(deps = {}) {
  const url = String(deps.supabaseUrl || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const apiKey = String(
    deps.supabaseKey ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
  return { url, apiKey };
}

function resolveSupabaseAuthConfig(deps = {}) {
  const url = String(deps.supabaseUrl || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const apiKey = String(
    deps.supabaseKey ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    DEFAULT_SUPABASE_ANON_KEY
  ).trim();
  return { url, apiKey };
}

function toDbRow(event, sessionType) {
  return {
    event_type: event.eventType,
    track_id: event.trackId,
    error_code: event.errorCode,
    error_reason: event.errorReason,
    retry_count: event.retryCount,
    stall_duration_ms: event.stallDurationMs,
    time_to_first_audio_ms: event.timeToFirstAudioMs,
    upstream_host: event.upstreamHost,
    is_online: event.isOnline,
    is_offline_track: event.isOfflineTrack,
    client_platform: event.platform,
    client_version: event.clientVersion,
    session_type: sessionType === 'authenticated' ? 'authenticated' : 'anonymous',
    client_timestamp: event.clientTimestamp,
  };
}

async function persistStreamHealthEvents(events, { sessionType = 'anonymous' } = {}, deps = {}) {
  if (!Array.isArray(events) || events.length === 0) return { persisted: false, count: 0 };
  if (!isStreamHealthPersistEnabled(deps)) return { persisted: false, count: 0 };

  const fetchImpl = deps.fetch || (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (typeof fetchImpl !== 'function') return { persisted: false, count: 0 };

  const { url, apiKey } = resolveSupabaseWriteConfig(deps);
  if (!url || !/^https?:\/\//i.test(url) || !apiKey) {
    return { persisted: false, count: 0 };
  }

  const rows = events.map((event) => toDbRow(event, sessionType));
  const timeoutMs = Number.isFinite(Number(deps.timeoutMs))
    ? Math.max(500, Math.min(15000, Number(deps.timeoutMs)))
    : DEFAULT_PERSIST_TIMEOUT_MS;

  const request = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: apiKey,
      authorization: `Bearer ${apiKey}`,
      prefer: 'return=minimal',
    },
    body: JSON.stringify(rows),
  };

  if (typeof AbortSignal === 'function' && typeof AbortSignal.timeout === 'function') {
    request.signal = AbortSignal.timeout(timeoutMs);
  }

  const logError = resolveLogger(deps);

  try {
    const response = await fetchImpl(`${url}/rest/v1/${STREAM_HEALTH_TABLE}`, request);
    if (!response || response.ok === false) {
      const status = response && typeof response.status === 'number' ? response.status : 'unknown';
      let errorBody = '';
      if (response && typeof response.text === 'function') {
        try {
          errorBody = truncateErrorText(await response.text(), apiKey);
        } catch {
          errorBody = '';
        }
      }
      safeLogError(
        logError,
        `[StreamHealthTelemetry] PostgREST write failed (status=${status})${errorBody ? `: ${errorBody}` : ''}`
      );
      return { persisted: false, count: 0 };
    }
    return { persisted: true, count: rows.length };
  } catch (error) {
    const message = truncateErrorText(
      error && typeof error.message === 'string' ? error.message : String(error || 'unknown error'),
      apiKey
    );
    safeLogError(logError, `[StreamHealthTelemetry] PostgREST write error: ${message}`);
    return { persisted: false, count: 0 };
  }
}

async function resolveSessionType(authorizationHeader, deps = {}) {
  if (typeof authorizationHeader !== 'string' || !authorizationHeader.trim()) {
    return 'anonymous';
  }
  const verifyImpl = typeof deps.verifySupabaseJwt === 'function'
    ? deps.verifySupabaseJwt
    : verifySupabaseJwt;
  const { url: supabaseUrl, apiKey: apikey } = resolveSupabaseAuthConfig(deps);
  const verifyOptions = { supabaseUrl, apikey };
  if (typeof deps.fetch === 'function') {
    verifyOptions.fetch = deps.fetch;
  }
  if (Number.isFinite(Number(deps.timeoutMs))) {
    verifyOptions.timeoutMs = Number(deps.timeoutMs);
  }
  try {
    const verifiedUserId = await verifyImpl(authorizationHeader, verifyOptions);
    return verifiedUserId ? 'authenticated' : 'anonymous';
  } catch {
    return 'anonymous';
  }
}

async function ingestStreamHealthBatch(body, options = {}, deps = {}) {
  const validation = validateStreamHealthBatch(body);
  if (!validation.ok) {
    return {
      ok: false,
      status: 400,
      error: validation.error,
      accepted: 0,
      persisted: false,
    };
  }

  const sessionType = await resolveSessionType(options.authorization, deps);
  const writeResult = await persistStreamHealthEvents(validation.events, { sessionType }, deps);

  return {
    ok: true,
    status: 202,
    accepted: validation.events.length,
    persisted: Boolean(writeResult.persisted),
  };
}

module.exports = {
  STREAM_HEALTH_TABLE,
  isStreamHealthPersistEnabled,
  resolveSupabaseWriteConfig,
  resolveSupabaseAuthConfig,
  resolveSessionType,
  toDbRow,
  persistStreamHealthEvents,
  ingestStreamHealthBatch,
};
