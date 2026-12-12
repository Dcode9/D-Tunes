const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function normalizeCacheKey(key, origin) {
    const raw = typeof key === 'string' ? key : key.url;
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
        return raw;
    }
    return new URL(raw, origin).href;
}

function loadServiceWorker({
    origin = 'https://tunes.d-verse.in',
    initialCache = {},
    previousShells = [],
    clients = [],
    fetchImpl = null,
    onLine = true
} = {}) {
    const source = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const store = new Map();
    for (const [key, value] of Object.entries(initialCache)) {
        store.set(normalizeCacheKey(key, origin), value);
    }

    const puts = [];
    const matchCalls = [];
    const deleted = [];
    const fetchCalls = [];
    let skipWaitingCalls = 0;
    let claimCalls = 0;
    const importedScripts = [];

    const cache = {
        match: async (request, options) => {
            const key = normalizeCacheKey(request, origin);
            matchCalls.push({ key, options: options || null });
            if (options && options.ignoreSearch) {
                throw new Error('ignoreSearch must not be used');
            }
            const found = store.get(key);
            return found ? found.clone() : null;
        },
        put: async (key, response) => {
            const rawKey = typeof key === 'string' ? key : key.url;
            puts.push(rawKey);
            store.set(normalizeCacheKey(rawKey, origin), response.clone());
            return response;
        }
    };

    let installHandler = null;
    let fetchHandler = null;
    let activateHandler = null;
    let messageHandler = null;

    const self = {
        location: { origin, href: `${origin}/sw.js` },
        addEventListener: (type, handler) => {
            if (type === 'install') installHandler = handler;
            if (type === 'fetch') fetchHandler = handler;
            if (type === 'activate') activateHandler = handler;
            if (type === 'message') messageHandler = handler;
        },
        skipWaiting: async () => { skipWaitingCalls += 1; },
        clients: {
            claim: async () => { claimCalls += 1; },
            matchAll: async () => clients
        }
    };

    const navigatorStub = { onLine };

    const context = vm.createContext({
        self,
        navigator: navigatorStub,
        importScripts: (...scripts) => {
            for (const script of scripts) {
                importedScripts.push(script);
                const rel = script.replace(/^\.?\//, '');
                const scriptSource = fs.readFileSync(path.join(ROOT, rel), 'utf8');
                vm.runInContext(scriptSource, context, { filename: rel });
            }
        },
        caches: {
            open: async () => cache,
            keys: async () => [...previousShells, 'unrelated-cache'],
            delete: async (key) => { deleted.push(key); return true; }
        },
        fetch: async (input) => {
            const url = typeof input === 'string' ? input : input.url;
            fetchCalls.push(url);
            if (fetchImpl) return fetchImpl(input);
            return new Response(`fresh:${url}`, { status: 200 });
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

    const dispatch = async (url, { mode = 'cors', method = 'GET' } = {}) => {
        const request = {
            url,
            method,
            mode,
            destination: ''
        };
        let handled = false;
        let result = null;
        fetchHandler({
            request,
            respondWith: (promise) => {
                handled = true;
                result = promise;
            }
        });
        return { handled, response: handled ? await result : null };
    };

    const install = async () => {
        let waited = null;
        installHandler({ waitUntil: (promise) => { waited = promise; } });
        return waited;
    };

    const activate = async () => {
        let waited = null;
        activateHandler({ waitUntil: (promise) => { waited = promise; } });
        return waited;
    };

    const message = (data) => {
        if (messageHandler) messageHandler({ data });
    };

    return {
        self,
        navigatorStub,
        dispatch,
        install,
        activate,
        message,
        puts,
        matchCalls,
        deleted,
        fetchCalls,
        importedScripts,
        store,
        getSkipWaitingCalls: () => skipWaitingCalls,
        getClaimCalls: () => claimCalls
    };
}

test('Service worker: loads generated dist/sw-manifest.js with deterministic revision and hashed bundles', () => {
    const sw = loadServiceWorker();
    assert.deepEqual(sw.importedScripts, ['./dist/sw-manifest.js']);
    const manifest = sw.self.__DTUNES_SW_MANIFEST;
    assert.ok(manifest, 'sw-manifest.js must populate self.__DTUNES_SW_MANIFEST');
    assert.match(manifest.version, /^dtunes-shell-[a-f0-9]{12}$/, 'Manifest version must be a deterministic revision hash');
    assert.ok(manifest.shell.some((u) => /^\/dist\/app\.[a-f0-9]{8}\.min\.css$/.test(u)), 'Manifest shell must include hashed app.min.css');
    assert.ok(manifest.shell.some((u) => /^\/dist\/glass-ios\.[a-f0-9]{8}\.min\.css$/.test(u)), 'Manifest shell must include hashed glass-ios.min.css');
    assert.ok(manifest.shell.some((u) => /^\/dist\/wrapped\.[a-f0-9]{8}\.min\.css$/.test(u)), 'Manifest shell must include hashed wrapped.min.css');
    assert.ok(manifest.shell.some((u) => /^\/dist\/app\.[a-f0-9]{8}\.min\.js$/.test(u)), 'Manifest shell must include hashed app.min.js');
});

test('Service worker: exact-URL matching never returns stale query-versioned assets or writes unversioned keys', async () => {
    const sw = loadServiceWorker({
        initialCache: {
            '/src/js/ai-hub.js': new Response('unversioned-stale', { status: 200 }),
            '/src/js/ai-hub.js?v=1.3.6': new Response('old-query-stale', { status: 200 })
        }
    });

    const url = 'https://tunes.d-verse.in/src/js/ai-hub.js?v=1.3.7';
    const { handled, response } = await sw.dispatch(url);
    assert.equal(handled, true);
    assert.equal(await response.text(), `fresh:${url}`, 'Mismatched query string must fetch fresh instead of returning stale cache');

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(sw.puts.includes(url), 'Exact URL must be cached');
    assert.ok(!sw.puts.includes('https://tunes.d-verse.in/src/js/ai-hub.js'), 'Must not overwrite unversioned key');
    assert.ok(sw.matchCalls.every((c) => !c.options || !c.options.ignoreSearch), 'Must never call cache.match with ignoreSearch');
});

test('Service worker: content-hashed /dist/* bundles use exact-URL cache-first without network revalidation', async () => {
    const hashedPath = '/dist/app.1234abcd.min.js';
    const sw = loadServiceWorker({
        initialCache: {
            [hashedPath]: new Response('cached-immutable-bundle', { status: 200 })
        }
    });

    const { handled, response } = await sw.dispatch(`https://tunes.d-verse.in${hashedPath}`);
    assert.equal(handled, true);
    assert.equal(await response.text(), 'cached-immutable-bundle');
    assert.equal(sw.fetchCalls.length, 0, 'Cache-first immutable bundle must not trigger a network request on hit');
});

test('Service worker: bypasses same-origin /api/* on both production and vercel.app preview hosts', async () => {
    const apiUrls = [
        '/api/music/lyrics?title=Kesariya&artist=Arijit',
        '/api/music/similar?id=123',
        '/api/music/artist-radio?artist=Pritam',
        '/api/music/spotify-playlist?url=https%3A%2F%2Fopen.spotify.com%2Fplaylist%2Fabc'
    ];

    for (const origin of ['https://tunes.d-verse.in', 'https://d-tunes-preview.vercel.app']) {
        const sw = loadServiceWorker({ origin });
        for (const apiPath of apiUrls) {
            const { handled } = await sw.dispatch(`${origin}${apiPath}`);
            assert.equal(handled, false, `${origin}${apiPath} must bypass the service worker`);
        }
        assert.equal(sw.puts.length, 0, `No /api/* responses may enter cache on ${origin}`);

        // Static assets on vercel.app preview hosts should now use the same caching path as production
        const staticRes = await sw.dispatch(`${origin}/DTunes.svg`);
        assert.equal(staticRes.handled, true, `Static assets must be handled on ${origin}`);
    }
});

test('Service worker: multi-page navigations cache per canonical route without overwriting root /index.html', async () => {
    const sw = loadServiceWorker({
        initialCache: {
            '/': new Response('<html>ROOT SHELL</html>', { status: 200 }),
            '/index.html': new Response('<html>ROOT SHELL</html>', { status: 200 })
        },
        fetchImpl: async (req) => {
            const u = new URL(typeof req === 'string' ? req : req.url);
            return new Response(`<html>PAGE:${u.pathname}</html>`, { status: 200 });
        }
    });

    for (const route of ['/wrapped', '/about', '/auth', '/download']) {
        const { handled, response } = await sw.dispatch(`https://tunes.d-verse.in${route}`, { mode: 'navigate' });
        assert.equal(handled, true);
        assert.equal(await response.text(), `<html>PAGE:${route}</html>`);
    }

    // Verify canonical keys were written and root shell was not overwritten
    assert.ok(sw.puts.includes('/wrapped/index.html'));
    assert.ok(sw.puts.includes('/about/index.html'));
    assert.ok(sw.puts.includes('/auth.html'));
    assert.ok(sw.puts.includes('/downloads/index.html'));
    assert.ok(!sw.puts.includes('/index.html'), 'Subpage navigations must never overwrite /index.html');
    assert.ok(!sw.puts.includes('/'), 'Subpage navigations must never overwrite /');

    // Now go offline and verify `/` returns the root shell rather than a subpage
    sw.navigatorStub.onLine = false;
    const rootOffline = await sw.dispatch('https://tunes.d-verse.in/', { mode: 'navigate' });
    assert.equal(await rootOffline.response.text(), '<html>ROOT SHELL</html>', 'Offline / must return root shell');

    // Verify /wrapped offline returns the cached wrapped page
    const wrappedOffline = await sw.dispatch('https://tunes.d-verse.in/wrapped', { mode: 'navigate' });
    assert.equal(await wrappedOffline.response.text(), '<html>PAGE:/wrapped</html>', 'Offline /wrapped must return cached wrapped page');

    // Verify an uncached subpage offline does NOT fall back to /index.html
    const unknownOffline = await sw.dispatch('https://tunes.d-verse.in/privacy_policy', { mode: 'navigate' });
    // Fetch returns fresh in mock, so simulate network failure for uncached route
    const swOfflineFail = loadServiceWorker({
        onLine: false,
        initialCache: {
            '/': new Response('<html>ROOT SHELL</html>', { status: 200 }),
            '/index.html': new Response('<html>ROOT SHELL</html>', { status: 200 })
        },
        fetchImpl: async () => { throw new Error('offline'); }
    });
    const uncachedSubpage = await swOfflineFail.dispatch('https://tunes.d-verse.in/wrapped', { mode: 'navigate' });
    assert.equal(uncachedSubpage.response.status, 503, 'Uncached non-root route must not fall back to /index.html');
    assert.ok(unknownOffline.handled);
});

test('Service worker: defers activation without skipWaiting on install or client.navigate on activate, and supports SKIP_WAITING message', async () => {
    const navigations = [];
    const client = {
        url: 'https://tunes.d-verse.in/',
        navigate: async (url) => { navigations.push(url); return null; }
    };
    const sw = loadServiceWorker({
        previousShells: ['dtunes-shell-v1.5.2-beta5'],
        clients: [client]
    });

    await sw.install();
    assert.equal(sw.getSkipWaitingCalls(), 0, 'install must not call self.skipWaiting() so active audio playback is uninterrupted');

    sw.message({ type: 'SKIP_WAITING' });
    assert.equal(sw.getSkipWaitingCalls(), 1, 'SKIP_WAITING message must trigger self.skipWaiting()');

    sw.message('SKIP_WAITING');
    assert.equal(sw.getSkipWaitingCalls(), 2, 'String SKIP_WAITING message must also trigger self.skipWaiting()');

    await sw.activate();
    assert.deepEqual(navigations, [], 'activate must never call client.navigate() on open tabs');
    assert.ok(sw.deleted.includes('dtunes-shell-v1.5.2-beta5'), 'Previous shell cache must be removed on activate');
    assert.equal(sw.getClaimCalls(), 1, 'activate should claim clients');
});

test('Service worker: main.js is the single registration owner (no duplicate registration in desktop.js)', () => {
    const mainJs = fs.readFileSync(path.join(ROOT, 'src/js/main.js'), 'utf8');
    const desktopJs = fs.readFileSync(path.join(ROOT, 'src/js/desktop.js'), 'utf8');
    assert.ok(mainJs.includes('navigator.serviceWorker.register'), 'src/js/main.js must register the service worker');
    assert.ok(!desktopJs.includes('navigator.serviceWorker.register'), 'src/js/desktop.js must not register a duplicate service worker');
});
