const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const apiSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'api.js'), 'utf8');
const offlineSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline.js'), 'utf8');
const playerSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const desktopSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');
const offlineManagerSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline-manager.js'), 'utf8');
const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

function makeElement(id = '') {
    const classes = new Set();
    return {
        id,
        textContent: '',
        innerHTML: '',
        src: '',
        style: {},
        onclick: null,
        attrs: new Map(),
        setAttribute(k, v) { this.attrs.set(k, String(v)); },
        getAttribute(k) { return this.attrs.get(k) || null; },
        classList: {
            add: (...cs) => cs.forEach(c => classes.add(c)),
            remove: (...cs) => cs.forEach(c => classes.delete(c)),
            contains: (c) => classes.has(c),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classes.has(c)) classes.delete(c); else classes.add(c);
                } else if (force) classes.add(c); else classes.delete(c);
            }
        }
    };
}

function createRuntime({ isOffline = true, webDownloads = [], desktopDownloads = [] } = {}) {
    const elements = new Map();
    const ensureEl = (id) => {
        if (!elements.has(id)) elements.set(id, makeElement(id));
        return elements.get(id);
    };
    [
        'audio-el', 'view-playlist', 'playlist-view-title', 'playlist-view-count',
        'pl-view-art', 'playlist-custom-actions', 'playlist-songs-list',
        'playlist-play-all', 'playlist-play-next', 'playlist-add-queue',
        'playlist-btn-edit', 'playlist-btn-delete', 'playlist-ai-report-btn',
        'view-album', 'album-view-title', 'album-view-artist', 'album-view-meta',
        'album-offline-notice', 'album-view-art', 'album-hero-ambient', 'album-songs-list',
        'album-play-all', 'album-play-next', 'album-add-queue',
        'view-artist', 'artist-view-name', 'artist-view-subtitle', 'artist-offline-notice',
        'artist-view-avatar', 'artist-hero-bg', 'artist-top-songs-list', 'artist-albums-grid',
        'artist-follow-btn', 'artist-follow-text', 'artist-play-all', 'artist-add-queue',
        'view-search', 'library-songs', 'full-liked-list', 'library-liked-artists',
        'full-artists-grid', 'library-history'
    ].forEach(ensureEl);
    elements.get('album-offline-notice').classList.add('hidden');
    elements.get('artist-offline-notice').classList.add('hidden');
    elements.get('view-playlist').classList.add('hidden');
    elements.get('view-search').classList.add('hidden');

    const storage = new Map();
    const localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => { storage.set(k, String(v)); },
        removeItem: (k) => { storage.delete(k); }
    };

    const songsMap = new Map();
    let songCounter = 0;
    const songStore = {
        songs: songsMap,
        add(song) {
            if (!song) return null;
            const id = song.id ? `song:${song.id}` : `song_${songCounter++}`;
            songsMap.set(id, song);
            return id;
        },
        get(id) { return songsMap.get(id); },
        set(id, song) { songsMap.set(id, song); },
        getByTrackId(trackId) {
            for (const s of songsMap.values()) {
                if (s && String(s.id ?? s.saavn_id ?? '') === String(trackId)) return s;
            }
            return null;
        }
    };

    const state = {
        quality: 'high',
        queue: [],
        userQueue: [],
        idx: -1,
        playing: false,
        loading: false,
        loaded: false,
        shuffle: false,
        repeat: 0,
        volume: 1,
        currentTrack: null,
        likedIds: [],
        libraryIds: [],
        likedArtists: [],
        playHistory: [],
        playlists: {},
        playlistStyles: {},
        dislikedSongs: []
    };

    const toasts = [];
    const networkCalls = [];
    const playedTracks = [];
    const desktopIds = new Set(desktopDownloads.map(d => String(d.id)));

    const win = {
        __dtunesIsOffline: () => isOffline,
        __dtunesIsOnline: () => !isOffline,
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        dtunesOfflineList: () => desktopDownloads.map(d => ({ ...d })),
        dtunesIsOfflineTrack: (id) => desktopIds.has(String(id)),
        dtunesOfflineUrl: (id) => `dtunes-media://track/${encodeURIComponent(String(id))}`,
        matchMedia: () => ({ matches: false }),
        location: { protocol: 'https:', hostname: 'tunes.d-verse.in', pathname: '/', search: '' }
    };

    const audioEl = elements.get('audio-el');
    audioEl.play = async () => {};
    audioEl.pause = () => {};
    audioEl.load = () => {};
    audioEl.addEventListener = () => {};
    audioEl.removeEventListener = () => {};
    audioEl.duration = 200;
    audioEl.currentTime = 0;

    const sandbox = {
        window: win,
        navigator: { onLine: !isOffline, userAgent: 'Mozilla/5.0' },
        document: {
            getElementById: (id) => elements.get(id) || null,
            querySelectorAll: () => [],
            querySelector: () => null,
            createElement: (tag) => makeElement(tag),
            addEventListener: () => {},
            body: makeElement('body'),
            documentElement: { style: { setProperty: () => {} } }
        },
        localStorage,
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        requestAnimationFrame: (fn) => fn(),
        crypto: globalThis.crypto,
        Blob: globalThis.Blob,
        Audio: function Audio() {
            return {
                play: async () => {},
                pause: () => {},
                load: () => {},
                addEventListener: () => {},
                removeEventListener: () => {},
                setAttribute: () => {},
                removeAttribute: () => {},
                src: '',
                preload: ''
            };
        },
        URL: { createObjectURL: (b) => `blob:dtunes/${b.size}`, revokeObjectURL: () => {} },
        AbortController: globalThis.AbortController,
        fetch: async (url) => {
            networkCalls.push(String(url));
            throw new Error(`Unexpected network fetch while offline: ${url}`);
        },
        FALLBACK_ART: 'DTunes.svg',
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        utils: {
            decodeHtml: (s) => String(s ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"'),
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? '').replace(/'/g, "\\'"),
            deduplicateSongs: (arr) => arr,
            areDuplicateTracks: () => false,
            formatRelativeTime: () => 'now'
        },
        state,
        songStore,
        persist: { save: () => {} },
        cloudLibrary: { setLiked: () => {}, setLibrary: () => {}, deletePlaylist: () => {}, savePlaylist: () => {} },
        deviceMode: { isMobileUI: () => false },
        updateMarquees: () => {},
        primeNextTrack: () => {},
        Map, Set, Date, JSON, Math, Number, String, Object, Array, Error, Promise, RegExp, Boolean,
        Uint8Array, ArrayBuffer, isNaN, parseInt
    };
    win.window = win;

    const ctx = vm.createContext(sandbox);
    vm.runInContext(apiSrc, ctx, { filename: 'api.js' });
    vm.runInContext(offlineSrc, ctx, { filename: 'offline.js' });
    vm.runInContext(playerSrc, ctx, { filename: 'player.js' });
    vm.runInContext(uiSrc, ctx, { filename: 'ui.js' });

    // Seed web offlineStore in-memory metadata when provided
    const store = ctx.window.offlineStore;
    const origList = store.list;
    const origListSync = store.listSync;
    const origIsDownloaded = store.isDownloaded;
    const webMap = new Map(webDownloads.map(d => [String(d.id), { ...d, source: 'offline' }]));
    if (webDownloads.length > 0) {
        store.list = async () => Array.from(webMap.values());
        store.listSync = () => Array.from(webMap.values());
        store.isDownloaded = (id) => webMap.has(String(id)) || origIsDownloaded(id);
        store.getMetaSync = (id) => webMap.get(String(id)) || null;
        store.getPlayUrl = async (id) => (webMap.has(String(id)) ? `blob:offline/${id}` : null);
    }

    // Wrap jiosaavnAPI.getSong and fetchWithRetry to track any live calls
    const origGetSong = ctx.window.jiosaavnAPI.getSong;
    const origFetchWithRetry = ctx.window.jiosaavnAPI.fetchWithRetry;
    ctx.window.jiosaavnAPI.getSong = async (id, opts) => {
        networkCalls.push(`getSong:${id}`);
        return origGetSong(id, opts);
    };
    ctx.window.jiosaavnAPI.fetchWithRetry = async (url, retries) => {
        networkCalls.push(`fetchWithRetry:${url}`);
        return origFetchWithRetry(url, retries);
    };

    // Spy on ui.showToast, ui.switchView, ui.renderQueue, player.playDirect
    const viewsSwitched = [];
    ctx.window.ui.showToast = (msg, type = 'info') => { toasts.push({ msg, type }); };
    ctx.window.ui.switchView = (v) => { viewsSwitched.push(v); };
    ctx.window.ui.renderQueue = () => {};
    ctx.window.ui.renderPlaylists = () => {};
    ctx.window.ui.updateMetadata = () => {};
    ctx.window.player.playDirect = (track) => { playedTracks.push(track); };

    return {
        ctx,
        state,
        songStore,
        elements,
        toasts,
        networkCalls,
        playedTracks,
        viewsSwitched,
        api: ctx.window.jiosaavnAPI,
        offlineStore: store,
        resolver: ctx.window.localTrackResolver,
        player: ctx.window.player,
        ui: ctx.window.ui,
        playContext: ctx.window.playContext
    };
}

test('Requirement 1: jiosaavnAPI.normalizeSong preserves album, albumId, artistId, and artistIds', () => {
    const { api } = createRuntime({ isOffline: false });
    const normalized = api.normalizeSong({
        id: 'trk-1',
        name: 'Blinding Lights &amp; More',
        album: { id: 'alb-after-hours', name: 'After Hours &amp; Deluxe' },
        artists: {
            primary: [{ id: 'art-weeknd', name: 'The Weeknd' }],
            featured: [{ id: 'art-daft', name: 'Daft Punk' }]
        },
        image: [{ url: 'https://img/50.jpg' }, { url: 'https://img/150.jpg' }, { url: 'https://img/500.jpg' }],
        downloadUrl: [{ url: 'https://cdn/1.mp4' }, { url: 'https://cdn/320.mp4' }],
        duration: 200
    });

    assert.equal(normalized.id, 'trk-1');
    assert.equal(normalized.album, 'After Hours & Deluxe');
    assert.equal(normalized.albumId, 'alb-after-hours');
    assert.equal(normalized.artistId, 'art-weeknd');
    assert.deepEqual(Array.from(normalized.artistIds), ['art-weeknd', 'art-daft']);
});

test('Requirement 2: offlineStore, desktop.js, and main.js persist album, albumId, artistId, and artistIds', async () => {
    const plain = new Uint8Array(512).fill(42);
    const { offlineStore, ctx } = createRuntime({ isOffline: false });
    ctx.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => plain.buffer.slice(0)
    });
    await offlineStore.init();

    const saved = await offlineStore.download({
        id: 'dl-1',
        name: 'Heartless',
        artist: 'The Weeknd',
        album: 'After Hours',
        albumId: 'alb-after-hours',
        artistId: 'art-weeknd',
        artistIds: ['art-weeknd', 'art-metro'],
        duration: 198,
        url: 'https://cdn.example.com/heartless.mp4'
    });

    assert.equal(saved.album, 'After Hours');
    assert.equal(saved.albumId, 'alb-after-hours');
    assert.equal(saved.artistId, 'art-weeknd');
    assert.deepEqual(Array.from(saved.artistIds), ['art-weeknd', 'art-metro']);

    const syncList = offlineStore.listSync();
    assert.equal(syncList.length, 1);
    assert.equal(syncList[0].albumId, 'alb-after-hours');

    // Verify offline-manager.js passes collection IDs to electronAPI.downloadTrack
    assert.match(offlineManagerSrc, /albumId:\s*rawAlbumId/);
    assert.match(offlineManagerSrc, /artistId,/);
    assert.match(offlineManagerSrc, /artistIds,/);

    // Verify main.js handleDownloadTrack persists collection IDs
    assert.match(mainSrc, /albumId:\s*normalizedAlbumId/);
    assert.match(mainSrc, /artistId:\s*normalizedArtistId/);
    assert.match(mainSrc, /artistIds:\s*normalizedArtistIds/);
});

test('Requirements 3 & 4: Liked Songs string IDs resolve from offlineStore and dtunesOfflineList without network calls', async () => {
    const webTrack = {
        id: 'web-1',
        name: 'Blinding Lights',
        artist: 'The Weeknd',
        album: 'After Hours',
        albumId: 'alb-ah',
        artistId: 'art-wk',
        duration: 200,
        img: 'https://img/bl.jpg'
    };
    const desktopTrack = {
        id: 'desk-1',
        name: 'Save Your Tears',
        artist: 'The Weeknd',
        album: 'After Hours',
        albumId: 'alb-ah',
        artistId: 'art-wk',
        duration: 215,
        img: 'dtunes-media://art/desk-1'
    };

    const rt = createRuntime({
        isOffline: true,
        webDownloads: [webTrack],
        desktopDownloads: [desktopTrack]
    });
    rt.state.likedIds = ['web-1', 'desk-1'];

    // ui.renderLibraryLists resolves both without unresolved prompt
    rt.ui.renderLibraryLists();
    const likedHtml = rt.elements.get('full-liked-list').innerHTML;
    assert.ok(likedHtml.includes('Blinding Lights'));
    assert.ok(likedHtml.includes('Save Your Tears'));
    assert.equal(likedHtml.includes('Some liked songs need details'), false);

    // ui.openPlaylist('Liked Songs') resolves without network calls
    await rt.ui.openPlaylist('Liked Songs');
    const plHtml = rt.elements.get('playlist-songs-list').innerHTML;
    assert.ok(plHtml.includes('Blinding Lights'));
    assert.ok(plHtml.includes('Save Your Tears'));
    assert.equal(plHtml.includes('Not downloaded'), false);
    assert.equal(rt.networkCalls.length, 0);

    // ui.playPlaylist('Liked Songs') plays immediately offline
    await rt.ui.playPlaylist('Liked Songs');
    assert.equal(rt.playedTracks.length, 1);
    assert.equal(rt.playedTracks[0].id, 'web-1');
    assert.equal(rt.state.queue.length, 2);

    // addPlaylistNext and addPlaylistToQueue work offline
    await rt.player.addPlaylistNext('Liked Songs');
    assert.equal(rt.state.userQueue.length, 2);
    await rt.player.addPlaylistToQueue('Liked Songs');
    assert.equal(rt.state.userQueue.length, 4);
    assert.equal(rt.networkCalls.length, 0);
});

test('Requirement 5: player.likeSong resolves track from offline stores before saving bare string ID', () => {
    const rt = createRuntime({
        isOffline: true,
        webDownloads: [{
            id: 'off-like-1',
            name: 'In Your Eyes',
            artist: 'The Weeknd',
            album: 'After Hours',
            albumId: 'alb-ah',
            artistId: 'art-wk',
            duration: 237
        }]
    });

    rt.player.likeSong('off-like-1');
    assert.equal(rt.state.likedIds.length, 1);
    assert.equal(typeof rt.state.likedIds[0], 'object');
    assert.equal(rt.state.likedIds[0].id, 'off-like-1');
    assert.equal(rt.state.likedIds[0].name, 'In Your Eyes');
});

test('Requirements 6 & 7: ui.openAlbum synthesizes offline view by albumId and legacy album name, and handles empty state', async () => {
    const rt = createRuntime({
        isOffline: true,
        webDownloads: [
            { id: 't1', name: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours', albumId: 'alb-ah', artistId: 'art-wk', duration: 200, img: 'https://img/ah.jpg' },
            { id: 't2', name: 'Heartless', artist: 'The Weeknd', album: 'After Hours', albumId: 'alb-ah', artistId: 'art-wk', duration: 198, img: 'https://img/ah.jpg' },
            // Legacy download without albumId
            { id: 't3', name: 'Starboy', artist: 'The Weeknd', album: 'Starboy', duration: 230, img: 'https://img/sb.jpg' }
        ]
    });

    // Match by albumId
    await rt.ui.openAlbum('alb-ah');
    assert.equal(rt.networkCalls.length, 0);
    assert.equal(rt.elements.get('album-view-title').textContent, 'After Hours');
    assert.equal(rt.elements.get('album-offline-notice').classList.contains('hidden'), false);
    assert.ok(rt.elements.get('album-view-meta').textContent.includes('2 downloaded tracks'));
    assert.ok(rt.elements.get('album-songs-list').innerHTML.includes('Blinding Lights'));
    assert.ok(rt.elements.get('album-songs-list').innerHTML.includes('Heartless'));
    assert.equal(rt.elements.get('album-songs-list').innerHTML.includes('animate-spin'), false);

    // Play Album works offline
    rt.elements.get('album-play-all').onclick();
    assert.equal(rt.playedTracks.length, 1);
    assert.equal(rt.playedTracks[0].id, 't1');

    // Legacy match by album name fallback
    await rt.ui.openAlbum('unknown-id', 'Starboy');
    assert.ok(rt.elements.get('album-songs-list').innerHTML.includes('Starboy'));
    assert.equal(rt.networkCalls.length, 0);

    // Empty state clears spinner and offers Open Downloaded Songs
    await rt.ui.openAlbum('alb-missing', 'No Downloads Album');
    const emptyHtml = rt.elements.get('album-songs-list').innerHTML;
    assert.equal(emptyHtml.includes('animate-spin'), false);
    assert.ok(emptyHtml.includes('Open Downloaded Songs'));
    assert.equal(rt.networkCalls.length, 0);
});

test('Requirements 6 & 7: ui.openArtist synthesizes offline view using likedArtists metadata and always clears spinner', async () => {
    const rt = createRuntime({
        isOffline: true,
        webDownloads: [
            { id: 'a1', name: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours', albumId: 'alb-ah', artistId: 'art-wk', artistIds: ['art-wk'], duration: 200 },
            // Legacy download without artistId
            { id: 'a2', name: 'Kesariya', artist: 'Arijit Singh, Pritam', album: 'Brahmastra', duration: 268 }
        ]
    });
    rt.state.likedArtists = [
        { id: 'art-wk', name: 'The Weeknd', img: 'https://img/weeknd.jpg', type: 'artist' },
        { id: 'art-arijit', name: 'Arijit Singh', img: 'https://img/arijit.jpg', type: 'artist' }
    ];

    // Match by artistId
    await rt.ui.openArtist('art-wk');
    assert.equal(rt.networkCalls.length, 0);
    assert.equal(rt.elements.get('artist-view-name').textContent, 'The Weeknd');
    assert.equal(rt.elements.get('artist-view-avatar').src, 'https://img/weeknd.jpg');
    assert.equal(rt.elements.get('artist-offline-notice').classList.contains('hidden'), false);
    assert.ok(rt.elements.get('artist-top-songs-list').innerHTML.includes('Blinding Lights'));
    assert.equal(rt.elements.get('artist-top-songs-list').innerHTML.includes('animate-spin'), false);

    // Play Top Songs & Add to Queue work offline
    rt.elements.get('artist-play-all').onclick();
    assert.equal(rt.playedTracks[0].id, 'a1');
    rt.elements.get('artist-add-queue').onclick();
    assert.equal(rt.state.userQueue.length, 1);

    // Legacy match by artist name via likedArtists
    await rt.ui.openArtist('art-arijit');
    assert.equal(rt.elements.get('artist-view-name').textContent, 'Arijit Singh');
    assert.ok(rt.elements.get('artist-top-songs-list').innerHTML.includes('Kesariya'));

    // Empty state clears spinner and offers Open Downloaded Songs
    await rt.ui.openArtist('art-none', 'Unknown Artist');
    const emptyHtml = rt.elements.get('artist-top-songs-list').innerHTML;
    assert.equal(emptyHtml.includes('animate-spin'), false);
    assert.ok(emptyHtml.includes('Open Downloaded Songs'));
    assert.equal(rt.networkCalls.length, 0);
});

test('Requirement 8: addAlbumNext, addAlbumToQueue, and playContext work offline with zero network calls', async () => {
    const rt = createRuntime({
        isOffline: true,
        desktopDownloads: [
            { id: 'd1', name: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours', albumId: 'alb-ah', artistId: 'art-wk', duration: 200 },
            { id: 'd2', name: 'Save Your Tears', artist: 'The Weeknd', album: 'After Hours', albumId: 'alb-ah', artistId: 'art-wk', duration: 215 }
        ]
    });

    await rt.player.addAlbumNext('alb-ah');
    assert.equal(rt.state.userQueue.length, 2);
    assert.equal(rt.state.userQueue[0].id, 'd1');

    await rt.player.addAlbumToQueue('alb-ah');
    assert.equal(rt.state.userQueue.length, 4);

    await rt.playContext('artist', 'art-wk');
    assert.equal(rt.playedTracks.length, 1);
    assert.equal(rt.playedTracks[0].id, 'd1');

    // Empty offline playContext shows clear toast
    rt.toasts.length = 0;
    await rt.playContext('album', 'alb-missing');
    assert.ok(rt.toasts.some(t => /no downloaded tracks/i.test(t.msg)));
    assert.equal(rt.networkCalls.length, 0);
});

test('Error path in online openArtist clears loading spinner cleanly', async () => {
    const rt = createRuntime({ isOffline: false });
    await rt.ui.openArtist('art-fail', 'Broken Artist');
    const html = rt.elements.get('artist-top-songs-list').innerHTML;
    assert.equal(html.includes('animate-spin'), false);
    assert.ok(html.includes('data-inline-error="true"') && html.includes('Broken Artist'));
});
