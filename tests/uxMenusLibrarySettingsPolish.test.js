const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Solution 1: Unified modal lifecycle registry, dialog ARIA on all 13 modals, and single-source shortcut map', () => {
  const html = read('index.html');
  const mainJs = read('src/js/main.js');
  const uiJs = read('src/js/ui.js');

  const modalIds = [
    'profile-modal',
    'playlist-modal',
    'vibe-mix-modal',
    'playlist-selector-modal',
    'playlist-editor-modal',
    'spotify-modal',
    'ytmusic-modal',
    'equalizer-modal',
    'sleep-timer-modal',
    'changelog-modal',
    'share-modal',
    'ai-report-modal',
    'review-submit-modal',
  ];

  for (const id of modalIds) {
    assert.ok(mainJs.includes(`id: '${id}'`), `MODAL_REGISTRY must include ${id}`);
    const tagRe = new RegExp(`<div[^>]*id="${id}"[^>]*>`, 'i');
    const match = html.match(tagRe);
    assert.ok(match, `index.html must include #${id}`);
    assert.match(match[0], /role="dialog"/, `#${id} must declare role="dialog"`);
    assert.match(match[0], /aria-modal="true"/, `#${id} must declare aria-modal="true"`);
    assert.match(match[0], /aria-labelledby="[^"]+"/, `#${id} must declare aria-labelledby`);
  }

  // #profile-modal has backdrop dismissal and close button
  const profileModalTag = html.match(/<div[^>]*id="profile-modal"[^>]*>/i);
  assert.ok(profileModalTag && /data-backdrop="1"/.test(profileModalTag[0]), '#profile-modal must support backdrop dismissal');
  assert.ok(mainJs.includes('window.DTUNES_MODAL_REGISTRY = MODAL_REGISTRY'), 'main.js must expose DTUNES_MODAL_REGISTRY');
  assert.ok(mainJs.includes('if (closeTopModal()) return true;'), 'popstate handler must dismiss top modal via closeTopModal');
  assert.ok(mainJs.includes("case 's':"), 'keydown must bind S to shuffle');
  assert.ok(mainJs.includes("case 'r':"), 'keydown must bind R to repeat');
  assert.ok(mainJs.includes('window.DTUNES_SHORTCUT_MAP = SHORTCUT_MAP'), 'main.js must expose single-source SHORTCUT_MAP');
  assert.ok(mainJs.includes('settings-shortcuts-reference'), 'main.js must render Settings shortcut reference');
  assert.ok(
    (uiJs.includes('Repeat Off (R)') && uiJs.includes('Shuffle On (S)'))
      || (uiJs.includes("'Repeat Off'") && uiJs.includes("'Shuffle On'") && uiJs.includes('`${label} (${hint})`')),
    'ui.js must include (R) and (S) shortcut hints in tooltips'
  );
});

test('Solution 2: Slim profile dropdown with merged header, 3 items, single auth button, and aria-expanded sync', () => {
  const html = read('index.html');
  const uiJs = read('src/js/ui.js');
  const stateJs = read('src/js/state.js');
  const ctxJs = read('src/js/context-menu.js');

  const ddStart = html.indexOf('id="profile-dropdown"');
  const ddEnd = html.indexOf('</header>', ddStart);
  assert.ok(ddStart !== -1 && ddEnd > ddStart, 'index.html must contain #profile-dropdown inside header');
  const ddSlice = html.slice(ddStart, ddEnd);
  assert.ok(ddSlice.includes('id="dd-avatar-letter"'), 'profile dropdown must show merged avatar letter');
  assert.ok(ddSlice.includes('id="dd-username"'), 'profile dropdown must show username');
  assert.ok(ddSlice.includes('id="dverse-account-status"'), 'profile dropdown must show cloud status');
  assert.ok(ddSlice.includes('id="dverse-auth-button"'), 'profile dropdown must include #dverse-auth-button');
  assert.ok(!ddSlice.includes('Switch / Sign Out'), 'duplicate Switch / Sign Out button must be removed');
  assert.ok(!ddSlice.includes('Import Spotify'), 'Import Spotify must not appear in slim profile dropdown');
  assert.ok(!ddSlice.includes('Import YT Music'), 'Import YT Music must not appear in slim profile dropdown');
  assert.ok(!ddSlice.includes('Report AI Output'), 'Report AI Output must not appear in slim profile dropdown');

  assert.match(html, /id="btn-header-avatar"[^>]*aria-expanded="false"/, '#btn-header-avatar must initialize aria-expanded="false"');
  assert.ok(uiJs.includes("trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false')"), 'toggleProfileDropdown must sync aria-expanded');
  assert.ok(ctxJs.includes('ui.closeProfileDropdown()'), 'context-menu.js must close profile dropdown via ui.closeProfileDropdown');
  assert.ok(stateJs.includes("authButton.classList.add('bg-white', 'text-black', 'hover:bg-white/90')"), 'signed-out auth button must use white pill styling');
});

test('Solution 3: Streamlined Library All tab removes featured cards and duplicate setup cards, caps previews, and consolidates empty state', () => {
  const html = read('index.html');
  const uiJs = read('src/js/ui.js');

  assert.ok(!html.includes('id="library-featured-cards"'), '#library-featured-cards must be removed');
  assert.ok(html.includes('id="library-all-empty-state"'), 'consolidated #library-all-empty-state must exist');
  assert.ok(html.includes('id="library-section-playlists"'), '#library-section-playlists must exist');
  assert.ok(html.includes('id="library-section-albums"'), '#library-section-albums must exist');
  assert.ok(html.includes('id="library-section-liked"'), '#library-section-liked must exist');
  assert.ok(html.includes('id="library-section-artists"'), '#library-section-artists must exist');

  assert.ok(uiJs.includes('if (grid) { grid.innerHTML = html; applyPlaylistCoverTints(grid); }'), 'All-tab #playlists-grid must render user playlists without duplicate setup cards');
  assert.ok(uiJs.includes('if (fullGrid) { fullGrid.innerHTML = html + actions; applyPlaylistCoverTints(fullGrid); }'), 'Playlists-tab #full-playlists-grid must keep setup action cards');
  assert.ok(uiJs.includes('liked.songs.slice(0, 6)'), 'All-tab liked songs preview must be capped at 6');
  assert.ok(uiJs.includes('allArtists.slice(0, 6)'), 'All-tab followed artists preview must be capped at 6');
  assert.ok(uiJs.includes('syncLibraryAllOverview:'), 'ui.js must define syncLibraryAllOverview');
  assert.ok(!uiJs.includes("getElementById('card-liked-count')"), 'unused #card-liked-count update must be removed');
});

test('Solution 4: Settings grouped into 4 cards, Master Equalizer launches modal, and dead controls removed', () => {
  const html = read('index.html');
  const uiJs = read('src/js/ui.js');
  const mainJs = read('src/js/main.js');
  const stateJs = read('src/js/state.js');

  const settingsStart = html.indexOf('id="view-settings"');
  assert.notEqual(settingsStart, -1, 'index.html must contain #view-settings');
  const settingsSlice = html.slice(settingsStart, settingsStart + 11000);

  assert.ok(settingsSlice.includes('Account &amp; Sync'), 'Settings must include Account & Sync card');
  assert.ok(settingsSlice.includes('Audio &amp; Playback'), 'Settings must include Audio & Playback card');
  assert.ok(settingsSlice.includes('Accessibility &amp; Controls'), 'Settings must include Accessibility & Controls card');
  assert.ok(settingsSlice.includes('Storage &amp; Support'), 'Settings must include Storage & Support card');
  assert.ok(settingsSlice.includes('id="settings-eq-preset-label"'), 'Settings must show compact Master Equalizer preset label');
  assert.ok(settingsSlice.includes('id="btn-settings-open-equalizer"'), 'Settings must include Open Equalizer launcher button');
  assert.ok(settingsSlice.includes('id="settings-shortcuts-reference"'), 'Settings must include keyboard shortcuts reference container');

  assert.ok(!html.includes('id="eq-bands"'), 'inline #eq-bands deck must be removed from Settings');
  assert.ok(!html.includes('id="btn-report-settings"'), 'duplicate #btn-report-settings must be removed');
  assert.ok(!html.includes('id="view-reviews"'), 'orphaned #view-reviews must be removed');
  assert.ok(!uiJs.includes("bandsId: 'eq-bands'"), 'renderEqualizerSettings must only manage #eq-modal-bands');
  assert.ok(!stateJs.includes('profile-dropdown-reviews'), 'state.js must not reference removed #profile-dropdown-reviews');
  assert.ok(!mainJs.includes('profile-dropdown-reviews'), 'main.js must not reference removed #profile-dropdown-reviews');
});

test('Solution 5: Inline song search in playlist view/modals, disabled empty actions, and collapsible Cover Studio', () => {
  const html = read('index.html');
  const uiJs = read('src/js/ui.js');
  const cspJs = read('src/js/csp-handlers.js');

  assert.ok(html.includes('id="playlist-btn-add-songs"'), 'playlist view must include Add Songs button');
  assert.ok(html.includes('id="playlist-inline-search-panel"'), 'playlist view must include inline search panel');
  assert.ok(html.includes('id="playlist-inline-song-search"'), 'playlist view must include inline search input');
  assert.ok(html.includes('id="pl-cover-toggle-btn"') && html.includes('id="pl-cover-studio-panel"'), 'create playlist modal must collapse Cover Studio');
  assert.ok(html.includes('id="edit-pl-cover-preview"'), 'playlist editor modal must include live cover preview');
  assert.ok(html.includes('id="edit-pl-song-search"'), 'playlist editor modal must include inline song search');
  assert.ok(html.includes('id="edit-pl-cover-toggle-btn"') && html.includes('id="edit-pl-cover-studio-panel"'), 'playlist editor modal must collapse Cover Studio');

  assert.ok(uiJs.includes('bindPlaylistSongSearch:'), 'ui.js must expose shared bindPlaylistSongSearch controller');
  assert.ok(uiJs.includes('playAllBtn.disabled = isEmpty;'), 'openPlaylist must disable Play All when empty');
  assert.ok(uiJs.includes('plPlayNext.disabled = isEmpty;'), 'openPlaylist must disable Play Next when empty');
  assert.ok(uiJs.includes('plAddQueue.disabled = isEmpty;'), 'openPlaylist must disable Add to Queue when empty');
  assert.ok(cspJs.includes("case 'ui.togglePlaylistInlineSearch':"), 'csp-handlers.js must wire togglePlaylistInlineSearch');
  assert.ok(cspJs.includes("case 'ui.togglePlaylistCoverStudio':"), 'csp-handlers.js must wire togglePlaylistCoverStudio');
});

test('Solution 6: Mobile card .sc-actions layout, mobile EQ alignment & scroll cue, and dynamic quality badges', () => {
  const css = read('src/css/styles.css');
  const apiJs = read('src/js/api.js');
  const uiJs = read('src/js/ui.js');
  const playerJs = read('src/js/player.js');

  assert.ok(uiJs.includes('<div class="sc-actions">'), 'song cards must wrap actions in .sc-actions');
  assert.ok(css.includes('.sc-actions { display: contents; }'), 'desktop .sc-actions must preserve hover overlay positioning');
  assert.ok(css.includes('html[data-ui-mode="mobile"] .sc-actions'), 'mobile .sc-actions must render below artist text');
  assert.ok(css.includes('align-items: start;'), '.eq-bands must align sliders to top baseline');
  assert.ok(css.includes('white-space: nowrap;'), '.eq-sublabel must not wrap');
  assert.ok(css.includes('scroll-snap-type: x proximity;'), 'mobile equalizer bands must enable scroll-snap');
  assert.ok(css.includes('.eq-mobile-scroll-cue'), 'mobile equalizer scroll cue styles must exist');

  assert.ok(apiJs.includes('bitrate: resolvedBitrate,'), 'api.js normalizeSong must preserve resolved bitrate');
  assert.ok(apiJs.includes('quality: resolvedQuality,'), 'api.js normalizeSong must preserve resolved quality');
  assert.ok(uiJs.includes('formatQualityBadge:') && uiJs.includes('syncQualityBadges:'), 'ui.js must define formatQualityBadge and syncQualityBadges');
  assert.ok(uiJs.includes('id="song-details-quality-badge"'), 'renderSongDetails must render dynamic #song-details-quality-badge');
  assert.ok(playerJs.includes('ui.syncQualityBadges(state.currentTrack)'), 'player.js must sync quality badges after freshDetails merge');
});
