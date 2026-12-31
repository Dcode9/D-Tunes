const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadAutomixModule() {
    const code = fs.readFileSync(path.join(ROOT, 'src/js/automix.js'), 'utf8');
    const storage = new Map();
    const sandbox = {
        window: {},
        localStorage: {
            getItem: (k) => (storage.has(k) ? storage.get(k) : null),
            setItem: (k, v) => storage.set(k, String(v)),
        },
        performance: { now: () => 1000 },
        console,
        Math,
        Float32Array,
        Float64Array,
        Uint8Array,
        ArrayBuffer,
        DataView,
        Map,
        Set,
        AbortController,
        setTimeout,
        clearTimeout,
    };
    sandbox.window = sandbox;
    vm.runInNewContext(code, sandbox);
    return sandbox.window.automix;
}

test('Automix DSP: tempo matching supports 1x, 2x, and 0.5x octave folding', () => {
    const automix = loadAutomixModule();
    const { computeBestTempoMatch } = automix._dsp;

    const m1 = computeBestTempoMatch(120, 123);
    assert.equal(m1.mult, 1.0);
    assert.ok(Math.abs(m1.deltaPct - 2.5) < 0.01);

    const mHalf = computeBestTempoMatch(140, 72);
    assert.equal(mHalf.mult, 2.0);
    assert.ok(mHalf.deltaPct < 3.0);

    const mDouble = computeBestTempoMatch(75, 148);
    assert.equal(mDouble.mult, 0.5);
    assert.ok(mDouble.deltaPct < 2.0);
});

test('Automix DSP: equal-power splice curves, standalone tanh limiter, and RMS edge gain compensation', () => {
    const automix = loadAutomixModule();
    const { makeEqualPowerCurve, makeLimiterCurve, computeEdgeGainCompensation } = automix._dsp;

    const fadeIn = makeEqualPowerCurve(true, 64);
    const fadeOut = makeEqualPowerCurve(false, 64);
    assert.ok(Math.abs(fadeIn[0] - 0) < 1e-6);
    assert.ok(Math.abs(fadeIn[63] - 1) < 1e-6);
    assert.ok(Math.abs(fadeOut[0] - 1) < 1e-6);
    assert.ok(Math.abs(fadeOut[63] - 0) < 1e-6);
    for (let i = 0; i < 64; i++) {
        const power = fadeIn[i] * fadeIn[i] + fadeOut[i] * fadeOut[i];
        assert.ok(Math.abs(power - 1.0) < 1e-5, `Power sum at ${i} was ${power}`);
    }

    // Exact standalone makeLimiterCurve(): ceiling * Math.tanh(x / ceiling), ceiling = 10^(-1/20)
    const curve = makeLimiterCurve();
    const ceiling = Math.pow(10, -1.0 / 20);
    const expectedPeak = ceiling * Math.tanh(1 / ceiling);
    assert.equal(curve.length, 2048);
    assert.ok(Math.abs(curve[curve.length - 1] - expectedPeak) < 1e-5);
    assert.ok(Math.abs(curve[0] + expectedPeak) < 1e-5);

    // RMS edge gain compensation restores exact splice loudness ratio
    const sr = 44100;
    const raw = new Float32Array(sr * 3);
    const atten = new Float32Array(sr * 3);
    for (let i = 0; i < raw.length; i++) {
        const s = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
        raw[i] = s;
        atten[i] = s * 0.94;
    }
    const fakeBufA = { sampleRate: sr, length: raw.length, getChannelData: () => raw };
    const fakeRendered = { sampleRate: sr, length: atten.length, getChannelData: () => atten };
    const comp = computeEdgeGainCompensation(fakeBufA, fakeRendered, 1.0, 2.0);
    assert.ok(Math.abs(comp - (1 / 0.94)) < 0.01, `Expected ~1.0638, got ${comp}`);
});

test('Automix DSP: Track B position mapper integrates tempo ramp continuously for zero-cut handoff', () => {
    const automix = loadAutomixModule();
    const { createTrackBPositionMapper } = automix._dsp;

    const bStart = 4.0;
    const preSec = 2.0;
    const overlapDur = 8.0;
    const tempoRatioB = 1.05;
    const totalDur = 14.0;
    const bPosAt = createTrackBPositionMapper(bStart, preSec, overlapDur, tempoRatioB, true, totalDur);

    assert.equal(bPosAt(0), bStart);
    assert.equal(bPosAt(preSec), bStart);
    assert.ok(Math.abs(bPosAt(preSec + overlapDur) - (bStart + overlapDur * tempoRatioB)) < 1e-6);

    const expectedAtGlideEnd = bStart + 8.0 * 1.05 + 0.5 * (1.05 + 1.0) * 2.2;
    assert.ok(Math.abs(bPosAt(12.2) - expectedAtGlideEnd) < 1e-6);
    assert.ok(Math.abs(bPosAt(14.0) - (expectedAtGlideEnd + 1.8)) < 1e-6);
});

test('Automix UI: Google Maps 1D camera seekbar projection zooms smoothly Normal A -> [15%..85%] -> Normal B', () => {
    const automix = loadAutomixModule();
    const { computeScalingSeekbarGeometry } = automix._dsp;

    const base = { durA: 200, durB: 200, aCutIn: 180, overlapDur: 8, bEntryEndSec: 20 };

    // Stage 1: Normal Track A approaching transition (176s / 200s = 88%)
    const gNormalA = computeScalingSeekbarGeometry({ ...base, phase: 'normal-a', zoom: 0, timelineSec: 176 });
    assert.equal(gNormalA.active, false);
    assert.equal(gNormalA.showUpcomingMarker, true);
    assert.ok(Math.abs(gNormalA.playhead - 0.88) < 1e-6);
    assert.ok(Math.abs(gNormalA.x1 - 0.90) < 1e-6);

    // Stage 1.5: Logarithmic Google Maps zoom moves anchor t1 smoothly to exact midpoint (0.5*(0.90+0.15)=0.525) at z=0.5
    const gZoomMid = computeScalingSeekbarGeometry({ ...base, phase: 'zoom-in', zoom: 0.5, timelineSec: 180 });
    assert.equal(gZoomMid.active, true);
    assert.ok(Math.abs(gZoomMid.x1 - 0.525) < 1e-6, `Expected exact midpoint 0.525, got ${gZoomMid.x1}`);
    assert.ok(Math.abs(gZoomMid.playhead - gZoomMid.x1) < 1e-6, 'Playhead at t1 must stay locked to x1 during zoom-in');

    // Stage 2: Zoomed into transition: t1=15%, t2=85%, playhead glides 15% -> 85%
    const gStart = computeScalingSeekbarGeometry({ ...base, phase: 'in-bridge', zoom: 1, timelineSec: 180 });
    assert.equal(gStart.active, true);
    assert.ok(Math.abs(gStart.x1 - 0.15) < 1e-6);
    assert.ok(Math.abs(gStart.x2 - 0.85) < 1e-6);
    assert.ok(Math.abs(gStart.playhead - 0.15) < 1e-6);

    const gMid = computeScalingSeekbarGeometry({ ...base, phase: 'in-bridge', zoom: 1, timelineSec: 184 });
    assert.ok(Math.abs(gMid.playhead - 0.50) < 1e-6);

    const gEnd = computeScalingSeekbarGeometry({ ...base, phase: 'in-bridge', zoom: 1, timelineSec: 188 });
    assert.ok(Math.abs(gEnd.playhead - 0.85) < 1e-6);

    // Stage 3: Zoom-out lands seamlessly on Track B (t2 = 188s maps to bEntryEndSec/durB = 20/200 = 10%)
    const gOutDone = computeScalingSeekbarGeometry({ ...base, phase: 'zoom-out', zoom: 1.0, timelineSec: 190 });
    assert.equal(gOutDone.active, false);
    assert.ok(Math.abs(gOutDone.playhead - 0.11) < 1e-6, `Expected 0.11, got ${gOutDone.playhead}`);
});

test('Automix Integration: 44.1 kHz exact decode, unified EQ bus, smooth pause-out, zero glow/symbols, and dist bundle', () => {
    const automixJs = fs.readFileSync(path.join(ROOT, 'src/js/automix.js'), 'utf8');
    assert.ok(automixJs.includes('async function decodeAt44100'), 'automix.js must decode at exact 44.1 kHz');
    assert.ok(automixJs.includes('preferLiveAudioSrc: true'), 'Track A must decode from live <audio> URL');

    const vizJs = fs.readFileSync(path.join(ROOT, 'src/js/visualizer.js'), 'utf8');
    assert.ok(vizJs.includes('masterBusInput'), 'visualizer.js must expose unified masterBusInput');
    assert.ok(vizJs.includes('setBridgeGainCompensation'), 'visualizer.js must expose setBridgeGainCompensation');
    assert.ok(vizJs.includes('bridgeFadeGain.connect(bridgeVolumeGain)'), 'bridge must pass through volume gain');
    assert.ok(vizJs.includes('bridgeVolumeGain.connect(masterBusInput)'), 'bridge must feed masterBusInput before EQ');
    assert.ok(vizJs.includes('smoothedLow > 0.002 || smoothedMid > 0.002'), 'visualizer.js must smoothly animate out on pause');

    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('id="intermix-seek-overlay"'), 'main seekbar scaling overlay must exist');
    assert.ok(html.includes('id="fs-intermix-seek-overlay"'), 'fullscreen seekbar scaling overlay must exist');
    assert.ok(!html.includes('intermix-seek-pill'), 'seekbar must not contain INTERMIX pill symbol');
    assert.ok(!html.includes('intermix-marker-1"><span>1</span>'), 'seekbar must not contain numeric 1 symbol');
    assert.ok(!html.includes('intermix-marker-2"><span>2</span>'), 'seekbar must not contain numeric 2 symbol');

    const css = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
    assert.ok(!css.includes('#info-island.intermix-live'), 'no glow class on #info-island');
    assert.ok(!css.includes('#seek-bar-container.is-intermixing #seek-edge-marker'), 'no glow on seek edge marker');

    assert.ok(automixJs.includes('this.zoomOutDone = true'), 'zoom-out must run once and never loop during postSec');
    assert.ok(/v=1\.6\.0-automix\d+/.test(html), 'index.html must bust browser cache for updated Automix bundle');
    const swJs = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert.ok(/dtunes-shell-v1\.6\.0-automix\d+/.test(swJs), 'sw.js must bump shell cache version');

    const distJs = fs.readFileSync(path.join(ROOT, 'dist/app.min.js'), 'utf8');
    assert.ok(distJs.includes('dtunes_automix_enabled'), 'dist/app.min.js must include automix.js');
});

test('Intermix iOS, LR4 dry-edge zero-cut handoffs, and PLL phase-lock contracts', () => {
    const automixJs = fs.readFileSync(path.join(ROOT, 'src/js/automix.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

    assert.ok(html.includes('id="intermix-bridge-audio"'), 'persistent pre-unlocked bridge audio element must exist for iOS');
    assert.ok(html.includes('<span>Intermix</span>'), 'UI label should be renamed from Automix to Intermix');
    assert.ok(!html.includes('id="cue-sheet"'), 'Cue sheet must be removed from Automix branch');
    assert.ok(!html.includes('id="btn-cue-header"'), 'Cue header button must be removed from Automix branch');

    assert.ok(automixJs.includes('createLR4Chain'), '160Hz crossover must use LR4 4th-order filters for flat 0 dB sum');
    assert.ok(automixJs.includes('dryASrc') && automixJs.includes('dryBSrc'), 'bridge must render bit-exact 0 dB dry lead-in and dry tail');
    assert.ok(automixJs.includes('new OfflineCtx(2, 128, SR)'), 'iOS WebKit OfflineAudioContext decoder must use >=128-frame quantum');
    assert.ok(automixJs.includes('unlockMobileAudioOnGesture'), 'iOS gesture unlock must prime persistent bridge audio element');
    assert.ok(automixJs.includes('seekAudioElementSafely'), 'seeking audio elements must wait for loadedmetadata on iOS');
    assert.ok(automixJs.includes('bEl.playbackRate = Math.max(0.94'), 'Android splice-in must use silent PLL phase-lock before crossfade');
    assert.ok(automixJs.includes('audio.playbackRate = Math.max(0.95'), 'Track B splice-out must use silent PLL phase-lock before crossfade');
});

test('Intermix Peaceful Seeking: preSec stays on Track A, postSec stays on Track B, and seeking back reverts midpoint cleanly', () => {
    const automix = loadAutomixModule();
    const { computeScalingSeekbarGeometry } = automix._dsp;

    // Geometry exposes exact camStart / camEnd for inverse seeking
    const g = computeScalingSeekbarGeometry({
        phase: 'in-bridge',
        zoom: 1,
        durA: 200,
        durB: 200,
        aCutIn: 180,
        overlapDur: 8,
        bEntryEndSec: 20,
        timelineSec: 184,
    });
    assert.ok(Number.isFinite(g.camStart) && Number.isFinite(g.camEnd));
    // Inverse at playhead (0.5) must recover exact timelineSec (184)
    const recovered = g.camStart + g.playhead * (g.camEnd - g.camStart);
    assert.ok(Math.abs(recovered - 184) < 1e-6, `Expected 184, got ${recovered}`);
});

test('Intermix Lyrics: fixes desktop/fullscreen/mobile containers and builds continuous dual-track timeline', () => {
    const lyricsCode = fs.readFileSync(path.join(ROOT, 'src/js/lyrics.js'), 'utf8');
    const containers = {};
    const makeEl = (id) => {
        const el = {
            id,
            innerHTML: '',
            offsetParent: {},
            isConnected: true,
            classList: { toggle() {}, add() {}, remove() {} },
            style: {},
            querySelectorAll: () => [],
            querySelector: () => null,
            getBoundingClientRect: () => ({ top: 0, height: 40 }),
            scrollBy: () => {},
        };
        containers[id] = el;
        return el;
    };
    ['sidebar-lyrics-scroll', 'fullscreen-lyrics-scroll', 'mobile-lyrics-scroll', 'sidebar-lyrics-sync-badge'].forEach(makeEl);

    const sandbox = {
        window: {},
        document: {
            getElementById: (id) => containers[id] || null,
            visibilityState: 'visible',
            body: { dataset: {} },
        },
        state: { currentTrack: { id: 'a1', name: 'Song A', artist: 'Artist A' } },
        audio: { currentTime: 10 },
        utils: { escapeHtml: (s) => String(s || '') },
        requestAnimationFrame: (fn) => { fn(); return 1; },
        cancelAnimationFrame: () => {},
        console,
        Map,
    };
    sandbox.window = sandbox;
    vm.runInNewContext(lyricsCode + '\nwindow.lyricsManager = lyricsManager;', sandbox);
    const lm = sandbox.window.lyricsManager;

    const lrcA = lm.parseLrc('[00:10.00]Line A1\n[02:55.00]Line A2\n[03:15.00]Outro cut off');
    const lrcB = lm.parseLrc('[00:02.00]Intro skipped\n[00:12.00]Line B1\n[00:18.00]Line B2');
    const trackA = { id: 'a1', name: 'Song A', artist: 'Artist A' };
    const trackB = { id: 'b1', name: 'Song B', artist: 'Artist B', img: 'b.jpg' };

    lm.cache.set(lm.getCacheKey(trackA), { syncedLyrics: 'x', parsedLines: lrcA });
    lm.cache.set(lm.getCacheKey(trackB), { syncedLyrics: 'y', parsedLines: lrcB });
    lm.currentLyrics = lm.cache.get(lm.getCacheKey(trackA));

    lm.setIntermixPlan({
        trackA,
        trackB,
        aCutIn: 180,
        handoffInSec: 175,
        preSec: 5,
        overlapDur: 8,
        tSwap: 9,
        tEnd: 13,
        bStart: 10,
        bEntryEndSec: 18,
        bPosAt: (t) => 10 + Math.max(0, t - 5),
    });

    // All three real containers must be populated with Track A + Intermix divider + Track B
    for (const id of ['sidebar-lyrics-scroll', 'fullscreen-lyrics-scroll', 'mobile-lyrics-scroll']) {
        assert.ok(containers[id].innerHTML.includes('Line A1'), `${id} should render Track A lyrics`);
        assert.ok(!containers[id].innerHTML.includes('Outro cut off'), `${id} should trim Track A lyrics past intermix cut`);
        assert.ok(containers[id].innerHTML.includes('intermix-lyrics-divider'), `${id} should render Intermix divider`);
        assert.ok(containers[id].innerHTML.includes('Line B1'), `${id} should render Track B lyrics starting from bStart`);
        assert.ok(!containers[id].innerHTML.includes('Intro skipped'), `${id} should skip Track B lyrics before bStart`);
    }
    assert.ok(containers['sidebar-lyrics-sync-badge'].innerHTML.includes('Intermix Sync'), 'sidebar badge should show Intermix Sync');
});
