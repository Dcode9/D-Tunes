const UNICODE_DASH_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
const ALT_VERSION_RE = /\b(?:remix(?:es|ed)?|acoustic|lo[\s-]?fi|live|slowed(?:\s+and\s+reverb)?|sped[\s-]*up|speed[\s-]*up|orchestral|piano|instrumental|karaoke|club\s+mix|mix|reprise|original\s+mix|radio\s+edit|edit|rework|vip(?:\s+mix)?|unplugged|mashup|cover|extended(?:\s+version)?|dj\s+mix)\b/i;
const ASCII_NON_ALNUM_SPACE_RE = /[^a-z0-9\s]/g;
const NON_ALNUM_SPACE_RE = /[^\p{L}\p{N}\s]/gu;
const MULTI_SPACE_RE = /\s+/g;
const ESCAPE_REGEX_RE = /[.*+?^${}()|[\]\\]/g;
const PACKAGING_BRACKET_RE = /\s*[\(\[\{]\s*(?:from\s+["']?[^()\[\]]+["']?|original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|soundtrack\s+version|ost\s+version|ost|(?:official\s+)?(?:music\s+)?video|(?:official\s+)?(?:music\s+)?audio|video\s+song|audio\s+song|full\s+song|lyric\s+video|lyrics|official|clean|explicit|deluxe(?:\s+edition)?|bonus\s+track|single\s+version|album\s+version|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?)\s*[\)\]\}]/gi;
const PACKAGING_BRACKET_TEST_RE = new RegExp(PACKAGING_BRACKET_RE.source, 'i');
const PACKAGING_DASH_RE = /\s*-\s*(?:from\s+["']?[^-\n]+["']?|soundtrack(?:\s+version)?|ost(?:\s+version)?|single(?:\s+version)?|album\s+version|(?:official\s+)?(?:music\s+)?(?:audio|video)|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?).*$/i;
const FEAT_RE = /\s*[\(\[\{]?(?:feat\.?|ft\.?|featuring|with)\s+[^()\[\]]+[\)\]\}]?/gi;
const TITLE_ROOT_SPLIT_RE = /[\p{Ps}\-]/u;
const ASCII_TITLE_ROOT_SPLIT_RE = /[([{-]/;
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
const COMP_ALBUM_CACHE_MAX = 512;
const compAlbumCache = new Map();
const ARTIST_PARSE_CACHE_MAX = 512;
const artistParseCache = new Map();
const TITLE_PARSE_CACHE_MAX = 512;
const titleParseCache = new Map();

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

function isPureAscii(str) {
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) > 127) return false;
  }
  return true;
}

function normalizeDashes(value = '') {
  const str = String(value);
  return isPureAscii(str) ? str : str.replace(UNICODE_DASH_RE, '-');
}

// Fast-path alphanumeric + single-space normalizer for already-lowercased strings.
// Preserves exact Unicode behavior by falling back to NON_ALNUM_SPACE_RE on any non-ASCII char.
function normalizeAlnumSpaceLower(str) {
  const len = str.length;
  if (len === 0) return '';
  let start = 0;
  while (start < len && str.charCodeAt(start) === 32) start++;
  if (start === len) return '';
  let end = len;
  while (end > start && str.charCodeAt(end - 1) === 32) end--;

  let clean = true;
  let prevSpace = false;
  for (let i = start; i < end; i++) {
    const c = str.charCodeAt(i);
    if (c > 127) {
      return str.replace(NON_ALNUM_SPACE_RE, ' ').replace(MULTI_SPACE_RE, ' ').trim();
    }
    if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57)) {
      prevSpace = false;
    } else if (c === 32 && !prevSpace) {
      prevSpace = true;
    } else {
      clean = false;
      // Continue scanning for non-ASCII before taking ASCII path
      for (let j = i + 1; j < end; j++) {
        if (str.charCodeAt(j) > 127) {
          return str.replace(NON_ALNUM_SPACE_RE, ' ').replace(MULTI_SPACE_RE, ' ').trim();
        }
      }
      break;
    }
  }
  if (clean) {
    return (start === 0 && end === len) ? str : str.slice(start, end);
  }
  const sliced = (start === 0 && end === len) ? str : str.slice(start, end);
  return sliced.replace(ASCII_NON_ALNUM_SPACE_RE, ' ').replace(MULTI_SPACE_RE, ' ').trim();
}

function hasFeatKeyword(str) {
  return str.includes('feat') || str.includes('ft') || str.includes('with');
}

function cleanNormalizedTitle(normalizedLowerTitle, album = '') {
  let t = normalizedLowerTitle;
  let hasBracket = t.includes('(') || t.includes('[') || t.includes('{');
  let hasDash = t.includes('-');

  if (hasBracket || hasDash) {
    // Strip release packaging variations first (soundtrack, movie name, video, deluxe, single/album tag, remaster)
    if (hasBracket) t = t.replace(PACKAGING_BRACKET_RE, ' ');
    if (hasDash) t = t.replace(PACKAGING_DASH_RE, ' ');

    // If album name is present and brackets/dashes remain, remove (Album Name) or - Album Name from title
    if (album) {
      hasBracket = t.includes('(') || t.includes('[') || t.includes('{');
      hasDash = t.includes('-');
      if (hasBracket || hasDash) {
        const albLower = normalizeDashes(decodeHtml(album)).toLowerCase();
        const albClean = normalizeAlnumSpaceLower(albLower);
        if (albClean.length > 2 && t.includes(albClean)) {
          const [bracketRe, dashRe] = getAlbumRegexPair(albClean);
          if (hasBracket) t = t.replace(bracketRe, ' ');
          if (hasDash) t = t.replace(dashRe, ' ');
        }
      }
    }
  }

  // Strip feat./ft./with tags only when a trigger keyword is present
  if (hasFeatKeyword(t)) {
    t = t.replace(FEAT_RE, ' ');
  }

  // Unicode-safe alphanumeric normalization with clean-ASCII fast path
  return normalizeAlnumSpaceLower(t);
}

function cleanTitle(rawTitle = '', album = '') {
  const normalized = normalizeDashes(decodeHtml(rawTitle || '')).toLowerCase();
  return cleanNormalizedTitle(normalized, album);
}

function getTitleRootFromNormalized(normalizedLowerTitle) {
  let t = normalizedLowerTitle;
  const idx = t.search(isPureAscii(t) ? ASCII_TITLE_ROOT_SPLIT_RE : TITLE_ROOT_SPLIT_RE);
  if (idx > 0) t = t.slice(0, idx);
  return normalizeAlnumSpaceLower(t);
}

function getTitleRoot(rawTitle = '') {
  const normalized = normalizeDashes(decodeHtml(rawTitle || '')).toLowerCase();
  return getTitleRootFromNormalized(normalized);
}

function getArtistTokensDecoded(decodedArtist = '') {
  if (!decodedArtist) return [];
  const a = decodedArtist.toLowerCase();
  if (!ARTIST_SPLIT_RE.test(a)) {
    const cleaned = normalizeAlnumSpaceLower(a);
    return cleaned.length > 1 ? [cleaned] : [];
  }
  const parts = a.split(ARTIST_SPLIT_RE);
  const tokens = [];
  for (let i = 0; i < parts.length; i++) {
    const cleaned = normalizeAlnumSpaceLower(parts[i]);
    if (cleaned.length > 1) tokens.push(cleaned);
  }
  return tokens;
}

function getArtistTokens(rawArtist = '') {
  if (!rawArtist) return [];
  return getArtistTokensDecoded(decodeHtml(rawArtist));
}

function extractArtistWordsFromTokens(artists) {
  if (!artists || !artists.length) return [];
  if (artists.length === 1 && !artists[0].includes(' ')) return artists;
  const words = [];
  for (let i = 0; i < artists.length; i++) {
    const token = artists[i];
    if (!token.includes(' ')) {
      if (token.length > 1 && !words.includes(token)) words.push(token);
      continue;
    }
    const parts = token.split(' ');
    let added = false;
    for (let j = 0; j < parts.length; j++) {
      const w = parts[j];
      if (w.length >= 2) {
        if (!words.includes(w)) words.push(w);
        added = true;
      }
    }
    if (!added && token.length > 1 && !words.includes(token)) {
      words.push(token);
    }
  }
  return words;
}

function getMetaArtistWords(meta) {
  if (meta.artistWords) return meta.artistWords;
  meta.artistWords = extractArtistWordsFromTokens(meta.artists);
  return meta.artistWords;
}

function songIdentityIds(song = {}) {
  const ids = [];
  const v0 = song.id;
  if (v0 !== undefined && v0 !== null && v0 !== '') ids.push(String(v0));
  const v1 = song.saavn_id;
  if (v1 !== undefined && v1 !== null && v1 !== '') ids.push(String(v1));
  const v2 = song.saavnId;
  if (v2 !== undefined && v2 !== null && v2 !== '') ids.push(String(v2));
  const v3 = song.song_id;
  if (v3 !== undefined && v3 !== null && v3 !== '') ids.push(String(v3));
  const v4 = song.songId;
  if (v4 !== undefined && v4 !== null && v4 !== '') ids.push(String(v4));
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

function isVariousArtistsDecoded(decodedArtist = '') {
  const cleaned = decodedArtist.trim();
  if (!cleaned) return false;
  return VARIOUS_ARTISTS_RE.test(cleaned);
}

function isVariousArtists(rawArtist = '') {
  if (!rawArtist) return false;
  return isVariousArtistsDecoded(decodeHtml(rawArtist));
}

function testCompilationAlbumDecoded(album) {
  if (!album) return false;
  const cached = compAlbumCache.get(album);
  if (cached !== undefined) return cached;
  const result = COMPILATION_ALBUM_RE.test(album);
  if (compAlbumCache.size >= COMP_ALBUM_CACHE_MAX) {
    const oldestKey = compAlbumCache.keys().next().value;
    compAlbumCache.delete(oldestKey);
  }
  compAlbumCache.set(album, result);
  return result;
}

function isCompilationAlbum(rawAlbum = '') {
  if (!rawAlbum) return false;
  const album = normalizeDashes(decodeHtml(rawAlbum)).trim();
  return testCompilationAlbumDecoded(album);
}

function isCompilationRelease(song = {}) {
  if (!song || typeof song !== 'object') return false;
  const album = song.album?.name || song.album || song.album_name || song.albumTitle || '';
  const artist = song.primary_artists || song.primaryArtists || song.artist || '';
  if (isVariousArtists(artist)) return true;
  if (isCompilationAlbum(album)) return true;
  return false;
}

function isFallbackArt(img) {
  const len = img.length;
  if (len < 8) return false;
  const last = img.charCodeAt(len - 1) | 32;
  if (last !== 103) return false; // 'g' (svg / png)
  const prev = img.charCodeAt(len - 2) | 32;
  if (prev !== 118 && prev !== 110) return false; // 'v' (.svg) or 'n' (.png)
  return FALLBACK_ART_RE.test(img);
}

function hasValidArtwork(song = {}) {
  const img = String(song.img || song.image_url || song.artwork_url || '').trim();
  if (!img || img === 'undefined' || img === 'null') return false;
  if (!(img.startsWith('http://') || img.startsWith('https://'))) return false;
  if (isFallbackArt(img)) return false;
  return true;
}

function getArtworkQualityBonus(song = {}) {
  const img = String(song.img || song.image_url || song.artwork_url || '').trim();
  if (!img || img === 'undefined' || img === 'null' || !(img.startsWith('http://') || img.startsWith('https://')) || isFallbackArt(img)) {
    return -30;
  }
  if (img.includes('500x500')) return 8;
  if (img.includes('150x150')) return 3;
  return 5;
}

function computeTrackReleaseInfo(song = {}, meta = null, currentYear = new Date().getFullYear() + 1, existing = null, existingMeta = null) {
  if (!song || typeof song !== 'object') {
    return { score: -1000, isCompilation: false, hasValidArt: false };
  }
  let score = 0;
  const rawAlbum = song.album?.name || song.album || song.album_name || '';
  const compAlbumRaw = rawAlbum || song.albumTitle || '';
  const artist = song.primary_artists || song.primaryArtists || song.artist || '';
  const rawTitle = meta ? meta.rawTitle : (song.title || song.name || '');

  const canReuseExisting = !meta && existing && existingMeta;
  const existingRawAlbum = canReuseExisting ? (existing.album?.name || existing.album || existing.album_name || '') : '';
  const existingCompAlbumRaw = canReuseExisting ? (existingRawAlbum || existing.albumTitle || '') : '';
  const existingArtist = canReuseExisting ? (existing.primary_artists || existing.primaryArtists || existing.artist || '') : '';

  const various = meta
    ? meta.variousArtists
    : (canReuseExisting && artist === existingArtist ? existingMeta.variousArtists : isVariousArtists(artist));

  let album = '';
  let albumDecoded = false;
  const getDecodedAlbum = () => {
    if (!albumDecoded) {
      album = rawAlbum ? normalizeDashes(decodeHtml(rawAlbum)).trim() : '';
      albumDecoded = true;
    }
    return album;
  };

  let compilation;
  if (meta && meta.isCompilation !== undefined) {
    compilation = meta.isCompilation;
  } else if (various) {
    compilation = true;
  } else if (canReuseExisting && compAlbumRaw === existingCompAlbumRaw && existingMeta.isCompilation !== undefined && !existingMeta.variousArtists) {
    compilation = existingMeta.isCompilation;
  } else if (compAlbumRaw === rawAlbum) {
    compilation = testCompilationAlbumDecoded(getDecodedAlbum());
  } else {
    compilation = isCompilationAlbum(compAlbumRaw);
  }

  if (compilation) {
    score -= 120;
  } else if (rawAlbum) {
    const decAlb = getDecodedAlbum();
    if (decAlb) {
      score += 45;
      const cleanAlb = normalizeAlnumSpaceLower(decAlb.toLowerCase());
      if (cleanAlb) {
        let cleanT;
        if (meta) {
          cleanT = meta.title;
        } else if (canReuseExisting && rawTitle === existingMeta.rawTitle && rawAlbum === existingRawAlbum) {
          cleanT = existingMeta.title;
        } else if (rawTitle) {
          // Skip cleanTitle if both rawTitle and cleanAlb start with distinct ASCII alphanumeric chars
          const c0 = rawTitle.charCodeAt(0);
          const a0 = cleanAlb.charCodeAt(0);
          const rLower = (c0 >= 65 && c0 <= 90) ? c0 + 32 : c0;
          const isRAlnum = (rLower >= 97 && rLower <= 122) || (rLower >= 48 && rLower <= 57);
          const isAAlnum = (a0 >= 97 && a0 <= 122) || (a0 >= 48 && a0 <= 57);
          if (isRAlnum && isAAlnum && rLower !== a0) {
            cleanT = '';
          } else {
            cleanT = cleanTitle(rawTitle, decAlb);
          }
        } else {
          cleanT = '';
        }
        if (cleanT && cleanAlb === cleanT) {
          // Original single / self-titled release
          score += 15;
        }
      }
    }
  }

  if (various) {
    score -= 60;
  }

  const hasUrl = Boolean(song.play_url || song.url);
  if (hasUrl) score += 35;
  else score -= 45;

  const artBonus = getArtworkQualityBonus(song);
  const hasValidArt = artBonus !== -30;
  score += artBonus;

  // Earlier release year among non-compilations is more likely to be the original release
  const year = Number(song.year || 0);
  if (!compilation && Number.isFinite(year) && year >= 1950 && year <= currentYear) {
    score += Math.max(0, Math.min(25, Math.round((currentYear - year) * 0.5)));
  }

  // Prefer cleaner titles without excessive packaging noise when tied
  if (rawTitle) {
    const hasBracket = rawTitle.includes('(') || rawTitle.includes('[') || rawTitle.includes('{');
    const hasDash = rawTitle.includes('-');
    if ((!hasBracket || !PACKAGING_BRACKET_TEST_RE.test(rawTitle)) && (!hasDash || !PACKAGING_DASH_RE.test(rawTitle))) {
      score += 4;
    }
  }

  if (meta) {
    meta.isCompilation = compilation;
    meta.releaseScore = score;
    meta.hasValidArt = hasValidArt;
  }

  return { score, isCompilation: compilation, hasValidArt };
}

function getTrackReleaseInfo(song, meta, currentYear, existing = null, existingMeta = null) {
  if (meta && meta.releaseScore !== undefined && meta.isCompilation !== undefined) {
    return { score: meta.releaseScore, isCompilation: meta.isCompilation, hasValidArt: meta.hasValidArt };
  }
  return computeTrackReleaseInfo(song, meta, currentYear, existing, existingMeta);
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
  const winnerHasArt = incomingWins
    ? (incomingInfo.hasValidArt !== undefined ? incomingInfo.hasValidArt : hasValidArtwork(winner))
    : (existingInfo.hasValidArt !== undefined ? existingInfo.hasValidArt : hasValidArtwork(winner));
  const loserHasArt = incomingWins
    ? (existingInfo.hasValidArt !== undefined ? existingInfo.hasValidArt : hasValidArtwork(loser))
    : (incomingInfo.hasValidArt !== undefined ? incomingInfo.hasValidArt : hasValidArtwork(loser));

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
  if (!winnerHasArt && loserHasArt) {
    const loserArt = loser.img || loser.image_url || loser.artwork_url || '';
    if (loserArt) {
      const target = ensureClone();
      target.img = loserArt;
      if ('image_url' in target || 'image_url' in loser) target.image_url = loserArt;
      if ('artwork_url' in target || 'artwork_url' in loser) target.artwork_url = loserArt;
    }
  } else if (winnerIsComp && !loserIsComp && loserHasArt) {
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

function parseArtistInfo(rawArtist) {
  if (!rawArtist) {
    return { variousArtists: false, artists: [], artistWords: [] };
  }
  const cached = artistParseCache.get(rawArtist);
  if (cached) return cached;
  const decodedArtist = decodeHtml(rawArtist);
  const variousArtists = decodedArtist ? isVariousArtistsDecoded(decodedArtist) : false;
  const artists = variousArtists || !decodedArtist ? [] : getArtistTokensDecoded(decodedArtist);
  const info = { variousArtists, artists, artistWords: extractArtistWordsFromTokens(artists) };
  if (artistParseCache.size >= ARTIST_PARSE_CACHE_MAX) {
    const oldestKey = artistParseCache.keys().next().value;
    artistParseCache.delete(oldestKey);
  }
  artistParseCache.set(rawArtist, info);
  return info;
}

function parseTitleInfo(rawTitle, rawAlbum) {
  const key = rawAlbum ? `${rawTitle}\0${rawAlbum}` : rawTitle;
  const cached = titleParseCache.get(key);
  if (cached) return cached;

  const normalizedTitle = normalizeDashes(decodeHtml(rawTitle)).toLowerCase();
  const altTag = getAltVersionTag(normalizedTitle);
  const isAlt = Boolean(altTag);
  const hasBracket = normalizedTitle.includes('(') || normalizedTitle.includes('[') || normalizedTitle.includes('{');
  const hasDash = normalizedTitle.includes('-');
  const mayHaveFeat = hasFeatKeyword(normalizedTitle);
  const asciiTitle = isPureAscii(normalizedTitle);
  let title;
  let root;
  if (!hasBracket && !hasDash && !mayHaveFeat) {
    const splitIdx = asciiTitle ? -1 : normalizedTitle.search(TITLE_ROOT_SPLIT_RE);
    title = normalizeAlnumSpaceLower(normalizedTitle);
    root = splitIdx > 0 ? normalizeAlnumSpaceLower(normalizedTitle.slice(0, splitIdx)) : title;
  } else {
    title = cleanNormalizedTitle(normalizedTitle, rawAlbum);
    const splitIdx = normalizedTitle.search(asciiTitle ? ASCII_TITLE_ROOT_SPLIT_RE : TITLE_ROOT_SPLIT_RE);
    if (splitIdx === -1 && !hasBracket && !hasDash) {
      const strippedFeat = mayHaveFeat ? normalizedTitle.replace(FEAT_RE, ' ') : normalizedTitle;
      root = strippedFeat === normalizedTitle ? title : normalizeAlnumSpaceLower(normalizedTitle);
    } else {
      root = splitIdx > 0 ? normalizeAlnumSpaceLower(normalizedTitle.slice(0, splitIdx)) : normalizeAlnumSpaceLower(normalizedTitle);
    }
  }
  const info = {
    isAlt,
    altTag,
    title,
    root,
    titleFirst: firstWord(title),
    rootFirst: firstWord(root),
  };
  if (titleParseCache.size >= TITLE_PARSE_CACHE_MAX) {
    const oldestKey = titleParseCache.keys().next().value;
    titleParseCache.delete(oldestKey);
  }
  titleParseCache.set(key, info);
  return info;
}

function extractTrackMeta(song, precomputedIds = null) {
  const ids = precomputedIds || songIdentityIds(song);
  const rawTitle = song.title || song.name || '';
  const rawAlbum = song.album?.name || song.album || '';
  const titleInfo = rawTitle ? parseTitleInfo(rawTitle, rawAlbum) : null;
  const duration = Number(song.duration_seconds || song.duration || 0);
  const rawArtist = song.primary_artists || song.primaryArtists || song.artist || '';
  const artistInfo = parseArtistInfo(rawArtist);
  return {
    ids,
    rawTitle,
    isAlt: titleInfo ? titleInfo.isAlt : false,
    altTag: titleInfo ? titleInfo.altTag : '',
    duration,
    title: titleInfo ? titleInfo.title : '',
    root: titleInfo ? titleInfo.root : '',
    titleFirst: titleInfo ? titleInfo.titleFirst : '',
    rootFirst: titleInfo ? titleInfo.rootFirst : '',
    artists: artistInfo.artists,
    artistWords: artistInfo.artistWords,
    variousArtists: artistInfo.variousArtists,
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
  } else {
    const last = bucket[bucket.length - 1];
    if (last === idx) return;
    if (idx > last || !bucket.includes(idx)) {
      bucket.push(idx);
    }
  }
}

function createDuplicateIndex() {
  const metas = [];
  const idToIndex = new Map();
  const titleBuckets = new Map();
  const rootBuckets = new Map();
  const firstWordArtistBuckets = new Map();
  const firstWordNoArtistBuckets = new Map();
  const firstWordAllBuckets = new Map();

  const indexIds = (ids, idx) => {
    for (let i = 0; i < ids.length; i++) {
      if (!idToIndex.has(ids[i])) idToIndex.set(ids[i], idx);
    }
  };

  const indexFirstWord = (fw, meta, idx) => {
    if (!fw) return;
    addBucket(firstWordAllBuckets, fw, idx);
    if (!meta.artists.length) {
      addBucket(firstWordNoArtistBuckets, fw, idx);
      return;
    }
    let artistMap = firstWordArtistBuckets.get(fw);
    if (!artistMap) {
      artistMap = new Map();
      firstWordArtistBuckets.set(fw, artistMap);
    }
    const artistWords = getMetaArtistWords(meta);
    for (let i = 0; i < artistWords.length; i++) {
      addBucket(artistMap, artistWords[i], idx);
    }
  };

  const indexMeta = (meta, idx) => {
    indexIds(meta.ids, idx);
    if (meta.title) addBucket(titleBuckets, meta.title, idx);
    if (meta.root && meta.root.length >= 3) addBucket(rootBuckets, meta.root, idx);
    if (!meta.variousArtists) {
      if (meta.titleFirst) indexFirstWord(meta.titleFirst, meta, idx);
      if (meta.rootFirst && meta.rootFirst !== meta.titleFirst) indexFirstWord(meta.rootFirst, meta, idx);
    }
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

  const queryFirstWord = (fw, meta, bestIndex) => {
    if (!fw || bestIndex === 0) return bestIndex;
    if (!meta.artists.length) {
      return findInBucket(firstWordAllBuckets.get(fw), meta, bestIndex);
    }
    let best = firstWordNoArtistBuckets.size > 0
      ? findInBucket(firstWordNoArtistBuckets.get(fw), meta, bestIndex)
      : bestIndex;
    if (best === 0) return 0;
    const artistMap = firstWordArtistBuckets.get(fw);
    if (!artistMap) return best;
    const artistWords = getMetaArtistWords(meta);
    for (let i = 0; i < artistWords.length; i++) {
      best = findInBucket(artistMap.get(artistWords[i]), meta, best);
      if (best === 0) return 0;
    }
    return best;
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
      if (existingIndex > 0 && !meta.variousArtists) {
        if (meta.titleFirst) {
          existingIndex = queryFirstWord(meta.titleFirst, meta, existingIndex);
        }
        if (existingIndex > 0 && meta.rootFirst && meta.rootFirst !== meta.titleFirst) {
          existingIndex = queryFirstWord(meta.rootFirst, meta, existingIndex);
        }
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
      if (song === existing) continue;
      const existingMeta = dupIndex.getMeta(existingIndex);
      const existingInfo = getTrackReleaseInfo(existing, existingMeta, currentYear);
      const incomingInfo = getTrackReleaseInfo(song, meta, currentYear, existing, existingMeta);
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
