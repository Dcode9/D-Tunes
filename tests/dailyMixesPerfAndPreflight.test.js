const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');
const { callAI } = require('../lib/aiClient');
const { generateLegacyDailyMixes, FALLBACK_PLAYLISTS } = require('../lib/legacyDailyMixes');

const ROOT = path.join(__dirname, '..');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const aiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai.js'), 'utf8');
const DAILY_MIX_CACHE_KEY = 'dtunes_daily_mixes_cache_v1';

function createSongStore() {
    const store = {
        songs: new Map(),
        counter: 0,
        add: (song) => {
            if (!song) return null;
            const raw = song.saavn_id || song.id || song.url || null;
            const id = raw ? `song:${raw}` : `song_${store.counter++}`;
            store.songs.set(id, song);
            return id;
        },
        get: (id) => store.songs.get(id),
        clear: () => store.songs.clear()
    };
    return store;
}

function makePlayableSong(query, idx = 1) {
    const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    return {
        id: `saavn_${slug}_${idx}`,
        name: query,
        artist: `Artist ${idx}`,
        img: `https://cdn.example.com/art/${slug}_${idx}.jpg`,
        url: `https://cdn.example.com/audio/${slug}_${idx}.mp4`
    };
}

function loadAiHubEnv(env, { jiosaavnAPI, state, ui, ai, dverse, fetchImpl, loadRealAi = false }) {
    const songStore = createSongStore();
    env.window.songStore = songStore;
    env.window.jiosaavnAPI = jiosaavnAPI;
    env.window.dverse = dverse || { getSession: async () => ({ user: { id: 'user-1' } }) };
    if (ai) env.window.ai = ai;

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        navigator: { onLine: true },
        fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); }),
        AbortController,
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON,
        Map,
        Set,
        Date,
        Promise,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        FALLBACK_ART: 'assets/DTunes.svg',
        state: state || { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], playlists: {}, artistPlayCounts: {} },
        songStore,
        ui: ui || {
            createCard: (song) => `<div class="scroll-card"><h3 class="marquee-text">${song.name}</h3></div>`
        },
        utils: { escapeHtml: (s) => String(s ?? '') },
        player: { playDirect: () => {} },
        jiosaavnAPI
    });

    if (loadRealAi) {
        vm.runInContext(aiSource, context);
        if (ai) {
            Object.assign(context.window.ai, ai);
        }
    }
    vm.runInContext(aiHubSource, context);
    return { songStore, context };
}

test('Cold boot overlaps Supabase daily-mix read with fetchListeningStats(15) and fetches stats at most once across API and fallback', async () => {
    const env = createTestEnvironment();
    let statsCallCount = 0;
    let statsStarted = false;
    let supabaseReadStarted = false;
    let bothOverlapped = false;
    let capturedApiTaste = null;
    let capturedLlmPrompt = '';

    let resolveStats;
    let resolveSupabaseRead;

    const listeningRows = [
        {
            dtunes_tracks: { title: 'Kesariya', artist: 'Arijit Singh' },
            play_count: 14,
            total_duration_ms: 3600000
        }
    ];

    const dverse = {
        getSession: async () => ({ user: { id: 'user-overlap' } }),
        dtunes: {
            fetchListeningStats: (limit) => {
                statsCallCount += 1;
                assert.equal(limit, 15);
                statsStarted = true;
                if (supabaseReadStarted) bothOverlapped = true;
                return new Promise((resolve) => { resolveStats = () => resolve(listeningRows); });
            }
        },
        supabase: {
            from: () => ({
                select: () => ({
                    eq: () => ({
                        maybeSingle: () => {
                            supabaseReadStarted = true;
                            if (statsStarted) bothOverlapped = true;
                            return new Promise((resolve) => {
                                resolveSupabaseRead = () => resolve({ data: null, error: null });
                            });
                        }
                    })
                }),
                upsert: async () => ({ error: null })
            })
        }
    };

    const { context } = loadAiHubEnv(env, {
        loadRealAi: true,
        dverse,
        jiosaavnAPI: {
            searchSongs: async (query) => [makePlayableSong(query, 1)]
        },
        fetchImpl: async (url, opts) => {
            if (url === '/api/music/mixes') {
                const body = JSON.parse(opts.body);
                if (!body.type) {
                    capturedApiTaste = body.taste;
                }
                // Simulate server API failure so client falls back to generateCustomPlaylists
                return { ok: false, status: 503, text: async () => 'unavailable' };
            }
            if (String(url).includes('/api/chat')) {
                const body = JSON.parse(opts.body);
                capturedLlmPrompt = body.messages[1].content;
                return {
                    ok: true,
                    json: async () => ({
                        choices: [{
                            message: {
                                content: JSON.stringify({
                                    playlists: [{
                                        categoryTitle: 'Fallback Mix',
                                        title: 'Fallback Mix',
                                        description: 'Generated from prefetched stats',
                                        styleIndex: 0,
                                        songs: [
                                            { title: 'Kesariya', artist: 'Arijit Singh' },
                                            { title: 'Starboy', artist: 'The Weeknd' }
                                        ]
                                    }]
                                })
                            }
                        }]
                    })
                };
            }
            throw new Error(`Unexpected fetch: ${url}`);
        }
    });

    const renderPromise = context.window.aiHome.renderAIHome(false);

    // Wait a tick for both pre-flight calls to start
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(statsStarted, true, 'fetchListeningStats(15) must start during pre-flight');
    assert.equal(supabaseReadStarted, true, 'Supabase dtunes_daily_mixes read must start during pre-flight');
    assert.equal(bothOverlapped, true, 'Supabase read and fetchListeningStats(15) must overlap concurrently');

    resolveSupabaseRead();
    resolveStats();
    await renderPromise;

    assert.equal(statsCallCount, 1, 'fetchListeningStats(15) must be called at most once across API + fallback');
    assert.ok(capturedApiTaste && capturedApiTaste.stats.length === 1, 'API taste payload must include prefetched stats');
    assert.equal(capturedApiTaste.stats[0].title, 'Kesariya');
    assert.ok(capturedLlmPrompt.includes('"Kesariya" by Arijit Singh (14 plays, ~60 min listened)'),
        'Fallback generateCustomPlaylists must reuse prefetched stats without re-fetching');
});

test('hydrateMixes pools all 30 tracks across 6 mixes concurrently, deduplicates in-flight queries, and preserves ordering', async () => {
    const env = createTestEnvironment();
    let inFlight = 0;
    let maxInFlight = 0;
    const inFlightMixes = new Set();
    let maxSimultaneousMixes = 0;
    const searchCounts = new Map();

    // 6 mixes x 5 tracks = 30 tracks, with a shared duplicate query across mix 0 and mix 1
    const rawMixes = Array.from({ length: 6 }, (_, m) => ({
        key: `daily-mix-${m + 1}`,
        categoryTitle: `Category ${m + 1}`,
        title: `Mix ${m + 1}`,
        description: `Desc ${m + 1}`,
        styleIndex: m,
        songs: Array.from({ length: 5 }, (_, s) => ({
            title: (m === 1 && s === 0) ? 'Track M0-S0' : `Track M${m}-S${s}`,
            artist: (m === 1 && s === 0) ? 'Artist 0' : `Artist ${m}`
        }))
    }));
    // Add a 7th mix with only 1 playable track that should be filtered out
    rawMixes.push({
        key: 'daily-mix-7',
        categoryTitle: 'Too Short',
        title: 'Too Short',
        description: 'Only one playable song',
        styleIndex: 6,
        songs: [
            { title: 'Valid Single', artist: 'Solo' },
            { title: 'Broken Track', artist: 'Nobody' }
        ]
    });

    const { songStore, context } = loadAiHubEnv(env, {
        jiosaavnAPI: {
            searchSongs: async (query) => {
                searchCounts.set(query, (searchCounts.get(query) || 0) + 1);
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                const match = query.match(/M(\d+)-S(\d+)/);
                const mixId = match ? match[1] : query;
                inFlightMixes.add(mixId);
                maxSimultaneousMixes = Math.max(maxSimultaneousMixes, inFlightMixes.size);

                // Deliberately invert completion order (earlier tracks take slightly longer)
                const delay = match ? (18 - Number(match[2]) * 2) : 10;
                await new Promise((r) => setTimeout(r, delay));

                inFlight -= 1;
                inFlightMixes.delete(mixId);

                if (query.startsWith('Broken Track')) {
                    return [{ id: 'bad', name: query, artist: 'Nobody', img: 'assets/DTunes.svg', url: '' }];
                }
                return [makePlayableSong(query, 1)];
            }
        }
    });

    const hydrated = await context.window.aiHome.hydrateMixes(rawMixes);

    assert.equal(hydrated.length, 6, 'Mixes with fewer than 2 playable songs must be filtered out');
    assert.equal(maxInFlight, 6, 'Pooled hydrator must saturate default concurrency of 6');
    assert.ok(maxSimultaneousMixes >= 2,
        `Tracks from multiple mixes must hydrate concurrently (got maxSimultaneousMixes=${maxSimultaneousMixes})`);
    assert.equal(searchCounts.get('Track M0-S0 Artist 0'), 1,
        'Duplicate in-flight query across mixes must be deduplicated to 1 search call');

    // Verify exact mix order and exact track order inside each mix
    for (let m = 0; m < 6; m++) {
        assert.equal(hydrated[m].title, `Mix ${m + 1}`);
        assert.equal(hydrated[m].songs.length, 5);
        for (let s = 0; s < 5; s++) {
            const expectedTitle = (m === 1 && s === 0) ? 'Track M0-S0 Artist 0' : `Track M${m}-S${s} Artist ${m}`;
            assert.equal(hydrated[m].songs[s].name, expectedTitle, `Mix ${m} song ${s} order must be preserved`);
        }
    }
    assert.ok(songStore.songs.size >= 29, 'Hydrated songs must be registered in window.songStore via add()');

    // Verify configurable concurrency cap
    inFlight = 0;
    maxInFlight = 0;
    const boundedMixes = Array.from({ length: 3 }, (_, m) => ({
        title: `Bounded ${m}`,
        songs: Array.from({ length: 4 }, (_, s) => ({ title: `UniqueB M${m}-S${s}`, artist: `Band ${m}` }))
    }));
    await context.window.aiHome.hydrateMixes(boundedMixes, { concurrency: 3 });
    assert.equal(maxInFlight, 3, 'Configurable concurrency bound must be respected');
});

test('renderAIHome paints and writes local cache before Supabase upsert resolves, and suppresses self-write realtime reload', async () => {
    const env = createTestEnvironment();
    let upsertStarted = false;
    let upsertResolved = false;
    let resolveUpsert;
    let supabaseSelectCount = 0;

    const dverse = {
        getSession: async () => ({ user: { id: 'user-bg-upsert' } }),
        supabase: {
            from: () => ({
                select: () => ({
                    eq: () => ({
                        maybeSingle: async () => {
                            supabaseSelectCount += 1;
                            return { data: null, error: null };
                        }
                    })
                }),
                upsert: () => {
                    upsertStarted = true;
                    return new Promise((resolve) => {
                        resolveUpsert = () => {
                            upsertResolved = true;
                            resolve({ error: null });
                        };
                    });
                }
            })
        }
    };

    const { context } = loadAiHubEnv(env, {
        dverse,
        jiosaavnAPI: {
            searchSongs: async (query) => [makePlayableSong(query, 1)]
        },
        ai: {
            fetchServerMixes: async () => null,
            generateCustomPlaylists: async () => ([{
                categoryTitle: 'Instant Paint Mix',
                title: 'Instant Paint Mix',
                description: 'Paints before cloud upsert completes',
                styleIndex: 0,
                songs: [
                    { title: 'Fast Track 1', artist: 'Artist A' },
                    { title: 'Fast Track 2', artist: 'Artist B' }
                ]
            }])
        }
    });

    await context.window.aiHome.renderAIHome(false);

    // Local cache and DOM paint must already be complete while Supabase upsert is still pending
    assert.equal(upsertResolved, false, 'renderAIHome must NOT block paint on Supabase upsert');
    const cachedRaw = env.localStorage.getItem(DAILY_MIX_CACHE_KEY);
    assert.ok(cachedRaw, 'writeDailyMixCache must run before paint/return');
    const html = env.document.getElementById('ai-hub-container').innerHTML;
    assert.ok(html.includes('Instant Paint Mix'), 'renderDailyPlaylists must paint immediately');

    // Wait a microtask for background upsert to kick off
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(upsertStarted, true, 'Background Supabase upsert must be initiated');

    // Realtime refresh triggered right after local write must be ignored within the 10-second guard window
    const selectsBeforeRefresh = supabaseSelectCount;
    await context.window.aiHome.refreshDailyMixesFromCloud();
    assert.equal(supabaseSelectCount, selectsBeforeRefresh, 'refreshDailyMixesFromCloud must ignore self-write within 10s guard window');
    assert.ok(env.localStorage.getItem(DAILY_MIX_CACHE_KEY), 'Local cache must not be cleared during self-write guard window');

    // Resolve background upsert cleanly
    resolveUpsert();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(upsertResolved, true);
});

test('callAI respects totalTimeoutMs budget across retries', async () => {
    let attempts = 0;
    const start = Date.now();
    // AbortSignal.timeout uses an unref'd timer in Node; keep the event loop alive while the mock fetch waits on it
    const keepAlive = setTimeout(() => {}, 1000);
    let result;
    try {
        result = await callAI('test prompt', 'system', {
            timeoutMs: 80,
            totalTimeoutMs: 120,
            retries: 2,
            fetch: (_url, { signal }) => new Promise((_resolve, reject) => {
                attempts += 1;
                if (signal) {
                    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                }
            }),
        });
    } finally {
        clearTimeout(keepAlive);
    }
    const elapsed = Date.now() - start;

    assert.equal(result, null, 'callAI should return null when totalTimeoutMs budget is exhausted');
    assert.equal(attempts, 1, 'callAI should not start a retry when remaining budget cannot fit backoff');
    assert.ok(elapsed < 250, `callAI should abort within totalTimeoutMs budget (took ${elapsed}ms)`);
});

test('generateLegacyDailyMixes configures aligned AI timeout budget and shares query cache across primary and fallback hydration', async () => {
    let capturedAiOptions = null;
    const searchCounts = new Map();

    // First fallback song is "Blinding Lights" by "The Weeknd"
    const overlapSong = FALLBACK_PLAYLISTS[0].songs[0];
    const overlapQuery = `${overlapSong.title} ${overlapSong.artist}`;

    const saavn = {
        searchSongs: async (query) => {
            searchCounts.set(query, (searchCounts.get(query) || 0) + 1);
            if (query.startsWith('Unplayable')) {
                return [{ id: 'bad', title: query, url: '', img: '' }];
            }
            return [{
                saavn_id: `id_${query}`,
                id: `id_${query}`,
                title: query,
                name: query,
                primary_artists: 'Artist',
                artist: 'Artist',
                duration: 200,
                url: `https://cdn.example.com/${encodeURIComponent(query)}.mp3`,
                img: `https://cdn.example.com/${encodeURIComponent(query)}.jpg`,
            }];
        }
    };

    const result = await generateLegacyDailyMixes(
        { userId: 'user-cache', taste: { liked: [{ title: 'Starboy', artist: 'The Weeknd' }] } },
        {
            saavn,
            callAI: async (_prompt, _systemPrompt, options) => {
                capturedAiOptions = options;
                // Primary mix has only 1 playable song (overlapSong) + 1 unplayable -> drops to 0 mixes -> triggers fallback
                return {
                    playlists: [{
                        categoryTitle: 'Partial Mix',
                        title: 'Partial Mix',
                        description: 'Will fall back after primary hydration',
                        styleIndex: 0,
                        songs: [
                            { title: overlapSong.title, artist: overlapSong.artist },
                            { title: 'Unplayable Track', artist: 'Nobody' },
                        ],
                    }],
                };
            },
        }
    );

    assert.ok(capturedAiOptions, 'callAI must receive options');
    assert.ok(capturedAiOptions.totalTimeoutMs > 0 && capturedAiOptions.totalTimeoutMs < 12000,
        `totalTimeoutMs (${capturedAiOptions.totalTimeoutMs}) must leave headroom inside client API_TIMEOUT_MS (12000ms)`);
    assert.equal(result.mixes.length, FALLBACK_PLAYLISTS.length, 'Should fall back to FALLBACK_PLAYLISTS');
    assert.equal(searchCounts.get(overlapQuery), 1,
        `Shared cache must reuse "${overlapQuery}" from primary pass during fallback pass (called ${searchCounts.get(overlapQuery)} times)`);
});
