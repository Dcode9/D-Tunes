const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const TIMER_SRC = fs.readFileSync(path.join(ROOT, 'src/js/timer.js'), 'utf8');
const PLAYER_SRC = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
const VISUALIZER_SRC = fs.readFileSync(path.join(ROOT, 'src/js/visualizer.js'), 'utf8');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'src/js/main.js'), 'utf8');

function createDomElement(id = '') {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    return {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        offsetParent: null,
        style: {},
        dataset: {},
        classList: {
            add: (...cls) => cls.forEach((c) => classes.add(c)),
            remove: (...cls) => cls.forEach((c) => classes.delete(c)),
            toggle: (c, force) => {
                const next = typeof force === 'boolean' ? force : !classes.has(c);
                if (next) classes.add(c);
                else classes.delete(c);
                return next;
            },
            contains: (c) => classes.has(c),
        },
        setAttribute(name, val) {
            attrs.set(String(name).toLowerCase(), String(val));
        },
        getAttribute(name) {
            const key = String(name).toLowerCase();
            return attrs.has(key) ? attrs.get(key) : null;
        },
        hasAttribute(name) {
            return attrs.has(String(name).toLowerCase());
        },
        removeAttribute(name) {
            attrs.delete(String(name).toLowerCase());
        },
        addEventListener(evt, fn) {
            if (!listeners.has(evt)) listeners.set(evt, []);
            listeners.get(evt).push(fn);
        },
        removeEventListener(evt, fn) {
            const list = listeners.get(evt);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        dispatchEvent(evt) {
            const type = typeof evt === 'string' ? evt : evt.type;
            const list = [...(listeners.get(type) || [])];
            list.forEach((fn) => fn(typeof evt === 'string' ? { type } : evt));
        },
        querySelector: () => null,
        querySelectorAll: () => [],
    };
}

function createAudioMock(options = {}) {
    const events = [];
    const attrs = new Map();
    const listeners = new Map();
    let volumeValue = options.initialVolume ?? 0.8;
    let srcValue = '';
    let playCallCount = 0;

    const audio = {
        paused: true,
        ended: false,
        loop: false,
        preload: 'auto',
        currentTime: 0,
        duration: 210,
        error: null,
        events,
        get playCallCount() {
            return playCallCount;
        },
        get src() {
            return srcValue;
        },
        set src(val) {
            srcValue = String(val || '');
            this.currentSrc = srcValue;
        },
        currentSrc: '',
        get crossOrigin() {
            return attrs.has('crossorigin') ? attrs.get('crossorigin') : null;
        },
        set crossOrigin(val) {
            if (val === null || val === undefined) {
                attrs.delete('crossorigin');
            } else {
                attrs.set('crossorigin', String(val));
            }
        },
        get volume() {
            return volumeValue;
        },
        set volume(val) {
            volumeValue = Number(val);
            events.push({ type: 'volume', value: volumeValue });
        },
        setAttribute(name, val) {
            attrs.set(String(name).toLowerCase(), String(val));
        },
        getAttribute(name) {
            const key = String(name).toLowerCase();
            return attrs.has(key) ? attrs.get(key) : null;
        },
        hasAttribute(name) {
            return attrs.has(String(name).toLowerCase());
        },
        removeAttribute(name) {
            const key = String(name).toLowerCase();
            attrs.delete(key);
            events.push({ type: 'removeAttribute', name: key });
        },
        load() {
            events.push({ type: 'load', crossOrigin: this.crossOrigin, src: this.src });
        },
        async play() {
            playCallCount += 1;
            const callIdx = playCallCount;
            events.push({ type: 'play', callIdx, crossOrigin: this.crossOrigin, src: this.src });
            if (typeof options.onPlay === 'function') {
                await options.onPlay(audio, callIdx);
            }
            audio.paused = false;
            audio.ended = false;
        },
        pause() {
            audio.paused = true;
            events.push({ type: 'pause', volumeAtPause: volumeValue });
        },
        addEventListener(evt, fn) {
            if (!listeners.has(evt)) listeners.set(evt, []);
            listeners.get(evt).push(fn);
        },
        removeEventListener(evt, fn) {
            const list = listeners.get(evt);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        dispatchEvent(evt) {
            const type = typeof evt === 'string' ? evt : evt.type;
            const list = [...(listeners.get(type) || [])];
            list.forEach((fn) => fn(typeof evt === 'string' ? { type } : evt));
        },
    };
    return audio;
}

function createPlaybackSandbox(options = {}) {
    const audio = createAudioMock(options.audioOptions);
    const elements = new Map([['audio-el', audio]]);
    const docListeners = new Map();
    const winListeners = new Map();
    const toasts = [];
    let updatePlayBtnCalls = 0;

    const audioContextInstances = [];
    class FakeAudioContext {
        constructor() {
            this.state = options.initialAudioContextState || 'running';
            this.currentTime = 0;
            this.destination = { connect() {} };
            this.resumeCalls = 0;
            this.mediaElementSources = [];
            audioContextInstances.push(this);
        }
        async resume() {
            this.resumeCalls += 1;
            if (typeof options.onAudioContextResume === 'function') {
                return options.onAudioContextResume(this);
            }
            this.state = 'running';
        }
        createAnalyser() {
            return {
                fftSize: 256,
                smoothingTimeConstant: 0.8,
                frequencyBinCount: 128,
                connect() {},
                getByteFrequencyData() {},
            };
        }
        createMediaElementSource(el) {
            this.mediaElementSources.push(el);
            return { mediaElement: el, connect() {} };
        }
        createGain() {
            return {
                gain: { setValueAtTime() {}, setTargetAtTime() {} },
                connect() {},
            };
        }
        createBiquadFilter() {
            return {
                type: 'peaking',
                frequency: { setValueAtTime() {} },
                Q: { setValueAtTime() {} },
                gain: { setValueAtTime() {}, setTargetAtTime() {} },
                connect() {},
            };
        }
        createDynamicsCompressor() {
            return {
                threshold: { setValueAtTime() {} },
                knee: { setValueAtTime() {} },
                ratio: { setValueAtTime() {} },
                attack: { setValueAtTime() {} },
                release: { setValueAtTime() {} },
                connect() {},
            };
        }
    }

    const document = {
        visibilityState: 'visible',
        hidden: false,
        body: createDomElement('body'),
        getElementById(id) {
            if (!elements.has(id)) {
                const el = createDomElement(id);
                if (id === 'view-home') el.classList.add('hidden');
                elements.set(id, el);
            }
            return elements.get(id);
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener(evt, fn) {
            if (!docListeners.has(evt)) docListeners.set(evt, []);
            docListeners.get(evt).push(fn);
        },
        removeEventListener(evt, fn) {
            const list = docListeners.get(evt);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        dispatchEvent(evt) {
            const type = typeof evt === 'string' ? evt : evt.type;
            const list = [...(docListeners.get(type) || [])];
            list.forEach((fn) => fn(typeof evt === 'string' ? { type } : evt));
        },
        getListenerCount(evt) {
            return (docListeners.get(evt) || []).length;
        },
    };

    const userAgent = options.mobile
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36';

    const state = {
        playing: false,
        loading: false,
        loaded: false,
        userPaused: false,
        wasPlayingBeforeHidden: false,
        currentTrack: null,
        queue: [],
        userQueue: [],
        shuffledOrder: [],
        shufflePointer: 0,
        idx: -1,
        shuffle: false,
        repeat: 0,
        playHistory: [],
        hoverProgress: -1,
        lastHoverProgress: 0,
        equalizer: { bass: 0, mid: 0, treble: 0 },
    };

    const ui = {
        showToast: (msg, type) => toasts.push({ msg, type }),
        toggleSleepTimerModal: () => {},
        updateMetadata: () => {},
        setPlayerLoading: () => {},
        updatePlayBtn: () => { updatePlayBtnCalls += 1; },
        renderQueue: () => {},
        enableControls: () => {},
        renderHistory: () => {},
        updateAlbumCarouselPeeks: () => {},
        updateEqualizerMonitoring: () => {},
        getCurrentView: () => 'home',
    };

    const localStorageMap = new Map();
    const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {} },
        Math,
        Date,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Promise,
        Uint8Array,
        JSON,
        Error,
        setTimeout: () => 1,
        clearTimeout: () => {},
        setInterval: () => 1,
        clearInterval: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        Audio: function FakePreloadAudio() {
            return createAudioMock();
        },
        AudioContext: FakeAudioContext,
        webkitAudioContext: FakeAudioContext,
        EQ_BANDS: [
            { key: 'bass', type: 'lowshelf', frequency: 60, q: 0.707 },
            { key: 'mid', type: 'peaking', frequency: 1000, q: 1.414 },
            { key: 'treble', type: 'highshelf', frequency: 8000, q: 0.707 },
        ],
        navigator: {
            userAgent,
            platform: options.mobile ? 'iPhone' : 'Win32',
            maxTouchPoints: options.mobile ? 5 : 0,
            onLine: true,
            mediaSession: {
                playbackState: 'none',
                setActionHandler() {},
                setPositionState() {},
            },
        },
        document,
        localStorage: {
            getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
            setItem: (k, v) => localStorageMap.set(k, String(v)),
            removeItem: (k) => localStorageMap.delete(k),
        },
        state,
        ui,
        persist: { save() {} },
        homeView: {
            renderRecentlyPlayed() {},
            autoplayNextIntelligentTracks: async () => false,
        },
        jiosaavnAPI: {
            isStreamingUrl: (u) => /^https?:\/\//i.test(String(u || '')),
            getSong: async () => null,
            searchSongs: async () => [],
        },
        recommendationEvents: {
            lastStartedSongId: null,
            currentPlayStartAt: 0,
            completedSongId: null,
            maybeRecordSkip() {},
            contextForTrack: () => ({ source: 'home' }),
            record() {},
        },
        offlineStore: {
            isDownloaded: () => false,
            getPlayUrl: async () => null,
        },
        cloudLibrary: {
            flushPlaybackState() {},
        },
        utils: {
            fmtTime: () => '0:00',
            formatTime: () => '0:00',
        },
        addEventListener(evt, fn) {
            if (!winListeners.has(evt)) winListeners.set(evt, []);
            winListeners.get(evt).push(fn);
        },
        removeEventListener(evt, fn) {
            const list = winListeners.get(evt);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;

    const ctx = vm.createContext(sandbox);
    vm.runInContext(TIMER_SRC, ctx, { filename: 'src/js/timer.js' });
    vm.runInContext(PLAYER_SRC, ctx, { filename: 'src/js/player.js' });
    vm.runInContext(VISUALIZER_SRC, ctx, { filename: 'src/js/visualizer.js' });

    return {
        ctx,
        sandbox,
        audio,
        state,
        document,
        toasts,
        audioContextInstances,
        getUpdatePlayBtnCalls: () => updatePlayBtnCalls,
    };
}

test('Real timer.js + player.js: player.pause delegates to requestPause and sleepTimer.finish pauses before restoring volume', () => {
    const env = createPlaybackSandbox({ audioOptions: { initialVolume: 0.75 } });
    const { sandbox, audio, state } = env;

    assert.equal(typeof sandbox.player.pause, 'function', 'player.pause must be exposed');

    // Simulate active playback and start sleep timer
    audio.paused = false;
    state.playing = true;
    sandbox.sleepTimer.start(15);
    assert.equal(sandbox.sleepTimer.mode, 'duration');
    assert.equal(sandbox.sleepTimer.originalVolume, 0.75);

    // Simulate fade-out in progress (volume lowered to 0.05)
    sandbox.sleepTimer.isFading = true;
    audio.volume = 0.05;
    audio.events.length = 0;

    const playBtnCallsBefore = env.getUpdatePlayBtnCalls();
    sandbox.sleepTimer.finish();

    // Verify playback was paused and state updated
    assert.equal(audio.paused, true, 'audio must be paused');
    assert.equal(state.playing, false, 'state.playing must be false');
    assert.equal(state.userPaused, true, 'state.userPaused must be true');
    assert.ok(env.getUpdatePlayBtnCalls() > playBtnCallsBefore, 'ui.updatePlayBtn must be called');
    assert.equal(sandbox.sleepTimer.mode, 'off', 'sleepTimer mode must reset to off');

    // Verify exact ordering: pause happened BEFORE volume restoration, while volume was still faded down
    const pauseIdx = audio.events.findIndex((e) => e.type === 'pause');
    const volRestoreIdx = audio.events.findIndex((e) => e.type === 'volume' && e.value === 0.75);
    assert.notEqual(pauseIdx, -1, 'audio.pause() must be called');
    assert.notEqual(volRestoreIdx, -1, 'audio.volume must be restored to originalVolume');
    assert.ok(pauseIdx < volRestoreIdx, 'audio.pause() must run BEFORE restoring audio.volume');
    assert.equal(audio.events[pauseIdx].volumeAtPause, 0.05, 'audio.volume must remain faded down when audio.pause() runs');
    assert.equal(audio.volume, 0.75, 'audio.volume must be restored after pause');
});

test('Real timer.js: manual sleepTimer.cancel during fade still restores originalVolume immediately', () => {
    const env = createPlaybackSandbox({ audioOptions: { initialVolume: 0.6 } });
    const { sandbox, audio } = env;

    sandbox.sleepTimer.start(10);
    sandbox.sleepTimer.isFading = true;
    audio.volume = 0.1;

    sandbox.sleepTimer.cancel();
    assert.equal(sandbox.sleepTimer.mode, 'off');
    assert.equal(sandbox.sleepTimer.isFading, false);
    assert.equal(audio.volume, 0.6, 'Manual cancel during fade must restore originalVolume');
});

test('Real timer.js + player.js: sleepTimer.onTrackEnded pauses playback and clears timer state in end-of-track mode', () => {
    const env = createPlaybackSandbox({ audioOptions: { initialVolume: 0.85 } });
    const { sandbox, audio, state } = env;

    audio.paused = false;
    state.playing = true;
    sandbox.sleepTimer.start('end-of-track');
    assert.equal(sandbox.sleepTimer.mode, 'end-of-track');

    const handled = sandbox.sleepTimer.onTrackEnded();
    assert.equal(handled, true);
    assert.equal(audio.paused, true, 'audio must be paused on end-of-track');
    assert.equal(state.playing, false, 'state.playing must be false');
    assert.equal(sandbox.sleepTimer.mode, 'off', 'timer state must be cleared');

    // Subsequent call when off returns false
    assert.equal(sandbox.sleepTimer.onTrackEnded(), false);
});

test('Real player.js: setupAndStartPlayback skips stripping crossOrigin on AbortError and NotAllowedError', async () => {
    for (const errName of ['AbortError', 'NotAllowedError']) {
        const env = createPlaybackSandbox({
            audioOptions: {
                onPlay: async () => {
                    const err = new Error(`Simulated ${errName}`);
                    err.name = errName;
                    throw err;
                },
            },
        });

        await env.sandbox.player.playDirect({
            id: `track-${errName}`,
            name: 'Test Track',
            artist: 'Tester',
            url: 'https://aac.saavncdn.com/test/track.mp4',
            duration: 180,
        });

        assert.equal(env.audio.playCallCount, 1, `Must not retry play() on ${errName}`);
        assert.equal(env.audio.crossOrigin, 'anonymous', `crossOrigin must remain intact on ${errName}`);
        assert.equal(
            env.audio.events.some((e) => e.type === 'removeAttribute' && e.name === 'crossorigin'),
            false,
            `Must not call removeAttribute('crossorigin') on ${errName}`
        );
    }
});

test('Real player.js: setupAndStartPlayback skips stripping crossOrigin on stale currentRequestId', async () => {
    let rejectFirstPlay;
    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: (audio, callIdx) => {
                if (callIdx === 1) {
                    return new Promise((_, reject) => {
                        rejectFirstPlay = () => {
                            const err = new Error('Simulated CORS failure');
                            err.name = 'NotSupportedError';
                            reject(err);
                        };
                    });
                }
                return Promise.resolve();
            },
        },
    });

    const firstPlayPromise = env.sandbox.player.playDirect({
        id: 'track-1',
        name: 'First',
        artist: 'A',
        url: 'https://aac.saavncdn.com/test/first.mp4',
        duration: 180,
    });

    // Supersede with a newer track before first play rejects
    await env.sandbox.player.playDirect({
        id: 'track-2',
        name: 'Second',
        artist: 'B',
        url: 'https://aac.saavncdn.com/test/second.mp4',
        duration: 200,
    });

    // Now reject the stale first request
    rejectFirstPlay();
    await firstPlayPromise;

    assert.equal(env.audio.crossOrigin, 'anonymous', 'Stale request must not strip crossOrigin from newer track');
    assert.equal(
        env.audio.events.some((e) => e.type === 'removeAttribute' && e.name === 'crossorigin'),
        false,
        'Stale request must not call removeAttribute("crossorigin")'
    );
});

test('Real player.js + visualizer.js: skips stripping crossOrigin once Web Audio is already bound', async () => {
    let failSecondTrack = false;
    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: async () => {
                if (failSecondTrack) {
                    const err = new Error('Simulated CORS failure on second track');
                    err.name = 'NotSupportedError';
                    throw err;
                }
            },
        },
    });

    // First track plays with CORS and binds Web Audio
    await env.sandbox.player.playDirect({
        id: 'track-cors-ok',
        name: 'CORS Track',
        artist: 'Artist',
        url: 'https://aac.saavncdn.com/test/cors.mp4',
        duration: 180,
    });

    assert.equal(env.audioContextInstances.length, 1, 'AudioContext should initialize for CORS-enabled stream');
    assert.equal(env.audioContextInstances[0].mediaElementSources.length, 1, 'createMediaElementSource should bind audio');
    assert.equal(vm.runInContext('isAudioContextInitialized', env.ctx), true);

    // Second track fails play() while Web Audio is already bound
    failSecondTrack = true;
    env.audio.events.length = 0;

    await env.sandbox.player.playDirect({
        id: 'track-no-cors',
        name: 'No CORS Track',
        artist: 'Artist',
        url: 'https://example.com/no-cors.mp3',
        duration: 180,
    });

    assert.equal(env.audio.crossOrigin, 'anonymous', 'Must not strip crossOrigin when Web Audio is already bound');
    assert.equal(
        env.audio.events.some((e) => e.type === 'removeAttribute' && e.name === 'crossorigin'),
        false,
        'Must not call removeAttribute("crossorigin") when isAudioContextInitialized is true'
    );
});

test('Real player.js + visualizer.js: first-track no-CORS HTTP retry skips createMediaElementSource so playback stays audible', async () => {
    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: async (audio, callIdx) => {
                if (callIdx === 1) {
                    const err = new Error('CORS blocked');
                    err.name = 'NotSupportedError';
                    throw err;
                }
            },
        },
    });

    await env.sandbox.player.playDirect({
        id: 'track-first-nocors',
        name: 'First No-CORS',
        artist: 'Artist',
        url: 'https://stream.example.com/audio.mp3',
        duration: 180,
    });

    assert.equal(env.audio.playCallCount, 2, 'First track should retry once without crossOrigin');
    assert.equal(env.audio.crossOrigin, null, 'crossOrigin should be removed for the retry');
    assert.equal(env.state.playing, true, 'Playback should succeed after no-CORS retry');
    assert.equal(env.audioContextInstances.length, 0, 'setupAudioContext must skip AudioContext / createMediaElementSource for HTTP stream without crossorigin');
    assert.equal(vm.runInContext('isAudioContextInitialized', env.ctx), false, 'isAudioContextInitialized must stay false so visualizer uses fallback motion');
});

test('Real visualizer.js + main.js: unlockAudioContext waits for real audioContext, resumes suspended context, and detaches only once running or skipped on mobile', async () => {
    // Verify main.js no longer contains the dead window.audioCtx check
    assert.doesNotMatch(MAIN_SRC, /window\.audioCtx/, 'src/js/main.js must not reference unset window.audioCtx');

    // Extract the exact unlockAudioContext block from src/js/main.js so we execute the real source
    const startIdx = MAIN_SRC.indexOf('const detachAudioUnlockListeners = () => {');
    assert.notEqual(startIdx, -1, 'Expected detachAudioUnlockListeners in src/js/main.js');
    const endMarker = '// Playlist Staging Search Logic';
    const endIdx = MAIN_SRC.indexOf(endMarker, startIdx);
    assert.notEqual(endIdx, -1, 'Expected end marker after unlockAudioContext in src/js/main.js');
    const unlockBlockSrc = MAIN_SRC.slice(startIdx, endIdx);

    // 1. Desktop flow: gesture before audioContext creation keeps listeners attached;
    //    gesture while suspended calls resume() and detaches once running.
    const desktopEnv = createPlaybackSandbox({
        mobile: false,
        initialAudioContextState: 'suspended',
        onAudioContextResume: async (ctxInstance) => {
            // Simulate first automatic resume inside setupAudioContext being blocked by browser autoplay policy
            if (ctxInstance.resumeCalls === 1) {
                throw new Error('NotAllowedError');
            }
            ctxInstance.state = 'running';
        },
    });

    vm.runInContext(`(() => {\n${unlockBlockSrc}\n})();`, desktopEnv.ctx, { filename: 'src/js/main.js#unlockAudioContext' });
    assert.equal(desktopEnv.document.getListenerCount('touchstart'), 1);
    assert.equal(desktopEnv.document.getListenerCount('pointerdown'), 1);

    // Tap before playback / before audioContext exists
    desktopEnv.document.dispatchEvent('pointerdown');
    await new Promise((r) => setImmediate(r));
    assert.equal(desktopEnv.document.getListenerCount('touchstart'), 1, 'Listeners must stay attached before audioContext exists');
    assert.equal(desktopEnv.document.getListenerCount('pointerdown'), 1, 'Listeners must stay attached before audioContext exists');

    // Now setupAudioContext creates a suspended AudioContext (first auto-resume rejected)
    desktopEnv.audio.crossOrigin = 'anonymous';
    desktopEnv.audio.src = 'https://aac.saavncdn.com/test/track.mp4';
    vm.runInContext('setupAudioContext();', desktopEnv.ctx);
    await new Promise((r) => setImmediate(r));
    assert.equal(desktopEnv.audioContextInstances.length, 1);
    assert.equal(desktopEnv.audioContextInstances[0].state, 'suspended');

    // User gesture while suspended -> calls audioContext.resume() -> state reaches 'running' -> detaches listeners
    desktopEnv.document.dispatchEvent('touchstart');
    await new Promise((r) => setImmediate(r));
    assert.equal(desktopEnv.audioContextInstances[0].state, 'running', 'Gesture must resume suspended AudioContext');
    assert.equal(desktopEnv.audioContextInstances[0].resumeCalls, 2);
    assert.equal(desktopEnv.document.getListenerCount('touchstart'), 0, 'touchstart listener must detach once running');
    assert.equal(desktopEnv.document.getListenerCount('pointerdown'), 0, 'pointerdown listener must detach once running');

    // 2. Mobile flow: Web Audio is skipped on mobile and gesture listeners are not left attached
    const mobileEnv = createPlaybackSandbox({ mobile: true });
    vm.runInContext(`(() => {\n${unlockBlockSrc}\n})();`, mobileEnv.ctx, { filename: 'src/js/main.js#unlockAudioContext-mobile' });
    assert.equal(mobileEnv.document.getListenerCount('touchstart'), 0, 'Mobile must not leave touchstart unlock listener attached');
    assert.equal(mobileEnv.document.getListenerCount('pointerdown'), 0, 'Mobile must not leave pointerdown unlock listener attached');
    const mobileResult = await mobileEnv.sandbox.resumeAudioContext();
    assert.equal(mobileResult.state, 'skipped');
    assert.equal(mobileResult.shouldDetach, true);
});
