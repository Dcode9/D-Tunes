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

test('Guest/unauthenticated visitors immediately see full redesigned Home recommendations with subtle sign-in strip', async () => {
    const env = createTestEnvironment();
    const songStore = createSongStore();
    env.window.songStore = songStore;
    const cloudLibrary = { session: null };
    env.window.dverse = { getSession: async () => null };
    env.window.cloudLibrary = cloudLibrary;
    env.window.ai = {};

    const trendingSongs = [
        makeSong('g1', 'Starboy', 'The Weeknd', 'Starboy', '2016'),
        makeSong('g2', 'Levitating', 'Dua Lipa', 'Future Nostalgia', '2020'),
        makeSong('g3', 'Kesariya', 'Arijit Singh', 'Brahmastra', '2022'),
        makeSong('g4', 'Heat Waves', 'Glass Animals', 'Dreamland', '2020'),
        makeSong('g5', 'Midnight City', 'M83', 'Hurry Up', '2011'),
        makeSong('g6', 'Get Lucky', 'Daft Punk', 'RAM', '2013')
    ];

    const searchMap = {
        chill: [
            makeSong('c1', 'Sunset Lover', 'Petit Biscuit', 'Presence', '2017'),
            makeSong('c2', 'Snowfall', 'Oneheart', 'Snowfall', '2022'),
            makeSong('c3', 'Apocalypse', 'Cigarettes After Sex', 'CAS', '2017')
        ],
        acoustic: [
            makeSong('a1', 'Riptide', 'Vance Joy', 'Dream Your Life Away', '2014'),
            makeSong('a2', 'Shallow', 'Lady Gaga', 'A Star Is Born', '2018'),
            makeSong('a3', 'Yellow', 'Coldplay', 'Parachutes', '2000')
        ],
        dance: [
            makeSong('d1', 'One More Time', 'Daft Punk', 'Discovery', '2001'),
            makeSong('d2', 'Titanium', 'David Guetta', 'Nothing but the Beat', '2011'),
            makeSong('d3', 'Wake Me Up', 'Avicii', 'True', '2013')
        ]
    };

    const jiosaavnAPI = {
        getTrending: async () => trendingSongs,
        searchSongs: async (query) => {
            const q = String(query || '').toLowerCase();
            if (q.includes('chill') || q.includes('lo-fi')) return searchMap.chill;
            if (q.includes('acoustic')) return searchMap.acoustic;
            return searchMap.dance;
        }
    };
    env.window.jiosaavnAPI = jiosaavnAPI;

    const ui = {
        createCard: (song) => `<div class="scroll-card sc-card"><img src="${song.img}" class="w-full h-full object-cover sc-art-img" /><div class="marquee-container w-full"><h3 class="marquee-text">${song.name}</h3></div></div>`,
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
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], queue: [] },
        songStore,
        ui,
        utils: {
            escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
            escapeJs: (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        },
        player: { playDirect: () => {} },
        jiosaavnAPI
    });

    vm.runInContext(aiHubSource, context);
    await context.window.aiHome.renderAIHome(false);

    const html = env.document.getElementById('ai-hub-container').innerHTML;
    assert.ok(html.includes('data-daily-mixes-signin-strip="true"'), 'Subtle non-blocking sign-in strip must be present for guests');
    assert.ok(html.includes('data-home-section="shortcuts"'), 'Guest Home must render Shortcuts grid');
    assert.ok(html.includes('data-home-section="mixes"'), 'Guest Home must render Made For You editorial mix cards');
    assert.ok(html.includes('home-mix-card'), 'Guest Home must render editorial mix cards');
    assert.ok(html.includes('data-home-section="spotlight"'), 'Guest Home must render Today Spotlight Hero');
    assert.ok(html.includes('data-home-section="quick-picks"'), 'Guest Home must render Quick Picks compact columns');
    assert.ok(html.includes('data-home-section="artists"'), 'Guest Home must render Circular Artist Cards');
    assert.ok(html.includes('data-home-section="featured-tracks"'), 'Guest Home must render Mezzotint Track Shelves');
    assert.ok(html.includes('data-home-section="releases"'), 'Guest Home must render Releases For You');
});

test('dverseClient and auth.html preserve safe Vercel preview origins for sign-in redirects and reject untrusted origins', async () => {
    const dverseSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'dverseClient.js'), 'utf8');
    const authHtml = fs.readFileSync(path.join(ROOT, 'auth.html'), 'utf8');
    const scriptMatches = [...authHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const authHtmlScript = scriptMatches[scriptMatches.length - 1][1];

    const previewOrigin = 'https://d-tunes-git-stitch-redesign-dcode9.vercel.app';
    const env = createTestEnvironment();
    env.window.dispatchEvent = () => true;
    env.window.location = {
        origin: previewOrigin,
        hostname: 'd-tunes-git-stitch-redesign-dcode9.vercel.app',
        protocol: 'https:',
        pathname: '/',
        search: '',
        hash: '',
        href: `${previewOrigin}/`
    };
    env.window.supabase = {
        createClient: () => ({
            auth: {
                getSession: async () => ({ data: { session: null }, error: null }),
                onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                signInWithOAuth: async () => ({ data: { url: 'https://accounts.google.com/o/oauth2/auth' }, error: null })
            }
        })
    };

    const dverseCtx = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        sessionStorage: env.sessionStorage,
        URL,
        URLSearchParams,
        CustomEvent: typeof CustomEvent !== 'undefined' ? CustomEvent : function CustomEvent(name, init) { this.type = name; this.detail = init?.detail; },
        Date,
        Map,
        Set,
        JSON,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        Promise,
        setTimeout,
        clearTimeout,
        console: { warn: () => {}, log: () => {}, error: () => {} }
    });
    vm.runInContext(dverseSource, dverseCtx);

    const dverse = dverseCtx.window.dverse;
    assert.equal(dverse.isAllowedAuthOrigin('https://tunes.d-verse.in'), true);
    assert.equal(dverse.isAllowedAuthOrigin(previewOrigin), true);
    assert.equal(dverse.isAllowedAuthOrigin('https://dtunes-preview-123.vercel.app'), true);
    assert.equal(dverse.isAllowedAuthOrigin('http://localhost:3000'), true);
    assert.equal(dverse.isAllowedAuthOrigin('http://127.0.0.1:49200'), true);
    assert.equal(dverse.isAllowedAuthOrigin('https://evil.example.com'), false);
    assert.equal(dverse.isAllowedAuthOrigin('https://other-app.vercel.app'), false);
    assert.equal(dverse.isAllowedAuthOrigin('https://tunes.d-verse.in.evil.com'), false);

    assert.equal(dverse.resolveAuthOrigin(previewOrigin), previewOrigin);
    assert.equal(dverse.resolveAuthOrigin('https://evil.example.com'), 'https://tunes.d-verse.in');
    assert.equal(dverse.authRedirectUrl(), `${previewOrigin}/`);

    await dverse.signInWithGoogle();
    assert.equal(
        env.window.location.href,
        `${previewOrigin}/auth.html?start=1&return_to=${encodeURIComponent(previewOrigin)}`,
        'signInWithGoogle on Vercel preview must navigate to preview /auth.html with return_to'
    );

    // Verify auth.html uses preview origin in Supabase OAuth redirectTo
    const makeEl = () => ({ textContent: '', href: '', hidden: false, classList: { add() {}, remove() {}, contains: () => false } });
    const els = {
        card: makeEl(), 'main-content': makeEl(), icon: makeEl(),
        title: makeEl(), desc: makeEl(), 'open-app-btn': makeEl(),
        'continue-web-btn': makeEl(), hint: makeEl()
    };
    let capturedRedirectTo = null;
    const authEnv = createTestEnvironment();
    const authWin = {
        location: {
            origin: previewOrigin,
            hostname: 'd-tunes-git-stitch-redesign-dcode9.vercel.app',
            pathname: '/auth.html',
            search: `?start=1&return_to=${encodeURIComponent(previewOrigin)}`,
            hash: '',
            href: `${previewOrigin}/auth.html?start=1&return_to=${encodeURIComponent(previewOrigin)}`,
            replace: () => {}
        },
        history: { replaceState: () => {} },
        supabase: {
            createClient: () => ({
                auth: {
                    signInWithOAuth: async ({ options }) => {
                        capturedRedirectTo = options.redirectTo;
                        return { data: { url: 'https://accounts.google.com/o/oauth2/auth' }, error: null };
                    }
                }
            })
        }
    };
    authWin.window = authWin;
    const authCtx = vm.createContext({
        window: authWin,
        document: {
            cookie: '',
            title: 'Signing in',
            readyState: 'complete',
            getElementById: (id) => els[id] || makeEl(),
            addEventListener: () => {}
        },
        navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        localStorage: authEnv.localStorage,
        sessionStorage: authEnv.sessionStorage,
        URL,
        URLSearchParams,
        TextEncoder,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        Date,
        Math,
        JSON,
        setTimeout,
        clearTimeout,
        console: { warn: () => {}, log: () => {}, error: () => {} }
    });
    vm.runInContext(authHtmlScript, authCtx);
    assert.ok(capturedRedirectTo && capturedRedirectTo.startsWith(`${previewOrigin}/auth.html?`), 'auth.html must set Supabase redirectTo to the Vercel preview origin');
    assert.ok(capturedRedirectTo.includes(`return_to=${encodeURIComponent(previewOrigin)}`), 'auth.html must preserve return_to for the Vercel preview origin');
});

test('Guest Home recovers immediately with visible retry card when catalog APIs fail or return empty', async () => {
    const env = createTestEnvironment();
    const songStore = createSongStore();
    env.window.songStore = songStore;
    const cloudLibrary = { session: null };
    env.window.dverse = { getSession: async () => null };
    env.window.cloudLibrary = cloudLibrary;

    let searchCalls = 0;
    let fallbackInvoked = 0;
    env.window.ai = {
        getFallbackPlaylists: () => {
            fallbackInvoked += 1;
            return [{ key: 'fb-1', title: 'Fallback', songs: [{ title: 'A', artist: 'B' }] }];
        }
    };
    const jiosaavnAPI = {
        getTrending: async () => [],
        searchSongs: async () => {
            searchCalls += 1;
            return [];
        }
    };
    env.window.jiosaavnAPI = jiosaavnAPI;
    const ui = {
        createCard: () => '',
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
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], queue: [] },
        songStore,
        ui,
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? ''),
            deduplicateSongs: (list) => list
        },
        player: { playDirect: () => {} },
        jiosaavnAPI
    });

    vm.runInContext(aiHubSource, context);
    await context.window.aiHome.renderAIHome(true);

    const html = env.document.getElementById('ai-hub-container').innerHTML;
    assert.ok(html.includes('Sign In to D\'Tunes'), 'Guest sign-in strip must still render when catalog fails');
    assert.ok(html.includes('data-guest-unavailable="true"'), 'Unavailable recovery card must render instead of blank container');
    assert.ok(html.includes('data-guest-retry="true"'), 'Guest retry button must render when catalog fails');
    assert.equal(fallbackInvoked, 0, 'Must not fire dozens of sequential fallback searches when catalog is completely unreachable');
    assert.ok(searchCalls <= 4, `Expected <= 4 bounded blueprint searches when catalog is down, got ${searchCalls}`);
});

test('Guest Home falls back cleanly when dverse.getSession throws and accepts relative stream-proxy song URLs', async () => {
    const env = createTestEnvironment();
    const songStore = createSongStore();
    env.window.songStore = songStore;
    const cloudLibrary = { session: null };
    env.window.dverse = {
        getSession: async () => {
            throw new Error('Auth bridge unavailable');
        }
    };
    env.window.cloudLibrary = cloudLibrary;
    env.window.ai = {};

    const proxySongs = [
        {
            id: 'px1',
            name: 'Proxy Track One',
            artist: 'Proxy Artist',
            album: 'Proxy Album',
            img: 'https://cdn.example.com/art/px1.jpg',
            url: '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2Fpx1.mp4'
        },
        {
            id: 'px2',
            name: 'Proxy Track Two',
            artist: 'Proxy Artist Two',
            album: 'Proxy Album',
            img: 'https://cdn.example.com/art/px2.jpg',
            url: '/api/catalog/stream-proxy?url=https%3A%2F%2Faac.saavncdn.com%2Fpx2.mp4'
        }
    ];
    const jiosaavnAPI = {
        getTrending: async () => proxySongs,
        searchSongs: async () => proxySongs
    };
    env.window.jiosaavnAPI = jiosaavnAPI;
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
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], queue: [] },
        songStore,
        ui,
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? ''),
            deduplicateSongs: (list) => list
        },
        player: { playDirect: () => {} },
        jiosaavnAPI
    });

    vm.runInContext(aiHubSource, context);
    await context.window.aiHome.renderAIHome(true);

    const html = env.document.getElementById('ai-hub-container').innerHTML;
    assert.ok(html.includes('home-mix-card'), 'Guest Home must still render mixes when dverse.getSession throws');
    assert.ok(html.includes('Proxy Track One'), 'Relative /api/catalog/stream-proxy URLs must pass isPlayableApiSong');
});

test('vercel.json does not cache unhashed /dist bundles as immutable and index.html bumps bundle query versions', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    const distHeaderRule = (vercelConfig.headers || []).find((rule) => rule.source === '/dist/(.*)');
    assert.ok(distHeaderRule, 'vercel.json must define headers for /dist/(.*)');
    const cacheControl = (distHeaderRule.headers || []).find((h) => h.key.toLowerCase() === 'cache-control');
    assert.ok(cacheControl, '/dist/(.*) rule must define Cache-Control');
    assert.ok(!/immutable/i.test(cacheControl.value), '/dist/(.*) must not use immutable on unhashed filenames so Vercel previews never serve stale bundles');
    assert.ok(indexHtml.includes('dist/app.min.js?v=1.5.8'), 'index.html must reference bumped dist/app.min.js?v=1.5.8');
    assert.ok(indexHtml.includes('dist/app.min.css?v=1.5.7'), 'index.html must reference bumped dist/app.min.css?v=1.5.7');
});

