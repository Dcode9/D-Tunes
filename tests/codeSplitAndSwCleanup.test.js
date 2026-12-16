const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');

test('Code-split build emits dist/app-core.min.js (<= 92 KB Br-11 / <= 104 KB Br-5) and all 4 lazy chunks', () => {
    const corePath = path.join(ROOT, 'dist', 'app-core.min.js');
    assert.ok(fs.existsSync(corePath), 'dist/app-core.min.js must exist');
    assert.ok(!fs.existsSync(path.join(ROOT, 'dist', 'app.min.js')), 'legacy monolithic dist/app.min.js must be removed');

    const coreBuf = fs.readFileSync(corePath);
    const coreBr11KB = zlib.brotliCompressSync(coreBuf).length / 1024;
    const coreBr5KB = zlib.brotliCompressSync(coreBuf, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
    }).length / 1024;
    assert.ok(coreBr11KB <= 92, `dist/app-core.min.js Brotli-11 (${coreBr11KB.toFixed(1)} KB) must be <= 92 KB`);
    assert.ok(coreBr5KB <= 104, `dist/app-core.min.js Brotli-5 (${coreBr5KB.toFixed(1)} KB) must be <= 104 KB`);

    for (const chunk of ['chunk-auth.min.js', 'chunk-ai.min.js', 'chunk-media.min.js', 'chunk-platform.min.js']) {
        const chunkPath = path.join(ROOT, 'dist', chunk);
        assert.ok(fs.existsSync(chunkPath), `dist/${chunk} must exist`);
        assert.ok(fs.statSync(chunkPath).size > 200, `dist/${chunk} must be non-empty`);
    }
});

test('index.html loads dist/app-core.min.js only, removes static Supabase tag, and conditionally injects glass-ios CSS', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

    assert.match(html, /<link\s+rel="preload"\s+href="dist\/app-core\.min\.js\?v=[^"]+"\s+as="script">/);
    assert.match(html, /<script\s+defer\s+src="dist\/app-core\.min\.js\?v=[^"]+"><\/script>/);
    assert.doesNotMatch(html, /<script[^>]+src="[^"]*supabase-js[^"]*"/i, 'index.html must not statically load @supabase/supabase-js');
    assert.doesNotMatch(html, /<link[^>]+rel="stylesheet"[^>]+href="dist\/glass-ios\.min\.css/i, 'index.html must not statically link dist/glass-ios.min.css');
    assert.match(html, /if\s*\(isIOS\s*\|\|\s*isAndroid\s*\|\|\s*preview\)[\s\S]*?dist\/glass-ios\.min\.css/, 'index.html must conditionally inject dist/glass-ios.min.css only for iOS, Android, or preview');
});

test('sw.js trims precache shell, deduplicates / and /index.html, removes CDN_ASSETS, and drops cache: reload', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const shellMatch = sw.match(/const SHELL = \[([\s\S]*?)\];/);
    assert.ok(shellMatch, 'sw.js must define SHELL array');
    const shellEntries = [...shellMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

    assert.ok(shellEntries.includes('/index.html'), 'SHELL must include /index.html');
    assert.ok(!shellEntries.includes('/'), 'SHELL must not duplicate / alongside /index.html');
    assert.ok(shellEntries.includes('/dist/app-core.min.js'), 'SHELL must precache /dist/app-core.min.js');
    assert.ok(!shellEntries.includes('/dist/app.min.js'), 'SHELL must not precache legacy /dist/app.min.js');
    assert.ok(!shellEntries.includes('/dist/glass-ios.min.css'), 'SHELL must not precache /dist/glass-ios.min.css');
    assert.ok(!shellEntries.some((u) => u.includes('/wrapped') || u.includes('wrapped')), 'SHELL must not precache /wrapped/* assets');

    const cdnMatch = sw.match(/const CDN_ASSETS = \[([\s\S]*?)\];/);
    assert.ok(cdnMatch, 'sw.js must define CDN_ASSETS');
    assert.ok(!cdnMatch[1].includes('supabase-js'), 'CDN_ASSETS must not precache @supabase/supabase-js');
    assert.doesNotMatch(sw, /cache:\s*['"]reload['"]/, 'sw.js precache must not use cache: reload on initial install');
});

test('preload.js chunk loader deduplicates concurrent loads and proxy stubs replay calls after chunk load', async () => {
    const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'preload.js'), 'utf8');
    const appendedScripts = [];
    const attrs = {};
    const fakeWindow = {
        location: { search: '', hash: '' },
        matchMedia: () => ({ matches: false }),
        innerWidth: 1440,
        innerHeight: 900,
        screen: { width: 1440, height: 900 },
    };
    const fakeDoc = {
        cookie: '',
        documentElement: {
            setAttribute: (k, v) => { attrs[k] = v; },
            appendChild: (el) => {
                appendedScripts.push(el);
                setTimeout(() => {
                    if (el.src.includes('chunk-media.min.js')) {
                        fakeWindow.sleepTimer = {
                            startedWith: null,
                            start(mins) { this.startedWith = mins; return `started:${mins}`; },
                        };
                    }
                    if (typeof el.onload === 'function') el.onload();
                }, 5);
            },
        },
        head: null,
        querySelector: () => null,
        createElement: (tag) => ({ tagName: tag.toUpperCase(), dataset: {} }),
    };
    fakeDoc.head = fakeDoc.documentElement;

    const ctx = vm.createContext({
        window: fakeWindow,
        document: fakeDoc,
        navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0.0.0', maxTouchPoints: 0, onLine: true },
        localStorage: { length: 0, getItem: () => null, key: () => null },
        setTimeout,
        clearTimeout,
        Promise,
        Map,
        Set,
        Proxy,
        console,
    });
    vm.runInContext(preloadSrc, ctx, { filename: 'preload.js' });

    // Desktop non-Electron boot must NOT trigger platform chunk load
    assert.equal(appendedScripts.length, 0, 'Desktop guest boot must not eagerly load platform chunk');
    assert.equal(fakeWindow.__dtunesChunks.hasPersistedAuthOrCallback(), false, 'Guest without tokens or callback params must not trigger auth load');
    assert.equal(typeof fakeWindow.__dtunesIsOffline, 'function', '__dtunesIsOffline fallback must be defined');
    assert.equal(fakeWindow.__dtunesIsOffline(), false);

    // Concurrent calls through proxy stub must load chunk-media only ONCE and replay both calls
    const [r1, r2] = await Promise.all([
        fakeWindow.sleepTimer.start(15),
        fakeWindow.sleepTimer.start(30),
    ]);
    assert.equal(appendedScripts.length, 1, 'Concurrent chunk-media loads must be deduplicated into a single script tag');
    assert.ok(appendedScripts[0].src.includes('dist/chunk-media.min.js'), 'Expected chunk-media.min.js to be loaded');
    assert.equal(r1, 'started:15');
    assert.equal(r2, 'started:30');
    assert.equal(fakeWindow.sleepTimer.startedWith, 30);
});
