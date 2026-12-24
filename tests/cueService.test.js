'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT = path.resolve(__dirname, '..');
const serverHandler = require('../server');
const {
  startCueSession,
  wakeCueSession,
  clampTimingToDuration,
  resolveCandidateTrack,
} = require('../lib/cueService');

function createMockReqRes({ method = 'POST', url = '/api/cue/session', body = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', 'content-type': 'application/json' };
  req.socket = { remoteAddress: '127.0.0.1' };
  process.nextTick(() => {
    req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  });

  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.getHeader = (k) => res.headers[k.toLowerCase()];
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    for (const [k, v] of Object.entries(hdrs)) res.headers[k.toLowerCase()] = v;
  };
  res.end = (chunk) => {
    res.writableEnded = true;
    const raw = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
    try { res.json = JSON.parse(raw); } catch (_) { res.json = null; }
    res.emit('finish');
  };
  return { req, res };
}

test('startCueSession resolves backup query when primary fails and clamps wakeup to actual track duration', async () => {
  const tried = [];
  const res = await startCueSession(
    { moodPrompt: 'late night drive', tasteBalance: 60 },
    {
      callAIWithMeta: async () => ({
        ok: true,
        model: 'openai/gpt-oss-20b',
        data: {
          action: 'start_session',
          next_track_query: 'Nonexistent Artist - Missing Track',
          backup_track_queries: ['The Weeknd - Blinding Lights'],
          entry_sec: 0,
          entry_label: 'Full Intro',
          exit_sec: 220,
          wake_up_at_sec: 190,
          mix_style: 'beat_first',
          overlap_bars: 8,
          dj_line: 'Starting smooth.',
        },
      }),
      resolveTrack: async (q) => {
        tried.push(q);
        if (q.includes('Missing')) return null;
        return {
          id: 'wknd-1',
          title: 'Blinding Lights',
          artist: 'The Weeknd',
          duration: 150,
          url: 'https://cdn.example.com/blinding.mp4',
          img: 'https://cdn.example.com/blinding.jpg',
        };
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.source, 'ai');
  assert.equal(res.degraded, false);
  assert.equal(res.track.id, 'wknd-1');
  assert.deepEqual(tried, ['Nonexistent Artist - Missing Track', 'The Weeknd - Blinding Lights']);
  // Real duration is 150s -> exit_sec clamped <= 138 and wake_up_at_sec <= exit_sec - 25
  assert.ok(res.decision.exit_sec <= 138, `exit_sec should clamp to <=138, got ${res.decision.exit_sec}`);
  assert.ok(res.decision.wake_up_at_sec <= res.decision.exit_sec - 25);
});

test('startCueSession degrades gracefully to catalog fallback when Groq is unavailable', async () => {
  const res = await startCueSession(
    { moodPrompt: 'acoustic chill' },
    {
      callAIWithMeta: async () => ({ ok: false, reason: 'missing_api_key', model: 'openai/gpt-oss-20b', data: null }),
      resolveTrack: async (q) => ({
        id: 'fb-1',
        title: 'Acoustic Sunset',
        artist: 'Indie Artist',
        duration: 195,
        url: 'https://cdn.example.com/fb.mp4',
        img: 'https://cdn.example.com/fb.jpg',
        queryUsed: q,
      }),
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.source, 'fallback');
  assert.equal(res.degraded, true);
  assert.equal(res.fallbackReason, 'missing_api_key');
  assert.equal(res.track.id, 'fb-1');
});

test('wakeCueSession skips already played tracks and supports live user interrupt', async () => {
  const res = await wakeCueSession(
    {
      moodPrompt: 'late night',
      userRequest: 'make it faster',
      currentTrack: { id: 'curr-1', title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 },
      sessionHistory: [{ id: 'curr-1', title: 'Blinding Lights', artist: 'The Weeknd' }],
    },
    {
      fetchLyrics: async () => ({ lines: [{ time: 45, text: 'I said ooh' }] }),
      callAIWithMeta: async () => ({
        ok: true,
        model: 'openai/gpt-oss-20b',
        data: {
          action: 'immediate_transition',
          next_track_query: 'The Weeknd - Blinding Lights',
          backup_track_queries: ['Dua Lipa - Levitating'],
          exit_sec: 120,
          entry_sec: 0,
          entry_label: 'Full Intro',
          mix_style: 'beat_first',
          overlap_bars: 8,
          wake_up_at_sec: 80,
          dj_line: 'Stepping up the tempo.',
        },
      }),
      resolveTrack: async (q) => {
        if (q.includes('Blinding')) {
          return { id: 'curr-1', title: 'Blinding Lights', artist: 'The Weeknd', duration: 200, url: 'https://cdn.example.com/1.mp4' };
        }
        return { id: 'dua-1', title: 'Levitating', artist: 'Dua Lipa', duration: 203, url: 'https://cdn.example.com/2.mp4' };
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.trigger, 'user_interrupt');
  assert.equal(res.nextTrack.id, 'dua-1');
});

test('server.js /api/cue/session returns provenance headers and 200 on fallback', async () => {
  const prevGroqKey = process.env.GROQ_API_KEY;
  const origFetch = global.fetch;
  try {
    delete process.env.GROQ_API_KEY;
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          results: [{
            id: 'srv-cue-1',
            name: 'Starboy',
            artists: { primary: [{ name: 'The Weeknd' }] },
            image: [{ quality: '500x500', url: 'https://cdn.example.com/art.jpg' }],
            downloadUrl: [{ quality: '320kbps', url: 'https://cdn.example.com/audio.mp4' }],
            duration: 210,
          }],
        },
      }),
    });

    const { req, res } = createMockReqRes({
      method: 'POST',
      url: '/api/cue/session',
      body: { moodPrompt: 'midnight drive' },
    });
    await serverHandler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-dtunes-ai-source'], 'fallback');
    assert.equal(res.headers['x-dtunes-degraded'], 'true');
    assert.equal(res.json.ok, true);
    assert.equal(res.json.track.id, 'srv-cue-1');
  } finally {
    global.fetch = origFetch;
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroqKey;
  }
});

test('Cue UI buttons and sheet are wired in index.html and bundled into dist/app.min.js', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('id="btn-cue-header"'), 'header Cue button must exist');
  assert.ok(html.includes('id="btn-cue-player"'), 'player bar Cue button must exist');
  assert.ok(html.includes('id="cue-sheet"'), 'Cue Live DJ sheet must exist');
  const bundle = fs.readFileSync(path.join(ROOT, 'dist/app.min.js'), 'utf8');
  assert.ok(bundle.includes('dtunes_unified_song_stats_v1'), 'cue.js must be bundled into dist/app.min.js');
  assert.ok(bundle.includes('dtunes_automix_enabled'), 'automix.js must remain bundled in dist/app.min.js');
});

test('sanitizeTrackQuery strips leaked schema hints and scoreTrackMatch rejects unrelated catalog results', () => {
  const { sanitizeTrackQuery, scoreTrackMatch } = require('../lib/cueService');
  assert.equal(
    sanitizeTrackQuery('A.R. Rahman - Jaan Pehechaan (Track 1 to open the set)'),
    'A.R. Rahman - Jaan Pehechaan'
  );
  assert.equal(
    scoreTrackMatch('Bon Iver - Skinny Love', { title: 'You Make It Easy To Fall In Love', artist: 'Three Crosses' }).accepted,
    false
  );
  assert.equal(
    scoreTrackMatch('Bonobo - Kiara', { title: 'Bad Boy (feat. Luana Kiara)', artist: 'Raaban, Tungevaag' }).accepted,
    false
  );
  assert.equal(
    scoreTrackMatch('The Weeknd - Blinding Lights', { title: 'Blinding Lights', artist: 'The Weeknd' }).accepted,
    true
  );
});

test('clampTimingToDuration enforces sensible floor so long tracks never wake at 15s', () => {
  const clamped = clampTimingToDuration({ exit_sec: 38, wake_up_at_sec: 15 }, 204);
  assert.ok(clamped.exit_sec >= 110 && clamped.exit_sec <= 192, `unexpected exit_sec: ${clamped.exit_sec}`);
  assert.ok(clamped.wake_up_at_sec >= 60 && clamped.wake_up_at_sec <= clamped.exit_sec - 25, `unexpected wake_up_at_sec: ${clamped.wake_up_at_sec}`);
});
