/*
 * musicAuth — attaches the signed-in listener's Supabase access token to the
 * /api/music/* calls, so the server can resolve who is listening instead of
 * trusting a client-supplied id. Signed-out listeners send nothing and keep
 * exactly the old behaviour.
 */
(function () {
  'use strict';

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
    const token = session && session.access_token;
    return typeof token === 'string' && token ? token : '';
  }

  function getUserId() {
    const session = getSession();
    const id = session && session.user && session.user.id;
    return typeof id === 'string' && id ? id : '';
  }

  function withAuth(headers) {
    const next = Object.assign({}, headers || {});
    const token = getAccessToken();
    if (token) next.Authorization = `Bearer ${token}`;
    return next;
  }

  const api = { getSession, getAccessToken, getUserId, withAuth };
  try {
    window.musicAuth = api;
  } catch (_) {}
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
