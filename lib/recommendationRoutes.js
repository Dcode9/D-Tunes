'use strict';

const { getRecommendations, PLAYLIST_TYPES } = require('./recommendationEngine');
const { deduplicateSongs, areDuplicateTracks, cleanTitle, getTitleRoot, getArtistTokens } = require('./deduplication');
const saavn = require('./saavnClient');
const store = require('./jsonStore');
const { callAI } = require('./aiClient');
const {
  LEGACY_MODEL,
  LEGACY_PROVIDER,
  SYSTEM_PROMPT: AUTOPLAY_SYSTEM_PROMPT,
  buildPrompt: buildAutoplayPrompt,
  promptExclusions: autoplayPromptExclusions,
  isPlayable,
  hydrateSongs: hydrateAutoplaySongs,
} = require('./legacyAutoplay');
const {
  cleanId,
  songTitle,
  songArtist,
  songId,
  normalizeSongKey,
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
const DEFAULT_CONCURRENCY = 6;

const responseCache = new Map();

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

async function runBounded(items, concurrency, fn) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || DEFAULT_CONCURRENCY, list.length));
  const results = new Array(list.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < list.length) {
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
}

function clearResponseCache() {
  responseCache.clear();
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

  const tasks = [];

  if (options.seedArtist) {
    tasks.push(() => saavnClient.getArtistTopSongs(options.seedArtist, limit).catch(() => []));
    tasks.push(() => saavnClient.searchSongs(`${options.seedArtist} top songs`, limit).catch(() => []));
  }

  if (options.language) {
    tasks.push(() => saavnClient.searchSongs(`top ${options.language} hits 2026`, limit).catch(() => []));
  }

  if (playlistType === PLAYLIST_TYPES.LATE_NIGHT || playlistType === PLAYLIST_TYPES.CHILL_VIBES) {
    tasks.push(() => saavnClient.searchSongs('soft acoustic lofi romantic songs', limit).catch(() => []));
    tasks.push(() => saavnClient.searchSongs('midnight chill unplugged melodies', limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.DISCOVERY || playlistType === PLAYLIST_TYPES.DISCOVER_WEEKLY) {
    tasks.push(() => saavnClient.searchSongs(`${languages[0] || ''} new indie trending songs`.trim(), limit).catch(() => []));
    tasks.push(() => saavnClient.searchSongs('fresh breakthrough indie pop 2026', limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.DAILY_MIX_1) {
    if (artists[0]) tasks.push(() => saavnClient.getArtistTopSongs(artists[0], limit).catch(() => []));
    tasks.push(() => saavnClient.searchSongs(`${languages[0] || ''} top hits`, limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.DAILY_MIX_2) {
    if (artists[1] || artists[0]) tasks.push(() => saavnClient.getArtistTopSongs(artists[1] || artists[0], limit).catch(() => []));
    tasks.push(() => saavnClient.searchSongs(`${languages[1] || languages[0] || ''} viral songs`, limit).catch(() => []));
  } else if (playlistType === PLAYLIST_TYPES.RELEASE_RADAR) {
    tasks.push(() => saavnClient.searchSongs(`${languages[0] || ''} new releases 2026`, limit).catch(() => []));
    tasks.push(() => saavnClient.searchSongs('latest new songs 2026', limit).catch(() => []));
  }

  for (const artist of artists) {
    tasks.push(() => saavnClient.getArtistTopSongs(artist, Math.ceil(limit / 2)).catch(() => []));
  }
  for (const language of languages) {
    tasks.push(() => saavnClient.searchSongs(`${language} top hits`, Math.ceil(limit / 2)).catch(() => []));
  }

  tasks.push(() => saavnClient.getTrending(limit).catch(() => []));

  const [seedSongs, taskBatches] = await Promise.all([
    seedBranch(),
    runBounded(tasks, 6, (task) => task()),
  ]);

  const candidates = [...seedSongs];
  for (const batch of taskBatches) {
    if (Array.isArray(batch)) candidates.push(...batch);
  }

  return deduplicateSongs(candidates);
}

async function recommendationDeps(options = {}, {
  storeMod = store,
  saavnClient = saavn,
  userId = null,
  accessToken = null,
} = {}) {
  let remote = null;
  if (userId && typeof storeMod.getRecommendationTasteData === 'function') {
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
    fetchExternalCandidates: (ctx) => externalCandidates({ ...ctx, options: { ...ctx.options, ...options } }, saavnClient),
    tasteProfile: useRemote ? remote.profile : null,
  };
}

const MIX_BACKFILL_QUERIES = {
  'daily-mix-1': ['top hits', 'popular songs'],
  'daily-mix-2': ['viral songs', 'trending hits'],
  'discover-weekly': ['new indie trending songs', 'fresh breakthrough pop'],
  'chill-vibes': ['soft acoustic lofi songs', 'midnight chill unplugged'],
  mood: ['popular hits', 'feel good songs'],
  'your-mix': ['popular hits', 'trending songs'],
};

function isPlayableSong(song) {
  if (!song || typeof song !== 'object') return false;
  const url = String(song.url || song.play_url || song.download_url || '').trim();
  const img = String(song.img || song.image_url || song.artwork_url || song.image || '').trim();
  return Boolean(
    /^https?:\/\//i.test(url) &&
    /^https?:\/\//i.test(img) &&
    !img.includes('DTunes.svg')
  );
}

function buildMergedTasteContext(inputTaste = null, serverProfile = null) {
  const taste = inputTaste && typeof inputTaste === 'object' ? inputTaste : {};
  const serverArtists = serverProfile ? topKeys(serverProfile.artist_scores_json, 5) : [];
  const serverLanguages = serverProfile ? topKeys(serverProfile.language_scores_json, 3) : [];

  const clientArtists = Array.isArray(taste.artists)
    ? taste.artists
        .slice()
        .sort((a, b) => (Number(b?.count) || 0) - (Number(a?.count) || 0))
        .map((entry) => (entry && entry.name ? String(entry.name).trim() : ''))
        .filter(Boolean)
    : [];

  const artists = [...new Set([...clientArtists, ...serverArtists])].slice(0, 8);
  const languages = [...new Set(serverLanguages)].slice(0, 3);

  const formatTracks = (list, max) => (Array.isArray(list) ? list : [])
    .filter((item) => item && item.title)
    .slice(0, max)
    .map((item) => (item.artist ? `"${item.title}" by ${item.artist}` : `"${item.title}"`));

  const liked = formatTracks(taste.liked, 10);
  const history = formatTracks(taste.history, 10);
  const stats = formatTracks(taste.stats, 8);
  const library = formatTracks(taste.library, 8);
  const disliked = formatTracks(taste.disliked, 10);
  const playlists = (Array.isArray(taste.playlists) ? taste.playlists : [])
    .filter((pl) => pl && pl.name)
    .slice(0, 5)
    .map((pl) => {
      const sample = formatTracks(pl.songs, 3).join(', ');
      return sample ? `${pl.name} (${sample})` : pl.name;
    });

  const parts = [];
  if (artists.length) parts.push(`Top artists: ${artists.join(', ')}`);
  if (languages.length) parts.push(`Languages: ${languages.join(', ')}`);
  if (liked.length) parts.push(`Liked: ${liked.join(', ')}`);
  if (stats.length) parts.push(`Frequently played: ${stats.join(', ')}`);
  if (history.length) parts.push(`Recent history: ${history.join(', ')}`);
  if (playlists.length) parts.push(`Playlists: ${playlists.join('; ')}`);
  if (library.length) parts.push(`Library: ${library.join(', ')}`);

  const dislikedKeys = (Array.isArray(taste.disliked) ? taste.disliked : [])
    .filter((item) => item && item.title)
    .map((item) => (item.artist ? `${item.title}::${item.artist}` : item.title));
  const dislikedTitles = (Array.isArray(taste.disliked) ? taste.disliked : [])
    .filter((item) => item && item.title)
    .map((item) => item.title);

  return {
    summary: parts.join(' | '),
    dislikedPromptItems: disliked,
    dislikedKeys,
    dislikedTitles,
  };
}

function exclusionOptions(input = {}) {
  return {
    ids: [
      ...(input.excludedSongIds || []),
      ...(input.dislikedSongIds || []),
      ...(input.currentQueueIds || []),
    ],
    keys: [],
    negativeTitles: input.negativeTitles || [],
    currentQueueIds: input.currentQueueIds || [],
    dislikedSongIds: input.dislikedSongIds || [],
    sessionHistory: input.sessionHistory || [],
  };
}

function uniqueSongs(songs, options = {}, limit) {
  const playable = options.requirePlayable
    ? (Array.isArray(songs) ? songs.filter(isPlayableSong) : [])
    : songs;
  const excluded = applyExclusions(playable, options);
  const keywords = (Array.isArray(options.avoidedKeywords) ? options.avoidedKeywords : [])
    .map((keyword) => normalizeText(keyword))
    .filter(Boolean);
  const keywordFiltered = keywords.length
    ? excluded.filter((song) => {
        const words = new Set(normalizeText(`${songTitle(song)} ${song?.album || ''} ${song?.language || ''}`).split(' '));
        return !keywords.some((keyword) => words.has(keyword));
      })
    : excluded;
  const seenSongs = Array.isArray(options.seenSongs) ? options.seenSongs : [];
  const crossMixFiltered = seenSongs.length
    ? keywordFiltered.filter((song) => !seenSongs.some((seen) => areDuplicateTracks(seen, song)))
    : keywordFiltered;
  return deduplicateSongs(crossMixFiltered).slice(0, limit);
}

function toPairs(parsed, key = 'songs') {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed[key])) return [];
  return parsed[key].filter((pair) => pair && typeof pair === 'object' && (pair.title || pair.name));
}

async function hydratePairs(pairs, saavnClient, perPair = 3) {
  const batches = await runBounded(pairs, 6, async (pair) => {
    const query = `${pair.title || pair.name} ${pair.artist || pair.primary_artists || ''}`.trim();
    if (!query) return [];
    return saavnClient.searchSongs(query, perPair).catch(() => []);
  });
  const songs = [];
  for (const found of batches) {
    if (Array.isArray(found)) songs.push(...found);
  }
  return songs;
}

async function backfill(songs, options, limit, saavnClient, extraQueries = []) {
  if (songs.length >= limit) return songs;
  const seenCount = Array.isArray(options.seenSongs) ? options.seenSongs.length : 0;
  const excludedCount = (Array.isArray(options.ids) ? options.ids.length : 0)
    + (Array.isArray(options.negativeTitles) ? options.negativeTitles.length : 0)
    + (Array.isArray(options.avoidedKeywords) ? options.avoidedKeywords.length : 0);
  const fetchLimit = Math.min(150, Math.max(limit * 2, limit * 2 + Math.max(seenCount, excludedCount)));
  const tasks = [
    () => saavnClient.getTrending(fetchLimit).catch(() => []),
    ...extraQueries.map((query) => () => saavnClient.searchSongs(query, fetchLimit).catch(() => [])),
  ];
  const batches = await runBounded(tasks, 6, (task) => task());
  const pool = [];
  for (const batch of batches) {
    if (Array.isArray(batch)) pool.push(...batch);
  }
  return uniqueSongs([...songs, ...pool], options, limit);
}

async function buildAutoplay(body = {}, deps = {}) {
  const { ok, value: input } = validateAutoplayBody(body);
  if (!ok) return { songs: [] };

  const forceRefresh = Boolean(body && body.forceRefresh);
  const cacheable = !hasCustomDeps(deps);
  const cacheKey = cacheable ? responseCacheKey('autoplay', input) : null;
  if (cacheable && !forceRefresh) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }

  const saavnClient = deps.saavn || saavn;
  const ai = deps.callAI || callAI;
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
      { storeMod, saavnClient, userId, accessToken: deps.accessToken || null }
    ),
  ]);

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

  const parsed = await ai(prompt, AUTOPLAY_SYSTEM_PROMPT, {
    model: LEGACY_MODEL,
    provider: LEGACY_PROVIDER,
  }).catch(() => null);

  const pairs = toPairs(parsed, 'songs');
  let songs = [];
  if (pairs.length > 0) {
    const hydrated = await hydrateAutoplaySongs(pairs, saavnClient);
    songs = uniqueSongs(hydrated.filter(isPlayable), options, limit);
  }

  if (songs.length < limit) {
    const ranked = await engine(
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
    ).catch(() => []);
    const playableRanked = Array.isArray(ranked)
      ? ranked.filter((song) => isPlayable(withDualAliases(song)))
      : [];
    songs = uniqueSongs([...songs, ...playableRanked], options, limit);
  }

  if (songs.length < limit) {
    const extraQueries = language ? [`top ${language} hits`] : [];
    const filled = await backfill(songs, options, limit, saavnClient, extraQueries);
    songs = uniqueSongs(filled.filter((song) => isPlayable(withDualAliases(song))), options, limit);
  }

  const result = { songs: songs.map(withDualAliases) };
  if (cacheable) setCachedResponse(cacheKey, userId, result);
  return result;
}

async function buildRecommendations(body = {}, deps = {}) {
  const { ok, value: input } = validateRecommendationsBody(body);
  if (!ok) return { songs: [] };

  const forceRefresh = Boolean(body && body.forceRefresh);
  const cacheable = !hasCustomDeps(deps);
  const cacheKey = cacheable ? responseCacheKey('recommendations', input) : null;
  if (cacheable && !forceRefresh) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }

  const saavnClient = deps.saavn || saavn;
  const engine = deps.getRecommendations || getRecommendations;
  const storeMod = deps.store || store;
  const limit = input.limit;
  const userId = input.userId;
  const type = input.type || PLAYLIST_TYPES.FOR_YOU;
  const language = input.language || null;
  const mixFeedback = await getMixFeedbackExclusions(userId, { ...deps, store: storeMod });
  const options = { ...exclusionOptions(input), avoidedKeywords: mixFeedback.keywords };
  const engineDeps = await recommendationDeps(
    { language },
    { storeMod, saavnClient, userId, accessToken: deps.accessToken || null }
  );

  const ranked = await engine(
    userId,
    {
      limit: limit * 2,
      playlistType: type,
      language,
      negativeTitles: [...input.negativeTitles, ...mixFeedback.keywords],
      avoidedKeywords: mixFeedback.keywords,
      dislikedMixKeys: mixFeedback.dislikedMixKeys,
    },
    engineDeps
  ).catch(() => []);

  let songs = uniqueSongs(ranked, options, limit);
  songs = await backfill(songs, options, limit, saavnClient, language ? [`top ${language} hits`, 'popular hits'] : ['popular hits']);

  const result = { songs: songs.map(withDualAliases) };
  if (cacheable) setCachedResponse(cacheKey, userId, result);
  return result;
}

async function buildMixes(body = {}, deps = {}) {
  const { ok, value: input } = validateMixesBody(body);
  if (!ok) return { mixes: [] };

  const requestedKeys = requestedMixKeys(body, deps);
  const forceRefresh = Boolean(body && body.forceRefresh);
  const cacheable = !hasCustomDeps(deps);
  const cacheKey = cacheable ? responseCacheKey('mixes', { input, requestedKeys }) : null;
  if (cacheable && !forceRefresh) {
    const cached = getCachedResponse(cacheKey);
    if (cached) return cached;
  }

  const saavnClient = deps.saavn || saavn;
  const ai = deps.callAI || callAI;
  const engine = deps.getRecommendations || getRecommendations;
  const storeMod = deps.store || store;
  const limit = input.limit;
  const userId = input.userId;
  const language = input.language || null;
  const mixFeedback = await getMixFeedbackExclusions(userId, { ...deps, store: storeMod });
  const engineDeps = await recommendationDeps(
    { language },
    { storeMod, saavnClient, userId, accessToken: deps.accessToken || null }
  );
  const serverProfile = engineDeps.tasteProfile
    || (typeof storeMod.getTasteProfile === 'function'
      ? await Promise.resolve(storeMod.getTasteProfile(userId)).catch(() => null)
      : null);
  const mergedTaste = buildMergedTasteContext(input.taste, serverProfile);
  const baseExclusions = exclusionOptions(input);
  const baseOptions = {
    ...baseExclusions,
    keys: [...baseExclusions.keys, ...mergedTaste.dislikedKeys],
    negativeTitles: [...baseExclusions.negativeTitles, ...mergedTaste.dislikedTitles],
    avoidedKeywords: mixFeedback.keywords,
    requirePlayable: true,
  };
  const negativeHints = [
    ...input.negativeTitles,
    ...mergedTaste.dislikedPromptItems,
    ...mixFeedback.keywords,
  ]
    .filter(Boolean)
    .slice(0, 12)
    .join(', ');
  const dislikedLine = mixFeedback.promptHints
    ? `Disliked mixes to avoid: ${mixFeedback.promptHints}.\n`
    : '';

  const parsed = await ai(
    `Curate exactly ${requestedKeys.length} distinct personalized daily mixes for a listener. Use the artist/title hints when provided. Never include festive, Diwali, holiday, or seasonal content.\n` +
    `Hints: ${negativeHints || 'none'}\n` +
    dislikedLine +
    `Listener taste: ${mergedTaste.summary || 'unknown'}\n` +
    `Return raw JSON: {"playlists":[{"categoryTitle":"Daily Mix 1","title":"Mix Title","description":"Short mood description","styleIndex":0,"songs":[{"title":"Song Name","artist":"Artist Name"}]}]}. Each mix must have BETWEEN 15 AND 25 real popular songs.`,
    'You are an elite music curation director. Output strictly raw JSON, no markdown.'
  ).catch(() => null);

  const aiMixes = toPairs(parsed, 'playlists').slice(0, requestedKeys.length).map((entry, index) => ({
    ...entry,
    songs: toPairs({ songs: entry.songs }).slice(0, limit),
    index,
  }));

  const seenIds = new Set();
  const seenKeys = new Set();
  const seenSongs = [];
  const mixes = [];

  for (let index = 0; index < requestedKeys.length; index++) {
    const key = requestedKeys[index];
    const meta = MIX_META[key];
    const aiMix = aiMixes.find((mix) => index === mix.index);
    const categoryTitle = aiMix?.categoryTitle || meta.categoryTitle;
    const title = aiMix?.title || meta.title;
    const description = aiMix?.description || meta.description;
    const safe = !isFestiveText(`${categoryTitle} ${title} ${description}`);

    const mixOptions = {
      ...baseOptions,
      ids: [...baseOptions.ids, ...seenIds],
      keys: [...baseOptions.keys, ...seenKeys],
      seenSongs,
    };

    let songs = [];
    if (safe && aiMix && aiMix.songs.length) {
      const hydrated = await hydratePairs(aiMix.songs, saavnClient);
      songs = uniqueSongs(hydrated, mixOptions, limit);
    }

    if (songs.length < limit) {
      const ranked = await engine(
        userId,
        {
          limit: limit * 2,
          playlistType: key,
          language,
          ids: mixOptions.ids,
          excludedSongIds: mixOptions.ids,
          dislikedSongIds: baseOptions.dislikedSongIds,
          currentQueueIds: baseOptions.currentQueueIds,
          sessionHistory: baseOptions.sessionHistory,
          keys: mixOptions.keys,
          negativeTitles: [...baseOptions.negativeTitles, ...mixFeedback.keywords],
          avoidedKeywords: mixFeedback.keywords,
          dislikedMixKeys: mixFeedback.dislikedMixKeys,
        },
        engineDeps
      ).catch(() => []);
      songs = uniqueSongs([...songs, ...ranked], mixOptions, limit);
    }

    const extraQueries = [
      ...(language ? [`top ${language} hits`] : []),
      ...(MIX_BACKFILL_QUERIES[key] || ['popular hits']),
    ];
    songs = await backfill(songs, mixOptions, limit, saavnClient, extraQueries);

    for (const song of songs) {
      const id = songId(song);
      if (id) seenIds.add(id);
      const canonicalKey = normalizeSongKey(song);
      if (canonicalKey) seenKeys.add(canonicalKey);
      seenSongs.push(song);
    }

    mixes.push({
      key,
      categoryTitle: safe ? categoryTitle : meta.categoryTitle,
      title: safe ? title : meta.title,
      description: safe ? description : meta.description,
      styleIndex: Number.isFinite(Number(aiMix?.styleIndex)) ? Number(aiMix.styleIndex) : meta.styleIndex,
      songs: songs.map(withDualAliases),
    });
  }

  const result = { mixes };
  if (cacheable) setCachedResponse(cacheKey, userId, result);
  return result;
}

function isPlayableTrack(song) {
  if (!song || typeof song !== 'object') return false;
  const aliased = withDualAliases(song);
  const url = aliased.url;
  const img = aliased.img;
  return Boolean(
    url && typeof url === 'string' && /^https?:\/\//i.test(url) &&
    img && typeof img === 'string' && /^https?:\/\//i.test(img) &&
    !img.includes('DTunes.svg')
  );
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
  const tasteBlock = input.infuseTaste && tasteSummary
    ? `\nListener Taste Profile:\n${tasteSummary}\n`
    : '';
  const exclusionsBlock = `Strict Exclusions (NEVER recommend): ${negativeHints || 'none'}\n${dislikedLine}`;

  if (input.isTimeCapsule) {
    return (
      `Curate a "Musical Time Capsule" playlist for this listener to rediscover forgotten favorites, signature anthems, and deep cuts from their past listening habits.${tasteBlock}` +
      `${exclusionsBlock}` +
      `Requirements:\n` +
      `- Curate an evocative, nostalgic title (e.g. "Rewind & Resonance", "Nostalgia Capsule", "Forgotten Echoes").\n` +
      `- Write an engaging 1-sentence description.\n` +
      `- Pick a styleIndex between 0 and 6.\n` +
      `- Include 10 to 12 real, popular songs matching their past listening era and favorite artists, blending beloved tracks with nostalgic discoveries.\n` +
      `- Ensure artist diversity (max 2 tracks per artist).\n` +
      `Return raw JSON: {"title":"string","description":"string","styleIndex":0,"songs":[{"title":"Song Name","artist":"Artist Name"}]}`
    );
  }

  return (
    `Curate a "Vibe Mix" playlist tailored to this mood / request: "${vibePrompt}".${tasteBlock}` +
    `${exclusionsBlock}` +
    `Requirements:\n` +
    `- Curate a human, aesthetic playlist title fitting the vibe (e.g. "Velvet Midnight", "Golden Hour Drift", "Sunday Morning Brew").\n` +
    `- Write an evocative 1-sentence description.\n` +
    `- Pick a styleIndex between 0 and 6.\n` +
    `- Include 10 to 12 real, popular songs matching this exact mood and acoustic feel${input.infuseTaste ? ' while aligning with the listener taste profile' : ''}.\n` +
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

  // Intentionally bypasses responseCache: free-form Vibe Mix prompts should not
  // evict or pollute the bounded 200-entry cache used by daily mixes/autoplay.
  const saavnClient = deps.saavn || saavn;
  const ai = deps.callAI || callAI;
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
    { storeMod, saavnClient, userId, accessToken: deps.accessToken || null }
  );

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
    if (serverLanguages.length) tasteLines.push(`- Preferred Languages: ${serverLanguages.join(', ')}`);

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
  const parsed = await ai(
    aiPrompt,
    'You are an expert music curator and playlist architect. Output strictly raw JSON with no markdown or commentary.'
  ).catch(() => null);

  const pairs = toPairs(parsed, 'songs').slice(0, Math.max(limit + 4, 14));
  let songs = [];
  if (pairs.length) {
    const hydrated = await hydratePairs(pairs, saavnClient, 3);
    const playable = filterNegativeVariants(hydrated.filter(isPlayableTrack), combinedNegativeTitles);
    songs = applyArtistVariety(uniqueSongs(playable, options, limit * 2), limit, input.isTimeCapsule ? 2 : 1);
  }

  if (songs.length < limit) {
    const ranked = await engine(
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
    ).catch(() => []);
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

  if (songs.length < limit) {
    const extraQueries = [];
    if (input.prompt && !input.isTimeCapsule) extraQueries.push(input.prompt);
    if (language) extraQueries.push(`top ${language} hits`);
    const tasks = [
      ...extraQueries.map((query) => () => saavnClient.searchSongs(query, limit * 2).catch(() => [])),
      () => saavnClient.getTrending(limit * 2).catch(() => []),
    ];
    const batches = await runBounded(tasks, 6, (task) => task());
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
  }

  const rawTitle = typeof parsed?.title === 'string' ? parsed.title.trim().slice(0, 120) : '';
  const rawDesc = typeof parsed?.description === 'string' ? parsed.description.trim().slice(0, 240) : '';
  const styleIndex = Number.isFinite(Number(parsed?.styleIndex))
    ? Math.abs(Math.trunc(Number(parsed.styleIndex))) % 7
    : (input.isTimeCapsule ? 2 : 0);

  return {
    title: rawTitle || (input.isTimeCapsule ? 'Time Capsule' : (input.prompt || 'Vibe Mix')),
    description: rawDesc || (input.isTimeCapsule
      ? 'Rediscovered favorites and nostalgic picks from your listening journey.'
      : 'Personalized tracks curated for your vibe.'),
    styleIndex,
    songs: songs.map(withDualAliases),
  };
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

module.exports = {
  MIX_KEYS,
  MIX_META,
  DEFAULT_MIX_KEYS,
  runBounded,
  clearResponseCache,
  topKeys,
  externalCandidates,
  recommendationDeps,
  getMixFeedbackExclusions,
  buildAutoplay,
  buildRecommendations,
  buildMixes,
  buildVibeMix,
  recordFeedback,
};
