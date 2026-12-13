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

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadQueueUiHarness(initialState = {}) {
    const uiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ui.js'), 'utf8');
    const focused = [];
    let primeCalls = 0;
    let saveCalls = 0;
    let storeSeq = 0;

    const state = {
        userQueue: initialState.userQueue ? [...initialState.userQueue] : [],
        queue: initialState.queue ? [...initialState.queue] : [],
        idx: initialState.idx ?? 0,
        shuffle: Boolean(initialState.shuffle),
        shuffledOrder: initialState.shuffledOrder ? [...initialState.shuffledOrder] : [],
        shufflePointer: initialState.shufflePointer ?? 0,
        fullscreenMode: false,
        currentTrack: null
    };

    function parseRenderedRows(html) {
        const rows = [];
        const chunks = html.split('<div class="queue-reorder-row').slice(1);
        for (const chunk of chunks) {
            const fullChunk = '<div class="queue-reorder-row' + chunk;
            const headerMatch = fullChunk.match(/data-queue-section="([^"]+)"[^>]*data-queue-index="(\d+)"/);
            if (!headerMatch) continue;
            const [, section, indexStr] = headerMatch;
            const body = fullChunk;
            const makeBtn = (selectorClass) => {
                const btnRegex = new RegExp(`<button[^>]*class="[^"]*${selectorClass}[^"]*"[^>]*>`, 'i');
                const btnMatch = body.match(btnRegex);
                if (!btnMatch) return null;
                const tag = btnMatch[0];
                const disabled = /\sdisabled(?:\s|>|=)/.test(tag);
                const ariaMatch = tag.match(/aria-label="([^"]*)"/);
                const btn = {
                    className: selectorClass,
                    disabled,
                    ariaLabel: ariaMatch ? ariaMatch[1] : '',
                    focus() {
                        focused.push({ section, index: Number(indexStr), selector: `.${selectorClass}` });
                    },
                    closest(sel) {
                        if (sel === `.${selectorClass}`) return btn;
                        if (sel === '.queue-reorder-row') return row;
                        return null;
                    }
                };
                return btn;
            };

            const row = {
                dataset: { queueSection: section, queueIndex: indexStr },
                buttons: {},
                querySelector(sel) {
                    const cls = sel.startsWith('.') ? sel.slice(1) : sel;
                    return this.buttons[cls] || null;
                }
            };
            row.buttons['queue-drag-handle'] = makeBtn('queue-drag-handle');
            row.buttons['queue-move-up'] = makeBtn('queue-move-up');
            row.buttons['queue-move-down'] = makeBtn('queue-move-down');
            rows.push(row);
        }
        return rows;
    }

    const listeners = new Map();
    let parsedRows = [];
    const queueListEl = {
        id: 'queue-list',
        _innerHTML: '',
        get innerHTML() { return this._innerHTML; },
        set innerHTML(val) {
            this._innerHTML = String(val || '');
            parsedRows = parseRenderedRows(this._innerHTML);
        },
        querySelector(selector) {
            const m = selector.match(/data-queue-section="([^"]+)"\]\[data-queue-index="(\d+)"/);
            if (m) {
                return parsedRows.find(r => r.dataset.queueSection === m[1] && r.dataset.queueIndex === m[2]) || null;
            }
            return null;
        },
        querySelectorAll(selector) {
            const m = selector.match(/data-queue-section="([^"]+)"/);
            if (m) return parsedRows.filter(r => r.dataset.queueSection === m[1]);
            return parsedRows;
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
            if (!listeners.has(type) || !fn) return;
            const list = listeners.get(type);
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        dispatchEvent(evt) {
            const list = listeners.get(evt.type) || [];
            for (const fn of list) fn(evt);
        }
    };

    const statusEl = { id: 'queue-reorder-status', textContent: '' };
    const clearBtn = { id: 'btn-clear-queue', disabled: false };

    const document = {
        getElementById(id) {
            if (id === 'queue-list') return queueListEl;
            if (id === 'queue-reorder-status') return statusEl;
            if (id === 'btn-clear-queue') return clearBtn;
            return null;
        }
    };

    const sandbox = {
        console,
        document,
        window: { addEventListener() {}, removeEventListener() {} },
        setTimeout,
        clearTimeout,
        state,
        FALLBACK_ART: 'fallback.png',
        songStore: {
            add(song) { return `s_${++storeSeq}_${song.id || 'x'}`; }
        },
        utils: {
            escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
            escapeJs: (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"),
            formatRelativeTime: () => 'just now'
        },
        updateMarquees: () => {},
        primeNextTrack: () => { primeCalls++; },
        generateShuffledQueue: () => {
            state.shuffledOrder = state.queue.map((_, i) => i);
            state.shufflePointer = 0;
        },
        persist: {
            save: () => { saveCalls++; }
        },
        player: { isLiked: () => false },
        offlineStore: { isDownloaded: () => false }
    };

    const ui = vm.runInNewContext(`${uiSource}\n;ui;`, sandbox);
    ui.adjustQueueMaxHeight = () => {};
    ui.updateAlbumCarouselPeeks = () => {};
    ui.isOfflineUnavailable = () => false;

    return {
        ui,
        state,
        queueListEl,
        statusEl,
        focused,
        getRows: () => parsedRows,
        getCounts: () => ({ primeCalls, saveCalls })
    };
}

test('Queue Reordering: Move Buttons & Keyboard Accessibility', async (t) => {
    await t.test('moveQueueItem reorders manual queue up and down, restores focus, and announces status', () => {
        const harness = loadQueueUiHarness({
            userQueue: [
                { id: 'm1', name: 'Alpha', artist: 'Artist A' },
                { id: 'm2', name: 'Beta', artist: 'Artist B' },
                { id: 'm3', name: 'Gamma', artist: 'Artist C' }
            ]
        });
        harness.ui.renderQueue();

        // Move middle track (Beta) down to index 2 (bottom edge -> .queue-move-down becomes disabled)
        const movedDown = harness.ui.moveQueueItem('manual', 1, 1, '.queue-move-down');
        assert.equal(movedDown, true);
        assert.deepEqual(harness.state.userQueue.map(s => s.id), ['m1', 'm3', 'm2']);
        assert.equal(harness.statusEl.textContent, 'Moved Beta to position 3 of 3');
        // Because .queue-move-down is disabled at the last index, focus falls back to .queue-move-up
        assert.deepEqual(harness.focused.at(-1), { section: 'manual', index: 2, selector: '.queue-move-up' });

        // Move Beta back up to index 1 (middle -> .queue-move-up remains enabled)
        const movedUp = harness.ui.moveQueueItem('manual', 2, -1, '.queue-move-up');
        assert.equal(movedUp, true);
        assert.deepEqual(harness.state.userQueue.map(s => s.id), ['m1', 'm2', 'm3']);
        assert.deepEqual(harness.focused.at(-1), { section: 'manual', index: 1, selector: '.queue-move-up' });
        assert.equal(harness.statusEl.textContent, 'Moved Beta to position 2 of 3');
        assert.equal(harness.getCounts().primeCalls, 2);
        assert.equal(harness.getCounts().saveCalls, 2);
    });

    await t.test('moveQueueItem edge focus fallback when moving to top boundary (index 0)', () => {
        const harness = loadQueueUiHarness({
            userQueue: [
                { id: 'm1', name: 'First', artist: 'A' },
                { id: 'm2', name: 'Second', artist: 'B' }
            ]
        });
        harness.ui.renderQueue();

        const moved = harness.ui.moveQueueItem('manual', 1, -1, '.queue-move-up');
        assert.equal(moved, true);
        assert.deepEqual(harness.state.userQueue.map(s => s.id), ['m2', 'm1']);
        // At index 0, .queue-move-up is disabled so focus falls back to .queue-move-down
        assert.deepEqual(harness.focused.at(-1), { section: 'manual', index: 0, selector: '.queue-move-down' });
    });

    await t.test('moveQueueItem respects boundary guards for manual and auto sections', () => {
        const harness = loadQueueUiHarness({
            userQueue: [
                { id: 'm1', name: 'Only Manual', artist: 'A' }
            ],
            queue: [
                { id: 'now', name: 'Now Playing', artist: 'N' },
                { id: 'a1', name: 'Auto 1', artist: 'A1' },
                { id: 'a2', name: 'Auto 2', artist: 'A2' }
            ],
            idx: 0,
            shuffle: false
        });
        harness.ui.renderQueue();

        assert.equal(harness.ui.moveQueueItem('manual', 0, -1, '.queue-move-up'), false);
        assert.equal(harness.ui.moveQueueItem('manual', 0, 1, '.queue-move-down'), false);
        assert.equal(harness.ui.moveQueueItem('auto', 0, -1, '.queue-move-up'), false);
        assert.equal(harness.ui.moveQueueItem('auto', 1, 1, '.queue-move-down'), false);
        assert.equal(harness.ui.moveQueueItem('unknown', 0, 1), false);
        assert.equal(harness.getCounts().saveCalls, 0);

        // Valid auto move
        assert.equal(harness.ui.moveQueueItem('auto', 1, -1, '.queue-move-up'), true);
        assert.deepEqual(harness.state.queue.map(s => s.id), ['now', 'a2', 'a1']);
        assert.equal(harness.statusEl.textContent, 'Moved Auto 2 to position 1 of 2');
    });

    await t.test('moveQueueItem blocks auto reordering when shuffle is enabled and disables auto move buttons', () => {
        const harness = loadQueueUiHarness({
            userQueue: [
                { id: 'm1', name: 'Manual 1', artist: 'M1' },
                { id: 'm2', name: 'Manual 2', artist: 'M2' }
            ],
            queue: [
                { id: 'now', name: 'Now Playing', artist: 'N' },
                { id: 'a1', name: 'Auto 1', artist: 'A1' },
                { id: 'a2', name: 'Auto 2', artist: 'A2' }
            ],
            idx: 0,
            shuffle: true,
            shuffledOrder: [0, 1, 2],
            shufflePointer: 0
        });
        harness.ui.renderQueue();

        const autoRows = harness.getRows().filter(r => r.dataset.queueSection === 'auto');
        assert.equal(autoRows.length, 2);
        for (const row of autoRows) {
            assert.equal(row.querySelector('.queue-move-up').disabled, true);
            assert.equal(row.querySelector('.queue-move-down').disabled, true);
        }

        assert.equal(harness.ui.moveQueueItem('auto', 0, 1, '.queue-move-down'), false);
        assert.deepEqual(harness.state.queue.map(s => s.id), ['now', 'a1', 'a2']);

        // Manual queue still reorders normally while shuffle is active
        assert.equal(harness.ui.moveQueueItem('manual', 0, 1, '.queue-move-down'), true);
        assert.deepEqual(harness.state.userQueue.map(s => s.id), ['m2', 'm1']);
    });

    await t.test('delegated keydown ArrowUp/ArrowDown on .queue-drag-handle reorders and keeps focus on handle', () => {
        const harness = loadQueueUiHarness({
            userQueue: [
                { id: 'm1', name: 'Track One', artist: 'A' },
                { id: 'm2', name: 'Track Two', artist: 'B' },
                { id: 'm3', name: 'Track Three', artist: 'C' }
            ]
        });
        harness.ui.renderQueue();

        const row0 = harness.getRows()[0];
        const handle0 = row0.querySelector('.queue-drag-handle');
        let prevented = false;
        let stopped = false;

        harness.queueListEl.dispatchEvent({
            type: 'keydown',
            key: 'ArrowDown',
            target: handle0,
            preventDefault() { prevented = true; },
            stopPropagation() { stopped = true; }
        });

        assert.equal(prevented, true);
        assert.equal(stopped, true);
        assert.deepEqual(harness.state.userQueue.map(s => s.id), ['m2', 'm1', 'm3']);
        assert.deepEqual(harness.focused.at(-1), { section: 'manual', index: 1, selector: '.queue-drag-handle' });
        assert.equal(harness.statusEl.textContent, 'Moved Track One to position 2 of 3');
    });

    await t.test('createPlayerListPill renders Move Up and Move Down buttons when reorder metadata is provided', () => {
        const harness = loadQueueUiHarness();
        const html = harness.ui.createPlayerListPill(
            { id: 'p1', name: 'Test Song', artist: 'Test Artist', img: 'x.jpg' },
            null,
            'queue',
            { section: 'manual', index: 0, length: 2 }
        );
        assert.ok(html.includes('queue-move-up'));
        assert.ok(html.includes('queue-move-down'));
        assert.ok(html.includes('aria-label="Move Test Song up"'));
        assert.ok(html.includes('aria-label="Move Test Song down"'));
        assert.ok(/queue-move-up[^>]*disabled/.test(html));
        assert.ok(!/queue-move-down[^>]*disabled/.test(html));
    });
});

// --- REAL src/js/player.js LIKED SONGS HYDRATION TESTS ---

function loadRealPlayer({
    likedIds = [],
    libraryIds = [],
    playHistory = [],
    queue = [],
    userQueue = [],
    currentTrack = null,
    playlists = {},
    songStoreEntries = [],
    getSong = async () => null,
    localStorageImpl = null
} = {}) {
    const playerSrc = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');

    const storageMap = new Map();
    const localStorage = localStorageImpl || {
        getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
        setItem: (k, v) => { storageMap.set(String(k), String(v)); },
        removeItem: (k) => { storageMap.delete(String(k)); }
    };

    const songsMap = new Map();
    for (const s of songStoreEntries) {
        songsMap.set(String(s.id ?? s.saavn_id), s);
    }
    const songStore = {
        songs: songsMap,
        get: (id) => songsMap.get(String(id)),
        getByTrackId: (id) => songsMap.get(String(id)),
        add: (song) => {
            const key = String(song.id ?? song.saavn_id);
            songsMap.set(key, song);
            return key;
        }
    };

    const state = {
        likedIds: [...likedIds],
        libraryIds: [...libraryIds],
        playHistory: [...playHistory],
        queue: [...queue],
        userQueue: [...userQueue],
        currentTrack,
        playlists: { ...playlists },
        idx: -1,
        playing: false,
        shuffle: false,
        repeat: 0
    };

    const toasts = [];
    let renderQueueCalls = 0;
    let persistSaveCalls = 0;

    const ui = {
        renderQueue: () => { renderQueueCalls++; },
        showToast: (msg, type) => { toasts.push({ msg, type }); },
        setPlayerLoading: () => {},
        updatePlayBtn: () => {},
        updateMetadata: () => {},
        renderPlaylists: () => {},
        renderLibraryLists: () => {}
    };

    const persist = {
        save: () => { persistSaveCalls++; }
    };

    const createAudioMock = () => ({
        crossOrigin: '',
        preload: '',
        src: '',
        paused: true,
        currentTime: 0,
        duration: 0,
        setAttribute: () => {},
        addEventListener: () => {},
        load: () => {},
        play: async () => {},
        pause: () => {}
    });

    const audioEl = createAudioMock();
    const windowObj = {
        addEventListener: () => {},
        ui
    };
    const documentObj = {
        getElementById: (id) => (id === 'audio-el' ? audioEl : null),
        addEventListener: () => {}
    };

    const ctx = {
        window: windowObj,
        document: documentObj,
        navigator: { userAgent: 'node-test', platform: 'Linux', maxTouchPoints: 0, onLine: true },
        Audio: function MockAudio() { return createAudioMock(); },
        localStorage,
        state,
        songStore,
        jiosaavnAPI: { getSong },
        ui,
        persist,
        recommendationEvents: { record: () => {} },
        cloudLibrary: { setLiked: () => {}, setLibrary: () => {}, flushPlaybackState: () => {} },
        console,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        Promise,
        Map,
        Set,
        Array,
        Object,
        JSON,
        Number,
        String,
        Boolean,
        Math
    };
    ctx.globalThis = ctx;

    vm.createContext(ctx);
    vm.runInContext(playerSrc, ctx);

    return {
        player: ctx.window.player,
        state,
        toasts,
        localStorage,
        storageMap,
        getRenderQueueCalls: () => renderQueueCalls,
        getPersistSaveCalls: () => persistSaveCalls
    };
}

test('Liked Songs hydration: caches, bounded concurrency, ordering, persistence, and edge cases', async (t) => {

    await t.test('resolves string IDs from all local cache sources without network calls and persists likedIds', async () => {
        const networkCalls = [];
        const sStore = { id: 'id-store', name: 'From Store', url: 'https://cdn.example/store.mp3' };
        const sCurrent = { id: 'id-current', name: 'From Current', url: 'https://cdn.example/current.mp3' };
        const sQueue = { id: 'id-queue', name: 'From Queue', url: 'https://cdn.example/queue.mp3' };
        const sUserQueue = { id: 'id-userq', name: 'From UserQueue', url: 'https://cdn.example/userq.mp3' };
        const sHistory = { id: 'id-history', name: 'From History', url: 'https://cdn.example/history.mp3' };
        const sLibrary = { id: 'id-library', name: 'From Library', url: 'https://cdn.example/library.mp3' };
        const sDirect = { id: 'id-direct', name: 'Already Object', url: 'https://cdn.example/direct.mp3' };

        const env = loadRealPlayer({
            likedIds: ['id-store', 'id-current', 'id-queue', 'id-userq', 'id-history', 'id-library', sDirect],
            songStoreEntries: [sStore],
            currentTrack: sCurrent,
            queue: [sQueue],
            userQueue: [sUserQueue],
            playHistory: [sHistory],
            libraryIds: ['bare-library-string', sLibrary],
            getSong: async (id) => {
                networkCalls.push(id);
                return { id, name: `Network ${id}` };
            }
        });

        await env.player.addPlaylistNext('Liked Songs');

        assert.deepEqual(networkCalls, [], 'should not call jiosaavnAPI.getSong when all tracks exist in local caches');
        assert.deepEqual(
            env.state.userQueue.slice(0, 7).map((s) => s.id),
            ['id-store', 'id-current', 'id-queue', 'id-userq', 'id-history', 'id-library', 'id-direct']
        );
        assert.equal(env.state.userQueue[7].id, 'id-userq', 'existing userQueue track stays after unshifted tracks');
        assert.equal(env.state.likedIds.every((item) => typeof item === 'object' && item !== null), true);

        const persisted = JSON.parse(env.localStorage.getItem('likedIds'));
        assert.deepEqual(
            persisted.map((s) => s.id),
            ['id-store', 'id-current', 'id-queue', 'id-userq', 'id-history', 'id-library', 'id-direct']
        );
        assert.equal(env.toasts[0].msg, 'Added 7 tracks to play next');
        assert.equal(env.getRenderQueueCalls(), 1);
        assert.equal(env.getPersistSaveCalls(), 1);
    });

    await t.test('hydrates uncached string IDs with bounded concurrency of 6 and preserves original order', async () => {
        const total = 15;
        const ids = Array.from({ length: total }, (_, i) => `song-${i}`);
        let inFlight = 0;
        let maxInFlight = 0;

        const env = loadRealPlayer({
            likedIds: ids,
            userQueue: [{ id: 'existing-head', name: 'Existing' }],
            getSong: async (id) => {
                inFlight++;
                if (inFlight > maxInFlight) maxInFlight = inFlight;
                const idx = Number(id.split('-')[1]);
                // Reverse-staggered latency so later items resolve before earlier ones
                const delayMs = 25 - (idx % 6) * 3;
                await new Promise((r) => setTimeout(r, delayMs));
                inFlight--;
                return { id, name: `Track ${idx}` };
            }
        });

        await env.player.addPlaylistToQueue('Liked Songs');

        assert.equal(maxInFlight, 6, `expected max concurrency to be 6, got ${maxInFlight}`);
        assert.equal(env.state.userQueue[0].id, 'existing-head');
        assert.deepEqual(
            env.state.userQueue.slice(1).map((s) => s.id),
            ids,
            'queued tracks must preserve original likedIds order despite out-of-order network responses'
        );
        assert.deepEqual(
            env.state.likedIds.map((s) => s.id),
            ids,
            'state.likedIds must be hydrated in place in original order'
        );
        const persisted = JSON.parse(env.localStorage.getItem('likedIds'));
        assert.deepEqual(persisted.map((s) => s.id), ids);
        assert.equal(env.toasts[0].msg, 'Added 15 tracks to queue');
    });

    await t.test('handles partial getSong failures (null and rejections) without aborting or overwriting failed string IDs', async () => {
        const cachedTrack = { id: 'cached-1', name: 'Cached 1' };
        const env = loadRealPlayer({
            likedIds: ['ok-1', 'returns-null', 'cached-1', 'rejects-err', 'ok-2'],
            songStoreEntries: [cachedTrack],
            getSong: async (id) => {
                await new Promise((r) => setTimeout(r, 5));
                if (id === 'returns-null') return null;
                if (id === 'rejects-err') throw new Error('Network timeout');
                return { id, name: `Fetched ${id}` };
            }
        });

        await env.player.addPlaylistToQueue('Liked Songs');

        assert.deepEqual(
            env.state.userQueue.map((s) => s.id),
            ['ok-1', 'cached-1', 'ok-2']
        );
        assert.equal(env.state.likedIds[0].id, 'ok-1');
        assert.equal(env.state.likedIds[1], 'returns-null', 'null result leaves bare string ID unchanged');
        assert.equal(env.state.likedIds[2].id, 'cached-1');
        assert.equal(env.state.likedIds[3], 'rejects-err', 'rejected call leaves bare string ID unchanged');
        assert.equal(env.state.likedIds[4].id, 'ok-2');

        const persisted = JSON.parse(env.localStorage.getItem('likedIds'));
        assert.equal(persisted[0].id, 'ok-1');
        assert.equal(persisted[1], 'returns-null');
        assert.equal(persisted[3], 'rejects-err');
        assert.equal(env.toasts[0].msg, 'Added 3 tracks to queue');
    });

    await t.test('guards against mid-flight state.likedIds edits so shifted slots are not corrupted', async () => {
        let env;
        env = loadRealPlayer({
            likedIds: ['s-0', 's-1', 's-2'],
            getSong: async (id) => {
                await new Promise((r) => setTimeout(r, 10));
                if (id === 's-0') {
                    // Simulate user unliking s-0 mid-flight, shifting indices
                    env.state.likedIds.splice(0, 1);
                }
                return { id, name: `Track ${id}` };
            }
        });

        await env.player.addPlaylistNext('Liked Songs');

        // After splice(0, 1), state.likedIds became ['s-1', 's-2'].
        // s-0's writeback checks state.likedIds[0] === 's-0' (false, it's 's-1') -> must NOT overwrite index 0 with s-0!
        assert.equal(env.state.likedIds.length, 2);
        assert.equal(env.state.likedIds[0], 's-1');
        assert.equal(env.state.likedIds[1], 's-2');
    });

    await t.test('completes queueing even when localStorage.setItem throws QuotaExceededError', async () => {
        const throwingStorage = {
            getItem: () => null,
            setItem: () => { throw new Error('QuotaExceededError'); },
            removeItem: () => {}
        };

        const env = loadRealPlayer({
            likedIds: ['s-a', 's-b'],
            localStorageImpl: throwingStorage,
            getSong: async (id) => ({ id, name: `Track ${id}` })
        });

        await env.player.addPlaylistNext('Liked Songs');

        assert.deepEqual(env.state.userQueue.map((s) => s.id), ['s-a', 's-b']);
        assert.equal(env.toasts[0].msg, 'Added 2 tracks to play next');
    });

    await t.test('keeps regular playlist queueing and empty Liked Songs behavior unchanged', async () => {
        const env = loadRealPlayer({
            likedIds: [],
            playlists: {
                'Favorites': [{ id: 'p-1', name: 'P1' }, { id: 'p-2', name: 'P2' }]
            }
        });

        await env.player.addPlaylistNext('Liked Songs');
        assert.equal(env.state.userQueue.length, 0);
        assert.equal(env.toasts[0].msg, 'No tracks in playlist to add');
        assert.equal(env.toasts[0].type, 'error');

        await env.player.addPlaylistToQueue('Favorites');
        assert.deepEqual(env.state.userQueue.map((s) => s.id), ['p-1', 'p-2']);
        assert.equal(env.toasts[1].msg, 'Added 2 tracks to queue');
    });

});

