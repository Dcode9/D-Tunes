const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const utilsSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'utils.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');
const contextMenuSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'context-menu.js'), 'utf8');

function decodeHtmlEntities(str) {
    return String(str)
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

function parseAttributes(tagHtml) {
    const attrs = {};
    const dataset = {};
    const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
    let match;
    while ((match = attrRe.exec(tagHtml)) !== null) {
        const [, name, rawVal] = match;
        const decoded = decodeHtmlEntities(rawVal);
        attrs[name] = decoded;
        if (name.startsWith('data-')) {
            const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            dataset[camel] = decoded;
        }
    }
    return { attrs, dataset };
}

function makeElementFromTag(tagHtml, parent = null) {
    const { attrs, dataset } = parseAttributes(tagHtml);
    const el = {
        attrs,
        dataset,
        parentElement: parent,
        classList: {
            add: () => {},
            remove: () => {},
            toggle: () => {},
            contains: () => false
        },
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        matches: (selector) => {
            if (selector === '[data-action]') return 'data-action' in attrs;
            if (selector === '[data-dblclick-action]') return 'data-dblclick-action' in attrs;
            if (selector === '[data-action="show-playlist-menu"]') return attrs['data-action'] === 'show-playlist-menu';
            if (selector === '[data-action="show-song-menu"]') return attrs['data-action'] === 'show-song-menu';
            return false;
        },
        closest(selector) {
            let cur = this;
            while (cur) {
                if (cur.matches(selector)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
    };
    return el;
}

function extractTagsWithAttr(html, attrName) {
    const re = new RegExp(`<[^>]+\\b${attrName}="[^"]*"[^>]*>`, 'g');
    return html.match(re) || [];
}

function createRuntime() {
    const docListeners = { click: [], dblclick: [] };
    const elementsById = new Map();
    const calls = {
        openPlaylist: [],
        showPlaylist: [],
        showSong: [],
        addSongToPlaylist: [],
        openAlbum: [],
        openArtist: [],
        playFromCollection: [],
        playContext: [],
        likeSong: [],
        toggleArtistLike: [],
        removeSongFromPlaylist: [],
        removeFromQueue: [],
        performFullSearch: [],
        removeFromSearchHistory: []
    };

    const makeStubEl = (id) => {
        const classes = new Set();
        return {
            id,
            innerHTML: '',
            textContent: '',
            value: '',
            style: {},
            blurred: false,
            blur() { this.blurred = true; },
            classList: {
                add: (c) => classes.add(c),
                remove: (c) => classes.delete(c),
                toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
                contains: (c) => classes.has(c)
            },
            addEventListener: () => {},
            querySelectorAll: () => [],
            closest: () => null,
            contains: () => false
        };
    };

    const ensureEl = (id) => {
        if (!elementsById.has(id)) elementsById.set(id, makeStubEl(id));
        return elementsById.get(id);
    };

    const songStoreMap = new Map();
    let songCounter = 0;
    const songStore = {
        songs: songStoreMap,
        add: (song) => {
            const key = `s_${++songCounter}`;
            songStoreMap.set(key, song);
            return key;
        },
        get: (id) => songStoreMap.get(String(id)),
        clear: () => songStoreMap.clear()
    };

    const state = {
        playlists: {},
        likedArtists: [],
        likedIds: [],
        libraryIds: [],
        playHistory: [],
        searchHistory: [],
        queue: [],
        userQueue: [],
        currentTrack: null,
        playing: false
    };

    const win = {
        addEventListener: () => {},
        removeEventListener: () => {},
        __dtunesIsOffline: () => false,
        __dtunesIsOnline: () => true,
        innerWidth: 1280,
        innerHeight: 800
    };

    const doc = {
        addEventListener: (type, fn, capture = false) => {
            if (!docListeners[type]) docListeners[type] = [];
            docListeners[type].push({ fn, capture: Boolean(capture) });
        },
        getElementById: (id) => ensureEl(id),
        querySelectorAll: () => [],
        createElement: () => ({ innerHTML: '', value: '' }),
        documentElement: { style: { setProperty: () => {} }, getAttribute: () => null },
        body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } }
    };

    const context = vm.createContext({
        window: win,
        document: doc,
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (cb) => cb(),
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
        URL,
        HTMLImageElement: function HTMLImageElement() {},
        FALLBACK_ART: 'DTunes.svg',
        state,
        songStore,
        offlineStore: { isDownloaded: () => false, usage: () => ({ count: 0, bytes: 0 }), list: () => Promise.resolve([]) },
        deviceMode: { isMobileUI: () => false },
        playContext: (type, id) => calls.playContext.push({ type, id }),
        player: {
            isLiked: () => false,
            isInLibrary: () => false,
            likeSong: (id) => calls.likeSong.push(id),
            addNext: () => {},
            addToQueue: () => {},
            removeFromQueue: (section, index) => calls.removeFromQueue.push({ section, index })
        },
        jiosaavnAPI: {
            searchSongs: async () => [],
            searchAll: async () => ({ top: null, songs: [], albums: [], artists: [] })
        },
        stripTouchHoverClasses: () => {}
    });

    vm.runInContext(utilsSource, context, { filename: 'utils.js' });
    vm.runInContext(contextMenuSource, context, { filename: 'context-menu.js' });
    vm.runInContext(uiSource, context, { filename: 'ui.js' });
    vm.runInContext(searchSource, context, { filename: 'search.js' });

    const { ui, ctxMenu, searchManager, utils } = vm.runInContext('({ ui, ctxMenu, searchManager, utils })', context);
    const originalPerformFullSearch = searchManager.performFullSearch;

    // Spy on dispatch targets while keeping real HTML-rendering methods intact
    ui.openPlaylist = (name) => calls.openPlaylist.push(name);
    ui.addSongToPlaylist = (name) => calls.addSongToPlaylist.push(name);
    ui.openAlbum = (id) => calls.openAlbum.push(id);
    ui.openArtist = (id, name) => calls.openArtist.push({ id, name });
    ui.playFromCollection = (collectionKey, index) => calls.playFromCollection.push({ collectionKey, index });
    ui.toggleArtistLike = (artist) => calls.toggleArtistLike.push(artist);
    ui.removeSongFromPlaylist = (playlistName, songId) => calls.removeSongFromPlaylist.push({ playlistName, songId });
    ctxMenu.showPlaylist = (event, name) => calls.showPlaylist.push({ event, name });
    ctxMenu.showSong = (event, storeId, playlistName) => calls.showSong.push({ event, storeId, playlistName });
    searchManager.performFullSearch = (query) => calls.performFullSearch.push(query);
    searchManager.removeFromSearchHistory = (songId) => calls.removeFromSearchHistory.push(songId);

    const dispatch = (type, target) => {
        const event = {
            type,
            target,
            stopped: false,
            immediateStopped: false,
            stopPropagation() { this.stopped = true; },
            stopImmediatePropagation() { this.stopped = true; this.immediateStopped = true; }
        };
        const listeners = docListeners[type] || [];
        // Run capture listeners first, then bubble listeners
        const ordered = [
            ...listeners.filter((l) => l.capture),
            ...listeners.filter((l) => !l.capture)
        ];
        for (const listener of ordered) {
            listener.fn(event);
            if (event.immediateStopped) break;
        }
        return event;
    };

    return { context, utils, ui, ctxMenu, searchManager, originalPerformFullSearch, state, songStore, calls, ensureEl, dispatch };
}

test('Static audit: zero utils.escapeJs call sites remain in ui.js, search.js, and context-menu.js', () => {
    assert.equal(uiSource.includes('escapeJs'), false, 'src/js/ui.js must not call utils.escapeJs');
    assert.equal(searchSource.includes('escapeJs'), false, 'src/js/search.js must not call utils.escapeJs');
    assert.equal(contextMenuSource.includes('escapeJs'), false, 'src/js/context-menu.js must not call utils.escapeJs');
});

test('Defense in depth: utils.escapeJs blocks HTML-entity breakout and escapes special JS characters', () => {
    const { utils } = createRuntime();

    const payloads = [
        "playlist&#39;),__inertMarker(),(&#39;",
        "rock &apos;),__inertMarker(),(&apos;",
        "mix &quot;),__inertMarker(),(&quot;",
        "quote's & \"double\" \\backslash\\ `tick`",
        "line1\nline2\rline3\u2028line4\u2029line5"
    ];

    for (const payload of payloads) {
        const escaped = utils.escapeJs(payload);
        const htmlMarkup = `<div class="pl-card group" onclick="ui.openPlaylist('${escaped}')"></div>`;
        const attrMatch = htmlMarkup.match(/onclick="([^"]*)"/);
        assert.ok(attrMatch, 'onclick attribute must remain properly delimited');

        // Simulate HTML5 attribute entity decoding before JS execution
        const decodedHandler = decodeHtmlEntities(attrMatch[1]);
        let received = null;
        let markerInvoked = false;
        const evalCtx = vm.createContext({
            ui: { openPlaylist: (val) => { received = val; } },
            __inertMarker: () => { markerInvoked = true; }
        });
        vm.runInContext(decodedHandler, evalCtx);

        assert.equal(markerInvoked, false, `__inertMarker must never run for payload: ${payload}`);
        assert.equal(received, payload, `Literal string must round-trip for payload: ${payload}`);
    }
});

test('Delegated handlers: playlists and playlist context menu pass literal special characters and preserve stopPropagation', () => {
    const { ui, ctxMenu, state, calls, ensureEl, dispatch } = createRuntime();
    ctxMenu.init();

    const trickyName = `playlist&#39;),__inertMarker(),(&#39; &apos; &quot; ' " \\`;
    state.playlists[trickyName] = [{ id: 't1', name: 'Track 1', artist: 'Artist 1' }];

    ui.renderPlaylists();
    const gridHtml = ensureEl('playlists-grid').innerHTML;
    assert.equal(gridHtml.includes('openPlaylist('), false, 'Playlist card must not use inline onclick');
    assert.equal(gridHtml.includes('showPlaylist('), false, 'Playlist menu button must not use inline onclick');

    const cardTag = extractTagsWithAttr(gridHtml, 'data-action').find((t) => t.includes('open-playlist'));
    const menuTag = extractTagsWithAttr(gridHtml, 'data-action').find((t) => t.includes('show-playlist-menu'));
    assert.ok(cardTag && menuTag, 'Expected data-action attributes on playlist card and menu button');

    const cardEl = makeElementFromTag(cardTag);
    const menuBtnEl = makeElementFromTag(menuTag, cardEl);

    // Clicking the card opens the playlist with the exact literal name
    dispatch('click', cardEl);
    assert.deepEqual(calls.openPlaylist, [trickyName]);
    assert.equal(calls.showPlaylist.length, 0);

    // Clicking the nested menu button stops propagation and opens the playlist context menu without opening the playlist
    const menuEv = dispatch('click', menuBtnEl);
    assert.equal(menuEv.stopped, true, 'Menu button click must call stopPropagation');
    assert.equal(calls.openPlaylist.length, 1, 'Parent playlist card must not fire when clicking menu button');
    assert.equal(calls.showPlaylist.length, 1);
    assert.equal(calls.showPlaylist[0].name, trickyName);
});

test('Delegated handlers: playlist selector modal passes literal playlist name to ui.addSongToPlaylist', () => {
    const { ctxMenu, state, songStore, calls, ensureEl, dispatch } = createRuntime();
    const trickyName = `Hits &#39;90s &apos; &quot; ' " \\`;
    state.playlists[trickyName] = [];
    ctxMenu.activeStoreId = songStore.add({ id: 'song-1', name: 'Song', artist: 'Artist' });

    ctxMenu.showPlaylistSelector();
    const listHtml = ensureEl('playlist-selector-list').innerHTML;
    assert.equal(listHtml.includes('onclick='), false, 'Playlist selector buttons must not use inline onclick');

    const btnTag = extractTagsWithAttr(listHtml, 'data-action')[0];
    assert.ok(btnTag, 'Expected playlist selector button with data-action');
    dispatch('click', makeElementFromTag(btnTag));

    assert.deepEqual(calls.addSongToPlaylist, [trickyName]);
});

test('Delegated handlers: artist cards use artistStore opaque keys and preserve stopPropagation', () => {
    const { ui, calls, dispatch } = createRuntime();
    const trickyArtist = {
        id: `art&#39;),__inertMarker(),(&#39; &quot; ' \\`,
        name: `O'Connor & "Friends" &#39; \\`,
        artist: `Artist &apos; "Tag"`,
        img: 'https://example.com/a.jpg',
        type: 'artist'
    };

    const artistCardHtml = ui.createArtistCard(trickyArtist);
    assert.equal(artistCardHtml.includes('onclick='), false, 'Artist card must not use inline onclick');

    const tags = extractTagsWithAttr(artistCardHtml, 'data-action');
    const cardEl = makeElementFromTag(tags.find((t) => t.includes('open-artist')));
    const playBtnEl = makeElementFromTag(tags.find((t) => t.includes('play-context')), cardEl);
    const likeBtnEl = makeElementFromTag(tags.find((t) => t.includes('toggle-artist-like')), cardEl);

    // Click card -> openArtist
    dispatch('click', cardEl);
    assert.deepEqual(calls.openArtist, [{ id: trickyArtist.id, name: trickyArtist.name }]);

    // Click nested play button -> playContext with stopPropagation
    const playEv = dispatch('click', playBtnEl);
    assert.equal(playEv.stopped, true);
    assert.deepEqual(calls.playContext, [{ type: 'artist', id: trickyArtist.id }]);
    assert.equal(calls.openArtist.length, 1);

    // Click nested unlike button -> toggleArtistLike with exact object from artistStore, stopping propagation
    const ev = dispatch('click', likeBtnEl);
    assert.equal(ev.stopped, true);
    assert.equal(calls.openArtist.length, 1);
    assert.equal(calls.playContext.length, 1);
    assert.equal(calls.toggleArtistLike.length, 1);
    assert.deepEqual({ ...calls.toggleArtistLike[0] }, trickyArtist);

    // Also test createCard for type: 'artist' and type: 'album'
    const searchArtistHtml = ui.createCard(trickyArtist);
    const searchArtistLikeTag = extractTagsWithAttr(searchArtistHtml, 'data-action').find((t) => t.includes('toggle-artist-like'));
    assert.ok(searchArtistLikeTag, 'Search artist card must use data-action="toggle-artist-like"');
    dispatch('click', makeElementFromTag(searchArtistLikeTag));
    assert.equal(calls.toggleArtistLike.length, 2);
    assert.deepEqual({ ...calls.toggleArtistLike[1] }, trickyArtist);

    const trickyAlbum = { id: `alb&#39;&apos;&quot;'\\`, name: 'Album', artist: 'Artist', img: 'a.jpg', type: 'album' };
    const albumCardHtml = ui.createCard(trickyAlbum);
    const albumTag = extractTagsWithAttr(albumCardHtml, 'data-action').find((t) => t.includes('open-album'));
    assert.ok(albumTag, 'Album card must use data-action="open-album"');
    dispatch('click', makeElementFromTag(albumTag));
    assert.deepEqual(calls.openAlbum, [trickyAlbum.id]);
});

test('Delegated handlers: track likes, queue removal, and playlist song removal handle special characters', () => {
    const { ui, calls, dispatch } = createRuntime();
    const trickyId = `trk&#39;),__inertMarker(),(&#39;&apos;&quot;'\\`;
    const trickyPlaylist = `My &#39;List&quot; \\`;
    const song = { id: trickyId, name: 'Track', artist: 'Artist', img: 'a.jpg' };

    // 1. Island heart button click
    const islandHtml = ui.createNowPlayingInner(song, '', null, 'island');
    const heartTag = extractTagsWithAttr(islandHtml, 'data-action').find((t) => t.includes('like-song'));
    assert.ok(heartTag, 'Island heart button must use data-action="like-song"');
    const heartEv = dispatch('click', makeElementFromTag(heartTag));
    assert.equal(heartEv.stopped, true);
    assert.equal(calls.likeSong[0], trickyId);

    // 2. Song card dblclick
    const cardHtml = ui.createCard(song);
    const dblCardTag = extractTagsWithAttr(cardHtml, 'data-dblclick-action')[0];
    assert.ok(dblCardTag, 'Song card must use data-dblclick-action="like-song"');
    dispatch('dblclick', makeElementFromTag(dblCardTag));
    assert.equal(calls.likeSong[1], trickyId);

    // 3. Queue pill dblclick + remove button click
    const queueHtml = ui.createQueuePill(song, 'manual', 3);
    const dblQueueTag = extractTagsWithAttr(queueHtml, 'data-dblclick-action')[0];
    const removeQueueTag = extractTagsWithAttr(queueHtml, 'data-action').find((t) => t.includes('remove-from-queue'));
    assert.ok(dblQueueTag && removeQueueTag);
    dispatch('dblclick', makeElementFromTag(dblQueueTag));
    assert.equal(calls.likeSong[2], trickyId);
    const rmQueueEv = dispatch('click', makeElementFromTag(removeQueueTag));
    assert.equal(rmQueueEv.stopped, true);
    assert.deepEqual(calls.removeFromQueue, [{ section: 'manual', index: 3 }]);

    // 4. List row dblclick + remove from playlist + playFromCollection + showSongMenu
    const rowHtml = ui.createListRow(song, trickyPlaylist, { collectionKey: 'playlist', index: 4 });
    const dblRowTag = extractTagsWithAttr(rowHtml, 'data-dblclick-action')[0];
    const rowActionTags = extractTagsWithAttr(rowHtml, 'data-action');
    const removePlTag = rowActionTags.find((t) => t.includes('remove-song-from-playlist'));
    const playColTag = rowActionTags.find((t) => t.includes('play-from-collection'));
    const songMenuTag = rowActionTags.find((t) => t.includes('show-song-menu'));
    assert.ok(dblRowTag && removePlTag && playColTag && songMenuTag);
    dispatch('dblclick', makeElementFromTag(dblRowTag));
    assert.equal(calls.likeSong[3], trickyId);
    const rmPlEv = dispatch('click', makeElementFromTag(removePlTag));
    assert.equal(rmPlEv.stopped, true);
    assert.deepEqual(calls.removeSongFromPlaylist, [{ playlistName: trickyPlaylist, songId: trickyId }]);
    dispatch('click', makeElementFromTag(playColTag));
    assert.deepEqual(calls.playFromCollection, [{ collectionKey: 'playlist', index: 4 }]);
    const songMenuEv = dispatch('click', makeElementFromTag(songMenuTag));
    assert.equal(songMenuEv.stopped, true);
    assert.equal(calls.showSong.length, 1);
    assert.equal(calls.showSong[0].playlistName, trickyPlaylist);
});

test('Delegated handlers: search queries, recent search history, and top result pass literal special characters', async () => {
    const { searchManager, originalPerformFullSearch, utils, ui, state, calls, ensureEl, dispatch, context } = createRuntime();
    const trickyId = `srch&#39;),__inertMarker(),(&#39;&apos;&quot;'\\`;
    const trickyQuery = `query&#39;),__inertMarker(),(&#39; &apos; &quot; ' " \\`;

    // 1. Recent search history: dblclick to like & click remove button
    state.searchHistory = [{ id: trickyId, name: 'Song', artist: 'Artist', img: 'a.jpg' }];
    searchManager.renderSearchHistory();
    const histHtml = ensureEl('search-history-list').innerHTML;
    const dblHistTag = extractTagsWithAttr(histHtml, 'data-dblclick-action')[0];
    const rmHistTag = extractTagsWithAttr(histHtml, 'data-action').find((t) => t.includes('remove-search-history'));
    assert.ok(dblHistTag && rmHistTag);
    dispatch('dblclick', makeElementFromTag(dblHistTag));
    assert.equal(calls.likeSong[0], trickyId);
    const rmHistEv = dispatch('click', makeElementFromTag(rmHistTag));
    assert.equal(rmHistEv.stopped, true);
    assert.deepEqual(calls.removeFromSearchHistory, [trickyId]);

    // 2. Quick search "See all results" button
    const safeQ = utils.escapeHtml(trickyQuery);
    const seeAllHtml = `<button type="button" class="quick-search-all-btn" data-action="search-all-results" data-search-query="${safeQ}"></button>`;
    dispatch('click', makeElementFromTag(seeAllHtml));
    assert.deepEqual(calls.performFullSearch, [trickyQuery]);

    // 3. Top result card rendered by real performFullSearch
    context.jiosaavnAPI.searchAll = async () => ({
        top: { id: trickyId, name: 'Top Track', artist: 'Top Artist', img: 'a.jpg', type: 'song' },
        songs: [],
        albums: [],
        artists: []
    });
    ui.switchView = () => {};
    await originalPerformFullSearch('test');
    const topHtml = ensureEl('search-top-result').innerHTML;
    const topDblTag = extractTagsWithAttr(topHtml, 'data-dblclick-action')[0];
    const topLikeTag = extractTagsWithAttr(topHtml, 'data-action').find((t) => t.includes('like-song'));
    assert.ok(topDblTag && topLikeTag);
    dispatch('dblclick', makeElementFromTag(topDblTag));
    const topLikeEv = dispatch('click', makeElementFromTag(topLikeTag));
    assert.equal(topLikeEv.stopped, true);
    assert.deepEqual(calls.likeSong, [trickyId, trickyId, trickyId]);
});
