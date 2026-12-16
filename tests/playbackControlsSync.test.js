'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const mainJs = fs.readFileSync(path.join(ROOT, 'src/js/main.js'), 'utf8');
const uiJs = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
const playerJs = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
const timerJs = fs.readFileSync(path.join(ROOT, 'src/js/timer.js'), 'utf8');
const cssText = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');

function createMockElement(id = '') {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
        id,
        value: '0',
        max: '100',
        disabled: false,
        title: '',
        innerHTML: '',
        textContent: '',
        style: {},
        dataset: {},
        isConnected: true,
        classList: {
            add: (...cls) => cls.forEach((c) => classes.add(c)),
            remove: (...cls) => cls.forEach((c) => classes.delete(c)),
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
            },
            contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        addEventListener: (ev, fn) => {
            if (!listeners.has(ev)) listeners.set(ev, []);
            listeners.get(ev).push(fn);
        },
        dispatchEvent: (ev) => {
            const type = typeof ev === 'string' ? ev : ev.type;
            const handlers = listeners.get(type) || [];
            handlers.forEach((fn) => fn(typeof ev === 'string' ? { type, stopPropagation: () => {}, preventDefault: () => {} } : ev));
        },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 36 }),
    };
}

test('Markup & CSS: main bar time readouts, mute button id, fullscreen range seekbar, and mobile grid rules', () => {
    const centerGroupMatch = indexHtml.match(/id="player-center-group"[\s\S]*?<\/div>\s*<!-- SUBTLE VERTICAL DIVIDER -->/);
    assert.ok(centerGroupMatch, '#player-center-group block should exist');
    assert.match(centerGroupMatch[0], /id="seek-current-time"/);
    assert.match(centerGroupMatch[0], /id="seek-bar-container"/);
    assert.match(centerGroupMatch[0], /id="seek-duration-time"/);
    assert.ok(
        centerGroupMatch[0].indexOf('id="seek-current-time"') < centerGroupMatch[0].indexOf('id="seek-bar-container"') &&
        centerGroupMatch[0].indexOf('id="seek-bar-container"') < centerGroupMatch[0].indexOf('id="seek-duration-time"'),
        '#seek-current-time and #seek-duration-time must flank #seek-bar-container'
    );

    assert.match(indexHtml, /<button[^>]*id="btn-volume-mute"[^>]*onclick="player\.toggleMute\(\)"/);
    assert.match(indexHtml, /id="fs-seek-bar-container"[\s\S]*?<input[^>]*type="range"[^>]*id="fs-seek-bar"/);
    assert.doesNotMatch(indexHtml, /id="fs-seek-bar-container"[^>]*onclick="ui\.handleFullscreenSeek/);

    assert.match(cssText, /\.seek-time-readout\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/s);
    assert.match(cssText, /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#seek-current-time/);
    assert.match(cssText, /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#seek-duration-time/);
});

test('Mute button UI: window.updateVolumeUI renders muted, low, and high states with accurate ARIA and tooltips', () => {
    const updateVolUiMatch = mainJs.match(/window\.updateVolumeUI = function\(val\) \{[\s\S]*?\n        \};/);
    assert.ok(updateVolUiMatch, 'window.updateVolumeUI should exist');

    const elements = {
        'volume-slider': createMockElement('volume-slider'),
        'volume-fill': createMockElement('volume-fill'),
        'volume-edge-marker': createMockElement('volume-edge-marker'),
        'btn-volume-mute': createMockElement('btn-volume-mute'),
    };
    const windowObj = {};
    const ctx = vm.createContext({
        window: windowObj,
        document: {
            activeElement: null,
            getElementById: (id) => elements[id] || null,
        },
        Math,
        Number,
        String,
    });
    vm.runInContext(updateVolUiMatch[0], ctx);

    const muteBtn = elements['btn-volume-mute'];

    windowObj.updateVolumeUI(0);
    assert.equal(muteBtn.title, 'Unmute (M)');
    assert.equal(muteBtn.getAttribute('aria-label'), 'Unmute');
    assert.equal(muteBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(muteBtn.dataset.volumeState, 'muted');
    assert.ok(muteBtn.classList.contains('is-muted'));
    const mutedSvg = muteBtn.innerHTML;

    windowObj.updateVolumeUI(0.3);
    assert.equal(muteBtn.title, 'Mute (M)');
    assert.equal(muteBtn.getAttribute('aria-label'), 'Mute');
    assert.equal(muteBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(muteBtn.dataset.volumeState, 'low');
    assert.ok(!muteBtn.classList.contains('is-muted'));
    const lowSvg = muteBtn.innerHTML;

    windowObj.updateVolumeUI(0.85);
    assert.equal(muteBtn.title, 'Mute (M)');
    assert.equal(muteBtn.getAttribute('aria-label'), 'Mute');
    assert.equal(muteBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(muteBtn.dataset.volumeState, 'high');
    const highSvg = muteBtn.innerHTML;

    assert.notEqual(mutedSvg, lowSvg, 'Muted SVG should differ from low-volume SVG');
    assert.notEqual(lowSvg, highSvg, 'Low-volume SVG should differ from high-volume SVG');
});

test('Time readouts & remaining-time toggle: syncs main bar and fullscreen and persists to localStorage', () => {
    const updateTimeMatch = mainJs.match(/window\.updateTimeReadouts = function\(currentTime, duration\) \{[\s\S]*?\n        \};/);
    const toggleRemMatch = mainJs.match(/window\.toggleRemainingTimeMode = function\(\) \{[\s\S]*?\n        \};/);
    assert.ok(updateTimeMatch && toggleRemMatch, 'Time readout helpers should exist in src/js/main.js');

    const elements = {
        'seek-current-time': createMockElement('seek-current-time'),
        'seek-duration-time': createMockElement('seek-duration-time'),
        'fs-curr-time': createMockElement('fs-curr-time'),
        'fs-dur-time': createMockElement('fs-dur-time'),
    };
    const storage = new Map();
    const state = { showRemainingTime: false, currentTrack: { duration: 228 } };
    const audio = { currentTime: 84, duration: 228 };
    const windowObj = {};

    const ctx = vm.createContext({
        window: windowObj,
        state,
        audio,
        document: { getElementById: (id) => elements[id] || null },
        safeStorage: {
            set: (k, v) => storage.set(k, String(v)),
            get: (k, fb = null) => (storage.has(k) ? storage.get(k) : fb),
        },
        utils: {
            formatTime: (secs) => {
                if (isNaN(secs) || secs < 0) return '0:00';
                const m = Math.floor(secs / 60);
                const s = Math.floor(secs % 60);
                return `${m}:${String(s).padStart(2, '0')}`;
            },
        },
        Math,
        Number,
        String,
    });
    vm.runInContext(`${updateTimeMatch[0]}\n${toggleRemMatch[0]}`, ctx);

    windowObj.updateTimeReadouts(84, 228);
    assert.equal(elements['seek-current-time'].textContent, '1:24');
    assert.equal(elements['fs-curr-time'].textContent, '1:24');
    assert.equal(elements['seek-duration-time'].textContent, '3:48');
    assert.equal(elements['fs-dur-time'].textContent, '3:48');

    windowObj.toggleRemainingTimeMode();
    assert.equal(state.showRemainingTime, true);
    assert.equal(storage.get('dtunes_show_remaining_time'), '1');
    assert.equal(elements['seek-duration-time'].textContent, '-2:24');
    assert.equal(elements['fs-dur-time'].textContent, '-2:24');
    assert.equal(elements['seek-duration-time'].getAttribute('aria-pressed'), 'true');
    assert.equal(elements['fs-dur-time'].getAttribute('aria-pressed'), 'true');

    windowObj.toggleRemainingTimeMode();
    assert.equal(state.showRemainingTime, false);
    assert.equal(storage.get('dtunes_show_remaining_time'), '0');
    assert.equal(elements['seek-duration-time'].textContent, '3:48');
    assert.equal(elements['fs-dur-time'].textContent, '3:48');
});

test('Shuffle & Repeat sync: ui.updateShuffleBtn and ui.updateRepeatBtn sync main and fullscreen without setting audio.loop', () => {
    const repeatMatch = uiJs.match(/updateRepeatBtn:\s*\(\)\s*=>\s*\{[\s\S]*?\n            \},/);
    const shuffleMatch = uiJs.match(/updateShuffleBtn:\s*\(\)\s*=>\s*\{[\s\S]*?\n            \},/);
    assert.ok(repeatMatch && shuffleMatch, 'updateRepeatBtn and updateShuffleBtn should exist in src/js/ui.js');

    const elements = {
        'btn-repeat': createMockElement('btn-repeat'),
        'fs-btn-repeat': createMockElement('fs-btn-repeat'),
        'btn-shuffle': createMockElement('btn-shuffle'),
        'fs-btn-shuffle': createMockElement('fs-btn-shuffle'),
    };
    const state = { shuffle: false, repeat: 0 };
    const audio = { loop: true };
    const ctx = vm.createContext({
        state,
        audio,
        document: { getElementById: (id) => elements[id] || null },
    });
    const uiObj = vm.runInContext(`({ ${repeatMatch[0]} ${shuffleMatch[0]} })`, ctx);

    // Shuffle on -> syncs both buttons
    state.shuffle = true;
    uiObj.updateShuffleBtn();
    assert.ok(elements['btn-shuffle'].classList.contains('active-state'));
    assert.ok(elements['fs-btn-shuffle'].classList.contains('active-state'));
    assert.equal(elements['btn-shuffle'].title, 'Shuffle On (S)');
    assert.equal(elements['fs-btn-shuffle'].title, 'Shuffle On (S)');

    // Repeat One -> syncs both buttons with Repeat One "1" badge and keeps audio.loop false
    state.repeat = 2;
    uiObj.updateRepeatBtn();
    assert.ok(elements['btn-repeat'].classList.contains('active-state'));
    assert.ok(elements['fs-btn-repeat'].classList.contains('active-state'));
    assert.equal(elements['btn-repeat'].title, 'Repeat One (R)');
    assert.equal(elements['fs-btn-repeat'].title, 'Repeat One (R)');
    assert.match(elements['btn-repeat'].innerHTML, />1<\/text>/);
    assert.match(elements['fs-btn-repeat'].innerHTML, />1<\/text>/);
    assert.equal(audio.loop, false, 'audio.loop must remain false even in Repeat One');

    // Fullscreen init delegates to updateShuffleBtn and updateRepeatBtn
    assert.match(uiJs, /updateFullscreenPlayer:[\s\S]*?ui\.updateShuffleBtn\(\);[\s\S]*?ui\.updateRepeatBtn\(\);/);
});

test('Repeat One + End-of-Track Sleep Timer: audio.loop stays false and ended listener pauses instead of looping', () => {
    assert.doesNotMatch(uiJs, /audio\.loop\s*=\s*\(state\.repeat\s*===\s*2\)/);
    assert.doesNotMatch(playerJs, /audio\.loop\s*=\s*\(state\.repeat\s*===\s*2\)/);

    const endedIdx = mainJs.lastIndexOf("audio.addEventListener('ended', () => {");
    assert.ok(endedIdx !== -1, 'ended listener should exist in src/js/main.js');
    const endedSlice = mainJs.slice(endedIdx, endedIdx + 1400);
    const sleepIdx = endedSlice.indexOf('sleepTimer.onTrackEnded()');
    const repeatOneIdx = endedSlice.indexOf('state.repeat === 2');
    assert.ok(sleepIdx !== -1 && repeatOneIdx !== -1 && sleepIdx < repeatOneIdx,
        'sleepTimer.onTrackEnded() must run before state.repeat === 2 replay branch');

    // Execute sleepTimer.onTrackEnded in VM to confirm pause + timer clear
    let pausedCount = 0;
    const ctx = vm.createContext({
        window: {},
        document: { getElementById: () => null },
        audio: { volume: 0.8 },
        player: { pause: () => { pausedCount += 1; } },
        ui: { showToast: () => {}, toggleSleepTimerModal: () => {} },
        setInterval: () => 1,
        clearInterval: () => {},
        Date,
        Math,
        Number,
        parseInt,
        isNaN,
    });
    vm.runInContext(timerJs, ctx);
    const timer = ctx.window.sleepTimer;

    timer.start('end-of-track');
    assert.equal(timer.mode, 'end-of-track');
    const handled = timer.onTrackEnded();
    assert.equal(handled, true);
    assert.equal(pausedCount, 1);
    assert.equal(timer.mode, 'off');
});
