const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

test('Taskbar Progress: Paused songs use mode: normal (no yellow line)', () => {
  const mainJs = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');

  // Must NOT use { mode: 'paused' } or { mode: playing ? 'normal' : 'paused' }
  assert.doesNotMatch(mainJs, /setProgressBar\([^,]+,\s*\{\s*mode:\s*playing\s*\?\s*['"]normal['"]\s*:\s*['"]paused['"]\s*\}\)/);
  assert.doesNotMatch(mainJs, /setProgressBar\([^,]+,\s*\{\s*mode:\s*['"]paused['"]\s*\}\)/);

  // Must use mode: 'normal' so Windows renders the progress bar in the normal accent color
  assert.match(mainJs, /setProgressBar\(fraction,\s*\{\s*mode:\s*['"]normal['"]\s*\}\)/);
});

test('Bi-directional Volume Sync: winVolume emits change events without echo-loop', async () => {
  const winVolumeJs = fs.readFileSync(path.join(__dirname, '../winVolume.js'), 'utf8');

  // Verify winVolume extends EventEmitter
  assert.match(winVolumeJs, /class WinVolumeManager extends EventEmitter/);

  // Verify it handles VOL lines from stdout watcher
  assert.match(winVolumeJs, /if\s*\(line\.startsWith\(['"]VOL ['"]\)\)/);
  assert.match(winVolumeJs, /this\.emit\(['"]change['"],\s*vol\)/);

  // Verify Set method sets lastVol under lock to prevent echo
  assert.match(winVolumeJs, /lock\s*\(\s*syncRoot\s*\)\s*\{\s*lastVol\s*=\s*v;\s*\}/);
});

test('Bi-directional Volume Sync: main.js forwards system-volume-changed to renderer', () => {
  const mainJs = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');

  assert.match(mainJs, /winVolume\.on\(['"]change['"],\s*\(vol\)\s*=>\s*\{/);
  assert.match(mainJs, /mainWindow\.webContents\.send\(['"]system-volume-changed['"],\s*vol\)/);
});

test('Bi-directional Volume Sync: preload.js exposes volume and network APIs', () => {
  const preloadJs = fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8');

  assert.match(preloadJs, /onSystemVolumeChanged:\s*\(cb\)\s*=>/);
  assert.match(preloadJs, /checkNetwork:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(['"]net-is-online['"]\)/);
  assert.match(preloadJs, /onNetworkStatusChanged:\s*\(cb\)\s*=>/);
});

test('Bi-directional Volume Sync: desktop.js applies system volume to slider and avoids echo-back', () => {
  const desktopJs = fs.readFileSync(path.join(__dirname, '../src/js/desktop.js'), 'utf8');

  // Listening to system volume updates
  assert.match(desktopJs, /api\.onSystemVolumeChanged\s*\(/);

  // When fromSystem is true, slider.value is updated, but pushSystemVolume is NOT called
  assert.match(desktopJs, /if\s*\(!fromSystem\s*\|\|\s*!slider\._dtunesUserDragging\)\s*\{\s*slider\.value\s*=\s*v;\s*\}/);
  assert.match(desktopJs, /if\s*\(!fromSystem\)\s*\{\s*pushSystemVolume\(v\);\s*\}/);
});

test('Network Engine: Cold boot loads web origin first and falls back to local index.html on did-fail-load', () => {
  const mainJs = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');

  // Must NOT bypass TARGET_URL with an upfront !net.isOnline() shortcut
  assert.doesNotMatch(mainJs, /if\s*\(!net\.isOnline\(\)\s*&&\s*fs\.existsSync\(localIndexPath\)\)\s*\{/);
  // Must boot TARGET_URL first so the active service worker serves the cached shell
  assert.match(mainJs, /mainWindow\.loadURL\(TARGET_URL\)/);
  // Must keep did-fail-load fallback to packaged local index.html
  assert.match(mainJs, /did-fail-load[\s\S]*?mainWindow\.loadFile\(localIndexPath\)/);
});

test('Network Engine: Multi-angle connectivity engine with active probing', () => {
  const desktopJs = fs.readFileSync(path.join(__dirname, '../src/js/desktop.js'), 'utf8');

  // dtunesNetwork module exists
  assert.match(desktopJs, /const dtunesNetwork\s*=\s*\(function\s*\(\)\s*\{/);
  assert.match(desktopJs, /window\.dtunesNetwork\s*=\s*dtunesNetwork;/);
  assert.match(desktopJs, /window\.__dtunesIsOffline\s*=\s*\(\)\s*=>\s*dtunesNetwork\.isOffline\(\);/);

  // Active probe verifies actual WAN data
  assert.match(desktopJs, /async function verifyRealInternet\(\)/);
  assert.match(desktopJs, /https:\/\/tunes\.d-verse\.in\/assets\/favicon\.png\?_probe=/);
});

test('Network Engine: Mid-stream disconnect pauses cleanly without infinite retry loop', () => {
  const playerJs = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');

  // Mid-stream stall check when offline
  assert.match(playerJs, /_playbackPausedDueToNetwork/);
  assert.match(playerJs, /if\s*\(isOfflineNow\s*&&\s*!isDownloadedNow\)\s*\{[\s\S]*?audio\.pause\(\);/);

  // Error recovery does not hammer APIs when offline on non-downloaded tracks
  assert.match(playerJs, /recoverFromAudioError\s*=\s*async\s*\(\)\s*=>\s*\{[\s\S]*?if\s*\(isOfflineNow\s*&&\s*!isDownloadedNow\)/);

  // Reconnect listener restores playback
  assert.match(playerJs, /window\.addEventListener\(['"]dtunes:network-restored['"],\s*async\s*\(\)\s*=>/);
});

test('Network Engine: player.next and prev skip non-downloaded tracks while offline', () => {
  const playerJs = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');

  // player.next skips non-downloaded tracks when offline
  assert.match(playerJs, /next:\s*\(force\s*=\s*false\)\s*=>\s*\{[\s\S]*?if\s*\(isOfflineNow\)\s*\{[\s\S]*?!isOfflineBlockedTrack\(candidate\)/);

  // player.prev scans for previous offline-ready track
  assert.match(playerJs, /prev:\s*\(\)\s*=>\s*\{[\s\S]*?if\s*\(isOfflineNow\)\s*\{[\s\S]*?!isOfflineBlockedTrack\(candidate\)/);
});

test('Network Engine: api.js fail-fasts with isNetworkOffline()', () => {
  const apiJs = fs.readFileSync(path.join(__dirname, '../src/js/api.js'), 'utf8');

  assert.match(apiJs, /const isNetworkOffline\s*=\s*\(\)\s*=>/);
  assert.match(apiJs, /if\s*\(isNetworkOffline\(\)\)\s*\{\s*throw new Error\(['"]Offline['"]\);\s*\}/);
});

test('Windows SMTC & Control Center: Media Session metadata and actions are robust', () => {
  const uiJs = fs.readFileSync(path.join(__dirname, '../src/js/ui.js'), 'utf8');
  const playerJs = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');

  // 1. ui.js must NOT reference bare requestPlay / requestPause (which caused ReferenceError)
  assert.doesNotMatch(uiJs, /safeSetHandler\(['"]play['"],\s*requestPlay\)/);
  assert.doesNotMatch(uiJs, /safeSetHandler\(['"]pause['"],\s*requestPause\)/);

  // 2. Artwork must not pass raw SVG to MediaMetadata (Windows SMTC requires raster image)
  assert.match(uiJs, /artwork:\s*artworkList/);

  // 3. player.js registers SMTC action handlers and exposes media handlers
  assert.match(playerJs, /window\.__dtunesMediaHandlers/);
  assert.match(playerJs, /navigator\.mediaSession\.setActionHandler\(act,\s*fn\)/);
  assert.match(playerJs, /safeSet\(['"]play['"],/);
  assert.match(playerJs, /safeSet\(['"]pause['"],/);
  assert.match(playerJs, /safeSet\(['"]nexttrack['"],/);
  assert.match(playerJs, /safeSet\(['"]previoustrack['"],/);
});

function createVolumeRuntime({ initialStorage = {}, throwOnStorage = false } = {}) {
  const store = new Map(Object.entries(initialStorage));
  const localStorage = {
    getItem(k) {
      if (throwOnStorage) throw new Error('SecurityError');
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      if (throwOnStorage) throw new Error('QuotaExceededError');
      store.set(k, String(v));
    },
    removeItem(k) {
      if (throwOnStorage) throw new Error('SecurityError');
      store.delete(k);
    }
  };

  const volSlider = { value: '1', _dtunesUserDragging: false };
  const volFill = { style: { width: '100%' } };
  const volEdge = { style: { left: '100%' } };
  const audio = { volume: 1 };

  const elements = {
    'volume-slider': volSlider,
    'volume-fill': volFill,
    'volume-edge-marker': volEdge,
    'audio-el': audio
  };

  const document = {
    activeElement: null,
    getElementById(id) {
      return elements[id] || null;
    }
  };

  const stateJs = fs.readFileSync(path.join(__dirname, '../src/js/state.js'), 'utf8');
  const playerJs = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(__dirname, '../src/js/main.js'), 'utf8');

  const safeStorageMatch = stateJs.match(/const safeStorage = \{[\s\S]*?\n        \};/);
  const parseStoredMatch = stateJs.match(/const parseStoredVolume = [\s\S]*?\n        \};/);
  const setVolumeAndMuteMatch = playerJs.match(/setVolume:\s*\(val\)\s*=>\s*\{[\s\S]*?toggleMute:\s*\(\)\s*=>\s*\{[\s\S]*?\n            \},/);
  const updateVolUiMatch = mainJs.match(/window\.updateVolumeUI = function\(val\) \{[\s\S]*?\n        \};/);

  assert.ok(safeStorageMatch, 'safeStorage definition not found in src/js/state.js');
  assert.ok(parseStoredMatch, 'parseStoredVolume definition not found in src/js/state.js');
  assert.ok(setVolumeAndMuteMatch, 'setVolume and toggleMute definitions not found in src/js/player.js');
  assert.ok(updateVolUiMatch, 'window.updateVolumeUI definition not found in src/js/main.js');

  const windowObj = {};
  const ctx = vm.createContext({
    window: windowObj,
    document,
    localStorage,
    audio,
    Number,
    Math,
    String
  });

  vm.runInContext(`
    ${safeStorageMatch[0]}
    ${parseStoredMatch[0]}
    const state = {
      volume: parseStoredVolume('audioVolume', 1),
      lastNonZeroVolume: parseStoredVolume('lastNonZeroVolume', 0.8, { allowZero: false })
    };
    window.state = state;
    ${updateVolUiMatch[0]}
    const player = {
      ${setVolumeAndMuteMatch[0]}
    };
    window.player = player;
  `, ctx);

  return {
    window: windowObj,
    state: windowObj.state,
    player: windowObj.player,
    audio,
    volSlider,
    volFill,
    volEdge,
    document,
    store
  };
}

test('Volume Persistence: state initializes audioVolume and lastNonZeroVolume safely including muted 0 and private browsing', () => {
  // Default fallback when storage is empty
  const def = createVolumeRuntime();
  assert.equal(def.state.volume, 1);
  assert.equal(def.state.lastNonZeroVolume, 0.8);

  // Persisted volume and lastNonZeroVolume
  const saved = createVolumeRuntime({ initialStorage: { audioVolume: '0.35', lastNonZeroVolume: '0.35' } });
  assert.equal(saved.state.volume, 0.35);
  assert.equal(saved.state.lastNonZeroVolume, 0.35);

  // Reloading while muted (audioVolume === '0') keeps volume at 0
  const muted = createVolumeRuntime({ initialStorage: { audioVolume: '0', lastNonZeroVolume: '0.42' } });
  assert.equal(muted.state.volume, 0);
  assert.equal(muted.state.lastNonZeroVolume, 0.42);

  // Invalid / out-of-range / zero lastNonZeroVolume fall back safely
  const invalid = createVolumeRuntime({ initialStorage: { audioVolume: 'not-a-number', lastNonZeroVolume: '0' } });
  assert.equal(invalid.state.volume, 1);
  assert.equal(invalid.state.lastNonZeroVolume, 0.8);

  const outOfRange = createVolumeRuntime({ initialStorage: { audioVolume: '-0.5', lastNonZeroVolume: '2.5' } });
  assert.equal(outOfRange.state.volume, 1);
  assert.equal(outOfRange.state.lastNonZeroVolume, 0.8);

  // Private browsing where localStorage throws must not throw
  const priv = createVolumeRuntime({ throwOnStorage: true });
  assert.equal(priv.state.volume, 1);
  assert.equal(priv.state.lastNonZeroVolume, 0.8);
  assert.doesNotThrow(() => priv.player.setVolume(0.5));
  assert.equal(priv.audio.volume, 0.5);
});

test('Volume Persistence & Mute Sync: player.setVolume persists, clamps, tracks lastNonZeroVolume, and updates UI', () => {
  const rt = createVolumeRuntime();

  rt.player.setVolume('0.45');
  assert.equal(rt.audio.volume, 0.45);
  assert.equal(rt.state.volume, 0.45);
  assert.equal(rt.state.lastNonZeroVolume, 0.45);
  assert.equal(rt.store.get('audioVolume'), '0.45');
  assert.equal(rt.store.get('lastNonZeroVolume'), '0.45');
  assert.equal(rt.volSlider.value, '0.45');
  assert.equal(rt.volFill.style.width, '45%');
  assert.equal(rt.volEdge.style.left, '45%');

  // Clamping above 1 and below 0
  rt.player.setVolume(1.7);
  assert.equal(rt.audio.volume, 1);
  assert.equal(rt.volFill.style.width, '100%');

  rt.player.setVolume(-0.3);
  assert.equal(rt.audio.volume, 0);
  assert.equal(rt.state.volume, 0);
  assert.equal(rt.store.get('audioVolume'), '0');
  // Setting to 0 must NOT overwrite lastNonZeroVolume
  assert.equal(rt.state.lastNonZeroVolume, 1);
  assert.equal(rt.volSlider.value, '0');
  assert.equal(rt.volFill.style.width, '0%');
  assert.equal(rt.volEdge.style.left, '0%');

  // Invalid inputs are ignored without muting
  rt.player.setVolume(0.6);
  rt.player.setVolume('');
  rt.player.setVolume(null);
  rt.player.setVolume(NaN);
  assert.equal(rt.audio.volume, 0.6);
});

test('Volume Persistence & Mute Sync: player.toggleMute restores prior volume and falls back to 0.8 when missing', () => {
  const rt = createVolumeRuntime({ initialStorage: { audioVolume: '0.35', lastNonZeroVolume: '0.35' } });
  rt.audio.volume = rt.state.volume;

  // Mute from 0.35 -> 0
  rt.player.toggleMute();
  assert.equal(rt.audio.volume, 0);
  assert.equal(rt.state.volume, 0);
  assert.equal(rt.state.lastNonZeroVolume, 0.35);
  assert.equal(rt.store.get('audioVolume'), '0');
  assert.equal(rt.store.get('lastNonZeroVolume'), '0.35');
  assert.equal(rt.volSlider.value, '0');
  assert.equal(rt.volFill.style.width, '0%');

  // Unmute restores 0.35 (not hardcoded 0.8)
  rt.player.toggleMute();
  assert.equal(rt.audio.volume, 0.35);
  assert.equal(rt.state.volume, 0.35);
  assert.equal(rt.store.get('audioVolume'), '0.35');
  assert.equal(rt.volSlider.value, '0.35');
  assert.equal(rt.volFill.style.width, '35%');
  assert.equal(rt.volEdge.style.left, '35%');

  // Reloading muted with no lastNonZeroVolume falls back to 0.8 on unmute
  const mutedNoPrev = createVolumeRuntime({ initialStorage: { audioVolume: '0' } });
  mutedNoPrev.audio.volume = mutedNoPrev.state.volume;
  assert.equal(mutedNoPrev.audio.volume, 0);
  mutedNoPrev.player.toggleMute();
  assert.equal(mutedNoPrev.audio.volume, 0.8);
  assert.equal(mutedNoPrev.volFill.style.width, '80%');
});

test('Volume Controls Synchronization: initApp muted reload, M shortcut, mute button, and desktop.js applyVolume', () => {
  const mainJs = fs.readFileSync(path.join(__dirname, '../src/js/main.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const desktopJs = fs.readFileSync(path.join(__dirname, '../src/js/desktop.js'), 'utf8');

  // initApp restores audio.volume from state.volume and passes it directly (no `audio.volume || 1`)
  assert.doesNotMatch(mainJs, /window\.updateVolumeUI\(audio\.volume\s*\|\|\s*1\)/);
  assert.match(mainJs, /audio\.volume\s*=\s*initialVolume;/);
  assert.match(mainJs, /window\.updateVolumeUI\(initialVolume\);/);

  // M keyboard shortcut calls player.toggleMute()
  assert.match(mainJs, /case\s*['"]m['"]:\s*player\.toggleMute\(\);/);

  // Mute button in index.html calls player.toggleMute()
  assert.match(indexHtml, /onclick="player\.toggleMute\(\)"\s+aria-label="Volume Mute Toggle"/);

  // desktop.js applyVolume calls window.updateVolumeUI(v)
  assert.match(desktopJs, /if\s*\(typeof window\.updateVolumeUI === ['"]function['"][\s\S]*?\)\s*\{\s*window\.updateVolumeUI\(v\);\s*\}/);
});

