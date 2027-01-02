const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Responsive CSS: touch song cards use non-overlapping flex layout for text and action buttons', () => {
  const css = read('src/css/styles.css');

  assert.match(
    css,
    /@media\s*\(hover:\s*none\)\s*\{[\s\S]*?\.sc-meta\s*\{[^}]*flex-wrap:\s*wrap;/,
    '@media (hover: none) .sc-meta must wrap text above action buttons'
  );
  assert.match(
    css,
    /@media\s*\(hover:\s*none\)\s*\{[\s\S]*?\.sc-like-btn,\s*\.sc-menu-btn\s*\{[^}]*position:\s*relative;/,
    '@media (hover: none) .sc-like-btn and .sc-menu-btn must sit in flex flow'
  );
  assert.match(
    css,
    /html\[data-ui-mode="mobile"\]\s+\.sc-meta\s*\{[^}]*flex-wrap:\s*wrap\s*!important;/,
    'html[data-ui-mode="mobile"] .sc-meta must use non-overlapping flex layout'
  );
});

test('Responsive CSS & HTML: desktop .album-hero-card adapts to viewport height above #player-card', () => {
  const css = read('src/css/styles.css');
  const html = read('index.html');

  assert.ok(html.includes('album-hero-art-wrap'), 'index.html album artwork wrapper must include .album-hero-art-wrap');
  assert.match(
    css,
    /@media\s*\(min-width:\s*768px\)\s*\{[\s\S]*?\.album-hero-card\s*\{[^}]*max-height:\s*calc\(100vh\s*-\s*14\.25rem\);/,
    'Desktop .album-hero-card must cap max-height to stay above #player-card'
  );
  assert.match(
    css,
    /@media\s*\(min-width:\s*768px\)\s*\{[\s\S]*?\.album-hero-art-wrap\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1;/,
    'Desktop .album-hero-art-wrap must cap size while keeping 1:1 aspect ratio'
  );
});

test('Responsive CSS: mobile #view-settings .eq-bands uses a 5-column grid without horizontal overflow', () => {
  const css = read('src/css/styles.css');

  assert.match(
    css,
    /@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*?#view-settings\s+\.eq-bands\s*\{[^}]*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\);/,
    'Mobile #view-settings .eq-bands must use a 5-column fluid grid'
  );
  assert.match(
    css,
    /html\[data-ui-mode="mobile"\]\s+#view-settings\s+\.eq-bands\s*\{[^}]*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\);/,
    'Mobile UI mode #view-settings .eq-bands must use a 5-column fluid grid'
  );
});

test('Responsive HTML & CSS: #library-nav-tabs wraps cleanly and #playlists-grid aligns flush inside #view-library', () => {
  const html = read('index.html');
  const css = read('src/css/styles.css');

  assert.match(
    html,
    /<div\s+class="flex flex-wrap items-center gap-1\.5"\s+id="library-nav-tabs">/,
    '#library-nav-tabs must wrap cleanly without horizontal overflow'
  );
  assert.match(
    html,
    /<div\s+class="relative group\/track -mx-4 md:-mx-8">\s*<div\s+class="row-blur-left"><\/div>\s*<div\s+id="playlists-grid"\s+class="horizontal-scroll px-4 md:px-8 gap-4"><\/div>/,
    '#playlists-grid wrapper must use -mx-4 md:-mx-8 so it aligns flush with Playlists heading'
  );
  assert.match(
    css,
    /#playlists-grid\.horizontal-scroll\s*\{[^}]*padding-left:\s*1rem;/,
    'Mobile #playlists-grid must match 1rem horizontal padding'
  );
});

test('Heading focus rules: ui.applyViewA11y sets transient data-programmatic-focus cleared on blur and CSS suppresses clipped focus-visible ring', () => {
  const css = read('src/css/styles.css');
  const uiJs = read('src/js/ui.js');

  assert.match(
    css,
    /h1\[tabindex="-1"\]\[data-programmatic-focus="true"\]:focus-visible[\s\S]*?outline:\s*none;/,
    'CSS must suppress focus-visible outline for programmatically focused view h1 headings'
  );
  assert.match(
    css,
    /h1\[tabindex="-1"\]:not\(\[data-programmatic-focus="true"\]\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--dt-control-focus(?:,\s*#7cc0ff)?\);/,
    'CSS must preserve focus-visible outline for non-programmatic heading focus'
  );

  // Extract applyViewA11y and run it in a minimal VM sandbox to verify runtime attribute + blur cleanup
  const start = uiJs.indexOf('_viewA11yRegistry:');
  const end = uiJs.indexOf('_navHistory:', start);
  assert.ok(start !== -1 && end > start, 'Could not locate view a11y block in src/js/ui.js');
  const block = `const ui = {\n${uiJs.slice(start, end)}\n}; globalThis.ui = ui;`;

  const attrs = new Map();
  const listeners = new Map();
  let focused = false;
  const heading = {
    id: 'playlist-view-title',
    classList: { contains: () => false },
    closest: () => null,
    hasAttribute: (k) => attrs.has(k),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    getAttribute: (k) => attrs.get(k) ?? null,
    addEventListener: (evt, fn) => listeners.set(evt, fn),
    focus: () => { focused = true; },
  };
  const sandbox = {
    document: {
      title: '',
      activeElement: null,
      getElementById: (id) => (id === 'playlist-view-title' ? heading : null),
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(block, sandbox, { filename: 'ui-view-a11y.js' });

  // First call marks initial boot view; second call performs view switch focus
  sandbox.ui.applyViewA11y('home');
  sandbox.ui.applyViewA11y('playlist', { titleTopic: 'Late Night Drives' });

  assert.equal(focused, true, 'applyViewA11y must focus the view heading for screen-reader announcement');
  assert.equal(attrs.get('tabindex'), '-1', 'applyViewA11y must ensure tabindex="-1" on heading');
  assert.equal(attrs.get('data-programmatic-focus'), 'true', 'applyViewA11y must set transient data-programmatic-focus="true"');
  assert.equal(typeof listeners.get('blur'), 'function', 'applyViewA11y must register a blur listener to clear data-programmatic-focus');

  // Trigger blur and verify transient attribute is removed
  listeners.get('blur')();
  assert.equal(attrs.has('data-programmatic-focus'), false, 'blur must remove transient data-programmatic-focus attribute');
});
