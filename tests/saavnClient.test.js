'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const saavn = require('../lib/saavnClient');
const { TRENDING_PLAYLIST_SOURCES } = require('../lib/trendingService');
const {
  externalCandidates,
  buildRecommendations,
  clearResponseCache,
} = require('../lib/recommendationRoutes');
const { PLAYLIST_TYPES } = require('../lib/recommendationEngine');

function makeRawSongs(prefix, count, artist = 'Test Artist') {
  const safePrefix = String(prefix).replace(/[^a-z0-9]/gi, ' ').trim();
  return Array.from({ length: count }, (_, idx) => ({
    id: `${prefix}-${idx + 1}`,
    name: `Song${idx + 1} ${safePrefix}`,
    artists: { primary: [{ name: artist }] },
    album: { name: `Album${idx + 1} ${safePrefix}` },
    language: 'hindi',
    year: '2026',
    duration: String(180 + (idx % 60)),
    image: [{ url: `https://img.test/${prefix}-${idx + 1}.jpg` }],
    downloadUrl: [{ url: `https://media.test/${prefix}-${idx + 1}.mp3` }],
  }));
}

function mockFetch(handler) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push(String(url));
    return handler(String(url), opts, calls);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

test('searchSongs reuses cache across differing limits sharing fetchCount and returns fresh slices', async () => {
  saavn.clearCache();
  const mock = mockFetch(async (url) => {
    assert.match(url, /\/search\/songs\?/);
    return jsonResponse({
      success: true,
      data: { results: makeRawSongs('search', 30, 'Arijit Singh') },
    });
  });

  try {
    const first = await saavn.searchSongs('Hindi Top Hits', 25);
    const second = await saavn.searchSongs('  hindi top hits  ', 15);
    const third = await saavn.searchSongs('hindi top hits', 30);

    assert.equal(mock.calls.length, 1);
    assert.equal(first.length, 25);
    assert.equal(second.length, 15);
    assert.equal(third.length, 30);

    // Mutating returned array must not mutate cached entries
    first.push({ saavn_id: 'mutated' });
    const fourth = await saavn.searchSongs('hindi top hits', 25);
    assert.equal(fourth.length, 25);
    assert.equal(mock.calls.length, 1);

    // Small limits (1 and 2) share fetchCount = 10
    const small1 = await saavn.searchSongs('small query', 1);
    const small2 = await saavn.searchSongs('small query', 2);
    assert.equal(small1.length, 1);
    assert.equal(small2.length, 2);
    assert.equal(mock.calls.length, 2);
  } finally {
    mock.restore();
    saavn.clearCache();
  }
});

test('getSongSuggestions omits limit from cache key and slices on read', async () => {
  saavn.clearCache();
  const mock = mockFetch(async (url) => {
    assert.match(url, /\/songs\/seed-1\/suggestions$/);
    return jsonResponse({
      success: true,
      data: [
        { id: 'seed-1', name: 'Seed Track', artists: { primary: [{ name: 'Seed' }] } },
        ...makeRawSongs('sugg', 25, 'Suggested Artist'),
      ],
    });
  });

  try {
    const res20 = await saavn.getSongSuggestions('seed-1', 20);
    const res10 = await saavn.getSongSuggestions('seed-1', 10);
    const res25 = await saavn.getSongSuggestions(' seed-1 ', 25);

    assert.equal(mock.calls.length, 1);
    assert.equal(res20.length, 20);
    assert.equal(res10.length, 10);
    assert.equal(res25.length, 25);
    assert.ok(res25.every((song) => song.saavn_id !== 'seed-1'));

    res10.pop();
    const res10Again = await saavn.getSongSuggestions('seed-1', 10);
    assert.equal(res10Again.length, 10);
    assert.equal(mock.calls.length, 1);
  } finally {
    mock.restore();
    saavn.clearCache();
  }
});

test('getArtistTopSongs reuses songCount bucket cache and skips /search/artists on warm artist ID cache', async () => {
  saavn.clearCache();
  const mock = mockFetch(async (url) => {
    if (url.includes('/search/artists')) {
      return jsonResponse({
        success: true,
        data: { results: [{ id: 'artist-42', name: 'Arijit Singh' }] },
      });
    }
    if (url.includes('/artists?id=artist-42')) {
      return jsonResponse({
        success: true,
        data: { topSongs: makeRawSongs('arijit-top', 120, 'Arijit Singh') },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  try {
    const top20 = await saavn.getArtistTopSongs('Arijit Singh', 20);
    const top40 = await saavn.getArtistTopSongs('arijit singh', 40);
    const top100 = await saavn.getArtistTopSongs('Arijit Singh', 100);

    // Cold call: 1 /search/artists + 1 /artists?id=artist-42&songCount=50 (v2 adapter caps songCount at 50); warm calls: 0 extra fetches
    assert.equal(mock.calls.length, 2);
    assert.equal(top20.length, 20);
    assert.equal(top40.length, 40);
    assert.equal(top100.length, 100);
    assert.ok(mock.calls[0].includes('/search/artists'));
    assert.ok(mock.calls[1].includes('/artists?id=artist-42&songCount=50'));

    // Larger limit (>100) misses artist:arijit singh:120 but hits warm artist-id:arijit singh cache
    const top120 = await saavn.getArtistTopSongs('Arijit Singh', 120);
    assert.equal(top120.length, 120);
    assert.equal(mock.calls.length, 3);
    assert.ok(mock.calls[2].includes('/artists?id=artist-42&songCount=50'));
    assert.equal(mock.calls.filter((u) => u.includes('/search/artists')).length, 1);
  } finally {
    mock.restore();
    saavn.clearCache();
  }
});

test('getArtistTopSongs does not cache transient /search/artists errors or empty artist IDs', async () => {
  saavn.clearCache();
  saavn.resetCircuitBreaker();
  let failArtistSearch = true;
  let emptyArtistSearch = false;
  let artistSearchAttempts = 0;
  const mock = mockFetch(async (url) => {
    if (url.includes('/search/artists')) {
      artistSearchAttempts += 1;
      if (failArtistSearch) {
        throw new Error('Transient network error');
      }
      if (emptyArtistSearch) {
        return jsonResponse({
          success: true,
          data: { results: [] },
        });
      }
      return jsonResponse({
        success: true,
        data: { results: [{ id: 'artist-99', name: 'Pritam' }] },
      });
    }
    if (url.includes('/search/songs')) {
      return jsonResponse({
        success: true,
        data: { results: makeRawSongs('fallback-pritam', 15, 'Pritam') },
      });
    }
    if (url.includes('/artists?id=artist-99')) {
      return jsonResponse({
        success: true,
        data: { topSongs: makeRawSongs('pritam-top', 120, 'Pritam') },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  try {
    // First call hits transient errors across all mirrors on /search/artists -> falls back to /search/songs, does NOT cache artist-id
    const fallbackResult = await saavn.getArtistTopSongs('Pritam', 10);
    assert.equal(fallbackResult.length, 10);
    assert.ok(fallbackResult[0].saavn_id.startsWith('fallback-pritam-'));
    const attemptsAfterError = artistSearchAttempts;
    assert.ok(attemptsAfterError >= 1);

    // Second call returns empty results for /search/artists -> still falls back and does NOT cache artist-id
    failArtistSearch = false;
    emptyArtistSearch = true;
    const emptyResult = await saavn.getArtistTopSongs('Pritam', 110);
    assert.equal(emptyResult.length, 15);
    assert.equal(artistSearchAttempts, attemptsAfterError + 1);

    // Calling with limit 120 uses songCount=120 bucket; since artist-id was not cached, /search/artists is retried and succeeds
    emptyArtistSearch = false;
    const recoveredResult = await saavn.getArtistTopSongs('Pritam', 120);
    assert.equal(recoveredResult.length, 120);
    assert.equal(artistSearchAttempts, attemptsAfterError + 2);
    assert.ok(recoveredResult[0].saavn_id.startsWith('pritam-top-'));
  } finally {
    mock.restore();
    saavn.clearCache();
    saavn.resetCircuitBreaker();
  }
});

test('getTrending caches fixed playlists across differing limits and runs fallback only when needed', async () => {
  saavn.clearCache();
  const playlistCount = TRENDING_PLAYLIST_SOURCES.length;
  const trendingOpts = { disableExternalCharts: true, disableAI: true };
  const mock = mockFetch(async (url) => {
    if (url.includes('/playlists?id=')) {
      const plId = new URL(url).searchParams.get('id');
      return jsonResponse({
        success: true,
        data: { songs: makeRawSongs(`pl-${plId}`, 6, 'Trending Artist') },
      });
    }
    if (url.includes('/search/songs')) {
      const q = new URL(url).searchParams.get('query');
      return jsonResponse({
        success: true,
        data: { results: makeRawSongs(`fb-${q}`, 10, 'Fallback Artist') },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  try {
    // 5 playlists * 6 songs = 30 cached songs
    const t25 = await saavn.getTrending(25, trendingOpts);
    const t15 = await saavn.getTrending(15, trendingOpts);
    const t30 = await saavn.getTrending(30, trendingOpts);

    assert.equal(t25.length, 25);
    assert.equal(t15.length, 15);
    assert.equal(t30.length, 30);
    // Only the fixed trending playlist requests were made
    assert.equal(mock.calls.length, playlistCount);
    assert.equal(mock.calls.filter((u) => u.includes('/search/songs')).length, 0);

    // Mutating returned slice must not affect cached playlist pool
    t15.push({ saavn_id: 'mutated-trending' });
    const t15Again = await saavn.getTrending(15, trendingOpts);
    assert.equal(t15Again.length, 15);
    assert.equal(mock.calls.length, playlistCount);

    // Requesting limit > 30 triggers fallback searchSongs without re-fetching playlists
    const t45 = await saavn.getTrending(45, trendingOpts);
    assert.equal(t45.length, 45);
    assert.equal(mock.calls.filter((u) => u.includes('/playlists?id=')).length, playlistCount);
    assert.equal(mock.calls.filter((u) => u.includes('/search/songs')).length, 3);

    // Subsequent call with limit <= 30 still hits cached playlist pool with 0 extra fetches
    const t20 = await saavn.getTrending(20, trendingOpts);
    assert.equal(t20.length, 20);
    assert.equal(mock.calls.length, playlistCount + 3);
  } finally {
    mock.restore();
    saavn.clearCache();
  }
});

test('externalCandidates sends zero duplicate upstream URLs for DAILY_MIX_1 and DAILY_MIX_2', async () => {
  const profile = {
    artist_scores_json: { 'Arijit Singh': 10, 'Pritam': 8, 'Shreya Ghoshal': 6 },
    language_scores_json: { hindi: 10, punjabi: 5 },
  };

  for (const playlistType of [PLAYLIST_TYPES.DAILY_MIX_1, PLAYLIST_TYPES.DAILY_MIX_2]) {
    saavn.clearCache();
    const mock = mockFetch(async (url) => {
      if (url.includes('/search/artists')) {
        const q = new URL(url).searchParams.get('query');
        return jsonResponse({
          success: true,
          data: { results: [{ id: `id-${q.toLowerCase().replace(/\s+/g, '-')}` }] },
        });
      }
      if (url.includes('/artists?id=')) {
        const id = new URL(url).searchParams.get('id');
        return jsonResponse({
          success: true,
          data: { topSongs: makeRawSongs(`art-${id}`, 25, id) },
        });
      }
      if (url.includes('/search/songs')) {
        const q = new URL(url).searchParams.get('query');
        return jsonResponse({
          success: true,
          data: { results: makeRawSongs(`q-${q}`, 25, 'Search Artist') },
        });
      }
      if (url.includes('/playlists?id=')) {
        const plId = new URL(url).searchParams.get('id');
        return jsonResponse({
          success: true,
          data: { songs: makeRawSongs(`pl-${plId}`, 15, 'Trending Artist') },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    try {
      const candidates = await externalCandidates(
        {
          playlistType,
          profile,
          options: { seedArtist: 'Arijit Singh' },
          limit: 30,
        },
        saavn
      );

      assert.ok(candidates.length > 0);
      const uniqueUrls = new Set(mock.calls);
      assert.equal(
        mock.calls.length,
        uniqueUrls.size,
        `Expected 0 duplicate URLs for ${playlistType}, got duplicates in: ${JSON.stringify(mock.calls)}`
      );
    } finally {
      mock.restore();
      saavn.clearCache();
    }
  }
});

test('buildRecommendations backfill reuses cached trending playlists without re-fetching', async () => {
  saavn.clearCache();
  clearResponseCache();

  const mock = mockFetch(async (url) => {
    if (url.includes('/playlists?id=')) {
      const plId = new URL(url).searchParams.get('id');
      return jsonResponse({
        success: true,
        data: { songs: makeRawSongs(`pl-${plId}`, 15, 'Trending Artist') },
      });
    }
    if (url.includes('/search/songs')) {
      const q = new URL(url).searchParams.get('query');
      return jsonResponse({
        success: true,
        data: { results: makeRawSongs(`q-${q}`, 15, 'Search Artist') },
      });
    }
    if (url.includes('/search/artists')) {
      const q = new URL(url).searchParams.get('query');
      return jsonResponse({
        success: true,
        data: { results: [{ id: `id-${q}` }] },
      });
    }
    if (url.includes('/artists?id=')) {
      const id = new URL(url).searchParams.get('id');
      return jsonResponse({
        success: true,
        data: { topSongs: makeRawSongs(`art-${id}`, 15, id) },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const mockStore = {
    getTasteProfile: async () => ({
      artist_scores_json: { 'Arijit Singh': 10 },
      language_scores_json: { hindi: 10 },
    }),
    getRecentEvents: async () => [],
    getUserSongScores: async () => [],
    getLocalCandidates: async () => [],
  };

  try {
    // Force backfill by returning fewer ranked songs than limit from a custom engine that still calls fetchExternalCandidates
    const res = await buildRecommendations(
      { userId: 'u-backfill-test', limit: 15, type: PLAYLIST_TYPES.DAILY_MIX_1 },
      {
        saavn,
        store: mockStore,
        getRecommendations: async (_userId, opts, deps) => {
          const external = await deps.fetchExternalCandidates({
            playlistType: opts.playlistType,
            profile: await deps.getTasteProfile('u-backfill-test'),
            options: opts,
            limit: opts.limit * 3,
          });
          // Return only 5 songs so buildRecommendations invokes backfill(songs, options, 15, saavn, ...)
          return external.slice(0, 5);
        },
      }
    );

    assert.equal(res.songs.length, 15);
    const playlistCalls = mock.calls.filter((u) => u.includes('/playlists?id='));
    assert.equal(
      playlistCalls.length,
      TRENDING_PLAYLIST_SOURCES.length,
      `Expected ${TRENDING_PLAYLIST_SOURCES.length} playlist calls total (reused by backfill), got ${playlistCalls.length}`
    );
  } finally {
    mock.restore();
    saavn.clearCache();
    clearResponseCache();
  }
});
