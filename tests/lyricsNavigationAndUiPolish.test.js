const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createMockClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach((c) => set.add(c)),
        remove: (...cls) => cls.forEach((c) => set.delete(c)),
        toggle: (cls, force) => {
            if (force === undefined) {
                if (set.has(cls)) { set.delete(cls); return false; }
                set.add(cls); return true;
            }
            if (force) { set.add(cls); return true; }
            set.delete(cls); return false;
        },
        contains: (cls) => set.has(cls),
        toArray: () => Array.from(set),
    };
}

function createMockElement(id, initialClasses = []) {
    const listeners = new Map();
    const attrs = new Map();
    const scrollCalls = [];
    let children = [];
    const el = {
        id,
        dataset: {},
        style: {},
        className: initialClasses.join(' '),
        classList: createMockClassList(initialClasses),
        isConnected: true,
        offsetParent: {},
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 400,
        _innerHTML: '',
        set innerHTML(val) {
            this._innerHTML = String(val);
            const matches = [...this._innerHTML.matchAll(/data-index="(\d+)"/g)];
            children = matches.map((m) => {
                const idx = Number(m[1]);
                return {
                    dataset: { index: String(idx) },
                    classList: createMockClassList(['lyric-line']),
                    getBoundingClientRect: () => ({
                        top: 60 + idx * 80 - el.scrollTop,
                        height: 44,
                    }),
                    scrollIntoView: () => {},
                };
            });
        },
        get innerHTML() { return this._innerHTML; },
        querySelectorAll: (sel) => (sel === '.lyric-line' ? children : []),
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        setAttribute: (k, v) => attrs.set(k, String(v)),
        hasAttribute: (k) => attrs.has(k),
        addEventListener: (ev, fn) => {
            if (!listeners.has(ev)) listeners.set(ev, []);
            listeners.get(ev).push(fn);
        },
        dispatchEvent: (evName, payload = {}) => {
            const list = listeners.get(evName) || [];
            list.forEach((fn) => fn(payload));
        },
        getBoundingClientRect: () => ({ top: 0, height: el.clientHeight }),
        scrollTo: (opts) => {
            scrollCalls.push(opts);
            if (opts && typeof opts.top === 'number') el.scrollTop = opts.top;
        },
        scrollBy: (opts) => {
            scrollCalls.push(opts);
            if (opts && typeof opts.top === 'number') el.scrollTop += opts.top;
        },
        focus: () => {},
        _scrollCalls: scrollCalls,
    };
    return el;
}

test('Synced lyrics render and auto-scroll across sidebar, fullscreen, and mobile container (with manual scroll pause/resume)', async () => {
    const sidebarScroll = createMockElement('sidebar-lyrics-scroll');
    const fullscreenScroll = createMockElement('fullscreen-lyrics-scroll');
    const mobileContainer = createMockElement('mobile-lyrics-container');
    const mobileContent = createMockElement('mobile-lyrics-scroll');
    const queueWrapper = createMockElement('queue-wrapper', ['queue-expanded', 'sidebar-show-lyrics']);
    const fullscreenPlayer = createMockElement('fullscreen-player', ['is-active']);
    const fullscreenBody = createMockElement('fullscreen-body');
    fullscreenBody.setAttribute('data-view', 'lyrics');

    const byId = {
        'sidebar-lyrics-scroll': sidebarScroll,
        'fullscreen-lyrics-scroll': fullscreenScroll,
        'mobile-lyrics-container': mobileContainer,
        'mobile-lyrics-scroll': mobileContent,
        'queue-wrapper': queueWrapper,
        'fullscreen-player': fullscreenPlayer,
        'fullscreen-body': fullscreenBody,
        'sidebar-lyrics-sync-badge': createMockElement('sidebar-lyrics-sync-badge', ['hidden']),
        'btn-lyrics': createMockElement('btn-lyrics'),
        'm-tab-lyrics': createMockElement('m-tab-lyrics'),
    };

    const body = createMockElement('body', ['mobile-player-open']);
    body.dataset.mobileTab = 'lyrics';

    let fakeNow = 10000;
    const RealDate = Date;
    class FakeDate extends RealDate {
        static now() { return fakeNow; }
    }

    const sandbox = {
        Date: FakeDate,
        console,
        Map,
        WeakMap,
        Set,
        URLSearchParams,
        requestAnimationFrame: (cb) => { cb(); return 1; },
        cancelAnimationFrame: () => {},
        window: {},
        navigator: { onLine: true },
        audio: { currentTime: 0 },
        state: { currentTrack: { id: 't1', name: 'Test Song', artist: 'Test Artist', img: '' } },
        utils: { escapeHtml: (s) => String(s || '') },
        document: {
            body,
            visibilityState: 'visible',
            getElementById: (id) => byId[id] || null,
        },
        fetch: async () => ({ ok: false }),
    };
    sandbox.window = sandbox;

    const src = read('src/js/lyrics.js');
    vm.runInNewContext(`${src}\n;globalThis.__lm = lyricsManager;`, sandbox, { filename: 'src/js/lyrics.js' });
    const lm = sandbox.__lm;

    const sampleLrc = [
        '[00:00.00] Line zero',
        '[00:05.00] Line one',
        '[00:10.00] Line two',
        '[00:15.00] Line three',
        '[00:20.00] Line four',
        '[00:25.00] Line five',
        '[00:30.00] Line six',
    ].join('\n');

    lm.currentLyrics = {
        syncedLyrics: sampleLrc,
        parsedLines: lm.parseLrc(sampleLrc),
    };
    lm.updateUI();

    assert.ok(sidebarScroll.innerHTML.includes('Line zero'), 'Sidebar lyrics should be rendered');
    assert.ok(fullscreenScroll.innerHTML.includes('Line zero'), 'Fullscreen lyrics should be rendered');
    assert.ok(mobileContent.innerHTML.includes('Line zero'), 'Mobile lyrics should be rendered');

    // Advance playback to line 5 (26s)
    lm.syncTime(26, false);
    assert.equal(lm.activeLineIndex, 5);
    assert.ok(sidebarScroll.scrollTop > 0, 'Sidebar lyrics container should auto-scroll');
    assert.ok(fullscreenScroll.scrollTop > 0, 'Fullscreen lyrics container should auto-scroll');
    assert.ok(mobileContainer.scrollTop > 0, 'Mobile outer scroll container should auto-scroll');
    assert.equal(mobileContent._scrollCalls.length, 0, 'Inner #mobile-lyrics-scroll must NOT be the scroll target');

    // Simulate manual user wheel scroll on sidebar -> pauses auto-scroll briefly
    const beforePauseCalls = sidebarScroll._scrollCalls.length;
    sidebarScroll.dispatchEvent('wheel', {});
    lm.syncTime(31, false);
    assert.equal(lm.activeLineIndex, 6);
    assert.equal(sidebarScroll._scrollCalls.length, beforePauseCalls, 'Auto-scroll should pause while user manually scrolls');

    // Seek (forceScroll = true) clears pause and scrolls immediately
    lm.syncTime(16, true);
    assert.equal(lm.activeLineIndex, 3);
    assert.ok(sidebarScroll._scrollCalls.length > beforePauseCalls, 'Seeking should immediately resume and scroll');

    // Manual scroll cooldown expires cleanly after 3.5s
    const callsAfterSeek = sidebarScroll._scrollCalls.length;
    sidebarScroll.dispatchEvent('wheel', {});
    fakeNow += 4000;
    lm.syncTime(21, false);
    assert.ok(sidebarScroll._scrollCalls.length > callsAfterSeek, 'Auto-scroll should resume cleanly after cooldown');
});

test('Every static data-action across index.html and src/js is wired in csp-handlers.js or ai-hub.js', () => {
    const cspSource = read('src/js/csp-handlers.js');
    const aiHubSource = read('src/js/ai-hub.js');

    const cspHandled = new Set([...cspSource.matchAll(/case\s+'([^']+)':/g)].map((m) => m[1]));
    const homeHandled = new Set([...aiHubSource.matchAll(/action\s*===\s*'([^']+)'/g)].map((m) => m[1]));

    const files = [
        'index.html',
        ...fs.readdirSync(path.join(ROOT, 'src/js')).filter((f) => f.endsWith('.js')).map((f) => `src/js/${f}`),
    ];

    const missing = [];
    for (const file of files) {
        if (file === 'src/js/csp-handlers.js') continue;
        const content = read(file);
        for (const m of content.matchAll(/data-action=["']([^"']+)["']/g)) {
            const act = m[1];
            if (act.includes('${')) continue;
            if (!cspHandled.has(act) && !homeHandled.has(act)) {
                missing.push(`${act} (${file})`);
            }
        }
    }

    assert.deepEqual(missing, [], `All static data-action attributes must be wired: ${missing.join(', ')}`);

    // Specifically verify previously unwired offline download actions & ui.goBack
    for (const required of [
        'ui.toggleLikedSongsDownload',
        'ui.cancelLikedSongsDownload',
        'ui.retryLikedSongsDownload',
        'aiHome.toggleMixDownload',
        'aiHome.cancelMixDownload',
        'aiHome.retryMixDownload',
        'ui.goBack',
    ]) {
        assert.ok(cspHandled.has(required), `csp-handlers.js must handle ${required}`);
    }
});

test('Back buttons in Playlist, Album, Artist, and Song views use ui.goBack and restore real navigation history', () => {
    const html = read('index.html');
    assert.ok(!html.includes('data-action="ui.switchView" data-arg="library" aria-label="Back to Library"'), 'Playlist back button must not hardcode Library');

    const playlistSection = html.slice(html.indexOf('id="view-playlist"'), html.indexOf('id="view-album"'));
    const albumSection = html.slice(html.indexOf('id="view-album"'), html.indexOf('id="view-artist"'));
    const artistSection = html.slice(html.indexOf('id="view-artist"'), html.indexOf('id="view-song"'));
    const songSection = html.slice(html.indexOf('id="view-song"'), html.indexOf('id="view-song"') + 2500);

    assert.match(playlistSection, /data-action="ui\.goBack"/, 'Playlist view back button uses ui.goBack');
    assert.match(albumSection, /data-action="ui\.goBack"/, 'Album view back button uses ui.goBack');
    assert.match(artistSection, /data-action="ui\.goBack"/, 'Artist view has back button using ui.goBack');
    assert.match(songSection, /data-action="ui\.goBack"/, 'Song view back button uses ui.goBack');

    // Exercise ui._recordNavEntry + ui.goBack flow in isolation
    const uiSrc = read('src/js/ui.js');
    assert.match(uiSrc, /goBack:\s*\(fallback = 'home'\)/, 'ui.goBack must be defined');

    const navViews = [];
    const openedAlbums = [];
    const openedArtists = [];
    const openedPlaylists = [];

    const navHarness = {
        _navHistory: [],
        _currentNavEntry: { view: 'home' },
        switchView: (view, options = {}) => {
            if (!options.deferNavRecord) navHarness._recordNavEntry({ view }, options);
            navViews.push(view);
        },
        openPlaylist: (name, options = {}) => {
            navHarness._recordNavEntry({ view: 'playlist', playlistName: name }, options);
            navHarness.switchView('playlist', { ...options, deferNavRecord: true });
            openedPlaylists.push(name);
        },
        openAlbum: (albumId, options = {}) => {
            navHarness._recordNavEntry({ view: 'album', albumId }, options);
            navHarness.switchView('album', { ...options, deferNavRecord: true });
            openedAlbums.push(albumId);
        },
        openArtist: (artistId, name, options = {}) => {
            navHarness._recordNavEntry({ view: 'artist', artistId, artistName: name }, options);
            navHarness.switchView('artist', { ...options, deferNavRecord: true });
            openedArtists.push(artistId);
        },
    };

    // Extract _isSameNavEntry, _recordNavEntry, goBack directly from src/js/ui.js
    const startIdx = uiSrc.indexOf('_isSameNavEntry:');
    const endIdx = uiSrc.indexOf('switchView: (view, options = {}) => {');
    assert.ok(startIdx > 0 && endIdx > startIdx, 'Should locate navigation history methods in ui.js');
    const navSlice = uiSrc.slice(startIdx, endIdx).trim().replace(/,\s*$/, '');
    const compiled = vm.runInNewContext(`(function(ui){ Object.assign(ui, { ${navSlice} }); })`, {});
    compiled(navHarness);

    // Home -> Search -> Album -> Artist -> Back -> Back -> Back
    navHarness.switchView('search');
    navHarness.openAlbum('alb-1');
    navHarness.openArtist('art-1', 'Artist One');
    navHarness.goBack();
    assert.equal(navViews[navViews.length - 1], 'album', 'Back from Artist returns to Album');
    assert.equal(openedAlbums[openedAlbums.length - 1], 'alb-1');
    navHarness.goBack();
    assert.equal(navViews[navViews.length - 1], 'search', 'Back from Album returns to Search');
    navHarness.goBack();
    assert.equal(navViews[navViews.length - 1], 'home', 'Back from Search returns to Home');

    // Home -> Playlist -> Back -> Home
    navHarness.openPlaylist('Road Trip');
    assert.equal(openedPlaylists[openedPlaylists.length - 1], 'Road Trip');
    navHarness.goBack();
    assert.equal(navViews[navViews.length - 1], 'home', 'Back from Playlist opened from Home returns to Home');

    // Empty stack fallback -> Home
    navHarness.goBack();
    assert.equal(navViews[navViews.length - 1], 'home', 'Empty history falls back gracefully to Home');
});

test('Mobile tabbar and Playlist/Album views have clean modern styling without conflicting container borders', () => {
    const html = read('index.html');
    const glassCss = read('src/css/glass-ios.css');
    const stylesCss = read('src/css/styles.css');

    const navMatch = html.match(/<nav id="mobile-nav"[^>]*>/);
    assert.ok(navMatch, '#mobile-nav element exists');
    assert.ok(!navMatch[0].includes('border-t'), '#mobile-nav markup must not have old border-t class');

    assert.match(glassCss, /#mobile-nav\s*\{[^}]*border-radius:\s*24px;/s, 'glass-ios.css must align #mobile-nav to 24px radius matching #info-island');
    assert.match(stylesCss, /html\[data-ui-mode="mobile"\]\s+#mobile-nav\s*\{[^}]*border-radius:\s*(?:24px|var\(--dt-radius-lg\));/s, 'styles.css must align #mobile-nav to 24px radius matching #info-island');
    assert.ok(!glassCss.includes('padding: 8px 10px !important;'), 'glass-ios.css must not misalign #mobile-nav-indicator with 8px 10px padding');
    assert.match(stylesCss, /#mobile-nav-indicator\s*\{[^}]*border:\s*none;/s, '#mobile-nav-indicator must have border: none');
    assert.ok(!stylesCss.includes('.opt-btn::before'), 'Playlist action buttons must not have harsh top border pseudo-element');
});
