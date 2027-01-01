const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createTimerSandbox() {
    const timeouts = [];
    return {
        timeouts,
        setTimeout: (fn, ms) => {
            const handle = { fn, ms, cleared: false };
            timeouts.push(handle);
            return handle;
        },
        clearTimeout: (handle) => {
            if (handle) handle.cleared = true;
        },
        setInterval: () => ({ cleared: false }),
        clearInterval: () => {}
    };
}

function loadOfflineMediaContext(options = {}) {
    const win = {
        navigator: {
            userAgent: options.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
            platform: options.platform || 'Win32',
            maxTouchPoints: options.maxTouchPoints || 0
        },
        electronAPI: options.electronAPI || undefined,
        isDTunesDesktop: Boolean(options.isDTunesDesktop),
        offlineStore: options.offlineStore || undefined,
        dtunesIsOfflineTrack: options.dtunesIsOfflineTrack || undefined,
        dtunesOfflineUrl: options.dtunesOfflineUrl || undefined,
        dtunesOfflineList: options.dtunesOfflineList || undefined,
        dtunesDeleteOffline: options.dtunesDeleteOffline || undefined
    };

    const context = vm.createContext({
        window: win,
        navigator: win.navigator,
        offlineStore: options.offlineStore || undefined,
        console,
        Map,
        Set,
        Date,
        JSON,
        Math,
        Number,
        String,
        Object,
        Array,
        Error,
        Promise,
        RegExp,
        Boolean,
        isNaN,
        parseInt
    });
    vm.runInContext(read('src/js/offline-media.js'), context, { filename: 'offline-media.js' });
    return { context, win, offlineMedia: win.offlineMedia };
}

test('offlineMedia facade: deduplicates providers by priority, removes across stores with one notification, and enforces platform gating', async () => {
    const idbListeners = new Set();
    const idbRemoved = [];
    const nativeRemoved = [];
    let idbHasS1 = true;
    let idbHasS2 = true;
    let nativeHasS1 = true;

    const fakeOfflineStore = {
        isIndexedDbDownloaded: (id) => (id === 's1' ? idbHasS1 : id === 's2' ? idbHasS2 : false),
        isDownloaded: (id) => (id === 's1' ? idbHasS1 : id === 's2' ? idbHasS2 : false),
        getPlayUrl: async (id) => (id === 's1' && idbHasS1 ? 'blob:idb/s1' : id === 's2' && idbHasS2 ? 'blob:idb/s2' : null),
        getPlayUrlSync: (id) => (id === 's1' && idbHasS1 ? 'blob:idb/s1' : id === 's2' && idbHasS2 ? 'blob:idb/s2' : null),
        listIndexedDb: async () => [
            ...(idbHasS1 ? [{ id: 's1', name: 'IDB Song 1', artist: 'A', size: 1000, downloadedAt: 100 }] : []),
            ...(idbHasS2 ? [{ id: 's2', name: 'IDB Song 2', artist: 'B', size: 2000, downloadedAt: 200 }] : [])
        ],
        usageIndexedDb: () => ({
            count: (idbHasS1 ? 1 : 0) + (idbHasS2 ? 1 : 0),
            bytes: (idbHasS1 ? 1000 : 0) + (idbHasS2 ? 2000 : 0),
            tracks: [
                ...(idbHasS1 ? [{ id: 's1', size: 1000 }] : []),
                ...(idbHasS2 ? [{ id: 's2', size: 2000 }] : [])
            ]
        }),
        remove: async (id, opts) => {
            idbRemoved.push(id);
            if (id === 's1') idbHasS1 = false;
            if (id === 's2') idbHasS2 = false;
            if (!opts?.silent) idbListeners.forEach((fn) => fn(fakeOfflineStore));
        },
        getProgress: () => null,
        formatProgress: () => '',
        formatBytes: (b) => `${b} B`,
        supported: () => true,
        onChange: (fn) => {
            idbListeners.add(fn);
            return () => idbListeners.delete(fn);
        }
    };

    const { offlineMedia } = loadOfflineMediaContext({
        electronAPI: { isDesktopApp: true },
        offlineStore: fakeOfflineStore
    });

    offlineMedia.registerProvider('electron-native', {
        priority: 100,
        allowFallback: true,
        isAvailable: (id) => id === 's1' && nativeHasS1,
        resolvePlayUrl: async (id) => (id === 's1' && nativeHasS1 ? 'dtunes-media://offline/s1' : null),
        resolvePlayUrlSync: (id) => (id === 's1' && nativeHasS1 ? 'dtunes-media://offline/s1' : null),
        listTracks: async () => (nativeHasS1 ? [{ id: 's1', name: 'Native Song 1', artist: 'A', size: 1500, downloadedAt: 300, url: 'dtunes-media://offline/s1' }] : []),
        getUsage: () => ({
            count: nativeHasS1 ? 1 : 0,
            bytes: nativeHasS1 ? 1500 : 0,
            tracks: nativeHasS1 ? [{ id: 's1', size: 1500 }] : []
        }),
        remove: async (id) => {
            nativeRemoved.push(id);
            if (id === 's1') nativeHasS1 = false;
        }
    });

    assert.equal(offlineMedia.isPlatformSupported(), true, 'Windows desktop must be supported');
    assert.equal(offlineMedia.isAvailable({ saavn_id: 's1' }), true);
    assert.equal(offlineMedia.isAvailable('s2'), true);
    assert.equal(offlineMedia.isAvailable('s3'), false);

    assert.equal(await offlineMedia.resolvePlayUrl('s1'), 'dtunes-media://offline/s1', 'higher-priority native provider wins');
    assert.equal(offlineMedia.resolvePlayUrlSync('s1'), 'dtunes-media://offline/s1');
    assert.equal(await offlineMedia.resolvePlayUrl('s2'), 'blob:idb/s2', 'falls through to IndexedDB provider');

    const tracks = await offlineMedia.listTracks();
    assert.equal(tracks.length, 2, 'duplicate s1 across providers must be deduplicated');
    assert.equal(tracks[0].id, 's1');
    assert.equal(tracks[0].name, 'Native Song 1', 'native metadata wins on collision');
    assert.equal(tracks[1].id, 's2');

    const usage = offlineMedia.getUsage();
    assert.equal(usage.count, 2, 'usage count must be deduplicated across providers');
    assert.equal(usage.bytes, 3500, 'usage bytes must reflect deduplicated winners (1500 + 2000)');

    let notifications = 0;
    offlineMedia.onChange(() => { notifications += 1; });
    await offlineMedia.remove('s1');
    assert.deepEqual(nativeRemoved, ['s1']);
    assert.deepEqual(idbRemoved, ['s1']);
    assert.equal(notifications, 1, 'remove across multiple providers must emit a single unified notification');
    assert.equal(offlineMedia.isAvailable('s1'), false);

    // Platform gating: iOS allowed, Android and desktop web browser disallowed
    const ios = loadOfflineMediaContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', platform: 'iPhone' });
    assert.equal(ios.offlineMedia.isPlatformSupported(), true, 'iOS must be supported');

    const desktopWeb = loadOfflineMediaContext({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', platform: 'Win32' });
    assert.equal(desktopWeb.offlineMedia.isPlatformSupported(), false, 'desktop web browser must not be supported');

    const android = loadOfflineMediaContext({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', platform: 'Linux armv8l' });
    assert.equal(android.offlineMedia.isPlatformSupported(), false, 'Android must not be supported');
});

function createPlayerTestHarness(options = {}) {
    const timers = createTimerSandbox();
    const audioListeners = new Map();
    const playedUrls = [];
    let pauseCount = 0;
    let loadCount = 0;
    let getSongCalls = 0;
    const toasts = [];

    const audioEl = {
        src: '',
        currentTime: 0,
        duration: 200,
        paused: true,
        volume: 1,
        muted: false,
        preload: 'auto',
        readyState: 2,
        error: null,
        crossOrigin: null,
        setAttribute: () => {},
        addEventListener: (type, fn) => {
            if (!audioListeners.has(type)) audioListeners.set(type, []);
            audioListeners.get(type).push(fn);
        },
        removeEventListener: (type, fn) => {
            const list = audioListeners.get(type) || [];
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        emit: (type, ev = {}) => {
            const list = [...(audioListeners.get(type) || [])];
            for (const fn of list) fn(ev);
        },
        play: () => {
            audioEl.paused = false;
            playedUrls.push(audioEl.src);
            return Promise.resolve();
        },
        pause: () => {
            audioEl.paused = true;
            pauseCount += 1;
        },
        load: () => { loadCount += 1; },
        removeAttribute: (attr) => { if (attr === 'src') audioEl.src = ''; }
    };

    const nextAudioEl = {
        src: '',
        preload: 'auto',
        crossOrigin: null,
        setAttribute: () => {},
        load: () => {},
        pause: () => {},
        removeAttribute: (attr) => { if (attr === 'src') nextAudioEl.src = ''; }
    };

    const nativeSet = new Set(options.nativeIds || []);
    const idbSet = new Set(options.idbIds || []);
    let isOffline = !!options.isOffline;

    const fakeOfflineMedia = {
        isAvailable: (trackOrId) => {
            const id = typeof trackOrId === 'object' && trackOrId ? String(trackOrId.saavn_id || trackOrId.id || trackOrId.songid || '') : String(trackOrId || '');
            return nativeSet.has(id) || idbSet.has(id);
        },
        resolvePlayUrl: async (trackOrId) => {
            const id = typeof trackOrId === 'object' && trackOrId ? String(trackOrId.saavn_id || trackOrId.id || trackOrId.songid || '') : String(trackOrId || '');
            if (nativeSet.has(id)) return `dtunes-media://offline/${encodeURIComponent(id)}`;
            if (idbSet.has(id)) return `blob:idb/${id}`;
            return null;
        },
        resolvePlayUrlSync: (trackOrId) => {
            const id = typeof trackOrId === 'object' && trackOrId ? String(trackOrId.saavn_id || trackOrId.id || trackOrId.songid || '') : String(trackOrId || '');
            if (nativeSet.has(id)) return `dtunes-media://offline/${encodeURIComponent(id)}`;
            if (idbSet.has(id)) return `blob:idb/${id}`;
            return null;
        },
        onChange: () => () => {}
    };

    const state = {
        queue: [],
        queueIndex: -1,
        userQueue: [],
        collectionTracks: [],
        collectionContext: null,
        shuffledOrder: [],
        shuffle: false,
        repeat: 'off',
        playing: false,
        currentTrack: null,
        likedSongs: [],
        likedArtists: [],
        playHistory: [],
        playlists: [],
        volume: 1,
        muted: false,
        pendingResumeTime: 0
    };

    const win = {
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        __dtunesIsOffline: () => isOffline,
        __dtunesIsOnline: () => !isOffline,
        offlineMedia: fakeOfflineMedia,
        dtunesIsOfflineTrack: (id) => nativeSet.has(String(id)),
        dtunesOfflineUrl: (id) => (nativeSet.has(String(id)) ? `dtunes-media://offline/${encodeURIComponent(id)}` : null),
        mediaSession: null,
        __cancelHydrationCalls: 0
    };

    const context = vm.createContext({
        window: win,
        document: {
            getElementById: (id) => {
                if (id === 'audio-el' || id === 'audio-player') return audioEl;
                if (id === 'audio-player-next') return nextAudioEl;
                return null;
            },
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            removeEventListener: () => {},
            body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } },
            documentElement: { style: { setProperty: () => {} } }
        },
        navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', maxTouchPoints: 0, onLine: !isOffline, mediaSession: null },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        Audio: function FakeAudio() { return nextAudioEl; },
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        setInterval: timers.setInterval,
        clearInterval: timers.clearInterval,
        JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error, Boolean, encodeURIComponent,
        FALLBACK_ART: 'assets/DTunes.svg',
        state,
        persist: {
            save: () => {},
            cancelHydration: () => { win.__cancelHydrationCalls += 1; }
        },
        ui: new Proxy({
            toast: (msg, type) => toasts.push({ msg, type }),
            showToast: (msg, type) => toasts.push({ msg, type })
        }, {
            get: (target, prop) => (prop in target ? target[prop] : () => {})
        }),
        jiosaavnAPI: {
            isStreamingUrl: (u) => typeof u === 'string' && (u.startsWith('http') || u.startsWith('blob:') || u.startsWith('dtunes-media://')),
            getSong: async () => {
                getSongCalls += 1;
                return { url: 'https://aac.saavncdn.com/refreshed.mp4' };
            },
            getArtistDetails: async () => null
        },
        api: {
            recordPlay: () => {},
            toggleLike: () => {}
        },
        utils: {
            formatTime: (s) => String(s || 0),
            escapeHtml: (s) => String(s || '')
        },
        offlineMedia: fakeOfflineMedia,
        offlineStore: {
            isDownloaded: (id) => fakeOfflineMedia.isAvailable(id),
            getPlayUrl: (id) => fakeOfflineMedia.resolvePlayUrl(id)
        },
        audioEl,
        nextAudioEl
    });

    vm.runInContext(`${read('src/js/player.js')}\n;window.__loadedPlayer = player; window.__primeNextTrack = primeNextTrack;`, context, { filename: 'player.js' });
    return {
        context,
        win,
        player: context.window.__loadedPlayer || context.window.player || context.player,
        primeNextTrack: context.window.__primeNextTrack,
        state,
        audioEl,
        nextAudioEl,
        timers,
        toasts,
        playedUrls,
        setOffline: (val) => { isOffline = val; context.navigator.onLine = !val; },
        getStats: () => ({ pauseCount, loadCount, getSongCalls })
    };
}

test('Windows desktop offline playback: playDirect, primeNextTrack, error recovery, and 1800ms stalled timer work natively without monkey-patching', async () => {
    const h = createPlayerTestHarness({ isOffline: true, nativeIds: ['t1', 't2'] });
    const t1 = { id: 't1', name: 'Track 1', artist: 'Artist 1', url: 'https://aac.saavncdn.com/t1.mp4' };
    const t2 = { id: 't2', name: 'Track 2', artist: 'Artist 2', url: 'https://aac.saavncdn.com/t2.mp4' };
    h.state.queue = [t1, t2];
    h.state.queueIndex = 0;

    await h.player.playDirect(t1);
    assert.equal(h.audioEl.src, 'dtunes-media://offline/t1', 'playDirect must resolve native dtunes-media:// URL');
    assert.equal(h.win.__cancelHydrationCalls, 1, 'playDirect must cancel any pending reload hydration');
    assert.equal(h.getStats().getSongCalls, 0, 'playDirect must not call jiosaavnAPI.getSong for offline tracks');

    await h.primeNextTrack();
    assert.equal(h.nextAudioEl.src, 'dtunes-media://offline/t2', 'primeNextTrack must resolve native URL without network');
    assert.equal(h.getStats().getSongCalls, 0, 'primeNextTrack must not call jiosaavnAPI.getSong for native offline track');

    // Waiting/stalled 1800ms timer must NOT pause a native offline download
    h.state.playing = true;
    const pauseBeforeWait = h.getStats().pauseCount;
    h.audioEl.emit('waiting');
    const stallTimers = h.timers.timeouts.filter((t) => !t.cleared && t.ms === 1800);
    assert.equal(stallTimers.length, 1, 'waiting schedules the 1800ms stall check');
    stallTimers[0].fn();
    assert.equal(h.getStats().pauseCount, pauseBeforeWait, '1800ms stall check must not pause native offline track');
    assert.equal(h.state.playing, true, 'native offline track must remain playing after stall check');

    // Attempt 0 error recovery reloads dtunes-media:// directly instead of aborting offline
    h.audioEl.src = 'https://broken.example/t1.mp4';
    const pauseBefore = h.getStats().pauseCount;
    await h.audioEl.emit('error');
    // Allow async recovery microtasks to flush
    await new Promise((r) => setImmediate(r));
    assert.equal(h.audioEl.src, 'dtunes-media://offline/t1', 'Attempt 0 recovery must reload native offline URL');
    assert.equal(h.getStats().pauseCount, pauseBefore, 'Attempt 0 recovery must not pause playback when local URL is available');
});

test('Offline shuffle queue navigation: next, prev, getUpcomingTrack, and getPreviousTrack follow shuffledOrder and skip unavailable tracks', async () => {
    const h = createPlayerTestHarness({ isOffline: true, nativeIds: ['t0', 't2', 't4'] });
    const tracks = [0, 1, 2, 3, 4].map((i) => ({
        id: `t${i}`,
        name: `Track ${i}`,
        artist: 'Artist',
        url: `https://aac.saavncdn.com/t${i}.mp4`
    }));

    assert.equal(typeof h.player.generateShuffledQueue, 'function', 'player.generateShuffledQueue must be exported');

    h.state.queue = tracks;
    h.state.shuffle = true;
    h.state.shuffledOrder = [0, 1, 4, 3, 2]; // t1 and t3 are NOT downloaded
    h.state.queueIndex = 0;
    h.state.currentTrack = tracks[0];

    const upcoming = h.player.getUpcomingTrack();
    assert.equal(upcoming.id, 't4', 'getUpcomingTrack must follow shuffledOrder and skip undownloaded t1');

    await h.player.next();
    assert.equal(h.state.currentTrack.id, 't4', 'player.next must advance to t4 in shuffledOrder');

    const prev = h.player.getPreviousTrack();
    assert.equal(prev.id, 't0', 'getPreviousTrack must walk backwards in shuffledOrder skipping undownloaded t1');

    await h.player.next();
    assert.equal(h.state.currentTrack.id, 't2', 'player.next must advance to t2 skipping undownloaded t3');

    h.audioEl.currentTime = 0;
    await h.player.prev();
    assert.equal(h.state.currentTrack.id, 't4', 'player.prev must walk backwards to t4 skipping undownloaded t3');
});

test('Mixed collection playCollection: offline Play All / Shuffle All auto-select available tracks, explicit row click and zero-available collections warn without mutating state', async () => {
    const h = createPlayerTestHarness({ isOffline: true, nativeIds: ['t1', 't3'] });
    const tracks = [0, 1, 2, 3].map((i) => ({
        id: `t${i}`,
        name: `Track ${i}`,
        artist: 'Artist',
        url: `https://aac.saavncdn.com/t${i}.mp4`
    }));

    // Collection-level Play All when track 0 is unavailable -> starts at first available track (t1)
    h.player.playCollection(tracks, 0, 'Mixed Playlist', { clearUserQueue: true });
    await new Promise((r) => setImmediate(r));
    assert.equal(h.state.currentTrack.id, 't1', 'Offline Play All must skip unavailable track 0 and start t1');
    assert.equal(h.toasts.length, 0, 'Offline Play All with available tracks must not show error toast');

    // Collection-level Shuffle All -> starts on an available track (t1 or t3)
    h.player.playCollection(tracks, 0, 'Mixed Playlist', { clearUserQueue: true, shuffle: true });
    await new Promise((r) => setImmediate(r));
    assert.ok(['t1', 't3'].includes(h.state.currentTrack.id), 'Offline Shuffle All must start on a downloaded track');

    // Explicit row click on unavailable track 0 -> warns and keeps currentTrack unchanged
    const beforeId = h.state.currentTrack.id;
    const beforeQueueLen = h.state.queue.length;
    h.player.playCollection(tracks, 0, 'Mixed Playlist', { explicitTrack: true });
    assert.equal(h.state.currentTrack.id, beforeId, 'Explicit click on unavailable track must not mutate currentTrack');
    assert.equal(h.state.queue.length, beforeQueueLen);
    assert.equal(h.toasts.length, 1);
    assert.match(h.toasts[0].msg, /not downloaded for offline playback/i);

    // Collection with zero downloaded tracks -> warns and leaves playback intact
    const noneAvailable = [{ id: 'x1', name: 'X1', url: 'https://x/1.mp4' }, { id: 'x2', name: 'X2', url: 'https://x/2.mp4' }];
    h.player.playCollection(noneAvailable, 0, 'Empty Offline');
    assert.equal(h.state.currentTrack.id, beforeId, 'Zero-available collection must leave currentTrack intact');
    assert.equal(h.toasts.length, 2);
});

test('Reload hydration: normalizeSongShape preserves dtunes-media:// and strips blob:, persist.apply hydrates offline & cold-boot, restores currentTime, cancels on playDirect, and uses jiosaavnAPI.getSong online', async () => {
    const winListeners = new Map();
    const offlineChangeListeners = new Set();
    let nativeReady = false;
    let getSongCalls = 0;
    const audioListeners = new Map();

    const audioEl = {
        src: '',
        currentTime: 0,
        duration: 240,
        volume: 1,
        muted: false,
        addEventListener: (type, fn) => {
            if (!audioListeners.has(type)) audioListeners.set(type, []);
            audioListeners.get(type).push(fn);
        },
        removeEventListener: (type, fn) => {
            const list = audioListeners.get(type) || [];
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        emit: (type) => {
            for (const fn of [...(audioListeners.get(type) || [])]) fn();
        }
    };

    const storage = new Map();
    let isOffline = true;

    const win = {
        addEventListener: (type, fn) => {
            if (!winListeners.has(type)) winListeners.set(type, []);
            winListeners.get(type).push(fn);
        },
        removeEventListener: (type, fn) => {
            const list = winListeners.get(type) || [];
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        __dtunesIsOffline: () => isOffline,
        __dtunesIsOnline: () => !isOffline,
        offlineMedia: {
            isAvailable: (track) => {
                const id = String(track?.saavn_id || track?.id || '');
                return nativeReady && id === 'cold-1';
            },
            resolvePlayUrl: async (track) => {
                const id = String(track?.saavn_id || track?.id || '');
                return nativeReady && id === 'cold-1' ? 'dtunes-media://offline/cold-1' : null;
            },
            onChange: (fn) => {
                offlineChangeListeners.add(fn);
                return () => offlineChangeListeners.delete(fn);
            }
        }
    };

    const context = vm.createContext({
        window: win,
        document: {
            getElementById: (id) => (id === 'audio-el' || id === 'audio-player' ? audioEl : null)
        },
        localStorage: {
            getItem: (k) => (storage.has(k) ? storage.get(k) : null),
            setItem: (k, v) => storage.set(k, String(v)),
            removeItem: (k) => storage.delete(k)
        },
        console: { log: () => {}, warn: () => {}, error: () => {} },
        JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error, Boolean,
        FALLBACK_ART: 'assets/DTunes.svg',
        audio: audioEl,
        audioEl,
        jiosaavnAPI: {
            getSong: async (id) => {
                getSongCalls += 1;
                return { id, url: `https://aac.saavncdn.com/online_${id}.mp4` };
            }
        },
        ui: new Proxy({}, {
            get: () => () => {}
        })
    });

    vm.runInContext(`${read('src/js/state.js')}\n;window.__stateExports = { normalizeSongShape, persist, state };`, context, { filename: 'state.js' });

    const { normalizeSongShape, persist, state } = win.__stateExports;

    // 1. normalizeSongShape preserves dtunes-media:// and strips blob:
    const preserved = normalizeSongShape({ id: 'n1', name: 'Native', url: 'dtunes-media://offline/n1' });
    assert.equal(preserved.url, 'dtunes-media://offline/n1', 'dtunes-media:// must be preserved in persisted state');
    const stripped = normalizeSongShape({ id: 'b1', name: 'Blob', url: 'blob:https://app/1234' });
    assert.equal(Boolean(stripped.url), false, 'ephemeral blob: URLs must be stripped before persistence');

    // 2. Cold-boot offline hydration waits for offlineMedia.onChange and restores audio.currentTime on loadedmetadata
    persist.apply({
        track: { id: 'cold-1', name: 'Cold Boot Song', artist: 'A', url: '' },
        time: 42.5
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(audioEl.src, '', 'before native index loads, audio.src stays empty');
    assert.equal(state.pendingResumeTime, 42.5);

    nativeReady = true;
    offlineChangeListeners.forEach((fn) => fn());
    await new Promise((r) => setImmediate(r));
    assert.equal(audioEl.src, 'dtunes-media://offline/cold-1', 'cold-boot hydration must set local URL once index loads');
    audioEl.emit('loadedmetadata');
    assert.equal(audioEl.currentTime, 42.5, 'currentTime must be restored on loadedmetadata');

    // 3. Cancellation prevents stale hydration from overwriting a user-initiated track
    audioEl.src = '';
    nativeReady = false;
    persist.apply({
        track: { id: 'cold-1', name: 'Old Track', artist: 'A', url: '' },
        time: 10
    });
    persist.cancelHydration();
    nativeReady = true;
    offlineChangeListeners.forEach((fn) => fn());
    await new Promise((r) => setImmediate(r));
    assert.equal(audioEl.src, '', 'cancelled hydration must not overwrite audioEl.src');

    // 4. Online fallback uses jiosaavnAPI.getSong (not undefined window.saavnClient)
    isOffline = false;
    persist.apply({
        track: { id: 'online-9', name: 'Online Song', artist: 'B', url: '' },
        time: 15
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(getSongCalls, 1, 'online reload hydration must call jiosaavnAPI.getSong');
    assert.equal(audioEl.src, 'https://aac.saavncdn.com/online_online-9.mp4');
});

test('Shared offline capability gate: Windows Electron & iOS supported, Android/macOS/desktop web hidden, iOS A2HS prompt & persistent storage work', async () => {
    let persistCalled = 0;
    const iosWin = {
        navigator: {
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
            platform: 'iPhone',
            maxTouchPoints: 5,
            standalone: false,
            storage: {
                persist: async () => { persistCalled += 1; return true; }
            }
        },
        matchMedia: () => ({ matches: false })
    };
    const iosCtx = vm.createContext({
        window: iosWin,
        navigator: iosWin.navigator,
        console, Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean, isNaN, parseInt
    });
    vm.runInContext(read('src/js/offline-media.js'), iosCtx, { filename: 'offline-media.js' });
    assert.equal(iosWin.offlineMedia.isIOSPlatform(), true);
    assert.equal(iosWin.offlineMedia.isStandaloneIOS(), false);
    assert.equal(iosWin.offlineMedia.isPlatformSupported(), true);
    assert.equal(await iosWin.offlineMedia.requestPersistentStorage(), true);
    assert.equal(persistCalled, 1);

    // iPadOS (MacIntel + touch) is also supported
    const ipad = loadOfflineMediaContext({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 });
    assert.equal(ipad.offlineMedia.isIOSPlatform(), true);
    assert.equal(ipad.offlineMedia.isPlatformSupported(), true);

    // macOS desktop Safari/Chrome without touch is NOT supported
    const macWeb = loadOfflineMediaContext({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/124.0', platform: 'MacIntel', maxTouchPoints: 0 });
    assert.equal(macWeb.offlineMedia.isIOSPlatform(), false);
    assert.equal(macWeb.offlineMedia.isPlatformSupported(), false);

    // UI visibility & iOS A2HS prompt behavior
    const makeEl = (id) => {
        const classes = new Set();
        return {
            id,
            textContent: '',
            innerHTML: '',
            style: {},
            classList: {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                toggle: (c, force) => { if (force) classes.add(c); else classes.delete(c); },
                contains: (c) => classes.has(c)
            },
            getAttribute: (k) => (k === 'data-tab' ? id.replace('lib-tab-', '') : null)
        };
    };

    const runUiVisibility = ({ supported, isIos, isStandalone }) => {
        const tabDl = makeEl('lib-tab-downloads');
        const tileDl = makeEl('lib-tile-downloads');
        const playAllBtn = makeEl('btn-play-all-offline');
        const dlPanel = makeEl('library-tab-content-downloads');
        const allPanel = makeEl('library-tab-content-all');
        const a2hsBanner = makeEl('ios-a2hs-banner');
        a2hsBanner.classList.add('hidden');
        const byId = {
            'lib-tab-downloads': tabDl,
            'lib-tile-downloads': tileDl,
            'btn-play-all-offline': playAllBtn,
            'library-tab-content-downloads': dlPanel,
            'library-tab-content-all': allPanel,
            'ios-a2hs-banner': a2hsBanner
        };
        const storage = new Map();
        const win = {
            addEventListener: () => {},
            removeEventListener: () => {},
            offlineMedia: {
                isPlatformSupported: () => supported,
                isIOSPlatform: () => isIos,
                isStandaloneIOS: () => isStandalone
            }
        };
        const ctx = vm.createContext({
            window: win,
            document: {
                getElementById: (id) => byId[id] || null,
                querySelectorAll: (sel) => (sel === '[data-offline-feature="true"]' ? [tabDl, tileDl, playAllBtn] : []),
                documentElement: { style: { setProperty: () => {} } },
                body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } }
            },
            localStorage: {
                getItem: (k) => (storage.has(k) ? storage.get(k) : null),
                setItem: (k, v) => storage.set(k, String(v))
            },
            console, setTimeout, clearTimeout, JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
            FALLBACK_ART: 'DTunes.svg',
            state: { currentTrack: null, playing: false, likedArtists: [], playHistory: [], playlists: {}, likedIds: [], savedAlbums: [] },
            songStore: { add: () => 's', get: () => null },
            utils: { escapeHtml: (s) => String(s ?? ''), escapeJs: (s) => String(s ?? '') },
            deviceMode: { isMobileUI: () => false },
            player: {}
        });
        vm.runInContext(read('src/js/ui.js'), ctx, { filename: 'ui.js' });
        win.ui.applyOfflinePlatformVisibility();
        win.ui.updateIosA2hsPrompt();
        return { ui: win.ui, tabDl, tileDl, playAllBtn, a2hsBanner, storage };
    };

    // Unsupported browser hides Downloads controls and A2HS banner
    const webRes = runUiVisibility({ supported: false, isIos: false, isStandalone: false });
    assert.equal(webRes.tabDl.classList.contains('hidden'), true);
    assert.equal(webRes.tileDl.classList.contains('hidden'), true);
    assert.equal(webRes.playAllBtn.classList.contains('hidden'), true);
    assert.equal(webRes.a2hsBanner.classList.contains('hidden'), true);

    // Non-standalone iOS Safari shows Downloads controls and dismissible A2HS banner
    const iosSafariRes = runUiVisibility({ supported: true, isIos: true, isStandalone: false });
    assert.equal(iosSafariRes.tabDl.classList.contains('hidden'), false);
    assert.equal(iosSafariRes.tileDl.classList.contains('hidden'), false);
    assert.equal(iosSafariRes.playAllBtn.classList.contains('hidden'), false);
    assert.equal(iosSafariRes.a2hsBanner.classList.contains('hidden'), false);
    iosSafariRes.ui.dismissIosA2hsPrompt();
    assert.equal(iosSafariRes.a2hsBanner.classList.contains('hidden'), true);
    assert.equal(iosSafariRes.storage.get('dtunes_ios_a2hs_dismissed'), '1');

    // Standalone iOS PWA shows Downloads controls and keeps A2HS banner hidden
    const iosPwaRes = runUiVisibility({ supported: true, isIos: true, isStandalone: true });
    assert.equal(iosPwaRes.tabDl.classList.contains('hidden'), false);
    assert.equal(iosPwaRes.a2hsBanner.classList.contains('hidden'), true);
});

test('lyricsManager reads offline persisted lyrics with zero network calls and backfills downloaded tracks online', async () => {
    let fetchCalls = 0;
    const savedWebLyrics = new Map();
    const sidebarCont = { innerHTML: '', querySelectorAll: () => [] };
    const mobileCont = { innerHTML: '', querySelectorAll: () => [] };
    const els = {
        'sidebar-lyrics-scroll': sidebarCont,
        'mobile-lyrics-scroll': mobileCont
    };

    const offlineSample = {
        track: 'Offline Song',
        artist: 'Artist A',
        syncedLyrics: '[00:02.00] Offline synced line',
        plainLyrics: 'Offline synced line',
        instrumental: false
    };

    let offlineFlag = true;
    const win = {
        __dtunesIsOffline: () => offlineFlag,
        offlineStore: {
            isIndexedDbDownloaded: (id) => id === 'dl-1' || id === 'dl-2',
            getLyrics: async (id) => (id === 'dl-1' ? offlineSample : (savedWebLyrics.get(id) || null)),
            saveLyrics: async (id, data) => { savedWebLyrics.set(id, data); return true; }
        }
    };

    const ctx = vm.createContext({
        window: win,
        navigator: { get onLine() { return !offlineFlag; } },
        document: {
            getElementById: (id) => els[id] || null,
            body: { dataset: {} },
            visibilityState: 'visible'
        },
        state: {
            currentTrack: { id: 'dl-1', name: 'Offline Song', artist: 'Artist A', img: 'javascript:alert(1)' }
        },
        audio: { currentTime: 0 },
        offlineStore: win.offlineStore,
        utils: { escapeHtml: (s) => String(s ?? '') },
        sanitizeImageUrl: (u) => (String(u).startsWith('javascript:') ? 'DTunes.svg' : u),
        fetch: async () => {
            fetchCalls += 1;
            return {
                ok: true,
                json: async () => ({
                    success: true,
                    lyrics: {
                        track: 'Online Backfill',
                        artist: 'Artist B',
                        syncedLyrics: '[00:03.00] Backfilled synced line',
                        plainLyrics: 'Backfilled synced line',
                        instrumental: false
                    }
                })
            };
        },
        URLSearchParams,
        encodeURIComponent,
        console, Map, Set, Array, Object, String, Number, Boolean, RegExp, Error, Promise, parseInt,
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {}
    });

    vm.runInContext(`${read('src/js/lyrics.js')}\n;window.lyricsManager = lyricsManager;`, ctx, { filename: 'lyrics.js' });

    // 1. Offline lookup reads persisted lyrics without touching fetch() and renders into active surfaces
    const res1 = await win.lyricsManager.fetchLyricsForTrack({ id: 'dl-1', name: 'Offline Song', artist: 'Artist A' });
    assert.equal(fetchCalls, 0, 'offline lyrics lookup must not make network calls');
    assert.equal(res1.syncedLyrics, '[00:02.00] Offline synced line');
    assert.equal(res1.parsedLines.length, 1);
    assert.ok(sidebarCont.innerHTML.includes('Offline synced line'), 'offline lyrics must render into #sidebar-lyrics-scroll');
    assert.ok(mobileCont.innerHTML.includes('Offline synced line'), 'offline lyrics must render into #mobile-lyrics-scroll');

    // 2. Online fetch for an already-downloaded track without saved lyrics backfills offlineStore
    offlineFlag = false;
    const res2 = await win.lyricsManager.fetchLyricsForTrack({ id: 'dl-2', name: 'Online Backfill', artist: 'Artist B' });
    assert.equal(fetchCalls, 1);
    assert.equal(res2.syncedLyrics, '[00:03.00] Backfilled synced line');
    assert.equal(savedWebLyrics.has('dl-2'), true, 'online lyrics fetch must lazily backfill downloaded track');
});

