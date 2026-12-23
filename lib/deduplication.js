const UNICODE_DASH_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
const ALT_VERSION_RE = /\b(?:remix(?:es|ed)?|acoustic|lo[\s-]?fi|live|slowed(?:\s+and\s+reverb)?|sped[\s-]*up|speed[\s-]*up|orchestral|piano|instrumental|karaoke|club\s+mix|mix|reprise|original\s+mix|radio\s+edit|edit|rework|vip(?:\s+mix)?|unplugged|mashup|cover|extended(?:\s+version)?|dj\s+mix)\b/i;
const NON_ALNUM_SPACE_RE = /[^\p{L}\p{N}\s]/gu;
const MULTI_SPACE_RE = /\s+/g;
const ESCAPE_REGEX_RE = /[.*+?^${}()|[\]\\]/g;
const PACKAGING_BRACKET_RE = /\s*[\(\[\{]\s*(?:from\s+["']?[^()\[\]]+["']?|original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|soundtrack\s+version|ost\s+version|ost|(?:official\s+)?(?:music\s+)?video|(?:official\s+)?(?:music\s+)?audio|video\s+song|audio\s+song|full\s+song|lyric\s+video|lyrics|official|clean|explicit|deluxe(?:\s+edition)?|bonus\s+track|single\s+version|album\s+version|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?)\s*[\)\]\}]/gi;
const PACKAGING_BRACKET_TEST_RE = new RegExp(PACKAGING_BRACKET_RE.source, 'i');
const PACKAGING_DASH_RE = /\s*-\s*(?:from\s+["']?[^-\n]+["']?|soundtrack(?:\s+version)?|ost(?:\s+version)?|single(?:\s+version)?|album\s+version|(?:official\s+)?(?:music\s+)?(?:audio|video)|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?).*$/i;
const FEAT_RE = /\s*[\(\[\{]?(?:feat\.?|ft\.?|featuring|with)\s+[^()\[\]]+[\)\]\}]?/gi;
const TITLE_ROOT_SPLIT_RE = /[\p{Ps}\-]/u;
const ARTIST_SPLIT_RE = /[,&/|]/;
const ALNUM_CHAR_RE = /[\p{L}\p{N}]/u;
const IDENTITY_FIELDS = ['id', 'saavn_id', 'saavnId', 'song_id', 'songId'];

const VARIOUS_ARTISTS_RE = /^(?:various(?:\s+artists)?|va|v\.a\.|multiple\s+artists|compilation)$/i;
const COMPILATION_ALBUM_PATTERNS = [
  /\b(?:19\d{2}|20\d{2})\s+(?:hits|top\s+hits|chartbusters|songs|pop|bollywood|punjabi|indie|mix|party|viral|trending|favorites|favourites|essentials|rewind|throwback|best|anthems|bang(?:ers)?|club)\b/i,
  /\b(?:hits|top\s+hits|viral\s+songs|trending|chartbusters|best\s+of|party\s+hits|love\s+hits|sad\s+hits|romantic\s+hits|bollywood\s+hits|punjabi\s+hits|pop\s+hits|dance\s+hits|summer\s+hits|winter\s+hits|monsoon\s+hits|party\s+songs|top\s+songs|new\s+songs)\s+(?:of\s+)?(?:19\d{2}|20\d{2})\b/i,
  /\bnow\s+that['’]?s\s+what\s+i\s+call\b/i,
  /\b(?:top|best|greatest|ultimate|mega|super|all[\s-]?time|biggest|essential|non[\s-]?stop|evergreen|golden|classic|superhit|blockbuster|chart[\s-]?topping|most\s+played|viral)\s+(?:hits|songs|tracks|chartbusters|collection|anthology|classics|favorites|favourites|anthems|jukebox|melodies|numbers)\b/i,
  /\b(?:best\s+of|hits\s+of|essentials\s+of|greatest\s+hits|hit\s+machine|chart\s+toppers|chartbusters|non[\s-]?stop\s+hits|jukebox|various\s+artists)\b/i,
  /\b(?:workout|gym|running|cardio|party|club|road\s+trip|drive|driving|chill|study|focus|sleep|morning|evening|late\s+night|weekend|friday|summer|winter|monsoon|rainy|romantic|love|sad|heartbreak|breakup|wedding|sangeet|garba|holi|diwali|christmas|new\s+year|throwback|retro|90s|80s|2000s|2010s|2020s)\s+(?:hits|mix|playlist|vibes|jams|anthems|songs|tracks|essentials|collection|party)\b/i,
  /\b(?:top\s+(?:10|20|25|40|50|100)|hot\s+100|billboard|tiktok|reels|instagram|spotify|apple\s+music|trending\s+now|viral\s+hits|today['’]?s\s+hits|fresh\s+hits|new\s+music\s+friday)\b/i,
  /\b(?:compilation|anthology|box\s+set|collector['’]?s\s+edition|megamix|mashup\s+hits)\b/i,
  /\b(?:hits|mix|collection|jukebox|party)\s*(?:vol(?:ume)?\.?\s*\d+|#\d+)\b/i,
  /\b\w+\s+hits\b/i,
];
const COMPILATION_ALBUM_RE = new RegExp(
  COMPILATION_ALBUM_PATTERNS.map((re) => `(?:${re.source})`).join('|'),
  'i'
);
const FALLBACK_ART_RE = /(?:^|\/)(?:dtunes\.svg|icon\.png|dtunes_logo\.png)$/i;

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

function getAltVersionTag(normalizedLowerTitle = '') {
  if (!normalizedLowerTitle) return '';
  const match = normalizedLowerTitle.match(ALT_VERSION_RE);
  if (!match) return '';
  return match[0].toLowerCase().replace(/[\s-]+/g, ' ').trim();
}

function isVariousArtists(rawArtist = '') {
  const cleaned = decodeHtml(rawArtist || '').trim();
  if (!cleaned) return false;
  return VARIOUS_ARTISTS_RE.test(cleaned);
}

function isCompilationAlbum(rawAlbum = '') {
  const album = normalizeDashes(decodeHtml(rawAlbum || '')).trim();
  if (!album) return false;
  return COMPILATION_ALBUM_RE.test(album);
}

function isCompilationRelease(song = {}) {
  if (!song || typeof song !== 'object') return false;
  const album = song.album?.name || song.album || song.album_name || song.albumTitle || '';
  const artist = song.primary_artists || song.primaryArtists || song.artist || '';
  if (isVariousArtists(artist)) return true;
  if (isCompilationAlbum(album)) return true;
  return false;
}

function hasValidArtwork(song = {}) {
  const img = String(song.img || song.image_url || song.artwork_url || '').trim();
  if (!img || img === 'undefined' || img === 'null') return false;
  if (FALLBACK_ART_RE.test(img)) return false;
  return img.startsWith('http://') || img.startsWith('https://');
}

function getArtworkQualityBonus(song = {}) {
  const img = String(song.img || song.image_url || song.artwork_url || '');
  if (!hasValidArtwork(song)) return -30;
  if (img.includes('500x500')) return 8;
  if (img.includes('150x150')) return 3;
  return 5;
}

function computeTrackReleaseInfo(song = {}, meta = null, currentYear = new Date().getFullYear() + 1) {
  if (!song || typeof song !== 'object') {
    return { score: -1000, isCompilation: false };
  }
  let score = 0;
  const rawAlbum = song.album?.name || song.album || song.album_name || '';
  const album = normalizeDashes(decodeHtml(rawAlbum)).trim();
  const compAlbumRaw = rawAlbum || song.albumTitle || '';
  const artist = song.primary_artists || song.primaryArtists || song.artist || '';
  const rawTitle = meta ? meta.rawTitle : (song.title || song.name || '');
  const cleanT = meta ? meta.title : cleanTitle(rawTitle, album);
  const various = meta ? meta.variousArtists : isVariousArtists(artist);
  const compilation = meta && meta.isCompilation !== undefined
    ? meta.isCompilation
    : (various || isCompilationAlbum(compAlbumRaw));

  if (compilation) {
    score -= 120;
  } else if (album) {
    score += 45;
    const cleanAlb = album.toLowerCase().replace(NON_ALNUM_SPACE_RE, ' ').replace(MULTI_SPACE_RE, ' ').trim();
    if (cleanT && cleanAlb && cleanAlb === cleanT) {
      // Original single / self-titled release
      score += 15;
    }
  }

  if (various) {
    score -= 60;
  }

  const hasUrl = Boolean(song.play_url || song.url);
  if (hasUrl) score += 35;
  else score -= 45;

  score += getArtworkQualityBonus(song);

  // Earlier release year among non-compilations is more likely to be the original release
  const year = Number(song.year || 0);
  if (!compilation && Number.isFinite(year) && year >= 1950 && year <= currentYear) {
    score += Math.max(0, Math.min(25, Math.round((currentYear - year) * 0.5)));
  }

  // Prefer cleaner titles without excessive packaging noise when tied
  if (rawTitle && !PACKAGING_BRACKET_TEST_RE.test(rawTitle) && !PACKAGING_DASH_RE.test(rawTitle)) {
    score += 4;
  }

  if (meta) {
    meta.isCompilation = compilation;
    meta.releaseScore = score;
  }

  return { score, isCompilation: compilation };
}

function getTrackReleaseInfo(song, meta, currentYear) {
  if (meta && meta.releaseScore !== undefined && meta.isCompilation !== undefined) {
    return { score: meta.releaseScore, isCompilation: meta.isCompilation };
  }
  return computeTrackReleaseInfo(song, meta, currentYear);
}

function scoreTrackRelease(song = {}, currentYear = new Date().getFullYear() + 1) {
  return computeTrackReleaseInfo(song, null, currentYear).score;
}

function getTrackIdentityKey(song = {}) {
  if (!song || typeof song !== 'object') return '';
  const rawTitle = song.title || song.name || '';
  if (!rawTitle) return '';
  const normalizedTitle = normalizeDashes(decodeHtml(rawTitle)).toLowerCase();
  const title = cleanNormalizedTitle(normalizedTitle, song.album?.name || song.album || '');
  if (!title) return '';
  const altTag = getAltVersionTag(normalizedTitle);
  const artists = getArtistTokens(song.primary_artists || song.primaryArtists || song.artist || '')
    .filter((token) => !VARIOUS_ARTISTS_RE.test(token));
  const primaryArtist = artists[0] || '';
  return `${title}|${primaryArtist}|${altTag}`;
}

function mergeDuplicateTracksWithInfo(existing, incoming, existingInfo, incomingInfo) {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const incomingWins = incomingInfo.score > existingInfo.score;
  const winner = incomingWins ? incoming : existing;
  const loser = incomingWins ? existing : incoming;
  const winnerIsComp = incomingWins ? incomingInfo.isCompilation : existingInfo.isCompilation;
  const loserIsComp = incomingWins ? existingInfo.isCompilation : incomingInfo.isCompilation;

  let merged = winner;
  let cloned = false;
  const ensureClone = () => {
    if (!cloned) {
      merged = { ...winner };
      cloned = true;
    }
    return merged;
  };

  // Never let a compilation overwrite an original's artwork or album,
  // and if winner lacks valid artwork, adopt loser's valid artwork (especially if non-compilation).
  if (!hasValidArtwork(winner) && hasValidArtwork(loser)) {
    const loserArt = loser.img || loser.image_url || loser.artwork_url || '';
    if (loserArt) {
      const target = ensureClone();
      target.img = loserArt;
      if ('image_url' in target || 'image_url' in loser) target.image_url = loserArt;
      if ('artwork_url' in target || 'artwork_url' in loser) target.artwork_url = loserArt;
    }
  } else if (winnerIsComp && !loserIsComp && hasValidArtwork(loser)) {
    const loserArt = loser.img || loser.image_url || loser.artwork_url || '';
    if (loserArt) {
      const target = ensureClone();
      target.img = loserArt;
      if ('image_url' in target || 'image_url' in loser) target.image_url = loserArt;
      if ('artwork_url' in target || 'artwork_url' in loser) target.artwork_url = loserArt;
    }
    if (loser.album && merged.album !== loser.album) {
      ensureClone().album = loser.album;
    }
    if (loser.year && merged.year !== loser.year) {
      ensureClone().year = loser.year;
    }
  }

  // Fill in any missing non-empty metadata fields from loser (e.g. play_url/url, album, duration, playedAt)
  for (const key in loser) {
    if (!Object.prototype.hasOwnProperty.call(loser, key)) continue;
    const value = loser[key];
    if (value === undefined || value === null || value === '') continue;
    if (key === 'img' || key === 'image_url' || key === 'artwork_url') continue;
    if (key === 'album' && !winnerIsComp && loserIsComp) continue;
    if (merged[key] === undefined || merged[key] === null || merged[key] === '') {
      ensureClone()[key] = value;
    }
  }

  return merged;
}

function mergeDuplicateTracks(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;
  const currentYear = new Date().getFullYear() + 1;
  const existingInfo = computeTrackReleaseInfo(existing, null, currentYear);
  const incomingInfo = computeTrackReleaseInfo(incoming, null, currentYear);
  return mergeDuplicateTracksWithInfo(existing, incoming, existingInfo, incomingInfo);
}

function extractTrackMeta(song, precomputedIds = null) {
  const ids = precomputedIds || songIdentityIds(song);
  const rawTitle = song.title || song.name || '';
  let isAlt = false;
  let altTag = '';
  let title = '';
  let root = '';
  if (rawTitle) {
    const normalizedTitle = normalizeDashes(decodeHtml(rawTitle)).toLowerCase();
    altTag = getAltVersionTag(normalizedTitle);
    isAlt = Boolean(altTag);
    title = cleanNormalizedTitle(normalizedTitle, song.album?.name || song.album || '');
    root = getTitleRootFromNormalized(normalizedTitle);
  }
  const duration = Number(song.duration_seconds || song.duration || 0);
  const rawArtist = song.primary_artists || song.primaryArtists || song.artist || '';
  const variousArtists = isVariousArtists(rawArtist);
  const artists = variousArtists ? [] : getArtistTokens(rawArtist);
  return {
    ids,
    rawTitle,
    isAlt,
    altTag,
    duration,
    title,
    root,
    titleFirst: firstWord(title),
    rootFirst: firstWord(root),
    artists,
    variousArtists,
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
  if (metaA.isAlt && metaA.altTag !== metaB.altTag) return false;

  const durationMatches = metaA.duration === 0 || metaB.duration === 0 || Math.abs(metaA.duration - metaB.duration) <= 8;
  const isExactTitle = Boolean(metaA.title && metaB.title && metaA.title === metaB.title);
  const isRootMatch = durationMatches && Boolean(
    metaA.root && metaB.root && metaA.root.length >= 3 && metaB.root.length >= 3 &&
    (metaA.root === metaB.root || hasRootPrefix(metaA.title, metaB.root) || hasRootPrefix(metaB.title, metaA.root))
  );

  if (!isExactTitle && !isRootMatch) return false;

  if (metaA.variousArtists || metaB.variousArtists) {
    return isExactTitle && durationMatches;
  }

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

function createDuplicateIndex() {
  const metas = [];
  const idToIndex = new Map();
  const titleBuckets = new Map();
  const rootBuckets = new Map();
  const firstWordBuckets = new Map();

  const indexIds = (ids, idx) => {
    for (let i = 0; i < ids.length; i++) {
      if (!idToIndex.has(ids[i])) idToIndex.set(ids[i], idx);
    }
  };

  const indexMeta = (meta, idx) => {
    indexIds(meta.ids, idx);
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

  const findDuplicate = (song, precomputedMeta = null) => {
    if (!song) return { index: -1, meta: precomputedMeta, ids: [] };
    const ids = precomputedMeta ? precomputedMeta.ids : songIdentityIds(song);
    let existingIndex = Infinity;

    for (let i = 0; i < ids.length; i++) {
      const idx = idToIndex.get(ids[i]);
      if (idx !== undefined && idx < existingIndex) existingIndex = idx;
    }

    let meta = precomputedMeta;
    if (existingIndex === Infinity) {
      if (!meta) meta = extractTrackMeta(song, ids);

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

    return {
      index: existingIndex === Infinity ? -1 : existingIndex,
      meta,
      ids,
    };
  };

  const has = (song, precomputedMeta = null) => findDuplicate(song, precomputedMeta).index !== -1;

  const add = (song, precomputedMeta = null, precomputedIds = null) => {
    const idx = metas.length;
    const finalMeta = precomputedMeta || extractTrackMeta(song, precomputedIds);
    metas.push(finalMeta);
    indexMeta(finalMeta, idx);
    return idx;
  };

  const replace = (idx, meta) => {
    metas[idx] = meta;
    indexMeta(meta, idx);
  };

  const getMeta = (idx) => metas[idx];

  return {
    findDuplicate,
    has,
    add,
    replace,
    indexIds,
    getMeta,
  };
}

function deduplicateSongs(songs = [], options = {}) {
  if (!Array.isArray(songs)) return [];
  const currentYear = new Date().getFullYear() + 1;
  const result = [];
  const dupIndex = createDuplicateIndex();

  for (const song of songs) {
    if (!song) continue;
    const { index: existingIndex, meta, ids } = dupIndex.findDuplicate(song);

    if (existingIndex === -1) {
      result.push(song);
      dupIndex.add(song, meta, ids);
    } else {
      const existing = result[existingIndex];
      const existingMeta = dupIndex.getMeta(existingIndex);
      const existingInfo = getTrackReleaseInfo(existing, existingMeta, currentYear);
      const incomingInfo = getTrackReleaseInfo(song, meta, currentYear);
      const merged = mergeDuplicateTracksWithInfo(existing, song, existingInfo, incomingInfo);
      if (merged !== existing) {
        result[existingIndex] = merged;
        const mergedMeta = (merged === song && meta) ? meta : extractTrackMeta(merged);
        dupIndex.replace(existingIndex, mergedMeta);
      } else {
        // Still index incoming IDs so future duplicates referencing the loser ID collapse cleanly
        dupIndex.indexIds(ids, existingIndex);
      }
    }
  }

  if (options && options.deprioritizeCompilations && result.length > 1) {
    const originals = [];
    const compilations = [];
    for (let i = 0; i < result.length; i++) {
      const meta = dupIndex.getMeta(i);
      const isComp = meta && meta.isCompilation !== undefined
        ? meta.isCompilation
        : (meta
          ? (meta.isCompilation = (meta.variousArtists || isCompilationAlbum(result[i].album?.name || result[i].album || result[i].album_name || result[i].albumTitle || '')))
          : isCompilationRelease(result[i]));
      if (isComp) compilations.push(result[i]);
      else originals.push(result[i]);
    }
    if (originals.length > 0 && compilations.length > 0) {
      return [...originals, ...compilations];
    }
  }

  return result;
}

module.exports = {
  cleanTitle,
  getTitleRoot,
  getArtistTokens,
  songIdentityIds,
  extractTrackMeta,
  areDuplicateMeta,
  createDuplicateIndex,
  getTrackIdentityKey,
  isVariousArtists,
  isCompilationAlbum,
  isCompilationRelease,
  scoreTrackRelease,
  mergeDuplicateTracks,
  areDuplicateTracks,
  deduplicateSongs,
  decodeHtml,
};
