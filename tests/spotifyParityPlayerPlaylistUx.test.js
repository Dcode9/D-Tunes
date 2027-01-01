const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function assertNoNestedButtons(html, label) {
  const tokens = html.match(/<\/?button\b[^>]*>/gi) || [];
  let depth = 0;
  for (const tok of tokens) {
    if (/^<\/button/i.test(tok)) {
      depth -= 1;
      assert.ok(depth >= 0, `${label}: unmatched </button>`);
    } else {
      depth += 1;
      assert.equal(depth, 1, `${label}: nested <button> detected in:\n${html}`);
    }
  }
  assert.equal(depth, 0, `${label}: unclosed <button>`);
}

function makeFakeElement(id = '') {
  const classes = new Set();
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  return {
    id,
    textContent: '',
    innerHTML: '',
    value: '',
    disabled: false,
    title: '',
    dataset: {},
    style: {
      setProperty: () => {},
      removeProperty: () => {},
    },
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (x, force) => {
        if (force === undefined) {
          if (classes.has(x)) { classes.delete(x); return false; }
          classes.add(x); return true;
        }
        if (force) classes.add(x); else classes.delete(x);
        return !!force;
      },
      contains: (x) => classes.has(x),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => attrs.delete(k),
    appendChild: (c) => { children.push(c); return c; },
    addEventListener: (evt, fn) => listeners.set(evt, fn),
    removeEventListener: (evt) => listeners.delete(evt),
    querySelector: () => null,
    querySelectorAll: () => [],
    focus: () => {},
    scrollTo: () => {},
    getBoundingClientRect: () => ({ left: 100, top: 100, right: 140, bottom: 140, width: 40, height: 40 }),
    _classes: classes,
    _attrs: attrs,
    _children: children,
  };
}

function loadUiSandbox(extra = {}) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeFakeElement(id));
    return elements.get(id);
  };
  const state = Object.assign({
    currentTrack: null,
    queue: [],
    userQueue: [],
    autoplayQueue: [],
    autoplayEnabled: true,
    playHistory: [],
    playlists: {},
    likedIds: [],
    likedArtists: [],
    savedAlbums: [],
    idx: 0,
    playing: false,
    shuffle: false,
    repeat: 0,
    fullscreenMode: false,
    songDetailsExpanded: false,
    queueExpanded: false,
    queueVisibleLimit: 50,
    queueContextName: '',
    shuffledOrder: [],
    shufflePointer: 0,
    activeView: 'home',
  }, extra.state || {});

  const calls = [];
  const storage = new Map();
  const sandbox = {
    window: null,
    console,
    setTimeout,
    clearTimeout,
    FALLBACK_ART: 'DTunes.svg',
    sanitizeImageUrl: (u) => String(u || 'DTunes.svg'),
    utils: {
      escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
      escapeJs: (s) => String(s ?? '').replace(/'/g, "\\'"),
      formatTime: (s) => {
        const n = Math.max(0, Math.floor(Number(s) || 0));
        return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
      },
      getRelativeDateLabel: () => 'Today',
    },
    songStore: {
      _map: new Map(),
      _seq: 1,
      add(s) {
        const k = `s_${this._seq++}`;
        this._map.set(k, s);
        return k;
      },
      get(k) { return this._map.get(k); },
    },
    state,
    audio: { volume: 1, muted: false, loop: false, paused: true, currentTime: 0, duration: 200 },
    player: {
      isLiked: (id) => state.likedIds.some((x) => String(x?.id ?? x) === String(id)),
      playCollection: (songs, idx, title, opts) => calls.push({ fn: 'playCollection', songs, idx, title, opts }),
      removeFromQueue: (sec, idx) => calls.push({ fn: 'removeFromQueue', sec, idx }),
    },
    cloudLibrary: {
      savePlaylist: (name) => calls.push({ fn: 'savePlaylist', name }),
      upsertPlaylist: (name, songs) => calls.push({ fn: 'upsertPlaylist', name, count: songs.length }),
      deletePlaylist: (name) => calls.push({ fn: 'deletePlaylist', name }),
    },
    recommendationEvents: { record: () => {} },
    ctxMenu: { activeStoreId: null, hide: () => {} },
    deviceMode: { isMobileUI: () => false },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: {},
    updateMarquees: () => {},
    primeNextTrack: () => {},
    generateShuffledQueue: () => {},
    persist: { save: () => {} },
    document: {
      body: makeFakeElement('body'),
      documentElement: makeFakeElement('html'),
      getElementById: (id) => getEl(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeFakeElement(tag),
      addEventListener: () => {},
    },
  };
  sandbox.window = sandbox;
  const uiSrc = `${read('src/js/ui.js')}\nglobalThis.__exportedUi = ui;`;
  vm.runInNewContext(uiSrc, sandbox, { filename: 'src/js/ui.js' });
  return { ui: sandbox.__exportedUi, state, calls, getEl, sandbox };
}

test('Solution 1: Clickable artist & album links across players, cards, rows, and Song Intel with zero nested buttons', () => {
  const indexHtml = read('index.html');

  // Player surfaces use native <button type="button" data-action="ui.openCurrentArtist">
  assert.match(indexHtml, /<button[^>]*id="p-artist"[^>]*data-action="ui\.openCurrentArtist"/);
  assert.match(indexHtml, /<button[^>]*id="fullscreen-mini-artist"[^>]*data-action="ui\.openCurrentArtist"/);
  assert.match(indexHtml, /<button[^>]*id="fullscreen-hero-artist"[^>]*data-action="ui\.openCurrentArtist"/);
  assert.match(indexHtml, /id="cm-go-artist"/);
  assert.match(indexHtml, /id="cm-go-album"/);
  assert.match(indexHtml, /id="cm-remove-from-playlist"/);

  const { ui, state, getEl } = loadUiSandbox();
  const sampleSong = {
    id: 'trk-1',
    name: 'Midnight Glass',
    artist: 'Arijit Singh, Pritam',
    artistId: 'art-42',
    albumId: 'alb-99',
    album: 'Night Drive',
    img: 'https://example.com/art.jpg',
    duration: 215,
  };
  const sampleArtist = {
    id: 'art-42',
    name: 'Arijit Singh',
    artist: 'Artist',
    type: 'artist',
    img: 'https://example.com/artist.jpg',
  };

  // Every renderer must emit clickable .dt-artist-link and ZERO nested <button> tags
  const songCardHtml = ui.createCard(sampleSong);
  assertNoNestedButtons(songCardHtml, 'createCard(song)');
  assert.match(songCardHtml, /class="dt-artist-link[^"]*"[^>]*data-action="ui\.openArtist"[^>]*data-arg="art-42"[^>]*data-arg2="Arijit Singh"/);

  const artistCardHtml = ui.createCard(sampleArtist);
  assertNoNestedButtons(artistCardHtml, 'createCard(artist)');
  assert.match(artistCardHtml, /class="sc-artist-play-btn"[^>]*data-action="playContext"[^>]*data-arg="artist"[^>]*data-arg2="art-42"/);

  const npHtml = ui.createNowPlayingInner(sampleSong, '', 's1', 'queue', 'data-action="playSongById" data-arg="s1"');
  assertNoNestedButtons(npHtml, 'createNowPlayingInner');
  assert.match(npHtml, /dt-artist-link/);

  const songPillHtml = ui.createSongPill(sampleSong, "playSongById('s1')", 'quicksearch');
  assertNoNestedButtons(songPillHtml, 'createSongPill');
  assert.match(songPillHtml, /dt-artist-link/);

  const queuePillHtml = ui.createQueuePill(sampleSong, 'manual', 0);
  assertNoNestedButtons(queuePillHtml, 'createQueuePill');
  assert.match(queuePillHtml, /dt-artist-link/);

  const autoplayPillHtml = ui.createAutoplayQueuePill(sampleSong, 0);
  assertNoNestedButtons(autoplayPillHtml, 'createAutoplayQueuePill');
  assert.match(autoplayPillHtml, /dt-artist-link/);

  const listRowHtml = ui.createListRow(sampleSong, 'My Mix');
  assertNoNestedButtons(listRowHtml, 'createListRow');
  assert.match(listRowHtml, /dt-artist-link/);

  // Song Intel album tile becomes clickable button when albumId exists, static div otherwise
  state.currentTrack = sampleSong;
  ui.renderSongDetails({ album: 'Night Drive', albumId: 'alb-99', duration: 215 });
  const detailsHtml = getEl('song-details-content').innerHTML;
  assertNoNestedButtons(detailsHtml, 'renderSongDetails(with albumId)');
  assert.match(detailsHtml, /<button[^>]*dt-album-tile-btn[^>]*data-action="ui\.openAlbum"[^>]*data-arg="alb-99"/);

  state.currentTrack = { id: 'trk-2', name: 'No Album', artist: 'Unknown' };
  ui.renderSongDetails({ album: 'Single', duration: 180 });
  const staticDetailsHtml = getEl('song-details-content').innerHTML;
  assert.doesNotMatch(staticDetailsHtml, /dt-album-tile-btn/);
});

test('Solution 2: Repeat/Shuffle dynamic titles append (R)/(S) and sync fullscreen buttons', () => {
  const indexHtml = read('index.html');
  assert.match(indexHtml, /data-action="player\.prev"[^>]*title="Previous Track \(Shift\+A \/ Shift\+Left\)"/);
  assert.match(indexHtml, /data-action="player\.next"[^>]*title="Next Track \(Shift\+D \/ Shift\+Right\)"/);
  assert.match(indexHtml, /S,\s*R/);
  assert.match(indexHtml, /Shift\+A/);

  const { ui, state, getEl } = loadUiSandbox();
  state.shuffle = true;
  ui.updateShuffleBtn();
  assert.equal(getEl('btn-shuffle').title, 'Shuffle On (S)');
  assert.equal(getEl('fs-btn-shuffle').title, 'Shuffle On (S)');

  state.repeat = 2;
  ui.updateRepeatBtn();
  assert.equal(getEl('btn-repeat').title, 'Repeat One (R)');
  assert.equal(getEl('fs-btn-repeat').title, 'Repeat One (R)');
});

test('Solution 3: Full track actions, volume, sleep timer, and interactive fullscreen queue', () => {
  const indexHtml = read('index.html');
  for (const id of ['p-more-btn', 'btn-sleep-timer', 'm-btn-sleep-timer', 'm-btn-more', 'fs-more-btn', 'fs-btn-sleep-timer', 'fs-btn-volume-mute', 'fs-volume-slider']) {
    assert.ok(indexHtml.includes(`id="${id}"`), `index.html must include #${id}`);
  }

  const { ui, state, getEl } = loadUiSandbox({
    state: {
      fullscreenMode: true,
      userQueue: [
        { id: 'q1', name: 'Track One', artist: 'Artist A', img: 'a.jpg', duration: 180 },
        { id: 'q2', name: 'Track Two', artist: 'Artist B', img: 'b.jpg', duration: 200 },
      ],
    },
  });

  ui.updateFullscreenQueue();
  const fsQueueHtml = getEl('fullscreen-queue-list').innerHTML;
  assertNoNestedButtons(fsQueueHtml, 'updateFullscreenQueue');
  assert.match(fsQueueHtml, /class="queue-reorder-row/);
  assert.match(fsQueueHtml, /class="queue-drag-handle/);
  assert.match(fsQueueHtml, /data-action="ui\.moveQueueItem"/);
  assert.match(fsQueueHtml, /data-action="player\.removeFromQueue"/);
  assert.match(fsQueueHtml, /dt-artist-link/);
});

test('Solution 4: Unified shuffle buttons, duplicate/added toasts, inline remove undo, and 6s playlist delete undo', () => {
  const indexHtml = read('index.html');
  for (const id of [
    'playlist-shuffle',
    'album-shuffle',
    'artist-shuffle',
    'liked-shuffle',
    'cm-pl-shuffle',
    'pl-sel-new-name',
    'pl-sel-create-btn',
    'playlist-delete-confirm-modal',
    'pl-del-confirm-btn',
    'pl-del-cancel-btn',
  ]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `index.html must include #${id}`);
  }

  const { ui, state, calls, getEl, sandbox } = loadUiSandbox({
    state: {
      playlists: {
        'Road Trip': [
          { id: 's1', name: 'Song 1', artist: 'Artist 1' },
          { id: 's2', name: 'Song 2', artist: 'Artist 2' },
        ],
      },
    },
  });

  // playPlaylist forwards { shuffle: true }
  ui.playPlaylist('Road Trip', { shuffle: true });
  const playCall = calls.find((c) => c.fn === 'playCollection');
  assert.ok(playCall, 'playPlaylist must invoke player.playCollection');
  assert.equal(playCall.opts.shuffle, true);

  // addSongToPlaylist duplicate vs added feedback
  let lastToast = null;
  const origToast = ui.showToast;
  ui.showToast = (msg, type, duration, opts) => { lastToast = { msg, type, duration, opts }; return origToast(msg, type, duration, opts); };

  sandbox.ctxMenu.activeStoreId = sandbox.songStore.add({ id: 's1', name: 'Song 1', artist: 'Artist 1' });
  ui.addSongToPlaylist('Road Trip');
  assert.match(lastToast?.msg || '', /Already in "Road Trip"/);
  assert.equal(state.playlists['Road Trip'].length, 2);

  sandbox.ctxMenu.activeStoreId = sandbox.songStore.add({ id: 's3', name: 'Song 3', artist: 'Artist 3' });
  ui.addSongToPlaylist('Road Trip');
  assert.match(lastToast?.msg || '', /Added "Song 3" to "Road Trip"/);
  assert.equal(state.playlists['Road Trip'].length, 3);

  // removeSongFromPlaylist shows Undo action and restores song at original index
  ui.removeSongFromPlaylist('Road Trip', 's2');
  assert.equal(state.playlists['Road Trip'].length, 2);
  assert.equal(lastToast?.opts?.actionLabel, 'Undo');
  lastToast.opts.onAction();
  assert.equal(state.playlists['Road Trip'].length, 3);
  assert.equal(state.playlists['Road Trip'][1].id, 's2');

  // Playlist delete confirmation modal + 6s Undo window
  ui.requestDeletePlaylist('Road Trip');
  assert.equal(getEl('playlist-delete-confirm-modal').classList.contains('hidden'), false);
  ui.confirmDeletePlaylist();
  assert.equal(state.playlists['Road Trip'], undefined, 'Playlist is hidden immediately on confirm');
  assert.equal(calls.some((c) => c.fn === 'deletePlaylist'), false, 'Cloud delete must wait for Undo window');
  assert.equal(lastToast?.opts?.actionLabel, 'Undo');
  lastToast.opts.onAction();
  assert.ok(Array.isArray(state.playlists['Road Trip']), 'Undo restores deleted playlist');
  assert.equal(state.playlists['Road Trip'].length, 3);
  ui.cancelPendingPlaylistDeletions();
});
