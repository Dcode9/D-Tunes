const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const apiCode = fs.readFileSync(path.join(ROOT, 'src/js/api.js'), 'utf8');
const playerCode = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createRecoverySandbox(options = {}) {
    const {
        recoveryConfig = {
            offlineStallMs: 30,
            onlineStallMs: 60,
            retryDelayMs: 15,
            metadataTimeoutMs: 250,
            maxRecoveryCycles: 3
        },
        autoEmitMetadataOnLoad = true,
        metadataDelayMs = 5,
        fetchHandler = null
    } = options;

    let offlineFlag = false;
    const windowListeners = new Map();
    const documentListeners = new Map();
    const toasts = [];
    const playCalls = [];
    const srcAssignments = [];
    const currentTimeAssignments = [];
    const elements = new Map();

    const makeEl = (id) => ({
        id,
        value: 0,
        max: 100,
        width: 300,
        textContent: '',
        offsetParent: null,
        style: {},
        classList: {
            _set: new Set(),
            add(...cls) { cls.forEach((c) => this._set.add(c)); },
            remove(...cls) { cls.forEach((c) => this._set.delete(c)); },
            contains(c) { return this._set.has(c); }
        },
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        removeEventListener() {}
    });

    const audioListeners = new Map();
    const audio = {
        _src: '',
        _currentTime: 0,
        duration: 240,
        volume: 1,
        playbackRate: 1,
        paused: true,
        ended: false,
        loop: false,
        crossOrigin: 'anonymous',
        preload: 'auto',
        readyState: 0,
        error: null,
        _playImpl: null,
        _autoEmitMetadata: autoEmitMetadataOnLoad,
        _metadataDelayMs: metadataDelayMs,
        get src() {
            return this._src;
        },
        set src(val) {
            this._src = val;
            srcAssignments.push(val);
        },
        get currentTime() {
            return this._currentTime;
        },
        set currentTime(val) {
            this._currentTime = val;
            currentTimeAssignments.push({
                value: val,
                readyState: this.readyState,
                src: this._src
            });
        },
        setAttribute() {},
        removeAttribute(name) {
            if (name === 'crossorigin') this.crossOrigin = '';
        },
        addEventListener(type, fn) {
            if (!audioListeners.has(type)) audioListeners.set(type, []);
            audioListeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
            const list = audioListeners.get(type);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        dispatchEvent(evt) {
            const type = typeof evt === 'string' ? evt : evt.type;
            const list = [...(audioListeners.get(type) || [])];
            for (const fn of list) {
                fn({ type, target: this });
            }
        },
        load() {
            // Mirror real browser behavior: load() resets readyState and currentTime
            this.readyState = 0;
            this._currentTime = 0;
            this.dispatchEvent('loadstart');
            if (this._autoEmitMetadata) {
                const loadedSrc = this._src;
                setTimeout(() => {
                    if (this._src !== loadedSrc) return;
                    this.readyState = 1;
                    this.dispatchEvent('loadedmetadata');
                }, this._metadataDelayMs);
            }
        },
        emitLoadedMetadata() {
            this.readyState = 1;
            this.dispatchEvent('loadedmetadata');
        },
        pause() {
            this.paused = true;
            this.dispatchEvent('pause');
        },
        play() {
            playCalls.push({ src: this._src, currentTime: this._currentTime, readyState: this.readyState });
            if (typeof this._playImpl === 'function') {
                return this._playImpl(this);
            }
            this.paused = false;
            this.ended = false;
            this.dispatchEvent('play');
            return Promise.resolve();
        }
    };

    const mockDocument = {
        visibilityState: 'visible',
        body: makeEl('body'),
        getElementById(id) {
            if (id === 'audio-el') return audio;
            if (!elements.has(id)) {
                const el = makeEl(id);
                if (id === 'view-search' || id === 'view-playlist' || id === 'view-home') {
                    el.classList.add('hidden');
                }
                elements.set(id, el);
            }
            return elements.get(id);
        },
        addEventListener(type, fn) {
            if (!documentListeners.has(type)) documentListeners.set(type, []);
            documentListeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
            const list = documentListeners.get(type);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        }
    };

    const storageMap = new Map();
    const localStorage = {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k)
    };

    const state = {
        queue: [],
        userQueue: [],
        idx: 0,
        playing: false,
        loading: false,
        loaded: false,
        userPaused: false,
        currentTrack: null,
        shuffle: false,
        shuffledOrder: [],
        shufflePointer: 0,
        repeat: 0,
        quality: 'high',
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        playlists: {},
        _audioRetryCount: 0,
        _playbackPausedDueToNetwork: null
    };

    const ui = {
        setPlayerLoading: (v) => { ui.lastLoading = v; },
        updatePlayBtn: () => {},
        updateMetadata: () => {},
        renderQueue: () => {},
        renderHistory: () => {},
        enableControls: () => {},
        showToast: (msg, type) => { toasts.push({ msg, type }); }
    };

    const mockWindow = {
        __dtunesIsOffline: () => offlineFlag,
        __dtunesRecoveryConfig: recoveryConfig,
        ui,
        addEventListener(type, fn) {
            if (!windowListeners.has(type)) windowListeners.set(type, []);
            windowListeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
            const list = windowListeners.get(type);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        dispatchEvent(evt) {
            const type = typeof evt === 'string' ? evt : evt.type;
            const list = [...(windowListeners.get(type) || [])];
            return Promise.all(list.map((fn) => fn(typeof evt === 'string' ? { type: evt } : evt)));
        }
    };

    const activeIntervals = [];
    const trackedSetInterval = (fn, ms) => {
        const id = setInterval(fn, ms);
        activeIntervals.push(id);
        return id;
    };

    const sandbox = {
        window: mockWindow,
        document: mockDocument,
        localStorage,
        navigator: {
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
            platform: 'Win32',
            maxTouchPoints: 0,
            get onLine() { return !offlineFlag; },
            mediaSession: {
                playbackState: 'none',
                setActionHandler: () => {},
                setPositionState: () => {}
            }
        },
        Audio: function MockPreloadAudio() {
            return {
                crossOrigin: 'anonymous',
                preload: 'auto',
                src: '',
                setAttribute() {},
                load() {}
            };
        },
        console: {
            log: () => {},
            warn: () => {},
            error: () => {}
        },
        setTimeout,
        clearTimeout,
        setInterval: trackedSetInterval,
        clearInterval,
        AbortController,
        fetch: fetchHandler || (async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: [] }) })),
        FALLBACK_ART: 'DTunes.svg',
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        utils: {
            decodeHtml: (s) => s,
            formatTime: (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`,
            deduplicateSongs: (arr) => arr,
            areDuplicateTracks: () => false
        },
        state,
        ui,
        persist: { save: () => {} },
        cloudLibrary: {
            flushPlaybackState: () => {},
            setLiked: () => {},
            setLibrary: () => {}
        },
        homeView: {
            renderRecentlyPlayed: () => {},
            autoplayNextIntelligentTracks: async () => false
        },
        offlineStore: {
            isDownloaded: () => false,
            getPlayUrl: async () => null
        },
        desktop: {
            sendMediaState: () => {}
        },
        isAudioContextInitialized: true,
        audioContext: null,
        setupAudioContext: () => {},
        applyEqualizer: () => {},
        currentProgress: 0
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(apiCode, context, { filename: 'src/js/api.js' });
    vm.runInContext(playerCode, context, { filename: 'src/js/player.js' });

    const cleanup = () => {
        for (const id of activeIntervals) clearInterval(id);
        sandbox.window.__dtunesPlaybackRecovery.cancel('idle');
    };

    return {
        sandbox,
        audio,
        state,
        ui,
        toasts,
        playCalls,
        srcAssignments,
        currentTimeAssignments,
        player: sandbox.window.player,
        recovery: sandbox.window.__dtunesPlaybackRecovery,
        jiosaavnAPI: vm.runInContext('jiosaavnAPI', context),
        apiCache: vm.runInContext('apiCache', context),
        setOffline(val) { offlineFlag = Boolean(val); },
        cleanup
    };
}

describe('Dedicated playback recovery state machine & stall watchdog', () => {
    test('API cache bypass: getSong({ bypassCache: true }) skips stale 15-min cache and replaces cached entry', async () => {
        let fetchCount = 0;
        const env = createRecoverySandbox({
            fetchHandler: async () => {
                fetchCount += 1;
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        data: [{
                            id: 'song-1',
                            name: 'Test Track',
                            primaryArtists: 'Test Artist',
                            duration: 210,
                            downloadUrl: [{ url: `https://aac.saavncdn.com/stream-v${fetchCount}.mp4` }]
                        }]
                    })
                };
            }
        });

        try {
            const first = await env.jiosaavnAPI.getSong('song-1');
            assert.equal(first.url, 'https://aac.saavncdn.com/stream-v1.mp4');
            assert.equal(fetchCount, 1);

            // Normal call returns cached v1 without hitting fetch
            const cached = await env.jiosaavnAPI.getSong('song-1');
            assert.equal(cached.url, 'https://aac.saavncdn.com/stream-v1.mp4');
            assert.equal(fetchCount, 1);

            // Cache-bypass call fetches fresh v2 and updates apiCache
            const refreshed = await env.jiosaavnAPI.getSong('song-1', { bypassCache: true });
            assert.equal(refreshed.url, 'https://aac.saavncdn.com/stream-v2.mp4');
            assert.equal(fetchCount, 2);

            // Subsequent normal call now sees the updated v2 from apiCache
            const afterRefresh = await env.jiosaavnAPI.getSong('song-1');
            assert.equal(afterRefresh.url, 'https://aac.saavncdn.com/stream-v2.mp4');
            assert.equal(fetchCount, 2);
        } finally {
            env.cleanup();
        }
    });

    test('Online stall watchdog triggers automated recovery when currentTime does not advance', async () => {
        const env = createRecoverySandbox();
        const track = { id: 't-stall', name: 'Stall Track', artist: 'Artist', url: 'https://aac.saavncdn.com/stall.mp4', duration: 240 };

        try {
            await env.player.playDirect(track);
            env.audio.dispatchEvent('playing');
            env.audio._currentTime = 42.5;
            env.playCalls.length = 0;

            // Emit waiting while online and playing; currentTime does not advance
            env.audio.dispatchEvent('waiting');
            assert.equal(env.recovery.state, 'monitoring_stall');
            assert.equal(env.state.loading, true);

            // Wait past onlineStallMs (60ms) + retryDelayMs (15ms) + metadataDelayMs (5ms)
            await sleep(130);

            assert.ok(env.playCalls.length >= 1, 'Expected recovery to reload and call audio.play()');
            assert.ok(Math.abs(env.audio.currentTime - 42.5) < 1, `Expected resume near 42.5s, got ${env.audio.currentTime}`);
            assert.equal(env.state.loading, false);
            assert.equal(env.state.playing, true);
            assert.equal(env.recovery.state, 'idle');
        } finally {
            env.cleanup();
        }
    });

    test('Online stall watchdog does not recover when currentTime advances or user pauses', async () => {
        const env = createRecoverySandbox();
        const track = { id: 't-advance', name: 'Advancing Track', artist: 'Artist', url: 'https://aac.saavncdn.com/adv.mp4', duration: 240 };

        try {
            await env.player.playDirect(track);
            env.audio.dispatchEvent('playing');
            env.audio._currentTime = 20.0;
            env.playCalls.length = 0;

            env.audio.dispatchEvent('stalled');
            assert.equal(env.recovery.state, 'monitoring_stall');

            // Playback time advances before onlineStallMs expires
            await sleep(20);
            env.audio._currentTime = 22.0;

            await sleep(80);
            assert.equal(env.playCalls.length, 0, 'Should not trigger recovery when currentTime advanced');
            assert.equal(env.recovery.state, 'idle');

            // Now test requestPause cancels monitoring_stall
            env.audio.dispatchEvent('waiting');
            assert.equal(env.recovery.state, 'monitoring_stall');
            env.sandbox.window.requestPause();
            assert.equal(env.recovery.state, 'idle');

            await sleep(90);
            assert.equal(env.playCalls.length, 0, 'Should not trigger recovery after requestPause');
        } finally {
            env.cleanup();
        }
    });

    test('Offline stall preserves 1800ms pause path and sets _playbackPausedDueToNetwork', async () => {
        const env = createRecoverySandbox();
        const track = { id: 't-offline', name: 'Offline Track', artist: 'Artist', url: 'https://aac.saavncdn.com/off.mp4', duration: 240 };

        try {
            await env.player.playDirect(track);
            env.audio.dispatchEvent('playing');
            env.audio._currentTime = 55.2;

            env.setOffline(true);
            env.audio.dispatchEvent('waiting');
            await sleep(60);

            assert.equal(env.recovery.state, 'paused_offline');
            assert.equal(env.state.playing, false);
            assert.equal(env.audio.paused, true);
            assert.equal(env.state._playbackPausedDueToNetwork.trackId, 't-offline');
            assert.equal(env.state._playbackPausedDueToNetwork.position, 55.2);
        } finally {
            env.cleanup();
        }
    });

    test('audio.play() rejections on Attempt 1 and Attempt 2 escalate to cache-bypass URL refresh', async () => {
        const getSongCalls = [];
        const env = createRecoverySandbox();
        const track = { id: 't-escalate', name: 'Escalate Track', artist: 'Artist', url: 'https://aac.saavncdn.com/expired.mp4', duration: 240 };

        try {
            await env.player.playDirect(track);
            env.audio.dispatchEvent('playing');
            env.audio._currentTime = 88.5;

            const origGetSong = env.jiosaavnAPI.getSong;
            env.jiosaavnAPI.getSong = async (id, opts) => {
                getSongCalls.push({ id, opts });
                return { ...track, url: 'https://aac.saavncdn.com/fresh-url.mp4' };
            };

            let nextCalls = 0;
            env.player.next = () => { nextCalls += 1; };

            let attempt = 0;
            env.audio._playImpl = (el) => {
                attempt += 1;
                if (attempt <= 2) {
                    return Promise.reject(new Error(`Simulated play() rejection #${attempt}`));
                }
                el.paused = false;
                el.dispatchEvent('play');
                return Promise.resolve();
            };

            env.audio.error = { code: 2 };
            env.audio.dispatchEvent('error');
            await sleep(140);

            assert.equal(attempt, 3, 'Expected Attempts 1 & 2 to reject and escalate to Attempt 3 (fresh URL)');
            assert.equal(getSongCalls.length, 1);
            assert.equal(getSongCalls[0].id, 't-escalate');
            assert.equal(getSongCalls[0].opts?.bypassCache, true);
            assert.equal(env.audio.src, 'https://aac.saavncdn.com/fresh-url.mp4');
            assert.ok(Math.abs(env.audio.currentTime - 88.5) < 1);
            assert.equal(nextCalls, 0);

            env.jiosaavnAPI.getSong = origGetSong;
        } finally {
            env.cleanup();
        }
    });

    test('Persistent audio.play() rejections across all stages escalate cleanly to player.next()', async () => {
        const env = createRecoverySandbox();
        const track = { id: 't-failover', name: 'Failover Track', artist: 'Artist', url: 'https://aac.saavncdn.com/dead.mp4', duration: 240 };

        try {
            await env.player.playDirect(track);
            env.audio.dispatchEvent('playing');
            env.audio._currentTime = 30.0;

            env.jiosaavnAPI.getSong = async () => ({ ...track, url: 'https://aac.saavncdn.com/also-dead.mp4' });
            let nextCalls = 0;
            env.player.next = () => { nextCalls += 1; };
            env.audio._playImpl = () => Promise.reject(new Error('Stream dead'));

            env.audio.error = { code: 2 };
            env.audio.dispatchEvent('error');
            await sleep(150);

            assert.equal(nextCalls, 1, 'Expected failover to player.next() after all recovery stages failed');
            assert.equal(env.recovery.state, 'idle');
        } finally {
            env.cleanup();
        }
    });

    test('Error recovery and dtunes:network-restored wait for loadedmetadata before seeking and fallback to fresh URL on reconnect', async () => {
        const env = createRecoverySandbox({ autoEmitMetadataOnLoad: false });
        const track = { id: 't-meta', name: 'Meta Track', artist: 'Artist', url: 'https://aac.saavncdn.com/original.mp4', duration: 240 };

        try {
            await env.player.playDirect(track);
            env.audio.dispatchEvent('playing');
            env.audio._currentTime = 73.4;
            env.currentTimeAssignments.length = 0;

            // 1) Error recovery must NOT assign currentTime before loadedmetadata
            env.audio.error = { code: 2 };
            env.audio.dispatchEvent('error');
            await sleep(35);

            assert.equal(env.audio.readyState, 0);
            assert.equal(env.audio.currentTime, 0, 'currentTime must stay 0 while readyState < 1');
            assert.equal(env.currentTimeAssignments.filter((a) => a.readyState < 1).length, 0, 'Must not seek before loadedmetadata');

            env.audio.emitLoadedMetadata();
            await sleep(25);
            assert.ok(Math.abs(env.audio.currentTime - 73.4) < 1, `Expected seek to 73.4 after loadedmetadata, got ${env.audio.currentTime}`);

            // 2) dtunes:network-restored waits for loadedmetadata and falls back to cache-bypass URL refresh if prior URL fails
            const getSongCalls = [];
            env.jiosaavnAPI.getSong = async (id, opts) => {
                getSongCalls.push({ id, opts });
                return { ...track, url: 'https://aac.saavncdn.com/reconnected-fresh.mp4' };
            };

            let reconnectPlayCalls = 0;
            env.audio._playImpl = (el) => {
                reconnectPlayCalls += 1;
                if (reconnectPlayCalls === 1) {
                    return Promise.reject(new Error('Expired URL on reconnect'));
                }
                el.paused = false;
                el.dispatchEvent('play');
                return Promise.resolve();
            };

            env.state._playbackPausedDueToNetwork = { trackId: 't-meta', position: 91.2 };
            env.state.playing = false;
            env.currentTimeAssignments.length = 0;

            const reconnectPromise = env.sandbox.window.dispatchEvent({ type: 'dtunes:network-restored' });
            await sleep(20);

            // First attempt loaded original URL; must wait for loadedmetadata before seeking
            assert.equal(env.audio.src, 'https://aac.saavncdn.com/original.mp4');
            assert.equal(env.audio.currentTime, 0, 'Reconnect must wait for loadedmetadata before seeking');
            env.audio.emitLoadedMetadata();
            await sleep(25);

            // Prior URL play() rejected -> fallback fetched fresh URL with bypassCache: true and awaits loadedmetadata
            assert.equal(getSongCalls.length, 1);
            assert.equal(getSongCalls[0].id, 't-meta');
            assert.equal(getSongCalls[0].opts?.bypassCache, true);
            assert.equal(env.audio.src, 'https://aac.saavncdn.com/reconnected-fresh.mp4');
            assert.equal(env.audio.currentTime, 0, 'Fallback reload must also wait for loadedmetadata');

            env.audio.emitLoadedMetadata();
            await reconnectPromise;

            assert.ok(Math.abs(env.audio.currentTime - 91.2) < 1, `Expected reconnect resume near 91.2s, got ${env.audio.currentTime}`);
            assert.equal(env.state.playing, true);
            assert.equal(env.recovery.state, 'idle');
        } finally {
            env.cleanup();
        }
    });

    test('Switching tracks via player.playDirect aborts stale recovery across timer, API fetch, and loadedmetadata', async () => {
        const env = createRecoverySandbox({ autoEmitMetadataOnLoad: false });
        const trackA = { id: 'track-A', name: 'Track A', artist: 'A', url: 'https://aac.saavncdn.com/a.mp4', duration: 200 };
        const trackB = { id: 'track-B', name: 'Track B', artist: 'B', url: 'https://aac.saavncdn.com/b.mp4', duration: 220 };
        const trackC = { id: 'track-C', name: 'Track C', artist: 'C', url: 'https://aac.saavncdn.com/c.mp4', duration: 230 };
        const trackD = { id: 'track-D', name: 'Track D', artist: 'D', url: 'https://aac.saavncdn.com/d.mp4', duration: 240 };

        let nextCalls = 0;
        env.player.next = () => { nextCalls += 1; };

        try {
            // Case 1: Switch tracks while recovery awaits retry timer
            await env.player.playDirect(trackA);
            env.audio.dispatchEvent('playing');
            env.audio._currentTime = 45;
            env.audio.error = { code: 2 };
            env.audio.dispatchEvent('error');
            assert.equal(env.recovery.state, 'recovering');

            await env.player.playDirect(trackB);
            await sleep(50);
            assert.equal(env.audio.src, trackB.url, 'Stale timer recovery must not overwrite Track B src');
            assert.equal(nextCalls, 0);

            // Case 2: Switch tracks while recovery awaits jiosaavnAPI.getSong fetch
            let resolveStaleFetch;
            env.jiosaavnAPI.getSong = (id, opts) => {
                if (id === 'track-B' && opts?.bypassCache) {
                    return new Promise((resolve) => { resolveStaleFetch = resolve; });
                }
                return Promise.resolve(null);
            };
            env.state._audioRetryCount = 2; // jump straight to Stage 3 API refresh
            env.audio.error = { code: 2 };
            env.audio.dispatchEvent('error');
            await sleep(10);

            await env.player.playDirect(trackC);
            assert.equal(typeof resolveStaleFetch, 'function', 'Expected Track B recovery to have initiated getSong');
            resolveStaleFetch({ ...trackB, url: 'https://aac.saavncdn.com/b-refreshed.mp4' });
            await sleep(40);
            assert.equal(env.audio.src, trackC.url, 'Stale API fetch must not overwrite Track C src');
            assert.equal(env.state.currentTrack.id, 'track-C');
            assert.equal(nextCalls, 0);

            // Case 3: Switch tracks while recovery awaits loadedmetadata
            env.audio._currentTime = 60;
            env.audio.error = { code: 2 };
            env.audio.dispatchEvent('error');
            await sleep(25); // now awaiting loadedmetadata for Track C

            await env.player.playDirect(trackD);
            env.audio.emitLoadedMetadata();
            await sleep(40);
            assert.equal(env.audio.src, trackD.url, 'Stale loadedmetadata recovery must not overwrite Track D src');
            assert.equal(env.audio.currentTime, 0, 'Stale loadedmetadata recovery must not seek Track D');
            assert.equal(nextCalls, 0);
        } finally {
            env.cleanup();
        }
    });

    test('Media abort errors (code 1 or 0) are ignored and playing event cancels stall monitoring', async () => {
        const env = createRecoverySandbox();
        const track = { id: 't-abort', name: 'Abort Track', artist: 'A', url: 'https://aac.saavncdn.com/abort.mp4', duration: 200 };

        try {
            await env.player.playDirect(track);
            env.audio.dispatchEvent('playing');
            env.playCalls.length = 0;

            // Code 1 (MEDIA_ERR_ABORTED) ignored
            env.audio.error = { code: 1 };
            env.audio.dispatchEvent('error');
            assert.equal(env.recovery.state, 'idle');

            // Code 0 ignored
            env.audio.error = { code: 0 };
            env.audio.dispatchEvent('error');
            assert.equal(env.recovery.state, 'idle');

            // playing cancels monitoring_stall and resets retry count
            env.state._audioRetryCount = 2;
            env.audio.dispatchEvent('waiting');
            assert.equal(env.recovery.state, 'monitoring_stall');
            env.audio.dispatchEvent('playing');
            assert.equal(env.recovery.state, 'idle');
            assert.equal(env.state._audioRetryCount, 0);

            await sleep(90);
            assert.equal(env.playCalls.length, 0);
        } finally {
            env.cleanup();
        }
    });
});
