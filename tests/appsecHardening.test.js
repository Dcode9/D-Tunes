'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const REPO_ROOT = path.resolve(__dirname, '..');
const {
  getClientIp,
  validateMusicEventBody,
  MUSIC_EVENT_MAX_BODY_BYTES,
} = require('../lib/apiSecurity');
const serverHandler = require('../server');
const store = require('../lib/jsonStore');

function b64urlJson(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key(index) { return Array.from(map.keys())[index] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
    _dump() { return Object.fromEntries(map.entries()); },
  };
}

function createAuthSandbox({ pathname = '/', search = '', hash = '', activeSession = null, getUserResult = null } = {}) {
  const localStorage = makeMemoryStorage();
  const sessionStorage = makeMemoryStorage();
  const cookieWrites = [];
  const replaceStateCalls = [];
  const setSessionCalls = [];
  let loadCalled = false;

  const doc = {
    title: "D'Tunes",
    readyState: 'complete',
    body: { appendChild: () => {}, classList: { add: () => {}, remove: () => {} }, dataset: {} },
    documentElement: { appendChild: () => {}, classList: { add: () => {}, remove: () => {} } },
    addEventListener: () => {},
    createElement: () => ({ style: {}, setAttribute: () => {}, addEventListener: () => {}, remove: () => {} }),
    getElementById: () => ({ textContent: '', hidden: false, href: '', classList: { add: () => {}, remove: () => {} } }),
    get cookie() { return cookieWrites.join('; '); },
    set cookie(v) { cookieWrites.push(String(v)); },
  };

  const loc = {
    origin: 'https://tunes.d-verse.in',
    protocol: 'https:',
    hostname: 'tunes.d-verse.in',
    pathname,
    search,
    hash,
    href: `https://tunes.d-verse.in${pathname}${search}${hash}`,
    replace: (u) => { loc.href = u; },
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Headers,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    document: doc,
    localStorage,
    sessionStorage,
    location: loc,
    history: {
      replaceState: (_s, _t, url) => {
        replaceStateCalls.push(url);
        const parsed = new URL(url, 'https://tunes.d-verse.in');
        loc.pathname = parsed.pathname;
        loc.search = parsed.search;
        loc.hash = parsed.hash;
      },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    cloudLibrary: {
      session: activeSession,
      updateUI: () => {},
      load: async () => { loadCalled = true; },
    },
    supabase: {
      createClient: () => ({
        rest: { headers: {} },
        auth: {
          getSession: async () => ({ data: { session: activeSession }, error: null }),
          setSession: async (args) => {
            setSessionCalls.push(args);
            return { data: { session: { ...args, user: { id: 'user_url_injected_inert' } } }, error: null };
          },
          getUser: async (token) => {
            if (getUserResult) return getUserResult(token);
            return { data: { user: { id: 'wrapped_user_inert' } }, error: null };
          },
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => ({ error: null }),
        },
        from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
      }),
    },
  };
  sandbox.window = sandbox;

  return {
    sandbox,
    localStorage,
    sessionStorage,
    cookieWrites,
    replaceStateCalls,
    setSessionCalls,
    wasLoadCalled: () => loadCalled,
  };
}

function httpJsonRequest(port, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['content-type']) {
      reqHeaders['content-type'] = 'application/json';
    }
    if (payload !== null && !reqHeaders['content-length']) {
      reqHeaders['content-length'] = String(Buffer.byteLength(payload));
    }
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('Solution 1a: dverseClient ignores ?dverse_session and #access_token/#refresh_token, preserves active session, and never writes .d-verse.in cookies', async () => {
  const dverseClientJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/dverseClient.js'), 'utf8');
  const activeSession = {
    access_token: 'existing_valid_at',
    refresh_token: 'existing_valid_rt',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: 'user_existing_inert', email: 'existing@d-verse.in' },
  };

  const injectedSearch = '?dverse_session=' + b64urlJson({
    access_token: 'inert_access_token_marker',
    refresh_token: 'inert_refresh_token_marker',
  });

  const env1 = createAuthSandbox({ pathname: '/', search: injectedSearch, activeSession });
  vm.runInNewContext(dverseClientJs, env1.sandbox);
  const resolved = await env1.sandbox.dverse.getSession();

  assert.equal(env1.setSessionCalls.length, 0, 'auth.setSession must NOT be called with URL tokens');
  assert.equal(resolved.user.id, 'user_existing_inert', 'Active session must remain user_existing_inert');
  assert.equal(env1.cookieWrites.some((c) => c.includes('inert_refresh_token_marker')), false, 'document.cookie must not receive injected refresh token');
  assert.equal(env1.sandbox.location.search.includes('dverse_session'), false, 'dverse_session must be stripped from URL');

  // Also test #access_token & #refresh_token with no active session
  const env2 = createAuthSandbox({
    pathname: '/',
    hash: '#access_token=inert_access_token_marker&refresh_token=inert_refresh_token_marker',
    activeSession: null,
  });
  vm.runInNewContext(dverseClientJs, env2.sandbox);
  const resolved2 = await env2.sandbox.dverse.getSession();
  assert.equal(env2.setSessionCalls.length, 0);
  assert.equal(resolved2, null);
  assert.equal(env2.localStorage.getItem('dverse_auth_tokens'), null);
  assert.equal(env2.wasLoadCalled(), false);
  assert.equal(env2.sandbox.location.hash.includes('access_token'), false);
});

test('Solution 1b: auth-page.js rejects raw #access_token/#refresh_token and ?dverse_session without persisting tokens', () => {
  const authPageJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/auth-page.js'), 'utf8');
  const env = createAuthSandbox({
    pathname: '/auth.html',
    hash: '#access_token=inert_access_token_marker&refresh_token=inert_refresh_token_marker',
  });
  vm.runInNewContext(authPageJs, env.sandbox);

  assert.equal(env.localStorage.getItem('dverse_auth_tokens'), null);
  assert.equal(env.localStorage.getItem('dverse_session_cache'), null);
  assert.equal(env.cookieWrites.some((c) => c.includes('inert_refresh_token_marker')), false);
  assert.ok(env.replaceStateCalls.length >= 1, 'auth-page.js must clean browser URL');
});

test('Solution 1c: #dtunes_handoff_token works read-only on /wrapped/ without active session, never overwrites active session, and is ignored on /', async () => {
  const dverseClientJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/dverseClient.js'), 'utf8');

  // 1. On /wrapped/ with no active session -> read-only handoff succeeds without persisting tokens or calling cloudLibrary.load
  const wrappedEnv = createAuthSandbox({
    pathname: '/wrapped/',
    hash: '#dtunes_handoff_token=android_wrapped_jwt_token&src=android',
    activeSession: null,
  });
  vm.runInNewContext(dverseClientJs, wrappedEnv.sandbox);
  const wrappedSession = await wrappedEnv.sandbox.dverse.getSession();
  assert.ok(wrappedSession && wrappedSession.is_handoff === true);
  assert.equal(wrappedSession.user.id, 'wrapped_user_inert');
  assert.equal(wrappedEnv.setSessionCalls.length, 0);
  assert.equal(wrappedEnv.localStorage.getItem('dverse_auth_tokens'), null);
  assert.equal(wrappedEnv.wasLoadCalled(), false);

  // 2. On /wrapped/ WITH active session -> active session is preserved
  const activeSession = {
    access_token: 'existing_at',
    refresh_token: 'existing_rt',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: 'user_existing_inert' },
  };
  const wrappedActiveEnv = createAuthSandbox({
    pathname: '/wrapped/',
    hash: '#dtunes_handoff_token=android_wrapped_jwt_token',
    activeSession,
  });
  vm.runInNewContext(dverseClientJs, wrappedActiveEnv.sandbox);
  const preserved = await wrappedActiveEnv.sandbox.dverse.getSession();
  assert.equal(preserved.user.id, 'user_existing_inert');

  // 3. On root / -> #dtunes_handoff_token is stripped and ignored
  const rootEnv = createAuthSandbox({
    pathname: '/',
    hash: '#dtunes_handoff_token=android_wrapped_jwt_token',
    activeSession: null,
  });
  vm.runInNewContext(dverseClientJs, rootEnv.sandbox);
  const rootSession = await rootEnv.sandbox.dverse.getSession();
  assert.equal(rootSession, null);
  assert.equal(rootEnv.sandbox.location.hash.includes('dtunes_handoff_token'), false);
});

test('Solution 1d: cloudLibrary.load does not upload prior user local library items when session switches to another user', async () => {
  const stateJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/state.js'), 'utf8');
  const localStorage = makeMemoryStorage({
    dtunes_local_library_owner: 'user_existing_inert',
    likedIds: JSON.stringify([{ id: 'inert_song_marker', name: 'Private Song', artist: 'Artist' }]),
    libraryIds: JSON.stringify([{ id: 'inert_song_marker', name: 'Private Song', artist: 'Artist' }]),
  });

  const uploadedLikes = [];
  const uploadedLibrary = [];

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    localStorage,
    sessionStorage: makeMemoryStorage(),
    navigator: { onLine: true },
    document: {
      getElementById: () => null,
      querySelectorAll: () => [],
      body: { classList: { add: () => {}, remove: () => {} } },
    },
    ui: {
      renderPlaylists: () => {},
      renderLibraryLists: () => {},
      renderHistory: () => {},
      updateProfileUI: () => {},
      getCurrentView: () => 'home',
    },
    homeView: {
      renderRecentlyPlayed: () => {},
      renderDiscoverSection: () => {},
    },
    persist: { apply: () => {} },
    dverse: {
      getSession: async () => ({ user: { id: 'user_url_injected_inert', email: 'other@d-verse.in' } }),
      dtunes: {
        listHistory: async () => [],
        listLikes: async () => [],
        listLibrary: async () => [],
        listPlaylists: async () => [],
        getPlaybackState: async () => null,
        fetchProfile: async () => ({ id: 'user_url_injected_inert', display_name: 'Other' }),
        setLiked: async (song) => { uploadedLikes.push(song); },
        setLibrary: async (song) => { uploadedLibrary.push(song); },
      },
    },
  };
  sandbox.window = sandbox;

  vm.runInNewContext(stateJs + '\nwindow.__exported = { state, cloudLibrary };', sandbox);
  const { state, cloudLibrary } = sandbox.__exported;
  state.likedIds = [{ id: 'inert_song_marker', name: 'Private Song', artist: 'Artist' }];
  state.libraryIds = [{ id: 'inert_song_marker', name: 'Private Song', artist: 'Artist' }];
  cloudLibrary.session = { user: { id: 'user_url_injected_inert', email: 'other@d-verse.in' } };

  await cloudLibrary.load();

  assert.equal(uploadedLikes.length, 0, 'Prior user liked songs must NOT be uploaded to another account');
  assert.equal(uploadedLibrary.length, 0, 'Prior user library songs must NOT be uploaded to another account');
  assert.equal(state.likedIds.length, 0, 'Prior user local likedIds must not be merged into new user state');
  assert.equal(localStorage.getItem('dtunes_local_library_owner'), 'user_url_injected_inert');
});

test('Solution 2: renderPlaylistCoverMarkup and applyDataStylesToElement reject non-hex CSS values and use backgroundColor', () => {
  const utilsJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/utils.js'), 'utf8');
  const searchJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/search.js'), 'utf8');
  const cspJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/csp-handlers.js'), 'utf8');

  const sandbox = {
    console,
    document: {
      addEventListener: () => {},
      body: { dataset: {}, querySelectorAll: () => [] },
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(utilsJs + '\n' + searchJs + '\nwindow.__renderCover = renderPlaylistCoverMarkup; window.__utils = utils;', sandbox);

  const maliciousHtml = sandbox.__renderCover({ color: 'url(https://example.invalid/css-probe)' }, 'w-full h-full');
  assert.equal(maliciousHtml.includes('url('), false, 'renderPlaylistCoverMarkup must never emit url(...) in data-bg');
  assert.ok(maliciousHtml.includes('data-bg="#0ea5e9"'), 'Invalid color must fall back to #0ea5e9');

  const validUpperHtml = sandbox.__renderCover({ color: '#0EA5E9', shape: 'Star', icon: 'Headphones' }, 'w-full h-full');
  assert.ok(validUpperHtml.includes('data-bg="#0ea5e9"'), 'Valid uppercase hex color must normalize cleanly');

  // Verify csp-handlers.js applyDataStylesToElement sink
  const cspSandbox = {
    console,
    document: {
      readyState: 'loading',
      addEventListener: () => {},
      body: null,
    },
  };
  cspSandbox.window = cspSandbox;
  // Extract and run applyDataStylesToElement in isolation
  const fnMatch = cspJs.match(/function applyDataStylesToElement\(el\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(fnMatch, 'applyDataStylesToElement must exist in src/js/csp-handlers.js');
  vm.runInNewContext(fnMatch[0] + '\nwindow.applyDataStylesToElement = applyDataStylesToElement;', cspSandbox);

  const probeEl = {
    nodeType: 1,
    style: {},
    getAttribute: (name) => (name === 'data-bg' ? 'url(https://example.invalid/css-probe)' : null),
  };
  cspSandbox.applyDataStylesToElement(probeEl);
  assert.equal(probeEl.style.background, undefined, 'el.style.background must not be set');
  assert.equal(probeEl.style.backgroundColor, undefined, 'Non-hex data-bg must be rejected');

  const validEl = {
    nodeType: 1,
    style: {},
    getAttribute: (name) => (name === 'data-bg' ? '#22C55E' : null),
  };
  cspSandbox.applyDataStylesToElement(validEl);
  assert.equal(validEl.style.background, undefined);
  assert.equal(validEl.style.backgroundColor, '#22c55e');
});

test('Solution 4: centralized getClientIp ignores spoofed headers by default, supports Vercel and trusted proxies, and removes duplicate definitions', () => {
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'server.js'), 'utf8');
  const shareSrc = fs.readFileSync(path.join(REPO_ROOT, 'lib/shareService.js'), 'utf8');
  assert.equal(/function\s+getClientIp\s*\(/.test(serverSrc), false, 'server.js must not define duplicate getClientIp');
  assert.equal(/function\s+getClientIp\s*\(/.test(shareSrc), false, 'lib/shareService.js must not define duplicate getClientIp');

  // 1. Default direct socket ignores X-Forwarded-For and X-Real-IP
  assert.equal(
    getClientIp({
      headers: { 'x-forwarded-for': '203.0.113.1', 'x-real-ip': '203.0.113.2' },
      socket: { remoteAddress: '::ffff:198.51.100.7' },
    }, { env: {} }),
    '198.51.100.7'
  );

  // 2. Vercel mode reads rightmost x-vercel-forwarded-for or x-real-ip
  assert.equal(
    getClientIp({
      headers: { 'x-vercel-forwarded-for': '203.0.113.9, 198.51.100.42', 'x-forwarded-for': '1.2.3.4' },
      socket: { remoteAddress: '10.0.0.1' },
    }, { env: { VERCEL: '1' } }),
    '198.51.100.42'
  );
  assert.equal(
    getClientIp({
      headers: { 'x-real-ip': '198.51.100.55' },
      socket: { remoteAddress: '10.0.0.1' },
    }, { env: { VERCEL: '1' } }),
    '198.51.100.55'
  );

  // 3. Trusted proxy CIDR verifies peer socket and picks rightmost untrusted IP (never spoofed leftmost)
  assert.equal(
    getClientIp({
      headers: { 'x-forwarded-for': '192.0.2.1, 203.0.113.88, 10.0.0.5' },
      socket: { remoteAddress: '10.0.0.2' },
    }, { env: { DTUNES_TRUSTED_PROXIES: '10.0.0.0/8' } }),
    '203.0.113.88'
  );

  // 4. Untrusted peer cannot spoof XFF even when DTUNES_TRUSTED_PROXIES is set
  assert.equal(
    getClientIp({
      headers: { 'x-forwarded-for': '203.0.113.88' },
      socket: { remoteAddress: '198.51.100.99' },
    }, { env: { DTUNES_TRUSTED_PROXIES: '10.0.0.0/8' } }),
    '198.51.100.99'
  );

  // 5. Malformed headers fall back to normalized remoteAddress
  assert.equal(
    getClientIp({
      headers: { 'x-vercel-forwarded-for': 'not-an-ip, <script>', 'x-real-ip': 'bad-ip' },
      socket: { remoteAddress: '::ffff:127.0.0.1' },
    }, { env: { VERCEL: '1' } }),
    '127.0.0.1'
  );
});

test('Solution 5: POST /api/music/event rejects oversized 100KB context.pad with 413, strips unknown keys, and enforces per-IP 429 rate limit', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-event-sec-'));
  const origCwd = process.cwd();
  const prevRateMax = process.env.DTUNES_MUSIC_EVENT_RATE_LIMIT_MAX;
  const prevDebounce = process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS;

  // Unit check validateMusicEventBody
  const validRes = validateMusicEventBody({
    userId: 'user-1',
    eventType: 'play_start',
    songSaavnId: 'song-1',
    song: { id: 'song-1', name: 'Track', artist: 'Artist', language: 'hindi', year: '2024', raw: { huge: 'X'.repeat(2000) } },
    context: { source: 'home', pad: 'A'.repeat(5000), nested: { bad: true } },
  });
  assert.equal(validRes.ok, true);
  assert.equal(validRes.value.context.source, 'home');
  assert.equal('pad' in validRes.value.context, false);
  assert.equal('nested' in validRes.value.context, false);
  assert.equal('raw' in validRes.value.song, false);

  const server = serverHandler.createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    process.chdir(tmpDir);
    process.env.DTUNES_MUSIC_EVENT_RATE_LIMIT_MAX = '3';
    process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS = '10';
    store.clearStoreCache();

    // 1. Send 8 oversized 100KB context.pad requests -> all must return 413 and persist 0 pad bytes
    for (let i = 1; i <= 8; i += 1) {
      const res = await httpJsonRequest(port, 'POST', '/api/music/event', {
        userId: 'verify-dos-user',
        eventType: 'play_start',
        songSaavnId: `song-${i}`,
        context: { pad: 'A'.repeat(100 * 1024) },
      });
      assert.equal(res.status, 413, `Oversized request ${i} must return 413`);
    }

    // 2. Malformed JSON returns 400 cleanly
    const badJson = await httpJsonRequest(port, 'POST', '/api/music/event', '{not-valid-json');
    assert.equal(badJson.status, 400);

    // 3. Valid requests succeed up to rate limit, strip unknown context keys, then return 429 with Retry-After (even with rotating XFF)
    const statuses = [];
    for (let i = 1; i <= 4; i += 1) {
      const res = await httpJsonRequest(
        port,
        'POST',
        '/api/music/event',
        {
          userId: 'verify-dos-user',
          eventType: 'play_start',
          songSaavnId: `valid-song-${i}`,
          context: { source: 'player', pad: 'should-be-stripped' },
        },
        { 'x-forwarded-for': `203.0.113.${i}` }
      );
      statuses.push(res.status);
      if (res.status === 201) {
        assert.equal(res.json.event.context.source, 'player');
        assert.equal('pad' in res.json.event.context, false);
      } else if (res.status === 429) {
        assert.ok(Number(res.headers['retry-after']) >= 1);
      }
    }
    assert.ok(statuses.includes(201));
    assert.ok(statuses.includes(429), 'Exceeding per-IP music event limit must return 429 even with rotating XFF');

    await store.flushStore();
    const dataFile = path.join(tmpDir, 'data', 'recommendations.json');
    if (fs.existsSync(dataFile)) {
      const raw = fs.readFileSync(dataFile, 'utf8');
      assert.equal(raw.includes('should-be-stripped'), false);
      assert.equal(raw.includes('AAAA'.repeat(100)), false);
      assert.ok(Buffer.byteLength(raw) < MUSIC_EVENT_MAX_BODY_BYTES);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.clearStoreCache();
    process.chdir(origCwd);
    if (prevRateMax === undefined) delete process.env.DTUNES_MUSIC_EVENT_RATE_LIMIT_MAX;
    else process.env.DTUNES_MUSIC_EVENT_RATE_LIMIT_MAX = prevRateMax;
    if (prevDebounce === undefined) delete process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS;
    else process.env.DTUNES_STORE_SAVE_DEBOUNCE_MS = prevDebounce;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
