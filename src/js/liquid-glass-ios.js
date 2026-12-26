/* ==========================================================================
 * D'Tunes Native iOS 26 Liquid Glass UI Layer
 * Built exclusively from:
 *   1. ktiays/UiUi (https://github.com/ktiays/UiUi) — UIKit-faithful iOS 26
 *      NavigationBar, Large Title + ScrollEdgeEffectView, BarButtonItem &
 *      GlassGroupView, TabBar + LiquidLensView, CollectionViewListCell
 *      (InsetGrouped), SegmentedControl, Slider, Switch, Stepper, Button,
 *      SheetPresentationController + HomeGrabberView, ContextMenu,
 *      AlertController, ProgressView, PageControl.
 *   2. React Bits GlassSurface / GlassGroup / GlassLens WebGL2 optical engine
 *      (https://reactbits.dev/components/glass-surface).
 *
 * Scoped strictly to html[data-os="ios"] (iPhone/iPad & ?ios-glass preview).
 * Desktop and Android mobile browsers are 100% untouched.
 * ========================================================================== */
(function (global) {
  'use strict';

  if (global.__dtunesIOSLiquidGlassInit) return;
  global.__dtunesIOSLiquidGlassInit = true;

  var docEl = document.documentElement;
  if (!docEl || docEl.getAttribute('data-os') !== 'ios') return;

  var reducedTransparency = false;
  try {
    var rtQuery = window.matchMedia && window.matchMedia('(prefers-reduced-transparency: reduce)');
    reducedTransparency = Boolean(rtQuery && rtQuery.matches);
  } catch (_) {}

  var Engine = global.LiquidGlassEngine;

  /* ------------------------------------------------------------------
   * SF Symbol SVG Helpers (exact 2px stroke Apple SF Symbol style)
   * ------------------------------------------------------------------ */
  var SF = {
    chevronLeft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    chevronRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
    chevronDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    sparkles: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 3v3M20.5 4.5h-3M5 17v3M6.5 18.5h-3"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>',
    ellipsis: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
    person: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.6-3.6 4.6-5.2 8-5.2s6.4 1.6 8 5.2"/></svg>',
    playlist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h13M3 11h13M3 16h9"/><path d="M18 11v7a2 2 0 1 1-2-2h2"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 21s-7.2-4.7-9.4-8.8C.9 9 2.6 5.5 6.2 5.1c2-.2 3.7.8 4.8 2.3 1.1-1.5 2.8-2.5 4.8-2.3 3.6.4 5.3 3.9 3.6 7.1C19.2 16.3 12 21 12 21z"/></svg>',
    artist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7.5" r="3.5"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><circle cx="4" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="10" r="2" fill="currentColor"/><circle cx="20" cy="14" r="2" fill="currentColor"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>',
    cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>',
    waveform: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0l-4-4m4 4l4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>',
    spotify: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.58 14.42c-.18.3-.56.4-.86.21-2.36-1.44-5.33-1.77-8.83-.97-.34.08-.68-.13-.76-.47-.08-.34.13-.68.47-.76 3.83-.87 7.11-.5 9.77 1.13.3.18.4.56.21.86zm1.22-2.72c-.23.37-.71.49-1.08.26-2.7-1.66-6.82-2.14-10.02-1.17-.42.13-.87-.11-.99-.53-.13-.42.11-.87.53-.99 3.65-1.11 8.19-.57 11.3 1.35.37.23.49.71.26 1.08zm.1-2.83C14.66 8.95 9.32 8.77 6.23 9.71c-.49.15-1.02-.13-1.17-.62-.15-.49.13-1.02.62-1.17 3.55-1.08 9.45-.87 13.19 1.35.45.27.59.85.33 1.3-.27.44-.85.59-1.3.3z"/></svg>',
    ytmusic: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="10"/><path d="M10 8.5v7l6-3.5-6-3.5z" fill="#050507"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>'
  };

  /* ------------------------------------------------------------------
   * Haptics bridge
   * ------------------------------------------------------------------ */
  function fireHaptic(kind) {
    try {
      var map = { selection: 'select', light: 'tap', medium: 'select', heavy: 'success', soft: 'tap', success: 'success', warning: 'warn', error: 'error' };
      var mapped = map[kind] || 'tap';
      if (typeof global.haptic === 'function') global.haptic(mapped);
      else if (global.haptic && typeof global.haptic[kind] === 'function') global.haptic[kind]();
      else if (global.haptics && typeof global.haptics.pulse === 'function') global.haptics.pulse(kind === 'selection' ? 'soft' : kind);
    } catch (_) {}
  }

  /* ------------------------------------------------------------------
   * Core React Bits WebGL2 GlassSurface / GlassGroup / GlassLens
   * ------------------------------------------------------------------ */
  function makeStage(host) {
    var stage = document.createElement('div');
    stage.className = 'glass-surface__stage';
    stage.setAttribute('data-glass-stage', '');
    stage.setAttribute('data-haptic', 'none');
    stage.setAttribute('aria-hidden', 'true');
    var canvas = document.createElement('canvas');
    canvas.className = 'glass-surface__canvas';
    canvas.setAttribute('data-haptic', 'none');
    stage.appendChild(canvas);
    host.insertBefore(stage, host.firstChild);
    return { stage: stage, canvas: canvas };
  }

  function wrapContent(host, extraClass) {
    var existing = host.querySelector(':scope > .glass-surface__content');
    if (existing) return existing;
    var content = document.createElement('div');
    content.className = 'glass-surface__content' + (extraClass ? ' ' + extraClass : '');
    var nodes = Array.prototype.slice.call(host.childNodes);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.nodeType === 1 && (node.hasAttribute('data-glass-stage') || node.hasAttribute('data-haptic-cover'))) continue;
      content.appendChild(node);
    }
    host.appendChild(content);
    return content;
  }

  function mountGlassSurface(host, opts) {
    if (!host || !Engine || reducedTransparency) return null;
    if (host.dataset.liquidGlassMounted === '1') return host.__liquidGlassHandle || null;
    host.dataset.liquidGlassMounted = '1';

    opts = opts || {};
    var group = opts.group || null;
    var roleClass = opts.contentClass || '';

    host.classList.add('glass-surface');
    host.setAttribute('data-glass', '');

    var content = opts.rawContent || wrapContent(host, roleClass);
    var stageObj = group ? null : makeStage(host);

    var pieceSettings = {
      borderRadius: opts.borderRadius != null ? opts.borderRadius : 28,
      tint: opts.tint != null ? opts.tint : 'auto',
      tintOpacity: opts.tintOpacity != null ? opts.tintOpacity : 0.56,
      elasticity: opts.elasticity != null ? opts.elasticity : 0.9,
      interactive: opts.interactive !== false,
      bare: Boolean(opts.bare),
      adaptive: Boolean(opts.adaptive) && !opts.bare
    };

    var look = {
      refraction: opts.refraction != null ? opts.refraction : 1.0,
      depth: opts.depth != null ? opts.depth : 20,
      zoom: opts.zoom != null ? opts.zoom : 1,
      dispersion: opts.dispersion != null ? opts.dispersion : 0.16,
      frost: opts.frost != null ? opts.frost : 8.5,
      saturation: opts.saturation != null ? opts.saturation : 1.18,
      brightness: opts.brightness != null ? opts.brightness : 1.08,
      shine: opts.shine != null ? opts.shine : 1.24,
      lightAngle: opts.lightAngle != null ? opts.lightAngle : -25,
      shadow: opts.shadow != null ? opts.shadow : 0.52,
      followPointer: Boolean(opts.followPointer),
      merge: 0,
      cutout: Boolean(opts.cutout)
    };

    var lenses = new Set();
    var ownPieces = group ? group.pieces : new Set();

    var piece = Engine.createPiece({
      host: host,
      content: content,
      settings: function () { return pieceSettings; },
      lenses: lenses,
      delay: null,
      onInk: function (ink) {
        if (pieceSettings.adaptive && ink) host.setAttribute('data-ink', ink);
        else host.removeAttribute('data-ink');
      }
    });
    ownPieces.add(piece);

    var sheet = null;
    if (!group && stageObj) {
      sheet = Engine.createSheet({
        host: host,
        canvas: stageObj.canvas,
        pieces: ownPieces,
        root: opts.backdrop || document.documentElement,
        shaped: false,
        material: function () { return look; },
        onPlain: function (p) {
          p.content.style.opacity = '';
          p.bared = p.settings().bare ? {} : Engine.dressPiece(p, p.bared, Engine.frostStyle(look, p, null));
        }
      });
    }

    var onPointerDown = function (event) {
      if (event.button && event.button !== 0) return;
      if (event.defaultPrevented) return;
      if (!host.contains(event.target)) return;
      if (opts.shouldIgnoreEvent && opts.shouldIgnoreEvent(event)) return;
      if (pieceSettings.interactive && !pieceSettings.bare) Engine.holdPiece(piece, event);
      if (lenses.size > 0) Engine.holdLens(piece, event);
    };
    host.addEventListener('pointerdown', onPointerDown);

    var handle = {
      host: host,
      content: content,
      piece: piece,
      sheet: sheet,
      lenses: lenses,
      settings: pieceSettings,
      look: look,
      addLens: function (lensOpts) { return mountGlassLens(handle, lensOpts); },
      setSettings: function (patch) { Object.assign(pieceSettings, patch); Engine.wake(); },
      setLook: function (patch) { Object.assign(look, patch); Engine.wake(); },
      wake: function () { Engine.wake(); },
      destroy: function () {
        host.removeEventListener('pointerdown', onPointerDown);
        lenses.forEach(function (l) { l.leave(true); });
        lenses.clear();
        ownPieces.delete(piece);
        piece.leave();
        if (sheet) sheet.destroy();
        if (stageObj && stageObj.stage.parentNode) stageObj.stage.remove();
        delete host.dataset.liquidGlassMounted;
        delete host.__liquidGlassHandle;
      }
    };

    host.__liquidGlassHandle = handle;
    Engine.wake();
    return handle;
  }

  function mountGlassGroup(groupHost, opts) {
    if (!groupHost || !Engine || reducedTransparency) return null;
    if (groupHost.dataset.liquidGlassGroup === '1') return groupHost.__liquidGlassGroupHandle || null;
    groupHost.dataset.liquidGlassGroup = '1';

    opts = opts || {};
    groupHost.classList.add('glass-group');
    groupHost.setAttribute('data-glass', '');

    var stageObj = makeStage(groupHost);
    var pieces = new Set();

    var look = {
      refraction: opts.refraction != null ? opts.refraction : 0.98,
      depth: opts.depth != null ? opts.depth : 18,
      zoom: opts.zoom != null ? opts.zoom : 1,
      dispersion: opts.dispersion != null ? opts.dispersion : 0.14,
      frost: opts.frost != null ? opts.frost : 8.0,
      saturation: opts.saturation != null ? opts.saturation : 1.18,
      brightness: opts.brightness != null ? opts.brightness : 1.08,
      shine: opts.shine != null ? opts.shine : 1.24,
      lightAngle: opts.lightAngle != null ? opts.lightAngle : -25,
      shadow: opts.shadow != null ? opts.shadow : 0.48,
      followPointer: Boolean(opts.followPointer),
      merge: opts.merge != null ? opts.merge : 12,
      cutout: false
    };

    var sheet = Engine.createSheet({
      host: groupHost,
      canvas: stageObj.canvas,
      pieces: pieces,
      root: opts.backdrop || document.documentElement,
      shaped: false,
      material: function () { return look; },
      onPlain: function (p) {
        p.content.style.opacity = '';
        p.bared = p.settings().bare ? {} : Engine.dressPiece(p, p.bared, Engine.frostStyle(look, p, null));
      }
    });

    var groupHandle = {
      host: groupHost,
      pieces: pieces,
      sheet: sheet,
      look: look,
      addPiece: function (childHost, childOpts) {
        return mountGlassSurface(childHost, Object.assign({}, childOpts || {}, { group: groupHandle }));
      },
      wake: function () { Engine.wake(); },
      destroy: function () {
        sheet.destroy();
        if (stageObj && stageObj.stage.parentNode) stageObj.stage.remove();
        delete groupHost.dataset.liquidGlassGroup;
        delete groupHost.__liquidGlassGroupHandle;
      }
    };

    groupHost.__liquidGlassGroupHandle = groupHandle;
    Engine.wake();
    return groupHandle;
  }

  function mountGlassLens(surface, opts) {
    if (!surface || !Engine || reducedTransparency) return null;
    opts = opts || {};

    var box = document.createElement('div');
    box.className = 'glass-surface__lens';
    box.setAttribute('data-glass-stage', '');
    box.setAttribute('data-haptic', 'none');
    box.setAttribute('aria-hidden', 'true');
    box.inert = true;

    var canvas = document.createElement('canvas');
    canvas.className = 'glass-surface__loupe';
    canvas.setAttribute('data-haptic', 'none');

    var copy = document.createElement('div');
    copy.className = 'glass-surface__copy';

    var face = document.createElement('div');
    face.className = 'glass-surface__face';

    copy.appendChild(face);
    box.appendChild(canvas);
    box.appendChild(copy);
    surface.content.appendChild(box);

    var initialVal = opts.value != null ? opts.value : (opts.checked != null ? (opts.checked ? 1 : 0) : 0);
    var lensSettings = {
      control: opts.control || 'tabs',
      value: initialVal,
      width: opts.width,
      height: opts.height,
      inset: opts.inset != null ? opts.inset : 0,
      tint: opts.tint != null ? opts.tint : 'rgba(255, 255, 255, 0.22)',
      vibrant: Boolean(opts.vibrant),
      filled: Boolean(opts.filled),
      onChange: function (nextVal) {
        lensSettings.value = nextVal;
        if (typeof opts.onChange === 'function') opts.onChange(nextVal);
        if (typeof opts.onValueChange === 'function') opts.onValueChange(nextVal);
        if (typeof opts.onCheckedChange === 'function') opts.onCheckedChange(Boolean(nextVal));
      }
    };

    var lens = Engine.createLens(
      {
        box: box,
        face: face,
        canvas: canvas,
        settings: function () { return lensSettings; }
      },
      surface.content
    );
    surface.lenses.add(lens);
    Engine.wake();

    return {
      lens: lens,
      box: box,
      face: face,
      settings: lensSettings,
      setValue: function (v) {
        if (lensSettings.value === v) return;
        lensSettings.value = v;
        lens.stale = true;
        Engine.wake();
      },
      update: function (patch) {
        if (!patch) return;
        if (patch.checked !== undefined) patch.value = patch.checked ? 1 : 0;
        Object.assign(lensSettings, patch);
        lens.stale = true;
        Engine.wake();
      },
      refresh: function () {
        lens.stale = true;
        lens.copy.due = true;
        Engine.wake();
      },
      destroy: function () {
        surface.lenses.delete(lens);
        lens.leave(true);
        if (box.parentNode) box.remove();
      }
    };
  }

  /* ------------------------------------------------------------------
   * Reusable UiUi Controls: Switch (63x28), Stepper (94x32),
   * NavigationBar (54px + 34px Large Title), InsetGrouped ListCell
   * ------------------------------------------------------------------ */
  function createUiUiSwitch(opts) {
    opts = opts || {};
    var checked = Boolean(opts.checked);
    var host = document.createElement('button');
    host.type = 'button';
    host.className = 'uiui-switch' + (checked ? ' is-on' : '');
    host.setAttribute('role', 'switch');
    host.setAttribute('aria-checked', checked ? 'true' : 'false');
    if (opts.ariaLabel) host.setAttribute('aria-label', opts.ariaLabel);

    var track = document.createElement('span');
    track.className = 'uiui-switch__track';
    host.appendChild(track);

    var thumb = document.createElement('span');
    thumb.className = 'uiui-switch__thumb';
    host.appendChild(thumb);

    var surface = mountGlassSurface(host, {
      bare: true,
      borderRadius: 999,
      interactive: true,
      contentClass: 'uiui-switch__content'
    });

    var lensHandle = null;
    if (surface) {
      lensHandle = surface.addLens({
        control: 'switch',
        rest: 'fill',
        active: 'glass',
        checked: checked,
        tint: 'rgba(255, 255, 255, 0.92)',
        lift: 1.08,
        zoom: 1.12,
        refraction: 1.12,
        shine: 1.32,
        onCheckedChange: function (next) {
          setChecked(next, true);
        }
      });
    }

    function setChecked(next, emit) {
      checked = Boolean(next);
      host.classList.toggle('is-on', checked);
      host.setAttribute('aria-checked', checked ? 'true' : 'false');
      if (lensHandle) lensHandle.update({ checked: checked });
      if (emit) {
        fireHaptic('selection');
        if (typeof opts.onChange === 'function') opts.onChange(checked);
      }
    }

    host.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      setChecked(!checked, true);
    });

    host.setChecked = function (val) { setChecked(val, false); };
    host.isChecked = function () { return checked; };
    return host;
  }

  function createUiUiStepper(opts) {
    opts = opts || {};
    var min = opts.min != null ? opts.min : 0;
    var max = opts.max != null ? opts.max : 120;
    var step = opts.step != null ? opts.step : 5;
    var value = opts.value != null ? opts.value : 15;

    var wrap = document.createElement('div');
    wrap.className = 'uiui-stepper';
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', opts.ariaLabel || 'Stepper');

    var decBtn = document.createElement('button');
    decBtn.type = 'button';
    decBtn.className = 'uiui-stepper__btn';
    decBtn.setAttribute('aria-label', 'Decrease');
    decBtn.textContent = '−';

    var div = document.createElement('span');
    div.className = 'uiui-stepper__divider';

    var incBtn = document.createElement('button');
    incBtn.type = 'button';
    incBtn.className = 'uiui-stepper__btn';
    incBtn.setAttribute('aria-label', 'Increase');
    incBtn.textContent = '+';

    wrap.appendChild(decBtn);
    wrap.appendChild(div);
    wrap.appendChild(incBtn);

    function setVal(v, emit) {
      value = Math.max(min, Math.min(max, v));
      decBtn.disabled = value <= min;
      incBtn.disabled = value >= max;
      if (emit) {
        fireHaptic('selection');
        if (typeof opts.onChange === 'function') opts.onChange(value);
      }
    }

    decBtn.addEventListener('click', function () { setVal(value - step, true); });
    incBtn.addEventListener('click', function () { setVal(value + step, true); });
    setVal(value, false);

    mountGlassSurface(wrap, {
      borderRadius: 999,
      tintOpacity: 0.44,
      refraction: 0.85,
      depth: 14,
      frost: 7,
      shine: 1.20,
      shadow: 0.30,
      interactive: true,
      contentClass: 'uiui-stepper__content'
    });

    wrap.getValue = function () { return value; };
    wrap.setValue = function (v) { setVal(v, false); };
    return wrap;
  }

  function createBarButton(opts) {
    opts = opts || {};
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'uiui-bar-btn' + (opts.text ? ' uiui-bar-btn--text' : '') + (opts.prominent ? ' uiui-bar-btn--prominent' : '') + (opts.className ? ' ' + opts.className : '');
    if (opts.ariaLabel) btn.setAttribute('aria-label', opts.ariaLabel);
    if (opts.id) btn.id = opts.id;
    if (opts.icon) {
      btn.innerHTML = opts.icon;
    } else if (opts.text) {
      btn.textContent = opts.text;
    }
    if (typeof opts.onClick === 'function') {
      btn.addEventListener('click', function (e) {
        fireHaptic('light');
        opts.onClick(e);
      });
    }
    return btn;
  }

  function createNavigationBar(opts) {
    opts = opts || {};
    var nav = document.createElement('div');
    nav.className = 'uiui-navbar' + (opts.inlineOnly ? ' uiui-navbar--inline-only' : '');
    nav.setAttribute('data-uiui-navbar', opts.id || '');

    var topRow = document.createElement('div');
    topRow.className = 'uiui-navbar__row';

    var leading = document.createElement('div');
    leading.className = 'uiui-navbar__leading';
    if (opts.leading) {
      opts.leading.forEach(function (el) { leading.appendChild(el); });
    }

    var inlineTitle = document.createElement('div');
    inlineTitle.className = 'uiui-navbar__inline-title';
    inlineTitle.textContent = opts.title || '';

    var trailing = document.createElement('div');
    trailing.className = 'uiui-navbar__trailing';
    if (opts.trailing) {
      opts.trailing.forEach(function (el) { trailing.appendChild(el); });
    }

    topRow.appendChild(leading);
    topRow.appendChild(inlineTitle);
    topRow.appendChild(trailing);
    nav.appendChild(topRow);

    if (!opts.inlineOnly && opts.title) {
      var largeRow = document.createElement('div');
      largeRow.className = 'uiui-navbar__large-row';
      var h1 = document.createElement('h1');
      h1.className = 'uiui-navbar__large-title';
      h1.textContent = opts.title;
      largeRow.appendChild(h1);
      nav.appendChild(largeRow);
    }

    // Mount glass on circular bar buttons
    setTimeout(function () {
      var btns = nav.querySelectorAll('.uiui-bar-btn:not(.uiui-bar-btn--plain)');
      btns.forEach(function (b) {
        mountGlassSurface(b, {
          borderRadius: 999,
          tintOpacity: b.classList.contains('uiui-bar-btn--prominent') ? 0.35 : 0.48,
          refraction: 0.95,
          depth: 16,
          frost: 8,
          shine: 1.26,
          shadow: 0.38,
          interactive: true,
          contentClass: 'uiui-bar-btn__content'
        });
      });
    }, 30);

    return nav;
  }

  function createListCell(opts) {
    opts = opts || {};
    var tag = opts.interactive === false ? 'div' : 'button';
    var cell = document.createElement(tag);
    if (tag === 'button') cell.type = 'button';
    cell.className = 'uiui-list-cell' + (opts.destructive ? ' is-destructive' : '') + (opts.className ? ' ' + opts.className : '');
    if (opts.id) cell.id = opts.id;

    if (opts.icon) {
      var iconWrap = document.createElement('span');
      iconWrap.className = 'uiui-list-cell__icon' + (opts.iconBadge ? ' is-badge' : '');
      if (opts.iconColor) iconWrap.style.setProperty('--cell-icon-color', opts.iconColor);
      if (opts.iconBg) iconWrap.style.setProperty('--cell-icon-bg', opts.iconBg);
      iconWrap.innerHTML = opts.icon;
      cell.appendChild(iconWrap);
    }

    var body = document.createElement('span');
    body.className = 'uiui-list-cell__body';
    var titleEl = document.createElement('span');
    titleEl.className = 'uiui-list-cell__title';
    titleEl.textContent = opts.title || '';
    body.appendChild(titleEl);

    if (opts.subtitle) {
      var subEl = document.createElement('span');
      subEl.className = 'uiui-list-cell__subtitle';
      if (opts.subtitleId) subEl.id = opts.subtitleId;
      subEl.textContent = opts.subtitle;
      body.appendChild(subEl);
    }
    cell.appendChild(body);

    if (opts.detail || opts.detailId) {
      var detailEl = document.createElement('span');
      detailEl.className = 'uiui-list-cell__detail';
      if (opts.detailId) detailEl.id = opts.detailId;
      detailEl.textContent = opts.detail || '';
      cell.appendChild(detailEl);
    }

    if (opts.accessory) {
      var acc = document.createElement('span');
      acc.className = 'uiui-list-cell__accessory';
      acc.appendChild(opts.accessory);
      cell.appendChild(acc);
    } else if (opts.disclosure !== false && tag === 'button') {
      var chev = document.createElement('span');
      chev.className = 'uiui-list-cell__chevron';
      chev.innerHTML = SF.chevronRight;
      cell.appendChild(chev);
    }

    if (typeof opts.onClick === 'function') {
      cell.addEventListener('click', function (e) {
        fireHaptic('light');
        opts.onClick(e);
      });
    }

    return cell;
  }

  function createInsetGroup(title, cells) {
    var sec = document.createElement('section');
    sec.className = 'uiui-inset-section';
    if (title) {
      var hdr = document.createElement('div');
      hdr.className = 'uiui-inset-header';
      hdr.textContent = title;
      sec.appendChild(hdr);
    }
    var list = document.createElement('div');
    list.className = 'uiui-inset-group';
    (cells || []).forEach(function (c) {
      if (c) list.appendChild(c);
    });
    sec.appendChild(list);
    return sec;
  }

  /* ------------------------------------------------------------------
   * 1. Top ScrollEdgeEffectView + Collapsing Large Title Observer
   * ------------------------------------------------------------------ */
  function initScrollEdgeEffect() {
    if (!document.getElementById('ios-scroll-edge-top')) {
      var edge = document.createElement('div');
      edge.id = 'ios-scroll-edge-top';
      edge.setAttribute('aria-hidden', 'true');
      document.body.appendChild(edge);
    }

    var scrollContainer = document.getElementById('main-scroll-area') || window;
    var lastScrolled = false;
    function onScroll() {
      var y = scrollContainer === window
        ? (window.scrollY || docEl.scrollTop || 0)
        : scrollContainer.scrollTop;
      var scrolled = y > 24;
      if (scrolled !== lastScrolled) {
        lastScrolled = scrolled;
        docEl.classList.toggle('ios-scrolled', scrolled);
        if (Engine) Engine.wake();
      }
    }
    scrollContainer.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* ------------------------------------------------------------------
   * 2. Native iOS 26 TabBar (#mobile-nav) with LiquidLensView
   * ------------------------------------------------------------------ */
  function initTabBar() {
    var nav = document.getElementById('mobile-nav');
    if (!nav) return;

    var tabButtons = Array.prototype.slice.call(nav.querySelectorAll('button[data-nav]'));
    if (!tabButtons.length) return;

    // Replace settings avatar img inside Settings tab with crisp SF Symbol gear/sliders
    var settingsTab = nav.querySelector('button[data-nav="profile"]');
    if (settingsTab) {
      var avatarDiv = settingsTab.querySelector('div.rounded-full');
      if (avatarDiv) {
        avatarDiv.className = 'uiui-tab-icon-wrap';
        avatarDiv.innerHTML = '<svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
      }
    }

    var surface = mountGlassSurface(nav, {
      borderRadius: 999,
      tintOpacity: 0.56,
      refraction: 1.04,
      depth: 20,
      dispersion: 0.16,
      frost: 9.0,
      saturation: 1.22,
      brightness: 1.08,
      shine: 1.28,
      shadow: 0.52,
      interactive: true,
      contentClass: 'ios-lg-tabbar-content'
    });

    if (!surface) return;

    function getActiveIndex() {
      var idx = 0;
      for (var i = 0; i < tabButtons.length; i++) {
        if (tabButtons[i].classList.contains('active') || tabButtons[i].classList.contains('text-white')) {
          idx = i;
          break;
        }
      }
      var cssIdx = parseFloat(nav.style.getPropertyValue('--nav-index'));
      if (!isNaN(cssIdx) && cssIdx >= 0 && cssIdx < tabButtons.length) {
        return Math.round(cssIdx);
      }
      return idx;
    }

    var lensHandle = surface.addLens({
      control: 'tabs',
      rest: 'fill',
      active: 'glass',
      count: tabButtons.length,
      value: getActiveIndex(),
      lift: 1.12,
      zoom: 1.10,
      refraction: 1.16,
      depth: 1.20,
      dispersion: 1.20,
      shine: 1.34,
      onValueChange: function (nextIdx) {
        var idx = Math.max(0, Math.min(tabButtons.length - 1, Math.round(nextIdx)));
        if (idx !== getActiveIndex()) {
          fireHaptic('selection');
          tabButtons[idx].click();
        }
      }
    });

    var navMo = new MutationObserver(function () {
      var nextIdx = getActiveIndex();
      if (lensHandle) lensHandle.update({ value: nextIdx });
    });
    navMo.observe(nav, { attributes: true, attributeFilter: ['style', 'class'] });
    tabButtons.forEach(function (btn, idx) {
      navMo.observe(btn, { attributes: true, attributeFilter: ['class'] });
      btn.addEventListener('click', function () {
        fireHaptic('selection');
        if (lensHandle) lensHandle.update({ value: idx });
      });
    });

    global.__dtunesIOSTabBar = { surface: surface, lens: lensHandle };
  }

  /* ------------------------------------------------------------------
   * 3. Floating Mini-Player Accessory Pill (#queue-preview-pill)
   * ------------------------------------------------------------------ */
  function initMiniPlayerAccessory() {
    var pill = document.getElementById('queue-preview-pill');
    if (!pill) return;

    var surface = mountGlassSurface(pill, {
      borderRadius: 999,
      tintOpacity: 0.58,
      refraction: 1.0,
      depth: 18,
      dispersion: 0.14,
      frost: 8.5,
      saturation: 1.20,
      brightness: 1.08,
      shine: 1.24,
      shadow: 0.50,
      interactive: true,
      contentClass: 'ios-lg-miniplayer-content'
    });

    var mo = new MutationObserver(function () {
      if (Engine) Engine.wake();
    });
    mo.observe(pill, { attributes: true, attributeFilter: ['class', 'style'] });
    global.__dtunesIOSMiniPlayer = surface;
  }

  /* ------------------------------------------------------------------
   * 4. Native iOS Home View (#view-home)
   * ------------------------------------------------------------------ */
  function initHomeView() {
    var home = document.getElementById('view-home');
    if (!home || home.querySelector('[data-uiui-navbar="home"]')) return;

    var profileBtn = createBarButton({
      icon: SF.person,
      ariaLabel: 'Account & Profile',
      onClick: function () {
        if (global.ui && typeof global.ui.toggleProfileModal === 'function') {
          global.ui.toggleProfileModal(true);
        } else {
          var avatarBtn = document.getElementById('btn-header-avatar');
          if (avatarBtn) avatarBtn.click();
        }
      }
    });

    var navbar = createNavigationBar({
      id: 'home',
      title: 'Home',
      trailing: [profileBtn]
    });

    home.insertBefore(navbar, home.firstChild);
  }

  /* ------------------------------------------------------------------
   * 5. Native iOS Search View (#view-search)
   *    Large Title + UISearchBar glass pill + UiUi SegmentedControl
   * ------------------------------------------------------------------ */
  function initSearchView() {
    var view = document.getElementById('view-search');
    if (!view || view.querySelector('[data-uiui-navbar="search"]')) return;

    var navbar = createNavigationBar({
      id: 'search',
      title: 'Search'
    });

    // Native iOS UISearchBar pill synced with #search-input
    var searchBarWrap = document.createElement('div');
    searchBarWrap.className = 'uiui-searchbar-wrap';

    var searchPill = document.createElement('div');
    searchPill.className = 'uiui-searchbar';
    searchPill.innerHTML = '<span class="uiui-searchbar__icon">' + SF.search + '</span>';

    var iosInput = document.createElement('input');
    iosInput.type = 'search';
    iosInput.id = 'ios-uiui-search-input';
    iosInput.className = 'uiui-searchbar__input';
    iosInput.placeholder = 'Artists, Songs, Lyrics, and More';
    iosInput.setAttribute('autocomplete', 'off');
    iosInput.setAttribute('autocorrect', 'off');
    iosInput.setAttribute('spellcheck', 'false');

    var clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'uiui-searchbar__clear hidden';
    clearBtn.setAttribute('aria-label', 'Clear search');
    clearBtn.innerHTML = SF.close;

    searchPill.appendChild(iosInput);
    searchPill.appendChild(clearBtn);
    searchBarWrap.appendChild(searchPill);

    var realInput = document.getElementById('search-input');
    if (realInput) {
      iosInput.value = realInput.value || '';
      clearBtn.classList.toggle('hidden', !iosInput.value);

      iosInput.addEventListener('input', function () {
        realInput.value = iosInput.value;
        clearBtn.classList.toggle('hidden', !iosInput.value);
        realInput.dispatchEvent(new Event('input', { bubbles: true }));
      });

      iosInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          realInput.value = iosInput.value;
          realInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          if (global.searchManager && typeof global.searchManager.performSearch === 'function') {
            global.searchManager.performSearch(iosInput.value);
          }
        }
      });

      clearBtn.addEventListener('click', function () {
        iosInput.value = '';
        realInput.value = '';
        clearBtn.classList.add('hidden');
        realInput.dispatchEvent(new Event('input', { bubbles: true }));
        iosInput.focus();
      });
    }

    view.insertBefore(searchBarWrap, view.firstChild);
    view.insertBefore(navbar, view.firstChild);

    mountGlassSurface(searchPill, {
      borderRadius: 999,
      tintOpacity: 0.44,
      refraction: 0.90,
      depth: 16,
      frost: 8,
      shine: 1.22,
      shadow: 0.34,
      interactive: true,
      contentClass: 'uiui-searchbar__content'
    });

    // Transform #search-filter-bar into a true UiUi SegmentedControl
    var filterBar = document.getElementById('search-filter-bar');
    if (filterBar && !filterBar.dataset.uiuiSegmented) {
      filterBar.dataset.uiuiSegmented = '1';
      filterBar.classList.add('uiui-segmented');
      var pills = Array.prototype.slice.call(filterBar.querySelectorAll('.search-filter-pill'));
      var segSurface = mountGlassSurface(filterBar, {
        borderRadius: 999,
        tintOpacity: 0.42,
        refraction: 0.85,
        depth: 14,
        frost: 7,
        shine: 1.18,
        shadow: 0.28,
        interactive: true,
        contentClass: 'uiui-segmented__content'
      });
      if (segSurface && pills.length) {
        function getActiveFilterIdx() {
          for (var i = 0; i < pills.length; i++) {
            if (pills[i].classList.contains('is-active')) return i;
          }
          return 0;
        }
        var filterLens = segSurface.addLens({
          control: 'segments',
          rest: 'fill',
          active: 'glass',
          count: pills.length,
          value: getActiveFilterIdx(),
          lift: 1.06,
          zoom: 1.04,
          refraction: 1.10,
          shine: 1.28,
          onValueChange: function (idx) {
            var next = Math.max(0, Math.min(pills.length - 1, Math.round(idx)));
            if (pills[next]) {
              fireHaptic('selection');
              pills[next].click();
            }
          }
        });
        pills.forEach(function (p, idx) {
          p.addEventListener('click', function () {
            if (filterLens) filterLens.update({ value: idx });
          });
        });
      }
    }
  }

  /* ------------------------------------------------------------------
   * 6. Native Apple Music iOS Library View (#view-library)
   *    Large Title + GlassGroup [+ | Vibe] + InsetGrouped Menu + Grid
   * ------------------------------------------------------------------ */
  function initLibraryView() {
    var view = document.getElementById('view-library');
    if (!view || view.querySelector('[data-uiui-navbar="library"]')) return;

    var groupHost = document.createElement('div');
    groupHost.className = 'uiui-bar-pill-group';

    var addBtn = createBarButton({
      icon: SF.plus,
      ariaLabel: 'New Playlist',
      className: 'uiui-bar-btn--plain',
      onClick: function () { if (global.ui) global.ui.toggleModal(true); }
    });
    var vibeBtn = createBarButton({
      icon: SF.sparkles,
      ariaLabel: 'Vibe Mix',
      className: 'uiui-bar-btn--plain',
      onClick: function () { if (global.ui) global.ui.toggleVibeMixModal(true); }
    });
    groupHost.appendChild(addBtn);
    groupHost.appendChild(vibeBtn);

    var navbar = createNavigationBar({
      id: 'library',
      title: 'Library',
      trailing: [groupHost]
    });

    // Native Apple Music InsetGrouped category rows
    var menuGroup = createInsetGroup(null, [
      createListCell({
        icon: SF.playlist,
        iconColor: '#fa2d48',
        title: 'Playlists',
        onClick: function () {
          var target = document.getElementById('playlists-grid') || document.getElementById('library-playlists-section');
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }),
      createListCell({
        icon: SF.heart,
        iconColor: '#fa2d48',
        title: 'Liked Songs',
        onClick: function () {
          if (global.ui && typeof global.ui.openLikedSongs === 'function') global.ui.openLikedSongs();
          else if (global.ui && typeof global.ui.openPlaylist === 'function') global.ui.openPlaylist('liked');
        }
      }),
      createListCell({
        icon: SF.artist,
        iconColor: '#fa2d48',
        title: 'Artists',
        onClick: function () {
          var target = document.getElementById('liked-artists-grid') || document.getElementById('library-artists-section');
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }),
      createListCell({
        icon: SF.spotify,
        iconColor: '#30d158',
        title: 'Import from Spotify',
        onClick: function () { if (global.ui) global.ui.toggleSpotifyModal(true); }
      }),
      createListCell({
        icon: SF.ytmusic,
        iconColor: '#ff453a',
        title: 'Import from YT Music',
        onClick: function () { if (global.ui) global.ui.toggleYtMusicModal(true); }
      })
    ]);
    menuGroup.classList.add('uiui-library-menu');

    view.insertBefore(menuGroup, view.firstChild);
    view.insertBefore(navbar, view.firstChild);

    setTimeout(function () {
      mountGlassSurface(groupHost, {
        borderRadius: 999,
        tintOpacity: 0.48,
        refraction: 0.95,
        depth: 16,
        frost: 8,
        shine: 1.26,
        shadow: 0.38,
        interactive: true,
        contentClass: 'uiui-bar-pill-group__content'
      });
    }, 30);
  }

  /* ------------------------------------------------------------------
   * 7. Native Apple iOS Settings View (#view-settings)
   *    Large Title + InsetGrouped Sections + SegmentedControl + Switch
   * ------------------------------------------------------------------ */
  function initSettingsView() {
    var view = document.getElementById('view-settings');
    if (!view || view.querySelector('[data-uiui-navbar="settings"]')) return;

    var navbar = createNavigationBar({
      id: 'settings',
      title: 'Settings'
    });

    var container = document.createElement('div');
    container.className = 'uiui-settings-stack';

    // 1. Account / D'Verse Cloud InsetGrouped Card
    var signInBtn = document.createElement('button');
    signInBtn.type = 'button';
    signInBtn.className = 'uiui-pill-btn uiui-pill-btn--tinted';
    signInBtn.textContent = 'Sign In';
    signInBtn.addEventListener('click', function () {
      fireHaptic('light');
      if (global.cloudLibrary && typeof global.cloudLibrary.toggleAuth === 'function') {
        global.cloudLibrary.toggleAuth();
      } else {
        var origBtn = document.getElementById('dverse-settings-auth-button');
        if (origBtn) origBtn.click();
      }
    });

    var accountCard = createInsetGroup(null, [
      createListCell({
        interactive: false,
        className: 'uiui-account-cell',
        icon: SF.cloud,
        iconBadge: true,
        iconBg: 'linear-gradient(135deg, #0a84ff, #5e5ce6)',
        iconColor: '#ffffff',
        title: "D'Verse Cloud",
        subtitle: 'Sync library, likes & playlists',
        subtitleId: 'uiui-settings-cloud-status',
        accessory: signInBtn
      })
    ]);

    // 2. Audio Quality SegmentedControl synced with #setting-audio-quality
    var qualitySelect = document.getElementById('setting-audio-quality');
    var currentQuality = qualitySelect ? (qualitySelect.value || 'high') : 'high';
    var qualityModes = [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Standard' },
      { value: 'high', label: 'Lossless' }
    ];
    var qIndex = Math.max(0, qualityModes.findIndex(function (m) { return m.value === currentQuality; }));

    var qualitySeg = document.createElement('div');
    qualitySeg.className = 'uiui-segmented uiui-segmented--compact';
    var qButtons = qualityModes.map(function (m, idx) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'uiui-segmented__btn' + (idx === qIndex ? ' is-active' : '');
      b.textContent = m.label;
      b.dataset.value = m.value;
      qualitySeg.appendChild(b);
      return b;
    });

    var qualityRow = document.createElement('div');
    qualityRow.className = 'uiui-list-cell uiui-list-cell--stacked';
    qualityRow.innerHTML = '<div class="uiui-list-cell__row-top"><span class="uiui-list-cell__title">Audio Quality</span><span class="uiui-list-cell__detail" id="uiui-quality-kbps">' + (currentQuality === 'low' ? '96 kbps' : currentQuality === 'medium' ? '160 kbps' : '320 kbps') + '</span></div>';
    qualityRow.appendChild(qualitySeg);

    // Mount GlassSurface + GlassLens on Audio Quality SegmentedControl
    setTimeout(function () {
      var qSurface = mountGlassSurface(qualitySeg, {
        borderRadius: 999,
        tintOpacity: 0.42,
        refraction: 0.85,
        depth: 14,
        frost: 7,
        shine: 1.18,
        shadow: 0.25,
        interactive: true,
        contentClass: 'uiui-segmented__content'
      });
      var qLens = qSurface ? qSurface.addLens({
        control: 'segments',
        rest: 'fill',
        active: 'glass',
        count: qButtons.length,
        value: qIndex,
        lift: 1.05,
        zoom: 1.04,
        refraction: 1.08,
        shine: 1.26,
        onValueChange: function (idx) { selectQuality(Math.round(idx)); }
      }) : null;

      function selectQuality(idx) {
        idx = Math.max(0, Math.min(qButtons.length - 1, idx));
        qButtons.forEach(function (b, i) { b.classList.toggle('is-active', i === idx); });
        if (qLens) qLens.update({ value: idx });
        var mode = qualityModes[idx];
        var kbps = document.getElementById('uiui-quality-kbps');
        if (kbps) kbps.textContent = mode.value === 'low' ? '96 kbps' : mode.value === 'medium' ? '160 kbps' : '320 kbps';
        if (qualitySelect && qualitySelect.value !== mode.value) {
          qualitySelect.value = mode.value;
          qualitySelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }

      qButtons.forEach(function (b, idx) {
        b.addEventListener('click', function () {
          fireHaptic('selection');
          selectQuality(idx);
        });
      });
    }, 50);

    // Audio & Playback InsetGrouped Section
    var gaplessSwitch = createUiUiSwitch({
      checked: true,
      ariaLabel: 'Gapless Playback',
      onChange: function (val) {
        try { localStorage.setItem('dtunes_gapless', val ? '1' : '0'); } catch (_) {}
      }
    });

    var hapticsSwitch = createUiUiSwitch({
      checked: true,
      ariaLabel: 'Haptic Feedback',
      onChange: function (val) {
        try { localStorage.setItem('dtunes_haptics', val ? '1' : '0'); } catch (_) {}
      }
    });

    var audioGroup = createInsetGroup('AUDIO & PLAYBACK', [
      qualityRow,
      createListCell({
        icon: SF.sliders,
        iconBadge: true,
        iconBg: '#fa2d48',
        iconColor: '#ffffff',
        title: 'Equalizer',
        detail: '10-Band',
        onClick: function () { if (global.ui) global.ui.toggleEqualizerModal(true); }
      }),
      createListCell({
        icon: SF.moon,
        iconBadge: true,
        iconBg: '#5e5ce6',
        iconColor: '#ffffff',
        title: 'Sleep Timer',
        detail: 'Off',
        onClick: function () { if (global.ui) global.ui.toggleSleepTimerModal(true); }
      }),
      createListCell({
        interactive: false,
        icon: SF.waveform,
        iconBadge: true,
        iconBg: '#30d158',
        iconColor: '#ffffff',
        title: 'Gapless Playback',
        accessory: gaplessSwitch
      }),
      createListCell({
        interactive: false,
        icon: SF.sparkles,
        iconBadge: true,
        iconBg: '#ff9f0a',
        iconColor: '#ffffff',
        title: 'Liquid Glass Haptics',
        accessory: hapticsSwitch
      })
    ]);

    // Library & Import InsetGrouped Section
    var importGroup = createInsetGroup('LIBRARY & SYNC', [
      createListCell({
        icon: SF.spotify,
        iconBadge: true,
        iconBg: '#1db954',
        iconColor: '#ffffff',
        title: 'Import from Spotify',
        onClick: function () { if (global.ui) global.ui.toggleSpotifyModal(true); }
      }),
      createListCell({
        icon: SF.ytmusic,
        iconBadge: true,
        iconBg: '#ff2d55',
        iconColor: '#ffffff',
        title: 'Import from YT Music',
        onClick: function () { if (global.ui) global.ui.toggleYtMusicModal(true); }
      })
    ]);

    // About InsetGrouped Section
    var aboutGroup = createInsetGroup('ABOUT', [
      createListCell({
        icon: SF.info,
        iconBadge: true,
        iconBg: '#636366',
        iconColor: '#ffffff',
        title: "What's New",
        detail: 'iOS 26 • 1.6',
        onClick: function () { if (global.ui) global.ui.toggleChangelogModal(true); }
      })
    ]);

    container.appendChild(accountCard);
    container.appendChild(audioGroup);
    container.appendChild(importGroup);
    container.appendChild(aboutGroup);

    view.insertBefore(container, view.firstChild);
    view.insertBefore(navbar, view.firstChild);
  }

  /* ------------------------------------------------------------------
   * 8. Detail Views (Playlist / Album / Artist) — Native iOS Back + More
   * ------------------------------------------------------------------ */
  function initDetailViews() {
    var configs = [
      { id: 'view-playlist', backTarget: 'library', hasMore: true },
      { id: 'view-album', backTarget: 'home', hasMore: false },
      { id: 'view-artist', backTarget: 'home', hasMore: false }
    ];

    configs.forEach(function (cfg) {
      var view = document.getElementById(cfg.id);
      if (!view || view.querySelector('[data-uiui-navbar="' + cfg.id + '"]')) return;

      var backBtn = createBarButton({
        icon: SF.chevronLeft,
        ariaLabel: 'Back',
        onClick: function () {
          if (global.ui && typeof global.ui.switchView === 'function') {
            global.ui.switchView(cfg.backTarget);
          }
        }
      });

      var trailing = [];
      if (cfg.hasMore) {
        trailing.push(createBarButton({
          icon: SF.ellipsis,
          ariaLabel: 'Playlist Options',
          onClick: function () {
            var editBtn = document.getElementById('playlist-btn-edit');
            if (editBtn) editBtn.click();
          }
        }));
      }

      var nav = createNavigationBar({
        id: cfg.id,
        inlineOnly: true,
        leading: [backBtn],
        trailing: trailing
      });
      view.insertBefore(nav, view.firstChild);
    });
  }

  /* ------------------------------------------------------------------
   * 9. Native iOS 26 Expanded Player Sheet
   *    HomeGrabber + GlassGroup Header + SegmentedControl + Clean UiUi Slider
   * ------------------------------------------------------------------ */
  function initExpandedPlayer() {
    var footer = document.getElementById('player-footer');
    var header = document.getElementById('mobile-player-header');
    var tabs = document.getElementById('mobile-player-tabs');
    if (!footer || !header || !tabs) return;

    // 1. HomeGrabberView (36x5px)
    if (!footer.querySelector('.ios-lg-home-grabber')) {
      var grabber = document.createElement('div');
      grabber.className = 'ios-lg-home-grabber';
      grabber.setAttribute('aria-hidden', 'true');
      footer.insertBefore(grabber, footer.firstChild);
    }

    // 2. GlassGroupView Header (Collapse + SegmentedControl + Equalizer)
    var headerGroup = mountGlassGroup(header, {
      merge: 12,
      refraction: 0.96,
      depth: 18,
      frost: 8,
      shine: 1.24,
      shadow: 0.42
    });

    var collapseBtn = document.getElementById('mobile-player-collapse-btn');
    var eqBtn = document.getElementById('mobile-player-eq-btn');

    if (collapseBtn) {
      if (headerGroup) {
        headerGroup.addPiece(collapseBtn, { borderRadius: 999, tintOpacity: 0.48, interactive: true, contentClass: 'ios-lg-bar-btn-content' });
      } else {
        mountGlassSurface(collapseBtn, { borderRadius: 999, tintOpacity: 0.48, interactive: true, contentClass: 'ios-lg-bar-btn-content' });
      }
    }

    if (eqBtn) {
      if (headerGroup) {
        headerGroup.addPiece(eqBtn, { borderRadius: 999, tintOpacity: 0.48, interactive: true, contentClass: 'ios-lg-bar-btn-content' });
      } else {
        mountGlassSurface(eqBtn, { borderRadius: 999, tintOpacity: 0.48, interactive: true, contentClass: 'ios-lg-bar-btn-content' });
      }
    }

    // 3. SegmentedControl (Playing / Queue / History / Lyrics) with GlassLens
    var segSurface = headerGroup
      ? headerGroup.addPiece(tabs, { borderRadius: 999, tintOpacity: 0.46, interactive: true, contentClass: 'ios-lg-segments-content' })
      : mountGlassSurface(tabs, { borderRadius: 999, tintOpacity: 0.46, interactive: true, contentClass: 'ios-lg-segments-content' });

    function getVisibleTabBtns() {
      return Array.prototype.slice.call(tabs.querySelectorAll('.mobile-player-tab')).filter(function (b) {
        return !b.classList.contains('lyrics-unavailable') && b.offsetParent !== null;
      });
    }

    function getActiveSegIndex(visible) {
      for (var i = 0; i < visible.length; i++) {
        if (visible[i].classList.contains('active')) return i;
      }
      return 0;
    }

    var segLens = null;
    if (segSurface) {
      var initialVis = getVisibleTabBtns();
      segLens = segSurface.addLens({
        control: 'segments',
        rest: 'fill',
        active: 'glass',
        count: Math.max(initialVis.length, 3),
        value: getActiveSegIndex(initialVis),
        lift: 1.06,
        zoom: 1.04,
        refraction: 1.12,
        shine: 1.28,
        onValueChange: function (nextIdx) {
          var vis = getVisibleTabBtns();
          var idx = Math.max(0, Math.min(vis.length - 1, Math.round(nextIdx)));
          if (vis[idx] && !vis[idx].classList.contains('active')) {
            fireHaptic('selection');
            vis[idx].click();
          }
        }
      });

      var syncSeg = function () {
        var vis = getVisibleTabBtns();
        if (segLens && vis.length > 0) {
          segLens.update({ count: vis.length, value: getActiveSegIndex(vis) });
        }
      };

      var tabMo = new MutationObserver(syncSeg);
      tabMo.observe(tabs, { attributes: true, subtree: true, attributeFilter: ['class', 'style'] });

      // Resync cleanly whenever expanded player opens
      var bodyMo = new MutationObserver(function () {
        if (document.body.classList.contains('mobile-player-open')) {
          setTimeout(syncSeg, 60);
          setTimeout(syncSeg, 260);
        }
      });
      bodyMo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }

    // 4. Clean Native UiUi Slider (#seek-bar-container) — NO double box!
    var seekContainer = document.getElementById('seek-bar-container');
    var seekInput = document.getElementById('seek-bar');
    if (seekContainer && seekInput) {
      // Inject clean left/right tabular timestamps underneath the slider
      var centerGroup = document.getElementById('player-center-group');
      if (centerGroup && !document.getElementById('uiui-seek-times')) {
        var timesRow = document.createElement('div');
        timesRow.id = 'uiui-seek-times';
        timesRow.className = 'uiui-seek-times';
        timesRow.innerHTML = '<span id="uiui-time-elapsed">0:00</span><span id="uiui-time-remaining">-0:00</span>';
        centerGroup.appendChild(timesRow);
      }

      var sliderSurface = mountGlassSurface(seekContainer, {
        bare: true,
        borderRadius: 999,
        interactive: true,
        contentClass: 'ios-lg-slider-content'
      });

      function getFraction() {
        var max = parseFloat(seekInput.max) || 100;
        var val = parseFloat(seekInput.value) || 0;
        return max > 0 ? Math.max(0, Math.min(1, val / max)) : 0;
      }

      function fmtTime(sec) {
        if (!isFinite(sec) || sec < 0) sec = 0;
        var m = Math.floor(sec / 60);
        var s = Math.floor(sec % 60);
        return m + ':' + (s < 10 ? '0' : '') + s;
      }

      function syncSeekVisuals() {
        var frac = getFraction();
        seekContainer.style.setProperty('--uiui-slider-pct', (frac * 100).toFixed(2) + '%');
        if (sliderLens) sliderLens.update({ value: frac });
        var cur = parseFloat(seekInput.value) || 0;
        var dur = parseFloat(seekInput.max) || 0;
        var elEl = document.getElementById('uiui-time-elapsed');
        var remEl = document.getElementById('uiui-time-remaining');
        if (elEl) elEl.textContent = fmtTime(cur);
        if (remEl) remEl.textContent = dur > 0 ? '-' + fmtTime(Math.max(0, dur - cur)) : '-0:00';
      }

      var sliderLens = sliderSurface ? sliderSurface.addLens({
        control: 'slider',
        rest: 'fill',
        active: 'glass',
        value: getFraction(),
        min: 0,
        max: 1,
        lift: 1.12,
        zoom: 1.14,
        refraction: 1.18,
        dispersion: 1.22,
        shine: 1.36,
        onValueChange: function (frac) {
          var max = parseFloat(seekInput.max) || 100;
          seekInput.value = String(frac * max);
          seekContainer.style.setProperty('--uiui-slider-pct', (frac * 100).toFixed(2) + '%');
          seekInput.dispatchEvent(new Event('input', { bubbles: true }));
        },
        onDragEnd: function () {
          fireHaptic('selection');
          seekInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }) : null;

      seekInput.addEventListener('input', syncSeekVisuals);
      seekInput.addEventListener('change', syncSeekVisuals);
      setInterval(syncSeekVisuals, 500);
      syncSeekVisuals();
    }
  }

  /* ------------------------------------------------------------------
   * 10. Native iOS 26 SheetPresentationController for ALL Modals
   *     Top 36x5px Grabber + iOS NavigationBar (Cancel / Title / Action)
   *     + Native UiUi Switch & Stepper Controls inside Sheets
   * ------------------------------------------------------------------ */
  function upgradeModalToSheet(modalId, cfg) {
    var modal = document.getElementById(modalId);
    if (!modal) return;
    var card = modal.firstElementChild;
    if (!card || card.dataset.uiuiSheet === '1') return;
    card.dataset.uiuiSheet = '1';

    modal.classList.add('uiui-sheet-backdrop');
    card.classList.add('uiui-sheet-card');

    // Top HomeGrabberView (36x5px)
    var grabber = document.createElement('div');
    grabber.className = 'uiui-sheet-grabber';
    grabber.setAttribute('aria-hidden', 'true');

    // Native iOS Sheet NavigationBar (Cancel | Title | Action)
    var sheetNav = document.createElement('div');
    sheetNav.className = 'uiui-sheet-navbar';

    var cancelBtn = createBarButton({
      text: cfg.cancelLabel || 'Cancel',
      onClick: function () {
        if (typeof cfg.onClose === 'function') cfg.onClose();
        else modal.classList.add('hidden');
      }
    });

    var titleEl = document.createElement('div');
    titleEl.className = 'uiui-sheet-navbar__title';
    titleEl.textContent = cfg.title || '';

    var rightSlot = document.createElement('div');
    rightSlot.className = 'uiui-sheet-navbar__right';
    if (cfg.actionLabel) {
      var actBtn = createBarButton({
        text: cfg.actionLabel,
        prominent: cfg.actionProminent !== false,
        onClick: function () {
          if (typeof cfg.onAction === 'function') cfg.onAction();
        }
      });
      rightSlot.appendChild(actBtn);
    } else {
      var doneBtn = createBarButton({
        text: 'Done',
        prominent: true,
        onClick: function () {
          if (typeof cfg.onClose === 'function') cfg.onClose();
          else modal.classList.add('hidden');
        }
      });
      rightSlot.appendChild(doneBtn);
    }

    sheetNav.appendChild(cancelBtn);
    sheetNav.appendChild(titleEl);
    sheetNav.appendChild(rightSlot);

    card.insertBefore(sheetNav, card.firstChild);
    card.insertBefore(grabber, card.firstChild);

    // Mount glass on sheet nav bar buttons
    setTimeout(function () {
      sheetNav.querySelectorAll('.uiui-bar-btn').forEach(function (b) {
        mountGlassSurface(b, {
          borderRadius: 999,
          tintOpacity: b.classList.contains('uiui-bar-btn--prominent') ? 0.34 : 0.46,
          refraction: 0.90,
          depth: 14,
          frost: 7,
          shine: 1.24,
          shadow: 0.32,
          interactive: true,
          contentClass: 'uiui-bar-btn__content'
        });
      });
    }, 40);

    // Optional sheet-specific native UiUi controls
    if (typeof cfg.enhanceBody === 'function') {
      cfg.enhanceBody(card);
    }
  }

  function initAllSheets() {
    upgradeModalToSheet('equalizer-modal', {
      title: 'Equalizer',
      cancelLabel: 'Reset',
      actionLabel: 'Done',
      onClose: function () { if (global.ui) global.ui.resetEqualizer(); },
      onAction: function () { if (global.ui) global.ui.toggleEqualizerModal(false); },
      enhanceBody: function (card) {
        if (card.querySelector('.uiui-eq-toggle-row')) return;
        var eqSwitch = createUiUiSwitch({
          checked: true,
          ariaLabel: 'Enable Equalizer',
          onChange: function (on) {
            if (!on && global.ui && typeof global.ui.resetEqualizer === 'function') {
              global.ui.resetEqualizer();
            }
          }
        });
        var row = createInsetGroup(null, [
          createListCell({
            interactive: false,
            className: 'uiui-eq-toggle-row',
            icon: SF.sliders,
            iconBadge: true,
            iconBg: '#fa2d48',
            iconColor: '#ffffff',
            title: 'Master Equalizer',
            subtitle: '10-Band Acoustic Engine',
            accessory: eqSwitch
          })
        ]);
        var sheetNav = card.querySelector('.uiui-sheet-navbar');
        if (sheetNav && sheetNav.nextSibling) {
          card.insertBefore(row, sheetNav.nextSibling);
        }
      }
    });

    upgradeModalToSheet('vibe-mix-modal', {
      title: 'Vibe Mix',
      cancelLabel: 'Cancel',
      actionLabel: 'Create',
      onClose: function () { if (global.ui) global.ui.toggleVibeMixModal(false); },
      onAction: function () {
        var genBtn = document.getElementById('vibe-generate-btn') || document.querySelector('#vibe-mix-modal button[onclick*="generate"]');
        if (genBtn) genBtn.click();
      }
    });

    upgradeModalToSheet('sleep-timer-modal', {
      title: 'Sleep Timer',
      cancelLabel: 'Cancel',
      actionLabel: 'Start',
      onClose: function () { if (global.ui) global.ui.toggleSleepTimerModal(false); },
      onAction: function () {
        var mins = global.__dtunesIOSSleepMins || 15;
        if (global.sleepTimer && typeof global.sleepTimer.start === 'function') {
          global.sleepTimer.start(mins);
        }
        if (global.ui) global.ui.toggleSleepTimerModal(false);
      },
      enhanceBody: function (card) {
        if (card.querySelector('.uiui-sleep-controls')) return;
        global.__dtunesIOSSleepMins = 15;
        var stepper = createUiUiStepper({
          min: 5,
          max: 120,
          step: 5,
          value: 15,
          ariaLabel: 'Sleep Timer Minutes',
          onChange: function (v) {
            global.__dtunesIOSSleepMins = v;
            var lbl = document.getElementById('uiui-sleep-mins-val');
            if (lbl) lbl.textContent = v + ' min';
          }
        });
        var fadeSwitch = createUiUiSwitch({
          checked: true,
          ariaLabel: 'Fade Out Audio'
        });
        var grp = createInsetGroup('CUSTOM TIMER', [
          createListCell({
            interactive: false,
            title: 'Duration',
            detail: '15 min',
            detailId: 'uiui-sleep-mins-val',
            accessory: stepper
          }),
          createListCell({
            interactive: false,
            title: 'Fade Out Audio',
            subtitle: 'Smoothly lower volume before pausing',
            accessory: fadeSwitch
          })
        ]);
        grp.classList.add('uiui-sleep-controls');
        var sheetNav = card.querySelector('.uiui-sheet-navbar');
        if (sheetNav && sheetNav.nextSibling) {
          card.insertBefore(grp, sheetNav.nextSibling);
        }
      }
    });

    upgradeModalToSheet('playlist-modal', {
      title: 'New Playlist',
      cancelLabel: 'Cancel',
      actionLabel: 'Create',
      onClose: function () { if (global.ui) global.ui.toggleModal(false); },
      onAction: function () {
        var createBtn = document.querySelector('#playlist-modal button[onclick*="createPlaylist"]');
        if (createBtn) createBtn.click();
      }
    });

    upgradeModalToSheet('playlist-editor-modal', {
      title: 'Edit Playlist',
      cancelLabel: 'Cancel',
      actionLabel: 'Save',
      onClose: function () { if (global.ui) global.ui.togglePlaylistEditorModal(false); },
      onAction: function () {
        var saveBtn = document.querySelector('#playlist-editor-modal button[onclick*="save"]');
        if (saveBtn) saveBtn.click();
      }
    });

    upgradeModalToSheet('playlist-selector-modal', {
      title: 'Add to Playlist',
      cancelLabel: 'Cancel',
      onClose: function () {
        var m = document.getElementById('playlist-selector-modal');
        if (m) m.classList.add('hidden');
      }
    });

    upgradeModalToSheet('profile-modal', {
      title: 'Account',
      cancelLabel: 'Close',
      onClose: function () { if (global.ui) global.ui.toggleProfileModal(false); }
    });

    upgradeModalToSheet('spotify-modal', {
      title: 'Import Spotify',
      cancelLabel: 'Cancel',
      onClose: function () { if (global.ui) global.ui.toggleSpotifyModal(false); }
    });

    upgradeModalToSheet('ytmusic-modal', {
      title: 'Import YT Music',
      cancelLabel: 'Cancel',
      onClose: function () { if (global.ui) global.ui.toggleYtMusicModal(false); }
    });

    upgradeModalToSheet('changelog-modal', {
      title: "What's New",
      cancelLabel: 'Close',
      onClose: function () { if (global.ui) global.ui.toggleChangelogModal(false); }
    });
  }

  /* ------------------------------------------------------------------
   * 11. Native iOS 26 ContextMenu (#context-menu)
   * ------------------------------------------------------------------ */
  function initContextMenu() {
    var menu = document.getElementById('context-menu');
    if (!menu) return;

    mountGlassSurface(menu, {
      borderRadius: 26,
      tintOpacity: 0.62,
      refraction: 0.95,
      depth: 20,
      frost: 10,
      saturation: 1.20,
      brightness: 1.06,
      shine: 1.24,
      shadow: 0.62,
      interactive: false,
      contentClass: 'ios-lg-contextmenu-content'
    });
  }

  /* ------------------------------------------------------------------
   * 12. Native UiUi AlertController helper (320px, 34px radius, 48px pills)
   * ------------------------------------------------------------------ */
  function showIOSAlert(opts) {
    opts = opts || {};
    var existing = document.getElementById('ios-uiui-alert-backdrop');
    if (existing) existing.remove();

    var backdrop = document.createElement('div');
    backdrop.id = 'ios-uiui-alert-backdrop';
    backdrop.className = 'uiui-alert-backdrop';

    var card = document.createElement('div');
    card.className = 'uiui-alert-card';

    var title = document.createElement('div');
    title.className = 'uiui-alert-title';
    title.textContent = opts.title || 'Notice';

    var msg = document.createElement('div');
    msg.className = 'uiui-alert-message';
    msg.textContent = opts.message || '';

    var actions = document.createElement('div');
    actions.className = 'uiui-alert-actions';

    var list = opts.actions && opts.actions.length ? opts.actions : [
      { label: 'Cancel', style: 'cancel' },
      { label: 'OK', style: 'default' }
    ];

    list.forEach(function (act) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'uiui-alert-btn uiui-alert-btn--' + (act.style || 'default');
      btn.textContent = act.label || 'OK';
      btn.addEventListener('click', function () {
        fireHaptic(act.style === 'destructive' ? 'warning' : 'light');
        backdrop.remove();
        if (typeof act.onPress === 'function') act.onPress();
      });
      actions.appendChild(btn);
    });

    card.appendChild(title);
    if (opts.message) card.appendChild(msg);
    card.appendChild(actions);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    mountGlassSurface(card, {
      borderRadius: 34,
      tintOpacity: 0.62,
      refraction: 0.96,
      depth: 22,
      frost: 10,
      shine: 1.24,
      shadow: 0.65,
      interactive: false,
      contentClass: 'uiui-alert-content'
    });

    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) backdrop.remove();
    });

    return { dismiss: function () { backdrop.remove(); } };
  }

  /* ------------------------------------------------------------------
   * Bootstrap on DOMContentLoaded
   * ------------------------------------------------------------------ */
  function boot() {
    [
      initScrollEdgeEffect,
      initTabBar,
      initMiniPlayerAccessory,
      initHomeView,
      initSearchView,
      initLibraryView,
      initSettingsView,
      initDetailViews,
      initExpandedPlayer,
      initAllSheets,
      initContextMenu
    ].forEach(function (fn) {
      try { fn(); } catch (err) {
        if (global.console && console.error) console.error('[iOSGlass]', fn.name, err);
      }
    });

    // Wake WebGL2 engine after layout settles
    setTimeout(function () { if (Engine) Engine.wake(); }, 120);
    setTimeout(function () { if (Engine) Engine.wake(); }, 450);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  global.DTunesIOSGlass = {
    mountGlassSurface: mountGlassSurface,
    mountGlassGroup: mountGlassGroup,
    mountGlassLens: mountGlassLens,
    createUiUiSwitch: createUiUiSwitch,
    createUiUiStepper: createUiUiStepper,
    showAlert: showIOSAlert
  };
  global.showIOSAlert = showIOSAlert;
})(window);
