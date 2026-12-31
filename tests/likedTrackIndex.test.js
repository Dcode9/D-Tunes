const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function makeSong(id, name, artist, extra = {}) {
    return {
        id,
        name,
        title: name,
        artist,
        img: 'https://c.saavncdn.com/test.jpg',
        duration: 210,
        url: `https://example.com/${id}.mp3`,
        ...extra
    };
}

function loadRuntime() {
    const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
    const playerSrc = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
    const uiSrc = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');

    const storage = new Map();
    const localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k)
    };

    const makeDummyEl = (id = '') => {
        const classes = new Set();
        return {
            id,
            textContent: '',
            innerHTML: '',
            value: '',
            style: {},
            dataset: {},
            className: '',
            classList: {
                add: (...cls) => cls.forEach((c) => classes.add(c)),
                remove: (...cls) => cls.forEach((c) => classes.delete(c)),
                toggle: (c, force) => {
                    if (force === undefined) {
                        if (classes.has(c)) classes.delete(c);
                        else classes.add(c);
                    } else if (force) {
                        classes.add(c);
                    } else {
                        classes.delete(c);
                    }
                },
                contains: (c) => classes.has(c)
            },
            setAttribute() {},
            getAttribute: () => null,
            removeAttribute() {},
            addEventListener() {},
            removeEventListener() {},
            querySelector: () => null,
            querySelectorAll: () => [],
            appendChild() {},
            onclick: null
        };
    };

    const audioEl = makeDummyEl('audio-el');
    audioEl.volume = 1;
    audioEl.currentTime = 0;
    audioEl.duration = 210;
    audioEl.paused = true;
    audioEl.pause = () => {};
    audioEl.load = () => {};
    audioEl.play = async () => {};

    const elements = new Map([
        ['audio-el', audioEl],
        ['view-playlist', makeDummyEl('view-playlist')],
        ['playlist-view-title', makeDummyEl('playlist-view-title')],
        ['playlist-view-count', makeDummyEl('playlist-view-count')],
        ['pl-view-art', makeDummyEl('pl-view-art')],
        ['playlist-songs-list', makeDummyEl('playlist-songs-list')],
        ['playlist-play-all', makeDummyEl('playlist-play-all')],
        ['playlist-custom-actions', makeDummyEl('playlist-custom-actions')]
    ]);
    elements.get('view-playlist').classList.add('hidden');

    const document = {
        getElementById: (id) => {
            if (!elements.has(id)) elements.set(id, makeDummyEl(id));
            return elements.get(id);
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: (tag) => {
            if (tag === 'textarea') {
                return {
                    _val: '',
                    set innerHTML(v) {
                        this._val = String(v || '')
                            .replace(/&amp;/g, '&')
                            .replace(/&quot;/g, '"')
                            .replace(/&#39;/g, "'")
                            .replace(/&lt;/g, '<')
                            .replace(/&gt;/g, '>');
                    },
                    get value() {
                        return this._val;
                    }
                };
            }
            return makeDummyEl(tag);
        },
        addEventListener() {},
        body: makeDummyEl('body'),
        documentElement: makeDummyEl('html')
    };

    const storeMap = new Map();
    const songStore = {
        songs: storeMap,
        add(song) {
            if (!song) return '';
            const sid = String(song.id || song.saavn_id || `s_${storeMap.size}`);
            storeMap.set(sid, song);
            return sid;
        },
        get(id) {
            return storeMap.get(String(id)) || null;
        },
        getByTrackId(id) {
            return storeMap.get(String(id)) || null;
        }
    };

    const state = {
        queue: [],
        userQueue: [],
        idx: -1,
        playing: false,
        loading: false,
        loaded: false,
        currentTrack: null,
        likedIds: [],
        libraryIds: [],
        likedArtists: [],
        dislikedSongs: [],
        playHistory: [],
        artistPlayCounts: {},
        playlists: {},
        playlistStyles: {},
        shuffle: false,
        repeat: 0,
        shuffledOrder: [],
        shufflePointer: 0,
        quality: 'high'
    };

    const jiosaavnAPI = {
        getSong: async (id) => songStore.getByTrackId(id) || null
    };

    const cloudLibrary = {
        setLiked: () => {},
        setLibrary: () => {},
        savePlaylist: () => {},
        deletePlaylist: () => {}
    };

    const persist = { save: () => {} };
    const ctxMenu = { activeStoreId: null };
    const windowObj = {
        addEventListener() {},
        removeEventListener() {},
        location: { href: 'http://localhost/', hash: '' },
        matchMedia: () => ({ matches: false, addEventListener() {} }),
        innerWidth: 1280,
        innerHeight: 800
    };

    const context = {
        console,
        setTimeout: () => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
        requestAnimationFrame: (fn) => fn(),
        Audio: function Audio() {
            return makeDummyEl('preload-audio');
        },
        navigator: { userAgent: 'node-test', platform: 'Linux', maxTouchPoints: 0, onLine: true },
        document,
        window: windowObj,
        localStorage,
        state,
        songStore,
        jiosaavnAPI,
        cloudLibrary,
        persist,
        ctxMenu,
        FLAT_EQUALIZER: {},
        primeNextTrack: () => {},
        recommendationEvents: { record: () => {}, completedSongId: null }
    };
    windowObj.document = document;
    windowObj.localStorage = localStorage;

    vm.createContext(context);
    vm.runInContext(`${utilsSrc}\nthis.utils = utils;`, context);
    vm.runInContext(`${playerSrc}\nthis.player = player;`, context);
    vm.runInContext(`${uiSrc}\nthis.ui = ui;`, context);

    // Keep real ui methods we exercise, stub heavy DOM rendering side effects
    const realRemoveSongFromPlaylist = context.ui.removeSongFromPlaylist;
    const realOpenPlaylist = context.ui.openPlaylist;
    context.ui.renderPlaylists = () => {};
    context.ui.renderLibraryLists = () => {};
    context.ui.updateMetadata = () => {};
    context.ui.renderQueue = () => {};
    context.ui.switchView = () => {};
    context.ui.createListRow = () => '';
    context.ui.removeSongFromPlaylist = realRemoveSongFromPlaylist;
    context.ui.openPlaylist = realOpenPlaylist;

    return { context, state, elements };
}

test('liked track index matches utils.areDuplicateTracks semantics across ID, saavn_id, clean title, root, both prefix directions, alt versions, duration, and short titles', () => {
    const { context, state } = loadRuntime();
    const likedItems = [
        'raw_str_id',
        makeSong('exact_1', 'Kesariya', 'Arijit Singh', { duration: 268 }),
        { saavn_id: 'saavn_only_99', name: 'Saavn Only Track', artist: 'Singer X', duration: 190 },
        makeSong('clean_1', 'Raataan Lambiyan (From &quot;Shershaah&quot;)', 'Jubin Nautiyal, Asees Kaur', { album: 'Shershaah', duration: 230 }),
        makeSong('root_1', 'Tum Hi Ho (Aashiqui 2)', 'Arijit Singh', { duration: 262 }),
        // Liked clean is longer than target root -> liked.clean.startsWith(target.root)
        makeSong('pref_liked_long', 'Apna Bana Le Piya', 'Arijit Singh', { duration: 204 }),
        // Liked root is shorter than target clean -> target.clean.startsWith(liked.root)
        makeSong('pref_liked_short', 'Chaleya - Jawan', 'Arijit Singh', { duration: 200 }),
        // Short title (< 3 chars)
        makeSong('short_1', 'OK', 'Artist Short', { duration: 180 }),
        // Original track for alt-version & duration mismatch checks
        makeSong('orig_1', 'Tera Yaar Hoon Main', 'Arijit Singh', { duration: 264 })
    ];
    state.likedIds = likedItems;

    const assertMatchesAreDuplicate = (candidate, expected, label) => {
        context.songStore.add(candidate);
        const viaIsLiked = context.player.isLiked(candidate.id);
        const viaIsLikedObj = context.player.isLiked(candidate);
        const viaLinear = likedItems.some((item) => {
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

    // liked.clean.startsWith(target.root)
    assertMatchesAreDuplicate(makeSong('dup_pref_1', 'Apna Bana Le (Bhediya)', 'Arijit Singh', { duration: 205 }), true, 'liked.clean.startsWith(target.root)');

    // target.clean.startsWith(liked.root)
    assertMatchesAreDuplicate(makeSong('dup_pref_2', 'Chaleya Jawan', 'Arijit Singh', { duration: 201 }), true, 'target.clean.startsWith(liked.root)');

    // Short title (< 3 chars): exact clean matches, prefix does NOT match
    assertMatchesAreDuplicate(makeSong('dup_short_exact', 'OK', 'Artist Short', { duration: 180 }), true, 'short title exact clean match');
    assertMatchesAreDuplicate(makeSong('dup_short_pref', 'OK Janu', 'Artist Short', { duration: 180 }), false, 'short title must not prefix-match');

    // Alt-version mismatch (remix / slowed vs original)
    assertMatchesAreDuplicate(makeSong('alt_remix', 'Tera Yaar Hoon Main (Remix)', 'Arijit Singh', { duration: 264 }), false, 'remix alt-version mismatch');
    assertMatchesAreDuplicate(makeSong('alt_slowed', 'Tera Yaar Hoon Main - Slowed and Reverb', 'Arijit Singh', { duration: 264 }), false, 'slowed alt-version mismatch');

    // Duration mismatch (> 8s diff)
    assertMatchesAreDuplicate(makeSong('dur_mismatch', 'Tera Yaar Hoon Main', 'Arijit Singh', { duration: 290 }), false, 'duration mismatch > 8s');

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

test('liked track index stays consistent across likeSong, removeSongFromPlaylist, openPlaylist hydration, cloud sync, logout, and direct state.likedIds mutation', async () => {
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

    // 3. ui.openPlaylist('Liked Songs') in-place string-to-object hydration (array ref & length unchanged)
    state.likedIds = ['sync_a'];
    assert.equal(context.player.isLiked('sync_a'), true);
    assert.equal(context.player.isLiked(songADup.id), false);
    await context.ui.openPlaylist('Liked Songs');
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

    // 5. Direct assignment & in-place push/splice WITHOUT explicit invalidation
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
