'use strict';

const saavn = require('./saavnClient');
const { callAI, DEFAULT_MODEL, DEFAULT_PROVIDER } = require('./aiClient');
const { deduplicateSongs } = require('./deduplication');
const {
  DEFAULT_CANDIDATE_LIMIT,
  isPlayableTrack,
  hydrateTrackPair,
  hydrateTrackPairs,
} = require('./aiTrackHydrator');
const {
  cleanId,
  songTitle,
  songArtist,
  normalizeSongKey,
  applyExclusions,
  withDualAliases,
} = require('./recommendationHelpers');

const LEGACY_MODEL = DEFAULT_MODEL;
const LEGACY_PROVIDER = DEFAULT_PROVIDER;
const HYDRATE_CONCURRENCY = 6;

const SYSTEM_PROMPT = 'You output strictly raw JSON with schema {"songs": [{"title": "string", "artist": "string"}]}. No markdown.';

const MAX_PROMPT_SESSION_HISTORY = 6;
const MAX_PROMPT_TASTE_ARTISTS = 3;
const MAX_PROMPT_TASTE_LANGUAGES = 2;
const MAX_PROMPT_FEEDBACK_CHARS = 200;

function formatHistoryEntry(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  if (typeof entry === 'object') {
    const title = String(entry.title || entry.name || '').trim();
    const artist = String(entry.artist || entry.primary_artists || entry.primaryArtists || '').trim();
    if (title && artist) return `"${title}" by ${artist}`;
    if (title) return `"${title}"`;
  }
  return '';
}

function buildPrompt(seedTitle, seedArtist, count = 8, dislikedSongs = [], context = {}) {
  const dislikedList = (Array.isArray(dislikedSongs) ? dislikedSongs : [])
    .map((entry) => {
      if (entry && typeof entry === 'object') {
        return `"${entry.name || entry.title || 'Track'}" by ${entry.artist || 'Artist'}`;
      }
      return String(entry);
    })
    .filter(Boolean);

  const ctx = context && typeof context === 'object' ? context : {};
  const contextLines = [];

  const language = typeof ctx.language === 'string' ? ctx.language.trim().slice(0, 64) : '';
  if (language) {
    contextLines.push(`Preferred language: ${language}`);
  }

  const topArtists = (Array.isArray(ctx.topArtists) ? ctx.topArtists : [])
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .slice(0, MAX_PROMPT_TASTE_ARTISTS);
  const topLanguages = (Array.isArray(ctx.topLanguages) ? ctx.topLanguages : [])
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .slice(0, MAX_PROMPT_TASTE_LANGUAGES);
  if (topArtists.length || topLanguages.length) {
    const tasteParts = [];
    if (topArtists.length) tasteParts.push(`top artists: ${topArtists.join(', ')}`);
    if (topLanguages.length) tasteParts.push(`top languages: ${topLanguages.join(', ')}`);
    contextLines.push(`Listener taste: ${tasteParts.join('; ')}`);
  }

  const recentHistory = [];
  const seenHistory = new Set();
  for (const entry of Array.isArray(ctx.sessionHistory) ? ctx.sessionHistory : []) {
    const formatted = formatHistoryEntry(entry);
    if (!formatted) continue;
    const key = formatted.toLowerCase();
    if (seenHistory.has(key)) continue;
    seenHistory.add(key);
    recentHistory.push(formatted);
    if (recentHistory.length >= MAX_PROMPT_SESSION_HISTORY) break;
  }
  if (recentHistory.length) {
    contextLines.push(`Recent session history (do not repeat): ${recentHistory.join(', ')}`);
  }

  const rawHints = Array.isArray(ctx.mixFeedbackHints)
    ? ctx.mixFeedbackHints.filter(Boolean).join('; ')
    : typeof ctx.mixFeedbackHints === 'string'
      ? ctx.mixFeedbackHints
      : '';
  const feedbackHints = rawHints.trim().slice(0, MAX_PROMPT_FEEDBACK_CHARS);
  if (feedbackHints) {
    contextLines.push(`Disliked mixes / themes to avoid: ${feedbackHints}`);
  }

  const contextBlock = contextLines.length > 0 ? `\n${contextLines.join('\n')}` : '';

  return `The listener is currently enjoying "${seedTitle}" by "${seedArtist}".
Strict exclusions (never recommend): [${dislikedList.length > 0 ? dislikedList.join(', ') : 'None'}]${contextBlock}

Recommend ${count} real, popular, and stylistically similar songs that maintain seamless harmonic, tempo, and emotional continuity with this track for an uninterrupted continuous listening session.
Ensure artist variety (do not repeat the same artist more than once).
Return ONLY raw JSON with schema:
{
  "songs": [
    { "title": "Song Name", "artist": "Artist Name" }
  ]
}`;
}

function isPlayable(song) {
  return isPlayableTrack(song);
}

async function searchTrackData(song, saavnClient, cache, inflight, options = {}) {
  return hydrateTrackPair(song, saavnClient, {
    candidateLimit: DEFAULT_CANDIDATE_LIMIT,
    cache,
    inflight,
    signal: options && options.signal ? options.signal : null,
    deadlineMs: options && Number.isFinite(options.deadlineMs) ? options.deadlineMs : null,
  });
}

async function hydrateSongs(songs, saavnClient, cache = new Map(), options = {}) {
  const list = Array.isArray(songs) ? songs : [];
  const resolved = await hydrateTrackPairs(list, saavnClient, {
    ...options,
    candidateLimit: DEFAULT_CANDIDATE_LIMIT,
    concurrency: HYDRATE_CONCURRENCY,
    cache,
    allowPrehydrated: true,
    deduplicate: false,
  });

  const hydrated = [];
  const seenIds = new Set();
  const seenKeys = new Set();
  for (const track of deduplicateSongs(resolved.filter(Boolean), { deprioritizeCompilations: true })) {
    if (!track) continue;
    const id = String(track.id || track.saavn_id || '').trim();
    const key = normalizeSongKey(track);
    if (id && seenIds.has(id)) continue;
    if (key && seenKeys.has(key)) continue;
    if (id) seenIds.add(id);
    if (key) seenKeys.add(key);
    hydrated.push(track);
  }
  return hydrated;
}

function promptExclusions(input = {}) {
  const seen = new Set();
  const list = [];
  const values = [
    ...(input.negativeTitles || []),
    ...(input.excludedSongIds || []),
    ...(input.dislikedSongIds || []),
  ];
  for (const value of values) {
    const text = String(value || '').trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(text);
    if (list.length >= 25) break;
  }
  return list;
}

async function generateLegacyAutoplay(input = {}, deps = {}) {
  const ai = deps.callAI || callAI;
  const saavnClient = deps.saavn || saavn;
  const count = Number(input.limit) || 8;

  const seedSongId = cleanId(input.seedSongId);
  const hasSeedMeta = Boolean(
    typeof input.seedTitle === 'string' && input.seedTitle.trim() &&
    typeof input.seedArtist === 'string' && input.seedArtist.trim()
  );
  const seed = seedSongId && !hasSeedMeta
    ? await saavnClient.getSong(seedSongId).catch(() => null)
    : null;
  const seedTitle = input.seedTitle || (seed ? songTitle(seed) : '') || 'Starboy';
  const seedArtist = input.seedArtist || (seed ? songArtist(seed) : '') || 'The Weeknd';

  const prompt = buildPrompt(seedTitle, seedArtist, count, promptExclusions(input));
  const parsed = await ai(prompt, SYSTEM_PROMPT, {
    caller: 'legacyAutoplay',
  }).catch(() => null);

  const pairs = parsed && Array.isArray(parsed.songs)
    ? parsed.songs.filter((pair) => pair && typeof pair === 'object' && (pair.title || pair.name))
    : [];

  const cache = new Map();
  let songs;
  if (pairs.length > 0) {
    songs = await hydrateSongs(pairs, saavnClient, cache);
  } else {
    const fallback = await saavnClient.searchSongs(`${seedArtist} hits`, count).catch(() => []);
    songs = await hydrateSongs(fallback, saavnClient, cache);
  }

  const filtered = applyExclusions(songs, {
    ids: [
      seedSongId,
      ...(input.excludedSongIds || []),
      ...(input.dislikedSongIds || []),
      ...(input.currentQueueIds || []),
    ],
    negativeTitles: input.negativeTitles || [],
    sessionHistory: input.sessionHistory || [],
  });

  return { songs: filtered.slice(0, count).map(withDualAliases) };
}

module.exports = {
  LEGACY_MODEL,
  LEGACY_PROVIDER,
  SYSTEM_PROMPT,
  buildPrompt,
  promptExclusions,
  isPlayable,
  hydrateSongs,
  generateLegacyAutoplay,
};
