const fs = require('node:fs');
const path = require('node:path');
const {
  calculateEventScore,
  rebuildTasteProfile,
  splitArtists,
  decadeForYear,
} = require('./recommendationEngine');

const storeCache = new Map();
const tasteCache = new Map();
const TASTE_CACHE_TTL_MS = 90 * 1000;
const MAX_TASTE_CACHE_ENTRIES = 200;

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

function save(data) {
  const { dataDir, dataFile } = getStorePaths();
  storeCache.set(dataFile, data);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(data));
  } catch (err) {
    // Non-fatal if filesystem is read-only
  }
}

function clearStoreCache() {
  storeCache.clear();
  tasteCache.clear();
}

function invalidateUserTasteCache(userId) {
  const target = String(userId || 'anonymous');
  for (const [key, entry] of tasteCache.entries()) {
    if (entry.userId === target) tasteCache.delete(key);
  }
}

function clearTasteCache() {
  tasteCache.clear();
}

function tasteCacheKey(userId, { hours = 24, windowHours = null, since = null, limit = null } = {}) {
  return `${userId}|h=${hours}|w=${windowHours ?? ''}|s=${since ?? ''}|l=${limit ?? ''}`;
}

function getCachedTaste(key) {
  const entry = tasteCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    tasteCache.delete(key);
    return null;
  }
  tasteCache.delete(key);
  tasteCache.set(key, entry);
  return entry.value;
}

function setCachedTaste(key, userId, value, ttlMs = TASTE_CACHE_TTL_MS) {
  if (tasteCache.has(key)) {
    tasteCache.delete(key);
  } else if (tasteCache.size >= MAX_TASTE_CACHE_ENTRIES) {
    const oldestKey = tasteCache.keys().next().value;
    if (oldestKey !== undefined) tasteCache.delete(oldestKey);
  }
  tasteCache.set(key, {
    userId: String(userId || 'anonymous'),
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

function toDbSong(input = {}) {
  return {
    saavn_id: String(input.saavn_id || input.saavnId || input.id || ''),
    title: input.title || input.name || 'Unknown',
    name: input.title || input.name || 'Unknown',
    primary_artists: input.primary_artists || input.primaryArtists || input.artist || 'Unknown Artist',
    artist: input.primary_artists || input.primaryArtists || input.artist || 'Unknown Artist',
    featured_artists: input.featured_artists || input.featuredArtists || '',
    album: input.album || '',
    language: input.language || '',
    year: input.year || null,
    image_url: input.image_url || input.img || '',
    img: input.image_url || input.img || '',
    duration_seconds: input.duration_seconds || input.duration || null,
    duration: input.duration_seconds || input.duration || 0,
    play_url: input.play_url || input.url || '',
    url: input.play_url || input.url || '',
    raw_metadata_json: input.raw_metadata_json || input.raw || input,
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
  Object.assign(row, profile);
  return row;
}

function recordEvent({ userId, song, songSaavnId, eventType, playDurationSeconds, songDurationSeconds, context = {} }) {
  const data = load();
  const dbSong = upsertSongInData(data, song || { saavn_id: songSaavnId });
  const progress = songDurationSeconds ? Math.max(0, Math.min(1, Number(playDurationSeconds || 0) / Number(songDurationSeconds))) : undefined;
  const event = {
    id: data.nextEventId++,
    user_id: String(userId || 'anonymous'),
    song_id: dbSong.id,
    event_type: eventType,
    play_duration_seconds: playDurationSeconds ?? null,
    song_duration_seconds: songDurationSeconds ?? dbSong.duration_seconds ?? null,
    progress_ratio: progress,
    created_at: new Date().toISOString(),
    context,
    song: dbSong,
  };
  data.user_events.push(event);
  updateScore(data, event, dbSong);
  rebuildUserTasteProfileInData(data, event.user_id);
  invalidateUserTasteCache(event.user_id);
  save(data);
  return event;
}

function rebuildUserTasteProfile(userId) {
  const data = load();
  const row = rebuildUserTasteProfileInData(data, userId);
  invalidateUserTasteCache(userId);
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
const TRACK_SELECT = 'dtunes_tracks(id,title,artist,album,duration_ms,artwork_url,language:metadata->>language,year:metadata->>year,url:metadata->>url)';
const HISTORY_SELECT = `user_id,track_id,played_at,duration_ms,client,context,client_event_id,${TRACK_SELECT}`;
const INTERACTION_SELECT = `user_id,track_id,created_at,${TRACK_SELECT}`;
const SCORED_EVENT_TYPES = new Set(['play_start', 'search_play', 'play_complete', 'repeat']);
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

async function fetchPostgrestRows(table, { select = '*', filters = {}, order, limit } = {}, deps = {}) {
  const { url, key, accessToken } = resolveSupabaseConfig(deps);
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('Remote taste storage is unavailable: fetch is not implemented');

  const params = new URLSearchParams();
  if (select) params.set('select', select);
  for (const [column, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null) params.set(column, value);
  }
  if (order) params.set('order', order);
  if (limit) params.set('limit', String(limit));

  const response = await fetchImpl(`${url}/rest/v1/${table}?${params.toString()}`, {
    method: 'GET',
    headers: {
      apikey: key,
      authorization: `Bearer ${accessToken || key}`,
      accept: 'application/json',
    },
  });

  if (Array.isArray(response)) return response;

  if (!response || response.ok === false) {
    const status = response && response.status;
    // Never include the key or token in errors.
    throw new Error(`Remote taste request failed for ${table}${status ? ` (HTTP ${status})` : ''}`);
  }

  const rows = await response.json();
  return Array.isArray(rows) ? rows : [];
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
  const contextSong = toObject(context.song || context.track || context.song_metadata);
  const merged = { ...metadata, ...joined, ...contextSong };

  const saavnId = String(merged.saavn_id || merged.saavnId || merged.id || row.track_id || '');
  const title = merged.title || merged.name || context.title || 'Unknown';
  const artists = merged.primary_artists || merged.primaryArtists || merged.artist || merged.artists || context.artist || context.primary_artists || 'Unknown Artist';
  const totalMs = firstFinite(merged.duration_ms, context.song_duration_ms, context.songDurationMs, context.track_duration_ms);
  const durationSeconds = totalMs !== undefined
    ? totalMs / 1000
    : firstFinite(merged.duration_seconds, merged.duration, context.song_duration_seconds);
  const year = firstFinite(merged.year, metadata.year, context.year);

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
    play_url: merged.play_url || merged.url || merged.audio_url || metadata.play_url || metadata.url || context.url || '',
    url: merged.play_url || merged.url || merged.audio_url || metadata.play_url || metadata.url || context.url || '',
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

  return {
    id: row.client_event_id || row.id,
    user_id: String(row.user_id || userId),
    event_type: derivePlayEventType(context, progress),
    play_duration_seconds: playedSeconds !== undefined ? playedSeconds : null,
    song_duration_seconds: totalSeconds !== undefined ? totalSeconds : null,
    progress_ratio: progress,
    created_at: row.played_at || row.ended_at || row.created_at || row.started_at || null,
    context,
    client: row.client || context.client || null,
    song,
  };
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

function resolveSinceIso(deps = {}) {
  if (deps.since !== undefined && deps.since !== null && deps.since !== '') {
    const date = deps.since instanceof Date ? deps.since : new Date(deps.since);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  const windowHours = firstFinite(deps.windowHours);
  if (windowHours !== undefined && windowHours > 0) {
    return new Date(Date.now() - windowHours * 60 * 60 * 1000).toISOString();
  }
  return null;
}

async function fetchRemoteTasteEvents(userId, deps = {}) {
  const id = String(userId || 'anonymous');
  const limit = firstFinite(deps.limit, deps.eventLimit) || REMOTE_EVENT_LIMIT;
  const sinceIso = resolveSinceIso(deps);
  const historyFilters = sinceIso
    ? { user_id: `eq.${id}`, played_at: `gte.${sinceIso}` }
    : { user_id: `eq.${id}` };
  const interactionFilters = sinceIso
    ? { user_id: `eq.${id}`, created_at: `gte.${sinceIso}` }
    : { user_id: `eq.${id}` };

  // Run all 3 Supabase queries concurrently; likes/library are additive signals
  // so a missing table or RLS denial must not discard history.
  const [history, likes, library] = await Promise.all([
    fetchPostgrestRows('dtunes_history', {
      select: HISTORY_SELECT,
      filters: historyFilters,
      order: 'played_at.desc',
      limit,
    }, deps),
    fetchPostgrestRows('dtunes_likes', {
      select: INTERACTION_SELECT,
      filters: interactionFilters,
      order: 'created_at.desc',
      limit,
    }, deps).catch(() => []),
    fetchPostgrestRows('dtunes_library', {
      select: INTERACTION_SELECT,
      filters: interactionFilters,
      order: 'created_at.desc',
      limit,
    }, deps).catch(() => []),
  ]);

  const events = [
    ...history.map((row) => mapHistoryRow(row, id)),
    ...likes.map((row) => mapLikeRow(row, id)),
    ...library.map((row) => mapLibraryRow(row, id)),
  ].filter((event) => event && event.song && event.song.saavn_id);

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

function incrementScore(map, key, amount) {
  if (!key) return;
  map[key] = (map[key] || 0) + amount;
}

// Single-pass builder equivalent to deriveSongScores + buildProfileFromEvents +
// recentEvents filter, computing calculateEventScore once per event.
function buildTasteSnapshotFromEvents(userId, events = [], cutoffMs = 0) {
  const bySong = new Map();
  const updatedMsBySong = new Map();
  const recentEvents = [];
  const profile = {
    user_id: userId,
    language_scores_json: {},
    artist_scores_json: {},
    album_scores_json: {},
    decade_scores_json: {},
    mood_scores_json: {},
    updated_at: new Date().toISOString(),
  };

  for (const event of events) {
    const amount = calculateEventScore(event);
    const eventTime = event.created_at ? Date.parse(event.created_at) : 0;
    const normalizedTime = Number.isFinite(eventTime) ? eventTime : 0;
    if (normalizedTime >= cutoffMs) recentEvents.push(event);

    const rawSong = event.song;
    const songObj = rawSong || {};
    const key = String(songObj.saavn_id || songObj.id || event.song_id || event.songId || '');
    if (key) {
      let row = bySong.get(key);
      if (!row) {
        row = {
          user_id: event.user_id,
          song_id: key,
          saavn_id: key,
          song: songObj,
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
        updatedMsBySong.set(key, -Infinity);
      }

      row.score += amount;
      const type = event.event_type;
      if (type === 'play_start' || type === 'search_play') row.play_count += 1;
      else if (type === 'play_complete') row.complete_count += 1;
      else if (type === 'skip') row.skip_count += 1;
      else if (type === 'like') row.like_count += 1;
      else if (type === 'unlike') row.like_count = Math.max(0, row.like_count - 1);
      else if (type === 'repeat') row.repeat_count += 1;
      if (SCORED_EVENT_TYPES.has(type)) row.last_played_at = event.created_at;
      if (event.created_at && (!row.updated_at || normalizedTime > updatedMsBySong.get(key))) {
        row.updated_at = event.created_at;
        updatedMsBySong.set(key, normalizedTime);
      }
    }

    const profileSong = rawSong || bySong.get(String(event.song_id || event.songId))?.song;
    if (profileSong) {
      incrementScore(profile.language_scores_json, profileSong.language || 'unknown', amount);
      incrementScore(profile.album_scores_json, profileSong.album || 'unknown', amount);
      incrementScore(profile.decade_scores_json, decadeForYear(profileSong.year), amount);
      for (const artist of splitArtists(profileSong)) {
        incrementScore(profile.artist_scores_json, artist, amount);
      }
      const contextMood = event.context?.mood || event.mood;
      if (contextMood) incrementScore(profile.mood_scores_json, contextMood, amount);
    }
  }

  for (const row of bySong.values()) row.score = Number(row.score.toFixed(2));
  return {
    profile,
    recentEvents,
    userSongScores: [...bySong.values()],
  };
}

function shouldUseTasteCache(deps = {}) {
  if (deps.bypassCache === true || deps.forceRefresh === true) return false;
  if (typeof deps.fetch === 'function' && deps.useCache !== true) return false;
  return true;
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
    const hoursNum = Number(hours);
    const cutoff = Number.isFinite(hoursNum) ? Date.now() - hoursNum * 60 * 60 * 1000 : 0;
    const fetchDeps = Number.isFinite(hoursNum) && hoursNum > 0 && !deps.since && !deps.windowHours
      ? { ...deps, since: new Date(cutoff).toISOString() }
      : deps;
    return (await fetchRemoteTasteEvents(id, fetchDeps))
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
// returns everything the engine needs, using a bounded per-user TTL cache.
async function getRecommendationTasteData(userId, { hours = 24, windowHours = null, since = null } = {}, deps = {}) {
  const id = String(userId || 'anonymous');
  if (!shouldUseRemote(id, deps)) {
    return {
      profile: { ...getTasteProfile(id), user_id: id },
      recentEvents: getRecentEvents(id, hours),
      userSongScores: getUserSongScores(id),
    };
  }

  const effectiveWindowHours = windowHours ?? deps.windowHours ?? null;
  const effectiveSince = since ?? deps.since ?? null;
  const effectiveLimit = firstFinite(deps.limit, deps.eventLimit) || null;
  const cacheEnabled = shouldUseTasteCache(deps);
  const cacheKey = cacheEnabled
    ? tasteCacheKey(id, {
        hours,
        windowHours: effectiveWindowHours,
        since: effectiveSince,
        limit: effectiveLimit,
      })
    : null;

  if (cacheEnabled) {
    const cached = getCachedTaste(cacheKey);
    if (cached) return cached;
  }

  try {
    const fetchDeps = (effectiveWindowHours !== null || effectiveSince !== null)
      ? { ...deps, windowHours: effectiveWindowHours, since: effectiveSince }
      : deps;
    const events = await fetchRemoteTasteEvents(id, fetchDeps);
    const cutoff = Date.now() - Number(hours) * 60 * 60 * 1000;
    const snapshot = buildTasteSnapshotFromEvents(id, events, cutoff);
    if (cacheEnabled) {
      const ttlMs = firstFinite(deps.cacheTtlMs, deps.ttlMs) ?? TASTE_CACHE_TTL_MS;
      setCachedTaste(cacheKey, id, snapshot, ttlMs);
    }
    return snapshot;
  } catch {
    return {
      profile: { ...getTasteProfile(id), user_id: id },
      recentEvents: getRecentEvents(id, hours),
      userSongScores: getUserSongScores(id),
    };
  }
}

module.exports = {
  HISTORY_SELECT,
  INTERACTION_SELECT,
  TRACK_SELECT,
  TASTE_CACHE_TTL_MS,
  MAX_TASTE_CACHE_ENTRIES,
  upsertSong,
  recordEvent,
  rebuildUserTasteProfile,
  getTasteProfile,
  getRecentEvents,
  getUserSongScores,
  getLocalCandidates,
  load,
  clearStoreCache,
  invalidateUserTasteCache,
  clearTasteCache,
  isRemoteTasteEnabled,
  shouldUseRemote,
  fetchRemoteTasteEvents,
  hydrateUserEvents,
  getTasteProfileForUser,
  getRecentEventsForUser,
  getUserSongScoresForUser,
  getRecommendationTasteData,
  buildTasteSnapshotFromEvents,
  deriveSongScores,
};
