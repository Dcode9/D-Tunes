'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.resolve(__dirname, '..');

function loadDverseClientWithMock({ fromHandler = null, session = null } = {}) {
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
        access_token: 'tok_albums_artists',
        refresh_token: 'ref_albums_artists',
        user: { id: '11111111-2222-4333-8444-555555555555', email: 'listener@d-verse.in' }
    };

    const channels = [];
    sandbox.supabase = {
        createClient: () => ({
            auth: {
                getSession: async () => ({ data: { session: activeSession }, error: null }),
                onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                signOut: async () => ({ error: null })
            },
            from: (table) => {
                if (fromHandler) return fromHandler(table);
                throw new Error(`Unexpected table: ${table}`);
            },
            channel: (name) => {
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
    return { sandbox, dverse: sandbox.dverse, channels, activeSession };
}

function loadAppScripts(scripts, extraGlobals = {}) {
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
    sandbox.setInterval = setInterval;
    sandbox.clearInterval = clearInterval;
    sandbox.URL = URL;
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.HTMLElement = class {};
    sandbox.HTMLImageElement = class {};
    sandbox.location = { origin: 'https://tunes.d-verse.in', pathname: '/', search: '', hash: '', href: 'https://tunes.d-verse.in/' };
    sandbox.updateMarquees = () => {};
    sandbox.primeNextTrack = () => {};
    sandbox.persist = { save: () => {}, apply: () => {}, snapshot: () => null };
    sandbox.homeView = {
        renderRecentlyPlayed: () => {},
        renderDiscoverSection: () => {},
        generateQuickPicks: () => {},
        loadGeneratedPlaylist: () => {}
    };
    sandbox.offlineStore = {
        usage: () => ({ count: 0, bytes: 0 }),
        formatBytes: () => '0 B',
        list: async () => [],
        isDownloaded: () => false,
        supported: () => false
    };
    sandbox.songStore = (() => {
        const map = new Map();
        let seq = 1;
        return {
            add: (item) => { const k = `s_${seq++}`; map.set(k, item); return k; },
            get: (k) => map.get(k) || null,
            clear: () => map.clear()
        };
    })();
    sandbox.player = {
        isLiked: () => false,
        isInLibrary: () => false,
        likeSong: () => {},
        addToLibrary: () => {},
        addNext: () => {},
        addToQueue: () => {},
        playDirect: () => {},
        addAlbumNext: () => {},
        addAlbumToQueue: () => {}
    };
    sandbox.JIOSAAVN_API = 'https://api.example.test';
    Object.assign(sandbox, extraGlobals);

    const ctx = vm.createContext(sandbox);
    for (const rel of scripts) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        vm.runInContext(src, ctx, { filename: rel });
    }
    return { env, sandbox, ctx };
}

test('Saved Albums & Followed Artists End-to-End Suite', async (t) => {
    await t.test('Migration 016 defines idempotent tables, composite PKs, RLS policies, and realtime publication', () => {
        const sqlPath = path.join(ROOT, 'db/migrations/016_saved_albums_and_followed_artists.sql');
        assert.ok(fs.existsSync(sqlPath), '016_saved_albums_and_followed_artists.sql must exist');
        const sql = fs.readFileSync(sqlPath, 'utf8');

        assert.match(sql, /create table if not exists public\.dtunes_saved_albums/i);
        assert.match(sql, /primary key \(user_id, album_id\)/i);
        assert.match(sql, /title text not null/i);
        assert.match(sql, /artwork_url text/i);
        assert.match(sql, /track_count integer/i);

        assert.match(sql, /create table if not exists public\.dtunes_followed_artists/i);
        assert.match(sql, /primary key \(user_id, artist_id\)/i);
        assert.match(sql, /name text not null/i);

        assert.match(sql, /alter table public\.dtunes_saved_albums enable row level security/i);
        assert.match(sql, /alter table public\.dtunes_followed_artists enable row level security/i);
        assert.match(sql, /auth\.uid\(\) = user_id/i);
        assert.match(sql, /pg_policies/i);
        assert.match(sql, /supabase_realtime/i);
        assert.match(sql, /replica identity full/i);
    });

    await t.test('dverseClient supports saved albums and followed artists CRUD, batch upserts, and realtime subscriptions', async () => {
        const ops = [];
        const storedAlbums = [
            {
                album_id: 'alb-1',
                title: 'Midnight Echoes',
                artist: 'Aria Vance',
                artwork_url: 'https://cdn.example.com/alb1.jpg',
                year: '2024',
                track_count: 10,
                created_at: '2026-12-18T10:00:00Z'
            }
        ];
        const storedArtists = [
            {
                artist_id: 'art-459320',
                name: 'Arijit Singh',
                artwork_url: 'https://cdn.example.com/arijit.jpg',
                created_at: '2026-12-18T10:00:00Z'
            }
        ];

        const { dverse, channels } = loadDverseClientWithMock({
            fromHandler: (table) => ({
                select: (cols) => ({
                    eq: (col, val) => ({
                        order: async () => {
                            ops.push({ op: 'select', table, cols, col, val });
                            if (table === 'dtunes_saved_albums') return { data: storedAlbums, error: null };
                            if (table === 'dtunes_followed_artists') return { data: storedArtists, error: null };
                            return { data: [], error: null };
                        }
                    })
                }),
                upsert: async (payload, opts) => {
                    ops.push({ op: 'upsert', table, payload, opts });
                    return { error: null };
                },
                delete: () => ({
                    eq: (col1, val1) => ({
                        eq: async (col2, val2) => {
                            ops.push({ op: 'delete', table, filters: { [col1]: val1, [col2]: val2 } });
                            return { error: null };
                        }
                    })
                })
            })
        });

        await dverse.getSession();

        const albums = await dverse.dtunes.listSavedAlbums();
        assert.equal(albums.length, 1);
        assert.equal(albums[0].id, 'alb-1');
        assert.equal(albums[0].title, 'Midnight Echoes');
        assert.equal(albums[0].trackCount, 10);

        const artists = await dverse.dtunes.listFollowedArtists();
        assert.equal(artists.length, 1);
        assert.equal(artists[0].id, 'art-459320');
        assert.equal(artists[0].name, 'Arijit Singh');

        await dverse.dtunes.setSavedAlbum({ id: 'alb-2', title: 'Solar Drift', artist: 'Kian Rao', year: '2025', trackCount: 8 }, true);
        await dverse.dtunes.setSavedAlbum({ id: 'alb-2' }, false);
        await dverse.dtunes.setSavedAlbumsBatch([
            { id: 'alb-3', title: 'Velvet Horizon', artist: 'Neon Pulse' },
            { id: 'alb-3', title: 'Duplicate Ignored', artist: 'Neon Pulse' }
        ]);

        await dverse.dtunes.setFollowedArtist({ id: 'art-2', name: 'Neon Pulse', img: 'https://cdn.example.com/np.jpg' }, true);
        await dverse.dtunes.setFollowedArtist({ id: 'art-2' }, false);
        await dverse.dtunes.setFollowedArtistsBatch([
            { id: 'art-3', name: 'Kian Rao' },
            { id: 'art-3', name: 'Kian Rao' }
        ]);

        const batchAlbumOp = ops.find((o) => o.op === 'upsert' && o.table === 'dtunes_saved_albums' && Array.isArray(o.payload));
        assert.ok(batchAlbumOp, 'setSavedAlbumsBatch must upsert an array');
        assert.equal(batchAlbumOp.payload.length, 1, 'setSavedAlbumsBatch must deduplicate by album_id');

        const batchArtistOp = ops.find((o) => o.op === 'upsert' && o.table === 'dtunes_followed_artists' && Array.isArray(o.payload));
        assert.ok(batchArtistOp, 'setFollowedArtistsBatch must upsert an array');
        assert.equal(batchArtistOp.payload.length, 1, 'setFollowedArtistsBatch must deduplicate by artist_id');

        const deleteAlbumOp = ops.find((o) => o.op === 'delete' && o.table === 'dtunes_saved_albums');
        assert.equal(deleteAlbumOp.filters.album_id, 'alb-2');

        const deleteArtistOp = ops.find((o) => o.op === 'delete' && o.table === 'dtunes_followed_artists');
        assert.equal(deleteArtistOp.filters.artist_id, 'art-2');

        const ch = dverse.subscribeToCloud(() => {});
        assert.ok(ch, 'subscribeToCloud must return a channel');
        const subscribedTables = channels[0].listeners.map((l) => l.filter.table);
        assert.ok(subscribedTables.includes('dtunes_saved_albums'), 'subscribeToCloud must include dtunes_saved_albums');
        assert.ok(subscribedTables.includes('dtunes_followed_artists'), 'subscribeToCloud must include dtunes_followed_artists');
        ch.unsubscribe();
    });

    await t.test('cloudLibrary merges guest saved albums & followed artists, syncs realtime slices, and purges on signOut', async () => {
        const pushedAlbums = [];
        const pushedArtists = [];
        let remoteAlbums = [
            { id: 'alb-remote', title: 'Remote Album', artist: 'Cloud Artist', img: 'https://cdn.example.com/r.jpg', year: '2024', type: 'album' }
        ];
        let remoteArtists = [
            { id: 'art-459320', name: 'Arijit Singh', img: 'https://cdn.example.com/a.jpg', type: 'artist' }
        ];

        const { sandbox, env } = loadAppScripts(['src/js/utils.js', 'src/js/state.js'], {
            ui: {
                updateProfileUI: () => {},
                renderPlaylists: () => {},
                renderLibraryLists: () => {},
                renderQueue: () => {},
                renderHistory: () => {},
                updatePlayBtn: () => {},
                setPlayerLoading: () => {},
                switchView: () => {},
                showToast: () => {},
                syncActiveAlbumSaveButton: () => {},
                syncActiveArtistFollowButton: () => {}
            }
        });

        // Guest collects local albums and artists (including a legacy name-only duplicate of Arijit Singh)
        sandbox.state.savedAlbums = [
            { id: 'alb-guest-1', title: 'Guest Album 1', artist: 'Indie', year: '2025', type: 'album' },
            { id: 'alb-remote', title: 'Remote Album', artist: 'Cloud Artist', year: '2024', type: 'album' }
        ];
        sandbox.state.likedArtists = [
            { id: 'Arijit Singh', name: 'Arijit Singh', type: 'artist' },
            { id: 'art-guest-1', name: 'Kian Rao', type: 'artist' }
        ];

        const snap = sandbox.cloudLibrary.captureLocalSnapshot();
        assert.equal(snap.savedAlbums.length, 2);
        assert.equal(snap.likedArtists.length, 2);
        assert.equal(sandbox.cloudLibrary.snapshotHasContent(snap), true);
        assert.ok(sandbox.cloudLibrary.snapshotFingerprint(snap).includes('alb-guest-1'));

        sandbox.window.dverse = {
            isConfigured: true,
            getSession: async () => ({ user: { id: 'u-1', email: 'guest@d-verse.in' } }),
            signOut: async () => {},
            listRecentSearches: async () => [],
            dtunes: {
                listHistory: async () => [],
                listLikes: async () => [],
                listLibrary: async () => [],
                listPlaylists: async () => [],
                getPlaybackState: async () => null,
                fetchProfile: async () => ({ id: 'u-1', display_name: 'Listener', avatar_url: '' }),
                updateProfile: async () => {},
                listSavedAlbums: async () => remoteAlbums,
                listFollowedArtists: async () => remoteArtists,
                setSavedAlbumsBatch: async (items) => { pushedAlbums.push(...items); },
                setFollowedArtistsBatch: async (items) => { pushedArtists.push(...items); }
            }
        };

        sandbox.cloudLibrary.session = { user: { id: 'u-1', email: 'guest@d-verse.in' } };
        await sandbox.cloudLibrary.load();

        // Merged without duplicates, legacy 'Arijit Singh' deduplicated in favor of canonical 'art-459320'
        assert.deepEqual(Array.from(sandbox.state.savedAlbums, (a) => a.id).sort(), ['alb-guest-1', 'alb-remote']);
        assert.deepEqual(Array.from(sandbox.state.likedArtists, (a) => a.id).sort(), ['art-459320', 'art-guest-1']);

        // Only new local items pushed via batch helpers
        assert.deepEqual(Array.from(pushedAlbums, (a) => a.id), ['alb-guest-1']);
        assert.deepEqual(Array.from(pushedArtists, (a) => a.id), ['art-guest-1']);

        // Realtime removal from another device updates state via refreshRemoteSlices
        remoteAlbums = [];
        remoteArtists = [{ id: 'art-guest-1', name: 'Kian Rao', type: 'artist' }];
        await sandbox.cloudLibrary.refreshRemoteSlices(new Set(['dtunes_saved_albums', 'dtunes_followed_artists']));
        assert.equal(sandbox.state.savedAlbums.length, 0);
        assert.deepEqual(Array.from(sandbox.state.likedArtists, (a) => a.id), ['art-guest-1']);

        // Sign out clears savedAlbums and likedArtists from memory and storage
        sandbox.state.savedAlbums = [{ id: 'alb-x', title: 'X', type: 'album' }];
        env.localStorage.setItem('savedAlbums', JSON.stringify(sandbox.state.savedAlbums));
        await sandbox.cloudLibrary.signOutAndPurgeAll();
        assert.equal(sandbox.state.savedAlbums.length, 0);
        assert.equal(sandbox.state.likedArtists.length, 0);
        assert.equal(env.localStorage.getItem('savedAlbums'), null);
        assert.equal(env.localStorage.getItem('likedArtists'), null);
    });

    await t.test('UI toggleAlbumSave, openAlbum artist fallback, openArtist canonical ID, filterLibraryContent, and context menu', async () => {
        const cloudCalls = [];
        const { sandbox, env, ctx } = loadAppScripts(
            ['src/js/utils.js', 'src/js/api.js', 'src/js/state.js', 'src/js/context-menu.js', 'src/js/ui.js'],
            {}
        );

        // Build minimal DOM elements used by UI and context menu
        const ids = [
            'view-album', 'view-artist', 'view-library',
            'album-view-title', 'album-view-artist', 'album-view-meta', 'album-view-art', 'album-hero-ambient',
            'album-songs-list', 'album-save-btn', 'album-save-text', 'album-save-icon', 'album-play-all', 'album-play-next', 'album-add-queue',
            'artist-view-name', 'artist-view-subtitle', 'artist-view-avatar', 'artist-hero-bg',
            'artist-top-songs-list', 'artist-albums-grid', 'artist-follow-btn', 'artist-follow-text', 'artist-play-all', 'artist-add-queue',
            'library-saved-albums', 'full-albums-grid', 'library-albums-sync-status', 'lib-count-albums', 'section-albums-count', 'library-stats-text',
            'library-tab-content-albums', 'library-filter-input',
            'context-menu', 'cm-song-options', 'cm-playlist-options',
            'cm-play-next', 'cm-add-queue', 'cm-add-playlist', 'cm-like-song', 'cm-like-song-label',
            'cm-add-library', 'cm-add-library-label', 'cm-save-album', 'cm-save-album-label',
            'cm-pl-play', 'cm-pl-delete'
        ];
        ids.forEach((id) => env.document.getElementById(id));
        const mainContainer = env.document.getElementById('main-container');
        if (mainContainer) mainContainer.scrollTo = () => {};

        // Patch cloudLibrary write methods to capture calls
        sandbox.cloudLibrary.session = { user: { id: 'u-1' } };
        sandbox.cloudLibrary.setSavedAlbum = (album, saved) => cloudCalls.push({ fn: 'setSavedAlbum', id: album.id, saved });
        sandbox.cloudLibrary.setFollowedArtist = (artist, followed) => cloudCalls.push({ fn: 'setFollowedArtist', id: artist.id, followed });

        // 1. safeArtUrl & safeArtAttr
        assert.equal(sandbox.ui.safeArtUrl('http://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
        assert.equal(sandbox.ui.safeArtUrl(''), 'DTunes.svg');
        assert.equal(sandbox.ui.safeArtAttr('https://cdn.example.com/a.jpg?x=1&y=2'), 'https://cdn.example.com/a.jpg?x=1&amp;y=2');
        assert.equal(sandbox.ui.safeArtAttr('https://cdn.example.com/a.jpg?x=1&y="2"'), 'DTunes.svg');

        // 2. openAlbum wires Save Album button and artist header fallback when artistId is empty
        sandbox.jiosaavnAPI.fetchWithRetry = async (url) => {
            if (url.includes('/albums?id=alb-101')) {
                return {
                    data: {
                        id: 'alb-101',
                        name: 'Midnight Echoes',
                        primaryArtists: 'Aria Vance, Neon Pulse',
                        artistId: '',
                        year: '2024',
                        image: [{ url: 'http://cdn.example.com/midnight.jpg' }],
                        songs: [{ id: 'tr-1', name: 'Echoes', duration: 210, album: { id: 'alb-101', name: 'Midnight Echoes' } }]
                    }
                };
            }
            if (url.includes('/search/artists?query=Aria%20Vance')) {
                return { data: { results: [{ id: 'art-999', name: 'Aria Vance' }] } };
            }
            if (url.includes('/artists?id=art-999')) {
                return {
                    data: {
                        id: 'art-999',
                        name: 'Aria Vance',
                        image: [{ url: 'https://cdn.example.com/aria.jpg' }],
                        topSongs: [],
                        topAlbums: []
                    }
                };
            }
            return { data: {} };
        };

        await sandbox.ui.openAlbum('alb-101');
        assert.equal(env.document.getElementById('album-save-text').textContent, 'Save Album');

        // Click Save Album
        env.document.getElementById('album-save-btn').onclick();
        assert.equal(sandbox.ui.isAlbumSaved('alb-101'), true);
        assert.equal(env.document.getElementById('album-save-text').textContent, 'Saved');
        assert.equal(String(env.document.getElementById('lib-count-albums').textContent), '1');
        assert.ok(env.document.getElementById('full-albums-grid').innerHTML.includes('Midnight Echoes'));
        assert.ok(cloudCalls.some((c) => c.fn === 'setSavedAlbum' && c.id === 'alb-101' && c.saved === true));

        // Clicking album artist header without artistId falls back to openArtist('', 'Aria Vance')
        // and resolves canonical resolvedArtistId ('art-999')
        sandbox.state.likedArtists = [{ id: 'art-999', name: 'Aria Vance', type: 'artist' }];
        const openArtistPromise = env.document.getElementById('album-view-artist').onclick();
        // Wait a tick for async openArtist to resolve
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(env.document.getElementById('artist-view-name').textContent, 'Aria Vance');
        assert.equal(env.document.getElementById('artist-follow-text').textContent, 'Following');

        // Unfollow and re-follow stores canonical resolvedArtistId ('art-999'), not raw name
        env.document.getElementById('artist-follow-btn').onclick();
        assert.equal(sandbox.state.likedArtists.length, 0);
        assert.equal(env.document.getElementById('artist-follow-text').textContent, 'Follow');
        env.document.getElementById('artist-follow-btn').onclick();
        assert.equal(sandbox.state.likedArtists.length, 1);
        assert.equal(sandbox.state.likedArtists[0].id, 'art-999');
        assert.ok(cloudCalls.some((c) => c.fn === 'setFollowedArtist' && c.id === 'art-999' && c.followed === true));

        // 3. Context menu Save Album / Remove Saved Album
        const ctxMenu = vm.runInContext('ctxMenu', ctx);
        ctxMenu.init();
        const sidWithAlbum = sandbox.songStore.add({ id: 'tr-1', name: 'Echoes', artist: 'Aria Vance', album: 'Midnight Echoes', albumId: 'alb-101' });
        ctxMenu.showSong({ clientX: 50, clientY: 50 }, sidWithAlbum);
        assert.equal(env.document.getElementById('cm-save-album-label').textContent, 'Remove Saved Album');
        env.document.getElementById('cm-save-album').onclick();
        assert.equal(sandbox.ui.isAlbumSaved('alb-101'), false);

        const sidNoAlbum = sandbox.songStore.add({ id: 'tr-2', name: 'Standalone', artist: 'Solo' });
        ctxMenu.showSong({ clientX: 50, clientY: 50 }, sidNoAlbum);
        assert.equal(env.document.getElementById('cm-save-album').classList.contains('hidden'), true);

        // 4. filterLibraryContent on Albums tab
        const card1 = { textContent: 'Midnight Echoes Aria Vance 2024', style: { display: '' } };
        const card2 = { textContent: 'Solar Drift Kian Rao 2025', style: { display: '' } };
        const albumsPanel = env.document.getElementById('library-tab-content-albums');
        albumsPanel.querySelectorAll = () => [card1, card2];
        sandbox.ui.activeLibraryTab = 'albums';
        sandbox.ui.filterLibraryContent('kian');
        assert.equal(card1.style.display, 'none');
        assert.equal(card2.style.display, '');
        sandbox.ui.filterLibraryContent('');
        assert.equal(card1.style.display, '');
        assert.equal(card2.style.display, '');
    });
});
