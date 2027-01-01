const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');
const mainSrc = fs.readFileSync(path.join(rootDir, 'src/js/main.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(rootDir, 'src/js/ui.js'), 'utf8');
const playerSrc = fs.readFileSync(path.join(rootDir, 'src/js/player.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

function createMockElement(id = '', initialClasses = []) {
    const attrs = new Map();
    const classes = new Set(initialClasses);
    const listeners = new Map();
    return {
        id,
        value: '0',
        max: '100',
        style: {},
        dataset: {},
        innerHTML: '',
        title: '',
        textContent: '',
        disabled: false,
        classList: {
            add: (...cls) => cls.forEach((c) => classes.add(c)),
            remove: (...cls) => cls.forEach((c) => classes.delete(c)),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classes.has(c)) classes.delete(c);
                    else classes.add(c);
                } else if (force) {
                    classes.add(c);
                } else {
                    classes.delete(c);
                }
            },
            contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        addEventListener: (evt, fn) => {
            if (!listeners.has(evt)) listeners.set(evt, []);
            listeners.get(evt).push(fn);
        },
        dispatch: (evt, payload = {}) => {
            for (const fn of listeners.get(evt) || []) fn(payload);
        },
    };
}

function formatTime(secs) {
    const total = Math.max(0, Math.floor(Number(secs) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

test('Requirement 1 & 2: global keydown guards SELECT, binds S/R/E, and syncs canonical PLAYER_SHORTCUTS tooltips', () => {
    const startIdx = mainSrc.indexOf('const SPACE_BYPASS_SELECTOR');
    const endIdx = mainSrc.indexOf('// Android Hardware Back Button', startIdx);
    assert.ok(startIdx !== -1 && endIdx > startIdx, 'Could not locate keydown block in src/js/main.js');
    const keydownSrc = mainSrc.slice(startIdx, endIdx);

    const calls = [];
    let keydownFn = null;
    const state = {
        keyboardShortcutsEnabled: true,
        fullscreenMode: false,
        songDetailsExpanded: false,
        queueExpanded: false,
        playing: true,
    };
    const nodes = new Map([
        ['btn-play', createMockElement('btn-play')],
        ['fs-btn-play', createMockElement('fs-btn-play')],
        ['btn-shuffle', createMockElement('btn-shuffle')],
        ['fs-btn-shuffle', createMockElement('fs-btn-shuffle')],
        ['btn-repeat', createMockElement('btn-repeat')],
        ['fs-btn-repeat', createMockElement('fs-btn-repeat')],
        ['btn-prev', createMockElement('btn-prev')],
        ['fs-btn-prev', createMockElement('fs-btn-prev')],
        ['btn-next', createMockElement('btn-next')],
        ['fs-btn-next', createMockElement('fs-btn-next')],
        ['btn-lyrics', createMockElement('btn-lyrics')],
        ['btn-equalizer', createMockElement('btn-equalizer')],
        ['btn-queue-desktop', createMockElement('btn-queue-desktop')],
        ['btn-volume-mute', createMockElement('btn-volume-mute')],
        ['search-input', { focus: () => calls.push('focusSearch'), select: () => {} }],
    ]);
    const windowObj = { dtunesVolume: 0.5 };
    const sandbox = {
        state,
        window: windowObj,
        audio: { currentTime: 30, volume: 0.5 },
        deviceMode: { isMobileUI: () => false },
        player: {
            togglePlay: () => calls.push('togglePlay'),
            toggleShuffle: () => calls.push('toggleShuffle'),
            toggleRepeat: () => calls.push('toggleRepeat'),
            prev: () => calls.push('prev'),
            next: () => calls.push('next'),
            seek: (t) => calls.push(`seek:${t}`),
            setVolume: (v) => calls.push(`volume:${v.toFixed(2)}`),
            toggleMute: () => calls.push('toggleMute'),
        },
        ui: {
            toggleSidebarLyrics: () => calls.push('lyrics'),
            toggleFullscreenPlayer: (v) => calls.push(`fullscreen:${v}`),
            toggleQueueBarButton: () => calls.push('queueBar'),
            toggleEqualizerModal: (v) => calls.push(`eq:${v}`),
            toggleLyricsModal: (v) => calls.push(`lyricsModal:${v}`),
            toggleMobilePlayer: (v) => calls.push(`mobilePlayer:${v}`),
            toggleSongDetails: () => calls.push('songDetails'),
            toggleQueue: (v) => calls.push(`queue:${v}`),
        },
        document: {
            body: { classList: { contains: () => false } },
            getElementById: (id) => nodes.get(id) || null,
            addEventListener: (evt, fn) => {
                if (evt === 'keydown') keydownFn = fn;
            },
        },
    };
    vm.runInNewContext(`${keydownSrc}\nsyncPlayerShortcutTooltips();`, sandbox);
    assert.equal(typeof keydownFn, 'function');
    assert.ok(windowObj.PLAYER_SHORTCUTS, 'window.PLAYER_SHORTCUTS must be exposed');

    const dispatch = (key, opts = {}) => {
        const target = {
            tagName: opts.tagName || 'DIV',
            isContentEditable: !!opts.isContentEditable,
            closest: (sel) => (opts.closestMatches && sel.includes(opts.closestMatches) ? {} : null),
        };
        keydownFn({
            key,
            ctrlKey: !!opts.ctrlKey,
            metaKey: !!opts.metaKey,
            altKey: !!opts.altKey,
            shiftKey: !!opts.shiftKey,
            defaultPrevented: false,
            isComposing: false,
            target,
            preventDefault: () => {},
        });
    };

    // SELECT guard: m, q, f, l, s, r, e must all be ignored when target is SELECT or inside SELECT
    calls.length = 0;
    for (const key of ['m', 'q', 'f', 'l', 's', 'r', 'e', 'k', ' ']) {
        dispatch(key, { tagName: 'SELECT', closestMatches: 'select' });
        dispatch(key, { tagName: 'OPTION', closestMatches: 'select' });
    }
    assert.deepEqual(calls, [], 'Shortcuts must never fire when focus is inside a <select>');

    // Active bindings outside form controls
    calls.length = 0;
    dispatch('s');
    dispatch('r');
    dispatch('e');
    dispatch('l');
    dispatch('k');
    dispatch('ArrowLeft', { shiftKey: true });
    dispatch('ArrowRight', { shiftKey: true });
    assert.deepEqual(calls, ['toggleShuffle', 'toggleRepeat', 'eq:undefined', 'lyrics', 'togglePlay', 'prev', 'next']);

    // keyboardShortcutsEnabled === false suppresses s and r too
    state.keyboardShortcutsEnabled = false;
    calls.length = 0;
    dispatch('s');
    dispatch('r');
    dispatch('e');
    assert.deepEqual(calls, [], 's, r, and e must respect state.keyboardShortcutsEnabled === false');

    // Tooltips synced from PLAYER_SHORTCUTS match active bindings
    assert.equal(nodes.get('btn-prev').title, 'Previous Track (Shift+ArrowLeft)');
    assert.equal(nodes.get('fs-btn-prev').title, 'Previous Track (Shift+ArrowLeft)');
    assert.equal(nodes.get('btn-next').title, 'Next Track (Shift+ArrowRight)');
    assert.equal(nodes.get('fs-btn-next').title, 'Next Track (Shift+ArrowRight)');
    assert.equal(nodes.get('btn-play').title, 'Play / Pause (Space / K)');
    assert.equal(nodes.get('fs-btn-play').title, 'Play / Pause (Space / K)');
    assert.equal(nodes.get('btn-shuffle').title, 'Shuffle (S)');
    assert.equal(nodes.get('fs-btn-shuffle').title, 'Shuffle (S)');
    assert.equal(nodes.get('btn-repeat').title, 'Repeat (R)');
    assert.equal(nodes.get('fs-btn-repeat').title, 'Repeat (R)');
    assert.equal(nodes.get('btn-lyrics').title, 'Lyrics (L)');
    assert.equal(nodes.get('btn-equalizer').title, 'Studio Equalizer & Bass Control (E)');
    assert.equal(nodes.get('btn-queue-desktop').title, 'Queue (Q)');
    assert.equal(nodes.get('btn-volume-mute').title, 'Mute (M)');

    // index.html static tooltips also match and do not contain stale (K)/(L) on prev/next
    assert.match(indexHtml, /id="btn-prev"[^>]*title="Previous Track \((?:Shift\+ArrowLeft|Shift\+A \/ Shift\+Left)\)"/);
    assert.match(indexHtml, /id="btn-next"[^>]*title="Next Track \((?:Shift\+ArrowRight|Shift\+D \/ Shift\+Right)\)"/);
    assert.match(indexHtml, /id="fs-btn-prev"[^>]*title="Previous Track \((?:Shift\+ArrowLeft|Shift\+A \/ Shift\+Left)\)"/);
    assert.match(indexHtml, /id="fs-btn-next"[^>]*title="Next Track \((?:Shift\+ArrowRight|Shift\+D \/ Shift\+Right)\)"/);
    assert.doesNotMatch(indexHtml, /title="Previous Track \(K\)"/);
    assert.doesNotMatch(indexHtml, /title="Next Track \(L\)"/);
});

test('Requirement 3 & 4: toggleEqualizerModal toggles on undefined and Shuffle/Repeat stay synced across bar and fullscreen', () => {
    const eqMatch = uiSrc.match(/toggleEqualizerModal:\s*\(show[^)]*\)\s*=>\s*\{[\s\S]*?\n            \},/);
    const repeatMatch = uiSrc.match(/updateRepeatBtn:\s*\(\)\s*=>\s*\{[\s\S]*?\n            \},/);
    const shuffleMatch = uiSrc.match(/updateShuffleBtn:\s*\(\)\s*=>\s*\{[\s\S]*?\n            \},/);
    assert.ok(eqMatch && repeatMatch && shuffleMatch, 'Expected ui methods in src/js/ui.js');

    const modal = createMockElement('equalizer-modal', ['hidden']);
    const btnShuffle = createMockElement('btn-shuffle');
    const fsBtnShuffle = createMockElement('fs-btn-shuffle');
    const btnRepeat = createMockElement('btn-repeat');
    const fsBtnRepeat = createMockElement('fs-btn-repeat');
    const nodes = new Map([
        ['equalizer-modal', modal],
        ['btn-shuffle', btnShuffle],
        ['fs-btn-shuffle', fsBtnShuffle],
        ['btn-repeat', btnRepeat],
        ['fs-btn-repeat', fsBtnRepeat],
    ]);

    let eqRenderCount = 0;
    const state = { shuffle: false, repeat: 0 };
    const audio = { loop: false };
    const ctx = {
        window: {
            PLAYER_SHORTCUTS: {
                shuffle: { hint: 'S' },
                repeat: { hint: 'R' },
            },
        },
        document: { getElementById: (id) => nodes.get(id) || null },
        state,
        audio,
        onRenderEq: () => { eqRenderCount++; },
    };
    vm.createContext(ctx);
    vm.runInContext(
        `const ui = {
            renderEqualizerSettings: () => onRenderEq(),
            ${eqMatch[0]}
            ${repeatMatch[0]}
            ${shuffleMatch[0]}
        }; globalThis.ui = ui;`,
        ctx
    );

    // Pressing E (show === undefined) opens closed modal, then closes open modal
    assert.equal(modal.classList.contains('hidden'), true);
    ctx.ui.toggleEqualizerModal();
    assert.equal(modal.classList.contains('hidden'), false);
    assert.equal(eqRenderCount, 1);
    ctx.ui.toggleEqualizerModal();
    assert.equal(modal.classList.contains('hidden'), true);

    // Explicit boolean calls remain deterministic
    ctx.ui.toggleEqualizerModal(true);
    assert.equal(modal.classList.contains('hidden'), false);
    ctx.ui.toggleEqualizerModal(true);
    assert.equal(modal.classList.contains('hidden'), false);
    ctx.ui.toggleEqualizerModal(false);
    assert.equal(modal.classList.contains('hidden'), true);

    // Shuffle syncs both bottom bar and fullscreen buttons
    state.shuffle = true;
    ctx.ui.updateShuffleBtn();
    assert.equal(btnShuffle.classList.contains('active-state'), true);
    assert.equal(fsBtnShuffle.classList.contains('active-state'), true);
    assert.equal(btnShuffle.title, 'Shuffle On (S)');
    assert.equal(fsBtnShuffle.title, 'Shuffle On (S)');
    assert.equal(fsBtnShuffle.getAttribute('aria-pressed'), 'true');

    state.shuffle = false;
    ctx.ui.updateShuffleBtn();
    assert.equal(btnShuffle.classList.contains('active-state'), false);
    assert.equal(fsBtnShuffle.classList.contains('active-state'), false);
    assert.equal(fsBtnShuffle.title, 'Shuffle Off (S)');

    // Repeat cycles Off -> All -> One (with '1' badge on BOTH #btn-repeat and #fs-btn-repeat)
    state.repeat = 1;
    ctx.ui.updateRepeatBtn();
    assert.equal(btnRepeat.classList.contains('active-state'), true);
    assert.equal(fsBtnRepeat.classList.contains('active-state'), true);
    assert.equal(fsBtnRepeat.title, 'Repeat All (R)');
    assert.equal(audio.loop, false);
    assert.ok(!fsBtnRepeat.innerHTML.includes('>1</text>'));

    state.repeat = 2;
    ctx.ui.updateRepeatBtn();
    assert.equal(btnRepeat.classList.contains('active-state'), true);
    assert.equal(fsBtnRepeat.classList.contains('active-state'), true);
    assert.equal(btnRepeat.title, 'Repeat One (R)');
    assert.equal(fsBtnRepeat.title, 'Repeat One (R)');
    assert.ok(btnRepeat.innerHTML.includes('>1</text>'), '#btn-repeat must render Repeat-One badge');
    assert.ok(fsBtnRepeat.innerHTML.includes('>1</text>'), '#fs-btn-repeat must render Repeat-One badge');
    assert.equal(audio.loop, true);

    // updateFullscreenPlayer delegates to shared updateShuffleBtn/updateRepeatBtn
    assert.match(uiSrc, /updateFullscreenPlayer:\s*\(\)\s*=>\s*\{[\s\S]*?ui\.updateShuffleBtn\(\);\s*ui\.updateRepeatBtn\(\);/);
});

test('Requirement 5 & 7: paused player.seek(35) and resetSeekbarAndTimes() sync both surfaces and target #visualizer-canvas', () => {
    const syncStart = playerSrc.indexOf('const syncPlayheadAndTimes =');
    const syncEnd = playerSrc.indexOf('const requestPlay =', syncStart);
    const seekMatch = playerSrc.match(/\n            seek:\s*\(time\)\s*=>\s*\{[\s\S]*?\n            \},/);
    assert.ok(syncStart !== -1 && syncEnd > syncStart && seekMatch, 'Expected syncPlayheadAndTimes, resetSeekbarAndTimes, and player.seek in src/js/player.js');

    // Ensure removed #viz-canvas is never queried in player.js
    assert.doesNotMatch(playerSrc, /viz-canvas/, 'src/js/player.js must not query removed #viz-canvas');

    const ids = [
        'seek-bar',
        'fs-seek-bar',
        'seek-current-time',
        'seek-duration-time',
        'fs-curr-time',
        'fs-dur-time',
        'seek-tooltip',
        'fs-seek-tooltip',
        'seek-edge-marker',
        'seek-bar-track',
        'visualizer-canvas',
        'fs-seek-edge-marker',
        'fs-seek-bar-track',
        'fs-visualizer-canvas',
        'fs-seek-progress',
    ];
    const nodes = new Map(ids.map((id) => [id, createMockElement(id)]));
    const audio = { currentTime: 0, duration: 60, paused: true };
    const state = { loaded: true, playing: false, currentTrack: { id: 't1', duration: 60 } };
    let drawStaticCalls = 0;
    let lyricsSyncedTo = null;
    let mediaPosCalls = 0;

    const ctx = {
        window: {},
        document: { activeElement: null, getElementById: (id) => nodes.get(id) || null },
        audio,
        state,
        currentProgress: 0,
        lastClipProgress: 0,
        utils: { formatTime },
        lyricsManager: { syncTime: (t) => { lyricsSyncedTo = t; } },
        viz: { start: () => {}, drawStatic: () => { drawStaticCalls++; } },
        updateMediaPosition: () => { mediaPosCalls++; },
    };
    vm.createContext(ctx);
    vm.runInContext(
        `${playerSrc.slice(syncStart, syncEnd)}\nconst player = { ${seekMatch[0]} };\nglobalThis.player = player;\nglobalThis.resetSeekbarAndTimes = resetSeekbarAndTimes;`,
        ctx
    );

    // Paused seek to 35s on a 60s track updates both desktop and fullscreen immediately
    ctx.player.seek(35);
    assert.equal(audio.currentTime, 35);
    assert.equal(nodes.get('seek-bar').value, 35);
    assert.equal(nodes.get('fs-seek-bar').value, 35);
    assert.equal(nodes.get('seek-current-time').textContent, '0:35');
    assert.equal(nodes.get('fs-curr-time').textContent, '0:35');
    const expectedPct = (35 / 60) * 100;
    assert.equal(nodes.get('seek-edge-marker').style.left, `${expectedPct}%`);
    assert.equal(nodes.get('fs-seek-edge-marker').style.left, `${expectedPct}%`);
    assert.equal(nodes.get('visualizer-canvas').style.clipPath, `inset(0 ${100 - expectedPct}% 0 0)`);
    assert.equal(nodes.get('fs-visualizer-canvas').style.clipPath, `inset(0 ${100 - expectedPct}% 0 0)`);
    assert.equal(drawStaticCalls, 1);
    assert.equal(lyricsSyncedTo, 35);
    assert.equal(mediaPosCalls, 1);

    // resetSeekbarAndTimes resets both visualizers and timestamps
    ctx.resetSeekbarAndTimes({ duration: 120 });
    assert.equal(audio.currentTime, 0);
    assert.equal(nodes.get('seek-current-time').textContent, '0:00');
    assert.equal(nodes.get('fs-curr-time').textContent, '0:00');
    assert.equal(nodes.get('seek-duration-time').textContent, '2:00');
    assert.equal(nodes.get('fs-dur-time').textContent, '2:00');
    assert.equal(nodes.get('visualizer-canvas').style.clipPath, 'inset(0 100% 0 0)');
    assert.equal(nodes.get('fs-visualizer-canvas').style.clipPath, 'inset(0 100% 0 0)');
});

test('Requirement 6: #seek-bar drag survives mouseleave and ends on window-level release or blur', () => {
    assert.doesNotMatch(
        mainSrc,
        /seekBar\.addEventListener\('mouseleave'/,
        'src/js/main.js must not cancel seekbar dragging on mouseleave'
    );
    const dragStart = mainSrc.indexOf("seekBar.addEventListener('mousedown'");
    const dragEnd = mainSrc.indexOf("const currTimeEl = document.getElementById('seek-current-time')", dragStart);
    assert.ok(dragStart !== -1 && dragEnd > dragStart, 'Could not locate seekbar drag listeners in src/js/main.js');
    const dragSrc = mainSrc.slice(dragStart, dragEnd);

    const seekBar = createMockElement('seek-bar');
    const container = createMockElement('seek-bar-container');
    const volContainer = createMockElement('volume-slider-container');
    const windowEl = createMockElement('window');
    const state = { isDragging: false };
    let persistCount = 0;

    const ctx = {
        seekBar,
        container,
        state,
        setDragging: (dragging) => {
            state.isDragging = dragging;
            container.classList.toggle('is-pressed', dragging);
            if (!dragging) persistCount++;
        },
        document: {
            getElementById: (id) => (id === 'volume-slider-container' ? volContainer : null),
        },
        window: windowEl,
    };
    vm.createContext(ctx);
    vm.runInContext(dragSrc, ctx);

    // mousedown starts drag; mouseleave does NOT cancel it; window mouseup ends it
    seekBar.dispatch('mousedown');
    assert.equal(state.isDragging, true);
    seekBar.dispatch('mouseleave');
    assert.equal(state.isDragging, true, 'state.isDragging must remain true after mouseleave');
    windowEl.dispatch('mouseup');
    assert.equal(state.isDragging, false, 'window mouseup must end dragging');
    assert.equal(persistCount, 1);

    // Also verify pointerup, pointercancel, touchend, touchcancel, and blur
    for (const releaseEvt of ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'blur']) {
        seekBar.dispatch('pointerdown');
        assert.equal(state.isDragging, true);
        windowEl.dispatch(releaseEvt);
        assert.equal(state.isDragging, false, `window ${releaseEvt} must end dragging`);
    }
});
