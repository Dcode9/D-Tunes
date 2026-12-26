const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.resolve(__dirname, '..');
const STATE_JS = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
const DVERSE_JS = fs.readFileSync(path.join(ROOT, 'src/js/dverseClient.js'), 'utf8');

function makeSong(index) {
    return {
        id: `track-${index}`,
        name: `Track Title ${index}`,
        title: `Track Title ${index}`,
        artist: `Artist ${index}`,
        album: `Album ${index}`,
        img: `https://cdn.example.com/art-${index}.jpg`,
        duration: 215,
        url: `https://cdn.example.com/stream-${index}.mp3`,
        source: 'jiosaavn'
    };
}

function createFakeClock(startMs = 1700000000000) {
    let now = startMs;
    let nextId = 1;
    const timers = new Map();

    const clock = {
        now: () => now,
        setTimeout: (fn, delay = 0) => {
            const id = nextId++;
            timers.set(id, { id, fn, runAt: now + Math.max(0, Number(delay) || 0) });
            return id;
        },
        clearTimeout: (id) => {
            timers.delete(id);
        },
        advance: async (ms) => {
            const target = now + ms;
            while (true) {
                let earliest = null;
                for (const t of timers.values()) {
                    if (t.runAt <= target && (!earliest || t.runAt < earliest.runAt)) {
                        earliest = t;
                    }
                }
                if (!earliest) break;
                timers.delete(earliest.id);
                now = earliest.runAt;
                earliest.fn();
                for (let i = 0; i < 8; i++) {
                    await Promise.resolve();
                }
            }
            now = target;
            await Promise.resolve();
        },
        pendingCount: () => timers.size
    };

    return clock;
}

function createPlaybackSandbox({ clock = null, supabaseMock = null, fetchMock = null } = {}) {
    const env = createTestEnvironment();
    const sandbox = env.window;
    sandbox.window = sandbox;
    sandbox.document = env.document;
    sandbox.localStorage = env.localStorage;
    sandbox.sessionStorage = env.sessionStorage;
    sandbox.navigator = env.navigator;
    sandbox.fetch = fetchMock || env.fetch;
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
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.TextDecoder = TextDecoder;
    sandbox.Uint8Array = Uint8Array;
    sandbox.btoa = btoa;
    sandbox.atob = atob;
    sandbox.console = console;
    sandbox.crypto = globalThis.crypto || require('crypto').webcrypto;
    sandbox.CustomEvent = globalThis.CustomEvent || class CustomEvent {
        constructor(type, opts = {}) {
            this.type = type;
            this.detail = opts.detail;
        }
    };

    if (clock) {
        const RealDate = Date;
        class FakeDate extends RealDate {
            constructor(...args) {
                if (args.length === 0) super(clock.now());
                else super(...args);
            }
            static now() {
                return clock.now();
            }
        }
        sandbox.Date = FakeDate;
        sandbox.setTimeout = clock.setTimeout;
        sandbox.clearTimeout = clock.clearTimeout;
    } else {
        sandbox.setTimeout = setTimeout;
        sandbox.clearTimeout = clearTimeout;
    }
    sandbox.setInterval = setInterval;
    sandbox.clearInterval = clearInterval;

    // Track audio.src assignments cleanly
    let audioSrcValue = '';
    const audioListeners = new Map();
    const audio = {
        currentTime: 0,
        duration: 215,
        paused: false,
        ended: false,
        srcAssignments: 0,
        get src() { return audioSrcValue; },
        set src(val) {
            audioSrcValue = String(val || '');
            audio.srcAssignments += 1;
        },
        get currentSrc() { return audioSrcValue; },
        addEventListener: (evt, fn) => {
            if (!audioListeners.has(evt)) audioListeners.set(evt, []);
            audioListeners.get(evt).push(fn);
        },
        removeEventListener: (evt, fn) => {
            const list = audioListeners.get(evt);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx !== -1) list.splice(idx, 1);
        },
        emit: (evt) => {
            for (const fn of [...(audioListeners.get(evt) || [])]) fn();
        }
    };
    sandbox.audio = audio;
    sandbox.currentProgress = 0;
    sandbox.FALLBACK_ART = 'DTunes.svg';

    sandbox.ui = {
        enableControls: () => {},
        updateMetadata: () => {},
        renderQueue: () => {},
        renderHistory: () => {},
        renderLibraryLists: () => {},
        renderPlaylists: () => {},
        updateProfileUI: () => {},
        getCurrentView: () => 'home'
    };

    // Ensure seek-bar and player-footer exist in mock DOM
    const seekBar = env.document.createElement('input');
    seekBar.id = 'seek-bar';
    env.document.body.appendChild(seekBar);
    const footer = env.document.createElement('div');
    footer.id = 'player-footer';
    env.document.body.appendChild(footer);

    if (supabaseMock) {
        sandbox.DVERSE_CONFIG = {
            supabaseUrl: 'https://test.supabase.co',
            supabaseAnonKey: 'test-anon-key'
        };
        sandbox.supabase = {
            createClient: () => supabaseMock
        };
    }

    const ctx = vm.createContext(sandbox);
    if (supabaseMock) {
        vm.runInContext(DVERSE_JS, ctx);
    }
    vm.runInContext(STATE_JS, ctx);
    // Expose lexical `persist` and `cloudLibrary` for test assertions
    const refs = vm.runInContext('({ persist, state, cloudLibrary })', ctx);

    return { sandbox, ctx, audio, ...refs };
}

function createMockSupabase({ session, onRealtimeTrigger } = {}) {
    const calls = {
        trackUpserts: 0,
        playbackUpserts: 0,
        playbackSelectCalls: 0,
        playbackGetCalls: 0
    };
    const channelHandlers = new Map();
    let failNextTrackUpsert = false;

    const client = {
        auth: {
            getSession: async () => ({ data: { session }, error: null }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
            signOut: async () => ({ error: null })
        },
        rpc: async (fnName, params) => {
            if (fnName === 'upsert_playback_state_atomic') {
                calls.playbackUpserts += 1;
                const row = {
                    user_id: session?.user?.id || null,
                    track_id: params?.p_track?.id || null,
                    playback_state: params?.p_playback_state || {},
                    updated_at: params?.p_updated_at || new Date().toISOString()
                };
                if (typeof onRealtimeTrigger === 'function') {
                    onRealtimeTrigger('dtunes_playback_state', { new: row });
                }
                return { data: row, error: null };
            }
            return { data: null, error: null };
        },
        from: (table) => {
            if (table === 'dtunes_tracks') {
                return {
                    upsert: async () => {
                        calls.trackUpserts += 1;
                        if (failNextTrackUpsert) {
                            failNextTrackUpsert = false;
                            return { error: { message: 'transient error' } };
                        }
                        return { error: null };
                    }
                };
            }
            if (table === 'dtunes_playback_state') {
                return {
                    upsert: (row) => {
                        calls.playbackUpserts += 1;
                        if (typeof onRealtimeTrigger === 'function') {
                            onRealtimeTrigger(table, { new: row });
                        }
                        const promise = Promise.resolve({ error: null });
                        promise.select = () => {
                            calls.playbackSelectCalls += 1;
                            return {
                                single: async () => ({ data: row, error: null })
                            };
                        };
                        return promise;
                    },
                    select: () => ({
                        eq: () => ({
                            maybeSingle: async () => {
                                calls.playbackGetCalls += 1;
                                return { data: null, error: null };
                            }
                        })
                    })
                };
            }
            return {
                select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
                upsert: async () => ({ error: null })
            };
        },
        channel: () => {
            const ch = {
                on: (_event, filter, cb) => {
                    channelHandlers.set(filter.table, cb);
                    return ch;
                },
                subscribe: () => ch,
                unsubscribe: () => {}
            };
            return ch;
        }
    };

    const fetchMock = async (url, options = {}) => {
        if (String(url).includes('/api/catalog/tracks/register')) {
            calls.trackUpserts += 1;
            if (failNextTrackUpsert) {
                failNextTrackUpsert = false;
                return {
                    ok: false,
                    status: 500,
                    json: async () => ({ ok: false, error: 'transient error' })
                };
            }
            const body = options.body ? JSON.parse(options.body) : {};
            return {
                ok: true,
                status: 200,
                json: async () => ({ ok: true, registeredIds: body.trackIds || [] })
            };
        }
        return { ok: true, status: 200, json: async () => ({}) };
    };

    return {
        client,
        calls,
        fetchMock,
        channelHandlers,
        setFailNextTrackUpsert: (val) => { failNextTrackUpsert = val; },
        emitRealtime: (table, payload) => {
            const cb = channelHandlers.get(table);
            if (cb) cb(payload);
        }
    };
}

test('Playback Cloud Sync & Realtime Echo Suppression Suite', async (t) => {

    await t.test('Req 1: persist.savePosition() does not trigger cloud writes on every 5-second tick and enforces 60s coarse gate', async () => {
        const clock = createFakeClock();
        const { persist, state, cloudLibrary, audio } = createPlaybackSandbox({ clock });

        let scheduleCalls = 0;
        cloudLibrary.session = { user: { id: 'user-1' } };
        cloudLibrary.schedulePlaybackSave = () => { scheduleCalls += 1; };

        state.currentTrack = makeSong(1);
        state.playing = true;
        audio.currentTime = 5;

        // Simulate 11 ticks (5s through 55s)
        for (let sec = 5; sec <= 55; sec += 5) {
            audio.currentTime = sec;
            persist.savePosition();
            await clock.advance(5000);
        }

        assert.equal(scheduleCalls, 0, '5-second ticks within 60s window must not schedule cloud saves');
        const savedPos = JSON.parse(cloudLibrary.captureLocalSnapshot ? 'true' : 'false');
        assert.equal(savedPos, true);

        // Advance another 5s (60s total since first tick at t=0) -> coarse gate opens once
        await clock.advance(5000);
        audio.currentTime = 65;
        persist.savePosition();
        assert.equal(scheduleCalls, 1, 'Coarse 60s gate should allow at most 1 cloud save after 60s');

        // Next 5-second tick at 70s must not trigger another cloud save
        await clock.advance(5000);
        audio.currentTime = 70;
        persist.savePosition();
        assert.equal(scheduleCalls, 1, 'Subsequent 5-second tick must remain gated until another 60s elapse');
    });

    await t.test('Req 2: persist.snapshot() removes duplicate q/uq keys and cuts serialized size by 45%-50%', () => {
        const { persist, state, audio } = createPlaybackSandbox();

        for (const count of [20, 50, 100]) {
            state.queue = Array.from({ length: count }, (_, i) => makeSong(i + 1));
            state.userQueue = Array.from({ length: Math.min(5, count) }, (_, i) => makeSong(1000 + i));
            state.currentTrack = state.queue[0];
            state.idx = 0;
            state.playing = true;
            audio.currentTime = 42;

            const snap = persist.snapshot();
            assert.equal('q' in snap, false, 'snapshot must not contain duplicate q key');
            assert.equal('uq' in snap, false, 'snapshot must not contain duplicate uq key');
            assert.equal(Array.isArray(snap.queue), true, 'snapshot must contain canonical queue');
            assert.equal(Array.isArray(snap.userQueue), true, 'snapshot must contain canonical userQueue');
            assert.equal(snap.queue.length, count);
            assert.equal(typeof snap.clientId, 'string');
            assert.ok(snap.clientId.length > 0, 'snapshot must include non-empty clientId');
            // Verify Android cross-client contract fields
            assert.equal(snap.index, 0);
            assert.equal(snap.positionMs, 42000);
            assert.equal(snap.isPlaying, true);
            assert.ok(snap.updated_at);

            const legacyDuplicated = { ...snap, q: snap.queue, uq: snap.userQueue };
            const newBytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
            const oldBytes = Buffer.byteLength(JSON.stringify(legacyDuplicated), 'utf8');
            const reductionPct = ((oldBytes - newBytes) / oldBytes) * 100;
            assert.ok(
                reductionPct >= 45 && reductionPct <= 50,
                `Expected 45%-50% byte reduction for ${count}-track queue, got ${reductionPct.toFixed(2)}% (${oldBytes} -> ${newBytes} bytes)`
            );
        }
    });

    await t.test('Req 3: upsertTrack caches confirmed track IDs per session and savePlaybackState omits .select().single()', async () => {
        const session = { user: { id: 'user-cache-1' }, access_token: 'tok' };
        const supa = createMockSupabase({ session });
        const { sandbox } = createPlaybackSandbox({ supabaseMock: supa.client, fetchMock: supa.fetchMock });

        await sandbox.dverse.getSession();
        const song = makeSong(42);

        // Failed upsert must NOT be cached
        supa.setFailNextTrackUpsert(true);
        await sandbox.dverse.dtunes.upsertTrack(song);
        assert.equal(supa.calls.trackUpserts, 1);

        // Retry succeeds and caches track-42
        await sandbox.dverse.dtunes.upsertTrack(song);
        assert.equal(supa.calls.trackUpserts, 2);

        // Subsequent calls for same track skip HTTP upsert
        await sandbox.dverse.dtunes.upsertTrack(song);
        await sandbox.dverse.dtunes.savePlaybackState({ track: song, time: 10, updated_at: new Date().toISOString() });
        assert.equal(supa.calls.trackUpserts, 2, 'Confirmed track ID must be cached in-memory per session');
        assert.equal(supa.calls.playbackUpserts, 1);
        assert.equal(supa.calls.playbackSelectCalls, 0, 'savePlaybackState must not chain .select().single()');

        // Different track upserts once
        await sandbox.dverse.dtunes.upsertTrack(makeSong(43));
        assert.equal(supa.calls.trackUpserts, 3);

        // Sign out clears confirmed track cache (re-authenticate before re-testing upsertTrack)
        await sandbox.dverse.signOut();
        await sandbox.dverse.getSession();
        await sandbox.dverse.dtunes.upsertTrack(song);
        assert.equal(supa.calls.trackUpserts, 4, 'signOut must clear confirmedTrackIds cache');
    });

    await t.test('Req 4 & Req 5: Self-originated Realtime echoes are suppressed; remote events apply without getPlaybackState or audio.src reset', async () => {
        const clock = createFakeClock();
        const session = { user: { id: 'user-rt-1' }, access_token: 'tok' };
        const supa = createMockSupabase({ session });
        const { sandbox, persist, state, cloudLibrary, audio } = createPlaybackSandbox({ clock, supabaseMock: supa.client });

        await sandbox.dverse.getSession();
        cloudLibrary.session = session;
        cloudLibrary.connectRealtime(session.user.id);
        await clock.advance(2100); // allow idle subscribe

        const track1 = makeSong(1);
        state.queue = [track1, makeSong(2)];
        state.currentTrack = track1;
        state.idx = 0;
        state.playing = true;
        audio.src = track1.url;
        audio.currentTime = 30;
        const initialSrcAssignments = audio.srcAssignments;

        let applyCalls = 0;
        const origApply = persist.apply;
        persist.apply = (...args) => {
            applyCalls += 1;
            return origApply(...args);
        };

        // 1. Self-originated Realtime event with matching clientId
        const localSnap = persist.snapshot();
        supa.emitRealtime('dtunes_playback_state', {
            new: {
                user_id: session.user.id,
                track_id: track1.id,
                playback_state: localSnap,
                updated_at: localSnap.updated_at
            }
        });
        await clock.advance(3000);

        assert.equal(supa.calls.playbackGetCalls, 0, 'Self-originated echo must not call getPlaybackState()');
        assert.equal(applyCalls, 0, 'Self-originated echo must not invoke persist.apply()');
        assert.equal(audio.srcAssignments, initialSrcAssignments, 'Self-originated echo must not reassign audio.src');

        // 2. Remote Realtime event (different clientId, newer updated_at, SAME track URL)
        const newerIso = new Date(clock.now() + 10000).toISOString();
        supa.emitRealtime('dtunes_playback_state', {
            new: {
                user_id: session.user.id,
                track_id: track1.id,
                playback_state: {
                    ...localSnap,
                    clientId: 'dtunes-android-other-device',
                    time: 31,
                    positionMs: 31000,
                    updated_at: newerIso,
                    updatedAt: newerIso
                },
                updated_at: newerIso
            }
        });
        await clock.advance(2500);

        assert.equal(supa.calls.playbackGetCalls, 0, 'Remote event with playback_state payload must not call getPlaybackState()');
        assert.equal(applyCalls, 1, 'Remote event with newer updated_at must invoke persist.apply()');
        assert.equal(audio.srcAssignments, initialSrcAssignments, 'persist.apply must not reassign audio.src when track ID and stream URL already match');

        // 3. Remote Realtime event for a DIFFERENT track reassigns audio.src cleanly
        const track2 = makeSong(2);
        const evenNewerIso = new Date(clock.now() + 20000).toISOString();
        supa.emitRealtime('dtunes_playback_state', {
            new: {
                user_id: session.user.id,
                track_id: track2.id,
                playback_state: {
                    ...localSnap,
                    clientId: 'dtunes-android-other-device',
                    track: track2,
                    idx: 1,
                    index: 1,
                    time: 12,
                    positionMs: 12000,
                    updated_at: evenNewerIso,
                    updatedAt: evenNewerIso
                },
                updated_at: evenNewerIso
            }
        });
        await clock.advance(2500);

        assert.equal(applyCalls, 2);
        assert.equal(state.currentTrack.id, track2.id);
        assert.equal(audio.srcAssignments, initialSrcAssignments + 1, 'Different remote track must load new audio.src');
        assert.equal(audio.src, track2.url);
    });

    await t.test('Req 5: captureLocalSnapshot() merges newer playbackPosition so stale remote updates do not override local playback', async () => {
        const clock = createFakeClock();
        const { persist, state, cloudLibrary, audio } = createPlaybackSandbox({ clock });

        const track1 = makeSong(1);
        state.queue = [track1];
        state.currentTrack = track1;
        state.idx = 0;
        state.playing = true;
        audio.currentTime = 10;

        // Initial structural save at t=0
        persist.save();
        const staleRemoteTime = new Date(clock.now() + 5000).toISOString();

        // Local playback advances to t=15s and saves position locally
        await clock.advance(15000);
        audio.currentTime = 25;
        persist.savePosition();

        const localSnap = cloudLibrary.captureLocalSnapshot().playbackState;
        assert.equal(localSnap.time, 25, 'captureLocalSnapshot must reflect merged playbackPosition time');
        assert.equal(localSnap.positionMs, 25000);

        const staleRemote = {
            ...localSnap,
            clientId: 'other-tab',
            time: 15,
            positionMs: 15000,
            updated_at: staleRemoteTime,
            updatedAt: staleRemoteTime
        };
        const chosen = cloudLibrary.choosePlaybackState(localSnap, staleRemote);
        assert.equal(chosen, localSnap, 'Local snapshot with newer playbackPosition must beat stale remote state');
    });

    await t.test('Benchmark: 60-second steady-state playback produces <= 1 Supabase HTTP write, 0 echoes, 0 audio.src resets', async () => {
        const clock = createFakeClock();
        const session = { user: { id: 'user-bench-1' }, access_token: 'tok' };
        let supaRef = null;
        supaRef = createMockSupabase({
            session,
            onRealtimeTrigger: (table, payload) => {
                // Simulate Supabase Realtime echoing every write back to the subscribed tab
                supaRef.emitRealtime(table, payload);
            }
        });

        const { sandbox, persist, state, cloudLibrary, audio } = createPlaybackSandbox({ clock, supabaseMock: supaRef.client, fetchMock: supaRef.fetchMock });
        await sandbox.dverse.getSession();
        cloudLibrary.session = session;
        cloudLibrary.connectRealtime(session.user.id);
        await clock.advance(2100);

        // Start playback of track 1 in a 50-track queue (initial structural save)
        state.queue = Array.from({ length: 50 }, (_, i) => makeSong(i + 1));
        state.currentTrack = state.queue[0];
        state.idx = 0;
        state.playing = true;
        audio.src = state.currentTrack.url;
        audio.currentTime = 0;

        // Perform initial structural save + let debounce flush so we measure steady-state 60s window
        persist.save();
        await clock.advance(5000);

        // Reset steady-state counters
        const startTrackUpserts = supaRef.calls.trackUpserts;
        const startPlaybackUpserts = supaRef.calls.playbackUpserts;
        const startPlaybackGets = supaRef.calls.playbackGetCalls;
        const startSrcAssignments = audio.srcAssignments;

        let echoApplyCalls = 0;
        const origApply = persist.apply;
        persist.apply = (...args) => {
            echoApplyCalls += 1;
            return origApply(...args);
        };

        // Simulate 60 seconds of steady-state playback (5-second ticks)
        for (let sec = 5; sec <= 60; sec += 5) {
            await clock.advance(5000);
            audio.currentTime = sec;
            persist.savePosition();
        }
        // Let any pending timers settle
        await clock.advance(5000);

        const steadyTrackUpserts = supaRef.calls.trackUpserts - startTrackUpserts;
        const steadyPlaybackUpserts = supaRef.calls.playbackUpserts - startPlaybackUpserts;
        const totalSteadyHttpWrites = steadyTrackUpserts + steadyPlaybackUpserts;
        const steadyPlaybackGets = supaRef.calls.playbackGetCalls - startPlaybackGets;
        const steadySrcResets = audio.srcAssignments - startSrcAssignments;

        assert.equal(steadyTrackUpserts, 0, 'Cached track must trigger 0 track upserts during steady-state playback');
        assert.ok(totalSteadyHttpWrites <= 1, `Expected <= 1 Supabase HTTP write/min, got ${totalSteadyHttpWrites}`);
        assert.equal(steadyPlaybackGets, 0, `Expected 0 getPlaybackState echo calls, got ${steadyPlaybackGets}`);
        assert.equal(echoApplyCalls, 0, `Expected 0 persist.apply echo calls, got ${echoApplyCalls}`);
        assert.equal(steadySrcResets, 0, `Expected 0 audio.src reassignments, got ${steadySrcResets}`);
    });
});
