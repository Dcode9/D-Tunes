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
    document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax${isSecure ? '; Secure' : ''}`;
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
  const OAUTH_STATE_STORAGE_KEY = 'dverse_oauth_state';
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
    } catch (e) {
      console.warn('[DVerse] Failed to persist auth tokens:', e);
    }
  }

  function readPersistedTokens() {
    // 1. Try single-origin localStorage caches
    try {
      const raw = localStorage.getItem(DVERSE_SESSION_CACHE) || localStorage.getItem(DVERSE_TOKENS_COOKIE);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.refresh_token) return parsed;
      }
    } catch (_) {}

    // 2. Try sessionStorage
    try {
      const raw = sessionStorage.getItem(DVERSE_SESSION_CACHE);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.refresh_token) return parsed;
      }
    } catch (_) {}

    // 3. Fallback: check Supabase persisted auth token in single-origin localStorage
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
            setCurrentSession(data.session);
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
          setCurrentSession(refreshed.session);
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

  const ready = Boolean(window.supabase && SUPABASE_ANON_KEY);
  const client = ready ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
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

  function deterministicUuid(seed) {
    const input = String(seed || '');
    const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
    const bytes = new Uint8Array(16);
    for (let s = 0; s < 4; s++) {
      let h = seeds[s] >>> 0;
      for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      // Final avalanche mix
      h ^= h >>> 16;
      h = Math.imul(h, 0x7feb352d) >>> 0;
      h ^= h >>> 15;
      h = Math.imul(h, 0x846ca68b) >>> 0;
      h ^= h >>> 16;
      bytes[s * 4] = (h >>> 24) & 0xff;
      bytes[s * 4 + 1] = (h >>> 16) & 0xff;
      bytes[s * 4 + 2] = (h >>> 8) & 0xff;
      bytes[s * 4 + 3] = h & 0xff;
    }
    // RFC 4122 version 5 and variant 10xx
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  const DEFAULT_BATCH_CHUNK_SIZE = 100;

  function chunkArray(items, chunkSize = DEFAULT_BATCH_CHUNK_SIZE) {
    const size = Math.max(1, Number(chunkSize) || DEFAULT_BATCH_CHUNK_SIZE);
    const list = Array.isArray(items) ? items : [];
    const chunks = [];
    for (let i = 0; i < list.length; i += size) {
      chunks.push(list.slice(i, i + size));
    }
    return chunks;
  }
  let portalSessionPromise = null;
  let currentSession = null;
  let checkedUrlHandoff = false;
  const registeredTrackIds = new Set();
  let registeredTrackSessionUserId = null;

  function clearRegisteredTrackIds() {
    registeredTrackIds.clear();
    registeredTrackSessionUserId = null;
  }

  function syncRegisteredTrackSessionUser(userId) {
    const nextUserId = userId ? String(userId) : null;
    if (!nextUserId) {
      clearRegisteredTrackIds();
      return;
    }
    if (registeredTrackSessionUserId && registeredTrackSessionUserId !== nextUserId) {
      clearRegisteredTrackIds();
    }
    registeredTrackSessionUserId = nextUserId;
  }

  function markRegisteredTrackIds(ids = [], userId = null) {
    const effectiveUserId = userId || currentSession?.user?.id || null;
    if (effectiveUserId) {
      syncRegisteredTrackSessionUser(effectiveUserId);
    }
    if (!ids || typeof ids[Symbol.iterator] !== 'function') return;
    for (const entry of ids) {
      const id = String(entry ?? '').trim();
      if (id) registeredTrackIds.add(id);
    }
  }

  function setCurrentSession(nextSession) {
    syncRegisteredTrackSessionUser(nextSession?.user?.id || null);
    currentSession = nextSession || null;
  }

  // Purge any legacy sticky desktop auth session flag to prevent web sign-in hijacking
  try {
    sessionStorage.removeItem('dverse_desktop_auth');
  } catch (_) {}

  // Purge any bloated legacy auth/verifier cookies and legacy cross-subdomain dverse_auth_tokens cookie
  try {
    if (typeof document !== 'undefined' && document.cookie) {
      document.cookie.split(';').forEach(c => {
        const name = c.split('=')[0].trim();
        if (name && (name === DVERSE_TOKENS_COOKIE || name.includes('code-verifier') || name.startsWith('sb-') || name.includes('supabase-auth-token'))) {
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
    const desktopNonce = searchParams.get('nonce') || hashParams.get('nonce') || '';
    const isAndroid = /Android/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');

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

    const allParams = new URLSearchParams();
    if (code) allParams.set('code', code);
    if (accessToken) allParams.set('access_token', accessToken);
    if (refreshToken) allParams.set('refresh_token', refreshToken);
    if (dverseSession) allParams.set('dverse_session', dverseSession);
    const expiresIn = hashParams.get('expires_in') || searchParams.get('expires_in');
    if (expiresIn) allParams.set('expires_in', expiresIn);
    const tokenType = hashParams.get('token_type') || searchParams.get('token_type');
    if (tokenType) allParams.set('token_type', tokenType);
    const stateParam = searchParams.get('state') || hashParams.get('state');
    if (stateParam) allParams.set('state', stateParam);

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

    // 2. Post to loopback server on port 49200 (only when an active desktop login nonce is present)
    if (desktopNonce && (code || (accessToken && refreshToken))) {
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
        if (stateParam) payload.state = stateParam;
        fetch('http://127.0.0.1:49200/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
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

  function stripUnsolicitedUrlAuthParams() {
    if (checkedUrlHandoff || typeof window === 'undefined' || !window.location) return;
    checkedUrlHandoff = true;

    if (window.__STOP_DVERSE_WEB_APP__) {
      return;
    }

    const forbiddenParams = [
      'dverse_session',
      'access_token',
      'refresh_token',
      'expires_in',
      'token_type',
      'provider_token',
      'provider_refresh_token'
    ];

    let changed = false;
    const searchParams = new URLSearchParams(window.location.search || '');
    for (const key of forbiddenParams) {
      if (searchParams.has(key)) {
        searchParams.delete(key);
        changed = true;
      }
    }

    let nextHash = window.location.hash || '';
    const hashText = nextHash ? nextHash.slice(1) : '';
    if (hashText && forbiddenParams.some((key) => hashText.includes(`${key}=`))) {
      const hashQuery = hashText.startsWith('?') ? hashText.slice(1) : hashText;
      const hashParams = new URLSearchParams(hashQuery);
      let hashChanged = false;
      for (const key of forbiddenParams) {
        if (hashParams.has(key)) {
          hashParams.delete(key);
          hashChanged = true;
        }
      }
      if (hashChanged) {
        const cleanHash = hashParams.toString();
        nextHash = cleanHash ? `#${cleanHash}` : '';
        changed = true;
      }
    }

    if (changed) {
      const cleanSearch = searchParams.toString();
      const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${nextHash}`;
      try { window.history.replaceState({}, document.title, cleanUrl); } catch (_) {}
    }
  }

  async function restoreSessionFromHandoff(sessionProbeCache = null) {
    if (!client) return null;

    // 1. Strip any unsolicited raw token parameters from URL without adopting them
    stripUnsolicitedUrlAuthParams();

    // 2. Check if client already has an active valid session before doing any code exchange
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
          setCurrentSession(existingData.session);
          if (client?.rest?.headers && currentSession?.access_token) {
            client.rest.headers['Authorization'] = `Bearer ${currentSession.access_token}`;
          }
          // Clean URL if code/state parameters are present so we never re-exchange or overwrite an active session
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
          setCurrentSession(null);
          try { universalStorage.removeItem('dverse_session_cache'); } catch (_) {}
        }
      }
    } catch (_) {}

    // 3. Check for PKCE authorization code exchange (?code=...&state=...)
    const searchParams = new URLSearchParams(window.location.search);
    const code = searchParams.get('code');
    if (code && typeof client.auth.exchangeCodeForSession === 'function') {
      const isDesktopAuth = searchParams.get('desktop_auth') === '1';
      if (isDesktopAuth) {
        // Handled directly by checkImmediateDesktopAuthHandoff() and Electron mainWindow
        return null;
      }

      const returnedState = searchParams.get('state');
      let expectedState = null;
      try {
        expectedState = sessionStorage.getItem(OAUTH_STATE_STORAGE_KEY);
        sessionStorage.removeItem(OAUTH_STATE_STORAGE_KEY);
      } catch (_) {}

      const cleanCodeParamsFromUrl = () => {
        searchParams.delete('code');
        searchParams.delete('state');
        const cleanSearch = searchParams.toString();
        try {
          window.history.replaceState({}, document.title, `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`);
        } catch (_) {}
      };

      if (!expectedState || !returnedState || expectedState !== returnedState) {
        console.warn('[DVerse] Rejected PKCE callback with missing or mismatched state verifier.');
        cleanCodeParamsFromUrl();
        return null;
      }

      try {
        const { data, error } = await client.auth.exchangeCodeForSession(code);
        // Always clean code and state from URL after exchange attempt to avoid infinite retry loops
        cleanCodeParamsFromUrl();

        if (!error && data?.session) {
          setCurrentSession(data.session);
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
        cleanCodeParamsFromUrl();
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
      persistTokens(handedOffSession);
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
          setCurrentSession(data.session);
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

  
  function notifyDesktopAppIfRunning(session, nonce, stateParam) {
    if (!session || !nonce || typeof window === 'undefined' || window.electronAPI) return;
    try {
      const payload = {
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: session.expires_in,
        token_type: session.token_type,
        nonce
      };
      if (stateParam) payload.state = stateParam;
      fetch('http://127.0.0.1:49200/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).catch(() => {});
    } catch (_) {}
  }

  function handleDesktopHandoffIfRequested(session) {
    if (!session || typeof window === 'undefined' || window.electronAPI) return;

    const searchParams = new URLSearchParams(window.location.search);
    const hashText = window.location.hash ? window.location.hash.slice(1) : '';
    const hashParams = new URLSearchParams(hashText.startsWith('?') ? hashText.slice(1) : hashText);
    const isDesktopAuth = searchParams.get('desktop_auth') === '1' || hashParams.get('desktop_auth') === '1';
    const desktopNonce = searchParams.get('nonce') || hashParams.get('nonce') || '';
    const isAndroid = /Android/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');
    if (!isDesktopAuth) return;

    const stateParam = searchParams.get('state') || hashParams.get('state');

    try { sessionStorage.removeItem('dverse_desktop_auth'); } catch (_) {}

    try {
      searchParams.delete('desktop_auth');
      searchParams.delete('nonce');
      const cleanSearch = searchParams.toString();
      const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, document.title, cleanUrl);
    } catch (_) {}

    // 1. Notify desktop app via loopback server on port 49200 (when nonce is present)
    notifyDesktopAppIfRunning(session, desktopNonce, stateParam);

    // 2. Build deep link URLs
    const deepLinkParams = new URLSearchParams();
    deepLinkParams.set('access_token', session.access_token);
    deepLinkParams.set('refresh_token', session.refresh_token);
    if (stateParam) deepLinkParams.set('state', stateParam);
    const qs = deepLinkParams.toString();
    const deepLinkUrl = `dtunes://auth?${qs}`;
    const intentUrl = `intent://auth?${qs}#Intent;scheme=dtunes;package=com.dcode9.dtunes;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end`;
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
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999999;background:rgba(9,9,11,0.94);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);display:flex;align-items:center;justify-content:center;padding:1.5rem;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#f4f4f5;cursor:pointer;';

    overlay.innerHTML = `
      <div style="background:rgba(24,24,30,0.96);border:1px solid rgba(255,255,255,0.14);border-radius:1.5rem;padding:2.5rem 2.25rem;max-width:440px;width:100%;text-align:center;box-shadow:0 25px 50px -12px rgba(0,0,0,0.7);cursor:default;">
        <div style="width:60px;height:60px;border-radius:50%;background:rgba(34,211,238,0.15);color:#22d3ee;display:inline-flex;align-items:center;justify-content:center;font-size:30px;margin-bottom:1.25rem;border:1px solid rgba(34,211,238,0.3);">✓</div>
        <h2 style="font-size:1.4rem;font-weight:700;margin:0 0 0.5rem;color:#ffffff;">Signed In Successfully</h2>
        <p style="color:#a1a1aa;font-size:0.95rem;margin:0 0 1.75rem;line-height:1.5;">
          Redirecting back to your <strong>D'Tunes app</strong>. Your library, playlists, and history are now syncing...
        </p>
        <div style="display:flex;flex-direction:column;gap:0.75rem;">
          <a id="dtunes-open-app-btn" href="${primaryUrl}" style="display:block;background:#22d3ee;color:#09090b;font-weight:700;font-size:0.95rem;padding:0.8rem 1.5rem;border-radius:9999px;text-decoration:none;box-shadow:0 4px 20px rgba(34,211,238,0.35);cursor:pointer;">Open D'Tunes App</a>
          <button id="dtunes-dismiss-handoff-btn" style="background:transparent;color:var(--faint, #8b919d);border:none;font-size:0.85rem;cursor:pointer;padding:0.5rem;">Continue in Web Player</button>
        </div>
      </div>
    `;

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

    setTimeout(() => {
      try { window.close(); } catch (_) {}
    }, 4000);
  }

  function syncSessionToPortal(session) {
    if (!session?.access_token || !session?.refresh_token) return;
    persistTokens(session);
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
          setCurrentSession({
            access_token: persisted.access_token || '',
            refresh_token: persisted.refresh_token || '',
            expires_at: persisted.expires_at || null,
            user: { id: persisted.user_id, email: persisted.email || null }
          });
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
          setCurrentSession(session);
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
      if (event === 'INITIAL_SESSION' && !session && (activeGetSessionPromise || readPersistedTokens())) {
        return;
      }
      setCurrentSession(session || null);
      if (session && client?.rest?.headers && session.access_token) {
        client.rest.headers['Authorization'] = `Bearer ${session.access_token}`;
      }
      if (session && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')) {
        persistTokens(session);
        syncSessionToPortal(session);
        handleDesktopHandoffIfRequested(session);
      }
      if (event === 'SIGNED_OUT') {
        setCurrentSession(null);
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
          if (window.electronAPI && typeof window.electronAPI.startGoogleLogin === 'function') {
            await window.electronAPI.startGoogleLogin(data.url);
            return;
          } else if (window.electronAPI && typeof window.electronAPI.openExternalUrl === 'function') {
            await window.electronAPI.openExternalUrl(data.url);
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
        const oauthState = newUuid();
        try { sessionStorage.setItem(OAUTH_STATE_STORAGE_KEY, oauthState); } catch (_) {}
        const redirectUrl = `${window.location.origin}${window.location.pathname}?state=${encodeURIComponent(oauthState)}`;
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
    disableGoogleAutoSelect();
    clearRegisteredTrackIds();
    if (!client) return;
    isExplicitSignOut = true;
    clearPersistedTokens();
    universalStorage.clear();
    setCurrentSession(null);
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

  // Normalizes a song coming from either client (web player item or Android
  // `dtunes_tracks` row) before it is written to the shared D'Verse tables.
  function normalizeTrack(song) {
    const id = String(typeof song === 'object' ? (song?.id ?? song?.track_id ?? song?.trackId ?? '') : (song || ''));
    const durationMsRaw = Number(song?.duration_ms ?? song?.durationMs);
    const durationRaw = Number(song?.duration ?? song?.durationSec);
    const durationMs = Number.isFinite(durationMsRaw) && durationMsRaw > 0
      ? durationMsRaw
      : (Number.isFinite(durationRaw) && durationRaw > 0
        ? (durationRaw > 100000 ? durationRaw : durationRaw * 1000)
        : null);
    return {
      id,
      title: song?.title || song?.name || song?.track_name || 'Unknown Track',
      artist: song?.artist || song?.artists || song?.artist_name || null,
      album: song?.album || song?.album_name || null,
      duration_ms: durationMs,
      artwork_url: song?.img || song?.artwork_url || song?.artworkUrl || song?.image || null,
      source: song?.source || 'jiosaavn',
      metadata: typeof song === 'object' ? song : {}
    };
  }

  function songFromTrack(track, fallbackId = null) {
    const t = Array.isArray(track) ? track[0] : track;
    const effectiveId = String(t?.id || fallbackId || '');
    if (!effectiveId) return null;
    if (!t) {
      return {
        id: effectiveId,
        name: 'Track ' + effectiveId,
        title: 'Track ' + effectiveId,
        artist: '',
        album: '',
        img: 'DTunes.svg',
        source: 'jiosaavn'
      };
    }
    if (t.id) {
      markRegisteredTrackIds([t.id]);
    }
    const meta = (t.metadata && typeof t.metadata === 'object' && !Array.isArray(t.metadata))
      ? t.metadata
      : {};
    const safeAlbum = typeof meta.album === 'string' ? meta.album : '';
    const safeLanguage = typeof meta.language === 'string' ? meta.language : '';
    const rawYear = meta.year;
    const yearNum = (rawYear !== undefined && rawYear !== null && rawYear !== '') ? Number(rawYear) : NaN;
    const safeYear = Number.isFinite(yearNum) && yearNum > 0 ? Math.trunc(yearNum) : undefined;
    const rawMetaDuration = Number(meta.duration);
    const safeMetaDuration = Number.isFinite(rawMetaDuration) && rawMetaDuration > 0 ? rawMetaDuration : undefined;
    const duration = (t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined)
      ?? safeMetaDuration
      ?? (t.duration || undefined);

    const song = {
      id: effectiveId,
      name: t.title || t.name || 'Unknown Track',
      title: t.title || t.name || 'Unknown Track',
      artist: t.artist || t.artists || '',
      album: t.album || safeAlbum || '',
      duration,
      img: t.artwork_url || t.img || 'DTunes.svg',
      source: t.source || 'jiosaavn'
    };
    if (safeLanguage) song.language = safeLanguage;
    if (safeYear !== undefined) song.year = safeYear;
    return song;
  }

  const TRACK_REGISTER_ENDPOINT = (typeof window !== 'undefined' && window.DVERSE_TRACK_REGISTER_ENDPOINT)
    || '/api/catalog/tracks/register';

  async function registerCatalogTracks(trackIds = []) {
    if (!Array.isArray(trackIds) || !trackIds.length) return { ok: true, registeredIds: [] };
    if (currentSession?.user?.id) {
      syncRegisteredTrackSessionUser(currentSession.user.id);
    }
    const uniqueIds = [];
    const seen = new Set();
    for (const rawId of trackIds) {
      const id = String(rawId ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      uniqueIds.push(id);
    }
    if (!uniqueIds.length) return { ok: true, registeredIds: [] };

    const alreadyRegistered = [];
    const pendingIds = [];
    for (const id of uniqueIds) {
      if (registeredTrackIds.has(id)) {
        alreadyRegistered.push(id);
      } else {
        pendingIds.push(id);
      }
    }
    if (!pendingIds.length) {
      return { ok: true, registeredIds: alreadyRegistered };
    }

    if (typeof fetch !== 'function') return { ok: false, error: 'fetch unavailable' };
    let accessToken = currentSession?.access_token || null;
    let activeUserId = currentSession?.user?.id || null;
    if (!accessToken && client?.auth?.getSession) {
      try {
        const { data } = await client.auth.getSession();
        if (data?.session) {
          setCurrentSession(data.session);
          accessToken = data.session.access_token || null;
          activeUserId = data.session.user?.id || null;
        }
      } catch (_) {}
    }
    if (!accessToken) {
      console.warn('[DVerse] Skipping catalog track registration: missing access token');
      return { ok: false, error: 'Unauthorized' };
    }
    try {
      const response = await fetch(TRACK_REGISTER_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({ trackIds: pendingIds })
      });
      if (!response || !response.ok) {
        const status = response ? response.status : 'network';
        console.warn('[DVerse] Catalog track registration warning:', `HTTP ${status}`);
        return { ok: false, status };
      }
      const data = await response.json().catch(() => ({ ok: true }));
      if (!data || data.ok !== false) {
        const confirmed = Array.isArray(data?.registeredIds) ? data.registeredIds : pendingIds;
        markRegisteredTrackIds(confirmed, activeUserId);
        const mergedRegistered = Array.from(new Set([...alreadyRegistered, ...confirmed]));
        return { ...(data || { ok: true }), ok: true, registeredIds: mergedRegistered };
      }
      return data;
    } catch (err) {
      console.warn('[DVerse] Catalog track registration failed:', err);
      return { ok: false, error: err?.message || 'Registration failed' };
    }
  }

  async function upsertTrack(song) {
    if (!client || !song) return null;
    const track = normalizeTrack(song);
    if (!track.id) return null;
    if (currentSession?.user?.id) {
      syncRegisteredTrackSessionUser(currentSession.user.id);
    }
    if (!registeredTrackIds.has(track.id)) {
      await registerCatalogTracks([track.id]);
    }
    return track;
  }

  async function upsertTracksBatch(songs = [], options = {}) {
    if (!client || !Array.isArray(songs) || !songs.length) return [];
    if (currentSession?.user?.id) {
      syncRegisteredTrackSessionUser(currentSession.user.id);
    }
    const chunkSize = options?.chunkSize || DEFAULT_BATCH_CHUNK_SIZE;
    const byId = new Map();
    for (const song of songs) {
      if (!song) continue;
      const track = normalizeTrack(song);
      if (!track.id) continue;
      const existing = byId.get(track.id);
      if (!existing || (existing.title === 'Unknown Track' && track.title !== 'Unknown Track')) {
        byId.set(track.id, track);
      }
    }
    const tracks = Array.from(byId.values());
    if (!tracks.length) return [];
    const unregisteredIds = tracks
      .map((t) => t.id)
      .filter((id) => !registeredTrackIds.has(id));
    for (const chunk of chunkArray(unregisteredIds, chunkSize)) {
      await registerCatalogTracks(chunk);
    }
    return tracks;
  }

  async function recordPlaysBatch(entries = [], options = {}) {
    if (!client || !Array.isArray(entries) || !entries.length) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    const chunkSize = options?.chunkSize || DEFAULT_BATCH_CHUNK_SIZE;
    const normalizedEntries = entries
      .map((entry) => {
        if (entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'song')) {
          return { song: entry.song, context: entry.context || {} };
        }
        return { song: entry, context: {} };
      })
      .filter((entry) => entry.song);
    if (!normalizedEntries.length) return [];
    if (!options?.skipTrackUpsert) {
      await upsertTracksBatch(normalizedEntries.map((entry) => entry.song), { chunkSize });
    }
    const nowMs = Date.now();
    const seenEventIds = new Set();
    const rows = [];
    normalizedEntries.forEach(({ song, context }, idx) => {
      const track = normalizeTrack(song);
      const trackId = track?.id || String(song?.id || song || '');
      if (!trackId) return;
      const fallbackMs = nowMs - (normalizedEntries.length - 1 - idx) * 1000;
      const parsedEnd = normalizeTimestamp(context.ended_at || context.played_at || song?.played_at || song?.playedAt)
        || { iso: new Date(fallbackMs).toISOString(), ms: fallbackMs };
      const endedAt = parsedEnd.iso;
      const rawDur = context.duration_ms ?? context.durationMs ?? song?.listenedDurationMs ?? null;
      const durationMs = Number.isFinite(Number(rawDur)) && Number(rawDur) >= 0 ? Math.round(Number(rawDur)) : null;
      const parsedStart = normalizeTimestamp(context.started_at);
      const startedAt = parsedStart
        ? parsedStart.iso
        : (durationMs ? new Date(Math.max(0, parsedEnd.ms - durationMs)).toISOString() : null);
      const clientEventId = context.client_event_id || newUuid();
      if (seenEventIds.has(clientEventId)) return;
      seenEventIds.add(clientEventId);
      rows.push({
        user_id: session.user.id,
        track_id: trackId,
        played_at: endedAt,
        duration_ms: durationMs,
        started_at: startedAt,
        ended_at: endedAt,
        client: 'dtunes-web',
        context: { source: 'dtunes-web', ...context },
        client_event_id: clientEventId
      });
    });
    for (const chunk of chunkArray(rows, chunkSize)) {
      try {
        const { error } = await client
          .from('dtunes_history')
          .upsert(chunk, { onConflict: 'client_event_id', ignoreDuplicates: true });
        if (error) console.warn('[DVerse] recordPlaysBatch error:', error.message);
      } catch (err) {
        console.warn('[DVerse] recordPlaysBatch failed:', err);
      }
    }
    return rows;
  }

  async function setLikedBatch(songs = [], options = {}) {
    if (!client || !Array.isArray(songs) || !songs.length) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    const chunkSize = options?.chunkSize || DEFAULT_BATCH_CHUNK_SIZE;
    if (!options?.skipTrackUpsert) {
      await upsertTracksBatch(songs, { chunkSize });
    }
    const seen = new Set();
    const rows = [];
    for (const song of songs) {
      const trackId = normalizeTrack(song)?.id;
      if (!trackId || seen.has(trackId)) continue;
      seen.add(trackId);
      rows.push({ user_id: session.user.id, track_id: trackId });
    }
    for (const chunk of chunkArray(rows, chunkSize)) {
      const { error } = await client
        .from('dtunes_likes')
        .upsert(chunk, { onConflict: 'user_id,track_id', ignoreDuplicates: true });
      if (error) console.warn('[DVerse] setLikedBatch error:', error.message);
    }
    return rows;
  }

  async function setDislikedBatch(songs = [], options = {}) {
    if (!client || !Array.isArray(songs) || !songs.length) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    const chunkSize = options?.chunkSize || DEFAULT_BATCH_CHUNK_SIZE;
    if (!options?.skipTrackUpsert) {
      await upsertTracksBatch(songs, { chunkSize });
    }
    const seen = new Set();
    const rows = [];
    for (const song of songs) {
      const trackId = normalizeTrack(song)?.id;
      if (!trackId || seen.has(trackId)) continue;
      seen.add(trackId);
      rows.push({ user_id: session.user.id, track_id: trackId });
    }
    for (const chunk of chunkArray(rows, chunkSize)) {
      const { error } = await client
        .from('dtunes_dislikes')
        .upsert(chunk, { onConflict: 'user_id,track_id', ignoreDuplicates: true });
      if (error) console.warn('[DVerse] setDislikedBatch error:', error.message);
    }
    return rows;
  }

  async function setLibraryBatch(songs = [], options = {}) {
    if (!client || !Array.isArray(songs) || !songs.length) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    const chunkSize = options?.chunkSize || DEFAULT_BATCH_CHUNK_SIZE;
    if (!options?.skipTrackUpsert) {
      await upsertTracksBatch(songs, { chunkSize });
    }
    const seen = new Set();
    const rows = [];
    for (const song of songs) {
      const trackId = normalizeTrack(song)?.id;
      if (!trackId || seen.has(trackId)) continue;
      seen.add(trackId);
      rows.push({ user_id: session.user.id, track_id: trackId });
    }
    for (const chunk of chunkArray(rows, chunkSize)) {
      const { error } = await client
        .from('dtunes_library')
        .upsert(chunk, { onConflict: 'user_id,track_id', ignoreDuplicates: true });
      if (error) console.warn('[DVerse] setLibraryBatch error:', error.message);
    }
    return rows;
  }

  async function recordPlay(song, context = {}) {
    if (!client || !song) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const track = await upsertTrack(song);
    const parsedEnd = normalizeTimestamp(context.ended_at || context.played_at || song?.played_at || song?.playedAt)
      || { iso: new Date().toISOString(), ms: Date.now() };
    const endedAt = parsedEnd.iso;
    const rawDur = context.duration_ms ?? context.durationMs ?? null;
    const durationMs = Number.isFinite(Number(rawDur)) && Number(rawDur) >= 0 ? Math.round(Number(rawDur)) : null;
    const parsedStart = normalizeTimestamp(context.started_at);
    const startedAt = parsedStart
      ? parsedStart.iso
      : (durationMs ? new Date(Math.max(0, parsedEnd.ms - durationMs)).toISOString() : null);
    try {
      const { error } = await client.from('dtunes_history').upsert({
        user_id: session.user.id,
        track_id: track?.id || String(song.id || song),
        played_at: endedAt,
        duration_ms: durationMs,
        started_at: startedAt,
        ended_at: endedAt,
        client: 'dtunes-web',
        context: { source: 'dtunes-web', ...context },
        client_event_id: context.client_event_id || newUuid()
      }, { onConflict: 'client_event_id', ignoreDuplicates: true });
      if (error) console.warn('[DVerse] recordPlay error:', error.message);
    } catch (err) {
      console.warn('[DVerse] recordPlay failed:', err);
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
        .select('played_at, started_at, ended_at, duration_ms, track_id, context, dtunes_tracks(*)')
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
    if (!client || !song) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const track = await upsertTrack(song);
    const trackId = track?.id || String(song.id || song);
    const query = client.from('dtunes_likes');
    const { error } = liked
      ? await query.upsert({ user_id: session.user.id, track_id: trackId })
      : await query.delete().eq('user_id', session.user.id).eq('track_id', trackId);
    if (error) console.warn('[DVerse] setLiked error:', error.message);
  }

  async function listLikes() {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const { data, error } = await client
        .from('dtunes_likes')
        .select('created_at, track_id, dtunes_tracks(*)')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false });
      if (error) {
        console.warn('[DVerse] listLikes select error:', error.message);
        return [];
      }
      return (data || []).map((row) => songFromTrack(row.dtunes_tracks, row.track_id)).filter(Boolean);
    } catch (err) {
      console.warn('[DVerse] listLikes exception:', err);
      return [];
    }
  }

  async function setDisliked(song, disliked) {
    if (!client || !song) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const track = disliked ? await upsertTrack(song) : normalizeTrack(song);
    const trackId = track?.id || String(song.id || song);
    if (!trackId) return;
    const query = client.from('dtunes_dislikes');
    const { error } = disliked
      ? await query.upsert({ user_id: session.user.id, track_id: trackId })
      : await query.delete().eq('user_id', session.user.id).eq('track_id', trackId);
    if (error) console.warn('[DVerse] setDisliked error:', error.message);
  }

  async function listDislikedTracks() {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const { data, error } = await client
        .from('dtunes_dislikes')
        .select('created_at, track_id, dtunes_tracks(*)')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false });
      if (error) {
        console.warn('[DVerse] listDislikedTracks select error:', error.message);
        return [];
      }
      return (data || []).map((row) => songFromTrack(row.dtunes_tracks, row.track_id)).filter(Boolean);
    } catch (err) {
      console.warn('[DVerse] listDislikedTracks exception:', err);
      return [];
    }
  }

  async function clearDislikedTracks() {
    if (!client) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    try {
      const { error } = await client
        .from('dtunes_dislikes')
        .delete()
        .eq('user_id', session.user.id);
      if (error) console.warn('[DVerse] clearDislikedTracks error:', error.message);
    } catch (err) {
      console.warn('[DVerse] clearDislikedTracks exception:', err);
    }
  }

  async function setLibrary(song, inLibrary) {
    if (!client || !song) return;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return;
    const track = await upsertTrack(song);
    const trackId = track?.id || String(song.id || song);
    const query = client.from('dtunes_library');
    const { error } = inLibrary
      ? await query.upsert({ user_id: session.user.id, track_id: trackId })
      : await query.delete().eq('user_id', session.user.id).eq('track_id', trackId);
    if (error) console.warn('[DVerse] setLibrary error:', error.message);
  }

  async function listLibrary() {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const { data, error } = await client
        .from('dtunes_library')
        .select('created_at, track_id, dtunes_tracks(*)')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false });
      if (error) {
        console.warn('[DVerse] listLibrary select error:', error.message);
        return [];
      }
      return (data || []).map((row) => songFromTrack(row.dtunes_tracks, row.track_id)).filter(Boolean);
    } catch (err) {
      console.warn('[DVerse] listLibrary exception:', err);
      return [];
    }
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
        .select('id, query, searched_at, track_id, dtunes_tracks(*)')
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
        .select('id, searched_at, query, track_id, dtunes_tracks(*)')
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
        const queryText = idOrTarget.query ? String(idOrTarget.query).trim() : null;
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
        if (!trackId && queryText) {
          const { error } = await client
            .from('dtunes_search_history')
            .delete()
            .eq('user_id', session.user.id)
            .is('track_id', null)
            .eq('query', queryText);
          if (error) console.warn('[DVerse] deleteRecentSearch(query) error:', error.message);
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

  async function listPlaylists() {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session?.user?.id) return [];
    try {
      const { data, error } = await client
        .from('dtunes_playlists')
        .select('*, dtunes_playlist_items(position, track_id, dtunes_tracks(*))')
        .eq('user_id', session.user.id)
        .order('updated_at', { ascending: false });
      if (error) {
        console.warn('[DVerse] listPlaylists select error:', error.message);
        return [];
      }
      return (data || []).map((playlist) => ({
        ...playlist,
        songs: (playlist.dtunes_playlist_items || [])
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
          .map((item) => songFromTrack(item.dtunes_tracks, item.track_id))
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

  function dedupeSongsById(songs = []) {
    const seen = new Set();
    const result = [];
    for (const song of (songs || [])) {
      if (!song) continue;
      const id = String(song.id ?? song.track_id ?? song.trackId ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push(song);
    }
    return result;
  }

  async function savePlaylist(name, songs = [], style = null, options = null) {
    const session = currentSession || await getSession();
    if (!client || !session || !name) return null;
    const uniqueSongs = dedupeSongsById(songs);
    const tracks = uniqueSongs.map(normalizeTrack).filter((t) => t && t.id);
    const rpcParams = {
      p_name: name,
      p_tracks: tracks,
      p_style: (style && typeof style === 'object') ? style : null
    };
    if (options?.existing?.id) {
      rpcParams.p_playlist_id = options.existing.id;
    }
    const { data, error } = await client.rpc('save_playlist_atomic', rpcParams);
    if (error) throw error;
    return data;
  }

  async function savePlaylistsBatch(playlists = [], options = {}) {
    const session = currentSession || await getSession();
    if (!client || !session || !Array.isArray(playlists) || !playlists.length) return [];
    const chunkSize = options?.chunkSize || DEFAULT_BATCH_CHUNK_SIZE;
    const nowIso = new Date().toISOString();
    const prepared = [];
    for (const entry of playlists) {
      if (!entry?.name) continue;
      const hasExisting = Object.prototype.hasOwnProperty.call(entry, 'existing');
      const existing = hasExisting ? entry.existing : await findPlaylistByName(entry.name);
      const seenSongIds = new Set();
      const normalizedSongs = (entry.songs || []).filter((song) => {
        const id = song && song.id ? String(song.id) : '';
        if (!id || seenSongIds.has(id)) return false;
        seenSongIds.add(id);
        return true;
      });
      const style = (entry.style && typeof entry.style === 'object')
        ? entry.style
        : (existing?.style && typeof existing.style === 'object' ? existing.style : {});
      prepared.push({ name: entry.name, songs: normalizedSongs, style, existing: existing || null });
    }
    if (!prepared.length) return [];

    if (!options?.skipTrackUpsert) {
      const allSongs = prepared.flatMap((entry) => entry.songs);
      if (allSongs.length) {
        await upsertTracksBatch(allSongs, { chunkSize });
      }
    }

    const newEntries = prepared.filter((entry) => !entry.existing?.id);
    const existingEntries = prepared.filter((entry) => Boolean(entry.existing?.id));
    const savedByName = new Map();
    const playlistOps = [];

    if (newEntries.length) {
      playlistOps.push((async () => {
        const newRows = newEntries.map((entry) => ({
          user_id: session.user.id,
          name: entry.name,
          style: entry.style,
          updated_at: nowIso
        }));
        const { data, error } = await client.from('dtunes_playlists').insert(newRows).select();
        if (error) throw error;
        (data || []).forEach((pl) => {
          if (pl?.name) savedByName.set(pl.name, pl);
        });
      })());
    }

    if (existingEntries.length) {
      playlistOps.push((async () => {
        const existingRows = existingEntries.map((entry) => ({
          id: entry.existing.id,
          user_id: session.user.id,
          name: entry.name,
          style: entry.style,
          updated_at: nowIso
        }));
        const { data, error } = await client
          .from('dtunes_playlists')
          .upsert(existingRows, { onConflict: 'id' })
          .select();
        if (error) throw error;
        (data || []).forEach((pl) => {
          if (pl?.name) savedByName.set(pl.name, pl);
        });
      })());

      playlistOps.push((async () => {
        const existingIds = existingEntries.map((entry) => entry.existing.id);
        const { error } = await client
          .from('dtunes_playlist_items')
          .delete()
          .in('playlist_id', existingIds);
        if (error) throw error;
      })());
    }

    await Promise.all(playlistOps);

    const allItemRows = [];
    for (const entry of prepared) {
      const saved = savedByName.get(entry.name) || entry.existing;
      if (!saved?.id) continue;
      entry.songs.forEach((song, index) => {
        allItemRows.push({
          playlist_id: saved.id,
          track_id: String(song.id),
          position: index
        });
      });
    }

    for (const chunk of chunkArray(allItemRows, chunkSize)) {
      const { error: itemError } = await client.from('dtunes_playlist_items').insert(chunk);
      if (itemError) throw itemError;
    }

    return prepared.map((entry) => savedByName.get(entry.name) || entry.existing).filter(Boolean);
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

  function utf8ByteLength(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str).length;
    }
    return str.length * 2;
  }

  function compactSongForKeepalive(song) {
    if (!song || typeof song !== 'object') return song;
    const id = String(song.id ?? song.track_id ?? song.trackId ?? '').trim();
    const title = song.title || song.name || 'Unknown Track';
    const compact = {
      id,
      name: song.name || title,
      title,
      artist: song.artist || song.artists || '',
      album: song.album || '',
      img: song.img || song.artwork_url || '',
      source: song.source || 'jiosaavn'
    };
    if (Number.isFinite(Number(song.duration))) compact.duration = Number(song.duration);
    if (Number.isFinite(Number(song.duration_ms))) compact.duration_ms = Number(song.duration_ms);
    if (typeof song.url === 'string' && song.url.startsWith('http')) compact.url = song.url;
    return compact;
  }

  function buildKeepalivePlaybackBody(track, payload, updatedAt) {
    const MAX_KEEPALIVE_BYTES = 56 * 1024;
    const baseBody = {
      p_track: track,
      p_playback_state: payload,
      p_updated_at: updatedAt
    };
    let serialized = JSON.stringify(baseBody);
    if (utf8ByteLength(serialized) <= MAX_KEEPALIVE_BYTES) return serialized;

    const compactTrack = {
      ...track,
      metadata: compactSongForKeepalive(track.metadata || payload.track)
    };
    const rawQueue = Array.isArray(payload.queue) ? payload.queue : (Array.isArray(payload.q) ? payload.q : []);
    const rawUserQueue = Array.isArray(payload.userQueue) ? payload.userQueue : (Array.isArray(payload.uq) ? payload.uq : []);
    const curIdx = Number.isFinite(Number(payload.idx ?? payload.index)) ? Number(payload.idx ?? payload.index) : 0;

    const buildTrimmedState = (maxQueue, maxUserQueue) => {
      let trimmedQueue = [];
      let adjustedIdx = 0;
      if (maxQueue > 0 && rawQueue.length > 0) {
        const start = Math.max(0, Math.min(curIdx - Math.floor(maxQueue / 2), rawQueue.length - maxQueue));
        trimmedQueue = rawQueue.slice(start, start + maxQueue).map(compactSongForKeepalive);
        adjustedIdx = Math.max(0, Math.min(curIdx - start, trimmedQueue.length - 1));
      }
      const trimmedUserQueue = maxUserQueue > 0
        ? rawUserQueue.slice(0, maxUserQueue).map(compactSongForKeepalive)
        : [];
      return {
        ...payload,
        track: compactSongForKeepalive(payload.track),
        q: trimmedQueue,
        queue: trimmedQueue,
        uq: trimmedUserQueue,
        userQueue: trimmedUserQueue,
        idx: adjustedIdx,
        index: adjustedIdx
      };
    };

    for (const [maxQ, maxUQ] of [[25, 10], [10, 5], [3, 0], [0, 0]]) {
      serialized = JSON.stringify({
        p_track: compactTrack,
        p_playback_state: buildTrimmedState(maxQ, maxUQ),
        p_updated_at: updatedAt
      });
      if (utf8ByteLength(serialized) <= MAX_KEEPALIVE_BYTES) return serialized;
    }

    return JSON.stringify({
      p_track: { ...compactTrack, metadata: {} },
      p_playback_state: {
        schema: payload.schema || 2,
        track: compactSongForKeepalive(payload.track),
        time: payload.time ?? 0,
        positionMs: payload.positionMs ?? 0,
        playing: Boolean(payload.playing ?? payload.isPlaying),
        isPlaying: Boolean(payload.isPlaying ?? payload.playing),
        repeatMode: payload.repeatMode ?? 0,
        shuffle: Boolean(payload.shuffle),
        updated_at: updatedAt,
        updatedAt,
        origin: payload.origin || 'dtunes-web'
      },
      p_updated_at: updatedAt
    });
  }

  async function savePlaybackState(playbackState = {}, options = null) {
    const session = currentSession || await getSession();
    if (!client || !session || !playbackState?.track?.id) return null;
    const updatedAt = playbackState.updated_at || new Date().toISOString();
    const payload = {
      ...playbackState,
      updated_at: updatedAt
    };
    const track = normalizeTrack(payload.track);
    if (!track?.id) return null;
    const { data, error } = await client.rpc('upsert_playback_state_atomic', {
      p_track: track,
      p_playback_state: payload,
      p_updated_at: updatedAt
    });
    if (error) throw error;
    return data;
  }

  function savePlaybackStateFast(playbackState = {}) {
    if (!client || !currentSession?.access_token || !playbackState?.track?.id) return false;
    const updatedAt = playbackState.updated_at || new Date().toISOString();
    const payload = {
      ...playbackState,
      updated_at: updatedAt
    };
    const track = normalizeTrack(payload.track);
    if (!track?.id) return false;
    const body = buildKeepalivePlaybackBody(track, payload, updatedAt);
    fetch(`${SUPABASE_URL}/rest/v1/rpc/upsert_playback_state_atomic`, {
      method: 'POST',
      keepalive: true,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${currentSession.access_token}`,
        'Content-Type': 'application/json'
      },
      body
    }).catch((error) => console.warn('[DVerse] Fast playback save failed:', error));
    return true;
  }

  async function fetchListeningStats(limit = 20) {
    if (!client) return [];
    const session = currentSession || await getSession();
    if (!session) return [];
    const { data, error } = await client
      .from('dtunes_listening_stats')
      .select('play_count, total_duration_ms, last_played_at, dtunes_tracks(*)')
      .eq('user_id', session.user.id)
      .order('total_duration_ms', { ascending: false })
      .limit(limit);
    if (error) throw error;
    const rows = data || [];
    const hydratedIds = rows
      .map((row) => (Array.isArray(row?.dtunes_tracks) ? row.dtunes_tracks[0]?.id : row?.dtunes_tracks?.id))
      .filter(Boolean);
    if (hydratedIds.length) {
      markRegisteredTrackIds(hydratedIds, session.user.id);
    }
    return rows;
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
          .select('played_at, duration_ms, track_id, dtunes_tracks(*)')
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
        .select('play_count, total_duration_ms, last_played_at, track_id, dtunes_tracks(*)')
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
    const hydratedIds = [];
    for (const row of [...historyRows, ...statsRows]) {
      const trackObj = Array.isArray(row?.dtunes_tracks) ? row.dtunes_tracks[0] : row?.dtunes_tracks;
      if (trackObj?.id) hydratedIds.push(trackObj.id);
    }
    if (hydratedIds.length) {
      markRegisteredTrackIds(hydratedIds, userId);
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

  let _lastLocalPrefWriteAt = 0;
  let _lastLocalPrefLanguage = null;
  let _lastLocalPrefUpdatedAt = null;

  function normalizePreferredLanguage(val) {
    return typeof val === 'string' ? val.trim().toLowerCase() : '';
  }

  function isRecentLocalPreferenceWrite(payload) {
    if (!_lastLocalPrefWriteAt || (Date.now() - _lastLocalPrefWriteAt) >= 10000) return false;
    const row = payload && payload.new ? payload.new : null;
    if (!row) return true;
    const incomingLang = normalizePreferredLanguage(row.preferred_language);
    if (incomingLang === _lastLocalPrefLanguage) return true;
    if (row.updated_at && _lastLocalPrefUpdatedAt && row.updated_at <= _lastLocalPrefUpdatedAt) return true;
    return false;
  }

  function applyRemotePreferenceUpdate(payload) {
    const row = payload && payload.new ? payload.new : null;
    const nextLang = normalizePreferredLanguage(row ? row.preferred_language : '');
    if (window.cloudLibrary && typeof window.cloudLibrary.applyPreferredLanguage === 'function') {
      window.cloudLibrary.applyPreferredLanguage(nextLang, { refreshMixes: true });
      return;
    }
    let prevLang = '';
    try { prevLang = normalizePreferredLanguage(localStorage.getItem('preferredLanguage') || ''); } catch (_) {}
    try {
      if (nextLang) localStorage.setItem('preferredLanguage', nextLang);
      else localStorage.removeItem('preferredLanguage');
    } catch (_) {}
    try {
      const selectEl = typeof document !== 'undefined' ? document.getElementById('preferred-language-select') : null;
      if (selectEl) selectEl.value = nextLang;
    } catch (_) {}
    if (nextLang !== prevLang) {
      if (window.state) {
        window.state.discoverMixes = {};
        window.state.forYouSongs = [];
      }
      try { localStorage.removeItem('dtunes_daily_mixes_cache_v1'); } catch (_) {}
      try { localStorage.removeItem('dtunes_made_for_you_cache'); } catch (_) {}
      if (window.aiHome && typeof window.aiHome.invalidateDailyMixCache === 'function') {
        try { window.aiHome.invalidateDailyMixCache(); } catch (_) {}
      }
      if (window.aiHome && typeof window.aiHome.renderAIHome === 'function') {
        try { Promise.resolve(window.aiHome.renderAIHome(false)).catch(() => {}); } catch (_) {}
      }
    }
  }

  async function getUserPreferences(userId = null) {
    if (!client) return null;
    const session = currentSession || await getSession();
    const effectiveUserId = userId || session?.user?.id;
    if (!effectiveUserId) return null;
    try {
      const { data, error } = await client
        .from('dtunes_user_preferences')
        .select('user_id, preferred_language, updated_at')
        .eq('user_id', effectiveUserId)
        .maybeSingle();
      if (error) {
        console.warn('[DVerse] getUserPreferences select error:', error.message);
        return null;
      }
      return data || null;
    } catch (err) {
      console.warn('[DVerse] getUserPreferences exception:', err);
      return null;
    }
  }

  async function saveUserPreferences(prefs = {}) {
    if (!client) return null;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return null;
    const normalized = normalizePreferredLanguage(prefs.preferred_language ?? prefs.preferredLanguage ?? '');
    const nowIso = new Date().toISOString();
    _lastLocalPrefWriteAt = Date.now();
    _lastLocalPrefLanguage = normalized;
    _lastLocalPrefUpdatedAt = nowIso;
    try {
      const { data, error } = await client
        .from('dtunes_user_preferences')
        .upsert({
          user_id: session.user.id,
          preferred_language: normalized,
          updated_at: nowIso
        }, { onConflict: 'user_id' })
        .select('user_id, preferred_language, updated_at')
        .maybeSingle();
      if (error) {
        console.warn('[DVerse] saveUserPreferences error:', error.message);
        return null;
      }
      return data || { user_id: session.user.id, preferred_language: normalized, updated_at: nowIso };
    } catch (err) {
      console.warn('[DVerse] saveUserPreferences exception:', err);
      return null;
    }
  }

  async function clearDailyMixes() {
    if (!client) return false;
    const session = currentSession || await getSession();
    if (!session?.user?.id) return false;
    try {
      const { error } = await client
        .from('dtunes_daily_mixes')
        .delete()
        .eq('user_id', session.user.id);
      if (error) {
        console.warn('[DVerse] clearDailyMixes error:', error.message);
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[DVerse] clearDailyMixes exception:', err);
      return false;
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
      'dtunes_dislikes',
      'dtunes_playlists',
      'dtunes_playlist_items',
      'dtunes_history',
      'dtunes_daily_mixes',
      'dtunes_user_preferences'
    ];
    const channel = client.channel('dtunes-' + userId);
    tables.forEach((table) => {
      channel.on('postgres_changes', {
        event: '*',
        schema: 'public',
        table,
        filter: 'user_id=eq.' + userId
      }, (payload) => {
        if (table === 'dtunes_user_preferences') {
          if (isRecentLocalPreferenceWrite(payload)) return;
          try { applyRemotePreferenceUpdate(payload); } catch (err) { console.warn('[DVerse] Preference sync failed:', err); }
        }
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
      setDisliked,
      setDislikedBatch,
      listDislikedTracks,
      clearDislikedTracks,
      setLibrary,
      setLibraryBatch,
      listLibrary,
      listPlaylists,
      savePlaylist,
      savePlaylistsBatch,
      deletePlaylist,
      upsertTrack,
      upsertTracksBatch,
      deterministicUuid,
      getPlaybackState,
      savePlaybackState,
      savePlaybackStateFast,
      fetchListeningStats,
      fetchListeningDaily,
      fetchWrappedData,
      fetchProfile,
      updateProfile,
      getUserPreferences,
      saveUserPreferences,
      clearDailyMixes
    }
  };
  window.dispatchEvent(new CustomEvent('dverse:ready', { detail: { configured: ready } }));
})();
