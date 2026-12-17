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
    assert.ok(uiJs.includes('data-action="open-artist" data-artist-id="${safeId}" data-artist-name="${safeName}"'), 'createArtistCard must route clicks to ui.openArtist');
    assert.ok(uiJs.includes('class="artist-card-play-btn" data-action="play-context" data-context-type="artist"'), 'Artist cards must include dedicated playContext button');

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
