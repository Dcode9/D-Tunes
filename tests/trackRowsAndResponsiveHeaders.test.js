const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const UI_JS = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
const SEARCH_JS = fs.readFileSync(path.join(ROOT, 'src/js/search.js'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');

function loadUiSandbox({ offline = false, likedIds = [] } = {}) {
    const storeMap = new Map();
    let seq = 0;
    const sandbox = {
        window: {},
        document: {
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            body: { classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} } }
        },
        navigator: { onLine: !offline },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        console,
        setTimeout: () => 0,
        clearTimeout: () => {},
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        FALLBACK_ART: 'DTunes.svg',
        state: {
            currentTrack: null,
            playing: false,
            likedIds: likedIds.slice(),
            isLikedId: (id) => likedIds.includes(String(id)),
            playHistory: [],
            queue: [],
            userQueue: [],
            idx: 0
        },
        player: {
            isLiked: (id) => likedIds.includes(String(id))
        },
        songStore: {
            add: (song) => {
                const key = `s_${++seq}`;
                storeMap.set(key, song);
                return key;
            },
            get: (key) => storeMap.get(key)
        },
        utils: {
            escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
            escapeJs: (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        }
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);

    const start = UI_JS.indexOf('const ui = {');
    const end = UI_JS.indexOf('const reviewsManager = {');
    const reviewsStart = end;
    const reviewsEnd = UI_JS.indexOf('render: function()', reviewsStart);
    assert.ok(start >= 0 && end > start, 'ui object must exist in src/js/ui.js');

    vm.runInContext(
        `${UI_JS.slice(start, end)}\nwindow.ui = ui;\n`,
        ctx,
        { filename: 'ui-extract.js' }
    );
    ctx.ui.isOfflineUnavailable = (s) => !!s._offline;
    ctx.ui._isTrackDownloadedOffline = (s) => !!s._downloaded;
    ctx.ui.isOfflinePlatformSupported = () => true;
    ctx.ui.formatRelativeTime = () => '2m ago';
    ctx.ui.notDownloadedBadge = (cls = '') => `<span class="not-downloaded ${cls}">Not downloaded</span>`;

    return { ctx, ui: ctx.ui, reviewsSnippet: UI_JS.slice(reviewsStart, reviewsEnd) };
}

test('Unified ui.createTrackRow renders consistent rounded-2xl rows across Search, History, Liked, Downloads, and Artist views', () => {
    const { ui } = loadUiSandbox({ likedIds: ['t1'] });
    const song = {
        id: 't1',
        name: 'A Very Long Track Name That Should Truncate Cleanly On Mobile',
        artist: 'Radiohead',
        img: 'https://c.saavncdn.com/cover.jpg',
        playedAt: Date.now() - 120000
    };

    const rows = [
        ui.createTrackRow(song, { context: 'search', clickHandlerStr: "ui.playFromQuickSearch('s_1')" }),
        ui.createPlayerListPill(song, "ui.playFromQuickSearch('s_1')", 'search'),
        ui.createPlayerListPill(song, "playSongById('s_1')", 'history'),
        ui.createSongPill(song, "playSongById('s_1')", 'library'),
        ui.createSongPill(song, "playSongById('s_1')", 'downloads'),
        ui.createListRow(song, null, { key: 'artist-top', index: 0 })
    ];

    for (const html of rows) {
        assert.match(html, /dt-track-row[^>]*rounded-2xl/, 'Row wrapper must use rounded-2xl');
        assert.match(html, /dt-track-card[^>]*rounded-2xl/, 'Card must use rounded-2xl');
        assert.match(html, /w-12 h-12 rounded-xl/, 'Artwork must be 48px rounded-xl');
        assert.match(html, /dt-track-title[^>]*truncate/, 'Title must use single-line ellipsis truncation');
        assert.match(html, /dt-track-artist[^>]*truncate/, 'Artist must use single-line ellipsis truncation');
        assert.match(html, /data-like-song-id="t1"/, 'Row must include Heart button');
        assert.match(html, /data-action="ctxMenu\.showSong"/, 'Row must include More overflow button');
        assert.match(html, /hidden md:inline-flex[^>]*data-action="player\.addNext"/, 'Play Next must be desktop hover/focus only');
        assert.match(html, /hidden md:inline-flex[^>]*data-action="player\.addToQueue"/, 'Add to Queue must be desktop hover/focus only');
        assert.match(html, /swipe-reveal-left[^>]*rounded-2xl/, 'Swipe reveal left must preserve rounded-2xl');
        assert.match(html, /swipe-reveal-right[^>]*rounded-2xl/, 'Swipe reveal right must preserve rounded-2xl');
        assert.doesNotMatch(html, /rounded-full[^>]*swipe-reveal/, 'Swipe reveal must not use rounded-full');
        assert.doesNotMatch(html, /\son[a-z]+=/i, 'Row must remain CSP compliant without inline event handlers');
    }

    // History row appends relative time to artist subtitle (artist may be wrapped in a clickable artist button)
    const historyHtml = ui.createPlayerListPill(song, "playSongById('s_1')", 'history');
    assert.match(historyHtml, /Radiohead(?:<\/button>)? · 2m ago/);

    // Reorderable queue row preserves drag attributes and handle
    const reorderHtml = ui.createPlayerListPill(song, "playSongById('s_1')", 'queue', { section: 'manual', index: 2 });
    assert.match(reorderHtml, /queue-reorder-row/);
    assert.match(reorderHtml, /draggable="true"/);
    assert.match(reorderHtml, /data-queue-section="manual" data-queue-index="2"/);
    assert.match(reorderHtml, /queue-drag-handle/);

    // Offline unavailable song disables row and omits like/play triggers
    const offlineHtml = ui.createTrackRow({ ...song, _offline: true }, { context: 'library' });
    assert.match(offlineHtml, /aria-disabled="true"/);
    assert.match(offlineHtml, /Not downloaded/);
    assert.doesNotMatch(offlineHtml, /data-like-song-id/);
    assert.doesNotMatch(offlineHtml, /data-action="playSongById"/);
});

test('Responsive Home quick-access grid, Artist Detail hero, and Reviews header/tabs match requirements', () => {
    // Requirement 4: Home quick-access grid is single-column on mobile
    assert.match(
        INDEX_HTML,
        /id="home-quick-access-grid"[^>]*grid-cols-1 sm:grid-cols-2 lg:grid-cols-3/,
        '#home-quick-access-grid must use grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
    );

    // Requirement 5: Reviews view assertions apply when #view-reviews is present (removed in UX polish PR #303)
    const reviewsIdx = INDEX_HTML.indexOf('id="view-reviews"');
    if (reviewsIdx !== -1) {
        const reviewsSection = INDEX_HTML.slice(
            reviewsIdx,
            INDEX_HTML.indexOf('<!-- PLAYER FOOTER STACK -->')
        );
        assert.match(reviewsSection, /id="reviews-badge-count"[^>]*whitespace-nowrap/);
        assert.match(reviewsSection, /id="reviews-badge-count"[^>]*shrink-0/);
        assert.match(reviewsSection, /data-action="reviewsManager\.fetchReviews"[^>]*w-10 h-10 shrink-0/);
        assert.match(reviewsSection, /reviews-tab-btn active[^>]*bg-white text-black[^>]*whitespace-nowrap shrink-0/);
    }
    assert.match(UI_JS, /btn\.className = 'reviews-tab-btn active[^']*bg-white text-black[^']*whitespace-nowrap shrink-0/);
    assert.match(UI_JS, /btn\.className = 'reviews-tab-btn [^']*whitespace-nowrap shrink-0/);

    // Requirement 6: Artist Detail has Back button and balanced 2-column mobile action grid
    const artistSection = INDEX_HTML.slice(
        INDEX_HTML.indexOf('id="view-artist"'),
        INDEX_HTML.indexOf('id="view-song"')
    );
    assert.match(artistSection, /data-action="ui\.goBack"[^>]*aria-label="Go back"/);
    assert.match(artistSection, /grid grid-cols-2 gap-2\.5[^"]*sm:flex/);

    // CSS guardrails: 36px touch target on .dt-track-action-btn and no rounded-full on .np-row
    assert.match(STYLES_CSS, /\.dt-track-action-btn\s*\{[\s\S]*width:\s*36px;[\s\S]*height:\s*36px;/);
    assert.match(STYLES_CSS, /\.np-row\s*\{\s*border-radius:\s*(?:1rem|var\(--dt-radius-md\));/);
});

test('Listening Stats pluralizes 1 play vs N plays and uses 4-column desktop KPI strip', () => {
    const start = SEARCH_JS.indexOf('const statsView = {');
    const end = SEARCH_JS.indexOf('render: async () => {', start);
    assert.ok(start >= 0 && end > start, 'statsView must exist in src/js/search.js');

    const container = { innerHTML: '' };
    const sandbox = {
        document: {
            getElementById: (id) => (id === 'stats-content' ? container : null)
        },
        state: { playHistory: [] },
        songStore: { add: () => 's_1' },
        ui: { isOfflineUnavailable: () => false, notDownloadedBadge: () => '' },
        utils: {
            escapeHtml: (s) => String(s ?? ''),
            parseDateInput: (d) => new Date(d)
        },
        FALLBACK_ART: 'DTunes.svg'
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(`${SEARCH_JS.slice(start, end)} }; globalThis.statsView = statsView;`, ctx);

    assert.equal(ctx.statsView.formatPlays(0), '0 plays');
    assert.equal(ctx.statsView.formatPlays(1), '1 play');
    assert.equal(ctx.statsView.formatPlays(5), '5 plays');

    ctx.statsView.renderCards(
        {
            totalPlays: 1,
            uniqueTracks: 1,
            totalDurationMs: 180000,
            topArtists: [['Radiohead', 1], ['Daft Punk', 3]],
            favArtist: 'Daft Punk',
            source: 'local'
        },
        [
            { id: '1', name: 'Weird Fishes', artist: 'Radiohead', play_count: 1 },
            { id: '2', name: 'Instant Crush', artist: 'Daft Punk', play_count: 3 }
        ],
        [
            { day: 'Mon', play_count: 1, total_duration_ms: 180000 },
            { day: 'Tue', play_count: 2, total_duration_ms: 360000 }
        ]
    );

    assert.match(container.innerHTML, /grid grid-cols-2 lg:grid-cols-4/);
    assert.match(container.innerHTML, />1 play</);
    assert.match(container.innerHTML, />3 plays</);
    assert.match(container.innerHTML, /1 play · 3 min/);
    assert.match(container.innerHTML, /2 plays · 6 min/);
    assert.doesNotMatch(container.innerHTML, /\b1 plays\b/);
});
