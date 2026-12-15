const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.resolve(__dirname, '..');

function loadDverseClientWithMock({
    rpcHandler = async () => ({ data: null, error: null }),
    fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({}) }),
    fromHandler = null,
    channelFactory = null,
    session = null
} = {}) {
    const env = createTestEnvironment();
    const sandbox = env.window;
    sandbox.window = sandbox;
    sandbox.document = env.document;
    sandbox.location = {
        origin: 'https://tunes.d-verse.in',
        pathname: '/',
        search: '',
        hash: '',
        protocol: 'https:',
        hostname: 'tunes.d-verse.in',
        href: 'https://tunes.d-verse.in/'
    };
    sandbox.history = { replaceState: () => {} };
    sandbox.localStorage = env.localStorage;
    sandbox.sessionStorage = env.sessionStorage;
    sandbox.navigator = env.navigator;
    sandbox.fetch = fetchHandler;
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.TextEncoder = TextEncoder;
    sandbox.TextDecoder = TextDecoder;
    sandbox.Uint8Array = Uint8Array;
    sandbox.btoa = btoa;
    sandbox.atob = atob;
    sandbox.console = console;
    sandbox.setTimeout = setTimeout;
    sandbox.clearTimeout = clearTimeout;
    sandbox.setInterval = setInterval;
    sandbox.clearInterval = clearInterval;
    sandbox.crypto = globalThis.crypto || require('node:crypto').webcrypto;
    sandbox.CustomEvent = globalThis.CustomEvent || class CustomEvent {
        constructor(type, opts = {}) {
            this.type = type;
            this.detail = opts.detail;
        }
    };

    const activeSession = session || {
        access_token: 'tok_cloud_sync_test',
        refresh_token: 'ref_cloud_sync_test',
        user: {
            id: '11111111-2222-3333-4444-555555555555',
            email: 'sync@example.com'
        }
    };

    const rpcCalls = [];
    const fromCalls = [];
    const channels = [];

    sandbox.supabase = {
        createClient: () => ({
            auth: {
                getSession: async () => ({ data: { session: activeSession }, error: null }),
                onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                signOut: async () => ({ error: null })
            },
            rpc: async (fnName, params) => {
                rpcCalls.push({ fnName, params });
                return rpcHandler(fnName, params);
            },
            from: (table) => {
                fromCalls.push(table);
                if (fromHandler) return fromHandler(table);
                throw new Error(`Unexpected direct table access: ${table}`);
            },
            channel: (name) => {
                if (channelFactory) return channelFactory(name);
                const listeners = [];
                const ch = {
                    name,
                    listeners,
                    subscribed: false,
                    on(type, filter, cb) {
                        listeners.push({ type, filter, cb });
                        return ch;
                    },
                    subscribe() {
                        ch.subscribed = true;
                        return ch;
                    },
                    unsubscribe() {
                        ch.subscribed = false;
                    }
                };
                channels.push(ch);
                return ch;
            }
        })
    };

    const code = fs.readFileSync(path.join(ROOT, 'src/js/dverseClient.js'), 'utf8');
    vm.runInNewContext(code, sandbox);
    return { sandbox, dverse: sandbox.dverse, rpcCalls, fromCalls, channels, activeSession };
}

test('Cloud Sync Hardening Suite', async (t) => {
    await t.test('Migration 008_cloud_sync_hardening.sql satisfies idempotency, schema, trigger, and RPC contracts', () => {
        const sqlPath = path.join(ROOT, 'db/migrations/008_cloud_sync_hardening.sql');
        assert.ok(fs.existsSync(sqlPath), '008_cloud_sync_hardening.sql must exist');
        const sql = fs.readFileSync(sqlPath, 'utf8');

        // Idempotent user_id column + backfill + not null + legacy-client trigger
        assert.match(sql, /alter table public\.dtunes_playlist_items\s+add column if not exists user_id uuid/i);
        assert.match(sql, /update public\.dtunes_playlist_items[\s\S]*set user_id = p\.user_id[\s\S]*from public\.dtunes_playlists/i);
        assert.match(sql, /alter table public\.dtunes_playlist_items\s+alter column user_id set not null/i);
        assert.match(sql, /create or replace function public\.dtunes_playlist_items_set_user_id\(\)/i);
        assert.match(sql, /drop trigger if exists trg_dtunes_playlist_items_set_user_id on public\.dtunes_playlist_items/i);
        assert.match(sql, /create trigger trg_dtunes_playlist_items_set_user_id[\s\S]*before insert or update/i);

        // save_playlist_atomic RPC with auth.uid() ownership check, deduplication, and grant
        assert.match(sql, /create or replace function public\.save_playlist_atomic\(/i);
        assert.match(sql, /v_user_id uuid := auth\.uid\(\)/i);
        assert.match(sql, /distinct on/i);
        assert.match(sql, /insert into public\.dtunes_tracks/i);
        assert.match(sql, /delete from public\.dtunes_playlist_items/i);
        assert.match(sql, /insert into public\.dtunes_playlist_items/i);
        assert.match(sql, /grant execute on function public\.save_playlist_atomic[\s\S]*to authenticated/i);

        // upsert_playback_state_atomic RPC with auth.uid() ownership check and single-statement CTE
        assert.match(sql, /create or replace function public\.upsert_playback_state_atomic\(/i);
        assert.match(sql, /with upserted_track as \([\s\S]*insert into public\.dtunes_tracks[\s\S]*\)\s*insert into public\.dtunes_playback_state/i);
        assert.match(sql, /grant execute on function public\.upsert_playback_state_atomic[\s\S]*to authenticated/i);
    });

    await t.test('dverseClient.savePlaylist deduplicates track IDs, calls save_playlist_atomic, and never runs raw table deletes', async () => {
        const expectedPlaylist = {
            id: 'pl-uuid-1',
            name: 'Road Trip',
            updated_at: '2026-12-12T00:00:00.000Z'
        };
        const { dverse, rpcCalls, fromCalls } = loadDverseClientWithMock({
            rpcHandler: async (fnName) => {
                assert.equal(fnName, 'save_playlist_atomic');
                return { data: expectedPlaylist, error: null };
            }
        });
        await dverse.getSession();

        const songs = [
            { id: 't1', title: 'Song One', artist: 'Artist A', duration: 210 },
            { id: 't2', title: 'Song Two', artist: 'Artist B', duration: 185 },
            { id: 't1', title: 'Song One Duplicate', artist: 'Artist A', duration: 210 },
            { id: '', title: 'Missing ID' },
            null,
            { id: 't3', title: 'Song Three', artist: 'Artist C', duration: 240 }
        ];
        const style = { color: '#ff0066' };
        const result = await dverse.dtunes.savePlaylist('Road Trip', songs, style);

        assert.deepEqual(result, expectedPlaylist);
        assert.equal(fromCalls.length, 0, 'savePlaylist must not issue direct table delete/insert calls');
        assert.equal(rpcCalls.length, 1);
        assert.equal(rpcCalls[0].fnName, 'save_playlist_atomic');
        assert.equal(rpcCalls[0].params.p_name, 'Road Trip');
        assert.deepEqual(rpcCalls[0].params.p_style, style);
        assert.deepEqual(
            Array.from(rpcCalls[0].params.p_tracks, (t) => t.id),
            ['t1', 't2', 't3']
        );
    });

    await t.test('dverseClient.savePlaylist propagates RPC errors instead of swallowing them', async () => {
        const rpcError = Object.assign(new Error('simulated db error'), { status: 500 });
        const { dverse, fromCalls } = loadDverseClientWithMock({
            rpcHandler: async () => ({ data: null, error: rpcError })
        });
        await dverse.getSession();

        await assert.rejects(
            () => dverse.dtunes.savePlaylist('Favorites', [{ id: 't1', title: 'Track 1' }]),
            /simulated db error/
        );
        assert.equal(fromCalls.length, 0);
    });

    await t.test('dverseClient.savePlaybackState calls upsert_playback_state_atomic RPC', async () => {
        const expectedRow = {
            user_id: '11111111-2222-3333-4444-555555555555',
            track_id: 'new_track_99',
            updated_at: '2026-12-12T10:00:00.000Z'
        };
        const { dverse, rpcCalls, fromCalls } = loadDverseClientWithMock({
            rpcHandler: async () => ({ data: expectedRow, error: null })
        });
        await dverse.getSession();

        const res = await dverse.dtunes.savePlaybackState({
            track: { id: 'new_track_99', title: 'Fresh Song', artist: 'New Artist', duration: 200 },
            time: 42,
            positionMs: 42000,
            playing: true,
            updated_at: '2026-12-12T10:00:00.000Z'
        });

        assert.deepEqual(res, expectedRow);
        assert.equal(fromCalls.length, 0);
        assert.equal(rpcCalls.length, 1);
        assert.equal(rpcCalls[0].fnName, 'upsert_playback_state_atomic');
        assert.equal(rpcCalls[0].params.p_track.id, 'new_track_99');
        assert.equal(rpcCalls[0].params.p_playback_state.positionMs, 42000);
        assert.equal(rpcCalls[0].params.p_updated_at, '2026-12-12T10:00:00.000Z');
    });

    await t.test('dverseClient.savePlaybackStateFast posts keepalive RPC and stays under 64 KB for large queues', async () => {
        const fetchCalls = [];
        const { dverse } = loadDverseClientWithMock({
            fetchHandler: async (url, opts) => {
                fetchCalls.push({ url, opts });
                return { ok: true, status: 200, json: async () => ({}) };
            }
        });
        await dverse.getSession();

        // Build a huge queue (~200 songs with bulky extra fields) that would exceed 64 KB uncompacted
        const hugeQueue = Array.from({ length: 200 }, (_, i) => ({
            id: `track_${i}`,
            name: `Long Track Title Number ${i}`,
            title: `Long Track Title Number ${i}`,
            artist: `Artist ${i}`,
            album: `Album ${i}`,
            duration: 215,
            img: `https://example.com/art/${i}.jpg`,
            url: `https://example.com/stream/${i}.mp3`,
            extraBlob: 'x'.repeat(300)
        }));

        const ok = dverse.dtunes.savePlaybackStateFast({
            schema: 2,
            track: hugeQueue[50],
            q: hugeQueue,
            queue: hugeQueue,
            uq: hugeQueue.slice(0, 40),
            userQueue: hugeQueue.slice(0, 40),
            idx: 50,
            index: 50,
            time: 87.5,
            positionMs: 87500,
            playing: true,
            isPlaying: true,
            updated_at: '2026-12-12T12:00:00.000Z'
        });

        assert.equal(ok, true);
        assert.equal(fetchCalls.length, 1);
        const { url, opts } = fetchCalls[0];
        assert.match(url, /\/rest\/v1\/rpc\/upsert_playback_state_atomic$/);
        assert.equal(opts.method, 'POST');
        assert.equal(opts.keepalive, true);
        assert.equal(opts.headers['Content-Type'], 'application/json');
        assert.equal(opts.headers.Authorization, 'Bearer tok_cloud_sync_test');

        const byteLen = new TextEncoder().encode(opts.body).length;
        assert.ok(byteLen < 64 * 1024, `Keepalive body must be < 64 KB, got ${byteLen} bytes`);

        const parsed = JSON.parse(opts.body);
        assert.equal(parsed.p_track.id, 'track_50');
        assert.equal(parsed.p_playback_state.track.id, 'track_50');
        assert.equal(parsed.p_playback_state.positionMs, 87500);
        assert.equal(parsed.p_updated_at, '2026-12-12T12:00:00.000Z');
    });

    await t.test('dverseClient.subscribeToCloud subscribes to dtunes_playlist_items with user_id filter and delivers events', async () => {
        const { dverse, channels, activeSession } = loadDverseClientWithMock();
        await dverse.getSession();

        const received = [];
        const ch = dverse.subscribeToCloud((table, payload) => {
            received.push({ table, payload });
        });
        assert.ok(ch);
        assert.equal(channels.length, 1);

        const playlistItemsListener = channels[0].listeners.find(
            (l) => l.filter && l.filter.table === 'dtunes_playlist_items'
        );
        assert.ok(playlistItemsListener, 'Must register postgres_changes listener for dtunes_playlist_items');
        assert.equal(playlistItemsListener.filter.filter, `user_id=eq.${activeSession.user.id}`);

        playlistItemsListener.cb({ eventType: 'INSERT', new: { playlist_id: 'pl-1', track_id: 't1', user_id: activeSession.user.id } });
        assert.equal(received.length, 1);
        assert.equal(received[0].table, 'dtunes_playlist_items');

        ch.unsubscribe();
    });

    await t.test('spotify.js deduplicates matched tracks by ID in desktop and web imports', async () => {
        const env = createTestEnvironment();
        const savedPlaylists = [];
        const sandbox = env.window;
        sandbox.window = sandbox;
        sandbox.document = env.document;
        sandbox.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '',
            hash: '',
            protocol: 'https:',
            hostname: 'tunes.d-verse.in',
            href: 'https://tunes.d-verse.in/'
        };
        sandbox.localStorage = env.localStorage;
        sandbox.console = console;
        sandbox.alert = () => {};
        sandbox.state = { playlists: {}, queue: [], userQueue: [], idx: 0 };
        sandbox.ui = {
            toggleSpotifyModal: () => {},
            setSpotifyState: () => {},
            renderPlaylists: () => {},
            openPlaylist: () => {},
            renderQueue: () => {}
        };
        sandbox.cloudLibrary = {
            savePlaylist: (name) => savedPlaylists.push({ name, songs: [...sandbox.state.playlists[name]] })
        };
        sandbox.jiosaavnAPI = {
            searchSongs: async (query) => {
                // Simulate two different Spotify tracks resolving to the same JioSaavn song ID
                if (query.includes('Dup')) return [{ id: 'jio_dup', name: 'Dup Song', artist: 'A' }];
                return [{ id: 'jio_unique', name: 'Unique Song', artist: 'B' }];
            }
        };
        sandbox.fetch = async () => ({
            ok: true,
            json: async () => ({
                items: [
                    { track: { name: 'Dup Remix', artists: [{ name: 'A' }] }, is_local: false },
                    { track: { name: 'Unique Track', artists: [{ name: 'B' }] }, is_local: false },
                    { track: { name: 'Dup Original', artists: [{ name: 'A' }] }, is_local: false }
                ],
                next: null
            })
        });

        const spotifyCode = fs.readFileSync(path.join(ROOT, 'src/js/spotify.js'), 'utf8');
        vm.runInNewContext(spotifyCode + '\nwindow.__spotifyManager = spotifyManager;', sandbox);

        // Desktop import path
        sandbox.__spotifyManager.token = 'sp_token';
        await sandbox.__spotifyManager.importPlaylist('pl_123', 'My Spotify Mix');
        assert.deepEqual(
            Array.from(sandbox.state.playlists['My Spotify Mix'], (s) => s.id),
            ['jio_dup', 'jio_unique']
        );
        assert.equal(savedPlaylists.length, 1);
        assert.deepEqual(Array.from(savedPlaylists[0].songs, (s) => s.id), ['jio_dup', 'jio_unique']);

        // Web import saveAsPlaylist path
        sandbox.spotifyImporterWeb.playlistTitle = 'Web Import Mix';
        sandbox.spotifyImporterWeb.matchedSongs = [
            { id: 'w1', name: 'W1' },
            { id: 'w2', name: 'W2' },
            { id: 'w1', name: 'W1 duplicate' }
        ];
        await sandbox.spotifyImporterWeb.saveAsPlaylist();
        assert.deepEqual(
            Array.from(sandbox.state.playlists['Web Import Mix'], (s) => s.id),
            ['w1', 'w2']
        );
        assert.equal(savedPlaylists.length, 2);
        assert.deepEqual(Array.from(savedPlaylists[1].songs, (s) => s.id), ['w1', 'w2']);
    });

    await t.test('cloudLibrary.savePlaylist retries transient errors, skips permanent errors, and aborts superseded retries', async () => {
        const env = createTestEnvironment();
        const sandbox = env.window;
        sandbox.window = sandbox;
        sandbox.document = env.document;
        sandbox.localStorage = env.localStorage;
        sandbox.sessionStorage = env.sessionStorage;
        sandbox.navigator = env.navigator;
        sandbox.console = { ...console, error: () => {}, warn: () => {} };
        sandbox.setTimeout = setTimeout;
        sandbox.clearTimeout = clearTimeout;
        sandbox.audio = { currentTime: 0, duration: 0, paused: true, ended: false };
        sandbox.ui = {
            renderLibraryLists: () => {},
            renderPlaylists: () => {},
            renderQueue: () => {},
            renderHistory: () => {},
            enableControls: () => {},
            updateMetadata: () => {}
        };
        sandbox.FALLBACK_ART = 'DTunes.svg';

        const stateCode = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
        vm.runInNewContext(stateCode, sandbox);

        const { cloudLibrary, state } = sandbox;
        cloudLibrary.session = { user: { id: 'u-1' } };
        cloudLibrary.playlistSaveRetryDelaysMs = [5, 10];
        const statusMessages = [];
        cloudLibrary.setStatus = (msg) => statusMessages.push(msg);

        // 1. Transient failure twice then succeeds on 3rd attempt
        let transientAttempts = 0;
        sandbox.dverse = {
            dtunes: {
                savePlaylist: async (name, songs) => {
                    transientAttempts++;
                    if (transientAttempts < 3) {
                        throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
                    }
                    return { id: 'pl-ok', name, count: songs.length };
                }
            }
        };
        state.playlists['Retry Mix'] = [{ id: 's1', name: 'S1' }];
        const okRes = await cloudLibrary.savePlaylist('Retry Mix');
        assert.equal(transientAttempts, 3);
        assert.equal(okRes.id, 'pl-ok');
        assert.equal(statusMessages.length, 0);

        // 2. Permanent 403 / 42501 error should NOT retry
        let permAttempts = 0;
        sandbox.dverse.dtunes.savePlaylist = async () => {
            permAttempts++;
            throw Object.assign(new Error('permission denied'), { status: 403, code: '42501' });
        };
        const permRes = await cloudLibrary.savePlaylist('Retry Mix');
        assert.equal(permRes, null);
        assert.equal(permAttempts, 1, 'Permanent auth error must not be retried');
        assert.equal(statusMessages.length, 1);

        // 3. Newer savePlaylist call supersedes an older pending retry
        cloudLibrary.playlistSaveRetryDelaysMs = [40, 40];
        const seenCounts = [];
        let callNum = 0;
        sandbox.dverse.dtunes.savePlaylist = async (name, songs) => {
            callNum++;
            seenCounts.push(songs.length);
            if (callNum === 1) {
                throw Object.assign(new Error('network blip'), { status: 502 });
            }
            return { id: 'pl-latest', name, count: songs.length };
        };
        state.playlists['Race Mix'] = [{ id: 'a1' }];
        const p1 = cloudLibrary.savePlaylist('Race Mix');
        // Update playlist and trigger newer save while p1 is waiting to retry
        state.playlists['Race Mix'] = [{ id: 'a1' }, { id: 'a2' }];
        const p2 = cloudLibrary.savePlaylist('Race Mix');
        const [r1, r2] = await Promise.all([p1, p2]);
        assert.equal(r1, null);
        assert.equal(r2.count, 2);
        assert.deepEqual(seenCounts, [1, 2]);
    });
});
