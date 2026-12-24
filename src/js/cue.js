/**
 * Cue — Autonomous Groq-Powered Live DJ & Unified Rec Tracker for D'Tunes (Automix Edition)
 *
 * - Integrates natively with D'Tunes Mezzotint header (#btn-cue-header) & player bar (#btn-cue-player)
 * - Hands off scheduled next tracks directly to Automix (state.userQueue + window.automix.prepareForCurrentAndNext)
 * - Tracks per-track wake schedules cleanly across Automix transitions and manual skips without re-firing loops
 * - Tracks unified song datapoints (>=7s history gate + recommendation discovery conversion) with Supabase cloud sync
 */
(function initDTunesCue() {
  if (typeof window === 'undefined' || window.__dtunesCueInitialized) return;
  window.__dtunesCueInitialized = true;

  const MIN_HISTORY_SECONDS = 7;
  const STATS_STORAGE_KEY = 'dtunes_unified_song_stats_v1';
  const RECENT_HISTORY_KEY = 'dtunes_recent_play_timestamps_v1';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const AUTH_TIMEOUT_MS = 1200;
  const MAX_PAYLOAD_SONG_STATS = 60;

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
    const likedIds = new Set((appState?.favorites || []).map((s) => String(s.id || s.saavn_id || '')));
    const playlistIds = new Set();
    (appState?.playlists || []).forEach((pl) => {
      (pl.songs || []).forEach((s) => playlistIds.add(String(s.id || s.saavn_id || '')));
    });

    for (const fav of (appState?.favorites || [])) {
      const id = String(fav.id || fav.saavn_id || '').trim();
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
      inLibrary: item.inLibrary || likedIds.has(item.id) || playlistIds.has(item.id),
    }));
  }

  function getCompactSongStatsForApi(appState) {
    return getUnifiedSongDatapoints(appState)
      .sort((a, b) => ((b.isLiked ? 4 : 0) + (b.playCount || 0)) - ((a.isLiked ? 4 : 0) + (a.playCount || 0)))
      .slice(0, MAX_PAYLOAD_SONG_STATS);
  }

  function getRecentAutoplayContext(appState) {
    const cutoff = Date.now() - DAY_MS;
    const recent = readRecentHistory().filter((e) => Date.parse(e.playedAt) >= cutoff && (e.playedSeconds || 0) >= MIN_HISTORY_SECONDS);
    return {
      windowHours: 24,
      recentHistory: recent,
      sessionHistory: (appState?.history || []).slice(0, 20).map((s) => ({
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

  function computeFallbackWakeSec(durationSec) {
    const dur = Number(durationSec) || 0;
    if (dur >= 90) return Math.max(45, Math.round(dur - 45));
    if (dur >= 45) return Math.max(20, Math.round(dur * 0.55));
    return 120;
  }

  function computeSafeWakeSec(requestedWake, durationSec) {
    const dur = Number(durationSec) || 0;
    if (!Number.isFinite(Number(requestedWake))) {
      return computeFallbackWakeSec(dur);
    }
    const raw = Math.round(Number(requestedWake));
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
    tasteBalance: 55,
    statusText: 'Idle',
    source: null,
    nextDecision: null,
    nextTrack: null,
    activeTrackId: null,
    wakeForTrackId: null,
    wokeForTrackId: null,
    wakeUpAtSec: null,
    pendingNextWakeUpAtSec: null,
    wakeInFlight: false,
    sessionHistory: [],
  };

  function togglePanel(force) {
    cueState.panelOpen = typeof force === 'boolean' ? force : !cueState.panelOpen;
    renderCueUI();
    if (cueState.panelOpen) {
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

    const badgeEl = document.getElementById('cue-engine-badge');
    if (badgeEl) {
      if (!cueState.active) {
        badgeEl.textContent = 'Live DJ';
        badgeEl.className = 'cue-badge';
      } else if (cueState.source === 'ai') {
        badgeEl.textContent = 'Groq Live';
        badgeEl.className = 'cue-badge is-live';
      } else if (cueState.source === 'fallback') {
        badgeEl.textContent = 'Smart Mix';
        badgeEl.className = 'cue-badge is-fallback';
      } else {
        badgeEl.textContent = 'Tuning...';
        badgeEl.className = 'cue-badge';
      }
    }

    const statusEl = document.getElementById('cue-status-strip');
    if (statusEl) {
      if (!cueState.active) {
        statusEl.textContent = cueState.statusText && cueState.statusText !== 'Idle'
          ? cueState.statusText
          : 'Set a mood or vibe. Cue picks Track 1 and queues beat-matched blends through Automix.';
      } else {
        statusEl.textContent = cueState.statusText || 'Cue is live.';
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
        const entry = cueState.nextDecision?.entry_label || 'Automix';
        if (meta) meta.textContent = `${cueState.nextTrack.artist || ''} • ${entry}`;
      } else {
        nextCard.classList.add('hidden');
      }
    }

    const goBtn = document.getElementById('cue-go-btn');
    if (goBtn) {
      goBtn.disabled = cueState.wakeInFlight;
      if (cueState.wakeInFlight) {
        goBtn.textContent = 'Tuning...';
      } else {
        goBtn.textContent = cueState.active ? 'Steer Cue' : 'Start Cue';
      }
    }

    const stopBtn = document.getElementById('cue-stop-btn');
    if (stopBtn) {
      stopBtn.classList.toggle('hidden', !cueState.active);
    }

    syncAutomixButton();
  }

  function queueTrackForAutomix(track) {
    if (!track || typeof window.state === 'undefined') return;
    if (!Array.isArray(window.state.userQueue)) window.state.userQueue = [];
    // Avoid duplicating the same track at the front of userQueue
    window.state.userQueue = window.state.userQueue.filter((t) => t && t.id !== track.id);
    window.state.userQueue.unshift(track);
    if (window.ui && typeof window.ui.renderQueue === 'function') {
      try { window.ui.renderQueue(); } catch (_) {}
    }
    if (window.automix && typeof window.automix.prepareForCurrentAndNext === 'function') {
      try { window.automix.prepareForCurrentAndNext(); } catch (_) {}
    }
  }

  function armWakeForCurrentTrack(track, requestedWakeSec) {
    if (!track || !track.id) return;
    cueState.activeTrackId = track.id;
    cueState.wakeForTrackId = track.id;
    cueState.wokeForTrackId = null;
    cueState.wakeUpAtSec = computeSafeWakeSec(requestedWakeSec, track.duration);
    cueState.pendingNextWakeUpAtSec = null;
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
    cueState.wakeInFlight = true;
    cueState.moodPrompt = String(moodPrompt || '').trim();
    cueState.tasteBalance = Number.isFinite(tasteBalance) ? tasteBalance : cueState.tasteBalance;
    cueState.statusText = 'Tuning your opening track...';
    cueState.active = true;
    cueState.source = null;
    cueState.nextTrack = null;
    cueState.pendingNextWakeUpAtSec = null;
    renderCueUI();

    try {
      const { headers, userId } = await getAuthHeadersAndUser();
      const current = window.state?.currentTrack || null;
      const data = await postCueJson('/api/cue/session', {
        userId,
        moodPrompt: cueState.moodPrompt,
        tasteBalance: cueState.tasteBalance,
        currentTrack: current ? {
          id: current.id || current.saavn_id || '',
          title: current.title || current.name || '',
          artist: current.artist || current.primary_artists || '',
          duration: Number(current.duration) || 0,
        } : undefined,
        songStats: getCompactSongStatsForApi(window.state),
      }, headers);

      cueState.source = data.source || 'ai';
      cueState.nextDecision = data.decision || null;
      cueState.statusText = data.decision?.dj_line || 'Cue is live';

      const track = normalizeForPlayer(data.track);
      if (track && window.player && typeof window.player.playDirect === 'function') {
        cueState.sessionHistory = [track];
        armWakeForCurrentTrack(track, data.decision?.wake_up_at_sec);
        recordNewRecommendation(track);
        await window.player.playDirect(track);
        if (window.ui && typeof window.ui.showToast === 'function') {
          window.ui.showToast(`Cue Live: ${track.title}`, 'success');
        }
      } else {
        cueState.statusText = 'Could not find a playable track right now. Try another mood.';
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

  async function wakeNow(userRequest = '') {
    if (!cueState.active || cueState.wakeInFlight) return;
    cueState.wakeInFlight = true;
    const isInterrupt = Boolean(String(userRequest || '').trim());
    cueState.statusText = isInterrupt ? 'Steering the set...' : 'Picking the next blend...';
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
      const { headers, userId } = await getAuthHeadersAndUser();
      const data = await postCueJson('/api/cue/wake', {
        userId,
        moodPrompt: cueState.moodPrompt,
        userRequest: String(userRequest || '').trim() || undefined,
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
        songStats: getCompactSongStatsForApi(window.state),
      }, headers);

      cueState.source = data.source || cueState.source;
      cueState.nextDecision = data.decision || null;
      cueState.statusText = data.decision?.dj_line || 'Next track queued';

      const nextTrack = normalizeForPlayer(data.nextTrack);
      if (nextTrack) {
        recordNewRecommendation(nextTrack);
        cueState.sessionHistory.push(nextTrack);
        if (cueState.sessionHistory.length > 30) cueState.sessionHistory.shift();

        if (isInterrupt && window.player && typeof window.player.playDirect === 'function') {
          cueState.nextTrack = null;
          armWakeForCurrentTrack(nextTrack, data.decision?.wake_up_at_sec);
          await window.player.playDirect(nextTrack);
          if (window.ui && typeof window.ui.showToast === 'function') {
            window.ui.showToast(`Cue steered to ${nextTrack.title}`, 'success');
          }
        } else {
          // Keep current track marked as woken; hold Track N+1's wake time until it actually starts playing
          cueState.nextTrack = nextTrack;
          cueState.wokeForTrackId = currentId || cueState.activeTrackId;
          cueState.wakeUpAtSec = null;
          cueState.pendingNextWakeUpAtSec = computeSafeWakeSec(
            data.decision?.wake_up_at_sec,
            nextTrack.duration
          );
          queueTrackForAutomix(nextTrack);
        }
      }
    } catch (err) {
      console.warn('[Cue] wakeNow failed:', err);
      cueState.statusText = 'Cue paused — tap Steer Cue to retry.';
      // Allow retry if user steers or on next track
    } finally {
      cueState.wakeInFlight = false;
      renderCueUI();
    }
  }

  function stopSession() {
    cueState.active = false;
    cueState.activeTrackId = null;
    cueState.wakeForTrackId = null;
    cueState.wokeForTrackId = null;
    cueState.wakeUpAtSec = null;
    cueState.pendingNextWakeUpAtSec = null;
    cueState.nextTrack = null;
    cueState.nextDecision = null;
    cueState.source = null;
    cueState.statusText = 'Idle';
    cueState.panelOpen = false;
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
      : computeFallbackWakeSec(realDur);

    cueState.activeTrackId = currentId;
    cueState.wakeForTrackId = currentId;
    cueState.wokeForTrackId = null;
    cueState.wakeUpAtSec = computeSafeWakeSec(nextWake, realDur);
    cueState.pendingNextWakeUpAtSec = null;
    if (matchedQueued) {
      cueState.nextTrack = null;
      cueState.statusText = `Playing ${current.title || 'next track'} — Cue is listening for the next blend`;
    }
    renderCueUI();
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

    sheet.querySelectorAll('.cue-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const prompt = chip.getAttribute('data-cue-prompt') || '';
        const input = document.getElementById('cue-prompt-input');
        if (input) input.value = prompt;
        if (cueState.active) {
          wakeNow(prompt);
        } else {
          const balance = Number(document.getElementById('cue-balance')?.value || 55);
          startSession(prompt, balance);
        }
      });
    });

    const promptInput = document.getElementById('cue-prompt-input');
    if (promptInput) {
      promptInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          document.getElementById('cue-go-btn')?.click();
        }
      });
    }

    document.getElementById('cue-go-btn')?.addEventListener('click', () => {
      const prompt = document.getElementById('cue-prompt-input')?.value || '';
      const balance = Number(document.getElementById('cue-balance')?.value || 55);
      if (cueState.active) {
        wakeNow(prompt || 'Pick a great next song that matches this energy');
      } else {
        startSession(prompt, balance);
      }
    });

    document.getElementById('cue-automix-btn')?.addEventListener('click', () => {
      if (window.automix && typeof window.automix.toggle === 'function') {
        window.automix.toggle();
      }
      syncAutomixButton();
    });

    document.getElementById('cue-stop-btn')?.addEventListener('click', stopSession);
    document.getElementById('cue-close-btn')?.addEventListener('click', () => togglePanel(false));

    // Close sheet when clicking outside
    document.addEventListener('click', (e) => {
      if (!cueState.panelOpen) return;
      const target = e.target;
      if (!target) return;
      if (sheet.contains(target)) return;
      if (target.closest && (target.closest('#btn-cue-header') || target.closest('#btn-cue-player'))) return;
      togglePanel(false);
    });

    // Track transitions & scheduled Cue wakeups without infinite re-firing
    const audioEl = document.getElementById('audio-el');
    if (audioEl) {
      audioEl.addEventListener('loadedmetadata', () => {
        syncTrackTransition(audioEl);
        if (cueState.active && Number.isFinite(audioEl.duration) && audioEl.duration > 30 && Number.isFinite(cueState.wakeUpAtSec)) {
          cueState.wakeUpAtSec = computeSafeWakeSec(cueState.wakeUpAtSec, audioEl.duration);
        }
      });
      audioEl.addEventListener('timeupdate', () => {
        if (!cueState.active) return;
        syncTrackTransition(audioEl);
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

    renderCueUI();
  }

  window.addEventListener('dverse:ready', () => { hydrateCloudSongStats(); });
  setTimeout(() => { hydrateCloudSongStats(); }, 2500);

  window.__dtunesRecordUnifiedPlay = recordUnifiedPlay;
  window.__dtunesRecordNewRecommendation = recordNewRecommendation;
  window.__dtunesGetUnifiedSongDatapoints = getUnifiedSongDatapoints;
  window.__dtunesGetRecentAutoplayContext = getRecentAutoplayContext;
  window.cueDJ = {
    state: cueState,
    togglePanel,
    startSession,
    wakeNow,
    stopSession,
    syncAutomixButton,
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
