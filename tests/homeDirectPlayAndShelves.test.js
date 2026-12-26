const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src', 'css', 'styles.css'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'main.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');

function createHomeEnv({
    isOffline = false,
    supportsOffline = false,
    playHistory = [],
    playlists = {},
    likedIds = [],
    trendingSongs = []
} = {}) {
    const env = createTestEnvironment();
    const viewHome = env.document.getElementById('view-home');
    const filterBar = env.document.getElementById('home-filter-bar');
    const quickAccessSection = env.document.getElementById('section-quick-access');
    const quickAccessGrid = env.document.getElementById('home-quick-access-grid');
    const importStrip = env.document.getElementById('home-import-strip');
    const trendingSection = env.document.getElementById('section-trending');
    const trendingGrid = env.document.getElementById('trending-grid');
    const aiHubSection = env.document.getElementById('section-ai-hub');
    const playlistsSection = env.document.getElementById('section-home-playlists');
    const playlistsGrid = env.document.getElementById('home-playlists-grid');
    const recentSection = env.document.getElementById('section-recent');
    const recentGrid = env.document.getElementById('recent-grid');

    importStrip.classList.add('hidden');
    playlistsSection.classList.add('hidden');
    recentSection.classList.add('hidden');

    const collectionContexts = new Map();
    const calls = {
        playPlaylist: [],
        openPlaylist: [],
        playDirect: [],
        playCollection: [],
        playFromCollection: [],
        togglePlay: 0,
        openGeneratedPlaylist: [],
        createCardArgs: []
    };

    const state = {
        playHistory: [...playHistory],
        playlists: { ...playlists },
        likedIds: [...likedIds],
        currentTrack: null,
        playing: false,
        queueContextName: '',
        quality: 'high'
    };

    const ui = {
        registerCollectionContext: (key, songs, name) => {
            collectionContexts.set(key, { songs: [...songs], name });
            return key;
        },
        getCollectionContext: (key) => collectionContexts.get(key) || null,
        createCard: (song, opts) => {
            calls.createCardArgs.push({ song, opts });
            const attrs = opts && opts.key !== undefined
                ? `data-action="player.playFromCollection" data-arg="${opts.key}" data-arg2="${opts.index}"`
                : `data-action="playSongById" data-arg="${song.id}"`;
            return `<div class="scroll-card" ${attrs}>${song.name}</div>`;
        },
        playPlaylist: (name) => {
            calls.playPlaylist.push(name);
            state.queueContextName = name;
            state.currentTrack = { id: `pl_${name}` };
            state.playing = true;
        },
        openPlaylist: (name) => calls.openPlaylist.push(name),
        openGeneratedPlaylist: (title, songs, coverHtml, opts) => {
            calls.openGeneratedPlaylist.push({ title, songs, coverHtml, opts });
        },
        toggleVibeMixModal: () => {},
        switchView: () => {},
        switchLibraryTab: () => {},
        updateProfileUI: () => {},
        renderEqualizerSettings: () => {},
        renderPlaylists: () => {},
        renderLibraryLists: () => {}
    };

    const player = {
        playDirect: (song) => {
            calls.playDirect.push(song);
            state.currentTrack = song;
            state.playing = true;
        },
        playCollection: (songs, idx, name, opts) => {
            calls.playCollection.push({ songs, idx, name, opts });
            state.currentTrack = songs[idx] || null;
            state.queueContextName = name;
            state.playing = true;
        },
        playFromCollection: (key, idx) => {
            calls.playFromCollection.push({ key, idx });
            const ctx = collectionContexts.get(key);
            if (ctx && ctx.songs[idx]) {
                state.currentTrack = ctx.songs[idx];
                state.queueContextName = ctx.name;
                state.playing = true;
            }
        },
        togglePlay: () => {
            calls.togglePlay += 1;
            state.playing = !state.playing;
        }
    };

    const apiMock = {
        getTrending: async () => trendingSongs,
        searchSongs: async () => trendingSongs
    };

    env.window.ui = ui;
    env.window.player = player;
    env.window.jiosaavnAPI = apiMock;
    env.window.homeView = {};
    env.window.dverse = { getSession: async () => null, signInWithGoogle: () => {} };
    env.window.__dtunesIsOffline = () => isOffline;
    env.window.__dtunesIsOnline = () => !isOffline;
    env.window.__dtunesSupportsOffline = supportsOffline;
    env.window.songStore = { add: () => 's0', get: () => null };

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
        homeView: env.window.homeView,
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
        calls,
        collectionContexts,
        els: {
            viewHome,
            filterBar,
            quickAccessSection,
            quickAccessGrid,
            importStrip,
            trendingSection,
            trendingGrid,
            aiHubSection,
            playlistsSection,
            playlistsGrid,
            recentSection,
            recentGrid
        }
    };
}

test('First-run desktop web Home: balanced 3-tile quick-access grid + dismissible import strip + CSP-safe actions', () => {
    const { env, context, els } = createHomeEnv({
        supportsOffline: false,
        playHistory: [],
        playlists: {},
        likedIds: []
    });
    context.window.aiHome.bindHomeDelegatedEvents();
    context.window.aiHome.renderQuickAccessGrid();
    context.window.aiHome.applyHomeFilter('all');

    const gridHtml = els.quickAccessGrid.innerHTML;
    assert.ok(gridHtml.includes('Liked Songs'), 'First-run grid includes Liked Songs');
    assert.ok(gridHtml.includes('Vibe Mix Curator'), 'First-run grid includes Vibe Mix Curator');
    assert.ok(gridHtml.includes('Trending Hits'), 'First-run desktop web grid adds Trending Hits as balanced 3rd tile');
    assert.ok(gridHtml.includes('data-action="qa-play-liked"'), 'Liked Songs tile has direct play action');
    assert.ok(gridHtml.includes('data-action="qa-play-trending"'), 'Trending Hits tile has direct play action');
    assert.ok(gridHtml.includes('playing-eq-icon'), 'Playable tiles include animated equalizer markup');
    assert.equal(gridHtml.includes('onclick='), false, 'Zero inline onclick in quick-access tiles');

    // Import strip visible for first-run desktop web user
    assert.equal(els.importStrip.classList.contains('hidden'), false, 'Home import strip is visible for first-run users');

    // Dismissing import strip persists to localStorage and hides it
    const clickListeners = els.viewHome._eventListeners.get('click') || [];
    clickListeners[0]({
        target: {
            closest: () => ({ getAttribute: (k) => (k === 'data-action' ? 'home-dismiss-import' : null) })
        }
    });
    assert.equal(els.importStrip.classList.contains('hidden'), true, 'Dismissing import strip hides it');
    assert.equal(env.localStorage.getItem('dtunes_home_import_dismissed_v1'), '1', 'Dismissal persists in localStorage');

    // Static HTML check: import strip reuses existing CSP-safe modal toggles
    assert.ok(indexHtml.includes('id="home-import-strip"'), 'index.html defines #home-import-strip');
    assert.ok(indexHtml.includes('data-action="ui.toggleSpotifyModal" data-arg="true"'), 'Import strip reuses ui.toggleSpotifyModal');
    assert.ok(indexHtml.includes('data-action="ui.toggleYtMusicModal" data-arg="true"'), 'Import strip reuses ui.toggleYtMusicModal');
});

test('Direct play/pause from quick-access tiles and Home playlists shelf + equalizer sync', () => {
    const song1 = { id: 't1', name: 'Track One', artist: 'Artist 1', img: 'https://c.saavncdn.com/t1.jpg' };
    const { context, state, calls, els } = createHomeEnv({
        supportsOffline: false,
        playHistory: [song1],
        playlists: { 'Road Trip': [song1] },
        likedIds: [song1]
    });
    context.window.aiHome.bindHomeDelegatedEvents();
    context.window.aiHome.renderQuickAccessGrid();

    // Import strip stays hidden when user has history/playlists
    context.window.aiHome.applyHomeFilter('all');
    assert.equal(els.importStrip.classList.contains('hidden'), true, 'Import strip hidden for returning users');

    const clickListeners = els.viewHome._eventListeners.get('click') || [];
    const fireClick = (attrs) => clickListeners[0]({
        target: {
            closest: () => ({ getAttribute: (k) => attrs[k] ?? null })
        }
    });

    // Click direct play on Liked Songs -> plays without navigating away
    fireClick({ 'data-action': 'qa-play-liked' });
    assert.deepEqual(calls.playPlaylist, ['Liked Songs']);
    assert.equal(calls.openPlaylist.length, 0, 'Direct play does not navigate away from Home');
    assert.equal(calls.togglePlay, 0);

    // Click direct play again while Liked Songs is active -> calls player.togglePlay()
    fireClick({ 'data-action': 'qa-play-liked' });
    assert.equal(calls.togglePlay, 1, 'Clicking Play/Pause on active collection toggles playback');

    // Click direct play on custom playlist
    fireClick({ 'data-action': 'qa-play-playlist', 'data-playlist-name': 'Road Trip' });
    assert.deepEqual(calls.playPlaylist, ['Liked Songs', 'Road Trip']);

    // Click direct play on recent track
    fireClick({ 'data-action': 'qa-play-track', 'data-song-id': 't1' });
    assert.equal(calls.playDirect.length, 1);
    assert.equal(calls.playDirect[0].id, 't1');

    // Clicking again toggles play/pause on active track
    fireClick({ 'data-action': 'qa-play-track', 'data-song-id': 't1' });
    assert.equal(calls.togglePlay, 2);

    // CSS reveal on :hover and :focus-within + main.js audio sync hook
    assert.ok(stylesCss.includes('.qa-tile:hover .qa-play-btn'), 'CSS reveals play button on :hover');
    assert.ok(stylesCss.includes('.qa-tile:focus-within .qa-play-btn'), 'CSS reveals play button on :focus-within');
    assert.ok(mainSource.includes('syncQuickAccessPlayState'), 'main.js syncs quick-access play state on audio events');
});

test('Playlists filter hides #section-quick-access and renders playable #section-home-playlists without duplication', () => {
    const song1 = { id: 'p1', name: 'Song 1', artist: 'A1', img: 'https://c.saavncdn.com/p1.jpg' };
    const { context, els } = createHomeEnv({
        playHistory: [song1],
        playlists: { 'Workout': [song1] },
        likedIds: [song1]
    });

    context.window.aiHome.setHomeFilter('playlists');
    assert.equal(els.quickAccessSection.classList.contains('hidden'), true, 'Playlists filter must hide #section-quick-access');
    assert.equal(els.playlistsSection.classList.contains('hidden'), false, 'Playlists filter must show #section-home-playlists');
    assert.ok(els.playlistsGrid.innerHTML.includes('data-action="qa-play-liked"'), 'Playlists shelf Liked Songs card has direct play button');
    assert.ok(els.playlistsGrid.innerHTML.includes('data-action="qa-play-playlist"'), 'Playlists shelf custom playlist card has direct play button');
    assert.ok(els.playlistsGrid.innerHTML.includes('Workout'), 'Playlists shelf includes custom playlist');
});

test('Trending & Recently Played register collection contexts, bind playFromCollection, and support Play all / Show all', async () => {
    const trending = [
        { id: 'tr1', name: 'Trend 1', artist: 'Art 1', img: 'https://c.saavncdn.com/tr1.jpg' },
        { id: 'tr2', name: 'Trend 2', artist: 'Art 2', img: 'https://c.saavncdn.com/tr2.jpg' }
    ];
    const recent = [
        { id: 'rc1', name: 'Recent 1', artist: 'Art 1', img: 'https://c.saavncdn.com/rc1.jpg' },
        { id: 'rc2', name: 'Recent 2', artist: 'Art 2', img: 'https://c.saavncdn.com/rc2.jpg' }
    ];

    const { context, calls, collectionContexts, els } = createHomeEnv({
        playHistory: recent,
        trendingSongs: trending
    });
    context.window.aiHome.bindHomeDelegatedEvents();

    await context.window.aiHome.loadTrendingHits();
    context.window.aiHome.loadRecentlyPlayed();

    assert.ok(collectionContexts.has('home:trending'), 'home:trending collection context registered');
    assert.ok(collectionContexts.has('home:recent'), 'home:recent collection context registered');
    assert.ok(els.trendingGrid.innerHTML.includes('data-action="player.playFromCollection" data-arg="home:trending" data-arg2="0"'), 'Trending cards bind playFromCollection');
    assert.ok(els.recentGrid.innerHTML.includes('data-action="player.playFromCollection" data-arg="home:recent" data-arg2="0"'), 'Recent cards bind playFromCollection');

    const clickListeners = els.viewHome._eventListeners.get('click') || [];
    const fireClick = (attrs) => clickListeners[0]({
        target: {
            closest: () => ({ getAttribute: (k) => attrs[k] ?? null })
        }
    });

    // Play all on Trending
    fireClick({ 'data-action': 'home-shelf-play-all', 'data-shelf': 'trending' });
    assert.equal(calls.playFromCollection.length, 1);
    assert.deepEqual(calls.playFromCollection[0], { key: 'home:trending', idx: 0 });

    // Show all on Trending opens non-AI generated playlist (isAi: false)
    fireClick({ 'data-action': 'home-shelf-show-all', 'data-shelf': 'trending' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.openGeneratedPlaylist.length, 1);
    assert.equal(calls.openGeneratedPlaylist[0].title, 'Trending Right Now');
    assert.equal(calls.openGeneratedPlaylist[0].opts.isAi, false);

    // Show all on Recently Played opens non-AI generated playlist (isAi: false)
    fireClick({ 'data-action': 'home-shelf-show-all', 'data-shelf': 'recent' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.openGeneratedPlaylist.length, 2);
    assert.equal(calls.openGeneratedPlaylist[1].title, 'Recently Played');
    assert.equal(calls.openGeneratedPlaylist[1].opts.isAi, false);

    // Verify search.js, ui.js, and index.html wiring
    assert.ok(searchSource.includes("registerCollectionContext('home:trending'"), 'search.js registers home:trending');
    assert.ok(searchSource.includes("registerCollectionContext('home:recent'"), 'search.js registers home:recent');
    assert.ok(uiSource.includes('createCard: (item, collectionOpts = null)'), 'ui.createCard accepts collectionOpts');
    assert.ok(uiSource.includes('openGeneratedPlaylist: (title, songs, coverHtml = null, options = {})'), 'openGeneratedPlaylist supports options.isAi');
    assert.ok(indexHtml.includes('data-action="home-shelf-play-all" data-shelf="trending"'), 'Trending header has Play all');
    assert.ok(indexHtml.includes('data-action="home-shelf-show-all" data-shelf="trending"'), 'Trending header has Show all');
    assert.ok(indexHtml.includes('data-action="home-shelf-play-all" data-shelf="recent"'), 'Recent header has Play all');
    assert.ok(indexHtml.includes('data-action="home-shelf-show-all" data-shelf="recent"'), 'Recent header has Show all');
});

test('Offline mode hides onboarding import strip along with online Home shelves', () => {
    const { context, els } = createHomeEnv({ isOffline: true, supportsOffline: true });
    context.window.aiHome.applyHomeFilter('all');
    assert.equal(els.importStrip.classList.contains('hidden'), true, 'Import strip must stay hidden while offline');
    assert.equal(els.quickAccessSection.classList.contains('hidden'), true, 'Quick access hidden while offline');
});
