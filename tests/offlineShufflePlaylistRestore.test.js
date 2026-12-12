const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const playerSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');
const desktopSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');
const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'main.js'), 'utf8');

function createMockAudio() {
    const listeners = new Map();
    return {
        src: '',
        currentTime: 0,
        duration: 200,
        volume: 1,
        paused: true,
        ended: false,
        loop: false,
        crossOrigin: null,
        preload: 'auto',
        playbackRate: 1,
        setAttribute() {},
        removeAttribute() {},
        load() {},
        play() {
            this.paused = false;
            return Promise.resolve();
        },
        pause() {
            this.paused = true;
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
            const list = listeners.get(type);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        dispatchEvent(type) {
            const list = [...(listeners.get(type) || [])];
            for (const fn of list) fn({ type, target: this });
        },
        _listeners: listeners
    };
}

function createMockDocument(elements = {}) {
    return {
        visibilityState: 'visible',
        readyState: 'complete',
        documentElement: {
            style: { setProperty() {} },
            getAttribute() { return 'desktop'; },
            setAttribute() {}
        },
        body: {
            classList: {
                add() {},
                remove() {},
                toggle() {},
                contains() { return false; }
            }
        },
        getElementById(id) {
            return elements[id] || null;
        },
        querySelectorAll() { return []; },
        addEventListener() {},
        removeEventListener() {}
    };
}

function loadPlayerEnv({ isOffline = true, downloaded = [], desktopOffline = [], mathRandom = Math.random } = {}) {
    const audio = createMockAudio();
    const seekBar = { value: 0, max: 100 };
    const doc = createMockDocument({
        'audio-el': audio,
        'seek-bar': seekBar,
        'view-home': { classList: { contains: () => true } },
        'view-search': { classList: { contains: () => true } },
        'view-playlist': { classList: { contains: () => true } },
        'queue-wrapper': { classList: { remove() {} } },
        'player-footer': { classList: { remove() {} } }
    });

    const toasts = [];
    const downloadedSet = new Set(downloaded.map(String));
    const desktopSet = new Set(desktopOffline.map(String));
    const networkCalls = [];

    const state = {
        queue: [],
        userQueue: [],
        idx: -1,
        playing: false,
        loading: false,
        loaded: false,
        shuffle: false,
        repeat: 0,
        shuffledOrder: [],
        shufflePointer: 0,
        _audioRetryCount: 0,
        currentTrack: null,
        likedIds: [],
        dislikedSongs: [],
        libraryIds: [],
        playHistory: [],
        playlists: {},
        upNextTriggered: false,
        userPaused: false
    };

    const ui = {
        showToast: (msg, type) => toasts.push({ msg, type }),
        setPlayerLoading: () => {},
        updatePlayBtn: () => {},
        updateMetadata: () => {},
        renderQueue: () => {},
        renderHistory: () => {},
        enableControls: () => {},
        updateShuffleBtn: () => {},
        updateRepeatBtn: () => {}
    };

    const win = {
        __dtunesIsOffline: () => isOffline,
        dtunesIsOfflineTrack: (id) => desktopSet.has(String(id)),
        ui,
        ai: {
            fetchServerAutoplay: async () => { networkCalls.push('fetchServerAutoplay'); return []; },
            generateQueueAutoplay: async () => { networkCalls.push('generateQueueAutoplay'); return []; }
        },
        jiosaavnAPI: {
            isStreamingUrl: (u) => typeof u === 'string' && /^https?:|^dtunes-media:\/\//.test(u),
            getSong: async (id) => { networkCalls.push(`getSong:${id}`); return null; },
            searchSongs: async (q) => { networkCalls.push(`searchSongs:${q}`); return []; }
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        devicePixelRatio: 1
    };

    const offlineStore = {
        isDownloaded: (id) => downloadedSet.has(String(id)),
        getPlayUrl: async (id) => downloadedSet.has(String(id)) ? `blob:offline/${id}` : null
    };

    const customMath = Object.create(Math);
    customMath.random = mathRandom;

    const context = vm.createContext({
        window: win,
        document: doc,
        navigator: { userAgent: 'Mozilla/5.0', platform: 'Win32', maxTouchPoints: 0, onLine: !isOffline },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        Audio: function () { return createMockAudio(); },
        Math: customMath,
        JSON, Map, Set, Date, Promise, Array, Object, String, Number, RegExp, Error,
        FALLBACK_ART: 'DTunes.svg',
        state,
        ui,
        offlineStore,
        jiosaavnAPI: win.jiosaavnAPI,
        songStore: { get: () => null, add: () => '', songs: new Map() },
        persist: { save: () => {} },
        cloudLibrary: { setLiked: () => {}, setLibrary: () => {} },
        homeView: { renderRecentlyPlayed: () => {}, autoplayNextIntelligentTracks: async () => false },
        isAudioContextInitialized: true,
        audioContext: { state: 'running', resume: async () => {} },
        setupAudioContext: () => {},
        applyEqualizer: () => {},
        currentProgress: 0,
        switchToNextApi: () => false
    });

    vm.runInContext(playerSource + '\nwindow.player = player; window.__isOfflineBlockedTrack = isOfflineBlockedTrack;', context, { filename: 'player.js' });
    return { context, player: context.window.player, isOfflineBlockedTrack: context.window.__isOfflineBlockedTrack, state, audio, toasts, networkCalls };
}

test('Requirement 1 & 2: player exports generateShuffledQueue and offline next/prev follow shuffledOrder skipping undownloaded tracks', async () => {
    const env = loadPlayerEnv({
        isOffline: true,
        downloaded: ['t0', 't2'],
        desktopOffline: ['t4']
    });
    const { player, state, audio, toasts } = env;

    assert.equal(typeof player.generateShuffledQueue, 'function', 'player.generateShuffledQueue must be exported');

    const played = [];
    player.playDirect = async (track) => {
        played.push(track.id);
        state.currentTrack = track;
    };

    state.queue = [
        { id: 't0', name: 'Track 0' },
        { id: 't1', name: 'Track 1 (online)' },
        { id: 't2', name: 'Track 2' },
        { id: 't3', name: 'Track 3 (online)' },
        { id: 't4', name: 'Track 4 (desktop offline)' }
    ];
    state.shuffle = true;
    state.repeat = 0;
    state.shuffledOrder = [0, 1, 4, 3, 2];
    state.shufflePointer = 0;
    state.idx = 0;
    audio.currentTime = 0;

    // Next skips t1 (undownloaded) and lands on t4 (desktop offline) at shufflePointer 2
    player.next();
    assert.equal(state.shufflePointer, 2);
    assert.equal(state.idx, 4);
    assert.deepEqual(played, ['t4']);

    // Next skips t3 (undownloaded) and lands on t2 (offlineStore) at shufflePointer 4
    player.next();
    assert.equal(state.shufflePointer, 4);
    assert.equal(state.idx, 2);
    assert.deepEqual(played, ['t4', 't2']);

    // Next at end of shuffledOrder with repeat=0 stops and shows warning toast
    player.next();
    assert.equal(played.length, 2);
    assert.ok(toasts.some(t => t.type === 'warning' && /No more downloaded/i.test(t.msg)));

    // Prev skips t3 (undownloaded) and rewinds to t4 at shufflePointer 2
    audio.currentTime = 1;
    player.prev();
    assert.equal(state.shufflePointer, 2);
    assert.equal(state.idx, 4);
    assert.deepEqual(played, ['t4', 't2', 't4']);

    // Prev skips t1 (undownloaded) and rewinds to t0 at shufflePointer 0
    player.prev();
    assert.equal(state.shufflePointer, 0);
    assert.equal(state.idx, 0);
    assert.deepEqual(played, ['t4', 't2', 't4', 't0']);

    // Repeat-all wraps prev from pointer 0 to last playable in shuffledOrder (t2 at pointer 4)
    state.repeat = 1;
    player.prev();
    assert.equal(state.shufflePointer, 4);
    assert.equal(state.idx, 2);
    assert.deepEqual(played, ['t4', 't2', 't4', 't0', 't2']);
});

test('Requirement 3: isOfflineBlockedTrack allows both offlineStore and desktop dtunesIsOfflineTrack tracks', () => {
    const { isOfflineBlockedTrack } = loadPlayerEnv({
        isOffline: true,
        downloaded: ['web-1'],
        desktopOffline: ['desk-2']
    });

    assert.equal(isOfflineBlockedTrack({ id: 'web-1' }), false);
    assert.equal(isOfflineBlockedTrack({ id: 'desk-2' }), false);
    assert.equal(isOfflineBlockedTrack({ id: 'online-3' }), true);
});

test('Requirement 4: player.triggerQueueAutoplay exits immediately when offline with zero network calls', async () => {
    const { player, toasts, networkCalls } = loadPlayerEnv({ isOffline: true });

    const res = await player.triggerQueueAutoplay(8);
    assert.equal(res, false);
    assert.equal(networkCalls.length, 0, 'Must make zero network calls offline');
    assert.ok(toasts.some(t => t.type === 'warning' && /offline/i.test(t.msg)));
});

test('Requirement 1: dtunesPlayAllDownloaded(true) generates shuffledOrder and starts at shuffledOrder[0]', async () => {
    // Deterministic random sequence that ensures index 0 is NOT at shuffledOrder[0]
    const randomValues = [0.0, 0.0, 0.0];
    let rIdx = 0;
    const env = loadPlayerEnv({
        isOffline: true,
        desktopOffline: ['d0', 'd1', 'd2'],
        mathRandom: () => randomValues[rIdx++ % randomValues.length]
    });

    const played = [];
    env.player.playDirect = (track) => {
        played.push(track);
        env.state.currentTrack = track;
    };

    const offlineTracks = [
        { id: 'd0', name: 'Song 0', artist: 'A0', duration: 180 },
        { id: 'd1', name: 'Song 1', artist: 'A1', duration: 190 },
        { id: 'd2', name: 'Song 2', artist: 'A2', duration: 200 }
    ];

    const desktopWin = env.context.window;
    desktopWin.electronAPI = {
        isDesktopApp: true,
        listOfflineTracks: async () => offlineTracks
    };
    desktopWin.state = env.state;
    desktopWin.songStore = { set: () => {} };
    desktopWin.deviceMode = { isMobileUI: () => false };
    desktopWin.dispatchEvent = () => {};
    desktopWin.location = { protocol: 'http:', hostname: 'localhost' };

    env.context.location = desktopWin.location;
    env.context.deviceMode = desktopWin.deviceMode;
    env.context.CustomEvent = function (type, opts) { return { type, detail: opts?.detail }; };

    vm.runInContext(desktopSource, env.context, { filename: 'desktop.js' });
    await desktopWin.dtunesRefreshOfflineList();

    desktopWin.dtunesPlayAllDownloaded(true);

    assert.equal(env.state.shuffle, true);
    assert.equal(env.state.shuffledOrder.length, 3);
    assert.notEqual(env.state.shuffledOrder[0], 0, 'Shuffle should not always pin index 0');
    assert.equal(env.state.shufflePointer, 0);
    assert.equal(env.state.idx, env.state.shuffledOrder[0]);
    assert.equal(played.length, 1);
    assert.equal(played[0].id, `d${env.state.shuffledOrder[0]}`);
});

test('Requirement 5: ui.playPlaylist offline starts at first downloaded track, respects shuffle, skips Liked Songs network fetches, and preserves currentTrack when none downloaded', async () => {
    const downloadedIds = new Set(['s2', 's3']);
    const toasts = [];
    const played = [];
    const fetchedIds = [];

    const state = {
        currentTrack: { id: 'existing', name: 'Already Playing' },
        queue: [{ id: 'existing', name: 'Already Playing' }],
        userQueue: [],
        idx: 0,
        shuffle: false,
        shuffledOrder: [],
        shufflePointer: 0,
        playing: true,
        likedIds: ['unfetched-string-id', { id: 's1', name: 'Online 1' }, { id: 's2', name: 'Offline 2' }],
        likedArtists: [],
        playHistory: [],
        playlists: {
            'Mixed': [
                { id: 's0', name: 'Online 0' },
                { id: 's1', name: 'Online 1' },
                { id: 's2', name: 'Offline 2' },
                { id: 's3', name: 'Offline 3' }
            ],
            'OnlineOnly': [
                { id: 's0', name: 'Online 0' },
                { id: 's1', name: 'Online 1' }
            ]
        }
    };

    const win = {
        addEventListener: () => {},
        removeEventListener: () => {},
        __dtunesIsOffline: () => true,
        __dtunesIsOnline: () => false
    };

    const playerStub = {
        playDirect: (track) => {
            played.push(track.id);
            state.currentTrack = track;
        },
        generateShuffledQueue: () => {
            // Deterministic shuffle where online s1 is first, downloaded s3 is second
            state.shuffledOrder = [1, 3, 0, 2];
            state.shufflePointer = 0;
            return state.shuffledOrder;
        },
        likeSong: () => {},
        addNext: () => {},
        addToQueue: () => {}
    };

    const context = vm.createContext({
        window: win,
        document: createMockDocument(),
        navigator: { onLine: false },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout, clearTimeout,
        JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
        FALLBACK_ART: 'DTunes.svg',
        state,
        songStore: { add: () => 'k', get: () => null, clear: () => {} },
        offlineStore: { isDownloaded: (id) => downloadedIds.has(String(id)) },
        jiosaavnAPI: {
            getSong: async (id) => {
                fetchedIds.push(id);
                return { id, name: 'Fetched' };
            }
        },
        utils: { escapeHtml: (s) => String(s ?? ''), escapeJs: (s) => String(s ?? ''), formatRelativeTime: () => 'now' },
        deviceMode: { isMobileUI: () => false },
        player: playerStub
    });

    vm.runInContext(uiSource, context, { filename: 'ui.js' });
    const ui = context.window.ui;
    ui.showToast = (msg, type) => toasts.push({ msg, type });

    // 1. Playlist with zero downloaded tracks shows warning toast and leaves currentTrack unchanged
    await ui.playPlaylist('OnlineOnly');
    assert.equal(played.length, 0);
    assert.equal(state.currentTrack.id, 'existing');
    assert.equal(state.idx, 0);
    assert.ok(toasts.some(t => t.type === 'warning'));

    // 2. Mixed playlist (track 0 undownloaded) starts at first downloaded track (index 2: s2)
    await ui.playPlaylist('Mixed');
    assert.equal(state.idx, 2);
    assert.deepEqual(played, ['s2']);

    // 3. Mixed playlist with shuffle enabled picks first downloaded track in shuffledOrder ([1, 3, 0, 2] -> ptr 1 -> idx 3: s3)
    state.shuffle = true;
    await ui.playPlaylist('Mixed');
    assert.equal(state.shufflePointer, 1);
    assert.equal(state.idx, 3);
    assert.deepEqual(played, ['s2', 's3']);

    // 4. Liked Songs offline skips network fetch for string IDs and plays downloaded track s2
    state.shuffle = false;
    await ui.playPlaylist('Liked Songs');
    assert.equal(fetchedIds.length, 0, 'Must not call jiosaavnAPI.getSong offline for string IDs');
    assert.equal(state.idx, 1);
    assert.deepEqual(played, ['s2', 's3', 's2']);
});

test('Requirement 6 & 7: normalizeSongShape accepts dtunes-media://, strips blob:, and persist.apply restores offline audio and seek position', async () => {
    const audio = createMockAudio();
    const seekBar = { value: 0 };
    const doc = createMockDocument({
        'seek-bar': seekBar,
        'player-footer': { classList: { remove() {} } }
    });

    let isOffline = true;
    let offlineReady = false;
    const downloadedIds = new Set();
    const apiCalls = [];

    const win = {
        __dtunesIsOffline: () => isOffline,
        addEventListener: () => {},
        removeEventListener: () => {}
    };

    const offlineStore = {
        isDownloaded: (id) => offlineReady && downloadedIds.has(String(id)),
        getPlayUrl: async (id) => (offlineReady && downloadedIds.has(String(id))) ? `blob:restored/${id}` : null
    };

    const jiosaavnAPI = {
        getSong: async (id) => {
            apiCalls.push(id);
            return { id, url: `https://cdn.example.com/${id}.mp4` };
        }
    };

    const context = vm.createContext({
        window: win,
        document: doc,
        navigator: { userAgent: 'Mozilla/5.0', platform: 'Win32', maxTouchPoints: 0, onLine: false },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout, clearTimeout,
        JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
        audio,
        currentProgress: 0,
        offlineStore,
        jiosaavnAPI,
        ui: {
            enableControls: () => {},
            updateMetadata: () => {},
            renderQueue: () => {},
            renderHistory: () => {}
        }
    });

    vm.runInContext(stateSource + '\nwindow.__normalizeSongShape = normalizeSongShape; window.__persist = persist;', context, { filename: 'state.js' });
    const normalizeSongShape = context.window.__normalizeSongShape;
    const persist = context.window.__persist;

    // 1. normalizeSongShape preserves dtunes-media:// and http://, strips blob:
    const desktopNorm = normalizeSongShape({ id: 'd1', name: 'Desk', url: 'dtunes-media://track/d1' });
    assert.equal(desktopNorm.url, 'dtunes-media://track/d1');
    const blobNorm = normalizeSongShape({ id: 'b1', name: 'Blob', url: 'blob:https://app/1234' });
    assert.equal(blobNorm.url, undefined, 'Ephemeral blob: URLs must not be persisted');
    const httpNorm = normalizeSongShape({ id: 'h1', name: 'Http', url: 'https://cdn.example.com/h1.mp4' });
    assert.equal(httpNorm.url, 'https://cdn.example.com/h1.mp4');

    // 2. persist.apply offline with dtunes-media:// loads directly and seeks on loadedmetadata
    persist.apply({
        track: { id: 'd1', name: 'Desk', url: 'dtunes-media://track/d1' },
        time: 75
    });
    assert.equal(audio.src, 'dtunes-media://track/d1');
    audio.dispatchEvent('loadedmetadata');
    assert.equal(audio.currentTime, 75);
    assert.equal(seekBar.value, 75);
    assert.equal(context.currentProgress, 75 / 200);

    // 3. persist.apply offline BEFORE offlineStore.init finishes -> deferred restoreOfflineAudio restores blob: URL and seek time
    audio.src = '';
    audio.currentTime = 0;
    seekBar.value = 0;
    context.currentProgress = 0;
    offlineReady = false;
    downloadedIds.add('off-1');

    persist.apply({
        track: { id: 'off-1', name: 'Offline Track', url: 'https://cdn.example.com/off-1.mp4' },
        time: 42
    });
    assert.equal(audio.src, '', 'Should not set unreachable http URL while offline before offlineStore.init');
    assert.equal(apiCalls.length, 0, 'Must not call jiosaavnAPI.getSong while offline');

    // Now offlineStore.init completes
    offlineReady = true;
    const restored = await persist.restoreOfflineAudio();
    assert.equal(restored, true);
    assert.equal(audio.src, 'blob:restored/off-1');
    assert.equal(context.window.state.currentTrack.url, 'https://cdn.example.com/off-1.mp4', 'Must not overwrite persisted url with ephemeral blob:');
    audio.dispatchEvent('loadedmetadata');
    assert.equal(audio.currentTime, 42);
    assert.equal(seekBar.value, 42);
    assert.equal(context.currentProgress, 42 / 200);

    // 4. persist.apply offline when offlineStore is ALREADY initialized restores immediately via getPlayUrl
    audio.src = '';
    audio.currentTime = 0;
    seekBar.value = 0;
    persist.apply({
        track: { id: 'off-1', name: 'Offline Track' },
        time: 90
    });
    await new Promise(r => setImmediate(r));
    assert.equal(audio.src, 'blob:restored/off-1');
    audio.dispatchEvent('loadedmetadata');
    assert.equal(audio.currentTime, 90);
    assert.equal(seekBar.value, 90);

    // 5. Online fallback uses jiosaavnAPI.getSong when track has no URL (replaces undefined window.saavnClient)
    isOffline = false;
    audio.src = '';
    audio.currentTime = 0;
    seekBar.value = 0;
    persist.apply({
        track: { id: 'online-99', name: 'Online Track' },
        time: 30
    });
    await new Promise(r => setImmediate(r));
    assert.deepEqual(apiCalls, ['online-99']);
    assert.equal(audio.src, 'https://cdn.example.com/online-99.mp4');
    audio.dispatchEvent('loadedmetadata');
    assert.equal(audio.currentTime, 30);
    assert.equal(seekBar.value, 30);
});

test('Requirement 6: main.js calls persist.restoreOfflineAudio asynchronously after offlineStore.init', () => {
    assert.match(mainSource, /await offlineStore\.init\(\);[\s\S]*?persist\.restoreOfflineAudio\(\)/);
    assert.doesNotMatch(stateSource, /window\.saavnClient/, 'Undefined window.saavnClient fallback should be removed');
});
