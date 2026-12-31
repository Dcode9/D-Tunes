'use strict';

const { callAIWithMeta } = require('./aiClient');
const { fetchLyrics } = require('./lyricsService');
const saavnClient = require('./saavnClient');

const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULT_SUPABASE_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co';

async function fetchCloudSongStats(userId, accessToken, fetchImpl = fetch) {
  if (!userId || !accessToken) return [];
  const baseUrl = String(process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const apiKey = String(process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!apiKey) return [];
  try {
    const url = `${baseUrl}/rest/v1/dtunes_song_stats?user_id=eq.${encodeURIComponent(userId)}&order=updated_at.desc&limit=250`;
    const resp = await fetchImpl(url, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
      },
    });
    if (!resp.ok) return [];
    const rows = await resp.json();
    return Array.isArray(rows) ? rows : [];
  } catch (_) {
    return [];
  }
}

function mergeSongStats(localStats = [], cloudStats = [], options = {}) {
  const trustCloud = options.trustCloud === true;
  const byId = new Map();
  const ordered = trustCloud ? [...localStats, ...cloudStats] : [...cloudStats, ...localStats];
  for (const item of ordered) {
    const norm = normalizeSongStat(item);
    if (!norm.id && !norm.title) continue;
    const key = norm.id || norm.title.toLowerCase();
    const prev = byId.get(key);
    if (!prev) {
      byId.set(key, norm);
    } else if (trustCloud) {
      // Signed-in listener: the account's cloud row is the source of truth for
      // this song, so it replaces the local copy instead of being max-merged.
      byId.set(key, {
        ...prev,
        ...norm,
        inLibrary: norm.inLibrary || prev.inLibrary,
        isLiked: norm.isLiked || prev.isLiked,
      });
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

const MIN_HISTORY_SECONDS = 7;

const CUE_SYSTEM_PROMPT = [
  'You are Cue, an expert autonomous live DJ inside D\'Tunes.',
  'Music has NO language bias: blend tracks seamlessly across languages whenever the mood, energy, groove, or user taste fits.',
  'You operate in two modes:',
  '1) start_session: Always begin Track 1 from the full start (entry_sec: 0) and schedule wake_up_at_sec ~35-45s before the best exit point.',
  '2) wake: You were woken up either on schedule near a transition point OR anytime by the user with a live request.',
  'Use the provided timestamped lyrics (when available) to locate famous hooks, choruses, bridges, or drops. If lyrics are missing, choose clean structural phrase boundaries based on duration.',
  'Mix styles: "beat_first" (bring in Track B drums under Track A lead/vocals), "lead_over_beat" (overlap leads & vocals), "acapella_echo" (vocal echo tail into Track B drop), "full_end_to_end" (full track outro to intro).',
  'Always output strictly valid JSON with no markdown fences and no extra commentary.',
].join(' ');

function toFiniteNumber(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function clampPct(val) {
  return Math.max(0, Math.min(100, Math.round(toFiniteNumber(val, 0) * 100) / 100));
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

/**
 * Builds the full unified song datapoint snapshot sent to Groq for Daily Mixes:
 * library membership, play counts, avg completion %, liked status, and discovery rec conversion.
 * Intentionally omits language filtering/boosting so mixes stay language-agnostic.
 */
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

/**
 * Builds the scoped Autoplay context: only the last ~24h of listening history (with timestamps)
 * plus the current session and active Daily Mix / playlist context.
 */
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
    return await fetchLyrics(title, artist || '');
  } catch (_) {
    return null;
  }
}

async function safeResolveTrack(query) {
  if (!query || typeof saavnClient.searchSongs !== 'function') return null;
  try {
    const res = await saavnClient.searchSongs(query, 1, 5);
    const list = Array.isArray(res) ? res : (Array.isArray(res?.results) ? res.results : []);
    if (!list.length) return null;
    const t = list[0];
    return {
      id: String(t.id || t.saavn_id || ''),
      title: String(t.title || t.name || ''),
      artist: String(t.primary_artists || t.artist || t.primaryArtists || ''),
      album: String(t.album || ''),
      duration: Math.max(0, Math.round(toFiniteNumber(t.duration_seconds ?? t.duration, 0))),
      url: String(t.play_url || t.url || t.download_url || ''),
      img: String(t.image_url || t.img || ''),
      language: String(t.language || ''),
    };
  } catch (_) {
    return null;
  }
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

  return {
    action,
    next_track_query: String(safe.next_track_query || safe.track_query || '').trim(),
    exit_sec: exitSec,
    entry_sec: entrySec,
    entry_label: String(safe.entry_label || (entrySec === 0 ? 'Full Intro' : 'Key Hook')).trim(),
    mix_style: mixStyle,
    overlap_bars: overlapBars,
    wake_up_at_sec: wakeUpAtSec,
    dj_line: String(safe.dj_line || 'Cueing the next blend...').trim(),
    reason: String(safe.reason || '').trim(),
  };
}

async function startCueSession(body = {}, deps = {}) {
  const moodPrompt = String(body.moodPrompt || body.prompt || '').trim();
  const tasteBalance = Math.max(0, Math.min(100, Math.round(toFiniteNumber(body.tasteBalance, 55))));
  const cloudStats = deps.accessToken && body.userId ? await fetchCloudSongStats(body.userId, deps.accessToken) : [];
  const mergedBody = cloudStats.length ? { ...body, songStats: mergeSongStats(body.songStats || [], cloudStats, { trustCloud: true }) } : body;
  const snapshot = buildDailyMixSnapshot(mergedBody);
  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const resolveTrackFn = deps.resolveTrack || safeResolveTrack;

  const userPrompt = JSON.stringify({
    mode: 'start_session',
    moodPrompt: moodPrompt || 'Surprise me with a cohesive, energetic session that blends my taste with great discoveries',
    tasteBalancePct: tasteBalance,
    tasteSnapshot: {
      counts: snapshot.counts,
      topFavorites: snapshot.breadAndButter.slice(0, 25),
      discoveryFeedback: snapshot.discoveryFeedback.slice(0, 15),
    },
    outputSchema: {
      action: 'start_session',
      next_track_query: 'Artist - Song Title (Track 1 to open the set)',
      entry_sec: 0,
      entry_label: 'Full Intro',
      exit_sec: 'integer seconds before Track 1 should transition',
      wake_up_at_sec: 'integer seconds when client should wake Cue next (~40s before exit_sec)',
      mix_style: 'beat_first | lead_over_beat | acapella_echo | full_end_to_end',
      overlap_bars: '4 | 8 | 16',
      dj_line: 'short 1-line status shown in Now Playing',
    },
  });

  const aiResult = await callFn(userPrompt, CUE_SYSTEM_PROMPT, { caller: 'cue_start_session', temperature: 0.7 });
  const decision = normalizeCueDecision(aiResult.data, 'start_session', 210);
  const track = decision.next_track_query ? await resolveTrackFn(decision.next_track_query) : null;

  return {
    ok: aiResult.ok,
    provider: 'groq',
    model: aiResult.model,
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
  const callFn = deps.callAIWithMeta || callAIWithMeta;
  const fetchLyricsFn = deps.fetchLyrics || safeFetchLyrics;
  const resolveTrackFn = deps.resolveTrack || safeResolveTrack;

  const lyrics = await fetchLyricsFn(currentTrack.title || currentTrack.name || '', currentTrack.artist || '');
  const formattedLyrics = formatLyricsForPrompt(lyrics);
  const cloudStats = deps.accessToken && body.userId ? await fetchCloudSongStats(body.userId, deps.accessToken) : [];
  const mergedBody = cloudStats.length ? { ...body, songStats: mergeSongStats(body.songStats || [], cloudStats, { trustCloud: true }) } : body;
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
      next_track_query: 'Artist - Song Title (never repeat a song in alreadyPlayedInSession)',
      exit_sec: 'integer second on currentTrack to start mixing out',
      entry_sec: 'integer second on next track (use 0 for full start or hook/chorus second)',
      entry_label: 'e.g. Full Intro, Chorus, Drop, Verse 1',
      mix_style: 'beat_first | lead_over_beat | acapella_echo | full_end_to_end',
      overlap_bars: '4 | 8 | 16',
      wake_up_at_sec: 'integer second to wake Cue again during the NEXT track (~40s before its exit)',
      dj_line: 'short 1-line live cue status',
      reason: 'brief rationale',
    },
  });

  const aiResult = await callFn(userPrompt, CUE_SYSTEM_PROMPT, { caller: `cue_${trigger}`, temperature: 0.72 });
  const fallbackAction = trigger === 'user_interrupt' ? 'immediate_transition' : 'schedule_transition';
  const decision = normalizeCueDecision(aiResult.data, fallbackAction, currentDuration);
  const nextTrack = decision.next_track_query ? await resolveTrackFn(decision.next_track_query) : null;
  const nextLyrics = nextTrack ? await fetchLyricsFn(nextTrack.title, nextTrack.artist) : null;

  return {
    ok: aiResult.ok,
    provider: 'groq',
    model: aiResult.model,
    dj: 'Cue',
    trigger,
    decision,
    nextTrack,
    hasNextLyrics: Boolean(nextLyrics && Array.isArray(nextLyrics.lines) && nextLyrics.lines.length > 0),
  };
}

module.exports = {
  DAY_MS,
  MIN_HISTORY_SECONDS,
  CUE_SYSTEM_PROMPT,
  normalizeSongStat,
  buildDailyMixSnapshot,
  buildAutoplaySnapshot,
  normalizeCueDecision,
  fetchCloudSongStats,
  mergeSongStats,
  startCueSession,
  wakeCueSession,
};
