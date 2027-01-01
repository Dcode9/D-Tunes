const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Mobile Mezzotint CSS: expanded player fixes Beta 1.4.5 DOM drift and ordering', () => {
    const css = read('src/css/styles.css');
    const ios = read('src/css/glass-ios.css');

    // Legacy nth-child(3) display:none rule that hid seekbar/prev/next must be gone
    assert.ok(
        !css.includes('body.mobile-player-open #player-card > div:nth-child(3)'),
        'Broken legacy nth-child(3) rule hiding #player-center-group must be removed'
    );

    // Collapsed mobile player must strictly hide desktop #player-card
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body:not\(\.mobile-player-open\)\s+#player-card\s*\{\s*display:\s*none\s*!important;/,
        'Collapsed mobile state must hide #player-card with !important'
    );
    assert.match(
        ios,
        /html\[data-os="ios"\]\[data-ui-mode="mobile"\]\s+body:not\(\.mobile-player-open\)\s+#player-card\s*\{\s*display:\s*none\s*!important;/,
        'iOS stylesheet must also hide #player-card when collapsed'
    );

    // Compact row must stack vertically in expanded mobile player so track meta stays on-screen
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#info-island-compact-row\s*\{[^}]*flex-direction:\s*column\s*!important/s,
        'Expanded mobile player must stack #info-island-compact-row vertically'
    );

    // Expanded album art must be a rounded square (not a circle inside a square)
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#album-art-wrapper\s+img[\s\S]*?border-radius:\s*(?:26px|var\(--dt-radius-xl\))\s*!important/,
        'Expanded mobile album art image must use rounded-square corners (26px or var(--dt-radius-xl))'
    );

    // #player-card must use CSS Grid with order: 10 so controls stay pinned at the bottom on all tabs (including Lyrics)
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#player-card\s*\{[^}]*display:\s*grid\s*!important/s,
        'Expanded mobile #player-card must use grid layout'
    );
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#player-card\s*\{[^}]*order:\s*10\s*!important/s,
        'Expanded mobile #player-card must have order: 10 so it stays below Lyrics'
    );

    // Desktop sidebar shift must not run on mobile
    assert.match(
        css,
        /html\[data-ui-mode="desktop"\]\s+body\.queue-sidebar-active\s+\.home-signin-banner-btn/,
        'queue-sidebar-active translateX shift must be scoped to desktop'
    );
});

test('Mobile Mezzotint CSS: floating optical chrome, playlist cards, recent search pills & bottom sheet', () => {
    const css = read('src/css/styles.css');

    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+header\.glass-panel\s*\{[^}]*overflow:\s*hidden\s*!important/s,
        'Mobile header must clip backdrop-filter to prevent WebKit square blur bleed'
    );
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+#mobile-nav\s*\{[^}]*border-radius:\s*(?:24px|var\(--dt-radius-lg\));[^}]*background:\s*var\(--mezzotint-bg\)\s*!important/s,
        'Mobile bottom nav must use floating Mezzotint dock with 24px radius'
    );
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+#context-menu\s*\{[^}]*bottom:\s*calc\(10px\s*\+\s*env\(safe-area-inset-bottom\)\)\s*!important[^}]*z-index:\s*350\s*!important/s,
        'Mobile context menu must render as a bottom action sheet above the player'
    );
    assert.ok(css.includes('.pl-card {'), 'Redesigned Mezzotint playlist cards must be styled');
    assert.ok(css.includes('.recent-search-pill {'), 'Redesigned Mezzotint recent search pills must be styled');
});

test('Mobile JS & HTML: playlist cards, recent searches, lyrics tab sync, back buttons & SW cache bump', () => {
    const ui = read('src/js/ui.js');
    const search = read('src/js/search.js');
    const lyrics = read('src/js/lyrics.js');
    const cm = read('src/js/context-menu.js');
    const html = read('index.html');
    const sw = read('sw.js');

    assert.ok(ui.includes('pl-card pl-action-card pl-action-card--${mod}'), 'ui.js must render the playlist action cards');
    assert.ok(ui.includes('scroll-card sc-card group relative flex flex-col overflow-hidden'), 'user playlist cards must be the song card itself');
    assert.ok(html.includes('id="playlists-grid" class="horizontal-scroll'), 'the playlist shelf must scroll like the songs rows');
    assert.ok(search.includes('recent-search-pill'), 'search.js must render Mezzotint pill rows for recent searches');
    assert.ok(ui.includes('syncMobilePlayerTabs:'), 'ui.js must expose syncMobilePlayerTabs');
    assert.ok(ui.includes("if (isMobile && !document.body.classList.contains('mobile-player-open'))"), 'toggleSongDetails must open expanded player on mobile mini-player tap');
    assert.ok(ui.includes('ui.toggleMobilePlayer(willExpand);'), 'toggleFullscreenPlayer must delegate to toggleMobilePlayer on mobile');

    assert.ok(lyrics.includes("mobileTabLyrics.classList.toggle('lyrics-unavailable', !available)"), 'lyrics.js must toggle mobile lyrics tab availability');
    assert.ok(lyrics.includes('ui.syncMobilePlayerTabs()'), 'lyrics.js must resync mobile segmented tab count');

    assert.ok(cm.includes("document.body.classList.add('mobile-context-open')"), 'context-menu.js must activate mobile bottom sheet backdrop');

    const css = read('src/css/styles.css');
    assert.match(html, /id="view-playlist"[\s\S]*?data-action="ui\.goBack"[^>]*aria-label="Go back"/, 'Playlist view must expose a mobile-visible Back button');
    assert.ok(html.includes('aria-label="Go back"'), 'Album view must expose a mobile-visible Back button');
    assert.ok(css.includes('--seg-count: 3;'), 'Mobile player tabs must default to 3 visible tabs before lyrics load');
    assert.match(sw, /const VERSION = 'dtunes-shell-v\d+\.\d+\.\d+(?:-[a-z0-9]+)*';/, 'Service worker shell cache version must follow dtunes-shell-v* format');
});

test('Mobile Motion & Search Cleanup: sliding dock pill, FLIP player morph & clean search header', () => {
    const css = read('src/css/styles.css');
    const ui = read('src/js/ui.js');
    const html = read('index.html');

    assert.ok(html.includes('id="mobile-nav-indicator"'), 'Bottom dock must include sliding glass indicator element');
    assert.ok(css.includes('translate3d(calc(var(--nav-index, 0) * 100%), 0, 0)'), 'Bottom dock indicator must glide smoothly via --nav-index');
    assert.ok(ui.includes("nav.style.setProperty('--nav-index'"), 'setMobileNavActive must update --nav-index');

    assert.ok(ui.includes("footer.style.transform = 'translate3d(0, 100%, 0)'"), 'toggleMobilePlayer must use GPU-only translate3d sheet transition');
    assert.ok(css.includes('backdrop-filter: none !important;'), 'Expanded opaque mobile player sheet must disable backdrop-filter to stay 60/120fps on iOS');

    assert.ok(css.includes('html[data-ui-mode="mobile"] #search-view-header'), 'Redundant Search title and Report row must be hidden on mobile');
    assert.ok(html.includes('id="search-history-section"') && html.indexOf('id="btn-clear-search-history"') > html.indexOf('id="search-history-section"'), 'Clear History button must live in the Recent Searches header row');
});

test('Mobile Quick Search, Mezzotint Album View & Playlist Creator Redesign', () => {
    const css = read('src/css/styles.css');
    const html = read('index.html');
    const search = read('src/js/search.js');
    const ui = read('src/js/ui.js');

    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-search-open\s+#search-shell\s*\{[^}]*overflow:\s*visible\s*!important/s,
        'Mobile search shell must set overflow: visible when open so quick search dropdown is not clipped'
    );
    assert.ok(search.includes('quick-search-all-btn'), 'Quick search must include a See all results action button');
    assert.ok(html.includes('class="album-hero-card'), 'Album detail view must use Mezzotint album-hero-card');
    assert.ok(ui.includes("document.getElementById('album-hero-ambient')"), 'openAlbum must sync ambient album backdrop');
    assert.ok(html.includes('mezzotint-modal-card') && html.includes('id="playlist-modal"'), 'Playlist creator modal must use Mezzotint modal card');
});

test('Android mobile browsers receive the liquid glass mobile redesign', () => {
    const html = read('index.html');
    const boot = read('src/js/boot.js');
    const glass = read('src/css/glass-ios.css');
    const sw = read('sw.js');

    assert.ok(html.includes('src="src/js/boot.js'), 'index.html must load external boot.js');
    assert.ok(boot.includes("var isAndroid = /Android/i.test(ua);"), 'boot.js must detect Android user agents');
    assert.ok(boot.includes("document.documentElement.setAttribute('data-os', 'android')"), 'boot.js must set data-os=android for Android browsers');
    assert.ok(glass.includes('html[data-os="android"][data-ui-mode="mobile"] header.glass-panel'), 'glass-ios.css must style floating header for Android mobile browsers');
    assert.ok(glass.includes('html[data-os="android"][data-ui-mode="mobile"] #mobile-nav'), 'glass-ios.css must style floating bottom dock for Android mobile browsers');
    assert.ok(glass.includes('html[data-os="android"][data-ui-mode="mobile"] #player-card'), 'glass-ios.css must style floating mini-player card for Android mobile browsers');
    assert.ok(/['"]\/dist\/glass-ios(?:\.[a-f0-9]{8,})?\.min\.css['"]/.test(sw) || sw.includes("'/src/css/glass-ios.css'"), 'sw.js must precache glass-ios.css');
});

test('Mobile Quick Search Dropdown: clips overflow above keyboard-docked MZB mini-player and keeps bottom dock pinned', () => {
    const css = read('src/css/styles.css');
    const glass = read('src/css/glass-ios.css');
    const ui = read('src/js/ui.js');

    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-search-open\s+#search-dropdown\s*\{[^}]*overflow:\s*hidden\s*!important/s,
        'Mobile search dropdown wrapper must clip overflow to its rounded frame'
    );
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-search-open\s+#search-dropdown\s+\.search-results-content\s*\{[^}]*overflow-y:\s*auto\s*!important/s,
        'Mobile search results container must override desktop overflow: visible !important with overflow-y: auto !important'
    );
    assert.match(
        css,
        /body\.mobile-search-open\.mobile-keyboard-open\s+#search-dropdown\s+\.search-results-content\s*\{[^}]*--mobile-visual-height/s,
        'Quick search dropdown must reserve space for the keyboard-docked mini-player so they never overlap'
    );
    assert.match(
        glass,
        /body\.mobile-keyboard-open:not\(\.mobile-player-open\)\s+#player-footer:not\(\.opacity-0\)\s*\{[^}]*transform:\s*none\s*!important/s,
        'iOS/Android MZB mini-player above keyboard must avoid ancestor transforms so backdrop-filter stays active'
    );
    assert.ok(
        !css.includes('body.mobile-search-open #mobile-nav,\nhtml[data-ui-mode="mobile"] body.mobile-keyboard-open #mobile-nav'),
        'Bottom navigation dock must stay pinned at the bottom during search/keyboard'
    );
    assert.ok(
        ui.includes("'--mobile-visual-height'"),
        'ui.js must expose --mobile-visual-height from VisualViewport for exact keyboard-aware dropdown height'
    );
});

test('Viewport scaling (WCAG 2.2 SC 1.4.4): no public HTML page locks zoom and mobile inputs keep 16px floor', () => {
    const { PUBLIC_STATIC_FILES, PUBLIC_STATIC_DIRS } = require('../lib/staticAllowlist');
    const htmlFiles = [];

    for (const file of PUBLIC_STATIC_FILES) {
        if (file.endsWith('.html')) {
            const full = path.join(ROOT, file);
            if (fs.existsSync(full)) htmlFiles.push(file);
        }
    }

    const walkHtml = (relDir) => {
        const fullDir = path.join(ROOT, relDir);
        if (!fs.existsSync(fullDir)) return;
        for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
            const childRel = `${relDir}/${entry.name}`;
            if (entry.isDirectory()) walkHtml(childRel);
            else if (entry.isFile() && entry.name.endsWith('.html')) htmlFiles.push(childRel);
        }
    };

    for (const dir of PUBLIC_STATIC_DIRS) {
        if (dir === 'dist') continue;
        walkHtml(dir);
    }

    assert.ok(htmlFiles.includes('index.html'), 'index.html must be scanned');
    assert.ok(htmlFiles.includes('auth.html'), 'auth.html must be scanned');
    assert.ok(htmlFiles.includes('auth/index.html'), 'auth/index.html must be scanned');

    for (const relPath of htmlFiles) {
        const content = read(relPath);
        const metaTags = content.match(/<meta\b[^>]*name=["']viewport["'][^>]*>/gi) || [];
        for (const tag of metaTags) {
            const contentMatch = tag.match(/content=["']([^"']+)["']/i);
            assert.ok(contentMatch, `${relPath} viewport meta tag must declare content attribute`);
            const vp = contentMatch[1];
            assert.ok(!/user-scalable\s*=\s*(no|0)\b/i.test(vp), `${relPath} must not disable user-scalable zoom: ${vp}`);
            const maxScaleMatch = vp.match(/maximum-scale\s*=\s*([0-9.]+)/i);
            if (maxScaleMatch) {
                assert.ok(
                    parseFloat(maxScaleMatch[1]) >= 2,
                    `${relPath} must not set maximum-scale below 2 (got ${maxScaleMatch[1]})`
                );
            }
        }
    }

    const indexHtml = read('index.html');
    assert.match(
        indexHtml,
        /<meta\s+name="viewport"\s+content="[^"]*interactive-widget=resizes-content[^"]*"/i,
        'index.html must preserve interactive-widget=resizes-content'
    );

    const css = read('src/css/styles.css');
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+input\[type="text"\][\s\S]*?\.search-input[\s\S]*?font-size:\s*max\(1rem,\s*16px\);/,
        'styles.css must set a 16px mobile input font-size floor to prevent iOS Safari focus auto-zoom'
    );
});

test('Shared Mezzotint modal card and equalizer band alignment & mobile scroll affordance', () => {
    const css = read('src/css/styles.css');

    // Unified .mezzotint-modal-card replaces legacy #changelog-modal .changelog-glass-card
    assert.ok(
        !css.includes('#changelog-modal .changelog-glass-card'),
        '.changelog-glass-card must not be scoped exclusively to #changelog-modal'
    );
    assert.match(
        css,
        /(?:^|\n)\.mezzotint-modal-card\s*\{[^}]*border-radius:/s,
        'Unscoped .mezzotint-modal-card must provide dark glass fill and border radius'
    );
    assert.match(
        css,
        /(?:^|\n)\.mezzotint-modal-card::before\s*\{[^}]*var\(--mezzotint-grain-overlay\)/s,
        'Unscoped .mezzotint-modal-card::before must provide the Mezzotint grain overlay'
    );
    assert.match(
        css,
        /(?:^|\n)\.mezzotint-modal-card\s*>\s*\*\s*\{[^}]*z-index:\s*2;/s,
        'Unscoped .mezzotint-modal-card > * must keep card content above the grain overlay'
    );

    // Equalizer bands must align from the top and prevent sublabel line wrapping (e.g. SUB-BASS)
    assert.match(
        css,
        /\.eq-bands\s*\{[^}]*align-items:\s*start;/s,
        '.eq-bands must use align-items: start so all 10 sliders stay level'
    );
    assert.match(
        css,
        /\.eq-sublabel\s*\{[^}]*white-space:\s*nowrap;/s,
        '.eq-sublabel must set white-space: nowrap so SUB-BASS does not wrap'
    );

    // Mobile equalizer decks (modal and settings) must provide a horizontal scroll cue and snap behavior
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+#equalizer-modal\s+\.eq-bands,\s*html\[data-ui-mode="mobile"\]\s+#view-settings\s+\.eq-bands\s*\{[^}]*scroll-snap-type:\s*x\s+proximity;[^}]*mask-image:\s*linear-gradient/s,
        'Mobile .eq-bands in #equalizer-modal and #view-settings must define horizontal scroll snapping and a scroll cue mask'
    );
});

test('Mobile Player Selectors & Timestamps: uses data-action selector and shows seekbar timestamps', () => {
    const css = read('src/css/styles.css');
    const ios = read('src/css/glass-ios.css');

    // No stale onclick selectors for player.togglePlay may remain in either stylesheet
    assert.ok(
        !css.includes('button[onclick*="player.togglePlay"]'),
        'styles.css must not contain stale button[onclick*="player.togglePlay"] selectors'
    );
    assert.ok(
        !ios.includes('button[onclick*="player.togglePlay"]'),
        'glass-ios.css must not contain stale button[onclick*="player.togglePlay"] selectors'
    );

    // Mini-player play button must be hidden when expanded player is open
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#info-island\s+button\[data-action="player\.togglePlay"\]\s*\{\s*display:\s*none\s*!important;/,
        'Expanded mobile player must hide the mini-player data-action play button'
    );

    // Collapsed mini-player play button must use high-contrast icon color on default mobile and white pill on iOS/Android
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body:not\(\.mobile-player-open\)\s+#info-island\s+button\[data-action="player\.togglePlay"\]\s*\{[^}]*color:\s*(?:#ffffff|var\(--dt-text\))\s*!important/s,
        'Collapsed default mobile mini-player play button must set high-contrast white icon color'
    );
    assert.match(
        ios,
        /html\[data-os="android"\]\[data-ui-mode="mobile"\]\s+body:not\(\.mobile-player-open\)\s+#info-island\s+button\[data-action="player\.togglePlay"\],\s*html\[data-os="ios"\]\[data-ui-mode="mobile"\]\s+body:not\(\.mobile-player-open\)\s+#info-island\s+button\[data-action="player\.togglePlay"\]\s*\{[^}]*background:\s*#ffffff\s*!important/s,
        'iOS/Android glass stylesheet must style the collapsed data-action mini-player play button'
    );

    // Expanded mobile player must NOT hide #seek-current-time or #seek-duration-time
    assert.doesNotMatch(
        css,
        /body\.mobile-player-open\s+#seek-current-time[^{]*\{\s*display:\s*none\s*!important/,
        'Expanded mobile player must not hide #seek-current-time'
    );
    assert.doesNotMatch(
        css,
        /body\.mobile-player-open\s+#seek-duration-time[^{]*\{\s*display:\s*none\s*!important/,
        'Expanded mobile player must not hide #seek-duration-time'
    );

    // Expanded mobile player must display timestamps flanking the seekbar with tabular numerals and nowrap
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#seek-current-time,\s*html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#seek-duration-time\s*\{[^}]*white-space:\s*nowrap\s*!important[^}]*font-variant-numeric:\s*tabular-nums\s*!important/s,
        'Expanded mobile seekbar timestamps must use nowrap and tabular-nums'
    );
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#seek-bar-container\s*\{[^}]*grid-column:\s*2\s*\/\s*5\s*!important/s,
        'Expanded mobile seekbar must sit between elapsed and total timestamp columns'
    );
});

test('Mobile mini-player play button CSS selectors target data-action="player.togglePlay"', () => {
    const css = read('src/css/styles.css');
    const glass = read('src/css/glass-ios.css');
    const html = read('index.html');

    assert.ok(
        html.includes('data-action="player.togglePlay"'),
        'index.html must wire the mobile mini-player play button with data-action="player.togglePlay"'
    );
    assert.ok(
        !css.includes('button[onclick*="player.togglePlay"]'),
        'styles.css must not contain stale button[onclick*="player.togglePlay"] selectors'
    );
    assert.ok(
        !glass.includes('button[onclick*="player.togglePlay"]'),
        'glass-ios.css must not contain stale button[onclick*="player.togglePlay"] selectors'
    );

    const styleMatches = css.match(/#info-island button\[data-action="player\.togglePlay"\]/g) || [];
    assert.equal(styleMatches.length, 5, 'styles.css must contain all 5 updated mobile play button selectors');

    const glassMatches = glass.match(/#info-island button\[data-action="player\.togglePlay"\]/g) || [];
    assert.equal(glassMatches.length, 6, 'glass-ios.css must contain all 6 updated Android/iOS mobile play button selectors');

    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#info-island\s+button\[data-action="player\.togglePlay"\]\s*\{\s*display:\s*none\s*!important;/,
        'Expanded mobile player must hide the mini-player play button via data-action selector'
    );
});
test('Song and playlist cards place action buttons in an in-flow .sc-actions footer row with >=36px mobile touch targets', () => {
    const css = read('src/css/styles.css');
    const ui = read('src/js/ui.js');

    // ui.js wraps both playlist card menu button and ui.createCard action buttons in .sc-actions
    const scActionsMatches = ui.match(/<div class="sc-actions">/g) || [];
    assert.ok(
        scActionsMatches.length >= 2,
        'ui.js must wrap card action buttons in .sc-actions for both playlist cards and ui.createCard'
    );

    // .sc-meta uses vertical flex layout so titles/artists span full card width above .sc-actions
    assert.match(
        css,
        /\.sc-meta\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*0\.45rem;/s,
        '.sc-meta must use vertical flex column layout with gap'
    );
    assert.match(
        css,
        /\.sc-actions\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*3;[^}]*display:\s*flex;[^}]*justify-content:\s*flex-end;/s,
        '.sc-actions must be a right-aligned in-flow flex row above stretched card buttons'
    );

    // Desktop button sizes are 32x32px and not absolutely positioned
    assert.match(
        css,
        /\.scroll-card-menu-btn\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px;/s,
        '.scroll-card-menu-btn must be 32x32px on desktop'
    );
    assert.match(
        css,
        /\.sc-menu-btn\s*\{[^}]*position:\s*relative;[^}]*width:\s*32px;[^}]*height:\s*32px;/s,
        '.sc-menu-btn must be in-flow and 32x32px on desktop'
    );
    assert.match(
        css,
        /\.sc-like-btn\s*\{[^}]*position:\s*relative;[^}]*width:\s*32px;[^}]*height:\s*32px;/s,
        '.sc-like-btn must be in-flow and 32x32px on desktop'
    );

    // Mobile/touch rules remove the 2.35rem right-padding workaround and enlarge buttons to 36x36px
    assert.ok(
        !css.includes('padding: 0.62rem 2.35rem 0.75rem 0.75rem'),
        'Old 2.35rem right-padding workaround on mobile .sc-meta must be removed'
    );
    assert.match(
        css,
        /@media\s*\(hover:\s*none\)\s*\{[\s\S]*?(?:\.sc-menu-btn,\s*\.sc-like-btn|\.sc-like-btn,\s*\.sc-menu-btn)\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px;/s,
        '@media (hover: none) must size .sc-menu-btn and .sc-like-btn to 36x36px'
    );
    assert.match(
        css,
        /html\[data-ui-mode="mobile"\]\s+\.sc-menu-btn,\s*html\[data-ui-mode="mobile"\]\s+\.sc-like-btn\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px;/s,
        'html[data-ui-mode="mobile"] must size .sc-menu-btn and .sc-like-btn to 36x36px'
    );

    // Shelf alignment rule is preserved
    assert.ok(
        css.includes('.sc-card .sc-meta { margin-top: auto; }'),
        '.sc-card .sc-meta { margin-top: auto; } must be preserved for uniform shelf heights'
    );
});

