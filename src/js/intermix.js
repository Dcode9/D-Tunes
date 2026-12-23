/*
 * D'Tunes Intermix Engine (Precision Beat/Key/Vocal-Pocket AutoMix)
 *
 * - Precision 5.8ms beat, bar, downbeat, smart outro/intro & 12-bin Goertzel key analyzer
 * - Intelligent overlap bar selector (2/4/6/8 bars) with 0.5x/1x/2x tempo match & micro-phase lock
 * - Dual-lane OfflineAudioContext bridge (160 Hz sub/lead split, 2500 Hz strict vocal pocket,
 *   locked 27% shimmer halo, locked 11% scale pitch morph, sample-locked Track B clock, -1.0 dBFS limiter)
 * - Unified Web Audio Bus integration (routes through preAmpGain -> 10-band EQ -> masterLimiter -> analyser)
 * - Sample-accurate zero-cut crossfade handoffs (Track A -> Bridge -> Track B)
 * - Scaling Seekbar UI: |-----------@--| -> |--1---@-----------2--| -> |--@-----------|
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'dtunes_intermix_enabled_v1';
  const SHIMMER_LOCKED = 0.27;
  const SCALE_MORPH_LOCKED = 0.11;
  const BEAT_LOCK_MAX_PCT = 10.0;
  const VOCAL_POCKET_HZ = 2500;
  const P_ANCHOR_1 = 0.14;
  const P_ANCHOR_2 = 0.86;
  const ZOOM_DURATION_MS = 650;

  const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  const decodedCache = new Map();  // key -> AudioBuffer
  const analysisCache = new Map(); // key -> analysis object

  const intermixState = {
    enabled: (() => {
      try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch (_) { return false; }
    })(),
    stagingPairKey: null,
    stagedBridge: null,
    activeLabel: '',
    activeSession: null, // live bridge session
    zoomOutAnim: null,   // post-handoff seekbar scale-back animation
    schedulerRafId: null,
  };

  window.__dtunesIntermixActive = false;
  window.__dtunesIntermixPaused = false;
  window.__dtunesIntermixSeekControlled = false;

  function getTrackId(track) {
    return String(track?.saavn_id || track?.id || '').trim();
  }

  function getAudioEl() {
    return document.getElementById('audio-el');
  }

  function easeOutCubic(t) {
    const x = Math.max(0, Math.min(1, t));
    return 1 - Math.pow(1 - x, 3);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = Array.from(arr).sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
  }

  function getBus() {
    return window.__dtunesAudioBus || null;
  }

  function getDecodeContext() {
    const bus = getBus();
    if (bus && typeof bus.ensureContext === 'function') {
      const ctx = bus.ensureContext();
      if (ctx) return ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!window.__dtunesIntermixFallbackCtx) {
      window.__dtunesIntermixFallbackCtx = new AC();
    }
    return window.__dtunesIntermixFallbackCtx;
  }

  async function resolvePlayableUrl(track) {
    if (!track) return null;
    const id = getTrackId(track);
    if (id && typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(id)) {
      const offlineUrl = await offlineStore.getPlayUrl(id).catch(() => null);
      if (offlineUrl) return offlineUrl;
    }
    if (track.url || track.play_url) return track.url || track.play_url;
    if (id && typeof jiosaavnAPI !== 'undefined' && typeof jiosaavnAPI.getSong === 'function') {
      const fresh = await jiosaavnAPI.getSong(id).catch(() => null);
      if (fresh && fresh.url) {
        Object.assign(track, fresh);
        return fresh.url;
      }
    }
    return null;
  }

  async function fetchAndDecode(track) {
    const url = await resolvePlayableUrl(track);
    const key = getTrackId(track) || url;
    if (!url || !key) return null;
    if (decodedCache.has(key)) return decodedCache.get(key);
    const ctx = getDecodeContext();
    if (!ctx) return null;
    try {
      const resp = await fetch(url, { mode: 'cors' });
      if (!resp.ok) return null;
      const ab = await resp.arrayBuffer();
      const decoded = await ctx.decodeAudioData(ab);
      if (decodedCache.size >= 4) {
        const oldest = decodedCache.keys().next().value;
        if (oldest) {
          decodedCache.delete(oldest);
          analysisCache.delete(oldest);
        }
      }
      decodedCache.set(key, decoded);
      return decoded;
    } catch (_) {
      return null;
    }
  }

  // =========================================================================
  // 1. PRECISION BEAT, BAR, KEY & SMART OUTRO/INTRO ANALYZER (5.8 ms grid)
  // =========================================================================
  function analyzeTrackPrecision(audioBuffer) {
    const sr = audioBuffer.sampleRate;
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
    const n = audioBuffer.length;
    const duration = n / sr;

    const hop = 256;
    const frameRate = sr / hop;
    const nFrames = Math.floor(n / hop);

    const kickEnv = new Float32Array(nFrames);
    const snareEnv = new Float32Array(nFrames);
    const rmsEnv = new Float32Array(nFrames);
    const kickFlux = new Float32Array(nFrames);
    const snareFlux = new Float32Array(nFrames);
    const percFlux = new Float32Array(nFrames);

    const aK = 1 - Math.exp(-2 * Math.PI * 135 / sr);
    const aSlo = 1 - Math.exp(-2 * Math.PI * 190 / sr);
    const aShi = 1 - Math.exp(-2 * Math.PI * 3200 / sr);
    let lpK1 = 0, lpK2 = 0, lpSlo = 0, lpShi = 0;

    for (let f = 0; f < nFrames; f++) {
      let eK = 0, eS = 0, eAll = 0;
      const base = f * hop;
      for (let i = 0; i < hop; i++) {
        const m = 0.5 * (ch0[base + i] + ch1[base + i]);
        lpK1 += aK * (m - lpK1);
        lpK2 += aK * (lpK1 - lpK2);
        lpSlo += aSlo * (m - lpSlo);
        lpShi += aShi * (m - lpShi);
        const sb = lpShi - lpSlo;
        eK += lpK2 * lpK2;
        eS += sb * sb;
        eAll += m * m;
      }
      const inv = 1 / hop;
      kickEnv[f] = Math.sqrt(eK * inv);
      snareEnv[f] = Math.sqrt(eS * inv);
      rmsEnv[f] = Math.sqrt(eAll * inv);
    }

    for (let f = 1; f < nFrames; f++) {
      const kf = Math.max(0, Math.log1p(kickEnv[f] * 35) - Math.log1p(kickEnv[f - 1] * 35));
      const sf = Math.max(0, Math.log1p(snareEnv[f] * 35) - Math.log1p(snareEnv[f - 1] * 35));
      kickFlux[f] = kf;
      snareFlux[f] = sf;
      percFlux[f] = 0.62 * kf + 0.38 * sf;
    }

    const cleanFlux = new Float32Array(nFrames);
    const winHalf = Math.max(4, Math.round(0.08 * frameRate));
    let runSum = 0;
    for (let i = 0; i < Math.min(nFrames, winHalf); i++) runSum += percFlux[i];
    for (let f = 0; f < nFrames; f++) {
      if (f + winHalf < nFrames) runSum += percFlux[f + winHalf];
      if (f - winHalf - 1 >= 0) runSum -= percFlux[f - winHalf - 1];
      const count = Math.min(nFrames - 1, f + winHalf) - Math.max(0, f - winHalf) + 1;
      cleanFlux[f] = Math.max(0, percFlux[f] - (runSum / count) * 1.15);
    }

    const fStart = Math.floor(nFrames * 0.08);
    const fEnd = Math.min(nFrames, fStart + Math.floor(frameRate * 110));
    const minLag = Math.max(8, Math.floor(frameRate * 60 / 175));
    const maxLag = Math.min(Math.floor((fEnd - fStart) / 3), Math.ceil(frameRate * 60 / 68));

    const acf = new Float64Array(maxLag + 3);
    for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
      let sum = 0;
      const limit = fEnd - lag;
      for (let i = fStart; i < limit; i++) sum += cleanFlux[i] * cleanFlux[i + lag];
      acf[lag] = sum / Math.max(1, limit - fStart);
    }

    let bestLag = Math.round(frameRate * 0.5), bestScore = -1;
    const combScores = new Float64Array(maxLag + 3);
    for (let lag = minLag; lag <= maxLag; lag++) {
      let c = acf[lag];
      const lag2 = lag * 2;
      if (fStart + lag2 < fEnd) {
        let s2 = 0;
        const lim2 = fEnd - lag2;
        for (let i = fStart; i < lim2; i += 2) s2 += cleanFlux[i] * cleanFlux[i + lag2];
        c += 0.55 * (s2 / Math.max(1, (lim2 - fStart) / 2));
      }
      const candBpm = (60 * frameRate) / lag;
      const prior = Math.exp(-0.5 * Math.pow((candBpm - 116) / 42, 2));
      const score = c * (0.86 + 0.14 * prior);
      combScores[lag] = score;
      if (score > bestScore) { bestScore = score; bestLag = lag; }
    }

    let refinedLag = bestLag;
    if (bestLag > minLag && bestLag < maxLag) {
      const yL = combScores[bestLag - 1], y0 = combScores[bestLag], yR = combScores[bestLag + 1];
      const denom = yL - 2 * y0 + yR;
      if (Math.abs(denom) > 1e-12) refinedLag = bestLag + Math.max(-0.5, Math.min(0.5, 0.5 * (yL - yR) / denom));
    }

    let beatSec = refinedLag / frameRate;
    let bpm = 60 / beatSec;

    const beatFrames = beatSec * frameRate;
    const phaseSteps = Math.max(120, Math.round(beatFrames * 2));
    let bestPhaseF = 0, bestPhaseSc = -1;
    for (let s = 0; s < phaseSteps; s++) {
      const off = (s / phaseSteps) * beatFrames;
      let sc = 0;
      for (let f = off; f < fEnd; f += beatFrames) {
        if (f < fStart) continue;
        const idx = Math.round(f);
        if (idx > 0 && idx < nFrames - 1) sc += cleanFlux[idx] + 0.45 * (cleanFlux[idx - 1] + cleanFlux[idx + 1]);
      }
      if (sc > bestPhaseSc) { bestPhaseSc = sc; bestPhaseF = off; }
    }

    const snapWin = Math.max(2, Math.round(0.055 * frameRate));
    const regK = [], regT = [];
    const maxBeatsCheck = Math.floor(duration / beatSec);
    for (let k = 0; k < maxBeatsCheck; k++) {
      const cIdx = Math.round(bestPhaseF + k * beatFrames);
      if (cIdx < snapWin || cIdx + snapWin >= nFrames) continue;
      let pkIdx = cIdx, pkVal = cleanFlux[cIdx];
      for (let d = -snapWin; d <= snapWin; d++) {
        if (cleanFlux[cIdx + d] > pkVal) { pkVal = cleanFlux[cIdx + d]; pkIdx = cIdx + d; }
      }
      if (pkVal > 0.08) {
        let subIdx = pkIdx;
        if (pkIdx > 0 && pkIdx < nFrames - 1) {
          const a = cleanFlux[pkIdx - 1], b = cleanFlux[pkIdx], c = cleanFlux[pkIdx + 1];
          const den = a - 2 * b + c;
          if (Math.abs(den) > 1e-9) subIdx = pkIdx + Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den));
        }
        regK.push(k);
        regT.push(subIdx / frameRate);
      }
    }

    let firstBeatSec = bestPhaseF / frameRate;
    if (regK.length >= 12) {
      let meanK = 0, meanT = 0;
      for (let i = 0; i < regK.length; i++) { meanK += regK[i]; meanT += regT[i]; }
      meanK /= regK.length; meanT /= regK.length;
      let num = 0, den = 0;
      for (let i = 0; i < regK.length; i++) {
        num += (regK[i] - meanK) * (regT[i] - meanT);
        den += (regK[i] - meanK) * (regK[i] - meanK);
      }
      const slope = den > 0 ? num / den : beatSec;
      const intercept = meanT - slope * meanK;
      let mK2 = 0, mT2 = 0;
      const inliers = [];
      for (let i = 0; i < regK.length; i++) {
        if (Math.abs(regT[i] - (intercept + slope * regK[i])) < 0.025) {
          inliers.push(i); mK2 += regK[i]; mT2 += regT[i];
        }
      }
      if (inliers.length >= 8) {
        mK2 /= inliers.length; mT2 /= inliers.length;
        let num2 = 0, den2 = 0;
        for (const i of inliers) {
          num2 += (regK[i] - mK2) * (regT[i] - mT2);
          den2 += (regK[i] - mK2) * (regK[i] - mK2);
        }
        if (den2 > 0) {
          const s2 = num2 / den2;
          if (Math.abs(s2 - beatSec) / beatSec < 0.04) {
            beatSec = s2; bpm = 60 / beatSec;
            firstBeatSec = mT2 - beatSec * mK2;
            while (firstBeatSec < 0) firstBeatSec += beatSec;
            while (firstBeatSec >= beatSec) firstBeatSec -= beatSec;
          }
        }
      }
    }

    const beats = [];
    const localSnapF = Math.max(1, Math.round(0.018 * frameRate));
    for (let k = 0; ; k++) {
      const gridT = firstBeatSec + k * beatSec;
      if (gridT >= duration - 0.05) break;
      const cIdx = Math.round(gridT * frameRate);
      let snappedT = gridT;
      if (cIdx >= localSnapF && cIdx + localSnapF < nFrames) {
        let bestI = cIdx, bestV = cleanFlux[cIdx];
        for (let d = -localSnapF; d <= localSnapF; d++) {
          if (cleanFlux[cIdx + d] > bestV) { bestV = cleanFlux[cIdx + d]; bestI = cIdx + d; }
        }
        if (bestV > 0.14) snappedT = bestI / frameRate;
      }
      beats.push(snappedT);
    }

    const beatKick = new Float32Array(beats.length);
    const beatSnare = new Float32Array(beats.length);
    for (let bi = 0; bi < beats.length; bi++) {
      const f = Math.round(beats[bi] * frameRate);
      let kMax = 0, sMax = 0;
      for (let d = -3; d <= 3; d++) {
        const idx = f + d;
        if (idx >= 0 && idx < nFrames) {
          if (kickFlux[idx] > kMax) kMax = kickFlux[idx];
          if (snareFlux[idx] > sMax) sMax = snareFlux[idx];
        }
      }
      beatKick[bi] = kMax; beatSnare[bi] = sMax;
    }

    let bestPhase = 0, bestPhaseScore = -1e9;
    const phaseCheckEnd = Math.min(beats.length, 128);
    for (let p = 0; p < 4; p++) {
      let sc = 0;
      for (let bi = p; bi < phaseCheckEnd; bi++) {
        const slot = (bi - p) % 4;
        if (slot === 0) sc += 1.45 * beatKick[bi] - 0.30 * beatSnare[bi];
        else if (slot === 2) sc += 1.00 * beatKick[bi];
        else sc += 1.15 * beatSnare[bi] - 0.25 * beatKick[bi];
      }
      if (sc > bestPhaseScore) { bestPhaseScore = sc; bestPhase = p; }
    }

    const bars = [];
    for (let bi = bestPhase; bi + 4 <= beats.length; bi += 4) {
      const startSec = beats[bi];
      const endSec = (bi + 4 < beats.length) ? beats[bi + 4] : Math.min(duration, startSec + 4 * beatSec);
      const f0 = Math.max(0, Math.floor(startSec * frameRate));
      const f1 = Math.min(nFrames, Math.ceil(endSec * frameRate));
      let sumRms2 = 0, sumGroove = 0;
      const cnt = Math.max(1, f1 - f0);
      for (let f = f0; f < f1; f++) {
        sumRms2 += rmsEnv[f] * rmsEnv[f];
        sumGroove += cleanFlux[f];
      }
      bars.push({
        barIndex: bars.length,
        startSec,
        endSec,
        rmsDb: 20 * Math.log10(Math.sqrt(sumRms2 / cnt) + 1e-7),
        groove: sumGroove / cnt,
      });
    }

    const bodyBars = bars.slice(Math.floor(bars.length * 0.20), Math.max(1, Math.floor(bars.length * 0.75)));
    const bodyRmsDb = bodyBars.length ? median(bodyBars.map((b) => b.rmsDb)) : -18;
    const bodyGroove = bodyBars.length ? median(bodyBars.map((b) => b.groove)) : 0.05;

    let lastActiveBar = Math.max(0, bars.length - 2);
    const minSearchBar = Math.floor(bars.length * 0.55);
    let foundStrong = false;
    for (let i = bars.length - 1; i >= minSearchBar; i--) {
      const b = bars[i];
      if (b.rmsDb >= bodyRmsDb - 6.5 && (bodyGroove > 0.015 ? b.groove >= bodyGroove * 0.42 : true)) {
        lastActiveBar = i; foundStrong = true; break;
      }
    }
    if (!foundStrong) {
      for (let i = bars.length - 1; i >= minSearchBar; i--) {
        if (bars[i].rmsDb >= bodyRmsDb - 9.5) { lastActiveBar = i; break; }
      }
    }

    let smartEntryBar = 0;
    const maxIntroBar = Math.min(bars.length - 1, Math.floor(bars.length * 0.35));
    for (let i = 0; i <= maxIntroBar; i++) {
      const b = bars[i];
      const audible = b.rmsDb >= bodyRmsDb - 10.5;
      const rhythmic = bodyGroove > 0.015 ? b.groove >= bodyGroove * 0.30 : true;
      if (audible && (rhythmic || b.rmsDb >= bodyRmsDb - 7.5)) { smartEntryBar = i; break; }
    }

    const chroma = new Float64Array(12);
    const sampleStart = Math.floor(Math.min(duration * 0.20, 4.0) * sr);
    const sampleEnd = Math.min(n, sampleStart + Math.floor(14.0 * sr));
    const winN = 2048, stepN = 4096;
    const pitchFreqs = [];
    for (let pc = 0; pc < 12; pc++) {
      const freqs = [];
      for (let oct = 3; oct <= 5; oct++) freqs.push(440 * Math.pow(2, (12 * (oct + 1) + pc - 69) / 12));
      pitchFreqs.push(freqs);
    }
    for (let pos = sampleStart; pos + winN < sampleEnd; pos += stepN) {
      for (let pc = 0; pc < 12; pc++) {
        for (const freq of pitchFreqs[pc]) {
          const k = Math.round((winN * freq) / sr);
          const coeff = 2 * Math.cos((2 * Math.PI * k) / winN);
          let s0 = 0, s1 = 0, s2 = 0;
          for (let i = 0; i < winN; i += 2) {
            const x = 0.5 * (ch0[pos + i] + ch1[pos + i]);
            s0 = x + coeff * s1 - s2;
            s2 = s1; s1 = s0;
          }
          chroma[pc] += Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2));
        }
      }
    }
    let bestKey = { tonic: 9, mode: 'Minor', label: 'Am', full: 'A Minor', score: -1e9 };
    const meanC = chroma.reduce((a, b) => a + b, 0) / 12;
    for (let tonic = 0; tonic < 12; tonic++) {
      for (const [modeName, prof, suf] of [['Major', MAJOR_PROFILE, ''], ['Minor', MINOR_PROFILE, 'm']]) {
        const meanP = prof.reduce((a, b) => a + b, 0) / 12;
        let num = 0, denC = 0, denP = 0;
        for (let i = 0; i < 12; i++) {
          const dc = chroma[(tonic + i) % 12] - meanC;
          const dp = prof[i] - meanP;
          num += dc * dp; denC += dc * dc; denP += dp * dp;
        }
        const corr = num / (Math.sqrt(denC * denP) + 1e-9);
        if (corr > bestKey.score) {
          bestKey = { tonic, mode: modeName, label: `${NOTE_NAMES[tonic]}${suf}`, full: `${NOTE_NAMES[tonic]} ${modeName}`, score: corr };
        }
      }
    }

    return {
      bpm: Number(bpm.toFixed(2)),
      beatSec,
      duration,
      bars,
      key: bestKey,
      bodyRmsDb,
      bodyGroove,
      lastActiveBar,
      smartEntryBar,
      percFlux: cleanFlux,
      fluxFrameRate: frameRate,
    };
  }

  function getCachedAnalysis(track, audioBuf) {
    const key = getTrackId(track) || track?.url || '';
    if (key && analysisCache.has(key)) return analysisCache.get(key);
    const analysis = analyzeTrackPrecision(audioBuf);
    if (key) analysisCache.set(key, analysis);
    return analysis;
  }

  // =========================================================================
  // 2. SMART OVERLAP BARS, TEMPO MATCH, MICRO-PHASE LOCK & SCALE MORPH
  // =========================================================================
  function computeScaleMorphSemitones(keyA, keyB) {
    let diff = (keyB.tonic - keyA.tonic) % 12;
    if (diff > 6) diff -= 12;
    if (diff < -6) diff += 12;
    return Math.max(-4, Math.min(4, diff));
  }

  function computeBestTempoMatch(bpmA, bpmB) {
    const candidates = [
      { mult: 1.0, effBpmB: bpmB },
      { mult: 2.0, effBpmB: bpmB * 2.0 },
      { mult: 0.5, effBpmB: bpmB * 0.5 },
    ];
    let best = candidates[0], bestDelta = Infinity;
    for (const c of candidates) {
      const deltaPct = Math.abs(c.effBpmB - bpmA) / bpmA * 100;
      if (deltaPct < bestDelta) { bestDelta = deltaPct; best = { ...c, deltaPct, ratio: bpmA / c.effBpmB }; }
    }
    return best;
  }

  function chooseSmartOverlapBars(a, b, exitBarIdx, entryBarIdx, tempoMatch) {
    const beatLocked = tempoMatch.deltaPct <= BEAT_LOCK_MAX_PCT;
    const semiDist = Math.abs(computeScaleMorphSemitones(a.key, b.key));
    const harmonicFriendly = semiDist <= 2 || semiDist === 5;

    const sliceGroove = (an, startBar, len) => {
      const seg = an.bars.slice(Math.max(0, startBar), Math.min(an.bars.length, startBar + len));
      if (!seg.length) return 1;
      const avg = seg.reduce((s, x) => s + x.groove, 0) / seg.length;
      return an.bodyGroove > 1e-4 ? avg / an.bodyGroove : 0.5;
    };

    const gA = sliceGroove(a, exitBarIdx, 4);
    const gB = sliceGroove(b, entryBarIdx, 4);
    const softEdges = (gA < 0.65 && gB < 0.65);

    let bars = 4;
    if (!beatLocked) {
      bars = softEdges ? 4 : 2;
    } else if (softEdges && harmonicFriendly && a.bpm >= 95) {
      bars = 6;
    } else if (a.bpm >= 140 && tempoMatch.deltaPct <= 4.0 && harmonicFriendly) {
      bars = 8;
    } else if (a.bpm < 82 && !softEdges) {
      bars = 2;
    } else if (tempoMatch.deltaPct > 6.5 && !harmonicFriendly) {
      bars = 2;
    }

    const maxAvailA = Math.max(2, a.bars.length - exitBarIdx);
    const maxAvailB = Math.max(2, b.bars.length - entryBarIdx);
    const cap = Math.min(maxAvailA, maxAvailB);
    if (bars > cap) bars = Math.max(2, cap - (cap % 2));
    return Math.max(2, Math.min(8, bars));
  }

  function computeMicroPhaseLock(a, b, aCutIn, bStart, overlapDur, tempoRatioB) {
    const fluxA = a.percFlux, fluxB = b.percFlux;
    const frA = a.fluxFrameRate, frB = b.fluxFrameRate;
    const stepSec = 0.002;
    const nPts = Math.min(3000, Math.floor(overlapDur / stepSec));
    if (nPts < 64) return { offsetSec: 0, offsetMs: 0, confidence: 0 };

    const interp = (arr, fr, t) => {
      const f = t * fr, i0 = Math.floor(f);
      if (i0 < 0 || i0 + 1 >= arr.length) return 0;
      const frac = f - i0;
      return arr[i0] * (1 - frac) + arr[i0 + 1] * frac;
    };

    const envA = new Float32Array(nPts);
    let normA = 0;
    for (let i = 0; i < nPts; i++) {
      const v = interp(fluxA, frA, aCutIn + i * stepSec);
      envA[i] = v; normA += v * v;
    }
    normA = Math.sqrt(normA) + 1e-9;

    const maxShiftMs = 65;
    const scores = new Float64Array(maxShiftMs * 2 + 1);
    let bestIdx = maxShiftMs, bestCorr = -1;

    for (let shiftMs = -maxShiftMs; shiftMs <= maxShiftMs; shiftMs++) {
      const shiftSec = shiftMs / 1000;
      let dot = 0, normB = 0;
      for (let i = 0; i < nPts; i++) {
        const vb = interp(fluxB, frB, bStart + shiftSec + i * stepSec * tempoRatioB);
        dot += envA[i] * vb; normB += vb * vb;
      }
      const corr = dot / (normA * (Math.sqrt(normB) + 1e-9));
      const weighted = corr * (1.0 - 0.0004 * Math.abs(shiftMs));
      const idx = shiftMs + maxShiftMs;
      scores[idx] = weighted;
      if (weighted > bestCorr) { bestCorr = weighted; bestIdx = idx; }
    }

    let refinedMs = bestIdx - maxShiftMs;
    if (bestIdx > 0 && bestIdx < scores.length - 1) {
      const yL = scores[bestIdx - 1], y0 = scores[bestIdx], yR = scores[bestIdx + 1];
      const den = yL - 2 * y0 + yR;
      if (Math.abs(den) > 1e-12) refinedMs += Math.max(-0.5, Math.min(0.5, 0.5 * (yL - yR) / den));
    }
    return { offsetSec: refinedMs / 1000, offsetMs: refinedMs, confidence: Math.max(0, Math.min(1, bestCorr)) };
  }

  function buildShimmerImpulse(ctx, seconds = 2.0) {
    const sr = ctx.sampleRate, len = Math.floor(seconds * sr);
    const buf = ctx.createBuffer(2, len, sr);
    const tapsL = [0.037, 0.067, 0.109, 0.163, 0.229, 0.311, 0.409, 0.523, 0.677];
    const tapsR = [0.043, 0.073, 0.127, 0.179, 0.251, 0.337, 0.439, 0.557, 0.709];
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      (ch === 0 ? tapsL : tapsR).forEach((sec, idx) => {
        const pos = Math.floor(sec * sr);
        if (pos < len) data[pos] += 0.52 * Math.pow(0.82, idx);
      });
      let seed = ch === 0 ? 1337 : 7331, lp = 0;
      for (let i = 0; i < len; i++) {
        seed = (seed * 16807) % 2147483647;
        const white = (seed / 1073741823.5) - 1.0;
        lp += 0.22 * (white - lp);
        data[i] += lp * Math.pow(1 - i / len, 2.5) * 0.23;
      }
    }
    return buf;
  }

  function makeLimiterCurve() {
    const n = 2048, curve = new Float32Array(n);
    const ceiling = Math.pow(10, -1.0 / 20);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = ceiling * Math.tanh(x / ceiling);
    }
    return curve;
  }

  // =========================================================================
  // 3. PRECISION INTERMIX BRIDGE RENDERER (ZERO-CUT STREAM-CONTINUOUS)
  // =========================================================================
  async function renderIntermixBridge(bufA, bufB, trackA, trackB) {
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OfflineCtx || !bufA || !bufB) return null;

    const a = getCachedAnalysis(trackA, bufA);
    const b = getCachedAnalysis(trackB, bufB);
    if (!a.bars.length || !b.bars.length) return null;

    const tempoMatch = computeBestTempoMatch(a.bpm, b.bpm);
    const provisionalExit = Math.max(1, Math.min(a.bars.length - 2, a.lastActiveBar - 3));
    const entryBarIdx = Math.max(0, Math.min(b.bars.length - 1, b.smartEntryBar));
    const overlapBars = chooseSmartOverlapBars(a, b, provisionalExit, entryBarIdx, tempoMatch);
    const exitBarIdx = Math.max(1, Math.min(a.bars.length - 1, a.lastActiveBar - overlapBars + 1));

    const barA = a.bars[exitBarIdx] || { startSec: Math.max(0, a.duration - 8) };
    const barB = b.bars[entryBarIdx] || { startSec: 0 };
    const aCutIn = barA.startSec;
    const rawBStart = barB.startSec;
    const overlapDur = Math.max(2.0, Math.min(a.duration - aCutIn - 0.1, overlapBars * 4 * a.beatSec));

    const beatLocked = tempoMatch.deltaPct <= BEAT_LOCK_MAX_PCT;
    const tempoRatioB = beatLocked ? tempoMatch.ratio : 1.0;

    const micro = beatLocked
      ? computeMicroPhaseLock(a, b, aCutIn, rawBStart, overlapDur, tempoRatioB)
      : { offsetSec: 0, offsetMs: 0, confidence: 0 };
    const bStart = Math.max(0, rawBStart + micro.offsetSec);

    // Pre-pad gives 100ms of dry untouched Track A for sample-continuous 45ms crossfade entry
    const prePad = Math.min(0.10, aCutIn);
    const tempoReturnDur = (beatLocked && Math.abs(tempoRatioB - 1.0) > 0.0005) ? 2.2 : 0.0;
    const handoffHold = 0.65;
    const safetyTail = 2.6;
    const bConsumedBeforeTail = overlapDur * tempoRatioB + tempoReturnDur * 0.5 * (tempoRatioB + 1.0);
    const availPostB = Math.max(0.8, b.duration - (bStart + bConsumedBeforeTail) - 0.15);
    const postSec = Math.min(tempoReturnDur + handoffHold + safetyTail, availPostB);
    const totalDur = prePad + overlapDur + postSec;

    const liveCtx = getDecodeContext();
    const sr = (liveCtx && liveCtx.sampleRate) ? liveCtx.sampleRate : (bufA.sampleRate || 44100);
    const offCtx = new OfflineCtx(2, Math.ceil(totalDur * sr), sr);
    const shimmerIR = buildShimmerImpulse(offCtx, 2.0);

    // Level-matched master contour: 1.0 at entry -> 0.94 during dual-track overlap -> 1.0 at exit
    // Guarantees 0.0 dB loudness continuity when crossfading from/to the live <audio> stream!
    const tStart = prePad;
    const tSwap = prePad + overlapDur * 0.50;
    const tEnd = prePad + overlapDur;

    const masterGain = offCtx.createGain();
    masterGain.gain.setValueAtTime(1.0, 0);
    masterGain.gain.setValueAtTime(1.0, tStart);
    masterGain.gain.linearRampToValueAtTime(0.94, Math.min(tSwap, tStart + 0.35));
    masterGain.gain.setValueAtTime(0.94, tEnd);
    masterGain.gain.linearRampToValueAtTime(1.0, Math.min(totalDur, tEnd + 0.50));

    const shaper = offCtx.createWaveShaper();
    shaper.curve = makeLimiterCurve();
    masterGain.connect(shaper);
    shaper.connect(offCtx.destination);

    const effectiveSemis = computeScaleMorphSemitones(a.key, b.key) * SCALE_MORPH_LOCKED;
    const semiToRatio = (st) => Math.pow(2, st / 12);
    const aReadOffset = Math.max(0, aCutIn - prePad);

    // TRACK A — Sub/Kick (<160 Hz)
    const srcABeat = offCtx.createBufferSource();
    srcABeat.buffer = bufA;
    const filtASub = offCtx.createBiquadFilter();
    filtASub.type = 'lowpass'; filtASub.frequency.value = 160; filtASub.Q.value = 0.707;
    const gainABeat = offCtx.createGain();
    gainABeat.gain.setValueAtTime(1.0, 0);
    gainABeat.gain.setValueAtTime(1.0, tStart);
    if (beatLocked) {
      gainABeat.gain.setValueAtTime(1.0, Math.max(tStart, tSwap - 0.03));
      gainABeat.gain.linearRampToValueAtTime(0.0, tSwap + 0.02);
    } else {
      gainABeat.gain.linearRampToValueAtTime(0.0, tStart + overlapDur * 0.35);
    }
    srcABeat.connect(filtASub); filtASub.connect(gainABeat); gainABeat.connect(masterGain);
    srcABeat.start(0, aReadOffset, prePad + overlapDur + 0.2);

    // TRACK A — Dry Mid/High Lead (>160 Hz, Strict Vocal Pocket)
    const srcALead = offCtx.createBufferSource();
    srcALead.buffer = bufA;
    const filtALead = offCtx.createBiquadFilter();
    filtALead.type = 'highpass'; filtALead.frequency.value = 160; filtALead.Q.value = 0.707;
    const filtAPocket = offCtx.createBiquadFilter();
    filtAPocket.type = 'lowpass';
    filtAPocket.frequency.setValueAtTime(18000, 0);
    filtAPocket.frequency.setValueAtTime(18000, tStart);
    filtAPocket.frequency.exponentialRampToValueAtTime(VOCAL_POCKET_HZ, tSwap);
    filtAPocket.frequency.exponentialRampToValueAtTime(1400, tEnd);
    const gainADry = offCtx.createGain();
    gainADry.gain.setValueAtTime(1.0, 0);
    gainADry.gain.setValueAtTime(1.0, tStart);
    gainADry.gain.linearRampToValueAtTime(0.54, tSwap);
    gainADry.gain.linearRampToValueAtTime(0.0, tEnd);
    srcALead.connect(filtALead); filtALead.connect(filtAPocket); filtAPocket.connect(gainADry); gainADry.connect(masterGain);
    srcALead.start(0, aReadOffset, prePad + overlapDur + 0.25);

    // TRACK A — Locked 27% Shimmer Halo + Locked 11% Scale Pitch Morph (wet-only)
    const srcAWet = offCtx.createBufferSource();
    srcAWet.buffer = bufA;
    srcAWet.playbackRate.setValueAtTime(1.0, 0);
    if (Math.abs(effectiveSemis) > 0.02) {
      srcAWet.playbackRate.setValueAtTime(1.0, tStart);
      srcAWet.playbackRate.linearRampToValueAtTime(semiToRatio(effectiveSemis), tEnd);
    }
    const hpW = offCtx.createBiquadFilter(); hpW.type = 'highpass'; hpW.frequency.value = 280;
    const lpW = offCtx.createBiquadFilter(); lpW.type = 'lowpass'; lpW.frequency.value = 4200;
    const convA = offCtx.createConvolver(); convA.buffer = shimmerIR;
    const gainAWet = offCtx.createGain();
    const peakWet = SHIMMER_LOCKED * 0.65;
    gainAWet.gain.setValueAtTime(0.0, 0);
    gainAWet.gain.setValueAtTime(0.0, tStart);
    gainAWet.gain.linearRampToValueAtTime(peakWet, tSwap);
    gainAWet.gain.linearRampToValueAtTime(peakWet * 0.28, tEnd);
    gainAWet.gain.linearRampToValueAtTime(0.0, Math.min(totalDur, tEnd + 1.0));
    srcAWet.connect(hpW); hpW.connect(lpW); lpW.connect(convA); convA.connect(gainAWet); gainAWet.connect(masterGain);
    srcAWet.start(0, aReadOffset, prePad + overlapDur + 0.4);

    // TRACK B — Single Sample-Locked Clock across Sub & Lead
    const mkSrcBLocked = () => {
      const s = offCtx.createBufferSource();
      s.buffer = bufB;
      s.playbackRate.setValueAtTime(tempoRatioB, tStart);
      if (tempoReturnDur > 0) {
        s.playbackRate.setValueAtTime(tempoRatioB, tEnd);
        s.playbackRate.linearRampToValueAtTime(1.0, Math.min(totalDur, tEnd + tempoReturnDur));
      }
      return s;
    };
    const maxReadB = (overlapDur + postSec) / Math.min(1.0, tempoRatioB) + 1.5;

    const srcBBeat = mkSrcBLocked();
    const filtBSub = offCtx.createBiquadFilter();
    filtBSub.type = 'lowpass'; filtBSub.frequency.value = 160; filtBSub.Q.value = 0.707;
    const gainBBeat = offCtx.createGain();
    gainBBeat.gain.setValueAtTime(0.0, 0);
    if (beatLocked) {
      gainBBeat.gain.setValueAtTime(0.0, Math.max(tStart, tSwap - 0.03));
      gainBBeat.gain.linearRampToValueAtTime(1.0, tSwap + 0.02);
    } else {
      gainBBeat.gain.setValueAtTime(0.0, tStart + overlapDur * 0.35);
      gainBBeat.gain.linearRampToValueAtTime(1.0, tStart + overlapDur * 0.65);
    }
    srcBBeat.connect(filtBSub); filtBSub.connect(gainBBeat); gainBBeat.connect(masterGain);
    srcBBeat.start(tStart, bStart, maxReadB);

    const srcBLead = mkSrcBLocked();
    const filtBLead = offCtx.createBiquadFilter();
    filtBLead.type = 'highpass'; filtBLead.frequency.value = 160; filtBLead.Q.value = 0.707;
    const gainBLead = offCtx.createGain();
    gainBLead.gain.setValueAtTime(0.0, 0);
    gainBLead.gain.setValueAtTime(0.0, tStart);
    gainBLead.gain.linearRampToValueAtTime(0.62, tSwap);
    gainBLead.gain.linearRampToValueAtTime(1.0, tEnd);
    srcBLead.connect(filtBLead); filtBLead.connect(gainBLead); gainBLead.connect(masterGain);
    srcBLead.start(tStart, bStart, maxReadB);

    const rendered = await offCtx.startRendering();
    const handoffTargetSec = Math.min(rendered.duration - 0.25, tEnd + tempoReturnDur + handoffHold);

    return {
      buffer: rendered,
      trackA,
      trackB,
      trackAId: getTrackId(trackA),
      trackBId: getTrackId(trackB),
      durationA: a.duration,
      durationB: b.duration,
      prePad,
      aCutIn,
      triggerTimeA: Math.max(0, aCutIn - prePad),
      bStart,
      overlapDur,
      overlapBars,
      tempoRatioB,
      tempoReturnDur,
      tStart,
      tSwap,
      tEnd,
      handoffTargetSec,
      beatLocked,
      microMs: micro.offsetMs,
      keyA: a.key.label,
      keyB: b.key.label,
      bpmA: a.bpm,
      bpmB: b.bpm,
      started: false,
    };
  }

  /**
   * Computes the exact sample-accurate playback timestamp inside Track B for any bridge elapsed time `t`.
   */
  function getTrackBTimeAtBridgeElapsed(bridge, t) {
    if (t <= bridge.tStart) return bridge.bStart;
    if (t <= bridge.tEnd) {
      return bridge.bStart + (t - bridge.tStart) * bridge.tempoRatioB;
    }
    const baseAtEnd = bridge.bStart + bridge.overlapDur * bridge.tempoRatioB;
    if (bridge.tempoReturnDur > 0 && t < bridge.tEnd + bridge.tempoReturnDur) {
      const dt = t - bridge.tEnd;
      const rateAtT = bridge.tempoRatioB + (1.0 - bridge.tempoRatioB) * (dt / bridge.tempoReturnDur);
      return baseAtEnd + dt * 0.5 * (bridge.tempoRatioB + rateAtT);
    }
    const rampDist = bridge.tempoReturnDur * 0.5 * (bridge.tempoRatioB + 1.0);
    const tailDt = Math.max(0, t - (bridge.tEnd + bridge.tempoReturnDur));
    return baseAtEnd + rampDist + tailDt;
  }

  // =========================================================================
  // 4. SCALING SEEKBAR UI (NORMAL -> |---1---@----------2---| -> |---@---|)
  // =========================================================================
  function injectIntermixStyles() {
    if (document.getElementById('dtunes-intermix-styles')) return;
    const style = document.createElement('style');
    style.id = 'dtunes-intermix-styles';
    style.textContent = `
      .dtunes-intermix-toggle.is-active {
        background: #ffffff !important;
        color: #09090b !important;
        border-color: #ffffff !important;
        box-shadow: 0 6px 20px rgba(255,255,255,0.22);
      }
      .queue-intermix-btn {
        display: inline-flex; align-items: center; gap: 6px;
        padding: 5px 10px; border-radius: 999px; font-size: 11px; font-weight: 600;
        color: #cbd5e1; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14);
        cursor: pointer; transition: all 0.16s ease;
      }

      /* Scaling Seekbar Overlay (Main + Fullscreen) */
      .intermix-seek-overlay {
        position: absolute;
        inset: 0;
        pointer-events: none;
        z-index: 4;
        opacity: 0;
        transition: opacity 0.25s ease;
      }
      .intermix-seek-overlay.is-staged,
      .intermix-seek-overlay.is-active {
        opacity: 1;
      }
      .intermix-seek-zone {
        position: absolute;
        top: 50%;
        height: 5px;
        transform: translateY(-50%);
        border-radius: 9999px;
        background: linear-gradient(90deg, rgba(56, 189, 248, 0.72), rgba(167, 139, 250, 0.92), rgba(251, 113, 133, 0.78));
        box-shadow: 0 0 14px rgba(167, 139, 250, 0.45);
        opacity: 0;
        will-change: left, width, opacity;
      }
      .intermix-seek-overlay.is-active .intermix-seek-zone {
        opacity: 1;
      }
      .intermix-seek-marker {
        position: absolute;
        top: 50%;
        width: 2px;
        height: 11px;
        border-radius: 999px;
        transform: translate(-50%, -50%);
        opacity: 0;
        will-change: left, opacity, height;
      }
      .intermix-seek-marker.m1 {
        background: #38bdf8;
        box-shadow: 0 0 8px rgba(56, 189, 248, 0.85);
      }
      .intermix-seek-marker.m2 {
        background: #fb7185;
        box-shadow: 0 0 8px rgba(251, 113, 133, 0.85);
      }
      .intermix-seek-overlay.is-staged .intermix-seek-marker.m1 {
        opacity: 0.65;
        height: 9px;
      }
      .intermix-seek-overlay.is-active .intermix-seek-marker.m1,
      .intermix-seek-overlay.is-active .intermix-seek-marker.m2 {
        opacity: 0.95;
        height: 14px;
      }

      /* Subtle Mezzotint Prism Halo on #info-island while blending */
      #info-island { position: relative; }
      #info-island.intermix-live {
        border-color: rgba(255, 255, 255, 0.30) !important;
        box-shadow:
          0 0 0 1px rgba(255, 255, 255, 0.14),
          0 16px 42px rgba(0, 0, 0, 0.60),
          0 0 28px -6px rgba(167, 139, 250, 0.38) !important;
      }
      #intermix-next-art {
        position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
        border-radius: inherit; pointer-events: none; z-index: 12;
        opacity: var(--intermix-p, 0);
        transform: scale(calc(1.14 - (var(--intermix-p, 0) * 0.14)));
        filter: blur(calc((1 - var(--intermix-p, 0)) * 6px));
        will-change: transform, opacity, filter;
      }
    `;
    document.head.appendChild(style);
  }

  function ensureSeekOverlay(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return null;
    let overlay = container.querySelector('.intermix-seek-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'intermix-seek-overlay';
      overlay.innerHTML = `
        <div class="intermix-seek-zone"></div>
        <div class="intermix-seek-marker m1"></div>
        <div class="intermix-seek-marker m2"></div>
      `;
      container.appendChild(overlay);
    }
    return overlay;
  }

  function paintSeekbarVisuals(playheadRatio, opts = {}) {
    const p = Math.max(0, Math.min(1, playheadRatio));
    if (typeof window.__dtunesPaintPlayhead === 'function') {
      window.__dtunesPaintPlayhead(p);
    }
    // Also sync fullscreen seekbar elements
    const fsEdge = document.getElementById('fs-seek-edge-marker');
    const fsViz = document.getElementById('fs-visualizer-canvas');
    const fsOld = document.getElementById('fs-seek-progress');
    const pct = p * 100;
    if (fsEdge) fsEdge.style.left = `${pct}%`;
    if (fsViz) fsViz.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
    if (fsOld) fsOld.style.width = `${pct}%`;

    const mode = opts.mode || 'none'; // 'none' | 'staged' | 'active'
    const pos1 = Math.max(0, Math.min(1, opts.pos1 ?? 0));
    const pos2 = Math.max(pos1, Math.min(1, opts.pos2 ?? 1));
    const zoneOpacity = opts.zoneOpacity !== undefined ? opts.zoneOpacity : (mode === 'active' ? 1 : 0);

    ['seek-bar-container', 'fs-seek-bar-container'].forEach((cid) => {
      const ov = ensureSeekOverlay(cid);
      if (!ov) return;
      ov.classList.toggle('is-staged', mode === 'staged');
      ov.classList.toggle('is-active', mode === 'active');
      const zone = ov.querySelector('.intermix-seek-zone');
      const m1 = ov.querySelector('.intermix-seek-marker.m1');
      const m2 = ov.querySelector('.intermix-seek-marker.m2');
      if (m1) m1.style.left = `${pos1 * 100}%`;
      if (m2) m2.style.left = `${pos2 * 100}%`;
      if (zone) {
        zone.style.left = `${pos1 * 100}%`;
        zone.style.width = `${Math.max(0, (pos2 - pos1) * 100)}%`;
        zone.style.opacity = String(zoneOpacity);
      }
    });
  }

  function clearSeekOverlays() {
    ['seek-bar-container', 'fs-seek-bar-container'].forEach((cid) => {
      const container = document.getElementById(cid);
      const ov = container?.querySelector('.intermix-seek-overlay');
      if (ov) {
        ov.classList.remove('is-staged', 'is-active');
        const zone = ov.querySelector('.intermix-seek-zone');
        if (zone) zone.style.opacity = '0';
      }
    });
  }

  function showStagedMarker(bridge) {
    if (!bridge || !bridge.durationA) return;
    const exitRatioA = Math.max(0.05, Math.min(0.98, bridge.aCutIn / bridge.durationA));
    const endRatioA = Math.min(1.0, (bridge.aCutIn + bridge.overlapDur) / bridge.durationA);
    ['seek-bar-container', 'fs-seek-bar-container'].forEach((cid) => {
      const ov = ensureSeekOverlay(cid);
      if (!ov) return;
      ov.classList.add('is-staged');
      ov.classList.remove('is-active');
      const m1 = ov.querySelector('.intermix-seek-marker.m1');
      const m2 = ov.querySelector('.intermix-seek-marker.m2');
      const zone = ov.querySelector('.intermix-seek-zone');
      if (m1) m1.style.left = `${exitRatioA * 100}%`;
      if (m2) m2.style.left = `${endRatioA * 100}%`;
      if (zone) {
        zone.style.left = `${exitRatioA * 100}%`;
        zone.style.width = `${Math.max(0, (endRatioA - exitRatioA) * 100)}%`;
        zone.style.opacity = '0';
      }
    });
  }

  function startIslandGlow(bridge) {
    const island = document.getElementById('info-island');
    if (island) {
      island.classList.add('intermix-live');
      island.style.setProperty('--intermix-p', '0');
    }
    const artWrap = document.getElementById('album-art-wrapper');
    const nextArtUrl = bridge.trackB?.img || bridge.trackB?.image_url || '';
    if (artWrap && nextArtUrl) {
      let nextArtImg = document.getElementById('intermix-next-art');
      if (!nextArtImg) {
        nextArtImg = document.createElement('img');
        nextArtImg.id = 'intermix-next-art';
        nextArtImg.alt = '';
        artWrap.appendChild(nextArtImg);
      }
      nextArtImg.src = nextArtUrl;
    }
  }

  function stopIslandGlow() {
    const island = document.getElementById('info-island');
    if (island) {
      island.classList.remove('intermix-live');
      island.style.removeProperty('--intermix-p');
    }
    const nextArtImg = document.getElementById('intermix-next-art');
    if (nextArtImg) nextArtImg.remove();
  }

  function updateTimeLabels(currSec, durSec) {
    if (typeof utils === 'undefined' || !utils.formatTime) return;
    const currStr = utils.formatTime(Math.max(0, Math.floor(currSec || 0)));
    const durStr = utils.formatTime(Math.max(0, Math.floor(durSec || 0)));
    const currEl = document.getElementById('seek-current-time');
    const durEl = document.getElementById('seek-duration-time');
    const fsCurr = document.getElementById('fs-curr-time');
    const fsDur = document.getElementById('fs-dur-time');
    if (currEl) currEl.textContent = currStr;
    if (durEl && durSec > 0) durEl.textContent = durStr;
    if (fsCurr) fsCurr.textContent = currStr;
    if (fsDur && durSec > 0) fsDur.textContent = durStr;
  }

  // =========================================================================
  // 5. SEAMLESS AUDIO STREAM HANDOFF CONTROLLER (A -> BRIDGE -> B)
  // =========================================================================
  function advanceStateToTrackB(trackB) {
    const s = window.state;
    if (!s || !trackB) return;
    const targetId = getTrackId(trackB);
    if (Array.isArray(s.userQueue) && s.userQueue.length > 0 && getTrackId(s.userQueue[0]) === targetId) {
      s.userQueue.shift();
    } else if (Array.isArray(s.queue)) {
      if (s.shuffle && Array.isArray(s.shuffledOrder)) {
        const nextShuffleIdx = s.shuffledOrder[s.shufflePointer + 1];
        if (nextShuffleIdx !== undefined && getTrackId(s.queue[nextShuffleIdx]) === targetId) {
          s.shufflePointer += 1;
          s.idx = nextShuffleIdx;
        }
      } else {
        const nextIdx = s.queue.findIndex((t, idx) => idx > (s.idx || 0) && getTrackId(t) === targetId);
        if (nextIdx >= 0) s.idx = nextIdx;
      }
    }
    s.currentTrack = { ...trackB };
    s.nextTrackPreloadId = null;
    s.upNextTriggered = false;
    document.getElementById('queue-wrapper')?.classList.remove('preview-expanded');
    if (window.ui) {
      if (typeof ui.updateMetadata === 'function') ui.updateMetadata(s.currentTrack);
      if (typeof ui.renderQueue === 'function') ui.renderQueue();
      if (typeof ui.updateAlbumCarouselPeeks === 'function') ui.updateAlbumCarouselPeeks();
    }
    if (typeof lyricsManager !== 'undefined' && typeof lyricsManager.fetchLyricsForTrack === 'function') {
      lyricsManager.fetchLyricsForTrack(s.currentTrack);
    }
    if (typeof persist !== 'undefined' && typeof persist.save === 'function') {
      persist.save();
    }
  }

  function startSeekZoomOut(bridge, audioEl) {
    if (intermixState.zoomOutAnim?.rafId) {
      cancelAnimationFrame(intermixState.zoomOutAnim.rafId);
    }
    const startMs = performance.now();
    const durB = Math.max(1, audioEl?.duration || bridge.durationB || 1);
    const entryRatioB = Math.max(0.01, Math.min(0.85, (audioEl?.currentTime || bridge.bStart) / durB));
    const startSpanB = Math.min(0.25, bridge.overlapDur / durB);

    window.__dtunesIntermixSeekControlled = true;

    const tickOut = () => {
      if (window.__dtunesIntermixActive || !audioEl) {
        intermixState.zoomOutAnim = null;
        return;
      }
      const rawT = (performance.now() - startMs) / ZOOM_DURATION_MS;
      const ease = easeOutCubic(rawT);
      const liveDur = Math.max(1, audioEl.duration || durB);
      const liveRatioB = Math.max(0, Math.min(1, (audioEl.currentTime || 0) / liveDur));

      // Glide pos2 from P_ANCHOR_2 (0.86) down to liveRatioB (|-----@-------------------------------|)
      const pos2 = lerp(P_ANCHOR_2, liveRatioB, ease);
      const pos1 = lerp(P_ANCHOR_1, Math.max(0, liveRatioB - startSpanB), ease);
      const zoneOpacity = Math.max(0, 1 - ease * 1.25);

      paintSeekbarVisuals(pos2, {
        mode: ease < 0.98 ? 'active' : 'none',
        pos1,
        pos2,
        zoneOpacity,
      });

      if (rawT < 1) {
        intermixState.zoomOutAnim = { rafId: requestAnimationFrame(tickOut) };
      } else {
        intermixState.zoomOutAnim = null;
        window.__dtunesIntermixSeekControlled = false;
        clearSeekOverlays();
        if (typeof window.__dtunesPaintPlayhead === 'function' && Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
          window.__dtunesPaintPlayhead(audioEl.currentTime / audioEl.duration);
        }
      }
    };
    intermixState.zoomOutAnim = { rafId: requestAnimationFrame(tickOut) };
  }

  function stopActiveSessionNodes(session) {
    if (!session) return;
    if (session.rafId) {
      cancelAnimationFrame(session.rafId);
      session.rafId = null;
    }
    if (session.srcNode) {
      try { session.srcNode.onended = null; session.srcNode.stop(); } catch (_) {}
      try { session.srcNode.disconnect(); } catch (_) {}
      session.srcNode = null;
    }
    if (session.bridgeGain) {
      try { session.bridgeGain.disconnect(); } catch (_) {}
      session.bridgeGain = null;
    }
  }

  function restoreDeckGainImmediately() {
    const bus = getBus();
    const deckGain = bus?.getDeckGain?.();
    const ctx = bus?.getContext?.();
    if (deckGain && ctx) {
      try {
        deckGain.gain.cancelScheduledValues(ctx.currentTime);
        deckGain.gain.setValueAtTime(1.0, ctx.currentTime);
      } catch (_) {}
    }
  }

  function cancelActiveBridge() {
    const session = intermixState.activeSession;
    if (intermixState.zoomOutAnim?.rafId) {
      cancelAnimationFrame(intermixState.zoomOutAnim.rafId);
      intermixState.zoomOutAnim = null;
    }
    if (session) {
      stopActiveSessionNodes(session);
      intermixState.activeSession = null;
    }
    restoreDeckGainImmediately();
    const audioEl = getAudioEl();
    if (audioEl && session?.savedMobileVol !== undefined) {
      audioEl.volume = session.savedMobileVol;
    }
    window.__dtunesIntermixActive = false;
    window.__dtunesIntermixPaused = false;
    window.__dtunesIntermixSeekControlled = false;
    stopIslandGlow();
    clearSeekOverlays();
    intermixState.activeLabel = intermixState.stagedBridge ? 'Ready' : '';
    updateIntermixButtons();
  }

  function startBridgePlaybackNode(session, fromBridgeOffset, ctxStartTime, crossfadeInSec) {
    const { ctx, bus, bridge } = session;
    const inputNode = bus?.getIntermixInput?.() || ctx.destination;
    const src = ctx.createBufferSource();
    src.buffer = bridge.buffer;

    const bGain = ctx.createGain();
    if (crossfadeInSec > 0) {
      bGain.gain.setValueAtTime(0.0001, ctxStartTime);
      bGain.gain.linearRampToValueAtTime(1.0, ctxStartTime + crossfadeInSec);
    } else {
      bGain.gain.setValueAtTime(1.0, ctxStartTime);
    }

    src.connect(bGain);
    bGain.connect(inputNode);

    session.srcNode = src;
    session.bridgeGain = bGain;
    session.ctxOrigin = ctxStartTime - fromBridgeOffset;

    src.start(ctxStartTime, Math.max(0, Math.min(bridge.buffer.duration - 0.05, fromBridgeOffset)));
    return { src, bGain };
  }

  async function launchIntermixBridge(bridge, audioEl) {
    if (!bridge || bridge.started) return;
    bridge.started = true;

    const bus = getBus();
    const ctx = bus ? bus.ensureContext() : getDecodeContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try { await ctx.resume(); } catch (_) {}
    }

    // Cancel any leftover zoom-out animation
    if (intermixState.zoomOutAnim?.rafId) {
      cancelAnimationFrame(intermixState.zoomOutAnim.rafId);
      intermixState.zoomOutAnim = null;
    }

    const deckGain = bus?.getDeckGain?.() || null;
    const isUnified = Boolean(bus?.isUnifiedDesktopBus?.() && deckGain);
    const savedMobileVol = audioEl ? audioEl.volume : 1;
    if (bus && typeof bus.setVolume === 'function') {
      bus.setVolume(savedMobileVol);
    }

    // Compute exact sample-continuous start offset relative to audio.currentTime
    const nowAudio = audioEl ? audioEl.currentTime : bridge.triggerTimeA;
    const deltaToTrigger = bridge.triggerTimeA - nowAudio;
    let leadInSec = 0.012;
    let initialOffset = 0;
    if (deltaToTrigger > 0.012) {
      leadInSec = Math.min(0.15, deltaToTrigger);
      initialOffset = 0;
    } else {
      initialOffset = Math.max(0, Math.min(bridge.prePad + 0.4, -deltaToTrigger + leadInSec));
    }

    const ctxStart = ctx.currentTime + leadInSec;
    const xfadeIn = 0.045;

    const session = {
      bridge,
      ctx,
      bus,
      deckGain,
      isUnified,
      savedMobileVol,
      srcNode: null,
      bridgeGain: null,
      ctxOrigin: ctxStart - initialOffset,
      paused: false,
      pausedOffset: 0,
      zoomStartMs: performance.now(),
      swappedMetadata: false,
      audioBPreloading: false,
      audioBReady: false,
      audioBSyncing: false,
      handoffCompleted: false,
      rafId: null,
    };
    intermixState.activeSession = session;
    window.__dtunesIntermixActive = true;
    window.__dtunesIntermixPaused = false;
    window.__dtunesIntermixSeekControlled = true;

    // 1. Start the Intermix Bridge into the unified EQ bus with 45ms equal-power fade-in
    startBridgePlaybackNode(session, initialOffset, ctxStart, xfadeIn);

    // 2. Simultaneously crossfade Deck A (<audio>) down to 0 over the exact same 45ms
    if (isUnified && deckGain) {
      deckGain.gain.cancelScheduledValues(ctxStart);
      deckGain.gain.setValueAtTime(1.0, ctxStart);
      deckGain.gain.linearRampToValueAtTime(0.0, ctxStart + xfadeIn);
    } else if (audioEl) {
      // Smooth volume ramp fallback on mobile
      const rampStart = performance.now() + leadInSec * 1000;
      const rampDown = () => {
        if (intermixState.activeSession !== session) return;
        const t = (performance.now() - rampStart) / (xfadeIn * 1000);
        if (t < 1) {
          audioEl.volume = Math.max(0, savedMobileVol * (1 - Math.max(0, t)));
          requestAnimationFrame(rampDown);
        } else {
          audioEl.volume = 0;
        }
      };
      requestAnimationFrame(rampDown);
    }

    // 3. Once Deck A is completely silent (70ms after ctxStart), silently pause & preload Track B onto <audio>
    setTimeout(async () => {
      if (intermixState.activeSession !== session || session.handoffCompleted) return;
      if (audioEl) {
        try { audioEl.pause(); } catch (_) {}
      }
      session.audioBPreloading = true;
      const urlB = await resolvePlayableUrl(bridge.trackB);
      if (intermixState.activeSession !== session || !urlB || !audioEl) return;
      audioEl.crossOrigin = 'anonymous';
      audioEl.preload = 'auto';
      audioEl.src = urlB;
      audioEl.load();
      const markReady = () => { session.audioBReady = true; };
      if (audioEl.readyState >= 2) {
        session.audioBReady = true;
      } else {
        audioEl.addEventListener('canplay', markReady, { once: true });
        audioEl.addEventListener('loadeddata', markReady, { once: true });
      }
    }, Math.round((leadInSec + xfadeIn + 0.025) * 1000));

    intermixState.activeLabel = `${bridge.overlapBars}B Mix`;
    updateIntermixButtons();
    startIslandGlow(bridge);
    if (typeof viz !== 'undefined' && viz.start) viz.start();

    // 4. Precision rAF loop: drives the scaling seekbar, midpoint metadata swap, and zero-cut Track B handoff
    const exitRatioA = Math.max(0.05, Math.min(0.97, bridge.aCutIn / Math.max(1, bridge.durationA)));
    const endRatioA = Math.min(1.0, (bridge.aCutIn + bridge.overlapDur) / Math.max(1, bridge.durationA));
    const island = document.getElementById('info-island');

    const finishHandoffToTrackB = (liveElapsed) => {
      if (session.handoffCompleted || intermixState.activeSession !== session) return;
      session.handoffCompleted = true;

      const xfadeOut = 0.060;
      const nowCtx = ctx.currentTime;

      // Crossfade Bridge -> Deck (<audio> already playing Track B in phase!)
      if (session.bridgeGain) {
        session.bridgeGain.gain.cancelScheduledValues(nowCtx);
        session.bridgeGain.gain.setValueAtTime(1.0, nowCtx);
        session.bridgeGain.gain.linearRampToValueAtTime(0.0, nowCtx + xfadeOut);
      }
      if (session.isUnified && session.deckGain) {
        session.deckGain.gain.cancelScheduledValues(nowCtx);
        session.deckGain.gain.setValueAtTime(0.0, nowCtx);
        session.deckGain.gain.linearRampToValueAtTime(1.0, nowCtx + xfadeOut);
      } else if (audioEl) {
        const rampStart = performance.now();
        const rampUp = () => {
          const t = (performance.now() - rampStart) / (xfadeOut * 1000);
          if (t < 1) {
            audioEl.volume = Math.min(session.savedMobileVol, session.savedMobileVol * t);
            requestAnimationFrame(rampUp);
          } else {
            audioEl.volume = session.savedMobileVol;
          }
        };
        requestAnimationFrame(rampUp);
      }

      if (!session.swappedMetadata) {
        session.swappedMetadata = true;
        advanceStateToTrackB(bridge.trackB);
      }

      // Sync seekBar max & duration display to Track B
      const sb = document.getElementById('seek-bar');
      const durB = (audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0) ? audioEl.duration : bridge.durationB;
      if (sb && durB > 0) {
        sb.max = durB;
        sb.value = audioEl ? audioEl.currentTime : getTrackBTimeAtBridgeElapsed(bridge, liveElapsed);
      }
      updateTimeLabels(audioEl ? audioEl.currentTime : 0, durB);

      setTimeout(() => {
        stopActiveSessionNodes(session);
        if (intermixState.activeSession === session) {
          intermixState.activeSession = null;
        }
        restoreDeckGainImmediately();
        window.__dtunesIntermixActive = false;
        window.__dtunesIntermixPaused = false;
        stopIslandGlow();
        intermixState.stagedBridge = null;
        intermixState.stagingPairKey = null;
        intermixState.activeLabel = '';
        updateIntermixButtons();

        // Trigger smooth scale-back of seekbar from [1 .. 2] -> |-----@-------------------------------|
        startSeekZoomOut(bridge, audioEl);

        // Immediately prime the NEXT song in queue so Track B -> Track C is ready seamlessly!
        const nextTrack = (window.state?.userQueue && window.state.userQueue[0])
          || (window.state?.queue && window.state.queue[(window.state.idx || 0) + 1])
          || null;
        if (nextTrack && window.state?.currentTrack) {
          prepareNextTrack(window.state.currentTrack, nextTrack);
        }
      }, Math.round((xfadeOut + 0.035) * 1000));
    };

    const startSyncingAudioB = async () => {
      if (session.audioBSyncing || session.handoffCompleted || !audioEl) return;
      session.audioBSyncing = true;
      try {
        const liveElapsed = ctx.currentTime - session.ctxOrigin;
        const targetB = getTrackBTimeAtBridgeElapsed(bridge, liveElapsed + 0.04);
        audioEl.currentTime = Math.max(0, Math.min((audioEl.duration || bridge.durationB) - 0.5, targetB));
        await audioEl.play();

        // Wait 2 animation frames for <audio> playback clock to stabilize, then micro-align
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        if (intermixState.activeSession !== session || session.handoffCompleted) return;

        const checkElapsed = ctx.currentTime - session.ctxOrigin;
        const expectedB = getTrackBTimeAtBridgeElapsed(bridge, checkElapsed);
        const drift = Math.abs((audioEl.currentTime || 0) - expectedB);
        if (drift > 0.045 && checkElapsed < bridge.buffer.duration - 0.5) {
          audioEl.currentTime = Math.max(0, getTrackBTimeAtBridgeElapsed(bridge, ctx.currentTime - session.ctxOrigin + 0.025));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }
        if (intermixState.activeSession !== session || session.handoffCompleted) return;
        finishHandoffToTrackB(ctx.currentTime - session.ctxOrigin);
      } catch (_) {
        session.audioBSyncing = false;
      }
    };

    const tickBridge = () => {
      if (intermixState.activeSession !== session || session.handoffCompleted) return;
      if (session.paused) {
        session.rafId = requestAnimationFrame(tickBridge);
        return;
      }

      const elapsed = Math.max(0, ctx.currentTime - session.ctxOrigin);
      const bridgeNorm = Math.max(0, Math.min(1, (elapsed - bridge.tStart) / Math.max(0.1, bridge.handoffTargetSec - bridge.tStart)));

      // Smoothly scale seekbar:
      // Normal |--------------------------------@----|  ->  Scaled |-----1---@---------------------2-----|
      const zoomEase = easeOutCubic((performance.now() - session.zoomStartMs) / ZOOM_DURATION_MS);
      const pos1 = lerp(exitRatioA, P_ANCHOR_1, zoomEase);
      const pos2 = lerp(endRatioA, P_ANCHOR_2, zoomEase);
      const playheadPos = pos1 + bridgeNorm * (pos2 - pos1);

      paintSeekbarVisuals(playheadPos, {
        mode: 'active',
        pos1,
        pos2,
        zoneOpacity: Math.min(1, zoomEase * 1.15),
      });

      if (island) {
        const artP = Math.max(0, Math.min(1, (elapsed - bridge.tStart) / Math.max(0.2, bridge.overlapDur)));
        island.style.setProperty('--intermix-p', artP.toFixed(4));
      }

      // Swap Track A -> Track B metadata right at midpoint (tSwap) so UI transitions seamlessly
      if (!session.swappedMetadata && elapsed >= bridge.tSwap) {
        session.swappedMetadata = true;
        advanceStateToTrackB(bridge.trackB);
      }

      // Keep time labels alive and meaningful during the transition
      if (!session.swappedMetadata) {
        updateTimeLabels(bridge.triggerTimeA + elapsed, bridge.durationA);
      } else {
        updateTimeLabels(getTrackBTimeAtBridgeElapsed(bridge, elapsed), bridge.durationB);
      }

      // Trigger zero-cut Track B handoff once we reach handoffTargetSec (or fallback near buffer end)
      if (!session.audioBSyncing && elapsed >= bridge.handoffTargetSec && (session.audioBReady || elapsed >= bridge.buffer.duration - 0.6)) {
        startSyncingAudioB();
      } else if (elapsed >= bridge.buffer.duration - 0.12 && !session.handoffCompleted) {
        // Hard safety fallback if Track B failed to preload in time
        cancelActiveBridge();
        if (window.player && typeof window.player.playDirect === 'function') {
          advanceStateToTrackB(bridge.trackB);
          window.player.playDirect(bridge.trackB);
        }
        return;
      }

      session.rafId = requestAnimationFrame(tickBridge);
    };

    session.rafId = requestAnimationFrame(tickBridge);
  }

  // =========================================================================
  // 6. PRECISION SCHEDULER, PAUSE/RESUME & SEEK DURING BRIDGE
  // =========================================================================
  function startPrecisionScheduler() {
    if (intermixState.schedulerRafId !== null) return;
    const poll = () => {
      intermixState.schedulerRafId = null;
      const bridge = intermixState.stagedBridge;
      if (!intermixState.enabled || !bridge || bridge.started || window.__dtunesIntermixActive) return;
      if (window.cueDJ?.state?.active) return;

      const audioEl = getAudioEl();
      const curTrackId = getTrackId(window.state?.currentTrack);
      if (!audioEl || curTrackId !== bridge.trackAId) return;

      if (!audioEl.paused && !audioEl.ended && Number.isFinite(audioEl.currentTime)) {
        const remainingToTrigger = bridge.triggerTimeA - audioEl.currentTime;
        // Fire right on time (within 60ms lookahead) without falsely triggering if user scrubbed way past
        if (remainingToTrigger <= 0.06 && remainingToTrigger > -1.2) {
          launchIntermixBridge(bridge, audioEl);
          return;
        }
      }
      intermixState.schedulerRafId = requestAnimationFrame(poll);
    };
    intermixState.schedulerRafId = requestAnimationFrame(poll);
  }

  function stopPrecisionScheduler() {
    if (intermixState.schedulerRafId !== null) {
      cancelAnimationFrame(intermixState.schedulerRafId);
      intermixState.schedulerRafId = null;
    }
  }

  function pauseBridge() {
    const session = intermixState.activeSession;
    if (!session || session.paused) return false;
    session.paused = true;
    session.pausedOffset = Math.max(0, session.ctx.currentTime - session.ctxOrigin);
    if (session.srcNode) {
      try { session.srcNode.stop(); } catch (_) {}
      try { session.srcNode.disconnect(); } catch (_) {}
      session.srcNode = null;
    }
    if (session.bridgeGain) {
      try { session.bridgeGain.disconnect(); } catch (_) {}
      session.bridgeGain = null;
    }
    window.__dtunesIntermixPaused = true;
    if (window.state) window.state.playing = false;
    if (window.ui?.updatePlayBtn) window.ui.updatePlayBtn();
    if (typeof viz !== 'undefined' && viz.drawStatic) viz.drawStatic();
    return true;
  }

  async function resumeBridge() {
    const session = intermixState.activeSession;
    if (!session || !session.paused) return false;
    if (session.ctx.state === 'suspended') {
      try { await session.ctx.resume(); } catch (_) {}
    }
    session.paused = false;
    window.__dtunesIntermixPaused = false;
    startBridgePlaybackNode(session, session.pausedOffset, session.ctx.currentTime + 0.01, 0.02);
    if (window.state) window.state.playing = true;
    if (window.ui?.updatePlayBtn) window.ui.updatePlayBtn();
    if (typeof viz !== 'undefined' && viz.start) viz.start();
    return true;
  }

  function handleSeekRatio(ratio) {
    const session = intermixState.activeSession;
    if (!session) return false;
    const r = Math.max(0, Math.min(1, ratio));
    const { bridge } = session;

    if (r >= P_ANCHOR_1 && r <= P_ANCHOR_2) {
      // Scrub directly inside the expanded Intermix bridge [1 .. 2]
      const norm = (r - P_ANCHOR_1) / (P_ANCHOR_2 - P_ANCHOR_1);
      const targetOffset = bridge.tStart + norm * Math.max(0.1, bridge.handoffTargetSec - bridge.tStart);
      if (session.srcNode) {
        try { session.srcNode.stop(); } catch (_) {}
        try { session.srcNode.disconnect(); } catch (_) {}
        session.srcNode = null;
      }
      if (session.bridgeGain) {
        try { session.bridgeGain.disconnect(); } catch (_) {}
        session.bridgeGain = null;
      }
      session.pausedOffset = targetOffset;
      if (!session.paused) {
        startBridgePlaybackNode(session, targetOffset, session.ctx.currentTime + 0.01, 0.015);
      }
      return true;
    }

    // Seeking past 2 -> jump immediately into Track B
    if (r > P_ANCHOR_2) {
      const targetB = getTrackBTimeAtBridgeElapsed(bridge, bridge.handoffTargetSec);
      const trackB = bridge.trackB;
      cancelActiveBridge();
      advanceStateToTrackB(trackB);
      if (window.player && typeof window.player.playDirect === 'function') {
        window.player.playDirect(trackB);
        const audioEl = getAudioEl();
        if (audioEl && targetB > 0.2) {
          audioEl.addEventListener('loadedmetadata', () => {
            try { audioEl.currentTime = targetB; } catch (_) {}
          }, { once: true });
        }
      }
      return true;
    }

    // Seeking before 1 -> cancel bridge and jump back into Track A
    const trackA = bridge.trackA;
    const targetA = Math.max(0, (r / P_ANCHOR_1) * bridge.aCutIn);
    cancelActiveBridge();
    if (window.player && typeof window.player.playDirect === 'function') {
      window.player.playDirect(trackA);
      const audioEl = getAudioEl();
      if (audioEl && targetA > 0.2) {
        audioEl.addEventListener('loadedmetadata', () => {
          try { audioEl.currentTime = targetA; } catch (_) {}
        }, { once: true });
      }
    }
    return true;
  }

  // =========================================================================
  // 7. PUBLIC API & QUEUE BUTTON MOUNTING
  // =========================================================================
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

  async function prepareNextTrack(trackA, trackB) {
    if (!intermixState.enabled || window.cueDJ?.state?.active) return null;
    if (!trackA || !trackB) return null;
    const idA = getTrackId(trackA);
    const idB = getTrackId(trackB);
    if (!idA || !idB || idA === idB) return null;

    const pairKey = `${idA}::${idB}`;
    if (intermixState.stagingPairKey === pairKey && intermixState.stagedBridge) {
      showStagedMarker(intermixState.stagedBridge);
      startPrecisionScheduler();
      return intermixState.stagedBridge;
    }

    intermixState.stagingPairKey = pairKey;
    intermixState.stagedBridge = null;
    intermixState.activeLabel = 'Analyzing...';
    updateIntermixButtons();

    try {
      const [bufA, bufB] = await Promise.all([fetchAndDecode(trackA), fetchAndDecode(trackB)]);
      if (!bufA || !bufB || intermixState.stagingPairKey !== pairKey) {
        if (intermixState.stagingPairKey === pairKey) {
          intermixState.activeLabel = '';
          updateIntermixButtons();
        }
        return null;
      }
      const bridge = await renderIntermixBridge(bufA, bufB, trackA, trackB);
      if (bridge && intermixState.stagingPairKey === pairKey) {
        intermixState.stagedBridge = bridge;
        intermixState.activeLabel = `${bridge.overlapBars}B Ready`;
        updateIntermixButtons();
        showStagedMarker(bridge);
        startPrecisionScheduler();
        return bridge;
      }
    } catch (err) {
      console.warn('[Intermix] Bridge staging failed:', err);
    }

    if (intermixState.stagingPairKey === pairKey) {
      intermixState.activeLabel = '';
      updateIntermixButtons();
    }
    return null;
  }

  function setEnabled(nextVal) {
    intermixState.enabled = Boolean(nextVal);
    try { localStorage.setItem(STORAGE_KEY, intermixState.enabled ? '1' : '0'); } catch (_) {}
    if (!intermixState.enabled) {
      stopPrecisionScheduler();
      cancelActiveBridge();
      intermixState.stagedBridge = null;
      intermixState.stagingPairKey = null;
      intermixState.activeLabel = '';
      clearSeekOverlays();
    } else if (window.state?.currentTrack) {
      const s = window.state;
      const nextTrack = (s.userQueue && s.userQueue[0]) || (s.queue && s.queue[(s.idx || 0) + 1]) || null;
      if (nextTrack) prepareNextTrack(s.currentTrack, nextTrack);
    }
    updateIntermixButtons();
    if (window.ui?.showToast) {
      window.ui.showToast(intermixState.enabled ? 'Intermix enabled' : 'Intermix turned off');
    }
  }

  function mountIntermixUI() {
    injectIntermixStyles();
    const queueTabs = document.getElementById('queue-tabs');
    if (queueTabs && !queueTabs.querySelector('.queue-intermix-btn')) {
      const qBtn = document.createElement('button');
      qBtn.type = 'button';
      qBtn.className = 'queue-intermix-btn dtunes-intermix-toggle';
      qBtn.title = 'Toggle D\'Tunes Intermix seamless transitions';
      qBtn.innerHTML = '<span class="intermix-label">Intermix</span>';
      qBtn.addEventListener('click', () => setEnabled(!intermixState.enabled));
      queueTabs.appendChild(qBtn);
    }
    updateIntermixButtons();
  }

  window.intermixEngine = {
    state: intermixState,
    setEnabled,
    toggle: () => setEnabled(!intermixState.enabled),
    prepareNextTrack,
    cancelActiveBridge,
    pauseBridge,
    resumeBridge,
    isActive: () => Boolean(window.__dtunesIntermixActive),
    isPaused: () => Boolean(window.__dtunesIntermixPaused),
    handleSeekRatio,
    updateButtons: updateIntermixButtons,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountIntermixUI, { once: true });
  } else {
    mountIntermixUI();
  }
})();
