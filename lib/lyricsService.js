const LRCLIB_BASE = 'https://lrclib.net/api';

// In-memory cache: key -> { data, timestamp }
const lyricsCache = new Map();
const inflight = new Map();
const MAX_CACHE_ENTRIES = 200;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const FETCH_TIMEOUT_MS = 4000;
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

function buildCandidates({ rawTitle, cleanedTitle, rawArtist, cleanedArtist, album, dur }) {
  const candidates = [];
  const seenGetKeys = new Set();

  const addGet = (track, artist, extra = {}) => {
    const t = String(track || '').trim();
    const a = String(artist || '').trim();
    if (!t) return;
    const dedupKey = `${t.toLowerCase()}:::${a.toLowerCase()}`;
    if (seenGetKeys.has(dedupKey)) return;
    seenGetKeys.add(dedupKey);
    candidates.push({ type: 'get', track: t, artist: a, ...extra });
  };

  // Priority order:
  // 1. Raw /get
  addGet(rawTitle, rawArtist, { album, duration: dur });
  // 2. Cleaned /get
  addGet(cleanedTitle, cleanedArtist);
  // 3. Cleaned-title with raw-artist /get
  addGet(cleanedTitle, rawArtist);

  // 4. /search fallback
  const searchQuery = `${cleanedTitle || rawTitle} ${cleanedArtist}`.trim();
  if (searchQuery) {
    candidates.push({ type: 'search', query: searchQuery });
  }

  return candidates;
}

function runCandidateBatch(candidates, timeoutMs = FETCH_TIMEOUT_MS) {
  if (!candidates.length) {
    return Promise.resolve({ hit: null, hasError: false });
  }

  return new Promise((resolve) => {
    const controller = new AbortController();
    const outcomes = new Array(candidates.length).fill(null);
    let settledCount = 0;
    let resolved = false;

    const finish = (result, shouldAbort = false) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      if (shouldAbort && !controller.signal.aborted) {
        controller.abort();
      }
      resolve(result);
    };

    const tryResolveEarly = () => {
      // Walk in priority order: as soon as all candidates before index i have settled
      // without a hit and candidate i is a hit, candidate i is the guaranteed winner.
      for (let i = 0; i < outcomes.length; i++) {
        const outcome = outcomes[i];
        if (!outcome) return; // Higher-priority candidate still pending
        if (outcome.status === 'hit') {
          finish({ hit: outcome.data, hasError: false }, true);
          return;
        }
      }

      // All candidates settled with no hit
      if (settledCount === outcomes.length) {
        const hasError = outcomes.some((o) => o && o.status === 'error');
        finish({ hit: null, hasError }, false);
      }
    };

    const timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort();
      }
      // On timeout, still honor any already-completed hit in priority order
      const bestHit = outcomes.find((o) => o && o.status === 'hit');
      if (bestHit) {
        finish({ hit: bestHit.data, hasError: false }, false);
      } else {
        finish({ hit: null, hasError: true }, false);
      }
    }, timeoutMs);

    candidates.forEach((candidate, idx) => {
      const promise = candidate.type === 'get'
        ? attemptGet(candidate, controller.signal)
        : attemptSearch(candidate.query, controller.signal);

      promise.then((outcome) => {
        outcomes[idx] = outcome;
        settledCount += 1;
        tryResolveEarly();
      });
    });
  });
}

async function fetchLyrics({ track, artist, album, duration }, options = {}) {
  if (!track || !String(track).trim()) return null;

  const cacheKey = getCacheKey(track, artist);
  const cached = getFromCache(cacheKey);
  if (cached) return cached;
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);

  const requestedTimeout = Number(options.timeoutMs ?? options.perRequestTimeoutMs);
  const overallDeadline = Number(options.overallDeadlineMs);
  let batchTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? requestedTimeout
    : FETCH_TIMEOUT_MS;
  if (Number.isFinite(overallDeadline) && overallDeadline > 0) {
    batchTimeoutMs = Math.min(batchTimeoutMs, overallDeadline);
  }

  const work = (async () => {
    const rawTitle = String(track).trim();
    const cleanedTitle = cleanTrackTitle(rawTitle);
    const rawArtist = String(artist || '').trim();
    const cleanedArtist = cleanArtistName(rawArtist);
    const dur = Number(duration || 0);

    const candidates = buildCandidates({ rawTitle, cleanedTitle, rawArtist, cleanedArtist, album, dur });
    const { hit: data, hasError } = await runCandidateBatch(candidates, batchTimeoutMs);

    if (!data && hasError) {
      const err = new Error('Lyrics provider temporarily unavailable');
      err.status = 503;
      throw err;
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
    setCache(cacheKey, result, hasLyrics ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS);
    return result;
  })().finally(() => {
    inflight.delete(cacheKey);
  });

  inflight.set(cacheKey, work);
  return work;
}

async function attemptGet({ track, artist, album, duration }, signal) {
  if (!track) return { status: 'miss' };
  try {
    const params = new URLSearchParams({ track_name: track });
    if (artist) params.append('artist_name', artist);
    if (album) params.append('album_name', album);
    if (duration > 0) params.append('duration', String(Math.round(duration)));

    const res = await fetch(`${LRCLIB_BASE}/get?${params.toString()}`, {
      headers: { 'User-Agent': 'DTunes/1.0.0 (https://tunes.d-verse.in)' },
      signal,
    });
    if (res.status === 404) return { status: 'miss' };
    if (res.status === 429 || res.status >= 500) return { status: 'error' };
    if (!res.ok) return { status: 'miss' };
    const json = await res.json();
    if (json && (json.syncedLyrics || json.plainLyrics || json.instrumental)) {
      return { status: 'hit', data: json };
    }
    return { status: 'miss' };
  } catch (_) {
    return { status: 'error' };
  }
}

async function attemptSearch(query, signal) {
  if (!query || !query.trim()) return { status: 'miss' };
  try {
    const params = new URLSearchParams({ q: query.trim() });
    const res = await fetch(`${LRCLIB_BASE}/search?${params.toString()}`, {
      headers: { 'User-Agent': 'DTunes/1.0.0 (https://tunes.d-verse.in)' },
      signal,
    });
    if (res.status === 404) return { status: 'miss' };
    if (res.status === 429 || res.status >= 500) return { status: 'error' };
    if (!res.ok) return { status: 'miss' };
    const list = await res.json();
    if (!Array.isArray(list) || list.length === 0) return { status: 'miss' };
    // Prefer first item with synced lyrics, then plain/instrumental
    const match = list.find(item => item && item.syncedLyrics)
      || list.find(item => item && (item.plainLyrics || item.instrumental));
    if (!match) return { status: 'miss' };
    return { status: 'hit', data: match };
  } catch (_) {
    return { status: 'error' };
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
