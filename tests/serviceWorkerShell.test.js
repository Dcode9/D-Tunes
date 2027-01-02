const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadServiceWorker({
    cachedEntries = {},
    previousShells = [],
    clients = [],
    origin = 'https://app.example.com',
    fetchImpl = null,
    online = true
} = {}) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    const store = new Map(Object.entries(cachedEntries));
    const puts = [];
    const matchCalls = [];
    const deleted = [];
    const fetchCalls = [];
    const cache = {
        match: async (request, options) => {
            const key = typeof request === 'string' ? request : request.url;
            matchCalls.push({ key, options: options || null });
            if (store.has(key)) return store.get(key).clone();
            return null;
        },
        put: async (key, response) => {
            const keyStr = typeof key === 'string' ? key : key.url;
            puts.push(keyStr);
            store.set(keyStr, response.clone());
            return response;
        }
    };
    let fetchHandler = null;
    let activateHandler = null;
    let installHandler = null;
    let messageHandler = null;
    let skipWaitingCalls = 0;
    let claimCalls = 0;
    const self = {
        location: { origin },
        addEventListener: (type, handler) => {
            if (type === 'fetch') fetchHandler = handler;
            if (type === 'activate') activateHandler = handler;
            if (type === 'install') installHandler = handler;
            if (type === 'message') messageHandler = handler;
        },
        skipWaiting: async () => { skipWaitingCalls += 1; },
        clients: {
            claim: async () => { claimCalls += 1; },
            matchAll: async () => clients
        }
    };
    const context = vm.createContext({
        self,
        navigator: { onLine: online },
        caches: {
            open: async () => cache,
            keys: async () => ['dtunes-shell-v1.1.1', 'unrelated-cache'].filter(key =>
                key !== 'dtunes-shell-v1.1.1' || previousShells.length > 0),
            delete: async (key) => { deleted.push(key); return true; }
        },
        fetch: async (req) => {
            const url = typeof req === 'string' ? req : req.url;
            fetchCalls.push(url);
            if (fetchImpl) return fetchImpl(req);
            return new Response('fresh', { status: 200 });
        },
        Response,
        Request,
        URL,
        Promise,
        setTimeout,
        clearTimeout,
        console
    });
    vm.runInContext(source, context, { filename: 'sw.js' });

    const dispatch = async (url, { mode = null, destination = null, headers = undefined } = {}) => {
        const baseReq = new Request(url, headers ? { headers } : undefined);
        const request = (mode || destination)
            ? {
                url: baseReq.url,
                method: baseReq.method,
                mode: mode || baseReq.mode,
                destination: destination || baseReq.destination,
                headers: baseReq.headers
            }
            : baseReq;
        let result = null;
        fetchHandler({ request, respondWith: (promise) => { result = promise; } });
        return result;
    };

    const install = async () => {
        let waited = null;
        installHandler({ waitUntil: (promise) => { waited = promise; } });
        return waited;
    };

    const postMessage = async (data) => {
        let waited = null;
        messageHandler({ data, waitUntil: (promise) => { waited = promise; } });
        return waited;
    };

    const activate = async () => {
        let waited = null;
        activateHandler({ waitUntil: (promise) => { waited = promise; } });
        return waited;
    };

    return {
        dispatch,
        puts,
        matchCalls,
        fetchCalls,
        store,
        deleted,
        install,
        postMessage,
        activate,
        getSkipWaitingCalls: () => skipWaitingCalls,
        getClaimCalls: () => claimCalls
    };
}

test('Service worker: staleWhileRevalidate matches exact URL without ignoreSearch or unversionedUrl writes', async () => {
    const exactUrl = 'https://app.example.com/src/js/boot.js?v=1.5.6';
    const otherUrl = 'https://app.example.com/src/js/boot.js?v=1.5.7';
    const { dispatch, puts, matchCalls } = loadServiceWorker({
        cachedEntries: {
            [exactUrl]: new Response('cached-156', { status: 200 })
        },
        fetchImpl: async (req) => new Response(`fresh:${req.url}`, { status: 200 })
    });

    const cachedRes = await dispatch(exactUrl);
    assert.equal(await cachedRes.text(), 'cached-156', 'Exact URL cache hit must answer immediately');

    const missRes = await dispatch(otherUrl);
    assert.equal(await missRes.text(), `fresh:${otherUrl}`, 'Different query string must not hit another query entry');
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.ok(matchCalls.every((call) => !call.options || !call.options.ignoreSearch),
        'staleWhileRevalidate must never call cache.match with ignoreSearch: true');
    assert.ok(!puts.includes('https://app.example.com/src/js/boot.js'),
        'staleWhileRevalidate must never write unversioned URLs');
    assert.ok(puts.includes(otherUrl), 'Exact request URL must be cached');
});

test('Service worker: navigation routes cache under canonical per-route keys without overwriting /index.html', async () => {
    const { dispatch, puts, store } = loadServiceWorker({
        cachedEntries: {
            '/index.html': new Response('<html>HOME</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
        },
        fetchImpl: async (req) => {
            const pathname = new URL(req.url).pathname;
            return new Response(`<html>PAGE:${pathname}</html>`, {
                status: 200,
                headers: { 'Content-Type': 'text/html; charset=utf-8' }
            });
        }
    });

    const aboutRes = await dispatch('https://app.example.com/about', { mode: 'navigate' });
    const downloadRes = await dispatch('https://app.example.com/download', { mode: 'navigate' });
    const wrappedRes = await dispatch('https://app.example.com/wrapped', { mode: 'navigate' });
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.equal(await aboutRes.text(), '<html>PAGE:/about</html>');
    assert.equal(await downloadRes.text(), '<html>PAGE:/download</html>');
    assert.equal(await wrappedRes.text(), '<html>PAGE:/wrapped</html>');

    assert.ok(puts.includes('/about/index.html'), '/about must cache under /about/index.html');
    assert.ok(puts.includes('/downloads/index.html'), '/download must cache under /downloads/index.html');
    assert.ok(puts.includes('/wrapped/index.html'), '/wrapped must cache under /wrapped/index.html');
    assert.ok(!puts.includes('/index.html'), 'Sub-route navigations must never overwrite /index.html');
    assert.equal(await store.get('/index.html').text(), '<html>HOME</html>', '/index.html cache entry must remain intact');
});

test('Service worker: navigation skips /auth and /api/* and rejects non-HTML or no-store responses', async () => {
    const { dispatch, puts } = loadServiceWorker({
        fetchImpl: async (req) => {
            const pathname = new URL(req.url).pathname;
            if (pathname === '/about') {
                return new Response('{"error":"not html"}', {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }
            if (pathname === '/wrapped') {
                return new Response('<html>private</html>', {
                    status: 200,
                    headers: { 'Content-Type': 'text/html', 'Cache-Control': 'private, no-store' }
                });
            }
            return new Response('<html>ok</html>', {
                status: 200,
                headers: { 'Content-Type': 'text/html' }
            });
        }
    });

    assert.equal(await dispatch('https://app.example.com/auth', { mode: 'navigate' }), null,
        '/auth navigation must bypass service worker');
    assert.equal(await dispatch('https://app.example.com/api/health', { mode: 'navigate' }), null,
        '/api/* navigation must bypass service worker');

    await dispatch('https://app.example.com/about', { mode: 'navigate' });
    await dispatch('https://app.example.com/wrapped', { mode: 'navigate' });
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.deepEqual(puts, [], 'Non-HTML and private/no-store navigation responses must not be cached');
});

test('Service worker: same-origin /api/*, /auth, no-store/private responses, and audio streams bypass cache', async () => {
    const { dispatch, puts } = loadServiceWorker({
        fetchImpl: async (req) => {
            if (req.url.includes('no-store')) {
                return new Response('secret', { status: 200, headers: { 'Cache-Control': 'no-store' } });
            }
            if (req.url.includes('private-asset')) {
                return new Response('user-only', { status: 200, headers: { 'Cache-Control': 'private, max-age=60' } });
            }
            return new Response('ok', { status: 200 });
        }
    });

    assert.equal(await dispatch('https://app.example.com/api/catalog/search?q=arijit'), null,
        'Same-origin /api/* query 1 must bypass SW');
    assert.equal(await dispatch('https://app.example.com/api/catalog/search?q=rahman'), null,
        'Same-origin /api/* query 2 must bypass SW');
    assert.equal(await dispatch('https://app.example.com/auth?code=123'), null,
        'Same-origin /auth must bypass SW');
    assert.equal(await dispatch('https://app.example.com/stream/track.m4a'), null,
        'Audio file extensions must bypass SW');
    assert.equal(await dispatch('https://app.example.com/media/stream', { destination: 'audio' }), null,
        'Audio destination requests must bypass SW');
    assert.equal(await dispatch('https://app.example.com/media/chunk', { headers: { Range: 'bytes=0-1023' } }), null,
        'Range requests must bypass SW');

    await dispatch('https://app.example.com/assets/no-store.json');
    await dispatch('https://app.example.com/assets/private-asset.json');
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.deepEqual(puts, [], 'no-store and private responses must never be written to SW cache');
});

test('Service worker: same-origin vercel.app preview caches static assets while external API host is skipped', async () => {
    const previewOrigin = 'https://d-tunes-git-preview.vercel.app';
    const { dispatch, puts } = loadServiceWorker({
        origin: previewOrigin,
        fetchImpl: async () => new Response('bundle-code', { status: 200 })
    });

    const assetUrl = `${previewOrigin}/dist/app.1234abcd.min.js`;
    const assetRes = await dispatch(assetUrl);
    assert.ok(assetRes, 'Same-origin vercel.app preview static asset must be handled by SW');
    assert.equal(await assetRes.text(), 'bundle-code');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(puts.includes(assetUrl), 'Same-origin vercel.app preview static asset must be cached');

    const externalApiRes = await dispatch('https://jiosaavn-api-taupe-phi.vercel.app/api/search/songs?query=test');
    assert.equal(externalApiRes, null, 'External jiosaavn-api-taupe-phi.vercel.app must be skipped by SW');
});

test('Service worker: install waits for explicit SKIP_WAITING message instead of forcing skipWaiting', async () => {
    const { install, postMessage, getSkipWaitingCalls } = loadServiceWorker();

    await install();
    assert.equal(getSkipWaitingCalls(), 0, 'install must not call skipWaiting automatically');

    await postMessage({ type: 'UNRELATED' });
    assert.equal(getSkipWaitingCalls(), 0, 'Unrelated messages must not call skipWaiting');

    await postMessage({ type: 'SKIP_WAITING' });
    assert.equal(getSkipWaitingCalls(), 1, 'SKIP_WAITING message must trigger skipWaiting');
});

test('Service worker: activate purges previous shell caches and claims clients without forcing client.navigate', async () => {
    const navigations = [];
    const client = {
        url: 'https://app.example.com/',
        navigate: async (url) => { navigations.push(url); return null; }
    };
    const { activate, deleted, getClaimCalls } = loadServiceWorker({
        previousShells: ['dtunes-shell-v1.1.1'],
        clients: [client]
    });

    await activate();

    assert.equal(getClaimCalls(), 1, 'activate must call clients.claim()');
    assert.deepEqual(navigations, [],
        'activate must not force client.navigate; client controllerchange coordinates reloads');
    assert.ok(deleted.includes('dtunes-shell-v1.1.1'), 'Previous shell cache must be removed');
});

function createFakeClock() {
    let now = 0;
    let nextId = 1;
    const timers = new Map();

    const fakeSetTimeout = (fn, delay = 0) => {
        const id = nextId++;
        timers.set(id, { id, fn, delay: Math.max(0, Number(delay) || 0), runAt: now + Math.max(0, Number(delay) || 0) });
        return id;
    };

    const fakeClearTimeout = (id) => {
        timers.delete(id);
    };

    const advance = async (ms) => {
        const target = now + ms;
        while (true) {
            let nextTimer = null;
            for (const t of timers.values()) {
                if (t.runAt <= target && (!nextTimer || t.runAt < nextTimer.runAt || (t.runAt === nextTimer.runAt && t.id < nextTimer.id))) {
                    nextTimer = t;
                }
            }
            if (!nextTimer) break;
            now = nextTimer.runAt;
            timers.delete(nextTimer.id);
            nextTimer.fn();
            await Promise.resolve();
        }
        now = target;
    };

    return {
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        advance,
        getPendingDelays: () => Array.from(timers.values()).map((t) => t.delay),
        getPendingCount: () => timers.size
    };
}

function createClientSwHarness({
    controller = {},
    playing = false,
    loading = false,
    audioPaused = true,
    audioEnded = false,
    player = undefined
} = {}) {
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'main.js'), 'utf8');
    const startIdx = mainSrc.indexOf("if ('serviceWorker' in navigator)");
    assert.ok(startIdx !== -1, 'main.js must contain service worker registration block');
    let depth = 0;
    let endIdx = -1;
    for (let i = mainSrc.indexOf('{', startIdx); i < mainSrc.length; i++) {
        if (mainSrc[i] === '{') depth++;
        else if (mainSrc[i] === '}') {
            depth--;
            if (depth === 0) {
                endIdx = i + 1;
                break;
            }
        }
    }
    assert.ok(endIdx > startIdx, 'Could not extract serviceWorker block from main.js');
    const swBlock = mainSrc.slice(startIdx, endIdx);

    const clock = createFakeClock();
    const swListeners = {};
    const regListeners = {};
    const audioListeners = {};
    let reloadCount = 0;
    let promptOpts = null;
    let promptShownCount = 0;
    let promptHiddenCount = 0;

    const audioEl = {
        paused: audioPaused,
        ended: audioEnded,
        addEventListener: (evt, fn) => {
            audioListeners[evt] = audioListeners[evt] || [];
            audioListeners[evt].push(fn);
        },
        emit: (evt) => {
            (audioListeners[evt] || []).forEach((fn) => fn());
        }
    };

    const registration = {
        waiting: null,
        installing: null,
        addEventListener: (evt, fn) => {
            regListeners[evt] = regListeners[evt] || [];
            regListeners[evt].push(fn);
        },
        emit: (evt) => {
            (regListeners[evt] || []).forEach((fn) => fn());
        }
    };

    const navigatorObj = {
        serviceWorker: {
            controller,
            register: async () => registration,
            addEventListener: (evt, fn) => {
                swListeners[evt] = swListeners[evt] || [];
                swListeners[evt].push(fn);
            },
            emit: (evt) => {
                (swListeners[evt] || []).forEach((fn) => fn());
            }
        }
    };

    const stateObj = { playing, loading };
    const uiObj = {
        showUpdatePrompt: (opts) => {
            promptShownCount += 1;
            promptOpts = opts;
        },
        hideUpdatePrompt: () => { promptHiddenCount += 1; }
    };
    const windowObj = {
        location: { pathname: '/', reload: () => { reloadCount += 1; } },
        addEventListener: () => {},
        ui: uiObj,
        player
    };
    const documentObj = {
        readyState: 'complete',
        getElementById: (id) => (id === 'audio-el' ? audioEl : null)
    };

    const context = vm.createContext({
        navigator: navigatorObj,
        window: windowObj,
        document: documentObj,
        state: stateObj,
        ui: uiObj,
        player,
        console,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        Promise
    });

    const createWorker = (initialState = 'installing') => {
        const listeners = {};
        const messages = [];
        return {
            state: initialState,
            messages,
            postMessage: (msg) => { messages.push(msg); },
            addEventListener: (evt, fn) => {
                listeners[evt] = listeners[evt] || [];
                listeners[evt].push(fn);
            },
            setState: function (next) {
                this.state = next;
                (listeners.statechange || []).forEach((fn) => fn());
            }
        };
    };

    const run = async () => {
        vm.runInContext(swBlock, context, { filename: 'main-sw-block.js' });
        await Promise.resolve();
        await Promise.resolve();
    };

    return {
        run,
        clock,
        registration,
        navigatorObj,
        audioEl,
        stateObj,
        createWorker,
        getReloadCount: () => reloadCount,
        getPromptOpts: () => promptOpts,
        getPromptShownCount: () => promptShownCount,
        getPromptHiddenCount: () => promptHiddenCount
    };
}

function createPlayerSwIntegrationHarness({
    queue = [],
    idx = 0,
    playImpl = null,
    autoplayImpl = null,
    getSongImpl = null
} = {}) {
    const playerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'player.js'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'main.js'), 'utf8');
    const startIdx = mainSrc.indexOf("if ('serviceWorker' in navigator)");
    let depth = 0;
    let endIdx = -1;
    for (let i = mainSrc.indexOf('{', startIdx); i < mainSrc.length; i++) {
        if (mainSrc[i] === '{') depth++;
        else if (mainSrc[i] === '}') {
            depth--;
            if (depth === 0) {
                endIdx = i + 1;
                break;
            }
        }
    }
    const swBlock = mainSrc.slice(startIdx, endIdx);

    const clock = createFakeClock();
    const audioListeners = {};
    const swListeners = {};
    const regListeners = {};
    let reloadCount = 0;
    let promptOpts = null;
    let promptHiddenCount = 0;

    const audioEl = {
        paused: false,
        ended: false,
        src: '',
        currentTime: 0,
        duration: 180,
        volume: 1,
        loop: false,
        crossOrigin: 'anonymous',
        error: null,
        setAttribute: () => {},
        removeAttribute: () => { audioEl.crossOrigin = ''; },
        addEventListener: (evt, fn) => {
            audioListeners[evt] = audioListeners[evt] || [];
            audioListeners[evt].push(fn);
        },
        emit: (evt) => {
            (audioListeners[evt] || []).forEach((fn) => fn());
        },
        load: () => {
            audioEl.paused = true;
            audioEl.ended = false;
            audioEl.emit('pause');
            audioEl.emit('loadstart');
        },
        pause: () => {
            audioEl.paused = true;
            audioEl.emit('pause');
        },
        play: async () => {
            if (playImpl) {
                return playImpl(audioEl);
            }
            audioEl.paused = false;
            audioEl.ended = false;
            audioEl.emit('play');
            audioEl.emit('playing');
        }
    };

    const stateObj = {
        queue: [...queue],
        userQueue: [],
        idx,
        currentTrack: queue[idx] || null,
        playing: true,
        loading: false,
        loaded: true,
        repeat: 0,
        shuffle: false,
        shuffledOrder: [],
        shufflePointer: 0,
        userPaused: false,
        playHistory: [],
        nextTrackPreloadId: null,
        upNextTriggered: false,
        _audioRetryCount: 0
    };

    const uiObj = {
        updateMetadata: () => {},
        setPlayerLoading: () => {},
        updatePlayBtn: () => {},
        renderQueue: () => {},
        enableControls: () => {},
        showToast: () => {},
        renderHistory: () => {},
        showUpdatePrompt: (opts) => { promptOpts = opts; },
        hideUpdatePrompt: () => { promptHiddenCount += 1; }
    };

    const registration = {
        waiting: null,
        installing: null,
        addEventListener: (evt, fn) => {
            regListeners[evt] = regListeners[evt] || [];
            regListeners[evt].push(fn);
        },
        emit: (evt) => {
            (regListeners[evt] || []).forEach((fn) => fn());
        }
    };

    const navigatorObj = {
        userAgent: 'Mozilla/5.0',
        platform: 'Linux x86_64',
        maxTouchPoints: 0,
        onLine: true,
        serviceWorker: {
            controller: { state: 'activated' },
            register: async () => registration,
            addEventListener: (evt, fn) => {
                swListeners[evt] = swListeners[evt] || [];
                swListeners[evt].push(fn);
            },
            emit: (evt) => {
                (swListeners[evt] || []).forEach((fn) => fn());
            }
        }
    };

    const classListStub = { add: () => {}, remove: () => {}, toggle: () => {} };
    const documentObj = {
        readyState: 'complete',
        visibilityState: 'visible',
        hidden: false,
        body: { classList: classListStub },
        getElementById: (id) => (id === 'audio-el' ? audioEl : null),
        addEventListener: () => {}
    };

    const windowObj = {
        location: { pathname: '/', reload: () => { reloadCount += 1; } },
        addEventListener: () => {},
        ui: uiObj
    };

    const context = vm.createContext({
        window: windowObj,
        document: documentObj,
        navigator: navigatorObj,
        Audio: function FakeAudio() {
            return { setAttribute: () => {}, load: () => {} };
        },
        state: stateObj,
        ui: uiObj,
        persist: { save: () => {} },
        cloudLibrary: { flushPlaybackState: () => {}, recordPlay: () => {} },
        recommendationEvents: {
            maybeRecordSkip: () => {},
            record: () => {},
            startTrack: () => {}
        },
        lyricsManager: { fetchForTrack: () => {}, syncTime: () => {} },
        jiosaavnAPI: {
            getSong: async (id) => (getSongImpl ? getSongImpl(id) : null),
            isStreamingUrl: (url) => Boolean(url)
        },
        homeView: {
            autoplayNextIntelligentTracks: async () => (autoplayImpl ? autoplayImpl() : false)
        },
        switchToNextApi: () => false,
        resetSeekbarAndTimes: () => {},
        addToHistory: () => {},
        syncEqGains: () => {},
        audioContext: null,
        isAudioContextInitialized: true,
        setupAudioContext: () => {},
        console,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        Promise
    });

    vm.runInContext(playerSrc, context, { filename: 'player.js' });
    vm.runInContext(swBlock, context, { filename: 'main-sw-block.js' });

    const createWorker = (initialState = 'installing') => {
        const listeners = {};
        const messages = [];
        return {
            state: initialState,
            messages,
            postMessage: (msg) => { messages.push(msg); },
            addEventListener: (evt, fn) => {
                listeners[evt] = listeners[evt] || [];
                listeners[evt].push(fn);
            },
            setState: function (next) {
                this.state = next;
                (listeners.statechange || []).forEach((fn) => fn());
            }
        };
    };

    return {
        clock,
        audioEl,
        stateObj,
        registration,
        navigatorObj,
        player: context.window.player,
        createWorker,
        getReloadCount: () => reloadCount,
        getPromptOpts: () => promptOpts,
        getPromptHiddenCount: () => promptHiddenCount
    };
}

test('Client SW coordinator: desktop.js no longer registers a duplicate service worker', () => {
    const desktopSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'desktop.js'), 'utf8');
    assert.ok(!desktopSrc.includes('serviceWorker.register'),
        'desktop.js must not contain duplicate serviceWorker.register() calls');
});

test('Client SW coordinator: first install never posts SKIP_WAITING or reloads on controllerchange', async () => {
    const h = createClientSwHarness({ controller: null, playing: false, audioPaused: true });
    await h.run();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    worker.setState('installed');

    h.navigatorObj.serviceWorker.controller = worker;
    h.navigatorObj.serviceWorker.emit('controllerchange');

    assert.deepEqual(worker.messages, [], 'First install must not post SKIP_WAITING');
    assert.equal(h.getReloadCount(), 0, 'First install controllerchange must not reload the page');
});

test('Client SW coordinator: idle playback activates waiting worker immediately and reloads once on controllerchange', async () => {
    const h = createClientSwHarness({ controller: { state: 'activated' }, playing: false, audioPaused: true });
    const waitingWorker = h.createWorker('installed');
    h.registration.waiting = waitingWorker;

    await h.run();

    assert.deepEqual(waitingWorker.messages, [{ type: 'SKIP_WAITING' }],
        'Idle playback must immediately post SKIP_WAITING');

    h.navigatorObj.serviceWorker.emit('controllerchange');
    h.navigatorObj.serviceWorker.emit('controllerchange');
    assert.equal(h.getReloadCount(), 1, 'controllerchange must reload at most once');
});

test('Client SW coordinator: active playback defers SKIP_WAITING, prompts user, and activates immediately on reload confirm', async () => {
    const h = createClientSwHarness({ controller: { state: 'activated' }, playing: true, audioPaused: false });
    await h.run();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    h.registration.waiting = worker;
    worker.setState('installed');

    assert.deepEqual(worker.messages, [], 'Active playback must not immediately post SKIP_WAITING');
    assert.ok(h.getPromptOpts() && typeof h.getPromptOpts().onReload === 'function',
        'Active playback must show a dismissible reload prompt');

    h.getPromptOpts().onReload();
    assert.deepEqual(worker.messages, [{ type: 'SKIP_WAITING' }],
        'Confirming reload must post SKIP_WAITING immediately');

    h.navigatorObj.serviceWorker.emit('controllerchange');
    assert.equal(h.getReloadCount(), 1, 'controllerchange after Reload click must reload once');
});

test('Client SW coordinator: genuine user pause activates waiting worker only after debounce window and cancels on resume', async () => {
    const h = createClientSwHarness({ controller: { state: 'activated' }, playing: true, audioPaused: false });
    await h.run();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    h.registration.waiting = worker;
    worker.setState('installed');

    // First pause: user resumes before debounce window expires
    h.stateObj.playing = false;
    h.audioEl.paused = true;
    h.audioEl.emit('pause');

    const scheduledDelays = h.clock.getPendingDelays();
    assert.equal(scheduledDelays.length, 1, 'Pause must schedule a single debounced idle timer');
    assert.ok(scheduledDelays[0] >= 1500 && scheduledDelays[0] <= 2000,
        `Idle debounce delay must be between 1500ms and 2000ms (got ${scheduledDelays[0]}ms)`);

    await h.clock.advance(1000);
    assert.deepEqual(worker.messages, [], 'Must not activate before debounce window elapses');

    // User resumes playback before timer fires
    h.stateObj.playing = true;
    h.audioEl.paused = false;
    h.audioEl.emit('play');
    assert.equal(h.clock.getPendingCount(), 0, 'play event must cancel pending idle timer');

    await h.clock.advance(2500);
    assert.deepEqual(worker.messages, [], 'Cancelled timer must not post SKIP_WAITING');

    // Second pause: user stays paused past debounce window
    h.stateObj.playing = false;
    h.audioEl.paused = true;
    h.audioEl.emit('pause');

    await h.clock.advance(1000);
    assert.deepEqual(worker.messages, [], 'Still waiting inside debounce window');

    await h.clock.advance(1000);
    assert.deepEqual(worker.messages, [{ type: 'SKIP_WAITING' }],
        'Genuine user pause must post SKIP_WAITING once after debounce window');
    assert.ok(h.getPromptHiddenCount() >= 1, 'Update prompt must be hidden when activating on idle');
});

test('Client SW coordinator: fallback isPlaybackActive respects state.loading when player is absent', async () => {
    const h = createClientSwHarness({
        controller: { state: 'activated' },
        playing: false,
        loading: true,
        audioPaused: true,
        player: undefined
    });
    const waitingWorker = h.createWorker('installed');
    h.registration.waiting = waitingWorker;

    await h.run();

    assert.deepEqual(waitingWorker.messages, [], 'Fallback must treat state.loading=true as active playback');
    h.audioEl.emit('pause');
    await h.clock.advance(2500);
    assert.deepEqual(waitingWorker.messages, [], 'Must not activate while state.loading remains true');
});

test('Client SW coordinator: dismissing the update prompt disarms automatic activation on subsequent pauses and ended events', async () => {
    const h = createClientSwHarness({ controller: { state: 'activated' }, playing: true, audioPaused: false });
    await h.run();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    h.registration.waiting = worker;
    worker.setState('installed');

    assert.ok(h.getPromptOpts() && typeof h.getPromptOpts().onDismiss === 'function',
        'Update prompt must wire an onDismiss handler');

    // Start a pause debounce timer, then dismiss before it fires
    h.stateObj.playing = false;
    h.audioEl.paused = true;
    h.audioEl.emit('pause');
    assert.equal(h.clock.getPendingCount(), 1, 'Idle timer should be armed before dismiss');

    h.getPromptOpts().onDismiss();
    assert.equal(h.clock.getPendingCount(), 0, 'Dismissing must cancel any pending idle timer');

    await h.clock.advance(3000);
    assert.deepEqual(worker.messages, [], 'Dismissed update must not activate after debounce window');

    // Subsequent pause and ended events must also stay disarmed
    h.audioEl.emit('pause');
    h.audioEl.emit('ended');
    await h.clock.advance(3000);
    assert.deepEqual(worker.messages, [], 'Later pause/ended events must never post SKIP_WAITING after dismiss');
});

test('Player + SW integration: queued track handoff never posts SKIP_WAITING or reloads', async () => {
    let resolveNextPlay;
    const h = createPlayerSwIntegrationHarness({
        queue: [
            { id: 't1', name: 'Track 1', artist: 'Artist A', url: 'https://cdn.example.com/t1.m4a' },
            { id: 't2', name: 'Track 2', artist: 'Artist B', url: 'https://cdn.example.com/t2.m4a' }
        ],
        idx: 0,
        playImpl: (audioEl) => new Promise((resolve) => {
            resolveNextPlay = () => {
                audioEl.paused = false;
                audioEl.ended = false;
                audioEl.emit('play');
                audioEl.emit('playing');
                resolve();
            };
        })
    });
    await Promise.resolve();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    h.registration.waiting = worker;
    worker.setState('installed');

    assert.deepEqual(worker.messages, [], 'Must defer while Track 1 is playing');

    // Track 1 ends: browser emits pause then ended, main.js calls triggerUpNextHandoff()
    h.audioEl.paused = true;
    h.audioEl.ended = true;
    h.audioEl.emit('pause');
    h.audioEl.emit('ended');
    h.player.triggerUpNextHandoff();

    // Advance beyond debounce window while Track 2 audio.play() is still pending
    await h.clock.advance(2500);
    assert.equal(h.player.isPlaybackActive(), true, 'player.isPlaybackActive() must stay true during playDirect');
    assert.equal(h.stateObj.loading, true, 'pause during playDirect must preserve state.loading');
    assert.deepEqual(worker.messages, [], 'Queued track handoff must never post SKIP_WAITING');
    assert.equal(h.getReloadCount(), 0, 'Queued track handoff must never reload');

    // Track 2 resolves and starts playing
    resolveNextPlay();
    await Promise.resolve();
    await h.clock.advance(2500);
    assert.deepEqual(worker.messages, [], 'Continued playback after handoff must not post SKIP_WAITING');
});

test('Player + SW integration: queue-end autoplay fetch never posts SKIP_WAITING or reloads', async () => {
    let resolveAutoplay;
    const h = createPlayerSwIntegrationHarness({
        queue: [
            { id: 't1', name: 'Track 1', artist: 'Artist A', url: 'https://cdn.example.com/t1.m4a' }
        ],
        idx: 0,
        autoplayImpl: () => new Promise((resolve) => {
            resolveAutoplay = (ok) => {
                if (ok) {
                    h.stateObj.queue.push({ id: 't2', name: 'Autoplay Track', artist: 'Artist B', url: 'https://cdn.example.com/t2.m4a' });
                }
                resolve(ok);
            };
        })
    });
    await Promise.resolve();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    h.registration.waiting = worker;
    worker.setState('installed');

    // Last track in queue ends and triggers queue-end autoplay
    h.audioEl.paused = true;
    h.audioEl.ended = true;
    h.audioEl.emit('pause');
    h.audioEl.emit('ended');
    h.player.triggerUpNextHandoff();

    // Even if autoplay API takes longer than the 1800ms debounce window
    await h.clock.advance(3000);
    assert.equal(h.player.isPlaybackActive(), true, 'isAutoplayInFlight must keep player.isPlaybackActive() true');
    assert.deepEqual(worker.messages, [], 'Queue-end autoplay fetch must never post SKIP_WAITING');

    // Autoplay resolves with a new track and plays it
    resolveAutoplay(true);
    await Promise.resolve();
    await Promise.resolve();
    await h.clock.advance(2500);
    assert.deepEqual(worker.messages, [], 'Playing fetched autoplay track must not post SKIP_WAITING');
});

test('Player + SW integration: recoverFromAudioError backoff and audio.load() never post SKIP_WAITING', async () => {
    const h = createPlayerSwIntegrationHarness({
        queue: [
            { id: 't1', name: 'Track 1', artist: 'Artist A', url: 'https://cdn.example.com/t1.m4a' }
        ],
        idx: 0
    });
    await Promise.resolve();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    h.registration.waiting = worker;
    worker.setState('installed');

    // Simulate stream error while playing
    h.audioEl.error = { code: 2 };
    h.audioEl.paused = true;
    h.audioEl.emit('pause');
    h.audioEl.emit('error');

    // During 400ms retry backoff, state.loading and isAudioRecoveryPending stay true
    assert.equal(h.player.isPlaybackActive(), true, 'Audio recovery must report playback active');
    assert.equal(h.stateObj.loading, true, 'Audio recovery must set state.loading = true');

    // Emit another pause mid-recovery (e.g. from audio.load()) and verify state.loading is preserved
    h.audioEl.emit('pause');
    assert.equal(h.stateObj.loading, true, 'pause handler must preserve state.loading during audio recovery');

    // Advance through the 400ms backoff + audio.load() + audio.play() + past debounce window
    await h.clock.advance(2500);
    assert.deepEqual(worker.messages, [], 'Audio error recovery must never post SKIP_WAITING');
    assert.equal(h.getReloadCount(), 0, 'Audio error recovery must never reload the page');
});

test('Service worker: SHELL precaches query-versioned boot.js and mezzotint-grain.png referenced by index.html and styles.css', () => {
    const swSource = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(__dirname, '..', 'src', 'css', 'styles.css'), 'utf8');
    const wrappedCss = fs.readFileSync(path.join(__dirname, '..', 'src', 'css', 'wrapped.css'), 'utf8');

    const shellMatch = swSource.match(/const SHELL = \[([\s\S]*?)\];/);
    assert.ok(shellMatch, 'sw.js must define SHELL array');
    const shellEntries = Array.from(shellMatch[1].matchAll(/'([^']+)'/g), (m) => m[1]);

    // Extract query-versioned boot.js and mezzotint-grain.png from index.html & styles.css
    const bootMatch = indexHtml.match(/src="(?:\.\/)?(src\/js\/boot\.js\?v=[^"]+)"/);
    assert.ok(bootMatch, 'index.html must reference query-versioned boot.js');
    const expectedBoot = `/${bootMatch[1].replace(/^\/+/, '')}`;
    assert.ok(shellEntries.includes(expectedBoot), `sw.js SHELL must precache ${expectedBoot}`);

    const htmlGrainMatches = Array.from(indexHtml.matchAll(/(\/assets\/mezzotint-grain\.png\?v=[^"'\s)]+)/g), (m) => m[1]);
    assert.ok(htmlGrainMatches.length > 0, 'index.html must reference query-versioned mezzotint-grain.png');
    for (const grainUrl of htmlGrainMatches) {
        assert.ok(shellEntries.includes(grainUrl), `sw.js SHELL must precache ${grainUrl}`);
    }

    const cssGrainMatches = Array.from(stylesCss.matchAll(/(\/assets\/mezzotint-grain\.png\?v=[^"'\s)]+)/g), (m) => m[1]);
    assert.ok(cssGrainMatches.length > 0, 'styles.css must reference query-versioned mezzotint-grain.png');
    for (const grainUrl of cssGrainMatches) {
        assert.ok(shellEntries.includes(grainUrl), `sw.js SHELL must precache ${grainUrl}`);
    }

    if (wrappedCss.includes('/assets/mezzotint-grain.png')) {
        assert.ok(shellEntries.includes('/assets/mezzotint-grain.png'), 'sw.js SHELL must keep bare /assets/mezzotint-grain.png for wrapped.css');
    }
    assert.ok(shellEntries.includes('/assets/apple-touch-icon.png'), 'sw.js SHELL must precache /assets/apple-touch-icon.png');
});

test('Service worker: first offline cold boot serves query-versioned boot.js, grain textures, and apple-touch-icon.png without 504', async () => {
    const origin = 'https://app.example.com';
    const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    const store = new Map();
    let isOffline = false;
    let installHandler = null;
    let fetchHandler = null;

    const resolveKey = (reqOrStr) => {
        const raw = typeof reqOrStr === 'string' ? reqOrStr : reqOrStr.url;
        return new URL(raw, origin).href;
    };
    const cache = {
        match: async (req) => {
            const key = resolveKey(req);
            return store.has(key) ? store.get(key).clone() : null;
        },
        put: async (req, res) => {
            store.set(resolveKey(req), res.clone());
            return res;
        }
    };
    class BrowserRequest extends Request {
        constructor(input, init) {
            super(typeof input === 'string' ? new URL(input, origin).href : input, init);
        }
    }
    const self = {
        location: { origin },
        addEventListener: (type, handler) => {
            if (type === 'install') installHandler = handler;
            if (type === 'fetch') fetchHandler = handler;
        },
        skipWaiting: async () => {},
        clients: { claim: async () => {}, matchAll: async () => [] }
    };
    const ctx = vm.createContext({
        self,
        navigator: { onLine: true },
        caches: { open: async () => cache, keys: async () => [], delete: async () => true },
        fetch: async (req) => {
            if (isOffline) throw new Error('offline');
            const url = typeof req === 'string' ? req : req.url;
            return new Response(`body:${url}`, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
        },
        Response,
        Request: BrowserRequest,
        URL,
        Promise,
        setTimeout,
        clearTimeout,
        console
    });
    vm.runInContext(source, ctx, { filename: 'sw.js' });

    let installPromise = null;
    installHandler({ waitUntil: (p) => { installPromise = p; } });
    await installPromise;

    isOffline = true;

    const requiredAssets = [
        '/src/js/boot.js?v=1.5.6',
        '/assets/mezzotint-grain.png?v=1.5.2',
        '/assets/mezzotint-grain.png?v=1.8.1',
        '/assets/mezzotint-grain.png',
        '/assets/apple-touch-icon.png'
    ];

    for (const assetPath of requiredAssets) {
        let resPromise = null;
        fetchHandler({
            request: new BrowserRequest(`${origin}${assetPath}`),
            respondWith: (p) => { resPromise = p; }
        });
        const res = await resPromise;
        assert.ok(res, `${assetPath} must be handled by SW`);
        assert.equal(res.status, 200, `${assetPath} must return 200 offline (not 504)`);
    }
});
