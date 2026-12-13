const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const mainSource = fs.readFileSync(path.join(ROOT, 'src/js/main.js'), 'utf8');
const uiSource = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function extractKeydownBlock(source) {
    const startMarker = '// Global Cross-Platform Keyboard Shortcuts (Windows / macOS / Web)';
    const endMarker = '// Android Hardware Back Button / Swipe-Back Navigation (popstate)';
    const startIdx = source.indexOf(startMarker);
    const endIdx = source.indexOf(endMarker, startIdx);
    assert.ok(startIdx !== -1 && endIdx !== -1, 'Could not locate global keydown listener in src/js/main.js');
    return source.slice(startIdx, endIdx);
}

function extractUiButtonUpdaters(source) {
    const startMarker = 'updateRepeatBtn: () => {';
    const endMarker = 'updateMetadata: (track, options = {}) => {';
    const startIdx = source.indexOf(startMarker);
    const endIdx = source.indexOf(endMarker, startIdx);
    assert.ok(startIdx !== -1 && endIdx !== -1, 'Could not locate updateRepeatBtn/updateShuffleBtn in src/js/ui.js');
    return `({ ${source.slice(startIdx, endIdx).trim().replace(/,\s*$/, '')} })`;
}

function createClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach((c) => set.add(c)),
        remove: (...cls) => cls.forEach((c) => set.delete(c)),
        toggle: (cls, force) => {
            if (typeof force === 'boolean') {
                if (force) set.add(cls);
                else set.delete(cls);
                return force;
            }
            if (set.has(cls)) {
                set.delete(cls);
                return false;
            }
            set.add(cls);
            return true;
        },
        contains: (cls) => set.has(cls)
    };
}

function createKeydownHarness(overrides = {}) {
    const calls = [];
    const elements = new Map();

    const makeEl = (id, classes = []) => {
        const el = {
            id,
            classList: createClassList(classes),
            focus: () => calls.push(`focus:${id}`),
            select: () => calls.push(`select:${id}`)
        };
        elements.set(id, el);
        return el;
    };

    const lyricsModal = makeEl('lyrics-modal', ['hidden']);
    const eqModal = makeEl('equalizer-modal', ['hidden']);
    const searchDropdown = makeEl('search-dropdown', []);
    makeEl('search-input', []);

    const body = { classList: createClassList([]) };
    let keydownHandler = null;

    const document = {
        body,
        getElementById: (id) => elements.get(id) || null,
        addEventListener: (event, fn) => {
            if (event === 'keydown') keydownHandler = fn;
        }
    };

    const state = {
        fullscreenMode: false,
        songDetailsExpanded: false,
        queueExpanded: false,
        playing: false,
        ...overrides.state
    };

    const audio = {
        currentTime: 30,
        volume: 0.5,
        ...overrides.audio
    };

    const deviceMode = {
        isMobileUI: () => Boolean(overrides.isMobile)
    };

    const player = {
        togglePlay: () => calls.push('player.togglePlay'),
        prev: () => calls.push('player.prev'),
        next: () => calls.push('player.next'),
        seek: (t) => calls.push(`player.seek:${t}`),
        setVolume: (v) => calls.push(`player.setVolume:${Number(v.toFixed(2))}`),
        toggleShuffle: () => calls.push('player.toggleShuffle'),
        toggleRepeat: () => calls.push('player.toggleRepeat')
    };

    const ui = {
        toggleSidebarLyrics: () => calls.push('ui.toggleSidebarLyrics'),
        toggleFullscreenPlayer: (val) => {
            calls.push(`ui.toggleFullscreenPlayer:${val}`);
            if (val === false) state.fullscreenMode = false;
        },
        toggleQueueBarButton: () => calls.push('ui.toggleQueueBarButton'),
        toggleEqualizerModal: (val) => {
            calls.push(`ui.toggleEqualizerModal:${val}`);
            if (val === false) eqModal.classList.add('hidden');
        },
        toggleLyricsModal: (val) => {
            calls.push(`ui.toggleLyricsModal:${val}`);
            if (val === false) lyricsModal.classList.add('hidden');
        },
        toggleMobilePlayer: (val) => {
            calls.push(`ui.toggleMobilePlayer:${val}`);
            if (val === false) body.classList.remove('mobile-player-open');
        },
        toggleSongDetails: () => {
            calls.push('ui.toggleSongDetails');
            state.songDetailsExpanded = false;
        },
        toggleQueue: (val) => {
            calls.push(`ui.toggleQueue:${val}`);
            if (val === false) state.queueExpanded = false;
        }
    };

    const context = {
        document,
        window: { dtunesVolume: NaN },
        state,
        audio,
        deviceMode,
        player,
        ui,
        Number
    };

    const snippet = extractKeydownBlock(mainSource);
    vm.runInNewContext(snippet, context);
    assert.equal(typeof keydownHandler, 'function', 'keydown listener should be registered');

    const dispatchKey = (key, opts = {}) => {
        let prevented = false;
        const event = {
            key,
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            shiftKey: false,
            target: { tagName: 'BODY', isContentEditable: false },
            preventDefault: () => { prevented = true; },
            ...opts
        };
        keydownHandler(event);
        return { prevented };
    };

    return {
        calls,
        state,
        audio,
        body,
        lyricsModal,
        eqModal,
        searchDropdown,
        dispatchKey
    };
}

test('Keyboard shortcuts: s and r toggle shuffle and repeat', () => {
    const h = createKeydownHarness();
    h.dispatchKey('s');
    h.dispatchKey('R');
    assert.deepEqual(h.calls, ['player.toggleShuffle', 'player.toggleRepeat']);
});

test('Keyboard shortcuts: modifier keys (Ctrl, Meta/Cmd, Alt) bypass global handler', () => {
    const h = createKeydownHarness();
    h.dispatchKey('l', { ctrlKey: true });
    h.dispatchKey('k', { metaKey: true });
    h.dispatchKey('s', { altKey: true });
    h.dispatchKey('r', { ctrlKey: true });
    h.dispatchKey('ArrowLeft', { altKey: true });
    h.dispatchKey(' ', { metaKey: true });
    assert.deepEqual(h.calls, []);
});

test('Keyboard shortcuts: form controls (INPUT, TEXTAREA, SELECT, contentEditable) bypass global handler', () => {
    const h = createKeydownHarness();
    h.dispatchKey('s', { target: { tagName: 'INPUT', isContentEditable: false } });
    h.dispatchKey('r', { target: { tagName: 'TEXTAREA', isContentEditable: false } });
    h.dispatchKey('k', { target: { tagName: 'SELECT', isContentEditable: false } });
    h.dispatchKey('l', { target: { tagName: 'DIV', isContentEditable: true } });
    assert.deepEqual(h.calls, []);
});

test('Keyboard shortcuts: Shift+Arrow and Shift+A/D skip tracks while unmodified arrows seek', () => {
    const h = createKeydownHarness();
    h.dispatchKey('ArrowLeft', { shiftKey: true });
    h.dispatchKey('ArrowRight', { shiftKey: true });
    h.dispatchKey('A', { shiftKey: true });
    h.dispatchKey('D', { shiftKey: true });
    h.dispatchKey('ArrowLeft');
    h.dispatchKey('ArrowRight');
    h.dispatchKey('L', { shiftKey: true });
    h.dispatchKey('l');
    h.dispatchKey('k');
    h.dispatchKey('j');
    assert.deepEqual(h.calls, [
        'player.prev',
        'player.next',
        'player.prev',
        'player.next',
        'player.seek:25',
        'player.seek:35',
        'player.seek:40',
        'ui.toggleSidebarLyrics',
        'player.togglePlay',
        'player.seek:20'
    ]);
});

test('Keyboard shortcuts: Escape dismisses only the topmost active overlay in priority order', () => {
    const snippet = extractKeydownBlock(mainSource);
    const escapeCases = snippet.match(/case\s+['"]escape['"]\s*:/g) || [];
    assert.equal(escapeCases.length, 1, 'Expected exactly one merged case "escape": block');

    const h = createKeydownHarness({
        state: {
            fullscreenMode: true,
            songDetailsExpanded: true,
            queueExpanded: true
        }
    });
    h.lyricsModal.classList.remove('hidden');
    h.eqModal.classList.remove('hidden');
    h.body.classList.add('mobile-player-open');

    h.dispatchKey('Escape');
    assert.deepEqual(h.calls, ['ui.toggleFullscreenPlayer:false']);

    h.dispatchKey('Escape');
    assert.deepEqual(h.calls, ['ui.toggleFullscreenPlayer:false', 'ui.toggleLyricsModal:false']);

    h.dispatchKey('Escape');
    assert.deepEqual(h.calls, [
        'ui.toggleFullscreenPlayer:false',
        'ui.toggleLyricsModal:false',
        'ui.toggleEqualizerModal:false'
    ]);

    h.dispatchKey('Escape');
    assert.deepEqual(h.calls, [
        'ui.toggleFullscreenPlayer:false',
        'ui.toggleLyricsModal:false',
        'ui.toggleEqualizerModal:false',
        'ui.toggleMobilePlayer:false'
    ]);

    h.dispatchKey('Escape');
    assert.deepEqual(h.calls, [
        'ui.toggleFullscreenPlayer:false',
        'ui.toggleLyricsModal:false',
        'ui.toggleEqualizerModal:false',
        'ui.toggleMobilePlayer:false',
        'ui.toggleSongDetails'
    ]);

    h.dispatchKey('Escape');
    assert.deepEqual(h.calls, [
        'ui.toggleFullscreenPlayer:false',
        'ui.toggleLyricsModal:false',
        'ui.toggleEqualizerModal:false',
        'ui.toggleMobilePlayer:false',
        'ui.toggleSongDetails',
        'ui.toggleQueue:false'
    ]);
});

test('Keyboard shortcuts: Escape defers to search.js when search dropdown is active', () => {
    const h = createKeydownHarness({
        state: {
            songDetailsExpanded: true,
            queueExpanded: true
        }
    });
    h.searchDropdown.classList.add('active');

    h.dispatchKey('Escape');
    assert.deepEqual(h.calls, []);
    assert.equal(h.state.songDetailsExpanded, true);
    assert.equal(h.state.queueExpanded, true);
});

test('Tooltips: ui.updateRepeatBtn and ui.updateShuffleBtn preserve (R) and (S) hints', () => {
    const btnRepeat = { classList: createClassList(), innerHTML: '', title: '' };
    const btnShuffle = { classList: createClassList(), innerHTML: '', title: '' };
    const fsBtnRepeat = { classList: createClassList(), title: '' };
    const fsBtnShuffle = { classList: createClassList(), title: '' };
    const map = new Map([
        ['btn-repeat', btnRepeat],
        ['btn-shuffle', btnShuffle],
        ['fs-btn-repeat', fsBtnRepeat],
        ['fs-btn-shuffle', fsBtnShuffle]
    ]);
    const state = { repeat: 0, shuffle: false };
    const audio = { loop: false };

    const uiUpdaters = vm.runInNewContext(extractUiButtonUpdaters(uiSource), {
        document: { getElementById: (id) => map.get(id) || null },
        state,
        audio
    });

    uiUpdaters.updateRepeatBtn();
    assert.equal(btnRepeat.title, 'Repeat Off (R)');
    assert.equal(fsBtnRepeat.title, 'Repeat Off (R)');
    assert.equal(audio.loop, false);

    state.repeat = 1;
    uiUpdaters.updateRepeatBtn();
    assert.equal(btnRepeat.title, 'Repeat All (R)');
    assert.equal(fsBtnRepeat.title, 'Repeat All (R)');
    assert.equal(audio.loop, false);

    state.repeat = 2;
    uiUpdaters.updateRepeatBtn();
    assert.equal(btnRepeat.title, 'Repeat One (R)');
    assert.equal(fsBtnRepeat.title, 'Repeat One (R)');
    assert.equal(audio.loop, true);

    uiUpdaters.updateShuffleBtn();
    assert.equal(btnShuffle.title, 'Shuffle Off (S)');
    assert.equal(fsBtnShuffle.title, 'Shuffle Off (S)');

    state.shuffle = true;
    uiUpdaters.updateShuffleBtn();
    assert.equal(btnShuffle.title, 'Shuffle On (S)');
    assert.equal(fsBtnShuffle.title, 'Shuffle On (S)');
});

test('Tooltips: index.html desktop and fullscreen player buttons advertise aligned shortcuts', () => {
    assert.ok(!indexHtml.includes('title="Previous Track (K)"'), 'Stale Previous Track (K) tooltip should be removed');
    assert.ok(!indexHtml.includes('title="Next Track (L)"'), 'Stale Next Track (L) tooltip should be removed');

    const prevMatches = indexHtml.match(/title="Previous Track \(Shift\+←\)"/g) || [];
    const nextMatches = indexHtml.match(/title="Next Track \(Shift\+→\)"/g) || [];
    const shuffleMatches = indexHtml.match(/title="Shuffle \(S\)"/g) || [];
    const repeatMatches = indexHtml.match(/title="Repeat \(R\)"/g) || [];

    assert.equal(prevMatches.length, 2, 'Desktop and fullscreen Previous Track tooltips should match Shift+←');
    assert.equal(nextMatches.length, 2, 'Desktop and fullscreen Next Track tooltips should match Shift+→');
    assert.equal(shuffleMatches.length, 2, 'Desktop and fullscreen Shuffle tooltips should advertise (S)');
    assert.equal(repeatMatches.length, 2, 'Desktop and fullscreen Repeat tooltips should advertise (R)');
    assert.ok(indexHtml.includes('id="btn-lyrics"') && indexHtml.includes('title="Lyrics (L)"'), 'Lyrics button should keep Lyrics (L)');
});
