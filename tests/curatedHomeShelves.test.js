const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src', 'css', 'styles.css'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');

function createSongStore() {
    const songs = new Map();
    return {
        songs,
        add(song) {
            if (!song) return null;
            const id = `song:${song.id || song.name}`;
            songs.set(id, song);
            return id;
        },
        get(id) { return songs.get(id) || null; },
        clear() { songs.clear(); }
    };
}

function makeSong(id, name, artist) {
    return {
        id,
        saavn_id: id,
        name,
        title: name,
        artist,
        primary_artists: artist,
        img: `https://cdn.example.com/art/${id}.jpg`,
        url: `https://cdn.example.com/audio/${id}.mp4`,
        duration: 210
    };
}

function loadAiHub(env, { state, ai, ui, jiosaavnAPI, dverse } = {}) {
    const songStore = createSongStore();
    const shelfStore = new Map();
    env.window.songStore = songStore;
    env.window.jiosaavnAPI = jiosaavnAPI || { searchSongs: async () => [] };
    env.window.dverse = dverse || { getSession: async () => ({ user: { id: 'user-123' } }) };
    env.window.ai = ai || {};
    env.window.ui = ui || { createCard: (s) => `<div class="scroll-card">${s.name}</div>` };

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
        state: state || { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], artistPlayCounts: {}, likedArtists: [], playlists: {} },
        songStore,
        shelfStore,
        ui: env.window.ui,
        utils: { escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') },
        player: { playDirect: () => {} },
        jiosaavnAPI: env.window.jiosaavnAPI
    });

    vm.runInContext(aiHubSource, context, { filename: 'ai-hub.js' });
    return { context, songStore, shelfStore };
}

test('Curated Home Shelves: promotes Your Mix to spotlight hero, falls back to first Daily Mix, and renders compact Daily Mixes carousel', async () => {
    const env = createTestEnvironment();
    let resolveYourMix;
    const yourMixPromise = new Promise((resolve) => { resolveYourMix = resolve; });

    const state = {
        playHistory: [
            makeSong('h1', 'Kesariya', 'Arijit Singh'),
            makeSong('h2', 'Zara Sa', 'Pritam'),
            makeSong('h3', 'Apna Bana Le', 'Sachin-Jigar')
        ],
        artistPlayCounts: {
            'Arijit Singh': 18,
            'Pritam': 12,
            'Sachin-Jigar': 9,
            'Shreya Ghoshal': 6
        },
        likedArtists: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [],
        playlists: {},
        queue: []
    };

    const { context } = loadAiHub(env, {
        state,
        ai: {
            fetchServerMixes: async (options) => {
                if (options.type === 'your-mix') return yourMixPromise;
                return [
                    {
                        key: 'daily-mix-1',
                        categoryTitle: 'Daily Mix 1',
                        title: 'Daily Mix 1',
                        description: 'Warm Hindi melodies',
                        songs: [
                            makeSong('dm1_1', 'Kesariya', 'Arijit Singh, Pritam'),
                            makeSong('dm1_2', 'Zara Sa', 'Pritam, KK'),
                            makeSong('dm1_3', 'Tum Hi Ho', 'Arijit Singh'),
                            makeSong('dm1_4', 'Channa Mereya', 'Arijit Singh')
                        ]
                    },
                    {
                        key: 'daily-mix-2',
                        categoryTitle: 'Daily Mix 2',
                        title: 'Daily Mix 2',
                        description: 'Acoustic evenings',
                        songs: [
                            makeSong('dm2_1', 'Apna Bana Le', 'Sachin-Jigar'),
                            makeSong('dm2_2', 'Tere Hawaale', 'Shreya Ghoshal')
                        ]
                    },
                    {
                        key: 'daily-mix-3',
                        categoryTitle: 'Daily Mix 3',
                        title: 'Daily Mix 3',
                        description: 'Upbeat energy',
                        songs: [
                            makeSong('dm3_1', 'Lover', 'Diljit Dosanjh'),
                            makeSong('dm3_2', 'Hass Hass', 'Diljit Dosanjh')
                        ]
                    }
                ];
            }
        }
    });

    await context.window.aiHome.renderAIHome(true);
    const container = env.document.getElementById('ai-hub-container');

    // Before Your Mix resolves: Daily Mix 1 is promoted to spotlight fallback, remaining 2 render in compact carousel
    assert.ok(container.innerHTML.includes('data-spotlight-mix="true"'), 'Spotlight hero must render before Your Mix resolves');
    assert.ok(container.innerHTML.includes('FEATURED MIX'), 'Spotlight hero must show FEATURED MIX label');
    assert.ok(container.innerHTML.includes('data-spotlight-preview-tracks="true"'), 'Spotlight hero must render 3-track preview strip');
    assert.ok(container.innerHTML.includes('data-daily-mixes-carousel="true"'), 'Compact Daily Mixes carousel must render');
    assert.equal((container.innerHTML.match(/data-daily-mix-card="true"/g) || []).length, 2, 'Remaining 2 Daily Mixes must render as compact cards');
    assert.ok(container.innerHTML.includes('data-artists-shelf="true"'), 'Artists You Listen To shelf must render when >= 3 artists exist');
    assert.equal((container.innerHTML.match(/data-artist-shelf-card="true"/g) || []).length, 4, 'All 4 tracked artists must render as circular cards');

    // Now resolve Your Mix: Your Mix takes spotlight and all 3 Daily Mixes appear in compact carousel
    resolveYourMix([{
        key: 'your-mix',
        title: 'Your Mix',
        description: 'Based on your recent listens and favorites',
        songs: [
            makeSong('ym_1', 'Raabta', 'Arijit Singh'),
            makeSong('ym_2', 'Sitaare', 'Arijit Singh'),
            makeSong('ym_3', 'Samjhawan', 'Arijit Singh')
        ]
    }]);
    await new Promise((r) => setTimeout(r, 20));

    assert.ok(container.innerHTML.includes('Your Mix'), 'Resolved Your Mix must appear in spotlight');
    assert.ok(container.innerHTML.includes('Raabta'), 'Your Mix preview track must render inside spotlight');
    assert.equal((container.innerHTML.match(/data-daily-mix-card="true"/g) || []).length, 3, 'All 3 Daily Mixes must appear in compact carousel once Your Mix resolves');
    assert.ok(container.innerHTML.includes('data-shelf-toggle="daily-mixes"'), 'Daily Mixes header must expose Show all button');
    assert.ok(container.innerHTML.includes('data-shelf-toggle="artists"'), 'Artists header must expose Show all button');
});

test('Curated Home Shelves: hides circular Artists You Listen To shelf when fewer than 3 tracked artists exist', async () => {
    const env = createTestEnvironment();
    const state = {
        playHistory: [makeSong('h1', 'Kesariya', 'Arijit Singh')],
        artistPlayCounts: {
            'Arijit Singh': 10,
            'Pritam': 5,
            'Unknown Artist': 99
        },
        likedArtists: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [],
        playlists: {}
    };

    const { context } = loadAiHub(env, {
        state,
        ai: {
            fetchServerMixes: async (options) => {
                if (options.type === 'your-mix') return [];
                return [{
                    key: 'daily-mix-1',
                    categoryTitle: 'Daily Mix 1',
                    title: 'Daily Mix 1',
                    songs: [makeSong('s1', 'Track 1', 'Arijit Singh'), makeSong('s2', 'Track 2', 'Pritam')]
                }];
            }
        }
    });

    assert.deepEqual(Array.from(context.window.aiHome.buildTopArtistsForHome()), [], 'Fewer than 3 valid tracked artists must return empty array');

    await context.window.aiHome.renderAIHome(true);
    const container = env.document.getElementById('ai-hub-container');
    assert.equal(container.innerHTML.includes('data-artists-shelf="true"'), false, 'Artists shelf must be hidden when < 3 tracked artists exist');
});

test('Curated Home Shelves: circular artist cards wire clicks to ui.openArtist and play buttons to playContext', async () => {
    const env = createTestEnvironment();
    const state = {
        playHistory: [
            { ...makeSong('h1', 'Kesariya', 'Arijit Singh'), artistId: 'art_arijit' },
            makeSong('h2', 'Zara Sa', 'Pritam'),
            makeSong('h3', 'Apna Bana Le', 'Sachin-Jigar')
        ],
        artistPlayCounts: {
            'Arijit Singh': 20,
            'Pritam': 15,
            'Sachin-Jigar': 10
        },
        likedArtists: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [],
        playlists: {}
    };

    const { context } = loadAiHub(env, {
        state,
        ai: {
            fetchServerMixes: async (options) => {
                if (options.type === 'your-mix') return [];
                return [{
                    key: 'daily-mix-1',
                    title: 'Daily Mix 1',
                    songs: [makeSong('s1', 'Track 1', 'Arijit Singh'), makeSong('s2', 'Track 2', 'Pritam')]
                }];
            }
        }
    });

    await context.window.aiHome.renderAIHome(true);
    const container = env.document.getElementById('ai-hub-container');
    assert.ok(container.innerHTML.includes("ui.openArtist('art_arijit', 'Arijit Singh')"), 'Artist card click must wire to ui.openArtist');
    assert.ok(container.innerHTML.includes("playContext('artist', 'art_arijit', 'Arijit Singh')"), 'Artist play button must wire to playContext');
    assert.ok(container.innerHTML.includes('rounded-full'), 'Artist portraits must be circular');
});

test('Curated Home Shelves: toggleShelfExpand expands and collapses Home shelves with Show all / Show less and aria-expanded', () => {
    const env = createTestEnvironment();
    const makeClassList = (initial = []) => {
        const set = new Set(initial);
        return {
            add: (...c) => c.forEach((x) => set.add(x)),
            remove: (...c) => c.forEach((x) => set.delete(x)),
            contains: (c) => set.has(c),
            toggle: (c, force) => {
                const on = typeof force === 'boolean' ? force : !set.has(c);
                if (on) set.add(c);
                else set.delete(c);
                return on;
            }
        };
    };

    const wrapper = { classList: makeClassList(['relative', 'group/track']) };
    const trendingGrid = {
        id: 'trending-grid',
        classList: makeClassList(['horizontal-scroll']),
        parentNode: wrapper,
        closest: () => wrapper
    };
    const btnAttrs = {};
    const triggerBtn = {
        textContent: 'Show all',
        setAttribute: (k, v) => { btnAttrs[k] = v; }
    };

    const origGetEl = env.document.getElementById.bind(env.document);
    env.document.getElementById = (id) => (id === 'trending-grid' ? trendingGrid : origGetEl(id));

    const { context } = loadAiHub(env);

    const expanded = context.window.aiHome.toggleShelfExpand('trending', triggerBtn);
    assert.equal(expanded, true);
    assert.equal(trendingGrid.classList.contains('home-shelf-expanded'), true);
    assert.equal(wrapper.classList.contains('is-shelf-expanded'), true);
    assert.equal(btnAttrs['aria-expanded'], 'true');
    assert.equal(triggerBtn.textContent, 'Show less');

    const collapsed = context.window.aiHome.toggleShelfExpand('trending', triggerBtn);
    assert.equal(collapsed, false);
    assert.equal(trendingGrid.classList.contains('home-shelf-expanded'), false);
    assert.equal(wrapper.classList.contains('is-shelf-expanded'), false);
    assert.equal(btnAttrs['aria-expanded'], 'false');
    assert.equal(triggerBtn.textContent, 'Show all');
});

test('Curated Home Shelves: renderSkeletons renders spotlight, compact mix carousel, and circular artist placeholders', async () => {
    const env = createTestEnvironment();
    let releaseFetch;
    const pending = new Promise((r) => { releaseFetch = r; });

    const { context } = loadAiHub(env, {
        ai: {
            fetchServerMixes: () => pending
        }
    });

    const renderPromise = context.window.aiHome.renderAIHome(true);
    await new Promise((r) => setTimeout(r, 10));

    const container = env.document.getElementById('ai-hub-container');
    assert.ok(container.innerHTML.includes('data-skeleton="spotlight"'), 'Loading state must render spotlight skeleton');
    assert.ok(container.innerHTML.includes('data-skeleton="daily-mixes"'), 'Loading state must render compact Daily Mixes skeleton');
    assert.ok(container.innerHTML.includes('data-skeleton="artists"'), 'Loading state must render circular Artists skeleton');
    assert.ok(container.innerHTML.includes('rounded-full bg-white/10'), 'Artists skeleton must include circular placeholders');

    releaseFetch([]);
    await renderPromise;
});

test('Curated Home Shelves: index.html exposes Show all controls for Trending and Recently Played and mix rating controls in playlist view', () => {
    assert.ok(indexHtml.includes('data-shelf-toggle="trending"'), '#section-trending must expose Show all toggle');
    assert.ok(indexHtml.includes('data-shelf-toggle="recent"'), '#section-recent must expose Show all toggle');
    assert.ok(indexHtml.includes('id="playlist-mix-feedback"'), '#view-playlist must include mix feedback controls');
    assert.ok(stylesCss.includes('.horizontal-scroll.home-shelf-expanded'), 'styles.css must define expanded responsive grid styles');
    assert.ok(stylesCss.includes('.home-spotlight-card'), 'styles.css must define spotlight card styles');
    assert.ok(uiSource.includes("getElementById('playlist-mix-feedback')"), 'ui.openPlaylist must wire #playlist-mix-feedback');
});
