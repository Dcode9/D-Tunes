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







});
