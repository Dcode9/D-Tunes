const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('Settings view exposes accessible Reduce motion switch between Audio Quality and Equalizer Console', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const aqIdx = html.indexOf('id="setting-audio-quality"');
  const rmIdx = html.indexOf('id="setting-reduce-motion"');
  const eqIdx = html.indexOf('id="eq-bands"');

  assert.ok(aqIdx !== -1, 'Audio Quality select should exist');
  assert.ok(rmIdx !== -1, 'Reduce motion switch should exist');
  assert.ok(eqIdx !== -1, 'Equalizer Console should exist');
  assert.ok(aqIdx < rmIdx && rmIdx < eqIdx, 'Reduce motion row must appear between Audio Quality and Equalizer Console');

  const btnMatch = html.match(/<button[^>]*id="setting-reduce-motion"[^>]*>/);
  assert.ok(btnMatch, 'Reduce motion control must be a native <button>');
  const btnTag = btnMatch[0];
  assert.ok(btnTag.includes('role="switch"'), 'Switch button must expose role="switch"');
  assert.ok(btnTag.includes('aria-checked="false"'), 'Switch button must initialize aria-checked');
  assert.ok(btnTag.includes("ui.updateSettings('reduceMotion'"), 'Switch button must invoke ui.updateSettings');
});

test('State persistence, preload, and clearAllData wire reduceMotion properly', () => {
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'src/js/preload.js'), 'utf8');
  assert.ok(preloadSrc.includes("localStorage.getItem('reduceMotion') === 'true'"));
  assert.ok(preloadSrc.includes("setAttribute('data-reduced-motion', 'true')"));

  const stateSrc = fs.readFileSync(path.join(ROOT, 'src/js/state.js'), 'utf8');
  assert.ok(stateSrc.includes("reduceMotion: safeStorage.get('reduceMotion', 'false') === 'true'"));
  assert.ok(stateSrc.includes("'reduceMotion'"), 'clearAllData must purge reduceMotion');

  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
  assert.ok(uiSrc.includes("key === 'reduceMotion'"));
  assert.ok(uiSrc.includes('syncReduceMotionToggle'));
  assert.ok(uiSrc.includes("safeStorage.set('reduceMotion'"));

  const utilsSrc = fs.readFileSync(path.join(ROOT, 'src/js/utils.js'), 'utf8');
  assert.ok(utilsSrc.includes('isReducedMotionActive'));
  assert.ok(utilsSrc.includes("matchMedia('(prefers-reduced-motion: reduce)')"));
});

test('CSS reduced-motion rules cover marquee, equalizer, signin-art-track, Wrapped loops, and auth pulse-ring', () => {
  const stylesCss = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
  assert.ok(stylesCss.includes('html[data-reduced-motion="true"] .marquee-text'));
  assert.ok(stylesCss.includes('html[data-reduced-motion="true"] .playing-eq-bar'));
  assert.ok(stylesCss.includes('html[data-reduced-motion="true"] .signin-art-track'));
  assert.ok(stylesCss.includes('text-overflow: ellipsis;'));

  const wrappedCss = fs.readFileSync(path.join(ROOT, 'src/css/wrapped.css'), 'utf8');
  assert.ok(wrappedCss.includes('#story-shell.is-paused *'));
  assert.ok(wrappedCss.includes('#story-shell.is-paused *::before'));
  assert.ok(wrappedCss.includes('#story-shell.is-paused *::after'));
  assert.ok(wrappedCss.includes('animation-play-state: paused !important;'));
  for (const selector of ['.bg-watermark', '.bg-ribbon', '.bg-rings', '.bg-rings::before', '.vinyl-disc', '.artist-halo-ring']) {
    assert.ok(wrappedCss.includes(`html[data-reduced-motion="true"] ${selector}`), `wrapped.css must disable ${selector} under data-reduced-motion`);
  }

  const wrappedHtml = fs.readFileSync(path.join(ROOT, 'wrapped/index.html'), 'utf8');
  assert.ok(wrappedHtml.includes("localStorage.getItem('reduceMotion') === 'true'"));
  assert.ok(wrappedHtml.includes("setAttribute('data-reduced-motion', 'true')"));

  const wrappedJs = fs.readFileSync(path.join(ROOT, 'src/js/wrapped.js'), 'utf8');
  assert.ok(wrappedJs.includes("shell.classList.toggle('is-paused', appState.paused)"));

  const authHtml = fs.readFileSync(path.join(ROOT, 'auth.html'), 'utf8');
  assert.ok(authHtml.includes('@media (prefers-reduced-motion: reduce)'));
  assert.ok(authHtml.includes('html[data-reduced-motion="true"] .pulse-ring'));
});

test('Built dist assets include reduced-motion and pause-sync rules', () => {
  const appMinCss = fs.readFileSync(path.join(ROOT, 'dist/app.min.css'), 'utf8');
  const wrappedMinCss = fs.readFileSync(path.join(ROOT, 'dist/wrapped.min.css'), 'utf8');
  const appMinJs = fs.readFileSync(path.join(ROOT, 'dist/app-core.min.js'), 'utf8');

  assert.ok(appMinCss.includes('data-reduced-motion=true') || appMinCss.includes('data-reduced-motion="true"'));
  assert.ok(appMinCss.includes('reduce-motion-switch'));
  assert.ok(wrappedMinCss.includes('#story-shell.is-paused'));
  assert.ok(wrappedMinCss.includes('data-reduced-motion=true') || wrappedMinCss.includes('data-reduced-motion="true"'));
  assert.ok(appMinJs.includes('reduceMotion'));
});
