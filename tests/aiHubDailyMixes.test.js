const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const aiHubPath = path.join(ROOT, 'src', 'js', 'ai-hub.js');
const aiHubSource = fs.readFileSync(aiHubPath, 'utf8');

// Mirror of the songStore contract defined in src/js/state.js: it exposes
// add/get/clear only — it is NOT a Map, so .set() must never be called on it.
function createRealShapedSongStore() {
    const store = {
        songs: new Map(),
        counter: 0,
        order: [],
        maxEntries: 5000,
        add: (song) => {
            if (!song) return null;
            const raw = song.saavn_id || song.id || song.songid || song.perma_url || song.url || null;
            const kind = (song.type === 'album' || song.type === 'artist' || song.type === 'playlist' || song.type === 'show' || song.type === 'episode') ? song.type : 'song';
            const id = raw ? `${kind}:${raw}` : `song_${store.counter++}`;
            if (!store.songs.has(id)) {
                store.order.push(id);
                if (store.order.length > store.maxEntries) {
                    const oldest = store.order.shift();
                    if (oldest !== id) store.songs.delete(oldest);
                }
            }
            store.songs.set(id, song);
            return id;
        },
        get: (id) => store.songs.get(id),
        clear: () => { store.songs.clear(); store.order.length = 0; store.counter = 0; }
    };
    return store;
}

function loadAiHub(env, { jiosaavnAPI, state, ui, ai }) {
    const songStore = createRealShapedSongStore();
    env.window.songStore = songStore;
    env.window.jiosaavnAPI = jiosaavnAPI;
    env.window.dverse = { getSession: async () => ({ user: { id: 'test-user' } }) };
    env.window.ai = ai;

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON,
        Map,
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
        utils: { escapeHtml: (s) => String(s ?? '') },
        player: { playDirect: () => {} },
        jiosaavnAPI
    });

    vm.runInContext(aiHubSource, context);
    assert.ok(context.window.aiHome, 'ai-hub.js must expose window.aiHome');
    return { songStore, context };
}

function makeSong(query, n) {
    const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    return {
        id: `saavn_${slug}_${n}`,
        name: query,
        artist: 'Artist ' + n,
        img: `https://cdn.example.com/art/${slug}_${n}.jpg`,
        url: `https://cdn.example.com/audio/${slug}_${n}.mp4`
    };
}

test('Made For You: ai-hub never calls songStore.set (interface is add/get/clear)', () => {
    assert.equal(/window\.songStore\.set\(/.test(aiHubSource), false,
        'ai-hub.js must not call window.songStore.set — songStore exposes add/get/clear only');
    assert.ok(aiHubSource.includes('window.songStore.add('),
        'ai-hub.js must cache hydrated songs through window.songStore.add');
});

test('Made For You: searchTrackData returns valid tracks and caches them without throwing', async () => {
    const env = createTestEnvironment();
    const { songStore, context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, 1)]
        },
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] },
        ui: { createCard: () => '' }
    });

    const song = await context.window.aiHome.searchTrackData('Kesariya', 'Arijit Singh');

    assert.ok(song, 'A playable track with genuine artwork must be returned (not swallowed by a TypeError)');
    assert.equal(song.url, 'https://cdn.example.com/audio/kesariya_arijit_singh_1.mp4');
    assert.equal(songStore.songs.size, 1, 'Hydrated song must be registered in songStore via add()');
    assert.equal(songStore.get(`song:${song.id}`).name, 'Kesariya Arijit Singh', 'Song must be retrievable by its namespaced store id');
});

test('Made For You: tracks failing audio/artwork validation are rejected', async () => {
    const env = createTestEnvironment();
    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async () => ([{ id: 'bad_1', name: 'Bad', artist: 'None', img: 'assets/DTunes.svg', url: 'https://cdn.example.com/bad.mp4' }])
        },
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] },
        ui: { createCard: () => '' }
    });

    const song = await context.window.aiHome.searchTrackData('No Artwork', 'Nobody');
    assert.equal(song, null, 'Fallback artwork must disqualify a track');
});

test('Made For You: renderAIHome renders hydrated shelves end-to-end', async () => {
    const env = createTestEnvironment();
    const state = { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] };
    let searchCount = 0;

    const { songStore, context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: {
            createCard: (song) => `<div class="scroll-card glass-panel p-3 rounded-xl"><img src="${song.img}" class="w-full h-full object-cover" /><div class="marquee-container w-full"><h3 class="marquee-text">${song.name}</h3></div></div>`
        },
        ai: {
            generateCustomPlaylists: async () => ([{
                categoryTitle: 'Golden Hour',
                title: 'Golden Hour',
                description: 'Warm evening favourites',
                styleIndex: 0,
                songs: [
                    { title: 'Song One', artist: 'Artist A' },
                    { title: 'Song Two', artist: 'Artist B' }
                ]
            }])
        }
    });

    await context.window.aiHome.renderAIHome(true);

    const container = env.document.getElementById('ai-hub-container');
    assert.ok(container.innerHTML.includes('Made For You'), 'Header must render');
    assert.ok(container.innerHTML.includes('Golden Hour'), 'Hydrated daily mix must render');
    assert.ok(container.innerHTML.includes('Song One'), 'Valid songs must render as cards');
    assert.ok(songStore.songs.size >= 2, 'Every hydrated song must be registered in songStore');
    assert.ok(container.innerHTML.includes("window.aiHome.openDailyMixPreview('pl_daily_0')"), 'Card click must open Daily Mix preview');
    assert.ok(container.innerHTML.includes('data-daily-mix-save="pl_daily_0"'), 'Card footer must include a Save button');
});

test('Made For You: openDailyMixPreview passes transient Daily Mix object with 2x2 collage and back-to-home option to ui.openPlaylist', async () => {
    const env = createTestEnvironment();
    const state = { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], playlists: {} };
    let searchCount = 0;
    let openedArgs = null;

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: {
            createCard: () => '',
            openPlaylist: (mix, opts) => { openedArgs = { mix, opts }; }
        },
        ai: {
            generateCustomPlaylists: async () => ([{
                categoryTitle: 'Late Night Chill',
                title: 'Daily Mix 1',
                description: 'Soft atmospheric tracks',
                styleIndex: 0,
                songs: [
                    { title: 'Midnight Echoes', artist: 'Luna' },
                    { title: 'Velvet Horizon', artist: 'Kairo' }
                ]
            }])
        }
    });

    await context.window.aiHome.renderAIHome(true);
    context.window.aiHome.openDailyMixPreview('pl_daily_0');

    assert.ok(openedArgs, 'ui.openPlaylist must be called');
    assert.equal(openedArgs.mix.isDailyMix, true);
    assert.equal(openedArgs.mix.categoryTitle, 'Late Night Chill');
    assert.equal(openedArgs.mix.description, 'Soft atmospheric tracks');
    assert.equal(openedArgs.mix.songs.length, 2);
    assert.equal(openedArgs.mix.collageArts.length, 4);
    assert.equal(openedArgs.opts.backView, 'home');
});

test('Made For You: playEntirePlaylist preserves track 1 in state.queue and clears state.userQueue before playDirect', async () => {
    const env = createTestEnvironment();
    const state = {
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [],
        queue: [{ id: 'stale_q' }],
        userQueue: [{ id: 'stale_user_q' }],
        idx: 3
    };
    let searchCount = 0;
    let queueAtPlayDirect = null;
    let userQueueAtPlayDirect = null;
    let idxAtPlayDirect = null;
    let playedTrack = null;

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: { createCard: () => '', renderQueue: () => {}, showToast: () => {} },
        ai: {
            generateCustomPlaylists: async () => ([{
                title: 'Daily Mix 1',
                songs: [
                    { title: 'Track One', artist: 'A' },
                    { title: 'Track Two', artist: 'B' },
                    { title: 'Track Three', artist: 'C' }
                ]
            }])
        }
    });

    context.player.playDirect = (track) => {
        playedTrack = track;
        queueAtPlayDirect = [...state.queue];
        userQueueAtPlayDirect = [...state.userQueue];
        idxAtPlayDirect = state.idx;
    };

    await context.window.aiHome.renderAIHome(true);
    context.window.aiHome.playEntirePlaylist('pl_daily_0');

    assert.ok(playedTrack, 'playDirect must be called');
    assert.equal(queueAtPlayDirect.length, 3, 'All 3 tracks including track 1 must be in state.queue before playDirect');
    assert.equal(queueAtPlayDirect[0].id, playedTrack.id, 'Track 1 must be at index 0 in state.queue');
    assert.equal(userQueueAtPlayDirect.length, 0, 'state.userQueue must be cleared before playDirect');
    assert.equal(idxAtPlayDirect, 0, 'state.idx must be 0 before playDirect');
});

test('Made For You: shufflePlayPlaylist enables shuffle across full queue and clears userQueue', async () => {
    const env = createTestEnvironment();
    const state = {
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [],
        queue: [],
        userQueue: [{ id: 'stale_user_q' }],
        shuffle: false,
        idx: 0
    };
    let searchCount = 0;
    let playedTrack = null;

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: { createCard: () => '', renderQueue: () => {}, updateShuffleBtn: () => {}, showToast: () => {} },
        ai: {
            generateCustomPlaylists: async () => ([{
                title: 'Daily Mix 1',
                songs: [
                    { title: 'Track One', artist: 'A' },
                    { title: 'Track Two', artist: 'B' },
                    { title: 'Track Three', artist: 'C' }
                ]
            }])
        }
    });

    context.player.playDirect = (track) => { playedTrack = track; };

    await context.window.aiHome.renderAIHome(true);
    context.window.aiHome.shufflePlayPlaylist('pl_daily_0');

    assert.equal(state.shuffle, true, 'state.shuffle must be enabled');
    assert.equal(state.queue.length, 3, 'Full mix must populate state.queue');
    assert.equal(state.userQueue.length, 0, 'state.userQueue must be cleared');
    assert.equal(state.shuffledOrder.length, 3, 'state.shuffledOrder must include all tracks');
    assert.equal(state.idx, state.shuffledOrder[0], 'state.idx must match first shuffled index');
    assert.equal(playedTrack.id, state.queue[state.idx].id, 'playDirect must play the first shuffled track');
});

test('Made For You: savePlaylistToLibrary persists snapshots, calls cloudLibrary.savePlaylist, and appends date suffix on title collision', async () => {
    const env = createTestEnvironment();
    const cloudSaved = [];
    let renderPlaylistsCalls = 0;
    const state = {
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [],
        playlists: {
            'Daily Mix 1': [{ id: 'old_day_song', name: 'Old Song', artist: 'Old Artist' }]
        }
    };
    env.window.cloudLibrary = {
        savePlaylist: (name) => cloudSaved.push(name)
    };
    let searchCount = 0;

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: {
            createCard: () => '',
            renderPlaylists: () => { renderPlaylistsCalls++; },
            showToast: () => {}
        },
        ai: {
            generateCustomPlaylists: async () => ([{
                title: 'Daily Mix 1',
                songs: [
                    { title: 'Fresh Song 1', artist: 'A' },
                    { title: 'Fresh Song 2', artist: 'B' }
                ]
            }])
        }
    });

    await context.window.aiHome.renderAIHome(true);
    const savedName = context.window.aiHome.savePlaylistToLibrary('pl_daily_0');

    assert.ok(savedName && savedName.startsWith('Daily Mix 1 ('), 'Conflicting playlist name must receive a date suffix');
    assert.equal(state.playlists['Daily Mix 1'][0].id, 'old_day_song', 'Existing playlist must not be overwritten');
    assert.equal(state.playlists[savedName].length, 2, 'New saved mix must store all tracks');
    assert.deepEqual(cloudSaved, [savedName], 'cloudLibrary.savePlaylist must be called with the saved name');
    assert.equal(renderPlaylistsCalls, 1, 'ui.renderPlaylists must refresh Library list');
    const persisted = JSON.parse(env.localStorage.getItem('playlists'));
    assert.equal(persisted[savedName].length, 2, 'Saved playlist must be persisted to localStorage');

    // Saving the exact same mix again should not create another duplicate
    const secondSaveName = context.window.aiHome.savePlaylistToLibrary('pl_daily_0');
    assert.equal(secondSaveName, savedName, 'Re-saving the same mix must return the existing saved name');
    assert.equal(cloudSaved.length, 1, 'Re-saving the same mix must not duplicate cloud saves');
});

test('Made For You: empty results and thrown errors keep Made For You header and Retry control visible', async () => {
    const env = createTestEnvironment();
    const state = { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] };

    const { context } = loadAiHub(env, {
        jiosaavnAPI: { searchSongs: async () => [] },
        state,
        ui: { createCard: () => '' },
        ai: {
            generateCustomPlaylists: async () => []
        }
    });

    await context.window.aiHome.renderAIHome(true);
    const container = env.document.getElementById('ai-hub-container');
    assert.ok(container.innerHTML.includes('Made For You'), 'Header must stay visible on empty results');
    assert.ok(container.innerHTML.includes('Refresh Daily Mixes'), 'Refresh button must stay visible on empty results');
    assert.ok(container.innerHTML.includes('data-daily-mix-retry="true"'), 'Inline Retry button must render on empty results');

    // Simulate thrown error
    context.window.ai.generateCustomPlaylists = async () => { throw new Error('Network down'); };
    await context.window.aiHome.renderAIHome(true);
    assert.ok(container.innerHTML.includes('Made For You'), 'Header must stay visible on thrown error');
    assert.ok(container.innerHTML.includes('Refresh Daily Mixes'), 'Refresh button must stay visible on thrown error');
    assert.ok(container.innerHTML.includes('data-daily-mix-retry="true"'), 'Inline Retry button must render on thrown error');
});

test('Made For You: hydrateApiSongs drops tracks matching state.dislikedSongs by ID or title', async () => {
    const env = createTestEnvironment();
    const state = {
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [
            { id: 'saavn_blocked_1', name: 'Blocked Track', artist: 'Artist X' },
            'jiosaavn://saavn_blocked_2',
            { id: 'other_id', title: 'Disliked Ballad' }
        ]
    };

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => {
                if (query.includes('Search Blocked')) {
                    return [{
                        id: 'saavn_blocked_2',
                        name: 'Search Blocked',
                        artist: 'Artist Y',
                        img: 'https://cdn.example.com/art/sb.jpg',
                        url: 'https://cdn.example.com/audio/sb.mp4'
                    }];
                }
                return [makeSong(query, 9)];
            }
        },
        state,
        ui: { createCard: () => '' }
    });

    const hydrated = await context.window.aiHome.hydrateApiSongs([
        {
            id: 'saavn_blocked_1',
            name: 'Blocked Track',
            artist: 'Artist X',
            img: 'https://cdn.example.com/art/b1.jpg',
            url: 'https://cdn.example.com/audio/b1.mp4'
        },
        {
            id: 'different_id',
            name: 'Disliked Ballad (Official Video)',
            artist: 'Artist Z',
            img: 'https://cdn.example.com/art/b3.jpg',
            url: 'https://cdn.example.com/audio/b3.mp4'
        },
        {
            title: 'Search Blocked',
            artist: 'Artist Y'
        },
        {
            id: 'saavn_good_1',
            name: 'Allowed Track',
            artist: 'Good Artist',
            img: 'https://cdn.example.com/art/good.jpg',
            url: 'https://cdn.example.com/audio/good.mp4'
        }
    ]);

    assert.equal(hydrated.length, 1);
    assert.equal(hydrated[0].id, 'saavn_good_1');
});

test('Made For You: renderAIHome drops disliked server mix tracks and renders without errors', async () => {
    const env = createTestEnvironment();
    const state = {
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        queue: [],
        dislikedSongs: [{ id: 'bad_server_1', name: 'Leaked Disliked Song', artist: 'Bad Artist' }]
    };

    const { context } = loadAiHub(env, {
        jiosaavnAPI: { searchSongs: async () => [] },
        state,
        ui: {
            createCard: (song) => `<div class="scroll-card">${song.name}</div>`
        },
        ai: {
            fetchServerMixes: async () => ([{
                key: 'daily-mix-1',
                categoryTitle: 'Daily Mix 1',
                title: 'Daily Mix 1',
                description: 'Personalized mix',
                styleIndex: 0,
                songs: [
                    {
                        id: 'bad_server_1',
                        name: 'Leaked Disliked Song',
                        artist: 'Bad Artist',
                        img: 'https://cdn.example.com/art/bad.jpg',
                        url: 'https://cdn.example.com/audio/bad.mp4'
                    },
                    {
                        id: 'good_server_1',
                        name: 'Clean Track One',
                        artist: 'Artist 1',
                        img: 'https://cdn.example.com/art/g1.jpg',
                        url: 'https://cdn.example.com/audio/g1.mp4'
                    },
                    {
                        id: 'good_server_2',
                        name: 'Clean Track Two',
                        artist: 'Artist 2',
                        img: 'https://cdn.example.com/art/g2.jpg',
                        url: 'https://cdn.example.com/audio/g2.mp4'
                    }
                ]
            }])
        }
    });

    await context.window.aiHome.renderAIHome(true);

    const container = env.document.getElementById('ai-hub-container');
    assert.ok(container.innerHTML.includes('Daily Mix 1'), 'Mix shelf must render');
    assert.ok(container.innerHTML.includes('Clean Track One'), 'Playable non-disliked track must render');
    assert.ok(container.innerHTML.includes('Clean Track Two'), 'Second playable non-disliked track must render');
    assert.ok(!container.innerHTML.includes('Leaked Disliked Song'), 'Disliked track must never render');
});

test('Settings view includes #preferred-language-select with catalog options wired to ui.updateSettings', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const settingsStart = html.indexOf('id="view-settings"');
    const settingsEnd = html.indexOf('id="view-reviews"');
    assert.ok(settingsStart !== -1 && settingsEnd > settingsStart, '#view-settings must exist in index.html');
    const settingsHtml = html.slice(settingsStart, settingsEnd);

    const qualityPos = settingsHtml.indexOf('id="setting-audio-quality"');
    const languagePos = settingsHtml.indexOf('id="preferred-language-select"');
    const eqPos = settingsHtml.indexOf('Equalizer Console');
    assert.ok(qualityPos !== -1, '#setting-audio-quality must exist in #view-settings');
    assert.ok(languagePos > qualityPos && languagePos < eqPos, '#preferred-language-select must sit below Audio Quality and above Equalizer Console');
    assert.ok(
        settingsHtml.includes(`onchange="ui.updateSettings('language', this.value)"`),
        '#preferred-language-select must wire onchange to ui.updateSettings'
    );
    assert.ok(settingsHtml.includes('<option value=""'), 'Must include empty-value default option');
    assert.ok(settingsHtml.includes('Any Language (Auto)'), 'Must include Any Language (Auto) label');

    const expectedLanguages = [
        'hindi', 'english', 'punjabi', 'tamil', 'telugu',
        'bengali', 'malayalam', 'kannada', 'marathi', 'gujarati'
    ];
    for (const lang of expectedLanguages) {
        assert.ok(
            settingsHtml.includes(`value="${lang}"`),
            `#preferred-language-select must include lowercase option value="${lang}"`
        );
    }
});

test('ui.updateSettings persists preferredLanguage, clears it when empty, and invalidates stale mix caches', () => {
    const env = createTestEnvironment();
    const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
    const state = {
        quality: 'high',
        discoverMixes: { 'chill-vibes': [{ id: 's1' }] },
        forYouSongs: [{ id: 's2' }],
        likedIds: [],
        libraryIds: [],
        playlists: []
    };
    let invalidatedInMemory = 0;
    env.window.aiHome = {
        invalidateDailyMixCache: () => { invalidatedInMemory += 1; }
    };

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
        FALLBACK_ART: 'assets/DTunes.svg',
        state,
        songStore: createRealShapedSongStore(),
        utils: { escapeHtml: (s) => String(s ?? ''), escapeJs: (s) => String(s ?? '') },
        deviceMode: { isMobileUI: () => false },
        player: { likeSong: () => {}, addNext: () => {}, addToQueue: () => {} }
    });

    vm.runInContext(uiSource, context, { filename: 'ui.js' });

    env.localStorage.setItem('dtunes_daily_mixes_cache_v1', JSON.stringify({ playlists: [{}] }));
    env.localStorage.setItem('dtunes_made_for_you_cache', JSON.stringify({ playlists: [{}] }));

    context.window.ui.updateSettings('language', 'hindi');

    assert.equal(env.localStorage.getItem('preferredLanguage'), 'hindi');
    assert.deepEqual(Object.keys(state.discoverMixes), []);
    assert.equal(state.forYouSongs.length, 0);
    assert.equal(env.localStorage.getItem('dtunes_daily_mixes_cache_v1'), null);
    assert.equal(env.localStorage.getItem('dtunes_made_for_you_cache'), null);
    assert.equal(invalidatedInMemory, 1);

    env.localStorage.setItem('dtunes_daily_mixes_cache_v1', JSON.stringify({ playlists: [{}] }));
    env.localStorage.setItem('dtunes_made_for_you_cache', JSON.stringify({ playlists: [{}] }));
    state.discoverMixes = { 'for-you': [{ id: 's3' }] };
    state.forYouSongs = [{ id: 's4' }];

    context.window.ui.updateSettings('language', '');

    assert.equal(env.localStorage.getItem('preferredLanguage'), null);
    assert.deepEqual(Object.keys(state.discoverMixes), []);
    assert.equal(state.forYouSongs.length, 0);
    assert.equal(env.localStorage.getItem('dtunes_daily_mixes_cache_v1'), null);
    assert.equal(env.localStorage.getItem('dtunes_made_for_you_cache'), null);
});

test('Made For You: Daily Mix and Your Mix server requests include selected language and omit it when Auto', async () => {
    const env = createTestEnvironment();
    const state = { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], queue: [] };
    const fetchCalls = [];
    let searchCount = 0;

    env.localStorage.setItem('preferredLanguage', 'telugu');

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: {
            createCard: (song) => `<div class="scroll-card">${song.name}</div>`
        },
        ai: {
            fetchServerMixes: async (options) => {
                fetchCalls.push(options);
                if (options.type === 'your-mix') {
                    return [{
                        key: 'your-mix',
                        title: 'Your Mix',
                        description: 'Telugu favorites',
                        songs: [makeSong('Telugu One', 1), makeSong('Telugu Two', 2)]
                    }];
                }
                return [{
                    key: 'daily-mix-1',
                    categoryTitle: 'Telugu Vibes',
                    title: 'Telugu Vibes',
                    description: 'Curated in Telugu',
                    songs: [makeSong('Daily One', 3), makeSong('Daily Two', 4)]
                }];
            }
        }
    });

    await context.window.aiHome.renderAIHome(true);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const dailyCall = fetchCalls.find((c) => !c.type);
    const yourMixCall = fetchCalls.find((c) => c.type === 'your-mix');
    assert.ok(dailyCall, 'Daily Mix request must be sent via fetchServerMixes');
    assert.ok(yourMixCall, 'Your Mix request must be sent via fetchServerMixes');
    assert.equal(dailyCall.language, 'telugu');
    assert.equal(yourMixCall.language, 'telugu');

    // Selecting Any Language (Auto) clears preferredLanguage and omits language from mix requests
    fetchCalls.length = 0;
    env.localStorage.removeItem('preferredLanguage');
    const selectEl = env.document.getElementById('preferred-language-select');
    if (selectEl) selectEl.value = '';

    await context.window.aiHome.renderAIHome(true);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const autoDailyCall = fetchCalls.find((c) => !c.type);
    const autoYourMixCall = fetchCalls.find((c) => c.type === 'your-mix');
    assert.ok(autoDailyCall, 'Daily Mix request must be sent in Auto mode');
    assert.ok(autoYourMixCall, 'Your Mix request must be sent in Auto mode');
    assert.equal('language' in autoDailyCall, false, 'Auto mode must not send language on Daily Mix request');
    assert.equal('language' in autoYourMixCall, false, 'Auto mode must not send language on Your Mix request');
});

function loadRealAi(env, { state }) {
    const aiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai.js'), 'utf8');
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
        Boolean,
        state
    });
    vm.runInContext(aiSource, context, { filename: 'ai.js' });
    assert.ok(context.window.ai && typeof context.window.ai.getLocalYourMix === 'function', 'ai.js must expose window.ai.getLocalYourMix');
    return context.window.ai;
}

test('Made For You: loadYourMix sends dislikedSongIds, negativeTitles, and sessionHistory to fetchServerMixes', async () => {
    const env = createTestEnvironment();
    const playHistory = Array.from({ length: 12 }, (_, idx) => ({
        id: `hist_${idx + 1}`,
        name: `History Song ${idx + 1}`,
        artist: `Artist ${idx + 1}`
    }));
    const state = {
        playHistory,
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [
            { id: 'dis_1', name: 'Bad Song One' },
            { saavn_id: 'dis_2', title: 'Bad Song Two' },
            'dis_str_3'
        ],
        queue: ['q_1']
    };
    const fetchCalls = [];
    let searchCount = 0;

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: {
            createCard: (song) => `<div class="scroll-card">${song.name}</div>`
        },
        ai: {
            fetchServerMixes: async (options) => {
                fetchCalls.push(options);
                if (options.type === 'your-mix') {
                    return [{
                        key: 'your-mix',
                        title: 'Your Mix',
                        description: 'Personalized picks',
                        songs: [makeSong('Mix One', 1), makeSong('Mix Two', 2)]
                    }];
                }
                return [{
                    key: 'daily-mix-1',
                    categoryTitle: 'Daily Vibes',
                    title: 'Daily Vibes',
                    description: 'Daily picks',
                    songs: [makeSong('Daily One', 3), makeSong('Daily Two', 4)]
                }];
            }
        }
    });

    await context.window.aiHome.renderAIHome(true);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const yourMixCall = fetchCalls.find((c) => c.type === 'your-mix');
    assert.ok(yourMixCall, 'Your Mix request must be sent via fetchServerMixes');
    assert.deepEqual(yourMixCall.dislikedSongIds, ['dis_1', 'dis_2', 'dis_str_3']);
    assert.deepEqual(yourMixCall.negativeTitles, ['Bad Song One', 'Bad Song Two']);
    assert.equal(yourMixCall.sessionHistory.length, 10, 'sessionHistory should be capped at 10 recent plays');
    assert.equal(yourMixCall.sessionHistory[0].id, 'hist_1');
    assert.equal(yourMixCall.sessionHistory[9].id, 'hist_10');
});

test('Made For You: getLocalYourMix filters disliked tracks, backfills from remaining fallbacks, and tags isFallback', () => {
    const env = createTestEnvironment();
    const state = {
        dislikedSongs: [
            { id: 'd1', name: 'Blinding Lights' },
            { id: 'd2', title: 'Starboy' }
        ]
    };
    const ai = loadRealAi(env, { state });

    const partialFiltered = ai.getLocalYourMix();
    assert.equal(partialFiltered.isFallback, true, 'Fallback Your Mix must be tagged isFallback: true');
    const partialTitles = Array.from(partialFiltered.songs, (s) => s.title);
    assert.equal(partialTitles.includes('Blinding Lights'), false, 'Disliked track must be filtered out');
    assert.equal(partialTitles.includes('Starboy'), false, 'Disliked track must be filtered out');
    assert.deepEqual(partialTitles, ['Levitating', 'Midnight City', 'Get Lucky']);

    // Dislike all tracks in the first fallback playlist -> should backfill from remaining fallback playlists
    state.dislikedSongs = [
        { name: 'Blinding Lights' },
        { name: 'Levitating' },
        { name: 'Midnight City' },
        { name: 'Get Lucky' },
        { name: 'Starboy' }
    ];
    const backfilled = ai.getLocalYourMix();
    assert.equal(backfilled.isFallback, true);
    assert.ok(backfilled.songs.length >= 2, 'Backfilled local Your Mix must meet the two-track minimum');
    const backfilledTitles = backfilled.songs.map((s) => s.title);
    for (const bad of ['Blinding Lights', 'Levitating', 'Midnight City', 'Get Lucky', 'Starboy']) {
        assert.equal(backfilledTitles.includes(bad), false, `Disliked track "${bad}" must not appear in backfilled mix`);
    }
    assert.ok(backfilledTitles.includes('Heat Waves'), 'Backfill should pull non-disliked tracks from remaining fallback playlists');

    // Dislike every track across all fallback playlists -> empty song list so loadYourMix returns null
    state.dislikedSongs = [
        'Blinding Lights', 'Levitating', 'Midnight City', 'Get Lucky', 'Starboy',
        'Heat Waves', 'As It Was', 'Sunflower', 'Stay', 'Lovely',
        'Kesariya', 'Shallow', 'Someone Like You', 'All of Me', 'Riptide',
        'One More Time', 'Titanium', 'Wake Me Up', 'Closer', "Don't Start Now"
    ].map((title, i) => ({ id: `all_${i}`, name: title }));
    const exhausted = ai.getLocalYourMix();
    assert.equal(exhausted.isFallback, true);
    assert.equal(exhausted.songs.length, 0, 'When all fallback tracks are disliked, no disliked songs may be returned');
});

test('Made For You: fallback Your Mix skips daily cache persistence and Home revisits retry the server', async () => {
    const env = createTestEnvironment();
    const state = {
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [{ id: 'dl_blinding', name: 'Blinding Lights' }],
        queue: []
    };
    const realAi = loadRealAi(env, { state });
    let serverYourMixAvailable = false;
    let yourMixFetchCount = 0;
    let searchCount = 0;

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: {
            createCard: (song) => `<div class="scroll-card">${song.name}</div>`
        },
        ai: {
            getLocalYourMix: () => realAi.getLocalYourMix(),
            fetchServerMixes: async (options) => {
                if (options.type === 'your-mix') {
                    yourMixFetchCount += 1;
                    if (!serverYourMixAvailable) return null;
                    return [{
                        key: 'your-mix',
                        title: 'Your Mix',
                        description: 'Fresh server mix',
                        songs: [makeSong('Server Song One', 101), makeSong('Server Song Two', 102)]
                    }];
                }
                return [{
                    key: 'daily-mix-1',
                    categoryTitle: 'Daily Vibes',
                    title: 'Daily Vibes',
                    description: 'Curated daily',
                    songs: [makeSong('Daily Song One', 1), makeSong('Daily Song Two', 2)]
                }];
            }
        }
    });

    const container = env.document.getElementById('ai-hub-container');
    container.querySelector = (selector) => (container.innerHTML && selector ? {} : null);

    // 1. Initial Home render: Your Mix server call fails -> falls back to filtered local mix
    await context.window.aiHome.renderAIHome(true);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(yourMixFetchCount, 1);
    assert.ok(container.innerHTML.includes('Your Mix'), 'Fallback Your Mix should still render on screen');
    assert.equal(container.innerHTML.includes('Blinding Lights'), false, 'Disliked track must be excluded from rendered fallback Your Mix');

    const cacheAfterFallback = JSON.parse(env.localStorage.getItem('dtunes_daily_mixes_cache_v1') || 'null');
    assert.ok(cacheAfterFallback && Array.isArray(cacheAfterFallback.playlists), 'Daily Mix cache must still persist non-fallback daily mixes');
    assert.equal(
        cacheAfterFallback.playlists.some((p) => p && (p.key === 'your-mix' || p.mixKey === 'your-mix')),
        false,
        'Fallback Your Mix must NOT be persisted to dtunes_daily_mixes_cache_v1'
    );

    // 2. Revisit Home (forceRefresh = false) after server recovers -> skips in-memory short-circuit and retries Your Mix
    serverYourMixAvailable = true;
    await context.window.aiHome.renderAIHome(false);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(yourMixFetchCount, 2, 'Revisiting Home after a fallback render must retry loadYourMix');
    assert.ok(container.innerHTML.includes('Server Song One'), 'Recovered server Your Mix must replace fallback in DOM');

    const cacheAfterRecovery = JSON.parse(env.localStorage.getItem('dtunes_daily_mixes_cache_v1') || 'null');
    const cachedYourMix = cacheAfterRecovery.playlists.find((p) => p && (p.key === 'your-mix' || p.mixKey === 'your-mix'));
    assert.ok(cachedYourMix, 'Non-fallback server Your Mix must be persisted to dtunes_daily_mixes_cache_v1');
    assert.equal(cachedYourMix.isFallback, false);

    // 3. Revisit Home again (forceRefresh = false) -> in-memory cache now has no fallback, so it short-circuits without refetching
    await context.window.aiHome.renderAIHome(false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(yourMixFetchCount, 2, 'Once a non-fallback Your Mix is rendered, revisiting Home should use in-memory cache');
});

