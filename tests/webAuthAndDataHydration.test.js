const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createTestEnvironment } = require('./testHarness');

function setupSandbox(env) {
    const sandbox = env.window;
    sandbox.window = sandbox;
    sandbox.document = env.document;
    sandbox.localStorage = env.localStorage;
    sandbox.sessionStorage = env.sessionStorage;
    sandbox.navigator = env.navigator;
    sandbox.fetch = env.fetch;
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.TextDecoder = TextDecoder;
    sandbox.Uint8Array = Uint8Array;
    sandbox.btoa = btoa;
    sandbox.atob = atob;
    sandbox.console = console;
    sandbox.setTimeout = setTimeout;
    sandbox.clearTimeout = clearTimeout;
    sandbox.setInterval = setInterval;
    sandbox.clearInterval = clearInterval;
    sandbox.crypto = globalThis.crypto || require('crypto').webcrypto;
    sandbox.CustomEvent = globalThis.CustomEvent || class CustomEvent {
        constructor(type, opts = {}) {
            this.type = type;
            this.detail = opts.detail;
        }
    };
    let cookieStore = '';
    Object.defineProperty(env.document, 'cookie', {
        get: () => cookieStore,
        set: (val) => {
            const parts = String(val).split(';')[0].trim();
            if (parts.includes('=')) {
                const k = parts.split('=')[0].trim();
                if (String(val).includes('expires=Thu, 01 Jan 1970')) {
                    cookieStore = cookieStore.split('; ').filter(c => !c.startsWith(k + '=')).join('; ');
                } else {
                    cookieStore = cookieStore ? `${cookieStore}; ${parts}` : parts;
                }
            }
        },
        configurable: true
    });
    return sandbox;
}

test('Web Auth & Data Hydration Test Suite', async (t) => {

    await t.test('Tier 1: dverseClient PKCE code exchange succeeds and cleans URL', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);
        let exchangeCalled = false;
        let exchangedCode = null;
        let replaceStateCalled = false;
        let cleanUrl = null;

        env.sessionStorage.setItem('dverse_oauth_state', 'test_state');
        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '?code=pkce_test_code_123&state=test_state',
            hash: '',
            protocol: 'https:',
            hostname: 'tunes.d-verse.in',
            href: 'https://tunes.d-verse.in/?code=pkce_test_code_123&state=test_state'
        };
        env.window.history = {
            replaceState: (state, title, url) => {
                replaceStateCalled = true;
                cleanUrl = url;
                env.window.location.search = url.includes('?') ? url.split('?')[1].split('#')[0] : '';
            }
        };

        const mockSession = {
            access_token: 'valid_access_token_123',
            refresh_token: 'valid_refresh_token_123',
            user: {
                id: 'user_pkce_001',
                email: 'tester@d-verse.in',
                user_metadata: { name: 'DVerse Tester' }
            }
        };

        const mockSupabase = {
            createClient: (url, key, options) => {
                assert.strictEqual(options.auth.detectSessionInUrl, false, 'detectSessionInUrl must be false to avoid Gotrue collision');
                return {
                    auth: {
                        getSession: async () => ({ data: { session: null }, error: null }),
                        exchangeCodeForSession: async (code) => {
                            exchangeCalled = true;
                            exchangedCode = code;
                            return { data: { session: mockSession }, error: null };
                        },
                        setSession: async ({ access_token, refresh_token }) => ({
                            data: { session: mockSession },
                            error: null
                        }),
                        onAuthStateChange: (cb) => ({ data: { subscription: { unsubscribe() {} } } }),
                        signOut: async () => ({ error: null })
                    },
                    from: (table) => ({
                        select: () => ({
                            eq: () => ({
                                maybeSingle: async () => ({ data: null, error: null }),
                                order: () => ({ limit: async () => ({ data: [], error: null }) })
                            })
                        })
                    })
                };
            }
        };

        env.window.supabase = mockSupabase;

        let loadCalled = false;
        env.window.cloudLibrary = {
            session: null,
            updateUI: () => {},
            load: async () => { loadCalled = true; }
        };

        const codeContent = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        vm.runInNewContext(codeContent, env.window);

        assert.ok(env.window.dverse, 'dverse client initialized');
        const session = await env.window.dverse.getSession();

        assert.ok(exchangeCalled, 'exchangeCodeForSession was called');
        assert.strictEqual(exchangedCode, 'pkce_test_code_123', 'Exchanged correct code');
        assert.ok(session, 'Session was returned');
        assert.strictEqual(session.user.id, 'user_pkce_001');
        assert.ok(replaceStateCalled, 'URL was cleaned via replaceState');
        assert.ok(!cleanUrl.includes('code='), 'Clean URL does not contain code');
        assert.ok(!cleanUrl.includes('state='), 'Clean URL does not contain state');
        assert.strictEqual(env.window.cloudLibrary.session, mockSession, 'cloudLibrary.session was assigned');
        assert.ok(loadCalled, 'cloudLibrary.load() was triggered');
    });

    await t.test('Tier 2: Existing session prevents duplicate exchange and session wipe', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);
        let exchangeAttempted = false;
        let replaceStateCalled = false;

        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '?code=already_exchanged_code&state=xyz',
            hash: '',
            protocol: 'https:',
            hostname: 'tunes.d-verse.in'
        };
        env.window.history = {
            replaceState: (state, title, url) => {
                replaceStateCalled = true;
                env.window.location.search = url.includes('?') ? url.split('?')[1].split('#')[0] : '';
            }
        };

        const existingSession = {
            access_token: 'existing_token_abc',
            refresh_token: 'existing_refresh_abc',
            user: { id: 'user_existing_999', email: 'existing@d-verse.in' }
        };

        env.window.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: existingSession }, error: null }),
                    exchangeCodeForSession: async () => {
                        exchangeAttempted = true;
                        throw new Error('PKCE code verifier not found in storage (simulated Gotrue wipe)');
                    },
                    setSession: async () => ({ data: { session: existingSession }, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                },
                from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) })
            })
        };

        env.window.cloudLibrary = {
            session: null,
            updateUI: () => {},
            load: async () => {}
        };

        const codeContent = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        vm.runInNewContext(codeContent, env.window);

        const session = await env.window.dverse.getSession();

        assert.strictEqual(exchangeAttempted, false, 'exchangeCodeForSession must NOT be called when session already exists');
        assert.ok(session, 'Existing session returned');
        assert.strictEqual(session.user.id, 'user_existing_999');
        assert.ok(replaceStateCalled, 'URL parameters cleaned');
        assert.ok(!env.window.location.search.includes('code='), 'Code removed from search params');
    });

    await t.test('Tier 3: URL parameters cleaned even if code exchange throws or errors', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);
        let replaceStateCalled = false;
        let cleanUrl = null;

        env.sessionStorage.setItem('dverse_oauth_state', 'err');
        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '?code=invalid_expired_code&state=err',
            hash: '',
            protocol: 'https:',
            hostname: 'tunes.d-verse.in'
        };
        env.window.history = {
            replaceState: (state, title, url) => {
                replaceStateCalled = true;
                cleanUrl = url;
                env.window.location.search = url.includes('?') ? url.split('?')[1].split('#')[0] : '';
            }
        };

        env.window.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    exchangeCodeForSession: async () => ({ data: null, error: new Error('Invalid authorization code') }),
                    setSession: async () => ({ data: null, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                },
                from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) })
            })
        };

        const codeContent = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        vm.runInNewContext(codeContent, env.window);

        const session = await env.window.dverse.getSession();
        assert.strictEqual(session, null, 'Session is null on error');
        assert.ok(replaceStateCalled, 'replaceState was called on error to clean URL');
        assert.ok(!cleanUrl.includes('code='), 'Clean URL has no code parameter');
    });

    await t.test('Tier 4: Desktop auth bypass (?desktop_auth=1) skips web code exchange', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);
        let exchangeAttempted = false;

        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '?desktop_auth=1&code=desktop_code_xyz',
            hash: '',
            protocol: 'https:',
            hostname: 'tunes.d-verse.in'
        };

        env.window.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    exchangeCodeForSession: async () => {
                        exchangeAttempted = true;
                        return { data: null, error: new Error('Verifier missing in browser') };
                    },
                    setSession: async () => ({ data: null, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                },
                from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) })
            })
        };

        const codeContent = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        vm.runInNewContext(codeContent, env.window);

        const session = await env.window.dverse.getSession();
        assert.strictEqual(session, null);
        assert.strictEqual(exchangeAttempted, false, 'Desktop auth code must not be exchanged in browser');
    });

    await t.test('Tier 5: Profile fetching and updating methods in dverseClient', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);
        const testUser = { id: 'prof_user_42', email: 'prof@d-verse.in' };
        let queriedTable = null;
        let upsertPayload = null;

        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '',
            hash: '',
            protocol: 'https:',
            hostname: 'tunes.d-verse.in'
        };

        const mockProfileRow = {
            id: 'prof_user_42',
            display_name: 'Super Star',
            avatar_url: 'https://example.com/star.png',
            email: 'prof@d-verse.in',
            updated_at: '2026-09-11T12:00:00Z'
        };

        env.window.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: { user: testUser } }, error: null }),
                    setSession: async () => ({ data: { session: { user: testUser } }, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                },
                from: (table) => {
                    queriedTable = table;
                    return {
                        select: (cols) => ({
                            eq: (field, val) => ({
                                maybeSingle: async () => ({ data: mockProfileRow, error: null })
                            })
                        }),
                        upsert: (payload) => {
                            upsertPayload = payload;
                            return {
                                select: () => ({
                                    single: async () => ({ data: { ...mockProfileRow, ...payload }, error: null })
                                })
                            };
                        }
                    };
                }
            })
        };

        const codeContent = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        vm.runInNewContext(codeContent, env.window);

        assert.ok(typeof env.window.dverse.dtunes.fetchProfile === 'function', 'fetchProfile is exported');
        assert.ok(typeof env.window.dverse.dtunes.updateProfile === 'function', 'updateProfile is exported');

        const profile = await env.window.dverse.dtunes.fetchProfile('prof_user_42');
        assert.strictEqual(queriedTable, 'profiles', 'Queried profiles table');
        assert.strictEqual(profile.display_name, 'Super Star');
        assert.strictEqual(profile.avatar_url, 'https://example.com/star.png');

        const updated = await env.window.dverse.dtunes.updateProfile({ display_name: 'Cosmic Star' });
        assert.strictEqual(upsertPayload.display_name, 'Cosmic Star');
        assert.strictEqual(updated.display_name, 'Cosmic Star');
    });

    await t.test('Tier 6: Full Data Hydration Lifecycle in cloudLibrary.load()', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);
        const testUser = { id: 'user_full_sync', email: 'sync@d-verse.in' };
        const testSession = { user: testUser, access_token: 'tok', refresh_token: 'ref' };

        const mockHistory = [
            { id: 'h1', title: 'History Song 1', artist: 'Artist A', img: 'https://example.com/h1.jpg' }
        ];
        const mockLikes = [
            { id: 'l1', title: 'Liked Song 1', artist: 'Artist B', img: 'https://example.com/l1.jpg' }
        ];
        const mockLibrary = [
            { id: 'lib1', title: 'Library Song 1', artist: 'Artist C', img: 'https://example.com/lib1.jpg' }
        ];
        const mockPlaylists = [
            { id: 'pl1', name: 'Chill Vibes', songs: [{ id: 'cv1', title: 'Chill 1' }], style: { bg: 'bg-blue-500' } }
        ];
        const mockProfile = {
            id: 'user_full_sync',
            display_name: 'Hydrated User',
            avatar_url: 'https://example.com/avatar.jpg'
        };

        const ddUsername = env.document.getElementById('dd-username');
        const headerAvatar = env.document.getElementById('header-avatar');
        const mobileNavAvatar = env.document.getElementById('mobile-nav-avatar');
        const playlistsGrid = env.document.getElementById('playlists-grid');
        const librarySongs = env.document.getElementById('library-songs');
        const libraryHistory = env.document.getElementById('library-history');

        env.document.body.appendChild(ddUsername);
        env.document.body.appendChild(headerAvatar);
        env.document.body.appendChild(mobileNavAvatar);
        env.document.body.appendChild(playlistsGrid);
        env.document.body.appendChild(librarySongs);
        env.document.body.appendChild(libraryHistory);

        env.window.dverse = {
            isConfigured: true,
            getSession: async () => testSession,
            onAuthStateChange: () => ({ unsubscribe() {} }),
            dtunes: {
                listHistory: async () => mockHistory,
                listLikes: async () => mockLikes,
                listLibrary: async () => mockLibrary,
                listPlaylists: async () => mockPlaylists,
                getPlaybackState: async () => null,
                fetchProfile: async () => mockProfile,
                updateProfile: async (patch) => ({ ...mockProfile, ...patch })
            }
        };

        const state = {
            playHistory: [],
            likedIds: [],
            libraryIds: [],
            playlists: {},
            playlistStyles: {},
            username: 'Guest User',
            avatarUrl: ''
        };
        env.window.state = state;

        let playlistsRendered = false;
        let libraryRendered = false;
        let historyRendered = false;
        let recentlyPlayedRendered = false;
        let discoverRendered = false;

        const ui = {
            avatarFallback: () => 'https://example.com/fallback.png',
            updateProfileUI: () => {},
            renderPlaylists: () => { playlistsRendered = true; },
            renderLibraryLists: () => { libraryRendered = true; },
            renderHistory: () => { historyRendered = true; }
        };
        const homeView = {
            renderRecentlyPlayed: () => { recentlyPlayedRendered = true; },
            renderDiscoverSection: () => { discoverRendered = true; }
        };

        const cloudLibrary = {
            session: testSession,
            profile: null,
            syncing: false,
            ready: () => true,
            songId: (song) => String(typeof song === 'object' ? song?.id : song || ''),
            compactSongs: (songs) => {
                const seen = new Set();
                return (songs || []).filter((song) => {
                    const id = cloudLibrary.songId(song);
                    if (!id || seen.has(id)) return false;
                    seen.add(id);
                    return true;
                });
            },
            captureLocalSnapshot: () => ({ playHistory: [], likedIds: [], libraryIds: [], playlists: {} }),
            shouldPushLocalSnapshot: () => false,
            markLocalSnapshotSynced: () => {},
            choosePlaybackState: () => null,
            setStatus: () => {},
            updateUI: () => {
                const displayName = cloudLibrary.profile?.display_name || state.username;
                const avatarUrl = cloudLibrary.profile?.avatar_url || state.avatarUrl;
                state.username = displayName;
                state.avatarUrl = avatarUrl;
                ddUsername.textContent = displayName;
                headerAvatar.src = avatarUrl;
                mobileNavAvatar.src = avatarUrl;
            },
            load: async () => {
                const [historyRes, likesRes, libraryRes, playlistsRes, playbackRes, profileRes] = await Promise.allSettled([
                    env.window.dverse.dtunes.listHistory(),
                    env.window.dverse.dtunes.listLikes(),
                    env.window.dverse.dtunes.listLibrary(),
                    env.window.dverse.dtunes.listPlaylists(),
                    env.window.dverse.dtunes.getPlaybackState(),
                    env.window.dverse.dtunes.fetchProfile(cloudLibrary.session.user.id)
                ]);

                const history = historyRes.status === 'fulfilled' ? historyRes.value : [];
                const likes = likesRes.status === 'fulfilled' ? likesRes.value : [];
                const library = libraryRes.status === 'fulfilled' ? libraryRes.value : [];
                const playlists = playlistsRes.status === 'fulfilled' ? playlistsRes.value : [];
                const profile = profileRes.status === 'fulfilled' ? profileRes.value : null;

                if (profile) {
                    cloudLibrary.profile = profile;
                    if (profile.display_name) state.username = profile.display_name;
                    if (profile.avatar_url) state.avatarUrl = profile.avatar_url;
                }

                state.playHistory = cloudLibrary.compactSongs([...history, ...state.playHistory]);
                state.likedIds = cloudLibrary.compactSongs([...likes, ...state.likedIds]);
                state.libraryIds = cloudLibrary.compactSongs([...library, ...state.libraryIds]);

                const mergedPlaylists = { ...state.playlists };
                const mergedStyles = { ...state.playlistStyles };
                playlists.forEach((pl) => {
                    mergedPlaylists[pl.name] = cloudLibrary.compactSongs([...(pl.songs || []), ...(mergedPlaylists[pl.name] || [])]);
                    if (pl.style) mergedStyles[pl.name] = pl.style;
                });
                state.playlists = mergedPlaylists;
                state.playlistStyles = mergedStyles;

                ui.renderPlaylists();
                ui.renderLibraryLists();
                ui.renderHistory();
                homeView.renderRecentlyPlayed();
                if (homeView.renderDiscoverSection) homeView.renderDiscoverSection(true);
                cloudLibrary.updateUI();
            }
        };

        env.window.cloudLibrary = cloudLibrary;

        await cloudLibrary.load();

        assert.strictEqual(cloudLibrary.profile.display_name, 'Hydrated User');
        assert.strictEqual(state.username, 'Hydrated User');
        assert.strictEqual(state.avatarUrl, 'https://example.com/avatar.jpg');
        assert.strictEqual(ddUsername.textContent, 'Hydrated User');
        assert.strictEqual(headerAvatar.src, 'https://example.com/avatar.jpg');
        assert.strictEqual(mobileNavAvatar.src, 'https://example.com/avatar.jpg');

        assert.strictEqual(state.playHistory.length, 1);
        assert.strictEqual(state.playHistory[0].title, 'History Song 1');
        assert.strictEqual(state.likedIds.length, 1);
        assert.strictEqual(state.likedIds[0].title, 'Liked Song 1');
        assert.strictEqual(state.libraryIds.length, 1);
        assert.strictEqual(state.libraryIds[0].title, 'Library Song 1');
        assert.ok(state.playlists['Chill Vibes'], 'Playlist hydrated');
        assert.strictEqual(state.playlists['Chill Vibes'].length, 1);

        assert.ok(playlistsRendered, 'Playlists were rendered');
        assert.ok(libraryRendered, 'Library lists were rendered');
        assert.ok(historyRendered, 'History was rendered');
        assert.ok(recentlyPlayedRendered, 'Recently played was rendered');
        assert.ok(discoverRendered, 'Discover section was rendered');
    });

    await t.test('Tier 7: recommendationClient resolves user ID from cloudLibrary session', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);
        const recContent = fs.readFileSync(path.join(__dirname, '../src/js/recommendationClient.js'), 'utf8');

        // Signed out state
        env.window.cloudLibrary = { session: null };
        vm.runInNewContext(recContent, env.window);

        const anonId = env.window.recommendationClient.getUserId();
        assert.ok(anonId.startsWith('anon_'), 'Generates anonymous id when signed out');

        // Signed in state
        env.window.cloudLibrary.session = { user: { id: 'supabase_auth_uid_123' } };
        const authUserId = env.window.recommendationClient.getUserId();
        assert.strictEqual(authUserId, 'supabase_auth_uid_123', 'Returns authenticated user id when signed in');
    });

    await t.test('Tier 8: Static codebase contracts for auth & hydration', () => {
        const dverseCode = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        const appCode = fs.readFileSync(path.join(__dirname, '../src/js/state.js'), 'utf8');

        // detectSessionInUrl must be false in dverseClient.js
        assert.ok(dverseCode.includes('detectSessionInUrl: false'), 'detectSessionInUrl must be explicitly false');

        // URL cleanup in both success and failure paths
        assert.ok(dverseCode.includes("searchParams.delete('code')"), 'searchParams code deletion present');
        assert.ok(dverseCode.includes("searchParams.delete('state')"), 'searchParams state deletion present');

        // Profile CRUD methods must exist
        assert.ok(dverseCode.includes('fetchProfile'), 'fetchProfile must be exported');
        assert.ok(dverseCode.includes('updateProfile'), 'updateProfile must be exported');

        // app.js must hydrate profile in cloudLibrary.load()
        assert.ok(appCode.includes('window.dverse.dtunes.fetchProfile'), 'app.js calls fetchProfile');
        assert.ok(appCode.includes('cloudLibrary.profile = profile'), 'app.js sets cloudLibrary.profile');

        // app.js must trigger discover render refresh
        assert.ok(appCode.includes('homeView.renderDiscoverSection(true)'), 'app.js triggers discover section refresh');
    });

    await t.test('Tier 9: Web sign-in routes directly to auth.html with the account picker initiator', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);

        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '',
            hash: '',
            protocol: 'https:',
            hostname: 'tunes.d-verse.in',
            href: 'https://tunes.d-verse.in/'
        };

        env.window.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                },
                from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) })
            })
        };

        const codeContent = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        vm.runInNewContext(codeContent, env.window);

        await env.window.dverse.signInWithGoogle();

        assert.ok(env.window.location.href.includes('/auth.html?start=1'), 'Redirects directly to the auth hand-off page');
        assert.ok(!env.window.location.href.includes('d-verse.in/?dverse_return_to='), 'Skips the multi-step D\'Verse portal hop');
    });

    await t.test('Tier 10: Unsolicited URL hash (#dverse_session=...) is stripped and rejected without calling setSession', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);

        const testSession = {
            access_token: 'portal_access_token_xyz',
            refresh_token: 'portal_refresh_token_xyz',
            user: { id: 'portal_user_789', email: 'portal@d-verse.in' }
        };

        // Helper to encode
        const str = JSON.stringify(testSession);
        const bytes = new TextEncoder().encode(str);
        let bin = '';
        bytes.forEach(b => bin += String.fromCharCode(b));
        const encoded = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

        let setSessionCalled = false;
        let replaceStateCalled = false;

        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '',
            hash: `#dverse_session=${encoded}`,
            protocol: 'https:',
            hostname: 'tunes.d-verse.in',
            href: `https://tunes.d-verse.in/#dverse_session=${encoded}`
        };
        env.window.history = {
            replaceState: (state, title, url) => {
                replaceStateCalled = true;
                env.window.location.hash = url.includes('#') ? `#${url.split('#')[1]}` : '';
            }
        };

        let loadCalled = false;
        env.window.cloudLibrary = {
            session: null,
            updateUI: () => {},
            load: async () => { loadCalled = true; }
        };

        env.window.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    setSession: async () => {
                        setSessionCalled = true;
                        return { data: { session: testSession }, error: null };
                    },
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                },
                from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) })
            })
        };

        const codeContent = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        vm.runInNewContext(codeContent, env.window);

        const session = await env.window.dverse.getSession();
        assert.strictEqual(setSessionCalled, false, 'setSession must NOT be called with URL handoff tokens');
        assert.strictEqual(session, null, 'No session adopted from URL hash');
        assert.ok(replaceStateCalled, 'URL hash was cleaned');
        assert.strictEqual(env.window.location.hash, '', 'dverse_session removed from hash');
        assert.strictEqual(loadCalled, false, 'cloudLibrary.load was not called for rejected URL tokens');
    });

    function createBatchSyncHarness({ rttMs = 0, initialRemote = {} } = {}) {
        const env = createTestEnvironment();
        const sandbox = setupSandbox(env);
        const user = { id: 'user-sync-001', email: 'sync@d-verse.in', user_metadata: { full_name: 'Sync Tester' } };
        const session = { access_token: 'tok-1', refresh_token: 'ref-1', user };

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
        sandbox.FALLBACK_ART = 'DTunes.svg';
        sandbox.audio = { currentTime: 0, duration: 200, paused: true, pause() {}, removeAttribute() {}, load() {} };
        sandbox.ui = {
            avatarFallback: () => 'DTunes.svg',
            updateProfileUI: () => {},
            renderPlaylists: () => {},
            renderLibraryLists: () => {},
            renderHistory: () => {},
            renderQueue: () => {},
            updatePlayBtn: () => {},
            setPlayerLoading: () => {},
            switchView: () => {},
            showToast: () => {},
            getCurrentView: () => 'home'
        };
        sandbox.homeView = {
            renderRecentlyPlayed: () => {},
            renderDiscoverSection: () => {},
            generateQuickPicks: () => {},
            loadGeneratedPlaylist: () => {}
        };
        sandbox.safeStorage = {
            getJSON: (k, fallback) => {
                try {
                    const raw = env.localStorage.getItem(k);
                    return raw ? JSON.parse(raw) : fallback;
                } catch (_) {
                    return fallback;
                }
            },
            getItem: (k, fallback) => env.localStorage.getItem(k) ?? fallback
        };

        const db = {
            tracks: new Map(),
            likes: new Map(),
            library: new Map(),
            history: new Map(),
            playlists: new Map(),
            playlistItems: [],
            playbackState: initialRemote.playbackState || null
        };
        let playlistIdSeq = 1;
        const ops = [];
        const delay = () => (rttMs > 0 ? new Promise((r) => setTimeout(r, rttMs)) : Promise.resolve());

        const recordOp = async (table, method, payload, options = null) => {
            const startedAt = Date.now();
            await delay();
            ops.push({ table, method, payload, options, startedAt, finishedAt: Date.now() });
        };

        const originalFetch = sandbox.fetch;
        sandbox.fetch = async (url, options = {}) => {
            if (String(url).includes('/api/catalog/tracks/register') && options.method === 'POST') {
                const headers = options.headers || {};
                const authHeader = headers.Authorization || headers.authorization || '';
                assert.strictEqual(authHeader, `Bearer ${session.access_token}`, 'Track registration must send Bearer access token');
                const body = JSON.parse(options.body || '{}');
                const trackIds = Array.isArray(body.trackIds) ? body.trackIds : [];
                await recordOp('dtunes_tracks', 'register', trackIds, null);
                trackIds.forEach((id) => db.tracks.set(id, { id }));
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ ok: true, registeredIds: trackIds, notFound: [] })
                };
            }
            if (typeof originalFetch === 'function') return originalFetch(url, options);
            return { ok: true, status: 200, json: async () => ({}) };
        };

        const makeQuery = (table) => {
            const stateQuery = {
                op: 'select',
                filters: [],
                payload: null,
                options: null,
                wantSelect: false,
                wantSingle: false,
                wantMaybeSingle: false
            };

            const execute = async () => {
                if (stateQuery.op === 'upsert') {
                    await recordOp(table, 'upsert', stateQuery.payload, stateQuery.options);
                    const rows = Array.isArray(stateQuery.payload) ? stateQuery.payload : [stateQuery.payload];
                    if (table === 'dtunes_tracks') {
                        throw new Error('Direct client upsert to dtunes_tracks must not be called');
                    } else if (table === 'dtunes_likes') {
                        rows.forEach((r) => {
                            assert.ok(db.tracks.has(r.track_id), `FK violation: track ${r.track_id} missing before dtunes_likes upsert`);
                            db.likes.set(`${r.user_id}:${r.track_id}`, r);
                        });
                    } else if (table === 'dtunes_library') {
                        rows.forEach((r) => {
                            assert.ok(db.tracks.has(r.track_id), `FK violation: track ${r.track_id} missing before dtunes_library upsert`);
                            db.library.set(`${r.user_id}:${r.track_id}`, r);
                        });
                    } else if (table === 'dtunes_history') {
                        rows.forEach((r) => {
                            assert.ok(db.tracks.has(r.track_id), `FK violation: track ${r.track_id} missing before dtunes_history upsert`);
                            if (!db.history.has(r.client_event_id)) {
                                db.history.set(r.client_event_id, r);
                            }
                        });
                    } else if (table === 'dtunes_playlists') {
                        rows.forEach((r) => db.playlists.set(r.id, r));
                        return { data: stateQuery.wantSingle ? rows[0] : rows, error: null };
                    } else if (table === 'dtunes_playback_state') {
                        const row = rows[0];
                        if (row.track_id) {
                            assert.ok(db.tracks.has(row.track_id), `FK violation: track ${row.track_id} missing before dtunes_playback_state upsert`);
                        }
                        db.playbackState = row;
                        return { data: stateQuery.wantSingle ? row : rows, error: null };
                    }
                    return { data: stateQuery.wantSingle ? rows[0] : rows, error: null };
                }

                if (stateQuery.op === 'insert') {
                    await recordOp(table, 'insert', stateQuery.payload, stateQuery.options);
                    const rows = Array.isArray(stateQuery.payload) ? stateQuery.payload : [stateQuery.payload];
                    if (table === 'dtunes_playlists') {
                        const created = rows.map((r) => {
                            const row = { ...r, id: r.id || `pl-uuid-${playlistIdSeq++}` };
                            db.playlists.set(row.id, row);
                            return row;
                        });
                        return { data: stateQuery.wantSingle ? created[0] : created, error: null };
                    }
                    if (table === 'dtunes_playlist_items') {
                        rows.forEach((r) => {
                            assert.ok(db.tracks.has(r.track_id), `FK violation: track ${r.track_id} missing before dtunes_playlist_items insert`);
                            db.playlistItems.push(r);
                        });
                        return { data: rows, error: null };
                    }
                    return { data: rows, error: null };
                }

                if (stateQuery.op === 'update') {
                    await recordOp(table, 'update', stateQuery.payload, stateQuery.filters);
                    const idFilter = stateQuery.filters.find((f) => f.col === 'id');
                    const updated = { ...(db.playlists.get(idFilter?.val) || {}), ...stateQuery.payload, id: idFilter?.val };
                    db.playlists.set(updated.id, updated);
                    return { data: stateQuery.wantSingle ? updated : [updated], error: null };
                }

                if (stateQuery.op === 'delete') {
                    await recordOp(table, 'delete', stateQuery.filters);
                    if (table === 'dtunes_playlist_items') {
                        const eqId = stateQuery.filters.find((f) => f.type === 'eq' && f.col === 'playlist_id');
                        const inIds = stateQuery.filters.find((f) => f.type === 'in' && f.col === 'playlist_id');
                        if (eqId) {
                            db.playlistItems = db.playlistItems.filter((item) => item.playlist_id !== eqId.val);
                        } else if (inIds) {
                            const idSet = new Set(inIds.val);
                            db.playlistItems = db.playlistItems.filter((item) => !idSet.has(item.playlist_id));
                        }
                    }
                    return { data: null, error: null };
                }

                // select
                await recordOp(table, 'select', stateQuery.filters);
                if (table === 'profiles') return { data: { id: user.id, display_name: 'Sync Tester', avatar_url: 'https://example.com/a.png' }, error: null };
                if (table === 'dtunes_history') return { data: initialRemote.historyRows || [], error: null };
                if (table === 'dtunes_likes') return { data: initialRemote.likeRows || [], error: null };
                if (table === 'dtunes_library') return { data: initialRemote.libraryRows || [], error: null };
                if (table === 'dtunes_playlists') {
                    const nameFilter = stateQuery.filters.find((f) => f.col === 'name');
                    if (nameFilter) {
                        const match = Array.from(db.playlists.values()).filter((p) => p.name === nameFilter.val);
                        return { data: match, error: null };
                    }
                    return { data: initialRemote.playlistRows || [], error: null };
                }
                if (table === 'dtunes_playback_state') {
                    return { data: db.playbackState, error: null };
                }
                return { data: [], error: null };
            };

            const chain = {
                select() { stateQuery.wantSelect = true; return chain; },
                upsert(payload, options) { stateQuery.op = 'upsert'; stateQuery.payload = payload; stateQuery.options = options || null; return chain; },
                insert(payload, options) { stateQuery.op = 'insert'; stateQuery.payload = payload; stateQuery.options = options || null; return chain; },
                update(payload) { stateQuery.op = 'update'; stateQuery.payload = payload; return chain; },
                delete() { stateQuery.op = 'delete'; return chain; },
                eq(col, val) { stateQuery.filters.push({ type: 'eq', col, val }); return chain; },
                in(col, val) { stateQuery.filters.push({ type: 'in', col, val }); return chain; },
                gte(col, val) { stateQuery.filters.push({ type: 'gte', col, val }); return chain; },
                order() { return chain; },
                limit() { return chain; },
                single() { stateQuery.wantSingle = true; return execute(); },
                maybeSingle() { stateQuery.wantMaybeSingle = true; return execute(); },
                then(resolve, reject) { return execute().then(resolve, reject); }
            };
            return chain;
        };

        sandbox.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session }, error: null }),
                    setSession: async () => ({ data: { session }, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                },
                from: (table) => makeQuery(table),
                rpc: async (fnName, params) => {
                    if (fnName === 'save_playlist_atomic') {
                        await recordOp('dtunes_playlists', 'rpc', params);
                        const tracks = Array.isArray(params?.p_tracks) ? params.p_tracks : [];
                        tracks.forEach((tr) => {
                            if (tr?.id && !db.tracks.has(tr.id)) db.tracks.set(tr.id, tr);
                        });
                        const existing = params?.p_playlist_id
                            ? db.playlists.get(params.p_playlist_id)
                            : Array.from(db.playlists.values()).find((p) => p.name === params?.p_name);
                        const row = {
                            id: existing?.id || `pl-uuid-${playlistIdSeq++}`,
                            user_id: user.id,
                            name: params?.p_name,
                            style: params?.p_style || existing?.style || {},
                            updated_at: new Date().toISOString()
                        };
                        db.playlists.set(row.id, row);
                        db.playlistItems = db.playlistItems.filter((item) => item.playlist_id !== row.id);
                        tracks.forEach((tr, idx) => {
                            if (tr?.id) {
                                db.playlistItems.push({ playlist_id: row.id, user_id: user.id, track_id: String(tr.id), position: idx });
                            }
                        });
                        return { data: row, error: null };
                    }
                    if (fnName === 'upsert_playback_state_atomic') {
                        await recordOp('dtunes_playback_state', 'rpc', params);
                        const tr = params?.p_track;
                        if (tr?.id && !db.tracks.has(tr.id)) db.tracks.set(tr.id, tr);
                        const row = {
                            user_id: user.id,
                            track_id: tr?.id || null,
                            playback_state: params?.p_playback_state || {},
                            updated_at: params?.p_updated_at || new Date().toISOString()
                        };
                        db.playbackState = row;
                        return { data: row, error: null };
                    }
                    return { data: null, error: new Error(`Unknown RPC: ${fnName}`) };
                },
                channel: () => ({ on() { return this; }, subscribe() {}, unsubscribe() {} })
            })
        };

        const dverseCode = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
        const stateCode = fs.readFileSync(path.join(__dirname, '../src/js/state.js'), 'utf8');
        vm.runInNewContext(dverseCode, sandbox);
        vm.runInNewContext(stateCode, sandbox);
        sandbox.cloudLibrary.session = session;

        return { env, sandbox, db, ops, session };
    }

    const makeSong = (id, title = `Song ${id}`) => ({
        id,
        title,
        name: title,
        artist: `Artist ${id}`,
        album: `Album ${id}`,
        duration: 210,
        img: `https://example.com/${id}.jpg`
    });

    await t.test('Tier 11: Advancing playback.time does not change snapshotFingerprint or trigger push', async () => {
        const { env, sandbox } = createBatchSyncHarness();
        const track = makeSong('track-play-1', 'Play Track');
        const basePlayback = {
            track,
            time: 12.4,
            positionMs: 12400,
            updated_at: '2026-12-12T10:00:00.000Z'
        };
        env.localStorage.setItem('playbackState', JSON.stringify(basePlayback));

        const snap1 = {
            playHistory: [track],
            likedIds: [track],
            libraryIds: [],
            playlists: { Chill: [track] },
            playlistStyles: {},
            playbackState: basePlayback
        };
        const fp1 = sandbox.cloudLibrary.snapshotFingerprint(snap1);
        sandbox.cloudLibrary.markLocalSnapshotSynced(snap1);
        assert.strictEqual(sandbox.cloudLibrary.shouldPushLocalSnapshot(snap1), false);

        const advancedPlayback = {
            ...basePlayback,
            time: 97.8,
            positionMs: 97800,
            updated_at: '2026-12-12T10:01:25.000Z'
        };
        env.localStorage.setItem('playbackState', JSON.stringify(advancedPlayback));
        const snap2 = { ...snap1, playbackState: advancedPlayback };
        const fp2 = sandbox.cloudLibrary.snapshotFingerprint(snap2);

        assert.strictEqual(fp2, fp1, 'snapshotFingerprint must be invariant to playback.time changes');
        assert.strictEqual(sandbox.cloudLibrary.shouldPushLocalSnapshot(snap2), false, 'shouldPushLocalSnapshot must remain false after playback progress');
    });

    await t.test('Tier 12: pushLocalSnapshot sends 0 writes when local collections and playback match remote', async () => {
        const { sandbox, ops } = createBatchSyncHarness();
        const s1 = makeSong('s1');
        const s2 = makeSong('s2');
        const pb = { track: s1, time: 45, updated_at: '2026-12-12T10:00:00.000Z' };
        const snapshot = {
            likedIds: [s1],
            libraryIds: [s2],
            playHistory: [s1, s2],
            playlists: { Focus: [s1, s2] },
            playlistStyles: { Focus: { bg: 'bg-blue-500' } },
            playbackState: pb
        };
        const remote = {
            likes: [s1],
            library: [s2],
            history: [s1, s2],
            playlists: [{ id: 'pl-1', name: 'Focus', songs: [s1, s2], style: { bg: 'bg-blue-500' } }],
            playbackState: { ...pb }
        };

        await sandbox.cloudLibrary.pushLocalSnapshot(snapshot, remote);
        assert.strictEqual(ops.length, 0, 'Expected 0 Supabase writes when local matches remote');
    });

    await t.test('Tier 13: First-time import of 20 likes, 20 library, 50 history, 3 playlists uses <= 10 batched calls with strict track FK ordering', async () => {
        const { sandbox, db, ops } = createBatchSyncHarness();
        const likes = Array.from({ length: 20 }, (_, i) => makeSong(`like-${i}`));
        const library = Array.from({ length: 20 }, (_, i) => makeSong(`lib-${i}`));
        const history = Array.from({ length: 50 }, (_, i) => makeSong(`hist-${i}`));
        const playlists = {
            'Morning Run': likes.slice(0, 5),
            'Deep Focus': library.slice(0, 5),
            'Late Night': history.slice(0, 5)
        };
        const playbackState = {
            track: history[0],
            time: 33,
            updated_at: '2026-12-12T12:00:00.000Z'
        };

        await sandbox.cloudLibrary.pushLocalSnapshot(
            { likedIds: likes, libraryIds: library, playHistory: history, playlists, playlistStyles: {}, playbackState },
            { history: [], likes: [], library: [], playlists: [], playbackState: null }
        );

        assert.ok(ops.length <= 10, `Expected <= 10 Supabase calls, got ${ops.length}`);
        assert.strictEqual(ops[0].table, 'dtunes_tracks', 'dtunes_tracks batch upsert must run first');
        assert.strictEqual(db.tracks.size, 90, 'All 90 unique tracks upserted');
        assert.strictEqual(db.likes.size, 20, 'All 20 likes upserted');
        assert.strictEqual(db.library.size, 20, 'All 20 library songs upserted');
        assert.strictEqual(db.history.size, 50, 'All 50 history rows upserted');
        assert.strictEqual(db.playlists.size, 3, 'All 3 playlists created');
        assert.strictEqual(db.playlistItems.length, 15, 'All 15 playlist items inserted');
        assert.strictEqual(db.playbackState?.track_id, 'hist-0', 'Playback state upserted');

        const likesOp = ops.find((o) => o.table === 'dtunes_likes');
        assert.strictEqual(likesOp.options?.onConflict, 'user_id,track_id');
        assert.strictEqual(likesOp.options?.ignoreDuplicates, true);

        const historyOp = ops.find((o) => o.table === 'dtunes_history');
        assert.strictEqual(historyOp.options?.onConflict, 'client_event_id');
        assert.strictEqual(historyOp.options?.ignoreDuplicates, true);
    });

    await t.test('Tier 14: Partial offline edits diff against remote and skip findPlaylistByName & already-imported history', async () => {
        const { sandbox, db, ops } = createBatchSyncHarness();
        const s1 = makeSong('s1');
        const s2 = makeSong('s2');
        const s3 = makeSong('s3');
        const oldHistory = [s1, s2];

        // First import marks history as imported
        await sandbox.cloudLibrary.pushLocalSnapshot(
            {
                likedIds: [s1],
                libraryIds: [s1],
                playHistory: oldHistory,
                playlists: { Chill: [s1], Gym: [s2] },
                playlistStyles: {},
                playbackState: { track: s1, time: 10, updated_at: '2026-12-12T10:00:00.000Z' }
            },
            { history: [], likes: [], library: [], playlists: [], playbackState: null }
        );

        const chillRemote = Array.from(db.playlists.values()).find((p) => p.name === 'Chill');
        const gymRemote = Array.from(db.playlists.values()).find((p) => p.name === 'Gym');
        ops.length = 0;

        // Second reload: historySince returns 0 remote history rows, user added 1 like (s3) and edited Gym playlist
        await sandbox.cloudLibrary.pushLocalSnapshot(
            {
                likedIds: [s1, s3],
                libraryIds: [s1],
                playHistory: oldHistory,
                playlists: { Chill: [s1], Gym: [s2, s3] },
                playlistStyles: {},
                playbackState: { track: s1, time: 10, updated_at: '2026-12-12T10:00:00.000Z' }
            },
            {
                history: [],
                likes: [s1],
                library: [s1],
                playlists: [
                    { id: chillRemote.id, name: 'Chill', songs: [s1], style: {} },
                    { id: gymRemote.id, name: 'Gym', songs: [s2], style: {} }
                ],
                playbackState: { track: s1, time: 10, updated_at: '2026-12-12T10:00:00.000Z' }
            }
        );

        assert.strictEqual(ops.filter((o) => o.method === 'select').length, 0, 'Must skip findPlaylistByName lookups');
        assert.strictEqual(ops.filter((o) => o.table === 'dtunes_history').length, 0, 'Must not re-insert already-imported history when remote history is empty');
        assert.strictEqual(ops.filter((o) => o.table === 'dtunes_library').length, 0, 'Unchanged library must not be written');
        assert.strictEqual(ops.filter((o) => o.table === 'dtunes_playback_state').length, 0, 'Equal-timestamp playback state must not be written');

        const likesOp = ops.find((o) => o.table === 'dtunes_likes');
        assert.strictEqual(likesOp.payload.length, 1, 'Only the 1 new like should be written');
        assert.strictEqual(likesOp.payload[0].track_id, 's3');

        const plOp = ops.find((o) => o.table === 'dtunes_playlists');
        assert.strictEqual(plOp.payload.length, 1, 'Only the modified Gym playlist should be updated');
        assert.strictEqual(plOp.payload[0].name, 'Gym');
    });

    await t.test('Tier 15: Deterministic client_event_id prevents duplicate dtunes_history rows even if importedHistory cache is cleared', async () => {
        const { env, sandbox, db } = createBatchSyncHarness();
        const history = [makeSong('h-det-1'), makeSong('h-det-2')];
        const snap = { likedIds: [], libraryIds: [], playHistory: history, playlists: {}, playlistStyles: {}, playbackState: null };

        await sandbox.cloudLibrary.pushLocalSnapshot(snap, { history: [], likes: [], library: [], playlists: [] });
        assert.strictEqual(db.history.size, 2);

        // Simulate clearing local imported history cache and re-running pushLocalSnapshot with empty remote history
        env.localStorage.removeItem('dtunesImportedHistory:user-sync-001');
        await sandbox.cloudLibrary.pushLocalSnapshot(snap, { history: [], likes: [], library: [], playlists: [] });
        assert.strictEqual(db.history.size, 2, 'Deterministic client_event_id must prevent duplicate history rows');

        for (const eventId of db.history.keys()) {
            assert.match(
                eventId,
                /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
                'client_event_id must be a valid RFC 4122 UUID'
            );
        }
    });

    await t.test('Tier 16: Chunking splits >100 rows and single-item helpers retain exact behavior', async () => {
        const { sandbox, ops, db } = createBatchSyncHarness();
        const manySongs = Array.from({ length: 125 }, (_, i) => makeSong(`chunk-${i}`));

        await sandbox.dverse.dtunes.upsertTracksBatch(manySongs, { chunkSize: 100 });
        const trackOps = ops.filter((o) => o.table === 'dtunes_tracks');
        assert.strictEqual(trackOps.length, 2, '125 tracks must be chunked into 2 upserts (100 + 25)');
        assert.strictEqual(trackOps[0].payload.length, 100);
        assert.strictEqual(trackOps[1].payload.length, 25);

        ops.length = 0;
        const singleSong = makeSong('single-1');
        await sandbox.dverse.dtunes.setLiked(singleSong, true);
        await sandbox.dverse.dtunes.setLibrary(singleSong, true);
        await sandbox.dverse.dtunes.recordPlay(singleSong, { source: 'dtunes-web' });
        const pl = await sandbox.dverse.dtunes.savePlaylist('Single PL', [singleSong]);
        const pb = await sandbox.dverse.dtunes.savePlaybackState({ track: singleSong, time: 5 });

        assert.ok(pl?.id, 'savePlaylist still returns created playlist');
        assert.strictEqual(pb?.track_id, 'single-1', 'savePlaybackState still returns saved row');
        assert.ok(db.likes.has('user-sync-001:single-1'));
        assert.ok(db.library.has('user-sync-001:single-1'));
    });

    await t.test('Tier 11: Android browser sign-in without desktop_auth=1 stays on web and hydrates session', async () => {
        const handoffBundle = fs.readFileSync(path.join(__dirname, '../dist/auth-handoff.min.js'), 'utf8');
        const dverseCode = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');

        // 11a. Android browser returning to /?dverse_session=... (no desktop_auth=1)
        // Must not hijack into intent://auth, and dverseClient rejects unsolicited raw URL tokens per PKCE policy.
        {
            const env = createTestEnvironment();
            setupSandbox(env);
            env.window.navigator = { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36' };
            const testSession = {
                access_token: 'android_web_access',
                refresh_token: 'android_web_refresh',
                user: { id: 'android_web_user', email: 'android@d-verse.in' }
            };
            const encoded = Buffer.from(JSON.stringify(testSession), 'utf8').toString('base64url');
            let replacedUrl = null;
            let setSessionCalled = false;

            env.window.location = {
                origin: 'https://tunes.d-verse.in',
                pathname: '/',
                search: `?dverse_session=${encoded}`,
                hash: '',
                protocol: 'https:',
                hostname: 'tunes.d-verse.in',
                href: `https://tunes.d-verse.in/?dverse_session=${encoded}`,
                replace: (u) => { replacedUrl = u; }
            };
            env.window.history = {
                replaceState: (state, title, url) => {
                    env.window.location.search = url.includes('?') ? '?' + url.split('?')[1].split('#')[0] : '';
                }
            };
            env.window.cloudLibrary = { session: null, updateUI: () => {}, load: async () => {} };
            env.window.supabase = {
                createClient: () => ({
                    auth: {
                        getSession: async () => ({ data: { session: null }, error: null }),
                        setSession: async () => {
                            setSessionCalled = true;
                            return { data: { session: testSession }, error: null };
                        },
                        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                        signOut: async () => ({ error: null })
                    },
                    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) })
                })
            };

            vm.runInNewContext(handoffBundle, env.window);
            const triggered = env.window.DTunesAuthHandoff.runImmediateHandoff({ hideWebApp: true });
            assert.strictEqual(triggered, false, 'Android browser without desktop_auth=1 must not trigger app handoff');
            assert.strictEqual(env.window.__STOP_DVERSE_WEB_APP__, undefined, 'Must not set __STOP_DVERSE_WEB_APP__');
            assert.strictEqual(replacedUrl, null, 'Must not redirect to intent://auth');

            vm.runInNewContext(dverseCode, env.window);
            const session = await env.window.dverse.getSession();
            assert.strictEqual(setSessionCalled, false, 'Unsolicited raw dverse_session URL param must not call setSession');
            assert.strictEqual(session, null);
            assert.ok(!env.window.location.search.includes('dverse_session='), 'Unsolicited dverse_session stripped from URL');
        }

        // 11b. Android browser returning to /?code=...&state=... with valid PKCE state (no desktop_auth=1)
        {
            const env = createTestEnvironment();
            setupSandbox(env);
            env.window.navigator = { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36' };
            let replacedUrl = null;
            let exchangedCode = null;
            const oauthState = 'android_web_oauth_state_nonce_456';
            const pkceSession = {
                access_token: 'android_pkce_access',
                refresh_token: 'android_pkce_refresh',
                user: { id: 'android_pkce_user', email: 'android-pkce@d-verse.in' }
            };

            env.sessionStorage.setItem('dverse_oauth_state', oauthState);
            env.window.location = {
                origin: 'https://tunes.d-verse.in',
                pathname: '/',
                search: `?code=android_web_code_456&state=${oauthState}`,
                hash: '',
                protocol: 'https:',
                hostname: 'tunes.d-verse.in',
                href: `https://tunes.d-verse.in/?code=android_web_code_456&state=${oauthState}`,
                replace: (u) => { replacedUrl = u; }
            };
            env.window.history = {
                replaceState: (state, title, url) => {
                    env.window.location.search = url.includes('?') ? '?' + url.split('?')[1].split('#')[0] : '';
                }
            };
            env.window.cloudLibrary = { session: null, updateUI: () => {}, load: async () => {} };
            env.window.supabase = {
                createClient: () => ({
                    auth: {
                        getSession: async () => ({ data: { session: null }, error: null }),
                        exchangeCodeForSession: async (code) => {
                            exchangedCode = code;
                            return { data: { session: pkceSession }, error: null };
                        },
                        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                        signOut: async () => ({ error: null })
                    },
                    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) })
                })
            };

            vm.runInNewContext(handoffBundle, env.window);
            const triggered = env.window.DTunesAuthHandoff.runImmediateHandoff({ hideWebApp: true });
            assert.strictEqual(triggered, false);
            assert.strictEqual(env.window.__STOP_DVERSE_WEB_APP__, undefined);
            assert.strictEqual(replacedUrl, null);

            vm.runInNewContext(dverseCode, env.window);
            const session = await env.window.dverse.getSession();
            assert.strictEqual(exchangedCode, 'android_web_code_456', 'Android web PKCE code exchanged');
            assert.strictEqual(session.user.id, 'android_pkce_user');
        }
    });

    await t.test('Tier 12: desktop_auth=1 triggers native handoff, loopback POST, and overlay without double-running', () => {
        const handoffBundle = fs.readFileSync(path.join(__dirname, '../dist/auth-handoff.min.js'), 'utf8');

        // 12a. Desktop with ?desktop_auth=1&code=...&nonce=...
        {
            const env = createTestEnvironment();
            setupSandbox(env);
            env.window.navigator = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0' };
            const fetchCalls = [];
            env.window.fetch = async (url, opts) => {
                fetchCalls.push({ url, opts });
                return { ok: true };
            };
            let replacedUrl = null;
            env.window.location = {
                origin: 'https://tunes.d-verse.in',
                pathname: '/',
                search: '?desktop_auth=1&code=desktop_code_abc&nonce=desktop_nonce_xyz',
                hash: '',
                href: 'https://tunes.d-verse.in/?desktop_auth=1&code=desktop_code_abc&nonce=desktop_nonce_xyz',
                replace: (u) => { replacedUrl = u; }
            };

            vm.runInNewContext(handoffBundle, env.window);
            const first = env.window.DTunesAuthHandoff.runImmediateHandoff({ hideWebApp: true, scheduleRetries: false });
            const second = env.window.DTunesAuthHandoff.runImmediateHandoff({ hideWebApp: false, scheduleRetries: false });

            assert.strictEqual(first, true);
            assert.strictEqual(second, true);
            assert.strictEqual(env.window.__STOP_DVERSE_WEB_APP__, true);
            assert.ok(replacedUrl.startsWith('dtunes://auth?'), 'Desktop triggers dtunes://auth');
            assert.ok(replacedUrl.includes('code=desktop_code_abc'));
            assert.strictEqual(fetchCalls.length, 1, 'Loopback POST fires once without duplication');
            assert.strictEqual(fetchCalls[0].url, 'http://127.0.0.1:49200/token');
            assert.deepStrictEqual(JSON.parse(fetchCalls[0].opts.body), { code: 'desktop_code_abc', nonce: 'desktop_nonce_xyz' });
            assert.ok(env.document.getElementById('dtunes-app-handoff-screen'), 'Handoff overlay mounted');
        }

        // 12b. Android with ?desktop_auth=1&access_token=...&refresh_token=... (no nonce -> deep link only, no loopback POST)
        {
            const env = createTestEnvironment();
            setupSandbox(env);
            env.window.navigator = { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0.0.0 Mobile' };
            const fetchCalls = [];
            env.window.fetch = async (url, opts) => {
                fetchCalls.push({ url, opts });
                return { ok: true };
            };
            let replacedUrl = null;
            env.window.location = {
                origin: 'https://tunes.d-verse.in',
                pathname: '/',
                search: '?desktop_auth=1&access_token=at_123&refresh_token=rt_456',
                hash: '',
                href: 'https://tunes.d-verse.in/?desktop_auth=1&access_token=at_123&refresh_token=rt_456',
                replace: (u) => { replacedUrl = u; }
            };

            vm.runInNewContext(handoffBundle, env.window);
            const triggered = env.window.DTunesAuthHandoff.runImmediateHandoff({ hideWebApp: true, scheduleRetries: false });

            assert.strictEqual(triggered, true);
            assert.strictEqual(env.window.__STOP_DVERSE_WEB_APP__, true);
            assert.ok(replacedUrl.startsWith('intent://auth?'), 'Android desktop_auth=1 triggers intent://auth');
            assert.ok(replacedUrl.includes('package=com.dcode9.dtunes'));
            assert.ok(replacedUrl.includes('access_token=at_123'));
            assert.ok(replacedUrl.includes('refresh_token=rt_456'));
            assert.strictEqual(fetchCalls.length, 0, 'Loopback POST must be skipped when no desktop login nonce is present');
        }
    });

    await t.test('Tier 13: initApp() in src/js/main.js exits immediately when __STOP_DVERSE_WEB_APP__ is true', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);
        env.window.__STOP_DVERSE_WEB_APP__ = true;

        let swRegistered = false;
        let cloudInitCalled = false;
        let offlineInitCalled = false;
        let homeInitCalled = false;

        env.window.navigator = {
            userAgent: 'Mozilla/5.0',
            serviceWorker: {
                register: async () => { swRegistered = true; }
            }
        };
        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '?desktop_auth=1&code=stop_app_code',
            hash: ''
        };
        env.window.cloudLibrary = { init: async () => { cloudInitCalled = true; } };
        env.window.offlineStore = { init: async () => { offlineInitCalled = true; } };
        env.window.homeView = { init: async () => { homeInitCalled = true; } };
        env.window.spotifyManager = { checkToken: () => {} };
        env.window.ctxMenu = { init: () => {} };
        env.window.searchManager = { init: () => {}, performFullSearch: () => {} };
        env.window.persist = { load: () => {} };
        env.window.ui = {
            renderQueue: () => {},
            renderHistory: () => {},
            updateRepeatBtn: () => {},
            updateShuffleBtn: () => {}
        };
        env.window.player = {};
        env.window.lyricsManager = {};
        env.window.state = { playing: false };
        env.window.deviceMode = { apply: () => {} };
        env.window.addEventListener = () => {};

        const mainCode = fs.readFileSync(path.join(__dirname, '../src/js/main.js'), 'utf8');
        vm.runInNewContext(mainCode, env.window);
        await new Promise((resolve) => setTimeout(resolve, 20));

        assert.strictEqual(swRegistered, false, 'Service worker must not register during auth handoff');
        assert.strictEqual(cloudInitCalled, false, 'cloudLibrary.init() must not run during auth handoff');
        assert.strictEqual(offlineInitCalled, false, 'offlineStore.init() must not run during auth handoff');
        assert.strictEqual(homeInitCalled, false, 'homeView.init() must not run during auth handoff');
    });

    await t.test('Tier 14: Wrapped #gate-signin fallback navigates to /auth.html?start=1 when window.dverse is unavailable', async () => {
        const env = createTestEnvironment();
        setupSandbox(env);

        const gateSigninBtn = env.document.getElementById('gate-signin');

        env.window.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/wrapped',
            search: '',
            hash: '',
            href: 'https://tunes.d-verse.in/wrapped'
        };
        env.window.DTunesWrappedEngine = require('../src/js/wrappedEngine.js');
        env.window.dverse = undefined;

        const wrappedCode = fs.readFileSync(path.join(__dirname, '../src/js/wrapped.js'), 'utf8');
        vm.runInNewContext(wrappedCode, env.window);
        await new Promise((resolve) => setTimeout(resolve, 20));

        gateSigninBtn.click();
        assert.strictEqual(env.window.location.href, '/auth.html?start=1', 'Wrapped fallback must navigate to /auth.html?start=1');
    });

    await t.test('Tier 15: Legacy auth/index.html removed, /auth routes aligned, and single shared handoff module wired', () => {
        const root = path.resolve(__dirname, '..');

        assert.strictEqual(fs.existsSync(path.join(root, 'auth/index.html')), false, 'Legacy auth/index.html must be deleted');
        assert.strictEqual(fs.existsSync(path.join(root, 'src/js/authHandoff.js')), true, 'Shared src/js/authHandoff.js must exist');
        assert.strictEqual(fs.existsSync(path.join(root, 'dist/auth-handoff.min.js')), true, 'Built dist/auth-handoff.min.js must exist');

        const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
        assert.ok(vercel.rewrites.some((r) => r.source === '/auth' && r.destination === '/auth.html'), 'vercel.json rewrites /auth to /auth.html');
        assert.ok(vercel.rewrites.some((r) => r.source === '/auth/' && r.destination === '/auth.html'), 'vercel.json rewrites /auth/ to /auth.html');

        const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
        assert.ok(serverSrc.includes("'/auth': '/auth.html'"), 'server.js aliases /auth to /auth.html');
        assert.ok(serverSrc.includes("'/auth/': '/auth.html'"), 'server.js aliases /auth/ to /auth.html');

        const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
        assert.ok(indexHtml.includes('src="dist/auth-handoff.min.js'), 'index.html loads dist/auth-handoff.min.js');
        assert.ok(!indexHtml.includes('intent://auth'), 'index.html no longer duplicates intent://auth handoff inline');

        const authHtml = fs.readFileSync(path.join(root, 'auth.html'), 'utf8');
        assert.ok(authHtml.includes('src="dist/auth-handoff.min.js'), 'auth.html loads dist/auth-handoff.min.js');
        assert.ok(authHtml.includes('handoff.buildDeepLinks'), 'auth.html reuses shared deep-link builder');
        assert.ok(authHtml.includes('id="continue-web-btn"'), 'auth.html keeps Continue on Web button');
    });
});
