(function () {
  const SUPABASE_URL = window.DVERSE_SUPABASE_URL || 'https://gmwieijbrrztukqpfwkg.supabase.co';
  const SUPABASE_ANON_KEY = window.DVERSE_SUPABASE_ANON_KEY || 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';

  // Resilient multi-storage adapter (localStorage + sessionStorage + cookies + in-memory fallback for iOS WebKit/PWA)
  const memoryStorage = new Map();

  function getCookie(name) {
    if (typeof document === 'undefined') return null;
    const match = document.cookie.match(new RegExp('(?:^|;\\s*)' + encodeURIComponent(name) + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function setCookie(name, value, days = 365) {
    if (typeof document === 'undefined') return;
    if (typeof value === 'string' && value.length > 3500) return;
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    const isSecure = typeof window !== 'undefined' && window.location.protocol === 'https:';
    const isDverse = typeof window !== 'undefined' && window.location.hostname.endsWith('d-verse.in');
    const domainAttr = isDverse ? '; domain=.d-verse.in' : '';
    document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; expires=${expires}; path=/${domainAttr}; SameSite=Lax${isSecure ? '; Secure' : ''}`;
  }

  function deleteCookie(name) {
    if (typeof document === 'undefined') return;
    const encoded = encodeURIComponent(name);
    const host = (typeof window !== 'undefined' && window.location && window.location.hostname) ? window.location.hostname : '';
    const domains = ['', '; domain=' + host];
    if (host.endsWith('d-verse.in')) {
      domains.push('; domain=.d-verse.in');
    }
    domains.forEach(d => {
      document.cookie = `${encoded}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d}; SameSite=Lax`;
      document.cookie = `${encoded}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d}; SameSite=Lax; Secure`;
      document.cookie = `${encoded}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d}; SameSite=None; Secure`;
    });
  }

  const universalStorage = {
    getItem: (key) => {
      try {
        const val = localStorage.getItem(key);
        if (val !== null && val !== undefined) {
          memoryStorage.set(key, val);
          return val;
        }
      } catch (_) {}
      try {
        const val = sessionStorage.getItem(key);
        if (val !== null && val !== undefined) {
          memoryStorage.set(key, val);
          return val;
        }
      } catch (_) {}
      try {
        const val = getCookie(key);
        if (val !== null && val !== undefined) {
          memoryStorage.set(key, val);
          return val;
        }
      } catch (_) {}
      if (memoryStorage.has(key)) return memoryStorage.get(key);
      return null;
    },
    setItem: (key, value) => {
      memoryStorage.set(key, value);
      try { localStorage.setItem(key, value); } catch (_) {}
      try { sessionStorage.setItem(key, value); } catch (_) {}
      // Never store full auth tokens, sessions, or verifiers in cookies to prevent 431/400 header bloat
      if (!key.includes('code-verifier') && !key.includes('auth_token') && !key.includes('session') && !key.includes('supabase') && !key.includes('cache')) {
        try { setCookie(key, value); } catch (_) {}
      }
    },
    removeItem: (key) => {
      memoryStorage.delete(key);
      try { localStorage.removeItem(key); } catch (_) {}
      try { sessionStorage.removeItem(key); } catch (_) {}
      try { deleteCookie(key); } catch (_) {}
    },
    clear: () => {
      memoryStorage.clear();
      try { localStorage.clear(); } catch (_) {}
      try { sessionStorage.clear(); } catch (_) {}
    }
  };

  const DVERSE_TOKENS_COOKIE = 'dverse_auth_tokens';
  const DVERSE_SESSION_CACHE = 'dverse_session_cache';
  let isExplicitSignOut = false;

  function persistTokens(session) {
    if (!session?.refresh_token) return;
    try {
      const tokens = {
        access_token: session.access_token || '',
        refresh_token: session.refresh_token,
        expires_at: session.expires_at || null,
        user_id: session.user?.id || null,
        email: session.user?.email || null
      };
      const serialized = JSON.stringify(tokens);
      try { localStorage.setItem(DVERSE_SESSION_CACHE, serialized); } catch (_) {}
      try { localStorage.setItem(DVERSE_TOKENS_COOKIE, serialized); } catch (_) {}
      try { sessionStorage.setItem(DVERSE_SESSION_CACHE, serialized); } catch (_) {}
      // Persist across all *.d-verse.in subdomains for 365 days
      setCookie(DVERSE_TOKENS_COOKIE, serialized, 365);
    } catch (e) {
      console.warn('[DVerse] Failed to persist auth tokens:', e);
    }
  }

  function readPersistedTokens() {
    // 1. Try cross-subdomain memory cookie first (.d-verse.in)
    try {
      const rawCookie = getCookie(DVERSE_TOKENS_COOKIE);
      if (rawCookie) {
        const parsed = JSON.parse(rawCookie);
        if (parsed?.refresh_token) return parsed;
      }
    } catch (_) {}

    // 2. Try localStorage caches
    try {
      const raw = localStorage.getItem(DVERSE_SESSION_CACHE) || localStorage.getItem(DVERSE_TOKENS_COOKIE);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.refresh_token) return parsed;
      }
    } catch (_) {}

    // 3. Try sessionStorage
    try {
      const raw = sessionStorage.getItem(DVERSE_SESSION_CACHE);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.refresh_token) return parsed;
      }
    } catch (_) {}

    // 4. Fallback: check Supabase persisted auth token in storage
    try {
      const rawSb = localStorage.getItem('dverse_supabase_auth_token');
      if (rawSb) {
        const parsed = JSON.parse(rawSb);
        const tok = parsed?.currentSession || parsed;
        if (tok?.refresh_token) {
          return {
            access_token: tok.access_token || '',
            refresh_token: tok.refresh_token,
            expires_at: tok.expires_at || null,
            user_id: tok.user?.id || null,
            email: tok.user?.email || null
          };
        }
      }
    } catch (_) {}

    return null;
  }

  function clearPersistedTokens() {
    deleteCookie(DVERSE_TOKENS_COOKIE);
    deleteCookie(DVERSE_SESSION_CACHE);
    deleteCookie('dverse_supabase_auth_token');
    deleteCookie('dverse_auth_return_to');
    deleteCookie('dverse.auth.returnTo');
    try { localStorage.removeItem(DVERSE_SESSION_CACHE); } catch (_) {}
    try { localStorage.removeItem(DVERSE_TOKENS_COOKIE); } catch (_) {}
    try { localStorage.removeItem('dverse_supabase_auth_token'); } catch (_) {}
    try { sessionStorage.removeItem(DVERSE_SESSION_CACHE); } catch (_) {}
    try { sessionStorage.removeItem('dverse_supabase_auth_token'); } catch (_) {}
    memoryStorage.delete(DVERSE_SESSION_CACHE);
    memoryStorage.delete(DVERSE_TOKENS_COOKIE);
    memoryStorage.delete('dverse_supabase_auth_token');
  }

  let activeRefreshPromise = null;

  async function restoreOrRefreshSession(tokens) {
    if (!client || !tokens?.refresh_token) return null;

    if (activeRefreshPromise) {
      return activeRefreshPromise;
    }

    activeRefreshPromise = (async () => {
      // 1. If access_token exists and is unexpired (>60s remaining), attempt setSession
      const expiresAtMs = (tokens.expires_at || 0) * 1000;
      const isAccessTokenValid = Boolean(
        tokens.access_token &&
        (expiresAtMs === 0 || expiresAtMs > (Date.now() + 60000))
      );

      if (isAccessTokenValid) {
        try {
          const { data, error } = await client.auth.setSession({
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token
          });
          if (!error && data?.session) {
            currentSession = data.session;
            persistTokens(currentSession);
            return currentSession;
          }
        } catch (_) {}
      }

      // 2. If access_token was expired or setSession failed, refresh using refresh_token!
      try {
        const { data: refreshed, error: refreshErr } = await client.auth.refreshSession({
          refresh_token: tokens.refresh_token
        });
        if (!refreshErr && refreshed?.session) {
          currentSession = refreshed.session;
          persistTokens(currentSession);
          return currentSession;
        } else if (refreshErr) {
          const msg = String(refreshErr?.message || '').toLowerCase();
          // If refresh token is explicitly revoked / not found by Supabase, purge dead tokens
          if (msg.includes('invalid') || msg.includes('revoked') || msg.includes('not found') || msg.includes('already used')) {
            console.warn('[DVerse] Refresh token expired or revoked, clearing tokens:', refreshErr.message);
            clearPersistedTokens();
          }
        }
      } catch (err) {
        console.warn('[DVerse] Exception refreshing session from persistent memory:', err);
      }

      return null;
    })().finally(() => {
      activeRefreshPromise = null;
    });

    return activeRefreshPromise;
  }

  let handoffAccessToken = null;
  const authAwareFetch = (input, init = {}) => {
    if (handoffAccessToken) {
      const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      if (urlStr.startsWith(SUPABASE_URL) && !urlStr.includes('/auth/v1/')) {
        const baseHeaders = init && init.headers
          ? init.headers
          : (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined);
        const headers = new Headers(baseHeaders);
        headers.set('Authorization', `Bearer ${handoffAccessToken}`);
        return fetch(input, { ...init, headers });
      }
    }
    return fetch(input, init);
  };

  const ready = Boolean(window.supabase && SUPABASE_ANON_KEY);
  const client = ready ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: {
      fetch: authAwareFetch
    },
    auth: {
      storage: universalStorage,
      storageKey: 'dverse_supabase_auth_token',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      flowType: 'pkce'
    }
  }) : null;
  const PORTAL_ORIGIN = (window.DVERSE_PORTAL_ORIGIN || 'https://d-verse.in').replace(/\/$/, '');
  const AUTH_BRIDGE_URL = `${PORTAL_ORIGIN}/auth-bridge.html`;
  const authRedirectUrl = () => `${window.location.origin}/`;

  function newUuid() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    } catch (_) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
  let portalSessionPromise = null;
  let currentSession = null;
  let checkedUrlHandoff = false;

  // Purge any legacy sticky desktop auth session flag to prevent web sign-in hijacking
  try {
    sessionStorage.removeItem('dverse_desktop_auth');
  } catch (_) {}

  // Purge any bloated legacy auth/verifier cookies to keep headers lean and prevent HTTP 431/400 errors
  try {
    if (typeof document !== 'undefined' && document.cookie) {
      document.cookie.split(';').forEach(c => {
        const name = c.split('=')[0].trim();
        if (name && name !== DVERSE_TOKENS_COOKIE && (name.includes('code-verifier') || name.startsWith('sb-') || name.includes('supabase-auth-token'))) {
          deleteCookie(name);
          try {
            document.cookie = `${encodeURIComponent(name)}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax; Secure`;
          } catch (_) {}
        }
      });
    }
  } catch (_) {}

  function base64UrlDecode(value) {
    try {
      const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
      const binary = atob(padded);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (_) {
      return null;
    }
  }

  const DESKTOP_NONCE_KEY = 'dverse_desktop_nonce';
  const DESKTOP_STATE_KEY = 'dverse_desktop_state';
  let desktopHandoffCloseTimer = null;

  function readDesktopAuthParams(searchParams, hashParams, isDesktopAuth) {
    const urlNonce = searchParams.get('nonce') || hashParams.get('nonce') || '';
    const urlState = searchParams.get('state') || hashParams.get('state') || '';
    if (!isDesktopAuth) {
      return { desktopNonce: '', desktopState: '' };
    }
    try {
      if (typeof sessionStorage !== 'undefined') {
        if (urlNonce) sessionStorage.setItem(DESKTOP_NONCE_KEY, urlNonce);
        if (urlState) sessionStorage.setItem(DESKTOP_STATE_KEY, urlState);
      }
    } catch (_) {}
    let storedNonce = '';
    let storedState = '';
    try {
      if (typeof sessionStorage !== 'undefined') {
        storedNonce = sessionStorage.getItem(DESKTOP_NONCE_KEY) || '';
        storedState = sessionStorage.getItem(DESKTOP_STATE_KEY) || '';
      }
    } catch (_) {}
    return {
      desktopNonce: urlNonce || storedNonce,
      desktopState: urlState || storedState
    };
  }

  function clearStoredDesktopAuthParams() {
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(DESKTOP_NONCE_KEY);
        sessionStorage.removeItem(DESKTOP_STATE_KEY);
      }
    } catch (_) {}
  }

  function showDesktopHandoffRetryUI(message) {
    clearStoredDesktopAuthParams();
    if (desktopHandoffCloseTimer) {
      clearTimeout(desktopHandoffCloseTimer);
      desktopHandoffCloseTimer = null;
    }
    if (typeof document === 'undefined') return;
    let overlay = document.getElementById('dtunes-desktop-handoff-overlay');
    if (!overlay) {
      renderDesktopHandoffUI('#');
      overlay = document.getElementById('dtunes-desktop-handoff-overlay');
    }
    if (!overlay) return;
    const icon = overlay.querySelector('.dtunes-handoff-icon');
    const heading = overlay.querySelector('.dtunes-handoff-title');
    const desc = overlay.querySelector('.dtunes-handoff-desc');
    if (icon) icon.textContent = '!';
    if (heading) heading.textContent = "Sign-in didn't finish";
    if (desc) desc.textContent = message;
  }

  // Immediate App / Desktop OAuth Return Handler:
  // When returning from Google OAuth in the external system browser with desktop_auth=1 or on Android,
  // do NOT attempt PKCE code exchange in this browser and do NOT log into the web music player.
  // Immediately hand off code or tokens to the Android or Windows app via custom protocol
  // (dtunes://auth), Android intent, and loopback server (http://127.0.0.1:49200/token).
  function checkImmediateDesktopAuthHandoff() {
    if (typeof window === 'undefined' || window.electronAPI || !window.location) return;
    const searchParams = new URLSearchParams(window.location.search);
    const hashText = window.location.hash ? window.location.hash.slice(1) : '';
    const hashParams = new URLSearchParams(hashText.startsWith('?') ? hashText.slice(1) : hashText);

    const isDesktopAuth = searchParams.get('desktop_auth') === '1' || hashParams.get('desktop_auth') === '1';
    const isAndroid = /Android/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');
    const { desktopNonce, desktopState } = readDesktopAuthParams(searchParams, hashParams, isDesktopAuth);

    const dverseSession = searchParams.get('dverse_session') || hashParams.get('dverse_session');
    let code = searchParams.get('code') || hashParams.get('code');
    let accessToken = hashParams.get('access_token') || searchParams.get('access_token');
    let refreshToken = hashParams.get('refresh_token') || searchParams.get('refresh_token');

    if (dverseSession && (!accessToken || !refreshToken)) {
      try {
        const decoded = base64UrlDecode(dverseSession);
        if (decoded && decoded.access_token) {
          accessToken = decoded.access_token;
          refreshToken = decoded.refresh_token || refreshToken;
        }
      } catch (_) {}
    }

    const hasAuthPayload = Boolean(code || (accessToken && refreshToken) || dverseSession);
    if (!hasAuthPayload) return;
    // Only hand off when an app explicitly asked for it. Android *browser* users signing in
    // to the web player must stay on the web, not be bounced into an intent:// URL.
    if (!isDesktopAuth) return;

    window.__STOP_DVERSE_WEB_APP__ = true;
    try { sessionStorage.removeItem('dverse_desktop_auth'); } catch (_) {}
    clearStoredDesktopAuthParams();

    const allParams = new URLSearchParams();
    if (code) allParams.set('code', code);
    if (accessToken) allParams.set('access_token', accessToken);
    if (refreshToken) allParams.set('refresh_token', refreshToken);
    if (dverseSession) allParams.set('dverse_session', dverseSession);
    const expiresIn = hashParams.get('expires_in') || searchParams.get('expires_in');
    if (expiresIn) allParams.set('expires_in', expiresIn);
    const tokenType = hashParams.get('token_type') || searchParams.get('token_type');
    if (tokenType) allParams.set('token_type', tokenType);
    if (desktopState) allParams.set('state', desktopState);

    const qs = allParams.toString();
    const deepLinkUrl = 'dtunes://auth?' + qs;
    const intentUrl = 'intent://auth?' + qs + '#Intent;scheme=dtunes;package=com.dcode9.dtunes;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';
    const primaryUrl = isAndroid ? intentUrl : deepLinkUrl;

    // 1. Immediately trigger deep link navigation to hand off to Android/desktop app without delay
    try {
      window.location.replace(primaryUrl);
    } catch (_) {
      try { window.location.href = deepLinkUrl; } catch (__) {}
    }

    // 2. Post to loopback server on port 49200 (only when a desktop nonce is present)
    if (!isAndroid && desktopNonce && (code || (accessToken && refreshToken))) {
      try {
        const payload = code
          ? { code, nonce: desktopNonce }
          : {
              access_token: accessToken,
              refresh_token: refreshToken,
              expires_in: expiresIn,
              token_type: tokenType,
              nonce: desktopNonce
            };
        if (desktopState) {
          payload.state = desktopState;
        }
        fetch('http://127.0.0.1:49200/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then((res) => {
          if (res && res.status === 403) {
            showDesktopHandoffRetryUI("Your desktop sign-in attempt expired or was rejected. Return to D'Tunes and try signing in again.");
          }
        }).catch(() => {});
      } catch (_) {}
    }

    // 3. Render desktop/Android handoff UI in browser as fallback
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => renderDesktopHandoffUI(primaryUrl));
    } else {
      renderDesktopHandoffUI(primaryUrl);
    }
  }
  checkImmediateDesktopAuthHandoff();

  function isWrappedRoute() {
    if (typeof window === 'undefined' || !window.location) return false;
    const pathname = String(window.location.pathname || '');
    return /^\/wrapped(?:\/|$)/i.test(pathname);
  }

  function takeSessionHandoffFromUrl() {
    if (checkedUrlHandoff || typeof window === 'undefined') return null;
    checkedUrlHandoff = true;

    if (window.__STOP_DVERSE_WEB_APP__) {
      return null;
    }

    const searchParams = new URLSearchParams(window.location.search);
    const hashText = window.location.hash ? window.location.hash.slice(1) : '';
    const hashParams = hashText ? new URLSearchParams(hashText.startsWith('?') ? hashText.slice(1) : hashText) : null;

    let searchDirty = false;
    let hashDirty = false;

    // 1. Always strip untrusted raw session / token params from query and hash without ingesting them.
    const untrustedTokenKeys = ['dverse_session', 'access_token', 'refresh_token', 'expires_in', 'token_type'];
    untrustedTokenKeys.forEach((key) => {
      if (searchParams.has(key)) {
        searchParams.delete(key);
        searchDirty = true;
      }
      if (hashParams && hashParams.has(key)) {
        hashParams.delete(key);
        hashDirty = true;
      }
    });

    // 2. Check for short-lived access-token-only handoff from Android, strictly restricted to read-only /wrapped routes.
    let wrappedHandoffToken = null;
    if (hashParams && (hashParams.has('dtunes_handoff_token') || hashParams.has('src'))) {
      if (hashParams.get('src') === 'android') {
        window.__DTUNES_FROM_ANDROID__ = true;
        try { sessionStorage.setItem('dtunes_src_android', '1'); } catch (_) {}
      }
      const rawToken = hashParams.get('dtunes_handoff_token');
      if (rawToken && isWrappedRoute()) {
        wrappedHandoffToken = rawToken;
      }
      if (hashParams.has('dtunes_handoff_token')) {
        hashParams.delete('dtunes_handoff_token');
        hashDirty = true;
      }
      if (hashParams.has('src')) {
        hashParams.delete('src');
        hashDirty = true;
      }
    }

    if (searchDirty || hashDirty) {
      const cleanSearch = searchParams.toString();
      const cleanHash = hashParams ? hashParams.toString() : '';
      const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${cleanHash ? `#${cleanHash}` : ''}`;
      try { window.history.replaceState({}, document.title, cleanUrl); } catch (_) {}
    }

    if (wrappedHandoffToken) {
      return {
        access_token: wrappedHandoffToken,
        handoff_only: true
      };
    }

    return null;
  }

  async function restoreSessionFromHandoff(sessionProbeCache = null) {
    if (!client) return null;

    // 1. Strip any untrusted raw URL tokens immediately (and capture read-only Wrapped handoff token if on /wrapped).
    const wrappedHandoff = takeSessionHandoffFromUrl();

    // 2. Always check if client already has an active valid session first so URL parameters never overwrite it.
    try {
      const sessionRes = await client.auth.getSession();
      if (sessionProbeCache) {
        sessionProbeCache.fetched = true;
        sessionProbeCache.data = sessionRes?.data || null;
        sessionProbeCache.error = sessionRes?.error || null;
      }
      const existingData = sessionRes?.data;
      if (existingData?.session) {
        const expiresAtMs = (existingData.session.expires_at || 0) * 1000;
        const isExpired = expiresAtMs > 0 && expiresAtMs <= Date.now();
        if (!isExpired) {
          currentSession = existingData.session;
          if (client?.rest?.headers && currentSession?.access_token) {
            client.rest.headers['Authorization'] = `Bearer ${currentSession.access_token}`;
          }
          // Clean URL if code/state parameters are present so we never re-exchange
          const searchParams = new URLSearchParams(window.location.search);
          if (searchParams.has('code') || searchParams.has('state')) {
            searchParams.delete('code');
            searchParams.delete('state');
            const cleanSearch = searchParams.toString();
            try {
              window.history.replaceState({}, document.title, `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`);
            } catch (_) {}
          }
          try {
            universalStorage.setItem('dverse_session_cache', JSON.stringify({
              access_token: currentSession.access_token,
              refresh_token: currentSession.refresh_token
            }));
          } catch (_) {}
          syncSessionToPortal(currentSession);
          handleDesktopHandoffIfRequested(currentSession);
          if (typeof window !== 'undefined' && window.cloudLibrary) {
            window.cloudLibrary.session = currentSession;
            window.cloudLibrary.updateUI();
          }
          return currentSession;
        } else {
          currentSession = null;
          try { universalStorage.removeItem('dverse_session_cache'); } catch (_) {}
        }
      }
    } catch (_) {}

    // 3. Read-only Android Wrapped handoff token (only on /wrapped routes and only when no active valid session exists).
    if (wrappedHandoff?.access_token && wrappedHandoff?.handoff_only && isWrappedRoute()) {
      try {
        const { data, error } = await client.auth.getUser(wrappedHandoff.access_token);
        if (!error && data?.user) {
          let decodedExp = null;
          try {
            const parts = wrappedHandoff.access_token.split('.');
            if (parts.length >= 2) {
              const payload = base64UrlDecode(parts[1]);
              if (payload && typeof payload.exp === 'number') {
                decodedExp = payload.exp;
              }
            }
          } catch (_) {}
          handoffAccessToken = wrappedHandoff.access_token;
          currentSession = {
            access_token: wrappedHandoff.access_token,
            refresh_token: '',
            token_type: 'bearer',
            expires_at: decodedExp,
            user: data.user,
            is_handoff: true
          };
          if (client?.rest?.headers) {
            client.rest.headers['Authorization'] = `Bearer ${wrappedHandoff.access_token}`;
          }
          return currentSession;
        }
      } catch (err) {
        console.warn('[DVerse] Failed to verify Android handoff token:', err);
      }
    }

    // 4. Check for PKCE authorization code exchange (?code=...)
    const searchParams = new URLSearchParams(window.location.search);
    const code = searchParams.get('code');
    if (code && typeof client.auth.exchangeCodeForSession === 'function') {
      const isDesktopAuth = searchParams.get('desktop_auth') === '1';
      if (isDesktopAuth) {
        // Handled directly by checkImmediateDesktopAuthHandoff() and Electron mainWindow
        return null;
      }
      try {
        const { data, error } = await client.auth.exchangeCodeForSession(code);
        // Always clean code and state from URL after exchange attempt to avoid infinite retry loops
        searchParams.delete('code');
        searchParams.delete('state');
        const cleanSearch = searchParams.toString();
        try {
          window.history.replaceState({}, document.title, `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`);
        } catch (_) {}

        if (!error && data?.session) {
          currentSession = data.session;
          if (client?.rest?.headers && currentSession?.access_token) {
            client.rest.headers['Authorization'] = `Bearer ${currentSession.access_token}`;
          }
          persistTokens(currentSession);
          syncSessionToPortal(currentSession);
          handleDesktopHandoffIfRequested(currentSession);
          if (typeof window !== 'undefined' && window.cloudLibrary) {
            window.cloudLibrary.session = currentSession;
            window.cloudLibrary.updateUI();
            if (typeof window.cloudLibrary.load === 'function') {
              window.cloudLibrary.load().catch(() => {});
            }
          }
          return currentSession;
        } else if (error) {
          console.warn('[DVerse] Failed to exchange code for session:', error);
        }
      } catch (err) {
        console.warn('[DVerse] Exception during code exchange:', err);
        try {
          searchParams.delete('code');
          searchParams.delete('state');
          const cleanSearch = searchParams.toString();
          window.history.replaceState({}, document.title, `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`);
        } catch (_) {}
      }
    }

    return null;
  }

  function bridgeRequest(message, timeoutMs = 400) {
    if (!PORTAL_ORIGIN || window.location.origin === PORTAL_ORIGIN || typeof document === 'undefined') {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const frame = document.createElement('iframe');
      let finished = false;

      function cleanup(value) {
        if (finished) return;
        finished = true;
        window.removeEventListener('message', onMessage);
        clearTimeout(timer);
        if (typeof frame.remove === 'function') {
          frame.remove();
        } else if (frame.parentElement && typeof frame.parentElement.removeChild === 'function') {
          frame.parentElement.removeChild(frame);
        }
        resolve(value);
      }

      const allowedBridgeOrigins = new Set([
        PORTAL_ORIGIN,
        'https://d-verse.in',
        'https://www.d-verse.in',
        'https://dverse.fun',
        'https://www.dverse.fun'
      ]);

      function onMessage(event) {
        if (!allowedBridgeOrigins.has(event.origin)) return;
        const data = event.data || {};
        if (data.source !== 'dverse-auth-bridge' || data.requestId !== requestId) return;
        cleanup(data);
      }

      const timer = setTimeout(() => cleanup(null), timeoutMs);
      frame.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;border:0;';
      frame.setAttribute('aria-hidden', 'true');
      frame.addEventListener('load', () => {
        try {
          frame.contentWindow?.postMessage({
            source: 'dverse-app',
            requestId,
            ...message
          }, PORTAL_ORIGIN);
        } catch (_) {}
      });
      window.addEventListener('message', onMessage);
      frame.src = AUTH_BRIDGE_URL;
      (document.body || document.documentElement).appendChild(frame);
    });
  }

  async function bootstrapFromPortal() {
    if (!client) return null;

    // 1. Check URL query / hash handoffs from recent redirect
    const sessionProbeCache = { fetched: false, data: null, error: null };
    const handedOffSession = await restoreSessionFromHandoff(sessionProbeCache);
    if (handedOffSession) {
      try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('dverse_no_portal_session'); } catch (_) {}
      if (client?.rest?.headers && handedOffSession.access_token) {
        client.rest.headers['Authorization'] = `Bearer ${handedOffSession.access_token}`;
      }
      if (!handedOffSession.is_handoff) {
        persistTokens(handedOffSession);
      }
      return handedOffSession;
    }

    // 2. Check active Supabase client session (reusing result if already queried above)
    try {
      const { data, error } = sessionProbeCache.fetched
        ? { data: sessionProbeCache.data, error: sessionProbeCache.error }
        : await client.auth.getSession();
      if (!error && data?.session) {
        const expiresAtMs = (data.session.expires_at || 0) * 1000;
        const isValid = expiresAtMs === 0 || expiresAtMs > (Date.now() + 60000);
        if (isValid) {
          currentSession = data.session;
          if (client?.rest?.headers && currentSession?.access_token) {
            client.rest.headers['Authorization'] = `Bearer ${currentSession.access_token}`;
          }
          persistTokens(currentSession);
          return currentSession;
        } else if (data.session.refresh_token) {
          // Token is expired! Refresh immediately!
          const refreshed = await restoreOrRefreshSession({
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token
          });
          if (refreshed) return refreshed;
        }
      }
    } catch (_) {}

    // 3. Check persistent memory (cross-domain cookie on .d-verse.in + localStorage)
    const persisted = readPersistedTokens();
    if (persisted?.refresh_token) {
      const restored = await restoreOrRefreshSession(persisted);
      if (restored) {
        if (client?.rest?.headers && restored.access_token) {
          client.rest.headers['Authorization'] = `Bearer ${restored.access_token}`;
        }
        syncSessionToPortal(restored);
        handleDesktopHandoffIfRequested(restored);
        return restored;
      }
    }

    // 4. Fallback to auth bridge iframe on portal (skip if already known absent this tab session)
    let skipPortalProbe = false;
    try {
      skipPortalProbe = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('dverse_no_portal_session') === '1';
    } catch (_) {}
    if (skipPortalProbe) return null;

    if (!portalSessionPromise) {
      portalSessionPromise = (async () => {
        const response = await bridgeRequest({ type: 'dverse-auth:get-session' });
        const session = response?.session;
        if (!session?.refresh_token) {
          try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('dverse_no_portal_session', '1'); } catch (_) {}
          return null;
        }
        const restored = await restoreOrRefreshSession(session);
        if (restored && client?.rest?.headers && restored.access_token) {
          client.rest.headers['Authorization'] = `Bearer ${restored.access_token}`;
        }
        if (restored) {
          try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('dverse_no_portal_session'); } catch (_) {}
        }
        return restored || null;
      })().finally(() => {
        portalSessionPromise = null;
      });
    }
    return portalSessionPromise;
  }

  
  function notifyDesktopAppIfRunning(session, desktopNonce, desktopState) {
    if (!session || typeof window === 'undefined' || window.electronAPI) return;
    if (!desktopNonce) return;
    const isAndroid = /Android/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');
    if (isAndroid) return;
    try {
      const payload = {
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: session.expires_in,
        token_type: session.token_type,
        nonce: desktopNonce
      };
      if (desktopState) {
        payload.state = desktopState;
      }
      fetch('http://127.0.0.1:49200/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).then((res) => {
        if (res && res.status === 403) {
          showDesktopHandoffRetryUI("Your desktop sign-in attempt expired or was rejected. Return to D'Tunes and try signing in again.");
        }
      }).catch(() => {});
    } catch (_) {}
  }

  function handleDesktopHandoffIfRequested(session) {
    if (!session || typeof window === 'undefined' || window.electronAPI) return;

    const searchParams = new URLSearchParams(window.location.search);
    const hashText = window.location.hash ? window.location.hash.slice(1) : '';
    const hashParams = new URLSearchParams(hashText.startsWith('?') ? hashText.slice(1) : hashText);
    const isDesktopAuth = searchParams.get('desktop_auth') === '1' || hashParams.get('desktop_auth') === '1';
    const isAndroid = /Android/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');
    if (!isDesktopAuth) return;

    const { desktopNonce, desktopState } = readDesktopAuthParams(searchParams, hashParams, isDesktopAuth);

    try { sessionStorage.removeItem('dverse_desktop_auth'); } catch (_) {}
    clearStoredDesktopAuthParams();

    try {
      searchParams.delete('desktop_auth');
      searchParams.delete('nonce');
      searchParams.delete('state');
      const cleanSearch = searchParams.toString();
      const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, document.title, cleanUrl);
    } catch (_) {}

    // 1. Notify desktop app via loopback server on port 49200 (only when nonce is present)
    notifyDesktopAppIfRunning(session, desktopNonce, desktopState);

    // 2. Build deep link URLs
    const deepLinkParams = new URLSearchParams();
    deepLinkParams.set('access_token', session.access_token);
    deepLinkParams.set('refresh_token', session.refresh_token);
    if (desktopState) {
      deepLinkParams.set('state', desktopState);
    }
    const deepLinkQs = deepLinkParams.toString();
    const deepLinkUrl = `dtunes://auth?${deepLinkQs}`;
    const intentUrl = `intent://auth?${deepLinkQs}#Intent;scheme=dtunes;package=com.dcode9.dtunes;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end`;
    const primaryUrl = isAndroid ? intentUrl : deepLinkUrl;

    // 3. Render desktop handoff UI in browser
    renderDesktopHandoffUI(primaryUrl);

    // 4. Trigger deep link navigation
    try {
      window.location.replace(primaryUrl);
    } catch (_) {
      try { window.location.href = deepLinkUrl; } catch (__) {}
    }
  }

  function renderDesktopHandoffUI(primaryUrl) {
    if (typeof document === 'undefined') return;
    const existing = document.getElementById('dtunes-desktop-handoff-overlay');
    if (existing) {
      if (typeof existing.remove === 'function') {
        existing.remove();
      } else if (existing.parentElement && typeof existing.parentElement.removeChild === 'function') {
        existing.parentElement.removeChild(existing);
      }
    }

    const overlay = document.createElement('div');
    overlay.id = 'dtunes-desktop-handoff-overlay';
    overlay.className = 'dtunes-handoff-screen';

    const card = document.createElement('div');
    card.className = 'dtunes-handoff-card';

    const icon = document.createElement('div');
    icon.className = 'dtunes-handoff-icon';
    icon.textContent = '✓';

    const heading = document.createElement('h2');
    heading.className = 'dtunes-handoff-title';
    heading.textContent = 'Signed In Successfully';

    const desc = document.createElement('p');
    desc.className = 'dtunes-handoff-desc';
    desc.textContent = "Redirecting back to your D'Tunes app. Your library, playlists, and history are now syncing...";

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.flexDirection = 'column';
    actions.style.gap = '0.75rem';

    const openLink = document.createElement('a');
    openLink.id = 'dtunes-open-app-btn';
    openLink.href = primaryUrl;
    openLink.className = 'dtunes-handoff-btn';
    openLink.textContent = "Open D'Tunes App";

    const dismissButton = document.createElement('button');
    dismissButton.id = 'dtunes-dismiss-handoff-btn';
    dismissButton.type = 'button';
    dismissButton.style.background = 'transparent';
    dismissButton.style.color = '#71717a';
    dismissButton.style.border = 'none';
    dismissButton.style.fontSize = '0.85rem';
    dismissButton.style.cursor = 'pointer';
    dismissButton.style.padding = '0.5rem';
    dismissButton.textContent = 'Continue in Web Player';

    actions.appendChild(openLink);
    actions.appendChild(dismissButton);
    card.appendChild(icon);
    card.appendChild(heading);
    card.appendChild(desc);
    card.appendChild(actions);
    overlay.appendChild(card);

    document.body.appendChild(overlay);

    const openBtn = overlay.querySelector('#dtunes-open-app-btn');
    if (openBtn) {
      try { openBtn.click(); } catch (_) {}
    }

    const dismissBtn = overlay.querySelector('#dtunes-dismiss-handoff-btn');
    if (dismissBtn) {
      dismissBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof overlay.remove === 'function') {
          overlay.remove();
        } else if (overlay.parentElement && typeof overlay.parentElement.removeChild === 'function') {
          overlay.parentElement.removeChild(overlay);
        }
      });
    }

    function retriggerLaunch(e) {
      if (dismissBtn && (e.target === dismissBtn || dismissBtn.contains(e.target))) return;
      try { window.location.replace(primaryUrl); } catch (_) {
        try { window.location.href = primaryUrl; } catch (__) {}
      }
    }
    overlay.addEventListener('click', retriggerLaunch);
    overlay.addEventListener('touchend', retriggerLaunch);

    overlay.addEventListener('click', (e) => {
      if (e.target !== dismissBtn && !dismissBtn?.contains(e.target)) {
        try { window.location.href = primaryUrl; } catch (_) {}
      }
    });

    desktopHandoffCloseTimer = setTimeout(() => {
      try { window.close(); } catch (_) {}
    }, 4000);
  }

  const welcomeEmailCheckedUsers = new Set();

  function triggerWelcomeEmailOnce(session) {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    if (!session?.access_token) return;
    let userId = session?.user?.id || '';
    if (!userId) {
      try {
        const parts = String(session.access_token).split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
          userId = payload?.sub || '';
        }
      } catch (_) {}
    }
    if (!userId || welcomeEmailCheckedUsers.has(userId)) return;
    const storageKey = `dtunes_welcome_email_checked_${userId}`;
    try {
      if (localStorage.getItem(storageKey) === '1') {
        welcomeEmailCheckedUsers.add(userId);
        return;
      }
    } catch (_) {}
    welcomeEmailCheckedUsers.add(userId);
    fetch('/api/email/welcome', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    })
      .then((res) => {
        if (res.ok) {
          try { localStorage.setItem(storageKey, '1'); } catch (_) {}
        } else {
          welcomeEmailCheckedUsers.delete(userId);
        }
      })
      .catch(() => {
        welcomeEmailCheckedUsers.delete(userId);
      });
  }

  function syncSessionToPortal(session) {
    if (!session?.access_token || !session?.refresh_token) return;
    persistTokens(session);
    triggerWelcomeEmailOnce(session);
    bridgeRequest({
      type: 'dverse-auth:set-session',
      session: {
        access_token: session.access_token,
        refresh_token: session.refresh_token
      }
    }, 1500).catch((error) => console.warn('[DVerse] Portal session sync failed:', error));
  }

  let activeGetSessionPromise = null;

  async function getSession() {
    if (!client) return null;
    // Offline: never try to refresh tokens or reach the auth bridge. Use the
    // in-memory session if we have one, otherwise fail immediately instead of
    // waiting for a network timeout.
    try {
      const offline = (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
        ? window.__dtunesIsOffline()
        : (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (offline) {
        if (currentSession) return currentSession;
        const persisted = readPersistedTokens();
        if (persisted?.user_id) {
          currentSession = {
            access_token: persisted.access_token || '',
            refresh_token: persisted.refresh_token || '',
            expires_at: persisted.expires_at || null,
            user: { id: persisted.user_id, email: persisted.email || null }
          };
        }
        return currentSession || null;
      }
    } catch (_) {}
    if (currentSession) {
      const expiresAtMs = (currentSession.expires_at || 0) * 1000;
      if (expiresAtMs === 0 || expiresAtMs > (Date.now() + 60000)) {
        return currentSession;
      }
    }
    if (activeGetSessionPromise) {
      return activeGetSessionPromise;
    }
    activeGetSessionPromise = bootstrapFromPortal()
      .then((session) => {
        if (session) {
          currentSession = session;
          persistTokens(session);
        }
        return session;
      })
      .finally(() => {
        activeGetSessionPromise = null;
      });
    return activeGetSessionPromise;
  }

  function onAuthStateChange(callback) {
    if (!client || typeof callback !== 'function') return { unsubscribe() {} };
    const { data } = client.auth.onAuthStateChange((event, session) => {
      // Do not allow an unconfirmed INITIAL_SESSION null to blow away an in-flight bootstrap
      if (event === 'INITIAL_SESSION' && !session && (activeGetSessionPromise || readPersistedTokens() || currentSession?.is_handoff)) {
        return;
      }
      currentSession = session || null;
      if (session && client?.rest?.headers && session.access_token) {
        client.rest.headers['Authorization'] = `Bearer ${session.access_token}`;
      }
      if (session && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')) {
        persistTokens(session);
        syncSessionToPortal(session);
        handleDesktopHandoffIfRequested(session);
      }
      if (event === 'SIGNED_OUT') {
        currentSession = null;
        if (isExplicitSignOut) {
          clearPersistedTokens();
        }
      }
      callback(event, session);
    });
    return data.subscription;
  }

  async function signInWithGoogle() {
    if (!client) throw new Error('D\'Verse Supabase client is not configured.');

    // 1. Electron Desktop App handling:
    // Route OAuth directly to local loopback server (http://127.0.0.1:49200/callback)
    // so the native Windows app receives the auth code/tokens without redirecting to the web app.
    const isDesktop = Boolean(window.electronAPI || window.isDTunesDesktop);
    if (isDesktop) {
      console.log('[DVerse] Desktop app detected: initiating OAuth with loopback redirect to Windows app...');
      try {
        const loopbackRedirect = 'http://127.0.0.1:49200/callback';
        const { data, error } = await client.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: loopbackRedirect,
            skipBrowserRedirect: true,
            queryParams: { prompt: 'select_account', access_type: 'online' }
          }
        });
        if (error) throw error;
        if (data?.url) {
          console.log('[DVerse] Opening OAuth URL in system browser:', data.url);
          if (window.electronAPI && typeof window.electronAPI.openExternalUrl === 'function') {
            await window.electronAPI.openExternalUrl(data.url);
            return;
          } else if (window.electronAPI && typeof window.electronAPI.startGoogleLogin === 'function') {
            await window.electronAPI.startGoogleLogin(data.url);
            return;
          }
        }
      } catch (e) {
        console.warn('[DVerse] Desktop OAuth error, falling back:', e);
        if (window.electronAPI && typeof window.electronAPI.startGoogleLogin === 'function') {
          await window.electronAPI.startGoogleLogin();
          return;
        }
      }
    }
    
    // 2. Localhost web dev flow:
    const isLocalhost = Boolean(
      typeof window !== 'undefined' &&
      window.location &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    );
    if (isLocalhost) {
      try {
        const redirectUrl = `${window.location.origin}${window.location.pathname}`;
        const { data, error } = await client.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: redirectUrl,
            queryParams: { prompt: 'select_account', access_type: 'online' }
          }
        });
        if (error) throw error;
        if (data?.url) {
          window.location.href = data.url;
          return;
        }
      } catch (err) {
        console.warn('[DVerse] Localhost OAuth error, falling back to portal:', err);
      }
    }

    // 3. Production Web Browser flow:
    // A single hand-off to auth.html, which always opens the Google account
    // picker (prompt=select_account) and returns tokens to the web/app client.
    window.location.href = `${window.location.origin}/auth.html?start=1`;
  }

  function disableGoogleAutoSelect() {
    try {
      if (typeof window !== 'undefined' && window.google?.accounts?.id?.disableAutoSelect) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (_) {}
  }

  function openInAndroidApp() {
    if (typeof window === 'undefined') return false;
    const session = currentSession || readPersistedTokens();
    if (!session?.access_token || !session?.refresh_token) return false;
    try {
      const payload = {
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_at: session.expires_at || null,
        user_id: session.user?.id || session.user_id || null,
        email: session.user?.email || session.email || null
      };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const qs = new URLSearchParams({
        dverse_session: encoded,
        access_token: payload.access_token,
        refresh_token: payload.refresh_token
      }).toString();
      window.location.href = `intent://auth?${qs}#Intent;scheme=dtunes;package=com.dcode9.dtunes;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end`;
      return true;
    } catch (_) {
      return false;
    }
  }

  async function signOut() {
    registeredTrackIds.clear();
    disableGoogleAutoSelect();
    if (!client) return;
    isExplicitSignOut = true;
    clearPersistedTokens();
    universalStorage.clear();
    handoffAccessToken = null;
    currentSession = null;
    const { error } = await client.auth.signOut();
    if (error) console.warn('[DVerse] signOut warning:', error);
    await bridgeRequest({ type: 'dverse-auth:sign-out' }, 1500);
  }

  // Parses ISO-8601 UTC, Postgres timestamptz (e.g. "2026-12-16 14:30:00+00"),
  // Date instances, or epoch ms/seconds into { iso, ms }.
  function normalizeTimestamp(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    if (raw instanceof Date) {
      const ms = raw.getTime();
      return Number.isFinite(ms) && ms > 0 ? { iso: raw.toISOString(), ms } : null;
    }
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || raw <= 0) return null;
      const ms = raw > 1e11 ? Math.round(raw) : Math.round(raw * 1000);
      return { iso: new Date(ms).toISOString(), ms };
    }
    const str = String(raw).trim();
    if (!str) return null;
    if (/^\d+(?:\.\d+)?$/.test(str)) {
      const num = Number(str);
      if (!Number.isFinite(num) || num <= 0) return null;
      const ms = num > 1e11 ? Math.round(num) : Math.round(num * 1000);
      return { iso: new Date(ms).toISOString(), ms };
    }
    let normalized = str;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(normalized)) {
      normalized = normalized.replace(' ', 'T');
    }
    if (/[+-]\d{2}$/.test(normalized)) {
      normalized += ':00';
    } else if (/[+-]\d{4}$/.test(normalized)) {
      normalized = normalized.slice(0, -2) + ':' + normalized.slice(-2);
    }
    const ms = Date.parse(normalized);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return { iso: new Date(ms).toISOString(), ms };
  }

  const CATALOG_TRACK_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
  const PLACEHOLDER_TRACK_VALUES = new Set([
    'unknown',
    'unknown track',
    'unknown song',
    'unknown artist',
    'unknown album',
    'untitled',
    'n/a',
    'null',
    'undefined'
  ]);
  const registeredTrackIds = new Set();

  function stripTrackPrefix(rawId) {
    return String(rawId || '').trim().replace(/^jiosaavn:\/\//i, '');
  }

  function isValidCatalogTrackId(rawId) {
    const id = stripTrackPrefix(rawId);
    if (!id || !CATALOG_TRACK_ID_RE.test(id)) return false;
    if (/^(local_|offline_|spotify:|file:|content:)/i.test(id)) return false;
    return true;
  }

  function isPlaceholderTrackValue(value, trackId = '') {
    if (value === null || value === undefined) return true;
    const trimmed = String(value).trim();
    if (!trimmed) return true;
    const lower = trimmed.toLowerCase();
    if (PLACEHOLDER_TRACK_VALUES.has(lower)) return true;
    if (trackId && lower === ('track ' + String(trackId).trim().toLowerCase())) return true;
    return false;
  }

  function isPlaceholderArtwork(url) {
    if (typeof url !== 'string') return true;
    const trimmed = url.trim();
    if (!trimmed) return true;
    if (/^(?:\.?\/)?dtunes\.svg(?:[?#].*)?$/i.test(trimmed)) return true;
    if (trimmed.startsWith('data:image/svg+xml')) return true;
    return false;
  }

  function pickBestTrackField(trackId, ...candidates) {
    for (const candidate of candidates) {
      if (!isPlaceholderTrackValue(candidate, trackId)) {
        return String(candidate).trim();
      }
    }
    return '';
  }

  function pickBestArtwork(...candidates) {
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && !isPlaceholderArtwork(candidate)) {
        return candidate.trim();
      }
    }
    return '';
  }

  function isTrackIncomplete(song) {
    if (!song) return true;
    if (typeof song !== 'object') return true;
    const id = stripTrackPrefix(song.id ?? song.track_id ?? song.trackId ?? '');
    if (!id) return false;
    const title = pickBestTrackField(id, song.title, song.name, song.track_name);
    const artist = pickBestTrackField(id, song.artist, song.artists, song.artist_name);
    const art = pickBestArtwork(song.artwork_url, song.artworkUrl, song.img, song.image, song.cover);
    return !title || !artist || !art;
  }

  function seedRegisteredTrackFromHydratedRow(trackRow, song) {
    if (!trackRow || !song || !song.id) return;
    const cleanId = stripTrackPrefix(song.id);
    if (!isValidCatalogTrackId(cleanId)) return;
    if (isTrackIncomplete(song)) return;
    registeredTrackIds.add(cleanId);
  }

  function deterministicEventUuid(seed) {
    const str = String(seed || '');
    const fnv = (input, init) => {
      let h = init >>> 0;
      for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      return h >>> 0;
    };
    const h1 = fnv(`a:${str}`, 0x811c9dc5);
    const h2 = fnv(`b:${str}`, 0x9e3779b9);
    const h3 = fnv(`c:${str}`, 0x85ebca6b);
    const h4 = fnv(`d:${str}`, 0xc2b2ae35);
    const p1 = h1.toString(16).padStart(8, '0');
    const p2 = ((h2 >>> 16) & 0xffff).toString(16).padStart(4, '0');
    const p3 = (0x4000 | (h2 & 0x0fff)).toString(16).padStart(4, '0');
    const p4 = (0x8000 | ((h3 >>> 16) & 0x3fff)).toString(16).padStart(4, '0');
    const p5 = ((h3 & 0xffff).toString(16).padStart(4, '0') + h4.toString(16).padStart(8, '0'));
    return `${p1}-${p2}-${p3}-${p4}-${p5}`;
  }

  function getCatalogRegisterEndpoint() {
    try {
      if (typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol)) {
        return `${window.location.origin}/api/catalog/tracks/register`;
      }
    } catch (_) {}
    return 'https://tunes.d-verse.in/api/catalog/tracks/register';
  }

  async function registerCatalogTracks(trackIds = [], options = {}) {
    const force = Boolean(options && options.force);
    const throwOnError = Boolean(options && options.throwOnError);
    const session = currentSession || await getSession();
    const token = session?.access_token;
    if (!token) {
      const error = new Error('Authentication required to register catalog tracks');
      if (throwOnError) throw error;
      return { ok: false, tracks: [], registeredIds: [], notFound: [], error: error.message };
    }

    const uniqueIds = [];
    const seen = new Set();
    for (const raw of (Array.isArray(trackIds) ? trackIds : [trackIds])) {
      const id = stripTrackPrefix(typeof raw === 'object' ? (raw?.id ?? raw?.track_id ?? raw?.trackId) : raw);
      if (!isValidCatalogTrackId(id) || seen.has(id)) continue;
      if (!force && registeredTrackIds.has(id)) continue;
      seen.add(id);
      uniqueIds.push(id);
    }

    if (uniqueIds.length === 0) {
      return { ok: true, tracks: [], registeredIds: [], notFound: [], error: null };
    }

    const endpoint = getCatalogRegisterEndpoint();
    const hydratedTracks = [];
    const allRegisteredIds = [];
    const allNotFound = [];
    let allOk = true;
    let lastError = null;

    for (let i = 0; i < uniqueIds.length; i += 100) {
      const batch = uniqueIds.slice(i, i + 100);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify(force ? { trackIds: batch, force: true } : { trackIds: batch })
        });
        if (!res || !res.ok) {
          allOk = false;
          const errPayload = res && typeof res.json === 'function' ? await res.json().catch(() => null) : null;
          lastError = errPayload?.error || errPayload?.message || `Track registration failed (${res?.status || 'network'})`;
          continue;
        }
        const payload = await res.json().catch(() => null);
        const rows = Array.isArray(payload?.tracks) ? payload.tracks : [];
        for (const row of rows) {
          const song = songFromTrack(row, row?.id);
          if (song && song.id) {
            hydratedTracks.push(song);
            registeredTrackIds.add(song.id);
          }
        }
        const regIds = Array.isArray(payload?.registeredIds) ? payload.registeredIds : [];
        for (const id of regIds) {
          const clean = stripTrackPrefix(id);
          if (clean) {
            registeredTrackIds.add(clean);
            allRegisteredIds.push(clean);
          }
        }
        if (Array.isArray(payload?.notFound)) {
          allNotFound.push(...payload.notFound);
        }
      } catch (err) {
        allOk = false;
        lastError = err?.message || String(err);
        console.warn('[DVerse] Catalog track register warning:', lastError);
      }
    }

    if (!allOk && throwOnError) {
      throw new Error(lastError || 'Failed to register catalog tracks');
    }

    return {
      ok: allOk,
      tracks: hydratedTracks,
      registeredIds: allRegisteredIds,
      notFound: allNotFound,
      error: lastError
    };
  }

  // Normalizes a song coming from either client (web player item or Android
  // `dtunes_tracks` row) before it is written to the shared D'Verse tables.
  function normalizeTrack(song) {
    const id = stripTrackPrefix(typeof song === 'object' ? (song?.id ?? song?.track_id ?? song?.trackId ?? '') : (song || ''));
    const durationMsRaw = Number(song?.duration_ms ?? song?.durationMs);
    const durationRaw = Number(song?.duration ?? song?.durationSec);
    const durationMs = Number.isFinite(durationMsRaw) && durationMsRaw > 0
      ? durationMsRaw
      : (Number.isFinite(durationRaw) && durationRaw > 0
        ? (durationRaw > 100000 ? durationRaw : durationRaw * 1000)
        : null);
    const title = pickBestTrackField(id, song?.title, song?.name, song?.track_name) || 'Unknown Track';
    const artist = pickBestTrackField(id, song?.artist, song?.artists, song?.artist_name) || null;
    const album = pickBestTrackField(id, song?.album, song?.album_name, song?.albumTitle) || null;
    const artwork = pickBestArtwork(song?.artwork_url, song?.artworkUrl, song?.img, song?.image, song?.cover) || null;
    return {
      id,
      title,
      artist,
      album,
      duration_ms: durationMs,
      artwork_url: artwork,
      source: song?.source || 'jiosaavn',
      metadata: typeof song === 'object' ? song : {}
    };
  }

  const SLIM_TRACK_SELECT = 'dtunes_tracks(id,title,artist,album,duration_ms,artwork_url,source,year:metadata->>year,language:metadata->>language)';
  const PLAYLIST_COLUMNS = 'id,name,style,updated_at,created_at,share_token,share_enabled,shared_at';

  function songFromTrack(track, fallbackId = null) {
    const t = Array.isArray(track) ? track[0] : track;
    const effectiveId = stripTrackPrefix(t?.id || fallbackId || '');
    if (!effectiveId) return null;
    if (!t) {
      return {
        id: effectiveId,
        name: 'Track ' + effectiveId,
        title: 'Track ' + effectiveId,
        artist: '',
        album: '',
        img: 'DTunes.svg',
        artwork_url: 'DTunes.svg',
        source: 'jiosaavn'
      };
    }
    const meta = (t.metadata && typeof t.metadata === 'object') ? t.metadata : {};
    const title = pickBestTrackField(
      effectiveId,
      t.title,
      t.name,
      meta.title,
      meta.name,
      meta.track_name
    ) || 'Unknown Track';
    const artist = pickBestTrackField(
      effectiveId,
      t.artist,
      t.artists,
      meta.artist,
      meta.artists,
      meta.artist_name
    );
    const album = pickBestTrackField(
      effectiveId,
      t.album,
      meta.album,
      meta.album_name,
      meta.albumTitle
    );
    const artwork = pickBestArtwork(
      t.artwork_url,
      t.artworkUrl,
      t.img,
      meta.artwork_url,
      meta.artworkUrl,
      meta.img,
      meta.image,
      meta.cover
    ) || 'DTunes.svg';
    const durationMsRaw = Number(t.duration_ms ?? t.durationMs ?? meta.duration_ms ?? meta.durationMs);
    const durationSecRaw = Number(t.duration ?? meta.duration ?? meta.durationSec);
    const duration = Number.isFinite(durationMsRaw) && durationMsRaw > 0
      ? Math.round(durationMsRaw / 1000)
      : (Number.isFinite(durationSecRaw) && durationSecRaw > 0
        ? (durationSecRaw > 100000 ? Math.round(durationSecRaw / 1000) : Math.round(durationSecRaw))
        : undefined);
    const source = t.source || meta.source || 'jiosaavn';
    const yearRaw = t.year ?? meta.year;
    const year = (yearRaw !== undefined && yearRaw !== null && String(yearRaw).trim() !== '') ? String(yearRaw).trim() : undefined;
    const languageRaw = t.language ?? meta.language;
    const language = (typeof languageRaw === 'string' && languageRaw.trim()) ? languageRaw.trim() : undefined;

    return {
      id: effectiveId,
      name: title,
      title,
      artist,
      album,
      ...(duration ? { duration, duration_ms: duration * 1000 } : {}),
      ...(year ? { year } : {}),
      ...(language ? { language } : {}),
      img: artwork,
      artwork_url: artwork,
      source
    };
  }

  async function upsertTrack(song) {
    if (!client || !song) return null;
    const track = normalizeTrack(song);
    if (!track.id) return null;
    if (isValidCatalogTrackId(track.id)) {
      await registerCatalogTracks([track.id], { throwOnError: true });
    }
    return track;
  }

  async function recordPlay(song, context = {}) {
    if (!client || !song) return false;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return false;
    const track = await upsertTrack(song);
    const trackId = track?.id || stripTrackPrefix(song.id || song);
    const parsedEnd = normalizeTimestamp(context.ended_at || context.played_at || song?.played_at || song?.playedAt)
      || { iso: new Date().toISOString(), ms: Date.now() };
    const endedAt = parsedEnd.iso;
    const rawDur = context.duration_ms ?? context.durationMs ?? null;
    const durationMs = Number.isFinite(Number(rawDur)) && Number(rawDur) >= 0 ? Math.round(Number(rawDur)) : null;
    const parsedStart = normalizeTimestamp(context.started_at);
    const startedAt = parsedStart
      ? parsedStart.iso
      : (durationMs ? new Date(Math.max(0, parsedEnd.ms - durationMs)).toISOString() : null);
    const explicitEventId = context.client_event_id || song?.client_event_id || null;
    const clientEventId = explicitEventId
      || (context.source === 'local-import'
        ? deterministicEventUuid(`${session.user.id}|${trackId}|${endedAt}`)
        : newUuid());
    try {
      const { error } = await client.from('dtunes_history').upsert({
        user_id: session.user.id,
        track_id: trackId,
        played_at: endedAt,
        duration_ms: durationMs,
        started_at: startedAt,
        ended_at: endedAt,
        client: 'dtunes-web',
        context: { source: 'dtunes-web', ...context },
        client_event_id: clientEventId
      }, { onConflict: 'client_event_id', ignoreDuplicates: true });
      if (error) {
        console.warn('[DVerse] recordPlay error:', error.message);
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[DVerse] recordPlay failed:', err);
      return false;
    }
  }

  async function recordPlaysBatch(entries = [], defaultContext = {}) {
    if (!client || !Array.isArray(entries) || entries.length === 0) return true;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return false;

    const normalizedItems = [];
    const trackIds = [];
    for (const entry of entries) {
      if (!entry) continue;
      const isWrapped = typeof entry === 'object' && entry.song;
      const song = isWrapped ? entry.song : entry;
      const ctx = isWrapped ? { ...defaultContext, ...(entry.context || {}) } : { ...defaultContext };
      const track = normalizeTrack(song);
      const trackId = track?.id || stripTrackPrefix(typeof song === 'object' ? (song?.id || song?.track_id || '') : song);
      if (!trackId) continue;
      if (isValidCatalogTrackId(trackId)) trackIds.push(trackId);
      normalizedItems.push({ song, trackId, ctx });
    }
    if (!normalizedItems.length) return true;

    if (trackIds.length) {
      await registerCatalogTracks(trackIds, { throwOnError: true });
    }

    const rows = normalizedItems.map(({ song, trackId, ctx }) => {
      const parsedEnd = normalizeTimestamp(ctx.ended_at || ctx.played_at || song?.played_at || song?.playedAt)
        || { iso: new Date().toISOString(), ms: Date.now() };
      const endedAt = parsedEnd.iso;
      const rawDur = ctx.duration_ms ?? ctx.durationMs ?? song?.listenedDurationMs ?? null;
      const durationMs = Number.isFinite(Number(rawDur)) && Number(rawDur) >= 0 ? Math.round(Number(rawDur)) : null;
      const parsedStart = normalizeTimestamp(ctx.started_at);
      const startedAt = parsedStart
        ? parsedStart.iso
        : (durationMs ? new Date(Math.max(0, parsedEnd.ms - durationMs)).toISOString() : null);
      const explicitEventId = ctx.client_event_id || song?.client_event_id || null;
      const clientEventId = explicitEventId
        || (ctx.source === 'local-import'
          ? deterministicEventUuid(`${session.user.id}|${trackId}|${endedAt}`)
          : newUuid());
      return {
        user_id: session.user.id,
        track_id: trackId,
        played_at: endedAt,
        duration_ms: durationMs,
        started_at: startedAt,
        ended_at: endedAt,
        client: 'dtunes-web',
        context: { source: 'dtunes-web', ...ctx },
        client_event_id: clientEventId
      };
    });

    try {
      const { error } = await client
        .from('dtunes_history')
        .upsert(rows, { onConflict: 'client_event_id', ignoreDuplicates: true });
      if (error) {
        console.warn('[DVerse] recordPlaysBatch error:', error.message);
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[DVerse] recordPlaysBatch failed:', err);
      return false;
    }
  }

  async function listHistory(limit = 100, since = null, options = null) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const safeLimit = Math.max(1, Number(limit) || 100);
      const offset = Number.isInteger(options?.offset) && options.offset >= 0 ? options.offset : null;
      let query = client
        .from('dtunes_history')
        .select(`played_at, started_at, ended_at, duration_ms, track_id, ${SLIM_TRACK_SELECT}`)
        .eq('user_id', session.user.id)
        .order('played_at', { ascending: false });
      if (offset !== null && typeof query.range === 'function') {
        query = query.range(offset, offset + safeLimit - 1);
      } else {
        query = query.limit(safeLimit);
      }
      if (since) query = query.gte('played_at', since);
      const { data, error } = await query;
      if (error) {
        console.warn('[DVerse] listHistory select error:', error.message);
        return [];
      }
      return (data || []).map((row) => {
        const song = songFromTrack(row.dtunes_tracks, row.track_id);
        if (!song) return null;
        seedRegisteredTrackFromHydratedRow(row.dtunes_tracks, song);
        const ts = normalizeTimestamp(row.played_at || row.ended_at || row.started_at);
        if (ts) {
          song.playedAt = ts.iso;
          song.played_at = ts.iso;
          song.playedAtMs = ts.ms;
        }
        if (Number.isFinite(Number(row.duration_ms)) && Number(row.duration_ms) >= 0) {
          song.listenedDurationMs = Math.round(Number(row.duration_ms));
        }
        return song;
      }).filter(Boolean);
    } catch (err) {
      console.warn('[DVerse] listHistory exception:', err);
      return [];
    }
  }

  async function setLiked(song, liked) {
    if (!client || !song) return false;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return false;
    const track = liked ? await upsertTrack(song) : normalizeTrack(song);
    const trackId = track?.id || String(song.id || song);
    const query = client.from('dtunes_likes');
    const { error } = liked
      ? await query.upsert({ user_id: session.user.id, track_id: trackId })
      : await query.delete().eq('user_id', session.user.id).eq('track_id', trackId);
    if (error) {
      console.warn('[DVerse] setLiked error:', error.message);
      return false;
    }
    return true;
  }

  async function setLikedBatch(songs = []) {
    if (!client || !Array.isArray(songs) || songs.length === 0) return true;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return false;
    const dedupedIds = [];
    const seen = new Set();
    for (const song of songs) {
      if (!song) continue;
      const track = normalizeTrack(song);
      const trackId = track?.id || stripTrackPrefix(typeof song === 'object' ? (song?.id || song?.track_id || '') : song);
      if (!trackId || seen.has(trackId)) continue;
      seen.add(trackId);
      dedupedIds.push(trackId);
    }
    if (!dedupedIds.length) return true;
    const validCatalogIds = dedupedIds.filter(isValidCatalogTrackId);
    if (validCatalogIds.length) {
      await registerCatalogTracks(validCatalogIds, { throwOnError: true });
    }
    const rows = dedupedIds.map((trackId) => ({
      user_id: session.user.id,
      track_id: trackId
    }));
    const { error } = await client
      .from('dtunes_likes')
      .upsert(rows, { onConflict: 'user_id,track_id' });
    if (error) {
      console.warn('[DVerse] setLikedBatch error:', error.message);
      return false;
    }
    return true;
  }

  async function listLikes(options = null) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      let query = client
        .from('dtunes_likes')
        .select(`created_at, track_id, ${SLIM_TRACK_SELECT}`)
        .eq('user_id', session.user.id);
      if (options && typeof options === 'object') {
        const trackId = options.trackId ? stripTrackPrefix(options.trackId) : '';
        const trackIds = Array.isArray(options.trackIds)
          ? Array.from(new Set(options.trackIds.map((id) => stripTrackPrefix(id)).filter(Boolean)))
          : [];
        if (trackId && typeof query.eq === 'function') {
          query = query.eq('track_id', trackId);
        } else if (trackIds.length === 1 && typeof query.eq === 'function') {
          query = query.eq('track_id', trackIds[0]);
        } else if (trackIds.length > 1 && typeof query.in === 'function') {
          query = query.in('track_id', trackIds);
        }
      }
      query = query.order('created_at', { ascending: false });
      if (options && typeof options === 'object') {
        const safeLimit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : null;
        const offset = Number.isInteger(options.offset) && options.offset >= 0 ? options.offset : null;
        if (safeLimit !== null && offset !== null && typeof query.range === 'function') {
          query = query.range(offset, offset + safeLimit - 1);
        } else if (safeLimit !== null && typeof query.limit === 'function') {
          query = query.limit(safeLimit);
        }
      }
      const { data, error } = await query;
      if (error) {
        console.warn('[DVerse] listLikes select error:', error.message);
        return [];
      }
      return (data || []).map((row) => {
        const song = songFromTrack(row.dtunes_tracks, row.track_id);
        if (song) seedRegisteredTrackFromHydratedRow(row.dtunes_tracks, song);
        return song;
      }).filter(Boolean);
    } catch (err) {
      console.warn('[DVerse] listLikes exception:', err);
      return [];
    }
  }

  async function setLibrary(song, inLibrary) {
    if (!client || !song) return false;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return false;
    const track = inLibrary ? await upsertTrack(song) : normalizeTrack(song);
    const trackId = track?.id || String(song.id || song);
    const query = client.from('dtunes_library');
    const { error } = inLibrary
      ? await query.upsert({ user_id: session.user.id, track_id: trackId })
      : await query.delete().eq('user_id', session.user.id).eq('track_id', trackId);
    if (error) {
      console.warn('[DVerse] setLibrary error:', error.message);
      return false;
    }
    return true;
  }

  async function setLibraryBatch(songs = []) {
    if (!client || !Array.isArray(songs) || songs.length === 0) return true;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return false;
    const dedupedIds = [];
    const seen = new Set();
    for (const song of songs) {
      if (!song) continue;
      const track = normalizeTrack(song);
      const trackId = track?.id || stripTrackPrefix(typeof song === 'object' ? (song?.id || song?.track_id || '') : song);
      if (!trackId || seen.has(trackId)) continue;
      seen.add(trackId);
      dedupedIds.push(trackId);
    }
    if (!dedupedIds.length) return true;
    const validCatalogIds = dedupedIds.filter(isValidCatalogTrackId);
    if (validCatalogIds.length) {
      await registerCatalogTracks(validCatalogIds, { throwOnError: true });
    }
    const rows = dedupedIds.map((trackId) => ({
      user_id: session.user.id,
      track_id: trackId
    }));
    const { error } = await client
      .from('dtunes_library')
      .upsert(rows, { onConflict: 'user_id,track_id' });
    if (error) {
      console.warn('[DVerse] setLibraryBatch error:', error.message);
      return false;
    }
    return true;
  }

  async function listLibrary(options = null) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      let query = client
        .from('dtunes_library')
        .select(`created_at, track_id, ${SLIM_TRACK_SELECT}`)
        .eq('user_id', session.user.id);
      if (options && typeof options === 'object') {
        const trackId = options.trackId ? stripTrackPrefix(options.trackId) : '';
        const trackIds = Array.isArray(options.trackIds)
          ? Array.from(new Set(options.trackIds.map((id) => stripTrackPrefix(id)).filter(Boolean)))
          : [];
        if (trackId && typeof query.eq === 'function') {
          query = query.eq('track_id', trackId);
        } else if (trackIds.length === 1 && typeof query.eq === 'function') {
          query = query.eq('track_id', trackIds[0]);
        } else if (trackIds.length > 1 && typeof query.in === 'function') {
          query = query.in('track_id', trackIds);
        }
      }
      query = query.order('created_at', { ascending: false });
      if (options && typeof options === 'object') {
        const safeLimit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : null;
        const offset = Number.isInteger(options.offset) && options.offset >= 0 ? options.offset : null;
        if (safeLimit !== null && offset !== null && typeof query.range === 'function') {
          query = query.range(offset, offset + safeLimit - 1);
        } else if (safeLimit !== null && typeof query.limit === 'function') {
          query = query.limit(safeLimit);
        }
      }
      const { data, error } = await query;
      if (error) {
        console.warn('[DVerse] listLibrary select error:', error.message);
        return [];
      }
      return (data || []).map((row) => {
        const song = songFromTrack(row.dtunes_tracks, row.track_id);
        if (song) seedRegisteredTrackFromHydratedRow(row.dtunes_tracks, song);
        return song;
      }).filter(Boolean);
    } catch (err) {
      console.warn('[DVerse] listLibrary exception:', err);
      return [];
    }
  }

  function savedAlbumFromRow(row) {
    if (!row) return null;
    const id = String(row.album_id || row.id || '').trim();
    if (!id) return null;
    const title = String(row.title || row.name || 'Unknown Album').trim() || 'Unknown Album';
    const artworkUrl = String(row.artwork_url || row.img || row.image || '').trim();
    const trackCountNum = Number(row.track_count ?? row.trackCount);
    return {
      id,
      album_id: id,
      title,
      name: title,
      artist: String(row.artist || '').trim(),
      img: artworkUrl,
      artwork_url: artworkUrl,
      year: row.year != null ? String(row.year).trim() : '',
      trackCount: Number.isFinite(trackCountNum) && trackCountNum >= 0 ? Math.round(trackCountNum) : null,
      track_count: Number.isFinite(trackCountNum) && trackCountNum >= 0 ? Math.round(trackCountNum) : null,
      created_at: row.created_at || row.savedAt || null,
      type: 'album'
    };
  }

  function buildSavedAlbumRecord(userId, album) {
    if (!userId || !album) return null;
    const id = String(typeof album === 'string' ? album : (album.id || album.album_id || album.albumId || '')).trim();
    if (!id) return null;
    const title = String(typeof album === 'object' ? (album.title || album.name || 'Unknown Album') : 'Unknown Album').trim() || 'Unknown Album';
    const artist = typeof album === 'object' ? String(album.artist || '').trim() : '';
    const artworkUrl = typeof album === 'object' ? String(album.artwork_url || album.img || album.image || '').trim() : '';
    const year = typeof album === 'object' && album.year != null ? String(album.year).trim() : '';
    const rawTrackCount = typeof album === 'object' ? (album.track_count ?? album.trackCount) : null;
    const parsedTrackCount = rawTrackCount !== null && rawTrackCount !== undefined && rawTrackCount !== '' ? Number(rawTrackCount) : NaN;
    return {
      user_id: userId,
      album_id: id,
      title,
      artist: artist || null,
      artwork_url: artworkUrl || null,
      year: year || null,
      track_count: Number.isFinite(parsedTrackCount) && parsedTrackCount >= 0 ? Math.round(parsedTrackCount) : null
    };
  }

  async function listSavedAlbums(options = {}) {
    const throwOnError = Boolean(options && options.throwOnError);
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const { data, error } = await client
        .from('dtunes_saved_albums')
        .select('album_id, title, artist, artwork_url, year, track_count, created_at')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false });
      if (error) {
        console.warn('[DVerse] listSavedAlbums select error:', error.message);
        if (throwOnError) throw error;
        return [];
      }
      return (data || []).map(savedAlbumFromRow).filter(Boolean);
    } catch (err) {
      console.warn('[DVerse] listSavedAlbums exception:', err);
      if (throwOnError) throw err;
      return [];
    }
  }

  async function setSavedAlbum(album, saved = true) {
    if (!client || !album) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const albumId = String(typeof album === 'string' ? album : (album.id || album.album_id || album.albumId || '')).trim();
    if (!albumId) return;
    const query = client.from('dtunes_saved_albums');
    let res;
    if (saved) {
      const record = buildSavedAlbumRecord(session.user.id, album);
      if (!record) return;
      res = await query.upsert(record, { onConflict: 'user_id,album_id' });
    } else {
      res = await query.delete().eq('user_id', session.user.id).eq('album_id', albumId);
    }
    if (res?.error) {
      console.warn('[DVerse] setSavedAlbum error:', res.error.message);
      return false;
    }
    return true;
  }

  async function setSavedAlbumsBatch(albums = []) {
    if (!client || !Array.isArray(albums) || albums.length === 0) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const deduped = new Map();
    albums.forEach((album) => {
      const rec = buildSavedAlbumRecord(session.user.id, album);
      if (rec && !deduped.has(rec.album_id)) deduped.set(rec.album_id, rec);
    });
    const rows = Array.from(deduped.values());
    if (!rows.length) return;
    const { error } = await client
      .from('dtunes_saved_albums')
      .upsert(rows, { onConflict: 'user_id,album_id' });
    if (error) console.warn('[DVerse] setSavedAlbumsBatch error:', error.message);
  }

  function followedArtistFromRow(row) {
    if (!row) return null;
    const id = String(row.artist_id || row.id || '').trim();
    if (!id) return null;
    const name = String(row.name || 'Unknown Artist').trim() || 'Unknown Artist';
    const artworkUrl = String(row.artwork_url || row.img || row.image || '').trim();
    return {
      id,
      artist_id: id,
      name,
      artist: 'Artist',
      img: artworkUrl,
      artwork_url: artworkUrl,
      created_at: row.created_at || null,
      type: 'artist'
    };
  }

  function buildFollowedArtistRecord(userId, artist) {
    if (!userId || !artist) return null;
    const id = String(typeof artist === 'string' ? artist : (artist.id || artist.artist_id || artist.name || '')).trim();
    if (!id) return null;
    const name = String(typeof artist === 'object' ? (artist.name || id) : artist).trim() || 'Unknown Artist';
    const artworkUrl = typeof artist === 'object' ? String(artist.artwork_url || artist.img || artist.image || '').trim() : '';
    return {
      user_id: userId,
      artist_id: id,
      name,
      artwork_url: artworkUrl || null
    };
  }

  async function listFollowedArtists(options = {}) {
    const throwOnError = Boolean(options && options.throwOnError);
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const { data, error } = await client
        .from('dtunes_followed_artists')
        .select('artist_id, name, artwork_url, created_at')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false });
      if (error) {
        console.warn('[DVerse] listFollowedArtists select error:', error.message);
        if (throwOnError) throw error;
        return [];
      }
      return (data || []).map(followedArtistFromRow).filter(Boolean);
    } catch (err) {
      console.warn('[DVerse] listFollowedArtists exception:', err);
      if (throwOnError) throw err;
      return [];
    }
  }

  async function setFollowedArtist(artist, followed = true) {
    if (!client || !artist) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const artistId = String(typeof artist === 'string' ? artist : (artist.id || artist.artist_id || artist.name || '')).trim();
    if (!artistId) return;
    const query = client.from('dtunes_followed_artists');
    let res;
    if (followed) {
      const record = buildFollowedArtistRecord(session.user.id, artist);
      if (!record) return;
      res = await query.upsert(record, { onConflict: 'user_id,artist_id' });
    } else {
      res = await query.delete().eq('user_id', session.user.id).eq('artist_id', artistId);
    }
    if (res?.error) {
      console.warn('[DVerse] setFollowedArtist error:', res.error.message);
      return false;
    }
    return true;
  }

  async function setFollowedArtistsBatch(artists = []) {
    if (!client || !Array.isArray(artists) || artists.length === 0) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const deduped = new Map();
    artists.forEach((artist) => {
      const rec = buildFollowedArtistRecord(session.user.id, artist);
      if (rec && !deduped.has(rec.artist_id)) deduped.set(rec.artist_id, rec);
    });
    const rows = Array.from(deduped.values());
    if (!rows.length) return;
    const { error } = await client
      .from('dtunes_followed_artists')
      .upsert(rows, { onConflict: 'user_id,artist_id' });
    if (error) console.warn('[DVerse] setFollowedArtistsBatch error:', error.message);
  }

  function normalizeSearchMetaKey(title, artist) {
    const decodeBasic = (str) => String(str || '')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>');
    const cleanTitle = decodeBasic(title)
      .toLowerCase()
      .replace(/\s*[\(\[\{][^()\[\]\{\}]*[\)\]\}]/g, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanTitle) return '';
    const primaryArtist = decodeBasic(artist)
      .toLowerCase()
      .split(/[,&/|]|\b(?:feat\.?|ft\.?|featuring)\b/i)[0]
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return `${cleanTitle}|${primaryArtist}`;
  }

  async function recordSearchHistory(song, query = '') {
    if (!client || !song) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    try {
      const track = await upsertTrack(song);
      const trackId = track?.id || String(song.id || song);
      if (trackId) {
        try {
          await client
            .from('dtunes_search_history')
            .delete()
            .eq('user_id', session.user.id)
            .eq('track_id', trackId);
        } catch (_) {}
      }
      const { error } = await client.from('dtunes_search_history').insert({
        user_id: session.user.id,
        track_id: trackId,
        query: query || song.title || '',
        searched_at: new Date().toISOString()
      });
      if (error) console.warn('[DVerse] recordSearchHistory error:', error.message);
    } catch (err) {
      console.warn('[DVerse] recordSearchHistory exception:', err);
    }
  }

  async function listSearchHistory(limit = 20) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const fetchLimit = Math.max(limit * 3, 60);
      const { data, error } = await client
        .from('dtunes_search_history')
        .select(`id, query, searched_at, track_id, ${SLIM_TRACK_SELECT}`)
        .eq('user_id', session.user.id)
        .order('searched_at', { ascending: false })
        .limit(fetchLimit);
      if (error) {
        console.warn('[DVerse] listSearchHistory error:', error.message);
        return [];
      }
      const seenIds = new Set();
      const seenMeta = new Set();
      const deduped = [];
      for (const row of (data || [])) {
        const song = songFromTrack(row.dtunes_tracks, row.track_id);
        if (!song) continue;
        seedRegisteredTrackFromHydratedRow(row.dtunes_tracks, song);
        if (row.query) song.searchQuery = row.query;
        const idKey = String(row.track_id || song.id || '').trim().toLowerCase();
        const metaKey = normalizeSearchMetaKey(song.title || song.name || '', song.artist || '');
        if ((idKey && seenIds.has(idKey)) || (metaKey && seenMeta.has(metaKey))) continue;
        if (idKey) seenIds.add(idKey);
        if (metaKey) seenMeta.add(metaKey);
        deduped.push(song);
        if (deduped.length >= limit) break;
      }
      return deduped;
    } catch (err) {
      console.warn('[DVerse] listSearchHistory exception:', err);
      return [];
    }
  }

  async function clearSearchHistoryRemote() {
    if (!client) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    try {
      const { error } = await client
        .from('dtunes_search_history')
        .delete()
        .eq('user_id', session.user.id);
      if (error) console.warn('[DVerse] clearSearchHistory error:', error.message);
    } catch (err) {
      console.warn('[DVerse] clearSearchHistory exception:', err);
    }
  }

  async function recordSearch(songOrQuery) {
    if (!client) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const isSong = Boolean(songOrQuery && typeof songOrQuery === 'object');
    const query = isSong
      ? String(songOrQuery.query || songOrQuery.name || songOrQuery.title || songOrQuery.id || '').trim()
      : String(songOrQuery || '').trim();
    if (!query) return;
    let trackId = null;
    if (isSong) {
      const track = await upsertTrack(songOrQuery);
      trackId = track?.id || String(songOrQuery.id || songOrQuery.track_id || '') || null;
    }
    const ts = normalizeTimestamp(isSong ? (songOrQuery.searched_at || songOrQuery.searchedAt) : null)
      || { iso: new Date().toISOString(), ms: Date.now() };
    const now = ts.iso;
    try {
      if (trackId) {
        try {
          await client
            .from('dtunes_search_history')
            .delete()
            .eq('user_id', session.user.id)
            .eq('track_id', trackId);
        } catch (_) {}
      }
      const { error } = await client.from('dtunes_search_history').insert({
        user_id: session.user.id,
        track_id: trackId,
        query,
        searched_at: now,
        created_at: now
      });
      if (error) console.warn('[DVerse] recordSearch error:', error.message);
    } catch (err) {
      console.warn('[DVerse] recordSearch failed:', err);
    }
  }

  async function listRecentSearches(limit = 25) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const fetchLimit = Math.max(limit * 3, 60);
      const { data, error } = await client
        .from('dtunes_search_history')
        .select(`id, searched_at, query, track_id, ${SLIM_TRACK_SELECT}`)
        .eq('user_id', session.user.id)
        .order('searched_at', { ascending: false })
        .limit(fetchLimit);
      if (error) {
        console.warn('[DVerse] listRecentSearches select error:', error.message);
        return [];
      }
      const seenIds = new Set();
      const seenMeta = new Set();
      const deduped = [];
      for (const row of (data || [])) {
        const song = songFromTrack(row.dtunes_tracks, row.track_id);
        if (song) seedRegisteredTrackFromHydratedRow(row.dtunes_tracks, song);
        const idKey = String(row.track_id || song?.id || '').trim().toLowerCase();
        const metaKey = song
          ? normalizeSearchMetaKey(song.title || song.name || '', song.artist || '')
          : normalizeSearchMetaKey(row.query || '', '');
        if ((idKey && seenIds.has(idKey)) || (metaKey && seenMeta.has(metaKey))) continue;
        if (idKey) seenIds.add(idKey);
        if (metaKey) seenMeta.add(metaKey);
        const ts = normalizeTimestamp(row.searched_at || row.created_at);
        deduped.push({
          id: row.id,
          cloudId: row.id,
          query: row.query || '',
          track_id: row.track_id || null,
          searched_at: ts ? ts.iso : (row.searched_at || null),
          searchedAt: ts ? ts.ms : null,
          song
        });
        if (deduped.length >= limit) break;
      }
      return deduped;
    } catch (err) {
      console.warn('[DVerse] listRecentSearches exception:', err);
      return [];
    }
  }

  async function deleteRecentSearch(idOrTarget) {
    if (!client || !idOrTarget) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    try {
      if (typeof idOrTarget === 'object') {
        const trackId = idOrTarget.trackId || idOrTarget.track_id || null;
        const cloudId = idOrTarget.cloudId || idOrTarget.id || null;
        if (trackId) {
          const { error } = await client
            .from('dtunes_search_history')
            .delete()
            .eq('user_id', session.user.id)
            .eq('track_id', String(trackId));
          if (error) console.warn('[DVerse] deleteRecentSearch(track_id) error:', error.message);
        }
        if (cloudId && /^\d+$/.test(String(cloudId))) {
          const { error } = await client
            .from('dtunes_search_history')
            .delete()
            .eq('user_id', session.user.id)
            .eq('id', cloudId);
          if (error) console.warn('[DVerse] deleteRecentSearch(id) error:', error.message);
        }
        return;
      }
      let query = client.from('dtunes_search_history').delete().eq('user_id', session.user.id);
      query = /^\d+$/.test(String(idOrTarget))
        ? query.eq('id', idOrTarget)
        : query.eq('track_id', String(idOrTarget));
      const { error } = await query;
      if (error) console.warn('[DVerse] deleteRecentSearch error:', error.message);
    } catch (err) {
      console.warn('[DVerse] deleteRecentSearch failed:', err);
    }
  }

  async function clearRecentSearches() {
    return clearSearchHistoryRemote();
  }

  async function listPlaylists(options = null) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      let query = client
        .from('dtunes_playlists')
        .select(`${PLAYLIST_COLUMNS}, dtunes_playlist_items(position, track_id, ${SLIM_TRACK_SELECT})`)
        .eq('user_id', session.user.id);
      if (options && typeof options === 'object') {
        const playlistId = options.playlistId ? String(options.playlistId).trim() : '';
        const playlistIds = Array.isArray(options.playlistIds)
          ? Array.from(new Set(options.playlistIds.map((id) => String(id || '').trim()).filter(Boolean)))
          : [];
        if (playlistId && typeof query.eq === 'function') {
          query = query.eq('id', playlistId);
        } else if (playlistIds.length === 1 && typeof query.eq === 'function') {
          query = query.eq('id', playlistIds[0]);
        } else if (playlistIds.length > 1 && typeof query.in === 'function') {
          query = query.in('id', playlistIds);
        }
      }
      query = query.order('updated_at', { ascending: false });
      if (options && typeof options === 'object') {
        const safeLimit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : null;
        const offset = Number.isInteger(options.offset) && options.offset >= 0 ? options.offset : null;
        if (safeLimit !== null && offset !== null && typeof query.range === 'function') {
          query = query.range(offset, offset + safeLimit - 1);
        } else if (safeLimit !== null && typeof query.limit === 'function') {
          query = query.limit(safeLimit);
        }
      }
      const { data, error } = await query;
      if (error) {
        console.warn('[DVerse] listPlaylists select error:', error.message);
        return [];
      }
      return (data || []).map((playlist) => ({
        ...playlist,
        songs: (playlist.dtunes_playlist_items || [])
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
          .map((item) => {
            const song = songFromTrack(item.dtunes_tracks, item.track_id);
            if (song) seedRegisteredTrackFromHydratedRow(item.dtunes_tracks, song);
            return song;
          })
          .filter(Boolean)
      }));
    } catch (err) {
      console.warn('[DVerse] listPlaylists exception:', err);
      return [];
    }
  }

  async function findPlaylistByName(name) {
    const session = currentSession || await getSession();
    if (!client || !session || !name) return null;
    const { data, error } = await client
      .from('dtunes_playlists')
      .select('id, name')
      .eq('user_id', session.user.id)
      .eq('name', name)
      .limit(1);
    if (error) throw error;
    return data?.[0] || null;
  }

  async function savePlaylist(name, songs = [], style = null, playlistId = null) {
    const session = currentSession || await getSession();
    if (!client || !session || !name) return null;

    const trackIds = [];
    for (const song of (songs || [])) {
      if (!song) continue;
      const rawId = typeof song === 'object' ? (song.id ?? song.track_id ?? song.trackId ?? '') : song;
      const id = stripTrackPrefix(rawId);
      if (id) trackIds.push(id);
    }

    if (trackIds.length) {
      await registerCatalogTracks(trackIds, { throwOnError: true });
    }

    const tracks = trackIds.map((id) => ({ id }));

    const { data, error } = await client.rpc('save_playlist_atomic', {
      p_name: name,
      p_tracks: tracks,
      p_style: style && typeof style === 'object' ? style : null,
      p_playlist_id: playlistId || null
    });
    if (error) throw error;
    return data;
  }

  async function deletePlaylist(name) {
    const existing = await findPlaylistByName(name);
    if (!client || !existing) return;
    const { error } = await client.from('dtunes_playlists').delete().eq('id', existing.id);
    if (error) throw error;
  }

  async function getPlaybackState() {
    const session = currentSession || await getSession();
    if (!client || !session) return null;
    const { data, error } = await client
      .from('dtunes_playback_state')
      .select('track_id, playback_state, updated_at')
      .eq('user_id', session.user.id)
      .maybeSingle();
    if (error) throw error;
    if (!data?.playback_state) return null;
    return {
      ...data.playback_state,
      track_id: data.track_id,
      updated_at: data.updated_at || data.playback_state.updated_at
    };
  }

  async function savePlaybackState(playbackState = {}) {
    const session = currentSession || await getSession();
    if (!client || !session || !playbackState?.track?.id) return null;
    const track = await upsertTrack(playbackState.track);
    const payload = {
      ...playbackState,
      updated_at: playbackState.updated_at || new Date().toISOString()
    };
    const { data, error } = await client.rpc('upsert_playback_state_atomic', {
      p_track: track || normalizeTrack(playbackState.track),
      p_playback_state: payload,
      p_updated_at: payload.updated_at
    });
    if (error) throw error;
    return data;
  }

  function savePlaybackStateFast(playbackState = {}) {
    if (!client || !currentSession?.access_token || !playbackState?.track?.id) return false;
    const payload = {
      ...playbackState,
      updated_at: playbackState.updated_at || new Date().toISOString()
    };
    const track = normalizeTrack(payload.track);
    if (!track?.id || !registeredTrackIds.has(track.id)) return false;
    fetch(`${SUPABASE_URL}/rest/v1/rpc/upsert_playback_state_atomic`, {
      method: 'POST',
      keepalive: true,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${currentSession.access_token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_track: track,
        p_playback_state: payload,
        p_updated_at: payload.updated_at
      })
    }).catch((error) => console.warn('[DVerse] Fast playback save failed:', error));
    return true;
  }

  async function fetchListeningStats(limit = 20) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session) return [];
    const { data, error } = await client
      .from('dtunes_listening_stats')
      .select(`play_count, total_duration_ms, last_played_at, ${SLIM_TRACK_SELECT}`)
      .eq('user_id', session.user.id)
      .order('total_duration_ms', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  }

  async function fetchListeningDaily(limit = 14) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session) return [];
    const { data, error } = await client
      .from('dtunes_listening_daily')
      .select('day, play_count, total_duration_ms')
      .eq('user_id', session.user.id)
      .order('day', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  }

  async function fetchWrappedData(year = 2026) {
    if (!client) return null;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return null;
    const userId = session.user.id;
    const startIso = `${year}-01-01T00:00:00.000Z`;
    const endIso = `${year}-12-31T23:59:59.999Z`;
    const startDay = `${year}-01-01`;
    const endDay = `${year}-12-31`;

    async function fetchYearHistory() {
      const all = [];
      const pageSize = 1000;
      for (let page = 0; page < 5; page++) {
        const from = page * pageSize;
        const to = from + pageSize - 1;
        const { data, error } = await client
          .from('dtunes_history')
          .select(`played_at, duration_ms, track_id, ${SLIM_TRACK_SELECT}`)
          .eq('user_id', userId)
          .gte('played_at', startIso)
          .lte('played_at', endIso)
          .order('played_at', { ascending: false })
          .range(from, to);
        if (error) throw error;
        if (!data || data.length === 0) break;
        all.push(...data);
        if (data.length < pageSize) break;
      }
      return all;
    }

    const [historyRes, statsRes, dailyRes, likesRes, playlistsRes, profileRes] = await Promise.allSettled([
      fetchYearHistory(),
      client
        .from('dtunes_listening_stats')
        .select(`play_count, total_duration_ms, last_played_at, track_id, ${SLIM_TRACK_SELECT}`)
        .eq('user_id', userId)
        .order('play_count', { ascending: false })
        .limit(500),
      client
        .from('dtunes_listening_daily')
        .select('day, play_count, total_duration_ms')
        .eq('user_id', userId)
        .gte('day', startDay)
        .lte('day', endDay)
        .order('day', { ascending: true })
        .limit(370),
      client
        .from('dtunes_likes')
        .select('track_id', { count: 'exact', head: true })
        .eq('user_id', userId),
      client
        .from('dtunes_playlists')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId),
      fetchProfile(userId)
    ]);

    const historyRows = historyRes.status === 'fulfilled' ? (historyRes.value || []) : [];
    const statsRows = statsRes.status === 'fulfilled' ? (statsRes.value?.data || []) : [];

    // Self-heal any missing or placeholder dtunes_tracks joins so Wrapped never shows Unknown Track.
    const brokenWrappedIds = new Set();
    const collectBrokenWrapped = (rows) => {
      for (const row of rows) {
        const tid = stripTrackPrefix(row?.track_id || row?.dtunes_tracks?.id || '');
        if (!isValidCatalogTrackId(tid)) continue;
        const song = songFromTrack(row?.dtunes_tracks, tid);
        if (!row?.dtunes_tracks || isTrackIncomplete(song)) {
          brokenWrappedIds.add(tid);
        }
      }
    };
    collectBrokenWrapped(historyRows);
    collectBrokenWrapped(statsRows);

    if (brokenWrappedIds.size > 0) {
      const healed = await registerCatalogTracks(Array.from(brokenWrappedIds).slice(0, 200), { force: true });
      if (healed.tracks && healed.tracks.length > 0) {
        const byId = new Map(healed.tracks.map((s) => [s.id, s]));
        const patchRows = (rows) => {
          for (const row of rows) {
            const tid = stripTrackPrefix(row?.track_id || row?.dtunes_tracks?.id || '');
            const fixed = byId.get(tid);
            if (!fixed) continue;
            row.dtunes_tracks = {
              id: fixed.id,
              title: fixed.title,
              artist: fixed.artist,
              album: fixed.album,
              duration_ms: fixed.duration_ms || (fixed.duration ? fixed.duration * 1000 : null),
              artwork_url: fixed.artwork_url || fixed.img,
              source: fixed.source || 'jiosaavn',
              metadata: {
                album: fixed.album || undefined,
                duration: fixed.duration || undefined
              }
            };
          }
        };
        patchRows(historyRows);
        patchRows(statsRows);
      }
    }

    return {
      history: historyRows,
      listeningStats: statsRows,
      listeningDaily: dailyRes.status === 'fulfilled' ? (dailyRes.value?.data || []) : [],
      likesCount: likesRes.status === 'fulfilled' ? (likesRes.value?.count || 0) : 0,
      playlistsCount: playlistsRes.status === 'fulfilled' ? (playlistsRes.value?.count || 0) : 0,
      profile: profileRes.status === 'fulfilled' ? profileRes.value : null
    };
  }

  async function fetchProfile(userId = null) {
    if (!client) return null;
    const session = currentSession || await getSession();
    const effectiveUserId = userId || session?.user?.id;
    if (!effectiveUserId) return null;
    try {
      const { data, error } = await client
        .from('profiles')
        .select('id, display_name, avatar_url, email, updated_at')
        .eq('id', effectiveUserId)
        .maybeSingle();
      if (error) {
        console.warn('[DVerse] fetchProfile select error:', error.message);
        return null;
      }
      return data || null;
    } catch (err) {
      console.warn('[DVerse] fetchProfile exception:', err);
      return null;
    }
  }

  async function updateProfile(profilePatch = {}) {
    if (!client) return null;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return null;
    try {
      const payload = {
        id: session.user.id,
        updated_at: new Date().toISOString()
      };
      if (profilePatch.display_name !== undefined) payload.display_name = profilePatch.display_name;
      if (profilePatch.avatar_url !== undefined) payload.avatar_url = profilePatch.avatar_url;
      if (profilePatch.email !== undefined) payload.email = profilePatch.email;

      const { data, error } = await client
        .from('profiles')
        .upsert(payload, { onConflict: 'id' })
        .select('id, display_name, avatar_url, email, updated_at')
        .single();
      if (error) {
        console.warn('[DVerse] updateProfile error:', error.message);
        return null;
      }
      return data;
    } catch (err) {
      console.warn('[DVerse] updateProfile exception:', err);
      return null;
    }
  }

  function subscribeToCloud(handler) {
    if (!client || typeof handler !== 'function') return null;
    const userId = currentSession?.user?.id;
    if (!userId) return null;
    const tables = [
      'dtunes_playback_state',
      'dtunes_search_history',
      'dtunes_library',
      'dtunes_likes',
      'dtunes_saved_albums',
      'dtunes_followed_artists',
      'dtunes_playlists',
      'dtunes_playlist_items',
      'dtunes_history',
      'dtunes_daily_mixes'
    ];
    const channel = client.channel('dtunes-' + userId);
    tables.forEach((table) => {
      channel.on('postgres_changes', {
        event: '*',
        schema: 'public',
        table,
        filter: 'user_id=eq.' + userId
      }, (payload) => {
        try { handler(table, payload); } catch (err) { console.warn('[DVerse] Realtime handler error:', err); }
        if (table === 'dtunes_daily_mixes' && window.aiHome && typeof window.aiHome.refreshDailyMixesFromCloud === 'function') {
          try { window.aiHome.refreshDailyMixesFromCloud().catch(() => {}); } catch (err) { console.warn('[DVerse] Daily mixes refresh failed:', err); }
        }
      });
    });
    let unsubscribed = false;
    let idleHandle = null;
    const schedule = (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function')
      ? (fn) => window.requestIdleCallback(fn, { timeout: 2000 })
      : (fn) => setTimeout(fn, 1500);
    const cancel = (typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function')
      ? window.cancelIdleCallback
      : clearTimeout;
    idleHandle = schedule(() => {
      idleHandle = null;
      if (!unsubscribed) {
        channel.subscribe();
      }
    });
    const origUnsubscribe = typeof channel.unsubscribe === 'function' ? channel.unsubscribe.bind(channel) : null;
    channel.unsubscribe = () => {
      unsubscribed = true;
      if (idleHandle !== null) {
        try { cancel(idleHandle); } catch (_) {}
        idleHandle = null;
      }
      return origUnsubscribe ? origUnsubscribe() : undefined;
    };
    return channel;
  }

  window.dverse = {
    supabase: client,
    isConfigured: ready,
    universalStorage,
    getSession,
    bootstrapFromPortal,
    onAuthStateChange,
    signInWithGoogle,
    signOut,
    openInAndroidApp,
    recordSearch,
    listRecentSearches,
    deleteRecentSearch,
    clearRecentSearches,
    subscribeToCloud,
    dtunes: {
      recordSearch,
      listRecentSearches,
      deleteRecentSearch,
      clearRecentSearches,
      subscribeToCloud,
      recordPlay,
      recordPlaysBatch,
      listHistory,
      recordSearchHistory,
      listSearchHistory,
      clearSearchHistoryRemote,
      setLiked,
      setLikedBatch,
      listLikes,
      setLibrary,
      setLibraryBatch,
      listLibrary,
      listSavedAlbums,
      setSavedAlbum,
      setSavedAlbumsBatch,
      listFollowedArtists,
      setFollowedArtist,
      setFollowedArtistsBatch,
      listPlaylists,
      savePlaylist,
      deletePlaylist,
      upsertTrack,
      registerCatalogTracks,
      songFromTrack,
      isTrackIncomplete,
      getPlaybackState,
      savePlaybackState,
      savePlaybackStateFast,
      fetchListeningStats,
      fetchListeningDaily,
      fetchWrappedData,
      fetchProfile,
      updateProfile,
      SLIM_TRACK_SELECT,
      PLAYLIST_COLUMNS
    }
  };
  window.dispatchEvent(new CustomEvent('dverse:ready', { detail: { configured: ready } }));
})();
