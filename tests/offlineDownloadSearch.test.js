const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const apiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'api.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function createClassList(initial = []) {
    const classes = new Set(initial);
    return {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (name, force) => {
            if (force === undefined) {
                if (classes.has(name)) {
                    classes.delete(name);
                    return false;
                }
                classes.add(name);
                return true;
            }
            if (force) classes.add(name);
            else classes.delete(name);
            return Boolean(force);
        },
        contains: (name) => classes.has(name),
        toArray: () => Array.from(classes)
    };
}

function createElement(id, { classes = [], parent = null } = {}) {
    const listeners = new Map();
    let _innerHTML = '';
    const el = {
        id,
        value: '',
        textContent: '',
        parentElement: parent,
        children: [],
        classList: createClassList(classes),
        style: {},
        get innerHTML() {
            return _innerHTML;
        },
        set innerHTML(val) {
            _innerHTML = String(val ?? '');
            // Simulate real DOM behavior: overwriting innerHTML detaches child nodes
            if (el.children.length > 0) {
                el.children.forEach((child) => {
                    child._detached = true;
                });
                el.children = [];
            }
        },
        addEventListener: (type, fn) => {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        dispatchEvent: (event) => {
            const fns = listeners.get(event.type) || [];
            fns.forEach((fn) => fn(event));
        },
        blur: () => {},
        focus: () => {},
        contains: () => false,
        getAttribute: () => null,
        closest: (selector) => {
            let cur = el;
            while (cur) {
                if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) return cur;
                cur = cur.parentElement;
            }
            return null;
        },
        appendChild: (child) => {
            child.parentElement = el;
            child._detached = false;
            el.children.push(child);
            return child;
        }
    };
    return el;
}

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

function createHarness({
    offline = true,
    webTracks = [],
    desktopTracks = [],
    onlineFetch = null
} = {}) {
    let isOffline = offline;
    const webIds = new Set(webTracks.map((t) => String(t.id)));
    const desktopIds = new Set(desktopTracks.map((t) => String(t.id)));

    const offlineStore = {
        list: async () => webTracks.map((t) => ({ ...t })),
        isDownloaded: (id) => webIds.has(String(id))
    };

    const viewSearch = createElement('view-search', { classes: ['hidden'] });
    const searchTitle = createElement('search-title');
    const searchOfflineBadge = createElement('search-offline-badge', { classes: ['hidden'] });
    const searchHistorySection = createElement('search-history-section');
    const searchHistoryList = createElement('search-history-list');
    const searchLoading = createElement('search-loading', { classes: ['hidden'] });
    const searchEmptyState = createElement('search-empty-state', { classes: ['hidden'] });
    const searchContent = createElement('search-content', { classes: ['hidden'] });

    const topGrid = createElement('search-top-grid', { classes: ['grid'] });
    const topCol = createElement('search-top-col');
    const searchTopResult = createElement('search-top-result');
    topCol.appendChild(searchTopResult);

    const songsCol = createElement('search-songs-col');
    const searchSongsList = createElement('search-songs-list');
    songsCol.appendChild(searchSongsList);

    topGrid.appendChild(topCol);
    topGrid.appendChild(songsCol);

    const albumsSection = createElement('search-albums-section', { classes: ['mb-12'] });
    const searchAlbumsGrid = createElement('search-albums-grid');
    albumsSection.appendChild(searchAlbumsGrid);

    const artistsSection = createElement('search-artists-section', { classes: ['mb-12'] });
    const searchArtistsGrid = createElement('search-artists-grid');
    artistsSection.appendChild(searchArtistsGrid);

    searchContent.appendChild(topGrid);
    searchContent.appendChild(albumsSection);
    searchContent.appendChild(artistsSection);

    viewSearch.appendChild(searchTitle);
    viewSearch.appendChild(searchOfflineBadge);
    viewSearch.appendChild(searchHistorySection);
    viewSearch.appendChild(searchLoading);
    viewSearch.appendChild(searchEmptyState);
    viewSearch.appendChild(searchContent);

    const searchInput = createElement('search-input');
    const searchDropdown = createElement('search-dropdown');
    const searchResults = createElement('search-results');

    const byId = new Map([
        ['view-home', createElement('view-home')],
        ['view-search', viewSearch],
        ['view-playlist', createElement('view-playlist', { classes: ['hidden'] })],
        ['view-library', createElement('view-library', { classes: ['hidden'] })],
        ['view-settings', createElement('view-settings', { classes: ['hidden'] })],
        ['view-stats', createElement('view-stats', { classes: ['hidden'] })],
        ['view-album', createElement('view-album', { classes: ['hidden'] })],
        ['view-artist', createElement('view-artist', { classes: ['hidden'] })],
        ['search-title', searchTitle],
        ['search-offline-badge', searchOfflineBadge],
        ['search-history-section', searchHistorySection],
        ['search-history-list', searchHistoryList],
        ['search-loading', searchLoading],
        ['search-empty-state', searchEmptyState],
        ['search-content', searchContent],
        ['search-top-result', searchTopResult],
        ['search-songs-list', searchSongsList],
        ['search-albums-grid', searchAlbumsGrid],
        ['search-artists-grid', searchArtistsGrid],
        ['search-input', searchInput],
        ['search-dropdown', searchDropdown],
        ['search-results', searchResults]
    ]);

    function isAttached(el) {
        let cur = el;
        while (cur) {
            if (cur._detached) return false;
            cur = cur.parentElement;
        }
        return true;
    }

    const doc = {
        getElementById: (id) => {
            const el = byId.get(id) || null;
            if (!el) return null;
            return isAttached(el) ? el : null;
        },
        querySelectorAll: () => [],
        addEventListener: () => {},
        documentElement: { style: { setProperty: () => {} } },
        body: { classList: createClassList() }
    };

    const win = {
        addEventListener: () => {},
        removeEventListener: () => {},
        __dtunesIsOffline: () => isOffline,
        __dtunesIsOnline: () => !isOffline,
        offlineStore,
        dtunesOfflineList: () => desktopTracks.map((t) => ({ ...t })),
        dtunesIsOfflineTrack: (id) => desktopIds.has(String(id)),
        dtunesOfflineUrl: (id) => `dtunes-media://track/${encodeURIComponent(String(id))}`
    };

    const state = {
        quality: 'high',
        searchDebounce: null,
        searchHistory: [],
        playHistory: [],
        likedArtists: [],
        currentTrack: null,
        playing: false
    };

    const songStore = createSongStore();
    const fetchCalls = [];

    const context = vm.createContext({
        window: win,
        navigator: { get onLine() { return !isOffline; } },
        document: doc,
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        encodeURIComponent,
        AbortController,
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
        sanitizeImageUrl: (url) => url || 'assets/DTunes.svg',
        stripTouchHoverClasses: () => {},
        updateMarquees: () => {},
        deviceMode: { isMobileUI: () => false },
        player: { likeSong: () => {}, addNext: () => {}, addToQueue: () => {} },
        playSongById: () => {},
        state,
        songStore,
        offlineStore,
        utils: {
            decodeHtml: (s) => String(s ?? ''),
            escapeHtml: (s) => String(s ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),
            escapeJs: (s) => String(s ?? '').replace(/'/g, "\\'"),
            sanitizeImageUrl: (url) => url || 'assets/DTunes.svg',
            deduplicateSongs: (songs) => songs,
            areDuplicateTracks: (a, b) => Boolean(a && b && String(a.id) === String(b.id)),
            formatRelativeTime: () => 'now'
        },
        fetch: async (url) => {
            fetchCalls.push(url);
            if (onlineFetch) return onlineFetch(url);
            return {
                ok: true,
                status: 200,
                json: async () => ({ success: true, data: { results: [] } })
            };
        }
    });

    vm.runInContext(apiSource, context, { filename: 'api.js' });
    vm.runInContext(uiSource, context, { filename: 'ui.js' });
    vm.runInContext(searchSource, context, { filename: 'search.js' });

    return {
        context,
        api: context.window.jiosaavnAPI,
        ui: context.window.ui,
        searchManager: vm.runInContext('searchManager', context),
        elements: {
            searchTitle,
            searchOfflineBadge,
            searchHistorySection,
            searchLoading,
            searchEmptyState,
            searchContent,
            searchTopResult,
            searchSongsList,
            searchAlbumsGrid,
            searchArtistsGrid,
            albumsSection,
            artistsSection,
            searchInput,
            searchDropdown,
            searchResults
        },
        fetchCalls,
        setOffline: (val) => { isOffline = Boolean(val); },
        isAttached
    };
}

test('index.html declares sibling #search-empty-state outside #search-content and preserves all 4 child containers', () => {
    const emptyIdx = indexHtml.indexOf('id="search-empty-state"');
    const contentIdx = indexHtml.indexOf('id="search-content"');
    const topIdx = indexHtml.indexOf('id="search-top-result"');
    const songsIdx = indexHtml.indexOf('id="search-songs-list"');
    const albumsIdx = indexHtml.indexOf('id="search-albums-grid"');
    const artistsIdx = indexHtml.indexOf('id="search-artists-grid"');
    const badgeIdx = indexHtml.indexOf('id="search-offline-badge"');

    assert.ok(badgeIdx > -1, '#search-offline-badge must exist');
    assert.ok(emptyIdx > -1, '#search-empty-state must exist');
    assert.ok(contentIdx > emptyIdx, '#search-empty-state must be a sibling before #search-content');
    assert.ok(topIdx > contentIdx && songsIdx > contentIdx && albumsIdx > contentIdx && artistsIdx > contentIdx);
});

test('Offline quick search merges web and desktop stores by track ID and matches title, artist, and album case-insensitively', async () => {
    const { api } = createHarness({
        offline: true,
        webTracks: [
            { id: 't1', name: 'Kesariya', artist: 'Arijit Singh', album: 'Brahmastra', img: 'k.jpg', savedAt: '2026-01-02T00:00:00Z' },
            { id: 't2', name: 'Midnight Rain', artist: 'Taylor Swift', album: 'Midnights', img: 'm.jpg', savedAt: '2026-01-01T00:00:00Z' }
        ],
        desktopTracks: [
            { id: 't1', name: 'Kesariya', artist: 'Arijit Singh', album: 'Brahmastra', img: 'k.jpg' },
            { id: 't3', name: 'Tum Hi Ho', artist: 'Arijit Singh', album: 'Aashiqui 2', img: 't.jpg' },
            { id: 't4', name: 'Ocean Eyes', artist: 'Billie Eilish', album: 'Dont Smile at Me', img: 'o.jpg' }
        ]
    });

    // Title match (case-insensitive) + deduplicated across web & desktop stores
    const byTitle = await api.searchSongs('KESARIYA', 10);
    assert.equal(byTitle.length, 1);
    assert.equal(byTitle[0].id, 't1');

    // Artist match merges web + desktop tracks without duplicating t1
    const byArtist = await api.searchSongs('arijit', 10);
    assert.equal(byArtist.length, 2);
    assert.deepEqual(Array.from(byArtist, (s) => s.id).sort(), ['t1', 't3']);

    // Album match works across desktop and web metadata
    const byAlbum = await api.searchSongs('aashiqui', 10);
    assert.equal(byAlbum.length, 1);
    assert.equal(byAlbum[0].id, 't3');
    assert.equal(byAlbum[0].url, 'dtunes-media://track/t3');
});

test('Offline full search ranks exact title above prefix/substring/artist matches and does not cache in clientSearchCache', async () => {
    const { api, setOffline, fetchCalls } = createHarness({
        offline: true,
        webTracks: [
            { id: '1', name: 'Love Story', artist: 'Taylor Swift', album: 'Fearless' },
            { id: '2', name: 'Love', artist: 'Kendrick Lamar', album: 'DAMN' },
            { id: '3', name: 'My Love Song', artist: 'Someone', album: 'Album' },
            { id: '4', name: 'Unrelated', artist: 'Love Band', album: 'Other' }
        ],
        onlineFetch: async (url) => {
            if (url.includes('/search/songs')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        data: {
                            results: [{
                                id: 'online-1',
                                name: 'Online Love Hit',
                                primaryArtists: 'Online Artist',
                                image: [{ url: 'o.jpg' }],
                                downloadUrl: [{ url: 'https://cdn.example.com/online-1.mp4' }]
                            }]
                        }
                    })
                };
            }
            return { ok: true, status: 200, json: async () => ({ success: true, data: { results: [] } }) };
        }
    });

    const offlineAll = await api.searchAll('love');
    assert.equal(offlineAll.offline, true);
    assert.equal(offlineAll.top.id, '2', 'Exact title match must rank as top result');
    assert.deepEqual(Array.from(offlineAll.songs, (s) => s.id), ['1', '3', '4']);
    assert.equal(offlineAll.albums.length, 0);
    assert.equal(offlineAll.artists.length, 0);
    assert.equal(fetchCalls.length, 0);

    // Reconnect and search the exact same query: must hit online API, NOT stale offline cache
    setOffline(false);
    const onlineAll = await api.searchAll('love');
    assert.ok(fetchCalls.length > 0, 'Online search must hit network after offline search');
    assert.equal(onlineAll.top.id, 'online-1');
});

test('Full search empty offline state is non-destructive and online search recovery succeeds without TypeError', async () => {
    const harness = createHarness({
        offline: true,
        webTracks: [
            { id: 'w1', name: 'Downloaded Track', artist: 'Local Artist', album: 'Local Album', img: 'w1.jpg' }
        ],
        onlineFetch: async (url) => {
            if (url.includes('/search/songs')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        data: {
                            results: [
                                { id: 'on1', name: 'Skyfall', primaryArtists: 'Adele', image: [{ url: 's1.jpg' }], downloadUrl: [{ url: 'https://cdn.example.com/1.mp4' }] },
                                { id: 'on2', name: 'Skyfall Live', primaryArtists: 'Adele', image: [{ url: 's2.jpg' }], downloadUrl: [{ url: 'https://cdn.example.com/2.mp4' }] }
                            ]
                        }
                    })
                };
            }
            if (url.includes('/search/albums')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        data: { results: [{ id: 'alb1', title: 'Skyfall OST', description: 'Adele', image: [{ url: 'a1.jpg' }] }] }
                    })
                };
            }
            if (url.includes('/search/artists')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        data: { results: [{ id: 'art1', title: 'Adele', description: 'Artist', image: [{ url: 'ar1.jpg' }] }] }
                    })
                };
            }
            return { ok: true, status: 200, json: async () => ({ success: true, data: { results: [] } }) };
        }
    });

    const { searchManager, elements, setOffline, isAttached } = harness;

    // 1. Offline search with no matches
    await searchManager.performFullSearch('skyfall');
    assert.equal(elements.searchContent.classList.contains('hidden'), true, '#search-content must be hidden on empty state');
    assert.equal(elements.searchEmptyState.classList.contains('hidden'), false, '#search-empty-state must be visible');
    assert.ok(elements.searchEmptyState.innerHTML.includes('No downloaded songs matched'), 'Offline empty state copy must mention downloaded songs');
    assert.equal(elements.searchOfflineBadge.classList.contains('hidden'), false, 'Offline badge must be visible');

    // All 4 child containers must remain attached in the DOM
    assert.equal(isAttached(elements.searchTopResult), true);
    assert.equal(isAttached(elements.searchSongsList), true);
    assert.equal(isAttached(elements.searchAlbumsGrid), true);
    assert.equal(isAttached(elements.searchArtistsGrid), true);

    // 2. Offline search with a match hides empty album and artist sections
    await searchManager.performFullSearch('Downloaded');
    assert.equal(elements.searchEmptyState.classList.contains('hidden'), true);
    assert.equal(elements.searchContent.classList.contains('hidden'), false);
    assert.ok(elements.searchTopResult.innerHTML.includes('Downloaded Track'));
    assert.equal(elements.albumsSection.classList.contains('hidden'), true, 'Empty albums section must be hidden offline');
    assert.equal(elements.artistsSection.classList.contains('hidden'), true, 'Empty artists section must be hidden offline');

    // 3. Reconnect and run online search: must succeed with zero errors and populate all 4 containers
    setOffline(false);
    await searchManager.performFullSearch('skyfall');
    assert.equal(elements.searchEmptyState.classList.contains('hidden'), true);
    assert.equal(elements.searchContent.classList.contains('hidden'), false);
    assert.equal(elements.searchOfflineBadge.classList.contains('hidden'), true, 'Offline badge must hide when online');
    assert.ok(elements.searchTopResult.innerHTML.includes('Skyfall'));
    assert.ok(elements.searchSongsList.innerHTML.includes('Skyfall Live'));
    assert.ok(elements.searchAlbumsGrid.innerHTML.includes('Skyfall OST'));
    assert.ok(elements.searchArtistsGrid.innerHTML.includes('Adele'));
    assert.equal(elements.albumsSection.classList.contains('hidden'), false, 'Albums section must be visible online');
    assert.equal(elements.artistsSection.classList.contains('hidden'), false, 'Artists section must be visible online');
});

test('Desktop-downloaded tracks are playable offline without Not downloaded badge', async () => {
    const { ui, searchManager, elements } = createHarness({
        offline: true,
        webTracks: [],
        desktopTracks: [
            { id: 'desk-42', name: 'Desktop Anthem', artist: 'PC Artist', album: 'Local', img: 'd.jpg' }
        ]
    });

    const desktopSong = { id: 'desk-42', name: 'Desktop Anthem', artist: 'PC Artist', img: 'd.jpg' };
    assert.equal(ui.isOfflineUnavailable(desktopSong), false, 'Desktop download must be recognized as available offline');

    const pillHtml = ui.createPlayerListPill(desktopSong, "ui.playFromQuickSearch('song:desk-42')", 'quicksearch');
    assert.equal(pillHtml.includes('Not downloaded'), false, 'Desktop download pill must not show Not downloaded badge');
    assert.ok(pillHtml.includes('ui.playFromQuickSearch'), 'Desktop download pill must be clickable');

    await searchManager.performFullSearch('Desktop Anthem');
    assert.ok(elements.searchTopResult.innerHTML.includes('Desktop Anthem'));
    assert.equal(elements.searchTopResult.innerHTML.includes('Not downloaded'), false, 'Top result must not show Not downloaded badge');
    assert.ok(elements.searchTopResult.innerHTML.includes('Play'), 'Top result must render Play button');
});
