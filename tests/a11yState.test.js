const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { MockElement, createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');
const A11Y_SRC = fs.readFileSync(path.join(ROOT, 'src/js/a11y-state.js'), 'utf8');
const UTILS_SRC = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
const UI_SRC = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
const PLAYER_SRC = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'src/js/main.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const STYLES_CSS = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
const BUILD_SCRIPT = fs.readFileSync(path.join(ROOT, 'scripts/build-web.mjs'), 'utf8');

const a11yState = require('../src/js/a11y-state.js');

function makeButton(id, attrs = {}) {
    const el = new MockElement('button', id);
    for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, v);
    }
    return el;
}

function createUiRuntime() {
    const env = createTestEnvironment();
    const { document, window, localStorage, navigator, audio } = env;

    const elements = new Map();
    const register = (el) => {
        if (el.id) elements.set(el.id, el);
        document.body.appendChild(el);
        return el;
    };

    // Playback toggles
    const btnShuffle = register(makeButton('btn-shuffle', { class: 'control-icon-btn', 'aria-label': 'Shuffle', 'aria-pressed': 'false' }));
    const fsBtnShuffle = register(makeButton('fs-btn-shuffle', { class: 'control-icon-btn', 'aria-label': 'Shuffle', 'aria-pressed': 'false' }));
    const btnRepeat = register(makeButton('btn-repeat', { class: 'control-icon-btn', 'aria-label': 'Repeat: Off', 'aria-pressed': 'false' }));
    const fsBtnRepeat = register(makeButton('fs-btn-repeat', { class: 'control-icon-btn', 'aria-label': 'Repeat: Off', 'aria-pressed': 'false' }));
    const likeBtn = register(makeButton('p-like-btn', { class: 'np-like', 'aria-label': 'Like song', 'aria-pressed': 'false' }));
    const pTitle = register(new MockElement('h3', 'p-title'));
    const pArtist = register(new MockElement('p', 'p-artist'));
    const currArtImg = register(new MockElement('img', 'curr-art-img'));

    // Mobile pill play button
    const mobilePillPlayBtn = register(makeButton('btn-mobile-play', { 'aria-label': 'Play' }));
    const mIconPlay = new MockElement('span', 'm-icon-play');
    const mIconPause = new MockElement('span', 'm-icon-pause');
    mobilePillPlayBtn.appendChild(mIconPlay);
    mobilePillPlayBtn.appendChild(mIconPause);
    elements.set('m-icon-play', mIconPlay);
    elements.set('m-icon-pause', mIconPause);

    // Volume / Mute controls
    const btnMute = register(makeButton('btn-volume-mute', { class: 'control-icon-btn', 'aria-label': 'Mute', 'aria-pressed': 'false' }));
    const volSlider = register(new MockElement('input', 'volume-slider'));
    const volFill = register(new MockElement('div', 'volume-fill'));
    const volEdge = register(new MockElement('div', 'volume-edge-marker'));

    // Disclosure triggers & panels
    const btnHeaderAvatar = register(makeButton('btn-header-avatar', { 'aria-expanded': 'false', 'aria-controls': 'profile-dropdown', 'aria-haspopup': 'menu' }));
    const profileDropdown = register(new MockElement('div', 'profile-dropdown'));
    profileDropdown.classList.add('hidden');

    const btnEqualizer = register(makeButton('btn-equalizer', { 'aria-expanded': 'false', 'aria-controls': 'equalizer-modal', 'aria-haspopup': 'dialog' }));
    const eqModal = register(new MockElement('div', 'equalizer-modal'));
    eqModal.classList.add('hidden');
    const eqModalPresets = register(new MockElement('div', 'eq-modal-presets'));

    const queueWrap = register(new MockElement('div', 'queue-wrapper'));
    const queueExpand = register(new MockElement('div', 'queue-expandable-area'));
    const btnQueueDesktop = register(makeButton('btn-queue-desktop', { class: 'control-icon-btn', 'aria-expanded': 'false', 'aria-controls': 'queue-expandable-area' }));
    const mobileQueueBtn = register(makeButton('', { class: 'mobile-queue-btn', 'aria-expanded': 'false', 'aria-controls': 'queue-expandable-area' }));
    const btnLyrics = register(makeButton('btn-lyrics', { class: 'control-icon-btn', 'aria-expanded': 'false', 'aria-controls': 'sidebar-lyrics-content' }));

    // Changelog accordion
    const changelogItem = register(new MockElement('div', 'changelog-item-v14'));
    const changelogTrigger = makeButton('changelog-header-v14', { class: 'changelog-accordion-header', 'aria-expanded': 'false', 'aria-controls': 'changelog-panel-v14' });
    changelogItem.appendChild(changelogTrigger);
    elements.set('changelog-header-v14', changelogTrigger);

    // Library tabs
    const libTabs = ['all', 'playlists', 'liked', 'artists', 'downloads', 'history'].map((tab) => {
        const btn = register(makeButton('', {
            class: `library-filter-tab${tab === 'all' ? ' is-active' : ''}`,
            'data-tab': tab,
            role: 'tab',
            'aria-selected': tab === 'all' ? 'true' : 'false',
            'aria-controls': `library-tab-content-${tab}`
        }));
        const panel = register(new MockElement('div', `library-tab-content-${tab}`));
        panel.classList.add('library-tab-panel');
        if (tab !== 'all') panel.classList.add('hidden');
        return btn;
    });

    // Fullscreen tabs
    const fsBody = register(new MockElement('div', 'fullscreen-body'));
    const fsTabs = {
        lyrics: register(makeButton('fs-tab-lyrics', { class: 'fs-tab-btn', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'fullscreen-lyrics-panel' })),
        split: register(makeButton('fs-tab-split', { class: 'fs-tab-btn is-active', role: 'tab', 'aria-selected': 'true', 'aria-controls': 'fullscreen-body' })),
        queue: register(makeButton('fs-tab-queue', { class: 'fs-tab-btn', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'fullscreen-queue-panel' }))
    };

    // Mobile nav
    const mobileNav = register(new MockElement('nav', 'mobile-nav'));
    const mobileNavBtns = ['home', 'search', 'library', 'profile'].map((navKey) => {
        const btn = makeButton('', { 'data-nav': navKey });
        if (navKey === 'home') btn.setAttribute('aria-current', 'page');
        mobileNav.appendChild(btn);
        return btn;
    });

    // Override document lookup helpers to support attribute selectors used in ui.js
    const origGetById = document.getElementById.bind(document);
    document.getElementById = (id) => elements.get(id) || origGetById(id);

    const origQuerySelector = document.querySelector.bind(document);
    document.querySelector = (sel) => {
        if (sel === '.mobile-queue-btn') return mobileQueueBtn;
        if (sel === '#volume-control-wrapper button') return btnMute;
        return origQuerySelector(sel);
    };

    const origQuerySelectorAll = document.querySelectorAll.bind(document);
    document.querySelectorAll = (sel) => {
        if (sel === '#mobile-nav [data-nav]') return mobileNavBtns;
        if (sel === '.library-filter-tab') return libTabs;
        if (sel === '.library-tab-panel') {
            return ['all', 'playlists', 'liked', 'artists', 'downloads', 'history'].map(t => elements.get(`library-tab-content-${t}`));
        }
        if (sel === '.horizontal-scroll') return [];
        return origQuerySelectorAll(sel);
    };

    const state = {
        shuffle: false,
        repeat: 0,
        playing: false,
        loaded: false,
        loading: false,
        volume: 1,
        lastNonZeroVolume: 0.8,
        likedIds: [],
        libraryIds: [],
        queue: [],
        userQueue: [],
        playHistory: [],
        queueExpanded: false,
        sidebarMode: null,
        activeQueueTab: 'upnext',
        songDetailsExpanded: false,
        fullscreenTab: 'split',
        currentTrack: { id: 'trk_1', name: 'Midnight Rain', artist: 'D-Tunes Artist', img: 'https://example.com/art.jpg' },
        equalizer: { bass: 0, lowMid: 0, mid: 0, highMid: 0, treble: 0 }
    };

    const EQ_PRESETS = {
        flat: { name: 'Flat', desc: 'Balanced response', values: { bass: 0, lowMid: 0, mid: 0, highMid: 0, treble: 0 } },
        bass: { name: 'Bass Boost', desc: 'Deep lows', values: { bass: 6, lowMid: 2, mid: 0, highMid: 0, treble: 1 } }
    };
    const EQ_BANDS = [];
    const FLAT_EQUALIZER = { bass: 0, lowMid: 0, mid: 0, highMid: 0, treble: 0 };

    const context = vm.createContext({
        window,
        document,
        localStorage,
        navigator,
        audio,
        state,
        EQ_PRESETS,
        EQ_BANDS,
        FLAT_EQUALIZER,
        FALLBACK_ART: 'DTunes.svg',
        isPlaybackPending: false,
        isAudioContextInitialized: false,
        deviceMode: { isMobileUI: () => false },
        safeStorage: { set: () => {}, get: () => null },
        persist: { save: () => {} },
        updateMarquees: () => {},
        applyDynamicTrackTheme: () => {},
        applyEqualizer: () => {},
        setupAudioContext: () => {},
        getCurrentPresetId: () => (state.equalizer.bass === 6 ? 'bass' : 'flat'),
        sanitizeImageUrl: (u) => u || 'DTunes.svg',
        setTimeout: () => 0,
        clearTimeout: () => {},
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        console,
        Number,
        Math,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        Date,
        JSON,
        URL
    });

    vm.runInContext(A11Y_SRC, context, { filename: 'src/js/a11y-state.js' });
    vm.runInContext(UTILS_SRC, context, { filename: 'src/js/utils.js' });
    vm.runInContext(UI_SRC, context, { filename: 'src/js/ui.js' });

    // Load window.updateVolumeUI from main.js and setVolume/toggleMute from player.js
    const updateVolUiMatch = MAIN_SRC.match(/window\.updateVolumeUI = function\(val\) \{[\s\S]*?\n        \};/);
    assert.ok(updateVolUiMatch, 'window.updateVolumeUI must exist in src/js/main.js');
    const setVolumeAndMuteMatch = PLAYER_SRC.match(/setVolume:\s*\(val\)\s*=>\s*\{[\s\S]*?toggleMute:\s*\(\)\s*=>\s*\{[\s\S]*?\n            \},/);
    assert.ok(setVolumeAndMuteMatch, 'setVolume and toggleMute must exist in src/js/player.js');

    vm.runInContext(`
        ${updateVolUiMatch[0]}
        const player = { ${setVolumeAndMuteMatch[0]} };
        window.player = player;
        window.ui = ui;
    `, context);

    // Stub non-essential render helpers called by switchLibraryTab/toggleQueue
    context.window.ui.renderLibrary = () => {};
    context.window.ui.adjustQueueMaxHeight = () => {};
    context.window.ui.switchQueueTab = () => {};
    context.window.ui.updateFullscreenQueue = () => {};
    context.window.ui.setPlayerLoading = () => {};

    return {
        ui: context.window.ui,
        player: context.window.player,
        updateVolumeUI: context.window.updateVolumeUI,
        state,
        elements: {
            btnShuffle,
            fsBtnShuffle,
            btnRepeat,
            fsBtnRepeat,
            likeBtn,
            pTitle,
            pArtist,
            currArtImg,
            mobilePillPlayBtn,
            mIconPlay,
            mIconPause,
            btnMute,
            volSlider,
            volFill,
            volEdge,
            btnHeaderAvatar,
            profileDropdown,
            btnEqualizer,
            eqModal,
            eqModalPresets,
            queueWrap,
            queueExpand,
            btnQueueDesktop,
            mobileQueueBtn,
            btnLyrics,
            changelogItem,
            changelogTrigger,
            libTabs,
            fsBody,
            fsTabs,
            mobileNavBtns
        }
    };
}

test('a11y-state primitives: syncToggleButton, syncDisclosure, syncTabGroup, syncCurrentNav', () => {
    const btn = makeButton('t1');
    assert.equal(a11yState.syncToggleButton(btn, true, { activeClass: 'active-state', label: 'Repeat: All', title: 'Repeat All' }), true);
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.equal(btn.getAttribute('aria-label'), 'Repeat: All');
    assert.equal(btn.title, 'Repeat All');
    assert.equal(btn.classList.contains('active-state'), true);

    assert.equal(a11yState.syncToggleButton(btn, false, { activeClass: 'active-state', label: 'Repeat: Off' }), false);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('aria-label'), 'Repeat: Off');
    assert.equal(btn.classList.contains('active-state'), false);

    // Null-safe no-op
    assert.equal(a11yState.syncToggleButton(null, true), true);

    const d1 = makeButton('d1');
    const d2 = makeButton('d2');
    assert.equal(a11yState.syncDisclosure([d1, d2], true, { controls: 'panel-1', haspopup: 'menu' }), true);
    assert.equal(d1.getAttribute('aria-expanded'), 'true');
    assert.equal(d2.getAttribute('aria-expanded'), 'true');
    assert.equal(d1.getAttribute('aria-controls'), 'panel-1');
    assert.equal(d1.getAttribute('aria-haspopup'), 'menu');

    const tabs = [makeButton('tab-a'), makeButton('tab-b'), makeButton('tab-c')];
    const activeTab = a11yState.syncTabGroup(tabs, tabs[1]);
    assert.equal(activeTab, tabs[1]);
    assert.deepEqual(tabs.map(t => t.getAttribute('aria-selected')), ['false', 'true', 'false']);
    assert.deepEqual(tabs.map(t => t.classList.contains('is-active')), [false, true, false]);

    const navs = [makeButton('nav-1'), makeButton('nav-2')];
    a11yState.syncCurrentNav(navs, navs[0]);
    assert.equal(navs[0].getAttribute('aria-current'), 'page');
    assert.equal(navs[1].getAttribute('aria-current'), null);
    a11yState.syncCurrentNav(navs, navs[1]);
    assert.equal(navs[0].getAttribute('aria-current'), null);
    assert.equal(navs[1].getAttribute('aria-current'), 'page');
});

test('Playback toggles sync aria-pressed, aria-label, and icon geometry for Shuffle, Repeat, Like, Mute, and Mobile Play', () => {
    const { ui, player, updateVolumeUI, state, elements } = createUiRuntime();

    // Shuffle
    state.shuffle = true;
    ui.updateShuffleBtn();
    assert.equal(elements.btnShuffle.getAttribute('aria-pressed'), 'true');
    assert.equal(elements.fsBtnShuffle.getAttribute('aria-pressed'), 'true');
    assert.equal(elements.btnShuffle.getAttribute('aria-label'), 'Shuffle');

    state.shuffle = false;
    ui.updateShuffleBtn();
    assert.equal(elements.btnShuffle.getAttribute('aria-pressed'), 'false');
    assert.equal(elements.fsBtnShuffle.getAttribute('aria-pressed'), 'false');

    // Repeat Off -> All -> One -> Off
    state.repeat = 0;
    ui.updateRepeatBtn();
    assert.equal(elements.btnRepeat.getAttribute('aria-pressed'), 'false');
    assert.equal(elements.btnRepeat.getAttribute('aria-label'), 'Repeat: Off');
    assert.equal(elements.fsBtnRepeat.getAttribute('aria-label'), 'Repeat: Off');

    state.repeat = 1;
    ui.updateRepeatBtn();
    assert.equal(elements.btnRepeat.getAttribute('aria-pressed'), 'true');
    assert.equal(elements.btnRepeat.getAttribute('aria-label'), 'Repeat: All');
    assert.equal(elements.fsBtnRepeat.getAttribute('aria-pressed'), 'true');

    state.repeat = 2;
    ui.updateRepeatBtn();
    assert.equal(elements.btnRepeat.getAttribute('aria-pressed'), 'true');
    assert.equal(elements.btnRepeat.getAttribute('aria-label'), 'Repeat: One');
    assert.match(elements.btnRepeat.innerHTML, />1<\/text>/);

    // Like button swaps hollow <-> filled heart and aria-pressed
    state.likedIds = [];
    ui.updateMetadata(state.currentTrack);
    assert.equal(elements.likeBtn.getAttribute('aria-pressed'), 'false');
    assert.match(elements.likeBtn.innerHTML, /fill="none"/);

    state.likedIds = ['trk_1'];
    ui.updateMetadata(state.currentTrack);
    assert.equal(elements.likeBtn.getAttribute('aria-pressed'), 'true');
    assert.match(elements.likeBtn.innerHTML, /fill="currentColor"/);

    // Mute button swaps speaker-with-waves <-> speaker-with-slash and aria-label Mute/Unmute
    updateVolumeUI(0.75);
    assert.equal(elements.btnMute.getAttribute('aria-pressed'), 'false');
    assert.equal(elements.btnMute.getAttribute('aria-label'), 'Mute');
    assert.doesNotMatch(elements.btnMute.innerHTML, /<line /);

    player.toggleMute();
    assert.equal(elements.btnMute.getAttribute('aria-pressed'), 'true');
    assert.equal(elements.btnMute.getAttribute('aria-label'), 'Unmute');
    assert.match(elements.btnMute.innerHTML, /<line x1="3" y1="3" x2="21" y2="21"/);

    player.toggleMute();
    assert.equal(elements.btnMute.getAttribute('aria-pressed'), 'false');
    assert.equal(elements.btnMute.getAttribute('aria-label'), 'Mute');

    // Mobile pill play button updates aria-label dynamically
    state.playing = true;
    ui.updatePlayBtn();
    assert.equal(elements.mobilePillPlayBtn.getAttribute('aria-label'), 'Pause');
    state.playing = false;
    ui.updatePlayBtn();
    assert.equal(elements.mobilePillPlayBtn.getAttribute('aria-label'), 'Play');
});

test('Disclosures, equalizer presets, tabs, and mobile nav expose accurate ARIA state transitions', async () => {
    const { ui, state, elements } = createUiRuntime();

    // Queue and Lyrics disclosures
    ui.toggleQueue(true);
    assert.equal(elements.btnQueueDesktop.getAttribute('aria-expanded'), 'true');
    assert.equal(elements.mobileQueueBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(elements.btnLyrics.getAttribute('aria-expanded'), 'false');

    await ui.toggleSidebarLyrics(true);
    assert.equal(elements.btnLyrics.getAttribute('aria-expanded'), 'true');
    assert.equal(elements.btnQueueDesktop.getAttribute('aria-expanded'), 'false');
    assert.equal(elements.mobileQueueBtn.getAttribute('aria-expanded'), 'false');

    await ui.toggleSidebarLyrics(false);
    assert.equal(elements.btnLyrics.getAttribute('aria-expanded'), 'false');

    // Profile dropdown disclosure
    ui.toggleProfileDropdown();
    assert.equal(elements.btnHeaderAvatar.getAttribute('aria-expanded'), 'true');
    assert.equal(elements.btnHeaderAvatar.getAttribute('aria-haspopup'), 'menu');
    ui.closeProfileDropdown();
    assert.equal(elements.btnHeaderAvatar.getAttribute('aria-expanded'), 'false');

    // Equalizer modal disclosure + preset chips aria-pressed
    ui.toggleEqualizerModal(true);
    assert.equal(elements.btnEqualizer.getAttribute('aria-expanded'), 'true');
    assert.equal(elements.btnEqualizer.getAttribute('aria-haspopup'), 'dialog');
    assert.match(elements.eqModalPresets.innerHTML, /aria-pressed="true"/);
    assert.match(elements.eqModalPresets.innerHTML, /aria-pressed="false"/);
    ui.toggleEqualizerModal(false);
    assert.equal(elements.btnEqualizer.getAttribute('aria-expanded'), 'false');

    // Changelog accordion disclosure
    ui.toggleChangelogAccordion('v14');
    assert.equal(elements.changelogTrigger.getAttribute('aria-expanded'), 'true');
    ui.toggleChangelogAccordion('v14');
    assert.equal(elements.changelogTrigger.getAttribute('aria-expanded'), 'false');

    // Library tabs
    ui.switchLibraryTab('liked');
    assert.deepEqual(
        elements.libTabs.map(t => [t.getAttribute('data-tab'), t.getAttribute('aria-selected')]),
        [
            ['all', 'false'],
            ['playlists', 'false'],
            ['liked', 'true'],
            ['artists', 'false'],
            ['downloads', 'false'],
            ['history', 'false']
        ]
    );

    // Fullscreen tabs
    ui.setFullscreenTab('queue');
    assert.equal(elements.fsTabs.lyrics.getAttribute('aria-selected'), 'false');
    assert.equal(elements.fsTabs.split.getAttribute('aria-selected'), 'false');
    assert.equal(elements.fsTabs.queue.getAttribute('aria-selected'), 'true');

    // Mobile nav aria-current="page"
    ui.setMobileNavActive('library');
    assert.deepEqual(
        elements.mobileNavBtns.map(b => [b.dataset.nav, b.getAttribute('aria-current')]),
        [
            ['home', null],
            ['search', null],
            ['library', 'page'],
            ['profile', null]
        ]
    );

    // Fullscreen player syncs shuffle & repeat toggles
    state.shuffle = true;
    state.repeat = 2;
    ui.updateFullscreenPlayer();
    assert.equal(elements.fsBtnShuffle.getAttribute('aria-pressed'), 'true');
    assert.equal(elements.fsBtnRepeat.getAttribute('aria-pressed'), 'true');
    assert.equal(elements.fsBtnRepeat.getAttribute('aria-label'), 'Repeat: One');
});

test('Static contracts: build pipeline, index.html initial ARIA attributes, and ARIA-driven CSS selectors', () => {
    // Build script registers a11y-state.js right after utils.js
    const utilsIdx = BUILD_SCRIPT.indexOf("'src/js/utils.js'");
    const a11yIdx = BUILD_SCRIPT.indexOf("'src/js/a11y-state.js'");
    const apiIdx = BUILD_SCRIPT.indexOf("'src/js/api.js'");
    assert.ok(utilsIdx > -1 && a11yIdx > utilsIdx && a11yIdx < apiIdx, 'scripts/build-web.mjs must include src/js/a11y-state.js right after src/js/utils.js');

    // Static HTML disclosures & tablists
    assert.match(INDEX_HTML, /id="btn-header-avatar"[^>]*aria-expanded="false"[^>]*aria-controls="profile-dropdown"[^>]*aria-haspopup="menu"/);
    assert.match(INDEX_HTML, /id="btn-equalizer"[^>]*aria-expanded="false"[^>]*aria-controls="equalizer-modal"[^>]*aria-haspopup="dialog"/);
    assert.match(INDEX_HTML, /id="btn-queue-desktop"[^>]*aria-expanded="false"[^>]*aria-controls="queue-expandable-area"/);
    assert.match(INDEX_HTML, /id="btn-lyrics"[^>]*aria-expanded="false"[^>]*aria-controls="sidebar-lyrics-content"/);
    assert.match(INDEX_HTML, /class="mobile-queue-btn hidden"[^>]*aria-expanded="false"[^>]*aria-controls="queue-expandable-area"/);
    assert.match(INDEX_HTML, /id="library-nav-tabs"[^>]*role="tablist"/);
    assert.match(INDEX_HTML, /id="fullscreen-mode-switcher"[^>]*role="tablist"/);
    assert.match(INDEX_HTML, /id="btn-mobile-play"[^>]*aria-label="Play"/);
    assert.match(INDEX_HTML, /id="btn-volume-mute"[^>]*onclick="player\.toggleMute\(\)"[^>]*aria-pressed="false"/);
    assert.match(INDEX_HTML, /id="p-like-btn"[^>]*aria-pressed="false"/);

    // ARIA-driven CSS rules
    assert.match(STYLES_CSS, /\.control-icon-btn\[aria-pressed="true"\],\s*\.control-icon-btn\[aria-expanded="true"\]/);
    assert.match(STYLES_CSS, /\.control-icon-btn\[aria-pressed="true"\]::after,\s*\.control-icon-btn\[aria-expanded="true"\]::after/);
    assert.match(STYLES_CSS, /#p-like-btn\[aria-pressed="true"\]/);
});
