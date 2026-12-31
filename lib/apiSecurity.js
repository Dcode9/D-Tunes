'use strict';

const net = require('node:net');

const MAX_USER_ID_LENGTH = 128;
const MAX_STRING_LENGTH = 256;
const DEFAULT_LIST_MAX = 25;
const MAX_ID_LIST = 100;
const MAX_SESSION_HISTORY = 50;
const MAX_BODY_NODES = 5000;
const MAX_AUTH_TOKEN_LENGTH = 8192;
const DEFAULT_AUTH_TIMEOUT_MS = 5000;
// Same project defaults as lib/jsonStore.js, lib/emailService.js and
// lib/trackCatalogService.js. Vercel does not set SUPABASE_URL/SUPABASE_ANON_KEY
// for this project, and Supabase's /auth/v1/user rejects a request that carries
// only the bearer token ("No API key found"), so token verification needs both.
const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const DEFAULT_PLAYLIST_TYPE = 'for-you';
const PLAYLIST_TYPES_ALLOWED = new Set([
  'for-you',
  'recently-obsessed',
  'similar',
  'artist-radio',
  'late-night',
  'language-mix',
  'discovery',
  'discover-weekly',
  'daily-mix-1',
  'daily-mix-2',
  'release-radar',
  'chill-vibes',
  'mood',
]);

const EVENT_TYPES_ALLOWED = new Set([
  'play_start',
  'search_play',
  'play_complete',
  'play_pause',
  'skip',
  'like',
  'unlike',
  'repeat',
  'queue_add',
  'playlist_add',
  'share',
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSafeKey(key) {
  return typeof key === 'string' && !FORBIDDEN_KEYS.has(key);
}

function hasUnsafeKeys(value, budget = { count: 0 }) {
  if (value === null || typeof value !== 'object') return false;
  if (budget.count++ > MAX_BODY_NODES) return true;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasUnsafeKeys(item, budget)) return true;
    }
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!isSafeKey(key)) return true;
    if (hasUnsafeKeys(value[key], budget)) return true;
  }
  return false;
}

function sanitizeBody(body) {
  if (!isPlainObject(body)) return { ok: false, value: {} };
  if (hasUnsafeKeys(body)) return { ok: false, value: {} };
  return { ok: true, value: body };
}

function toSafeString(value, maxLength = MAX_STRING_LENGTH) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

/**
 * Normalizes a client-supplied user identifier so it can never be an object,
 * contain control characters, pollute prototypes, or grow without bound.
 * Invalid values collapse to the shared "anonymous" identity.
 */
function normalizeUserId(value) {
  if (typeof value !== 'string') return 'anonymous';
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .replace(/[^A-Za-z0-9._:@-]/g, '');
  if (!cleaned) return 'anonymous';
  if (cleaned.length > MAX_USER_ID_LENGTH) return 'anonymous';
  if (FORBIDDEN_KEYS.has(cleaned)) return 'anonymous';
  return cleaned;
}

/**
 * Returns a bounded, de-duplicated array of trimmed strings. Non-array input
 * and non-string entries are dropped rather than coerced.
 */
function sanitizeStringList(value, max = DEFAULT_LIST_MAX) {
  if (!Array.isArray(value)) return [];
  const cap = clampLimit(max, 0, MAX_ID_LIST, DEFAULT_LIST_MAX);
  const seen = new Set();
  const result = [];
  for (const entry of value) {
    if (result.length >= cap) break;
    if (typeof entry !== 'string') continue;
    const cleaned = entry.trim().slice(0, MAX_STRING_LENGTH);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

/**
 * Clamps a limit to [min, max]. NaN, negative, non-numeric, or missing values
 * fall back to `fallback` (defaults to `min`) instead of reaching the engine.
 */
function clampLimit(value, min = 1, max = 100, fallback = min) {
  const low = Number.isFinite(Number(min)) ? Math.max(0, Math.trunc(Number(min))) : 0;
  const high = Number.isFinite(Number(max)) ? Math.max(low, Math.trunc(Number(max))) : low;
  const fallbackValue = Number.isFinite(Number(fallback))
    ? Math.min(high, Math.max(low, Math.trunc(Number(fallback))))
    : low;

  if (value === null || value === undefined || value === '') return fallbackValue;
  if (typeof value !== 'number' && typeof value !== 'string') return fallbackValue;

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallbackValue;
  return Math.max(low, Math.min(high, Math.round(parsed)));
}

function sanitizeSessionHistory(value, max = MAX_SESSION_HISTORY) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const entry of value) {
    if (result.length >= max) break;
    if (!isPlainObject(entry) || hasUnsafeKeys(entry)) continue;
    const cleaned = {
      id: toSafeString(entry.id, 128),
      saavn_id: toSafeString(entry.saavn_id ?? entry.saavnId, 128),
      saavnId: toSafeString(entry.saavnId, 128),
      title: toSafeString(entry.title, MAX_STRING_LENGTH),
      name: toSafeString(entry.name, MAX_STRING_LENGTH),
      artist: toSafeString(entry.artist, MAX_STRING_LENGTH),
      primary_artists: toSafeString(entry.primary_artists ?? entry.primaryArtists, MAX_STRING_LENGTH),
      primaryArtists: toSafeString(entry.primaryArtists, MAX_STRING_LENGTH),
    };
    if (Object.values(cleaned).some(Boolean)) result.push(cleaned);
  }
  return result;
}

function normalizePlaylistType(value) {
  const cleaned = toSafeString(value, 40);
  return PLAYLIST_TYPES_ALLOWED.has(cleaned) ? cleaned : DEFAULT_PLAYLIST_TYPE;
}

function exclusionFields(value) {
  return {
    excludedSongIds: sanitizeStringList(value.excludedSongIds, MAX_ID_LIST),
    dislikedSongIds: sanitizeStringList(value.dislikedSongIds, MAX_ID_LIST),
    currentQueueIds: sanitizeStringList(value.currentQueueIds, MAX_ID_LIST),
    negativeTitles: sanitizeStringList(value.negativeTitles, DEFAULT_LIST_MAX),
    sessionHistory: sanitizeSessionHistory(value.sessionHistory),
  };
}

/**
 * Validates an autoplay request body. Always returns `{ ok, value }`; `ok` is
 * false for non-object bodies, prototype-pollution keys, or pathologically
 * large payloads. `value` is always safe to consume with defaults applied.
 */
function validateAutoplayBody(body) {
  const { ok, value } = sanitizeBody(body);
  return {
    ok,
    value: {
      userId: normalizeUserId(value.userId),
      limit: clampLimit(value.limit, 8, 25, 8),
      seedSongId: toSafeString(value.seedSongId, 128),
      seedTitle: toSafeString(value.seedTitle, 256),
      seedArtist: toSafeString(value.seedArtist, 128),
      ...exclusionFields(value),
    },
  };
}

/**
 * Validates a recommendations request body. See validateAutoplayBody.
 */
function validateRecommendationsBody(body) {
  const { ok, value } = sanitizeBody(body);
  return {
    ok,
    value: {
      userId: normalizeUserId(value.userId),
      limit: clampLimit(value.limit, 15, 25, 15),
      type: normalizePlaylistType(value.type),
      ...exclusionFields(value),
    },
  };
}

/**
 * Validates a Vibe Mix request body. See validateAutoplayBody.
 */
function validateVibeMixBody(body) {
  const { ok, value } = sanitizeBody(body);
  return {
    ok,
    value: {
      userId: normalizeUserId(value.userId),
      prompt: toSafeString(value.prompt ?? value.vibePrompt, MAX_STRING_LENGTH),
      isTimeCapsule: value.isTimeCapsule === true,
      infuseTaste: value.infuseTaste !== false,
      limit: clampLimit(value.limit, 8, 10, 10),
      taste: sanitizeTaste(value.taste),
      ...exclusionFields(value),
    },
  };
}

const MAX_TASTE_LIST = 200;
const MAX_TASTE_PLAYLISTS = 10;
const MAX_PLAYLIST_SONGS = 10;

function sanitizeTasteSong(entry) {
  if (!isPlainObject(entry) || hasUnsafeKeys(entry)) return null;
  const title = toSafeString(entry.title ?? entry.name, MAX_STRING_LENGTH);
  const artist = toSafeString(entry.artist ?? entry.primary_artists ?? entry.primaryArtists, MAX_STRING_LENGTH);
  if (!title && !artist) return null;
  return {
    title,
    artist,
    duration: clampLimit(entry.duration, 0, 86400, 0),
    playedAt: toSafeString(entry.playedAt ?? entry.played_at, 64),
  };
}

function sanitizeTasteSongs(value, max) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const entry of value) {
    if (result.length >= max) break;
    const clean = sanitizeTasteSong(entry);
    if (clean) result.push(clean);
  }
  return result;
}

function sanitizeTasteStats(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const entry of value) {
    if (result.length >= 25) break;
    if (!isPlainObject(entry) || hasUnsafeKeys(entry)) continue;
    const title = toSafeString(entry.title ?? entry.name, MAX_STRING_LENGTH);
    if (!title) continue;
    result.push({
      title,
      artist: toSafeString(entry.artist ?? entry.primary_artists, MAX_STRING_LENGTH),
      playCount: clampLimit(entry.playCount ?? entry.play_count, 0, 1000000, 0),
      durationMs: clampLimit(entry.durationMs ?? entry.total_duration_ms, 0, 1e12, 0),
    });
  }
  return result;
}

function sanitizeTasteArtists(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const entry of value) {
    if (result.length >= 15) break;
    if (!isPlainObject(entry) || hasUnsafeKeys(entry)) continue;
    const name = toSafeString(entry.name ?? entry.artist, 128);
    if (!name) continue;
    result.push({ name, count: clampLimit(entry.count ?? entry.playCount, 0, 1000000, 0) });
  }
  return result;
}

function sanitizeTastePlaylists(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const entry of value) {
    if (result.length >= MAX_TASTE_PLAYLISTS) break;
    if (!isPlainObject(entry) || hasUnsafeKeys(entry)) continue;
    const name = toSafeString(entry.name, 128);
    if (!name) continue;
    const songs = sanitizeTasteSongs(entry.songs, MAX_PLAYLIST_SONGS);
    result.push({ name, count: clampLimit(entry.count, 0, 100000, songs.length), songs });
  }
  return result;
}

function sanitizeTaste(value) {
  if (!isPlainObject(value) || hasUnsafeKeys(value)) return null;
  return {
    playlists: sanitizeTastePlaylists(value.playlists),
    stats: sanitizeTasteStats(value.stats),
    history: sanitizeTasteSongs(value.history, 50),
    artists: sanitizeTasteArtists(value.artists),
    liked: sanitizeTasteSongs(value.liked ?? value.likedSongs, MAX_TASTE_LIST),
    library: sanitizeTasteSongs(value.library ?? value.librarySongs, MAX_TASTE_LIST),
    disliked: sanitizeTasteSongs(value.disliked ?? value.dislikedSongs, MAX_TASTE_LIST),
  };
}

/**
 * Validates a daily-mixes request body. See validateAutoplayBody.
 */
function validateMixesBody(body) {
  const { ok, value } = sanitizeBody(body);
  return {
    ok,
    value: {
      userId: normalizeUserId(value.userId),
      limit: clampLimit(value.limit, 15, 25, 15),
      forceRefresh: value.forceRefresh === true || value.refresh === true,
      taste: sanitizeTaste(value.taste),
      ...exclusionFields(value),
    },
  };
}

/**
 * Validates a feedback request body and derives the event type. Always returns
 * `{ ok, value }`; an empty `songId` means the caller should no-op.
 */
function validateFeedbackBody(body) {
  const { ok, value } = sanitizeBody(body);
  const song = isPlainObject(value.song) && !hasUnsafeKeys(value.song) ? value.song : {};

  const isLiked = value.isLiked === true ? true : value.isLiked === false ? false : undefined;
  const rawEventType = toSafeString(value.eventType, 40);
  const eventType = EVENT_TYPES_ALLOWED.has(rawEventType)
    ? rawEventType
    : (isLiked === false ? 'unlike' : 'like');

  return {
    ok,
    value: {
      userId: normalizeUserId(value.userId),
      songId: toSafeString(value.songId ?? value.saavn_id ?? song.saavn_id ?? song.id, 128),
      eventType,
      mixKey: toSafeString(value.mixKey, 64) || null,
      reason: toSafeString(value.reason, MAX_STRING_LENGTH) || null,
      isLiked,
    },
  };
}

function clampFloat(value, min = 0, max = 1000, fallback = min) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'number' && typeof value !== 'string') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  const clamped = Math.min(max, Math.max(min, parsed));
  return Math.round(clamped * 100) / 100;
}

const MAX_WRAPPED_TOP_ITEMS = 5;

function sanitizeWrappedTopSongs(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const entry of value) {
    if (result.length >= MAX_WRAPPED_TOP_ITEMS) break;
    if (!isPlainObject(entry) || hasUnsafeKeys(entry)) continue;
    const title = toSafeString(entry.title, 60);
    const artist = toSafeString(entry.artist, 60);
    if (!title && !artist) continue;
    result.push({
      title,
      artist,
      playCount: clampLimit(entry.playCount, 0, 1000000, 1),
    });
  }
  return result;
}

function sanitizeWrappedTopArtists(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const entry of value) {
    if (result.length >= MAX_WRAPPED_TOP_ITEMS) break;
    if (!isPlainObject(entry) || hasUnsafeKeys(entry)) continue;
    const name = toSafeString(entry.name, 50);
    if (!name) continue;
    result.push({
      name,
      playCount: clampLimit(entry.playCount, 0, 1000000, 1),
      sharePct: clampLimit(entry.sharePct, 0, 100, 0),
    });
  }
  return result;
}

/**
 * Validates and sanitizes a Wrapped Persona request body so malformed or
 * oversized fields cannot reach prompt construction.
 */
function validateWrappedPersonaBody(body) {
  const { ok, value } = sanitizeBody(body);
  return {
    ok,
    value: {
      userId: normalizeUserId(value.userId),
      year: clampLimit(value.year, 2000, 2100, 2026),
      totalMinutes: clampLimit(value.totalMinutes, 0, 10000000, 0),
      totalPlays: clampLimit(value.totalPlays, 0, 10000000, 0),
      uniqueTracks: clampLimit(value.uniqueTracks, 0, 1000000, 0),
      uniqueArtists: clampLimit(value.uniqueArtists, 0, 1000000, 0),
      repeatRatio: clampFloat(value.repeatRatio, 0, 1000, 1),
      longestStreakDays: clampLimit(value.longestStreakDays, 0, 3660, 0),
      peakMonth: toSafeString(value.peakMonth, 20),
      peakPeriod: toSafeString(value.peakPeriod, 20) || 'evening',
      topSongs: sanitizeWrappedTopSongs(value.topSongs),
      topArtists: sanitizeWrappedTopArtists(value.topArtists),
    },
  };
}

/**
 * Opt-in authentication switch. Existing anonymous clients and tests keep
 * working unless DTUNES_REQUIRE_AUTH is explicitly set to "1".
 */
function isAuthRequired() {
  return process.env.DTUNES_REQUIRE_AUTH === '1';
}

/**
 * Verifies a Supabase access token by calling GET {SUPABASE_URL}/auth/v1/user
 * with the supplied Bearer token. Returns the authenticated user id, or null
 * when the header, environment, or token is missing/invalid. Never logs the
 * header or token.
 *
 * Wiring in server.js (do not enable unless DTUNES_REQUIRE_AUTH === '1'):
 *
 *   const { verifySupabaseJwt, isAuthRequired, normalizeUserId } = require('./lib/apiSecurity');
 *
 *   // inside handleApi, before calling a recommendation builder:
 *   const body = await parseBody(req).catch(() => ({}));
 *   if (isAuthRequired()) {
 *     const verifiedUserId = await verifySupabaseJwt(req.headers.authorization);
 *     if (!verifiedUserId) return sendJson(res, 401, { error: 'Unauthorized' });
 *     body.userId = verifiedUserId; // override any client-supplied id
 *   } else {
 *     body.userId = normalizeUserId(body.userId);
 *   }
 *
 * @param {string} authorizationHeader Raw `Authorization` header value.
 * @param {{ fetch?: Function, supabaseUrl?: string, apikey?: string, timeoutMs?: number }} [options]
 * @returns {Promise<string|null>}
 */
async function verifySupabaseJwt(authorizationHeader, options = {}) {
  if (typeof authorizationHeader !== 'string') return null;

  const match = /^Bearer\s+([A-Za-z0-9._-]{20,8192})$/i.exec(authorizationHeader.trim());
  if (!match) return null;
  const token = match[1];
  if (token.length > MAX_AUTH_TOKEN_LENGTH) return null;

  const fetchImpl = options.fetch || (typeof fetch === 'function' ? fetch : null);
  if (typeof fetchImpl !== 'function') return null;

  const supabaseUrl = options.supabaseUrl || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL;
  if (typeof supabaseUrl !== 'string' || !supabaseUrl.trim()) return null;

  const baseUrl = supabaseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) return null;

  const headers = { Authorization: `Bearer ${token}` };
  const apikey = options.apikey || process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;
  if (typeof apikey === 'string' && apikey.trim()) headers.apikey = apikey.trim();

  const timeoutMs = clampLimit(options.timeoutMs, 1000, 30000, DEFAULT_AUTH_TIMEOUT_MS);
  const request = { method: 'GET', headers };
  if (typeof AbortSignal === 'function' && typeof AbortSignal.timeout === 'function') {
    request.signal = AbortSignal.timeout(timeoutMs);
  }

  try {
    const response = await fetchImpl(`${baseUrl}/auth/v1/user`, request);
    if (!response || !response.ok) return null;
    const payload = await response.json().catch(() => null);
    const rawId = payload && (payload.id || (payload.user && payload.user.id));
    const userId = normalizeUserId(rawId);
    return userId === 'anonymous' ? null : userId;
  } catch (error) {
    return null;
  }
}

const DEFAULT_ALLOWED_ORIGINS = Object.freeze(['https://tunes.d-verse.in']);
const ALLOWED_CORS_METHODS = 'GET,POST,HEAD,OPTIONS';
const ALLOWED_CORS_HEADERS = 'Content-Type, Authorization, X-Requested-With, Range, If-Range';
const EXPOSED_CORS_HEADERS = 'Content-Length, Content-Range, Accept-Ranges';
const CORS_MAX_AGE = '86400';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "script-src 'self' https://cdn.jsdelivr.net https://accounts.google.com",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https: dtunes-media:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://cdn.jsdelivr.net https://fonts.googleapis.com https://fonts.gstatic.com https://jiosaavn-api-taupe-phi.vercel.app https://lrclib.net https://ai.d-verse.in https://tunes.d-verse.in https://d-verse.in https://www.d-verse.in https://saavncdn.com https://c.saavncdn.com https://*.saavncdn.com https://cdnsrv.jio.com https://*.cdnsrv.jio.com https://jiocdn.com https://*.jiocdn.com https://www.cloudflare.com https://open.spotify.com https://api.spotify.com https://accounts.spotify.com https://raw.githubusercontent.com http://127.0.0.1:49200",
  "frame-src 'self' https://accounts.google.com https://d-verse.in https://www.d-verse.in",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join('; ');

const PERMISSIONS_POLICY = 'autoplay=*, identity-credentials-get=(self "https://accounts.google.com")';
const CROSS_ORIGIN_OPENER_POLICY = 'same-origin-allow-popups';
const STRICT_TRANSPORT_SECURITY = 'max-age=31536000; includeSubDomains';

const LOCAL_WILDCARD_ORIGINS = new Set(['http://localhost:*', 'http://127.0.0.1:*']);

function normalizeOriginEntry(entry) {
  if (typeof entry !== 'string') return null;
  const trimmed = entry.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '*') return null;
  const lower = trimmed.toLowerCase();
  if (LOCAL_WILDCARD_ORIGINS.has(lower)) return lower;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch (_) {
    return null;
  }
}

function getAllowedOrigins(env = process.env) {
  const raw = env && typeof env.DTUNES_ALLOWED_ORIGINS === 'string'
    ? env.DTUNES_ALLOWED_ORIGINS
    : '';
  if (!raw.trim()) return [...DEFAULT_ALLOWED_ORIGINS];
  const seen = new Set();
  const parsed = [];
  for (const part of raw.split(',')) {
    const normalized = normalizeOriginEntry(part);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      parsed.push(normalized);
    }
  }
  return parsed.length > 0 ? parsed : [...DEFAULT_ALLOWED_ORIGINS];
}

function resolveAllowedOrigin(origin, options = {}) {
  if (typeof origin !== 'string') return null;
  const trimmed = origin.trim();
  if (!trimmed || trimmed === '*') return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
  if (parsed.origin !== trimmed.toLowerCase() && parsed.origin !== trimmed) {
    // Reject non-canonical origin strings (e.g. default port mismatches or trailing slashes).
    if (trimmed.endsWith('/')) return null;
  }

  const normalizedOrigin = parsed.origin;
  const allowlist = Array.isArray(options.allowedOrigins)
    ? options.allowedOrigins.map(normalizeOriginEntry).filter(Boolean)
    : getAllowedOrigins(options.env || process.env);

  for (const allowed of allowlist) {
    if (allowed === normalizedOrigin) return normalizedOrigin;
    if (allowed === 'http://localhost:*' && parsed.protocol === 'http:' && parsed.hostname === 'localhost') {
      return normalizedOrigin;
    }
    if (allowed === 'http://127.0.0.1:*' && parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1') {
      return normalizedOrigin;
    }
  }

  return null;
}

function mergeVaryHeader(existingVary, ...tokens) {
  const seen = new Set();
  const result = [];
  const add = (value) => {
    if (typeof value !== 'string') return;
    for (const part of value.split(',')) {
      const token = part.trim();
      if (!token) continue;
      const key = token.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(token);
    }
  };
  add(existingVary);
  for (const token of tokens) add(token);
  return result.join(', ');
}

function buildCorsHeaders(origin, options = {}) {
  const matchedOrigin = resolveAllowedOrigin(origin, options);
  const headers = {
    vary: mergeVaryHeader(options.existingVary, 'Origin'),
  };
  if (matchedOrigin) {
    headers['access-control-allow-origin'] = matchedOrigin;
  }
  if (options.preflight) {
    headers['access-control-allow-methods'] = ALLOWED_CORS_METHODS;
    headers['access-control-allow-headers'] = ALLOWED_CORS_HEADERS;
    headers['access-control-expose-headers'] = EXPOSED_CORS_HEADERS;
    headers['access-control-max-age'] = CORS_MAX_AGE;
  }
  return headers;
}

function buildSecurityHeaders() {
  return {
    'content-security-policy': CONTENT_SECURITY_POLICY,
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'strict-transport-security': STRICT_TRANSPORT_SECURITY,
    'permissions-policy': PERMISSIONS_POLICY,
    'cross-origin-opener-policy': CROSS_ORIGIN_OPENER_POLICY,
  };
}

const STREAM_HEALTH_MAX_BATCH_EVENTS = 50;
const STREAM_HEALTH_MAX_BODY_BYTES = 64 * 1024;
const STREAM_HEALTH_MAX_DURATION_MS = 60 * 60 * 1000;

const STREAM_HEALTH_EVENT_TYPES = new Set([
  'media_error',
  'play_failure',
  'retry_attempt',
  'buffer_stall',
  'time_to_first_audio',
  'forced_skip',
]);

const STREAM_HEALTH_PLATFORMS = new Set([
  'web',
  'pwa',
  'mobile-web',
  'desktop',
]);

function sanitizeHost(value) {
  const raw = toSafeString(value, 256);
  if (!raw) return null;
  let candidate = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      candidate = new URL(raw).hostname;
    } catch {
      return null;
    }
  } else {
    candidate = raw.split(/[/?#]/)[0].split('@').pop().split(':')[0];
  }
  const cleaned = candidate.toLowerCase().replace(/[^a-z0-9.-]/g, '').slice(0, 128);
  if (!cleaned || cleaned.startsWith('.') || cleaned.endsWith('.')) return null;
  return cleaned;
}

function sanitizeOptionalNonNegativeInt(value, max) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.min(max, Math.round(parsed));
}

function sanitizeIsoTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 64);
  if (!trimmed) return null;
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function sanitizeErrorReason(value) {
  const raw = toSafeString(value, 64);
  if (!raw) return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[^A-Za-z0-9._: -]/g, '').trim();
  return cleaned || null;
}

function validateStreamHealthEvent(entry) {
  if (!isPlainObject(entry) || hasUnsafeKeys(entry)) {
    return { ok: false, error: 'Each telemetry event must be a plain object' };
  }
  const eventType = toSafeString(entry.eventType ?? entry.event_type, 40);
  if (!STREAM_HEALTH_EVENT_TYPES.has(eventType)) {
    return { ok: false, error: `Invalid stream health eventType: ${eventType || 'missing'}` };
  }

  const rawPlatform = toSafeString(entry.platform ?? entry.clientPlatform ?? entry.client_platform, 32).toLowerCase();
  const platform = STREAM_HEALTH_PLATFORMS.has(rawPlatform) ? rawPlatform : 'web';

  const trackId = toSafeString(entry.trackId ?? entry.track_id ?? entry.songId, 128) || null;
  const errorCode = sanitizeOptionalNonNegativeInt(entry.errorCode ?? entry.error_code ?? entry.mediaErrorCode, 99);
  const errorReason = sanitizeErrorReason(entry.errorReason ?? entry.error_reason);
  const retryCount = clampLimit(entry.retryCount ?? entry.retry_count, 0, 100, 0);
  const stallDurationMs = sanitizeOptionalNonNegativeInt(
    entry.stallDurationMs ?? entry.stall_duration_ms,
    STREAM_HEALTH_MAX_DURATION_MS
  );
  const timeToFirstAudioMs = sanitizeOptionalNonNegativeInt(
    entry.timeToFirstAudioMs ?? entry.time_to_first_audio_ms,
    STREAM_HEALTH_MAX_DURATION_MS
  );
  const upstreamHost = sanitizeHost(entry.upstreamHost ?? entry.upstream_host);
  const isOnline = typeof entry.isOnline === 'boolean'
    ? entry.isOnline
    : (typeof entry.is_online === 'boolean' ? entry.is_online : null);
  const isOfflineTrack = typeof entry.isOfflineTrack === 'boolean'
    ? entry.isOfflineTrack
    : (typeof entry.is_offline_track === 'boolean' ? entry.is_offline_track : null);
  const clientVersion = sanitizeErrorReason(entry.clientVersion ?? entry.client_version);
  const clientTimestamp = sanitizeIsoTimestamp(entry.timestamp ?? entry.clientTimestamp ?? entry.client_timestamp);

  return {
    ok: true,
    value: {
      eventType,
      trackId,
      errorCode,
      errorReason,
      retryCount,
      stallDurationMs,
      timeToFirstAudioMs,
      upstreamHost,
      isOnline,
      isOfflineTrack,
      platform,
      clientVersion,
      clientTimestamp,
    },
  };
}

/**
 * Validates a stream health telemetry batch payload.
 * Rejects non-object bodies, prototype pollution keys, missing/empty/oversized
 * event arrays, and events with unknown event types. Never accepts PII, auth
 * tokens, or raw user-agent strings.
 */
function validateStreamHealthBatch(body) {
  const { ok, value } = sanitizeBody(body);
  if (!ok) {
    return { ok: false, error: 'Invalid telemetry payload', events: [] };
  }
  if (!Array.isArray(value.events) || value.events.length === 0) {
    return { ok: false, error: 'events must be a non-empty array', events: [] };
  }
  if (value.events.length > STREAM_HEALTH_MAX_BATCH_EVENTS) {
    return {
      ok: false,
      error: `Batch exceeds maximum of ${STREAM_HEALTH_MAX_BATCH_EVENTS} events`,
      events: [],
    };
  }

  const normalizedEvents = [];
  for (let i = 0; i < value.events.length; i++) {
    const check = validateStreamHealthEvent(value.events[i]);
    if (!check.ok) {
      return { ok: false, error: `events[${i}]: ${check.error}`, events: [] };
    }
    normalizedEvents.push(check.value);
  }

  return { ok: true, error: null, events: normalizedEvents };
}

const FEEDBACK_MAX_BODY_BYTES = 16 * 1024;

const USER_FEEDBACK_LIMITS = Object.freeze({
  name: 120,
  email: 254,
  category: 40,
  messageMin: 1,
  messageMax: 2000,
  ratingMin: 1,
  ratingMax: 5,
  userAgent: 512,
  appVersion: 64,
});

const USER_FEEDBACK_CATEGORIES = new Set([
  'general',
  'ai',
  'ai_safety',
  'ai_report',
  'audio_quality',
  'feature_request',
  'bug_report',
  'android_app',
  'wear_os',
  'other',
]);

function stripControlChars(value) {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/**
 * Validates and normalizes a user feedback / review / AI safety report submission
 * payload for POST /api/feedback. Enforces strict column length and rating bounds
 * matching public.dtunes_feedback CHECK constraints and ignores any client-supplied
 * user_id / userId fields.
 */
function validateUserFeedbackBody(body, options = {}) {
  const { ok, value } = sanitizeBody(body);
  if (!ok) {
    return { ok: false, error: 'Invalid feedback payload', value: null };
  }

  if (typeof value.message !== 'string') {
    return { ok: false, error: 'Feedback message is required', value: null };
  }
  const message = stripControlChars(value.message).trim();
  if (message.length < USER_FEEDBACK_LIMITS.messageMin) {
    return { ok: false, error: 'Feedback message cannot be empty', value: null };
  }
  if (message.length > USER_FEEDBACK_LIMITS.messageMax) {
    return {
      ok: false,
      error: `Feedback message must be at most ${USER_FEEDBACK_LIMITS.messageMax} characters`,
      value: null,
    };
  }

  let name = null;
  if (value.name !== undefined && value.name !== null) {
    if (typeof value.name !== 'string') {
      return { ok: false, error: 'Name must be a string', value: null };
    }
    const trimmedName = stripControlChars(value.name).trim();
    if (trimmedName.length > USER_FEEDBACK_LIMITS.name) {
      return {
        ok: false,
        error: `Name must be at most ${USER_FEEDBACK_LIMITS.name} characters`,
        value: null,
      };
    }
    name = trimmedName || null;
  }

  let email = null;
  if (value.email !== undefined && value.email !== null) {
    if (typeof value.email !== 'string') {
      return { ok: false, error: 'Email must be a string', value: null };
    }
    const trimmedEmail = stripControlChars(value.email).trim();
    if (trimmedEmail.length > USER_FEEDBACK_LIMITS.email) {
      return {
        ok: false,
        error: `Email must be at most ${USER_FEEDBACK_LIMITS.email} characters`,
        value: null,
      };
    }
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      return { ok: false, error: 'Email must be a valid email address', value: null };
    }
    email = trimmedEmail || null;
  }

  let category = 'general';
  if (value.category !== undefined && value.category !== null && value.category !== '') {
    if (typeof value.category !== 'string') {
      return { ok: false, error: 'Category must be a string', value: null };
    }
    const trimmedCategory = stripControlChars(value.category).trim().toLowerCase();
    if (trimmedCategory.length > USER_FEEDBACK_LIMITS.category || !USER_FEEDBACK_CATEGORIES.has(trimmedCategory)) {
      return { ok: false, error: 'Invalid feedback category', value: null };
    }
    category = trimmedCategory;
  }

  let rating = null;
  if (value.rating !== undefined && value.rating !== null && value.rating !== '') {
    if (typeof value.rating !== 'number' && typeof value.rating !== 'string') {
      return { ok: false, error: 'Rating must be an integer between 1 and 5', value: null };
    }
    const parsedRating = Number(value.rating);
    if (
      !Number.isInteger(parsedRating) ||
      parsedRating < USER_FEEDBACK_LIMITS.ratingMin ||
      parsedRating > USER_FEEDBACK_LIMITS.ratingMax
    ) {
      return { ok: false, error: 'Rating must be an integer between 1 and 5', value: null };
    }
    rating = parsedRating;
  }

  const rawUserAgent = value.user_agent ?? value.userAgent ?? options.userAgent ?? null;
  let userAgent = null;
  if (typeof rawUserAgent === 'string') {
    const cleanedUa = stripControlChars(rawUserAgent).trim();
    userAgent = cleanedUa ? cleanedUa.slice(0, USER_FEEDBACK_LIMITS.userAgent) : null;
  }

  const rawAppVersion = value.app_version ?? value.appVersion ?? 'web';
  let appVersion = 'web';
  if (rawAppVersion !== undefined && rawAppVersion !== null && rawAppVersion !== '') {
    if (typeof rawAppVersion !== 'string') {
      return { ok: false, error: 'app_version must be a string', value: null };
    }
    const cleanedVer = stripControlChars(rawAppVersion).trim();
    if (cleanedVer.length > USER_FEEDBACK_LIMITS.appVersion) {
      return {
        ok: false,
        error: `app_version must be at most ${USER_FEEDBACK_LIMITS.appVersion} characters`,
        value: null,
      };
    }
    appVersion = cleanedVer || 'web';
  }

  return {
    ok: true,
    error: null,
    value: {
      name,
      email,
      category,
      rating,
      message,
      user_agent: userAgent,
      app_version: appVersion,
    },
  };
}

const MUSIC_EVENT_MAX_BODY_BYTES = 16 * 1024;
const MUSIC_EVENT_ALLOWED_TYPES = new Set([
  'play_start',
  'play_complete',
  'skip',
  'like',
  'unlike',
  'search_play',
  'playlist_add',
  'repeat',
  'queue_add',
]);
const MUSIC_EVENT_ALLOWED_CONTEXT_KEYS = new Set([
  'source',
  'view',
  'section',
  'playlist',
  'playlistName',
  'playlistType',
  'mix',
  'mixId',
  'vibe',
  'query',
  'position',
  'index',
  'queueLength',
  'shuffle',
  'repeat',
  'device',
  'platform',
  'reason',
  'autoplay',
]);
const MUSIC_EVENT_MAX_CONTEXT_KEYS = 12;
const MUSIC_EVENT_MAX_CONTEXT_STRING = 120;
const MUSIC_EVENT_MAX_DURATION_SECONDS = 86400;

function sanitizeOptionalUrl(rawUrl, maxLength = 512) {
  const cleaned = toSafeString(rawUrl, maxLength);
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return cleaned;
  } catch {
    return '';
  }
}

function sanitizeOptionalNumber(value, min = 0, max = MUSIC_EVENT_MAX_DURATION_SECONDS) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min) return undefined;
  return Math.min(max, Math.round(parsed * 100) / 100);
}

function sanitizeMusicEventSong(rawSong, fallbackSaavnId) {
  const baseId = toSafeString(fallbackSaavnId, 128);
  if (!isPlainObject(rawSong)) {
    return baseId ? { saavn_id: baseId } : null;
  }
  const saavnId = toSafeString(rawSong.saavn_id ?? rawSong.saavnId ?? rawSong.id ?? baseId, 128);
  if (!saavnId) return null;

  const title = toSafeString(rawSong.title ?? rawSong.name, 200);
  const artist = toSafeString(rawSong.primary_artists ?? rawSong.primaryArtists ?? rawSong.artist, 200);
  const featured = toSafeString(rawSong.featured_artists ?? rawSong.featuredArtists, 200);
  const album = toSafeString(rawSong.album, 200);
  const language = toSafeString(rawSong.language, 64);
  const rawYear = rawSong.year !== undefined && rawSong.year !== null ? String(rawSong.year).trim() : '';
  const year = /^\d{4}$/.test(rawYear) ? rawYear : null;
  const imageUrl = sanitizeOptionalUrl(rawSong.image_url ?? rawSong.img, 512);
  const playUrl = sanitizeOptionalUrl(rawSong.play_url ?? rawSong.url, 512);
  const durationSeconds = sanitizeOptionalNumber(
    rawSong.duration_seconds ?? rawSong.duration,
    0,
    MUSIC_EVENT_MAX_DURATION_SECONDS
  );

  const sanitized = { saavn_id: saavnId };
  if (title) {
    sanitized.title = title;
    sanitized.name = title;
  }
  if (artist) {
    sanitized.primary_artists = artist;
    sanitized.artist = artist;
  }
  if (featured) sanitized.featured_artists = featured;
  if (album) sanitized.album = album;
  if (language) sanitized.language = language;
  if (year) sanitized.year = year;
  if (imageUrl) {
    sanitized.image_url = imageUrl;
    sanitized.img = imageUrl;
  }
  if (durationSeconds !== undefined) {
    sanitized.duration_seconds = durationSeconds;
    sanitized.duration = durationSeconds;
  }
  if (playUrl) {
    sanitized.play_url = playUrl;
    sanitized.url = playUrl;
  }
  return sanitized;
}

function sanitizeMusicEventContext(rawContext) {
  if (!isPlainObject(rawContext)) return {};
  const cleaned = {};
  let count = 0;
  for (const key of Object.keys(rawContext)) {
    if (count >= MUSIC_EVENT_MAX_CONTEXT_KEYS) break;
    if (!MUSIC_EVENT_ALLOWED_CONTEXT_KEYS.has(key)) continue;
    const val = rawContext[key];
    if (typeof val === 'string') {
      const safeStr = stripControlChars(val).trim().slice(0, MUSIC_EVENT_MAX_CONTEXT_STRING);
      if (safeStr) {
        cleaned[key] = safeStr;
        count += 1;
      }
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      cleaned[key] = Math.max(-1000000, Math.min(1000000, val));
      count += 1;
    } else if (typeof val === 'boolean') {
      cleaned[key] = val;
      count += 1;
    }
  }
  return cleaned;
}

/**
 * Validates and bounds a POST /api/music/event payload, stripping unknown
 * context keys and raw song blobs before persistence.
 */
function validateMusicEventBody(body) {
  const { ok, value } = sanitizeBody(body);
  if (!ok) {
    return { ok: false, error: 'Invalid music event payload', value: null };
  }

  const rawUserId = typeof value.userId === 'string' ? value.userId.trim() : '';
  const eventType = typeof value.eventType === 'string' ? value.eventType.trim() : '';
  const rawSongId = value.songSaavnId !== undefined
    ? value.songSaavnId
    : (isPlainObject(value.song)
      ? (value.song.saavn_id !== undefined ? value.song.saavn_id : (value.song.saavnId !== undefined ? value.song.saavnId : value.song.id))
      : '');
  const songSaavnId = toSafeString(rawSongId, 128);

  if (!rawUserId || !MUSIC_EVENT_ALLOWED_TYPES.has(eventType) || !songSaavnId) {
    return { ok: false, error: 'userId, eventType, and songSaavnId/song are required', value: null };
  }

  const userId = normalizeUserId(rawUserId);
  const song = sanitizeMusicEventSong(value.song, songSaavnId);
  if (!song) {
    return { ok: false, error: 'userId, eventType, and songSaavnId/song are required', value: null };
  }

  const playDurationSeconds = sanitizeOptionalNumber(value.playDurationSeconds, 0, MUSIC_EVENT_MAX_DURATION_SECONDS);
  const songDurationSeconds = sanitizeOptionalNumber(value.songDurationSeconds, 0, MUSIC_EVENT_MAX_DURATION_SECONDS);
  const context = sanitizeMusicEventContext(value.context);
  const rawClientEventId = value.clientEventId !== undefined ? value.clientEventId : value.client_event_id;
  const clientEventId = toSafeString(rawClientEventId, 128);

  const sanitized = {
    userId,
    eventType,
    songSaavnId,
    song,
    context,
  };
  if (playDurationSeconds !== undefined) sanitized.playDurationSeconds = playDurationSeconds;
  if (songDurationSeconds !== undefined) sanitized.songDurationSeconds = songDurationSeconds;
  if (clientEventId) sanitized.clientEventId = clientEventId;

  return { ok: true, error: null, value: sanitized };
}

const MAX_IP_LENGTH = 64;
const trustedProxyBlockListCache = new Map();

function normalizeIp(raw) {
  if (typeof raw !== 'string') return '';
  let candidate = raw.trim();
  if (!candidate || candidate.length > MAX_IP_LENGTH) return '';
  // Strip IPv6 brackets and optional port (e.g. [::1]:1234)
  if (candidate.startsWith('[')) {
    const closeIdx = candidate.indexOf(']');
    if (closeIdx > 1) candidate = candidate.slice(1, closeIdx);
  }
  // Strip IPv6-mapped IPv4 prefix ::ffff:
  if (/^::ffff:/i.test(candidate)) {
    const mapped = candidate.slice(7);
    if (net.isIP(mapped) === 4) {
      candidate = mapped;
    }
  }
  // Strip zone index from link-local IPv6 if present
  const zoneIdx = candidate.indexOf('%');
  if (zoneIdx > 0) candidate = candidate.slice(0, zoneIdx);
  return net.isIP(candidate) ? candidate : '';
}

function getHeaderString(req, name) {
  if (!req || !req.headers) return '';
  const val = req.headers[name];
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return val.join(',');
  return '';
}

function parseForwardedIps(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return [];
  return headerValue
    .split(',')
    .map((part) => normalizeIp(part))
    .filter(Boolean);
}

function getTrustedProxyBlockList(rawSpec) {
  const key = String(rawSpec || '').trim();
  if (!key) return null;
  if (trustedProxyBlockListCache.has(key)) {
    return trustedProxyBlockListCache.get(key);
  }
  const blockList = new net.BlockList();
  let added = 0;
  for (const token of key.split(',')) {
    const item = token.trim();
    if (!item) continue;
    if (item.includes('/')) {
      const [rawAddr, rawPrefix] = item.split('/');
      const addr = normalizeIp(rawAddr);
      const family = net.isIP(addr);
      const prefix = Number(rawPrefix);
      if (family === 4 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        blockList.addSubnet(addr, prefix, 'ipv4');
        added += 1;
      } else if (family === 6 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 128) {
        blockList.addSubnet(addr, prefix, 'ipv6');
        added += 1;
      }
    } else {
      const addr = normalizeIp(item);
      const family = net.isIP(addr);
      if (family === 4) {
        blockList.addAddress(addr, 'ipv4');
        added += 1;
      } else if (family === 6) {
        blockList.addAddress(addr, 'ipv6');
        added += 1;
      }
    }
  }
  const result = added > 0 ? blockList : null;
  if (trustedProxyBlockListCache.size >= 64) {
    const oldest = trustedProxyBlockListCache.keys().next().value;
    if (oldest !== undefined) trustedProxyBlockListCache.delete(oldest);
  }
  trustedProxyBlockListCache.set(key, result);
  return result;
}

function isIpInBlockList(ip, blockList) {
  if (!ip || !blockList) return false;
  const family = net.isIP(ip);
  if (family === 4) return blockList.check(ip, 'ipv4');
  if (family === 6) return blockList.check(ip, 'ipv6');
  return false;
}

/**
 * Resolves the client IP address for rate limiting without trusting
 * client-spoofable forwarding headers on direct Node deployments.
 *
 * - Default: normalized req.socket.remoteAddress (or 'unknown').
 * - Vercel (VERCEL === '1'): platform-controlled x-vercel-forwarded-for
 *   (rightmost valid IP) or x-real-ip, falling back to remoteAddress.
 * - Explicit trusted proxies (DTUNES_TRUSTED_PROXIES or options.trustedProxies):
 *   only honors x-forwarded-for when req.socket.remoteAddress is in the
 *   trusted proxy allowlist, selecting the rightmost untrusted valid IP.
 */
function getClientIp(req, options = {}) {
  const env = options.env || process.env;
  const rawRemote = (req && req.socket && req.socket.remoteAddress)
    || (req && req.connection && req.connection.remoteAddress)
    || '';
  const remoteIp = normalizeIp(rawRemote);
  const fallbackIp = remoteIp || 'unknown';

  const isVercel = options.vercel !== undefined
    ? Boolean(options.vercel)
    : Boolean(env && env.VERCEL === '1');

  if (isVercel) {
    const vercelForwarded = parseForwardedIps(getHeaderString(req, 'x-vercel-forwarded-for'));
    if (vercelForwarded.length > 0) {
      return vercelForwarded[vercelForwarded.length - 1];
    }
    const realIp = normalizeIp(getHeaderString(req, 'x-real-ip'));
    if (realIp) {
      return realIp;
    }
    return fallbackIp;
  }

  const trustedSpec = options.trustedProxies !== undefined
    ? options.trustedProxies
    : (env && env.DTUNES_TRUSTED_PROXIES);
  const blockList = getTrustedProxyBlockList(trustedSpec);

  if (blockList) {
    if (!remoteIp || !isIpInBlockList(remoteIp, blockList)) {
      return fallbackIp;
    }
    const forwarded = parseForwardedIps(getHeaderString(req, 'x-forwarded-for'));
    if (forwarded.length === 0) {
      return fallbackIp;
    }
    for (let i = forwarded.length - 1; i >= 0; i--) {
      if (!isIpInBlockList(forwarded[i], blockList)) {
        return forwarded[i];
      }
    }
    return forwarded[0];
  }

  const rawHops = options.trustedProxyHops !== undefined
    ? options.trustedProxyHops
    : (env && env.DTUNES_TRUSTED_PROXY_HOPS);
  const hops = rawHops !== undefined && String(rawHops).trim() !== '' ? Number(rawHops) : 0;
  if (Number.isInteger(hops) && hops > 0) {
    const forwarded = parseForwardedIps(getHeaderString(req, 'x-forwarded-for'));
    if (forwarded.length > 0) {
      const idx = Math.max(0, forwarded.length - hops);
      return forwarded[idx];
    }
  }

  return fallbackIp;
}

module.exports = {
  DEFAULT_ALLOWED_ORIGINS,
  ALLOWED_CORS_METHODS,
  ALLOWED_CORS_HEADERS,
  CORS_MAX_AGE,
  CONTENT_SECURITY_POLICY,
  PERMISSIONS_POLICY,
  CROSS_ORIGIN_OPENER_POLICY,
  STRICT_TRANSPORT_SECURITY,
  getAllowedOrigins,
  resolveAllowedOrigin,
  mergeVaryHeader,
  buildCorsHeaders,
  buildSecurityHeaders,
  normalizeUserId,
  sanitizeStringList,
  clampLimit,
  validateMixesBody,
  validateAutoplayBody,
  validateRecommendationsBody,
  validateVibeMixBody,
  validateFeedbackBody,
  validateUserFeedbackBody,
  FEEDBACK_MAX_BODY_BYTES,
  USER_FEEDBACK_CATEGORIES,
  USER_FEEDBACK_LIMITS,
  validateMusicEventBody,
  MUSIC_EVENT_MAX_BODY_BYTES,
  MUSIC_EVENT_ALLOWED_TYPES,
  validateWrappedPersonaBody,
  validateStreamHealthBatch,
  STREAM_HEALTH_EVENT_TYPES,
  STREAM_HEALTH_MAX_BATCH_EVENTS,
  STREAM_HEALTH_MAX_BODY_BYTES,
  getClientIp,
  isAuthRequired,
  verifySupabaseJwt,
};
