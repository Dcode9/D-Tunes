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

    await t.test('Migration 017_fix_atomic_sync_rpcs_rls.sql removes dtunes_tracks inserts while preserving SECURITY INVOKER and grants', () => {
        const sqlPath = path.join(ROOT, 'db/migrations/017_fix_atomic_sync_rpcs_rls.sql');
        assert.ok(fs.existsSync(sqlPath), '017_fix_atomic_sync_rpcs_rls.sql must exist');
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
        assert.deepEqual(JSON.parse(JSON.stringify(rpcCalls[0].params.p_style)), { color: '#ff0066' });

        // Second save with same tracks should hit session cache (0 additional register calls)
        await dverse.dtunes.savePlaylist('Road Trip', songs.slice(0, 3), null);
        assert.equal(registerBodies.length, 2, 'already-registered tracks should be served from session cache');
        assert.equal(rpcCalls.length, 2);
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
});
