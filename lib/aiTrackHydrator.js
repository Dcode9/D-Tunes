'use strict';

const {
  cleanTitle,
  getTitleRoot,
  getArtistTokens,
  isVariousArtists,
  scoreTrackRelease,
  deduplicateSongs,
  decodeHtml,
} = require('./deduplication');
const {
  songTitle,
  songArtist,
  withDualAliases,
} = require('./recommendationHelpers');

const DEFAULT_CANDIDATE_LIMIT = 5;
const MAX_CANDIDATE_LIMIT = 5;
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_MIN_SCORE = 0;

const UNICODE_DASH_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
const NON_ALNUM_SPACE_RE = /[^\p{L}\p{N}\s]/gu;
const MULTI_SPACE_RE = /\s+/g;
const FALLBACK_ART_RE = /(?:^|\/)(?:dtunes\.svg|icon\.png|dtunes_logo\.png)$/i;
const ALT_VERSION_RE = /\b(?:remix(?:es|ed)?|acoustic|lo[\s-]?fi|live|slowed(?:\s+(?:and|\+|&)\s+reverb)?|reverb|sped[\s-]*up|speed[\s-]*up|orchestral|piano|instrumental|karaoke|club\s+mix|mix|reprise|original\s+mix|radio\s+edit|edit|rework|vip(?:\s+mix)?|unplugged|mashup|cover|extended(?:\s+version)?|dj\s+mix|8d(?:\s+audio)?|ringtone)\b/i;

function normalizeDashes(value = '') {
  return String(value).replace(UNICODE_DASH_RE, '-');
}

function isPlayableTrack(song) {
  if (!song || typeof song !== 'object') return false;
  const aliased = withDualAliases(song);
  const url = aliased.url;
  const img = aliased.img;
  return Boolean(
    url && typeof url === 'string' && /^https?:\/\//i.test(url) &&
    img && typeof img === 'string' && /^https?:\/\//i.test(img) &&
    !img.includes('DTunes.svg') &&
    !FALLBACK_ART_RE.test(img)
  );
}

function buildPairQuery(pair = {}) {
  if (!pair || typeof pair !== 'object') return '';
  const title = songTitle(pair).trim();
  const artist = songArtist(pair).trim();
  return `${title} ${artist}`.trim();
}

function getAltVersionTag(rawTitle = '') {
  if (!rawTitle) return '';
  const normalized = normalizeDashes(decodeHtml(rawTitle)).toLowerCase();
  const match = normalized.match(ALT_VERSION_RE);
  if (!match) return '';
  let tag = match[0].toLowerCase().replace(/[\s\-+&]+/g, ' ').trim();
  if (tag.startsWith('remix')) tag = 'remix';
  else if (tag === 'lo fi' || tag === 'lofi') tag = 'lofi';
  else if (tag.startsWith('slowed')) tag = 'slowed';
  else if (tag.startsWith('sped up') || tag.startsWith('speed up')) tag = 'sped up';
  else if (tag.startsWith('extended')) tag = 'extended';
  else if (tag.startsWith('vip')) tag = 'vip';
  else if (tag.startsWith('8d')) tag = '8d';
  return tag;
}

function foldTransliteration(value = '') {
  if (!value) return '';
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(NON_ALNUM_SPACE_RE, ' ')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/bh/g, 'b')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/ch/g, 'c')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1')
    .replace(MULTI_SPACE_RE, ' ')
    .trim();
}

function bigramDice(a = '', b = '') {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const counts = new Map();
  let aCount = 0;
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) || 0) + 1);
    aCount++;
  }
  let intersection = 0;
  let bCount = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const current = counts.get(bg) || 0;
    if (current > 0) {
      counts.set(bg, current - 1);
      intersection++;
    }
    bCount++;
  }
  return (2 * intersection) / (aCount + bCount);
}

function tokenizeWords(value = '') {
  if (!value) return [];
  return value.split(' ').filter((token) => token.length > 0);
}

function computeTitleSimilarity(pairTitle, candidateTitle, candidateAlbum = '') {
  const pairClean = cleanTitle(pairTitle || '');
  const candClean = cleanTitle(candidateTitle || '', candidateAlbum || '');
  if (!pairClean || !candClean) return 0;

  if (pairClean === candClean) return 240;

  const pairRoot = getTitleRoot(pairTitle || '');
  const candRoot = getTitleRoot(candidateTitle || '');
  if (pairRoot && candRoot && pairRoot.length >= 2 && pairRoot === candRoot) {
    return 225;
  }

  const pairFold = foldTransliteration(pairClean);
  const candFold = foldTransliteration(candClean);
  if (pairFold && candFold && pairFold === candFold) {
    return 220;
  }

  const pairRootFold = foldTransliteration(pairRoot);
  const candRootFold = foldTransliteration(candRoot);
  if (pairRootFold && candRootFold && pairRootFold.length >= 2 && pairRootFold === candRootFold) {
    return 210;
  }

  // Containment (e.g., "Playable AI" vs "Playable AI Track", or subtitle suffix)
  if (candClean.startsWith(`${pairClean} `) || pairClean.startsWith(`${candClean} `)) {
    const ratio = Math.min(pairClean.length, candClean.length) / Math.max(pairClean.length, candClean.length);
    return Math.round(160 + ratio * 55);
  }
  if (candFold && pairFold && (candFold.includes(pairFold) || pairFold.includes(candFold))) {
    const minLen = Math.min(pairFold.length, candFold.length);
    if (minLen >= 3) {
      const ratio = minLen / Math.max(pairFold.length, candFold.length);
      return Math.round(135 + ratio * 60);
    }
  }

  // Word-level overlap with transliteration tolerance
  const pairWords = tokenizeWords(pairFold);
  const candWords = tokenizeWords(candFold);
  let matchedWords = 0;
  if (pairWords.length > 0 && candWords.length > 0) {
    for (const pw of pairWords) {
      const matched = candWords.some((cw) => (
        pw === cw ||
        (pw.length >= 3 && cw.length >= 3 && (cw.includes(pw) || pw.includes(cw) || bigramDice(pw, cw) >= 0.78))
      ));
      if (matched) matchedWords++;
    }
  }
  const wordOverlap = pairWords.length > 0 ? matchedWords / pairWords.length : 0;
  const dice = Math.max(
    bigramDice(pairClean, candClean),
    bigramDice(pairFold, candFold),
    pairRootFold && candRootFold ? bigramDice(pairRootFold, candRootFold) : 0
  );

  if (wordOverlap >= 0.5 || dice >= 0.6) {
    return Math.round(Math.max(wordOverlap * 185, dice * 195));
  }
  if (wordOverlap > 0 && dice >= 0.35) {
    return Math.round(Math.max(wordOverlap * 140, dice * 130));
  }
  return 0;
}

function computeArtistOverlap(pairArtist, candidateArtist) {
  const rawPair = String(pairArtist || '').trim();
  const rawCand = String(candidateArtist || '').trim();
  if (!rawPair || !rawCand) return 0;
  if (isVariousArtists(rawCand)) return 0;

  const pairTokens = getArtistTokens(rawPair);
  const candTokens = getArtistTokens(rawCand);
  if (!pairTokens.length || !candTokens.length) return 0;

  let matched = 0;
  for (const pt of pairTokens) {
    const ptFold = foldTransliteration(pt);
    const hit = candTokens.some((ct) => {
      if (pt === ct || pt.includes(ct) || ct.includes(pt)) return true;
      const ctFold = foldTransliteration(ct);
      if (!ptFold || !ctFold) return false;
      if (ptFold === ctFold || ptFold.includes(ctFold) || ctFold.includes(ptFold)) return true;
      return ptFold.length >= 3 && ctFold.length >= 3 && bigramDice(ptFold, ctFold) >= 0.8;
    });
    if (hit) matched++;
  }

  if (matched === 0) return 0;
  const ratio = matched / pairTokens.length;
  return Math.round(45 + ratio * 35);
}

function computeAltVersionAdjustment(pairTitle, candidateTitle) {
  const pairAlt = getAltVersionTag(pairTitle);
  const candAlt = getAltVersionTag(candidateTitle);

  if (!pairAlt && !candAlt) return 0;
  if (!pairAlt && candAlt) {
    // AI pair did not request a remix/lofi/acoustic/etc. edit
    return -180;
  }
  if (pairAlt && candAlt) {
    return pairAlt === candAlt ? 70 : -110;
  }
  // AI pair explicitly asked for an alternate version, candidate is the original
  return -25;
}

function scoreCandidateForPair(pair, candidate, index = 0) {
  const pairTitle = songTitle(pair);
  const pairArtist = songArtist(pair);
  const candTitle = songTitle(candidate);
  const candArtist = songArtist(candidate);
  const candAlbum = candidate?.album?.name || candidate?.album || candidate?.album_name || '';

  const titleScore = computeTitleSimilarity(pairTitle, candTitle, candAlbum);
  const artistScore = computeArtistOverlap(pairArtist, candArtist);
  const altAdjustment = computeAltVersionAdjustment(pairTitle, candTitle);
  const releaseScore = scoreTrackRelease(candidate);
  const positionPenalty = Math.min(Math.max(0, Number(index) || 0), 10);

  const relevanceScore = titleScore + artistScore;
  const totalScore = relevanceScore + altAdjustment + releaseScore - positionPenalty;

  return {
    totalScore,
    relevanceScore,
    titleScore,
    artistScore,
    altAdjustment,
    releaseScore,
  };
}

function selectBestCandidate(pair, candidates, options = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const minScore = Number.isFinite(options.minScore) ? options.minScore : DEFAULT_MIN_SCORE;
  const requireRelevance = Boolean(options.requireRelevance);

  let bestCandidate = null;
  let bestScore = -Infinity;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (!isPlayableTrack(candidate)) continue;

    const scored = scoreCandidateForPair(pair, candidate, i);
    if (requireRelevance && scored.relevanceScore <= 0) continue;
    if (scored.totalScore < minScore) continue;

    if (scored.totalScore > bestScore) {
      bestScore = scored.totalScore;
      bestCandidate = candidate;
    }
  }

  return bestCandidate;
}

async function runBounded(items, concurrency, fn, { signal = null, deadlineMs = null, reserveMs = 0, meta = null } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || DEFAULT_CONCURRENCY, list.length));
  const results = new Array(list.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < list.length) {
      if (signal && signal.aborted) {
        if (meta) meta.aborted = true;
        break;
      }
      if (Number.isFinite(deadlineMs) && Date.now() >= deadlineMs - reserveMs) {
        if (meta) meta.truncatedByDeadline = true;
        break;
      }
      const current = nextIndex++;
      try {
        results[current] = await fn(list[current], current);
      } catch {
        results[current] = null;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

function clampCandidateLimit(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_CANDIDATE_LIMIT;
  return Math.max(1, Math.min(MAX_CANDIDATE_LIMIT, Math.round(num)));
}

async function fetchCandidatesForQuery(query, saavnClient, {
  candidateLimit = DEFAULT_CANDIDATE_LIMIT,
  cache = null,
  inflight = null,
  signal = null,
  deadlineMs = null,
} = {}) {
  const trimmed = String(query || '').trim();
  if (!trimmed || !saavnClient || typeof saavnClient.searchSongs !== 'function') return [];

  const limit = clampCandidateLimit(candidateLimit);
  const cacheKey = `${trimmed.toLowerCase()}::${limit}`;
  if (cache && cache.has(cacheKey)) {
    return cache.get(cacheKey);
  }
  if (inflight && inflight.has(cacheKey)) {
    return inflight.get(cacheKey);
  }

  const hasFetchOpts = Boolean(signal || Number.isFinite(deadlineMs));
  const fetchOpts = hasFetchOpts
    ? { signal: signal || null, deadlineMs: Number.isFinite(deadlineMs) ? deadlineMs : null }
    : undefined;

  const searchPromise = fetchOpts
    ? saavnClient.searchSongs(trimmed, limit, fetchOpts)
    : saavnClient.searchSongs(trimmed, limit);

  const promise = Promise.resolve(searchPromise)
    .then((results) => {
      const list = Array.isArray(results) ? results.slice(0, limit) : [];
      if (cache) cache.set(cacheKey, list);
      return list;
    })
    .catch(() => [])
    .finally(() => {
      if (inflight) inflight.delete(cacheKey);
    });

  if (inflight) inflight.set(cacheKey, promise);
  return promise;
}

async function hydrateTrackPair(pair, saavnClient, options = {}) {
  if (!pair || typeof pair !== 'object') return null;
  if (options.allowPrehydrated && isPlayableTrack(pair)) {
    return pair;
  }
  const query = buildPairQuery(pair);
  if (!query) return null;

  const candidates = await fetchCandidatesForQuery(query, saavnClient, options);
  return selectBestCandidate(pair, candidates, options);
}

async function hydrateTrackPairs(pairs, saavnClient, options = {}) {
  const list = Array.isArray(pairs) ? pairs : [];
  if (list.length === 0) return [];

  const concurrency = Math.max(1, Number(options.concurrency) || DEFAULT_CONCURRENCY);
  const candidateLimit = clampCandidateLimit(options.candidateLimit);
  const cache = options.cache instanceof Map ? options.cache : new Map();
  const inflight = options.inflight instanceof Map ? options.inflight : new Map();

  const perPairOptions = {
    candidateLimit,
    cache,
    inflight,
    signal: options.signal || null,
    deadlineMs: options.deadlineMs ?? null,
    minScore: options.minScore,
    requireRelevance: options.requireRelevance,
    allowPrehydrated: Boolean(options.allowPrehydrated),
  };

  const resolved = await runBounded(
    list,
    concurrency,
    (pair) => hydrateTrackPair(pair, saavnClient, perPairOptions),
    {
      signal: options.signal || null,
      deadlineMs: options.deadlineMs ?? null,
      reserveMs: Number(options.reserveMs) || 0,
      meta: options.meta || null,
    }
  );

  if (options.preservePositions) {
    return resolved.map((track) => track || null);
  }

  const matched = resolved.filter(Boolean);
  if (options.deduplicate === false) {
    return matched;
  }
  return deduplicateSongs(matched, { deprioritizeCompilations: true });
}

module.exports = {
  DEFAULT_CANDIDATE_LIMIT,
  MAX_CANDIDATE_LIMIT,
  DEFAULT_CONCURRENCY,
  DEFAULT_MIN_SCORE,
  isPlayableTrack,
  buildPairQuery,
  getAltVersionTag,
  foldTransliteration,
  computeTitleSimilarity,
  computeArtistOverlap,
  computeAltVersionAdjustment,
  scoreCandidateForPair,
  selectBestCandidate,
  runBounded,
  hydrateTrackPair,
  hydrateTrackPairs,
};
