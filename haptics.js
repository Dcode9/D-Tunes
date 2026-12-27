/* D'Verse haptics - dependency-free.
   Android: Vibration API (navigator.vibrate).
   iOS 26.5+: Transparent <label> overlay tied to a native <input type="checkbox" switch>
              (keeps native switch appearance intact, preserves touch scrolling, and fires
              Taptic Engine even when host handlers call preventDefault()).
   iOS 17.4-26.4 fallback: offscreen <label for="dverse-hx"> click inside user gesture.
   Auto-wires taps; use data-haptic="none" to opt out, data-haptic="success|warn|error|win|select|tap" to pick a pattern.
   JS: window.haptic('success'). */
(function () {
  if (window.haptic) return;
  var ua = navigator.userAgent || '';
  var isIOS = /iP(hone|ad|od)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var canVibrate = typeof navigator.vibrate === 'function';
  var canSwitch = isIOS;
  var P = { tap: 10, select: 14, success: [12, 40, 12], warn: [28, 50, 28], error: [40, 40, 40, 40, 40], win: [14, 40, 14, 40, 30] };
  var muted = false, last = 0, root = null, label = null, input = null;
  try { muted = localStorage.getItem('dverse-haptics') === 'off'; } catch (e) {}
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function buildOffscreen() {
    if (root) return;
    root = document.createElement('div');
    root.setAttribute('aria-hidden', 'true');
    root.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
    input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.id = 'dverse-hx';
    input.tabIndex = -1;
    label = document.createElement('label');
    label.htmlFor = 'dverse-hx';
    label.tabIndex = -1;
    root.appendChild(input);
    root.appendChild(label);
    (document.body || document.documentElement).appendChild(root);
  }
  function pulseOffscreen() { buildOffscreen(); label.click(); }

  function fire(name) {
    if (muted || reduce) return false;
    var now = Date.now(); if (now - last < 30) return false; last = now;
    var p = P[name] || P.tap;
    if (canVibrate) { try { return navigator.vibrate(p); } catch (e) { return false; } }
    if (isIOS && canSwitch) {
      var beats = Array.isArray(p) ? p.filter(function (_, i) { return i % 2 === 0; }).length : 1;
      pulseOffscreen();
      for (var i = 1; i < beats; i++) setTimeout(pulseOffscreen, i * 90);
      return true;
    }
    return false;
  }
  fire.setMuted = function (m) {
    muted = !!m;
    try { localStorage.setItem('dverse-haptics', m ? 'off' : 'on'); } catch (e) {}
  };
  fire.isMuted = function () { return muted; };
  fire.supported = canVibrate || (isIOS && canSwitch);
  window.haptic = fire;

  var SEL = 'button,a[href],summary,[role=button],[role=tab],[role=switch],[role=menuitem],input[type=checkbox],input[type=radio],input[type=range],select,[data-haptic]';
  var OVERLAY_HOST_SEL = 'button,a[href],summary,[role=button],[role=tab],[role=switch],[role=menuitem],[data-haptic],[onclick]';

  function kind(el) {
    var d = el.getAttribute('data-haptic'); if (d) return d;
    if (el.matches('input[type=checkbox],input[type=radio],[role=switch],select,[role=tab]')) return 'select';
    return 'tap';
  }

  function isDisabled(el) {
    if (!el) return true;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return true;
    try { return el.matches(':disabled'); } catch (e) { return false; }
  }

  function injectStyle() {
    if (document.getElementById('dverse-haptic-style')) return;
    var st = document.createElement('style');
    st.id = 'dverse-haptic-style';
    st.textContent =
      '.dverse-haptic-host{position:relative !important;}' +
      '.dverse-haptic-cover{' +
        'position:absolute !important;' +
        'inset:0 !important;' +
        'width:100% !important;' +
        'height:100% !important;' +
        'margin:0 !important;' +
        'padding:0 !important;' +
        'opacity:0 !important;' +
        'z-index:2147483647 !important;' +
        'cursor:inherit !important;' +
        'touch-action:manipulation !important;' +
        '-webkit-tap-highlight-color:transparent !important;' +
      '}' +
      '.dverse-haptic-switch{' +
        'position:absolute !important;' +
        'width:1px !important;' +
        'height:1px !important;' +
        'margin:-1px !important;' +
        'padding:0 !important;' +
        'overflow:hidden !important;' +
        'clip-path:inset(50%) !important;' +
        'opacity:0 !important;' +
        'pointer-events:none !important;' +
      '}';
    (document.head || document.documentElement).appendChild(st);
  }

  function isInsideUiUi(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.closest === 'function') {
      return Boolean(el.closest('#ios-uiui-root, [data-uiui-canvas], #uiui-input-layer'));
    }
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.id === 'ios-uiui-root' || cur.id === 'uiui-input-layer') return true;
      if (cur.hasAttribute && cur.hasAttribute('data-uiui-canvas')) return true;
      cur = cur.parentElement || cur.parentNode;
    }
    return false;
  }

  function isEligibleHost(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el === document.body || el === document.documentElement) return false;
    if (el.namespaceURI && el.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false;
    if (isInsideUiUi(el)) return false;
    if (!el.matches || !el.matches(OVERLAY_HOST_SEL)) return false;
    if (el.matches('input,select,textarea,option,optgroup,label,canvas,svg,video,audio,iframe,form,body,html')) return false;
    if (el.getAttribute('data-haptic') === 'none') return false;
    if (el.hasAttribute('data-haptic-cover') || el.classList.contains('dverse-haptic-switch')) return false;
    if (el.querySelector(':scope > [data-haptic-cover]')) return false;
    // For generic [onclick] containers, skip if they wrap nested interactive controls.
    if (!el.matches('button,a[href],summary,[role=button],[role=tab],[role=switch],[role=menuitem],[data-haptic]')) {
      if (el.querySelector('button,a[href],input,select,textarea,[role=button]')) return false;
    }
    return true;
  }

  function stopEvent(e) { e.stopPropagation(); }

  function attachOverlay(el) {
    if (!isEligibleHost(el)) return;
    try {
      var pos = window.getComputedStyle(el).position;
      if (pos === 'static' || !pos) {
        el.classList.add('dverse-haptic-host');
      }
    } catch (e) {}

    var cover = document.createElement('label');
    cover.setAttribute('data-haptic-cover', '');
    cover.setAttribute('aria-hidden', 'true');
    cover.className = 'dverse-haptic-cover';

    var sw = document.createElement('input');
    sw.type = 'checkbox';
    sw.setAttribute('switch', '');
    sw.className = 'dverse-haptic-switch';
    sw.tabIndex = -1;

    sw.addEventListener('click', stopEvent);
    sw.addEventListener('change', stopEvent);

    cover.addEventListener('click', function (e) {
      if (e.target !== cover) return;
      e.stopPropagation();
      var disabled = isDisabled(el);
      if (disabled || muted || reduce || el.getAttribute('data-haptic') === 'none') {
        e.preventDefault();
      } else {
        last = Date.now();
      }
      if (!disabled) {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      }
    });

    cover.appendChild(sw);
    el.appendChild(cover);
  }

  function scanTree(rootNode) {
    if (!rootNode || rootNode.nodeType !== 1) return;
    if (isEligibleHost(rootNode)) attachOverlay(rootNode);
    var list = rootNode.querySelectorAll ? rootNode.querySelectorAll(OVERLAY_HOST_SEL) : [];
    for (var i = 0; i < list.length; i++) attachOverlay(list[i]);
  }

  if (isIOS) {
    injectStyle();
    var startObserver = function () {
      if (!document.body) return;
      scanTree(document.body);
      if (typeof MutationObserver === 'function') {
        var obs = new MutationObserver(function (mutations) {
          for (var i = 0; i < mutations.length; i++) {
            var added = mutations[i].addedNodes;
            for (var j = 0; j < added.length; j++) {
              if (added[j].nodeType === 1) scanTree(added[j]);
            }
          }
        });
        obs.observe(document.body, { childList: true, subtree: true });
      }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    } else {
      startObserver();
    }
  }

  // Click listener for Android (navigator.vibrate) and iOS <26.5 fallback.
  document.addEventListener('click', function (e) {
    if (!e.isTrusted) return;
    if (isInsideUiUi(e.target)) return;
    var el = e.target && e.target.closest && e.target.closest(SEL);
    if (!el || isDisabled(el)) return;
    var k = kind(el); if (k === 'none') return;
    if (isIOS && e.target && e.target.hasAttribute && e.target.hasAttribute('data-haptic-cover')) {
      last = Date.now();
      return;
    }
    fire(k);
  }, true);
})();
