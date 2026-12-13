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

