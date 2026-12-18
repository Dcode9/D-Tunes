'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const saavnClient = require('../lib/saavnClient');

const ROOT = path.resolve(__dirname, '..');

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) { set.add(c); return true; }
      set.delete(c); return false;
    },
    contains: (c) => set.has(c),
    toArray: () => Array.from(set),
  };
}

function makeElement(id, initialClasses = []) {
  return {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    classList: makeClassList(initialClasses),
    listeners: {},
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    },
    blur() {},
    focus() {},
    closest() { return null; },
    getAttribute() { return ''; },
  };
}

function loadSearchRuntime({ offline = false, initialHistory = [], playHistory = [] } = {}) {
  const storage = new Map();
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };

  const elements = new Map([
    ['search-input', makeElement('search-input')],
    ['search-dropdown', makeElement('search-dropdown')],
    ['search-results', makeElement('search-results')],
    ['search-filter-bar', makeElement('search-filter-bar', ['hidden'])],
    ['search-history-section', makeElement('search-history-section')],
    ['search-history-list', makeElement('search-history-list')],
    ['btn-clear-search-history', makeElement('btn-clear-search-history', ['hidden'])],
    ['search-browse-section', makeElement('search-browse-section')],
    ['search-browse-grid', makeElement('search-browse-grid')],
    ['search-title', makeElement('search-title')],
    ['search-content', makeElement('search-content', ['hidden'])],
    ['search-loading', makeElement('search-loading', ['hidden'])],
    ['search-top-result', makeElement('search-top-result')],
    ['search-songs-list', makeElement('search-songs-list')],
    ['search-albums-grid', makeElement('search-albums-grid')],
    ['search-artists-grid', makeElement('search-artists-grid')],
  ]);

  const songStoreMap = new Map();
  let storeSeq = 0;
  const calls = {
    recordSearch: [],
    deleteRecentSearch: [],
    clearRecentSearches: 0,
    searchAll: [],
    played: [],
    openedAlbums: [],
    openedArtists: [],
    switchedViews: [],
  };

  let currentView = 'search';

  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    localStorage,
    FALLBACK_ART: 'DTunes.svg',
    document: {
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      createElement: () => ({ style: {} }),
    },
    state: {
      searchHistory: initialHistory,
      playHistory,
      searchDebounce: null,
      quality: 'high',
    },
    songStore: {
      add: (item) => {
        const key = `s_${++storeSeq}`;
        songStoreMap.set(key, item);
        return key;
      },
      get: (key) => songStoreMap.get(key) || null,
    },
    deviceMode: { isMobileUI: () => false },
    stripTouchHoverClasses: () => {},
    updateMarquees: () => {},
    playSongById: (storeId) => calls.played.push(songStoreMap.get(storeId)),
    ui: {
      getCurrentView: () => currentView,
      setCurrentView: (v) => { currentView = v; },
      switchView: (view) => {
        currentView = view;
        calls.switchedViews.push(view);
      },
      isOfflineUnavailable: (song) => Boolean(offline && song && (!song.type || song.type === 'song') && !song.downloaded),
      notDownloadedBadge: () => '<span class="not-downloaded-badge">Not downloaded</span>',
      createPlayerListPill: (song) => `<div class="song-pill">${song.name}</div>`,
      createCard: (item) => `<div class="card">${item.name}</div>`,
      openAlbum: (id, name) => calls.openedAlbums.push({ id, name }),
      openArtist: (id, name) => calls.openedArtists.push({ id, name }),
    },
    jiosaavnAPI: {
      searchAll: async (query) => {
        calls.searchAll.push(query);
        return {
          top: { id: 'top-1', name: 'Top Track', artist: 'Artist', img: 'https://cdn.example.com/top.jpg', type: 'song' },
          songs: [],
          albums: [],
          artists: [],
        };
      },
      searchSongs: async () => [],
    },
    cloudLibrary: { session: { user: { id: 'user-1' } } },
    dverse: {
      recordSearch: async (payload) => { calls.recordSearch.push(payload); },
      deleteRecentSearch: async (target) => { calls.deleteRecentSearch.push(target); },
      clearRecentSearches: async () => { calls.clearRecentSearches += 1; },
    },
    window: {},
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
  const searchSrc = fs.readFileSync(path.join(ROOT, 'src/js/search.js'), 'utf8');
  vm.runInNewContext(`${utilsSrc}\nglobalThis.utils = utils;\nglobalThis.sanitizeImageUrl = sanitizeImageUrl;`, ctx, { filename: 'src/js/utils.js' });
  vm.runInNewContext(`${searchSrc}\nglobalThis.searchManager = searchManager;\nglobalThis.SEARCH_BROWSE_CATEGORIES = SEARCH_BROWSE_CATEGORIES;`, ctx, { filename: 'src/js/search.js' });

  return { ctx, elements, storage, calls, searchManager: ctx.searchManager };
}

function loadFrontendApiRuntime(fetchImpl) {
  const storage = new Map();
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    URL,
    Promise,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    localStorage,
    navigator: { onLine: true },
    fetch: fetchImpl,
    state: { quality: 'high' },
    FALLBACK_ART: 'DTunes.svg',
    document: { createElement: () => ({ style: {} }) },
    window: {},
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/js/api.js'), 'utf8');
  vm.runInNewContext(`${utilsSrc}\nglobalThis.utils = utils;\nglobalThis.sanitizeImageUrl = sanitizeImageUrl;`, ctx, { filename: 'src/js/utils.js' });
  vm.runInNewContext(`${apiSrc}\nglobalThis.jiosaavnAPI = jiosaavnAPI;`, ctx, { filename: 'src/js/api.js' });

  return { jiosaavnAPI: ctx.jiosaavnAPI, utils: ctx.utils };
}

test('Search landing hides #search-filter-bar and renders 12 curated Browse all category tiles', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /<div id="search-filter-bar"[^>]*\bhidden\b/, '#search-filter-bar must be hidden by default in index.html');
  assert.ok(html.includes('id="search-browse-section"'), 'index.html must contain #search-browse-section');
  assert.ok(
    html.indexOf('id="search-browse-section"') > html.indexOf('id="search-history-section"'),
    '#search-browse-section must appear below #search-history-section'
  );

  const { elements, searchManager, ctx } = loadSearchRuntime();
  assert.ok(ctx.SEARCH_BROWSE_CATEGORIES.length >= 12 && ctx.SEARCH_BROWSE_CATEGORIES.length <= 16);

  // Even if filter bar was previously visible, showSearchLanding hides it
  elements.get('search-filter-bar').classList.remove('hidden');
  searchManager.showSearchLanding();

  assert.equal(elements.get('search-filter-bar').classList.contains('hidden'), true);
  assert.equal(elements.get('search-browse-section').classList.contains('hidden'), false);
  assert.equal(elements.get('search-history-section').classList.contains('hidden'), false);

  const browseHtml = elements.get('search-browse-grid').innerHTML;
  const tileCount = (browseHtml.match(/data-browse-category="/g) || []).length;
  assert.equal(tileCount, ctx.SEARCH_BROWSE_CATEGORIES.length);
  assert.match(browseHtml, /Bollywood/);
  assert.match(browseHtml, /Lo-Fi &amp; Chill/);
  assert.match(browseHtml, /90s Retro/);
  assert.match(browseHtml, /Focus/);
});

test('Clicking a Browse all category tile populates search input, reveals #search-filter-bar, and runs full search', async () => {
  const { elements, calls, searchManager } = loadSearchRuntime();
  searchManager.showSearchLanding();
  assert.equal(elements.get('search-filter-bar').classList.contains('hidden'), true);

  await searchManager.browseCategory('lofi-chill');

  assert.equal(elements.get('search-input').value, 'Lo-Fi chill');
  assert.equal(elements.get('search-filter-bar').classList.contains('hidden'), false);
  assert.equal(elements.get('search-browse-section').classList.contains('hidden'), true);
  assert.equal(elements.get('search-history-section').classList.contains('hidden'), true);
  assert.deepEqual(calls.searchAll, ['Lo-Fi chill']);
});

test('Typed recent searches persist query, song, album, and artist records separately from playHistory', async () => {
  const legacySong = {
    id: 'legacy-1',
    name: 'Kesariya',
    artist: 'Arijit Singh',
    album: 'Brahmastra',
    img: 'https://cdn.example.com/kesariya.jpg',
    duration: 268,
  };
  const playHistoryOnly = [
    { id: 'played-99', name: 'Played But Not Searched', artist: 'Other Artist', img: 'https://cdn.example.com/p99.jpg' },
  ];

  const { elements, storage, calls, searchManager, ctx } = loadSearchRuntime({
    initialHistory: [legacySong],
    playHistory: playHistoryOnly,
  });

  // Legacy song normalizes as type: 'song'
  const normalizedLegacy = searchManager.normalizeSearchHistoryItem(legacySong);
  assert.equal(normalizedLegacy.type, 'song');

  // Record query via performFullSearch, album, and artist
  await searchManager.performFullSearch('late night acoustic');
  searchManager.addToRecentSearches({
    type: 'artist',
    id: 'art-1',
    name: 'Arijit Singh',
    img: 'https://cdn.example.com/arijit.jpg',
  });
  searchManager.addToRecentSearches({
    type: 'album',
    id: 'alb-1',
    name: 'Rockstar',
    artist: 'A.R. Rahman',
    img: 'https://cdn.example.com/rockstar.jpg',
  });

  assert.deepEqual(Array.from(ctx.state.searchHistory, (i) => i.type), ['album', 'artist', 'query', 'song']);

  // Persisted to both localStorage keys
  const savedPrimary = JSON.parse(storage.get('searchHistory'));
  const savedCompat = JSON.parse(storage.get('recentSearches'));
  assert.equal(savedPrimary.length, 4);
  assert.equal(savedCompat.length, 4);

  // Cloud sync called with query string for non-song records
  assert.ok(calls.recordSearch.includes('late night acoustic'));
  assert.ok(calls.recordSearch.includes('Arijit Singh'));
  assert.ok(calls.recordSearch.includes('Rockstar'));

  // Render displays type-specific labels and visuals
  searchManager.renderSearchHistory();
  const listHtml = elements.get('search-history-list').innerHTML;
  assert.match(listHtml, /data-recent-type="query"/);
  assert.match(listHtml, /data-recent-type="song"/);
  assert.match(listHtml, /data-recent-type="artist"/);
  assert.match(listHtml, /data-recent-type="album"/);
  assert.match(listHtml, /Song · Arijit Singh/);
  assert.match(listHtml, /Album · A\.R\. Rahman/);
  assert.match(listHtml, /rounded-full object-cover/);

  // Removing individual entries works for every type and calls cloud deleteRecentSearch
  searchManager.removeFromSearchHistory('query:late night acoustic');
  assert.equal(ctx.state.searchHistory.some((i) => i.type === 'query'), false);
  assert.equal(calls.deleteRecentSearch[calls.deleteRecentSearch.length - 1].query, 'late night acoustic');

  searchManager.removeFromSearchHistory('album:alb-1');
  assert.equal(ctx.state.searchHistory.some((i) => i.type === 'album'), false);

  searchManager.removeFromSearchHistory('artist:art-1');
  assert.equal(ctx.state.searchHistory.some((i) => i.type === 'artist'), false);

  searchManager.removeFromSearchHistory('legacy-1');
  assert.equal(ctx.state.searchHistory.length, 0);
  assert.equal(calls.deleteRecentSearch[calls.deleteRecentSearch.length - 1].trackId, 'legacy-1');

  // Clearing history NEVER falls back to state.playHistory
  searchManager.clearSearchHistory();
  assert.equal(calls.clearRecentSearches, 1);
  assert.equal(elements.get('btn-clear-search-history').classList.contains('hidden'), true);
  assert.doesNotMatch(elements.get('search-history-list').innerHTML, /Played But Not Searched/);
  assert.match(elements.get('search-history-list').innerHTML, /No recent searches yet/);
});

test('Offline mode keeps non-downloaded songs disabled in Recent Searches while allowing queries', () => {
  const { elements, searchManager } = loadSearchRuntime({
    offline: true,
    initialHistory: [
      { type: 'query', query: 'chill acoustic' },
      { type: 'song', id: 'song-offline', name: 'Tum Hi Ho', artist: 'Arijit Singh', img: 'https://cdn.example.com/thh.jpg', downloaded: false },
    ],
  });

  searchManager.renderSearchHistory();
  const html = elements.get('search-history-list').innerHTML;
  assert.match(html, /aria-disabled="true" title="Not downloaded — unavailable offline"/);
  assert.match(html, /not-downloaded-badge/);
  assert.match(html, /data-recent-type="query"[^>]*role="button"/);
});

test('openRecentSearch dispatches query, song, album, and artist actions properly', async () => {
  const { searchManager, calls, ctx } = loadSearchRuntime();
  const qStore = ctx.songStore.add({ type: 'query', query: 'indie rock' });
  const sStore = ctx.songStore.add({ type: 'song', id: 's1', name: 'Song 1', artist: 'Artist 1' });
  const albStore = ctx.songStore.add({ type: 'album', id: 'album:42', entityId: '42', name: 'Rockstar' });
  const artStore = ctx.songStore.add({ type: 'artist', id: 'artist:77', entityId: '77', name: 'A.R. Rahman' });

  await searchManager.openRecentSearch(qStore);
  assert.deepEqual(calls.searchAll, ['indie rock']);

  searchManager.openRecentSearch(sStore);
  assert.equal(calls.played.length, 1);
  assert.equal(calls.played[0].id, 's1');

  searchManager.openRecentSearch(albStore);
  assert.deepEqual(calls.openedAlbums, [{ id: '42', name: 'Rockstar' }]);

  searchManager.openRecentSearch(artStore);
  assert.deepEqual(calls.openedArtists, [{ id: '77', name: 'A.R. Rahman' }]);
});

test('jiosaavnAPI.searchSongs and jiosaavnAPI.searchAll deprioritize compilations and apply canonical artwork for Top Result', async () => {
  const compTrack = {
    id: 'comp-1',
    name: 'Some Party Song',
    primaryArtists: 'Various Artists',
    album: { name: 'Top Bollywood Hits 2026' },
    year: '2026',
    duration: 210,
    image: [{ quality: '500x500', url: 'https://cdn.example.com/hits-2026.jpg' }],
    downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/comp.mp4' }],
  };
  const origTrack = {
    id: 'orig-1',
    name: 'Kesariya',
    primaryArtists: 'Arijit Singh',
    album: { name: 'Brahmastra' },
    year: '2022',
    duration: 268,
    image: [{ quality: '500x500', url: 'https://cdn.example.com/brahmastra.jpg' }],
    downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/orig.mp4' }],
  };

  const fetchMock = async (url) => {
    const u = String(url);
    if (u.includes('/search/songs')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { results: [compTrack, origTrack] } }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { results: [] } }),
    };
  };

  const { jiosaavnAPI, utils } = loadFrontendApiRuntime(fetchMock);
  if (typeof utils.clearCanonicalArtworkCache === 'function') {
    utils.clearCanonicalArtworkCache();
  }

  const songs = await jiosaavnAPI.searchSongs('Kesariya', 5);
  assert.equal(songs.length, 2);
  assert.equal(songs[0].id, 'orig-1', 'Original studio release must outrank standalone compilation in searchSongs');
  assert.equal(songs[1].id, 'comp-1');

  const all = await jiosaavnAPI.searchAll('Kesariya');
  assert.ok(all.top);
  assert.equal(all.top.id, 'orig-1', 'Original studio release must be Top Result in searchAll');
  assert.equal(all.top.album, 'Brahmastra');
  assert.equal(all.top.img, 'https://cdn.example.com/brahmastra.jpg');
  assert.equal(all.songs[0].id, 'comp-1');
});

test('Server lib/saavnClient.js searchSongs deprioritizes standalone compilation repacks behind original releases', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        results: [
          {
            id: 'srv-comp-1',
            name: 'Repack Track',
            primaryArtists: 'Various Artists',
            album: { name: 'Summer Hits 2026' },
            year: '2026',
            duration: 200,
            image: [{ quality: '500x500', url: 'https://cdn.example.com/summer-hits.jpg' }],
            downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/comp.mp4' }],
          },
          {
            id: 'srv-orig-1',
            name: 'Original Studio Track',
            primaryArtists: 'Arijit Singh',
            album: { name: 'Rockstar' },
            year: '2011',
            duration: 245,
            image: [{ quality: '500x500', url: 'https://cdn.example.com/rockstar.jpg' }],
            downloadUrl: [{ quality: '320kbps', url: 'https://aac.saavncdn.com/orig.mp4' }],
          },
        ],
      },
    }),
  });

  try {
    const results = await saavnClient.searchSongs('unique-deprioritize-check-2026', 5);
    assert.equal(results.length, 2);
    assert.equal(results[0].id, 'srv-orig-1');
    assert.equal(results[0].album, 'Rockstar');
    assert.equal(results[1].id, 'srv-comp-1');
  } finally {
    global.fetch = originalFetch;
  }
});
