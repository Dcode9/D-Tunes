'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Standalone /feedback/ page stacks mobile inputs and renders single-line SVG category chips', () => {
  const css = read('feedback/feedback.css');
  const html = read('feedback/index.html');

  // .form-group-grid-2 desktop rule must precede the @media (max-width: 640px) override
  const desktopGridIdx = css.indexOf('.form-group-grid-2 { display: grid; grid-template-columns: 1fr 1fr;');
  const mobileMediaIdx = css.indexOf('@media (max-width: 640px)');
  assert.ok(desktopGridIdx !== -1, 'feedback.css must define desktop 2-column .form-group-grid-2');
  assert.ok(mobileMediaIdx > desktopGridIdx, '@media (max-width: 640px) must come after desktop .form-group-grid-2');
  assert.match(
    css.slice(mobileMediaIdx),
    /\.form-group-grid-2\s*\{\s*grid-template-columns:\s*1fr;\s*\}/,
    'feedback.css must stack .form-group-grid-2 to 1fr inside @media (max-width: 640px)'
  );

  // .chips-grid uses flex-wrap and .chip-label stays single-line
  assert.match(css, /\.chips-grid\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/s, '.chips-grid must use wrapping flex row');
  assert.match(css, /\.chip-label\s*\{[^}]*white-space:\s*nowrap;/s, '.chip-label must stay single-line');

  // No raw watch emoji; all 5 category chips have inline SVG icons
  assert.ok(!html.includes('⌚'), 'feedback/index.html must not contain raw watch emoji');
  const chipLabels = html.match(/<label[^>]*class="chip-label"[^>]*>[\s\S]*?<\/label>/g) || [];
  assert.equal(chipLabels.length, 5, 'feedback/index.html must have 5 category chip labels');
  for (const label of chipLabels) {
    assert.match(label, /<svg\b[^>]*aria-hidden="true"/, 'Every feedback category chip must include an aria-hidden inline SVG icon');
  }
});

test('Standalone /downloads/ page balances 6-card features grid and displays Beta 1.5 copy', () => {
  const css = read('downloads/downloads.css');
  const html = read('downloads/index.html');

  assert.match(
    css,
    /\.features\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/s,
    'downloads.css must render .features as a 3-column desktop grid'
  );
  assert.match(
    css,
    /@media\s*\(max-width:\s*900px\)\s*\{[^}]*\.features\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);\s*\}/s,
    'downloads.css must collapse .features to 2 columns on tablet'
  );
  const mobileIdx = css.indexOf('@media (max-width: 640px)');
  assert.ok(mobileIdx !== -1, 'downloads.css must define @media (max-width: 640px)');
  assert.match(
    css.slice(mobileIdx),
    /\.features\s*\{\s*grid-template-columns:\s*1fr;\s*\}/,
    'downloads.css must collapse .features to 1 column on mobile'
  );

  assert.ok(html.includes('Beta 1.5 · Free to use'), 'downloads/index.html hero pill must display Beta 1.5 · Free to use');
  assert.ok(!html.includes('Beta 1.4'), 'downloads/index.html must not reference stale Beta 1.4 copy');
});

test('Standalone /new-year.html loads brand.css, self-hosted font, h1, back navigation, and fallback art', () => {
  const html = read('new-year.html');
  const css = read('src/css/new-year.css');
  const js = read('src/js/new-year-page.js');

  const brandIdx = html.indexOf('<link rel="stylesheet" href="/src/css/brand.css">');
  const nyIdx = html.indexOf('<link rel="stylesheet" href="/src/css/new-year.css">');
  assert.ok(brandIdx !== -1 && nyIdx !== -1 && brandIdx < nyIdx, 'new-year.html must link /src/css/brand.css before /src/css/new-year.css');

  assert.match(html, /<nav\s+class="brand-nav"[\s\S]*?href="\/"/, 'new-year.html must include a .brand-nav linking back to /');
  assert.match(html, /<h1\s+class="title">/, 'new-year.html must render the hero title as <h1 class="title">');
  assert.match(html, /<img\s+id="p-art"\s+src="\/assets\/DTunes_logo\.png"/, 'new-year.html #p-art must have a non-empty fallback src');

  assert.match(css, /font-family:\s*'J',/, 'src/css/new-year.css must use the self-hosted J font from brand.css');
  assert.match(css, /\.wrap\s*\{[^}]*padding:\s*88px\s+16px\s+120px;/, 'src/css/new-year.css .wrap must reserve top clearance for fixed .brand-nav');

  assert.match(
    js,
    /pArt\.src\s*=\s*safeImg\(song\.img\s*\|\|\s*''\)\s*\|\|\s*'\/assets\/DTunes_logo\.png';/,
    'src/js/new-year-page.js must fall back to /assets/DTunes_logo.png when safeImg returns empty'
  );
});

test('Standalone pages preserve strict CSP (no inline styles, scripts, or event handlers)', () => {
  for (const rel of ['feedback/index.html', 'downloads/index.html', 'new-year.html']) {
    const html = read(rel);
    assert.doesNotMatch(html, /\sstyle\s*=/i, `${rel} must not contain inline style attributes`);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${rel} must not contain inline <script> blocks`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${rel} must not contain inline event handler attributes`);
  }
});
