const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function makeTrack(n, prefix = 'trk') {
    return {
        id: `${prefix}_${n}`,
        name: `Track ${n}`,
        title: `Track ${n}`,
        artist: `Artist ${n}`,
        img: `https://example.com/${prefix}_${n}.jpg`,
        url: `https://example.com/${prefix}_${n}.mp3`,
        duration: 180 + n
    };
}

function createFakeElement(id = '') {
    const classes = new Set();
    const listeners = new Map();
    const el = {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        disabled: false,
        style: { setProperty() {}, removeProperty() {} },
        dataset: {},
        scrollTop: 0,
        children: [],
        classList: {
            add: (...c) => c.forEach(x => x && classes.add(x)),
            remove: (...c) => c.forEach(x => x && classes.delete(x)),
            toggle: (c, force) => {
                if (typeof force === 'boolean') {
                    if (force) classes.add(c);
                    else classes.delete(c);
                    return force;
                }
                if (classes.has(c)) { classes.delete(c); return false; }
                classes.add(c); return true;
            },
            contains: (c) => classes.has(c),
        },
        setAttribute() {},
        removeAttribute() {},
        getAttribute() { return null; },
        focus() {},
        remove() {},
        appendChild(child) { el.children.push(child); child.parentNode = el; return child; },
        removeChild(child) { el.children = el.children.filter(c => c !== child); child.parentNode = null; return child; },
        addEventListener(type, fn) { listeners.set(type, fn); },
        removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        getBoundingClientRect() { return { top: 0, bottom: 54, left: 0, right: 300, width: 300, height: 54 }; },
        _listeners: listeners
    };
    return el;
}

function loadRealQueueRuntime() {
    const elements = new Map();
    const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, createFakeElement(id));
        return elements.get(id);
    };

    // Pre-create key DOM elements
    [
        'audio-el', 'queue-list', 'history-list', 'btn-clear-queue', 'btn-clear-queue-label',
        'btn-save-queue', 'btn-clear-history', 'fullscreen-queue-list', 'fullscreen-queue-count',
        'fs-btn-save-queue', 'playlist-modal', 'new-playlist-name', 'pl-song-search',
        'pl-search-results', 'pl-staged-area', 'pl-staged-songs', 'player-footer',
        'queue-wrapper', 'view-search', 'tab-upnext', 'tab-history', 'queue-tab-switch'
    ].forEach(getEl);

    const audioEl = getEl('audio-el');
    audioEl.paused = true;
    audioEl.currentTime = 0;
    audioEl.duration = 200;
    audioEl.volume = 1;
    audioEl.playbackRate = 1;
    audioEl.load = () => {};
    audioEl.play = async () => { audioEl.paused = false; };
    audioEl.pause = () => { audioEl.paused = true; };

    const calls = {
        playDirect: [],
        persistSave: 0,
        cloudSavePlaylist: [],
        toasts: [],
        preloadSrc: []
    };

    const storage = new Map();
    const localStorageMock = {
        getItem: (k) => storage.has(k) ? storage.get(k) : null,
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k)
    };

    const state = {
        queue: [],
        userQueue: [],
        idx: -1,
        shuffledOrder: [],
        shufflePointer: 0,
        shuffle: false,
        repeat: 0,
        playing: false,
        loading: false,
        loaded: false,
        currentTrack: null,
        upNextTriggered: false,
        fullscreenMode: false,
        activeQueueTab: 'upnext',
        nextTrackPreloadId: null,
        likedIds: [],
        libraryIds: [],
        playHistory: [],
        playlists: {},
        playlistStyles: {},
        _audioRetryCount: 0
    };

    const storeMap = new Map();
    let storeSeq = 0;
    const songStore = {
        songs: storeMap,
        add(song) {
            const id = `s_${++storeSeq}`;
            storeMap.set(id, song);
            return id;
        },
        get(id) { return storeMap.get(id) || null; }
    };

    const context = {
        console,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        Date,
        JSON,
        Promise,
        FALLBACK_ART: 'DTunes.svg',
        FLAT_EQUALIZER: { bass: 0, mid: 0, treble: 0 },
        state,
        songStore,
        stagedPlaylistSongs: [],
        playlistCoverDraft: { color: '#0ea5e9', icon: 'MusicNote', shape: 'Circle', cornerRadius: 20, starSides: 5 },
        localStorage: localStorageMock,
        navigator: { userAgent: 'Mozilla/5.0', platform: 'Linux', maxTouchPoints: 0, onLine: true },
        Audio: class MockAudio {
            constructor() { this._src = ''; }
            setAttribute() {}
            set src(v) { this._src = v; calls.preloadSrc.push(v); }
            get src() { return this._src; }
            load() {}
        },
        document: {
            body: createFakeElement('body'),
            getElementById: (id) => getEl(id),
            createElement: (tag) => createFakeElement(tag),
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener() {},
            removeEventListener() {}
        },
        window: {},
        deviceMode: { isMobileUI: () => false },
        persist: { save: () => { calls.persistSave++; } },
        cloudLibrary: { savePlaylist: (name) => { calls.cloudSavePlaylist.push(name); } },
        jiosaavnAPI: { getSong: async () => null, searchSongs: async () => [] },
        offlineStore: { isDownloaded: () => false, getPlayUrl: async () => null },
        homeView: { autoplayNextIntelligentTracks: async () => false },
        updateMarquees: () => {},
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        applyEqualizer: () => {},
        viz: { start() {}, stop() {} }
    };
    context.window = context;
    context.window.addEventListener = () => {};
    context.window.removeEventListener = () => {};
    context.window.__dtunesIsOffline = () => false;

    vm.createContext(context);

    const utilsCode = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
    const playerCode = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
    const uiCode = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');

    vm.runInContext(utilsCode, context);
    vm.runInContext(playerCode, context);
    vm.runInContext(uiCode, context);

    // Expose const bindings (player, ui, generateShuffledQueue, primeNextTrack) on context
    vm.runInContext(`
        this.__player = player;
        this.__ui = ui;
        this.__generateShuffledQueue = generateShuffledQueue;
        this.__primeNextTrack = primeNextTrack;
        this.__getStaged = () => stagedPlaylistSongs;
    `, context);

    const uiObj = context.__ui;
    const playerObj = context.__player;

    // Stub non-queue DOM helpers so ui.renderQueue / toggleModal run cleanly
    uiObj.adjustQueueMaxHeight = () => {};
    uiObj.updateAlbumCarouselPeeks = () => {};
    uiObj.initPlaylistCoverControls = () => {};
    uiObj.renderPlaylists = () => {};
    uiObj.updateMetadata = () => {};
    uiObj.setPlayerLoading = () => {};
    uiObj.updatePlayBtn = () => {};
    uiObj.enableControls = () => {};
    uiObj.showToast = (msg, type) => calls.toasts.push({ msg, type });

    // Spy on playDirect while preserving its core state updates
    const origPlayDirect = playerObj.playDirect;
    playerObj.playDirect = async (track) => {
        if (context.window.__dtunesIsOffline() && !context.offlineStore.isDownloaded(track.id)) {
            uiObj.showToast(`"${track.name}" is not downloaded for offline playback`, 'warning');
            return;
        }
        calls.playDirect.push(track);
        state.currentTrack = { ...track };
        uiObj.renderQueue();
        context.persist.save();
    };
    playerObj._origPlayDirect = origPlayDirect;

    return { context, state, player: playerObj, ui: uiObj, getEl, calls };
}

test('Queue Parity: playFromQueue advances manual and auto queues without duplicate replay', async (t) => {
    await t.test('clicking a manual queued track removes entries 0..index and plays target', () => {
        const { state, player, calls } = loadRealQueueRuntime();
        state.currentTrack = makeTrack(0);
        state.queue = [makeTrack(0), makeTrack(1), makeTrack(2)];
        state.idx = 0;
        state.userQueue = [makeTrack(10, 'man'), makeTrack(11, 'man'), makeTrack(12, 'man')];

        player.playFromQueue('manual', 1);

        assert.equal(calls.playDirect.length, 1);
        assert.equal(calls.playDirect[0].id, 'man_11');
        assert.deepEqual(state.userQueue.map(s => s.id), ['man_12']);
        assert.equal(state.idx, 0, 'auto queue idx stays untouched when playing manual track');
    });

    await t.test('clicking an auto queued track clears userQueue, advances idx, and next() never replays it', () => {
        const { state, player, calls } = loadRealQueueRuntime();
        state.queue = [makeTrack(0), makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)];
        state.idx = 0;
        state.currentTrack = state.queue[0];
        state.userQueue = [makeTrack(99, 'man')];
        state.shuffle = false;

        // Click 3rd upcoming auto track (index 2 -> trk_3)
        player.playFromQueue('auto', 2);

        assert.equal(state.userQueue.length, 0);
        assert.equal(state.idx, 3);
        assert.equal(state.currentTrack.id, 'trk_3');

        // Pressing Next advances to trk_4, never replaying trk_3
        player.next();
        assert.equal(state.idx, 4);
        assert.equal(calls.playDirect.at(-1).id, 'trk_4');
    });

    await t.test('clicking an auto queued track under shuffle advances shufflePointer and idx without replay', () => {
        const { state, player, calls } = loadRealQueueRuntime();
        state.queue = [makeTrack(0), makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)];
        state.idx = 0;
        state.currentTrack = state.queue[0];
        state.shuffle = true;
        state.shuffledOrder = [0, 4, 2, 1, 3];
        state.shufflePointer = 0;
        state.userQueue = [makeTrack(99, 'man')];

        // Upcoming auto in shuffle order: [trk_4 (idx 0), trk_2 (idx 1), trk_1 (idx 2), trk_3 (idx 3)]
        player.playFromQueue('auto', 1); // clicks trk_2

        assert.equal(state.userQueue.length, 0);
        assert.equal(state.shufflePointer, 2);
        assert.equal(state.idx, 2);
        assert.equal(state.currentTrack.id, 'trk_2');

        // Pressing Next advances to trk_1, never replaying trk_2
        player.next();
        assert.equal(state.shufflePointer, 3);
        assert.equal(state.idx, 1);
        assert.equal(calls.playDirect.at(-1).id, 'trk_1');
    });

    await t.test('offline-blocked queued track does not mutate queue state', () => {
        const { context, state, player, calls } = loadRealQueueRuntime();
        context.window.__dtunesIsOffline = () => true;
        context.offlineStore.isDownloaded = () => false;

        state.queue = [makeTrack(0), makeTrack(1), makeTrack(2)];
        state.idx = 0;
        state.currentTrack = state.queue[0];
        state.userQueue = [makeTrack(10, 'man'), makeTrack(11, 'man')];

        player.playFromQueue('manual', 1);
        assert.equal(state.userQueue.length, 2, 'manual queue unchanged when offline-blocked');
        assert.equal(calls.playDirect.length, 0);
        assert.ok(calls.toasts.some(t => t.type === 'warning'));

        player.playFromQueue('auto', 1);
        assert.equal(state.idx, 0, 'auto queue idx unchanged when offline-blocked');
        assert.equal(state.userQueue.length, 2);
    });
});

test('Queue Parity: reorderQueueItem works under shuffle and across manual/auto sections', async (t) => {
    await t.test('reordering auto tracks while shuffle is active updates shuffledOrder, preloads next, and persists', () => {
        const { state, ui, player, calls } = loadRealQueueRuntime();
        state.queue = [makeTrack(0), makeTrack(1), makeTrack(2), makeTrack(3)];
        state.idx = 0;
        state.currentTrack = state.queue[0];
        state.shuffle = true;
        state.shuffledOrder = [0, 3, 1, 2]; // upcoming: trk_3, trk_1, trk_2
        state.shufflePointer = 0;
        state.fullscreenMode = true;

        const beforeSave = calls.persistSave;
        // Move upcoming index 2 (trk_2) to upcoming index 0 (first up)
        ui.reorderQueueItem('auto', 2, 'auto', 0);

        assert.deepEqual(state.shuffledOrder, [0, 2, 3, 1]);
        assert.deepEqual(player.getUpcomingAutoTracks().map(s => s.id), ['trk_2', 'trk_3', 'trk_1']);
        assert.equal(state.nextTrackPreloadId, 'trk_2', 'primeNextTrack updates preload to new first upcoming song');
        assert.ok(calls.persistSave > beforeSave, 'persist.save called after shuffle reorder');
    });

    await t.test('dragging auto -> manual moves track into userQueue without duplicates (normal & shuffle)', () => {
        const { state, ui, player } = loadRealQueueRuntime();
        state.queue = [makeTrack(0), makeTrack(1), makeTrack(2), makeTrack(3)];
        state.idx = 0;
        state.currentTrack = state.queue[0];
        state.userQueue = [makeTrack(10, 'man')];
        state.shuffle = true;
        state.shuffledOrder = [0, 3, 1, 2]; // upcoming auto: [trk_3, trk_1, trk_2]
        state.shufflePointer = 0;

        // Drag trk_1 (auto index 1) into manual at index 0
        ui.reorderQueueItem('auto', 1, 'manual', 0);

        assert.deepEqual(state.userQueue.map(s => s.id), ['trk_1', 'man_10']);
        assert.deepEqual(player.getUpcomingAutoTracks().map(s => s.id), ['trk_3', 'trk_2']);
        assert.equal(state.shuffledOrder.length, state.queue.length, 'shuffledOrder stays aligned with queue length');
        assert.equal(state.queue[state.idx].id, 'trk_0', 'state.idx still points to currentTrack');
    });

    await t.test('dragging manual -> auto moves track out of userQueue into upcoming auto (shuffle)', () => {
        const { state, ui, player } = loadRealQueueRuntime();
        state.queue = [makeTrack(0), makeTrack(1), makeTrack(2)];
        state.idx = 0;
        state.currentTrack = state.queue[0];
        state.userQueue = [makeTrack(10, 'man'), makeTrack(11, 'man')];
        state.shuffle = true;
        state.shuffledOrder = [0, 2, 1]; // upcoming auto: [trk_2, trk_1]
        state.shufflePointer = 0;

        // Drag man_10 (manual index 0) into auto at index 1 (between trk_2 and trk_1)
        ui.reorderQueueItem('manual', 0, 'auto', 1);

        assert.deepEqual(state.userQueue.map(s => s.id), ['man_11']);
        assert.deepEqual(player.getUpcomingAutoTracks().map(s => s.id), ['trk_2', 'man_10', 'trk_1']);
        assert.equal(state.shuffledOrder.length, state.queue.length);
    });
});

test('Queue Parity: pagination shows 25 tracks initially and expands by 25 on Show more', () => {
    const { state, ui, getEl } = loadRealQueueRuntime();
    state.queue = Array.from({ length: 41 }, (_, i) => makeTrack(i));
    state.idx = 0;
    state.currentTrack = state.queue[0];

    ui.renderQueue();
    const listHtml1 = getEl('queue-list').innerHTML;
    const rowCount1 = (listHtml1.match(/data-queue-section="auto"/g) || []).length;
    assert.equal(rowCount1, 25, 'initial render displays 25 upcoming auto tracks');
    assert.ok(listHtml1.includes('Show more (15 remaining)'), 'Show more button displays remaining count');

    ui.showMoreQueue();
    const listHtml2 = getEl('queue-list').innerHTML;
    const rowCount2 = (listHtml2.match(/data-queue-section="auto"/g) || []).length;
    assert.equal(rowCount2, 40, 'clicking Show more reveals all remaining 15 tracks');
    assert.ok(!listHtml2.includes('Show more'), 'Show more button hides once all tracks are visible');
});

test('Queue Parity: Save button stages active queue tracks and creates playlist', () => {
    const { context, state, ui, getEl, calls } = loadRealQueueRuntime();
    // Empty queue -> Save disabled
    ui.renderQueue();
    assert.equal(getEl('btn-save-queue').disabled, true);

    state.queue = [makeTrack(0), makeTrack(1), makeTrack(2)];
    state.idx = 0;
    state.currentTrack = state.queue[0];
    state.userQueue = [makeTrack(10, 'man')];
    state.shuffle = true;
    state.shuffledOrder = [0, 2, 1];
    state.shufflePointer = 0;

    ui.renderQueue();
    assert.equal(getEl('btn-save-queue').disabled, false);

    ui.saveQueueAsPlaylist();
    const staged = context.__getStaged();
    assert.deepEqual(Array.from(staged, s => s.id), ['trk_0', 'man_10', 'trk_2', 'trk_1']);
    assert.equal(getEl('playlist-modal').classList.contains('hidden'), false);

    getEl('new-playlist-name').value = 'Late Night Session';
    ui.createPlaylist();
    assert.deepEqual(Array.from(state.playlists['Late Night Session'], s => s.id), ['trk_0', 'man_10', 'trk_2', 'trk_1']);
    assert.deepEqual(calls.cloudSavePlaylist, ['Late Night Session']);
});

test('Queue Parity: Fullscreen queue mirrors shuffle order, sections, controls, and pointer reorder', () => {
    const { state, player, ui, getEl, calls } = loadRealQueueRuntime();
    state.queue = [makeTrack(0), makeTrack(1), makeTrack(2), makeTrack(3)];
    state.idx = 0;
    state.currentTrack = state.queue[0];
    state.userQueue = [makeTrack(10, 'man')];
    state.shuffle = true;
    state.shuffledOrder = [0, 3, 1, 2];
    state.shufflePointer = 0;
    state.fullscreenMode = true;

    ui.renderQueue();
    const fsList = getEl('fullscreen-queue-list');
    const fsHtml = fsList.innerHTML;

    assert.ok(fsHtml.includes('Queued by you'), 'fullscreen queue renders Queued by you label');
    assert.ok(fsHtml.includes('Next in line'), 'fullscreen queue renders Next in line label');
    assert.ok(fsHtml.includes('queue-drag-handle'), 'fullscreen queue renders drag handles');
    assert.ok(fsHtml.includes('data-remove-queue-section="auto"'), 'fullscreen queue renders delegated remove buttons');
    assert.ok(fsHtml.includes('data-queue-section="auto"'), 'fullscreen queue renders delegated queue section attributes');
    assert.ok(!fsHtml.includes('onclick='), 'fullscreen queue avoids inline onclick handlers');
    assert.ok(!fsHtml.includes('playSongById('), 'fullscreen queue does not use playSongById');

    // Verify exact shuffle order in fullscreen HTML: Track 3 before Track 1 before Track 2
    const idx3 = fsHtml.indexOf('Track 3<');
    const idx1 = fsHtml.indexOf('Track 1<');
    const idx2 = fsHtml.indexOf('Track 2<');
    assert.ok(idx3 > -1 && idx1 > idx3 && idx2 > idx1, 'fullscreen queue matches exact shuffle order');
    assert.equal(typeof fsList._pointerDownHandler, 'function', 'pointer reorder bound to #fullscreen-queue-list');
    assert.equal(getEl('fs-btn-save-queue').disabled, false);

    // Verify delegated click handler invokes playFromQueue for row clicks and removeFromQueue for remove clicks
    const clickHandler = fsList._listeners.get('click');
    assert.equal(typeof clickHandler, 'function', 'delegated click listener bound to #fullscreen-queue-list');
    fsList.contains = () => true;

    const fakeRemoveBtn = {
        dataset: { removeQueueSection: 'manual', removeQueueIndex: '0' },
        closest: (sel) => sel === 'button[data-remove-queue-section]' ? fakeRemoveBtn : null
    };
    let removeStopped = false;
    clickHandler({ target: fakeRemoveBtn, stopPropagation() { removeStopped = true; } });
    assert.equal(removeStopped, true);
    assert.equal(state.userQueue.length, 0, 'delegated remove click removes manual queued track');

    const fakeRow = {
        dataset: { queueStoreId: 's_1', queueSection: 'auto', queueIndex: '1' },
        closest: (sel) => sel === '[data-queue-store-id]' ? fakeRow : null
    };
    clickHandler({ target: fakeRow, stopPropagation() {} });
    assert.equal(calls.playDirect.at(-1).id, 'trk_1', 'delegated row click invokes player.playFromQueue and advances to Track 1');
    assert.equal(state.shufflePointer, 2);
});
