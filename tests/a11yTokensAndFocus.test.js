const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean;
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVar(css, varName) {
  const re = new RegExp(`${varName}\\s*:\\s*(#[0-9a-fA-F]{3,6})\\s*;`);
  const match = css.match(re);
  return match ? match[1].toLowerCase() : null;
}

test('Shared accessibility tokens meet WCAG 2.2 AA contrast ratios', () => {
  const tokensCss = read('src/css/tokens.css');
  const faint = extractCssVar(tokensCss, '--faint');
  const soft = extractCssVar(tokensCss, '--soft');
  const muted = extractCssVar(tokensCss, '--muted');
  const focus = extractCssVar(tokensCss, '--focus');
  const focusHalo = extractCssVar(tokensCss, '--focus-halo');

  assert.equal(faint, '#8b919d', '--faint must be #8b919d');
  assert.equal(soft, '#8a92a3', '--soft must be #8a92a3');
  assert.equal(muted, '#9ca0a8', '--muted must be #9ca0a8');
  assert.equal(focus, '#8fc4ff', '--focus must be #8fc4ff');
  assert.equal(focusHalo, '#000000', '--focus-halo must be #000000');

  // Dark surfaces: pure black, --panel (rgba(255,255,255,0.04) over #000 -> #0a0a0a), #0e0e11, #18181b
  const surfaces = ['#000000', '#0a0a0a', '#0e0e11', '#18181b'];
  for (const [name, color] of [['--faint', faint], ['--soft', soft], ['--muted', muted]]) {
    for (const bg of surfaces) {
      const ratio = contrastRatio(color, bg);
      assert.ok(
        ratio >= 4.5,
        `${name} (${color}) on ${bg} has contrast ${ratio.toFixed(2)}:1, expected >= 4.5:1`
      );
    }
  }

  assert.ok(
    contrastRatio(focus, '#000000') >= 3.0,
    '--focus must have at least 3:1 contrast on #000000'
  );
  assert.ok(
    contrastRatio(focusHalo, '#ffffff') >= 3.0,
    '--focus-halo must have at least 3:1 contrast on #ffffff'
  );
  assert.match(tokensCss, /:focus-visible\s*\{[\s\S]*outline:\s*2px solid var\(--focus/, 'tokens.css must define :focus-visible outline');
  assert.match(tokensCss, /:focus-visible\s*\{[\s\S]*box-shadow:\s*0 0 0 2px var\(--focus-halo/, 'tokens.css must define two-color focus separation halo');
  assert.match(tokensCss, /@media\s*\(forced-colors:\s*active\)/, 'tokens.css must include forced-colors media query');
});

test('Shared tokens are wired into brand.css, tailwind.config.js, build-web.mjs, and dist/app.min.css', () => {
  const brandCss = read('src/css/brand.css');
  assert.match(brandCss, /@import\s+url\(['"]\.\/tokens\.css['"]\);/, 'brand.css must import ./tokens.css');
  assert.doesNotMatch(brandCss, /--faint:\s*#6b6f78/i, 'brand.css must not redefine low-contrast --faint');

  const twConfig = require(path.join(ROOT, 'tailwind.config.js'));
  const colors = twConfig?.theme?.extend?.colors || {};
  assert.ok(colors.muted, 'tailwind.config.js must expose muted color');
  assert.ok(colors.soft, 'tailwind.config.js must expose soft color');
  assert.ok(colors.faint, 'tailwind.config.js must expose faint color');
  assert.ok(colors.focus, 'tailwind.config.js must expose focus color');

  const buildScript = read('scripts/build-web.mjs');
  assert.match(buildScript, /src\/css\/tokens\.css/, 'build-web.mjs must bundle src/css/tokens.css');

  const distCss = read('dist/app.min.css');
  assert.match(distCss, /--faint:\s*#8b919d/i, 'dist/app.min.css must contain --faint: #8b919d');
  assert.match(distCss, /--focus:\s*#8fc4ff/i, 'dist/app.min.css must contain --focus: #8fc4ff');
  assert.match(distCss, /:focus-visible\{[^}]*outline:\s*2px solid var\(--focus/, 'dist/app.min.css must contain shared :focus-visible rule');
});

test('No outline: none or focus:outline-none suppressions exist in site or player sources', () => {
  const filesToCheck = [
    'src/css/tokens.css',
    'src/css/brand.css',
    'src/css/styles.css',
    'src/css/glass-ios.css',
    'src/css/wrapped.css',
    'index.html',
    'auth.html',
    'auth/index.html',
    'downloads/index.html',
    'feedback/index.html',
    'about/index.html',
    'privacy_policy/index.html',
    'wrapped/index.html',
    ...fs.readdirSync(path.join(ROOT, 'src/js'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => path.join('src/js', f)),
  ].filter((rel) => fs.existsSync(path.join(ROOT, rel)));

  const violations = [];
  const forbiddenPatterns = [
    { name: 'outline: none', re: /\boutline\s*:\s*none\b/gi },
    { name: 'outline: 0', re: /\boutline\s*:\s*0(?:\s*!important)?\s*[;}"']/gi },
    { name: 'focus:outline-none', re: /\bfocus:outline-none\b/g },
    { name: 'peer-focus:outline-none', re: /\bpeer-focus:outline-none\b/g },
  ];

  for (const rel of filesToCheck) {
    const content = read(rel);
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const { name, re } of forbiddenPatterns) {
        re.lastIndex = 0;
        if (re.test(line)) {
          violations.push(`${rel}:${i + 1} contains forbidden "${name}": ${line.trim()}`);
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found focus-suppressing rules that violate WCAG 2.2 SC 2.4.7 / Failure F78:\n${violations.join('\n')}`
  );
});

test('Toggle switch #vibe-infuse-taste uses peer-focus-visible two-color focus ring and legacy #71717a hints are replaced', () => {
  const indexHtml = read('index.html');
  assert.match(
    indexHtml,
    /id="vibe-infuse-taste"[\s\S]{0,220}peer-focus-visible:outline[\s\S]{0,160}peer-focus-visible:outline-focus[\s\S]{0,160}peer-focus-visible:shadow-\[0_0_0_2px_#000000\]/,
    '#vibe-infuse-taste toggle must display a peer-focus-visible two-color focus ring'
  );

  for (const rel of ['index.html', 'auth.html', 'src/js/authHandoff.js']) {
    assert.doesNotMatch(read(rel), /#71717a/i, `${rel} must not contain low-contrast #71717a`);
  }
});

test('Desktop hover-only controls reveal on keyboard focus and disable inactive shelf arrows', () => {
  const uiJs = read('src/js/ui.js');
  const stylesCss = read('src/css/styles.css');
  const mainJs = read('src/js/main.js');
  const distCss = read('dist/app.min.css');

  // 1. Song list row action buttons
  assert.match(
    uiJs,
    /opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 md:group-focus-within:opacity-100/,
    'ui.createListRow must include md:focus-within:opacity-100 and md:group-focus-within:opacity-100'
  );
  assert.match(distCss, /md\\:focus-within\\:opacity-100:focus-within/, 'dist/app.min.css must include md:focus-within:opacity-100');
  assert.match(distCss, /group:focus-within\s+\.md\\:group-focus-within\\:opacity-100/, 'dist/app.min.css must include md:group-focus-within:opacity-100');

  // 2. Shelf navigation arrows
  assert.match(
    stylesCss,
    /\.group\\\/track:focus-within\s+\.shelf-nav-btn\.is-visible,\s*\.shelf-nav-btn\.is-visible:focus-visible\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/,
    'styles.css must reveal .shelf-nav-btn.is-visible on focus-within and focus-visible'
  );
  assert.match(
    stylesCss,
    /@media\s*\(hover:\s*none\)\s*or\s*\(pointer:\s*coarse\)\s*\{\s*\.shelf-nav-btn\s*\{\s*display:\s*none\s*!important;\s*\}/,
    'styles.css must keep hiding .shelf-nav-btn on touch/coarse pointers'
  );
  assert.match(mainJs, /prevBtn\.disabled\s*=\s*!showPrev;/, 'main.js must disable non-scrollable prev shelf button');
  assert.match(mainJs, /nextBtn\.disabled\s*=\s*!showNext;/, 'main.js must disable non-scrollable next shelf button');

  // 3. Player island expand queue button
  assert.match(
    stylesCss,
    /#info-island:focus-within\s+#btn-expand-queue\.np-expand,[\s\S]*?#btn-expand-queue\.np-expand:focus-visible[\s\S]*?width:\s*40px;[\s\S]*?opacity:\s*1;[\s\S]*?margin-inline:\s*2px;/,
    'styles.css must expand #btn-expand-queue.np-expand on focus-within and focus-visible'
  );

  // 4. Album art fullscreen button with inset two-color focus ring
  assert.match(
    stylesCss,
    /#album-art-wrapper:focus-within\s+\.art-fullscreen-btn,\s*\.art-fullscreen-btn:focus-visible\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/,
    'styles.css must reveal .art-fullscreen-btn on focus-within and focus-visible'
  );
  assert.match(
    stylesCss,
    /#btn-art-fullscreen\.art-fullscreen-btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus[^}]*outline-offset:\s*-4px;[^}]*box-shadow:\s*inset 0 0 0 2px var\(--focus-halo/,
    'styles.css must render an unclipped inset two-color focus ring on #btn-art-fullscreen'
  );
});

