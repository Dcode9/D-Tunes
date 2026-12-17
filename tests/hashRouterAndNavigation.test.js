const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function loadNormalizeSongFromApi() {
    const src = readRepoFile('src/js/api.js');
    const context = {
        window: {},
        navigator: { onLine: true },
        state: { quality: 'high' },
        FALLBACK_ART: 'DTunes.svg',
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        utils: {
            decodeHtml: (s) => String(s || '').replace(/&amp;/g, '&').replace(/&#039;/g, "'"),
            deduplicateSongs: (list) => list,
            areDuplicateTracks: () => false
        },
        console,
        setTimeout,
        clearTimeout,
        URLSearchParams,
        encodeURIComponent
    };
    vm.runInNewContext(src, context);
    return context.window.jiosaavnAPI;
}

function loadNormalizeSongShapeFromState() {
    const src = readRepoFile('src/js/state.js');
    const match = src.match(/const normalizeSongShape = \(song\) => \{[\s\S]*?\n        \};/);
    assert.ok(match, 'normalizeSongShape must exist in src/js/state.js');
    const fn = new Function(`${match[0]}; return normalizeSongShape;`)();
    return fn;
}

function createRouterHarness() {
    const uiSrc = readRepoFile('src/js/ui.js');
    const routerBlockMatch = uiSrc.match(/const DTUNES_MAX_HISTORY = 50;[\s\S]*?if \(typeof window !== 'undefined'\) window\.dtunesRouter = dtunesRouter;/);
    assert.ok(routerBlockMatch, 'dtunesRouter block must exist in src/js/ui.js');

    const calls = [];
    const navButtons = {
        'nav-back-btn': { disabled: true, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
        'nav-forward-btn': { disabled: true, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }
    };
    const historyLog = [];
    const historyStack = [{ state: null, url: '/' }];
    let historyCursor = 0;

    const mockWindow = {
        location: { hash: '', pathname: '/', search: '', href: 'https://tunes.d-verse.in/' },
        isAuthorizedDev: () => true,
        history: {
            pushState(st, _title, url) {
                historyStack.splice(historyCursor + 1);
                historyStack.push({ state: st, url });
                historyCursor = historyStack.length - 1;
                mockWindow.location.hash = String(url).includes('#') ? `#${String(url).split('#')[1]}` : '';
                historyLog.push({ op: 'push', st, url });
            },
            replaceState(st, _title, url) {
                historyStack[historyCursor] = { state: st, url };
                if (typeof url === 'string' && url.includes('#')) {
                    mockWindow.location.hash = `#${url.split('#')[1]}`;
                }
                historyLog.push({ op: 'replace', st, url });
            },
            back() {
                if (historyCursor > 0) {
                    historyCursor -= 1;
                    const entry = historyStack[historyCursor];
                    mockWindow.location.hash = entry.url.includes('#') ? `#${entry.url.split('#')[1]}` : '';
                    context.window.dtunesRouter.handlePopState({ state: entry.state });
                }
            },
            forward() {
                if (historyCursor < historyStack.length - 1) {
                    historyCursor += 1;
                    const entry = historyStack[historyCursor];
                    mockWindow.location.hash = entry.url.includes('#') ? `#${entry.url.split('#')[1]}` : '';
                    context.window.dtunesRouter.handlePopState({ state: entry.state });
                }
            }
        }
    };

    const mockUi = {
        switchView: (view, opts) => calls.push({ fn: 'switchView', view, opts }),
        openArtist: (id, name, opts) => calls.push({ fn: 'openArtist', id, name, opts }),
        openAlbum: (id, opts) => calls.push({ fn: 'openAlbum', id, opts }),
        openPlaylist: (name, opts) => calls.push({ fn: 'openPlaylist', name, opts }),
        openTrack: (id, opts) => calls.push({ fn: 'openTrack', id, opts })
    };

    const context = {
        window: mockWindow,
        document: {
            getElementById: (id) => navButtons[id] || null
        },
        ui: mockUi,
        encodeURIComponent,
        decodeURIComponent,
        setTimeout,
        clearTimeout
    };

    vm.runInNewContext(routerBlockMatch[0], context);
    const router = context.window.dtunesRouter;
    return { router, calls, navButtons, historyLog, mockWindow };
}

test('Requirement 4: jiosaavnAPI.normalizeSong preserves artistId, albumId, and album', () => {
    const api = loadNormalizeSongFromApi();

    const modernPayload = {
        id: 'trk_101',
        name: 'Kesariya &amp; More',
        artists: {
            primary: [
                { id: '459320', name: 'Arijit Singh' },
                { id: '456269', name: 'Pritam' }
            ]
        },
        album: { id: '34567890', name: 'Brahmastra &amp; OST' },
        image: [{ url: 'https://cdn.example/50.jpg' }, { url: 'https://cdn.example/150.jpg' }, { url: 'https://cdn.example/500.jpg' }],
        downloadUrl: [{ url: 'https://cdn.example/128.mp4' }, { url: 'https://cdn.example/320.mp4' }],
        duration: 268
    };

    const normalized = api.normalizeSong(modernPayload);
    assert.equal(normalized.id, 'trk_101');
    assert.equal(normalized.name, 'Kesariya & More');
    assert.equal(normalized.artist, 'Arijit Singh, Pritam');
    assert.equal(normalized.artistId, '459320');
    assert.equal(normalized.albumId, '34567890');
    assert.equal(normalized.album, 'Brahmastra & OST');

    const legacyPayload = {
        id: 'trk_102',
        title: 'Tum Hi Ho',
        primaryArtists: 'Arijit Singh, Mithoon',
        primaryArtistsId: '459320, 455124',
        albumId: 'alb_999',
        album: 'Aashiqui 2',
        duration: 262
    };
    const legacyNorm = api.normalizeSong(legacyPayload);
    assert.equal(legacyNorm.artistId, '459320');
    assert.equal(legacyNorm.albumId, 'alb_999');
    assert.equal(legacyNorm.album, 'Aashiqui 2');
});

test('Requirement 4: normalizeSongShape preserves artistId, albumId, and album across shapes', () => {
    const normalizeSongShape = loadNormalizeSongShapeFromState();

    const s1 = normalizeSongShape({
        id: 's1',
        name: 'Kesariya',
        artist: 'Arijit Singh',
        artistId: '459320',
        albumId: '34567890',
        album: 'Brahmastra',
        duration: 268
    });
    assert.equal(s1.artistId, '459320');
    assert.equal(s1.albumId, '34567890');
    assert.equal(s1.album, 'Brahmastra');

    const s2 = normalizeSongShape({
        track_id: 's2',
        track_name: 'Channa Mereya',
        artist_name: 'Arijit Singh',
        artist_id: '459320',
        album_id: 'alb_ae_dil',
        album_name: 'Ae Dil Hai Mushkil'
    });
    assert.equal(s2.artistId, '459320');
    assert.equal(s2.albumId, 'alb_ae_dil');
    assert.equal(s2.album, 'Ae Dil Hai Mushkil');

    const s3 = normalizeSongShape({
        id: 's3',
        name: 'Nested Album Song',
        artists: { primary: [{ id: 'art_77', name: 'Shreya Ghoshal' }] },
        album: { id: 'alb_77', name: 'Devdas' }
    });
    assert.equal(s3.artistId, 'art_77');
    assert.equal(s3.albumId, 'alb_77');
    assert.equal(s3.album, 'Devdas');
});

test('Requirement 1: dtunesRouter.parseHash parses all supported hash routes and ignores auth hashes', () => {
    const { router } = createRouterHarness();
    const parse = (h) => {
        const res = router.parseHash(h);
        return res ? { ...res } : res;
    };

    assert.deepEqual(parse(''), { hash: '#/home', view: 'home' });
    assert.deepEqual(parse('#/home'), { hash: '#/home', view: 'home' });
    assert.deepEqual(parse('#library'), { hash: '#/library', view: 'library' });
    assert.deepEqual(parse('#/library'), { hash: '#/library', view: 'library' });
    assert.deepEqual(parse('#/search'), { hash: '#/search', view: 'search' });
    assert.deepEqual(parse('#/artist/459320'), { hash: '#/artist/459320', view: 'artist', id: '459320' });
    assert.deepEqual(parse('#/album/34567890'), { hash: '#/album/34567890', view: 'album', id: '34567890' });
    assert.deepEqual(parse('#/playlist/Liked%20Songs'), { hash: '#/playlist/Liked%20Songs', view: 'playlist', name: 'Liked Songs' });
    assert.deepEqual(parse('#/track/trk_101'), { hash: '#/track/trk_101', view: 'track', id: 'trk_101' });

    // Must ignore auth session/token hashes
    assert.equal(parse('#dverse_session=abc123'), null);
    assert.equal(parse('#access_token=xyz&refresh_token=123'), null);
});

test('Requirements 2 & 3: Bounded history stack supports Back, Forward, truncation, and nav button states', () => {
    const { router, calls, navButtons, mockWindow } = createRouterHarness();
    router.init();

    assert.equal(router.canGoBack(), false);
    assert.equal(router.canGoForward(), false);
    assert.equal(navButtons['nav-back-btn'].disabled, true);
    assert.equal(navButtons['nav-forward-btn'].disabled, true);

    // Home -> Search -> Artist -> Album
    router.record('#/search', { view: 'search' });
    router.record('#/artist/459320', { view: 'artist', id: '459320', name: 'Arijit Singh' });
    router.record('#/album/34567890', { view: 'album', id: '34567890' });

    assert.equal(router.stack.length, 4);
    assert.equal(router.index, 3);
    assert.equal(mockWindow.location.hash, '#/album/34567890');
    assert.equal(navButtons['nav-back-btn'].disabled, false);
    assert.equal(navButtons['nav-forward-btn'].disabled, true);

    // Back -> Artist
    router.back();
    assert.equal(router.index, 2);
    assert.equal(mockWindow.location.hash, '#/artist/459320');
    assert.equal(calls[calls.length - 1].fn, 'openArtist');
    assert.equal(calls[calls.length - 1].id, '459320');
    assert.equal(navButtons['nav-forward-btn'].disabled, false);

    // Back -> Search (not Home!)
    router.back();
    assert.equal(router.index, 1);
    assert.equal(mockWindow.location.hash, '#/search');
    assert.equal(calls[calls.length - 1].fn, 'switchView');
    assert.equal(calls[calls.length - 1].view, 'search');

    // Forward -> Artist
    router.forward();
    assert.equal(router.index, 2);
    assert.equal(mockWindow.location.hash, '#/artist/459320');
    assert.equal(calls[calls.length - 1].fn, 'openArtist');

    // Navigating to a new route truncates forward stack
    router.record('#/playlist/Liked%20Songs', { view: 'playlist', name: 'Liked Songs' });
    assert.equal(router.stack.length, 4);
    assert.equal(router.canGoForward(), false);
    assert.equal(navButtons['nav-forward-btn'].disabled, true);

    // Bounded history cap (50 max)
    for (let i = 0; i < 60; i++) {
        router.record(`#/album/alb_${i}`, { view: 'album', id: `alb_${i}` });
    }
    assert.equal(router.stack.length, 50);
    assert.equal(router.index, 49);
});

test('Requirements 5, 6, 7, 8: Static HTML, JS, and CSS contracts for navigation, artist cards, player link, and share controls', () => {
    const html = readRepoFile('index.html');
    const uiJs = readRepoFile('src/js/ui.js');
    const cmJs = readRepoFile('src/js/context-menu.js');
    const mainJs = readRepoFile('src/js/main.js');
    const css = readRepoFile('src/css/styles.css');

    // Desktop Back & Forward buttons in #search-shell
    assert.ok(html.includes('id="nav-back-btn"'), 'index.html must include desktop Back button #nav-back-btn');
    assert.ok(html.includes('id="nav-forward-btn"'), 'index.html must include desktop Forward button #nav-forward-btn');
    assert.ok(html.includes('onclick="ui.goBack()"'), '#nav-back-btn must call ui.goBack()');
    assert.ok(html.includes('onclick="ui.goForward()"'), '#nav-forward-btn must call ui.goForward()');

    // Unified detail Back & Share buttons
    assert.ok(html.includes("onclick=\"ui.goBack('library')\""), 'Playlist back button must call ui.goBack("library")');
    assert.ok(html.includes("onclick=\"ui.goBack('home')\""), 'Album and Artist back buttons must call ui.goBack("home")');
    assert.ok(html.includes('id="artist-back-btn"'), 'Artist view must include a back button #artist-back-btn');
    assert.ok(html.includes('id="playlist-share-btn"'), 'Playlist header must include Share button');
    assert.ok(html.includes('id="album-share-btn"'), 'Album header must include Share button');
    assert.ok(html.includes('id="artist-share-btn"'), 'Artist header must include Share button');

    // Clickable #p-artist in player bar
    assert.ok(html.includes('id="p-artist"') && html.includes('onclick="ui.openCurrentArtist(event)"'), '#p-artist must call ui.openCurrentArtist(event)');

    // Context menu items
    assert.ok(html.includes('id="cm-go-artist"'), '#cm-song-options must include Go to Artist');
    assert.ok(html.includes('id="cm-go-album"'), '#cm-song-options must include Go to Album');
    assert.ok(html.includes('id="cm-copy-link"'), '#cm-song-options must include Copy Link');
    assert.ok(cmJs.includes("getElementById('cm-go-artist')"), 'context-menu.js must wire #cm-go-artist');
    assert.ok(cmJs.includes("getElementById('cm-go-album')"), 'context-menu.js must wire #cm-go-album');
    assert.ok(cmJs.includes("getElementById('cm-copy-link')"), 'context-menu.js must wire #cm-copy-link');

    // Artist cards route to openArtist with dedicated play button
    assert.ok(uiJs.includes("onclick=\"ui.openArtist('${id}', '${jsName}')\""), 'createArtistCard must route clicks to ui.openArtist');
    assert.ok(uiJs.includes("class=\"artist-card-play-btn\" onclick=\"event.stopPropagation(); playContext('artist'"), 'Artist cards must include dedicated playContext button');

    // popstate closes overlays before delegating to router
    const popstateIdx = mainJs.indexOf("window.addEventListener('popstate'");
    const lyricsCheckIdx = mainJs.indexOf("document.getElementById('lyrics-modal')", popstateIdx);
    const routerPopIdx = mainJs.indexOf('ui.router.handlePopState(event)', popstateIdx);
    assert.ok(popstateIdx !== -1 && lyricsCheckIdx > popstateIdx && routerPopIdx > lyricsCheckIdx, 'popstate must close overlays before restoring route history');

    // CSS styles for disabled nav buttons, artist play button, clickable p-artist
    assert.ok(css.includes('.top-nav-btn:disabled'), 'styles.css must style disabled top nav buttons');
    assert.ok(css.includes('.artist-card-play-btn'), 'styles.css must style artist card play button');
    assert.ok(css.includes('#p-artist.is-clickable'), 'styles.css must style clickable #p-artist');
});

test('Route a11y integration: titles, heading focus, boundary nav button focus safety, search focus preservation, and async entities', async () => {
    const { MockElement, createTestEnvironment } = require('./testHarness');
    const a11ySrc = readRepoFile('src/js/a11y-state.js');
    const utilsSrc = readRepoFile('src/js/utils.js');
    const uiSrc = readRepoFile('src/js/ui.js');
    const searchSrc = readRepoFile('src/js/search.js');

    const env = createTestEnvironment();
    const { document, window, localStorage, navigator, audio } = env;
    document.title = "D'Tunes";
    document.activeElement = document.body;

    const elements = new Map();
    const register = (el) => {
        if (el.id) elements.set(el.id, el);
        el.focus = () => {
            if (!el.disabled) document.activeElement = el;
        };
        return el;
    };

    const mainContainer = register(new MockElement('main', 'main-container'));
    mainContainer.setAttribute('tabindex', '-1');
    mainContainer.scrollTo = () => {};
    const routeAnnouncer = register(new MockElement('div', 'route-announcer'));
    routeAnnouncer.setAttribute('role', 'status');
    routeAnnouncer.setAttribute('aria-live', 'polite');

    // Simulate real browser behavior: disabling the currently focused button drops activeElement to document.body
    const makeNavButton = (id) => {
        const btn = register(new MockElement('button', id));
        let _disabled = true;
        Object.defineProperty(btn, 'disabled', {
            get() { return _disabled; },
            set(val) {
                _disabled = Boolean(val);
                if (_disabled && document.activeElement === btn) {
                    document.activeElement = document.body;
                }
            }
        });
        return btn;
    };
    const navBackBtn = makeNavButton('nav-back-btn');
    const navForwardBtn = makeNavButton('nav-forward-btn');
    const searchInput = register(new MockElement('input', 'search-input'));
    const searchDropdown = register(new MockElement('div', 'search-dropdown'));
    register(new MockElement('div', 'search-history-section'));
    register(new MockElement('div', 'search-content'));
    register(new MockElement('div', 'search-loading'));
    register(new MockElement('div', 'search-top-result'));
    register(new MockElement('div', 'search-songs-list'));
    register(new MockElement('div', 'search-albums-grid'));
    register(new MockElement('div', 'search-artists-grid'));

    const viewSpecs = [
        { view: 'home', headingText: "D'Tunes Home", srOnly: true },
        { view: 'library', headingText: 'Your Library' },
        { view: 'search', headingId: 'search-title', headingText: 'Search' },
        { view: 'playlist', headingId: 'playlist-view-title', headingText: 'Name' },
        { view: 'album', headingId: 'album-view-title', headingText: 'Album Name' },
        { view: 'artist', headingId: 'artist-view-name', headingText: 'Artist Name' },
        { view: 'stats', headingText: 'Listening Stats' },
        { view: 'settings', headingText: 'Settings' },
        { view: 'reviews', headingText: 'Community Reviews & Feedback' }
    ];
    const viewHeadings = {};
    for (const spec of viewSpecs) {
        const viewEl = register(new MockElement('div', `view-${spec.view}`));
        if (spec.view !== 'home') viewEl.classList.add('hidden');
        const h1 = register(new MockElement('h1', spec.headingId || ''));
        h1.setAttribute('tabindex', '-1');
        if (spec.srOnly) h1.setAttribute('class', 'sr-only');
        h1.textContent = spec.headingText;
        viewEl.appendChild(h1);
        viewHeadings[spec.view] = h1;
    }

    const origGetById = document.getElementById.bind(document);
    document.getElementById = (id) => elements.get(id) || origGetById(id);

    const historyStack = [{ state: null, url: '/' }];
    let historyCursor = 0;
    window.location = { hash: '', pathname: '/', search: '', href: 'https://tunes.d-verse.in/' };
    window.isAuthorizedDev = () => true;
    window.history = {
        pushState(st, _title, url) {
            historyStack.splice(historyCursor + 1);
            historyStack.push({ state: st, url });
            historyCursor = historyStack.length - 1;
            window.location.hash = String(url).includes('#') ? `#${String(url).split('#')[1]}` : '';
        },
        replaceState(st, _title, url) {
            historyStack[historyCursor] = { state: st, url };
            if (typeof url === 'string' && url.includes('#')) {
                window.location.hash = `#${url.split('#')[1]}`;
            }
        },
        back() {
            if (historyCursor > 0) {
                historyCursor -= 1;
                const entry = historyStack[historyCursor];
                window.location.hash = entry.url.includes('#') ? `#${entry.url.split('#')[1]}` : '';
                context.window.dtunesRouter.handlePopState({ state: entry.state });
            }
        },
        forward() {
            if (historyCursor < historyStack.length - 1) {
                historyCursor += 1;
                const entry = historyStack[historyCursor];
                window.location.hash = entry.url.includes('#') ? `#${entry.url.split('#')[1]}` : '';
                context.window.dtunesRouter.handlePopState({ state: entry.state });
            }
        }
    };

    const state = {
        likedIds: [],
        likedArtists: [],
        playlists: { 'Road Trip': [{ id: 's1', name: 'Safar', artist: 'Arijit Singh', duration: 210 }] },
        queue: [],
        userQueue: [],
        playHistory: [],
        searchHistory: [],
        idx: 0
    };

    const songMap = new Map();
    const context = vm.createContext({
        window,
        document,
        localStorage,
        navigator,
        audio,
        state,
        FALLBACK_ART: 'DTunes.svg',
        deviceMode: { isMobileUI: () => false },
        statsView: { render: () => {} },
        reviewsManager: { render: () => {} },
        updateMarquees: () => {},
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        primeNextTrack: () => {},
        persist: { save: () => {} },
        songStore: {
            songs: songMap,
            add: (s) => { songMap.set(s.id, s); return s.id; },
            get: (id) => songMap.get(id)
        },
        player: {
            playDirect: (s) => { state.currentTrack = s; },
            playFromList: () => {}
        },
        jiosaavnAPI: {
            fetchWithRetry: async (url) => {
                if (url.includes('/api/catalog/albums')) {
                    return {
                        data: {
                            name: 'Brahmastra OST',
                            artist: 'Pritam',
                            year: '2022',
                            songs: []
                        }
                    };
                }
                if (url.includes('/api/catalog/artists')) {
                    return {
                        data: {
                            id: '459320',
                            name: 'Arijit Singh',
                            fanCount: '1000000',
                            topSongs: [],
                            topAlbums: []
                        }
                    };
                }
                return { data: {} };
            },
            normalizeSong: (s) => s,
            getSong: async (id) => ({ id, name: 'Kesariya', artist: 'Arijit Singh', duration: 268 }),
            searchAll: async () => ({
                top: { id: 's99', name: 'Kesariya', artist: 'Arijit Singh', type: 'song', img: 'DTunes.svg' },
                songs: [],
                albums: [],
                artists: []
            })
        },
        setTimeout: () => 0,
        clearTimeout: () => {},
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        console,
        Number,
        Math,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        Date,
        JSON,
        URL,
        encodeURIComponent,
        decodeURIComponent
    });

    vm.runInContext(a11ySrc, context, { filename: 'src/js/a11y-state.js' });
    vm.runInContext(utilsSrc, context, { filename: 'src/js/utils.js' });
    vm.runInContext(uiSrc, context, { filename: 'src/js/ui.js' });
    vm.runInContext(searchSrc, context, { filename: 'src/js/search.js' });
    vm.runInContext('window.ui = ui; window.searchManager = searchManager;', context);

    const ui = context.window.ui;
    const router = context.window.dtunesRouter;
    const searchManager = context.window.searchManager;
    ui.renderLibrary = () => {};
    ui.isOfflineUnavailable = () => false;

    // 1. Initial hydration updates document.title without stealing focus
    document.activeElement = searchInput;
    router.init();
    assert.equal(document.title, "Home - D'Tunes");
    assert.equal(document.activeElement, searchInput);

    // 2. Primary views update document.title and move focus to view <h1>
    ui.switchView('library');
    assert.equal(document.title, "Your Library - D'Tunes");
    assert.equal(document.activeElement, viewHeadings.library);

    ui.switchView('settings');
    assert.equal(document.title, "Settings - D'Tunes");
    assert.equal(document.activeElement, viewHeadings.settings);

    // 3. Boundary Back & Forward button focus safety: focus must move to <h1> instead of dropping to BODY
    ui.goBack(); // settings -> library
    assert.equal(document.title, "Your Library - D'Tunes");
    assert.equal(document.activeElement, viewHeadings.library);
    assert.equal(navBackBtn.disabled, false);

    // Focus #nav-back-btn and press Back at boundary (library -> home, where back button disables!)
    navBackBtn.focus();
    assert.equal(document.activeElement, navBackBtn);
    ui.goBack();
    assert.equal(navBackBtn.disabled, true);
    assert.equal(document.title, "Home - D'Tunes");
    assert.equal(document.activeElement, viewHeadings.home, 'Disabling #nav-back-btn at boundary must not drop focus to BODY');
    assert.notEqual(document.activeElement, document.body);

    // Move forward to boundary (home -> library -> settings, where forward button disables!)
    ui.goForward(); // -> library
    navForwardBtn.focus();
    assert.equal(document.activeElement, navForwardBtn);
    ui.goForward(); // -> settings (boundary)
    assert.equal(navForwardBtn.disabled, true);
    assert.equal(document.title, "Settings - D'Tunes");
    assert.equal(document.activeElement, viewHeadings.settings, 'Disabling #nav-forward-btn at boundary must not drop focus to BODY');
    assert.notEqual(document.activeElement, document.body);

    // 4. Typing in #search-input preserves focus while updating document.title and live announcement
    searchInput.focus();
    searchInput.value = 'Kesariya';
    await searchManager.performFullSearch('Kesariya');
    assert.equal(document.title, 'Results for "Kesariya" - D\'Tunes');
    assert.equal(document.activeElement, searchInput, 'Focus must remain in #search-input during search view activation and result load');
    assert.equal(routeAnnouncer.textContent, 'Search results loaded for Kesariya');

    // 5. Async entity routes update title and polite status without leaving placeholder titles
    await ui.openAlbum('34567890');
    assert.equal(document.title, "Brahmastra OST - D'Tunes");
    assert.equal(document.activeElement, viewHeadings.album);
    assert.equal(routeAnnouncer.textContent, 'Loaded album Brahmastra OST');

    await ui.openArtist('459320', 'Artist');
    assert.equal(document.title, "Arijit Singh - D'Tunes");
    assert.equal(document.activeElement, viewHeadings.artist);
    assert.equal(routeAnnouncer.textContent, 'Loaded artist Arijit Singh');

    await ui.openPlaylist('Road Trip');
    assert.equal(document.title, "Road Trip - D'Tunes");
    assert.equal(document.activeElement, viewHeadings.playlist);
    assert.equal(routeAnnouncer.textContent, 'Loaded playlist Road Trip');

    await ui.openTrack('trk_101');
    assert.equal(document.title, "Kesariya - D'Tunes");
    assert.equal(routeAnnouncer.textContent, 'Playing Kesariya by Arijit Singh');
});
