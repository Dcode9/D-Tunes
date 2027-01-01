const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

test('Canonical design tokens: src/css/tokens.css defines fonts, colors, control contrast, Mezzotint glass, and 6-step radius scale', () => {
  const tokensCss = read('src/css/tokens.css');

  // Local Plus Jakarta Sans ('J') @font-face
  assert.match(tokensCss, /@font-face\s*\{[\s\S]*?font-family:\s*['"]J['"]/, 'tokens.css must declare @font-face for J');
  assert.match(tokensCss, /url\(['"]\/assets\/jakarta\.woff2['"]\)\s*format\(['"]woff2['"]\)/, 'tokens.css must load /assets/jakarta.woff2');
  assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'jakarta.woff2')), 'assets/jakarta.woff2 must exist on disk');

  const requiredTokens = [
    '--font-sans',
    '--font-display',
    '--font-mono',
    '--dt-bg',
    '--dt-text',
    '--dt-text-muted',
    '--dt-text-faint',
    '--dt-accent',
    '--dt-accent-strong',
    '--dt-accent-ink',
    '--dt-control-border',
    '--dt-control-border-hover',
    '--dt-control-focus',
    '--dt-control-focus-ring',
    '--dt-control-selected-border',
    '--dt-control-selected-bg',
    '--dt-slider-track',
    '--dt-slider-track-hover',
    '--dt-switch-off-bg',
    '--dt-switch-off-border',
    '--dt-switch-on-bg',
    '--dt-switch-on-border',
    '--dt-switch-on-thumb',
    '--mezzotint-bg',
    '--mezzotint-border',
    '--dt-radius-xs',
    '--dt-radius-sm',
    '--dt-radius-md',
    '--dt-radius-lg',
    '--dt-radius-xl',
    '--dt-radius-pill',
  ];

  for (const token of requiredTokens) {
    assert.ok(
      new RegExp(`${token}\\s*:`).test(tokensCss),
      `src/css/tokens.css must define ${token}`
    );
  }
});

test('Token wiring: brand.css, dist/app.min.css, index.html, and sw.js consume canonical tokens and local jakarta.woff2', () => {
  const brandCss = read('src/css/brand.css');
  const indexHtml = read('index.html');
  const swJs = read('sw.js');
  const manifest = JSON.parse(read('dist/asset-manifest.json'));
  const appCss = read(manifest.assets['app.min.css'].replace(/^\/+/, ''));

  // brand.css consumes tokens.css without duplicating @font-face
  assert.match(brandCss, /@import\s+url\(['"]\.\/tokens\.css['"]\);/, 'brand.css must import ./tokens.css');
  assert.ok(!/@font-face\s*\{/.test(brandCss), 'brand.css must not duplicate @font-face');

  // Built app.min.css includes tokens.css
  assert.ok(appCss.includes('/assets/jakarta.woff2'), 'dist/app.<hash>.min.css must include @font-face for /assets/jakarta.woff2');
  assert.ok(appCss.includes('--dt-accent:#7cc0ff') || appCss.includes('--dt-accent: #7cc0ff'), 'dist/app.<hash>.min.css must include canonical --dt-accent');

  // index.html loads local font with zero Google Fonts Inter requests
  assert.ok(!indexHtml.includes('fonts.googleapis.com'), 'index.html must not request Google Fonts Inter');
  assert.ok(indexHtml.includes('/assets/jakarta.woff2'), 'index.html must preload /assets/jakarta.woff2');

  // sw.js precaches /assets/jakarta.woff2
  assert.ok(swJs.includes("'/assets/jakarta.woff2'"), 'sw.js SHELL must precache /assets/jakarta.woff2');
});

test('Token lint: zero undefined CSS variables and zero unloaded fonts in styles.css and brand.css', () => {
  const cssSources = [
    'src/css/tokens.css',
    'src/css/styles.css',
    'src/css/brand.css',
    'src/css/motion-tokens.css',
    'src/css/glass-ios.css',
  ];

  const definedVars = new Set();
  for (const rel of cssSources) {
    const clean = stripComments(read(rel));
    for (const m of clean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      definedVars.add(m[1]);
    }
    for (const m of clean.matchAll(/@property\s+(--[a-zA-Z0-9_-]+)/g)) {
      definedVars.add(m[1]);
    }
  }

  // Also collect runtime CSS custom properties set via JS setProperty(...)
  const jsDir = path.join(ROOT, 'src', 'js');
  for (const file of fs.readdirSync(jsDir)) {
    if (!file.endsWith('.js')) continue;
    const js = fs.readFileSync(path.join(jsDir, file), 'utf8');
    for (const m of js.matchAll(/setProperty\(\s*['"](--[a-zA-Z0-9_-]+)['"]/g)) {
      definedVars.add(m[1]);
    }
  }

  const undefinedRefs = [];
  for (const rel of ['src/css/styles.css', 'src/css/brand.css']) {
    const clean = stripComments(read(rel));
    for (const m of clean.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
      if (!definedVars.has(m[1])) {
        undefinedRefs.push(`${rel}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual(undefinedRefs, [], `Undefined CSS custom properties found: ${undefinedRefs.join(', ')}`);

  // Zero unloaded fonts ('Space Grotesk', 'Inter') in styles.css, brand.css, and index.html
  for (const rel of ['src/css/styles.css', 'src/css/brand.css']) {
    const clean = stripComments(read(rel));
    assert.ok(!/['"]Space Grotesk['"]/i.test(clean), `${rel} must not declare unloaded Space Grotesk`);
    assert.ok(!/['"]Inter['"]/i.test(clean), `${rel} must not declare unloaded Inter`);
  }
});

test('Token lint: zero legacy #22d3ee cyan literals and >= 85% reduction in hardcoded colors outside :root', () => {
  const stylesCss = stripComments(read('src/css/styles.css'));
  const brandCss = stripComments(read('src/css/brand.css'));
  const themeJs = read('src/js/theme.js');

  for (const [label, content] of [
    ['src/css/styles.css', stylesCss],
    ['src/css/brand.css', brandCss],
    ['src/js/theme.js', themeJs],
  ]) {
    assert.ok(!/#22d3ee/i.test(content), `${label} must not contain legacy #22d3ee cyan`);
    assert.ok(!/34\s*,\s*211\s*,\s*238/.test(content), `${label} must not contain legacy RGB(34, 211, 238) cyan`);
  }

  // Hardcoded color literals outside :root in styles.css must stay <= 40 (> 94% reduction from 668 baseline)
  const withoutRoot = stylesCss.replace(/:root\s*\{[^}]*\}/g, '');
  const colorRe = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)/g;
  const remaining = withoutRoot.match(colorRe) || [];
  assert.ok(
    remaining.length <= 40,
    `Expected <= 40 hardcoded color literals outside :root in src/css/styles.css (>= 85% reduction from 668), found ${remaining.length}`
  );
});

test('Token lint: border-radius values in styles.css use only the 6-step token scale plus 0, 50%, and inherit', () => {
  const stylesCss = stripComments(read('src/css/styles.css'));
  assert.match(
    stylesCss,
    /--dtunes-card-radius:\s*var\(--dt-radius-xl\);/,
    '--dtunes-card-radius must reference var(--dt-radius-xl)'
  );

  const allowedRadii = new Set([
    'var(--dt-radius-xs)',
    'var(--dt-radius-sm)',
    'var(--dt-radius-md)',
    'var(--dt-radius-lg)',
    'var(--dt-radius-xl)',
    'var(--dt-radius-pill)',
    'var(--dtunes-card-radius)',
    '0',
    '50%',
    'inherit',
  ]);

  const invalid = [];
  for (const m of stylesCss.matchAll(/border-radius\s*:\s*([^;!}]+)/g)) {
    const val = m[1].trim().replace(/\s+/g, ' ');
    if (!allowedRadii.has(val)) {
      invalid.push(val);
    }
  }
  assert.deepEqual(invalid, [], `Non-token border-radius values found in src/css/styles.css: ${[...new Set(invalid)].join(', ')}`);
});

test('Token lint: index.html uses semantic dt-* Tailwind classes instead of raw palette color classes', () => {
  const indexHtml = read('index.html');
  const rawPaletteRe = /\b(?:(?:hover|focus|focus-visible|active|group-hover|disabled|placeholder|sm|md|lg|xl|2xl|peer-checked|aria-selected):)*(?:bg|text|border|ring|from|via|to|fill|stroke|divide|outline|shadow|accent|decoration|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?:\/\d{1,3})?\b/g;
  const matches = indexHtml.match(rawPaletteRe) || [];
  assert.deepEqual(matches, [], `Raw Tailwind palette color classes found in index.html: ${[...new Set(matches)].join(', ')}`);
});
