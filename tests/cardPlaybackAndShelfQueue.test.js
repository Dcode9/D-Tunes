const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');
const playerSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const stylesSource = fs.readFileSync(path.join(ROOT, 'src', 'css', 'styles.css'), 'utf8');

function createMockAudio() {
    const listeners = new Map();
    return {
        src: '',
        crossOrigin: '',
        preload: '',
        loop: false,
        paused: true,
        currentTime: 0,
        duration: 210,
        volume: 1,
        loadCalls: 0,
        playCalls: 0,
        pauseCalls: 0,
        setAttribute() {},
        removeAttribute() {},
        addEventListener(evt, fn) {
            if (!listeners.has(evt)) listeners.set(evt, []);
            listeners.get(evt).push(fn);
        },
        removeEventListener() {},
        dispatch(evt) {
            for (const fn of (listeners.get(evt) || [])) fn({ type: evt, target: this });
        },
        load() {
            this.loadCalls += 1;
        },
        async play() {
            this.playCalls += 1;
            this.paused = false;
            this.dispatch('play');
        },
        pause() {
            this.pauseCalls += 1;
            this.paused = true;
            this.dispatch('pause');
        }
    };
}

function loadPlayerRuntime({ isOffline = false, downloaded = [] } = {}) {
    const audioEl = createMockAudio();
    const seekBar = { value: 0, max: 210 };
    const downloadedSet = new Set(downloaded.map(String));
    const recEvents = [];
    const toasts = [];
    let syncCalls = 0;

    const songMap = new Map();
    const songStore = {
        songs: songMap,
        add(song) {
            const key = String(song.id ?? song.saavn_id);
            songMap.set(key, song);
            return key;
        },
        get(id) { return songMap.get(String(id)); },
        clear() { songMap.clear(); }
    };

    const shelfMap = new Map();
    const shelfStore = {
        shelves: shelfMap,
        set(shelfId, songs) {
            shelfMap.set(String(shelfId), songs.filter(Boolean));
            return String(shelfId);
        },
        get(shelfId) { return shelfMap.get(String(shelfId)); },
        clear() { shelfMap.clear(); }
    };

    const state = {
        queue: [],
        userQueue: [],
        idx: -1,
        currentTrack: null,
        playing: false,
        loading: false,
        loaded: false,
        shuffle: false,
        shuffledOrder: [],
        shufflePointer: 0,
        repeat: 0,
        userPaused: false,
        upNextTriggered: false,
        playHistory: [],
        likedIds: [],
        likedArtists: [],
        libraryIds: [],
        playlists: {}
    };

    const elements = {
        'audio-el': audioEl,
        'seek-bar': seekBar,
        'view-search': { classList: { contains: () => true } },
        'view-home': { classList: { contains: () => true } }
    };

    const win = {
        __dtunesIsOffline: () => isOffline,
        __dtunesIsOnline: () => !isOffline,
        addEventListener() {},
        removeEventListener() {},
        recommendationClient: {
            recordEvent: (type, song, details) => recEvents.push({ type, song, details })
        },
        syncCardPlayState: () => { syncCalls += 1; },
        songStore,
        shelfStore
    };

    const context = vm.createContext({
        window: win,
        document: {
            getElementById: (id) => elements[id] || null,
            querySelector: () => null,
            querySelectorAll: () => [],
            body: { classList: { add() {}, remove() {}, contains: () => false } },
            documentElement: { style: { setProperty() {} } },
            addEventListener() {}
        },
        navigator: {
            userAgent: 'Mozilla/5.0',
            platform: 'Linux',
            maxTouchPoints: 0,
            onLine: !isOffline,
            mediaSession: { playbackState: 'none', setActionHandler() {}, setPositionState() {} }
        },
        Audio: function MockPreloadAudio() {
            return createMockAudio();
        },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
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
        JIOSAAVN_API: 'https://example.invalid',
        FALLBACK_ART: 'DTunes.svg',
        state,
        songStore,
        shelfStore,
        offlineStore: {
            isDownloaded: (id) => downloadedSet.has(String(id)),
            getPlayUrl: async (id) => `blob:offline/${id}`
        },
        jiosaavnAPI: {
            isStreamingUrl: (u) => typeof u === 'string' && (u.startsWith('http') || u.startsWith('blob:')),
            getBestUrl: (song) => song.url || `https://stream.example/${song.id}.mp4`,
            getSong: async () => null,
            normalizeSong: (s) => s
        },
        isAudioContextInitialized: true,
        audioContext: null,
        setupAudioContext: () => {},
        applyEqualizer: () => {},
        ui: {
            updateMetadata() {},
            setPlayerLoading() {},
            updatePlayBtn() {},
            renderQueue() {},
            renderHistory() {},
            enableControls() {},
            showToast: (msg, type) => toasts.push({ msg, type }),
            updateMediaSession() {},
            updateNextPreview() {}
        },
        persist: { save() {} },
        utils: {
            formatTime: (s) => String(s),
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? '')
        },
        homeView: {
            autoplayNextIntelligentTracks: async () => false,
            renderRecentlyPlayed: () => {}
        },
        cloudLibrary: { recordPlay() {} },
        dbSync: { saveHistory() {} }
    });

    vm.runInContext(playerSource + '\n;window.player = player;', context, { filename: 'player.js' });
    return {
        context,
        window: win,
        state,
        audioEl,
        seekBar,
        songStore,
        shelfStore,
        recEvents,
        toasts,
        getSyncCalls: () => syncCalls,
        player: win.player
    };
}

function loadUiRuntime({ isOffline = false, downloaded = [], currentTrack = null, playing = false } = {}) {
    const songMap = new Map();
    const songStore = {
        add(song) {
            const key = String(song.id ?? song.saavn_id);
            songMap.set(key, song);
            return key;
        },
        get(id) { return songMap.get(String(id)); }
    };
    const downloadedSet = new Set(downloaded.map(String));
    const win = {
        addEventListener() {},
        removeEventListener() {},
        __dtunesIsOffline: () => isOffline,
        __dtunesIsOnline: () => !isOffline
    };
    const state = {
        currentTrack,
        playing,
        likedArtists: [],
        playHistory: []
    };
    const context = vm.createContext({
        window: win,
        document: {
            getElementById: () => null,
            querySelectorAll: () => [],
            documentElement: { style: { setProperty() {} } },
            body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } }
        },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        console: { warn() {}, log() {}, error() {} },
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
        songStore,
        offlineStore: { isDownloaded: (id) => downloadedSet.has(String(id)) },
        utils: {
            escapeHtml: (s) => String(s ?? '').replace(/"/g, '&quot;'),
            escapeJs: (s) => String(s ?? '').replace(/'/g, "\\'")
        },
        deviceMode: { isMobileUI: () => false },
        player: { likeSong() {}, addNext() {}, addToQueue() {} }
    });
    vm.runInContext(uiSource, context, { filename: 'ui.js' });
    return { ui: context.window.ui, songStore };
}

test('shelfStore registry in state.js supports set, get, delete, clear, and bounded eviction', () => {
    const win = {};
    const storeBlockMatch = stateSource.match(/const SHELF_STORE_MAX_ENTRIES = [\s\S]*?window\.shelfStore = shelfStore;/);
    assert.ok(storeBlockMatch, 'shelfStore definition must exist in src/js/state.js');
    const context = vm.createContext({ window: win, Map, Array, String });
    vm.runInContext(storeBlockMatch[0], context);
    const { shelfStore } = win;
    assert.ok(shelfStore, 'window.shelfStore should be exposed');

    const tracks = [{ id: 't1', name: 'One' }, null, { id: 't2', name: 'Two' }];
    assert.equal(shelfStore.set('home:trending', tracks), 'home:trending');
    assert.deepEqual(shelfStore.get('home:trending'), [{ id: 't1', name: 'One' }, { id: 't2', name: 'Two' }]);
    assert.equal(shelfStore.delete('home:trending'), true);
    assert.equal(shelfStore.get('home:trending'), undefined);

    for (let i = 0; i < 65; i++) {
        shelfStore.set(`shelf:${i}`, [{ id: `s${i}` }]);
    }
    assert.equal(shelfStore.shelves.size, 60);
    assert.equal(shelfStore.get('shelf:0'), undefined);
    assert.ok(shelfStore.get('shelf:64'));

    shelfStore.clear();
    assert.equal(shelfStore.shelves.size, 0);
});

test('ui.createCard stays backward compatible for 1-arg calls and wires shelf context + aria-label for 2-arg calls', () => {
    const song = { id: 'bairan', name: 'Bairan', artist: 'Banjaare', img: 'cover.jpg', url: 'https://stream.example/bairan.mp4' };

    const { ui: inactiveUi } = loadUiRuntime({ currentTrack: null, playing: false });
    const singleArgHtml = inactiveUi.createCard(song);
    assert.ok(singleArgHtml.includes(`onclick="playSongById('bairan')"`), '1-arg call keeps single-arg playSongById');
    assert.ok(singleArgHtml.includes(`aria-label="Play Bairan"`), 'Inactive card has Play aria-label');

    const shelfHtml = inactiveUi.createCard(song, { shelfId: 'home:trending', index: 2 });
    assert.ok(shelfHtml.includes(`onclick="playSongById('bairan', 'home:trending', 2)"`), '2-arg call passes shelfId and index');

    const { ui: playingUi } = loadUiRuntime({ currentTrack: song, playing: true });
    const playingHtml = playingUi.createCard(song, { shelfId: 'home:trending', index: 0 });
    assert.ok(playingHtml.includes('is-current is-playing'), 'Active playing card includes is-current is-playing');
    assert.ok(playingHtml.includes(`aria-label="Pause Bairan"`), 'Active playing card has Pause aria-label');
});

test('Clicking an active playing Home card pauses in place and resumes without reloading audio or emitting skip/repeat telemetry', async () => {
    const rt = loadPlayerRuntime();
    const s1 = { id: 's1', name: 'Bairan', artist: 'Banjaare', url: 'https://stream.example/s1.mp4', duration: 230 };
    const s2 = { id: 's2', name: 'Sheesha', artist: 'Shubh', url: 'https://stream.example/s2.mp4', duration: 200 };
    rt.shelfStore.set('home:trending', [s1, s2]);
    const id1 = rt.songStore.add(s1);

    // Initial click starts playback
    rt.window.playSongById(id1, 'home:trending', 0);
    await new Promise(r => setTimeout(r, 10));

    assert.equal(rt.state.playing, true);
    assert.equal(rt.state.loaded, true);
    assert.equal(rt.audioEl.loadCalls, 1);

    // Simulate listener progressing to 1:42 (102s)
    rt.audioEl.currentTime = 102;
    rt.seekBar.value = 102;
    const eventsBeforeToggle = rt.recEvents.length;

    // Click active playing card -> pauses at 102s
    rt.window.playSongById(id1, 'home:trending', 0);
    assert.equal(rt.state.playing, false, 'Clicking active playing card pauses playback');
    assert.equal(rt.audioEl.paused, true);
    assert.equal(rt.audioEl.currentTime, 102, 'Paused timestamp is preserved');
    assert.equal(rt.seekBar.value, 102, 'Seekbar is not reset');
    assert.equal(rt.audioEl.loadCalls, 1, 'audio.load() is NOT called on pause');
    assert.equal(rt.recEvents.length, eventsBeforeToggle, 'Zero skip/repeat events emitted on pause');

    // Click same paused card again -> resumes at 102s
    rt.window.playSongById(id1, 'home:trending', 0);
    await new Promise(r => setTimeout(r, 10));
    assert.equal(rt.state.playing, true, 'Clicking paused active card resumes playback');
    assert.equal(rt.audioEl.paused, false);
    assert.equal(rt.audioEl.currentTime, 102, 'Resumed from paused timestamp without resetting');
    assert.equal(rt.audioEl.loadCalls, 1, 'audio.load() is NOT called on resume');
    assert.equal(rt.recEvents.length, eventsBeforeToggle, 'Zero skip/repeat events emitted on resume');
});

test('Clicking an inactive shelf card queues the shelf in order, preserves userQueue, and advances with Next', async () => {
    const rt = loadPlayerRuntime();
    const tracks = [
        { id: 't1', name: 'Track 1', url: 'https://stream.example/t1.mp4' },
        { id: 't2', name: 'Track 2', url: 'https://stream.example/t2.mp4' },
        { id: 't3', name: 'Track 3', url: 'https://stream.example/t3.mp4' },
        { id: 't4', name: 'Track 4', url: 'https://stream.example/t4.mp4' }
    ];
    const manualTrack = { id: 'u1', name: 'Play Next Song', url: 'https://stream.example/u1.mp4' };
    rt.state.userQueue = [manualTrack];
    rt.shelfStore.set('home:trending', tracks);
    const id3 = rt.songStore.add(tracks[2]);

    // Click 3rd card (index 2)
    rt.window.playSongById(id3, 'home:trending', 2);
    await new Promise(r => setTimeout(r, 10));

    assert.deepEqual(Array.from(rt.state.queue, t => t.id), ['t1', 't2', 't3', 't4'], 'Entire shelf loaded in order');
    assert.equal(rt.state.idx, 2, 'state.idx points to clicked card');
    assert.deepEqual(Array.from(rt.state.userQueue, t => t.id), ['u1'], 'Manual userQueue preserved ahead of shelf');

    // Next first plays manual userQueue track
    rt.player.next();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(rt.state.currentTrack.id, 'u1');

    // Next after userQueue advances to Track 4 from shelf
    rt.player.next();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(rt.state.idx, 3);
    assert.equal(rt.state.currentTrack.id, 't4');
});

test('Clicking an inactive shelf card with shuffle enabled generates shuffledOrder starting at clicked idx', async () => {
    const rt = loadPlayerRuntime();
    const tracks = [
        { id: 'a1', name: 'A1', url: 'https://stream.example/a1.mp4' },
        { id: 'a2', name: 'A2', url: 'https://stream.example/a2.mp4' },
        { id: 'a3', name: 'A3', url: 'https://stream.example/a3.mp4' },
        { id: 'a4', name: 'A4', url: 'https://stream.example/a4.mp4' }
    ];
    rt.state.shuffle = true;
    rt.state.shuffledOrder = [0, 1];
    rt.state.shufflePointer = 1;
    rt.shelfStore.set('ai-mix:mix-1', tracks);
    const id2 = rt.songStore.add(tracks[1]);

    rt.window.playSongById(id2, 'ai-mix:mix-1', 1);
    await new Promise(r => setTimeout(r, 10));

    assert.equal(rt.state.idx, 1);
    assert.equal(rt.state.shufflePointer, 0);
    assert.equal(rt.state.shuffledOrder.length, 4);
    assert.equal(rt.state.shuffledOrder[0], 1, 'Shuffled order starts at clicked track index');

    const expectedNextIdx = rt.state.shuffledOrder[1];
    rt.player.next();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(rt.state.currentTrack.id, tracks[expectedNextIdx].id, 'Next follows shuffled shelf order');
});

test('Offline mode queues only downloaded shelf tracks and ignores blocked cards without overwriting queue', async () => {
    const rt = loadPlayerRuntime({ isOffline: true, downloaded: ['d2', 'd4'] });
    const tracks = [
        { id: 'd1', name: 'Not Downloaded 1', url: 'https://stream.example/d1.mp4' },
        { id: 'd2', name: 'Downloaded 2', url: 'https://stream.example/d2.mp4' },
        { id: 'd3', name: 'Not Downloaded 3', url: 'https://stream.example/d3.mp4' },
        { id: 'd4', name: 'Downloaded 4', url: 'https://stream.example/d4.mp4' }
    ];
    rt.shelfStore.set('home:offline-recent', tracks);
    const idBlocked = rt.songStore.add(tracks[0]);
    const idDownloaded = rt.songStore.add(tracks[3]);

    // Clicking downloaded track d4 (shelf index 3) queues only [d2, d4] with idx = 1
    rt.window.playSongById(idDownloaded, 'home:offline-recent', 3);
    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(Array.from(rt.state.queue, t => t.id), ['d2', 'd4']);
    assert.equal(rt.state.idx, 1);
    assert.equal(rt.state.currentTrack.id, 'd4');

    // Clicking blocked track d1 must not overwrite state.queue or currentTrack
    rt.window.playSongById(idBlocked, 'home:offline-recent', 0);
    assert.deepEqual(Array.from(rt.state.queue, t => t.id), ['d2', 'd4']);
    assert.equal(rt.state.currentTrack.id, 'd4');
    assert.ok(rt.toasts.some(t => t.msg.includes('not downloaded')));
});

test('All Home shelf builders in ai-hub.js register shelfStore and pass shelfContext to ui.createCard', () => {
    const expectedShelfIds = [
        'ai-mix:${playlistId}',
        'home:downloads',
        'home:library',
        'home:offline-recent',
        'home:cached-trending',
        'home:trending',
        'home:recent'
    ];
    for (const id of expectedShelfIds) {
        assert.ok(aiHubSource.includes(id), `ai-hub.js must register shelf "${id}"`);
    }
    const bareCreateCardCalls = aiHubSource.match(/ui\.createCard\([^,)]+\)/g) || [];
    assert.equal(bareCreateCardCalls.length, 0, 'All Home ui.createCard calls in ai-hub.js must pass shelfContext');
});

test('Active playing card CSS adds persistent tonal glow and visible Pause overlay', () => {
    assert.match(stylesSource, /\.scroll-card\.sc-card\.is-playing\s*\{[^}]*box-shadow:/, 'Active playing card must have persistent tonal glow box-shadow');
    assert.match(stylesSource, /\.sc-card\.is-playing\s+\.sc-play\s*\{[^}]*display:\s*block/, 'Active playing card must display Pause icon persistently');
});
