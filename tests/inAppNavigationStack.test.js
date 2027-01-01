const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMockClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach((c) => set.add(c)),
        remove: (...cls) => cls.forEach((c) => set.delete(c)),
        toggle: (cls, force) => {
            if (force === undefined) {
                if (set.has(cls)) { set.delete(cls); return false; }
                set.add(cls); return true;
            }
            if (force) { set.add(cls); return true; }
            set.delete(cls); return false;
        },
        contains: (cls) => set.has(cls),
    };
}

function createMockEl(id, initialClasses = []) {
    return {
        id,
        value: '',
        innerHTML: '',
        textContent: '',
        classList: createMockClassList(initialClasses),
        style: { setProperty: () => {} },
        dataset: {},
        focus: () => {},
        blur: () => {},
        setSelectionRange: () => {},
        scrollTo: () => {},
        hasAttribute: () => false,
        setAttribute: () => {},
    };
}

function buildNavRuntime({ initialPath = '/', isMobile = false } = {}) {
    const uiSrc = read('src/js/ui.js');

    const views = ['home', 'search', 'playlist', 'library', 'settings', 'stats', 'album', 'artist', 'song', 'reviews'];
    const byId = {};
    for (const v of views) {
        byId[`view-${v}`] = createMockEl(`view-${v}`, v === 'home' ? [] : ['hidden']);
    }
    byId['main-container'] = createMockEl('main-container');
    byId['search-input'] = createMockEl('search-input');
    byId['search-dropdown'] = createMockEl('search-dropdown');
    byId['search-results'] = createMockEl('search-results');
    byId['search-history-section'] = createMockEl('search-history-section', ['hidden']);
    byId['search-content'] = createMockEl('search-content', ['hidden']);
    byId['search-loading'] = createMockEl('search-loading', ['hidden']);
    byId['search-title'] = createMockEl('search-title');
    byId['home-view-heading'] = createMockEl('home-view-heading');
    byId['library-view-title'] = createMockEl('library-view-title');
    byId['playlist-view-title'] = createMockEl('playlist-view-title');
    byId['album-view-title'] = createMockEl('album-view-title');
    byId['artist-view-name'] = createMockEl('artist-view-name');
    byId['song-view-title'] = createMockEl('song-view-title');

    const pushedPaths = [];
    const replacedPaths = [];
    let historyBackCalls = 0;

    const locationObj = {
        protocol: 'https:',
        pathname: initialPath,
        search: '',
        hash: '',
    };

    const historyObj = {
        length: 5,
        pushState: (_state, _title, url) => {
            pushedPaths.push(String(url));
            locationObj.pathname = String(url);
        },
        replaceState: (_state, _title, url) => {
            replacedPaths.push(String(url));
            locationObj.pathname = String(url);
        },
        back: () => {
            historyBackCalls += 1;
        },
    };

    const bodyEl = createMockEl('body');
    const docEl = createMockEl('html');

    const stateObj = {
        mobileSearchOriginView: null,
    };

    const openedCalls = [];

    // Extract getCurrentView, syncRoutePath, goHome, _navHistory..switchView, openMobileSearch, closeMobileSearch
    const getCurSlice = uiSrc.slice(uiSrc.indexOf('getCurrentView: () => {'), uiSrc.indexOf('setMobileNavActive:')).trim().replace(/,\s*$/, '');
    const syncRouteSlice = uiSrc.slice(uiSrc.indexOf('syncRoutePath: (pathname, options = {}) => {'), uiSrc.indexOf('_viewA11yRegistry:')).trim().replace(/,\s*$/, '');
    const navAndSwitchSlice = uiSrc.slice(uiSrc.indexOf('_navHistory: [],'), uiSrc.indexOf('scrollToLibrary: () => {')).trim().replace(/,\s*$/, '');
    const mobileSearchSlice = uiSrc.slice(uiSrc.indexOf('openMobileSearch: () => {'), uiSrc.indexOf('playFromQuickSearch:')).trim().replace(/,\s*$/, '');

    const sandbox = {
        console,
        state: stateObj,
        lastFullSearch: '',
        deviceMode: { isMobileUI: () => isMobile },
        searchManager: { renderSearchHistory: () => {} },
        statsView: { render: () => {} },
        homeView: { init: () => {} },
        updateMarquees: () => {},
        requestAnimationFrame: () => 1,
        setTimeout: () => 1,
        window: {
            location: locationObj,
            history: historyObj,
            scrollTo: () => {},
        },
        document: {
            body: bodyEl,
            documentElement: docEl,
            activeElement: null,
            title: "D'Tunes - Music",
            getElementById: (id) => byId[id] || null,
            querySelectorAll: () => [],
        },
    };

    const harnessCode = `
        const ui = {
            setMobileNavActive: () => {},
            updateMobileSearchPosition: () => {},
            renderLibrary: () => {},
            applyViewA11y: () => {},
            ${getCurSlice},
            ${syncRouteSlice},
            ${navAndSwitchSlice},
            ${mobileSearchSlice},
        };
        globalThis.__ui = ui;
    `;
    vm.runInNewContext(harnessCode, sandbox, { filename: 'ui-nav-harness.js' });
    const ui = sandbox.__ui;

    // Attach detail view openers matching ui.js semantics
    ui.openPlaylist = (name, options = {}) => {
        ui._recordNavEntry({ view: 'playlist', playlistName: name }, options);
        ui.switchView('playlist', { ...options, deferNavRecord: true });
        if (!options.skipHistory && /^\/(?:playlist|mix|song|album|artist)\//i.test(locationObj.pathname)) {
            ui.syncRoutePath('/', options);
        }
        openedCalls.push({ fn: 'openPlaylist', name, options });
    };
    ui.openGeneratedPlaylist = (title, songs, coverHtml = null, options = {}) => {
        ui._recordNavEntry({
            view: 'playlist',
            generatedTitle: title,
            generatedSongs: Array.isArray(songs) ? [...songs] : [],
            generatedCoverHtml: coverHtml,
            generatedOptions: options,
        }, options);
        ui.switchView('playlist', { ...options, deferNavRecord: true });
        if (!options.skipHistory && /^\/(?:playlist|mix|song|album|artist)\//i.test(locationObj.pathname)) {
            ui.syncRoutePath('/', options);
        }
        openedCalls.push({ fn: 'openGeneratedPlaylist', title, options });
    };
    ui.openAlbum = (albumId, options = {}) => {
        ui._recordNavEntry({ view: 'album', albumId: String(albumId) }, options);
        ui.switchView('album', { ...options, skipHistory: true, deferNavRecord: true });
        ui.syncRoutePath(`/album/${encodeURIComponent(albumId)}`, options);
        openedCalls.push({ fn: 'openAlbum', albumId, options });
    };
    ui.openArtist = (artistId, fallbackName = 'Artist', options = {}) => {
        ui._recordNavEntry({ view: 'artist', artistId: String(artistId), artistName: fallbackName }, options);
        ui.switchView('artist', { ...options, skipHistory: true, deferNavRecord: true });
        if (artistId) ui.syncRoutePath(`/artist/${encodeURIComponent(artistId)}`, options);
        openedCalls.push({ fn: 'openArtist', artistId, fallbackName, options });
    };
    ui.openSharedSong = (songId, options = {}) => {
        ui._recordNavEntry({ view: 'song', songId: String(songId) }, options);
        ui.switchView('song', { ...options, skipHistory: true, deferNavRecord: true });
        ui.syncRoutePath(`/song/${encodeURIComponent(songId)}`, options);
        openedCalls.push({ fn: 'openSharedSong', songId, options });
    };

    return {
        ui,
        state: stateObj,
        location: locationObj,
        body: bodyEl,
        pushedPaths,
        replacedPaths,
        openedCalls,
        getHistoryBackCalls: () => historyBackCalls,
    };
}

test('Mobile search records active non-search view in state.mobileSearchOriginView and Cancel restores it', () => {
    const rt = buildNavRuntime({ isMobile: true });

    // 1. Home -> Mobile Search -> Cancel -> restores Home & clears mobileSearchOriginView
    assert.equal(rt.ui.getCurrentView(), 'home');
    rt.ui.openMobileSearch();
    assert.equal(rt.state.mobileSearchOriginView, 'home');
    assert.equal(rt.ui.getCurrentView(), 'search');
    assert.equal(rt.body.classList.contains('mobile-search-open'), true);

    // Calling openMobileSearch again while already on search must NOT overwrite origin
    rt.ui.openMobileSearch();
    assert.equal(rt.state.mobileSearchOriginView, 'home');

    rt.ui.closeMobileSearch({ clearQuickState: true, restoreOrigin: true });
    assert.equal(rt.ui.getCurrentView(), 'home');
    assert.equal(rt.state.mobileSearchOriginView, null);
    assert.equal(rt.body.classList.contains('mobile-search-open'), false);

    // 2. Library -> Mobile Search -> Cancel -> restores Library & clears mobileSearchOriginView
    rt.ui.switchView('library');
    assert.equal(rt.ui.getCurrentView(), 'library');
    rt.ui.openMobileSearch();
    assert.equal(rt.state.mobileSearchOriginView, 'library');
    assert.equal(rt.ui.getCurrentView(), 'search');

    rt.ui.closeMobileSearch({ clearQuickState: true, restoreOrigin: true });
    assert.equal(rt.ui.getCurrentView(), 'library');
    assert.equal(rt.state.mobileSearchOriginView, null);
    // Ensure 'search' was not pushed onto _navHistory when cancelling
    assert.ok(!rt.ui._navHistory.some((e) => e.view === 'search'), 'Cancelling mobile search should not pollute _navHistory with search');
});

test('Generated playlist opened from Home returns to Home (not Library) on Back', () => {
    const rt = buildNavRuntime();
    rt.ui.openGeneratedPlaylist('Daily Mix 1', [{ id: 's1', name: 'Song 1' }]);
    assert.equal(rt.ui.getCurrentView(), 'playlist');

    rt.ui.goBack();
    assert.equal(rt.ui.getCurrentView(), 'home');
    assert.equal(rt.getHistoryBackCalls(), 0);
});

test('Nested drill-down Search -> Album -> Artist -> Back -> Back restores Album then Search and normalizes URL to /', () => {
    const rt = buildNavRuntime();

    rt.ui.switchView('search');
    rt.ui.openAlbum('alb-42');
    assert.equal(rt.location.pathname, '/album/alb-42');

    rt.ui.openArtist('art-99', 'Daft Punk');
    assert.equal(rt.location.pathname, '/artist/art-99');

    // First Back: Artist -> Album
    rt.ui.goBack();
    assert.equal(rt.ui.getCurrentView(), 'album');
    assert.equal(rt.location.pathname, '/album/alb-42');

    // Second Back: Album -> Search and URL normalized to /
    rt.ui.goBack();
    assert.equal(rt.ui.getCurrentView(), 'search');
    assert.equal(rt.location.pathname, '/');
    assert.equal(rt.getHistoryBackCalls(), 0);
});

test('Deep-link entry to /album/:id or /song/:id keeps stack empty and Back lands on Home without calling window.history.back()', () => {
    const rtAlbum = buildNavRuntime({ initialPath: '/album/deep-123' });
    // Simulate navigateByPathname initial boot options
    rtAlbum.ui.openAlbum('deep-123', { skipHistory: true, skipNavHistory: true });
    assert.equal(rtAlbum.ui.getCurrentView(), 'album');
    assert.equal(rtAlbum.ui._navHistory.length, 0, 'Direct deep-link boot should leave _navHistory empty');

    rtAlbum.ui.goBack();
    assert.equal(rtAlbum.ui.getCurrentView(), 'home', 'Back from deep-linked album should land on Home');
    assert.equal(rtAlbum.location.pathname, '/', 'Back to Home should normalize URL path to /');
    assert.equal(rtAlbum.getHistoryBackCalls(), 0, 'Must never call raw window.history.back()');

    const rtSong = buildNavRuntime({ initialPath: '/song/track-777' });
    rtSong.ui.openSharedSong('track-777', { skipHistory: true, skipNavHistory: true });
    assert.equal(rtSong.ui.getCurrentView(), 'song');
    assert.equal(rtSong.ui._navHistory.length, 0);

    rtSong.ui.goBack();
    assert.equal(rtSong.ui.getCurrentView(), 'home', 'Back from deep-linked song should land on Home');
    assert.equal(rtSong.location.pathname, '/', 'Back to Home should normalize URL path to /');
    assert.equal(rtSong.getHistoryBackCalls(), 0, 'Must never call raw window.history.back()');
});

test('In-app navigation stack caps at 50 entries and deduplicates consecutive identical views', () => {
    const rt = buildNavRuntime();

    // Consecutive duplicates should not push multiple entries
    rt.ui.switchView('library');
    rt.ui.switchView('library');
    rt.ui.switchView('library');
    assert.equal(rt.ui._navHistory.length, 1);
    assert.equal(rt.ui._navHistory[0].view, 'home');

    // Exceeding 50 transitions caps stack at 50
    for (let i = 0; i < 65; i += 1) {
        rt.ui.openAlbum(`alb-${i}`);
    }
    assert.equal(rt.ui._navHistory.length, 50, 'Navigation history stack must be capped at 50 entries');
});

test('csp-handlers history-back-or-home never calls raw window.history.back() and main.js preserves deep-link & popstate guardrails', () => {
    const cspSrc = read('src/js/csp-handlers.js');
    const backCaseStart = cspSrc.indexOf("case 'history-back-or-home':");
    const backCaseEnd = cspSrc.indexOf("case 'ui.goBack':", backCaseStart);
    assert.ok(backCaseStart > 0 && backCaseEnd > backCaseStart);
    const backCaseBlock = cspSrc.slice(backCaseStart, backCaseEnd);
    assert.ok(!backCaseBlock.includes('window.history.back'), 'history-back-or-home must not call raw window.history.back()');
    assert.ok(backCaseBlock.includes('ui.goBack()'), 'history-back-or-home must delegate to ui.goBack()');

    const mainSrc = read('src/js/main.js');
    assert.ok(mainSrc.includes('if (dismissOpenOverlayOnPopstate()) return;'), 'popstate overlay dismissal guardrail must remain intact');
    assert.ok(mainSrc.includes('skipNavHistory: true'), 'navigateByPathname must pass skipNavHistory: true for deep-link/popstate loads');
});
