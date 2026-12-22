const fs = require('node:fs');
const path = require('node:path');
const { calculateEventScore, rebuildTasteProfile } = require('./recommendationEngine');
const { createAbortError, createLinkedAbortController } = require('./requestDeadline');

const storeCache = new Map();
const flushStates = new Map();

const DEFAULT_MAX_USER_EVENTS = 2000;
const DEFAULT_MAX_SONGS = 1000;
const DEFAULT_MAX_USER_SONG_SCORES = 2000;
const DEFAULT_MAX_USER_TASTE_PROFILES = 500;
const DEFAULT_SAVE_DEBOUNCE_MS = 100;
const DEFAULT_REMOTE_TASTE_TIMEOUT_MS = 2500;

function parsePositiveIntEnv(raw, fallback, allowZero = false) {
  if (raw !== undefined && String(raw).trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && (allowZero ? parsed >= 0 : parsed > 0)) {
      return Math.floor(parsed);
    }
  }
  return fallback;
}

function getStoreLimits() {
  return {
    maxUserEvents: parsePositiveIntEnv(process.env.DTUNES_STORE_MAX_USER_EVENTS, DEFAULT_MAX_USER_EVENTS),
    maxSongs: parsePositiveIntEnv(process.env.DTUNES_STORE_MAX_SONGS, DEFAULT_MAX_SONGS),
    maxUserSongScores: parsePositiveIntEnv(process.env.DTUNES_STORE_MAX_USER_SONG_SCORES, DEFAULT_MAX_USER_SONG_SCORES),
    maxUserTasteProfiles: parsePositiveIntEnv(process.env.DTUNES_STORE_MAX_USER_TASTE_PROFILES, DEFAULT_MAX_USER_TASTE_PROFILES),
    saveDebounceMs: parsePositiveIntEnv(process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS, DEFAULT_SAVE_DEBOUNCE_MS, true),
  };
}

function getStorePaths() {
  const dataDir = process.env.VERCEL ? path.join('/tmp', 'data') : path.join(process.cwd(), 'data');
  const dataFile = path.resolve(path.join(dataDir, 'recommendations.json'));
  return { dataDir, dataFile };
}

function initialData() {
  return {
    nextSongId: 1,
    nextEventId: 1,
    songs: [],
    user_events: [],
    user_song_scores: [],
    user_taste_profiles: [],
    recommendation_cache: [],
  };
}

function load() {
  const { dataFile } = getStorePaths();
  if (storeCache.has(dataFile)) return storeCache.get(dataFile);
  let data;
  if (!fs.existsSync(dataFile)) {
    data = initialData();
  } else {
    try {
      data = { ...initialData(), ...JSON.parse(fs.readFileSync(dataFile, 'utf8')) };
    } catch {
      data = initialData();
    }
  }
  storeCache.set(dataFile, data);
  return data;
}

function getOrCreateFlushState(dataFile) {
  let state = flushStates.get(dataFile);
  if (!state) {
    state = {
      timer: null,
      dirty: false,
      writing: false,
      latestData: null,
      dataDir: null,
      waiters: [],
    };
    flushStates.set(dataFile, state);
  }
  return state;
}

function resolveFlushWaiters(state) {
  if (!state.waiters.length) return;
  const waiters = state.waiters.splice(0, state.waiters.length);
  for (const resolve of waiters) {
    try { resolve(); } catch (_) {}
  }
}

async function runFlush(dataFile) {
  const state = flushStates.get(dataFile);
  if (!state || state.writing) return;

  state.writing = true;
  try {
    while (state.dirty) {
      state.dirty = false;
      const snapshot = state.latestData;
      const dataDir = state.dataDir || path.dirname(dataFile);
      if (!snapshot) continue;

      let payload;
      try {
        payload = JSON.stringify(snapshot);
      } catch (_) {
        continue;
      }

      const tmpFile = `${dataFile}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
      try {
        await fs.promises.mkdir(dataDir, { recursive: true });
        await fs.promises.writeFile(tmpFile, payload, 'utf8');
        await fs.promises.rename(tmpFile, dataFile);
      } catch (_) {
        // Non-fatal if filesystem is read-only or unavailable
        try {
          await fs.promises.unlink(tmpFile);
        } catch (_) {}
      }
    }
  } finally {
    state.writing = false;
    if (state.dirty) {
      void runFlush(dataFile);
    } else {
      resolveFlushWaiters(state);
    }
  }
}

function save(data) {
  const { dataDir, dataFile } = getStorePaths();
  storeCache.set(dataFile, data);
  const state = getOrCreateFlushState(dataFile);
  state.dirty = true;
  state.latestData = data;
  state.dataDir = dataDir;

  if (state.writing || state.timer) return;

  const { saveDebounceMs } = getStoreLimits();
  state.timer = setTimeout(() => {
    state.timer = null;
    void runFlush(dataFile);
  }, saveDebounceMs);
  if (typeof state.timer.unref === 'function') {
    state.timer.unref();
  }
}

async function flushStore() {
  const { dataFile } = getStorePaths();
  const state = flushStates.get(dataFile);
  if (!state) return;

  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }

  if (!state.dirty && !state.writing) return;

  const done = new Promise((resolve) => {
    state.waiters.push(resolve);
  });

  if (!state.writing) {
    void runFlush(dataFile);
  }
  await done;
}

function clearStoreCache() {
  for (const state of flushStates.values()) {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.dirty = false;
    state.latestData = null;
    if (!state.writing) {
      resolveFlushWaiters(state);
    }
  }
  flushStates.clear();
  storeCache.clear();
}

function parseTimestampMs(value) {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function enforceStoreCaps(data) {
  const { maxUserEvents, maxSongs, maxUserSongScores, maxUserTasteProfiles } = getStoreLimits();

  if (Array.isArray(data.user_events) && data.user_events.length > maxUserEvents) {
    data.user_events.splice(0, data.user_events.length - maxUserEvents);
  }

  if (Array.isArray(data.user_song_scores) && data.user_song_scores.length > maxUserSongScores) {
    const indexed = data.user_song_scores.map((row, idx) => ({
      row,
      idx,
      ts: parseTimestampMs(row && (row.updated_at || row.last_played_at)),
    }));
    indexed.sort((a, b) => (a.ts - b.ts) || (a.idx - b.idx));
    const dropCount = data.user_song_scores.length - maxUserSongScores;
    const toDrop = new Set(indexed.slice(0, dropCount).map((item) => item.row));
    data.user_song_scores = data.user_song_scores.filter((row) => !toDrop.has(row));
  }

  if (Array.isArray(data.user_taste_profiles) && data.user_taste_profiles.length > maxUserTasteProfiles) {
    const indexed = data.user_taste_profiles.map((row, idx) => ({
      row,
      idx,
      ts: parseTimestampMs(row && row.updated_at),
    }));
    indexed.sort((a, b) => (a.ts - b.ts) || (a.idx - b.idx));
    const dropCount = data.user_taste_profiles.length - maxUserTasteProfiles;
    const toDrop = new Set(indexed.slice(0, dropCount).map((item) => item.row));
    data.user_taste_profiles = data.user_taste_profiles.filter((row) => !toDrop.has(row));
  }

  if (Array.isArray(data.songs) && data.songs.length > maxSongs) {
    const referencedSongIds = new Set();
    if (Array.isArray(data.user_events)) {
      for (const ev of data.user_events) {
        if (ev && ev.song_id !== undefined && ev.song_id !== null) referencedSongIds.add(ev.song_id);
      }
    }
    if (Array.isArray(data.user_song_scores)) {
      for (const sc of data.user_song_scores) {
        if (sc && sc.song_id !== undefined && sc.song_id !== null) referencedSongIds.add(sc.song_id);
      }
    }

    const indexed = data.songs.map((song, idx) => ({
      song,
      idx,
      referenced: referencedSongIds.has(song && song.id) ? 1 : 0,
      ts: parseTimestampMs(song && (song.updated_at || song.created_at)),
    }));
    // Evict unreferenced songs oldest-first, then oldest referenced songs if still over cap.
    indexed.sort((a, b) => (a.referenced - b.referenced) || (a.ts - b.ts) || (a.idx - b.idx));
    const dropCount = data.songs.length - maxSongs;
    const toDrop = new Set(indexed.slice(0, dropCount).map((item) => item.song));
    data.songs = data.songs.filter((song) => !toDrop.has(song));
  }
}

function toDbSong(input = {}) {
  const saavn_id = String(input.saavn_id || input.saavnId || input.id || '').slice(0, 128);
  const title = String(input.title || input.name || 'Unknown').slice(0, 200);
  const primary_artists = String(input.primary_artists || input.primaryArtists || input.artist || 'Unknown Artist').slice(0, 200);
  const featured_artists = String(input.featured_artists || input.featuredArtists || '').slice(0, 200);
  const album = String(input.album || '').slice(0, 200);
  const language = String(input.language || '').slice(0, 64);
  const year = input.year || null;
  const image_url = String(input.image_url || input.img || '').slice(0, 512);
  const duration_seconds = input.duration_seconds || input.duration || null;
  const play_url = String(input.play_url || input.url || '').slice(0, 512);

  return {
    saavn_id,
    title,
    name: title,
    primary_artists,
    artist: primary_artists,
    featured_artists,
    album,
    language,
    year,
    image_url,
    img: image_url,
    duration_seconds,
    duration: duration_seconds || 0,
    play_url,
    url: play_url,
    raw_metadata_json: {
      saavn_id,
      title,
      primary_artists,
      album,
      language,
      year,
      duration_seconds,
    },
  };
}

function upsertSongInData(data, songInput) {
  const normalized = toDbSong(songInput);
  if (!normalized.saavn_id) throw new Error('songSaavnId or saavn_id is required');
  let song = data.songs.find((item) => item.saavn_id === normalized.saavn_id);
  const now = new Date().toISOString();
  if (song) Object.assign(song, normalized, { updated_at: now });
  else {
    song = { id: data.nextSongId++, ...normalized, created_at: now, updated_at: now };
    data.songs.push(song);
  }
  return song;
}

function upsertSong(songInput) {
  const data = load();
  const song = upsertSongInData(data, songInput);
  enforceStoreCaps(data);
  save(data);
  return song;
}

function updateScore(data, event, song) {
  let score = data.user_song_scores.find((row) => row.user_id === event.user_id && row.song_id === song.id);
  const now = new Date().toISOString();
  if (!score) {
    score = { user_id: event.user_id, song_id: song.id, saavn_id: song.saavn_id, score: 0, play_count: 0, complete_count: 0, skip_count: 0, like_count: 0, repeat_count: 0, last_played_at: null, updated_at: now };
    data.user_song_scores.push(score);
  }
  score.score = Number((score.score + calculateEventScore(event)).toFixed(2));
  if (['play_start', 'search_play'].includes(event.event_type)) score.play_count += 1;
  if (event.event_type === 'play_complete') score.complete_count += 1;
  if (event.event_type === 'skip') score.skip_count += 1;
  if (event.event_type === 'like') score.like_count += 1;
  if (event.event_type === 'unlike') score.like_count = Math.max(0, score.like_count - 1);
  if (event.event_type === 'repeat') score.repeat_count += 1;
  if (['play_start', 'search_play', 'play_complete', 'repeat'].includes(event.event_type)) score.last_played_at = event.created_at;
  score.updated_at = now;
}

function rebuildUserTasteProfileInData(data, userId) {
  const songsById = new Map(data.songs.map((song) => [song.id, song]));
  const events = data.user_events.filter((event) => event.user_id === userId).map((event) => ({ ...event, song: songsById.get(event.song_id) }));
  const profile = rebuildTasteProfile(events, data.user_song_scores);
  let row = data.user_taste_profiles.find((item) => item.user_id === userId);
  if (!row) {
    row = { user_id: userId };
    data.user_taste_profiles.push(row);
  }
  Object.assign(row, profile, { updated_at: new Date().toISOString() });
  return row;
}

function cleanClientEventId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 128);
}

function buildCompactSongMetadata(song = {}) {
  const s = toObject(song);
  const saavnId = String(s.saavn_id || s.saavnId || s.id || '').trim();
  const out = {};
  if (saavnId) out.saavn_id = saavnId;
  if (s.title || s.name) out.title = String(s.title || s.name).slice(0, 200);
  if (s.primary_artists || s.primaryArtists || s.artist) {
    out.primary_artists = String(s.primary_artists || s.primaryArtists || s.artist).slice(0, 200);
  }
  if (s.featured_artists || s.featuredArtists) {
    out.featured_artists = String(s.featured_artists || s.featuredArtists).slice(0, 200);
  }
  if (s.album) out.album = String(s.album).slice(0, 200);
  if (s.language) out.language = String(s.language).slice(0, 64);
  const year = firstFinite(s.year);
  if (year !== undefined) out.year = Math.floor(year);
  if (s.image_url || s.img || s.artwork_url) {
    out.image_url = String(s.image_url || s.img || s.artwork_url).slice(0, 500);
  }
  const durationSeconds = firstFinite(s.duration_seconds, s.duration);
  if (durationSeconds !== undefined && durationSeconds >= 0) {
    out.duration_seconds = durationSeconds;
  }
  if (s.play_url || s.url) {
    out.play_url = String(s.play_url || s.url).slice(0, 500);
  }
  return out;
}

function recordEvent({ userId, song, songSaavnId, eventType, playDurationSeconds, songDurationSeconds, context = {}, clientEventId, client_event_id }) {
  const data = load();
  const dbSong = upsertSongInData(data, song || { saavn_id: songSaavnId });
  const progress = songDurationSeconds ? Math.max(0, Math.min(1, Number(playDurationSeconds || 0) / Number(songDurationSeconds))) : undefined;
  const ctx = toObject(context);
  const resolvedClientEventId = cleanClientEventId(
    clientEventId || client_event_id || ctx.clientEventId || ctx.client_event_id
  );
  const event = {
    id: data.nextEventId++,
    user_id: String(userId || 'anonymous'),
    song_id: dbSong.id,
    event_type: eventType,
    play_duration_seconds: playDurationSeconds ?? null,
    song_duration_seconds: songDurationSeconds ?? dbSong.duration_seconds ?? null,
    progress_ratio: progress,
    client_event_id: resolvedClientEventId,
    created_at: new Date().toISOString(),
    context: ctx,
  };
  data.user_events.push(event);
  updateScore(data, event, dbSong);
  rebuildUserTasteProfileInData(data, event.user_id);
  enforceStoreCaps(data);
  save(data);
  return { ...event, song: dbSong };
}

function rebuildUserTasteProfile(userId) {
  const data = load();
  const row = rebuildUserTasteProfileInData(data, userId);
  enforceStoreCaps(data);
  save(data);
  return row;
}

function getTasteProfile(userId) {
  return load().user_taste_profiles.find((row) => row.user_id === userId) || { language_scores_json: {}, artist_scores_json: {}, album_scores_json: {}, decade_scores_json: {}, mood_scores_json: {} };
}

function getRecentEvents(userId, hours = 24) {
  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  const data = load();
  const songsById = new Map(data.songs.map((song) => [song.id, song]));
  return data.user_events.filter((event) => event.user_id === userId && new Date(event.created_at).getTime() >= cutoff).map((event) => ({ ...event, song: songsById.get(event.song_id) }));
}

function getUserSongScores(userId) {
  const data = load();
  const songsById = new Map(data.songs.map((song) => [song.id, song]));
  return data.user_song_scores.filter((row) => row.user_id === userId).map((row) => ({ ...row, song: songsById.get(row.song_id) }));
}

function getLocalCandidates(userId, { limit = 100 } = {}) {
  const data = load();
  const scoredIds = new Set(data.user_song_scores.filter((row) => row.user_id === userId && row.skip_count >= 2).map((row) => row.song_id));
  return data.songs.filter((song) => !scoredIds.has(song.id)).slice(-limit).reverse();
}

// ---------------------------------------------------------------------------
// Durable taste reads (Supabase PostgREST)
//
// The JSON file above is instance-local (and /tmp on Vercel), so it is only a
// cache/fallback. When remote taste is enabled, read the per-user history,
// likes, and library rows from Supabase and hydrate them into the same event
// shape that calculateEventScore/rebuildTasteProfile already understand.
//
// Route layer usage:
//   const snapshot = await store.getRecommendationTasteData(userId, { hours: 24 }, deps);
//   // -> { profile, recentEvents, userSongScores }
// or call getTasteProfileForUser / hydrateUserEvents / getRecentEventsForUser /
// getUserSongScoresForUser individually. Pass { enabled: true, fetch } in
// tests to avoid the network; production enables this via
// DTUNES_REMOTE_TASTE=1 or Vercel, and falls back to the JSON store on failure.
// ---------------------------------------------------------------------------

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';
const REMOTE_EVENT_LIMIT = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_SELECT = 'id,user_id,track_id,played_at,started_at,ended_at,duration_ms,client,context,client_event_id,dtunes_tracks(id,title,artist,album,duration_ms,artwork_url,metadata)';
const INTERACTION_SELECT = 'user_id,track_id,created_at,dtunes_tracks(id,title,artist,album,duration_ms,artwork_url,metadata)';
const BEHAVIORAL_EVENT_SELECT = 'id,user_id,track_id,event_type,play_duration_seconds,song_duration_seconds,progress_ratio,song_metadata,context,client_event_id,created_at';
const SCORED_EVENT_TYPES = new Set(['play_start', 'search_play', 'play_complete', 'repeat']);
const PLAY_OVERLAP_EVENT_TYPES = new Set(['play_start', 'play_complete']);
const PLAY_OVERLAP_BUCKET_MS = 60 * 1000;
const VALID_EVENT_TYPES = new Set([
  'play_start', 'play_complete', 'skip', 'like', 'unlike',
  'search_play', 'playlist_add', 'repeat', 'queue_add',
]);

function isRemoteTasteEnabled(deps = {}) {
  if (typeof deps.enabled === 'boolean') return deps.enabled;
  if (typeof deps.remote === 'boolean') return deps.remote;
  return process.env.DTUNES_REMOTE_TASTE === '1' || Boolean(process.env.VERCEL);
}

function resolveSupabaseConfig(deps = {}) {
  return {
    url: String(deps.url || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, ''),
    key: String(deps.key || process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY),
    accessToken: deps.accessToken || deps.token || process.env.SUPABASE_ACCESS_TOKEN || null,
  };
}

function shouldUseRemote(userId, deps = {}) {
  if (!isRemoteTasteEnabled(deps)) return false;
  // An injected transport is trusted (tests/local adapters). Otherwise only
  // real auth UUIDs with a non-empty user accessToken can pass RLS.
  if (typeof deps.fetch === 'function') return true;
  if (!UUID_RE.test(String(userId || ''))) return false;
  const { accessToken } = resolveSupabaseConfig(deps);
  return typeof accessToken === 'string' && accessToken.trim().length > 0;
}

function resolveRemoteTasteTimeoutMs(deps = {}) {
  const configured = firstFinite(deps.timeoutMs, process.env.SUPABASE_TASTE_TIMEOUT_MS);
  const baseTimeoutMs = configured !== undefined && configured > 0
    ? Math.floor(configured)
    : DEFAULT_REMOTE_TASTE_TIMEOUT_MS;

  if (Number.isFinite(deps.deadlineMs)) {
    const remainingMs = deps.deadlineMs - Date.now();
    if (remainingMs <= 0) return 0;
    return Math.min(baseTimeoutMs, remainingMs);
  }
  return baseTimeoutMs;
}

async function fetchPostgrestRows(table, { select = '*', filters = {}, order, limit } = {}, deps = {}) {
  const { url, key, accessToken } = resolveSupabaseConfig(deps);
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('Remote taste storage is unavailable: fetch is not implemented');

  if (deps.signal && deps.signal.aborted) {
    throw deps.signal.reason || createAbortError(`Remote taste request aborted for ${table}`);
  }

  const stageTimeoutMs = resolveRemoteTasteTimeoutMs(deps);
  if (stageTimeoutMs <= 0) {
    throw createAbortError(`Remote taste deadline exceeded for ${table}`);
  }

  const params = new URLSearchParams();
  if (select) params.set('select', select);
  for (const [column, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null) params.set(column, value);
  }
  if (order) params.set('order', order);
  if (limit) params.set('limit', String(limit));

  const linked = createLinkedAbortController(deps.signal || null, stageTimeoutMs);
  try {
    const response = await fetchImpl(`${url}/rest/v1/${table}?${params.toString()}`, {
      method: 'GET',
      headers: {
        apikey: key,
        authorization: `Bearer ${accessToken || key}`,
        accept: 'application/json',
      },
      signal: linked.signal,
    });

    if (Array.isArray(response)) return response;

    if (!response || response.ok === false) {
      const status = response && response.status;
      // Never include the key or token in errors.
      throw new Error(`Remote taste request failed for ${table}${status ? ` (HTTP ${status})` : ''}`);
    }

    const rows = await response.json();
    return Array.isArray(rows) ? rows : [];
  } finally {
    linked.cleanup();
  }
}

async function insertPostgrestRow(table, row, { onConflict } = {}, deps = {}) {
  const { url, key, accessToken } = resolveSupabaseConfig(deps);
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('Remote taste storage is unavailable: fetch is not implemented');

  if (deps.signal && deps.signal.aborted) {
    throw deps.signal.reason || createAbortError(`Remote event write aborted for ${table}`);
  }

  const stageTimeoutMs = resolveRemoteTasteTimeoutMs(deps);
  if (stageTimeoutMs <= 0) {
    throw createAbortError(`Remote event write deadline exceeded for ${table}`);
  }

  const query = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : '';
  const linked = createLinkedAbortController(deps.signal || null, stageTimeoutMs);
  try {
    const response = await fetchImpl(`${url}/rest/v1/${table}${query}`, {
      method: 'POST',
      headers: {
        apikey: key,
        authorization: `Bearer ${accessToken || key}`,
        'content-type': 'application/json',
        accept: 'application/json',
        prefer: 'resolution=ignore-duplicates,return=minimal',
      },
      body: JSON.stringify(row),
      signal: linked.signal,
    });

    if (!response || response.ok === false) {
      const status = response && response.status;
      // Never include the key or token in errors.
      throw new Error(`Remote event write failed for ${table}${status ? ` (HTTP ${status})` : ''}`);
    }
    return true;
  } finally {
    linked.cleanup();
  }
}

async function recordEventForUser(payload = {}, deps = {}) {
  const event = recordEvent(payload);
  if (!shouldUseRemote(event.user_id, deps)) {
    return event;
  }

  const playDur = firstFinite(event.play_duration_seconds);
  const songDur = firstFinite(event.song_duration_seconds);
  const progress = clampRatio(event.progress_ratio);
  const row = {
    user_id: event.user_id,
    track_id: String((event.song && event.song.saavn_id) || payload.songSaavnId || ''),
    event_type: event.event_type,
    play_duration_seconds: playDur !== undefined && playDur >= 0 ? playDur : null,
    song_duration_seconds: songDur !== undefined && songDur >= 0 ? songDur : null,
    progress_ratio: progress !== undefined ? progress : null,
    song_metadata: buildCompactSongMetadata(event.song || payload.song),
    context: toObject(event.context),
    client_event_id: event.client_event_id || null,
    created_at: event.created_at,
  };

  try {
    await insertPostgrestRow(
      'dtunes_behavioral_events',
      row,
      { onConflict: 'user_id,client_event_id' },
      deps
    );
  } catch (_) {
    // Transient remote persistence failure: local store already captured the event.
  }

  return event;
}

function toObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function firstFinite(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return undefined;
}

function clampRatio(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return undefined;
  return Math.max(0, Math.min(1, number));
}

function songFromRemoteRow(row = {}) {
  const context = toObject(row.context);
  const joined = toObject(row.dtunes_tracks);
  const metadata = toObject(joined.metadata);
  const songMetadata = toObject(row.song_metadata);
  const contextSong = toObject(context.song || context.track || context.song_metadata);
  const merged = { ...metadata, ...joined, ...songMetadata, ...contextSong };

  const saavnId = String(merged.saavn_id || merged.saavnId || merged.id || row.track_id || '');
  const title = merged.title || merged.name || context.title || 'Unknown';
  const artists = merged.primary_artists || merged.primaryArtists || merged.artist || merged.artists || context.artist || context.primary_artists || 'Unknown Artist';
  const totalMs = firstFinite(merged.duration_ms, context.song_duration_ms, context.songDurationMs, context.track_duration_ms);
  const durationSeconds = totalMs !== undefined
    ? totalMs / 1000
    : firstFinite(merged.duration_seconds, merged.duration, context.song_duration_seconds);
  const year = firstFinite(merged.year, context.year);

  return {
    id: saavnId,
    saavn_id: saavnId,
    title,
    name: title,
    primary_artists: String(artists),
    artist: String(artists),
    featured_artists: merged.featured_artists || merged.featuredArtists || '',
    album: merged.album || context.album || '',
    language: merged.language || metadata.language || context.language || '',
    year: year !== undefined ? year : null,
    duration_seconds: durationSeconds !== undefined ? durationSeconds : null,
    duration: durationSeconds !== undefined ? durationSeconds : 0,
    image_url: merged.img || merged.image_url || merged.artwork_url || metadata.img || context.img || '',
    img: merged.img || merged.image_url || merged.artwork_url || metadata.img || context.img || '',
    play_url: merged.play_url || merged.url || merged.audio_url || context.url || '',
    url: merged.play_url || merged.url || merged.audio_url || context.url || '',
    raw_metadata_json: merged,
  };
}

function derivePlayEventType(context, progress) {
  const explicit = context.event_type || context.eventType;
  if (VALID_EVENT_TYPES.has(explicit)) return explicit;
  if (context.completed === true || context.is_complete === true) return 'play_complete';
  if (progress !== undefined) {
    if (progress >= 0.9) return 'play_complete';
    if (progress < 0.2 && context.skipped === true) return 'skip';
  }
  return 'play_start';
}

function mapHistoryRow(row = {}, userId) {
  const context = toObject(row.context);
  const song = songFromRemoteRow(row);
  const playedMs = firstFinite(row.duration_ms, context.played_duration_ms, context.play_duration_ms, context.duration_ms);
  const totalMs = firstFinite(song.duration_seconds !== null ? song.duration_seconds * 1000 : undefined, context.song_duration_ms, context.track_duration_ms);
  const contextProgress = clampRatio(context.progress_ratio ?? context.progressRatio);
  const progress = totalMs && playedMs !== undefined && totalMs > 0
    ? clampRatio(playedMs / totalMs)
    : contextProgress;
  const playedSeconds = playedMs !== undefined ? playedMs / 1000 : firstFinite(context.play_duration_seconds, context.playDurationSeconds);
  const totalSeconds = totalMs !== undefined ? totalMs / 1000 : (song.duration_seconds !== null ? song.duration_seconds : undefined);
  const clientEventId = cleanClientEventId(row.client_event_id || context.client_event_id || context.clientEventId);

  return {
    id: clientEventId || row.id,
    client_event_id: clientEventId,
    user_id: String(row.user_id || userId),
    event_type: derivePlayEventType(context, progress),
    play_duration_seconds: playedSeconds !== undefined ? playedSeconds : null,
    song_duration_seconds: totalSeconds !== undefined ? totalSeconds : null,
    progress_ratio: progress,
    created_at: row.played_at || row.ended_at || row.created_at || row.started_at || null,
    context,
    client: row.client || context.client || null,
    song,
    _source: 'dtunes_history',
  };
}

function mapBehavioralEventRow(row = {}, userId) {
  const eventType = typeof row.event_type === 'string' ? row.event_type : '';
  if (!VALID_EVENT_TYPES.has(eventType)) return null;

  const context = toObject(row.context);
  const song = songFromRemoteRow(row);
  const playedSeconds = firstFinite(row.play_duration_seconds, context.play_duration_seconds, context.playDurationSeconds);
  const totalSeconds = firstFinite(
    row.song_duration_seconds,
    song.duration_seconds !== null ? song.duration_seconds : undefined,
    context.song_duration_seconds,
    context.songDurationSeconds
  );
  const explicitProgress = clampRatio(row.progress_ratio ?? context.progress_ratio ?? context.progressRatio);
  const progress = explicitProgress !== undefined
    ? explicitProgress
    : (totalSeconds && playedSeconds !== undefined && totalSeconds > 0 ? clampRatio(playedSeconds / totalSeconds) : undefined);
  const clientEventId = cleanClientEventId(row.client_event_id || context.client_event_id || context.clientEventId);

  return {
    id: clientEventId || row.id,
    client_event_id: clientEventId,
    user_id: String(row.user_id || userId),
    event_type: eventType,
    play_duration_seconds: playedSeconds !== undefined ? playedSeconds : null,
    song_duration_seconds: totalSeconds !== undefined ? totalSeconds : null,
    progress_ratio: progress,
    created_at: row.created_at || null,
    context,
    client: context.client || null,
    song,
    _source: 'dtunes_behavioral_events',
  };
}

function deduplicateRemoteTasteEvents(events = []) {
  const seenClientEventIds = new Set();
  const seenPlayBucketsBySource = new Map();
  const deduped = [];

  for (const event of events) {
    if (!event || !event.song || !event.song.saavn_id) continue;

    if (event.client_event_id) {
      if (seenClientEventIds.has(event.client_event_id)) continue;
      seenClientEventIds.add(event.client_event_id);
    }

    const source = event._source || 'unknown';
    if (PLAY_OVERLAP_EVENT_TYPES.has(event.event_type)) {
      const tsMs = parseTimestampMs(event.created_at);
      if (tsMs > 0) {
        const bucket = Math.floor(tsMs / PLAY_OVERLAP_BUCKET_MS);
        const bucketKey = `${event.song.saavn_id}|${event.event_type}|${bucket}`;
        const existingSource = seenPlayBucketsBySource.get(bucketKey);
        if (existingSource && existingSource !== source) {
          continue;
        }
        if (!existingSource) {
          seenPlayBucketsBySource.set(bucketKey, source);
        }
      }
    }

    const clean = { ...event };
    delete clean._source;
    deduped.push(clean);
  }

  return deduped;
}

function mapInteractionRow(row = {}, userId, eventType) {
  const song = songFromRemoteRow(row);
  return {
    id: row.id,
    user_id: String(row.user_id || userId),
    event_type: eventType,
    play_duration_seconds: null,
    song_duration_seconds: song.duration_seconds,
    progress_ratio: undefined,
    created_at: row.created_at || row.liked_at || row.added_at || null,
    context: toObject(row.context),
    client: row.client || null,
    song,
  };
}

function mapLikeRow(row = {}, userId) {
  const unlike = row.is_liked === false || row.liked === false || row.removed === true
    || row.event_type === 'unlike' || row.eventType === 'unlike';
  return mapInteractionRow(row, userId, unlike ? 'unlike' : 'like');
}

function mapLibraryRow(row = {}, userId) {
  return mapInteractionRow(row, userId, 'playlist_add');
}

async function fetchRemoteTasteEvents(userId, deps = {}) {
  const id = String(userId || 'anonymous');
  const limit = firstFinite(deps.limit, deps.eventLimit) || REMOTE_EVENT_LIMIT;
  const userFilter = { user_id: `eq.${id}` };

  if (deps.signal && deps.signal.aborted) {
    throw deps.signal.reason || createAbortError('Remote taste request aborted');
  }
  const stageTimeoutMs = resolveRemoteTasteTimeoutMs(deps);
  if (stageTimeoutMs <= 0) {
    throw createAbortError('Remote taste deadline exceeded');
  }

  const stage = createLinkedAbortController(deps.signal || null, stageTimeoutMs);
  const stageDeps = {
    ...deps,
    signal: stage.signal,
    timeoutMs: stageTimeoutMs,
  };

  let history;
  let likes;
  let library;
  let behavioral;
  try {
    // Run all 4 Supabase queries concurrently; likes/library/behavioral are additive
    // signals so a missing table or partial RLS denial must not discard history.
    [history, likes, library, behavioral] = await Promise.all([
      fetchPostgrestRows('dtunes_history', {
        select: HISTORY_SELECT,
        filters: userFilter,
        order: 'played_at.desc',
        limit,
      }, stageDeps),
      fetchPostgrestRows('dtunes_likes', {
        select: INTERACTION_SELECT,
        filters: userFilter,
        order: 'created_at.desc',
        limit,
      }, stageDeps).catch(() => []),
      fetchPostgrestRows('dtunes_library', {
        select: INTERACTION_SELECT,
        filters: userFilter,
        order: 'created_at.desc',
        limit,
      }, stageDeps).catch(() => []),
      fetchPostgrestRows('dtunes_behavioral_events', {
        select: BEHAVIORAL_EVENT_SELECT,
        filters: userFilter,
        order: 'created_at.desc',
        limit,
      }, stageDeps).catch(() => []),
    ]);
  } finally {
    stage.cleanup();
  }

  const rawEvents = [
    ...behavioral.map((row) => mapBehavioralEventRow(row, id)).filter(Boolean),
    ...history.map((row) => mapHistoryRow(row, id)),
    ...likes.map((row) => mapLikeRow(row, id)),
    ...library.map((row) => mapLibraryRow(row, id)),
  ];

  const events = deduplicateRemoteTasteEvents(rawEvents);

  events.sort((a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime());
  return events;
}

function localEventsForUser(userId) {
  const data = load();
  const songsById = new Map(data.songs.map((song) => [song.id, song]));
  return data.user_events
    .filter((event) => event.user_id === userId)
    .map((event) => ({ ...event, song: event.song || songsById.get(event.song_id) }));
}

async function hydrateUserEvents(userId, deps = {}) {
  const id = String(userId || 'anonymous');
  if (!shouldUseRemote(id, deps)) return localEventsForUser(id);
  try {
    return await fetchRemoteTasteEvents(id, deps);
  } catch {
    return localEventsForUser(id);
  }
}

function deriveSongScores(events = []) {
  const bySong = new Map();
  for (const event of events) {
    const song = event.song || {};
    const key = String(song.saavn_id || song.id || event.song_id || event.songId || '');
    if (!key) continue;

    let row = bySong.get(key);
    if (!row) {
      row = {
        user_id: event.user_id,
        song_id: key,
        saavn_id: key,
        song,
        score: 0,
        play_count: 0,
        complete_count: 0,
        skip_count: 0,
        like_count: 0,
        repeat_count: 0,
        last_played_at: null,
        updated_at: null,
      };
      bySong.set(key, row);
    }

    row.score += calculateEventScore(event);
    if (['play_start', 'search_play'].includes(event.event_type)) row.play_count += 1;
    if (event.event_type === 'play_complete') row.complete_count += 1;
    if (event.event_type === 'skip') row.skip_count += 1;
    if (event.event_type === 'like') row.like_count += 1;
    if (event.event_type === 'unlike') row.like_count = Math.max(0, row.like_count - 1);
    if (event.event_type === 'repeat') row.repeat_count += 1;
    if (SCORED_EVENT_TYPES.has(event.event_type)) row.last_played_at = event.created_at;
    if (event.created_at && (!row.updated_at || new Date(event.created_at).getTime() > new Date(row.updated_at).getTime())) {
      row.updated_at = event.created_at;
    }
  }

  for (const row of bySong.values()) row.score = Number(row.score.toFixed(2));
  return [...bySong.values()];
}

function buildProfileFromEvents(userId, events = [], scores = null) {
  const resolvedScores = Array.isArray(scores) ? scores : deriveSongScores(events);
  return { user_id: userId, ...rebuildTasteProfile(events, resolvedScores) };
}

// Remote-aware taste profile used by the recommendation route. Falls back to
// the local JSON store when remote reads are disabled or fail.
async function getTasteProfileForUser(userId, deps = {}) {
  const id = String(userId || 'anonymous');
  if (!shouldUseRemote(id, deps)) return { ...getTasteProfile(id), user_id: id };
  try {
    return buildProfileFromEvents(id, await fetchRemoteTasteEvents(id, deps));
  } catch {
    return { ...getTasteProfile(id), user_id: id };
  }
}

async function getRecentEventsForUser(userId, hours = 24, deps = {}) {
  const id = String(userId || 'anonymous');
  if (!shouldUseRemote(id, deps)) return getRecentEvents(id, hours);
  try {
    const cutoff = Date.now() - Number(hours) * 60 * 60 * 1000;
    return (await fetchRemoteTasteEvents(id, deps))
      .filter((event) => new Date(event.created_at || 0).getTime() >= cutoff);
  } catch {
    return getRecentEvents(id, hours);
  }
}

async function getUserSongScoresForUser(userId, deps = {}) {
  const id = String(userId || 'anonymous');
  if (!shouldUseRemote(id, deps)) return getUserSongScores(id);
  try {
    return deriveSongScores(await fetchRemoteTasteEvents(id, deps));
  } catch {
    return getUserSongScores(id);
  }
}

// One-shot hydration for recommendationDeps: fetches remote rows once and
// returns everything the engine needs.
async function getRecommendationTasteData(userId, { hours = 24 } = {}, deps = {}) {
  const id = String(userId || 'anonymous');
  if (!shouldUseRemote(id, deps)) {
    return {
      profile: { ...getTasteProfile(id), user_id: id },
      recentEvents: getRecentEvents(id, hours),
      userSongScores: getUserSongScores(id),
    };
  }

  try {
    const events = await fetchRemoteTasteEvents(id, deps);
    const cutoff = Date.now() - Number(hours) * 60 * 60 * 1000;
    const userSongScores = deriveSongScores(events);
    return {
      profile: buildProfileFromEvents(id, events, userSongScores),
      recentEvents: events.filter((event) => new Date(event.created_at || 0).getTime() >= cutoff),
      userSongScores,
    };
  } catch {
    return {
      profile: { ...getTasteProfile(id), user_id: id },
      recentEvents: getRecentEvents(id, hours),
      userSongScores: getUserSongScores(id),
    };
  }
}

module.exports = {
  upsertSong,
  recordEvent,
  recordEventForUser,
  buildCompactSongMetadata,
  rebuildUserTasteProfile,
  getTasteProfile,
  getRecentEvents,
  getUserSongScores,
  getLocalCandidates,
  load,
  flushStore,
  clearStoreCache,
  DEFAULT_MAX_USER_EVENTS,
  DEFAULT_MAX_SONGS,
  DEFAULT_MAX_USER_SONG_SCORES,
  DEFAULT_SAVE_DEBOUNCE_MS,
  DEFAULT_REMOTE_TASTE_TIMEOUT_MS,
  isRemoteTasteEnabled,
  shouldUseRemote,
  fetchRemoteTasteEvents,
  hydrateUserEvents,
  getTasteProfileForUser,
  getRecentEventsForUser,
  getUserSongScoresForUser,
  getRecommendationTasteData,
  deriveSongScores,
};
