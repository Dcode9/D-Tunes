const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('D-Tunes API v2: vercel.json contains api-v2 rewrites and headers', () => {
  const vercelPath = path.join(__dirname, '../vercel.json');
  const vercelContent = fs.readFileSync(vercelPath, 'utf8');
  const vercel = JSON.parse(vercelContent);

  const hasApiV2Rewrite = vercel.rewrites.some(r => r.source === '/api-v2/(.*)' && r.destination === '/api/v2.py');
  assert.ok(hasApiV2Rewrite, 'vercel.json must rewrite /api-v2/(.*) to /api/v2.py');

  const hasApiV2Header = vercel.headers.some(h => h.source === '/api-v2/(.*)');
  assert.ok(hasApiV2Header, 'vercel.json must define CORS and caching headers for /api-v2/(.*)');
});

test('D-Tunes API v2: Python backend file exists and has required routes and options', () => {
  const v2Path = path.join(__dirname, '../api/v2.py');
  assert.ok(fs.existsSync(v2Path), 'api/v2.py must exist');

  const content = fs.readFileSync(v2Path, 'utf8');
  assert.ok(content.includes('def search_sync'), 'api/v2.py must have search_sync');
  assert.ok(content.includes('def search_ytmusic'), 'api/v2.py must have search_ytmusic');
  assert.ok(content.includes('def resolve_sync'), 'api/v2.py must have resolve_sync');
  assert.ok(content.includes('player_client'), 'api/v2.py must configure YouTube player_client');
  assert.ok(content.includes('/health'), 'api/v2.py must have /health endpoint');
  assert.ok(content.includes('/search'), 'api/v2.py must have /search endpoint');
  assert.ok(content.includes('/related/{video_id}'), 'api/v2.py must have /related/{video_id} endpoint');
  assert.ok(content.includes('/lyrics/{video_id}'), 'api/v2.py must have /lyrics/{video_id} endpoint');
  assert.ok(content.includes('/stream/{video_id}'), 'api/v2.py must have /stream/{video_id} endpoint');
  assert.ok(content.includes('/resolve/{video_id}'), 'api/v2.py must have /resolve/{video_id} endpoint');
  assert.ok(content.includes('prefix="/api-v2"'), 'api/v2.py must mount router with /api-v2 prefix');
});

test('D-Tunes API v2: requirements.txt specifies fastapi, httpx, yt-dlp, pydantic, and ytmusicapi', () => {
  const reqPath = path.join(__dirname, '../requirements.txt');
  assert.ok(fs.existsSync(reqPath), 'requirements.txt must exist');
  const reqContent = fs.readFileSync(reqPath, 'utf8');
  assert.ok(reqContent.includes('fastapi'), 'requirements.txt must include fastapi');
  assert.ok(reqContent.includes('yt-dlp'), 'requirements.txt must include yt-dlp');
  assert.ok(reqContent.includes('httpx'), 'requirements.txt must include httpx');
  assert.ok(reqContent.includes('pydantic'), 'requirements.txt must include pydantic');
  assert.ok(reqContent.includes('ytmusicapi'), 'requirements.txt must include ytmusicapi');
});

test('D-Tunes API v2: src/js/api.js implements mediaAPI and aliases jiosaavnAPI', () => {
  const apiPath = path.join(__dirname, '../src/js/api.js');
  const apiContent = fs.readFileSync(apiPath, 'utf8');

  assert.ok(apiContent.includes('/api-v2'), 'api.js must target /api-v2 base');
  assert.ok(apiContent.includes('window.mediaAPI = mediaAPI'), 'api.js must export mediaAPI');
  assert.ok(apiContent.includes('window.jiosaavnAPI = mediaAPI'), 'api.js must alias jiosaavnAPI for backward compatibility');
  assert.ok(apiContent.includes("source: 'youtube'"), "api.js normalizeTrack must set source to 'youtube'");
  assert.ok(apiContent.includes('isStreamingUrl'), 'api.js must expose isStreamingUrl');
});

test('D-Tunes API v2: server.js proxies /api-v2 in local mode', () => {
  const serverPath = path.join(__dirname, '../server.js');
  const serverContent = fs.readFileSync(serverPath, 'utf8');

  assert.ok(serverContent.includes("url.pathname.startsWith('/api-v2')"), 'server.js must detect /api-v2 requests');
  assert.ok(serverContent.includes('proxyApiV2'), 'server.js must define proxyApiV2');
});

test('D-Tunes API v2: searchSongs does not share a global AbortController across callers', () => {
  const apiContent = fs.readFileSync(path.join(__dirname, '../src/js/api.js'), 'utf8');
  assert.ok(!apiContent.includes('activeSearchAbortController'), 'api.js must not abort concurrent searchSongs calls globally');
  assert.ok(apiContent.includes('options = {}'), 'searchSongs must accept optional signal via options');

  const searchContent = fs.readFileSync(path.join(__dirname, '../src/js/search.js'), 'utf8');
  assert.ok(searchContent.includes('_quickSearchAbort'), 'search.js must scope AbortController to quick-search');
});

test('D-Tunes API v2: no stale JIOSAAVN_API references remain and album/artist endpoints are wired', () => {
  for (const rel of ['../src/js/api.js', '../src/js/player.js', '../src/js/ui.js']) {
    const content = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    assert.ok(!content.includes('JIOSAAVN_API'), `${rel} must not reference removed JIOSAAVN_API`);
  }

  const v2Content = fs.readFileSync(path.join(__dirname, '../api/v2.py'), 'utf8');
  assert.ok(v2Content.includes('/search/albums'), 'api/v2.py must expose /search/albums');
  assert.ok(v2Content.includes('/search/artists'), 'api/v2.py must expose /search/artists');
  assert.ok(v2Content.includes('/album/{album_id}'), 'api/v2.py must expose /album/{album_id}');
  assert.ok(v2Content.includes('/artist/{artist_id}'), 'api/v2.py must expose /artist/{artist_id}');

  const apiContent = fs.readFileSync(path.join(__dirname, '../src/js/api.js'), 'utf8');
  assert.ok(apiContent.includes('getArtist:'), 'api.js must implement getArtist');
});

test('D-Tunes API v2: lyrics, playhead, timer, and native audio engine stay in sync', () => {
  const lyricsContent = fs.readFileSync(path.join(__dirname, '../src/js/lyrics.js'), 'utf8');
  assert.ok(!lyricsContent.includes("getElementById('audio')"), "lyrics.js must not query nonexistent id='audio'");
  assert.ok(lyricsContent.includes("getElementById('audio-el')"), "lyrics.js must query id='audio-el'");
  assert.ok(lyricsContent.includes('getActivePlaybackClock'), 'lyrics.js must read shared native playback clock');
  assert.ok(!lyricsContent.includes('_ytPlayerInstance'), 'lyrics.js must not reference removed YouTube IFrame instance');

  const mainContent = fs.readFileSync(path.join(__dirname, '../src/js/main.js'), 'utf8');
  assert.ok(!mainContent.includes('lyricsManager.syncTime(cur, true)'), 'tickPlayhead must not force-scroll lyrics at 60fps');
  assert.ok(mainContent.includes('sleepTimer.onTrackEnded'), 'native audio ended handler must honor sleepTimer.onTrackEnded');
  assert.ok(mainContent.includes("recommendationEvents.record('play_complete'"), 'native audio timeupdate must record play_complete');

  const timerContent = fs.readFileSync(path.join(__dirname, '../src/js/timer.js'), 'utf8');
  assert.ok(timerContent.includes('player.setVolume'), 'timer.js must route volume fades through player.setVolume');

  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.ok(!html.includes('yt-player-host'), 'index.html must not contain hidden yt-player-host iframe container');
  assert.ok(!html.includes('youtube.com/iframe_api'), 'index.html must not load youtube.com/iframe_api');
});

test('D-Tunes API v2: legacy JioSaavn migration layer is wired across api, player, dverseClient, and v2.py', () => {
  const apiContent = fs.readFileSync(path.join(__dirname, '../src/js/api.js'), 'utf8');
  assert.ok(apiContent.includes('isLegacyJioSaavnTrack'), 'api.js must detect legacy JioSaavn tracks');
  assert.ok(apiContent.includes('resolveLegacyTrack'), 'api.js must resolve legacy tracks to YouTube');
  assert.ok(apiContent.includes('dtunes_yt_migration_map_v1'), 'api.js must persist migration map in localStorage');

  const playerContent = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');
  assert.ok(playerContent.includes('resolveLegacyTrack'), 'player.js playDirect must migrate legacy tracks');
  assert.ok(playerContent.includes('item.saavn_id === songId'), 'isLiked must match legacy saavn_id');

  const dverseContent = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
  assert.ok(dverseContent.includes('getCachedMigration'), 'dverseClient.js must hydrate cached migrations');

  const v2Content = fs.readFileSync(path.join(__dirname, '../api/v2.py'), 'utf8');
  assert.ok(v2Content.includes('/migrate/saavn/{saavn_id}'), 'api/v2.py must expose /migrate/saavn/{saavn_id}');
});

test('D-Tunes API v2: Album and Playlist views use Mezzotint detail hero layout', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.ok(html.includes('id="album-hero-bg"'), 'index.html Album view must include #album-hero-bg');
  assert.ok(html.includes('id="playlist-hero-bg"'), 'index.html Playlist view must include #playlist-hero-bg');
  assert.ok(html.includes('class="dt-detail-hero'), 'index.html must apply .dt-detail-hero');

  const css = fs.readFileSync(path.join(__dirname, '../src/css/styles.css'), 'utf8');
  assert.ok(css.includes('.dt-detail-hero'), 'styles.css must define .dt-detail-hero');
  assert.ok(css.includes('.dt-hero-art'), 'styles.css must define .dt-hero-art');
});

test('D-Tunes API v2: dedicated stream host routing, mobile CORS hygiene, and 1:1 square artwork', () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '../vercel.json'), 'utf8'));
  const streamHeaderBlock = vercel.headers.find(h => h.source === '/api-v2/stream/(.*)');
  assert.ok(streamHeaderBlock, 'vercel.json must define CORS headers for /api-v2/stream/(.*)');
  assert.ok(!streamHeaderBlock.headers.some(h => h.key.toLowerCase() === 'cache-control'),
    'vercel.json must not hardcode Cache-Control on /api-v2/stream/(.*) so 502s are never cached');

  const apiJs = fs.readFileSync(path.join(__dirname, '../src/js/api.js'), 'utf8');
  assert.ok(apiJs.includes('getStreamUrl'), 'api.js must expose getStreamUrl');
  assert.ok(apiJs.includes('discoverStreamHost'), 'api.js must expose discoverStreamHost');
  assert.ok(apiJs.includes('isStreamReady'), 'api.js must expose isStreamReady');

  const playerJs = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');
  assert.ok(playerJs.includes('applyAudioCorsPolicy'), 'player.js must centralize mobile/desktop CORS policy');
  assert.ok(playerJs.includes('registerMediaSessionHandlers'), 'player.js must expose registerMediaSessionHandlers');
  assert.ok(playerJs.includes('attemptNativeAudio'), 'player.js must use bounded attemptNativeAudio recovery');
  assert.ok(!playerJs.includes('startYTPlayback'), 'player.js must not include YouTube IFrame fallback');
  assert.ok(!playerJs.includes('YT.Player'), 'player.js must not instantiate YT.Player');
  assert.doesNotMatch(playerJs, /recoverFromAudioError[\s\S]*?audio\.crossOrigin\s*=\s*['"]anonymous['"]/,
    'recoverFromAudioError must not bypass mobile CORS policy');

  const uiJs = fs.readFileSync(path.join(__dirname, '../src/js/ui.js'), 'utf8');
  const desktopJs = fs.readFileSync(path.join(__dirname, '../src/js/desktop.js'), 'utf8');
  const visualizerJs = fs.readFileSync(path.join(__dirname, '../src/js/visualizer.js'), 'utf8');
  const stateJs = fs.readFileSync(path.join(__dirname, '../src/js/state.js'), 'utf8');
  for (const [name, content] of [['player.js', playerJs], ['ui.js', uiJs], ['desktop.js', desktopJs], ['visualizer.js', visualizerJs], ['state.js', stateJs]]) {
    assert.ok(!content.includes("_dtunesActiveEngine === 'yt'"), `${name} must not branch on YouTube IFrame engine`);
  }
  assert.ok(!uiJs.includes("type: 'image/png'\n"), 'ui.js must not hardcode image/png for JPEG YouTube thumbnails');

  const utilsJs = fs.readFileSync(path.join(__dirname, '../src/js/utils.js'), 'utf8');
  assert.ok(utilsJs.includes('GOOGLE_ARTWORK_HOST_RE'), 'utils.js sanitizeImageUrl must normalize Google CDN artwork to 1:1 square');

  const css = fs.readFileSync(path.join(__dirname, '../src/css/styles.css'), 'utf8');
  assert.ok(css.includes('img[src*="ytimg.com"]'), 'styles.css must crop 16:9/4:3 ytimg thumbnails into 1:1 squares');

  const v2Py = fs.readFileSync(path.join(__dirname, '../api/v2.py'), 'utf8');
  assert.ok(!v2Py.includes('_resolve_saavn_bridge_sync'), 'yt-backend api/v2.py must not use JioSaavn for playback');
  assert.ok(!v2Py.includes('_resolve_audius_bridge_sync'), 'yt-backend api/v2.py must not use Audius for playback');
});

function loadFrontendPipeline({ fetchImpl, userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0', audioFactory = null, autoLoadDocument = true } = {}) {
  const apiSource = fs.readFileSync(path.join(__dirname, '../src/js/api.js'), 'utf8');
  const playerSource = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');

  const elements = new Map();
  const makeEl = (id) => {
    const attrs = new Map();
    const classes = new Set(id === 'view-home' || id === 'view-search' || id === 'view-playlist' ? ['hidden'] : []);
    const listeners = new Map();
    const el = {
      id,
      style: {},
      textContent: '',
      value: 0,
      max: 100,
      width: 300,
      disabled: false,
      src: '',
      preload: 'auto',
      loop: false,
      paused: true,
      ended: false,
      readyState: 0,
      currentTime: 0,
      duration: 210,
      volume: 1,
      playbackRate: 1,
      error: null,
      crossOrigin: null,
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (x, f) => (typeof f === 'boolean' ? (f ? classes.add(x) : classes.delete(x)) : (classes.has(x) ? classes.delete(x) : classes.add(x))),
        contains: (x) => classes.has(x),
      },
      setAttribute: (k, v) => {
        attrs.set(k, String(v));
        if (k === 'crossorigin') el.crossOrigin = String(v);
      },
      getAttribute: (k) => attrs.get(k) || null,
      removeAttribute: (k) => {
        attrs.delete(k);
        if (k === 'crossorigin') el.crossOrigin = null;
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener: (type, fn) => {
        const list = listeners.get(type) || [];
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      },
      dispatch: (type, ev = {}) => {
        const list = [...(listeners.get(type) || [])];
        for (const fn of list) fn({ type, target: el, ...ev });
      },
      load: () => {},
      play: async () => { el.paused = false; },
      pause: () => { el.paused = true; },
    };
    return el;
  };

  const audioEl = audioFactory ? audioFactory(makeEl('audio-el')) : makeEl('audio-el');
  elements.set('audio-el', audioEl);

  const storageMap = new Map();
  const localStorage = {
    getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
    setItem: (k, v) => storageMap.set(String(k), String(v)),
    removeItem: (k) => storageMap.delete(String(k)),
  };

  const toasts = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const document = {
    visibilityState: 'visible',
    body: makeEl('body'),
    querySelector: () => null,
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
  };

  const windowObj = {
    devicePixelRatio: 1,
    location: { origin: 'https://preview.example.vercel.app', href: 'https://preview.example.vercel.app/' },
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
  };

  const navigatorObj = {
    userAgent,
    platform: 'Win32',
    maxTouchPoints: 0,
    onLine: true,
    mediaSession: {
      playbackState: 'none',
      setActionHandler: () => {},
      setPositionState: () => {},
    },
  };

  const state = {
    queue: [],
    userQueue: [],
    idx: 0,
    likedIds: [],
    libraryIds: [],
    library: [],
    playlists: {},
    playHistory: [],
    dislikedSongs: [],
    playing: false,
    loading: false,
    loaded: false,
    userPaused: false,
    repeat: 0,
    shuffle: false,
    currentTrack: null,
  };

  const ui = {
    toasts,
    updateMetadata: () => {},
    setPlayerLoading: (v) => { ui.lastLoading = v; },
    updatePlayBtn: () => {},
    renderQueue: () => {},
    renderHistory: () => {},
    enableControls: () => {},
    showToast: (msg, type, dur) => toasts.push({ msg, type, dur }),
  };
  windowObj.ui = ui;

  let nextCalls = 0;
  const intervals = [];
  const sandbox = {
    window: windowObj,
    document: autoLoadDocument ? document : undefined,
    navigator: navigatorObj,
    localStorage,
    fetch: fetchImpl,
    AbortController,
    DOMException: global.DOMException || Error,
    Audio: function MockAudio() { return makeEl('preload-audio'); },
    URL,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => { const id = { fn, ms }; intervals.push(id); return id; },
    clearInterval: () => {},
    console: { log() {}, warn() {}, error() {} },
    utils: { decodeHtml: (x) => x, deduplicateSongs: (xs) => xs, formatTime: (s) => String(s) },
    state,
    ui,
    persist: { save: () => {} },
    homeView: { renderRecentlyPlayed: () => {} },
    cloudLibrary: { flushPlaybackState: () => {} },
    isAudioContextInitialized: false,
    audioContext: null,
    currentProgress: 0,
    setupAudioContext: () => { sandbox.isAudioContextInitialized = true; },
    applyEqualizer: () => {},
    offlineStore: { isDownloaded: () => false, getPlayUrl: async () => null },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(apiSource, sandbox, { filename: 'api.js' });
  sandbox.mediaAPI = windowObj.mediaAPI;
  sandbox.jiosaavnAPI = windowObj.jiosaavnAPI;
  vm.runInContext(playerSource, sandbox, { filename: 'player.js' });
  sandbox.player = windowObj.player;

  const origNext = windowObj.player.next;
  windowObj.player.next = (...args) => { nextCalls += 1; return origNext(...args); };

  return {
    sandbox,
    window: windowObj,
    mediaAPI: windowObj.mediaAPI,
    player: windowObj.player,
    audio: audioEl,
    state,
    toasts,
    getNextCalls: () => nextCalls,
  };
}

test('D-Tunes API v2: searchSongs awaits stream host discovery and recovers from transient /config failures', async () => {
  let configCalls = 0;
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/api-v2/config')) {
      configCalls += 1;
      if (configCalls === 1) {
        // First startup /config fails (cold-start timeout / 502)
        return { ok: false, status: 502, json: async () => ({}) };
      }
      // Delay slightly so searchSongs would win a race if it didn't await discovery
      await new Promise((r) => setTimeout(r, 25));
      return {
        ok: true,
        status: 200,
        json: async () => ({ stream_base_url: 'https://stream.example.com/', stream_ready: true }),
      };
    }
    if (String(url).includes('/api-v2/search')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [{ id: 'i1o1p_DD6TU', title: 'Gehra Hua', artist: 'Arijit Singh', artwork: '', duration: 245 }],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const env = loadFrontendPipeline({ fetchImpl });
  // Wait for startup _discoverStreamBase() failure to finish
  await new Promise((r) => setTimeout(r, 20));

  const results = await env.mediaAPI.searchSongs('gehra hua', 10);
  assert.equal(results.length, 1);
  assert.equal(
    results[0].url,
    'https://stream.example.com/api-v2/stream/i1o1p_DD6TU',
    'searchSongs must retry /config after initial failure and await stream host before building track.url'
  );
  assert.ok(configCalls >= 2, 'failed startup /config must not poison _streamConfigPromise');

  // Cached hit must still keep the discovered stream host URL
  const cached = await env.mediaAPI.searchSongs('gehra hua', 10);
  assert.equal(cached[0].url, 'https://stream.example.com/api-v2/stream/i1o1p_DD6TU');
});

test('D-Tunes API v2: playDirect awaits stream host and overrides stale tunnel URLs even for recommendation tracks', async () => {
  const loadedUrls = [];
  const fetchImpl = async (url) => {
    if (String(url).includes('/api-v2/config')) {
      await new Promise((r) => setTimeout(r, 25));
      return {
        ok: true,
        status: 200,
        json: async () => ({ stream_base_url: 'https://live-stream.example.com', stream_ready: true }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const env = loadFrontendPipeline({
    fetchImpl,
    audioFactory: (el) => {
      el.play = async () => {
        loadedUrls.push(el.src);
        el.paused = false;
        el.readyState = 4;
        el.dispatch('playing');
      };
      return el;
    },
  });

  await env.player.playDirect({
    id: 'i1o1p_DD6TU',
    name: 'Gehra Hua',
    artist: 'Arijit Singh',
    source: 'recommendation',
    url: 'https://dead-old.trycloudflare.com/api-v2/stream/i1o1p_DD6TU',
  });

  assert.equal(loadedUrls.length, 1);
  assert.equal(
    loadedUrls[0],
    'https://live-stream.example.com/api-v2/stream/i1o1p_DD6TU',
    'playDirect must await discoverStreamHost and replace stale stream URLs for YouTube IDs regardless of track.source'
  );
  assert.equal(env.state.currentTrack.url, 'https://live-stream.example.com/api-v2/stream/i1o1p_DD6TU');
});

test('D-Tunes API v2: recoverFromAudioError probes /resolve without ?refresh=1 first and preserves newly-cached streams', async () => {
  const fetchUrls = [];
  const playedSrcs = [];
  let failFirstPlay = true;

  const fetchImpl = async (url) => {
    const strUrl = String(url);
    fetchUrls.push(strUrl);
    if (strUrl.includes('/api-v2/config')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ stream_base_url: 'https://stream.example.com', stream_ready: true }),
      };
    }
    if (strUrl.includes('/api-v2/resolve/i1o1p_DD6TU')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'i1o1p_DD6TU',
          title: 'Gehra Hua',
          artist: 'Arijit Singh',
          artwork: '',
          duration: 245,
          stream_url: 'https://rr1.googlevideo.com/videoplayback',
          ext: 'm4a',
          cached: true,
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const env = loadFrontendPipeline({
    fetchImpl,
    audioFactory: (el) => {
      el.play = async () => {
        playedSrcs.push(el.src);
        if (failFirstPlay) {
          failFirstPlay = false;
          el.error = { code: 4 };
          el.dispatch('error');
          throw Object.assign(new Error('NotSupportedError'), { name: 'NotSupportedError' });
        }
        el.error = null;
        el.paused = false;
        el.readyState = 4;
        el.dispatch('playing');
      };
      return el;
    },
  });

  await env.player.playDirect({
    id: 'i1o1p_DD6TU',
    name: 'Gehra Hua',
    artist: 'Arijit Singh',
    source: 'youtube',
  });

  const resolveCalls = fetchUrls.filter((u) => u.includes('/api-v2/resolve/i1o1p_DD6TU'));
  assert.equal(resolveCalls.length, 1);
  assert.ok(!resolveCalls[0].includes('refresh=1'), 'probe /resolve must NOT pass ?refresh=1');
  assert.equal(playedSrcs.length, 2);
  assert.ok(!playedSrcs[1].includes('refresh=1'), 'warm-cache retry must NOT throw away newly cached stream with ?refresh=1');
  assert.equal(env.state.playing, true);
  assert.equal(env.getNextCalls(), 0);
});

test('D-Tunes API v2: recoverFromAudioError surfaces backend detail.code and skips futile retries on youtube_blocked', async () => {
  const fetchUrls = [];
  const playedSrcs = [];

  const fetchImpl = async (url) => {
    const strUrl = String(url);
    fetchUrls.push(strUrl);
    if (strUrl.includes('/api-v2/config')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ stream_base_url: 'https://stream.example.com', stream_ready: true }),
      };
    }
    if (strUrl.includes('/api-v2/resolve/i1o1p_DD6TU')) {
      return {
        ok: false,
        status: 502,
        json: async () => ({
          detail: { error: 'Unable to resolve audio stream', code: 'youtube_blocked' },
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const env = loadFrontendPipeline({
    fetchImpl,
    audioFactory: (el) => {
      el.play = async () => {
        playedSrcs.push(el.src);
        el.error = { code: 4 };
        el.dispatch('error');
        throw Object.assign(new Error('NotSupportedError'), { name: 'NotSupportedError' });
      };
      return el;
    },
  });

  env.state.queue = [
    { id: 'i1o1p_DD6TU', name: 'Gehra Hua', source: 'youtube' },
    { id: 'dQw4w9WgXcQ', name: 'Next Song', source: 'youtube' },
  ];

  await env.player.playDirect(env.state.queue[0]);

  assert.equal(playedSrcs.length, 1, 'must NOT burn a second <audio> ?refresh=1 retry when backend reports youtube_blocked');
  assert.equal(env.getNextCalls(), 0, 'must NOT auto-skip queue on server-wide youtube_blocked');
  assert.ok(env.toasts.some((t) => /bot-check|cookies|proxy/i.test(t.msg)), 'must surface truthful bot-check reason');
});

test('D-Tunes API v2: NotAllowedError autoplay block pauses cleanly without wiping stream or skipping', async () => {
  const playedSrcs = [];
  const fetchUrls = [];

  const fetchImpl = async (url) => {
    fetchUrls.push(String(url));
    if (String(url).includes('/api-v2/config')) {
      return { ok: true, status: 200, json: async () => ({ stream_base_url: 'https://stream.example.com', stream_ready: true }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const env = loadFrontendPipeline({
    fetchImpl,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    audioFactory: (el) => {
      el.play = async () => {
        playedSrcs.push(el.src);
        throw Object.assign(new Error('play() failed because user did not interact'), { name: 'NotAllowedError' });
      };
      return el;
    },
  });

  env.state.queue = [
    { id: 'i1o1p_DD6TU', name: 'Gehra Hua', source: 'youtube' },
    { id: 'dQw4w9WgXcQ', name: 'Next Song', source: 'youtube' },
  ];

  await env.player.playDirect(env.state.queue[0]);

  assert.equal(playedSrcs.length, 1);
  assert.equal(fetchUrls.filter((u) => u.includes('/resolve/')).length, 0, 'NotAllowedError must not trigger stream error recovery');
  assert.equal(env.getNextCalls(), 0, 'NotAllowedError must not skip to next track');
  assert.equal(env.state.userPaused, true);
  assert.equal(env.state.loaded, true);
});

test('D-Tunes API v2: recoverFromAudioError diagnoses dead stream host as stream_host_unreachable', async () => {
  const fetchImpl = async (url) => {
    const strUrl = String(url);
    if (strUrl.includes('/api-v2/config')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ stream_base_url: 'https://dead-tunnel.trycloudflare.com', stream_ready: true }),
      };
    }
    // Simulate DNS/CORS/tunnel death when probing the dedicated stream host
    throw new TypeError('Failed to fetch');
  };

  const env = loadFrontendPipeline({
    fetchImpl,
    audioFactory: (el) => {
      el.play = async () => {
        el.error = { code: 2 };
        el.dispatch('error');
        throw Object.assign(new Error('Network error'), { name: 'NotSupportedError' });
      };
      return el;
    },
  });

  env.state.queue = [
    { id: 'i1o1p_DD6TU', name: 'Gehra Hua', source: 'youtube' },
    { id: 'dQw4w9WgXcQ', name: 'Next Song', source: 'youtube' },
  ];

  await env.player.playDirect(env.state.queue[0]);

  assert.equal(env.getNextCalls(), 0, 'must not skip queue when stream backend host is unreachable');
  assert.ok(env.toasts.some((t) => /unreachable|offline/i.test(t.msg)), 'must inform user that streaming server is unreachable');
});

test('D-Tunes API v2: desktop CORS failure falls back cleanly before AudioContext locks element', async () => {
  const playAttempts = [];

  const fetchImpl = async (url) => {
    const strUrl = String(url);
    if (strUrl.includes('/api-v2/config')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ stream_base_url: 'https://stream.example.com', stream_ready: true }),
      };
    }
    if (strUrl.includes('/api-v2/resolve/i1o1p_DD6TU')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'i1o1p_DD6TU',
          title: 'Gehra Hua',
          artist: 'Arijit Singh',
          artwork: '',
          duration: 245,
          stream_url: 'https://rr1.googlevideo.com/videoplayback',
          ext: 'm4a',
          cached: false,
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const env = loadFrontendPipeline({
    fetchImpl,
    audioFactory: (el) => {
      el.play = async () => {
        playAttempts.push({ src: el.src, crossOrigin: el.crossOrigin });
        if (el.crossOrigin === 'anonymous') {
          el.error = { code: 4 };
          el.dispatch('error');
          throw Object.assign(new Error('CORS blocked'), { name: 'NotSupportedError' });
        }
        el.error = null;
        el.paused = false;
        el.readyState = 4;
        el.dispatch('playing');
      };
      return el;
    },
  });

  await env.player.playDirect({ id: 'i1o1p_DD6TU', name: 'Gehra Hua', source: 'youtube' });

  assert.equal(playAttempts.length, 3, 'initial CORS attempt + warm CORS retry + no-CORS fallback');
  assert.equal(playAttempts[2].crossOrigin, null, 'fallback must strip crossOrigin when CORS rejects healthy backend stream');
  assert.equal(env.state.playing, true);
  assert.equal(env.sandbox.isAudioContextInitialized, false, 'AudioContext must not attach and mute audio on no-CORS fallback');
});

test('D-Tunes API v2: sw.js never intercepts /api-v2/*, stream paths, trycloudflare hosts, audio destinations, or Range requests', () => {
  const swSource = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');
  let fetchHandler = null;
  const self = {
    location: { origin: 'https://preview.example.vercel.app' },
    addEventListener: (type, fn) => { if (type === 'fetch') fetchHandler = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [] },
  };
  const ctx = vm.createContext({
    self,
    caches: { open: async () => ({ match: async () => null, put: async () => {} }), keys: async () => [], delete: async () => true },
    fetch: async () => new Response('ok'),
    Response,
    Request,
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(swSource, ctx, { filename: 'sw.js' });

  const cases = [
    { url: 'https://preview.example.vercel.app/api-v2/config' },
    { url: 'https://preview.example.vercel.app/api-v2/stream/i1o1p_DD6TU' },
    { url: 'https://preview.example.vercel.app/api-v2/stream/i1o1p_DD6TU', mode: 'navigate' },
    { url: 'https://preview.example.vercel.app/api-v2/resolve/i1o1p_DD6TU' },
    { url: 'https://stream-tunnel.trycloudflare.com/api-v2/stream/i1o1p_DD6TU' },
    { url: 'https://preview.example.vercel.app/stream/i1o1p_DD6TU' },
    { url: 'https://cdn.example.com/audio-chunk', destination: 'audio' },
    { url: 'https://preview.example.vercel.app/media.bin', headers: { Range: 'bytes=0-1' } },
  ];

  for (const c of cases) {
    let intercepted = false;
    const req = {
      url: c.url,
      method: 'GET',
      mode: c.mode || 'cors',
      destination: c.destination || '',
      headers: new Headers(c.headers || {}),
    };
    fetchHandler({ request: req, respondWith: () => { intercepted = true; } });
    assert.equal(intercepted, false, `sw.js must bypass ${c.url} (mode=${req.mode}, dest=${req.destination})`);
  }
});

test('D-Tunes API v2: searchSongs prewarms top 2 tracks via /api-v2/prewarm and deduplicates repeated queries', async () => {
  const prewarmUrls = [];
  const fetchImpl = async (url) => {
    const strUrl = String(url);
    if (strUrl.includes('/api-v2/config')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ stream_base_url: 'https://stream.example.com', stream_ready: true }),
      };
    }
    if (strUrl.includes('/api-v2/search')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            { id: 'GX9x62kFsVU', title: 'Gehra Hua', artist: 'Arijit', artwork: '', duration: 231 },
            { id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', artist: 'Rick', artwork: '', duration: 213 },
            { id: 'JGwWNGJdvx8', title: 'Shape of You', artist: 'Ed Sheeran', artwork: '', duration: 263 },
          ],
        }),
      };
    }
    if (strUrl.includes('/api-v2/prewarm')) {
      prewarmUrls.push(strUrl);
      return { ok: true, status: 202, json: async () => ({ queued: ['GX9x62kFsVU', 'dQw4w9WgXcQ'] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const env = loadFrontendPipeline({ fetchImpl });
  const results = await env.mediaAPI.searchSongs('gehra hua', 10);
  assert.equal(results.length, 3);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(prewarmUrls, [
    'https://stream.example.com/api-v2/prewarm?ids=GX9x62kFsVU%2CdQw4w9WgXcQ',
  ]);

  // Repeated search within 45 min must not spam /prewarm again for the same IDs
  await env.mediaAPI.searchSongs('gehra hua', 10);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(prewarmUrls.length, 1);
});
