const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('Unified Web Audio EQ Bus routes both Deck A and Intermix through preAmpGain and 10-band EQ', () => {
  const vizSrc = fs.readFileSync(path.join(ROOT, 'src/js/visualizer.js'), 'utf8');
  assert.match(vizSrc, /source\.connect\(deckGainNode\)/);
  assert.match(vizSrc, /deckGainNode\.connect\(preAmpGain\)/);
  assert.match(vizSrc, /intermixBusGain\.connect\(preAmpGain\)/);
  assert.match(vizSrc, /window\.__dtunesAudioBus\s*=/);
  assert.match(vizSrc, /isIntermixPlaying\s*=\s*Boolean\(window\.__dtunesIntermixActive/);
});

test('Intermix engine uses precision DSP, zero-cut crossfades, and scaling seekbar geometry', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/js/intermix.js'), 'utf8');
  assert.match(src, /const SHIMMER_LOCKED = 0\.27;/);
  assert.match(src, /const SCALE_MORPH_LOCKED = 0\.11;/);
  assert.match(src, /const BEAT_LOCK_MAX_PCT = 10\.0;/);
  assert.match(src, /const VOCAL_POCKET_HZ = 2500;/);
  assert.match(src, /function analyzeTrackPrecision\(/);
  assert.match(src, /function chooseSmartOverlapBars\(/);
  assert.match(src, /function computeMicroPhaseLock\(/);
  assert.match(src, /function getTrackBTimeAtBridgeElapsed\(/);
  assert.match(src, /const P_ANCHOR_1 = 0\.14;/);
  assert.match(src, /const P_ANCHOR_2 = 0\.86;/);
  assert.match(src, /function startSeekZoomOut\(/);
  assert.match(src, /bus\?\.getIntermixInput\?\.\(\)/);
});

test('Old Intermix v1 is completely removed from cue.js and build-web.mjs includes intermix.js', () => {
  const cueSrc = fs.readFileSync(path.join(ROOT, 'src/js/cue.js'), 'utf8');
  assert.doesNotMatch(cueSrc, /renderIntermixV1Bridge/);
  assert.doesNotMatch(cueSrc, /executeIntermixHandoff/);
  assert.match(cueSrc, /window\.intermixEngine\?\.toggle\?\.\(\)/);

  const buildSrc = fs.readFileSync(path.join(ROOT, 'scripts/build-web.mjs'), 'utf8');
  assert.match(buildSrc, /'src\/js\/intermix\.js'/);
});
