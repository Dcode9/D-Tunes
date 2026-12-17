const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const utilsSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'utils.js'), 'utf8');
const playerSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');
const desktopSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');

function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createAudioMock() {
    const listeners = new Map();
    const calls = {
        load: 0,
        play: 0,
        pause: 0,
        removeAttribute: [],
        setAttribute: [],
        srcHistory: []
    };
    let _src = '';
    const attrs = new Map();
    const audio = {
        get src() { return _src; },
        set src(val) {
            _src = String(val || '');
            calls.srcHistory.push(_src);
        },
        crossOrigin: null,
        preload: '',
        loop: false,
        paused: true,
        ended: false,
        currentTime: 0,
        duration: 180,
        volume: 1,
        playbackRate: 1,
        error: null,
        setAttribute(name, val) {
            attrs.set(name, String(val));
            calls.setAttribute.push([name, String(val)]);
            if (name === 'crossorigin') this.crossOrigin = String(val);
        },
        getAttribute(name) {
            return attrs.get(name) || null;
        },
        removeAttribute(name) {
            attrs.delete(name);
            calls.removeAttribute.push(name);
            if (name === 'crossorigin') this.crossOrigin = null;
        },
        load() {
            calls.load++;
        },
        playImpl: async () => {},
        play() {
            calls.play++;
            this.paused = false;
            return Promise.resolve(this.playImpl());
        },
        pause() {
            calls.pause++;
            this.paused = true;
        },
        addEventListener(evt, fn) {
            if (!listeners.has(evt)) listeners.set(evt, []);
            listeners.get(evt).push(fn);
        },
        removeEventListener(evt, fn) {
            const list = listeners.get(evt) || [];
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        _calls: calls
    };
    return audio;
}

function createPlayerSandbox(overrides = {}) {
    const env = createTestEnvironment();
    const audio = createAudioMock();

    // Ensure required DOM elements exist
    const origGetById = env.document.getElementById.bind(env.document);
    const elements = new Map();
    const makeEl = (id) => {
        const el = env.document.createElement('div');
        el.id = id;
        return el;
    };
    elements.set('audio-el', audio);
    for (const id of ['view-search', 'view-home', 'view-playlist', 'queue-wrapper', 'player-footer', 'seek-bar', 'seek-current-time', 'seek-duration-time', 'seek-tooltip', 'seek-bar-track', 'viz-canvas', 'history-list', 'playlist-view-title', 'preferred-language-select']) {
        const el = makeEl(id);
        if (id === 'view-search' || id === 'view-home' || id === 'view-playlist') {
            el.classList.add('hidden');
        }
        elements.set(id, el);
    }
    env.document.getElementById = (id) => elements.get(id) || origGetById(id);

    const state = {
        queue: [],
        userQueue: [],
        idx: -1,
        shuffle: false,
        shuffledOrder: [],
        shufflePointer: 0,
        repeat: 0,
        playing: false,
        loading: false,
        loaded: false,
        userPaused: false,
        currentTrack: null,
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: [],
        playlists: {},
        nextTrackPreloadId: null,
        upNextTriggered: false,
        _audioRetryCount: 0,
        ...(overrides.state || {})
    };

    const uiCalls = { renderQueue: 0, updatePlayBtn: 0, setPlayerLoading: [], updateMetadata: [], toasts: [] };
    const ui = {
        updateMetadata: (track, opts) => { uiCalls.updateMetadata.push({ track, opts }); },
        setPlayerLoading: (v) => { uiCalls.setPlayerLoading.push(v); },
        updatePlayBtn: () => { uiCalls.updatePlayBtn++; },
        enableControls: () => {},
        renderQueue: () => {
            uiCalls.renderQueue++;
            // Mirror real ui.js L2913 check to ensure shuffledOrder is already synced before renderQueue
            if (state.shuffle && (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length)) {
                uiCalls.shuffleDesyncAtRender = true;
            }
        },
        renderHistory: () => {},
        renderPlaylists: () => {},
        renderLibraryLists: () => {},
        updateShuffleBtn: () => {},
        updateRepeatBtn: () => {},
        showToast: (msg, type) => { uiCalls.toasts.push({ msg, type }); },
        getCurrentView: () => 'home',
        ...(overrides.ui || {})
    };

    const jiosaavnAPI = {
        isStreamingUrl: (u) => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://') || u.startsWith('blob:')),
        getSong: async () => null,
        searchSongs: async () => [],
        fetchWithRetry: async () => ({ data: {} }),
        normalizeSong: (s) => s,
        ...(overrides.jiosaavnAPI || {})
    };

    const offlineStore = overrides.offlineStore || {
        isDownloaded: () => false,
        getPlayUrl: async () => null
    };

    const homeView = {
        renderRecentlyPlayed: () => {},
        autoplayNextIntelligentTracks: async () => false,
        ...(overrides.homeView || {})
    };

    const persist = { save: () => {} };
    const cloudLibrary = { flushPlaybackState: () => {}, setLiked: () => {}, setLibrary: () => {} };
    const songStore = { songs: new Map(), get: () => null, add: () => 'id' };

    env.window.ui = ui;
    env.window.state = state;
    env.window.jiosaavnAPI = jiosaavnAPI;
    env.window.offlineStore = offlineStore;
    env.window.homeView = homeView;
    env.window.__dtunesIsOffline = () => false;
    env.window.__dtunesIsOnline = () => true;

    const contextObj = {
        window: env.window,
        document: env.document,
        navigator: { userAgent: 'Mozilla/5.0', platform: 'Linux', maxTouchPoints: 0, onLine: true },
        localStorage: env.localStorage,
        sessionStorage: env.sessionStorage,
        Audio: function () { return createAudioMock(); },
        CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        Promise,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Math,
        Date,
        JSON,
        Map,
        Set,
        RegExp,
        Error,
        FALLBACK_ART: 'assets/DTunes.svg',
        JIOSAAVN_API: 'https://api.example.com',
        isAudioContextInitialized: true,
        audioContext: null,
        setupAudioContext: () => {},
        applyEqualizer: () => {},
        currentProgress: 0,
        state,
        ui,
        jiosaavnAPI,
        offlineStore,
        homeView,
        persist,
        cloudLibrary,
        songStore,
        switchToNextApi: () => false
    };

    const context = vm.createContext(contextObj);
    vm.runInContext(utilsSource, context);
    vm.runInContext(playerSource, context);

    return {
        context,
        env,
        audio,
        state,
        ui,
        uiCalls,
        jiosaavnAPI,
        offlineStore,
        homeView,
        player: context.window.player
    };
}

test('Playback Request-Token Guards & Atomic Shuffle Append', async (t) => {

    await t.test('AC1a: Stale offlineStore.getPlayUrl in player.playDirect leaves audio.src and state.currentTrack on newer track', async () => {
        const offlineDecryption = deferred();
        const offlineTrack = { id: 'off-1', name: 'Offline Track', artist: 'Artist A', duration: 200 };
        const onlineTrack = { id: 'on-2', name: 'Online Track', artist: 'Artist B', url: 'https://cdn.example.com/on-2.mp3', duration: 210 };

        const sb = createPlayerSandbox({
            offlineStore: {
                isDownloaded: (id) => id === 'off-1',
                getPlayUrl: () => offlineDecryption.promise
            }
        });

        const firstPlay = sb.player.playDirect(offlineTrack);
        const secondPlay = sb.player.playDirect(onlineTrack);
        await secondPlay;

        assert.equal(sb.state.currentTrack.id, 'on-2');
        assert.equal(sb.audio.src, 'https://cdn.example.com/on-2.mp3');

        // Resolve stale offline decryption late
        offlineDecryption.resolve('blob:offline-1');
        await firstPlay;

        assert.equal(sb.state.currentTrack.id, 'on-2', 'Stale offline decryption must not overwrite currentTrack');
        assert.equal(sb.audio.src, 'https://cdn.example.com/on-2.mp3', 'Stale offline decryption must not overwrite audio.src');
    });

    await t.test('AC1b: desktop.js patchPlayback runs offlineStore.getPlayUrl under playRequestId so stale decryption cannot hijack', async () => {
        const offlineDecryption = deferred();
        const offlineTrack = { id: 'off-desktop-1', name: 'Desktop Offline', artist: 'Artist A', duration: 200 };
        const onlineTrack = { id: 'on-desktop-2', name: 'Desktop Online', artist: 'Artist B', url: 'https://cdn.example.com/on-d2.mp3', duration: 210 };

        const sb = createPlayerSandbox({
            offlineStore: {
                isDownloaded: (id) => id === 'off-desktop-1',
                getPlayUrl: () => offlineDecryption.promise
            }
        });

        // Boot desktop.js in Electron Desktop mode so patchPlayback wraps window.player.playDirect
        sb.env.window.electronAPI = { isDesktopApp: true };
        sb.env.document.readyState = 'complete';
        vm.runInContext(desktopSource, sb.context);

        assert.equal(sb.env.window.player.__dtunesOfflinePatched, true, 'desktop.js should patch player.playDirect');

        const firstPlay = sb.env.window.player.playDirect(offlineTrack);
        const secondPlay = sb.env.window.player.playDirect(onlineTrack);
        await secondPlay;

        assert.equal(sb.state.currentTrack.id, 'on-desktop-2');
        assert.equal(sb.audio.src, 'https://cdn.example.com/on-d2.mp3');

        offlineDecryption.resolve('blob:desktop-offline-1');
        await firstPlay;

        assert.equal(sb.state.currentTrack.id, 'on-desktop-2', 'Stale desktop offline decryption must not hijack currentTrack');
        assert.equal(sb.audio.src, 'https://cdn.example.com/on-d2.mp3', 'Stale desktop offline decryption must not hijack audio.src');
    });

    await t.test('AC2: Stale jiosaavnAPI.searchSongs resolution in player.playDirect leaves audio.src and state.currentTrack unchanged', async () => {
        const searchDef = deferred();
        const unresolvedTrack = { id: 'unres-1', name: 'Unresolved Track', artist: 'Artist X', duration: 190 };
        const newerTrack = { id: 'new-2', name: 'Newer Track', artist: 'Artist Y', url: 'https://cdn.example.com/new-2.mp3', duration: 205 };

        const sb = createPlayerSandbox({
            jiosaavnAPI: {
                getSong: async () => null,
                searchSongs: () => searchDef.promise
            }
        });

        const firstPlay = sb.player.playDirect(unresolvedTrack);
        // Yield so getSong completes and searchSongs is invoked
        await new Promise((r) => setTimeout(r, 0));

        const secondPlay = sb.player.playDirect(newerTrack);
        await secondPlay;

        assert.equal(sb.state.currentTrack.id, 'new-2');
        assert.equal(sb.audio.src, 'https://cdn.example.com/new-2.mp3');

        searchDef.resolve([{ id: 'unres-1', name: 'Unresolved Track', artist: 'Artist X', url: 'https://cdn.example.com/unres-1.mp3' }]);
        await firstPlay;

        assert.equal(sb.state.currentTrack.id, 'new-2', 'Stale search fallback must not overwrite state.currentTrack');
        assert.equal(sb.audio.src, 'https://cdn.example.com/new-2.mp3', 'Stale search fallback must not overwrite audio.src');
    });

    await t.test('AC3: Interrupting pending audio.play() triggers only two audio.load() calls and preserves audio.crossOrigin', async () => {
        const firstPlayDef = deferred();
        let playCallNum = 0;

        const sb = createPlayerSandbox();
        sb.audio.playImpl = () => {
            playCallNum++;
            if (playCallNum === 1) return firstPlayDef.promise;
            return Promise.resolve();
        };

        const track1 = { id: 't1', name: 'Track 1', artist: 'A', url: 'https://cdn.example.com/t1.mp3', duration: 180 };
        const track2 = { id: 't2', name: 'Track 2', artist: 'B', url: 'https://cdn.example.com/t2.mp3', duration: 190 };

        const p1 = sb.player.playDirect(track1);
        const p2 = sb.player.playDirect(track2);

        const abortErr = new Error('The play() request was interrupted by a new load request.');
        abortErr.name = 'AbortError';
        firstPlayDef.reject(abortErr);

        await Promise.all([p1, p2]);

        assert.equal(sb.audio._calls.load, 2, 'Should call audio.load() exactly twice (no extra retry load)');
        assert.equal(sb.audio._calls.removeAttribute.includes('crossorigin'), false, 'Must never remove crossorigin attribute');
        assert.equal(sb.audio.crossOrigin, 'anonymous', 'audio.crossOrigin must remain anonymous');
        assert.equal(sb.audio.src, 'https://cdn.example.com/t2.mp3');
        assert.equal(sb.state.currentTrack.id, 't2');
    });

    await t.test('AC4: Queue-end autoplay resolving with false or true after manual playDirect never pauses or replaces manual track', async () => {
        for (const resolveValue of [false, true]) {
            const autoplayDef = deferred();
            const q1 = { id: 'q1', name: 'Queue 1', artist: 'A', url: 'https://cdn.example.com/q1.mp3', duration: 180 };
            const manualTrack = { id: 'm1', name: 'Manual Pick', artist: 'M', url: 'https://cdn.example.com/m1.mp3', duration: 200 };
            const autoTrack = { id: 'a1', name: 'Auto Track', artist: 'Auto', url: 'https://cdn.example.com/a1.mp3', duration: 210 };

            const sb = createPlayerSandbox({
                state: {
                    queue: [q1],
                    idx: 0,
                    repeat: 0,
                    shuffle: false,
                    currentTrack: q1
                },
                homeView: {
                    autoplayNextIntelligentTracks: async (opts) => {
                        const ok = await autoplayDef.promise;
                        if (ok) {
                            const added = sb.player.appendAutoplayTracks([autoTrack], { expectedRequestId: opts?.requestId });
                            return added > 0;
                        }
                        return false;
                    }
                }
            });

            // Reach queue end -> triggers autoplay
            sb.player.next();

            // User manually selects a track while autoplay is pending
            await sb.player.playDirect(manualTrack);
            assert.equal(sb.state.currentTrack.id, 'm1');
            assert.equal(sb.state.playing, true);
            const pauseCountBefore = sb.audio._calls.pause;

            // Resolve pending autoplay
            autoplayDef.resolve(resolveValue);
            await new Promise((r) => setTimeout(r, 10));

            assert.equal(sb.state.currentTrack.id, 'm1', `Manual track must remain active when stale autoplay resolves ${resolveValue}`);
            assert.equal(sb.audio.src, 'https://cdn.example.com/m1.mp3');
            assert.equal(sb.state.playing, true, `Manual track must stay playing when stale autoplay resolves ${resolveValue}`);
            assert.equal(sb.audio._calls.pause, pauseCountBefore, `Stale autoplay (${resolveValue}) must not call audio.pause()`);
            assert.equal(sb.state.queue.some(t => t.id === 'a1'), false, 'Stale appendAutoplayTracks must not mutate state.queue');
        }
    });

    await t.test('AC5: Triggering player.next() twice at queue end fires only one autoplayNextIntelligentTracks request', async () => {
        const autoplayDef = deferred();
        let callCount = 0;
        const q1 = { id: 'q1', name: 'Queue 1', artist: 'A', url: 'https://cdn.example.com/q1.mp3', duration: 180 };

        const sb = createPlayerSandbox({
            state: {
                queue: [q1],
                idx: 0,
                repeat: 0,
                shuffle: false,
                currentTrack: q1
            },
            homeView: {
                autoplayNextIntelligentTracks: () => {
                    callCount++;
                    return autoplayDef.promise;
                }
            }
        });

        sb.player.next();
        sb.player.next();

        assert.equal(callCount, 1, 'Concurrent player.next() calls at queue end must deduplicate to a single autoplay request');

        autoplayDef.resolve(false);
        await new Promise((r) => setTimeout(r, 10));
    });

    await t.test('AC6a: Shuffle-mode queue-end autoplay with ai-hub.js appends indices atomically and plays first new track without replaying', async () => {
        const t0 = { id: 's0', name: 'Song 0', artist: 'A0', url: 'https://cdn.example.com/s0.mp3', duration: 180 };
        const t1 = { id: 's1', name: 'Song 1', artist: 'A1', url: 'https://cdn.example.com/s1.mp3', duration: 180 };
        const t2 = { id: 's2', name: 'Song 2', artist: 'A2', url: 'https://cdn.example.com/s2.mp3', duration: 180 };
        const auto1 = { id: 'auto-1', saavn_id: 'auto-1', name: 'Auto 1', title: 'Auto 1', artist: 'AA', img: 'https://cdn.example.com/a1.jpg', url: 'https://cdn.example.com/auto-1.mp3', duration: 200 };
        const auto2 = { id: 'auto-2', saavn_id: 'auto-2', name: 'Auto 2', title: 'Auto 2', artist: 'AB', img: 'https://cdn.example.com/a2.jpg', url: 'https://cdn.example.com/auto-2.mp3', duration: 205 };

        // Shuffled order: [2, 0, 1], currently on last item: shufflePointer = 2, idx = 1 (NOT queue.length - 1!)
        const sb = createPlayerSandbox({
            state: {
                queue: [t0, t1, t2],
                idx: 1,
                shuffle: true,
                shuffledOrder: [2, 0, 1],
                shufflePointer: 2,
                repeat: 0,
                currentTrack: t1
            }
        });

        // Wire real ai-hub.js autoplayNextIntelligentTracks
        sb.env.window.ai = {
            fetchServerAutoplay: async () => [auto1, auto2]
        };
        vm.runInContext(aiHubSource, sb.context);

        sb.player.next();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(sb.uiCalls.shuffleDesyncAtRender, undefined, 'shuffledOrder must be updated BEFORE ui.renderQueue() so generateShuffledQueue is not triggered');
        assert.deepEqual(sb.state.shuffledOrder, [2, 0, 1, 3, 4], 'New indices must be appended to existing shuffledOrder without regenerating');
        assert.equal(sb.state.shufflePointer, 3, 'shufflePointer must advance to the first newly appended entry');
        assert.equal(sb.state.idx, 3, 'state.idx must be set from shuffledOrder[shufflePointer], not state.idx + 1');
        assert.equal(sb.state.currentTrack.id, 'auto-1', 'Must play the first newly appended track instead of replaying s2');
        assert.equal(sb.audio.src, 'https://cdn.example.com/auto-1.mp3');
    });

    await t.test('AC6b: Shuffle-mode queue-end autoplay with search.js uses appendAutoplayTracks and skips mutation when stale', async () => {
        const t0 = { id: 's0', name: 'Song 0', artist: 'A0', url: 'https://cdn.example.com/s0.mp3', duration: 180 };
        const t1 = { id: 's1', name: 'Song 1', artist: 'A1', url: 'https://cdn.example.com/s1.mp3', duration: 180 };
        const auto1 = { id: 'rec-1', name: 'Rec 1', artist: 'RA', url: 'https://cdn.example.com/rec-1.mp3', duration: 195 };
        const auto2 = { id: 'rec-2', name: 'Rec 2', artist: 'RB', url: 'https://cdn.example.com/rec-2.mp3', duration: 205 };

        const sb = createPlayerSandbox({
            state: {
                queue: [t0, t1],
                idx: 0,
                shuffle: true,
                shuffledOrder: [1, 0],
                shufflePointer: 1,
                repeat: 0,
                currentTrack: t0
            }
        });

        // Provide minimal globals needed to evaluate search.js
        sb.context.DISCOVER_MIX_DEFINITIONS = {};
        sb.context.deviceMode = { isMobileUI: () => false };
        sb.context.updateMarquees = () => {};
        sb.context.setupShelfNavButtons = () => {};
        sb.env.window.recommendationClient = {
            fetchPlaylist: async () => [auto1, auto2]
        };

        // Evaluate search.js (defines homeView with search.js's autoplayNextIntelligentTracks)
        // Note: search.js declares `const homeView = { ... }`, so run in a scope or capture it cleanly
        const searchAutoplayMatch = searchSource.match(/autoplayNextIntelligentTracks:\s*async\s*\(options\s*=\s*\{\}\)\s*=>\s*\{[\s\S]*?\n\s{12}\},/);
        assert.ok(searchAutoplayMatch, 'search.js should define autoplayNextIntelligentTracks');
        sb.homeView.autoplayNextIntelligentTracks = vm.runInContext(`({ ${searchAutoplayMatch[0]} }).autoplayNextIntelligentTracks`, sb.context);

        sb.player.next();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(sb.uiCalls.shuffleDesyncAtRender, undefined, 'shuffledOrder must be updated BEFORE ui.renderQueue()');
        assert.deepEqual(sb.state.shuffledOrder, [1, 0, 2, 3]);
        assert.equal(sb.state.shufflePointer, 2);
        assert.equal(sb.state.idx, 2);
        assert.equal(sb.state.currentTrack.id, 'rec-1');

        // Also verify stale search.js autoplay does not mutate queue
        const staleDef = deferred();
        sb.env.window.recommendationClient.fetchPlaylist = () => staleDef.promise;
        const reqBefore = sb.player.getPlayRequestId();
        const staleAutoplay = sb.homeView.autoplayNextIntelligentTracks({ requestId: reqBefore });
        await sb.player.playDirect({ id: 'manual-99', name: 'Manual 99', artist: 'M', url: 'https://cdn.example.com/m99.mp3', duration: 180 });
        staleDef.resolve([{ id: 'stale-rec', name: 'Stale Rec', artist: 'S', url: 'https://cdn.example.com/stale.mp3', duration: 180 }]);
        const staleResult = await staleAutoplay;

        assert.equal(staleResult, false, 'Stale search.js autoplay must return false');
        assert.equal(sb.state.queue.some(s => s.id === 'stale-rec'), false, 'Stale search.js autoplay must not mutate state.queue');
    });

});
