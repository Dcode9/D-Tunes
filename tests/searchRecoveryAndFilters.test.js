const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const utilsSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'utils.js'), 'utf8');
const apiSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'api.js'), 'utf8');
const searchSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const playerSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'player.js'), 'utf8');

class MiniClassList {
    constructor(initial = []) {
        this.set = new Set(initial);
    }
    add(...names) {
        for (const n of names) {
            if (!n) continue;
            String(n).split(/\s+/).filter(Boolean).forEach(c => this.set.add(c));
        }
    }
    remove(...names) {
        for (const n of names) {
            if (!n) continue;
            String(n).split(/\s+/).filter(Boolean).forEach(c => this.set.delete(c));
        }
    }
    toggle(name, force) {
        if (typeof force === 'boolean') {
            if (force) this.set.add(name);
            else this.set.delete(name);
            return force;
        }
        if (this.set.has(name)) {
            this.set.delete(name);
            return false;
        }
        this.set.add(name);
        return true;
    }
    contains(name) {
        return this.set.has(name);
    }
}

class MiniEl {
    constructor(id = '', classes = [], attrs = {}) {
        this.id = id;
        this.classList = new MiniClassList(classes);
        this.attributes = new Map(Object.entries(attrs));
        this.children = [];
        this.parentElement = null;
        this._innerHTML = '';
        this.textContent = '';
        this.value = '';
        this.listeners = new Map();
    }
    get innerHTML() {
        return this._innerHTML;
    }
    set innerHTML(val) {
        this._innerHTML = String(val ?? '');
        // Simulate real DOM behavior: overwriting innerHTML destroys child nodes
        if (this.children.length > 0) {
            for (const ch of this.children) ch.parentElement = null;
            this.children = [];
        }
    }
    appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
    }
    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }
    closest(selector) {
        const cls = selector.startsWith('.') ? selector.slice(1) : null;
        let cur = this;
        while (cur) {
            if (cls && cur.classList.contains(cls)) return cur;
            cur = cur.parentElement;
        }
        return null;
    }
    addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
    }
    dispatchEvent(evt) {
        const list = this.listeners.get(evt.type) || [];
        for (const fn of list) fn(evt);
    }
    blur() {}
}

function createSearchSandbox(fetchImpl) {
    const viewSearch = new MiniEl('view-search', ['hidden']);
    const searchTitle = new MiniEl('search-title');
    const searchHistorySection = new MiniEl('search-history-section');
    const searchHistoryList = new MiniEl('search-history-list');
    const searchLoading = new MiniEl('search-loading', ['hidden']);
    const searchStatus = new MiniEl('search-status', ['hidden']);
    const searchContent = new MiniEl('search-content', ['hidden']);

    const topGrid = new MiniEl('', ['grid', 'grid-cols-1', 'lg:grid-cols-5']);
    const topResultCol = new MiniEl('', ['lg:col-span-2']);
    const searchTopResult = new MiniEl('search-top-result');
    topResultCol.appendChild(searchTopResult);

    const songsCol = new MiniEl('', ['lg:col-span-3']);
    const searchSongsList = new MiniEl('search-songs-list');
    songsCol.appendChild(searchSongsList);

    topGrid.appendChild(topResultCol);
    topGrid.appendChild(songsCol);

    const albumsSection = new MiniEl('', ['mb-12']);
    const searchAlbumsGrid = new MiniEl('search-albums-grid', ['horizontal-scroll']);
    albumsSection.appendChild(searchAlbumsGrid);

    const artistsSection = new MiniEl('', ['mb-12']);
    const searchArtistsGrid = new MiniEl('search-artists-grid', ['horizontal-scroll']);
    artistsSection.appendChild(searchArtistsGrid);

    const playlistsSection = new MiniEl('', ['mb-12']);
    const searchPlaylistsGrid = new MiniEl('search-playlists-grid', ['horizontal-scroll']);
    playlistsSection.appendChild(searchPlaylistsGrid);

    searchContent.appendChild(topGrid);
    searchContent.appendChild(albumsSection);
    searchContent.appendChild(artistsSection);
    searchContent.appendChild(playlistsSection);

    const filterPills = ['all', 'songs', 'albums', 'artists', 'playlists'].map((f, i) =>
        new MiniEl(`pill-${f}`, i === 0 ? ['search-filter-pill', 'is-active'] : ['search-filter-pill'], { 'data-filter': f })
    );

    const searchInput = new MiniEl('search-input');
    const searchDropdown = new MiniEl('search-dropdown');
    const searchResults = new MiniEl('search-results');

    viewSearch.appendChild(searchTitle);
    viewSearch.appendChild(searchHistorySection);
    viewSearch.appendChild(searchLoading);
    viewSearch.appendChild(searchStatus);
    viewSearch.appendChild(searchContent);

    const rootNodes = [viewSearch, searchInput, searchDropdown, searchResults, ...filterPills];

    function findById(node, id) {
        if (node.id === id) return node;
        for (const child of node.children) {
            const hit = findById(child, id);
            if (hit) return hit;
        }
        return null;
    }

    const doc = {
        getElementById(id) {
            for (const n of rootNodes) {
                const hit = findById(n, id);
                if (hit) return hit;
            }
            return null;
        },
        querySelectorAll(sel) {
            if (sel === '.search-filter-pill') return filterPills;
            return [];
        },
        addEventListener() {}
    };

    const storeMap = new Map();
    let storeSeq = 0;
    const songStore = {
        add(item) {
            const id = `s_${++storeSeq}`;
            storeMap.set(id, item);
            return id;
        },
        get(id) {
            return storeMap.get(id);
        }
    };

    let currentView = 'home';
    const state = {
        quality: 'high',
        searchDebounce: null,
        searchHistory: [],
        playHistory: [],
        likedArtists: [],
        currentTrack: null,
        playing: false,
        queue: [],
        userQueue: [],
        idx: -1
    };

    const navigatorObj = { onLine: true };
    const windowObj = {
        __dtunesIsOffline: () => !navigatorObj.onLine
    };

    const uiMock = {
        switchView(v) {
            currentView = v;
            viewSearch.classList.toggle('hidden', v !== 'search');
        },
        getCurrentView() {
            return currentView;
        },
        isOfflineUnavailable() {
            return false;
        },
        notDownloadedBadge() {
            return '<span>Not downloaded</span>';
        },
        createPlayerListPill(song) {
            return `<div class="song-pill" data-id="${song.id}">${song.name}</div>`;
        },
        createCard(item) {
            return `<div class="card" data-type="${item.type}" data-id="${item.id}">${item.name}</div>`;
        }
    };

    const storage = new Map();
    const localStorageObj = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k)
    };

    const context = {
        console,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: () => 0,
        Promise,
        Map,
        Set,
        Date,
        Math,
        URL,
        encodeURIComponent,
        decodeURIComponent,
        FALLBACK_ART: 'DTunes.svg',
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        navigator: navigatorObj,
        window: windowObj,
        document: doc,
        localStorage: localStorageObj,
        state,
        songStore,
        ui: uiMock,
        deviceMode: { isMobileUI: () => false },
        updateMarquees: () => {},
        stripTouchHoverClasses: () => {},
        playSongById: () => {},
        fetch: fetchImpl
    };

    vm.createContext(context);
    vm.runInContext(utilsSrc, context);
    vm.runInContext(apiSrc, context);
    vm.runInContext(searchSrc, context);
    vm.runInContext(`
        this.__exports = {
            jiosaavnAPI,
            searchManager,
            clientSearchCache,
            utils
        };
    `, context);

    return {
        ...context.__exports,
        doc,
        navigatorObj,
        windowObj,
        elements: {
            searchTitle,
            searchLoading,
            searchStatus,
            searchContent,
            topGrid,
            topResultCol,
            songsCol,
            albumsSection,
            artistsSection,
            playlistsSection,
            searchTopResult,
            searchSongsList,
            searchAlbumsGrid,
            searchArtistsGrid,
            searchPlaylistsGrid,
            filterPills,
            searchInput
        }
    };
}

function makeRawSong(id, name, artist = 'Arijit Singh') {
    return {
        id,
        name,
        primaryArtists: artist,
        image: [{ url: 'https://img.example/1.jpg' }, { url: 'https://img.example/2.jpg' }, { url: 'https://img.example/3.jpg' }],
        downloadUrl: [{ quality: '320kbps', url: `https://audio.example/${id}.mp4` }],
        duration: 210
    };
}

function jsonResponse(payload) {
    return {
        ok: true,
        status: 200,
        async json() {
            return payload;
        }
    };
}

test('index.html includes Playlists filter pill, #search-status sibling, and #search-playlists-grid', () => {
    assert.match(indexHtml, /data-filter="playlists"[^>]*onclick="searchManager\.setFilter\('playlists'\)"/, 'Playlists filter pill must be wired in #search-filter-bar');
    assert.match(indexHtml, /id="search-status"[\s\S]*?id="search-content"/, '#search-status must exist as a sibling before #search-content');
    assert.match(indexHtml, /id="search-playlists-grid"/, '#search-playlists-grid must exist inside #search-content');
});

test('Sequential empty-then-valid search preserves #search-content containers without TypeError', async () => {
    let mode = 'empty';
    const sb = createSearchSandbox(async (url) => {
        if (mode === 'empty') {
            return jsonResponse({ success: true, data: { results: [] } });
        }
        if (url.includes('/search/songs')) {
            return jsonResponse({
                success: true,
                data: { results: [makeRawSong('s1', 'Kesariya'), makeRawSong('s2', 'Tum Hi Ho')] }
            });
        }
        if (url.includes('/search/albums')) {
            return jsonResponse({
                success: true,
                data: { results: [{ id: 'al1', name: 'Brahmastra', description: 'Pritam', image: [{ url: 'https://img.example/al1.jpg' }] }] }
            });
        }
        if (url.includes('/search/artists')) {
            return jsonResponse({
                success: true,
                data: { results: [{ id: 'ar1', name: 'Arijit Singh', role: 'Singer', image: [{ url: 'https://img.example/ar1.jpg' }] }] }
            });
        }
        if (url.includes('/search/playlists')) {
            return jsonResponse({
                success: true,
                data: { results: [{ id: 'pl1', name: 'Best of Arijit', songCount: 30, image: [{ url: 'https://img.example/pl1.jpg' }] }] }
            });
        }
        return jsonResponse({ success: true, data: { results: [] } });
    });

    await sb.searchManager.performFullSearch('zzzz_no_match_query');

    assert.equal(sb.elements.searchStatus.classList.contains('hidden'), false, '#search-status should be visible on empty search');
    assert.equal(sb.elements.searchContent.classList.contains('hidden'), true, '#search-content should be hidden on empty search');
    assert.match(sb.elements.searchStatus.innerHTML, /No results found/);
    assert.ok(sb.doc.getElementById('search-top-result'), '#search-top-result must still exist in DOM');
    assert.ok(sb.doc.getElementById('search-songs-list'), '#search-songs-list must still exist in DOM');
    assert.ok(sb.doc.getElementById('search-albums-grid'), '#search-albums-grid must still exist in DOM');
    assert.ok(sb.doc.getElementById('search-artists-grid'), '#search-artists-grid must still exist in DOM');
    assert.ok(sb.doc.getElementById('search-playlists-grid'), '#search-playlists-grid must still exist in DOM');

    mode = 'valid';
    await sb.searchManager.performFullSearch('Arijit Singh');

    assert.equal(sb.elements.searchStatus.classList.contains('hidden'), true, '#search-status should be hidden on valid search');
    assert.equal(sb.elements.searchContent.classList.contains('hidden'), false, '#search-content should be visible on valid search');
    assert.match(sb.elements.searchTopResult.innerHTML, /Kesariya/);
    assert.match(sb.elements.searchSongsList.innerHTML, /Tum Hi Ho/);
    assert.match(sb.elements.searchAlbumsGrid.innerHTML, /Brahmastra/);
    assert.match(sb.elements.searchArtistsGrid.innerHTML, /Arijit Singh/);
    assert.match(sb.elements.searchPlaylistsGrid.innerHTML, /Best of Arijit/);
});

test('Offline and network errors render retryable recovery panel and never cache failed queries', async () => {
    let shouldFail = false;
    let fetchCalls = 0;

    const sb = createSearchSandbox(async (url) => {
        fetchCalls++;
        if (shouldFail) {
            throw new Error('Network down');
        }
        if (url.includes('/search/songs')) {
            return jsonResponse({ success: true, data: { results: [makeRawSong('s1', 'Channa Mereya')] } });
        }
        if (url.includes('/search/playlists')) {
            return jsonResponse({
                success: true,
                data: { results: [{ id: 'pl9', name: 'Sad Hits', subtitle: '20 songs', image: [{ url: 'https://img.example/pl9.jpg' }] }] }
            });
        }
        return jsonResponse({ success: true, data: { results: [] } });
    });

    // Speed up retry test by keeping fetchWithRetry single-attempt
    const origFetchWithRetry = sb.jiosaavnAPI.fetchWithRetry;
    sb.jiosaavnAPI.fetchWithRetry = (url) => origFetchWithRetry(url, 1);

    // 1. Offline error
    sb.navigatorObj.onLine = false;
    const offlineRes = await sb.jiosaavnAPI.searchAll('Arijit');
    assert.equal(offlineRes.error, 'offline');
    assert.equal(sb.clientSearchCache.size, 0, 'Offline error must not be cached');

    await sb.searchManager.performFullSearch('Arijit');
    assert.equal(sb.elements.searchStatus.classList.contains('hidden'), false);
    assert.equal(sb.elements.searchContent.classList.contains('hidden'), true);
    assert.match(sb.elements.searchStatus.innerHTML, /Couldn't load search results/);
    assert.match(sb.elements.searchStatus.innerHTML, /search-retry-btn/);

    // 2. Online but network fails
    sb.navigatorObj.onLine = true;
    shouldFail = true;
    await sb.searchManager.performFullSearch('Arijit');
    assert.equal(sb.elements.searchStatus.classList.contains('hidden'), false);
    assert.equal(sb.elements.searchContent.classList.contains('hidden'), true);
    assert.match(sb.elements.searchStatus.innerHTML, /Couldn't load search results/);
    assert.equal(sb.clientSearchCache.size, 0, 'Network error must not be cached');

    // Existing helpers still return arrays on failure
    assert.deepEqual(Array.from(await sb.jiosaavnAPI.searchSongs('Arijit')), []);
    assert.deepEqual(Array.from(await sb.jiosaavnAPI.searchAlbums('Arijit')), []);
    assert.deepEqual(Array.from(await sb.jiosaavnAPI.searchArtists('Arijit')), []);
    assert.deepEqual(Array.from(await sb.jiosaavnAPI.searchPlaylists('Arijit')), []);

    // 3. Network recovers and Retry succeeds
    shouldFail = false;
    const callsBeforeRetry = fetchCalls;
    await sb.searchManager.retryLastSearch();
    assert.ok(fetchCalls > callsBeforeRetry, 'Retry must re-fetch instead of reading a cached failure');
    assert.equal(sb.elements.searchStatus.classList.contains('hidden'), true);
    assert.equal(sb.elements.searchContent.classList.contains('hidden'), false);
    assert.match(sb.elements.searchTopResult.innerHTML, /Channa Mereya/);
    assert.match(sb.elements.searchPlaylistsGrid.innerHTML, /Sad Hits/);
    assert.ok(sb.clientSearchCache.size > 0, 'Successful searchAll result should be cached');
});

test('Partial results without a top song hide only the empty Top Result block instead of showing empty state', async () => {
    const sb = createSearchSandbox(async (url) => {
        if (url.includes('/search/playlists')) {
            return jsonResponse({
                success: true,
                data: { results: [{ id: 'pl42', name: 'Late Night Lo-Fi', songCount: 40, image: [{ url: 'https://img.example/lofi.jpg' }] }] }
            });
        }
        return jsonResponse({ success: true, data: { results: [] } });
    });

    await sb.searchManager.performFullSearch('Late Night Lo-Fi');

    assert.equal(sb.elements.searchStatus.classList.contains('hidden'), true, 'Must not show empty state when playlists exist');
    assert.equal(sb.elements.searchContent.classList.contains('hidden'), false, '#search-content must be visible');
    assert.equal(sb.elements.topResultCol.classList.contains('hidden'), true, 'Empty Top Result column must be hidden');
    assert.equal(sb.elements.playlistsSection.classList.contains('hidden'), false, 'Playlists section must be visible');
    assert.match(sb.elements.searchPlaylistsGrid.innerHTML, /Late Night Lo-Fi/);
});

test('Stale responses are ignored when a newer search or clear happens first', async () => {
    let resolveSlow;
    const slowPromise = new Promise((resolve) => { resolveSlow = resolve; });

    const sb = createSearchSandbox(async (url) => {
        if (url.includes('slow_query')) {
            await slowPromise;
            if (url.includes('/search/songs')) {
                return jsonResponse({ success: true, data: { results: [makeRawSong('old1', 'Stale Song')] } });
            }
            return jsonResponse({ success: true, data: { results: [] } });
        }
        if (url.includes('/search/songs')) {
            return jsonResponse({ success: true, data: { results: [makeRawSong('new1', 'Fresh Song')] } });
        }
        return jsonResponse({ success: true, data: { results: [] } });
    });

    const firstSearch = sb.searchManager.performFullSearch('slow_query');
    const secondSearch = sb.searchManager.performFullSearch('fast_query');
    await secondSearch;

    assert.match(sb.elements.searchTopResult.innerHTML, /Fresh Song/);

    resolveSlow();
    await firstSearch;

    assert.match(sb.elements.searchTopResult.innerHTML, /Fresh Song/, 'Stale response must not overwrite newer results');
    assert.doesNotMatch(sb.elements.searchTopResult.innerHTML, /Stale Song/);
});

test('Playlists filter tab toggles section visibility and persists across subsequent search renders', async () => {
    const sb = createSearchSandbox(async (url) => {
        if (url.includes('/search/songs')) {
            return jsonResponse({ success: true, data: { results: [makeRawSong('s1', 'Track One')] } });
        }
        if (url.includes('/search/albums')) {
            return jsonResponse({ success: true, data: { results: [{ id: 'a1', name: 'Album One', image: [] }] } });
        }
        if (url.includes('/search/artists')) {
            return jsonResponse({ success: true, data: { results: [{ id: 'ar1', name: 'Artist One', image: [] }] } });
        }
        if (url.includes('/search/playlists')) {
            return jsonResponse({ success: true, data: { results: [{ id: 'pl1', name: 'Playlist One', songCount: 15, image: [] }] } });
        }
        return jsonResponse({ success: true, data: { results: [] } });
    });

    sb.searchManager.setFilter('playlists');
    assert.equal(sb.searchManager.activeFilter, 'playlists');
    const playlistsPill = sb.elements.filterPills.find(p => p.getAttribute('data-filter') === 'playlists');
    assert.equal(playlistsPill.classList.contains('is-active'), true);

    await sb.searchManager.performFullSearch('Mix');

    assert.equal(sb.elements.topGrid.classList.contains('hidden'), true, 'Top/songs grid should stay hidden under Playlists filter');
    assert.equal(sb.elements.albumsSection.classList.contains('hidden'), true, 'Albums section should stay hidden under Playlists filter');
    assert.equal(sb.elements.artistsSection.classList.contains('hidden'), true, 'Artists section should stay hidden under Playlists filter');
    assert.equal(sb.elements.playlistsSection.classList.contains('hidden'), false, 'Playlists section should be visible under Playlists filter');
    assert.match(sb.elements.searchPlaylistsGrid.innerHTML, /Playlist One/);
});

test('ui.createCard wires playlist cards to playContext and window.playContext fetches /playlists?id= and plays tracks', async () => {
    // 1. Verify ui.createCard output for playlist item
    const cardContext = {
        window: {},
        songStore: { add: () => 'st_pl1' },
        ui: { isOfflineUnavailable: () => false },
        FALLBACK_ART: 'DTunes.svg',
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        state: { likedArtists: [], currentTrack: null, playing: false }
    };
    vm.createContext(cardContext);
    vm.runInContext(utilsSrc, cardContext);
    // Extract createCard function body from src/js/ui.js
    const createCardMatch = uiSrc.match(/createCard:\s*\(item[^)]*\)\s*=>\s*\{[\s\S]*?^\s{12}\},/m);
    assert.ok(createCardMatch, 'createCard must exist in src/js/ui.js');
    const createCardFn = vm.runInContext(`({ ${createCardMatch[0]} }).createCard`, cardContext);

    const cardHtml = createCardFn({
        id: 'pl_123',
        name: 'Indie Chill',
        artist: '25 songs',
        img: 'https://img.example/pl.jpg',
        type: 'playlist'
    });
    assert.match(cardHtml, /playContext\('playlist', 'pl_123'\)/, 'Playlist card click handler must invoke playContext("playlist", id)');

    // 2. Verify window.playContext('playlist', 'pl_123') fetches /playlists?id=pl_123 and plays tracks
    const requestedUrls = [];
    const playedTracks = [];
    const playCtxState = { queue: [], userQueue: ['old'], idx: -1 };
    const playContextMatch = playerSrc.match(/window\.playContext\s*=\s*async\s*\(type,\s*id\)\s*=>\s*\{[\s\S]*?^\s{8}\};/m);
    assert.ok(playContextMatch, 'window.playContext must exist in src/js/player.js');

    const playCtxSandbox = {
        window: {},
        console,
        encodeURIComponent,
        JIOSAAVN_API: 'https://api.example/api',
        isPlayerOffline: () => false,
        state: playCtxState,
        jiosaavnAPI: {
            fetchWithRetry: async (url) => {
                requestedUrls.push(url);
                return {
                    success: true,
                    data: {
                        songs: [
                            { id: 't1', name: 'Playlist Track 1' },
                            { id: 't2', name: 'Playlist Track 2' }
                        ]
                    }
                };
            },
            normalizeSong: (s) => ({ id: s.id, name: s.name, url: `https://audio.example/${s.id}.mp4` })
        },
        player: {
            playFromList: (list, startIdx = 0) => {
                playCtxState.queue = list;
                playCtxState.userQueue = [];
                playCtxState.idx = startIdx;
                if (list[startIdx]) playedTracks.push(list[startIdx]);
            },
            playDirect: (song) => playedTracks.push(song)
        }
    };
    vm.createContext(playCtxSandbox);
    vm.runInContext(playContextMatch[0], playCtxSandbox);

    await playCtxSandbox.window.playContext('playlist', 'pl_123');

    assert.deepEqual(requestedUrls, ['https://api.example/api/playlists?id=pl_123']);
    assert.equal(playCtxState.queue.length, 2);
    assert.deepEqual(Array.from(playCtxState.userQueue), []);
    assert.equal(playCtxState.idx, 0);
    assert.equal(playedTracks.length, 1);
    assert.equal(playedTracks[0].id, 't1');
});
