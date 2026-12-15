const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const STATE_SRC = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
const UI_SRC = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
const MAIN_SRC = fs.readFileSync(path.join(ROOT, 'src/js/main.js'), 'utf8');
const AI_HUB_SRC = fs.readFileSync(path.join(ROOT, 'src/js/ai-hub.js'), 'utf8');
const SEARCH_SRC = fs.readFileSync(path.join(ROOT, 'src/js/search.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function createStorageMock(initial = {}) {
    const data = Object.create(null);
    for (const [k, v] of Object.entries(initial)) {
        data[k] = String(v);
    }
    const storage = {
        getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
        setItem(k, v) { data[k] = String(v); },
        removeItem(k) { delete data[k]; },
        clear() { for (const k of Object.keys(data)) delete data[k]; }
    };
    return new Proxy(storage, {
        ownKeys() { return Object.keys(data); },
        getOwnPropertyDescriptor(_, prop) {
            if (Object.prototype.hasOwnProperty.call(data, prop)) {
                return { enumerable: true, configurable: true, value: data[prop] };
            }
            return undefined;
        }
    });
}

function loadStateAndSafeStorage(localStorageImpl) {
    const startIdx = STATE_SRC.indexOf('const safeStorage = {');
    const endIdx = STATE_SRC.indexOf('window.state = state;');
    assert.ok(startIdx !== -1 && endIdx !== -1, 'Could not locate safeStorage/state block in src/js/state.js');
    const snippet = STATE_SRC.slice(startIdx, endIdx + 'window.state = state;'.length);
    return vm.runInNewContext(`${snippet}\n;({ safeStorage, state });`, {
        localStorage: localStorageImpl,
        window: {},
        normalizeEqualizerSettings: (v) => v || {}
    });
}

function extractUiMethod(methodName) {
    const startRegex = new RegExp(`\\b${methodName}:\\s*\\([^)]*\\)\\s*=>\\s*\\{`);
    const match = startRegex.exec(UI_SRC);
    assert.ok(match, `Could not find ui.${methodName} in src/js/ui.js`);
    let depth = 0;
    let i = match.index + match[0].length - 1;
    for (; i < UI_SRC.length; i++) {
        const ch = UI_SRC[i];
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) break;
        }
    }
    const fnStart = UI_SRC.indexOf('(', match.index);
    return UI_SRC.slice(fnStart, i + 1);
}

function createKeydownHarness(initialEnabled = true) {
    const startMarker = '// Global Cross-Platform Keyboard Shortcuts (Windows / macOS / Web)';
    const endMarker = '// Android Hardware Back Button / Swipe-Back Navigation (popstate)';
    const startIdx = MAIN_SRC.indexOf(startMarker);
    const endIdx = MAIN_SRC.indexOf(endMarker);
    assert.ok(startIdx !== -1 && endIdx !== -1, 'Could not locate global keydown listener in src/js/main.js');
    const snippet = MAIN_SRC.slice(startIdx, endIdx);

    const calls = [];
    const listeners = {};
    const searchInput = {
        focused: false,
        selected: false,
        focus() { this.focused = true; calls.push(['search.focus']); },
        select() { this.selected = true; calls.push(['search.select']); }
    };

    const state = {
        characterShortcutsEnabled: initialEnabled,
        fullscreenMode: true,
        songDetailsExpanded: false,
        queueExpanded: false,
        playing: true
    };

    const audio = { currentTime: 50, volume: 0.5 };
    const windowObj = { dtunesVolume: 0.5 };

    const player = {
        togglePlay: () => calls.push(['player.togglePlay']),
        prev: () => calls.push(['player.prev']),
        next: () => calls.push(['player.next']),
        seek: (t) => calls.push(['player.seek', t]),
        setVolume: (v) => calls.push(['player.setVolume', Number(v.toFixed(2))]),
        toggleMute: () => calls.push(['player.toggleMute'])
    };

    const ui = {
        toggleSidebarLyrics: () => calls.push(['ui.toggleSidebarLyrics']),
        toggleFullscreenPlayer: (v) => calls.push(['ui.toggleFullscreenPlayer', v]),
        toggleQueueBarButton: () => calls.push(['ui.toggleQueueBarButton']),
        toggleEqualizerModal: (v) => calls.push(['ui.toggleEqualizerModal', v]),
        toggleLyricsModal: (v) => calls.push(['ui.toggleLyricsModal', v]),
        toggleMobilePlayer: (v) => calls.push(['ui.toggleMobilePlayer', v]),
        toggleSongDetails: () => calls.push(['ui.toggleSongDetails']),
        toggleQueue: (v) => calls.push(['ui.toggleQueue', v])
    };

    const documentObj = {
        addEventListener: (evt, fn) => { listeners[evt] = fn; },
        getElementById: (id) => (id === 'search-input' ? searchInput : null),
        body: { classList: { contains: () => false } }
    };

    const deviceMode = { isMobileUI: () => false };

    vm.runInNewContext(snippet, {
        document: documentObj,
        window: windowObj,
        state,
        audio,
        player,
        ui,
        deviceMode
    });

    assert.equal(typeof listeners.keydown, 'function', 'Global keydown listener should be registered');

    function dispatch(key, opts = {}) {
        let prevented = false;
        const target = opts.target || { tagName: 'BODY', isContentEditable: false, closest: () => null };
        const event = {
            key,
            shiftKey: Boolean(opts.shiftKey),
            ctrlKey: Boolean(opts.ctrlKey),
            metaKey: Boolean(opts.metaKey),
            altKey: Boolean(opts.altKey),
            isComposing: Boolean(opts.isComposing),
            target,
            preventDefault() { prevented = true; }
        };
        listeners.keydown(event);
        return { prevented };
    }

    return { state, calls, dispatch, searchInput };
}

test('state.characterShortcutsEnabled defaults to true and tolerates blocked localStorage', () => {
    const emptyStorage = createStorageMock();
    const { state } = loadStateAndSafeStorage(emptyStorage);
    assert.equal(state.characterShortcutsEnabled, true);

    const throwingStorage = {
        getItem() { throw new Error('SecurityError: storage blocked'); },
        setItem() { throw new Error('SecurityError: storage blocked'); },
        removeItem() { throw new Error('SecurityError: storage blocked'); }
    };
    const { state: privateState } = loadStateAndSafeStorage(throwingStorage);
    assert.equal(privateState.characterShortcutsEnabled, true);
});

test('ui.updateSettings persists characterShortcutsEnabled and state re-hydrates it', () => {
    const storage = createStorageMock();
    const { safeStorage, state } = loadStateAndSafeStorage(storage);
    const updateSettingsSrc = extractUiMethod('updateSettings');
    const updateSettings = vm.runInNewContext(`(${updateSettingsSrc})`, {
        state,
        safeStorage,
        localStorage: storage
    });

    updateSettings('characterShortcutsEnabled', false);
    assert.equal(state.characterShortcutsEnabled, false);
    assert.equal(storage.getItem('characterShortcutsEnabled'), 'false');

    const reloadedDisabled = loadStateAndSafeStorage(storage);
    assert.equal(reloadedDisabled.state.characterShortcutsEnabled, false);

    updateSettings('characterShortcutsEnabled', true);
    assert.equal(state.characterShortcutsEnabled, true);
    assert.equal(storage.getItem('characterShortcutsEnabled'), 'true');

    const reloadedEnabled = loadStateAndSafeStorage(storage);
    assert.equal(reloadedEnabled.state.characterShortcutsEnabled, true);
});

test('ui.clearAllData removes characterShortcutsEnabled and resets state and toggle DOM', () => {
    const storage = createStorageMock({ characterShortcutsEnabled: 'false', audioQuality: 'low' });
    const { state } = loadStateAndSafeStorage(storage);
    assert.equal(state.characterShortcutsEnabled, false);

    const toggleEl = { checked: false };
    const noopEl = {
        classList: { add() {}, remove() {} },
        style: {},
        textContent: '',
        src: ''
    };
    const clearAllDataSrc = extractUiMethod('clearAllData');
    const clearAllData = vm.runInNewContext(`(${clearAllDataSrc})`, {
        window: { confirm: () => true },
        alert: () => {},
        audio: { pause() {}, removeAttribute() {}, load() {} },
        localStorage: storage,
        state,
        FLAT_EQUALIZER: {},
        FALLBACK_ART: '',
        applyEqualizer: () => {},
        document: {
            body: { classList: { remove() {} } },
            getElementById: (id) => (id === 'setting-character-shortcuts' ? toggleEl : noopEl)
        },
        ui: {
            setPlayerLoading() {},
            syncReduceMotionToggle() {},
            updateProfileUI() {},
            renderEqualizerSettings() {},
            renderPlaylists() {},
            renderLibraryLists() {},
            renderQueue() {},
            renderHistory() {},
            updatePlayBtn() {}
        }
    });

    clearAllData();
    assert.equal(storage.getItem('characterShortcutsEnabled'), null);
    assert.equal(state.characterShortcutsEnabled, true);
    assert.equal(toggleEl.checked, true);
});

test('global keydown fires single-character shortcuts (including Shift combos) when enabled', () => {
    const h = createKeydownHarness(true);

    h.dispatch('a');
    h.dispatch('A', { shiftKey: true });
    h.dispatch('d');
    h.dispatch('D', { shiftKey: true });
    h.dispatch('j');
    h.dispatch('k');
    h.dispatch('l');
    h.dispatch('L', { shiftKey: true });
    h.dispatch('f');
    h.dispatch('q');
    h.dispatch('e');
    const slashRes = h.dispatch('/');
    h.dispatch('m');

    assert.equal(slashRes.prevented, true);
    assert.deepEqual(h.calls, [
        ['player.seek', 45],
        ['player.prev'],
        ['player.seek', 55],
        ['player.next'],
        ['player.seek', 40],
        ['player.togglePlay'],
        ['ui.toggleSidebarLyrics'],
        ['player.seek', 60],
        ['ui.toggleFullscreenPlayer', undefined],
        ['ui.toggleQueueBarButton'],
        ['ui.toggleEqualizerModal', undefined],
        ['search.focus'],
        ['search.select'],
        ['player.toggleMute']
    ]);
});

test('global keydown disables all single-character shortcuts (including Shift+A/D/L) when turned off', () => {
    const h = createKeydownHarness(false);

    for (const [key, opts] of [
        ['a', {}],
        ['A', { shiftKey: true }],
        ['d', {}],
        ['D', { shiftKey: true }],
        ['j', {}],
        ['k', {}],
        ['l', {}],
        ['L', { shiftKey: true }],
        ['f', {}],
        ['q', {}],
        ['e', {}],
        ['/', {}],
        ['m', {}]
    ]) {
        const res = h.dispatch(key, opts);
        assert.equal(res.prevented, false, `Key "${key}" should not preventDefault when character shortcuts are disabled`);
    }

    assert.equal(h.calls.length, 0, 'No single-character shortcuts should fire when characterShortcutsEnabled is false');
});

test('non-character keys (Space, Arrows, Escape, media keys) stay active when character shortcuts are disabled', () => {
    const h = createKeydownHarness(false);

    const spaceRes = h.dispatch(' ');
    h.dispatch('ArrowLeft');
    h.dispatch('ArrowRight');
    const upRes = h.dispatch('ArrowUp');
    const downRes = h.dispatch('ArrowDown');
    h.dispatch('Escape');
    h.dispatch('MediaPlayPause');
    h.dispatch('MediaTrackNext');
    h.dispatch('MediaTrackPrevious');
    h.dispatch('MediaStop');

    assert.equal(spaceRes.prevented, true);
    assert.equal(upRes.prevented, true);
    assert.equal(downRes.prevented, true);
    assert.deepEqual(h.calls, [
        ['player.togglePlay'],
        ['player.seek', 45],
        ['player.seek', 55],
        ['player.setVolume', 0.55],
        ['player.setVolume', 0.45],
        ['ui.toggleFullscreenPlayer', false],
        ['player.togglePlay'],
        ['player.next'],
        ['player.prev'],
        ['player.togglePlay']
    ]);
});

test('modifier chords (Ctrl, Meta, Alt) are always suppressed', () => {
    const h = createKeydownHarness(true);

    h.dispatch('f', { ctrlKey: true });
    h.dispatch('l', { metaKey: true });
    h.dispatch('m', { altKey: true });
    const ctrlSpace = h.dispatch(' ', { ctrlKey: true });
    h.dispatch('/', { ctrlKey: true });

    assert.equal(ctrlSpace.prevented, false);
    assert.equal(h.calls.length, 0);
});

test('SELECT, INPUT, TEXTAREA, contenteditable descendants, and IME composition suppress shortcuts', () => {
    const h = createKeydownHarness(true);

    const selectTarget = { tagName: 'SELECT', isContentEditable: false, closest: () => null };
    const inputTarget = { tagName: 'INPUT', isContentEditable: false, closest: () => null };
    const textareaTarget = { tagName: 'TEXTAREA', isContentEditable: false, closest: () => null };
    const editableDirect = { tagName: 'DIV', isContentEditable: true, closest: () => null };
    const editableChild = {
        tagName: 'SPAN',
        isContentEditable: false,
        closest: (sel) => (sel === '[contenteditable="true"]' ? { tagName: 'DIV' } : null)
    };

    h.dispatch('k', { target: selectTarget });
    h.dispatch(' ', { target: selectTarget });
    h.dispatch('k', { target: inputTarget });
    h.dispatch('k', { target: textareaTarget });
    h.dispatch('k', { target: editableDirect });
    h.dispatch('k', { target: editableChild });
    h.dispatch('k', { isComposing: true });

    assert.equal(h.calls.length, 0);
});

test('Settings view markup and startup hydration wire #setting-character-shortcuts properly', () => {
    const audioIdx = INDEX_HTML.indexOf('id="setting-audio-quality"');
    const toggleIdx = INDEX_HTML.indexOf('id="setting-character-shortcuts"');
    const eqIdx = INDEX_HTML.indexOf('Equalizer Console');

    assert.ok(audioIdx !== -1, 'Audio Quality control should exist in index.html');
    assert.ok(toggleIdx !== -1, '#setting-character-shortcuts should exist in index.html');
    assert.ok(eqIdx !== -1, 'Equalizer Console should exist in index.html');
    assert.ok(audioIdx < toggleIdx && toggleIdx < eqIdx, 'Keyboard Shortcuts toggle should be placed between Audio Quality and Equalizer Console');

    const toggleBlock = INDEX_HTML.slice(toggleIdx - 200, toggleIdx + 600);
    assert.match(toggleBlock, /type="checkbox"/);
    assert.match(toggleBlock, /role="switch"/);
    assert.match(toggleBlock, /onchange="ui\.updateSettings\('characterShortcutsEnabled', this\.checked\)"/);
    assert.match(toggleBlock, /peer-focus-visible:/);

    assert.match(AI_HUB_SRC, /getElementById\('setting-character-shortcuts'\)/);
    assert.match(SEARCH_SRC, /getElementById\('setting-character-shortcuts'\)/);
    assert.match(STATE_SRC, /'characterShortcutsEnabled'/);
});
