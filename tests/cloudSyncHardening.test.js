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
    sandbox.fetch = async (url, init) => {
        const urlStr = String(url || '');
        if (urlStr === '/api/email/welcome' || urlStr.endsWith('/api/email/welcome')) {
            return { ok: true, status: 200, json: async () => ({ ok: true, sent: false, alreadySent: true }) };
        }
        return fetchHandler(url, init);
    };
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
    await t.test('Migration 009_cloud_sync_hardening.sql satisfies idempotency, schema, trigger, and RPC contracts', () => {
        const sqlPath = path.join(ROOT, 'db/migrations/009_cloud_sync_hardening.sql');
        assert.ok(fs.existsSync(sqlPath), '009_cloud_sync_hardening.sql must exist');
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

    await t.test('Migration 018_fix_atomic_sync_rpcs_rls.sql removes dtunes_tracks inserts while preserving SECURITY INVOKER and grants', () => {
        const sqlPath = path.join(ROOT, 'db/migrations/018_fix_atomic_sync_rpcs_rls.sql');
        assert.ok(fs.existsSync(sqlPath), '018_fix_atomic_sync_rpcs_rls.sql must exist');
        const sql = fs.readFileSync(sqlPath, 'utf8');
        const sqlCode = sql.replace(/--.*$/gm, '');

        assert.match(sqlCode, /create or replace function public\.save_playlist_atomic\(/i);
        assert.match(sqlCode, /create or replace function public\.upsert_playback_state_atomic\(/i);
        assert.doesNotMatch(sqlCode, /insert\s+into\s+public\.dtunes_tracks/i, '017 must not insert into public.dtunes_tracks');
        assert.doesNotMatch(sqlCode, /security\s+definer/i, '017 must not weaken RPCs to SECURITY DEFINER');
        assert.match(sqlCode, /security\s+invoker/i);
        assert.match(sqlCode, /v_user_id uuid := auth\.uid\(\)/i);
        assert.match(sqlCode, /delete from public\.dtunes_playlist_items/i);
        assert.match(sqlCode, /insert into public\.dtunes_playlist_items/i);
        assert.match(sqlCode, /insert into public\.dtunes_playback_state/i);
        assert.match(sqlCode, /grant execute on function public\.save_playlist_atomic\(text, jsonb, jsonb, uuid\) to authenticated/i);
        assert.match(sqlCode, /grant execute on function public\.upsert_playback_state_atomic\(jsonb, jsonb, timestamptz\) to authenticated/i);
    });

    await t.test('savePlaylist registers tracks via /api/catalog/tracks/register in batches of 100 and invokes save_playlist_atomic', async () => {
        const registerBodies = [];
        const { dverse, rpcCalls, fromCalls } = loadDverseClientWithMock({
            fetchHandler: async (url, init) => {
                assert.equal(url, 'https://tunes.d-verse.in/api/catalog/tracks/register');
                assert.equal(init.headers.Authorization, 'Bearer tok_cloud_sync_test');
                const body = JSON.parse(init.body);
                registerBodies.push(body.trackIds);
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        ok: true,
                        registeredIds: body.trackIds,
                        tracks: body.trackIds.map((id) => ({ id, title: `Song ${id}`, artist: 'Artist' })),
                        notFound: []
                    })
                };
            },
            rpcHandler: async (fnName, params) => ({
                data: { id: 'pl-1', name: params.p_name, style: params.p_style },
                error: null
            })
        });

        const songs = Array.from({ length: 105 }, (_, i) => ({
            id: `jiosaavn://track_${i + 1}`,
            name: `Track ${i + 1}`,
            artist: 'Artist'
        }));

        const saved = await dverse.dtunes.savePlaylist('Road Trip', songs, { color: '#ff0066' });
        assert.equal(saved.id, 'pl-1');
        assert.equal(fromCalls.length, 0, 'savePlaylist must not perform direct PostgREST table mutations');
        assert.equal(registerBodies.length, 2, '105 tracks must be batched into 100 + 5');
        assert.equal(registerBodies[0].length, 100);
        assert.equal(registerBodies[1].length, 5);
        assert.equal(rpcCalls.length, 1);
        assert.equal(rpcCalls[0].fnName, 'save_playlist_atomic');
        assert.equal(rpcCalls[0].params.p_name, 'Road Trip');
        assert.equal(rpcCalls[0].params.p_tracks.length, 105);
        assert.equal(rpcCalls[0].params.p_tracks[0].id, 'track_1');
        assert.deepEqual(Object.keys(rpcCalls[0].params.p_tracks[0]), ['id'], 'savePlaylist must send minimal { id }-only track objects in p_tracks');
        assert.equal('title' in rpcCalls[0].params.p_tracks[0], false);
        assert.equal('artist' in rpcCalls[0].params.p_tracks[0], false);
        assert.equal('album' in rpcCalls[0].params.p_tracks[0], false);
        assert.equal('artwork_url' in rpcCalls[0].params.p_tracks[0], false);
        assert.equal('metadata' in rpcCalls[0].params.p_tracks[0], false);
        assert.deepEqual(JSON.parse(JSON.stringify(rpcCalls[0].params.p_style)), { color: '#ff0066' });

        // Second save with same tracks should hit session cache (0 additional register calls)
        await dverse.dtunes.savePlaylist('Road Trip', songs.slice(0, 3), null);
        assert.equal(registerBodies.length, 2, 'already-registered tracks should be served from session cache');
        assert.equal(rpcCalls.length, 2);
    });

    await t.test('Migration 024_optimize_playlist_save_diff.sql keeps SECURITY INVOKER, avoids dtunes_tracks writes, uses set-based diff, and preserves NULL user_id backfill', () => {
        const sqlPath = path.join(ROOT, 'db/migrations/024_optimize_playlist_save_diff.sql');
        assert.ok(fs.existsSync(sqlPath), '024_optimize_playlist_save_diff.sql must exist');
        const sql = fs.readFileSync(sqlPath, 'utf8');
        const sqlCode = sql.replace(/--.*$/gm, '');

        assert.match(sqlCode, /create or replace function public\.save_playlist_atomic\(/i);
        assert.match(sqlCode, /create or replace function public\.dtunes_playlist_items_set_user_id\(/i);
        assert.doesNotMatch(sqlCode, /insert\s+into\s+public\.dtunes_tracks/i, '023 must not insert into public.dtunes_tracks');
        assert.doesNotMatch(sqlCode, /security\s+definer/i, '023 must not weaken RPCs to SECURITY DEFINER');
        assert.doesNotMatch(sqlCode, /on\s+conflict[\s\S]*do\s+update/i, '023 must avoid ON CONFLICT DO UPDATE on existing playlist items');
        assert.match(sqlCode, /security\s+invoker/i);
        assert.match(sqlCode, /v_user_id uuid := auth\.uid\(\)/i);
        assert.match(sqlCode, /new\.user_id\s+is\s+not\s+null\s+and\s+v_auth_uid\s+is\s+not\s+null\s+and\s+new\.user_id\s*=\s*v_auth_uid/i);
        assert.match(sqlCode, /if\s+new\.user_id\s+is\s+null\s+then\s+new\.user_id\s*:=\s*v_owner/i);
        assert.match(sqlCode, /delete\s+from\s+public\.dtunes_playlist_items[\s\S]*not\s+exists/i);
        assert.match(sqlCode, /update\s+public\.dtunes_playlist_items[\s\S]*position\s+is\s+distinct\s+from/i);
        assert.match(sqlCode, /insert\s+into\s+public\.dtunes_playlist_items[\s\S]*not\s+exists/i);
        assert.match(sqlCode, /revoke\s+all\s+on\s+function\s+public\.save_playlist_atomic\(text, jsonb, jsonb, uuid\)\s+from\s+public/i);
        assert.match(sqlCode, /grant\s+execute\s+on\s+function\s+public\.save_playlist_atomic\(text, jsonb, jsonb, uuid\)\s+to\s+authenticated/i);
    });

    await t.test('savePlaylist aborts before calling save_playlist_atomic when track registration fails', async () => {
        const { dverse, rpcCalls, fromCalls } = loadDverseClientWithMock({
            fetchHandler: async () => ({
                ok: false,
                status: 503,
                json: async () => ({ error: 'Upstream catalog unavailable' })
            }),
            rpcHandler: async () => {
                throw new Error('save_playlist_atomic must not be called when registration fails');
            }
        });

        await assert.rejects(
            () => dverse.dtunes.savePlaylist('Protected Mix', [{ id: 'unreg_1', name: 'New Song' }]),
            /Upstream catalog unavailable/
        );
        assert.equal(rpcCalls.length, 0, 'must not call save_playlist_atomic on registration failure');
        assert.equal(fromCalls.length, 0, 'must not touch dtunes_playlist_items on registration failure');
    });

    await t.test('savePlaybackState registers track and calls upsert_playback_state_atomic', async () => {
        let registerCount = 0;
        const { dverse, rpcCalls, fromCalls } = loadDverseClientWithMock({
            fetchHandler: async () => {
                registerCount += 1;
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        ok: true,
                        registeredIds: ['pb_track_1'],
                        tracks: [{ id: 'pb_track_1', title: 'Playback Song', artist: 'Artist' }],
                        notFound: []
                    })
                };
            },
            rpcHandler: async (fnName, params) => ({
                data: { track_id: params.p_track.id, playback_state: params.p_playback_state, updated_at: params.p_updated_at },
                error: null
            })
        });

        const res = await dverse.dtunes.savePlaybackState({
            track: { id: 'jiosaavn://pb_track_1', name: 'Playback Song', artist: 'Artist' },
            positionMs: 42000,
            playing: true,
            updated_at: '2026-12-20T00:00:00.000Z'
        });

        assert.equal(registerCount, 1);
        assert.equal(fromCalls.length, 0, 'savePlaybackState must not perform direct table upserts');
        assert.equal(rpcCalls.length, 1);
        assert.equal(rpcCalls[0].fnName, 'upsert_playback_state_atomic');
        assert.equal(rpcCalls[0].params.p_track.id, 'pb_track_1');
        assert.equal(rpcCalls[0].params.p_updated_at, '2026-12-20T00:00:00.000Z');
        assert.equal(res.track_id, 'pb_track_1');
    });

    await t.test('savePlaybackState propagates registration failure without calling upsert_playback_state_atomic', async () => {
        const { dverse, rpcCalls } = loadDverseClientWithMock({
            fetchHandler: async () => ({
                ok: false,
                status: 500,
                json: async () => ({ error: 'Catalog register 500' })
            })
        });

        await assert.rejects(
            () => dverse.dtunes.savePlaybackState({
                track: { id: 'pb_fail_1', name: 'Fail Song' },
                positionMs: 1000
            }),
            /Catalog register 500/
        );
        assert.equal(rpcCalls.length, 0);
    });

    await t.test('savePlaybackStateFast returns false for unregistered tracks and posts keepalive RPC for registered tracks', async () => {
        const fetchCalls = [];
        const { dverse } = loadDverseClientWithMock({
            fetchHandler: async (url, init) => {
                fetchCalls.push({ url, init });
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        ok: true,
                        registeredIds: ['fast_track_1'],
                        tracks: [{ id: 'fast_track_1', title: 'Fast Song', artist: 'Artist' }],
                        notFound: []
                    })
                };
            }
        });

        // Prime session in dverseClient
        await dverse.getSession();

        // Unregistered track must return false so caller falls back to async savePlaybackState
        const unregisteredOk = dverse.dtunes.savePlaybackStateFast({
            track: { id: 'fast_track_1', name: 'Fast Song' },
            positionMs: 5000
        });
        assert.equal(unregisteredOk, false);
        assert.equal(fetchCalls.length, 0);

        // Register track, then fast path should fire keepalive RPC
        await dverse.dtunes.upsertTrack({ id: 'fast_track_1', name: 'Fast Song' });
        assert.equal(fetchCalls.length, 1);

        const registeredOk = dverse.dtunes.savePlaybackStateFast({
            track: { id: 'fast_track_1', name: 'Fast Song' },
            positionMs: 15000,
            updated_at: '2026-12-20T01:00:00.000Z'
        });
        assert.equal(registeredOk, true);
        assert.equal(fetchCalls.length, 2);
        assert.match(fetchCalls[1].url, /\/rest\/v1\/rpc\/upsert_playback_state_atomic$/);
        assert.equal(fetchCalls[1].init.keepalive, true);
        const fastBody = JSON.parse(fetchCalls[1].init.body);
        assert.equal(fastBody.p_track.id, 'fast_track_1');
        assert.equal(fastBody.p_updated_at, '2026-12-20T01:00:00.000Z');
    });

    await t.test('hydration seeds registeredTrackIds for complete rows only and registerCatalogTracks forwards force:true', async () => {
        const registerBodies = [];
        const tableRows = {
            dtunes_likes: [
                {
                    track_id: 'complete_like_1',
                    created_at: '2026-12-20T00:00:00.000Z',
                    dtunes_tracks: {
                        id: 'complete_like_1',
                        title: 'Complete Song',
                        artist: 'Real Artist',
                        artwork_url: 'https://c.saavncdn.com/1/art-500x500.jpg'
                    }
                },
                {
                    track_id: 'placeholder_like_1',
                    created_at: '2026-12-20T00:00:00.000Z',
                    dtunes_tracks: {
                        id: 'placeholder_like_1',
                        title: 'Unknown Track',
                        artist: null,
                        artwork_url: null
                    }
                }
            ]
        };

        const { dverse } = loadDverseClientWithMock({
            fetchHandler: async (url, init) => {
                const body = JSON.parse(init.body);
                registerBodies.push(body);
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        ok: true,
                        registeredIds: body.trackIds,
                        tracks: body.trackIds.map((id) => ({
                            id,
                            title: `Healed ${id}`,
                            artist: 'Healed Artist',
                            artwork_url: `https://c.saavncdn.com/${id}/art.jpg`
                        })),
                        notFound: []
                    })
                };
            },
            fromHandler: (table) => ({
                select() { return this; },
                eq() { return this; },
                order() { return this; },
                limit() { return this; },
                async then(resolve) {
                    resolve({ data: tableRows[table] || [], error: null });
                },
                async upsert() { return { error: null }; }
            })
        });

        await dverse.dtunes.listLikes();
        // Complete hydrated track should skip registration POST
        await dverse.dtunes.setLiked({ id: 'complete_like_1', name: 'Complete Song' }, true);
        assert.equal(registerBodies.length, 0, 'complete hydrated track must not trigger register POST');

        // Placeholder hydrated track must NOT be seeded and should trigger register POST
        await dverse.dtunes.setLiked({ id: 'placeholder_like_1', name: 'Unknown Track' }, true);
        assert.equal(registerBodies.length, 1);
        assert.deepEqual(registerBodies[0].trackIds, ['placeholder_like_1']);
        assert.equal(registerBodies[0].force, undefined);

        // force: true must bypass session cache and include force: true in POST body
        await dverse.dtunes.registerCatalogTracks(['complete_like_1'], { force: true });
        assert.equal(registerBodies.length, 2);
        assert.deepEqual(registerBodies[1].trackIds, ['complete_like_1']);
        assert.equal(registerBodies[1].force, true);
    });

    await t.test('state.js: snapshotFingerprint ignores volatile playback.time, incremental writes advance fingerprint only on success, and pushLocalSnapshot diffs & batches within <= 15 requests', async () => {
        const env = createTestEnvironment();
        const sandbox = env.window;
        sandbox.window = sandbox;
        sandbox.globalThis = sandbox;
        sandbox.document = env.document;
        sandbox.localStorage = env.localStorage;
        sandbox.sessionStorage = env.sessionStorage;
        sandbox.navigator = env.navigator;
        sandbox.console = console;
        sandbox.setTimeout = (fn) => {
            const t = setTimeout(fn, 0);
            if (t.unref) t.unref();
            return t;
        };
        sandbox.clearTimeout = clearTimeout;
        sandbox.setInterval = () => 0;
        sandbox.clearInterval = () => {};
        sandbox.audio = { paused: true, currentTime: 0, duration: 0 };
        sandbox.ui = {
            renderPlaylists: () => {},
            renderLibraryLists: () => {},
            renderHistory: () => {},
            updateProfileUI: () => {},
            getCurrentView: () => 'home'
        };
        sandbox.homeView = {
            renderRecentlyPlayed: () => {},
            renderDiscoverSection: () => {}
        };
        sandbox.persist = {
            apply: () => {},
            snapshot: () => null
        };

        const stateCode = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
        vm.runInNewContext(stateCode, sandbox, { filename: 'src/js/state.js' });

        const { cloudLibrary, state } = sandbox;
        cloudLibrary.session = { user: { id: 'user-sync-1', email: 'sync@example.com' } };

        // 1. Volatile playback.time must NOT change snapshotFingerprint or flip shouldPushLocalSnapshot
        state.likedIds = [{ id: 'song_1', name: 'Song 1', artist: 'Artist 1' }];
        env.localStorage.setItem('playbackState', JSON.stringify({ track: { id: 'song_1' }, time: 10 }));
        const snap1 = cloudLibrary.captureLocalSnapshot();
        cloudLibrary.markLocalSnapshotSynced(snap1);
        assert.equal(cloudLibrary.shouldPushLocalSnapshot(snap1), false);

        env.localStorage.setItem('playbackState', JSON.stringify({ track: { id: 'song_1' }, time: 15 }));
        const snap2 = cloudLibrary.captureLocalSnapshot();
        assert.equal(cloudLibrary.snapshotFingerprint(snap2), cloudLibrary.snapshotFingerprint(snap1), 'playback.time must not enter snapshotFingerprint');
        assert.equal(cloudLibrary.shouldPushLocalSnapshot(snap2), false, 'playing audio 5 seconds must not flip shouldPushLocalSnapshot');

        // 2. Incremental cloud write updates fingerprint on success, but NOT on failure
        let failNextLike = true;
        sandbox.dverse = {
            dtunes: {
                setLiked: async () => (failNextLike ? false : true),
                setLibrary: async () => true,
                recordPlay: async () => true,
                savePlaylist: async () => ({ id: 'pl-1' }),
                deletePlaylist: async () => {}
            }
        };
        state.likedIds.push({ id: 'song_2', name: 'Song 2', artist: 'Artist 2' });
        assert.equal(cloudLibrary.shouldPushLocalSnapshot(cloudLibrary.captureLocalSnapshot()), true);
        cloudLibrary.setLiked({ id: 'song_2' }, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(cloudLibrary.shouldPushLocalSnapshot(cloudLibrary.captureLocalSnapshot()), true, 'failed cloud write must not advance fingerprint');

        failNextLike = false;
        cloudLibrary.setLiked({ id: 'song_2' }, true);
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(cloudLibrary.shouldPushLocalSnapshot(cloudLibrary.captureLocalSnapshot()), false, 'successful cloud write must advance fingerprint');

        // 3. Returning reload with already-synced remote state issues 0 push requests & 0 duplicate history rows
        let httpRequests = 0;
        let historyInserts = 0;
        sandbox.dverse = {
            dtunes: {
                registerCatalogTracks: async (ids) => {
                    httpRequests += Math.ceil(ids.length / 100);
                    return { ok: true, registeredIds: ids, tracks: [], notFound: [] };
                },
                setLikedBatch: async () => { httpRequests += 1; return true; },
                setLibraryBatch: async () => { httpRequests += 1; return true; },
                recordPlaysBatch: async (entries) => { httpRequests += 1; historyInserts += entries.length; return true; },
                savePlaylist: async () => { httpRequests += 1; return { id: 'pl' }; },
                savePlaybackState: async () => { httpRequests += 1; return {}; }
            }
        };

        const returningSnapshot = {
            likedIds: [{ id: 's1' }, { id: 's2' }],
            libraryIds: [{ id: 's1' }],
            savedAlbums: [],
            likedArtists: [],
            playHistory: [
                { id: 'h1', played_at: '2026-12-19T10:00:00.000Z' },
                { id: 'h2', played_at: '2026-12-20T09:00:00.000Z' }
            ],
            playlists: { Chill: [{ id: 's1' }, { id: 's2' }] },
            playlistStyles: { Chill: { color: '#111' } },
            playbackState: { track: { id: 's1' }, updated_at: '2026-12-20T09:00:00.000Z' }
        };
        await cloudLibrary.pushLocalSnapshot(returningSnapshot, {
            likes: [{ id: 's1' }, { id: 's2' }],
            library: [{ id: 's1' }],
            history: [{ id: 'h2', played_at: '2026-12-20T09:00:00.000Z' }],
            historySince: '2026-12-20T08:00:00.000Z',
            playlists: [{ name: 'Chill', songs: [{ id: 's1' }, { id: 's2' }], style: { color: '#111' } }],
            playbackState: { track: { id: 's1' }, updated_at: '2026-12-20T09:00:00.000Z' },
            savedAlbums: [],
            followedArtists: [],
            recentSearches: []
        });
        assert.equal(httpRequests, 0, 'returning reload with synced remote state must issue 0 push requests');
        assert.equal(historyInserts, 0, 'returning reload must insert 0 duplicate history rows');

        // 4. First-time import of 100 likes, 50 library songs, 50 history tracks, and 5 playlists <= 15 requests
        const firstTimeSnapshot = {
            likedIds: Array.from({ length: 100 }, (_, i) => ({ id: `t_${i + 1}`, name: `Track ${i + 1}` })),
            libraryIds: Array.from({ length: 50 }, (_, i) => ({ id: `t_${i + 1}`, name: `Track ${i + 1}` })),
            savedAlbums: [],
            likedArtists: [],
            playHistory: Array.from({ length: 50 }, (_, i) => ({
                id: `t_${i + 51}`,
                name: `Track ${i + 51}`,
                played_at: new Date(Date.UTC(2026, 11, 20, 10, i)).toISOString()
            })),
            playlists: Object.fromEntries(
                Array.from({ length: 5 }, (_, p) => [
                    `Playlist ${p + 1}`,
                    Array.from({ length: 10 }, (_, j) => ({ id: `t_${p * 10 + j + 1}` }))
                ])
            ),
            playlistStyles: {},
            playbackState: { track: { id: 't_1' }, updated_at: '2026-12-20T12:00:00.000Z' }
        };
        await cloudLibrary.pushLocalSnapshot(firstTimeSnapshot, {
            likes: [],
            library: [],
            history: [],
            historySince: null,
            playlists: [],
            playbackState: null,
            savedAlbums: [],
            followedArtists: [],
            recentSearches: []
        });
        assert.ok(httpRequests <= 15, `First-time import must take <= 15 requests, took ${httpRequests}`);
        assert.equal(historyInserts, 50, 'First-time import should upload all 50 history items in 1 batch');
    });

    await t.test('Slim PostgREST projections: all 9 dverseClient queries and shareService exclude wildcard joins and raw metadata', () => {
        const dverseSrc = fs.readFileSync(path.join(ROOT, 'src/js/dverseClient.js'), 'utf8');
        const shareSrc = fs.readFileSync(path.join(ROOT, 'lib/shareService.js'), 'utf8');

        assert.doesNotMatch(dverseSrc, /dtunes_tracks\(\*\)/, 'dverseClient.js must not select dtunes_tracks(*)');
        assert.doesNotMatch(dverseSrc, /select\(\s*['"`]\*\s*,\s*dtunes_playlist_items/i, 'listPlaylists must not select * on dtunes_playlists');
        assert.match(dverseSrc, /SLIM_TRACK_SELECT/, 'dverseClient.js must define SLIM_TRACK_SELECT');
        assert.match(dverseSrc, /PLAYLIST_COLUMNS/, 'dverseClient.js must define PLAYLIST_COLUMNS');

        // listHistory must omit unused context column
        const listHistoryBlock = dverseSrc.match(/async function listHistory[\s\S]*?return \(data \|\| \[\]\)/);
        assert.ok(listHistoryBlock, 'listHistory should exist');
        assert.doesNotMatch(listHistoryBlock[0], /\bcontext\b/, 'listHistory must not project unused context column');

        // shareService must not project raw metadata blob
        const shareService = require(path.join(ROOT, 'lib/shareService.js'));
        assert.ok(shareService.SHARED_TRACK_SELECT, 'shareService must export SHARED_TRACK_SELECT');
        assert.doesNotMatch(shareService.SHARED_TRACK_SELECT, /(^|,)metadata(,|$)/, 'SHARED_TRACK_SELECT must not fetch full metadata JSONB');
        assert.doesNotMatch(shareSrc, /dtunes_tracks\([^)]*\bmetadata\b[^-]/, 'shareService must not select raw metadata column');

        // mapSupabasePlaylistRowToTracks supports projected year/meta_album/meta_duration
        const mapped = shareService.mapSupabasePlaylistRowToTracks({
            dtunes_playlist_items: [{
                position: 0,
                track_id: 'tr_1',
                dtunes_tracks: {
                    id: 'tr_1',
                    title: 'Midnight',
                    artist: 'Luna',
                    artwork_url: 'https://img.test/a.jpg',
                    stream_url: 'https://audio.test/a.mp4',
                    duration_sec: 0,
                    year: '2025',
                    meta_album: 'Night Sky',
                    meta_duration: '215'
                }
            }]
        });
        assert.equal(mapped.length, 1);
        assert.equal(mapped[0].year, '2025');
        assert.equal(mapped[0].album, 'Night Sky');
        assert.equal(mapped[0].duration, 215);
    });

    await t.test('songFromTrack strips arbitrary metadata blobs while preserving allowlisted year and language', () => {
        const { dverse } = loadDverseClientWithMock();
        const hugeBlob = 'x'.repeat(3000);
        const tracks = Array.from({ length: 1000 }, (_, i) => ({
            id: `track_${i}`,
            title: `Song ${i}`,
            artist: `Artist ${i}`,
            album: `Album ${i}`,
            duration_sec: 210,
            artwork_url: `https://c.saavncdn.com/${i}.jpg`,
            stream_url: `https://aac.saavncdn.com/${i}.mp4`,
            metadata: {
                year: '2024',
                language: 'hindi',
                downloadUrl: Array.from({ length: 5 }, (_, q) => ({ quality: `${q}`, url: hugeBlob })),
                artists: { primary: [{ name: 'Dup', bio: hugeBlob }] },
                rawPayload: hugeBlob
            }
        }));
        const songs = tracks.map((t) => dverse.dtunes.songFromTrack(t));
        assert.equal(songs[0].year, '2024');
        assert.equal(songs[0].language, 'hindi');
        assert.equal(songs[0].downloadUrl, undefined, 'songFromTrack must not spread downloadUrl');
        assert.equal(songs[0].rawPayload, undefined, 'songFromTrack must not spread arbitrary metadata keys');
        const serializedBytes = Buffer.byteLength(JSON.stringify(songs), 'utf8');
        assert.ok(serializedBytes < 400 * 1024, `1,000 songs serialized must be < 400 KB, got ${serializedBytes} bytes`);
    });

    await t.test('Realtime incremental delta sync updates likes/library/playlists without full-table queries and falls back cleanly', async () => {
        const env = createTestEnvironment();
        const sandbox = env.window;
        sandbox.window = sandbox;
        sandbox.document = env.document;
        sandbox.localStorage = env.localStorage;
        sandbox.sessionStorage = env.sessionStorage;
        sandbox.navigator = env.navigator;
        sandbox.console = console;
        sandbox.setTimeout = setTimeout;
        sandbox.clearTimeout = clearTimeout;

        let libraryListCalls = 0;
        let playlistRenderCalls = 0;
        let scheduledRenderCalls = 0;
        const listLikesOpts = [];
        const listLibraryOpts = [];
        const listPlaylistsOpts = [];

        sandbox.ui = {
            getCurrentView: () => 'library',
            renderLibraryLists: () => { libraryListCalls++; },
            renderPlaylists: () => { playlistRenderCalls++; },
            scheduleLibraryRender: (opts) => {
                scheduledRenderCalls++;
                if (opts?.playlists) playlistRenderCalls++;
                if (opts?.libraryLists) libraryListCalls++;
            }
        };
        sandbox.dverse = {
            dtunes: {
                listLikes: async (opts) => {
                    listLikesOpts.push(opts || null);
                    if (opts?.trackIds) {
                        return opts.trackIds.map((id) => ({ id, name: `Liked ${id}`, artist: 'A' }));
                    }
                    return [{ id: 'fallback_like', name: 'Fallback Like', artist: 'A' }];
                },
                listLibrary: async (opts) => {
                    listLibraryOpts.push(opts || null);
                    if (opts?.trackIds) {
                        return opts.trackIds.map((id) => ({ id, name: `Lib ${id}`, artist: 'A' }));
                    }
                    return [{ id: 'fallback_lib', name: 'Fallback Lib', artist: 'A' }];
                },
                listPlaylists: async (opts) => {
                    listPlaylistsOpts.push(opts || null);
                    if (opts?.playlistIds) {
                        return opts.playlistIds.map((pid) => ({
                            id: pid,
                            name: 'Road Trip',
                            style: { color: '#00f' },
                            songs: [{ id: 'p_song_1', name: 'Road Song', artist: 'B' }]
                        }));
                    }
                    return [{ id: 'pl-all', name: 'All Mix', style: null, songs: [] }];
                }
            }
        };

        const stateCode = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
        vm.runInNewContext(`${stateCode}\n;window.__state = state; window.__cloudLibrary = cloudLibrary;`, sandbox);
        const state = sandbox.__state;
        const cloudLibrary = sandbox.__cloudLibrary;
        cloudLibrary.session = { user: { id: 'u1' } };
        state.likedIds = [{ id: 'existing_1', name: 'Existing 1', artist: 'A' }];
        state.libraryIds = [{ id: 'lib_old', name: 'Lib Old', artist: 'A' }];
        state.playlists = {};
        state.playlistStyles = {};

        // 1. Incremental INSERT on dtunes_likes + DELETE on dtunes_library + INSERT on dtunes_playlist_items
        const events = new Map([
            ['dtunes_likes', [{ eventType: 'INSERT', new: { track_id: 'new_like_1' } }]],
            ['dtunes_library', [{ eventType: 'DELETE', old: { track_id: 'lib_old' } }]],
            ['dtunes_playlist_items', [{ eventType: 'INSERT', new: { playlist_id: 'pl-42', track_id: 'p_song_1' } }]]
        ]);
        await cloudLibrary.refreshRemoteSlices(new Set(['dtunes_likes', 'dtunes_library', 'dtunes_playlist_items']), events);

        assert.deepEqual(JSON.parse(JSON.stringify(listLikesOpts[0])), { trackIds: ['new_like_1'] }, 'dtunes_likes INSERT must fetch only the inserted trackId');
        assert.equal(listLibraryOpts.length, 0, 'dtunes_library DELETE must apply locally with 0 network reads');
        assert.deepEqual(JSON.parse(JSON.stringify(listPlaylistsOpts[0])), { playlistIds: ['pl-42'] }, 'dtunes_playlist_items INSERT must fetch only the affected playlistId');
        assert.equal(state.likedIds.some((s) => s.id === 'new_like_1'), true);
        assert.equal(state.libraryIds.length, 0);
        assert.ok(Array.isArray(state.playlists['Road Trip']));
        assert.equal(scheduledRenderCalls, 1, 'refreshRemoteSlices must coalesce all slice updates into a single library render pass');

        // 2. Incomplete DELETE payload (missing track_id) falls back to bounded slice refresh
        const badEvents = new Map([
            ['dtunes_likes', [{ eventType: 'DELETE', old: {} }]]
        ]);
        await cloudLibrary.refreshRemoteSlices(new Set(['dtunes_likes']), badEvents);
        assert.deepEqual(JSON.parse(JSON.stringify(listLikesOpts[1])), { limit: cloudLibrary.BOUNDED_SLICE_LIMIT }, 'Incomplete DELETE payload must fall back to bounded listLikes({ limit })');
    });
});

