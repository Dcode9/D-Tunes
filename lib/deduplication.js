function decodeHtml(value = '') {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function normalizeDashes(value = '') {
  return String(value).replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-');
}

const ALT_VERSION_RE = /\b(?:remix(?:es|ed)?|acoustic|lo[\s-]?fi|live|slowed(?:\s+and\s+reverb)?|sped[\s-]*up|speed[\s-]*up|orchestral|piano|instrumental|karaoke|club\s+mix|mix|reprise|original\s+mix|radio\s+edit|edit|rework|vip(?:\s+mix)?)\b/i;

function cleanTitle(rawTitle = '', album = '') {
  let t = normalizeDashes(decodeHtml(rawTitle || '')).toLowerCase();

  // If album name is present, remove (Album Name) or - Album Name from title
  if (album) {
    const albClean = normalizeDashes(decodeHtml(album)).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
    if (albClean.length > 2) {
      const escaped = albClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(`[\\(\\[\\{]\\s*(?:from\\s+)?["']?${escaped}["']?\\s*[\\)\\]\\}]`, 'gi'), ' ');
      t = t.replace(new RegExp(`\\s*-\\s*(?:from\\s+)?["']?${escaped}["']?.*$`, 'gi'), ' ');
    }
  }

  // Strip release packaging variations (soundtrack, movie name, video, deluxe, single/album tag, remaster)
  t = t.replace(/\s*[\(\[\{]\s*(?:from\s+["']?[^()\[\]]+["']?|original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|soundtrack\s+version|ost\s+version|ost|(?:official\s+)?(?:music\s+)?video|(?:official\s+)?(?:music\s+)?audio|video\s+song|audio\s+song|full\s+song|lyric\s+video|lyrics|official|clean|explicit|deluxe(?:\s+edition)?|bonus\s+track|single\s+version|album\s+version|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?)\s*[\)\]\}]/gi, ' ');
  t = t.replace(/\s*-\s*(?:from\s+["']?[^-\n]+["']?|soundtrack(?:\s+version)?|ost(?:\s+version)?|single\s+version|album\s+version|(?:official\s+)?(?:music\s+)?(?:audio|video)|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?).*$/i, ' ');

  // Strip feat./ft./with tags
  t = t.replace(/\s*[\(\[\{]?(?:feat\.?|ft\.?|featuring|with)\s+[^()\[\]]+[\)\]\}]?/gi, ' ');

  // Unicode-safe alphanumeric normalization
  t = t.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return t;
}

function getTitleRoot(rawTitle = '') {
  let t = normalizeDashes(decodeHtml(rawTitle || '')).toLowerCase();
  const idx = t.search(/[\p{Ps}\-]/u);
  if (idx > 0) t = t.slice(0, idx);
  return t.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function getArtistTokens(rawArtist = '') {
  let a = decodeHtml(rawArtist || '').toLowerCase();
  return a.split(/[,&/|]/)
    .map((p) => p.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 1);
}

function songIdentityIds(song = {}) {
  const ids = [];
  for (const field of ['id', 'saavn_id', 'saavnId', 'song_id', 'songId']) {
    const value = song[field];
    if (value === undefined || value === null || value === '') continue;
    ids.push(String(value));
  }
  return ids;
}

function hasRootPrefix(title, root) {
  if (!title || !root || !title.startsWith(root)) return false;
  const next = title.slice(root.length, root.length + 1);
  return !next || !/[\p{L}\p{N}]/u.test(next);
}

function firstWord(str) {
  if (!str) return '';
  const idx = str.indexOf(' ');
  return idx === -1 ? str : str.slice(0, idx);
}

function extractTrackMeta(song) {
  const s = song && typeof song === 'object' ? song : {};
  const ids = songIdentityIds(s);
  const rawTitle = s.title || s.name || '';
  const isAlt = rawTitle ? ALT_VERSION_RE.test(normalizeDashes(rawTitle).toLowerCase()) : false;
  const duration = Number(s.duration_seconds || s.duration || 0);
  const title = rawTitle ? cleanTitle(rawTitle, s.album) : '';
  const root = rawTitle ? getTitleRoot(rawTitle) : '';
  const artists = getArtistTokens(s.primary_artists || s.primaryArtists || s.artist || '');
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

function createDuplicateIndex() {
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

  const findDuplicateIndex = (meta) => {
    if (!meta) return -1;
    let existingIndex = Infinity;

    for (const id of meta.ids) {
      const idx = idToIndex.get(id);
      if (idx !== undefined && idx < existingIndex) existingIndex = idx;
    }

    const checkBucket = (bucket) => {
      if (!bucket) return;
      for (let i = 0; i < bucket.length; i++) {
        const idx = bucket[i];
        if (idx >= existingIndex) break;
        if (areDuplicateMeta(metas[idx], meta)) {
          existingIndex = idx;
          break;
        }
      }
    };

    if (existingIndex > 0) {
      if (meta.title) checkBucket(titleBuckets.get(meta.title));
      if (meta.root && meta.root.length >= 3) checkBucket(rootBuckets.get(meta.root));
      if (meta.titleFirst) checkBucket(firstWordBuckets.get(meta.titleFirst));
      if (meta.rootFirst && meta.rootFirst !== meta.titleFirst) checkBucket(firstWordBuckets.get(meta.rootFirst));
    }

    return existingIndex === Infinity ? -1 : existingIndex;
  };

  const hasDuplicate = (meta) => {
    if (!meta) return false;
    for (const id of meta.ids) {
      if (idToIndex.has(id)) return true;
    }

    const checkBucket = (bucket) => {
      if (!bucket) return false;
      for (let i = 0; i < bucket.length; i++) {
        if (areDuplicateMeta(metas[bucket[i]], meta)) return true;
      }
      return false;
    };

    if (meta.title && checkBucket(titleBuckets.get(meta.title))) return true;
    if (meta.root && meta.root.length >= 3 && checkBucket(rootBuckets.get(meta.root))) return true;
    if (meta.titleFirst && checkBucket(firstWordBuckets.get(meta.titleFirst))) return true;
    if (meta.rootFirst && meta.rootFirst !== meta.titleFirst && checkBucket(firstWordBuckets.get(meta.rootFirst))) return true;
    return false;
  };

  const add = (meta) => {
    if (!meta) return -1;
    const idx = metas.length;
    metas.push(meta);
    indexMeta(meta, idx);
    return idx;
  };

  const update = (idx, meta) => {
    if (!meta || idx < 0 || idx >= metas.length) return;
    metas[idx] = meta;
    indexMeta(meta, idx);
  };

  return {
    hasDuplicate,
    findDuplicateIndex,
    add,
    update,
  };
}

function deduplicateSongs(songs = []) {
  if (!Array.isArray(songs)) return [];
  const result = [];
  const duplicateIndex = createDuplicateIndex();

  for (const song of songs) {
    if (!song) continue;
    const meta = extractTrackMeta(song);
    const existingIndex = duplicateIndex.findDuplicateIndex(meta);

    if (existingIndex === -1) {
      result.push(song);
      duplicateIndex.add(meta);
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
        duplicateIndex.update(existingIndex, extractTrackMeta(merged));
      }
    }
  }
  return result;
}

module.exports = {
  cleanTitle,
  getTitleRoot,
  getArtistTokens,
  extractTrackMeta,
  areDuplicateMeta,
  areDuplicateTracks,
  createDuplicateIndex,
  deduplicateSongs,
  decodeHtml,
};
