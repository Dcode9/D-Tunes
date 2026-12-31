'use strict';

const { getRecommendations, PLAYLIST_TYPES } = require('./recommendationEngine');
const { deduplicateSongs, cleanTitle, getTitleRoot, getArtistTokens } = require('./deduplication');
const saavn = require('./saavnClient');
const store = require('./jsonStore');
const { callAIWithMeta } = require('./aiClient');
const { generateLegacyDailyMixes } = require('./legacyDailyMixes');
const {
  DEFAULT_CURATION_BUDGET_MS,
  DEFAULT_MIXES_BUDGET_MS,
  AI_STAGE_MAX_MS,
  BACKFILL_RESERVE_MS,
  HYDRATION_RESERVE_MS,
  createRequestDeadline,
  raceWithSignal,
} = require('./requestDeadline');
const {
  SYSTEM_PROMPT: AUTOPLAY_SYSTEM_PROMPT,
  buildPrompt: buildAutoplayPrompt,
  promptExclusions: autoplayPromptExclusions,
  isPlayable,
  hydrateSongs: hydrateAutoplaySongs,
} = require('./legacyAutoplay');
const {
  DEFAULT_CANDIDATE_LIMIT,
  isPlayableTrack,
  hydrateTrackPairs,
} = require('./aiTrackHydrator');
const {
  cleanId,
  songTitle,
  songArtist,
  applyExclusions,
  withDualAliases,
  isFestiveText,
  normalizeText,
} = require('./recommendationHelpers');
const {
  validateAutoplayBody,
  validateRecommendationsBody,
  validateMixesBody,
  validateVibeMixBody,
  validateFeedbackBody,
} = require('./apiSecurity');
const {
  consumeCurationRateLimit,
  resetCurationRateLimits,
} = require('./curationRateLimit');
const { resolveLanguage: resolveNewYearCurated } = require('./newYearCurated');

const MIX_KEYS = ['daily-mix-1', 'daily-mix-2', 'discover-weekly', 'chill-vibes', 'mood', 'your-mix'];
const MIX_META = {
  'daily-mix-1': { categoryTitle: 'Daily Mix 1', title: 'Daily Mix 1', description: 'Familiar favourites and fresh finds built around your taste.', styleIndex: 0 },
  'daily-mix-2': { categoryTitle: 'Daily Mix 2', title: 'Daily Mix 2', description: 'A second daily rotation of the artists and moods you return to.', styleIndex: 1 },
  'discover-weekly': { categoryTitle: 'Discover Weekly', title: 'Discover Weekly', description: 'New artists and deep cuts worth adding to your rotation.', styleIndex: 2 },
  'chill-vibes': { categoryTitle: 'Chill Vibes', title: 'Chill Vibes', description: 'Soft textures, unhurried rhythms, and easy listening.', styleIndex: 3 },
  mood: { categoryTitle: 'Mood Mix', title: 'Mood Mix', description: 'A flexible mix shaped by your listening mood.', styleIndex: 4 },
  'your-mix': { categoryTitle: 'Your Mix', title: 'Your Mix', description: 'A personal blend built from your listening history and favourite artists.', styleIndex: 5 },
};

// The default /api/music/mixes response keeps its five established mixes.
// "your-mix" is curated on request so Android gets a real server-backed mix
// without changing the existing payload for older clients.
const DEFAULT_MIX_KEYS = MIX_KEYS.filter((key) => key !== 'your-mix');

const MAX_MIX_FEEDBACK_TEXT = 512;
const MIX_FEEDBACK_READ_LIMIT = 50;
const RESPONSE_CACHE_TTL_MS = 90 * 1000;
const MAX_RESPONSE_CACHE_ENTRIES = 200;
const VIBE_MIX_CACHE_TTL_MS = 60 * 1000;
const MAX_VIBE_MIX_CACHE_ENTRIES = 64;
const DEFAULT_CONCURRENCY = 6;
const VIBE_MIX_AI_TIMEOUT_MS = 4500;
const AUTOPLAY_AI_TIMEOUT_MS = 4500;
const ROUTE_AI_RETRIES = 0;

const responseCache = new Map();
const vibeMixCache = new Map();

const MIX_KEYWORD_STOPWORDS = new Set([
  'mix', 'mixes', 'daily', 'weekly', 'discover', 'discovery', 'your', 'the',
  'and', 'for', 'with', 'from', 'this', 'that', 'these', 'those', 'song',
  'songs', 'music', 'track', 'tracks', 'too', 'much', 'more', 'less',
  'very', 'not', 'but', 'was', 'were', 'have', 'has', 'had', 'they',
  'them', 'then', 'than', 'just', 'some', 'any', 'all', 'can', 'could',
  'should', 'would', 'about', 'after', 'before', 'when', 'what', 'who',
  'why', 'how', 'its', 'like', 'really', 'kind', 'sort', 'lot', 'lots',
  'need', 'want', 'make', 'makes', 'made', 'bad', 'good', 'okay', 'bit',
  'little', 'dont', 'does', 'doesn', 'did', 'didn', 'isn', 'aren', 'wasn',
]);

function bindSaavnDeadline(saavnClient, { signal = null, deadlineMs = null } = {}) {
  if (!saavnClient || (!signal && !Number.isFinite(deadlineMs))) return saavnClient;
  const fetchOpts = { signal: signal || null, deadlineMs: Number.isFinite(deadlineMs) ? deadlineMs : null };
  const isAborted = () => Boolean(signal && signal.aborted);
  return {
    ...saavnClient,
    searchSongs: typeof saavnClient.searchSongs === 'function'
      ? (query, limit, opts) => (isAborted() ? Promise.resolve([]) : saavnClient.searchSongs(query, limit, { ...fetchOpts, ...(opts || {}) }))
      : undefined,
    getSong: typeof saavnClient.getSong === 'function'
      ? (id, opts) => (isAborted() ? Promise.resolve(null) : saavnClient.getSong(id, { ...fetchOpts, ...(opts || {}) }))
      : undefined,
    getSongSuggestions: typeof saavnClient.getSongSuggestions === 'function'
      ? (id, limit, opts) => (isAborted() ? Promise.resolve([]) : saavnClient.getSongSuggestions(id, limit, { ...fetchOpts, ...(opts || {}) }))
      : undefined,
    getArtistTopSongs: typeof saavnClient.getArtistTopSongs === 'function'
      ? (artist, limit, opts) => (isAborted() ? Promise.resolve([]) : saavnClient.getArtistTopSongs(artist, limit, { ...fetchOpts, ...(opts || {}) }))
      : undefined,
    getTrending: typeof saavnClient.getTrending === 'function'
      ? (limit, opts) => (isAborted() ? Promise.resolve([]) : saavnClient.getTrending(limit, { ...fetchOpts, ...(opts || {}) }))
      : undefined,
  };
}

async function runBounded(items, concurrency, fn, { signal = null, deadlineMs = null, reserveMs = 0, meta = null } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || DEFAULT_CONCURRENCY, list.length));
  const results = new Array(list.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < list.length) {
      if (signal && signal.aborted) {
        if (meta) meta.aborted = true;
        break;
      }
      if (Number.isFinite(deadlineMs) && Date.now() >= deadlineMs - reserveMs) {
        if (meta) meta.truncatedByDeadline = true;
        break;
      }
      const current = nextIndex++;
      try {
        results[current] = await fn(list[current], current);
      } catch {
        results[current] = undefined;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

function hasCustomDeps(deps = {}) {
  if (!deps || typeof deps !== 'object') return false;
  return Boolean(
    deps.saavn ||
    deps.callAI ||
    deps.callAIWithMeta ||
    deps.getRecommendations ||
    deps.store ||
    deps.getMixFeedback ||
    deps.loadMixFeedback ||
    deps.listMixFeedback ||
    deps.getMixFeedbackForUser ||
    deps.persistMixFeedback ||
    deps.recordMixFeedback ||
    deps.saveMixFeedback ||
    deps.mixFeedbackStore ||
    deps.mixFeedbackPersistence
  );
}

function isDegradedResponse(value) {
  if (!value || typeof value !== 'object') return false;
  return value.degraded === true || value.source === 'fallback';
}

async function invokeAIWithMeta(prompt, systemPrompt, deps = {}, options = {}) {
  if (typeof deps.callAIWithMeta === 'function') {
    const res = await deps.callAIWithMeta(prompt, systemPrompt, options).catch(() => null);
    if (res && typeof res === 'object') return res;
    return { data: null, ok: false, reason: 'ai_error' };
  }
  if (typeof deps.callAI === 'function') {
    try {
      const data = await deps.callAI(prompt, systemPrompt, options);
      return { data, ok: Boolean(data), reason: data ? null : 'empty_response' };
    } catch (_) {
      return { data: null, ok: false, reason: 'ai_error' };
    }
  }
  return callAIWithMeta(prompt, systemPrompt, options);
}

function getCachedResponse(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  responseCache.delete(key);
  responseCache.set(key, entry);
  return entry.value;
}

function setCachedResponse(key, userId, value) {
  if (isDegradedResponse(value)) return;
  if (responseCache.has(key)) {
    responseCache.delete(key);
  } else if (responseCache.size >= MAX_RESPONSE_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) responseCache.delete(oldestKey);
  }
  responseCache.set(key, {
    userId: String(userId || 'anonymous'),
    value,
    expiresAt: Date.now() + RESPONSE_CACHE_TTL_MS,
  });
}

function invalidateUserResponseCache(userId) {
  const target = String(userId || 'anonymous');
  for (const [key, entry] of responseCache.entries()) {
    if (entry.userId === target) responseCache.delete(key);
  }
  for (const [key, entry] of vibeMixCache.entries()) {
    if (entry.userId === target) vibeMixCache.delete(key);
  }
}

function clearResponseCache() {
  responseCache.clear();
  vibeMixCache.clear();
}

function getCachedVibeMix(key) {
  const entry = vibeMixCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    vibeMixCache.delete(key);
    return null;
  }
  vibeMixCache.delete(key);
  vibeMixCache.set(key, entry);
  return entry.value;
}

function setCachedVibeMix(key, userId, value) {
  if (isDegradedResponse(value)) return;
  if (vibeMixCache.has(key)) {
    vibeMixCache.delete(key);
  } else if (vibeMixCache.size >= MAX_VIBE_MIX_CACHE_ENTRIES) {
    const oldestKey = vibeMixCache.keys().next().value;
    if (oldestKey !== undefined) vibeMixCache.delete(oldestKey);
  }
  vibeMixCache.set(key, {
    userId: String(userId || 'anonymous'),
    value,
    expiresAt: Date.now() + VIBE_MIX_CACHE_TTL_MS,
  });
}

function shouldApplyCurationRateLimit(deps = {}) {
  if (deps && deps.skipRateLimit === true) return false;
  if (deps && typeof deps.callerKey === 'string' && deps.callerKey.trim()) return true;
  return !hasCustomDeps(deps);
}

function checkCurationRateLimit(deps = {}, userId = 'anonymous', forceRefresh = false) {
  if (!shouldApplyCurationRateLimit(deps)) {
    return { allowed: true, retryAfterSeconds: 0, reason: null };
  }
  const callerKey = (deps && typeof deps.callerKey === 'string' && deps.callerKey.trim())
    ? deps.callerKey
    : `user:${userId || 'anonymous'}`;
  return consumeCurationRateLimit(callerKey, {
    forceRefresh,
    now: typeof deps.now === 'function' ? deps.now() : undefined,
    maxRequests: deps.rateLimitMax,
    windowMs: deps.rateLimitWindowMs,
    forceRefreshMax: deps.forceRefreshMax,
    forceRefreshWindowMs: deps.forceRefreshWindowMs,
  });
}

function responseCacheKey(route, payload) {
  return `${route}:${JSON.stringify(payload)}`;
}

function topKeys(map = {}, count = 3) {
  return Object.entries(map).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, count).map(([key]) => key).filter(Boolean);
}

function safeFeedbackText(value, max = MAX_MIX_FEEDBACK_TEXT) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function firstCallable(candidates = []) {
  for (const candidate of candidates) {
    if (candidate && typeof candidate.fn === 'function') return candidate;
  }
  return null;
}

function mixFeedbackStoreMethods(deps = {}) {
  const storeMod = deps.store || store;
  const nested = deps.mixFeedbackStore || deps.mixFeedbackPersistence || null;
  const bind = (fn, thisArg) => (typeof fn === 'function' ? { fn, thisArg } : null);
  return {
    read: firstCallable([
      bind(deps.getMixFeedback, deps),
      bind(deps.loadMixFeedback, deps),
      bind(deps.listMixFeedback, deps),
      bind(deps.getMixFeedbackForUser, deps),
      bind(storeMod.getMixFeedback, storeMod),
      bind(storeMod.getMixFeedbackForUser, storeMod),
      bind(storeMod.listMixFeedback, storeMod),
      bind(storeMod.loadMixFeedback, storeMod),
      bind(nested && nested.get, nested),
      bind(nested && nested.list, nested),
      bind(nested && nested.load, nested),
      bind(nested && nested.all, nested),
    ]),
    write: firstCallable([
      bind(deps.persistMixFeedback, deps),
      bind(deps.recordMixFeedback, deps),
      bind(deps.saveMixFeedback, deps),
      bind(storeMod.recordMixFeedback, storeMod),
      bind(storeMod.persistMixFeedback, storeMod),
      bind(storeMod.saveMixFeedback, storeMod),
      bind(storeMod.insertMixFeedback, storeMod),
      bind(nested && nested.record, nested),
      bind(nested && nested.persist, nested),
      bind(nested && nested.save, nested),
      bind(nested && nested.insert, nested),
      bind(nested && nested.add, nested),
    ]),
  };
}

function normalizeMixFeedbackRow(row = {}) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const mixKey = safeFeedbackText(row.mix_key || row.mixKey, 64).toLowerCase();
  if (!mixKey) return null;
  const likedValue = row.is_liked !== undefined ? row.is_liked : row.isLiked;
  const isLiked = likedValue === false || likedValue === 'false'
    ? false
    : likedValue === true || likedValue === 'true'
      ? true
      : null;
  return {
    mixKey,
    mixTitle: safeFeedbackText(row.mix_title || row.mixTitle, 256),
    isLiked,
    reason: safeFeedbackText(row.reason),
    customFeedback: safeFeedbackText(row.custom_feedback || row.customFeedback),
    createdAt: row.created_at || row.createdAt || null,
  };
}

function feedbackTimestamp(row = {}) {
  const value = row.created_at || row.createdAt;
  const time = value ? new Date(value).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
}

function mixFeedbackKeywords(values = []) {
  const keywords = new Set();
  for (const value of values) {
    const text = safeFeedbackText(value).toLowerCase();
    for (const token of text.split(/[^a-z0-9]+/)) {
      if (token.length < 3 || token.length > 32) continue;
      if (MIX_KEYWORD_STOPWORDS.has(token)) continue;
      keywords.add(token);
    }
  }
  return [...keywords];
}

async function readMixFeedbackRows(userId, deps = {}) {
  if (!userId) return [];
  const { read } = mixFeedbackStoreMethods(deps);
  if (!read) return [];
  try {
    const result = await read.fn.call(read.thisArg, userId, { limit: MIX_FEEDBACK_READ_LIMIT }, deps);
    if (Array.isArray(result)) return result;
    if (result && Array.isArray(result.rows)) return result.rows;
    if (result && Array.isArray(result.feedback)) return result.feedback;
    return [];
  } catch {
    return [];
  }
}

/**
 * Reads a user's mix feedback and converts disliked mixes into prompt hints and
 * avoided title keywords. Never throws: feedback lookups are best-effort and
 * the recommendation path must still work when no feedback store is wired.
 */
async function getMixFeedbackExclusions(userId, deps = {}) {
  const rows = await readMixFeedbackRows(userId, deps);
  const latest = new Map();
  const sorted = rows.slice().sort((a, b) => feedbackTimestamp(b) - feedbackTimestamp(a));
  for (const row of sorted) {
    const entry = normalizeMixFeedbackRow(row);
    if (!entry || latest.has(entry.mixKey)) continue;
    latest.set(entry.mixKey, entry);
  }

  const disliked = [...latest.values()].filter((entry) => entry.isLiked === false);
  const reasons = [];
  const hints = [];
  for (const entry of disliked) {
    const detail = entry.reason || entry.customFeedback;
    if (detail) reasons.push(detail);
    hints.push(detail ? `${entry.mixKey} (${detail})` : entry.mixKey);
  }
  const uniqueReasons = [...new Set(reasons)];
  const keywords = mixFeedbackKeywords([
    ...disliked.map((entry) => entry.mixKey.replace(/-/g, ' ')),
    ...uniqueReasons,
  ]);

  const dislikedMixKeys = disliked.map((entry) => entry.mixKey);
  return {
    dislikedMixKeys,
    excludedMixKeys: dislikedMixKeys,
    reasons: uniqueReasons,
    keywords,
    avoidedKeywords: keywords,
    negativeTitles: keywords,
    hints: hints.slice(),
    promptHints: hints.join('; '),
  };
}

async function persistMixFeedback(record, deps = {}) {
  const { write } = mixFeedbackStoreMethods(deps);
  if (!write) return false;
  try {
    await write.fn.call(write.thisArg, record, deps);
    return true;
  } catch {
    return false;
  }
}

function toMixFeedbackRecord(input, body = {}) {
  if (!input.mixKey) return null;
  const customFeedback = safeFeedbackText(body.customFeedback);
  const hasRating = typeof input.isLiked === 'boolean' || Boolean(input.reason);
  if (!hasRating && !customFeedback) return null;
  const record = {
    userId: input.userId,
    mixKey: input.mixKey,
    mixTitle: safeFeedbackText(body.mixTitle, 256) || input.mixKey,
    isLiked: typeof input.isLiked === 'boolean' ? input.isLiked : null,
    reason: input.reason,
    customFeedback: customFeedback || null,
    createdAt: new Date().toISOString(),
  };
  // Non-enumerable column aliases keep PostgREST-shaped adapters working
  // without changing the canonical camelCase record or Object.keys() output.
  for (const [alias, value] of Object.entries({
    user_id: record.userId,
    mix_key: record.mixKey,
    mix_title: record.mixTitle,
    is_liked: record.isLiked,
    custom_feedback: record.customFeedback,
    created_at: record.createdAt,
  })) {
    Object.defineProperty(record, alias, { value, enumerable: false });
  }
  return record;
}

function requestedMixKeys(body = {}, deps = {}) {
  const rawType = body && typeof body === 'object' && !Array.isArray(body)
    ? (body.type || body.mixType)
    : '';
  const requested = safeFeedbackText(rawType, 40).toLowerCase() || safeFeedbackText(deps.type, 40).toLowerCase();
  return requested === 'your-mix' ? ['your-mix'] : DEFAULT_MIX_KEYS;
}

async function externalCandidates({ playlistType, profile, options, limit }, saavnClient = saavn) {
  const artists = topKeys(profile.artist_scores_json, 3);
  const languages = topKeys(profile.language_scores_json, 2);

  const seedBranch = async () => {
    if (!options.seedSongId) return [];
    const [suggestionsRes, seedRes] = await Promise.allSettled([
      saavnClient.getSongSuggestions(options.seedSongId, limit),
      saavnClient.getSong(options.seedSongId),
    ]);
    const seedSongs = [];
    if (suggestionsRes.status === 'fulfilled' && Array.isArray(suggestionsRes.value)) {
      seedSongs.push(...suggestionsRes.value);
    }
    const seed = seedRes.status === 'fulfilled' ? seedRes.value : null;
    if (seed) {
      options.seedSong = seed;
      const followUps = [];
      if (seed.primary_artists) {
        const primary = String(seed.primary_artists).split(',')[0].trim();
        if (primary) {
          followUps.push(saavnClient.getArtistTopSongs(primary, Math.ceil(limit / 2)).catch(() => []));
        }
      }
      followUps.push(saavnClient.searchSongs(`${seed.primary_artists} ${seed.title}`, limit).catch(() => []));
      if (seed.album) {
        followUps.push(saavnClient.searchSongs(`${seed.album} ${seed.primary_artists}`, limit).catch(() => []));
      }
      const followUpResults = await Promise.allSettled(followUps);
      for (const settled of followUpResults) {
        if (settled.status === 'fulfilled' && Array.isArray(settled.value)) {
          seedSongs.push(...settled.value);
        }
      }
    }
    return seedSongs;
  };

  const primaryTasks = [];
  const fallbackTasks = [];
  const effectiveLang = options.language || languages[0] || '';

  if (options.seedArtist) {
    primaryTasks.push(() => saavnClient.getArtistTopSongs(options.seedArtist, limit).catch(() => []));
    primaryTasks.push(() => saavnClient.searchSongs(`${options.seedArtist} top songs`, limit).catch(() => []));
  }

  if (playlistType === PLAYLIST_TYPES.LATE_NIGHT || playlistType === PLAYLIST_TYPES.CHILL_VIBES) {
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang} soft acoustic lofi romantic songs`.trim(), limit).catch(() => []));
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang} midnight chill unplugged melodies`.trim(), limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.DISCOVERY || playlistType === PLAYLIST_TYPES.DISCOVER_WEEKLY) {
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang} new indie trending songs`.trim(), limit).catch(() => []));
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang} fresh breakthrough indie pop 2026`.trim(), limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.DAILY_MIX_1) {
    if (artists[0]) primaryTasks.push(() => saavnClient.getArtistTopSongs(artists[0], limit).catch(() => []));
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang} top hits`.trim(), limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.DAILY_MIX_2) {
    if (artists[1] || artists[0]) primaryTasks.push(() => saavnClient.getArtistTopSongs(artists[1] || artists[0], limit).catch(() => []));
    primaryTasks.push(() => saavnClient.searchSongs(`${languages[1] || effectiveLang} viral songs`.trim(), limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.RELEASE_RADAR) {
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang} new releases 2026`.trim(), limit).catch(() => []));
    primaryTasks.push(() => saavnClient.searchSongs('latest new songs 2026', limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.RECENTLY_OBSESSED) {
    for (const artist of artists.slice(0, 2)) {
      primaryTasks.push(() => saavnClient.getArtistTopSongs(artist, limit).catch(() => []));
    }
  } else if (playlistType === PLAYLIST_TYPES.LANGUAGE_MIX) {
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang || 'hindi'} top hits 2026`.trim(), limit).catch(() => []));
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang || 'hindi'} chartbusters`.trim(), limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.MOOD) {
    primaryTasks.push(() => saavnClient.searchSongs(`${effectiveLang} mood booster feel good songs`.trim(), limit).catch(() => []));
  }

  if (options.language) {
    const langTask = () => saavnClient.searchSongs(`top ${options.language} hits 2026`, limit).catch(() => []);
    if (primaryTasks.length === 0 && !options.seedSongId) {
      primaryTasks.push(langTask);
    } else {
      fallbackTasks.push(langTask);
    }
  }

  for (const artist of artists) {
    fallbackTasks.push(() => saavnClient.getArtistTopSongs(artist, Math.ceil(limit / 2)).catch(() => []));
  }
  for (const language of languages) {
    fallbackTasks.push(() => saavnClient.searchSongs(`${language} top hits`, Math.ceil(limit / 2)).catch(() => []));
  }

  fallbackTasks.push(() => saavnClient.getTrending(limit).catch(() => []));

  const budgetOpts = {
    signal: options.signal || null,
    deadlineMs: options.deadlineMs ?? null,
  };

  const [seedSongs, primaryBatches] = await Promise.all([
    seedBranch(),
    runBounded(primaryTasks, 6, (task) => task(), budgetOpts),
  ]);

  const primaryCandidates = [...seedSongs];
  for (const batch of primaryBatches) {
    if (Array.isArray(batch)) primaryCandidates.push(...batch);
  }

  const dedupedPrimary = deduplicateSongs(primaryCandidates, { deprioritizeCompilations: true });
  const usablePrimary = applyExclusions(dedupedPrimary, options);
  const requiredPrimary = Math.max(1, Math.min(limit, Number(options.targetLimit) || Math.ceil(limit / 3) || 20));

  if (usablePrimary.length >= requiredPrimary) {
    return dedupedPrimary;
  }

  const fallbackBatches = await runBounded(fallbackTasks, 6, (task) => task(), budgetOpts);
  const candidates = [...dedupedPrimary];
  for (const batch of fallbackBatches) {
    if (Array.isArray(batch)) candidates.push(...batch);
  }

  return deduplicateSongs(candidates, { deprioritizeCompilations: true });
}

async function recommendationDeps(options = {}, {
  storeMod = store,
  saavnClient = saavn,
  userId = null,
  accessToken = null,
  signal = null,
  deadlineMs = null,
} = {}) {
  const effectiveSaavn = bindSaavnDeadline(saavnClient, { signal, deadlineMs });
  let remote = null;
  if (userId && typeof storeMod.getRecommendationTasteData === 'function' && !(signal && signal.aborted)) {
    remote = await storeMod.getRecommendationTasteData(userId, { hours: 24 }, { accessToken }).catch(() => null);
  }
  const useRemote = Boolean(remote && remote.profile);
  return {
    getTasteProfile: useRemote
      ? () => Promise.resolve(remote.profile)
      : (id) => (typeof storeMod.getTasteProfile === 'function'
        ? Promise.resolve().then(() => storeMod.getTasteProfile(id)).catch(() => null)
        : Promise.resolve(null)),
    getRecentEvents: useRemote
      ? () => Promise.resolve(remote.recentEvents || [])
      : (id, hours) => (typeof storeMod.getRecentEvents === 'function'
        ? Promise.resolve().then(() => storeMod.getRecentEvents(id, hours)).catch(() => [])
        : Promise.resolve([])),
    getUserSongScores: useRemote
      ? () => Promise.resolve(remote.userSongScores || [])
      : (id) => (typeof storeMod.getUserSongScores === 'function'
        ? Promise.resolve().then(() => storeMod.getUserSongScores(id)).catch(() => [])
        : Promise.resolve([])),
    getLocalCandidates: typeof storeMod.getLocalCandidates === 'function'
      ? storeMod.getLocalCandidates
      : undefined,
    fetchExternalCandidates: (ctx) => externalCandidates(
      { ...ctx, options: { ...ctx.options, ...options, signal, deadlineMs } },
      effectiveSaavn
    ),
    tasteProfile: useRemote ? remote.profile : null,
  };
}

function exclusionOptions(input = {}) {
  return {
    ids: [
      ...(input.excludedSongIds || []),
      ...(input.dislikedSongIds || []),
      ...(input.currentQueueIds || []),
    ],
    negativeTitles: input.negativeTitles || [],
    currentQueueIds: input.currentQueueIds || [],
    dislikedSongIds: input.dislikedSongIds || [],
    sessionHistory: input.sessionHistory || [],
  };
}

function uniqueSongs(songs, options, limit) {
  const excluded = applyExclusions(songs, options);
  const keywords = (Array.isArray(options.avoidedKeywords) ? options.avoidedKeywords : [])
    .map((keyword) => normalizeText(keyword))
    .filter(Boolean);
  const filtered = keywords.length
    ? excluded.filter((song) => {
        const words = new Set(normalizeText(`${songTitle(song)} ${song?.album || ''} ${song?.language || ''}`).split(' '));
        return !keywords.some((keyword) => words.has(keyword));
      })
    : excluded;
  return deduplicateSongs(filtered, { deprioritizeCompilations: true }).slice(0, limit);
}

function toPairs(parsed, key = 'songs') {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed[key])) return [];
  return parsed[key].filter((pair) => pair && typeof pair === 'object' && (pair.title || pair.name));
}

async function hydratePairs(pairs, saavnClient, perPair = DEFAULT_CANDIDATE_LIMIT, budgetOpts = {}) {
  return hydrateTrackPairs(pairs, saavnClient, {
    candidateLimit: perPair,
    concurrency: DEFAULT_CONCURRENCY,
    ...budgetOpts,
  });
}

async function backfill(songs, options, limit, saavnClient, extraQueries = [], budgetOpts = {}) {
  if (songs.length >= limit) return songs;
  const tasks = [
    () => saavnClient.getTrending(limit * 2).catch(() => []),
    ...extraQueries.map((query) => () => saavnClient.searchSongs(query, limit * 2).catch(() => [])),
  ];
  const batches = await runBounded(tasks, 6, (task) => task(), budgetOpts);
  const pool = [];
  for (const batch of batches) {
    if (Array.isArray(batch)) pool.push(...batch);
  }
  return uniqueSongs([...songs, ...pool], options, limit);
}

async function buildAutoplay(body = {}, deps = {}) {
  const { ok, value: input } = validateAutoplayBody(body);
  if (!ok) return { songs: [] };

  const deadline = createRequestDeadline({
    signal: deps.signal || null,
    deadlineMs: deps.deadlineMs ?? null,
    budgetMs: deps.budgetMs || DEFAULT_CURATION_BUDGET_MS,
  });
  if (deadline.isAborted()) {
    return { songs: [], degraded: true, degradationReason: 'aborted' };
  }

  const forceRefresh = Boolean(body && body.forceRefresh);
  const cacheable = !hasCustomDeps(deps);
  const cacheKey = cacheable ? responseCacheKey('autoplay', input) : null;
  if (cacheable && !forceRefresh) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }

  const rateLimit = checkCurationRateLimit(deps, input.userId, forceRefresh);
  if (!rateLimit.allowed) {
    return {
      songs: [],
      source: 'fallback',
      degraded: true,
      rateLimited: true,
      retryAfterSeconds: rateLimit.retryAfterSeconds,
      degradationReason: 'rate_limited',
      fallbackReason: 'rate_limited',
    };
  }

  const saavnClient = bindSaavnDeadline(deps.saavn || saavn, {
    signal: deadline.signal,
    deadlineMs: deadline.deadlineMs,
  });
  const engine = deps.getRecommendations || getRecommendations;
  const storeMod = deps.store || store;
  const limit = input.limit;
  const userId = input.userId;
  const language = input.language || null;
  const seedSongId = cleanId(input.seedSongId);

  const hasSeedMeta = Boolean(
    typeof input.seedTitle === 'string' && input.seedTitle.trim() &&
    typeof input.seedArtist === 'string' && input.seedArtist.trim()
  );
  const seed = seedSongId && !hasSeedMeta && typeof saavnClient.getSong === 'function'
    ? await saavnClient.getSong(seedSongId).catch(() => null)
    : null;
  if (deadline.isAborted()) {
    return { songs: [], degraded: true, degradationReason: 'aborted' };
  }
  const seedTitle = input.seedTitle || (seed ? songTitle(seed) : '') || 'Starboy';
  const seedArtist = input.seedArtist || (seed ? songArtist(seed) : '') || 'The Weeknd';
  const effectiveSeedArtist = input.seedArtist || (seed ? songArtist(seed) : '') || undefined;

  const [mixFeedback, engineDeps] = await Promise.all([
    getMixFeedbackExclusions(userId, { ...deps, store: storeMod }),
    recommendationDeps(
      {
        seedSongId: seedSongId || undefined,
        seedArtist: effectiveSeedArtist,
        seedSong: seed || undefined,
        language,
      },
      {
        storeMod,
        saavnClient,
        userId,
        accessToken: deps.accessToken || null,
        signal: deadline.signal,
        deadlineMs: deadline.deadlineMs,
      }
    ),
  ]);

  if (deadline.isAborted()) {
    return { songs: [], degraded: true, degradationReason: 'aborted' };
  }

  const tasteProfile = engineDeps.tasteProfile
    || (userId && typeof engineDeps.getTasteProfile === 'function'
      ? await Promise.resolve().then(() => engineDeps.getTasteProfile(userId)).catch(() => null)
      : null);

  const topArtists = tasteProfile
    ? topKeys(tasteProfile.artist_scores_json || tasteProfile.artistScores, 3)
    : [];
  const topLanguages = tasteProfile
    ? topKeys(tasteProfile.language_scores_json || tasteProfile.languageScores, 2)
    : [];

  const baseExclusions = exclusionOptions(input);
  const options = {
    ...baseExclusions,
    ids: seedSongId ? [seedSongId, ...baseExclusions.ids] : baseExclusions.ids,
    avoidedKeywords: mixFeedback.keywords,
  };

  const prompt = buildAutoplayPrompt(seedTitle, seedArtist, limit, autoplayPromptExclusions(input), {
    language,
    topArtists,
    topLanguages,
    sessionHistory: input.sessionHistory,
    mixFeedbackHints: mixFeedback.promptHints,
  });

  const aiStageMax = Math.min(AI_STAGE_MAX_MS, Math.max(250, Math.floor(deadline.remainingMs() * 0.48)));
  const aiStage = deadline.createStageController(aiStageMax);
  let aiResult = null;
  let parsed = null;
  let aiTimedOut = false;
  try {
    if (aiStage.timeoutMs > 0) {
      aiResult = await raceWithSignal(
        Promise.resolve().then(() => invokeAIWithMeta(prompt, AUTOPLAY_SYSTEM_PROMPT, deps, {
          caller: 'autoplay',
          timeoutMs: Math.min(AUTOPLAY_AI_TIMEOUT_MS, aiStage.timeoutMs),
          retries: ROUTE_AI_RETRIES,
          signal: aiStage.signal,
          deadlineMs: aiStage.deadlineMs,
        })).catch(() => null),
        aiStage.signal,
        null
      );
      parsed = aiResult && aiResult.data ? aiResult.data : null;
      aiTimedOut = aiStage.signal.aborted && !deadline.isAborted();
    } else {
      aiTimedOut = true;
    }
  } finally {
    aiStage.cleanup();
  }

  if (deadline.isAborted()) {
    return { songs: [], source: 'fallback', degraded: true, degradationReason: 'aborted', fallbackReason: 'aborted' };
  }

  const pairs = toPairs(parsed, 'songs');
  let degraded = false;
  let degradationReason = null;
  let songs = [];
  if (pairs.length > 0) {
    const hydrateReserve = Math.min(BACKFILL_RESERVE_MS, Math.floor(deadline.budgetMs * 0.18));
    const hydrateMeta = { truncatedByDeadline: false };
    const hydrated = await hydrateAutoplaySongs(pairs, saavnClient, new Map(), {
      signal: deadline.signal,
      deadlineMs: deadline.deadlineMs,
      reserveMs: hydrateReserve,
      meta: hydrateMeta,
    });
    if (hydrateMeta.truncatedByDeadline) {
      degraded = true;
      degradationReason = degradationReason || 'deadline_budget';
    }
    songs = uniqueSongs(hydrated.filter(isPlayable), options, limit);
  } else {
    degraded = true;
    degradationReason = aiTimedOut ? 'ai_timeout' : 'ai_fallback';
  }
  const aiSongCount = songs.length;

  if (songs.length < limit && !deadline.isAborted()) {
    const ranked = await raceWithSignal(
      Promise.resolve().then(() => engine(
        userId,
        {
          limit: limit * 2,
          playlistType: PLAYLIST_TYPES.SIMILAR,
          seedSongId: seedSongId || undefined,
          seedArtist: effectiveSeedArtist,
          seedSong: seed || undefined,
          language,
          excludedSongIds: input.excludedSongIds,
          dislikedSongIds: input.dislikedSongIds,
          currentQueueIds: input.currentQueueIds,
          sessionHistory: input.sessionHistory,
          negativeTitles: [...input.negativeTitles, ...mixFeedback.keywords],
          avoidedKeywords: mixFeedback.keywords,
          dislikedMixKeys: mixFeedback.dislikedMixKeys,
        },
        engineDeps
      )).catch(() => []),
      deadline.signal,
      []
    );
    const playableRanked = Array.isArray(ranked)
      ? ranked.filter((song) => isPlayable(withDualAliases(song)))
      : [];
    songs = uniqueSongs([...songs, ...playableRanked], options, limit);
  }

  const backfillReserve = songs.length > 0
    ? Math.min(BACKFILL_RESERVE_MS, Math.floor(deadline.budgetMs * 0.12))
    : Math.min(200, Math.floor(deadline.budgetMs * 0.05));
  if (songs.length < limit && !deadline.isExpired(backfillReserve)) {
    const extraQueries = language ? [`top ${language} hits`] : [];
    const filled = await backfill(songs, options, limit, saavnClient, extraQueries, {
      signal: deadline.signal,
      deadlineMs: deadline.deadlineMs,
      reserveMs: 100,
    });
    songs = uniqueSongs(filled.filter((song) => isPlayable(withDualAliases(song))), options, limit);
  } else if (songs.length < limit && !degraded) {
    degraded = true;
    degradationReason = 'deadline_budget';
  }

  const source = aiSongCount === 0
    ? 'fallback'
    : (songs.length > aiSongCount ? 'hybrid' : 'ai');
  const isDegraded = Boolean(degraded || source === 'fallback');
  const result = {
    songs: songs.map(withDualAliases),
    source,
    degraded: isDegraded,
  };
  if (isDegraded) {
    result.degradationReason = degradationReason || (aiTimedOut ? 'ai_timeout' : 'ai_fallback');
    result.fallbackReason = (aiResult && aiResult.reason) || (aiTimedOut ? 'timeout' : (pairs.length > 0 ? 'hydration_empty' : 'empty_response'));
  }
  if (cacheable && !isDegraded && !isDegradedResponse(result) && !deadline.isAborted()) {
    setCachedResponse(cacheKey, userId, result);
  }
  return result;
}

async function buildRecommendations(body = {}, deps = {}) {
  const { ok, value: input } = validateRecommendationsBody(body);
  if (!ok) return { songs: [] };

  const deadline = createRequestDeadline({
    signal: deps.signal || null,
    deadlineMs: deps.deadlineMs ?? null,
    budgetMs: deps.budgetMs || DEFAULT_CURATION_BUDGET_MS,
  });
  if (deadline.isAborted()) {
    return { songs: [], degraded: true, degradationReason: 'aborted' };
  }

  const forceRefresh = Boolean(body && body.forceRefresh);
  const utcDate = new Date().toISOString().slice(0, 10);
  const cacheable = !hasCustomDeps(deps);
  const cacheKey = cacheable ? responseCacheKey('recommendations', { ...input, utcDate }) : null;
  if (cacheable && !forceRefresh) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }

  const saavnClient = bindSaavnDeadline(deps.saavn || saavn, {
    signal: deadline.signal,
    deadlineMs: deadline.deadlineMs,
  });
  const engine = deps.getRecommendations || getRecommendations;
  const storeMod = deps.store || store;
  const limit = input.limit;
  const userId = input.userId;
  const type = input.type || PLAYLIST_TYPES.FOR_YOU;
  const language = input.language || null;
  const seedSongId = cleanId(input.seedSongId) || undefined;
  const seedArtist = input.seedArtist || undefined;
  const mixFeedback = await getMixFeedbackExclusions(userId, { ...deps, store: storeMod });
  const effectiveExclusionInput = type === PLAYLIST_TYPES.RECENTLY_OBSESSED
    ? { ...input, sessionHistory: [] }
    : input;
  const baseExclusions = exclusionOptions(effectiveExclusionInput);
  const options = {
    ...baseExclusions,
    ids: seedSongId ? [seedSongId, ...baseExclusions.ids] : baseExclusions.ids,
    avoidedKeywords: mixFeedback.keywords,
  };
  const engineDeps = await recommendationDeps(
    { language, seedSongId, seedArtist, targetLimit: limit },
    {
      storeMod,
      saavnClient,
      userId,
      accessToken: deps.accessToken || null,
      signal: deadline.signal,
      deadlineMs: deadline.deadlineMs,
    }
  );

  const ranked = await raceWithSignal(
    Promise.resolve().then(() => engine(
      userId,
      {
        limit: limit * 2,
        playlistType: type,
        language,
        seedSongId,
        seedArtist,
        utcDate: (body && (body.utcDate || body.date)) || utcDate,
        excludedSongIds: input.excludedSongIds,
        dislikedSongIds: input.dislikedSongIds,
        currentQueueIds: input.currentQueueIds,
        sessionHistory: effectiveExclusionInput.sessionHistory,
        negativeTitles: [...input.negativeTitles, ...mixFeedback.keywords],
        avoidedKeywords: mixFeedback.keywords,
        dislikedMixKeys: mixFeedback.dislikedMixKeys,
      },
      engineDeps
    )).catch(() => []),
    deadline.signal,
    []
  );

  let degraded = false;
  let degradationReason = null;
  let songs = uniqueSongs(ranked, options, limit);
  const backfillReserve = songs.length > 0
    ? Math.min(BACKFILL_RESERVE_MS, Math.floor(deadline.budgetMs * 0.12))
    : Math.min(200, Math.floor(deadline.budgetMs * 0.05));
  if (songs.length < limit && !deadline.isExpired(backfillReserve)) {
    const extraQueries = [];
    if (seedArtist) extraQueries.push(`${seedArtist} top songs`);
    if (language) extraQueries.push(`top ${language} hits`);
    extraQueries.push('popular hits');
    songs = await backfill(
      songs,
      options,
      limit,
      saavnClient,
      extraQueries,
      { signal: deadline.signal, deadlineMs: deadline.deadlineMs, reserveMs: 100 }
    );
  } else if (songs.length < limit) {
    degraded = true;
    degradationReason = 'deadline_budget';
  }

  const result = { songs: songs.map(withDualAliases) };
  if (degraded) {
    result.degraded = true;
    result.degradationReason = degradationReason;
  }
  if (cacheable && !degraded && !deadline.isAborted()) {
    setCachedResponse(cacheKey, userId, result);
  }
  return result;
}

async function buildMixes(body = {}, deps = {}) {
  const { ok, value: input } = validateMixesBody(body);
  if (!ok) return { mixes: [] };

  const deadline = createRequestDeadline({
    signal: deps.signal || null,
    deadlineMs: deps.deadlineMs ?? null,
    budgetMs: deps.budgetMs || DEFAULT_MIXES_BUDGET_MS,
  });
  if (deadline.isAborted()) {
    return { mixes: [], degraded: true, degradationReason: 'aborted' };
  }

  const requestedKeys = requestedMixKeys(body, deps);
  const forceRefresh = Boolean(body && body.forceRefresh);
  const cacheable = !hasCustomDeps(deps);
  const cacheKey = cacheable ? responseCacheKey('mixes', { input, requestedKeys }) : null;
  if (cacheable && !forceRefresh) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }

  const rateLimit = checkCurationRateLimit(deps, input.userId, forceRefresh);
  if (!rateLimit.allowed) {
    return {
      mixes: [],
      source: 'fallback',
      degraded: true,
      rateLimited: true,
      retryAfterSeconds: rateLimit.retryAfterSeconds,
      degradationReason: 'rate_limited',
      fallbackReason: 'rate_limited',
    };
  }

  // The default Made For You payload is the pre-API curation flow: six
  // five-song AI mixes hydrated with the same strict URL/artwork checks the
  // web client used. "your-mix" keeps the algorithmic engine below.
  if (requestedKeys[0] !== 'your-mix') {
    const result = await generateLegacyDailyMixes(input, {
      ...deps,
      signal: deadline.signal,
      deadlineMs: deadline.deadlineMs,
      budgetMs: deadline.budgetMs,
    });
    if (cacheable && !isDegradedResponse(result) && !result.degraded && !deadline.isAborted()) {
      setCachedResponse(cacheKey, input.userId, result);
    }
    return result;
  }

  const saavnClient = bindSaavnDeadline(deps.saavn || saavn, {
    signal: deadline.signal,
    deadlineMs: deadline.deadlineMs,
  });
  const engine = deps.getRecommendations || getRecommendations;
  const storeMod = deps.store || store;
  const limit = input.limit;
  const userId = input.userId;
  const language = input.language || null;
  const mixFeedback = await getMixFeedbackExclusions(userId, { ...deps, store: storeMod });
  const tasteDislikedTitles = Array.isArray(input.taste?.disliked)
    ? input.taste.disliked.map((song) => song.title).filter(Boolean)
    : [];
  const combinedNegativeTitles = [...new Set([...input.negativeTitles, ...tasteDislikedTitles])];
  const options = {
    ...exclusionOptions({ ...input, negativeTitles: combinedNegativeTitles }),
    avoidedKeywords: mixFeedback.keywords,
  };
  const engineDeps = await recommendationDeps(
    { language },
    {
      storeMod,
      saavnClient,
      userId,
      accessToken: deps.accessToken || null,
      signal: deadline.signal,
      deadlineMs: deadline.deadlineMs,
    }
  );
  if (deadline.isAborted()) {
    return { mixes: [], degraded: true, degradationReason: 'aborted' };
  }
  let serverProfile = engineDeps.tasteProfile || null;
  if (!serverProfile && typeof engineDeps.getTasteProfile === 'function') {
    try {
      serverProfile = await engineDeps.getTasteProfile(userId);
    } catch {
      serverProfile = null;
    }
  }
  const tasteLines = [];
  const serverArtists = topKeys(serverProfile?.artist_scores_json, 6);
  const clientArtists = Array.isArray(input.taste?.artists)
    ? input.taste.artists.slice(0, 6).map((a) => a.name).filter(Boolean)
    : [];
  const mergedArtists = [...new Set([...serverArtists, ...clientArtists])].slice(0, 8);
  if (mergedArtists.length) tasteLines.push(`- Top Artists: ${mergedArtists.join(', ')}`);

  const serverLanguages = topKeys(serverProfile?.language_scores_json, 2);
  const mergedLanguages = language
    ? [language, ...serverLanguages.filter((l) => String(l).toLowerCase() !== String(language).toLowerCase())]
    : serverLanguages;
  if (mergedLanguages.length) tasteLines.push(`- Preferred Languages: ${mergedLanguages.join(', ')}`);

  const likedTracks = Array.isArray(input.taste?.liked)
    ? input.taste.liked.slice(0, 8).map((s) => `"${s.title}" by ${s.artist || 'Artist'}`)
    : [];
  if (likedTracks.length) tasteLines.push(`- Favorite Liked Tracks: ${likedTracks.join(', ')}`);

  if (Array.isArray(input.taste?.history) && input.taste.history.length) {
    const formatted = input.taste.history.slice(0, 12).map((s) => `"${s.title}" by ${s.artist || 'Artist'}`);
    if (formatted.length) tasteLines.push(`- Recent Plays: ${formatted.join(', ')}`);
  }
  const tasteSummary = tasteLines.join('\n');
  const negativeHints = [...new Set([...combinedNegativeTitles, ...mixFeedback.keywords])]
    .filter(Boolean)
    .slice(0, 10)
    .join(', ');
  const dislikedLine = mixFeedback.promptHints
    ? `Disliked mixes to avoid: ${mixFeedback.promptHints}.\n`
    : '';
  const preferredLanguageLine = language
    ? `Preferred language: ${language}. Prioritize songs in ${language} to match the listener's preferred language.\n`
    : '';

  const aiStageMax = Math.min(AI_STAGE_MAX_MS, Math.max(250, Math.floor(deadline.remainingMs() * 0.45)));
  const aiStage = deadline.createStageController(aiStageMax);
  let aiResult = null;
  let parsed = null;
  let aiTimedOut = false;
  try {
    if (aiStage.timeoutMs > 0) {
      aiResult = await raceWithSignal(
        Promise.resolve().then(() => invokeAIWithMeta(
          `Curate exactly ${requestedKeys.length} distinct personalized daily mixes for a listener. Never include festive, Diwali, holiday, or seasonal content.\n` +
          preferredLanguageLine +
          `Strict Exclusions (NEVER recommend): ${negativeHints || 'none'}\n` +
          dislikedLine +
          (tasteSummary ? `Listener taste:\n${tasteSummary}\n` : `Listener taste: unknown\n`) +
          `Return raw JSON: {"playlists":[{"categoryTitle":"Daily Mix 1","title":"Mix Title","description":"Short mood description","styleIndex":0,"songs":[{"title":"Song Name","artist":"Artist Name"}]}]}. Each mix must have BETWEEN 15 AND 25 real popular songs.`,
          'You are an elite music curation director. Output strictly raw JSON, no markdown.',
          deps,
          { caller: 'yourMix', signal: aiStage.signal, deadlineMs: aiStage.deadlineMs }
        )).catch(() => null),
        aiStage.signal,
        null
      );
      parsed = aiResult && aiResult.data ? aiResult.data : null;
      aiTimedOut = aiStage.signal.aborted && !deadline.isAborted();
    } else {
      aiTimedOut = true;
    }
  } finally {
    aiStage.cleanup();
  }

  if (deadline.isAborted()) {
    return { mixes: [], source: 'fallback', degraded: true, degradationReason: 'aborted', fallbackReason: 'aborted' };
  }

  const aiMixes = toPairs(parsed, 'playlists').slice(0, requestedKeys.length).map((entry, index) => ({
    ...entry,
    songs: toPairs({ songs: entry.songs }).slice(0, Math.min(25, limit + 6)),
    index,
  }));

  let degraded = aiMixes.length === 0;
  let degradationReason = degraded ? (aiTimedOut ? 'ai_timeout' : 'ai_fallback') : null;

  const mixes = [];
  let aiSongsTotal = 0;
  let totalSongs = 0;
  for (let index = 0; index < requestedKeys.length; index++) {
    if (deadline.isAborted()) break;
    const key = requestedKeys[index];
    const meta = MIX_META[key];
    const aiMix = aiMixes.find((mix) => index === mix.index);
    let songs = [];

    if (aiMix && aiMix.songs.length) {
      const hydrateMeta = { truncatedByDeadline: false };
      const hydrated = await hydratePairs(aiMix.songs, saavnClient, DEFAULT_CANDIDATE_LIMIT, {
        signal: deadline.signal,
        deadlineMs: deadline.deadlineMs,
        reserveMs: Math.min(HYDRATION_RESERVE_MS, Math.floor(deadline.budgetMs * 0.15)),
        meta: hydrateMeta,
      });
      if (hydrateMeta.truncatedByDeadline) {
        degraded = true;
        degradationReason = degradationReason || 'deadline_budget';
      }
      const filtered = filterNegativeVariants(hydrated, combinedNegativeTitles);
      songs = applyArtistVariety(uniqueSongs(filtered, options, limit * 2), limit, 2);
    }
    aiSongsTotal += songs.length;

    if (songs.length < limit && !deadline.isAborted()) {
      const ranked = await raceWithSignal(
        Promise.resolve().then(() => engine(
          userId,
          {
            limit: limit * 2,
            playlistType: key,
            language,
            negativeTitles: [...new Set([...combinedNegativeTitles, ...mixFeedback.keywords])],
            avoidedKeywords: mixFeedback.keywords,
            dislikedMixKeys: mixFeedback.dislikedMixKeys,
          },
          engineDeps
        )).catch(() => []),
        deadline.signal,
        []
      );
      songs = applyArtistVariety(
        uniqueSongs(filterNegativeVariants([...songs, ...ranked], combinedNegativeTitles), options, limit * 2),
        limit,
        2
      );
    }
    const backfillReserve = songs.length > 0
      ? Math.min(BACKFILL_RESERVE_MS, Math.floor(deadline.budgetMs * 0.12))
      : Math.min(200, Math.floor(deadline.budgetMs * 0.05));
    if (songs.length < limit && !deadline.isExpired(backfillReserve)) {
      songs = await backfill(songs, options, limit, saavnClient, language ? [`top ${language} hits`] : [], {
        signal: deadline.signal,
        deadlineMs: deadline.deadlineMs,
        reserveMs: 100,
      });
    } else if (songs.length < limit) {
      degraded = true;
      degradationReason = degradationReason || 'deadline_budget';
    }
    totalSongs += songs.length;

    const categoryTitle = aiMix?.categoryTitle || meta.categoryTitle;
    const title = aiMix?.title || meta.title;
    const description = aiMix?.description || meta.description;
    const safe = !isFestiveText(`${categoryTitle} ${title} ${description}`);

    mixes.push({
      key,
      categoryTitle: safe ? categoryTitle : meta.categoryTitle,
      title: safe ? title : meta.title,
      description: safe ? description : meta.description,
      styleIndex: Number.isFinite(Number(aiMix?.styleIndex)) ? Number(aiMix.styleIndex) : meta.styleIndex,
      songs: songs.map(withDualAliases),
    });
  }

  const source = aiSongsTotal === 0
    ? 'fallback'
    : (totalSongs > aiSongsTotal ? 'hybrid' : 'ai');
  const isDegraded = Boolean(degraded || source === 'fallback');
  const result = { mixes, source, degraded: isDegraded };
  if (isDegraded) {
    result.degradationReason = degradationReason || (aiTimedOut ? 'ai_timeout' : 'ai_fallback');
    result.fallbackReason = (aiResult && aiResult.reason) || (aiTimedOut ? 'timeout' : (aiMixes.length > 0 ? 'hydration_empty' : 'empty_response'));
  }
  if (cacheable && !isDegraded && !isDegradedResponse(result) && !deadline.isAborted()) {
    setCachedResponse(cacheKey, userId, result);
  }
  return result;
}

function filterNegativeVariants(songs, negativeTitles = []) {
  if (!Array.isArray(songs) || !songs.length) return [];
  const blocked = new Set();
  for (const raw of negativeTitles) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const cleaned = cleanTitle(raw);
    const root = getTitleRoot(raw);
    if (cleaned) blocked.add(cleaned);
    if (root) blocked.add(root);
  }
  if (!blocked.size) return songs;
  return songs.filter((song) => {
    const title = songTitle(song);
    if (!title) return true;
    const cleaned = cleanTitle(title, song?.album || '');
    const root = getTitleRoot(title);
    return (!cleaned || !blocked.has(cleaned)) && (!root || !blocked.has(root));
  });
}

function applyArtistVariety(songs, limit, maxPerArtist = 2) {
  const list = Array.isArray(songs) ? songs : [];
  if (list.length <= limit && maxPerArtist <= 0) return list.slice(0, limit);
  const counts = new Map();
  const picked = [];
  const overflow = [];

  for (const song of list) {
    const primary = getArtistTokens(songArtist(song))[0] || '';
    const count = primary ? (counts.get(primary) || 0) : 0;
    if (!primary || count < maxPerArtist) {
      picked.push(song);
      if (primary) counts.set(primary, count + 1);
      if (picked.length >= limit) break;
    } else {
      overflow.push(song);
    }
  }

  if (picked.length < limit) {
    for (const song of overflow) {
      picked.push(song);
      if (picked.length >= limit) break;
    }
  }
  return picked.slice(0, limit);
}

function buildVibeMixPrompt(input, tasteSummary, negativeHints, dislikedLine) {
  const vibePrompt = input.prompt || 'Feel Good Vibes';
  const preferredLanguage = typeof input.language === 'string' ? input.language.trim() : '';
  const languageBlock = preferredLanguage
    ? `\nPreferred Language: ${preferredLanguage}\n`
    : '';
  const languageRequirement = preferredLanguage
    ? `- Prioritize songs in ${preferredLanguage} to match the listener's preferred language.\n`
    : '';
  const tasteBlock = input.infuseTaste && tasteSummary
    ? `\nListener Taste Profile:\n${tasteSummary}\n`
    : '';
  const exclusionsBlock = `Strict Exclusions (NEVER recommend): ${negativeHints || 'none'}\n${dislikedLine}`;

  if (input.isTimeCapsule) {
    return (
      `Curate a "Musical Time Capsule" playlist for this listener to rediscover forgotten favorites, signature anthems, and deep cuts from their past listening habits.${languageBlock}${tasteBlock}` +
      `${exclusionsBlock}` +
      `Requirements:\n` +
      `- Curate an evocative, nostalgic title (e.g. "Rewind & Resonance", "Nostalgia Capsule", "Forgotten Echoes").\n` +
      `- Write an engaging 1-sentence description.\n` +
      `- Pick a styleIndex between 0 and 6.\n` +
      `- Include 10 to 12 real, popular songs matching their past listening era and favorite artists, blending beloved tracks with nostalgic discoveries.\n` +
      `${languageRequirement}` +
      `- Ensure artist diversity (max 2 tracks per artist).\n` +
      `Return raw JSON: {"title":"string","description":"string","styleIndex":0,"songs":[{"title":"Song Name","artist":"Artist Name"}]}`
    );
  }

  return (
    `Curate a "Vibe Mix" playlist tailored to this mood / request: "${vibePrompt}".${languageBlock}${tasteBlock}` +
    `${exclusionsBlock}` +
    `Requirements:\n` +
    `- Curate a human, aesthetic playlist title fitting the vibe (e.g. "Velvet Midnight", "Golden Hour Drift", "Sunday Morning Brew").\n` +
    `- Write an evocative 1-sentence description.\n` +
    `- Pick a styleIndex between 0 and 6.\n` +
    `- Include 10 to 12 real, popular songs matching this exact mood and acoustic feel${input.infuseTaste ? ' while aligning with the listener taste profile' : ''}.\n` +
    `${languageRequirement}` +
    `- Ensure artist variety (no duplicate artists).\n` +
    `Return raw JSON: {"title":"string","description":"string","styleIndex":0,"songs":[{"title":"Song Name","artist":"Artist Name"}]}`
  );
}

async function buildVibeMix(body = {}, deps = {}) {
  const { ok, value: input } = validateVibeMixBody(body);
  if (!ok) {
    return {
      title: 'Vibe Mix',
      description: 'Curated for your moment.',
      styleIndex: 0,
      songs: [],
    };
  }

  const deadline = createRequestDeadline({
    signal: deps.signal || null,
    deadlineMs: deps.deadlineMs ?? null,
    budgetMs: deps.budgetMs || DEFAULT_CURATION_BUDGET_MS,
  });
  if (deadline.isAborted()) {
    return {
      title: input.isTimeCapsule ? 'Time Capsule' : (input.prompt || 'Vibe Mix'),
      description: 'Personalized tracks curated for your vibe.',
      styleIndex: input.isTimeCapsule ? 2 : 0,
      songs: [],
      degraded: true,
      degradationReason: 'aborted',
    };
  }

  // Uses a separate short-TTL bounded cache (vibeMixCache) so identical prompts
  // per user do not consume AI budget or evict entries from responseCache.
  const forceRefresh = Boolean(body && body.forceRefresh);
  const cacheable = !hasCustomDeps(deps);
  const cacheKey = cacheable ? responseCacheKey('vibe-mix', input) : null;
  if (cacheable && !forceRefresh) {
    const cached = getCachedVibeMix(cacheKey);
    if (cached) return cached;
  }

  const rateLimit = checkCurationRateLimit(deps, input.userId, forceRefresh);
  if (!rateLimit.allowed) {
    return {
      title: input.isTimeCapsule ? 'Time Capsule' : (input.prompt || 'Vibe Mix'),
      description: 'Personalized tracks curated for your vibe.',
      styleIndex: input.isTimeCapsule ? 2 : 0,
      songs: [],
      source: 'fallback',
      degraded: true,
      rateLimited: true,
      retryAfterSeconds: rateLimit.retryAfterSeconds,
      degradationReason: 'rate_limited',
      fallbackReason: 'rate_limited',
    };
  }

  const saavnClient = bindSaavnDeadline(deps.saavn || saavn, {
    signal: deadline.signal,
    deadlineMs: deadline.deadlineMs,
  });
  const engine = deps.getRecommendations || getRecommendations;
  const storeMod = deps.store || store;
  const limit = input.limit;
  const userId = input.userId;
  const language = input.language || null;

  const [mixFeedback, engineDeps] = await Promise.all([
    getMixFeedbackExclusions(userId, { ...deps, store: storeMod }),
    recommendationDeps(
      { language },
      {
        storeMod,
        saavnClient,
        userId,
        accessToken: deps.accessToken || null,
        signal: deadline.signal,
        deadlineMs: deadline.deadlineMs,
      }
    ),
  ]);
  const tasteDislikedTitles = Array.isArray(input.taste?.disliked)
    ? input.taste.disliked.map((song) => song.title).filter(Boolean)
    : [];
  const combinedNegativeTitles = [...new Set([...input.negativeTitles, ...tasteDislikedTitles])];
  const options = {
    ...exclusionOptions({ ...input, negativeTitles: combinedNegativeTitles }),
    avoidedKeywords: mixFeedback.keywords,
  };

  if (deadline.isAborted()) {
    return {
      title: input.isTimeCapsule ? 'Time Capsule' : (input.prompt || 'Vibe Mix'),
      description: 'Personalized tracks curated for your vibe.',
      styleIndex: input.isTimeCapsule ? 2 : 0,
      songs: [],
      source: 'fallback',
      degraded: true,
      degradationReason: 'aborted',
      fallbackReason: 'aborted',
    };
  }
  let serverProfile = engineDeps.tasteProfile || null;
  if (!serverProfile && input.infuseTaste && typeof engineDeps.getTasteProfile === 'function') {
    try {
      serverProfile = await engineDeps.getTasteProfile(userId);
    } catch {
      serverProfile = null;
    }
  }

  const tasteLines = [];
  if (input.infuseTaste) {
    const serverArtists = topKeys(serverProfile?.artist_scores_json, 6);
    const clientArtists = Array.isArray(input.taste?.artists)
      ? input.taste.artists.slice(0, 6).map((a) => a.name).filter(Boolean)
      : [];
    const mergedArtists = [...new Set([...serverArtists, ...clientArtists])].slice(0, 8);
    if (mergedArtists.length) tasteLines.push(`- Top Artists: ${mergedArtists.join(', ')}`);

    const serverLanguages = topKeys(serverProfile?.language_scores_json, 2);
    const mergedLanguages = language
      ? [language, ...serverLanguages.filter((l) => String(l).toLowerCase() !== String(language).toLowerCase())]
      : serverLanguages;
    if (mergedLanguages.length) tasteLines.push(`- Preferred Languages: ${mergedLanguages.join(', ')}`);

    const likedTracks = Array.isArray(input.taste?.liked)
      ? input.taste.liked.slice(0, 8).map((s) => `"${s.title}" by ${s.artist || 'Artist'}`)
      : [];
    if (likedTracks.length) tasteLines.push(`- Favorite Liked Tracks: ${likedTracks.join(', ')}`);

    if (Array.isArray(input.taste?.history) && input.taste.history.length) {
      const historySlice = input.isTimeCapsule
        ? (input.taste.history.length > 10 ? input.taste.history.slice(10, 40) : input.taste.history)
        : input.taste.history.slice(0, 12);
      const historyLabel = input.isTimeCapsule ? 'Older Played Tracks (nostalgia & rediscovery)' : 'Recent Plays';
      const formatted = historySlice.slice(0, 15).map((s) => `"${s.title}" by ${s.artist || 'Artist'}`);
      if (formatted.length) tasteLines.push(`- ${historyLabel}: ${formatted.join(', ')}`);
    }
  }

  const negativeHints = [...combinedNegativeTitles, ...mixFeedback.keywords]
    .filter(Boolean)
    .slice(0, 10)
    .join(', ');
  const dislikedLine = mixFeedback.promptHints
    ? `Disliked mixes to avoid: ${mixFeedback.promptHints}.\n`
    : '';

  const aiPrompt = buildVibeMixPrompt(input, tasteLines.join('\n'), negativeHints, dislikedLine);
  const aiStageMax = Math.min(AI_STAGE_MAX_MS, Math.max(250, Math.floor(deadline.remainingMs() * 0.48)));
  const aiStage = deadline.createStageController(aiStageMax);
  let aiResult = null;
  let parsed = null;
  let aiTimedOut = false;
  try {
    if (aiStage.timeoutMs > 0) {
      aiResult = await raceWithSignal(
        Promise.resolve().then(() => invokeAIWithMeta(
          aiPrompt,
          'You are an expert music curator and playlist architect. Output strictly raw JSON with no markdown or commentary.',
          deps,
          {
            caller: input.isTimeCapsule ? 'timeCapsule' : 'vibeMix',
            timeoutMs: Math.min(VIBE_MIX_AI_TIMEOUT_MS, aiStage.timeoutMs),
            retries: ROUTE_AI_RETRIES,
            signal: aiStage.signal,
            deadlineMs: aiStage.deadlineMs,
          }
        )).catch(() => null),
        aiStage.signal,
        null
      );
      parsed = aiResult && aiResult.data ? aiResult.data : null;
      aiTimedOut = aiStage.signal.aborted && !deadline.isAborted();
    } else {
      aiTimedOut = true;
    }
  } finally {
    aiStage.cleanup();
  }

  if (deadline.isAborted()) {
    return {
      title: input.isTimeCapsule ? 'Time Capsule' : (input.prompt || 'Vibe Mix'),
      description: 'Personalized tracks curated for your vibe.',
      styleIndex: input.isTimeCapsule ? 2 : 0,
      songs: [],
      source: 'fallback',
      degraded: true,
      degradationReason: 'aborted',
      fallbackReason: 'aborted',
    };
  }

  const pairs = toPairs(parsed, 'songs').slice(0, Math.max(limit + 4, 14));
  let degraded = false;
  let degradationReason = null;
  let songs = [];
  if (pairs.length) {
    const hydrateMeta = { truncatedByDeadline: false };
    const hydrated = await hydratePairs(pairs, saavnClient, DEFAULT_CANDIDATE_LIMIT, {
      signal: deadline.signal,
      deadlineMs: deadline.deadlineMs,
      reserveMs: Math.min(BACKFILL_RESERVE_MS, Math.floor(deadline.budgetMs * 0.18)),
      meta: hydrateMeta,
    });
    if (hydrateMeta.truncatedByDeadline) {
      degraded = true;
      degradationReason = 'deadline_budget';
    }
    const playable = filterNegativeVariants(hydrated.filter(isPlayableTrack), combinedNegativeTitles);
    songs = applyArtistVariety(uniqueSongs(playable, options, limit * 2), limit, input.isTimeCapsule ? 2 : 1);
  } else {
    degraded = true;
    degradationReason = aiTimedOut ? 'ai_timeout' : 'ai_fallback';
  }
  const aiSongCount = songs.length;

  if (songs.length < limit && !deadline.isAborted()) {
    const ranked = await raceWithSignal(
      Promise.resolve().then(() => engine(
        userId,
        {
          limit: limit * 3,
          playlistType: input.isTimeCapsule ? PLAYLIST_TYPES.RECENTLY_OBSESSED : PLAYLIST_TYPES.MOOD,
          language,
          negativeTitles: [...combinedNegativeTitles, ...mixFeedback.keywords],
          avoidedKeywords: mixFeedback.keywords,
          dislikedMixKeys: mixFeedback.dislikedMixKeys,
        },
        engineDeps
      )).catch(() => []),
      deadline.signal,
      []
    );
    const playableRanked = filterNegativeVariants(
      (Array.isArray(ranked) ? ranked : []).filter(isPlayableTrack),
      combinedNegativeTitles
    );
    songs = applyArtistVariety(
      uniqueSongs([...songs, ...playableRanked], options, limit * 2),
      limit,
      2
    );
  }

  const backfillReserve = songs.length > 0
    ? Math.min(BACKFILL_RESERVE_MS, Math.floor(deadline.budgetMs * 0.12))
    : Math.min(200, Math.floor(deadline.budgetMs * 0.05));
  if (songs.length < limit && !deadline.isExpired(backfillReserve)) {
    const extraQueries = [];
    if (input.prompt && !input.isTimeCapsule) extraQueries.push(input.prompt);
    if (language) extraQueries.push(`top ${language} hits`);
    const tasks = [
      ...extraQueries.map((query) => () => saavnClient.searchSongs(query, limit * 2).catch(() => [])),
      () => saavnClient.getTrending(limit * 2).catch(() => []),
    ];
    const batches = await runBounded(tasks, 6, (task) => task(), {
      signal: deadline.signal,
      deadlineMs: deadline.deadlineMs,
      reserveMs: 100,
    });
    const pool = [];
    for (const batch of batches) {
      if (Array.isArray(batch)) pool.push(...batch);
    }
    const playablePool = filterNegativeVariants(pool.filter(isPlayableTrack), combinedNegativeTitles);
    songs = applyArtistVariety(
      uniqueSongs([...songs, ...playablePool], options, limit * 2),
      limit,
      2
    );
  } else if (songs.length < limit && !degraded) {
    degraded = true;
    degradationReason = 'deadline_budget';
  }

  const rawTitle = typeof parsed?.title === 'string' ? parsed.title.trim().slice(0, 120) : '';
  const rawDesc = typeof parsed?.description === 'string' ? parsed.description.trim().slice(0, 240) : '';
  const styleIndex = Number.isFinite(Number(parsed?.styleIndex))
    ? Math.abs(Math.trunc(Number(parsed.styleIndex))) % 7
    : (input.isTimeCapsule ? 2 : 0);

  const source = aiSongCount === 0
    ? 'fallback'
    : (songs.length > aiSongCount ? 'hybrid' : 'ai');
  const isDegraded = Boolean(degraded || source === 'fallback');
  const result = {
    title: rawTitle || (input.isTimeCapsule ? 'Time Capsule' : (input.prompt || 'Vibe Mix')),
    description: rawDesc || (input.isTimeCapsule
      ? 'Rediscovered favorites and nostalgic picks from your listening journey.'
      : 'Personalized tracks curated for your vibe.'),
    styleIndex,
    songs: songs.map(withDualAliases),
    source,
    degraded: isDegraded,
  };
  if (isDegraded) {
    result.degradationReason = degradationReason || (aiTimedOut ? 'ai_timeout' : 'ai_fallback');
    result.fallbackReason = (aiResult && aiResult.reason) || (aiTimedOut ? 'timeout' : (pairs.length > 0 ? 'hydration_empty' : 'empty_response'));
  }
  if (cacheable && !isDegraded && !isDegradedResponse(result) && !deadline.isAborted()) {
    setCachedVibeMix(cacheKey, userId, result);
  }
  return result;
}

async function recordFeedback(body = {}, deps = {}) {
  const storeMod = deps.store || store;
  try {
    const { ok, value: input } = validateFeedbackBody(body);
    if (!ok) return { ok: true };

    invalidateUserResponseCache(input.userId);

    const mixRecord = toMixFeedbackRecord(input, body);
    if (mixRecord) await persistMixFeedback(mixRecord, deps);

    const songIdValue = cleanId(input.songId);
    if (songIdValue && typeof storeMod.recordEvent === 'function') {
      storeMod.recordEvent({
        userId: input.userId,
        songSaavnId: songIdValue,
        eventType: input.eventType,
        context: {
          mixKey: input.mixKey,
          reason: input.reason,
          customFeedback: mixRecord ? mixRecord.customFeedback : null,
          source: 'mix-feedback',
        },
      });
    }
  } catch (error) {
    // Feedback is best-effort; persistence failures must not break the response.
  }
  return { ok: true };
}

// --- New Year 2027 seasonal layer -------------------------------------------------
// A moment, not a rebrand: one region-aware special playlist pair, derived from
// what the app already knows about the listener (their language taste), with no
// new geo dependency. Guests never reach this - the route requires a verified
// listener.
const NEW_YEAR_REGIONS = Object.freeze({
  hindi: { key: 'india-north', label: 'India · North' },
  punjabi: { key: 'india-punjab', label: 'Punjab' },
  bhojpuri: { key: 'india-east', label: 'Bihar · UP' },
  marathi: { key: 'india-west', label: 'Maharashtra' },
  gujarati: { key: 'india-west', label: 'Gujarat' },
  bengali: { key: 'india-east', label: 'Bengal' },
  tamil: { key: 'india-south', label: 'Tamil Nadu' },
  telugu: { key: 'india-south', label: 'Telugu States' },
  kannada: { key: 'india-south', label: 'Karnataka' },
  malayalam: { key: 'india-south', label: 'Kerala' },
  urdu: { key: 'india-north', label: 'India · North' },
  english: { key: 'global', label: 'Global' },
  spanish: { key: 'global', label: 'Latin' },
  korean: { key: 'global', label: 'K-Pop' },
  japanese: { key: 'global', label: 'Japan' },
});

function resolveNewYearRegion({ languageHint, profile } = {}) {
  const candidates = [];
  if (languageHint) candidates.push(String(languageHint).toLowerCase().trim());
  const fromProfile = topKeys((profile && profile.language_scores_json) || {}, 3);
  for (const lang of fromProfile) candidates.push(String(lang).toLowerCase().trim());
  for (const lang of candidates) {
    const match = NEW_YEAR_REGIONS[lang];
    if (match) return { ...match, language: lang };
  }
  return { key: 'global', label: 'Global', language: null };
}

async function buildNewYearMixes(body = {}, deps = {}) {
  const userId = body.userId;
  const deadline = createRequestDeadline({
    signal: deps.signal || null,
    deadlineMs: deps.deadlineMs ?? null,
    budgetMs: deps.budgetMs || DEFAULT_MIXES_BUDGET_MS,
  });
  if (deadline.isAborted()) return { region: null, mixes: [], degraded: true };

  const saavnClient = bindSaavnDeadline(deps.saavn || saavn, {
    signal: deadline.signal,
    deadlineMs: deadline.deadlineMs,
  });
  const engine = deps.getRecommendations || getRecommendations;
  const storeMod = deps.store || store;

  let engineDeps = {};
  try {
    engineDeps = await recommendationDeps({}, {
      storeMod,
      saavnClient,
      userId,
      accessToken: deps.accessToken || null,
      signal: deadline.signal,
      deadlineMs: deadline.deadlineMs,
    });
  } catch (_) {
    engineDeps = {};
  }

  const region = resolveNewYearRegion({
    languageHint: body.language,
    profile: engineDeps.tasteProfile,
  });

  const regionLanguage = region.language || undefined;
  const runEngine = async (playlistType, limit) => {
    try {
      const out = await engine(userId, { limit, playlistType, language: regionLanguage }, engineDeps);
      return Array.isArray(out) ? out : [];
    } catch (_) {
      return [];
    }
  };

  // Four editorial mixes need roughly four songs' worth of pool each, and they
  // read as four different playlists only if no song appears twice. So the
  // sources are fetched in parallel, deduped once, then dealt out in order.
  const [forYou, classics, discovery, lateNight, chill, trending, curated] = await Promise.all([
    runEngine(PLAYLIST_TYPES.FOR_YOU, 20),
    runEngine(PLAYLIST_TYPES.LANGUAGE_MIX, 20),
    runEngine(PLAYLIST_TYPES.DISCOVERY, 20),
    runEngine(PLAYLIST_TYPES.LATE_NIGHT, 20),
    runEngine(PLAYLIST_TYPES.CHILL_VIBES, 20),
    (async () => {
      try {
        const hot = await saavnClient.getTrending(20, regionLanguage ? { language: regionLanguage } : {});
        return Array.isArray(hot) ? hot : [];
      } catch (_) {
        return [];
      }
    })(),
    // Hand-picked songs for this region. These are what makes the shelf read
    // like a New Year playlist instead of a taste dump: the engine's own picks
    // fill in behind them.
    (async () => {
      try {
        const picked = await resolveNewYearCurated(region.language || 'hindi', saavnClient, { signal: deadline.signal });
        return Array.isArray(picked) ? picked : [];
      } catch (_) {
        return [];
      }
    })(),
  ]);

  if (deadline.isAborted()) return { region, mixes: [], degraded: true };

  const seen = new Set();
  const songKey = (song) => String((song && (song.saavn_id || song.id)) || '').trim();
  const deal = (lists, size) => {
    const out = [];
    for (const list of lists) {
      for (const song of list) {
        const id = songKey(song);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(song);
        if (out.length >= size) return out;
      }
    }
    return out;
  };

  const PER_MIX = 10;
  const COVERS = '/dist/new-year-2027';

  // Catalogue filler has a shape: library music, workout compilations, and
  // karaoke or cover uploads with no credited artist. None of it belongs on a
  // New Year shelf, so it never reaches the deal.
  const JUNK_TITLE_RE = /(^indie pop$|^la la la \(\d+ bpm\)|workout|karaoke|instrumental|cover version|\bmashup\b|\blofi\b)/i;
  const usable = (song) => {
    if (!song || !songKey(song)) return false;
    const title = String(song.title || song.name || '').trim();
    const artist = String(song.artist || song.primary_artists || '').trim();
    if (!title || !artist || /^unknown/i.test(artist)) return false;
    if (JUNK_TITLE_RE.test(title)) return false;
    return true;
  };
  const pool = (...lists) => lists.reduce((acc, list) => acc.concat(Array.isArray(list) ? list : []), []).filter(usable);

  // Each mix states which moments it is made of, most characteristic first.
  // Hand-picked songs are dealt to the mix that suits them best and the same
  // song is never spent twice, so the shelf stays varied.
  const MIX_TAGS = {
    'new-year-2027': ['ny', 'anthem', 'party', 'dance', 'countdown', 'classic', 'romantic', 'morning'],
    'midnight-countdown': ['countdown', 'party', 'dance', 'anthem', 'ny'],
    'first-light': ['morning', 'romantic', 'classic'],
    'naya-saal-classics': ['classic', 'romantic', 'morning'],
    'dance-floor-2027': ['dance', 'party', 'countdown'],
    'slow-dance-midnight': ['romantic', 'classic', 'morning'],
    'anthems-2027': ['anthem', 'ny', 'party', 'dance', 'countdown'],
  };
  const curatedByMix = new Map(Object.keys(MIX_TAGS).map((key) => [key, []]));
  for (const entry of curated) {
    if (!entry || !entry.song || !Array.isArray(entry.tags)) continue;
    let bestKey = null;
    let bestScore = -Infinity;
    for (const key of Object.keys(MIX_TAGS)) {
      const rank = MIX_TAGS[key].findIndex((tag) => entry.tags.includes(tag));
      if (rank < 0) continue;
      const load = curatedByMix.get(key).length;
      const score = 100 - rank * 3 - load * 2;
      if (score > bestScore) {
        bestScore = score;
        bestKey = key;
      }
    }
    if (bestKey) curatedByMix.get(bestKey).push(entry.song);
  }

  // Where a region has a deep hand-picked list, the engine only tops the mix
  // up: a New Year shelf led by unknown album cuts is exactly what we are
  // replacing. Thin regions keep the old behaviour so their mixes still fill.
  const ENGINE_PAD = curated.length >= 20 ? 3 : PER_MIX;
  const pad = (...lists) => pool(...lists).slice(0, ENGINE_PAD);

  const mixed = [
    {
      key: 'new-year-2027',
      categoryTitle: 'New Year 2027',
      title: 'New Year 2027',
      description: 'Count in the new year with the songs you already love.',
      cover: `${COVERS}/new-year-2027.webp`,
      songs: deal([curatedByMix.get('new-year-2027'), pad(forYou, trending, classics, lateNight, chill)], PER_MIX),
    },
    {
      key: 'midnight-countdown',
      categoryTitle: 'Countdown',
      title: 'Midnight Countdown',
      description: 'The last hour, then the first song of 2027.',
      cover: `${COVERS}/midnight-countdown.webp`,
      songs: deal([curatedByMix.get('midnight-countdown'), pad(trending, forYou, classics, lateNight, chill)], PER_MIX),
    },
    {
      key: 'first-light',
      categoryTitle: 'First Light',
      title: 'First Light 2027',
      description: 'Slow, warm songs for the first morning of the year.',
      cover: `${COVERS}/first-light.webp`,
      songs: deal([curatedByMix.get('first-light'), pad(chill, lateNight, forYou, classics)], PER_MIX),
    },
    {
      key: 'naya-saal-classics',
      categoryTitle: 'Naya Saal Classics',
      title: 'Naya Saal Classics',
      description: 'Timeless songs that belong to every new year.',
      cover: `${COVERS}/naya-saal-classics.webp`,
      songs: deal([curatedByMix.get('naya-saal-classics'), pad(classics, forYou, lateNight, chill)], PER_MIX),
    },
    {
      key: 'dance-floor-2027',
      categoryTitle: 'Dance Floor',
      title: 'Dance Floor 2027',
      description: 'For the hour the floor fills up.',
      cover: `${COVERS}/dance-floor-2027.webp`,
      songs: deal([curatedByMix.get('dance-floor-2027'), pad(trending, forYou, classics, chill)], PER_MIX),
    },
    {
      key: 'slow-dance-midnight',
      categoryTitle: 'Slow Dance',
      title: 'Slow Dance at Midnight',
      description: 'The quiet one, just before the clock turns.',
      cover: `${COVERS}/slow-dance-midnight.webp`,
      songs: deal([curatedByMix.get('slow-dance-midnight'), pad(lateNight, classics, chill, forYou)], PER_MIX),
    },
    {
      key: 'anthems-2027',
      categoryTitle: 'Anthems',
      title: '2027 Anthems',
      description: 'The songs the year will be remembered by.',
      cover: `${COVERS}/anthems-2027.webp`,
      songs: deal([curatedByMix.get('anthems-2027'), pad(trending, forYou, classics, lateNight, chill)], PER_MIX),
    },
  ];

  // The Android app is a native client that ships on Play, so it gets the four
  // strongest mixes rather than the full shelf: fewer cards to fit a phone, and
  // a set that stays stable between app releases.
  const platform = String((deps && deps.platform) || 'web').toLowerCase();
  const perPlatform = platform === 'android' ? 4 : mixed.length;

  // A mix with one or two songs reads as broken; keep only mixes that carry a
  // real set, and never leave the shelf empty.
  const mixes = mixed.filter((mix) => mix.songs.length >= 3).slice(0, perPlatform);
  if (mixes.length === 0) {
    const fallback = deal([forYou, trending, classics, discovery, lateNight, chill], 20);
    if (fallback.length === 0) return { region, mixes: [] };
    return {
      region: { key: region.key, label: region.label, language: region.language || null },
      year: 2027,
      mixes: [{
        key: 'new-year-2027',
        categoryTitle: 'New Year 2027',
        title: 'New Year 2027',
        description: 'Count in the new year with the songs you already love.',
        cover: `${COVERS}/new-year-2027.webp`,
        songs: fallback,
      }],
    };
  }

  return {
    region: { key: region.key, label: region.label, language: region.language || null },
    year: 2027,
    mixes,
  };
}


module.exports = {
  MIX_KEYS,
  MIX_META,
  DEFAULT_MIX_KEYS,
  runBounded,
  clearResponseCache,
  resetCurationRateLimits,
  topKeys,
  externalCandidates,
  recommendationDeps,
  getMixFeedbackExclusions,
  buildAutoplay,
  buildRecommendations,
  buildMixes,
  buildNewYearMixes,
  resolveNewYearRegion,
  NEW_YEAR_REGIONS,
  buildVibeMix,
  recordFeedback,
};
