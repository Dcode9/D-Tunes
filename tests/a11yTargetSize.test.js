const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('CSS defines --min-target-size: 24px token and shared .dt-target-min utility in source and dist', () => {
  const stylesCss = read('src/css/styles.css');
  const distCss = read('dist/app.min.css');

  assert.match(stylesCss, /:root\s*\{[\s\S]*--min-target-size:\s*24px;/, 'styles.css :root must define --min-target-size: 24px');
  assert.match(
    stylesCss,
    /\.dt-target-min\s*\{[^}]*min-width:\s*var\(--min-target-size\);[^}]*min-height:\s*var\(--min-target-size\);[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/,
    'styles.css must define .dt-target-min with 24px min-width/min-height and flex centering'
  );

  assert.match(distCss, /--min-target-size:\s*24px/, 'dist/app.min.css must include --min-target-size: 24px');
  assert.match(
    distCss,
    /\.dt-target-min\{[^}]*min-width:\s*var\(--min-target-size\)[^}]*min-height:\s*var\(--min-target-size\)/,
    'dist/app.min.css must include .dt-target-min utility'
  );
});

test('Header #app-logo uses non-interactive wrapper with sibling home and beta-label buttons', () => {
  const indexHtml = read('index.html');
  const stylesCss = read('src/css/styles.css');

  const logoBlockMatch = indexHtml.match(/<div id="app-logo"[^>]*>[\s\S]*?<\/div>/);
  assert.ok(logoBlockMatch, 'index.html must contain #app-logo container');
  const logoBlock = logoBlockMatch[0];

  const openTag = logoBlock.match(/^<div id="app-logo"[^>]*>/)[0];
  assert.doesNotMatch(openTag, /\bonclick=/i, '#app-logo wrapper must not be clickable');

  assert.match(
    logoBlock,
    /<button[^>]*id="app-logo-home"[^>]*type="button"[^>]*onclick="ui\.goHome\(\);"[^>]*>/,
    '#app-logo must contain a sibling <button id="app-logo-home"> calling ui.goHome()'
  );
  assert.match(
    logoBlock,
    /<button[^>]*type="button"[^>]*onclick="ui\.toggleChangelogModal\(true\);"[^>]*class="beta-label[^"]*dt-target-min[^"]*"[^>]*>Beta 1\.5<\/button>/,
    '#app-logo must contain sibling button.beta-label with .dt-target-min'
  );

  const homeCloseIdx = logoBlock.indexOf('</button>');
  const betaOpenIdx = logoBlock.indexOf('beta-label');
  assert.ok(
    homeCloseIdx > -1 && betaOpenIdx > homeCloseIdx,
    'button.beta-label must be a sibling after #app-logo-home, not nested inside it'
  );

  assert.match(
    stylesCss,
    /\.beta-label\s*\{[^}]*min-height:\s*var\(--min-target-size\);/,
    '.beta-label must use min-height: var(--min-target-size)'
  );
  assert.doesNotMatch(
    stylesCss,
    /\.beta-label\s*\{[^}]*\bheight:\s*22px;/,
    '.beta-label must not hardcode height: 22px'
  );
  assert.match(
    stylesCss,
    /html\[data-ui-mode="mobile"\]\s+#app-logo-home\s*>\s*span/,
    'mobile header styles must apply to #app-logo-home > span'
  );
});

test('Compact player and fullscreen queue controls apply .dt-target-min and avoid negative mobile seek margin', () => {
  const indexHtml = read('index.html');
  const stylesCss = read('src/css/styles.css');
  const uiJs = read('src/js/ui.js');
  const distJs = read('dist/app.min.js');

  assert.match(indexHtml, /<h3 id="p-title"[^>]*class="[^"]*\bdt-target-min\b[^"]*"/, '#p-title must include .dt-target-min');
  assert.match(indexHtml, /<p id="p-artist"[^>]*class="[^"]*\bdt-target-min\b[^"]*"/, '#p-artist must include .dt-target-min');
  assert.match(
    indexHtml,
    /<button[^>]*onclick="ui\.toggleSongDetails\(event\)"[^>]*class="[^"]*\bdt-target-min\b[^"]*"[^>]*aria-label="Close song details"/,
    'Close song details button must include .dt-target-min'
  );
  assert.match(
    indexHtml,
    /<span id="seek-duration-time"[^>]*class="[^"]*\bseek-time-duration\b[^"]*\bdt-target-min\b[^"]*"/,
    '#seek-duration-time must include .dt-target-min'
  );
  assert.match(
    indexHtml,
    /<span id="fs-dur-time"[^>]*class="[^"]*\bseek-time-duration\b[^"]*\bdt-target-min\b[^"]*"/,
    '#fs-dur-time must include .dt-target-min'
  );

  assert.match(
    stylesCss,
    /\.seek-time-duration\s*\{[^}]*min-height:\s*var\(--min-target-size\);/,
    '.seek-time-duration must enforce min-height: var(--min-target-size)'
  );

  const mobileSeekDurRule = stylesCss.match(
    /html\[data-ui-mode="mobile"\]\s+body\.mobile-player-open\s+#seek-duration-time\s*\{[^}]*\}/
  );
  assert.ok(mobileSeekDurRule, 'styles.css must define mobile expanded #seek-duration-time rule');
  assert.doesNotMatch(
    mobileSeekDurRule[0],
    /margin-top:\s*-\d+px/,
    'mobile expanded #seek-duration-time must not use negative margin-top that encroaches on seekbar'
  );

  assert.match(
    uiJs,
    /variant === 'fs-queue'\) cls = '[^']*\bfs-queue-heart-btn\b[^']*\bdt-target-min\b/,
    'ui.js fs-queue heart button must include .dt-target-min'
  );
  assert.match(
    distJs,
    /fs-queue-heart-btn dt-target-min/,
    'dist/app.min.js must include rebuilt fs-queue-heart-btn dt-target-min'
  );
});
