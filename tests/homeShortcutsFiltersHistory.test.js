const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const apiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'api.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');
const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function createSongStore() {
    const store = {
        songs: new Map(),
        counter: 0,
        add: (song) => {
            if (!song) return null;
            const raw = song.saavn_id || song.id || song.url || null;
            const id = raw ? `song:${raw}` : `song_${store.counter++}`;
            store.songs.set(id, song);
            return id;
        },
        get: (id) => store.songs.get(id),
        clear: () => store.songs.clear()
    };
    return store;
}

function makeSongs(prefix, count) {
    return Array.from({ length: count }, (_, i) => ({
        id: `${prefix}_${i + 1}`,
        name: `${prefix} Track ${i + 1}`,
        artist: `${prefix} Artist ${i + 1}`,
        img: `https://cdn.example.com/${prefix}_${i + 1}.jpg`,
        url: `https://cdn.example.com/${prefix}_${i + 1}.mp4`
    }));
}

function setupAiHubContext(env, { state, jiosaavnAPI, isOffline = false, homeViewObj = null } = {}) {
    const songStore = createSongStore();
    const playedSongs = [];
    const pills = ['all', 'hindi', 'english', 'punjabi', 'tamil', 'telugu', 'chill', 'workout', 'party'].map((key) => {
        const el = env.document.createElement('button');
        el.setAttribute('data-filter', key);
        el.setAttribute('aria-pressed', key === 'all' ? 'true' : 'false');
        el.className = 'home-filter-pill';
        return el;
    });
    const origQuerySelectorAll = env.document.querySelectorAll.bind(env.document);
    env.document.querySelectorAll = (selector) => {
        if (selector === '.home-filter-pill') return pills;
        return origQuerySelectorAll(selector);
    };

    const homeView = homeViewObj || {
        init: async () => {},
        renderRecentlyPlayed: () => { throw new Error('stale renderRecentlyPlayed should be overridden'); }
    };

    env.window.songStore = songStore;
    env.window.jiosaavnAPI = jiosaavnAPI || { getTrending: async () => [], searchSongs: async () => [] };
    env.window.dverse = { getSession: async () => null };
    env.window.homeView = homeView;
    env.window.__dtunesIsOffline = () => isOffline;
    env.window.__dtunesIsOnline = () => !isOffline;

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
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
        state: state || { playHistory: [], playlists: {}, likedIds: [], libraryIds: [], dislikedSongs: [] },
        songStore,
        homeView,
        ui: {
            createCard: (song) => `<div class="scroll-card" data-song-id="${song.id}">${song.name}</div>`,
            updateProfileUI: () => {},
            renderEqualizerSettings: () => {},
            renderPlaylists: () => {},
            renderLibraryLists: () => {}
        },
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? '').replace(/'/g, "\\'"),
            deduplicateSongs: (songs) => {
                const seen = new Set();
                return (songs || []).filter((song) => {
                    const key = song && (song.id || song.saavn_id);
                    if (!key || seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
            }
        },
        player: { playDirect: (song) => playedSongs.push(song) },
        jiosaavnAPI: env.window.jiosaavnAPI
    });

    vm.runInContext(aiHubSource, context);
    return { context, songStore, pills, playedSongs, homeView };
}

test('Home markup contains slim Wrapped strip, filter pills, and 6-tile Quick-Access grid with Vibe Mix', () => {
    assert.ok(indexHtml.includes('id="wrapped-2026-banner"'));
    assert.ok(indexHtml.includes('id="wrapped-2026-dismiss"'));
    assert.ok(indexHtml.includes('id="home-filter-pills"'));
    for (const label of ['All', 'Hindi', 'English', 'Punjabi', 'Tamil', 'Telugu', 'Chill', 'Workout', 'Party']) {
        assert.ok(indexHtml.includes(`>${label}</button>`), `Filter pill "${label}" must exist in index.html`);
    }
    assert.ok(indexHtml.includes('id="home-quick-access-grid"'));
    assert.ok(indexHtml.includes("ui.openPlaylist('Liked Songs')"));
    assert.ok(indexHtml.includes('ui.toggleVibeMixModal(true)'));
    assert.ok(indexHtml.includes("ui.switchLibraryTab('downloads')"));
});

test('Dead DOM queries for #for-you-grid, #quick-picks-grid, and #preferred-language-select are removed', () => {
    for (const [name, src] of [['search.js', searchSource], ['state.js', stateSource], ['ai-hub.js', aiHubSource]]) {
        assert.equal(src.includes('for-you-grid'), false, `${name} must not query #for-you-grid`);
        assert.equal(src.includes('quick-picks-grid'), false, `${name} must not query #quick-picks-grid`);
        assert.equal(src.includes('preferred-language-select'), false, `${name} must not query #preferred-language-select`);
    }
});

test('Signed-out Daily Mixes card renders as a slim strip without the tall artwork marquee', async () => {
    const env = createTestEnvironment();
    const { context } = setupAiHubContext(env);
    await context.window.aiHome.renderAIHome();
    const html = env.document.getElementById('ai-hub-container').innerHTML;
    assert.ok(html.includes('Sign In for Daily Mixes'), 'Compact sign-in CTA must render');
    assert.equal(html.includes('signin-art-marquee'), false, 'Tall artwork marquee must be removed');
});

test('Home filter pills persist in localStorage, restore in homeView.init, and cache Trending per filter', async () => {
    const env = createTestEnvironment();
    const calls = [];
    const jiosaavnAPI = {
        getTrending: async (limit, filterKey) => {
            calls.push({ limit, filterKey });
            return makeSongs(filterKey || 'all', 6);
        },
        searchSongs: async () => []
    };

    const { context, pills, homeView } = setupAiHubContext(env, { jiosaavnAPI });

    // Select Punjabi filter
    await context.window.aiHome.selectHomeFilter('punjabi');
    assert.equal(env.localStorage.getItem('dtunes_home_filter'), 'punjabi');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].filterKey, 'punjabi');
    assert.ok(env.document.getElementById('trending-grid').innerHTML.includes('punjabi Track 1'));
    assert.equal(pills.find(p => p.getAttribute('data-filter') === 'punjabi').getAttribute('aria-pressed'), 'true');
    assert.equal(pills.find(p => p.getAttribute('data-filter') === 'all').getAttribute('aria-pressed'), 'false');

    // Select Chill filter
    await context.window.aiHome.selectHomeFilter('chill');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].filterKey, 'chill');
    assert.ok(env.document.getElementById('trending-grid').innerHTML.includes('chill Track 1'));

    // Switching back to Punjabi hits warm per-filter cache without another network call
    await context.window.aiHome.selectHomeFilter('punjabi');
    assert.equal(calls.length, 2, 'Warm cache for punjabi must avoid refetching');
    assert.ok(env.document.getElementById('trending-grid').innerHTML.includes('punjabi Track 1'));

    // Restoring via homeView.init preserves persisted filter
    await homeView.init();
    assert.equal(context.window.aiHome.getActiveHomeFilter(), 'punjabi');
    assert.equal(pills.find(p => p.getAttribute('data-filter') === 'punjabi').getAttribute('aria-pressed'), 'true');
});

test('Quick-Access grid renders 6 tiles including Liked Songs, Vibe Mix Curator, Offline Downloads, and recent playlists/tracks', () => {
    const env = createTestEnvironment();
    const state = {
        playlists: {
            'Late Night Drive': [makeSongs('pl', 1)[0]]
        },
        playHistory: makeSongs('hist', 3),
        likedIds: [],
        libraryIds: [],
        dislikedSongs: []
    };
    const { context, playedSongs } = setupAiHubContext(env, { state });
    context.window.aiHome.renderQuickAccessGrid();

    const html = env.document.getElementById('home-quick-access-grid').innerHTML;
    const tileMatches = html.match(/class="home-quick-tile/g) || [];
    assert.equal(tileMatches.length, 6, 'Quick-Access grid must render exactly 6 tiles');
    assert.ok(html.includes('Liked Songs'));
    assert.ok(html.includes('Vibe Mix Curator'));
    assert.ok(html.includes('Offline Downloads'));
    assert.ok(html.includes('Late Night Drive'));
    assert.ok(html.includes('hist Track 1'));
    assert.ok(html.includes('hist Track 2'));

    // Clicking a recent track tile plays it via songStore
    context.window.aiHome.playQuickAccessTrack('song:hist_1');
    assert.equal(playedSongs.length, 1);
    assert.equal(playedSongs[0].id, 'hist_1');
});

test('homeView.renderRecentlyPlayed delegates to loadRecentlyPlayed, unhides #section-recent, and renders up to 16 deduplicated tracks', () => {
    const env = createTestEnvironment();
    const recentSection = env.document.getElementById('section-recent');
    recentSection.classList.add('hidden');

    const tracks = makeSongs('recent', 20);
    // Prepend duplicates to verify deduplication
    const state = {
        playHistory: [tracks[0], tracks[1], tracks[0], ...tracks.slice(2)],
        playlists: {},
        likedIds: [],
        libraryIds: [],
        dislikedSongs: []
    };

    const { homeView } = setupAiHubContext(env, { state });
    homeView.renderRecentlyPlayed();

    assert.equal(recentSection.classList.contains('hidden'), false, '#section-recent must be unhidden immediately');
    const html = env.document.getElementById('recent-grid').innerHTML;
    const cards = html.match(/class="scroll-card"/g) || [];
    assert.equal(cards.length, 16, 'Recently Played must render up to 16 deduplicated tracks (not 8)');
    assert.equal((html.match(/data-song-id="recent_1"/g) || []).length, 1, 'Duplicates must be removed');
});

test('jiosaavnAPI.getTrending maps regional playlists and mood queries and caches per filter', async () => {
    const env = createTestEnvironment();
    const fetchedUrls = [];
    const searchedQueries = [];

    const context = vm.createContext({
        window: env.window,
        navigator: { onLine: true },
        localStorage: env.localStorage,
        console: { warn: () => {}, log: () => {}, error: () => {} },
        fetch: async () => ({ ok: true, json: async () => ({ data: {} }) }),
        AbortController,
        setTimeout,
        clearTimeout,
        Promise,
        Map,
        Set,
        Date,
        JSON,
        Array,
        Object,
        String,
        Number,
        Math,
        encodeURIComponent,
        sanitizeImageUrl: (u) => u || '',
        FALLBACK_ART: 'DTunes.svg',
        state: { quality: 'high' },
        utils: {
            deduplicateSongs: (songs) => {
                const seen = new Set();
                return (songs || []).filter((s) => {
                    if (!s || !s.id || seen.has(s.id)) return false;
                    seen.add(s.id);
                    return true;
                });
            },
            decodeHtml: (s) => String(s || ''),
            normalizeText: (s) => String(s || '')
        }
    });
    vm.runInContext(apiSource, context);

    const api = context.window.jiosaavnAPI;
    api.fetchWithRetry = async (url) => {
        fetchedUrls.push(url);
        return {
            data: {
                songs: Array.from({ length: 12 }, (_, idx) => ({
                    id: `pl_${url.slice(-4)}_${idx}`,
                    name: `Playlist Song ${idx}`,
                    artists: { primary: [{ name: 'Artist' }] },
                    image: [{ url: 'https://cdn.example.com/a.jpg' }],
                    downloadUrl: [{ url: 'https://cdn.example.com/a.mp4' }]
                }))
            }
        };
    };
    api.searchSongs = async (query, limit) => {
        searchedQueries.push(query);
        return makeSongs(query.split(' ')[0].toLowerCase(), Math.min(limit, 10));
    };

    const punjabi = await api.getTrending(10, 'punjabi');
    assert.equal(punjabi.length, 10);
    assert.ok(fetchedUrls.some((u) => u.includes('1134543272')), 'Punjabi filter must query Punjabi playlist');

    const chill = await api.getTrending(10, 'chill');
    assert.equal(chill.length, 10);
    assert.ok(searchedQueries.some((q) => /chill/i.test(q)), 'Chill mood filter must query Chill search');

    // Warm cache hit for chill should not trigger another search
    const prevSearchCount = searchedQueries.length;
    const chillCached = await api.getTrending(10, 'chill');
    assert.equal(chillCached.length, 10);
    assert.equal(searchedQueries.length, prevSearchCount, 'Second call with same filter must hit cache');
});
