'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src', 'css', 'styles.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function createSongStore() {
    const store = {
        songs: new Map(),
        add: (song) => {
            if (!song) return null;
            const raw = song.saavn_id || song.id || song.url || null;
            const id = raw ? `song:${raw}` : `song_${store.songs.size}`;
            store.songs.set(id, song);
            return id;
        },
        get: (id) => store.songs.get(id),
        clear: () => store.songs.clear()
    };
    return store;
}

function makeSong(id, name, artist, album = '', year = '2025') {
    return {
        id,
        name,
        artist,
        album: album || `${name} EP`,
        albumId: `alb_${id}`,
        year,
        img: `https://cdn.example.com/art/${id}.jpg`,
        url: `https://cdn.example.com/audio/${id}.mp4`
    };
}

function loadAiHub(env, { state, ai, uiOverrides = {} }) {
    const songStore = createSongStore();
    env.window.songStore = songStore;
    const cloudLibrary = { session: { user: { id: 'signed-in-user', user_metadata: { full_name: 'Alex Mercer' } } } };
    env.window.dverse = { getSession: async () => cloudLibrary.session };
    env.window.cloudLibrary = cloudLibrary;
    env.window.ai = ai;

    const ui = {
        createCard: (song) => `<div class="scroll-card sc-card"><img src="${song.img}" class="w-full h-full object-cover sc-art-img" /><div class="marquee-container w-full"><h3 class="marquee-text">${song.name}</h3></div></div>`,
        openGeneratedPlaylist: () => {},
        showToast: () => {},
        ...uiOverrides
    };
    env.window.ui = ui;

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        cloudLibrary,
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
        FALLBACK_ART: 'assets/DTunes.svg',
        state,
        songStore,
        ui,
        utils: {
            escapeHtml: (s) => String(s ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),
            escapeJs: (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        },
        player: { playDirect: () => {} },
        jiosaavnAPI: { searchSongs: async () => [] }
    });

    vm.runInContext(aiHubSource, context);
    return { songStore, context };
}

test('Signed-in Home renders varied Spotify-parity sections and card layouts', async () => {
    const env = createTestEnvironment();
    const state = {
        playHistory: [
            makeSong('h1', 'After Hours', 'The Weeknd', 'After Hours', '2020'),
            makeSong('h2', 'Kesariya', 'Arijit Singh', 'Brahmastra', '2022')
        ],
        likedIds: [makeSong('l1', 'Blinding Lights', 'The Weeknd', 'After Hours', '2020')],
        likedArtists: [{ id: 'art_1', name: 'The Weeknd', img: 'https://cdn.example.com/art/weeknd.jpg' }],
        artistPlayCounts: { 'The Weeknd': 12, 'Arijit Singh': 9 },
        playlists: {
            'Late Night Drive': [makeSong('p1', 'Nightcall', 'Kavinsky', 'OutRun', '2013')]
        },
        libraryIds: [],
        dislikedSongs: [],
        queue: []
    };

    const mixes = [
        {
            key: 'daily-mix-1',
            categoryTitle: 'Daily Mix 1',
            title: 'Daily Mix 1',
            description: 'Synthwave & modern R&B favorites.',
            styleIndex: 0,
            songs: [
                makeSong('s1', 'Starboy', 'The Weeknd', 'Starboy', '2016'),
                makeSong('s2', 'Midnight City', 'M83', 'Hurry Up', '2011'),
                makeSong('s3', 'Do I Wanna Know', 'Arctic Monkeys', 'AM', '2013'),
                makeSong('s4', 'Instant Crush', 'Daft Punk', 'RAM', '2013')
            ]
        },
        {
            key: 'discover-weekly',
            categoryTitle: 'Discover Weekly',
            title: 'Discover Weekly',
            description: 'Fresh finds picked for your ears.',
            styleIndex: 2,
            songs: [
                makeSong('s5', 'Tere Bina', 'A.R. Rahman', 'Guru', '2007'),
                makeSong('s6', 'Kun Faya Kun', 'Mohit Chauhan', 'Rockstar', '2011'),
                makeSong('s7', 'Yellow', 'Coldplay', 'Parachutes', '2000')
            ]
        }
    ];

    const { context } = loadAiHub(env, {
        state,
        ai: {
            fetchServerMixes: async (opts) => (opts.type === 'your-mix' ? [] : mixes)
        }
    });

    await context.window.aiHome.renderAIHome(true);
    const html = env.document.getElementById('ai-hub-container').innerHTML;

    // 1. Shortcuts / Quick-picks grid with Liked Songs, custom playlist, and mixes
    assert.ok(html.includes('data-home-section="shortcuts"'), 'Shortcuts grid section must render');
    assert.ok(html.includes('home-shortcuts-grid'), 'Shortcuts grid class must be present');
    assert.ok(html.includes('Liked Songs'), 'Liked Songs shortcut tile must render');
    assert.ok(html.includes('Late Night Drive'), 'User playlist shortcut tile must render');
    assert.ok(html.includes('Alex'), 'Personalized greeting must include user first name');

    // 2. Editorial Mix Cards shelf ("Made For You")
    assert.ok(html.includes('data-home-section="mixes"'), 'Made For You editorial mixes section must render');
    assert.ok(html.includes('Made For You'), 'Made For You heading must render');
    assert.ok(html.includes('home-mix-card'), 'Distinct editorial mix cards must render');
    assert.ok(html.includes('data-mix-feedback-btn="like"'), 'Mix like feedback button must be preserved');
    assert.ok(html.includes('data-mix-feedback-btn="dislike"'), 'Mix dislike feedback button must be preserved');

    // 3. Featured Mix Spotlight hero card with 3-track quick preview
    assert.ok(html.includes('data-home-section="spotlight"'), 'Featured spotlight section must render');
    assert.ok(html.includes('home-spotlight-card'), 'Spotlight card must render');
    assert.ok(html.includes('home-spotlight-track'), 'Spotlight interactive preview tracks must render');

    // 4. Compact stacked 3-row track columns ("Quick Picks")
    assert.ok(html.includes('data-home-section="quick-picks"'), 'Quick Picks compact track columns must render');
    assert.ok(html.includes('home-compact-col'), 'Compact stacked column layout must render');
    assert.ok(html.includes('home-compact-track'), 'Compact track rows must render');

    // 5. Circular Artist Cards shelf
    assert.ok(html.includes('data-home-section="artists"'), 'Circular artists section must render');
    assert.ok(html.includes('home-artist-card'), 'Circular artist cards must render');
    assert.ok(html.includes('ui.openArtist('), 'Artist cards must wire to ui.openArtist');

    // 6. Classic bezel-less Mezzotint track shelf
    assert.ok(html.includes('data-home-section="featured-tracks"'), 'Featured Mezzotint track shelf must render');
    assert.ok(html.includes('sc-card'), 'Signature Mezzotint song cards must render in track shelf');

    // 7. Albums & Releases shelf
    assert.ok(html.includes('data-home-section="releases"'), 'Albums & Releases section must render');
    assert.ok(html.includes('home-album-card'), 'Distinct release/album cards must render');
});

test('openMixPlaylist delegates to ui.openGeneratedPlaylist with mix title, songs, and cover', async () => {
    const env = createTestEnvironment();
    let opened = null;
    const { context } = loadAiHub(env, {
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], queue: [] },
        ai: {
            fetchServerMixes: async (opts) => (opts.type === 'your-mix' ? [] : [{
                key: 'daily-mix-1',
                categoryTitle: 'Midnight Synth',
                title: 'Midnight Synth',
                songs: [
                    makeSong('m1', 'Track A', 'Artist A'),
                    makeSong('m2', 'Track B', 'Artist B')
                ]
            }])
        },
        uiOverrides: {
            openGeneratedPlaylist: (title, songs, coverHtml) => {
                opened = { title, songs, coverHtml };
            }
        }
    });

    await context.window.aiHome.renderAIHome(true);
    context.window.aiHome.openMixPlaylist('pl_daily_0');

    assert.ok(opened, 'openMixPlaylist must invoke ui.openGeneratedPlaylist');
    assert.equal(opened.title, 'Midnight Synth');
    assert.equal(opened.songs.length, 2);
    assert.ok(opened.coverHtml.includes('<img'), 'Cover HTML must include collage artwork');
});

test('Signed-out guest Home renders full redesigned recommendations UI with public catalog mixes and subtle sign-in CTA', async () => {
    const env = createTestEnvironment();
    const songStore = createSongStore();
    env.window.songStore = songStore;
    const cloudLibrary = { session: null };
    env.window.dverse = { getSession: async () => null };
    env.window.cloudLibrary = cloudLibrary;
    env.window.ai = {};

    let openedMix = null;
    const ui = {
        createCard: (song) => `<div class="scroll-card sc-card"><img src="${song.img}" class="w-full h-full object-cover sc-art-img" /><div class="marquee-container w-full"><h3 class="marquee-text">${song.name}</h3></div></div>`,
        openGeneratedPlaylist: (title, songs, coverHtml) => { openedMix = { title, songs, coverHtml }; },
        showToast: () => {}
    };
    env.window.ui = ui;

    const trendingCatalog = [
        makeSong('t1', 'Starboy', 'The Weeknd', 'Starboy', '2016'),
        makeSong('t2', 'Kesariya', 'Arijit Singh', 'Brahmastra', '2022'),
        makeSong('t3', 'Levitating', 'Dua Lipa', 'Future Nostalgia', '2020'),
        makeSong('t4', 'Heat Waves', 'Glass Animals', 'Dreamland', '2020'),
        makeSong('t5', 'As It Was', 'Harry Styles', 'Harrys House', '2022'),
        makeSong('t6', 'Sunflower', 'Post Malone', 'Spider-Verse', '2018'),
        makeSong('t7', 'Midnight City', 'M83', 'Hurry Up', '2011'),
        makeSong('t8', 'Instant Crush', 'Daft Punk', 'RAM', '2013'),
        makeSong('t9', 'Yellow', 'Coldplay', 'Parachutes', '2000'),
        makeSong('t10', 'Kun Faya Kun', 'Mohit Chauhan', 'Rockstar', '2011'),
        makeSong('t11', 'Tere Bina', 'A.R. Rahman', 'Guru', '2007'),
        makeSong('t12', 'Nightcall', 'Kavinsky', 'OutRun', '2013')
    ];

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        cloudLibrary,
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
        FALLBACK_ART: 'assets/DTunes.svg',
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], playlists: {}, queue: [] },
        songStore,
        ui,
        utils: {
            escapeHtml: (s) => String(s ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),
            escapeJs: (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        },
        player: { playDirect: () => {} },
        jiosaavnAPI: {
            getTrending: async () => trendingCatalog,
            searchSongs: async () => []
        }
    });

    vm.runInContext(aiHubSource, context);
    await context.window.aiHome.renderAIHome(true);
    const html = env.document.getElementById('ai-hub-container').innerHTML;

    assert.ok(html.includes('data-daily-mixes-signin-strip="true"'), 'Subtle non-blocking sign-in CTA must remain visible');
    assert.ok(html.includes('data-home-section="shortcuts"'), 'Guest Shortcuts grid must render');
    assert.ok(html.includes('data-home-section="mixes"'), 'Guest Made For You editorial mixes must render');
    assert.ok(html.includes('home-mix-card'), 'Guest editorial mix cards must render');
    assert.ok(html.includes('data-home-section="spotlight"'), 'Guest Spotlight hero must render');
    assert.ok(html.includes('home-spotlight-track'), 'Guest Spotlight preview tracks must render');
    assert.ok(html.includes('data-home-section="quick-picks"'), 'Guest Quick Picks compact columns must render');
    assert.ok(html.includes('data-home-section="artists"'), 'Guest Circular Artist cards must render');
    assert.ok(html.includes('data-home-section="featured-tracks"'), 'Guest Mezzotint track shelves must render');
    assert.ok(html.includes('data-home-section="releases"'), 'Guest Releases For You must render');

    context.window.aiHome.openMixPlaylist('pl_daily_0');
    assert.ok(openedMix && openedMix.songs.length >= 2, 'Guest must be able to open and interact with curated mixes');
});

test('Home redesign CSS and index.html headers include responsive Mezzotint classes', () => {
    assert.ok(stylesCss.includes('.home-shortcuts-grid'), 'styles.css must define .home-shortcuts-grid');
    assert.ok(stylesCss.includes('.home-mix-card'), 'styles.css must define .home-mix-card');
    assert.ok(stylesCss.includes('.home-spotlight-card'), 'styles.css must define .home-spotlight-card');
    assert.ok(stylesCss.includes('.home-compact-col'), 'styles.css must define .home-compact-col');
    assert.ok(stylesCss.includes('.home-artist-card'), 'styles.css must define .home-artist-card');
    assert.ok(stylesCss.includes('.home-album-card'), 'styles.css must define .home-album-card');
    assert.ok(indexHtml.includes('class="home-section-eyebrow">CHARTS</span>'), 'index.html Trending header must use contextual eyebrow');
    assert.ok(indexHtml.includes('class="home-section-eyebrow">JUMP BACK IN</span>'), 'index.html Recently Played header must use contextual eyebrow');
});

test('Signed-out guest Home renders visible fallback and retry UI when catalog API returns empty or fails', async () => {
    const env = createTestEnvironment();
    const songStore = createSongStore();
    env.window.songStore = songStore;
    const cloudLibrary = { session: null };
    env.window.dverse = { getSession: async () => { throw new Error('Bridge unreachable'); } };
    env.window.cloudLibrary = cloudLibrary;
    env.window.ai = {};

    const ui = {
        createCard: (song) => `<div class="scroll-card sc-card">${song.name}</div>`,
        openGeneratedPlaylist: () => {},
        showToast: () => {}
    };
    env.window.ui = ui;

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        cloudLibrary,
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
        FALLBACK_ART: 'assets/DTunes.svg',
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], playlists: {}, queue: [] },
        songStore,
        ui,
        utils: {
            escapeHtml: (s) => String(s ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),
            escapeJs: (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        },
        player: { playDirect: () => {} },
        jiosaavnAPI: {
            getTrending: async () => { throw new Error('HTTP 502'); },
            searchSongs: async () => []
        }
    });

    vm.runInContext(aiHubSource, context);
    await context.window.aiHome.renderAIHome(true);
    const html = env.document.getElementById('ai-hub-container').innerHTML;

    assert.ok(html.includes('data-daily-mixes-signin-strip="true"'), 'Sign-in CTA strip must remain visible');
    assert.ok(html.includes('data-home-section="guest-fallback"'), 'Guest empty-catalog fallback section must render');
    assert.ok(html.includes('data-guest-mix-retry="true"'), 'Retry button must render so guest Home is never blank');
});

test('Guest Home accepts same-origin stream-proxy URLs and Vercel dist headers do not lock stale unhashed bundles', async () => {
    const env = createTestEnvironment();
    const songStore = createSongStore();
    env.window.songStore = songStore;
    const cloudLibrary = { session: null };
    env.window.dverse = { getSession: async () => null };
    env.window.cloudLibrary = cloudLibrary;
    env.window.ai = {};
    env.window.ui = {
        createCard: (song) => `<div class="scroll-card sc-card">${song.name}</div>`,
        openGeneratedPlaylist: () => {},
        showToast: () => {}
    };

    const proxySongs = [
        { ...makeSong('p1', 'Proxy Song 1', 'Artist 1'), url: '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2F1.mp4' },
        { ...makeSong('p2', 'Proxy Song 2', 'Artist 2'), url: '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2F2.mp4' },
        { ...makeSong('p3', 'Proxy Song 3', 'Artist 3'), url: '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2F3.mp4' },
        { ...makeSong('p4', 'Proxy Song 4', 'Artist 4'), url: '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2F4.mp4' }
    ];

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        cloudLibrary,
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
        FALLBACK_ART: 'assets/DTunes.svg',
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], playlists: {}, queue: [] },
        songStore,
        ui: env.window.ui,
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? '')
        },
        player: { playDirect: () => {} },
        jiosaavnAPI: {
            getTrending: async () => proxySongs,
            searchSongs: async () => []
        }
    });

    vm.runInContext(aiHubSource, context);
    await context.window.aiHome.renderAIHome(true);
    const html = env.document.getElementById('ai-hub-container').innerHTML;
    assert.ok(html.includes('data-home-section="mixes"'), 'Guest mixes must accept stream-proxy track URLs');

    const vercelConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    const distRule = (vercelConfig.headers || []).find((h) => h.source === '/dist/(.*)');
    const ccHeader = distRule && (distRule.headers || []).find((h) => h.key.toLowerCase() === 'cache-control');
    assert.ok(ccHeader, 'vercel.json must define Cache-Control for /dist/(.*)');
    assert.ok(!/immutable/i.test(ccHeader.value), 'Unhashed /dist/(.*) bundles must not use immutable Cache-Control');
    assert.ok(indexHtml.includes('dist/app.min.js?v=1.5.8'), 'index.html must reference bumped dist/app.min.js?v=1.5.8');
});

