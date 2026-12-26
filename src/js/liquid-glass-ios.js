/* ==========================================================================
 * D'Tunes iOS 26 Liquid Glass Component Layer
 * Combines:
 *   1. React Bits GlassSurface / GlassGroup / GlassLens WebGL2 optical engine
 *      (https://reactbits.dev/components/glass-surface)
 *   2. ktiays/UiUi Liquid Glass control architecture & spring physics
 *      (https://github.com/ktiays/UiUi — TabBar, LiquidLensView, NavigationBar,
 *      BarButtonItem, GlassGroupView, GlassEffect, SegmentedControl,
 *      SheetPresentationController, HomeGrabber, Slider, ProgressView, Switch,
 *      Stepper, Button, AlertController, ContextMenu, CollectionViewListCell,
 *      PageControl, ScrollEdgeEffectView)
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
  var rtQuery = null;
  try {
    rtQuery = window.matchMedia && window.matchMedia('(prefers-reduced-transparency: reduce)');
    reducedTransparency = Boolean(rtQuery && rtQuery.matches);
  } catch (_) {}

  var Engine = global.LiquidGlassEngine;

  /* ---- Haptics bridge (compatible with callable window.haptic() & window.haptics.pulse()) ---- */
  function fireHaptic(kind) {
    try {
      var map = {
        selection: 'select',
        light: 'tap',
        medium: 'select',
        heavy: 'success',
        soft: 'tap',
        success: 'success',
        warning: 'warn',
        error: 'error'
      };
      var mapped = map[kind] || 'tap';
      if (typeof global.haptic === 'function') {
        global.haptic(mapped);
      } else if (global.haptic && typeof global.haptic[kind] === 'function') {
        global.haptic[kind]();
      } else if (global.haptics && typeof global.haptics.pulse === 'function') {
        global.haptics.pulse(kind === 'selection' ? 'soft' : kind);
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
    var stageObj = null;
    if (!group) {
      stageObj = makeStage(host);
    }

    var pieceSettings = {
      borderRadius: opts.borderRadius != null ? opts.borderRadius : 28,
      tint: opts.tint != null ? opts.tint : 'auto',
      tintOpacity: opts.tintOpacity != null ? opts.tintOpacity : 0.60,
      elasticity: opts.elasticity != null ? opts.elasticity : 0.9,
      interactive: opts.interactive !== false,
      bare: Boolean(opts.bare),
      adaptive: Boolean(opts.adaptive) && !opts.bare
    };

    var look = {
      refraction: opts.refraction != null ? opts.refraction : 1.0,
      depth: opts.depth != null ? opts.depth : 20,
      zoom: opts.zoom != null ? opts.zoom : 1,
      dispersion: opts.dispersion != null ? opts.dispersion : 0.15,
      frost: opts.frost != null ? opts.frost : 8.5,
      saturation: opts.saturation != null ? opts.saturation : 1.15,
      brightness: opts.brightness != null ? opts.brightness : 1.06,
      shine: opts.shine != null ? opts.shine : 1.18,
      lightAngle: opts.lightAngle != null ? opts.lightAngle : -25,
      shadow: opts.shadow != null ? opts.shadow : 0.55,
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
      refraction: opts.refraction != null ? opts.refraction : 0.95,
      depth: opts.depth != null ? opts.depth : 18,
      zoom: opts.zoom != null ? opts.zoom : 1,
      dispersion: opts.dispersion != null ? opts.dispersion : 0.12,
      frost: opts.frost != null ? opts.frost : 8.0,
      saturation: opts.saturation != null ? opts.saturation : 1.15,
      brightness: opts.brightness != null ? opts.brightness : 1.06,
      shine: opts.shine != null ? opts.shine : 1.18,
      lightAngle: opts.lightAngle != null ? opts.lightAngle : -25,
      shadow: opts.shadow != null ? opts.shadow : 0.50,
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
   *    UiUi Phone TabBar (62px height, r=31, 4px inset) + GlassLens('tabs')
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
      borderRadius: 31,
      refraction: 1.0,
      depth: 20,
      frost: 8.5,
      dispersion: 0.15,
      saturation: 1.15,
      brightness: 1.06,
      shine: 1.18,
      shadow: 0.55,
      tint: 'auto',
      tintOpacity: 0.60,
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
      inset: 4,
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

    var syncNav = function () {
      if (lensHandle) lensHandle.setValue(getActiveIndex());
    };
    var navObserver = new MutationObserver(syncNav);
    navObserver.observe(nav, { attributes: true, attributeFilter: ['style', 'class'], subtree: true });

    return { surface: surface, lens: lensHandle, sync: syncNav };
  }

  /* ========================================================================
   * 2. Floating Liquid Glass Header, Mini-Player (#info-island), Queue Pill,
   *    ScrollEdgeEffectView & Unified Circular Sub-View Back Buttons
   * ======================================================================== */
  function initHeaderAndMiniPlayer() {
    var header = document.querySelector('header.glass-panel');
    var headerSurface = null;
    if (header) {
      headerSurface = mountGlassSurface(header, {
        contentClass: 'ios-lg-header-content',
        borderRadius: 25,
        refraction: 0.95,
        depth: 18,
        frost: 8.5,
        dispersion: 0.12,
        saturation: 1.15,
        brightness: 1.06,
        shine: 1.15,
        shadow: 0.55,
        tint: 'auto',
        tintOpacity: 0.60,
        elasticity: 0.5,
        interactive: false
      });
    }

    var island = document.getElementById('info-island');
    var islandSurface = null;
    if (island) {
      islandSurface = mountGlassSurface(island, {
        contentClass: 'ios-lg-island-content',
        borderRadius: 999,
        refraction: 1.1,
        depth: 22,
        frost: 8.5,
        dispersion: 0.18,
        saturation: 1.2,
        brightness: 1.08,
        shine: 1.25,
        shadow: 0.55,
        tint: 'auto',
        tintOpacity: 0.58,
        elasticity: 0.85,
        interactive: true,
        shouldIgnoreEvent: function (ev) {
          if (document.body.classList.contains('mobile-player-open')) return true;
          if (island.closest('.swiping')) return true;
          return Boolean(ev.target && ev.target.closest('button'));
        }
      });
    }

    var queuePill = document.getElementById('queue-preview-pill');
    var queuePillSurface = null;
    if (queuePill) {
      queuePillSurface = mountGlassSurface(queuePill, {
        contentClass: 'ios-lg-queue-pill-content',
        borderRadius: 999,
        refraction: 1.0,
        depth: 18,
        frost: 8.5,
        dispersion: 0.14,
        saturation: 1.18,
        brightness: 1.06,
        shine: 1.2,
        shadow: 0.45,
        tint: 'auto',
        tintOpacity: 0.58,
        elasticity: 0.7,
        interactive: true
      });
    }

    return {
      headerSurface: headerSurface,
      islandSurface: islandSurface,
      queuePillSurface: queuePillSurface
    };
  }

  /* ---- UiUi ScrollEdgeEffectView (top soft gradient blur when scrolled) ---- */
  function initScrollEdgeEffect() {
    if (document.getElementById('ios-scroll-edge-top')) return;
    var edge = document.createElement('div');
    edge.id = 'ios-scroll-edge-top';
    edge.className = 'ios-lg-scroll-edge-top';
    edge.setAttribute('aria-hidden', 'true');
    edge.setAttribute('data-haptic', 'none');
    document.body.appendChild(edge);

    var mainEl = document.getElementById('main-container');
    if (mainEl) {
      var updateEdge = function () {
        docEl.classList.toggle('ios-scrolled', mainEl.scrollTop > 12);
      };
      mainEl.addEventListener('scroll', updateEdge, { passive: true });
      updateEdge();
    }
  }

  /* ---- Unified 44x44 Circular Liquid Glass Back Buttons (Playlist, Album, Artist) ---- */
  function initSubViewBackButtons() {
    var chevronSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';

    var existingBackBtns = document.querySelectorAll(
      '#view-playlist button[aria-label="Back to Library"], #view-album button[aria-label="Go back"]'
    );
    for (var i = 0; i < existingBackBtns.length; i++) {
      var btn = existingBackBtns[i];
      btn.classList.add('ios-lg-back-btn');
      if (!btn.dataset.iosBackChevron) {
        btn.dataset.iosBackChevron = '1';
        btn.innerHTML = chevronSvg;
      }
    }

    // Artist view lacked a mobile back button — inject one matching UiUi BarButtonItem
    var artistView = document.getElementById('view-artist');
    if (artistView && !artistView.querySelector('.ios-lg-artist-back-btn')) {
      var backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'ios-lg-back-btn ios-lg-artist-back-btn';
      backBtn.setAttribute('aria-label', 'Go back');
      backBtn.innerHTML = chevronSvg;
      backBtn.addEventListener('click', function () {
        fireHaptic('light');
        if (global.ui && typeof global.ui.goBack === 'function') {
          global.ui.goBack();
        } else if (global.ui && typeof global.ui.switchView === 'function') {
          global.ui.switchView('home');
        }
      });
      artistView.insertBefore(backBtn, artistView.firstChild);
    }
  }

  /* ========================================================================
   * 3. Expanded Player SheetGrabber + Top Chrome GlassGroup
   *    UiUi SheetPresentationController grabber (36x5px) +
   *    GlassGroupView (merge: 12) + SegmentedControl + LiquidLens
   * ======================================================================== */
  function initExpandedPlayerHeader() {
    var footer = document.getElementById('player-footer');
    if (footer && !footer.querySelector('.ios-lg-sheet-grabber')) {
      var grabber = document.createElement('button');
      grabber.type = 'button';
      grabber.className = 'ios-lg-sheet-grabber';
      grabber.setAttribute('aria-label', 'Collapse player');
      grabber.innerHTML = '<span class="ios-lg-sheet-grabber-pill" aria-hidden="true"></span>';
      grabber.addEventListener('click', function () {
        fireHaptic('light');
        if (global.ui && typeof global.ui.toggleMobilePlayer === 'function') {
          global.ui.toggleMobilePlayer(false);
        }
      });
      footer.insertBefore(grabber, footer.firstChild);
    }

    var header = document.querySelector('.mobile-player-header');
    if (!header) return null;

    var group = mountGlassGroup(header, {
      merge: 12,
      refraction: 0.95,
      depth: 18,
      frost: 8.0,
      dispersion: 0.12,
      saturation: 1.15,
      brightness: 1.06,
      shine: 1.18,
      shadow: 0.50
    });
    if (!group) return null;

    var collapseBtn = header.querySelector('.mobile-collapse-btn');
    var tabsEl = header.querySelector('.mobile-player-tabs');
    var eqBtn = header.querySelector('button[aria-label*="Equalizer"]');

    if (collapseBtn) {
      group.addPiece(collapseBtn, {
        contentClass: 'ios-lg-circle-btn-content',
        borderRadius: 999,
        tint: 'auto',
        tintOpacity: 0.56,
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
        tint: 'auto',
        tintOpacity: 0.58,
        elasticity: 0.85,
        interactive: true
      });

      var getVisibleTabs = function () {
        var all = Array.prototype.slice.call(segSurface.content.querySelectorAll('button[role="tab"]'));
        var visible = [];
        for (var i = 0; i < all.length; i++) {
          var isHidden = all[i].classList.contains('lyrics-unavailable') || all[i].classList.contains('hidden');
          all[i].inert = isHidden;
          if (isHidden) all[i].setAttribute('data-glass-stage', '');
          else all[i].removeAttribute('data-glass-stage');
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
        inset: 2,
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
        tint: 'auto',
        tintOpacity: 0.56,
        elasticity: 1,
        interactive: true
      });
    }

    return { group: group, segSurface: segSurface, segLens: segLens };
  }

  /* ========================================================================
   * 4. Sliders (Seekbar Lens 37x24, Playlist Editor Sliders, EQ Sliders)
   *    UiUi SliderGlassVisualElement (37x24 -> 57.35x37.2 on press)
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
      frost: 2,
      dispersion: 0.2,
      saturation: 1.12,
      brightness: 1.05,
      shine: 1.32,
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
      width: 37,
      height: 24,
      inset: 0,
      tint: 'rgba(255, 255, 255, 0.96)',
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
      container.classList.remove('is-pressed');
      if (!input.disabled) {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };
    window.addEventListener('pointerup', endScrub);
    window.addEventListener('pointercancel', endScrub);

    var lastSynced = -1;
    var syncSlider = function () {
      if (document.hidden || isScrubbing || !document.body.classList.contains('mobile-player-open')) return;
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

    var syncInterval = setInterval(syncSlider, 250);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) syncSlider();
    });

    return {
      surface: surface,
      lens: lensHandle,
      sync: syncSlider,
      stop: function () { clearInterval(syncInterval); }
    };
  }

  /* ---- Auxiliary Sliders (Playlist Editor + Equalizer Vertical Bands) ---- */
  function initAuxiliarySliders() {
    var rangeIds = ['pl-corner-radius', 'pl-star-sides'];
    for (var i = 0; i < rangeIds.length; i++) {
      var el = document.getElementById(rangeIds[i]);
      if (!el || el.dataset.iosRangeEnhanced === '1') continue;
      el.dataset.iosRangeEnhanced = '1';
      el.classList.add('ios-lg-range');
      (function (rangeEl) {
        var updatePct = function () {
          var min = parseFloat(rangeEl.min || '0');
          var max = parseFloat(rangeEl.max || '100');
          var val = parseFloat(rangeEl.value || '0');
          var pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
          rangeEl.style.setProperty('--slider-pct', Math.max(0, Math.min(100, pct)).toFixed(2) + '%');
        };
        rangeEl.addEventListener('input', updatePct);
        rangeEl.addEventListener('change', updatePct);
        updatePct();
      })(el);
    }

    // Equalizer vertical sliders: add .is-pressed feedback for lifted glass thumb
    var eqContainers = document.querySelectorAll('.eq-slider-container');
    for (var j = 0; j < eqContainers.length; j++) {
      var eqBox = eqContainers[j];
      if (eqBox.dataset.iosEqBound === '1') continue;
      eqBox.dataset.iosEqBound = '1';
      (function (box) {
        var onDown = function () {
          box.classList.add('is-pressed');
          fireHaptic('light');
        };
        var onUp = function () {
          box.classList.remove('is-pressed');
        };
        box.addEventListener('pointerdown', onDown, { passive: true });
        window.addEventListener('pointerup', onUp, { passive: true });
        window.addEventListener('pointercancel', onUp, { passive: true });
      })(eqBox);
    }
  }

  /* ========================================================================
   * 5. Liquid Glass Switches (UiUi Switch: 63x28px track, 37x24px lens)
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
      frost: 5,
      dispersion: 0.16,
      saturation: 1.2,
      brightness: 1.06,
      shine: 1.28,
      shadow: 0.4,
      tint: checkbox.checked ? 'rgba(52, 199, 89, 1)' : 'rgba(120, 120, 128, 1)',
      tintOpacity: checkbox.checked ? 0.65 : 0.38,
      elasticity: 0.8,
      interactive: true
    });
    if (!surface) return;

    var lensHandle = surface.addLens({
      control: 'switch',
      value: checkbox.checked ? 1 : 0,
      width: 37,
      height: 24,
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
          tintOpacity: next ? 0.65 : 0.38
        });
      }
    });

    checkbox.addEventListener('change', function () {
      var on = checkbox.checked;
      if (lensHandle) lensHandle.setValue(on ? 1 : 0);
      surface.setSettings({
        tint: on ? 'rgba(52, 199, 89, 1)' : 'rgba(120, 120, 128, 1)',
        tintOpacity: on ? 0.65 : 0.38
      });
    });
  }

  /* ========================================================================
   * 6. UiUi Stepper (94x32px capsule, 3-tier autorepeat) in Sleep Timer Modal
   * ======================================================================== */
  function initSleepTimerStepper() {
    var input = document.getElementById('custom-timer-input');
    if (!input || input.dataset.iosStepperMounted === '1') return;
    var parent = input.parentElement;
    if (!parent) return;

    input.dataset.iosStepperMounted = '1';

    var stepper = document.createElement('div');
    stepper.className = 'ios-lg-stepper';
    stepper.setAttribute('role', 'group');
    stepper.setAttribute('aria-label', 'Adjust sleep timer minutes');

    var decBtn = document.createElement('button');
    decBtn.type = 'button';
    decBtn.className = 'ios-lg-stepper-btn';
    decBtn.setAttribute('aria-label', 'Decrease minutes');
    decBtn.textContent = '\u2212';

    var divider = document.createElement('span');
    divider.className = 'ios-lg-stepper-divider';
    divider.setAttribute('aria-hidden', 'true');

    var incBtn = document.createElement('button');
    incBtn.type = 'button';
    incBtn.className = 'ios-lg-stepper-btn';
    incBtn.setAttribute('aria-label', 'Increase minutes');
    incBtn.textContent = '+';

    stepper.appendChild(decBtn);
    stepper.appendChild(divider);
    stepper.appendChild(incBtn);

    // Insert right after the custom timer input
    parent.insertBefore(stepper, input.nextSibling);

    var minVal = parseInt(input.min || '1', 10) || 1;
    var maxVal = parseInt(input.max || '1440', 10) || 1440;
    var step = 5;

    var adjust = function (delta) {
      var cur = parseInt(input.value || '15', 10);
      if (!Number.isFinite(cur)) cur = 15;
      var next = Math.max(minVal, Math.min(maxVal, cur + delta));
      if (next !== cur || !input.value) {
        input.value = String(next);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        fireHaptic('selection');
      }
      decBtn.disabled = next <= minVal;
      incBtn.disabled = next >= maxVal;
    };

    // UiUi Stepper 3-tier autorepeat (500ms initial -> 100ms -> 50ms)
    var bindRepeat = function (btn, delta) {
      var timer = null;
      var count = 0;
      var clear = function () {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        count = 0;
        btn.classList.remove('is-pressed');
      };
      var tick = function () {
        adjust(delta);
        count++;
        var delay = count < 4 ? 100 : 50;
        timer = setTimeout(tick, delay);
      };
      btn.addEventListener('pointerdown', function (e) {
        if (e.button && e.button !== 0) return;
        e.preventDefault();
        btn.classList.add('is-pressed');
        adjust(delta);
        count = 0;
        timer = setTimeout(tick, 500);
      });
      btn.addEventListener('pointerup', clear);
      btn.addEventListener('pointerleave', clear);
      btn.addEventListener('pointercancel', clear);
    };

    bindRepeat(decBtn, -step);
    bindRepeat(incBtn, step);
  }

  /* ========================================================================
   * 7. UiUi AlertController & PageControl Helpers
   * ======================================================================== */
  function showAlert(opts) {
    opts = opts || {};
    var existing = document.getElementById('ios-lg-alert-modal');
    if (existing) existing.remove();

    return new Promise(function (resolve) {
      var backdrop = document.createElement('div');
      backdrop.id = 'ios-lg-alert-modal';
      backdrop.className = 'ios-lg-alert-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');

      var card = document.createElement('div');
      card.className = 'ios-lg-alert-card';

      if (opts.title) {
        var h = document.createElement('h3');
        h.className = 'ios-lg-alert-title';
        h.textContent = String(opts.title);
        card.appendChild(h);
      }
      if (opts.message) {
        var p = document.createElement('p');
        p.className = 'ios-lg-alert-message';
        p.textContent = String(opts.message);
        card.appendChild(p);
      }

      var actionsWrap = document.createElement('div');
      actionsWrap.className = 'ios-lg-alert-actions';
      var actions = Array.isArray(opts.actions) && opts.actions.length
        ? opts.actions
        : [{ label: 'OK', style: 'primary', value: true }];

      var closeWith = function (val) {
        backdrop.classList.add('is-closing');
        setTimeout(function () {
          backdrop.remove();
          resolve(val);
        }, 180);
      };

      for (var i = 0; i < actions.length; i++) {
        (function (act) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'ios-lg-alert-btn ios-lg-alert-btn--' + (act.style || 'secondary');
          b.textContent = String(act.label || 'OK');
          b.addEventListener('click', function () {
            fireHaptic(act.style === 'destructive' ? 'warning' : 'light');
            closeWith(act.value !== undefined ? act.value : act.label);
          });
          actionsWrap.appendChild(b);
        })(actions[i]);
      }

      card.appendChild(actionsWrap);
      backdrop.appendChild(card);
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop && opts.dismissible !== false) {
          closeWith(null);
        }
      });

      document.body.appendChild(backdrop);
    });
  }

  function createPageControl(count, activeIndex, onChange) {
    var total = Math.max(1, Number(count) || 1);
    var current = Math.max(0, Math.min(total - 1, Number(activeIndex) || 0));
    var wrap = document.createElement('div');
    wrap.className = 'ios-lg-page-control';
    wrap.setAttribute('role', 'tablist');

    var dots = [];
    for (var i = 0; i < total; i++) {
      (function (idx) {
        var dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'ios-lg-page-dot' + (idx === current ? ' is-active' : '');
        dot.setAttribute('aria-label', 'Page ' + (idx + 1));
        dot.addEventListener('click', function () {
          if (idx === current) return;
          dots[current].classList.remove('is-active');
          current = idx;
          dots[current].classList.add('is-active');
          fireHaptic('selection');
          if (typeof onChange === 'function') onChange(idx);
        });
        dots.push(dot);
        wrap.appendChild(dot);
      })(i);
    }

    return {
      el: wrap,
      setIndex: function (idx) {
        var next = Math.max(0, Math.min(total - 1, Number(idx) || 0));
        if (next === current) return;
        dots[current].classList.remove('is-active');
        current = next;
        dots[current].classList.add('is-active');
      }
    };
  }

  /* ========================================================================
   * 8. Boot & Lifecycle Coordination
   * ======================================================================== */
  function boot() {
    docEl.classList.add('ios-liquid-glass-ready');
    initScrollEdgeEffect();
    initSubViewBackButtons();
    initAuxiliarySliders();
    initSleepTimerStepper();

    if (reducedTransparency || !Engine) {
      docEl.classList.add('ios-liquid-glass-fallback');
      return;
    }

    var nav = initMobileTabBar();
    var chrome = initHeaderAndMiniPlayer();
    var playerHeader = initExpandedPlayerHeader();
    var seekSlider = initSeekbarLiquidSlider();

    // Enhance known iOS toggle switches
    var vibeSwitch = document.getElementById('vibe-infuse-taste');
    if (vibeSwitch) enhanceToggleSwitch(vibeSwitch);

    // Watch body state transitions (expanded player, search, keyboard, context menu)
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

    // React to dynamic reduced-transparency preference changes
    if (rtQuery && typeof rtQuery.addEventListener === 'function') {
      rtQuery.addEventListener('change', function (e) {
        docEl.classList.toggle('ios-liquid-glass-fallback', Boolean(e.matches));
      });
    }

    global.DTunesIOSLiquidGlass = {
      mountGlassSurface: mountGlassSurface,
      mountGlassGroup: mountGlassGroup,
      mountGlassLens: mountGlassLens,
      enhanceToggleSwitch: enhanceToggleSwitch,
      showAlert: showAlert,
      createPageControl: createPageControl,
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
