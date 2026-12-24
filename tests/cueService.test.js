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

test('suggestCuePrompts returns AI-tailored prompts from Daily Mix taste data and falls back cleanly', async () => {
  const { suggestCuePrompts } = require('../lib/cueService');
  const taste = {
    artists: [{ name: 'Arijit Singh', count: 14 }, { name: 'The Weeknd', count: 9 }],
    playlists: [{ name: 'Midnight Drives', count: 12, songs: [{ title: 'Kesariya', artist: 'Arijit Singh' }] }],
    liked: [{ title: 'Starboy', artist: 'The Weeknd' }],
    history: [{ title: 'Tum Hi Ho', artist: 'Arijit Singh' }],
  };
  const aiRes = await suggestCuePrompts(
    { taste, localHour: 23 },
    {
      callAIWithMeta: async () => ({
        ok: true,
        model: 'openai/gpt-oss-20b',
        data: {
          suggestions: [
            { label: 'Midnight Arijit', prompt: 'Soulful late-night Arijit Singh and warm Hindi melodies' },
            { label: 'Weeknd Synth', prompt: 'Moody midnight synth drives like The Weeknd and Starboy' },
            { label: 'Midnight Drives+', prompt: 'Expand my Midnight Drives playlist with hidden gems' },
          ],
        },
      }),
    }
  );
  assert.equal(aiRes.ok, true);
  assert.equal(aiRes.source, 'ai');
  assert.equal(aiRes.suggestions.length, 3);

  const fbRes = await suggestCuePrompts(
    { taste, localHour: 23 },
    { callAIWithMeta: async () => ({ ok: false, reason: 'timeout', data: null }) }
  );
  assert.equal(fbRes.ok, true);
  assert.equal(fbRes.source, 'fallback');
  assert.ok(fbRes.suggestions.some((s) => s.prompt.includes('Arijit Singh')));
  assert.ok(fbRes.suggestions.some((s) => s.prompt.includes('Midnight Drives')));
});

test('cue.js submitPrompt handles D-Tunes object-map state.playlists without throwing and plays track', async () => {
  const vm = require('node:vm');
  const code = fs.readFileSync(path.join(ROOT, 'src/js/cue.js'), 'utf8');
  let fetchCalledWith = null;
  let playedTrack = null;

  const elements = {
    'cue-prompt-input': { value: 'chill indie night', addEventListener() {} },
    'cue-balance': { value: '60' },
    'cue-sheet': { classList: { toggle() {} }, contains: () => false, querySelectorAll: () => [] },
    'cue-chips': { innerHTML: '', appendChild() {} },
    'cue-go-btn': { disabled: false, textContent: 'Start Cue' },
    'cue-status-strip': { textContent: '' },
    'cue-engine-badge': { textContent: '', className: '' },
    'cue-next-card': { classList: { add() {}, remove() {} } },
    'cue-stop-btn': { classList: { toggle() {} }, addEventListener() {} },
    'audio-el': { addEventListener() {}, currentTime: 0, duration: 200 },
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    Array,
    Object,
    Number,
    String,
    Boolean,
    localStorage: { getItem: () => null, setItem() {} },
    document: {
      readyState: 'complete',
      getElementById: (id) => elements[id] || null,
      createElement: () => ({
        type: '', className: '', textContent: '', title: '',
        setAttribute() {}, addEventListener() {},
      }),
      addEventListener() {},
    },
    fetch: async (url, opts) => {
      fetchCalledWith = { url, body: JSON.parse(opts.body) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          source: 'ai',
          decision: { dj_line: 'Rolling chill indie night', wake_up_at_sec: 140 },
          track: { id: 'trk-1', title: 'Apocalypse', artist: 'Cigarettes After Sex', duration: 290, url: 'https://cdn.example.com/a.mp4' },
        }),
      };
    },
  };
  sandbox.window = sandbox;
  sandbox.window.innerWidth = 1280;
  sandbox.window.addEventListener = () => {};
  sandbox.window.state = {
    playlists: { 'Midnight Chill': [{ id: 'p1', name: 'Kesariya', artist: 'Arijit Singh' }] },
    likedIds: ['p1'],
    libraryIds: ['p1'],
    playHistory: [{ id: 'p1', name: 'Kesariya', artist: 'Arijit Singh' }],
    artistPlayCounts: { 'Arijit Singh': 12 },
    dislikedSongs: [],
    playing: true,
  };
  sandbox.window.player = {
    playDirect: async (t) => { playedTrack = t; },
  };

  vm.runInNewContext(code, sandbox);
  await sandbox.window.cueDJ.submitPrompt();

  assert.ok(fetchCalledWith, 'fetch(/api/cue/session) must be called');
  assert.equal(fetchCalledWith.url, '/api/cue/session');
  assert.equal(fetchCalledWith.body.moodPrompt, 'chill indie night');
  assert.equal(fetchCalledWith.body.taste.playlists[0].name, 'Midnight Chill');
  assert.equal(fetchCalledWith.body.taste.artists[0].name, 'Arijit Singh');
  assert.ok(playedTrack && playedTrack.id === 'trk-1', 'returned track must be played via player.playDirect');
});

test('resolvePacingMode defaults to dj_cut and honors prompt overrides', () => {
  const { resolvePacingMode, inferSteeringFallbackAction } = require('../lib/cueService');
  assert.equal(resolvePacingMode('', 'late night drive'), 'dj_cut');
  assert.equal(resolvePacingMode('dj_cut', 'play this full please'), 'full');
  assert.equal(resolvePacingMode('dj_cut', 'give me rapid cuts'), 'rapid');
  assert.equal(inferSteeringFallbackAction('bring in Hindi'), 'finish_phrase_transition');
  assert.equal(inferSteeringFallbackAction('let this finish then play chill'), 'update_next_only');
  assert.equal(inferSteeringFallbackAction('skip now'), 'immediate_transition');
});

test('wakeCueSession clamps finish_phrase_transition to 7-16s ahead and schedules next track wake separately', async () => {
  const res = await wakeCueSession(
    {
      moodPrompt: 'late night drive',
      pacingMode: 'dj_cut',
      userRequest: 'bring in Hindi vibes',
      currentTrack: { id: 'curr-1', title: 'Blinding Lights', artist: 'The Weeknd', duration: 204 },
      currentTime: 50,
      sessionHistory: [{ id: 'curr-1', title: 'Blinding Lights', artist: 'The Weeknd' }],
    },
    {
      fetchLyrics: async () => null,
      callAIWithMeta: async () => ({
        ok: true,
        model: 'openai/gpt-oss-20b',
        data: {
          action: 'finish_phrase_transition',
          next_track_query: 'Arijit Singh - Kesariya',
          backup_track_queries: ['Arijit Singh - Tum Hi Ho'],
          exit_sec: 60,
          entry_sec: 42,
          entry_label: 'Chorus',
          mix_style: 'beat_first',
          overlap_bars: 8,
          dj_line: 'Finishing this phrase, then sliding into Kesariya.',
        },
      }),
      resolveTrack: async () => ({
        id: 'kes-1',
        title: 'Kesariya',
        artist: 'Arijit Singh',
        duration: 268,
        url: 'https://cdn.example.com/kesariya.mp4',
      }),
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.decision.action, 'finish_phrase_transition');
  assert.ok(res.decision.exit_sec >= 57 && res.decision.exit_sec <= 66, `exit_sec should be ~57-66, got ${res.decision.exit_sec}`);
  assert.equal(res.decision.entry_sec, 42);
  assert.ok(res.decision.next_wake_up_at_sec > 42 && res.decision.next_wake_up_at_sec < 240);
});

test('mobile compact bar prevents accidental dblclick likes, supports tap expand, and guards Cue silent WAV priming', () => {
  const fs = require('node:fs');
  const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
  const mainJs = fs.readFileSync(require('node:path').join(__dirname, '../src/js/main.js'), 'utf8');
  const playerJs = fs.readFileSync(require('node:path').join(__dirname, '../src/js/player.js'), 'utf8');
  const cueJs = fs.readFileSync(require('node:path').join(__dirname, '../src/js/cue.js'), 'utf8');

  assert.ok(html.includes('id="m-btn-play"'), 'Mobile play/pause button should have id="m-btn-play"');
  assert.ok(html.includes('!deviceMode.isMobileUI()') || html.includes('!(window.deviceMode && deviceMode.isMobileUI())'), '#info-island dblclick must be disabled on mobile UI');
  assert.ok(playerJs.includes('if (!state.loaded && !state.currentTrack) return;'), 'togglePlay should allow starting when currentTrack exists');
  assert.ok(mainJs.includes('isCueSilentPrime'), 'main.js must ignore Cue silent WAV priming audio events');
  assert.ok(mainJs.includes("island.addEventListener('click'"), 'main.js must include click fallback to expand compact mobile bar');
  assert.ok(cueJs.includes('window.__dtunesCuePrimingAudio = true'), 'cue.js must flag silent WAV priming');
  assert.ok(cueJs.includes('window.state.queue = [track]'), 'cue.js must replace old playlist queue on session start');
});

test('startCueSession fallback extracts clean genre keywords from sentence prompts before library fallback', async () => {
  const seenQueries = [];
  const res = await startCueSession(
    {
      moodPrompt: 'Play songs matching my "Bollywood Fusion" playlist vibe plus new gems',
      taste: { liked: [{ title: 'Blinding Lights', artist: 'The Weeknd' }] },
    },
    {
      callAIWithMeta: async () => ({ ok: false, reason: 'ai_unavailable' }),
      resolveTrack: async (query) => {
        seenQueries.push(query);
        if (query === 'Bollywood Fusion') {
          return {
            id: 'bf-1',
            title: 'Jai Ho',
            artist: 'A.R. Rahman',
            duration: 318,
            url: 'https://cdn.example.com/jaiho.mp4',
          };
        }
        return null;
      },
    }
  );
  assert.equal(res.ok, true);
  assert.equal(seenQueries[0], 'Bollywood Fusion');
  assert.equal(res.track.title, 'Jai Ho');
});

test('iOS offscreen haptic clicks never close Cue sheet and mobile deviceMode is exposed globally', () => {
  const hapticsSrc = fs.readFileSync(path.join(__dirname, '..', 'haptics.js'), 'utf8');
  const cueSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'cue.js'), 'utf8');
  const stateSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'state.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ui.js'), 'utf8');

  assert.match(hapticsSrc, /label\.addEventListener\('click', stopEvent\)/);
  assert.match(hapticsSrc, /input\.addEventListener\('click', stopEvent\)/);
  assert.match(hapticsSrc, /data-haptic-offscreen/);
  assert.match(cueSrc, /data-haptic-offscreen/);
  assert.match(cueSrc, /target\.isConnected === false/);
  assert.match(stateSrc, /window\.deviceMode = deviceMode/);
  assert.match(uiSrc, /__dtunesLastMobileExpandAt/);
});

test('startCueSession locks Track 2 alongside Track 1 and initializes agentMemory', async () => {
  const { startCueSession } = require('../lib/cueService');
  const resolvedCalls = [];
  const res = await startCueSession(
    { moodPrompt: 'Bollywood Fusion', pacingMode: 'dj_cut' },
    {
      callAIWithMeta: async () => ({
        ok: true,
        model: 'openai/gpt-oss-20b',
        data: {
          action: 'start_session',
          next_track_query: 'A.R. Rahman - Tere Bina',
          backup_track_queries: ['Pritam - Kesariya'],
          locked_next_track_query: 'Ritviz - Udd Gaye',
          upcoming_options: ['Ritviz - Udd Gaye', 'Nucleya - Laung Gawacha'],
          exit_sec: 95,
          wake_up_at_sec: 65,
          dj_line: 'Opening with Tere Bina, Udd Gaye locked next',
          memory_note: 'Starting soulful Bollywood fusion before lifting into electronic folk.',
        },
      }),
      resolveTrack: async (q) => {
        resolvedCalls.push(q);
        if (q.includes('Tere Bina')) {
          return { id: 't1', title: 'Tere Bina', artist: 'A.R. Rahman', duration: 240, url: 'https://cdn.example/t1.mp4' };
        }
        if (q.includes('Udd Gaye')) {
          return { id: 't2', title: 'Udd Gaye', artist: 'Ritviz', duration: 200, url: 'https://cdn.example/t2.mp4' };
        }
        return null;
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.track.id, 't1');
  assert.equal(res.lockedNextTrack.id, 't2');
  assert.ok(res.agentMemory);
  assert.equal(res.agentMemory.originalPrompt, 'Bollywood Fusion');
  assert.equal(res.agentMemory.lockedNextTrack.id, 't2');
  assert.ok(res.agentMemory.arcSummary.includes('Bollywood fusion'));
  assert.ok(res.agentMemory.playedTracks.some((t) => t.id === 't1'));
});

test('finalizeCueTransition loads LRCLIB lyrics for BOTH songs and updates agentMemory with lyric-timed exit/entry', async () => {
  const { finalizeCueTransition } = require('../lib/cueService');
  const lyricQueries = [];
  let seenPrompt = '';
  const res = await finalizeCueTransition(
    {
      moodPrompt: 'Bollywood Fusion',
      pacingMode: 'dj_cut',
      currentTime: 18,
      currentTrack: { id: 't1', title: 'Tere Bina', artist: 'A.R. Rahman', duration: 240 },
      nextTrack: { id: 't2', title: 'Udd Gaye', artist: 'Ritviz', duration: 200 },
      agentMemory: {
        originalPrompt: 'Bollywood Fusion',
        arcSummary: 'Opening soulful before lifting energy.',
        playedTracks: [{ id: 't1', title: 'Tere Bina', artist: 'A.R. Rahman' }],
      },
    },
    {
      fetchLyrics: async (title, artist) => {
        lyricQueries.push(`${artist} - ${title}`);
        if (title === 'Tere Bina') {
          return { lines: [{ time: 30, text: 'Tere bina besuadi' }, { time: 88, text: 'Spotlight chorus peak ends' }] };
        }
        return { lines: [{ time: 10, text: 'Soft build' }, { time: 28, text: 'Hum toh udd gaye hook' }] };
      },
      callAIWithMeta: async (prompt) => {
        seenPrompt = prompt;
        return {
          ok: true,
          model: 'openai/gpt-oss-20b',
          data: {
            action: 'schedule_transition',
            confirmed: true,
            exit_sec: 92,
            entry_sec: 26,
            entry_label: 'Pre-Hook',
            mix_style: 'lead_over_beat',
            overlap_bars: 8,
            dj_line: 'Blending right after the chorus into Udd Gaye',
            reason: 'Current spotlight chorus finishes around 88s; next hook lands at 28s.',
            memory_note: 'Transitioning from soulful peak into upbeat electronic hook.',
          },
        };
      },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(lyricQueries.length, 2);
  assert.equal(res.lyricsUsed.current, true);
  assert.equal(res.lyricsUsed.next, true);
  assert.ok(seenPrompt.includes('Spotlight chorus peak ends'));
  assert.ok(seenPrompt.includes('Hum toh udd gaye hook'));
  assert.equal(res.decision.exit_sec, 92);
  assert.equal(res.decision.entry_sec, 26);
  assert.equal(res.decision.entry_label, 'Pre-Hook');
  assert.ok(res.agentMemory.arcSummary.includes('upbeat electronic hook'));
});

test('Daily Mix like/dislike buttons keep relative layout and haptics.js guards :has(> .dverse-haptic-cover)', () => {
  const aiHubSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ai-hub.js'), 'utf8');
  const hapticsSrc = fs.readFileSync(path.join(__dirname, '..', 'haptics.js'), 'utf8');
  assert.match(hapticsSrc, /:has\(> \.dverse-haptic-cover\)/);
  assert.match(aiHubSrc, /data-mix-feedback-btn="like" data-haptic="none"/);
  assert.match(aiHubSrc, /data-mix-feedback-btn="dislike" data-haptic="none"/);
  assert.match(aiHubSrc, /relative p-1\.5 rounded-full/);
});
