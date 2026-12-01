const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('player: a missing stream backend is reported as a connection gap, not as a YouTube block', () => {
  const player = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');
  assert.ok(!player.includes('YouTube blocked audio streaming'), 'isStreamReady() === false only means no stream backend is configured');
  assert.ok(player.includes('No streaming server is connected'), 'toast must tell the truth about the missing stream backend');
  assert.ok(player.includes('STREAM_BACKEND_URL'), 'console hint must name the env var that fixes it');
});

test('compose: optional cloudflared tunnel profile exists for residential hosting', () => {
  const compose = fs.readFileSync(path.join(__dirname, '../deploy/stream-backend/docker-compose.yml'), 'utf8');
  assert.ok(compose.includes('cloudflared') && compose.includes('profiles: ["tunnel"]'));
  assert.ok(compose.includes('STREAM_BACKEND_URL: ""'), 'stream host must never redirect to itself');
});

test('player and api diagnose unreachable stream host and backend detail codes without throwing away cache first', () => {
  const api = fs.readFileSync(path.join(__dirname, '../src/js/api.js'), 'utf8');
  const player = fs.readFileSync(path.join(__dirname, '../src/js/player.js'), 'utf8');

  assert.ok(api.includes('probeStreamStatus'), 'api.js must expose probeStreamStatus to surface backend detail.code');
  assert.ok(api.includes('stream_host_unreachable'), 'api.js must detect unreachable dedicated stream hosts');
  assert.ok(player.includes('probeStreamStatus'), 'player.js must probe /resolve before discarding newly-cached streams');
  assert.ok(player.includes('js_challenge_failed') && player.includes('po_token_required'), 'player.js must handle structured backend error codes');
  assert.ok(!player.includes('switchToNextApi'), 'player.js must not call removed switchToNextApi helper');
});
