'use strict';

const saavnClient = require('./saavnClient');
const { verifySupabaseJwt } = require('./apiSecurity');

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';
const MAX_REGISTER_BATCH = 100;
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_UPSERT_TIMEOUT_MS = 10000;
const VALID_TRACK_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasForbiddenKeys(value, depth = 0) {
  if (depth > 8 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeys(item, depth + 1));
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeys(value[key], depth + 1)) return true;
  }
  return false;
}

function extractTrackIds(body) {
  if (!isPlainObject(body) || hasForbiddenKeys(body)) {
    return { ok: false, error: 'Invalid request body', trackIds: [] };
  }

  let rawList = [];
  if (Array.isArray(body.trackIds)) {
    rawList = body.trackIds;
  } else if (Array.isArray(body.ids)) {
    rawList = body.ids;
  } else if (typeof body.trackId === 'string') {
    rawList = [body.trackId];
  } else if (typeof body.id === 'string') {
    rawList = [body.id];
  } else {
    return { ok: false, error: 'trackIds (array of strings) or trackId is required', trackIds: [] };
  }

  if (rawList.length === 0) {
    return { ok: false, error: 'At least one valid track ID is required', trackIds: [] };
  }

  if (rawList.length > MAX_REGISTER_BATCH) {
    return {
      ok: false,
      error: `Too many track IDs; maximum batch size is ${MAX_REGISTER_BATCH}`,
      trackIds: [],
    };
  }

  const seen = new Set();
  const trackIds = [];
  for (const entry of rawList) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim().replace(/^jiosaavn:\/\//i, '');
    if (!VALID_TRACK_ID_RE.test(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    trackIds.push(trimmed);
  }

  if (trackIds.length === 0) {
    return { ok: false, error: 'At least one valid track ID is required', trackIds: [] };
  }

  return { ok: true, trackIds };
}

function sanitizeArtworkUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function buildCanonicalTrackRow(canonicalSong) {
  if (!canonicalSong || typeof canonicalSong !== 'object') return null;
  const id = String(canonicalSong.id || canonicalSong.saavn_id || '').trim();
  if (!VALID_TRACK_ID_RE.test(id)) return null;

  const title = String(canonicalSong.title || canonicalSong.name || 'Unknown Track').trim().slice(0, 256) || 'Unknown Track';
  const artistRaw = String(canonicalSong.artist || canonicalSong.primary_artists || '').trim().slice(0, 256);
  const albumRaw = String(canonicalSong.album || '').trim().slice(0, 256);
  const languageRaw = String(canonicalSong.language || '').trim().slice(0, 64);

  const durationSecRaw = Number(canonicalSong.duration_seconds ?? canonicalSong.duration ?? 0);
  const durationSec = Number.isFinite(durationSecRaw) && durationSecRaw > 0
    ? Math.round(durationSecRaw)
    : null;
  const durationMs = durationSec !== null ? durationSec * 1000 : null;

  const yearRaw = Number(canonicalSong.year);
  const year = Number.isFinite(yearRaw) && yearRaw > 0 ? Math.trunc(yearRaw) : null;

  const artworkUrl = sanitizeArtworkUrl(canonicalSong.img || canonicalSong.image_url || '');

  // Store only explicitly allowlisted safe display fields in shared metadata.
  // Never store playback stream URLs (url, play_url, downloadUrl) or raw upstream blobs.
  const safeMetadata = {};
  if (albumRaw) safeMetadata.album = albumRaw;
  if (languageRaw) safeMetadata.language = languageRaw;
  if (year !== null) safeMetadata.year = year;
  if (durationSec !== null) safeMetadata.duration = durationSec;

  return {
    id,
    title,
    artist: artistRaw || null,
    album: albumRaw || null,
    duration_ms: durationMs,
    artwork_url: artworkUrl,
    source: 'jiosaavn',
    metadata: safeMetadata,
  };
}

async function fetchCanonicalTrack(trackId, deps = {}) {
  if (typeof deps.fetchCatalogSong === 'function') {
    const song = await deps.fetchCatalogSong(trackId);
    if (!song) return null;
    return buildCanonicalTrackRow(song);
  }

  const rawResponse = await saavnClient.proxySongDetails(trackId);
  const raw = Array.isArray(rawResponse?.data) ? rawResponse.data[0] : rawResponse?.data;
  if (!raw || typeof raw !== 'object') return null;
  const normalized = saavnClient.normalizeSong(raw);
  return buildCanonicalTrackRow(normalized);
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  }

  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function resolveServiceRoleConfig(deps = {}) {
  const supabaseUrl = String(deps.supabaseUrl || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const serviceRoleKey = String(deps.serviceRoleKey || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anonKey = String(deps.anonKey || process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY).trim();
  return { supabaseUrl, serviceRoleKey, anonKey };
}

async function upsertTracksViaServiceRole(rows, deps = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return;

  if (typeof deps.upsertTracks === 'function') {
    await deps.upsertTracks(rows);
    return;
  }

  const { supabaseUrl, serviceRoleKey } = resolveServiceRoleConfig(deps);
  if (!supabaseUrl || !/^https?:\/\//i.test(supabaseUrl) || !serviceRoleKey) {
    const err = new Error('Track catalog registration service is not configured');
    err.status = 503;
    err.retryable = true;
    throw err;
  }

  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    const err = new Error('Server fetch is unavailable');
    err.status = 503;
    err.retryable = true;
    throw err;
  }

  const request = {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      authorization: `Bearer ${serviceRoleKey}`,
      'content-type': 'application/json',
      prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify(rows),
  };

  if (typeof AbortSignal === 'function' && typeof AbortSignal.timeout === 'function') {
    request.signal = AbortSignal.timeout(deps.timeoutMs || DEFAULT_UPSERT_TIMEOUT_MS);
  }

  const response = await fetchImpl(`${supabaseUrl}/rest/v1/dtunes_tracks?on_conflict=id`, request);
  if (!response || !response.ok) {
    const status = response && response.status;
    // Never include credentials in error messages.
    const err = new Error(`Catalog upsert failed${status ? ` (HTTP ${status})` : ''}`);
    err.status = 503;
    err.retryable = true;
    throw err;
  }
}

async function authenticateRequest(authorizationHeader, deps = {}) {
  if (typeof deps.verifyJwt === 'function') {
    return deps.verifyJwt(authorizationHeader);
  }
  const { supabaseUrl, anonKey } = resolveServiceRoleConfig(deps);
  return verifySupabaseJwt(authorizationHeader, {
    fetch: deps.fetch,
    supabaseUrl,
    apikey: anonKey,
  });
}

async function registerCatalogTracks(body, deps = {}) {
  const parsed = extractTrackIds(body);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error };
  }

  const { serviceRoleKey } = resolveServiceRoleConfig(deps);
  if (typeof deps.upsertTracks !== 'function' && !serviceRoleKey) {
    return {
      ok: false,
      status: 503,
      retryable: true,
      error: 'Track catalog registration service is not configured',
    };
  }

  const concurrency = deps.concurrency || DEFAULT_CONCURRENCY;
  const lookupResults = await mapWithConcurrency(parsed.trackIds, concurrency, async (trackId) => {
    try {
      const row = await fetchCanonicalTrack(trackId, deps);
      if (!row) return { trackId, status: 'not_found', row: null };
      return { trackId, status: 'ok', row };
    } catch (error) {
      return { trackId, status: 'error', row: null, error };
    }
  });

  const verifiedRows = [];
  const notFound = [];
  const failedIds = [];

  for (const item of lookupResults) {
    if (item.status === 'ok' && item.row) {
      verifiedRows.push(item.row);
    } else if (item.status === 'not_found') {
      notFound.push(item.trackId);
    } else {
      failedIds.push(item.trackId);
    }
  }

  if (verifiedRows.length > 0) {
    try {
      await upsertTracksViaServiceRole(verifiedRows, deps);
    } catch (error) {
      return {
        ok: false,
        status: error.status || 503,
        retryable: true,
        error: 'Failed to persist verified catalog tracks; please retry',
      };
    }
  }

  if (failedIds.length > 0) {
    return {
      ok: false,
      status: 503,
      retryable: true,
      error: 'Upstream catalog lookup failed; please retry',
      registeredIds: verifiedRows.map((row) => row.id),
      failedIds,
      notFound,
    };
  }

  return {
    ok: true,
    status: 200,
    tracks: verifiedRows,
    registeredIds: verifiedRows.map((row) => row.id),
    notFound,
  };
}

module.exports = {
  MAX_REGISTER_BATCH,
  extractTrackIds,
  sanitizeArtworkUrl,
  buildCanonicalTrackRow,
  fetchCanonicalTrack,
  upsertTracksViaServiceRole,
  authenticateRequest,
  registerCatalogTracks,
};
