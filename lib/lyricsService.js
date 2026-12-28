const LRCLIB_BASE = 'https://lrclib.net/api';

// In-memory cache: key -> { data, timestamp }
const lyricsCache = new Map();
const inflight = new Map();
const MAX_CACHE_ENTRIES = 200;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const FETCH_TIMEOUT_MS = 4000;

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

function getCacheKey(track, artist, songId = '') {
  const base = `${String(track).toLowerCase().trim()}:::${String(artist).toLowerCase().trim()}`;
  const safeId = String(songId || '').trim();
  return safeId ? `${base}:::${safeId}` : base;
}

function normalizeApi2LyricsPayload(raw, rawTitle, rawArtist) {
  if (!raw || typeof raw !== 'object') return null;

  const syncedString = typeof raw.syncedLyrics === 'string' && raw.syncedLyrics.trim()
    ? raw.syncedLyrics.trim()
    : (typeof raw.lrc === 'string' && raw.lrc.trim() ? raw.lrc.trim() : null);

  let parsedLines = syncedString ? parseLrc(syncedString) : null;

  if ((!parsedLines || parsedLines.length === 0) && Array.isArray(raw.lines)) {
    const mapped = raw.lines
      .map((line) => {
        if (!line || typeof line !== 'object') return null;
        const text = String(line.text || line.line || line.words || '').trim();
        const rawTime = line.time ?? line.startTime ?? line.start ?? (Number.isFinite(Number(line.startTimeMs)) ? Number(line.startTimeMs) / 1000 : NaN);
        const time = Number(rawTime);
        if (!Number.isFinite(time) || !text) return null;
        return { time, text };
      })
      .filter(Boolean)
      .sort((a, b) => a.time - b.time);
    if (mapped.length > 0) {
      parsedLines = mapped;
    }
  }

  const plainCandidate = typeof raw.plainLyrics === 'string' && raw.plainLyrics.trim()
    ? raw.plainLyrics.trim()
    : (typeof raw.lyrics === 'string' && raw.lyrics.trim()
      ? raw.lyrics.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim()
      : null);

  if ((!parsedLines || parsedLines.length === 0) && !plainCandidate) {
    return null;
  }

  return {
    track: raw.trackName || raw.title || rawTitle,
    artist: raw.artistName || raw.artist || rawArtist,
    syncedLyrics: syncedString || (parsedLines && parsedLines.length > 0
      ? parsedLines.map((l) => {
        const mins = String(Math.floor(l.time / 60)).padStart(2, '0');
        const secs = (l.time % 60).toFixed(2).padStart(5, '0');
        return `[${mins}:${secs}] ${l.text}`;
      }).join('\n')
      : null),
    plainLyrics: plainCandidate,
    instrumental: Boolean(raw.instrumental),
    parsedLines: parsedLines && parsedLines.length > 0 ? parsedLines : null,
    provider: 'dtunes-api-2',
  };
}

function setCache(key, data) {
  if (lyricsCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = lyricsCache.keys().next().value;
    if (oldestKey) lyricsCache.delete(oldestKey);
  }
  lyricsCache.set(key, { data, timestamp: Date.now() });
}

function getFromCache(key) {
  const cached = lyricsCache.get(key);
  if (!cached) return null;
  if (Date.now() - cached.timestamp > CACHE_TTL_MS) {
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

async function fetchLyrics({ track, artist, album, duration, songId, api2LyricsFetcher }) {
  if (!track || !String(track).trim()) return null;

  const hasApi2Lookup = Boolean(songId && String(songId).trim() && typeof api2LyricsFetcher === 'function');
  const cacheKey = getCacheKey(track, artist, hasApi2Lookup ? songId : '');
  const cached = getFromCache(cacheKey);
  if (cached) return cached;
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);

  const work = (async () => {
    const rawTitle = String(track).trim();
    const cleanedTitle = cleanTrackTitle(rawTitle);
    const rawArtist = String(artist || '').trim();
    const cleanedArtist = cleanArtistName(rawArtist);
    const dur = Number(duration || 0);

    let api2FallbackPlain = null;
    if (hasApi2Lookup) {
      try {
        const api2Raw = await api2LyricsFetcher(String(songId).trim());
        const api2Normalized = normalizeApi2LyricsPayload(api2Raw, rawTitle, rawArtist);
        if (api2Normalized && api2Normalized.parsedLines && api2Normalized.parsedLines.length > 0) {
          setCache(cacheKey, api2Normalized);
          return api2Normalized;
        }
        if (api2Normalized && api2Normalized.plainLyrics) {
          api2FallbackPlain = api2Normalized;
        }
      } catch (_) {
        // Fall back seamlessly to LRCLIB on any API 2 lyrics error
      }
    }

    const candidates = buildCandidates({ rawTitle, cleanedTitle, rawArtist, cleanedArtist, album, dur });
    const { hit: data, hasError } = await runCandidateBatch(candidates, FETCH_TIMEOUT_MS);

    if (!data && hasError) {
      if (api2FallbackPlain) {
        setCache(cacheKey, api2FallbackPlain);
        return api2FallbackPlain;
      }
      const err = new Error('Lyrics provider temporarily unavailable');
      err.status = 503;
      throw err;
    }

    if (data && (data.syncedLyrics || data.plainLyrics || data.instrumental)) {
      const result = {
        track: data.trackName || rawTitle,
        artist: data.artistName || rawArtist,
        syncedLyrics: data.syncedLyrics || null,
        plainLyrics: data.plainLyrics || api2FallbackPlain?.plainLyrics || null,
        instrumental: Boolean(data.instrumental),
        parsedLines: data.syncedLyrics ? parseLrc(data.syncedLyrics) : null,
        provider: 'lrclib',
      };
      setCache(cacheKey, result);
      return result;
    }

    if (api2FallbackPlain) {
      setCache(cacheKey, api2FallbackPlain);
      return api2FallbackPlain;
    }

    const result = {
      track: rawTitle,
      artist: rawArtist,
      syncedLyrics: null,
      plainLyrics: null,
      instrumental: false,
      parsedLines: null,
    };

    setCache(cacheKey, result);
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
  normalizeApi2LyricsPayload,
  _lyricsCache: lyricsCache
};
