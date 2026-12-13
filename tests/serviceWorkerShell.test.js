const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadServiceWorker({
    cachedResponse = null,
    cacheEntries = null,
    previousShells = [],
    clients = [],
    fetchImpl = null,
    online = true
} = {}) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
    const puts = [];
    const deleted = [];
    const store = new Map();
    if (cacheEntries) {
        for (const [key, value] of Object.entries(cacheEntries)) {
            store.set(key, value);
        }
    }
    const cache = {
        match: async (request, options) => {
            const key = typeof request === 'string' ? request : request.url;
            if (store.has(key)) return store.get(key).clone();
            if (options && options.ignoreSearch) return cachedResponse;
            return null;
        },
        put: async (key, response) => {
            const normalizedKey = typeof key === 'string' ? key : key.url;
            puts.push(normalizedKey);
            if (response && typeof response.clone === 'function') {
                store.set(normalizedKey, response.clone());
            }
            return response;
        }
    };
    let fetchHandler = null;
    let activateHandler = null;
    const self = {
        location: { origin: 'https://app.example.com' },
        addEventListener: (type, handler) => {
            if (type === 'fetch') fetchHandler = handler;
            if (type === 'activate') activateHandler = handler;
        },
        skipWaiting: async () => {},
        clients: {
            claim: async () => {},
            matchAll: async () => clients
        }
    };
    const navigatorState = { onLine: online };
    const existingKeys = previousShells.length > 0
        ? [...previousShells, 'unrelated-cache']
        : ['unrelated-cache'];
    const context = vm.createContext({
        self,
        navigator: navigatorState,
        caches: {
            open: async () => cache,
            keys: async () => existingKeys,
            delete: async (key) => { deleted.push(key); return true; }
        },
        fetch: async (request) => {
            if (fetchImpl) return fetchImpl(request);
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

    const dispatch = async (url, { mode = null } = {}) => {
        const request = mode
            ? { url, method: 'GET', mode, destination: mode === 'navigate' ? 'document' : '' }
            : new Request(url);
        let result = null;
        let responded = false;
        fetchHandler({
            request,
            respondWith: (promise) => {
                responded = true;
                result = promise;
            }
        });
        if (!responded) return null;
        return result;
    };

    const activate = async () => {
        let waited = null;
        activateHandler({ waitUntil: (promise) => { waited = promise; } });
        return waited;
    };

    return { dispatch, puts, deleted, activate, store, navigatorState };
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

test('Service worker: replacing a shell reloads open tabs into the new build', async () => {
    const navigations = [];
    const client = {
        url: 'https://app.example.com/',
        navigate: async (url) => { navigations.push(url); return null; }
    };
    const { activate, deleted } = loadServiceWorker({
        previousShells: ['dtunes-shell-v1.1.1'],
        clients: [client]
    });

    await activate();

    assert.deepEqual(navigations, ['https://app.example.com/'],
        'Open tabs must be reloaded so they stop running the previous JS');
    assert.ok(deleted.includes('dtunes-shell-v1.1.1'), 'Previous shell cache must be removed');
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

function htmlResponse(body, status = 200) {
    return new Response(body, {
        status,
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
}

test('Service worker: online navigation to player shell routes refreshes /index.html only for HTTP 200 HTML', async () => {
    const { dispatch, puts, store } = loadServiceWorker({
        cacheEntries: {
            '/index.html': htmlResponse('<html>old-player</html>')
        },
        fetchImpl: async (request) => {
            const { pathname } = new URL(request.url);
            if (pathname === '/' || pathname === '/index.html' || pathname === '/d-tunes/') {
                return htmlResponse(`<html>fresh-player:${pathname}</html>`);
            }
            return new Response('{"error":true}', {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            });
        }
    });

    const rootRes = await dispatch('https://app.example.com/', { mode: 'navigate' });
    assert.equal(await rootRes.text(), '<html>fresh-player:/</html>');
    assert.equal(puts.at(-1), '/index.html');
    assert.equal(await store.get('/index.html').text(), '<html>fresh-player:/</html>');

    const indexRes = await dispatch('https://app.example.com/index.html', { mode: 'navigate' });
    assert.equal(await indexRes.text(), '<html>fresh-player:/index.html</html>');
    assert.equal(puts.at(-1), '/index.html');

    const subpathRes = await dispatch('https://app.example.com/d-tunes/', { mode: 'navigate' });
    assert.equal(await subpathRes.text(), '<html>fresh-player:/d-tunes/</html>');
    assert.equal(puts.at(-1), '/index.html');
});

test('Service worker: online navigation with non-HTML or non-200 response never overwrites /index.html', async () => {
    const initialShell = htmlResponse('<html>player-shell</html>');
    let nextResponse = new Response('{"ok":true}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
    });

    const { dispatch, puts, store } = loadServiceWorker({
        cacheEntries: { '/index.html': initialShell },
        fetchImpl: async () => nextResponse
    });

    const jsonRes = await dispatch('https://app.example.com/', { mode: 'navigate' });
    assert.equal(jsonRes.status, 200);
    assert.equal(puts.length, 0, 'Non-HTML response must not write to shell cache');
    assert.equal(await store.get('/index.html').clone().text(), '<html>player-shell</html>');

    nextResponse = htmlResponse('<html>server-error</html>', 500);
    const errRes = await dispatch('https://app.example.com/', { mode: 'navigate' });
    assert.equal(errRes.status, 500);
    assert.equal(puts.length, 0, 'Non-OK response must not write to shell cache');
    assert.equal(await store.get('/index.html').clone().text(), '<html>player-shell</html>');
});

test('Service worker: online visits to /wrapped, /about, /download, and /auth never overwrite /index.html', async () => {
    const responsesByPath = {
        '/wrapped': htmlResponse('<html>wrapped-page</html>'),
        '/wrapped/': htmlResponse('<html>wrapped-page-slash</html>'),
        '/about': htmlResponse('<html>about-page</html>'),
        '/download': htmlResponse('<html>downloads-page</html>'),
        '/auth': htmlResponse('<html>auth-page</html>'),
        '/auth.html': htmlResponse('<html>auth-html-page</html>'),
        '/api/health': htmlResponse('<html>api-html</html>')
    };

    const { dispatch, puts, store, navigatorState } = loadServiceWorker({
        cacheEntries: {
            '/': htmlResponse('<html>player-root</html>'),
            '/index.html': htmlResponse('<html>player-shell</html>'),
            '/wrapped/index.html': htmlResponse('<html>precached-wrapped</html>')
        },
        fetchImpl: async (request) => {
            if (!navigatorState.onLine) throw new TypeError('Failed to fetch');
            const { pathname } = new URL(request.url);
            return responsesByPath[pathname].clone();
        }
    });

    await dispatch('https://app.example.com/wrapped', { mode: 'navigate' });
    await dispatch('https://app.example.com/about', { mode: 'navigate' });
    await dispatch('https://app.example.com/download', { mode: 'navigate' });
    await dispatch('https://app.example.com/auth', { mode: 'navigate' });
    await dispatch('https://app.example.com/auth.html', { mode: 'navigate' });
    await dispatch('https://app.example.com/api/health', { mode: 'navigate' });

    assert.ok(!puts.includes('/index.html'), 'Sub-page navigations must never write to /index.html');
    assert.deepEqual(puts, ['/wrapped/index.html', '/about/index.html', '/downloads/index.html']);
    assert.equal(await store.get('/index.html').clone().text(), '<html>player-shell</html>');
    assert.equal(await store.get('/wrapped/index.html').clone().text(), '<html>wrapped-page</html>');
    assert.equal(await store.get('/about/index.html').clone().text(), '<html>about-page</html>');
    assert.equal(await store.get('/downloads/index.html').clone().text(), '<html>downloads-page</html>');

    // Go offline and verify / still boots the player shell
    navigatorState.onLine = false;
    const offlinePlayer = await dispatch('https://app.example.com/', { mode: 'navigate' });
    assert.equal(offlinePlayer.status, 200);
    assert.equal(await offlinePlayer.text(), '<html>player-shell</html>');

    const offlineAbout = await dispatch('https://app.example.com/about', { mode: 'navigate' });
    assert.equal(offlineAbout.status, 200);
    assert.equal(await offlineAbout.text(), '<html>about-page</html>');

    const offlineDownload = await dispatch('https://app.example.com/download', { mode: 'navigate' });
    assert.equal(offlineDownload.status, 200);
    assert.equal(await offlineDownload.text(), '<html>downloads-page</html>');
});

test('Service worker: offline navigation to /wrapped and /wrapped/ serves precached /wrapped/index.html', async () => {
    const { dispatch } = loadServiceWorker({
        online: false,
        cacheEntries: {
            '/': htmlResponse('<html>player-root</html>'),
            '/index.html': htmlResponse('<html>player-shell</html>'),
            '/wrapped/index.html': htmlResponse('<html>precached-wrapped</html>')
        },
        fetchImpl: async () => {
            throw new TypeError('Offline');
        }
    });

    const wrappedRes = await dispatch('https://app.example.com/wrapped', { mode: 'navigate' });
    assert.equal(wrappedRes.status, 200);
    assert.equal(await wrappedRes.text(), '<html>precached-wrapped</html>');

    const wrappedSlashRes = await dispatch('https://app.example.com/wrapped/', { mode: 'navigate' });
    assert.equal(wrappedSlashRes.status, 200);
    assert.equal(await wrappedSlashRes.text(), '<html>precached-wrapped</html>');
});

test('Service worker: offline navigation to /auth, uncached sub-pages, and unknown routes returns 503 Offline', async () => {
    const { dispatch } = loadServiceWorker({
        online: false,
        cacheEntries: {
            '/': htmlResponse('<html>player-root</html>'),
            '/index.html': htmlResponse('<html>player-shell</html>')
        },
        fetchImpl: async () => {
            throw new TypeError('Offline');
        }
    });

    for (const route of ['/auth', '/auth.html', '/about', '/download', '/unknown-route', '/api/search']) {
        const res = await dispatch(`https://app.example.com${route}`, { mode: 'navigate' });
        assert.equal(res.status, 503, `${route} must return HTTP 503 when offline and uncached`);
        assert.equal(await res.text(), 'Offline', `${route} must return Offline body rather than /index.html`);
    }
});

test('Service worker: player shell routes fall back from /index.html to / when offline', async () => {
    const { dispatch } = loadServiceWorker({
        online: false,
        cacheEntries: {
            '/': htmlResponse('<html>player-root-fallback</html>')
        },
        fetchImpl: async () => {
            throw new TypeError('Offline');
        }
    });

    const res = await dispatch('https://app.example.com/d-tunes/index.html', { mode: 'navigate' });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '<html>player-root-fallback</html>');
});

test('Service worker: cross-origin navigation requests are not intercepted', async () => {
    const { dispatch, puts } = loadServiceWorker({
        cacheEntries: {
            '/index.html': htmlResponse('<html>player-shell</html>')
        }
    });

    const res = await dispatch('https://accounts.google.com/o/oauth2/v2/auth', { mode: 'navigate' });
    assert.equal(res, null, 'Cross-origin navigation must bypass respondWith');
    assert.equal(puts.length, 0);
});

test('Service worker: activate purges previous poisoned dtunes-shell-v1.5.2-beta5 cache', async () => {
    const { activate, deleted } = loadServiceWorker({
        previousShells: ['dtunes-shell-v1.5.2-beta5'],
        clients: []
    });

    await activate();

    assert.ok(
        deleted.includes('dtunes-shell-v1.5.2-beta5'),
        'VERSION must be incremented so activate deletes dtunes-shell-v1.5.2-beta5'
    );
});
