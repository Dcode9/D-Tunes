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

test('Automix DSP: equal-power splice curves preserve constant power (sin^2 + cos^2 = 1) and soft ceiling preserves 1:1 unity dry gain', () => {
    const automix = loadAutomixModule();
    const { makeEqualPowerCurve, makeSoftCeilingCurve } = automix._dsp;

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

    const curve = makeSoftCeilingCurve();
    // Midpoint (x=0) must be exact 0; dry linear region (|x| <= 0.8) must be exact 1:1 unity gain
    const mid = Math.floor(curve.length / 2);
    assert.ok(Math.abs(curve[mid]) < 1e-3);
    const sampleIdx = Math.floor(0.75 * (curve.length - 1)); // x = +0.5
    const xVal = (sampleIdx * 2) / (curve.length - 1) - 1;
    assert.ok(Math.abs(curve[sampleIdx] - xVal) < 1e-5, 'Dry region must stay exact 1:1 unity gain');
    // Peak ceiling must stay below 0 dBFS
    assert.ok(curve[curve.length - 1] < 0.92 && curve[curve.length - 1] > 0.85);
});

test('Automix DSP: Track B position mapper integrates tempo ramp continuously for zero-cut handoff', () => {
    const automix = loadAutomixModule();
    const { createTrackBPositionMapper } = automix._dsp;

    const bStart = 4.0;
    const preSec = 2.0;
    const overlapDur = 8.0;
    const tempoRatioB = 1.05;
    const totalDur = 14.0; // tEnd = 10.0, tGlideEnd = 12.2, tail = 1.8
    const bPosAt = createTrackBPositionMapper(bStart, preSec, overlapDur, tempoRatioB, true, totalDur);

    assert.equal(bPosAt(0), bStart);
    assert.equal(bPosAt(preSec), bStart);
    assert.ok(Math.abs(bPosAt(preSec + overlapDur) - (bStart + overlapDur * tempoRatioB)) < 1e-6);

    // At tGlideEnd (12.2), integral of linear ramp from 1.05 -> 1.0 over 2.2s is 0.5*(1.05+1.0)*2.2 = 2.255
    const expectedAtGlideEnd = bStart + 8.0 * 1.05 + 0.5 * (1.05 + 1.0) * 2.2;
    assert.ok(Math.abs(bPosAt(12.2) - expectedAtGlideEnd) < 1e-6);

    // After tGlideEnd, rate is 1.0x
    assert.ok(Math.abs(bPosAt(14.0) - (expectedAtGlideEnd + 1.8)) < 1e-6);
});

test('Automix UI: scaling seekbar maps Normal A -> Scaled [1..2] -> Normal B cleanly', () => {
    const automix = loadAutomixModule();
    const { computeScalingSeekbarGeometry } = automix._dsp;

    // Stage 1: Normal Track A approaching exit (|--------------------------------@----|)
    const gNormalA = computeScalingSeekbarGeometry({
        phase: 'normal-a',
        zoom: 0,
        pAExit: 0.90,
        pAEnd: 0.96,
        preProgressA: 0.88,
    });
    assert.equal(gNormalA.active, false);
    assert.equal(gNormalA.showUpcomingMarker, true);
    assert.ok(Math.abs(gNormalA.playhead - 0.88) < 1e-6);

    // Stage 2: Zoomed into Intermix transition (|-----1---@---------------------2-----|)
    const gStart = computeScalingSeekbarGeometry({
        phase: 'in-bridge',
        zoom: 1,
        pAExit: 0.90,
        pAEnd: 0.96,
        bridgeU: 0.0,
    });
    assert.equal(gStart.active, true);
    assert.ok(Math.abs(gStart.x1 - 0.15) < 1e-6);
    assert.ok(Math.abs(gStart.x2 - 0.85) < 1e-6);
    assert.ok(Math.abs(gStart.playhead - 0.15) < 1e-6);

    const gMid = computeScalingSeekbarGeometry({
        phase: 'in-bridge',
        zoom: 1,
        pAExit: 0.90,
        pAEnd: 0.96,
        bridgeU: 0.5,
    });
    assert.ok(Math.abs(gMid.playhead - 0.50) < 1e-6);

    const gEnd = computeScalingSeekbarGeometry({
        phase: 'in-bridge',
        zoom: 1,
        pAExit: 0.90,
        pAEnd: 0.96,
        bridgeU: 1.0,
    });
    assert.ok(Math.abs(gEnd.playhead - 0.85) < 1e-6);

    // Stage 3: Zooming back out onto Track B (|-----@-------------------------------|)
    const gOutDone = computeScalingSeekbarGeometry({
        phase: 'zoom-out',
        zoom: 1.0,
        pBEntry: 0.10,
        pBStartApprox: 0.03,
        postBProgress: 0.12,
    });
    assert.equal(gOutDone.active, false);
    assert.ok(Math.abs(gOutDone.playhead - 0.12) < 1e-6);
});

test('Automix Integration: unified EQ bus, HTML scaling overlay, and bundled dist output are wired', () => {
    const vizJs = fs.readFileSync(path.join(ROOT, 'src/js/visualizer.js'), 'utf8');
    assert.ok(vizJs.includes('masterBusInput'), 'visualizer.js must expose unified masterBusInput');
    assert.ok(vizJs.includes('bridgeFadeGain.connect(bridgeVolumeGain)'), 'bridge must pass through volume gain');
    assert.ok(vizJs.includes('bridgeVolumeGain.connect(masterBusInput)'), 'bridge must feed masterBusInput before EQ');
    assert.ok(vizJs.includes('masterBusInput;\n                previousNode.connect(preAmpGain)'), 'masterBusInput must feed preAmpGain -> 10-band EQ');
    assert.ok(vizJs.includes('window.dtunesAudioBus'), 'visualizer.js must expose window.dtunesAudioBus');

    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('id="intermix-seek-overlay"'), 'main seekbar scaling overlay must exist');
    assert.ok(html.includes('id="intermix-marker-1"'), 'marker 1 must exist');
    assert.ok(html.includes('id="intermix-marker-2"'), 'marker 2 must exist');
    assert.ok(html.includes('id="fs-intermix-seek-overlay"'), 'fullscreen seekbar scaling overlay must exist');
    assert.ok(html.includes('id="btn-automix-queue"'), 'Queue Automix toggle must exist');
    assert.ok(html.includes('id="btn-automix-player"'), 'Player bar Automix toggle must exist');

    const distJs = fs.readFileSync(path.join(ROOT, 'dist/app.min.js'), 'utf8');
    assert.ok(distJs.includes('dtunes_automix_enabled'), 'dist/app.min.js must include automix.js');
});
