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
    const SPLICE_IN_XFADE_SEC = 0.090;
    const SPLICE_OUT_XFADE_SEC = 0.120;
    const TRACK_B_PRECUE_LEAD_SEC = 1.60;
    const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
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
    // 2. BIT-EXACT 44.1 kHz INTERMIX BRIDGE RENDERER (LR4 + 0 dB DRY EDGES)
    // =========================================================================
    const IS_IOS = (typeof navigator !== 'undefined') && (
        /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
        (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1)
    );

    function createLR4Chain(ctx, type, freq) {
        const f1 = ctx.createBiquadFilter();
        f1.type = type;
        f1.frequency.value = freq;
        f1.Q.value = Math.SQRT1_2;
        const f2 = ctx.createBiquadFilter();
        f2.type = type;
        f2.frequency.value = freq;
        f2.Q.value = Math.SQRT1_2;
        f1.connect(f2);
        return { input: f1, output: f2 };
    }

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

        if (aCutIn < 2.0 || overlapDur < 1.5 || b.duration < overlapDur + 3.0) return null;

        const beatLocked = tempoMatch.deltaPct <= BEAT_LOCK_MAX_PCT;
        const tempoRatioB = beatLocked ? tempoMatch.ratio : 1.0;

        const micro = beatLocked
            ? computeMicroPhaseLock(a, b, aCutIn, rawBStart, overlapDur, tempoRatioB)
            : { offsetSec: 0, offsetMs: 0, confidence: 0 };
        const bStart = Math.max(0, rawBStart + micro.offsetSec);

        // Generous dry lead-in & tail runway so splice-in and splice-out happen on 100% dry, unity-gain audio
        const preSec = Math.min(5.0, aCutIn);
        const postSec = Math.min(7.0, Math.max(3.5, b.duration - (bStart + overlapDur)));
        const totalDur = preSec + overlapDur + postSec;
        const handoffInSec = Math.max(0, aCutIn - preSec);

        const effectiveSemis = computeScaleMorphSemitones(a.key, b.key) * SCALE_MORPH_LOCKED;
        const semiToRatio = (st) => Math.pow(2, st / 12);

        const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (!OfflineCtx) return null;

        // Always render at exact SR = 44100 Hz
        const offCtx = new OfflineCtx(2, Math.ceil(totalDur * SR), SR);
        const shimmerIR = buildShimmerImpulse(offCtx, 2.0);

        const tSwap = preSec + overlapDur * 0.50;
        const tEnd = preSec + overlapDur;
        const hasTempoGlide = beatLocked && Math.abs(tempoRatioB - 1.0) > 0.0005;
        const tGlideEnd = hasTempoGlide ? Math.min(totalDur, tEnd + 2.2) : tEnd;
        const bPosAt = createTrackBPositionMapper(bStart, preSec, overlapDur, tempoRatioB, beatLocked, totalDur);

        // Equal-power transition windows between bit-exact dry edges and the DSP mix bus
        const dryInEnd = Math.max(0.05, preSec - 0.04);
        const dryInStart = Math.max(0, dryInEnd - 0.30);
        const dryOutStart = Math.min(totalDur - 0.45, Math.max(tEnd + 0.05, tGlideEnd + 0.08));
        const dryOutEnd = Math.min(totalDur - 0.05, dryOutStart + 0.36);
        const canDryIn = dryInEnd - dryInStart >= 0.05;
        const canDryOut = dryOutEnd - dryOutStart >= 0.05 && (b.duration - bPosAt(dryOutStart)) > 0.5;

        // DSP Mix Bus (active across the intermixed overlap + tempo glide)
        const masterGain = offCtx.createGain();
        masterGain.gain.value = 0.94;
        const shaper = offCtx.createWaveShaper();
        shaper.curve = makeLimiterCurve();
        const mixOutGain = offCtx.createGain();
        if (canDryIn) {
            mixOutGain.gain.setValueAtTime(0.0, 0);
            mixOutGain.gain.setValueCurveAtTime(makeEqualPowerCurve(true), dryInStart, dryInEnd - dryInStart);
        } else {
            mixOutGain.gain.setValueAtTime(1.0, 0);
        }
        if (canDryOut) {
            mixOutGain.gain.setValueCurveAtTime(makeEqualPowerCurve(false), dryOutStart, dryOutEnd - dryOutStart);
        }
        masterGain.connect(shaper);
        shaper.connect(mixOutGain);
        mixOutGain.connect(offCtx.destination);

        // Bit-exact 0.00 dB dry Track A lead-in so Part 1 -> Part 2 has ZERO loudness or phase step
        if (canDryIn) {
            const dryASrc = offCtx.createBufferSource();
            dryASrc.buffer = bufA;
            const dryAGain = offCtx.createGain();
            dryAGain.gain.setValueAtTime(1.0, 0);
            dryAGain.gain.setValueCurveAtTime(makeEqualPowerCurve(false), dryInStart, dryInEnd - dryInStart);
            dryASrc.connect(dryAGain);
            dryAGain.connect(offCtx.destination);
            dryASrc.start(0, handoffInSec, dryInEnd + 0.05);
        }

        // Bit-exact 0.00 dB dry Track B tail so Part 2 -> Part 3 has ZERO loudness or phase step
        if (canDryOut) {
            const dryBSrc = offCtx.createBufferSource();
            dryBSrc.buffer = bufB;
            const dryBGain = offCtx.createGain();
            dryBGain.gain.setValueAtTime(0.0, 0);
            dryBGain.gain.setValueCurveAtTime(makeEqualPowerCurve(true), dryOutStart, dryOutEnd - dryOutStart);
            dryBSrc.connect(dryBGain);
            dryBGain.connect(offCtx.destination);
            const dryBOffset = Math.max(0, bPosAt(dryOutStart));
            dryBSrc.start(dryOutStart, dryBOffset, Math.max(0.1, totalDur - dryOutStart + 0.1));
        }

        // TRACK A — Sub/Kick (<160 Hz, 4th-order Linkwitz-Riley for 0 dB flat sum)
        const srcABeat = offCtx.createBufferSource();
        srcABeat.buffer = bufA;
        const filtASub = createLR4Chain(offCtx, 'lowpass', 160);
        const gainABeat = offCtx.createGain();
        gainABeat.gain.setValueAtTime(1.0, 0);
        gainABeat.gain.setValueAtTime(1.0, preSec);
        if (beatLocked) {
            gainABeat.gain.setValueAtTime(1.0, tSwap - 0.03);
            gainABeat.gain.linearRampToValueAtTime(0.0, tSwap + 0.02);
        } else {
            gainABeat.gain.linearRampToValueAtTime(0.0, preSec + overlapDur * 0.35);
        }
        srcABeat.connect(filtASub.input); filtASub.output.connect(gainABeat); gainABeat.connect(masterGain);
        srcABeat.start(0, handoffInSec, preSec + overlapDur + 0.2);

        // TRACK A — Dry Mid/High Lead (>160 Hz LR4, Strict Vocal Pocket)
        const srcALead = offCtx.createBufferSource();
        srcALead.buffer = bufA;
        const filtALead = createLR4Chain(offCtx, 'highpass', 160);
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
        srcALead.connect(filtALead.input); filtALead.output.connect(filtAPocket); filtAPocket.connect(gainADry); gainADry.connect(masterGain);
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

        // TRACK B — Single Sample-Locked Clock across Sub & Lead (LR4 160 Hz crossover)
        const mkSrcBLocked = () => {
            const s = offCtx.createBufferSource();
            s.buffer = bufB;
            s.playbackRate.setValueAtTime(tempoRatioB, preSec);
            if (hasTempoGlide) {
                s.playbackRate.setValueAtTime(tempoRatioB, tEnd);
                s.playbackRate.linearRampToValueAtTime(1.0, tGlideEnd);
            }
            return s;
        };
        const maxReadB = (overlapDur + postSec) / Math.min(1.0, tempoRatioB) + 1.5;

        const srcBBeat = mkSrcBLocked();
        const filtBSub = createLR4Chain(offCtx, 'lowpass', 160);
        const gainBBeat = offCtx.createGain();
        gainBBeat.gain.setValueAtTime(0.0, 0);
        if (beatLocked) {
            gainBBeat.gain.setValueAtTime(0.0, tSwap - 0.03);
            gainBBeat.gain.linearRampToValueAtTime(1.0, tSwap + 0.02);
        } else {
            gainBBeat.gain.setValueAtTime(0.0, preSec + overlapDur * 0.35);
            gainBBeat.gain.linearRampToValueAtTime(1.0, preSec + overlapDur * 0.65);
        }
        srcBBeat.connect(filtBSub.input); filtBSub.output.connect(gainBBeat); gainBBeat.connect(masterGain);
        srcBBeat.start(preSec, bStart, maxReadB);

        const srcBLead = mkSrcBLocked();
        const filtBLead = createLR4Chain(offCtx, 'highpass', 160);
        const gainBLead = offCtx.createGain();
        gainBLead.gain.setValueAtTime(0.0, 0);
        gainBLead.gain.setValueAtTime(0.0, preSec);
        gainBLead.gain.linearRampToValueAtTime(0.62, tSwap);
        gainBLead.gain.linearRampToValueAtTime(1.0, tEnd);
        srcBLead.connect(filtBLead.input); filtBLead.output.connect(gainBLead); gainBLead.connect(masterGain);
        srcBLead.start(preSec, bStart, maxReadB);

        const rendered = await offCtx.startRendering();
        const bPosAtFinal = createTrackBPositionMapper(bStart, preSec, overlapDur, tempoRatioB, beatLocked, rendered.duration);
        const edgeGainComp = computeEdgeGainCompensation(bufA, rendered, handoffInSec, preSec);

        return {
            rendered,
            aCutIn,
            handoffInSec,
            preSec,
            overlapDur,
            tSwap,
            tEnd,
            tGlideEnd,
            dryOutEnd,
            postSec,
            totalDur: rendered.duration,
            bStart,
            bEntryEndSec: bPosAtFinal(tEnd),
            bResumeAtEnd: bPosAtFinal(rendered.duration),
            bPosAt: bPosAtFinal,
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
    // 3. CORS-SAFE CHUNKED AUDIO FETCHER + iOS-SAFE 44.1 kHz DECODER + LRU CACHE
    // =========================================================================
    const trackCache = new Map();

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

    function decodeWithContextCompat(ctx, arrayBuffer) {
        return new Promise((resolve, reject) => {
            try {
                const copy = arrayBuffer.slice(0);
                let settled = false;
                const done = (buf) => { if (!settled) { settled = true; resolve(buf); } };
                const fail = (err) => { if (!settled) { settled = true; reject(err || new Error('decodeAudioData failed')); } };
                const maybePromise = ctx.decodeAudioData(copy, done, fail);
                if (maybePromise && typeof maybePromise.then === 'function') {
                    maybePromise.then(done, fail);
                }
            } catch (err) {
                reject(err);
            }
        });
    }

    // Dedicated 44.1 kHz OfflineAudioContext decoder (128-frame quantum for iOS WebKit compatibility)
    async function decodeAt44100(arrayBuffer) {
        const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (OfflineCtx) {
            try {
                const decoderCtx = new OfflineCtx(2, 128, SR);
                return await decodeWithContextCompat(decoderCtx, arrayBuffer);
            } catch (_) {
                // Fall through to AudioContext fallback on older WebKit builds
            }
        }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        let ac = null;
        try {
            ac = new AC({ sampleRate: SR });
        } catch (_) {
            ac = new AC();
        }
        try {
            return await decodeWithContextCompat(ac, arrayBuffer);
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

    function seekAudioElementSafely(el, targetSec) {
        if (!el || !Number.isFinite(targetSec)) return;
        const safeT = Math.max(0, targetSec);
        const apply = () => {
            try {
                const maxT = Number.isFinite(el.duration) && el.duration > 0 ? Math.max(0, el.duration - 0.05) : safeT;
                el.currentTime = Math.min(safeT, maxT);
            } catch (_) {}
        };
        if (el.readyState >= 1) {
            apply();
        } else {
            const onMeta = () => {
                el.removeEventListener('loadedmetadata', onMeta);
                apply();
            };
            el.addEventListener('loadedmetadata', onMeta);
        }
    }

    // =========================================================================
    // 4. GOOGLE MAPS-STYLE 1D CAMERA SEEKBAR PROJECTION (WITH EXACT INVERSE)
    // =========================================================================
    function easeInOutCubic(t) {
        const x = clamp01(t);
        return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    }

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
            camStart,
            camEnd,
        };
    }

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
    // 5. LIVE STREAM INTERMIX ORCHESTRATOR (iOS + ANDROID + DESKTOP)
    // =========================================================================
    let _persistentBridgeEl = null;
    let _bridgeElUnlocked = false;

    function getPersistentBridgeAudioEl() {
        if (typeof document === 'undefined') return null;
        if (_persistentBridgeEl && _persistentBridgeEl.isConnected) return _persistentBridgeEl;
        let el = document.getElementById('intermix-bridge-audio');
        if (!el && document.body) {
            el = document.createElement('audio');
            el.id = 'intermix-bridge-audio';
            el.setAttribute('playsinline', '');
            el.setAttribute('webkit-playsinline', '');
            el.preload = 'auto';
            el.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0.001;pointer-events:none;width:1px;height:1px;';
            document.body.appendChild(el);
        }
        _persistentBridgeEl = el;
        return el;
    }

    function unlockMobileAudioOnGesture() {
        try {
            if (typeof navigator !== 'undefined' && navigator.audioSession && 'type' in navigator.audioSession) {
                navigator.audioSession.type = 'playback';
            }
        } catch (_) {}
        if (_bridgeElUnlocked) return;
        const el = getPersistentBridgeAudioEl();
        if (!el) return;
        // Do not disturb if a real bridge blob is already loaded or playing
        if (el.src && el.src.startsWith('blob:')) {
            _bridgeElUnlocked = true;
            return;
        }
        try {
            el.src = SILENT_WAV_DATA_URI;
            el.muted = true;
            const p = el.play();
            if (p && typeof p.then === 'function') {
                p.then(() => {
                    try {
                        el.pause();
                        el.currentTime = 0;
                        el.muted = false;
                        _bridgeElUnlocked = true;
                    } catch (_) {}
                }).catch(() => {
                    el.muted = false;
                });
            }
        } catch (_) {
            try { el.muted = false; } catch (__) {}
        }
    }

    const engine = {
        enabled: readEnabledPref(),
        prepared: null,
        preparingKey: null,
        prepAbort: null,
        active: false,
        bridgePlaying: false,
        pausedOffset: 0,
        bridgeStartCtx: 0,
        bridgeSource: null,
        bridgeBlobUrl: null,
        bridgeAudioEl: null,
        midpointCommitted: false,
        _preCommitQueueState: null,
        trackBPreloaded: false,
        trackBWarmed: false,
        spliceInDone: false,
        spliceOutStarted: false,
        suppressAudioEvents: false,
        zoomPhase: 'idle',
        zoomStartPerf: 0,
        zoomOutDone: false,
        lastZoomOutMeta: null,
        lastGeom: null,
        lastPaintedSecond: -1,
        rafId: 0,
        spliceInTimer: null,
        spliceOutTimer: null,
        _pllRafId: 0,

        isEnabled() {
            return Boolean(this.enabled);
        },

        unlockMobileAudio() {
            unlockMobileAudioOnGesture();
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
                    this.enabled ? 'Intermix enabled' : 'Intermix turned off',
                    this.enabled ? 'success' : 'info',
                    2200
                );
            }
        },

        toggle() {
            this.unlockMobileAudio();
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
                    fetchAndAnalyzeTrack(trackA, abortCtrl.signal, { preferLiveAudioSrc: true }),
                    fetchAndAnalyzeTrack(trackB, abortCtrl.signal),
                ]);
                if (abortCtrl.signal.aborted) return;
                if (!dataA || !dataB) return;

                const bridge = await renderIntermixBridge(dataA.buffer, dataA.analysis, dataB.buffer, dataB.analysis);
                if (abortCtrl.signal.aborted || !bridge) return;
                if (!state.currentTrack || state.currentTrack.id !== trackA.id) return;

                // Pre-encode & pre-load bridge WAV blob in the background on mobile so handoff has 0ms stall
                let preloadedBlobUrl = null;
                const bus = window.dtunesAudioBus;
                const useWebAudio = Boolean(bus && bus.isReady && bus.isReady());
                if (!useWebAudio) {
                    preloadedBlobUrl = encodeAudioBufferToWavBlobUrl(bridge.rendered);
                    const bEl = getPersistentBridgeAudioEl();
                    if (bEl && !this.active) {
                        try {
                            if (this.prepared?.preloadedBlobUrl && this.prepared.preloadedBlobUrl !== preloadedBlobUrl) {
                                URL.revokeObjectURL(this.prepared.preloadedBlobUrl);
                            }
                            bEl.pause();
                            bEl.muted = false;
                            bEl.playbackRate = 1.0;
                            bEl.src = preloadedBlobUrl;
                            bEl.load();
                        } catch (_) {}
                    }
                }

                this.prepared = {
                    pairKey,
                    trackA: { ...trackA, url: dataA.url || trackA.url },
                    trackB: { ...trackB, url: dataB.url || trackB.url },
                    bridge,
                    trackBUrl: dataB.url || trackB.url,
                    preloadedBlobUrl,
                };

                // Inform lyrics engine so Track B lyrics pre-fetch and intermix handoff divider renders
                if (typeof lyricsManager !== 'undefined' && typeof lyricsManager.setIntermixPlan === 'function') {
                    lyricsManager.setIntermixPlan({
                        trackA: this.prepared.trackA,
                        trackB: this.prepared.trackB,
                        aCutIn: bridge.aCutIn,
                        handoffInSec: bridge.handoffInSec,
                        preSec: bridge.preSec,
                        overlapDur: bridge.overlapDur,
                        tSwap: bridge.tSwap,
                        tEnd: bridge.tEnd,
                        bStart: bridge.bStart,
                        bEntryEndSec: bridge.bEntryEndSec,
                        bPosAt: bridge.bPosAt,
                    });
                }
            } catch (err) {
                if (!abortCtrl.signal.aborted) {
                    console.warn('[DTunes Intermix] Background prepare skipped:', err?.message || err);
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
                if (this.prepared?.preloadedBlobUrl) {
                    try { URL.revokeObjectURL(this.prepared.preloadedBlobUrl); } catch (_) {}
                }
                this.prepared = null;
                if (this.zoomPhase === 'idle') applySeekbarOverlayDom(null);
                if (typeof lyricsManager !== 'undefined' && typeof lyricsManager.clearIntermixPlan === 'function') {
                    lyricsManager.clearIntermixPlan(false);
                }
            }
        },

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

            if (cur < b.handoffInSec) {
                const geom = computeScalingSeekbarGeometry({
                    phase: 'normal-a',
                    zoom: 0,
                    durA,
                    durB: b.durB,
                    aCutIn: b.aCutIn,
                    overlapDur: b.overlapDur,
                    bEntryEndSec: b.bEntryEndSec,
                    timelineSec: cur,
                });
                this.lastGeom = geom;
                applySeekbarOverlayDom(geom);
                return false;
            }

            // Engage smoothly at ANY point in [handoffInSec, aCutIn + overlapDur) — including after seeking!
            if (cur >= b.handoffInSec && cur < b.aCutIn + b.overlapDur - 0.15) {
                this._engageBridge(cur);
                this._stepBridgeFrame();
                return true;
            }

            return false;
        },

        _stopPllLoop() {
            if (this._pllRafId) {
                cancelAnimationFrame(this._pllRafId);
                this._pllRafId = 0;
            }
        },

        _engageBridge(currentTrackATime, { immediateOffset = null } = {}) {
            if (this.active || !this.prepared) return;
            const { bridge, trackB, trackBUrl, preloadedBlobUrl } = this.prepared;
            const offset = immediateOffset !== null
                ? Math.max(0, Math.min(bridge.totalDur - 0.25, immediateOffset))
                : Math.max(0, Math.min(bridge.tEnd - 0.15, currentTrackATime - bridge.handoffInSec));

            if (typeof setupAudioContext === 'function' && !(window.dtunesAudioBus && window.dtunesAudioBus.isReady())) {
                setupAudioContext();
            }

            this.active = true;
            this.bridgePlaying = true;
            this.pausedOffset = offset;
            this.midpointCommitted = false;
            this._preCommitQueueState = null;
            this.trackBPreloaded = false;
            this.trackBWarmed = false;
            this.spliceInDone = false;
            this.spliceOutStarted = false;
            this.zoomPhase = offset >= bridge.preSec ? 'in-bridge' : 'idle';
            this.zoomOutDone = false;
            this.lastPaintedSecond = -1;
            this._stopPllLoop();

            const bus = window.dtunesAudioBus;
            const useWebAudio = Boolean(bus && bus.isReady && bus.isReady());

            if (useWebAudio) {
                const ac = bus.getContext();
                if (ac.state === 'suspended') ac.resume().catch(() => {});
                if (bus.setBridgeGainCompensation) bus.setBridgeGainCompensation(1.0);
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
                    this.spliceInDone = true;
                    this._silentlyPreloadTrackB(trackB, trackBUrl, bridge);
                }, Math.ceil(SPLICE_IN_XFADE_SEC * 1000) + 25);
            } else {
                // Mobile path: persistent pre-unlocked <audio> element (works on iOS Safari & Android Chrome!)
                try {
                    const blobUrl = preloadedBlobUrl || encodeAudioBufferToWavBlobUrl(bridge.rendered);
                    if (!preloadedBlobUrl) this.prepared.preloadedBlobUrl = blobUrl;
                    this.bridgeBlobUrl = blobUrl;

                    const bEl = getPersistentBridgeAudioEl() || new Audio();
                    bEl.preload = 'auto';
                    bEl.setAttribute('playsinline', '');
                    bEl.setAttribute('webkit-playsinline', '');
                    bEl.muted = false;
                    bEl.playbackRate = 1.0;

                    if (bEl.src !== blobUrl) {
                        bEl.src = blobUrl;
                        bEl.load();
                    }
                    this.bridgeAudioEl = bEl;

                    bEl.onended = () => {
                        if (this.active && !this.spliceOutStarted && this.bridgeAudioEl === bEl) {
                            this._finishToTrackB();
                        }
                    };

                    if (IS_IOS) {
                        // iOS Safari: volume is read-only (always 1.0).
                        // Pre-loaded WAV in RAM + bit-exact 0 dB dry Track A lead-in -> instantaneous sample-aligned cut!
                        seekAudioElementSafely(bEl, offset);
                        const onPlaying = () => {
                            bEl.removeEventListener('playing', onPlaying);
                            if (!this.active) return;
                            this.spliceInDone = true;
                            this._silentlyPreloadTrackB(trackB, trackBUrl, bridge);
                        };
                        bEl.addEventListener('playing', onPlaying);
                        const playPromise = bEl.play();
                        if (playPromise && typeof playPromise.then === 'function') {
                            playPromise.catch(() => {
                                bEl.removeEventListener('playing', onPlaying);
                                this.cancel('ios_play_failed');
                            });
                        }
                    } else {
                        // Android Chrome: writable volume -> silent PLL phase-lock (< 5ms) + 100ms equal-power crossfade!
                        const targetVol = audio.muted ? 0 : (Number.isFinite(audio.volume) ? audio.volume : 1);
                        bEl.volume = 0;
                        seekAudioElementSafely(bEl, offset);

                        bEl.play().then(() => {
                            if (!this.active || this.bridgeAudioEl !== bEl) return;
                            const lockStart = performance.now();
                            const runFadeIn = () => {
                                bEl.playbackRate = 1.0;
                                const t0 = performance.now();
                                const fadeStep = () => {
                                    if (!this.active || this.bridgeAudioEl !== bEl) return;
                                    const u = clamp01((performance.now() - t0) / 100);
                                    bEl.volume = targetVol * Math.sin(u * Math.PI * 0.5);
                                    audio.volume = targetVol * Math.cos(u * Math.PI * 0.5);
                                    if (u < 1) {
                                        this._pllRafId = requestAnimationFrame(fadeStep);
                                    } else {
                                        this._pllRafId = 0;
                                        bEl.volume = targetVol;
                                        audio.volume = targetVol;
                                        this.spliceInDone = true;
                                        this._silentlyPreloadTrackB(trackB, trackBUrl, bridge);
                                    }
                                };
                                this._pllRafId = requestAnimationFrame(fadeStep);
                            };

                            // If user jumped directly into the overlap (immediateOffset), fade immediately
                            if (immediateOffset !== null || audio.paused) {
                                runFadeIn();
                                return;
                            }

                            // Silent PLL phase-lock during the dry Track A lead-in runway
                            let correctedOnce = false;
                            const pllStep = () => {
                                if (!this.active || this.bridgeAudioEl !== bEl) return;
                                const targetBElTime = Math.max(0, audio.currentTime - bridge.handoffInSec);
                                const drift = targetBElTime - bEl.currentTime;
                                const waited = performance.now() - lockStart;

                                if (!correctedOnce && Math.abs(drift) > 0.14 && waited < 250) {
                                    correctedOnce = true;
                                    seekAudioElementSafely(bEl, targetBElTime + 0.015);
                                    this._pllRafId = requestAnimationFrame(pllStep);
                                    return;
                                }

                                if (Math.abs(drift) <= 0.005 || waited >= 450) {
                                    runFadeIn();
                                    return;
                                }

                                bEl.playbackRate = Math.max(0.94, Math.min(1.06, 1.0 + drift * 2.5));
                                this._pllRafId = requestAnimationFrame(pllStep);
                            };
                            this._pllRafId = requestAnimationFrame(pllStep);
                        }).catch(() => {
                            this.cancel('mobile_play_failed');
                        });
                    }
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
                audio.playbackRate = 1.0;
                if (trackBUrl) {
                    audio.crossOrigin = 'anonymous';
                    audio.preload = 'auto';
                    audio.src = trackBUrl;
                    audio.load();
                    const cueAtBridge = IS_IOS
                        ? Math.max(bridge.tEnd, bridge.totalDur - 0.10)
                        : Math.max(bridge.dryOutEnd || bridge.tEnd, bridge.totalDur - TRACK_B_PRECUE_LEAD_SEC);
                    const targetCue = Math.max(0, bridge.bPosAt(cueAtBridge));
                    seekAudioElementSafely(audio, targetCue);
                }
            } catch (_) {}
        },

        _warmStartTrackB(bridge, bridgeElapsed) {
            if (!this.active || this.trackBWarmed) return;
            this.trackBWarmed = true;
            // On iOS, volume is read-only so we must NOT start Track B early at volume=0
            if (IS_IOS) return;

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
                audio.playbackRate = 1.0;
                seekAudioElementSafely(audio, targetBTime);
                audio.play().then(() => {
                    if (!this.active || this.spliceOutStarted) return;
                    // Silently phase-lock Track B's clock to bPosAt(bridgeElapsed) BEFORE splice-out!
                    const alignStep = () => {
                        if (!this.active || this.spliceOutStarted) {
                            audio.playbackRate = 1.0;
                            return;
                        }
                        const elap = this.getBridgeElapsed();
                        const expected = bridge.bPosAt(elap);
                        const drift = expected - (audio.currentTime || 0);
                        if (Math.abs(drift) <= 0.004) {
                            audio.playbackRate = 1.0;
                        } else if (Math.abs(drift) > 0.25) {
                            audio.playbackRate = 1.0;
                            seekAudioElementSafely(audio, expected);
                        } else {
                            audio.playbackRate = Math.max(0.95, Math.min(1.05, 1.0 + drift * 2.2));
                        }
                        this._pllRafId = requestAnimationFrame(alignStep);
                    };
                    this._stopPllLoop();
                    this._pllRafId = requestAnimationFrame(alignStep);
                }).catch(() => {});
            } catch (_) {}
        },

        _commitMidpointTrackB() {
            if (this.midpointCommitted || !this.prepared) return;
            this.midpointCommitted = true;
            const { trackA, trackB } = this.prepared;

            // Snapshot queue pointers so seeking back before tSwap can peacefully revert!
            this._preCommitQueueState = {
                idx: state.idx,
                shufflePointer: state.shufflePointer,
                shiftedFromUserQueue: Boolean(state.userQueue && state.userQueue.length > 0 && state.userQueue[0]?.id === trackB.id),
            };

            if (typeof recommendationEvents !== 'undefined' && trackA && recommendationEvents.completedSongId !== trackA.id) {
                recommendationEvents.completedSongId = trackA.id;
                recommendationEvents.record('play_complete', trackA, {
                    playDurationSeconds: Math.floor(this.prepared.bridge.aCutIn),
                    songDurationSeconds: Math.floor(this.prepared.bridge.durA),
                });
            }

            if (this._preCommitQueueState.shiftedFromUserQueue) {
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
            if (typeof lyricsManager !== 'undefined' && lyricsManager.prefetchLyricsForTrack) {
                lyricsManager.prefetchLyricsForTrack(state.currentTrack);
            }
            if (window.listeningSession && window.listeningSession.start) {
                window.listeningSession.start(state.currentTrack);
            }
            if (typeof persist !== 'undefined' && persist.save) persist.save();
        },

        _revertMidpointToTrackA() {
            if (!this.midpointCommitted || !this.prepared) return;
            this.midpointCommitted = false;
            const { trackA, trackB } = this.prepared;
            const snap = this._preCommitQueueState;
            if (snap) {
                if (snap.shiftedFromUserQueue && state.userQueue) {
                    state.userQueue.unshift({ ...trackB });
                } else {
                    state.idx = snap.idx;
                    state.shufflePointer = snap.shufflePointer;
                }
            }
            this._preCommitQueueState = null;
            state.currentTrack = { ...trackA };
            if (typeof ui !== 'undefined') {
                if (ui.updateMetadata) ui.updateMetadata(state.currentTrack);
                if (ui.renderQueue) ui.renderQueue();
                if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
            }
        },

        _beginSpliceOutToTrackB(bridge, bridgeElapsed) {
            if (!this.active || this.spliceOutStarted) return;
            this.spliceOutStarted = true;
            this._stopPllLoop();
            if (!this.midpointCommitted) this._commitMidpointTrackB();

            audio.playbackRate = 1.0;
            const bus = window.dtunesAudioBus;
            const useWebAudio = Boolean(bus && bus.isReady && bus.isReady() && this.bridgeSource);
            const expectedB = Math.max(0, bridge.bPosAt(bridgeElapsed));

            if (IS_IOS) {
                // iOS Safari: start pre-cued Track B and pause bridgeEl the instant Track B outputs audio
                if (Math.abs((audio.currentTime || 0) - expectedB) > 0.12) {
                    seekAudioElementSafely(audio, expectedB);
                }
                const finishOnce = () => {
                    audio.removeEventListener('playing', finishOnce);
                    this._finishToTrackB();
                };
                audio.addEventListener('playing', finishOnce);
                audio.play().catch(() => {
                    audio.removeEventListener('playing', finishOnce);
                    this._finishToTrackB();
                });
                // Safety net in case 'playing' already fired
                if (this.spliceOutTimer) clearTimeout(this.spliceOutTimer);
                this.spliceOutTimer = setTimeout(() => {
                    this.spliceOutTimer = null;
                    audio.removeEventListener('playing', finishOnce);
                    if (this.active) this._finishToTrackB();
                }, 140);
                return;
            }

            // Desktop & Android: Track B is already PLL-locked to < 5ms! Do NOT re-seek unless wildly off.
            if (Math.abs((audio.currentTime || 0) - expectedB) > 0.15) {
                seekAudioElementSafely(audio, expectedB);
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
                const targetVol = audio.muted ? 0 : ((typeof window.dtunesVolume === 'number') ? window.dtunesVolume : 1);
                const bEl = this.bridgeAudioEl;
                const t0 = performance.now();
                const step = () => {
                    const u = clamp01((performance.now() - t0) / 120);
                    audio.volume = targetVol * Math.sin(u * Math.PI * 0.5);
                    if (bEl) bEl.volume = targetVol * Math.cos(u * Math.PI * 0.5);
                    if (u < 1) {
                        this._pllRafId = requestAnimationFrame(step);
                    } else {
                        this._pllRafId = 0;
                        audio.volume = targetVol;
                        this._finishToTrackB();
                    }
                };
                this._pllRafId = requestAnimationFrame(step);
            }
        },

        _finishToTrackB({ seekTargetB = null } = {}) {
            const prevPrepared = this.prepared;
            const curBTime = seekTargetB !== null
                ? seekTargetB
                : (Number.isFinite(audio.currentTime) ? audio.currentTime : (prevPrepared ? prevPrepared.bridge.bResumeAtEnd : 0));

            this._teardownBridgeNodes({ keepPersistentEl: true });
            this.active = false;
            this.bridgePlaying = false;
            this.suppressAudioEvents = false;
            this._preCommitQueueState = null;
            if (prevPrepared?.preloadedBlobUrl) {
                try { URL.revokeObjectURL(prevPrepared.preloadedBlobUrl); } catch (_) {}
            }
            this.prepared = null;

            audio.playbackRate = 1.0;
            const bus = window.dtunesAudioBus;
            if (bus && bus.isReady && bus.isReady()) {
                const ac = bus.getContext();
                bus.getMainGain().gain.cancelScheduledValues(ac.currentTime);
                bus.getMainGain().gain.setValueAtTime(1.0, ac.currentTime);
                bus.getBridgeFadeGain().gain.cancelScheduledValues(ac.currentTime);
                bus.getBridgeFadeGain().gain.setValueAtTime(0.0, ac.currentTime);
            }

            if (seekTargetB !== null) {
                seekAudioElementSafely(audio, seekTargetB);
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

            // Seamlessly hand off Intermix lyrics to Track B with zero reload flash
            if (typeof lyricsManager !== 'undefined' && prevPrepared?.trackB) {
                if (typeof lyricsManager.commitIntermixToTrackB === 'function') {
                    lyricsManager.commitIntermixToTrackB(prevPrepared.trackB, curBTime);
                } else if (lyricsManager.fetchLyricsForTrack) {
                    lyricsManager.fetchLyricsForTrack(prevPrepared.trackB);
                }
            }

            if (typeof primeNextTrack === 'function') primeNextTrack();
            setTimeout(() => this.prepareForCurrentAndNext(), 600);
        },

        _teardownBridgeNodes({ keepPersistentEl = true } = {}) {
            this._stopPllLoop();
            if (this.spliceInTimer) { clearTimeout(this.spliceInTimer); this.spliceInTimer = null; }
            if (this.spliceOutTimer) { clearTimeout(this.spliceOutTimer); this.spliceOutTimer = null; }
            if (this.bridgeSource) {
                try { this.bridgeSource.onended = null; this.bridgeSource.stop(); } catch (_) {}
                try { this.bridgeSource.disconnect(); } catch (_) {}
                this.bridgeSource = null;
            }
            if (this.bridgeAudioEl) {
                try {
                    this.bridgeAudioEl.onended = null;
                    this.bridgeAudioEl.pause();
                    this.bridgeAudioEl.playbackRate = 1.0;
                    if (!keepPersistentEl || this.bridgeAudioEl !== _persistentBridgeEl) {
                        this.bridgeAudioEl.src = '';
                    }
                } catch (_) {}
                this.bridgeAudioEl = null;
            }
            if (this.bridgeBlobUrl && (!this.prepared || this.bridgeBlobUrl !== this.prepared.preloadedBlobUrl)) {
                try { URL.revokeObjectURL(this.bridgeBlobUrl); } catch (_) {}
            }
            this.bridgeBlobUrl = null;
        },

        _stepBridgeFrame() {
            if (!this.active || !this.prepared) return;
            const b = this.prepared.bridge;
            const elapsed = this.getBridgeElapsed();
            const durA = b.durA || 1;
            const durB = (Number.isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (b.durB || 1);

            if (!this.midpointCommitted && elapsed >= b.tSwap) {
                this._commitMidpointTrackB();
            }
            const warmTrigger = Math.max(b.dryOutEnd || b.tEnd, b.totalDur - TRACK_B_PRECUE_LEAD_SEC);
            if (!this.trackBWarmed && elapsed >= warmTrigger) {
                this._warmStartTrackB(b, elapsed);
            }
            const spliceOutLead = IS_IOS ? 0.10 : (SPLICE_OUT_XFADE_SEC + 0.03);
            if (!this.spliceOutStarted && elapsed >= b.totalDur - spliceOutLead) {
                this._beginSpliceOutToTrackB(b, elapsed);
            }

            // Continuous Intermix-aware lyrics sync on EVERY phase of the bridge!
            if (typeof lyricsManager !== 'undefined') {
                if (typeof lyricsManager.syncIntermixTime === 'function') {
                    lyricsManager.syncIntermixTime(elapsed, b);
                } else if (this.midpointCommitted && lyricsManager.syncTime) {
                    lyricsManager.syncTime(b.bPosAt(elapsed));
                }
            }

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
                this.lastGeom = geom;
                this._paintSeekbarTimeAndPlayhead(geom, b.handoffInSec + elapsed, durA);
            } else if (elapsed <= b.tEnd) {
                if (this.zoomPhase === 'idle') {
                    this.zoomPhase = 'zoom-in';
                    this.zoomStartPerf = performance.now();
                }
                const zoomRaw = this.zoomPhase === 'in-bridge'
                    ? 1
                    : clamp01((performance.now() - this.zoomStartPerf) / ZOOM_IN_MS);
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
                this.lastGeom = geom;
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
                        phase: 'normal-b',
                        camStart: 0,
                        camEnd: durB,
                    };
                    this.lastGeom = geom;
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
                    this.lastGeom = geom;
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
            this.lastGeom = geom;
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
            this._stopPllLoop();
            if (this.bridgeSource) {
                try { this.bridgeSource.onended = null; this.bridgeSource.stop(); } catch (_) {}
                try { this.bridgeSource.disconnect(); } catch (_) {}
                this.bridgeSource = null;
            }
            if (this.bridgeAudioEl) {
                try { this.bridgeAudioEl.pause(); this.bridgeAudioEl.playbackRate = 1.0; } catch (_) {}
            }
            if (this.spliceInTimer) { clearTimeout(this.spliceInTimer); this.spliceInTimer = null; }
            if (this.spliceOutTimer) { clearTimeout(this.spliceOutTimer); this.spliceOutTimer = null; }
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
                if (bus.setBridgeGainCompensation) bus.setBridgeGainCompensation(1.0);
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
                this.bridgeAudioEl.playbackRate = 1.0;
                seekAudioElementSafely(this.bridgeAudioEl, offset);
                this.bridgeAudioEl.play().catch(() => {});
            }
            this.bridgePlaying = true;
            if (typeof viz !== 'undefined' && viz.start) viz.start();
            if (typeof window.__dtunesStartPlayheadTick === 'function') window.__dtunesStartPlayheadTick();
            return true;
        },

        // Peacefully exit the bridge back to Track A at targetA WITHOUT destroying this.prepared!
        _returnToTrackAAt(targetA) {
            if (!this.prepared) return;
            const { trackA } = this.prepared;
            const wasPlaying = this.bridgePlaying || state.playing;
            if (this.midpointCommitted) {
                this._revertMidpointToTrackA();
            }
            this._teardownBridgeNodes({ keepPersistentEl: true });
            this.active = false;
            this.bridgePlaying = false;
            this.suppressAudioEvents = false;
            this.zoomPhase = 'idle';
            this.zoomOutDone = false;
            this.lastZoomOutMeta = null;
            this.lastPaintedSecond = -1;

            const bus = window.dtunesAudioBus;
            if (bus && bus.isReady && bus.isReady()) {
                const ac = bus.getContext();
                bus.getMainGain().gain.cancelScheduledValues(ac.currentTime);
                bus.getMainGain().gain.setValueAtTime(1.0, ac.currentTime);
                bus.getBridgeFadeGain().gain.cancelScheduledValues(ac.currentTime);
                bus.getBridgeFadeGain().gain.setValueAtTime(0.0, ac.currentTime);
            }

            const safeTarget = Math.max(0, Math.min((this.prepared.bridge.durA || 180) - 0.5, targetA));
            audio.playbackRate = 1.0;
            if (!IS_IOS && typeof window.dtunesVolume === 'number') {
                audio.volume = audio.muted ? 0 : window.dtunesVolume;
            }

            if (trackA.url && audio.src !== trackA.url && audio.currentSrc !== trackA.url) {
                audio.crossOrigin = 'anonymous';
                audio.src = trackA.url;
                audio.load();
            }
            seekAudioElementSafely(audio, safeTarget);

            if (wasPlaying) {
                audio.play().catch(() => {});
            }

            const seekBar = document.getElementById('seek-bar');
            const durA = this.prepared.bridge.durA || audio.duration || 100;
            if (seekBar) {
                seekBar.max = durA;
                seekBar.value = safeTarget;
            }
            if (typeof paintPlayhead === 'function') paintPlayhead(safeTarget / Math.max(1, durA));
            if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) {
                lyricsManager.syncTime(safeTarget, true);
            }
            if (typeof window.__dtunesStartPlayheadTick === 'function') window.__dtunesStartPlayheadTick();
        },

        _seekInsideBridge(newBridgeSec) {
            if (!this.active || !this.prepared) return;
            const { bridge } = this.prepared;
            const clamped = Math.max(0, Math.min(bridge.totalDur - 0.25, newBridgeSec));
            const wasPlaying = this.bridgePlaying;

            // Keep metadata & queue in sync with whichever side of tSwap we landed on
            if (clamped < bridge.tSwap && this.midpointCommitted) {
                this._revertMidpointToTrackA();
            } else if (clamped >= bridge.tSwap && !this.midpointCommitted) {
                this._commitMidpointTrackB();
            }

            this.pauseBridge();
            this.pausedOffset = clamped;
            this.spliceOutStarted = false;
            this.trackBWarmed = false;
            this.zoomOutDone = clamped > bridge.tEnd + 0.5;
            if (clamped < bridge.preSec) {
                this.zoomPhase = 'idle';
            } else if (clamped <= bridge.tEnd) {
                this.zoomPhase = 'in-bridge';
            }
            this.lastPaintedSecond = -1;

            if (wasPlaying) this.resumeBridge();
            this._stepBridgeFrame();
        },

        // Live scrub preview while dragging seekbar during bridge
        previewSeekDuringBridge(normX) {
            if (!this.active || !this.prepared) return false;
            const { bridge } = this.prepared;
            const x = clamp01(normX);
            if (typeof paintPlayhead === 'function') paintPlayhead(x);

            const geom = this.lastGeom;
            let displaySec = 0;
            if (geom && geom.phase === 'normal-a') {
                displaySec = x * (bridge.durA || 180);
            } else if (geom && geom.phase === 'normal-b') {
                displaySec = x * (bridge.durB || 180);
            } else if (geom && Number.isFinite(geom.camStart) && Number.isFinite(geom.camEnd)) {
                const timelineSec = geom.camStart + x * (geom.camEnd - geom.camStart);
                const t2 = bridge.aCutIn + bridge.overlapDur;
                if (timelineSec <= t2) {
                    const estElapsed = Math.max(0, timelineSec - bridge.handoffInSec);
                    displaySec = estElapsed >= bridge.tSwap ? bridge.bPosAt(estElapsed) : timelineSec;
                } else {
                    displaySec = bridge.bEntryEndSec + (timelineSec - t2);
                }
            }
            const currEl = document.getElementById('seek-current-time');
            const fsCurrEl = document.getElementById('fs-curr-time');
            if (typeof utils !== 'undefined' && utils.formatTime) {
                const txt = utils.formatTime(Math.max(0, Math.floor(displaySec)));
                if (currEl) currEl.textContent = txt;
                if (fsCurrEl && state.fullscreenMode) fsCurrEl.textContent = txt;
            }
            return true;
        },

        // Unified, peaceful, unlocked seeking during ANY phase of the bridge or zoom-out!
        handleSeekDuringBridge(normX) {
            const x = clamp01(normX);

            // If we are in post-bridge zoom-out (bridge already finished), finish zoom-out and seek Track B directly
            if (!this.active && this.zoomPhase === 'zoom-out') {
                this.zoomPhase = 'idle';
                this.lastZoomOutMeta = null;
                applySeekbarOverlayDom(null);
                if (Number.isFinite(audio.duration) && audio.duration > 0) {
                    const targetB = x * audio.duration;
                    seekAudioElementSafely(audio, targetB);
                    if (typeof paintPlayhead === 'function') paintPlayhead(x);
                    if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) lyricsManager.syncTime(targetB, true);
                }
                return true;
            }

            if (!this.active || !this.prepared) return false;
            const { bridge } = this.prepared;
            const durA = bridge.durA || 180;
            const durB = (Number.isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (bridge.durB || 180);
            const geom = this.lastGeom;
            const phase = geom ? geom.phase : (this.zoomOutDone ? 'normal-b' : 'in-bridge');

            // Case 1: Seekbar is still showing full Track A (during preSec before zoom-in)
            if (phase === 'normal-a') {
                const targetA = x * durA;
                if (targetA < bridge.handoffInSec) {
                    this._returnToTrackAAt(targetA);
                } else if (targetA <= bridge.aCutIn + bridge.overlapDur) {
                    this._seekInsideBridge(targetA - bridge.handoffInSec);
                } else {
                    const targetB = Math.min(durB - 0.5, bridge.bEntryEndSec);
                    if (!this.midpointCommitted) this._commitMidpointTrackB();
                    this._finishToTrackB({ seekTargetB: targetB });
                }
                return true;
            }

            // Case 2: Seekbar has already zoomed out to full Track B (during postSec)
            if (phase === 'normal-b' || this.zoomOutDone) {
                const targetB = Math.max(0, Math.min(durB - 0.5, x * durB));
                if (!this.midpointCommitted) this._commitMidpointTrackB();
                this._finishToTrackB({ seekTargetB: targetB });
                return true;
            }

            // Case 3: Zoomed in ('zoom-in', 'in-bridge', 'zoom-out') — exact inverse of camera projection!
            const camStart = (geom && Number.isFinite(geom.camStart)) ? geom.camStart : (bridge.aCutIn - MARKER_1_ZOOMED * (bridge.overlapDur / (MARKER_2_ZOOMED - MARKER_1_ZOOMED)));
            const camEnd = (geom && Number.isFinite(geom.camEnd)) ? geom.camEnd : (camStart + bridge.overlapDur / (MARKER_2_ZOOMED - MARKER_1_ZOOMED));
            const timelineSec = camStart + x * (camEnd - camStart);
            const t2 = bridge.aCutIn + bridge.overlapDur;

            if (timelineSec < bridge.handoffInSec) {
                this._returnToTrackAAt(Math.max(0, timelineSec));
                return true;
            }
            if (timelineSec <= t2) {
                this._seekInsideBridge(timelineSec - bridge.handoffInSec);
                return true;
            }

            // Right of Marker 2 -> jump peacefully onto Track B
            const extraB = Math.max(0, timelineSec - t2);
            const targetB = Math.min(durB - 0.5, bridge.bEntryEndSec + extraB);
            if (!this.midpointCommitted) this._commitMidpointTrackB();
            this._finishToTrackB({ seekTargetB: targetB });
            return true;
        },

        // Peaceful seek by raw track timestamp (used by player.seek & lyric clicks)
        seekToTrackTime(targetSec) {
            if (!Number.isFinite(targetSec)) return false;
            if (!this.active || !this.prepared) {
                // If user seeks on Track A directly into the intermix zone, let onPlaybackTick engage cleanly
                if (this.prepared && state.currentTrack && state.currentTrack.id === this.prepared.trackA.id) {
                    const b = this.prepared.bridge;
                    if (targetSec >= b.handoffInSec && targetSec < b.aCutIn + b.overlapDur - 0.15) {
                        this._engageBridge(targetSec, { immediateOffset: targetSec - b.handoffInSec });
                        this._stepBridgeFrame();
                        return true;
                    }
                }
                return false;
            }
            const side = this.midpointCommitted ? 'B' : 'A';
            return this.seekToIntermixLyric(side, targetSec);
        },

        seekToIntermixLyric(side, timeSec) {
            if (!this.prepared || !Number.isFinite(timeSec)) return false;
            const { bridge } = this.prepared;
            if (side === 'A') {
                if (timeSec < bridge.handoffInSec) {
                    if (this.active) {
                        this._returnToTrackAAt(timeSec);
                    } else {
                        seekAudioElementSafely(audio, timeSec);
                        if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) lyricsManager.syncTime(timeSec, true);
                    }
                    return true;
                }
                const off = Math.max(0, Math.min(bridge.tEnd - 0.15, timeSec - bridge.handoffInSec));
                if (this.active) this._seekInsideBridge(off);
                else {
                    this._engageBridge(timeSec, { immediateOffset: off });
                    this._stepBridgeFrame();
                }
                return true;
            }

            // side === 'B'
            if (timeSec <= bridge.bEntryEndSec) {
                // Invert bPosAt linearly across overlap
                const ratio = bridge.tempoRatioB || 1.0;
                const off = bridge.preSec + Math.max(0, (timeSec - bridge.bStart) / ratio);
                if (this.active) this._seekInsideBridge(off);
                else {
                    this._engageBridge(bridge.aCutIn, { immediateOffset: off });
                    this._stepBridgeFrame();
                }
                return true;
            }
            // Past overlap -> jump straight to Track B at timeSec
            if (!this.midpointCommitted) this._commitMidpointTrackB();
            if (this.active) {
                this._finishToTrackB({ seekTargetB: timeSec });
            } else {
                this._engageBridge(bridge.aCutIn, { immediateOffset: bridge.tEnd });
                this._finishToTrackB({ seekTargetB: timeSec });
            }
            return true;
        },

        cancel() {
            if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
            this._teardownBridgeNodes({ keepPersistentEl: true });
            this.active = false;
            this.bridgePlaying = false;
            this.suppressAudioEvents = false;
            this._preCommitQueueState = null;
            this.zoomPhase = 'idle';
            this.zoomOutDone = false;
            this.lastZoomOutMeta = null;
            this.lastGeom = null;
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
            createLR4Chain,
        },
    };

    window.automix = engine;
    window.intermix = engine;

    if (typeof document !== 'undefined') {
        const bindUnlock = () => {
            ['pointerdown', 'touchstart', 'click'].forEach((evt) => {
                document.addEventListener(evt, unlockMobileAudioOnGesture, { once: true, passive: true });
            });
            engine.syncToggleButtons();
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', bindUnlock, { once: true });
        } else {
            bindUnlock();
        }
    }
})();
