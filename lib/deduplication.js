const UNICODE_DASH_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
const ALT_VERSION_RE = /\b(?:remix(?:es|ed)?|acoustic|lo[\s-]?fi|live|slowed(?:\s+and\s+reverb)?|sped[\s-]*up|speed[\s-]*up|orchestral|piano|instrumental|karaoke|club\s+mix|mix|reprise|original\s+mix|radio\s+edit|edit|rework|vip(?:\s+mix)?)\b/i;
const NON_ALNUM_SPACE_RE = /[^\p{L}\p{N}\s]/gu;
const MULTI_SPACE_RE = /\s+/g;
const ESCAPE_REGEX_RE = /[.*+?^${}()|[\]\\]/g;
const PACKAGING_BRACKET_RE = /\s*[\(\[\{]\s*(?:from\s+["']?[^()\[\]]+["']?|original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|soundtrack\s+version|ost\s+version|ost|(?:official\s+)?(?:music\s+)?video|(?:official\s+)?(?:music\s+)?audio|video\s+song|audio\s+song|full\s+song|lyric\s+video|lyrics|official|clean|explicit|deluxe(?:\s+edition)?|bonus\s+track|single\s+version|album\s+version|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?)\s*[\)\]\}]/gi;
const PACKAGING_DASH_RE = /\s*-\s*(?:from\s+["']?[^-\n]+["']?|soundtrack(?:\s+version)?|ost(?:\s+version)?|single\s+version|album\s+version|(?:official\s+)?(?:music\s+)?(?:audio|video)|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?).*$/i;
const FEAT_RE = /\s*[\(\[\{]?(?:feat\.?|ft\.?|featuring|with)\s+[^()\[\]]+[\)\]\}]?/gi;
const TITLE_ROOT_SPLIT_RE = /[\p{Ps}\-]/u;
const ARTIST_SPLIT_RE = /[,&/|]/;
const ALNUM_CHAR_RE = /[\p{L}\p{N}]/u;
const IDENTITY_FIELDS = ['id', 'saavn_id', 'saavnId', 'song_id', 'songId'];

const ALBUM_REGEX_CACHE_MAX = 256;
const albumRegexCache = new Map();

function getAlbumRegexPair(albClean) {
  let pair = albumRegexCache.get(albClean);
  if (pair) return pair;
  const escaped = albClean.replace(ESCAPE_REGEX_RE, '\\$&');
  pair = [
    new RegExp(`[\\(\\[\\{]\\s*(?:from\\s+)?["']?${escaped}["']?\\s*[\\)\\]\\}]`, 'gi'),
    new RegExp(`\\s*-\\s*(?:from\\s+)?["']?${escaped}["']?.*$`, 'gi'),
  ];
  if (albumRegexCache.size >= ALBUM_REGEX_CACHE_MAX) {
    const oldestKey = albumRegexCache.keys().next().value;
    albumRegexCache.delete(oldestKey);
  }
  albumRegexCache.set(albClean, pair);
  return pair;
}

function decodeHtml(value = '') {
  const str = String(value);
  if (!str.includes('&')) return str;
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function normalizeDashes(value = '') {
  return String(value).replace(UNICODE_DASH_RE, '-');
}

function cleanNormalizedTitle(normalizedLowerTitle, album = '') {
  let t = normalizedLowerTitle;
  const hasBracket = t.includes('(') || t.includes('[') || t.includes('{');
  const hasDash = t.includes('-');

  if (hasBracket || hasDash) {
    // If album name is present, remove (Album Name) or - Album Name from title
    if (album) {
      const albClean = normalizeDashes(decodeHtml(album)).toLowerCase().replace(NON_ALNUM_SPACE_RE, ' ').trim();
      if (albClean.length > 2 && t.includes(albClean)) {
        const [bracketRe, dashRe] = getAlbumRegexPair(albClean);
        if (hasBracket) t = t.replace(bracketRe, ' ');
        if (hasDash) t = t.replace(dashRe, ' ');
      }
    }

    // Strip release packaging variations (soundtrack, movie name, video, deluxe, single/album tag, remaster)
    if (hasBracket) t = t.replace(PACKAGING_BRACKET_RE, ' ');
    if (hasDash) t = t.replace(PACKAGING_DASH_RE, ' ');
  }

  // Strip feat./ft./with tags
  t = t.replace(FEAT_RE, ' ');

  // Unicode-safe alphanumeric normalization
  t = t.replace(NON_ALNUM_SPACE_RE, ' ').replace(MULTI_SPACE_RE, ' ').trim();
  return t;
}

function cleanTitle(rawTitle = '', album = '') {
  const normalized = normalizeDashes(decodeHtml(rawTitle || '')).toLowerCase();
  return cleanNormalizedTitle(normalized, album);
}

function getTitleRootFromNormalized(normalizedLowerTitle) {
  let t = normalizedLowerTitle;
  const idx = t.search(TITLE_ROOT_SPLIT_RE);
  if (idx > 0) t = t.slice(0, idx);
  return t.replace(NON_ALNUM_SPACE_RE, ' ').replace(MULTI_SPACE_RE, ' ').trim();
}

function getTitleRoot(rawTitle = '') {
  const normalized = normalizeDashes(decodeHtml(rawTitle || '')).toLowerCase();
  return getTitleRootFromNormalized(normalized);
}

function getArtistTokens(rawArtist = '') {
  const a = decodeHtml(rawArtist || '').toLowerCase();
  return a.split(ARTIST_SPLIT_RE)
    .map((p) => p.replace(NON_ALNUM_SPACE_RE, ' ').replace(MULTI_SPACE_RE, ' ').trim())
    .filter((p) => p.length > 1);
}

function songIdentityIds(song = {}) {
  const ids = [];
  for (let i = 0; i < IDENTITY_FIELDS.length; i++) {
    const value = song[IDENTITY_FIELDS[i]];
    if (value === undefined || value === null || value === '') continue;
    ids.push(String(value));
  }
  return ids;
}

function hasRootPrefix(title, root) {
  if (!title || !root || !title.startsWith(root)) return false;
  const next = title.slice(root.length, root.length + 1);
  return !next || !ALNUM_CHAR_RE.test(next);
}

function firstWord(str) {
  if (!str) return '';
  const idx = str.indexOf(' ');
  return idx === -1 ? str : str.slice(0, idx);
}

function extractTrackMeta(song, precomputedIds = null) {
  const ids = precomputedIds || songIdentityIds(song);
  const rawTitle = song.title || song.name || '';
  let isAlt = false;
  let title = '';
  let root = '';
  if (rawTitle) {
    const normalizedTitle = normalizeDashes(decodeHtml(rawTitle)).toLowerCase();
    isAlt = ALT_VERSION_RE.test(normalizedTitle);
    title = cleanNormalizedTitle(normalizedTitle, song.album);
    root = getTitleRootFromNormalized(normalizedTitle);
  }
  const duration = Number(song.duration_seconds || song.duration || 0);
  const artists = getArtistTokens(song.primary_artists || song.primaryArtists || song.artist || '');
  return {
    ids,
    rawTitle,
    isAlt,
    duration,
    title,
    root,
    titleFirst: firstWord(title),
    rootFirst: firstWord(root),
    artists,
  };
}

function areDuplicateMeta(metaA, metaB) {
  if (metaA.ids.length && metaB.ids.length) {
    for (let i = 0; i < metaA.ids.length; i++) {
      if (metaB.ids.includes(metaA.ids[i])) return true;
    }
  }

  if (!metaA.rawTitle || !metaB.rawTitle) return false;
  if (metaA.isAlt !== metaB.isAlt) return false;

  const durationMatches = metaA.duration === 0 || metaB.duration === 0 || Math.abs(metaA.duration - metaB.duration) <= 8;
  const isExactTitle = Boolean(metaA.title && metaB.title && metaA.title === metaB.title);
  const isRootMatch = durationMatches && Boolean(
    metaA.root && metaB.root && metaA.root.length >= 3 && metaB.root.length >= 3 &&
    (metaA.root === metaB.root || hasRootPrefix(metaA.title, metaB.root) || hasRootPrefix(metaB.title, metaA.root))
  );

  if (!isExactTitle && !isRootMatch) return false;

  if (!metaA.artists.length || !metaB.artists.length) return durationMatches;

  const sharedArtist = metaA.artists.some((a) => metaB.artists.some((b) => a === b || a.includes(b) || b.includes(a)));
  return sharedArtist && durationMatches;
}

function areDuplicateTracks(songA, songB) {
  if (!songA || !songB) return false;
  return areDuplicateMeta(extractTrackMeta(songA), extractTrackMeta(songB));
}

function addBucket(map, key, idx) {
  if (!key) return;
  let bucket = map.get(key);
  if (!bucket) {
    bucket = [idx];
    map.set(key, bucket);
  } else if (!bucket.includes(idx)) {
    bucket.push(idx);
  }
}

function deduplicateSongs(songs = []) {
  if (!Array.isArray(songs)) return [];
  const result = [];
  const metas = [];
  const idToIndex = new Map();
  const titleBuckets = new Map();
  const rootBuckets = new Map();
  const firstWordBuckets = new Map();

  const indexMeta = (meta, idx) => {
    for (const id of meta.ids) {
      if (!idToIndex.has(id)) idToIndex.set(id, idx);
    }
    if (meta.title) addBucket(titleBuckets, meta.title, idx);
    if (meta.root && meta.root.length >= 3) addBucket(rootBuckets, meta.root, idx);
    if (meta.titleFirst) addBucket(firstWordBuckets, meta.titleFirst, idx);
    if (meta.rootFirst && meta.rootFirst !== meta.titleFirst) addBucket(firstWordBuckets, meta.rootFirst, idx);
  };

  const findInBucket = (bucket, meta, bestIndex) => {
    if (!bucket) return bestIndex;
    for (let i = 0; i < bucket.length; i++) {
      const idx = bucket[i];
      if (idx >= bestIndex) break;
      if (areDuplicateMeta(metas[idx], meta)) {
        return idx;
      }
    }
    return bestIndex;
  };

  for (const song of songs) {
    if (!song) continue;
    const ids = songIdentityIds(song);
    let existingIndex = Infinity;

    for (let i = 0; i < ids.length; i++) {
      const idx = idToIndex.get(ids[i]);
      if (idx !== undefined && idx < existingIndex) existingIndex = idx;
    }

    let meta = null;
    if (existingIndex === Infinity) {
      meta = extractTrackMeta(song, ids);

      if (meta.title) existingIndex = findInBucket(titleBuckets.get(meta.title), meta, existingIndex);
      if (existingIndex > 0 && meta.root && meta.root.length >= 3) {
        existingIndex = findInBucket(rootBuckets.get(meta.root), meta, existingIndex);
      }
      if (existingIndex > 0 && meta.titleFirst) {
        existingIndex = findInBucket(firstWordBuckets.get(meta.titleFirst), meta, existingIndex);
      }
      if (existingIndex > 0 && meta.rootFirst && meta.rootFirst !== meta.titleFirst) {
        existingIndex = findInBucket(firstWordBuckets.get(meta.rootFirst), meta, existingIndex);
      }
    }

    if (existingIndex === Infinity) {
      const idx = result.length;
      result.push(song);
      metas.push(meta);
      indexMeta(meta, idx);
    } else {
      // If the incoming duplicate has more complete metadata (e.g. valid play_url / url or img), upgrade it
      const existing = result[existingIndex];
      const existingHasUrl = Boolean(existing.play_url || existing.url);
      const incomingHasUrl = Boolean(song.play_url || song.url);
      if (!existingHasUrl && incomingHasUrl) {
        const merged = { ...song };
        for (const [key, value] of Object.entries(existing)) {
          if (value === undefined || value === null || value === '') continue;
          if (merged[key] === undefined || merged[key] === null || merged[key] === '') merged[key] = value;
        }
        result[existingIndex] = merged;
        const mergedMeta = extractTrackMeta(merged);
        metas[existingIndex] = mergedMeta;
        indexMeta(mergedMeta, existingIndex);
      }
    }
  }
  return result;
}

module.exports = {
  cleanTitle,
  getTitleRoot,
  getArtistTokens,
  areDuplicateTracks,
  deduplicateSongs,
  decodeHtml,
};
