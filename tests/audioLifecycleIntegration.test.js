const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MockElement, MockDocument, MockStorage } = require('./testHarness');

const ROOT = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

class IntegrationAudioElement extends MockElement {
    constructor(options = {}) {
        super('audio', 'audio-el');
        this.src = '';
        this.currentTime = 0;
        this.duration = 210;
        this.volume = 0.8;
        this.paused = true;
        this.ended = false;
        this.loop = false;
        this.muted = false;
        this.preload = '';
        this.playbackRate = 1;
        this.error = null;
        this._crossOrigin = null;
        this.playCalls = 0;
        this.pauseCalls = 0;
        this.loadCalls = 0;
        this.removeCrossOriginCalls = 0;
        this.pauseSnapshots = [];
        this.volumeHistory = [];
        this.playImpl = options.playImpl || null;
    }

    get crossOrigin() {
        return this._crossOrigin;
    }

    set crossOrigin(val) {
        if (val === null || val === undefined) {
            this._crossOrigin = null;
            this.attributes.delete('crossorigin');
        } else {
            this._crossOrigin = String(val);
            this.attributes.set('crossorigin', String(val));
        }
    }

    setAttribute(name, value) {
        super.setAttribute(name, value);
        if (String(name).toLowerCase() === 'crossorigin') {
            this._crossOrigin = String(value);
        }
    }

    removeAttribute(name) {
        super.removeAttribute(name);
        if (String(name).toLowerCase() === 'crossorigin') {
            this.removeCrossOriginCalls++;
            this._crossOrigin = null;
        }
    }

    get volume() {
        return this._volume;
    }

    set volume(val) {
        this._volume = val;
        if (this.volumeHistory) {
            this.volumeHistory.push({ volume: val, paused: this.paused });
        }
    }

    load() {
        this.loadCalls++;
        this.dispatchEvent('load');
    }

    play() {
        this.playCalls++;
        if (typeof this.playImpl === 'function') {
            return this.playImpl(this);
        }
        this.paused = false;
        this.ended = false;
        this.dispatchEvent('play');
        return Promise.resolve();
    }

    pause() {
        this.pauseCalls++;
        this.pauseSnapshots.push({ volumeBeforePause: this._volume, pausedBefore: this.paused });
        this.paused = true;
        this.dispatchEvent('pause');
    }
}

class TrackingAudioContext {
    constructor(options = {}) {
        this.currentTime = 0;
        this.state = options.initialState || 'suspended';
        this.destination = { connect() {} };
        this.resumeCalls = 0;
        this.mediaElementSources = [];
        this._resumeImpl = options.resumeImpl || null;
    }

    createGain() {
        return {
            gain: {
                value: 1,
                setValueAtTime() {},
                setTargetAtTime() {}
            },
            connect(target) { return target; }
        };
    }

    createBiquadFilter() {
        return {
            type: 'peaking',
            frequency: { setValueAtTime() {} },
            Q: { setValueAtTime() {} },
            gain: { setValueAtTime() {}, setTargetAtTime() {} },
            connect(target) { return target; }
        };
    }

    createDynamicsCompressor() {
        return {
            threshold: { setValueAtTime() {} },
            knee: { setValueAtTime() {} },
            ratio: { setValueAtTime() {} },
            attack: { setValueAtTime() {} },
            release: { setValueAtTime() {} },
            connect(target) { return target; }
        };
    }

    createAnalyser() {
        return {
            fftSize: 256,
            smoothingTimeConstant: 0.8,
            frequencyBinCount: 128,
            getByteFrequencyData() {},
            connect(target) { return target; }
        };
    }

    createMediaElementSource(mediaEl) {
        const node = { mediaElement: mediaEl, connect(target) { return target; } };
        this.mediaElementSources.push(node);
        return node;
    }

    resume() {
        this.resumeCalls++;
        if (typeof this._resumeImpl === 'function') {
            return this._resumeImpl(this);
        }
        this.state = 'running';
        return Promise.resolve();
    }
}

function createRealClientHarness(options = {}) {
    const isMobile = Boolean(options.isMobile);
    const audioEl = new IntegrationAudioElement({ playImpl: options.playImpl });
    const document = new MockDocument();
    document.hidden = false;
    document.activeElement = null;
    document.closest = () => null;
    document.elements.set('audio-el', audioEl);

    // Ensure canvas elements used by main.js / visualizer.js support getContext('2d')
    const origGetEl = document.getElementById.bind(document);
    document.getElementById = (id) => {
        const el = origGetEl(id);
        if (id === 'viz-canvas' && typeof el.getContext !== 'function') {
            el.width = 300;
            el.height = 60;
            el.getBoundingClientRect = () => ({ width: 300, height: 60, left: 0, top: 0 });
            el.getContext = () => ({
                clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
                stroke() {}, scale() {}, setTransform() {}
            });
        }
        if (typeof el.getBoundingClientRect !== 'function') {
            el.getBoundingClientRect = () => ({ width: 300, height: 40, left: 0, top: 0 });
        }
        if (typeof el.closest !== 'function') {
            el.closest = () => null;
        }
        return el;
    };
    document.querySelector = (sel) => {
        if (sel.startsWith('#')) return document.getElementById(sel.slice(1));
        return new MockElement('div');
    };
    document.querySelectorAll = () => [];

    const toasts = [];
    const createdAudioContexts = [];
    const trackedIntervals = [];
    const trackedTimeouts = [];

    const CustomAudioContext = function () {
        const ctx = new TrackingAudioContext({
            initialState: options.initialAudioCtxState || 'suspended',
            resumeImpl: options.audioCtxResumeImpl || null
        });
        createdAudioContexts.push(ctx);
        return ctx;
    };

    const navigator = {
        userAgent: isMobile
            ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
            : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
        platform: isMobile ? 'iPhone' : 'Win32',
        maxTouchPoints: isMobile ? 5 : 0,
        onLine: true,
        mediaSession: {
            metadata: null,
            playbackState: 'none',
            setActionHandler() {},
            setPositionState() {}
        }
    };

    const noopProxy = (overrides = {}) => new Proxy(overrides, {
        get(target, prop) {
            if (prop in target) return target[prop];
            return () => {};
        }
    });

    const ui = noopProxy({
        showToast: (msg, type) => { toasts.push({ msg, type }); },
        toggleSleepTimerModal: () => {},
        updatePlayBtn: () => {},
        setPlayerLoading: () => {},
        updateMetadata: () => {},
        renderQueue: () => {},
        renderHistory: () => {},
        enableControls: () => {},
        updateEqualizerMonitoring: () => {},
        getCurrentView: () => 'home',
        applyTheme: () => {},
        applyEqualizerPreset: () => {},
        syncVolumeSlider: () => {},
        renderPlaylists: () => {},
        renderLiked: () => {},
        updateGreeting: () => {},
        updateMobileSearchPosition: () => {}
    });

    const state = {
        queue: [],
        userQueue: [],
        idx: 0,
        loaded: true,
        playing: false,
        loading: false,
        userPaused: false,
        repeat: 0,
        shuffle: false,
        shuffledOrder: [],
        shufflePointer: 0,
        currentTrack: {
            id: 'track-1',
            name: 'Test Song',
            artist: 'Test Artist',
            duration: 210,
            url: 'https://cdn.example.com/track-1.mp4',
            img: 'https://cdn.example.com/art-1.jpg'
        },
        playHistory: [],
        liked: [],
        playlists: {},
        equalizer: { bass: 0, mid: 0, treble: 0 },
        hoverProgress: -1,
        lastHoverProgress: 0,
        activeQueueTab: 'queue',
        queueExpanded: false,
        upNextTriggered: false
    };

    const EQ_BANDS = [
        { key: 'bass', type: 'lowshelf', frequency: 120, q: 0.707 },
        { key: 'mid', type: 'peaking', frequency: 1000, q: 1.414 },
        { key: 'treble', type: 'highshelf', frequency: 8000, q: 0.707 }
    ];

    const localStorage = new MockStorage();
    const sessionStorage = new MockStorage();

    const windowListeners = new Map();
    const windowObj = {
        document,
        navigator,
        localStorage,
        sessionStorage,
        location: { search: '', hash: '', href: 'http://localhost:3000/', pathname: '/', origin: 'http://localhost:3000' },
        history: { replaceState() {}, pushState() {} },
        Audio: function () { return new IntegrationAudioElement(); },
        AudioContext: CustomAudioContext,
        webkitAudioContext: CustomAudioContext,
        devicePixelRatio: 1,
        innerWidth: 1280,
        innerHeight: 800,
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        requestIdleCallback: (fn) => { fn(); return 1; },
        addEventListener: (evt, fn) => {
            if (!windowListeners.has(evt)) windowListeners.set(evt, []);
            windowListeners.get(evt).push(fn);
        },
        removeEventListener: (evt, fn) => {
            const list = windowListeners.get(evt);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        dispatchEvent: (evt) => {
            const type = typeof evt === 'string' ? evt : evt.type;
            for (const fn of (windowListeners.get(type) || [])) fn(evt);
        },
        ui
    };
    windowObj.window = windowObj;
    windowObj.self = windowObj;
    windowObj.globalThis = windowObj;

    const sandbox = {
        window: windowObj,
        self: windowObj,
        globalThis: windowObj,
        document,
        navigator,
        localStorage,
        sessionStorage,
        location: windowObj.location,
        history: windowObj.history,
        Audio: windowObj.Audio,
        AudioContext: CustomAudioContext,
        webkitAudioContext: CustomAudioContext,
        URLSearchParams,
        URL,
        Uint8Array,
        Promise,
        Math,
        Date,
        Number,
        String,
        Boolean,
        Array,
        Object,
        JSON,
        Error,
        console: {
            log() {},
            info() {},
            warn() {},
            error() {}
        },
        setTimeout: (fn, ms) => {
            const id = setTimeout(fn, ms);
            trackedTimeouts.push(id);
            return id;
        },
        clearTimeout: (id) => clearTimeout(id),
        setInterval: (fn, ms) => {
            const id = setInterval(fn, ms);
            trackedIntervals.push(id);
            return id;
        },
        clearInterval: (id) => clearInterval(id),
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        state,
        EQ_BANDS,
        ui,
        persist: noopProxy({ load: () => {}, save: () => {} }),
        utils: noopProxy({ formatTime: (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`, escapeHtml: (s) => String(s || '') }),
        jiosaavnAPI: noopProxy({
            isStreamingUrl: (u) => typeof u === 'string' && /^https?:\/\//.test(u),
            getSong: async () => null,
            searchSongs: async () => []
        }),
        offlineStore: noopProxy({
            init: async () => {},
            isDownloaded: () => false,
            getPlayUrl: async () => null
        }),
        cloudLibrary: noopProxy({
            load: async () => {},
            flushPlaybackState: () => {}
        }),
        homeView: noopProxy({
            init: async () => {},
            renderRecentlyPlayed: () => {}
        }),
        recommendationEvents: {
            lastStartedSongId: null,
            currentPlayStartAt: 0,
            completedSongId: null,
            maybeRecordSkip() {},
            record() {},
            contextForTrack: () => ({ source: 'home' })
        },
        lyricsManager: noopProxy(),
        searchManager: noopProxy(),
        songStore: noopProxy({ add: () => 's1', get: () => null }),
        isOfflineBlockedTrack: () => false,
        notifyOfflineBlockedTrack: () => {},
        stagedPlaylistSongs: [],
        dverseClient: noopProxy({ init: async () => {} }),
        aiHub: noopProxy({ init: async () => {} }),
        contextMenu: noopProxy(),
        themeManager: noopProxy(),
        installGlobalImageFallback: () => {},
        deviceMode: noopProxy({ apply: () => {}, isMobileUI: () => isMobile }),
        haptics: noopProxy({ trigger: () => {} }),
        updateMarquees: () => {},
        theme: noopProxy(),
        desktop: noopProxy(),
        winVolume: noopProxy(),
        MutationObserver: class { observe() {} disconnect() {} },
        IntersectionObserver: class { observe() {} disconnect() {} },
        spotifyManager: noopProxy(),
        ctxMenu: noopProxy(),
        setupShelfNavButtons: () => {}
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(readSrc('src/js/timer.js'), context, { filename: 'src/js/timer.js' });
    vm.runInContext(readSrc('src/js/player.js'), context, { filename: 'src/js/player.js' });
    vm.runInContext(readSrc('src/js/visualizer.js'), context, { filename: 'src/js/visualizer.js' });
    if (options.loadMain) {
        vm.runInContext(readSrc('src/js/main.js'), context, { filename: 'src/js/main.js' });
    }

    const cleanup = () => {
        for (const id of trackedIntervals) clearInterval(id);
        for (const id of trackedTimeouts) clearTimeout(id);
    };

    return {
        context,
        window: windowObj,
        document,
        audio: audioEl,
        state,
        toasts,
        createdAudioContexts,
        cleanup
    };
}

test('Audio Lifecycle & Sleep Timer Real-Module Integration Suite', async (t) => {
    await t.test('AC1: window.player exposes pause and play delegating to requestPause and requestPlay', async () => {
        const env = createRealClientHarness();
        try {
            assert.equal(typeof env.window.player.pause, 'function');
            assert.equal(typeof env.window.player.play, 'function');

            env.audio.src = 'https://cdn.example.com/track-1.mp4';
            await env.window.player.play();
            assert.equal(env.audio.paused, false);
            assert.equal(env.state.playing, true);
            assert.equal(env.state.userPaused, false);

            env.window.player.pause();
            assert.equal(env.audio.paused, true);
            assert.equal(env.state.playing, false);
            assert.equal(env.state.userPaused, true);
        } finally {
            env.cleanup();
        }
    });

    await t.test('AC2: Duration sleep timer fades down, pauses at zero volume, and restores saved volume only after audio.paused is true', () => {
        const env = createRealClientHarness();
        try {
            env.audio.volume = 0.75;
            env.audio.paused = false;
            env.state.playing = true;

            const sleepTimer = env.window.sleepTimer;
            sleepTimer.start(1);
            assert.equal(sleepTimer.mode, 'duration');
            assert.equal(sleepTimer.originalVolume, 0.75);

            // Simulate 3 seconds remaining (inside 10s fade window)
            sleepTimer.targetEndTime = Date.now() + 3000;
            sleepTimer.tick();
            const fadedVolume = env.audio.volume;
            assert.equal(sleepTimer.isFading, true);
            assert.ok(fadedVolume < 0.35 && fadedVolume > 0, `Expected faded volume, got ${fadedVolume}`);
            assert.equal(env.audio.paused, false);

            // Simulate timer reaching 0
            sleepTimer.targetEndTime = Date.now() - 50;
            sleepTimer.tick();

            assert.equal(env.audio.pauseCalls, 1, 'audio.pause() must be called once');
            assert.equal(env.audio.paused, true, 'audio must be paused');
            assert.equal(env.state.playing, false, 'state.playing must be false');
            assert.equal(sleepTimer.mode, 'off', 'timer mode must reset to off');

            // Verify volume was still faded down when audio.pause() executed
            assert.equal(env.audio.pauseSnapshots.length, 1);
            assert.ok(
                Math.abs(env.audio.pauseSnapshots[0].volumeBeforePause - fadedVolume) < 1e-6,
                `audio.volume must remain at faded volume (${fadedVolume}) when audio.pause() executes, got ${env.audio.pauseSnapshots[0].volumeBeforePause}`
            );

            // Verify volume restored to originalVolume only after audio.paused became true
            assert.equal(env.audio.volume, 0.75, 'audio.volume must be restored to originalVolume after pause');
            const restoreEntry = env.audio.volumeHistory[env.audio.volumeHistory.length - 1];
            assert.equal(restoreEntry.volume, 0.75);
            assert.equal(restoreEntry.paused, true, 'volume restoration must occur only after audio.paused is true');

            assert.ok(
                env.toasts.some((toast) => toast.msg.includes('Sleep timer finished: Playback paused')),
                'Expected sleep timer completion toast'
            );
        } finally {
            env.cleanup();
        }
    });

    await t.test('AC3: End-of-track sleep timer pauses playback on audio ended and prevents player.next()', async () => {
        const env = createRealClientHarness({ loadMain: true });
        try {
            // Allow initApp() microtasks to attach the audio 'ended' listener
            await new Promise((r) => setTimeout(r, 20));

            let nextCalled = 0;
            let handoffCalled = 0;
            env.window.player.next = () => { nextCalled++; };
            env.window.player.triggerUpNextHandoff = () => { handoffCalled++; };

            env.audio.paused = false;
            env.state.playing = true;
            env.window.sleepTimer.start('end-of-track');
            assert.equal(env.window.sleepTimer.mode, 'end-of-track');

            env.audio.dispatchEvent('ended');

            assert.equal(env.audio.paused, true, 'Playback must pause when end-of-track timer fires');
            assert.equal(env.state.playing, false);
            assert.equal(env.window.sleepTimer.mode, 'off');
            assert.equal(nextCalled, 0, 'player.next() must not run');
            assert.equal(handoffCalled, 0, 'player.triggerUpNextHandoff() must not run');
            assert.ok(
                env.toasts.some((toast) => toast.msg.includes('End of track reached')),
                'Expected end-of-track sleep timer toast'
            );
        } finally {
            env.cleanup();
        }
    });

    await t.test('AC4: Desktop audio.play() rejections never strip crossOrigin or reload audio when Web Audio is bound or error is non-CORS', async () => {
        const rejectionCases = [
            { err: Object.assign(new Error('The play() request was interrupted'), { name: 'AbortError' }), bindWebAudio: false },
            { err: Object.assign(new Error('Autoplay blocked'), { name: 'NotAllowedError' }), bindWebAudio: false },
            { err: Object.assign(new Error('Network error'), { name: 'NotSupportedError' }), bindWebAudio: true }
        ];

        for (const { err, bindWebAudio } of rejectionCases) {
            const env = createRealClientHarness({
                isMobile: false,
                playImpl: () => Promise.reject(err)
            });
            try {
                if (bindWebAudio) {
                    env.audio.src = 'https://cdn.example.com/initial.mp4';
                    env.audio.crossOrigin = 'anonymous';
                    vm.runInContext('setupAudioContext();', env.context);
                }
                await env.window.player.playDirect({
                    id: `desktop-${err.name}`,
                    name: 'Desktop Track',
                    artist: 'Artist',
                    duration: 180,
                    url: 'https://cdn.example.com/desktop.mp4'
                });

                assert.equal(env.audio.crossOrigin, 'anonymous', `crossOrigin must remain anonymous for ${err.name}`);
                assert.equal(env.audio.removeCrossOriginCalls, 0, `removeAttribute("crossorigin") must not be called for ${err.name}`);
                assert.equal(env.audio.playCalls, 1, `audio.play() must not retry on desktop for ${err.name}`);
                assert.equal(env.audio.loadCalls, 1, `audio.load() must only run once for ${err.name}`);
                assert.equal(env.state.playing, false);
            } finally {
                env.cleanup();
            }
        }
    });

    await t.test('AC4 (mobile guard): Mobile skips retry on AbortError/NotAllowedError but still retries CORS errors when Web Audio is inactive', async () => {
        // Mobile AbortError should NOT strip crossorigin or retry
        const abortEnv = createRealClientHarness({
            isMobile: true,
            playImpl: () => Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
        });
        try {
            await abortEnv.window.player.playDirect({
                id: 'mobile-abort',
                name: 'Mobile Abort',
                artist: 'Artist',
                duration: 180,
                url: 'https://cdn.example.com/mobile.mp4'
            });
            assert.equal(abortEnv.audio.crossOrigin, 'anonymous');
            assert.equal(abortEnv.audio.removeCrossOriginCalls, 0);
            assert.equal(abortEnv.audio.playCalls, 1);
        } finally {
            abortEnv.cleanup();
        }

        // Mobile NotSupportedError (non-CORS) should retry without crossorigin
        let attempts = 0;
        const retryEnv = createRealClientHarness({
            isMobile: true,
            playImpl: (audio) => {
                attempts++;
                if (attempts === 1) {
                    return Promise.reject(Object.assign(new Error('CORS blocked'), { name: 'NotSupportedError' }));
                }
                audio.paused = false;
                return Promise.resolve();
            }
        });
        try {
            await retryEnv.window.player.playDirect({
                id: 'mobile-cors',
                name: 'Mobile CORS',
                artist: 'Artist',
                duration: 180,
                url: 'https://cdn.example.com/mobile-cors.mp4'
            });
            assert.equal(retryEnv.audio.removeCrossOriginCalls, 1);
            assert.equal(retryEnv.audio.playCalls, 2);
            assert.equal(retryEnv.state.playing, true);
        } finally {
            retryEnv.cleanup();
        }
    });

    await t.test('AC5: Gesture before setupAudioContext keeps listeners attached; gesture after setupAudioContext resumes suspended context and detaches listeners', async () => {
        let allowResume = false;
        const env = createRealClientHarness({
            loadMain: true,
            initialAudioCtxState: 'suspended',
            audioCtxResumeImpl: (ctx) => {
                if (!allowResume) {
                    return Promise.reject(new Error('NotAllowedError: requires user gesture'));
                }
                ctx.state = 'running';
                return Promise.resolve();
            }
        });
        try {
            await new Promise((r) => setTimeout(r, 20));

            const pointerListenersBefore = () => (env.document._eventListeners.get('pointerdown') || []).length;
            const touchListenersBefore = () => (env.document._eventListeners.get('touchstart') || []).length;

            assert.ok(pointerListenersBefore() > 0, 'pointerdown unlock listener must be attached');
            assert.ok(touchListenersBefore() > 0, 'touchstart unlock listener must be attached');
            const initialPointerCount = pointerListenersBefore();
            const initialTouchCount = touchListenersBefore();

            // 1. Gesture BEFORE setupAudioContext(): window.audioCtx does not exist yet
            assert.equal(env.window.audioCtx, undefined);
            env.document.dispatchEvent('pointerdown');
            await new Promise((r) => setTimeout(r, 10));

            assert.equal(pointerListenersBefore(), initialPointerCount, 'pointerdown listener must stay attached before AudioContext exists');
            assert.equal(touchListenersBefore(), initialTouchCount, 'touchstart listener must stay attached before AudioContext exists');

            // 2. setupAudioContext() creates suspended AudioContext and assigns window.audioCtx
            vm.runInContext('setupAudioContext();', env.context);
            await new Promise((r) => setTimeout(r, 10));

            assert.ok(env.window.audioCtx, 'setupAudioContext() must assign window.audioCtx');
            assert.equal(env.window.audioCtx.state, 'suspended');

            // 3. Gesture while resume() still rejects keeps listeners attached
            env.document.dispatchEvent('touchstart');
            await new Promise((r) => setTimeout(r, 10));
            assert.equal(env.window.audioCtx.state, 'suspended');
            assert.equal(pointerListenersBefore(), initialPointerCount, 'pointerdown listener must stay attached if resume fails');
            assert.equal(touchListenersBefore(), initialTouchCount, 'touchstart listener must stay attached if resume fails');

            // 4. Gesture when resume() succeeds transitions context to running and detaches both listeners
            allowResume = true;
            env.document.dispatchEvent('pointerdown');
            await new Promise((r) => setTimeout(r, 10));

            assert.equal(env.window.audioCtx.state, 'running', 'AudioContext must transition to running on user gesture');
            assert.equal(pointerListenersBefore(), initialPointerCount - 1, 'pointerdown unlock listener must detach once running');
            assert.equal(touchListenersBefore(), initialTouchCount - 1, 'touchstart unlock listener must detach once running');
        } finally {
            env.cleanup();
        }
    });

    await t.test('AC6: Built production bundle dist/app.min.js includes audio lifecycle fixes', () => {
        const bundle = readSrc('dist/app.min.js');
        assert.ok(bundle.includes('window.audioCtx='), 'dist/app.min.js should assign window.audioCtx');
        assert.ok(bundle.includes('AbortError') && bundle.includes('NotAllowedError'), 'dist/app.min.js should guard AbortError and NotAllowedError');
    });
});
