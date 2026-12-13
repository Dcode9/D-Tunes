const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const utilsSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'utils.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');

function createMockSongStore() {
    const map = new Map();
    let seq = 0;
    return {
        add(song) {
            const id = `s_${++seq}`;
            map.set(id, song);
            return id;
        },
        get(id) {
            return map.get(id);
        },
        clear() {
            map.clear();
        }
    };
}

function loadFrontendRuntime(overrides = {}) {
    const env = createTestEnvironment();
    const songStore = createMockSongStore();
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

    const jiosaavnAPI = overrides.jiosaavnAPI || {
        searchAll: async () => ({ top: null, songs: [], albums: [], artists: [] }),
        searchSongs: async () => [],
        getTrending: async () => []
    };

    env.window.songStore = songStore;
    env.window.jiosaavnAPI = jiosaavnAPI;
    env.window.dverse = overrides.dverse || {
        getSession: async () => ({ user: { id: 'test-user' } })
    };
    env.window.navigator = env.navigator;
    env.window.__dtunesIsOffline = () => Boolean(overrides.offline);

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
        songStore,
        state,
        jiosaavnAPI,
        player: {
            isLiked: () => false,
            likeSong: () => {},
            addNext: () => {},
            addToQueue: () => {},
            removeFromQueue: () => {},
            toggleLike: () => {},
            playDirect: () => {}
        },
        offlineStore: overrides.offlineStore || {
            isDownloaded: () => false,
            getAllDownloaded: () => []
        },
        cloudLibrary: {
            savePlaylist: () => {},
            isSignedIn: () => false
        },
        recommendationEvents: {
            record: () => {}
        },
        ctxMenu: {
            showSong: () => {}
        },
        deviceMode: {
            isMobile: () => false,
            isMobileUI: () => false,
            isDesktop: () => true
        },
        playSongById: () => {},
        playContext: () => {},
        getPreviousTrack: () => null,
        getUpcomingTrack: () => null,
        audio: { duration: 180, currentTime: 0 }
    });

    vm.runInContext(utilsSource, context, { filename: 'src/js/utils.js' });
    vm.runInContext(uiSource, context, { filename: 'src/js/ui.js' });
    vm.runInContext(searchSource, context, { filename: 'src/js/search.js' });

    // Expose lexical globals onto window so ai-hub.js and tests can access them cleanly
    vm.runInContext(`
        window.utils = utils;
        window.ui = ui;
        window.searchManager = searchManager;
        window.statsView = statsView;
        window.sanitizeImageUrl = sanitizeImageUrl;
        window.renderPlaylistCoverMarkup = renderPlaylistCoverMarkup;
        window.PLAYLIST_COVER_COLORS = PLAYLIST_COVER_COLORS;
        window.FALLBACK_ART = FALLBACK_ART;
        window.FALLBACK_ART_CANDIDATES = FALLBACK_ART_CANDIDATES;
    `, context);

    vm.runInContext(aiHubSource, context, { filename: 'src/js/ai-hub.js' });

    return {
        env,
        context,
        state,
        getEl: (id) => env.document.getElementById(id),
        utils: context.window.utils,
        ui: context.window.ui,
        searchManager: context.window.searchManager,
        statsView: context.window.statsView,
        aiHome: context.window.aiHome,
        sanitizeImageUrl: context.window.sanitizeImageUrl,
        renderPlaylistCoverMarkup: context.window.renderPlaylistCoverMarkup,
        PLAYLIST_COVER_COLORS: context.window.PLAYLIST_COVER_COLORS,
        FALLBACK_ART: context.window.FALLBACK_ART,
        FALLBACK_ART_CANDIDATES: context.window.FALLBACK_ART_CANDIDATES
    };
}

test('sanitizeImageUrl and utils.sanitizeImageUrl share logic and block attribute breakout and unsafe schemes', () => {
    const { utils, sanitizeImageUrl, FALLBACK_ART, FALLBACK_ART_CANDIDATES } = loadFrontendRuntime();

    assert.equal(utils.sanitizeImageUrl, sanitizeImageUrl);

    const inertImg = 'https://example.invalid/cover.jpg" data-canary="injected';
    assert.equal(sanitizeImageUrl(inertImg), FALLBACK_ART);
    assert.equal(utils.sanitizeImageUrl(inertImg), FALLBACK_ART);

    // Unsafe schemes
    assert.equal(sanitizeImageUrl('javascript:alert(1)'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('JAVASCRIPT:alert(1)'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('data:text/html,<script>alert(1)</script>'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('data:image/svg+xml;base64,PHN2Zz4='), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('vbscript:msgbox(1)'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('file:///etc/passwd'), FALLBACK_ART);

    // Disallowed characters (quotes, angle brackets, whitespace, control characters)
    assert.equal(sanitizeImageUrl("https://example.com/a.jpg' onclick='x"), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('https://example.com/<svg>.jpg'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('https://example.com/a b.jpg'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('https://example.com/a\nb.jpg'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('https://example.com/a\x00b.jpg'), FALLBACK_ART);

    // Empty / invalid / unknown relative paths
    assert.equal(sanitizeImageUrl(''), FALLBACK_ART);
    assert.equal(sanitizeImageUrl(null), FALLBACK_ART);
    assert.equal(sanitizeImageUrl(undefined), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('undefined'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('null'), FALLBACK_ART);
    assert.equal(sanitizeImageUrl('../secret.png'), FALLBACK_ART);

    // Valid HTTPS & HTTP upgrade & JioSaavn CDN resizing preserved
    const validHttps = 'https://c.saavncdn.com/077/After-Hours-English-2020-20260804045014-500x500.jpg';
    const validHttp = 'http://c.saavncdn.com/077/After-Hours-English-2020-20260804045014-500x500.jpg';
    assert.equal(sanitizeImageUrl(validHttps), validHttps);
    assert.equal(sanitizeImageUrl(validHttp), validHttps);
    assert.equal(
        utils.getSizedArtUrl(sanitizeImageUrl(validHttps), 150),
        'https://c.saavncdn.com/077/After-Hours-English-2020-20260804045014-150x150.jpg'
    );

    // Known local fallback assets preserved
    for (const candidate of FALLBACK_ART_CANDIDATES) {
        assert.equal(sanitizeImageUrl(candidate), candidate);
    }
});

test('utils.sanitizeCssColor allows only strict hex colors and allowlisted PLAYLIST_COVER_COLORS', () => {
    const { utils, PLAYLIST_COVER_COLORS } = loadFrontendRuntime();

    assert.equal(typeof utils.sanitizeCssColor, 'function');

    // Attribute breakout and CSS injection fall back to #0ea5e9
    assert.equal(utils.sanitizeCssColor('#0ea5e9" data-canary="color-injected'), '#0ea5e9');
    assert.equal(utils.sanitizeCssColor('red; background-image: url(javascript:alert(1))'), '#0ea5e9');
    assert.equal(utils.sanitizeCssColor('expression(alert(1))'), '#0ea5e9');
    assert.equal(utils.sanitizeCssColor(''), '#0ea5e9');
    assert.equal(utils.sanitizeCssColor(null), '#0ea5e9');
    assert.equal(utils.sanitizeCssColor('#12'), '#0ea5e9');
    assert.equal(utils.sanitizeCssColor('#123456789'), '#0ea5e9');
    assert.equal(utils.sanitizeCssColor('#zzzzzz'), '#0ea5e9');

    // Valid hex colors and allowlisted palette entries preserved
    assert.equal(utils.sanitizeCssColor('#fff'), '#fff');
    assert.equal(utils.sanitizeCssColor('#0ea5e9'), '#0ea5e9');
    assert.equal(utils.sanitizeCssColor('#112233aa'), '#112233aa');
    for (const color of PLAYLIST_COVER_COLORS) {
        assert.equal(utils.sanitizeCssColor(color), color);
    }
});

test('Regression: inert attribute-breakout markers never inject HTML attributes across UI, Search, Stats, and AI Hub sinks', async () => {
    const inertImg = 'https://example.invalid/cover.jpg" data-canary="injected';
    const inertColor = '#0ea5e9" data-canary="color-injected';
    const track = {
        id: 't1',
        name: 'Test',
        artist: 'Artist',
        img: inertImg,
        url: 'https://cdn.example.invalid/audio.mp4',
        type: 'song'
    };

    const runtime = loadFrontendRuntime({
        jiosaavnAPI: {
            searchAll: async () => ({
                top: track,
                songs: [track],
                albums: [{ ...track, type: 'album' }],
                artists: [{ ...track, type: 'artist' }]
            })
        }
    });
    const { ui, searchManager, statsView, aiHome, renderPlaylistCoverMarkup, getEl, env, state } = runtime;

    // 1. Core acceptance criteria checks
    const cardHtml = ui.createCard({ id: 't1', name: 'Test', artist: 'Artist', img: inertImg, type: 'song' });
    const npHtml = ui.createNowPlayingInner({ id: 't1', name: 'Test', artist: 'Artist', img: inertImg });
    const rowHtml = ui.createListRow({ id: 't1', name: 'Test', artist: 'Artist', img: inertImg });
    const coverHtml = renderPlaylistCoverMarkup({ color: inertColor, icon: 'MusicNote', shape: 'Circle' });

    assert.doesNotMatch(cardHtml, /<img\b[^>]*\sdata-canary="injected"/);
    assert.doesNotMatch(npHtml, /<img\b[^>]*\sdata-canary="injected"/);
    assert.doesNotMatch(rowHtml, /<img\b[^>]*\sdata-canary="injected"/);
    assert.doesNotMatch(coverHtml, /<div\b[^>]*\sdata-canary="color-injected/);
    assert.match(coverHtml, /style="background:#0ea5e9;/);

    // 2. Remaining ui.js sinks
    const artistCardHtml = ui.createArtistCard({ id: 'a1', name: 'Artist', img: inertImg });
    const songPillHtml = ui.createSongPillInner(track);
    const queuePillHtml = ui.createQueuePill(track, 'user', 0);
    const forYouHtml = ui.createForYouCard(track);
    const discoverSingleHtml = ui.createDiscoverCard({ key: 'm1', title: 'Mix', subtitle: 'Sub', songs: [track] });
    const discoverCollageHtml = ui.createDiscoverCard({ key: 'm3', title: 'Mix', subtitle: 'Sub', songs: [track, track, track] });
    const abstractSingleHtml = ui.generateAbstractCoverMarkup({ title: 'Mix' }, [track]);
    const abstractGridHtml = ui.generateAbstractCoverMarkup({ title: 'Mix' }, [track, track, track, track]);

    for (const [label, html] of [
        ['ui.createArtistCard', artistCardHtml],
        ['ui.createSongPillInner', songPillHtml],
        ['ui.createQueuePill', queuePillHtml],
        ['ui.createForYouCard', forYouHtml],
        ['ui.createDiscoverCard(1)', discoverSingleHtml],
        ['ui.createDiscoverCard(3)', discoverCollageHtml],
        ['ui.generateAbstractCoverMarkup(1)', abstractSingleHtml],
        ['ui.generateAbstractCoverMarkup(4)', abstractGridHtml]
    ]) {
        assert.doesNotMatch(html, /<img\b[^>]*\sdata-canary="injected"/, `${label} must not emit injected attribute`);
    }

    // Fullscreen queue sink
    state.userQueue = [track];
    ui.updateFullscreenQueue();
    assert.doesNotMatch(getEl('fullscreen-queue-list').innerHTML, /<img\b[^>]*\sdata-canary="injected"/);

    // Offline-blocked branches in ui.js (createCard, createListRow, createForYouCard)
    const offlineRuntime = loadFrontendRuntime({ offline: true });
    assert.doesNotMatch(offlineRuntime.ui.createCard(track), /<img\b[^>]*\sdata-canary="injected"/);
    assert.doesNotMatch(offlineRuntime.ui.createListRow(track), /<img\b[^>]*\sdata-canary="injected"/);
    assert.doesNotMatch(offlineRuntime.ui.createForYouCard(track), /<img\b[^>]*\sdata-canary="injected"/);

    // 3. search.js sinks: renderSearchHistory, performFullSearch, statsView.renderCards
    env.localStorage.setItem('dtunes_search_history', JSON.stringify([track]));
    searchManager.renderSearchHistory();
    assert.doesNotMatch(getEl('search-history-list').innerHTML, /<img\b[^>]*\sdata-canary="injected"/);

    await searchManager.performFullSearch('test');
    assert.doesNotMatch(getEl('search-top-result').innerHTML, /<img\b[^>]*\sdata-canary="injected"/);
    assert.doesNotMatch(getEl('search-songs-list').innerHTML, /<img\b[^>]*\sdata-canary="injected"/);
    assert.doesNotMatch(getEl('search-albums-grid').innerHTML, /<img\b[^>]*\sdata-canary="injected"/);
    assert.doesNotMatch(getEl('search-artists-grid').innerHTML, /<img\b[^>]*\sdata-canary="injected"/);

    statsView.renderCards(
        { uniqueTracks: 1, totalPlays: 3, totalDurationMs: 540000, topArtists: [['Artist', 3]], favArtist: 'Artist', source: 'cloud' },
        [{ track, play_count: 3 }],
        []
    );
    assert.doesNotMatch(getEl('stats-content').innerHTML, /<img\b[^>]*\sdata-canary="injected"/);

    // 4. ai-hub.js sink: aiHome.renderPlaylistView (via cached daily mixes in renderAIHome)
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    env.localStorage.setItem('dtunes_daily_mixes_cache_v1', JSON.stringify({
        userId: 'test-user',
        dateKey: todayKey,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        playlists: [{ title: 'Daily Mix', categoryTitle: 'Daily Mix', songs: [track] }]
    }));
    await aiHome.renderAIHome(false);
    const aiHubHtml = getEl('ai-hub-container').innerHTML;
    assert.match(aiHubHtml, /<img\b/);
    assert.doesNotMatch(aiHubHtml, /<img\b[^>]*\sdata-canary="injected"/);
});

test('Valid HTTPS artwork URLs and hex playlist cover colors render without regression', () => {
    const { ui, renderPlaylistCoverMarkup } = loadFrontendRuntime();
    const validImg = 'https://c.saavncdn.com/077/After-Hours-English-2020-20260804045014-500x500.jpg';

    const cardHtml = ui.createCard({ id: 't2', name: 'Blinding Lights', artist: 'The Weeknd', img: validImg, type: 'song' });
    assert.match(cardHtml, new RegExp(`src="${validImg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));

    const coverHtml = renderPlaylistCoverMarkup({ color: '#22c55e', icon: 'Headphones', shape: 'Circle' });
    assert.match(coverHtml, /style="background:#22c55e;/);
});
