const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanTrackTitle, cleanArtistName, parseLrc } = require('../lib/lyricsService');

test('cleanTrackTitle strips film tags, feat, and remix clutter', () => {
  assert.equal(cleanTrackTitle('Kesariya (From "Brahmastra")'), 'Kesariya');
  assert.equal(cleanTrackTitle('Tum Hi Ho - Aashiqui 2'), 'Tum Hi Ho');
  assert.equal(cleanTrackTitle('Starboy (feat. Daft Punk)'), 'Starboy');
  assert.equal(cleanTrackTitle('Levitating [Remix]'), 'Levitating');
  assert.equal(cleanTrackTitle('Blinding Lights (Official Music Video)'), 'Blinding Lights');
  assert.equal(cleanTrackTitle('Creepin\' [Prod. Metro Boomin]'), 'Creepin\'');
  assert.equal(cleanTrackTitle('Simple Song'), 'Simple Song');
});

test('cleanArtistName extracts primary lead artist', () => {
  assert.equal(cleanArtistName('Arijit Singh, Pritam, Amitabh Bhattacharya'), 'Arijit Singh');
  assert.equal(cleanArtistName('The Weeknd / Daft Punk'), 'The Weeknd');
  assert.equal(cleanArtistName('Post Malone & Swae Lee'), 'Post Malone');
  assert.equal(cleanArtistName('Taylor Swift'), 'Taylor Swift');
});

test('parseLrc correctly parses timestamps into seconds and text', () => {
  const lrc = `
[00:12.50] First line of the song
[00:15.80] Second line follows
[01:02.00] One minute mark
[02:14.250] Three digit millisecond line
  `;
  const parsed = parseLrc(lrc);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].time, 12.5);
  assert.equal(parsed[0].text, 'First line of the song');
  assert.equal(parsed[1].time, 15.8);
  assert.equal(parsed[1].text, 'Second line follows');
  assert.equal(parsed[2].time, 62);
  assert.equal(parsed[2].text, 'One minute mark');
  assert.equal(parsed[3].time, 134.25);
  assert.equal(parsed[3].text, 'Three digit millisecond line');
});

test('parseLrc handles empty or malformed input safely', () => {
  assert.deepEqual(parseLrc(''), []);
  assert.deepEqual(parseLrc(null), []);
  assert.deepEqual(parseLrc('No timestamps here\nJust text'), []);
});

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadLyricsManager(options = {}) {
  const lyricsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'lyrics.js'), 'utf8');
  const sandbox = {
    console,
    URLSearchParams,
    encodeURIComponent,
    fetch: options.fetch || (async () => { throw new Error('unexpected network fetch'); }),
    document: {
      getElementById: () => null,
      body: { dataset: {} },
      visibilityState: 'visible'
    },
    state: { currentTrack: null },
    audio: { currentTime: 0 },
    utils: { escapeHtml: (s) => String(s || '') },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Promise,
    Math,
    parseInt
  };
  if (options.electronAPI) sandbox.electronAPI = options.electronAPI;
  if (options.offlineStore) sandbox.offlineStore = options.offlineStore;
  if (options.dtunesIsOfflineTrack) sandbox.dtunesIsOfflineTrack = options.dtunesIsOfflineTrack;
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(`${lyricsSource}\n;window.__lyricsManager = lyricsManager;`, context, { filename: 'lyrics.js' });
  return context.__lyricsManager;
}

test('lyricsManager.fetchLyricsData is side-effect-free and does not overwrite currentLyrics', async () => {
  const lm = loadLyricsManager({
    fetch: async (url) => {
      if (String(url).startsWith('/api/music/lyrics')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            lyrics: {
              track: 'Background Song',
              artist: 'Artist',
              syncedLyrics: '[00:05.00] Background line',
              plainLyrics: 'Background line'
            }
          })
        };
      }
      return { ok: false };
    }
  });

  const active = { track: 'Active Song', plainLyrics: 'Active line' };
  lm.currentLyrics = active;

  const fetched = await lm.fetchLyricsData({ id: 'bg-1', name: 'Background Song', artist: 'Artist' });
  assert.equal(lm.currentLyrics, active, 'fetchLyricsData must not overwrite currentLyrics');
  assert.equal(lm.cache.size, 0, 'fetchLyricsData must not mutate memory cache');
  assert.equal(fetched.parsedLines.length, 1);
  assert.equal(fetched.parsedLines[0].time, 5);
  assert.equal(fetched.parsedLines[0].text, 'Background line');
});

test('lyricsManager.fetchLyricsForTrack reads offlineStore lyrics before network and parses missing parsedLines', async () => {
  let networkCalls = 0;
  const lm = loadLyricsManager({
    fetch: async () => {
      networkCalls += 1;
      return { ok: false };
    },
    offlineStore: {
      getLyrics: async (id) => (id === 'web-1' ? {
        track: 'Saved Web Track',
        artist: 'Web Artist',
        syncedLyrics: '[00:10.50] Offline synced line',
        plainLyrics: 'Offline synced line'
      } : null)
    }
  });

  const result = await lm.fetchLyricsForTrack({ id: 'web-1', name: 'Saved Web Track', artist: 'Web Artist' });
  assert.equal(networkCalls, 0, 'persisted offline lyrics must avoid network requests');
  assert.ok(result);
  assert.equal(result.parsedLines.length, 1);
  assert.equal(result.parsedLines[0].time, 10.5);
  assert.equal(result.parsedLines[0].text, 'Offline synced line');
  assert.equal(lm.currentLyrics, result);
});

test('lyricsManager.fetchLyricsForTrack reads electronAPI.getOfflineLyrics before network', async () => {
  let networkCalls = 0;
  const lm = loadLyricsManager({
    fetch: async () => {
      networkCalls += 1;
      return { ok: false };
    },
    electronAPI: {
      getOfflineLyrics: async (id) => (id === 'desk-1' ? {
        track: 'Saved Desktop Track',
        artist: 'Desktop Artist',
        syncedLyrics: '[00:02.00] Desktop offline line'
      } : null)
    }
  });

  const result = await lm.fetchLyricsForTrack({ id: 'desk-1', name: 'Saved Desktop Track', artist: 'Desktop Artist' });
  assert.equal(networkCalls, 0, 'Electron offline lyrics must avoid network requests');
  assert.equal(result.parsedLines[0].text, 'Desktop offline line');
});

test('lyricsManager.fetchLyricsForTrack backfills persisted lyrics on online fetch for downloaded tracks', async () => {
  const savedWeb = [];
  const savedDesktop = [];
  const lm = loadLyricsManager({
    fetch: async (url) => {
      if (String(url).startsWith('/api/music/lyrics')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            lyrics: {
              track: 'Backfill Song',
              artist: 'Artist',
              syncedLyrics: '[00:03.00] Backfilled line',
              plainLyrics: 'Backfilled line'
            }
          })
        };
      }
      return { ok: false };
    },
    offlineStore: {
      getLyrics: async () => null,
      isDownloaded: (id) => id === 'dl-1',
      saveLyrics: async (id, lyrics) => { savedWeb.push({ id, lyrics }); return true; }
    },
    electronAPI: {
      getOfflineLyrics: async () => null,
      saveOfflineLyrics: async (id, lyrics) => { savedDesktop.push({ id, lyrics }); return { success: true }; }
    },
    dtunesIsOfflineTrack: (id) => id === 'dl-1'
  });

  const result = await lm.fetchLyricsForTrack({ id: 'dl-1', name: 'Backfill Song', artist: 'Artist' });
  assert.ok(result);
  assert.equal(savedWeb.length, 1, 'web offlineStore must be backfilled for downloaded tracks');
  assert.equal(savedWeb[0].id, 'dl-1');
  assert.equal(savedWeb[0].lyrics.syncedLyrics, '[00:03.00] Backfilled line');
  assert.equal(savedDesktop.length, 1, 'Electron offline lyrics must be backfilled for downloaded tracks');
  assert.equal(savedDesktop[0].id, 'dl-1');
});
