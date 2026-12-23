'use strict';

const { callAIWithMeta } = require('./aiClient');
const { deduplicateSongs } = require('./deduplication');

const TRENDING_TIMEZONE = 'Asia/Kolkata';
const TRENDING_PLAYLIST_SOURCES = [
  { id: '1134548194', label: 'India Superhits Top 50', weight: 1.35 },
  { id: '47599074', label: 'Now Trending', weight: 1.25 },
  { id: '1261305331', label: 'Trending Songs', weight: 1.15 },
  { id: '1297282877', label: 'Trending Songs India', weight: 1.1 },
  { id: '1269241159', label: 'Trending on Reels', weight: 1.0 },
];

const MAX_CANDIDATES_FOR_LLM = 45;
const LLM_TIMEOUT_MS = 5000;
const dailyCuratedCache = new Map();
const dailyCuratedInflight = new Map();

/**
 * Returns YYYY-MM-DD in Asia/Kolkata (IST) so Trending refreshes once every calendar day.
 */
function getDailyDateKey(nowMs = Date.now(), timeZone = TRENDING_TIMEZONE) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(new Date(safeNow));
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (_) {}
  return new Date(safeNow).toISOString().slice(0, 10);
}

function getCurrentYear(dateKey) {
  const parsed = Number(String(dateKey || '').slice(0, 4));
  return Number.isFinite(parsed) && parsed >= 2020 ? parsed : new Date().getUTCFullYear();
}

function extractSongId(song) {
  if (!song || typeof song !== 'object') return '';
  return String(song.saavn_id || song.id || '').trim();
}

function extractLeadArtist(song) {
  const raw = String(song?.artist || song?.artists || '').trim();
  if (!raw) return '';
  return raw.split(',')[0].trim().toLowerCase();
}

function parseSongYear(song) {
  const yr = Number(song?.year || 0);
  return Number.isFinite(yr) && yr >= 1900 && yr <= 2100 ? yr : 0;
}

/**
 * Builds a deterministic trend score from real chart signals:
 * - Source chart weight and rank position
 * - Cross-chart overlap bonus (appearing on 2+ live editorial charts)
 * - Release recency boost / throwback penalty
 */
function scoreAndRankCandidates(chartBuckets, dateKey) {
  const currentYear = getCurrentYear(dateKey);
  const byId = new Map();

  for (const bucket of chartBuckets || []) {
    const weight = Number(bucket?.weight) || 1;
    const label = String(bucket?.label || 'Chart');
    const songs = Array.isArray(bucket?.songs) ? bucket.songs : [];

    songs.forEach((song, index) => {
      const id = extractSongId(song);
      if (!id) return;
      const rankBonus = Math.max(0, 30 - index) / 30;
      const points = weight * (1 + rankBonus);

      const existing = byId.get(id);
      if (existing) {
        existing.score += points;
        if (!existing.charts.includes(label)) {
          existing.charts.push(label);
        }
        existing.bestRank = Math.min(existing.bestRank, index + 1);
      } else {
        byId.set(id, {
          song,
          id,
          score: points,
          charts: [label],
          bestRank: index + 1,
        });
      }
    });
  }

  const scored = Array.from(byId.values()).map((entry) => {
    const year = parseSongYear(entry.song);
    const age = year > 0 ? currentYear - year : 2;
    let recencyBoost = 0;
    if (age <= 0) recencyBoost = 1.6;
    else if (age === 1) recencyBoost = 1.0;
    else if (age === 2) recencyBoost = 0.2;
    else if (age >= 5) recencyBoost = -1.6;
    else if (age >= 3) recencyBoost = -0.8;

    const overlapBoost = Math.max(0, entry.charts.length - 1) * 1.15;
    const finalScore = Number((entry.score + overlapBoost + recencyBoost).toFixed(3));
    return { ...entry, year, score: finalScore };
  });

  // Sort deterministically by score desc, then chart count desc, then year desc
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.charts.length !== a.charts.length) return b.charts.length - a.charts.length;
    return b.year - a.year;
  });

  // Deduplicate alternate versions / compilations while preserving chart order
  const dedupedSongs = deduplicateSongs(scored.map((e) => e.song), { deprioritizeCompilations: true });
  const scoreMap = new Map(scored.map((e) => [e.id, e]));
  return dedupedSongs
    .map((song) => scoreMap.get(extractSongId(song)))
    .filter(Boolean);
}

/**
 * Deterministic diversity polish (used as fallback or to backfill LLM gaps).
 * Avoids clustering more than 2 songs by the same lead artist near the top.
 */
function applyDiversityOrdering(entries, limit) {
  const picked = [];
  const deferred = [];
  const leadArtistCounts = new Map();

  for (const entry of entries) {
    if (picked.length >= limit) break;
    const lead = extractLeadArtist(entry.song);
    const count = lead ? (leadArtistCounts.get(lead) || 0) : 0;
    if (lead && count >= 2 && picked.length < Math.min(12, limit)) {
      deferred.push(entry);
      continue;
    }
    picked.push(entry);
    if (lead) leadArtistCounts.set(lead, count + 1);
  }

  for (const entry of deferred) {
    if (picked.length >= limit) break;
    picked.push(entry);
  }
  return picked.map((entry) => entry.song);
}

function buildCuratorPrompt(entries, limit, dateKey) {
  const compact = entries.slice(0, MAX_CANDIDATES_FOR_LLM).map((e) => ({
    id: e.id,
    title: String(e.song.title || e.song.name || '').slice(0, 80),
    artist: String(e.song.artist || e.song.artists || '').slice(0, 80),
    year: e.year || undefined,
    lang: String(e.song.language || '').toLowerCase() || undefined,
    charts: e.charts.length,
    score: e.score,
  }));

  return [
    `Today's date (India): ${dateKey}.`,
    `You are curating the "Trending Right Now" shelf for D'Tunes, an Indian & global music streaming app.`,
    `Select and rank the best ${limit} songs from the verified live chart candidates below.`,
    `Rules:`,
    `- Return ONLY song "id" values that appear verbatim in the candidates list. Never invent songs or IDs.`,
    `- Prioritize genuinely current hits (recent release years, higher "charts" overlap, and higher "score").`,
    `- Deprioritize old throwback tracks unless they are clearly viral across multiple live charts.`,
    `- Avoid duplicate versions of the same track, low-effort covers/spam, or stacking more than 2 tracks by the same lead artist near the top.`,
    `- Keep an engaging, natural mix across the trending languages present in the candidate pool (Hindi, Punjabi, Haryanvi, Tamil, Telugu, Malayalam, English/global, etc.).`,
    `Respond strictly with raw JSON: {"ids":["id1","id2",...]}`,
    `Candidates:`,
    JSON.stringify(compact),
  ].join('\n');
}

function extractCuratedIds(aiData) {
  if (!aiData) return [];
  if (Array.isArray(aiData.ids)) return aiData.ids.map((id) => String(id || '').trim()).filter(Boolean);
  if (Array.isArray(aiData.song_ids)) return aiData.song_ids.map((id) => String(id || '').trim()).filter(Boolean);
  if (Array.isArray(aiData.songs)) {
    return aiData.songs
      .map((item) => (typeof item === 'string' ? item : (item?.id || item?.saavn_id || '')))
      .map((id) => String(id || '').trim())
      .filter(Boolean);
  }
  if (Array.isArray(aiData)) {
    return aiData
      .map((item) => (typeof item === 'string' ? item : (item?.id || item?.saavn_id || '')))
      .map((id) => String(id || '').trim())
      .filter(Boolean);
  }
  return [];
}

function shouldSkipLiveAI(options = {}) {
  if (options.disableAI === true) return true;
  if (process.env.DTUNES_TRENDING_AI === '0' || process.env.DTUNES_TRENDING_AI === 'false') return true;
  if (typeof options.callAIWithMeta === 'function') return false;
  // Avoid unintended external network calls when tests pass custom loopback mirrors/fetchImpl
  if (typeof options.fetchImpl === 'function') return true;
  const endpointsEnv = String(process.env.JIOSAAVN_API_ENDPOINTS || '');
  if (endpointsEnv && /127\.0\.0\.1|localhost/i.test(endpointsEnv)) return true;
  return false;
}

/**
 * Curates the daily Trending Right Now list from real live chart buckets.
 * Uses the LLM once per calendar day (IST) to order & filter verified candidates,
 * with a deterministic score+recency fallback if AI is unavailable or disabled.
 */
async function curateDailyTrending(chartBuckets, options = {}) {
  const nowFn = typeof options.now === 'function' ? options.now : Date.now;
  const limit = Math.max(1, Math.min(50, Number(options.limit || 25)));
  const dateKey = options.dateKey || getDailyDateKey(nowFn());
  const bypassCache = Boolean(options.bypassCache);

  const masterLimit = Math.max(limit, 30);
  const ranked = scoreAndRankCandidates(chartBuckets, dateKey);
  if (ranked.length === 0) {
    return { dateKey, curatedBy: 'empty', songs: [] };
  }

  // Share one LLM curation per day across different limit values
  if (!bypassCache && !options.callAIWithMeta && dailyCuratedCache.has(dateKey)) {
    const cached = dailyCuratedCache.get(dateKey);
    if (cached && cached.songs.length >= Math.min(limit, ranked.length)) {
      return {
        dateKey,
        curatedBy: cached.curatedBy,
        songs: cached.songs.slice(0, limit),
      };
    }
  }

  const runCuration = async () => {
    const fallbackSongs = applyDiversityOrdering(ranked, masterLimit);
    let curatedBy = 'charts';
    let finalSongs = fallbackSongs;

    if (!shouldSkipLiveAI(options) && ranked.length >= 4) {
      const candidateById = new Map(ranked.map((entry) => [entry.id, entry.song]));
      const aiCaller = typeof options.callAIWithMeta === 'function' ? options.callAIWithMeta : callAIWithMeta;
      const prompt = buildCuratorPrompt(ranked, masterLimit, dateKey);

      try {
        const aiResult = await aiCaller(
          prompt,
          'You are a music chart curator. Output strictly raw JSON with verified candidate IDs only. No markdown.',
          {
            caller: 'dailyTrending',
            timeoutMs: options.timeoutMs || LLM_TIMEOUT_MS,
            retries: 0,
            signal: options.signal || null,
            deadlineMs: options.deadlineMs || null,
          }
        );

        const rawIds = extractCuratedIds(aiResult && aiResult.data ? aiResult.data : aiResult);
        const picked = [];
        const seen = new Set();

        for (const id of rawIds) {
          if (seen.has(id)) continue;
          const song = candidateById.get(id);
          if (!song) continue; // Strict anti-hallucination guard
          seen.add(id);
          picked.push(song);
          if (picked.length >= masterLimit) break;
        }

        if (picked.length >= Math.min(3, ranked.length)) {
          // Backfill any remaining slots from deterministic ranking
          for (const song of fallbackSongs) {
            if (picked.length >= masterLimit) break;
            const id = extractSongId(song);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            picked.push(song);
          }
          finalSongs = picked;
          curatedBy = 'llm+charts';
        }
      } catch (_) {
        // Silent graceful degradation to deterministic chart ranking
      }
    }

    const result = { dateKey, curatedBy, songs: finalSongs };
    if (!bypassCache && !options.callAIWithMeta && finalSongs.length > 0) {
      // Keep only the last 2 days in memory
      if (dailyCuratedCache.size >= 2) {
        const oldestKey = dailyCuratedCache.keys().next().value;
        if (oldestKey) dailyCuratedCache.delete(oldestKey);
      }
      dailyCuratedCache.set(dateKey, result);
    }
    return result;
  };

  if (!bypassCache && !options.callAIWithMeta) {
    if (dailyCuratedInflight.has(dateKey)) {
      const shared = await dailyCuratedInflight.get(dateKey);
      return { dateKey, curatedBy: shared.curatedBy, songs: shared.songs.slice(0, limit) };
    }
    const promise = runCuration().finally(() => dailyCuratedInflight.delete(dateKey));
    dailyCuratedInflight.set(dateKey, promise);
    const resolved = await promise;
    return { dateKey, curatedBy: resolved.curatedBy, songs: resolved.songs.slice(0, limit) };
  }

  const resolved = await runCuration();
  return { dateKey, curatedBy: resolved.curatedBy, songs: resolved.songs.slice(0, limit) };
}

function clearTrendingCache() {
  dailyCuratedCache.clear();
  dailyCuratedInflight.clear();
}

module.exports = {
  TRENDING_TIMEZONE,
  TRENDING_PLAYLIST_SOURCES,
  getDailyDateKey,
  scoreAndRankCandidates,
  applyDiversityOrdering,
  curateDailyTrending,
  clearTrendingCache,
};
