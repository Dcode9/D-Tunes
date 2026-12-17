'use strict';

const saavn = require('./saavnClient');
const store = require('./jsonStore');
const { callAIWithMeta } = require('./aiClient');
const {
  DEFAULT_MIXES_BUDGET_MS,
  LEGACY_MIXES_AI_STAGE_MAX_MS,
  HYDRATION_RESERVE_MS,
  createRequestDeadline,
  raceWithSignal,
} = require('./requestDeadline');
const {
  songTitle,
  songArtist,
  isFestiveText,
  withDualAliases,
  normalizeText,
} = require('./recommendationHelpers');

const LEGACY_MIX_COUNT = 6;
const HYDRATE_CONCURRENCY = 8;

const SYSTEM_PROMPT = 'You are an elite music curation director acclaimed for deep musicology, harmonic continuity, acoustic texture matching, and human-like discovery. You output strictly raw JSON without markdown backticks.';

// The pre-API client fell back to these five-song mixes when the model failed.
// The festive mix was removed with the rest of the Diwali branding.
const FALLBACK_PLAYLISTS = [
  {
    categoryTitle: 'After Hours Resonance',
    title: 'Midnight Velvet',
    description: 'Deep nocturnal rhythms and atmospheric melodies',
    styleIndex: 0,
    songs: [
      { title: 'Blinding Lights', artist: 'The Weeknd' },
      { title: 'Levitating', artist: 'Dua Lipa' },
      { title: 'Midnight City', artist: 'M83' },
      { title: 'Get Lucky', artist: 'Daft Punk' },
      { title: 'Starboy', artist: 'The Weeknd' },
    ],
  },
  {
    categoryTitle: 'Golden Hour Glow',
    title: 'Sun-Drenched Waves',
    description: 'Warm guitars and indie-pop sunset melodies',
    styleIndex: 1,
    songs: [
      { title: 'Heat Waves', artist: 'Glass Animals' },
      { title: 'As It Was', artist: 'Harry Styles' },
      { title: 'Sunflower', artist: 'Post Malone & Swae Lee' },
      { title: 'Stay', artist: 'The Kid LAROI & Justin Bieber' },
      { title: 'Lovely', artist: 'Billie Eilish & Khalid' },
    ],
  },
  {
    categoryTitle: 'Acoustic & Soulful',
    title: 'Raw & Unplugged',
    description: 'Intimate vocals, warm acoustic guitar, and piano warmth',
    styleIndex: 2,
    songs: [
      { title: 'Kesariya', artist: 'Arijit Singh' },
      { title: 'Shallow', artist: 'Lady Gaga & Bradley Cooper' },
      { title: 'Someone Like You', artist: 'Adele' },
      { title: 'All of Me', artist: 'John Legend' },
      { title: 'Riptide', artist: 'Vance Joy' },
    ],
  },
  {
    categoryTitle: 'Peak Energy & Flow',
    title: 'Electric Momentum',
    description: 'High-octane electronic beats to fuel your focus and pace',
    styleIndex: 3,
    songs: [
      { title: 'One More Time', artist: 'Daft Punk' },
      { title: 'Titanium', artist: 'David Guetta & Sia' },
      { title: 'Wake Me Up', artist: 'Avicii' },
      { title: 'Closer', artist: 'The Chainsmokers' },
      { title: "Don't Start Now", artist: 'Dua Lipa' },
    ],
  },
];

function formatClock(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '';
  const minutes = Math.floor(value / 60);
  const remainder = Math.floor(value % 60);
  return `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function buildPrompt(taste = {}, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const mixFeedback = opts.mixFeedback || (Array.isArray(opts.hints) || opts.promptHints ? opts : null);
  const playlists = Array.isArray(taste.playlists) ? taste.playlists : [];
  const stats = Array.isArray(taste.stats) ? taste.stats : [];
  const history = Array.isArray(taste.history) ? taste.history : [];
  const artists = Array.isArray(taste.artists) ? taste.artists : [];
  const liked = Array.isArray(taste.liked) ? taste.liked : [];
  const library = Array.isArray(taste.library) ? taste.library : [];
  const disliked = Array.isArray(taste.disliked) ? taste.disliked : [];
  const rawLanguage = opts.language || (taste && taste.language) || '';
  const preferredLanguage = typeof rawLanguage === 'string' ? rawLanguage.trim() : '';

  const playlistsData = playlists
    .filter((playlist) => playlist && Array.isArray(playlist.songs) && playlist.songs.length > 0)
    .map((playlist) => {
      const songList = playlist.songs.slice(0, 10).map((song) => {
        const title = song.title || 'Track';
        const artist = song.artist || 'Artist';
        const clock = formatClock(song.duration);
        const dur = clock ? ` [${clock}]` : '';
        return `"${title}" by ${artist}${dur}`;
      }).join(', ');
      const count = Number(playlist.count) || playlist.songs.length;
      return `Playlist "${playlist.name || 'Playlist'}" (${count} tracks): [${songList}]`;
    });

  const historyList = history.slice(0, 25).map((entry) => {
    const title = entry.title || 'Track';
    const artist = entry.artist || 'Artist';
    const clock = formatClock(entry.duration);
    const dur = clock ? ` (length: ${clock})` : '';
    const playedAt = entry.playedAt ? ` at ${String(entry.playedAt).slice(0, 16).replace('T', ' ')}` : '';
    return `"${title}" by ${artist}${dur}${playedAt}`;
  });

  const statsList = stats.map((entry) => {
    const title = entry.title || 'Track';
    const artist = entry.artist || 'Artist';
    const mins = Math.round((Number(entry.durationMs) || 0) / 60000);
    const plays = Number(entry.playCount) || 0;
    return `"${title}" by ${artist} (${plays} plays, ~${mins} min listened)`;
  });

  const artistCounts = artists
    .slice()
    .sort((a, b) => Number(b.count) - Number(a.count))
    .slice(0, 8)
    .map((entry) => `${entry.name} (${Number(entry.count) || 0} plays)`);

  const likedList = liked.map((song) => `"${song.title || 'Track'}" by ${song.artist || 'Artist'}`);
  const libList = library.map((song) => `"${song.title || 'Track'}" by ${song.artist || 'Artist'}`);
  const dislikedList = disliked.map((song) => (
    typeof song === 'string'
      ? song
      : `"${song.title || 'Track'}" by ${song.artist || 'Artist'}`
  ));
  const feedbackHints = [];
  if (mixFeedback && typeof mixFeedback === 'object') {
    if (Array.isArray(mixFeedback.hints) && mixFeedback.hints.length > 0) {
      feedbackHints.push(...mixFeedback.hints.filter(Boolean));
    } else if (mixFeedback.promptHints) {
      feedbackHints.push(String(mixFeedback.promptHints));
    }
  }
  const exclusionEntries = [...dislikedList];
  if (feedbackHints.length > 0) {
    exclusionEntries.push(`Disliked mixes to avoid: ${feedbackHints.join('; ')}`);
  }

  const prompt = `Analyze this listener's complete music taste profile and listening habits:

1. USER'S PERSONAL PLAYLISTS (Hand-curated collections with song titles and track lengths):
${playlistsData.length > 0 ? playlistsData.join('\n') : 'No custom playlists yet'}

2. TOTAL LISTENING DURATION & FREQUENTLY PLAYED TRACKS:
${statsList.length > 0 ? statsList.join('\n') : 'No aggregated play records yet'}

3. RECENT STREAMS WITH PLAY TIMESTAMPS & LENGTHS:
${historyList.length > 0 ? historyList.join(' | ') : 'None yet'}

4. TOP PLAYED ARTISTS:
${artistCounts.length > 0 ? artistCounts.join(', ') : 'None yet'}

5. FAVORITE LIKED TRACKS:
${likedList.length > 0 ? likedList.join(', ') : 'None yet'}

6. SAVED TO LIBRARY:
${libList.length > 0 ? libList.join(', ') : 'None yet'}

7. STRICT EXCLUSIONS / DISLIKED SONGS (NEVER recommend these tracks or artists, and avoid their signature characteristics):
${exclusionEntries.length > 0 ? exclusionEntries.join(', ') : 'None'}${preferredLanguage ? `\n\n8. PREFERRED LANGUAGE:\n${preferredLanguage}` : ''}

CURATION INSTRUCTIONS:
- Generate 6 distinct, immersive personalized playlist categories matching different moods, genres, and facets of their taste.
- Ensure diversity across all 6 mixes: do NOT repeat the same artist across multiple mixes.
- Each mix must contain EXACTLY 5 real, popular, widely known songs that exist on streaming platforms.
- Curate evocative, human playlist titles and descriptions that feel like Spotify/Apple Music editorial mixes (e.g. "Midnight Resonance", "Velvet Acoustic", "Sun-Drenched Drive", "Deep Focus & Flow", "High Voltage Anthem", "Nostalgia & Reprises").${preferredLanguage ? `\n- Prioritize songs in ${preferredLanguage} to match the listener's preferred language.` : ''}
- Strictly obey all negative exclusions.

Format strictly as JSON without markdown.
Schema:
{
  "playlists": [
    {
      "categoryTitle": "String (e.g. Late Night Resonance)",
      "title": "String (e.g. After Hours Vibe)",
      "description": "String (Short evocative mood description)",
      "styleIndex": Number (0 to 6),
      "songs": [
        { "title": "String", "artist": "String" }
      ]
    }
  ]
}`;

  return { prompt, systemPrompt: SYSTEM_PROMPT };
}

function hasTasteSignals(taste) {
  if (!taste || typeof taste !== 'object') return false;
  return ['playlists', 'stats', 'history', 'artists', 'liked', 'library', 'disliked']
    .some((key) => Array.isArray(taste[key]) && taste[key].length > 0);
}

function isPlayable(song) {
  const url = song && song.url;
  const img = song && song.img;
  return Boolean(
    url && typeof url === 'string' && url.startsWith('http') &&
    img && typeof img === 'string' && img.startsWith('http') &&
    !img.includes('DTunes.svg')
  );
}

async function runBounded(items, concurrency, fn, { signal = null, deadlineMs = null, reserveMs = 0, meta = null } = {}) {
  if (!items.length) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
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
        results[current] = await fn(items[current], current);
      } catch {
        results[current] = null;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

async function searchTrackData(song, saavnClient, cache, inflight, options = {}) {
  const query = `${song.title || song.name || ''} ${song.artist || song.primary_artists || ''}`.trim();
  if (!query) return null;
  if (cache.has(query)) return cache.get(query);
  if (inflight && inflight.has(query)) return inflight.get(query);

  const fetchOpts = options && (options.signal || Number.isFinite(options.deadlineMs))
    ? { signal: options.signal || null, deadlineMs: options.deadlineMs ?? null }
    : undefined;
  const searchPromise = fetchOpts
    ? saavnClient.searchSongs(query, 1, fetchOpts)
    : saavnClient.searchSongs(query, 1);

  const promise = searchPromise
    .catch(() => [])
    .then((results) => {
      const match = Array.isArray(results) && results.length > 0 ? results[0] : null;
      cache.set(query, match);
      return match;
    })
    .finally(() => {
      if (inflight) inflight.delete(query);
    });

  if (inflight) inflight.set(query, promise);
  return promise;
}

function matchesAvoidedKeywords(song, avoidedKeywords = []) {
  if (!avoidedKeywords.length) return false;
  const words = new Set(
    normalizeText(`${songTitle(song)} ${songArtist(song)} ${song?.album || ''} ${song?.language || ''}`).split(' ')
  );
  return avoidedKeywords.some((keyword) => words.has(keyword));
}

async function hydratePlaylists(playlists, saavnClient, options = {}) {
  const cache = new Map();
  const inflight = new Map();
  const list = Array.isArray(playlists) ? playlists : [];
  const avoidedKeywords = (Array.isArray(options.avoidedKeywords) ? options.avoidedKeywords : [])
    .map((keyword) => normalizeText(keyword))
    .filter(Boolean);
  const perPlaylistFound = list.map((playlist) => {
    const rawSongs = Array.isArray(playlist.songs) ? playlist.songs : [];
    return new Array(rawSongs.length).fill(null);
  });

  const flatTasks = [];
  for (let pIndex = 0; pIndex < list.length; pIndex++) {
    const rawSongs = Array.isArray(list[pIndex].songs) ? list[pIndex].songs : [];
    for (let sIndex = 0; sIndex < rawSongs.length; sIndex++) {
      flatTasks.push({ pIndex, sIndex, song: rawSongs[sIndex] });
    }
  }

  await runBounded(flatTasks, HYDRATE_CONCURRENCY, async ({ pIndex, sIndex, song }) => {
    perPlaylistFound[pIndex][sIndex] = await searchTrackData(song, saavnClient, cache, inflight, options);
  }, options);

  const hydrated = [];
  for (let pIndex = 0; pIndex < list.length; pIndex++) {
    const playlist = list[pIndex];
    const songs = perPlaylistFound[pIndex]
      .filter(isPlayable)
      .filter((song) => !matchesAvoidedKeywords(song, avoidedKeywords));
    if (songs.length < 2) continue;

    const categoryTitle = String(playlist.categoryTitle || playlist.title || 'Mix').slice(0, 120);
    const title = String(playlist.title || playlist.categoryTitle || 'Mix').slice(0, 120);
    const description = String(playlist.description || '').slice(0, 300);
    if (isFestiveText(`${categoryTitle} ${title} ${description}`)) continue;

    const styleIndex = Number(playlist.styleIndex);
    hydrated.push({
      categoryTitle,
      title,
      description,
      styleIndex: Number.isFinite(styleIndex) ? styleIndex : hydrated.length,
      songs: songs.map(withDualAliases),
    });
  }
  return hydrated;
}

function tasteFromStoreData(data) {
  const scores = data && Array.isArray(data.userSongScores) ? data.userSongScores : [];
  const events = data && Array.isArray(data.recentEvents) ? data.recentEvents : [];

  const byRecency = scores
    .filter((row) => row && row.song)
    .slice()
    .sort((a, b) => new Date(b.last_played_at || 0).getTime() - new Date(a.last_played_at || 0).getTime());
  const history = byRecency.slice(0, 25).map((row) => ({
    title: songTitle(row.song),
    artist: songArtist(row.song),
    duration: Number(row.song.duration) || 0,
    playedAt: row.last_played_at || '',
  })).filter((row) => row.title);

  const byArtist = new Map();
  for (const row of scores) {
    const name = songArtist(row.song);
    if (!name || name === 'Unknown Artist') continue;
    byArtist.set(name, (byArtist.get(name) || 0) + (Number(row.play_count) || 0));
  }
  const artists = [...byArtist.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count }));

  const stats = scores
    .slice()
    .sort((a, b) => (Number(b.play_count) || 0) - (Number(a.play_count) || 0))
    .slice(0, 15)
    .map((row) => ({
      title: songTitle(row.song),
      artist: songArtist(row.song),
      playCount: Number(row.play_count) || 0,
      durationMs: (Number(row.play_count) || 0) * (Number(row.song && row.song.duration) || 0) * 1000,
    }))
    .filter((row) => row.title);

  const liked = [];
  const library = [];
  const seenLiked = new Set();
  const seenLibrary = new Set();
  for (const event of events.slice().sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())) {
    const song = event && event.song;
    if (!song) continue;
    const key = song.id || song.saavn_id || `${songTitle(song)}::${songArtist(song)}`;
    const pair = { title: songTitle(song), artist: songArtist(song) };
    if (!pair.title) continue;
    if (event.event_type === 'like' && !seenLiked.has(key)) {
      seenLiked.add(key);
      liked.push(pair);
    }
    if (event.event_type === 'playlist_add' && !seenLibrary.has(key)) {
      seenLibrary.add(key);
      library.push(pair);
    }
  }

  return {
    playlists: [],
    stats,
    history,
    artists,
    liked: liked.slice(0, 200),
    library: library.slice(0, 200),
    disliked: [],
  };
}

async function tasteFromStore(userId, deps = {}) {
  const storeMod = deps.store || store;
  if (!userId || typeof storeMod.getRecommendationTasteData !== 'function') {
    return { playlists: [], stats: [], history: [], artists: [], liked: [], library: [], disliked: [] };
  }
  const data = await storeMod
    .getRecommendationTasteData(userId, { hours: 24 * 30 }, { accessToken: deps.accessToken || null })
    .catch(() => null);
  return tasteFromStoreData(data);
}

async function invokeAI(prompt, systemPrompt, deps = {}, extraOptions = {}) {
  const options = { caller: 'legacyDailyMixes', ...extraOptions };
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

async function generateLegacyDailyMixes(input = {}, deps = {}) {
  const saavnClient = deps.saavn || saavn;
  const mixFeedback = deps.mixFeedback || null;
  const avoidedKeywords = Array.isArray(mixFeedback && (mixFeedback.avoidedKeywords || mixFeedback.keywords))
    ? (mixFeedback.avoidedKeywords || mixFeedback.keywords)
    : [];
  const deadline = createRequestDeadline({
    signal: deps.signal || null,
    deadlineMs: deps.deadlineMs ?? null,
    budgetMs: deps.budgetMs || DEFAULT_MIXES_BUDGET_MS,
  });

  if (deadline.isAborted()) {
    return { mixes: [], degraded: true, degradationReason: 'aborted' };
  }

  const taste = hasTasteSignals(input.taste)
    ? input.taste
    : await tasteFromStore(input.userId, deps);

  if (deadline.isAborted()) {
    return { mixes: [], degraded: true, degradationReason: 'aborted' };
  }

  const { prompt, systemPrompt } = buildPrompt(taste, { language: input.language, mixFeedback });
  const aiStageMax = Math.min(LEGACY_MIXES_AI_STAGE_MAX_MS, Math.max(250, Math.floor(deadline.remainingMs() * 0.45)));
  const aiStage = deadline.createStageController(aiStageMax);
  let aiResult = null;
  let parsed = null;
  let aiTimedOut = false;
  try {
    if (aiStage.timeoutMs > 0) {
      aiResult = await raceWithSignal(
        Promise.resolve().then(() => invokeAI(prompt, systemPrompt, deps, {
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
    return { mixes: [], source: 'fallback', degraded: true, degradationReason: 'aborted', fallbackReason: 'aborted' };
  }

  let playlists = parsed && Array.isArray(parsed.playlists) ? parsed.playlists : [];
  playlists = playlists
    .filter((playlist) => playlist && Array.isArray(playlist.songs) && playlist.songs.length > 0)
    .slice(0, LEGACY_MIX_COUNT);

  let source = 'ai';
  let degraded = false;
  let degradationReason = null;
  let fallbackReason = null;
  const hydrationMeta = { truncatedByDeadline: false, aborted: false };
  const reserveMs = Math.min(HYDRATION_RESERVE_MS, Math.floor(deadline.budgetMs * 0.15));

  let mixes = playlists.length > 0
    ? await hydratePlaylists(playlists, saavnClient, {
        signal: deadline.signal,
        deadlineMs: deadline.deadlineMs,
        reserveMs,
        meta: hydrationMeta,
        avoidedKeywords,
      })
    : [];

  if (hydrationMeta.truncatedByDeadline) {
    degraded = true;
    degradationReason = 'deadline_budget';
  }

  if (mixes.length === 0 && !deadline.isAborted()) {
    source = 'fallback';
    degraded = true;
    degradationReason = aiTimedOut ? 'ai_timeout' : 'ai_fallback';
    fallbackReason = (aiResult && aiResult.reason) || (aiTimedOut ? 'timeout' : (playlists.length > 0 ? 'hydration_empty' : 'empty_response'));
    if (!deadline.isExpired(150)) {
      const fallbackReserveMs = Math.min(250, Math.floor(deadline.budgetMs * 0.08));
      mixes = await hydratePlaylists(FALLBACK_PLAYLISTS, saavnClient, {
        signal: deadline.signal,
        deadlineMs: deadline.deadlineMs,
        reserveMs: fallbackReserveMs,
        avoidedKeywords,
      });
      if (mixes.length === 0 && avoidedKeywords.length > 0 && !deadline.isAborted() && !deadline.isExpired(150)) {
        mixes = await hydratePlaylists(FALLBACK_PLAYLISTS, saavnClient, {
          signal: deadline.signal,
          deadlineMs: deadline.deadlineMs,
          reserveMs: fallbackReserveMs,
        });
      }
    }
  }

  const result = {
    mixes: mixes.map((mix, index) => ({ ...mix, key: `daily-mix-${index + 1}` })),
    source,
    degraded,
  };
  if (degraded) {
    result.degraded = true;
    result.degradationReason = degradationReason || 'degraded';
    if (fallbackReason) result.fallbackReason = fallbackReason;
  }
  return result;
}

module.exports = {
  LEGACY_MIX_COUNT,
  SYSTEM_PROMPT,
  FALLBACK_PLAYLISTS,
  buildPrompt,
  hasTasteSignals,
  hydratePlaylists,
  tasteFromStoreData,
  generateLegacyDailyMixes,
};
