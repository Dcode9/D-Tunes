const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const utilsSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'utils.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');

function loadUiRuntime(overrides = {}) {
    const env = createTestEnvironment();
    const elements = new Map();

    const getOrCreateEl = (id) => {
        if (!elements.has(id)) {
            const el = env.document.createElement('div');
            el.id = id;
            el.scrollTo = () => {};
            elements.set(id, el);
        }
        return elements.get(id);
    };

    const origGetById = env.document.getElementById.bind(env.document);
    env.document.getElementById = (id) => {
        const existing = origGetById(id);
        if (existing) {
            if (typeof existing.scrollTo !== 'function') existing.scrollTo = () => {};
            return existing;
        }
        return getOrCreateEl(id);
    };

    const state = {
        currentTrack: null,
        playing: false,
        likedArtists: [],
        likedIds: [],
        playlists: {},
        playlistStyles: {},
        playHistory: [],
        artistPlayCounts: {},
        queue: [],
        userQueue: [],
        idx: 0,
        quality: 'high',
        ...overrides.state
    };

    const jiosaavnAPI = overrides.jiosaavnAPI || {
        fetchWithRetry: async () => ({ data: {} }),
        normalizeSong: (s) => s
    };

    env.window.jiosaavnAPI = jiosaavnAPI;
    env.window.navigator = env.navigator;

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        navigator: env.navigator,
        localStorage: env.localStorage,
        sessionStorage: env.sessionStorage,
        URL,
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        JSON,
        Map,
        Set,
        Date,
        Promise,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Math,
        RegExp,
        Error,
        HTMLImageElement: function HTMLImageElement() {},
        state,
        jiosaavnAPI,
        player: {
            isLiked: () => false,
            playDirect: () => {}
        },
        persist: { save: () => {} },
        primeNextTrack: () => {},
        updateMarquees: () => {},
        deviceMode: {
            isMobile: () => false,
            isMobileUI: () => false,
            isDesktop: () => true
        },
        audio: { duration: 180, currentTime: 0 }
    });

    vm.runInContext(utilsSource, context, { filename: 'src/js/utils.js' });
    vm.runInContext(uiSource, context, { filename: 'src/js/ui.js' });
    vm.runInContext('window.utils = utils; window.ui = ui;', context);

    return {
        ui: context.window.ui,
        utils: context.window.utils,
        getEl: (id) => env.document.getElementById(id)
    };
}

test('ui.openArtist escapes HTML in alb.year and preserves numeric/fallback rendering', async () => {
    const xssYear = '<span data-dtunes-xss="1">2026</span>';
    const { ui, getEl } = loadUiRuntime({
        jiosaavnAPI: {
            fetchWithRetry: async () => ({
                data: {
                    id: 'artist-1',
                    name: 'Test Artist',
                    topSongs: [],
                    topAlbums: [
                        { id: 'alb-xss', name: 'XSS Album', year: xssYear },
                        { id: 'alb-num', name: 'Numeric Album', year: 2026 },
                        { id: 'alb-empty', name: 'No Year Album', year: '' },
                        { id: 'alb-zero', name: 'Zero Year Album', year: 0 }
                    ]
                }
            }),
            normalizeSong: (s) => s
        }
    });

    await ui.openArtist('artist-1', 'Test Artist');

    const grid = getEl('artist-albums-grid');
    assert.ok(grid.innerHTML.includes('&lt;span data-dtunes-xss=&quot;1&quot;&gt;2026&lt;/span&gt;'),
        'alb.year HTML payload must be escaped in artist albums grid');
    assert.equal(grid.innerHTML.includes('<span data-dtunes-xss="1">'), false,
        'alb.year must not inject raw HTML elements');
    assert.ok(grid.innerHTML.includes('>2026</p>'),
        'numeric alb.year must render normally');

    // Verify falsy years (empty string and 0) fall back to 'Album'
    const fallbackMatches = grid.innerHTML.match(/>Album<\/p>/g) || [];
    assert.equal(fallbackMatches.length, 2, 'empty and zero alb.year should fall back to Album');
});

test('ui.renderSongDetails escapes HTML in details.playCount and preserves numeric/falsy behavior', () => {
    const { ui, getEl } = loadUiRuntime();

    ui.renderSongDetails({
        album: 'Test Album',
        releaseDate: '2026',
        genre: 'Pop',
        language: 'English',
        label: 'Test Label',
        duration: 180,
        playCount: '<span data-dtunes-xss="2">100</span>'
    });

    const content = getEl('song-details-content');
    assert.ok(content.innerHTML.includes('&lt;span data-dtunes-xss=&quot;2&quot;&gt;100&lt;/span&gt; streams'),
        'details.playCount HTML payload must be escaped in song details');
    assert.equal(content.innerHTML.includes('<span data-dtunes-xss="2">'), false,
        'details.playCount must not inject raw HTML elements');

    // Numeric playCount renders normally
    ui.renderSongDetails({
        album: 'Test Album',
        releaseDate: '2026',
        genre: 'Pop',
        language: 'English',
        label: 'Test Label',
        duration: 180,
        playCount: 42500
    });
    assert.ok(content.innerHTML.includes('42500 streams'),
        'numeric playCount must render normally');

    // Falsy playCount (0 or empty) omits stream count
    ui.renderSongDetails({
        album: 'Test Album',
        releaseDate: '2026',
        genre: 'Pop',
        language: 'English',
        label: 'Test Label',
        duration: 180,
        playCount: 0
    });
    assert.equal(content.innerHTML.includes('streams'), false,
        'zero playCount should omit stream count');
});
