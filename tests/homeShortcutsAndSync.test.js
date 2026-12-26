const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const apiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'api.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');
const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');

function createHomeVm({
    session = null,
    isOffline = false,
    supportsOffline = false,
    playHistory = [],
    playlists = {},
    likedIds = [],
    jiosaavnAPI = null
} = {}) {
    const env = createTestEnvironment();
    const viewHome = env.document.getElementById('view-home');
    const wrappedBanner = env.document.getElementById('wrapped-2026-banner');
    const filterBar = env.document.getElementById('home-filter-bar');
    const quickAccessSection = env.document.getElementById('section-quick-access');
    const quickAccessGrid = env.document.getElementById('home-quick-access-grid');
    const trendingSection = env.document.getElementById('section-trending');
    const trendingGrid = env.document.getElementById('trending-grid');
    const aiHubSection = env.document.getElementById('section-ai-hub');
    const aiHubContainer = env.document.getElementById('ai-hub-container');
    const playlistsSection = env.document.getElementById('section-home-playlists');
    const playlistsGrid = env.document.getElementById('home-playlists-grid');
    const recentSection = env.document.getElementById('section-recent');
    const recentGrid = env.document.getElementById('recent-grid');

    // Wire parent/child order tracking for insertBefore tests
    const orderedSections = [
        wrappedBanner,
        filterBar,
        quickAccessSection,
        trendingSection,
        aiHubSection,
        playlistsSection,
        recentSection
    ];
    orderedSections.forEach((el) => { el.parentElement = viewHome; });
    viewHome.children = [...orderedSections];
    viewHome.insertBefore = (node, refNode) => {
        const currentIdx = viewHome.children.indexOf(node);
        if (currentIdx !== -1) viewHome.children.splice(currentIdx, 1);
        const refIdx = viewHome.children.indexOf(refNode);
        if (refIdx === -1) viewHome.children.push(node);
        else viewHome.children.splice(refIdx, 0, node);
        return node;
    };

    // Start with sections in initial HTML states
    wrappedBanner.classList.add('hidden');
    playlistsSection.classList.add('hidden');
    recentSection.classList.add('hidden');

    // Wire filter pill buttons inside filterBar
    const pillButtons = ['all', 'music', 'mixes', 'playlists'].map((filterName) => {
        const btn = env.document.createElement('button');
        btn.setAttribute('data-action', 'home-filter');
        btn.setAttribute('data-filter', filterName);
        btn.setAttribute('aria-selected', filterName === 'all' ? 'true' : 'false');
        return btn;
    });
    filterBar.querySelectorAll = (selector) => {
        if (selector === '[data-action="home-filter"]') return pillButtons;
        return [];
    };

    const calls = {
        vibeMixModal: [],
        openPlaylist: [],
        switchView: [],
        switchLibraryTab: [],
        playDirect: [],
        signInWithGoogle: 0,
        searchQueries: []
    };

    const ui = {
        createCard: (song) => `<div class="scroll-card" data-id="${song.id}"><span>${song.name}</span></div>`,
        toggleVibeMixModal: (show) => calls.vibeMixModal.push(show),
        openPlaylist: (name) => calls.openPlaylist.push(name),
        switchView: (view) => calls.switchView.push(view),
        switchLibraryTab: (tab) => calls.switchLibraryTab.push(tab),
        updateProfileUI: () => {},
        renderEqualizerSettings: () => {},
        renderPlaylists: () => {},
        renderLibraryLists: () => {}
    };

    const player = {
        playDirect: (song) => calls.playDirect.push(song)
    };

    const apiMock = jiosaavnAPI || {
        getTrending: async () => [],
        searchSongs: async (query) => {
            calls.searchQueries.push(query);
            return [{ id: 'g1', name: 'Global Hit 1', artist: 'Artist', img: 'https://c.saavncdn.com/g1.jpg', url: 'https://c.saavncdn.com/g1.mp4' }];
        }
    };

    const state = {
        playHistory: [...playHistory],
        playlists: { ...playlists },
        likedIds: [...likedIds],
        libraryIds: [],
        dislikedSongs: [],
        quality: 'high'
    };

    const homeView = {
        renderRecentlyPlayed: () => {
            throw new Error('search.js legacy 8-track renderRecentlyPlayed must be overridden');
        }
    };

    env.window.ui = ui;
    env.window.player = player;
    env.window.jiosaavnAPI = apiMock;
    env.window.homeView = homeView;
    env.window.dverse = {
        getSession: async () => session,
        signInWithGoogle: () => { calls.signInWithGoogle++; }
    };
    env.window.__dtunesIsOffline = () => isOffline;
    env.window.__dtunesIsOnline = () => !isOffline;
    env.window.__dtunesSupportsOffline = supportsOffline;
    env.window.songStore = { add: () => {}, set: () => {}, get: () => null };
    env.window.offlineStore = { list: async () => [], isDownloaded: () => false };

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux x86_64', maxTouchPoints: 0, onLine: !isOffline },
        URLSearchParams,
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON,
        Map,
        Set,
        Date,
        Promise,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        FALLBACK_ART: 'DTunes.svg',
        state,
        ui,
        player,
        homeView,
        jiosaavnAPI: apiMock,
        utils: {
            escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
            getThumbArtUrl: (u) => u,
            deduplicateSongs: (songs) => {
                const seen = new Set();
                return (songs || []).filter((song) => {
                    const key = song && (song.id || song.saavn_id || song.name);
                    if (!key || seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
            }
        }
    });

    vm.runInContext(aiHubSource, context);

    return {
        env,
        context,
        state,
        homeView,
        calls,
        els: {
            viewHome,
            wrappedBanner,
            filterBar,
            quickAccessSection,
            quickAccessGrid,
            trendingSection,
            trendingGrid,
            aiHubSection,
            aiHubContainer,
            playlistsSection,
            playlistsGrid,
            recentSection,
            recentGrid,
            pillButtons
        }
    };
}

test('Guest Home layout: Trending above AI Hub, Wrapped hidden, compact borderless Daily Mixes strip', async () => {
    // Static DOM order in index.html
    const filterIdx = indexHtml.indexOf('id="home-filter-bar"');
    const quickAccessIdx = indexHtml.indexOf('id="section-quick-access"');
    const trendingIdx = indexHtml.indexOf('id="section-trending"');
    const aiHubIdx = indexHtml.indexOf('id="section-ai-hub"');
    assert.ok(filterIdx > 0 && quickAccessIdx > filterIdx, 'Filter pills must precede Quick-Access grid');
    assert.ok(trendingIdx > quickAccessIdx, 'Quick-Access grid must precede Trending');
    assert.ok(aiHubIdx > trendingIdx, 'Trending must precede AI Hub in default guest DOM order');

    const { context, els, calls } = createHomeVm({ session: null });
    await context.window.aiHome.renderAIHome();

    // Wrapped banner remains hidden for guests
    assert.ok(els.wrappedBanner.classList.contains('hidden'), 'Wrapped banner must stay hidden for guests');

    // Trending sits before AI Hub
    const tPos = els.viewHome.children.indexOf(els.trendingSection);
    const aPos = els.viewHome.children.indexOf(els.aiHubSection);
    assert.ok(tPos < aPos, 'Guest layout must place #section-trending above #section-ai-hub');

    // Compact borderless tonal Daily Mixes strip (no glass-panel, no borders, no inline onclick)
    const stripHtml = els.aiHubContainer.innerHTML;
    assert.ok(stripHtml.includes('Daily Mixes'), 'Daily Mixes heading must render');
    assert.ok(stripHtml.includes('bg-[#121214]'), 'Strip must use borderless tonal surface');
    assert.ok(stripHtml.includes('data-action="home-signin"'), 'Sign-in button must use delegated data-action');
    assert.equal(stripHtml.includes('glass-panel'), false, 'Strip must not use legacy glass-panel');
    assert.equal(stripHtml.includes('onclick='), false, 'Strip must not use inline onclick');

    // Delegated click on Sign In button triggers dverse.signInWithGoogle
    const clickListeners = els.viewHome._eventListeners.get('click') || [];
    assert.ok(clickListeners.length > 0, 'Delegated click listener must be attached to #view-home');
    clickListeners[0]({
        target: {
            closest: () => ({ getAttribute: (k) => (k === 'data-action' ? 'home-signin' : null) })
        }
    });
    assert.equal(calls.signInWithGoogle, 1, 'Clicking Daily Mixes sign-in strip must call signInWithGoogle');
});

test('Filter pills: immediate shelf toggling and localStorage persistence across reloads', () => {
    const history = [
        { id: 't1', name: 'Track One', artist: 'Artist 1', img: 'https://c.saavncdn.com/1.jpg' }
    ];
    const { env, context, els } = createHomeVm({
        session: null,
        playHistory: history,
        playlists: { 'Road Trip': history }
    });

    // Select Mixes
    context.window.aiHome.setHomeFilter('mixes');
    assert.equal(env.localStorage.getItem('dtunes_home_filter_v1'), 'mixes');
    assert.equal(els.aiHubSection.classList.contains('hidden'), false, 'Mixes filter shows AI Hub');
    assert.equal(els.trendingSection.classList.contains('hidden'), true, 'Mixes filter hides Trending');
    assert.equal(els.quickAccessSection.classList.contains('hidden'), true, 'Mixes filter hides Quick-Access');
    assert.equal(els.recentSection.classList.contains('hidden'), true, 'Mixes filter hides Recently Played');

    // Select Music
    context.window.aiHome.setHomeFilter('music');
    assert.equal(env.localStorage.getItem('dtunes_home_filter_v1'), 'music');
    assert.equal(els.trendingSection.classList.contains('hidden'), false, 'Music filter shows Trending');
    assert.equal(els.recentSection.classList.contains('hidden'), false, 'Music filter shows Recently Played when history exists');
    assert.equal(els.aiHubSection.classList.contains('hidden'), true, 'Music filter hides AI Hub');

    // Select Playlists
    context.window.aiHome.setHomeFilter('playlists');
    assert.equal(env.localStorage.getItem('dtunes_home_filter_v1'), 'playlists');
    assert.equal(els.playlistsSection.classList.contains('hidden'), false, 'Playlists filter shows Home Playlists shelf');
    assert.ok(els.playlistsGrid.innerHTML.includes('Road Trip'), 'Home Playlists shelf renders saved user playlists');
    assert.equal(els.trendingSection.classList.contains('hidden'), true, 'Playlists filter hides Trending');
    assert.equal(els.aiHubSection.classList.contains('hidden'), true, 'Playlists filter hides AI Hub');

    // Simulate reload: persisted filter is read back and applied
    assert.equal(context.window.aiHome.getHomeFilter(), 'playlists');
    context.window.aiHome.applyHomeFilter();
    assert.equal(els.playlistsSection.classList.contains('hidden'), false, 'Persisted Playlists filter is restored');
});

test('Quick-Access 6-tile grid: borderless tonal tiles, offline platform scoping, and Vibe Mix trigger', () => {
    const history = [
        { id: 'r1', name: 'After Hours', artist: 'The Weeknd', img: 'https://c.saavncdn.com/r1.jpg' },
        { id: 'r2', name: 'Random Access Memories', artist: 'Daft Punk', img: 'https://c.saavncdn.com/r2.jpg' },
        { id: 'r3', name: 'Midnights', artist: 'Taylor Swift', img: 'https://c.saavncdn.com/r3.jpg' },
        { id: 'r4', name: 'Starboy', artist: 'The Weeknd', img: 'https://c.saavncdn.com/r4.jpg' }
    ];

    // 1. Supported offline platform (Windows native wrapper / iOS): shows Offline Downloads + 3 recent tracks = 6 tiles
    const withOffline = createHomeVm({ supportsOffline: true, playHistory: history });
    withOffline.context.window.aiHome.bindHomeDelegatedEvents();
    withOffline.context.window.aiHome.renderQuickAccessGrid();
    const htmlWithOffline = withOffline.els.quickAccessGrid.innerHTML;
    assert.ok(htmlWithOffline.includes('Liked Songs'), 'Must include Liked Songs tile');
    assert.ok(htmlWithOffline.includes('Vibe Mix Curator'), 'Must include Vibe Mix Curator tile');
    assert.ok(htmlWithOffline.includes('Offline Downloads'), 'Must include Offline Downloads on Windows/iOS');
    assert.ok(htmlWithOffline.includes('After Hours'), 'Must include recent track 1');
    assert.ok(htmlWithOffline.includes('Random Access Memories'), 'Must include recent track 2');
    assert.ok(htmlWithOffline.includes('Midnights'), 'Must include recent track 3');
    assert.equal(htmlWithOffline.includes('Starboy'), false, 'Grid must cap at 6 tiles total');
    assert.equal(htmlWithOffline.includes('glass-panel'), false, 'Tiles must not use legacy glass-panel');
    assert.equal(htmlWithOffline.includes('onclick='), false, 'Tiles must not use inline onclick');

    // Clicking Vibe Mix Curator opens modal via ui.toggleVibeMixModal(true) without leaving #view-home
    const clickListeners = withOffline.els.viewHome._eventListeners.get('click') || [];
    clickListeners[0]({
        target: {
            closest: () => ({ getAttribute: (k) => (k === 'data-action' ? 'qa-vibe-mix' : null) })
        }
    });
    assert.deepEqual(withOffline.calls.vibeMixModal, [true], 'Vibe Mix tile must call ui.toggleVibeMixModal(true)');
    assert.equal(withOffline.calls.switchView.length, 0, 'Vibe Mix tile must not navigate away from #view-home');

    // Clicking a recent track tile plays it via player.playDirect
    clickListeners[0]({
        target: {
            closest: () => ({
                getAttribute: (k) => (k === 'data-action' ? 'qa-track' : k === 'data-song-id' ? 'r1' : null)
            })
        }
    });
    assert.equal(withOffline.calls.playDirect.length, 1);
    assert.equal(withOffline.calls.playDirect[0].id, 'r1');

    // 2. Non-offline web browser: omits Offline Downloads and fills 4th recent track (still 6 tiles max)
    const withoutOffline = createHomeVm({ supportsOffline: false, playHistory: history });
    withoutOffline.context.window.aiHome.renderQuickAccessGrid();
    const htmlWithoutOffline = withoutOffline.els.quickAccessGrid.innerHTML;
    assert.equal(htmlWithoutOffline.includes('Offline Downloads'), false, 'Offline Downloads must be omitted outside Windows/iOS');
    assert.ok(htmlWithoutOffline.includes('Starboy'), '4th recent track fills the 6th slot when Offline Downloads is omitted');
});

test('Unified 16-track Recently Played: homeView.renderRecentlyPlayed unhides #section-recent, deduplicates 16 tracks, and refreshes Quick-Access', () => {
    const history = [];
    for (let i = 1; i <= 20; i++) {
        history.push({ id: `s${i}`, name: `Song ${i}`, artist: `Artist ${i}`, img: `https://c.saavncdn.com/s${i}.jpg` });
    }
    // Insert duplicate of s1
    history.splice(2, 0, { id: 's1', name: 'Song 1', artist: 'Artist 1', img: 'https://c.saavncdn.com/s1.jpg' });

    const { homeView, els } = createHomeVm({ playHistory: history, supportsOffline: true });
    assert.ok(els.recentSection.classList.contains('hidden'), '#section-recent starts hidden');

    // Calling homeView.renderRecentlyPlayed() (same hook used by player.js and state.js)
    homeView.renderRecentlyPlayed();

    assert.equal(els.recentSection.classList.contains('hidden'), false, '#section-recent must be unhidden on playback/sync');
    const cardMatches = els.recentGrid.innerHTML.match(/class="scroll-card"/g) || [];
    assert.equal(cardMatches.length, 16, 'Recently Played must render up to 16 deduplicated tracks');
    assert.ok(els.quickAccessGrid.innerHTML.includes('Song 1'), 'Quick-Access grid must refresh with newly played tracks');
});

test('Broad global hits fallback and orphaned selector cleanup', async () => {
    assert.equal(apiSource.includes('Top Bollywood Hits 2026'), false, 'api.js must not hardcode Top Bollywood Hits 2026');
    assert.equal(aiHubSource.includes('Top Bollywood Hits 2026'), false, 'ai-hub.js must not hardcode Top Bollywood Hits 2026');
    assert.ok(apiSource.includes('Top Global Hits'), 'api.js must use broad global hits fallback');

    const { context, calls } = createHomeVm();
    await context.window.aiHome.loadTrendingHits();
    assert.ok(calls.searchQueries.includes('Top Global Hits'), 'loadTrendingHits fallback must query Top Global Hits');

    // Orphaned #for-you-grid and #quick-picks-grid queries removed
    for (const [name, src] of [['search.js', searchSource], ['state.js', stateSource], ['ai-hub.js', aiHubSource]]) {
        assert.equal(src.includes('for-you-grid'), false, `${name} must not query orphaned #for-you-grid`);
        assert.equal(src.includes('quick-picks-grid'), false, `${name} must not query orphaned #quick-picks-grid`);
    }

    // state.js sign-out delegates to aiHome.renderAIHome instead of duplicating bordered card HTML
    assert.ok(stateSource.includes('window.aiHome.renderAIHome()'), 'state.js sign-out must delegate to aiHome.renderAIHome()');
    assert.equal(stateSource.includes('Your Music, Tailored For You'), false, 'state.js must not duplicate tall Daily Mixes sign-in card');
});

test('Windows Desktop offline boot hides filter bar, Quick-Access, Trending, Recently Played, and Wrapped', async () => {
    const { context, els } = createHomeVm({ isOffline: true, supportsOffline: true });
    await context.window.aiHome.renderAIHome();

    assert.ok(els.filterBar.classList.contains('hidden'), 'Filter bar hidden offline');
    assert.ok(els.quickAccessSection.classList.contains('hidden'), 'Quick-Access hidden offline');
    assert.ok(els.trendingSection.classList.contains('hidden'), 'Trending hidden offline');
    assert.ok(els.recentSection.classList.contains('hidden'), 'Recently Played hidden offline');
    assert.ok(els.wrappedBanner.classList.contains('hidden'), 'Wrapped banner hidden offline');
});
