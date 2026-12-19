const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('Shared scroll-padding tokens are defined in src/css/styles.css, src/css/brand.css, and bundled into dist/app.min.css', () => {
  const stylesCss = read('src/css/styles.css');
  const brandCss = read('src/css/brand.css');
  const distCss = read('dist/app.min.css');

  for (const token of [
    '--scroll-focus-buffer',
    '--scroll-safe-top',
    '--scroll-safe-bottom',
  ]) {
    assert.match(
      stylesCss,
      new RegExp(`${token}\\s*:`),
      `src/css/styles.css must define ${token}`
    );
    assert.match(
      distCss,
      new RegExp(`${token}\\s*:`),
      `dist/app.min.css must include ${token}`
    );
  }

  assert.match(
    stylesCss,
    /--scroll-focus-buffer\s*:\s*1rem\s*;/,
    '--scroll-focus-buffer should use rem units to scale with text zoom'
  );
  assert.match(
    stylesCss,
    /--scroll-safe-top\s*:\s*calc\(88px\s*\+\s*var\(--scroll-focus-buffer\)\)\s*;/,
    '--scroll-safe-top must clear desktop header and #search-positioner with focus buffer'
  );
  assert.match(
    stylesCss,
    /--scroll-safe-bottom\s*:\s*calc\(152px\s*\+\s*var\(--scroll-focus-buffer\)\)\s*;/,
    '--scroll-safe-bottom must default to active-player clearance as safe fallback'
  );
  assert.match(
    brandCss,
    /--scroll-focus-buffer\s*:\s*1rem\s*;/,
    'src/css/brand.css must define --scroll-focus-buffer in rem units'
  );
  assert.match(
    brandCss,
    /--brand-nav-scroll-top\s*:\s*calc\(80px\s*\+\s*var\(--scroll-focus-buffer\)\)\s*;/,
    'src/css/brand.css must define --brand-nav-scroll-top to clear fixed .brand-nav height with focus buffer'
  );
});

test('#main-container applies scroll-padding tokens on desktop and mobile with safe-area insets and player state scoping', () => {
  const stylesCss = read('src/css/styles.css');
  const distCss = read('dist/app.min.css');

  // Desktop #main-container uses shared scroll-padding tokens
  assert.match(
    stylesCss,
    /#main-container\s*\{[^}]*scroll-padding-top:\s*var\(--scroll-safe-top\);[^}]*scroll-padding-bottom:\s*var\(--scroll-safe-bottom\);/,
    'src/css/styles.css must apply scroll-padding-top and scroll-padding-bottom on #main-container'
  );
  assert.match(
    distCss,
    /#main-container\{[^}]*scroll-padding-top:var\(--scroll-safe-top\);scroll-padding-bottom:var\(--scroll-safe-bottom\)/,
    'dist/app.min.css must include #main-container scroll-padding declarations'
  );

  // Desktop hidden-player state reduces bottom scroll-padding via :has()
  assert.match(
    stylesCss,
    /html:not\(\[data-ui-mode="mobile"\]\)\s+body:has\(#player-footer\.opacity-0\)\s+#main-container\s*\{[^}]*--scroll-safe-bottom:\s*var\(--scroll-focus-buffer\);/,
    'Desktop hidden-player state should reduce --scroll-safe-bottom via :has(#player-footer.opacity-0)'
  );

  // Mobile overrides include env(safe-area-inset-top) and env(safe-area-inset-bottom)
  assert.match(
    stylesCss,
    /html\[data-ui-mode="mobile"\]\s+#main-container\s*\{[^}]*--scroll-safe-top:\s*calc\([^;]*env\(safe-area-inset-top[^;]*var\(--scroll-focus-buffer\)\);[^}]*--scroll-safe-bottom:\s*calc\([^;]*env\(safe-area-inset-bottom[^;]*var\(--scroll-focus-buffer\)\);/,
    'Mobile #main-container must override --scroll-safe-top and --scroll-safe-bottom with safe-area insets'
  );

  // Mobile hidden-player state still clears #mobile-nav
  assert.match(
    stylesCss,
    /html\[data-ui-mode="mobile"\]\s+body:has\(#player-footer\.opacity-0\)\s+#main-container\s*\{[^}]*--scroll-safe-bottom:\s*calc\(80px\s*\+\s*env\(safe-area-inset-bottom[^;]*var\(--scroll-focus-buffer\)\);/,
    'Mobile hidden-player state must still clear #mobile-nav and safe-area-inset-bottom'
  );
});

test('Fixed-nav static subpages (/downloads/ and /about/) apply scroll-padding-top without affecting static-header pages', () => {
  const brandCss = read('src/css/brand.css');
  const downloadsHtml = read('downloads/index.html');
  const feedbackHtml = read('feedback/index.html');
  const privacyHtml = read('privacy_policy/index.html');
  const aboutHtml = read('about/index.html');

  // brand.css scopes scroll-padding-top to html:has(.brand-nav)
  assert.match(
    brandCss,
    /html:has\(\.brand-nav\)\s*\{\s*scroll-padding-top:\s*var\(--brand-nav-scroll-top\);\s*\}/,
    'src/css/brand.css must scope scroll-padding-top: var(--brand-nav-scroll-top) to html:has(.brand-nav)'
  );

  // /downloads/ uses .brand-nav, while /feedback/ and /privacy_policy/ do not
  assert.match(downloadsHtml, /class="[^"]*\bbrand-nav\b/, 'downloads/index.html must include .brand-nav');
  assert.doesNotMatch(feedbackHtml, /class="[^"]*\bbrand-nav\b/, 'feedback/index.html must not include .brand-nav');
  assert.doesNotMatch(privacyHtml, /class="[^"]*\bbrand-nav\b/, 'privacy_policy/index.html must not include .brand-nav');

  // about/index.html defines the shared tokens and applies scroll-padding-top on html
  assert.match(
    aboutHtml,
    /:root\{[^}]*--scroll-focus-buffer:\s*1rem;[^}]*--brand-nav-scroll-top:\s*calc\(92px\s*\+\s*var\(--scroll-focus-buffer\)\)/,
    'about/index.html must define shared --scroll-focus-buffer and --brand-nav-scroll-top tokens'
  );
  assert.match(
    aboutHtml,
    /html\{[^}]*scroll-padding-top:\s*var\(--brand-nav-scroll-top\)/,
    'about/index.html must apply scroll-padding-top: var(--brand-nav-scroll-top) on html'
  );
});
