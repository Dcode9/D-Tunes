const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestEnvironment } = require('./testHarness');

// Reference Player Queue Controller implementation following PROJECT.md interface contracts
function createQueueController(initialState = {}, jiosaavnApiMock = null, toastMock = null) {
    const state = {
        currentTrack: initialState.currentTrack || null,
        userQueue: initialState.userQueue ? [...initialState.userQueue] : [],
        autoQueue: initialState.autoQueue ? [...initialState.autoQueue] : [],
        playlists: initialState.playlists || {},
        playing: false,
        shuffle: false
    };

    const toasts = [];
    const showToast = toastMock || ((msg, type) => toasts.push({ msg, type }));

    const getSongId = (song) => typeof song === 'string' ? song : (song.id || song.saavn_id || '');

    const addSongNext = (song) => {
        if (!song) return false;
        state.userQueue.unshift(song);
        showToast(`Playing "${song.name || song.title}" next`, 'info');
        return true;
    };

    const addSongToQueue = (song) => {
        if (!song) return false;
        state.userQueue.push(song);
        showToast(`Added "${song.name || song.title}" to queue`, 'info');
        return true;
    };

    const addPlaylistNext = (playlistName) => {
        const playlist = state.playlists[playlistName];
        if (!playlist || !Array.isArray(playlist) || playlist.length === 0) {
            showToast(`Playlist "${playlistName}" is empty or not found`, 'warning');
            return 0;
        }
        // Insert all tracks at head of userQueue, preserving order
        state.userQueue.unshift(...playlist);
        showToast(`Added ${playlist.length} song${playlist.length === 1 ? '' : 's'} to play next`, 'success');
        return playlist.length;
    };

    const addPlaylistToQueue = (playlistName) => {
        const playlist = state.playlists[playlistName];
        if (!playlist || !Array.isArray(playlist) || playlist.length === 0) {
            showToast(`Playlist "${playlistName}" is empty or not found`, 'warning');
            return 0;
        }
        // Append all tracks at tail of userQueue
        state.userQueue.push(...playlist);
        showToast(`Added ${playlist.length} song${playlist.length === 1 ? '' : 's'} to queue`, 'success');
        return playlist.length;
    };

    const addAlbumNext = async (albumId) => {
        if (!albumId || !jiosaavnApiMock) {
            showToast('Could not find album', 'error');
            return 0;
        }
        try {
            const albumData = await jiosaavnApiMock.getAlbum(albumId);
            const songs = albumData && albumData.songs ? albumData.songs : [];
            if (songs.length === 0) {
                showToast('Album has no songs', 'warning');
                return 0;
            }
            state.userQueue.unshift(...songs);
            showToast(`Added ${songs.length} song${songs.length === 1 ? '' : 's'} from "${albumData.name || 'Album'}" to play next`, 'success');
            return songs.length;
        } catch (e) {
            showToast('Failed to load album tracks', 'error');
            return 0;
        }
    };

    const addAlbumToQueue = async (albumId) => {
        if (!albumId || !jiosaavnApiMock) {
            showToast('Could not find album', 'error');
            return 0;
        }
        try {
            const albumData = await jiosaavnApiMock.getAlbum(albumId);
            const songs = albumData && albumData.songs ? albumData.songs : [];
            if (songs.length === 0) {
                showToast('Album has no songs', 'warning');
                return 0;
            }
            state.userQueue.push(...songs);
            showToast(`Added ${songs.length} song${songs.length === 1 ? '' : 's'} from "${albumData.name || 'Album'}" to queue`, 'success');
            return songs.length;
        } catch (e) {
            showToast('Failed to load album tracks', 'error');
            return 0;
        }
    };

    const next = () => {
        if (state.userQueue.length > 0) {
            state.currentTrack = state.userQueue.shift();
            state.playing = true;
            return state.currentTrack;
        }
        if (state.autoQueue.length > 0) {
            state.currentTrack = state.autoQueue.shift();
            state.playing = true;
            return state.currentTrack;
        }
        state.playing = false;
        return null;
    };

    const clearQueue = () => {
        state.userQueue = [];
        showToast('Queue cleared', 'info');
    };

    return {
        state,
        toasts,
        addSongNext,
        addSongToQueue,
        addPlaylistNext,
        addPlaylistToQueue,
        addAlbumNext,
        addAlbumToQueue,
        next,
        clearQueue
    };
}

test('R5: Queue & Media Actions Suite', async (t) => {

    const mockApi = {
        getAlbum: async (id) => {
            if (id === 'alb_rockstar') {
                return {
                    id: 'alb_rockstar',
                    name: 'Rockstar',
                    songs: [
                        { id: 's_r1', name: 'Kun Faya Kun', duration: 473 },
                        { id: 's_r2', name: 'Nadaan Parindey', duration: 386 },
                        { id: 's_r3', name: 'Tum Ho', duration: 318 }
                    ]
                };
            }
            if (id === 'alb_empty') {
                return { id: 'alb_empty', name: 'Empty Album', songs: [] };
            }
            throw new Error('Album not found');
        }
    };

    // --- TIER 1: FEATURE COVERAGE (R5) ---

    await t.test('Tier 1 - R5-F1: addPlaylistNext inserts all playlist tracks at the head of userQueue', () => {
        const player = createQueueController({
            currentTrack: { id: 'now_playing', name: 'Track 0' },
            userQueue: [{ id: 'q_existing', name: 'Existing in queue' }],
            playlists: {
                'Chill Beats': [
                    { id: 'cb_1', name: 'Chill 1' },
                    { id: 'cb_2', name: 'Chill 2' }
                ]
            }
        });

        const count = player.addPlaylistNext('Chill Beats');
        assert.equal(count, 2);
        assert.equal(player.state.userQueue.length, 3);
        assert.equal(player.state.userQueue[0].id, 'cb_1');
        assert.equal(player.state.userQueue[1].id, 'cb_2');
        assert.equal(player.state.userQueue[2].id, 'q_existing');
    });

    await t.test('Tier 1 - R5-F2: addPlaylistToQueue appends all playlist tracks at the tail of userQueue', () => {
        const player = createQueueController({
            currentTrack: { id: 'now_playing', name: 'Track 0' },
            userQueue: [{ id: 'q_existing', name: 'Existing in queue' }],
            playlists: {
                'Party Hits': [
                    { id: 'ph_1', name: 'Party 1' },
                    { id: 'ph_2', name: 'Party 2' }
                ]
            }
        });

        const count = player.addPlaylistToQueue('Party Hits');
        assert.equal(count, 2);
        assert.equal(player.state.userQueue.length, 3);
        assert.equal(player.state.userQueue[0].id, 'q_existing');
        assert.equal(player.state.userQueue[1].id, 'ph_1');
        assert.equal(player.state.userQueue[2].id, 'ph_2');
    });

    await t.test('Tier 1 - R5-F3: addAlbumNext fetches album tracks and inserts them at head of userQueue', async () => {
        const player = createQueueController({
            userQueue: [{ id: 'tail_track', name: 'Tail' }]
        }, mockApi);

        const count = await player.addAlbumNext('alb_rockstar');
        assert.equal(count, 3);
        assert.equal(player.state.userQueue.length, 4);
        assert.equal(player.state.userQueue[0].id, 's_r1');
        assert.equal(player.state.userQueue[1].id, 's_r2');
        assert.equal(player.state.userQueue[2].id, 's_r3');
        assert.equal(player.state.userQueue[3].id, 'tail_track');
    });

    await t.test('Tier 1 - R5-F4: addAlbumToQueue fetches album tracks and appends them at tail of userQueue', async () => {
        const player = createQueueController({
            userQueue: [{ id: 'head_track', name: 'Head' }]
        }, mockApi);

        const count = await player.addAlbumToQueue('alb_rockstar');
        assert.equal(count, 3);
        assert.equal(player.state.userQueue.length, 4);
        assert.equal(player.state.userQueue[0].id, 'head_track');
        assert.equal(player.state.userQueue[1].id, 's_r1');
        assert.equal(player.state.userQueue[2].id, 's_r2');
        assert.equal(player.state.userQueue[3].id, 's_r3');
    });

    await t.test('Tier 1 - R5-F5: Queue actions trigger feedback toasts with exact song counts', async () => {
        const player = createQueueController({
            playlists: { 'Mix': [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }] }
        }, mockApi);

        player.addPlaylistToQueue('Mix');
        assert.equal(player.toasts.length, 1);
        assert.ok(player.toasts[0].msg.includes('3 songs'));

        await player.addAlbumNext('alb_rockstar');
        assert.equal(player.toasts.length, 2);
        assert.ok(player.toasts[1].msg.includes('Rockstar') && player.toasts[1].msg.includes('3 songs'));
    });

    // --- TIER 2: BOUNDARY & CORNER CASES ---

    await t.test('Tier 2 - R5-B1: Empty playlist and missing playlist handling', () => {
        const player = createQueueController({
            playlists: { 'Empty': [] }
        });

        const countEmpty = player.addPlaylistNext('Empty');
        assert.equal(countEmpty, 0);
        assert.equal(player.state.userQueue.length, 0);
        assert.ok(player.toasts.some(t => t.type === 'warning'));

        const countMissing = player.addPlaylistToQueue('Nonexistent');
        assert.equal(countMissing, 0);
        assert.equal(player.state.userQueue.length, 0);
    });

    await t.test('Tier 2 - R5-B2: Empty album or failed API network response handling', async () => {
        const player = createQueueController({}, mockApi);

        // Empty album
        const countEmpty = await player.addAlbumToQueue('alb_empty');
        assert.equal(countEmpty, 0);
        assert.equal(player.state.userQueue.length, 0);

        // Nonexistent album / network error
        const countError = await player.addAlbumNext('alb_not_found');
        assert.equal(countError, 0);
        assert.equal(player.state.userQueue.length, 0);
        assert.ok(player.toasts.some(t => t.type === 'error'));
    });

    await t.test('Tier 2 - R5-B3: Adding large playlist (150 songs) maintains queue integrity', () => {
        const largePlaylist = Array.from({ length: 150 }, (_, i) => ({ id: `song_${i}`, name: `Song ${i}` }));
        const player = createQueueController({
            playlists: { 'Mega Mix': largePlaylist }
        });

        player.addPlaylistToQueue('Mega Mix');
        assert.equal(player.state.userQueue.length, 150);
        assert.equal(player.state.userQueue[0].id, 'song_0');
        assert.equal(player.state.userQueue[149].id, 'song_149');
    });

    await t.test('Tier 2 - R5-B4: Adding to empty queue when player is idle', () => {
        const player = createQueueController();
        assert.equal(player.state.currentTrack, null);
        assert.equal(player.state.userQueue.length, 0);

        player.addSongToQueue({ id: 's1', name: 'First Song' });
        assert.equal(player.state.userQueue.length, 1);
        
        // Playing next song pulls the queued item
        const played = player.next();
        assert.equal(played.id, 's1');
        assert.equal(player.state.userQueue.length, 0);
        assert.equal(player.state.playing, true);
    });

    // --- TIER 3: CROSS-FEATURE COMBINATIONS ---

    await t.test('Tier 3 - R5-C1: addPlaylistNext followed by player.next() immediately plays first playlist track', () => {
        const player = createQueueController({
            currentTrack: { id: 'current_song', name: 'Current' },
            userQueue: [{ id: 'old_queued', name: 'Old Queued' }],
            playlists: {
                'Fast Next': [{ id: 'fn_1', name: 'Fast 1' }, { id: 'fn_2', name: 'Fast 2' }]
            }
        });

        player.addPlaylistNext('Fast Next');
        const nextTrack = player.next();
        assert.equal(nextTrack.id, 'fn_1', 'Next track must be first song of newly inserted playlist');
        assert.equal(player.state.userQueue[0].id, 'fn_2');
        assert.equal(player.state.userQueue[1].id, 'old_queued');
    });

    await t.test('Tier 3 - R5-C2: clearQueue wipes user queue while current playing song continues playing', () => {
        const player = createQueueController({
            currentTrack: { id: 'playing_song', name: 'Still Playing' },
            userQueue: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }]
        });

        player.clearQueue();
        assert.equal(player.state.userQueue.length, 0);
        assert.equal(player.state.currentTrack.id, 'playing_song', 'Current track must remain active after clearQueue');
    });

    await t.test('Tier 3 - R5-C3: User queue takes strict priority over auto-recommendation pool', () => {
        const player = createQueueController({
            userQueue: [{ id: 'manual_1', name: 'Manual Song' }],
            autoQueue: [{ id: 'auto_1', name: 'Auto Recommended 1' }, { id: 'auto_2', name: 'Auto Recommended 2' }]
        });

        // 1st next should pull manual
        assert.equal(player.next().id, 'manual_1');
        // 2nd next should fall back to auto queue
        assert.equal(player.next().id, 'auto_1');
        assert.equal(player.next().id, 'auto_2');
        // When both empty -> null
        assert.equal(player.next(), null);
    });

    // --- TIER 4: REAL-WORLD WORKLOAD ---

    await t.test('Tier 4 - R5-W1: Complex multi-source queue builder journey', async () => {
        const player = createQueueController({
            currentTrack: { id: 'start_track', name: 'Start Track' },
            playlists: {
                'Vibes': [{ id: 'v1', name: 'Vibe 1' }, { id: 'v2', name: 'Vibe 2' }]
            }
        }, mockApi);

        // 1. User appends Album (3 songs)
        await player.addAlbumToQueue('alb_rockstar'); // userQueue: [s_r1, s_r2, s_r3]
        assert.equal(player.state.userQueue.length, 3);

        // 2. User inserts Playlist "Vibes" next (2 songs)
        player.addPlaylistNext('Vibes'); // userQueue: [v1, v2, s_r1, s_r2, s_r3]
        assert.equal(player.state.userQueue.length, 5);
        assert.equal(player.state.userQueue[0].id, 'v1');

        // 3. User skips to next song
        const track1 = player.next(); // Now playing: v1, userQueue: [v2, s_r1, s_r2, s_r3]
        assert.equal(track1.id, 'v1');

        // 4. User single-adds a song next
        player.addSongNext({ id: 'urgent_song', name: 'Urgent Track' }); // userQueue: [urgent_song, v2, s_r1, s_r2, s_r3]
        assert.equal(player.state.userQueue[0].id, 'urgent_song');

        // 5. User skips again -> plays urgent_song
        assert.equal(player.next().id, 'urgent_song');
        assert.equal(player.next().id, 'v2');
        assert.equal(player.next().id, 's_r1');
        assert.equal(player.state.userQueue.length, 2);
    });

});

// ============================================================================
// REAL-SOURCE INTEGRATION TESTS: Context-aware playback & Spotify-parity queue
// ============================================================================
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeSong(id, name, artist = 'Test Artist', duration = 200) {
    return {
        id: String(id),
        name: name || `Track ${id}`,
        title: name || `Track ${id}`,
        artist,
        duration,
        img: `https://example.com/${id}.jpg`,
        url: `https://example.com/${id}.mp4`
    };
}

function loadRealQueueRuntime({ offline = false, downloadedIds = [] } = {}) {
    const ROOT = path.resolve(__dirname, '..');
    const env = createTestEnvironment();
    const { document, window, localStorage, sessionStorage, navigator, audio } = env;

    // Ensure required DOM elements exist with safe defaults
    const audioEl = audio;
    audioEl.setAttribute = () => {};
    audioEl.removeAttribute = () => {};
    document.elements.set('audio-el', audioEl);

    const clearBtn = document.getElementById('btn-clear-queue');
    clearBtn.disabled = true;
    document.getElementById('btn-clear-queue-label');
    document.getElementById('queue-list');
    document.getElementById('history-list');
    document.getElementById('fullscreen-queue-list');
    document.getElementById('fullscreen-queue-count');
    document.getElementById('playlist-songs-list');
    document.getElementById('album-songs-list');
    document.getElementById('artist-top-songs-list');
    document.getElementById('queue-wrapper');
    document.getElementById('view-search').classList.add('hidden');
    document.getElementById('view-home').classList.add('hidden');
    document.getElementById('view-playlist').classList.add('hidden');

    const toasts = [];
    const mediaStateCalls = [];
    const downloadedSet = new Set(downloadedIds.map(String));

    window.__dtunesIsOffline = () => offline;
    window.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });

    const sandbox = {
        console,
        window,
        document,
        localStorage,
        sessionStorage,
        navigator,
        Audio: function () {
            return {
                crossOrigin: '',
                preload: '',
                src: '',
                setAttribute: () => {},
                load: () => {}
            };
        },
        setTimeout: (fn, ms, ...args) => {
            const t = setTimeout(fn, ms, ...args);
            if (t && typeof t.unref === 'function') t.unref();
            return t;
        },
        clearTimeout,
        setInterval: (fn, ms, ...args) => {
            const t = setInterval(fn, ms, ...args);
            if (t && typeof t.unref === 'function') t.unref();
            return t;
        },
        clearInterval,
        requestAnimationFrame: (cb) => {
            const t = setTimeout(cb, 0);
            if (t && typeof t.unref === 'function') t.unref();
            return t;
        },
        cancelAnimationFrame: (id) => clearTimeout(id),
        URLSearchParams,
        FALLBACK_ART: 'DTunes.svg',
        JIOSAAVN_API: 'https://api.example.test',
        currentProgress: 0,
        isAudioContextInitialized: true,
        audioContext: { state: 'running', resume: () => Promise.resolve() },
        setupAudioContext: () => {},
        applyEqualizer: () => {},
        updateMarquees: () => {},
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        renderPlaylistCoverMarkup: () => '<div>cover</div>',
        desktop: {
            sendMediaState: () => mediaStateCalls.push(Date.now())
        },
        offlineStore: {
            isDownloaded: (id) => downloadedSet.has(String(id)),
            getPlayUrl: async (id) => downloadedSet.has(String(id)) ? `blob:offline/${id}` : null
        },
        jiosaavnAPI: {
            isStreamingUrl: (u) => typeof u === 'string' && u.startsWith('http'),
            getSong: async (id) => makeSong(id, `Fetched ${id}`),
            searchSongs: async () => [],
            normalizeSong: (s) => makeSong(s.id, s.name || s.title, s.artist || 'Artist', s.duration || 210),
            fetchWithRetry: async (url) => {
                if (url.includes('/albums?id=')) {
                    return {
                        data: {
                            id: 'alb_1',
                            name: 'Midnight Drive',
                            artist: 'Synthwave Collective',
                            year: '2025',
                            image: 'https://example.com/alb.jpg',
                            songs: [
                                makeSong('a1', 'Drive One'),
                                makeSong('a2', 'Drive Two'),
                                makeSong('a3', 'Drive Three'),
                                makeSong('a4', 'Drive Four')
                            ]
                        }
                    };
                }
                if (url.includes('/artists?id=')) {
                    return {
                        data: {
                            id: 'art_1',
                            name: 'The Midnight',
                            fanCount: 500000,
                            image: 'https://example.com/art.jpg',
                            topSongs: [
                                makeSong('t1', 'Sunset'),
                                makeSong('t2', 'Vampires'),
                                makeSong('t3', 'Jason'),
                                makeSong('t4', 'Days of Thunder')
                            ],
                            topAlbums: []
                        }
                    };
                }
                return { data: {} };
            }
        },
        cloudLibrary: {
            schedulePlaybackSave: () => {},
            setLiked: () => {},
            setLibrary: () => {},
            savePlaylist: () => {},
            deletePlaylist: () => {}
        },
        homeView: {
            renderRecentlyPlayed: () => {},
            autoplayNextIntelligentTracks: async () => false
        },
        searchManager: {
            addToRecentSearches: () => {}
        }
    };
    sandbox.globalThis = sandbox;
    sandbox.self = sandbox;

    vm.createContext(sandbox);
    for (const rel of ['src/js/utils.js', 'src/js/state.js', 'src/js/player.js', 'src/js/ui.js', 'src/js/csp-handlers.js']) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        vm.runInContext(src, sandbox, { filename: rel });
    }
    const bindings = vm.runInContext('({ state, persist, player, ui, songStore })', sandbox);
    // Capture toasts cleanly
    bindings.ui.showToast = (msg, type = 'info') => toasts.push({ msg, type });
    bindings.ui.switchView = () => {};
    bindings.ui.adjustQueueMaxHeight = () => {};
    bindings.ui.updateMetadata = () => {};
    bindings.ui.setPlayerLoading = () => {};
    bindings.ui.updatePlayBtn = () => {};
    bindings.ui.enableControls = () => {};
    bindings.ui.updateShuffleBtn = () => {};

    return {
        ...bindings,
        document,
        window,
        localStorage,
        audio,
        toasts,
        mediaStateCalls,
        setOffline: (val) => { offline = Boolean(val); }
    };
}

test('Context-aware playback and Spotify-parity queue management', async (t) => {
    await t.test('Playlist, Album, Artist, and Generated Mix track rows load full collection context from clicked index N', async () => {
        const rt = loadRealQueueRuntime();

        // 1. Playlist
        const plSongs = [makeSong('p1', 'Midnight City'), makeSong('p2', 'Nightcall'), makeSong('p3', 'Resonance'), makeSong('p4', 'Sunset')];
        rt.state.playlists['Late Night Synth'] = plSongs;
        await rt.ui.openPlaylist('Late Night Synth');
        const plHtml = rt.document.getElementById('playlist-songs-list').innerHTML;
        assert.ok(plHtml.includes('data-action="player.playFromCollection"'), 'Playlist rows must bind player.playFromCollection');
        assert.ok(!plHtml.includes('onclick='), 'Playlist rows must not include inline onclick');

        rt.player.playFromCollection('playlist:Late Night Synth', 1);
        assert.equal(rt.state.currentTrack.id, 'p2');
        assert.equal(rt.state.idx, 1);
        assert.equal(rt.state.queue.length, 4);
        assert.equal(rt.state.queueContextName, 'Late Night Synth');
        assert.ok(rt.document.getElementById('queue-list').innerHTML.includes('Next from: Late Night Synth'));

        rt.player.next();
        assert.equal(rt.state.currentTrack.id, 'p3');
        assert.equal(rt.state.idx, 2);

        // 2. Album
        await rt.ui.openAlbum('alb_1');
        const albHtml = rt.document.getElementById('album-songs-list').innerHTML;
        assert.ok(albHtml.includes('data-action="player.playFromCollection"'));
        rt.player.playFromCollection('album:alb_1', 2);
        assert.equal(rt.state.currentTrack.id, 'a3');
        assert.equal(rt.state.idx, 2);
        assert.equal(rt.state.queue.length, 4);
        assert.equal(rt.state.queueContextName, 'Midnight Drive');
        assert.ok(rt.document.getElementById('queue-list').innerHTML.includes('Next from: Midnight Drive'));

        // 3. Artist top songs
        await rt.ui.openArtist('art_1', 'The Midnight');
        const artHtml = rt.document.getElementById('artist-top-songs-list').innerHTML;
        assert.ok(artHtml.includes('data-action="player.playFromCollection"'));
        rt.player.playFromCollection('artist:art_1', 1);
        assert.equal(rt.state.currentTrack.id, 't2');
        assert.equal(rt.state.idx, 1);
        assert.equal(rt.state.queue.length, 4);
        assert.equal(rt.state.queueContextName, 'The Midnight');

        // 4. Generated mix
        const mixSongs = [makeSong('m1', 'Mix 1'), makeSong('m2', 'Mix 2'), makeSong('m3', 'Mix 3')];
        rt.ui.openGeneratedPlaylist('Daily Synth Mix', mixSongs);
        const mixHtml = rt.document.getElementById('playlist-songs-list').innerHTML;
        assert.ok(mixHtml.includes('data-action="player.playFromCollection"'));
        rt.player.playFromCollection('generated:Daily Synth Mix', 1);
        assert.equal(rt.state.currentTrack.id, 'm2');
        assert.equal(rt.state.idx, 1);
        assert.equal(rt.state.queueContextName, 'Daily Synth Mix');
    });

    await t.test('Collection click with shuffle enabled anchors shuffledOrder at clicked track N', () => {
        const rt = loadRealQueueRuntime();
        rt.state.shuffle = true;
        const songs = Array.from({ length: 8 }, (_, i) => makeSong(`s${i}`, `Song ${i}`));

        rt.player.playCollection(songs, 3, 'Shuffled Mix');
        assert.equal(rt.state.currentTrack.id, 's3');
        assert.equal(rt.state.idx, 3);
        assert.equal(rt.state.shufflePointer, 0);
        assert.equal(rt.state.shuffledOrder.length, 8);
        assert.equal(rt.state.shuffledOrder[0], 3, 'Clicked track index must anchor shuffledOrder[0]');

        const expectedNextIdx = rt.state.shuffledOrder[1];
        rt.player.next();
        assert.equal(rt.state.currentTrack.id, `s${expectedNextIdx}`);
        assert.equal(rt.state.shufflePointer, 1);
    });

    await t.test('Clicking Queued by you item K splices 0..K, preserves collection context, and never replays K', () => {
        const rt = loadRealQueueRuntime();
        const colSongs = [makeSong('c0', 'Col 0'), makeSong('c1', 'Col 1'), makeSong('c2', 'Col 2')];
        rt.player.playCollection(colSongs, 0, 'My Album');
        rt.state.userQueue = [makeSong('u0', 'User 0'), makeSong('u1', 'User 1'), makeSong('u2', 'User 2')];
        rt.ui.renderQueue();

        const queueHtml = rt.document.getElementById('queue-list').innerHTML;
        assert.ok(queueHtml.includes('data-action="player.playFromQueue" data-arg="manual" data-arg2="1"'));

        // Click index 1 ('u1') in Queued by you
        rt.player.playFromQueue('manual', 1);
        assert.equal(rt.state.currentTrack.id, 'u1');
        assert.deepEqual(rt.state.userQueue.map(s => s.id), ['u2'], 'Indices 0..1 must be spliced from userQueue');
        assert.equal(rt.state.idx, 0, 'Underlying collection idx must remain intact');
        assert.equal(rt.state.queueContextName, 'My Album');

        // Next plays remaining userQueue ('u2'), then continues collection ('c1'), never replaying 'u1'
        rt.player.next();
        assert.equal(rt.state.currentTrack.id, 'u2');
        rt.player.next();
        assert.equal(rt.state.currentTrack.id, 'c1');
    });

    await t.test('Clicking Next from item K clears userQueue, advances sequential or shuffled pointer, and never replays K', () => {
        const rt = loadRealQueueRuntime();
        const colSongs = [makeSong('c0'), makeSong('c1'), makeSong('c2'), makeSong('c3'), makeSong('c4')];
        rt.player.playCollection(colSongs, 0, 'Album A');
        rt.state.userQueue = [makeSong('u0'), makeSong('u1')];

        // Sequential jump to upcoming index 2 ('c3')
        rt.player.playFromQueue('auto', 2);
        assert.equal(rt.state.currentTrack.id, 'c3');
        assert.equal(rt.state.userQueue.length, 0, 'Jumping to Next from must clear skipped userQueue');
        assert.equal(rt.state.idx, 3);
        rt.player.next();
        assert.equal(rt.state.currentTrack.id, 'c4', 'Next must advance past clicked track without replaying it');

        // Shuffled jump to upcoming index 1
        rt.state.shuffle = true;
        rt.player.playCollection(colSongs, 0, 'Album A');
        rt.state.shuffledOrder = [0, 4, 2, 1, 3];
        rt.state.shufflePointer = 0;
        rt.state.userQueue = [makeSong('u9')];

        rt.player.playFromQueue('auto', 1); // shuffledOrder[0 + 1 + 1] = 2 ('c2')
        assert.equal(rt.state.currentTrack.id, 'c2');
        assert.equal(rt.state.userQueue.length, 0);
        assert.equal(rt.state.shufflePointer, 2);
        assert.equal(rt.state.idx, 2);
        rt.player.next();
        assert.equal(rt.state.currentTrack.id, 'c1', 'Next must follow shuffledOrder[3] = 1');
    });

    await t.test('Fullscreen queue reflects active shuffledOrder and binds player.playFromQueue', () => {
        const rt = loadRealQueueRuntime();
        const songs = [makeSong('f0', 'Zero'), makeSong('f1', 'One'), makeSong('f2', 'Two'), makeSong('f3', 'Three')];
        rt.state.shuffle = true;
        rt.player.playCollection(songs, 0, 'Night Drive');
        rt.state.shuffledOrder = [0, 3, 1, 2];
        rt.state.shufflePointer = 0;
        rt.state.userQueue = [makeSong('fm0', 'Manual Zero')];

        rt.ui.updateFullscreenQueue();
        const fsHtml = rt.document.getElementById('fullscreen-queue-list').innerHTML;
        assert.ok(fsHtml.includes('data-action="player.playFromQueue" data-arg="manual" data-arg2="0"'));
        assert.ok(fsHtml.includes('data-action="player.playFromQueue" data-arg="auto" data-arg2="0"'));
        assert.ok(fsHtml.includes('Next from: Night Drive'));

        const posThree = fsHtml.indexOf('Three');
        const posOne = fsHtml.indexOf('One');
        const posTwo = fsHtml.indexOf('Two');
        assert.ok(posThree > 0 && posOne > posThree && posTwo > posOne, 'Fullscreen queue must render tracks in shuffledOrder [3, 1, 2]');
    });

    await t.test('Shuffle-mode reordering updates shuffledOrder without resetting playback', () => {
        const rt = loadRealQueueRuntime();
        const songs = [makeSong('r0'), makeSong('r1'), makeSong('r2'), makeSong('r3')];
        rt.state.shuffle = true;
        rt.player.playCollection(songs, 0, 'Shuffle Reorder');
        rt.state.shuffledOrder = [0, 1, 2, 3];
        rt.state.shufflePointer = 0;

        // Move upcoming index 2 (queue idx 3 -> 'r3') to upcoming index 0
        const ok = rt.ui.reorderQueueItem('auto', 2, 'auto', 0);
        assert.equal(ok, true);
        assert.deepEqual(rt.state.shuffledOrder, [0, 3, 1, 2]);
        assert.equal(rt.state.currentTrack.id, 'r0', 'Current track must not reset');
        assert.equal(rt.state.shufflePointer, 0);
        assert.equal(rt.player.getUpcomingTrack().id, 'r3');
        rt.player.next();
        assert.equal(rt.state.currentTrack.id, 'r3');
    });

    await t.test('Cross-section drag promotion (auto -> manual) and demotion (manual -> auto) work in sequential and shuffle modes', () => {
        const rt = loadRealQueueRuntime();
        const songs = [makeSong('x0'), makeSong('x1'), makeSong('x2'), makeSong('x3')];

        // Sequential: promote auto[1] ('x2') into manual[0]
        rt.player.playCollection(songs, 0, 'Cross Test');
        rt.state.userQueue = [makeSong('m0')];
        assert.equal(rt.ui.reorderQueueItem('auto', 1, 'manual', 0), true);
        assert.deepEqual(Array.from(rt.state.userQueue, s => s.id), ['x2', 'm0']);
        assert.deepEqual(Array.from(rt.state.queue, s => s.id), ['x0', 'x1', 'x3']);

        // Sequential: demote manual[1] ('m0') into auto[1]
        assert.equal(rt.ui.reorderQueueItem('manual', 1, 'auto', 1), true);
        assert.deepEqual(Array.from(rt.state.userQueue, s => s.id), ['x2']);
        assert.deepEqual(Array.from(rt.state.queue, s => s.id), ['x0', 'x1', 'm0', 'x3']);

        // Shuffle mode: promote auto[0] into manual[0] when origIdx < state.idx
        rt.state.shuffle = true;
        rt.player.playCollection([makeSong('y0'), makeSong('y1'), makeSong('y2'), makeSong('y3')], 2, 'Shuffle Cross');
        rt.state.shuffledOrder = [2, 0, 3, 1];
        rt.state.shufflePointer = 0;
        rt.state.userQueue = [];

        assert.equal(rt.ui.reorderQueueItem('auto', 0, 'manual', 0), true);
        assert.deepEqual(rt.state.userQueue.map(s => s.id), ['y0']);
        assert.equal(rt.state.queue[rt.state.idx].id, 'y2', 'state.idx must stay aligned with currently playing track');
        assert.equal(rt.state.queue[rt.state.shuffledOrder[0]].id, 'y2');

        // Shuffle mode: demote manual[0] ('y0') into auto[1]
        assert.equal(rt.ui.reorderQueueItem('manual', 0, 'auto', 1), true);
        assert.equal(rt.state.userQueue.length, 0);
        const upcomingIds = rt.state.shuffledOrder.slice(rt.state.shufflePointer + 1).map(i => rt.state.queue[i].id);
        assert.equal(upcomingIds[1], 'y0');
    });

    await t.test('Sidebar queue removes 10-track cap (shows up to 50) and exposes working Show more pagination', () => {
        const rt = loadRealQueueRuntime();

        // 40-track playlist -> 39 upcoming rows, no Show more
        const songs40 = Array.from({ length: 40 }, (_, i) => makeSong(`q40_${i}`, `Track ${i}`));
        rt.player.playCollection(songs40, 0, 'Forty Track List');
        const html40 = rt.document.getElementById('queue-list').innerHTML;
        const autoRowCount40 = (html40.match(/data-queue-section="auto"/g) || []).length;
        assert.equal(autoRowCount40, 39, '40-track playlist must show all 39 upcoming tracks, not capped at 10');
        assert.ok(!html40.includes('data-action="ui.showMoreQueue"'));

        // 75-track playlist -> 50 upcoming rows + Show more (24 remaining)
        const songs75 = Array.from({ length: 75 }, (_, i) => makeSong(`q75_${i}`, `Long Track ${i}`));
        rt.player.playCollection(songs75, 0, 'Mega Playlist');
        const html75 = rt.document.getElementById('queue-list').innerHTML;
        const autoRowCount75 = (html75.match(/data-queue-section="auto"/g) || []).length;
        assert.equal(autoRowCount75, 50, '75-track playlist must show 50 upcoming tracks initially');
        assert.ok(html75.includes('data-action="ui.showMoreQueue"'));
        assert.ok(html75.includes('Show more (24 remaining)'));

        // Expand via ui.showMoreQueue()
        rt.ui.showMoreQueue();
        const htmlExpanded = rt.document.getElementById('queue-list').innerHTML;
        const autoRowCountExpanded = (htmlExpanded.match(/data-queue-section="auto"/g) || []).length;
        assert.equal(autoRowCountExpanded, 74, 'Show more must reveal remaining tracks');
        assert.ok(!htmlExpanded.includes('data-action="ui.showMoreQueue"'));
    });

    await t.test('player.clearQueue clears only userQueue, preserves collection context, and disables clear button when userQueue is empty', () => {
        const rt = loadRealQueueRuntime();
        const songs = [makeSong('k0'), makeSong('k1'), makeSong('k2'), makeSong('k3')];
        rt.state.shuffle = true;
        rt.player.playCollection(songs, 1, 'Late Night Synth');
        const orderBefore = [...rt.state.shuffledOrder];

        // No userQueue -> clear button must be disabled even though Next from has 3 tracks
        assert.equal(rt.document.getElementById('btn-clear-queue').disabled, true);

        // Add user-queued tracks -> clear button becomes enabled
        rt.state.userQueue = [makeSong('u1'), makeSong('u2')];
        rt.ui.renderQueue();
        assert.equal(rt.document.getElementById('btn-clear-queue').disabled, false);

        // Clear queue -> only userQueue emptied; collection queue, idx, shuffledOrder, contextName preserved
        rt.player.clearQueue();
        assert.equal(rt.state.userQueue.length, 0);
        assert.equal(rt.state.queue.length, 4);
        assert.equal(rt.state.idx, 1);
        assert.deepEqual(Array.from(rt.state.shuffledOrder), orderBefore);
        assert.equal(rt.state.queueContextName, 'Late Night Synth');
        assert.equal(rt.document.getElementById('btn-clear-queue').disabled, true);
    });

    await t.test('Offline gating blocks un-downloaded track clicks without mutating queue state and persist remains backward-compatible', () => {
        const rt = loadRealQueueRuntime({ offline: true, downloadedIds: ['ok_1'] });
        const initialQueue = [makeSong('ok_1', 'Downloaded')];
        rt.state.queue = [...initialQueue];
        rt.state.idx = 0;
        rt.state.userQueue = [makeSong('blocked_u', 'Not Downloaded User')];

        const colResult = rt.player.playCollection([makeSong('blocked_c', 'Not Downloaded Col')], 0, 'Blocked Album');
        assert.equal(colResult, false);
        assert.equal(rt.state.queue.length, 1);
        assert.equal(rt.state.queue[0].id, 'ok_1');

        const queueResult = rt.player.playFromQueue('manual', 0);
        assert.equal(queueResult, false);
        assert.equal(rt.state.userQueue.length, 1, 'Blocked offline queue item must not be consumed');
        assert.ok(rt.toasts.some(t => t.type === 'warning'));

        // Persistence round-trip compatibility
        rt.setOffline(false);
        rt.player.playCollection([makeSong('s1'), makeSong('s2')], 0, 'Road Trip');
        const snap = rt.persist.snapshot();
        assert.equal(snap.schema, 2);
        assert.equal(snap.queue.length, 2);
        assert.equal(snap.q.length, 2);
        assert.equal(snap.idx, 0);
        assert.equal(snap.index, 0);
        assert.equal(snap.queueContextName, 'Road Trip');

        rt.state.queueContextName = '';
        rt.persist.apply(snap);
        assert.equal(rt.state.queueContextName, 'Road Trip');
        assert.equal(rt.state.queue.length, 2);
    });

    await t.test('WCAG 2.5.7: ui.moveQueueItem reorders within and across manual/auto sections, respects boundaries, and announces changes', () => {
        const rt = loadRealQueueRuntime();
        rt.state.queue = [makeSong('cur', 'Current'), makeSong('a0', 'Auto Zero'), makeSong('a1', 'Auto One')];
        rt.state.idx = 0;
        rt.state.userQueue = [makeSong('m0', 'Manual Zero'), makeSong('m1', 'Manual One')];
        rt.ui.renderQueue();

        // First manual row has Move Up disabled; last auto row has Move Down disabled
        const initialHtml = rt.document.getElementById('queue-list').innerHTML;
        assert.ok(initialHtml.includes('data-queue-move="up" data-action="ui.moveQueueItem" data-arg="manual" data-arg2="0" data-arg3="-1" data-stop="1" title="Move up" aria-label="Move Manual Zero up in queue" disabled'));
        assert.ok(initialHtml.includes('data-queue-move="down" data-action="ui.moveQueueItem" data-arg="auto" data-arg2="1" data-arg3="1" data-stop="1" title="Move down" aria-label="Move Auto One down in queue" disabled'));

        // Boundary no-ops return false
        assert.equal(rt.ui.moveQueueItem('manual', 0, -1), false);
        assert.equal(rt.ui.moveQueueItem('auto', 1, 1), false);

        // Move manual[1] up -> manual[0]
        assert.equal(rt.ui.moveQueueItem('manual', 1, -1), true);
        assert.deepEqual(rt.state.userQueue.map(s => s.id), ['m1', 'm0']);

        // Cross-section: Move manual[1] ('m0') down -> promotes/demotes to auto[0]
        assert.equal(rt.ui.moveQueueItem('manual', 1, 1), true);
        assert.deepEqual(rt.state.userQueue.map(s => s.id), ['m1']);
        assert.deepEqual(rt.state.queue.slice(1).map(s => s.id), ['m0', 'a0', 'a1']);

        // Cross-section: Move auto[0] ('m0') up -> promotes back to end of manual
        assert.equal(rt.ui.moveQueueItem('auto', 0, -1), true);
        assert.deepEqual(rt.state.userQueue.map(s => s.id), ['m1', 'm0']);
        assert.deepEqual(rt.state.queue.slice(1).map(s => s.id), ['a0', 'a1']);

        // Move auto[0] ('a0') down -> auto[1]
        assert.equal(rt.ui.moveQueueItem('auto', 0, 1), true);
        assert.deepEqual(rt.state.queue.slice(1).map(s => s.id), ['a1', 'a0']);

        // Live-region status element updates when present
        const statusEl = rt.document.getElementById('queue-reorder-status');
        if (statusEl) {
            assert.ok(statusEl.textContent.includes('Auto Zero'));
        }
    });

    await t.test('openGeneratedPlaylist binds Play Next / Add to Queue on fresh load and when switching from custom playlists', async () => {
        const rt = loadRealQueueRuntime();
        rt.state.userQueue = [makeSong('existing_1', 'Existing Track')];

        // Fresh generated playlist load
        const mixSongs = [makeSong('gen_1', 'Gen One'), makeSong('gen_2', 'Gen Two')];
        rt.ui.openGeneratedPlaylist('Daily Focus Mix', mixSongs);
        // Mutating caller array after opening must not affect queued tracks
        mixSongs.push(makeSong('gen_mutated', 'Mutated'));

        const playNextBtn = rt.document.getElementById('playlist-play-next');
        const addQueueBtn = rt.document.getElementById('playlist-add-queue');
        assert.equal(typeof playNextBtn.onclick, 'function', '#playlist-play-next.onclick must be bound on fresh generated playlist');
        assert.equal(typeof addQueueBtn.onclick, 'function', '#playlist-add-queue.onclick must be bound on fresh generated playlist');

        playNextBtn.onclick();
        assert.deepEqual(Array.from(rt.state.userQueue, (s) => s.id), ['gen_1', 'gen_2', 'existing_1']);
        assert.ok(rt.toasts.some((toast) => toast.msg.includes('2 tracks') && toast.msg.includes('Play Next')));

        addQueueBtn.onclick();
        assert.deepEqual(Array.from(rt.state.userQueue, (s) => s.id), ['gen_1', 'gen_2', 'existing_1', 'gen_1', 'gen_2']);
        assert.ok(rt.toasts.some((toast) => toast.msg.includes('2 tracks') && toast.msg.includes('queue')));

        // Switch from a custom playlist to a generated playlist -> must not keep stale custom playlist handlers
        rt.state.playlists['Custom Roadtrip'] = [makeSong('custom_1', 'Custom Song 1')];
        await rt.ui.openPlaylist('Custom Roadtrip');
        rt.state.userQueue = [];

        const nextMixSongs = [makeSong('mix_a', 'Mix A'), makeSong('mix_b', 'Mix B')];
        rt.ui.openGeneratedPlaylist('Evening Chill', nextMixSongs);

        playNextBtn.onclick();
        assert.deepEqual(Array.from(rt.state.userQueue, (s) => s.id), ['mix_a', 'mix_b'], 'Play Next must queue generated tracks, not stale custom playlist tracks');

        rt.state.userQueue = [makeSong('head_1', 'Head 1')];
        addQueueBtn.onclick();
        assert.deepEqual(Array.from(rt.state.userQueue, (s) => s.id), ['head_1', 'mix_a', 'mix_b'], 'Add to Queue must append generated tracks, not stale custom playlist tracks');
    });

    await t.test('openGeneratedPlaylist hides #playlist-btn-save-shared after shared playlist and resets unavailable state', () => {
        const rt = loadRealQueueRuntime();

        // 1. Open a shared collection -> #playlist-btn-save-shared becomes visible
        rt.ui._renderSharedCollectionView({
            name: 'Shared Synthwave',
            type: 'playlist',
            tracks: [makeSong('sh_1', 'Shared Track 1')]
        });
        const saveSharedBtn = rt.document.getElementById('playlist-btn-save-shared');
        assert.equal(saveSharedBtn.classList.contains('hidden'), false, 'Shared view should show #playlist-btn-save-shared');

        // Opening a generated playlist must hide #playlist-btn-save-shared
        rt.ui.openGeneratedPlaylist('AI Discovery Mix', [makeSong('ai_1', 'AI Track 1')]);
        assert.equal(saveSharedBtn.classList.contains('hidden'), true, 'Generated playlist must hide #playlist-btn-save-shared');

        // 2. Render unavailable playlist state -> opening generated playlist must restore content visibility
        rt.ui.renderPlaylistUnavailable('Link Unavailable', 'Revoked link');
        const unavailEl = rt.document.getElementById('playlist-unavailable-state');
        const contentEl = rt.document.getElementById('playlist-view-content');
        assert.equal(unavailEl.classList.contains('hidden'), false);
        assert.equal(contentEl.classList.contains('hidden'), true);

        rt.ui.openGeneratedPlaylist('Recovered Mix', [makeSong('rec_1', 'Recovered Track')]);
        assert.equal(unavailEl.classList.contains('hidden'), true, 'Generated playlist must hide #playlist-unavailable-state');
        assert.equal(contentEl.classList.contains('hidden'), false, 'Generated playlist must show #playlist-view-content');
    });

    await t.test('openGeneratedPlaylist guards empty and non-array songs without mutating userQueue', () => {
        const rt = loadRealQueueRuntime();
        rt.state.userQueue = [makeSong('keep_1', 'Keep Me')];
        const toastCountBefore = rt.toasts.length;

        rt.ui.openGeneratedPlaylist('Empty Mix', []);
        rt.document.getElementById('playlist-play-next').onclick();
        rt.document.getElementById('playlist-add-queue').onclick();
        assert.deepEqual(Array.from(rt.state.userQueue, (s) => s.id), ['keep_1']);
        assert.equal(rt.toasts.length, toastCountBefore);

        rt.ui.openGeneratedPlaylist('Null Mix', null);
        rt.document.getElementById('playlist-play-next').onclick();
        rt.document.getElementById('playlist-add-queue').onclick();
        assert.deepEqual(Array.from(rt.state.userQueue, (s) => s.id), ['keep_1']);
        assert.equal(rt.toasts.length, toastCountBefore);
    });
});

