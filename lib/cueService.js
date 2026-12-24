'use strict';

const { callAIWithMeta } = require('./aiClient');
const { fetchLyrics } = require('./lyricsService');
const saavnClient = require('./saavnClient');

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_HISTORY_SECONDS = 7;
const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';
const LYRICS_TIMEOUT_MS = 3500;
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
  'When given timestamped lyrics for both the current track and the locked next track (finalize_transition), carefully read both songs\' lyrics: choose exit_sec on the current song right after its spotlight section (main chorus/hook/peak) ends and before it starts to feel repetitive or boring, and choose entry_sec on the next song either at 0 (Full Intro) or just before its hooking/chorus part based on its lyrics.',
  'Maintain coherent multi-song set memory across turns via memory_note (brief 1-sentence note on the current vibe/arc and what comes next). Never mention "AI", "agent", "model", or "LLM" in dj_line — speak naturally as a live DJ.',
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

function formatLyricsForPrompt(lyricsObj, maxLines = 64) {
  if (!lyricsObj) return null;
  if (typeof lyricsObj === 'string') return lyricsObj.slice(0, 1800);
  const rawLines = Array.isArray(lyricsObj)
    ? lyricsObj
    : (Array.isArray(lyricsObj.lines) ? lyricsObj.lines : (Array.isArray(lyricsObj.syncedLyrics) ? lyricsObj.syncedLyrics : null));
  if (rawLines && rawLines.length > 0) {
    const lines = rawLines
      .filter((l) => l && l.text && String(l.text).trim())
      .slice(0, maxLines)
      .map((l) => `[${Math.floor(toFiniteNumber(l.time, 0))}s] ${String(l.text).trim()}`);
    if (lines.length > 0) return lines.join('\n');
  }
  if (lyricsObj.plainLyrics) return String(lyricsObj.plainLyrics).slice(0, 1400);
  return null;
}

function normalizeAgentMemory(raw = {}, defaults = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const toTrackSummary = (t) => {
    if (!t || typeof t !== 'object') return null;
    const title = String(t.title || t.name || '').trim();
    if (!title) return null;
    return {
      id: String(t.id || t.saavn_id || '').trim(),
      title,
      artist: String(t.artist || t.primary_artists || '').trim(),
      duration: Math.max(0, Math.round(toFiniteNumber(t.duration || t.duration_seconds, 0))),
      entrySec: Number.isFinite(Number(t.entrySec)) ? Math.round(Number(t.entrySec)) : undefined,
      exitSec: Number.isFinite(Number(t.exitSec)) ? Math.round(Number(t.exitSec)) : undefined,
      entryLabel: t.entryLabel ? String(t.entryLabel).slice(0, 40) : undefined,
      reason: t.reason ? String(t.reason).slice(0, 120) : undefined,
    };
  };
  const dedupeStrings = (arr, limit) => {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(arr) ? arr : []) {
      const s = String(item || '').trim();
      if (!s) continue;
      const k = s.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(s.slice(0, 160));
      if (out.length >= limit) break;
    }
    return out;
  };
  return {
    sessionId: String(src.sessionId || defaults.sessionId || `cue_${Date.now().toString(36)}`).slice(0, 64),
    originalPrompt: String(src.originalPrompt || defaults.originalPrompt || '').trim().slice(0, 240),
    activeDirectives: dedupeStrings(src.activeDirectives, 10),
    pacingMode: resolvePacingMode(src.pacingMode || defaults.pacingMode || 'dj_cut'),
    tasteBalance: Math.max(0, Math.min(100, Math.round(toFiniteNumber(src.tasteBalance ?? defaults.tasteBalance, 55)))),
    arcSummary: String(src.arcSummary || defaults.arcSummary || '').trim().slice(0, 320),
    playedTracks: (Array.isArray(src.playedTracks) ? src.playedTracks : [])
      .map(toTrackSummary)
      .filter(Boolean)
      .slice(-30),
    candidatePool: dedupeStrings(src.candidatePool, 8),
    lockedNextTrack: toTrackSummary(src.lockedNextTrack),
    vetoedTracks: dedupeStrings(src.vetoedTracks, 25),
    turnCount: Math.max(0, Math.round(toFiniteNumber(src.turnCount, 0))),
  };
}

function updateAgentMemory(memory, patch = {}) {
  const base = normalizeAgentMemory(memory);
  const next = {
    ...base,
    playedTracks: [...base.playedTracks],
    activeDirectives: [...base.activeDirectives],
    candidatePool: [...base.candidatePool],
    vetoedTracks: [...base.vetoedTracks],
    turnCount: base.turnCount + (patch.incrementTurn === false ? 0 : 1),
  };
  if (patch.originalPrompt && !next.originalPrompt) next.originalPrompt = String(patch.originalPrompt).trim().slice(0, 240);
  if (patch.pacingMode) next.pacingMode = resolvePacingMode(patch.pacingMode);
  if (Number.isFinite(Number(patch.tasteBalance))) next.tasteBalance = Math.max(0, Math.min(100, Math.round(Number(patch.tasteBalance))));
  if (patch.directive) {
    const d = String(patch.directive).trim().slice(0, 160);
    if (d && !next.activeDirectives.some((x) => x.toLowerCase() === d.toLowerCase())) {
      next.activeDirectives.push(d);
      if (next.activeDirectives.length > 10) next.activeDirectives.shift();
    }
  }
  if (patch.arcSummary) {
    next.arcSummary = String(patch.arcSummary).trim().slice(0, 320);
  }
  if (Array.isArray(patch.candidatePool) && patch.candidatePool.length > 0) {
    const cleaned = patch.candidatePool.map((q) => sanitizeTrackQuery(q)).filter(Boolean);
    if (cleaned.length > 0) next.candidatePool = [...new Set(cleaned)].slice(0, 8);
  }
  if (patch.playedTrack) {
    const t = patch.playedTrack;
    const entry = {
      id: String(t.id || t.saavn_id || '').trim(),
      title: String(t.title || t.name || '').trim(),
      artist: String(t.artist || t.primary_artists || '').trim(),
      duration: Math.max(0, Math.round(toFiniteNumber(t.duration || t.duration_seconds, 0))),
      entrySec: Number.isFinite(Number(patch.entrySec)) ? Math.round(Number(patch.entrySec)) : undefined,
      exitSec: Number.isFinite(Number(patch.exitSec)) ? Math.round(Number(patch.exitSec)) : undefined,
      entryLabel: patch.entryLabel ? String(patch.entryLabel).slice(0, 40) : undefined,
      reason: patch.reason ? String(patch.reason).slice(0, 120) : undefined,
    };
    if (entry.title) {
      const idx = next.playedTracks.findIndex((p) => (entry.id && p.id === entry.id) || normalizeTrackKey(p.title, p.artist) === normalizeTrackKey(entry.title, entry.artist));
      if (idx >= 0) next.playedTracks[idx] = { ...next.playedTracks[idx], ...entry };
      else next.playedTracks.push(entry);
      if (next.playedTracks.length > 30) next.playedTracks.shift();
    }
  }
  if ('lockedNextTrack' in patch) {
    const lt = patch.lockedNextTrack;
    next.lockedNextTrack = lt && (lt.title || lt.name) ? {
      id: String(lt.id || lt.saavn_id || '').trim(),
      title: String(lt.title || lt.name || '').trim(),
      artist: String(lt.artist || lt.primary_artists || '').trim(),
      duration: Math.max(0, Math.round(toFiniteNumber(lt.duration || lt.duration_seconds, 0))),
    } : null;
  }
  if (Array.isArray(patch.vetoedTracks)) {
    for (const v of patch.vetoedTracks) {
      const label = typeof v === 'string' ? v.trim() : `${v?.artist || ''} - ${v?.title || v?.name || ''}`.trim();
      if (label && !next.vetoedTracks.some((x) => x.toLowerCase() === label.toLowerCase())) {
        next.vetoedTracks.push(label.slice(0, 140));
      }
    }
    if (next.vetoedTracks.length > 25) next.vetoedTracks = next.vetoedTracks.slice(-25);
  }
  return next;
}

async function safeFetchLyrics(title, artist, duration = 0) {
  if (!title) return null;
  try {
    return await withTimeout(
      fetchLyrics({ track: title, artist: artist || '', duration: Number(duration) || 0 }),
      LYRICS_TIMEOUT_MS,
      null
    );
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
  const initialMemory = normalizeAgentMemory(body.agentMemory, {
    originalPrompt: moodPrompt,
    pacingMode,
    tasteBalance,
  });
  const excluded = buildExcludedSets(
    [...(body.sessionHistory || []), ...initialMemory.playedTracks],
    currentTrack,
    taste.disliked,
    [...(body.vetoedTracks || []), ...initialMemory.vetoedTracks]
  );

  const userPrompt = JSON.stringify({
    mode: 'start_session',
    pacingMode,
    moodPrompt: moodPrompt || 'Surprise me with a cohesive, great session that blends my taste with standout discoveries',
    tasteBalancePct: tasteBalance,
    priorityRule: 'The user moodPrompt strictly governs the genre, language, and vibe of every song. Use tasteProfile only to pick the best songs WITHIN that requested moodPrompt — NEVER override an explicit moodPrompt (like Bollywood Fusion) with unrelated songs from the user library. Never skip a great matching track just to match BPM or beat. Track 1 always enters at 0s. Also provide upcoming_options (3-4 distinct follow-up songs) and lock ONE best follow-up in locked_next_track_query that Cue will definitely play next unless interrupted.',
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
      next_track_query: 'Artist - Track 1 Title',
      backup_track_queries: ['Artist - Backup 1', 'Artist - Backup 2', 'Artist - Backup 3', 'Artist - Backup 4'],
      locked_next_track_query: 'Artist - Locked Track 2 Title (must differ from Track 1)',
      upcoming_options: ['Artist - Option 2', 'Artist - Option 3', 'Artist - Option 4'],
      entry_sec: 0,
      entry_label: 'Full Intro',
      exit_sec: pacingMode === 'rapid' ? 62 : (pacingMode === 'dj_cut' ? 95 : 175),
      wake_up_at_sec: pacingMode === 'rapid' ? 38 : (pacingMode === 'dj_cut' ? 62 : 135),
      mix_style: 'full_end_to_end | beat_first | lead_over_beat | acapella_echo',
      overlap_bars: 8,
      dj_line: 'short 1-line live DJ status (never mention AI or agent)',
      memory_note: '1-sentence set arc note for your own session memory',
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

  // Resolve the locked next track (Track 2) + keep candidate options in session memory
  const rawUpcoming = Array.isArray(aiResult?.data?.upcoming_options)
    ? aiResult.data.upcoming_options.map((q) => sanitizeTrackQuery(q)).filter(Boolean)
    : [];
  const lockedQuery = sanitizeTrackQuery(aiResult?.data?.locked_next_track_query || '');
  const track1Key = track ? normalizeTrackKey(track.title, track.artist) : '';
  const nextCandidates = [
    lockedQuery,
    ...rawUpcoming,
  ].filter((q) => {
    if (!q) return false;
    if (!track1Key) return true;
    const parts = q.split(/\s+[-–—]\s+/);
    const key = parts.length >= 2 ? normalizeTrackKey(parts.slice(1).join(' '), parts[0]) : '';
    return !key || key !== track1Key;
  });

  let lockedNextTrack = null;
  if (track && nextCandidates.length > 0) {
    const nextExcluded = buildExcludedSets(
      [...(body.sessionHistory || []), ...initialMemory.playedTracks, track],
      track,
      taste.disliked,
      [...(body.vetoedTracks || []), ...initialMemory.vetoedTracks]
    );
    lockedNextTrack = await resolveCandidateTrack(nextCandidates.slice(0, 5), {
      resolveTrack: deps.resolveTrack,
      excluded: nextExcluded,
      strictMatch: !deps.resolveTrack,
      signal,
      deadlineMs,
    });
    if (!lockedNextTrack) {
      const fbNext = buildFallbackQueries({ moodPrompt, userRequest: '', snapshot, taste, currentTrack: track });
      lockedNextTrack = await resolveCandidateTrack(fbNext.slice(0, 4), {
        resolveTrack: deps.resolveTrack,
        excluded: nextExcluded,
        strictMatch: false,
        signal,
        deadlineMs,
      });
    }
  }

  const candidateOptions = [...new Set([lockedQuery, ...rawUpcoming].filter(Boolean))].slice(0, 6);
  const agentMemory = updateAgentMemory(initialMemory, {
    originalPrompt: moodPrompt,
    pacingMode,
    tasteBalance,
    arcSummary: aiResult?.data?.memory_note || (moodPrompt ? `Live set exploring "${moodPrompt}"` : 'Cohesive live DJ set'),
    playedTrack: track,
    entrySec: 0,
    exitSec: decision.exit_sec,
    entryLabel: 'Full Intro',
    candidatePool: candidateOptions,
    lockedNextTrack,
  });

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
    lockedNextTrack,
    candidateOptions,
    agentMemory,
  };
}

async function finalizeCueTransition(body = {}, deps = {}) {
  const moodPrompt = String(body.moodPrompt || body.prompt || '').trim();
  const userRequest = String(body.userRequest || '').trim();
  const pacingMode = resolvePacingMode(body.pacingMode, `${moodPrompt} ${userRequest}`);
  const currentTrack = body.currentTrack && typeof body.currentTrack === 'object' ? body.currentTrack : null;
  const nextTrack = body.nextTrack && typeof body.nextTrack === 'object' ? body.nextTrack : null;
  if (!currentTrack || !nextTrack) {
    return {
      ok: false,
      source: 'local',
      degraded: true,
      fallbackReason: 'missing_tracks',
      dj: 'Cue',
      pacingMode,
      decision: null,
      nextTrack: nextTrack || null,
      agentMemory: normalizeAgentMemory(body.agentMemory, { originalPrompt: moodPrompt, pacingMode }),
    };
  }

  const currentTime = Math.max(0, Math.round(toFiniteNumber(body.currentTime, 0)));
  const currentDuration = Math.max(30, Math.round(toFiniteNumber(currentTrack.duration || body.duration, 210)));
  const nextDuration = Math.max(30, Math.round(toFiniteNumber(nextTrack.duration || nextTrack.duration_seconds, 210)));
  const signal = deps.signal || null;
  const deadlineMs = Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : null;
  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const fetchLyricsFn = deps.fetchLyrics || safeFetchLyrics;
  const memory = normalizeAgentMemory(body.agentMemory, {
    originalPrompt: moodPrompt,
    pacingMode,
  });

  // Load LRCLIB timestamped lyrics in parallel for BOTH current song and locked next song
  const [fetchedCurrentLyrics, fetchedNextLyrics] = await Promise.all([
    body.currentLyrics ? Promise.resolve(body.currentLyrics) : fetchLyricsFn(currentTrack.title || currentTrack.name || '', currentTrack.artist || ''),
    body.nextLyrics ? Promise.resolve(body.nextLyrics) : fetchLyricsFn(nextTrack.title || nextTrack.name || '', nextTrack.artist || ''),
  ]);

  const currentLyricsText = formatLyricsForPrompt(fetchedCurrentLyrics, 64);
  const nextLyricsText = formatLyricsForPrompt(fetchedNextLyrics, 64);

  const userPrompt = JSON.stringify({
    mode: 'finalize_transition',
    pacingMode,
    moodPrompt: moodPrompt || memory.originalPrompt || '',
    userRequest: userRequest || null,
    agentMemory: {
      originalPrompt: memory.originalPrompt,
      activeDirectives: memory.activeDirectives,
      arcSummary: memory.arcSummary,
      playedTracks: memory.playedTracks.slice(-10).map((t) => `${t.artist} - ${t.title}`),
      candidatePool: memory.candidatePool,
      vetoedTracks: memory.vetoedTracks.slice(-10),
    },
    currentTrack: {
      title: currentTrack.title || currentTrack.name || '',
      artist: currentTrack.artist || currentTrack.primary_artists || '',
      currentTimeSec: currentTime,
      durationSec: currentDuration,
      syncedLyrics: currentLyricsText,
    },
    lockedNextTrack: {
      title: nextTrack.title || nextTrack.name || '',
      artist: nextTrack.artist || nextTrack.primary_artists || '',
      durationSec: nextDuration,
      syncedLyrics: nextLyricsText,
    },
    timingInstructions: [
      'Read BOTH songs\' timestamped lyrics carefully.',
      'For currentTrack, pick exit_sec right after its spotlight section (main chorus/hook/bridge peak) finishes and before it starts to get repetitive or boring.',
      'For lockedNextTrack, decide whether to enter at 0s (Full Intro) or jump in right before its hooking/chorus part (entry_sec > 0 with entry_label like "Pre-Hook", "Chorus", "Hook", "Drop") based on its lyrics. In "full" pacingMode, keep entry_sec at 0 ("Full Intro").',
      'Keep exit_sec safely ahead of currentTimeSec (at least +10s) and inside currentTrack duration.',
    ].join(' '),
    outputSchema: {
      action: 'schedule_transition',
      confirmed: true,
      exit_sec: pacingMode === 'rapid' ? Math.min(currentDuration - 18, Math.max(currentTime + 15, 62)) : Math.min(currentDuration - 20, Math.max(currentTime + 18, 95)),
      entry_sec: pacingMode === 'full' ? 0 : 24,
      entry_label: pacingMode === 'full' ? 'Full Intro' : 'Pre-Hook',
      mix_style: 'full_end_to_end | beat_first | lead_over_beat | acapella_echo',
      overlap_bars: 8,
      dj_line: 'short natural DJ line about the upcoming blend (never mention AI or agent)',
      reason: 'brief lyric-based reason for exit & entry points',
      memory_note: 'updated 1-sentence arc note for session memory',
    },
  });

  const aiResult = await callFn(userPrompt, CUE_SYSTEM_PROMPT, {
    caller: 'cue_finalize_transition',
    temperature: 0.45,
    signal,
    deadlineMs,
  });

  const source = aiResult?.ok ? 'ai' : 'fallback';
  const degraded = !aiResult?.ok;
  let decision = normalizeCueDecision(aiResult?.data, 'schedule_transition', currentDuration, pacingMode);
  decision.next_track_query = `${nextTrack.artist || ''} - ${nextTrack.title || nextTrack.name || ''}`.trim();
  decision = clampTimingToDuration(decision, currentDuration, {
    pacingMode,
    currentTime,
    isCurrentTrack: true,
  });
  const nextSchedule = computeNextTrackSchedule(nextDuration, decision.entry_sec, pacingMode);
  decision.entry_sec = nextSchedule.entry_sec;
  decision.next_exit_sec = nextSchedule.next_exit_sec;
  decision.next_wake_up_at_sec = nextSchedule.next_wake_up_at_sec;
  decision.wake_up_at_sec = nextSchedule.next_wake_up_at_sec;

  const updatedMemory = updateAgentMemory(memory, {
    pacingMode,
    arcSummary: aiResult?.data?.memory_note || memory.arcSummary,
    playedTrack: currentTrack,
    exitSec: decision.exit_sec,
    reason: decision.reason,
    lockedNextTrack: nextTrack,
    incrementTurn: false,
  });

  return {
    ok: true,
    source,
    degraded,
    fallbackReason: degraded ? (aiResult?.reason || 'ai_unavailable') : null,
    provider: 'groq',
    model: aiResult?.model || null,
    dj: 'Cue',
    pacingMode,
    lyricsUsed: {
      current: Boolean(currentLyricsText),
      next: Boolean(nextLyricsText),
    },
    decision,
    nextTrack,
    agentMemory: updatedMemory,
  };
}

async function wakeCueSession(body = {}, deps = {}) {
  const moodPrompt = String(body.moodPrompt || body.prompt || '').trim();
  const userRequest = String(body.userRequest || body.interrupt || '').trim();
  const pacingMode = resolvePacingMode(body.pacingMode, `${moodPrompt} ${userRequest}`);
  const trigger = body.trigger || (userRequest ? 'user_interrupt' : 'scheduled_wakeup');
  const currentTrack = body.currentTrack || {};
  const currentTime = Math.max(0, Math.round(toFiniteNumber(body.currentTime, 0)));
  const currentDuration = Math.max(30, Math.round(toFiniteNumber(currentTrack.duration || body.duration, 210)));
  const sessionPlayed = Array.isArray(body.sessionHistory) ? body.sessionHistory.slice(0, 25) : [];
  const vetoedTracks = Array.isArray(body.vetoedTracks) ? body.vetoedTracks.slice(0, 20) : [];
  const taste = normalizeTasteProfile(body.taste);
  const signal = deps.signal || null;
  const deadlineMs = Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : null;
  const memory = normalizeAgentMemory(body.agentMemory, {
    originalPrompt: moodPrompt,
    pacingMode,
  });

  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const fetchLyricsFn = deps.fetchLyrics || safeFetchLyrics;
  const excluded = buildExcludedSets(
    [...sessionPlayed, ...memory.playedTracks],
    currentTrack,
    taste.disliked,
    [...vetoedTracks, ...memory.vetoedTracks]
  );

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
    agentMemory: {
      originalPrompt: memory.originalPrompt,
      activeDirectives: memory.activeDirectives,
      arcSummary: memory.arcSummary,
      candidatePool: memory.candidatePool,
      turnCount: memory.turnCount,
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
      next_track_query: 'Artist - Locked Next Song Title',
      backup_track_queries: ['Artist - Song 1', 'Artist - Song 2', 'Artist - Song 3', 'Artist - Song 4'],
      upcoming_options: ['Artist - Future Option 1', 'Artist - Future Option 2', 'Artist - Future Option 3'],
      memory_note: 'updated 1-sentence arc note for session memory',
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

  const rawUpcoming = Array.isArray(aiResult?.data?.upcoming_options)
    ? aiResult.data.upcoming_options.map((q) => sanitizeTrackQuery(q)).filter(Boolean)
    : [];
  const updatedMemory = updateAgentMemory(memory, {
    pacingMode,
    directive: userRequest || undefined,
    arcSummary: aiResult?.data?.memory_note || memory.arcSummary,
    playedTrack: currentTrack,
    candidatePool: rawUpcoming.length ? rawUpcoming : memory.candidatePool,
    lockedNextTrack: nextTrack,
    vetoedTracks,
  });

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
    lockedNextTrack: nextTrack,
    candidateOptions: rawUpcoming,
    agentMemory: updatedMemory,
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
  normalizeAgentMemory,
  updateAgentMemory,
  suggestCuePrompts,
  startCueSession,
  finalizeCueTransition,
  wakeCueSession,
};
