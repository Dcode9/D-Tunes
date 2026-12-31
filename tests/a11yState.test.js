const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const a11yState = require('../src/js/a11y-state.js');

function createMockElement(tagName = 'DIV', opts = {}) {
    const attrs = { ...(opts.attrs || {}) };
    const classes = new Set(opts.classes || []);
    const focusCalls = [];
    const el = {
        tagName: tagName.toUpperCase(),
        id: opts.id || '',
        textContent: opts.textContent || '',
        innerHTML: '',
        value: opts.value || '',
        style: { setProperty() {} },
        children: opts.children || [],
        focusCalls,
        classList: {
            add: (...names) => names.forEach((n) => classes.add(n)),
            remove: (...names) => names.forEach((n) => classes.delete(n)),
            toggle: (name, force) => {
                if (force === undefined) {
                    if (classes.has(name)) classes.delete(name);
                    else classes.add(name);
                } else if (force) {
                    classes.add(name);
                } else {
                    classes.delete(name);
                }
            },
            contains: (name) => classes.has(name)
        },
        getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
        setAttribute: (name, value) => { attrs[name] = String(value); },
        scrollTo: () => {},
        addEventListener: () => {},
        querySelector: (selector) => {
            if (selector === 'h1[tabindex="-1"]') {
                return el.children.find((c) => c.tagName === 'H1' && c.getAttribute('tabindex') === '-1') || null;
            }
            if (selector === 'h1') {
                return el.children.find((c) => c.tagName === 'H1') || null;
            }
            return null;
        },
        querySelectorAll: (selector) => {
            if (selector === 'h1') {
                return el.children.filter((c) => c.tagName === 'H1');
            }
            return [];
        },
        focus: (arg) => {
            focusCalls.push(arg);
            if (opts.throwOnFocusOptions && arg && typeof arg === 'object') {
                throw new Error('preventScroll unsupported');
            }
            if (opts.doc) {
                opts.doc.activeElement = el;
            }
        }
    };
    return el;
}

test('formatRouteTitle formats route titles without duplicate app suffixes', () => {
    assert.equal(a11yState.formatRouteTitle('Settings'), "Settings - D'Tunes");
    assert.equal(a11yState.formatRouteTitle('  Your   Library  '), "Your Library - D'Tunes");
    assert.equal(a11yState.formatRouteTitle(''), "D'Tunes");
    assert.equal(a11yState.formatRouteTitle("D'Tunes"), "D'Tunes");
    assert.equal(a11yState.formatRouteTitle("Settings - D'Tunes"), "Settings - D'Tunes");
});

test('announceRoute writes to #route-announcer and deduplicates repeated messages unless forced', () => {
    const announcer = createMockElement('DIV', { id: 'route-announcer' });
    const doc = { getElementById: (id) => (id === 'route-announcer' ? announcer : null) };

    assert.equal(a11yState.announceRoute('  Settings  ', { doc }), 'Settings');
    assert.equal(announcer.textContent, 'Settings');

    assert.equal(a11yState.announceRoute('Settings', { doc }), '');
    assert.equal(a11yState.announceRoute('Settings', { doc, force: true }), 'Settings');
    assert.equal(a11yState.announceRoute('   ', { doc }), '');
});

test('syncRouteA11y focuses visible h1 without duplicate live announcement', () => {
    const doc = { title: '', activeElement: null };
    const heading = createMockElement('H1', { attrs: { tabindex: '-1' }, doc });
    const viewEl = createMockElement('DIV', { id: 'view-settings', children: [heading] });
    const announcer = createMockElement('DIV', { id: 'route-announcer' });
    const main = createMockElement('MAIN', { id: 'main-container', doc });
    doc.getElementById = (id) => ({
        'view-settings': viewEl,
        'route-announcer': announcer,
        'main-container': main
    }[id] || null);

    const res = a11yState.syncRouteA11y({ doc, title: 'Settings', viewId: 'view-settings' });
    assert.equal(doc.title, "Settings - D'Tunes");
    assert.equal(res.focusedElement, heading);
    assert.equal(doc.activeElement, heading);
    assert.deepEqual(heading.focusCalls, [{ preventScroll: true }]);
    assert.equal(res.announced, false);
    assert.equal(announcer.textContent, '');
});

test('syncRouteA11y focuses sr-only h1 and announces politely in auto mode', () => {
    const doc = { title: '', activeElement: null };
    const srHeading = createMockElement('H1', { attrs: { tabindex: '-1' }, classes: ['sr-only'], doc });
    const viewEl = createMockElement('DIV', { id: 'view-home', children: [srHeading] });
    const announcer = createMockElement('DIV', { id: 'route-announcer' });
    doc.getElementById = (id) => ({
        'view-home': viewEl,
        'route-announcer': announcer
    }[id] || null);

    const res = a11yState.syncRouteA11y({ doc, title: 'Home', viewId: 'view-home' });
    assert.equal(doc.title, "Home - D'Tunes");
    assert.equal(res.focusedElement, srHeading);
    assert.equal(res.announced, true);
    assert.equal(announcer.textContent, 'Home');
});

test('syncRouteA11y falls back to #main-container, supports preserveFocus, and falls back when preventScroll throws', () => {
    const doc = { title: '', activeElement: null };
    const main = createMockElement('MAIN', { id: 'main-container', doc, throwOnFocusOptions: true });
    const emptyView = createMockElement('DIV', { id: 'view-empty', children: [] });
    const announcer = createMockElement('DIV', { id: 'route-announcer' });
    doc.getElementById = (id) => ({
        'view-empty': emptyView,
        'main-container': main,
        'route-announcer': announcer
    }[id] || null);

    const res1 = a11yState.syncRouteA11y({ doc, title: 'Fallback', viewId: 'view-empty' });
    assert.equal(res1.focusedElement, main);
    assert.equal(main.focusCalls.length, 2);
    assert.equal(res1.announced, true);
    assert.equal(announcer.textContent, 'Fallback');

    const input = createMockElement('INPUT', { id: 'search-input', doc });
    doc.activeElement = input;
    const res2 = a11yState.syncRouteA11y({
        doc,
        title: 'Results for "jazz"',
        viewId: 'view-empty',
        preserveFocus: true,
        announcement: 'Search results loaded for jazz'
    });
    assert.equal(res2.focusedElement, null);
    assert.equal(doc.activeElement, input);
    assert.equal(doc.title, 'Results for "jazz" - D\'Tunes');
    assert.equal(announcer.textContent, 'Search results loaded for jazz');
});

test('index.html defines focusable h1[tabindex="-1"] for all 9 views and #route-announcer live region', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

    const requiredViews = [
        'view-home',
        'view-library',
        'view-search',
        'view-playlist',
        'view-album',
        'view-artist',
        'view-stats',
        'view-settings',
        'view-reviews'
    ];

    for (const viewId of requiredViews) {
        const startIdx = html.indexOf(`id="${viewId}"`);
        assert.ok(startIdx !== -1, `Expected #${viewId} in index.html`);
        const nextViewIdx = html.indexOf('<div id="view-', startIdx + 10);
        const endIdx = nextViewIdx !== -1 ? nextViewIdx : html.indexOf('</main>', startIdx);
        const slice = html.slice(startIdx, endIdx);
        assert.match(
            slice,
            /<h1\b[^>]*tabindex="-1"[^>]*>/i,
            `Expected #${viewId} to contain an <h1 tabindex="-1"> heading`
        );
    }

    assert.match(
        html,
        /<div\s+id="route-announcer"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"[^>]*><\/div>/i,
        'Expected #route-announcer polite status live region in index.html'
    );
});

function createRouteIntegrationContext() {
    const elements = new Map();
    const doc = {
        title: "D'Tunes",
        activeElement: null,
        body: createMockElement('BODY'),
        documentElement: createMockElement('HTML'),
        getElementById: (id) => {
            if (!elements.has(id)) {
                elements.set(id, createMockElement('DIV', { id, doc }));
            }
            return elements.get(id);
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {}
    };

    const viewSpecs = [
        ['view-home', 'D\'Tunes Home', ['sr-only']],
        ['view-library', 'Your Library', []],
        ['view-search', 'Search', []],
        ['view-playlist', 'Name', []],
        ['view-album', 'Album Name', []],
        ['view-artist', 'Artist Name', []],
        ['view-stats', 'Listening Stats', []],
        ['view-settings', 'Settings', []],
        ['view-reviews', 'Community Reviews & Feedback', []]
    ];

    for (const [viewId, text, classes] of viewSpecs) {
        const heading = createMockElement('H1', { attrs: { tabindex: '-1' }, classes, textContent: text, doc });
        const viewEl = createMockElement('DIV', {
            id: viewId,
            classes: viewId === 'view-home' ? [] : ['hidden'],
            children: [heading],
            doc
        });
        elements.set(viewId, viewEl);
    }
    elements.set('main-container', createMockElement('MAIN', { id: 'main-container', doc }));
    elements.set('route-announcer', createMockElement('DIV', { id: 'route-announcer', doc }));
    elements.set('search-input', createMockElement('INPUT', { id: 'search-input', doc }));
    elements.set('search-title', elements.get('view-search').children[0]);
    elements.set('playlist-view-title', elements.get('view-playlist').children[0]);
    elements.set('album-view-title', elements.get('view-album').children[0]);
    elements.set('artist-view-name', elements.get('view-artist').children[0]);

    const context = {
        window: null,
        document: doc,
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        navigator: { userAgent: '' },
        setTimeout,
        clearTimeout,
        console,
        FALLBACK_ART: 'DTunes.svg',
        JIOSAAVN_API: '/api/catalog',
        deviceMode: { isMobileUI: () => false },
        statsView: { render: () => {} },
        updateMarquees: () => {},
        songStore: { add: () => 'id-1' },
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? ''),
            sanitizeImageUrl: (u) => u || 'DTunes.svg'
        },
        state: {
            likedIds: [],
            likedArtists: [],
            playlists: { 'Road Trip': [{ id: 's1', name: 'Track 1', duration: 180 }] },
            playlistStyles: {},
            queue: [],
            userQueue: [],
            idx: 0
        },
        player: {
            playDirect: () => {},
            addAlbumNext: () => {},
            addAlbumToQueue: () => {},
            addPlaylistNext: () => {},
            addPlaylistToQueue: () => {}
        },
        jiosaavnAPI: {
            fetchWithRetry: async () => ({ data: {} }),
            normalizeSong: (s) => s,
            getSong: async () => null,
            searchAll: async () => ({ top: null, songs: [], albums: [], artists: [] })
        }
    };
    context.window = context;
    context.globalThis = context;
    vm.createContext(context);

    const a11ySrc = fs.readFileSync(path.join(__dirname, '..', 'src/js/a11y-state.js'), 'utf8');
    const uiSrc = fs.readFileSync(path.join(__dirname, '..', 'src/js/ui.js'), 'utf8');
    const searchSrc = fs.readFileSync(path.join(__dirname, '..', 'src/js/search.js'), 'utf8');
    vm.runInContext(a11ySrc, context, { filename: 'src/js/a11y-state.js' });
    vm.runInContext(`${uiSrc}\n;globalThis.ui = ui;`, context, { filename: 'src/js/ui.js' });
    vm.runInContext(`${searchSrc}\n;globalThis.searchManager = searchManager;`, context, { filename: 'src/js/search.js' });
    context.ui.renderLibrary = () => {};
    context.ui.setMobileNavActive = () => {};
    context.ui.createListRow = () => '<div>row</div>';
    context.ui.createPlayerListPill = () => '<div>pill</div>';
    context.ui.createCard = () => '<div>card</div>';
    context.ui.isOfflineUnavailable = () => false;
    context.ui.getPlaylistStyle = () => ({ bg: '', icon: '' });

    return { context, doc, elements };
}

test('ui.switchView updates document.title, transfers focus to active h1, and preserves #search-input focus', () => {
    const { context, doc, elements } = createRouteIntegrationContext();

    context.ui.switchView('settings');
    assert.equal(doc.title, "Settings - D'Tunes");
    assert.equal(doc.activeElement, elements.get('view-settings').children[0]);
    assert.equal(elements.get('route-announcer').textContent, '');

    context.ui.switchView('home');
    assert.equal(doc.title, "Home - D'Tunes");
    assert.equal(doc.activeElement, elements.get('view-home').children[0]);
    assert.equal(elements.get('route-announcer').textContent, 'Home');

    const searchInput = elements.get('search-input');
    doc.activeElement = searchInput;
    context.ui.switchView('search');
    assert.equal(doc.title, "Search - D'Tunes");
    assert.equal(doc.activeElement, searchInput);

    context.ui.openMobileSearch();
    assert.equal(doc.activeElement, searchInput);
});

test('async entity loaders update title, announce completion, and ignore stale responses', async () => {
    const { context, doc, elements } = createRouteIntegrationContext();

    let resolveFirstAlbum;
    let callCount = 0;
    context.jiosaavnAPI.fetchWithRetry = (url) => {
        if (url.includes('/albums?id=alb-1')) {
            callCount++;
            return new Promise((resolve) => {
                resolveFirstAlbum = () => resolve({
                    data: { name: 'Stale Album', artist: 'Old Artist', songs: [] }
                });
            });
        }
        if (url.includes('/albums?id=alb-2')) {
            return Promise.resolve({
                data: { name: 'Fresh Album', artist: 'New Artist', songs: [] }
            });
        }
        if (url.includes('/artists?id=art-1')) {
            return Promise.resolve({
                data: { name: 'A. R. Rahman', topSongs: [], topAlbums: [] }
            });
        }
        return Promise.resolve({ data: {} });
    };

    const p1 = context.ui.openAlbum('alb-1');
    assert.equal(doc.title, "Album - D'Tunes");
    assert.equal(callCount, 1);

    await context.ui.openAlbum('alb-2');
    assert.equal(doc.title, "Fresh Album - D'Tunes");
    assert.equal(elements.get('route-announcer').textContent, 'Album loaded: Fresh Album');

    resolveFirstAlbum();
    await p1;
    assert.equal(doc.title, "Fresh Album - D'Tunes");

    await context.ui.openArtist('art-1', 'Rahman');
    assert.equal(doc.title, "A. R. Rahman - D'Tunes");
    assert.equal(elements.get('route-announcer').textContent, 'Artist loaded: A. R. Rahman');

    await context.ui.openPlaylist('Road Trip');
    assert.equal(doc.title, "Road Trip - D'Tunes");
    assert.equal(elements.get('route-announcer').textContent, 'Road Trip, 1 track');

    context.ui.openGeneratedPlaylist('Night Drive Mix', [{ id: 's1', name: 'Track 1' }]);
    assert.equal(doc.title, "Night Drive Mix - D'Tunes");
});

test('searchManager.performFullSearch preserves #search-input focus and announces results', async () => {
    const { context, doc, elements } = createRouteIntegrationContext();
    const searchInput = elements.get('search-input');
    doc.activeElement = searchInput;

    context.jiosaavnAPI.searchAll = async () => ({
        top: { id: 't1', name: 'Midnight City', artist: 'M83', img: 'https://c.saavncdn.com/a.jpg' },
        songs: [{ id: 't1', name: 'Midnight City', artist: 'M83' }],
        albums: [],
        artists: []
    });

    await context.searchManager.performFullSearch('Midnight City');
    assert.equal(doc.activeElement, searchInput);
    assert.equal(doc.title, 'Results for "Midnight City" - D\'Tunes');
    assert.equal(elements.get('route-announcer').textContent, 'Search results loaded for Midnight City');
});
