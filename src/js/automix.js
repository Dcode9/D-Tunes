// =========================================================================
// D'TUNES AUTOMIX / INTERMIX ENGINE
// - 100% bit-exact 44.1 kHz Intermix DSP (5.8ms beat/bar/key analyzer,
//   smart 2/4/6/8-bar overlap, +/-65ms micro-phase lock, 160Hz sub swap,
//   2500Hz vocal pocket, locked 27% shimmer, locked 11% scale morph, -1dBFS limiter)
// - Unified EQ Bus integration (Track A, Bridge, and Track B all flow through
//   masterBusInput -> preAmpGain -> 10-band EQ -> masterLimiter -> analyser)
// - RMS-matched edge gain compensation + equal-power zero-cut splices
// - Google Maps-style 1D camera pan & zoom seekbar (GPU transform-only, zero glow, zero symbols)
// =========================================================================
(function initDTunesAutomix() {
    'use strict';

    // Exact locked studio constants matching standalone D'Tunes Intermix
    const SR = 44100;
    const SHIMMER_LOCKED = 0.27;     // Locked 27%
    const SCALE_MORPH_LOCKED = 0.11; // Locked 11%
    const BEAT_LOCK_MAX_PCT = 10.0;  // Hidden Auto Gate (<=10% + 0.5x/2x fold)
    const VOCAL_POCKET_HZ = 2500;    // Hidden Strict Vocal Pocket

    const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
    const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

    // Google Maps-style 1D camera seekbar constants
    const MARKER_1_ZOOMED = 0.15;    // Track A -> Transition anchor when zoomed in
    const MARKER_2_ZOOMED = 0.85;    // Transition -> Track B anchor when zoomed in
    const ZOOM_IN_MS = 620;
    const ZOOM_OUT_MS = 640;
    const SPLICE_IN_XFADE_SEC = 0.060;
    const SPLICE_OUT_XFADE_SEC = 0.120;
    const TRACK_B_PRECUE_LEAD_SEC = 0.45;
    const PREPARE_LEAD_SEC = 42;
    const CACHE_MAX_ENTRIES = 4;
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

    // Smooth quintic ease-in-out (identical feel to native map camera pan/zoom)
    function easeInOutQuint(t) {
        const x = clamp01(t);
        return x < 0.5 ? 16 * x * x * x * x * x : 1 - Math.pow(-2 * x + 2, 5) / 2;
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
    // 1. EXACT PRECISION BEAT, BAR, KEY & SMART OUTRO/INTRO ANALYZER (44.1 kHz)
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

        let bars = 6;
        if (!beatLocked) {
            bars = softEdges ? 6 : 4;
        } else if (softEdges && harmonicFriendly && a.bpm >= 90) {
            bars = 8;
        } else if (a.bpm >= 115 && tempoMatch.deltaPct <= 5.0 && harmonicFriendly) {
            bars = 8;
        } else if (a.bpm < 82 && !softEdges) {
            bars = 4;
        } else if (tempoMatch.deltaPct > 6.5 && !harmonicFriendly) {
            bars = 4;
        }

        const maxAvailA = Math.max(4, a.lastActiveBar);
        const maxAvailB = Math.max(4, b.bars.length - entryBarIdx);
        const cap = Math.min(maxAvailA, maxAvailB);
        if (bars > cap) bars = Math.max(4, cap - (cap % 2));
        return Math.max(4, Math.min(8, bars));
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

    // Exact limiter curve from standalone Intermix
    function makeLimiterCurve() {
        const n = 2048, curve = new Float32Array(n);
        const ceiling = Math.pow(10, -1.0 / 20);
        for (let i = 0; i < n; i++) {
            const x = (i * 2) / (n - 1) - 1;
            curve[i] = ceiling * Math.tanh(x / ceiling);
        }
        return curve;
    }

    // Measure dry-edge RMS ratio so bridge playback matches live <audio> loudness seamlessly
    function computeEdgeGainCompensation(rawBufA, renderedBuf, handoffInSec, preSec) {
        try {
            const sr = rawBufA.sampleRate;
            const winSec = Math.min(1.5, Math.max(0.3, preSec * 0.5));
            const count = Math.floor(winSec * sr);
            const rawStart = Math.floor(handoffInSec * sr);
            if (count < 256 || rawStart + count >= rawBufA.length || count >= renderedBuf.length) {
                return 1 / 0.94;
            }
            const r0 = rawBufA.getChannelData(0);
            const b0 = renderedBuf.getChannelData(0);
            let eRaw = 0, eRen = 0;
            for (let i = 0; i < count; i += 4) {
                const rv = r0[rawStart + i];
                const bv = b0[i];
                eRaw += rv * rv;
                eRen += bv * bv;
            }
            if (eRen < 1e-8 || eRaw < 1e-8) return 1 / 0.94;
            const ratio = Math.sqrt(eRaw / eRen);
            return Math.max(0.95, Math.min(1.12, ratio));
        } catch (_) {
            return 1 / 0.94;
        }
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
    // 2. BIT-EXACT 44.1 kHz INTERMIX BRIDGE RENDERER
    // =========================================================================
    function findNearestBarIndex(bars, targetSec, minIdx, maxIdx) {
        if (!Array.isArray(bars) || !bars.length) return minIdx;
        const lo = Math.max(0, minIdx);
        const hi = Math.min(bars.length - 1, Math.max(lo, maxIdx));
        let bestIdx = lo;
        let bestDist = Infinity;
        for (let i = lo; i <= hi; i++) {
            const d = Math.abs((bars[i]?.startSec || 0) - targetSec);
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    async function renderIntermixBridge(bufA, a, bufB, b, cueHint = null) {
        if (!a.bars.length || !b.bars.length) return null;
        const tempoMatch = computeBestTempoMatch(a.bpm, b.bpm);

        const provisionalExit = Math.max(1, Math.min(a.bars.length - 2, a.lastActiveBar - 3));
        let entryBarIdx = Math.max(0, Math.min(b.bars.length - 1, b.smartEntryBar));
        let overlapBars = chooseSmartOverlapBars(a, b, provisionalExit, entryBarIdx, tempoMatch);
        let exitBarIdx = Math.max(1, Math.min(a.bars.length - 1, a.lastActiveBar - overlapBars + 1));

        if (cueHint && typeof cueHint === 'object') {
            if ([4, 8].includes(Number(cueHint.overlapBars))) {
                overlapBars = Number(cueHint.overlapBars);
            }
            if (Number.isFinite(Number(cueHint.entrySec)) && Number(cueHint.entrySec) >= 0) {
                const maxSafeEntrySec = Math.max(0, b.duration - (overlapBars * 4 * a.beatSec + 10));
                const targetEntrySec = Math.min(maxSafeEntrySec, Math.max(0, Number(cueHint.entrySec)));
                entryBarIdx = findNearestBarIndex(b.bars, targetEntrySec, 0, Math.max(0, b.bars.length - 2));
            }
            if (Number.isFinite(Number(cueHint.exitSec)) && Number(cueHint.exitSec) >= 8) {
                const maxSafeExitSec = Math.max(12, a.duration - (overlapBars * 4 * a.beatSec + 2));
                const targetExitSec = Math.min(maxSafeExitSec, Math.max(10, Number(cueHint.exitSec)));
                exitBarIdx = findNearestBarIndex(a.bars, targetExitSec, 1, Math.max(1, a.bars.length - 2));
            }
        }

        const barA = a.bars[exitBarIdx] || { startSec: Math.max(0, a.duration - 8) };
        const barB = b.bars[entryBarIdx] || { startSec: 0 };
        const aCutIn = barA.startSec;
        const rawBStart = barB.startSec;
        const overlapDur = overlapBars * 4 * a.beatSec;

        if (aCutIn < 2.0 || overlapDur < 1.5 || b.duration < overlapDur + 3.0) return null;

        const beatLocked = tempoMatch.deltaPct <= BEAT_LOCK_MAX_PCT;
        const tempoRatioB = beatLocked ? tempoMatch.ratio : 1.0;

        const micro = beatLocked
            ? computeMicroPhaseLock(a, b, aCutIn, rawBStart, overlapDur, tempoRatioB)
            : { offsetSec: 0, offsetMs: 0, confidence: 0 };
        const bStart = Math.max(0, rawBStart + micro.offsetSec);

        // Exact standalone preSec & postSec so filter settling, reverb tail, and tempo glide are identical
        const preSec = Math.min(5.0, aCutIn);
        const postSec = Math.min(7.0, Math.max(3.0, b.duration - (bStart + overlapDur)));
        const totalDur = preSec + overlapDur + postSec;
        const handoffInSec = Math.max(0, aCutIn - preSec);

        const effectiveSemis = computeScaleMorphSemitones(a.key, b.key) * SCALE_MORPH_LOCKED;
        const semiToRatio = (st) => Math.pow(2, st / 12);

        const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (!OfflineCtx) return null;

        // Always render at exact SR = 44100 Hz (100% identical to standalone Intermix)
        const offCtx = new OfflineCtx(2, Math.ceil(totalDur * SR), SR);
        const shimmerIR = buildShimmerImpulse(offCtx, 2.0);

        const masterGain = offCtx.createGain();
        masterGain.gain.value = 0.94;
        const shaper = offCtx.createWaveShaper();
        shaper.curve = makeLimiterCurve();
        masterGain.connect(shaper);
        shaper.connect(offCtx.destination);

        const tSwap = preSec + overlapDur * 0.50;
        const tEnd = preSec + overlapDur;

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
        srcABeat.start(0, handoffInSec, preSec + overlapDur + 0.2);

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
        const edgeGainComp = computeEdgeGainCompensation(bufA, rendered, handoffInSec, preSec);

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
            edgeGainComp,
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
    // 3. CORS-SAFE CHUNKED AUDIO FETCHER + 44.1 kHz DECODER + BOUNDED LRU CACHE
    // =========================================================================
    const trackCache = new Map(); // cacheKey -> { buffer, analysis, url }

    function cacheGet(key) {
        if (!key || !trackCache.has(key)) return null;
        const val = trackCache.get(key);
        trackCache.delete(key);
        trackCache.set(key, val);
        return val;
    }

    function cacheSet(key, val) {
        if (!key) return;
        if (trackCache.has(key)) trackCache.delete(key);
        trackCache.set(key, val);
        while (trackCache.size > CACHE_MAX_ENTRIES) {
            const oldestKey = trackCache.keys().next().value;
            trackCache.delete(oldestKey);
        }
    }

    async function fetchAudioArrayBuffer(url, signal) {
        if (!url) throw new Error('Missing audio URL');
        if (url.startsWith('blob:') || url.startsWith('dtunes-media://') || url.startsWith('/')) {
            const res = await fetch(url, { signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.arrayBuffer();
        }
        try {
            const direct = await fetch(url, { mode: 'cors', signal });
            if (direct.ok) return await direct.arrayBuffer();
        } catch (err) {
            if (signal && signal.aborted) throw err;
        }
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

    async function resolvePlayableUrlForTrack(track, { preferLiveAudioSrc = false } = {}) {
        if (!track) return null;
        // For Track A, always prefer the EXACT URL currently playing in <audio> so codec priming matches
        if (preferLiveAudioSrc && typeof audio !== 'undefined' && audio) {
            const liveSrc = audio.currentSrc || audio.src;
            if (liveSrc && (liveSrc.startsWith('http') || liveSrc.startsWith('blob:') || liveSrc.startsWith('dtunes-media://'))) {
                return liveSrc;
            }
        }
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

    // Dedicated 44.1 kHz OfflineAudioContext decoder: guarantees exact 44100 Hz PCM
    // without allocating an extra hardware AudioContext or being skewed by 48 kHz devices!
    async function decodeAt44100(arrayBuffer) {
        const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (OfflineCtx) {
            const decoderCtx = new OfflineCtx(2, 1, SR);
            return decoderCtx.decodeAudioData(arrayBuffer.slice(0));
        }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        const ac = new AC({ sampleRate: SR });
        try {
            return await ac.decodeAudioData(arrayBuffer.slice(0));
        } finally {
            try { ac.close(); } catch (_) {}
        }
    }

    async function fetchAndAnalyzeTrack(track, signal, opts = {}) {
        if (!track || !track.id) return null;
        const url = await resolvePlayableUrlForTrack(track, opts);
        if (!url) return null;
        const cacheKey = `${track.id}::${url}`;
        const cached = cacheGet(cacheKey);
        if (cached) return cached;
        if (signal && signal.aborted) return null;

        const ab = await fetchAudioArrayBuffer(url, signal);
        if (signal && signal.aborted) return null;

        const buffer = await decodeAt44100(ab);
        if (!buffer || (signal && signal.aborted)) return null;

        const analysis = analyzeTrackPrecision(buffer);
        const entry = { buffer, analysis, url };
        cacheSet(cacheKey, entry);
        return entry;
    }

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
    // 4. GOOGLE MAPS-STYLE 1D CAMERA SEEKBAR PROJECTION (ZERO GLOW, ZERO SYMBOLS)
    // =========================================================================
    function easeInOutCubic(t) {
        const x = clamp01(t);
        return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    }

    // True Google Maps-style camera: logarithmic scale interpolation + linear anchor pan.
    // Guarantees constant perceptual zoom velocity with zero late-snap jerk.
    function computeScalingSeekbarGeometry(params) {
        const {
            phase,         // 'normal-a' | 'zoom-in' | 'in-bridge' | 'zoom-out' | 'idle'
            zoom,          // 0..1 raw linear progress for zoom-in or zoom-out
            durA = 180,
            durB = 180,
            aCutIn = 160,
            overlapDur = 8,
            bEntryEndSec = 15,
            timelineSec = 0,
        } = params;

        const safeDurA = Math.max(1, durA);
        const safeDurB = Math.max(1, durB);
        const safeOverlap = Math.max(0.5, overlapDur);
        const t1 = aCutIn;
        const t2 = aCutIn + safeOverlap;

        // Target zoomed camera frames [t1, t2] at [MARKER_1_ZOOMED (15%), MARKER_2_ZOOMED (85%)]
        const zoomSpan = safeOverlap / (MARKER_2_ZOOMED - MARKER_1_ZOOMED);
        const zoomStart = t1 - MARKER_1_ZOOMED * zoomSpan;
        const zoomEnd = zoomStart + zoomSpan;

        let camStart = 0;
        let camEnd = safeDurA;
        let active = false;
        let zoomFactor = 0;

        if (phase === 'normal-a' || phase === 'idle') {
            camStart = 0;
            camEnd = safeDurA;
            active = false;
            zoomFactor = 0;
        } else if (phase === 'zoom-in') {
            const z = easeInOutCubic(zoom);
            const span = safeDurA * Math.pow(zoomSpan / safeDurA, z);
            const anchor0 = t1 / safeDurA;
            const anchorScreen = lerp(anchor0, MARKER_1_ZOOMED, z);
            camStart = t1 - anchorScreen * span;
            camEnd = camStart + span;
            active = true;
            zoomFactor = z;
        } else if (phase === 'in-bridge') {
            camStart = zoomStart;
            camEnd = zoomEnd;
            active = true;
            zoomFactor = 1;
        } else if (phase === 'zoom-out') {
            const z = easeInOutCubic(zoom);
            const span = zoomSpan * Math.pow(safeDurB / zoomSpan, z);
            const targetBAnchor = clamp01(bEntryEndSec / safeDurB);
            const anchorScreen = lerp(MARKER_2_ZOOMED, targetBAnchor, z);
            camStart = t2 - anchorScreen * span;
            camEnd = camStart + span;
            zoomFactor = 1 - z;
            active = zoomFactor > 0.002;
        }

        const invSpan = 1 / Math.max(0.1, camEnd - camStart);
        const project = (t) => (t - camStart) * invSpan;

        return {
            active,
            showUpcomingMarker: phase === 'normal-a' && Number.isFinite(t1),
            x1: clamp01(project(t1)),
            x2: clamp01(project(t2)),
            playhead: clamp01(project(timelineSec)),
            zoom: zoomFactor,
            phase,
        };
    }

    // Cached DOM refs + cached container widths so rAF NEVER causes layout thrashing!
    let _seekDomCache = null;
    function getSeekDomCache() {
        if (_seekDomCache && _seekDomCache[0]?.container?.isConnected) return _seekDomCache;
        const makeEntry = (prefix) => {
            const container = document.getElementById(`${prefix}seek-bar-container`);
            const overlay = document.getElementById(`${prefix}intermix-seek-overlay`);
            const span = document.getElementById(`${prefix}intermix-bridge-span`);
            const m1 = document.getElementById(`${prefix}intermix-marker-1`);
            const m2 = document.getElementById(`${prefix}intermix-marker-2`);
            const entry = { container, overlay, span, m1, m2, width: container ? container.offsetWidth : 0 };
            if (container && typeof ResizeObserver !== 'undefined') {
                const ro = new ResizeObserver(() => { entry.width = container.offsetWidth || 0; });
                ro.observe(container);
            }
            return entry;
        };
        _seekDomCache = [makeEntry(''), makeEntry('fs-')];
        return _seekDomCache;
    }

    function applySeekbarOverlayDom(geom) {
        const targets = getSeekDomCache();
        for (let i = 0; i < targets.length; i++) {
            const t = targets[i];
            if (!t.container || !t.overlay) continue;
            if (!geom || (!geom.active && !geom.showUpcomingMarker)) {
                if (t.overlay._vis !== false) {
                    t.overlay._vis = false;
                    t.container.classList.remove('is-intermixing', 'has-intermix-cue');
                    t.overlay.style.opacity = '0';
                }
                continue;
            }

            const w = t.width || t.container.offsetWidth || 1;
            const x1Px = geom.x1 * w;
            const x2Px = geom.x2 * w;
            const spanW = Math.max(2, x2Px - x1Px);

            t.overlay._vis = true;
            if (geom.active) {
                t.container.classList.add('is-intermixing');
                t.container.classList.remove('has-intermix-cue');
                t.overlay.style.opacity = String(Math.max(0.05, geom.zoom));
            } else {
                t.container.classList.remove('is-intermixing');
                t.container.classList.add('has-intermix-cue');
                t.overlay.style.opacity = '0.55';
            }

            // Pure GPU compositor transforms — zero layout reflow!
            if (t.span) {
                t.span.style.transform = `translate3d(${x1Px.toFixed(2)}px, -50%, 0) scaleX(${(spanW / w).toFixed(5)})`;
            }
            if (t.m1) {
                t.m1.style.transform = `translate3d(${x1Px.toFixed(2)}px, -50%, 0)`;
                t.m1.style.opacity = geom.active ? String(clamp01(geom.zoom * 1.25)) : '0.7';
            }
            if (t.m2) {
                t.m2.style.transform = `translate3d(${x2Px.toFixed(2)}px, -50%, 0)`;
                t.m2.style.opacity = geom.active ? String(clamp01(geom.zoom * 1.25)) : '0';
            }
        }
    }

    // =========================================================================
    // 5. LIVE STREAM AUTOMIX ORCHESTRATOR (SINGLE rAF LOOP, ZERO LAG)
    // =========================================================================
    const engine = {
        enabled: readEnabledPref(),
        prepared: null,
        preparingKey: null,
        cueHint: null,
        prepAbort: null,
        active: false,
        bridgePlaying: false,
        pausedOffset: 0,
        bridgeStartCtx: 0,
        bridgeSource: null,
        bridgeBlobUrl: null,
        bridgeAudioEl: null,
        midpointCommitted: false,
        trackBPreloaded: false,
        trackBWarmed: false,
        spliceOutStarted: false,
        suppressAudioEvents: false,
        zoomPhase: 'idle',
        zoomStartPerf: 0,
        zoomOutDone: false,
        lastZoomOutMeta: null,
        lastPaintedSecond: -1,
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
                    this.enabled ? 'Automix enabled' : 'Automix turned off',
                    this.enabled ? 'success' : 'info',
                    2200
                );
            }
        },

        toggle() {
            this.setEnabled(!this.enabled);
        },

        syncToggleButtons() {
            ['btn-automix-queue', 'btn-automix-player'].forEach((id) => {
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

        setCueTransitionHint(hint) {
            if (!hint || !hint.fromTrackId || !hint.toTrackId) {
                this.cueHint = null;
                return;
            }
            this.cueHint = {
                fromTrackId: String(hint.fromTrackId),
                toTrackId: String(hint.toTrackId),
                exitSec: Number.isFinite(Number(hint.exitSec)) ? Number(hint.exitSec) : null,
                entrySec: Number.isFinite(Number(hint.entrySec)) ? Number(hint.entrySec) : 0,
                overlapBars: [4, 8].includes(Number(hint.overlapBars)) ? Number(hint.overlapBars) : null,
                entryLabel: String(hint.entryLabel || ''),
            };
            if (!this.active) {
                this.clearPrepared();
            }
        },

        clearCueTransitionHint() {
            this.cueHint = null;
            if (!this.active) {
                this.clearPrepared();
            }
        },

        getPreparedBridgeTiming() {
            if (!this.prepared || !this.prepared.bridge) return null;
            const b = this.prepared.bridge;
            return {
                trackAId: this.prepared.trackA?.id || null,
                trackBId: this.prepared.trackB?.id || null,
                handoffInSec: b.handoffInSec,
                aCutIn: b.aCutIn,
                bStart: b.bStart,
                overlapDur: b.overlapDur,
            };
        },

        async prepareForCurrentAndNext() {
            if (!this.enabled) return;
            if (typeof state === 'undefined' || !state.currentTrack) return;
            if (state.repeat === 2) return;
            if (typeof getUpcomingTrack !== 'function') return;

            const trackA = state.currentTrack;
            const trackB = getUpcomingTrack();
            if (!trackA || !trackB || !trackA.id || !trackB.id || trackA.id === trackB.id) {
                this.clearPrepared();
                return;
            }

            const activeHint = (
                this.cueHint &&
                this.cueHint.fromTrackId === trackA.id &&
                this.cueHint.toTrackId === trackB.id
            ) ? this.cueHint : null;
            const hintSig = activeHint
                ? `::${Math.round(activeHint.exitSec || 0)}:${Math.round(activeHint.entrySec || 0)}`
                : '';
            const pairKey = `${trackA.id}::${trackB.id}${hintSig}`;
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
                    fetchAndAnalyzeTrack(trackA, abortCtrl.signal, { preferLiveAudioSrc: true }),
                    fetchAndAnalyzeTrack(trackB, abortCtrl.signal),
                ]);
                if (abortCtrl.signal.aborted) return;
                if (!dataA || !dataB) return;

                const bridge = await renderIntermixBridge(dataA.buffer, dataA.analysis, dataB.buffer, dataB.analysis, activeHint);
                if (abortCtrl.signal.aborted || !bridge) return;

                if (!state.currentTrack || state.currentTrack.id !== trackA.id) return;

                this.prepared = {
                    pairKey,
                    trackA: { ...trackA, url: dataA.url || trackA.url },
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

        // Called by main.js's single playhead rAF loop
        onPlaybackTick() {
            if (!this.enabled) return false;
            if (this.active) {
                this._stepBridgeFrame();
                return true;
            }
            if (this.zoomPhase === 'zoom-out' && this.lastZoomOutMeta) {
                this._paintZoomOutFrame();
                return true;
            }

            if (typeof audio === 'undefined' || !audio || audio.paused || audio.ended) return false;
            if (!Number.isFinite(audio.duration) || audio.duration <= 0) return false;
            if (typeof state === 'undefined' || state.repeat === 2) return false;

            const cur = audio.currentTime;
            const remaining = audio.duration - cur;

            const cueTargetExit = (
                this.cueHint &&
                state.currentTrack &&
                this.cueHint.fromTrackId === state.currentTrack.id &&
                Number.isFinite(this.cueHint.exitSec)
            ) ? this.cueHint.exitSec : null;
            const timeToExit = cueTargetExit !== null ? (cueTargetExit - cur) : remaining;

            if (timeToExit <= PREPARE_LEAD_SEC && !this.prepared && !this.preparingKey) {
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

            if (cur < b.handoffInSec) {
                applySeekbarOverlayDom(computeScalingSeekbarGeometry({
                    phase: 'normal-a',
                    zoom: 0,
                    durA,
                    durB: b.durB,
                    aCutIn: b.aCutIn,
                    overlapDur: b.overlapDur,
                    bEntryEndSec: b.bEntryEndSec,
                    timelineSec: cur,
                }));
                return false;
            }

            if (cur >= b.handoffInSec && cur < b.aCutIn + 1.5) {
                this._engageBridge(cur);
                this._stepBridgeFrame();
                return true;
            }

            return false;
        },

        _engageBridge(currentTrackATime) {
            if (this.active || !this.prepared) return;
            const { bridge, trackB, trackBUrl } = this.prepared;
            const offset = Math.max(0, Math.min(bridge.preSec + 0.5, currentTrackATime - bridge.handoffInSec));

            // Ensure desktop unified EQ bus is initialized before splicing
            if (typeof setupAudioContext === 'function' && !(window.dtunesAudioBus && window.dtunesAudioBus.isReady())) {
                setupAudioContext();
            }

            this.active = true;
            this.bridgePlaying = true;
            this.pausedOffset = offset;
            this.midpointCommitted = false;
            this.trackBPreloaded = false;
            this.trackBWarmed = false;
            this.spliceOutStarted = false;
            this.zoomPhase = 'idle';
            this.zoomOutDone = false;
            this.lastPaintedSecond = -1;

            const bus = window.dtunesAudioBus;
            const useWebAudio = Boolean(bus && bus.isReady && bus.isReady());

            if (useWebAudio) {
                const ac = bus.getContext();
                if (ac.state === 'suspended') ac.resume().catch(() => {});
                if (bus.setBridgeGainCompensation) bus.setBridgeGainCompensation(bridge.edgeGainComp || 1.0);
                bus.syncVolume(audio.muted ? 0 : audio.volume);

                const src = ac.createBufferSource();
                src.buffer = bridge.rendered;
                src.connect(bus.getBridgeInput());

                const now = ac.currentTime;
                const mainGain = bus.getMainGain();
                const bridgeFade = bus.getBridgeFadeGain();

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

                if (this.spliceInTimer) clearTimeout(this.spliceInTimer);
                this.spliceInTimer = setTimeout(() => {
                    this.spliceInTimer = null;
                    if (!this.active) return;
                    this._silentlyPreloadTrackB(trackB, trackBUrl, bridge);
                }, Math.ceil(SPLICE_IN_XFADE_SEC * 1000) + 25);
            } else {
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

            if (typeof recommendationEvents !== 'undefined' && trackA && recommendationEvents.completedSongId !== trackA.id) {
                recommendationEvents.completedSongId = trackA.id;
                recommendationEvents.record('play_complete', trackA, {
                    playDurationSeconds: Math.floor(this.prepared.bridge.aCutIn),
                    songDurationSeconds: Math.floor(this.prepared.bridge.durA),
                });
            }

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

            if (Math.abs((audio.currentTime || 0) - expectedB) > 0.025) {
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

        // Single-loop frame update called directly from main.js's tickPlayhead
        _stepBridgeFrame() {
            if (!this.active || !this.prepared) return;
            const b = this.prepared.bridge;
            const elapsed = this.getBridgeElapsed();
            const durA = b.durA || 1;
            const durB = (Number.isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (b.durB || 1);

            if (!this.midpointCommitted && elapsed >= b.tSwap) {
                this._commitMidpointTrackB();
            }
            if (!this.trackBWarmed && elapsed >= b.totalDur - TRACK_B_PRECUE_LEAD_SEC) {
                this._warmStartTrackB(b, elapsed);
            }
            if (!this.spliceOutStarted && elapsed >= b.totalDur - SPLICE_OUT_XFADE_SEC - 0.03) {
                this._beginSpliceOutToTrackB(b, elapsed);
            }
            if (this.midpointCommitted && typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) {
                lyricsManager.syncTime(b.bPosAt(elapsed));
            }

            // Map elapsed bridge time onto the unified continuous camera timeline
            const t1 = b.aCutIn;
            const t2 = b.aCutIn + b.overlapDur;
            let timelineSec;
            if (elapsed <= b.tEnd) {
                timelineSec = b.handoffInSec + elapsed;
            } else {
                const curBTime = b.bPosAt(elapsed);
                timelineSec = t2 + Math.max(0, curBTime - b.bEntryEndSec);
            }

            let geom;
            if (elapsed < b.preSec) {
                geom = computeScalingSeekbarGeometry({
                    phase: 'normal-a',
                    zoom: 0,
                    durA,
                    durB,
                    aCutIn: t1,
                    overlapDur: b.overlapDur,
                    bEntryEndSec: b.bEntryEndSec,
                    timelineSec,
                });
                this._paintSeekbarTimeAndPlayhead(geom, b.handoffInSec + elapsed, durA);
            } else if (elapsed <= b.tEnd) {
                if (this.zoomPhase === 'idle') {
                    this.zoomPhase = 'zoom-in';
                    this.zoomStartPerf = performance.now();
                }
                const zoomRaw = clamp01((performance.now() - this.zoomStartPerf) / ZOOM_IN_MS);
                if (zoomRaw >= 1) this.zoomPhase = 'in-bridge';
                geom = computeScalingSeekbarGeometry({
                    phase: this.zoomPhase,
                    zoom: zoomRaw,
                    durA,
                    durB,
                    aCutIn: t1,
                    overlapDur: b.overlapDur,
                    bEntryEndSec: b.bEntryEndSec,
                    timelineSec,
                });
                const displayCurr = this.midpointCommitted ? b.bPosAt(elapsed) : (b.handoffInSec + elapsed);
                const displayDur = this.midpointCommitted ? durB : durA;
                this._paintSeekbarTimeAndPlayhead(geom, displayCurr, displayDur);
            } else {
                const curBTime = b.bPosAt(elapsed);
                if (this.zoomOutDone) {
                    geom = {
                        active: false,
                        showUpcomingMarker: false,
                        x1: 0,
                        x2: 0,
                        playhead: clamp01(curBTime / Math.max(1, durB)),
                        zoom: 0,
                        phase: 'idle',
                    };
                    this._paintSeekbarTimeAndPlayhead(geom, curBTime, durB);
                } else {
                    if (this.zoomPhase !== 'zoom-out') {
                        this.zoomPhase = 'zoom-out';
                        this.zoomStartPerf = performance.now();
                        this.lastZoomOutMeta = { durA, durB, aCutIn: t1, overlapDur: b.overlapDur, bEntryEndSec: b.bEntryEndSec };
                    }
                    const zoomOutRaw = clamp01((performance.now() - this.zoomStartPerf) / ZOOM_OUT_MS);
                    geom = computeScalingSeekbarGeometry({
                        phase: 'zoom-out',
                        zoom: zoomOutRaw,
                        durA,
                        durB,
                        aCutIn: t1,
                        overlapDur: b.overlapDur,
                        bEntryEndSec: b.bEntryEndSec,
                        timelineSec,
                    });
                    this._paintSeekbarTimeAndPlayhead(geom, curBTime, durB);
                    if (zoomOutRaw >= 1) {
                        this.zoomOutDone = true;
                        this.zoomPhase = 'idle';
                        this.lastZoomOutMeta = null;
                        applySeekbarOverlayDom(null);
                    }
                }
            }
        },

        _paintZoomOutFrame() {
            if (!this.lastZoomOutMeta) {
                this.zoomPhase = 'idle';
                applySeekbarOverlayDom(null);
                return;
            }
            const m = this.lastZoomOutMeta;
            const liveDur = (Number.isFinite(audio.duration) && audio.duration > 0) ? audio.duration : m.durB;
            const liveCurr = Number.isFinite(audio.currentTime) ? audio.currentTime : m.bEntryEndSec;
            const zoomOutRaw = clamp01((performance.now() - this.zoomStartPerf) / ZOOM_OUT_MS);
            const t2 = m.aCutIn + m.overlapDur;
            const timelineSec = t2 + (liveCurr - m.bEntryEndSec);

            const geom = computeScalingSeekbarGeometry({
                phase: 'zoom-out',
                zoom: zoomOutRaw,
                durA: m.durA,
                durB: liveDur,
                aCutIn: m.aCutIn,
                overlapDur: m.overlapDur,
                bEntryEndSec: m.bEntryEndSec,
                timelineSec,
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
            // Only update DOM text nodes when the integer second changes (avoids 60fps text reflow)
            const secInt = Math.max(0, Math.floor(displayCurrSec));
            if (secInt !== this.lastPaintedSecond && typeof utils !== 'undefined' && utils.formatTime) {
                this.lastPaintedSecond = secInt;
                const fc = utils.formatTime(secInt);
                const fd = utils.formatTime(Math.max(0, Math.floor(displayDurSec)));
                const currEl = document.getElementById('seek-current-time');
                const durEl = document.getElementById('seek-duration-time');
                if (currEl) currEl.textContent = fc;
                if (durEl) durEl.textContent = fd;
                if (state.fullscreenMode) {
                    const fsCurrEl = document.getElementById('fs-curr-time');
                    const fsDurEl = document.getElementById('fs-dur-time');
                    if (fsCurrEl) fsCurrEl.textContent = fc;
                    if (fsDurEl) fsDurEl.textContent = fd;
                }
            }
            if (state.fullscreenMode) {
                const pct = geom.playhead * 100;
                const fsEdge = document.getElementById('fs-seek-edge-marker');
                const fsViz = document.getElementById('fs-visualizer-canvas');
                if (fsEdge) fsEdge.style.left = `${pct}%`;
                if (fsViz) fsViz.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
            }
        },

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
            // Smoothly animate waveform out instead of snapping flat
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
                if (bus.setBridgeGainCompensation) bus.setBridgeGainCompensation(bridge.edgeGainComp || 1.0);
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
            if (typeof window.__dtunesStartPlayheadTick === 'function') window.__dtunesStartPlayheadTick();
            return true;
        },

        handleSeekDuringBridge(normX) {
            if (!this.active || !this.prepared) return false;
            const { bridge, trackA } = this.prepared;
            const x = clamp01(normX);

            if (x >= MARKER_1_ZOOMED && x <= MARKER_2_ZOOMED) {
                const u = (x - MARKER_1_ZOOMED) / (MARKER_2_ZOOMED - MARKER_1_ZOOMED);
                const newBridgeSec = bridge.preSec + u * bridge.overlapDur;
                const wasPlaying = this.bridgePlaying;
                this.pauseBridge();
                this.pausedOffset = newBridgeSec;
                this.spliceOutStarted = false;
                this.trackBWarmed = false;
                if (wasPlaying) this.resumeBridge();
                else this._stepBridgeFrame();
                return true;
            }

            if (x > MARKER_2_ZOOMED) {
                const targetB = Math.min(bridge.durB - 0.5, bridge.bEntryEndSec + ((x - MARKER_2_ZOOMED) / (1 - MARKER_2_ZOOMED)) * Math.max(10, bridge.durB - bridge.bEntryEndSec));
                if (!this.midpointCommitted) this._commitMidpointTrackB();
                this._finishToTrackB();
                try { audio.currentTime = Math.max(0, targetB); } catch (_) {}
                return true;
            }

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
            this.zoomOutDone = false;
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

        _dsp: {
            analyzeTrackPrecision,
            chooseSmartOverlapBars,
            computeBestTempoMatch,
            computeMicroPhaseLock,
            computeScaleMorphSemitones,
            createTrackBPositionMapper,
            computeScalingSeekbarGeometry,
            makeEqualPowerCurve,
            makeLimiterCurve,
            computeEdgeGainCompensation,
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
