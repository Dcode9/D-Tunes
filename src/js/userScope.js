/* Per-identity client state.
 *
 * D'Tunes keeps likes, playlists, history and library in localStorage, and
 * localStorage is shared by everyone who signs in on the same browser, so two
 * accounts inherited each other's likes and fed both taste profiles. Every
 * scoped key is now namespaced by the signed-in user id, guests get their own
 * namespace, and the un-prefixed keys that predate this are handed to whichever
 * identity claims them first, so nobody loses saved likes.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.localStorage) return;

  // Keys that belong to a person, not to the device. Device settings
  // (audio quality, equalizer, repeat/shuffle, playback resume) stay global.
  var SCOPED = [
    'likedIds', 'likedArtists', 'dislikedSongs',
    'playlists', 'playlistStyles',
    'playHistory', 'libraryIds', 'artistPlayCounts',
    'recentSearches', 'searchHistory',
    'savedQueue', 'savedUserQueue',
    'username', 'avatarUrl'
  ];
  var SCOPED_SET = new Set(SCOPED);
  var ACTIVE_KEY = 'dtunesActiveUser';
  var OWNER_KEY = 'dtunesStateOwner';
  var RELOADED_KEY = 'dtunesScopeReloaded';

  var storage = window.localStorage;
  var proto = Object.getPrototypeOf(storage);
  var rawGet = proto.getItem;
  var rawSet = proto.setItem;
  var rawRemove = proto.removeItem;
  function nativeGet(key) { return rawGet.call(storage, key); }
  function nativeSet(key, value) { return rawSet.call(storage, key, value); }
  function nativeRemove(key) { return rawRemove.call(storage, key); }

  // Identity for the page. The app hydrates its state synchronously, so a
  // returning signed-in user must be known before anything reads storage:
  // their id comes from the Supabase session the last run left behind.
  function storedSessionUserId() {
    try {
      var raw = nativeGet('dverse_supabase_auth_token') || nativeGet('dverse_session_cache');
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      var id = parsed && parsed.user && parsed.user.id;
      return validId(id);
    } catch (e) { return null; }
  }

  var startedId = nativeGet(ACTIVE_KEY) || null;
  if (!startedId) startedId = storedSessionUserId();
  var activeId = startedId;

  function ns(id) { return id ? 'u:' + id + ':' : 'guest:'; }
  function keyFor(key) { return SCOPED_SET.has(key) ? ns(activeId) + key : key; }

  // One-time handover of the keys that predate namespacing.
  //
  // A signed-in person owns them: they are moved into that account's namespace
  // and the legacy keys go away, so the next account starts clean. A guest only
  // gets a copy, and the legacy keys stay put, so that a person who happens to
  // open the app signed out first still finds their library when they sign in.
  function migrateLegacy(signedIn) {
    if (nativeGet(OWNER_KEY) !== null) return 0;
    var moved = 0;
    for (var i = 0; i < SCOPED.length; i++) {
      var key = SCOPED[i];
      var value = nativeGet(key);
      if (value === null) continue;
      var target = ns(activeId) + key;
      var current = nativeGet(target);
      // Claim when the slot is free, or when the app has already written an
      // empty collection into it during boot: an empty [] is not a library.
      var isEmpty = current === '[]' || current === '{}' || current === '';
      if (current === null || (isEmpty && value && value !== '[]' && value !== '{}')) {
        nativeSet(target, value);
      }
      if (signedIn) nativeRemove(key);
      moved++;
    }
    if (moved > 0 && signedIn) nativeSet(OWNER_KEY, activeId);
    return moved;
  }

  // Every existing call site becomes per-identity without being touched.
  // Patched on the prototype with a `this` guard, so sessionStorage is untouched
  // and Object.keys(localStorage) keeps listing only real keys.
  proto.getItem = function (key) { return this === storage ? nativeGet(keyFor(key)) : rawGet.call(this, key); };
  proto.setItem = function (key, value) { return this === storage ? nativeSet(keyFor(key), value) : rawSet.call(this, key, value); };
  proto.removeItem = function (key) { return this === storage ? nativeRemove(keyFor(key)) : rawRemove.call(this, key); };

  function reloadOnce() {
    try {
      if (window.sessionStorage.getItem(RELOADED_KEY) === '1') return false;
      window.sessionStorage.setItem(RELOADED_KEY, '1');
    } catch (e) {}
    try { window.location.reload(); return true; } catch (e) { return false; }
  }

  // A namespace must come from a real Supabase user id. Anything that could
  // collide (empty, whitespace, the guest bucket itself, or a value with our
  // separator in it) is refused rather than silently shared.
  function validId(id) {
    if (id === null || id === undefined) return null;
    var value = String(id).trim();
    if (!value || value === 'guest' || value === 'null' || value === 'undefined') return null;
    if (value.indexOf(':') !== -1) return null;
    return value;
  }

  function setActiveUser(id, options) {
    var signedIn = Boolean(options && options.signedIn);
    var clean = validId(id);
    if (signedIn && !clean) {
      // Signed in with no usable id: never fold this person into the guest
      // bucket, which is exactly how two accounts end up sharing likes.
      console.warn('[userScope] signed-in session without a usable user id; keeping the current namespace', activeId);
      return activeId;
    }
    var next = clean;
    if (next === activeId) {
      migrateLegacy(signedIn);
      return activeId;
    }
    activeId = next;
    if (next) nativeSet(ACTIVE_KEY, next); else nativeRemove(ACTIVE_KEY);
    migrateLegacy(signedIn);
    // The page already rendered the previous identity's state, so start it
    // again under the new one instead of leaving the old account's likes in
    // memory. One reload per change, and a guard so it cannot loop.
    if (next !== startedId) reloadOnce();
    return activeId;
  }

  if (startedId) migrateLegacy(true);

  window.userScope = {
    scopedKeys: SCOPED.slice(),
    get activeId() { return activeId; },
    get startedId() { return startedId; },
    setActiveUser: setActiveUser,
    keyFor: keyFor
  };
})();
