'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function srgbChannelToLinear(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r, g, b) {
  return 0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b);
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(...rgbA);
  const l2 = relativeLuminance(...rgbB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const MODAL_IDS = [
  'profile-modal',
  'playlist-modal',
  'vibe-mix-modal',
  'playlist-selector-modal',
  'equalizer-modal',
  'spotify-modal',
  'ytmusic-modal',
  'sleep-timer-modal',
  'playlist-editor-modal',
  'changelog-modal',
  'share-modal',
  'ai-report-modal',
  'review-submit-modal',
];

function extractModalSlice(html, modalId) {
  const startToken = `id="${modalId}"`;
  const startIdx = html.indexOf(startToken);
  assert.ok(startIdx !== -1, `Could not find ${startToken} in index.html`);
  // Slice the first ~2600 chars of the modal markup (covers backdrop, card, header, and close button)
  return html.slice(Math.max(0, startIdx - 12), startIdx + 2600);
}

test('Unified .dt-modal-surface and .dt-modal-close primitives are defined in styles.css and applied across all 13 modals', () => {
  const css = read('src/css/styles.css');
  const html = read('index.html');

  assert.match(css, /\.dt-modal-surface\s*,[\s\S]*?border-radius:\s*(?:1\.75rem|var\(--dt-radius-xl\));/, '.dt-modal-surface must define 1.75rem border-radius');
  assert.match(css, /\.dt-modal-surface::before[\s\S]*?--mezzotint-grain-overlay/, '.dt-modal-surface::before must apply Mezzotint grain overlay');
  assert.match(css, /\.dt-modal-close\s*\{[\s\S]*?border-radius:\s*(?:9999px|var\(--dt-radius-pill\));/, '.dt-modal-close must define circular close control');
  assert.match(css, /\.dt-modal-close:focus-visible\s*\{[\s\S]*?outline:\s*2px solid var\(--dt-control-focus/, '.dt-modal-close must preserve icy-blue focus-visible ring');

  for (const modalId of MODAL_IDS) {
    const slice = extractModalSlice(html, modalId);
    assert.match(slice, /bg-black\/75[\s\S]{0,60}backdrop-blur-md/, `#${modalId} must use standardized bg-black/75 backdrop-blur-md backdrop`);
    assert.match(slice, /class="[^"]*\bdt-modal-surface\b/, `#${modalId} must apply .dt-modal-surface to its modal card`);
    assert.match(slice, /class="[^"]*\bdt-modal-close\b/, `#${modalId} must include a circular .dt-modal-close button`);
  }

  // Equalizer modal must no longer use changelog-glass-card
  const eqSlice = extractModalSlice(html, 'equalizer-modal');
  assert.ok(!eqSlice.includes('changelog-glass-card'), '#equalizer-modal must not use #changelog-modal-scoped .changelog-glass-card');

  // Share modal must no longer use raw bg-[#141418]/90 card
  const shareSlice = extractModalSlice(html, 'share-modal');
  assert.ok(!shareSlice.includes('bg-[#141418]/90'), '#share-modal must not use raw bg-[#141418]/90 card surface');
});

test('#share-public-toggle uses monochrome --dt-switch-* tokens instead of sky-blue classes', () => {
  const html = read('index.html');
  const shareJs = read('src/js/share.js');
  const tokensCss = read('src/css/control-tokens.css') + '\n' + read('src/css/tokens.css');

  const toggleMatch = html.match(/<button[^>]*id="share-public-toggle"[^>]*>[\s\S]*?<\/button>/);
  assert.ok(toggleMatch, 'index.html must contain #share-public-toggle button');
  assert.ok(toggleMatch[0].includes('dtunes-switch'), '#share-public-toggle must use .dtunes-switch');
  assert.ok(toggleMatch[0].includes('dtunes-switch-thumb'), '#share-public-toggle knob must use .dtunes-switch-thumb');
  assert.ok(!toggleMatch[0].includes('bg-sky-500'), '#share-public-toggle must not use bg-sky-500');

  assert.ok(!shareJs.includes('bg-sky-500'), 'src/js/share.js must not toggle bg-sky-500');
  assert.ok(!shareJs.includes('border-sky-400'), 'src/js/share.js must not toggle border-sky-400');
  assert.ok(shareJs.includes("toggleBtn.setAttribute('aria-checked'"), 'src/js/share.js must update aria-checked on #share-public-toggle');

  // Verify WCAG 2.2 SC 1.4.11 non-text contrast (>= 3.0:1) for switch tokens on dark modal surface (#0c0c10)
  const modalBg = hexToRgb('#0c0c10');
  const offBorder = tokensCss.match(/--dt-switch-off-border:\s*(#[0-9a-fA-F]{6})/);
  const onBg = tokensCss.match(/--dt-switch-on-bg:\s*(#[0-9a-fA-F]{6})/);
  const onThumb = tokensCss.match(/--dt-switch-on-thumb:\s*(#[0-9a-fA-F]{6})/);
  const focusHex = tokensCss.match(/--dt-control-focus:\s*(#[0-9a-fA-F]{6})/);

  assert.ok(offBorder && onBg && onThumb && focusHex, 'control-tokens.css must define switch and focus hex tokens');
  assert.ok(contrastRatio(hexToRgb(offBorder[1]), modalBg) >= 3.0, 'Switch off border must meet >= 3.0:1 contrast on modal surface');
  assert.ok(contrastRatio(hexToRgb(onBg[1]), modalBg) >= 3.0, 'Switch on track must meet >= 3.0:1 contrast on modal surface');
  assert.ok(contrastRatio(hexToRgb(onThumb[1]), hexToRgb(onBg[1])) >= 3.0, 'Switch on thumb must meet >= 3.0:1 contrast on active track');
  assert.ok(contrastRatio(hexToRgb(focusHex[1]), modalBg) >= 3.0, 'Focus ring must meet >= 3.0:1 contrast on modal surface');
});

test('.dt-control:focus-visible renders a single icy-blue focus ring without stacked box-shadow halo', () => {
  const css = read('src/css/styles.css');
  const focusBlock = css.match(/\.dt-control:focus-visible\s*\{([^}]*)\}/);
  assert.ok(focusBlock, 'styles.css must define .dt-control:focus-visible');
  assert.match(focusBlock[1], /outline:\s*2px solid var\(--dt-control-focus/, '.dt-control:focus-visible must keep 2px icy-blue outline');
  assert.match(focusBlock[1], /box-shadow:\s*none/, '.dt-control:focus-visible must not stack a box-shadow halo on top of outline');
  assert.ok(!focusBlock[1].includes('outline: none') && !focusBlock[1].includes('outline: 0'), '.dt-control:focus-visible must never suppress outline');
});

test('#fs-seek-bar-container uses a recessed hairline border instead of 45% --dt-control-border', () => {
  const css = read('src/css/styles.css');
  const seekBlock = css.match(/#fs-seek-bar-container\s*\{([^}]*)\}/);
  assert.ok(seekBlock, 'styles.css must define #fs-seek-bar-container');
  assert.ok(!seekBlock[1].includes('--dt-control-border'), '#fs-seek-bar-container must not use harsh 45% --dt-control-border');
  assert.match(seekBlock[1], /border:\s*1px solid (?:rgba\(255,\s*255,\s*255,\s*0\.1[0-9]?\)|var\(--dt-surface-active\))/, '#fs-seek-bar-container must use a subtle hairline border');
});

test('All <select> controls in index.html are wrapped in .dt-select-wrap with a non-interactive SVG chevron', () => {
  const html = read('index.html');
  const css = read('src/css/styles.css');

  assert.match(css, /\.dt-select-wrap\s*\{[^}]*position:\s*relative/, 'styles.css must define .dt-select-wrap');
  assert.match(css, /\.dt-select-chevron\s*\{[^}]*pointer-events:\s*none/, 'styles.css must define non-interactive .dt-select-chevron');

  for (const selectId of ['ai-report-issue-type', 'review-category-select', 'setting-audio-quality']) {
    const pattern = new RegExp(
      `<div class="dt-select-wrap">[\\s\\S]*?<select id="${selectId}"[\\s\\S]*?<\\/select>[\\s\\S]*?<svg class="dt-select-chevron"[^>]*aria-hidden="true"[\\s\\S]*?<\\/svg>[\\s\\S]*?<\\/div>`
    );
    assert.match(html, pattern, `#${selectId} must be wrapped in .dt-select-wrap with a trailing aria-hidden .dt-select-chevron SVG`);
  }
});
