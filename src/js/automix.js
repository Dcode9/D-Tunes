// =========================================================================
// D'TUNES AUTOMIX / INTERMIX ENGINE
// - Precision 5.8ms beat/bar/key & smart outro/intro analyzer
// - Dual-lane OfflineAudioContext Intermix bridge (160Hz sub swap, 2500Hz vocal pocket,
//   27% stereo shimmer halo, 11% scale pitch morph, micro-phase lock, smart 2/4/6/8 bars)
// - Unified EQ Bus integration (Track A -> Bridge -> Track B all flow through the exact
//   same preAmpGain -> 10-band EQ -> masterLimiter -> analyser chain)
// - Sample-accurate equal-power zero-cut handoffs (A -> Bridge and Bridge -> B)
// - Scaling Seekbar visual engine:
//     Normal A:   |--------------------------------@----|
//     Transition: |-----1---@---------------------2-----|
//     Normal B:   |-----@-------------------------------|
// =========================================================================
(function initDTunesAutomix() {
    'use strict';

    const SR = 44100;
    const SHIMMER_LOCKED = 0.27;     // Locked 27%
    const SCALE_MORPH_LOCKED = 0.11; // Locked 11%
    const BEAT_LOCK_MAX_PCT = 10.0;  // Hidden Auto Gate (<=10% + 0.5x/2x fold)
    const VOCAL_POCKET_HZ = 2500;    // Hidden Strict Vocal Pocket

    const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
    const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

    // Scaling seekbar geometry constants
    const MARKER_1_ZOOMED = 0.15;    // Position of "1" (Track A -> Transition) when scaled
    const MARKER_2_ZOOMED = 0.85;    // Position of "2" (Transition -> Track B) when scaled
    const ZOOM_IN_MS = 650;          // Smooth scale-in duration
    const ZOOM_OUT_MS = 680;         // Smooth scale-out duration
    const SPLICE_IN_XFADE_SEC = 0.065;   // 65ms equal-power splice A -> Bridge
    const SPLICE_OUT_XFADE_SEC = 0.120;  // 120ms equal-power splice Bridge -> B
    const TRACK_B_PRECUE_LEAD_SEC = 0.45; // Start Track B silently 450ms early to lock clock
    const PREPARE_LEAD_SEC = 38;     // Begin background prep when within 38s of exit (or early)
    const CACHE_MAX_ENTRIES = 4;     // Bounded LRU cache for decoded buffers & analyses
    const STORAGE_KEY = 'dtunes_automix_enabled';

    function readEnabledPref() {
        try {
            const raw = (typeof safeStorage !== 'undefined' && safeStorage.get)
                ? safeStorage.get(STORAGE_KEY)
                : localStorage.getItem(STORAGE_KEY);
            if (raw === null || raw === undefined || raw === '') return true;
            return raw === 'true' || raw === '1';
        } catch (_) {
            return true;
        }
    }

    function writeEnabledPref(val) {
        try {
            const s = val ? 'true' : 'false';
            if (typeof safeStorage !== 'undefined' && safeStorage.set) safeStorage.set(STORAGE_KEY, s);
            else localStorage.setItem(STORAGE_KEY, s);
        } catch (_) {}
    }

    function median(arr) {
        if (!arr.length) return 0;
        const s = Array.from(arr).sort((a, b) => a - b);
        const m = s.length >> 1;
        return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
    }

    function clamp01(v) {
        return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
    }

    function lerp(a, b, t) {
        return a + (b - a) * t;
    }

    function easeInOutCubic(t) {
        const x = clamp01(t);
        return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    }

    // Equal-power cosine crossfade curve generator (0 -> 1 or 1 -> 0)
    function makeEqualPowerCurve(fadeIn, steps = 64) {
        const curve = new Float32Array(steps);
        for (let i = 0; i < steps; i++) {
            const u = i / (steps - 1);
            curve[i] = fadeIn ? Math.sin(u * Math.PI * 0.5) : Math.cos(u * Math.PI * 0.5);
        }
        return curve;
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

        // Multi-harmonic comb autocorrelation + parabolic peak interpolation
        const fStart = Math.floor(nFrames * 0.08);
        const fEnd = Math.min(nFrames, fStart + Math.floor(frameRate * 110));
        const minLag = Math.max(8, Math.floor(frameRate * 60 / 175));
        const maxLag = Math.min(Math.floor((fEnd - fStart) / 3), Math.ceil(frameRate * 60 / 68));

        const acf = new Float64Array(Math.max(1, maxLag + 3));
        for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
            if (lag < 1 || lag >= acf.length) continue;
            let sum = 0;
            const limit = fEnd - lag;
            for (let i = fStart; i < limit; i++) sum += cleanFlux[i] * cleanFlux[i + lag];
            acf[lag] = sum / Math.max(1, limit - fStart);
        }

        let bestLag = Math.round(frameRate * 0.5), bestScore = -1;
        const combScores = new Float64Array(Math.max(1, maxLag + 3));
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

        // Fine phase lock + 2-pass linear regression tempo refinement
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

        // Locally transient-anchored beat array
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

        // 4-Beat Kick (1/3) vs Snare (2/4) downbeat phase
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

        // Body-referenced Smart Outro & Smart Intro detection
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

        // 12-Bin Goertzel Chroma Key detection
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

    function makeSoftCeilingCurve() {
        // Unity linear below 0.88, soft tanh knee approaching -0.8 dBFS ceiling
        // Keeps dry Track A lead-in and dry Track B tail-out at exact 1:1 gain with live <audio>!
        const n = 4096, curve = new Float32Array(n);
        const ceiling = Math.pow(10, -0.8 / 20); // ~0.912
        const knee = 0.80;
        for (let i = 0; i < n; i++) {
            const x = (i * 2) / (n - 1) - 1;
            const ax = Math.abs(x);
            if (ax <= knee) {
                curve[i] = x;
            } else {
                const over = ax - knee;
                const range = Math.max(0.01, ceiling - knee);
                const compressed = knee + range * Math.tanh(over / range);
                curve[i] = x < 0 ? -compressed : compressed;
            }
        }
        return curve;
    }

    // Exact integral of Track B's playback position at any bridge timestamp t
    function createTrackBPositionMapper(bStart, preSec, overlapDur, tempoRatioB, beatLocked, totalDur) {
        const tEnd = preSec + overlapDur;
        const hasTempoGlide = beatLocked && Math.abs(tempoRatioB - 1.0) > 0.0005;
        const tGlideEnd = hasTempoGlide ? Math.min(totalDur, tEnd + 2.2) : tEnd;
        const glideDur = Math.max(0, tGlideEnd - tEnd);

        return function bPosAt(bridgeSec) {
            if (bridgeSec <= preSec) return bStart;
            if (bridgeSec <= tEnd) {
                return bStart + (bridgeSec - preSec) * tempoRatioB;
            }
            const posAtEnd = bStart + overlapDur * tempoRatioB;
            if (bridgeSec <= tGlideEnd && glideDur > 0) {
                const dt = bridgeSec - tEnd;
                const rateAtDt = tempoRatioB + (1.0 - tempoRatioB) * (dt / glideDur);
                return posAtEnd + 0.5 * (tempoRatioB + rateAtDt) * dt;
            }
            const posAtGlideEnd = posAtEnd + (glideDur > 0 ? 0.5 * (tempoRatioB + 1.0) * glideDur : 0);
            return posAtGlideEnd + Math.max(0, bridgeSec - tGlideEnd);
        };
    }

    // =========================================================================
    // 2. PRECISION INTERMIX BRIDGE RENDERER (UNITY-GAIN DRY EDGES + EXACT DSP)
    // =========================================================================
    async function renderIntermixBridge(bufA, a, bufB, b) {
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
        const overlapDur = overlapBars * 4 * a.beatSec;

        if (aCutIn < 2.0 || overlapDur < 1.5 || b.duration < overlapDur + 4.0) return null;

        const beatLocked = tempoMatch.deltaPct <= BEAT_LOCK_MAX_PCT;
        const tempoRatioB = beatLocked ? tempoMatch.ratio : 1.0;

        const micro = beatLocked
            ? computeMicroPhaseLock(a, b, aCutIn, rawBStart, overlapDur, tempoRatioB)
            : { offsetSec: 0, offsetMs: 0, confidence: 0 };
        const bStart = Math.max(0, rawBStart + micro.offsetSec);

        // Short dry lead-in (2.0s) & dry tail-out (3.2s) so splices happen strictly in dry
        // single-track audio with exact unity gain and zero loudness/phase discontinuity
        const preSec = Math.min(2.0, Math.max(0.6, aCutIn - 0.5));
        const postSec = Math.min(3.4, Math.max(2.6, b.duration - (bStart + overlapDur) - 2.0));
        const totalDur = preSec + overlapDur + postSec;
        const handoffInSec = Math.max(0, aCutIn - preSec);

        const effectiveSemis = computeScaleMorphSemitones(a.key, b.key) * SCALE_MORPH_LOCKED;
        const semiToRatio = (st) => Math.pow(2, st / 12);

        const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (!OfflineCtx) return null;
        const renderSr = (typeof audioContext !== 'undefined' && audioContext && audioContext.sampleRate)
            ? audioContext.sampleRate
            : SR;
        const offCtx = new OfflineCtx(2, Math.ceil(totalDur * renderSr), renderSr);
        const shimmerIR = buildShimmerImpulse(offCtx, 2.0);

        // Unity gain at dry edges (0..preSec and tEnd+1.5..totalDur), gentle 0.95 headroom
        // dip only across the summed A+B+Shimmer overlap window -> ZERO loudness step at splices!
        const masterGain = offCtx.createGain();
        const tSwap = preSec + overlapDur * 0.50;
        const tEnd = preSec + overlapDur;
        masterGain.gain.setValueAtTime(1.0, 0);
        masterGain.gain.setValueAtTime(1.0, preSec);
        masterGain.gain.linearRampToValueAtTime(0.95, tSwap);
        masterGain.gain.linearRampToValueAtTime(1.0, Math.min(totalDur, tEnd + 1.2));

        const shaper = offCtx.createWaveShaper();
        shaper.curve = makeSoftCeilingCurve();
        masterGain.connect(shaper);
        shaper.connect(offCtx.destination);

        // TRACK A — Sub/Kick (<160 Hz)
        const srcABeat = offCtx.createBufferSource();
        srcABeat.buffer = bufA;
        const filtASub = offCtx.createBiquadFilter();
        filtASub.type = 'lowpass'; filtASub.frequency.value = 160; filtASub.Q.value = 0.707;
        const gainABeat = offCtx.createGain();
        gainABeat.gain.setValueAtTime(1.0, 0);
        gainABeat.gain.setValueAtTime(1.0, preSec);
        if (beatLocked) {
            gainABeat.gain.setValueAtTime(1.0, tSwap - 0.03);
            gainABeat.gain.linearRampToValueAtTime(0.0, tSwap + 0.02);
        } else {
            gainABeat.gain.linearRampToValueAtTime(0.0, preSec + overlapDur * 0.35);
        }
        srcABeat.connect(filtASub); filtASub.connect(gainABeat); gainABeat.connect(masterGain);
        srcABeat.start(0, handoffInSec, preSec + overlapDur + 0.25);

        // TRACK A — Dry Mid/High Lead (>160 Hz, Strict Vocal Pocket)
        const srcALead = offCtx.createBufferSource();
        srcALead.buffer = bufA;
        const filtALead = offCtx.createBiquadFilter();
        filtALead.type = 'highpass'; filtALead.frequency.value = 160; filtALead.Q.value = 0.707;
        const filtAPocket = offCtx.createBiquadFilter();
        filtAPocket.type = 'lowpass';
        filtAPocket.frequency.setValueAtTime(18000, 0);
        filtAPocket.frequency.setValueAtTime(18000, preSec);
        filtAPocket.frequency.exponentialRampToValueAtTime(VOCAL_POCKET_HZ, tSwap);
        filtAPocket.frequency.exponentialRampToValueAtTime(1400, tEnd);
        const gainADry = offCtx.createGain();
        gainADry.gain.setValueAtTime(1.0, 0);
        gainADry.gain.setValueAtTime(1.0, preSec);
        gainADry.gain.linearRampToValueAtTime(0.54, tSwap);
        gainADry.gain.linearRampToValueAtTime(0.0, tEnd);
        srcALead.connect(filtALead); filtALead.connect(filtAPocket); filtAPocket.connect(gainADry); gainADry.connect(masterGain);
        srcALead.start(0, handoffInSec, preSec + overlapDur + 0.25);

        // TRACK A — Locked 27% Shimmer Halo + Locked 11% Scale Pitch Morph (wet-only)
        const srcAWet = offCtx.createBufferSource();
        srcAWet.buffer = bufA;
        srcAWet.playbackRate.setValueAtTime(1.0, 0);
        if (Math.abs(effectiveSemis) > 0.02) {
            srcAWet.playbackRate.setValueAtTime(1.0, preSec);
            srcAWet.playbackRate.linearRampToValueAtTime(semiToRatio(effectiveSemis), tEnd);
        }
        const hpW = offCtx.createBiquadFilter(); hpW.type = 'highpass'; hpW.frequency.value = 280;
        const lpW = offCtx.createBiquadFilter(); lpW.type = 'lowpass'; lpW.frequency.value = 4200;
        const convA = offCtx.createConvolver(); convA.buffer = shimmerIR;
        const gainAWet = offCtx.createGain();
        const peakWet = SHIMMER_LOCKED * 0.65;
        gainAWet.gain.setValueAtTime(0.0, 0);
        gainAWet.gain.setValueAtTime(0.0, preSec);
        gainAWet.gain.linearRampToValueAtTime(peakWet, tSwap);
        gainAWet.gain.linearRampToValueAtTime(peakWet * 0.28, tEnd);
        gainAWet.gain.linearRampToValueAtTime(0.0, Math.min(totalDur, tEnd + 1.0));
        srcAWet.connect(hpW); hpW.connect(lpW); lpW.connect(convA); convA.connect(gainAWet); gainAWet.connect(masterGain);
        srcAWet.start(0, handoffInSec, preSec + overlapDur + 0.4);

        // TRACK B — Single Sample-Locked Clock across Sub & Lead!
        const mkSrcBLocked = () => {
            const s = offCtx.createBufferSource();
            s.buffer = bufB;
            s.playbackRate.setValueAtTime(tempoRatioB, preSec);
            if (beatLocked && Math.abs(tempoRatioB - 1.0) > 0.0005) {
                s.playbackRate.setValueAtTime(tempoRatioB, tEnd);
                s.playbackRate.linearRampToValueAtTime(1.0, Math.min(totalDur, tEnd + 2.2));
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
            gainBBeat.gain.setValueAtTime(0.0, tSwap - 0.03);
            gainBBeat.gain.linearRampToValueAtTime(1.0, tSwap + 0.02);
        } else {
            gainBBeat.gain.setValueAtTime(0.0, preSec + overlapDur * 0.35);
            gainBBeat.gain.linearRampToValueAtTime(1.0, preSec + overlapDur * 0.65);
        }
        srcBBeat.connect(filtBSub); filtBSub.connect(gainBBeat); gainBBeat.connect(masterGain);
        srcBBeat.start(preSec, bStart, maxReadB);

        const srcBLead = mkSrcBLocked();
        const filtBLead = offCtx.createBiquadFilter();
        filtBLead.type = 'highpass'; filtBLead.frequency.value = 160; filtBLead.Q.value = 0.707;
        const gainBLead = offCtx.createGain();
        gainBLead.gain.setValueAtTime(0.0, 0);
        gainBLead.gain.setValueAtTime(0.0, preSec);
        gainBLead.gain.linearRampToValueAtTime(0.62, tSwap);
        gainBLead.gain.linearRampToValueAtTime(1.0, tEnd);
        srcBLead.connect(filtBLead); filtBLead.connect(gainBLead); gainBLead.connect(masterGain);
        srcBLead.start(preSec, bStart, maxReadB);

        const rendered = await offCtx.startRendering();
        const bPosAt = createTrackBPositionMapper(bStart, preSec, overlapDur, tempoRatioB, beatLocked, rendered.duration);

        return {
            rendered,
            aCutIn,
            handoffInSec,
            preSec,
            overlapDur,
            tSwap,
            tEnd,
            postSec,
            totalDur: rendered.duration,
            bStart,
            bEntryEndSec: bPosAt(tEnd),
            bResumeAtEnd: bPosAt(rendered.duration),
            bPosAt,
            tempoRatioB,
            beatLocked,
            overlapBars,
            microMs: micro.offsetMs,
            durA: a.duration,
            durB: b.duration,
            bpmA: a.bpm,
            bpmB: b.bpm,
            keyA: a.key.label,
            keyB: b.key.label,
        };
    }

    // =========================================================================
    // 3. CORS-SAFE CHUNKED AUDIO FETCHER + BOUNDED LRU DECODED TRACK CACHE
    // =========================================================================
    const trackCache = new Map(); // trackId -> { buffer, analysis }

    function cacheGet(id) {
        if (!id || !trackCache.has(id)) return null;
        const val = trackCache.get(id);
        trackCache.delete(id);
        trackCache.set(id, val);
        return val;
    }

    function cacheSet(id, val) {
        if (!id) return;
        if (trackCache.has(id)) trackCache.delete(id);
        trackCache.set(id, val);
        while (trackCache.size > CACHE_MAX_ENTRIES) {
            const oldestKey = trackCache.keys().next().value;
            trackCache.delete(oldestKey);
        }
    }

    async function fetchAudioArrayBuffer(url, signal) {
        if (!url) throw new Error('Missing audio URL');
        // Local blob / desktop offline protocol / same-origin
        if (url.startsWith('blob:') || url.startsWith('dtunes-media://') || url.startsWith('/')) {
            const res = await fetch(url, { signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.arrayBuffer();
        }
        // Try direct CORS fetch first (fast 1-shot when CDN sends ACAO)
        try {
            const direct = await fetch(url, { mode: 'cors', signal });
            if (direct.ok) return await direct.arrayBuffer();
        } catch (err) {
            if (signal && signal.aborted) throw err;
        }
        // Fallback: chunked Range reassembly via /api/catalog/stream-proxy (2 MiB cap per chunk)
        const proxyBase = `/api/catalog/stream-proxy?url=${encodeURIComponent(url)}`;
        const CHUNK = 2 * 1024 * 1024;
        const chunks = [];
        let offset = 0;
        let totalBytes = null;
        let guard = 0;

        while (guard++ < 32) {
            const res = await fetch(proxyBase, {
                headers: { Range: `bytes=${offset}-${offset + CHUNK - 1}` },
                signal,
            });
            if (!res.ok && res.status !== 206) throw new Error(`Proxy HTTP ${res.status}`);
            const ab = await res.arrayBuffer();
            const u8 = new Uint8Array(ab);
            if (u8.byteLength === 0) break;
            chunks.push(u8);
            offset += u8.byteLength;

            if (res.status === 200) break;
            const cr = res.headers.get('content-range') || '';
            const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(cr);
            if (m) totalBytes = Number(m[1]);
            if (totalBytes !== null && offset >= totalBytes) break;
            if (u8.byteLength < CHUNK && totalBytes === null) break;
        }

        const merged = new Uint8Array(offset);
        let pos = 0;
        for (const c of chunks) {
            merged.set(c, pos);
            pos += c.byteLength;
        }
        return merged.buffer;
    }

    async function resolvePlayableUrlForTrack(track) {
        if (!track) return null;
        const offlineId = track.saavn_id || track.id;
        if (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(offlineId)) {
            const offUrl = await offlineStore.getPlayUrl(offlineId).catch(() => null);
            if (offUrl) return offUrl;
        }
        if (track.url && (track.url.startsWith('http') || track.url.startsWith('blob:') || track.url.startsWith('dtunes-media://'))) {
            return track.url;
        }
        if (typeof jiosaavnAPI !== 'undefined' && jiosaavnAPI.getSong && track.id) {
            const fresh = await jiosaavnAPI.getSong(track.id).catch(() => null);
            if (fresh && fresh.url) {
                Object.assign(track, fresh);
                return fresh.url;
            }
        }
        return track.url || null;
    }

    function getDecodeContext() {
        if (typeof audioContext !== 'undefined' && audioContext) return audioContext;
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        if (!decodeFallbackCtx) decodeFallbackCtx = new AC();
        return decodeFallbackCtx;
    }

    let decodeFallbackCtx = null;

    async function fetchAndAnalyzeTrack(track, signal) {
        if (!track || !track.id) return null;
        const cached = cacheGet(track.id);
        if (cached) return cached;

        const url = await resolvePlayableUrlForTrack(track);
        if (!url) return null;
        if (signal && signal.aborted) return null;

        const ab = await fetchAudioArrayBuffer(url, signal);
        if (signal && signal.aborted) return null;

        const ctx = getDecodeContext();
        if (!ctx) return null;

        const buffer = await ctx.decodeAudioData(ab.slice(0));
        if (signal && signal.aborted) return null;

        const analysis = analyzeTrackPrecision(buffer);
        const entry = { buffer, analysis, url };
        cacheSet(track.id, entry);
        return entry;
    }

    // Encode AudioBuffer to WAV Blob URL (used only for mobile non-WebAudio fallback)
    function encodeAudioBufferToWavBlobUrl(ab) {
        const numCh = Math.min(2, ab.numberOfChannels);
        const len = ab.length;
        const sr = ab.sampleRate;
        const blockAlign = numCh * 2;
        const dataSize = len * blockAlign;
        const buf = new ArrayBuffer(44 + dataSize);
        const view = new DataView(buf);
        const wStr = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
        wStr(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); wStr(8, 'WAVE');
        wStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
        view.setUint16(22, numCh, true); view.setUint32(24, sr, true); view.setUint32(28, sr * blockAlign, true);
        view.setUint16(32, blockAlign, true); view.setUint16(34, 16, true);
        wStr(36, 'data'); view.setUint32(40, dataSize, true);
        const ch0 = ab.getChannelData(0);
        const ch1 = numCh > 1 ? ab.getChannelData(1) : ch0;
        let off = 44;
        for (let i = 0; i < len; i++) {
            const s0 = Math.max(-1, Math.min(1, ch0[i]));
            view.setInt16(off, s0 < 0 ? s0 * 0x8000 : s0 * 0x7FFF, true);
            off += 2;
            if (numCh > 1) {
                const s1 = Math.max(-1, Math.min(1, ch1[i]));
                view.setInt16(off, s1 < 0 ? s1 * 0x8000 : s1 * 0x7FFF, true);
                off += 2;
            }
        }
        return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    }

    // =========================================================================
    // 4. SCALING SEEKBAR GEOMETRY & DOM PAINTER
    // =========================================================================
    function computeScalingSeekbarGeometry(params) {
        const {
            phase,         // 'normal-a' | 'zoom-in' | 'in-bridge' | 'zoom-out' | 'idle'
            zoom,          // 0..1 eased zoom factor
            pAExit,        // aCutIn / durA (e.g. 0.90)
            pAEnd,         // Math.min(1, (aCutIn + overlapDur) / durA)
            pBEntry,       // bEntryEndSec / durB (e.g. 0.12)
            pBStartApprox, // Math.max(0, (bEntryEndSec - overlapDur) / durB)
            bridgeU,       // 0..1 progress inside [preSec .. tEnd]
            postBProgress, // current normal progress on Track B during zoom-out
            preProgressA,  // current normal progress on Track A during preSec
        } = params;

        if (phase === 'idle' || phase === 'normal-a') {
            return {
                active: false,
                showUpcomingMarker: phase === 'normal-a' && Number.isFinite(pAExit),
                x1: clamp01(pAExit),
                x2: clamp01(pAEnd),
                playhead: clamp01(preProgressA),
                zoom: 0,
                phase,
            };
        }

        if (phase === 'zoom-in' || phase === 'in-bridge') {
            const z = phase === 'in-bridge' ? 1 : easeInOutCubic(zoom);
            const x1 = lerp(pAExit, MARKER_1_ZOOMED, z);
            const x2 = lerp(Math.min(1, Math.max(pAExit + 0.04, pAEnd)), MARKER_2_ZOOMED, z);
            const u = clamp01(bridgeU);
            const playhead = clamp01(x1 + u * (x2 - x1));
            return { active: true, showUpcomingMarker: false, x1, x2, playhead, zoom: z, phase };
        }

        if (phase === 'zoom-out') {
            const z = 1 - easeInOutCubic(zoom); // 1 -> 0
            const targetB = clamp01(postBProgress);
            const x2 = lerp(targetB, MARKER_2_ZOOMED, z);
            const x1 = lerp(clamp01(pBStartApprox), MARKER_1_ZOOMED, z);
            const playhead = clamp01(lerp(targetB, MARKER_2_ZOOMED, z));
            return { active: z > 0.002, showUpcomingMarker: false, x1, x2, playhead, zoom: z, phase };
        }

        return { active: false, showUpcomingMarker: false, x1: 0, x2: 0, playhead: 0, zoom: 0, phase: 'idle' };
    }

    function applySeekbarOverlayDom(geom) {
        const targets = [
            {
                container: document.getElementById('seek-bar-container'),
                overlay: document.getElementById('intermix-seek-overlay'),
                span: document.getElementById('intermix-bridge-span'),
                m1: document.getElementById('intermix-marker-1'),
                m2: document.getElementById('intermix-marker-2'),
                pill: document.getElementById('intermix-seek-pill'),
            },
            {
                container: document.getElementById('fs-seek-bar-container'),
                overlay: document.getElementById('fs-intermix-seek-overlay'),
                span: document.getElementById('fs-intermix-bridge-span'),
                m1: document.getElementById('fs-intermix-marker-1'),
                m2: document.getElementById('fs-intermix-marker-2'),
                pill: document.getElementById('fs-intermix-seek-pill'),
            },
        ];

        const island = document.getElementById('info-island');
        if (island) {
            island.classList.toggle('intermix-live', Boolean(geom && geom.active));
        }

        for (const t of targets) {
            if (!t.container || !t.overlay) continue;
            if (!geom || (!geom.active && !geom.showUpcomingMarker)) {
                t.container.classList.remove('is-intermixing', 'has-intermix-cue');
                t.overlay.style.opacity = '0';
                continue;
            }

            const leftPct = (geom.x1 * 100).toFixed(3);
            const widthPct = (Math.max(0.005, geom.x2 - geom.x1) * 100).toFixed(3);
            const rightMarkerPct = (geom.x2 * 100).toFixed(3);

            if (geom.active) {
                t.container.classList.add('is-intermixing');
                t.container.classList.remove('has-intermix-cue');
                t.overlay.style.opacity = String(Math.max(0.15, geom.zoom));
            } else {
                t.container.classList.remove('is-intermixing');
                t.container.classList.add('has-intermix-cue');
                t.overlay.style.opacity = '0.78';
            }

            if (t.span) {
                t.span.style.left = `${leftPct}%`;
                t.span.style.width = `${widthPct}%`;
            }
            if (t.m1) {
                t.m1.style.left = `${leftPct}%`;
                t.m1.style.opacity = geom.active ? String(clamp01(geom.zoom * 1.25)) : '0.85';
            }
            if (t.m2) {
                t.m2.style.left = `${rightMarkerPct}%`;
                t.m2.style.opacity = geom.active ? String(clamp01(geom.zoom * 1.25)) : '0';
            }
            if (t.pill) {
                const midPct = (((geom.x1 + geom.x2) * 0.5) * 100).toFixed(2);
                t.pill.style.left = `${midPct}%`;
                t.pill.style.opacity = geom.active && geom.zoom > 0.35 ? String(clamp01((geom.zoom - 0.35) / 0.65)) : '0';
            }
        }
    }

    // =========================================================================
    // 5. LIVE STREAM AUTOMIX ORCHESTRATOR
    // =========================================================================
    const engine = {
        enabled: readEnabledPref(),
        // Prepared bridge for (trackA -> trackB)
        prepared: null,       // { pairKey, trackA, trackB, bridge, trackBUrl }
        preparingKey: null,
        prepAbort: null,
        // Active bridge playback state
        active: false,        // True from Splice 1 until Splice 2 finishes
        bridgePlaying: false, // True while bridgeSource is actively outputting audio
        pausedOffset: 0,
        bridgeStartCtx: 0,
        bridgeSource: null,
        bridgeBlobUrl: null,
        bridgeAudioEl: null,  // Mobile fallback only
        midpointCommitted: false,
        trackBPreloaded: false,
        trackBWarmed: false,
        spliceOutStarted: false,
        suppressAudioEvents: false,
        // Scaling seekbar animation state
        zoomPhase: 'idle',    // 'idle' | 'zoom-in' | 'in-bridge' | 'zoom-out'
        zoomStartPerf: 0,
        lastZoomOutMeta: null,
        rafId: 0,
        spliceInTimer: null,
        spliceOutTimer: null,

        isEnabled() {
            return Boolean(this.enabled);
        },

        setEnabled(val, { silent = false } = {}) {
            this.enabled = Boolean(val);
            writeEnabledPref(this.enabled);
            this.syncToggleButtons();
            if (!this.enabled) {
                this.cancel('disabled');
            } else if (typeof state !== 'undefined' && state.currentTrack && state.playing) {
                this.prepareForCurrentAndNext();
            }
            if (!silent && typeof ui !== 'undefined' && ui.showToast) {
                ui.showToast(
                    this.enabled ? 'Automix enabled — seamless Intermix transitions active' : 'Automix turned off',
                    this.enabled ? 'success' : 'info',
                    2400
                );
            }
        },

        toggle() {
            this.setEnabled(!this.enabled);
        },

        syncToggleButtons() {
            const ids = ['btn-automix-queue', 'btn-automix-player'];
            ids.forEach((id) => {
                const btn = document.getElementById(id);
                if (!btn) return;
                btn.classList.toggle('is-active', this.enabled);
                btn.classList.toggle('active-state', this.enabled);
                btn.setAttribute('aria-pressed', this.enabled ? 'true' : 'false');
            });
        },

        isBridgeActive() {
            return this.active;
        },

        isBridgePlaying() {
            return this.active && this.bridgePlaying;
        },

        isSuppressingAudioEvents() {
            return this.suppressAudioEvents;
        },

        isSeekbarScaling() {
            return this.active || this.zoomPhase === 'zoom-out';
        },

        getBridgeElapsed() {
            if (!this.active) return 0;
            if (!this.bridgePlaying) return this.pausedOffset;
            if (this.bridgeSource && typeof audioContext !== 'undefined' && audioContext) {
                return Math.max(0, audioContext.currentTime - this.bridgeStartCtx);
            }
            if (this.bridgeAudioEl) {
                return Math.max(0, this.bridgeAudioEl.currentTime || 0);
            }
            return this.pausedOffset;
        },

        // Background preparation of Track A -> Track B bridge
        async prepareForCurrentAndNext() {
            if (!this.enabled) return;
            if (typeof state === 'undefined' || !state.currentTrack) return;
            if (state.repeat === 2) return; // Repeat-one loops current song; do not mix away
            if (typeof getUpcomingTrack !== 'function') return;

            const trackA = state.currentTrack;
            const trackB = getUpcomingTrack();
            if (!trackA || !trackB || !trackA.id || !trackB.id || trackA.id === trackB.id) {
                this.clearPrepared();
                return;
            }

            const pairKey = `${trackA.id}::${trackB.id}`;
            if (this.prepared && this.prepared.pairKey === pairKey) return;
            if (this.preparingKey === pairKey) return;

            if (this.prepAbort) {
                try { this.prepAbort.abort(); } catch (_) {}
            }
            const abortCtrl = new AbortController();
            this.prepAbort = abortCtrl;
            this.preparingKey = pairKey;

            try {
                const [dataA, dataB] = await Promise.all([
                    fetchAndAnalyzeTrack(trackA, abortCtrl.signal),
                    fetchAndAnalyzeTrack(trackB, abortCtrl.signal),
                ]);
                if (abortCtrl.signal.aborted) return;
                if (!dataA || !dataB) return;

                const bridge = await renderIntermixBridge(dataA.buffer, dataA.analysis, dataB.buffer, dataB.analysis);
                if (abortCtrl.signal.aborted || !bridge) return;

                // Ensure current track didn't change while rendering
                if (!state.currentTrack || state.currentTrack.id !== trackA.id) return;

                this.prepared = {
                    pairKey,
                    trackA: { ...trackA },
                    trackB: { ...trackB, url: dataB.url || trackB.url },
                    bridge,
                    trackBUrl: dataB.url || trackB.url,
                };
            } catch (err) {
                if (!abortCtrl.signal.aborted) {
                    console.warn('[DTunes Automix] Background prepare skipped:', err?.message || err);
                }
            } finally {
                if (this.preparingKey === pairKey) this.preparingKey = null;
            }
        },

        clearPrepared() {
            if (this.prepAbort) {
                try { this.prepAbort.abort(); } catch (_) {}
                this.prepAbort = null;
            }
            this.preparingKey = null;
            if (!this.active) {
                this.prepared = null;
                if (this.zoomPhase === 'idle') applySeekbarOverlayDom(null);
            }
        },

        // Called on every animation frame while normal audio is playing
        onPlaybackTick() {
            if (!this.enabled) return false;
            if (this.active) return true;

            // Animate zoom-out smoothly after Bridge -> Track B handoff
            if (this.zoomPhase === 'zoom-out' && this.lastZoomOutMeta) {
                this._paintZoomOutFrame();
                return true;
            }

            if (typeof audio === 'undefined' || !audio || audio.paused || audio.ended) return false;
            if (!Number.isFinite(audio.duration) || audio.duration <= 0) return false;
            if (typeof state === 'undefined' || state.repeat === 2) return false;

            const cur = audio.currentTime;
            const remaining = audio.duration - cur;

            // Trigger background preparation when within PREPARE_LEAD_SEC (or early if short song)
            if (remaining <= PREPARE_LEAD_SEC && !this.prepared && !this.preparingKey) {
                this.prepareForCurrentAndNext();
            }

            if (!this.prepared || !state.currentTrack || this.prepared.trackA.id !== state.currentTrack.id) {
                return false;
            }

            const upcoming = (typeof getUpcomingTrack === 'function') ? getUpcomingTrack() : null;
            if (!upcoming || upcoming.id !== this.prepared.trackB.id) {
                this.clearPrepared();
                this.prepareForCurrentAndNext();
                return false;
            }

            const b = this.prepared.bridge;
            const durA = audio.duration || b.durA;

            // Show subtle upcoming transition cue on Track A's seekbar once bridge is ready
            if (cur < b.handoffInSec) {
                applySeekbarOverlayDom(computeScalingSeekbarGeometry({
                    phase: 'normal-a',
                    zoom: 0,
                    pAExit: b.aCutIn / durA,
                    pAEnd: Math.min(1, (b.aCutIn + b.overlapDur) / durA),
                    preProgressA: cur / durA,
                }));
                return false;
            }

            // Engage Splice 1 right at handoffInSec (which is preSec seconds before aCutIn, inside pure Track A)!
            if (cur >= b.handoffInSec && cur < b.aCutIn + 1.5) {
                this._engageBridge(cur);
                return true;
            }

            return false;
        },

        _engageBridge(currentTrackATime) {
            if (this.active || !this.prepared) return;
            const { bridge, trackB, trackBUrl } = this.prepared;
            const offset = Math.max(0, Math.min(bridge.preSec + 0.5, currentTrackATime - bridge.handoffInSec));

            this.active = true;
            this.bridgePlaying = true;
            this.pausedOffset = offset;
            this.midpointCommitted = false;
            this.trackBPreloaded = false;
            this.trackBWarmed = false;
            this.spliceOutStarted = false;
            this.zoomPhase = 'idle'; // Zoom-in begins when bridgeElapsed reaches bridge.preSec (i.e. exact aCutIn)

            const bus = window.dtunesAudioBus;
            const useWebAudio = Boolean(bus && bus.isReady && bus.isReady());

            if (useWebAudio) {
                const ac = bus.getContext();
                if (ac.state === 'suspended') ac.resume().catch(() => {});
                bus.syncVolume(audio.muted ? 0 : audio.volume);

                const src = ac.createBufferSource();
                src.buffer = bridge.rendered;
                src.connect(bus.getBridgeInput());

                const now = ac.currentTime;
                const mainGain = bus.getMainGain();
                const bridgeFade = bus.getBridgeFadeGain();

                // Sample-accurate 65ms equal-power cosine crossfade (Track A -> Bridge)
                mainGain.gain.cancelScheduledValues(now);
                bridgeFade.gain.cancelScheduledValues(now);
                mainGain.gain.setValueCurveAtTime(makeEqualPowerCurve(false), now, SPLICE_IN_XFADE_SEC);
                bridgeFade.gain.setValueCurveAtTime(makeEqualPowerCurve(true), now, SPLICE_IN_XFADE_SEC);

                this.bridgeSource = src;
                this.bridgeStartCtx = now - offset;
                src.start(now, offset);

                src.onended = () => {
                    if (this.active && !this.spliceOutStarted && this.bridgeSource === src) {
                        this._finishToTrackB();
                    }
                };

                // Once mainStreamGain hits 0, silently pause audio and pre-cue Track B!
                if (this.spliceInTimer) clearTimeout(this.spliceInTimer);
                this.spliceInTimer = setTimeout(() => {
                    this.spliceInTimer = null;
                    if (!this.active) return;
                    this._silentlyPreloadTrackB(trackB, trackBUrl, bridge);
                }, Math.ceil(SPLICE_IN_XFADE_SEC * 1000) + 25);
            } else {
                // Mobile / non-AudioContext fallback using secondary <audio> element
                try {
                    this.bridgeBlobUrl = encodeAudioBufferToWavBlobUrl(bridge.rendered);
                    const bEl = new Audio();
                    bEl.preload = 'auto';
                    bEl.setAttribute('playsinline', '');
                    bEl.setAttribute('webkit-playsinline', '');
                    bEl.src = this.bridgeBlobUrl;
                    bEl.volume = 0;
                    bEl.currentTime = offset;
                    this.bridgeAudioEl = bEl;

                    bEl.play().then(() => {
                        if (!this.active) return;
                        const targetVol = audio.muted ? 0 : audio.volume;
                        const t0 = performance.now();
                        const fadeStep = () => {
                            if (!this.active || !this.bridgeAudioEl) return;
                            const u = clamp01((performance.now() - t0) / 80);
                            bEl.volume = targetVol * Math.sin(u * Math.PI * 0.5);
                            audio.volume = targetVol * Math.cos(u * Math.PI * 0.5);
                            if (u < 1) requestAnimationFrame(fadeStep);
                            else {
                                audio.volume = targetVol;
                                this._silentlyPreloadTrackB(trackB, trackBUrl, bridge);
                            }
                        };
                        requestAnimationFrame(fadeStep);
                    }).catch(() => {
                        this.cancel('mobile_play_failed');
                    });
                } catch (_) {
                    this.cancel('fallback_error');
                    return;
                }
            }

            if (typeof viz !== 'undefined' && viz.start) viz.start();
            this._startBridgeLoop();
        },

        _silentlyPreloadTrackB(trackB, trackBUrl, bridge) {
            if (!this.active || this.trackBPreloaded) return;
            this.trackBPreloaded = true;
            this.suppressAudioEvents = true;
            try {
                audio.pause();
                if (trackBUrl) {
                    audio.crossOrigin = 'anonymous';
                    audio.preload = 'auto';
                    audio.src = trackBUrl;
                    audio.load();
                    const targetCue = Math.max(0, bridge.bPosAt(Math.max(bridge.tEnd, bridge.totalDur - TRACK_B_PRECUE_LEAD_SEC)));
                    const onMeta = () => {
                        audio.removeEventListener('loadedmetadata', onMeta);
                        try { audio.currentTime = targetCue; } catch (_) {}
                    };
                    audio.addEventListener('loadedmetadata', onMeta);
                }
            } catch (_) {}
        },

        _warmStartTrackB(bridge, bridgeElapsed) {
            if (!this.active || this.trackBWarmed) return;
            this.trackBWarmed = true;
            const bus = window.dtunesAudioBus;
            const targetBTime = Math.max(0, bridge.bPosAt(bridgeElapsed));
            try {
                if (bus && bus.isReady && bus.isReady()) {
                    const ac = bus.getContext();
                    const mg = bus.getMainGain();
                    mg.gain.cancelScheduledValues(ac.currentTime);
                    mg.gain.setValueAtTime(0, ac.currentTime);
                } else {
                    audio.volume = 0;
                }
                audio.currentTime = targetBTime;
                audio.play().catch(() => {});
            } catch (_) {}
        },

        _commitMidpointTrackB() {
            if (this.midpointCommitted || !this.prepared) return;
            this.midpointCommitted = true;
            const { trackA, trackB } = this.prepared;

            // Record completion of Track A
            if (typeof recommendationEvents !== 'undefined' && trackA && recommendationEvents.completedSongId !== trackA.id) {
                recommendationEvents.completedSongId = trackA.id;
                recommendationEvents.record('play_complete', trackA, {
                    playDurationSeconds: Math.floor(this.prepared.bridge.aCutIn),
                    songDurationSeconds: Math.floor(this.prepared.bridge.durA),
                });
            }

            // Advance queue pointer cleanly to Track B
            if (state.userQueue && state.userQueue.length > 0 && state.userQueue[0]?.id === trackB.id) {
                state.userQueue.shift();
            } else if (state.queue && state.queue.length > 0) {
                if (state.shuffle && state.shuffledOrder && state.shuffledOrder.length === state.queue.length) {
                    const nextPtr = state.shufflePointer + 1;
                    if (nextPtr < state.shuffledOrder.length) {
                        state.shufflePointer = nextPtr;
                        state.idx = state.shuffledOrder[nextPtr];
                    } else if (state.repeat === 1) {
                        state.shufflePointer = 0;
                        state.idx = state.shuffledOrder[0];
                    }
                } else if (state.idx + 1 < state.queue.length) {
                    state.idx = state.idx + 1;
                } else if (state.repeat === 1) {
                    state.idx = 0;
                }
            }

            state.currentTrack = { ...trackB };
            state.upNextTriggered = false;
            document.getElementById('queue-wrapper')?.classList.remove('preview-expanded', 'track-swap-out');

            // Update play history
            const nowIso = new Date().toISOString();
            const entry = { ...state.currentTrack, playedAt: nowIso, played_at: nowIso };
            state.playHistory = (state.playHistory || []).filter((t) => t.id !== trackB.id);
            state.playHistory.unshift(entry);
            if (state.playHistory.length > 100) state.playHistory.pop();
            try { localStorage.setItem('playHistory', JSON.stringify(state.playHistory)); } catch (_) {}

            if (typeof ui !== 'undefined') {
                if (ui.updateMetadata) ui.updateMetadata(state.currentTrack);
                if (ui.renderQueue) ui.renderQueue();
                if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
            }
            if (typeof lyricsManager !== 'undefined' && lyricsManager.fetchLyricsForTrack) {
                lyricsManager.fetchLyricsForTrack(state.currentTrack);
            }
            if (window.listeningSession && window.listeningSession.start) {
                window.listeningSession.start(state.currentTrack);
            }
            if (typeof persist !== 'undefined' && persist.save) persist.save();
        },

        _beginSpliceOutToTrackB(bridge, bridgeElapsed) {
            if (!this.active || this.spliceOutStarted) return;
            this.spliceOutStarted = true;
            if (!this.midpointCommitted) this._commitMidpointTrackB();

            const bus = window.dtunesAudioBus;
            const useWebAudio = Boolean(bus && bus.isReady && bus.isReady() && this.bridgeSource);
            const expectedB = Math.max(0, bridge.bPosAt(bridgeElapsed));

            // Micro-correct audio.currentTime only if drifted > 40ms
            if (Math.abs((audio.currentTime || 0) - expectedB) > 0.04) {
                try { audio.currentTime = expectedB; } catch (_) {}
            }
            if (audio.paused) {
                audio.play().catch(() => {});
            }

            if (useWebAudio) {
                const ac = bus.getContext();
                const now = ac.currentTime;
                const mainGain = bus.getMainGain();
                const bridgeFade = bus.getBridgeFadeGain();
                mainGain.gain.cancelScheduledValues(now);
                bridgeFade.gain.cancelScheduledValues(now);
                mainGain.gain.setValueCurveAtTime(makeEqualPowerCurve(true), now, SPLICE_OUT_XFADE_SEC);
                bridgeFade.gain.setValueCurveAtTime(makeEqualPowerCurve(false), now, SPLICE_OUT_XFADE_SEC);

                if (this.spliceOutTimer) clearTimeout(this.spliceOutTimer);
                this.spliceOutTimer = setTimeout(() => {
                    this.spliceOutTimer = null;
                    this._finishToTrackB();
                }, Math.ceil(SPLICE_OUT_XFADE_SEC * 1000) + 25);
            } else {
                const targetVol = (typeof window.dtunesVolume === 'number') ? window.dtunesVolume : 1;
                const bEl = this.bridgeAudioEl;
                const t0 = performance.now();
                const step = () => {
                    const u = clamp01((performance.now() - t0) / 110);
                    audio.volume = targetVol * Math.sin(u * Math.PI * 0.5);
                    if (bEl) bEl.volume = targetVol * Math.cos(u * Math.PI * 0.5);
                    if (u < 1) requestAnimationFrame(step);
                    else this._finishToTrackB();
                };
                requestAnimationFrame(step);
            }
        },

        _finishToTrackB() {
            const prevPrepared = this.prepared;
            this._teardownBridgeNodes();
            this.active = false;
            this.bridgePlaying = false;
            this.suppressAudioEvents = false;
            this.prepared = null;

            const bus = window.dtunesAudioBus;
            if (bus && bus.isReady && bus.isReady()) {
                const ac = bus.getContext();
                bus.getMainGain().gain.cancelScheduledValues(ac.currentTime);
                bus.getMainGain().gain.setValueAtTime(1.0, ac.currentTime);
                bus.getBridgeFadeGain().gain.cancelScheduledValues(ac.currentTime);
                bus.getBridgeFadeGain().gain.setValueAtTime(0.0, ac.currentTime);
            }

            if (audio && audio.paused && state.playing) {
                audio.play().catch(() => {});
            }

            // Ensure seekbar max reflects Track B's full duration
            const seekBar = document.getElementById('seek-bar');
            const durB = (Number.isFinite(audio.duration) && audio.duration > 0)
                ? audio.duration
                : (prevPrepared ? prevPrepared.bridge.durB : 100);
            if (seekBar) seekBar.max = durB;
            const durTimeEl = document.getElementById('seek-duration-time');
            const fsDurEl = document.getElementById('fs-dur-time');
            if (durTimeEl && typeof utils !== 'undefined') durTimeEl.textContent = utils.formatTime(durB);
            if (fsDurEl && typeof utils !== 'undefined') fsDurEl.textContent = utils.formatTime(durB);

            if (typeof primeNextTrack === 'function') primeNextTrack();
            // Kick off background preparation for Track B -> Track C
            setTimeout(() => this.prepareForCurrentAndNext(), 600);
        },

        _teardownBridgeNodes() {
            if (this.spliceInTimer) { clearTimeout(this.spliceInTimer); this.spliceInTimer = null; }
            if (this.spliceOutTimer) { clearTimeout(this.spliceOutTimer); this.spliceOutTimer = null; }
            if (this.bridgeSource) {
                try { this.bridgeSource.onended = null; this.bridgeSource.stop(); } catch (_) {}
                try { this.bridgeSource.disconnect(); } catch (_) {}
                this.bridgeSource = null;
            }
            if (this.bridgeAudioEl) {
                try { this.bridgeAudioEl.pause(); this.bridgeAudioEl.src = ''; } catch (_) {}
                this.bridgeAudioEl = null;
            }
            if (this.bridgeBlobUrl) {
                try { URL.revokeObjectURL(this.bridgeBlobUrl); } catch (_) {}
                this.bridgeBlobUrl = null;
            }
        },

        _startBridgeLoop() {
            if (this.rafId) cancelAnimationFrame(this.rafId);
            const tick = () => {
                this.rafId = 0;
                if (!this.active && this.zoomPhase !== 'zoom-out') return;

                if (this.active && this.prepared) {
                    const b = this.prepared.bridge;
                    const elapsed = this.getBridgeElapsed();
                    const durA = b.durA || 1;
                    const durB = (Number.isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (b.durB || 1);

                    // 1. Midpoint track metadata handoff at bass swap (tSwap)
                    if (!this.midpointCommitted && elapsed >= b.tSwap) {
                        this._commitMidpointTrackB();
                    }

                    // 2. Warm-start Track B silently 450ms before bridge ends
                    if (!this.trackBWarmed && elapsed >= b.totalDur - TRACK_B_PRECUE_LEAD_SEC) {
                        this._warmStartTrackB(b, elapsed);
                    }

                    // 3. Begin 120ms equal-power splice out to Track B
                    if (!this.spliceOutStarted && elapsed >= b.totalDur - SPLICE_OUT_XFADE_SEC - 0.03) {
                        this._beginSpliceOutToTrackB(b, elapsed);
                    }

                    // 4. Sync lyrics during Track B portion of bridge
                    if (this.midpointCommitted && typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) {
                        lyricsManager.syncTime(b.bPosAt(elapsed));
                    }

                    // 5. Scaling Seekbar Phase Machine:
                    //    [0 .. preSec):         normal-a (|--------------------------------@----|)
                    //    [preSec .. tEnd]:      zoom-in -> in-bridge (|-----1---@---------------------2-----|)
                    //    (tEnd .. totalDur]:    zoom-out (|-----@-------------------------------|)
                    let geom;
                    const pAExit = clamp01(b.aCutIn / durA);
                    const pAEnd = clamp01((b.aCutIn + b.overlapDur) / durA);
                    const pBEntry = clamp01(b.bEntryEndSec / durB);
                    const pBStartApprox = clamp01((b.bEntryEndSec - b.overlapDur) / durB);

                    if (elapsed < b.preSec) {
                        const trackATime = b.handoffInSec + elapsed;
                        geom = computeScalingSeekbarGeometry({
                            phase: 'normal-a',
                            zoom: 0,
                            pAExit,
                            pAEnd,
                            preProgressA: trackATime / durA,
                        });
                        this._paintSeekbarTimeAndPlayhead(geom, trackATime, durA);
                    } else if (elapsed <= b.tEnd) {
                        if (this.zoomPhase === 'idle') {
                            this.zoomPhase = 'zoom-in';
                            this.zoomStartPerf = performance.now();
                        }
                        const zoomRaw = clamp01((performance.now() - this.zoomStartPerf) / ZOOM_IN_MS);
                        if (zoomRaw >= 1) this.zoomPhase = 'in-bridge';
                        const bridgeU = clamp01((elapsed - b.preSec) / Math.max(0.1, b.overlapDur));
                        geom = computeScalingSeekbarGeometry({
                            phase: this.zoomPhase,
                            zoom: zoomRaw,
                            pAExit,
                            pAEnd,
                            pBEntry,
                            pBStartApprox,
                            bridgeU,
                        });
                        const displayCurr = this.midpointCommitted ? b.bPosAt(elapsed) : (b.handoffInSec + elapsed);
                        const displayDur = this.midpointCommitted ? durB : durA;
                        this._paintSeekbarTimeAndPlayhead(geom, displayCurr, displayDur);
                    } else {
                        if (this.zoomPhase !== 'zoom-out') {
                            this.zoomPhase = 'zoom-out';
                            this.zoomStartPerf = performance.now();
                            this.lastZoomOutMeta = { pBEntry, pBStartApprox, durB };
                        }
                        const zoomOutRaw = clamp01((performance.now() - this.zoomStartPerf) / ZOOM_OUT_MS);
                        const curBTime = b.bPosAt(elapsed);
                        geom = computeScalingSeekbarGeometry({
                            phase: 'zoom-out',
                            zoom: zoomOutRaw,
                            pAExit,
                            pAEnd,
                            pBEntry,
                            pBStartApprox,
                            postBProgress: curBTime / durB,
                        });
                        this._paintSeekbarTimeAndPlayhead(geom, curBTime, durB);
                        if (zoomOutRaw >= 1) {
                            this.zoomPhase = 'idle';
                            this.lastZoomOutMeta = null;
                            applySeekbarOverlayDom(null);
                        }
                    }
                } else if (this.zoomPhase === 'zoom-out') {
                    this._paintZoomOutFrame();
                }

                if (this.active || this.zoomPhase === 'zoom-out') {
                    this.rafId = requestAnimationFrame(tick);
                }
            };
            this.rafId = requestAnimationFrame(tick);
        },

        _paintZoomOutFrame() {
            if (!this.lastZoomOutMeta) {
                this.zoomPhase = 'idle';
                applySeekbarOverlayDom(null);
                return;
            }
            const { pBEntry, pBStartApprox, durB } = this.lastZoomOutMeta;
            const liveDur = (Number.isFinite(audio.duration) && audio.duration > 0) ? audio.duration : durB;
            const liveCurr = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
            const zoomOutRaw = clamp01((performance.now() - this.zoomStartPerf) / ZOOM_OUT_MS);
            const geom = computeScalingSeekbarGeometry({
                phase: 'zoom-out',
                zoom: zoomOutRaw,
                pBEntry,
                pBStartApprox,
                postBProgress: liveCurr / Math.max(1, liveDur),
            });
            this._paintSeekbarTimeAndPlayhead(geom, liveCurr, liveDur);
            if (zoomOutRaw >= 1) {
                this.zoomPhase = 'idle';
                this.lastZoomOutMeta = null;
                applySeekbarOverlayDom(null);
            }
        },

        _paintSeekbarTimeAndPlayhead(geom, displayCurrSec, displayDurSec) {
            applySeekbarOverlayDom(geom);
            if (typeof paintPlayhead === 'function' && !state.isDragging) {
                paintPlayhead(geom.playhead);
            }
            const seekBar = document.getElementById('seek-bar');
            if (seekBar && !state.isDragging && document.activeElement !== seekBar) {
                const maxVal = Number(seekBar.max) || displayDurSec || 100;
                seekBar.value = geom.playhead * maxVal;
            }
            const currEl = document.getElementById('seek-current-time');
            const durEl = document.getElementById('seek-duration-time');
            const fsCurrEl = document.getElementById('fs-curr-time');
            const fsDurEl = document.getElementById('fs-dur-time');
            const fsEdge = document.getElementById('fs-seek-edge-marker');
            const fsViz = document.getElementById('fs-visualizer-canvas');
            if (typeof utils !== 'undefined' && utils.formatTime) {
                const fc = utils.formatTime(Math.max(0, Math.floor(displayCurrSec)));
                const fd = utils.formatTime(Math.max(0, Math.floor(displayDurSec)));
                if (currEl) currEl.textContent = fc;
                if (durEl) durEl.textContent = fd;
                if (state.fullscreenMode) {
                    if (fsCurrEl) fsCurrEl.textContent = fc;
                    if (fsDurEl) fsDurEl.textContent = fd;
                }
            }
            if (state.fullscreenMode) {
                const pct = geom.playhead * 100;
                if (fsEdge) fsEdge.style.left = `${pct}%`;
                if (fsViz) fsViz.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
            }
        },

        // Pause / Resume / Scrub / Cancel during an active bridge
        pauseBridge() {
            if (!this.active || !this.bridgePlaying) return false;
            this.pausedOffset = this.getBridgeElapsed();
            this.bridgePlaying = false;
            if (this.bridgeSource) {
                try { this.bridgeSource.onended = null; this.bridgeSource.stop(); } catch (_) {}
                try { this.bridgeSource.disconnect(); } catch (_) {}
                this.bridgeSource = null;
            }
            if (this.bridgeAudioEl) {
                try { this.bridgeAudioEl.pause(); } catch (_) {}
            }
            if (this.spliceInTimer) { clearTimeout(this.spliceInTimer); this.spliceInTimer = null; }
            if (this.spliceOutTimer) { clearTimeout(this.spliceOutTimer); this.spliceOutTimer = null; }
            if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
            if (typeof viz !== 'undefined' && viz.drawStatic) viz.drawStatic();
            return true;
        },

        resumeBridge() {
            if (!this.active || this.bridgePlaying || !this.prepared) return false;
            const { bridge } = this.prepared;
            const offset = Math.max(0, Math.min(bridge.totalDur - 0.05, this.pausedOffset));
            const bus = window.dtunesAudioBus;
            if (bus && bus.isReady && bus.isReady()) {
                const ac = bus.getContext();
                if (ac.state === 'suspended') ac.resume().catch(() => {});
                bus.syncVolume(audio.muted ? 0 : audio.volume);
                const src = ac.createBufferSource();
                src.buffer = bridge.rendered;
                src.connect(bus.getBridgeInput());
                const now = ac.currentTime;
                bus.getMainGain().gain.setValueAtTime(0, now);
                bus.getBridgeFadeGain().gain.setValueAtTime(1, now);
                src.start(now, offset);
                this.bridgeSource = src;
                this.bridgeStartCtx = now - offset;
                src.onended = () => {
                    if (this.active && !this.spliceOutStarted && this.bridgeSource === src) {
                        this._finishToTrackB();
                    }
                };
            } else if (this.bridgeAudioEl) {
                this.bridgeAudioEl.currentTime = offset;
                this.bridgeAudioEl.play().catch(() => {});
            }
            this.bridgePlaying = true;
            if (typeof viz !== 'undefined' && viz.start) viz.start();
            this._startBridgeLoop();
            return true;
        },

        handleSeekDuringBridge(normX) {
            if (!this.active || !this.prepared) return false;
            const { bridge, trackA, trackB } = this.prepared;
            const x = clamp01(normX);

            // Scrubbing inside the [1 .. 2] transition span scrubs the Intermix bridge directly
            if (x >= MARKER_1_ZOOMED && x <= MARKER_2_ZOOMED) {
                const u = (x - MARKER_1_ZOOMED) / (MARKER_2_ZOOMED - MARKER_1_ZOOMED);
                const newBridgeSec = bridge.preSec + u * bridge.overlapDur;
                const wasPlaying = this.bridgePlaying;
                this.pauseBridge();
                this.pausedOffset = newBridgeSec;
                this.spliceOutStarted = false;
                this.trackBWarmed = false;
                if (wasPlaying) this.resumeBridge();
                else {
                    const geom = computeScalingSeekbarGeometry({
                        phase: 'in-bridge',
                        zoom: 1,
                        pAExit: bridge.aCutIn / (bridge.durA || 1),
                        pAEnd: Math.min(1, (bridge.aCutIn + bridge.overlapDur) / (bridge.durA || 1)),
                        bridgeU: u,
                    });
                    this._paintSeekbarTimeAndPlayhead(geom, newBridgeSec, bridge.totalDur);
                }
                return true;
            }

            // Scrubbing past marker 2 -> jump straight into Track B at that position
            if (x > MARKER_2_ZOOMED) {
                const targetB = Math.min(bridge.durB - 0.5, bridge.bEntryEndSec + ((x - MARKER_2_ZOOMED) / (1 - MARKER_2_ZOOMED)) * Math.max(10, bridge.durB - bridge.bEntryEndSec));
                if (!this.midpointCommitted) this._commitMidpointTrackB();
                this._finishToTrackB();
                try { audio.currentTime = Math.max(0, targetB); } catch (_) {}
                return true;
            }

            // Scrubbing before marker 1 -> exit bridge and jump back into Track A
            const targetA = Math.max(0, (x / MARKER_1_ZOOMED) * bridge.aCutIn);
            this.cancel('seek_back_a');
            if (typeof player !== 'undefined' && player.playDirect && trackA) {
                player.playDirect(trackA).then(() => {
                    try { audio.currentTime = targetA; } catch (_) {}
                }).catch(() => {});
            }
            return true;
        },

        cancel() {
            if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
            this._teardownBridgeNodes();
            this.active = false;
            this.bridgePlaying = false;
            this.suppressAudioEvents = false;
            this.zoomPhase = 'idle';
            this.lastZoomOutMeta = null;
            this.clearPrepared();
            applySeekbarOverlayDom(null);

            const bus = window.dtunesAudioBus;
            if (bus && bus.isReady && bus.isReady()) {
                const ac = bus.getContext();
                bus.getMainGain().gain.cancelScheduledValues(ac.currentTime);
                bus.getMainGain().gain.setValueAtTime(1.0, ac.currentTime);
                bus.getBridgeFadeGain().gain.cancelScheduledValues(ac.currentTime);
                bus.getBridgeFadeGain().gain.setValueAtTime(0.0, ac.currentTime);
            }
        },

        // Export pure helpers for unit tests
        _dsp: {
            analyzeTrackPrecision,
            chooseSmartOverlapBars,
            computeBestTempoMatch,
            computeMicroPhaseLock,
            computeScaleMorphSemitones,
            createTrackBPositionMapper,
            computeScalingSeekbarGeometry,
            makeEqualPowerCurve,
            makeSoftCeilingCurve,
        },
    };

    window.automix = engine;

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => engine.syncToggleButtons(), { once: true });
        } else {
            engine.syncToggleButtons();
        }
    }
})();
