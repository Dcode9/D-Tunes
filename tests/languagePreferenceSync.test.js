'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const { createTestEnvironment } = require('./testHarness');
const { buildVibeMix, buildMixes } = require('../lib/recommendationRoutes');
const vercelHandler = require('../api/index');
const serverHandler = require('../server');

const ROOT = path.join(__dirname, '..');

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Song ${index}`;
  const artist = overrides.artist || `Artist ${index}`;
  return {
    saavn_id: overrides.saavn_id || overrides.id || `s${index}`,
    id: overrides.id || overrides.saavn_id || `s${index}`,
    title,
    name: title,
    primary_artists: artist,
    artist,
    album: overrides.album || `Album ${index}`,
    language: overrides.language || 'telugu',
    duration: 200 + index,
    url: overrides.url !== undefined ? overrides.url : `https://cdn.example.com/audio/${index}.mp3`,
    img: overrides.img !== undefined ? overrides.img : `https://cdn.example.com/art/${index}.jpg`,
  };
}

function createMockReqRes({ method = 'GET', url = '/', headers = {}, body = undefined } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', ...headers };
  if (body !== undefined) req.body = body;
  req.resume = () => {};

  const response = {
    statusCode: 200,
    headers: {},
    rawChunks: [],
    setHeader(key, value) {
      this.headers[String(key).toLowerCase()] = value;
    },
    writeHead(status, statusMsgOrHeaders, maybeHeaders) {
      this.statusCode = status;
      const hdrs = typeof statusMsgOrHeaders === 'object' && statusMsgOrHeaders !== null
        ? statusMsgOrHeaders
        : (maybeHeaders || {});
      for (const [k, v] of Object.entries(hdrs)) {
        this.headers[String(k).toLowerCase()] = v;
      }
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      this.bodyText = Buffer.concat(this.rawChunks).toString('utf8');
      try {
        this.json = this.bodyText ? JSON.parse(this.bodyText) : null;
      } catch {
        this.json = null;
      }
    },
  };

  return { req, res: response };
}

test('Migration 012 idempotently creates dtunes_user_preferences with RLS & realtime and adds language to dtunes_daily_mixes', () => {
  const sql = fs.readFileSync(
    path.join(ROOT, 'db', 'migrations', '012_user_preferences_and_mix_language.sql'),
    'utf8'
  );

  assert.match(sql, /create table if not exists public\.dtunes_user_preferences/i);
  assert.match(sql, /user_id uuid primary key references auth\.users \(id\) on delete cascade/i);
  assert.match(sql, /preferred_language text/i);
  assert.match(sql, /updated_at timestamptz/i);
  assert.match(sql, /alter table public\.dtunes_user_preferences enable row level security/i);
  assert.match(sql, /using \(auth\.uid\(\) = user_id\)/i);
  assert.match(sql, /with check \(auth\.uid\(\) = user_id\)/i);
  assert.match(sql, /alter publication supabase_realtime add table public\.dtunes_user_preferences/i);
  assert.match(sql, /alter table public\.dtunes_user_preferences replica identity full/i);
  assert.match(sql, /alter table public\.dtunes_daily_mixes add column if not exists language text/i);
  assert.equal(/alter column date_key/i.test(sql), false, 'date_key schema must remain untouched');
});

test('Daily mixes: local and Supabase caches enforce language matching and allow null language rows in Auto mode', async () => {
  const env = createTestEnvironment();
  const aiHubSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai-hub.js'), 'utf8');

  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  let supabaseRow = {
    date_key: todayKey,
    language: 'english',
    playlists: [{
      key: 'daily-mix-1',
      categoryTitle: 'English Mix',
      title: 'English Mix',
      description: 'Old English mix',
      songs: [makeSong(1, { language: 'english' }), makeSong(2, { language: 'english' })]
    }]
  };
  const upserts = [];
  const apiCalls = [];

  const supabaseMock = {
    from: (table) => {
      assert.equal(table, 'dtunes_daily_mixes');
      return {
        select: (cols) => {
          assert.ok(cols.includes('language'), 'Supabase select must read language column');
          return {
            eq: () => ({
              maybeSingle: async () => ({ data: supabaseRow, error: null })
            })
          };
        },
        upsert: async (row) => {
          upserts.push(row);
          supabaseRow = { date_key: row.date_key, language: row.language, playlists: row.playlists };
          return { error: null };
        }
      };
    }
  };

  const songStore = { songs: new Map(), add: (s) => { songStore.songs.set(s.id, s); return s.id; }, get: (id) => songStore.songs.get(id), clear: () => {} };
  env.window.songStore = songStore;
  env.window.jiosaavnAPI = { searchSongs: async () => [makeSong(10)] };
  env.window.dverse = {
    supabase: supabaseMock,
    getSession: async () => ({ user: { id: 'user-1' } })
  };
  env.window.ai = {
    fetchServerMixes: async (opts) => {
      apiCalls.push(opts);
      if (opts.type === 'your-mix') {
        return [{ key: 'your-mix', title: 'Your Tamil Mix', description: 'Tamil', songs: [makeSong(30, { language: 'tamil' }), makeSong(31, { language: 'tamil' })] }];
      }
      return [{
        key: 'daily-mix-1',
        categoryTitle: 'Tamil Essentials',
        title: 'Tamil Essentials',
        description: 'Fresh Tamil mix',
        songs: [makeSong(20, { language: 'tamil' }), makeSong(21, { language: 'tamil' })]
      }];
    }
  };

  const context = vm.createContext({
    window: env.window,
    document: env.document,
    localStorage: env.localStorage,
    console: { warn: () => {}, log: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    JSON, Map, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
    FALLBACK_ART: 'assets/DTunes.svg',
    state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], queue: [] },
    songStore,
    ui: { createCard: (s) => `<div class="scroll-card">${s.name}</div>` },
    utils: { escapeHtml: (s) => String(s ?? '') },
    player: { playDirect: () => {} },
    jiosaavnAPI: env.window.jiosaavnAPI
  });

  vm.runInContext(aiHubSource, context);

  // Seed local cache with English mixes from today, then switch preferredLanguage to Tamil
  env.localStorage.setItem('dtunes_daily_mixes_cache_v1', JSON.stringify({
    userId: 'user-1',
    dateKey: todayKey,
    language: 'english',
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    playlists: supabaseRow.playlists
  }));
  env.localStorage.setItem('preferredLanguage', 'tamil');

  // renderAIHome(false) must treat BOTH English local cache and English Supabase row as cache misses
  await context.window.aiHome.renderAIHome(false);
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(apiCalls.some((c) => !c.type && c.language === 'tamil'), 'Must regenerate mixes in tamil');
  assert.equal(upserts.length, 1, 'Must upsert regenerated mixes to Supabase');
  assert.equal(upserts[0].language, 'tamil', 'Supabase upsert must store language="tamil"');
  assert.equal(upserts[0].date_key, todayKey, 'date_key must stay YYYY-MM-DD');

  const savedLocal = JSON.parse(env.localStorage.getItem('dtunes_daily_mixes_cache_v1'));
  assert.equal(savedLocal.language, 'tamil', 'Local cache must store language="tamil"');

  // Reloading in Auto mode ('') with a legacy Supabase row having language: null must reuse that row
  context.window.aiHome.invalidateDailyMixCache();
  env.localStorage.removeItem('preferredLanguage');
  apiCalls.length = 0;
  supabaseRow = {
    date_key: todayKey,
    language: null,
    playlists: [{
      key: 'daily-mix-1',
      categoryTitle: 'Legacy Auto Mix',
      title: 'Legacy Auto Mix',
      description: 'Legacy null language row',
      songs: [makeSong(40), makeSong(41)]
    }]
  };

  await context.window.aiHome.renderAIHome(false);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(apiCalls.filter((c) => !c.type).length, 0, 'Null-language Supabase row must be a cache hit in Auto mode');
  const container = env.document.getElementById('ai-hub-container');
  assert.ok(container.innerHTML.includes('Legacy Auto Mix'), 'Legacy Auto Mix should render');
});

test('ui.updateSettings("language") syncs to cloud and refreshes Home when signed in, and skips Supabase when signed out', async () => {
  const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');

  function createUiHarness({ signedIn }) {
    const env = createTestEnvironment();
    const state = { quality: 'high', discoverMixes: { a: [1] }, forYouSongs: [1], likedIds: [], libraryIds: [], playlists: {} };
    const calls = { savedPrefs: [], clearedMixes: 0, invalidated: 0, renderedHomeForce: [] };

    env.window.cloudLibrary = { session: signedIn ? { user: { id: 'u-123' } } : null };
    env.window.dverse = {
      dtunes: {
        saveUserPreferences: async (p) => { calls.savedPrefs.push(p); return p; },
        clearDailyMixes: async () => { calls.clearedMixes += 1; return true; }
      }
    };
    env.window.aiHome = {
      invalidateDailyMixCache: () => { calls.invalidated += 1; },
      renderAIHome: async (force) => { calls.renderedHomeForce.push(force); }
    };

    const context = vm.createContext({
      window: env.window,
      document: env.document,
      localStorage: env.localStorage,
      navigator: { onLine: true },
      console: { warn: () => {}, log: () => {}, error: () => {} },
      setTimeout, clearTimeout, JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
      FALLBACK_ART: 'assets/DTunes.svg',
      state,
      songStore: { add: () => 'id', get: () => null, clear: () => {} },
      utils: { escapeHtml: (s) => String(s ?? ''), escapeJs: (s) => String(s ?? '') },
      deviceMode: { isMobileUI: () => false },
      player: { likeSong: () => {}, addNext: () => {}, addToQueue: () => {} }
    });
    vm.runInContext(uiSource, context, { filename: 'ui.js' });
    return { env, context, calls };
  }

  // Signed in
  const signedInHarness = createUiHarness({ signedIn: true });
  signedInHarness.context.window.ui.updateSettings('language', 'Tamil');
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(signedInHarness.env.localStorage.getItem('preferredLanguage'), 'tamil');
  assert.equal(signedInHarness.calls.invalidated, 1);
  assert.equal(signedInHarness.calls.savedPrefs.length, 1);
  assert.equal(signedInHarness.calls.savedPrefs[0].preferred_language, 'tamil');
  assert.equal(signedInHarness.calls.clearedMixes, 1);
  assert.deepEqual(signedInHarness.calls.renderedHomeForce, [true]);

  // Guest (signed out)
  const guestHarness = createUiHarness({ signedIn: false });
  guestHarness.context.window.ui.updateSettings('language', 'Hindi');
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(guestHarness.env.localStorage.getItem('preferredLanguage'), 'hindi');
  assert.equal(guestHarness.calls.invalidated, 1);
  assert.equal(guestHarness.calls.savedPrefs.length, 0, 'Guest must not call saveUserPreferences');
  assert.equal(guestHarness.calls.clearedMixes, 0, 'Guest must not call clearDailyMixes');
  assert.equal(guestHarness.calls.renderedHomeForce.length, 0, 'Guest must not trigger signed-in renderAIHome');
});

test('dverseClient subscribes to dtunes_user_preferences, syncs remote updates, and suppresses local write echo loops', async () => {
  const env = createTestEnvironment();
  const dverseSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'dverseClient.js'), 'utf8');

  const selectEl = env.document.getElementById('preferred-language-select');
  selectEl.value = '';

  const channelListeners = new Map();
  const upsertedPrefs = [];
  let invalidated = 0;
  let renderedHome = 0;

  const mockSession = { user: { id: 'user-sync-1' }, access_token: 'tok' };
  env.window.aiHome = {
    invalidateDailyMixCache: () => { invalidated += 1; },
    renderAIHome: async () => { renderedHome += 1; }
  };
  env.window.window = env.window;
  env.window.document = env.document;
  env.window.localStorage = env.localStorage;
  env.window.sessionStorage = env.sessionStorage;
  env.window.setTimeout = setTimeout;
  env.window.clearTimeout = clearTimeout;
  env.window.URLSearchParams = URLSearchParams;
  env.window.URL = URL;
  env.window.crypto = { randomUUID: () => 'uuid-test-1' };
  env.window.CustomEvent = function CustomEvent(type, opts) { this.type = type; this.detail = opts?.detail; };
  env.window.dispatchEvent = () => {};
  env.window.location = {
    origin: 'https://tunes.d-verse.in',
    pathname: '/',
    search: '',
    hash: '',
    protocol: 'https:',
    hostname: 'tunes.d-verse.in'
  };
  env.window.navigator = { onLine: true, userAgent: 'test' };
  env.window.console = { warn: () => {}, log: () => {}, error: () => {} };
  env.window.DTUNES_CONFIG = { supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'anon-key' };
  env.window.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: mockSession }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        signOut: async () => ({ error: null })
      },
      from: (table) => ({
        upsert: (payload) => {
          upsertedPrefs.push({ table, payload });
          return {
            select: () => ({
              maybeSingle: async () => ({ data: payload, error: null })
            })
          };
        },
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { user_id: 'user-sync-1', preferred_language: 'kannada', updated_at: new Date().toISOString() }, error: null })
          })
        }),
        delete: () => ({
          eq: async () => ({ error: null })
        })
      }),
      channel: () => ({
        on: (_type, filter, cb) => {
          channelListeners.set(filter.table, cb);
        },
        subscribe: () => {},
        unsubscribe: () => {}
      })
    })
  };

  vm.runInNewContext(dverseSource, env.window);
  await env.window.dverse.getSession();

  const handlerEvents = [];
  env.window.dverse.subscribeToCloud((table, payload) => {
    handlerEvents.push({ table, payload });
  });

  assert.ok(channelListeners.has('dtunes_user_preferences'), 'subscribeToCloud must subscribe to dtunes_user_preferences');

  // 1. Remote update from another device/tab updates localStorage, select element, and refreshes mixes
  env.localStorage.setItem('dtunes_daily_mixes_cache_v1', '{"playlists":[{}]}');
  channelListeners.get('dtunes_user_preferences')({
    new: { user_id: 'user-sync-1', preferred_language: 'malayalam', updated_at: new Date().toISOString() }
  });

  assert.equal(env.localStorage.getItem('preferredLanguage'), 'malayalam');
  assert.equal(selectEl.value, 'malayalam');
  assert.equal(env.localStorage.getItem('dtunes_daily_mixes_cache_v1'), null);
  assert.equal(invalidated, 1);
  assert.equal(renderedHome, 1);

  // 2. Local write followed by echo realtime event is suppressed
  await env.window.dverse.dtunes.saveUserPreferences({ preferred_language: 'tamil' });
  assert.equal(upsertedPrefs.length, 1);
  assert.equal(upsertedPrefs[0].table, 'dtunes_user_preferences');
  assert.equal(upsertedPrefs[0].payload.preferred_language, 'tamil');

  const beforeRendered = renderedHome;
  const beforeHandlerCount = handlerEvents.length;
  channelListeners.get('dtunes_user_preferences')({
    new: { user_id: 'user-sync-1', preferred_language: 'tamil', updated_at: upsertedPrefs[0].payload.updated_at }
  });

  assert.equal(renderedHome, beforeRendered, 'Echo from local preference write must not re-trigger renderAIHome');
  assert.equal(handlerEvents.length, beforeHandlerCount, 'Echo from local preference write must be suppressed');
});

test('buildVibeMix and buildMixes(your-mix) inject explicit language instruction into AI prompts', async () => {
  const capturedPrompts = [];
  const fakeSaavn = {
    searchSongs: async (_q, limit = 3) => Array.from({ length: limit }, (_, i) => makeSong(i + 1, { language: 'hindi' })),
    getTrending: async (limit = 10) => Array.from({ length: limit }, (_, i) => makeSong(i + 20, { language: 'hindi' })),
    getSong: async () => makeSong(1, { language: 'hindi' }),
    getSongSuggestions: async () => [makeSong(2, { language: 'hindi' })],
    getArtistTopSongs: async () => [makeSong(3, { language: 'hindi' })],
  };
  const fakeAI = async (prompt) => {
    capturedPrompts.push(prompt);
    return {
      title: 'Hindi Chill',
      description: 'Smooth Hindi evening vibes',
      styleIndex: 1,
      songs: [{ title: 'Song 1', artist: 'Artist 1' }, { title: 'Song 2', artist: 'Artist 2' }],
      playlists: [{
        categoryTitle: 'Your Mix',
        title: 'Your Hindi Mix',
        description: 'Hindi favorites',
        styleIndex: 5,
        songs: [{ title: 'Song 1', artist: 'Artist 1' }]
      }]
    };
  };

  // Vibe Mix with infuseTaste: false MUST still include language
  await buildVibeMix(
    { userId: 'u1', prompt: 'late night drive', language: 'hindi', infuseTaste: false },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.match(capturedPrompts[0], /Preferred Language:\s*hindi/i);
  assert.match(capturedPrompts[0], /Prioritize songs in hindi/i);

  // Vibe Mix Time Capsule MUST include language
  await buildVibeMix(
    { userId: 'u1', prompt: 'time capsule', language: 'tamil', isTimeCapsule: true, infuseTaste: false },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.match(capturedPrompts[1], /Preferred Language:\s*tamil/i);
  assert.match(capturedPrompts[1], /Prioritize songs in tamil/i);

  // Your Mix MUST include language
  await buildMixes(
    { userId: 'u1', type: 'your-mix', language: 'hindi', limit: 15 },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.match(capturedPrompts[2], /Preferred language:\s*hindi/i);
  assert.match(capturedPrompts[2], /Prioritize songs in hindi/i);
});

test('GET /api/music/similar and /api/music/artist-radio pass language and keep /api/music/similar CDN-safe', async () => {
  // Verify server.js source routes delegate through the shared curation handler with language & seed parameters
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(serverSource, /pathname === '\/api\/music\/similar'[\s\S]*?handleRecommendationCuration\(req, res, \{[\s\S]*?type: PLAYLIST_TYPES\.SIMILAR,[\s\S]*?seedSongId:[\s\S]*?language:/);
  assert.match(serverSource, /pathname === '\/api\/music\/artist-radio'[\s\S]*?handleRecommendationCuration\(req, res, \{[\s\S]*?type: PLAYLIST_TYPES\.ARTIST_RADIO,[\s\S]*?seedArtist:[\s\S]*?language:/);

  // Live invocation check via vercelHandler (api/index.js) for CDN cache-control rules
  const { req: reqSimPublic, res: resSimPublic } = createMockReqRes({
    method: 'GET',
    url: '/api/music/similar?songId=test-song&limit=15&language=telugu'
  });
  await vercelHandler(reqSimPublic, resSimPublic);
  assert.equal(resSimPublic.statusCode, 200);
  assert.ok(Array.isArray(resSimPublic.json?.songs));
  assert.equal(resSimPublic.headers['cache-control'], 'public, s-maxage=86400, stale-while-revalidate=604800');

  const { req: reqSimPrivate, res: resSimPrivate } = createMockReqRes({
    method: 'GET',
    url: '/api/music/similar?songId=test-song&limit=15&userId=user-42&language=telugu'
  });
  await vercelHandler(reqSimPrivate, resSimPrivate);
  assert.equal(resSimPrivate.statusCode, 200);
  assert.equal(resSimPrivate.headers['cache-control'], 'no-store, private');

  const { req: reqRadio, res: resRadio } = createMockReqRes({
    method: 'GET',
    url: '/api/music/artist-radio?artist=Sid+Sriram&limit=15&language=telugu'
  });
  await serverHandler(reqRadio, resRadio);
  assert.equal(resRadio.statusCode, 200);
  assert.ok(Array.isArray(resRadio.json?.songs));
});

test('recommendationClient appends language to similar & artist-radio URLs and uses preferredLanguage in client fallbacks', async () => {
  const env = createTestEnvironment();
  const clientSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'recommendationClient.js'), 'utf8');

  const fetchUrls = [];
  const searchQueries = [];
  let failNetwork = false;

  env.localStorage.setItem('preferredLanguage', 'telugu');

  const context = vm.createContext({
    window: env.window,
    document: env.document,
    localStorage: env.localStorage,
    navigator: { onLine: true },
    URLSearchParams,
    encodeURIComponent,
    Date, Math, JSON, Map, Set, Promise, Array, Object, String, Number, Error,
    setTimeout, clearTimeout,
    crypto: { randomUUID: () => 'uuid-1' },
    console: { warn: () => {}, log: () => {}, error: () => {} },
    fetch: async (url, init) => {
      fetchUrls.push({ url: String(url), method: init && init.method, body: init && init.body ? JSON.parse(init.body) : null });
      if (failNetwork) throw new Error('network down');
      return { ok: true, json: async () => ({ songs: [makeSong(1)] }) };
    }
  });
  env.window.jiosaavnAPI = {
    getSong: async () => ({ id: 'seed-1', name: 'Butta Bomma', artist: 'Armaan Malik' }),
    searchSongs: async (q) => {
      searchQueries.push(q);
      return [makeSong(2)];
    },
    getTrending: async () => [makeSong(3)]
  };

  vm.runInContext(clientSource, context);

  // Defaulting from localStorage preferredLanguage
  await env.window.recommendationClient.fetchPlaylist('similar', { songId: 'seed-1', limit: 15, force: true });
  await env.window.recommendationClient.fetchPlaylist('artist-radio', { artist: 'Anirudh', limit: 15, force: true });

  assert.equal(fetchUrls[0].url, '/api/music/recommendations');
  assert.equal(fetchUrls[0].method, 'POST');
  assert.equal(fetchUrls[0].body.type, 'similar');
  assert.equal(fetchUrls[0].body.seedSongId, 'seed-1');
  assert.equal(fetchUrls[0].body.limit, 15);
  assert.equal(fetchUrls[0].body.language, 'telugu');
  assert.equal(fetchUrls[1].url, '/api/music/recommendations');
  assert.equal(fetchUrls[1].method, 'POST');
  assert.equal(fetchUrls[1].body.type, 'artist-radio');
  assert.equal(fetchUrls[1].body.seedArtist, 'Anirudh');
  assert.equal(fetchUrls[1].body.language, 'telugu');

  // Client fallback when server is unreachable
  failNetwork = true;
  await env.window.recommendationClient.fetchPlaylist('similar', { songId: 'seed-1', limit: 15, force: true });
  await env.window.recommendationClient.fetchPlaylist('artist-radio', { artist: 'Anirudh', limit: 15, force: true });
  await env.window.recommendationClient.fetchPlaylist('late-night', { limit: 15, force: true });

  assert.ok(searchQueries.some((q) => q.toLowerCase().includes('telugu') && q.includes('Armaan Malik')), 'similar fallback must include preferredLanguage');
  assert.ok(searchQueries.some((q) => q.toLowerCase().includes('telugu') && q.includes('Anirudh')), 'artist-radio fallback must include preferredLanguage');
  assert.ok(searchQueries.some((q) => q.toLowerCase().includes('telugu') && q.includes('acoustic romantic')), 'late-night fallback must include preferredLanguage');
});

test('src/js/ai.js defaults language in fetchServerVibeMix and includes preferredLanguage in all client fallback prompts', async () => {
  const env = createTestEnvironment();
  const aiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ai.js'), 'utf8');

  env.localStorage.setItem('preferredLanguage', 'marathi');

  const apiPosts = [];
  const llmPrompts = [];
  let failVibeApi = false;

  const context = vm.createContext({
    window: env.window,
    document: env.document,
    localStorage: env.localStorage,
    navigator: { onLine: true },
    state: { playHistory: [], likedIds: [], libraryIds: [], dislikedSongs: [], playlists: {}, artistPlayCounts: {}, queue: [] },
    AbortController,
    setTimeout, clearTimeout,
    Date, Math, JSON, Map, Set, Promise, Array, Object, String, Number, RegExp, Error,
    console: { warn: () => {}, log: () => {}, error: () => {} },
    fetch: async (url, init) => {
      const urlStr = String(url);
      const body = init && init.body ? JSON.parse(init.body) : {};
      if (urlStr.includes('/api/music/vibe-mix')) {
        apiPosts.push(body);
        if (failVibeApi) throw new Error('server unreachable');
        return { ok: true, json: async () => ({ title: 'Marathi Vibes', description: 'Desc', styleIndex: 0, songs: [makeSong(1)] }) };
      }
      if (urlStr.includes('ai.d-verse.in/api/chat')) {
        const userMsg = (body.messages || []).find((m) => m.role === 'user')?.content || '';
        llmPrompts.push(userMsg);
        if (userMsg.includes('EXACTLY ONE')) {
          return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ title: 'Next Track', artist: 'Artist' }) } }] }) };
        }
        if (userMsg.includes('Vibe Mix')) {
          return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ title: 'Local Vibe', description: 'D', styleIndex: 1, songs: [{ title: 'T1', artist: 'A1' }] }) } }] }) };
        }
        if (userMsg.includes('"playlists"')) {
          return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ playlists: [{ categoryTitle: 'M1', title: 'T1', description: 'D', styleIndex: 0, songs: [{ title: 'S1', artist: 'A1' }] }] }) } }] }) };
        }
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ songs: [{ title: 'Q1', artist: 'A1' }] }) } }] }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });

  vm.runInContext(aiSource, context);

  // 1. fetchServerVibeMix defaults language from preferredLanguage when omitted
  await env.window.ai.generateVibeMix('morning coffee', { infuseTaste: false });
  assert.equal(apiPosts[0].language, 'marathi');

  // 2. Local Vibe Mix fallback includes preferredLanguage
  failVibeApi = true;
  await env.window.ai.generateVibeMix('rainy evening', { infuseTaste: false });
  assert.match(llmPrompts[0], /Preferred Language:\s*marathi/i);
  assert.match(llmPrompts[0], /Prioritize songs in marathi/i);

  // 3. generateCustomPlaylists fallback includes preferredLanguage
  await env.window.ai.generateCustomPlaylists([], [], [], []);
  assert.match(llmPrompts[1], /PREFERRED LANGUAGE:\s*marathi/i);

  // 4. generateQueueAutoplay fallback includes preferredLanguage
  await env.window.ai.generateQueueAutoplay('Zingaat', 'Ajay-Atul', 5, []);
  assert.match(llmPrompts[2], /Preferred language:\s*marathi/i);

  // 5. generateNextSimilar fallback includes preferredLanguage
  await env.window.ai.generateNextSimilar('Zingaat', 'Ajay-Atul', []);
  assert.match(llmPrompts[3], /Preferred language:\s*marathi/i);
});

test('ui.submitVibeMix forwards preferredLanguage to window.ai.generateVibeMix and state.js logout still clears preferredLanguage', async () => {
  const uiSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
  const stateSource = fs.readFileSync(path.join(ROOT, 'src', 'js', 'state.js'), 'utf8');

  // Verify logout cleanup still removes preferredLanguage
  assert.match(stateSource, /signOutAndPurgeAll[\s\S]*?'preferredLanguage'/);

  // Verify ui.submitVibeMix forwards preferredLanguage
  const env = createTestEnvironment();
  env.localStorage.setItem('preferredLanguage', 'punjabi');
  const input = env.document.getElementById('vibe-input');
  input.value = 'gym pump';

  const vibeCalls = [];
  env.window.ai = {
    generateVibeMix: async (prompt, opts) => {
      vibeCalls.push({ prompt, opts });
      return { title: 'Punjabi Pump', description: 'High energy', songs: [makeSong(1)] };
    }
  };

  const context = vm.createContext({
    window: env.window,
    document: env.document,
    localStorage: env.localStorage,
    console: { warn: () => {}, log: () => {}, error: () => {} },
    requestAnimationFrame: (fn) => fn(),
    setTimeout, clearTimeout, JSON, Map, Set, Date, Promise, Array, Object, String, Number, Math, RegExp, Error,
    FALLBACK_ART: 'assets/DTunes.svg',
    state: { dislikedSongs: [], playlists: {}, playlistStyles: {} },
    songStore: { add: () => 'id', get: () => null, clear: () => {} },
    utils: { escapeHtml: (s) => String(s ?? ''), escapeJs: (s) => String(s ?? '') },
    deviceMode: { isMobileUI: () => false },
    player: { likeSong: () => {}, addNext: () => {}, addToQueue: () => {}, playDirect: () => {} }
  });
  vm.runInContext(uiSource, context, { filename: 'ui.js' });

  await context.window.ui.submitVibeMix();
  assert.equal(vibeCalls.length, 1);
  assert.equal(vibeCalls[0].prompt, 'gym pump');
  assert.equal(vibeCalls[0].opts.language, 'punjabi');
});
