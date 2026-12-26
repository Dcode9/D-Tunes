const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const spotifyService = require('../lib/spotifyService');

const ROOT = path.join(__dirname, '..');

function loadClientSpotifyEnv(overrides = {}) {
    const elements = new Map();
    const makeEl = (id, tag = 'div') => {
        const classes = new Set();
        const el = {
            id,
            tagName: tag.toUpperCase(),
            value: '',
            textContent: '',
            innerHTML: '',
            disabled: false,
            className: '',
            classList: {
                add: (...cls) => cls.forEach((c) => classes.add(c)),
                remove: (...cls) => cls.forEach((c) => classes.delete(c)),
                contains: (c) => classes.has(c),
            },
            focus: () => {},
            select: () => {},
        };
        elements.set(id, el);
        return el;
    };

    const modalEl = makeEl('spotify-modal');
    modalEl.classList.add('hidden');
    makeEl('sp-link-input', 'input');
    makeEl('btn-start-spotify-import', 'button');
    const matchSection = makeEl('sp-match-section');
    matchSection.classList.add('hidden');
    makeEl('sp-imported-title', 'h4');
    makeEl('sp-match-counter', 'p');
    makeEl('sp-match-spinner', 'div');
    const banner = makeEl('sp-truncation-banner');
    banner.classList.add('hidden');
    makeEl('sp-truncation-text', 'span');
    makeEl('sp-matched-tracks-list', 'div');
    const actionsBar = makeEl('sp-actions-bar');
    actionsBar.classList.add('hidden');
    makeEl('sp-playlist-name-input', 'input');
    const dupWarning = makeEl('sp-duplicate-warning', 'p');
    dupWarning.classList.add('hidden');
    makeEl('btn-sp-play-now', 'button');
    makeEl('btn-sp-save-playlist', 'button');

    const storageMap = new Map();
    const state = {
        quality: 'high',
        playlists: overrides.playlists || {},
        queue: [],
        userQueue: [],
        idx: 0,
    };

    const document = {
        getElementById: (id) => {
            if (elements.has(id)) return elements.get(id);
            if (/^sp-(item|status|edit-query)-\d+$/.test(id)) {
                return makeEl(id);
            }
            return null;
        },
        createElement: () => ({ innerHTML: '', value: '' }),
    };

    const addedSongs = [];
    const openedPlaylists = [];
    const sandbox = {
        window: {
            location: { href: 'http://localhost:3000/', hash: '' },
            electronAPI: null,
            cloudLibrary: { savePlaylist: () => {} },
        },
        document,
        navigator: { onLine: true, clipboard: { readText: async () => '' } },
        localStorage: {
            getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
            setItem: (k, v) => storageMap.set(k, String(v)),
        },
        state,
        songStore: { add: (song) => addedSongs.push(song) },
        player: { playDirect: () => {} },
        ui: {
            toggleSpotifyModal: (show) => {
                const modal = document.getElementById('spotify-modal');
                if (show) {
                    sandbox.window.spotifyImporterWeb.resetModalState();
                    modal.classList.remove('hidden');
                } else {
                    sandbox.window.spotifyImporterWeb.cancelImport({ silent: true });
                    modal.classList.add('hidden');
                }
            },
            renderPlaylists: () => {},
            openPlaylist: (name) => openedPlaylists.push(name),
            renderQueue: () => {},
            setSpotifyState: () => {},
        },
        cloudLibrary: { savePlaylist: () => {} },
        fetch: overrides.fetch || (async () => ({ ok: false, status: 404 })),
        AbortController,
        URL,
        URLSearchParams,
        Set,
        Map,
        Promise,
        setTimeout,
        clearTimeout,
        console: { warn: () => {}, log: () => {}, error: () => {} },
    };

    vm.createContext(sandbox);
    const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
    const spotifySrc = fs.readFileSync(path.join(ROOT, 'src/js/spotify.js'), 'utf8');
    vm.runInContext(utilsSrc, sandbox);
    sandbox.jiosaavnAPI = overrides.jiosaavnAPI || { searchSongs: async () => [] };
    vm.runInContext(spotifySrc, sandbox);

    return {
        sandbox,
        spotifyImporterWeb: sandbox.window.spotifyImporterWeb,
        elements,
        state,
        addedSongs,
        openedPlaylists,
        storageMap,
    };
}

test('Server URL parser normalizes canonical, localized, legacy user, and URI Spotify links', () => {
    assert.deepEqual(
        spotifyService.parseSpotifyResource('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc'),
        { type: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M', canonicalUrl: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M' }
    );
    assert.deepEqual(
        spotifyService.parseSpotifyResource('https://open.spotify.com/intl-en/playlist/AbC123xyz?si=999'),
        { type: 'playlist', id: 'AbC123xyz', canonicalUrl: 'https://open.spotify.com/playlist/AbC123xyz' }
    );
    assert.deepEqual(
        spotifyService.parseSpotifyResource('https://open.spotify.com/intl-es/user/alice/playlist/Pl4yL1st99'),
        { type: 'playlist', id: 'Pl4yL1st99', canonicalUrl: 'https://open.spotify.com/playlist/Pl4yL1st99' }
    );
    assert.deepEqual(
        spotifyService.parseSpotifyResource('spotify:playlist:UriPl12345'),
        { type: 'playlist', id: 'UriPl12345', canonicalUrl: 'https://open.spotify.com/playlist/UriPl12345' }
    );
    assert.deepEqual(
        spotifyService.parseSpotifyResource('spotify:user:bob:playlist:Legacy777'),
        { type: 'playlist', id: 'Legacy777', canonicalUrl: 'https://open.spotify.com/playlist/Legacy777' }
    );
});

test('Server resolveSpotifyUrl follows spotify.link redirects on allowlisted domains and blocks SSRF', async () => {
    const hops = [];
    const mockFetch = async (url) => {
        hops.push(url);
        if (url === 'https://spotify.link/late-night-drive') {
            return { status: 302, headers: new Map([['location', 'https://spotify.app.link/abc123']]) };
        }
        if (url === 'https://spotify.app.link/abc123') {
            return { status: 302, headers: new Map([['location', 'https://open.spotify.com/intl-en/playlist/LateNight150?si=xyz']]) };
        }
        return { status: 404, ok: false, headers: new Map() };
    };

    const resolved = await spotifyService.resolveSpotifyUrl('https://spotify.link/late-night-drive', { fetchImpl: mockFetch });
    assert.equal(resolved.type, 'playlist');
    assert.equal(resolved.id, 'LateNight150');
    assert.equal(resolved.canonicalUrl, 'https://open.spotify.com/playlist/LateNight150');
    assert.equal(hops.length, 2);

    // Block SSRF redirect to loopback/private host
    await assert.rejects(
        () => spotifyService.resolveSpotifyUrl('https://spotify.link/ssrf', {
            fetchImpl: async () => ({
                status: 302,
                headers: new Map([['location', 'http://127.0.0.1:8080/internal']]),
            }),
        }),
        /not an allowed Spotify domain/i
    );

    // Block non-Spotify input host
    await assert.rejects(
        () => spotifyService.resolveSpotifyUrl('https://evil.example/playlist/123', { fetchImpl: mockFetch }),
        /Unsupported Spotify URL host/i
    );

    // Block >5 redirects
    let redirectCount = 0;
    await assert.rejects(
        () => spotifyService.resolveSpotifyUrl('https://spotify.link/loop', {
            fetchImpl: async () => ({
                status: 302,
                headers: new Map([['location', `https://spotify.app.link/hop-${++redirectCount}`]]),
            }),
        }),
        /Too many redirects/i
    );
});

test('Server Spotify Web API paginates >100 tracks and caches client credentials token', async () => {
    spotifyService.clearSpotifyTokenCache();
    let tokenCalls = 0;
    const makeItems = (start, count) =>
        Array.from({ length: count }, (_, idx) => ({
            is_local: false,
            track: {
                name: `Track ${start + idx}`,
                duration_ms: 210000 + idx * 1000,
                artists: [{ name: `Artist ${start + idx}` }],
            },
        }));

    const mockFetch = async (url, init) => {
        if (url === 'https://accounts.spotify.com/api/token') {
            tokenCalls++;
            assert.equal(init.method, 'POST');
            return {
                ok: true,
                status: 200,
                json: async () => ({ access_token: 'cached-token-123', expires_in: 3600 }),
            };
        }
        if (url.startsWith('https://api.spotify.com/v1/playlists/Big150?')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    name: 'Late Night Drive',
                    tracks: {
                        items: makeItems(1, 100),
                        total: 150,
                        limit: 100,
                        next: 'https://api.spotify.com/v1/playlists/Big150/tracks?offset=100&limit=100',
                    },
                }),
            };
        }
        if (url === 'https://api.spotify.com/v1/playlists/Big150/tracks?offset=100&limit=100') {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    items: makeItems(101, 50),
                    total: 150,
                    limit: 100,
                    next: null,
                }),
            };
        }
        return { ok: false, status: 404 };
    };

    const env = { SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec' };
    const first = await spotifyService.fetchViaSpotifyApi(
        { type: 'playlist', id: 'Big150' },
        { fetchImpl: mockFetch, env }
    );
    assert.equal(first.title, 'Late Night Drive');
    assert.equal(first.tracks.length, 150);
    assert.equal(first.totalCount, 150);
    assert.equal(first.truncated, false);
    assert.equal(first.source, 'api');
    assert.equal(tokenCalls, 1);

    // Second call reuses cached token
    const second = await spotifyService.fetchViaSpotifyApi(
        { type: 'playlist', id: 'Big150' },
        { fetchImpl: mockFetch, env }
    );
    assert.equal(second.tracks.length, 150);
    assert.equal(tokenCalls, 1);
    spotifyService.clearSpotifyTokenCache();
});

test('Server embed fallback parser flags 100-track playlist truncation', () => {
    const trackList = Array.from({ length: 100 }, (_, i) => ({
        title: `Song ${i + 1}`,
        subtitle: `Artist ${i + 1}`,
        duration: 200000,
    }));
    const payload = {
        props: {
            pageProps: {
                state: {
                    data: {
                        entity: {
                            name: 'Huge Playlist',
                            trackList,
                        },
                    },
                },
            },
        },
    };
    const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script>`;
    const parsed = spotifyService.parseSpotifyEmbedHtml(html, 'playlist');
    assert.equal(parsed.title, 'Huge Playlist');
    assert.equal(parsed.tracks.length, 100);
    assert.equal(parsed.totalCount, 100);
    assert.equal(parsed.truncated, true);
    assert.equal(parsed.source, 'embed');
});

test('Client candidate scoring prefers studio recording over remix and aligns artist + duration', () => {
    const { spotifyImporterWeb } = loadClientSpotifyEnv();
    const spotifyTrack = {
        title: 'Midnight City',
        artist: 'M83',
        durationMs: 243000, // 4:03
    };
    const candidates = [
        { id: 'remix', name: 'Midnight City (Eric Prydz Private Remix)', artist: 'M83', duration: 318 },
        { id: 'studio', name: 'Midnight City', artist: 'M83', duration: 243 },
        { id: 'live', name: 'Midnight City (Live)', artist: 'M83', duration: 255 },
    ];

    const ranked = spotifyImporterWeb.rankCandidates(spotifyTrack, candidates);
    assert.equal(ranked[0].id, 'studio');
    assert.equal(ranked.length, 3);
});

test('Client importer supports spotify.link, inline Swap/Retry/Edit query, truncation banner, and duplicate-safe saving', async () => {
    const searchCalls = [];
    const env = loadClientSpotifyEnv({
        playlists: {
            'Late Night Drive': [{ id: 'existing-1', name: 'Existing Song', artist: 'Existing Artist' }],
        },
        fetch: async (url) => {
            if (url.startsWith('/api/music/spotify-playlist?url=')) {
                return {
                    ok: true,
                    json: async () => ({
                        ok: true,
                        title: 'Late Night Drive',
                        truncated: true,
                        totalCount: 150,
                        source: 'embed',
                        tracks: [
                            { title: 'Midnight City', artist: 'M83', durationMs: 243000 },
                            { title: 'Nightcall', artist: 'Kavinsky', durationMs: 258000 },
                        ],
                    }),
                };
            }
            return { ok: false, status: 404 };
        },
        jiosaavnAPI: {
            searchSongs: async (query) => {
                searchCalls.push(query);
                if (query.includes('Midnight City')) {
                    return [
                        { id: 'remix-1', name: 'Midnight City (Remix)', artist: 'M83', duration: 318 },
                        { id: 'studio-1', name: 'Midnight City', artist: 'M83', duration: 243 },
                    ];
                }
                if (query === 'Nightcall Kavinsky') {
                    return [];
                }
                if (query === 'Nightcall Drive') {
                    return [{ id: 'nightcall-1', name: 'Nightcall', artist: 'Kavinsky', duration: 258 }];
                }
                return [];
            },
        },
    });

    const { spotifyImporterWeb, elements, state, openedPlaylists } = env;
    elements.get('sp-link-input').value = 'https://spotify.link/late-night-drive';

    await spotifyImporterWeb.startImport();

    // Truncation banner visible
    assert.equal(elements.get('sp-truncation-banner').classList.contains('hidden'), false);
    // Studio candidate ranked first instead of remix
    assert.equal(spotifyImporterWeb.trackEntries[0].candidates[0].id, 'studio-1');
    assert.equal(spotifyImporterWeb.trackEntries[0].selectedIndex, 0);
    // Second track not found
    assert.equal(spotifyImporterWeb.trackEntries[1].status, 'not_found');
    assert.equal(spotifyImporterWeb.matchedSongs.length, 1);

    // Swap candidate on row 0
    spotifyImporterWeb.toggleSwap(0);
    assert.equal(spotifyImporterWeb.trackEntries[0].expanded, true);
    spotifyImporterWeb.selectCandidate(0, 1);
    assert.equal(spotifyImporterWeb.trackEntries[0].selectedIndex, 1);
    assert.equal(spotifyImporterWeb.matchedSongs[0].id, 'remix-1');

    // Edit query & retry on row 1
    spotifyImporterWeb.toggleEditQuery(1);
    elements.get('sp-edit-query-1').value = 'Nightcall Drive';
    await spotifyImporterWeb.submitEditedQuery(1);
    assert.equal(spotifyImporterWeb.trackEntries[1].status, 'matched');
    assert.equal(spotifyImporterWeb.matchedSongs.length, 2);

    // Duplicate warning & collision-safe save (even if user types existing name)
    assert.equal(elements.get('sp-playlist-name-input').value, 'Late Night Drive (1)');
    assert.equal(elements.get('sp-duplicate-warning').classList.contains('hidden'), false);

    elements.get('sp-playlist-name-input').value = 'Late Night Drive';
    spotifyImporterWeb.updatePlaylistNameWarning();
    assert.match(elements.get('sp-duplicate-warning').textContent, /already exists/i);

    await spotifyImporterWeb.saveAsPlaylist();
    // Existing playlist untouched!
    assert.equal(state.playlists['Late Night Drive'].length, 1);
    assert.equal(state.playlists['Late Night Drive'][0].id, 'existing-1');
    // Saved under deduplicated name!
    assert.equal(state.playlists['Late Night Drive (1)'].length, 2);
    assert.equal(openedPlaylists[0], 'Late Night Drive (1)');
});

test('Closing #spotify-modal mid-import aborts AbortController and stops further searchSongs calls', async () => {
    let searchCount = 0;
    let abortedSignals = 0;
    const resolvers = [];

    const env = loadClientSpotifyEnv({
        fetch: async () => ({
            ok: true,
            json: async () => ({
                ok: true,
                title: 'Long Playlist',
                truncated: false,
                totalCount: 20,
                source: 'api',
                tracks: Array.from({ length: 20 }, (_, i) => ({
                    title: `Track ${i + 1}`,
                    artist: `Artist ${i + 1}`,
                    durationMs: 200000,
                })),
            }),
        }),
        jiosaavnAPI: {
            searchSongs: (query, limit, options) => {
                searchCount++;
                const signal = options && options.signal;
                return new Promise((resolve, reject) => {
                    if (signal && signal.aborted) {
                        abortedSignals++;
                        const err = new Error('Aborted');
                        err.name = 'AbortError';
                        return reject(err);
                    }
                    if (signal) {
                        signal.addEventListener('abort', () => {
                            abortedSignals++;
                            const err = new Error('Aborted');
                            err.name = 'AbortError';
                            reject(err);
                        }, { once: true });
                    }
                    resolvers.push(() => resolve([{ id: `s-${searchCount}`, name: query, artist: 'Artist', duration: 200 }]));
                });
            },
        },
    });

    const { spotifyImporterWeb, elements, sandbox } = env;
    elements.get('sp-link-input').value = 'https://open.spotify.com/playlist/Long20';

    const importPromise = spotifyImporterWeb.startImport();
    // Wait until the 5 concurrent workers have started their first batch
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(searchCount, 5);
    assert.equal(spotifyImporterWeb.abortController.signal.aborted, false);

    // Close modal mid-import
    sandbox.ui.toggleSpotifyModal(false);
    await importPromise;

    assert.equal(abortedSignals, 5);
    assert.equal(searchCount, 5, 'No further searchSongs calls should occur after modal closes');
    assert.equal(spotifyImporterWeb.isImporting, false);
});
