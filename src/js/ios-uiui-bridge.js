/*
 * D'Tunes iOS UiUi JS <-> WASM Bridge
 *
 * Loaded lazily by src/js/ios-uiui-loader.js ONLY on iOS WebGL 2 sessions.
 * Connects C++20 DTunesIosWeb (ktiays/UiUi) to the real existing D'Tunes JS runtime
 * without altering Android MZB or Desktop bundles.
 */
(function () {
  'use strict';

  var SUPABASE_FEEDBACK_URL = 'https://gmwieijbrrztukqpfwkg.supabase.co/rest/v1/dtunes_feedback';
  var SUPABASE_FEEDBACK_KEY = 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';
  var JIOSAAVN_API_BASE = 'https://jiosaavn-api-taupe-phi.vercel.app/api';
  var MAX_CONCURRENT_IMAGES = 6;
  var EQ_BAND_KEYS = ['eq32', 'eq64', 'eq125', 'eq250', 'eq500', 'eq1k', 'eq2k', 'eq4k', 'eq8k', 'eq16k'];
  var DEFAULT_CHANGELOG = [
    {
      version: '1.6.1',
      date: '2026',
      title: 'Native iOS UiUi Shell',
      highlights: [
        'Rendered natively with ktiays/UiUi C++20 & WebGL 2 Liquid Glass.',
        'System Light & Dark appearance with safe-area & keyboard inset tracking.',
        'Full D\'Tunes playback, AI mixes, search, library, equalizer & offline sync.'
      ],
      expanded: true
    },
    {
      version: '1.5',
      date: '2026',
      title: 'AI Hub & Offline Encryption',
      highlights: [
        'Encrypted IndexedDB offline track caching with progress tracking.',
        'Daily Mixes, mix feedback controls & Vibe Mix prompt generation.',
        'D\'Tunes Wrapped 2026 stats and listening milestones.'
      ],
      expanded: false
    },
    {
      version: '1.4',
      date: '2025',
      title: 'Cloud Library & Imports',
      highlights: [
        'D\'Verse Google OAuth cloud sync across devices.',
        'Spotify & YouTube Music playlist importers.',
        '10-band graphic equalizer with studio presets.'
      ],
      expanded: false
    }
  ];

  var g = typeof window !== 'undefined' ? window : globalThis;
  var doc = typeof document !== 'undefined' ? document : null;

  var bridgeState = {
    mod: null,
    attached: false,
    origShowToast: null,
    audioEl: null,
    audioListeners: [],
    winListeners: [],
    vvListeners: [],
    mediaQuery: null,
    mediaListener: null,
    offlineUnsub: null,
    pollTimer: null,
    progressRaf: 0,
    lastProgressPushMs: 0,
    lastFingerprint: '',
    lastSearchQuery: '',
    lastSearchFilter: 'all',
    dailyMixesById: new Map(),
    cachedTrending: [],
    cachedReviews: [],
    cachedSpotifyMatches: [],
    cachedSpotifyTitle: '',
    cachedYtConfigLoaded: false,
    imageQueue: [],
    activeImageCount: 0,
    canceledImages: new Set(),
    inFlightImages: new Map(),
    inputElements: new Map(),
    inputStyleEl: null,
    inputLayerObserver: null,
    syncingInputValue: false,
    lastKeyboardInset: 0,
    lastViewportOffsetTop: 0
  };

  // ============================================================================
  // Safe WASM Memory & String Helpers
  // ============================================================================

  function isReady() {
    return Boolean(bridgeState.attached && bridgeState.mod);
  }

  function utf8ByteLength(str) {
    if (typeof TextEncoder === 'function') {
      return new TextEncoder().encode(str).length;
    }
    var len = 0;
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) len += 1;
      else if (code < 0x800) len += 2;
      else if (code >= 0xd800 && code <= 0xdbff) {
        len += 4;
        i++;
      } else len += 3;
    }
    return len;
  }

  function withUtf8(str, fn) {
    var mod = bridgeState.mod;
    if (!mod || typeof mod._dtunes_uiui_alloc !== 'function' || typeof mod.stringToUTF8 !== 'function') {
      return;
    }
    var text = str == null ? '' : String(str);
    var size = utf8ByteLength(text) + 1;
    var ptr = mod._dtunes_uiui_alloc(size);
    if (!ptr) return;
    try {
      mod.stringToUTF8(text, ptr, size);
      fn(ptr, mod);
    } finally {
      if (typeof mod._dtunes_uiui_free === 'function') {
        mod._dtunes_uiui_free(ptr);
      }
    }
  }

  function safeJsonParse(raw, fallback) {
    if (raw == null) return fallback;
    if (typeof raw === 'object') return raw;
    try {
      return JSON.parse(String(raw));
    } catch (_) {
      return fallback;
    }
  }

  function safeJsonStringify(value) {
    try {
      return JSON.stringify(value);
    } catch (_) {
      return '{}';
    }
  }

  function sendRpcResult(requestId, ok, payload) {
    var mod = bridgeState.mod;
    if (!mod || typeof mod._dtunes_uiui_rpc_result !== 'function') return;
    var json = payload === undefined ? 'null' : safeJsonStringify(payload);
    withUtf8(json, function (ptr) {
      mod._dtunes_uiui_rpc_result(requestId | 0, ok ? 1 : 0, ptr);
    });
  }

  function getAudioEl() {
    if (bridgeState.audioEl && (!doc || doc.contains(bridgeState.audioEl))) {
      return bridgeState.audioEl;
    }
    bridgeState.audioEl = doc && typeof doc.getElementById === 'function'
      ? doc.getElementById('audio-el')
      : null;
    return bridgeState.audioEl;
  }

  function getDTunesState() {
    return g.state || null;
  }

  function getPlayer() {
    return g.player || null;
  }

  function getUI() {
    return g.ui || null;
  }

  function getOfflineStore() {
    return g.offlineStore || null;
  }

  function isIosUA() {
    try {
      var nav = typeof navigator !== 'undefined' ? navigator : null;
      if (!nav) return false;
      var ua = nav.userAgent || '';
      return /iPhone|iPad|iPod/i.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1);
    } catch (_) {
      return false;
    }
  }

  function sanitizeImageUrl(url) {
    if (!url || typeof url !== 'string') return '';
    var trimmed = url.trim();
    if (!trimmed || trimmed === 'DTunes.svg' || trimmed.endsWith('/DTunes.svg')) return '';
    if (trimmed.indexOf('http://') === 0 || trimmed.indexOf('https://') === 0 ||
        trimmed.indexOf('/') === 0 || trimmed.indexOf('data:image/') === 0) {
      return trimmed;
    }
    return '';
  }

  function pickImageFromArray(imgField) {
    if (typeof imgField === 'string') return sanitizeImageUrl(imgField);
    if (Array.isArray(imgField) && imgField.length > 0) {
      var last = imgField[imgField.length - 1];
      var mid = imgField[Math.min(2, imgField.length - 1)];
      return sanitizeImageUrl((last && last.url) || (mid && mid.url) || (imgField[0] && imgField[0].url) || '');
    }
    return '';
  }

  function decodeHtmlEntities(str) {
    if (!str || typeof str !== 'string') return '';
    if (g.utils && typeof g.utils.decodeHtml === 'function') {
      try { return g.utils.decodeHtml(str); } catch (_) {}
    }
    return str
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#039;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  }

  function normalizeTrack(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
      return { id: raw, title: 'Unknown Track', artist: 'Unknown Artist' };
    }
    var st = getDTunesState();
    var player = getPlayer();
    var off = getOfflineStore();
    var id = String(raw.id || raw.trackId || raw.track_id || raw.saavn_id || raw.saavnId || '');
    var durationSec = Number(raw.durationSec || raw.duration || raw.duration_seconds || 0);
    if (!Number.isFinite(durationSec) || durationSec < 0) durationSec = 0;
    if (durationSec === 0 && Number(raw.durationMs || raw.duration_ms || 0) > 0) {
      durationSec = Number(raw.durationMs || raw.duration_ms) / 1000;
    }
    var liked = false;
    var disliked = false;
    var inLibrary = false;
    var downloaded = false;
    var dlProgress = 0;
    if (id && player) {
      try { if (typeof player.isLiked === 'function') liked = Boolean(player.isLiked(id)); } catch (_) {}
      try { if (typeof player.isDisliked === 'function') disliked = Boolean(player.isDisliked(id)); } catch (_) {}
      try { if (typeof player.isInLibrary === 'function') inLibrary = Boolean(player.isInLibrary(id)); } catch (_) {}
    } else if (id && st) {
      liked = (st.likedIds || []).some(function (x) { return String(typeof x === 'object' ? x.id : x) === id; });
      inLibrary = (st.libraryIds || []).some(function (x) { return String(typeof x === 'object' ? x.id : x) === id; });
    }
    if (id && off) {
      try { if (typeof off.isDownloaded === 'function') downloaded = Boolean(off.isDownloaded(id)); } catch (_) {}
      try {
        if (typeof off.getProgress === 'function') {
          var prog = off.getProgress(id);
          if (prog && typeof prog.fraction === 'number') dlProgress = prog.fraction;
          else if (prog && typeof prog.progress === 'number') dlProgress = prog.progress;
        }
      } catch (_) {}
    }
    return {
      id: id,
      storeId: raw.storeId ? String(raw.storeId) : '',
      title: decodeHtmlEntities(raw.title || raw.name || 'Unknown Track'),
      artist: decodeHtmlEntities(raw.artist || raw.primaryArtists || raw.primary_artists || 'Unknown Artist'),
      artistId: raw.artistId ? String(raw.artistId) : '',
      album: decodeHtmlEntities(typeof raw.album === 'object' && raw.album ? (raw.album.name || '') : (raw.album || '')),
      albumId: raw.albumId ? String(raw.albumId) : (raw.album && typeof raw.album === 'object' && raw.album.id ? String(raw.album.id) : ''),
      artworkUrl: sanitizeImageUrl(raw.artworkUrl || raw.artwork_url || raw.img || raw.image_url || pickImageFromArray(raw.image)),
      year: raw.year ? String(raw.year) : '',
      language: raw.language ? String(raw.language) : '',
      label: raw.label ? String(raw.label) : '',
      quality: raw.quality ? String(raw.quality) : '',
      bitrate: raw.bitrate ? String(raw.bitrate) : '',
      url: raw.url || raw.play_url || '',
      durationSec: durationSec,
      playedAtMs: Number(raw.playedAtMs || raw.playedAt || raw.played_at_ms || 0) || 0,
      explicitContent: Boolean(raw.explicitContent || raw.explicit || raw.explicit_content),
      liked: liked,
      disliked: disliked,
      inLibrary: inLibrary,
      downloaded: downloaded,
      downloadProgress: Math.max(0, Math.min(1, dlProgress))
    };
  }

  function normalizeTrackArray(arr, limit) {
    if (!Array.isArray(arr)) return [];
    var cap = limit ? Math.min(arr.length, limit) : arr.length;
    var out = [];
    for (var i = 0; i < cap; i++) {
      var t = normalizeTrack(arr[i]);
      if (t) out.push(t);
    }
    return out;
  }

  function normalizeAlbum(raw) {
    if (!raw) return null;
    return {
      id: String(raw.id || raw.albumId || ''),
      title: decodeHtmlEntities(raw.title || raw.name || 'Unknown Album'),
      artist: decodeHtmlEntities(raw.artist || raw.subtitle || raw.primaryArtists || ''),
      artistId: raw.artistId ? String(raw.artistId) : '',
      artworkUrl: sanitizeImageUrl(raw.artworkUrl || raw.img || pickImageFromArray(raw.image)),
      year: raw.year ? String(raw.year) : '',
      language: raw.language ? String(raw.language) : '',
      trackCount: Number(raw.trackCount || raw.songCount || (Array.isArray(raw.songs) ? raw.songs.length : 0)) || 0,
      inLibrary: Boolean(raw.inLibrary)
    };
  }

  function normalizeArtist(raw) {
    if (!raw) return null;
    var st = getDTunesState();
    var id = String(raw.id || raw.artistId || '');
    var name = decodeHtmlEntities(raw.name || raw.title || 'Unknown Artist');
    var following = Boolean(raw.following || raw.liked);
    if (!following && st && Array.isArray(st.likedArtists)) {
      following = st.likedArtists.some(function (a) {
        return (id && String(a.id || '') === id) || (name && String(a.name || '') === name);
      });
    }
    return {
      id: id || name,
      name: name,
      imageUrl: sanitizeImageUrl(raw.imageUrl || raw.img || pickImageFromArray(raw.image)),
      subtitle: raw.subtitle ? String(raw.subtitle) : '',
      playCount: Number(raw.playCount || raw.plays || 0) || 0,
      following: following
    };
  }

  // ============================================================================
  // Snapshot Builders
  // ============================================================================

  function buildPlaybackSnapshot() {
    var st = getDTunesState() || {};
    var audio = getAudioEl();
    var current = st.currentTrack ? normalizeTrack(st.currentTrack) : null;
    var currentTimeSec = audio && Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0;
    var durationSec = audio && Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : (current ? current.durationSec : 0);
    var bufferedEndSec = 0;
    try {
      if (audio && audio.buffered && audio.buffered.length > 0) {
        bufferedEndSec = audio.buffered.end(audio.buffered.length - 1);
      }
    } catch (_) {}
    return {
      hasTrack: Boolean(current && (current.id || current.title)),
      currentTrack: current,
      currentTimeSec: currentTimeSec,
      durationSec: durationSec,
      bufferedEndSec: bufferedEndSec,
      playing: Boolean(st.playing || (audio && !audio.paused && !audio.ended)),
      loading: Boolean(st.loading),
      shuffle: Boolean(st.shuffle),
      repeat: Number.isFinite(st.repeat) ? st.repeat : 0,
      volume: audio && Number.isFinite(audio.volume) ? audio.volume : 1.0,
      isIosUserAgent: isIosUA(),
      queueIndex: Number.isFinite(st.idx) ? st.idx : -1,
      userQueue: normalizeTrackArray(st.userQueue, 200),
      queue: normalizeTrackArray(st.queue, 200),
      playHistory: normalizeTrackArray(st.playHistory, 100)
    };
  }

  function buildMixCard(raw, idx) {
    if (!raw) return null;
    var id = String(raw.id || raw.mixKey || raw.playlistId || ('mix_' + idx));
    var tracks = normalizeTrackArray(raw.songs || raw.tracks || [], 50);
    var art = sanitizeImageUrl(raw.artworkUrl || raw.img || (tracks[0] ? tracks[0].artworkUrl : ''));
    var rating = 0;
    try {
      if (g.aiHome && typeof g.aiHome.getMixRating === 'function') {
        var r = g.aiHome.getMixRating(id);
        if (r && r.isLiked === true) rating = 1;
        else if (r && r.isLiked === false) rating = -1;
      }
    } catch (_) {}
    var card = {
      id: id,
      title: String(raw.title || raw.name || 'Daily Mix'),
      subtitle: String(raw.subtitle || raw.categoryTitle || raw.description || ''),
      reason: String(raw.reason || ''),
      artworkUrl: art,
      kind: String(raw.kind || 'daily'),
      trackCount: tracks.length,
      userRating: rating,
      saved: Boolean(raw.saved),
      tracks: tracks
    };
    bridgeState.dailyMixesById.set(id, { id: id, title: card.title, songs: raw.songs || raw.tracks || [] });
    return card;
  }

  function buildHomeSnapshot() {
    var st = getDTunesState() || {};
    var trending = bridgeState.cachedTrending;
    if ((!trending || trending.length === 0) && g.aiHome && typeof g.aiHome.readTrendingCache === 'function') {
      try {
        var cached = g.aiHome.readTrendingCache();
        if (cached && Array.isArray(cached.songs)) {
          trending = cached.songs;
          bridgeState.cachedTrending = trending;
        }
      } catch (_) {}
    }
    var dailyMixes = [];
    if (bridgeState.dailyMixesById.size > 0) {
      var idx = 0;
      bridgeState.dailyMixesById.forEach(function (item) {
        var card = buildMixCard(item, idx++);
        if (card) dailyMixes.push(card);
      });
    } else if (g.ai && typeof g.ai.getLocalYourMix === 'function') {
      try {
        var localMix = g.ai.getLocalYourMix();
        if (localMix && Array.isArray(localMix.songs) && localMix.songs.length > 0) {
          dailyMixes.push(buildMixCard(localMix, 0));
        }
      } catch (_) {}
    }
    return {
      loading: false,
      refreshingMixes: false,
      lastError: '',
      wrapped: {
        available: true,
        year: 2026,
        title: "D'Tunes Wrapped 2026",
        subtitle: 'See your top tracks, artists & listening milestones',
        route: '/wrapped'
      },
      dailyMixes: dailyMixes,
      forYouSongs: normalizeTrackArray(st.forYouSongs, 40),
      quickPicks: normalizeTrackArray(st.quickPicks, 40),
      trending: normalizeTrackArray(trending, 30),
      recentlyPlayed: normalizeTrackArray(st.playHistory, 24)
    };
  }

  function buildSearchSnapshot() {
    var st = getDTunesState() || {};
    var history = (Array.isArray(st.searchHistory) ? st.searchHistory : []).slice(0, 25).map(function (entry, i) {
      if (typeof entry === 'string') {
        return { id: entry, query: entry, type: 'query', subtitle: '', artworkUrl: '', targetId: entry };
      }
      var id = String(entry.id || entry.target_id || entry.query || ('s_' + i));
      return {
        id: id,
        query: decodeHtmlEntities(entry.query || entry.name || entry.title || ''),
        type: String(entry.type || 'query'),
        subtitle: decodeHtmlEntities(entry.subtitle || entry.artist || ''),
        artworkUrl: sanitizeImageUrl(entry.artworkUrl || entry.img || ''),
        targetId: String(entry.targetId || entry.id || id)
      };
    });
    return {
      query: bridgeState.lastSearchQuery,
      filter: bridgeState.lastSearchFilter,
      history: history
    };
  }

  function buildPlaylistsSnapshot() {
    var st = getDTunesState() || {};
    var out = [];
    var likedSongs = Array.isArray(st.likedIds) ? st.likedIds : [];
    out.push({
      id: 'Liked Songs',
      name: 'Liked Songs',
      owner: st.username || 'You',
      subtitle: likedSongs.length + (likedSongs.length === 1 ? ' song' : ' songs'),
      description: 'Your favorite tracks',
      artworkUrl: '',
      mosaicUrls: [],
      style: { colorHex: '#FF2D55', accentHex: '#FF375F', icon: 'heart.fill', shape: 'rounded', cornerRadius: 16, starSides: 5 },
      trackCount: likedSongs.length,
      isAiGenerated: false,
      isSavedInLibrary: true,
      userRating: 0
    });
    var pls = st.playlists || {};
    var styles = st.playlistStyles || {};
    Object.keys(pls).forEach(function (name) {
      var songs = Array.isArray(pls[name]) ? pls[name] : [];
      var s = styles[name] || {};
      var mosaic = [];
      for (var i = 0; i < songs.length && mosaic.length < 4; i++) {
        var u = sanitizeImageUrl(songs[i] && (songs[i].img || songs[i].artworkUrl));
        if (u && mosaic.indexOf(u) === -1) mosaic.push(u);
      }
      out.push({
        id: name,
        name: name,
        owner: st.username || 'You',
        subtitle: songs.length + (songs.length === 1 ? ' song' : ' songs'),
        description: '',
        artworkUrl: mosaic[0] || '',
        mosaicUrls: mosaic,
        style: {
          colorHex: s.color || s.colorHex || '#0088FF',
          accentHex: s.accent || s.accentHex || '',
          icon: s.icon || 'music.note.list',
          shape: s.shape || 'rounded',
          cornerRadius: Number(s.cornerRadius) || 16,
          starSides: Number(s.starSides) || 5
        },
        trackCount: songs.length,
        isAiGenerated: false,
        isSavedInLibrary: true,
        userRating: 0
      });
    });
    return out;
  }

  function buildDownloadsSnapshot() {
    var off = getOfflineStore();
    if (!off) {
      return { supported: false, memoryOnly: true, usedBytes: 0, quotaBytes: 0, usageText: '0 B', quotaText: '', items: [] };
    }
    var usage = { count: 0, bytes: 0 };
    try { if (typeof off.usage === 'function') usage = off.usage() || usage; } catch (_) {}
    var supported = true;
    var memoryOnly = false;
    try { if (typeof off.supported === 'function') supported = Boolean(off.supported()); } catch (_) {}
    try { if (typeof off.isMemoryOnly === 'function') memoryOnly = Boolean(off.isMemoryOnly()); } catch (_) {}
    return {
      supported: supported,
      memoryOnly: memoryOnly,
      usedBytes: Number(usage.bytes || 0) || 0,
      quotaBytes: 0,
      usageText: formatBytes(usage.bytes || 0),
      quotaText: ''
    };
  }

  function formatBytes(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
    return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function buildLibrarySnapshot() {
    var st = getDTunesState() || {};
    var artists = (Array.isArray(st.likedArtists) ? st.likedArtists : []).map(normalizeArtist).filter(Boolean);
    var liked = normalizeTrackArray(st.likedIds, 500);
    var history = normalizeTrackArray(st.playHistory, 200);
    return {
      playlists: buildPlaylistsSnapshot(),
      likedSongs: liked,
      artists: artists,
      albums: [],
      downloads: buildDownloadsSnapshot(),
      history: history
    };
  }

  function buildEqualizerSnapshot() {
    var st = getDTunesState() || {};
    var eq = st.equalizer || {};
    var bandsDb = EQ_BAND_KEYS.map(function (k) {
      var val = Number(eq[k]);
      return Number.isFinite(val) ? Math.max(-12, Math.min(12, val)) : 0;
    });
    var presetId = 'custom';
    var flat = bandsDb.every(function (v) { return Math.abs(v) < 0.01; });
    if (flat) presetId = 'flat';
    return { presetId: presetId, bandsDb: bandsDb };
  }

  function buildSleepTimerSnapshot() {
    var timer = g.sleepTimer;
    if (!timer || timer.mode === 'off') {
      return { active: false, endOfTrack: false, remainingSec: 0, customMinutes: 30, label: '' };
    }
    if (timer.mode === 'end-of-track') {
      return { active: true, endOfTrack: true, remainingSec: 0, customMinutes: 30, label: 'End of track' };
    }
    var remainingSec = Math.max(0, ((Number(timer.targetEndTime) || 0) - Date.now()) / 1000);
    var m = Math.floor(remainingSec / 60);
    var s = Math.floor(remainingSec % 60);
    return {
      active: remainingSec > 0,
      endOfTrack: false,
      remainingSec: remainingSec,
      customMinutes: 30,
      label: (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s
    };
  }

  function readAppearanceSetting() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        var saved = localStorage.getItem('dtunes-uiui-appearance');
        if (saved === 'light' || saved === 'dark') return saved;
      }
    } catch (_) {}
    if (g.uiuiAppearance === 'light' || g.uiuiAppearance === 'dark') return g.uiuiAppearance;
    return 'system';
  }

  function buildSettingsSnapshot() {
    var st = getDTunesState() || {};
    var off = getOfflineStore();
    return {
      appearance: readAppearanceSetting(),
      quality: st.quality || 'high',
      equalizer: buildEqualizerSnapshot(),
      sleepTimer: buildSleepTimerSnapshot(),
      offlineSupport: off && typeof off.supported === 'function' ? Boolean(off.supported()) : true,
      appCacheInfoReady: true,
      appVersion: '1.6.1'
    };
  }

  function buildAuthSnapshot() {
    var st = getDTunesState() || {};
    var cl = g.cloudLibrary || {};
    var dv = g.dverse || {};
    var user = cl.session && cl.session.user ? cl.session.user : null;
    var isDev = false;
    try { if (typeof g.isAuthorizedDev === 'function') isDev = Boolean(g.isAuthorizedDev()); } catch (_) {}
    return {
      configured: Boolean(dv.isConfigured),
      signedIn: Boolean(user),
      isAuthorizedDev: isDev,
      userId: user ? String(user.id || '') : '',
      username: st.username || (user && user.user_metadata && user.user_metadata.full_name) || 'Guest User',
      email: user ? String(user.email || '') : '',
      avatarUrl: sanitizeImageUrl(st.avatarUrl || (user && user.user_metadata && user.user_metadata.avatar_url) || '')
    };
  }

  function buildFullSnapshot() {
    return {
      playback: buildPlaybackSnapshot(),
      home: buildHomeSnapshot(),
      search: buildSearchSnapshot(),
      library: buildLibrarySnapshot(),
      settings: buildSettingsSnapshot(),
      auth: buildAuthSnapshot(),
      changelog: DEFAULT_CHANGELOG
    };
  }

  function computeFingerprint() {
    var st = getDTunesState() || {};
    var cl = g.cloudLibrary || {};
    var off = getOfflineStore();
    var timer = g.sleepTimer;
    var audio = getAudioEl();
    var dlCount = 0;
    try { if (off && typeof off.usage === 'function') dlCount = (off.usage() || {}).count || 0; } catch (_) {}
    return [
      st.currentTrack ? st.currentTrack.id : '',
      st.playing || (audio && !audio.paused) ? 1 : 0,
      st.loading ? 1 : 0,
      st.shuffle ? 1 : 0,
      st.repeat || 0,
      (st.queue || []).length,
      (st.userQueue || []).length,
      (st.playHistory || []).length,
      (st.likedIds || []).length,
      (st.likedArtists || []).length,
      Object.keys(st.playlists || {}).sort().join(','),
      (st.searchHistory || []).length,
      st.quality || 'high',
      st.username || '',
      cl.session && cl.session.user ? cl.session.user.id : '',
      timer ? timer.mode : 'off',
      dlCount,
      readAppearanceSetting(),
      JSON.stringify(st.equalizer || {})
    ].join('|');
  }

  // ============================================================================
  // Push Helpers (JS -> WASM)
  // ============================================================================

  function pushState() {
    if (!isReady()) return;
    var mod = bridgeState.mod;
    if (typeof mod._dtunes_uiui_set_state_json !== 'function') return;
    var json = safeJsonStringify(buildFullSnapshot());
    withUtf8(json, function (ptr) {
      mod._dtunes_uiui_set_state_json(ptr);
    });
    bridgeState.lastFingerprint = computeFingerprint();
  }

  function pushChannel(channel, payload) {
    if (!isReady()) return;
    var mod = bridgeState.mod;
    if (typeof mod._dtunes_uiui_set_channel_json !== 'function') return;
    var chStr = String(channel || '');
    var json = safeJsonStringify(payload);
    withUtf8(chStr, function (chPtr) {
      withUtf8(json, function (jsonPtr) {
        mod._dtunes_uiui_set_channel_json(chPtr, jsonPtr);
      });
    });
  }

  function pushLyrics(payload) {
    if (!isReady()) return;
    var mod = bridgeState.mod;
    if (typeof mod._dtunes_uiui_set_lyrics_json !== 'function') return;
    withUtf8(safeJsonStringify(payload), function (ptr) {
      mod._dtunes_uiui_set_lyrics_json(ptr);
    });
  }

  function pushProgress() {
    if (!isReady()) return;
    var mod = bridgeState.mod;
    if (typeof mod._dtunes_uiui_set_progress !== 'function') return;
    var st = getDTunesState() || {};
    var audio = getAudioEl();
    var cur = audio && Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0;
    var dur = audio && Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : (st.currentTrack ? Number(st.currentTrack.duration || st.currentTrack.durationSec || 0) : 0);
    var bufEnd = 0;
    try {
      if (audio && audio.buffered && audio.buffered.length > 0) {
        bufEnd = audio.buffered.end(audio.buffered.length - 1);
      }
    } catch (_) {}
    var playing = (st.playing || (audio && !audio.paused && !audio.ended)) ? 1 : 0;
    var loading = st.loading ? 1 : 0;
    var shuffle = st.shuffle ? 1 : 0;
    var repeat = Number.isFinite(st.repeat) ? st.repeat : 0;
    mod._dtunes_uiui_set_progress(cur, dur, bufEnd, playing, loading, shuffle, repeat);
  }

  function mapToastKind(kind) {
    if (typeof kind === 'number') return Math.max(0, Math.min(3, kind | 0));
    var s = String(kind || 'info').toLowerCase();
    if (s === 'success' || s === 'ok') return 1;
    if (s === 'warning' || s === 'warn') return 2;
    if (s === 'error' || s === 'danger' || s === 'fail') return 3;
    return 0;
  }

  function pushToast(message, kind, durationSec) {
    if (!isReady() || !message) return;
    var mod = bridgeState.mod;
    if (typeof mod._dtunes_uiui_push_toast !== 'function') return;
    var dur = Number(durationSec);
    if (!Number.isFinite(dur) || dur <= 0) dur = 2.6;
    if (dur > 20) dur = dur / 1000; // Accept ms from ui.showToast(msg, type, 3000)
    withUtf8(String(message), function (ptr) {
      mod._dtunes_uiui_push_toast(ptr, mapToastKind(kind), dur);
    });
  }

  function setAppearance(mode) {
    var numeric = 0;
    var str = 'system';
    if (mode === 1 || mode === 'light') { numeric = 1; str = 'light'; }
    else if (mode === 2 || mode === 'dark') { numeric = 2; str = 'dark'; }

    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        if (str === 'system') localStorage.removeItem('dtunes-uiui-appearance');
        else localStorage.setItem('dtunes-uiui-appearance', str);
      }
    } catch (_) {}

    if (str === 'system') {
      try { delete g.uiuiAppearance; } catch (_) { g.uiuiAppearance = undefined; }
      if (doc && doc.documentElement) doc.documentElement.removeAttribute('data-appearance');
    } else {
      g.uiuiAppearance = str;
      if (doc && doc.documentElement) doc.documentElement.setAttribute('data-appearance', str);
    }

    var darkResolved = str === 'dark' || (str === 'system' && Boolean(g.matchMedia && g.matchMedia('(prefers-color-scheme: dark)').matches));
    applyInputTheme(darkResolved);

    if (isReady() && typeof bridgeState.mod._dtunes_uiui_set_appearance === 'function') {
      bridgeState.mod._dtunes_uiui_set_appearance(numeric);
    }
  }

  function setSafeArea(top, left, bottom, right) {
    var t = Math.max(0, Number(top) || 0);
    var l = Math.max(0, Number(left) || 0);
    var b = Math.max(0, Number(bottom) || 0);
    var r = Math.max(0, Number(right) || 0);
    g.uiuiSafeAreaInsets = { top: t, left: l, bottom: b, right: r };
    if (isReady() && typeof bridgeState.mod._dtunes_uiui_set_safe_area === 'function') {
      bridgeState.mod._dtunes_uiui_set_safe_area(t, l, b, r);
    }
  }

  function setKeyboardInset(insetPt, viewportOffsetTopPt) {
    var inset = Math.max(0, Number(insetPt) || 0);
    var offTop = Number(viewportOffsetTopPt) || 0;
    bridgeState.lastKeyboardInset = inset;
    bridgeState.lastViewportOffsetTop = offTop;
    if (isReady() && typeof bridgeState.mod._dtunes_uiui_set_keyboard_inset === 'function') {
      bridgeState.mod._dtunes_uiui_set_keyboard_inset(inset, offTop);
    }
  }

  function refreshDownloadsList() {
    var off = getOfflineStore();
    if (!off || typeof off.list !== 'function') {
      pushChannel('downloads', buildDownloadsSnapshot());
      return;
    }
    off.list().then(function (metas) {
      var snap = buildDownloadsSnapshot();
      snap.items = (Array.isArray(metas) ? metas : []).map(function (meta) {
        var t = normalizeTrack(meta.track || meta);
        return {
          trackId: String(meta.id || (t ? t.id : '')),
          track: t,
          bytes: Number(meta.size || 0) || 0,
          progress: 1.0,
          status: 'downloaded',
          progressText: formatBytes(meta.size || 0)
        };
      });
      pushChannel('downloads', snap);
    }).catch(function () {
      pushChannel('downloads', buildDownloadsSnapshot());
    });
  }

  // ============================================================================
  // Synchronous Audio Gesture Helper
  // ============================================================================

  function primeAudioGesture() {
    var audio = getAudioEl();
    if (!audio) return;
    try {
      // Touch audio synchronously inside the user gesture stack so iOS Safari preserves unlock.
      if (audio.paused && audio.src && typeof audio.play === 'function') {
        var p = audio.play();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (_) {}
  }

  // ============================================================================
  // Action & RPC Dispatch (C++ -> D'Tunes JS)
  // ============================================================================

  function dispatchAction(cmd, rawArgs) {
    var args = safeJsonParse(rawArgs, {});
    var st = getDTunesState();
    var player = getPlayer();
    var ui = getUI();

    try {
      switch (cmd) {
        case 'playTrack': {
          if (args && args.track && player && typeof player.playDirect === 'function') {
            player.playDirect(args.track);
            pushChannel('playback', buildPlaybackSnapshot());
          }
          break;
        }
        case 'playTrackById': {
          var tid = args && args.trackId ? String(args.trackId) : '';
          if (!tid) break;
          if (typeof g.playSongById === 'function' && g.songStore && g.songStore.get(tid)) {
            g.playSongById(tid);
          } else if (g.jiosaavnAPI && typeof g.jiosaavnAPI.getSong === 'function' && player && typeof player.playDirect === 'function') {
            g.jiosaavnAPI.getSong(tid).then(function (song) {
              if (song) {
                player.playDirect(song);
                pushChannel('playback', buildPlaybackSnapshot());
              }
            }).catch(function () {});
          }
          break;
        }
        case 'togglePlay': {
          if (player && typeof player.togglePlay === 'function') {
            player.togglePlay();
          } else {
            primeAudioGesture();
          }
          pushProgress();
          break;
        }
        case 'seek': {
          if (player && typeof player.seek === 'function') {
            player.seek(Number(args.seconds) || 0);
          }
          pushProgress();
          break;
        }
        case 'next': {
          if (player && typeof player.next === 'function') {
            player.next(args.force !== false);
          }
          setTimeout(function () { pushChannel('playback', buildPlaybackSnapshot()); }, 60);
          break;
        }
        case 'prev': {
          if (player && typeof player.prev === 'function') {
            player.prev();
          }
          setTimeout(function () { pushChannel('playback', buildPlaybackSnapshot()); }, 60);
          break;
        }
        case 'setVolume': {
          if (player && typeof player.setVolume === 'function') {
            player.setVolume(Number(args.volume));
          } else {
            var el = getAudioEl();
            if (el) el.volume = Math.max(0, Math.min(1, Number(args.volume) || 0));
          }
          break;
        }
        case 'toggleShuffle': {
          if (player && typeof player.toggleShuffle === 'function') player.toggleShuffle();
          pushProgress();
          break;
        }
        case 'toggleRepeat': {
          if (player && typeof player.toggleRepeat === 'function') player.toggleRepeat();
          pushProgress();
          break;
        }
        case 'setLike': {
          var likeId = args.trackId ? String(args.trackId) : null;
          if (player && typeof player.likeSong === 'function') {
            var currentlyLiked = likeId && typeof player.isLiked === 'function' ? Boolean(player.isLiked(likeId)) : false;
            if (currentlyLiked !== Boolean(args.liked)) player.likeSong(likeId);
          }
          pushChannel('playback', buildPlaybackSnapshot());
          pushChannel('library', buildLibrarySnapshot());
          break;
        }
        case 'toggleLike': {
          if (player && typeof player.likeSong === 'function') player.likeSong(args.trackId || null);
          pushChannel('playback', buildPlaybackSnapshot());
          pushChannel('library', buildLibrarySnapshot());
          break;
        }
        case 'toggleDislike': {
          if (player && typeof player.dislikeSong === 'function') player.dislikeSong(args.trackId || null);
          pushChannel('playback', buildPlaybackSnapshot());
          break;
        }
        case 'toggleLibrarySong': {
          if (player && typeof player.addToLibrary === 'function') player.addToLibrary(args.trackId || null);
          pushChannel('playback', buildPlaybackSnapshot());
          pushChannel('library', buildLibrarySnapshot());
          break;
        }
        case 'toggleFollowArtist': {
          if (ui && typeof ui.toggleArtistLike === 'function') {
            ui.toggleArtistLike({ id: args.id || args.name, name: args.name || 'Artist', img: args.img || '', type: 'artist' });
          }
          pushChannel('library', buildLibrarySnapshot());
          if (bridgeState.lastDetailArtist && bridgeState.lastDetailArtist.artist &&
              (String(bridgeState.lastDetailArtist.artist.id || '') === String(args.id || args.name || '') ||
               String(bridgeState.lastDetailArtist.artist.name || '').toLowerCase() === String(args.name || '').toLowerCase())) {
            var followedList = (st && Array.isArray(st.likedArtists)) ? st.likedArtists : [];
            var isNowFollowed = followedList.some(function (a) {
              return a && (String(a.id || '') === String(args.id || '') || String(a.name || '').toLowerCase() === String(args.name || '').toLowerCase());
            });
            bridgeState.lastDetailArtist.artist.following = isNowFollowed;
            pushChannel('detail', bridgeState.lastDetailArtist);
          }
          break;
        }
        case 'addNext': {
          if (args.track && player && typeof player.addNext === 'function') player.addNext(args.track);
          pushChannel('playback', buildPlaybackSnapshot());
          break;
        }
        case 'addToQueue': {
          if (args.track && player && typeof player.addToQueue === 'function') player.addToQueue(args.track);
          pushChannel('playback', buildPlaybackSnapshot());
          break;
        }
        case 'addPlaylistNext': {
          if (args.name && player && typeof player.addPlaylistNext === 'function') {
            Promise.resolve(player.addPlaylistNext(args.name)).then(function () {
              pushChannel('playback', buildPlaybackSnapshot());
            }).catch(function () {});
          }
          break;
        }
        case 'addPlaylistToQueue': {
          if (args.name && player && typeof player.addPlaylistToQueue === 'function') {
            Promise.resolve(player.addPlaylistToQueue(args.name)).then(function () {
              pushChannel('playback', buildPlaybackSnapshot());
            }).catch(function () {});
          }
          break;
        }
        case 'addAlbumNext': {
          if (args.albumId && player && typeof player.addAlbumNext === 'function') {
            Promise.resolve(player.addAlbumNext(args.albumId)).then(function () {
              pushChannel('playback', buildPlaybackSnapshot());
            }).catch(function () {});
          }
          break;
        }
        case 'addAlbumToQueue': {
          if (args.albumId && player && typeof player.addAlbumToQueue === 'function') {
            Promise.resolve(player.addAlbumToQueue(args.albumId)).then(function () {
              pushChannel('playback', buildPlaybackSnapshot());
            }).catch(function () {});
          }
          break;
        }
        case 'removeQueueItem': {
          if (player && typeof player.removeFromQueue === 'function') {
            var rawSec = String(args.section || 'queue');
            var mappedSec = (rawSec === 'user' || rawSec === 'manual') ? 'manual' : 'auto';
            player.removeFromQueue(mappedSec, Number(args.index) || 0);
          }
          pushChannel('playback', buildPlaybackSnapshot());
          break;
        }
        case 'reorderQueueItem': {
          if (st && args.section !== 'history') {
            var listKey = (args.section === 'user' || args.section === 'manual') ? 'userQueue' : 'queue';
            var list = Array.isArray(st[listKey]) ? st[listKey] : null;
            var from = Number(args.fromIndex);
            var to = Number(args.toIndex);
            if (list && Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= 0 && from < list.length && to < list.length && from !== to) {
              var moved = list.splice(from, 1)[0];
              list.splice(to, 0, moved);
              try {
                if (typeof localStorage !== 'undefined') {
                  localStorage.setItem(listKey === 'userQueue' ? 'savedUserQueue' : 'savedQueue', JSON.stringify(list));
                }
              } catch (_) {}
            }
          }
          pushChannel('playback', buildPlaybackSnapshot());
          break;
        }
        case 'clearQueue': {
          if (player && typeof player.clearQueue === 'function') player.clearQueue();
          pushChannel('playback', buildPlaybackSnapshot());
          break;
        }
        case 'clearHistory': {
          if (player && typeof player.clearHistory === 'function') player.clearHistory();
          pushChannel('playback', buildPlaybackSnapshot());
          pushChannel('library', buildLibrarySnapshot());
          break;
        }
        case 'startRadioFromCurrent': {
          if (player && typeof player.startRadioFromCurrent === 'function') {
            Promise.resolve(player.startRadioFromCurrent()).then(function () {
              pushChannel('playback', buildPlaybackSnapshot());
            }).catch(function () {});
          }
          break;
        }
        case 'showSimilarSongs': {
          if (player && typeof player.showSimilarSongs === 'function') {
            Promise.resolve(player.showSimilarSongs(args.trackId || null)).then(function () {
              pushChannel('playback', buildPlaybackSnapshot());
            }).catch(function () {});
          }
          break;
        }
        case 'refreshHome': {
          handleRefreshHome(Boolean(args.forceMixRefresh));
          break;
        }
        case 'playMix': {
          var mixId = args.mixId ? String(args.mixId) : '';
          var localMix = bridgeState.dailyMixesById.get(mixId);
          if (localMix && Array.isArray(localMix.songs) && localMix.songs.length > 0 && player && typeof player.playDirect === 'function') {
            if (st) {
              st.queue = localMix.songs.slice();
              st.idx = 0;
            }
            player.playDirect(localMix.songs[0]);
            pushToast('Playing ' + localMix.title, 'info', 2.2);
            pushChannel('playback', buildPlaybackSnapshot());
          } else if (g.aiHome && typeof g.aiHome.playEntirePlaylist === 'function') {
            g.aiHome.playEntirePlaylist(mixId);
            pushChannel('playback', buildPlaybackSnapshot());
          }
          break;
        }
        case 'saveMixToLibrary': {
          var smid = args.mixId ? String(args.mixId) : '';
          var smix = bridgeState.dailyMixesById.get(smid);
          if (smix && Array.isArray(smix.songs) && smix.songs.length > 0 && st) {
            if (!st.playlists) st.playlists = {};
            st.playlists[smix.title] = smix.songs.slice();
            try { localStorage.setItem('playlists', JSON.stringify(st.playlists)); } catch (_) {}
            if (g.cloudLibrary && typeof g.cloudLibrary.savePlaylist === 'function') g.cloudLibrary.savePlaylist(smix.title);
            pushToast('Saved "' + smix.title + '" to Library', 'success', 2.4);
            pushChannel('library', buildLibrarySnapshot());
          } else if (g.aiHome && typeof g.aiHome.savePlaylistToLibrary === 'function') {
            g.aiHome.savePlaylistToLibrary(smid);
            pushChannel('library', buildLibrarySnapshot());
          }
          break;
        }
        case 'rateMix': {
          var rmid = args.mixId ? String(args.mixId) : '';
          if (g.aiHome && typeof g.aiHome.rateMix === 'function' && Number(args.rating) > 0) {
            g.aiHome.rateMix(rmid);
          } else if (g.aiHome && typeof g.aiHome.submitMixFeedback === 'function') {
            g.aiHome.submitMixFeedback(rmid, { isLiked: Number(args.rating) > 0, reason: null, customFeedback: '' });
          }
          pushChannel('home', buildHomeSnapshot());
          break;
        }
        case 'submitMixFeedback': {
          var fmid = args.mixId ? String(args.mixId) : '';
          if (g.aiHome && typeof g.aiHome.submitMixFeedback === 'function') {
            Promise.resolve(g.aiHome.submitMixFeedback(fmid, {
              isLiked: false,
              reason: args.reason || null,
              customFeedback: args.note || ''
            })).catch(function () {});
          } else {
            postJson('/api/music/feedback', {
              mixKey: fmid,
              isLiked: false,
              reason: args.reason || null,
              customFeedback: args.note || ''
            }).catch(function () {});
            pushToast("Thanks — we'll tune your future mixes", 'success', 2.5);
          }
          break;
        }
        case 'removeSearchHistory': {
          if (g.searchManager && typeof g.searchManager.removeFromSearchHistory === 'function') {
            g.searchManager.removeFromSearchHistory(args.entryId);
          } else if (st && Array.isArray(st.searchHistory)) {
            st.searchHistory = st.searchHistory.filter(function (item) {
              return String(typeof item === 'object' ? (item.id || item.query) : item) !== String(args.entryId);
            });
            try { localStorage.setItem('searchHistory', JSON.stringify(st.searchHistory)); } catch (_) {}
          }
          pushChannel('search', buildSearchSnapshot());
          break;
        }
        case 'clearSearchHistory': {
          if (g.searchManager && typeof g.searchManager.clearSearchHistory === 'function') {
            g.searchManager.clearSearchHistory();
          } else if (st) {
            st.searchHistory = [];
            try { localStorage.setItem('searchHistory', '[]'); } catch (_) {}
          }
          pushChannel('search', buildSearchSnapshot());
          break;
        }
        case 'deletePlaylist': {
          var delName = args.name ? String(args.name) : '';
          if (delName && delName !== 'Liked Songs' && st && st.playlists) {
            delete st.playlists[delName];
            if (st.playlistStyles) delete st.playlistStyles[delName];
            try {
              localStorage.setItem('playlists', JSON.stringify(st.playlists));
              localStorage.setItem('playlistStyles', JSON.stringify(st.playlistStyles || {}));
            } catch (_) {}
            if (g.cloudLibrary && typeof g.cloudLibrary.deletePlaylist === 'function') g.cloudLibrary.deletePlaylist(delName);
            pushToast('Deleted "' + delName + '"', 'info', 2.2);
            pushChannel('library', buildLibrarySnapshot());
          }
          break;
        }
        case 'playPlaylist': {
          if (args.name && ui && typeof ui.playPlaylist === 'function') {
            Promise.resolve(ui.playPlaylist(args.name)).then(function () {
              pushChannel('playback', buildPlaybackSnapshot());
            }).catch(function () {});
          }
          break;
        }
        case 'addSongToPlaylist': {
          var pName = args.playlistName ? String(args.playlistName) : '';
          var pTrack = args.track || null;
          if (pName && pTrack && st && st.playlists && Array.isArray(st.playlists[pName])) {
            if (!st.playlists[pName].some(function (s) { return s && String(s.id) === String(pTrack.id); })) {
              st.playlists[pName].push(pTrack);
              try { localStorage.setItem('playlists', JSON.stringify(st.playlists)); } catch (_) {}
              if (g.cloudLibrary && typeof g.cloudLibrary.savePlaylist === 'function') g.cloudLibrary.savePlaylist(pName);
              pushToast('Added to "' + pName + '"', 'success', 2.2);
              pushChannel('library', buildLibrarySnapshot());
            } else {
              pushToast('Already in "' + pName + '"', 'info', 2.0);
            }
          }
          break;
        }
        case 'removeSongFromPlaylist': {
          var rpName = args.playlistName ? String(args.playlistName) : '';
          var rpTrackId = args.trackId ? String(args.trackId) : '';
          if (rpName && rpTrackId && st) {
            if (rpName === 'Liked Songs') {
              st.likedIds = (st.likedIds || []).filter(function (item) {
                return String(typeof item === 'object' ? item.id : item) !== rpTrackId;
              });
              try { localStorage.setItem('likedIds', JSON.stringify(st.likedIds)); } catch (_) {}
              if (g.cloudLibrary && typeof g.cloudLibrary.setLiked === 'function') g.cloudLibrary.setLiked({ id: rpTrackId }, false);
            } else if (st.playlists && Array.isArray(st.playlists[rpName])) {
              st.playlists[rpName] = st.playlists[rpName].filter(function (s) { return !s || String(s.id) !== rpTrackId; });
              try { localStorage.setItem('playlists', JSON.stringify(st.playlists)); } catch (_) {}
              if (g.cloudLibrary && typeof g.cloudLibrary.savePlaylist === 'function') g.cloudLibrary.savePlaylist(rpName);
            }
            pushChannel('library', buildLibrarySnapshot());
            pushChannel('playback', buildPlaybackSnapshot());
            var rpSummary = buildPlaylistsSnapshot().find(function (p) { return p.name === rpName; }) || { id: rpName, name: rpName };
            var updatedSongs = rpName === 'Liked Songs'
              ? (st.likedIds || []).filter(function (x) { return x && typeof x === 'object'; })
              : ((st.playlists && Array.isArray(st.playlists[rpName])) ? st.playlists[rpName] : []);
            pushChannel('detail', {
              loading: false,
              errorMessage: '',
              playlist: rpSummary,
              playlistTracks: normalizeTrackArray(updatedSongs, 500)
            });
          }
          break;
        }
        case 'toggleOfflineDownload': {
          var off = getOfflineStore();
          var dlTrack = args.track || null;
          if (!off || !dlTrack || !dlTrack.id) break;
          if (typeof off.isDownloaded === 'function' && off.isDownloaded(dlTrack.id)) {
            Promise.resolve(off.remove(dlTrack.id)).then(function () {
              pushToast('Removed offline download', 'info', 2.0);
              refreshDownloadsList();
            }).catch(function () {});
          } else if (typeof off.download === 'function') {
            pushToast('Downloading "' + (dlTrack.title || dlTrack.name || 'track') + '"…', 'info', 2.0);
            Promise.resolve(off.download(dlTrack)).then(function () {
              pushToast('Saved for offline playback', 'success', 2.2);
              refreshDownloadsList();
            }).catch(function (err) {
              pushToast((err && err.message) || 'Download failed', 'error', 2.8);
              refreshDownloadsList();
            });
          }
          break;
        }
        case 'cancelDownload': {
          var offCancel = getOfflineStore();
          if (offCancel && typeof offCancel.cancel === 'function') offCancel.cancel(args.trackId);
          refreshDownloadsList();
          break;
        }
        case 'clearDownloads': {
          var offClear = getOfflineStore();
          if (offClear && typeof offClear.clear === 'function') {
            Promise.resolve(offClear.clear()).then(function () {
              pushToast('Offline downloads cleared', 'info', 2.2);
              refreshDownloadsList();
            }).catch(function () {});
          }
          break;
        }
        case 'spotifyPlayImported': {
          if (g.spotifyImporterWeb && typeof g.spotifyImporterWeb.playImported === 'function') {
            g.spotifyImporterWeb.playImported();
          } else if (bridgeState.cachedSpotifyMatches.length > 0 && player && typeof player.playDirect === 'function') {
            if (st) {
              st.queue = bridgeState.cachedSpotifyMatches.slice(1);
              st.idx = 0;
            }
            player.playDirect(bridgeState.cachedSpotifyMatches[0]);
          }
          pushChannel('playback', buildPlaybackSnapshot());
          break;
        }
        case 'ytMusicDisconnect': {
          if (g.ytMusicImporter && typeof g.ytMusicImporter.disconnect === 'function') g.ytMusicImporter.disconnect(true);
          pushChannel('ytMusicImport', buildYtMusicSnapshot());
          break;
        }
        case 'ytMusicSetOptions': {
          if (g.ytMusicImporter) {
            if (typeof g.ytMusicImporter.toggleLikedMusic === 'function') g.ytMusicImporter.toggleLikedMusic(Boolean(args.likedMusic));
            if (typeof g.ytMusicImporter.toggleIncludeNonMusicLikes === 'function') g.ytMusicImporter.toggleIncludeNonMusicLikes(Boolean(args.includeNonMusic));
            if (typeof g.ytMusicImporter.toggleSubscriptions === 'function') g.ytMusicImporter.toggleSubscriptions(Boolean(args.subscriptions));
          }
          pushChannel('ytMusicImport', buildYtMusicSnapshot());
          break;
        }
        case 'ytMusicTogglePlaylist': {
          if (g.ytMusicImporter && typeof g.ytMusicImporter.togglePlaylist === 'function') {
            g.ytMusicImporter.togglePlaylist(args.playlistId, Boolean(args.selected));
          }
          pushChannel('ytMusicImport', buildYtMusicSnapshot());
          break;
        }
        case 'setAppearance': {
          setAppearance(args.mode || 'system');
          break;
        }
        case 'setAudioQuality': {
          var q = String(args.quality || 'high');
          if (ui && typeof ui.updateSettings === 'function') {
            ui.updateSettings('quality', q);
          } else if (st) {
            st.quality = q;
            try { localStorage.setItem('audioQuality', q); } catch (_) {}
          }
          pushChannel('settings', buildSettingsSnapshot());
          break;
        }
        case 'setEqBand': {
          if (ui && typeof ui.updateEqualizer === 'function') ui.updateEqualizer(args.key, Number(args.db) || 0);
          pushChannel('equalizer', buildEqualizerSnapshot());
          break;
        }
        case 'setEqPreset': {
          if (ui && typeof ui.setEqualizerPreset === 'function') ui.setEqualizerPreset(args.presetId);
          pushChannel('equalizer', buildEqualizerSnapshot());
          break;
        }
        case 'resetEq': {
          if (ui && typeof ui.resetEqualizer === 'function') ui.resetEqualizer();
          pushChannel('equalizer', buildEqualizerSnapshot());
          break;
        }
        case 'sleepStart': {
          if (g.sleepTimer && typeof g.sleepTimer.start === 'function') {
            g.sleepTimer.start(args.endOfTrack ? 'end-of-track' : Number(args.minutes) || 15);
          }
          pushChannel('timer', buildSleepTimerSnapshot());
          break;
        }
        case 'sleepExtend': {
          if (g.sleepTimer && typeof g.sleepTimer.extend === 'function') g.sleepTimer.extend(Number(args.minutes) || 10);
          pushChannel('timer', buildSleepTimerSnapshot());
          break;
        }
        case 'sleepCancel': {
          if (g.sleepTimer && typeof g.sleepTimer.cancel === 'function') g.sleepTimer.cancel();
          pushChannel('timer', buildSleepTimerSnapshot());
          break;
        }
        case 'signInWithGoogle': {
          if (g.dverse && typeof g.dverse.signInWithGoogle === 'function') {
            g.dverse.signInWithGoogle();
          }
          break;
        }
        case 'signOut': {
          if (g.cloudLibrary && typeof g.cloudLibrary.signOutAndPurgeAll === 'function') {
            Promise.resolve(g.cloudLibrary.signOutAndPurgeAll()).then(function () {
              pushState();
            }).catch(function () {});
          } else if (g.dverse && typeof g.dverse.signOut === 'function') {
            Promise.resolve(g.dverse.signOut()).then(function () {
              pushState();
            }).catch(function () {});
          }
          break;
        }
        case 'clearAllData': {
          clearAllLocalDataDirect();
          pushToast("D'Tunes local data cleared", 'info', 2.6);
          pushState();
          break;
        }
        case 'shareText': {
          shareText(args.title || "D'Tunes", args.text || '', args.url || '');
          break;
        }
        default:
          break;
      }
    } catch (err) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[UiUiBridge] action failed:', cmd, err);
      }
    }
  }

  function clearAllLocalDataDirect() {
    var audio = getAudioEl();
    if (audio) {
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch (_) {}
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        var keep = { 'dtunes-uiui-appearance': true };
        var keys = [];
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && !keep[k] && (
            k === 'likedIds' || k === 'libraryIds' || k === 'likedArtists' ||
            k === 'playHistory' || k === 'searchHistory' || k === 'recentSearches' ||
            k === 'artistPlayCounts' || k === 'playlists' || k === 'playlistStyles' ||
            k === 'username' || k === 'audioQuality' || k === 'equalizerSettings' ||
            k === 'playbackState' || k === 'savedQueue' || k === 'savedUserQueue' ||
            k === 'preferredLanguage' || k.indexOf('recommendation') === 0
          )) {
            keys.push(k);
          }
        }
        keys.forEach(function (k) { localStorage.removeItem(k); });
      }
    } catch (_) {}
    var st = getDTunesState();
    if (st) {
      st.queue = [];
      st.userQueue = [];
      st.idx = -1;
      st.playing = false;
      st.loading = false;
      st.loaded = false;
      st.currentTrack = null;
      st.likedIds = [];
      st.libraryIds = [];
      st.likedArtists = [];
      st.playHistory = [];
      st.searchHistory = [];
      st.playlists = {};
      st.playlistStyles = {};
      st.artistPlayCounts = {};
      st.username = 'Guest User';
      st.quality = 'high';
    }
  }

  function buildYtMusicSnapshot() {
    var yt = g.ytMusicImporter || {};
    var selected = yt.selectedPlaylistIds instanceof Set ? yt.selectedPlaylistIds : new Set();
    return {
      configured: Boolean(yt.configured),
      connected: Boolean(yt.token),
      loading: false,
      importing: Boolean(yt.isImporting),
      importLikedMusic: yt.importLikedMusic !== false,
      includeNonMusic: Boolean(yt.includeNonMusicLikes),
      importSubscriptions: yt.importSubscriptions !== false,
      musicLikedCount: Array.isArray(yt.musicLikedVideos) ? yt.musicLikedVideos.length : 0,
      allLikedCount: Array.isArray(yt.allLikedVideos) ? yt.allLikedVideos.length : 0,
      subscriptionsCount: Array.isArray(yt.subscriptions) ? yt.subscriptions.length : 0,
      statusMessage: '',
      playlists: (Array.isArray(yt.playlists) ? yt.playlists : []).map(function (pl) {
        return {
          id: String(pl.id || ''),
          title: String(pl.title || 'Playlist'),
          itemCount: Number(pl.count || pl.itemCount || 0) || 0,
          thumbnailUrl: sanitizeImageUrl(pl.thumbnail || pl.thumbnailUrl || ''),
          selected: selected.has(pl.id)
        };
      })
    };
  }

  async function postJson(url, body) {
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json().catch(function () { return {}; });
  }

  async function handleRefreshHome(forceMixRefresh) {
    pushChannel('home', Object.assign(buildHomeSnapshot(), { loading: true, refreshingMixes: forceMixRefresh }));
    try {
      if (g.jiosaavnAPI && typeof g.jiosaavnAPI.getTrending === 'function') {
        var cached = !forceMixRefresh && g.aiHome && typeof g.aiHome.readTrendingCache === 'function'
          ? g.aiHome.readTrendingCache()
          : null;
        if (cached && Array.isArray(cached.songs) && cached.songs.length > 0) {
          bridgeState.cachedTrending = cached.songs;
        } else {
          var songs = await g.jiosaavnAPI.getTrending(20);
          if (Array.isArray(songs) && songs.length > 0) {
            bridgeState.cachedTrending = songs;
            if (g.aiHome && typeof g.aiHome.writeTrendingCache === 'function') {
              try { g.aiHome.writeTrendingCache(songs); } catch (_) {}
            }
          }
        }
      }
      if (g.ai && typeof g.ai.fetchServerMixes === 'function') {
        var serverRes = await g.ai.fetchServerMixes({ forceRefresh: forceMixRefresh }).catch(function () { return null; });
        var list = serverRes && Array.isArray(serverRes.playlists)
          ? serverRes.playlists
          : (Array.isArray(serverRes) ? serverRes : []);
        if (list.length > 0) {
          bridgeState.dailyMixesById.clear();
          list.forEach(function (item, idx) { buildMixCard(item, idx); });
        }
      }
    } catch (_) {}
    pushChannel('home', Object.assign(buildHomeSnapshot(), { loading: false, refreshingMixes: false }));
  }

  async function rpc(requestId, cmd, rawArgs) {
    var args = safeJsonParse(rawArgs, {});
    var st = getDTunesState();
    try {
      switch (cmd) {
        case 'search': {
          var query = String(args.query || '').trim();
          var filter = String(args.filter || 'all').toLowerCase();
          bridgeState.lastSearchQuery = query;
          bridgeState.lastSearchFilter = filter;
          if (!query) {
            var emptySnap = Object.assign(buildSearchSnapshot(), { loading: false, hasSearched: false, hasTopResult: false, songs: [], albums: [], artists: [] });
            pushChannel('search', emptySnap);
            sendRpcResult(requestId, true, emptySnap);
            return;
          }
          var api = g.jiosaavnAPI;
          if (!api) throw new Error('API unavailable');
          var results = await Promise.all([
            typeof api.searchAll === 'function' ? api.searchAll(query).catch(function () { return {}; }) : Promise.resolve({}),
            typeof api.searchSongs === 'function' ? api.searchSongs(query, 20).catch(function () { return []; }) : Promise.resolve([])
          ]);
          var allData = results[0] || {};
          var songs = normalizeTrackArray(results[1] || [], 25);
          var albums = (Array.isArray(allData.albums) ? allData.albums : []).map(normalizeAlbum).filter(Boolean);
          var artists = (Array.isArray(allData.artists) ? allData.artists : []).map(normalizeArtist).filter(Boolean);
          var top = allData.top || null;
          var topKind = top ? String(top.type || 'song').toLowerCase() : (songs[0] ? 'song' : '');
          var payload = {
            query: query,
            filter: filter,
            loading: false,
            hasSearched: true,
            errorMessage: '',
            history: buildSearchSnapshot().history,
            hasTopResult: Boolean(top || songs[0]),
            topResultKind: topKind === 'album' ? 'album' : (topKind === 'artist' ? 'artist' : 'song'),
            topSong: topKind === 'song' && top ? normalizeTrack(top) : (songs[0] || null),
            topAlbum: topKind === 'album' && top ? normalizeAlbum(top) : null,
            topArtist: topKind === 'artist' && top ? normalizeArtist(top) : null,
            songs: songs,
            albums: albums,
            artists: artists
          };
          pushChannel('search', payload);
          sendRpcResult(requestId, true, payload);
          return;
        }
        case 'fetchPlaylistDetail': {
          var name = String(args.name || '');
          var tracks = [];
          var summary = buildPlaylistsSnapshot().find(function (p) { return p.name === name; }) || { id: name, name: name };
          if (name === 'Liked Songs' && st) {
            var rawLiked = Array.isArray(st.likedIds) ? st.likedIds : [];
            tracks = await Promise.all(rawLiked.map(async function (item) {
              if (item && typeof item === 'object') return normalizeTrack(item);
              if (g.jiosaavnAPI && typeof g.jiosaavnAPI.getSong === 'function') {
                var fetched = await g.jiosaavnAPI.getSong(String(item)).catch(function () { return null; });
                return fetched ? normalizeTrack(fetched) : null;
              }
              return null;
            }));
            tracks = tracks.filter(Boolean);
          } else if (st && st.playlists && Array.isArray(st.playlists[name])) {
            tracks = normalizeTrackArray(st.playlists[name], 500);
          }
          var plDetail = { loading: false, errorMessage: '', playlist: summary, playlistTracks: tracks };
          pushChannel('detail', plDetail);
          sendRpcResult(requestId, true, plDetail);
          return;
        }
        case 'fetchAlbumDetail': {
          var albumId = String(args.albumId || '');
          if (!albumId || !g.jiosaavnAPI || typeof g.jiosaavnAPI.getAlbum !== 'function') throw new Error('Album API unavailable');
          var alb = await g.jiosaavnAPI.getAlbum(albumId);
          if (!alb) throw new Error('Album not found');
          var albDetail = {
            loading: false,
            errorMessage: '',
            album: normalizeAlbum(alb),
            albumTracks: normalizeTrackArray(alb.songs || [], 200)
          };
          pushChannel('detail', albDetail);
          sendRpcResult(requestId, true, albDetail);
          return;
        }
        case 'fetchArtistDetail': {
          var artistId = String(args.artistId || '');
          var artistName = String(args.artistName || 'Artist');
          if (!g.jiosaavnAPI || typeof g.jiosaavnAPI.fetchWithRetry !== 'function') throw new Error('Artist API unavailable');
          var data = null;
          if (artistId) {
            data = await g.jiosaavnAPI.fetchWithRetry(JIOSAAVN_API_BASE + '/artists?id=' + encodeURIComponent(artistId));
          } else {
            var sRes = await g.jiosaavnAPI.fetchWithRetry(JIOSAAVN_API_BASE + '/search/artists?query=' + encodeURIComponent(artistName));
            var first = sRes && sRes.data && sRes.data.results && sRes.data.results[0];
            if (first && first.id) {
              data = await g.jiosaavnAPI.fetchWithRetry(JIOSAAVN_API_BASE + '/artists?id=' + encodeURIComponent(first.id));
            }
          }
          var aData = (data && data.data) || {};
          var topSongsRaw = (aData.topSongs || []).map(function (s) {
            return g.jiosaavnAPI.normalizeSong ? g.jiosaavnAPI.normalizeSong(s) : s;
          }).filter(Boolean);
          var artDetail = {
            loading: false,
            errorMessage: '',
            artist: normalizeArtist({ id: artistId || aData.id || artistName, name: aData.name || artistName, image: aData.image, subtitle: aData.fanCount ? parseInt(aData.fanCount, 10).toLocaleString() + ' Monthly Listeners' : 'Top Artist' }),
            artistTopSongs: normalizeTrackArray(topSongsRaw, 50),
            artistAlbums: (aData.topAlbums || []).map(normalizeAlbum).filter(Boolean)
          };
          bridgeState.lastDetailArtist = artDetail;
          pushChannel('detail', artDetail);
          sendRpcResult(requestId, true, artDetail);
          return;
        }
        case 'fetchLyrics': {
          var track = (st && st.currentTrack && (!args.trackId || String(st.currentTrack.id) === String(args.trackId)))
            ? st.currentTrack
            : null;
          if (!track && args.trackId && g.jiosaavnAPI && typeof g.jiosaavnAPI.getSong === 'function') {
            track = await g.jiosaavnAPI.getSong(String(args.trackId)).catch(function () { return null; });
          }
          if (!track || !g.lyricsManager || typeof g.lyricsManager.fetchLyricsForTrack !== 'function') {
            var miss = { trackId: String(args.trackId || ''), loading: false, unavailable: true, synced: false, lines: [], plainText: '' };
            pushLyrics(miss);
            sendRpcResult(requestId, true, miss);
            return;
          }
          pushLyrics({ trackId: String(track.id || ''), loading: true, unavailable: false, synced: false, lines: [], plainText: '' });
          var rawLyr = await g.lyricsManager.fetchLyricsForTrack(track);
          var lyrLines = [];
          var synced = false;
          if (rawLyr && Array.isArray(rawLyr.parsedLines) && rawLyr.parsedLines.length > 0) {
            synced = true;
            lyrLines = rawLyr.parsedLines.map(function (ln) { return { timeSec: Number(ln.time) || 0, text: String(ln.text || '') }; });
          } else if (rawLyr && rawLyr.plainLyrics) {
            lyrLines = String(rawLyr.plainLyrics).split(/\r?\n/).map(function (text) { return { timeSec: -1, text: text }; });
          }
          var lyrPayload = {
            trackId: String(track.id || ''),
            plainText: (rawLyr && rawLyr.plainLyrics) || '',
            source: rawLyr && rawLyr.instrumental ? 'Instrumental' : (synced ? 'LRCLIB (Synced)' : 'LRCLIB'),
            lines: lyrLines,
            synced: synced,
            loading: false,
            unavailable: !rawLyr || (!lyrLines.length && !rawLyr.plainLyrics && !rawLyr.instrumental)
          };
          pushLyrics(lyrPayload);
          sendRpcResult(requestId, true, lyrPayload);
          return;
        }
        case 'fetchSongDetails': {
          var songId = String(args.trackId || '');
          var song = g.jiosaavnAPI && typeof g.jiosaavnAPI.getSong === 'function' ? await g.jiosaavnAPI.getSong(songId) : null;
          sendRpcResult(requestId, true, song ? normalizeTrack(song) : null);
          return;
        }
        case 'generateVibeMix': {
          var prompt = String(args.prompt || '').trim();
          if (!prompt) throw new Error('Prompt required');
          pushChannel('vibeMix', { prompt: prompt, infuseTaste: Boolean(args.infuseTaste), generating: true, statusMessage: 'Curating your Vibe Mix…', errorMessage: '' });
          var result = null;
          if (g.ai && typeof g.ai.generateVibeMix === 'function') {
            result = await g.ai.generateVibeMix(prompt, { infuseTaste: Boolean(args.infuseTaste) });
          }
          if (!result || (!result.songs && !result.tracks)) {
            throw new Error('Could not generate a mix right now.');
          }
          var vibeTracks = normalizeTrackArray(result.songs || result.tracks || [], 30);
          var mixName = String(result.title || prompt.slice(0, 40));
          if (st) {
            if (!st.playlists) st.playlists = {};
            st.playlists[mixName] = vibeTracks;
            try { localStorage.setItem('playlists', JSON.stringify(st.playlists)); } catch (_) {}
            if (g.cloudLibrary && typeof g.cloudLibrary.savePlaylist === 'function') g.cloudLibrary.savePlaylist(mixName);
          }
          var genPayload = {
            prompt: prompt,
            infuseTaste: Boolean(args.infuseTaste),
            generating: false,
            statusMessage: 'Created "' + mixName + '"',
            errorMessage: '',
            lastGeneratedPlaylist: { id: mixName, name: mixName, trackCount: vibeTracks.length, isAiGenerated: true }
          };
          pushChannel('vibeMix', genPayload);
          pushChannel('library', buildLibrarySnapshot());
          sendRpcResult(requestId, true, genPayload);
          return;
        }
        case 'createPlaylist': {
          var newPlName = String(args.name || '').trim();
          if (!newPlName || !st) throw new Error('Playlist name required');
          if (!st.playlists) st.playlists = {};
          if (!st.playlistStyles) st.playlistStyles = {};
          if (st.playlists[newPlName]) throw new Error('A playlist with that name already exists');
          st.playlists[newPlName] = [];
          st.playlistStyles[newPlName] = args.style || {};
          try {
            localStorage.setItem('playlists', JSON.stringify(st.playlists));
            localStorage.setItem('playlistStyles', JSON.stringify(st.playlistStyles));
          } catch (_) {}
          if (g.cloudLibrary && typeof g.cloudLibrary.savePlaylist === 'function') g.cloudLibrary.savePlaylist(newPlName);
          pushChannel('library', buildLibrarySnapshot());
          sendRpcResult(requestId, true, { name: newPlName });
          return;
        }
        case 'updatePlaylist': {
          var oldName = String(args.oldName || '');
          var targetName = String(args.newName || oldName).trim();
          if (!oldName || !targetName || !st || !st.playlists || !st.playlists[oldName]) {
            throw new Error('Playlist not found');
          }
          var existing = st.playlists[oldName].slice();
          var orderedIds = Array.isArray(args.orderedTrackIds) ? args.orderedTrackIds.map(String) : null;
          if (orderedIds) {
            var byId = new Map();
            existing.forEach(function (t) { if (t && t.id != null) byId.set(String(t.id), t); });
            var reordered = [];
            orderedIds.forEach(function (id) {
              if (byId.has(id)) {
                reordered.push(byId.get(id));
                byId.delete(id);
              }
            });
            existing = reordered;
          }
          if (targetName !== oldName) {
            delete st.playlists[oldName];
            if (st.playlistStyles) delete st.playlistStyles[oldName];
            if (g.cloudLibrary && typeof g.cloudLibrary.deletePlaylist === 'function') g.cloudLibrary.deletePlaylist(oldName);
          }
          st.playlists[targetName] = existing;
          if (!st.playlistStyles) st.playlistStyles = {};
          if (args.style) st.playlistStyles[targetName] = args.style;
          try {
            localStorage.setItem('playlists', JSON.stringify(st.playlists));
            localStorage.setItem('playlistStyles', JSON.stringify(st.playlistStyles));
          } catch (_) {}
          if (g.cloudLibrary && typeof g.cloudLibrary.savePlaylist === 'function') g.cloudLibrary.savePlaylist(targetName);
          pushChannel('library', buildLibrarySnapshot());
          sendRpcResult(requestId, true, { name: targetName });
          return;
        }
        case 'spotifyPasteClipboard': {
          var clip = '';
          if (g.spotifyImporterWeb && typeof g.spotifyImporterWeb.pasteFromClipboard === 'function') {
            clip = await g.spotifyImporterWeb.pasteFromClipboard();
          }
          if (!clip && typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.readText) {
            try { clip = await navigator.clipboard.readText(); } catch (_) {}
          }
          sendRpcResult(requestId, true, { text: String(clip || '') });
          return;
        }
        case 'spotifyStartImport': {
          var linkOrText = String(args.linkOrText || '').trim();
          if (!linkOrText || !g.spotifyImporterWeb || typeof g.spotifyImporterWeb.extractTracksFromInput !== 'function') {
            throw new Error('Spotify importer unavailable');
          }
          pushChannel('spotifyImport', { linkInput: linkOrText, importing: true, statusMessage: 'Extracting tracks…' });
          var extracted = await g.spotifyImporterWeb.extractTracksFromInput(linkOrText);
          var rawTracks = Array.isArray(extracted) ? extracted : ((extracted && extracted.tracks) || []);
          var title = (extracted && extracted.title) || 'Spotify Import';
          var matched = [];
          for (var i = 0; i < rawTracks.length; i++) {
            var rt = rawTracks[i];
            var q = typeof rt === 'string' ? rt : ((rt.title || rt.name || '') + ' ' + (rt.artist || '')).trim();
            if (q && g.jiosaavnAPI && typeof g.jiosaavnAPI.searchSongs === 'function') {
              var found = await g.jiosaavnAPI.searchSongs(q, 1).catch(function () { return []; });
              if (found && found[0]) matched.push(found[0]);
            }
          }
          bridgeState.cachedSpotifyMatches = matched;
          bridgeState.cachedSpotifyTitle = title;
          var spState = {
            linkInput: linkOrText,
            playlistTitle: title,
            importing: false,
            matchedCount: matched.length,
            totalCount: rawTracks.length,
            statusMessage: 'Matched ' + matched.length + ' of ' + rawTracks.length + ' tracks',
            matchedSongs: normalizeTrackArray(matched, 100)
          };
          pushChannel('spotifyImport', spState);
          sendRpcResult(requestId, true, spState);
          return;
        }
        case 'spotifySaveAsPlaylist': {
          var spTitle = String(args.title || bridgeState.cachedSpotifyTitle || 'Spotify Import').trim();
          if (!st || !bridgeState.cachedSpotifyMatches.length) throw new Error('No matched tracks to save');
          if (!st.playlists) st.playlists = {};
          st.playlists[spTitle] = bridgeState.cachedSpotifyMatches.slice();
          try { localStorage.setItem('playlists', JSON.stringify(st.playlists)); } catch (_) {}
          if (g.cloudLibrary && typeof g.cloudLibrary.savePlaylist === 'function') g.cloudLibrary.savePlaylist(spTitle);
          pushChannel('library', buildLibrarySnapshot());
          pushToast('Saved "' + spTitle + '" to Library', 'success', 2.4);
          sendRpcResult(requestId, true, { title: spTitle });
          return;
        }
        case 'ytMusicConnect': {
          if (!g.ytMusicImporter) throw new Error('YouTube Music importer unavailable');
          if (!bridgeState.cachedYtConfigLoaded && typeof g.ytMusicImporter.loadConfig === 'function') {
            await g.ytMusicImporter.loadConfig().catch(function () {});
            bridgeState.cachedYtConfigLoaded = true;
          }
          await g.ytMusicImporter.connect();
          var snap = buildYtMusicSnapshot();
          pushChannel('ytMusicImport', snap);
          sendRpcResult(requestId, true, snap);
          return;
        }
        case 'ytMusicLoadData': {
          if (!g.ytMusicImporter || typeof g.ytMusicImporter.loadUserData !== 'function') throw new Error('YouTube Music importer unavailable');
          await g.ytMusicImporter.loadUserData();
          var loadedSnap = buildYtMusicSnapshot();
          pushChannel('ytMusicImport', loadedSnap);
          sendRpcResult(requestId, true, loadedSnap);
          return;
        }
        case 'ytMusicStartImport': {
          if (!g.ytMusicImporter || typeof g.ytMusicImporter.startImport !== 'function') throw new Error('YouTube Music importer unavailable');
          await g.ytMusicImporter.startImport();
          var doneSnap = buildYtMusicSnapshot();
          pushChannel('ytMusicImport', doneSnap);
          pushChannel('library', buildLibrarySnapshot());
          sendRpcResult(requestId, true, doneSnap);
          return;
        }
        case 'updateProfile': {
          var username = String(args.username || '').trim() || 'Guest User';
          if (st) {
            st.username = username;
            try { localStorage.setItem('username', username); } catch (_) {}
          }
          if (g.cloudLibrary && g.cloudLibrary.session && g.dverse && g.dverse.dtunes && typeof g.dverse.dtunes.updateProfile === 'function') {
            await g.dverse.dtunes.updateProfile({ display_name: username }).catch(function () {});
          }
          var authSnap = buildAuthSnapshot();
          pushChannel('auth', authSnap);
          sendRpcResult(requestId, true, authSnap);
          return;
        }
        case 'fetchStats': {
          var statsPayload = await buildStatsSnapshot();
          pushChannel('stats', statsPayload);
          sendRpcResult(requestId, true, statsPayload);
          return;
        }
        case 'fetchReviews': {
          var revFilter = String(args.filter || 'all');
          var revRes = await fetch(SUPABASE_FEEDBACK_URL + '?select=id,name,category,rating,message,created_at,status&order=created_at.desc&limit=50', {
            headers: { apikey: SUPABASE_FEEDBACK_KEY }
          });
          if (!revRes.ok) throw new Error('HTTP ' + revRes.status);
          var rows = await revRes.json();
          var items = (Array.isArray(rows) ? rows : []).map(function (r) {
            return {
              id: String(r.id || ''),
              author: String(r.name || 'Anonymous Listener'),
              category: String(r.category || 'general'),
              message: String(r.message || ''),
              createdAt: String(r.created_at || ''),
              rating: Number(r.rating) || 5,
              status: String(r.status || '')
            };
          });
          bridgeState.cachedReviews = items;
          var revPayload = { loading: false, filter: revFilter, errorMessage: '', items: items };
          pushChannel('reviews', revPayload);
          sendRpcResult(requestId, true, revPayload);
          return;
        }
        case 'submitReview': {
          var reviewBody = {
            name: (st && st.username && st.username !== 'Guest User') ? st.username : 'Anonymous Listener',
            email: null,
            category: String(args.category || 'general'),
            rating: Math.max(1, Math.min(5, Number(args.rating) || 5)),
            message: String(args.message || '').trim(),
            user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'DTunes-iOS-UiUi',
            app_version: '1.6.1-ios-uiui'
          };
          if (!reviewBody.message) throw new Error('Review message required');
          var postRev = await fetch(SUPABASE_FEEDBACK_URL, {
            method: 'POST',
            headers: { apikey: SUPABASE_FEEDBACK_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify(reviewBody)
          });
          if (!postRev.ok) throw new Error('HTTP ' + postRev.status);
          pushToast('Thank you! Your review has been published.', 'success', 2.8);
          sendRpcResult(requestId, true, { ok: true });
          return;
        }
        case 'submitAiReport': {
          var reportBody = {
            name: (st && st.username && st.username !== 'Guest User') ? st.username : 'Anonymous Listener',
            email: null,
            category: 'ai_safety',
            rating: 1,
            message: '[AI Safety Report - Policy 11.16]\nIssue Type: ' + String(args.issueType || 'Inappropriate Content') +
              '\nContext: ' + String(args.contextId || '') +
              '\nDetails: ' + String(args.details || ''),
            user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'DTunes-iOS-UiUi',
            app_version: '1.6.1-ios-uiui'
          };
          var postRep = await fetch(SUPABASE_FEEDBACK_URL, {
            method: 'POST',
            headers: { apikey: SUPABASE_FEEDBACK_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify(reportBody)
          });
          if (!postRep.ok) throw new Error('HTTP ' + postRep.status);
          pushToast('Report submitted for moderation review.', 'success', 2.8);
          sendRpcResult(requestId, true, { ok: true });
          return;
        }
        case 'fetchChangelog': {
          pushChannel('changelog', DEFAULT_CHANGELOG);
          sendRpcResult(requestId, true, DEFAULT_CHANGELOG);
          return;
        }
        default:
          sendRpcResult(requestId, false, { error: 'Unknown RPC: ' + cmd });
          return;
      }
    } catch (err) {
      sendRpcResult(requestId, false, { error: (err && err.message) || String(err) });
    }
  }

  async function buildStatsSnapshot() {
    var st = getDTunesState() || {};
    var remoteStats = null;
    var remoteDaily = null;
    if (g.cloudLibrary && g.cloudLibrary.session && g.dverse && g.dverse.dtunes) {
      try {
        if (typeof g.dverse.dtunes.fetchListeningStats === 'function') {
          remoteStats = await g.dverse.dtunes.fetchListeningStats().catch(function () { return null; });
        }
        if (typeof g.dverse.dtunes.fetchListeningDaily === 'function') {
          remoteDaily = await g.dverse.dtunes.fetchListeningDaily().catch(function () { return null; });
        }
      } catch (_) {}
    }
    var history = Array.isArray(st.playHistory) ? st.playHistory : [];
    var artistCounts = st.artistPlayCounts || {};
    var topArtists = Object.keys(artistCounts)
      .map(function (name) { return { id: name, name: name, imageUrl: '', subtitle: '', playCount: Number(artistCounts[name]) || 0, following: false }; })
      .sort(function (a, b) { return b.playCount - a.playCount; })
      .slice(0, 10);
    var totalMinutes = history.reduce(function (sum, t) {
      return sum + (Number(t && (t.duration || t.durationSec) || 180) / 60);
    }, 0);
    var recentDays = (Array.isArray(remoteDaily) ? remoteDaily : []).slice(-14).map(function (d) {
      return {
        dateLabel: String(d.day || d.date || ''),
        plays: Number(d.plays || d.play_count || 0) || 0,
        minutes: Number(d.minutes || Math.round((Number(d.duration_seconds || 0)) / 60)) || 0
      };
    });
    return {
      loading: false,
      totalPlays: Number(remoteStats && (remoteStats.totalPlays || remoteStats.total_plays)) || history.length,
      totalMinutes: Number(remoteStats && (remoteStats.totalMinutes || remoteStats.total_minutes)) || Math.round(totalMinutes),
      uniqueTracks: Number(remoteStats && (remoteStats.uniqueTracks || remoteStats.unique_tracks)) || new Set(history.map(function (t) { return t && t.id; }).filter(Boolean)).size,
      uniqueArtists: Number(remoteStats && (remoteStats.uniqueArtists || remoteStats.unique_artists)) || Object.keys(artistCounts).length,
      likedCount: Array.isArray(st.likedIds) ? st.likedIds.length : 0,
      topArtists: topArtists,
      topTracks: normalizeTrackArray(history, 10),
      recentDays: recentDays
    };
  }

  // ============================================================================
  // Image Fetcher -> Premultiplied BGRA8 (WASM PixelImageSource)
  // ============================================================================

  function requestImage(requestId, url, bucketPx) {
    if (!isReady()) return;
    var safeUrl = sanitizeImageUrl(url);
    if (!safeUrl) {
      failImage(requestId);
      return;
    }
    bridgeState.canceledImages.delete(requestId);
    bridgeState.imageQueue.push({
      requestId: requestId >>> 0,
      url: safeUrl,
      bucketPx: Math.max(32, Math.min(640, Number(bucketPx) || 96))
    });
    pumpImageQueue();
  }

  function cancelImage(requestId) {
    var id = requestId >>> 0;
    bridgeState.canceledImages.add(id);
    bridgeState.imageQueue = bridgeState.imageQueue.filter(function (job) { return job.requestId !== id; });
    var active = bridgeState.inFlightImages.get(id);
    if (active) {
      try { active.src = ''; } catch (_) {}
      bridgeState.inFlightImages.delete(id);
    }
  }

  function failImage(requestId) {
    var mod = bridgeState.mod;
    if (isReady() && mod && typeof mod._dtunes_uiui_set_image_failed === 'function') {
      mod._dtunes_uiui_set_image_failed(requestId >>> 0);
    }
  }

  function pumpImageQueue() {
    while (bridgeState.activeImageCount < MAX_CONCURRENT_IMAGES && bridgeState.imageQueue.length > 0) {
      var job = bridgeState.imageQueue.shift();
      if (!job || bridgeState.canceledImages.has(job.requestId)) {
        bridgeState.canceledImages.delete(job && job.requestId);
        continue;
      }
      runImageJob(job);
    }
  }

  function runImageJob(job) {
    if (typeof Image === 'undefined') {
      failImage(job.requestId);
      return;
    }
    bridgeState.activeImageCount++;
    var img = new Image();
    img.decoding = 'async';
    if (job.url.indexOf('data:') !== 0) {
      img.crossOrigin = 'anonymous';
    }
    bridgeState.inFlightImages.set(job.requestId, img);

    var finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      bridgeState.inFlightImages.delete(job.requestId);
      bridgeState.activeImageCount = Math.max(0, bridgeState.activeImageCount - 1);
      pumpImageQueue();
    }

    img.onload = function () {
      try {
        if (bridgeState.canceledImages.has(job.requestId) || !isReady()) {
          bridgeState.canceledImages.delete(job.requestId);
          return;
        }
        var nw = img.naturalWidth || img.width || 0;
        var nh = img.naturalHeight || img.height || 0;
        if (nw <= 0 || nh <= 0) {
          failImage(job.requestId);
          return;
        }
        var scale = Math.min(1, job.bucketPx / Math.max(nw, nh));
        var w = Math.max(1, Math.round(nw * scale));
        var h = Math.max(1, Math.round(nh * scale));
        var canvas = typeof OffscreenCanvas === 'function'
          ? new OffscreenCanvas(w, h)
          : (doc ? doc.createElement('canvas') : null);
        if (!canvas) {
          failImage(job.requestId);
          return;
        }
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          failImage(job.requestId);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        var rgba = ctx.getImageData(0, 0, w, h).data;
        var len = w * h * 4;
        var bgra = new Uint8Array(len);
        var opaque = 1;
        for (var i = 0; i < len; i += 4) {
          var a = rgba[i + 3];
          if (a === 255) {
            bgra[i] = rgba[i + 2];
            bgra[i + 1] = rgba[i + 1];
            bgra[i + 2] = rgba[i];
            bgra[i + 3] = 255;
          } else {
            opaque = 0;
            bgra[i] = Math.round((rgba[i + 2] * a) / 255);
            bgra[i + 1] = Math.round((rgba[i + 1] * a) / 255);
            bgra[i + 2] = Math.round((rgba[i] * a) / 255);
            bgra[i + 3] = a;
          }
        }
        var mod = bridgeState.mod;
        if (mod && typeof mod._dtunes_uiui_alloc === 'function' && typeof mod._dtunes_uiui_set_image_bgra === 'function') {
          var ptr = mod._dtunes_uiui_alloc(len);
          if (ptr) {
            try {
              mod.HEAPU8.set(bgra, ptr);
              mod._dtunes_uiui_set_image_bgra(job.requestId, w, h, opaque, ptr, len);
            } finally {
              if (typeof mod._dtunes_uiui_free === 'function') mod._dtunes_uiui_free(ptr);
            }
          } else {
            failImage(job.requestId);
          }
        }
      } catch (_) {
        failImage(job.requestId);
      } finally {
        finish();
      }
    };

    img.onerror = function () {
      if (!bridgeState.canceledImages.has(job.requestId)) {
        failImage(job.requestId);
      } else {
        bridgeState.canceledImages.delete(job.requestId);
      }
      finish();
    };

    img.src = job.url;
  }

  // ============================================================================
  // Native HTML <input> / <textarea> Overlay (#uiui-input-layer)
  // ============================================================================

  function ensureInputStyles() {
    if (!doc || bridgeState.inputStyleEl) return;
    var style = doc.createElement('style');
    style.id = 'dtunes-uiui-input-style';
    style.textContent =
      '#uiui-input-layer .uiui-overlay-input{' +
        'position:fixed;box-sizing:border-box;margin:0;padding:0;' +
        'border:0;outline:0;background:transparent;box-shadow:none;' +
        '-webkit-appearance:none;appearance:none;border-radius:0;' +
        'pointer-events:auto;resize:none;' +
        'font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;' +
        'font-weight:400;line-height:1.25;letter-spacing:-0.01em;' +
        'color:#000000;caret-color:#0088ff;' +
      '}' +
      '#uiui-input-layer .uiui-overlay-input::placeholder{' +
        'color:rgba(60,60,67,0.6);' +
      '}' +
      '#uiui-input-layer[data-theme="dark"] .uiui-overlay-input{' +
        'color:#ffffff;caret-color:#0091ff;' +
      '}' +
      '#uiui-input-layer[data-theme="dark"] .uiui-overlay-input::placeholder{' +
        'color:rgba(235,235,245,0.6);' +
      '}' +
      '#uiui-input-layer .uiui-overlay-input::-webkit-search-cancel-button,' +
      '#uiui-input-layer .uiui-overlay-input::-webkit-search-decoration{' +
        'display:none;-webkit-appearance:none;appearance:none;' +
      '}';
    (doc.head || doc.documentElement).appendChild(style);
    bridgeState.inputStyleEl = style;
  }

  function applyInputTheme(darkMode) {
    if (!doc) return;
    var layer = doc.getElementById('uiui-input-layer');
    if (layer) layer.setAttribute('data-theme', darkMode ? 'dark' : 'light');
  }

  function getOrCreateInput(fieldId, kind) {
    if (!doc) return null;
    var layer = doc.getElementById('uiui-input-layer');
    if (!layer) return null;
    ensureInputStyles();

    var existing = bridgeState.inputElements.get(fieldId);
    var wantTag = kind === 2 ? 'TEXTAREA' : 'INPUT';
    if (existing && existing.tagName === wantTag) {
      return existing;
    }
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }

    var el = doc.createElement(wantTag === 'TEXTAREA' ? 'textarea' : 'input');
    el.className = 'uiui-overlay-input';
    el.setAttribute('data-uiui-field-id', String(fieldId));
    el.setAttribute('autocomplete', 'off');
    el.setAttribute('autocorrect', kind === 3 ? 'off' : 'on');
    el.setAttribute('spellcheck', kind === 0 || kind === 3 || kind === 4 ? 'false' : 'true');
    if (wantTag === 'INPUT') {
      if (kind === 0) el.type = 'search';
      else if (kind === 3) el.type = 'url';
      else if (kind === 4) { el.type = 'number'; el.inputMode = 'numeric'; }
      else el.type = 'text';
    }

    el.addEventListener('input', function () {
      if (bridgeState.syncingInputValue || !isReady()) return;
      var mod = bridgeState.mod;
      if (typeof mod._dtunes_uiui_set_input_text === 'function') {
        withUtf8(el.value, function (ptr) { mod._dtunes_uiui_set_input_text(fieldId | 0, ptr); });
      }
    });

    el.addEventListener('keydown', function (ev) {
      if (!isReady()) return;
      var mod = bridgeState.mod;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (typeof mod._dtunes_uiui_input_cancel === 'function') mod._dtunes_uiui_input_cancel(fieldId | 0);
        el.blur();
      } else if (ev.key === 'Enter' && wantTag !== 'TEXTAREA' && !ev.shiftKey) {
        ev.preventDefault();
        if (typeof mod._dtunes_uiui_input_submit === 'function') {
          withUtf8(el.value, function (ptr) { mod._dtunes_uiui_input_submit(fieldId | 0, ptr); });
        }
      }
    });

    el.addEventListener('focus', function () {
      if (!isReady()) return;
      if (typeof bridgeState.mod._dtunes_uiui_input_focus === 'function') {
        bridgeState.mod._dtunes_uiui_input_focus(fieldId | 0, 1);
      }
    });

    el.addEventListener('blur', function () {
      if (!isReady()) return;
      if (typeof bridgeState.mod._dtunes_uiui_input_focus === 'function') {
        bridgeState.mod._dtunes_uiui_input_focus(fieldId | 0, 0);
      }
    });

    layer.appendChild(el);
    bridgeState.inputElements.set(fieldId, el);
    return el;
  }

  function inputShow(fieldId, kind, x, y, width, height, fontSize, focused, placeholder, value, darkMode, enterKeyHint) {
    applyInputTheme(Boolean(darkMode));
    var el = getOrCreateInput(fieldId, kind);
    if (!el) return;
    el.style.display = 'block';
    el.style.visibility = 'visible';
    if (width > 0 && height > 0) {
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      el.style.width = width + 'px';
      el.style.height = height + 'px';
    }
    var safeFont = Math.max(16, Number(fontSize) || 16);
    el.style.fontSize = safeFont + 'px';
    el.placeholder = placeholder || '';
    if (enterKeyHint) {
      try { el.enterKeyHint = enterKeyHint; } catch (_) {}
    }
    var nextVal = value || '';
    if (el.value !== nextVal && (!doc || doc.activeElement !== el || !el.value || nextVal === '')) {
      bridgeState.syncingInputValue = true;
      el.value = nextVal;
      bridgeState.syncingInputValue = false;
    }
    if (focused && doc && doc.activeElement !== el) {
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) {} }
    } else if (!focused && doc && doc.activeElement === el) {
      try { el.blur(); } catch (_) {}
    }
  }

  function inputHide(fieldId) {
    var el = bridgeState.inputElements.get(fieldId);
    if (!el) return;
    if (doc && doc.activeElement === el) {
      try { el.blur(); } catch (_) {}
    }
    el.style.display = 'none';
    el.style.visibility = 'hidden';
  }

  // ============================================================================
  // Platform Utilities
  // ============================================================================

  function openUrl(urlOrRoute) {
    var url = String(urlOrRoute || '').trim();
    if (!url || !g.location) return;
    if (url.charAt(0) === '/') {
      g.location.assign(url);
    } else {
      try { g.open(url, '_blank', 'noopener,noreferrer'); } catch (_) {}
    }
  }

  function setStatusBarStyle(style) {
    if (typeof g.uiuiStatusBarStyle === 'function') {
      g.uiuiStatusBarStyle(style);
    }
  }

  function setHostStatus(text, isFailure) {
    if (typeof g.uiuiHostStatus === 'function') {
      g.uiuiHostStatus(text, Boolean(isFailure));
    }
  }

  function haptic(style) {
    try {
      var s = style || 'selection';
      if (g.haptics && typeof g.haptics.trigger === 'function') {
        g.haptics.trigger(s);
      } else if (g.haptic && typeof g.haptic === 'object') {
        if (s === 'error' && typeof g.haptic.error === 'function') g.haptic.error();
        else if (s === 'success' && typeof g.haptic.success === 'function') g.haptic.success();
        else if ((s === 'heavy' || s === 'medium') && typeof g.haptic.impact === 'function') g.haptic.impact(s);
        else if (typeof g.haptic.selection === 'function') g.haptic.selection();
        else if (typeof g.haptic.light === 'function') g.haptic.light();
      } else if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(s === 'error' ? [18, 30, 18] : 8);
      }
    } catch (_) {}
  }

  function copyText(text) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(String(text || ''));
      }
    } catch (_) {}
    return Promise.resolve();
  }

  function shareText(title, text, url) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        navigator.share({ title: title || "D'Tunes", text: text || '', url: url || '' }).catch(function () {});
        return;
      }
    } catch (_) {}
    copyText(url || text || title || '');
    pushToast('Copied link to clipboard', 'success', 2.0);
  }

  // ============================================================================
  // Lifecycle Observers (Audio, Viewport, Appearance, Offline, Toast)
  // ============================================================================

  function stopProgressRaf() {
    if (bridgeState.progressRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(bridgeState.progressRaf);
    }
    bridgeState.progressRaf = 0;
  }

  function startProgressRaf() {
    if (bridgeState.progressRaf || typeof requestAnimationFrame !== 'function') return;
    function step(ts) {
      bridgeState.progressRaf = 0;
      if (!isReady()) return;
      var audio = getAudioEl();
      var st = getDTunesState();
      var playing = Boolean((st && st.playing) || (audio && !audio.paused && !audio.ended));
      if (!playing) return;
      if (ts - bridgeState.lastProgressPushMs >= 100) {
        bridgeState.lastProgressPushMs = ts;
        pushProgress();
      }
      bridgeState.progressRaf = requestAnimationFrame(step);
    }
    bridgeState.progressRaf = requestAnimationFrame(step);
  }

  function addTrackedListener(target, mapArr, type, handler, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, opts);
    mapArr.push([target, type, handler, opts]);
  }

  function clearTrackedListeners(mapArr) {
    while (mapArr.length > 0) {
      var rec = mapArr.pop();
      try { rec[0].removeEventListener(rec[1], rec[2], rec[3]); } catch (_) {}
    }
  }

  function readSafeAreaFromDom() {
    if (!doc || typeof g.getComputedStyle !== 'function') return;
    var el = doc.getElementById('uiui-safe-area');
    if (!el) return;
    try {
      var cs = g.getComputedStyle(el);
      setSafeArea(parseFloat(cs.paddingTop) || 0, parseFloat(cs.paddingLeft) || 0, parseFloat(cs.paddingBottom) || 0, parseFloat(cs.paddingRight) || 0);
    } catch (_) {}
  }

  function readVisualViewport() {
    if (!g.visualViewport) return;
    var vv = g.visualViewport;
    var innerH = Number(g.innerHeight) || 0;
    var curW = Math.round(vv.width || Number(g.innerWidth) || 0);
    if (!bridgeState.baselineViewportW || Math.abs(curW - bridgeState.baselineViewportW) > 60) {
      bridgeState.baselineViewportW = curW;
      bridgeState.baselineViewportH = Math.max(innerH, vv.height || 0);
    } else if (innerH > (bridgeState.baselineViewportH || 0)) {
      bridgeState.baselineViewportH = innerH;
    }
    var directInset = Math.max(0, innerH - (vv.height + vv.offsetTop));
    var resizedInset = (doc && doc.activeElement && (doc.activeElement.tagName === 'INPUT' || doc.activeElement.tagName === 'TEXTAREA'))
      ? Math.max(0, (bridgeState.baselineViewportH || innerH) - (vv.height + vv.offsetTop))
      : 0;
    var inset = Math.max(directInset, resizedInset);
    if (inset < 40) inset = 0; // Ignore tiny browser toolbar deltas
    if (Math.abs(inset - bridgeState.lastKeyboardInset) > 1 || Math.abs(vv.offsetTop - bridgeState.lastViewportOffsetTop) > 1) {
      setKeyboardInset(inset, vv.offsetTop || 0);
    }
  }

  function attach(wasmModule) {
    if (!wasmModule) return;
    if (bridgeState.attached) detach();
    bridgeState.mod = wasmModule;
    bridgeState.attached = true;

    // 1. Intercept ui.showToast so D'Tunes toasts appear in native UiUi ToastHud.
    var ui = getUI();
    if (ui && typeof ui.showToast === 'function' && !bridgeState.origShowToast) {
      bridgeState.origShowToast = ui.showToast;
      ui.showToast = function (message, type, duration) {
        pushToast(message, type, duration);
      };
    }

    // 2. Bind audio element listeners for instant progress + play/pause state updates.
    var audio = getAudioEl();
    if (audio) {
      var onPlaybackEvent = function () {
        pushProgress();
        if (!audio.paused && !audio.ended) startProgressRaf();
        else stopProgressRaf();
      };
      ['play', 'playing', 'pause', 'ended', 'waiting', 'loadstart', 'loadedmetadata', 'durationchange', 'seeked', 'volumechange', 'timeupdate'].forEach(function (ev) {
        addTrackedListener(audio, bridgeState.audioListeners, ev, ev === 'timeupdate' ? pushProgress : onPlaybackEvent);
      });
    }

    // 3. Appearance, safe area & visualViewport keyboard listeners.
    addTrackedListener(g, bridgeState.winListeners, 'resize', function () {
      readSafeAreaFromDom();
      readVisualViewport();
    });
    addTrackedListener(g, bridgeState.winListeners, 'dverse:ready', function () {
      pushChannel('auth', buildAuthSnapshot());
    });
    if (g.visualViewport) {
      addTrackedListener(g.visualViewport, bridgeState.vvListeners, 'resize', readVisualViewport);
      addTrackedListener(g.visualViewport, bridgeState.vvListeners, 'scroll', readVisualViewport);
    }
    if (typeof g.matchMedia === 'function') {
      var mq = g.matchMedia('(prefers-color-scheme: dark)');
      bridgeState.mediaQuery = mq;
      bridgeState.mediaListener = function () {
        if (readAppearanceSetting() === 'system') {
          applyInputTheme(Boolean(mq.matches));
          if (isReady() && typeof bridgeState.mod._dtunes_uiui_set_appearance === 'function') {
            bridgeState.mod._dtunes_uiui_set_appearance(0);
          }
        }
      };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', bridgeState.mediaListener);
      else if (typeof mq.addListener === 'function') mq.addListener(bridgeState.mediaListener);
    }

    // 4. Reactive offline downloads listener.
    var off = getOfflineStore();
    if (off && typeof off.onChange === 'function') {
      try { bridgeState.offlineUnsub = off.onChange(refreshDownloadsList); } catch (_) {}
    }

    // 5. Initial hydration + lightweight 1s change detector (never runs every frame).
    readSafeAreaFromDom();
    applyInputTheme(
      readAppearanceSetting() === 'dark' ||
      (readAppearanceSetting() === 'system' && Boolean(g.matchMedia && g.matchMedia('(prefers-color-scheme: dark)').matches))
    );
    pushState();
    refreshDownloadsList();
    handleRefreshHome(false);

    bridgeState.pollTimer = setInterval(function () {
      if (!isReady()) return;
      var fp = computeFingerprint();
      if (fp !== bridgeState.lastFingerprint) {
        bridgeState.lastFingerprint = fp;
        pushChannel('playback', buildPlaybackSnapshot());
        pushChannel('library', buildLibrarySnapshot());
        pushChannel('settings', buildSettingsSnapshot());
        pushChannel('auth', buildAuthSnapshot());
        pushChannel('search', buildSearchSnapshot());
      } else if (g.sleepTimer && g.sleepTimer.mode === 'duration') {
        pushChannel('timer', buildSleepTimerSnapshot());
      }
    }, 1000);
  }

  function detach() {
    bridgeState.attached = false;
    stopProgressRaf();
    if (bridgeState.pollTimer) {
      clearInterval(bridgeState.pollTimer);
      bridgeState.pollTimer = null;
    }

    // Restore intercepted ui.showToast.
    var ui = getUI();
    if (ui && bridgeState.origShowToast) {
      ui.showToast = bridgeState.origShowToast;
    }
    bridgeState.origShowToast = null;

    clearTrackedListeners(bridgeState.audioListeners);
    clearTrackedListeners(bridgeState.winListeners);
    clearTrackedListeners(bridgeState.vvListeners);

    if (bridgeState.mediaQuery && bridgeState.mediaListener) {
      try {
        if (typeof bridgeState.mediaQuery.removeEventListener === 'function') {
          bridgeState.mediaQuery.removeEventListener('change', bridgeState.mediaListener);
        } else if (typeof bridgeState.mediaQuery.removeListener === 'function') {
          bridgeState.mediaQuery.removeListener(bridgeState.mediaListener);
        }
      } catch (_) {}
    }
    bridgeState.mediaQuery = null;
    bridgeState.mediaListener = null;

    if (typeof bridgeState.offlineUnsub === 'function') {
      try { bridgeState.offlineUnsub(); } catch (_) {}
    }
    bridgeState.offlineUnsub = null;

    // Cancel pending image loads.
    bridgeState.imageQueue = [];
    bridgeState.inFlightImages.forEach(function (img) {
      try { img.src = ''; } catch (_) {}
    });
    bridgeState.inFlightImages.clear();
    bridgeState.canceledImages.clear();
    bridgeState.activeImageCount = 0;

    // Cleanly remove DOM input overlays & injected style element.
    bridgeState.inputElements.forEach(function (el) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });
    bridgeState.inputElements.clear();
    if (bridgeState.inputStyleEl && bridgeState.inputStyleEl.parentNode) {
      bridgeState.inputStyleEl.parentNode.removeChild(bridgeState.inputStyleEl);
    }
    bridgeState.inputStyleEl = null;

    bridgeState.mod = null;
    bridgeState.audioEl = null;
    bridgeState.lastFingerprint = '';
  }

  var api = {
    attach: attach,
    detach: detach,
    action: dispatchAction,
    dispatchAction: dispatchAction,
    rpc: rpc,
    pushState: pushState,
    pushChannel: pushChannel,
    pushLyrics: pushLyrics,
    pushProgress: pushProgress,
    pushToast: pushToast,
    setAppearance: setAppearance,
    setSafeArea: setSafeArea,
    setKeyboardInset: setKeyboardInset,
    requestImage: requestImage,
    cancelImage: cancelImage,
    inputShow: inputShow,
    inputHide: inputHide,
    openUrl: openUrl,
    setStatusBarStyle: setStatusBarStyle,
    setHostStatus: setHostStatus,
    haptic: haptic,
    copyText: copyText,
    isAttached: function () { return bridgeState.attached; }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.dtunesUiUiBridge = api;
  }
})();
