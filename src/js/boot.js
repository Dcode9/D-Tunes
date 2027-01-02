/* D'Tunes synchronous head bootstrap: early native auth handoff + OS detection */
(function () {
  try {
    var search = window.location.search || '';
    var hash = window.location.hash ? window.location.hash.slice(1) : '';
    var sParams = new URLSearchParams(search);
    var hParams = new URLSearchParams(hash.startsWith('?') ? hash.slice(1) : hash);

    var isAndroid = /Android/i.test(navigator.userAgent || '');
    var isDesktopAuth = sParams.get('desktop_auth') === '1' || hParams.get('desktop_auth') === '1';

    var DESKTOP_NONCE_KEY = 'dverse_desktop_nonce';
    var DESKTOP_STATE_KEY = 'dverse_desktop_state';
    var urlNonce = sParams.get('nonce') || hParams.get('nonce') || '';
    var urlState = sParams.get('state') || hParams.get('state') || '';
    if (isDesktopAuth) {
      try {
        if (urlNonce) sessionStorage.setItem(DESKTOP_NONCE_KEY, urlNonce);
        if (urlState) sessionStorage.setItem(DESKTOP_STATE_KEY, urlState);
      } catch (_) {}
    }
    var storedNonce = '';
    var storedState = '';
    if (isDesktopAuth) {
      try {
        storedNonce = sessionStorage.getItem(DESKTOP_NONCE_KEY) || '';
        storedState = sessionStorage.getItem(DESKTOP_STATE_KEY) || '';
      } catch (_) {}
    }
    var desktopNonce = isDesktopAuth ? (urlNonce || storedNonce) : '';
    var desktopState = isDesktopAuth ? (urlState || storedState) : '';

    var dverseSession = sParams.get('dverse_session') || hParams.get('dverse_session');
    var code = sParams.get('code') || hParams.get('code');
    var accessToken = hParams.get('access_token') || sParams.get('access_token');
    var refreshToken = hParams.get('refresh_token') || sParams.get('refresh_token');

    if (dverseSession && (!accessToken || !refreshToken)) {
      try {
        var norm = String(dverseSession).replace(/-/g, '+').replace(/_/g, '/');
        var pad = norm.padEnd(norm.length + ((4 - (norm.length % 4)) % 4), '=');
        var binary = atob(pad);
        var bytes = Uint8Array.from(binary, function (c) { return c.charCodeAt(0); });
        var dec = JSON.parse(new TextDecoder().decode(bytes));
        if (dec && dec.access_token) {
          accessToken = dec.access_token;
          refreshToken = dec.refresh_token || refreshToken;
        }
      } catch (_) {}
    }

    var hasAuth = Boolean(code || (accessToken && refreshToken) || dverseSession);
    if (hasAuth && (isAndroid || isDesktopAuth)) {
      window.__STOP_DVERSE_WEB_APP__ = true;
      try {
        sessionStorage.removeItem('dverse_desktop_auth');
        sessionStorage.removeItem(DESKTOP_NONCE_KEY);
        sessionStorage.removeItem(DESKTOP_STATE_KEY);
      } catch (_) {}

      var all = new URLSearchParams();
      if (code) all.set('code', code);
      if (accessToken) all.set('access_token', accessToken);
      if (refreshToken) all.set('refresh_token', refreshToken);
      if (dverseSession) all.set('dverse_session', dverseSession);
      var exp = hParams.get('expires_in') || sParams.get('expires_in');
      if (exp) all.set('expires_in', exp);
      var tt = hParams.get('token_type') || sParams.get('token_type');
      if (tt) all.set('token_type', tt);
      if (desktopState) all.set('state', desktopState);

      var qs = all.toString();
      var dtunesUrl = 'dtunes://auth?' + qs;
      var intentUrl = 'intent://auth?' + qs + '#Intent;scheme=dtunes;package=com.dcode9.dtunes;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';
      var primaryUrl = isAndroid ? intentUrl : dtunesUrl;

      var handoffRejected = false;
      var rejectedMessage = "Your desktop sign-in attempt expired or was rejected. Return to D'Tunes and try signing in again.";

      function applyRejectedUI() {
        var screen = document.getElementById('dtunes-app-handoff-screen');
        if (!screen) return;
        var iconEl = screen.querySelector('.dtunes-handoff-icon');
        var titleEl = screen.querySelector('.dtunes-handoff-title');
        var descEl = screen.querySelector('.dtunes-handoff-desc');
        if (iconEl) iconEl.textContent = '!';
        if (titleEl) titleEl.textContent = "Sign-in didn't finish";
        if (descEl) descEl.textContent = rejectedMessage;
      }

      try {
        window.location.replace(primaryUrl);
      } catch (_) {
        try { window.location.href = dtunesUrl; } catch (__) {}
      }

      if (!isAndroid && desktopNonce && (code || (accessToken && refreshToken))) {
        try {
          var tokenPayload = code
            ? { code: code, nonce: desktopNonce }
            : { access_token: accessToken, refresh_token: refreshToken, nonce: desktopNonce };
          if (desktopState) tokenPayload.state = desktopState;
          fetch('http://127.0.0.1:49200/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(tokenPayload)
          }).then(function (res) {
            if (res && res.status === 403) {
              handoffRejected = true;
              applyRejectedUI();
            }
          }).catch(function () {});
        } catch (_) {}
      }

      document.documentElement.classList.add('dtunes-handoff-active');

      function mountHandoffUI() {
        if (document.getElementById('dtunes-app-handoff-screen')) return;
        var d = document.createElement('div');
        d.id = 'dtunes-app-handoff-screen';
        d.className = 'dtunes-handoff-screen';

        var card = document.createElement('div');
        card.className = 'dtunes-handoff-card';

        var icon = document.createElement('div');
        icon.className = 'dtunes-handoff-icon';
        icon.textContent = handoffRejected ? '!' : '✓';

        var heading = document.createElement('h1');
        heading.className = 'dtunes-handoff-title';
        heading.textContent = handoffRejected ? "Sign-in didn't finish" : 'Signed In Successfully';

        var desc = document.createElement('p');
        desc.className = 'dtunes-handoff-desc';
        desc.textContent = handoffRejected ? rejectedMessage : "Returning to your D'Tunes app…";

        var openBtn = document.createElement('a');
        openBtn.id = 'dtunes-early-open-btn';
        openBtn.className = 'dtunes-handoff-btn';
        openBtn.href = primaryUrl;
        openBtn.textContent = "Open D'Tunes App";

        var hint = document.createElement('div');
        hint.className = 'dtunes-handoff-hint';
        hint.textContent = "Tap anywhere on screen if the app doesn't open automatically.";

        card.appendChild(icon);
        card.appendChild(heading);
        card.appendChild(desc);
        card.appendChild(openBtn);
        card.appendChild(hint);
        d.appendChild(card);
        document.body.appendChild(d);

        if (!handoffRejected) {
          try { openBtn.click(); } catch (_) {}
        }

        function trigger() {
          if (handoffRejected) return;
          try { window.location.replace(primaryUrl); } catch (_) {
            try { window.location.href = dtunesUrl; } catch (__) {}
          }
        }
        d.addEventListener('click', trigger);
        d.addEventListener('touchend', trigger);
        setTimeout(trigger, 300);
        setTimeout(trigger, 800);
        setTimeout(trigger, 1600);
      }

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', mountHandoffUI);
      } else {
        mountHandoffUI();
      }
    }
  } catch (e) {
    console.error('[DTunes Early Handoff Intercept Error]', e);
  }
})();

(function () {
  try {
    var ua = navigator.userAgent || '';
    var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var isAndroid = /Android/i.test(ua);
    var preview = /[?&#]ios-glass/.test((location.search || '') + (location.hash || ''));
    if (isIOS || preview) document.documentElement.setAttribute('data-os', 'ios');
    else if (isAndroid) document.documentElement.setAttribute('data-os', 'android');
  } catch (_) {}
})();

(function () {
  try {
    var STORAGE_KEY = 'dtunesReducedMotion';
    var mql = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    var apply = function () {
      var pref = 'system';
      try {
        var raw = localStorage.getItem(STORAGE_KEY);
        if (raw === 'reduce' || raw === 'no-preference' || raw === 'system') pref = raw;
      } catch (_) {}
      var osReduce = !!(mql && mql.matches);
      if (pref === 'reduce' || (pref === 'system' && osReduce)) {
        document.documentElement.setAttribute('data-reduced-motion', 'true');
      } else if (pref === 'no-preference') {
        document.documentElement.setAttribute('data-reduced-motion', 'false');
      } else {
        document.documentElement.removeAttribute('data-reduced-motion');
      }
    };
    apply();
    if (mql) {
      var onChange = function () {
        apply();
        if (typeof window.ui !== 'undefined' && typeof window.ui.syncReducedMotionToggles === 'function') {
          window.ui.syncReducedMotionToggles();
        }
        if (typeof window.updateMarquees === 'function') {
          window.updateMarquees(document);
        }
      };
      if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onChange);
      else if (typeof mql.addListener === 'function') mql.addListener(onChange);
    }
  } catch (_) {}
})();
