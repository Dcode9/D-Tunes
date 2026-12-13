const { deduplicateSongs } = require('./deduplication');

const API_ENDPOINTS = [
  'https://jiosaavn-api-taupe-phi.vercel.app/api',
];

const MAX_CACHE_ENTRIES = 500;
const TTL = {
  SEARCH_SONGS: 5 * 60 * 1000,
  GET_SONG: 5 * 60 * 1000,
  SONG_SUGGESTIONS: 5 * 60 * 1000,
  ARTIST_TOP_SONGS: 5 * 60 * 1000,
  TRENDING: 30 * 60 * 1000,
};

const responseCache = new Map();
const inflight = new Map();

function getCached(key) {
  const entry = responseCache.get(key);
  if (!entry) return { hit: false, value: undefined };
  if (Date.now() >= entry.expiresAt) {
    responseCache.delete(key);
    return { hit: false, value: undefined };
  }
  responseCache.delete(key);
  responseCache.set(key, entry);
  return { hit: true, value: entry.value };
}

function setCached(key, value, ttlMs) {
  if (responseCache.has(key)) {
    responseCache.delete(key);
  } else if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function clearCache() {
  responseCache.clear();
  inflight.clear();
}

function withCacheAndCoalescing(key, ttlMs, fetcher) {
  const cached = getCached(key);
  if (cached.hit) return Promise.resolve(cached.value);
  if (inflight.has(key)) return inflight.get(key);

  const promise = Promise.resolve()
    .then(fetcher)
    .then((value) => {
      setCached(key, value, ttlMs);
      return value;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

function decodeHtml(value = '') {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function bestImage(image = []) {
  if (!Array.isArray(image)) return '';
  return image[2]?.url || image[1]?.url || image[0]?.url || '';
}

function isStreamingUrl(url) {
  return typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));
}

function extractStreamUrls(downloadUrl = [], fallbackUrl = '') {
  const valid = (Array.isArray(downloadUrl) ? downloadUrl : [])
    .map((entry) => {
      const url = typeof entry === 'string' ? entry : (entry?.url || entry?.link || '');
      const kbpsMatch = typeof entry === 'object' && entry?.quality ? String(entry.quality).match(/\d+/) : null;
      const kbps = kbpsMatch ? parseInt(kbpsMatch[0], 10) : null;
      return { url, kbps };
    })
    .filter((item) => isStreamingUrl(item.url));

  if (valid.length === 0) {
    if (isStreamingUrl(fallbackUrl)) {
      return { low: fallbackUrl, medium: fallbackUrl, high: fallbackUrl };
    }
    return null;
  }

  const findByKbps = (target) => valid.find((item) => item.kbps === target)?.url || null;
  return {
    low: findByKbps(96) || valid[0].url,
    medium: findByKbps(160) || valid[Math.floor(valid.length / 2)].url,
    high: findByKbps(320) || valid[valid.length - 1].url,
  };
}

function bestDownloadUrl(downloadUrl = []) {
  if (!Array.isArray(downloadUrl) || downloadUrl.length === 0) return '';
  return downloadUrl[downloadUrl.length - 1]?.url || '';
}

function normalizeSong(song = {}) {
  const primaryArtists = song.artists?.primary?.map((artist) => artist.name).join(', ') || song.primaryArtists || song.primary_artists || '';
  const featuredArtists = song.artists?.featured?.map((artist) => artist.name).join(', ') || song.featuredArtists || song.featured_artists || '';
  const fallbackUrl = song.play_url || song.url || '';
  const streamUrls = (song.streamUrls && typeof song.streamUrls === 'object')
    ? song.streamUrls
    : extractStreamUrls(song.downloadUrl, fallbackUrl);
  const resolvedUrl = streamUrls?.high || bestDownloadUrl(song.downloadUrl) || fallbackUrl;
  return {
    saavn_id: String(song.id || song.saavn_id || ''),
    id: String(song.id || song.saavn_id || ''),
    title: decodeHtml(song.name || song.title || 'Unknown'),
    name: decodeHtml(song.name || song.title || 'Unknown'),
    primary_artists: decodeHtml(primaryArtists || 'Unknown Artist'),
    primaryArtists: decodeHtml(primaryArtists || 'Unknown Artist'),
    artist: decodeHtml(primaryArtists || 'Unknown Artist'),
    featured_artists: decodeHtml(featuredArtists),
    album: decodeHtml(song.album?.name || song.album || ''),
    language: song.language || '',
    year: Number(song.year || 0) || null,
    image_url: bestImage(song.image) || song.image_url || song.img || '',
    img: bestImage(song.image) || song.image_url || song.img || '',
    duration_seconds: Number(song.duration || song.duration_seconds || 0) || null,
    duration: Number(song.duration || song.duration_seconds || 0) || 0,
    play_url: resolvedUrl,
    url: resolvedUrl,
    streamUrls,
    raw_metadata_json: song,
    source: 'jiosaavn',
  };
}

async function fetchJson(path, { endpoints = API_ENDPOINTS, timeout = 6000 } = {}) {
  let lastError;
  for (const base of endpoints) {
    const url = path.startsWith('http') ? path : `${base}${path}`;
    try {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeout)
        : undefined;
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`JioSaavn HTTP ${response.status}`);
      const json = await response.json();
      if (json.success === false) throw new Error(json.message || 'JioSaavn request failed');
      return json;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function searchSongs(query, limit = 25) {
  const key = `search:${String(query || '').trim().toLowerCase()}:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.SEARCH_SONGS, async () => {
      const fetchCount = limit <= 3 ? Math.max(limit * 2, 5) : Math.min(limit * 2, 30);
      const data = await fetchJson(`/search/songs?query=${encodeURIComponent(query)}&limit=${fetchCount}`);
      const rawList = (data.data?.results || []).map(normalizeSong).filter((song) => song.saavn_id);
      return deduplicateSongs(rawList).slice(0, limit);
    });
  } catch (error) {
    return [];
  }
}

async function getSong(saavnId) {
  const key = `song:${String(saavnId || '').trim()}`;
  try {
    return await withCacheAndCoalescing(key, TTL.GET_SONG, async () => {
      const data = await fetchJson(`/songs/${encodeURIComponent(saavnId)}`);
      const raw = Array.isArray(data.data) ? data.data[0] : data.data;
      return raw ? normalizeSong(raw) : null;
    });
  } catch (error) {
    return null;
  }
}

async function getSongSuggestions(saavnId, limit = 20) {
  const key = `suggestions:${String(saavnId || '').trim()}:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.SONG_SUGGESTIONS, async () => {
      const data = await fetchJson(`/songs/${encodeURIComponent(saavnId)}/suggestions`);
      const list = Array.isArray(data.data) ? data.data : (data.data?.results || []);
      const normalized = list.map(normalizeSong).filter((s) => s.saavn_id && s.saavn_id !== String(saavnId));
      return deduplicateSongs(normalized).slice(0, limit);
    });
  } catch (error) {
    return [];
  }
}

async function getArtistTopSongs(artistName, limit = 20) {
  const key = `artist:${String(artistName || '').trim().toLowerCase()}:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.ARTIST_TOP_SONGS, async () => {
      // First try searching artist to get artistId
      const artistSearch = await fetchJson(`/search/artists?query=${encodeURIComponent(artistName)}&limit=1`).catch(() => null);
      const artistId = artistSearch?.data?.results?.[0]?.id;
      if (artistId) {
        const artistData = await fetchJson(`/artists?id=${encodeURIComponent(artistId)}&songCount=${limit * 2}`).catch(() => null);
        if (artistData?.data?.topSongs?.length) {
          const songs = artistData.data.topSongs.map(normalizeSong).filter((s) => s.saavn_id);
          return deduplicateSongs(songs).slice(0, limit);
        }
      }
      // Fallback to song search by artist name
      return await searchSongs(`${artistName} top hits`, limit);
    });
  } catch (error) {
    return [];
  }
}

async function getTrending(limit = 25) {
  const key = `trending:${limit}`;
  try {
    return await withCacheAndCoalescing(key, TTL.TRENDING, async () => {
      const trendingPlaylists = ['47599074', '1297282877', '1261305331', '158221835'];
      const allSongs = [];

      const playlistResults = await Promise.allSettled(
        trendingPlaylists.map((plId) => fetchJson(`/playlists?id=${plId}`))
      );
      for (const settled of playlistResults) {
        if (settled.status !== 'fulfilled') continue;
        const songs = (settled.value.data?.songs || []).map(normalizeSong).filter((song) => song.saavn_id);
        allSongs.push(...songs);
      }

      if (allSongs.length < limit) {
        const fallbackQueries = ['Top Bollywood Hits 2026', 'Global Top Hits', 'Viral Songs 2026', 'Trending Pop'];
        const fallbackResults = await Promise.allSettled(
          fallbackQueries.map((q) => searchSongs(q, 15))
        );
        for (const settled of fallbackResults) {
          if (settled.status !== 'fulfilled') continue;
          allSongs.push(...settled.value);
        }
      }

      return deduplicateSongs(allSongs).slice(0, limit);
    });
  } catch (error) {
    return [];
  }
}

module.exports = {
  API_ENDPOINTS,
  extractStreamUrls,
  normalizeSong,
  searchSongs,
  getSong,
  getSongSuggestions,
  getArtistTopSongs,
  getTrending,
  clearCache,
};
