const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

const ROOT = path.resolve(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');
const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');

function createOrderedDomPair() {
    const viewHome = {
        id: 'view-home',
        children: [],
        insertBefore(node, refNode) {
            const existingIdx = this.children.indexOf(node);
            if (existingIdx !== -1) this.children.splice(existingIdx, 1);
            const refIdx = this.children.indexOf(refNode);
            if (refIdx === -1) this.children.push(node);
            else this.children.splice(refIdx, 0, node);
            node.parentNode = this;
            return node;
        }
    };
    const makeSection = (id) => ({
        id,
        parentNode: viewHome,
        get nextElementSibling() {
            const idx = viewHome.children.indexOf(this);
            return idx >= 0 && idx + 1 < viewHome.children.length ? viewHome.children[idx + 1] : null;
        }
    });
    const sectionTrending = makeSection('section-trending');
    const sectionAiHub = makeSection('section-ai-hub');
    viewHome.children.push(sectionTrending, sectionAiHub);
    return { viewHome, sectionTrending, sectionAiHub };
}

function loadStateRuntime(overrides = {}) {
    const env = createTestEnvironment();
    if (overrides.localStorageInit) {
        for (const [k, v] of Object.entries(overrides.localStorageInit)) {
            env.localStorage.setItem(k, v);
        }
    }

    const elements = new Map();
    const makeEl = (id, initialClasses = []) => {
        const classes = new Set(initialClasses);
        const listeners = {};
        const el = {
            id,
            textContent: '',
            innerHTML: '',
            value: '',
            src: '',
            referrerPolicy: '',
            style: {},
            dataset: {},
            classList: {
                add: (...cls) => cls.forEach((c) => classes.add(c)),
                remove: (...cls) => cls.forEach((c) => classes.delete(c)),
                contains: (c) => classes.has(c),
                toggle: (c, force) => {
                    if (typeof force === 'boolean') {
                        if (force) classes.add(c);
                        else classes.delete(c);
                        return force;
                    }
                    if (classes.has(c)) {
                        classes.delete(c);
                        return false;
                    }
                    classes.add(c);
                    return true;
                }
            },
            addEventListener: (evt, fn) => {
                listeners[evt] = listeners[evt] || [];
                listeners[evt].push(fn);
            },
            click: () => {
                (listeners.click || []).forEach((fn) => fn());
            },
            focus: () => {},
            setAttribute: () => {},
            removeAttribute: () => {}
        };
        elements.set(id, el);
        return el;
    };

    makeEl('wrapped-2026-banner', ['hidden']);
    makeEl('wrapped-2026-dismiss', []);
    makeEl('dd-signout-button', ['hidden']);
    makeEl('dd-signout-divider', ['hidden']);
    makeEl('dd-username', []);
    makeEl('dd-avatar-letter', []);
    makeEl('dverse-auth-button', []);
    makeEl('dverse-header-auth-button', ['hidden']);
    makeEl('header-avatar', []);
    makeEl('mobile-nav-avatar', []);
    makeEl('edit-username-input', []);
    makeEl('profile-modal', ['hidden']);
    makeEl('profile-dropdown', ['hidden']);
    makeEl('ai-hub-container', []);
    makeEl('player-footer', []);
    makeEl('p-title', []);
    makeEl('p-artist', []);
    makeEl('curr-art-img', []);

    const doc = {
        getElementById: (id) => elements.get(id) || null,
        documentElement: {
            getAttribute: () => null,
            setAttribute: () => {},
            removeAttribute: () => {}
        },
        body: {
            classList: {
                add: () => {},
                remove: () => {},
                toggle: () => {},
                contains: () => false
            }
        }
    };

    const audio = {
        paused: false,
        src: 'https://cdn.example.com/track.mp4',
        pause() { this.paused = true; },
        removeAttribute(attr) { if (attr === 'src') this.src = ''; },
        load() {}
    };

    const win = {
        location: { search: overrides.search || '', pathname: '/', origin: 'http://localhost:3000', href: 'http://localhost:3000/' },
        navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', onLine: true, maxTouchPoints: 0 },
        confirm: overrides.confirm || (() => true),
        addEventListener: () => {},
        matchMedia: () => ({ matches: false }),
        dverse: overrides.dverse || { isConfigured: true, signOut: async () => {} }
    };
    win.window = win;

    const uiStub = {
        updateProfileUI: () => {
            const displayName = context.window.state.username || 'Guest User';
            elements.get('dd-username').textContent = displayName;
            elements.get('dd-avatar-letter').textContent = displayName.charAt(0).toUpperCase() || 'G';
        },
        avatarFallback: () => 'data:image/svg+xml,fallback',
        renderPlaylists: () => {},
        renderLibraryLists: () => {},
        renderQueue: () => {},
        renderHistory: () => {},
        updatePlayBtn: () => {},
        setPlayerLoading: () => {},
        switchView: () => {},
        showToast: () => {}
    };

    const context = vm.createContext({
        window: win,
        document: doc,
        localStorage: env.localStorage,
        sessionStorage: env.sessionStorage,
        navigator: win.navigator,
        URLSearchParams,
        Date,
        Map,
        Set,
        JSON,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        Promise,
        setTimeout,
        clearTimeout,
        console: { log: () => {}, warn: () => {}, error: () => {} },
        FALLBACK_ART: 'DTunes.svg',
        audio,
        ui: uiStub,
        homeView: { renderRecentlyPlayed: () => {}, renderDiscoverSection: () => {} }
    });

    vm.runInContext(stateSource, context, { filename: 'state.js' });
    return { env, elements, audio, win, context };
}

test('Static HTML: #section-trending precedes #section-ai-hub, #dd-signout-button is hidden by default, and date-only Wrapped inline script is removed', () => {
    const trendingPos = indexHtml.indexOf('id="section-trending"');
    const aiHubPos = indexHtml.indexOf('id="section-ai-hub"');
    assert.ok(trendingPos !== -1 && aiHubPos !== -1, 'Both #section-trending and #section-ai-hub must exist');
    assert.ok(trendingPos < aiHubPos, '#section-trending must appear before #section-ai-hub for music-first guest Home');

    assert.ok(indexHtml.includes('id="dd-signout-button"'), 'Profile dropdown must identify Switch / Sign Out button');
    assert.match(indexHtml, /id="dd-signout-button"[^>]*class="[^"]*\bhidden\b/, '#dd-signout-button must be hidden by default');
    assert.ok(!indexHtml.includes('new Date(\'2026-12-01T00:00:00+05:30\')'), 'Date-only inline Wrapped script must be removed from index.html');
});

test('Signed-out vs Signed-in Home layout ordering and compact Daily Mixes sign-in strip', async () => {
    const env = createTestEnvironment();
    const { viewHome, sectionTrending, sectionAiHub } = createOrderedDomPair();
    const aiContainer = env.document.getElementById('ai-hub-container');
    const origGetEl = env.document.getElementById.bind(env.document);
    env.document.getElementById = (id) => {
        if (id === 'view-home') return viewHome;
        if (id === 'section-trending') return sectionTrending;
        if (id === 'section-ai-hub') return sectionAiHub;
        if (id === 'ai-hub-container') return aiContainer;
        return origGetEl(id);
    };

    let currentSession = null;
    env.window.dverse = { getSession: async () => currentSession };
    env.window.songStore = { add: () => {}, get: () => null, clear: () => {} };
    env.window.ai = {
        generateCustomPlaylists: async () => ([{
            categoryTitle: 'Evening Mix',
            title: 'Evening Mix',
            songs: [
                { title: 'Song A', artist: 'Artist A' },
                { title: 'Song B', artist: 'Artist B' }
            ]
        }])
    };

    const jiosaavnAPI = {
        searchSongs: async (query) => ([{
            id: query.includes('Song B') ? 's2' : 's1',
            name: query.includes('Song B') ? 'Song B' : 'Song A',
            artist: query.includes('Song B') ? 'Artist B' : 'Artist A',
            img: 'https://cdn.example.com/a.jpg',
            url: 'https://cdn.example.com/a.mp4'
        }])
    };
    env.window.jiosaavnAPI = jiosaavnAPI;

    const context = vm.createContext({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        console: { warn: () => {}, log: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON,
        Map,
        Date,
        Promise,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        FALLBACK_ART: 'DTunes.svg',
        state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [] },
        ui: { createCard: (s) => `<div class="scroll-card">${s.name}</div>` },
        utils: { escapeHtml: (s) => String(s ?? '') },
        player: { playDirect: () => {} },
        jiosaavnAPI
    });

    vm.runInContext(aiHubSource, context, { filename: 'ai-hub.js' });

    // Signed-out guest: playable mixes + compact guest sync banner rendered, no album marquee, Trending above AI Hub
    await context.window.aiHome.renderAIHome(false);
    assert.ok(aiContainer.innerHTML.includes('data-guest-sync-banner="true"'), 'Compact guest sync banner must render');
    assert.ok(aiContainer.innerHTML.includes('Evening Mix'), 'Playable guest Daily Mixes must render');
    assert.ok(!aiContainer.innerHTML.includes('signin-art-marquee'), 'Tall album marquee must be removed');
    assert.deepEqual(viewHome.children.map((c) => c.id), ['section-trending', 'section-ai-hub']);

    // Signed-in user: AI Hub promoted above Trending Right Now and guest banner hidden
    currentSession = { user: { id: 'u-123' } };
    await context.window.aiHome.renderAIHome(true);
    assert.ok(!aiContainer.innerHTML.includes('data-guest-sync-banner="true"'), 'Guest sync banner must be hidden when signed in');
    assert.deepEqual(viewHome.children.map((c) => c.id), ['section-ai-hub', 'section-trending']);
});

test('Wrapped 2026 banner eligibility controller enforces session, listening history, season, dismissal, and ?wrapped=1 override', () => {
    const inSeasonDate = new Date('2026-12-16T12:00:00+05:30');
    const outOfSeasonDate = new Date('2026-08-15T12:00:00+05:30');
    const { env, elements, context } = loadStateRuntime();
    const { cloudLibrary, state } = context.window;
    const banner = elements.get('wrapped-2026-banner');

    // 1. Signed-out guest in season (even with local plays) -> hidden
    cloudLibrary.session = null;
    state.playHistory = [{ id: 't1', title: 'Local Song', played_at: '2026-12-10T10:00:00Z' }];
    assert.equal(cloudLibrary.updateWrappedBannerVisibility(inSeasonDate), false);
    assert.equal(banner.classList.contains('hidden'), true);

    // 2. Signed-in user with zero plays -> hidden
    cloudLibrary.session = { user: { id: 'u1', email: 'a@example.com' } };
    state.playHistory = [];
    assert.equal(cloudLibrary.updateWrappedBannerVisibility(inSeasonDate), false);
    assert.equal(banner.classList.contains('hidden'), true);

    // 3. Signed-in user with only 2025 plays -> hidden
    state.playHistory = [{ id: 't0', title: 'Old Song', played_at: '2025-11-01T10:00:00Z' }];
    assert.equal(cloudLibrary.updateWrappedBannerVisibility(inSeasonDate), false);
    assert.equal(banner.classList.contains('hidden'), true);

    // 4. Signed-in user with 2026 plays out of season -> hidden
    state.playHistory = [{ id: 't1', title: 'Hit 2026', played_at: '2026-10-10T10:00:00Z' }];
    assert.equal(cloudLibrary.updateWrappedBannerVisibility(outOfSeasonDate), false);
    assert.equal(banner.classList.contains('hidden'), true);

    // 5. Signed-in user with 2026 plays in season -> shown
    assert.equal(cloudLibrary.updateWrappedBannerVisibility(inSeasonDate), true);
    assert.equal(banner.classList.contains('hidden'), false);

    // 6. Clicking dismiss hides banner and persists dtunes_wrapped_2026_dismissed
    elements.get('wrapped-2026-dismiss').click();
    assert.equal(banner.classList.contains('hidden'), true);
    assert.equal(env.localStorage.getItem('dtunes_wrapped_2026_dismissed'), 'true');
    assert.equal(cloudLibrary.updateWrappedBannerVisibility(inSeasonDate), false);

    // 7. ?wrapped=1 debug override forces banner visible even when signed out & dismissed
    const forced = loadStateRuntime({
        search: '?wrapped=1',
        localStorageInit: { dtunes_wrapped_2026_dismissed: 'true' }
    });
    forced.context.window.cloudLibrary.session = null;
    assert.equal(forced.context.window.cloudLibrary.updateWrappedBannerVisibility(outOfSeasonDate), true);
    assert.equal(forced.elements.get('wrapped-2026-banner').classList.contains('hidden'), false);
});

test('Guest display name persists across reloads, stays isolated from cloud sign-in, and #dd-signout-button toggles with session', () => {
    // Save guest name via ui.saveProfile
    const { env, elements, context } = loadStateRuntime();
    const uiContext = vm.createContext({
        window: context.window,
        document: { getElementById: (id) => elements.get(id) || null, documentElement: { setAttribute: () => {}, removeAttribute: () => {} } },
        localStorage: env.localStorage,
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout,
        clearTimeout,
        JSON,
        Map,
        Set,
        Date,
        Promise,
        Array,
        Object,
        String,
        Number,
        Math,
        RegExp,
        Error,
        FALLBACK_ART: 'DTunes.svg',
        state: context.window.state,
        songStore: { add: () => {}, get: () => null, clear: () => {} },
        utils: { escapeHtml: (s) => String(s ?? ''), escapeJs: (s) => String(s ?? '') },
        deviceMode: { isMobileUI: () => false },
        player: { likeSong: () => {}, addNext: () => {}, addToQueue: () => {} }
    });
    vm.runInContext(uiSource, uiContext, { filename: 'ui.js' });

    elements.get('edit-username-input').value = 'Aarav';
    uiContext.window.ui.saveProfile();
    assert.equal(env.localStorage.getItem('dtunes_guest_username'), 'Aarav');
    assert.equal(elements.get('dd-username').textContent, 'Aarav');

    // Simulate reload while signed out
    const reloaded = loadStateRuntime({
        localStorageInit: {
            dtunes_guest_username: env.localStorage.getItem('dtunes_guest_username'),
            username: env.localStorage.getItem('username')
        }
    });
    reloaded.context.window.cloudLibrary.session = null;
    reloaded.context.window.cloudLibrary.updateUI();

    assert.equal(reloaded.context.window.state.username, 'Aarav', 'Reloaded guest username must remain Aarav');
    assert.equal(reloaded.elements.get('dd-username').textContent, 'Aarav');
    assert.equal(reloaded.elements.get('dd-signout-button').classList.contains('hidden'), true, 'Switch / Sign Out must be hidden when signed out');
    assert.equal(reloaded.elements.get('dd-signout-divider').classList.contains('hidden'), true, 'Sign-out divider must be hidden when signed out');

    // Simulate sign-in: Google/D'Verse identity must not be overwritten by guest display name, and Switch / Sign Out appears
    reloaded.context.window.cloudLibrary.session = {
        user: { id: 'cloud-1', email: 'priya@example.com', user_metadata: { full_name: 'Priya Sharma' } }
    };
    reloaded.context.window.cloudLibrary.updateUI();
    assert.equal(reloaded.context.window.state.username, 'Priya Sharma');
    assert.equal(reloaded.elements.get('dd-username').textContent, 'Priya Sharma');
    assert.equal(reloaded.elements.get('dd-signout-button').classList.contains('hidden'), false, 'Switch / Sign Out must be visible when signed in');
});

test('cloudLibrary.signOutAndPurgeAll prompts for confirmation; canceling preserves playback and localStorage', async () => {
    let confirmCalls = 0;
    let shouldConfirm = false;
    const { env, audio, context } = loadStateRuntime({
        localStorageInit: { likedIds: '["song1"]', username: 'Priya Sharma' },
        confirm: () => {
            confirmCalls += 1;
            return shouldConfirm;
        }
    });
    const { cloudLibrary, state } = context.window;
    cloudLibrary.session = { user: { id: 'cloud-1', email: 'priya@example.com' } };
    state.playing = true;
    state.likedIds = ['song1'];

    // Cancel sign-out
    const canceled = await cloudLibrary.signOutAndPurgeAll();
    assert.equal(canceled, false);
    assert.equal(confirmCalls, 1);
    assert.equal(audio.paused, false, 'Canceling must not pause playback');
    assert.equal(audio.src, 'https://cdn.example.com/track.mp4', 'Canceling must not clear audio src');
    assert.equal(env.localStorage.getItem('likedIds'), '["song1"]', 'Canceling must preserve localStorage');
    assert.ok(cloudLibrary.session, 'Canceling must keep session intact');

    // Confirm sign-out
    shouldConfirm = true;
    await cloudLibrary.signOutAndPurgeAll();
    assert.equal(confirmCalls, 2);
    assert.equal(audio.paused, true, 'Confirming must pause playback');
    assert.equal(audio.src, '', 'Confirming must detach audio src');
    assert.equal(env.localStorage.getItem('likedIds'), null, 'Confirming must purge localStorage');
    assert.equal(cloudLibrary.session, null, 'Confirming must clear session');
});
