const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

function compositeRgbaOverRgb(fg, alpha, bg) {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(...rgbA);
  const l2 = relativeLuminance(...rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

test('WCAG 2.2 SC 1.4.3: shared muted text tokens meet >= 4.5:1 contrast and auth hints use var(--faint)', () => {
  const brandCss = read('src/css/brand.css');
  const srcAuthCss = read('src/css/auth.css');
  const pageAuthCss = read('auth/auth.css');
  const wrappedCss = read('src/css/wrapped.css');

  const faintMatch = brandCss.match(/--faint:\s*(#[0-9a-fA-F]{3,6})\s*;/);
  assert.ok(faintMatch, 'src/css/brand.css must define --faint');
  assert.equal(faintMatch[1].toLowerCase(), '#858994');

  const faintRgb = hexToRgb(faintMatch[1]);
  for (const bgHex of ['#000000', '#0a0a0a', '#0e0e11', '#0e0e12', '#0c0c10', '#04241b']) {
    const ratio = contrastRatio(faintRgb, hexToRgb(bgHex));
    assert.ok(ratio >= 4.5, `--faint (${faintMatch[1]}) on ${bgHex} must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`);
  }

  assert.match(srcAuthCss, /\.hint\s*\{[^}]*color:\s*var\(--faint\);/s, 'src/css/auth.css .hint must use var(--faint)');
  assert.ok(!srcAuthCss.includes('#71717a'), 'src/css/auth.css must not hardcode #71717a');
  assert.match(pageAuthCss, /\.hint\s*\{[^}]*color:\s*var\(--faint\);/s, 'auth/auth.css .hint must use var(--faint)');
  assert.ok(!pageAuthCss.includes('#71717a'), 'auth/auth.css must not hardcode #71717a');

  const inkFaintMatch = wrappedCss.match(/--ink-faint:\s*rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*([0-9.]+)\s*\)\s*;/);
  assert.ok(inkFaintMatch, 'src/css/wrapped.css must define --ink-faint');
  const alpha = parseFloat(inkFaintMatch[1]);
  assert.ok(alpha >= 0.54, `--ink-faint alpha must be >= 0.54 (got ${alpha})`);
  for (const bgHex of ['#04241b', '#0c0c10', '#111019', '#2c0713', '#210938', '#290e04']) {
    const bgRgb = hexToRgb(bgHex);
    const blended = compositeRgbaOverRgb([255, 255, 255], alpha, bgRgb);
    const ratio = contrastRatio(blended, bgRgb);
    assert.ok(ratio >= 4.5, `--ink-faint on ${bgHex} must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`);
  }
});

test('WCAG 2.2 SC 2.2.2: shared motion-tokens.css, Settings switch, boot.js, and Wrapped pause wiring', () => {
  const motionCss = read('src/css/motion-tokens.css');
  const wrappedCss = read('src/css/wrapped.css');
  const wrappedJs = read('src/js/wrapped.js');
  const wrappedHtml = read('wrapped/index.html');
  const indexHtml = read('index.html');
  const manifest = JSON.parse(read('dist/asset-manifest.json'));
  const appCss = read(manifest.assets['app.min.css'].replace(/^\/+/, ''));
  const builtWrappedCss = read(manifest.assets['wrapped.min.css'].replace(/^\/+/, ''));

  assert.ok(motionCss.includes('@media (prefers-reduced-motion: reduce)'), 'motion-tokens.css must define prefers-reduced-motion rule');
  assert.ok(motionCss.includes('html[data-reduced-motion="true"]'), 'motion-tokens.css must define data-reduced-motion="true" rule');
  for (const selector of ['.marquee-text', '.playing-eq-bar', '.bg-watermark', '.bg-ribbon', '.bg-rings', '.vinyl-disc', '.artist-halo-ring']) {
    assert.ok(motionCss.includes(selector), `motion-tokens.css must stop ${selector}`);
  }
  assert.ok(appCss.includes('data-reduced-motion=true') || appCss.includes('data-reduced-motion="true"'), 'built app.min.css must include motion-tokens.css');
  assert.ok(builtWrappedCss.includes('data-reduced-motion=true') || builtWrappedCss.includes('data-reduced-motion="true"'), 'built wrapped.min.css must include motion-tokens.css');

  assert.match(wrappedCss, /#story-shell\.is-paused\s+\.bg-watermark[\s\S]*?animation-play-state:\s*paused;/, 'wrapped.css must pause animations when #story-shell.is-paused is set');
  assert.ok(wrappedJs.includes("shell.classList.toggle('is-paused', appState.paused)"), 'wrapped.js togglePause must toggle .is-paused on #story-shell');
  assert.ok(wrappedJs.includes("btn.setAttribute('aria-pressed', String(appState.paused))"), 'wrapped.js togglePause must update aria-pressed on #btn-pause');
  assert.ok(wrappedHtml.includes('id="btn-pause"') && wrappedHtml.includes('aria-pressed="false"'), 'wrapped/index.html #btn-pause must initialize aria-pressed="false"');

  assert.match(
    indexHtml,
    /<button[^>]*id="setting-reduced-motion-toggle"[^>]*role="switch"[^>]*data-action="ui\.toggleReducedMotion"/,
    'index.html must expose Reduce Motion switch in #view-settings'
  );

  // Verify boot.js sets data-reduced-motion synchronously for OS reduce and localStorage overrides
  const runBoot = ({ storedPref = null, osReduce = false }) => {
    const attrs = new Map();
    const store = new Map();
    if (storedPref !== null) store.set('dtunesReducedMotion', storedPref);
    const sandbox = {
      window: null,
      location: { search: '', hash: '' },
      navigator: { userAgent: 'Mozilla/5.0', platform: 'Linux', maxTouchPoints: 0 },
      URLSearchParams,
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
      },
      sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      matchMedia: () => ({ matches: osReduce, addEventListener: () => {} }),
      document: {
        readyState: 'complete',
        documentElement: {
          setAttribute: (k, v) => attrs.set(k, String(v)),
          getAttribute: (k) => attrs.get(k) ?? null,
          removeAttribute: (k) => attrs.delete(k),
          classList: { add: () => {} },
        },
        addEventListener: () => {},
      },
      console,
    };
    sandbox.window = sandbox;
    vm.runInNewContext(read('src/js/boot.js'), sandbox, { filename: 'src/js/boot.js' });
    return attrs.get('data-reduced-motion') ?? null;
  };

  assert.equal(runBoot({ storedPref: null, osReduce: true }), 'true', 'OS prefers-reduced-motion sets data-reduced-motion=true');
  assert.equal(runBoot({ storedPref: null, osReduce: false }), null, 'Default with no OS reduce leaves data-reduced-motion unset');
  assert.equal(runBoot({ storedPref: 'reduce', osReduce: false }), 'true', 'Manual reduce sets data-reduced-motion=true');
  assert.equal(runBoot({ storedPref: 'no-preference', osReduce: true }), 'false', 'Manual no-preference overrides OS reduce');
});

test('WCAG 2.2 SC 2.1.1 / 2.1.4 / 4.1.2: global shortcut guards, Settings toggle, and native artist buttons', () => {
  const indexHtml = read('index.html');
  const mainJs = read('src/js/main.js');
  const stateJs = read('src/js/state.js');
  const uiJs = read('src/js/ui.js');
  const cspJs = read('src/js/csp-handlers.js');

  assert.match(
    indexHtml,
    /<button\s+type="button"[^>]*id="album-view-artist"/,
    '#album-view-artist must be a native <button type="button">'
  );
  assert.match(
    indexHtml,
    /<button\s+type="button"\s+id="song-view-artist"/,
    '#song-view-artist must be a native <button type="button">'
  );
  assert.match(
    indexHtml,
    /<button[^>]*id="setting-keyboard-shortcuts-toggle"[^>]*role="switch"[^>]*data-action="ui\.toggleKeyboardShortcuts"/,
    'index.html must expose Keyboard Shortcuts switch in #view-settings'
  );
  assert.ok(stateJs.includes("keyboardShortcutsEnabled: safeStorage.get('keyboardShortcutsEnabled', 'true') !== 'false'"), 'state.js must persist keyboardShortcutsEnabled');
  assert.ok(cspJs.includes("case 'ui.toggleKeyboardShortcuts':"), 'csp-handlers.js must wire ui.toggleKeyboardShortcuts');
  assert.ok(cspJs.includes("case 'ui.toggleReducedMotion':"), 'csp-handlers.js must wire ui.toggleReducedMotion');
  assert.ok(uiJs.includes('artistEl.disabled = !hasValidArtist;'), 'ui.js must disable artist button when artist name is missing');

  // Ensure duplicate case 'escape' in main.js was merged into a single branch
  const escapeMatches = mainJs.match(/case\s+'escape'\s*:/g) || [];
  assert.equal(escapeMatches.length, 1, 'main.js must have a single merged case escape branch');

  // Execute the extracted keydown listener from main.js to verify runtime behavior
  const startIdx = mainJs.indexOf('const SPACE_BYPASS_SELECTOR');
  const endIdx = mainJs.indexOf('// Android Hardware Back Button', startIdx);
  assert.ok(startIdx !== -1 && endIdx > startIdx, 'Could not locate keydown handler in src/js/main.js');
  const keydownSrc = mainJs.slice(startIdx, endIdx);

  const calls = [];
  let keydownFn = null;
  const state = {
    keyboardShortcutsEnabled: true,
    fullscreenMode: false,
    songDetailsExpanded: false,
    queueExpanded: false,
    playing: true,
  };
  const sandbox = {
    state,
    window: { dtunesVolume: 0.5 },
    audio: { currentTime: 30, volume: 0.5 },
    deviceMode: { isMobileUI: () => false },
    player: {
      togglePlay: () => calls.push('togglePlay'),
      prev: () => calls.push('prev'),
      next: () => calls.push('next'),
      seek: (t) => calls.push(`seek:${t}`),
      setVolume: (v) => calls.push(`volume:${v.toFixed(2)}`),
      toggleMute: () => calls.push('toggleMute'),
      toggleShuffle: () => calls.push('toggleShuffle'),
      toggleRepeat: () => calls.push('toggleRepeat'),
    },
    ui: {
      toggleSidebarLyrics: () => calls.push('lyrics'),
      toggleFullscreenPlayer: (v) => calls.push(`fullscreen:${v}`),
      toggleQueueBarButton: () => calls.push('queueBar'),
      toggleEqualizerModal: (v) => calls.push(`eq:${v}`),
      toggleLyricsModal: (v) => calls.push(`lyricsModal:${v}`),
      toggleMobilePlayer: (v) => calls.push(`mobilePlayer:${v}`),
      toggleSongDetails: () => calls.push('songDetails'),
      toggleQueue: (v) => calls.push(`queue:${v}`),
    },
    document: {
      body: { classList: { contains: () => false } },
      getElementById: () => ({ focus: () => calls.push('focusSearch'), select: () => {} }),
      addEventListener: (evt, fn) => {
        if (evt === 'keydown') keydownFn = fn;
      },
    },
  };
  vm.runInNewContext(keydownSrc, sandbox, { filename: 'main-keydown.js' });
  assert.equal(typeof keydownFn, 'function');

  const dispatch = (key, opts = {}) => {
    let prevented = false;
    const matchSet = new Set(opts.matches || []);
    const target = {
      tagName: opts.tagName || 'DIV',
      isContentEditable: !!opts.isContentEditable,
      closest: (sel) => (Array.from(matchSet).some((m) => sel.includes(m)) ? {} : null),
    };
    keydownFn({
      key,
      ctrlKey: !!opts.ctrlKey,
      metaKey: !!opts.metaKey,
      altKey: !!opts.altKey,
      shiftKey: !!opts.shiftKey,
      defaultPrevented: !!opts.defaultPrevented,
      isComposing: !!opts.isComposing,
      target,
      preventDefault: () => { prevented = true; },
    });
    return prevented;
  };

  // Space on a focused button does NOT trigger player.togglePlay()
  calls.length = 0;
  assert.equal(dispatch(' ', { tagName: 'BUTTON', matches: ['button'] }), false);
  assert.deepEqual(calls, []);

  // ArrowDown on a <select> does NOT trigger player.setVolume()
  calls.length = 0;
  assert.equal(dispatch('ArrowDown', { tagName: 'SELECT', matches: ['select'] }), false);
  assert.deepEqual(calls, []);

  // Modifier keys (Ctrl+F, Cmd+L, Ctrl+A) do NOT trigger shortcuts
  calls.length = 0;
  dispatch('f', { ctrlKey: true });
  dispatch('l', { metaKey: true });
  dispatch('a', { ctrlKey: true });
  assert.deepEqual(calls, []);

  // Space on non-interactive body triggers player.togglePlay() when enabled
  calls.length = 0;
  assert.equal(dispatch(' '), true);
  assert.deepEqual(calls, ['togglePlay']);

  // S and R trigger toggleShuffle and toggleRepeat when enabled, and respect modifiers
  calls.length = 0;
  dispatch('s');
  dispatch('r');
  assert.deepEqual(calls, ['toggleShuffle', 'toggleRepeat']);

  calls.length = 0;
  dispatch('s', { ctrlKey: true });
  dispatch('r', { metaKey: true });
  dispatch('s', { altKey: true });
  assert.deepEqual(calls, [], 'Modifier combos with S/R must not trigger playback toggles');

  // When keyboardShortcutsEnabled is false, single-character shortcuts are skipped, but Escape and Media keys stay active
  state.keyboardShortcutsEnabled = false;
  calls.length = 0;
  for (const ch of [' ', 'a', 'd', 'j', 'k', 'l', 'f', 'q', 'e', '/', 'm', 's', 'r']) {
    dispatch(ch);
  }
  assert.deepEqual(calls, [], 'Single-character shortcuts must be skipped when keyboardShortcutsEnabled is false');

  state.fullscreenMode = true;
  dispatch('Escape');
  dispatch('MediaPlayPause');
  dispatch('MediaTrackNext');
  assert.deepEqual(calls, ['fullscreen:false', 'togglePlay', 'next']);

  // Verify transport tooltips match actual keybindings (no K on Previous or L on Next)
  assert.match(indexHtml, /id="btn-prev"[^>]*title="Previous Track \(Shift\+A \/ Shift\+Left\)"/);
  assert.match(indexHtml, /id="btn-next"[^>]*title="Next Track \(Shift\+D \/ Shift\+Right\)"/);
  assert.doesNotMatch(indexHtml, /id="btn-prev"[^>]*title="[^"]*\(K\)/);
  assert.doesNotMatch(indexHtml, /id="btn-next"[^>]*title="[^"]*\(L\)/);
});
