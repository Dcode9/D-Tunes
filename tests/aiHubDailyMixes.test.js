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
});

test('Made For You: invalidateDailyMixCache clears local caches, in-memory state, and debounces Supabase delete', async () => {
    const env = createTestEnvironment();
    const state = { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] };
    let searchCount = 0;
    let generateCalls = 0;
    const deleteCalls = [];

    const supabaseStub = {
        from: (table) => ({
            select: () => ({
                eq: () => ({
                    maybeSingle: async () => ({ data: null, error: null })
                })
            }),
            upsert: async () => ({ error: null }),
            delete: () => ({
                eq: (col1, val1) => ({
                    eq: async (col2, val2) => {
                        deleteCalls.push({ table, [col1]: val1, [col2]: val2 });
                        return { error: null };
                    }
                })
            })
        })
    };

    const { context } = loadAiHub(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => [makeSong(query, ++searchCount)]
        },
        state,
        ui: {
            createCard: (song) => `<div class="scroll-card">${song.name}</div>`
        },
        ai: {
            generateCustomPlaylists: async () => {
                generateCalls += 1;
                return [{
                    categoryTitle: `Fresh Mix ${generateCalls}`,
                    title: `Fresh Mix ${generateCalls}`,
                    description: 'Personalized from playlists',
                    styleIndex: 0,
                    songs: [
                        { title: `Track A ${generateCalls}`, artist: 'Artist A' },
                        { title: `Track B ${generateCalls}`, artist: 'Artist B' }
                    ]
                }];
            }
        }
    });

    context.window.dverse.supabase = supabaseStub;
    context.cloudLibrary = { session: { user: { id: 'test-user' } } };
    context.window.cloudLibrary = context.cloudLibrary;

    // Initial render populates localStorage and in-memory caches.
    await context.window.aiHome.renderAIHome(true);
    assert.equal(generateCalls, 1);
    env.localStorage.setItem('dtunes_made_for_you_cache', JSON.stringify({ playlists: [{ title: 'Stale' }] }));
    assert.ok(env.localStorage.getItem('dtunes_daily_mixes_cache_v1'));
    assert.ok(env.localStorage.getItem('dtunes_made_for_you_cache'));

    // Rapid invalidations should clear local caches immediately and debounce the cloud delete to 1 call.
    context.window.aiHome.invalidateDailyMixCache({ debounceMs: 30 });
    context.window.aiHome.invalidateDailyMixCache({ debounceMs: 30 });
    const pending = context.window.aiHome.invalidateDailyMixCache({ debounceMs: 30 });

    assert.equal(env.localStorage.getItem('dtunes_daily_mixes_cache_v1'), null);
    assert.equal(env.localStorage.getItem('dtunes_made_for_you_cache'), null);
    assert.equal(deleteCalls.length, 0, 'Cloud delete must be debounced');

    await pending;
    assert.equal(deleteCalls.length, 1, 'Debounced invalidation must issue only one Supabase delete');
    assert.equal(deleteCalls[0].table, 'dtunes_daily_mixes');
    assert.equal(deleteCalls[0].user_id, 'test-user');
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(deleteCalls[0].date_key));

    // Next Home visit (without forceRefresh) regenerates mixes instead of serving stale cache.
    await context.window.aiHome.renderAIHome(false);
    assert.equal(generateCalls, 2);
    const container = env.document.getElementById('ai-hub-container');
    assert.ok(container.innerHTML.includes('Fresh Mix 2'));
});

test('Made For You: Home visit before debounce timer fires still regenerates fresh mixes without serving stale cloud row', async () => {
    const env = createTestEnvironment();
    const state = { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] };
    let searchCount = 0;
    let generateCalls = 0;
    const deleteCalls = [];
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    const supabaseStub = {
        from: (table) => ({
            select: () => ({
                eq: () => ({
                    maybeSingle: async () => ({
                        data: {
                            date_key: todayKey,
                            playlists: [{ categoryTitle: 'Stale Cloud Mix', title: 'Stale Cloud Mix', songs: [makeSong('Stale 1', 1), makeSong('Stale 2', 2)] }]
                        },
                        error: null
                    })
                })
            }),
            upsert: async () => ({ error: null }),
            delete: () => ({
                eq: () => ({
                    eq: async () => {
                        deleteCalls.push(table);
                        return { error: null };
                    }
                })
            })
        })
    };

    const { context } = loadAiHub(env, {
        jiosaavnAPI: { searchSongs: async (query) => [makeSong(query, ++searchCount)] },
        state,
        ui: { createCard: (song) => `<div class="scroll-card">${song.name}</div>` },
        ai: {
            generateCustomPlaylists: async () => {
                generateCalls += 1;
                return [{
                    categoryTitle: 'Regenerated Mix',
                    title: 'Regenerated Mix',
                    description: 'Fresh',
                    styleIndex: 0,
                    songs: [
                        { title: 'New Song 1', artist: 'Artist 1' },
                        { title: 'New Song 2', artist: 'Artist 2' }
                    ]
                }];
            }
        }
    });

    context.window.dverse.supabase = supabaseStub;
    context.cloudLibrary = { session: { user: { id: 'test-user' } } };
    context.window.cloudLibrary = context.cloudLibrary;

    // Trigger debounced invalidation with a long timer, then immediately visit Home.
    context.window.aiHome.invalidateDailyMixCache({ debounceMs: 5000 });
    await context.window.aiHome.renderAIHome(false);

    assert.equal(generateCalls, 1, 'Pending invalidation must bypass stale Supabase row');
    const container = env.document.getElementById('ai-hub-container');
    assert.ok(container.innerHTML.includes('Regenerated Mix'));
    assert.equal(container.innerHTML.includes('Stale Cloud Mix'), false);
    assert.equal(deleteCalls.length, 0, 'Pending delete timer should be cancelled once fresh mixes are generated');
});

test('cloudLibrary.savePlaylist and deletePlaylist invoke window.aiHome.invalidateDailyMixCache without writing to dtunes_library', () => {
    const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');
    const saveIdx = stateSource.indexOf('savePlaylist: (name) =>');
    const deleteIdx = stateSource.indexOf('deletePlaylist: (name) =>');
    assert.ok(saveIdx !== -1 && deleteIdx !== -1);

    const saveBlock = stateSource.slice(saveIdx, deleteIdx);
    const deleteBlock = stateSource.slice(deleteIdx, deleteIdx + 500);

    assert.ok(saveBlock.includes('window.aiHome.invalidateDailyMixCache()'), 'savePlaylist must invalidate daily mix cache');
    assert.ok(deleteBlock.includes('window.aiHome.invalidateDailyMixCache()'), 'deletePlaylist must invalidate daily mix cache');
    assert.equal(saveBlock.includes('dtunes_library') || saveBlock.includes('setLibrary'), false, 'savePlaylist must not write to dtunes_library');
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
