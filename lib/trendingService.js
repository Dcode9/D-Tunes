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

const APPLE_MUSIC_IN_CHART_URL = 'https://rss.marketingtools.apple.com/api/v2/in/music/most-played/20/songs.json';
const APPLE_CHART_TIMEOUT_MS = 2500;
const APPLE_MATCH_STAGE_BUDGET_MS = 3500;
const APPLE_MATCH_CONCURRENCY = 5;
const MAX_CANDIDATES_FOR_LLM = 45;
const LLM_TIMEOUT_MS = 4500;
const MIN_LLM_REMAINING_MS = 1200;
const DEFAULT_SUPABASE_READ_TIMEOUT_MS = 1500;
const DEFAULT_SUPABASE_WRITE_TIMEOUT_MS = 2500;
const DEFAULT_REFRESH_LEASE_MS = 45000;
const TRENDING_TABLE_NAME = 'dtunes_daily_trending';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const dailyCuratedCache = new Map();
const dailyCuratedInflight = new Map();
const backgroundRefreshInflight = new Map();

function getSecondsUntilNextMidnightIst(nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const shifted = safeNow + IST_OFFSET_MS;
  const nextDayShifted = (Math.floor(shifted / DAY_MS) + 1) * DAY_MS;
  const nextMidnightMs = nextDayShifted - IST_OFFSET_MS;
  const remainingSec = Math.floor((nextMidnightMs - safeNow) / 1000);
  return Math.max(600, Math.min(86400, remainingSec));
}

function buildTrendingCacheControl(nowMs = Date.now(), { stale = false } = {}) {
  if (stale) {
    return 'public, s-maxage=60, stale-while-revalidate=300';
  }
  const sMaxAge = getSecondsUntilNextMidnightIst(nowMs);
  return `public, s-maxage=${sMaxAge}, stale-while-revalidate=86400`;
}

function resolveSupabaseTrendingConfig(options = {}) {
  const rawUrl = options.supabaseUrl !== undefined
    ? options.supabaseUrl
    : process.env.SUPABASE_URL;
  const rawKey = options.supabaseServiceRoleKey !== undefined
    ? options.supabaseServiceRoleKey
    : process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = typeof rawUrl === 'string' ? rawUrl.trim().replace(/\/+$/, '') : '';
  const serviceRoleKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  return { supabaseUrl, serviceRoleKey };
}

function isSupabaseTrendingConfigured(options = {}) {
  if (options.disablePersistentStore === true) return false;
  if (options.supabaseStore && typeof options.supabaseStore.readSnapshots === 'function') {
    return true;
  }
  const { supabaseUrl, serviceRoleKey } = resolveSupabaseTrendingConfig(options);
  return Boolean(supabaseUrl && /^https?:\/\//i.test(supabaseUrl) && serviceRoleKey);
}

function createDetachedTimeoutController(timeoutMs) {
  const controller = new AbortController();
  const safeTimeout = Math.max(100, Math.floor(Number(timeoutMs) || DEFAULT_SUPABASE_READ_TIMEOUT_MS));
  const timer = setTimeout(() => controller.abort(), safeTimeout);
  if (typeof timer.unref === 'function') timer.unref();
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

async function readTrendingSnapshots(dateKey, options = {}) {
  if (options.disablePersistentStore === true) return { today: null, prior: null, todayRow: null };
  if (options.supabaseStore && typeof options.supabaseStore.readSnapshots === 'function') {
    try {
      const result = await options.supabaseStore.readSnapshots(dateKey);
      return result || { today: null, prior: null, todayRow: null };
    } catch (_) {
      return { today: null, prior: null, todayRow: null };
    }
  }

  const { supabaseUrl, serviceRoleKey } = resolveSupabaseTrendingConfig(options);
  if (!supabaseUrl || !/^https?:\/\//i.test(supabaseUrl) || !serviceRoleKey) {
    return { today: null, prior: null, todayRow: null };
  }

  const fetchImpl = typeof options.supabaseFetch === 'function' ? options.supabaseFetch : globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { today: null, prior: null, todayRow: null };

  const nowFn = typeof options.now === 'function' ? options.now : Date.now;
  let timeoutMs = options.supabaseReadTimeoutMs || DEFAULT_SUPABASE_READ_TIMEOUT_MS;
  if (Number.isFinite(options.deadlineMs)) {
    const remaining = options.deadlineMs - nowFn();
    if (remaining <= 150) return { today: null, prior: null, todayRow: null };
    timeoutMs = Math.min(timeoutMs, Math.max(200, remaining - 100));
  }

  const { signal, cleanup } = createDetachedTimeoutController(timeoutMs);
  try {
    const query = `select=date_key,songs,curated_by,song_count,refresh_lease_until,updated_at&date_key=lte.${encodeURIComponent(dateKey)}&order=date_key.desc&limit=2`;
    const res = await fetchImpl(`${supabaseUrl}/rest/v1/${TRENDING_TABLE_NAME}?${query}`, {
      method: 'GET',
      headers: {
        apikey: serviceRoleKey,
        authorization: `Bearer ${serviceRoleKey}`,
        accept: 'application/json',
      },
      signal,
    });
    if (!res || !res.ok) return { today: null, prior: null, todayRow: null };
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) {
      return { today: null, prior: null, todayRow: null };
    }
    let today = null;
    let todayRow = null;
    let prior = null;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const rowKey = String(row.date_key || '').trim();
      const rowSongs = Array.isArray(row.songs) ? row.songs.filter(Boolean) : [];
      if (rowKey === dateKey) {
        todayRow = row;
        if (rowSongs.length > 0) {
          today = {
            dateKey: rowKey,
            curatedBy: row.curated_by === 'llm+charts' ? 'llm+charts' : 'charts',
            songs: rowSongs,
            updatedAt: row.updated_at || null,
          };
        }
      } else if (rowKey && rowKey < dateKey && !prior && rowSongs.length > 0) {
        prior = {
          dateKey: rowKey,
          curatedBy: row.curated_by === 'llm+charts' ? 'llm+charts' : 'charts',
          songs: rowSongs,
          updatedAt: row.updated_at || null,
        };
      }
    }
    return { today, prior, todayRow };
  } catch (_) {
    return { today: null, prior: null, todayRow: null };
  } finally {
    cleanup();
  }
}

async function claimTrendingRefreshLease(dateKey, todayRow, options = {}) {
  const nowFn = typeof options.now === 'function' ? options.now : Date.now;
  const nowMs = nowFn();
  if (todayRow && todayRow.refresh_lease_until) {
    const leaseUntilMs = Date.parse(todayRow.refresh_lease_until);
    if (Number.isFinite(leaseUntilMs) && leaseUntilMs > nowMs) {
      return false;
    }
  }

  const leaseMs = Number.isFinite(options.refreshLeaseMs) && options.refreshLeaseMs > 0
    ? options.refreshLeaseMs
    : DEFAULT_REFRESH_LEASE_MS;
  const leaseUntilIso = new Date(nowMs + leaseMs).toISOString();

  if (options.supabaseStore && typeof options.supabaseStore.claimLease === 'function') {
    try {
      const claimed = await options.supabaseStore.claimLease(dateKey, leaseUntilIso);
      return claimed !== false;
    } catch (_) {
      return true;
    }
  }

  const { supabaseUrl, serviceRoleKey } = resolveSupabaseTrendingConfig(options);
  if (!supabaseUrl || !/^https?:\/\//i.test(supabaseUrl) || !serviceRoleKey) {
    return true;
  }

  const fetchImpl = typeof options.supabaseFetch === 'function' ? options.supabaseFetch : globalThis.fetch;
  if (typeof fetchImpl !== 'function') return true;

  const { signal, cleanup } = createDetachedTimeoutController(
    options.supabaseWriteTimeoutMs || DEFAULT_SUPABASE_WRITE_TIMEOUT_MS
  );
  try {
    const res = await fetchImpl(`${supabaseUrl}/rest/v1/${TRENDING_TABLE_NAME}?on_conflict=date_key`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        authorization: `Bearer ${serviceRoleKey}`,
        'content-type': 'application/json',
        prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify([{
        date_key: dateKey,
        songs: [],
        curated_by: 'charts',
        song_count: 0,
        refresh_lease_until: leaseUntilIso,
        updated_at: new Date(nowMs).toISOString(),
      }]),
      signal,
    });
    return Boolean(res && res.ok);
  } catch (_) {
    return true;
  } finally {
    cleanup();
  }
}

async function persistTrendingSnapshot(dateKey, snapshot, options = {}) {
  if (options.disablePersistentStore === true) return false;
  if (!snapshot || !Array.isArray(snapshot.songs) || snapshot.songs.length === 0) return false;

  const nowFn = typeof options.now === 'function' ? options.now : Date.now;
  const curatedBy = snapshot.curatedBy === 'llm+charts' ? 'llm+charts' : 'charts';
  const payload = {
    date_key: dateKey,
    songs: snapshot.songs,
    curated_by: curatedBy,
    song_count: snapshot.songs.length,
    refresh_lease_until: null,
    updated_at: new Date(nowFn()).toISOString(),
  };

  if (options.supabaseStore && typeof options.supabaseStore.upsertSnapshot === 'function') {
    try {
      await options.supabaseStore.upsertSnapshot(payload);
      return true;
    } catch (_) {
      return false;
    }
  }

  const { supabaseUrl, serviceRoleKey } = resolveSupabaseTrendingConfig(options);
  if (!supabaseUrl || !/^https?:\/\//i.test(supabaseUrl) || !serviceRoleKey) {
    return false;
  }

  const fetchImpl = typeof options.supabaseFetch === 'function' ? options.supabaseFetch : globalThis.fetch;
  if (typeof fetchImpl !== 'function') return false;

  const { signal, cleanup } = createDetachedTimeoutController(
    options.supabaseWriteTimeoutMs || DEFAULT_SUPABASE_WRITE_TIMEOUT_MS
  );
  try {
    const res = await fetchImpl(`${supabaseUrl}/rest/v1/${TRENDING_TABLE_NAME}?on_conflict=date_key`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        authorization: `Bearer ${serviceRoleKey}`,
        'content-type': 'application/json',
        prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify([payload]),
      signal,
    });
    return Boolean(res && res.ok);
  } catch (_) {
    return false;
  } finally {
    cleanup();
  }
}

function getCachedDailyTrending(dateKey) {
  return dailyCuratedCache.get(dateKey) || null;
}

function setCachedDailyTrending(dateKey, snapshot) {
  if (!dateKey || !snapshot || !Array.isArray(snapshot.songs) || snapshot.songs.length === 0) return;
  if (dailyCuratedCache.size >= 2 && !dailyCuratedCache.has(dateKey)) {
    const oldestKey = dailyCuratedCache.keys().next().value;
    if (oldestKey) dailyCuratedCache.delete(oldestKey);
  }
  dailyCuratedCache.set(dateKey, {
    dateKey,
    curatedBy: snapshot.curatedBy === 'llm+charts' ? 'llm+charts' : 'charts',
    songs: snapshot.songs,
  });
}

function startBackgroundTrendingRefresh(dateKey, taskFn) {
  if (backgroundRefreshInflight.has(dateKey)) {
    return backgroundRefreshInflight.get(dateKey);
  }
  const promise = Promise.resolve()
    .then(() => taskFn())
    .catch(() => null)
    .finally(() => {
      if (backgroundRefreshInflight.get(dateKey) === promise) {
        backgroundRefreshInflight.delete(dateKey);
      }
    });
  backgroundRefreshInflight.set(dateKey, promise);
  return promise;
}

function getBackgroundRefreshPromise(dateKey) {
  return backgroundRefreshInflight.get(dateKey) || null;
}

function normalizeMatchText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanAppleSongTitle(title) {
  return String(title || '')
    .replace(/\s*\(From\s+[^)]+\)/gi, '')
    .replace(/\s*\[[^\]]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function titlesRoughlyMatch(expected, candidate) {
  const a = normalizeMatchText(expected);
  const b = normalizeMatchText(candidate);
  if (!a || !b) return false;
  if (a === b || b.includes(a) || a.includes(b)) return true;
  const aTokens = a.split(' ').filter((t) => t.length >= 2);
  if (aTokens.length === 0) return false;
  const bSet = new Set(b.split(' '));
  const overlap = aTokens.filter((t) => bSet.has(t)).length;
  return overlap / aTokens.length >= 0.6;
}

function shouldSkipExternalIndiaChart(options = {}) {
  if (options.disableExternalCharts === true) return true;
  if (process.env.DTUNES_TRENDING_APPLE_CHART === '0') return true;
  if (typeof options.appleFetchImpl === 'function') return false;
  if (typeof options.fetchImpl === 'function') return true;
  const endpointsEnv = String(process.env.JIOSAAVN_API_ENDPOINTS || '');
  if (endpointsEnv && /127\.0\.0\.1|localhost/i.test(endpointsEnv)) return true;
  return false;
}

/**
 * Fetches Apple Music India's live Top 20 Most Played songs and resolves each
 * entry onto a playable JioSaavn catalog track for cross-platform India trending.
 */
async function fetchAppleMusicIndiaBucket(searchSongsFn, options = {}) {
  if (typeof searchSongsFn !== 'function' || shouldSkipExternalIndiaChart(options)) {
    return null;
  }

  const nowFn = typeof options.now === 'function' ? options.now : Date.now;
  const stageBudgetMs = Number.isFinite(options.matchBudgetMs) && options.matchBudgetMs > 0
    ? options.matchBudgetMs
    : APPLE_MATCH_STAGE_BUDGET_MS;
  const stageDeadlineMs = Number.isFinite(options.deadlineMs)
    ? Math.min(options.deadlineMs, nowFn() + stageBudgetMs)
    : (nowFn() + stageBudgetMs);

  const initialRemaining = stageDeadlineMs - nowFn();
  if (initialRemaining <= 250) {
    return null;
  }

  const fetchImpl = typeof options.appleFetchImpl === 'function' ? options.appleFetchImpl : fetch;
  const controller = new AbortController();
  const rssTimeoutMs = Math.min(
    options.appleTimeoutMs || APPLE_CHART_TIMEOUT_MS,
    Math.max(250, initialRemaining - 150)
  );
  const timer = setTimeout(() => controller.abort(), rssTimeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  const onParentAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      return null;
    }
    options.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  let entries = [];
  try {
    const res = await fetchImpl(APPLE_MUSIC_IN_CHART_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res || !res.ok) return null;
    const json = await res.json();
    entries = (json?.feed?.results || [])
      .map((item) => ({
        title: String(item?.name || '').trim(),
        artist: String(item?.artistName || '').trim(),
      }))
      .filter((item) => item.title)
      .slice(0, 20);
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      try { options.signal.removeEventListener('abort', onParentAbort); } catch (_) {}
    }
  }

  if (entries.length === 0) return null;
  if (nowFn() >= stageDeadlineMs) return null;

  const matched = new Array(entries.length).fill(null);
  let nextIdx = 0;

  const worker = async () => {
    while (nextIdx < entries.length) {
      if (options.signal && options.signal.aborted) return;
      if (nowFn() >= stageDeadlineMs) return;
      const i = nextIdx++;
      const entry = entries[i];
      const cleanTitle = cleanAppleSongTitle(entry.title);
      const leadArtist = entry.artist.split(/[,&]/)[0].trim();
      const query = `${cleanTitle} ${leadArtist}`.trim();
      try {
        const candidates = await searchSongsFn(query, 5, { deadlineMs: stageDeadlineMs });
        const matching = (candidates || []).filter((song) => {
          if (!song || !(song.saavn_id || song.id)) return false;
          return titlesRoughlyMatch(cleanTitle, song.title || song.name);
        });
        const isVariant = (s) => /\b(eclipsa|spatial|dolby|slowed|reverb|lofi|lo-fi|8d|karaoke|instrumental|cover)\b/i.test(String(s.title || s.name || ''));
        const exactMatch = matching.find((s) => !isVariant(s) && normalizeMatchText(s.title || s.name) === normalizeMatchText(cleanTitle));
        const cleanMatch = exactMatch || matching.find((s) => !isVariant(s)) || matching[0] || null;
        if (cleanMatch) matched[i] = cleanMatch;
      } catch (_) {}
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(APPLE_MATCH_CONCURRENCY, entries.length) }, () => worker())
  );

  const songs = matched.filter(Boolean);
  if (songs.length === 0) return null;

  return {
    id: 'apple-music-in',
    label: 'Apple Music India Top Songs',
    weight: 1.5,
    songs,
  };
}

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

    const remainingForLlm = Number.isFinite(options.deadlineMs)
      ? (options.deadlineMs - nowFn())
      : null;
    const hasLlmBudget = remainingForLlm === null || remainingForLlm > MIN_LLM_REMAINING_MS;

    if (!shouldSkipLiveAI(options) && hasLlmBudget && ranked.length >= 4) {
      const candidateById = new Map(ranked.map((entry) => [entry.id, entry.song]));
      const aiCaller = typeof options.callAIWithMeta === 'function' ? options.callAIWithMeta : callAIWithMeta;
      const prompt = buildCuratorPrompt(ranked, masterLimit, dateKey);
      const llmTimeoutMs = remainingForLlm !== null
        ? Math.min(options.timeoutMs || LLM_TIMEOUT_MS, Math.max(800, remainingForLlm - 400))
        : (options.timeoutMs || LLM_TIMEOUT_MS);

      try {
        const aiResult = await aiCaller(
          prompt,
          'You are a music chart curator. Output strictly raw JSON with verified candidate IDs only. No markdown.',
          {
            caller: 'dailyTrending',
            timeoutMs: llmTimeoutMs,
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
    if (!bypassCache && !options.callAIWithMeta && !options.disableAI && finalSongs.length > 0) {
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
  backgroundRefreshInflight.clear();
}

module.exports = {
  TRENDING_TIMEZONE,
  TRENDING_PLAYLIST_SOURCES,
  APPLE_MUSIC_IN_CHART_URL,
  TRENDING_TABLE_NAME,
  getDailyDateKey,
  getSecondsUntilNextMidnightIst,
  buildTrendingCacheControl,
  isSupabaseTrendingConfigured,
  readTrendingSnapshots,
  claimTrendingRefreshLease,
  persistTrendingSnapshot,
  getCachedDailyTrending,
  setCachedDailyTrending,
  startBackgroundTrendingRefresh,
  getBackgroundRefreshPromise,
  titlesRoughlyMatch,
  fetchAppleMusicIndiaBucket,
  scoreAndRankCandidates,
  applyDiversityOrdering,
  curateDailyTrending,
  clearTrendingCache,
};
