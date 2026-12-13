const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { MockElement, MockDocument, MockStorage, MockAudioContext } = require('./testHarness');

const PLAYER_JS = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');
const VISUALIZER_JS = fs.readFileSync(path.join(__dirname, '../src/js/visualizer.js'), 'utf8');

class RealisticAudioElement extends MockElement {
    constructor(playHandler) {
        super('audio', 'audio-el');
        this._src = '';
        this.currentSrc = '';
        this.preload = '';
        this.currentTime = 0;
        this.duration = 240;
        this.volume = 1;
        this.playbackRate = 1;
        this.paused = true;
        this.ended = false;
        this.loop = false;
        this.muted = false;
        this.error = null;
        this.playCalls = [];
        this.loadCalls = 0;
        this.removedAttributes = [];
        this._playHandler = playHandler;
    }

    get src() {
        return this._src;
    }

    set src(val) {
        this._src = String(val || '');
        this.currentSrc = this._src;
    }

    get crossOrigin() {
        return this.attributes.has('crossorigin') ? this.attributes.get('crossorigin') : null;
    }

    set crossOrigin(val) {
        if (val === null || val === undefined) {
            this.attributes.delete('crossorigin');
        } else {
            this.attributes.set('crossorigin', String(val));
        }
    }

    removeAttribute(name) {
        this.removedAttributes.push(name);
        super.removeAttribute(name);
    }

    load() {
        this.loadCalls += 1;
    }

    async play() {
        const snapshot = {
            src: this.src,
            crossOrigin: this.crossOrigin,
            hasCrossOriginAttr: this.attributes.has('crossorigin')
        };
        this.playCalls.push(snapshot);
        if (this._playHandler) {
            await this._playHandler(this, snapshot, this.playCalls.length);
        }
        this.paused = false;
        this.ended = false;
        this.dispatchEvent('play');
    }

    pause() {
        this.paused = true;
        this.dispatchEvent('pause');
    }
}

function createPlaybackSandbox({ isMobile = false, playHandler = null } = {}) {
    const document = new MockDocument();
    const audio = new RealisticAudioElement(playHandler);
    document.elements.set('audio-el', audio);
    const homeViewEl = document.getElementById('view-home');
    homeViewEl.classList.add('hidden');

    const localStorage = new MockStorage();
    let audioContextCreations = 0;
    let mediaElementSourceBindings = 0;

    class TrackedAudioContext extends MockAudioContext {
        constructor() {
            super();
            audioContextCreations += 1;
        }
        createMediaElementSource(mediaEl) {
            mediaElementSourceBindings += 1;
            return super.createMediaElementSource(mediaEl);
        }
        createGain() {
            const node = super.createGain();
            node.gain.setTargetAtTime = (val, time) => {
                node.gain.value = val;
                node.gain.timeline.push({ type: 'target', value: val, time });
            };
            return node;
        }
        createBiquadFilter() {
            const node = super.createBiquadFilter();
            node.gain.setTargetAtTime = (val, time) => {
                node.gain.value = val;
                node.gain.timeline.push({ type: 'target', value: val, time });
            };
            return node;
        }
    }

    const navigator = {
        userAgent: isMobile
            ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
            : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
        platform: isMobile ? 'iPhone' : 'Win32',
        maxTouchPoints: isMobile ? 5 : 0,
        onLine: true,
        mediaSession: {
            metadata: null,
            playbackState: 'none',
            setActionHandler: () => {},
            setPositionState: () => {}
        }
    };

    const uiCalls = {
        updatePlayBtn: 0,
        setPlayerLoading: []
    };

    const state = {
        playing: false,
        loading: false,
        loaded: false,
        userPaused: false,
        repeat: 0,
        shuffle: false,
        idx: 0,
        queue: [],
        userQueue: [],
        playHistory: [],
        currentTrack: null,
        equalizer: { eq60: 0, eq170: 0 }
    };

    const window = {
        AudioContext: TrackedAudioContext,
        webkitAudioContext: TrackedAudioContext,
        devicePixelRatio: 1,
        requestIdleCallback: (fn) => fn(),
        addEventListener: () => {},
        removeEventListener: () => {}
    };

    const sandbox = {
        console: {
            log: () => {},
            warn: () => {},
            error: () => {}
        },
        window,
        document,
        navigator,
        localStorage,
        Audio: function MockPreloadAudio() {
            return new RealisticAudioElement();
        },
        Uint8Array,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Promise,
        Error,
        setTimeout: () => 1,
        clearTimeout: () => {},
        setInterval: () => 1,
        clearInterval: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        EQ_BANDS: [
            { key: 'eq60', type: 'lowshelf', frequency: 60 },
            { key: 'eq170', type: 'peaking', frequency: 170 }
        ],
        state,
        ui: {
            updateMetadata: () => {},
            setPlayerLoading: (val) => uiCalls.setPlayerLoading.push(val),
            updatePlayBtn: () => { uiCalls.updatePlayBtn += 1; },
            renderQueue: () => {},
            enableControls: () => {},
            renderHistory: () => {},
            updateAlbumCarouselPeeks: () => {},
            updateEqualizerMonitoring: () => {}
        },
        persist: { save: () => {} },
        cloudLibrary: { flushPlaybackState: () => {} },
        homeView: { renderRecentlyPlayed: () => {} },
        utils: { formatTime: (sec) => `0:${String(Math.floor(sec || 0)).padStart(2, '0')}` },
        recommendationEvents: {
            lastStartedSongId: null,
            currentPlayStartAt: 0,
            completedSongId: null,
            maybeRecordSkip: () => {},
            contextForTrack: () => ({ source: 'home' }),
            record: () => {}
        },
        jiosaavnAPI: {
            isStreamingUrl: (u) => /^https?:\/\//i.test(String(u || '')),
            getSong: async () => null,
            searchSongs: async () => []
        },
        switchToNextApi: () => false
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(
        `${PLAYER_JS}\n;\n${VISUALIZER_JS}\n;` +
        `globalThis.__testBridge = {` +
        `  player, setupAudioContext, requestPlay,` +
        `  getIsAudioContextInitialized: () => isAudioContextInitialized,` +
        `  getSource: () => source,` +
        `  setSource: (v) => { source = v; },` +
        `  getIsMobileDevice: () => isMobileDevice` +
        `};`,
        context
    );

    return {
        audio,
        state,
        uiCalls,
        bridge: context.__testBridge,
        getAudioContextCreations: () => audioContextCreations,
        getMediaElementSourceBindings: () => mediaElementSourceBindings
    };
}

function makeNamedError(name, message) {
    const err = new Error(message);
    err.name = name;
    return err;
}

test('AbortError rethrows without stripping crossorigin or retrying play()', async () => {
    const env = createPlaybackSandbox({
        playHandler: async () => {
            throw makeNamedError('AbortError', 'The play() request was interrupted by a new load request.');
        }
    });

    await env.bridge.player.playDirect({
        id: 'track-abort',
        name: 'Abort Song',
        url: 'https://cdn.example.com/abort.mp4',
        duration: 180
    });

    assert.equal(env.audio.playCalls.length, 1, 'should not retry audio.play() on AbortError');
    assert.equal(env.audio.crossOrigin, 'anonymous', 'should preserve crossOrigin attribute');
    assert.ok(!env.audio.removedAttributes.includes('crossorigin'), 'should not call removeAttribute("crossorigin")');
    assert.equal(env.state.playing, false);
    assert.equal(env.state.loading, false);
    assert.equal(env.getMediaElementSourceBindings(), 0);
});

test('NotAllowedError rethrows without stripping crossorigin or retrying play()', async () => {
    const env = createPlaybackSandbox({
        playHandler: async () => {
            throw makeNamedError('NotAllowedError', 'Autoplay blocked by browser policy');
        }
    });

    await env.bridge.player.playDirect({
        id: 'track-not-allowed',
        name: 'Autoplay Blocked Song',
        url: 'https://cdn.example.com/blocked.mp4',
        duration: 210
    });

    assert.equal(env.audio.playCalls.length, 1, 'should not retry audio.play() on NotAllowedError');
    assert.equal(env.audio.crossOrigin, 'anonymous', 'should preserve crossOrigin attribute');
    assert.ok(!env.audio.removedAttributes.includes('crossorigin'), 'should not call removeAttribute("crossorigin")');
    assert.equal(env.state.playing, false);
    assert.equal(env.state.loading, false);
});

test('stale playDirect request rethrows without stripping crossorigin or clobbering newer playback', async () => {
    let rejectFirstPlay;
    let callIndex = 0;

    const env = createPlaybackSandbox({
        playHandler: async () => {
            callIndex += 1;
            if (callIndex === 1) {
                await new Promise((_, reject) => {
                    rejectFirstPlay = reject;
                });
            }
        }
    });

    const firstPromise = env.bridge.player.playDirect({
        id: 'track-1',
        name: 'First Track',
        url: 'https://cdn.example.com/first.mp4',
        duration: 200
    });

    const secondPromise = env.bridge.player.playDirect({
        id: 'track-2',
        name: 'Second Track',
        url: 'https://cdn.example.com/second.mp4',
        duration: 220
    });

    await secondPromise;
    rejectFirstPlay(makeNamedError('NotSupportedError', 'Failed to load because no supported source was found.'));
    await firstPromise;

    assert.equal(env.audio.playCalls.length, 2, 'stale first request must not retry play()');
    assert.equal(env.audio.crossOrigin, 'anonymous', 'crossorigin must remain set for active track');
    assert.ok(!env.audio.removedAttributes.includes('crossorigin'));
    assert.equal(env.state.playing, true, 'newer track playback state must remain playing');
    assert.equal(env.state.currentTrack.id, 'track-2');
});

test('bound Web Audio preserves crossorigin and surfaces failure instead of playing silence', async () => {
    let shouldFail = false;
    const env = createPlaybackSandbox({
        playHandler: async () => {
            if (shouldFail) {
                throw makeNamedError('NotSupportedError', 'CORS blocked media stream');
            }
        }
    });

    // Track 1 succeeds with CORS and binds Web Audio
    await env.bridge.player.playDirect({
        id: 'track-cors-ok',
        name: 'CORS Track',
        url: 'https://cdn.example.com/ok.mp4',
        duration: 200
    });
    assert.equal(env.bridge.getIsAudioContextInitialized(), true);
    assert.equal(env.getMediaElementSourceBindings(), 1);
    assert.equal(env.state.playing, true);

    // Track 2 fails with a CORS error while Web Audio is already bound
    shouldFail = true;
    const playBtnCallsBefore = env.uiCalls.updatePlayBtn;
    await env.bridge.player.playDirect({
        id: 'track-cors-fail',
        name: 'No-CORS Track',
        url: 'https://cdn.example.com/nocors.mp4',
        duration: 200
    });

    assert.equal(env.audio.playCalls.length, 2, 'must not retry without crossOrigin once Web Audio is bound');
    assert.equal(env.audio.crossOrigin, 'anonymous', 'must preserve crossOrigin when Web Audio is bound');
    assert.ok(!env.audio.removedAttributes.includes('crossorigin'));
    assert.equal(env.state.playing, false, 'playDirect catch handler must clear state.playing');
    assert.equal(env.state.loading, false);
    assert.ok(env.uiCalls.updatePlayBtn > playBtnCallsBefore, 'must update play button on failure');
});

test('bound source alone (even if isAudioContextInitialized is false) blocks no-CORS retry', async () => {
    const env = createPlaybackSandbox({
        playHandler: async () => {
            throw makeNamedError('NotSupportedError', 'CORS blocked media stream');
        }
    });

    // Simulate partially initialized Web Audio where MediaElementAudioSourceNode was already created
    env.bridge.setSource({ mediaElement: env.audio });

    await env.bridge.player.playDirect({
        id: 'track-partial-bound',
        name: 'Partially Bound Track',
        url: 'https://cdn.example.com/partial.mp4',
        duration: 180
    });

    assert.equal(env.audio.playCalls.length, 1);
    assert.equal(env.audio.crossOrigin, 'anonymous');
    assert.ok(!env.audio.removedAttributes.includes('crossorigin'));
    assert.equal(env.state.playing, false);
});

test('desktop unbound first-track no-CORS fallback skips setupAudioContext and allows next CORS track to bind', async () => {
    const env = createPlaybackSandbox({
        playHandler: async (audioEl, snapshot) => {
            if (snapshot.src.includes('nocors.mp4') && snapshot.crossOrigin) {
                throw makeNamedError('NotSupportedError', 'CORS header missing');
            }
        }
    });

    // First track falls back to no-CORS before Web Audio is initialized
    await env.bridge.player.playDirect({
        id: 'track-first-nocors',
        name: 'First No-CORS Track',
        url: 'https://cdn.example.com/nocors.mp4',
        duration: 200
    });

    assert.equal(env.audio.playCalls.length, 2, 'should retry once without crossOrigin when unbound');
    assert.equal(env.audio.playCalls[0].crossOrigin, 'anonymous');
    assert.equal(env.audio.playCalls[1].crossOrigin, null);
    assert.equal(env.audio.crossOrigin, null);
    assert.equal(env.state.playing, true);
    assert.equal(env.bridge.getIsAudioContextInitialized(), false, 'must not bind Web Audio during no-CORS playback');
    assert.equal(env.getMediaElementSourceBindings(), 0);

    // Direct callers (e.g., equalizer or requestPlay) must also skip binding while no-CORS stream is active
    env.bridge.setupAudioContext();
    await env.bridge.requestPlay();
    assert.equal(env.bridge.getIsAudioContextInitialized(), false);
    assert.equal(env.getMediaElementSourceBindings(), 0);

    // Next track is CORS-enabled: setupAndStartPlayback restores crossOrigin='anonymous' and binds Web Audio
    await env.bridge.player.playDirect({
        id: 'track-second-cors',
        name: 'Second CORS Track',
        url: 'https://cdn.example.com/cors-ok.mp4',
        duration: 210
    });

    assert.equal(env.audio.crossOrigin, 'anonymous');
    assert.equal(env.state.playing, true);
    assert.equal(env.bridge.getIsAudioContextInitialized(), true, 'CORS-enabled next track should bind Web Audio normally');
    assert.equal(env.getMediaElementSourceBindings(), 1);
});

test('setupAudioContext still allows local blob: URLs without crossOrigin', () => {
    const env = createPlaybackSandbox();
    env.audio.src = 'blob:https://dtunes.app/1234-5678';
    env.audio.removeAttribute('crossorigin');

    env.bridge.setupAudioContext();

    assert.equal(env.bridge.getIsAudioContextInitialized(), true);
    assert.equal(env.getMediaElementSourceBindings(), 1);
});

test('mobile playback keeps Web Audio unbound and preserves no-CORS fallback continuity', async () => {
    const env = createPlaybackSandbox({
        isMobile: true,
        playHandler: async (audioEl, snapshot) => {
            if (snapshot.crossOrigin) {
                throw makeNamedError('NotSupportedError', 'CORS header missing on mobile');
            }
        }
    });

    assert.equal(env.bridge.getIsMobileDevice(), true);

    await env.bridge.player.playDirect({
        id: 'track-mobile-1',
        name: 'Mobile Track 1',
        url: 'https://cdn.example.com/mobile1.mp4',
        duration: 190
    });

    assert.equal(env.audio.playCalls.length, 2, 'mobile should retry without crossOrigin');
    assert.equal(env.audio.crossOrigin, null);
    assert.equal(env.state.playing, true);
    assert.equal(env.bridge.getIsAudioContextInitialized(), false);
    assert.equal(env.getMediaElementSourceBindings(), 0);

    // Subsequent mobile track also falls back cleanly
    await env.bridge.player.playDirect({
        id: 'track-mobile-2',
        name: 'Mobile Track 2',
        url: 'https://cdn.example.com/mobile2.mp4',
        duration: 210
    });

    assert.equal(env.audio.playCalls.length, 4);
    assert.equal(env.state.playing, true);
    assert.equal(env.getMediaElementSourceBindings(), 0);
});
