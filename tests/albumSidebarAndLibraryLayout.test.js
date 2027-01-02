const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach((c) => set.add(c)),
        remove: (...cls) => cls.forEach((c) => set.delete(c)),
        toggle: (cls, force) => {
            if (force === undefined) {
                if (set.has(cls)) {
                    set.delete(cls);
                    return false;
                }
                set.add(cls);
                return true;
            }
            if (force) set.add(cls);
            else set.delete(cls);
            return Boolean(force);
        },
        contains: (cls) => set.has(cls),
        values: () => Array.from(set),
    };
}

function loadUiObject(documentMock) {
    const src = read('src/js/ui.js');
    const context = {
        console,
        document: documentMock,
        window: {
            matchMedia: () => ({ matches: false }),
            addEventListener: () => {},
        },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        state: {
            playlists: {},
            savedAlbums: [],
            likedIds: [],
            likedArtists: [],
            history: [],
            queue: [],
            currentIndex: -1,
        },
        utils: { escapeHtml: (s) => String(s || ''), decodeHtml: (s) => String(s || '') },
        FALLBACK_ART: 'DTunes.svg',
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (fn) => fn(),
    };
    vm.createContext(context);
    vm.runInContext(`${src}\nthis.__ui = ui;`, context);
    return context.__ui;
}

test('Album hero card: compact desktop artwork cap, 2x2 secondary action grid, and consistent mobile/desktop alignment', () => {
    const html = read('index.html');
    const css = read('src/css/styles.css');

    const albumStart = html.indexOf('id="view-album"');
    const artistStart = html.indexOf('id="view-artist"');
    assert.ok(albumStart !== -1 && artistStart > albumStart, '#view-album section must exist');
    const albumHtml = html.slice(albumStart, artistStart);

    // Artwork container uses capped desktop dimensions
    assert.match(albumHtml, /class="album-hero-artwork[^"]*md:w-44 md:h-44 lg:w-48 lg:h-48 mx-auto/);
    assert.match(css, /\.album-hero-card\s+\.album-hero-artwork\s*\{[^}]*max-width:\s*192px[^}]*max-height:\s*192px/s);

    // Consistent mobile-centered / desktop-left alignment for title, artist, and meta
    assert.match(albumHtml, /class="marquee-container justify-center md:justify-start[^"]*"><h1[^>]*id="album-view-title"/);
    assert.match(albumHtml, /<button\s+type="button"\s+class="self-center md:self-start text-center md:text-left[^"]*"\s+id="album-view-artist"/);
    assert.match(albumHtml, /<p\s+class="w-full text-center md:text-left[^"]*"\s+id="album-view-meta"/);

    // Secondary buttons arranged in a 2x2 grid directly below #album-play-all
    const secondaryGridMatch = albumHtml.match(/<div class="album-secondary-actions grid grid-cols-2[^"]*">([\s\S]*?)<\/div>/);
    assert.ok(secondaryGridMatch, 'Secondary album actions must use a 2-column grid');
    const secondaryGrid = secondaryGridMatch[1];
    for (const id of ['album-save-btn', 'album-share-btn', 'album-play-next', 'album-add-queue']) {
        assert.ok(secondaryGrid.includes(`id="${id}"`), `2x2 secondary action grid must contain #${id}`);
    }
    assert.ok(
        albumHtml.indexOf('id="album-play-all"') < albumHtml.indexOf('album-secondary-actions'),
        '2x2 secondary action grid must appear below #album-play-all'
    );

    // Mobile touch target >= 40px on action controls and zero inline style attributes
    assert.match(secondaryGrid, /id="album-save-btn"[^>]*min-h-\[40px\]/);
    assert.match(secondaryGrid, /id="album-share-btn"[^>]*min-h-\[40px\]/);
    assert.match(secondaryGrid, /id="album-play-next"[^>]*min-h-\[40px\]/);
    assert.match(secondaryGrid, /id="album-add-queue"[^>]*min-h-\[40px\]/);
    assert.ok(!/style="/.test(albumHtml), '#view-album must not introduce inline style attributes');
});

test('Library hero: compact mobile layout, horizontal quick-actions strip, trailing fade mask, and auto-fit featured cards', () => {
    const html = read('index.html');
    const css = read('src/css/styles.css');

    const libStart = html.indexOf('id="view-library"');
    const libEnd = html.indexOf('id="library-tab-content-playlists"');
    assert.ok(libStart !== -1 && libEnd > libStart, '#view-library section must exist');
    const libHtml = html.slice(libStart, libEnd);

    // Single horizontal scroll strip for quick-action pills on mobile
    assert.match(libHtml, /id="library-quick-actions"[^>]*flex-nowrap md:flex-wrap overflow-x-auto/);
    // Compact mobile padding in CSS
    assert.match(css, /html\[data-ui-mode="mobile"\]\s+#view-library\s+\.library-hero\s*\{[^}]*padding:\s*0\.875rem\s*!important/s);
    // Trailing fade mask on #library-nav-tabs
    assert.match(css, /#library-nav-tabs\.has-trailing-fade\s*\{[^}]*mask-image:\s*linear-gradient/s);
    assert.match(css, /#library-nav-tabs:not\(\.is-scrolled-end\)\s*\{[^}]*mask-image:\s*linear-gradient/s);
    // Auto-fit featured cards grid on >= 640px
    assert.match(css, /#library-featured-cards\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(240px,\s*1fr\)\)/s);
    assert.ok(!/style="/.test(libHtml), '#view-library hero/featured markup must not introduce inline style attributes');
});

test('ui.switchLibraryTab scrolls the active .library-filter-tab into view and updates trailing fade', () => {
    const scrollCalls = [];
    const tabs = ['all', 'playlists', 'albums', 'liked', 'artists', 'downloads', 'history'].map((name) => ({
        getAttribute: (attr) => (attr === 'data-tab' ? name : null),
        classList: createClassList(name === 'all' ? ['library-filter-tab', 'is-active'] : ['library-filter-tab']),
        scrollIntoView: (opts) => scrollCalls.push({ tab: name, opts }),
    }));
    const navTabsEl = {
        classList: createClassList(),
        scrollWidth: 620,
        clientWidth: 340,
        scrollLeft: 0,
        addEventListener: () => {},
    };
    const panels = new Map(
        ['all', 'playlists', 'albums', 'liked', 'artists', 'downloads', 'history'].map((name) => [
            `library-tab-content-${name}`,
            { classList: createClassList(name === 'all' ? ['library-tab-panel'] : ['library-tab-panel', 'hidden']) },
        ])
    );

    const documentMock = {
        querySelectorAll: (sel) => {
            if (sel === '.library-filter-tab') return tabs;
            if (sel === '.library-tab-panel') return Array.from(panels.values());
            return [];
        },
        getElementById: (id) => {
            if (id === 'library-nav-tabs') return navTabsEl;
            return panels.get(id) || null;
        },
    };

    const ui = loadUiObject(documentMock);
    ui.isOfflinePlatformSupported = () => true;
    ui.renderLibrary = () => {};
    ui.updateLikedSongsDownloadUI = () => {};

    for (const target of ['artists', 'downloads', 'history']) {
        scrollCalls.length = 0;
        ui.switchLibraryTab(target);
        assert.equal(scrollCalls.length, 1, `Switching to ${target} must call scrollIntoView once`);
        assert.equal(scrollCalls[0].tab, target);
        assert.equal(scrollCalls[0].opts.inline, 'center');
        assert.equal(scrollCalls[0].opts.block, 'nearest');
    }

    assert.ok(navTabsEl.classList.contains('has-trailing-fade'), 'Overflowing nav tabs must show trailing fade');
    navTabsEl.scrollLeft = 280;
    ui.updateLibraryNavFade();
    assert.ok(!navTabsEl.classList.contains('has-trailing-fade'), 'Nav tabs scrolled to end must clear trailing fade');
    assert.ok(navTabsEl.classList.contains('is-scrolled-end'), 'Nav tabs scrolled to end must mark is-scrolled-end');
});

test('ui.applyOfflinePlatformVisibility balances #library-featured-cards columns when offline downloads are hidden', () => {
    const offlineTile = { classList: createClassList(['library-featured-tile']) };
    const featuredCards = { classList: createClassList(['grid', 'grid-cols-1', 'sm:grid-cols-2', 'lg:grid-cols-3']) };
    const navTabsEl = {
        classList: createClassList(),
        scrollWidth: 400,
        clientWidth: 400,
        scrollLeft: 0,
        addEventListener: () => {},
    };

    const documentMock = {
        querySelectorAll: (sel) => (sel === '[data-offline-feature="true"]' ? [offlineTile] : []),
        getElementById: (id) => {
            if (id === 'library-featured-cards') return featuredCards;
            if (id === 'library-nav-tabs') return navTabsEl;
            return null;
        },
    };

    const ui = loadUiObject(documentMock);
    ui.updatePlaylistDownloadUI = () => {};
    ui.updateAlbumDownloadUI = () => {};

    // Desktop web: offline unsupported -> 2 columns
    ui.isOfflinePlatformSupported = () => false;
    ui.applyOfflinePlatformVisibility();
    assert.ok(offlineTile.classList.contains('hidden'));
    assert.ok(featuredCards.classList.contains('lg:grid-cols-2'));
    assert.ok(!featuredCards.classList.contains('lg:grid-cols-3'));

    // Offline supported -> 3 columns
    ui.isOfflinePlatformSupported = () => true;
    ui.applyOfflinePlatformVisibility();
    assert.ok(!offlineTile.classList.contains('hidden'));
    assert.ok(featuredCards.classList.contains('lg:grid-cols-3'));
    assert.ok(!featuredCards.classList.contains('lg:grid-cols-2'));
});
