/*
 * musicAuth — attaches the signed-in listener's Supabase access token to the
 * /api/music/* calls, supports 401 session refresh retries via fetchWithAuth,
 * and exposes sync helpers (getSession, getAccessToken, getUserId, withAuth)
 * so the server can resolve who is listening instead of trusting a
 * client-supplied id. Signed-out listeners send nothing and keep the old behaviour.
 */
(function () {
  let inFlightRefresh = null;

  function normalizeToken(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  function isSessionExpired(session) {
    if (!session || typeof session !== 'object') return false;
    const expiresAt = Number(session.expires_at);
    if (!Number.isFinite(expiresAt) || expiresAt <= 0) return false;
    return expiresAt * 1000 <= Date.now();
  }

  function getSession() {
    try {
      if (typeof window === 'undefined') return null;
      const lib = window.cloudLibrary;
      return (lib && lib.session) || null;
    } catch (_) {
      return null;
    }
  }

  function getAccessToken() {
    const session = getSession();
    const token = normalizeToken(session && session.access_token);
    return token || '';
  }

  function getUserId() {
    const session = getSession();
    const id = session && session.user && session.user.id;
    return typeof id === 'string' && id ? id : '';
  }

  function readCloudLibraryToken() {
    try {
      const session = getSession();
      if (!session) return { token: null, expired: false };
      return {
        token: normalizeToken(session.access_token),
        expired: isSessionExpired(session),
      };
    } catch (_) {
      return { token: null, expired: false };
    }
  }

  function syncCloudLibrarySession(session) {
    if (!session || typeof session !== 'object') return;
    try {
      if (typeof window !== 'undefined' && window.cloudLibrary && typeof window.cloudLibrary === 'object') {
        window.cloudLibrary.session = session;
      }
    } catch (_) {}
  }

  async function resolveAccessToken() {
    const cached = readCloudLibraryToken();
    if (cached.token && !cached.expired) {
      return cached.token;
    }

    try {
      if (typeof window !== 'undefined' && window.dverse && typeof window.dverse.getSession === 'function') {
        const session = await window.dverse.getSession();
        const token = normalizeToken(session && session.access_token);
        if (token) {
          syncCloudLibrarySession(session);
          return token;
        }
      }
    } catch (_) {}

    return cached.token;
  }

  async function runTokenRefresh() {
    if (typeof window === 'undefined' || !window.dverse) return null;

    // 1. Prefer Supabase auth.refreshSession() when available
    try {
      const auth = window.dverse.supabase && window.dverse.supabase.auth;
      if (auth && typeof auth.refreshSession === 'function') {
        const result = await auth.refreshSession();
        const session = result && result.data && result.data.session;
        const token = normalizeToken(session && session.access_token);
        if (token) {
          syncCloudLibrarySession(session);
          return token;
        }
      }
    } catch (_) {}

    // 2. Fallback to explicit dverse.refreshSession() if exposed
    try {
      if (typeof window.dverse.refreshSession === 'function') {
        const session = await window.dverse.refreshSession();
        const resolved = (session && session.data && session.data.session) || session;
        const token = normalizeToken(resolved && resolved.access_token);
        if (token) {
          syncCloudLibrarySession(resolved);
          return token;
        }
      }
    } catch (_) {}

    // 3. Fallback to dverse.getSession()
    try {
      if (typeof window.dverse.getSession === 'function') {
        const session = await window.dverse.getSession();
        const token = normalizeToken(session && session.access_token);
        if (token) {
          syncCloudLibrarySession(session);
          return token;
        }
      }
    } catch (_) {}

    return null;
  }

  async function refreshAccessToken() {
    if (inFlightRefresh) return inFlightRefresh;
    inFlightRefresh = runTokenRefresh().finally(() => {
      inFlightRefresh = null;
    });
    return inFlightRefresh;
  }

  function buildAuthHeaders(baseHeaders = {}, token = null) {
    const out = {};
    if (baseHeaders) {
      if (typeof Headers !== 'undefined' && baseHeaders instanceof Headers) {
        baseHeaders.forEach((value, key) => {
          out[key] = value;
        });
      } else if (typeof baseHeaders === 'object') {
        for (const [key, value] of Object.entries(baseHeaders)) {
          if (value !== undefined) out[key] = value;
        }
      }
    }

    const normalized = normalizeToken(token);
    if (normalized) {
      for (const existingKey of Object.keys(out)) {
        if (existingKey.toLowerCase() === 'authorization') {
          delete out[existingKey];
        }
      }
      out.Authorization = `Bearer ${normalized}`;
    }
    return out;
  }

  function withAuth(headers) {
    return buildAuthHeaders(headers, getAccessToken());
  }

  function resolveFetch(explicitFetch) {
    if (typeof explicitFetch === 'function') return explicitFetch;
    if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
      return window.fetch.bind(window);
    }
    if (typeof fetch === 'function') return fetch;
    return null;
  }

  async function fetchWithAuth(url, init = {}, options = {}) {
    const fetchFn = resolveFetch(options.fetch);
    if (!fetchFn) throw new Error('fetch is not available');

    const token = await resolveAccessToken();
    const initialHeaders = buildAuthHeaders(init && init.headers, token);
    const requestInit = { ...(init || {}), headers: initialHeaders };
    if (typeof options.createSignal === 'function' && !requestInit.signal) {
      requestInit.signal = options.createSignal();
    }

    const response = await fetchFn(url, requestInit);
    if (!response || response.status !== 401 || !token) {
      return response;
    }

    if (requestInit.signal && requestInit.signal.aborted) {
      return response;
    }

    const refreshedToken = await refreshAccessToken();
    if (!refreshedToken || refreshedToken === token) {
      return response;
    }

    const retryHeaders = buildAuthHeaders(init && init.headers, refreshedToken);
    const retryInit = { ...(init || {}), headers: retryHeaders };
    if (typeof options.createSignal === 'function') {
      retryInit.signal = options.createSignal();
    }

    return fetchFn(url, retryInit);
  }

  const api = {
    getSession,
    getAccessToken,
    getUserId,
    withAuth,
    refreshAccessToken,
    buildAuthHeaders,
    fetchWithAuth,
  };

  if (typeof window !== 'undefined') {
    window.musicAuth = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
}());
