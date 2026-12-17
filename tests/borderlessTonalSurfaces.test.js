const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function sliceSection(html, startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  assert.notEqual(start, -1, `Expected marker "${startMarker}" in index.html`);
  const end = endMarker ? html.indexOf(endMarker, start) : html.length;
  assert.ok(end > start, `Expected end marker "${endMarker}" after "${startMarker}"`);
  return html.slice(start, end);
}

test('Shared borderless tonal surface tokens are defined in styles.css and bundled in dist/app.min.css', () => {
  const stylesCss = read('src/css/styles.css');
  const distCss = read('dist/app.min.css');

  for (const token of [
    '--surface-canvas',
    '--surface-card',
    '--surface-hover',
    '--surface-control',
    '--surface-modal',
  ]) {
    assert.ok(stylesCss.includes(`${token}:`), `styles.css must define ${token}`);
    assert.ok(distCss.includes(`${token}:`), `dist/app.min.css must bundle ${token}`);
  }
});

test('.glass-panel removes stacked border, outer ring shadow, and inset top ridge', () => {
  const stylesCss = read('src/css/styles.css');

  assert.doesNotMatch(
    stylesCss,
    /--mezzotint-shadow:[^;]*0 0 0 1px rgba\(255,\s*255,\s*255/,
    '--mezzotint-shadow must not include an outer 1px white ring shadow'
  );

  const glassPanelMatch = stylesCss.match(/\.glass-panel\s*\{([^}]*)\}/);
  assert.ok(glassPanelMatch, '.glass-panel rule must exist in styles.css');
  const body = glassPanelMatch[1];
  assert.match(body, /border:\s*none\s*;/, '.glass-panel must use border: none');
  assert.doesNotMatch(body, /inset 0 1px 0/, '.glass-panel must not render an inset top white ridge');
});

test('Zero !important white borders remain on .scroll-card and .scroll-card.sc-card', () => {
  const stylesCss = read('src/css/styles.css');

  const scrollCardBlock = stylesCss.match(/\.scroll-card\s*\{([^}]*)\}/);
  assert.ok(scrollCardBlock, '.scroll-card rule must exist');
  assert.doesNotMatch(
    scrollCardBlock[1],
    /border:\s*1px solid rgba\(255,\s*255,\s*255[^;]*!important/,
    '.scroll-card must not force a 1px white !important border'
  );

  const scrollCardHoverBlock = stylesCss.match(/\.scroll-card:hover\s*\{([^}]*)\}/);
  assert.ok(scrollCardHoverBlock, '.scroll-card:hover rule must exist');
  assert.doesNotMatch(
    scrollCardHoverBlock[1],
    /border-color:\s*rgba\(255,\s*255,\s*255[^;]*!important/,
    '.scroll-card:hover must not force a white !important border-color'
  );

  const scCardSectionStart = stylesCss.indexOf('.scroll-card.sc-card {');
  const scCardSectionEnd = stylesCss.indexOf('.scroll-card.sc-card::before', scCardSectionStart);
  assert.ok(scCardSectionStart !== -1 && scCardSectionEnd > scCardSectionStart, '.scroll-card.sc-card section must exist');
  const scCardSection = stylesCss.slice(scCardSectionStart, scCardSectionEnd);

  assert.doesNotMatch(
    scCardSection,
    /border(?:-color)?:\s*[^;]*rgba\(255,\s*255,\s*255[^;]*!important/,
    '.scroll-card.sc-card and its hover/playing states must not force !important white borders'
  );
  assert.match(scCardSection, /border:\s*none\s*;/, '.scroll-card.sc-card must be borderless');
});

test('--control-border is softened at rest while preserving .dt-control hover and focus accessibility', () => {
  const stylesCss = read('src/css/styles.css');

  const borderMatch = stylesCss.match(/--control-border:\s*rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*([0-9.]+)\s*\)/);
  assert.ok(borderMatch, '--control-border must be defined with rgba white');
  assert.ok(
    parseFloat(borderMatch[1]) <= 0.12,
    `--control-border idle opacity must be softened (<= 0.12), got ${borderMatch[1]}`
  );

  assert.match(stylesCss, /\.dt-control:hover:not\(:disabled\)\s*\{[^}]*border-color:\s*var\(--control-border-hover\)/);
  assert.match(stylesCss, /\.dt-control:focus\s*\{[^}]*border-color:\s*var\(--control-border-focus\)/);
  assert.match(stylesCss, /\.dt-control:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--control-border-focus\)/);
});

test('Daily Mix cards and headers in ai-hub.js use bezel-less .sc-card and borderless surfaces', () => {
  const aiHubJs = read('src/js/ai-hub.js');

  assert.doesNotMatch(
    aiHubJs,
    /scroll-card glass-panel p-3 rounded-2xl/,
    'Daily Mix cover card must not use legacy bordered glass-panel box'
  );
  assert.match(
    aiHubJs,
    /class="scroll-card sc-card sc-mix-card[^"]*"\s+onclick="window\.aiHome\.openDailyMixPreview\('\$\{playlistId\}'\)"/,
    'Daily Mix cover card must use unified .scroll-card.sc-card.sc-mix-card primitive'
  );
  assert.doesNotMatch(
    aiHubJs,
    /Made For You[\s\S]{0,160}border-b border-white\/10|border-b border-white\/10[\s\S]{0,160}Made For You/,
    'Made For You header must not have a border-b border-white/10 divider'
  );
  assert.doesNotMatch(
    aiHubJs,
    /data-daily-mixes-signin-strip="true"[^>]*border-white\/10/,
    'Signed-out Daily Mixes banner must be borderless'
  );
});

test('ui.js migrates artist/album cards to .sc-card, removes dashed empty-state borders, and flattens track rows', () => {
  const uiJs = read('src/js/ui.js');

  assert.doesNotMatch(
    uiJs,
    /scroll-card glass-panel p-3 rounded-xl/,
    'Artist album cards and Library artist cards must not use legacy bordered glass-panel markup'
  );

  const artistCardStart = uiJs.indexOf('createArtistCard:');
  const artistCardEnd = uiJs.indexOf('toggleArtistLike:', artistCardStart);
  const artistCardSrc = uiJs.slice(artistCardStart, artistCardEnd);
  assert.match(artistCardSrc, /class="scroll-card sc-card/, 'createArtistCard must use .scroll-card.sc-card');
  assert.ok(artistCardSrc.includes('ui.openArtist('), 'createArtistCard must preserve ui.openArtist action');
  assert.ok(artistCardSrc.includes('ui.toggleArtistLike('), 'createArtistCard must preserve unlike action');
  assert.ok(artistCardSrc.includes("playContext('artist'"), 'createArtistCard must preserve playContext action');

  const emptyStateStart = uiJs.indexOf('libraryEmptyState:');
  const emptyStateEnd = uiJs.indexOf('resolveStoredSongList:', emptyStateStart);
  const emptyStateSrc = uiJs.slice(emptyStateStart, emptyStateEnd);
  assert.doesNotMatch(emptyStateSrc, /border-dashed/, 'libraryEmptyState must not render dashed borders');
  assert.doesNotMatch(emptyStateSrc, /border-white\/10/, 'libraryEmptyState must not render white/10 borders');

  const swipePreviewStart = uiJs.indexOf('renderCompactSwipePreview:');
  const swipePreviewEnd = uiJs.indexOf('createQueuePill:', swipePreviewStart);
  const swipePreviewSrc = uiJs.slice(swipePreviewStart, swipePreviewEnd);
  assert.doesNotMatch(swipePreviewSrc, /glass-panel/, 'renderCompactSwipePreview must not wrap in glass-panel');
  assert.doesNotMatch(swipePreviewSrc, /border-white\/10/, 'renderCompactSwipePreview must not add border-white/10');

  const songPillStart = uiJs.indexOf('createSongPill:');
  const songPillEnd = uiJs.indexOf('createListRow:', songPillStart);
  const songPillSrc = uiJs.slice(songPillStart, songPillEnd);
  assert.doesNotMatch(songPillSrc, /glass-panel/, 'createSongPill must not wrap tracks in glass-panel');
  assert.doesNotMatch(songPillSrc, /border-white\/10/, 'createSongPill must not add border-white/10');
  assert.match(songPillSrc, /dt-track-row/, 'createSongPill must use borderless .dt-track-row');
  assert.ok(songPillSrc.includes('swipe-song-card'), 'createSongPill must preserve swipe gesture structure');

  const listRowStart = uiJs.indexOf('createListRow:');
  const listRowEnd = uiJs.indexOf('createForYouCard:', listRowStart);
  const listRowSrc = uiJs.slice(listRowStart, listRowEnd);
  assert.doesNotMatch(listRowSrc, /glass-panel/, 'createListRow must not wrap tracks in glass-panel');
  assert.doesNotMatch(listRowSrc, /border-white\/10/, 'createListRow must not add border-white/10');
  assert.match(listRowSrc, /dt-track-row/, 'createListRow must use borderless .dt-track-row');
  assert.ok(listRowSrc.includes('swipe-song-card'), 'createListRow must preserve swipe gesture structure');
});

test('index.html upgrades #view-playlist to Mezzotint hero and strips redundant white borders across modals and views', () => {
  const html = read('index.html');

  const modalsSection = sliceSection(html, 'id="profile-modal"', 'id="playlist-editor-modal"');
  assert.doesNotMatch(modalsSection, /\bborder-white\/(?:10|15)\b/, 'Modals must not stack border-white/10 or border-white/15');

  const wrappedBanner = sliceSection(html, 'id="wrapped-2026-banner"', 'id="section-trending"');
  assert.doesNotMatch(wrappedBanner, /\bborder-white\/(?:10|15)\b/, '#wrapped-2026-banner must not have border-white/15');

  const libraryHeader = sliceSection(html, 'id="view-library"', 'id="playlists-grid"');
  assert.doesNotMatch(libraryHeader, /\bborder-white\/(?:10|15)\b/, '#view-library header and tiles must not stack border-white utilities');

  const playlistView = sliceSection(html, 'id="view-playlist"', 'id="view-album"');
  assert.match(playlistView, /class="album-hero-card/, '#view-playlist must use .album-hero-card Mezzotint hero');
  assert.doesNotMatch(playlistView, /\bborder-white\/(?:10|15)\b/, '#view-playlist must not contain border-white/10 or border-white/15');
  assert.doesNotMatch(playlistView, /rounded-xl/, '#view-playlist must replace legacy rounded-xl buttons with rounded-full pills');
  for (const id of [
    'playlist-back-btn',
    'playlist-share-btn',
    'pl-view-art',
    'playlist-view-title',
    'playlist-view-count',
    'playlist-play-all',
    'playlist-shuffle',
    'playlist-play-next',
    'playlist-add-queue',
    'playlist-save-library',
    'playlist-custom-actions',
    'playlist-btn-edit',
    'playlist-btn-delete',
    'playlist-songs-list',
  ]) {
    assert.ok(playlistView.includes(`id="${id}"`), `#view-playlist must preserve #${id}`);
  }

  const artistView = sliceSection(html, 'id="view-artist"', 'id="view-stats"');
  assert.doesNotMatch(artistView, /\bborder-white\/(?:10|15|20)\b/, '#view-artist must not contain stacked white borders');

  const settingsView = sliceSection(html, 'id="view-settings"', 'id="view-reviews"');
  assert.doesNotMatch(settingsView, /\bborder-white\/(?:10|15)\b/, '#view-settings must not contain stacked white borders');
  assert.doesNotMatch(settingsView, /\bborder-t\b/, '#view-settings must separate sections with spacing instead of border-t dividers');
});
