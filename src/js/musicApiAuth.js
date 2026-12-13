(function () {
  function isOfflineNow() {
    try {
      if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
        return Boolean(window.__dtunesIsOffline());
      }
    } catch (_) {}
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  function normalizeToken(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  function getCachedCloudToken() {
    try {
      if (typeof window !== 'undefined' && window.cloudLibrary && window.cloudLibrary.session) {
        return normalizeToken(window.cloudLibrary.session.access_token);
      }
    } catch (_) {}
    return null;
  }

  async function getAccessToken() {
    if (isOfflineNow()) {
      return getCachedCloudToken();
    }

    try {
      if (typeof window !== 'undefined' && window.dverse && typeof window.dverse.getSession === 'function') {
        const session = await window.dverse.getSession();
        const token = normalizeToken(session && session.access_token);
        if (token) return token;
      }
    } catch (_) {}

    return getCachedCloudToken();
  }

  async function refreshAccessToken() {
    if (isOfflineNow()) return null;

    try {
      if (typeof window !== 'undefined' && window.dverse) {
        if (typeof window.dverse.refreshSession === 'function') {
          const session = await window.dverse.refreshSession();
          const token = normalizeToken(session && session.access_token);
          if (token) return token;
        } else if (
          window.dverse.supabase &&
          window.dverse.supabase.auth &&
          typeof window.dverse.supabase.auth.refreshSession === 'function'
        ) {
          const refreshed = await window.dverse.supabase.auth.refreshSession();
          const session = refreshed && refreshed.data && refreshed.data.session;
          if (session && window.cloudLibrary) {
            window.cloudLibrary.session = session;
          }
          const token = normalizeToken(session && session.access_token);
          if (token) return token;
        } else if (typeof window.dverse.getSession === 'function') {
          const session = await window.dverse.getSession({ forceRefresh: true });
          const token = normalizeToken(session && session.access_token);
          if (token) return token;
        }
      }
    } catch (_) {}

    return null;
  }

  function cloneHeaders(input) {
    const out = {};
    if (!input) return out;
    if (typeof Headers !== 'undefined' && input instanceof Headers) {
      input.forEach((value, key) => {
        out[key] = value;
      });
      return out;
    }
    if (Array.isArray(input)) {
      for (const entry of input) {
        if (Array.isArray(entry) && entry.length >= 2) {
          out[String(entry[0])] = String(entry[1]);
        }
      }
      return out;
    }
    if (typeof input === 'object') {
      for (const [key, value] of Object.entries(input)) {
        if (value !== undefined && value !== null) {
          out[key] = String(value);
        }
      }
    }
    return out;
  }

  function buildHeaders(baseHeaders, token) {
    const headers = cloneHeaders(baseHeaders);
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'authorization') {
        delete headers[key];
      }
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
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
    const fetchImpl = resolveFetch(options.fetch);
    if (!fetchImpl) {
      throw new Error('Fetch is not available');
    }

    const baseInit = init && typeof init === 'object' ? { ...init } : {};
    const initialToken = await getAccessToken();
    const firstHeaders = buildHeaders(baseInit.headers, initialToken);
    const firstInit = { ...baseInit };
    if (Object.keys(firstHeaders).length > 0) {
      firstInit.headers = firstHeaders;
    } else {
      delete firstInit.headers;
    }

    const response = await fetchImpl(url, firstInit);

    // On HTTP 401 while online, attempt at most one session refresh + retry.
    if (
      response &&
      response.status === 401 &&
      !isOfflineNow() &&
      !(baseInit.signal && baseInit.signal.aborted)
    ) {
      const refreshedToken = await refreshAccessToken();
      if (refreshedToken) {
        const retryHeaders = buildHeaders(baseInit.headers, refreshedToken);
        const retryInit = { ...baseInit, headers: retryHeaders };
        return fetchImpl(url, retryInit);
      }
    }

    return response;
  }

  const api = {
    getAccessToken,
    refreshAccessToken,
    fetchWithAuth,
  };

  if (typeof window !== 'undefined') {
    window.dtunesMusicApi = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
