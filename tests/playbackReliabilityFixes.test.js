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

test('Solution 3: playDirect falls back to /api/catalog/stream-proxy when CORS playback fails after Web Audio binds', async () => {
    let playAttempts = 0;
    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: (audio) => {
                playAttempts += 1;
                if (playAttempts === 1) {
                    const err = new Error('CORS blocked');
                    err.name = 'NotSupportedError';
                    throw err;
                }
                assert.ok(audio.src.includes('/api/catalog/stream-proxy?url='), 'Retry must use /api/catalog/stream-proxy');
                assert.equal(audio.crossOrigin, 'anonymous', 'crossOrigin must remain anonymous for stream-proxy retry');
            },
        },
    });
    env.sandbox.URL = URL;
    env.sandbox.location = { protocol: 'https:', origin: 'https://tunes.d-verse.in' };
    env.sandbox.jiosaavnAPI.getStreamProxyUrl = (u) => `https://tunes.d-verse.in/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`;

    // Bind Web Audio first
    env.audio.crossOrigin = 'anonymous';
    env.audio.src = 'https://aac.saavncdn.com/first.mp4';
    vm.runInContext('setupAudioContext();', env.ctx);
    assert.equal(vm.runInContext('isAudioContextInitialized', env.ctx), true);

    await env.sandbox.player.playDirect({
        id: 'cors-proxy-1',
        name: 'Bound Track',
        artist: 'Artist',
        url: 'https://aac.saavncdn.com/bound-track.mp4',
        duration: 210,
    });

    assert.equal(playAttempts, 2, 'Should retry once via stream-proxy after Web Audio binds');
    assert.equal(env.state.playing, true, 'Playback must succeed via stream-proxy');
    assert.ok(env.audio.src.includes('/api/catalog/stream-proxy?url='), 'Active audio src must be proxied');
});

test('Solution 2: unified playback recovery escalates through refresh and stream-proxy with deferred loadedmetadata seek', async () => {
    const refreshCalls = [];
    const playUrls = [];
    let attempt = 0;

    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: (audio) => {
                attempt += 1;
                playUrls.push(audio.src);
                // 1: initial playDirect succeeds
                // 2: recovery stage 1 (direct retry) fails
                // 3: recovery stage 2 (refreshed URL) fails
                // 4: recovery stage 3 (stream-proxy) succeeds
                if (attempt === 2 || attempt === 3) {
                    throw new Error('Network stall');
                }
            },
        },
    });
    env.sandbox.URL = URL;
    env.sandbox.setTimeout = (fn) => { fn(); return 1; };
    env.sandbox.location = { protocol: 'https:', origin: 'https://tunes.d-verse.in' };
    env.sandbox.jiosaavnAPI.getStreamProxyUrl = (u) => `https://tunes.d-verse.in/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`;
    env.sandbox.jiosaavnAPI.getSong = async (id, opts) => {
        refreshCalls.push({ id, opts });
        return {
            id,
            name: 'Recovered Track',
            artist: 'Artist',
            url: 'https://aac.saavncdn.com/fresh-url.mp4',
            duration: 200,
        };
    };

    const track = {
        id: 'rec-1',
        name: 'Recoverable Track',
        artist: 'Artist',
        url: 'https://aac.saavncdn.com/stale-url.mp4',
        duration: 200,
    };
    env.state.queue = [track];
    env.state.idx = 0;

    await env.sandbox.player.playDirect(track);
    env.audio.currentTime = 73;
    env.audio.duration = 200;

    // Trigger audio error -> escalates direct retry -> refresh (?refresh=1) -> stream-proxy
    env.audio.dispatchEvent('error');
    await new Promise((r) => setTimeout(r, 30));

    const forceRefreshCalls = refreshCalls.filter((c) => c.opts && c.opts.refresh === true);
    assert.equal(forceRefreshCalls.length, 1, 'Recovery must call jiosaavnAPI.getSong with refresh: true');
    assert.equal(forceRefreshCalls[0].id, 'rec-1');
    assert.equal(forceRefreshCalls[0].opts.refresh, true);
    assert.ok(playUrls.some((u) => u.includes('/api/catalog/stream-proxy?url=')), 'Recovery must escalate to stream-proxy');

    // Simulate loadedmetadata after stream-proxy starts -> deferred seek applies saved time (73s)
    env.audio.currentTime = 0;
    env.audio.dispatchEvent('loadedmetadata');
    assert.equal(env.audio.currentTime, 73, 'Deferred loadedmetadata seek must restore saved playback position');
});

test('Solution 5: state.js persist.apply hydrates via jiosaavnAPI.getSong, preserves pendingResumeTime, and desktop.js forwards ...args', async () => {
    const stateSrc = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
    const desktopSrc = fs.readFileSync(path.join(ROOT, 'src/js/desktop.js'), 'utf8');

    // Verify desktop.js does NOT monkey-patch window.player.playDirect (uses offlineMedia provider so playDirect(track, { startTime }) works natively)
    assert.doesNotMatch(desktopSrc, /window\.player\.playDirect\s*=/, 'desktop.js must not monkey-patch window.player.playDirect');
    assert.match(desktopSrc, /offlineMedia\.registerProvider/, 'desktop.js must register its native provider via offlineMedia');
    assert.doesNotMatch(stateSrc, /saavnClient\?\.getSongDetails/, 'state.js must not reference undefined saavnClient.getSongDetails');

    // Execute real state.js persist.apply with a persisted track and resume time
    const getSongCalls = [];
    let resolveHydration;
    const saved = {
        queue: [{ id: 'hydrate-1', name: 'Saved Track', artist: 'Artist', img: '', duration: 240, url: '' }],
        userQueue: [],
        idx: 0,
        track: { id: 'hydrate-1', name: 'Saved Track', artist: 'Artist', img: '', duration: 240, url: '' },
        time: 95,
        repeat: 0,
        shuffle: false,
        volume: 0.8,
        muted: false,
    };
    const lsMap = new Map([['playbackState', JSON.stringify(saved)]]);
    const elStub = () => ({ textContent: '', value: '', style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {} });
    const stateSandbox = {
        localStorage: {
            getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
            setItem: (k, v) => lsMap.set(k, String(v)),
            removeItem: (k) => lsMap.delete(k),
        },
        document: {
            getElementById: () => elStub(),
            querySelector: () => elStub(),
            querySelectorAll: () => [],
            addEventListener() {},
        },
        audio: { currentTime: 0, volume: 1, muted: false, src: '', addEventListener() {}, removeEventListener() {} },
        ui: { enableControls() {}, updateMetadata() {}, updateNP() {}, updatePlayBtn() {}, updateVolumeUI() {}, renderQueue() {}, renderHistory() {} },
        utils: { fmtTime: (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` },
        jiosaavnAPI: {
            isStreamingUrl: (u) => /^https?:\/\//i.test(String(u || '')),
            getSong: (id) => {
                getSongCalls.push(id);
                return new Promise((resolve) => { resolveHydration = resolve; });
            },
        },
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        Date,
    };
    stateSandbox.window = stateSandbox;
    stateSandbox.globalThis = stateSandbox;
    const sCtx = vm.createContext(stateSandbox);
    vm.runInContext(stateSrc, sCtx, { filename: 'src/js/state.js' });

    vm.runInContext('persist.load();', sCtx);
    await new Promise((r) => setImmediate(r));
    assert.equal(vm.runInContext('state.pendingResumeTime', sCtx), 95, 'persist.apply must save pendingResumeTime');
    assert.deepEqual(getSongCalls, ['hydrate-1'], 'persist.apply must hydrate missing URL via jiosaavnAPI.getSong');

    // Resolve hydration -> updates currentTrack.url
    resolveHydration({ id: 'hydrate-1', url: 'https://aac.saavncdn.com/hydrated.mp4' });
    await new Promise((r) => setImmediate(r));
    assert.equal(vm.runInContext('state.currentTrack.url', sCtx), 'https://aac.saavncdn.com/hydrated.mp4');

    // Now verify player.requestPlay consumes pendingResumeTime and applies deferred seek via playDirect({ startTime })
    const pEnv = createPlaybackSandbox();
    const resumeTrack = { id: 'hydrate-1', name: 'Saved Track', artist: 'Artist', url: 'https://aac.saavncdn.com/hydrated.mp4', duration: 240 };
    pEnv.state.currentTrack = resumeTrack;
    pEnv.state.queue = [resumeTrack];
    pEnv.state.idx = 0;
    pEnv.state.loaded = true;
    pEnv.state.pendingResumeTime = 95;
    pEnv.audio.src = '';
    pEnv.audio.duration = 240;

    pEnv.sandbox.player.togglePlay();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pEnv.state.pendingResumeTime, null, 'requestPlay must consume pendingResumeTime');
    pEnv.audio.dispatchEvent('loadedmetadata');
    assert.equal(pEnv.audio.currentTime, 95, 'playDirect must apply startTime on loadedmetadata');
});

test('Solution 6: missing playable URL auto-skips to next playable track and caps consecutive skips with toast', async () => {
    const env = createPlaybackSandbox();
    const unplayable1 = { id: 'bad-1', name: 'Broken 1', artist: 'A', url: '' };
    const playable = { id: 'ok-2', name: 'Good Track', artist: 'B', url: 'https://aac.saavncdn.com/good.mp4', duration: 180 };
    env.state.queue = [unplayable1, playable];
    env.state.idx = 0;

    await env.sandbox.player.playDirect(unplayable1);
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(env.state.currentTrack.id, 'ok-2', 'Must auto-skip unplayable track to next playable track');
    assert.equal(env.state.playing, true, 'Playable next track must start playing');

    // Now test cap: 6 consecutive unplayable tracks -> stops after cap with toast
    const capEnv = createPlaybackSandbox();
    capEnv.state.queue = Array.from({ length: 6 }, (_, i) => ({ id: `broken-${i}`, name: `Broken ${i}`, artist: 'X', url: '' }));
    capEnv.state.idx = 0;

    await capEnv.sandbox.player.playDirect(capEnv.state.queue[0]);
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(capEnv.state.playing, false, 'Must pause cleanly after hitting missing-URL skip cap');
    assert.ok(capEnv.toasts.some((t) => /audio unavailable|no audio stream/i.test(t.msg)), 'Must notify user with a toast when stopping');
});

test('Audio Stream Reliability S1: requestPlay recovers errored audio and network-paused audio with saved position', async () => {
    const refreshCalls = [];
    const playUrls = [];
    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: (audio) => {
                playUrls.push(audio.src);
                if (audio.src.includes('expired-1.mp4')) {
                    const err = new Error('Expired stream');
                    err.name = 'NotSupportedError';
                    throw err;
                }
            },
        },
    });
    env.sandbox.URL = URL;
    env.sandbox.location = { protocol: 'https:', origin: 'https://tunes.d-verse.in' };
    env.sandbox.jiosaavnAPI.getStreamProxyUrl = (u) => `https://tunes.d-verse.in/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`;
    env.sandbox.jiosaavnAPI.getSong = async (id, opts) => {
        refreshCalls.push({ id, opts });
        return {
            id,
            name: 'Errored Track',
            artist: 'Artist',
            url: 'https://aac.saavncdn.com/fresh-1.mp4',
            duration: 240,
        };
    };

    const track = {
        id: 'err-resume-1',
        name: 'Errored Track',
        artist: 'Artist',
        url: 'https://aac.saavncdn.com/expired-1.mp4',
        duration: 240,
    };
    env.state.currentTrack = track;
    env.state.queue = [track];
    env.state.idx = 0;
    env.state.loaded = true;
    env.state.playing = false;
    env.audio.src = track.url;
    env.audio.currentTime = 42;
    env.audio.duration = 240;
    env.audio.error = { code: 2 };

    await env.sandbox.requestPlay();
    assert.equal(env.state.playing, true, 'requestPlay must recover errored audio and set playing = true');
    assert.equal(refreshCalls.length, 1, 'requestPlay recovery must refresh expired URL');
    assert.equal(refreshCalls[0].opts.refresh, true);
    assert.ok(env.audio.src.includes('fresh-1.mp4'), 'Active src must be the refreshed URL');

    env.audio.currentTime = 0;
    env.audio.dispatchEvent('loadedmetadata');
    assert.equal(env.audio.currentTime, 42, 'Deferred seek must restore saved resume position (42s)');

    // Network-paused marker resume consumes _playbackPausedDueToNetwork.position
    env.audio.error = null;
    env.state.playing = false;
    env.state._playbackPausedDueToNetwork = { trackId: 'err-resume-1', position: 88 };
    await env.sandbox.requestPlay();
    assert.equal(env.state._playbackPausedDueToNetwork, null, 'Consumed network pause marker must be cleared');
    assert.equal(env.state.playing, true, 'Network-paused resume must recover playback');
    env.audio.currentTime = 0;
    env.audio.dispatchEvent('loadedmetadata');
    assert.equal(env.audio.currentTime, 88, 'Deferred seek must restore network-paused position (88s)');
});

test('Audio Stream Reliability S1: requestPlay routes expired URL rejection to recovery and preserves NotAllowedError/AbortError', async () => {
    const refreshCalls = [];
    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: (audio) => {
                if (audio.src.includes('stale-cdn.mp4')) {
                    const err = new Error('Source expired');
                    err.name = 'NotSupportedError';
                    throw err;
                }
            },
        },
    });
    env.sandbox.URL = URL;
    env.sandbox.location = { protocol: 'https:', origin: 'https://tunes.d-verse.in' };
    env.sandbox.jiosaavnAPI.getStreamProxyUrl = (u) => `https://tunes.d-verse.in/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`;
    env.sandbox.jiosaavnAPI.getSong = async (id, opts) => {
        refreshCalls.push({ id, opts });
        return {
            id,
            name: 'Stale Track',
            artist: 'Artist',
            url: 'https://aac.saavncdn.com/refreshed-cdn.mp4',
            duration: 210,
        };
    };

    const track = {
        id: 'stale-1',
        name: 'Stale Track',
        artist: 'Artist',
        url: 'https://aac.saavncdn.com/stale-cdn.mp4',
        duration: 210,
    };
    env.state.currentTrack = track;
    env.state.queue = [track];
    env.state.idx = 0;
    env.state.loaded = true;
    env.state.playing = false;
    env.audio.src = track.url;
    env.audio.currentTime = 61;
    env.audio.duration = 210;

    await env.sandbox.requestPlay();
    assert.equal(env.state.playing, true, 'Rejected non-policy play() must recover via unified recovery');
    assert.equal(refreshCalls.length, 1);
    env.audio.currentTime = 0;
    env.audio.dispatchEvent('loadedmetadata');
    assert.equal(env.audio.currentTime, 61, 'Recovered play() must restore saved position (61s)');

    // NotAllowedError and AbortError must NOT trigger recovery or skip tracks
    for (const errName of ['NotAllowedError', 'AbortError']) {
        let getSongCount = 0;
        const policyEnv = createPlaybackSandbox({
            audioOptions: {
                onPlay: () => {
                    const err = new Error(errName);
                    err.name = errName;
                    throw err;
                },
            },
        });
        policyEnv.sandbox.jiosaavnAPI.getSong = async () => {
            getSongCount += 1;
            return { id: 'p1', url: 'https://aac.saavncdn.com/other.mp4' };
        };
        const t1 = { id: 'p1', name: 'Policy Track', artist: 'A', url: 'https://aac.saavncdn.com/p1.mp4', duration: 180 };
        const t2 = { id: 'p2', name: 'Next Track', artist: 'B', url: 'https://aac.saavncdn.com/p2.mp4', duration: 180 };
        policyEnv.state.currentTrack = t1;
        policyEnv.state.queue = [t1, t2];
        policyEnv.state.idx = 0;
        policyEnv.state.loaded = true;
        policyEnv.audio.src = t1.url;

        await policyEnv.sandbox.requestPlay();
        assert.equal(policyEnv.state.playing, false, `${errName} must reset state.playing to false`);
        assert.equal(getSongCount, 0, `${errName} must not trigger URL refresh recovery`);
        assert.equal(policyEnv.state.currentTrack.id, 'p1', `${errName} must not auto-skip to next track`);
    }

    // Offline non-downloaded track shows toast instead of skipping
    const offlineEnv = createPlaybackSandbox();
    offlineEnv.sandbox.__dtunesIsOffline = () => true;
    const tOff1 = { id: 'off-1', name: 'Online Only', artist: 'A', url: 'https://aac.saavncdn.com/off1.mp4', duration: 180 };
    const tOff2 = { id: 'off-2', name: 'Next Track', artist: 'B', url: 'https://aac.saavncdn.com/off2.mp4', duration: 180 };
    offlineEnv.state.currentTrack = tOff1;
    offlineEnv.state.queue = [tOff1, tOff2];
    offlineEnv.state.idx = 0;
    offlineEnv.state.loaded = true;
    offlineEnv.audio.src = tOff1.url;
    await offlineEnv.sandbox.requestPlay();
    assert.equal(offlineEnv.state.playing, false);
    assert.equal(offlineEnv.state.currentTrack.id, 'off-1', 'Offline blocked requestPlay must not skip tracks');
    assert.ok(offlineEnv.toasts.some((t) => /not downloaded/i.test(t.msg)), 'Offline blocked requestPlay must show offline toast');
});

test('Audio Stream Reliability S2: concurrent error event during playDirect CORS failure runs one coordinator loop and preserves proxy playback past 400ms', async () => {
    const srcWrites = [];
    const refreshCalls = [];
    let listeningStarts = 0;
    let recEvents = 0;
    let persistSaves = 0;
    let playAttempts = 0;

    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: async (audio) => {
                playAttempts += 1;
                srcWrites.push(audio.src);
                if (playAttempts === 1) {
                    // Simulate browser dispatching an audio 'error' event while initial play() rejects
                    audio.error = { code: 2 };
                    audio.dispatchEvent('error');
                    const err = new Error('CORS blocked');
                    err.name = 'NotSupportedError';
                    throw err;
                }
                assert.ok(audio.src.includes('/api/catalog/stream-proxy?url='), 'Startup fallback must switch to stream-proxy');
            },
        },
    });
    env.sandbox.URL = URL;
    env.sandbox.location = { protocol: 'https:', origin: 'https://tunes.d-verse.in' };
    env.sandbox.jiosaavnAPI.getStreamProxyUrl = (u) => `https://tunes.d-verse.in/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`;
    env.sandbox.jiosaavnAPI.getSong = async (id, opts) => {
        if (opts && opts.refresh) refreshCalls.push({ id, opts });
        return null;
    };
    env.sandbox.listeningSession = { start: () => { listeningStarts += 1; }, setPlaying() {}, finalize() {} };
    const vmRecEvents = vm.runInContext('recommendationEvents', env.ctx);
    const origRecord = vmRecEvents.record.bind(vmRecEvents);
    vmRecEvents.record = (...args) => { recEvents += 1; return origRecord(...args); };
    const origSave = env.sandbox.persist.save;
    env.sandbox.persist.save = (...args) => { persistSaves += 1; return origSave(...args); };

    // Bind Web Audio first
    env.audio.crossOrigin = 'anonymous';
    env.audio.src = 'https://aac.saavncdn.com/init.mp4';
    vm.runInContext('setupAudioContext();', env.ctx);

    const track = {
        id: 'race-cors-1',
        name: 'CORS Race Track',
        artist: 'Artist',
        url: 'https://aac.saavncdn.com/cors-race.mp4',
        duration: 200,
    };
    env.state.queue = [track];
    env.state.idx = 0;

    await env.sandbox.player.playDirect(track);

    // Wait past the old 400ms Stage 1 timer window
    await new Promise((r) => setTimeout(r, 460));

    assert.equal(playAttempts, 2, 'Exactly 2 play attempts (initial + stream-proxy) must occur with zero competing retries');
    assert.equal(refreshCalls.length, 0, 'Zero redundant ?refresh=1 calls when stream-proxy succeeds');
    assert.ok(env.audio.src.includes('/api/catalog/stream-proxy?url='), 'Working stream-proxy src must remain intact past 400ms');
    assert.equal(env.state.playing, true, 'Playback must remain active');
    assert.equal(env.state.playHistory.filter((t) => t.id === 'race-cors-1').length, 1, 'playHistory must record track once');
    assert.equal(listeningStarts, 1, 'listeningSession.start must run once');
    assert.equal(recEvents, 1, 'recommendationEvents.record must run once');
    assert.ok(persistSaves >= 1, 'persist.save must execute');
});

test('Audio Stream Reliability S2: expired 403 startup recovery via ?refresh=1 keeps state.loading true until play starts and runs bookkeeping once', async () => {
    const loadingStatesDuringRecovery = [];
    let listeningStarts = 0;
    let recEvents = 0;
    let refreshCalls = 0;

    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: async (audio) => {
                if (audio.src.includes('expired-403.mp4')) {
                    audio.error = { code: 4 };
                    audio.dispatchEvent('error');
                    const err = new Error('HTTP 403');
                    err.name = 'NotSupportedError';
                    throw err;
                }
            },
        },
    });
    env.sandbox.URL = URL;
    env.sandbox.location = { protocol: 'https:', origin: 'https://tunes.d-verse.in' };
    env.sandbox.jiosaavnAPI.getStreamProxyUrl = (u) => `https://tunes.d-verse.in/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`;
    env.sandbox.jiosaavnAPI.getSong = async (id, opts) => {
        if (opts && opts.refresh) {
            refreshCalls += 1;
            loadingStatesDuringRecovery.push(env.state.loading);
            return {
                id,
                name: 'Refreshed Track',
                artist: 'Artist',
                url: 'https://aac.saavncdn.com/fresh-403-ok.mp4',
                duration: 215,
            };
        }
        return null;
    };
    env.sandbox.listeningSession = { start: () => { listeningStarts += 1; }, setPlaying() {}, finalize() {} };
    const vmRecEvents = vm.runInContext('recommendationEvents', env.ctx);
    const origRecord = vmRecEvents.record.bind(vmRecEvents);
    vmRecEvents.record = (...args) => { recEvents += 1; return origRecord(...args); };

    const track1 = { id: 'exp-403-1', name: 'Expired 403', artist: 'Artist', url: 'https://aac.saavncdn.com/expired-403.mp4', duration: 215 };
    const track2 = { id: 'next-prime-2', name: 'Next Track', artist: 'Artist', url: 'https://aac.saavncdn.com/next2.mp4', duration: 190 };
    env.state.queue = [track1, track2];
    env.state.idx = 0;

    await env.sandbox.player.playDirect(track1);

    assert.equal(refreshCalls, 1, 'Expired 403 startup must trigger one ?refresh=1 call');
    assert.deepEqual(loadingStatesDuringRecovery, [true], 'state.loading must stay true during startup recovery');
    assert.equal(env.state.loading, false, 'state.loading must clear after audio starts');
    assert.equal(env.state.playing, true, 'Playback must be active after ?refresh=1 recovery');
    assert.equal(env.state.playHistory.filter((t) => t.id === 'exp-403-1').length, 1, 'playHistory must run once');
    assert.equal(listeningStarts, 1, 'listeningSession.start must run once');
    assert.equal(recEvents, 1, 'recommendationEvents.record must run once');
});

test('Audio Stream Reliability S2: slow stream-proxy (>400ms) during startup is never aborted by a competing retry', async () => {
    let playAttempts = 0;
    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: async (audio) => {
                playAttempts += 1;
                if (playAttempts === 1) {
                    audio.error = { code: 2 };
                    audio.dispatchEvent('error');
                    const err = new Error('CORS fail');
                    err.name = 'NotSupportedError';
                    throw err;
                }
                // Simulate slow stream-proxy taking 450ms to resolve
                await new Promise((r) => setTimeout(r, 450));
            },
        },
    });
    env.sandbox.URL = URL;
    env.sandbox.location = { protocol: 'https:', origin: 'https://tunes.d-verse.in' };
    env.sandbox.jiosaavnAPI.getStreamProxyUrl = (u) => `https://tunes.d-verse.in/api/catalog/stream-proxy?url=${encodeURIComponent(u)}`;

    const track = { id: 'slow-proxy-1', name: 'Slow Proxy', artist: 'Artist', url: 'https://aac.saavncdn.com/slow.mp4', duration: 200 };
    env.state.queue = [track];
    env.state.idx = 0;

    await env.sandbox.player.playDirect(track);
    assert.equal(playAttempts, 2, 'Slow proxy (>400ms) must not be interrupted by a competing retry');
    assert.equal(env.state.playing, true, 'Slow proxy playback must complete cleanly');
    assert.ok(env.audio.src.includes('/api/catalog/stream-proxy?url='), 'Active src must remain the slow stream-proxy URL');
});

test('Audio Stream Reliability S3: media error on corrupt dtunes-media:// track removes local copy, skips local retry, and recovers online via ?refresh=1', async () => {
    const removedIds = [];
    const playUrls = [];
    const refreshCalls = [];
    let offlineAvailable = true;

    const env = createPlaybackSandbox({
        audioOptions: {
            onPlay: async (audio) => {
                playUrls.push(audio.src);
                if (audio.src.startsWith('dtunes-media://')) {
                    const err = new Error('MEDIA_ERR_DECODE');
                    err.name = 'NotSupportedError';
                    throw err;
                }
            },
        },
    });
    env.sandbox.URL = URL;
    env.sandbox.location = { protocol: 'https:', origin: 'https://tunes.d-verse.in' };
    env.sandbox.offlineMedia = {
        isAvailable: () => offlineAvailable,
        resolvePlayUrl: async (t) => (offlineAvailable ? `dtunes-media://track/${t.id}` : null),
        remove: async (id) => {
            removedIds.push(String(id));
            offlineAvailable = false;
            return true;
        },
    };
    env.sandbox.jiosaavnAPI.getSong = async (id, opts) => {
        refreshCalls.push({ id, opts });
        return {
            id,
            name: 'Corrupt Local Track',
            artist: 'Artist',
            url: 'https://aac.saavncdn.com/recovered-online.mp4',
            duration: 210,
        };
    };

    const track = {
        id: 'corrupt-local-1',
        name: 'Corrupt Local Track',
        artist: 'Artist',
        url: 'dtunes-media://track/corrupt-local-1',
        isOffline: true,
        duration: 210,
    };
    env.state.currentTrack = track;
    env.state.queue = [track];
    env.state.idx = 0;
    env.state.loaded = true;
    env.state.playing = true;
    env.audio.src = 'dtunes-media://track/corrupt-local-1';
    env.audio.error = { code: 3 }; // MEDIA_ERR_DECODE

    // Trigger error event on corrupt local track
    env.audio.dispatchEvent('error');
    await new Promise((r) => setTimeout(r, 40));

    assert.deepEqual(removedIds, ['corrupt-local-1'], 'Corrupt dtunes-media:// file must be removed via offlineMedia.remove');
    assert.equal(playUrls.some((u) => u.startsWith('dtunes-media://')), false, 'Must skip retrying the broken dtunes-media:// URL in Stage 0/1');
    assert.equal(refreshCalls.length, 1, 'Must advance directly to Stage 2 online ?refresh=1');
    assert.equal(refreshCalls[0].opts.refresh, true);
    assert.equal(env.audio.src, 'https://aac.saavncdn.com/recovered-online.mp4', 'Must recover to fresh online stream');

    // User abort (audio.error.code === 1) must NOT delete valid offline track
    const removedOnAbort = [];
    const abortEnv = createPlaybackSandbox();
    abortEnv.sandbox.offlineMedia = {
        isAvailable: () => true,
        resolvePlayUrl: async (t) => `dtunes-media://track/${t.id}`,
        remove: async (id) => { removedOnAbort.push(id); return true; },
    };
    abortEnv.state.currentTrack = { id: 'valid-local-1', name: 'Valid', artist: 'A', url: 'dtunes-media://track/valid-local-1', isOffline: true };
    abortEnv.audio.src = 'dtunes-media://track/valid-local-1';
    abortEnv.audio.error = { code: 1 }; // MEDIA_ERR_ABORTED
    abortEnv.audio.dispatchEvent('error');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(removedOnAbort, [], 'User-initiated abort (code 1) must never delete valid offline track');
});


