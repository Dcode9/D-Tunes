const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach(c => c && set.add(c)),
        remove: (...cls) => cls.forEach(c => c && set.delete(c)),
        toggle: (c, force) => {
            if (typeof force === 'boolean') {
                if (force) set.add(c);
                else set.delete(c);
                return force;
            }
            if (set.has(c)) { set.delete(c); return false; }
            set.add(c);
            return true;
        },
        contains: (c) => set.has(c),
        toString: () => Array.from(set).join(' ')
    };
}

function makeElement(id = '', initialClasses = [], textContent = '') {
    return {
        id,
        classList: makeClassList(initialClasses),
        className: initialClasses.join(' '),
        textContent,
        innerHTML: '',
        value: '',
        style: { display: '' },
        attributes: {},
        onclick: null,
        focused: false,
        focus() { this.focused = true; },
        setAttribute(k, v) { this.attributes[k] = String(v); },
        getAttribute(k) { return this.attributes[k] || null; },
        querySelectorAll() { return []; }
    };
}

function loadRealPlaylistAndLibraryRuntime(initialState = {}) {
    const elements = new Map();
    const register = (id, classes = [], text = '') => {
        const el = makeElement(id, classes, text);
        elements.set(id, el);
        return el;
    };

    // Views
    register('view-home', []);
    register('view-search', ['hidden']);
    register('view-playlist', ['hidden']);
    register('view-library', ['hidden']);
    register('view-settings', ['hidden']);
    register('view-stats', ['hidden']);
    register('view-album', ['hidden']);
    register('view-artist', ['hidden']);

    // Playlist view controls
    register('playlist-view-title');
    register('playlist-view-count');
    register('pl-view-art');
    register('playlist-custom-actions');
    register('playlist-songs-list');
    register('playlist-play-all');
    register('playlist-play-next');
    register('playlist-add-queue');
    register('playlist-btn-edit');
    register('playlist-btn-delete');
    register('playlist-ai-report-btn', ['hidden']);
    register('playlist-search-input');
    register('playlist-search-clear', ['hidden']);
    register('playlist-sort-select');
    register('playlist-filter-count', ['hidden']);

    // Library controls
    register('library-filter-input');
    const allPanel = register('library-tab-content-all');
    const playlistsPanel = register('library-tab-content-playlists', ['hidden']);
    register('playlists-grid');
    register('full-playlists-grid');

    const storageMap = new Map();
    const localStorage = {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => { storageMap.set(k, String(v)); },
        removeItem: (k) => { storageMap.delete(k); }
    };

    const toasts = [];
    const playedDirect = [];
    const cloudSaves = [];

    const state = {
        playlists: initialState.playlists ? JSON.parse(JSON.stringify(initialState.playlists)) : {},
        playlistStyles: initialState.playlistStyles ? JSON.parse(JSON.stringify(initialState.playlistStyles)) : {},
        likedIds: initialState.likedIds ? JSON.parse(JSON.stringify(initialState.likedIds)) : [],
        libraryIds: [],
        playHistory: [],
        queue: [],
        userQueue: initialState.userQueue ? [...initialState.userQueue] : [],
        idx: 0,
        currentTrack: null,
        dislikedSongs: []
    };

    let storeCounter = 0;
    const songStoreMap = new Map();

    const context = {
        console,
        setTimeout,
        clearTimeout,
        URLSearchParams,
        localStorage,
        sessionStorage: localStorage,
        window: {},
        navigator: { userAgent: 'node-test', platform: 'Linux', maxTouchPoints: 0 },
        document: {
            documentElement: makeElement('html'),
            body: makeElement('body'),
            getElementById: (id) => elements.get(id) || null,
            querySelectorAll: () => [],
            querySelector: () => null,
            createElement: (tag) => makeElement(tag),
            addEventListener: () => {}
        },
        state,
        utils: {
            escapeHtml: (s) => String(s || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;'),
            escapeJs: (s) => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        },
        songStore: {
            songs: songStoreMap,
            add: (song) => {
                const id = `store_${++storeCounter}`;
                songStoreMap.set(id, song);
                return id;
            },
            get: (id) => songStoreMap.get(id),
            getByTrackId: (id) => Array.from(songStoreMap.values()).find(s => s.id === id) || null
        },
        cloudLibrary: {
            savePlaylist: (name) => cloudSaves.push(name),
            deletePlaylist: () => {},
            setLiked: () => {},
            setLibrary: () => {}
        },
        recommendationEvents: { record: () => {} },
        jiosaavnAPI: { getSong: async () => null },
        offlineStore: {
            isDownloaded: () => false,
            supported: () => false,
            list: async () => [],
            usage: () => ({ count: 0, bytes: 0 })
        },
        persist: { save: () => {} },
        primeNextTrack: () => {},
        updateMarquees: () => {},
        deviceMode: { isMobileUI: () => false },
        ctxMenu: { activeStoreId: null },
        FALLBACK_ART: 'fallback.png',
        JIOSAAVN_API: 'https://example.invalid',
        stagedPlaylistSongs: []
    };
    context.window = context;

    vm.createContext(context);

    // Load real src/js/ui.js
    const uiCode = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
    vm.runInContext(uiCode, context, { filename: 'src/js/ui.js' });

    // Stub non-playlist view helpers on ui so tests stay focused
    context.ui.showToast = (msg, type = 'info') => toasts.push({ msg, type });
    context.ui.renderQueue = () => {};
    context.ui.renderLibraryLists = () => {};
    context.ui.updateMetadata = () => {};
    context.ui.isOfflineUnavailable = () => false;
    context.ui.switchView = (view) => {
        ['home', 'search', 'playlist', 'library', 'settings', 'stats', 'album', 'artist'].forEach(v => {
            const el = elements.get(`view-${v}`);
            if (el) el.classList.toggle('hidden', v !== view);
        });
    };

    // Extract real addPlaylistNext & addPlaylistToQueue from src/js/player.js
    const playerCode = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
    const nextMatch = playerCode.match(/addPlaylistNext:\s*async\s*\([^)]*\)\s*=>\s*\{[\s\S]*?\n\s*\},\n\s*addPlaylistToQueue:\s*async\s*\([^)]*\)\s*=>\s*\{[\s\S]*?\n\s*\},/);
    assert.ok(nextMatch, 'Could not locate addPlaylistNext/addPlaylistToQueue in src/js/player.js');
    vm.runInContext(`window.player = { playDirect: (s) => { __playedDirect.push(s); }, ${nextMatch[0]} };`, Object.assign(context, { __playedDirect: playedDirect }), { filename: 'player-playlist-methods.js' });

    return {
        ui: context.ui,
        player: context.player,
        state: context.state,
        elements,
        allPanel,
        playlistsPanel,
        toasts,
        playedDirect,
        cloudSaves,
        localStorage
    };
}

const SAMPLE_SONGS = [
    { id: 's1', name: 'Midnight Rain', artist: 'Taylor Swift', duration: 174, img: '1.jpg' },
    { id: 's2', name: 'After Midnight', artist: 'Phoenix', duration: 191, img: '2.jpg' },
    { id: 's3', name: 'Blinding Lights', artist: 'The Weeknd', duration: 200, img: '3.jpg' },
    { id: 's4', name: 'Midnight City', artist: 'M83', duration: 243, img: '4.jpg' },
    { id: 's5', name: 'Sunset Drive', artist: 'The Midnight', duration: 155, img: '5.jpg' }
];

const idsOf = (arr) => Array.from(arr, s => s.id);

test('Playlist Search, Sort Toolbar & Library Card Filter Suite', async (t) => {

    await t.test('index.html contains inline playlist toolbar markup with all 9 sort options', () => {
        const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        assert.ok(html.includes('id="playlist-toolbar"'), 'Missing #playlist-toolbar');
        assert.ok(html.includes('id="playlist-search-input"'), 'Missing #playlist-search-input');
        assert.ok(html.includes('id="playlist-search-clear"'), 'Missing #playlist-search-clear');
        assert.ok(html.includes('id="playlist-sort-select"'), 'Missing #playlist-sort-select');
        assert.ok(html.includes('id="playlist-filter-count"'), 'Missing #playlist-filter-count');

        const toolbarIdx = html.indexOf('id="playlist-toolbar"');
        const listIdx = html.indexOf('id="playlist-songs-list"');
        assert.ok(toolbarIdx > 0 && toolbarIdx < listIdx, '#playlist-toolbar must appear directly above #playlist-songs-list');

        for (const opt of [
            'Custom order',
            'Date added (newest)',
            'Date added (oldest)',
            'Title (A-Z)',
            'Title (Z-A)',
            'Artist (A-Z)',
            'Artist (Z-A)',
            'Duration (shortest)',
            'Duration (longest)'
        ]) {
            assert.ok(html.includes(opt), `Missing sort option label: ${opt}`);
        }
    });

    await t.test('Filtering matches title and artist case-insensitively, updates count, and renders Clear search empty state', async () => {
        const env = loadRealPlaylistAndLibraryRuntime({
            playlists: { 'Roadtrip Favorites': SAMPLE_SONGS }
        });

        await env.ui.openPlaylist('Roadtrip Favorites');
        assert.equal(env.ui.playlistViewState.visibleSongs.length, 5);
        assert.ok(env.elements.get('playlist-filter-count').classList.contains('hidden'));
        assert.ok(env.elements.get('playlist-search-clear').classList.contains('hidden'));

        // Filter by "MIDNIGHT" (matches 3 titles + 1 artist "The Midnight" = 4 tracks)
        env.ui.setPlaylistSearch('MIDNIGHT');
        assert.deepEqual(
            idsOf(env.ui.playlistViewState.visibleSongs),
            ['s1', 's2', 's4', 's5']
        );
        assert.equal(env.elements.get('playlist-filter-count').textContent, 'Showing 4 of 5 tracks');
        assert.equal(env.elements.get('playlist-filter-count').classList.contains('hidden'), false);
        assert.equal(env.elements.get('playlist-search-clear').classList.contains('hidden'), false);

        // Zero matches -> empty state with Clear search button
        env.ui.setPlaylistSearch('nonexistent-xyz');
        assert.equal(env.ui.playlistViewState.visibleSongs.length, 0);
        assert.equal(env.elements.get('playlist-filter-count').textContent, 'Showing 0 of 5 tracks');
        const listHtml = env.elements.get('playlist-songs-list').innerHTML;
        assert.ok(listHtml.includes('Clear search'), 'Empty state must contain Clear search button');
        assert.ok(listHtml.includes('ui.clearPlaylistSearch()'), 'Empty state button must invoke ui.clearPlaylistSearch()');

        // Clearing search restores all 5 tracks
        env.ui.clearPlaylistSearch();
        assert.equal(env.ui.playlistViewState.query, '');
        assert.equal(env.ui.playlistViewState.visibleSongs.length, 5);
        assert.ok(env.elements.get('playlist-filter-count').classList.contains('hidden'));
    });

    await t.test('All 9 sort options reorder accurately without mutating stored playlist arrays', async () => {
        const env = loadRealPlaylistAndLibraryRuntime({
            playlists: { 'Roadtrip Favorites': SAMPLE_SONGS }
        });
        const originalIds = SAMPLE_SONGS.map(s => s.id);

        await env.ui.openPlaylist('Roadtrip Favorites');

        const cases = [
            ['custom', ['s1', 's2', 's3', 's4', 's5']],
            ['date_desc', ['s5', 's4', 's3', 's2', 's1']],
            ['date_asc', ['s1', 's2', 's3', 's4', 's5']],
            ['title_asc', ['s2', 's3', 's4', 's1', 's5']],
            ['title_desc', ['s5', 's1', 's4', 's3', 's2']],
            ['artist_asc', ['s4', 's2', 's1', 's5', 's3']],
            ['artist_desc', ['s3', 's5', 's1', 's2', 's4']],
            ['duration_asc', ['s5', 's1', 's2', 's3', 's4']],
            ['duration_desc', ['s4', 's3', 's2', 's1', 's5']],
            ['custom', ['s1', 's2', 's3', 's4', 's5']]
        ];

        for (const [sortBy, expectedIds] of cases) {
            env.ui.setPlaylistSort(sortBy);
            assert.deepEqual(
                idsOf(env.ui.playlistViewState.visibleSongs),
                expectedIds,
                `Sort mode ${sortBy} produced wrong order`
            );
            // Stored playlist array must NEVER be mutated
            assert.deepEqual(
                idsOf(env.state.playlists['Roadtrip Favorites']),
                originalIds,
                `Sort mode ${sortBy} mutated state.playlists`
            );
        }
    });

    await t.test('Play All, Play Next, and Add Queue follow active filtered/sorted order from #view-playlist', async () => {
        const env = loadRealPlaylistAndLibraryRuntime({
            playlists: { 'Roadtrip Favorites': SAMPLE_SONGS },
            userQueue: [{ id: 'existing', name: 'Existing Song', artist: 'Someone', duration: 180 }]
        });

        await env.ui.openPlaylist('Roadtrip Favorites');
        env.ui.setPlaylistSearch('midnight');
        env.ui.setPlaylistSort('date_desc');
        // Expected active visible order: s5, s4, s2, s1
        assert.deepEqual(idsOf(env.ui.playlistViewState.visibleSongs), ['s5', 's4', 's2', 's1']);

        // 1. Play All
        await env.elements.get('playlist-play-all').onclick();
        assert.deepEqual(idsOf(env.state.queue), ['s5', 's4', 's2', 's1']);
        assert.equal(env.playedDirect[0].id, 's5');

        // 2. Play Next (prepends before existing)
        env.state.userQueue = [{ id: 'existing', name: 'Existing Song' }];
        await env.elements.get('playlist-play-next').onclick();
        assert.deepEqual(idsOf(env.state.userQueue), ['s5', 's4', 's2', 's1', 'existing']);

        // 3. Add Queue (appends after existing)
        env.state.userQueue = [{ id: 'existing', name: 'Existing Song' }];
        await env.elements.get('playlist-add-queue').onclick();
        assert.deepEqual(idsOf(env.state.userQueue), ['existing', 's5', 's4', 's2', 's1']);

        // 4. Outside #view-playlist (e.g. from Library context menu), raw order is used
        env.ui.switchView('library');
        env.state.userQueue = [];
        await env.player.addPlaylistToQueue('Roadtrip Favorites');
        assert.deepEqual(idsOf(env.state.userQueue), ['s1', 's2', 's3', 's4', 's5']);
    });

    await t.test('Switching playlists resets search query, while removing a song preserves filter and sort state', async () => {
        const env = loadRealPlaylistAndLibraryRuntime({
            playlists: {
                'Roadtrip Favorites': SAMPLE_SONGS,
                'Chill Mix': [
                    { id: 'c1', name: 'Ocean Eyes', artist: 'Billie Eilish', duration: 200, img: 'c1.jpg' },
                    { id: 'c2', name: 'Nightcall', artist: 'Kavinsky', duration: 258, img: 'c2.jpg' }
                ]
            }
        });

        await env.ui.openPlaylist('Roadtrip Favorites');
        env.ui.setPlaylistSearch('midnight');
        env.ui.setPlaylistSort('title_asc');
        assert.deepEqual(idsOf(env.ui.playlistViewState.visibleSongs), ['s2', 's4', 's1', 's5']);

        // Remove song s4 -> filter ("midnight") and sort ("title_asc") must be preserved
        env.ui.removeSongFromPlaylist('Roadtrip Favorites', 's4');
        // openPlaylist is async; allow microtask flush
        await Promise.resolve();
        assert.equal(env.ui.playlistViewState.query, 'midnight');
        assert.equal(env.ui.playlistViewState.sortBy, 'title_asc');
        assert.deepEqual(idsOf(env.ui.playlistViewState.visibleSongs), ['s2', 's1', 's5']);

        // Opening a different playlist resets search query and sort
        await env.ui.openPlaylist('Chill Mix');
        assert.equal(env.ui.playlistViewState.query, '');
        assert.equal(env.ui.playlistViewState.sortBy, 'custom');
        assert.deepEqual(idsOf(env.ui.playlistViewState.visibleSongs), ['c1', 'c2']);
    });

    await t.test('Liked Songs works with search and date_desc sorting without mutating state.likedIds', async () => {
        const env = loadRealPlaylistAndLibraryRuntime({
            likedIds: [SAMPLE_SONGS[0], SAMPLE_SONGS[2], SAMPLE_SONGS[3]]
        });

        await env.ui.openPlaylist('Liked Songs');
        env.ui.setPlaylistSort('date_desc');
        assert.deepEqual(idsOf(env.ui.playlistViewState.visibleSongs), ['s4', 's3', 's1']);
        assert.deepEqual(idsOf(env.state.likedIds), ['s1', 's3', 's4']);
    });

    await t.test('ui.filterLibraryContent filters user .pl-card tiles while keeping .pl-action-card tiles visible', () => {
        const env = loadRealPlaylistAndLibraryRuntime();

        const makeCard = (classes, text) => makeElement('', classes, text);
        const actionCards = [
            makeCard(['pl-card', 'pl-action-card'], 'Create Playlist Start a fresh mix'),
            makeCard(['pl-card', 'pl-action-card'], 'Vibe Mix Curate any mood'),
            makeCard(['pl-card', 'pl-action-card'], 'Import Spotify Bring your playlists')
        ];
        const userCards = [
            makeCard(['pl-card'], 'Roadtrip Favorites 18 tracks'),
            makeCard(['pl-card'], 'Gym Pump 12 tracks'),
            makeCard(['pl-card'], 'Late Night Roadtrip 9 tracks')
        ];

        const attachQuerySelectorAll = (panel) => {
            panel.querySelectorAll = (selector) => {
                assert.ok(
                    selector.includes('.pl-card:not(.pl-action-card)'),
                    `Expected selector to include .pl-card:not(.pl-action-card), got: ${selector}`
                );
                // Return only user .pl-card elements matching :not(.pl-action-card)
                return userCards;
            };
        };

        attachQuerySelectorAll(env.allPanel);
        attachQuerySelectorAll(env.playlistsPanel);

        // Test on 'all' tab
        env.ui.activeLibraryTab = 'all';
        env.ui.filterLibraryContent('roadtrip');
        assert.equal(userCards[0].style.display, '');
        assert.equal(userCards[1].style.display, 'none');
        assert.equal(userCards[2].style.display, '');
        actionCards.forEach(c => assert.equal(c.style.display, '', 'Action card must remain visible'));

        // Test clearing filter
        env.ui.filterLibraryContent('');
        userCards.forEach(c => assert.equal(c.style.display, ''));

        // Test on 'playlists' tab
        env.ui.activeLibraryTab = 'playlists';
        env.ui.filterLibraryContent('gym');
        assert.equal(userCards[0].style.display, 'none');
        assert.equal(userCards[1].style.display, '');
        assert.equal(userCards[2].style.display, 'none');
        actionCards.forEach(c => assert.equal(c.style.display, '', 'Action card must remain visible on Playlists tab'));
    });

});
