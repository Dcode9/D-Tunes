const LRCLIB_BASE = 'https://lrclib.net/api';

// In-memory cache: key -> { data, timestamp }
const lyricsCache = new Map();
const inflight = new Map();
const MAX_CACHE_ENTRIES = 200;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const FETCH_TIMEOUT_MS = 2500;
const OVERALL_DEADLINE_MS = 7500;

function cleanTrackTitle(title = '') {
  return String(title)
    .replace(/\s*[\(\[](?:from|feat\.?|featuring|with|prod\.?|official|video|audio|remix|version|deluxe|soundtrack|ost)[^\)\]]*[\)\]]/gi, '')
    .replace(/\s*-\s*(?:from|feat\.?|featuring|with|prod\.?|remix|version|soundtrack|ost).*$/gi, '')
    .replace(/\s*-\s*[^-]+$/g, '') // Remove trailing " - Album Name" or " - Movie Name"
    .trim();
}

function cleanArtistName(artist = '') {
  const first = String(artist).split(/[,/&|]/)[0];
  return (first || artist).trim();
}

function parseLrc(lrcString = '') {
  if (!lrcString || typeof lrcString !== 'string') return [];
  const lines = lrcString.split('\n');
  const result = [];
  const timeRegex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/g;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    timeRegex.lastIndex = 0;
    const matches = [...trimmed.matchAll(timeRegex)];
    if (!matches || matches.length === 0) continue;

    const text = trimmed.replace(timeRegex, '').trim();
    for (const match of matches) {
      const min = parseInt(match[1], 10);
      const sec = parseInt(match[2], 10);
      const msStr = match[3];
      const ms = msStr.length === 2 ? parseInt(msStr, 10) * 10 : parseInt(msStr.padEnd(3, '0').slice(0, 3), 10);
      const time = min * 60 + sec + ms / 1000;
      result.push({ time, text });
    }
  }

  result.sort((a, b) => a.time - b.time);
  return result;
}

function getCacheKey(track, artist) {
  return `${String(track).toLowerCase().trim()}:::${String(artist).toLowerCase().trim()}`;
}

function setCache(key, data, ttlMs = CACHE_TTL_MS) {
  if (lyricsCache.has(key)) {
    lyricsCache.delete(key);
  } else if (lyricsCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = lyricsCache.keys().next().value;
    if (oldestKey) lyricsCache.delete(oldestKey);
  }
  const now = Date.now();
  lyricsCache.set(key, { data, timestamp: now, expiresAt: now + ttlMs });
}

function getFromCache(key) {
  const cached = lyricsCache.get(key);
  if (!cached) return null;
  const expiresAt = typeof cached.expiresAt === 'number'
    ? cached.expiresAt
    : cached.timestamp + CACHE_TTL_MS;
  if (Date.now() >= expiresAt) {
    lyricsCache.delete(key);
    return null;
  }
  return cached.data;
}

function remainingBudgetMs(deadlineAt, perRequestTimeoutMs = FETCH_TIMEOUT_MS) {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return 0;
  return Math.min(perRequestTimeoutMs, remaining);
}

function timeoutSignal(budgetMs) {
  if (budgetMs <= 0) return null;
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(budgetMs)
    : undefined;
}

async function fetchLyrics({ track, artist, album, duration }, options = {}) {
  if (!track) return null;

  const cacheKey = getCacheKey(track, artist);
  const cached = getFromCache(cacheKey);
  if (cached) return cached;
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);

  const perRequestTimeoutMs = Number.isFinite(Number(options.perRequestTimeoutMs)) && Number(options.perRequestTimeoutMs) > 0
    ? Number(options.perRequestTimeoutMs)
    : FETCH_TIMEOUT_MS;
  const overallDeadlineMs = Number.isFinite(Number(options.overallDeadlineMs)) && Number(options.overallDeadlineMs) > 0
    ? Number(options.overallDeadlineMs)
    : OVERALL_DEADLINE_MS;
  const deadlineAt = Date.now() + overallDeadlineMs;

  const work = (async () => {
    const rawTitle = String(track).trim();
    const cleanedTitle = cleanTrackTitle(rawTitle);
    const rawArtist = String(artist || '').trim();
    const cleanedArtist = cleanArtistName(rawArtist);
    const dur = Number(duration || 0);

    let data = null;
    let hadUpstreamError = false;

    if (cleanedTitle !== rawTitle || cleanedArtist !== rawArtist) {
      // Run Attempt 1 (raw) and Attempt 2 (cleaned) concurrently; prefer Attempt 1
      const [res1, res2] = await Promise.allSettled([
        attemptGet({ track: rawTitle, artist: rawArtist, album, duration: dur }, deadlineAt, perRequestTimeoutMs),
        attemptGet({ track: cleanedTitle, artist: cleanedArtist }, deadlineAt, perRequestTimeoutMs),
      ]);
      const r1 = res1.status === 'fulfilled' ? res1.value : { data: null, error: true };
      const r2 = res2.status === 'fulfilled' ? res2.value : { data: null, error: true };
      if (r1.error || r2.error) hadUpstreamError = true;
      data = r1.data || r2.data || null;
    } else {
      const r = await attemptGet({ track: rawTitle, artist: rawArtist, album, duration: dur }, deadlineAt, perRequestTimeoutMs);
      if (r.error) hadUpstreamError = true;
      data = r.data;
    }

    // Attempt 3: Match with cleaned title only
    if (!data && cleanedTitle !== rawTitle) {
      if (remainingBudgetMs(deadlineAt, perRequestTimeoutMs) > 0) {
        const r = await attemptGet({ track: cleanedTitle, artist: rawArtist }, deadlineAt, perRequestTimeoutMs);
        if (r.error) hadUpstreamError = true;
        data = r.data;
      } else {
        hadUpstreamError = true;
      }
    }

    // Attempt 4: Fallback search if exact get fails
    if (!data) {
      if (remainingBudgetMs(deadlineAt, perRequestTimeoutMs) > 0) {
        const r = await attemptSearch(`${cleanedTitle} ${cleanedArtist}`, deadlineAt, perRequestTimeoutMs);
        if (r.error) hadUpstreamError = true;
        data = r.data;
      } else {
        hadUpstreamError = true;
      }
    }

    const result = {
      track: data?.trackName || rawTitle,
      artist: data?.artistName || rawArtist,
      syncedLyrics: data?.syncedLyrics || null,
      plainLyrics: data?.plainLyrics || null,
      instrumental: Boolean(data?.instrumental),
      parsedLines: data?.syncedLyrics ? parseLrc(data.syncedLyrics) : null
    };

    const hasLyrics = Boolean(result.syncedLyrics || result.plainLyrics || result.instrumental);
    if (hasLyrics) {
      setCache(cacheKey, result, CACHE_TTL_MS);
    } else if (!hadUpstreamError) {
      setCache(cacheKey, result, NEGATIVE_CACHE_TTL_MS);
    }
    return result;
  })().finally(() => {
    inflight.delete(cacheKey);
  });

  inflight.set(cacheKey, work);
  return work;
}

async function attemptGet({ track, artist, album, duration }, deadlineAt, perRequestTimeoutMs = FETCH_TIMEOUT_MS) {
  if (!track) return { data: null, error: false };
  const budgetMs = remainingBudgetMs(deadlineAt, perRequestTimeoutMs);
  if (budgetMs <= 0) return { data: null, error: true };
  try {
    const params = new URLSearchParams({ track_name: track });
    if (artist) params.append('artist_name', artist);
    if (album) params.append('album_name', album);
    if (duration > 0) params.append('duration', String(Math.round(duration)));

    const res = await fetch(`${LRCLIB_BASE}/get?${params.toString()}`, {
      headers: { 'User-Agent': 'DTunes/1.0.0 (https://tunes.d-verse.in)' },
      signal: timeoutSignal(budgetMs),
    });
    if (res.status === 404) return { data: null, error: false };
    if (!res.ok) return { data: null, error: true };
    const json = await res.json();
    if (json && (json.syncedLyrics || json.plainLyrics || json.instrumental)) {
      return { data: json, error: false };
    }
    return { data: null, error: false };
  } catch (_) {
    return { data: null, error: true };
  }
}

async function attemptSearch(query, deadlineAt, perRequestTimeoutMs = FETCH_TIMEOUT_MS) {
  if (!query || !query.trim()) return { data: null, error: false };
  const budgetMs = remainingBudgetMs(deadlineAt, perRequestTimeoutMs);
  if (budgetMs <= 0) return { data: null, error: true };
  try {
    const params = new URLSearchParams({ q: query.trim() });
    const res = await fetch(`${LRCLIB_BASE}/search?${params.toString()}`, {
      headers: { 'User-Agent': 'DTunes/1.0.0 (https://tunes.d-verse.in)' },
      signal: timeoutSignal(budgetMs),
    });
    if (res.status === 404) return { data: null, error: false };
    if (!res.ok) return { data: null, error: true };
    const list = await res.json();
    if (!Array.isArray(list) || list.length === 0) return { data: null, error: false };
    // Prefer first item with synced lyrics
    const withSynced = list.find(item => item.syncedLyrics);
    return { data: withSynced || list[0], error: false };
  } catch (_) {
    return { data: null, error: true };
  }
}

module.exports = {
  fetchLyrics,
  cleanTrackTitle,
  cleanArtistName,
  parseLrc,
  _lyricsCache: lyricsCache,
  CACHE_TTL_MS,
  NEGATIVE_CACHE_TTL_MS,
  FETCH_TIMEOUT_MS,
  OVERALL_DEADLINE_MS,
};
