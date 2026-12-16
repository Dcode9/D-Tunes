const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createLyricsHarness() {
    const scrollCalls = [];
    const listeners = {};
    const makeClassList = (initial = []) => {
        const set = new Set(initial);
        return {
            add: (...cls) => cls.forEach((c) => set.add(c)),
            remove: (...cls) => cls.forEach((c) => set.delete(c)),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (set.has(c)) { set.delete(c); return false; }
                    set.add(c); return true;
                }
                if (force) { set.add(c); return true; }
                set.delete(c); return false;
            },
            contains: (c) => set.has(c),
        };
    };

    const mobileViewport = {
        id: 'mobile-lyrics-container',
        isConnected: true,
        offsetParent: {},
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 600,
        getBoundingClientRect: () => ({ top: 80, bottom: 680, height: 600 }),
        scrollTo: (opts) => {
            scrollCalls.push(opts);
            mobileViewport.scrollTop = opts.top;
        },
        addEventListener: (evt, fn) => {
            listeners[evt] = listeners[evt] || [];
            listeners[evt].push(fn);
        },
        dispatchEvent: (evt) => {
            (listeners[evt] || []).forEach((fn) => fn({ target: mobileViewport }));
        },
    };

    let lineNodes = [];
    const mobileContent = {
        id: 'mobile-lyrics-scroll',
        isConnected: true,
        offsetParent: {},
        dataset: {},
        _html: '',
        get innerHTML() { return this._html; },
        set innerHTML(val) {
            this._html = val;
            const matches = [...val.matchAll(/data-index="(\d+)"/g)];
            lineNodes = matches.map((m, idx) => ({
                dataset: { index: m[1] },
                classList: makeClassList(['lyric-line']),
                getBoundingClientRect: () => ({
                    top: 120 + idx * 80 - mobileViewport.scrollTop,
                    height: 60,
                }),
            }));
        },
        querySelectorAll: (sel) => (sel === '.lyric-line' ? lineNodes : []),
        scrollTo: () => {
            throw new Error('syncTime must NOT scroll #mobile-lyrics-scroll; it must scroll #mobile-lyrics-container');
        },
    };

    const mobileTabLyrics = { id: 'm-tab-lyrics', classList: makeClassList(['mobile-tab-btn', 'lyrics-unavailable']) };
    const btnLyrics = { id: 'btn-lyrics', classList: makeClassList(['control-icon-btn', 'lyrics-unavailable']) };

    const elements = {
        'mobile-lyrics-container': mobileViewport,
        'mobile-lyrics-scroll': mobileContent,
        'm-tab-lyrics': mobileTabLyrics,
        'btn-lyrics': btnLyrics,
    };

    const rafQueue = [];
    const sandbox = {
        console,
        Date,
        Map,
        WeakSet,
        URLSearchParams,
        encodeURIComponent,
        Array,
        Math,
        Boolean,
        String,
        Number,
        parseInt,
        document: {
            visibilityState: 'visible',
            body: { dataset: { mobileTab: 'lyrics' } },
            getElementById: (id) => elements[id] || null,
        },
        state: { currentTrack: { name: 'Yellow', artist: 'Coldplay', img: 'DTunes.svg' } },
        audio: { currentTime: 0 },
        utils: { escapeHtml: (s) => String(s || '') },
        ui: {
            syncMobilePlayerTabs: () => {},
            switchMobilePlayerTab: () => {},
        },
        requestAnimationFrame: (fn) => {
            rafQueue.push(fn);
            return rafQueue.length;
        },
        cancelAnimationFrame: () => {},
    };

    const ctx = vm.createContext(sandbox);
    vm.runInContext(`${read('src/js/lyrics.js')}\nthis.lyricsManager = lyricsManager;`, ctx);

    return {
        lyricsManager: ctx.lyricsManager,
        mobileViewport,
        mobileContent,
        scrollCalls,
        flushRaf: () => {
            while (rafQueue.length > 0) {
                const fn = rafQueue.shift();
                fn();
            }
        },
        getLines: () => lineNodes,
    };
}

test('Mobile lyrics syncTime scrolls #mobile-lyrics-container (not #mobile-lyrics-scroll) and respects manual user scroll', () => {
    const h = createLyricsHarness();
    const lrc = [
        '[00:02.00] Line 0',
        '[00:05.00] Line 1',
        '[00:08.00] Line 2',
        '[00:11.00] Line 3',
        '[00:14.00] Line 4',
        '[00:17.00] Line 5',
        '[00:20.00] Line 6',
        '[00:23.00] Line 7',
        '[00:26.00] Line 8',
    ].join('\n');

    h.lyricsManager.currentLyrics = {
        track: 'Yellow',
        artist: 'Coldplay',
        syncedLyrics: lrc,
        plainLyrics: null,
        instrumental: false,
        parsedLines: h.lyricsManager.parseLrc(lrc),
    };

    h.lyricsManager.updateUI();
    h.lyricsManager.syncTime(21.0, true);
    h.flushRaf();

    assert.equal(h.mobileContent.dataset.state, 'synced');
    assert.ok(h.scrollCalls.length > 0, 'Expected scrollTo to be called on #mobile-lyrics-container');
    assert.ok(h.mobileViewport.scrollTop > 0, 'Expected #mobile-lyrics-container scrollTop to advance');

    // Simulate user manually scrolling back to top
    h.mobileViewport.dispatchEvent('touchstart');
    h.mobileViewport.scrollTop = 10;
    const callsBefore = h.scrollCalls.length;

    // Next normal playback tick must NOT yank the user's scroll position
    h.lyricsManager.syncTime(24.0, false);
    h.flushRaf();
    assert.equal(h.scrollCalls.length, callsBefore, 'Manual scroll cooldown should suppress auto-scroll');
    assert.equal(h.mobileViewport.scrollTop, 10, 'User scrollTop should be preserved during cooldown');

    // Explicit seek / forceScroll must immediately resume auto-scroll
    h.lyricsManager.syncTime(27.0, true);
    h.flushRaf();
    assert.ok(h.scrollCalls.length > callsBefore, 'forceScroll should immediately resume auto-scroll');
    assert.ok(h.mobileViewport.scrollTop > 100, 'forceScroll should center the seeked line');
});

test('Mobile lyrics updateUI preserves loading state when isLoading is true', () => {
    const h = createLyricsHarness();
    h.lyricsManager.isLoading = true;
    h.lyricsManager.currentLyrics = null;
    h.lyricsManager.updateUI();

    assert.equal(h.mobileContent.dataset.state, 'loading');
    assert.ok(h.mobileContent.innerHTML.includes('Searching synchronized lyrics...'));
    assert.ok(!h.mobileContent.innerHTML.includes('No lyrics available'));
});

test('Mobile lyrics CSS and UI safeguards prevent landscape collapse, horizontal overflow, and tab highlight drift', () => {
    const css = read('src/css/styles.css');
    const ui = read('src/js/ui.js');

    // Must not use width-relative percentage vertical padding on #mobile-lyrics-scroll
    assert.ok(
        !css.includes('padding: 28% 1.25rem 36% 1.25rem'),
        'Width-relative percentage vertical padding on #mobile-lyrics-scroll breaks landscape viewports'
    );
    assert.match(
        css,
        /#mobile-lyrics-container\s*\{[\s\S]*?overflow-x:\s*hidden\s*!important/,
        '#mobile-lyrics-container must prevent horizontal overflow'
    );
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+#mobile-lyrics-scroll\s+\.lyric-line[\s\S]*?overflow-wrap:\s*anywhere/,
        'Mobile lyric lines must wrap long words cleanly'
    );
    assert.match(
        css,
        /@media\s*\(max-height:\s*500px\)\s*\{[\s\S]*?#mobile-lyrics-scroll/,
        'Mobile lyrics must include compact landscape / short-height media query rules'
    );
    assert.ok(
        ui.includes('const isCurrent = btn.id === `m-tab-${resolvedTab}`;'),
        'switchMobilePlayerTab must highlight resolvedTab instead of raw tab'
    );
});
