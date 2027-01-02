const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const apiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'api.js'), 'utf8');
const offlineSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline.js'), 'utf8');
const offlineMediaSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'offline-media.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const desktopSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const playerSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');

function createOfflineMediaSandbox(options = {}) {
    const env = createTestEnvironment();
    env.window.isDTunesDesktop = options.isDesktop !== undefined ? options.isDesktop : true;
    env.window.electronAPI = env.window.isDTunesDesktop ? {} : undefined;
    env.window.songStore = options.songStore || { get: () => null, add: () => null };
    env.window.offlineStore = options.offlineStore || {
        list: async () => [],
        download: async () => ({}),
        remove: async () => true,
        isDownloaded: () => false
    };

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        navigator: {
            userAgent: options.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/30.0.0',
            maxTouchPoints: options.maxTouchPoints || 0,
            onLine: options.onLine !== false
        },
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
        URL
    });

    vm.runInContext(offlineMediaSource, context);
    return { env, context, offlineMedia: context.window.offlineMedia, collectionOffline: context.window.collectionOffline };
}

function registerMemoryProvider(offlineMedia, initialTracks = []) {
    const map = new Map();
    for (const t of initialTracks) {
        map.set(String(t.id), { ...t });
    }
    const removedIds = [];
    const provider = {
        name: 'memory-test',
        priority: 100,
        supported() {
            return true;
        },
        isAvailable(id) {
            return map.has(String(id));
        },
        async listTracks() {
            return Array.from(map.values());
        },
        async download(song) {
            const id = String(song.id || song.saavn_id);
            const rec = { ...song, id, size: song.size || 1024 };
            map.set(id, rec);
            return rec;
        },
        async remove(id) {
            const key = String(id);
            removedIds.push(key);
            return map.delete(key);
        },
        async resolvePlayUrl(id) {
            return map.has(String(id)) ? `offline://${id}` : null;
        }
    };
    offlineMedia.registerProvider('memory-test', provider);
    return { map, removedIds, provider };
}

test('Solution 1: Unified offline banner in index.html has platform badge, Open Library shortcut, and Liked Songs offline controls', () => {
    assert.match(indexHtml, /id="offline-mode-banner"/, 'index.html owns #offline-mode-banner');
    assert.match(indexHtml, /id="offline-mode-platform-badge"/, 'offline banner has dynamic platform badge element');
    assert.match(indexHtml, /data-action="ui\.switchView"\s+data-arg="library"[\s\S]*?Open Library/, 'offline banner includes Open Library shortcut');
    assert.match(indexHtml, /Check Connection/, 'offline banner retains Check Connection button');
    assert.match(indexHtml, /id="liked-offline-controls"[^>]*data-offline-feature="true"/,
        'Library Liked Songs tab has offline download controls gated by data-offline-feature');
    assert.match(indexHtml, /data-action="ui\.toggleLikedSongsDownload"/, 'Liked Songs download button calls toggleLikedSongsDownload');
});

test('Solution 1: desktop.js sets dynamic platform badge for Windows Desktop vs iOS', () => {
    assert.match(desktopSource, /function updateOfflinePlatformBadge\(\)/, 'desktop.js defines updateOfflinePlatformBadge');
    assert.match(desktopSource, /badge\.textContent = 'Windows Desktop'/, 'platform badge renders Windows Desktop on desktop');
    assert.match(desktopSource, /badge\.textContent = 'iOS'/, 'platform badge renders iOS on iOS');
    assert.match(desktopSource, /updateOfflinePlatformBadge\(\);/, 'desktop.js invokes updateOfflinePlatformBadge');
});

test('Solution 1: collectionOffline.pruneMixPins removes stale daily mixes while preserving shared and explicit tracks', async () => {
    const { offlineMedia, collectionOffline } = createOfflineMediaSandbox({ isDesktop: true });
    const tracks = [
        { id: 't_shared', name: 'Shared Track', artist: 'Artist 1', url: 'https://cdn.example.com/shared.mp4' },
        { id: 't_explicit', name: 'Explicit Track', artist: 'Artist 2', url: 'https://cdn.example.com/explicit.mp4' },
        { id: 't_stale_only', name: 'Stale Only Track', artist: 'Artist 3', url: 'https://cdn.example.com/stale.mp4' },
        { id: 't_discover', name: 'Discover Track', artist: 'Artist 4', url: 'https://cdn.example.com/discover.mp4' }
    ];
    const { map, removedIds } = registerMemoryProvider(offlineMedia, [tracks[1]]);

    // Mark t_explicit as explicitly downloaded by user
    collectionOffline.markExplicitTrack('t_explicit');
    // Pin a user playlist containing t_shared
    await collectionOffline.pinAndDownload('playlist:Favorites', { type: 'playlist', name: 'Favorites', songs: [tracks[0]] });
    // Pin a Discover Mix (must NOT be pruned when prefix='mix:daily:')
    await collectionOffline.pinAndDownload('mix:discover-weekly', { type: 'mix', name: 'Discover Weekly', songs: [tracks[3]] });
    // Pin an old daily mix containing t_shared, t_explicit, and t_stale_only
    await collectionOffline.pinAndDownload('mix:daily:old-mix', { type: 'mix', name: 'Old Mix', songs: [tracks[0], tracks[1], tracks[2]] });
    // Pin a current daily mix
    await collectionOffline.pinAndDownload('mix:daily:fresh-mix', { type: 'mix', name: 'Fresh Mix', songs: [tracks[0]] });

    const result = await collectionOffline.pruneMixPins(['mix:daily:fresh-mix'], { prefix: 'mix:daily:' });
    assert.deepEqual(result.prunedKeys, ['mix:daily:old-mix'], 'Only stale daily mix key should be pruned');
    assert.equal(result.prunedPins, 1);
    assert.equal(collectionOffline.isPinned('mix:daily:old-mix'), false, 'Stale daily mix pin removed');
    assert.equal(collectionOffline.isPinned('mix:daily:fresh-mix'), true, 'Active daily mix pin kept');
    assert.equal(collectionOffline.isPinned('mix:discover-weekly'), true, 'Discover mix pin kept');
    assert.equal(collectionOffline.isPinned('playlist:Favorites'), true, 'Playlist pin kept');

    assert.equal(map.has('t_stale_only'), false, 'Orphaned stale-only track should be deleted');
    assert.ok(removedIds.includes('t_stale_only'), 'Provider remove called for orphaned track');
    assert.equal(map.has('t_shared'), true, 'Shared track still pinned by Favorites/fresh-mix must be preserved');
    assert.equal(map.has('t_explicit'), true, 'Explicitly downloaded track must be preserved');
    assert.equal(map.has('t_discover'), true, 'Discover mix track must be preserved');
});

test('Solution 1: ai-hub renders inline X/Y offline badge, accurate copy, and Daily Mix download controls on supported platforms', async () => {
    const env = createTestEnvironment();
    const future = new Date(Date.now() + 6 * 3600000).toISOString();
    env.localStorage.setItem('dtunes_daily_mixes_cache_v1', JSON.stringify({
        userId: 'user-1',
        dateKey: '2026-01-01',
        generatedAt: new Date(Date.now() - 3600000).toISOString(),
        expiresAt: future,
        playlists: [{
            categoryTitle: 'Late Night Chill',
            title: 'Late Night Chill',
            description: 'Smooth nocturnal tracks',
            styleIndex: 0,
            songs: [
                { id: 'm1', name: 'Mix Song A', artist: 'Artist A', img: 'https://cdn.example.com/a.jpg', url: 'https://cdn.example.com/a.mp4' },
                { id: 'm2', name: 'Mix Song B', artist: 'Artist B', img: 'https://cdn.example.com/b.jpg', url: 'https://cdn.example.com/b.mp4' }
            ]
        }]
    }));

    const songStore = { songs: new Map(), add: (s) => { const k = `song:${s.id}`; songStore.songs.set(k, s); return k; }, get: (k) => songStore.songs.get(k) };
    env.window.songStore = songStore;
    env.window.isDTunesDesktop = true;
    env.window.electronAPI = {};
    env.window.__dtunesIsOffline = () => true;
    env.window.__dtunesIsOnline = () => false;
    env.window.offlineMedia = {
        isPlatformSupported: () => true,
        isAvailable: (song) => String(typeof song === 'object' ? song.id : song) === 'm1',
        listTracks: async () => [{ id: 'm1', name: 'Mix Song A', artist: 'Artist A' }],
        onChange: () => () => {}
    };
    env.window.collectionOffline = {
        getState: () => ({ pinned: false, status: 'idle', total: 2, completed: 1, failed: 0, canRetry: false }),
        onChange: () => () => {},
        pruneMixPins: async () => ({ prunedPins: 0, removedTracks: 0, preservedTracks: 0, prunedKeys: [] })
    };
    env.window.dverse = { getSession: async () => ({ user: { id: 'user-1' } }) };

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
        FALLBACK_ART: 'assets/DTunes.svg',
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] },
        songStore,
        ui: { createCard: (song) => `<div class="scroll-card">${song.name}</div>` },
        utils: { escapeHtml: (s) => String(s ?? ''), deduplicateSongs: (arr) => arr || [] },
        player: { playDirect: () => {} },
        jiosaavnAPI: { searchSongs: async () => [] }
    });
    vm.runInContext(aiHubSource, context);

    await context.window.aiHome.renderAIHome();

    const html = env.document.getElementById('ai-hub-container').innerHTML;
    assert.ok(html.includes('Downloaded mixes play offline. Other cached mixes require a connection.'),
        'Offline Home displays accurate mix availability copy');
    assert.ok(html.includes('1/2 offline'), 'Daily Mix header displays accurate 1/2 offline badge');
    assert.ok(html.includes('data-mix-offline-controls="mix:daily:late-night-chill"'),
        'Daily Mix header includes compact offline download controls bound to stable mix:daily:<slug> key');
    assert.equal(html.includes('Available offline'), false, 'Misleading "Available offline" subtitle is removed');
});

test('Solution 1: Discover mixes pass stable mix:<key> collectionKey to openGeneratedPlaylist', () => {
    assert.match(searchSource, /collectionKey:\s*`mix:\$\{key\}`/, 'openDiscoverMix passes mix:<key> collectionKey');
    assert.match(searchSource, /collectionType:\s*'mix'/, 'openDiscoverMix passes collectionType mix');
    assert.match(uiSource, /const explicitKey = options && typeof options\.collectionKey === 'string'/,
        'openGeneratedPlaylist reads options.collectionKey to enable #playlist-offline-controls');
    assert.match(uiSource, /if \(explicitKey\) \{\s*ui\.updatePlaylistDownloadUI\(\);/,
        'openGeneratedPlaylist binds #playlist-offline-controls when explicitKey is provided');
});

test('Solution 2: normalizeSong extracts artistId and artistIds, and offline metadata persists relational fields', () => {
    const context = vm.createContext({
        window: {},
        console: { warn: () => {}, log: () => {}, error: () => {} },
        utils: {
            decodeHtml: (s) => String(s ?? ''),
            formatTime: (s) => String(s ?? '')
        },
        sanitizeImageUrl: (u) => String(u ?? ''),
        FALLBACK_ART: 'assets/DTunes.svg',
        URL,
        Array,
        Object,
        String,
        Number,
        Set,
        Map,
        RegExp,
        Math,
        Date,
        JSON,
        Promise,
        fetch: async () => ({ ok: false }),
        AbortController: globalThis.AbortController,
        setTimeout,
        clearTimeout
    });
    const jiosaavnAPI = vm.runInContext(`${apiSource}\njiosaavnAPI;`, context);
    const normalized = jiosaavnAPI.normalizeSong({
        id: 'song_42',
        name: 'Midnight Echo',
        duration: 210,
        year: '2025',
        album: { id: 'alb_99', name: 'Night Tapes' },
        artists: {
            primary: [
                { id: 'art_1', name: 'Nova' },
                { id: 'art_2', name: 'Echo' }
            ],
            featured: [
                { id: 'art_2', name: 'Echo' },
                { id: 'art_3', name: 'Pulse' }
            ]
        },
        image: [{ quality: '500x500', url: 'https://cdn.example.com/art.jpg' }],
        downloadUrl: [{ quality: '320kbps', url: 'https://cdn.example.com/song.mp4' }]
    });

    assert.equal(normalized.albumId, 'alb_99');
    assert.equal(normalized.album, 'Night Tapes');
    assert.equal(normalized.artistId, 'art_1');
    assert.deepEqual(Array.from(normalized.artistIds), ['art_1', 'art_2', 'art_3']);
    assert.equal(normalized.year, '2025');

    // Verify offline.js metaFromSong and desktop.js persist relational fields
    assert.match(offlineSource, /albumId,/, 'offline.js metaFromSong persists albumId');
    assert.match(offlineSource, /artistId,/, 'offline.js metaFromSong persists artistId');
    assert.match(offlineSource, /artistIds,/, 'offline.js metaFromSong persists artistIds');
    assert.match(desktopSource, /extractTrackRelationalMeta/, 'desktop.js extracts relational metadata for downloads');
});

test('Solution 2: collectionOffline pin helpers and offlineMedia.resolveAlbum/resolveArtist/resolveSong work offline', async () => {
    const songStoreMap = new Map([
        ['cached_only_1', { id: 'cached_only_1', name: 'Cached Song', artist: 'Cached Artist' }]
    ]);
    const { offlineMedia, collectionOffline } = createOfflineMediaSandbox({
        isDesktop: true,
        songStore: { get: (id) => songStoreMap.get(String(id)) || null }
    });

    const tracks = [
        { id: 's1', name: 'Track One', artist: 'Nova, Echo', artistId: 'art_1', artistIds: ['art_1', 'art_2'], album: 'Night Tapes', albumId: 'alb_99', year: '2025', img: 'https://cdn.example.com/a1.jpg' },
        { id: 's2', name: 'Track Two', artist: 'Nova', artistId: 'art_1', artistIds: ['art_1'], album: 'Night Tapes', albumId: 'alb_99', year: '2025', img: 'https://cdn.example.com/a1.jpg' },
        { id: 's3', name: 'Legacy Track', artist: 'Legacy Band', album: 'Legacy Album', img: 'https://cdn.example.com/leg.jpg' }
    ];
    registerMemoryProvider(offlineMedia, tracks);

    // Pin album with explicit order [s2, s1]
    await collectionOffline.pinAndDownload('album:alb_99', { type: 'album', name: 'Night Tapes', songs: [tracks[1], tracks[0]] });

    // Verify getPin & getPinsByType
    const pin = collectionOffline.getPin('album:alb_99');
    assert.ok(pin, 'getPin returns pinned album metadata');
    assert.equal(pin.name, 'Night Tapes');
    assert.equal(collectionOffline.getPinsByType('album').length, 1, 'getPinsByType filters by type');

    // resolveAlbum uses pinned track order
    const resolvedAlbum = await offlineMedia.resolveAlbum('alb_99');
    assert.ok(resolvedAlbum, 'resolveAlbum resolves pinned album');
    assert.equal(resolvedAlbum.name, 'Night Tapes');
    assert.equal(resolvedAlbum.isOfflineResolved, true);
    assert.deepEqual(Array.from(resolvedAlbum.songs.map((s) => s.id)), ['s2', 's1'], 'resolveAlbum preserves pinned track order');

    // resolveAlbum falls back to legacy album name when albumId is empty
    const legacyAlbum = await offlineMedia.resolveAlbum('', { fallbackName: 'Legacy Album' });
    assert.ok(legacyAlbum, 'resolveAlbum falls back to legacy album name');
    assert.equal(legacyAlbum.songs.length, 1);
    assert.equal(legacyAlbum.songs[0].id, 's3');

    // resolveAlbum returns null when no downloaded tracks match
    assert.equal(await offlineMedia.resolveAlbum('missing_alb'), null);

    // resolveArtist matches artistId and artistIds and groups albums
    const resolvedArtist = await offlineMedia.resolveArtist('art_2', 'Echo');
    assert.ok(resolvedArtist, 'resolveArtist matches featured artist via artistIds');
    assert.equal(resolvedArtist.songs.length, 1);
    assert.equal(resolvedArtist.songs[0].id, 's1');
    assert.equal(resolvedArtist.albums.length, 1);
    assert.equal(resolvedArtist.albums[0].id, 'alb_99');

    // resolveArtist falls back to legacy artist name
    const legacyArtist = await offlineMedia.resolveArtist('', 'Legacy Band');
    assert.ok(legacyArtist, 'resolveArtist falls back to legacy artist name');
    assert.equal(legacyArtist.songs.length, 1);
    assert.equal(legacyArtist.songs[0].id, 's3');

    // resolveSong resolves downloaded tracks and does not return non-downloaded cached-only tracks
    const resolvedDownloaded = await offlineMedia.resolveSong('s1');
    assert.equal(resolvedDownloaded.name, 'Track One');
    assert.equal(await offlineMedia.resolveSong('cached_only_1'), null, 'Non-downloaded songStore entry must not resolve as offline-playable');
    assert.equal(await offlineMedia.resolveSong('nonexistent'), null);
});

test('Solution 2: ui.js and player.js wire offlineMedia entity resolvers for albums, artists, songs, and queue actions', () => {
    assert.match(uiSource, /facade\.resolveAlbum\(/, 'ui.openAlbum uses offlineMedia.resolveAlbum');
    assert.match(uiSource, /facade\.resolveArtist\(/, 'ui.openArtist uses offlineMedia.resolveArtist');
    assert.match(uiSource, /facade\.resolveSong\(/, 'ui.openSharedSong uses offlineMedia.resolveSong');
    assert.match(playerSource, /facade\.resolveAlbum\(/, 'player album queue actions use offlineMedia.resolveAlbum');
    assert.match(playerSource, /facade\.resolveArtist\(/, 'playContext artist uses offlineMedia.resolveArtist');
});
