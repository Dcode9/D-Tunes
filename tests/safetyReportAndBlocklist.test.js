'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const { validateSafetyReportBody } = require('../lib/apiSecurity');
const store = require('../lib/jsonStore');
const {
  clearResponseCache,
  buildRecommendations,
  buildMixes,
  buildAutoplay,
  submitSafetyReport,
} = require('../lib/recommendationRoutes');
const handleRequest = require('../server');

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Track ${index}`;
  return {
    saavn_id: overrides.saavn_id || `s${index}`,
    id: overrides.id || `s${index}`,
    title,
    name: title,
    primary_artists: overrides.artist || `Artist ${index}`,
    artist: overrides.artist || `Artist ${index}`,
    album: overrides.album || `Album ${index}`,
    language: overrides.language || 'English',
    duration: 180 + index,
    url: `https://cdn.example.com/audio/${index}.mp3`,
    img: `https://cdn.example.com/art/${index}.jpg`,
    ...overrides,
  };
}

function createFakeSaavn(library) {
  return {
    getSong: async (id) => library.find((s) => s.id === id) || library[0],
    getSongSuggestions: async (_id, limit) => library.slice(0, limit),
    getArtistTopSongs: async (_artist, limit) => library.slice(0, limit),
    searchSongs: async (query, limit) => {
      const q = String(query || '').toLowerCase();
      const matched = library.filter((s) => q.includes(s.title.toLowerCase()));
      return (matched.length > 0 ? matched : library).slice(0, limit);
    },
    getTrending: async (limit) => library.slice(0, limit),
  };
}

function withTempStore(fn) {
  const originalCwd = process.cwd();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-safety-'));
  process.chdir(tmpDir);
  store.clearStoreCache();
  clearResponseCache();
  return Promise.resolve()
    .then(() => fn(tmpDir))
    .finally(() => {
      store.clearStoreCache();
      clearResponseCache();
      process.chdir(originalCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
}

function makeMockRequest(method, urlPath, bodyObj = null, headers = {}) {
  const req = new (require('node:events').EventEmitter)();
  req.method = method;
  req.url = urlPath;
  req.headers = { host: 'localhost:3000', ...headers };
  req.resume = () => {};
  if (bodyObj !== null) {
    req.body = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
  }
  return req;
}

function makeMockResponse() {
  let statusCode = 200;
  let responseHeaders = {};
  const chunks = [];
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  return {
    writeHead(status, hdrs) {
      statusCode = status;
      responseHeaders = hdrs || {};
    },
    end(payload) {
      if (payload) chunks.push(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload)));
      resolveDone({
        status: statusCode,
        headers: responseHeaders,
        text: Buffer.concat(chunks).toString('utf8'),
        json() { return JSON.parse(this.text); },
      });
    },
    done,
  };
}

test('validateSafetyReportBody accepts structured Policy 11.16 track reports and rejects invalid payloads', () => {
  const valid = validateSafetyReportBody({
    userId: 'user-123',
    feature: 'AI Autoplay · Song Recommendation',
    issueType: 'Hallucinated or Misleading',
    contentSummary: 'Track: "Midnight Static" by Unknown Artist',
    details: 'Wrong artist attribution and audio glitches.',
    hideTrack: true,
    track: { id: 'bad-1', title: 'Midnight Static', artist: 'Unknown Artist' },
    name: 'Listener',
    email: 'listener@example.com',
  });

  assert.equal(valid.ok, true);
  assert.equal(valid.value.category, 'ai_safety');
  assert.equal(valid.value.hideTrack, true);
  assert.equal(valid.value.track.id, 'bad-1');
  assert.equal(valid.value.track.title, 'Midnight Static');

  const missingDetails = validateSafetyReportBody({
    userId: 'user-123',
    feature: 'Daily Mix',
    details: '   ',
  });
  assert.equal(missingDetails.ok, false);

  const polluted = validateSafetyReportBody(JSON.parse('{"details":"bad","__proto__":{"admin":true}}'));
  assert.equal(polluted.ok, false);

  const generalReport = validateSafetyReportBody({
    userId: 'user-123',
    details: 'General AI safety concern',
  });
  assert.equal(generalReport.ok, true);
  assert.equal(generalReport.value.track, null);
  assert.equal(generalReport.value.hideTrack, false);
});

test('recordSafetyReport writes to dtunes_ai_safety_reports when remote is enabled and falls back to jsonStore on failure', async () => {
  await withTempStore(async () => {
    const remoteCalls = [];
    const okFetch = async (url, opts) => {
      remoteCalls.push({ url, method: opts.method, body: JSON.parse(opts.body) });
      return {
        ok: true,
        status: 201,
        json: async () => [{ id: 901 }],
      };
    };

    const remoteRes = await store.recordSafetyReport(
      {
        userId: '11111111-2222-3333-4444-555555555555',
        feature: 'AI Autoplay',
        issueType: 'Inappropriate Content',
        details: 'Harmful output',
        hideTrack: true,
        track: { id: 'track-99', title: 'Bad Song', artist: 'Bad Artist' },
      },
      { enabled: true, fetch: okFetch }
    );

    assert.equal(remoteRes.storage, 'supabase');
    assert.equal(remoteRes.reportId, 901);
    assert.equal(remoteRes.hidden, true);
    assert.equal(remoteCalls.length, 1);
    assert.ok(remoteCalls[0].url.includes('/rest/v1/dtunes_ai_safety_reports'));
    assert.ok(!remoteCalls[0].url.includes('dtunes_feedback'));

    const failingFetch = async () => ({ ok: false, status: 503 });
    const fallbackRes = await store.recordSafetyReport(
      {
        userId: '11111111-2222-3333-4444-555555555555',
        feature: 'Daily Mix',
        issueType: 'Hallucinated or Misleading',
        details: 'Fallback persistence check',
        hideTrack: true,
        track: { id: 'track-100', title: 'Fallback Bad Song', artist: 'Some Artist' },
      },
      { enabled: true, fetch: failingFetch }
    );

    assert.equal(fallbackRes.storage, 'local');
    assert.equal(fallbackRes.hidden, true);

    const blocklist = store.getLocalSafetyBlocklist('11111111-2222-3333-4444-555555555555');
    assert.ok(blocklist.ids.includes('track-99'));
    assert.ok(blocklist.ids.includes('track-100'));
  });
});

test('POST /api/music/safety-report returns HTTP 201, blocks track across recommendations/mixes/autoplay, and invalidates cache', async () => {
  await withTempStore(async () => {
    const userId = 'listener-safety-1';
    const library = Array.from({ length: 30 }, (_, i) => makeSong(i + 1));
    const badSong = library[0]; // s1, "Track 1" by "Artist 1"
    const fakeSaavn = createFakeSaavn(library);

    // 1. Submit invalid report -> HTTP 400
    const badReq = makeMockRequest('POST', '/api/music/safety-report', { userId, details: '' });
    const badRes = makeMockResponse();
    await handleRequest(badReq, badRes);
    const badOut = await badRes.done;
    assert.equal(badOut.status, 400);

    // 2. Submit valid track report -> HTTP 201
    const req = makeMockRequest('POST', '/api/music/safety-report', {
      userId,
      feature: 'AI Autoplay · Song Recommendation',
      issueType: 'Inappropriate Content',
      contentSummary: `Track: "${badSong.title}" by ${badSong.artist}`,
      details: 'Unsafe AI track recommendation',
      hideTrack: true,
      track: { id: badSong.id, title: badSong.title, artist: badSong.artist },
      name: 'Listener',
      email: 'private-reporter@example.com',
    });
    const res = makeMockResponse();
    await handleRequest(req, res);
    const out = await res.done;
    assert.equal(out.status, 201);
    const payload = out.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.hidden, true);
    assert.equal(payload.storage, 'local');
    assert.equal(payload.blockedTrack.id, badSong.id);
    // Ensure reporter email is not leaked in API response
    assert.ok(!out.text.includes('private-reporter@example.com'));

    // 3. Verify recommendations exclude reported track
    const recs = await buildRecommendations(
      { userId, limit: 15 },
      {
        saavn: fakeSaavn,
        getRecommendations: async () => library.slice(0, 20),
      }
    );
    assert.equal(recs.songs.some((s) => s.id === badSong.id), false);

    // 4. Verify legacy daily mixes exclude reported track
    const aiPlaylists = {
      playlists: [
        {
          categoryTitle: 'Late Night',
          title: 'Night Drive',
          description: 'Chill tracks',
          styleIndex: 0,
          songs: [
            { title: badSong.title, artist: badSong.artist },
            { title: library[1].title, artist: library[1].artist },
            { title: library[2].title, artist: library[2].artist },
            { title: library[3].title, artist: library[3].artist },
          ],
        },
      ],
    };
    const mixes = await buildMixes(
      { userId, limit: 15 },
      {
        saavn: fakeSaavn,
        callAI: async () => aiPlaylists,
      }
    );
    assert.ok(mixes.mixes.length > 0);
    for (const mix of mixes.mixes) {
      assert.equal(mix.songs.some((s) => s.id === badSong.id), false);
    }

    // 5. Verify autoplay excludes reported track
    const autoplay = await buildAutoplay(
      { userId, seedSongId: 's20', seedTitle: 'Track 20', seedArtist: 'Artist 20', limit: 8 },
      {
        saavn: fakeSaavn,
        callAI: async () => ({
          songs: [
            { title: badSong.title, artist: badSong.artist },
            { title: library[4].title, artist: library[4].artist },
            { title: library[5].title, artist: library[5].artist },
          ],
        }),
      }
    );
    assert.equal(autoplay.songs.some((s) => s.id === badSong.id), false);
    assert.ok(autoplay.songs.some((s) => s.id === library[4].id));
  });
});

test('Frontend modal markup, AI Autoplay tagging, context menu, and Reviews exclusion contracts hold', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const uiJs = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
  const playerJs = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
  const contextMenuJs = fs.readFileSync(path.join(ROOT, 'src/js/context-menu.js'), 'utf8');

  // Modal markup
  assert.ok(indexHtml.includes('id="ai-report-hide-track-row"'));
  assert.ok(indexHtml.includes('id="ai-report-hide-track"'));
  assert.ok(indexHtml.includes('Hide this track from my recommendations and queue'));
  assert.ok(indexHtml.includes('Sent privately to safety moderation. Never shown in Community Reviews.'));

  // Submission goes to /api/music/safety-report and never writes safety reports to dtunes_feedback
  const aiReportStart = uiJs.indexOf('const aiReportManager = {');
  const aiReportEnd = uiJs.indexOf('const mixFeedbackManager = {');
  const aiReportSlice = uiJs.slice(aiReportStart, aiReportEnd);
  assert.ok(aiReportSlice.includes("'/api/music/safety-report'"));
  assert.equal(aiReportSlice.includes('dtunes_feedback'), false);

  // Autoplay tagging & context menu gate
  assert.ok(playerJs.includes('_fromAiAutoplay: true'));
  assert.ok(contextMenuJs.includes('song._fromAiAutoplay'));

  // Community reviews PostgREST filter and client-side guards
  assert.ok(uiJs.includes('category=not.in.(ai_safety,ai_report)'));
  assert.ok(uiJs.includes('isExcludedSafetyReview'));
});

test('reviewsManager excludes ai_safety and ai_report rows from averages and rendered cards', async () => {
  const uiJs = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
  const start = uiJs.indexOf('const reviewsManager = {');
  const end = uiJs.indexOf('openSubmitModal: function()', start);
  const snippet = `${uiJs.slice(start, end)} openSubmitModal: function() {} }; reviewsManager;`;

  const elements = {
    'reviews-avg-rating': { textContent: '' },
    'reviews-total-count': { textContent: '' },
    'reviews-badge-count': { textContent: '' },
    'reviews-list-container': { innerHTML: '' },
  };
  let requestedUrl = '';

  const sandbox = {
    document: {
      getElementById: (id) => elements[id] || null,
      querySelectorAll: () => [],
    },
    fetch: async (url) => {
      requestedUrl = url;
      return {
        ok: true,
        json: async () => [
          { id: 1, name: 'Alice', rating: 5, category: 'general', message: 'Great app!', created_at: '2026-01-01T00:00:00Z' },
          { id: 2, name: 'Bob', rating: 4, category: 'ai', message: 'Love the Daily Mix!', created_at: '2026-01-02T00:00:00Z' },
          { id: 3, name: 'Reporter', rating: 1, category: 'ai_safety', message: '[AI Safety Report - Policy 11.16]\nMeta: {"id":"bad"}', created_at: '2026-01-03T00:00:00Z' },
          { id: 4, name: 'Legacy', rating: 1, category: 'ai_report', message: 'Bad AI output', created_at: '2026-01-04T00:00:00Z' },
        ],
      };
    },
    utils: { escapeHtml: (s) => String(s || '') },
    console,
    Date,
  };

  const reviewsManager = vm.runInNewContext(snippet, sandbox);
  await reviewsManager.fetchReviews(true);

  assert.ok(requestedUrl.includes('category=not.in.(ai_safety,ai_report)'));
  assert.equal(reviewsManager.reviews.length, 2);
  assert.equal(elements['reviews-avg-rating'].textContent, '4.5 / 5.0');
  assert.equal(elements['reviews-total-count'].textContent, 2);
  assert.ok(!elements['reviews-list-container'].innerHTML.includes('Policy 11.16'));
  assert.ok(!elements['reviews-list-container'].innerHTML.includes('ai_safety'));

  // Also test the AI tab filter
  reviewsManager.setCategoryFilter('ai');
  assert.ok(elements['reviews-list-container'].innerHTML.includes('Love the Daily Mix!'));
  assert.ok(!elements['reviews-list-container'].innerHTML.includes('Policy 11.16'));
});

test('aiReportManager.submitReport posts to /api/music/safety-report and suppresses track immediately', async () => {
  const uiJs = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
  const start = uiJs.indexOf('const aiReportManager = {');
  const end = uiJs.indexOf('const mixFeedbackManager = {', start);
  const snippet = `${uiJs.slice(start, end)}\naiReportManager;`;

  const makeEl = (extra = {}) => {
    const classes = new Set(extra.classes || []);
    return {
      value: '',
      textContent: '',
      checked: false,
      disabled: false,
      selectedIndex: 0,
      attributes: {},
      focus() {},
      setAttribute(k, v) { this.attributes[k] = v; },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
        toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      },
      ...extra,
    };
  };

  const elements = {
    'ai-report-modal': makeEl({ classes: ['hidden'] }),
    'ai-report-feature-badge': makeEl(),
    'ai-report-summary': makeEl(),
    'ai-report-issue-type': makeEl({ value: 'Hallucinated or Misleading' }),
    'ai-report-details': makeEl(),
    'ai-report-name': makeEl(),
    'ai-report-email': makeEl(),
    'ai-report-error': makeEl({ classes: ['hidden'] }),
    'ai-report-hide-track-row': makeEl({ classes: ['hidden'] }),
    'ai-report-hide-track': makeEl({ checked: true }),
    'btn-submit-ai-report': makeEl(),
    'btn-submit-ai-report-label': makeEl(),
  };

  const trackA = { id: 'bad-1', name: 'Bad AI Song', artist: 'Unknown' };
  const trackB = { id: 'good-2', name: 'Good Song', artist: 'Real Artist' };

  const state = {
    username: 'Listener1',
    dislikedSongs: [],
    currentTrack: trackA,
    queue: [trackA, trackB],
    userQueue: [trackA],
    idx: 0,
    playing: true,
  };

  let nextCalled = false;
  let prunedTrack = null;
  let fetchedReq = null;
  let toastMsg = '';
  const storage = new Map();

  const sandbox = {
    document: { getElementById: (id) => elements[id] || null },
    window: {
      aiHome: { pruneTrackFromCachedMixes: (t) => { prunedTrack = t; } },
      recommendationClient: { getUserId: () => 'user-abc' },
    },
    state,
    player: {
      next: () => { nextCalled = true; state.currentTrack = state.queue[0] || null; },
    },
    ui: {
      renderQueue: () => {},
      updatePlayBtn: () => {},
      showToast: (msg) => { toastMsg = msg; },
    },
    persist: { save: () => {} },
    localStorage: {
      getItem: (k) => storage.get(k) || null,
      setItem: (k, v) => storage.set(k, v),
    },
    fetch: async (url, opts) => {
      fetchedReq = { url, method: opts.method, body: JSON.parse(opts.body) };
      return { ok: true, status: 201, json: async () => ({ ok: true, hidden: true }) };
    },
    navigator: { userAgent: 'TestAgent' },
    console,
  };

  const aiReportManager = vm.runInNewContext(snippet, sandbox);
  aiReportManager.openReportModal({
    feature: 'AI Autoplay · Song Recommendation',
    contentSummary: 'Track: "Bad AI Song" by Unknown',
    context: trackA,
  });

  assert.equal(elements['ai-report-hide-track-row'].classList.contains('hidden'), false);
  assert.equal(elements['ai-report-hide-track'].checked, true);
  assert.equal(elements['btn-submit-ai-report-label'].textContent, 'Submit & Hide Track');

  elements['ai-report-details'].value = 'Hallucinated AI audio track';
  await aiReportManager.submitReport();

  assert.equal(fetchedReq.url, '/api/music/safety-report');
  assert.equal(fetchedReq.method, 'POST');
  assert.equal(fetchedReq.body.category, 'ai_safety');
  assert.equal(fetchedReq.body.hideTrack, true);
  assert.equal(fetchedReq.body.track.id, 'bad-1');
  assert.equal(state.dislikedSongs.length, 1);
  assert.equal(state.dislikedSongs[0].id, 'bad-1');
  assert.equal(state.queue.some((s) => s.id === 'bad-1'), false);
  assert.equal(state.userQueue.some((s) => s.id === 'bad-1'), false);
  assert.equal(nextCalled, true);
  assert.equal(prunedTrack.id, 'bad-1');
  assert.ok(toastMsg.toLowerCase().includes('hidden'));
});
