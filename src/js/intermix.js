// INTERMIX: live A -> B transition through the app's EQ chain (desktop Web Audio only).
// Element -> buffers -> element, each handover sample-aligned by cross-correlation.

// Self-contained (no outer references) because it is stringified into a worker.
function intermixAnalyze(ch0, ch1, sr) {
    const n = ch0.length, duration = n / sr, hop = 256, fr = sr / hop, N = Math.floor(n / hop);
    const kick = new Float32Array(N), snare = new Float32Array(N), rms = new Float32Array(N);
    const kf = new Float32Array(N), sf = new Float32Array(N), flux = new Float32Array(N), clean = new Float32Array(N);
    const coef = hz => 1 - Math.exp(-2 * Math.PI * hz / sr);
    const aK = coef(135), aL = coef(190), aH = coef(3200);
    let k1 = 0, k2 = 0, lo = 0, hi = 0;
    for (let f = 0; f < N; f++) {
        let eK = 0, eS = 0, eA = 0;
        for (let i = f * hop; i < f * hop + hop; i++) {
            const m = 0.5 * (ch0[i] + ch1[i]);
            k1 += aK * (m - k1); k2 += aK * (k1 - k2); lo += aL * (m - lo); hi += aH * (m - hi);
            eK += k2 * k2; eS += (hi - lo) * (hi - lo); eA += m * m;
        }
        kick[f] = Math.sqrt(eK / hop); snare[f] = Math.sqrt(eS / hop); rms[f] = Math.sqrt(eA / hop);
    }
    const rise = (e, f) => Math.max(0, Math.log1p(e[f] * 35) - Math.log1p(e[f - 1] * 35));
    for (let f = 1; f < N; f++) { kf[f] = rise(kick, f); sf[f] = rise(snare, f); flux[f] = 0.62 * kf[f] + 0.38 * sf[f]; }
    const half = Math.max(4, Math.round(0.08 * fr));
    let run = 0;
    for (let i = 0; i < Math.min(N, half); i++) run += flux[i];
    for (let f = 0; f < N; f++) {
        if (f + half < N) run += flux[f + half];
        if (f - half - 1 >= 0) run -= flux[f - half - 1];
        const count = Math.min(N - 1, f + half) - Math.max(0, f - half) + 1;
        clean[f] = Math.max(0, flux[f] - (run / count) * 1.15);
    }

    // Tempo: harmonic comb autocorrelation with parabolic peak
    const s0 = Math.floor(N * 0.08), s1 = Math.min(N, s0 + Math.floor(fr * 110));
    const minLag = Math.max(8, Math.floor(fr * 60 / 175));
    const maxLag = Math.min(Math.floor((s1 - s0) / 3), Math.ceil(fr * 60 / 68));
    const ac = lag => { let s = 0; for (let i = s0; i < s1 - lag; i++) s += clean[i] * clean[i + lag]; return s / Math.max(1, s1 - lag - s0); };
    const comb = new Float64Array(maxLag + 3);
    let lag0 = Math.round(fr * 0.5), top = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
        const prior = Math.exp(-0.5 * Math.pow((60 * fr / lag - 116) / 42, 2));
        comb[lag] = (ac(lag) + 0.55 * ac(lag * 2)) * (0.86 + 0.14 * prior);
        if (comb[lag] > top) { top = comb[lag]; lag0 = lag; }
    }
    const para = (a, b, c) => { const d = a - 2 * b + c; return Math.abs(d) > 1e-12 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / d)) : 0; };
    if (lag0 > minLag && lag0 < maxLag) lag0 += para(comb[lag0 - 1], comb[lag0], comb[lag0 + 1]);
    let beatSec = lag0 / fr;

    // Phase lock, then 2-pass regression tempo refinement
    const bf = beatSec * fr, steps = Math.max(120, Math.round(bf * 2));
    let phase = 0, phaseSc = -1;
    for (let s = 0; s < steps; s++) {
        const off = s / steps * bf;
        let sc = 0;
        for (let f = off; f < s1; f += bf) {
            const i = Math.round(f);
            if (f >= s0 && i > 0 && i < N - 1) sc += clean[i] + 0.45 * (clean[i - 1] + clean[i + 1]);
        }
        if (sc > phaseSc) { phaseSc = sc; phase = off; }
    }
    const peakNear = (c, w) => { let b = c; for (let d = -w; d <= w; d++) if (clean[c + d] > clean[b]) b = c + d; return b; };
    const snap = Math.max(2, Math.round(0.055 * fr)), pts = [];
    for (let k = 0; k < Math.floor(duration / beatSec); k++) {
        const c = Math.round(phase + k * bf);
        if (c < snap || c + snap >= N - 1) continue;
        const p = peakNear(c, snap);
        if (clean[p] > 0.08) pts.push([k, (p + para(clean[p - 1], clean[p], clean[p + 1])) / fr]);
    }
    const fit = list => {
        let mk = 0, mt = 0, num = 0, den = 0;
        for (const [k, t] of list) { mk += k / list.length; mt += t / list.length; }
        for (const [k, t] of list) { num += (k - mk) * (t - mt); den += (k - mk) * (k - mk); }
        const slope = den > 0 ? num / den : beatSec;
        return { slope, icpt: mt - slope * mk };
    };
    let first = phase / fr;
    if (pts.length >= 12) {
        const a = fit(pts), inl = pts.filter(([k, t]) => Math.abs(t - (a.icpt + a.slope * k)) < 0.025);
        if (inl.length >= 8) {
            const b = fit(inl);
            if (Math.abs(b.slope - beatSec) / beatSec < 0.04) {
                beatSec = b.slope;
                first = ((b.icpt % beatSec) + beatSec) % beatSec;
            }
        }
    }

    const beats = [], near = Math.max(1, Math.round(0.018 * fr));
    for (let k = 0; first + k * beatSec < duration - 0.05; k++) {
        const g = first + k * beatSec, c = Math.round(g * fr);
        let t = g;
        if (c >= near && c + near < N) { const p = peakNear(c, near); if (clean[p] > 0.14) t = p / fr; }
        beats.push(t);
    }
    // Downbeat: kick on 1/3 vs snare on 2/4
    const hit = (arr, t) => { let m = 0; const f = Math.round(t * fr); for (let i = Math.max(0, f - 3); i <= Math.min(N - 1, f + 3); i++) m = Math.max(m, arr[i]); return m; };
    const bk = beats.map(t => hit(kf, t)), bs = beats.map(t => hit(sf, t));
    let down = 0, downSc = -1e9;
    for (let p = 0; p < 4; p++) {
        let sc = 0;
        for (let i = p; i < Math.min(beats.length, 128); i++) {
            const slot = (i - p) % 4;
            sc += slot === 0 ? 1.45 * bk[i] - 0.3 * bs[i] : slot === 2 ? bk[i] : 1.15 * bs[i] - 0.25 * bk[i];
        }
        if (sc > downSc) { downSc = sc; down = p; }
    }
    const bars = [];
    for (let i = down; i + 4 <= beats.length; i += 4) {
        const startSec = beats[i], endSec = i + 4 < beats.length ? beats[i + 4] : Math.min(duration, startSec + 4 * beatSec);
        const f0 = Math.max(0, Math.floor(startSec * fr)), f1 = Math.min(N, Math.ceil(endSec * fr));
        let e = 0, g = 0;
        for (let f = f0; f < f1; f++) { e += rms[f] * rms[f]; g += clean[f]; }
        const c = Math.max(1, f1 - f0);
        bars.push({ startSec, db: 20 * Math.log10(Math.sqrt(e / c) + 1e-7), groove: g / c });
    }

    // Smart outro / intro against the song body
    const median = a => { const s = a.sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]); };
    const body = bars.slice(Math.floor(bars.length * 0.2), Math.max(1, Math.floor(bars.length * 0.75)));
    const bodyDb = body.length ? median(body.map(b => b.db)) : -18;
    const bodyGroove = body.length ? median(body.map(b => b.groove)) : 0.05;
    const minBar = Math.floor(bars.length * 0.55);
    let lastActiveBar = -1;
    for (let i = bars.length - 1; i >= minBar && lastActiveBar < 0; i--)
        if (bars[i].db >= bodyDb - 6.5 && (bodyGroove <= 0.015 || bars[i].groove >= bodyGroove * 0.42)) lastActiveBar = i;
    for (let i = bars.length - 1; i >= minBar && lastActiveBar < 0; i--) if (bars[i].db >= bodyDb - 9.5) lastActiveBar = i;
    if (lastActiveBar < 0) lastActiveBar = Math.max(0, bars.length - 2);
    let entryBar = 0;
    for (let i = 0; i <= Math.min(bars.length - 1, Math.floor(bars.length * 0.35)); i++) {
        const b = bars[i];
        if (b.db >= bodyDb - 10.5 && (bodyGroove <= 0.015 || b.groove >= bodyGroove * 0.3 || b.db >= bodyDb - 7.5)) { entryBar = i; break; }
    }

    // Key: Goertzel chroma against Krumhansl profiles
    const chroma = new Float64Array(12), W = 2048;
    const from = Math.floor(Math.min(duration * 0.2, 4) * sr), to = Math.min(n, from + 14 * sr);
    for (let pos = from; pos + W < to; pos += 4096) for (let pc = 0; pc < 12; pc++) for (let oct = 3; oct <= 5; oct++) {
        const freq = 440 * Math.pow(2, (12 * (oct + 1) + pc - 69) / 12);
        const c = 2 * Math.cos(2 * Math.PI * Math.round(W * freq / sr) / W);
        let q1 = 0, q2 = 0;
        for (let i = 0; i < W; i += 2) { const q = 0.5 * (ch0[pos + i] + ch1[pos + i]) + c * q1 - q2; q2 = q1; q1 = q; }
        chroma[pc] += Math.sqrt(Math.max(0, q1 * q1 + q2 * q2 - c * q1 * q2));
    }
    const profiles = [[6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]];
    const meanC = chroma.reduce((a, b) => a + b, 0) / 12;
    let tonic = 9, best = -1e9;
    for (let t = 0; t < 12; t++) for (const p of profiles) {
        const meanP = p.reduce((a, b) => a + b, 0) / 12;
        let num = 0, dc = 0, dp = 0;
        for (let i = 0; i < 12; i++) { const x = chroma[(t + i) % 12] - meanC, y = p[i] - meanP; num += x * y; dc += x * x; dp += y * y; }
        const r = num / (Math.sqrt(dc * dp) + 1e-9);
        if (r > best) { best = r; tonic = t; }
    }
    return { bpm: 60 / beatSec, beatSec, duration, bars, bodyGroove, lastActiveBar, entryBar, tonic, flux: clean, fr };
}

const intermix = (() => {
    const RAMP_BACK = 2.2, cache = new Map();
    let job = null, elGain = null, tap = null, raf = 0, canvases = [];

    const attach = (ctx, source, preAmp) => {
        elGain = ctx.createGain();
        tap = ctx.createAnalyser();
        tap.fftSize = 2048;
        source.connect(tap);
        source.connect(elGain);
        elGain.connect(preAmp);
    };

    const analyzeInWorker = buf => new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([`onmessage=e=>postMessage((${intermixAnalyze})(e.data[0],e.data[1],e.data[2]))`], { type: 'text/javascript' }));
        const w = new Worker(url);
        const done = () => { w.terminate(); URL.revokeObjectURL(url); };
        w.onmessage = e => { done(); resolve(e.data); };
        w.onerror = e => { done(); reject(e); };
        const l = buf.getChannelData(0).slice(), r = buf.getChannelData(buf.numberOfChannels > 1 ? 1 : 0).slice();
        w.postMessage([l, r, buf.sampleRate], [l.buffer, r.buffer]);
    });

    const load = (id, url) => {
        if (!cache.has(id)) {
            const p = fetch(url).then(res => { if (!res.ok) throw new Error(res.status); return res.arrayBuffer(); })
                .then(data => audioContext.decodeAudioData(data))
                .then(async buffer => ({ buffer, an: await analyzeInWorker(buffer) }));
            p.catch(() => cache.delete(id));
            cache.set(id, p);
            while (cache.size > 2) cache.delete(cache.keys().next().value);
        }
        return cache.get(id);
    };

    const flux = (an, t) => {
        const f = t * an.fr, i = Math.floor(f);
        return i < 0 || i + 1 >= an.flux.length ? 0 : an.flux[i] + (an.flux[i + 1] - an.flux[i]) * (f - i);
    };

    const makePlan = (a, b) => {
        let ratio = 1, delta = Infinity;
        for (const m of [1, 2, 0.5]) {
            const d = Math.abs(b.bpm * m - a.bpm) / a.bpm * 100;
            if (d < delta) { delta = d; ratio = a.bpm / (b.bpm * m); }
        }
        const locked = delta <= 10;
        let semis = (((b.tonic - a.tonic) % 12) + 12) % 12;
        if (semis > 6) semis -= 12;
        semis = Math.max(-4, Math.min(4, semis));
        const friendly = Math.abs(semis) <= 2 || Math.abs(semis) === 5;
        const groove = (an, start) => {
            const seg = an.bars.slice(Math.max(0, start), start + 4);
            return !seg.length || an.bodyGroove <= 1e-4 ? 0.5 : seg.reduce((s, x) => s + x.groove, 0) / seg.length / an.bodyGroove;
        };
        const soft = groove(a, a.lastActiveBar - 3) < 0.65 && groove(b, b.entryBar) < 0.65;
        let count = 4;
        if (!locked) count = soft ? 4 : 2;
        else if (soft && friendly && a.bpm >= 95) count = 6;
        else if (a.bpm >= 140 && delta <= 4 && friendly) count = 8;
        else if ((a.bpm < 82 && !soft) || (delta > 6.5 && !friendly)) count = 2;
        const exit = a.bars[Math.max(1, a.lastActiveBar - count + 1)], entry = b.bars[b.entryBar];
        if (!exit || !entry) return null;
        const ov = count * 4 * a.beatSec, aCut = exit.startSec;
        if (!locked) ratio = 1;

        // Micro phase lock of B against A (+/-65 ms)
        let shift = 0;
        if (locked) {
            const pts = Math.min(3000, Math.floor(ov / 0.002));
            const env = Float32Array.from({ length: pts }, (_, i) => flux(a, aCut + i * 0.002));
            let top = -1;
            for (let ms = -65; ms <= 65; ms++) {
                let dot = 0, nb = 0;
                for (let i = 0; i < pts; i++) { const v = flux(b, entry.startSec + ms / 1000 + i * 0.002 * ratio); dot += env[i] * v; nb += v * v; }
                const c = dot / (Math.sqrt(nb) + 1e-9) * (1 - 0.0004 * Math.abs(ms));
                if (c > top) { top = c; shift = ms / 1000; }
            }
        }
        const bStart = Math.max(0, entry.startSec + shift);
        if (aCut + ov > a.duration || bStart + ov * ratio + 6 > b.duration) return null;
        return { aCut, bStart, ov, ratio, locked, semis: semis * 0.11 };
    };

    const impulse = ctx => {
        const sr = ctx.sampleRate, len = 2 * sr, buf = ctx.createBuffer(2, len, sr);
        [[0.037, 0.067, 0.109, 0.163, 0.229, 0.311, 0.409, 0.523, 0.677], [0.043, 0.073, 0.127, 0.179, 0.251, 0.337, 0.439, 0.557, 0.709]].forEach((taps, ch) => {
            const d = buf.getChannelData(ch);
            taps.forEach((s, i) => { d[Math.floor(s * sr)] += 0.52 * Math.pow(0.82, i); });
            let seed = ch ? 7331 : 1337, lp = 0;
            for (let i = 0; i < len; i++) {
                seed = (seed * 16807) % 2147483647;
                lp += 0.22 * (seed / 1073741823.5 - 1 - lp);
                d[i] += lp * Math.pow(1 - i / len, 2.5) * 0.23;
            }
        });
        return buf;
    };

    // Exact element position: match the last 2048 samples it emitted against the decoded buffer.
    const locate = buf => {
        const x = new Float32Array(2048), t = audioContext.currentTime;
        tap.getFloatTimeDomainData(x);
        const sr = buf.sampleRate, L = buf.getChannelData(0), R = buf.getChannelData(buf.numberOfChannels > 1 ? 1 : 0);
        const g = Math.round(audio.currentTime * sr), rad = Math.round(0.12 * sr);
        let xx = 0;
        for (let i = 0; i < 2048; i++) xx += x[i] * x[i];
        if (xx < 1e-9) return null;
        let best = 0, at = 0;
        for (let end = Math.max(2048, g - rad); end <= Math.min(buf.length, g + rad); end++) {
            let xy = 0, yy = 0;
            for (let i = 0, s = end - 2048; i < 2048; i++, s++) { const y = (L[s] + R[s]) * 0.5; xy += x[i] * y; yy += y * y; }
            const c = xy / Math.sqrt(xx * yy + 1e-20);
            if (c > best) { best = c; at = end; }
        }
        return best > 0.9 ? { pos: at / sr, t } : null;
    };

    const bPos = (j, t) => {
        const { bStart, ov, ratio } = j.plan, x = Math.max(0, t - j.t0 - j.pre);
        if (x <= ov) return bStart + ratio * x;
        const u = Math.min(RAMP_BACK, x - ov);
        return bStart + ratio * (ov + u) + (1 - ratio) * u * u / (2 * RAMP_BACK) + Math.max(0, x - ov - RAMP_BACK);
    };

    const volume = () => (audio.muted ? 0 : audio.volume);
    const later = (j, fn, sec) => j.timers.push(setTimeout(() => { if (job === j) fn(); }, Math.max(0, sec * 1000)));
    const ramp = (param, from, to, at, dur) => { param.setValueAtTime(from, at); param.linearRampToValueAtTime(to, at + dur); };

    const start = (j, tries = 0) => {
        const ctx = audioContext, p = j.plan;
        if (audio.paused || ctx.state !== 'running') return cancel();
        const m = locate(j.A.buffer);
        if (!m && tries < 3) return later(j, () => start(j, tries + 1), 0.12);
        const t0 = ctx.currentTime + 0.1;
        const offset = m ? m.pos + (t0 - m.t) : audio.currentTime + 0.1;
        const pre = p.aCut - offset, fade = m ? 0.03 : 0.12;
        if (pre < 0.2) return cancel();
        Object.assign(j, { t0, pre, phase: 'mix', sources: [] });
        const tStart = t0 + pre, tSwap = tStart + p.ov / 2, tEnd = tStart + p.ov, ny = ctx.sampleRate / 2;
        const bus = j.bus = ctx.createGain();
        bus.gain.value = volume();
        bus.connect(preAmpGain);

        const source = (buffer) => { const s = ctx.createBufferSource(); s.buffer = buffer; j.sources.push(s); return s; };
        const filter = (type, freq) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; return f; };
        // Low shelf at 0 dB and low-pass at Nyquist are transparent, so both ends match the plain song.
        const deck = buffer => {
            const src = source(buffer), shelf = filter('lowshelf', 160), lp = filter('lowpass', ny), gain = ctx.createGain();
            src.connect(shelf); shelf.connect(lp); lp.connect(gain); gain.connect(bus);
            return { src, shelf, lp, gain };
        };
        const bass = (param, from, to) => {
            if (p.locked) ramp(param, from, to, tSwap - 0.03, 0.05);
            else ramp(param, from, to, tStart + p.ov * (from ? 0.35 : 0), p.ov * 0.35);
        };

        const A = deck(j.A.buffer);
        ramp(A.gain.gain, 0, 1, t0, fade);
        bass(A.shelf.gain, 0, -36);
        A.lp.frequency.setValueAtTime(ny, tStart);
        A.lp.frequency.exponentialRampToValueAtTime(2500, tSwap);
        A.lp.frequency.exponentialRampToValueAtTime(1400, tEnd);
        A.gain.gain.setValueAtTime(1, tStart);
        A.gain.gain.linearRampToValueAtTime(0.54, tSwap);
        A.gain.gain.linearRampToValueAtTime(0, tEnd);
        A.src.start(t0, offset);
        A.src.stop(tEnd + 0.1);

        const wet = source(j.A.buffer), conv = ctx.createConvolver(), wg = ctx.createGain(), hp = filter('highpass', 280), lpw = filter('lowpass', 4200);
        conv.buffer = impulse(ctx);
        ramp(wg.gain, 0, 0.175, tStart, p.ov / 2);
        wg.gain.linearRampToValueAtTime(0.049, tEnd);
        wg.gain.linearRampToValueAtTime(0, tEnd + 1);
        ramp(wet.playbackRate, 1, Math.pow(2, p.semis / 12), tStart, p.ov);
        wet.connect(hp); hp.connect(lpw); lpw.connect(conv); conv.connect(wg); wg.connect(bus);
        wet.start(tStart, p.aCut);
        wet.stop(tEnd + 1.1);

        const B = j.deckB = deck(j.B.buffer);
        ramp(B.gain.gain, 0, 0.62, tStart, p.ov / 2);
        B.gain.gain.linearRampToValueAtTime(1, tEnd);
        B.shelf.gain.value = -36;
        bass(B.shelf.gain, -36, 0);
        B.src.playbackRate.setValueAtTime(p.ratio, tStart);
        B.src.playbackRate.setValueAtTime(p.ratio, tEnd);
        B.src.playbackRate.linearRampToValueAtTime(1, tEnd + RAMP_BACK);
        B.src.start(tStart, p.bStart);

        ramp(elGain.gain, 1, 0, t0, fade);
        later(j, () => swap(j), tSwap - ctx.currentTime);
    };

    // Point the app (metadata, queue, lyrics) at song B while the buffers carry the sound.
    const swap = j => {
        if (getUpcomingTrack()?.id !== j.nextId) return cancel();
        const prev = state.currentTrack;
        recommendationEvents.completedSongId = prev.id;
        recommendationEvents.record('play_complete', prev, { playDurationSeconds: Math.floor(j.plan.aCut + j.plan.ov), songDurationSeconds: Math.floor(j.A.buffer.duration) });
        j.phase = 'swapped';
        j.switching = true;
        audio.addEventListener('playing', () => {
            j.switching = false;
            later(j, () => handBack(j), j.t0 + j.pre + j.plan.ov + RAMP_BACK - audioContext.currentTime);
        }, { once: true });
        player.next();
    };

    // Line the muted element up with the buffer (inaudibly), then crossfade back to it.
    const handBack = (j, tries = 0) => {
        const ctx = audioContext, m = locate(j.B.buffer), d = m ? m.pos - bPos(j, m.t) : null;
        if (tries < 25 && (d === null || Math.abs(d) > 0.006)) {
            if (d !== null && Math.abs(d) > 0.3) {
                j.selfSeek = true;
                audio.currentTime = bPos(j, ctx.currentTime) + 0.08;
            } else if (d !== null) {
                audio.preservesPitch = false;
                audio.playbackRate = d > 0 ? 0.9 : 1.1;
                later(j, () => { audio.playbackRate = 1; later(j, () => handBack(j, tries + 1), 0.25); }, Math.abs(d) * 10);
                return;
            }
            return later(j, () => handBack(j, tries + 1), 0.3);
        }
        const fade = tries < 25 ? 0.03 : 0.3, now = ctx.currentTime;
        ramp(elGain.gain, 0, 1, now, fade);
        ramp(j.bus.gain, volume(), 0, now, fade);
        j.phase = 'done';
        later(j, () => cancel(), fade + 0.05);
    };

    const cancel = () => {
        const j = job;
        if (!j) return;
        job = null;
        (j.timers || []).forEach(clearTimeout);
        if (elGain) {
            const now = audioContext.currentTime;
            elGain.gain.cancelScheduledValues(now);
            elGain.gain.setTargetAtTime(1, now, 0.01);
        }
        (j.sources || []).forEach(s => { try { s.stop(audioContext.currentTime + 0.04); } catch (_) {} });
        if (j.bus) j.bus.gain.setTargetAtTime(0, audioContext.currentTime, 0.01);
        audio.playbackRate = 1;
        audio.preservesPitch = true;
        cancelAnimationFrame(raf);
        canvases.forEach(c => { c.parentElement?.classList.remove('intermix-on'); c.remove(); });
        canvases = [];
    };

    // Called by playDirect. Returns B's start position during our own swap; any other track change cancels.
    const onTrack = id => {
        if (!job) return 0;
        if (job.switching && id === job.nextId) return bPos(job, audioContext.currentTime) + 0.15;
        cancel();
        return 0;
    };

    // Seekbar: zooms so the transition fills the middle (1 = A>mix, 2 = mix>B), then settles on B.
    const draw = () => {
        const j = job;
        if (!j?.plan) return;
        raf = requestAnimationFrame(draw);
        const { aCut, ov } = j.plan, dur = j.A.buffer.duration;
        const elapsed = j.phase === 'wait' ? null : audioContext.currentTime - j.t0 - j.pre;
        const pos = elapsed === null ? audio.currentTime : aCut + elapsed;
        if (pos < aCut - 4) return;
        const ease = v => { v = Math.max(0, Math.min(1, v)); return v * v * (3 - 2 * v); };
        const z = ease((pos - (aCut - 4)) / 3), out = ease((pos - aCut - ov) / 1.1), pad = ov * 0.22;
        const v0 = z * (aCut - pad), v1 = dur + z * (aCut + ov + pad - dur);
        const frac = t => (t - v0) / (v1 - v0);
        if (!canvases.length) {
            ['seek-bar-container', 'fs-seek-bar-container'].forEach(id => {
                const host = document.getElementById(id);
                if (!host) return;
                const c = document.createElement('canvas');
                c.className = 'intermix-bar';
                host.appendChild(c);
                host.classList.add('intermix-on');
                canvases.push(c);
            });
        }
        canvases.forEach(c => {
            const w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1;
            if (!w) return;
            c.width = w * dpr; c.height = h * dpr;
            const g = c.getContext('2d');
            g.scale(dpr, dpr);
            const y = h / 2, mix = (from, to) => from + (to - from) * out;
            const head = mix(frac(pos), out ? bPos(j, audioContext.currentTime) / j.B.buffer.duration : 0) * w;
            const x1 = mix(frac(aCut), 0) * w, x2 = out ? mix(frac(aCut + ov) * w, head) : frac(aCut + ov) * w;
            const line = (a, b, style) => { g.fillStyle = style; g.fillRect(a, y - 1.5, Math.max(0, b - a), 3); };
            line(0, w, 'rgba(255,255,255,.18)');
            line(0, head, '#fff');
            const grad = g.createLinearGradient(x1, 0, Math.max(x1 + 1, x2), 0);
            grad.addColorStop(0, '#38bdf8'); grad.addColorStop(0.5, '#a78bfa'); grad.addColorStop(1, '#fb7185');
            g.globalAlpha = 1 - out;
            line(x1, x2, grad);
            g.font = '600 9px Inter, sans-serif';
            g.textAlign = 'center';
            [[x1, '1'], [x2, '2']].forEach(([x, label]) => {
                g.fillStyle = '#fff';
                g.fillRect(x - 1, y - 6, 2, 12);
                if (z > 0.6) g.fillText(label, x, y - 9);
            });
            g.globalAlpha = 1;
            g.beginPath(); g.arc(Math.max(6, Math.min(w - 6, head)), y, 6, 0, 7); g.fillStyle = '#fff'; g.fill();
        });
    };

    const tick = async () => {
        if (!elGain || !state.currentTrack || audio.paused) return;
        const blocked = state.repeat === 2 || sleepTimer.mode === 'end-of-track' || localStorage.getItem('intermix') === 'off';
        if (job && (job.phase !== 'wait' || job.id === state.currentTrack.id)) {
            if (job.phase !== 'wait') return;
            if (blocked || getUpcomingTrack()?.id !== job.nextId) return cancel();
            const left = job.plan ? job.plan.aCut - audio.currentTime : 99;
            if (left < 6 && !job.armed) { job.armed = true; draw(); later(job, () => start(job), left - 2); }
            return;
        }
        const cur = state.currentTrack, next = getUpcomingTrack();
        if (blocked || !next?.id || !next.url || !(audio.duration - audio.currentTime < 100)) return;
        cancel();
        const j = job = { id: cur.id, nextId: next.id, phase: 'wait', timers: [] };
        try {
            const [A, B] = await Promise.all([load(cur.id, audio.currentSrc), load(next.id, next.url)]);
            if (job !== j) return;
            const plan = makePlan(A.an, B.an);
            // A failed or late plan stays in `job` so this pair is not retried.
            if (plan && plan.aCut - audio.currentTime > 2) Object.assign(j, { A, B, plan });
        } catch (e) {
            console.warn('[DTunes] Intermix unavailable for this pair:', e);
        }
    };

    audio.addEventListener('timeupdate', tick);
    audio.addEventListener('volumechange', () => job?.bus?.gain.setTargetAtTime(volume(), audioContext.currentTime, 0.02));
    audio.addEventListener('pause', () => {
        if (!job || job.phase === 'wait' || (job.switching && !state.userPaused)) return;
        // Paused after the swap: resume from where B actually was.
        if (job.phase === 'swapped') audio.currentTime = bPos(job, audioContext.currentTime);
        cancel();
    });
    audio.addEventListener('seeking', () => {
        if (!job || job.switching) return;
        if (job.selfSeek) { job.selfSeek = false; return; }
        if (job.phase !== 'wait') cancel();
        else if (job.armed) { job.timers.forEach(clearTimeout); job.armed = false; cancelAnimationFrame(raf); canvases.forEach(c => { c.parentElement?.classList.remove('intermix-on'); c.remove(); }); canvases = []; }
    });

    return { attach, onTrack };
})();
