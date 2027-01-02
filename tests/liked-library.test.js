const fs = require('fs'),path = require('path'),vm = require('vm'),assert = require('assert/strict');
const src=fs.readFileSync(path.join(__dirname, '../src/js/ui.js'),'utf8');
const state={likedIds:[],libraryIds:[],playHistory:[],queue:[],userQueue:[],currentTrack:null,likedArtists:[]};
const songStore={songs:new Map(),counter:0,add(s){let id='song_'+this.counter++;this.songs.set(id,s);return id}};
const nodes=new Map();let rendered=[];
const ctx={state,songStore,document:{getElementById:id=>nodes.get(id)||null},updateMarquees(){},console};
vm.createContext(ctx);vm.runInContext(src+';globalThis.ui=ui;',ctx);const ui=ctx.ui;
ui.createSongPill=(s,handler)=>{assert.equal(typeof s,'object');assert(s.id);rendered.push(s.id);return '<song>'+s.id+'</song>'};
ui.updateLibraryStats=()=>{};ui.renderDownloads=()=>{};
const A={id:'a',name:'Liked Amber',artist:'Fixture'},B={id:'b',name:'Library Blue',artist:'Fixture'},C={id:3,name:'Legacy Coral'};
function ids(xs){return Array.from(ui.resolveStoredSongList(xs).songs,x=>x.id)}
let count=0;function test(label,fn){fn();count++;console.log('PASS',label)}
test('objects/order preserved',()=>assert.deepEqual(ids([A,B]),['a','b']));
test('history ID metadata',()=>{state.playHistory=[A];assert.deepEqual(ids(['a']),['a'])});
test('library ID metadata',()=>{state.libraryIds=[B];assert.deepEqual(ids(['b']),['b'])});
test('liked ID metadata',()=>{state.likedIds=[A];assert.deepEqual(ids(['a']),['a'])});
test('current queue metadata',()=>{state.queue=[C];assert.deepEqual(ids(['3']),[3])});
test('song store metadata',()=>{songStore.songs.set('x',C);state.queue=[];assert.deepEqual(ids([3]),[3])});
test('dedupe normalized ID',()=>assert.deepEqual(ids([C,'3',3]),[3]));
test('bad entries safe',()=>assert.deepEqual(ids([null,undefined,false,{},[],{id:{}}]),[]));
test('unresolved IDs never become song strings',()=>assert.equal(ui.resolveStoredSongList(['unknown']).unresolved,1));
test('no state mutation',()=>{const s=JSON.stringify(state);ui.resolveStoredSongList(['unknown',A]);assert.equal(JSON.stringify(state),s)});
function draw(likes,library,withLibrary=true){nodes.clear();if(withLibrary)nodes.set('library-songs',{innerHTML:''});nodes.set('full-liked-list',{innerHTML:''});state.likedIds=likes;state.libraryIds=library;ui.renderLibraryLists();return {liked:nodes.get('full-liked-list').innerHTML,library:nodes.get('library-songs')?.innerHTML}}
test('liked excludes library-only',()=>{const x=draw([A],[A,B]);assert(x.liked.includes('<song>a</song>'));assert(!x.liked.includes('<song>b</song>'));assert(!x.library.includes('<song>b</song>'))});
test('empty likes despite saved library',()=>{const x=draw([],[B]);assert(x.liked.includes('No liked songs yet'));assert(!x.liked.includes('<song>b</song>'))});
test('liked works without library DOM',()=>assert(draw([A],[],false).liked.includes('<song>a</song>')));
test('unlike retains library only',()=>{draw([A],[A,B]);const x=draw([],[A,B]);assert(!x.liked.includes('<song>a</song>'));assert(!x.library.includes('<song>a</song>'))});
test('uncached legacy honest state',()=>{const x=draw(['missing'],[]);assert(x.liked.includes('Some liked songs need details'));assert(!x.liked.includes('No liked songs yet'));assert(x.liked.includes('Open Liked Songs'))});
test('preview equals full liked list',()=>{const x=draw([A],[A,B]);assert.equal(x.liked,x.library)});

// --- Unified track like buttons, toggleLike songId forwarding, and Fullscreen #fs-like-btn tests ---
const playerSrc = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');

function createMockBtn(attrsInit = {}, classesInit = [], hasStrokeSvg = true) {
    const attrs = new Map(Object.entries(attrsInit));
    const classes = new Set(classesInit);
    const svgAttrs = new Map(hasStrokeSvg ? [['stroke', 'currentColor'], ['fill', 'none']] : [['fill', 'currentColor']]);
    const svg = {
        hasAttribute: (k) => svgAttrs.has(k),
        getAttribute: (k) => svgAttrs.get(k) || null,
        setAttribute: (k, v) => svgAttrs.set(k, String(v))
    };
    return {
        title: '',
        disabled: true,
        className: classesInit.join(' '),
        classList: {
            add: (...cs) => cs.forEach(c => classes.add(c)),
            remove: (...cs) => cs.forEach(c => classes.delete(c)),
            toggle: (c, force) => {
                if (force === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); }
                else if (force) classes.add(c);
                else classes.delete(c);
            },
            contains: (c) => classes.has(c)
        },
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        setAttribute: (k, v) => attrs.set(k, String(v)),
        querySelector: (sel) => (sel === 'svg' ? svg : null),
        _svg: svg
    };
}

test('player.toggleLike forwards songId to likeSong and syncs track like buttons in place', () => {
    const syncCalls = [];
    const metaCalls = [];
    const pState = {
        likedIds: [],
        libraryIds: [],
        queue: [{ id: 'queued-1', name: 'Queued Track', artist: 'Artist Q' }],
        userQueue: [],
        playHistory: [],
        currentTrack: { id: 'curr-1', name: 'Current Track', artist: 'Artist C' }
    };
    const pCtx = {
        state: pState,
        songStore: { songs: new Map(), getByTrackId: () => null },
        localStorage: { setItem() {}, getItem: () => null },
        cloudLibrary: { setLiked() {}, setLibrary() {} },
        recommendationEvents: { record() {} },
        document: { getElementById: () => null },
        ui: {
            renderLibraryLists() {},
            renderPlaylists() {},
            updateMetadata: (t) => metaCalls.push(t.id),
            syncTrackLikeButtons: (id, liked) => syncCalls.push({ id, liked })
        },
        String,
        JSON
    };
    vm.createContext(pCtx);
    const likeBlock = playerSrc.match(/likeSong:\s*\(songId\s*=\s*null\)\s*=>\s*\{[\s\S]*?isLiked:\s*\(songId\)\s*=>\s*\{[\s\S]*?\n            \},/);
    assert.ok(likeBlock, 'likeSong/toggleLike/isLiked block should exist in src/js/player.js');
    vm.runInContext(`const player = { isInLibrary: () => true, ${likeBlock[0]} }; globalThis.player = player;`, pCtx);

    // Toggling a queued track ID does NOT toggle state.currentTrack
    pCtx.player.toggleLike('queued-1');
    assert.equal(pCtx.player.isLiked('queued-1'), true);
    assert.equal(pCtx.player.isLiked('curr-1'), false);
    assert.equal(metaCalls.length, 0);
    assert.deepEqual(syncCalls[0], { id: 'queued-1', liked: true });

    // Toggling with no arg toggles state.currentTrack
    pCtx.player.toggleLike();
    assert.equal(pCtx.player.isLiked('curr-1'), true);
    assert.deepEqual(metaCalls, ['curr-1']);
    assert.deepEqual(syncCalls[1], { id: 'curr-1', liked: true });

    // Numeric / string ID normalization
    pCtx.player.toggleLike(42);
    assert.equal(pCtx.player.isLiked('42'), true);
    assert.equal(pCtx.player.isLiked(42), true);
    pCtx.player.toggleLike('42');
    assert.equal(pCtx.player.isLiked(42), false);
});

test('ui.syncTrackLikeButtons updates duplicate track rows and normalizes numeric/string IDs', () => {
    const btn1 = createMockBtn({ 'data-like-song-id': '42', 'data-song-name': 'Track 42' }, ['track-like-btn'], true);
    const btn2 = createMockBtn({ 'data-like-song-id': '42', 'data-song-name': 'Track 42' }, ['track-like-btn'], true);
    const other = createMockBtn({ 'data-like-song-id': '99', 'data-song-name': 'Other' }, ['track-like-btn'], true);
    const island = createMockBtn({ 'data-like-song-id': '42', 'data-song-name': 'Track 42' }, ['np-heart'], false);

    const allBtns = [btn1, btn2, other, island];
    const queriedSelectors = [];
    ctx.document.querySelectorAll = (sel) => {
        queriedSelectors.push(sel);
        if (sel === '[data-like-song-id]') return allBtns;
        const m = String(sel).match(/^\[data-like-song-id="(.+)"\]$/);
        if (!m) return [];
        const unescaped = m[1].replace(/\\(.)/g, '$1');
        return allBtns.filter((b) => b.getAttribute('data-like-song-id') === unescaped);
    };
    ui.syncTrackLikeButtons(42, true);
    assert.ok(queriedSelectors.some((s) => s.includes('data-like-song-id="42"')), 'syncTrackLikeButtons must use targeted attribute selector');

    for (const b of [btn1, btn2]) {
        assert.equal(b.classList.contains('is-liked'), true);
        assert.equal(b.getAttribute('aria-pressed'), 'true');
        assert.equal(b._svg.getAttribute('fill'), 'currentColor');
        assert.equal(b.getAttribute('aria-label'), 'Unlike Track 42');
    }
    assert.equal(island.classList.contains('is-liked'), true);
    assert.equal(island.classList.contains('text-red-500'), true);
    assert.equal(island._svg.getAttribute('fill'), 'currentColor');
    assert.equal(other.classList.contains('is-liked'), false);

    ui.syncTrackLikeButtons('42', false);
    assert.equal(btn1.classList.contains('is-liked'), false);
    assert.equal(btn1.getAttribute('aria-pressed'), 'false');
    assert.equal(btn1._svg.getAttribute('fill'), 'none');
    assert.equal(island.classList.contains('is-liked'), false);
    assert.equal(island._svg.getAttribute('fill'), 'currentColor');
});

test('ui.syncTrackLikeButtons safely escapes special CSS characters in track IDs', () => {
    const weirdId = 'tr"a\\ck[1]:foo';
    const specialBtn = createMockBtn({ 'data-like-song-id': weirdId, 'data-song-name': 'Weird Track' }, ['track-like-btn'], true);
    const otherBtn = createMockBtn({ 'data-like-song-id': 'normal', 'data-song-name': 'Normal' }, ['track-like-btn'], true);
    const allBtns = [specialBtn, otherBtn];
    let lastSelector = '';
    ctx.document.querySelectorAll = (sel) => {
        lastSelector = sel;
        const m = String(sel).match(/^\[data-like-song-id="(.+)"\]$/);
        if (!m) return [];
        const unescaped = m[1].replace(/\\(.)/g, '$1');
        return allBtns.filter((b) => b.getAttribute('data-like-song-id') === unescaped);
    };
    ui.syncTrackLikeButtons(weirdId, true);
    assert.ok(lastSelector.startsWith('[data-like-song-id="') && lastSelector.endsWith('"]'));
    assert.equal(specialBtn.classList.contains('is-liked'), true);
    assert.equal(specialBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(otherBtn.classList.contains('is-liked'), false);
});

test('liked ID Set mirror stays in sync across array replacement, push, splice, and player.isLiked', () => {
    const pState = {
        likedIds: [{ id: 'a1' }, 'b2'],
        libraryIds: [],
        queue: [],
        userQueue: [],
        playHistory: [],
        currentTrack: null
    };
    const pCtx = {
        state: pState,
        songStore: { songs: new Map(), getByTrackId: () => null },
        localStorage: { setItem() {}, getItem: () => null },
        cloudLibrary: { setLiked() {}, setLibrary() {} },
        recommendationEvents: { record() {} },
        document: { getElementById: () => null },
        ui: {
            renderLibraryLists() {},
            renderPlaylists() {},
            scheduleLibraryRender() {},
            updateMetadata() {},
            syncTrackLikeButtons() {}
        },
        String,
        JSON
    };
    vm.createContext(pCtx);
    const likeBlock = playerSrc.match(/likeSong:\s*\(songId\s*=\s*null\)\s*=>\s*\{[\s\S]*?isLiked:\s*\(songId\)\s*=>\s*\{[\s\S]*?\n            \},/);
    vm.runInContext(`const player = { isInLibrary: () => true, ${likeBlock[0]} }; globalThis.player = player;`, pCtx);

    assert.equal(pCtx.player.isLiked('a1'), true);
    assert.equal(pCtx.player.isLiked('b2'), true);
    assert.equal(pCtx.player.isLiked('c3'), false);

    // Direct .push() mutation
    pState.likedIds.push({ id: 'c3' });
    assert.equal(pCtx.player.isLiked('c3'), true, 'Set mirror must self-heal after direct .push()');

    // Direct .splice() mutation
    pState.likedIds.splice(0, 1);
    assert.equal(pCtx.player.isLiked('a1'), false, 'Set mirror must self-heal after direct .splice()');
    assert.equal(pCtx.player.isLiked('b2'), true);

    // Direct array replacement
    pState.likedIds = [{ id: 'z9' }];
    assert.equal(pCtx.player.isLiked('z9'), true, 'Set mirror must self-heal after array replacement');
    assert.equal(pCtx.player.isLiked('b2'), false);
});

test('Library DOM renders defer while #view-library is hidden and coalesce into single pass on scrollToLibrary', () => {
    const viewLibClasses = new Set(['hidden']);
    const viewLibEl = {
        classList: {
            contains: (c) => viewLibClasses.has(c),
            add: (c) => viewLibClasses.add(c),
            remove: (c) => viewLibClasses.delete(c)
        },
        scrollIntoView() {}
    };
    const playlistsGrid = { innerHTML: '' };
    const fullPlaylistsGrid = { innerHTML: '' };
    const fullLikedList = { innerHTML: '' };
    const libSongs = { innerHTML: '' };
    const domMap = new Map([
        ['view-library', viewLibEl],
        ['playlists-grid', playlistsGrid],
        ['full-playlists-grid', fullPlaylistsGrid],
        ['full-liked-list', fullLikedList],
        ['library-songs', libSongs]
    ]);
    const hState = {
        likedIds: [{ id: 'l1', name: 'Liked 1', artist: 'A' }],
        libraryIds: [],
        playHistory: [],
        queue: [],
        userQueue: [],
        currentTrack: null,
        likedArtists: [],
        savedAlbums: [],
        playlists: { Mix: [{ id: 'l1', name: 'Liked 1', artist: 'A' }] },
        playlistStyles: {},
        currentView: 'home'
    };
    let likedListRenderCount = 0;
    let playlistGridRenderCount = 0;
    const hCtx = {
        state: hState,
        songStore: { songs: new Map(), counter: 0, add(s) { const id = 's_' + this.counter++; this.songs.set(id, s); return id; } },
        document: { getElementById: (id) => domMap.get(id) || null, querySelectorAll: () => [] },
        utils: { escapeHtml: (v) => String(v ?? ''), escapeJs: (v) => String(v ?? ''), formatTime: () => '3:00' },
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        FALLBACK_ART: 'DTunes.svg',
        updateMarquees() {},
        console
    };
    vm.createContext(hCtx);
    vm.runInContext(src + ';globalThis.ui=ui;', hCtx);
    const hUi = hCtx.ui;
    hUi.createSongPill = (s) => `<song>${s.id}</song>`;
    hUi.updateLibraryStats = () => {};
    hUi.renderDownloads = () => {};
    hUi.closeMobileSearch = () => {};
    hUi.switchView = (v) => {
        hState.currentView = v;
        if (v === 'library') {
            viewLibClasses.delete('hidden');
            hUi.renderLibrary();
        }
    };

    Object.defineProperty(fullLikedList, 'innerHTML', {
        get() { return this._html || ''; },
        set(v) { likedListRenderCount++; this._html = v; }
    });
    Object.defineProperty(playlistsGrid, 'innerHTML', {
        get() { return this._html || ''; },
        set(v) { playlistGridRenderCount++; this._html = v; }
    });

    // While #view-library is hidden, renderPlaylists and renderLibraryLists defer without touching innerHTML
    hUi.renderPlaylists();
    hUi.renderLibraryLists();
    assert.equal(likedListRenderCount, 0, 'Hidden #view-library must defer renderLibraryLists');
    assert.equal(playlistGridRenderCount, 0, 'Hidden #view-library must defer renderPlaylists');
    assert.equal(hUi._playlistsDirty, true);
    assert.equal(hUi._libraryListsDirty, true);

    // Navigating to library via scrollToLibrary renders once (not twice)
    hUi.scrollToLibrary();
    assert.equal(likedListRenderCount, 1, 'scrollToLibrary must render library lists exactly once');
    assert.equal(playlistGridRenderCount, 1, 'scrollToLibrary must render playlists exactly once');
    assert.equal(hUi._playlistsDirty, false);
    assert.equal(hUi._libraryListsDirty, false);
});

test('track renderers emit unified CSP-safe like buttons and omit them when offline unavailable', () => {
    const rState = { likedIds: [{ id: 's1' }], libraryIds: [], playHistory: [], queue: [], userQueue: [], currentTrack: null, likedArtists: [], savedAlbums: [], shuffle: false, idx: 0 };
    const rCtx = {
        state: rState,
        songStore: { songs: new Map(), counter: 0, add(s) { const id = 's_' + this.counter++; this.songs.set(id, s); return id; } },
        utils: {
            escapeHtml: (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
            escapeJs: (v) => String(v ?? ''),
            formatTime: () => '3:00'
        },
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        FALLBACK_ART: 'DTunes.svg',
        player: { isLiked: (id) => rState.likedIds.some(x => String(x.id || x) === String(id)) },
        document: { getElementById: () => null, querySelectorAll: () => [] },
        updateMarquees() {},
        console
    };
    vm.createContext(rCtx);
    vm.runInContext(src + ';globalThis.ui=ui;', rCtx);
    const rUi = rCtx.ui;
    rUi.isOfflineUnavailable = (s) => !!s._offline;
    rUi.isArtistFollowed = () => false;
    rUi.isAlbumSaved = () => false;
    rUi.safeArtUrl = (u) => u || 'DTunes.svg';
    rUi._isTrackDownloadedOffline = () => false;

    const likedSong = { id: 's1', name: 'Liked One', artist: 'Artist A', img: 'a.jpg', duration: 180 };
    const offlineSong = { id: 's2', name: 'Offline One', artist: 'Artist B', img: 'b.jpg', _offline: true };

    const surfaces = [
        rUi.createCard(likedSong),
        rUi.createNowPlayingInner(likedSong, '', null, 'queue'),
        rUi.createNowPlayingInner(likedSong, '', null, 'island'),
        rUi.createAutoplayQueuePill(likedSong, 0),
        rUi.createSongPill(likedSong, '', 'quicksearch'),
        rUi.createListRow(likedSong)
    ];

    for (const html of surfaces) {
        assert.match(html, /data-like-song-id="s1"/);
        assert.match(html, /data-stop="1"/);
        assert.match(html, /aria-pressed="true"/);
        assert.doesNotMatch(html, /onclick=/i);
    }

    // Queue rows move Like into the row overflow menu to prevent row crowding
    const queuePillHtml = rUi.createQueuePill(likedSong, 'manual', 0);
    assert.match(queuePillHtml, /data-action="ui\.openQueueRowMenu"/);
    assert.match(queuePillHtml, /data-stop="1"/);
    assert.doesNotMatch(queuePillHtml, /onclick=/i);

    // Offline-unavailable surfaces omit interactive like buttons
    assert.doesNotMatch(rUi.createCard(offlineSong), /data-like-song-id/);
    assert.doesNotMatch(rUi.createNowPlayingInner(offlineSong, '', null, 'queue'), /data-like-song-id/);
    assert.doesNotMatch(rUi.createSongPill(offlineSong, '', 'quicksearch'), /data-like-song-id/);
    assert.doesNotMatch(rUi.createListRow(offlineSong), /data-like-song-id/);
});

test('#fs-like-btn exists in index.html and syncs in enableControls, updateMetadata, and updateFullscreenPlayer', () => {
    assert.match(indexHtml, /data-action="player\.toggleLike"\s+data-stop="1"\s+id="fs-like-btn"/);

    const fsBtn = createMockBtn({ 'aria-pressed': 'false' }, ['control-icon-btn'], true);
    const pLikeBtn = createMockBtn({ 'aria-pressed': 'false' }, ['np-like'], false);
    const pTitle = { textContent: '' };
    const pArtist = { textContent: '' };
    const domMap = new Map([
        ['fs-like-btn', fsBtn],
        ['p-like-btn', pLikeBtn],
        ['p-title', pTitle],
        ['p-artist', pArtist]
    ]);
    const fState = { likedIds: ['t-9'], currentTrack: { id: 't-9', name: 'FS Song', artist: 'FS Artist', img: 'x.jpg' }, playing: false, shuffle: false, repeat: 0 };
    const fCtx = {
        state: fState,
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        FALLBACK_ART: 'DTunes.svg',
        document: { getElementById: (id) => domMap.get(id) || null },
        updateMarquees() {},
        navigator: {},
        console
    };
    vm.createContext(fCtx);
    vm.runInContext(src + ';globalThis.ui=ui;', fCtx);
    fCtx.ui.setPlayerLoading = () => {};

    fCtx.ui.enableControls();
    assert.equal(fsBtn.disabled, false);

    fCtx.ui.updateFullscreenPlayer();
    assert.equal(fsBtn.classList.contains('is-liked'), true);
    assert.equal(fsBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(fsBtn._svg.getAttribute('fill'), 'currentColor');

    fState.likedIds = [];
    fCtx.ui.updateMetadata(fState.currentTrack);
    assert.equal(fsBtn.classList.contains('is-liked'), false);
    assert.equal(fsBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(fsBtn._svg.getAttribute('fill'), 'none');
    assert.equal(pLikeBtn.getAttribute('aria-pressed'), 'false');
});

console.log(count+' cases passed');
