const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const utilsSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'utils.js'), 'utf8');
const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');
const playerSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');
const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'main.js'), 'utf8');
const desktopSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createHydrationSandbox(overrides = {}) {
    const env = createTestEnvironment();
    const audio = env.audio;
    // Simulate real HTMLAudioElement behavior before metadata loads
    audio.duration = NaN;
    audio.paused = true;
    audio.ended = false;
    audio.currentTime = 0;
    audio.setAttribute = (k, v) => { audio[k] = v; };
    audio.removeAttribute = (k) => { delete audio[k]; };
    env.document.elements.set('audio-el', audio);
    const makePreloadAudio = () => ({
        src: '',
        preload: '',
        crossOrigin: null,
        setAttribute() {},
        removeAttribute() {},
        load() {},
        addEventListener() {},
        removeEventListener() {},
    });
    env.window.Audio = function() { return makePreloadAudio(); };

    // Make MockElement #seek-bar behave like <input type="range" min="0" max="100">
    // so assigning value before updating max actually clamps (reproducing the browser bug!)
    const seekBar = env.document.getElementById('seek-bar');
    let _sbMax = 100;
    let _sbValue = 0;
    Object.defineProperty(seekBar, 'max', {
        get() { return _sbMax; },
        set(v) {
            const n = Number(v);
            _sbMax = Number.isFinite(n) ? n : 100;
        }
    });
    Object.defineProperty(seekBar, 'value', {
        get() { return _sbValue; },
        set(v) {
            const n = Number(v);
            const clamped = Number.isFinite(n) ? Math.max(0, Math.min(n, _sbMax)) : 0;
            _sbValue = clamped;
        }
    });

    const seekEdgeMarker = env.document.getElementById('seek-edge-marker');
    seekEdgeMarker.isConnected = true;
    seekEdgeMarker.style.left = '0%';
    const seekBarTrack = env.document.getElementById('seek-bar-track');
    const vizCanvas = env.document.getElementById('visualizer-canvas');

    const btnRepeat = env.document.getElementById('btn-repeat');
    const btnShuffle = env.document.getElementById('btn-shuffle');
    const viewHome = env.document.getElementById('view-home');
    viewHome.classList.add('hidden');

    const uiCalls = {
        updatePlayBtn: 0,
        updateRepeatBtn: 0,
        updateShuffleBtn: 0,
        enableControls: 0,
        updateMetadata: [],
        renderQueue: 0,
        renderHistory: 0,
    };

    const playheadCalls = [];

    const ui = {
        enableControls: () => { uiCalls.enableControls++; },
        updateMetadata: (track, opts) => { uiCalls.updateMetadata.push({ track, opts }); },
        setPlayerLoading: () => {},
        updatePlayBtn: () => { uiCalls.updatePlayBtn++; },
        updateRepeatBtn: () => {
            uiCalls.updateRepeatBtn++;
            if (sandbox.state.repeat === 0) {
                btnRepeat.classList.remove('active-state');
                btnRepeat.title = 'Repeat Off';
            } else if (sandbox.state.repeat === 1) {
                btnRepeat.classList.add('active-state');
                btnRepeat.title = 'Repeat All';
            } else {
                btnRepeat.classList.add('active-state');
                btnRepeat.title = 'Repeat One';
            }
            // PR #186 event-driven Repeat One: audio.loop always stays false so End-of-Track Sleep Timer fires first
            audio.loop = false;
        },
        updateShuffleBtn: () => {
            uiCalls.updateShuffleBtn++;
            if (sandbox.state.shuffle) {
                btnShuffle.classList.add('active-state');
                btnShuffle.title = 'Shuffle On';
            } else {
                btnShuffle.classList.remove('active-state');
                btnShuffle.title = 'Shuffle Off';
            }
        },
        renderQueue: () => { uiCalls.renderQueue++; },
        renderHistory: () => { uiCalls.renderHistory++; },
        renderPlaylists: () => {},
        renderLibraryLists: () => {},
        updateProfileUI: () => {},
        showToast: () => {},
        getCurrentView: () => 'home',
        setMobileNavActive: () => {},
        updateMobileSearchPosition: () => {},
    };

    const getSongCalls = [];
    const jiosaavnAPI = {
        isStreamingUrl: (url) => !!(url && (String(url).startsWith('http://') || String(url).startsWith('https://') || String(url).startsWith('/api/catalog/stream-proxy'))),
        getSong: overrides.getSong || (async (id) => {
            getSongCalls.push(id);
            return {
                id,
                name: 'Resolved Track',
                title: 'Resolved Track',
                artist: 'Resolved Artist',
                duration: 240,
                url: `https://cdn.example.com/${id}.mp4`,
                img: 'https://cdn.example.com/art.jpg',
            };
        }),
        searchSongs: async () => [],
    };

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        Promise,
        Math,
        Date,
        JSON,
        Array,
        Object,
        Number,
        String,
        Boolean,
        Set,
        Map,
        RegExp,
        Error,
        URL,
        URLSearchParams,
        AbortController,
        CustomEvent: class CustomEvent {
            constructor(type, init = {}) {
                this.type = type;
                this.detail = init.detail;
            }
        },
        encodeURIComponent,
        decodeURIComponent,
        parseInt,
        parseFloat,
        isNaN,
        isFinite,
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        sessionStorage: env.sessionStorage,
        navigator: env.navigator,
        fetch: env.fetch,
        Audio: env.window.Audio,
        AudioContext: env.window.AudioContext,
        webkitAudioContext: env.window.webkitAudioContext,
        audio,
        FALLBACK_ART: 'https://example.com/fallback.jpg',
        currentProgress: 0,
        lastClipProgress: 0,
        vizCanvas,
        vizSeekTrack: seekBarTrack,
        ui,
        jiosaavnAPI,
        homeView: { renderRecentlyPlayed: () => {} },
        viz: { start: () => {}, stop: () => {}, drawStatic: () => {} },
        lyricsManager: { fetchLyricsForTrack: () => {}, syncTime: () => {} },
        recommendationEvents: { maybeRecordSkip: () => {}, record: () => {}, contextForTrack: () => ({}) },
        recordStreamHealth: () => {},
        applyEqualizer: () => {},
        setupAudioContext: () => {},
        isAudioContextInitialized: true,
        audioContext: { state: 'running', resume: async () => {} },
        primeNextTrack: () => {},
        isOfflineBlockedTrack: () => false,
        notifyOfflineBlockedTrack: () => {},
        finalizeActiveStall: () => {},
        paintPlayhead: (progress) => {
            playheadCalls.push(progress);
            const p = Math.max(0, Math.min(1, progress));
            sandbox.currentProgress = p;
            seekEdgeMarker.style.left = (p * 100) + '%';
            seekBarTrack.style.clipPath = `inset(0 0 0 ${p * 100}%)`;
            vizCanvas.style.clipPath = `inset(0 ${(1 - p) * 100}% 0 0)`;
        },
    };
    sandbox.window.ui = ui;
    sandbox.window.jiosaavnAPI = jiosaavnAPI;
    sandbox.window.dverse = overrides.dverse || null;
    if (overrides.offlineStore) {
        sandbox.offlineStore = overrides.offlineStore;
        sandbox.window.offlineStore = overrides.offlineStore;
    }
    if (overrides.electronAPI) {
        sandbox.window.electronAPI = overrides.electronAPI;
    }
    sandbox.navigator.onLine = overrides.onLine !== undefined ? overrides.onLine : true;

    vm.createContext(sandbox);
    vm.runInContext(utilsSource, sandbox, { filename: 'utils.js' });
    vm.runInContext(stateSource, sandbox, { filename: 'state.js' });
    vm.runInContext(playerSource, sandbox, { filename: 'player.js' });
    // Expose lexically-scoped consts onto sandbox for assertions
    vm.runInContext('this.state = state; this.persist = persist; this.player = player; this.cloudLibrary = cloudLibrary;', sandbox);
    sandbox.window.state = sandbox.state;
    sandbox.window.player = sandbox.player;

    if (overrides.loadDesktop) {
        vm.runInContext(desktopSource, sandbox, { filename: 'desktop.js' });
    }

    return {
        sandbox,
        env,
        audio,
        seekBar,
        seekEdgeMarker,
        btnRepeat,
        btnShuffle,
        uiCalls,
        playheadCalls,
        getSongCalls,
    };
}

test('index.html defines explicit min="0" max="100" on #seek-bar', () => {
    const match = indexHtml.match(/<input[^>]*id="seek-bar"[^>]*>/);
    assert.ok(match, '#seek-bar input must exist in index.html');
    assert.match(match[0], /\bmin="0"/, '#seek-bar must declare min="0"');
    assert.match(match[0], /\bmax="100"/, '#seek-bar must declare max="100"');
});

test('reload with playing=true hydrates paused-ready and resumes on single togglePlay click', async () => {
    const { sandbox, audio, uiCalls, btnRepeat, btnShuffle } = createHydrationSandbox();
    const track = {
        id: 'track-1',
        name: 'Midnight Drive',
        artist: 'Test Artist',
        duration: 240,
        url: 'https://cdn.example.com/track-1.mp4',
    };

    sandbox.persist.apply({
        track,
        q: [track],
        idx: 0,
        time: 85,
        playing: true,
        isPlaying: true,
        repeatMode: 2,
        shuffle: true,
    });

    assert.equal(sandbox.state.loaded, true);
    assert.equal(sandbox.state.playing, false, 'state.playing must stay false while audio is paused');
    assert.equal(audio.paused, true);
    assert.equal(audio.loop, false, 'ui.updateRepeatBtn must keep audio.loop false for event-driven Repeat One');
    assert.equal(btnRepeat.classList.contains('active-state'), true);
    assert.equal(btnShuffle.classList.contains('active-state'), true);
    assert.ok(uiCalls.updatePlayBtn >= 1);
    assert.ok(uiCalls.updateRepeatBtn >= 1);
    assert.ok(uiCalls.updateShuffleBtn >= 1);

    // Simulate metadata load
    audio.duration = 240;
    audio.dispatchEvent('loadedmetadata');
    assert.equal(audio.currentTime, 85);

    // Single Play click must start playback (not pause!)
    let playCalls = 0;
    let pauseCalls = 0;
    const origPlay = audio.play.bind(audio);
    const origPause = audio.pause.bind(audio);
    audio.play = () => { playCalls++; return origPlay(); };
    audio.pause = () => { pauseCalls++; return origPause(); };

    sandbox.player.togglePlay();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(playCalls, 1, 'First togglePlay click after reload must call audio.play()');
    assert.equal(pauseCalls, 0, 'First togglePlay click after reload must NOT call audio.pause()');
    assert.equal(sandbox.state.playing, true);
    assert.equal(audio.currentTime, 85, 'Resuming must preserve saved timestamp');
});

test('togglePlay never calls requestPause when audio is paused even if state.playing was forced true', async () => {
    const { sandbox, audio } = createHydrationSandbox();
    sandbox.state.loaded = true;
    sandbox.state.playing = true;
    sandbox.state.currentTrack = { id: 't1', name: 'Song', url: 'https://cdn.example.com/t1.mp4', duration: 200 };
    audio.src = 'https://cdn.example.com/t1.mp4';
    audio.duration = 200;
    audio.paused = true;
    audio.ended = false;

    let playCalls = 0;
    let pauseCalls = 0;
    const origPlay = audio.play.bind(audio);
    const origPause = audio.pause.bind(audio);
    audio.play = () => { playCalls++; return origPlay(); };
    audio.pause = () => { pauseCalls++; return origPause(); };

    sandbox.player.togglePlay();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(playCalls, 1);
    assert.equal(pauseCalls, 0);
});

test('seekbar hydration supports positions past 100s, clamps past-end timestamps, and paints playhead', () => {
    const { sandbox, env, audio, seekBar, seekEdgeMarker, playheadCalls } = createHydrationSandbox();
    const track = {
        id: 'long-track',
        name: 'Long Song',
        artist: 'Artist',
        duration: 240,
        url: 'https://cdn.example.com/long.mp4',
    };

    // Position past default range max of 100
    sandbox.persist.apply({
        track,
        q: [track],
        idx: 0,
        time: 165,
        playing: false,
    });

    assert.equal(seekBar.max, 240, 'seekBar.max must be set before value');
    assert.equal(seekBar.value, 165, 'seekBar.value must not be clamped to 100');
    assert.equal(sandbox.state.pendingResumeTime, 165);
    assert.equal(env.document.getElementById('seek-current-time').textContent, '2:45');
    assert.equal(env.document.getElementById('seek-duration-time').textContent, '4:00');
    assert.ok(playheadCalls.length >= 1, 'paintPlayhead must be called during hydration');
    assert.equal(seekEdgeMarker.style.left, `${(165 / 240) * 100}%`);

    // On loadedmetadata, audio.duration refines seekbar and sets audio.currentTime
    audio.duration = 250;
    audio.dispatchEvent('loadedmetadata');
    assert.equal(seekBar.max, 250);
    assert.equal(seekBar.value, 165);
    assert.equal(audio.currentTime, 165);
    assert.equal(seekEdgeMarker.style.left, `${(165 / 250) * 100}%`);

    // Stale timeSec past duration must be clamped to duration
    audio.duration = NaN;
    sandbox.persist.apply({
        track,
        q: [track],
        idx: 0,
        time: 999,
        playing: false,
    });
    assert.equal(seekBar.value, 240, 'timeSec past track duration must clamp to duration');
    assert.equal(sandbox.state.pendingResumeTime, 240);
});

test('URL-less track hydrates via jiosaavnAPI.getSong and preserves resume position on Play', async () => {
    const fetchGate = deferred();
    const fetchedIds = [];
    const { sandbox, audio, seekBar } = createHydrationSandbox({
        getSong: async (id) => {
            fetchedIds.push(id);
            return fetchGate.promise;
        },
    });

    const track = {
        id: 'jiosaavn://song42',
        name: 'Cloud Track',
        artist: 'Artist',
        duration: 260,
        // No url property!
    };

    sandbox.persist.apply({
        track,
        q: [track],
        idx: 0,
        time: 142,
        playing: true,
    });

    assert.deepEqual(fetchedIds, ['song42'], 'persist.apply must call jiosaavnAPI.getSong with stripped raw ID');
    assert.equal(sandbox.state.pendingResumeTime, 142);
    assert.equal(seekBar.max, 260);
    assert.equal(seekBar.value, 142);

    // User clicks Play BEFORE background getSong finishes -> requestPlay delegates to playDirect({ startTime: 142 })
    sandbox.player.togglePlay();

    // Now resolve getSong (both hydration and playDirect await it)
    fetchGate.resolve({
        id: 'song42',
        name: 'Cloud Track',
        artist: 'Artist',
        duration: 260,
        url: 'https://cdn.example.com/song42.mp4',
    });

    await new Promise((r) => setTimeout(r, 20));
    audio.duration = 260;
    audio.dispatchEvent('loadedmetadata');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(audio.src, 'https://cdn.example.com/song42.mp4');
    assert.equal(audio.currentTime, 142, 'playDirect must resume at clamped startTime instead of resetting to 0');
    assert.equal(sandbox.state.playing, true);
    assert.equal(sandbox.state.pendingResumeTime, null, 'pendingResumeTime must be cleared after resume');
});

test('stale async jiosaavnAPI.getSong hydration result is discarded if user switches tracks', async () => {
    const staleFetch = deferred();
    const { sandbox, audio } = createHydrationSandbox({
        getSong: async (id) => {
            if (id === 'old-track') return staleFetch.promise;
            return {
                id,
                name: 'New Track',
                artist: 'New Artist',
                duration: 200,
                url: 'https://cdn.example.com/new-track.mp4',
            };
        },
    });

    sandbox.persist.apply({
        track: { id: 'old-track', name: 'Old Track', artist: 'Old', duration: 210 },
        q: [{ id: 'old-track', name: 'Old Track', duration: 210 }],
        idx: 0,
        time: 90,
    });

    // User immediately selects a different track before old-track hydration completes
    const newTrack = { id: 'new-track', name: 'New Track', artist: 'New Artist', duration: 200, url: 'https://cdn.example.com/new-track.mp4' };
    await sandbox.player.playDirect(newTrack);
    assert.equal(audio.src, 'https://cdn.example.com/new-track.mp4');
    assert.equal(sandbox.state.currentTrack.id, 'new-track');

    // Now the stale getSong resolves
    staleFetch.resolve({
        id: 'old-track',
        name: 'Old Track',
        duration: 210,
        url: 'https://cdn.example.com/old-track.mp4',
    });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(audio.src, 'https://cdn.example.com/new-track.mp4', 'Stale hydration must not overwrite active audio.src');
    assert.equal(sandbox.state.currentTrack.id, 'new-track', 'Stale hydration must not overwrite active track');
});

test('shuffle order and pointer persist across snapshot/save/apply and reject invalid/legacy payloads', () => {
    const { sandbox, env } = createHydrationSandbox();
    const queue = [
        { id: 's0', name: 'Song 0', duration: 180, url: 'https://cdn.example.com/s0.mp4' },
        { id: 's1', name: 'Song 1', duration: 190, url: 'https://cdn.example.com/s1.mp4' },
        { id: 's2', name: 'Song 2', duration: 200, url: 'https://cdn.example.com/s2.mp4' },
        { id: 's3', name: 'Song 3', duration: 210, url: 'https://cdn.example.com/s3.mp4' },
    ];

    sandbox.state.queue = queue;
    sandbox.state.idx = 2;
    sandbox.state.currentTrack = queue[2];
    sandbox.state.shuffle = true;
    sandbox.state.shuffledOrder = [2, 0, 3, 1];
    sandbox.state.shufflePointer = 1;

    const saved = sandbox.persist.save();
    assert.deepEqual(Array.from(saved.shuffledOrder), [2, 0, 3, 1]);
    assert.equal(saved.shufflePointer, 1);

    // Changing shuffle order must bypass playbackSig cache and save updated order
    sandbox.state.shuffledOrder = [2, 3, 1, 0];
    sandbox.state.shufflePointer = 2;
    const saved2 = sandbox.persist.save();
    assert.deepEqual(Array.from(saved2.shuffledOrder), [2, 3, 1, 0]);
    assert.equal(saved2.shufflePointer, 2);

    // Restore valid shuffle order in a fresh sandbox
    const fresh = createHydrationSandbox();
    const persistedJson = JSON.parse(env.localStorage.getItem('playbackState'));
    fresh.sandbox.persist.apply(persistedJson);
    assert.deepEqual(Array.from(fresh.sandbox.state.shuffledOrder), [2, 3, 1, 0]);
    assert.equal(fresh.sandbox.state.shufflePointer, 2);

    // Invalid shuffle order (duplicate index) falls back to empty array for regeneration
    fresh.sandbox.persist.apply({ ...persistedJson, shuffledOrder: [0, 0, 1, 2], shufflePointer: 1 });
    assert.deepEqual(Array.from(fresh.sandbox.state.shuffledOrder), []);
    assert.equal(fresh.sandbox.state.shufflePointer, 0);

    // Legacy / Android payload without shuffledOrder falls back cleanly
    const legacyPayload = { ...persistedJson };
    delete legacyPayload.shuffledOrder;
    delete legacyPayload.shufflePointer;
    fresh.sandbox.persist.apply(legacyPayload);
    assert.deepEqual(Array.from(fresh.sandbox.state.shuffledOrder), []);
    assert.equal(fresh.sandbox.state.shufflePointer, 0);
});

test('cloud sync refreshRemoteSlices syncs repeat, shuffle, play buttons, and keeps audio.loop false', async () => {
    const remoteState = {
        track: { id: 'cloud-1', name: 'Cloud Song', artist: 'Cloud Artist', duration: 220, url: 'https://cdn.example.com/c1.mp4' },
        queue: [{ id: 'cloud-1', name: 'Cloud Song', artist: 'Cloud Artist', duration: 220, url: 'https://cdn.example.com/c1.mp4' }],
        index: 0,
        positionMs: 130000,
        isPlaying: true,
        repeatMode: 2,
        shuffleEnabled: true,
        updatedAt: '2026-12-16T12:00:00.000Z',
    };

    const { sandbox, audio, seekBar, btnRepeat, btnShuffle, uiCalls } = createHydrationSandbox({
        dverse: {
            isConfigured: true,
            dtunes: {
                getPlaybackState: async () => remoteState,
            },
        },
    });
    sandbox.cloudLibrary.session = { user: { id: 'user-1' } };

    await sandbox.cloudLibrary.refreshRemoteSlices(new Set(['dtunes_playback_state']));

    assert.equal(sandbox.state.currentTrack.id, 'cloud-1');
    assert.equal(sandbox.state.playing, false, 'Cloud sync must not set playing=true while audio is paused');
    assert.equal(sandbox.state.repeat, 2);
    assert.equal(sandbox.state.shuffle, true);
    assert.equal(audio.loop, false);
    assert.equal(btnRepeat.classList.contains('active-state'), true);
    assert.equal(btnShuffle.classList.contains('active-state'), true);
    assert.equal(seekBar.max, 220);
    assert.equal(seekBar.value, 130);
    assert.ok(uiCalls.updatePlayBtn >= 1);
    assert.ok(uiCalls.updateRepeatBtn >= 1);
    assert.ok(uiCalls.updateShuffleBtn >= 1);
});

test('desktop.js skips patchPlayback on Web and preserves resume time for hydrated non-HTTP tracks', async () => {
    const downloaded = new Map([
        ['web-offline-1', 'blob:https://dtunes.local/web-offline-1'],
    ]);
    const offlineStore = {
        isDownloaded: (id) => downloaded.has(String(id)),
        getPlayUrl: async (id) => downloaded.get(String(id)) || null,
    };

    const { sandbox, audio, seekBar } = createHydrationSandbox({
        loadDesktop: true,
        offlineStore,
    });

    assert.equal(Boolean(sandbox.player.__dtunesOfflinePatched), false, 'Web mode must not wrap window.player.playDirect');
    assert.equal(Boolean(sandbox.window.jiosaavnAPI.__dtunesOfflinePatched), false, 'Web mode must not wrap jiosaavnAPI.isStreamingUrl');

    // 1. URL-less cloud track resumes at saved timestamp
    const cloudTrack = {
        id: 'web-cloud-1',
        name: 'Web Cloud Track',
        artist: 'Artist',
        duration: 240,
    };
    sandbox.persist.apply({
        track: cloudTrack,
        q: [cloudTrack],
        idx: 0,
        time: 90,
        playing: false,
    });
    assert.equal(sandbox.state.pendingResumeTime, 90);
    sandbox.player.togglePlay();
    await new Promise((r) => setTimeout(r, 20));
    audio.duration = 240;
    audio.dispatchEvent('loadedmetadata');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(audio.src, 'https://cdn.example.com/web-cloud-1.mp4');
    assert.equal(audio.currentTime, 90, 'Web cloud track must resume at 90s');
    assert.equal(seekBar.value, 90);
    assert.equal(sandbox.state.playing, true);
    assert.equal(sandbox.state.pendingResumeTime, null);

    // 2. IndexedDB offlineStore track resumes at saved timestamp
    audio.pause();
    audio.src = '';
    audio.duration = NaN;
    audio.currentTime = 0;
    const offlineTrack = {
        id: 'web-offline-1',
        name: 'Web Offline Track',
        artist: 'Artist',
        duration: 240,
    };
    sandbox.persist.apply({
        track: offlineTrack,
        q: [offlineTrack],
        idx: 0,
        time: 112,
        playing: false,
    });
    assert.equal(sandbox.state.pendingResumeTime, 112);
    sandbox.player.togglePlay();
    await new Promise((r) => setTimeout(r, 20));
    audio.duration = 240;
    audio.dispatchEvent('loadedmetadata');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(audio.src, 'blob:https://dtunes.local/web-offline-1');
    assert.equal(audio.currentTime, 112, 'Web offlineStore track must resume at 112s');
    assert.equal(sandbox.state.playing, true);
    assert.equal(sandbox.state.pendingResumeTime, null);
});

test('desktop.js forwards playDirect options across all three Electron Desktop wrapper branches', async () => {
    const idbDownloaded = new Map([
        ['idb-off-2', 'blob:https://dtunes.local/idb-off-2'],
    ]);
    const offlineStore = {
        isDownloaded: (id) => idbDownloaded.has(String(id)),
        getPlayUrl: async (id) => idbDownloaded.get(String(id)) || null,
    };
    const electronAPI = {
        isDesktopApp: true,
        checkNetwork: async () => true,
        listOfflineTracks: async () => [
            {
                id: 'desktop-off-1',
                title: 'Desktop Offline Track',
                artist: 'Offline Artist',
                img: 'https://cdn.example.com/desktop-art.jpg',
            },
        ],
    };

    const { sandbox, audio } = createHydrationSandbox({
        loadDesktop: true,
        offlineStore,
        electronAPI,
    });

    // Wait for boot() -> refreshOfflineList() to populate offlineIds and offlineMeta
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(sandbox.player.__dtunesOfflinePatched, true, 'Desktop mode must patch window.player.playDirect');
    assert.equal(sandbox.window.jiosaavnAPI.__dtunesOfflinePatched, true, 'Desktop mode must patch jiosaavnAPI.isStreamingUrl');

    // Branch 1: Electron offlineIds track (dtunes-media://)
    const desktopOfflineTrack = {
        id: 'desktop-off-1',
        name: 'Desktop Offline Track',
        artist: 'Offline Artist',
        duration: 240,
        url: 'dtunes-media://track/desktop-off-1',
    };
    sandbox.persist.apply({
        track: desktopOfflineTrack,
        q: [desktopOfflineTrack],
        idx: 0,
        time: 90,
        playing: false,
    });
    assert.equal(sandbox.state.pendingResumeTime, 90);
    sandbox.player.togglePlay();
    await new Promise((r) => setTimeout(r, 20));
    audio.duration = 240;
    audio.dispatchEvent('loadedmetadata');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(audio.src, 'dtunes-media://track/desktop-off-1');
    assert.equal(sandbox.state.currentTrack.isOffline, true, 'Desktop offlineIds branch must preserve isOffline=true');
    assert.equal(audio.currentTime, 90, 'Desktop offlineIds branch must forward { startTime: 90 }');
    assert.equal(sandbox.state.playing, true);
    assert.equal(sandbox.state.pendingResumeTime, null);

    // Branch 2: offlineStore.isDownloaded track
    audio.pause();
    audio.src = '';
    audio.duration = NaN;
    audio.currentTime = 0;
    const idbOfflineTrack = {
        id: 'idb-off-2',
        name: 'IDB Offline Track',
        artist: 'Artist',
        duration: 240,
    };
    sandbox.persist.apply({
        track: idbOfflineTrack,
        q: [idbOfflineTrack],
        idx: 0,
        time: 115,
        playing: false,
    });
    assert.equal(sandbox.state.pendingResumeTime, 115);
    sandbox.player.togglePlay();
    await new Promise((r) => setTimeout(r, 20));
    audio.duration = 240;
    audio.dispatchEvent('loadedmetadata');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(audio.src, 'blob:https://dtunes.local/idb-off-2');
    assert.equal(sandbox.state.currentTrack.isOffline, true, 'Desktop offlineStore branch must preserve isOffline=true');
    assert.equal(audio.currentTime, 115, 'Desktop offlineStore branch must forward { startTime: 115 }');
    assert.equal(sandbox.state.playing, true);
    assert.equal(sandbox.state.pendingResumeTime, null);

    // Branch 3: Default passthrough (online URL-less hydrated track)
    audio.pause();
    audio.src = '';
    audio.duration = NaN;
    audio.currentTime = 0;
    const passthroughTrack = {
        id: 'cloud-pass-3',
        name: 'Cloud Passthrough Track',
        artist: 'Artist',
        duration: 240,
    };
    sandbox.persist.apply({
        track: passthroughTrack,
        q: [passthroughTrack],
        idx: 0,
        time: 135,
        playing: false,
    });
    assert.equal(sandbox.state.pendingResumeTime, 135);
    sandbox.player.togglePlay();
    await new Promise((r) => setTimeout(r, 20));
    audio.duration = 240;
    audio.dispatchEvent('loadedmetadata');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(audio.src, 'https://cdn.example.com/cloud-pass-3.mp4');
    assert.equal(audio.currentTime, 135, 'Desktop passthrough branch must forward { startTime: 135 }');
    assert.equal(sandbox.state.playing, true);
    assert.equal(sandbox.state.pendingResumeTime, null);

    // Edge case: omitting options keeps default startTime=0 behavior
    audio.pause();
    audio.src = '';
    audio.duration = NaN;
    audio.currentTime = 42;
    await sandbox.player.playDirect(desktopOfflineTrack);
    audio.duration = 240;
    audio.dispatchEvent('loadedmetadata');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(audio.src, 'dtunes-media://track/desktop-off-1');
    assert.equal(sandbox.state.currentTrack.isOffline, true);
    assert.equal(audio.currentTime, 0, 'Omitting options must keep default startTime=0');
    assert.equal(sandbox.state.pendingResumeTime, null);
});
