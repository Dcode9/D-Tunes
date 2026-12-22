/*
 * Cue — Autonomous Groq-Powered Live DJ & Unified Rec Tracker for D'Tunes
 *
 * Features:
 * - Unified per-song datapoint store (library, liked, playCount, avgCompletionPct,
 *   timesRecommendedNew, timesPlayedFromRec) persisted locally and ready for cloud sync.
 * - Proactive Autoplay pre-fetch when <= 3 songs remain in the queue, with Mezzotint
 *   skeleton loading rows rendered inside #queue-list while fetching.
 * - Cue DJ session controller: starts Track 1 from 0:00, schedules wake_up_at_sec,
 *   supports anytime user interrupts ("make it faster", "drop into a famous chorus"),
 *   and renders a compact Mezzotint Glass Pulse Pill + Tap-to-Steer bar.
 */
(function () {
  'use strict';

  const STATS_STORAGE_KEY = 'dtunes_unified_song_stats_v1';
  const MIN_HISTORY_SECONDS = 7;
  const PREFETCH_REMAINING_THRESHOLD = 3;
  const DAY_MS = 24 * 60 * 60 * 1000;

  // --- Unified Song Datapoint Store ---
  function readStatsMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(STATS_STORAGE_KEY) || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch (_) {
      return {};
    }
  }

  function writeStatsMap(map) {
    try {
      localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function getTrackId(track) {
    return String(track?.saavn_id || track?.id || '').trim();
  }

  function upsertTrackStat(track, updater) {
    const id = getTrackId(track);
    if (!id) return null;
    const map = readStatsMap();
    const prev = map[id] || {
      id,
      title: String(track.title || track.name || ''),
      artist: String(track.artist || track.primary_artists || ''),
      album: String(track.album || ''),
      inLibrary: false,
      isLiked: false,
      playCount: 0,
      avgCompletionPct: 0,
      totalPlaySeconds: 0,
      lastPlayedAt: null,
      timesRecommendedNew: 0,
      timesPlayedFromRec: 0,
    };
    const next = {
      ...prev,
      title: String(track.title || track.name || prev.title || ''),
      artist: String(track.artist || track.primary_artists || prev.artist || ''),
      album: String(track.album || prev.album || ''),
    };
    updater(next);
    map[id] = next;
    writeStatsMap(map);
    try { window.dverse?.dtunes?.upsertSongStat?.(next); } catch (_) {}
    return next;
  }

  function recordUnifiedPlay(track, playedSeconds = MIN_HISTORY_SECONDS, durationSeconds = 0) {
    if (!track || playedSeconds < MIN_HISTORY_SECONDS) return null;
    const dur = Math.max(0, Number(durationSeconds || track.duration || 0));
    const pct = dur > 0 ? Math.min(100, Math.round((playedSeconds / dur) * 10000) / 100) : 0;
    return upsertTrackStat(track, (row) => {
      const prevCount = Number(row.playCount) || 0;
      const prevAvg = Number(row.avgCompletionPct) || 0;
      row.playCount = prevCount + 1;
      row.totalPlaySeconds = (Number(row.totalPlaySeconds) || 0) + Math.round(playedSeconds);
      row.avgCompletionPct = prevCount === 0
        ? pct
        : Math.round((((prevAvg * prevCount) + pct) / (prevCount + 1)) * 100) / 100;
      row.lastPlayedAt = new Date().toISOString();
      if (row.timesRecommendedNew > 0) {
        row.timesPlayedFromRec = (Number(row.timesPlayedFromRec) || 0) + 1;
      }
    });
  }

  function recordNewRecommendation(track) {
    return upsertTrackStat(track, (row) => {
      row.timesRecommendedNew = (Number(row.timesRecommendedNew) || 0) + 1;
    });
  }

  function getUnifiedSongDatapoints(appState) {
    const map = readStatsMap();
    const s = appState || window.state || {};
    const likedIds = new Set((s.likedSongs || []).map(getTrackId).filter(Boolean));
    const libraryIds = new Set();
    for (const pl of (s.playlists || [])) {
      for (const song of (pl?.songs || [])) {
        const sid = getTrackId(song);
        if (sid) libraryIds.add(sid);
      }
    }
    for (const id of likedIds) libraryIds.add(id);

    for (const id of libraryIds) {
      if (!map[id]) {
        map[id] = { id, inLibrary: true, isLiked: likedIds.has(id), playCount: 0, avgCompletionPct: 0, timesRecommendedNew: 0, timesPlayedFromRec: 0 };
      } else {
        map[id].inLibrary = true;
        map[id].isLiked = likedIds.has(id);
      }
    }
    return Object.values(map);
  }

  function getRecentAutoplayContext(appState) {
    const s = appState || window.state || {};
    const cutoff = Date.now() - DAY_MS;
    const recentHistory = (s.playHistory || []).filter((t) => {
      const ts = t?.playedAt || t?.played_at;
      const ms = ts ? Date.parse(ts) : NaN;
      return Number.isFinite(ms) && ms >= cutoff;
    });
    return {
      recentHistory,
      sessionHistory: (s.queue || []).slice(0, Math.max(0, (s.idx || 0) + 1)),
      activePlaylist: s.activePlaylistName || s.currentPlaylistName || null,
    };
  }

  // --- Proactive Autoplay at <= 3 Remaining + Skeletal Loading Rows ---
  let prefetchInFlight = false;

  function setQueueSkeletonVisible(visible) {
    const listEl = document.getElementById('queue-list') || document.querySelector('.queue-list');
    if (!listEl) return;
    const existing = listEl.querySelectorAll('.dtunes-autoplay-skeleton');
    if (!visible) {
      existing.forEach((el) => el.remove());
      return;
    }
    if (existing.length > 0) return;

    injectCueStyles();
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 3; i++) {
      const row = document.createElement('div');
      row.className = 'dtunes-autoplay-skeleton';
      row.innerHTML = '<div class="dtunes-skel-art"></div><div class="dtunes-skel-lines"><div class="dtunes-skel-line w-lg"></div><div class="dtunes-skel-line w-sm"></div></div>';
      frag.appendChild(row);
    }
    listEl.appendChild(frag);
  }

  async function checkAutoplayPrefetch() {
    if (prefetchInFlight) return;
    const s = window.state;
    if (!s || !Array.isArray(s.queue) || s.queue.length === 0) return;
    if (cueState.active) return; // Cue manages its own transitions when active
    if (s.repeat === 1 || s.repeat === 2) return;

    const currentIdx = Math.max(0, Number(s.idx) || 0);
    const remaining = (s.queue.length - 1) - currentIdx + ((s.userQueue || []).length);
    if (remaining > PREFETCH_REMAINING_THRESHOLD) return;

    prefetchInFlight = true;
    setQueueSkeletonVisible(true);
    try {
      if (window.player && typeof window.player.triggerQueueAutoplay === 'function') {
        await window.player.triggerQueueAutoplay(8);
      } else if (window.homeView && typeof window.homeView.autoplayNextIntelligentTracks === 'function') {
        await window.homeView.autoplayNextIntelligentTracks();
      }
    } finally {
      setQueueSkeletonVisible(false);
      prefetchInFlight = false;
    }
  }

  // --- Cue DJ Controller & Mezzotint Glass UI ---
  const cueState = {
    active: false,
    moodPrompt: '',
    tasteBalance: 55,
    statusText: 'Idle',
    nextTrack: null,
    nextDecision: null,
    wakeUpAtSec: null,
    wakeInFlight: false,
    sessionHistory: [],
    panelOpen: false,
  };

  // --- Windowed 3-Stem AutoMix Audio Bridge ---
  let stemWorker = null;
  let stemReqSeq = 0;
  const stemPending = new Map();
  const decodedCache = new Map();

  function getStemWorker() {
    if (stemWorker) return stemWorker;
    if (typeof Worker === 'undefined') return null;
    try {
      stemWorker = new Worker('/src/js/cue-stem-worker.js');
      stemWorker.onmessage = (ev) => {
        const { id, ok, outL, outR, error } = ev.data || {};
        const entry = stemPending.get(id);
        if (!entry) return;
        stemPending.delete(id);
        if (ok) entry.resolve({ outL, outR });
        else entry.reject(new Error(error || 'Stem worker error'));
      };
      stemWorker.onerror = (err) => {
        for (const entry of stemPending.values()) entry.reject(err);
        stemPending.clear();
      };
      return stemWorker;
    } catch (_) {
      return null;
    }
  }

  function getAudioCtx() {
    if (window.audioContext && typeof window.audioContext.decodeAudioData === 'function') {
      return window.audioContext;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!window.__dtunesCueAudioCtx) window.__dtunesCueAudioCtx = new Ctx();
    return window.__dtunesCueAudioCtx;
  }

  async function fetchAndDecode(track) {
    const url = track?.url || track?.play_url;
    const key = getTrackId(track) || url;
    if (!url || !key) return null;
    if (decodedCache.has(key)) return decodedCache.get(key);
    const ctx = getAudioCtx();
    if (!ctx) return null;
    try {
      const resp = await fetch(url, { mode: 'cors' });
      if (!resp.ok) return null;
      const ab = await resp.arrayBuffer();
      const decoded = await ctx.decodeAudioData(ab);
      if (decodedCache.size >= 4) {
        const oldest = decodedCache.keys().next().value;
        if (oldest) decodedCache.delete(oldest);
      }
      decodedCache.set(key, decoded);
      return decoded;
    } catch (_) {
      return null;
    }
  }

  function extractStereoSlice(audioBuf, startSec, durationSec) {
    const sr = audioBuf.sampleRate;
    const startSample = Math.max(0, Math.min(audioBuf.length - 1, Math.floor(startSec * sr)));
    const sliceLen = Math.max(2048, Math.min(audioBuf.length - startSample, Math.floor(durationSec * sr)));
    const ch0 = audioBuf.getChannelData(0);
    const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
    const outL = new Float32Array(sliceLen);
    const outR = new Float32Array(sliceLen);
    outL.set(ch0.subarray(startSample, startSample + sliceLen));
    outR.set(ch1.subarray(startSample, startSample + sliceLen));
    return { outL, outR, sampleRate: sr };
  }

  async function stageStemBridge(currentTrack, nextTrack, decision) {
    if (!currentTrack || !nextTrack || !decision) return null;
    const worker = getStemWorker();
    const ctx = getAudioCtx();
    if (!worker || !ctx) return null;

    const overlapSec = Math.max(6, Math.min(20, (Number(decision.overlap_bars) || 8) * 1.8));
    const [bufA, bufB] = await Promise.all([fetchAndDecode(currentTrack), fetchAndDecode(nextTrack)]);
    if (!bufA || !bufB) return null;

    const exitSec = Math.max(5, Math.min(bufA.duration - overlapSec, Number(decision.exit_sec) || (bufA.duration - overlapSec - 4)));
    const entrySec = Math.max(0, Math.min(Math.max(0, bufB.duration - overlapSec - 2), Number(decision.entry_sec) || 0));
    const sliceA = extractStereoSlice(bufA, exitSec, overlapSec);
    const sliceB = extractStereoSlice(bufB, entrySec, overlapSec);
    const commonLen = Math.min(sliceA.outL.length, sliceB.outL.length);
    if (commonLen < 2048) return null;

    const aL = sliceA.outL.slice(0, commonLen);
    const aR = sliceA.outR.slice(0, commonLen);
    const bL = sliceB.outL.slice(0, commonLen);
    const bR = sliceB.outR.slice(0, commonLen);

    const reqId = ++stemReqSeq;
    const rendered = await new Promise((resolve, reject) => {
      stemPending.set(reqId, { resolve, reject });
      worker.postMessage(
        { id: reqId, sampleRate: sliceA.sampleRate, sliceAL: aL, sliceAR: aR, sliceBL: bL, sliceBR: bR, mixStyle: decision.mix_style || 'beat_first' },
        [aL.buffer, aR.buffer, bL.buffer, bR.buffer]
      );
    });

    const bridgeBuf = ctx.createBuffer(2, rendered.outL.length, sliceA.sampleRate);
    bridgeBuf.copyToChannel(rendered.outL, 0);
    bridgeBuf.copyToChannel(rendered.outR, 1);

    return {
      buffer: bridgeBuf,
      exitSec,
      entrySec,
      overlapSec: rendered.outL.length / sliceA.sampleRate,
      nextTrack,
      mixStyle: decision.mix_style || 'beat_first',
      handoffDone: false,
    };
  }

  function executeBridgeHandoff(bridge, audioEl) {
    if (!bridge || bridge.handoffDone) return;
    bridge.handoffDone = true;
    const ctx = getAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    // Silence Deck A cleanly and play pre-rendered 3-stem bridge
    const prevVol = audioEl ? audioEl.volume : 1;
    if (audioEl) {
      audioEl.volume = 0;
      audioEl.pause();
    }

    const src = ctx.createBufferSource();
    src.buffer = bridge.buffer;
    src.connect(ctx.destination);
    cueState.statusText = `Mixing (${bridge.mixStyle.replace(/_/g, ' ')})...`;
    renderCueUI();

    src.onended = () => {
      if (audioEl) audioEl.volume = prevVol;
      if (bridge.nextTrack && window.player && typeof window.player.playDirect === 'function') {
        window.player.playDirect({
          ...bridge.nextTrack,
          name: bridge.nextTrack.title,
          artist: bridge.nextTrack.artist,
        });
        const resumeAt = Math.max(0, bridge.entrySec + bridge.overlapSec);
        if (audioEl && resumeAt > 0.25) {
          const seekOnce = () => {
            try { audioEl.currentTime = resumeAt; } catch (_) {}
          };
          audioEl.addEventListener('loadedmetadata', seekOnce, { once: true });
          setTimeout(seekOnce, 250);
        }
      }
      cueState.stagedBridge = null;
      cueState.statusText = 'Live';
      renderCueUI();
    };
    src.start(0);
  }


  // --- Intermix v1 (Finalized Parallel Harmonic Wash + Active-Body a/b Cutter + Liquid Player Bar Animation) ---
  const INTERMIX_STORAGE_KEY = 'dtunes_intermix_enabled_v1';
  const intermixState = {
    enabled: (() => {
      try { return localStorage.getItem(INTERMIX_STORAGE_KEY) === '1'; } catch (_) { return false; }
    })(),
    stagingPairKey: null,
    stagedBridge: null,
    activeLabel: '',
    animRafId: null,
  };

  // Abbey-Road Damped Stereo Shimmer Reverb Impulse (from finalized v1 Parallel Harmonic Wash)
  function buildShimmerImpulseV1(ctx, seconds = 2.8) {
    const sr = ctx.sampleRate;
    const len = Math.floor(seconds * sr);
    const buf = ctx.createBuffer(2, len, sr);
    const tapsL = [0.037, 0.067, 0.109, 0.163, 0.229, 0.311, 0.409, 0.523, 0.677, 0.853];
    const tapsR = [0.043, 0.073, 0.127, 0.179, 0.251, 0.337, 0.439, 0.557, 0.709, 0.887];
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      const taps = ch === 0 ? tapsL : tapsR;
      taps.forEach((sec, idx) => {
        const pos = Math.floor(sec * sr);
        if (pos < len) data[pos] += 0.55 * Math.pow(0.84, idx);
      });
      let seed = ch === 0 ? 1337 : 7331;
      let lp = 0;
      const alpha = 0.24;
      for (let i = 0; i < len; i++) {
        seed = (seed * 16807) % 2147483647;
        const white = (seed / 1073741823.5) - 1.0;
        lp += alpha * (white - lp);
        data[i] += lp * Math.pow(1 - i / len, 2.3) * 0.26;
      }
    }
    return buf;
  }

  function makeLimiterCurveV1() {
    const n = 2048;
    const curve = new Float32Array(n);
    const ceiling = Math.pow(10, -1.0 / 20);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = ceiling * Math.tanh(x / ceiling);
    }
    return curve;
  }

  /**
   * Separates active musical body ('a') from mild/empty fade-out or intro tail ('b').
   * Returns { startOfA, endOfA, bodyRms } in seconds so 'b' never plays during Intermix.
   */
  function detectActiveMusicalBounds(audioBuf) {
    const sr = audioBuf.sampleRate;
    const ch0 = audioBuf.getChannelData(0);
    const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
    const winSamples = Math.max(512, Math.floor(sr * 0.1)); // 100ms RMS frames
    const totalFrames = Math.floor(ch0.length / winSamples);
    if (totalFrames < 10) {
      return { startOfA: 0, endOfA: audioBuf.duration, bodyRms: 0.1 };
    }

    const rms = new Float32Array(totalFrames);
    for (let f = 0; f < totalFrames; f++) {
      const start = f * winSamples;
      const end = Math.min(ch0.length, start + winSamples);
      let sum = 0;
      for (let i = start; i < end; i++) {
        const s = 0.5 * (ch0[i] + ch1[i]);
        sum += s * s;
      }
      rms[f] = Math.sqrt(sum / Math.max(1, end - start));
    }

    // Measure core body loudness across 20%..75% of the track (60th percentile)
    const bodyStart = Math.floor(totalFrames * 0.2);
    const bodyEnd = Math.max(bodyStart + 1, Math.floor(totalFrames * 0.75));
    const bodySlice = Array.from(rms.subarray(bodyStart, bodyEnd)).sort((a, b) => a - b);
    const bodyRms = Math.max(0.02, bodySlice[Math.floor(bodySlice.length * 0.6)] || 0.08);

    const endThresh = Math.max(0.018, bodyRms * 0.26);   // Mild fade-out / empty tail ('b') cutoff
    const startThresh = Math.max(0.015, bodyRms * 0.20); // Mild intro cutoff
    const sustainFrames = 6; // 0.6s sustained active music

    // Find endOfA scanning backwards (skipping mild outro 'b' completely)
    let endFrame = totalFrames - 1;
    let streak = 0;
    for (let f = totalFrames - 1; f >= Math.floor(totalFrames * 0.55); f--) {
      if (rms[f] >= endThresh) {
        streak++;
        if (streak >= sustainFrames) {
          endFrame = Math.min(totalFrames - 1, f + sustainFrames);
          break;
        }
      } else {
        streak = 0;
      }
    }

    // Find startOfA scanning forwards (skipping empty/mild intro)
    let startFrame = 0;
    streak = 0;
    const maxIntroFrame = Math.min(totalFrames - 1, Math.floor(22 / 0.1));
    for (let f = 0; f <= maxIntroFrame; f++) {
      if (rms[f] >= startThresh) {
        streak++;
        if (streak >= 4) {
          startFrame = Math.max(0, f - 3);
          break;
        }
      } else {
        streak = 0;
      }
    }

    return {
      startOfA: (startFrame * winSamples) / sr,
      endOfA: Math.min(audioBuf.duration, (endFrame * winSamples) / sr),
      bodyRms,
    };
  }

  /**
   * Renders the finalized v1 Parallel Harmonic Wash dual-lane bridge using OfflineAudioContext.
   * Ends Track A cleanly at endOfA (dropping mild fade-out 'b') and enters Track B at startOfB.
   */
  async function renderIntermixV1Bridge(bufA, bufB, nextTrack, opts = {}) {
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OfflineCtx || !bufA || !bufB) return null;

    const boundsA = detectActiveMusicalBounds(bufA);
    const boundsB = detectActiveMusicalBounds(bufB);

    const overlapDur = Math.max(6.5, Math.min(11.5, Number(opts.overlapSec) || 8.5));
    const exitSec = Math.max(6, boundsA.endOfA - overlapDur);
    const entrySec = Math.max(0, Math.min(Math.max(0, bufB.duration - overlapDur - 3), boundsB.startOfA));

    const sr = bufA.sampleRate || 44100;
    const offCtx = new OfflineCtx(2, Math.ceil(overlapDur * sr), sr);
    const shimmerIR = buildShimmerImpulseV1(offCtx, 2.8);

    const masterGain = offCtx.createGain();
    masterGain.gain.value = 0.94;
    const shaper = offCtx.createWaveShaper();
    shaper.curve = makeLimiterCurveV1();
    masterGain.connect(shaper);
    shaper.connect(offCtx.destination);

    const tSwap = overlapDur * 0.50;
    const tEnd = overlapDur;
    const shimmerWet = 0.58;

    // --- Track A: Beat/Sub Lane (LPF 210 Hz) ---
    const srcABeat = offCtx.createBufferSource();
    srcABeat.buffer = bufA;
    const filtASub = offCtx.createBiquadFilter();
    filtASub.type = 'lowpass';
    filtASub.frequency.value = 210;
    const gainABeat = offCtx.createGain();
    gainABeat.gain.setValueAtTime(1.0, 0);
    gainABeat.gain.linearRampToValueAtTime(0.82, tSwap - 0.14);
    gainABeat.gain.linearRampToValueAtTime(0.0, tSwap + 0.12);
    srcABeat.connect(filtASub);
    filtASub.connect(gainABeat);
    gainABeat.connect(masterGain);
    srcABeat.start(0, exitSec, overlapDur + 0.15);

    // --- Track A: Harmonic Lead Lane (HPF 210 Hz -> Vocal Pocket -> Shimmer Wash) ---
    const srcALead = offCtx.createBufferSource();
    srcALead.buffer = bufA;
    const filtALead = offCtx.createBiquadFilter();
    filtALead.type = 'highpass';
    filtALead.frequency.value = 210;

    const filtAPocket = offCtx.createBiquadFilter();
    filtAPocket.type = 'lowpass';
    filtAPocket.frequency.setValueAtTime(18000, 0);
    filtAPocket.frequency.exponentialRampToValueAtTime(3800, tSwap);
    filtAPocket.frequency.exponentialRampToValueAtTime(1400, tEnd);

    const gainADry = offCtx.createGain();
    gainADry.gain.setValueAtTime(1.0, 0);
    gainADry.gain.linearRampToValueAtTime(0.62, tSwap);
    gainADry.gain.linearRampToValueAtTime(0.0, tEnd);

    const convA = offCtx.createConvolver();
    convA.buffer = shimmerIR;
    const gainAWet = offCtx.createGain();
    gainAWet.gain.setValueAtTime(0.0, 0);
    gainAWet.gain.linearRampToValueAtTime(shimmerWet * 0.85, tSwap);
    gainAWet.gain.linearRampToValueAtTime(shimmerWet * 0.25, tEnd);

    srcALead.connect(filtALead);
    filtALead.connect(filtAPocket);
    filtAPocket.connect(gainADry);
    gainADry.connect(masterGain);
    filtAPocket.connect(convA);
    convA.connect(gainAWet);
    gainAWet.connect(masterGain);
    srcALead.start(0, exitSec, overlapDur + 0.2);

    // --- Track B: Beat/Sub Lane (LPF 210 Hz, crisp bass swap at midpoint) ---
    const srcBBeat = offCtx.createBufferSource();
    srcBBeat.buffer = bufB;
    const filtBSub = offCtx.createBiquadFilter();
    filtBSub.type = 'lowpass';
    filtBSub.frequency.value = 210;
    const gainBBeat = offCtx.createGain();
    gainBBeat.gain.setValueAtTime(0.0, 0);
    gainBBeat.gain.linearRampToValueAtTime(0.22, tSwap - 0.12);
    gainBBeat.gain.linearRampToValueAtTime(1.0, tSwap + 0.10);
    srcBBeat.connect(filtBSub);
    filtBSub.connect(gainBBeat);
    gainBBeat.connect(masterGain);
    srcBBeat.start(0, entrySec, overlapDur + 0.2);

    // --- Track B: Harmonic Lead Lane (HPF 210 Hz, blooms out of A's shimmer halo) ---
    const srcBLead = offCtx.createBufferSource();
    srcBLead.buffer = bufB;
    const filtBLead = offCtx.createBiquadFilter();
    filtBLead.type = 'highpass';
    filtBLead.frequency.value = 210;
    const gainBLead = offCtx.createGain();
    gainBLead.gain.setValueAtTime(0.0, 0);
    gainBLead.gain.linearRampToValueAtTime(0.45, tSwap);
    gainBLead.gain.linearRampToValueAtTime(1.0, tEnd);
    srcBLead.connect(filtBLead);
    filtBLead.connect(gainBLead);
    gainBLead.connect(masterGain);
    srcBLead.start(0, entrySec, overlapDur + 0.2);

    const rendered = await offCtx.startRendering();
    return {
      buffer: rendered,
      exitSec,
      entrySec,
      overlapSec: rendered.duration,
      trimmedTailSec: Math.max(0, bufA.duration - boundsA.endOfA),
      trimmedIntroSec: boundsB.startOfA,
      nextTrack,
      mixStyle: 'v1_harmonic_wash',
      handoffDone: false,
    };
  }

  function updateIntermixButtons() {
    const btns = document.querySelectorAll('.dtunes-intermix-toggle');
    btns.forEach((btn) => {
      btn.classList.toggle('is-active', intermixState.enabled);
      btn.setAttribute('aria-pressed', intermixState.enabled ? 'true' : 'false');
      const label = btn.querySelector('.intermix-label');
      if (label) {
        label.textContent = intermixState.activeLabel
          ? `Intermix • ${intermixState.activeLabel}`
          : (intermixState.enabled ? 'Intermix On' : 'Intermix');
      }
    });
  }

  function setIntermixEnabled(nextVal) {
    intermixState.enabled = Boolean(nextVal);
    try { localStorage.setItem(INTERMIX_STORAGE_KEY, intermixState.enabled ? '1' : '0'); } catch (_) {}
    if (!intermixState.enabled) {
      intermixState.stagedBridge = null;
      intermixState.stagingPairKey = null;
      intermixState.activeLabel = '';
      stopIntermixPlayerAnimation();
    } else if (window.state?.currentTrack && typeof window.player !== 'undefined') {
      const s = window.state;
      const nextTrack = (s.userQueue && s.userQueue[0]) || (s.queue && s.queue[(s.idx || 0) + 1]) || null;
      if (nextTrack) prepareIntermixNextTrack(s.currentTrack, nextTrack);
    }
    updateIntermixButtons();
    if (window.ui?.showToast) {
      window.ui.showToast(intermixState.enabled ? 'Intermix v1 AutoMix enabled' : 'Intermix turned off');
    }
  }

  async function prepareIntermixNextTrack(trackA, trackB) {
    if (!intermixState.enabled || cueState.active) return null;
    if (!trackA || !trackB) return null;
    const idA = getTrackId(trackA);
    const idB = getTrackId(trackB);
    if (!idA || !idB || idA === idB) return null;
    const pairKey = `${idA}::${idB}`;
    if (intermixState.stagingPairKey === pairKey) return intermixState.stagedBridge;
    intermixState.stagingPairKey = pairKey;
    intermixState.stagedBridge = null;
    intermixState.activeLabel = 'Analyzing...';
    updateIntermixButtons();

    try {
      const [bufA, bufB] = await Promise.all([fetchAndDecode(trackA), fetchAndDecode(trackB)]);
      if (!bufA || !bufB || intermixState.stagingPairKey !== pairKey) {
        intermixState.activeLabel = '';
        updateIntermixButtons();
        return null;
      }
      const bridge = await renderIntermixV1Bridge(bufA, bufB, trackB);
      if (bridge && intermixState.stagingPairKey === pairKey) {
        intermixState.stagedBridge = bridge;
        intermixState.activeLabel = 'Ready';
        updateIntermixButtons();
        return bridge;
      }
    } catch (_) {}
    intermixState.activeLabel = '';
    updateIntermixButtons();
    return null;
  }

  // --- Liquid Prism Mezzotint Player Bar Animation ---
  function startIntermixPlayerAnimation(bridge, ctx, startedAtCtxTime) {
    stopIntermixPlayerAnimation();
    const island = document.getElementById('info-island');
    if (!island) return;
    island.classList.add('intermix-live');

    let overlay = document.getElementById('intermix-stage-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'intermix-stage-overlay';
      overlay.innerHTML = `
        <div class="intermix-prism-sweep"></div>
        <div class="intermix-ribbon-pill">
          <div class="intermix-eq-bars">
            <span></span><span></span><span></span><span></span><span></span>
          </div>
          <span class="intermix-ribbon-text"></span>
        </div>
      `;
      island.appendChild(overlay);
    }

    const nextTitle = bridge.nextTrack?.title || bridge.nextTrack?.name || 'Next Track';
    const textEl = overlay.querySelector('.intermix-ribbon-text');
    if (textEl) textEl.textContent = `Intermix → ${nextTitle}`;

    // Dual-artwork cross-morph halo inside #album-art-wrapper
    const artWrap = document.getElementById('album-art-wrapper');
    let nextArtImg = document.getElementById('intermix-next-art');
    const nextArtUrl = bridge.nextTrack?.img || bridge.nextTrack?.image_url || '';
    if (artWrap && nextArtUrl) {
      if (!nextArtImg) {
        nextArtImg = document.createElement('img');
        nextArtImg.id = 'intermix-next-art';
        nextArtImg.alt = '';
        artWrap.appendChild(nextArtImg);
      }
      nextArtImg.src = nextArtUrl;
    }

    const dur = Math.max(0.5, bridge.overlapSec || 8.5);
    const tick = () => {
      const elapsed = Math.max(0, ctx.currentTime - startedAtCtxTime);
      const p = Math.max(0, Math.min(1, elapsed / dur));
      island.style.setProperty('--intermix-p', p.toFixed(4));
      if (p < 1 && island.classList.contains('intermix-live')) {
        intermixState.animRafId = requestAnimationFrame(tick);
      }
    };
    intermixState.animRafId = requestAnimationFrame(tick);
  }

  function stopIntermixPlayerAnimation() {
    if (intermixState.animRafId) {
      cancelAnimationFrame(intermixState.animRafId);
      intermixState.animRafId = null;
    }
    const island = document.getElementById('info-island');
    if (island) {
      island.classList.remove('intermix-live');
      island.style.removeProperty('--intermix-p');
    }
    const nextArtImg = document.getElementById('intermix-next-art');
    if (nextArtImg) nextArtImg.remove();
  }

  function advanceQueueToIntermixTrack(nextTrack, resumeAtSec, audioEl) {
    const s = window.state;
    if (s) {
      if (Array.isArray(s.userQueue) && s.userQueue.length > 0 && getTrackId(s.userQueue[0]) === getTrackId(nextTrack)) {
        s.userQueue.shift();
      } else if (Array.isArray(s.queue)) {
        const nextIdx = s.queue.findIndex((t, idx) => idx > (s.idx || 0) && getTrackId(t) === getTrackId(nextTrack));
        if (nextIdx >= 0) s.idx = nextIdx;
      }
    }
    if (window.player && typeof window.player.playDirect === 'function') {
      window.player.playDirect({ ...nextTrack, name: nextTrack.title || nextTrack.name, artist: nextTrack.artist || nextTrack.primary_artists });
      if (audioEl && resumeAtSec > 0.25) {
        const seekOnce = () => { try { audioEl.currentTime = resumeAtSec; } catch (_) {} };
        audioEl.addEventListener('loadedmetadata', seekOnce, { once: true });
        setTimeout(seekOnce, 220);
      }
    }
  }

  function executeIntermixHandoff(bridge, audioEl) {
    if (!bridge || bridge.handoffDone) return;
    bridge.handoffDone = true;
    const ctx = getAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const prevVol = audioEl ? audioEl.volume : 1;
    if (audioEl) {
      audioEl.volume = 0;
      audioEl.pause();
    }

    const src = ctx.createBufferSource();
    src.buffer = bridge.buffer;
    src.connect(ctx.destination);
    intermixState.activeLabel = 'Mixing...';
    updateIntermixButtons();

    const startCtxTime = ctx.currentTime;
    startIntermixPlayerAnimation(bridge, ctx, startCtxTime);

    src.onended = () => {
      if (audioEl) audioEl.volume = prevVol;
      const resumeAt = Math.max(0, bridge.entrySec + bridge.overlapSec);
      intermixState.stagedBridge = null;
      intermixState.stagingPairKey = null;
      intermixState.activeLabel = '';
      updateIntermixButtons();
      stopIntermixPlayerAnimation();
      advanceQueueToIntermixTrack(bridge.nextTrack, resumeAt, audioEl);
    };
    src.start(0);
  }

  function injectCueStyles() {
    if (document.getElementById('dtunes-cue-styles')) return;
    const style = document.createElement('style');
    style.id = 'dtunes-cue-styles';
    style.textContent = `
      .dtunes-autoplay-skeleton {
        display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 12px;
        margin: 4px 0; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.06);
      }
      .dtunes-skel-art {
        width: 40px; height: 40px; border-radius: 8px; flex-shrink: 0;
        background: linear-gradient(90deg, rgba(255,255,255,0.06) 25%, rgba(255,255,255,0.14) 50%, rgba(255,255,255,0.06) 75%);
        background-size: 200% 100%; animation: dtunesSkelShimmer 1.3s ease-in-out infinite;
      }
      .dtunes-skel-lines { flex: 1; display: flex; flex-direction: column; gap: 7px; }
      .dtunes-skel-line {
        height: 10px; border-radius: 999px;
        background: linear-gradient(90deg, rgba(255,255,255,0.06) 25%, rgba(255,255,255,0.14) 50%, rgba(255,255,255,0.06) 75%);
        background-size: 200% 100%; animation: dtunesSkelShimmer 1.3s ease-in-out infinite;
      }
      .dtunes-skel-line.w-lg { width: 68%; }
      .dtunes-skel-line.w-sm { width: 42%; height: 8px; }
      @keyframes dtunesSkelShimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }

      #cue-pill {
        position: fixed; right: 16px; bottom: 96px; z-index: 9000;
        display: inline-flex; align-items: center; gap: 8px;
        padding: 9px 14px; border-radius: 999px; cursor: pointer;
        color: #f8fafc; font-size: 12px; font-weight: 600; letter-spacing: 0.01em;
        background: rgba(14, 14, 16, 0.78); backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
        border: 1px solid rgba(255,255,255,0.16); box-shadow: 0 12px 32px rgba(0,0,0,0.45);
        transition: transform 0.16s ease, border-color 0.2s ease;
      }
      #cue-pill:hover { transform: translateY(-1px); border-color: rgba(255,255,255,0.32); }
      #cue-pill .cue-dot {
        width: 7px; height: 7px; border-radius: 999px; background: #94a3b8;
      }
      #cue-pill.is-live .cue-dot {
        background: #ffffff; box-shadow: 0 0 10px rgba(255,255,255,0.8);
      }
      #cue-sheet {
        position: fixed; right: 16px; bottom: 146px; z-index: 9001;
        width: min(360px, calc(100vw - 32px)); padding: 16px; border-radius: 20px;
        color: #f8fafc; background: rgba(12, 12, 14, 0.88);
        backdrop-filter: blur(22px); -webkit-backdrop-filter: blur(22px);
        border: 1px solid rgba(255,255,255,0.14); box-shadow: 0 24px 60px rgba(0,0,0,0.65);
        display: none; flex-direction: column; gap: 12px;
      }
      #cue-sheet.is-open { display: flex; }
      #cue-sheet input[type="text"] {
        width: 100%; padding: 10px 12px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.16);
        background: rgba(255,255,255,0.06); color: #fff; font-size: 13px; outline: none;
      }
      #cue-sheet input[type="text"]:focus { border-color: rgba(255,255,255,0.45); }
      .cue-chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .cue-chip {
        padding: 5px 10px; border-radius: 999px; font-size: 11px; font-weight: 500;
        color: #e2e8f0; background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.12);
        cursor: pointer;
      }
      .cue-chip:hover { background: rgba(255,255,255,0.15); }
      .cue-primary-btn {
        padding: 9px 14px; border-radius: 999px; border: none; cursor: pointer;
        background: #ffffff; color: #09090b; font-size: 12px; font-weight: 700;
      }
      .cue-secondary-btn {
        padding: 9px 12px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.18);
        background: transparent; color: #e2e8f0; font-size: 12px; font-weight: 600; cursor: pointer;
      }
      .cue-meta-strip {
        padding: 9px 11px; border-radius: 12px; background: rgba(255,255,255,0.05);
        border: 1px solid rgba(255,255,255,0.08); font-size: 11.5px; color: #cbd5e1; line-height: 1.4;
      }

      .dtunes-intermix-toggle.is-active {
        background: #ffffff !important; color: #09090b !important; border-color: #ffffff !important;
        box-shadow: 0 6px 20px rgba(255,255,255,0.22);
      }
      #info-island {
        position: relative; overflow: hidden;
      }
      #info-island.intermix-live {
        border-color: rgba(255, 255, 255, 0.34) !important;
        box-shadow:
          0 0 0 1px rgba(255, 255, 255, 0.18),
          0 16px 46px rgba(0, 0, 0, 0.65),
          0 0 36px -6px rgba(167, 139, 250, 0.45),
          0 0 28px -8px rgba(34, 211, 238, 0.42) !important;
        transform: scale(1.012);
      }
      #intermix-stage-overlay {
        position: absolute; inset: 0; pointer-events: none; z-index: 30;
        opacity: 0; transition: opacity 0.45s cubic-bezier(0.22, 1, 0.36, 1);
        border-radius: inherit; overflow: hidden;
      }
      #info-island.intermix-live #intermix-stage-overlay {
        opacity: 1;
      }
      .intermix-prism-sweep {
        position: absolute; inset: -40%;
        background: linear-gradient(
          112deg,
          transparent 24%,
          rgba(34, 211, 238, 0.22) 42%,
          rgba(255, 255, 255, 0.30) 50%,
          rgba(167, 139, 250, 0.24) 58%,
          transparent 76%
        );
        mix-blend-mode: screen;
        transform: translateX(calc((var(--intermix-p, 0) * 140%) - 70%));
        filter: blur(10px);
        will-change: transform;
      }
      .intermix-ribbon-pill {
        position: absolute; right: 14px; top: 50%; transform: translateY(-50%);
        display: inline-flex; align-items: center; gap: 7px;
        padding: 4px 10px; border-radius: 999px;
        background: rgba(10, 10, 14, 0.78); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
        border: 1px solid rgba(255, 255, 255, 0.22);
        color: #f8fafc; font-size: 10.5px; font-weight: 700; letter-spacing: 0.02em;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
        max-width: 55%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .intermix-eq-bars {
        display: inline-flex; align-items: flex-end; gap: 2px; height: 11px; flex-shrink: 0;
      }
      .intermix-eq-bars span {
        width: 2px; border-radius: 999px; background: #ffffff;
        animation: intermixWave 0.72s ease-in-out infinite alternate;
      }
      .intermix-eq-bars span:nth-child(2) { animation-delay: 0.14s; }
      .intermix-eq-bars span:nth-child(3) { animation-delay: 0.28s; }
      .intermix-eq-bars span:nth-child(4) { animation-delay: 0.42s; }
      .intermix-eq-bars span:nth-child(5) { animation-delay: 0.56s; }
      @keyframes intermixWave {
        0% { height: 3px; opacity: 0.55; }
        100% { height: 11px; opacity: 1; }
      }
      #intermix-next-art {
        position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
        border-radius: inherit; pointer-events: none; z-index: 12;
        opacity: var(--intermix-p, 0);
        transform: scale(calc(1.22 - (var(--intermix-p, 0) * 0.22))) rotate(calc((1 - var(--intermix-p, 0)) * -10deg));
        filter: blur(calc((1 - var(--intermix-p, 0)) * 8px));
        will-change: transform, opacity, filter;
      }
            .queue-intermix-btn {
        display: inline-flex; align-items: center; gap: 6px;
        padding: 5px 10px; border-radius: 999px; font-size: 11px; font-weight: 600;
        color: #cbd5e1; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14);
        cursor: pointer; transition: all 0.16s ease;
      }
    `;
    document.head.appendChild(style);
  }

  function renderCueUI() {
    const pill = document.getElementById('cue-pill');
    const sheet = document.getElementById('cue-sheet');
    if (!pill || !sheet) return;
    pill.classList.toggle('is-live', cueState.active);
    const label = pill.querySelector('.cue-label');
    if (label) {
      label.textContent = cueState.active ? `Cue • ${cueState.statusText}` : 'Cue';
    }
    sheet.classList.toggle('is-open', cueState.panelOpen);

    const statusEl = sheet.querySelector('#cue-status-strip');
    if (statusEl) {
      if (!cueState.active) {
        statusEl.textContent = 'Describe a mood. Cue starts from 0:00 and wakes up on cue or anytime you steer it.';
      } else if (cueState.nextTrack) {
        const entry = cueState.nextDecision?.entry_label || 'Key Hook';
        const style = (cueState.nextDecision?.mix_style || 'beat_first').replace(/_/g, ' ');
        statusEl.textContent = `Next: ${cueState.nextTrack.title} • ${entry} (${style})`;
      } else {
        statusEl.textContent = cueState.statusText;
      }
    }
  }

  async function startSession(moodPrompt, tasteBalance) {
    cueState.moodPrompt = String(moodPrompt || '').trim();
    cueState.tasteBalance = Number.isFinite(tasteBalance) ? tasteBalance : cueState.tasteBalance;
    cueState.statusText = 'Tuning...';
    cueState.active = true;
    renderCueUI();

    try {
      const resp = await fetch('/api/cue/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          moodPrompt: cueState.moodPrompt,
          tasteBalance: cueState.tasteBalance,
          songStats: getUnifiedSongDatapoints(window.state),
        }),
      });
      const data = await resp.json();
      cueState.nextDecision = data.decision || null;
      cueState.wakeUpAtSec = data.decision?.wake_up_at_sec ?? null;
      cueState.statusText = data.decision?.dj_line || 'Live';
      if (data.track && window.player && typeof window.player.playDirect === 'function') {
        cueState.sessionHistory = [data.track];
        window.player.playDirect({
          ...data.track,
          name: data.track.title,
          artist: data.track.artist,
        });
      }
    } catch (_) {
      cueState.statusText = 'Offline';
    }
    renderCueUI();
  }

  async function wakeNow(userRequest = '') {
    if (!cueState.active || cueState.wakeInFlight) return;
    cueState.wakeInFlight = true;
    cueState.statusText = userRequest ? 'Steering...' : 'Planning next...';
    renderCueUI();

    const audioEl = document.getElementById('audio-el');
    const current = window.state?.currentTrack || {};
    try {
      const resp = await fetch('/api/cue/wake', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          moodPrompt: cueState.moodPrompt,
          userRequest: String(userRequest || '').trim() || undefined,
          currentTrack: current,
          currentTime: Math.floor(audioEl?.currentTime || 0),
          sessionHistory: cueState.sessionHistory,
          songStats: getUnifiedSongDatapoints(window.state),
        }),
      });
      const data = await resp.json();
      cueState.nextDecision = data.decision || null;
      cueState.nextTrack = data.nextTrack || null;
      cueState.wakeUpAtSec = data.decision?.wake_up_at_sec ?? null;
      cueState.statusText = data.decision?.dj_line || 'Cue locked';
      if (data.nextTrack) {
        recordNewRecommendation(data.nextTrack);
        cueState.sessionHistory.push(data.nextTrack);
        cueState.stagedBridge = null;
        stageStemBridge(current, data.nextTrack, data.decision).then((bridge) => {
          if (bridge) {
            cueState.stagedBridge = bridge;
            cueState.statusText = `3-Stem ready (${bridge.mixStyle.replace(/_/g, ' ')})`;
            renderCueUI();
          }
        }).catch(() => {});
      }
    } catch (_) {
      cueState.statusText = 'Cue paused';
    } finally {
      cueState.wakeInFlight = false;
      renderCueUI();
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
  window.addEventListener('dverse:ready', () => { hydrateCloudSongStats(); });
  setTimeout(() => { hydrateCloudSongStats(); }, 2500);

  function mountCueUI() {
    if (document.getElementById('cue-pill')) return;
    injectCueStyles();

    const pill = document.createElement('button');
    pill.id = 'cue-pill';
    pill.type = 'button';
    pill.innerHTML = '<span class="cue-dot"></span><span class="cue-label">Cue</span>';
    pill.addEventListener('click', () => {
      cueState.panelOpen = !cueState.panelOpen;
      renderCueUI();
    });

    const sheet = document.createElement('div');
    sheet.id = 'cue-sheet';
    sheet.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong style="font-size:14px;letter-spacing:-0.01em;">Cue</strong>
        <span style="font-size:10px;opacity:0.6;text-transform:uppercase;letter-spacing:0.08em;">Groq Live DJ</span>
      </div>
      <div id="cue-status-strip" class="cue-meta-strip">Describe a mood. Cue starts from 0:00 and wakes up on cue or anytime you steer it.</div>
      <input id="cue-prompt-input" type="text" placeholder="Late-night drive, blend my favorites with hooks..." />
      <div class="cue-chips">
        <button class="cue-chip" type="button" data-cue-prompt="Late night chill drive">Late Night</button>
        <button class="cue-chip" type="button" data-cue-prompt="High energy famous hooks">Famous Hooks</button>
        <button class="cue-chip" type="button" data-cue-prompt="Make it faster right now">Faster</button>
        <button class="cue-chip" type="button" data-cue-prompt="Softer acoustic blend">Softer</button>
      </div>
      <div style="display:flex;align-items:center;gap:8px;font-size:11px;color:#94a3b8;">
        <span>Prompt</span>
        <input id="cue-balance" type="range" min="0" max="100" value="55" style="flex:1;" />
        <span>Taste</span>
      </div>
      <div style="display:flex;gap:8px;">
        <button id="cue-go-btn" class="cue-primary-btn" type="button" style="flex:1;">Start / Steer Cue</button>
        <button id="cue-intermix-btn" class="cue-secondary-btn dtunes-intermix-toggle" type="button"><span class="intermix-label">Intermix</span></button>
        <button id="cue-stop-btn" class="cue-secondary-btn" type="button">Stop</button>
      </div>
    `;

    sheet.querySelectorAll('.cue-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const prompt = chip.getAttribute('data-cue-prompt') || '';
        const input = sheet.querySelector('#cue-prompt-input');
        if (input) input.value = prompt;
        if (cueState.active) wakeNow(prompt);
      });
    });

    sheet.querySelector('#cue-go-btn').addEventListener('click', () => {
      const prompt = sheet.querySelector('#cue-prompt-input')?.value || '';
      const balance = Number(sheet.querySelector('#cue-balance')?.value || 55);
      if (cueState.active) {
        wakeNow(prompt || 'Transition to the next great song');
      } else {
        startSession(prompt, balance);
      }
    });

    sheet.querySelector('#cue-intermix-btn').addEventListener('click', () => setIntermixEnabled(!intermixState.enabled));
    sheet.querySelector('#cue-stop-btn').addEventListener('click', () => {
      cueState.active = false;
      cueState.wakeUpAtSec = null;
      cueState.nextTrack = null;
      cueState.statusText = 'Idle';
      cueState.panelOpen = false;
      renderCueUI();
    });

    document.body.appendChild(pill);
    document.body.appendChild(sheet);

    const queueTabs = document.getElementById('queue-tabs');
    if (queueTabs && !queueTabs.querySelector('.queue-intermix-btn')) {
      const qBtn = document.createElement('button');
      qBtn.type = 'button';
      qBtn.className = 'queue-intermix-btn dtunes-intermix-toggle';
      qBtn.title = 'Toggle Intermix 3-stem AutoMix transitions';
      qBtn.innerHTML = '<span class="intermix-label">Intermix</span>';
      qBtn.addEventListener('click', () => setIntermixEnabled(!intermixState.enabled));
      queueTabs.appendChild(qBtn);
    }
    updateIntermixButtons();

    const audioEl = document.getElementById('audio-el');
    if (audioEl) {
      audioEl.addEventListener('timeupdate', () => {
        if (!cueState.active) {
          if (intermixState.enabled && intermixState.stagedBridge && !intermixState.stagedBridge.handoffDone && audioEl.currentTime >= intermixState.stagedBridge.exitSec) {
            executeIntermixHandoff(intermixState.stagedBridge, audioEl);
          }
          return;
        }
        if (cueState.stagedBridge && !cueState.stagedBridge.handoffDone && audioEl.currentTime >= cueState.stagedBridge.exitSec) {
          executeBridgeHandoff(cueState.stagedBridge, audioEl);
          return;
        }
        if (cueState.wakeInFlight || !Number.isFinite(cueState.wakeUpAtSec)) return;
        if (audioEl.currentTime >= cueState.wakeUpAtSec) {
          cueState.wakeUpAtSec = null;
          wakeNow('');
        }
      });
    }
  }

  // Expose hooks globally for player.js and recommendationClient.js
  window.__dtunesRecordUnifiedPlay = recordUnifiedPlay;
  window.__dtunesRecordNewRecommendation = recordNewRecommendation;
  window.__dtunesGetUnifiedSongDatapoints = getUnifiedSongDatapoints;
  window.__dtunesGetRecentAutoplayContext = getRecentAutoplayContext;
  window.__dtunesCheckAutoplayPrefetch = checkAutoplayPrefetch;
  window.intermixEngine = {
    state: intermixState,
    setEnabled: setIntermixEnabled,
    toggle: () => setIntermixEnabled(!intermixState.enabled),
    prepareNextTrack: prepareIntermixNextTrack,
  };
  window.cueDJ = {
    state: cueState,
    startSession,
    wakeNow,
    getUnifiedSongDatapoints,
    getRecentAutoplayContext,
    recordUnifiedPlay,
    recordNewRecommendation,
    checkAutoplayPrefetch,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountCueUI, { once: true });
  } else {
    mountCueUI();
  }
})();
