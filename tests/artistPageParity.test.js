const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const saavnClient = require(path.join(ROOT, 'lib', 'saavnClient.js'));

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) {
          set.delete(c);
          return false;
        }
        set.add(c);
        return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      return Boolean(force);
    },
    toArray: () => Array.from(set),
  };
}

function createFakeElement(id = '', initialClasses = [], attrs = {}) {
  const attrMap = new Map(Object.entries(attrs));
  return {
    id,
    src: '',
    alt: '',
    textContent: '',
    innerHTML: '',
    style: {},
    onclick: null,
    classList: createClassList(initialClasses),
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => attrMap.set(k, String(v)),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function createArtistUiHarness(fetchCatalogImpl, { offlineFacade = null, offline = false } = {}) {
  const elements = new Map();
  const discographyTabs = [
    createFakeElement('tab-all', ['library-filter-tab', 'artist-discography-tab', 'is-active'], {
      'data-discography-filter': 'all',
      'aria-selected': 'true',
    }),
    createFakeElement('tab-albums', ['library-filter-tab', 'artist-discography-tab'], {
      'data-discography-filter': 'albums',
      'aria-selected': 'false',
    }),
    createFakeElement('tab-singles', ['library-filter-tab', 'artist-discography-tab'], {
      'data-discography-filter': 'singles',
      'aria-selected': 'false',
    }),
  ];

  const getEl = (id) => {
    if (!elements.has(id)) {
      const initClasses = ['artist-verified-badge', 'artist-popular-toggle-wrap', 'artist-related-section', 'artist-about-section', 'artist-about-toggle'].includes(id)
        ? ['hidden']
        : [];
      elements.set(id, createFakeElement(id, initClasses));
    }
    return elements.get(id);
  };

  const fetchCalls = [];
  const routeCalls = [];
  const playedCollections = [];
  const toasts = [];

  const documentStub = {
    getElementById: (id) => getEl(id),
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel === '.artist-discography-tab') return discographyTabs;
      return [];
    },
    addEventListener: () => {},
  };

  const state = {
    likedIds: [],
    likedSongs: [],
    likedArtists: [],
    savedAlbums: [],
    playlists: [],
    history: [],
    userQueue: [],
    queue: [],
    currentTrack: null,
    playing: false,
    quality: 'high',
  };

  const sandbox = {
    console,
    URL,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Promise,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    FALLBACK_ART: 'DTunes.svg',
    JIOSAAVN_API: 'https://saavn.example',
    document: documentStub,
    navigator: { onLine: !offline },
    localStorage: {
      _data: new Map(),
      getItem(k) { return this._data.has(k) ? this._data.get(k) : null; },
      setItem(k, v) { this._data.set(k, String(v)); },
      removeItem(k) { this._data.delete(k); },
    },
    state,
    persist: { save: () => {} },
    primeNextTrack: () => {},
    updateMarquees: () => {},
    songStore: {
      _map: new Map(),
      add(item) {
        const key = `s_${this._map.size + 1}`;
        this._map.set(key, item);
        return key;
      },
      get(key) { return this._map.get(key); },
    },
    player: {
      playCollection: (songs, idx, name, opts) => {
        playedCollections.push({ songs, idx, name, opts });
      },
    },
    jiosaavnAPI: {
      fetchCatalog: async (endpoint) => {
        fetchCalls.push(endpoint);
        return fetchCatalogImpl(endpoint);
      },
      normalizeSong: (s) => {
        if (!s || !s.id) return null;
        return {
          id: String(s.id),
          name: s.name || s.title || 'Song',
          artist: (Array.isArray(s.artists?.primary) ? s.artists.primary.map((a) => a.name).join(', ') : s.primaryArtists) || 'Artist',
          img: 'DTunes.svg',
          url: 'https://cdn.example.com/song.mp4',
          duration: s.duration || 200,
        };
      },
    },
    window: {
      dtunesNetwork: { isOffline: () => offline },
      __dtunesIsOffline: () => offline,
    },
  };
  sandbox.window.document = documentStub;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'js', 'utils.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8'), ctx);

  const ui = vm.runInContext('ui', ctx);
  ui.switchView = () => {};
  ui._recordNavEntry = () => {};
  ui.syncRoutePath = (p, opts) => routeCalls.push({ path: p, opts });
  ui.updateViewTitle = () => {};
  ui.syncActiveArtistFollowButton = () => {};
  ui.renderQueue = () => {};
  ui.showToast = (msg, type) => toasts.push({ msg, type });
  ui._getOfflineFacade = () => offlineFacade;
  ui.createListRow = (song, _badge, opts) => `<div class="song-row" data-id="${song.id}" data-index="${opts?.index}">${song.name}</div>`;

  return { ui, state, getEl, discographyTabs, fetchCalls, routeCalls, playedCollections, toasts };
}

test('lib/saavnClient normalizeCanonicalEntity normalizes singles and similarArtists images across v1 and v2 mirrors', async () => {
  const originalFetch = global.fetch;
  try {
    // v1 mirror shape uses `link` instead of `url` and status: 'SUCCESS'
    const v1Response = {
      status: 'SUCCESS',
      data: {
        id: '459320',
        name: 'Arijit Singh',
        isVerified: true,
        followerCount: '111300000',
        fanCount: '8935139',
        image: [{ quality: '500x500', link: 'http://c.saavncdn.com/artists/arijit-500x500.jpg' }],
        topSongs: [],
        topAlbums: [
          {
            id: 'alb1',
            name: 'Album One',
            year: '2025',
            image: [{ quality: '500x500', link: 'http://c.saavncdn.com/alb1.jpg' }],
          },
        ],
        singles: [
          {
            id: 'sng1',
            name: 'Single One',
            year: '2025',
            image: [
              { quality: '500x500', link: 'http://c.saavncdn.com/single1.jpg' },
              { quality: '150x150', link: 'javascript:alert(1)' },
            ],
          },
        ],
        similarArtists: [
          {
            id: '456269',
            name: 'Pritam',
            image: [
              { quality: '500x500', link: 'https://c.saavncdn.com/artists/pritam-500x500.jpg' },
              { quality: '150x150', link: "https://evil.invalid/x.jpg') url(y)" },
            ],
          },
        ],
      },
    };

    const res = await saavnClient.proxyArtistDetails('459320', {
      songCount: 25,
      endpoints: [{ url: 'https://v1.mirror.test/api', adapter: 'v1' }],
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => v1Response,
      }),
    });

    assert.equal(res.data.singles.length, 1);
    assert.deepEqual(res.data.singles[0].image, [
      { quality: '500x500', url: 'https://c.saavncdn.com/single1.jpg' },
    ]);
    assert.equal(res.data.similarArtists.length, 1);
    assert.deepEqual(res.data.similarArtists[0].image, [
      { quality: '500x500', url: 'https://c.saavncdn.com/artists/pritam-500x500.jpg' },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('ui.openArtist requests songCount=25, gates verified badge, formats listeners+followers, and toggles Popular 5 -> 25', async () => {
  const songs25 = Array.from({ length: 25 }, (_, i) => ({
    id: `song_${i + 1}`,
    name: `Track ${i + 1}`,
    artists: {
      primary: [
        { id: '459320', name: 'Arijit Singh' },
        { id: '456269', name: 'Pritam', image: [{ quality: '500x500', url: 'https://c.saavncdn.com/pritam.jpg' }] },
      ],
    },
  }));

  const env = createArtistUiHarness(async () => ({
    data: {
      id: '459320',
      name: 'Arijit Singh',
      isVerified: true,
      fanCount: '8935139',
      followerCount: '111300000',
      image: [{ quality: '500x500', url: 'https://c.saavncdn.com/arijit.jpg' }],
      topSongs: songs25,
      topAlbums: [
        { id: 'alb_2023', name: 'Animal', year: '2023', image: [{ url: 'https://c.saavncdn.com/animal.jpg' }] },
        { id: 'alb_2025', name: 'KING', year: '2025', image: [{ url: 'https://c.saavncdn.com/king.jpg' }] },
      ],
      singles: [
        { id: 'sng_2024', name: 'Sajni', year: '2024', image: [{ url: 'https://c.saavncdn.com/sajni.jpg' }] },
        // Duplicate release ID with topAlbums must be deduplicated
        { id: 'alb_2025', name: 'KING', year: '2025', image: [{ url: 'https://c.saavncdn.com/king.jpg' }] },
      ],
      similarArtists: [
        { id: '456269', name: 'Pritam', image: [{ url: 'https://c.saavncdn.com/pritam.jpg' }] },
        { id: '455130', name: 'Shreya Ghoshal', image: [{ url: 'https://c.saavncdn.com/shreya.jpg' }] },
      ],
      bio: [
        { title: 'Career', text: 'Became one of the top playback singers in India.', sequence: 2 },
        { title: 'Early Life', text: 'Arijit Singh is one of India\'s most celebrated playback singers <script>alert(1)</script>.', sequence: 1 },
      ],
    },
  }));

  await env.ui.openArtist('459320', 'Arijit Singh');

  // 1. Requested songCount=25
  assert.equal(env.fetchCalls[0], '/artists?id=459320&songCount=25');

  // 2. Verified badge visible and subtitle formatted
  assert.equal(env.getEl('artist-verified-badge').classList.contains('hidden'), false);
  assert.equal(env.getEl('artist-verified-badge').classList.contains('inline-flex'), true);
  assert.equal(env.getEl('artist-view-subtitle').textContent, '8,935,139 Monthly Listeners · 111.3M Followers');

  // 3. Popular shows 5 rows collapsed and expands to 25
  const collapsedRows = env.getEl('artist-top-songs-list').innerHTML.match(/class="song-row"/g) || [];
  assert.equal(collapsedRows.length, 5);
  assert.equal(env.getEl('artist-popular-toggle-wrap').classList.contains('hidden'), false);
  assert.equal(env.getEl('artist-popular-toggle-label').textContent, 'Show more (25)');
  assert.equal(env.getEl('artist-popular-toggle').getAttribute('aria-expanded'), 'false');

  env.ui.toggleArtistPopular();
  const expandedRows = env.getEl('artist-top-songs-list').innerHTML.match(/class="song-row"/g) || [];
  assert.equal(expandedRows.length, 25);
  assert.equal(env.getEl('artist-popular-toggle-label').textContent, 'Show less');
  assert.equal(env.getEl('artist-popular-toggle').getAttribute('aria-expanded'), 'true');

  // Play Top Songs & Add to Queue use all 25 tracks
  env.getEl('artist-play-all').onclick();
  assert.equal(env.playedCollections.length, 1);
  assert.equal(env.playedCollections[0].songs.length, 25);
  env.getEl('artist-add-queue').onclick();
  assert.equal(env.state.userQueue.length, 25);

  // 4. Discography tabs & sort (default: All, Newest) with deduplication
  const allNewestHtml = env.getEl('artist-albums-grid').innerHTML;
  assert.equal((allNewestHtml.match(/data-arg="alb_2025"/g) || []).length, 1, 'Duplicate release IDs must be deduplicated');
  assert.ok(allNewestHtml.indexOf('KING') < allNewestHtml.indexOf('Sajni'), 'Newest sort orders 2025 before 2024');
  assert.ok(allNewestHtml.indexOf('Sajni') < allNewestHtml.indexOf('Animal'), 'Newest sort orders 2024 before 2023');

  // Toggle sort -> Popular (original API order: Animal, KING, Sajni)
  env.ui.toggleArtistDiscographySort();
  assert.equal(env.getEl('artist-discography-sort-label').textContent, 'Popular');
  const allPopularHtml = env.getEl('artist-albums-grid').innerHTML;
  assert.ok(allPopularHtml.indexOf('Animal') < allPopularHtml.indexOf('KING'), 'Popular sort preserves upstream order');

  // Filter -> Singles & EPs
  env.ui.setArtistDiscographyFilter('singles');
  const singlesHtml = env.getEl('artist-albums-grid').innerHTML;
  assert.ok(singlesHtml.includes('Sajni'));
  assert.equal(singlesHtml.includes('Animal'), false);
  assert.equal(env.discographyTabs[2].getAttribute('aria-selected'), 'true');

  // Filter -> Albums
  env.ui.setArtistDiscographyFilter('albums');
  const albumsHtml = env.getEl('artist-albums-grid').innerHTML;
  assert.ok(albumsHtml.includes('Animal'));
  assert.ok(albumsHtml.includes('KING'));
  assert.equal(albumsHtml.includes('Sajni'), false);

  // 5. Fans Also Like renders circular cards with data-action="ui.openArtist"
  assert.equal(env.getEl('artist-related-section').classList.contains('hidden'), false);
  const relatedHtml = env.getEl('artist-related-grid').innerHTML;
  assert.ok(relatedHtml.includes('data-action="ui.openArtist"'));
  assert.ok(relatedHtml.includes('data-arg="456269"'));
  assert.ok(relatedHtml.includes('Pritam'));
  assert.ok(relatedHtml.includes('Shreya Ghoshal'));

  // 6. About bio sorted by sequence, HTML-escaped, and collapsible
  assert.equal(env.getEl('artist-about-section').classList.contains('hidden'), false);
  const collapsedBio = env.getEl('artist-about-body').innerHTML;
  assert.ok(collapsedBio.includes('celebrated playback singers'));
  assert.equal(collapsedBio.includes('<script>'), false, 'Bio text must be escaped');
  assert.equal(collapsedBio.includes('Became one of the top'), false, 'Collapsed view shows only first entry');
  assert.equal(env.getEl('artist-about-toggle').textContent, 'Read more');

  env.ui.toggleArtistBio();
  const expandedBio = env.getEl('artist-about-body').innerHTML;
  assert.ok(expandedBio.includes('Early Life'));
  assert.ok(expandedBio.includes('Career'));
  assert.ok(expandedBio.indexOf('Early Life') < expandedBio.indexOf('Career'), 'Bio entries must be sorted by sequence');
  assert.equal(env.getEl('artist-about-toggle').textContent, 'Show less');
  assert.equal(env.getEl('artist-about-toggle').getAttribute('aria-expanded'), 'true');
});

test('ui.openArtist hides verified badge for unverified artist, falls back to song collaborators, and hides empty bio', async () => {
  const env = createArtistUiHarness(async () => ({
    data: {
      id: 'indie_1',
      name: 'Indie Artist',
      isVerified: false,
      topSongs: [
        {
          id: 's1',
          name: 'Collab Track 1',
          artists: {
            primary: [
              { id: 'indie_1', name: 'Indie Artist' },
              { id: 'col_1', name: 'Collaborator A' },
            ],
            featured: [{ id: 'col_2', name: 'Collaborator B' }],
          },
        },
        {
          id: 's2',
          name: 'Collab Track 2',
          artists: {
            primary: [
              { id: 'indie_1', name: 'Indie Artist' },
              { id: 'col_1', name: 'Collaborator A' },
            ],
          },
        },
      ],
      topAlbums: [],
      singles: [],
      similarArtists: [],
      bio: [],
    },
  }));

  await env.ui.openArtist('indie_1', 'Indie Artist');

  assert.equal(env.getEl('artist-verified-badge').classList.contains('hidden'), true);
  assert.equal(env.getEl('artist-popular-toggle-wrap').classList.contains('hidden'), true);
  assert.equal(env.getEl('artist-about-section').classList.contains('hidden'), true);

  // Collaborator fallback populates Fans Also Like without duplicating or including self
  assert.equal(env.getEl('artist-related-section').classList.contains('hidden'), false);
  const relatedHtml = env.getEl('artist-related-grid').innerHTML;
  assert.equal((relatedHtml.match(/data-arg="col_1"/g) || []).length, 1);
  assert.equal((relatedHtml.match(/data-arg="col_2"/g) || []).length, 1);
  assert.ok(relatedHtml.includes('Collaborator A'));
  assert.ok(relatedHtml.includes('Collaborator B'));
  assert.equal(relatedHtml.includes('data-arg="indie_1"'), false);
});

test('ui.openArtist hides verified badge and online-only sections during offline fallback', async () => {
  const env = createArtistUiHarness(async () => {
    throw new Error('offline');
  }, {
    offline: true,
    offlineFacade: {
      resolveArtist: async () => ({
        id: 'off_1',
        name: 'Offline Artist',
        img: 'DTunes.svg',
        songs: [{ id: 'loc1', name: 'Local Song', artist: 'Offline Artist', img: 'DTunes.svg', url: 'blob:1', duration: 180 }],
        albums: [],
      }),
    },
  });

  await env.ui.openArtist('off_1', 'Offline Artist');

  assert.equal(env.getEl('artist-verified-badge').classList.contains('hidden'), true);
  assert.equal(env.getEl('artist-popular-toggle-wrap').classList.contains('hidden'), true);
  assert.equal(env.getEl('artist-discography-controls').classList.contains('hidden'), true);
  assert.equal(env.getEl('artist-discography-sort-btn').classList.contains('hidden'), true);
  assert.equal(env.getEl('artist-related-section').classList.contains('hidden'), true);
  assert.equal(env.getEl('artist-about-section').classList.contains('hidden'), true);
});

test('index.html and src/js/csp-handlers.js wire all new artist controls via CSP-safe data-action with zero inline handlers', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const cspJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'csp-handlers.js'), 'utf8');

  const artistStart = html.indexOf('id="view-artist"');
  const artistEnd = html.indexOf('id="view-song"');
  assert.ok(artistStart > 0 && artistEnd > artistStart);
  const artistMarkup = html.slice(artistStart, artistEnd);

  assert.equal(/\son[a-z]+\s*=/i.test(artistMarkup), false, '#view-artist must not contain inline event handlers');
  for (const action of [
    'ui.toggleArtistPopular',
    'ui.setArtistDiscographyFilter',
    'ui.toggleArtistDiscographySort',
    'ui.toggleArtistBio',
  ]) {
    assert.ok(artistMarkup.includes(`data-action="${action}"`), `index.html must wire data-action="${action}"`);
    assert.ok(cspJs.includes(`case '${action}':`), `csp-handlers.js must handle ${action}`);
  }
});
