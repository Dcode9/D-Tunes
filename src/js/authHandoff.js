(function (root) {
  'use strict';

  var ANDROID_PACKAGE = 'com.dcode9.dtunes';
  var LOOPBACK_TOKEN_URL = 'http://127.0.0.1:49200/token';
  var EARLY_SCREEN_ID = 'dtunes-app-handoff-screen';
  var FALLBACK_OVERLAY_ID = 'dtunes-desktop-handoff-overlay';

  function isAndroidUserAgent(ua) {
    var userAgent = typeof ua === 'string'
      ? ua
      : (typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : '');
    return /Android/i.test(userAgent);
  }

  function base64UrlDecode(value) {
    try {
      var normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
      var padded = normalized + '==='.slice((normalized.length + 3) % 4);
      var binary = atob(padded);
      if (typeof TextDecoder === 'function' && typeof Uint8Array === 'function') {
        var bytes = Uint8Array.from(binary, function (c) { return c.charCodeAt(0); });
        return JSON.parse(new TextDecoder().decode(bytes));
      }
      return JSON.parse(decodeURIComponent(escape(binary)));
    } catch (_) {
      return null;
    }
  }

  function base64UrlEncode(value) {
    try {
      var str = typeof value === 'string' ? value : JSON.stringify(value);
      if (typeof TextEncoder === 'function') {
        var bytes = new TextEncoder().encode(str);
        var binary = '';
        for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      }
      return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } catch (_) {
      return '';
    }
  }

  function parseAuthParams(locationLike) {
    var loc = locationLike || (typeof window !== 'undefined' ? window.location : null);
    var search = loc && loc.search ? String(loc.search) : '';
    var rawHash = loc && loc.hash ? String(loc.hash).replace(/^#\/?/, '') : '';
    var searchParams = new URLSearchParams(search);
    var hashParams = new URLSearchParams(rawHash.charAt(0) === '?' ? rawHash.slice(1) : rawHash);

    var isDesktopAuth = searchParams.get('desktop_auth') === '1' || hashParams.get('desktop_auth') === '1';
    var desktopNonce = searchParams.get('nonce') || hashParams.get('nonce') || '';
    var state = searchParams.get('state') || hashParams.get('state') || null;
    var isSwitchAccount = searchParams.get('switch_account') === '1' || hashParams.get('switch_account') === '1';

    var dverseSession = searchParams.get('dverse_session') || hashParams.get('dverse_session') || null;
    var code = searchParams.get('code') || hashParams.get('code') || null;
    var accessToken = hashParams.get('access_token') || searchParams.get('access_token') || null;
    var refreshToken = hashParams.get('refresh_token') || searchParams.get('refresh_token') || null;
    var expiresIn = hashParams.get('expires_in') || searchParams.get('expires_in') || null;
    var tokenType = hashParams.get('token_type') || searchParams.get('token_type') || null;
    var decodedSession = dverseSession ? base64UrlDecode(dverseSession) : null;

    if (decodedSession) {
      if (!accessToken && decodedSession.access_token) accessToken = decodedSession.access_token;
      if (!refreshToken && decodedSession.refresh_token) refreshToken = decodedSession.refresh_token;
      if (!expiresIn && decodedSession.expires_in) expiresIn = String(decodedSession.expires_in);
      if (!tokenType && decodedSession.token_type) tokenType = decodedSession.token_type;
    }

    var hasAuth = Boolean(code || (accessToken && refreshToken) || dverseSession);

    return {
      searchParams: searchParams,
      hashParams: hashParams,
      isDesktopAuth: isDesktopAuth,
      desktopNonce: desktopNonce,
      nonce: desktopNonce,
      state: state,
      isSwitchAccount: isSwitchAccount,
      dverseSession: dverseSession,
      decodedSession: decodedSession,
      code: code,
      accessToken: accessToken,
      refreshToken: refreshToken,
      expiresIn: expiresIn,
      tokenType: tokenType,
      hasAuth: hasAuth
    };
  }

  function buildDeepLinks(params, options) {
    var opts = options || {};
    var p = params || {};
    var all = new URLSearchParams();

    var code = p.code || null;
    var accessToken = p.accessToken || p.access_token || null;
    var refreshToken = p.refreshToken || p.refresh_token || null;
    var dverseSession = p.dverseSession || p.dverse_session || null;
    var expiresIn = p.expiresIn != null ? p.expiresIn : p.expires_in;
    var tokenType = p.tokenType || p.token_type || null;
    var state = p.state || opts.state || null;

    if (!dverseSession && opts.includeEncodedSession && accessToken && refreshToken) {
      dverseSession = base64UrlEncode(p);
    }

    if (dverseSession) all.set('dverse_session', dverseSession);
    if (code) all.set('code', code);
    if (accessToken) all.set('access_token', accessToken);
    if (refreshToken) all.set('refresh_token', refreshToken);
    if (expiresIn != null && expiresIn !== '') all.set('expires_in', String(expiresIn));
    if (tokenType) all.set('token_type', String(tokenType));
    if (state) all.set('state', String(state));

    var qs = all.toString();
    var schemeSeparator = opts.schemeSeparator === '#' ? '#' : '?';
    var pkg = opts.androidPackage || ANDROID_PACKAGE;
    var isAndroid = typeof opts.isAndroid === 'boolean' ? opts.isAndroid : isAndroidUserAgent();

    var stateQuery = (schemeSeparator === '#' && state)
      ? ('?state=' + encodeURIComponent(String(state)))
      : '';
    var dtunesUrl = 'dtunes://auth' + stateQuery + schemeSeparator + qs;
    // Keep query (?) on intent:// for Android Intent.parseUri compatibility (Intent.parseUri
    // strips fragments after #Intent), while supporting ? or # on dtunes:// custom scheme.
    var intentUrl = 'intent://auth?' + qs
      + '#Intent;scheme=dtunes;package=' + pkg
      + ';action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';

    return {
      queryString: qs,
      dtunesUrl: dtunesUrl,
      intentUrl: intentUrl,
      primaryUrl: isAndroid ? intentUrl : dtunesUrl
    };
  }

  function postTokensToLoopback(payload, nonce, state) {
    if (!payload || typeof fetch !== 'function') return false;
    var desktopNonce = (typeof nonce === 'string' && nonce)
      ? nonce
      : (payload.nonce || payload.desktopNonce || '');
    if (!desktopNonce) return false;
    var handoffState = (typeof state === 'string' && state)
      ? state
      : (payload.state || '');
    var code = payload.code || null;
    var accessToken = payload.accessToken || payload.access_token || null;
    var refreshToken = payload.refreshToken || payload.refresh_token || null;
    var expiresIn = payload.expiresIn != null ? payload.expiresIn : payload.expires_in;
    var tokenType = payload.tokenType || payload.token_type || null;

    if (!code && !(accessToken && refreshToken)) return false;

    var body = code
      ? { code: code, nonce: desktopNonce }
      : {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: expiresIn,
          token_type: tokenType,
          nonce: desktopNonce
        };
    if (handoffState) {
      body.state = handoffState;
    }

    try {
      var res = fetch(LOOPBACK_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (res && typeof res.catch === 'function') {
        res.catch(function () {});
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function triggerAppLaunch(primaryUrl, fallbackUrl) {
    if (typeof window === 'undefined' || !window.location || !primaryUrl) return;
    try {
      if (typeof window.location.replace === 'function') {
        window.location.replace(primaryUrl);
      } else {
        window.location.href = primaryUrl;
      }
    } catch (_) {
      try {
        window.location.href = fallbackUrl || primaryUrl;
      } catch (__) {}
    }
  }

  function removeElement(el) {
    if (!el) return;
    if (typeof el.remove === 'function') {
      el.remove();
    } else if (el.parentElement && typeof el.parentElement.removeChild === 'function') {
      el.parentElement.removeChild(el);
    }
  }

  function renderHandoffOverlay(primaryUrl, options) {
    if (typeof document === 'undefined') return;
    var opts = options || {};
    var hideWebApp = Boolean(opts.hideWebApp);
    var dismissible = Boolean(opts.dismissible);
    var fallbackUrl = opts.fallbackUrl || primaryUrl;
    var overlayId = hideWebApp ? EARLY_SCREEN_ID : FALLBACK_OVERLAY_ID;

    if (hideWebApp && document.head && !document.getElementById('dtunes-handoff-hide-style')) {
      var style = document.createElement('style');
      style.id = 'dtunes-handoff-hide-style';
      style.textContent = 'body > *:not(#' + EARLY_SCREEN_ID + ') { display: none !important; } html, body { background: #09090b !important; margin: 0; padding: 0; min-height: 100vh; overflow: hidden; }';
      document.head.appendChild(style);
    }

    function mount() {
      if (!document.body) return;
      if (hideWebApp && document.getElementById(EARLY_SCREEN_ID)) return;
      if (!hideWebApp && document.getElementById(EARLY_SCREEN_ID)) return;

      var existing = document.getElementById(overlayId);
      if (existing) removeElement(existing);

      var overlay = document.createElement('div');
      overlay.id = overlayId;
      overlay.style.cssText = hideWebApp
        ? 'position:fixed;inset:0;z-index:99999999;background:#09090b;display:flex;align-items:center;justify-content:center;padding:1.5rem;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#f4f4f5;cursor:pointer;'
        : 'position:fixed;inset:0;z-index:9999999;background:rgba(9,9,11,0.94);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);display:flex;align-items:center;justify-content:center;padding:1.5rem;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#f4f4f5;cursor:pointer;';

      var btnId = hideWebApp ? 'dtunes-early-open-btn' : 'dtunes-open-app-btn';
      var dismissHtml = dismissible
        ? '<button id="dtunes-dismiss-handoff-btn" style="background:transparent;color:var(--faint, #8b919d);border:none;font-size:0.85rem;cursor:pointer;padding:0.5rem;">Continue in Web Player</button>'
        : '<div style="margin-top:1.25rem;font-size:0.78rem;color:#8b919d;">Tap anywhere on screen if the app doesn\'t open automatically.</div>';

      overlay.innerHTML = '<div style="background:rgba(24,24,30,0.96);border:1px solid rgba(255,255,255,0.14);border-radius:1.75rem;padding:2.5rem 2rem;max-width:420px;width:100%;text-align:center;box-shadow:0 25px 50px -12px rgba(0,0,0,0.85);cursor:default;">'
        + '<div style="width:64px;height:64px;border-radius:50%;background:rgba(34,211,238,0.15);color:#22d3ee;display:inline-flex;align-items:center;justify-content:center;font-size:30px;margin-bottom:1.5rem;border:1px solid rgba(34,211,238,0.35);">✓</div>'
        + '<h1 style="font-size:1.35rem;font-weight:700;margin:0 0 0.5rem;color:#ffffff;">Signed In Successfully</h1>'
        + '<p style="color:#a1a1aa;font-size:0.92rem;line-height:1.5;margin:0 0 1.75rem;">Returning to your D\'Tunes app…</p>'
        + '<div style="display:flex;flex-direction:column;gap:0.75rem;">'
        + '<a id="' + btnId + '" href="#" style="display:block;width:100%;box-sizing:border-box;background:#22d3ee;color:#09090b;font-weight:700;font-size:1rem;padding:0.9rem 1.5rem;border-radius:9999px;text-decoration:none;box-shadow:0 6px 24px rgba(34,211,238,0.35);cursor:pointer;">Open D\'Tunes App</a>'
        + dismissHtml
        + '</div>'
        + '</div>';

      document.body.appendChild(overlay);

      var openBtn = overlay.querySelector ? overlay.querySelector('#' + btnId) : null;
      if (openBtn) {
        openBtn.href = primaryUrl;
        try {
          if (typeof openBtn.click === 'function') openBtn.click();
        } catch (_) {}
      }

      var dismissBtn = dismissible && overlay.querySelector
        ? overlay.querySelector('#dtunes-dismiss-handoff-btn')
        : null;
      if (dismissBtn && typeof dismissBtn.addEventListener === 'function') {
        dismissBtn.addEventListener('click', function (e) {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          removeElement(overlay);
        });
      }

      function retrigger(e) {
        if (dismissBtn && e && e.target && (e.target === dismissBtn || (typeof dismissBtn.contains === 'function' && dismissBtn.contains(e.target)))) {
          return;
        }
        triggerAppLaunch(primaryUrl, fallbackUrl);
      }

      if (typeof overlay.addEventListener === 'function') {
        overlay.addEventListener('click', retrigger);
        overlay.addEventListener('touchend', retrigger);
      }

      if (opts.scheduleRetries !== false) {
        setTimeout(function () { triggerAppLaunch(primaryUrl, fallbackUrl); }, 300);
        setTimeout(function () { triggerAppLaunch(primaryUrl, fallbackUrl); }, 800);
        setTimeout(function () { triggerAppLaunch(primaryUrl, fallbackUrl); }, 1600);
      }
    }

    if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', mount, { once: true });
    } else {
      mount();
    }
  }

  function runImmediateHandoff(options) {
    if (typeof window === 'undefined' || window.electronAPI || !window.location) return false;
    var opts = options || {};

    try {
      var parsed = parseAuthParams(window.location);
      if (!parsed.hasAuth || !parsed.isDesktopAuth) return false;

      window.__STOP_DVERSE_WEB_APP__ = true;
      if (window.__DTUNES_AUTH_HANDOFF_ACTIVE__) return true;
      window.__DTUNES_AUTH_HANDOFF_ACTIVE__ = true;

      try {
        if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('dverse_desktop_auth');
      } catch (_) {}

      var isAndroid = isAndroidUserAgent();
      var links = buildDeepLinks(parsed, { isAndroid: isAndroid });

      triggerAppLaunch(links.primaryUrl, links.dtunesUrl);
      postTokensToLoopback(parsed);
      renderHandoffOverlay(links.primaryUrl, {
        hideWebApp: opts.hideWebApp !== false,
        dismissible: Boolean(opts.dismissible),
        fallbackUrl: links.dtunesUrl,
        scheduleRetries: opts.scheduleRetries !== false
      });

      return true;
    } catch (e) {
      if (typeof console !== 'undefined' && console.error) {
        console.error('[DTunes Auth Handoff Error]', e);
      }
      return false;
    }
  }

  function handoffSessionToApp(session, options) {
    if (!session || typeof window === 'undefined' || window.electronAPI || !window.location) return false;
    var opts = options || {};
    var parsed = parseAuthParams(window.location);
    if (!parsed.isDesktopAuth) return false;

    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('dverse_desktop_auth');
    } catch (_) {}

    try {
      parsed.searchParams.delete('desktop_auth');
      parsed.searchParams.delete('nonce');
      var cleanSearch = parsed.searchParams.toString();
      var cleanUrl = window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + (window.location.hash || '');
      if (window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState({}, typeof document !== 'undefined' ? document.title : '', cleanUrl);
      }
    } catch (_) {}

    postTokensToLoopback(session, parsed.desktopNonce, parsed.state);

    var isAndroid = isAndroidUserAgent();
    var links = buildDeepLinks({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      state: parsed.state
    }, { isAndroid: isAndroid });

    renderHandoffOverlay(links.primaryUrl, {
      hideWebApp: false,
      dismissible: opts.dismissible !== false,
      fallbackUrl: links.dtunesUrl,
      scheduleRetries: false
    });
    triggerAppLaunch(links.primaryUrl, links.dtunesUrl);
    return true;
  }

  var api = {
    ANDROID_PACKAGE: ANDROID_PACKAGE,
    LOOPBACK_TOKEN_URL: LOOPBACK_TOKEN_URL,
    isAndroidUserAgent: isAndroidUserAgent,
    base64UrlDecode: base64UrlDecode,
    base64UrlEncode: base64UrlEncode,
    parseAuthParams: parseAuthParams,
    buildDeepLinks: buildDeepLinks,
    postTokensToLoopback: postTokensToLoopback,
    triggerAppLaunch: triggerAppLaunch,
    renderHandoffOverlay: renderHandoffOverlay,
    runImmediateHandoff: runImmediateHandoff,
    handoffSessionToApp: handoffSessionToApp
  };

  if (root) {
    root.DTunesAuthHandoff = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
