/**
 * Cue — Autonomous Groq-Powered Live DJ & Personalized Prompt Engine for D'Tunes (Automix Edition)
 *
 * - Default DJ-cut pacing (65-120s cuts hitting verse & chorus), switchable to Full or Rapid, always overridable by prompt
 * - Track 1 starts cleanly at 0:00; Track 2+ enters straight on Cue's chosen hook/chorus/drop via Automix
 * - Auto-enables Automix on session start (restoring previous setting on exit) and passes exact exit_sec / entry_sec hints
 * - Intent-aware live steering: finish_phrase_transition, update_next_only, or immediate_transition
 * - Uses the exact same library & taste datapoints as Daily Mix for both song selection and personalized prompt chips
 */
(function initDTunesCue() {
  if (typeof window === 'undefined' || window.__dtunesCueInitialized) return;
  window.__dtunesCueInitialized = true;

  const MIN_HISTORY_SECONDS = 7;
  const STATS_STORAGE_KEY = 'dtunes_unified_song_stats_v1';
  const RECENT_HISTORY_KEY = 'dtunes_recent_play_timestamps_v1';
  const AGENT_MEMORY_KEY = 'dtunes_cue_memory_v1';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const AUTH_TIMEOUT_MS = 1200;
  const STATS_FETCH_TIMEOUT_MS = 900;
  const MAX_PAYLOAD_SONG_STATS = 60;
  const PROMPT_CACHE_TTL_MS = 10 * 60 * 1000;
  // Tiny valid 1-sample silent PCM WAV to unlock <audio> synchronously on user click before async fetch
  const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

  let audioElementUnlocked = false;

  function formatMmSs(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem < 10 ? '0' : ''}${rem}`;
  }

  function readStatsMap() {
    try {
      const raw = localStorage.getItem(STATS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeStatsMap(map) {
    try {
      localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function readRecentHistory() {
    try {
      const raw = localStorage.getItem(RECENT_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function writeRecentHistory(entries) {
    try {
      localStorage.setItem(RECENT_HISTORY_KEY, JSON.stringify(entries.slice(0, 120)));
    } catch (_) {}
  }

  function resolveSongFromState(item, appState) {
    if (!item) return null;
    if (typeof item === 'object') return item;
    const id = String(item);
    try {
      const fromStore = window.songStore && typeof window.songStore.get === 'function'
        ? window.songStore.get(id)
        : null;
      if (fromStore) return fromStore;
    } catch (_) {}
    const historyList = Array.isArray(appState?.playHistory) ? appState.playHistory : [];
    const fromHistory = historyList.find((h) => h && String(h.id || h.saavn_id || '') === id);
    if (fromHistory) return fromHistory;
    const favList = Array.isArray(appState?.favorites) ? appState.favorites : [];
    const fromFav = favList.find((f) => f && String(f.id || f.saavn_id || '') === id);
    if (fromFav) return fromFav;
    return null;
  }

  function iteratePlaylists(playlistsValue) {
    const out = [];
    if (!playlistsValue) return out;
    if (Array.isArray(playlistsValue)) {
      for (const pl of playlistsValue) {
        if (!pl || typeof pl !== 'object') continue;
        const songs = Array.isArray(pl.songs) ? pl.songs : [];
        if (songs.length > 0) out.push({ name: String(pl.name || pl.title || 'Playlist'), songs });
      }
      return out;
    }
    if (typeof playlistsValue === 'object') {
      for (const [name, songs] of Object.entries(playlistsValue)) {
        if (Array.isArray(songs) && songs.length > 0) {
          out.push({ name: String(name), songs });
        }
      }
    }
    return out;
  }

  function recordNewRecommendation(song) {
    if (!song) return;
    const id = String(song.id || song.saavn_id || '').trim();
    if (!id) return;
    const map = readStatsMap();
    const prev = map[id] || {
      id,
      title: song.title || song.name || '',
      artist: song.artist || song.primary_artists || '',
      album: song.album || '',
      inLibrary: false,
      isLiked: false,
      playCount: 0,
      totalPlaySeconds: 0,
      avgCompletionPct: 0,
      timesRecommendedNew: 0,
      timesPlayedFromRec: 0,
    };
    prev.timesRecommendedNew = (prev.timesRecommendedNew || 0) + 1;
    prev.lastRecommendedAt = new Date().toISOString();
    map[id] = prev;
    writeStatsMap(map);
    try { window.dverse?.dtunes?.upsertSongStat?.(prev); } catch (_) {}
  }

  function recordUnifiedPlay(song, playedSeconds, durationSeconds, meta = {}) {
    if (!song) return false;
    const played = Number(playedSeconds) || 0;
    if (played < MIN_HISTORY_SECONDS) return false;

    const id = String(song.id || song.saavn_id || '').trim();
    if (!id) return false;
    const duration = Math.max(1, Number(durationSeconds || song.duration) || 210);
    const completionPct = Math.max(0, Math.min(100, Math.round((played / duration) * 1000) / 10));

    const map = readStatsMap();
    const prev = map[id] || {
      id,
      title: song.title || song.name || '',
      artist: song.artist || song.primary_artists || '',
      album: song.album || '',
      inLibrary: Boolean(meta.inLibrary),
      isLiked: Boolean(meta.isLiked),
      playCount: 0,
      totalPlaySeconds: 0,
      avgCompletionPct: 0,
      timesRecommendedNew: 0,
      timesPlayedFromRec: 0,
    };

    const nextCount = (prev.playCount || 0) + 1;
    prev.title = song.title || song.name || prev.title;
    prev.artist = song.artist || song.primary_artists || prev.artist;
    prev.album = song.album || prev.album;
    if (meta.inLibrary !== undefined) prev.inLibrary = Boolean(meta.inLibrary);
    if (meta.isLiked !== undefined) prev.isLiked = Boolean(meta.isLiked);
    prev.playCount = nextCount;
    prev.totalPlaySeconds = Math.round((prev.totalPlaySeconds || 0) + played);
    prev.avgCompletionPct = Math.round((((prev.avgCompletionPct || 0) * (nextCount - 1)) + completionPct) / nextCount * 10) / 10;
    prev.lastPlayedAt = new Date().toISOString();
    if (meta.fromRecommendation || (prev.timesRecommendedNew || 0) > (prev.timesPlayedFromRec || 0)) {
      prev.timesPlayedFromRec = (prev.timesPlayedFromRec || 0) + 1;
    }

    map[id] = prev;
    writeStatsMap(map);
    try { window.dverse?.dtunes?.upsertSongStat?.(prev); } catch (_) {}

    const recent = readRecentHistory();
    recent.unshift({
      id,
      title: prev.title,
      artist: prev.artist,
      playedSeconds: Math.round(played),
      completionPct,
      playedAt: prev.lastPlayedAt,
    });
    const cutoff = Date.now() - DAY_MS;
    writeRecentHistory(recent.filter((e) => Date.parse(e.playedAt) >= cutoff));
    return true;
  }

  function getUnifiedSongDatapoints(appState) {
    const map = readStatsMap();
    const likedIds = new Set();
    const playlistIds = new Set();
    const libraryIds = new Set();

    const favList = Array.isArray(appState?.favorites) ? appState.favorites : [];
    for (const fav of favList) {
      const id = String(fav?.id || fav?.saavn_id || '').trim();
      if (id) likedIds.add(id);
    }

    const rawLikedIds = Array.isArray(appState?.likedIds) ? appState.likedIds : [];
    for (const item of rawLikedIds) {
      const song = resolveSongFromState(item, appState);
      const id = String(song?.id || song?.saavn_id || (typeof item === 'string' ? item : '')).trim();
      if (id) likedIds.add(id);
      if (song && id && !map[id]) {
        map[id] = {
          id,
          title: song.title || song.name || '',
          artist: song.artist || song.primary_artists || '',
          album: song.album || '',
          inLibrary: true,
          isLiked: true,
          playCount: 1,
          avgCompletionPct: 80,
          timesRecommendedNew: 0,
          timesPlayedFromRec: 0,
        };
      }
    }

    const rawLibIds = Array.isArray(appState?.libraryIds) ? appState.libraryIds : [];
    for (const item of rawLibIds) {
      const song = resolveSongFromState(item, appState);
      const id = String(song?.id || song?.saavn_id || (typeof item === 'string' ? item : '')).trim();
      if (id) libraryIds.add(id);
      if (song && id && !map[id]) {
        map[id] = {
          id,
          title: song.title || song.name || '',
          artist: song.artist || song.primary_artists || '',
          album: song.album || '',
          inLibrary: true,
          isLiked: likedIds.has(id),
          playCount: 1,
          avgCompletionPct: 75,
          timesRecommendedNew: 0,
          timesPlayedFromRec: 0,
        };
      }
    }

    for (const pl of iteratePlaylists(appState?.playlists)) {
      for (const s of pl.songs) {
        const id = String(s?.id || s?.saavn_id || '').trim();
        if (!id) continue;
        playlistIds.add(id);
        if (!map[id]) {
          map[id] = {
            id,
            title: s.title || s.name || '',
            artist: s.artist || s.primary_artists || '',
            album: s.album || '',
            inLibrary: true,
            isLiked: likedIds.has(id),
            playCount: 1,
            avgCompletionPct: 75,
            timesRecommendedNew: 0,
            timesPlayedFromRec: 0,
          };
        }
      }
    }

    for (const fav of favList) {
      const id = String(fav?.id || fav?.saavn_id || '').trim();
      if (!id) continue;
      if (!map[id]) {
        map[id] = {
          id,
          title: fav.title || fav.name || '',
          artist: fav.artist || fav.primary_artists || '',
          album: fav.album || '',
          inLibrary: true,
          isLiked: true,
          playCount: 1,
          avgCompletionPct: 80,
          timesRecommendedNew: 0,
          timesPlayedFromRec: 0,
        };
      } else {
        map[id].isLiked = true;
        map[id].inLibrary = true;
      }
    }

    return Object.values(map).map((item) => ({
      ...item,
      isLiked: item.isLiked || likedIds.has(item.id),
      inLibrary: item.inLibrary || likedIds.has(item.id) || libraryIds.has(item.id) || playlistIds.has(item.id),
    }));
  }

  function getCompactSongStatsForApi(appState) {
    return getUnifiedSongDatapoints(appState)
      .sort((a, b) => ((b.isLiked ? 4 : 0) + (b.playCount || 0)) - ((a.isLiked ? 4 : 0) + (a.playCount || 0)))
      .slice(0, MAX_PAYLOAD_SONG_STATS);
  }

  function buildLocalTasteSnapshot(appState) {
    const toPair = (item) => {
      const song = resolveSongFromState(item, appState);
      if (!song) return null;
      const title = String(song.name || song.title || '').trim();
      if (!title) return null;
      return {
        title,
        artist: String(song.artist || song.primary_artists || '').trim(),
      };
    };

    const playlists = iteratePlaylists(appState?.playlists)
      .slice(0, 10)
      .map((pl) => ({
        name: pl.name,
        count: pl.songs.length,
        songs: pl.songs.slice(0, 8).map((s) => ({
          title: String(s?.name || s?.title || '').trim(),
          artist: String(s?.artist || s?.primary_artists || '').trim(),
        })).filter((s) => s.title),
      }));

    const history = (Array.isArray(appState?.playHistory) ? appState.playHistory : [])
      .slice(0, 25)
      .map((h) => ({
        title: String(h?.name || h?.title || '').trim(),
        artist: String(h?.artist || h?.primary_artists || '').trim(),
        playedAt: h?.playedAt || '',
      }))
      .filter((h) => h.title);

    const liked = (Array.isArray(appState?.likedIds) ? appState.likedIds : [])
      .map(toPair)
      .filter(Boolean)
      .slice(0, 60);

    const library = (Array.isArray(appState?.libraryIds) ? appState.libraryIds : [])
      .map(toPair)
      .filter(Boolean)
      .slice(0, 60);

    const disliked = (Array.isArray(appState?.dislikedSongs) ? appState.dislikedSongs : [])
      .map(toPair)
      .filter(Boolean)
      .slice(0, 50);

    const artistCounts = new Map();
    if (appState?.artistPlayCounts && typeof appState.artistPlayCounts === 'object') {
      for (const [name, count] of Object.entries(appState.artistPlayCounts)) {
        const clean = String(name || '').trim();
        if (clean) artistCounts.set(clean, (artistCounts.get(clean) || 0) + (Number(count) || 1));
      }
    }
    const tallyArtists = (list, weight) => {
      for (const s of list) {
        const raw = String(s?.artist || '').trim();
        if (!raw) continue;
        const primary = raw.split(',')[0].trim();
        if (!primary || /^artist|unknown/i.test(primary)) continue;
        artistCounts.set(primary, (artistCounts.get(primary) || 0) + weight);
      }
    };
    tallyArtists(liked, 3);
    tallyArtists(history, 2);
    for (const pl of playlists) tallyArtists(pl.songs, 2);

    const artists = Array.from(artistCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([name, count]) => ({ name, count }));

    return { playlists, history, artists, liked, library, disliked, stats: [] };
  }

  async function buildCueTastePayload(appState) {
    const taste = buildLocalTasteSnapshot(appState);
    try {
      const fetcher = window.dverse?.dtunes?.fetchListeningStats;
      if (typeof fetcher === 'function') {
        const rows = await Promise.race([
          fetcher(15),
          new Promise((resolve) => setTimeout(() => resolve([]), STATS_FETCH_TIMEOUT_MS)),
        ]);
        if (Array.isArray(rows) && rows.length > 0) {
          taste.stats = rows.map((row) => {
            const track = row?.dtunes_tracks || {};
            return {
              title: String(track.title || '').trim(),
              artist: String(track.artist || '').trim(),
              playCount: Number(row?.play_count) || 0,
            };
          }).filter((s) => s.title);
        }
      }
    } catch (_) {}
    return taste;
  }

  function buildInstantLocalPrompts(appState) {
    const taste = buildLocalTasteSnapshot(appState);
    const out = [];
    const hour = new Date().getHours();
    const timeSuggestion = hour >= 22 || hour < 5
      ? { label: 'Late Night', prompt: 'Late night chill vibes tailored to my taste' }
      : hour < 12
        ? { label: 'Morning Boost', prompt: 'Fresh morning energy blending my favorites with feel-good tracks' }
        : hour < 17
          ? { label: 'Afternoon Flow', prompt: 'Smooth afternoon flow matching my library vibe' }
          : { label: 'Evening Unwind', prompt: 'Golden hour unwind with warm melodic tracks I love' };

    if (taste.artists.length >= 2) {
      out.push({
        label: `${taste.artists[0].name} Mix`,
        prompt: `Songs like ${taste.artists[0].name} and ${taste.artists[1].name} with fresh discoveries`,
      });
    } else if (taste.artists.length === 1) {
      out.push({
        label: `${taste.artists[0].name} Vibe`,
        prompt: `Play standout tracks around ${taste.artists[0].name}'s vibe`,
      });
    }

    if (taste.playlists.length >= 1) {
      const pl = taste.playlists[0];
      out.push({
        label: pl.name.slice(0, 22),
        prompt: `Play songs matching my "${pl.name}" playlist vibe plus new gems`,
      });
    }

    const topSong = taste.liked[0] || taste.history[0];
    if (topSong) {
      out.push({
        label: `Like ${topSong.title.slice(0, 16)}`,
        prompt: `Great songs with the same vibe as ${topSong.title} by ${topSong.artist || 'my favorites'}`,
      });
    }

    out.push(timeSuggestion);
    out.push({ label: 'High Energy', prompt: 'Upbeat, high-energy bangers across languages that fit my taste' });
    out.push({ label: 'Deep Discovery', prompt: 'Surprise me with underrated gems I have never played before' });

    const deduped = [];
    const seen = new Set();
    for (const item of out) {
      const key = item.label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
      if (deduped.length >= 5) break;
    }
    return deduped;
  }

  function getRecentAutoplayContext(appState) {
    const cutoff = Date.now() - DAY_MS;
    const recent = readRecentHistory().filter((e) => Date.parse(e.playedAt) >= cutoff && (e.playedSeconds || 0) >= MIN_HISTORY_SECONDS);
    const historyArr = Array.isArray(appState?.playHistory)
      ? appState.playHistory
      : (Array.isArray(appState?.history) ? appState.history : []);
    return {
      windowHours: 24,
      recentHistory: recent,
      sessionHistory: historyArr.slice(0, 20).map((s) => ({
        id: s.id || s.saavn_id || '',
        title: s.title || s.name || '',
        artist: s.artist || s.primary_artists || '',
      })),
    };
  }

  async function getAuthHeadersAndUser() {
    const headers = { 'content-type': 'application/json' };
    let userId = null;
    try {
      const getter = window.dverse?.getSession;
      if (typeof getter === 'function') {
        const session = await Promise.race([
          getter(),
          new Promise((resolve) => setTimeout(() => resolve(null), AUTH_TIMEOUT_MS)),
        ]);
        if (session?.access_token) {
          headers.authorization = `Bearer ${session.access_token}`;
        }
        if (session?.user?.id) {
          userId = session.user.id;
        }
      }
    } catch (_) {}
    return { headers, userId };
  }

  // Synchronously unlock both WebAudio and <audio id="audio-el"> during the click gesture
  // so browsers never block audio.play() after the 1-2s async Groq fetch returns.
  function primeAudioForUserGesture() {
    try {
      if (typeof window.audioContext !== 'undefined' && window.audioContext && window.audioContext.state === 'suspended') {
        window.audioContext.resume().catch(() => {});
      }
    } catch (_) {}

    try {
      const audioEl = document.getElementById('audio-el');
      if (audioEl && audioEl.paused && !audioElementUnlocked && (!audioEl.src || audioEl.readyState === 0)) {
        const prevMuted = audioEl.muted;
        window.__dtunesCuePrimingAudio = true;
        audioEl.muted = true;
        audioEl.src = SILENT_WAV_DATA_URI;
        const cleanupPrime = () => {
          try {
            if (String(audioEl.src || '').startsWith('data:audio/wav')) {
              audioEl.pause();
              audioEl.removeAttribute('src');
            }
          } catch (_) {}
          audioEl.muted = prevMuted;
          setTimeout(() => { window.__dtunesCuePrimingAudio = false; }, 120);
        };
        const p = audioEl.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            audioElementUnlocked = true;
            cleanupPrime();
          }).catch(() => {
            cleanupPrime();
          });
        } else {
          audioElementUnlocked = true;
          cleanupPrime();
        }
      }
    } catch (_) {
      window.__dtunesCuePrimingAudio = false;
    }
  }

  function normalizeForPlayer(track) {
    if (!track) return null;
    return {
      ...track,
      id: track.id || track.saavn_id || '',
      saavn_id: track.saavn_id || track.id || '',
      title: track.title || track.name || 'Unknown',
      name: track.title || track.name || 'Unknown',
      artist: track.artist || track.primary_artists || 'Unknown Artist',
      primary_artists: track.artist || track.primary_artists || 'Unknown Artist',
      url: track.url || track.play_url || '',
      play_url: track.url || track.play_url || '',
      img: track.img || track.image_url || '',
      image_url: track.img || track.image_url || '',
      duration: Number(track.duration || track.duration_seconds || 0) || 0,
    };
  }

  function computeFallbackWakeSec(durationSec, pacingMode) {
    const dur = Number(durationSec) || 210;
    if (pacingMode === 'rapid') return Math.max(18, Math.min(dur - 22, 36));
    if (pacingMode === 'dj_cut') return Math.max(25, Math.min(dur - 28, 62));
    if (dur >= 90) return Math.max(45, Math.round(dur - 45));
    return Math.max(20, Math.round(dur * 0.55));
  }

  function computeSafeWakeSec(requestedWake, durationSec, pacingMode) {
    const dur = Number(durationSec) || 0;
    if (!Number.isFinite(Number(requestedWake))) {
      return computeFallbackWakeSec(dur, pacingMode);
    }
    const raw = Math.round(Number(requestedWake));
    if (pacingMode === 'rapid') {
      return Math.max(15, Math.min(Math.max(25, dur - 20), raw));
    }
    if (pacingMode === 'dj_cut') {
      return Math.max(20, Math.min(Math.max(35, dur - 24), raw));
    }
    if (dur >= 90) {
      const minWake = Math.max(40, Math.round(dur * 0.45));
      const maxWake = Math.max(minWake, Math.round(dur - 30));
      return Math.max(minWake, Math.min(maxWake, raw));
    }
    return Math.max(20, raw);
  }

  const cueState = {
    active: false,
    panelOpen: false,
    moodPrompt: '',
    pacingMode: 'dj_cut', // 'dj_cut' (default) | 'full' | 'rapid'
    tasteBalance: 55,
    statusText: 'Idle',
    countdownText: '',
    source: null,
    nextDecision: null,
    nextTrack: null,
    plannedExitSec: null,
    activeTrackId: null,
    wakeForTrackId: null,
    wokeForTrackId: null,
    wakeUpAtSec: null,
    pendingNextWakeUpAtSec: null,
    wakeInFlight: false,
    prevAutomixEnabled: null,
    sessionHistory: [],
    vetoedTracks: [],
    promptSuggestions: [],
    promptsLoadedAt: 0,
    promptsLoading: false,
    agentMemory: null,
    candidateOptions: [],
    finalizeInFlight: false,
    finalizedPairKey: null,
  };

  function saveAgentMemory(mem) {
    cueState.agentMemory = mem || null;
    try {
      if (mem) sessionStorage.setItem(AGENT_MEMORY_KEY, JSON.stringify(mem));
      else sessionStorage.removeItem(AGENT_MEMORY_KEY);
    } catch (_) {}
  }

  function getLoadedLyricsForTrack(track) {
    try {
      const lm = window.lyricsManager;
      if (!lm || !track) return null;
      const lines = lm.currentLyrics?.lines || lm.syncedLines || lm.lines || null;
      const curId = String(window.state?.currentTrack?.id || window.state?.currentTrack?.saavn_id || '');
      const targetId = String(track.id || track.saavn_id || '');
      if (Array.isArray(lines) && lines.length > 0 && curId && targetId && curId === targetId) {
        return { lines: lines.slice(0, 64) };
      }
    } catch (_) {}
    return null;
  }

  async function finalizeLockedTransition(currentTrack, nextTrack, options = {}) {
    if (!cueState.active || !currentTrack || !nextTrack) return null;
    const fromId = String(currentTrack.id || currentTrack.saavn_id || '').trim();
    const toId = String(nextTrack.id || nextTrack.saavn_id || '').trim();
    if (!fromId || !toId) return null;
    const pairKey = `${fromId}->${toId}:${cueState.pacingMode}`;
    if (cueState.finalizeInFlight || (!options.force && cueState.finalizedPairKey === pairKey)) {
      return null;
    }

    cueState.finalizeInFlight = true;
    try {
      const audioEl = document.getElementById('audio-el');
      const currentDuration = Math.round(
        (Number.isFinite(audioEl?.duration) && audioEl.duration > 30 ? audioEl.duration : 0) ||
        Number(currentTrack.duration) ||
        210
      );
      const { headers, userId } = await getAuthHeadersAndUser();
      const data = await postCueJson('/api/cue/finalize', {
        userId,
        moodPrompt: cueState.moodPrompt,
        pacingMode: cueState.pacingMode,
        userRequest: options.userRequest || undefined,
        currentTrack: {
          id: fromId,
          title: currentTrack.title || currentTrack.name || '',
          artist: currentTrack.artist || currentTrack.primary_artists || '',
          duration: currentDuration,
        },
        nextTrack: {
          id: toId,
          title: nextTrack.title || nextTrack.name || '',
          artist: nextTrack.artist || nextTrack.primary_artists || '',
          duration: Number(nextTrack.duration) || 210,
        },
        currentTime: Math.floor(audioEl?.currentTime || 0),
        currentLyrics: getLoadedLyricsForTrack(currentTrack),
        agentMemory: cueState.agentMemory,
      }, headers);

      // Guard against stale response if user stopped Cue or moved to another song/nextTrack
      if (!cueState.active || cueState.activeTrackId !== fromId) return null;
      if (!cueState.nextTrack || cueState.nextTrack.id !== toId) return null;

      if (data.agentMemory) saveAgentMemory(data.agentMemory);
      if (data.decision) {
        cueState.nextDecision = data.decision;
        cueState.plannedExitSec = Number.isFinite(Number(data.decision.exit_sec))
          ? Number(data.decision.exit_sec)
          : cueState.plannedExitSec;
        cueState.pendingNextWakeUpAtSec = computeSafeWakeSec(
          data.decision.next_wake_up_at_sec ?? data.decision.wake_up_at_sec,
          nextTrack.duration,
          cueState.pacingMode
        );
        if (data.decision.dj_line) {
          cueState.statusText = data.decision.dj_line;
        }
        cueState.finalizedPairKey = pairKey;
        queueTrackForAutomix(nextTrack, {
          fromTrackId: fromId,
          toTrackId: toId,
          exitSec: cueState.plannedExitSec,
          entrySec: Number(data.decision.entry_sec) || 0,
          overlapBars: data.decision.overlap_bars || 8,
          entryLabel: data.decision.entry_label || '',
        });
      }
      renderCueUI();
      return data;
    } catch (err) {
      console.warn('[Cue] finalizeLockedTransition fallback:', err);
      return null;
    } finally {
      cueState.finalizeInFlight = false;
    }
  }

  function setPacingMode(mode) {
    if (!['dj_cut', 'full', 'rapid'].includes(mode)) return;
    cueState.pacingMode = mode;
    renderCueUI();
  }

  function renderPromptChips() {
    const container = document.getElementById('cue-chips');
    if (!container) return;
    const list = cueState.promptSuggestions.length > 0
      ? cueState.promptSuggestions
      : buildInstantLocalPrompts(window.state);

    container.innerHTML = '';
    for (const item of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cue-chip';
      btn.textContent = item.label;
      btn.title = item.prompt;
      btn.setAttribute('data-cue-prompt', item.prompt);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        primeAudioForUserGesture();
        const input = document.getElementById('cue-prompt-input');
        if (input) input.value = item.prompt;
        if (cueState.active) {
          wakeNow(item.prompt);
        } else {
          const balance = Number(document.getElementById('cue-balance')?.value || 55);
          startSession(item.prompt, balance);
        }
      });
      container.appendChild(btn);
    }
  }

  async function refreshPrompts(force = false) {
    if (cueState.promptsLoading) return;
    if (!force && cueState.promptsLoadedAt && (Date.now() - cueState.promptsLoadedAt) < PROMPT_CACHE_TTL_MS) {
      renderPromptChips();
      return;
    }

    if (cueState.promptSuggestions.length === 0 || force) {
      cueState.promptSuggestions = buildInstantLocalPrompts(window.state);
      renderPromptChips();
    }

    cueState.promptsLoading = true;
    try {
      const { headers, userId } = await getAuthHeadersAndUser();
      const taste = await buildCueTastePayload(window.state);
      const hasTaste = Boolean(
        taste.artists.length || taste.playlists.length || taste.liked.length || taste.history.length
      );
      if (!hasTaste) {
        cueState.promptsLoadedAt = Date.now();
        return;
      }
      const data = await postCueJson('/api/cue/prompts', {
        userId,
        localHour: new Date().getHours(),
        taste,
        songStats: getCompactSongStatsForApi(window.state),
      }, headers);
      if (Array.isArray(data?.suggestions) && data.suggestions.length > 0) {
        cueState.promptSuggestions = data.suggestions;
        cueState.promptsLoadedAt = Date.now();
        renderPromptChips();
      }
    } catch (err) {
      console.warn('[Cue] prompt suggestions fallback:', err);
    } finally {
      cueState.promptsLoading = false;
    }
  }

  function togglePanel(force) {
    cueState.panelOpen = typeof force === 'boolean' ? force : !cueState.panelOpen;
    renderCueUI();
    if (cueState.panelOpen) {
      refreshPrompts(false);
      setTimeout(() => {
        const input = document.getElementById('cue-prompt-input');
        if (input && window.innerWidth >= 768) input.focus();
      }, 60);
    }
  }

  function syncAutomixButton() {
    const btn = document.getElementById('cue-automix-btn');
    if (!btn) return;
    const enabled = Boolean(window.automix && window.automix.enabled);
    btn.classList.toggle('is-active', enabled);
    btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    const lbl = btn.querySelector('.cue-automix-label');
    if (lbl) lbl.textContent = enabled ? 'Automix On' : 'Automix Off';
  }

  function renderSetlistStrip() {
    const el = document.getElementById('cue-setlist');
    if (!el) return;
    const recent = cueState.sessionHistory.slice(-4).reverse();
    if (!cueState.active || recent.length === 0) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML = '';
    for (let i = 0; i < recent.length; i++) {
      const trk = recent[i];
      const pill = document.createElement('span');
      pill.className = 'cue-setlist-pill' + (trk.id === cueState.activeTrackId ? ' is-current' : '');
      pill.textContent = trk.title || 'Track';
      pill.title = `${trk.title} — ${trk.artist}`;
      el.appendChild(pill);
    }
  }

  function renderCueUI() {
    const headerBtn = document.getElementById('btn-cue-header');
    const playerBtn = document.getElementById('btn-cue-player');
    const sheet = document.getElementById('cue-sheet');

    if (headerBtn) {
      headerBtn.classList.toggle('is-active', cueState.active);
      headerBtn.setAttribute('aria-pressed', cueState.active ? 'true' : 'false');
      const label = headerBtn.querySelector('.cue-header-label');
      if (label) label.textContent = cueState.active ? 'Cue • Live' : 'Cue';
    }

    if (playerBtn) {
      playerBtn.classList.toggle('is-active', cueState.active);
      playerBtn.classList.toggle('active-state', cueState.active);
      playerBtn.setAttribute('aria-pressed', cueState.active ? 'true' : 'false');
    }

    if (!sheet) return;
    sheet.classList.toggle('is-open', cueState.panelOpen);

    // Sync pacing mode pills
    sheet.querySelectorAll('.cue-pace-btn').forEach((btn) => {
      const m = btn.getAttribute('data-cue-pace');
      const active = m === cueState.pacingMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const badgeEl = document.getElementById('cue-engine-badge');
    if (badgeEl) {
      if (!cueState.active) {
        badgeEl.textContent = 'Live DJ';
        badgeEl.className = 'cue-badge';
      } else if (cueState.source === 'ai') {
        badgeEl.textContent = 'Live';
        badgeEl.className = 'cue-badge is-live';
      } else if (cueState.source === 'fallback') {
        badgeEl.textContent = 'Smart Mix';
        badgeEl.className = 'cue-badge is-fallback';
      } else {
        badgeEl.textContent = 'Cueing...';
        badgeEl.className = 'cue-badge';
      }
    }

    const statusEl = document.getElementById('cue-status-strip');
    if (statusEl) {
      if (!cueState.active) {
        statusEl.textContent = cueState.statusText && cueState.statusText !== 'Idle'
          ? cueState.statusText
          : 'Describe a vibe or tap a suggestion from your library. Cue plays tight DJ sets nonstop.';
      } else {
        statusEl.textContent = cueState.countdownText
          ? `${cueState.statusText} • ${cueState.countdownText}`
          : (cueState.statusText || 'Cue is live.');
      }
    }

    const nextCard = document.getElementById('cue-next-card');
    if (nextCard) {
      if (cueState.active && cueState.nextTrack) {
        nextCard.classList.remove('hidden');
        const img = document.getElementById('cue-next-img');
        const title = document.getElementById('cue-next-title');
        const meta = document.getElementById('cue-next-meta');
        if (img) img.src = cueState.nextTrack.img || '';
        if (title) title.textContent = cueState.nextTrack.title || '';
        const entryLabel = cueState.nextDecision?.entry_label || 'Hook';
        const entrySec = Number(cueState.nextDecision?.entry_sec) || 0;
        const entryText = entrySec > 0 ? `${entryLabel} (${formatMmSs(entrySec)})` : entryLabel;
        if (meta) meta.textContent = `${cueState.nextTrack.artist || ''} • ${entryText}`;
      } else {
        nextCard.classList.add('hidden');
      }
    }

    const goBtn = document.getElementById('cue-go-btn');
    if (goBtn) {
      goBtn.disabled = cueState.wakeInFlight;
      if (cueState.wakeInFlight) {
        goBtn.textContent = 'Cueing...';
      } else {
        goBtn.textContent = cueState.active ? 'Steer Cue' : 'Start Cue';
      }
    }

    const stopBtn = document.getElementById('cue-stop-btn');
    if (stopBtn) {
      stopBtn.classList.toggle('hidden', !cueState.active);
    }

    renderSetlistStrip();
    syncAutomixButton();
  }

  function queueTrackForAutomix(track, transitionHint = null) {
    if (!track || typeof window.state === 'undefined') return;
    if (!Array.isArray(window.state.userQueue)) window.state.userQueue = [];
    window.state.userQueue = window.state.userQueue.filter((t) => t && t.id !== track.id);
    window.state.userQueue.unshift(track);
    if (window.ui && typeof window.ui.renderQueue === 'function') {
      try { window.ui.renderQueue(); } catch (_) {}
    }
    if (window.automix) {
      if (transitionHint && typeof window.automix.setCueTransitionHint === 'function') {
        try { window.automix.setCueTransitionHint(transitionHint); } catch (_) {}
      }
      if (typeof window.automix.prepareForCurrentAndNext === 'function') {
        try { window.automix.prepareForCurrentAndNext(); } catch (_) {}
      }
    }
  }

  function armWakeForCurrentTrack(track, requestedWakeSec, plannedExitSec = null) {
    if (!track || !track.id) return;
    cueState.activeTrackId = track.id;
    cueState.wakeForTrackId = track.id;
    cueState.wokeForTrackId = null;
    cueState.wakeUpAtSec = computeSafeWakeSec(requestedWakeSec, track.duration, cueState.pacingMode);
    cueState.plannedExitSec = Number.isFinite(Number(plannedExitSec)) ? Number(plannedExitSec) : null;
    cueState.pendingNextWakeUpAtSec = null;
    cueState.countdownText = '';
  }

  async function postCueJson(endpoint, payload, headers) {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    let data = null;
    try {
      data = await resp.json();
    } catch (_) {
      data = null;
    }
    if (!resp.ok) {
      const errMsg = data?.error || data?.fallbackReason || `HTTP ${resp.status}`;
      const err = new Error(errMsg);
      err.status = resp.status;
      err.payload = data;
      throw err;
    }
    return data || {};
  }

  async function startSession(moodPrompt, tasteBalance) {
    if (cueState.wakeInFlight) return;
    primeAudioForUserGesture();
    cueState.wakeInFlight = true;
    cueState.moodPrompt = String(moodPrompt || '').trim();
    cueState.tasteBalance = Number.isFinite(tasteBalance) ? tasteBalance : cueState.tasteBalance;
    cueState.statusText = 'Reading your vibe and cueing Track 1...';
    cueState.countdownText = '';
    cueState.active = true;
    cueState.source = null;
    cueState.nextTrack = null;
    cueState.vetoedTracks = [];
    cueState.pendingNextWakeUpAtSec = null;

    // Auto-enable Automix when Cue starts (restored when Cue stops)
    if (window.automix && typeof window.automix.setEnabled === 'function') {
      if (cueState.prevAutomixEnabled === null) {
        cueState.prevAutomixEnabled = Boolean(window.automix.enabled);
      }
      if (!window.automix.enabled) {
        try { window.automix.setEnabled(true, { silent: true }); } catch (_) {}
      }
    }
    renderCueUI();

    try {
      const [{ headers, userId }, taste] = await Promise.all([
        getAuthHeadersAndUser(),
        buildCueTastePayload(window.state),
      ]);
      const current = window.state?.currentTrack || null;
      const data = await postCueJson('/api/cue/session', {
        userId,
        moodPrompt: cueState.moodPrompt,
        pacingMode: cueState.pacingMode,
        tasteBalance: cueState.tasteBalance,
        currentTrack: current ? {
          id: current.id || current.saavn_id || '',
          title: current.title || current.name || '',
          artist: current.artist || current.primary_artists || '',
          duration: Number(current.duration) || 0,
        } : undefined,
        taste,
        songStats: getCompactSongStatsForApi(window.state),
      }, headers);

      if (data.pacingMode) cueState.pacingMode = data.pacingMode;
      cueState.source = data.source || 'ai';
      cueState.nextDecision = data.decision || null;
      cueState.statusText = data.decision?.dj_line || 'Cue is live';
      cueState.candidateOptions = Array.isArray(data.candidateOptions) ? data.candidateOptions : [];
      cueState.finalizedPairKey = null;
      if (data.agentMemory) saveAgentMemory(data.agentMemory);

      const track = normalizeForPlayer(data.track);
      const lockedNext = normalizeForPlayer(data.lockedNextTrack);
      if (track && window.player && typeof window.player.playDirect === 'function') {
        cueState.sessionHistory = [track];
        // Replace any previously loaded Daily Mix / playlist queue so Cue owns the live set
        if (window.state) {
          window.state.queue = [track];
          window.state.userQueue = [];
          window.state.idx = 0;
        }
        armWakeForCurrentTrack(track, data.decision?.wake_up_at_sec, data.decision?.exit_sec);
        recordNewRecommendation(track);
        await window.player.playDirect(track);
        // Ensure playback started (retry once if browser briefly paused during source swap)
        const audioEl = document.getElementById('audio-el');
        if (audioEl && audioEl.paused && window.state && !window.state.playing) {
          try { await audioEl.play(); } catch (_) {}
        }
        if (window.state && !window.state.playing && audioEl && audioEl.paused) {
          cueState.statusText = `Cued ${track.title} — tap Play to start audio`;
        }
        if (lockedNext && lockedNext.id && lockedNext.id !== track.id) {
          cueState.nextTrack = lockedNext;
          cueState.wokeForTrackId = track.id;
          cueState.wakeUpAtSec = null;
          queueTrackForAutomix(lockedNext, {
            fromTrackId: track.id,
            toTrackId: lockedNext.id,
            exitSec: cueState.plannedExitSec,
            entrySec: 0,
            overlapBars: data.decision?.overlap_bars || 8,
            entryLabel: 'Cued Next',
          });
          // Load LRCLIB lyrics for BOTH Track 1 and Locked Track 2, then finalize exact exit/entry timestamps
          setTimeout(() => {
            if (cueState.active && cueState.activeTrackId === track.id && cueState.nextTrack?.id === lockedNext.id) {
              finalizeLockedTransition(track, lockedNext);
            }
          }, 900);
        }
        if (window.ui && typeof window.ui.showToast === 'function') {
          window.ui.showToast(`Cue Live: ${track.title}`, 'success');
        }
      } else {
        cueState.statusText = 'Could not find a playable track right now. Try another prompt.';
        cueState.active = false;
      }
    } catch (err) {
      console.warn('[Cue] startSession failed:', err);
      cueState.statusText = 'Could not reach Cue DJ right now. Tap Start Cue to retry.';
      cueState.active = false;
    } finally {
      cueState.wakeInFlight = false;
      renderCueUI();
    }
  }

  async function wakeNow(userRequest = '', options = {}) {
    if (!cueState.active || cueState.wakeInFlight) return;
    const trigger = options.trigger || (String(userRequest || '').trim() ? 'user_interrupt' : 'scheduled_wakeup');
    if (trigger === 'user_interrupt') primeAudioForUserGesture();
    cueState.wakeInFlight = true;
    const trimmedReq = String(userRequest || '').trim();
    const isInterrupt = Boolean(trimmedReq);
    cueState.statusText = isInterrupt ? 'Reading your request and adjusting the set...' : 'Cueing the next blend...';
    renderCueUI();

    const audioEl = document.getElementById('audio-el');
    const current = window.state?.currentTrack || {};
    const currentId = String(current.id || current.saavn_id || '').trim();
    const currentDuration = Math.round(
      (Number.isFinite(audioEl?.duration) && audioEl.duration > 30 ? audioEl.duration : 0) ||
      Number(current.duration) ||
      210
    );

    try {
      const [{ headers, userId }, taste] = await Promise.all([
        getAuthHeadersAndUser(),
        buildCueTastePayload(window.state),
      ]);
      const data = await postCueJson('/api/cue/wake', {
        userId,
        trigger,
        moodPrompt: cueState.moodPrompt,
        pacingMode: cueState.pacingMode,
        userRequest: trimmedReq || undefined,
        agentMemory: cueState.agentMemory,
        currentTrack: {
          id: currentId,
          title: current.title || current.name || '',
          artist: current.artist || current.primary_artists || '',
          duration: currentDuration,
        },
        currentTime: Math.floor(audioEl?.currentTime || 0),
        sessionHistory: cueState.sessionHistory.slice(-20).map((s) => ({
          id: s.id || s.saavn_id || '',
          title: s.title || s.name || '',
          artist: s.artist || s.primary_artists || '',
        })),
        vetoedTracks: cueState.vetoedTracks.slice(-15),
        taste,
        songStats: getCompactSongStatsForApi(window.state),
      }, headers);

      if (data.pacingMode) cueState.pacingMode = data.pacingMode;
      cueState.source = data.source || cueState.source;
      cueState.nextDecision = data.decision || null;
      cueState.statusText = data.decision?.dj_line || 'Next track cued';
      cueState.candidateOptions = Array.isArray(data.candidateOptions) ? data.candidateOptions : cueState.candidateOptions;
      if (data.agentMemory) saveAgentMemory(data.agentMemory);

      const action = data.decision?.action || (isInterrupt ? 'finish_phrase_transition' : 'schedule_transition');
      const nextTrack = normalizeForPlayer(data.nextTrack);

      if (nextTrack) {
        recordNewRecommendation(nextTrack);

        if (action === 'immediate_transition' && window.player && typeof window.player.playDirect === 'function') {
          cueState.nextTrack = null;
          cueState.sessionHistory.push(nextTrack);
          if (cueState.sessionHistory.length > 30) cueState.sessionHistory.shift();
          armWakeForCurrentTrack(
            nextTrack,
            data.decision?.next_wake_up_at_sec ?? data.decision?.wake_up_at_sec,
            data.decision?.next_exit_sec
          );
          if (window.automix && typeof window.automix.clearCueTransitionHint === 'function') {
            try { window.automix.clearCueTransitionHint(); } catch (_) {}
          }
          await window.player.playDirect(nextTrack);
          const entrySec = Number(data.decision?.entry_sec) || 0;
          if (entrySec > 5 && audioEl && Number.isFinite(nextTrack.duration) && entrySec < nextTrack.duration - 35) {
            const seekToHook = () => {
              try {
                if (window.state?.currentTrack?.id === nextTrack.id && audioEl.duration > entrySec + 20) {
                  audioEl.currentTime = entrySec;
                }
              } catch (_) {}
            };
            if (audioEl.readyState >= 1) seekToHook();
            else audioEl.addEventListener('loadedmetadata', seekToHook, { once: true });
          }
          if (window.ui && typeof window.ui.showToast === 'function') {
            window.ui.showToast(`Cue dropped into ${nextTrack.title}`, 'success');
          }
          // Immediately plan and lock the next song after an immediate drop
          setTimeout(() => {
            if (cueState.active && cueState.activeTrackId === nextTrack.id && !cueState.nextTrack) {
              wakeNow('', { trigger: 'transition_complete' });
            }
          }, 1200);
        } else {
          // schedule_transition, finish_phrase_transition, or update_next_only:
          // Lock nextTrack for Automix, then finalize exact exit/entry timestamps using BOTH songs' LRCLIB lyrics
          cueState.nextTrack = nextTrack;
          cueState.finalizedPairKey = null;
          cueState.wokeForTrackId = currentId || cueState.activeTrackId;
          cueState.wakeUpAtSec = null;
          cueState.plannedExitSec = Number.isFinite(Number(data.decision?.exit_sec))
            ? Number(data.decision.exit_sec)
            : null;
          cueState.pendingNextWakeUpAtSec = computeSafeWakeSec(
            data.decision?.next_wake_up_at_sec ?? data.decision?.wake_up_at_sec,
            nextTrack.duration,
            cueState.pacingMode
          );
          const transitionHint = currentId ? {
            fromTrackId: currentId,
            toTrackId: nextTrack.id,
            exitSec: cueState.plannedExitSec,
            entrySec: Number(data.decision?.entry_sec) || 0,
            overlapBars: data.decision?.overlap_bars || 8,
            entryLabel: data.decision?.entry_label || '',
          } : null;
          queueTrackForAutomix(nextTrack, transitionHint);
          if (action !== 'finish_phrase_transition' && current && currentId) {
            setTimeout(() => {
              if (cueState.active && cueState.activeTrackId === currentId && cueState.nextTrack?.id === nextTrack.id) {
                finalizeLockedTransition(current, nextTrack, { userRequest: trimmedReq });
              }
            }, 700);
          }
          if (isInterrupt && window.ui && typeof window.ui.showToast === 'function') {
            const msg = action === 'finish_phrase_transition'
              ? `Blending into ${nextTrack.title} after this phrase`
              : `Up next updated to ${nextTrack.title}`;
            window.ui.showToast(msg, 'info');
          }
        }
      }
    } catch (err) {
      console.warn('[Cue] wakeNow failed:', err);
      cueState.statusText = 'Cue paused — tap Steer Cue to retry.';
    } finally {
      cueState.wakeInFlight = false;
      renderCueUI();
    }
  }

  function vetoNextTrack() {
    if (!cueState.active || cueState.wakeInFlight || !cueState.nextTrack) return;
    const rejected = cueState.nextTrack;
    cueState.vetoedTracks.push({
      id: rejected.id,
      title: rejected.title,
      artist: rejected.artist,
    });
    if (cueState.vetoedTracks.length > 20) cueState.vetoedTracks.shift();
    cueState.nextTrack = null;
    renderCueUI();
    return wakeNow(`Swap the queued next track (skip ${rejected.title}) for a better match to this vibe — keep the current song playing`);
  }

  function submitPrompt() {
    const prompt = document.getElementById('cue-prompt-input')?.value || '';
    const balance = Number(document.getElementById('cue-balance')?.value || 55);
    if (cueState.active) {
      return wakeNow(prompt || 'Pick a great next song that matches this vibe');
    }
    return startSession(prompt, balance);
  }

  function stopSession() {
    cueState.active = false;
    cueState.activeTrackId = null;
    cueState.wakeForTrackId = null;
    cueState.wokeForTrackId = null;
    cueState.wakeUpAtSec = null;
    cueState.plannedExitSec = null;
    cueState.pendingNextWakeUpAtSec = null;
    cueState.nextTrack = null;
    cueState.nextDecision = null;
    cueState.source = null;
    cueState.countdownText = '';
    cueState.statusText = 'Idle';
    cueState.panelOpen = false;

    if (window.automix) {
      if (typeof window.automix.clearCueTransitionHint === 'function') {
        try { window.automix.clearCueTransitionHint(); } catch (_) {}
      }
      if (cueState.prevAutomixEnabled !== null && typeof window.automix.setEnabled === 'function') {
        try { window.automix.setEnabled(cueState.prevAutomixEnabled, { silent: true }); } catch (_) {}
      }
    }
    cueState.prevAutomixEnabled = null;
    cueState.finalizedPairKey = null;
    cueState.candidateOptions = [];
    saveAgentMemory(null);
    renderCueUI();
  }

  function syncTrackTransition(audioEl) {
    if (!cueState.active) return;
    const current = window.state?.currentTrack;
    const currentId = String(current?.id || current?.saavn_id || '').trim();
    if (!currentId || currentId === cueState.activeTrackId) return;

    const realDur = (Number.isFinite(audioEl?.duration) && audioEl.duration > 30)
      ? audioEl.duration
      : (Number(current?.duration) || 210);

    const matchedQueued = cueState.nextTrack && cueState.nextTrack.id === currentId;
    const nextWake = matchedQueued && Number.isFinite(cueState.pendingNextWakeUpAtSec)
      ? cueState.pendingNextWakeUpAtSec
      : computeFallbackWakeSec(realDur, cueState.pacingMode);

    if (!cueState.sessionHistory.some((s) => s.id === currentId)) {
      cueState.sessionHistory.push(normalizeForPlayer(current));
      if (cueState.sessionHistory.length > 30) cueState.sessionHistory.shift();
    }

    cueState.activeTrackId = currentId;
    cueState.wakeForTrackId = currentId;
    cueState.wokeForTrackId = null;
    cueState.wakeUpAtSec = computeSafeWakeSec(nextWake, realDur, cueState.pacingMode);
    cueState.plannedExitSec = null;
    cueState.pendingNextWakeUpAtSec = null;
    cueState.finalizedPairKey = null;
    cueState.countdownText = '';
    if (matchedQueued) {
      cueState.nextTrack = null;
      cueState.statusText = `Live: ${current.title || 'Next track'}`;
    }
    renderCueUI();

    // Automix transition completed — immediately call Cue to pick & lock the next song,
    // which then loads LRCLIB lyrics for both songs and finalizes the next transition loop.
    setTimeout(() => {
      if (cueState.active && cueState.activeTrackId === currentId && !cueState.nextTrack && !cueState.wakeInFlight) {
        wakeNow('', { trigger: 'transition_complete' });
      }
    }, 600);
  }

  function updateLiveCountdown(audioEl) {
    if (!cueState.active || !cueState.nextTrack || !audioEl) return;
    const bridgeTiming = window.automix?.getPreparedBridgeTiming?.();
    const targetSec = (bridgeTiming && bridgeTiming.trackAId === cueState.activeTrackId && Number.isFinite(bridgeTiming.aCutIn))
      ? bridgeTiming.aCutIn
      : cueState.plannedExitSec;
    if (!Number.isFinite(targetSec)) return;
    const secsLeft = Math.max(0, Math.round(targetSec - (audioEl.currentTime || 0)));
    const nextText = secsLeft <= 0 ? 'Mixing now...' : `Mixing in ${secsLeft}s`;
    if (nextText !== cueState.countdownText) {
      cueState.countdownText = nextText;
      const statusEl = document.getElementById('cue-status-strip');
      if (statusEl) {
        statusEl.textContent = `${cueState.statusText} • ${cueState.countdownText}`;
      }
    }
  }

  async function hydrateCloudSongStats() {
    try {
      const rows = await window.dverse?.dtunes?.listSongStats?.(300);
      if (!Array.isArray(rows) || rows.length === 0) return;
      const map = readStatsMap();
      for (const r of rows) {
        const id = String(r.song_id || '').trim();
        if (!id) continue;
        const local = map[id] || {};
        map[id] = {
          id,
          title: r.title || local.title || '',
          artist: r.artist || local.artist || '',
          album: r.album || local.album || '',
          inLibrary: Boolean(r.in_library || local.inLibrary),
          isLiked: Boolean(r.is_liked || local.isLiked),
          playCount: Math.max(Number(r.play_count) || 0, Number(local.playCount) || 0),
          totalPlaySeconds: Math.max(Number(r.total_play_seconds) || 0, Number(local.totalPlaySeconds) || 0),
          avgCompletionPct: Number(r.avg_completion_pct) || Number(local.avgCompletionPct) || 0,
          lastPlayedAt: r.last_played_at || local.lastPlayedAt || null,
          timesRecommendedNew: Math.max(Number(r.times_recommended_new) || 0, Number(local.timesRecommendedNew) || 0),
          timesPlayedFromRec: Math.max(Number(r.times_played_from_rec) || 0, Number(local.timesPlayedFromRec) || 0),
        };
      }
      writeStatsMap(map);
    } catch (_) {}
  }

  function bindCueUI() {
    const sheet = document.getElementById('cue-sheet');
    if (!sheet) return;

    const promptInput = document.getElementById('cue-prompt-input');
    if (promptInput) {
      promptInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitPrompt();
        }
      });
    }

    document.getElementById('cue-automix-btn')?.addEventListener('click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      if (window.automix && typeof window.automix.toggle === 'function') {
        window.automix.toggle();
      }
      syncAutomixButton();
    });

    document.getElementById('cue-stop-btn')?.addEventListener('click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      stopSession();
    });
    document.getElementById('cue-close-btn')?.addEventListener('click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      togglePanel(false);
    });

    document.addEventListener('click', (e) => {
      if (!cueState.panelOpen) return;
      const target = e.target;
      if (!target) return;
      if (target.isConnected === false) return;
      if (target.id === 'dverse-hx' || (target.getAttribute && target.getAttribute('for') === 'dverse-hx')) return;
      if (target.closest && target.closest('[data-haptic-offscreen], [data-haptic-cover]')) return;
      if (sheet.contains(target)) return;
      if (target.closest && (target.closest('#btn-cue-header') || target.closest('#btn-cue-player'))) return;
      togglePanel(false);
    });

    const audioEl = document.getElementById('audio-el');
    if (audioEl) {
      audioEl.addEventListener('loadedmetadata', () => {
        syncTrackTransition(audioEl);
        if (cueState.active && Number.isFinite(audioEl.duration) && audioEl.duration > 30 && Number.isFinite(cueState.wakeUpAtSec)) {
          cueState.wakeUpAtSec = computeSafeWakeSec(cueState.wakeUpAtSec, audioEl.duration, cueState.pacingMode);
        }
      });
      audioEl.addEventListener('timeupdate', () => {
        if (!cueState.active) return;
        syncTrackTransition(audioEl);
        updateLiveCountdown(audioEl);
        if (cueState.wakeInFlight) return;
        const currentId = String(window.state?.currentTrack?.id || window.state?.currentTrack?.saavn_id || '').trim();
        if (!currentId) return;
        if (cueState.wakeForTrackId !== currentId || cueState.wokeForTrackId === currentId) return;
        if (!Number.isFinite(cueState.wakeUpAtSec)) return;
        if (audioEl.currentTime >= cueState.wakeUpAtSec) {
          cueState.wokeForTrackId = currentId;
          cueState.wakeUpAtSec = null;
          wakeNow('');
        }
      });
    }

    renderPromptChips();
    renderCueUI();
  }

  window.addEventListener('dverse:ready', () => {
    hydrateCloudSongStats();
    cueState.promptsLoadedAt = 0;
    if (cueState.panelOpen) refreshPrompts(false);
  });
  setTimeout(() => { hydrateCloudSongStats(); }, 2500);

  window.__dtunesRecordUnifiedPlay = recordUnifiedPlay;
  window.__dtunesRecordNewRecommendation = recordNewRecommendation;
  window.__dtunesGetUnifiedSongDatapoints = getUnifiedSongDatapoints;
  window.__dtunesGetRecentAutoplayContext = getRecentAutoplayContext;
  window.cueDJ = {
    state: cueState,
    togglePanel,
    submitPrompt,
    startSession,
    wakeNow,
    vetoNextTrack,
    finalizeLockedTransition,
    setPacingMode,
    stopSession,
    refreshPrompts,
    syncAutomixButton,
    buildCueTastePayload,
    buildInstantLocalPrompts,
    getUnifiedSongDatapoints,
    getRecentAutoplayContext,
    recordUnifiedPlay,
    recordNewRecommendation,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindCueUI, { once: true });
  } else {
    bindCueUI();
  }
})();
