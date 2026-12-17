const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function makeSong(id, name = `Song ${id}`, artist = `Artist ${id}`, extra = {}) {
    return {
        id: String(id),
        name,
        title: name,
        artist,
        img: `https://example.com/${id}.jpg`,
        url: `https://example.com/${id}.mp3`,
        duration: 210,
        ...extra
    };
}

function createButtonNode(songId, songName, extraClasses = []) {
    const classes = new Set(['inline-heart-btn', ...extraClasses]);
    const attrs = new Map([
        ['data-like-song-id', String(songId)],
        ['data-like-song-name', songName],
        ['aria-pressed', 'false'],
        ['aria-label', `Like ${songName}`],
        ['title', 'Like']
    ]);
    const svgAttrs = new Map([['fill', 'none']]);
    const svgNode = {
        setAttribute: (k, v) => svgAttrs.set(k, String(v)),
        getAttribute: (k) => svgAttrs.has(k) ? svgAttrs.get(k) : null
    };
    return {
        dataset: { likeSongId: String(songId), likeSongName: songName },
        offsetWidth: 32,
        classList: {
            add: (...c) => c.forEach(x => x && classes.add(x)),
            remove: (...c) => c.forEach(x => x && classes.delete(x)),
            toggle: (c, force) => {
                if (typeof force === 'boolean') {
                    if (force) classes.add(c);
                    else classes.delete(c);
                    return force;
                }
                if (classes.has(c)) { classes.delete(c); return false; }
                classes.add(c); return true;
            },
            contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.has(k) ? attrs.get(k) : null,
        querySelector: (sel) => sel === '.heart-glyph' ? svgNode : null,
        _svg: svgNode
    };
}

function loadRuntime({ offline = false, downloadedIds = [] } = {}) {
    const storage = new Map();
    const calls = {
        cloudSetLiked: [],
        cloudSetLibrary: [],
        toasts: [],
        recEvents: [],
        fsQueueUpdates: 0
    };
    const downloadedSet = new Set(downloadedIds.map(String));
    const mountedHeartButtons = [];

    const pLikeBtnAttrs = new Map();
    const pLikeBtnClasses = new Set(['np-like']);
    const pLikeBtn = {
        id: 'p-like-btn',
        offsetWidth: 36,
        _className: 'np-like',
        get className() { return Array.from(pLikeBtnClasses).join(' '); },
        set className(val) {
            pLikeBtnClasses.clear();
            String(val || '').split(/\s+/).filter(Boolean).forEach(c => pLikeBtnClasses.add(c));
        },
        classList: {
            add: (...c) => c.forEach(x => x && pLikeBtnClasses.add(x)),
            remove: (...c) => c.forEach(x => x && pLikeBtnClasses.delete(x)),
            toggle: (c, force) => {
                if (typeof force === 'boolean') {
                    if (force) pLikeBtnClasses.add(c);
                    else pLikeBtnClasses.delete(c);
                    return force;
                }
                if (pLikeBtnClasses.has(c)) { pLikeBtnClasses.delete(c); return false; }
                pLikeBtnClasses.add(c); return true;
            },
            contains: (c) => pLikeBtnClasses.has(c)
        },
        setAttribute: (k, v) => pLikeBtnAttrs.set(k, String(v)),
        getAttribute: (k) => pLikeBtnAttrs.has(k) ? pLikeBtnAttrs.get(k) : null
    };

    const elements = new Map([
        ['audio-el', { crossOrigin: null, paused: true, volume: 1, playbackRate: 1, setAttribute() {}, removeAttribute() {}, addEventListener() {} }],
        ['p-like-btn', pLikeBtn],
        ['p-title', { textContent: '' }],
        ['p-artist', { textContent: '' }],
        ['curr-art-img', { src: '', complete: false, naturalWidth: 0, removeAttribute() {} }],
        ['view-playlist', { classList: { contains: () => true } }],
        ['playlist-view-title', { textContent: '' }],
        ['search-top-result', { innerHTML: '' }],
        ['search-songs-list', { innerHTML: '' }],
        ['search-albums-grid', { innerHTML: '' }],
        ['search-artists-grid', { innerHTML: '' }],
        ['search-title', { textContent: '' }],
        ['search-history-section', { classList: { add() {}, remove() {} } }],
        ['search-content', { innerHTML: '', classList: { add() {}, remove() {} } }],
        ['search-loading', { classList: { add() {}, remove() {} } }]
    ]);

    const state = {
        likedIds: [],
        libraryIds: [],
        likedArtists: [],
        playHistory: [],
        queue: [],
        userQueue: [],
        playlists: {},
        playlistStyles: {},
        currentTrack: null,
        playing: false,
        fullscreenMode: false,
        idx: -1
    };

    const storeMap = new Map();
    let seq = 0;
    const songStore = {
        songs: storeMap,
        add(song) {
            const id = `s_${++seq}`;
            storeMap.set(id, song);
            return id;
        },
        get(id) { return storeMap.get(id) || null; },
        getByTrackId(trackId) {
            for (const s of storeMap.values()) {
                if (String(s?.id) === String(trackId)) return s;
            }
            return null;
        }
    };

    const context = {
        console,
        setTimeout: (fn) => { return 0; },
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
        requestAnimationFrame: (fn) => { fn(); return 0; },
        Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, Promise, RegExp,
        FALLBACK_ART: 'DTunes.svg',
        state,
        songStore,
        localStorage: {
            getItem: (k) => storage.has(k) ? storage.get(k) : null,
            setItem: (k, v) => storage.set(k, String(v)),
            removeItem: (k) => storage.delete(k)
        },
        navigator: { userAgent: 'Mozilla/5.0', onLine: !offline },
        Audio: class MockAudio { setAttribute() {} load() {} },
        document: {
            getElementById: (id) => elements.get(id) || null,
            createElement: (tag) => {
                if (tag === 'textarea') {
                    let _html = '';
                    return {
                        set innerHTML(v) { _html = String(v || ''); },
                        get innerHTML() { return _html; },
                        get value() {
                            return _html
                                .replace(/&amp;/g, '&')
                                .replace(/&quot;/g, '"')
                                .replace(/&#39;/g, "'")
                                .replace(/&lt;/g, '<')
                                .replace(/&gt;/g, '>');
                        }
                    };
                }
                return {
                    className: '',
                    innerHTML: '',
                    setAttribute() {},
                    classList: { add() {}, remove() {}, contains: () => false },
                    remove() {}
                };
            },
            querySelectorAll: (selector) => {
                if (selector === 'button[data-like-song-id]') {
                    return mountedHeartButtons;
                }
                const match = /^button\[data-like-song-id="(.+)"\]$/.exec(selector);
                if (match) {
                    const target = match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
                    return mountedHeartButtons.filter(b => String(b.dataset.likeSongId) === target);
                }
                return [];
            },
            addEventListener() {},
            removeEventListener() {}
        },
        window: {},
        offlineStore: {
            isDownloaded: (id) => downloadedSet.has(String(id))
        },
        cloudLibrary: {
            setLiked: (song, liked) => calls.cloudSetLiked.push({ id: song?.id, liked }),
            setLibrary: (song, saved) => calls.cloudSetLibrary.push({ id: song?.id, saved }),
            savePlaylist: () => {}
        },
        recommendationEvents: {
            record: (type, song) => calls.recEvents.push({ type, id: song?.id })
        },
        persist: { save() {} },
        jiosaavnAPI: { searchAll: async () => ({ top: null, songs: [], albums: [], artists: [] }) },
        updateMarquees: () => {},
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        applyDynamicTrackTheme: () => {}
    };
    context.window = context;
    context.window.addEventListener = () => {};
    context.window.removeEventListener = () => {};
    context.window.__dtunesIsOffline = () => offline;

    vm.createContext(context);
    const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
    const uiSrc = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
    const playerSrc = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
    const searchSrc = fs.readFileSync(path.join(ROOT, 'src/js/search.js'), 'utf8');

    vm.runInContext(utilsSrc + '; globalThis.utils = utils;', context);
    vm.runInContext(uiSrc + '; globalThis.ui = ui;', context);
    vm.runInContext(playerSrc + '; globalThis.player = player; globalThis.resolveLikedSongs = resolveLikedSongs;', context);
    vm.runInContext(searchSrc + '; globalThis.searchManager = searchManager;', context);

    const realUpdateFullscreenQueue = context.ui.updateFullscreenQueue;

    // Intercept showToast & renderPlaylists/renderLibraryLists/openPlaylist for test assertions
    context.ui.showToast = (msg, type, duration) => calls.toasts.push({ msg, type, duration });
    context.ui.renderPlaylists = () => {};
    context.ui.renderLibraryLists = () => {};
    context.ui.openPlaylist = () => {};
    context.ui.updateFullscreenQueue = () => { calls.fsQueueUpdates++; };
    context.ui.setPlayerLoading = () => {};
    context.ui.updateFullscreenPlayer = () => {};
    context.ui.switchView = () => {};

    return { context, state, storage, calls, mountedHeartButtons, pLikeBtn, elements, realUpdateFullscreenQueue };
}

test('All playable track renderers emit data-like-song-id heart buttons with accurate initial state and omit them on offline-blocked/album items', async () => {
    const { context, state, elements } = loadRuntime();
    const likedSong = makeSong('liked_1', 'Gehra Hua', 'Arijit Singh');
    const unlikedSong = makeSong('unliked_2', 'Sheesha', 'Shubh');
    const albumItem = { id: 'alb_1', name: 'Test Album', artist: 'Artist', img: 'https://example.com/a.jpg', type: 'album' };
    const artistItem = { id: 'art_1', name: 'Test Artist', artist: 'Artist', img: 'https://example.com/ar.jpg', type: 'artist' };

    state.likedIds = [likedSong];

    // 1. createCard: song cards (liked & unliked), album card (no heart), artist card (keeps artist heart)
    const likedCardHtml = context.ui.createCard(likedSong);
    assert.match(likedCardHtml, /data-like-song-id="liked_1"/);
    assert.match(likedCardHtml, /class="inline-heart-btn sc-heart-btn is-liked"/);
    assert.match(likedCardHtml, /aria-pressed="true"/);
    assert.match(likedCardHtml, /aria-label="Unlike Gehra Hua"/);
    assert.match(likedCardHtml, /title="Unlike"/);
    assert.match(likedCardHtml, /event\.stopPropagation\(\); player\.likeSong\('liked_1'\)/);
    assert.match(likedCardHtml, /ondblclick="event\.stopPropagation\(\)"/);

    const unlikedCardHtml = context.ui.createCard(unlikedSong);
    assert.match(unlikedCardHtml, /data-like-song-id="unliked_2"/);
    assert.doesNotMatch(unlikedCardHtml, /sc-heart-btn is-liked/);
    assert.match(unlikedCardHtml, /aria-pressed="false"/);
    assert.match(unlikedCardHtml, /aria-label="Like Sheesha"/);

    const albumCardHtml = context.ui.createCard(albumItem);
    assert.doesNotMatch(albumCardHtml, /data-like-song-id/);

    const artistCardHtml = context.ui.createCard(artistItem);
    assert.doesNotMatch(artistCardHtml, /data-like-song-id/);
    assert.match(artistCardHtml, /ui\.toggleArtistLike/);

    // 2. createNowPlayingInner (island and search contexts)
    const islandHtml = context.ui.createNowPlayingInner(likedSong, '', null, 'island');
    assert.match(islandHtml, /data-like-song-id="liked_1"/);
    assert.match(islandHtml, /np-heart inline-heart-btn is-liked/);

    const searchInnerHtml = context.ui.createNowPlayingInner(unlikedSong, '', null, 'search');
    assert.match(searchInnerHtml, /data-like-song-id="unliked_2"/);
    assert.match(searchInnerHtml, /aria-pressed="false"/);

    // 3. createQueuePill
    const queueHtml = context.ui.createQueuePill(likedSong, 'auto', 0);
    assert.match(queueHtml, /data-like-song-id="liked_1"/);
    assert.match(queueHtml, /queue-heart-btn is-liked/);

    // 4. createSongPill (library context)
    const pillHtml = context.ui.createSongPill(likedSong, "playSongById('s_1')", 'library');
    assert.match(pillHtml, /data-like-song-id="liked_1"/);
    assert.match(pillHtml, /is-liked/);

    // 5. createListRow
    const rowHtml = context.ui.createListRow(likedSong);
    assert.match(rowHtml, /data-like-song-id="liked_1"/);
    assert.match(rowHtml, /is-liked/);

    // 6. Search Top Result
    context.jiosaavnAPI.searchAll = async () => ({
        top: likedSong,
        songs: [unlikedSong],
        albums: [albumItem],
        artists: [artistItem]
    });
    await context.searchManager.performFullSearch('gehra');
    const topHtml = elements.get('search-top-result').innerHTML;
    assert.match(topHtml, /data-like-song-id="liked_1"/);
    assert.match(topHtml, /search-top-heart-btn[\s\S]*is-liked/);
    assert.match(topHtml, /aria-pressed="true"/);

    const searchSongsHtml = elements.get('search-songs-list').innerHTML;
    assert.match(searchSongsHtml, /data-like-song-id="unliked_2"/);
});

test('Offline-blocked tracks omit heart toggle buttons across all renderers', async () => {
    const { context, elements } = loadRuntime({ offline: true, downloadedIds: [] });
    const blockedSong = makeSong('off_1', 'Offline Track', 'Artist');

    assert.doesNotMatch(context.ui.createCard(blockedSong), /data-like-song-id/);
    assert.doesNotMatch(context.ui.createNowPlayingInner(blockedSong, '', null, 'search'), /data-like-song-id/);
    assert.doesNotMatch(context.ui.createQueuePill(blockedSong, 'auto', 0), /data-like-song-id/);
    assert.doesNotMatch(context.ui.createSongPill(blockedSong, "playSongById('s_1')", 'library'), /data-like-song-id/);
    assert.doesNotMatch(context.ui.createListRow(blockedSong), /data-like-song-id/);

    context.jiosaavnAPI.searchAll = async () => ({ top: blockedSong, songs: [blockedSong], albums: [], artists: [] });
    await context.searchManager.performFullSearch('offline');
    assert.doesNotMatch(elements.get('search-top-result').innerHTML, /data-like-song-id/);
    assert.doesNotMatch(elements.get('search-songs-list').innerHTML, /data-like-song-id/);
});

test('player.likeSong synchronizes all matching heart buttons, #p-like-btn, persistence, and toast', () => {
    const { context, state, storage, calls, mountedHeartButtons, pLikeBtn } = loadRuntime();
    const songA = makeSong('track_a', 'Bairan', 'Banjaarey');
    const songB = makeSong('track_b', 'Zara Sa', 'KK');

    context.songStore.add(songA);
    context.songStore.add(songB);
    state.currentTrack = songA;
    state.fullscreenMode = true;

    const cardBtnA = createButtonNode('track_a', 'Bairan', ['sc-heart-btn']);
    const queueBtnA = createButtonNode('track_a', 'Bairan', ['queue-heart-btn']);
    const searchBtnA = createButtonNode('track_a', 'Bairan', ['search-top-heart-btn']);
    const cardBtnB = createButtonNode('track_b', 'Zara Sa', ['sc-heart-btn']);
    mountedHeartButtons.push(cardBtnA, queueBtnA, searchBtnA, cardBtnB);

    // Like active track via #p-like-btn (no songId arg)
    context.player.likeSong();

    assert.equal(state.likedIds.length, 1);
    assert.equal(JSON.parse(storage.get('likedIds')).length, 1);
    assert.deepEqual(calls.cloudSetLiked[0], { id: 'track_a', liked: true });
    assert.equal(calls.toasts[0].msg, 'Added to Liked Songs');
    assert.equal(calls.toasts[0].type, 'like');

    for (const btn of [cardBtnA, queueBtnA, searchBtnA]) {
        assert.equal(btn.classList.contains('is-liked'), true);
        assert.equal(btn.classList.contains('heart-just-liked'), true);
        assert.equal(btn.getAttribute('aria-pressed'), 'true');
        assert.equal(btn.getAttribute('aria-label'), 'Unlike Bairan');
        assert.equal(btn.getAttribute('title'), 'Unlike');
        assert.equal(btn._svg.getAttribute('fill'), 'currentColor');
    }
    assert.equal(pLikeBtn.classList.contains('is-liked'), true);
    assert.equal(pLikeBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(pLikeBtn.getAttribute('aria-label'), 'Unlike Bairan');
    assert.equal(cardBtnB.classList.contains('is-liked'), false);
    assert.ok(calls.fsQueueUpdates >= 1);

    // Like non-playing track B
    context.player.likeSong('track_b');
    assert.equal(cardBtnB.classList.contains('is-liked'), true);
    assert.equal(cardBtnB.getAttribute('aria-pressed'), 'true');
    assert.equal(pLikeBtn.classList.contains('is-liked'), true); // track A unchanged

    // Unlike track A
    context.player.likeSong('track_a');
    assert.equal(calls.toasts[calls.toasts.length - 1].msg, 'Removed from Liked Songs');
    for (const btn of [cardBtnA, queueBtnA, searchBtnA]) {
        assert.equal(btn.classList.contains('is-liked'), false);
        assert.equal(btn.getAttribute('aria-pressed'), 'false');
        assert.equal(btn.getAttribute('aria-label'), 'Like Bairan');
        assert.equal(btn._svg.getAttribute('fill'), 'none');
    }
    assert.equal(pLikeBtn.classList.contains('is-liked'), false);
    assert.equal(pLikeBtn.getAttribute('aria-pressed'), 'false');
});

test('removeSongFromPlaylist("Liked Songs") and full cloud hydration syncLikeButtons() refresh all mounted buttons', () => {
    const { context, state, mountedHeartButtons, pLikeBtn } = loadRuntime();
    const songA = makeSong('cloud_1', 'Cloud Song', 'Artist');
    const songB = makeSong('cloud_2', 'Local Song', 'Artist');

    state.currentTrack = songA;
    const btnA = createButtonNode('cloud_1', 'Cloud Song');
    const btnB = createButtonNode('cloud_2', 'Local Song');
    mountedHeartButtons.push(btnA, btnB);

    // Simulate cloud library hydration populating state.likedIds
    state.likedIds = [songA, songB];
    context.ui.syncLikeButtons();

    assert.equal(btnA.classList.contains('is-liked'), true);
    assert.equal(btnB.classList.contains('is-liked'), true);
    assert.equal(pLikeBtn.classList.contains('is-liked'), true);

    // Remove songB from Liked Songs playlist
    context.ui.removeSongFromPlaylist('Liked Songs', 'cloud_2');
    assert.equal(btnB.classList.contains('is-liked'), false);
    assert.equal(btnB.getAttribute('aria-pressed'), 'false');
    assert.equal(btnA.classList.contains('is-liked'), true);
});

test('styles.css defines Mezzotint heart-pop reuse, persistent liked crimson, and @media (hover: none) touch rules', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
    assert.match(css, /\.inline-heart-btn\.heart-just-liked\s+\.heart-glyph/);
    assert.match(css, /\.inline-heart-btn\.is-liked/);
    assert.match(css, /\.sc-heart-btn\s*\{/);
    assert.match(css, /@media\s*\(hover:\s*none\)\s*\{[\s\S]*\.sc-heart-btn/);
});

test('liked track index matches utils.areDuplicateTracks semantics across ID, saavn_id, clean title, root, both prefix directions, alt versions, duration, short titles, and Various Artists', () => {
    const { context, state } = loadRuntime();
    const likedItems = [
        'raw_str_id',
        makeSong('exact_1', 'Kesariya', 'Arijit Singh', { duration: 268 }),
        { saavn_id: 'saavn_only_99', name: 'Saavn Only Track', artist: 'Singer X', duration: 190 },
        makeSong('clean_1', 'Raataan Lambiyan (From &quot;Shershaah&quot;)', 'Jubin Nautiyal, Asees Kaur', { album: 'Shershaah', duration: 230 }),
        makeSong('root_1', 'Tum Hi Ho (Aashiqui 2)', 'Arijit Singh', { duration: 262 }),
        // Liked clean is longer than target root -> _hasRootPrefix(liked.clean, target.root)
        makeSong('pref_liked_long', 'Apna Bana Le Piya', 'Arijit Singh', { duration: 204 }),
        // Liked root is shorter than target clean -> _hasRootPrefix(target.clean, liked.root)
        makeSong('pref_liked_short', 'Chaleya - Jawan', 'Arijit Singh', { duration: 200 }),
        // Short title (< 3 chars)
        makeSong('short_1', 'OK', 'Artist Short', { duration: 180 }),
        // Various Artists track
        makeSong('va_1', 'Chaiyya Chaiyya', 'Various Artists', { duration: 300 }),
        // Original track for alt-version & duration mismatch checks
        makeSong('orig_1', 'Tera Yaar Hoon Main', 'Arijit Singh', { duration: 264 })
    ];
    state.likedIds = likedItems;

    const assertMatchesAreDuplicate = (candidate, expected, label) => {
        context.songStore.add(candidate);
        const viaIsLiked = context.player.isLiked(candidate.id);
        const viaIsLikedObj = context.player.isLiked(candidate);
        const viaLinear = likedItems.some(item => {
            if (String(typeof item === 'object' && item !== null ? item.id : item) === String(candidate.id)) return true;
            return typeof item === 'object' && item && context.utils.areDuplicateTracks(item, candidate);
        });
        assert.equal(viaIsLiked, expected, `isLiked(id) mismatch for ${label}`);
        assert.equal(viaIsLikedObj, expected, `isLiked(obj) mismatch for ${label}`);
        assert.equal(viaIsLiked, viaLinear, `index vs areDuplicateTracks parity mismatch for ${label}`);
    };

    // Exact string ID & object ID
    assert.equal(context.player.isLiked('raw_str_id'), true);
    assert.equal(context.player.isLiked('exact_1'), true);
    assert.equal(context.player.isLiked('nonexistent_id'), false);

    // saavn_id match
    assertMatchesAreDuplicate(makeSong('saavn_only_99', 'Different Name', 'Different Artist', { duration: 120 }), true, 'saavn_id match');

    // Clean title match (HTML entities + packaging stripped)
    assertMatchesAreDuplicate(makeSong('dup_clean', 'Raataan Lambiyan', 'Jubin Nautiyal', { duration: 232 }), true, 'clean title match');

    // Root match (rootA === rootB)
    assertMatchesAreDuplicate(makeSong('dup_root', 'Tum Hi Ho - Official Audio', 'Arijit Singh', { duration: 260 }), true, 'root match');

    // _hasRootPrefix(liked.clean, target.root): liked.clean = "apna bana le piya", target.root = "apna bana le"
    assertMatchesAreDuplicate(makeSong('dup_pref_1', 'Apna Bana Le (Bhediya)', 'Arijit Singh', { duration: 205 }), true, '_hasRootPrefix(liked.clean, target.root)');

    // _hasRootPrefix(target.clean, liked.root): liked.root = "chaleya", target.clean = "chaleya jawan"
    assertMatchesAreDuplicate(makeSong('dup_pref_2', 'Chaleya Jawan', 'Arijit Singh', { duration: 201 }), true, '_hasRootPrefix(target.clean, liked.root)');

    // Short title (< 3 chars): exact clean matches, prefix does NOT match
    assertMatchesAreDuplicate(makeSong('dup_short_exact', 'OK', 'Artist Short', { duration: 180 }), true, 'short title exact clean match');
    assertMatchesAreDuplicate(makeSong('dup_short_pref', 'OK Janu', 'Artist Short', { duration: 180 }), false, 'short title must not prefix-match');

    // Alt-version mismatch (remix / slowed / acoustic vs original)
    assertMatchesAreDuplicate(makeSong('alt_remix', 'Tera Yaar Hoon Main (Remix)', 'Arijit Singh', { duration: 264 }), false, 'remix alt-version mismatch');
    assertMatchesAreDuplicate(makeSong('alt_slowed', 'Tera Yaar Hoon Main - Slowed and Reverb', 'Arijit Singh', { duration: 264 }), false, 'slowed alt-version mismatch');

    // Duration mismatch (> 8s diff)
    assertMatchesAreDuplicate(makeSong('dur_mismatch', 'Tera Yaar Hoon Main', 'Arijit Singh', { duration: 290 }), false, 'duration mismatch > 8s');

    // Various Artists rules: exact clean + duration matches; root prefix does NOT match
    assertMatchesAreDuplicate(makeSong('va_exact', 'Chaiyya Chaiyya', 'Sukhwinder Singh', { duration: 302 }), true, 'Various Artists exact title + duration');
    assertMatchesAreDuplicate(makeSong('va_prefix', 'Chaiyya Chaiyya Theme', 'Sukhwinder Singh', { duration: 300 }), false, 'Various Artists rejects non-exact root prefix');

    // Fallback when utils.createLikedTrackIndex is unavailable
    const savedCreateIndex = context.utils.createLikedTrackIndex;
    context.utils.createLikedTrackIndex = undefined;
    context.player.invalidateLikedIndex();
    assert.equal(context.player.isLiked('exact_1'), true);
    assert.equal(context.player.isLiked('raw_str_id'), true);
    assert.equal(context.player.isLiked('dup_clean'), false);
    context.utils.createLikedTrackIndex = savedCreateIndex;
    context.player.invalidateLikedIndex();
});

test('liked track index stays consistent across likeSong, removeSongFromPlaylist, resolveLikedSongs hydration, cloud sync, logout, and direct state.likedIds mutation', async () => {
    const { context, state } = loadRuntime();
    const songA = makeSong('sync_a', 'Phir Kabhi', 'Arijit Singh', { duration: 240 });
    const songADup = makeSong('sync_a_dup', 'Phir Kabhi (From "M.S. Dhoni")', 'Arijit Singh', { album: 'M.S. Dhoni', duration: 241 });
    const songB = makeSong('sync_b', 'Nadaan Parinde', 'Mohit Chauhan', { duration: 380 });
    context.songStore.add(songA);
    context.songStore.add(songADup);
    context.songStore.add(songB);

    // 1. player.likeSong add & remove
    assert.equal(context.player.isLiked(songADup.id), false);
    context.player.likeSong(songA.id);
    assert.equal(context.player.isLiked(songA.id), true);
    assert.equal(context.player.isLiked(songADup.id), true);
    context.player.likeSong(songA.id);
    assert.equal(context.player.isLiked(songA.id), false);
    assert.equal(context.player.isLiked(songADup.id), false);

    // 2. ui.removeSongFromPlaylist('Liked Songs', id)
    context.player.likeSong(songB.id);
    assert.equal(context.player.isLiked(songB.id), true);
    context.ui.removeSongFromPlaylist('Liked Songs', songB.id);
    assert.equal(context.player.isLiked(songB.id), false);

    // 3. resolveLikedSongs in-place string-to-object hydration (array ref & length unchanged)
    state.likedIds = ['sync_a'];
    // Warm index while slot 0 is still a raw string ID (no title metadata yet)
    assert.equal(context.player.isLiked('sync_a'), true);
    assert.equal(context.player.isLiked(songADup.id), false);
    // Hydrate in place via resolveLikedSongs (uses songStore.getByTrackId -> songA)
    await context.resolveLikedSongs();
    assert.equal(typeof state.likedIds[0], 'object');
    assert.equal(context.player.isLiked(songADup.id), true);

    // 4. Cloud sync reassignment & logout reset
    state.likedIds = [songB];
    context.player.invalidateLikedIndex();
    assert.equal(context.player.isLiked(songB.id), true);
    assert.equal(context.player.isLiked(songA.id), false);

    state.likedIds = [];
    context.player.invalidateLikedIndex();
    assert.equal(context.player.isLiked(songB.id), false);

    // 5. Direct test assignment & in-place push/splice WITHOUT explicit invalidation
    state.likedIds = [songA];
    assert.equal(context.player.isLiked(songADup.id), true);
    state.likedIds.push(songB);
    assert.equal(context.player.isLiked(songB.id), true);
    state.likedIds.splice(0, 1);
    assert.equal(context.player.isLiked(songADup.id), false);
    assert.equal(context.player.isLiked(songB.id), true);
});

test('player.isLiked completes 200 lookups against 500 liked tracks well under 50ms and avoids O(N x L) comparisons', () => {
    const { context, state } = loadRuntime();
    const liked = [];
    for (let i = 0; i < 500; i++) {
        liked.push(makeSong(
            `liked_perf_${i}`,
            `Liked Track &amp; Title ${i} (From "Album ${i % 50}")`,
            `Artist ${i}, Co-Artist ${i}`,
            { album: `Album ${i % 50}`, duration: 200 + (i % 45) }
        ));
    }
    state.likedIds = liked;

    const targets = [];
    const byId = new Map();
    for (let i = 0; i < 200; i++) {
        const t = makeSong(
            `unliked_perf_${i}`,
            `Candidate Track &amp; Title ${i} (From "Movie ${i % 50}")`,
            `Different Singer ${i}`,
            { album: `Movie ${i % 50}`, duration: 205 + (i % 40) }
        );
        byId.set(t.id, t);
        targets.push(t);
    }
    context.songStore.getByTrackId = (id) => byId.get(String(id)) || null;

    let matchComparisons = 0;
    const origMatches = context.utils.matchesTrackMeta;
    context.utils.matchesTrackMeta = (a, b) => {
        matchComparisons++;
        return origMatches(a, b);
    };

    // Warm V8 JIT in this fresh vm.Context, then force a full 500-track index rebuild + 200 lookups
    context.player.isLiked(targets[0].id);
    matchComparisons = 0;
    context.player.invalidateLikedIndex();

    const t0 = performance.now();
    for (let i = 0; i < targets.length; i++) {
        assert.equal(context.player.isLiked(targets[i].id), false);
    }
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 50, `Expected 200x500 lookups to complete under 50ms, took ${elapsedMs.toFixed(2)}ms`);
    assert.ok(matchComparisons < 500, `Expected O(1) bucketed lookups (<< 100000 comparisons), saw ${matchComparisons}`);
});

test('renderFsRow in ui.updateFullscreenQueue calls player.isLiked exactly once per row', () => {
    const { context, state, elements, realUpdateFullscreenQueue } = loadRuntime();
    const queueCont = {
        dataset: {},
        innerHTML: '',
        addEventListener() {},
        contains: () => false
    };
    const countCont = { textContent: '' };
    const fsSaveBtn = { disabled: false };
    elements.set('fullscreen-queue-list', queueCont);
    elements.set('fullscreen-queue-count', countCont);
    elements.set('fs-btn-save-queue', fsSaveBtn);

    const songs = [
        makeSong('fs_1', 'Queue Track 1', 'Artist 1'),
        makeSong('fs_2', 'Queue Track 2', 'Artist 2'),
        makeSong('fs_3', 'Queue Track 3', 'Artist 3'),
        makeSong('fs_4', 'Queue Track 4', 'Artist 4')
    ];
    state.likedIds = [songs[0]];
    state.userQueue = [songs[0], songs[1]];
    state.queue = [songs[2], songs[3]];
    state.idx = -1;

    let isLikedCalls = 0;
    const origIsLiked = context.player.isLiked;
    context.player.isLiked = (arg) => {
        isLikedCalls++;
        return origIsLiked(arg);
    };

    realUpdateFullscreenQueue();

    assert.equal(isLikedCalls, songs.length, `Expected player.isLiked to be called once per row (${songs.length}), got ${isLikedCalls}`);
    assert.match(queueCont.innerHTML, /data-like-song-id="fs_1"[\s\S]*aria-pressed="true"/);
    assert.match(queueCont.innerHTML, /data-like-song-id="fs_2"[\s\S]*aria-pressed="false"/);
});
