'use strict';

const { callAIWithMeta } = require('./aiClient');
const { fetchLyrics } = require('./lyricsService');
const saavnClient = require('./saavnClient');

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_HISTORY_SECONDS = 7;
const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const LYRICS_TIMEOUT_MS = 2500;
const CLOUD_STATS_TIMEOUT_MS = 2000;

const MATCH_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'with',
  'by', 'from', 'feat', 'ft', 'featuring', 'remix', 'version', 'edit', 'mix',
  'original', 'official', 'audio', 'video', 'song', 'track', 'live', 'radio',
]);

const CUE_SYSTEM_PROMPT = [
  "You are Cue, an expert live DJ inside D'Tunes paired with Automix (which smoothly transitions even across different tempos).",
  'Your #1 job is simple: play genuinely great, memorable songs that nail the user\'s prompt, mood, and personal taste.',
  'CRITICAL RULE: NEVER skip, reject, or compromise on a great vibe-matching song just because its BPM or beat differs from the previous song. Automix handles tempo transitions; Cue decides WHICH great song to play and WHERE to transition.',
  'Music has NO language bias: blend tracks naturally across languages whenever the mood, energy, or user taste fits.',
  'Pacing modes: "dj_cut" (default — tight 65-120s DJ-set cuts hitting the main verse & chorus, exiting before slow outros), "rapid" (45-75s high-energy hook-to-hook cuts), "full" (play full tracks, trimming only dead intros/outros). Always honor prompt overrides like "play this full", "let it finish", or "rapid mix".',
  'Track 1 (start_session) ALWAYS starts cleanly at entry_sec: 0 ("Full Intro"). From Track 2 onward (wake), jump straight into the best part of the incoming track (main verse, hook, chorus, or drop — e.g. entry_sec 15-65s with a clear entry_label like "Chorus", "Hook", "Verse 1", "Drop") instead of slow intros, unless the intro is iconic or mode is "full".',
  'When the user steers live mid-song (userRequest), automatically infer their intent and pick the right action:',
  '- "finish_phrase_transition": default for mood/vibe pivots ("bring in Hindi", "more chill", "higher energy") — finish the current musical phrase in ~8-14s (set exit_sec = currentTimeSec + 10) and let Automix blend smoothly into the new track.',
  '- "update_next_only": when the user wants to keep the current song playing ("play this full", "let this finish", "after this play...", "next song...") — keep currentTrack going and update only the queued next track.',
  '- "immediate_transition": ONLY when the user explicitly asks to skip or drop right now ("skip", "drop now", "change right now").',
  'Always provide next_track_query PLUS 4 distinct backup_track_queries of real, widely available songs in plain "Artist - Song Title" format (no extra notes or parentheses).',
  'Never repeat any song listed in alreadyPlayedInSession, currentTrack, vetoedTracks, or dislikedTracks.',
  'Use provided timestamped lyrics (when available) to time clean phrase exits and hook entries.',
  'Always output strictly valid JSON with no markdown fences and no extra commentary.',
].join(' ');

const CUE_PROMPTS_SYSTEM_PROMPT = [
  "You are Cue inside D'Tunes. Generate 5 short, inspiring live DJ prompt suggestions tailored specifically to the listener's real library, playlists, top artists, recent history, and time of day.",
  'Each suggestion must have a short clickable chip "label" (2-4 words) and a rich natural-language "prompt" (6-14 words) that the user can launch immediately.',
  'Mix familiar comfort vibes (referencing their real top artists, playlists, or genres/languages) with 1-2 fresh discovery angles. Never mention disliked songs.',
  'Output strictly valid JSON: {"suggestions":[{"label":"...","prompt":"..."}]} with no markdown fences.',
].join(' ');

function toFiniteNumber(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function clampPct(val) {
  return Math.max(0, Math.min(100, Math.round(toFiniteNumber(val, 0) * 100) / 100));
}

function normalizeTrackKey(title = '', artist = '') {
  return `${String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}::${String(artist || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;
}

function resolvePacingMode(rawMode = '', promptText = '') {
  const text = String(promptText || '').toLowerCase();
  if (/\b(play\s+(?:this\s+)?full|full\s+song|full\s+track|let\s+(?:this|it)\s+finish|don'?t\s+cut|no\s+cuts)\b/i.test(text)) {
    return 'full';
  }
  if (/\b(rapid|fast\s+cut|quick\s+mix|mashup|short\s+cut|speed\s+mix)\b/i.test(text)) {
    return 'rapid';
  }
  if (/\b(dj\s+cut|tight\s+cut|tighter\s+cut|dj\s+set)\b/i.test(text)) {
    return 'dj_cut';
  }
  const normalized = String(rawMode || '').trim().toLowerCase();
  if (normalized === 'full' || normalized === 'rapid' || normalized === 'dj_cut') {
    return normalized;
  }
  return 'dj_cut';
}

function inferSteeringFallbackAction(userRequest = '') {
  const text = String(userRequest || '').toLowerCase().trim();
  if (!text) return 'schedule_transition';
  if (/\b(skip|drop\s+now|change\s+(?:right\s+)?now|immediately|right\s+now|cut\s+now)\b/i.test(text)) {
    return 'immediate_transition';
  }
  if (/\b(play\s+(?:this\s+)?full|let\s+(?:this|it)\s+finish|after\s+this|next\s+song|next\s+track|queue\s+next|up\s+next|keep\s+this)\b/i.test(text)) {
    return 'update_next_only';
  }
  return 'finish_phrase_transition';
}

function withTimeout(promise, timeoutMs, fallbackValue = null) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallbackValue), timeoutMs);
    }),
  ]);
}

function sanitizeTrackQuery(raw = '') {
  let clean = String(raw || '').trim();
  if (!clean) return '';
  clean = clean.replace(/^["'`•\-\d.)\s]+/, '').replace(/["'`]+$/, '').trim();
  clean = clean.replace(/\((?:track\s*\d|never\s+repeat|backup\s+song|open\s+the\s+set)[^)]*\)/gi, '').trim();
  clean = clean.replace(/\s+/g, ' ').trim();
  return clean;
}

function tokenizeForMatch(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !MATCH_STOPWORDS.has(tok));
}

function scoreTrackMatch(query, track) {
  if (!query || !track) return { accepted: false, score: 0 };
  const clean = sanitizeTrackQuery(query);
  const titleTokens = new Set(tokenizeForMatch(track.title));
  const artistTokens = new Set(tokenizeForMatch(track.artist));
  const combinedTokens = new Set([...titleTokens, ...artistTokens]);

  const parts = clean.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    const reqArtistTokens = tokenizeForMatch(parts[0]);
    const reqTitleTokens = tokenizeForMatch(parts.slice(1).join(' '));
    const titleHits = reqTitleTokens.filter((t) => titleTokens.has(t)).length;
    const artistHits = reqArtistTokens.filter((t) => artistTokens.has(t) || combinedTokens.has(t)).length;
    const titleRatio = reqTitleTokens.length > 0 ? titleHits / reqTitleTokens.length : 0;
    const artistRatio = reqArtistTokens.length > 0 ? artistHits / reqArtistTokens.length : 0;

    const accepted = (
      (titleRatio >= 0.5 && artistHits >= 1) ||
      (titleRatio >= 0.75 && reqTitleTokens.length >= 2 && (reqArtistTokens.length === 0 || artistHits >= 1)) ||
      (reqTitleTokens.length === 1 && titleHits === 1 && artistHits >= 1)
    );
    const score = titleRatio * 0.65 + artistRatio * 0.35;
    return { accepted, score };
  }

  const reqTokens = tokenizeForMatch(clean);
  if (reqTokens.length === 0) return { accepted: true, score: 0.5 };
  const hits = reqTokens.filter((t) => combinedTokens.has(t)).length;
  const ratio = hits / reqTokens.length;
  return { accepted: ratio >= 0.5, score: ratio };
}

async function fetchCloudSongStats(userId, accessToken, fetchImpl = fetch, signal = null) {
  if (!userId || !accessToken) return [];
  const baseUrl = String(process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const apiKey = String(process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!apiKey) return [];
  try {
    const url = `${baseUrl}/rest/v1/dtunes_song_stats?user_id=eq.${encodeURIComponent(userId)}&order=updated_at.desc&limit=250`;
    const resp = await withTimeout(
      fetchImpl(url, {
        method: 'GET',
        headers: {
          apikey: apiKey,
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json',
        },
        ...(signal ? { signal } : {}),
      }),
      CLOUD_STATS_TIMEOUT_MS,
      null
    );
    if (!resp || !resp.ok) return [];
    const rows = await resp.json();
    return Array.isArray(rows) ? rows : [];
  } catch (_) {
    return [];
  }
}

function normalizeSongStat(entry = {}) {
  const playCount = Math.max(0, Math.round(toFiniteNumber(entry.playCount ?? entry.play_count, 0)));
  const timesRecommendedNew = Math.max(0, Math.round(toFiniteNumber(entry.timesRecommendedNew ?? entry.times_recommended_new, 0)));
  const timesPlayedFromRec = Math.max(0, Math.round(toFiniteNumber(entry.timesPlayedFromRec ?? entry.times_played_from_rec, 0)));
  return {
    id: String(entry.id || entry.song_id || entry.saavn_id || '').trim(),
    title: String(entry.title || entry.name || '').trim(),
    artist: String(entry.artist || entry.primary_artists || '').trim(),
    album: String(entry.album || '').trim(),
    inLibrary: Boolean(entry.inLibrary ?? entry.in_library),
    isLiked: Boolean(entry.isLiked ?? entry.is_liked),
    playCount,
    avgCompletionPct: clampPct(entry.avgCompletionPct ?? entry.avg_completion_pct),
    timesRecommendedNew,
    timesPlayedFromRec,
    conversionRate: timesRecommendedNew > 0
      ? Math.round((timesPlayedFromRec / timesRecommendedNew) * 1000) / 1000
      : null,
  };
}

function mergeSongStats(localStats = [], cloudStats = []) {
  const byId = new Map();
  for (const item of [...cloudStats, ...localStats]) {
    const norm = normalizeSongStat(item);
    if (!norm.id && !norm.title) continue;
    const key = norm.id || norm.title.toLowerCase();
    const prev = byId.get(key);
    if (!prev) {
      byId.set(key, norm);
    } else {
      byId.set(key, {
        ...prev,
        ...norm,
        inLibrary: prev.inLibrary || norm.inLibrary,
        isLiked: prev.isLiked || norm.isLiked,
        playCount: Math.max(prev.playCount, norm.playCount),
        timesRecommendedNew: Math.max(prev.timesRecommendedNew, norm.timesRecommendedNew),
        timesPlayedFromRec: Math.max(prev.timesPlayedFromRec, norm.timesPlayedFromRec),
      });
    }
  }
  return Array.from(byId.values());
}

function normalizeTasteProfile(taste = {}) {
  if (!taste || typeof taste !== 'object') {
    return { playlists: [], artists: [], liked: [], library: [], history: [], stats: [], disliked: [] };
  }
  const toPairList = (arr, limit) => (Array.isArray(arr) ? arr : [])
    .filter((x) => x && (x.title || x.name))
    .slice(0, limit)
    .map((x) => ({
      title: String(x.title || x.name || '').trim(),
      artist: String(x.artist || x.primary_artists || '').trim(),
    }))
    .filter((x) => x.title);

  const playlists = (Array.isArray(taste.playlists) ? taste.playlists : [])
    .filter((p) => p && p.name)
    .slice(0, 10)
    .map((p) => ({
      name: String(p.name).trim(),
      count: Number(p.count) || (Array.isArray(p.songs) ? p.songs.length : 0),
      songs: toPairList(p.songs, 6),
    }));

  const artists = (Array.isArray(taste.artists) ? taste.artists : [])
    .filter((a) => a && a.name)
    .slice(0, 12)
    .map((a) => ({
      name: String(a.name).trim(),
      count: Number(a.count) || 1,
    }));

  return {
    playlists,
    artists,
    liked: toPairList(taste.liked, 30),
    library: toPairList(taste.library, 30),
    history: toPairList(taste.history, 20),
    stats: toPairList(taste.stats, 15),
    disliked: toPairList(taste.disliked, 40),
  };
}

function buildDailyMixSnapshot(input = {}) {
  const rawStats = Array.isArray(input.songStats) ? input.songStats : [];
  const stats = rawStats.map(normalizeSongStat).filter((s) => s.title || s.id);

  const librarySongs = stats.filter((s) => s.inLibrary);
  const likedSongs = stats.filter((s) => s.isLiked);
  const discoveryTracked = stats.filter((s) => s.timesRecommendedNew > 0);
  const totalRecommendedNew = discoveryTracked.reduce((acc, s) => acc + s.timesRecommendedNew, 0);
  const totalPlayedFromRec = discoveryTracked.reduce((acc, s) => acc + s.timesPlayedFromRec, 0);

  return {
    minHistorySeconds: MIN_HISTORY_SECONDS,
    languagePolicy: 'agnostic_no_single_language_bias',
    counts: {
      library: librarySongs.length,
      liked: likedSongs.length,
      trackedDiscovery: discoveryTracked.length,
      totalRecommendedNew,
      totalPlayedFromRec,
      overallDiscoveryConversion: totalRecommendedNew > 0
        ? Math.round((totalPlayedFromRec / totalRecommendedNew) * 1000) / 1000
        : null,
    },
    breadAndButter: stats
      .filter((s) => s.inLibrary || s.isLiked || s.playCount > 0)
      .sort((a, b) => (b.isLiked ? 2 : 0) + b.playCount - ((a.isLiked ? 2 : 0) + a.playCount))
      .slice(0, 80),
    discoveryFeedback: discoveryTracked
      .sort((a, b) => b.timesRecommendedNew - a.timesRecommendedNew)
      .slice(0, 40),
  };
}

function buildAutoplaySnapshot(input = {}, nowMs = Date.now()) {
  const cutoffMs = nowMs - DAY_MS;
  const rawHistory = Array.isArray(input.history) ? input.history : [];
  const recentHistory = rawHistory
    .filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const playSec = toFiniteNumber(item.playDurationSeconds ?? item.play_duration_seconds ?? item.playedSeconds, MIN_HISTORY_SECONDS);
      if (playSec < MIN_HISTORY_SECONDS) return false;
      const ts = item.playedAt ?? item.played_at ?? item.timestamp ?? item.created_at;
      if (!ts) return false;
      const parsedMs = typeof ts === 'number' ? ts : Date.parse(String(ts));
      return Number.isFinite(parsedMs) && parsedMs >= cutoffMs;
    })
    .map((item) => ({
      id: String(item.id || item.song_id || item.saavn_id || '').trim(),
      title: String(item.title || item.name || '').trim(),
      artist: String(item.artist || item.primary_artists || '').trim(),
      playedAt: item.playedAt || item.played_at || item.timestamp || item.created_at,
      avgCompletionPct: clampPct(item.completionPct ?? item.avgCompletionPct ?? item.progress_ratio * 100),
    }))
    .slice(0, 40);

  const sessionHistory = (Array.isArray(input.sessionHistory) ? input.sessionHistory : [])
    .filter((s) => s && (s.title || s.name || s.id))
    .map((s) => ({
      id: String(s.id || s.saavn_id || '').trim(),
      title: String(s.title || s.name || '').trim(),
      artist: String(s.artist || s.primary_artists || '').trim(),
    }))
    .slice(0, 30);

  return {
    windowHours: 24,
    activeSource: input.activePlaylist || input.source || null,
    recentHistory,
    sessionHistory,
  };
}

function formatLyricsForPrompt(lyricsObj, maxLines = 48) {
  if (!lyricsObj || !Array.isArray(lyricsObj.lines) || lyricsObj.lines.length === 0) {
    return null;
  }
  const lines = lyricsObj.lines
    .filter((l) => l && l.text && String(l.text).trim())
    .slice(0, maxLines)
    .map((l) => `[${Math.floor(l.time)}s] ${String(l.text).trim()}`);
  return lines.length > 0 ? lines.join('\n') : null;
}

async function safeFetchLyrics(title, artist) {
  if (!title) return null;
  try {
    return await withTimeout(fetchLyrics(title, artist || ''), LYRICS_TIMEOUT_MS, null);
  } catch (_) {
    return null;
  }
}

function normalizeResolvedTrack(t) {
  if (!t || typeof t !== 'object') return null;
  const id = String(t.id || t.saavn_id || '').trim();
  const title = String(t.title || t.name || '').trim();
  const artist = String(t.artist || t.primary_artists || t.primaryArtists || '').trim();
  const url = String(t.url || t.play_url || t.download_url || '').trim();
  const img = String(t.img || t.image_url || '').trim();
  const duration = Math.max(0, Math.round(toFiniteNumber(t.duration ?? t.duration_seconds, 0)));
  if (!title || !url) return null;
  return {
    id,
    saavn_id: id,
    title,
    name: title,
    artist,
    primary_artists: artist,
    album: String(t.album || '').trim(),
    duration,
    url,
    play_url: url,
    img,
    image_url: img,
    language: String(t.language || '').trim(),
  };
}

function buildExcludedSets(sessionPlayed = [], currentTrack = null, dislikedTracks = [], vetoedTracks = []) {
  const ids = new Set();
  const keys = new Set();
  const all = [
    ...(Array.isArray(sessionPlayed) ? sessionPlayed : []),
    ...(Array.isArray(dislikedTracks) ? dislikedTracks : []),
    ...(Array.isArray(vetoedTracks) ? vetoedTracks : []),
  ];
  if (currentTrack && typeof currentTrack === 'object') all.push(currentTrack);
  for (const item of all) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || item.saavn_id || '').trim();
    if (id) ids.add(id);
    const title = String(item.title || item.name || '').trim();
    const artist = String(item.artist || item.primary_artists || '').trim();
    if (title) keys.add(normalizeTrackKey(title, artist));
  }
  return { ids, keys };
}

function isExcludedTrack(track, excluded) {
  if (!track || !excluded) return false;
  if (track.id && excluded.ids.has(track.id)) return true;
  if (track.title && excluded.keys.has(normalizeTrackKey(track.title, track.artist))) return true;
  return false;
}

async function safeResolveTrack(query, options = {}) {
  const cleanQuery = sanitizeTrackQuery(query);
  if (!cleanQuery || typeof saavnClient.searchSongs !== 'function') return null;
  const excluded = options.excluded || null;
  const strictMatch = Boolean(options.strictMatch);
  try {
    const res = await saavnClient.searchSongs(cleanQuery, 6, {
      signal: options.signal,
      deadlineMs: options.deadlineMs,
    });
    const list = Array.isArray(res) ? res : (Array.isArray(res?.results) ? res.results : []);
    let bestCandidate = null;
    let bestScore = -1;

    for (const raw of list) {
      const normalized = normalizeResolvedTrack(raw);
      if (!normalized) continue;
      if (excluded && isExcludedTrack(normalized, excluded)) continue;

      if (!strictMatch) {
        return normalized;
      }

      const { accepted, score } = scoreTrackMatch(cleanQuery, normalized);
      if (accepted && score > bestScore) {
        bestCandidate = normalized;
        bestScore = score;
      }
    }
    return bestCandidate;
  } catch (_) {
    return null;
  }
}

async function resolveCandidateTrack(queries = [], options = {}) {
  const resolveFn = options.resolveTrack || safeResolveTrack;
  const seen = new Set();
  for (const rawQuery of queries) {
    const q = sanitizeTrackQuery(rawQuery);
    if (!q) continue;
    const lower = q.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    const track = await resolveFn(q, options);
    if (track && (!options.excluded || !isExcludedTrack(track, options.excluded))) {
      return track;
    }
  }
  return null;
}

function extractCleanSearchQuery(promptText = '') {
  const raw = String(promptText || '').trim();
  if (!raw) return '';
  const quoted = raw.match(/["']([^"']{2,60})["']/);
  if (quoted && quoted[1]) return quoted[1].trim();
  const cleaned = raw
    .replace(/\b(play|songs?|tracks?|matching|my|playlist|vibe|vibes|plus|new|gems?|tailored|to|taste|build|a|set|around|similar|standout|fresh|discoveries|with|and|the|for|me)\b/gi, ' ')
    .replace(/[^a-zA-Z0-9\s&-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length >= 2 ? cleaned : raw;
}

function buildFallbackQueries({ moodPrompt, userRequest, snapshot, taste, currentTrack }) {
  const queries = [];
  if (userRequest) {
    const cleanReq = extractCleanSearchQuery(userRequest);
    if (cleanReq) queries.push(cleanReq);
    if (cleanReq !== userRequest) queries.push(userRequest);
  }
  if (moodPrompt) {
    const cleanMood = extractCleanSearchQuery(moodPrompt);
    if (cleanMood) queries.push(cleanMood);
    if (cleanMood !== moodPrompt) queries.push(moodPrompt);
  }
  const liked = Array.isArray(taste?.liked) ? taste.liked : [];
  for (const item of liked.slice(0, 4)) {
    if (item.title && item.artist) queries.push(`${item.artist} - ${item.title}`);
  }
  const favorites = Array.isArray(snapshot?.breadAndButter) ? snapshot.breadAndButter : [];
  for (const fav of favorites.slice(0, 5)) {
    if (fav.title && fav.artist) queries.push(`${fav.artist} - ${fav.title}`);
    else if (fav.artist) queries.push(fav.artist);
  }
  if (currentTrack?.artist) {
    queries.push(`${currentTrack.artist} top songs`);
  }
  queries.push('The Weeknd Blinding Lights', 'Arijit Singh Kesariya', 'Dua Lipa Levitating');
  return queries;
}

function clampTimingToDuration(decision, durationSec, options = {}) {
  const dur = Math.max(45, Math.round(toFiniteNumber(durationSec, 210)));
  const mode = options.pacingMode || null;
  const currentTime = Math.max(0, Math.round(toFiniteNumber(options.currentTime, 0)));

  if (decision.action === 'finish_phrase_transition' && options.isCurrentTrack) {
    const minPhraseExit = Math.min(dur - 8, currentTime + 7);
    const maxPhraseExit = Math.min(dur - 8, Math.max(minPhraseExit, currentTime + 16));
    const safeExit = Math.max(minPhraseExit, Math.min(maxPhraseExit, decision.exit_sec || (currentTime + 10)));
    return {
      ...decision,
      exit_sec: safeExit,
      wake_up_at_sec: Math.max(15, safeExit - 25),
    };
  }

  let minExit;
  let maxExit;
  let wakeLeadMin = 25;
  let wakeLeadMax = 50;

  if (mode === 'rapid') {
    minExit = Math.min(dur - 16, 45);
    maxExit = Math.min(dur - 12, Math.max(minExit + 10, 78));
    wakeLeadMin = 18;
    wakeLeadMax = 30;
  } else if (mode === 'dj_cut') {
    minExit = Math.min(dur - 18, 65);
    maxExit = Math.min(dur - 12, Math.max(minExit + 15, 125));
    wakeLeadMin = 25;
    wakeLeadMax = 40;
  } else if (mode === 'full') {
    minExit = dur >= 90 ? Math.min(dur - 15, Math.max(60, Math.round(dur * 0.72))) : Math.max(25, Math.round(dur * 0.65));
    maxExit = Math.max(minExit, dur - 12);
    wakeLeadMin = 25;
    wakeLeadMax = 50;
  } else {
    // Default backwards-compatible bounds
    minExit = dur >= 90 ? Math.min(dur - 15, Math.max(60, Math.round(dur * 0.55))) : Math.max(25, Math.round(dur * 0.6));
    maxExit = Math.max(minExit, dur - 12);
  }

  const safeExit = Math.max(minExit, Math.min(maxExit, decision.exit_sec));
  const maxWake = Math.max(15, safeExit - wakeLeadMin);
  const minWake = Math.max(15, Math.min(maxWake, safeExit - wakeLeadMax));
  const safeWake = Math.max(minWake, Math.min(maxWake, decision.wake_up_at_sec));
  return {
    ...decision,
    exit_sec: safeExit,
    wake_up_at_sec: safeWake,
  };
}

function computeNextTrackSchedule(nextTrackDuration, entrySec, pacingMode) {
  const dur = Math.max(45, Math.round(toFiniteNumber(nextTrackDuration, 210)));
  const safeEntry = Math.max(0, Math.min(Math.max(0, dur - 55), Math.round(toFiniteNumber(entrySec, 0))));
  const remainingAfterEntry = dur - safeEntry;
  let playSpan;
  if (pacingMode === 'rapid') {
    playSpan = Math.min(remainingAfterEntry - 12, 60);
  } else if (pacingMode === 'dj_cut') {
    playSpan = Math.min(remainingAfterEntry - 12, 95);
  } else {
    playSpan = remainingAfterEntry - 14;
  }
  const plannedExit = Math.max(safeEntry + 35, Math.min(dur - 12, Math.round(safeEntry + Math.max(35, playSpan))));
  const wakeLead = pacingMode === 'rapid' ? 22 : 30;
  const nextWake = Math.max(safeEntry + 15, plannedExit - wakeLead);
  return {
    entry_sec: safeEntry,
    next_exit_sec: plannedExit,
    next_wake_up_at_sec: nextWake,
  };
}

function normalizeCueDecision(raw, fallbackAction, currentDuration = 210, pacingMode = null) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const allowedActions = new Set([
    'start_session',
    'schedule_transition',
    'finish_phrase_transition',
    'update_next_only',
    'immediate_transition',
    'update_vibe',
    'stay_course',
  ]);
  const allowedStyles = new Set(['beat_first', 'lead_over_beat', 'acapella_echo', 'full_end_to_end']);

  const action = allowedActions.has(safe.action) ? safe.action : fallbackAction;
  const mixStyle = allowedStyles.has(safe.mix_style) ? safe.mix_style : 'full_end_to_end';
  const overlapBars = [4, 8, 16].includes(Number(safe.overlap_bars)) ? Number(safe.overlap_bars) : 8;
  const defaultExit = pacingMode === 'rapid'
    ? Math.min(currentDuration - 14, 62)
    : (pacingMode === 'dj_cut' ? Math.min(currentDuration - 16, 95) : Math.max(30, Math.round(currentDuration - 25)));
  const exitSec = Number.isFinite(Number(safe.exit_sec)) ? Math.max(10, Math.round(Number(safe.exit_sec))) : defaultExit;
  const entrySec = action === 'start_session'
    ? 0
    : (Number.isFinite(Number(safe.entry_sec)) ? Math.max(0, Math.round(Number(safe.entry_sec))) : 0);
  const wakeUpAtSec = Number.isFinite(Number(safe.wake_up_at_sec))
    ? Math.max(10, Math.round(Number(safe.wake_up_at_sec)))
    : Math.max(15, exitSec - 30);

  const backups = Array.isArray(safe.backup_track_queries)
    ? safe.backup_track_queries.map((q) => sanitizeTrackQuery(q)).filter(Boolean).slice(0, 5)
    : [];

  return clampTimingToDuration({
    action,
    next_track_query: sanitizeTrackQuery(safe.next_track_query || safe.track_query || ''),
    backup_track_queries: backups,
    exit_sec: exitSec,
    entry_sec: entrySec,
    entry_label: String(safe.entry_label || (entrySec === 0 ? 'Full Intro' : 'Key Hook')).trim(),
    mix_style: mixStyle,
    overlap_bars: overlapBars,
    wake_up_at_sec: wakeUpAtSec,
    dj_line: String(safe.dj_line || 'Cueing the next track...').trim(),
    reason: String(safe.reason || '').trim(),
  }, currentDuration, { pacingMode });
}

function buildFallbackPromptSuggestions(taste, snapshot, localHour) {
  const suggestions = [];
  const topArtists = (taste.artists || []).map((a) => a.name).filter(Boolean);
  const topPlaylists = (taste.playlists || []).map((p) => p.name).filter(Boolean);
  const topLiked = (taste.liked || []).concat(snapshot?.breadAndButter || []).filter((s) => s.title && s.artist);
  const hour = Number.isFinite(Number(localHour)) ? Number(localHour) : new Date().getHours();
  const timeVibe = hour >= 22 || hour < 5
    ? { label: 'Late Night', prompt: 'Late night chill vibes tailored to my taste' }
    : hour < 12
      ? { label: 'Morning Boost', prompt: 'Fresh morning energy blending my favorites with feel-good tracks' }
      : hour < 17
        ? { label: 'Afternoon Flow', prompt: 'Smooth afternoon flow matching my library vibe' }
        : { label: 'Evening Unwind', prompt: 'Golden hour unwind with warm, melodic tracks I love' };

  if (topArtists.length >= 2) {
    suggestions.push({
      label: `${topArtists[0].split(',')[0].trim()} Mix`,
      prompt: `Songs like ${topArtists[0]} and ${topArtists[1]} with fresh discoveries`,
    });
  } else if (topArtists.length === 1) {
    suggestions.push({
      label: `${topArtists[0].split(',')[0].trim()} Vibe`,
      prompt: `Build a set around ${topArtists[0]} and similar standout tracks`,
    });
  }

  if (topPlaylists.length >= 1) {
    const plName = topPlaylists[0].slice(0, 22);
    suggestions.push({
      label: plName,
      prompt: `Play songs matching my "${topPlaylists[0]}" playlist vibe plus new gems`,
    });
  }

  if (topLiked.length >= 1) {
    suggestions.push({
      label: 'Favorites + New',
      prompt: `Mix favorites like ${topLiked[0].title} with hidden gems in the same mood`,
    });
  }

  suggestions.push(timeVibe);
  suggestions.push({ label: 'High Energy', prompt: 'Upbeat, high-energy bangers across languages that fit my taste' });
  suggestions.push({ label: 'Deep Discovery', prompt: 'Surprise me with underrated gems I have never played before' });

  const deduped = [];
  const seen = new Set();
  for (const item of suggestions) {
    const key = item.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
    if (deduped.length >= 5) break;
  }
  return deduped;
}

async function suggestCuePrompts(body = {}, deps = {}) {
  const signal = deps.signal || null;
  const deadlineMs = Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : null;
  const taste = normalizeTasteProfile(body.taste);
  const localHour = Number.isFinite(Number(body.localHour)) ? Number(body.localHour) : null;

  const cloudStats = deps.accessToken && body.userId
    ? await fetchCloudSongStats(body.userId, deps.accessToken, deps.fetchImpl || fetch, signal)
    : [];
  const mergedBody = cloudStats.length ? { ...body, songStats: mergeSongStats(body.songStats || [], cloudStats) } : body;
  const snapshot = buildDailyMixSnapshot(mergedBody);
  const fallback = buildFallbackPromptSuggestions(taste, snapshot, localHour);

  const hasPersonalData = Boolean(
    taste.artists.length || taste.playlists.length || taste.liked.length ||
    taste.history.length || snapshot.breadAndButter.length
  );

  if (!hasPersonalData) {
    return { ok: true, source: 'local', degraded: false, suggestions: fallback };
  }

  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const userPrompt = JSON.stringify({
    localHour,
    topArtists: taste.artists.slice(0, 8),
    playlists: taste.playlists.slice(0, 6).map((p) => ({ name: p.name, sample: p.songs.slice(0, 3) })),
    likedSample: taste.liked.slice(0, 12),
    recentHistory: taste.history.slice(0, 10),
    topPlayed: snapshot.breadAndButter.slice(0, 12).map((s) => ({ title: s.title, artist: s.artist, playCount: s.playCount })),
    outputFormat: { suggestions: [{ label: '2-4 words', prompt: '6-14 word live DJ prompt' }] },
  });

  const aiResult = await callFn(userPrompt, CUE_PROMPTS_SYSTEM_PROMPT, {
    caller: 'cue_prompt_suggestions',
    temperature: 0.75,
    signal,
    deadlineMs,
  });

  const rawList = Array.isArray(aiResult?.data?.suggestions)
    ? aiResult.data.suggestions
    : (Array.isArray(aiResult?.data) ? aiResult.data : []);
  const cleaned = rawList
    .filter((item) => item && typeof item === 'object' && item.label && item.prompt)
    .map((item) => ({
      label: String(item.label).trim().slice(0, 32),
      prompt: String(item.prompt).trim().slice(0, 140),
    }))
    .filter((item) => item.label && item.prompt)
    .slice(0, 5);

  if (aiResult?.ok && cleaned.length >= 3) {
    return {
      ok: true,
      source: 'ai',
      degraded: false,
      provider: 'groq',
      model: aiResult.model || null,
      suggestions: cleaned,
    };
  }

  return {
    ok: true,
    source: 'fallback',
    degraded: true,
    fallbackReason: aiResult?.reason || 'prompt_suggestions_fallback',
    suggestions: fallback,
  };
}

async function startCueSession(body = {}, deps = {}) {
  const moodPrompt = String(body.moodPrompt || body.prompt || '').trim();
  const pacingMode = resolvePacingMode(body.pacingMode, moodPrompt);
  const tasteBalance = Math.max(0, Math.min(100, Math.round(toFiniteNumber(body.tasteBalance, 55))));
  const currentTrack = body.currentTrack && typeof body.currentTrack === 'object' ? body.currentTrack : null;
  const taste = normalizeTasteProfile(body.taste);
  const signal = deps.signal || null;
  const deadlineMs = Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : null;

  const cloudStats = deps.accessToken && body.userId
    ? await fetchCloudSongStats(body.userId, deps.accessToken, deps.fetchImpl || fetch, signal)
    : [];
  const mergedBody = cloudStats.length ? { ...body, songStats: mergeSongStats(body.songStats || [], cloudStats) } : body;
  const snapshot = buildDailyMixSnapshot(mergedBody);
  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const excluded = buildExcludedSets(body.sessionHistory || [], currentTrack, taste.disliked, body.vetoedTracks || []);

  const userPrompt = JSON.stringify({
    mode: 'start_session',
    pacingMode,
    moodPrompt: moodPrompt || 'Surprise me with a cohesive, great session that blends my taste with standout discoveries',
    tasteBalancePct: tasteBalance,
    priorityRule: 'The user moodPrompt strictly governs the genre, language, and vibe of every song. Use tasteProfile only to pick the best songs WITHIN that requested moodPrompt — NEVER override an explicit moodPrompt (like Bollywood Fusion) with unrelated songs from the user library. Never skip a great matching track just to match BPM or beat. Track 1 always enters at 0s.',
    ...(currentTrack && (currentTrack.title || currentTrack.name) ? {
      currentlyPlaying: {
        title: currentTrack.title || currentTrack.name || '',
        artist: currentTrack.artist || currentTrack.primary_artists || '',
      },
    } : {}),
    tasteProfile: {
      topArtists: taste.artists.slice(0, 8),
      playlists: taste.playlists.slice(0, 6).map((p) => ({ name: p.name, songs: p.songs.slice(0, 4) })),
      liked: taste.liked.slice(0, 15),
      recentHistory: taste.history.slice(0, 12),
      dislikedTracks: taste.disliked.slice(0, 20),
    },
    tasteSnapshot: {
      counts: snapshot.counts,
      topFavorites: snapshot.breadAndButter.slice(0, 20),
      discoveryFeedback: snapshot.discoveryFeedback.slice(0, 10),
    },
    outputSchema: {
      action: 'start_session',
      next_track_query: 'Artist - Song Title',
      backup_track_queries: ['Artist - Song 1', 'Artist - Song 2', 'Artist - Song 3', 'Artist - Song 4'],
      entry_sec: 0,
      entry_label: 'Full Intro',
      exit_sec: pacingMode === 'rapid' ? 62 : (pacingMode === 'dj_cut' ? 95 : 175),
      wake_up_at_sec: pacingMode === 'rapid' ? 38 : (pacingMode === 'dj_cut' ? 62 : 135),
      mix_style: 'full_end_to_end | beat_first | lead_over_beat | acapella_echo',
      overlap_bars: 8,
      dj_line: 'short 1-line status shown in Now Playing',
    },
  });

  const aiResult = await callFn(userPrompt, CUE_SYSTEM_PROMPT, {
    caller: 'cue_start_session',
    temperature: 0.72,
    signal,
    deadlineMs,
  });

  let decision = normalizeCueDecision(aiResult?.data, 'start_session', 210, pacingMode);
  const aiQueries = [decision.next_track_query, ...(decision.backup_track_queries || [])].filter(Boolean);
  let track = aiResult?.ok
    ? await resolveCandidateTrack(aiQueries, {
        resolveTrack: deps.resolveTrack,
        excluded,
        strictMatch: !deps.resolveTrack,
        signal,
        deadlineMs,
      })
    : null;

  let source = 'ai';
  let degraded = false;
  let fallbackReason = null;

  if (!track) {
    source = 'fallback';
    degraded = true;
    fallbackReason = aiResult?.ok ? 'track_unresolved' : (aiResult?.reason || 'ai_unavailable');
    const fallbackQueries = buildFallbackQueries({ moodPrompt, userRequest: '', snapshot, taste, currentTrack });
    track = await resolveCandidateTrack(fallbackQueries, {
      resolveTrack: deps.resolveTrack,
      excluded,
      strictMatch: false,
      signal,
      deadlineMs,
    });
    if (track) {
      decision = {
        ...decision,
        next_track_query: `${track.artist} - ${track.title}`,
        dj_line: moodPrompt ? `Curated for "${moodPrompt}"` : 'Spinning up your session...',
      };
    }
  }

  if (track && track.duration > 30) {
    decision = clampTimingToDuration(decision, track.duration, { pacingMode });
  }
  // Track 1 always opens cleanly from 0:00
  decision.entry_sec = 0;
  decision.entry_label = 'Full Intro';

  return {
    ok: Boolean(track),
    source,
    degraded,
    fallbackReason,
    provider: 'groq',
    model: aiResult?.model || null,
    dj: 'Cue',
    pacingMode,
    decision,
    track,
  };
}

async function wakeCueSession(body = {}, deps = {}) {
  const moodPrompt = String(body.moodPrompt || body.prompt || '').trim();
  const userRequest = String(body.userRequest || body.interrupt || '').trim();
  const pacingMode = resolvePacingMode(body.pacingMode, `${moodPrompt} ${userRequest}`);
  const trigger = userRequest ? 'user_interrupt' : 'scheduled_wakeup';
  const currentTrack = body.currentTrack || {};
  const currentTime = Math.max(0, Math.round(toFiniteNumber(body.currentTime, 0)));
  const currentDuration = Math.max(30, Math.round(toFiniteNumber(currentTrack.duration || body.duration, 210)));
  const sessionPlayed = Array.isArray(body.sessionHistory) ? body.sessionHistory.slice(0, 25) : [];
  const vetoedTracks = Array.isArray(body.vetoedTracks) ? body.vetoedTracks.slice(0, 20) : [];
  const taste = normalizeTasteProfile(body.taste);
  const signal = deps.signal || null;
  const deadlineMs = Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : null;

  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const fetchLyricsFn = deps.fetchLyrics || safeFetchLyrics;
  const excluded = buildExcludedSets(sessionPlayed, currentTrack, taste.disliked, vetoedTracks);

  const [lyrics, cloudStats] = await Promise.all([
    fetchLyricsFn(currentTrack.title || currentTrack.name || '', currentTrack.artist || ''),
    deps.accessToken && body.userId
      ? fetchCloudSongStats(body.userId, deps.accessToken, deps.fetchImpl || fetch, signal)
      : Promise.resolve([]),
  ]);

  const formattedLyrics = formatLyricsForPrompt(lyrics);
  const mergedBody = cloudStats.length ? { ...body, songStats: mergeSongStats(body.songStats || [], cloudStats) } : body;
  const snapshot = buildDailyMixSnapshot(mergedBody);
  const fallbackAction = inferSteeringFallbackAction(userRequest);

  const userPrompt = JSON.stringify({
    mode: 'wake',
    trigger,
    pacingMode,
    moodPrompt,
    userRequest: userRequest || null,
    priorityRule: 'The user moodPrompt and userRequest strictly govern the genre, language, and vibe of the next track — NEVER override them with unrelated library songs. Never skip a great matching track over BPM. Automix handles tempo transitions. Pick the best entry_sec (hook/chorus/drop) on nextTrack when in dj_cut or rapid mode.',
    currentTrack: {
      title: currentTrack.title || currentTrack.name || '',
      artist: currentTrack.artist || '',
      currentTimeSec: currentTime,
      durationSec: currentDuration,
      syncedLyrics: formattedLyrics,
    },
    alreadyPlayedInSession: sessionPlayed.map((s) => `${s.artist || ''} - ${s.title || s.name || ''}`.trim()),
    vetoedTracks: vetoedTracks.map((s) => `${s.artist || ''} - ${s.title || s.name || ''}`.trim()),
    tasteProfile: {
      topArtists: taste.artists.slice(0, 8),
      playlists: taste.playlists.slice(0, 5).map((p) => p.name),
      liked: taste.liked.slice(0, 12),
      dislikedTracks: taste.disliked.slice(0, 20),
    },
    topFavorites: snapshot.breadAndButter.slice(0, 15),
    discoveryFeedback: snapshot.discoveryFeedback.slice(0, 10),
    outputSchema: {
      action: 'schedule_transition | finish_phrase_transition | update_next_only | immediate_transition',
      next_track_query: 'Artist - Song Title',
      backup_track_queries: ['Artist - Song 1', 'Artist - Song 2', 'Artist - Song 3', 'Artist - Song 4'],
      exit_sec: fallbackAction === 'finish_phrase_transition' ? Math.min(currentDuration - 10, currentTime + 10) : Math.max(60, currentDuration - 25),
      entry_sec: pacingMode === 'full' ? 0 : 28,
      entry_label: pacingMode === 'full' ? 'Full Intro' : 'Chorus / Hook',
      mix_style: 'full_end_to_end | beat_first | lead_over_beat | acapella_echo',
      overlap_bars: 8,
      dj_line: 'short 1-line live cue status',
      reason: 'brief rationale',
    },
  });

  const aiResult = await callFn(userPrompt, CUE_SYSTEM_PROMPT, {
    caller: `cue_${trigger}`,
    temperature: 0.72,
    signal,
    deadlineMs,
  });

  let decision = normalizeCueDecision(aiResult?.data, fallbackAction, currentDuration, pacingMode);
  // Clamp exit_sec strictly to CURRENT track (respecting finish_phrase_transition window)
  decision = clampTimingToDuration(decision, currentDuration, {
    pacingMode,
    currentTime,
    isCurrentTrack: true,
  });

  const aiQueries = [decision.next_track_query, ...(decision.backup_track_queries || [])].filter(Boolean);
  let nextTrack = aiResult?.ok
    ? await resolveCandidateTrack(aiQueries, {
        resolveTrack: deps.resolveTrack,
        excluded,
        strictMatch: !deps.resolveTrack,
        signal,
        deadlineMs,
      })
    : null;

  let source = 'ai';
  let degraded = false;
  let fallbackReason = null;

  if (!nextTrack) {
    source = 'fallback';
    degraded = true;
    fallbackReason = aiResult?.ok ? 'track_unresolved' : (aiResult?.reason || 'ai_unavailable');
    const fallbackQueries = buildFallbackQueries({ moodPrompt, userRequest, snapshot, taste, currentTrack });
    nextTrack = await resolveCandidateTrack(fallbackQueries, {
      resolveTrack: deps.resolveTrack,
      excluded,
      strictMatch: false,
      signal,
      deadlineMs,
    });
    if (nextTrack) {
      decision = {
        ...decision,
        next_track_query: `${nextTrack.artist} - ${nextTrack.title}`,
        dj_line: userRequest ? `Steering toward "${userRequest}"` : `Queuing ${nextTrack.title} next`,
      };
    }
  }

  // Compute safe entry_sec and next-track wake schedule strictly against nextTrack.duration
  if (nextTrack && nextTrack.duration > 30) {
    const nextSchedule = computeNextTrackSchedule(nextTrack.duration, decision.entry_sec, pacingMode);
    decision.entry_sec = nextSchedule.entry_sec;
    decision.next_exit_sec = nextSchedule.next_exit_sec;
    decision.next_wake_up_at_sec = nextSchedule.next_wake_up_at_sec;
    decision.wake_up_at_sec = nextSchedule.next_wake_up_at_sec;
  }

  return {
    ok: Boolean(nextTrack),
    source,
    degraded,
    fallbackReason,
    provider: 'groq',
    model: aiResult?.model || null,
    dj: 'Cue',
    trigger,
    pacingMode,
    decision,
    nextTrack,
  };
}

module.exports = {
  DAY_MS,
  MIN_HISTORY_SECONDS,
  CUE_SYSTEM_PROMPT,
  resolvePacingMode,
  inferSteeringFallbackAction,
  sanitizeTrackQuery,
  scoreTrackMatch,
  normalizeTasteProfile,
  normalizeSongStat,
  buildDailyMixSnapshot,
  buildAutoplaySnapshot,
  normalizeCueDecision,
  clampTimingToDuration,
  computeNextTrackSchedule,
  resolveCandidateTrack,
  fetchCloudSongStats,
  mergeSongStats,
  suggestCuePrompts,
  startCueSession,
  wakeCueSession,
};
