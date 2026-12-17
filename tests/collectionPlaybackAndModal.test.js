const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function createClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach(c => set.add(c)),
        remove: (...cls) => cls.forEach(c => set.delete(c)),
        toggle: (c, force) => {
            if (force === undefined) {
                if (set.has(c)) { set.delete(c); return false; }
                set.add(c); return true;
            }
            if (force) { set.add(c); return true; }
            set.delete(c); return false;
        },
        contains: (c) => set.has(c),
        toString: () => Array.from(set).join(' ')
    };
}

function createMockElement(id, initialClasses = []) {
    return {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        src: '',
        className: initialClasses.join(' '),
        classList: createClassList(initialClasses),
        style: {},
        attrs: {},
        onclick: null,
        offsetWidth: 220,
        offsetHeight: 280,
        focus: () => {},
        setAttribute: function (k, v) { this.attrs[k] = String(v); },
        getAttribute: function (k) { return this.attrs[k] ?? null; },
        addEventListener: () => {}
    };
}

function loadIntegratedRuntime({
    likedIds = [],
    playlists = {},
    isOffline = false,
    downloadedIds = [],
    fetchWithRetry = async () => ({ data: {} }),
    getSong = async (id) => ({ id, name: `Song ${id}`, artist: 'Artist', url: `https://cdn.example/${id}.mp3`, duration: 200 })
} = {}) {
    const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
    const playerSrc = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
    const ctxMenuSrc = fs.readFileSync(path.join(ROOT, 'src/js/context-menu.js'), 'utf8');
    const uiSrc = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');

    const storage = new Map();
    const localStorage = {
        getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
        setItem: (k, v) => { storage.set(String(k), String(v)); },
        removeItem: (k) => { storage.delete(String(k)); }
    };

    const songsMap = new Map();
    let storeCounter = 0;
    const songStore = {
        songs: songsMap,
        add: (song) => {
            const key = String(song.id ?? `tmp_${storeCounter++}`);
            songsMap.set(key, song);
            return key;
        },
        get: (id) => songsMap.get(String(id)),
        getByTrackId: (id) => songsMap.get(String(id))
    };

    const state = {
        likedIds: [...likedIds],
        libraryIds: [],
        likedArtists: [],
        playHistory: [],
        queue: [],
        userQueue: [],
        playlists: JSON.parse(JSON.stringify(playlists)),
        playlistStyles: {},
        currentTrack: null,
        idx: -1,
        playing: false,
        loading: false,
        loaded: false,
        shuffle: false,
        shuffledOrder: [],
        shufflePointer: 0,
        repeat: 0,
        volume: 0.8
    };

    const elements = new Map();
    const ids = [
        'context-menu', 'cm-song-options', 'cm-playlist-options',
        'cm-play-next', 'cm-add-queue', 'cm-add-playlist', 'cm-remove-playlist', 'cm-remove-playlist-label',
        'cm-like-song', 'cm-like-song-label', 'cm-add-library', 'cm-add-library-label',
        'cm-download', 'cm-download-label', 'cm-rec-divider', 'cm-dislike-song', 'cm-dislike-song-label', 'cm-report-ai',
        'cm-pl-play', 'cm-pl-play-next', 'cm-pl-add-queue', 'cm-pl-edit', 'cm-pl-delete',
        'playlist-selector-modal', 'playlist-selector-list', 'pl-sel-new-btn',
        'playlist-modal', 'new-playlist-name', 'pl-song-search', 'pl-search-results', 'pl-staged-area', 'pl-staged-songs',
        'view-playlist', 'view-album', 'view-artist', 'view-library', 'view-search', 'view-home',
        'playlist-view-title', 'playlist-view-count', 'pl-view-art', 'playlist-custom-actions',
        'playlist-songs-list', 'playlist-play-all', 'playlist-shuffle', 'playlist-play-next', 'playlist-add-queue',
        'playlist-btn-edit', 'playlist-btn-delete', 'playlist-ai-report-btn',
        'album-view-title', 'album-view-artist', 'album-view-meta', 'album-view-art', 'album-hero-ambient',
        'album-songs-list', 'album-play-all', 'album-shuffle', 'album-play-next', 'album-add-queue',
        'artist-view-name', 'artist-view-subtitle', 'artist-view-avatar', 'artist-hero-bg',
        'artist-top-songs-list', 'artist-albums-grid', 'artist-follow-btn', 'artist-follow-text',
        'artist-play-all', 'artist-shuffle', 'artist-add-queue',
        'library-songs', 'full-liked-list', 'library-liked-artists', 'full-artists-grid', 'library-history',
        'toast-container', 'player-footer', 'queue-wrapper', 'info-island', 'album-art-wrapper',
        'p-title', 'p-artist'
    ];
    for (const id of ids) {
        const initCls = ['context-menu', 'playlist-selector-modal', 'playlist-modal', 'cm-remove-playlist', 'view-playlist', 'view-album', 'view-artist', 'view-search'].includes(id)
            ? ['hidden']
            : [];
        elements.set(id, createMockElement(id, initCls));
    }

    const createAudioMock = () => ({
        crossOrigin: '',
        preload: '',
        src: '',
        paused: true,
        currentTime: 0,
        duration: 0,
        volume: 0.8,
        setAttribute: () => {},
        addEventListener: () => {},
        load: () => {},
        play: async () => {},
        pause: () => {}
    });
    const audioEl = createAudioMock();
    elements.set('audio-el', audioEl);

    const downloadedSet = new Set(downloadedIds.map(String));
    const offlineStore = {
        isDownloaded: (id) => downloadedSet.has(String(id)),
        getPlayUrl: async () => null
    };

    const windowObj = {
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: () => {},
        __dtunesIsOffline: () => isOffline
    };
    const documentObj = {
        body: { classList: createClassList() },
        getElementById: (id) => elements.get(id) || null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        createElement: (tag) => createMockElement(tag)
    };

    const toasts = [];
    const playDirectCalls = [];

    const ctx = {
        window: windowObj,
        document: documentObj,
        navigator: { userAgent: 'node-test', platform: 'Linux', maxTouchPoints: 0, onLine: !isOffline },
        Audio: function MockAudio() { return createAudioMock(); },
        localStorage,
        safeStorage: { get: (k, d) => localStorage.getItem(k) ?? d, set: (k, v) => localStorage.setItem(k, v) },
        state,
        songStore,
        offlineStore,
        FALLBACK_ART: 'assets/DTunes2.svg',
        stagedPlaylistSongs: [],
        playlistCoverDraft: {
            color: '#0ea5e9', icon: 'MusicNote', shape: 'Circle',
            cornerRadius: 20, smoothness: 100, starSides: 5, starCurve: 0.15, starRotation: 0, starScale: 1
        },
        jiosaavnAPI: {
            fetchWithRetry,
            getSong,
            normalizeSong: (s) => s
        },
        persist: { save: () => {} },
        cloudLibrary: {
            setLiked: () => {},
            setLibrary: () => {},
            savePlaylist: () => {},
            deletePlaylist: () => {},
            flushPlaybackState: () => {}
        },
        updateMarquees: () => {},
        renderPlaylistCoverMarkup: () => '<div>cover</div>',
        requestAnimationFrame: (fn) => fn(),
        console,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        Promise, Map, Set, Array, Object, JSON, Number, String, Boolean, Math, RegExp, Error, encodeURIComponent
    };
    ctx.globalThis = ctx;

    vm.createContext(ctx);
    vm.runInContext(utilsSrc, ctx);
    vm.runInContext(ctxMenuSrc, ctx);
    vm.runInContext(playerSrc, ctx);
    vm.runInContext(uiSrc + '; globalThis.ui = ui; globalThis.ctxMenu = ctxMenu; globalThis.player = player;', ctx);

    // Stub non-essential UI side effects & capture toasts + playDirect
    ctx.ui.showToast = (msg, type = 'info') => { toasts.push({ msg, type }); };
    ctx.ui.updateShuffleBtn = () => {};
    ctx.ui.updateRepeatBtn = () => {};
    ctx.ui.updatePlayBtn = () => {};
    ctx.ui.updateMetadata = () => {};
    ctx.ui.setPlayerLoading = () => {};
    ctx.ui.renderQueue = () => {};
    ctx.ui.renderPlaylists = () => {};
    ctx.ui.initPlaylistCoverControls = () => {};
    ctx.ui.switchView = (v) => {
        for (const name of ['home', 'search', 'library', 'playlist', 'album', 'artist']) {
            const el = elements.get(`view-${name}`);
            if (el) el.classList.toggle('hidden', name !== v);
        }
    };
    ctx.player.playDirect = async (track) => {
        playDirectCalls.push(track);
        state.currentTrack = track;
    };

    ctx.ctxMenu.init();

    return { ctx, state, ui: ctx.ui, player: ctx.player, ctxMenu: ctx.ctxMenu, elements, toasts, playDirectCalls, songStore };
}

test('Requirement 1: Liked Songs Play All routing & playContext local resolution + error toast', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('onclick="ui.playPlaylist(\'Liked Songs\')"'), 'Liked Songs Play All button should route to ui.playPlaylist');
    assert.ok(!html.includes("playContext('liked'"), 'index.html should no longer call playContext("liked")');

    const networkUrls = [];
    const env = loadIntegratedRuntime({
        likedIds: [
            { id: 'l1', name: 'Liked One', artist: 'A1', url: 'https://cdn.example/l1.mp3' },
            { id: 'l2', name: 'Liked Two', artist: 'A2', url: 'https://cdn.example/l2.mp3' }
        ],
        fetchWithRetry: async (url) => {
            networkUrls.push(url);
            throw new Error('Network down');
        }
    });

    await env.ctx.window.playContext('liked', '');
    assert.deepEqual(networkUrls, [], 'playContext("liked") must not hit /api/catalog/likeds');
    assert.deepEqual(Array.from(env.state.queue, s => s.id), ['l1', 'l2']);
    assert.equal(env.state.idx, 0);
    assert.equal(env.playDirectCalls[0].id, 'l1');

    // Error toast on failed context fetch
    await env.ctx.window.playContext('album', 'bad-id');
    assert.ok(env.toasts.some(t => t.type === 'error'), 'playContext should show an error toast on failure');
});

test('Requirement 2 & 3: player.playFromList sets queue, clears userQueue, respects offline gating, and supports shuffle', () => {
    const tracks = [
        { id: 't1', name: 'Track 1', artist: 'Artist' },
        { id: 't2', name: 'Track 2', artist: 'Artist' },
        { id: 't3', name: 'Track 3', artist: 'Artist' },
        { id: 't4', name: 'Track 4', artist: 'Artist' }
    ];

    const env = loadIntegratedRuntime();
    env.state.userQueue = [{ id: 'old', name: 'Old Queued' }];

    const ok = env.player.playFromList(tracks, 2);
    assert.equal(ok, true);
    assert.deepEqual(Array.from(env.state.queue, s => s.id), ['t1', 't2', 't3', 't4']);
    assert.equal(env.state.userQueue.length, 0);
    assert.equal(env.state.idx, 2);
    assert.equal(env.playDirectCalls[0].id, 't3');

    // Shuffle mode
    const shuffledOk = env.player.playFromList(tracks, 0, { shuffle: true });
    assert.equal(shuffledOk, true);
    assert.equal(env.state.shuffle, true);
    assert.equal(env.state.shuffledOrder.length, 4);
    assert.equal(env.state.shuffledOrder[0], env.state.idx);
    assert.equal(env.state.shufflePointer, 0);

    // Offline gating blocks non-downloaded track without mutating queue
    const offlineEnv = loadIntegratedRuntime({ isOffline: true, downloadedIds: ['t2'] });
    offlineEnv.state.queue = [{ id: 'existing', name: 'Existing' }];
    const blocked = offlineEnv.player.playFromList(tracks, 0);
    assert.equal(blocked, false);
    assert.equal(offlineEnv.state.queue[0].id, 'existing', 'blocked track must not overwrite existing queue');
    assert.ok(offlineEnv.toasts.some(t => t.type === 'warning'));

    // Offline shuffle picks the downloaded track
    const offlineShuffle = offlineEnv.player.playFromList(tracks, 0, { shuffle: true });
    assert.equal(offlineShuffle, true);
    assert.equal(offlineEnv.state.idx, 1);
    assert.equal(offlineEnv.playDirectCalls[0].id, 't2');
});

test('Requirement 4 & 5: Collection views wire full queue context and visible More Options buttons', async () => {
    const tracks = [
        { id: 'p1', name: 'Song 1', artist: 'Artist 1', duration: 180 },
        { id: 'p2', name: 'Song 2', artist: 'Artist 2', duration: 200 },
        { id: 'p3', name: 'Song 3', artist: 'Artist 3', duration: 210 }
    ];
    const env = loadIntegratedRuntime({
        playlists: { 'Road Trip': tracks },
        likedIds: tracks,
        fetchWithRetry: async (url) => {
            if (url.includes('/api/catalog/albums')) {
                return { data: { name: 'My Album', artist: 'A', songs: tracks } };
            }
            if (url.includes('/api/catalog/artists')) {
                return { data: { name: 'My Artist', topSongs: tracks, topAlbums: [] } };
            }
            return { data: {} };
        }
    });

    // Playlist view
    await env.ui.openPlaylist('Road Trip');
    const plHtml = env.elements.get('playlist-songs-list').innerHTML;
    assert.ok(plHtml.includes('data-action="play-from-collection" data-collection-key="playlist" data-collection-index="2"'), 'Track 3 should invoke playFromCollection at index 2');
    assert.ok(plHtml.includes('title="More Options"'), 'Rows must render a visible More Options button');
    assert.ok(plHtml.includes('data-action="show-song-menu" data-store-id="p3" data-playlist-name="Road Trip"'), 'More Options must pass playlist context');
    assert.ok(!plHtml.includes('md:opacity-0'), 'Action bar should not hide More Options on desktop');

    // Clicking track 3 loads full playlist into queue at index 2
    env.ui.playFromCollection('playlist', 2);
    assert.deepEqual(Array.from(env.state.queue, s => s.id), ['p1', 'p2', 'p3']);
    assert.equal(env.state.idx, 2);

    // Playlist Shuffle button
    env.elements.get('playlist-shuffle').onclick();
    await new Promise(r => setTimeout(r, 5));
    assert.equal(env.state.shuffle, true);

    // Album view
    await env.ui.openAlbum('alb1');
    const albHtml = env.elements.get('album-songs-list').innerHTML;
    assert.ok(albHtml.includes('data-action="play-from-collection" data-collection-key="album" data-collection-index="2"'));
    assert.ok(albHtml.includes('title="More Options"'));
    assert.equal(typeof env.elements.get('album-shuffle').onclick, 'function');

    // Artist view
    await env.ui.openArtist('art1', 'My Artist');
    const artHtml = env.elements.get('artist-top-songs-list').innerHTML;
    assert.ok(artHtml.includes('data-action="play-from-collection" data-collection-key="artist" data-collection-index="2"'));
    assert.ok(artHtml.includes('title="More Options"'));
    assert.equal(typeof env.elements.get('artist-shuffle').onclick, 'function');

    // Library Liked Songs view
    env.ui.renderLibraryLists();
    const likedHtml = env.elements.get('full-liked-list').innerHTML;
    assert.ok(likedHtml.includes("ui.playFromCollection('liked', 2)"));
    assert.ok(likedHtml.includes('data-action="show-song-menu" data-store-id="p3" data-playlist-name="Liked Songs"'));
});

test('Requirement 6: Contextual Remove from Playlist / Liked Songs in #context-menu', () => {
    const track = { id: 's1', name: 'Track 1', artist: 'Artist 1' };
    const env = loadIntegratedRuntime({
        playlists: { 'Late Night Drives': [track] },
        likedIds: [track]
    });
    const storeId = env.songStore.add(track);
    const removeBtn = env.elements.get('cm-remove-playlist');
    const removeLabel = env.elements.get('cm-remove-playlist-label');

    // Without playlist context -> hidden
    env.ctxMenu.showSong({ clientX: 50, clientY: 50 }, storeId);
    assert.equal(removeBtn.classList.contains('hidden'), true);

    // With playlist context -> visible and removes track
    env.ctxMenu.showSong({ clientX: 50, clientY: 50 }, storeId, 'Late Night Drives');
    assert.equal(removeBtn.classList.contains('hidden'), false);
    assert.equal(removeLabel.textContent, 'Remove from Playlist');
    removeBtn.onclick();
    assert.equal(env.state.playlists['Late Night Drives'].length, 0);

    // With Liked Songs context -> visible with Liked Songs label and removes from likedIds
    env.ctxMenu.showSong({ clientX: 50, clientY: 50 }, storeId, 'Liked Songs');
    assert.equal(removeBtn.classList.contains('hidden'), false);
    assert.equal(removeLabel.textContent, 'Remove from Liked Songs');
    removeBtn.onclick();
    assert.equal(env.state.likedIds.length, 0);
});

test('Requirement 7 & 8: Add to Playlist modal New Playlist pre-staging, membership checkmarks, and duplicate toasts', () => {
    const track = { id: 's1', name: 'Midnight Citylines', artist: 'The Midnight' };
    const env = loadIntegratedRuntime({
        playlists: {
            'Late Night Drives': [track],
            'Workout Mix': []
        }
    });
    const storeId = env.songStore.add(track);
    env.ctxMenu.activeStoreId = storeId;

    // Show playlist selector -> shows Added checkmark for Late Night Drives, not for Workout Mix
    env.ctxMenu.showPlaylistSelector();
    const listHtml = env.elements.get('playlist-selector-list').innerHTML;
    assert.ok(listHtml.includes('data-playlist-added="true"'), 'Existing playlist should have added state');
    assert.ok(listHtml.includes('Added'), 'Existing playlist should show Added badge');
    assert.ok(listHtml.includes('data-playlist-added="false"'), 'Non-member playlist should have false state');

    // Selecting duplicate playlist shows feedback toast and does not duplicate
    env.ui.addSongToPlaylist('Late Night Drives');
    assert.equal(env.state.playlists['Late Night Drives'].length, 1);
    assert.ok(env.toasts.some(t => t.msg.includes('Already in Late Night Drives')));

    // Selecting new playlist adds track and shows success toast
    env.ui.addSongToPlaylist('Workout Mix');
    assert.equal(env.state.playlists['Workout Mix'].length, 1);
    assert.ok(env.toasts.some(t => t.msg.includes('Added to Workout Mix') && t.type === 'success'));

    // New Playlist button pre-stages active song in #playlist-modal and creates playlist containing it
    env.ctxMenu.activeStoreId = storeId;
    env.ctxMenu.createPlaylistWithActiveSong();
    assert.equal(env.elements.get('playlist-selector-modal').classList.contains('hidden'), true);
    assert.equal(env.elements.get('playlist-modal').classList.contains('hidden'), false);
    assert.equal(env.elements.get('pl-staged-area').classList.contains('hidden'), false);
    assert.ok(env.elements.get('pl-staged-songs').innerHTML.includes('Midnight Citylines'));

    env.elements.get('new-playlist-name').value = 'Fresh Mix';
    env.ui.createPlaylist();
    assert.equal(env.state.playlists['Fresh Mix'].length, 1);
    assert.equal(env.state.playlists['Fresh Mix'][0].id, 's1');
});
