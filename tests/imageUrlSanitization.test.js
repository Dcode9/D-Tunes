'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function createMockElement(id = '') {
  const attrs = new Map();
  const classes = new Set();
  return {
    id,
    src: '',
    textContent: '',
    innerHTML: '',
    className: '',
    onclick: null,
    style: {
      backgroundImage: '',
      setProperty(k, v) {
        this[k] = v;
      },
    },
    dataset: {},
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => attrs.delete(k),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
}

function loadUtilsAndUi(fetchMock) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createMockElement(id));
    return elements.get(id);
  };

  const storage = new Map();
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };

  const state = {
    likedArtists: [],
    likedIds: [],
    playlists: [],
    queue: [],
    userQueue: [],
    history: [],
    idx: 0,
    playing: false,
    loaded: false,
    loading: false,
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
    parseInt,
    parseFloat,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    localStorage,
    JIOSAAVN_API: '/api/catalog',
    state,
    jiosaavnAPI: {
      fetchWithRetry: fetchMock || (async () => ({ data: {} })),
      normalizeSong: (s) => (s ? { id: s.id || 's1', name: s.name || 'Song', artist: s.artist || 'Artist', duration: s.duration || 180, img: 'DTunes.svg' } : null),
    },
    player: {
      playDirect: () => {},
      addAlbumNext: () => {},
      addAlbumToQueue: () => {},
    },
    persist: { save: () => {} },
    primeNextTrack: () => {},
    navigator: { onLine: true },
    location: { href: 'http://127.0.0.1:3456/', hash: '' },
    history: { pushState: () => {}, replaceState: () => {} },
    document: {
      body: createMockElement('body'),
      documentElement: createMockElement('html'),
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => createMockElement(tag),
      addEventListener: () => {},
    },
    window: {},
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
  vm.runInNewContext(
    `${utilsSrc}
globalThis.utils = utils;
globalThis.FALLBACK_ART = FALLBACK_ART;
globalThis.FALLBACK_ART_CANDIDATES = FALLBACK_ART_CANDIDATES;
globalThis.sanitizeImageUrl = sanitizeImageUrl;
globalThis.safeCssUrl = safeCssUrl;
globalThis.updateMarquees = updateMarquees;`,
    ctx,
    { filename: 'src/js/utils.js' }
  );

  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
  vm.runInNewContext(`${uiSrc}\nglobalThis.ui = ui;`, ctx, { filename: 'src/js/ui.js' });

  // Stub switchView/renderLibraryLists/createListRow so openArtist/openAlbum stay focused on DOM assignment
  ctx.ui.switchView = () => {};
  ctx.ui.renderLibraryLists = () => {};
  ctx.ui.createListRow = (song) => `<div class="song-row">${song.name}</div>`;

  return {
    ctx,
    utils: ctx.utils,
    ui: ctx.ui,
    sanitizeImageUrl: ctx.sanitizeImageUrl,
    safeCssUrl: ctx.safeCssUrl,
    FALLBACK_ART: ctx.FALLBACK_ART,
    state,
    getEl,
  };
}

test('sanitizeImageUrl and safeCssUrl accept valid HTTPS URLs, upgrade HTTP, and preserve local fallbacks', () => {
  const { sanitizeImageUrl, safeCssUrl } = loadUtilsAndUi();

  assert.equal(
    sanitizeImageUrl('https://c.saavncdn.com/123/Album-Art-500x500.jpg'),
    'https://c.saavncdn.com/123/Album-Art-500x500.jpg'
  );
  assert.equal(
    sanitizeImageUrl('http://c.saavncdn.com/123/Album-Art-500x500.jpg'),
    'https://c.saavncdn.com/123/Album-Art-500x500.jpg'
  );
  assert.equal(
    sanitizeImageUrl('HTTP://c.saavncdn.com/123/Album-Art-500x500.jpg'),
    'https://c.saavncdn.com/123/Album-Art-500x500.jpg'
  );
  assert.equal(sanitizeImageUrl('DTunes.svg'), 'DTunes.svg');
  assert.equal(sanitizeImageUrl('/DTunes.svg'), '/DTunes.svg');
  assert.equal(sanitizeImageUrl('assets/DTunes.svg'), 'assets/DTunes.svg');
  assert.equal(sanitizeImageUrl('assets/apple-touch-icon.png'), 'assets/apple-touch-icon.png');

  assert.equal(
    safeCssUrl('https://c.saavncdn.com/123/Album-Art-500x500.jpg'),
    "url('https://c.saavncdn.com/123/Album-Art-500x500.jpg')"
  );
  assert.equal(safeCssUrl('DTunes.svg'), "url('DTunes.svg')");
});

test('sanitizeImageUrl and safeCssUrl reject CSS injection payloads, quotes, parens, backslashes, and non-HTTPS schemes', () => {
  const { sanitizeImageUrl, safeCssUrl, FALLBACK_ART } = loadUtilsAndUi();

  const maliciousInputs = [
    "https://example.invalid/art.jpg'), url('https://example.invalid/INERT_CSS_MARKER",
    'https://example.invalid/art.jpg")',
    "https://example.invalid/art's.jpg",
    'https://example.invalid/art(1).jpg',
    'https://example.invalid/art).jpg',
    'https://example.invalid/art\\foo.jpg',
    'https://example.invalid/<script>.jpg',
    'https://example.invalid/art.jpg\nbackground:red',
    'https://example.invalid/art.jpg\x00.png',
    'javascript:alert(1)',
    'data:image/svg+xml,<svg onload=alert(1)>',
    'file:///etc/passwd',
    'ftp://example.com/art.jpg',
    'vbscript:msgbox(1)',
    'not-a-valid-url',
    '',
    '   ',
    'undefined',
    'null',
    null,
    undefined,
    12345,
    { url: 'https://c.saavncdn.com/art.jpg' },
  ];

  for (const input of maliciousInputs) {
    assert.equal(
      sanitizeImageUrl(input),
      FALLBACK_ART,
      `Expected sanitizeImageUrl(${JSON.stringify(input)}) to fall back to ${FALLBACK_ART}`
    );
    const cssVal = safeCssUrl(input);
    assert.equal(cssVal, `url('${FALLBACK_ART}')`);
    assert.equal(cssVal.includes('INERT_CSS_MARKER'), false);
  }
});

test('ui.openArtist sanitizes malicious hero background, avatar, follow payload, and topAlbums images', async () => {
  const payload = "https://example.invalid/art.jpg'), url('https://example.invalid/INERT_CSS_MARKER";
  const env = loadUtilsAndUi(async () => ({
    data: {
      id: '459320',
      name: 'Test Artist',
      fanCount: '12345',
      image: [{ quality: '500x500', url: payload }],
      topSongs: [{ id: 's1', name: 'Track 1', duration: 200 }],
      topAlbums: [
        {
          id: 'alb1',
          name: 'Malicious Album',
          year: '2025',
          image: [{ quality: '500x500', url: 'https://example.invalid/x.jpg" onerror="alert(1)' }],
        },
        {
          id: 'alb2',
          name: 'Valid Album',
          year: '2024',
          image: [{ quality: '500x500', url: 'http://c.saavncdn.com/valid-alb-500x500.jpg' }],
        },
        {
          id: 'alb3',
          name: 'Missing URL Album',
          year: '2023',
          image: [{ quality: '500x500' }],
        },
      ],
    },
  }));

  await env.ui.openArtist('459320', 'Test Artist');

  const avatarEl = env.getEl('artist-view-avatar');
  const heroBgEl = env.getEl('artist-hero-bg');
  const albumsGridEl = env.getEl('artist-albums-grid');
  const followBtn = env.getEl('artist-follow-btn');

  assert.equal(avatarEl.src, 'DTunes.svg');
  assert.equal(heroBgEl.style.backgroundImage, "url('DTunes.svg')");
  assert.equal(heroBgEl.style.backgroundImage.includes('INERT_CSS_MARKER'), false);
  assert.equal((heroBgEl.style.backgroundImage.match(/url\(/g) || []).length, 1);

  assert.equal(albumsGridEl.innerHTML.includes('onerror='), false);
  assert.ok(albumsGridEl.innerHTML.includes('src="DTunes.svg"'));
  assert.ok(albumsGridEl.innerHTML.includes('src="https://c.saavncdn.com/valid-alb-500x500.jpg"'));

  // Clicking follow stores sanitized image URL
  assert.equal(typeof followBtn.onclick, 'function');
  followBtn.onclick();
  assert.equal(env.state.likedArtists.length, 1);
  assert.equal(env.state.likedArtists[0].img, 'DTunes.svg');
});

test('ui.openArtist and ui.openAlbum preserve valid HTTPS/HTTP artwork URLs and sanitize malicious album artwork', async () => {
  const validArtistUrl = 'http://c.saavncdn.com/artists/arijit-500x500.jpg';
  const expectedArtistUrl = 'https://c.saavncdn.com/artists/arijit-500x500.jpg';

  const env = loadUtilsAndUi(async (url) => {
    if (url.includes('/artists')) {
      return {
        data: {
          id: '459320',
          name: 'Arijit Singh',
          image: [{ quality: '500x500', url: validArtistUrl }],
          topSongs: [],
          topAlbums: [],
        },
      };
    }
    if (url.includes('/albums?id=bad')) {
      return {
        data: {
          id: 'bad',
          name: 'Bad Album',
          primaryArtists: 'Bad Artist',
          image: [{ quality: '500x500', url: "https://example.invalid/a.jpg'), url('https://example.invalid/INERT_CSS_MARKER" }],
          songs: [],
        },
      };
    }
    if (url.includes('/albums?id=good')) {
      return {
        data: {
          id: 'good',
          name: 'Rockstar',
          primaryArtists: 'A.R. Rahman',
          image: [{ quality: '500x500', url: 'https://c.saavncdn.com/rockstar-500x500.jpg' }],
          songs: [],
        },
      };
    }
    return { data: {} };
  });

  await env.ui.openArtist('459320', 'Arijit Singh');
  assert.equal(env.getEl('artist-view-avatar').src, expectedArtistUrl);
  assert.equal(env.getEl('artist-hero-bg').style.backgroundImage, `url('${expectedArtistUrl}')`);

  await env.ui.openAlbum('bad');
  assert.equal(env.getEl('album-view-art').src, 'DTunes.svg');
  assert.equal(env.getEl('album-hero-ambient').src, 'DTunes.svg');

  await env.ui.openAlbum('good');
  assert.equal(env.getEl('album-view-art').src, 'https://c.saavncdn.com/rockstar-500x500.jpg');
  assert.equal(env.getEl('album-hero-ambient').src, 'https://c.saavncdn.com/rockstar-500x500.jpg');

  const cardHtml = env.ui.createArtistCard({
    id: 'art1',
    name: 'Evil Artist',
    img: 'javascript:alert(1)',
  });
  assert.equal(cardHtml.includes('javascript:'), false);
  assert.ok(cardHtml.includes('src="DTunes.svg"'));
});

test('lib/saavnClient strips malicious upstream image URLs in /artists and /albums while preserving valid ones', async () => {
  const malicious = "https://example.invalid/art.jpg'), url('https://example.invalid/INERT_CSS_MARKER";
  const mockServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url.startsWith('/api/artists')) {
      res.end(
        JSON.stringify({
          success: true,
          data: {
            id: '459320',
            name: 'Mock Artist',
            image: [
              { quality: '150x150', url: 'javascript:alert(1)' },
              { quality: '500x500', url: malicious },
            ],
            topSongs: [],
            topAlbums: [
              {
                id: 'alb-1',
                name: 'Mock Album',
                image: [
                  { quality: '150x150', url: 'http://c.saavncdn.com/alb-150x150.jpg' },
                  { quality: '500x500', url: 'https://example.invalid/bad\\slash.jpg' },
                ],
              },
            ],
          },
        })
      );
      return;
    }
    if (req.url.startsWith('/api/albums')) {
      res.end(
        JSON.stringify({
          success: true,
          data: {
            id: 'alb-1',
            name: 'Mock Album',
            image: [
              { quality: '150x150', url: 'https://c.saavncdn.com/good-150x150.jpg' },
              { quality: '500x500', url: malicious },
            ],
            songs: [],
          },
        })
      );
      return;
    }
    res.end(JSON.stringify({ success: true, data: {} }));
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const { port } = mockServer.address();
  const prevEndpoints = process.env.JIOSAAVN_API_ENDPOINTS;
  process.env.JIOSAAVN_API_ENDPOINTS = `http://127.0.0.1:${port}/api`;

  try {
    delete require.cache[require.resolve('../lib/saavnClient')];
    const saavnClient = require('../lib/saavnClient');
    const artistResult = await saavnClient.proxyArtistDetails({ id: '459320' });
    assert.deepEqual(artistResult.data.image, []);
    assert.deepEqual(artistResult.data.topAlbums[0].image, [
      { quality: '150x150', url: 'https://c.saavncdn.com/alb-150x150.jpg' },
    ]);

    const albumResult = await saavnClient.proxyAlbumDetails({ id: 'alb-1' });
    assert.deepEqual(albumResult.data.image, [
      { quality: '150x150', url: 'https://c.saavncdn.com/good-150x150.jpg' },
    ]);
  } finally {
    if (prevEndpoints === undefined) delete process.env.JIOSAAVN_API_ENDPOINTS;
    else process.env.JIOSAAVN_API_ENDPOINTS = prevEndpoints;
    delete require.cache[require.resolve('../lib/saavnClient')];
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

test('sanitizeImageUrl allows safe dtunes-media://art/{id} and same-origin blob: URLs while rejecting unsafe variants', () => {
  const { sanitizeImageUrl, safeCssUrl, FALLBACK_ART } = loadUtilsAndUi();

  assert.equal(sanitizeImageUrl('dtunes-media://art/track_123-abc'), 'dtunes-media://art/track_123-abc');
  assert.equal(sanitizeImageUrl('dtunes-media://art/id safe'), FALLBACK_ART, 'raw space in dtunes-media art URL must be rejected');
  assert.equal(sanitizeImageUrl('dtunes-media://art/track%2D42'), 'dtunes-media://art/track%2D42');
  assert.equal(
    sanitizeImageUrl('blob:http://127.0.0.1:3456/550e8400-e29b-41d4-a716-446655440000'),
    'blob:http://127.0.0.1:3456/550e8400-e29b-41d4-a716-446655440000'
  );
  assert.equal(
    safeCssUrl('dtunes-media://art/track_123'),
    "url('dtunes-media://art/track_123')"
  );

  const rejected = [
    'dtunes-media://track/track_123',
    'dtunes-media://art/../../etc/passwd',
    'dtunes-media://art/a%2F..%2Fb',
    'dtunes-media://art/..',
    'dtunes-media://art/track_123?foo=bar',
    'dtunes-media://art/track_123#hash',
    'dtunes-media://art/',
    'blob:https://evil.example/550e8400-e29b-41d4-a716-446655440000',
    'blob:null/550e8400-e29b-41d4-a716-446655440000',
    'javascript:alert(1)',
    'data:image/svg+xml,<svg/>',
    'file:///C:/Windows/win.ini',
  ];

  for (const candidate of rejected) {
    assert.equal(sanitizeImageUrl(candidate), FALLBACK_ART, `must reject ${candidate}`);
  }
});

test('MediaSession metadata uses precached apple-touch-icon.png fallback and derives or omits artwork MIME types accurately', () => {
  const uiSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ui.js'), 'utf8');
  const utilsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'utils.js'), 'utf8');

  assert.ok(!uiSrc.includes("'assets/icon.png'"), 'ui.js must not reference nonexistent assets/icon.png');
  assert.ok(!utilsSrc.includes("'assets/icon.png'"), 'utils.js must not reference nonexistent assets/icon.png');
  assert.ok(uiSrc.includes("artUrl = 'assets/apple-touch-icon.png'"), 'ui.js MediaSession fallback must use assets/apple-touch-icon.png');

  // Extract and exercise the MediaSession artwork builder logic directly
  const fnMatch = uiSrc.match(/const inferMediaArtworkType = \(url\) => \{[\s\S]*?return null;\s*\};/);
  assert.ok(fnMatch, 'ui.js must define inferMediaArtworkType helper');
  const infer = vm.runInNewContext(`(${fnMatch[0].replace(/^const inferMediaArtworkType = /, '').replace(/;$/, '')})`);

  assert.equal(infer('https://tunes.d-verse.in/assets/apple-touch-icon.png'), 'image/png');
  assert.equal(infer('https://c.saavncdn.com/123/art-500x500.jpg?v=1'), 'image/jpeg');
  assert.equal(infer('https://c.saavncdn.com/123/art-500x500.jpeg'), 'image/jpeg');
  assert.equal(infer('https://c.saavncdn.com/123/art.webp'), 'image/webp');
  assert.equal(infer('https://c.saavncdn.com/123/art.avif'), 'image/avif');
  assert.equal(infer('blob:https://tunes.d-verse.in/550e8400-e29b-41d4-a716-446655440000'), null, 'blob: URLs must omit hardcoded type');
  assert.equal(infer('dtunes-media://art/track123'), null, 'dtunes-media:// URLs must omit hardcoded type');
  assert.equal(infer('https://c.saavncdn.com/artwork/extensionless'), null, 'extensionless URLs must omit hardcoded type');
});

