const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { createTestEnvironment } = require('./testHarness');

const STATE_JS = fs.readFileSync(path.join(__dirname, '../src/js/state.js'), 'utf8');
const DVERSE_JS = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
const SEARCH_JS = fs.readFileSync(path.join(__dirname, '../src/js/search.js'), 'utf8');
const AI_HUB_JS = fs.readFileSync(path.join(__dirname, '../src/js/ai-hub.js'), 'utf8');

function createStateSandbox(existingStorage = null, options = {}) {
    const env = createTestEnvironment();
    if (existingStorage) {
        env.localStorage = existingStorage;
        env.window.localStorage = existingStorage;
    }

    const listeners = new Map();
    const windowObj = env.window;
    windowObj.window = windowObj;
    windowObj.self = windowObj;
    windowObj.globalThis = windowObj;
    windowObj.document = env.document;
    windowObj.localStorage = env.localStorage;
    windowObj.sessionStorage = env.sessionStorage;
    windowObj.crypto = crypto.webcrypto || {
        randomUUID: () => crypto.randomUUID()
    };
    windowObj.navigator = {
        onLine: options.onLine !== undefined ? options.onLine : true,
        userAgent: 'TestBrowser'
    };
    windowObj.location = {
        origin: 'https://tunes.d-verse.in',
        pathname: '/',
        search: '',
        hash: '',
        protocol: 'https:',
        hostname: 'tunes.d-verse.in'
    };
    windowObj.CustomEvent = class CustomEvent {
        constructor(type, init = {}) {
            this.type = type;
            this.detail = init.detail || null;
        }
    };
    windowObj.addEventListener = (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
    };
    windowObj.removeEventListener = (type, fn) => {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
    };
    windowObj.dispatchEvent = (event) => {
        const type = typeof event === 'string' ? event : event.type;
        const list = listeners.get(type) || [];
        for (const fn of list.slice()) {
            fn(event);
        }
        return true;
    };
    windowObj.setTimeout = setTimeout;
    windowObj.clearTimeout = clearTimeout;
    windowObj.console = console;
    windowObj.FALLBACK_ART = 'DTunes.svg';
    windowObj.sanitizeImageUrl = (u, fallback = 'DTunes.svg') => (typeof u === 'string' && u.trim() ? u.trim() : fallback);
    windowObj.audio = env.audio;
    windowObj.utils = {
        escapeHtml: (s) => String(s || ''),
        escapeJs: (s) => String(s || ''),
        formatTime: (s) => String(s || 0),
        parseSong: (s) => s,
        deduplicateSongs: (list) => list || []
    };
    windowObj.updateMarquees = () => {};
    windowObj.ui = {
        updateProfileUI: () => {},
        renderPlaylists: () => {},
        renderLibraryLists: () => {},
        renderHistory: () => {},
        renderQueue: () => {},
        updatePlayBtn: () => {},
        setPlayerLoading: () => {},
        switchView: () => {},
        showToast: () => {},
        getCurrentView: () => 'home',
        avatarFallback: () => 'DTunes.svg',
        isOfflineUnavailable: () => false,
        createDiscoverCard: () => '',
        createCard: () => ''
    };
    windowObj.homeView = {
        renderRecentlyPlayed: () => {},
        generateQuickPicks: () => {},
        loadGeneratedPlaylist: () => {},
        renderDiscoverSection: () => {}
    };
    windowObj.songStore = {
        clear: () => {},
        register: () => 's1',
        get: () => null
    };
    windowObj.document.getElementById('dverse-account-status');
    windowObj.document.getElementById('dverse-settings-status');

    if (options.dverse) {
        windowObj.dverse = options.dverse;
    }

    vm.runInNewContext(STATE_JS, windowObj);

    if (options.loadSearch) {
        vm.runInNewContext(SEARCH_JS, windowObj);
    }

    return { env, window: windowObj, listeners };
}

function createInMemoryCloud(initial = {}) {
    const uid = initial.uid || 'user-offline-1';
    const session = {
        user: { id: uid, email: 'offline@d-verse.in', user_metadata: { full_name: 'Offline Tester' } },
        access_token: 'tok',
        refresh_token: 'ref'
    };
    const db = {
        likes: new Map((initial.likes || []).map((s) => [String(s.id), { ...s }])),
        library: new Map((initial.library || []).map((s) => [String(s.id), { ...s }])),
        playlists: new Map((initial.playlists || []).map((p) => [p.name, { ...p, songs: [...(p.songs || [])] }])),
        history: [...(initial.history || [])],
        searches: [...(initial.searches || [])],
        playbackState: initial.playbackState || null
    };
    const calls = [];
    let authListenerCount = 0;
    let failWrites = false;
    let failPredicate = null;

    const maybeFail = (op, meta) => {
        if (failWrites) throw new Error(`Network offline during ${op}`);
        if (failPredicate && failPredicate(op, meta)) {
            throw new Error(`Simulated write failure for ${op}`);
        }
    };

    const dverse = {
        isConfigured: true,
        getSession: async () => session,
        onAuthStateChange: (_cb) => {
            authListenerCount += 1;
            return { unsubscribe() {} };
        },
        signOut: async () => {},
        subscribeToCloud: () => ({ unsubscribe() {} }),
        recordSearch: async (songOrQuery) => {
            calls.push({ op: 'recordSearch', songOrQuery });
            maybeFail('recordSearch', songOrQuery);
            const isObj = typeof songOrQuery === 'object';
            const query = isObj ? (songOrQuery.query || songOrQuery.name || songOrQuery.title || '') : String(songOrQuery);
            const trackId = isObj ? String(songOrQuery.id || songOrQuery.track_id || '') : null;
            db.searches = db.searches.filter((s) => !(trackId && s.track_id === trackId));
            db.searches.unshift({
                id: String(Date.now() + Math.floor(Math.random() * 1000)),
                query,
                track_id: trackId,
                searched_at: new Date().toISOString(),
                song: isObj ? { ...songOrQuery } : null
            });
        },
        listRecentSearches: async () => {
            calls.push({ op: 'listRecentSearches' });
            return db.searches.map((s) => ({ ...s }));
        },
        deleteRecentSearch: async (id) => {
            calls.push({ op: 'deleteRecentSearch', id });
            maybeFail('deleteRecentSearch', id);
            db.searches = db.searches.filter((s) => String(s.id) !== String(id) && String(s.track_id) !== String(id));
        },
        clearRecentSearches: async () => {
            calls.push({ op: 'clearRecentSearches' });
            maybeFail('clearRecentSearches');
            db.searches = [];
        },
        dtunes: {
            setLiked: async (song, liked) => {
                calls.push({ op: 'setLiked', id: song?.id, liked });
                maybeFail('setLiked', { song, liked });
                if (liked) db.likes.set(String(song.id), { ...song });
                else db.likes.delete(String(song.id));
            },
            listLikes: async () => {
                calls.push({ op: 'listLikes' });
                return Array.from(db.likes.values());
            },
            setLibrary: async (song, inLibrary) => {
                calls.push({ op: 'setLibrary', id: song?.id, inLibrary });
                maybeFail('setLibrary', { song, inLibrary });
                if (inLibrary) db.library.set(String(song.id), { ...song });
                else db.library.delete(String(song.id));
            },
            listLibrary: async () => {
                calls.push({ op: 'listLibrary' });
                return Array.from(db.library.values());
            },
            savePlaylist: async (name, songs = [], style = null) => {
                calls.push({ op: 'savePlaylist', name, songs: [...songs], style });
                maybeFail('savePlaylist', { name, songs });
                db.playlists.set(name, { id: `pl-${name}`, name, songs: [...songs], style });
            },
            deletePlaylist: async (name) => {
                calls.push({ op: 'deletePlaylist', name });
                maybeFail('deletePlaylist', { name });
                db.playlists.delete(name);
            },
            listPlaylists: async () => {
                calls.push({ op: 'listPlaylists' });
                return Array.from(db.playlists.values()).map((p) => ({ ...p, songs: [...p.songs] }));
            },
            recordPlay: async (song, context = {}) => {
                calls.push({ op: 'recordPlay', id: song?.id, context: { ...context } });
                maybeFail('recordPlay', { song, context });
                const exists = context.client_event_id && db.history.some((h) => h.client_event_id === context.client_event_id);
                if (!exists) {
                    db.history.unshift({
                        ...song,
                        played_at: context.ended_at || new Date().toISOString(),
                        duration_ms: context.duration_ms ?? null,
                        started_at: context.started_at ?? null,
                        ended_at: context.ended_at ?? null,
                        client_event_id: context.client_event_id
                    });
                }
            },
            listHistory: async () => {
                calls.push({ op: 'listHistory' });
                return db.history.map((h) => ({ ...h }));
            },
            getPlaybackState: async () => db.playbackState,
            savePlaybackState: async (ps) => { db.playbackState = ps; },
            fetchProfile: async () => ({ id: uid, display_name: 'Offline Tester', avatar_url: '' }),
            updateProfile: async (patch) => ({ id: uid, ...patch })
        }
    };

    return {
        uid,
        session,
        db,
        calls,
        dverse,
        getAuthListenerCount: () => authListenerCount,
        setFailWrites: (v) => { failWrites = v; },
        setFailPredicate: (fn) => { failPredicate = fn; }
    };
}

test('Persistent offline mutation outbox & reconnect flush suite', async (t) => {

    await t.test('1. dverseClient write methods throw on Supabase errors and network exceptions', async () => {
        const env = createTestEnvironment();
        const win = env.window;
        win.window = win;
        win.self = win;
        win.globalThis = win;
        win.document = env.document;
        win.localStorage = env.localStorage;
        win.sessionStorage = env.sessionStorage;
        win.navigator = { userAgent: 'Test', onLine: true };
        win.location = { origin: 'https://tunes.d-verse.in', pathname: '/', search: '', hash: '', protocol: 'https:', hostname: 'tunes.d-verse.in' };
        win.URLSearchParams = URLSearchParams;
        win.CustomEvent = class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
        win.dispatchEvent = () => true;
        win.addEventListener = () => {};
        win.setTimeout = setTimeout;
        win.clearTimeout = clearTimeout;
        win.console = console;

        const dbError = new Error('Supabase write failed');
        const makeFailingChain = () => ({
            upsert: async () => ({ error: dbError }),
            insert: async () => ({ error: dbError }),
            delete: () => ({
                eq: () => ({
                    eq: async () => ({ error: dbError }),
                    then: (resolve) => resolve({ error: dbError })
                })
            }),
            select: () => ({
                eq: () => ({
                    eq: () => ({
                        limit: async () => ({ data: null, error: dbError })
                    })
                })
            })
        });

        win.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: { user: { id: 'u1', email: 'u1@test.com' } } }, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                },
                from: () => makeFailingChain()
            })
        };

        vm.runInNewContext(DVERSE_JS, win);
        const dtunes = win.dverse.dtunes;

        await assert.rejects(() => dtunes.recordPlay({ id: 's1', title: 'Song 1' }, { duration_ms: 45000 }), /Supabase write failed/);
        await assert.rejects(() => dtunes.setLiked({ id: 's1', title: 'Song 1' }, true), /Supabase write failed/);
        await assert.rejects(() => dtunes.setLibrary({ id: 's1', title: 'Song 1' }, true), /Supabase write failed/);
        await assert.rejects(() => win.dverse.recordSearch({ id: 's1', title: 'Song 1' }), /Supabase write failed/);
        await assert.rejects(() => win.dverse.deleteRecentSearch('s1'), /Supabase write failed/);
        await assert.rejects(() => win.dverse.clearRecentSearches(), /Supabase write failed/);
        await assert.rejects(() => dtunes.savePlaylist('Roadtrip', [{ id: 's1' }]), /Supabase write failed/);
        await assert.rejects(() => dtunes.deletePlaylist('Roadtrip'), /Supabase write failed/);
    });

    await t.test('2. Offline edits + 45s repeat play persist in outbox across reload and flush cleanly on reconnect', async () => {
        const song1 = { id: 's1', name: 'Track One', title: 'Track One', artist: 'Artist A', img: 'DTunes.svg' };
        const song2 = { id: 's2', name: 'Track Two', title: 'Track Two', artist: 'Artist B', img: 'DTunes.svg' };
        const song3 = { id: 's3', name: 'Track Three', title: 'Track Three', artist: 'Artist C', img: 'DTunes.svg' };

        const cloud = createInMemoryCloud({
            likes: [song1, song2],
            library: [song1, song2],
            playlists: [
                { name: 'Delete Me', songs: [song1] },
                { name: 'Edit Me', songs: [song1, song2] }
            ],
            history: [{ ...song1, played_at: '2026-12-01T00:00:00.000Z', client_event_id: '00000000-0000-4000-8000-000000000001' }],
            searches: [
                { id: '9001', query: 'Track One', track_id: 's1', searched_at: '2026-12-01T00:00:00.000Z', song: song1 }
            ]
        });

        // Boot session 1 online and hydrate
        const boot1 = createStateSandbox(null, { dverse: cloud.dverse, onLine: true, loadSearch: true });
        await boot1.window.cloudLibrary.init();
        assert.equal(boot1.window.state.likedIds.length, 2);
        assert.equal(boot1.window.state.libraryIds.length, 2);
        assert.ok(boot1.window.state.playlists['Delete Me']);
        assert.equal(boot1.window.state.searchHistory.length, 1);

        // Go offline
        boot1.window.navigator.onLine = false;
        cloud.setFailWrites(true);

        // 1) Offline unlike song1
        boot1.window.state.likedIds = boot1.window.state.likedIds.filter((s) => s.id !== 's1');
        boot1.window.localStorage.setItem('likedIds', JSON.stringify(boot1.window.state.likedIds));
        boot1.window.cloudLibrary.setLiked(song1, false);

        // 2) Offline library removal of song2
        boot1.window.state.libraryIds = boot1.window.state.libraryIds.filter((s) => s.id !== 's2');
        boot1.window.localStorage.setItem('libraryIds', JSON.stringify(boot1.window.state.libraryIds));
        boot1.window.cloudLibrary.setLibrary(song2, false);

        // 3) Offline playlist deletion ('Delete Me')
        delete boot1.window.state.playlists['Delete Me'];
        boot1.window.localStorage.setItem('playlists', JSON.stringify(boot1.window.state.playlists));
        boot1.window.cloudLibrary.deletePlaylist('Delete Me');

        // 4) Offline playlist edit ('Edit Me': remove song2, add song3)
        boot1.window.state.playlists['Edit Me'] = [song1, song3];
        boot1.window.localStorage.setItem('playlists', JSON.stringify(boot1.window.state.playlists));
        boot1.window.cloudLibrary.savePlaylist('Edit Me');

        // 5) Offline search addition (song3) and search deletion (song1)
        boot1.window.searchManager.addToRecentSearches(song3);
        boot1.window.searchManager.removeFromSearchHistory('s1');

        // 6) Offline 45-second repeat play session of song1 (already in remote history!)
        boot1.window.listeningSession.start(song1);
        boot1.window.listeningSession.isPlaying = false;
        boot1.window.listeningSession.accumulatedMs = 45000;
        const expectedEventId = boot1.window.listeningSession.eventId;
        assert.ok(expectedEventId, 'listeningSession should generate a client_event_id');
        boot1.window.listeningSession.finalize();

        // Verify outbox persisted in localStorage
        const outboxKey = `dtunesSyncOutbox:${cloud.uid}`;
        const persistedBeforeReload = JSON.parse(boot1.window.localStorage.getItem(outboxKey));
        assert.equal(persistedBeforeReload.length, 7, 'All 7 offline mutations must be persisted in the outbox');

        // Verify status indicator shows pending count
        const statusEl = boot1.window.document.getElementById('dverse-account-status');
        assert.match(statusEl.textContent, /7 pending/);

        // Simulate full page reload with the same localStorage while STILL offline
        const boot2 = createStateSandbox(boot1.env.localStorage, { dverse: cloud.dverse, onLine: false, loadSearch: true });
        boot2.window.cloudLibrary.session = cloud.session;
        const persistedAfterReload = boot2.window.cloudLibrary.readOutbox();
        assert.equal(persistedAfterReload.length, 7, 'Outbox must survive page reload');

        // Restore connectivity and fire dtunes:network-restored
        cloud.calls.length = 0;
        boot2.window.navigator.onLine = true;
        cloud.setFailWrites(false);

        boot2.window.dispatchEvent(new boot2.window.CustomEvent('dtunes:network-restored'));
        await boot2.window.cloudLibrary._reconnectSyncPromise;

        // Verify outbox drained completely
        assert.equal(boot2.window.localStorage.getItem(outboxKey), null, 'Outbox must be empty after reconnect flush');

        // Verify outbox writes happened BEFORE remote reads
        const firstReadIdx = cloud.calls.findIndex((c) => c.op.startsWith('list'));
        const lastWriteIdx = cloud.calls.reduce((acc, c, idx) => (
            ['setLiked', 'setLibrary', 'deletePlaylist', 'savePlaylist', 'recordSearch', 'deleteRecentSearch', 'recordPlay'].includes(c.op)
                ? idx : acc
        ), -1);
        assert.ok(lastWriteIdx !== -1 && firstReadIdx !== -1 && lastWriteIdx < firstReadIdx,
            `Expected all outbox writes (last=${lastWriteIdx}) to flush before remote pull (firstRead=${firstReadIdx})`);

        // Verify final local AND remote state kept every offline edit
        assert.deepEqual([...boot2.window.state.likedIds.map((s) => s.id)], ['s2'], 'Offline unlike must not be restored');
        assert.deepEqual([...boot2.window.state.libraryIds.map((s) => s.id)], ['s1'], 'Offline library removal must not be restored');
        assert.equal(boot2.window.state.playlists['Delete Me'], undefined, 'Deleted playlist must stay deleted');
        assert.deepEqual([...boot2.window.state.playlists['Edit Me'].map((s) => s.id)], ['s1', 's3'], 'Edited playlist must keep offline edits');
        assert.deepEqual([...boot2.window.state.searchHistory.map((s) => s.id)], ['s3'], 'Search history must keep offline addition and deletion');

        // Verify 45-second repeat play session synced with full metadata
        const syncedPlay = cloud.db.history.find((h) => h.client_event_id === expectedEventId);
        assert.ok(syncedPlay, 'Repeat play session must be uploaded to dtunes_history');
        assert.equal(syncedPlay.id, 's1');
        assert.equal(syncedPlay.duration_ms, 45000);
        assert.ok(syncedPlay.started_at, 'started_at must be present');
        assert.ok(syncedPlay.ended_at, 'ended_at must be present');
        assert.equal(cloud.db.history.filter((h) => h.id === 's1').length, 2, 'Both original and repeat plays must exist in history');
    });

    await t.test('3. Coalescing entity toggles, append-only play sessions, and quota size capping', async () => {
        const cloud = createInMemoryCloud();
        const { window: win } = createStateSandbox(null, { dverse: cloud.dverse, onLine: false });
        win.cloudLibrary.session = cloud.session;

        const song = { id: 's10', name: 'Toggle Song', artist: 'Artist' };

        // Repeated like toggles coalesce to single latest state
        win.cloudLibrary.setLiked(song, true);
        win.cloudLibrary.setLiked(song, false);
        win.cloudLibrary.setLiked(song, true);

        // Repeated library toggles coalesce to single latest state
        win.cloudLibrary.setLibrary(song, true);
        win.cloudLibrary.setLibrary(song, false);

        // Playlist create -> edit -> delete coalesces to deletePlaylist
        win.state.playlists['Temp'] = [song];
        win.cloudLibrary.savePlaylist('Temp');
        win.cloudLibrary.deletePlaylist('Temp');

        // Two repeat plays of the same song are append-only with distinct client_event_ids
        win.cloudLibrary.recordPlay(song, { duration_ms: 15000, started_at: '2026-12-12T01:00:00Z', ended_at: '2026-12-12T01:00:15Z' });
        win.cloudLibrary.recordPlay(song, { duration_ms: 30000, started_at: '2026-12-12T01:05:00Z', ended_at: '2026-12-12T01:05:30Z' });

        const queue = win.cloudLibrary.readOutbox();
        assert.equal(queue.length, 5, 'Should have 1 like + 1 library + 1 playlist delete + 2 play sessions');
        assert.equal(queue.find((e) => e.entity === 'like').payload.liked, true);
        assert.equal(queue.find((e) => e.entity === 'library').payload.inLibrary, false);
        assert.equal(queue.find((e) => e.entity === 'playlist').type, 'deletePlaylist');
        const plays = queue.filter((e) => e.entity === 'play');
        assert.equal(plays.length, 2);
        assert.notEqual(plays[0].key, plays[1].key, 'Repeat plays must have distinct client_event_id keys');

        // Verify outbox entry cap
        win.cloudLibrary.MAX_OUTBOX_ENTRIES = 5;
        for (let i = 0; i < 10; i++) {
            win.cloudLibrary.recordPlay({ id: `s-${i}`, name: `Song ${i}` }, { duration_ms: 6000 });
        }
        assert.equal(win.cloudLibrary.readOutbox().length, 5, 'Outbox must enforce MAX_OUTBOX_ENTRIES cap');
    });

    await t.test('4. Unacknowledged deletion tombstones protect local state during load() and refreshRemoteSlices()', async () => {
        const song1 = { id: 's1', name: 'Song 1', artist: 'A' };
        const song2 = { id: 's2', name: 'Song 2', artist: 'B' };
        const song3 = { id: 's3', name: 'Song 3', artist: 'C' };

        const cloud = createInMemoryCloud({
            likes: [song1, song2],
            library: [song1, song2],
            playlists: [
                { name: 'Removed PL', songs: [song1] },
                { name: 'Trimmed PL', songs: [song1, song2] }
            ],
            searches: [
                { id: '101', query: 'Song 1', track_id: 's1', searched_at: '2026-12-01T00:00:00Z', song: song1 },
                { id: '102', query: 'Song 2', track_id: 's2', searched_at: '2026-12-01T00:01:00Z', song: song2 }
            ]
        });

        const { window: win } = createStateSandbox(null, { dverse: cloud.dverse, onLine: true, loadSearch: true });
        await win.cloudLibrary.init();

        // Simulate failed cloud writes so mutations remain unacknowledged in outbox
        cloud.setFailWrites(true);
        win.state.likedIds = [song2];
        win.cloudLibrary.setLiked(song1, false);
        win.state.libraryIds = [song1];
        win.cloudLibrary.setLibrary(song2, false);
        delete win.state.playlists['Removed PL'];
        win.cloudLibrary.deletePlaylist('Removed PL');
        win.state.playlists['Trimmed PL'] = [song1];
        win.cloudLibrary.savePlaylist('Trimmed PL');
        win.searchManager.addToRecentSearches(song3);
        win.searchManager.removeFromSearchHistory('s1');

        // Wait for async rejection handlers to enqueue
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(win.cloudLibrary.readOutbox().length >= 5, 'Failed online writes must be queued in outbox');

        // Now run load() while writes STILL fail (remote still returns stale deleted items!)
        await win.cloudLibrary.load();
        assert.deepEqual([...win.state.likedIds.map((s) => s.id)], ['s2'], 'load() must filter unliked tombstone');
        assert.deepEqual([...win.state.libraryIds.map((s) => s.id)], ['s1'], 'load() must filter removed library tombstone');
        assert.equal(win.state.playlists['Removed PL'], undefined, 'load() must filter deleted playlist tombstone');
        assert.deepEqual([...win.state.playlists['Trimmed PL'].map((s) => s.id)], ['s1'], 'load() must not resurrect removed song in edited playlist');
        assert.ok(win.state.searchHistory.some((s) => s.id === 's3'), 'load() must preserve unpushed local search');
        assert.ok(!win.state.searchHistory.some((s) => s.id === 's1'), 'load() must filter unacknowledged deleted search');

        // Also verify refreshRemoteSlices() respects tombstones
        await win.cloudLibrary.refreshRemoteSlices(new Set([
            'dtunes_likes', 'dtunes_library', 'dtunes_playlists', 'dtunes_search_history'
        ]));
        assert.deepEqual([...win.state.likedIds.map((s) => s.id)], ['s2'], 'refreshRemoteSlices must filter unliked tombstone');
        assert.deepEqual([...win.state.libraryIds.map((s) => s.id)], ['s1'], 'refreshRemoteSlices must filter removed library tombstone');
        assert.equal(win.state.playlists['Removed PL'], undefined, 'refreshRemoteSlices must filter deleted playlist tombstone');
        assert.deepEqual([...win.state.playlists['Trimmed PL'].map((s) => s.id)], ['s1'], 'refreshRemoteSlices must not resurrect removed song in edited playlist');
        assert.ok(win.state.searchHistory.some((s) => s.id === 's3'), 'refreshRemoteSlices must preserve unpushed local search');
        assert.ok(!win.state.searchHistory.some((s) => s.id === 's1'), 'refreshRemoteSlices must filter deleted search');
    });

    await t.test('5. Multiple init() calls register one onAuthStateChange listener & multiple reconnects sync without _loadedUserId short-circuit', async () => {
        const cloud = createInMemoryCloud();
        const { window: win } = createStateSandbox(null, { dverse: cloud.dverse, onLine: true });

        await win.cloudLibrary.init();
        await win.cloudLibrary.init();
        await win.cloudLibrary.init();
        assert.equal(cloud.getAuthListenerCount(), 1, 'onAuthStateChange must be registered exactly once');

        // Cycle 1: offline -> mutate -> online
        win.navigator.onLine = false;
        win.cloudLibrary.setLiked({ id: 'c1', name: 'Cycle 1' }, true);
        assert.equal(win.cloudLibrary.readOutbox().length, 1);

        win.navigator.onLine = true;
        win.dispatchEvent(new win.CustomEvent('online'));
        await win.cloudLibrary._reconnectSyncPromise;
        assert.equal(win.cloudLibrary.readOutbox().length, 0, 'Cycle 1 reconnect must flush outbox');
        assert.ok(cloud.db.likes.has('c1'));

        // Cycle 2: offline -> mutate -> online again (even though _loadedUserId is already set)
        win.navigator.onLine = false;
        win.cloudLibrary.setLiked({ id: 'c2', name: 'Cycle 2' }, true);
        assert.equal(win.cloudLibrary.readOutbox().length, 1);

        win.navigator.onLine = true;
        await win.cloudLibrary.syncOnReconnect();
        assert.equal(win.cloudLibrary.readOutbox().length, 0, 'Cycle 2 reconnect must flush outbox');
        assert.ok(cloud.db.likes.has('c2'));
    });

    await t.test('6. pushLocalSnapshot does not skip repeat plays already in remote history', async () => {
        const song1 = { id: 's1', name: 'Repeat Hit', artist: 'Artist' };
        const olderRemotePlay = { ...song1, played_at: '2026-12-01T00:00:00Z' };
        const newerRepeatPlay = { ...song1, played_at: '2026-12-13T08:00:00Z' };
        const cloud = createInMemoryCloud({
            history: [olderRemotePlay]
        });
        const { window: win } = createStateSandbox(null, { dverse: cloud.dverse, onLine: true });
        win.cloudLibrary.session = cloud.session;

        await win.cloudLibrary.pushLocalSnapshot(
            { playHistory: [newerRepeatPlay], likedIds: [], libraryIds: [], playlists: {}, playbackState: null },
            { history: [olderRemotePlay] }
        );

        const playCalls = cloud.calls.filter((c) => c.op === 'recordPlay' && c.id === 's1');
        assert.equal(playCalls.length, 1, 'pushLocalSnapshot must not skip repeat plays present in remote history');
    });

    await t.test('7. signOutAndPurgeAll deletes dtunesSyncOutbox:<uid> so queued edits never leak', async () => {
        const cloud = createInMemoryCloud({ uid: 'user-a' });
        const { window: win } = createStateSandbox(null, { dverse: cloud.dverse, onLine: false });
        win.cloudLibrary.session = cloud.session;

        win.cloudLibrary.setLiked({ id: 'secret-1', name: 'Private Song' }, true);
        const outboxKey = `dtunesSyncOutbox:${cloud.uid}`;
        assert.ok(win.localStorage.getItem(outboxKey), 'Outbox key should exist before sign-out');

        await win.cloudLibrary.signOutAndPurgeAll();
        assert.equal(win.localStorage.getItem(outboxKey), null, 'Outbox key must be purged on sign-out');
    });

    await t.test('8. ai-hub.js online handler routes reconnect through cloudLibrary.syncOnReconnect', () => {
        assert.ok(AI_HUB_JS.includes('window.cloudLibrary.syncOnReconnect'),
            'ai-hub.js must call cloudLibrary.syncOnReconnect on online transition');
    });
});
