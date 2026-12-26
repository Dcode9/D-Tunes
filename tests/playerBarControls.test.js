const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');
const playerSrc = fs.readFileSync(path.join(rootDir, 'src/js/player.js'), 'utf8');
const mainSrc = fs.readFileSync(path.join(rootDir, 'src/js/main.js'), 'utf8');
const desktopSrc = fs.readFileSync(path.join(rootDir, 'src/js/desktop.js'), 'utf8');
const cspSrc = fs.readFileSync(path.join(rootDir, 'src/js/csp-handlers.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.join(rootDir, 'src/css/styles.css'), 'utf8');

function createMockElement(id = '') {
    const attrs = new Map();
    const classes = new Set();
    return {
        id,
        value: '1',
        style: {},
        dataset: {},
        innerHTML: '',
        title: '',
        textContent: '',
        classList: {
            add: (...cls) => cls.forEach(c => classes.add(c)),
            remove: (...cls) => cls.forEach(c => classes.delete(c)),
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
            contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null)
    };
}

function loadPlayerAndUpdateVolumeUI() {
    const storage = new Map();
    const localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k)
    };
    const nodes = new Map([
        ['volume-slider', createMockElement('volume-slider')],
        ['volume-fill', createMockElement('volume-fill')],
        ['volume-edge-marker', createMockElement('volume-edge-marker')],
        ['btn-volume-mute', createMockElement('btn-volume-mute')]
    ]);
    const audio = { volume: 1, muted: false, paused: true, currentTime: 0, duration: 0, addEventListener() {} };
    const document = {
        activeElement: null,
        getElementById: (id) => nodes.get(id) || null
    };
    const windowObj = {};
    const ctx = {
        window: windowObj,
        document,
        localStorage,
        audio,
        state: { likedIds: [], libraryIds: [], queue: [], userQueue: [], playHistory: [], currentTrack: null },
        songStore: { songs: new Map(), getByTrackId: () => null },
        ui: { updateMetadata() {}, renderPlaylists() {}, renderLibraryLists() {}, syncTrackLikeButtons() {} },
        cloudLibrary: { setLiked() {}, setLibrary() {} },
        recommendationEvents: { record() {} },
        persist: { save() {} },
        console,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        JSON,
        setTimeout,
        clearTimeout
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);

    // Load window.updateVolumeUI from main.js
    const updateVolumeMatch = mainSrc.match(/window\.updateVolumeUI\s*=\s*function\s*\(val\)\s*\{[\s\S]*?\n        \};/);
    assert.ok(updateVolumeMatch, 'window.updateVolumeUI should exist in src/js/main.js');
    vm.runInContext(updateVolumeMatch[0], ctx);

    // Load volume methods from player.js
    const volBlockMatch = playerSrc.match(/_lastNonZeroVolume:\s*0\.8,[\s\S]*?toggleMute:\s*\(\)\s*=>\s*\{[\s\S]*?\n            \},/);
    assert.ok(volBlockMatch, 'player.setVolume and player.toggleMute should exist in src/js/player.js');
    vm.runInContext(`const player = { ${volBlockMatch[0]} }; window.player = player; globalThis.player = player;`, ctx);

    return { ctx, player: ctx.player, windowObj, audio, localStorage, storage, nodes, document };
}

test('player.toggleMute saves prior web volume, mutes to 0, and restores prior volume', () => {
    const { player, audio, storage, nodes } = loadPlayerAndUpdateVolumeUI();

    player.setVolume(0.42);
    assert.equal(audio.volume, 0.42);
    assert.equal(storage.get('dtunes_volume'), '0.42');
    assert.equal(nodes.get('volume-fill').style.width, '42%');
    assert.equal(nodes.get('volume-edge-marker').style.left, '42%');
    assert.equal(nodes.get('btn-volume-mute').getAttribute('aria-pressed'), 'false');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'low');

    player.toggleMute();
    assert.equal(audio.volume, 0);
    assert.equal(storage.get('dtunes_volume'), '0');
    assert.equal(nodes.get('btn-volume-mute').getAttribute('aria-pressed'), 'true');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'muted');

    player.toggleMute();
    assert.equal(audio.volume, 0.42);
    assert.equal(storage.get('dtunes_volume'), '0.42');
    assert.equal(nodes.get('btn-volume-mute').getAttribute('aria-pressed'), 'false');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'low');
});

test('player.toggleMute falls back to 0.8 when unmuting from initial 0', () => {
    const { player, audio, nodes } = loadPlayerAndUpdateVolumeUI();
    audio.volume = 0;
    player._lastNonZeroVolume = 0;

    player.toggleMute();
    assert.equal(audio.volume, 0.8);
    assert.equal(nodes.get('volume-fill').style.width, '80%');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'high');
    assert.equal(nodes.get('btn-volume-mute').getAttribute('aria-pressed'), 'false');
});

test('player.toggleMute works on Electron when window.dtunesVolume owns real volume and audio.volume is pinned to 1', () => {
    const { player, windowObj, audio, nodes } = loadPlayerAndUpdateVolumeUI();
    // Simulate Electron desktop.js patch
    windowObj.dtunesVolume = 0.65;
    audio.volume = 1;
    player.setVolume = (val) => {
        const v = Math.max(0, Math.min(1, Number(val)));
        windowObj.dtunesVolume = v;
        audio.volume = 1;
        if (v > 0) player._lastNonZeroVolume = v;
        windowObj.updateVolumeUI(v);
    };

    player.toggleMute();
    assert.equal(windowObj.dtunesVolume, 0);
    assert.equal(audio.volume, 1);
    assert.equal(nodes.get('btn-volume-mute').getAttribute('aria-pressed'), 'true');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'muted');

    player.toggleMute();
    assert.equal(windowObj.dtunesVolume, 0.65);
    assert.equal(audio.volume, 1);
    assert.equal(nodes.get('btn-volume-mute').getAttribute('aria-pressed'), 'false');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'high');
});

test('window.updateVolumeUI clamps values and updates fill, marker, slider, aria-pressed, and icons', () => {
    const { windowObj, nodes, document } = loadPlayerAndUpdateVolumeUI();

    windowObj.updateVolumeUI(1.5);
    assert.equal(nodes.get('volume-fill').style.width, '100%');
    assert.equal(nodes.get('volume-edge-marker').style.left, '100%');
    assert.equal(nodes.get('volume-slider').value, '1');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'high');

    windowObj.updateVolumeUI(0.25);
    assert.equal(nodes.get('volume-fill').style.width, '25%');
    assert.equal(nodes.get('volume-edge-marker').style.left, '25%');
    assert.equal(nodes.get('volume-slider').value, '0.25');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'low');

    // Does not clobber active slider while focused
    document.activeElement = nodes.get('volume-slider');
    windowObj.updateVolumeUI(0);
    assert.equal(nodes.get('volume-slider').value, '0.25');
    assert.equal(nodes.get('volume-fill').style.width, '0%');
    assert.equal(nodes.get('btn-volume-mute').getAttribute('aria-pressed'), 'true');
    assert.equal(nodes.get('btn-volume-mute').dataset.volumeState, 'muted');
});

test('index.html, main.js, desktop.js, csp-handlers.js, and styles.css wire timestamps, mute toggle, and volume sync cleanly', () => {
    // Player bar timestamps exist around #seek-bar-container
    const currIdx = indexHtml.indexOf('id="seek-current-time"');
    const barIdx = indexHtml.indexOf('id="seek-bar-container"');
    const durIdx = indexHtml.indexOf('id="seek-duration-time"');
    assert.ok(currIdx > 0 && barIdx > currIdx && durIdx > barIdx, 'index.html should place #seek-current-time before and #seek-duration-time after #seek-bar-container');

    // Desktop mute button has id and aria-pressed
    assert.match(indexHtml, /id="btn-volume-mute"[^>]*data-action="player\.toggleMute"[^>]*aria-pressed="false"/);

    // M shortcut and csp-handlers route directly to player.toggleMute()
    assert.match(mainSrc, /case 'm':\s*player\.toggleMute\(\);/);
    assert.doesNotMatch(cspSrc, /audio\.volume\s*>\s*0\s*\)\s*\?\s*0\s*:\s*0\.8/);

    // main.js loads saved web volume from localStorage and registers web-only volumechange listener
    assert.match(mainSrc, /localStorage\.getItem\('dtunes_volume'\)/);
    assert.match(mainSrc, /audio\.addEventListener\('volumechange',\s*\(\)\s*=>\s*\{\s*if\s*\(Number\.isFinite\(window\.dtunesVolume\)\)\s*return;/);

    // main.js updates #seek-current-time during seekBar input and change scrubbing
    assert.match(mainSrc, /seekBar\.addEventListener\('input'[\s\S]*?if\s*\(currTimeEl\)\s*currTimeEl\.textContent\s*=\s*utils\.formatTime\(Math\.floor\(nextTime\)\)/);
    assert.match(mainSrc, /seekBar\.addEventListener\('change'[\s\S]*?if\s*\(currTimeEl\)\s*currTimeEl\.textContent\s*=\s*utils\.formatTime\(Math\.floor\(nextTime\)\)/);

    // desktop.js applyVolume calls window.updateVolumeUI(v)
    assert.match(desktopSrc, /window\.updateVolumeUI\(v\)/);

    // Mobile full-player grid hides #seek-current-time and #seek-duration-time to avoid shifting the 5-column grid
    assert.match(stylesCss, /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#seek-current-time,\s*html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#seek-duration-time\s*\{\s*display:\s*none\s*!important;/);
});
