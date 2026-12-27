/*
 * D'Tunes iOS UiUi WebAssembly Loader
 *
 * Loads the Liquid Glass WebAssembly UI on all supported WebGL 2 browsers
 * unless ?ios-classic or localStorage dtunes_ios_classic=1 is enabled.
 */
(function () {
  'use strict';

  var LOADER_VERSION = '1.6.1-uiui-wasm';
  var MANIFEST_URL = '/dist/uiui/manifest.json';
  var BRIDGE_URL = '/src/js/ios-uiui-bridge.js?v=' + LOADER_VERSION;
  var SAFE_JS_RE = /^[A-Za-z0-9._-]+\.js$/;
  var SAFE_WASM_RE = /^[A-Za-z0-9._-]+\.wasm$/;

  // Verified minimal WebAssembly probe modules (disassembled via wasm-dis):
  // - v128.const i32x4 0 0 0 0 (fixed-width SIMD, iOS Safari 16.4+)
  var WASM_SIMD_BYTES = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
    0x03, 0x02, 0x01, 0x00,
    0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x0b
  ]);
  // - legacy try/end (WASM_LEGACY_EXCEPTIONS=1, iOS Safari 15.2+)
  var WASM_LEGACY_EH_BYTES = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    0x03, 0x02, 0x01, 0x00,
    0x0a, 0x07, 0x01, 0x05, 0x00, 0x06, 0x40, 0x0b, 0x0b
  ]);

  function getQueryParam(name, loc) {
    try {
      var l = loc || (typeof location !== 'undefined' ? location : null);
      if (!l) return null;
      var search = l.search || '';
      var hash = l.hash || '';
      if (search) {
        var sp = new URLSearchParams(search);
        if (sp.has(name)) return sp.get(name);
      }
      if (hash) {
        var rawHash = hash.charAt(0) === '#' ? hash.slice(1) : hash;
        var qIdx = rawHash.indexOf('?');
        var hashQs = qIdx >= 0 ? rawHash.slice(qIdx + 1) : rawHash;
        if (hashQs) {
          var hp = new URLSearchParams(hashQs);
          if (hp.has(name)) return hp.get(name);
        }
      }
    } catch (_) {}
    return null;
  }

  function isDebugEnabled(loc) {
    var flag = getQueryParam('uiui-debug', loc);
    return flag === '1' || flag === 'true';
  }

  function resolveAppearanceOverride(loc) {
    var param = getQueryParam('appearance', loc);
    if (param === 'light' || param === 'dark') return param;
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        var saved = localStorage.getItem('dtunes-uiui-appearance');
        if (saved === 'light' || saved === 'dark') return saved;
      }
    } catch (_) {}
    return null;
  }

  function shouldBoot(doc, loc, win) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    var l = loc || (typeof location !== 'undefined' ? location : null);
    var w = win || (typeof window !== 'undefined' ? window : null);
    if (!d || !d.documentElement) return false;
    if (w && w.__STOP_DVERSE_WEB_APP__) return false;
    if (d.documentElement.getAttribute('data-os') !== 'ios') return false;
    var tail = ((l && l.search) || '') + ((l && l.hash) || '');
    if (/[?&#]ios-classic\b/.test(tail)) return false;
    return true;
  }

  function detectCapabilities(env) {
    var w = env && env.win ? env.win : (typeof window !== 'undefined' ? window : globalThis);
    var d = env && env.doc ? env.doc : (typeof document !== 'undefined' ? document : null);
    var wasm = env && env.WebAssembly ? env.WebAssembly : (typeof WebAssembly !== 'undefined' ? WebAssembly : null);
    var intl = env && env.Intl ? env.Intl : (typeof Intl !== 'undefined' ? Intl : null);
    var reasons = [];

    if (!w || typeof w.WebGL2RenderingContext === 'undefined') {
      reasons.push('missing-webgl2-ctor');
    }
    if (!intl || typeof intl.Segmenter !== 'function') {
      reasons.push('missing-intl-segmenter');
    }
    if (!wasm || typeof wasm.validate !== 'function') {
      reasons.push('missing-wasm-validate');
    } else {
      try {
        if (!wasm.validate(WASM_SIMD_BYTES)) reasons.push('missing-wasm-simd');
      } catch (_) {
        reasons.push('wasm-simd-error');
      }
      try {
        if (!wasm.validate(WASM_LEGACY_EH_BYTES)) reasons.push('missing-wasm-legacy-eh');
      } catch (_) {
        reasons.push('wasm-legacy-eh-error');
      }
    }

    var hasFloatRenderable = false;
    if (d && typeof d.createElement === 'function' && reasons.indexOf('missing-webgl2-ctor') === -1) {
      var probe = null;
      var gl = null;
      try {
        probe = d.createElement('canvas');
        gl = probe && typeof probe.getContext === 'function' ? probe.getContext('webgl2') : null;
        if (!gl) {
          reasons.push('webgl2-context-unavailable');
        } else {
          hasFloatRenderable = Boolean(
            (typeof gl.getExtension === 'function') &&
            (gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
          );
          if (!hasFloatRenderable) reasons.push('missing-float-renderable-ext');
        }
      } catch (_) {
        reasons.push('webgl2-probe-error');
      } finally {
        if (gl && typeof gl.getExtension === 'function') {
          try {
            var lose = gl.getExtension('WEBGL_lose_context');
            if (lose && typeof lose.loseContext === 'function') lose.loseContext();
          } catch (_) {}
        }
      }
    } else if (!d || typeof d.createElement !== 'function') {
      reasons.push('missing-document');
    }

    return {
      supported: reasons.length === 0,
      reasons: reasons
    };
  }

  function isSafeArtifactName(name, pattern) {
    return typeof name === 'string' && pattern.test(name) && name.indexOf('..') === -1;
  }

  var state = {
    active: false,
    tornDown: false,
    debug: false,
    root: null,
    splash: null,
    styleEl: null,
    canvas: null,
    safeAreaEl: null,
    resizeHandler: null,
    contextLostHandler: null,
    prevHostStatus: null,
    prevStatusBarStyle: null,
    prevThemeColor: null,
    prevAppearance: undefined,
    prevDataAppearance: null
  };

  var debugLines = [];
  function showDebugLine(msg) {
    if (!state.debug || typeof document === 'undefined') return;
    try {
      debugLines.push(String(msg));
      if (debugLines.length > 14) debugLines.shift();
      var el = document.getElementById('uiui-debug-badge');
      if (!el) {
        el = document.createElement('pre');
        el.id = 'uiui-debug-badge';
        el.style.cssText = 'position:fixed;left:8px;right:8px;top:8px;z-index:99999;background:rgba(0,0,0,0.88);color:#7ef9a9;font:11px/1.35 monospace;padding:8px 10px;border-radius:10px;border:1px solid rgba(255,255,255,0.2);white-space:pre-wrap;word-break:break-word;pointer-events:auto;max-height:55vh;overflow:auto;';
        (document.body || document.documentElement).appendChild(el);
      }
      el.textContent = debugLines.join('\n');
    } catch (_) {}
  }

  function log() {
    if (!state.debug) return;
    var msg = [].slice.call(arguments).join(' ');
    try {
      console.info.apply(console, ['[UiUiLoader]'].concat([].slice.call(arguments)));
    } catch (_) {}
    showDebugLine('[UiUiLoader] ' + msg);
  }

  function isDarkPreferred(override) {
    if (override === 'dark') return true;
    if (override === 'light') return false;
    try {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (_) {
      return false;
    }
  }

  function buildShellCss() {
    return (
      'html[data-uiui-active="1"] #app,' +
      'html[data-uiui-active="1"] #main-container,' +
      'html[data-uiui-active="1"] #player-footer,' +
      'html[data-uiui-active="1"] #mobile-nav,' +
      'html[data-uiui-active="1"] header.glass-panel,' +
      'html[data-uiui-active="1"] #search-positioner,' +
      'html[data-uiui-active="1"] #toast-container,' +
      'html[data-uiui-active="1"] #background-playing,' +
      'html[data-uiui-active="1"] #fullscreen-player,' +
      'html[data-uiui-active="1"] #context-menu{' +
        'display:none !important;' +
      '}' +
      'html[data-uiui-active="1"],html[data-uiui-active="1"] body{' +
        'overflow:hidden !important;' +
        'overscroll-behavior:none !important;' +
      '}' +
      '#ios-uiui-root{' +
        'position:fixed;inset:0;z-index:9000;overflow:hidden;' +
        'color-scheme:light dark;' +
        '--uiui-splash-bg:#f2f2f7;' +
        '--uiui-splash-fg:#1c1c1e;' +
        '--uiui-splash-muted:rgba(60,60,67,0.6);' +
        'background:var(--uiui-splash-bg);' +
      '}' +
      '@media (prefers-color-scheme:dark){' +
        ':root:not([data-appearance="light"]) #ios-uiui-root{' +
          '--uiui-splash-bg:#000000;' +
          '--uiui-splash-fg:#ffffff;' +
          '--uiui-splash-muted:rgba(235,235,245,0.6);' +
        '}' +
      '}' +
      ':root[data-appearance="dark"] #ios-uiui-root{' +
        '--uiui-splash-bg:#000000;' +
        '--uiui-splash-fg:#ffffff;' +
        '--uiui-splash-muted:rgba(235,235,245,0.6);' +
      '}' +
      '#uiui-canvas{' +
        'position:fixed;inset:0;width:100%;height:100%;display:block;outline:none;' +
        'touch-action:none;-webkit-user-select:none;user-select:none;' +
        '-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;' +
      '}' +
      '#uiui-input-layer{' +
        'position:fixed;inset:0;pointer-events:none;z-index:20;overflow:hidden;' +
      '}' +
      '#uiui-safe-area{' +
        'position:fixed;visibility:hidden;pointer-events:none;' +
        'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) ' +
        'env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);' +
      '}' +
      '#ios-uiui-splash{' +
        'position:fixed;inset:0;z-index:30;display:flex;flex-direction:column;' +
        'align-items:center;justify-content:center;gap:14px;' +
        'background:var(--uiui-splash-bg);color:var(--uiui-splash-fg);' +
        'font:500 15px/1.3 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;' +
        'transition:opacity 0.18s ease-out;' +
      '}' +
      '#ios-uiui-splash.is-hidden{' +
        'opacity:0;pointer-events:none;' +
      '}' +
      '#ios-uiui-splash .uiui-spinner{' +
        'position:relative;width:32px;height:32px;opacity:0.85;' +
      '}' +
      '#ios-uiui-splash .uiui-spinner > span{' +
        'position:absolute;left:0;top:13.5px;width:10px;height:4px;border-radius:2px;' +
        'background:var(--uiui-splash-muted);' +
        'transform-origin:16px 2px;' +
        'transform:rotate(calc(var(--s) * 45deg));' +
        'animation:uiui-spoke 800ms steps(8,end) infinite;' +
        'animation-delay:calc((var(--s) - 8) * 100ms);' +
      '}' +
      '@keyframes uiui-spoke{from{opacity:1;}50%,to{opacity:0.28;}}'
    );
  }

  function updateThemeColor(color) {
    try {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (!meta) return;
      if (state.prevThemeColor === null) {
        state.prevThemeColor = meta.getAttribute('content');
      }
      meta.setAttribute('content', color);
    } catch (_) {}
  }

  function updateSafeArea() {
    if (!state.safeAreaEl || typeof getComputedStyle !== 'function') return;
    try {
      var cs = getComputedStyle(state.safeAreaEl);
      window.uiuiSafeAreaInsets = {
        top: parseFloat(cs.paddingTop) || 0,
        left: parseFloat(cs.paddingLeft) || 0,
        bottom: parseFloat(cs.paddingBottom) || 0,
        right: parseFloat(cs.paddingRight) || 0
      };
    } catch (_) {}
  }

  function hideSplash() {
    var splash = state.splash;
    if (!splash) return;
    state.splash = null;
    splash.classList.add('is-hidden');
    var removed = false;
    var remove = function () {
      if (removed) return;
      removed = true;
      if (splash.parentNode) splash.parentNode.removeChild(splash);
    };
    splash.addEventListener('transitionend', remove, { once: true });
    setTimeout(remove, 260);
  }

  function mountShell(appearance) {
    if (document.getElementById('ios-uiui-root')) return null;

    state.prevAppearance = window.uiuiAppearance;
    state.prevDataAppearance = document.documentElement.getAttribute('data-appearance');
    if (appearance === 'light' || appearance === 'dark') {
      window.uiuiAppearance = appearance;
      document.documentElement.setAttribute('data-appearance', appearance);
    }

    window.uiuiDisplayCornerRadius = 0;

    var styleEl = document.createElement('style');
    styleEl.id = 'ios-uiui-shell-style';
    styleEl.textContent = buildShellCss();
    (document.head || document.documentElement).appendChild(styleEl);
    state.styleEl = styleEl;

    var root = document.createElement('div');
    root.id = 'ios-uiui-root';

    var canvas = document.createElement('canvas');
    canvas.id = 'uiui-canvas';
    canvas.setAttribute('data-uiui-canvas', '1');
    canvas.tabIndex = 0;
    canvas.style.cssText = 'width:100%;height:100%;display:block;touch-action:none;';

    var inputLayer = document.createElement('div');
    inputLayer.id = 'uiui-input-layer';
    inputLayer.setAttribute('aria-hidden', 'false');

    var safeAreaEl = document.createElement('div');
    safeAreaEl.id = 'uiui-safe-area';
    safeAreaEl.setAttribute('aria-hidden', 'true');

    var splash = document.createElement('div');
    splash.id = 'ios-uiui-splash';
    splash.setAttribute('role', 'status');
    splash.setAttribute('aria-label', "Loading D'Tunes");

    var spinner = document.createElement('div');
    spinner.className = 'uiui-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < 8; i++) {
      var spoke = document.createElement('span');
      spoke.style.setProperty('--s', String(i));
      spinner.appendChild(spoke);
    }

    var label = document.createElement('div');
    label.textContent = "D'Tunes";
    splash.appendChild(spinner);
    splash.appendChild(label);

    root.appendChild(canvas);
    root.appendChild(inputLayer);
    root.appendChild(safeAreaEl);
    root.appendChild(splash);

    (document.body || document.documentElement).appendChild(root);
    document.documentElement.setAttribute('data-uiui-active', '1');

    updateThemeColor(isDarkPreferred(appearance) ? '#000000' : '#f2f2f7');

    state.root = root;
    state.canvas = canvas;
    state.safeAreaEl = safeAreaEl;
    state.splash = splash;
    state.active = true;

    state.resizeHandler = updateSafeArea;
    window.addEventListener('resize', updateSafeArea);
    updateSafeArea();

    return canvas;
  }

  function teardown(reason) {
    if (state.tornDown) return;
    state.tornDown = true;
    state.active = false;
    if (reason) log('falling back to DOM UI:', reason);
    try {
      if (window.dtunesUiUiBridge && typeof window.dtunesUiUiBridge.detach === 'function') {
        window.dtunesUiUiBridge.detach();
      }
    } catch (_) {}

    if (state.resizeHandler) {
      window.removeEventListener('resize', state.resizeHandler);
      state.resizeHandler = null;
    }
    if (state.canvas && state.contextLostHandler) {
      state.canvas.removeEventListener('webglcontextlost', state.contextLostHandler);
      state.contextLostHandler = null;
    }
    if (state.root && state.root.parentNode) {
      state.root.parentNode.removeChild(state.root);
    }
    if (state.styleEl && state.styleEl.parentNode) {
      state.styleEl.parentNode.removeChild(state.styleEl);
    }
    state.root = null;
    state.splash = null;
    state.styleEl = null;
    state.canvas = null;
    state.safeAreaEl = null;

    try {
      document.documentElement.removeAttribute('data-uiui-active');
    } catch (_) {}

    if (state.prevThemeColor !== null) {
      try {
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', state.prevThemeColor);
      } catch (_) {}
      state.prevThemeColor = null;
    }
    if (state.prevAppearance === undefined) {
      try { delete window.uiuiAppearance; } catch (_) { window.uiuiAppearance = undefined; }
    } else {
      window.uiuiAppearance = state.prevAppearance;
    }
    if (state.prevDataAppearance === null) {
      document.documentElement.removeAttribute('data-appearance');
    } else {
      document.documentElement.setAttribute('data-appearance', state.prevDataAppearance);
    }
    if (state.prevHostStatus !== null) {
      window.uiuiHostStatus = state.prevHostStatus;
      state.prevHostStatus = null;
    }
    if (state.prevStatusBarStyle !== null) {
      window.uiuiStatusBarStyle = state.prevStatusBarStyle;
      state.prevStatusBarStyle = null;
    }
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.async = true;
      script.src = src;
      script.onload = function () { resolve(); };
      script.onerror = function () { reject(new Error('Failed to load ' + src)); };
      (document.head || document.documentElement).appendChild(script);
    });
  }

  function installHostHooks() {
    state.prevHostStatus = window.uiuiHostStatus || undefined;
    var prevHost = state.prevHostStatus;
    window.uiuiHostStatus = function (text, failure) {
      log('hostStatus:', text, 'failure=' + Boolean(failure));
      if (failure) {
        teardown(text || 'UiUi host failure');
      } else {
        hideSplash();
      }
      if (typeof prevHost === 'function') {
        try { prevHost(text, failure); } catch (_) {}
      }
    };

    state.prevStatusBarStyle = window.uiuiStatusBarStyle || undefined;
    var prevBar = state.prevStatusBarStyle;
    window.uiuiStatusBarStyle = function (style) {
      if (style === 'dark') updateThemeColor('#000000');
      else if (style === 'light') updateThemeColor('#f2f2f7');
      else updateThemeColor(isDarkPreferred(window.uiuiAppearance) ? '#000000' : '#f2f2f7');
      if (typeof prevBar === 'function') {
        try { prevBar(style); } catch (_) {}
      }
    };
  }

  function rewriteGlslArrayConstructors(source) {
    if (typeof source !== 'string' || source.indexOf('[') === -1) return source;
    var re = /\b((?:highp|mediump|lowp)\s+)?(vec[234]|ivec[234]|uvec[234]|float|int|uint|mat[234])\s+([A-Za-z_][A-Za-z0-9_]*)\s*\[(\d+)\]\s*=\s*(?:vec[234]|ivec[234]|uvec[234]|float|int|uint|mat[234])\s*\[\d+\]\s*\(/g;
    var out = '';
    var lastIdx = 0;
    var m;
    while ((m = re.exec(source)) !== null) {
      var start = m.index;
      var openParenIdx = re.lastIndex - 1;
      var depth = 1;
      var i = openParenIdx + 1;
      var args = [];
      var argStart = i;
      while (i < source.length && depth > 0) {
        var ch = source.charAt(i);
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) {
            args.push(source.slice(argStart, i).trim());
            break;
          }
        } else if (ch === ',' && depth === 1) {
          args.push(source.slice(argStart, i).trim());
          argStart = i + 1;
        }
        i++;
      }
      if (depth !== 0) continue;
      var j = i + 1;
      while (j < source.length && /\s/.test(source.charAt(j))) j++;
      if (source.charAt(j) !== ';') continue;

      var qual = m[1] || '';
      var type = m[2];
      var name = m[3];
      var count = m[4];
      var replacement = qual + type + ' ' + name + '[' + count + '];\n';
      for (var k = 0; k < args.length; k++) {
        replacement += name + '[' + k + '] = ' + args[k] + ';\n';
      }
      out += source.slice(lastIdx, start) + replacement;
      lastIdx = j + 1;
      re.lastIndex = lastIdx;
    }
    if (lastIdx === 0) return source;
    return out + source.slice(lastIdx);
  }

  function installShaderCompatHook() {
    if (typeof WebGL2RenderingContext === 'undefined') return;
    var proto = WebGL2RenderingContext.prototype;
    if (proto.__uiuiCompatHooked) return;
    proto.__uiuiCompatHooked = true;
    var origShaderSource = proto.shaderSource;
    proto.shaderSource = function (shader, source) {
      var patched = rewriteGlslArrayConstructors(source);
      return origShaderSource.call(this, shader, patched);
    };
  }

  function installWebGLDebugHook() {
    if (!state.debug || typeof WebGL2RenderingContext === 'undefined') return;
    var proto = WebGL2RenderingContext.prototype;
    if (proto.__uiuiDebugHooked) return;
    proto.__uiuiDebugHooked = true;
    var origCompile = proto.compileShader;
    var origLink = proto.linkProgram;
    proto.compileShader = function (shader) {
      var res = origCompile.call(this, shader);
      try {
        if (!this.getShaderParameter(shader, this.COMPILE_STATUS)) {
          var log = String(this.getShaderInfoLog(shader) || 'unknown compile error').trim();
          var srcTxt = String(this.getShaderSource(shader) || '');
          var typeName = this.getShaderParameter(shader, this.SHADER_TYPE) === this.VERTEX_SHADER ? 'VS' : 'FS';
          var head = srcTxt.slice(0, 120).replace(/\s+/g, ' ');
          showDebugLine('[GL ' + typeName + ' FAIL] ' + log.slice(0, 260) + ' | ' + head);
          console.error('[UiUi GL ' + typeName + ']', log, srcTxt);
        }
      } catch (_) {}
      return res;
    };
    proto.linkProgram = function (program) {
      var res = origLink.call(this, program);
      try {
        if (!this.getProgramParameter(program, this.LINK_STATUS)) {
          var log = String(this.getProgramInfoLog(program) || 'unknown link error').trim();
          showDebugLine('[GL LINK FAIL] ' + log.slice(0, 260));
          console.error('[UiUi GL LINK]', log);
        }
      } catch (_) {}
      return res;
    };
  }

  async function boot() {
    if (!shouldBoot()) return false;
    state.debug = isDebugEnabled();
    installShaderCompatHook();
    installWebGLDebugHook();

    var caps = detectCapabilities();
    if (!caps.supported) {
      var capMsg = 'falling back to Liquid Glass DOM UI: ' + caps.reasons.join(', ');
      try {
        console.warn('[UiUiLoader] ' + capMsg);
      } catch (_) {}
      showDebugLine('[UiUiLoader] ' + capMsg);
      return false;
    }

    var appearance = resolveAppearanceOverride();
    var canvas = mountShell(appearance);
    if (!canvas) return false;

    state.contextLostHandler = function () {
      teardown('webglcontextlost');
    };
    canvas.addEventListener('webglcontextlost', state.contextLostHandler);
    installHostHooks();

    try {
      log('fetching manifest:', MANIFEST_URL);
      var res = await fetch(MANIFEST_URL, { cache: 'no-store' });
      if (!res || !res.ok) {
        throw new Error('manifest HTTP ' + (res ? res.status : 'error'));
      }
      var manifest = await res.json();
      if (!manifest || !isSafeArtifactName(manifest.js, SAFE_JS_RE) || !isSafeArtifactName(manifest.wasm, SAFE_WASM_RE)) {
        throw new Error('invalid UiUi manifest');
      }
      if (state.tornDown) return false;

      log('loading bridge:', BRIDGE_URL);
      await loadScript(BRIDGE_URL);
      if (state.tornDown) return false;
      if (!window.dtunesUiUiBridge || typeof window.dtunesUiUiBridge.attach !== 'function') {
        throw new Error('dtunesUiUiBridge.attach missing');
      }

      var glueUrl = '/dist/uiui/' + manifest.js;
      log('loading glue:', glueUrl);
      await loadScript(glueUrl);
      if (state.tornDown) return false;
      if (typeof window.createDTunesUiUi !== 'function') {
        throw new Error('createDTunesUiUi factory missing');
      }

      log('instantiating WASM:', '/dist/uiui/' + manifest.wasm);
      var instance = await window.createDTunesUiUi({
        canvas: canvas,
        locateFile: function (p) {
          if (typeof p === 'string' && p.endsWith('.wasm')) {
            return '/dist/uiui/' + manifest.wasm;
          }
          return '/dist/uiui/' + p;
        },
        printErr: function () {
          var args = [].slice.call(arguments);
          console.error.apply(console, ['[UiUi]'].concat(args));
          showDebugLine('[UiUi ERR] ' + args.join(' '));
        }
      });
      if (state.tornDown) return false;

      window.dtunesUiUiBridge.attach(instance);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () {
          setTimeout(hideSplash, 120);
        });
      } else {
        setTimeout(hideSplash, 120);
      }
      log('attached UiUi instance');
      return true;
    } catch (err) {
      var errMsg = err && err.message ? err.message : String(err || 'boot error');
      console.error('[UiUiLoader]', err);
      showDebugLine('[UiUiLoader FAIL] ' + errMsg);
      teardown(errMsg);
      return false;
    }
  }

  var api = {
    VERSION: LOADER_VERSION,
    WASM_SIMD_BYTES: WASM_SIMD_BYTES,
    WASM_LEGACY_EH_BYTES: WASM_LEGACY_EH_BYTES,
    shouldBoot: shouldBoot,
    detectCapabilities: detectCapabilities,
    resolveAppearanceOverride: resolveAppearanceOverride,
    isSafeArtifactName: isSafeArtifactName,
    rewriteGlslArrayConstructors: rewriteGlslArrayConstructors,
    teardown: teardown,
    isActive: function () { return state.active; }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.dtunesUiUiLoader = api;
    if (typeof document !== 'undefined') {
      boot();
    }
  }
})();
