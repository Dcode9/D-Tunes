const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createTestEnvironment } = require('./testHarness');
const { validateAutoplayBody } = require('../lib/apiSecurity');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const playerSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');

function makeTrack(id, overrides = {}) {
    return {
        id: String(id),
        saavn_id: String(id),
        name: `Track ${id}`,
        title: `Track ${id}`,
        artist: `Artist ${id}`,
        img: `https://c.saavncdn.com/000/${id}.jpg`,
        url: `https://aac.saavncdn.com/${id}.mp4`,
        duration: 195,
        ...overrides,
    };
}

function createFullAutoplaySandbox(options = {}) {
    const env = createTestEnvironment();
    const origGetEl = env.document.getElementById.bind(env.document);
    env.document.getElementById = (id) => {
        const el = origGetEl(id);
        if (el && typeof el.getBoundingClientRect !== 'function') {
            el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 360, height: 80, bottom: 80, right: 360 });
        }
        return el;
    };
    const preloadAudioCalls = [];

    class FakeAudio {
        constructor() {
            this.src = '';
            this.crossOrigin = '';
            this.preload = '';
            this.attrs = {};
        }
        setAttribute(k, v) { this.attrs[k] = v; }
        load() { preloadAudioCalls.push(this.src); }
    }

    const audioEl = env.document.getElementById('audio-el');
    audioEl.paused = false;
    audioEl.currentTime = 12;
    audioEl.duration = 200;
    audioEl.playbackRate = 1;
    audioEl.play = async () => { audioEl.paused = false; };
    audioEl.pause = () => { audioEl.paused = true; audioEl._pausedCalls = (audioEl._pausedCalls || 0) + 1; };
    audioEl.load = () => {};
    audioEl.removeAttribute = () => {};

    const store = new Map();
    let seq = 1;
    const songStore = {
        songs: store,
        add: (s) => { const id = `st_${seq++}`; store.set(id, s); return id; },
        get: (id) => store.get(id),
        getByTrackId: (tid) => {
            for (const s of store.values()) {
                if (String(s.id) === String(tid)) return s;
            }
            return null;
        },
        clear: () => store.clear(),
    };

    const state = {
        queue: [],
        userQueue: [],
        autoplayQueue: [],
        idx: -1,
        playing: false,
        loading: false,
        loaded: false,
        shuffle: false,
        repeat: 0,
        shuffledOrder: [],
        shufflePointer: 0,
        currentTrack: null,
        likedIds: [],
        dislikedSongs: [],
        libraryIds: [],
        playHistory: [],
        playlists: {},
        playlistStyles: {},
        quality: 'high',
        reduceMotion: false,
        autoplayEnabled: true,
        nextTrackPreloadId: null,
        fullscreenMode: false,
        activeQueueTab: 'upnext',
        ...options.state,
    };

    const utils = {
        escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        escapeJs: (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"),
        formatTime: (s) => `${Math.floor((s || 0) / 60)}:${String(Math.floor((s || 0) % 60)).padStart(2, '0')}`,
        areDuplicateTracks: (a, b) => {
            if (!a || !b) return false;
            const idA = String(a.id || a.saavn_id || '');
            const idB = String(b.id || b.saavn_id || '');
            if (idA && idB && idA === idB) return true;
            const tA = String(a.name || a.title || '').trim().toLowerCase();
            const tB = String(b.name || b.title || '').trim().toLowerCase();
            return Boolean(tA && tB && tA === tB);
        },
        deduplicateSongs: (list) => {
            const seen = new Set();
            return (list || []).filter((s) => {
                const key = String(s?.id || s?.saavn_id || s?.name || '');
                if (!key || seen.has(key)) return false;
                seen.add(key);
                return true;
            });
        },
        applyCanonicalArtwork: (s) => s,
        mergeTrackPreservingArtwork: (a, b) => ({ ...a, ...b }),
        getRelativeDateLabel: () => 'Today',
    };

    const safeStorage = {
        get: (k, def = null) => {
            const v = env.localStorage.getItem(k);
            return v === null || v === undefined ? def : v;
        },
        set: (k, v) => env.localStorage.setItem(k, String(v)),
        getJSON: (k, def = null) => {
            try {
                const v = env.localStorage.getItem(k);
                return v ? JSON.parse(v) : def;
            } catch (_) {
                return def;
            }
        },
    };

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        navigator: options.navigator || { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', onLine: true, maxTouchPoints: 0 },
        localStorage: env.localStorage,
        sessionStorage: env.localStorage,
        Audio: FakeAudio,
        console,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        FALLBACK_ART: '/DTunes.svg',
        sanitizeImageUrl: (u) => u || '/DTunes.svg',
        extractDominantColor: async () => null,
        state,
        safeStorage,
        utils,
        songStore,
        persist: { save: () => {} },
        cloudLibrary: { flushPlaybackState: () => {}, setLibrary: () => {} },
        recommendationEvents: { record: () => {}, maybeRecordSkip: () => {}, contextForTrack: () => ({ source: 'queue' }) },
        updateMarquees: () => {},
        setupShelfNavButtons: () => {},
        applyEqualizer: () => {},
        setupAudioContext: () => {},
        isAudioContextInitialized: true,
        audioContext: null,
        jiosaavnAPI: options.jiosaavnAPI || {
            isStreamingUrl: (u) => typeof u === 'string' && u.startsWith('http'),
            getSong: async (id) => ({ id, url: `https://aac.saavncdn.com/${id}.mp4` }),
            searchSongs: async () => [],
        },
        offlineStore: options.offlineStore || {
            isDownloaded: () => false,
            getPlayUrl: async () => null,
        },
        deviceMode: { isMobileUI: () => false },
        homeView: options.homeView || {},
        stagedPlaylistSongs: [],
    });

    env.window.state = state;
    env.window.songStore = songStore;
    env.window.jiosaavnAPI = context.jiosaavnAPI;
    env.window.offlineStore = context.offlineStore;
    env.window.addEventListener = () => {};
    env.window.matchMedia = () => ({ matches: false });
    env.document.querySelectorAll = (sel) => {
        if (sel === '[data-autoplay-toggle]') {
            return [
                env.document.getElementById('queue-autoplay-toggle'),
                env.document.getElementById('fs-queue-autoplay-toggle'),
            ].filter(Boolean);
        }
        return [];
    };

    vm.runInContext(uiSource, context);
    vm.runInContext('this.ui = ui; window.ui = ui;', context);
    vm.runInContext(playerSource, context);
    vm.runInContext('this.player = player; this.primeNextTrack = primeNextTrack; window.player = player;', context);

    if (options.wireAiHub) {
        env.window.ai = options.windowAi || {};
        vm.runInContext(aiHubSource, context);
    }

    return {
        env,
        context,
        state,
        audioEl,
        preloadAudioCalls,
        ui: context.ui,
        player: context.player,
        homeView: context.homeView,
        primeNextTrack: context.primeNextTrack,
    };
}

test('Settings HTML exposes accessible Autoplay switch and state.js persists/resets autoplayEnabled', () => {
    assert.match(indexHtml, /id="setting-autoplay"[^>]*role="switch"/);
    assert.match(indexHtml, /onclick="ui\.updateSettings\('autoplayEnabled', !state\.autoplayEnabled\)"/);
    assert.match(stateSource, /autoplayEnabled:\s*safeStorage\.get\('autoplayEnabled', 'true'\) !== 'false'/);
    assert.match(stateSource, /autoplayQueue:\s*\[\]/);
    assert.match(stateSource, /'autoplayEnabled'/);
    assert.equal(searchSource.includes('autoplayNextIntelligentTracks'), false, 'search.js duplicate must be removed');
});

test('Settings and Queue drawer Autoplay toggles stay synced, persist, and clearing autoplayQueue leaves queue/userQueue intact', () => {
    const t1 = makeTrack('t1');
    const t2 = makeTrack('t2');
    const u1 = makeTrack('u1');
    const a1 = makeTrack('a1');
    const a2 = makeTrack('a2');

    const sb = createFullAutoplaySandbox({
        state: {
            currentTrack: t1,
            queue: [t1, t2],
            userQueue: [u1],
            autoplayQueue: [a1, a2],
            idx: 0,
            autoplayEnabled: true,
        },
    });

    sb.ui.renderQueue();
    const listHtmlOn = sb.env.document.getElementById('queue-list').innerHTML;
    assert.match(listHtmlOn, /Next from Autoplay/);
    assert.match(listHtmlOn, /From Daily Mixes &amp; similar/);
    assert.match(listHtmlOn, /id="queue-autoplay-toggle"/);
    assert.match(listHtmlOn, /aria-checked="true"/);
    assert.match(listHtmlOn, /Track a1/);
    assert.match(listHtmlOn, /promoteAutoplayTrackToQueue\(0\)/);
    assert.match(listHtmlOn, /removeFromQueue\('autoplay', 0\)/);

    // Unpromoted autoplayQueue tracks remain isolated from state.queue and state.userQueue
    assert.deepEqual(Array.from(sb.state.queue.map(t => t.id)), ['t1', 't2']);
    assert.deepEqual(Array.from(sb.state.userQueue.map(t => t.id)), ['u1']);
    if (typeof sb.ui.getActiveQueueTracks === 'function') {
        const activeForSave = sb.ui.getActiveQueueTracks();
        assert.deepEqual(Array.from(activeForSave.map(t => t.id)), ['t1', 'u1', 't2']);
    }

    // Turn Autoplay OFF via ui.updateSettings
    sb.ui.updateSettings('autoplayEnabled', false);
    assert.equal(sb.state.autoplayEnabled, false);
    assert.equal(sb.env.localStorage.getItem('autoplayEnabled'), 'false');
    assert.deepEqual(Array.from(sb.state.autoplayQueue), [], 'Turning Autoplay off must clear autoplayQueue immediately');
    assert.deepEqual(Array.from(sb.state.queue.map(t => t.id)), ['t1', 't2'], 'state.queue must remain untouched');
    assert.deepEqual(Array.from(sb.state.userQueue.map(t => t.id)), ['u1'], 'state.userQueue must remain untouched');
    assert.equal(sb.env.document.getElementById('setting-autoplay').getAttribute('aria-checked'), 'false');
    assert.equal(sb.env.document.getElementById('queue-autoplay-toggle').getAttribute('aria-checked'), 'false');

    // Turn Autoplay back ON
    sb.ui.updateSettings('autoplayEnabled', true);
    assert.equal(sb.state.autoplayEnabled, true);
    assert.equal(sb.env.localStorage.getItem('autoplayEnabled'), 'true');
    assert.equal(sb.env.document.getElementById('setting-autoplay').getAttribute('aria-checked'), 'true');
    assert.equal(sb.env.document.getElementById('queue-autoplay-toggle').getAttribute('aria-checked'), 'true');
});

test('Per-track promoteAutoplayTrackToQueue and removeFromQueue(autoplay) manage preview buffer cleanly', () => {
    const t1 = makeTrack('t1');
    const a1 = makeTrack('a1');
    const a2 = makeTrack('a2');

    const sb = createFullAutoplaySandbox({
        state: {
            currentTrack: t1,
            queue: [t1],
            userQueue: [],
            autoplayQueue: [a1, a2],
            idx: 0,
            autoplayEnabled: true,
        },
    });

    const promoted = sb.player.promoteAutoplayTrackToQueue(0);
    assert.equal(promoted, true);
    assert.deepEqual(Array.from(sb.state.userQueue.map(t => t.id)), ['a1']);
    assert.deepEqual(Array.from(sb.state.autoplayQueue.map(t => t.id)), ['a2']);

    sb.player.removeFromQueue('autoplay', 0);
    assert.deepEqual(Array.from(sb.state.autoplayQueue), []);
});

test('Unified autoplay reads cached Daily Mixes, sends string currentQueueIds passing apiSecurity, and deduplicates fully', async () => {
    const q1 = makeTrack('q1');
    const q2 = makeTrack('q2');
    const u1 = makeTrack('u1');
    const hist1 = makeTrack('h1');
    const disliked1 = makeTrack('d1');
    const dm1 = makeTrack('dm1');
    const dmDup = makeTrack('q2'); // already in queue
    const dmDisliked = makeTrack('d1'); // disliked
    const srv1 = makeTrack('srv1');
    const srvHist = makeTrack('h1'); // in playHistory

    let capturedPayload = null;
    const sb = createFullAutoplaySandbox({
        wireAiHub: true,
        state: {
            currentTrack: q2,
            queue: [q1, q2],
            userQueue: [u1],
            autoplayQueue: [],
            playHistory: [hist1],
            dislikedSongs: [disliked1],
            idx: 1,
            autoplayEnabled: true,
        },
        windowAi: {
            fetchServerAutoplay: async (payload) => {
                capturedPayload = payload;
                return [srv1, srvHist];
            },
        },
    });

    sb.env.localStorage.setItem('dtunes_daily_mixes_cache_v1', JSON.stringify({
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        language: 'hindi',
        playlists: [
            { title: 'Daily Mix 1', songs: [dm1, dmDup, dmDisliked] },
        ],
    }));

    const ok = await sb.homeView.autoplayNextIntelligentTracks({ prefetch: true });
    assert.equal(ok, true);
    assert.ok(capturedPayload, 'fetchServerAutoplay must be called');
    assert.equal(capturedPayload.currentQueueIds.every((id) => typeof id === 'string'), true, 'currentQueueIds must contain only strings');
    assert.deepEqual(Array.from(capturedPayload.currentQueueIds).sort(), ['q1', 'q2', 'u1']);

    // Verify backend lib/apiSecurity.js preserves all currentQueueIds
    const validated = validateAutoplayBody(capturedPayload);
    assert.equal(validated.ok, true);
    assert.deepEqual(validated.value.currentQueueIds.sort(), ['q1', 'q2', 'u1']);

    // Daily Mix track + server track blended without duplicates, disliked, or history tracks
    assert.deepEqual(Array.from(sb.state.autoplayQueue.map(t => t.id)), ['dm1', 'srv1']);
    assert.deepEqual(Array.from(sb.state.queue.map(t => t.id)), ['q1', 'q2'], 'Prefetch must not mutate state.queue');
});

test('Entering final queue track prefetches autoplayQueue and preloads first track; player.next(true) promotes or pauses per repeat/autoplay', async () => {
    const t1 = makeTrack('t1');
    const a1 = makeTrack('a1');
    const a2 = makeTrack('a2');

    let fetchCalls = 0;
    const sb = createFullAutoplaySandbox({
        wireAiHub: true,
        state: {
            currentTrack: null,
            queue: [t1],
            userQueue: [],
            autoplayQueue: [],
            idx: 0,
            repeat: 0,
            autoplayEnabled: true,
        },
        windowAi: {
            fetchServerAutoplay: async () => {
                fetchCalls++;
                return [a1, a2];
            },
        },
    });

    await sb.player.playDirect(t1);
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(fetchCalls, 1, 'Entering final track should trigger background prefetch once');
    assert.deepEqual(Array.from(sb.state.autoplayQueue.map(t => t.id)), ['a1', 'a2']);
    assert.equal(sb.state.nextTrackPreloadId, 'a1', 'First Autoplay track must be preloaded');
    assert.ok(sb.preloadAudioCalls.includes(a1.url), 'preloadAudio must load first Autoplay track URL');

    // MediaSession nexttrack calls player.next(true) -> must promote a1 instead of wrapping to index 0
    sb.player.next(true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sb.state.currentTrack.id, 'a1', 'player.next(true) with repeat=0 must promote autoplayQueue[0]');
    assert.deepEqual(Array.from(sb.state.autoplayQueue.map(t => t.id)), ['a2']);

    // Turn Autoplay off -> clears buffer and player.next(true) pauses cleanly without wrapping
    sb.ui.updateSettings('autoplayEnabled', false);
    assert.deepEqual(Array.from(sb.state.autoplayQueue), []);
    sb.player.next(true);
    assert.equal(sb.state.playing, false, 'player.next(true) with Autoplay off and repeat=0 must pause cleanly');
    assert.equal(sb.state.currentTrack.id, 'a1', 'Must not wrap to index 0 when repeat=0');

    // Repeat All (repeat === 1) -> player.next(true) wraps to index 0
    sb.state.repeat = 1;
    sb.player.next(true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sb.state.idx, 0);
    assert.equal(sb.state.currentTrack.id, 't1', 'player.next(true) must wrap to index 0 only when state.repeat === 1');
});

test('Repeat One (repeat === 2) skips Autoplay prefetch and pauses at queue end; offline mode skips network Autoplay calls', async () => {
    const t1 = makeTrack('t1');
    let networkCalls = 0;

    const sb = createFullAutoplaySandbox({
        wireAiHub: true,
        state: {
            currentTrack: t1,
            queue: [t1],
            userQueue: [],
            autoplayQueue: [],
            idx: 0,
            repeat: 2,
            autoplayEnabled: true,
        },
        windowAi: {
            fetchServerAutoplay: async () => {
                networkCalls++;
                return [makeTrack('net1')];
            },
        },
    });

    await sb.primeNextTrack();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(networkCalls, 0, 'Repeat One must not trigger Autoplay prefetch');

    sb.player.next(true);
    assert.equal(networkCalls, 0, 'Repeat One must not invoke Autoplay at queue end');
    assert.equal(sb.state.playing, false);

    // Offline mode with repeat=0 skips network calls and pauses cleanly
    const sbOffline = createFullAutoplaySandbox({
        wireAiHub: true,
        navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', onLine: false, maxTouchPoints: 0 },
        state: {
            currentTrack: t1,
            queue: [t1],
            userQueue: [],
            autoplayQueue: [],
            idx: 0,
            repeat: 0,
            autoplayEnabled: true,
        },
        windowAi: {
            fetchServerAutoplay: async () => {
                networkCalls++;
                return [makeTrack('net2')];
            },
        },
    });

    const offlineOk = await sbOffline.homeView.autoplayNextIntelligentTracks({ prefetch: true });
    assert.equal(offlineOk, false);
    assert.equal(networkCalls, 0, 'Offline mode must skip network Autoplay calls');
    sbOffline.player.next(true);
    assert.equal(sbOffline.state.playing, false, 'Offline mode pauses cleanly when no cached playable continuation exists');
});
