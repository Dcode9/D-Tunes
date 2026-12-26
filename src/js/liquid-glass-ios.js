/* ==========================================================================
 * D'Tunes iOS 26 Liquid Glass Component Layer
 * Combines:
 *   1. React Bits GlassSurface / GlassGroup / GlassLens WebGL2 optical engine
 *      (https://reactbits.dev/components/glass-surface)
 *   2. ktiays/UiUi Liquid Glass control architecture & spring physics
 *      (https://github.com/ktiays/UiUi — TabBar, SegmentedControl, Slider,
 *      Switch, LiquidLens, GlassContainerEffect, VisualEffectView)
 *
 * Scoped strictly to html[data-os="ios"] (iPhone/iPad & ?ios-glass preview).
 * Desktop and Android mobile browsers are completely unaffected.
 * ========================================================================== */
(function (global) {
  'use strict';

  if (global.__dtunesIOSLiquidGlassInit) return;
  global.__dtunesIOSLiquidGlassInit = true;

  var docEl = document.documentElement;
  if (!docEl || docEl.getAttribute('data-os') !== 'ios') return;

  var reducedTransparency = false;
  try {
    reducedTransparency = window.matchMedia && window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
  } catch (_) {}

  var Engine = global.LiquidGlassEngine;

  function fireHaptic(kind) {
    try {
      if (global.haptic && typeof global.haptic[kind] === 'function') {
        global.haptic[kind]();
      } else if (global.haptic && typeof global.haptic.light === 'function') {
        global.haptic.light();
      }
    } catch (_) {}
  }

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
      if (node.nodeType === 1 && node.hasAttribute('data-glass-stage')) continue;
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
    var stageObj = null;
    if (!group) {
      stageObj = makeStage(host);
    }

    var pieceSettings = {
      borderRadius: opts.borderRadius != null ? opts.borderRadius : 28,
      tint: opts.tint != null ? opts.tint : 'rgba(20, 20, 28, 1)',
      tintOpacity: opts.tintOpacity != null ? opts.tintOpacity : 0.44,
      elasticity: opts.elasticity != null ? opts.elasticity : 0.9,
      interactive: opts.interactive !== false,
      bare: Boolean(opts.bare),
      adaptive: Boolean(opts.adaptive) && !opts.bare
    };

    var look = {
      refraction: opts.refraction != null ? opts.refraction : 1,
      depth: opts.depth != null ? opts.depth : 20,
      zoom: opts.zoom != null ? opts.zoom : 1,
      dispersion: opts.dispersion != null ? opts.dispersion : 0.12,
      frost: opts.frost != null ? opts.frost : 10,
      saturation: opts.saturation != null ? opts.saturation : 1.18,
      brightness: opts.brightness != null ? opts.brightness : 1.04,
      shine: opts.shine != null ? opts.shine : 1.15,
      lightAngle: opts.lightAngle != null ? opts.lightAngle : -25,
      shadow: opts.shadow != null ? opts.shadow : 0.45,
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
      if (pieceSettings.interactive && !pieceSettings.bare) {
        Engine.holdPiece(piece, event);
      }
      if (lenses.size > 0) {
        Engine.holdLens(piece, event);
      }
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
      addLens: function (lensOpts) {
        return mountGlassLens(handle, lensOpts);
      },
      setSettings: function (patch) {
        Object.assign(pieceSettings, patch);
        Engine.wake();
      },
      setLook: function (patch) {
        Object.assign(look, patch);
        Engine.wake();
      },
      wake: function () {
        Engine.wake();
      },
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
      refraction: opts.refraction != null ? opts.refraction : 1,
      depth: opts.depth != null ? opts.depth : 18,
      zoom: opts.zoom != null ? opts.zoom : 1,
      dispersion: opts.dispersion != null ? opts.dispersion : 0.14,
      frost: opts.frost != null ? opts.frost : 10,
      saturation: opts.saturation != null ? opts.saturation : 1.2,
      brightness: opts.brightness != null ? opts.brightness : 1.05,
      shine: opts.shine != null ? opts.shine : 1.18,
      lightAngle: opts.lightAngle != null ? opts.lightAngle : -25,
      shadow: opts.shadow != null ? opts.shadow : 0.45,
      followPointer: Boolean(opts.followPointer),
      merge: opts.merge != null ? opts.merge : 14,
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
        return mountGlassSurface(childHost, Object.assign({}, childOpts, { group: groupHandle }));
      },
      wake: function () {
        Engine.wake();
      },
      destroy: function () {
        sheet.destroy();
        if (stageObj.stage.parentNode) stageObj.stage.remove();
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

    var lensSettings = {
      control: opts.control || 'tabs',
      value: opts.value != null ? opts.value : 0,
      width: opts.width,
      height: opts.height,
      inset: opts.inset != null ? opts.inset : 0,
      tint: opts.tint != null ? opts.tint : 'rgba(255, 255, 255, 0.22)',
      vibrant: Boolean(opts.vibrant),
      filled: Boolean(opts.filled),
      onChange: function (nextVal) {
        lensSettings.value = nextVal;
        if (typeof opts.onChange === 'function') opts.onChange(nextVal);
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
      refresh: function () {
        lens.stale = true;
        lens.copy.due = true;
        Engine.wake();
      }
    };
  }

  /* ========================================================================
   * 1. Floating iOS 26 Liquid Glass TabBar (#mobile-nav)
   *    UiUi TabBar + React Bits GlassSurface + GlassLens(control: 'tabs')
   * ======================================================================== */
  function initMobileTabBar() {
    var nav = document.getElementById('mobile-nav');
    if (!nav) return null;

    var legacyIndicator = document.getElementById('mobile-nav-indicator');
    if (legacyIndicator) {
      legacyIndicator.setAttribute('data-glass-stage', '');
      legacyIndicator.style.display = 'none';
    }

    var surface = mountGlassSurface(nav, {
      contentClass: 'ios-lg-tabbar-content',
      borderRadius: 32,
      refraction: 1.05,
      depth: 22,
      frost: 10,
      dispersion: 0.14,
      shine: 1.2,
      tint: 'rgba(18, 18, 26, 1)',
      tintOpacity: 0.42,
      elasticity: 1,
      interactive: true
    });
    if (!surface) return null;

    var getButtons = function () {
      return Array.prototype.slice.call(surface.content.querySelectorAll('button[data-nav]'));
    };

    var getActiveIndex = function () {
      var btns = getButtons();
      for (var i = 0; i < btns.length; i++) {
        if (btns[i].classList.contains('active')) return i;
      }
      var idx = parseInt(nav.style.getPropertyValue('--nav-index') || '0', 10);
      return Number.isFinite(idx) ? Math.max(0, Math.min(btns.length - 1, idx)) : 0;
    };

    var lensHandle = surface.addLens({
      control: 'tabs',
      value: getActiveIndex(),
      tint: 'rgba(255, 255, 255, 0.22)',
      vibrant: true,
      onChange: function (index) {
        var btns = getButtons();
        var target = btns[index];
        if (!target) return;
        fireHaptic('selection');
        if (!target.classList.contains('active')) {
          target.click();
        }
      }
    });

    // Keep GlassLens synchronized whenever D-Tunes updates nav state programmatically
    var syncNav = function () {
      if (lensHandle) lensHandle.setValue(getActiveIndex());
    };
    var navObserver = new MutationObserver(syncNav);
    navObserver.observe(nav, { attributes: true, attributeFilter: ['style', 'class'], subtree: true });

    return { surface: surface, lens: lensHandle, sync: syncNav };
  }

  /* ========================================================================
   * 2. Floating Liquid Glass Header (header.glass-panel) & Mini-Player (#info-island)
   *    UiUi VisualEffectView(GlassEffect::Regular) + React Bits GlassSurface
   * ======================================================================== */
  function initHeaderAndMiniPlayer() {
    var header = document.querySelector('header.glass-panel');
    var headerSurface = null;
    if (header) {
      headerSurface = mountGlassSurface(header, {
        contentClass: 'ios-lg-header-content',
        borderRadius: 26,
        refraction: 0.9,
        depth: 18,
        frost: 11,
        dispersion: 0.1,
        shine: 1.12,
        tint: 'rgba(18, 18, 26, 1)',
        tintOpacity: 0.44,
        elasticity: 0.5,
        interactive: false
      });
    }

    var island = document.getElementById('info-island');
    var islandSurface = null;
    if (island) {
      islandSurface = mountGlassSurface(island, {
        contentClass: 'ios-lg-island-content',
        borderRadius: 26,
        refraction: 0.98,
        depth: 20,
        frost: 11,
        dispersion: 0.12,
        shine: 1.15,
        tint: 'rgba(18, 18, 26, 1)',
        tintOpacity: 0.46,
        elasticity: 0.85,
        interactive: true,
        shouldIgnoreEvent: function (ev) {
          return document.body.classList.contains('mobile-player-open') || Boolean(ev.target && ev.target.closest('button'));
        }
      });
    }

    return { headerSurface: headerSurface, islandSurface: islandSurface };
  }

  /* ========================================================================
   * 3. Expanded Player Top Chrome: GlassGroup (Collapse + SegmentedControl + EQ)
   *    UiUi GlassContainerEffect + SegmentedControl + LiquidLens + Button
   * ======================================================================== */
  function initExpandedPlayerHeader() {
    var header = document.querySelector('.mobile-player-header');
    if (!header) return null;

    var group = mountGlassGroup(header, {
      merge: 14,
      refraction: 1.0,
      depth: 18,
      frost: 10,
      dispersion: 0.14,
      shine: 1.18
    });
    if (!group) return null;

    var collapseBtn = header.querySelector('.mobile-collapse-btn');
    var tabsEl = header.querySelector('.mobile-player-tabs');
    var eqBtn = header.querySelector('button[aria-label*="Equalizer"]');

    if (collapseBtn) {
      group.addPiece(collapseBtn, {
        contentClass: 'ios-lg-circle-btn-content',
        borderRadius: 999,
        tint: 'rgba(24, 24, 34, 1)',
        tintOpacity: 0.44,
        elasticity: 1,
        interactive: true
      });
    }

    var segSurface = null;
    var segLens = null;
    if (tabsEl) {
      segSurface = group.addPiece(tabsEl, {
        contentClass: 'ios-lg-segments-content',
        borderRadius: 999,
        tint: 'rgba(20, 20, 28, 1)',
        tintOpacity: 0.48,
        elasticity: 0.85,
        interactive: true
      });

      var getVisibleTabs = function () {
        var all = Array.prototype.slice.call(segSurface.content.querySelectorAll('button[role="tab"]'));
        var visible = [];
        for (var i = 0; i < all.length; i++) {
          var isHidden = all[i].classList.contains('lyrics-unavailable') || all[i].classList.contains('hidden');
          all[i].inert = isHidden;
          if (!isHidden) visible.push(all[i]);
        }
        return visible;
      };

      var getActiveTabIndex = function () {
        var vis = getVisibleTabs();
        for (var i = 0; i < vis.length; i++) {
          if (vis[i].classList.contains('is-active') || vis[i].classList.contains('active')) return i;
        }
        return 0;
      };

      segLens = segSurface.addLens({
        control: 'segments',
        value: getActiveTabIndex(),
        tint: 'rgba(255, 255, 255, 0.24)',
        vibrant: true,
        onChange: function (idx) {
          var vis = getVisibleTabs();
          var target = vis[idx];
          if (!target) return;
          fireHaptic('selection');
          if (!target.classList.contains('is-active')) {
            target.click();
          }
        }
      });

      var tabObserver = new MutationObserver(function () {
        var idx = getActiveTabIndex();
        if (segLens) {
          segLens.setValue(idx);
          segLens.refresh();
        }
      });
      tabObserver.observe(tabsEl, { attributes: true, attributeFilter: ['class', 'style', 'aria-selected'], subtree: true });
    }

    if (eqBtn) {
      group.addPiece(eqBtn, {
        contentClass: 'ios-lg-circle-btn-content',
        borderRadius: 999,
        tint: 'rgba(24, 24, 34, 1)',
        tintOpacity: 0.44,
        elasticity: 1,
        interactive: true
      });
    }

    return { group: group, segSurface: segSurface, segLens: segLens };
  }

  /* ========================================================================
   * 4. Expanded Player Seekbar: Liquid Glass Slider Lens (#seek-bar-container)
   *    UiUi SliderGlassVisualElement + React Bits GlassLens(control: 'slider')
   * ======================================================================== */
  function initSeekbarLiquidSlider() {
    var container = document.getElementById('seek-bar-container');
    var input = document.getElementById('seek-bar');
    if (!container || !input) return null;

    var host = document.createElement('div');
    host.className = 'ios-lg-slider-overlay';
    host.setAttribute('data-haptic', 'none');
    container.appendChild(host);

    var surface = mountGlassSurface(host, {
      bare: true,
      interactive: false,
      borderRadius: 999,
      refraction: 1.15,
      depth: 16,
      frost: 4,
      dispersion: 0.2,
      shine: 1.35,
      shadow: 0.4
    });
    if (!surface) {
      host.remove();
      return null;
    }

    var isScrubbing = false;
    var readRatio = function () {
      var min = parseFloat(input.min || '0');
      var max = parseFloat(input.max || '100');
      var val = parseFloat(input.value || '0');
      if (!Number.isFinite(max) || max <= min) return 0;
      return Math.max(0, Math.min(1, (val - min) / (max - min)));
    };

    var lensHandle = surface.addLens({
      control: 'slider',
      value: readRatio(),
      width: 34,
      height: 22,
      inset: 0,
      tint: 'rgba(255, 255, 255, 0.94)',
      onChange: function (ratio) {
        if (input.disabled) return;
        isScrubbing = true;
        var min = parseFloat(input.min || '0');
        var max = parseFloat(input.max || '100');
        if (!Number.isFinite(max) || max <= min) return;
        var nextVal = min + ratio * (max - min);
        input.value = String(nextVal);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    host.addEventListener('pointerdown', function () {
      if (!input.disabled) {
        isScrubbing = true;
        container.classList.add('ios-lg-scrubbing');
        fireHaptic('light');
      }
    });
    var endScrub = function () {
      if (!isScrubbing) return;
      isScrubbing = false;
      container.classList.remove('ios-lg-scrubbing');
      if (!input.disabled) {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };
    window.addEventListener('pointerup', endScrub);
    window.addEventListener('pointercancel', endScrub);

    // Sync slider lens with audio playback progress when player is open
    var lastSynced = -1;
    var syncSlider = function () {
      if (isScrubbing || !document.body.classList.contains('mobile-player-open')) return;
      var ratio = readRatio();
      if (Math.abs(ratio - lastSynced) > 0.002) {
        lastSynced = ratio;
        if (lensHandle) lensHandle.setValue(ratio);
      }
    };

    input.addEventListener('input', function () {
      if (!isScrubbing) syncSlider();
    });
    var audio = document.getElementById('audio-player');
    if (audio) {
      audio.addEventListener('timeupdate', syncSlider);
      audio.addEventListener('loadedmetadata', syncSlider);
    }
    setInterval(syncSlider, 250);

    return { surface: surface, lens: lensHandle, sync: syncSlider };
  }

  /* ========================================================================
   * 5. Liquid Glass Switches (UiUi SwitchModernVisualElement + GlassLens 'switch')
   * ======================================================================== */
  function enhanceToggleSwitch(checkbox) {
    if (!checkbox || checkbox.dataset.iosGlassSwitch === '1') return;
    var label = checkbox.closest('label');
    if (!label) return;
    var track = label.querySelector('.peer-checked\\:bg-white, [class*="rounded-full"][class*="w-11"]');
    if (!track) return;

    checkbox.dataset.iosGlassSwitch = '1';
    track.classList.add('ios-lg-switch-track');

    var surface = mountGlassSurface(track, {
      contentClass: 'ios-lg-switch-content',
      borderRadius: 999,
      refraction: 1.0,
      depth: 14,
      frost: 6,
      dispersion: 0.16,
      shine: 1.25,
      tint: checkbox.checked ? 'rgba(52, 199, 89, 1)' : 'rgba(120, 120, 128, 1)',
      tintOpacity: checkbox.checked ? 0.72 : 0.36,
      elasticity: 0.8,
      interactive: true
    });
    if (!surface) return;

    var lensHandle = surface.addLens({
      control: 'switch',
      value: checkbox.checked ? 1 : 0,
      width: 30,
      height: 22,
      inset: 2,
      tint: 'rgba(255, 255, 255, 0.96)',
      onChange: function (val) {
        var next = val >= 0.5;
        if (checkbox.checked !== next) {
          checkbox.checked = next;
          checkbox.dispatchEvent(new Event('change', { bubbles: true }));
          fireHaptic('selection');
        }
        surface.setSettings({
          tint: next ? 'rgba(52, 199, 89, 1)' : 'rgba(120, 120, 128, 1)',
          tintOpacity: next ? 0.72 : 0.36
        });
      }
    });

    checkbox.addEventListener('change', function () {
      var on = checkbox.checked;
      if (lensHandle) lensHandle.setValue(on ? 1 : 0);
      surface.setSettings({
        tint: on ? 'rgba(52, 199, 89, 1)' : 'rgba(120, 120, 128, 1)',
        tintOpacity: on ? 0.72 : 0.36
      });
    });
  }

  /* ========================================================================
   * 6. Boot & Lifecycle Coordination
   * ======================================================================== */
  function boot() {
    docEl.classList.add('ios-liquid-glass-ready');
    if (reducedTransparency || !Engine) {
      docEl.classList.add('ios-liquid-glass-fallback');
      return;
    }

    var nav = initMobileTabBar();
    var chrome = initHeaderAndMiniPlayer();
    var playerHeader = initExpandedPlayerHeader();
    var seekSlider = initSeekbarLiquidSlider();

    // Enhance known iOS switches
    var vibeSwitch = document.getElementById('vibe-infuse-taste');
    if (vibeSwitch) enhanceToggleSwitch(vibeSwitch);

    // Watch body state transitions (expanded player, search, keyboard) to wake/settle glass cleanly
    var bodyObserver = new MutationObserver(function () {
      if (Engine) Engine.wake(450);
      if (nav && nav.sync) nav.sync();
      if (seekSlider && seekSlider.sync) seekSlider.sync();
      if (playerHeader && playerHeader.segLens) playerHeader.segLens.refresh();
    });
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    // Wake on scroll inside main-container so glass refracts live artwork & cards smoothly
    var mainEl = document.getElementById('main-container');
    if (mainEl) {
      mainEl.addEventListener('scroll', function () {
        if (Engine) Engine.wake(240);
      }, { passive: true });
    }

    global.DTunesIOSLiquidGlass = {
      mountGlassSurface: mountGlassSurface,
      mountGlassGroup: mountGlassGroup,
      mountGlassLens: mountGlassLens,
      enhanceToggleSwitch: enhanceToggleSwitch,
      wake: function (ms) { if (Engine) Engine.wake(ms); },
      surfaces: {
        nav: nav,
        chrome: chrome,
        playerHeader: playerHeader,
        seekSlider: seekSlider
      }
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})(window);
