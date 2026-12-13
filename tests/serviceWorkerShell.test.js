const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadServiceWorker({ cachedResponse = null, previousShells = [], clients = [] } = {}) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    const puts = [];
    const deleted = [];
    const cache = {
        match: async (request, options) => {
            if (options && options.ignoreSearch) return cachedResponse;
            return null;
        },
        put: async (key, response) => {
            puts.push(typeof key === 'string' ? key : key.url);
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
        location: { origin: 'https://app.example.com' },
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
        caches: {
            open: async () => cache,
            keys: async () => ['dtunes-shell-v1.1.1', 'unrelated-cache'].filter(key =>
                key !== 'dtunes-shell-v1.1.1' || previousShells.length > 0),
            delete: async (key) => { deleted.push(key); return true; }
        },
        fetch: async () => new Response('fresh', { status: 200 }),
        Response,
        Request,
        URL,
        Promise,
        setTimeout,
        clearTimeout,
        console
    });
    vm.runInContext(source, context, { filename: 'sw.js' });

    const dispatch = async (url) => {
        const request = new Request(url);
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
        deleted,
        install,
        postMessage,
        activate,
        getSkipWaitingCalls: () => skipWaitingCalls,
        getClaimCalls: () => claimCalls
    };
}

test('Service worker: cached shell still answers while a fresh version is written', async () => {
    const stale = new Response('stale', { status: 200 });
    const { dispatch } = loadServiceWorker({ cachedResponse: stale });
    const response = await dispatch('https://app.example.com/src/js/ai-hub.js?v=1.3.7');
    assert.equal(await response.text(), 'stale', 'Cached shell must render immediately');
});

test('Service worker: versioned requests also refresh the unversioned shell key', async () => {
    const stale = new Response('stale', { status: 200 });
    const { dispatch, puts } = loadServiceWorker({ cachedResponse: stale });
    const url = 'https://app.example.com/src/js/ai-hub.js?v=1.3.7';
    await dispatch(url);
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.ok(puts.includes(url), 'Versioned request must be cached');
    assert.ok(puts.includes('https://app.example.com/src/js/ai-hub.js'),
        'The precached unversioned key must be refreshed so deploys are not shadowed');
});

test('Service worker: install precaches without forcing skipWaiting', async () => {
    const { install, puts, getSkipWaitingCalls } = loadServiceWorker();

    await install();

    assert.ok(puts.length > 0, 'Install must precache shell assets');
    assert.equal(getSkipWaitingCalls(), 0,
        'Install must leave the new worker waiting instead of calling skipWaiting immediately');
});

test('Service worker: SKIP_WAITING message triggers skipWaiting while other messages are ignored', async () => {
    const { postMessage, getSkipWaitingCalls } = loadServiceWorker();

    await postMessage(null);
    await postMessage({ type: 'PING' });
    assert.equal(getSkipWaitingCalls(), 0, 'Unrelated messages must not call skipWaiting');

    await postMessage({ type: 'SKIP_WAITING' });
    assert.equal(getSkipWaitingCalls(), 1, 'SKIP_WAITING message must call self.skipWaiting()');
});

test('Service worker: replacing a shell deletes old cache and claims clients without forcing navigation', async () => {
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

    assert.deepEqual(navigations, [],
        'Activate must not call client.navigate() and interrupt active playback');
    assert.ok(deleted.includes('dtunes-shell-v1.1.1'), 'Previous shell cache must be removed');
    assert.equal(getClaimCalls(), 1, 'Activate must still claim clients');
});

test('Service worker: a first install does not reload open tabs', async () => {
    const navigations = [];
    const client = {
        url: 'https://app.example.com/',
        navigate: async (url) => { navigations.push(url); return null; }
    };
    const { activate } = loadServiceWorker({ previousShells: [], clients: [client] });

    await activate();

    assert.deepEqual(navigations, [], 'First install must not force a reload');
});

function createClientSwHarness({ controller = {}, playing = false, audioPaused = true, audioEnded = false } = {}) {
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'main.js'), 'utf8');
    const startIdx = mainSrc.indexOf("if ('serviceWorker' in navigator)");
    assert.ok(startIdx !== -1, 'main.js must contain service worker registration block');
    // Extract the balanced if ('serviceWorker' in navigator) { ... } block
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

    const swListeners = {};
    const regListeners = {};
    const audioListeners = {};
    let reloadCount = 0;
    let promptOpts = null;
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

    const stateObj = { playing };
    const uiObj = {
        showUpdatePrompt: (opts) => { promptOpts = opts; },
        hideUpdatePrompt: () => { promptHiddenCount += 1; }
    };
    const windowObj = {
        location: { pathname: '/', reload: () => { reloadCount += 1; } },
        addEventListener: () => {},
        ui: uiObj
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
        console,
        setTimeout,
        clearTimeout,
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
        await new Promise((resolve) => setTimeout(resolve, 10));
    };

    return {
        run,
        registration,
        navigatorObj,
        audioEl,
        stateObj,
        createWorker,
        getReloadCount: () => reloadCount,
        getPromptOpts: () => promptOpts,
        getPromptHiddenCount: () => promptHiddenCount
    };
}

test('Client SW coordinator: desktop.js no longer registers a duplicate service worker', () => {
    const desktopSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'desktop.js'), 'utf8');
    assert.ok(!desktopSrc.includes("serviceWorker.register"),
        'desktop.js must not contain duplicate serviceWorker.register() calls');
});

test('Client SW coordinator: first install never posts SKIP_WAITING or reloads on controllerchange', async () => {
    const h = createClientSwHarness({ controller: null, playing: false, audioPaused: true });
    await h.run();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    worker.setState('installed');

    // First install claims client and fires controllerchange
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

test('Client SW coordinator: active playback defers SKIP_WAITING, prompts user, and activates on reload confirm', async () => {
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
        'Confirming reload must post SKIP_WAITING');
});

test('Client SW coordinator: deferred update activates automatically once playback stops', async () => {
    const h = createClientSwHarness({ controller: { state: 'activated' }, playing: true, audioPaused: false });
    await h.run();

    const worker = h.createWorker('installing');
    h.registration.installing = worker;
    h.registration.emit('updatefound');
    h.registration.waiting = worker;
    worker.setState('installed');

    assert.deepEqual(worker.messages, [], 'Update must stay deferred while playing');

    // Simulate user pausing playback
    h.stateObj.playing = false;
    h.audioEl.paused = true;
    h.audioEl.emit('pause');
    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.deepEqual(worker.messages, [{ type: 'SKIP_WAITING' }],
        'Stopping playback must post SKIP_WAITING for the deferred worker');
    assert.ok(h.getPromptHiddenCount() >= 1, 'Update prompt must be hidden when activating on idle');
});
