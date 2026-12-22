/*
 * Cue Windowed Pure-DSP 3-Stem AutoMix Web Worker
 *
 * Splits ONLY the active transition window (6-20s) of Track A (exit) and Track B (entry)
 * into 3 stems (drums, vocals, backing) using fast STFT + HPSS + Mid/Side center focus,
 * then renders a sample-locked Apple Music AutoMix-style staggered stem bridge:
 *   - beat_first: Track B drums enter first under Track A vocals/backing, then Track B lead swells in
 *   - lead_over_beat: Track B lead/vocals weave over Track A's beat before Track B drums take over
 *   - acapella_echo: Track A vocals echo out in stereo delay while Track B drops cleanly
 *   - full_end_to_end: Smooth equal-power 3-stem outro-to-intro blend
 */
'use strict';

const FFT_SIZE = 1024;
const HOP_SIZE = 256;
const HALF_FFT = FFT_SIZE >> 1;

// Precomputed Hann window
const HANN = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  HANN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
}

// In-place radix-2 Cooley-Tukey FFT
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (sign * 2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function median3(a, b, c) {
  return a > b ? (b > c ? b : (a > c ? c : a)) : (a > c ? a : (b > c ? c : b));
}

function median5(a, b, c, d, e) {
  const arr = [a, b, c, d, e];
  arr.sort((x, y) => x - y);
  return arr[2];
}

/**
 * Fast Pure-DSP 3-stem splitter on a stereo window (L, R).
 * Returns { drumsL, drumsR, vocalsL, vocalsR, backingL, backingR }.
 */
function splitWindowInto3Stems(inL, inR, sampleRate) {
  const len = inL.length;
  const numFrames = Math.max(1, Math.floor((len - FFT_SIZE) / HOP_SIZE) + 1);
  const bins = HALF_FFT + 1;

  const reL = new Float32Array(numFrames * bins);
  const imL = new Float32Array(numFrames * bins);
  const reR = new Float32Array(numFrames * bins);
  const imR = new Float32Array(numFrames * bins);
  const magM = new Float32Array(numFrames * bins);
  const magS = new Float32Array(numFrames * bins);

  const bufRe = new Float32Array(FFT_SIZE);
  const bufIm = new Float32Array(FFT_SIZE);

  for (let f = 0; f < numFrames; f++) {
    const offset = f * HOP_SIZE;
    // Left channel
    for (let i = 0; i < FFT_SIZE; i++) {
      bufRe[i] = (offset + i < len ? inL[offset + i] : 0) * HANN[i];
      bufIm[i] = 0;
    }
    fft(bufRe, bufIm, false);
    const base = f * bins;
    for (let k = 0; k < bins; k++) {
      reL[base + k] = bufRe[k];
      imL[base + k] = bufIm[k];
    }
    // Right channel
    for (let i = 0; i < FFT_SIZE; i++) {
      bufRe[i] = (offset + i < len ? inR[offset + i] : 0) * HANN[i];
      bufIm[i] = 0;
    }
    fft(bufRe, bufIm, false);
    for (let k = 0; k < bins; k++) {
      reR[base + k] = bufRe[k];
      imR[base + k] = bufIm[k];
      const mRe = 0.5 * (reL[base + k] + bufRe[k]);
      const mIm = 0.5 * (imL[base + k] + bufIm[k]);
      const sRe = 0.5 * (reL[base + k] - bufRe[k]);
      const sIm = 0.5 * (imL[base + k] - bufIm[k]);
      magM[base + k] = Math.hypot(mRe, mIm);
      magS[base + k] = Math.hypot(sRe, sIm);
    }
  }

  const drumsL = new Float32Array(len);
  const drumsR = new Float32Array(len);
  const vocalsL = new Float32Array(len);
  const vocalsR = new Float32Array(len);
  const backingL = new Float32Array(len);
  const backingR = new Float32Array(len);
  const norm = new Float32Array(len);

  const hzPerBin = sampleRate / FFT_SIZE;
  const vocalLowBin = Math.max(1, Math.floor(170 / hzPerBin));
  const vocalHighBin = Math.min(bins - 1, Math.ceil(4600 / hzPerBin));

  const outRe = new Float32Array(FFT_SIZE);
  const outIm = new Float32Array(FFT_SIZE);

  function istftAdd(specRe, specIm, dest, offset) {
    outRe.fill(0);
    outIm.fill(0);
    for (let k = 0; k < bins; k++) {
      outRe[k] = specRe[k];
      outIm[k] = specIm[k];
      if (k > 0 && k < HALF_FFT) {
        outRe[FFT_SIZE - k] = specRe[k];
        outIm[FFT_SIZE - k] = -specIm[k];
      }
    }
    fft(outRe, outIm, true);
    for (let i = 0; i < FFT_SIZE && offset + i < len; i++) {
      dest[offset + i] += outRe[i] * HANN[i];
    }
  }

  const dRe = new Float32Array(bins);
  const dIm = new Float32Array(bins);
  const vRe = new Float32Array(bins);
  const vIm = new Float32Array(bins);
  const bRe = new Float32Array(bins);
  const bIm = new Float32Array(bins);

  for (let f = 0; f < numFrames; f++) {
    const base = f * bins;
    const offset = f * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE && offset + i < len; i++) {
      norm[offset + i] += HANN[i] * HANN[i];
    }

    const fPrev2 = Math.max(0, f - 2) * bins;
    const fPrev1 = Math.max(0, f - 1) * bins;
    const fNext1 = Math.min(numFrames - 1, f + 1) * bins;
    const fNext2 = Math.min(numFrames - 1, f + 2) * bins;

    // Build soft masks for this frame
    const mDrum = new Float32Array(bins);
    const mVocal = new Float32Array(bins);
    const mBack = new Float32Array(bins);

    for (let k = 0; k < bins; k++) {
      const m = magM[base + k] + 1e-8;
      const s = magS[base + k] + 1e-8;

      // Temporal median -> harmonic energy
      const harm = median5(magM[fPrev2 + k], magM[fPrev1 + k], magM[base + k], magM[fNext1 + k], magM[fNext2 + k]);
      // Frequency median -> percussive energy
      const kP = Math.max(0, k - 1);
      const kN = Math.min(bins - 1, k + 1);
      const perc = median3(magM[base + kP], magM[base + k], magM[base + kN]);

      const p2 = perc * perc;
      const h2 = harm * harm;
      const drumMask = p2 / (p2 + h2 + 1e-12);
      const harmMask = 1 - drumMask;

      // Vocal center coherence inside vocal band
      let vocalMask = 0;
      if (k >= vocalLowBin && k <= vocalHighBin) {
        const centerRatio = (m * m) / (m * m + s * s * 1.65 + 1e-12);
        vocalMask = harmMask * Math.max(0, Math.min(1, (centerRatio - 0.32) * 1.48));
      }
      const backMask = Math.max(0, 1 - drumMask - vocalMask);

      mDrum[k] = drumMask;
      mVocal[k] = vocalMask;
      mBack[k] = backMask;
    }

    // Reconstruct Left stems
    for (let k = 0; k < bins; k++) {
      const r = reL[base + k];
      const im = imL[base + k];
      dRe[k] = r * mDrum[k]; dIm[k] = im * mDrum[k];
      vRe[k] = r * mVocal[k]; vIm[k] = im * mVocal[k];
      bRe[k] = r * mBack[k]; bIm[k] = im * mBack[k];
    }
    istftAdd(dRe, dIm, drumsL, offset);
    istftAdd(vRe, vIm, vocalsL, offset);
    istftAdd(bRe, bIm, backingL, offset);

    // Reconstruct Right stems
    for (let k = 0; k < bins; k++) {
      const r = reR[base + k];
      const im = imR[base + k];
      dRe[k] = r * mDrum[k]; dIm[k] = im * mDrum[k];
      vRe[k] = r * mVocal[k]; vIm[k] = im * mVocal[k];
      bRe[k] = r * mBack[k]; bIm[k] = im * mBack[k];
    }
    istftAdd(dRe, dIm, drumsR, offset);
    istftAdd(vRe, vIm, vocalsR, offset);
    istftAdd(bRe, bIm, backingR, offset);
  }

  for (let i = 0; i < len; i++) {
    const inv = norm[i] > 1e-6 ? 1 / norm[i] : 1;
    drumsL[i] *= inv; drumsR[i] *= inv;
    vocalsL[i] *= inv; vocalsR[i] *= inv;
    backingL[i] *= inv; backingR[i] *= inv;
  }

  return { drumsL, drumsR, vocalsL, vocalsR, backingL, backingR };
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function renderAutoMixBridge(stemsA, stemsB, sampleRate, mixStyle) {
  const len = Math.min(stemsA.drumsL.length, stemsB.drumsL.length);
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);

  // Stereo ping-pong echo buffer for acapella_echo (~375ms delay)
  const delaySamples = Math.max(1, Math.round(sampleRate * 0.375));
  const echoL = new Float32Array(delaySamples);
  const echoR = new Float32Array(delaySamples);
  let echoIdx = 0;

  for (let i = 0; i < len; i++) {
    const t = i / Math.max(1, len - 1);

    let aDrum = 1, aVoc = 1, aBack = 1;
    let bDrum = 0, bVoc = 0, bBack = 0;

    if (mixStyle === 'beat_first') {
      // Phase 1: Track B drums rise under Track A vocals/backing; Track A drums step aside
      bDrum = Math.sin(smoothstep(0.0, 0.42, t) * (Math.PI / 2));
      aDrum = Math.cos(smoothstep(0.18, 0.56, t) * (Math.PI / 2));
      // Phase 2: Track B lead/vocals swell in as Track A vocals & backing glide out
      bBack = Math.sin(smoothstep(0.32, 0.85, t) * (Math.PI / 2));
      bVoc = Math.sin(smoothstep(0.45, 0.92, t) * (Math.PI / 2));
      aBack = Math.cos(smoothstep(0.35, 0.88, t) * (Math.PI / 2));
      aVoc = Math.cos(smoothstep(0.48, 0.96, t) * (Math.PI / 2));
    } else if (mixStyle === 'lead_over_beat') {
      // Track B vocals & backing enter early over Track A's beat, then drums swap cleanly
      bVoc = Math.sin(smoothstep(0.08, 0.65, t) * (Math.PI / 2));
      bBack = Math.sin(smoothstep(0.15, 0.72, t) * (Math.PI / 2));
      aVoc = Math.cos(smoothstep(0.22, 0.75, t) * (Math.PI / 2));
      aBack = Math.cos(smoothstep(0.32, 0.85, t) * (Math.PI / 2));
      bDrum = Math.sin(smoothstep(0.42, 0.88, t) * (Math.PI / 2));
      aDrum = Math.cos(smoothstep(0.48, 0.92, t) * (Math.PI / 2));
    } else if (mixStyle === 'acapella_echo') {
      // Track A drums & backing drop out early; vocals float into stereo echo while Track B drops at 52%
      aDrum = Math.cos(smoothstep(0.05, 0.36, t) * (Math.PI / 2));
      aBack = Math.cos(smoothstep(0.1, 0.45, t) * (Math.PI / 2));
      aVoc = Math.cos(smoothstep(0.35, 0.78, t) * (Math.PI / 2));
      const drop = smoothstep(0.48, 0.62, t);
      bDrum = Math.sin(drop * (Math.PI / 2));
      bBack = Math.sin(smoothstep(0.50, 0.78, t) * (Math.PI / 2));
      bVoc = Math.sin(smoothstep(0.54, 0.85, t) * (Math.PI / 2));
    } else {
      // full_end_to_end: smooth equal-power 3-stem glide
      const gA = Math.cos(t * (Math.PI / 2));
      const gB = Math.sin(t * (Math.PI / 2));
      aDrum = gA; aVoc = gA; aBack = gA;
      bDrum = gB; bVoc = gB; bBack = gB;
    }

    let mixL =
      stemsA.drumsL[i] * aDrum + stemsA.vocalsL[i] * aVoc + stemsA.backingL[i] * aBack +
      stemsB.drumsL[i] * bDrum + stemsB.vocalsL[i] * bVoc + stemsB.backingL[i] * bBack;
    let mixR =
      stemsA.drumsR[i] * aDrum + stemsA.vocalsR[i] * aVoc + stemsA.backingR[i] * aBack +
      stemsB.drumsR[i] * bDrum + stemsB.vocalsR[i] * bVoc + stemsB.backingR[i] * bBack;

    if (mixStyle === 'acapella_echo') {
      const send = smoothstep(0.18, 0.55, t) * (1 - smoothstep(0.7, 1.0, t));
      const tapL = echoL[echoIdx];
      const tapR = echoR[echoIdx];
      echoL[echoIdx] = stemsA.vocalsL[i] * send * 0.55 + tapR * 0.44;
      echoR[echoIdx] = stemsA.vocalsR[i] * send * 0.55 + tapL * 0.44;
      echoIdx = (echoIdx + 1) % delaySamples;
      mixL += tapL * 0.65;
      mixR += tapR * 0.65;
    }

    // Gentle soft-clip master limiter
    outL[i] = Math.tanh(mixL * 0.92);
    outR[i] = Math.tanh(mixR * 0.92);
  }

  return { outL, outR };
}

self.onmessage = function (ev) {
  const { id, sampleRate, sliceAL, sliceAR, sliceBL, sliceBR, mixStyle } = ev.data || {};
  try {
    const stemsA = splitWindowInto3Stems(sliceAL, sliceAR, sampleRate || 44100);
    const stemsB = splitWindowInto3Stems(sliceBL, sliceBR, sampleRate || 44100);
    const { outL, outR } = renderAutoMixBridge(stemsA, stemsB, sampleRate || 44100, mixStyle || 'beat_first');
    self.postMessage({ id, ok: true, outL, outR }, [outL.buffer, outR.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || 'Stem bridge failed' });
  }
};
