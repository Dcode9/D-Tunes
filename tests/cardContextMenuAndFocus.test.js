const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const contextMenuSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'context-menu.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const stylesSource = fs.readFileSync(path.join(ROOT, 'src', 'css', 'styles.css'), 'utf8');

function createClassList(initial = []) {
    const set = new Set(initial);
    return {
        add(...cls) { cls.forEach(c => set.add(c)); },
        remove(...cls) { cls.forEach(c => set.delete(c)); },
        toggle(c, force) {
            if (force === undefined) {
                if (set.has(c)) { set.delete(c); return false; }
                set.add(c); return true;
            }
            if (force) set.add(c); else set.delete(c);
            return Boolean(force);
        },
        contains(c) { return set.has(c); }
    };
}

function createMockElement(id, { classes = [], offsetWidth = 220, offsetHeight = 280, rect = null } = {}) {
    return {
        id,
        classList: createClassList(classes),
        style: {},
        textContent: '',
        innerHTML: '',
        offsetWidth,
        offsetHeight,
        onclick: null,
        getBoundingClientRect: () => rect || { left: 100, top: 120, right: 240, bottom: 160, width: 140, height: 40 }
    };
}

function loadContextMenuRuntime({ isMobile = false, innerWidth = 1280, innerHeight = 800 } = {}) {
    const docListeners = new Map();
    const elements = new Map();

    const ids = [
        'context-menu', 'cm-song-options', 'cm-playlist-options', 'cm-daily-mix-options',
        'cm-play-next', 'cm-add-queue', 'cm-add-playlist', 'cm-remove-playlist', 'cm-remove-playlist-label',
        'cm-like-song', 'cm-like-song-label', 'cm-add-library', 'cm-add-library-label',
        'cm-download', 'cm-download-label', 'cm-go-artist', 'cm-go-album', 'cm-copy-link', 'cm-nav-divider',
        'cm-rec-divider', 'cm-dislike-song', 'cm-dislike-song-label', 'cm-report-ai', 'cm-report-ai-label',
        'cm-pl-play', 'cm-pl-play-next', 'cm-pl-add-queue', 'cm-pl-edit', 'cm-pl-delete',
        'cm-dm-play', 'cm-dm-shuffle', 'cm-dm-play-next', 'cm-dm-add-queue', 'cm-dm-save', 'cm-dm-save-label', 'cm-dm-open',
        'profile-dropdown', 'playlist-selector-modal', 'playlist-selector-list'
    ];
    for (const id of ids) {
        const hiddenByDefault = id === 'context-menu' || id === 'cm-playlist-options' || id === 'cm-daily-mix-options' || id === 'cm-remove-playlist';
        elements.set(id, createMockElement(id, { classes: hiddenByDefault ? ['hidden'] : [] }));
    }

    const songs = new Map();
    const songStore = {
        add(song) {
            const key = `song:${song.id}`;
            songs.set(key, song);
            return key;
        },
        get(id) { return songs.get(String(id)); }
    };

    const calls = {
        playEntirePlaylist: [],
        shufflePlayPlaylist: [],
        playPlaylistNext: [],
        addPlaylistToQueue: [],
        savePlaylistToLibrary: [],
        openDailyMixPreview: [],
        removeSongFromPlaylist: [],
        openArtist: [],
        addNext: [],
        addToQueue: []
    };

    let savedMixIds = new Set();

    const body = { classList: createClassList([]) };
    const document = {
        body,
        getElementById(id) { return elements.get(id) || null; },
        querySelector() { return null; },
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
        },
        dispatch(type, event) {
            for (const fn of (docListeners.get(type) || [])) fn(event);
        }
    };

    const win = {
        innerWidth,
        innerHeight,
        aiHome: {
            playEntirePlaylist: (id) => calls.playEntirePlaylist.push(id),
            shufflePlayPlaylist: (id) => calls.shufflePlayPlaylist.push(id),
            playPlaylistNext: (id) => calls.playPlaylistNext.push(id),
            addPlaylistToQueue: (id) => calls.addPlaylistToQueue.push(id),
            savePlaylistToLibrary: (id) => calls.savePlaylistToLibrary.push(id),
            openDailyMixPreview: (id) => calls.openDailyMixPreview.push(id),
            isMixSaved: (id) => savedMixIds.has(id)
        }
    };

    const context = vm.createContext({
        window: win,
        document,
        songStore,
        state: { playlists: {} },
        deviceMode: { isMobileUI: () => isMobile },
        player: {
            isLiked: () => false,
            isInLibrary: () => false,
            isDisliked: () => false,
            addNext: (s) => calls.addNext.push(s),
            addToQueue: (s) => calls.addToQueue.push(s),
            likeSong: () => {},
            addToLibrary: () => {},
            addPlaylistNext: () => {},
            addPlaylistToQueue: () => {}
        },
        ui: {
            removeSongFromPlaylist: (pl, id) => calls.removeSongFromPlaylist.push({ pl, id }),
            openArtist: (id, name) => calls.openArtist.push({ id, name }),
            openAlbum: () => {},
            copyEntityLink: () => {},
            playPlaylist: () => {},
            openPlaylistEditor: () => {},
            deletePlaylist: () => {}
        },
        utils: {
            escapeJs: (s) => String(s ?? ''),
            escapeHtml: (s) => String(s ?? '')
        },
        Math,
        String,
        Boolean,
        Array,
        Object
    });

    vm.runInContext(`${contextMenuSource}\n;window.ctxMenu = ctxMenu;`, context);
    context.window.ctxMenu.init();

    return {
        ctxMenu: context.window.ctxMenu,
        document,
        elements,
        songStore,
        calls,
        setSavedMixes: (idsArr) => { savedMixIds = new Set(idsArr); }
    };
}

function makeTarget({ attrs = {}, closestMap = {}, isContentEditable = false, rect = null } = {}) {
    return {
        isContentEditable,
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
        closest(selector) {
            if (Object.prototype.hasOwnProperty.call(closestMap, selector)) {
                return closestMap[selector];
            }
            return null;
        },
        getBoundingClientRect: () => rect || { left: 200, top: 150, right: 320, bottom: 210, width: 120, height: 60 }
    };
}

function loadUiCardHelpers({ isOffline = false } = {}) {
    const songMap = new Map();
    const songStore = {
        add(song) {
            const kind = (song.type === 'album' || song.type === 'artist') ? song.type : 'song';
            const key = `${kind}:${song.id}`;
            songMap.set(key, song);
            return key;
        },
        get(id) { return songMap.get(String(id)); }
    };
    const state = {
        currentTrack: null,
        playing: false,
        likedIds: [],
        likedArtists: [],
        playlists: {}
    };
    const context = vm.createContext({
        window: {
            __dtunesIsOffline: () => isOffline,
            __dtunesIsOnline: () => !isOffline,
            dtunesIsOfflineTrack: () => false
        },
        document: {
            getElementById: () => null,
            querySelectorAll: () => [],
            querySelector: () => null,
            addEventListener: () => {}
        },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        navigator: { onLine: !isOffline },
        state,
        songStore,
        FALLBACK_ART: 'DTunes.svg',
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        utils: {
            escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
            escapeJs: (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;'),
            getThumbArtUrl: (u) => u
        },
        player: { isLiked: () => false },
        console,
        Math,
        Date,
        JSON,
        String,
        Number,
        Boolean,
        Array,
        Object,
        RegExp,
        Set,
        Map,
        encodeURIComponent
    });
    vm.runInContext(`${uiSource}\n;window.__ui = ui;`, context);
    return { ui: context.window.__ui, songStore };
}

test('index.html defines #cm-daily-mix-options with all six Daily Mix actions', () => {
    assert.ok(indexHtml.includes('id="cm-daily-mix-options"'), 'index.html must include #cm-daily-mix-options');
    for (const id of ['cm-dm-play', 'cm-dm-shuffle', 'cm-dm-play-next', 'cm-dm-add-queue', 'cm-dm-save', 'cm-dm-open']) {
        assert.ok(indexHtml.includes(`id="${id}"`), `index.html must include #${id} button`);
    }
});

test('delegated contextmenu opens song menu for song cards and playlist rows with playlist context', () => {
    const { ctxMenu, document, elements, songStore } = loadContextMenuRuntime();
    const storeId = songStore.add({ id: 'trk_1', name: 'Sheesha', artist: 'Mitta Ror', artistId: 'art_1', albumId: 'alb_1' });

    const songCardEl = makeTarget({ attrs: { 'data-store-id': storeId } });
    const cardTarget = makeTarget({ closestMap: { '[data-store-id]': songCardEl } });
    let prevented = false;
    document.dispatch('contextmenu', {
        target: cardTarget,
        clientX: 350,
        clientY: 220,
        preventDefault() { prevented = true; }
    });

    assert.equal(prevented, true, 'Right-clicking a song card should prevent native menu');
    assert.equal(ctxMenu.activeStoreId, storeId);
    assert.equal(ctxMenu.activeSongPlaylist, null);
    assert.equal(elements.get('context-menu').classList.contains('hidden'), false);
    assert.equal(elements.get('cm-song-options').classList.contains('hidden'), false);
    assert.equal(elements.get('cm-daily-mix-options').classList.contains('hidden'), true);
    assert.equal(elements.get('cm-remove-playlist').classList.contains('hidden'), true);

    const playlistRowEl = makeTarget({
        attrs: { 'data-store-id': storeId, 'data-context-playlist': 'Road Trip' }
    });
    const rowTarget = makeTarget({ closestMap: { '[data-store-id]': playlistRowEl } });
    prevented = false;
    document.dispatch('contextmenu', {
        target: rowTarget,
        clientX: 400,
        clientY: 260,
        preventDefault() { prevented = true; }
    });

    assert.equal(prevented, true, 'Right-clicking a playlist row should prevent native menu');
    assert.equal(ctxMenu.activeSongPlaylist, 'Road Trip');
    assert.equal(elements.get('cm-remove-playlist').classList.contains('hidden'), false);
    assert.equal(elements.get('cm-remove-playlist-label').textContent, 'Remove from Playlist');
});

test('delegated contextmenu opens Daily Mix menu and wires all overflow actions', () => {
    const { ctxMenu, document, elements, calls, setSavedMixes } = loadContextMenuRuntime();
    setSavedMixes(['daily_mix_1']);

    const dmEl = makeTarget({ attrs: { 'data-daily-mix-id': 'daily_mix_1' } });
    const target = makeTarget({ closestMap: { '[data-daily-mix-id]': dmEl } });
    let prevented = false;
    document.dispatch('contextmenu', {
        target,
        clientX: 300,
        clientY: 420,
        preventDefault() { prevented = true; }
    });

    assert.equal(prevented, true, 'Right-clicking a Daily Mix card should prevent native menu');
    assert.equal(ctxMenu.activeDailyMixId, 'daily_mix_1');
    assert.equal(elements.get('context-menu').classList.contains('hidden'), false);
    assert.equal(elements.get('cm-daily-mix-options').classList.contains('hidden'), false);
    assert.equal(elements.get('cm-song-options').classList.contains('hidden'), true);
    assert.equal(elements.get('cm-playlist-options').classList.contains('hidden'), true);
    assert.equal(elements.get('cm-dm-save-label').textContent, 'Saved in Library');

    elements.get('cm-dm-play').onclick();
    elements.get('cm-dm-shuffle').onclick();
    elements.get('cm-dm-play-next').onclick();
    elements.get('cm-dm-add-queue').onclick();
    elements.get('cm-dm-save').onclick();
    elements.get('cm-dm-open').onclick();

    assert.deepEqual(calls.playEntirePlaylist, ['daily_mix_1']);
    assert.deepEqual(calls.shufflePlayPlaylist, ['daily_mix_1']);
    assert.deepEqual(calls.playPlaylistNext, ['daily_mix_1']);
    assert.deepEqual(calls.addPlaylistToQueue, ['daily_mix_1']);
    assert.deepEqual(calls.savePlaylistToLibrary, ['daily_mix_1']);
    assert.deepEqual(calls.openDailyMixPreview, ['daily_mix_1']);
});

test('delegated contextmenu ignores inputs, textareas, contenteditable, non-media regions, and offline-blocked cards', () => {
    const { document, elements, songStore } = loadContextMenuRuntime();
    const storeId = songStore.add({ id: 'trk_2', name: 'Track', artist: 'Artist' });

    const editableCases = [
        makeTarget({ closestMap: { 'input, textarea, select, [contenteditable="true"], [contenteditable=""]': {} } }),
        makeTarget({ isContentEditable: true }),
        makeTarget({}) // non-media region
    ];

    for (const target of editableCases) {
        let prevented = false;
        document.dispatch('contextmenu', {
            target,
            clientX: 100,
            clientY: 100,
            preventDefault() { prevented = true; }
        });
        assert.equal(prevented, false, 'Native context menu must not be intercepted on editable or non-media regions');
        assert.equal(elements.get('context-menu').classList.contains('hidden'), true);
    }

    const offlineSongEl = makeTarget({ attrs: { 'data-store-id': storeId, 'aria-disabled': 'true' } });
    const offlineTarget = makeTarget({ closestMap: { '[data-store-id]': offlineSongEl, '[aria-disabled="true"]': offlineSongEl } });
    let prevented = false;
    document.dispatch('contextmenu', {
        target: offlineTarget,
        clientX: 100,
        clientY: 100,
        preventDefault() { prevented = true; }
    });
    assert.equal(prevented, false, 'Offline-disabled song without playlist context should not open song menu');
});

test('positionMenu clamps coordinates within viewport and falls back to trigger rect on keyboard events', () => {
    const { ctxMenu, elements } = loadContextMenuRuntime({ innerWidth: 800, innerHeight: 600 });
    const menu = elements.get('context-menu');

    // Clamp near bottom-right corner
    ctxMenu.showDailyMix({ clientX: 790, clientY: 590 }, 'mix_clamp');
    assert.equal(menu.style.left, `${800 - 220 - 12}px`);
    assert.equal(menu.style.top, `${600 - 280 - 12}px`);

    // Keyboard event (clientX=0, clientY=0) falls back to trigger bounding rect
    const triggerBtn = makeTarget({ rect: { left: 140, top: 180, right: 172, bottom: 212, width: 32, height: 32 } });
    ctxMenu.showDailyMix({ clientX: 0, clientY: 0, currentTarget: triggerBtn }, 'mix_kbd');
    assert.equal(menu.style.left, '172px');
    assert.equal(menu.style.top, '212px');
});

test('ui.createCard wires data-store-id, focusable .sc-art, clickable .sc-meta, and .sc-artist with fallback', () => {
    const { ui } = loadUiCardHelpers();

    const songHtml = ui.createCard({
        id: 's1',
        name: 'Sheesha',
        artist: 'Mitta Ror, Swara Verma',
        artistId: 'art_mitta',
        img: 'https://cdn.example.com/art.jpg'
    });

    assert.match(songHtml, /data-store-id="song:s1"/, 'Song card must carry data-store-id');
    assert.match(songHtml, /class="sc-art cursor-pointer" tabindex="0" role="button"/, '.sc-art must be keyboard-focusable with role="button"');
    assert.match(songHtml, /onkeydown="if\(\(event\.key==='Enter'\|\|event\.key===' '\)&&event\.target===this\)\{event\.preventDefault\(\);playSongById\('song:s1'\);\}"/, '.sc-art must activate playback on Enter or Space');
    assert.match(songHtml, /class="sc-meta cursor-pointer" onclick="playSongById\('song:s1'\)"/, '.sc-meta must play the song on click');
    assert.match(songHtml, /class="sc-artist sc-artist-link marquee-text" role="link" tabindex="0" onclick="event\.stopPropagation\(\); ui\.openArtist\('art_mitta', 'Mitta Ror'\)"/, '.sc-artist must stopPropagation and open primary artist');

    // Song without artist metadata falls back to card playback (no stopPropagation on .sc-artist)
    const noArtistHtml = ui.createCard({ id: 's2', name: 'Untitled', artist: '', img: 'https://cdn.example.com/art2.jpg' });
    assert.doesNotMatch(noArtistHtml, /sc-artist-link/, 'Song without artist metadata should not render artist link');
    assert.match(noArtistHtml, /<p class="sc-artist marquee-text"><\/p>/, 'Song without artist metadata should bubble clicks to .sc-meta');

    // Album context card must not carry data-store-id for song menu
    const albumHtml = ui.createCard({ id: 'alb1', type: 'album', name: 'Album', artist: 'Artist', img: 'https://cdn.example.com/alb.jpg' });
    assert.doesNotMatch(albumHtml, /data-store-id="/, 'Album card should not carry song data-store-id');
});

test('ui.createCard keeps offline-blocked song cards non-playable and without data-store-id', () => {
    const { ui } = loadUiCardHelpers({ isOffline: true });
    const offlineHtml = ui.createCard({ id: 'off1', name: 'Offline Track', artist: 'Artist', img: 'https://cdn.example.com/off.jpg' });

    assert.match(offlineHtml, /aria-disabled="true"/, 'Offline card must stay aria-disabled="true"');
    assert.doesNotMatch(offlineHtml, /data-store-id="/, 'Offline card must not expose song data-store-id');
    assert.doesNotMatch(offlineHtml, /playSongById/, 'Offline card must not bind playback handlers');
    assert.doesNotMatch(offlineHtml, /tabindex="0"/, 'Offline card artwork must not be keyboard-playable');
});

test('ui.createSongPill and ui.createListRow emit data-context-playlist when provided', () => {
    const { ui } = loadUiCardHelpers();
    const song = { id: 'p1', name: 'Track One', artist: 'Artist One', img: 'https://cdn.example.com/1.jpg' };

    const pillHtml = ui.createSongPill(song, "playSongById('song:p1')", 'playlist', 'Favorites');
    assert.match(pillHtml, /data-store-id="song:p1" data-context-playlist="Favorites"/);

    const rowHtml = ui.createListRow(song, 'Liked Songs');
    assert.match(rowHtml, /data-store-id="song:p1" data-context-playlist="Liked Songs"/);

    const noCtxRowHtml = ui.createListRow(song, null);
    assert.doesNotMatch(noCtxRowHtml, /data-context-playlist=/);
});

test('ai-hub Daily Mix card includes overflow button, keyboard preview, and playPlaylistNext', async () => {
    const env = createTestEnvironment();
    const container = env.document.getElementById('ai-hub-container');

    const state = {
        queue: [{ id: 'existing_q', name: 'Existing Q' }],
        userQueue: [{ id: 'existing_next', name: 'Existing Next' }],
        playlists: {},
        playHistory: [],
        likedIds: [],
        libraryIds: [],
        dislikedSongs: []
    };

    const toasts = [];
    let renderQueueCount = 0;
    let persistCount = 0;

    const mixSongs = [
        { id: 'm1', name: 'Mix Song 1', artist: 'Artist A', img: 'https://cdn.example.com/m1.jpg', url: 'https://cdn.example.com/m1.mp4' },
        { id: 'm2', name: 'Mix Song 2', artist: 'Artist B', img: 'https://cdn.example.com/m2.jpg', url: 'https://cdn.example.com/m2.mp4' }
    ];
    const jiosaavnAPI = {
        searchSongs: async (query) => query.includes('Mix Song 1') ? [mixSongs[0]] : [mixSongs[1]]
    };
    env.window.jiosaavnAPI = jiosaavnAPI;
    env.window.songStore = { add: (s) => `song:${s.id}`, get: () => null };
    env.window.ai = {
        generateCustomPlaylists: async () => [{
            title: 'Daily Mix 1',
            categoryTitle: 'Daily Mix 1',
            songs: [
                { title: 'Mix Song 1', artist: 'Artist A' },
                { title: 'Mix Song 2', artist: 'Artist B' }
            ]
        }]
    };
    env.window.dverse = { getSession: async () => ({ user: { id: 'u1' } }) };

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON, Map, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
        FALLBACK_ART: 'DTunes.svg',
        state,
        songStore: env.window.songStore,
        ui: {
            createCard: () => '<div class="sc-card"></div>',
            renderQueue: () => { renderQueueCount += 1; },
            showToast: (msg) => toasts.push(msg)
        },
        persist: { save: () => { persistCount += 1; } },
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            escapeJs: (s) => String(s ?? ''),
            getThumbArtUrl: (u) => u
        },
        player: { playDirect: () => {} },
        jiosaavnAPI
    });

    vm.runInContext(aiHubSource, context);

    // Verify Daily Mix cover card template in ai-hub.js
    assert.match(aiHubSource, /data-daily-mix-id="\$\{playlistId\}" tabindex="0" role="button"/, 'Daily Mix cover card must include data-daily-mix-id, tabindex="0", and role="button"');
    assert.match(aiHubSource, /class="scroll-card-menu-btn daily-mix-menu-btn absolute" onclick="event\.stopPropagation\(\); ctxMenu\.showDailyMix\(event, '\$\{playlistId\}'\)"/, 'Daily Mix cover card must render More Options button calling ctxMenu.showDailyMix');
    assert.match(aiHubSource, /onkeydown="if\(\(event\.key==='Enter'\|\|event\.key===' '\)&&event\.target===this\)\{event\.preventDefault\(\);window\.aiHome\.playEntirePlaylist\('\$\{playlistId\}'\);\}"/, 'Daily Mix cover card must activate playback on Enter or Space');

    assert.equal(typeof context.window.aiHome.playPlaylistNext, 'function', 'window.aiHome must expose playPlaylistNext');
    assert.equal(typeof context.window.aiHome.shufflePlayPlaylist, 'function', 'window.aiHome must expose shufflePlayPlaylist');
    assert.equal(typeof context.window.aiHome.isMixSaved, 'function', 'window.aiHome must expose isMixSaved');

    await context.window.aiHome.renderAIHome(true);
    const idMatch = container.innerHTML.match(/data-daily-mix-id="([^"]+)"/);
    assert.ok(idMatch, 'Rendered Daily Mix HTML must contain data-daily-mix-id');
    const mixId = idMatch[1];

    context.window.aiHome.playPlaylistNext(mixId);
    assert.deepEqual(
        state.userQueue.map(s => s.id),
        ['m1', 'm2', 'existing_next'],
        'playPlaylistNext must insert Daily Mix tracks at the front of state.userQueue'
    );
    assert.equal(renderQueueCount, 1);
    assert.equal(persistCount, 1);
    assert.ok(toasts.some(t => t.includes('play next')));
});

test('styles.css reveals .sc-play and .sc-menu-btn on :focus-within and styles .sc-art:focus-visible', () => {
    assert.match(stylesSource, /\.sc-card:focus-within\s+\.sc-play\s*\{[^}]*display:\s*block/, 'styles.css must reveal .sc-play on .sc-card:focus-within');
    assert.match(stylesSource, /\.sc-card:focus-within\s+\.sc-menu-btn/, 'styles.css must reveal .sc-menu-btn on .sc-card:focus-within');
    assert.match(stylesSource, /\.sc-art:focus-visible\s*\{[^}]*outline:/, 'styles.css must style .sc-art:focus-visible focus ring');
});
