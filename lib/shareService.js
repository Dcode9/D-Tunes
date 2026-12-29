'use strict';

const crypto = require('node:crypto');
const { verifySupabaseJwt, getClientIp } = require('./apiSecurity');

function sanitizeBody(rawBody) {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false };
  }
  return { ok: true, value: rawBody };
}

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SHARED_TRACKS = 100;
const MAX_TITLE_LENGTH = 120;
const MAX_SUBTITLE_LENGTH = 200;
const DEFAULT_RATE_LIMIT_MAX = 60;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_RATE_LIMIT_IPS = 2000;
const MAX_MEMORY_ENTRIES = 1000;
const DEFAULT_SUPABASE_TIMEOUT_MS = 8000;

function generateShareToken(byteLength = 12) {
  return crypto.randomBytes(byteLength).toString('base64url');
}

function generateOwnerSecret() {
  return crypto.randomBytes(24).toString('base64url');
}

function hashOwnerSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 16) return null;
  return crypto.createHash('sha256').update(secret).digest('hex');
}

function isValidShareToken(token) {
  return typeof token === 'string' && SHARE_TOKEN_RE.test(token);
}

function sanitizeUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ALLOWED_STYLE_SHAPES = new Set(['Circle', 'SmoothRect', 'RotatedPill', 'Star']);
const ALLOWED_STYLE_ICONS = new Set([
  'MusicNote', 'Headphones', 'Album', 'Mic', 'Speaker', 'Favorite', 'Piano', 'Queue',
]);

function sanitizeStyle(rawStyle) {
  if (!rawStyle || typeof rawStyle !== 'object' || Array.isArray(rawStyle)) return {};
  const allowed = {};
  for (const key of ['color', 'bg', 'accent']) {
    const val = rawStyle[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (HEX_COLOR_RE.test(trimmed)) {
        allowed[key] = trimmed.toLowerCase();
      }
    }
  }
  if (typeof rawStyle.shape === 'string') {
    const shape = rawStyle.shape.trim();
    if (ALLOWED_STYLE_SHAPES.has(shape)) {
      allowed.shape = shape;
    }
  }
  if (typeof rawStyle.icon === 'string') {
    const icon = rawStyle.icon.trim();
    if (ALLOWED_STYLE_ICONS.has(icon)) {
      allowed.icon = icon;
    }
  }
  if (typeof rawStyle.styleIndex === 'number' && Number.isFinite(rawStyle.styleIndex)) {
    allowed.styleIndex = rawStyle.styleIndex;
  }
  return allowed;
}

function sanitizeSharedTrack(rawTrack) {
  if (!rawTrack || typeof rawTrack !== 'object' || Array.isArray(rawTrack)) return null;
  const rawId = String(rawTrack.id || rawTrack.track_id || rawTrack.saavn_id || '').trim().replace(/^jiosaavn:\/\//i, '');
  if (!rawId || rawId.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(rawId)) return null;

  const name = String(rawTrack.name || rawTrack.title || 'Unknown Track').trim().slice(0, 200) || 'Unknown Track';
  const artist = String(rawTrack.artist || rawTrack.primary_artists || 'Unknown Artist').trim().slice(0, 200);
  const album = String(rawTrack.album || '').trim().slice(0, 200);
  const albumId = String(rawTrack.albumId || rawTrack.album_id || '').trim().slice(0, 128);
  const img = sanitizeUrl(rawTrack.img || rawTrack.artwork_url || rawTrack.image || '');
  const durationRaw = Number(rawTrack.duration ?? (rawTrack.duration_ms ? Math.round(Number(rawTrack.duration_ms) / 1000) : 0));
  const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? Math.min(36000, Math.round(durationRaw)) : 0;
  const yearRaw = String(rawTrack.year || '').trim();
  const year = /^\d{4}$/.test(yearRaw) ? yearRaw : '';

  const safe = { id: rawId, name, artist };
  if (album) safe.album = album;
  if (albumId && /^[A-Za-z0-9._:-]+$/.test(albumId)) safe.albumId = albumId;
  if (img) safe.img = img;
  if (duration > 0) safe.duration = duration;
  if (year) safe.year = year;
  return safe;
}

function sanitizeTrackList(rawTracks) {
  if (!Array.isArray(rawTracks)) return [];
  const seen = new Set();
  const tracks = [];
  for (const item of rawTracks) {
    if (tracks.length >= MAX_SHARED_TRACKS) break;
    const clean = sanitizeSharedTrack(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    tracks.push(clean);
  }
  return tracks;
}

function createShareRateLimiter(options = {}) {
  const max = Number.isFinite(options.max) ? options.max : DEFAULT_RATE_LIMIT_MAX;
  const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0
    ? options.windowMs
    : DEFAULT_RATE_LIMIT_WINDOW_MS;
  const buckets = new Map();

  function check(req, nowMs = Date.now()) {
    if (max <= 0) return { allowed: true, retryAfterSeconds: 0 };
    const ip = getClientIp(req);
    const existing = buckets.get(ip);
    let entry;
    if (!existing || nowMs >= existing.resetAt) {
      entry = { count: 1, resetAt: nowMs + windowMs };
    } else {
      entry = { count: existing.count + 1, resetAt: existing.resetAt };
    }
    if (buckets.has(ip)) {
      buckets.delete(ip);
    } else if (buckets.size >= MAX_RATE_LIMIT_IPS) {
      const oldest = buckets.keys().next().value;
      if (oldest !== undefined) buckets.delete(oldest);
    }
    buckets.set(ip, entry);
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
    return { allowed: entry.count <= max, retryAfterSeconds };
  }

  function reset() {
    buckets.clear();
  }

  return { check, reset };
}

function resolveSupabaseConfig(deps = {}) {
  const supabaseUrl = String(deps.supabaseUrl ?? process.env.SUPABASE_URL ?? DEFAULT_SUPABASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const serviceRoleKey = String(deps.serviceRoleKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  return {
    supabaseUrl,
    serviceRoleKey,
    enabled: Boolean(supabaseUrl && /^https?:\/\//i.test(supabaseUrl) && serviceRoleKey),
  };
}

async function supabaseRest(pathAndQuery, { method = 'GET', body = undefined, prefer = '' } = {}, deps = {}) {
  const cfg = resolveSupabaseConfig(deps);
  if (!cfg.enabled) {
    const err = new Error('Supabase service role not configured');
    err.code = 'SUPABASE_UNCONFIGURED';
    throw err;
  }
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    const err = new Error('Fetch unavailable');
    err.code = 'FETCH_UNAVAILABLE';
    throw err;
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), deps.timeoutMs || DEFAULT_SUPABASE_TIMEOUT_MS) : null;
  try {
    const headers = {
      apikey: cfg.serviceRoleKey,
      Authorization: `Bearer ${cfg.serviceRoleKey}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;

    const resp = await fetchImpl(`${cfg.supabaseUrl}/rest/v1/${pathAndQuery}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller ? controller.signal : undefined,
    });
    const text = await resp.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!resp.ok) {
      const err = new Error((json && (json.message || json.error)) || `Supabase REST error (${resp.status})`);
      err.status = resp.status;
      err.payload = json;
      throw err;
    }
    return json;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Bounded in-memory store for local dev / unit tests when SUPABASE_SERVICE_ROLE_KEY is absent.
const memoryMixStore = new Map();
const memoryPlaylistStore = new Map(); // token -> record
const memoryOwnerPlaylistIndex = new Map(); // `${ownerKey}::${playlistName}` -> token

function setBounded(map, key, val) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= MAX_MEMORY_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

function resetMemoryStores() {
  memoryMixStore.clear();
  memoryPlaylistStore.clear();
  memoryOwnerPlaylistIndex.clear();
}

function toPublicPlaylistPayload(record) {
  return {
    ok: true,
    type: 'playlist',
    token: record.token,
    name: record.name,
    style: sanitizeStyle(record.style),
    sharedAt: record.sharedAt || record.createdAt || new Date().toISOString(),
    tracks: sanitizeTrackList(record.tracks),
  };
}

function toPublicMixPayload(record) {
  return {
    ok: true,
    type: 'mix',
    token: record.token,
    title: record.title,
    subtitle: record.subtitle || '',
    style: sanitizeStyle(record.style),
    createdAt: record.createdAt || new Date().toISOString(),
    tracks: sanitizeTrackList(record.tracks),
  };
}

const SHARED_TRACK_SELECT = 'dtunes_tracks(id,title,artist,album,duration_ms,artwork_url,year:metadata->>year,meta_album:metadata->>album,meta_duration:metadata->>duration)';

function mapSupabasePlaylistRowToTracks(row) {
  const items = Array.isArray(row.dtunes_playlist_items) ? row.dtunes_playlist_items : [];
  return items
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((item) => {
      const t = item.dtunes_tracks || {};
      const meta = (t.metadata && typeof t.metadata === 'object') ? t.metadata : {};
      const extractedDuration = Number(t.meta_duration);
      const duration = (Number.isFinite(extractedDuration) && extractedDuration > 0)
        ? Math.round(extractedDuration)
        : (meta.duration || (t.duration_ms ? Math.round(t.duration_ms / 1000) : 0));
      const yearVal = (t.year !== undefined && t.year !== null && String(t.year).trim() !== '')
        ? String(t.year).trim()
        : (meta.year ? String(meta.year) : '');
      return sanitizeSharedTrack({
        id: item.track_id || t.id,
        name: t.title || 'Unknown Track',
        artist: t.artist || 'Unknown Artist',
        album: t.album || t.meta_album || meta.album || '',
        img: t.artwork_url || '',
        duration,
        year: yearVal,
      });
    })
    .filter(Boolean);
}

function normalizeVerifiedUserId(result) {
  let raw = null;
  if (typeof result === 'string') {
    raw = result;
  } else if (result && typeof result === 'object' && result.valid && typeof result.userId === 'string') {
    raw = result.userId;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'anonymous') return null;
  return trimmed;
}

async function authenticateOptionalUser(req, deps = {}) {
  const authHeader = req && req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof authHeader !== 'string' || !authHeader.trim()) return null;
  try {
    if (typeof deps.verifyJwt === 'function') {
      const res = await deps.verifyJwt(authHeader);
      return normalizeVerifiedUserId(res);
    }
    const supaCfg = resolveSupabaseConfig(deps);
    const verified = await verifySupabaseJwt(authHeader, {
      fetch: deps.fetch,
      supabaseUrl: supaCfg.supabaseUrl || undefined,
      timeoutMs: deps.timeoutMs,
    });
    return normalizeVerifiedUserId(verified);
  } catch {
    return null;
  }
}

async function createOrReusePlaylistShare(rawBody, { userId = null } = {}, deps = {}) {
  const checked = sanitizeBody(rawBody);
  if (!checked.ok) {
    return { status: 400, ok: false, error: 'Invalid request body' };
  }
  const body = checked.value;
  const playlistName = String(body.playlistName || body.name || '').trim().slice(0, MAX_TITLE_LENGTH);
  const playlistId = typeof body.playlistId === 'string' && UUID_RE.test(body.playlistId.trim())
    ? body.playlistId.trim()
    : null;
  const tracks = sanitizeTrackList(body.tracks);
  const style = sanitizeStyle(body.style);
  const regenerate = body.regenerate === true;
  const existingToken = isValidShareToken(body.token) ? body.token : null;
  const providedSecret = typeof body.ownerSecret === 'string' ? body.ownerSecret : null;

  if (!playlistName && !playlistId) {
    return { status: 400, ok: false, error: 'playlistName or playlistId is required' };
  }

  const supaCfg = resolveSupabaseConfig(deps);

  // Authenticated Supabase-backed custom playlist share on dtunes_playlists
  if (userId && UUID_RE.test(userId) && supaCfg.enabled) {
    try {
      const filter = playlistId
        ? `id=eq.${encodeURIComponent(playlistId)}&user_id=eq.${encodeURIComponent(userId)}`
        : `user_id=eq.${encodeURIComponent(userId)}&name=eq.${encodeURIComponent(playlistName)}`;
      const rows = await supabaseRest(
        `dtunes_playlists?${filter}&select=id,name,style,share_token,share_enabled,shared_at&order=updated_at.desc&limit=1`,
        { method: 'GET' },
        deps
      );
      const playlistRow = Array.isArray(rows) ? rows[0] : null;
      if (playlistRow) {
        const token = (!regenerate && isValidShareToken(playlistRow.share_token))
          ? playlistRow.share_token
          : generateShareToken();
        const nowIso = new Date().toISOString();
        await supabaseRest(
          `dtunes_playlists?id=eq.${encodeURIComponent(playlistRow.id)}&user_id=eq.${encodeURIComponent(userId)}`,
          {
            method: 'PATCH',
            body: {
              share_token: token,
              share_enabled: true,
              shared_at: playlistRow.shared_at || nowIso,
            },
            prefer: 'return=minimal',
          },
          deps
        );
        return {
          status: 200,
          ok: true,
          token,
          shareEnabled: true,
          path: `/playlist/${token}`,
          name: playlistRow.name || playlistName,
          playlistId: playlistRow.id,
        };
      }
    } catch (err) {
      return { status: err.status >= 400 && err.status < 600 ? err.status : 502, ok: false, error: 'Failed to create playlist share link' };
    }
  }

  // Snapshot-backed playlist share (guest users or unsynced playlists in Supabase, or local memory store)
  if (tracks.length === 0 && !existingToken) {
    return { status: 400, ok: false, error: 'Playlist must have at least one valid track to share' };
  }

  if (supaCfg.enabled) {
    try {
      const nowIso = new Date().toISOString();
      if (existingToken && !regenerate && providedSecret) {
        const secretHash = hashOwnerSecret(providedSecret);
        const existingRows = await supabaseRest(
          `dtunes_shared_mixes?token=eq.${encodeURIComponent(existingToken)}&kind=eq.playlist&select=token,owner_secret_hash,title,revoked&limit=1`,
          { method: 'GET' },
          deps
        );
        const existingRow = Array.isArray(existingRows) ? existingRows[0] : null;
        if (existingRow && secretHash && existingRow.owner_secret_hash === secretHash) {
          await supabaseRest(
            `dtunes_shared_mixes?token=eq.${encodeURIComponent(existingToken)}`,
            {
              method: 'PATCH',
              body: {
                title: playlistName || existingRow.title,
                style,
                tracks: tracks.length ? tracks : undefined,
                revoked: false,
                updated_at: nowIso,
              },
              prefer: 'return=minimal',
            },
            deps
          );
          return {
            status: 200,
            ok: true,
            token: existingToken,
            shareEnabled: true,
            path: `/playlist/${existingToken}`,
            name: playlistName || existingRow.title,
          };
        }
      }

      const token = generateShareToken();
      const ownerSecret = providedSecret && providedSecret.length >= 16 ? providedSecret : generateOwnerSecret();
      const ownerSecretHash = hashOwnerSecret(ownerSecret);
      await supabaseRest(
        'dtunes_shared_mixes',
        {
          method: 'POST',
          body: {
            token,
            kind: 'playlist',
            created_by: userId && UUID_RE.test(userId) ? userId : null,
            owner_secret_hash: ownerSecretHash,
            title: playlistName || 'Shared Playlist',
            style,
            tracks,
            revoked: false,
            created_at: nowIso,
            updated_at: nowIso,
          },
          prefer: 'return=minimal',
        },
        deps
      );
      return {
        status: 200,
        ok: true,
        token,
        ownerSecret,
        shareEnabled: true,
        path: `/playlist/${token}`,
        name: playlistName || 'Shared Playlist',
      };
    } catch (err) {
      return { status: 502, ok: false, error: 'Failed to persist shared playlist' };
    }
  }

  // Local in-memory store (dev/test mode)
  const ownerKey = userId || (providedSecret ? `sec:${hashOwnerSecret(providedSecret)}` : null);
  const indexKey = ownerKey && playlistName ? `${ownerKey}::${playlistName}` : null;
  let reusedToken = existingToken || (indexKey ? memoryOwnerPlaylistIndex.get(indexKey) : null);
  if (regenerate) reusedToken = null;

  if (reusedToken && memoryPlaylistStore.has(reusedToken)) {
    const rec = memoryPlaylistStore.get(reusedToken);
    const secretOk = Boolean(
      (userId && rec.userId && rec.userId === userId) ||
      (providedSecret && rec.ownerSecretHash && hashOwnerSecret(providedSecret) === rec.ownerSecretHash)
    );
    if (secretOk) {
      rec.name = playlistName || rec.name;
      if (tracks.length > 0) rec.tracks = tracks;
      if (Object.keys(style).length > 0) rec.style = style;
      rec.shareEnabled = true;
      rec.revoked = false;
      rec.updatedAt = new Date().toISOString();
      return {
        status: 200,
        ok: true,
        token: rec.token,
        shareEnabled: true,
        path: `/playlist/${rec.token}`,
        name: rec.name,
      };
    }
  }

  const token = generateShareToken();
  const ownerSecret = providedSecret && providedSecret.length >= 16 ? providedSecret : generateOwnerSecret();
  const ownerSecretHash = hashOwnerSecret(ownerSecret);
  const nowIso = new Date().toISOString();
  const record = {
    token,
    userId: userId || null,
    ownerSecretHash,
    name: playlistName || 'Shared Playlist',
    style,
    tracks,
    shareEnabled: true,
    revoked: false,
    sharedAt: nowIso,
    updatedAt: nowIso,
  };
  setBounded(memoryPlaylistStore, token, record);
  const resolvedOwnerKey = userId || `sec:${ownerSecretHash}`;
  if (playlistName) {
    setBounded(memoryOwnerPlaylistIndex, `${resolvedOwnerKey}::${playlistName}`, token);
  }

  return {
    status: 200,
    ok: true,
    token,
    ownerSecret,
    shareEnabled: true,
    path: `/playlist/${token}`,
    name: record.name,
  };
}

async function updatePlaylistShare(rawBody, { userId = null } = {}, deps = {}) {
  const checked = sanitizeBody(rawBody);
  if (!checked.ok) {
    return { status: 400, ok: false, error: 'Invalid request body' };
  }
  const body = checked.value;
  const token = isValidShareToken(body.token) ? body.token : null;
  const playlistName = String(body.playlistName || body.name || '').trim().slice(0, MAX_TITLE_LENGTH);
  const playlistId = typeof body.playlistId === 'string' && UUID_RE.test(body.playlistId.trim())
    ? body.playlistId.trim()
    : null;
  const revoke = body.revoke === true;
  const enabled = revoke ? false : Boolean(body.enabled);
  const providedSecret = typeof body.ownerSecret === 'string' ? body.ownerSecret : null;

  if (!token && !playlistId && !playlistName) {
    return { status: 400, ok: false, error: 'token, playlistId, or playlistName is required' };
  }

  const supaCfg = resolveSupabaseConfig(deps);

  if (supaCfg.enabled) {
    if (userId && UUID_RE.test(userId)) {
      try {
        const filter = token
          ? `share_token=eq.${encodeURIComponent(token)}&user_id=eq.${encodeURIComponent(userId)}`
          : playlistId
            ? `id=eq.${encodeURIComponent(playlistId)}&user_id=eq.${encodeURIComponent(userId)}`
            : `user_id=eq.${encodeURIComponent(userId)}&name=eq.${encodeURIComponent(playlistName)}`;
        const rows = await supabaseRest(
          `dtunes_playlists?${filter}&select=id,share_token,share_enabled&limit=1`,
          { method: 'GET' },
          deps
        );
        const playlistRow = Array.isArray(rows) ? rows[0] : null;
        if (playlistRow) {
          const patch = revoke
            ? { share_token: null, share_enabled: false }
            : { share_enabled: enabled };
          await supabaseRest(
            `dtunes_playlists?id=eq.${encodeURIComponent(playlistRow.id)}&user_id=eq.${encodeURIComponent(userId)}`,
            { method: 'PATCH', body: patch, prefer: 'return=minimal' },
            deps
          );
          return {
            status: 200,
            ok: true,
            token: revoke ? null : playlistRow.share_token,
            shareEnabled: enabled,
            revoked: revoke,
          };
        }
      } catch {
        return { status: 502, ok: false, error: 'Failed to update playlist share state' };
      }
    }

    if (token) {
      try {
        const rows = await supabaseRest(
          `dtunes_shared_mixes?token=eq.${encodeURIComponent(token)}&kind=eq.playlist&select=token,created_by,owner_secret_hash&limit=1`,
          { method: 'GET' },
          deps
        );
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row) {
          return { status: 404, ok: false, error: 'Shared playlist not found' };
        }
        const secretHash = hashOwnerSecret(providedSecret);
        const authorized = Boolean(
          (userId && row.created_by && row.created_by === userId) ||
          (secretHash && row.owner_secret_hash && row.owner_secret_hash === secretHash)
        );
        if (!authorized) {
          return { status: 403, ok: false, error: 'Forbidden' };
        }
        await supabaseRest(
          `dtunes_shared_mixes?token=eq.${encodeURIComponent(token)}`,
          {
            method: 'PATCH',
            body: {
              revoked: revoke || !enabled,
              updated_at: new Date().toISOString(),
            },
            prefer: 'return=minimal',
          },
          deps
        );
        return {
          status: 200,
          ok: true,
          token: revoke ? null : token,
          shareEnabled: enabled,
          revoked: revoke,
        };
      } catch {
        return { status: 502, ok: false, error: 'Failed to update shared playlist' };
      }
    }
    return { status: 404, ok: false, error: 'Shared playlist not found' };
  }

  // Local in-memory store
  const record = token ? memoryPlaylistStore.get(token) : null;
  if (!record) {
    return { status: 404, ok: false, error: 'Shared playlist not found' };
  }
  const secretHash = hashOwnerSecret(providedSecret);
  const authorized = Boolean(
    (userId && record.userId && record.userId === userId) ||
    (secretHash && record.ownerSecretHash && record.ownerSecretHash === secretHash)
  );
  if (!authorized) {
    return { status: 403, ok: false, error: 'Forbidden' };
  }

  if (revoke) {
    record.revoked = true;
    record.shareEnabled = false;
    memoryPlaylistStore.delete(token);
  } else {
    record.shareEnabled = enabled;
    record.revoked = !enabled;
  }
  record.updatedAt = new Date().toISOString();

  return {
    status: 200,
    ok: true,
    token: revoke ? null : record.token,
    shareEnabled: enabled,
    revoked: revoke,
  };
}

async function resolveSharedPlaylist(token, deps = {}) {
  if (!isValidShareToken(token)) {
    return { status: 404, ok: false, unavailable: true, error: 'This shared playlist is unavailable or has been revoked.' };
  }

  const supaCfg = resolveSupabaseConfig(deps);
  if (supaCfg.enabled) {
    try {
      // 1. Check dtunes_playlists where share_enabled = true
      const playlistRows = await supabaseRest(
        `dtunes_playlists?share_token=eq.${encodeURIComponent(token)}&share_enabled=eq.true&select=name,style,share_token,shared_at,updated_at,dtunes_playlist_items(position,track_id,${SHARED_TRACK_SELECT})&limit=1`,
        { method: 'GET' },
        deps
      );
      const playlistRow = Array.isArray(playlistRows) ? playlistRows[0] : null;
      if (playlistRow) {
        return {
          status: 200,
          ...toPublicPlaylistPayload({
            token: playlistRow.share_token,
            name: playlistRow.name,
            style: playlistRow.style,
            sharedAt: playlistRow.shared_at || playlistRow.updated_at,
            tracks: mapSupabasePlaylistRowToTracks(playlistRow),
          }),
        };
      }

      // 2. Fallback to snapshot playlist in dtunes_shared_mixes (kind = playlist, revoked = false)
      const snapRows = await supabaseRest(
        `dtunes_shared_mixes?token=eq.${encodeURIComponent(token)}&kind=eq.playlist&revoked=eq.false&select=token,title,style,tracks,created_at,expires_at&limit=1`,
        { method: 'GET' },
        deps
      );
      const snapRow = Array.isArray(snapRows) ? snapRows[0] : null;
      if (snapRow && (!snapRow.expires_at || Date.parse(snapRow.expires_at) > Date.now())) {
        return {
          status: 200,
          ...toPublicPlaylistPayload({
            token: snapRow.token,
            name: snapRow.title,
            style: snapRow.style,
            sharedAt: snapRow.created_at,
            tracks: snapRow.tracks,
          }),
        };
      }

      return { status: 404, ok: false, unavailable: true, error: 'This shared playlist is unavailable or has been revoked.' };
    } catch {
      return { status: 502, ok: false, error: 'Unable to load shared playlist right now.' };
    }
  }

  const record = memoryPlaylistStore.get(token);
  if (!record || !record.shareEnabled || record.revoked) {
    return { status: 404, ok: false, unavailable: true, error: 'This shared playlist is unavailable or has been revoked.' };
  }
  return {
    status: 200,
    ...toPublicPlaylistPayload(record),
  };
}

async function createMixShare(rawBody, { userId = null } = {}, deps = {}) {
  const checked = sanitizeBody(rawBody);
  if (!checked.ok) {
    return { status: 400, ok: false, error: 'Invalid request body' };
  }
  const body = checked.value;
  const title = String(body.title || body.categoryTitle || 'Daily Mix').trim().slice(0, MAX_TITLE_LENGTH) || 'Daily Mix';
  const subtitle = String(body.subtitle || body.description || '').trim().slice(0, MAX_SUBTITLE_LENGTH);
  const style = sanitizeStyle(body.style);
  const tracks = sanitizeTrackList(body.tracks || body.songs);

  if (tracks.length === 0) {
    return { status: 400, ok: false, error: 'At least one valid track is required to share a mix' };
  }

  const token = generateShareToken();
  const nowIso = new Date().toISOString();
  const supaCfg = resolveSupabaseConfig(deps);

  if (supaCfg.enabled) {
    try {
      await supabaseRest(
        'dtunes_shared_mixes',
        {
          method: 'POST',
          body: {
            token,
            kind: 'mix',
            created_by: userId && UUID_RE.test(userId) ? userId : null,
            title,
            subtitle: subtitle || null,
            style,
            tracks,
            revoked: false,
            created_at: nowIso,
            updated_at: nowIso,
          },
          prefer: 'return=minimal',
        },
        deps
      );
      return {
        status: 200,
        ok: true,
        token,
        path: `/mix/${token}`,
        title,
        trackCount: tracks.length,
      };
    } catch {
      return { status: 502, ok: false, error: 'Failed to create Daily Mix share link' };
    }
  }

  const record = {
    token,
    createdBy: userId || null,
    title,
    subtitle,
    style,
    tracks,
    revoked: false,
    createdAt: nowIso,
  };
  setBounded(memoryMixStore, token, record);
  return {
    status: 200,
    ok: true,
    token,
    path: `/mix/${token}`,
    title,
    trackCount: tracks.length,
  };
}

async function resolveSharedMix(token, deps = {}) {
  if (!isValidShareToken(token)) {
    return { status: 404, ok: false, unavailable: true, error: 'This shared Daily Mix is unavailable.' };
  }

  const supaCfg = resolveSupabaseConfig(deps);
  if (supaCfg.enabled) {
    try {
      const rows = await supabaseRest(
        `dtunes_shared_mixes?token=eq.${encodeURIComponent(token)}&kind=eq.mix&revoked=eq.false&select=token,title,subtitle,style,tracks,created_at,expires_at&limit=1`,
        { method: 'GET' },
        deps
      );
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row || (row.expires_at && Date.parse(row.expires_at) <= Date.now())) {
        return { status: 404, ok: false, unavailable: true, error: 'This shared Daily Mix is unavailable.' };
      }
      return {
        status: 200,
        ...toPublicMixPayload({
          token: row.token,
          title: row.title,
          subtitle: row.subtitle || '',
          style: row.style,
          tracks: row.tracks,
          createdAt: row.created_at,
        }),
      };
    } catch {
      return { status: 502, ok: false, error: 'Unable to load shared Daily Mix right now.' };
    }
  }

  const record = memoryMixStore.get(token);
  if (!record || record.revoked) {
    return { status: 404, ok: false, unavailable: true, error: 'This shared Daily Mix is unavailable.' };
  }
  return {
    status: 200,
    ...toPublicMixPayload(record),
  };
}

module.exports = {
  SHARE_TOKEN_RE,
  SHARED_TRACK_SELECT,
  mapSupabasePlaylistRowToTracks,
  generateShareToken,
  generateOwnerSecret,
  hashOwnerSecret,
  isValidShareToken,
  sanitizeSharedTrack,
  sanitizeTrackList,
  createShareRateLimiter,
  authenticateOptionalUser,
  createOrReusePlaylistShare,
  updatePlaylistShare,
  resolveSharedPlaylist,
  createMixShare,
  resolveSharedMix,
  resetMemoryStores,
};
