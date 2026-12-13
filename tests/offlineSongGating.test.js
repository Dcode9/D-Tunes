const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const playerSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');

function createSongStore() {
    const songs = new Map();
    let counter = 0;
    return {
        add: (song) => {
            if (!song) return null;
            const raw = song.saavn_id || song.id || song.url || null;
            const id = raw ? `song:${raw}` : `song_${counter++}`;
            songs.set(id, song);
            return id;
        },
        get: (id) => songs.get(id),
        clear: () => songs.clear()
    };
}

function loadUi({ isOffline, downloaded = [], hasStore = true, desktopDownloaded = null }) {
    const songStore = createSongStore();
    const downloadedIds = new Set(downloaded);
    const offlineStore = hasStore ? {
        isDownloaded: (id) => downloadedIds.has(String(id))
    } : undefined;
    const desktopIds = desktopDownloaded ? new Set(desktopDownloaded.map(String)) : null;

    const listeners = new Map();
    const win = {
        addEventListener: (type, fn) => {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        removeEventListener: () => {},
        __dtunesIsOffline: () => isOffline,
        __dtunesIsOnline: () => !isOffline
    };
    if (desktopIds) {
        win.dtunesIsOfflineTrack = (id) => desktopIds.has(String(id));
    }

    const state = {
        currentTrack: null,
        playing: false,
        likedArtists: [],
        playHistory: []
    };

    const context = vm.createContext({
        window: win,
        document: {
            getElementById: () => null,
            querySelectorAll: () => [],
            documentElement: { style: { setProperty: () => {} } },
            body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } }
        },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON,
        Map,
        Set,
        Date,
        Promise,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        FALLBACK_ART: 'assets/DTunes.svg',
        state,
        songStore,
        offlineStore,
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? '').replace(/'/g, "\\'"),
            formatRelativeTime: () => 'now'
        },
        deviceMode: { isMobileUI: () => false },
        player: { likeSong: () => {}, addNext: () => {}, addToQueue: () => {} },
        toasts: []
    });
    context.__toasts = context.toasts;

    vm.runInContext(uiSource, context, { filename: 'ui.js' });
    return { context, ui: context.window.ui, songStore };
}

const song = { id: 's1', name: 'Test Song', artist: 'Test Artist', img: 'a.jpg', url: 'a.mp4' };

test('Offline gating: downloaded song renders as a normal playable card', () => {
    const { ui } = loadUi({ isOffline: true, downloaded: ['s1'] });
    const html = ui.createCard(song);
    assert.equal(ui.isOfflineUnavailable(song), false);
    assert.ok(html.includes(`playSongById(`), 'Downloaded song keeps its play handler');
    assert.equal(html.includes('Not downloaded'), false);
});

test('Offline gating: non-downloaded song card is greyed out and unplayable', () => {
    const { ui } = loadUi({ isOffline: true, downloaded: [] });
    const html = ui.createCard(song);
    assert.equal(ui.isOfflineUnavailable(song), true);
    assert.ok(html.includes('grayscale'), 'Blocked card must be greyed out');
    assert.ok(html.includes('Not downloaded'), 'Blocked card must explain why');
    assert.ok(html.includes('aria-disabled="true"'), 'Blocked card must be marked disabled');
    assert.equal(html.includes('notifyOfflineUnavailable'), false, 'Blocked card must be inert');
    assert.equal(html.includes('playSongById('), false, 'Blocked card must not expose a play handler');
});

test('Offline gating: online songs are playable even when not downloaded', () => {
    const { ui } = loadUi({ isOffline: false, downloaded: [] });
    const html = ui.createCard(song);
    assert.equal(ui.isOfflineUnavailable(song), false);
    assert.ok(html.includes('playSongById('));
    assert.equal(html.includes('Not downloaded'), false);
});

test('Offline gating: song pills follow the same rules in the library', () => {
    const blocked = loadUi({ isOffline: true, downloaded: [] });
    const blockedHtml = blocked.ui.createSongPill(song, `playSongById('x')`, 'history');
    assert.ok(blockedHtml.includes('Not downloaded'));
    assert.ok(blockedHtml.includes('aria-disabled="true"'));
    assert.equal(blockedHtml.includes('notifyOfflineUnavailable'), false);
    assert.equal(blockedHtml.includes(`playSongById('x')`), false);

    const allowed = loadUi({ isOffline: true, downloaded: ['s1'] });
    const allowedHtml = allowed.ui.createSongPill(song, `playSongById('x')`, 'history');
    assert.ok(allowedHtml.includes(`playSongById('x')`));
    assert.equal(allowedHtml.includes('Not downloaded'), false);
});

test('Offline gating: missing offline store blocks playback but album/artist cards stay playable', () => {
    const { ui } = loadUi({ isOffline: true, hasStore: false });
    assert.equal(ui.isOfflineUnavailable(song), true);
    assert.equal(ui.isOfflineUnavailable({ type: 'album', id: 'a1', name: 'Album' }), false);
    assert.equal(ui.isOfflineUnavailable({ type: 'artist', id: 'ar1', name: 'Artist' }), false);
});

test('Offline gating: saavn_id is matched against downloaded ids', () => {
    const { ui } = loadUi({ isOffline: true, downloaded: ['saavn-9'] });
    assert.equal(ui.isOfflineUnavailable({ saavn_id: 'saavn-9', name: 'X', artist: 'Y' }), false);
    assert.equal(ui.isOfflineUnavailable({ saavn_id: 'saavn-10', name: 'X', artist: 'Y' }), true);
});

test('Offline gating (desktop): dtunesIsOfflineTrack unlocks cards and pills when offlineStore is empty or missing', () => {
    for (const hasStore of [true, false]) {
        const { ui } = loadUi({ isOffline: true, downloaded: [], hasStore, desktopDownloaded: ['desk-1', 'saavn-desk-2'] });
        const byId = { id: 'desk-1', name: 'Desktop Track', artist: 'Artist', img: 'a.jpg', url: 'https://cdn/a.mp4' };
        const bySaavnId = { id: 'local-2', saavn_id: 'saavn-desk-2', name: 'Desktop Saavn', artist: 'Artist', img: 'a.jpg', url: 'https://cdn/b.mp4' };
        const blocked = { id: 'not-saved', name: 'Cloud Only', artist: 'Artist', img: 'a.jpg', url: 'https://cdn/c.mp4' };

        assert.equal(ui.isOfflineUnavailable(byId), false);
        assert.equal(ui.isOfflineUnavailable(bySaavnId), false);
        assert.equal(ui.isOfflineUnavailable(blocked), true);

        const cardHtml = ui.createCard(byId);
        assert.ok(cardHtml.includes('playSongById('), 'Desktop downloaded card keeps play handler');
        assert.equal(cardHtml.includes('Not downloaded'), false);

        const historyPillHtml = ui.createSongPill(byId, `playSongById('desk-1')`, 'history');
        assert.ok(historyPillHtml.includes(`playSongById('desk-1')`));
        assert.equal(historyPillHtml.includes('Not downloaded'), false);

        const libraryPillHtml = ui.createSongPill(byId, `playSongById('desk-1')`, 'library');
        assert.ok(libraryPillHtml.includes(`playSongById('desk-1')`));
        assert.ok(libraryPillHtml.includes('title="Available offline"'), 'Desktop downloaded pill shows offline checkmark badge');
        assert.equal(libraryPillHtml.includes('Not downloaded'), false);

        const saavnPillHtml = ui.createSongPillInner(bySaavnId);
        assert.ok(saavnPillHtml.includes('title="Available offline"'), 'saavn_id desktop download shows offline badge');
    }
});

test('Offline gating (desktop): isOffline flag and dtunes-media:// URL are playable without offlineStore', () => {
    const { ui } = loadUi({ isOffline: true, hasStore: false });
    const flagTrack = { id: 'f1', name: 'Flag Track', artist: 'Artist', img: 'a.jpg', url: 'https://cdn/f.mp4', isOffline: true };
    const mediaUrlTrack = { id: 'm1', name: 'Media Track', artist: 'Artist', img: 'a.jpg', url: 'dtunes-media://track/m1' };

    assert.equal(ui.isOfflineUnavailable(flagTrack), false);
    assert.equal(ui.isOfflineUnavailable(mediaUrlTrack), false);
    assert.ok(ui.createCard(flagTrack).includes('playSongById('));
    assert.ok(ui.createCard(mediaUrlTrack).includes('playSongById('));
    assert.ok(ui.createSongPillInner(flagTrack).includes('title="Available offline"'));
    assert.ok(ui.createSongPillInner(mediaUrlTrack).includes('title="Available offline"'));
});

function loadPlayer({
    isOffline = true,
    downloaded = [],
    hasStore = true,
    desktopDownloaded = null,
    provideDesktopOfflineUrl = true
} = {}) {
    const songStore = createSongStore();
    const downloadedIds = new Set(downloaded.map(String));
    const offlineStore = hasStore ? {
        isDownloaded: (id) => downloadedIds.has(String(id)),
        getPlayUrl: async (id) => (downloadedIds.has(String(id)) ? `blob:web/${id}` : null)
    } : undefined;
    const desktopIds = desktopDownloaded ? new Set(desktopDownloaded.map(String)) : null;

    const audioListeners = new Map();
    const audio = {
        src: '',
        currentTime: 0,
        duration: 180,
        paused: true,
        ended: false,
        volume: 1,
        crossOrigin: null,
        preload: '',
        error: null,
        loadCalls: 0,
        playCalls: 0,
        pauseCalls: 0,
        setAttribute: () => {},
        addEventListener: (type, fn) => {
            if (!audioListeners.has(type)) audioListeners.set(type, []);
            audioListeners.get(type).push(fn);
        },
        dispatch: async (type) => {
            for (const fn of (audioListeners.get(type) || [])) {
                await fn();
            }
        },
        load: () => { audio.loadCalls++; },
        play: async () => { audio.playCalls++; audio.paused = false; },
        pause: () => { audio.pauseCalls++; audio.paused = true; }
    };

    const scheduledTimers = [];
    let timerIdCounter = 1;
    const fakeSetTimeout = (fn, ms) => {
        const id = timerIdCounter++;
        scheduledTimers.push({ id, fn, ms, cleared: false });
        return id;
    };
    const fakeClearTimeout = (id) => {
        const entry = scheduledTimers.find((t) => t.id === id);
        if (entry) entry.cleared = true;
    };

    const toasts = [];
    const uiMock = {
        updateMetadata: () => {},
        setPlayerLoading: () => {},
        updatePlayBtn: () => {},
        renderQueue: () => {},
        showToast: (msg, type) => { toasts.push({ msg, type }); },
        updateAlbumCarouselPeeks: () => {},
        updateLikeButtons: () => {}
    };

    const state = {
        currentTrack: null,
        playing: false,
        loading: false,
        loaded: false,
        userPaused: false,
        queue: [],
        userQueue: [],
        idx: 0,
        shuffle: false,
        repeat: 0,
        likedSongs: [],
        playHistory: []
    };

    const win = {
        addEventListener: () => {},
        removeEventListener: () => {},
        __dtunesIsOffline: () => isOffline,
        __dtunesIsOnline: () => !isOffline,
        ui: uiMock
    };
    if (desktopIds) {
        win.dtunesIsOfflineTrack = (id) => desktopIds.has(String(id));
    }
    if (desktopIds && provideDesktopOfflineUrl) {
        win.dtunesOfflineUrl = (id) => `dtunes-media://track/${encodeURIComponent(String(id))}`;
    }

    const makeEl = () => ({
        classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => true },
        style: {},
        value: 0,
        textContent: ''
    });

    const context = vm.createContext({
        window: win,
        navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32', maxTouchPoints: 0, onLine: !isOffline },
        document: {
            getElementById: (id) => (id === 'audio-el' ? audio : makeEl()),
            querySelectorAll: () => [],
            addEventListener: () => {},
            visibilityState: 'visible',
            body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } }
        },
        Audio: function MockAudio() {
            return { crossOrigin: null, preload: '', setAttribute: () => {}, src: '', load: () => {} };
        },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        JSON,
        Map,
        Set,
        Date,
        Promise,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        Boolean,
        encodeURIComponent,
        state,
        songStore,
        offlineStore,
        ui: uiMock,
        persist: { save: () => {} },
        cloudLibrary: { flushPlaybackState: () => {}, syncPlayHistory: () => {} },
        homeView: { renderRecentlyPlayed: () => {}, autoplayNextIntelligentTracks: async () => false },
        jiosaavnAPI: {
            isStreamingUrl: (u) => typeof u === 'string' && (u.startsWith('http') || u.startsWith('dtunes-media://') || u.startsWith('blob:')),
            getSong: async () => null,
            searchSongs: async () => [],
            fetchWithRetry: async () => ({})
        },
        JIOSAAVN_API: 'https://example.invalid',
        switchToNextApi: () => false
    });

    vm.runInContext(`${playerSource}\n;window.__testPlayer = player;`, context, { filename: 'player.js' });
    return {
        player: context.window.__testPlayer,
        playSongById: context.window.playSongById,
        audio,
        state,
        songStore,
        toasts,
        scheduledTimers
    };
}

test('Player offline gating: permits desktop downloads via dtunesIsOfflineTrack, isOffline, and dtunes-media:// when offlineStore is missing', async () => {
    const env = loadPlayer({
        isOffline: true,
        hasStore: false,
        desktopDownloaded: ['desk-1', 'saavn-desk-2']
    });

    const byId = { id: 'desk-1', name: 'Desktop 1', artist: 'A', url: 'https://cdn/1.mp4' };
    const bySaavn = { id: 'local-2', saavn_id: 'saavn-desk-2', name: 'Desktop 2', artist: 'B', url: 'https://cdn/2.mp4' };
    const byFlag = { id: 'flag-3', name: 'Flag 3', artist: 'C', url: 'https://cdn/3.mp4', isOffline: true };
    const byMediaUrl = { id: 'media-4', name: 'Media 4', artist: 'D', url: 'dtunes-media://track/media-4' };
    const blocked = { id: 'cloud-5', name: 'Cloud 5', artist: 'E', url: 'https://cdn/5.mp4' };

    const storeId1 = env.songStore.add(byId);
    env.playSongById(storeId1);
    await new Promise((r) => setImmediate(r));
    assert.equal(env.state.currentTrack.id, 'desk-1');
    assert.equal(env.audio.src, 'dtunes-media://track/desk-1');

    await env.player.playDirect(bySaavn);
    assert.equal(env.state.currentTrack.id, 'local-2');
    assert.equal(env.audio.src, 'dtunes-media://track/saavn-desk-2');

    await env.player.playDirect(byFlag);
    assert.equal(env.state.currentTrack.id, 'flag-3');
    assert.equal(env.audio.src, 'https://cdn/3.mp4');

    await env.player.playDirect(byMediaUrl);
    assert.equal(env.state.currentTrack.id, 'media-4');
    assert.equal(env.audio.src, 'dtunes-media://track/media-4');

    const blockedStoreId = env.songStore.add(blocked);
    env.playSongById(blockedStoreId);
    assert.equal(env.state.currentTrack.id, 'media-4', 'Non-downloaded song must remain blocked while offline');
    assert.ok(env.toasts.some((t) => t.msg.includes('is not downloaded for offline playback')));
});

test('Player offline gating: fails closed when both offlineStore and dtunesIsOfflineTrack are absent', async () => {
    const env = loadPlayer({ isOffline: true, hasStore: false, desktopDownloaded: null });
    const track = { id: 'cloud-only', name: 'Cloud Only', artist: 'A', url: 'https://cdn/cloud.mp4' };

    await env.player.playDirect(track);
    assert.equal(env.state.currentTrack, null);
    assert.equal(env.audio.playCalls, 0);
    assert.ok(env.toasts.some((t) => t.msg.includes('is not downloaded for offline playback')));
});

test('Player offline gating: next and prev navigate desktop-downloaded tracks and skip uncached tracks', async () => {
    const env = loadPlayer({
        isOffline: true,
        hasStore: false,
        desktopDownloaded: ['d1', 'd3']
    });
    const t1 = { id: 'd1', name: 'Desk 1', artist: 'A', url: 'dtunes-media://track/d1', isOffline: true };
    const t2 = { id: 'cloud-2', name: 'Cloud 2', artist: 'B', url: 'https://cdn/2.mp4' };
    const t3 = { id: 'd3', name: 'Desk 3', artist: 'C', url: 'https://cdn/3.mp4' };

    env.state.queue = [t1, t2, t3];
    env.state.idx = 0;
    env.audio.currentTime = 0;

    env.player.next();
    await new Promise((r) => setImmediate(r));
    assert.equal(env.state.idx, 2, 'next() skips non-downloaded track and plays desktop download');
    assert.equal(env.state.currentTrack.id, 'd3');

    env.audio.currentTime = 0;
    env.player.prev();
    await new Promise((r) => setImmediate(r));
    assert.equal(env.state.idx, 0, 'prev() skips non-downloaded track and returns to desktop download');
    assert.equal(env.state.currentTrack.id, 'd1');
});

test('Player offline error recovery: falls back to dtunesOfflineUrl for desktop downloads while offline', async () => {
    const env = loadPlayer({
        isOffline: true,
        hasStore: false,
        desktopDownloaded: ['saavn-desk-9']
    });
    env.state.currentTrack = { id: 'local-9', saavn_id: 'saavn-desk-9', name: 'Desk 9', artist: 'A', url: 'https://cdn/9.mp4' };
    env.state.playing = true;
    env.audio.currentTime = 42;
    env.audio.error = { code: 2 };

    await env.audio.dispatch('error');
    assert.equal(env.audio.src, 'dtunes-media://track/saavn-desk-9', 'Recovery switches to desktop offline URL');
    assert.equal(env.state.playing, true, 'Desktop track is not paused as an online stream');
    assert.equal(env.audio.playCalls, 1);

    // Non-downloaded track still pauses gracefully while offline
    env.state.currentTrack = { id: 'cloud-10', name: 'Cloud 10', artist: 'B', url: 'https://cdn/10.mp4' };
    env.state.playing = true;
    env.audio.pauseCalls = 0;
    await env.audio.dispatch('error');
    assert.equal(env.state.playing, false);
    assert.equal(env.audio.pauseCalls, 1);
});

test('Player offline stall check: does not pause desktop-downloaded tracks on waiting/stalled while offline', async () => {
    const env = loadPlayer({
        isOffline: true,
        hasStore: false,
        desktopDownloaded: ['desk-stall']
    });
    env.state.currentTrack = { id: 'desk-stall', name: 'Desk Stall', artist: 'A', url: 'dtunes-media://track/desk-stall', isOffline: true };
    env.state.playing = true;

    await env.audio.dispatch('stalled');
    const desktopStallTimer = env.scheduledTimers.find((t) => !t.cleared && t.ms === 1800);
    assert.ok(desktopStallTimer, 'Stall check timer should be scheduled');
    desktopStallTimer.fn();
    assert.equal(env.state.playing, true, 'Desktop download must keep playing on stall while offline');
    assert.equal(env.audio.pauseCalls, 0);

    // Non-downloaded track is paused when stall timer fires offline
    env.state.currentTrack = { id: 'cloud-stall', name: 'Cloud Stall', artist: 'B', url: 'https://cdn/stall.mp4' };
    env.state.playing = true;
    await env.audio.dispatch('waiting');
    const cloudStallTimer = [...env.scheduledTimers].reverse().find((t) => !t.cleared && t.ms === 1800);
    assert.ok(cloudStallTimer);
    cloudStallTimer.fn();
    assert.equal(env.state.playing, false, 'Non-downloaded track must pause on stall while offline');
    assert.equal(env.audio.pauseCalls, 1);
});

