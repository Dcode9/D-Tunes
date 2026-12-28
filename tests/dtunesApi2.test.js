const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const saavnClient = require('../lib/saavnClient');
const lyricsService = require('../lib/lyricsService');

function makeJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test('saavnClient: parses v2ext: and api2: mirror prefixes while preserving v1:/v2: compatibility', () => {
  const m1 = saavnClient.parseMirrorSpec('v2ext:https://api2.d-verse.in/api/');
  const m2 = saavnClient.parseMirrorSpec('api2:https://api2.d-verse.in/api');
  const m3 = saavnClient.parseMirrorSpec('v2:https://orig.d-verse.in/api');
  const m4 = saavnClient.parseMirrorSpec('v1:https://legacy.d-verse.in');

  assert.deepEqual(m1, { url: 'https://api2.d-verse.in/api', adapter: 'v2ext' });
  assert.deepEqual(m2, { url: 'https://api2.d-verse.in/api', adapter: 'v2ext' });
  assert.deepEqual(m3, { url: 'https://orig.d-verse.in/api', adapter: 'v2' });
  assert.deepEqual(m4, { url: 'https://legacy.d-verse.in', adapter: 'v1' });
});

test('saavnClient: getCapabilities reflects API 1 vs API 2 mirrors accurately', () => {
  const cap1 = saavnClient.getCapabilities({
    endpoints: ['v2:https://orig.example.com/api'],
  });
  assert.equal(cap1.apiVersion, 1);
  assert.equal(cap1.supportsExtended, false);
  assert.equal(cap1.compatibleWithOriginal, true);
  assert.equal(cap1.features.songStation, true);
  assert.equal(cap1.features.songStationMode, 'suggestions-fallback');
  assert.equal(cap1.features.lrclibFallback, true);

  const cap2 = saavnClient.getCapabilities({
    endpoints: ['v2ext:https://api2.example.com/api', 'v2:https://orig.example.com/api'],
  });
  assert.equal(cap2.apiVersion, 2);
  assert.equal(cap2.supportsExtended, true);
  assert.equal(cap2.features.charts, true);
  assert.equal(cap2.features.moods, true);
  assert.equal(cap2.features.relatedArtists, true);
  assert.equal(cap2.features.songStationMode, 'native');
  assert.equal(cap2.features.api2Lyrics, true);
});

test('saavnClient: v2ext serves extended charts/moods/related and skips non-v2ext mirrors cleanly', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();
  const seenUrls = [];
  const mockFetch = async (url) => {
    seenUrls.push(url);
    if (url.endsWith('/charts')) {
      return makeJsonResponse({ success: true, data: [{ id: 'c1', title: 'India Top 50' }] });
    }
    if (url.endsWith('/artists/art123/related')) {
      return makeJsonResponse({ success: true, data: [{ id: 'art999', name: 'Pritam' }] });
    }
    return makeJsonResponse({ success: false }, 404);
  };

  const endpoints = ['v2:https://orig.example.com/api', 'v2ext:https://api2.example.com/api'];
  const charts = await saavnClient.proxyCharts({ endpoints, fetchImpl: mockFetch });
  const related = await saavnClient.proxyArtistRelated('art123', { endpoints, fetchImpl: mockFetch });

  assert.equal(charts.success, true);
  assert.equal(charts.data[0].title, 'India Top 50');
  assert.equal(related.data[0].name, 'Pritam');
  assert.ok(seenUrls.every((u) => u.startsWith('https://api2.example.com/api')));
});

test('saavnClient: proxySongStation uses native /songs/station on API 2 and falls back to /suggestions on API 1', async () => {
  saavnClient.clearCache();
  saavnClient.resetCircuitBreaker();

  const sampleSong = {
    id: 'trk2',
    name: 'Next Vibe',
    downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/next.mp4' }],
  };

  const api2Res = await saavnClient.proxySongStation('trk1', 10, {
    endpoints: ['v2ext:https://api2.example.com/api'],
    fetchImpl: async (url) => {
      assert.ok(url.includes('/songs/station?song_id=trk1'));
      return makeJsonResponse({ success: true, data: [sampleSong] });
    },
  });
  assert.equal(api2Res.meta.mode, 'native');
  assert.equal(api2Res.data[0].id, 'trk2');

  saavnClient.clearCache();
  const api1Res = await saavnClient.proxySongStation('trk1', 10, {
    endpoints: ['v2:https://orig.example.com/api'],
    fetchImpl: async (url) => {
      assert.ok(url.includes('/songs/trk1/suggestions'));
      return makeJsonResponse({ success: true, data: [sampleSong] });
    },
  });
  assert.equal(api1Res.meta.mode, 'suggestions-fallback');
  assert.equal(api1Res.data[0].id, 'trk2');
});

test('lyricsService: uses D-Tunes-API 2 synced lyrics first, then falls back to LRCLIB automatically', async () => {
  lyricsService._lyricsCache.clear();
  const originalFetch = global.fetch;

  try {
    // Case 1: API 2 returns synced lyrics -> LRCLIB is never called
    let lrclibCalled = false;
    global.fetch = async () => {
      lrclibCalled = true;
      return makeJsonResponse({}, 404);
    };

    const hitApi2 = await lyricsService.fetchLyrics({
      track: 'Kesariya',
      artist: 'Arijit Singh',
      songId: 'kesariya-1',
      api2LyricsFetcher: async () => ({
        syncedLyrics: '[00:05.00] Mujhko itna bataye koi\n[00:10.50] Kaise tujhse dil na lagaye koi',
      }),
    });
    assert.equal(lrclibCalled, false);
    assert.equal(hitApi2.provider, 'dtunes-api-2');
    assert.equal(hitApi2.parsedLines.length, 2);

    // Case 2: API 2 throws error -> seamless fallback to LRCLIB
    global.fetch = async () => makeJsonResponse({
      trackName: 'Blinding Lights',
      artistName: 'The Weeknd',
      syncedLyrics: '[00:12.00] I been tryna call',
      plainLyrics: 'I been tryna call',
      instrumental: false,
    });

    const fallbackLrc = await lyricsService.fetchLyrics({
      track: 'Blinding Lights',
      artist: 'The Weeknd',
      songId: 'blinding-1',
      api2LyricsFetcher: async () => {
        throw new Error('API 2 lyrics 404');
      },
    });
    assert.equal(fallbackLrc.provider, 'lrclib');
    assert.equal(fallbackLrc.parsedLines.length, 1);

    // Case 3: API 2 returns plain lyrics only and LRCLIB misses -> returns API 2 plain lyrics
    global.fetch = async () => makeJsonResponse({}, 404);
    const plainFallback = await lyricsService.fetchLyrics({
      track: 'Indie Demo',
      artist: 'Local Artist',
      songId: 'indie-1',
      api2LyricsFetcher: async () => ({
        lyrics: 'Line one<br>Line two',
      }),
    });
    assert.equal(plainFallback.provider, 'dtunes-api-2');
    assert.equal(plainFallback.plainLyrics, 'Line one\nLine two');
  } finally {
    global.fetch = originalFetch;
    lyricsService._lyricsCache.clear();
  }
});

test('frontend wiring: Mezzotint API 2 surfaces, songId lyrics param, and Song Station context action exist', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const apiJs = fs.readFileSync(path.join(__dirname, '..', 'src/js/api.js'), 'utf8');
  const lyricsJs = fs.readFileSync(path.join(__dirname, '..', 'src/js/lyrics.js'), 'utf8');
  const uiJs = fs.readFileSync(path.join(__dirname, '..', 'src/js/ui.js'), 'utf8');

  assert.ok(html.includes('id="section-api2-discover"'));
  assert.ok(html.includes('id="artist-related-section"'));
  assert.ok(html.includes('id="cm-song-station"'));
  assert.ok(apiJs.includes('getCapabilities'));
  assert.ok(apiJs.includes('getSongStation'));
  assert.ok(apiJs.includes('getRelatedArtists'));
  assert.ok(lyricsJs.includes("queryParams.set('songId'"));
  assert.ok(uiJs.includes('loadApi2Discover'));
  assert.ok(uiJs.includes('startSongStation'));
  const searchJs = fs.readFileSync(path.join(__dirname, '..', 'src/js/search.js'), 'utf8');
  assert.ok(!html.includes('id="view-explore"'));
  assert.ok(!html.includes('data-nav="explore"'));
  assert.ok(html.includes('dist/app.min.js?v=1.5.9'));
  assert.ok(apiJs.includes('searchTopQuery'));
  assert.ok(apiJs.includes('/api/catalog/search/top-query'));
  assert.ok(searchJs.includes('View Artist'));
  assert.ok(searchJs.includes('View Album'));
  assert.ok(uiJs.includes('quickSearch'));
});
