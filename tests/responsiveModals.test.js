'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');

const TARGET_MODALS = [
  'vibe-mix-modal',
  'spotify-modal',
  'ytmusic-modal',
  'changelog-modal',
  'ai-report-modal',
  'review-submit-modal',
];

function extractModalBlock(html, id) {
  const start = html.indexOf(`id="${id}"`);
  assert.notEqual(start, -1, `Expected #${id} in index.html`);
  const nextComment = html.indexOf('\n    <!-- ', start + 1);
  return nextComment === -1 ? html.slice(start) : html.slice(start, nextComment);
}

test('src/css/styles.css defines reusable responsive modal primitives and mobile bottom-sheet rules', () => {
  const requiredSelectors = [
    '.dt-modal-header',
    '.dt-modal-header-main',
    '.dt-modal-header-copy',
    '.dt-modal-title-row',
    '.dt-modal-icon',
    '.dt-modal-pill',
    '.dt-modal-pill-row',
    '.dt-modal-form-grid',
    '.dt-modal-footer',
    '.dt-modal-footer-meta',
    '.dt-modal-footer-actions',
    '.dt-modal-action-row',
    '.dt-modal-btn',
    'html[data-ui-mode="mobile"] .dt-modal-overlay',
    'html[data-ui-mode="mobile"] .dt-modal-overlay > .dt-modal-sheet',
  ];

  for (const selector of requiredSelectors) {
    assert.ok(stylesCss.includes(selector), `Expected ${selector} in src/css/styles.css`);
  }

  assert.match(stylesCss, /@media\s*\(max-width:\s*639px\)/, 'Expected <640px media query for mobile bottom sheets');
  assert.match(stylesCss, /env\(safe-area-inset-bottom/, 'Expected safe-area-inset-bottom padding for bottom sheets');
});

test('.beta-label enforces single-line non-shrinking capsule layout', () => {
  const betaMatch = stylesCss.match(/\.beta-label\s*\{[\s\S]*?\}/);
  assert.ok(betaMatch, 'Expected .beta-label rule in src/css/styles.css');
  assert.match(betaMatch[0], /white-space:\s*nowrap;/, '.beta-label must set white-space: nowrap');
  assert.match(betaMatch[0], /flex-shrink:\s*0;/, '.beta-label must set flex-shrink: 0');
});

test('mobile modal z-index layering block includes #ytmusic-modal', () => {
  const layeringStart = stylesCss.indexOf('Mobile Modal Layering & Ergonomics');
  assert.notEqual(layeringStart, -1, 'Expected mobile modal layering section');
  const layeringBlock = stylesCss.slice(layeringStart, layeringStart + 700);
  assert.ok(
    layeringBlock.includes('html[data-ui-mode="mobile"] #ytmusic-modal'),
    'Expected html[data-ui-mode="mobile"] #ytmusic-modal in mobile modal layering block'
  );
});

test('all six target modals use bottom-sheet overlay/sheet and responsive header primitives without inline styles', () => {
  for (const id of TARGET_MODALS) {
    const block = extractModalBlock(indexHtml, id);
    assert.match(block, /class="[^"]*\bdt-modal-overlay\b[^"]*"/, `#${id} must use .dt-modal-overlay`);
    assert.match(block, /class="[^"]*\bdt-modal-sheet\b[^"]*"/, `#${id} must use .dt-modal-sheet`);
    assert.match(block, /class="[^"]*\bdt-modal-header\b[^"]*"/, `#${id} must use .dt-modal-header`);
    assert.doesNotMatch(block, /\sstyle=/i, `#${id} must not contain inline style attributes (CSP)`);
  }
});

test('#vibe-input uses 3 rows and responsive footer primitives', () => {
  const vibeBlock = extractModalBlock(indexHtml, 'vibe-mix-modal');
  assert.match(vibeBlock, /<textarea[^>]*id="vibe-input"[^>]*rows="3"/, '#vibe-input must have rows="3"');
  assert.match(vibeBlock, /\bdt-modal-icon\b/, '#vibe-mix-modal must protect its 40x40 header icon');
  assert.match(vibeBlock, /\bdt-modal-footer\b/, '#vibe-mix-modal must use .dt-modal-footer');
});

test('#ai-report-modal and #review-submit-modal use responsive form grids and footers', () => {
  for (const id of ['ai-report-modal', 'review-submit-modal']) {
    const block = extractModalBlock(indexHtml, id);
    assert.match(block, /\bdt-modal-form-grid\b/, `#${id} must use .dt-modal-form-grid for author fields`);
    assert.doesNotMatch(block, /\bgrid-cols-2\b/, `#${id} must not use fixed grid-cols-2`);
    assert.match(block, /\bdt-modal-footer\b/, `#${id} must use .dt-modal-footer`);
    assert.match(block, /\bdt-modal-btn\b/, `#${id} must use .dt-modal-btn for action buttons`);
  }
  const aiBlock = extractModalBlock(indexHtml, 'ai-report-modal');
  if (aiBlock.includes('Policy 11.16')) {
    assert.match(aiBlock, /class="[^"]*\bdt-modal-pill\b[^"]*"[^>]*>Policy 11\.16<\/span>/, 'Policy 11.16 badge must use .dt-modal-pill');
  }
});
