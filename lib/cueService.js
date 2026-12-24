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
  "You are Cue, an expert autonomous live DJ inside D'Tunes.",
  'Music has NO language bias: blend tracks seamlessly across languages whenever the mood, energy, groove, or user taste fits.',
  'You operate in two modes:',
  '1) start_session: Always begin Track 1 from the full start (entry_sec: 0) and schedule wake_up_at_sec ~35-45s before the best exit point.',
  '2) wake: You were woken up either on schedule near a transition point OR anytime by the user with a live request.',
  'Always provide next_track_query PLUS 4 distinct backup_track_queries of real, widely available songs in plain "Artist - Song Title" format (no extra notes or parentheses) so playback never stalls.',
  'Never repeat any song listed in alreadyPlayedInSession or the currentTrack.',
  'Use the provided timestamped lyrics (when available) to locate hooks, choruses, bridges, or drops. If lyrics are missing, choose clean phrase boundaries based on duration.',
  'Mix styles: "beat_first", "lead_over_beat", "acapella_echo", "full_end_to_end".',
  'Always output strictly valid JSON with no markdown fences and no extra commentary.',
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
  // Strip leaked schema instructions like "(Track 1 to open the set)" or "(never repeat...)"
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

    // Require strong title overlap AND at least partial artist overlap (or exact title match when artist is short)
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

function buildExcludedSets(sessionPlayed = [], currentTrack = null) {
  const ids = new Set();
  const keys = new Set();
  const all = [...(Array.isArray(sessionPlayed) ? sessionPlayed : [])];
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

function buildFallbackQueries({ moodPrompt, userRequest, snapshot, currentTrack }) {
  const queries = [];
  if (userRequest) queries.push(userRequest);
  if (moodPrompt) queries.push(moodPrompt);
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

function clampTimingToDuration(decision, durationSec) {
  const dur = Math.max(45, Math.round(toFiniteNumber(durationSec, 210)));
  const minExit = dur >= 90
    ? Math.min(dur - 15, Math.max(60, Math.round(dur * 0.55)))
    : Math.max(25, Math.round(dur * 0.6));
  const maxExit = Math.max(minExit, dur - 12);
  const safeExit = Math.max(minExit, Math.min(maxExit, decision.exit_sec));
  const maxWake = Math.max(15, safeExit - 25);
  const minWake = Math.max(15, Math.min(maxWake, safeExit - 50));
  const safeWake = Math.max(minWake, Math.min(maxWake, decision.wake_up_at_sec));
  return {
    ...decision,
    exit_sec: safeExit,
    wake_up_at_sec: safeWake,
  };
}

function normalizeCueDecision(raw, fallbackAction, currentDuration = 210) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const allowedActions = new Set([
    'start_session',
    'schedule_transition',
    'immediate_transition',
    'update_vibe',
    'stay_course',
  ]);
  const allowedStyles = new Set(['beat_first', 'lead_over_beat', 'acapella_echo', 'full_end_to_end']);

  const action = allowedActions.has(safe.action) ? safe.action : fallbackAction;
  const mixStyle = allowedStyles.has(safe.mix_style) ? safe.mix_style : 'beat_first';
  const overlapBars = [4, 8, 16].includes(Number(safe.overlap_bars)) ? Number(safe.overlap_bars) : 8;
  const exitSec = Number.isFinite(Number(safe.exit_sec)) ? Math.max(10, Math.round(Number(safe.exit_sec))) : Math.max(30, Math.round(currentDuration - 35));
  const entrySec = action === 'start_session'
    ? 0
    : (Number.isFinite(Number(safe.entry_sec)) ? Math.max(0, Math.round(Number(safe.entry_sec))) : 0);
  const wakeUpAtSec = Number.isFinite(Number(safe.wake_up_at_sec))
    ? Math.max(10, Math.round(Number(safe.wake_up_at_sec)))
    : Math.max(15, exitSec - 40);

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
    dj_line: String(safe.dj_line || 'Cueing the next blend...').trim(),
    reason: String(safe.reason || '').trim(),
  }, currentDuration);
}

async function startCueSession(body = {}, deps = {}) {
  const moodPrompt = String(body.moodPrompt || body.prompt || '').trim();
  const tasteBalance = Math.max(0, Math.min(100, Math.round(toFiniteNumber(body.tasteBalance, 55))));
  const currentTrack = body.currentTrack && typeof body.currentTrack === 'object' ? body.currentTrack : null;
  const signal = deps.signal || null;
  const deadlineMs = Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : null;

  const cloudStats = deps.accessToken && body.userId
    ? await fetchCloudSongStats(body.userId, deps.accessToken, deps.fetchImpl || fetch, signal)
    : [];
  const mergedBody = cloudStats.length ? { ...body, songStats: mergeSongStats(body.songStats || [], cloudStats) } : body;
  const snapshot = buildDailyMixSnapshot(mergedBody);
  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const excluded = buildExcludedSets(body.sessionHistory || [], currentTrack);

  const userPrompt = JSON.stringify({
    mode: 'start_session',
    moodPrompt: moodPrompt || 'Surprise me with a cohesive, energetic session that blends my taste with great discoveries',
    tasteBalancePct: tasteBalance,
    ...(currentTrack && (currentTrack.title || currentTrack.name) ? {
      currentlyPlaying: {
        title: currentTrack.title || currentTrack.name || '',
        artist: currentTrack.artist || currentTrack.primary_artists || '',
      },
    } : {}),
    tasteSnapshot: {
      counts: snapshot.counts,
      topFavorites: snapshot.breadAndButter.slice(0, 25),
      discoveryFeedback: snapshot.discoveryFeedback.slice(0, 15),
    },
    outputSchema: {
      action: 'start_session',
      next_track_query: 'Artist - Song Title',
      backup_track_queries: ['Artist - Song 1', 'Artist - Song 2', 'Artist - Song 3', 'Artist - Song 4'],
      entry_sec: 0,
      entry_label: 'Full Intro',
      exit_sec: 165,
      wake_up_at_sec: 125,
      mix_style: 'beat_first | lead_over_beat | acapella_echo | full_end_to_end',
      overlap_bars: 8,
      dj_line: 'short 1-line status shown in Now Playing',
    },
  });

  const aiResult = await callFn(userPrompt, CUE_SYSTEM_PROMPT, {
    caller: 'cue_start_session',
    temperature: 0.7,
    signal,
    deadlineMs,
  });

  let decision = normalizeCueDecision(aiResult?.data, 'start_session', 210);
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
    const fallbackQueries = buildFallbackQueries({ moodPrompt, userRequest: '', snapshot, currentTrack });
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
    decision = clampTimingToDuration(decision, track.duration);
  }

  return {
    ok: Boolean(track),
    source,
    degraded,
    fallbackReason,
    provider: 'groq',
    model: aiResult?.model || null,
    dj: 'Cue',
    decision,
    track,
  };
}

async function wakeCueSession(body = {}, deps = {}) {
  const moodPrompt = String(body.moodPrompt || body.prompt || '').trim();
  const userRequest = String(body.userRequest || body.interrupt || '').trim();
  const trigger = userRequest ? 'user_interrupt' : 'scheduled_wakeup';
  const currentTrack = body.currentTrack || {};
  const currentTime = Math.max(0, Math.round(toFiniteNumber(body.currentTime, 0)));
  const currentDuration = Math.max(30, Math.round(toFiniteNumber(currentTrack.duration || body.duration, 210)));
  const sessionPlayed = Array.isArray(body.sessionHistory) ? body.sessionHistory.slice(0, 25) : [];
  const signal = deps.signal || null;
  const deadlineMs = Number.isFinite(deps.deadlineMs) ? deps.deadlineMs : null;

  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const fetchLyricsFn = deps.fetchLyrics || safeFetchLyrics;
  const excluded = buildExcludedSets(sessionPlayed, currentTrack);

  // Parallelize lyrics and cloud stats lookup for low latency (each timeout-bounded)
  const [lyrics, cloudStats] = await Promise.all([
    fetchLyricsFn(currentTrack.title || currentTrack.name || '', currentTrack.artist || ''),
    deps.accessToken && body.userId
      ? fetchCloudSongStats(body.userId, deps.accessToken, deps.fetchImpl || fetch, signal)
      : Promise.resolve([]),
  ]);

  const formattedLyrics = formatLyricsForPrompt(lyrics);
  const mergedBody = cloudStats.length ? { ...body, songStats: mergeSongStats(body.songStats || [], cloudStats) } : body;
  const snapshot = buildDailyMixSnapshot(mergedBody);

  const userPrompt = JSON.stringify({
    mode: 'wake',
    trigger,
    moodPrompt,
    userRequest: userRequest || null,
    currentTrack: {
      title: currentTrack.title || currentTrack.name || '',
      artist: currentTrack.artist || '',
      currentTimeSec: currentTime,
      durationSec: currentDuration,
      syncedLyrics: formattedLyrics,
    },
    alreadyPlayedInSession: sessionPlayed.map((s) => `${s.artist || ''} - ${s.title || s.name || ''}`.trim()),
    topFavorites: snapshot.breadAndButter.slice(0, 20),
    discoveryFeedback: snapshot.discoveryFeedback.slice(0, 12),
    outputSchema: {
      action: trigger === 'user_interrupt' ? 'immediate_transition' : 'schedule_transition',
      next_track_query: 'Artist - Song Title',
      backup_track_queries: ['Artist - Song 1', 'Artist - Song 2', 'Artist - Song 3', 'Artist - Song 4'],
      exit_sec: Math.max(60, currentDuration - 25),
      entry_sec: 0,
      entry_label: 'Full Intro',
      mix_style: 'beat_first | lead_over_beat | acapella_echo | full_end_to_end',
      overlap_bars: 8,
      wake_up_at_sec: 140,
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

  const fallbackAction = trigger === 'user_interrupt' ? 'immediate_transition' : 'schedule_transition';
  let decision = normalizeCueDecision(aiResult?.data, fallbackAction, currentDuration);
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
    const fallbackQueries = buildFallbackQueries({ moodPrompt, userRequest, snapshot, currentTrack });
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

  if (nextTrack && nextTrack.duration > 30) {
    decision = clampTimingToDuration(decision, nextTrack.duration);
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
    decision,
    nextTrack,
  };
}

module.exports = {
  DAY_MS,
  MIN_HISTORY_SECONDS,
  CUE_SYSTEM_PROMPT,
  sanitizeTrackQuery,
  scoreTrackMatch,
  normalizeSongStat,
  buildDailyMixSnapshot,
  buildAutoplaySnapshot,
  normalizeCueDecision,
  clampTimingToDuration,
  resolveCandidateTrack,
  fetchCloudSongStats,
  mergeSongStats,
  startCueSession,
  wakeCueSession,
};
